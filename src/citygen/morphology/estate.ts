import type { Random } from '../../geo/random';
import type { Draft } from './footprints';
import {
  add,
  boxOf,
  cleanRing,
  contains,
  cross,
  dist,
  dot,
  isSimple,
  left,
  meet,
  minWidth,
  pointSegment,
  scale,
  signedArea,
  sub,
  unit,
  type Point,
} from './geometry';
import { namer, ROLES } from './network';
import type { Block, BuildingRole, Context, Network, NetworkStreet, Plot, StreetRole } from './types';

/**
 * TASK-557: helpers shared by the superblock and the gated estate (`superblock.ts`, `gated.ts`).
 *
 * - `estates` and `estateNetwork`: a square grid of arterials a `pitch` apart, and in each square an
 *   estate road: a loop `inset` from the arterials' centrelines, joined to the south arterial by
 *   the main gate's spur and to the north one by the service gate's. The loop and its spurs cut each
 *   square into three faces: the ground inside the loop, and two outer strips between the loop and
 *   the arterials, west and east of the gates.
 * - `inset`: a plot's buildable ground, each side moved in by its own margin (a road setback, half
 *   the sun spacing, half the fire spacing).
 * - `packRows`: slabs (or square towers) in rows across that ground, their long sides facing south;
 *   rows `rowGap` apart, slab ends `endGap` apart.
 * - `bandsAlong`: buildings in a band along the plot's sides of chosen roles (shops along an
 *   arterial, slabs lining it).
 *
 * Every outline is a rectangle checked to lie inside its plot; no angle is computed.
 */

export const NORTH: Point = { x: 0, y: 1 };
export const EAST: Point = { x: 1, y: 0 };
/** A storey's height, metres: the sun spacing's height is the storeys times this. */
export const STOREY_M = 3;

const fmt = (m: number) => `${Math.round(m * 10) / 10} m`;

/** A rectangle in the frame (u, n): a0..a1 along u, b0..b1 along n; counter-clockwise for
 * n = left(u). */
export const rect = (u: Point, n: Point, a0: number, a1: number, b0: number, b1: number): Point[] => [
  add(scale(u, a0), n, b0),
  add(scale(u, a1), n, b0),
  add(scale(u, a1), n, b1),
  add(scale(u, a0), n, b1),
];

/** An axis-aligned rectangle (east, north). */
export const box = (x0: number, y0: number, x1: number, y1: number): Point[] =>
  rect(EAST, NORTH, x0, x1, y0, y1);

/** The ring cut by the half-plane `dot(p - at, n) >= 0` (Sutherland–Hodgman). */
function clipHalfPlane(ring: readonly Point[], at: Point, n: Point): Point[] {
  const side = (p: Point) => dot(sub(p, at), n);
  const out: Point[] = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!,
      q = ring[(i + 1) % ring.length]!;
    const sp = side(p),
      sq = side(q);
    if (sp >= 0) out.push(p);
    if ((sp > 0 && sq < 0) || (sp < 0 && sq > 0)) {
      const t = sp / (sp - sq);
      out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    }
  }
  return out.length >= 3 ? cleanRing(out) : [];
}

/**
 * A ring with each side k moved in by `margins[k]`: the half-planes' common ground, the exact inset
 * of a convex ring and a smaller one of a concave ring. Null where nothing is left.
 */
export function inset(ring: readonly Point[], margins: readonly number[]): Point[] | null {
  let out: Point[] = [...ring];
  for (let k = 0; k < ring.length && out.length >= 3; k++) {
    const a = ring[k]!,
      b = ring[(k + 1) % ring.length]!;
    if (dist(a, b) < 1e-6) continue;
    const n = left(unit(sub(b, a)));
    out = clipHalfPlane(out, add(a, n, margins[k]!), n);
  }
  return out.length >= 3 && signedArea(out) > 1 ? out : null;
}

/** The role of the block's lot-line side that the segment a-b lies along; null for a side shared
 * with another plot or the block's yard. */
