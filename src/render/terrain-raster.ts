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
 * the view (the budget drops the longest unseen detail first). */
interface Cell {
  readonly column: number;
  readonly row: number;
  readonly sprite: Sprite;
  readonly resolution: number;
  readonly bytes: number;
  seen: number;
}

/** What `step` draws toward. `base` is the overview's resolution (its fitted view's step): every
 * cell near the view has one at it, kept through every zoom. Above it the cells in `view` are drawn
 * at `detail` (the settled zoom itself, texel for pixel) only with `drawDetail` (a zoom at rest: a
 * zoom gesture tessellates nothing for the zooms it passes through). Cells away from the view get
 * no detail drawn; detail drawn earlier stays (within the budget) and fills any cell whose detail
 * is shown at most a quarter octave smaller than drawn (`showable`), the base the others.
 * Resolutions are texture pixels a metre. */
export interface RasterRequest {
  readonly view: ViewBox;
  readonly near: ViewBox;
  readonly base: number;
  readonly detail: number;
  readonly drawDetail: boolean;
  readonly budgetBytes: number;
  /** Screen pixels a metre now: a cell drawn at it is shown texel for pixel, snapped to the
   * pixels (no bilinear blend between two texels). */
  readonly device: number;
}

/** How often `step` looks for a change to the terrain's drawing. */
const SIGNATURE_MS = 250;
const everywhere: ViewBox = { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity };
/** Resolutions come in quarter octaves: a texture shown at most 2^(1/4) times smaller than drawn,
 * with plain bilinear filtering (no mipmaps, whose trilinear blend washed the thin roads out). */
const STEPS_AN_OCTAVE = 4;

const cellKey = (column: number, row: number) => (column + 32768) * 65536 + (row + 32768);

/** The raster resolution for `device` screen pixels a metre: the quarter-octave step at or above,
 * steps counted from `anchor` (the overview's zoom, so the fitted view is drawn texel for pixel). */
export function rasterStep(device: number, anchor = 1): number {
  return (
    anchor * 2 ** (Math.ceil(Math.log2(device / anchor) * STEPS_AN_OCTAVE - 1e-9) / STEPS_AN_OCTAVE)
  );
}

/** The step below `resolution`. */
export function coarserStep(resolution: number): number {
  return resolution / 2 ** (1 / STEPS_AN_OCTAVE);
}

/**
 * TASK-523: a grade's static terrain (the tiled map layers, the context, lots and hillshade under
 * it) drawn from a raster at overview zoom. Each square cell of the map is drawn once from the
 * terrain's vector tiles into a texture and the tiles go again; the textures stay on the GPU (out
 * of the JS heap) through the 3D view, so the switch back to 2D draws the overview at once instead
 * of building and tessellating every tile of the map again (on the Lübeck region 8 GB of garbage
 * in 10 s, the page's heap at its limit twice). Above the raster zooms the terrain draws from its
 * tiles as before. A change to the terrain's drawing or to what of it shows makes the rasters
 * stale (`step`'s signature); cars, walkers and markers stay vector above it.
 *
 * Two tiers: the base cells at the overview's resolution, and above it detail cells at the zoom's
 * step; a cell shows its detail when that is drawn at the step or the one below, its base
 * otherwise.
 */
export class TerrainRaster {
  /** What the stage shows for the terrain while the raster does: a sprite a cell. */
  readonly container = new Container();
  /** The terrain's parent while the raster shows, off the stage. Rendering a container makes it a
   * render group, so the raster renders this, never the terrain itself. */
  private readonly root = new Container();
  private readonly baseCells = new Map<number, Cell>();
  private readonly detailCells = new Map<number, Cell>();
  private readonly baseLayer = new Container();
  private readonly detailLayer = new Container();
  private signature = '';
  private checkedAt = -Infinity;
  private extent: ViewBox | null = null;
  private shown = false;
  /** Whether tiles of the terrain may be built that no cell still to draw needs. */
  private loose = false;
  private group: Container | null = null;
  /** The detail step the cells show at (`step`'s request). */
  private showing = NaN;
  /** The screen pixels a metre the cells were last snapped for. */
  private snappedAt = 0;
  /** Counts for the benchmarks: cells drawn (base and detail), rasters gone stale (and the cells
   * they held), detail cells dropped for the budget, and the signature's checks. */
  readonly stats = {
    drawn: 0,
    drawnBase: 0,
    drawnDetail: 0,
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
    this.container.addChild(this.baseLayer, this.detailLayer);
  }

  /** Whether the raster stands in for the terrain on the stage. */
  get active() {
    return this.shown;
  }

  /** The texture bytes held (RGBA). */
  get bytes() {
    let bytes = 0;
    for (const cells of [this.baseCells, this.detailCells])
      for (const cell of cells.values()) bytes += cell.bytes;
    return bytes;
  }

