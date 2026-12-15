import { segmentsIntersect, pointInPolygon } from '../../geo/polyline';
import { createRandom, type Random } from '../../geo/random';
import type { Vec2 } from '../../geo/vec2';

// TASK-547: the Building lab's footprint generators. Each makes a valid outline (simple rings, the
// outer ring with a positive shoelace area in the local frame, x east and y south, its holes
// negative and inside it) about the origin, from its parameters and a seed. Lengths in metres,
// angles in degrees.

export const shapeKinds = [
  'rect',
  'L',
  'T',
  'U',
  'H',
  'courtyard',
  'trapezoid',
  'wedge',
  'irregular',
  'terrace',
  'curved',
] as const;
export type ShapeKind = (typeof shapeKinds)[number];

export const shapeNames: Record<ShapeKind, string> = {
  rect: 'Rectangle',
  L: 'L',
  T: 'T',
  U: 'U',
  H: 'H',
  courtyard: 'Courtyard ring',
  trapezoid: 'Trapezoid',
  wedge: 'Wedge',
  irregular: 'Irregular',
  terrace: 'Stepped row',
  curved: 'Curved block',
};

export interface Outline {
  outer: Vec2[];
  holes: Vec2[][];
}

export interface ShapeParams {
  shape: ShapeKind;
  /** The footprint's extent along x and y before rotation. */
  w: number;
  d: number;
  rotation: number;
  /** 0 keeps square corners where the shape has them (and snaps an irregular outline to them);
   * 1 moves every corner freely. */
  free: number;
  corner: 'none' | 'notch' | 'chamfer';
  cornerM: number;
  /** L, T, U, H: the wings' width; a courtyard ring: its depth (the inner court is the rest). */
  arm: number;
  /** Trapezoid: the far side's share taken off (0 a parallelogram); with skew, its shift. */
  taper: number;
  /** Trapezoid, wedge: the far side (the apex) moved along x, a share of the width, -1 to 1. */
  skew: number;
  /** Irregular: vertices, the radius's jitter (0 to 0.6) and the angles' (0 to 1). */
  vertices: number;
  radiusJitter: number;
  angleJitter: number;
  /** Stepped row: its units and how much their widths, depths and fronts vary (0 to 1). */
  units: number;
  unitJitter: number;
  /** Curved block: the arc's sweep in degrees (w is the length along its middle). */
  arc: number;
  seed: number;
}

export const defaultShape: ShapeParams = {
  shape: 'L',
  w: 24,
  d: 18,
  rotation: 0,
  free: 0,
  corner: 'none',
  cornerM: 3,
  arm: 9,
  taper: 0.3,
  skew: 0.2,
  vertices: 8,
  radiusJitter: 0.3,
  angleJitter: 0.5,
  units: 5,
  unitJitter: 0.4,
  arc: 90,
  seed: 1,
};

/** Each parameter's range, which the controls offer and the tests sweep. */
export const shapeRanges = {
  w: [4, 120],
  d: [4, 120],
  rotation: [-180, 180],
  free: [0, 1],
  cornerM: [0.5, 12],
  arm: [3, 40],
  taper: [0, 0.9],
  skew: [-1, 1],
  vertices: [3, 16],
  radiusJitter: [0, 0.6],
  angleJitter: [0, 1],
  units: [1, 12],
  unitJitter: [0, 1],
  arc: [15, 300],
} as const satisfies Partial<Record<keyof ShapeParams, readonly [number, number]>>;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const pt = (x: number, y: number): Vec2 => ({ x, y });

