import {
  Bounds,
  Container,
  type FillInput,
  Graphics,
  type PointData,
  type StrokeInput,
} from 'pixi.js';

/** TASK-523: the drawing calls the map's layers make; `Graphics` and `TiledGraphics` both take them. */
export interface Pen {
  poly(points: number[] | PointData[], close?: boolean): this;
  circle(x: number, y: number, radius: number): this;
  rect(x: number, y: number, w: number, h: number): this;
  roundRect(x: number, y: number, w: number, h: number, radius?: number): this;
  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): this;
  moveTo(x: number, y: number): this;
  lineTo(x: number, y: number): this;
  closePath(): this;
  beginPath(): this;
  cut(): this;
  fill(style?: FillInput, alpha?: number): this;
  stroke(style?: StrokeInput): this;
  clear(): this;
}

export interface ViewBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const POLY = 1,
  CIRCLE = 2,
  RECT = 3,
  ROUND_RECT = 4,
  ARC = 5,
  MOVE = 6,
  LINE = 7,
  CLOSE = 8,
  BEGIN = 9,
  CUT = 10,
  FILL = 11,
  STROKE = 12;

/** A growable list of 32-bit floats: a tile's drawing, kept off the JS heap. */
class Floats {
  data = new Float32Array(64);
  length = 0;
  push(value: number) {
    if (this.length === this.data.length) {
      const grown = new Float32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    this.data[this.length++] = value;
  }
  trim() {
    if (this.data.length > this.length * 1.25) this.data = this.data.slice(0, this.length);
  }
}

interface Tile {
  readonly key: number;
  /** The extent of what the tile draws (shapes can reach past its cell). */
  bounds: ViewBox;
  /** One list of drawing calls per phase. */
  readonly phases: Map<number, Floats>;
  graphics: Graphics[] | null;
  /** The tile's distance from the view's center, for building the nearest first. */
  distance: number;
}

const tileKey = (column: number, row: number) => (column + 32768) * 65536 + (row + 32768);

/**
 * TASK-523: a map layer split into square tiles. It takes the same drawing calls as a `Graphics`,
 * records each shape (each subpath of a path, with its fill or stroke) in the tile its middle falls
 * in, as 32-bit floats,
 * and builds a tile's `Graphics` only while the tile is near the view (`update`). A built tile's
 * Pixi data stays only until its buffers are on the GPU (`slimGraphics`), and a tile out of range
 * is destroyed and rebuilt from its record when it comes back: the JS heap holds what is on
 * screen, not the whole map. Phases keep the draw order across tiles: a shape of a later phase
 * draws over every tile's shapes of earlier ones.
 */
export class TiledGraphics extends Container implements Pen {
  private readonly tiles = new Map<number, Tile>();
  private readonly styles: unknown[] = [];
  private readonly styleIds = new Map<string, number>();
  private readonly objectIds = new WeakMap<object, number>();
  private readonly phaseLayers: Container[] = [];
  private phaseIndex = 0;
  /** The path being drawn, as drawing calls; where each of its subpaths starts, and its extent. */
  private pending: number[] = [];
  private starts: number[] = [];
  private boxes: ViewBox[] = [];
  /** The tiles the last fill or stroke went to: a fill or stroke of the same path, or a cut. */
  private lastTargets: Tile[] = [];
  private lastX = 0;
  private lastY = 0;
  private fillStyle = -1;
  private strokeStyle = -1;
  private built = 0;
  /** TASK-523: counts every change to what is recorded (a raster of it is stale after one). */
  private changes = 0;
  /** Built tiles' graphics not yet on the stage (`update` with `attach` false, `attach`). */
  private unattached: { phase: number; graphics: Graphics }[] = [];
  private nextObjectId = 0;

  /** 2 km: Pixi's cost a frame grows with the tiles drawn; 500 m tiles took Heathrow's 2D frames
   * from 0.55 to 2.8 ms of CPU, 2 km tiles to about 0.8. */
  constructor(readonly cellM = 2000) {
    super();
    this.eventMode = 'none';
    this.phaseLayers.push(this.addChild(new Container()));
  }

  /** Tiles recorded, and tiles built. */
  get counts() {
    return { tiles: this.tiles.size, built: this.built };
  }

