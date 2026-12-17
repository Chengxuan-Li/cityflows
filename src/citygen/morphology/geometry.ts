import { inside, segmentDistance, signedArea } from '../buildings';
import type { Point } from '../streets';

/**
 * TASK-556: plane geometry for the morphology generators, with the operations `streets.ts` allows
 * (`+ - * /`, `sqrt`, `min`, `max`, `abs`): no angle is ever computed. Rings are arrays of points
 * without the closing repeat; x east, y north; a positive area is counter-clockwise.
 */

export { inside, segmentDistance, signedArea };
export type { Point };

export const add = (a: Point, b: Point, s = 1): Point => ({ x: a.x + b.x * s, y: a.y + b.y * s });
export const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Point, s: number): Point => ({ x: a.x * s, y: a.y * s });
export const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
export const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x;
export const len = (a: Point) => Math.sqrt(a.x * a.x + a.y * a.y);
export const dist = (a: Point, b: Point) => len(sub(a, b));
export const lerp = (a: Point, b: Point, t: number): Point => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});
export const unit = (a: Point): Point => {
  const l = len(a);
  return { x: a.x / l, y: a.y / l };
};
/** The left normal: inward for a counter-clockwise ring. */
export const left = (u: Point): Point => ({ x: -u.y, y: u.x });

/** Where line p + s·u meets line q + t·v; null for (nearly) parallel lines. */
export function meet(p: Point, u: Point, q: Point, v: Point): Point | null {
  const c = cross(u, v);
  if (Math.abs(c) < 1e-6) return null;
  return add(p, u, cross(sub(q, p), v) / c);
}

export function polylineLength(points: readonly Point[]): number {
  let total = 0;
  for (let k = 1; k < points.length; k++) total += dist(points[k - 1]!, points[k]!);
  return total;
}

export function pointSegment(p: Point, a: Point, b: Point): number {
  const d = sub(b, a);
  const dd = dot(d, d);
  const t = dd === 0 ? 0 : Math.max(0, Math.min(1, dot(sub(p, a), d) / dd));
  return dist(p, add(a, d, t));
}

export function pointPolyline(p: Point, line: readonly Point[]): number {
  let best = Infinity;
  for (let k = 1; k < line.length; k++)
    best = Math.min(best, pointSegment(p, line[k - 1]!, line[k]!));
  return best;
}

export function centroid(ring: readonly Point[]): Point {
  const o = ring[0]!;
  let area = 0,
    x = 0,
    y = 0;
  for (let i = 1; i + 1 < ring.length; i++) {
    const a = sub(ring[i]!, o),
      b = sub(ring[i + 1]!, o);
    const c = cross(a, b);
    area += c;
    x += (a.x + b.x) * c;
    y += (a.y + b.y) * c;
  }
  if (area === 0) return o;
  return { x: o.x + x / (3 * area), y: o.y + y / (3 * area) };
}

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
export function boxOf(points: readonly Point[]): Box {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
}
export const boxesMeet = (a: Box, b: Box, margin = 0) =>
  a.minX <= b.maxX + margin &&
  b.minX <= a.maxX + margin &&
  a.minY <= b.maxY + margin &&
  b.minY <= a.maxY + margin;

/** Consecutive points closer than `eps` merged, and the closing repeat dropped. */
export function cleanRing(ring: readonly Point[], eps = 1e-3): Point[] {
  const out: Point[] = [];
  for (const p of ring) if (!out.length || dist(out.at(-1)!, p) > eps) out.push(p);
  while (out.length > 1 && dist(out[0]!, out.at(-1)!) <= eps) out.pop();
  // Collinear points (a straight run) carry nothing.
  for (let i = 0; out.length > 3 && i < out.length;) {
    const a = out[(i + out.length - 1) % out.length]!,
      b = out[i]!,
      c = out[(i + 1) % out.length]!;
    if (
      Math.abs(cross(sub(b, a), sub(c, b))) < 1e-6 * (dist(a, b) + dist(b, c)) &&
      dot(sub(b, a), sub(c, b)) > 0
    )
      out.splice(i, 1);
    else i++;
  }
  return out;
}

/** Whether no two non-neighbouring edges of the ring meet or touch. */
export function isSimple(ring: readonly Point[]): boolean {
  const n = ring.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segmentDistance(ring[i]!, ring[(i + 1) % n]!, ring[j]!, ring[(j + 1) % n]!) < 1e-6)
        return false;
    }
  return true;
}

