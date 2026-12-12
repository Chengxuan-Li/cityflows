import { cumulativeLengths } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CLane, CRoad } from './types';

/**
 * TASK-523 (plan Task 5a, lever 2): a place compiled by detail keeps its geometry's vertices only
 * where the lines bend by more than this. Lübeck and surroundings' lane lines, references and road
 * surfaces are stationed every half metre over transitions and converging shifts; three in four of
 * those vertices lie within 1 cm of the chord between their neighbours.
 */
export const SIMPLIFY_M = 0.01;

/** Distance from `p` to the segment `a`–`b` (not its line: a vertex doubling back is kept). */
const chordDistance = (p: Vec2, a: Vec2, b: Vec2) => {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    length2 = dx * dx + dy * dy;
  const t =
    length2 < 1e-24 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2));
  return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
};

/** Which of the `n` vertices the lines (all `n` long, read by `at(line, i)`) keep: the ends, and
 * the vertices Douglas–Peucker needs to keep every line within `tolM` of itself. */
export function keptVertices(
  n: number,
  lines: number,
  at: (line: number, i: number) => Vec2,
  tolM = SIMPLIFY_M,
): Uint8Array {
  const keep = new Uint8Array(n);
  if (n === 0) return keep;
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1,
      at_ = -1;
    for (let i = a + 1; i < b; i++)
      for (let l = 0; l < lines; l++) {
        const d = chordDistance(at(l, i), at(l, a), at(l, b));
        if (d > worst) [worst, at_] = [d, i];
      }
    if (worst > tolM) {
      keep[at_] = 1;
      stack.push([a, at_], [at_, b]);
    }
  }
  return keep;
}

/** A line or ring with the vertices within `tolM` of its shape left out (a ring's first vertex
 * stays). */
export function simplifyLine(points: Vec2[], tolM = SIMPLIFY_M, closed = false): Vec2[] {
  if (points.length < 3) return points;
  const line = closed ? [...points, points[0]!] : points;
  const keep = keptVertices(line.length, 1, (_, i) => line[i]!, tolM);
  const out = line.filter((_, i) => keep[i]);
  if (closed) out.pop();
  return out.length < (closed ? 3 : 2) ? points : out;
}

/** A road's stations with the vertices its lanes and surface edges do not need: each station is a
 * vertex of every one of them, so they lose the same ones. A road whose lines are not one vertex
 * per station is left as it is. */
export function simplifyStations(road: CRoad, lanes: CLane[], tolM = SIMPLIFY_M): void {
  const n = road.stations.length;
  const own = road.lanes.map((i) => lanes[i]!);
  if (
    n < 3 ||
    road.surface.length !== 2 * n ||
    own.some(
      (lane) => lane.polyline.length !== n || (lane.normals.length && lane.normals.length !== n),
    )
  )
    return;
  const surface = road.surface;
  const at = (line: number, i: number) =>
    line === 0 ? surface[i]! : line === 1 ? surface[2 * n - 1 - i]! : own[line - 2]!.polyline[i]!;
  const keep = keptVertices(n, own.length + 2, at, tolM);
  let kept = 0;
  for (const k of keep) kept += k;
  if (kept === n) return;
  const filter = <T>(_: T, i: number) => keep[i] === 1;
  road.stations = road.stations.filter((_, i) => keep[i] === 1);
  const left = surface.slice(0, n).filter(filter);
  const right = surface.slice(n).reverse().filter(filter).reverse();
  road.surface = [...left, ...right];
  const normals = new Map<Vec2[], Vec2[]>();
  for (const lane of own) {
    lane.polyline = lane.polyline.filter(filter);
    if (lane.normals.length) {
      let shared = normals.get(lane.normals);
      if (!shared) normals.set(lane.normals, (shared = lane.normals.filter(filter)));
      lane.normals = shared;
    }
    lane.cumulative = cumulativeLengths(lane.polyline);
    lane.lengthM = lane.cumulative.at(-1)!;
  }
}