  /** Changes so far to what is recorded: equal counts, the same drawing. */
  get version() {
    return this.changes;
  }

  /** Destroys the built tiles whose drawing `keep` does not want (`update` destroys those out of
   * a box); whether any went. */
  releaseWhere(keep: (bounds: ViewBox) => boolean): boolean {
    let changed = false;
    for (const tile of this.tiles.values())
      if (tile.graphics && !keep(tile.bounds)) {
        this.release(tile);
        changed = true;
      }
    return changed;
  }

  /** The records' bytes. */
  get recordedBytes() {
    let bytes = 0;
    for (const tile of this.tiles.values())
      for (const ops of tile.phases.values()) bytes += ops.data.byteLength;
    return bytes;
  }

  /** The extent of everything recorded, built or not (null when empty). */
  get recordedBounds(): ViewBox | null {
    let box: ViewBox | null = null;
    for (const { bounds } of this.tiles.values())
      box = box
        ? {
            minX: Math.min(box.minX, bounds.minX),
            minY: Math.min(box.minY, bounds.minY),
            maxX: Math.max(box.maxX, bounds.maxX),
            maxY: Math.max(box.maxY, bounds.maxY),
          }
        : { ...bounds };
    return box;
  }

  /** The extent of what it draws, built or not. */
  override getLocalBounds(): Bounds {
    const box = this.recordedBounds;
    return box ? new Bounds(box.minX, box.minY, box.maxX, box.maxY) : new Bounds(0, 0, 0, 0);
  }

  /** Whether what it draws covers `point`, built or not. */
  containsPoint(point: PointData): boolean {
    for (const tile of this.tiles.values()) {
      const { minX, minY, maxX, maxY } = tile.bounds;
      if (point.x < minX || point.x > maxX || point.y < minY || point.y > maxY) continue;
      for (const ops of tile.phases.values()) {
        const graphics = new Graphics();
        replay(graphics, ops, this.styles);
        const hit = graphics.containsPoint(point);
        graphics.destroy();
        if (hit) return true;
      }
    }
    return false;
  }

  /** Starts a new phase: what is drawn from here on goes over all that was drawn before. */
  phase(): this {
    if ([...this.tiles.values()].some((tile) => tile.phases.has(this.phaseIndex))) {
      this.phaseIndex++;
      this.phaseLayers.push(this.addChild(new Container()));
    }
    return this;
  }

  poly(points: number[] | PointData[], close?: boolean): this {
    const flat =
      typeof points[0] === 'number'
        ? (points as number[])
        : (points as PointData[]).flatMap((p) => [p.x, p.y]);
    this.subpath();
    this.pending.push(POLY, close ? 1 : 0, flat.length);
    for (let i = 0; i < flat.length; i += 2) this.point(flat[i]!, flat[i + 1]!);
    return this;
  }

  circle(x: number, y: number, radius: number): this {
    this.subpath();
    this.pending.push(CIRCLE, x, y, radius);
    this.extend(x - radius, y - radius, x + radius, y + radius);
    return this;
  }

  rect(x: number, y: number, w: number, h: number): this {
    this.subpath();
    this.pending.push(RECT, x, y, w, h);
    this.extend(x, y, x + w, y + h);
    return this;
  }

  roundRect(x: number, y: number, w: number, h: number, radius = 5): this {
    this.subpath();
    this.pending.push(ROUND_RECT, x, y, w, h, radius);
    this.extend(x, y, x + w, y + h);
    return this;
  }

  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise = false,
  ): this {
    if (!this.starts.length) this.subpath();
    this.pending.push(ARC, x, y, radius, startAngle, endAngle, counterclockwise ? 1 : 0);
    this.extend(x - radius, y - radius, x + radius, y + radius);
    return this;
  }

  moveTo(x: number, y: number): this {
    this.subpath();
    this.pending.push(MOVE);
    this.point(x, y);
    return this;
  }

  lineTo(x: number, y: number): this {
    // Pixi carries a path on from the last point of the shape before; so does a tile's record.
    if (!this.starts.length) this.moveTo(this.lastX, this.lastY);
    this.pending.push(LINE);
    this.point(x, y);
    return this;
  }

  closePath(): this {
    if (this.starts.length) this.pending.push(CLOSE);
    return this;
  }

  beginPath(): this {
    this.resetPath();
    return this;
  }