export function isConvex(ring: readonly Point[]): boolean {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % n]!,
      c = ring[(i + 2) % n]!;
    if (cross(sub(b, a), sub(c, b)) < -1e-9) return false;
  }
  return true;
}

/** The ring clipped by the half-plane left of the directed line a→b (Sutherland–Hodgman). */
function clipHalf(ring: readonly Point[], a: Point, b: Point): Point[] {
  const d = sub(b, a);
  const side = (p: Point) => cross(d, sub(p, a));
  const out: Point[] = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!,
      q = ring[(i + 1) % ring.length]!;
    const sp = side(p),
      sq = side(q);
    if (sp >= 0) out.push(p);
    if ((sp > 0 && sq < 0) || (sp < 0 && sq > 0)) out.push(lerp(p, q, sp / (sp - sq)));
  }
  return out;
}

/** A ring clipped by a convex counter-clockwise ring. */
export function clipConvex(ring: readonly Point[], convex: readonly Point[]): Point[] {
  let out: Point[] = [...ring];
  for (let i = 0; i < convex.length && out.length >= 3; i++)
    out = clipHalf(out, convex[i]!, convex[(i + 1) % convex.length]!);
  return out.length >= 3 ? cleanRing(out) : [];
}

/** Ear clipping of a simple counter-clockwise ring into triangles. */
export function triangulate(ring: readonly Point[]): [Point, Point, Point][] {
  const pts = [...ring];
  if (signedArea(pts) < 0) pts.reverse();
  const out: [Point, Point, Point][] = [];
  let guard = 0;
  while (pts.length > 3 && guard++ < 10_000) {
    let cut = false;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i + pts.length - 1) % pts.length]!,
        b = pts[i]!,
        c = pts[(i + 1) % pts.length]!;
      if (cross(sub(b, a), sub(c, b)) <= 0) continue;
      const tri = [a, b, c];
      if (pts.some((p) => p !== a && p !== b && p !== c && strictlyInsideTriangle(p, tri)))
        continue;
      out.push([a, b, c]);
      pts.splice(i, 1);
      cut = true;
      break;
    }
    if (!cut) break;
  }
  if (pts.length === 3) out.push([pts[0]!, pts[1]!, pts[2]!]);
  return out;
}

function strictlyInsideTriangle(p: Point, [a, b, c]: Point[]): boolean {
  return (
    cross(sub(b!, a!), sub(p, a!)) > 1e-9 &&
    cross(sub(c!, b!), sub(p, b!)) > 1e-9 &&
    cross(sub(a!, c!), sub(p, c!)) > 1e-9
  );
}

/** The area two simple rings share: `a` clipped by each triangle of `b`. */
export function overlapArea(a: readonly Point[], b: readonly Point[]): number {
  const ba = boxOf(a),
    bb = boxOf(b);
  if (!boxesMeet(ba, bb)) return 0;
  const ccw = signedArea([...a]) < 0 ? [...a].reverse() : a;
  let total = 0;
  for (const [p, q, r] of triangulate(b)) {
    let clipped: Point[] = [...ccw];
    for (const [s, t] of [
      [p, q],
      [q, r],
      [r, p],
    ] as const) {
      clipped = clipHalf(clipped, s, t);
      if (clipped.length < 3) break;
    }
    if (clipped.length >= 3) total += Math.abs(signedArea(clipped));
  }
  return total;
}

/** Whether `inner` lies inside `outer`, edges allowed to touch within `eps`. */
export function contains(outer: readonly Point[], inner: readonly Point[], eps = 0.01): boolean {
  const area = Math.abs(signedArea([...inner]));
  return Math.abs(overlapArea(inner, outer) - area) <= eps * Math.max(1, Math.sqrt(area));
}

/**
 * The ring's oriented bounding box of least area: one of its edge directions (exact for a convex
 * hull, close for the rest). `u` along the long side.
 */
