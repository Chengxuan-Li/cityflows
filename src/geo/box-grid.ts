import type { Vec2 } from './vec2';

// TASK-523 (the 3D build's garbage): a box index and a point-in-ring test whose queries allocate
// nothing. Flatbush makes two arrays a search, and polyline.ts's `pointInPolygon` a call; a focus
// build runs hundreds of thousands of them.

/** Boxes (x0, y0, x1, y1 each, in `boxes`) in a uniform grid of cells, in typed arrays. A box is
 * listed in every cell it meets; a query visits each box once. */
export class BoxGrid {
  private readonly x0: number;
  private readonly y0: number;
  private readonly cell: number;
  private readonly nx: number;
  private readonly ny: number;
  private readonly start: Int32Array;
  private readonly items: Int32Array;
  private readonly seen: Uint32Array;
  private stamp = 0;

  constructor(
    readonly boxes: Float64Array,
    cellM: number,
  ) {
    const n = boxes.length / 4;
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      x0 = Math.min(x0, boxes[4 * i]!);
      y0 = Math.min(y0, boxes[4 * i + 1]!);
      x1 = Math.max(x1, boxes[4 * i + 2]!);
      y1 = Math.max(y1, boxes[4 * i + 3]!);
    }
    if (!n) x0 = y0 = x1 = y1 = 0;
    // Coarser cells where the boxes would fill too many: at most 2^22 cells, and about eight
    // listings a box on average beyond a million.
    let cell = Math.max(cellM, 1e-3);
    const listings = (size: number) => {
      let total = 0;
      for (let i = 0; i < n; i++)
        total +=
          (Math.floor((boxes[4 * i + 2]! - x0) / size) -
            Math.floor((boxes[4 * i]! - x0) / size) +
            1) *
          (Math.floor((boxes[4 * i + 3]! - y0) / size) -
            Math.floor((boxes[4 * i + 1]! - y0) / size) +
            1);
      return total;
    };
    while (
      (Math.floor((x1 - x0) / cell) + 1) * (Math.floor((y1 - y0) / cell) + 1) > 1 << 22 ||
      listings(cell) > 8 * n + 1e6
    )
      cell *= 2;
    this.x0 = x0;
    this.y0 = y0;
    this.cell = cell;
    this.nx = Math.floor((x1 - x0) / cell) + 1;
    this.ny = Math.floor((y1 - y0) / cell) + 1;
    const start = new Int32Array(this.nx * this.ny + 1);
    for (let i = 0; i < n; i++)
      this.cells(i, (c) => {
        start[c + 1]!++;
      });
    for (let c = 0; c < this.nx * this.ny; c++) start[c + 1]! += start[c]!;
    const fill = start.slice(0, -1);
    const items = new Int32Array(start[this.nx * this.ny]!);
    for (let i = 0; i < n; i++)
      this.cells(i, (c) => {
        items[fill[c]!++] = i;
      });
    this.start = start;
    this.items = items;
    this.seen = new Uint32Array(n);
  }

  private cells(i: number, each: (cell: number) => void) {
    const b = this.boxes;
    const cx0 = this.column(b[4 * i]!),
      cx1 = this.column(b[4 * i + 2]!),
      cy0 = this.row(b[4 * i + 1]!),
      cy1 = this.row(b[4 * i + 3]!);
    for (let y = cy0; y <= cy1; y++) for (let x = cx0; x <= cx1; x++) each(y * this.nx + x);
  }

  private column(x: number) {
    return Math.min(this.nx - 1, Math.max(0, Math.floor((x - this.x0) / this.cell)));
  }

  private row(y: number) {
    return Math.min(this.ny - 1, Math.max(0, Math.floor((y - this.y0) / this.cell)));
  }

  /** Calls `visit` once for each box that meets the query box, until it returns true. */
  forEach(minX: number, minY: number, maxX: number, maxY: number, visit: (i: number) => unknown) {
    const b = this.boxes;
    if (!b.length) return;
    const stamp = (this.stamp = (this.stamp + 1) >>> 0) || (this.seen.fill(0), (this.stamp = 1));
    const cx0 = this.column(minX),
      cx1 = this.column(maxX),
      cy0 = this.row(minY),
      cy1 = this.row(maxY);
    for (let y = cy0; y <= cy1; y++)
      for (let x = cx0; x <= cx1; x++) {
        const c = y * this.nx + x;
        for (let k = this.start[c]!; k < this.start[c + 1]!; k++) {
          const i = this.items[k]!;
          if (this.seen[i] === stamp) continue;
          this.seen[i] = stamp;
          const o = 4 * i;
          if (b[o]! > maxX || b[o + 2]! < minX || b[o + 1]! > maxY || b[o + 3]! < minY) continue;
          if (visit(i) === true) return;
        }
      }
  }
}

/** Whether (x, y) is inside `ring` (closed or not), by its crossings; within `tolerance` of the
 * outline counts as inside, and a negative tolerance takes the crossings alone. */
export function insideRing(x: number, y: number, ring: readonly Vec2[], tolerance = -1): boolean {
  let contains = false;
  const t2 = tolerance < 0 ? -1 : tolerance * tolerance;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = ring[j]!,
      b = ring[i]!;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    if (t2 >= 0) {
      const length2 = dx * dx + dy * dy;
      const t =
        length2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / length2));
      const ex = x - a.x - t * dx,
        ey = y - a.y - t * dy;
      if (ex * ex + ey * ey <= t2) return true;
    }
    if (a.y > y !== b.y > y && x < a.x + (dx * (y - a.y)) / dy) contains = !contains;
  }
  return contains;
}