  cut(): this {
    // Holes belong to the shapes just drawn; a hole cuts only a shape it lies in.
    const all: [number, number][] = [[0, this.pending.length]];
    for (const tile of this.lastTargets) this.append(tile, all, CUT, -1, null);
    this.resetPath();
    return this;
  }

  fill(style?: FillInput, alpha?: number): this {
    if (style != null)
      this.fillStyle = this.styleId(
        alpha !== undefined && typeof style === 'number' ? { color: style, alpha } : style,
      );
    this.flush(FILL, this.fillStyle);
    return this;
  }

  stroke(style?: StrokeInput): this {
    if (style != null) this.strokeStyle = this.styleId(style);
    this.flush(STROKE, this.strokeStyle);
    return this;
  }

  clear(): this {
    this.changes++;
    for (const tile of this.tiles.values()) this.release(tile);
    this.tiles.clear();
    for (const layer of this.phaseLayers.splice(1)) layer.destroy({ children: true });
    this.phaseIndex = 0;
    this.resetPath();
    this.lastTargets = [];
    this.styles.length = 0;
    this.styleIds.clear();
    this.fillStyle = this.strokeStyle = -1;
    return this;
  }

  /**
   * Builds the tiles whose drawing reaches into `near` (nearest the view's center first, until
   * `budgetMs` is spent; all of them without a budget) and destroys those reaching nowhere into
   * `keep`. Returns whether anything on the stage changed. With `attach` false the tiles built
   * wait off the stage for `attach` (TASK-523: each child added rebuilds Pixi's instructions for
   * the whole stage, so tiles streamed in a few a frame across a large map made gigabytes of
   * garbage in seconds; they join in batches instead).
   */
  update(
    near: ViewBox | null,
    keep: ViewBox | null = near,
    budgetMs = Infinity,
    attach = true,
  ): boolean {
    let changed = false;
    for (const tile of this.tiles.values())
      if (tile.graphics && (!keep || !overlaps(tile.bounds, keep))) {
        this.release(tile);
        changed = true;
      }
    if (!near || !this.shown()) return changed;
    const cx = (near.minX + near.maxX) / 2,
      cy = (near.minY + near.maxY) / 2;
    const wanted: Tile[] = [];
    for (const tile of this.tiles.values()) {
      if (tile.graphics || !overlaps(tile.bounds, near)) continue;
      tile.distance = Math.hypot(
        (tile.bounds.minX + tile.bounds.maxX) / 2 - cx,
        (tile.bounds.minY + tile.bounds.maxY) / 2 - cy,
      );
      wanted.push(tile);
    }
    wanted.sort((a, b) => a.distance - b.distance);
    const start = performance.now();
    // At least one tile a call, so the view fills in however slow a tile is to build.
    for (const tile of wanted) {
      this.build(tile);
      if (performance.now() - start > budgetMs) break;
    }
    if (attach && this.attach()) changed = true;
    return changed;
  }

  /** Puts the tiles built since the last call on the stage; whether there were any. */
  attach(): boolean {
    if (!this.unattached.length) return false;
    for (const { phase, graphics } of this.unattached) this.phaseLayers[phase]!.addChild(graphics);
    this.unattached = [];
    return true;
  }

  /** Whether some tile near `near` is still to be built. */
  pendingNear(near: ViewBox): boolean {
    if (!this.shown()) return false;
    for (const tile of this.tiles.values())
      if (!tile.graphics && overlaps(tile.bounds, near)) return true;
    return false;
  }

  /** Whether built tiles wait to be put on the stage (`attach`). */
  get waiting(): boolean {
    return this.unattached.length > 0;
  }

  override destroy(options?: Parameters<Container['destroy']>[0]) {
    this.clear();
    super.destroy(options);
  }

  private shown() {
    if (!this.visible || this.alpha === 0) return false;
    for (let node = this.parent; node; node = node.parent)
      if (!node.visible || node.alpha === 0) return false;
    return true;
  }

  private build(tile: Tile) {
    tile.graphics = [];
    for (const [phase, ops] of tile.phases) {
      const graphics = new Graphics();
      replay(graphics, ops, this.styles);
      // The tile is rebuilt from its record, never from Pixi's: Pixi may drop its own.
      graphics.context.autoGarbageCollect = false;
      replayable.add(graphics.context);
      this.unattached.push({ phase, graphics });
      tile.graphics.push(graphics);
    }
    this.built++;
  }

