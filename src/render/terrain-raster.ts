import {
  Container,
  Graphics,
  Rectangle,
  RenderTexture,
  Sprite,
  type Renderer,
  type Texture,
} from 'pixi.js';
import { TiledGraphics, type ViewBox } from './tiled-graphics';

/** One raster cell: its sprite, the texture pixels it holds a metre, and when it was last near
 * the view (`shed` lowers the longest unseen first). */
interface Cell {
  readonly column: number;
  readonly row: number;
  readonly sprite: Sprite;
  readonly resolution: number;
  readonly bytes: number;
  seen: number;
}

/** How often `step` looks for a change to the terrain's drawing. */
const SIGNATURE_MS = 250;
const everywhere: ViewBox = { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity };

const cellKey = (column: number, row: number) => (column + 32768) * 65536 + (row + 32768);

/**
 * TASK-523: a grade's static terrain (the tiled map layers, the context, lots and hillshade under
 * it) drawn from a raster at overview zoom. Each square cell of the map is drawn once from the
 * terrain's vector tiles into a texture and the tiles go again; the textures stay on the GPU (out
 * of the JS heap) through the 3D view, so the switch back to 2D draws the overview at once instead
 * of building and tessellating every tile of the map again (on the Lübeck region 8 GB of garbage
 * in 10 s, the page's heap at its limit twice). Above the raster zooms the terrain draws from its
 * tiles as before. A change to the terrain's drawing or to what of it shows makes the rasters
 * stale (`step`'s signature); cars, walkers and markers stay vector above it.
 */
export class TerrainRaster {
  /** What the stage shows for the terrain while the raster does: a sprite a cell. */
  readonly container = new Container();
  /** The terrain's parent while the raster shows, off the stage. Rendering a container makes it a
   * render group, so the raster renders this, never the terrain itself. */
  private readonly root = new Container();
  private readonly cells = new Map<number, Cell>();
  private signature = '';
  private checkedAt = -Infinity;
  private extent: ViewBox | null = null;
  private shown = false;
  /** Whether tiles of the terrain may be built that no cell still to draw needs. */
  private loose = false;
  private group: Container | null = null;
  /** Counts for the benchmarks: cells drawn, rasters gone stale (and the cells they held), and
   * the signature's checks and their milliseconds. */
  readonly stats = {
    drawn: 0,
    stale: 0,
    staleCells: 0,
    shed: 0,
    checks: 0,
    checkMs: 0,
    checkMaxMs: 0,
  };

  constructor(
    readonly terrain: Container,
    readonly cellM = 2000,
  ) {
    this.container.eventMode = 'none';
    this.container.label = 'terrain raster';
  }

  /** Whether the raster stands in for the terrain on the stage. */
  get active() {
    return this.shown;
  }

  /** The texture bytes held (RGBA, with mipmaps). */
  get bytes() {
    let bytes = 0;
    for (const cell of this.cells.values()) bytes += cell.bytes;
    return bytes;
  }

  /** The tiled layers the raster draws from (none to update elsewhere while it shows). */
  get layers(): TiledGraphics[] {
    return tiledIn(this.terrain);
  }

  /** Puts the raster on the stage in the terrain's place, the terrain off it. */
  show() {
    if (this.shown) return;
    const group = this.terrain.parent;
    if (!group) return;
    this.group = group;
    group.addChildAt(this.container, group.getChildIndex(this.terrain));
    this.root.addChild(this.terrain);
    this.shown = true;
    this.loose = true;
    this.checkedAt = -Infinity;
  }

  /** Puts the terrain back on the stage; the raster's cells stay for the next `show`. */
  hide() {
    if (!this.shown) return;
    const group = this.group!;
    group.addChildAt(this.terrain, group.getChildIndex(this.container));
    this.container.removeFromParent();
    this.shown = false;
    this.group = null;
  }