export function sideRole(block: Block, a: Point, b: Point): StreetRole | null {
  const lot = block.lot;
  if (!lot) return null;
  for (let k = 0; k < lot.length; k++) {
    const p = lot[k]!,
      q = lot[(k + 1) % lot.length]!;
    if (pointSegment(a, p, q) < 0.05 && pointSegment(b, p, q) < 0.05) return block.edgeRoles[k]!;
  }
  return null;
}

/** Whether a side runs more east-west than north-south: across it, one building shades the next. */
export const runsEastWest = (a: Point, b: Point) => Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);

/** The margins of a plot's sides, by the role of the street a side lies along (null: shared). */
export function marginsOf(
  plot: Plot,
  block: Block,
  margin: (role: StreetRole | null, eastWest: boolean) => number,
): number[] {
  const ring = plot.ring;
  return ring.map((a, k) => {
    const b = ring[(k + 1) % ring.length]!;
    return margin(sideRole(block, a, b), runsEastWest(a, b));
  });
}

/** The interval of x where the horizontal line at y crosses a convex ring; null if it misses. */
function spanAt(ring: readonly Point[], y: number): [number, number] | null {
  let lo = Infinity,
    hi = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!,
      q = ring[(i + 1) % ring.length]!;
    if ((p.y - y) * (q.y - y) > 0) continue;
    if (Math.abs(q.y - p.y) < 1e-9) {
      lo = Math.min(lo, p.x, q.x);
      hi = Math.max(hi, p.x, q.x);
      continue;
    }
    const x = p.x + ((q.x - p.x) * (y - p.y)) / (q.y - p.y);
    lo = Math.min(lo, x);
    hi = Math.max(hi, x);
  }
  return lo <= hi ? [lo, hi] : null;
}

export interface RowRule {
  /** Slab length (east-west), least and most; a square tower when both equal `depth`. */
  length: readonly [number, number];
  /** Slab depth (north-south). */
  depth: number;
  /** Clear ground between rows: the sun spacing. */
  rowGap: number;
  /** Clear ground between slab ends in a row: the fire spacing. */
  endGap: number;
}

/** Lengths for a run of `total` metres: as many slabs near `target` as fit, all one length,
 * `gap` apart; none where not even one of `least` fits. */
export function cutRun(
  total: number,
  target: number,
  [least, most]: readonly [number, number],
  gap: number,
): number[] {
  if (total < least - 1e-6) return [];
  let k = Math.max(1, Math.floor((total + gap) / (target + gap)));
  for (; k >= 1; k--) {
    const l = Math.min(most, (total - (k - 1) * gap) / k);
    if (l >= least - 1e-6) return Array.from({ length: k }, () => l);
  }
  return [];
}

/**
 * Slabs in east-west rows over a convex ground, the stack of rows centred north-south and each row
 * centred east-west; `keepOut` boxes (with their gaps) are left free. Each row's slabs are one
 * length, drawn near a random target between the rule's least and most.
 */