export function signedArea(ring: readonly Vec2[]) {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

/** The outline's area less its holes. */
export const outlineArea = (o: Outline) =>
  Math.abs(signedArea(o.outer)) - o.holes.reduce((s, h) => s + Math.abs(signedArea(h)), 0);

const oriented = (ring: Vec2[], positive: boolean) =>
  signedArea(ring) > 0 === positive ? ring : [...ring].reverse();

/** Drops repeated and collinear corners. */
function tidy(ring: Vec2[]) {
  let points: Vec2[] = [];
  for (const p of ring) {
    const last = points.at(-1);
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= 0.25) points.push(p);
  }
  while (
    points.length > 3 &&
    Math.hypot(points[0]!.x - points.at(-1)!.x, points[0]!.y - points.at(-1)!.y) < 0.25
  )
    points.pop();
  for (let changed = true; changed && points.length > 3;) {
    changed = false;
    for (let i = 0; i < points.length; i++) {
      const a = points[(i + points.length - 1) % points.length]!,
        b = points[i]!,
        c = points[(i + 1) % points.length]!;
      const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (Math.abs(cross) < 1e-6 * Math.max(1, Math.hypot(c.x - a.x, c.y - a.y))) {
        points = points.filter((_, j) => j !== i);
        changed = true;
        break;
      }
    }
  }
  return points;
}

/** Why the outline is not valid, or undefined: every ring has three corners or more and edges of
 * 0.2 m or longer, no ring crosses itself or another, the outer ring winds positive and each hole
 * negative, inside it. */
export function outlineProblem(o: Outline): string | undefined {
  const rings = [o.outer, ...o.holes];
  for (const [r, ring] of rings.entries()) {
    if (ring.length < 3) return `ring ${r} has ${ring.length} corners`;
    if (!ring.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)))
      return `ring ${r} has a corner that is not a number`;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!,
        b = ring[(i + 1) % ring.length]!;
      if (Math.hypot(a.x - b.x, a.y - b.y) < 0.2) return `ring ${r} has an edge under 0.2 m`;
    }
    if (r === 0 ? signedArea(ring) <= 0 : signedArea(ring) >= 0)
      return `ring ${r} winds the wrong way`;
  }
  const edges = rings.flatMap((ring, r) =>
    ring.map((a, i) => ({ r, i, n: ring.length, a, b: ring[(i + 1) % ring.length]! })),
  );
  for (let p = 0; p < edges.length; p++)
    for (let q = p + 1; q < edges.length; q++) {
      const e = edges[p]!,
        f = edges[q]!;
      const adjacent =
        e.r === f.r && (Math.abs(e.i - f.i) === 1 || Math.abs(e.i - f.i) === e.n - 1);
      if (!adjacent && segmentsIntersect(e.a, e.b, f.a, f.b))
        return e.r === f.r ? `ring ${e.r} crosses itself` : `rings ${e.r} and ${f.r} meet`;
    }
  const closed = [...o.outer, o.outer[0]!];
  for (const [h, hole] of o.holes.entries())
    if (!hole.every((p) => pointInPolygon(p, closed, 0) && !onRing(p, o.outer)))
      return `hole ${h + 1} is not inside the outer ring`;
  return undefined;
}

const onRing = (p: Vec2, ring: Vec2[]) =>
  ring.some((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy), 0, 1);
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) < 1e-6;
  });

const valid = (o: Outline) => outlineProblem(o) === undefined;

/** A ring given from its top left corner, (0, 0) to (w, d), moved about the origin. */
const centred = (ring: [number, number][], w: number, d: number) =>
  ring.map(([x, y]) => pt(x - w / 2, y - d / 2));