  /**
   * Draws the missing cells reaching into `near` (nearest its center first, until `budgetMs` is
   * spent, one at least) at `resolution` texture pixels a metre; cells drawn at a lower one are
   * drawn again. Returns whether the stage changed, and whether cells near are still missing.
   */
  step(
    renderer: Renderer,
    near: ViewBox,
    resolution: number,
    budgetMs: number,
    stamp = '',
  ): { changed: boolean; pending: boolean } {
    let changed = false;
    // The terrain's drawing is looked at every SIGNATURE_MS (a walk of its parts), and at once
    // after `show`.
    const now = performance.now();
    if (now - this.checkedAt >= SIGNATURE_MS) {
      this.checkedAt = now;
      const signature = rasterSignature(this.terrain, stamp);
      const ms = performance.now() - now;
      this.stats.checks++;
      this.stats.checkMs += ms;
      this.stats.checkMaxMs = Math.max(this.stats.checkMaxMs, ms);
      if (signature !== this.signature) {
        this.signature = signature;
        this.extent = drawnExtent(this.terrain);
        if (this.cells.size) {
          this.stats.stale++;
          this.stats.staleCells += this.cells.size;
          this.clearCells();
          changed = true;
        }
      }
    }
    const extent = this.extent;
    if (!extent) return { changed, pending: false };
    const box = {
      minX: Math.max(near.minX, extent.minX),
      minY: Math.max(near.minY, extent.minY),
      maxX: Math.min(near.maxX, extent.maxX),
      maxY: Math.min(near.maxY, extent.maxY),
    };
    const wanted: { column: number; row: number; distance: number }[] = [];
    if (box.minX < box.maxX && box.minY < box.maxY) {
      const cx = (near.minX + near.maxX) / 2,
        cy = (near.minY + near.maxY) / 2;
      for (let column = Math.floor(box.minX / this.cellM); column * this.cellM < box.maxX; column++)
        for (let row = Math.floor(box.minY / this.cellM); row * this.cellM < box.maxY; row++) {
          const cell = this.cells.get(cellKey(column, row));
          if (cell) cell.seen = now;
          if (cell && cell.resolution >= resolution) continue;
          wanted.push({
            column,
            row,
            distance: Math.hypot((column + 0.5) * this.cellM - cx, (row + 0.5) * this.cellM - cy),
          });
        }
    }
    if (!wanted.length) {
      // Tiles built before `show` (at the vector zooms) or for cells now drawn go: the terrain
      // is off the stage, and the cells hold what it draws.
      if (this.loose) for (const layer of this.layers) layer.releaseWhere(() => false);
      this.loose = false;
      return { changed, pending: false };
    }
    wanted.sort((a, b) => a.distance - b.distance);
    const layers = this.layers;
    const start = performance.now();
    let drawn = 0;
    for (const { column, row } of wanted) {
      const frame = new Rectangle(column * this.cellM, row * this.cellM, this.cellM, this.cellM);
      const cellBox = {
        minX: frame.x,
        minY: frame.y,
        maxX: frame.x + frame.width,
        maxY: frame.y + frame.height,
      };
      // The terrain waits off the stage (`show`): its tiles are built for the cell, whatever the
      // view, and those built for an earlier cell stay.
      for (const layer of layers) layer.update(cellBox, everywhere, Infinity, true);
      this.put(column, row, this.render(renderer, frame, resolution), resolution);
      drawn++;
      this.stats.drawn++;
      if (performance.now() - start > budgetMs) break;
    }
    // A tile stays built while a cell it reaches is still to be drawn: a large shape (a lake, a
    // forest) reaching many cells is tessellated once, not once a cell.
    const left = wanted.slice(drawn).map(({ column, row }) => ({
      minX: column * this.cellM,
      minY: row * this.cellM,
      maxX: (column + 1) * this.cellM,
      maxY: (row + 1) * this.cellM,
    }));
    for (const layer of layers)
      layer.releaseWhere((bounds) => left.some((c) => overlaps(bounds, c)));
    this.loose = left.length > 0;
    return { changed: true, pending: left.length > 0 };
  }

  /**
   * Lowers cells drawn above `floor` texture pixels a metre to it, the longest unseen first and
   * none reaching into `near`, until `excess` bytes are freed; the bytes freed. A cell is lowered
   * on the GPU from its own texture (its mipmaps), not drawn again from the tiles: the overview
   * keeps every cell, at its fitted view's resolution at least.
   */
  shed(renderer: Renderer, excess: number, floor: number, near: ViewBox): number {
    const candidates = [...this.cells.values()]
      .filter(
        (cell) =>
          cell.resolution > floor &&
          !overlaps(near, {
            minX: cell.column * this.cellM,
            minY: cell.row * this.cellM,
            maxX: (cell.column + 1) * this.cellM,
            maxY: (cell.row + 1) * this.cellM,
          }),
      )
      .sort((a, b) => a.seen - b.seen);
    let freed = 0;
    for (const cell of candidates) {
      if (freed >= excess) break;
      const texture = RenderTexture.create({
        width: this.cellM,
        height: this.cellM,
        resolution: floor,
        antialias: false,
        autoGenerateMipmaps: true,
        scaleMode: 'linear',
      });
      const copy = new Sprite(cell.sprite.texture);
      renderer.render({ container: copy, target: texture, clear: true });
      texture.source.updateMipmaps();
      copy.destroy();
      const before = cell.bytes;
      this.put(cell.column, cell.row, texture, floor).seen = cell.seen;
      freed += before - this.cells.get(cellKey(cell.column, cell.row))!.bytes;
      this.stats.shed++;
    }
    return freed;
  }

  /** Every cell goes (the drawing changed); `step` draws them again. */
  clearCells() {
    for (const cell of this.cells.values())
      cell.sprite.destroy({ texture: true, textureSource: true });
    this.cells.clear();
  }

