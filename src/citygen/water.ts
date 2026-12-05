import type { LineClass, Point } from './streets';

/**
 * TASK-461: a river through a plan. Its centreline is a polyline running past the plan at both
 * ends; the water is the band of `RIVER_HALF_M` either side, written as one closed
 * `natural=water` way. A street keeps clear of the centreline by `STREET_CLEAR_M`, a junction by
 * `JUNCTION_CLEAR_M`; a link of a collector or arterial that crosses the river once, steeply
 * enough, becomes a bridge (`bridge=yes`, `layer=1`) from junction to junction, so it meets the
 * ground at both ends; every other link near the water is left out, and streets left with a dead
 * end are cut back. Distances are compared squared: no root is needed.
 */

export const RIVER_HALF_M = 20;
/** A street's centreline this far from the river's leaves a bank of at least 3 m beside a 2+2
 * street with its footways. */
export const STREET_CLEAR_M = RIVER_HALF_M + 12;
/** A junction this far from the river's centreline keeps its outline on land. */
export const JUNCTION_CLEAR_M = RIVER_HALF_M + 20;
/** A bridge crosses the river at least 45 degrees to its flow: the cosine at most 0.7. */
export const MAX_BRIDGE_COS = 0.7;
/** Spacing of the centreline's points. */
export const RIVER_STEP_M = 25;

export interface CutLink {
  a: number;
  b: number;
  line: LineClass;
  points: Point[];
  dropped: boolean;
  bridge: boolean;
}

const cross = (o: Point, a: Point, b: Point) =>
  (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** The squared distance from `p` to the segment `a`-`b`. */
function pointSegment2(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  const t =
    length2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2));
  const ex = p.x - a.x - t * dx,
    ey = p.y - a.y - t * dy;
  return ex * ex + ey * ey;
}

/** Whether the segments `a`-`b` and `c`-`d` cross or touch. */
function segmentsMeet(a: Point, b: Point, c: Point, d: Point): boolean {
  const d1 = cross(a, b, c),
    d2 = cross(a, b, d),
    d3 = cross(c, d, a),
    d4 = cross(c, d, b);
  return d1 * d2 <= 0 && d3 * d4 <= 0;
}

/** The squared distance between two segments. */
function segmentSegment2(a: Point, b: Point, c: Point, d: Point): number {
  if (segmentsMeet(a, b, c, d)) return 0;
  return Math.min(
    pointSegment2(a, c, d),
    pointSegment2(b, c, d),
    pointSegment2(c, a, b),
    pointSegment2(d, a, b),
  );
}

/** The squared gap between the bounding boxes of `a`-`b` and `c`-`d`, a lower bound of the
 * squared distance between the segments. */
function boxGap2(a: Point, b: Point, c: Point, d: Point): number {
  const gx = Math.max(
    0,
    Math.min(c.x, d.x) - Math.max(a.x, b.x),
    Math.min(a.x, b.x) - Math.max(c.x, d.x),
  );
  const gy = Math.max(
    0,
    Math.min(c.y, d.y) - Math.max(a.y, b.y),
    Math.min(a.y, b.y) - Math.max(c.y, d.y),
  );
  return gx * gx + gy * gy;
}

/** A pair of segments whose boxes lie this much farther apart than the nearest pair so far
 * cannot be nearer (m², far above the rounding of either reading). */
const BOX_MARGIN_M2 = 1e-6;

/** The squared distance from a polyline to the river's centreline. Pairs of segments whose
 * bounding boxes lie farther apart than the nearest pair found are skipped: the minimum is the
 * same, and the plan with it (TASK-464's preview at the largest size). */
export function riverDistance2(points: Point[], river: Point[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < points.length; i++)
    for (let k = 0; k + 1 < river.length; k++) {
      const [a, b, c, d] = [points[i]!, points[i + 1]!, river[k]!, river[k + 1]!];
      if (boxGap2(a, b, c, d) > best + BOX_MARGIN_M2) continue;
      best = Math.min(best, segmentSegment2(a, b, c, d));
    }
  if (points.length === 1)
    for (let k = 0; k + 1 < river.length; k++) {
      const [p, c, d] = [points[0]!, river[k]!, river[k + 1]!];
      if (boxGap2(p, p, c, d) > best + BOX_MARGIN_M2) continue;
      best = Math.min(best, pointSegment2(p, c, d));
    }
  return best;
}

