import type { Random } from '../geo/random';
import { isStreet, pseudoAngle, type StreetPlan, type WayClass } from './streets';

/**
 * TASK-462 (GC-2): the blocks of a street plan and the outlines in them. Exact operations only, as
 * in `streets.ts`: products, quotients and `sqrt`, no angle.
 *
 * A block is a bounded face of the plan's streets (x east, y north, counter-clockwise). Its lot line
 * lies a clearance inside each street's centreline: half the carriageway, the kerb's parking bay,
 * the sidewalk and a margin, by class. Outlines stand along the lot line: an L at each convex
 * corner, rectangles with gaps between, so that a courtyard stays open in the middle. Every
 * candidate is checked against the block's own street segments (each at its clearance) and the
 * outlines already placed, and left out if it does not fit; the block's streets are the nearest
 * ones, since no street ends inside a block.
 */

export interface Point {
  x: number;
  y: number;
}

/** Centreline to lot line: half the widest carriageway (turn lanes included), the parking bay,
 * the sidewalk and a margin. */
export const CLEARANCE_M: Partial<Record<WayClass, number>> = {
  arterial: 12,
  collector: 10.5,
  local: 8,
  ring: 9.5,
};
/** Outlines and lots stand this far behind the lot line, so that a slight inward bend of a street
 * does not bring a corner inside its clearance. */
const SETBACK_M = 1;
/** The yard between a block's first and second row. */
const YARD_M = 14;
/** Least distance between two outlines (or an outline and a lot). */
const GAP_M = 1.5;
/** Faces smaller than this hold nothing (the roundabout's island). */
const MIN_BLOCK_M2 = 3000;
/** Segments within about a quarter of a degree of their side's first one are that side. */
const STRAIGHT_COS = 0.99999;
/** A turn sharper than about 37 degrees is a corner. */
const CORNER_COS = 0.8;

export interface Segment {
  a: Point;
  b: Point;
  clearance: number;
  /** Index of the way in `plan.ways`, and its node ids at a and b. */
  way: number;
  from: number;
  to: number;
}

export interface Face {
  ring: Point[];
  segments: Segment[];
  area: number;
  centre: Point;
  /** Classes of the streets around it. */
  classes: Set<WayClass>;
}

const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: Point, b: Point, s = 1): Point => ({ x: a.x + b.x * s, y: a.y + b.y * s });
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x;
const length = (a: Point) => Math.sqrt(dot(a, a));
const unit = (a: Point): Point => {
  const l = length(a);
  return { x: a.x / l, y: a.y / l };
};
/** The left normal: inward for a counter-clockwise ring. */
const left = (u: Point): Point => ({ x: -u.y, y: u.x });

export function signedArea(ring: Point[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) sum += cross(ring[i]!, ring[(i + 1) % ring.length]!);
  return sum / 2;
}

function centroid(ring: Point[]): Point {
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
  return { x: o.x + x / (3 * area), y: o.y + y / (3 * area) };
}

export function inside(p: Point, ring: Point[]): boolean {
  let result = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!,
      b = ring[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < a.x + ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y))
      result = !result;
  }
  return result;
}

function pointSegment(p: Point, a: Point, b: Point): number {
  const d = sub(b, a);
  const dd = dot(d, d);
  const t = dd === 0 ? 0 : Math.max(0, Math.min(1, dot(sub(p, a), d) / dd));
  return length(sub(p, add(a, d, t)));
}

const side = (a: Point, b: Point, p: Point) => cross(sub(b, a), sub(p, a));

/** Distance between segments ab and cd; 0 where they cross. */
export function segmentDistance(a: Point, b: Point, c: Point, d: Point): number {
  const d1 = side(a, b, c),
    d2 = side(a, b, d),
    d3 = side(c, d, a),
    d4 = side(c, d, b);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0)))
    return 0;
  return Math.min(
    pointSegment(a, c, d),
    pointSegment(b, c, d),
    pointSegment(c, a, b),
    pointSegment(d, a, b),
  );
}