export function packRows(
  ground: readonly Point[],
  rule: RowRule,
  random: Random,
  keepOut: readonly Point[][] = [],
): Point[][] {
  const b = boxOf(ground);
  const span = b.maxY - b.minY;
  const rows = Math.floor((span + rule.rowGap + 1e-6) / (rule.depth + rule.rowGap));
  if (rows < 1) return [];
  const used = rows * rule.depth + (rows - 1) * rule.rowGap;
  const out: Point[][] = [];
  const blocked = keepOut.map(boxOf);
  for (let r = 0; r < rows; r++) {
    const y0 = b.minY + (span - used) / 2 + r * (rule.depth + rule.rowGap);
    const y1 = y0 + rule.depth;
    const s0 = spanAt(ground, y0 + 1e-6),
      s1 = spanAt(ground, y1 - 1e-6);
    if (!s0 || !s1) continue;
    // The row's free intervals: the ground's, less each keep-out box it passes (with the gaps).
    let free: [number, number][] = [[Math.max(s0[0], s1[0]), Math.min(s0[1], s1[1])]];
    for (const k of blocked) {
      if (k.maxY + rule.rowGap <= y0 || k.minY - rule.rowGap >= y1) continue;
      free = free.flatMap(([lo, hi]): [number, number][] =>
        [
          [lo, Math.min(hi, k.minX - rule.endGap)] as [number, number],
          [Math.max(lo, k.maxX + rule.endGap), hi] as [number, number],
        ].filter(([p, q]) => q - p > 0),
      );
    }
    const target = random.uniform(rule.length[0], rule.length[1]);
    for (const [lo, hi] of free) {
      const lengths = cutRun(hi - lo, target, rule.length, rule.endGap);
      if (!lengths.length) continue;
      const total = lengths.reduce((s, l) => s + l, 0) + (lengths.length - 1) * rule.endGap;
      let x = lo + (hi - lo - total) / 2;
      for (const l of lengths) {
        out.push(box(x, y0, x + l, y1));
        x += l + rule.endGap;
      }
    }
  }
  return out;
}

/** An outline that is simple, wide enough and inside its plot. */
export function fits(ring: readonly Point[], plot: Plot): boolean {
  return (
    ring.length >= 3 &&
    signedArea([...ring]) > 1 &&
    isSimple(ring) &&
    minWidth(ring) >= 3.5 &&
    contains(plot.ring, ring)
  );
}

export interface BandRule {
  /** The roles of the sides that carry the band. */
  roles: readonly StreetRole[];
  setback: number;
  depth: number;
  length: readonly [number, number];
  gap: number;
  /** Ground left free at a side's end where it meets a side of another role (a gate). */
  endClear: number;
  role: BuildingRole;
  rules: string[];
}

/**
 * Buildings in a band along each plot side of the given roles, `setback` behind it and `depth`
 * deep, cut into lengths `gap` apart. Where two carrying sides meet at a convex corner, each band
 * stops short of the other's; where a carrying side meets another (a gate's spur), the band stops
 * `endClear` short of it.
 */
export function bandsAlong(plot: Plot, block: Block, rule: BandRule, random: Random): Draft[] {
  const ring = plot.ring;
  const n = ring.length;
  const roleOf = (k: number) => {
    const i = ((k % n) + n) % n;
    return sideRole(block, ring[i]!, ring[(i + 1) % n]!);
  };
  const carries = (k: number) => {
    const r = roleOf(k);
    return r !== null && rule.roles.includes(r);
  };
  const out: Draft[] = [];
  for (let k = 0; k < n; k++) {
    if (!carries(k)) continue;
    const a = ring[k]!,
      b = ring[(k + 1) % n]!;
    const u = unit(sub(b, a)),
      nn = left(u);
    const length = dist(a, b);
    const endAt = (other: number, otherFrom: Point, otherTo: Point) => {
      const v = unit(sub(otherTo, otherFrom));
      const convex = cross(other === k - 1 ? v : u, other === k - 1 ? u : v) > 0;
      if (carries(other) && convex) return rule.setback + rule.depth + rule.gap;
      if (!convex) return rule.setback + rule.depth;
      return rule.endClear;
    };
    const m0 = endAt(k - 1, ring[(k - 1 + n) % n]!, a);
    const m1 = endAt(k + 1, b, ring[(k + 2) % n]!);
    const target = random.uniform(rule.length[0], rule.length[1]);
    const lengths = cutRun(length - m0 - m1, target, rule.length, rule.gap);
    let at = m0;
    for (const l of lengths) {
      const r = rect(u, nn, at, at + l, rule.setback, rule.setback + rule.depth).map((p) =>
        add(a, p),
      );
      at += l + rule.gap;
      if (!fits(r, plot)) continue;
      out.push({
        plot: plot.id,
        ring: r,
        role: rule.role,
        attached: false,
        rules: [...rule.rules, `${fmt(l)} × ${fmt(rule.depth)}, ${fmt(rule.setback)} behind the lot line`],
      });
    }
  }
  return out;
}