/** The shape before the free corners, the corner cut and the rotation. */
function baseOutline(p: ShapeParams, random: Random): Outline {
  const w = clamp(p.w, ...shapeRanges.w),
    d = clamp(p.d, ...shapeRanges.d);
  // Wings at least 3 m (where there is room) and leaving 2 m of the other side (a courtyard 2 m
  // across).
  const arm = (room: number) => clamp(p.arm, Math.min(3, room), room);
  switch (p.shape) {
    case 'rect':
      return {
        outer: centred(
          [
            [0, 0],
            [w, 0],
            [w, d],
            [0, d],
          ],
          w,
          d,
        ),
        holes: [],
      };
    case 'L': {
      const a = arm(Math.min(w, d) - 2);
      return {
        outer: centred(
          [
            [0, 0],
            [w, 0],
            [w, a],
            [a, a],
            [a, d],
            [0, d],
          ],
          w,
          d,
        ),
        holes: [],
      };
    }
    case 'T': {
      const a = Math.min(arm(d - 2), w - 2);
      const s = Math.min(arm(w - 2), d);
      return {
        outer: centred(
          [
            [0, 0],
            [w, 0],
            [w, a],
            [(w + s) / 2, a],
            [(w + s) / 2, d],
            [(w - s) / 2, d],
            [(w - s) / 2, a],
            [0, a],
          ],
          w,
          d,
        ),
        holes: [],
      };
    }
    case 'U': {
      const a = Math.min(arm((w - 2) / 2), d - 2);
      return {
        outer: centred(
          [
            [0, 0],
            [w, 0],
            [w, d],
            [w - a, d],
            [w - a, a],
            [a, a],
            [a, d],
            [0, d],
          ],
          w,
          d,
        ),
        holes: [],
      };
    }
    case 'H': {
      const a = arm((w - 2) / 2);
      const bar = clamp(p.arm, 1, d - 2);
      const y0 = (d - bar) / 2,
        y1 = (d + bar) / 2;
      return {
        outer: centred(
          [
            [0, 0],
            [a, 0],
            [a, y0],
            [w - a, y0],
            [w - a, 0],
            [w, 0],
            [w, d],
            [w - a, d],
            [w - a, y1],
            [a, y1],
            [a, d],
            [0, d],
          ],
          w,
          d,
        ),
        holes: [],
      };
    }
    case 'courtyard': {
      const a = arm((Math.min(w, d) - 2) / 2);
      return {
        outer: centred(
          [
            [0, 0],
            [w, 0],
            [w, d],
            [0, d],
          ],
          w,
          d,
        ),
        holes: [
          centred(
            [
              [a, a],
              [a, d - a],
              [w - a, d - a],
              [w - a, a],
            ],
            w,
            d,
          ),
        ],
      };
    }
    case 'trapezoid': {
      // The far (north) side is shorter by the taper and moved by the skew.
      const top = w * (1 - clamp(p.taper, ...shapeRanges.taper));
      const shift = (clamp(p.skew, -1, 1) * (w - top + w * 0.5)) / 2;
      const x0 = (w - top) / 2 + shift;
      return {
        outer: centred(
          [
            [x0, 0],
            [x0 + top, 0],
            [w, d],
            [0, d],
          ],
          w,
          d,
        ),
        holes: [],
      };
    }
    case 'wedge': {
      // A corner lot: the street side along the south, the apex to the north.
      const apex = ((clamp(p.skew, -1, 1) + 1) / 2) * w;
      return {
        outer: centred(
          [
            [apex, 0],
            [w, d],
            [0, d],
          ],
          w,
          d,
        ),
        holes: [],
      };
    }
    case 'irregular': {
      const n = Math.round(clamp(p.vertices, ...shapeRanges.vertices));
      const rj = clamp(p.radiusJitter, ...shapeRanges.radiusJitter);
      const aj = clamp(p.angleJitter, ...shapeRanges.angleJitter);
      const angles = Array.from(
        { length: n },
        (_, i) => ((i + aj * 0.45 * (random.next() * 2 - 1)) * 2 * Math.PI) / n,
      );
      const outer = angles.map((t) => {
        const r = 1 - rj * random.next();
        return pt((w / 2) * r * Math.cos(t), (d / 2) * r * Math.sin(t));
      });
      return { outer, holes: [] };
    }
    case 'terrace': {
      // Units 3 m wide or more; the steps on a 0.5 m grid, so none is a sliver.
      const n = Math.max(
        1,
        Math.min(Math.round(clamp(p.units, ...shapeRanges.units)), Math.floor(w / 3)),
      );
      const j = clamp(p.unitJitter, ...shapeRanges.unitJitter);
      const half = (v: number) => Math.round(v * 2) / 2;
      const widths = Array.from({ length: n }, () => 1 + j * 0.5 * (random.next() * 2 - 1));
      const total = widths.reduce((s, v) => s + v, 0);
      const xs = [0];
      for (const v of widths) xs.push(xs.at(-1)! + (v * w) / total);
      xs.forEach((x, i) => (xs[i] = i === n ? w : half(x)));
      // Each unit's front (south) steps by up to 15 % of the depth and its back by up to 35 %;
      // every unit keeps at least half the depth.
      const fronts = widths.map(() => d - half(j * 0.15 * d * random.next()));
      const backs = widths.map(() => half(j * 0.35 * d * random.next()));
      const ring: [number, number][] = [];
      for (let i = n - 1; i >= 0; i--) ring.push([xs[i + 1]!, fronts[i]!], [xs[i]!, fronts[i]!]);
      for (let i = 0; i < n; i++) ring.push([xs[i]!, backs[i]!], [xs[i + 1]!, backs[i]!]);
      return { outer: centred(ring, w, d), holes: [] };
    }
    case 'curved': {
      // An arc segment: w along its middle line, d deep; the sweep is capped so the inner radius
      // stays 2 m or more and the inner side 1 m long or more.
      const sweep = Math.min(
        (clamp(p.arc, ...shapeRanges.arc) * Math.PI) / 180,
        w / (d / 2 + 2),
        (2 * (w - 1)) / d,
      );
      const r = w / sweep;
      const inner = w - (sweep * d) / 2;
      const steps = Math.max(
        1,
        Math.min(Math.ceil(sweep / (Math.PI / 24)), Math.floor(inner / 0.5)),
      );
      const arc = (radius: number) =>
        Array.from({ length: steps + 1 }, (_, i) => {
          const t = -sweep / 2 + (sweep * i) / steps - Math.PI / 2;
          return pt(radius * Math.cos(t), radius * Math.sin(t) + r);
        });
      const outer = [...arc(r + d / 2), ...arc(r - d / 2).reverse()];
      const ys = outer.map((q) => q.y);
      const mid = (Math.min(...ys) + Math.max(...ys)) / 2;
      return { outer: outer.map((q) => pt(q.x, q.y - mid)), holes: [] };
    }
  }
}