/** Least distance between two rings' boundaries, 0 where one lies in the other. */
export function ringDistance(p: Point[], q: Point[]): number {
  if (inside(p[0]!, q) || inside(q[0]!, p)) return 0;
  let best = Infinity;
  for (let i = 0; i < p.length; i++)
    for (let j = 0; j < q.length; j++)
      best = Math.min(
        best,
        segmentDistance(p[i]!, p[(i + 1) % p.length]!, q[j]!, q[(j + 1) % q.length]!),
      );
  return best;
}

/** The bounded faces of the plan's streets, and the area inside its outer boundary (the rim). */
export function blockFaces(plan: StreetPlan): { faces: Face[]; innerArea: number } {
  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  const halves: { from: number; to: number; way: number }[] = [];
  const out = new Map<number, number[]>();
  for (const [w, way] of plan.ways.entries()) {
    if (!isStreet(way)) continue;
    for (let k = 1; k < way.nodes.length; k++)
      for (const [from, to] of [
        [way.nodes[k - 1]!, way.nodes[k]!],
        [way.nodes[k]!, way.nodes[k - 1]!],
      ] as const) {
        out.set(from, [...(out.get(from) ?? []), halves.length]);
        halves.push({ from, to, way: w });
      }
  }
  const direction = (h: number) => sub(byId.get(halves[h]!.to)!, byId.get(halves[h]!.from)!);
  for (const list of out.values())
    list.sort((p, q) => pseudoAngle(direction(p)) - pseudoAngle(direction(q)));
  const seen = new Uint8Array(halves.length);
  const faces: Face[] = [];
  let innerArea = 0;
  for (let start = 0; start < halves.length; start++) {
    if (seen[start]) continue;
    const loop: number[] = [];
    let current = start;
    do {
      seen[current] = 1;
      loop.push(current);
      const list = out.get(halves[current]!.to)!;
      // The face lies on the left: the next half-edge is the one just clockwise of the way back.
      const back = list.indexOf(current ^ 1);
      current = list[(back + list.length - 1) % list.length]!;
    } while (current !== start);
    const ring = loop.map((h) => byId.get(halves[h]!.from)!).map(({ x, y }) => ({ x, y }));
    const area = signedArea(ring);
    if (area < 0) innerArea = Math.max(innerArea, -area);
    const classes = new Set(loop.map((h) => plan.ways[halves[h]!.way]!.class));
    if (area < MIN_BLOCK_M2 || (classes.size === 1 && classes.has('ring'))) continue;
    faces.push({
      ring,
      area,
      centre: centroid(ring),
      classes,
      segments: loop.map((h, k) => {
        const { from, to, way } = halves[h]!;
        return {
          a: ring[k]!,
          b: ring[(k + 1) % ring.length]!,
          clearance: CLEARANCE_M[plan.ways[way]!.class]!,
          way,
          from,
          to,
        };
      }),
    });
  }
  return { faces, innerArea };
}

interface Side {
  a: Point;
  b: Point;
  u: Point;
  n: Point;
  length: number;
  clearance: number;
}

/** The face's segments joined into straight sides. */
function sides(face: Face): Side[] {
  const segs = face.segments;
  const direction = (s: Segment) => unit(sub(s.b, s.a));
  // Joined while each segment keeps to the direction of its side's first one, so bends cannot add
  // up along a side.
  const straight = (p: Segment, q: Segment) =>
    p.clearance === q.clearance && dot(direction(p), direction(q)) > STRAIGHT_COS;
  let first = segs.findIndex((s, i) => !straight(segs[(i + segs.length - 1) % segs.length]!, s));
  if (first < 0) first = 0;
  const result: (Side & { head: Segment })[] = [];
  for (let k = 0; k < segs.length; k++) {
    const s = segs[(first + k) % segs.length]!;
    const last = result.at(-1);
    if (last && straight(last.head, s)) last.b = s.b;
    else
      result.push({ a: s.a, b: s.b, u: s.a, n: s.a, length: 0, clearance: s.clearance, head: s });
  }
  return result.map(({ a, b, clearance }) => {
    const u = unit(sub(b, a));
    return { a, b, u, n: left(u), length: length(sub(b, a)), clearance };
  });
}

