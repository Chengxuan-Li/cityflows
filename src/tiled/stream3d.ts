/**
 * Tiled region, phase C2: the pure parts of the 3D view's streaming. Which 3D tiles are wanted
 * and in what order (those in the view first, each group nearest the camera's target first), and
 * when a far tile is covered by the near tiles under it. (Where a car stands stays with the
 * traffic display of the app that has cars.)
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

/** The median and the 95th percentile of `values`. */
export function quantiles(values: readonly number[]) {
  if (!values.length) return { median: 0, p95: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
  return { median: at(0.5), p95: at(0.95) };
}