/** Where a polyline crosses the centreline: the river segment of each crossing. */
export function riverCrossings(points: Point[], river: Point[]): number[] {
  const crossings: number[] = [];
  for (let i = 0; i + 1 < points.length; i++)
    for (let k = 0; k + 1 < river.length; k++)
      if (segmentsMeet(points[i]!, points[i + 1]!, river[k]!, river[k + 1]!)) crossings.push(k);
  return crossings;
}

/**
 * Leave out what the river covers and make the bridges. `arms` counts the other arms at a junction
 * that are not links (an arterial's run past the plan), `keep` names junctions whose links stay
 * (a roundabout). Returns the junctions that lost a link.
 */
export function cutRiver(
  river: Point[],
  junctions: (Point | null)[],
  links: CutLink[],
  arms: (junction: number) => number,
  keep: (junction: number) => boolean,
): Set<number> {
  const junctionClear2 = JUNCTION_CLEAR_M * JUNCTION_CLEAR_M;
  const streetClear2 = STREET_CLEAR_M * STREET_CLEAR_M;
  const wet = junctions.map((p) => p !== null && riverDistance2([p], river) < junctionClear2);
  const touched = new Set<number>();
  const drop = (link: CutLink) => {
    link.dropped = true;
    touched.add(link.a);
    touched.add(link.b);
  };
  for (const link of links) {
    if (link.dropped) continue;
    if (wet[link.a] || wet[link.b]) {
      drop(link);
      continue;
    }
    if (riverDistance2(link.points, river) >= streetClear2) continue;
    const crossings = riverCrossings(link.points, river);
    const a = link.points[0]!,
      b = link.points.at(-1)!;
    let steep = false;
    if (crossings.length === 1) {
      const r0 = river[crossings[0]!]!,
        r1 = river[crossings[0]! + 1]!;
      const ux = b.x - a.x,
        uy = b.y - a.y,
        vx = r1.x - r0.x,
        vy = r1.y - r0.y;
      const dot = ux * vx + uy * vy;
      steep =
        dot * dot <= MAX_BRIDGE_COS * MAX_BRIDGE_COS * (ux * ux + uy * uy) * (vx * vx + vy * vy);
    }
    if (link.line !== 'local' && steep && !keep(link.a) && !keep(link.b)) link.bridge = true;
    else drop(link);
  }
  // Cut back dead ends until every junction left has two arms or more.
  const degree = junctions.map((_, j) => arms(j));
  for (const link of links)
    if (!link.dropped) {
      degree[link.a]!++;
      degree[link.b]!++;
    }
  for (let changed = true; changed;) {
    changed = false;
    for (const link of links) {
      if (link.dropped || (degree[link.a]! > 1 && degree[link.b]! > 1)) continue;
      if (keep(link.a) || keep(link.b)) continue;
      drop(link);
      degree[link.a]!--;
      degree[link.b]!--;
      changed = true;
    }
  }
  return touched;
}

/** The water: the band either side of the centreline, banks from normals of its neighbours. */
export function riverPolygon(river: Point[]): Point[] {
  const left: Point[] = [],
    right: Point[] = [];
  for (let i = 0; i < river.length; i++) {
    const before = river[Math.max(0, i - 1)]!,
      after = river[Math.min(river.length - 1, i + 1)]!;
    const dx = after.x - before.x,
      dy = after.y - before.y;
    const length = Math.sqrt(dx * dx + dy * dy);
    const nx = (-dy / length) * RIVER_HALF_M,
      ny = (dx / length) * RIVER_HALF_M;
    const p = river[i]!;
    left.push({ x: p.x + nx, y: p.y + ny });
    right.push({ x: p.x - nx, y: p.y - ny });
  }
  return [...left, ...right.reverse()];
}