/** Where line p + s·u meets line q + t·v; null for (nearly) parallel lines. */
function meet(p: Point, u: Point, q: Point, v: Point): Point | null {
  const c = cross(u, v);
  if (Math.abs(c) < 1e-3) return null;
  return add(p, u, cross(sub(q, p), v) / c);
}

/** The lot line: each side moved in by its clearance; null where that leaves no simple ring. */
export function lotLine(face: Face): Point[] | null {
  const list = sides(face);
  const ring: Point[] = [];
  for (let i = 0; i < list.length; i++) {
    const p = list[(i + list.length - 1) % list.length]!,
      q = list[i]!;
    const corner = meet(add(p.a, p.n, p.clearance), p.u, add(q.a, q.n, q.clearance), q.u);
    if (!corner) return null;
    ring.push(corner);
  }
  if (signedArea(ring) <= 0) return null;
  for (let i = 0; i < ring.length; i++)
    for (let j = i + 2; j < ring.length; j++) {
      if (i === 0 && j === ring.length - 1) continue;
      const a = ring[i]!,
        b = ring[i + 1]!,
        c = ring[j]!,
        d = ring[(j + 1) % ring.length]!;
      if (segmentDistance(a, b, c, d) === 0) return null;
    }
  return fits(face, ring, [], 0.5) ? ring : null;
}

/** A ring lies inside the face, at least each street's clearance (less `slack`) from it, and
 * `GAP_M` from every ring placed. */
function fits(face: Face, ring: Point[], placed: Point[][], slack = 0): boolean {
  if (!ring.every((p) => inside(p, face.ring))) return false;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    for (const s of face.segments)
      if (segmentDistance(a, b, s.a, s.b) < s.clearance - slack) return false;
  }
  return placed.every((other) => ringDistance(ring, other) >= GAP_M);
}

export interface Style {
  /** Depth from the lot line. */
  depth: number;
  /** Frontage of one outline, least and most. */
  front: readonly [number, number];
  gap: readonly [number, number];
  /** An L at each convex corner. */
  corners: boolean;
  /** Rows of outlines behind the lot line: 2 puts a second row inside the first. */
  rows: number;
}

/**
 * Outlines along the lot line of a face, clear of `obstacles` (a parking lot). Counter-clockwise
 * rings, in the order placed.
 */
export function layoutBlock(
  face: Face,
  style: Style,
  random: Random,
  obstacles: Point[][] = [],
): Point[][] {
  const list = sides(face);
  const placed = [...obstacles];
  const outlines: Point[][] = [];
  const put = (ring: Point[]) => {
    if (!fits(face, ring, placed)) return false;
    placed.push(ring);
    outlines.push(ring);
    return true;
  };
  const { depth: D } = style;
  for (let row = 0; row < style.rows; row++) {
    // Each row stands `inset` behind the lot line; a second row leaves a yard of `YARD_M`.
    const inset = SETBACK_M + row * (D + YARD_M);
    // Along each side, from `start` to `end` metres of its lot line (measured along u from a).
    const start = list.map(() => 0);
    const end = list.map((s) => s.length);
    for (let i = 0; i < list.length; i++) {
      const p = list[(i + list.length - 1) % list.length]!,
        q = list[i]!;
      if (cross(p.u, q.u) <= 0 || dot(p.u, q.u) >= CORNER_COS) continue;
      const pc = p.clearance + inset,
        qc = q.clearance + inset;
      const c = meet(add(p.a, p.n, pc), p.u, add(q.a, q.n, qc), q.u);
      const x = meet(add(p.a, p.n, pc + D), p.u, add(q.a, q.n, qc + D), q.u);
      if (!c || !x) continue;
      // Arms reach past the inner corner by at least 6 m.
      const reachQ = dot(sub(x, c), q.u),
        reachP = -dot(sub(x, c), p.u);
      const armQ = reachQ + random.uniform(6, 14),
        armP = reachP + random.uniform(6, 14);
      const placedL =
        style.corners &&
        put([
          c,
          add(c, q.u, armQ),
          add(add(c, q.u, armQ), q.n, D),
          x,
          add(add(c, p.u, -armP), p.n, D),
          add(c, p.u, -armP),
        ]);
      const gap = random.uniform(style.gap[0], style.gap[1]);
      // Without an L the corner stays open by the depth, so the two sides' rows do not meet.
      start[i] = Math.max(start[i]!, dot(sub(c, q.a), q.u) + (placedL ? armQ : reachQ) + gap);
      end[(i + list.length - 1) % list.length] = Math.min(
        end[(i + list.length - 1) % list.length]!,
        dot(sub(c, p.a), p.u) - (placedL ? armP : reachP) - gap,
      );
    }
    for (const [i, s] of list.entries()) {
      let at = start[i]! + random.uniform(0, style.gap[1]);
      while (at + style.front[0] <= end[i]!) {
        let width = random.uniform(style.front[0], style.front[1]);
        if (at + width > end[i]! || end[i]! - at - width < style.front[0])
          width = Math.min(style.front[1], end[i]! - at);
        const base = add(add(s.a, s.u, at), s.n, s.clearance + inset);
        put([base, add(base, s.u, width), add(add(base, s.u, width), s.n, D), add(base, s.n, D)]);
        at += width + random.uniform(style.gap[0], style.gap[1]);
      }
    }
  }
  return outlines;
}