/* ---------------------------------------------------------------------------------------------- */
/* Estates: a grid of arterials, an estate road inside each square. */

export interface EstateSpec {
  /** Arterial spacing, centreline to centreline. */
  pitch: number;
  /** The outer strip's width: from the arterial's lot line to the estate road's. */
  strip: number;
  /** The estate road's role (its clearance and tags). */
  road: StreetRole;
}

export interface Estate {
  centre: Point;
  /** The estate road's loop: its centreline's west, south, east and north. */
  loop: { x0: number; y0: number; x1: number; y1: number };
  /** Where the gates' spurs run, east of the centre (the main gate south, the service gate north). */
  southGate: number;
  northGate: number;
}

/** The estate road's centreline distance from the arterial's, the strip kept within what leaves an
 * inner ground at least 40 m across. */
export function loopInset(spec: EstateSpec): number {
  const arterial = ROLES.arterial.clearance,
    road = ROLES[spec.road].clearance;
  const most = spec.pitch / 2 - 20 - 2 * road - arterial;
  return arterial + Math.max(0, Math.min(spec.strip, most)) + road;
}

/** The estates of the area: whole squares, centred, at least one. */
export function estates(ctx: Context, spec: EstateSpec): Estate[] {
  const n = Math.max(1, Math.floor(ctx.sizeM / spec.pitch + 1e-6));
  const random = ctx.random('estates');
  const g = loopInset(spec);
  const half = spec.pitch / 2;
  // A gate keeps 25 m of the loop's side clear of each corner (the corner plots, a guard house).
  const reach = Math.max(0, half - g - 25);
  const out: Estate[] = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const centre = { x: (i + 0.5 - n / 2) * spec.pitch, y: (j + 0.5 - n / 2) * spec.pitch };
      out.push({
        centre,
        loop: {
          x0: centre.x - half + g,
          y0: centre.y - half + g,
          x1: centre.x + half - g,
          y1: centre.y + half - g,
        },
        southGate: centre.x + Math.round(random.uniform(-0.6, 0.6) * reach),
        northGate: centre.x + Math.round(random.uniform(-0.6, 0.6) * reach),
      });
    }
  return out;
}

/** The arterial grid and each estate's road: its loop in two halves between the gates, and the
 * two gates' spurs. */
export function estateNetwork(ctx: Context, spec: EstateSpec, suffix: string): Network {
  const list = estates(ctx, spec);
  const n = Math.max(1, Math.floor(ctx.sizeM / spec.pitch + 1e-6));
  const lines = Array.from({ length: n + 1 }, (_, k) => (k - n / 2) * spec.pitch);
  const name = namer(ctx.random('names'));
  const points: Point[] = [];
  const index = new Map<string, number>();
  const at = (x: number, y: number) => {
    const key = `${x.toFixed(3)},${y.toFixed(3)}`;
    let i = index.get(key);
    if (i === undefined) {
      i = points.push({ x, y }) - 1;
      index.set(key, i);
    }
    return i;
  };
  const streets: NetworkStreet[] = [];
  const half = spec.pitch / 2;
  for (const x of lines)
    streets.push({ role: 'arterial', nodes: lines.map((y) => at(x, y)), name: name(suffix) });
  for (const y of lines) {
    // A west-east arterial: its crossings and the gates that leave it.
    const stops = new Set(lines);
    for (const e of list) {
      if (Math.abs(e.centre.y - half - y) < 1e-6) stops.add(e.southGate);
      if (Math.abs(e.centre.y + half - y) < 1e-6) stops.add(e.northGate);
    }
    const xs = [...stops].sort((a, b) => a - b);
    streets.push({ role: 'arterial', nodes: xs.map((x) => at(x, y)), name: name(suffix) });
  }
  for (const e of list) {
    const { x0, y0, x1, y1 } = e.loop;
    const road = name(' Garden Road');
    const s = at(e.southGate, y0),
      nGate = at(e.northGate, y1);
    streets.push(
      { role: spec.road, nodes: [s, at(x0, y0), at(x0, y1), nGate], name: road },
      { role: spec.road, nodes: [s, at(x1, y0), at(x1, y1), nGate], name: road },
      { role: spec.road, nodes: [at(e.southGate, e.centre.y - half), s], name: '' },
      { role: spec.road, nodes: [at(e.northGate, e.centre.y + half), nGate], name: '' },
    );
  }
  return { points, streets };
}