  destroy() {
    this.hide();
    this.clearCells();
    this.container.destroy();
    this.root.destroy();
  }

  private render(renderer: Renderer, frame: Rectangle, resolution: number): Texture {
    // Drawn with antialiasing, then copied into a plain texture: a multisampled target keeps its
    // multisample buffer (four times the texture) for as long as it lives.
    const sampled = renderer.generateTexture({
      target: this.root,
      frame,
      resolution,
      antialias: true,
    });
    const plain = RenderTexture.create({
      width: frame.width,
      height: frame.height,
      resolution,
      antialias: false,
      autoGenerateMipmaps: true,
      scaleMode: 'linear',
    });
    const copy = new Sprite(sampled);
    renderer.render({ container: copy, target: plain, clear: true });
    plain.source.updateMipmaps();
    copy.destroy();
    sampled.destroy(true);
    return plain;
  }

  private put(column: number, row: number, texture: Texture, resolution: number): Cell {
    const key = cellKey(column, row);
    this.cells.get(key)?.sprite.destroy({ texture: true, textureSource: true });
    const sprite = new Sprite(texture);
    sprite.position.set(column * this.cellM, row * this.cellM);
    sprite.eventMode = 'none';
    this.container.addChild(sprite);
    const side = this.cellM * resolution;
    const cell: Cell = {
      column,
      row,
      sprite,
      resolution,
      bytes: Math.round((side * side * 4 * 4) / 3),
      seen: performance.now(),
    };
    this.cells.set(key, cell);
    return cell;
  }
}

function overlaps(a: ViewBox, b: ViewBox) {
  return a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
}

function tiledIn(node: Container): TiledGraphics[] {
  return node instanceof TiledGraphics ? [node] : node.children.flatMap(tiledIn);
}

/** Every tiled layer under `stage`, and those of the terrains waiting off it behind their rasters
 * (`TerrainRaster.show`): the layers the scene builds tiles for. A parked terrain left out of the
 * list never builds a tile again once its raster hides (a blank map above the raster zooms). */
export function tiledLayersOf(stage: Container, rasters: Iterable<TerrainRaster>): TiledGraphics[] {
  const layers = tiledIn(stage);
  for (const raster of rasters) if (raster.active) layers.push(...raster.layers);
  return layers;
}

/** What a raster of `terrain` depends on: `stamp` (the visual inputs from outside it, the palette
 * and the pixel ratio), and what the terrain draws and shows (`signatureOf`). A tint over the
 * terrain is not in it: a tint applies to the raster as it applies to the tiles. */
export function rasterSignature(terrain: Container, stamp: string): string {
  return `${stamp} ${signatureOf(terrain)}`;
}

/** The visual inputs of a raster from outside its terrain: the palette's (the theme's) stamp and
 * the screen's pixel ratio. */
export function rasterStamp(palette: number, pixelRatio: number): string {
  return `${palette}:${pixelRatio}`;
}

/** What the terrain draws and shows: its tiled layers' records, its other parts, which show. */
function signatureOf(node: Container): string {
  const parts: string[] = [];
  const visit = (n: Container) => {
    // Shown or not, not how strongly: the stall ticks fade with the zoom (a raster keeps the fade
    // it was drawn at), and the tunnel grades' dimming comes with their shadows' parts.
    if (!n.visible || n.alpha === 0) {
      parts.push(`${n.uid}h`);
      return;
    }
    if (n instanceof TiledGraphics) {
      parts.push(`${n.uid}:${n.version}`);
      return;
    }
    if (n instanceof Graphics) {
      parts.push(`${n.uid}g${n.context.uid}:${n.context.instructions.length}`);
      return;
    }
    parts.push(`${n.uid}`);
    for (const child of n.children) visit(child);
  };
  visit(node);
  return parts.join(' ');
}

/** The extent of what the terrain draws (its tiled layers' records, built or not). */
/** What `terrain` draws, its tiled layers' records included, built or not: Pixi's bounds count
 * only the tiles built (none on a grade drawn only in tiled layers, whose raster then drew no
 * cell: the roads and rails of the Lübeck region's overview went missing). */
export function drawnExtent(terrain: Container): ViewBox | null {
  const bounds = terrain.getLocalBounds();
  const box =
    bounds.maxX > bounds.minX && bounds.maxY > bounds.minY
      ? { minX: bounds.minX, minY: bounds.minY, maxX: bounds.maxX, maxY: bounds.maxY }
      : { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const layer of tiledIn(terrain)) {
    const recorded = layer.recordedBounds;
    if (!recorded) continue;
    box.minX = Math.min(box.minX, recorded.minX);
    box.minY = Math.min(box.minY, recorded.minY);
    box.maxX = Math.max(box.maxX, recorded.maxX);
    box.maxY = Math.max(box.maxY, recorded.maxY);
  }
  return box.maxX > box.minX && box.maxY > box.minY ? box : null;
}