export interface Lot {
  ring: Point[];
  /** The face's segment the lot's service road leaves, from `mouth` on its centreline. */
  segment: Segment;
  mouth: Point;
  /** Where the service road meets the aisle, just inside the lot. */
  entry: Point;
  /** The aisle's far end: bays line both sides from entry to end. */
  end: Point;
}

/**
 * A surface lot on the middle third of a local street or a collector (never an arterial): a short
 * service road from the street to the lot's edge and one straight aisle from there to the far
 * side, bays both sides (the importer's stalls keep 6 m clear at each end). Null where none fits.
 */
export function placeLot(face: Face, plan: StreetPlan, used: Set<string>): Lot | null {
  // The middle third of a link: both ends are points of one way, neither a junction nor a sign.
  const ends = new Set(
    plan.ways.filter(isStreet).flatMap((way) => [way.nodes[0]!, way.nodes.at(-1)!]),
  );
  const tagged = new Set(plan.nodes.filter((node) => node.tags.length).map((node) => node.id));
  const plain = (id: number) => !ends.has(id) && !tagged.has(id);
  const candidates = face.segments
    .filter((s) => {
      const line = plan.ways[s.way]!.class;
      return (
        (line === 'local' || line === 'collector') &&
        plain(s.from) &&
        plain(s.to) &&
        !used.has(`${Math.min(s.from, s.to)}-${Math.max(s.from, s.to)}`)
      );
    })
    .map((s) => ({ s, l: length(sub(s.b, s.a)), local: plan.ways[s.way]!.class === 'local' }))
    .filter(({ l }) => l >= 30)
    .sort((p, q) => Number(q.local) - Number(p.local) || q.l - p.l);
  for (const { s } of candidates)
    for (const [width, depth] of [
      [30, 48],
      [30, 40],
      [28, 32],
    ] as const) {
      const u = unit(sub(s.b, s.a)),
        n = left(u);
      const mouth = add(s.a, sub(s.b, s.a), 0.5);
      const edge = s.clearance + SETBACK_M;
      const near = add(mouth, n, edge),
        far = add(mouth, n, edge + depth);
      const ring = [
        add(near, u, -width / 2),
        add(near, u, width / 2),
        add(far, u, width / 2),
        add(far, u, -width / 2),
      ];
      if (!fits(face, ring, [])) continue;
      used.add(`${Math.min(s.from, s.to)}-${Math.max(s.from, s.to)}`);
      return { ring, segment: s, mouth, entry: add(mouth, n, edge + 3), end: add(far, n, -4) };
    }
  return null;
}