  /** Cells held, base and detail. */
  get cellCount() {
    return this.baseCells.size + this.detailCells.size;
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
   * Draws the cells `request` wants and lacks (the view's first, nearest its center first, until
   * `budgetMs` is spent, one at least), drops detail over the budget, and shows each cell's best
   * texture for the request. Returns whether the stage changed, and whether wanted cells are
   * still missing.
   */
  step(
    renderer: Renderer,
    request: RasterRequest,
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
        if (this.cellCount) {
          this.stats.stale++;
          this.stats.staleCells += this.cellCount;
          this.clearCells();
          changed = true;
        }
      }
    }
    const { view, near, base, detail } = request;
    // Base cells of another overview resolution go (a view zoomed out past the fitted one).
    for (const [key, cell] of this.baseCells)
      if (cell.resolution !== base) {
        this.drop(this.baseCells, key);
        changed = true;
      }
    const extent = this.extent;
    type Want = {
      column: number;
      row: number;
      distance: number;
      resolution: number;
      base: boolean;
    };
    const first: Want[] = [];
    const later: Want[] = [];
    if (extent) {
      const box = intersect(near, extent);
      const cx = (view.minX + view.maxX) / 2,
        cy = (view.minY + view.maxY) / 2;
      if (box)
        for (
          let column = Math.floor(box.minX / this.cellM);
          column * this.cellM < box.maxX;
          column++
        )
          for (let row = Math.floor(box.minY / this.cellM); row * this.cellM < box.maxY; row++) {
            const key = cellKey(column, row);
            const inView = overlaps(view, this.cellBox(column, row));
            const distance = Math.hypot(
              (column + 0.5) * this.cellM - cx,
              (row + 0.5) * this.cellM - cy,
            );
            const baseCell = this.baseCells.get(key);
            const detailCell = this.detailCells.get(key);
            if (baseCell) baseCell.seen = now;
            if (detailCell) detailCell.seen = now;
            // Every cell near has its base; the view's first.
            if (!baseCell)
              (inView ? first : later).push({
                column,
                row,
                distance,
                resolution: base,
                base: true,
              });
            if (detail > base && request.drawDetail && inView && detailCell?.resolution !== detail)
              first.push({ column, row, distance, resolution: detail, base: false });
          }
    }
    first.sort((a, b) => a.distance - b.distance || a.resolution - b.resolution);
    later.sort((a, b) => a.distance - b.distance || a.resolution - b.resolution);
    // Over the budget, detail goes: first what the request shows nowhere, then the longest unseen
    // away from the view.
    const dropped = this.overBudget(request, view);
    const wanted = [...first, ...later];
    if (this.showFor(request, changed || dropped)) changed = true;
    this.snap(request.device);
    if (!wanted.length) {
      // Tiles built before `show` (at the vector zooms) or for cells now drawn go: the terrain
      // is off the stage, and the cells hold what it draws.
      if (this.loose) for (const layer of this.layers) layer.releaseWhere(() => false);
      this.loose = false;
      return { changed, pending: false };
    }
    const layers = this.layers;
    const start = performance.now();
    let drawn = 0;
    for (const { column, row, resolution, base: isBase } of wanted) {
      // A whole number of texels at exactly `resolution`: the frame reaches under a texel past the
      // cell (into its neighbor, which draws the same there).
      const side = this.cellSide(resolution) / resolution;
      const frame = new Rectangle(column * this.cellM, row * this.cellM, side, side);
      // The terrain waits off the stage (`show`): its tiles are built for the cell, whatever the
      // view, and those built for an earlier cell stay.
      for (const layer of layers)
        layer.update(this.cellBox(column, row), everywhere, Infinity, true);
      const texture = this.render(renderer, frame, resolution);
      if (isBase) {
        this.put(this.baseCells, this.baseLayer, column, row, texture, resolution);
        this.stats.drawnBase++;
      } else {
        this.put(this.detailCells, this.detailLayer, column, row, texture, resolution);
        this.stats.drawnDetail++;
      }
      drawn++;
      this.stats.drawn++;
      if (performance.now() - start > budgetMs) break;
    }
    this.overBudget(request, view);
    this.showFor(request, true);
    this.snap(request.device, true);
    // A tile stays built while a cell it reaches is still to be drawn: a large shape (a lake, a
    // forest) reaching many cells is tessellated once, not once a cell.
    const left = wanted.slice(drawn).map(({ column, row }) => this.cellBox(column, row));
    for (const layer of layers)
      layer.releaseWhere((bounds) => left.some((c) => overlaps(bounds, c)));
    this.loose = left.length > 0;
    return { changed: true, pending: left.length > 0 };
  }

  /** Every cell goes (the drawing changed); `step` draws them again. */
  clearCells() {
    for (const cells of [this.baseCells, this.detailCells])
      for (const key of [...cells.keys()]) this.drop(cells, key);
  }

  destroy() {
    this.hide();
    this.clearCells();
    this.container.destroy({ children: true });
    this.root.destroy();
  }

  /** Drops detail cells while the textures exceed the budget: those the request shows nowhere,
   * then the longest unseen of those away from `view`. Whether any went. */
  private overBudget(request: RasterRequest, view: ViewBox): boolean {
    let excess = this.bytes - request.budgetBytes;
    if (excess <= 0) return false;
    const useless = (cell: Cell) => !showable(cell, request);
    const candidates = [...this.detailCells.entries()]
      .filter(([, cell]) => !overlaps(view, this.cellBox(cell.column, cell.row)) || useless(cell))
      .sort(([, a], [, b]) => Number(useless(b)) - Number(useless(a)) || a.seen - b.seen);
    let dropped = false;
    for (const [key, cell] of candidates) {
      if (excess <= 0) break;
      excess -= cell.bytes;
      this.drop(this.detailCells, key);
      this.stats.shed++;
      dropped = true;
    }
    return dropped;
  }

  /** Shows each cell's detail where `showable` at the screen's zoom, its base otherwise. Whether
   * anything changed. */
  private showFor(request: RasterRequest, force = false): boolean {
    if (!force && request.device === this.showing) return false;
    this.showing = request.device;
    for (const [key, cell] of this.detailCells) {
      const use = showable(cell, request);
      cell.sprite.visible = use;
      const baseCell = this.baseCells.get(key);
      if (baseCell) baseCell.sprite.visible = !use;
    }
    for (const [key, cell] of this.baseCells)
      if (!this.detailCells.has(key)) cell.sprite.visible = true;
    return true;
  }

  private cellBox(column: number, row: number): ViewBox {
    return {
      minX: column * this.cellM,
      minY: row * this.cellM,
      maxX: (column + 1) * this.cellM,
      maxY: (row + 1) * this.cellM,
    };
  }

  /** Texels a side of a cell drawn at `resolution`. */
  private cellSide(resolution: number) {
    return Math.ceil(this.cellM * resolution - 1e-6);
  }

  private cellBytes(resolution: number) {
    const side = this.cellSide(resolution);
    return side * side * 4;
  }

  /** Snaps the cells drawn at `device` to the screen's pixels, the others not (snapped while
   * scaled they would shimmer). */
  private snap(device: number, force = false) {
    if (!force && device === this.snappedAt) return;
    this.snappedAt = device;
    for (const cells of [this.baseCells, this.detailCells])
      for (const cell of cells.values())
        cell.sprite.roundPixels = Math.abs(cell.resolution / device - 1) < 1e-6;
  }

  private drop(cells: Map<number, Cell>, key: number) {
    cells.get(key)?.sprite.destroy({ texture: true, textureSource: true });
    cells.delete(key);
  }

  private render(renderer: Renderer, frame: Rectangle, resolution: number): Texture {
    // Drawn with antialiasing, then copied into a plain texture: a multisampled target keeps its
    // multisample buffer (four times the texture) for as long as it lives. No mipmaps: a cell is
    // shown at most a quarter octave smaller than drawn, with bilinear filtering.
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
      autoGenerateMipmaps: false,
      scaleMode: 'linear',
    });
    const copy = new Sprite(sampled);
    renderer.render({ container: copy, target: plain, clear: true });
    copy.destroy();
    sampled.destroy(true);
    return plain;
  }

  private put(
    cells: Map<number, Cell>,
    layer: Container,
    column: number,
    row: number,
    texture: Texture,
    resolution: number,
  ): Cell {
    const key = cellKey(column, row);
    this.drop(cells, key);
    const sprite = new Sprite(texture);
    sprite.position.set(column * this.cellM, row * this.cellM);
    sprite.eventMode = 'none';
    layer.addChild(sprite);
    const cell: Cell = {
      column,
      row,
      sprite,
      resolution,
      bytes: this.cellBytes(resolution),
      seen: performance.now(),
    };
    cells.set(key, cell);
    return cell;
  }
}

/** Whether a detail cell shows at the screen's zoom: finer than the base, and shown at most a
 * quarter octave smaller than drawn (bilinear, no mipmaps) and not larger (a blur). */
function showable(cell: Cell, request: RasterRequest) {
  return (
    cell.resolution > request.base &&
    cell.resolution >= request.device * (1 - 1e-6) &&
    cell.resolution <= request.device * 2 ** (1 / STEPS_AN_OCTAVE) * (1 + 1e-6)
  );
}

function intersect(a: ViewBox, b: ViewBox): ViewBox | null {
  const box = {
    minX: Math.max(a.minX, b.minX),
    minY: Math.max(a.minY, b.minY),
    maxX: Math.min(a.maxX, b.maxX),
    maxY: Math.min(a.maxY, b.maxY),
  };
  return box.minX < box.maxX && box.minY < box.maxY ? box : null;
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
