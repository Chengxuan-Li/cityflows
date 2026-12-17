import {
  add,
  boxOf,
  boxesMeet,
  dist,
  dot,
  inside,
  left,
  overlapArea,
  scale,
  segmentDistance,
  signedArea,
  sub,
  triangulate,
  unit,
  type Box,
  type Point,
} from './geometry';

/**
 * TASK-559: placing buildings on open ground. A `Site` is one simple ring (a plot) and the
 * outlines placed on it so far; a new outline is taken where it stands, grown by its margin,
 * inside the ring, and keeps its spacing from every outline before it (`clear`). The rings the
 * morphologies of TASK-559 place are rectangles in a frame of the plot: `u` along a side, `n` its
 * left normal, so that each rectangle is counter-clockwise.
 */

/** The rectangle from `a0` to `a1` along `u` and `b0` to `b1` along `n` (n = left(u)), from the
 * origin: counter-clockwise. */
export const rectIn = (
  u: Point,
  n: Point,
  a0: number,
  a1: number,
  b0: number,
  b1: number,
  origin: Point = { x: 0, y: 0 },
): Point[] => [
  add(add(origin, u, a0), n, b0),
  add(add(origin, u, a1), n, b0),
  add(add(origin, u, a1), n, b1),
  add(add(origin, u, a0), n, b1),
];

/** A frame along the segment a→b: `u` along it, `n` to its left, coordinates from `a`. */
export function frameAlong(a: Point, b: Point) {
  const u = unit(sub(b, a));
  const n = left(u);
  return {
    u,
    n,
    origin: a,
    length: dist(a, b),
    at: (s: number, t: number) => add(add(a, u, s), n, t),
    rect: (s0: number, s1: number, t0: number, t1: number) => rectIn(u, n, s0, s1, t0, t1, a),
    /** A point's coordinates in the frame. */
    coords: (p: Point) => ({ s: dot(sub(p, a), u), t: dot(sub(p, a), n) }),
  };
}

/** A convex ring grown by `margin` on every side: each corner moved out along both its sides. */
export function grow(ring: readonly Point[], margin: number): Point[] {
  if (margin === 0) return [...ring];
  return ring.map((p, i) => {
    const prev = ring[(i + ring.length - 1) % ring.length]!,
      next = ring[(i + 1) % ring.length]!;
    return add(add(p, unit(sub(p, prev)), margin), unit(sub(p, next)), margin);
  });
}

/** The least distance between two simple rings; 0 where they cross or one holds the other. */
export function ringDistance(a: readonly Point[], b: readonly Point[]): number {
  if (inside(a[0]!, [...b]) || inside(b[0]!, [...a])) return 0;
  let best = Infinity;
  for (let i = 0; i < a.length; i++)
    for (let j = 0; j < b.length; j++)
      best = Math.min(
        best,
        segmentDistance(a[i]!, a[(i + 1) % a.length]!, b[j]!, b[(j + 1) % b.length]!),
      );
  return best;
}

export interface Placed<K extends string> {
  ring: Point[];
  kind: K;
  /** Outlines of one group (a staggered row) may touch each other. */
  group: number;
  box: Box;
}

export class Site<K extends string> {
  readonly placed: Placed<K>[] = [];
  readonly ring: Point[];
  private readonly spacing: (a: K, b: K) => number;
  private readonly tris: [Point, Point, Point][];
  private readonly box: Box;

  /** `spacing(a, b)`: the least distance between outlines of kinds `a` and `b`. */
  constructor(ring: Point[], spacing: (a: K, b: K) => number) {
    this.ring = ring;
    this.spacing = spacing;
    this.tris = triangulate(ring);
    this.box = boxOf(ring);
  }

  /** Whether the ring, grown by `margin`, lies inside the site. */
  fits(ring: readonly Point[], margin: number): boolean {
    const grown = grow(ring, margin);
    const box = boxOf(grown);
    if (
      box.minX < this.box.minX ||
      box.maxX > this.box.maxX ||
      box.minY < this.box.minY ||
      box.maxY > this.box.maxY
    )
      return false;
    if (!grown.every((p) => inside(p, this.ring))) return false;
    const area = Math.abs(signedArea(grown));
    let within = 0;
    for (const tri of this.tris) within += overlapArea(grown, tri);
    return Math.abs(within - area) <= 0.01 * Math.max(1, Math.sqrt(area));
  }

  /** Whether the ring keeps its spacing from every outline placed (its own group excepted). */
  clear(ring: readonly Point[], kind: K, group = -1): boolean {
    const box = boxOf(ring);
    for (const other of this.placed) {
      if (group >= 0 && other.group === group) {
        if (boxesMeet(box, other.box) && overlapArea(ring, other.ring) > 1e-3) return false;
        continue;
      }
      const need = this.spacing(kind, other.kind);
      if (!boxesMeet(box, other.box, need)) continue;
      if (ringDistance(ring, other.ring) < need - 1e-6) return false;
    }
    return true;
  }

  /** Places the ring if it fits with its margin and is clear; returns whether it did. */
  tryPlace(ring: Point[], kind: K, margin: number, group = -1): boolean {
    if (!this.fits(ring, margin) || !this.clear(ring, kind, group)) return false;
    this.place(ring, kind, group);
    return true;
  }

  place(ring: Point[], kind: K, group = -1): void {
    this.placed.push({ ring, kind, group, box: boxOf(ring) });
  }
}

/** The midpoint of a ring's vertices (a rectangle's centre). */
export const middle = (ring: readonly Point[]): Point =>
  scale(
    ring.reduce((s, p) => add(s, p), { x: 0, y: 0 }),
    1 / ring.length,
  );