/** Bends an irregular outline's edges toward square steps: each edge gets a corner between its
 * ends, at `square` of the way from its middle to the step's corner (outside the outline where
 * that stays valid, else inside, else none). */
function squareSteps(outline: Outline, square: number): Outline {
  if (square <= 0) return outline;
  const ring = outline.outer;
  const out: Vec2[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    out.push(a);
    const mid = pt((a.x + b.x) / 2, (a.y + b.y) / 2);
    const corners = [pt(b.x, a.y), pt(a.x, b.y)].sort(
      (p, q) => Math.hypot(q.x, q.y) - Math.hypot(p.x, p.y),
    );
    for (const c of corners) {
      const bent = pt(mid.x + square * (c.x - mid.x), mid.y + square * (c.y - mid.y));
      const trial = { outer: tidy([...out, bent, ...ring.slice(i + 1)]), holes: [] };
      if (valid({ outer: oriented(trial.outer, true), holes: [] })) {
        out.push(bent);
        break;
      }
    }
  }
  return { outer: tidy(out), holes: [] };
}

/** Moves every corner by up to `free` × 6 % of the smaller side, halving the move until the
 * outline stays valid. */
function freeCorners(outline: Outline, free: number, size: number, random: Random): Outline {
  if (free <= 0) return outline;
  const moves = [outline.outer, ...outline.holes].map((ring) =>
    ring.map(() => pt(random.next() * 2 - 1, random.next() * 2 - 1)),
  );
  for (let scale = free * 0.06 * size; scale > 0.01; scale /= 2) {
    const [outer, ...holes] = [outline.outer, ...outline.holes].map((ring, r) =>
      ring.map((p, i) => pt(p.x + moves[r]![i]!.x * scale, p.y + moves[r]![i]!.y * scale)),
    );
    const moved = { outer: outer!, holes };
    if (valid(moved)) return moved;
  }
  return outline;
}