/** The estate a block lies in: the one whose square holds the block's face's middle. */
export function estateOf(list: readonly Estate[], block: Block, pitch: number): Estate | null {
  const lot = block.lot ?? block.face;
  const b = boxOf(lot);
  const c = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  return (
    list.find(
      (e) => Math.abs(c.x - e.centre.x) < pitch / 2 && Math.abs(c.y - e.centre.y) < pitch / 2,
    ) ?? null
  );
}

/** Whether the block is the ground inside an estate's loop: every side along the estate road. */
export const isInner = (block: Block, road: StreetRole) =>
  block.edgeRoles.length > 0 && block.edgeRoles.every((r) => r === road);

/** A guard house beside the gate: on the plot's side of the spur east of it, `back` behind the
 * arterial's lot line, 1.5 m off the spur's. None where the plot is west of the spur. */
export function gatehouse(plot: Plot, block: Block, road: StreetRole): Draft[] {
  const ring = plot.ring;
  const n = ring.length;
  const out: Draft[] = [];
  for (let k = 0; k < n; k++) {
    const a = ring[k]!,
      b = ring[(k + 1) % n]!;
    if (sideRole(block, a, b) !== road || runsEastWest(a, b)) continue;
    const before = sideRole(block, ring[(k - 1 + n) % n]!, a);
    const after = sideRole(block, b, ring[(k + 2) % n]!);
    // A spur's side meets the arterial's lot line at one end.
    const p0 = before === 'arterial' ? a : after === 'arterial' ? b : null;
    if (!p0) continue;
    const inward = left(unit(sub(b, a)));
    if (inward.x <= 0) continue;
    const u = unit(sub(p0 === a ? b : a, p0));
    const ring2 = rect(u, inward, 3, 8, 1.5, 5.5).map((p) => add(p0, p));
    const ccw = signedArea(ring2) < 0 ? ring2.reverse() : ring2;
    if (!fits(ccw, plot)) continue;
    out.push({
      plot: plot.id,
      ring: ccw,
      role: 'gatehouse',
      attached: false,
      rules: ['Guard house at the gate, east of the drive, 3 m inside the fence line', '5 m × 4 m'],
    });
  }
  return out;
}

/** A building of a given size centred on a point, moved towards the ground's middle until it fits;
 * null where it never does. */
export function placeNear(
  ground: readonly Point[],
  plot: Plot,
  near: Point,
  length: number,
  depth: number,
): Point[] | null {
  const b = boxOf(ground);
  const mid = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  for (let t = 0; t <= 1.0001; t += 0.125) {
    const c = add(near, sub(mid, near), t);
    const r = box(c.x - length / 2, c.y - depth / 2, c.x + length / 2, c.y + depth / 2);
    if (contains(ground, r) && fits(r, plot)) return r;
  }
  return null;
}

/** Whether two axis-aligned rectangles keep `gap` apart along either axis. */
export function apart(a: readonly Point[], b: readonly Point[], gap: number): boolean {
  const p = boxOf(a),
    q = boxOf(b);
  return (
    p.maxX + gap <= q.minX + 1e-6 ||
    q.maxX + gap <= p.minX + 1e-6 ||
    p.maxY + gap <= q.minY + 1e-6 ||
    q.maxY + gap <= p.minY + 1e-6
  );
}