export function orientedBox(ring: readonly Point[]): {
  centre: Point;
  u: Point;
  v: Point;
  length: number;
  width: number;
} {
  let best: { centre: Point; u: Point; v: Point; length: number; width: number } | null = null;
  let bestArea = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const e = sub(ring[(i + 1) % ring.length]!, ring[i]!);
    if (len(e) < 1e-6) continue;
    const u = unit(e),
      v = left(u);
    let u0 = Infinity,
      u1 = -Infinity,
      v0 = Infinity,
      v1 = -Infinity;
    for (const p of ring) {
      u0 = Math.min(u0, dot(p, u));
      u1 = Math.max(u1, dot(p, u));
      v0 = Math.min(v0, dot(p, v));
      v1 = Math.max(v1, dot(p, v));
    }
    const area = (u1 - u0) * (v1 - v0);
    if (area < bestArea - 1e-9) {
      bestArea = area;
      const centre = add(scale(u, (u0 + u1) / 2), v, (v0 + v1) / 2);
      best =
        u1 - u0 >= v1 - v0
          ? { centre, u, v, length: u1 - u0, width: v1 - v0 }
          : { centre, u: v, v: scale(u, -1), length: v1 - v0, width: u1 - u0 };
    }
  }
  if (!best) throw new Error('A ring without extent has no box');
  return best;
}

/** The narrowest extent of the ring: its oriented box's width. */
export const minWidth = (ring: readonly Point[]) => orientedBox(ring).width;

/**
 * A simple ring cut by the line through `p` along `d`: the pieces left and right of it. The
 * crossings are paired along the line, so a concave ring gives every piece.
 */
export function splitRing(
  ring: readonly Point[],
  p: Point,
  d: Point,
): { left: Point[][]; right: Point[][] } {
  const n = ring.length;
  const s = ring.map((q) => cross(d, sub(q, p)));
  // A vertex on the line is moved off it by a hair, so every crossing lies inside an edge.
  for (let i = 0; i < n; i++) if (Math.abs(s[i]!) < 1e-9) s[i] = 1e-9;
  interface V {
    p: Point;
    crossing: boolean;
    t: number;
    next: number;
    jump: number;
  }
  const list: V[] = [];
  for (let i = 0; i < n; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % n]!;
    list.push({ p: a, crossing: false, t: 0, next: -1, jump: -1 });
    if (s[i]! > 0 !== s[(i + 1) % n]! > 0) {
      const q = lerp(a, b, s[i]! / (s[i]! - s[(i + 1) % n]!));
      list.push({ p: q, crossing: true, t: dot(sub(q, p), d), next: -1, jump: -1 });
    }
  }
  list.forEach((v, i) => (v.next = (i + 1) % list.length));
  const crossings = list.map((v, i) => (v.crossing ? i : -1)).filter((i) => i >= 0);
  if (!crossings.length) {
    const side = s.some((x) => x > 0) ? 'left' : 'right';
    return side === 'left' ? { left: [[...ring]], right: [] } : { left: [], right: [[...ring]] };
  }
  const sorted = [...crossings].sort((a, b) => list[a]!.t - list[b]!.t);
  for (let k = 0; k + 1 < sorted.length; k += 2) {
    list[sorted[k]!]!.jump = sorted[k + 1]!;
    list[sorted[k + 1]!]!.jump = sorted[k]!;
  }
  const used = new Uint8Array(list.length);
  const out = { left: [] as Point[][], right: [] as Point[][] };
  for (let start = 0; start < list.length; start++) {
    if (used[start] || list[start]!.crossing) continue;
    const piece: Point[] = [];
    let i = start;
    let guard = 0;
    do {
      used[i] = 1;
      piece.push(list[i]!.p);
      if (list[i]!.crossing && piece.length > 1) {
        i = list[i]!.jump;
        piece.push(list[i]!.p);
        used[i] = 1;
      }
      i = list[i]!.next;
    } while (i !== start && guard++ < 4 * list.length);
    const ring2 = cleanRing(piece);
    if (ring2.length < 3 || Math.abs(signedArea(ring2)) < 1e-6) continue;
    const c = centroid(ring2);
    (cross(d, sub(c, p)) > 0 ? out.left : out.right).push(ring2);
  }
  return out;
}

/** Distance from a ring's boundary to a segment; 0 where they cross. */
export function ringSegment(ring: readonly Point[], a: Point, b: Point): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++)
    best = Math.min(best, segmentDistance(ring[i]!, ring[(i + 1) % ring.length]!, a, b));
  return best;
}