  private release(tile: Tile) {
    if (!tile.graphics) return;
    if (this.unattached.length) {
      const going = new Set(tile.graphics);
      this.unattached = this.unattached.filter(({ graphics }) => !going.has(graphics));
    }
    for (const graphics of tile.graphics) {
      // Pixi pools a destroyed context's render data with its batcher, whose vertex and index
      // arrays and GPU buffers only grow: a released tile's go with it (TASK-523: 0.7 GB of
      // arrays on the Lübeck region).
      for (const gpu of Object.values(graphics.context._gpuData)) {
        if (!gpu?.graphicsData) continue;
        gpu.graphicsData.batcher.destroy();
        gpu.graphicsData = null as never;
      }
      graphics.destroy({ context: true });
    }
    tile.graphics = null;
    this.built--;
  }

  private tileAt(box: ViewBox): Tile {
    const column = Math.floor((box.minX + box.maxX) / 2 / this.cellM);
    const row = Math.floor((box.minY + box.maxY) / 2 / this.cellM);
    const key = tileKey(column, row);
    let tile = this.tiles.get(key);
    if (!tile) {
      tile = { key, bounds: emptyBox(), phases: new Map(), graphics: null, distance: 0 };
      this.tiles.set(key, tile);
    }
    return tile;
  }

  /** Sends each subpath of the path to the tile its middle falls in, with the fill or stroke. */
  private flush(action: number, style: number) {
    if (!this.starts.length) {
      // Pixi fills (strokes) the path just stroked (filled) when no new path was begun.
      for (const tile of this.lastTargets) this.append(tile, [], action, style, null);
      return;
    }
    const groups = new Map<Tile, { ranges: [number, number][]; box: ViewBox }>();
    for (let i = 0; i < this.starts.length; i++) {
      const box = this.boxes[i]!;
      if (box.minX > box.maxX) continue;
      const tile = this.tileAt(box);
      let group = groups.get(tile);
      if (!group) groups.set(tile, (group = { ranges: [], box: emptyBox() }));
      group.ranges.push([this.starts[i]!, this.starts[i + 1] ?? this.pending.length]);
      grow(group.box, box);
    }
    for (const [tile, { ranges, box }] of groups) this.append(tile, ranges, action, style, box);
    this.lastTargets = [...groups.keys()];
    this.resetPath();
  }

  private append(
    tile: Tile,
    ranges: readonly [number, number][],
    action: number,
    style: number,
    box: ViewBox | null,
  ) {
    this.changes++;
    let ops = tile.phases.get(this.phaseIndex);
    if (!ops) tile.phases.set(this.phaseIndex, (ops = new Floats()));
    for (const [from, to] of ranges) for (let i = from; i < to; i++) ops.push(this.pending[i]!);
    ops.push(action);
    if (action !== CUT) ops.push(style);
    if (box) {
      const pad = action === STROKE ? strokePad(this.styles[style]) : 0;
      grow(tile.bounds, {
        minX: box.minX - pad,
        minY: box.minY - pad,
        maxX: box.maxX + pad,
        maxY: box.maxY + pad,
      });
    }
    // A built tile is rebuilt, with what is drawn into it now, at the next `update`.
    this.release(tile);
  }

  private subpath() {
    this.starts.push(this.pending.length);
    this.boxes.push(emptyBox());
  }

  private resetPath() {
    this.pending = [];
    this.starts = [];
    this.boxes = [];
  }

  private point(x: number, y: number) {
    this.pending.push(x, y);
    this.extend(x, y, x, y);
    this.lastX = x;
    this.lastY = y;
  }

  private extend(minX: number, minY: number, maxX: number, maxY: number) {
    const b = this.boxes[this.boxes.length - 1]!;
    if (minX < b.minX) b.minX = minX;
    if (minY < b.minY) b.minY = minY;
    if (maxX > b.maxX) b.maxX = maxX;
    if (maxY > b.maxY) b.maxY = maxY;
  }

  private styleId(style: unknown): number {
    const key = this.styleKey(style);
    let id = this.styleIds.get(key);
    if (id === undefined) {
      id = this.styles.push(style) - 1;
      this.styleIds.set(key, id);
    }
    return id;
  }