/** Cuts the outer ring's corner nearest the north-east: a square notch or a chamfer, `size` along
 * each side; a corner that is not convex or has no room is left, and so is a cut that would make
 * the outline invalid. */
function cutCorner(outline: Outline, kind: ShapeParams['corner'], size: number): Outline {
  if (kind === 'none') return outline;
  const ring = outline.outer;
  const order = ring
    .map((p, i) => ({ i, score: p.x - p.y }))
    .sort((a, b) => b.score - a.score || a.i - b.i);
  for (const { i } of order) {
    const prev = ring[(i + ring.length - 1) % ring.length]!,
      p = ring[i]!,
      next = ring[(i + 1) % ring.length]!;
    const cross = (p.x - prev.x) * (next.y - p.y) - (p.y - prev.y) * (next.x - p.x);
    const l1 = Math.hypot(p.x - prev.x, p.y - prev.y),
      l2 = Math.hypot(next.x - p.x, next.y - p.y);
    if (cross <= 0 || l1 < 2 * size + 0.5 || l2 < 2 * size + 0.5) continue;
    const u = pt((prev.x - p.x) / l1, (prev.y - p.y) / l1),
      v = pt((next.x - p.x) / l2, (next.y - p.y) / l2);
    const a = pt(p.x + u.x * size, p.y + u.y * size),
      b = pt(p.x + v.x * size, p.y + v.y * size);
    const cut =
      kind === 'chamfer' ? [a, b] : [a, pt(p.x + (u.x + v.x) * size, p.y + (u.y + v.y) * size), b];
    const outer = [...ring.slice(0, i), ...cut, ...ring.slice(i + 1)];
    const trial = { outer, holes: outline.holes };
    if (valid(trial)) return trial;
    return outline;
  }
  return outline;
}

/** An outline from rings as a map has them (the first outer, the rest holes; any winding), its
 * repeated and collinear corners dropped. */
export function cleanOutline([outer, ...holes]: Vec2[][]): Outline {
  return {
    outer: oriented(tidy(outer!), true),
    holes: holes.map((h) => oriented(tidy(h), false)),
  };
}

export function rotateOutline(o: Outline, degrees: number): Outline {
  const t = (degrees * Math.PI) / 180,
    c = Math.cos(t),
    s = Math.sin(t);
  const turn = (ring: Vec2[]) => ring.map((p) => pt(p.x * c - p.y * s, p.x * s + p.y * c));
  return { outer: turn(o.outer), holes: o.holes.map(turn) };
}

/** The footprint the parameters describe: always a valid outline (`outlineProblem`), the same for
 * the same parameters. */
export function footprintOf(p: ShapeParams): Outline {
  const random = createRandom(Math.round(p.seed) >>> 0).derive(p.shape);
  const base = baseOutline(p, random.derive('shape'));
  let outline = cleanOutline([base.outer, ...base.holes]);
  const free = clamp(p.free, 0, 1);
  const size = Math.min(clamp(p.w, ...shapeRanges.w), clamp(p.d, ...shapeRanges.d));
  if (p.shape === 'irregular') outline = squareSteps(outline, 1 - free);
  else outline = freeCorners(outline, free, size, random.derive('free'));
  outline = cutCorner(outline, p.corner, clamp(p.cornerM, ...shapeRanges.cornerM));
  outline = rotateOutline(outline, p.rotation);
  const problem = outlineProblem(outline);
  if (problem) throw new Error(`${p.shape} footprint: ${problem}`);
  return outline;
}
