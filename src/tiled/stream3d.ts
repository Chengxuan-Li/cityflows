import type { CoreRecords } from './core-run';
import { pointOnLine } from './detail';

/**
 * Tiled region, phase C2: the pure parts of the 3D view's streaming and traffic. Which 3D tiles
 * are wanted and in what order (those in the view first, each group nearest the camera's target
 * first), when a far tile is covered by the near tiles under it, and where a car stands: a box
 * along its road's line from the loaded map tiles, as an instance matrix.
 */

/** A tile's square on the ground, world metres (x east, z south). */
export interface TileSquare {
  key: string;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

/** From (x, z) to the nearest point of the square; 0 inside. */
export function distanceToSquare(t: TileSquare, x: number, z: number) {
  const dx = Math.max(t.minX - x, 0, x - t.maxX);
  const dz = Math.max(t.minZ - z, 0, z - t.maxZ);
  return Math.hypot(dx, dz);
}

/** The keys of `tiles` within `radiusM` of `target` (by their square's nearest point): those
 * `inView` first, then the rest, each nearest first, then by key. */
export function tilesByPriority(
  tiles: Iterable<TileSquare>,
  target: { x: number; z: number },
  radiusM: number,
  inView: (key: string) => boolean,
) {
  const out: { key: string; d: number; seen: number }[] = [];
  for (const t of tiles) {
    const d = distanceToSquare(t, target.x, target.z);
    if (d <= radiusM) out.push({ key: t.key, d, seen: inView(t.key) ? 0 : 1 });
  }
  out.sort((a, b) => a.seen - b.seen || a.d - b.d || (a.key < b.key ? -1 : 1));
  return out.map((t) => t.key);
}

/** Whether every near tile that exists under far tile (`c`, `r`) is loaded (`perFar` near tiles
 * a side; near keys `<i>_<j>`): the far tile then has nothing to show. A far tile with no near
 * tile under it is never covered. */
export function farCovered(
  c: number,
  r: number,
  perFar: number,
  exists: (key: string) => boolean,
  loaded: (key: string) => boolean,
) {
  let any = false;
  for (let i = c * perFar; i < (c + 1) * perFar; i++)
    for (let j = r * perFar; j < (r + 1) * perFar; j++) {
      const key = `${i}_${j}`;
      if (!exists(key)) continue;
      if (!loaded(key)) return false;
      any = true;
    }
  return any;
}

/** The instance matrix (column-major, three's order) at `out[at..at + 16]` of a box standing at
 * (x, y, z), its length turned to `heading` (radians, in the ground plane of x east and y south,
 * which is three's x and z). */
export function carMatrix(
  out: Float32Array,
  at: number,
  x: number,
  y: number,
  z: number,
  heading: number,
) {
  const c = Math.cos(heading),
    s = Math.sin(heading);
  // Local x (the length) to (cos, 0, sin); local z (the width) to (-sin, 0, cos); y up.
  out[at] = c;
  out[at + 1] = 0;
  out[at + 2] = s;
  out[at + 3] = 0;
  out[at + 4] = 0;
  out[at + 5] = 1;
  out[at + 6] = 0;
  out[at + 7] = 0;
  out[at + 8] = -s;
  out[at + 9] = 0;
  out[at + 10] = c;
  out[at + 11] = 0;
  out[at + 12] = x;
  out[at + 13] = y;
  out[at + 14] = z;
  out[at + 15] = 1;
}

/** Lines by road, as the map tiles carry them. */
export interface RoadLines {
  offsets: Uint32Array;
  xy: Float32Array;
  cum: Float32Array;
}

/**
 * The coarse cars: each record (but those `skip` marks, the puppets) whose road's line is loaded
 * (`roadTile`, its line there `roadLine`), at its share of that line, standing at `liftM` above its
 * road's surface there (`heightOf(road, share)`, 0 without: phase D's raised roads) over the
 * ground there (`groundOf(x, z)`, 0 without: a place with terrain), as an instance matrix in
 * `matrix` and its record in `record`. Returns how many; at most `record`'s length.
 */
export function placeCars(
  records: Pick<CoreRecords, 'count' | 'road' | 'along'>,
  roadTile: readonly (RoadLines | null | undefined)[],
  roadLine: ReadonlyMap<number, number>,
  skip: Uint8Array | null,
  liftM: number,
  matrix: Float32Array,
  record: Int32Array,
  heightOf?: (road: number, share: number) => number,
  groundOf?: (x: number, z: number) => number,
  /** Whether a car at (x, z) may show (the view's frustum): the others are left out. */
  shows?: (x: number, z: number) => boolean,
) {
  const point = { x: 0, y: 0, heading: 0 };
  let n = 0;
  for (let i = 0; i < records.count && n < record.length; i++) {
    if (skip?.[i]) continue;
    const road = records.road[i]!;
    const tile = roadTile[road];
    if (!tile) continue;
    const line = roadLine.get(road)!;
    const total = tile.cum[tile.offsets[line + 1]! - 1]! - tile.cum[tile.offsets[line]!]!;
    pointOnLine(tile.offsets, tile.xy, tile.cum, line, records.along[i]! * total, point);
    if (shows && !shows(point.x, point.y)) continue;
    const y =
      liftM +
      (heightOf ? heightOf(road, records.along[i]!) : 0) +
      (groundOf ? groundOf(point.x, point.y) : 0);
    carMatrix(matrix, 16 * n, point.x, y, point.y, point.heading);
    record[n++] = i;
  }
  return n;
}

/** The share of line `l` (of `offsets`, `xy`, `cum`, as the map tiles carry them) at its point
 * nearest (`x`, `y`), 0 to 1. */
export function shareOnLine(
  offsets: Uint32Array,
  xy: Float32Array,
  cum: Float32Array,
  l: number,
  x: number,
  y: number,
) {
  const a = offsets[l]!,
    b = offsets[l + 1]! - 1;
  const total = cum[b]! - cum[a]!;
  if (b <= a || total <= 0) return 0;
  let best = Infinity,
    at = 0;
  for (let k = a; k < b; k++) {
    const x0 = xy[2 * k]!,
      y0 = xy[2 * k + 1]!;
    const dx = xy[2 * k + 2]! - x0,
      dy = xy[2 * k + 3]! - y0;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - x0) * dx + (y - y0) * dy) / len2)) : 0;
    const d = (x0 + dx * t - x) ** 2 + (y0 + dy * t - y) ** 2;
    if (d < best) {
      best = d;
      at = cum[k]! - cum[a]! + t * (cum[k + 1]! - cum[k]!);
    }
  }
  return at / total;
}

/** The median and the 95th percentile of `values`. */
export function quantiles(values: readonly number[]) {
  if (!values.length) return { median: 0, p95: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
  return { median: at(0.5), p95: at(0.95) };
}