  private styleKey(style: unknown): string {
    if (style === null || typeof style !== 'object') return `${typeof style}:${String(style)}`;
    if (Array.isArray(style)) return `[${style.map((s) => this.styleKey(s)).join(',')}]`;
    if (Object.getPrototypeOf(style) !== Object.prototype) return `#${this.objectId(style)}`;
    return `{${Object.entries(style)
      .map(([k, v]) => `${k}=${this.styleKey(v)}`)
      .join(',')}}`;
  }

  private objectId(value: object) {
    let id = this.objectIds.get(value);
    if (id === undefined) this.objectIds.set(value, (id = this.nextObjectId++));
    return id;
  }
}

/**
 * The larger side of what a container draws, its tiled layers' unbuilt tiles included (tiled
 * layers are drawn untransformed in it).
 */
export function drawnSize(container: Container): number {
  const local = container.getLocalBounds();
  let { minX, minY, maxX, maxY } = local;
  if (local.width <= 0 && local.height <= 0)
    [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  const visit = (node: Container) => {
    if (node instanceof TiledGraphics) {
      const box = node.recordedBounds;
      if (box) {
        minX = Math.min(minX, box.minX);
        minY = Math.min(minY, box.minY);
        maxX = Math.max(maxX, box.maxX);
        maxY = Math.max(maxY, box.maxY);
      }
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(container);
  return maxX >= minX ? Math.max(maxX - minX, maxY - minY) : 0;
}

/** Contexts a `TiledGraphics` rebuilds from its own record: `slimGraphics` drops all of theirs. */
export const replayable = new WeakSet<object>();

function emptyBox(): ViewBox {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}

function grow(box: ViewBox, by: ViewBox) {
  if (by.minX < box.minX) box.minX = by.minX;
  if (by.minY < box.minY) box.minY = by.minY;
  if (by.maxX > box.maxX) box.maxX = by.maxX;
  if (by.maxY > box.maxY) box.maxY = by.maxY;
}

/** How far a stroke reaches past its path, as Pixi bounds it (miter joins aside). */
function strokePad(style: unknown) {
  const { width = 1, alignment = 0.5 } = (style ?? {}) as { width?: number; alignment?: number };
  return width * (1 - alignment);
}

function overlaps(a: ViewBox, b: ViewBox) {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

function replay(graphics: Graphics, ops: Floats, styles: readonly unknown[]) {
  ops.trim();
  const d = ops.data;
  for (let i = 0; i < ops.length;) {
    switch (d[i++]) {
      case POLY: {
        const close = d[i++] === 1;
        const n = d[i++]!;
        graphics.poly(Array.from(d.subarray(i, i + n)), close);
        i += n;
        break;
      }
      case CIRCLE:
        graphics.circle(d[i]!, d[i + 1]!, d[i + 2]!);
        i += 3;
        break;
      case RECT:
        graphics.rect(d[i]!, d[i + 1]!, d[i + 2]!, d[i + 3]!);
        i += 4;
        break;
      case ROUND_RECT:
        graphics.roundRect(d[i]!, d[i + 1]!, d[i + 2]!, d[i + 3]!, d[i + 4]!);
        i += 5;
        break;
      case ARC:
        graphics.arc(d[i]!, d[i + 1]!, d[i + 2]!, d[i + 3]!, d[i + 4]!, d[i + 5] === 1);
        i += 6;
        break;
      case MOVE:
        graphics.moveTo(d[i]!, d[i + 1]!);
        i += 2;
        break;
      case LINE:
        graphics.lineTo(d[i]!, d[i + 1]!);
        i += 2;
        break;
      case CLOSE:
        graphics.closePath();
        break;
      case BEGIN:
        graphics.beginPath();
        break;
      case CUT:
        graphics.cut();
        break;
      case FILL: {
        const style = d[i++]!;
        graphics.fill(style >= 0 ? (styles[style] as FillInput) : undefined);
        break;
      }
      case STROKE: {
        const style = d[i++]!;
        graphics.stroke(style >= 0 ? (styles[style] as StrokeInput) : undefined);
        break;
      }
      default:
        throw new Error(`Unknown tile drawing call at ${i - 1}`);
    }
  }
}
