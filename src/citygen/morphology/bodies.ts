import {
  dist,
  isConvex,
  isSimple,
  lerp,
  minWidth,
  orientedBox,
  ringSegment,
  signedArea,
  splitRing,
  type Point,
} from './geometry';

/**
 * TASK-558: a footprint too large for one building, cut into bodies along party walls. A body
 * over `maxArea` m², or a convex one wider than `maxWidth` (one roof over it would rise into a
 * pyramid), is halved square to its long side, at its middle or a little off it where the middle
 * leaves a piece too narrow; pieces narrower than `minWidth` or under `minArea` are not cut off.
 * The bodies tile the ring, so they stand wall to wall. Where no cut gives clean pieces the body
 * stays whole.
 */
export function bodies(
  ring: readonly Point[],
  rule: { maxArea: number; maxWidth: number; minWidth: number; minArea: number },
): Point[][] {
  const out: Point[][] = [];
  const queue: Point[][] = [[...ring]];
  for (let guard = 0; queue.length && guard < 256; guard++) {
    const body = queue.pop()!;
    const area = signedArea(body);
    const tooBig = area > rule.maxArea || (isConvex(body) && minWidth(body) > rule.maxWidth);
    const pieces = tooBig ? halve(body, rule) : null;
    if (pieces) queue.push(...pieces);
    else out.push(body);
  }
  out.push(...queue);
  return out;
}

function halve(
  body: readonly Point[],
  rule: { minWidth: number; minArea: number },
): Point[][] | null {
  const box = orientedBox(body);
  for (const t of [0, 0.1, -0.1, 0.2, -0.2]) {
    const at = {
      x: box.centre.x + box.u.x * t * box.length,
      y: box.centre.y + box.u.y * t * box.length,
    };
    const { left, right } = splitRing(body, at, box.v);
    const pieces = [...left, ...right].map((p) => (signedArea(p) < 0 ? [...p].reverse() : p));
    if (pieces.length < 2) continue;
    if (
      pieces.every(
        (p) => isSimple(p) && signedArea(p) >= rule.minArea && minWidth(p) >= rule.minWidth,
      )
    )
      return pieces;
  }
  return null;
}

/** Whether a body fronts the ring's edge: one of its sides, 3 m or longer, lies on it (within
 * `eps` metres). A body that does not stands inside the block, where a court is left instead. */
export function onEdge(body: readonly Point[], ring: readonly Point[], eps = 0.5): boolean {
  return body.some((p, i) => {
    const q = body[(i + 1) % body.length]!;
    if (dist(p, q) < 3) return false;
    const mid = lerp(p, q, 0.5);
    return ringSegment(ring, mid, mid) <= eps && ringSegment(ring, p, p) <= eps;
  });
}
