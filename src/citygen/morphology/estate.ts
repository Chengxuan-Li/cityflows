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
  inside,
  isSimple,
  left,
  minWidth,
  pointSegment,
  scale,
  segmentDistance,
  signedArea,
  sub,
  unit,
  type Point,
} from './geometry';
import { namer, ROLES } from './network';
import type {
  Block,
  BuildingRole,
  Context,
  Network,
  NetworkStreet,
  Plot,
  StreetRole,
} from './types';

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
export const rect = (
  u: Point,
  n: Point,
  a0: number,
  a1: number,
  b0: number,
  b1: number,
): Point[] => [
  add(scale(u, a0), n, b0),
  add(scale(u, a1), n, b0),
  add(scale(u, a1), n, b1),
  add(scale(u, a0), n, b1),
];

/**
 * A `rect` outline articulated as a slab block is: bays `recess` deep and `bay` wide along both
 * long sides, about `pitch` apart, one at each end (lift cores, stairs, the units' projections).
 * The outline stays inside the rectangle; a ring that is not a four-corner `rect`, or too short
 * for two bays, is returned as it is.
 */
export function articulated(
  ring: readonly Point[],
  bay: number,
  recess: number,
  pitch: number,
): Point[] {
  if (ring.length !== 4) return [...ring];
  const o = ring[0]!;
  const L = dist(o, ring[1]!),
    D = dist(o, ring[3]!);
  if (L < 2 * bay + 2 || D < 2 * recess + 6) return [...ring];
  const u = unit(sub(ring[1]!, o)),
    n = unit(sub(ring[3]!, o));
  const m = Math.max(1, Math.round((L - bay) / pitch));
  const step = (L - bay) / m;
  const at = (s: number, t: number) => add(add(o, u, s), n, t);
  const bottom: Point[] = [];
  for (let k = 0; k <= m; k++) {
    const s0 = k * step,
      s1 = s0 + bay;
    if (k > 0) bottom.push(at(s0, recess));
    bottom.push(at(s0, 0), at(s1, 0));
    if (k < m) bottom.push(at(s1, recess));
  }
  // The far side: the same bays, mirrored, walked back.
  const top = bottom.map((q) => {
    const s = dot(sub(q, o), u),
      t = dot(sub(q, o), n);
    return at(s, D - t);
  });
  return cleanRing([...bottom, ...top.reverse()]);
}

/** A square `rect` outline as a point block's cross: four arms `arm` wide meeting in the middle. */
export function cross4(ring: readonly Point[], arm: number): Point[] {
  if (ring.length !== 4) return [...ring];
  const o = ring[0]!;
  const T = Math.min(dist(o, ring[1]!), dist(o, ring[3]!));
  if (arm >= T - 4) return [...ring];
  const u = unit(sub(ring[1]!, o)),
    n = unit(sub(ring[3]!, o));
  const c0 = (T - arm) / 2,
    c1 = c0 + arm;
  const at = (s: number, t: number) => add(add(o, u, s), n, t);
  return [
    at(c0, 0),
    at(c1, 0),
    at(c1, c0),
    at(T, c0),
    at(T, c1),
    at(c1, c1),
    at(c1, T),
    at(c0, T),
    at(c0, c1),
    at(0, c1),
    at(0, c0),
    at(c0, c0),
  ];
}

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

/** TASK-567: lengths for a run of `total` metres that fill it: as many slabs near `target` as
 * fit, all one length within the least and most, `gap` apart; none where not even one fits. */
export function fillRun(
  total: number,
  target: number,
  [least, most]: readonly [number, number],
  gap: number,
): number[] {
  if (total < least - 1e-6) return [];
  let k = Math.max(1, Math.round((total + gap) / (target + gap)));
  const l = () => (total - (k - 1) * gap) / k;
  while (l() > most + 1e-6) k++;
  while (k > 1 && l() < least - 1e-6) k--;
  return Array.from({ length: k }, () => Math.min(most, l()));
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
  /** Whether a band runs on to the corner where two carrying sides meet (else both stop short). */
  turnCorners?: boolean;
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
      // A carrying neighbour round a convex corner: the band ending there takes the corner (to
      // the neighbour's setback) where the rule turns corners; the other stops short of it.
      if (carries(other) && convex)
        return rule.turnCorners && other === k + 1
          ? rule.setback
          : rule.setback + rule.depth + rule.gap;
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
        rules: [
          ...rule.rules,
          `${fmt(l)} × ${fmt(rule.depth)}, ${fmt(rule.setback)} behind the lot line`,
        ],
      });
    }
  }
  return out;
}

/* ---------------------------------------------------------------------------------------------- */
/* Estates: a grid of streets, an estate road inside each square. */

export interface EstateSpec {
  /** Grid spacing, centreline to centreline: one estate a square. */
  pitch: number;
  /** The outer strip's width: from the street's lot line to the estate road's. */
  strip: number;
  /** The estate road's role (its clearance and tags). */
  road: StreetRole;
  /** Every how many grid lines a corridor runs (counted from the area's edge); the lines between
   * are single `minor` streets. 1: every line a corridor. */
  every: number;
  /** A corridor's two carriageways, centreline to centreline; 0: one road. */
  median: number;
  /** Each carriageway's role (one road's, where `median` is 0). */
  carriageway: StreetRole;
  /** The single streets between corridors. */
  minor: StreetRole;
  /** A slip road's legs where two corridors cross; 0: none. */
  slip: number;
  /** About how far apart the median opens between crossings, beside the gates; 0: at gates only. */
  openings: number;
  /** Two estate roads crossing inside the loop, from the middle of each side: four courts. */
  cross?: boolean;
  /** TASK-567: each grid line inside the area moved by up to this share of the pitch, drawn per
   * line, so that the estates differ in size. */
  vary?: number;
  /** TASK-567: where the cross meets the loop, drawn per estate up to this share of the loop's
   * side off its middle, so that the courts differ in size. */
  crossShift?: number;
  /** TASK-567: weights of each estate's access road, drawn per estate: the loop with two gates,
   * a spur (a dead end in), a U (in and back out to the same street) or a road through. Unset:
   * every estate a loop. */
  access?: readonly [number, number, number, number];
  /** TASK-569: with `cross`, the loop's way from the main gate along the cross to the service gate
   * (the south street to the north one) is a street of this role, the rest of the loop and the
   * cross staying estate roads: the residential street through a microdistrict (Cheryomushki's
   * 25 junctions a km² are its streets meeting the avenues). Unset: estate roads only. */
  through?: StreetRole;
}

export type Access = 'loop' | 'spur' | 'u' | 'through';
const ACCESS: Access[] = ['loop', 'spur', 'u', 'through'];

export interface Estate {
  /** Its column and row in the grid. */
  index: readonly [number, number];
  centre: Point;
  /** The square between its grid lines' centres, and its lot lines (the streets' clearance in). */
  cell: { x0: number; y0: number; x1: number; y1: number };
  lot: { x0: number; y0: number; x1: number; y1: number };
  /** Where the cross's two roads run (with `cross`): x of the north-south one, y of the other. */
  cross: Point;
  /** The estate road's loop: its centreline's west, south, east and north. */
  loop: { x0: number; y0: number; x1: number; y1: number };
  /** Where the gates' spurs run (the main gate south, the service gate north). */
  southGate: number;
  northGate: number;
  /** Where the spurs leave the streets south and north: the near carriageway's centreline. */
  southStreet: number;
  northStreet: number;
  /** TASK-567: the access road's form; its centrelines (the loop's ring closed, the others from a
   * street's carriageway in); where its car park belongs. */
  access: Access;
  roads: Point[][];
  hub: Point;
}

/** A grid line: where it runs, whether it is a corridor, and its carriageways' offsets. */
interface Line {
  at: number;
  corridor: boolean;
  /** Offsets of its carriageways from `at` (one where it is a single road or the area's edge). */
  tracks: number[];
  role: StreetRole;
}

function linesOf(ctx: Context, spec: EstateSpec): Line[] {
  const n = Math.max(1, Math.floor(ctx.sizeM / spec.pitch + 1e-6));
  const random = ctx.random('lines');
  return Array.from({ length: n + 1 }, (_, k): Line => {
    const shift = Math.round(spec.pitch * (spec.vary ?? 0) * random.uniform(-1, 1));
    const at = (k - n / 2) * spec.pitch + (k > 0 && k < n ? shift : 0);
    const corridor = k % Math.max(1, Math.round(spec.every)) === 0;
    const m = corridor ? spec.median / 2 : 0;
    // At the area's edge only the inner carriageway is laid.
    const tracks = m === 0 ? [0] : k === 0 ? [m] : k === n ? [-m] : [-m, m];
    return { at, corridor, tracks, role: corridor ? spec.carriageway : spec.minor };
  });
}

/** From a line's centre to its lot line on one side (+1: east or north; -1: west or south). */
function reachOf(line: Line, side: 1 | -1): number {
  const near = side > 0 ? Math.max(...line.tracks) : Math.min(...line.tracks);
  return side * near + ROLES[line.role].clearance;
}

/** The estate road's centreline distance from a line's lot line, the strip kept within what
 * leaves an inner ground at least 40 m across. */
function insetOf(spec: EstateSpec, lot: number): number {
  const road = ROLES[spec.road].clearance;
  const most = spec.pitch / 2 - 20 - 2 * road - lot;
  return Math.max(0, Math.min(spec.strip, most)) + road;
}

/** The estates of the area: whole squares, centred, at least one. The gate across a street from
 * another estate's lies opposite it, so the two share a junction. */
export function estates(ctx: Context, spec: EstateSpec): Estate[] {
  const lines = linesOf(ctx, spec);
  const n = lines.length - 1;
  const random = ctx.random('estates');
  // The gate on each west-east line, for each column: 25 m of the loop's side clear of its corners.
  const gates = lines.map(() => Array.from({ length: n }, () => random.uniform(-0.6, 0.6)));
  const out: Estate[] = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const west = lines[i]!,
        east = lines[i + 1]!,
        south = lines[j]!,
        north = lines[j + 1]!;
      const x0 = west.at + reachOf(west, 1),
        x1 = east.at - reachOf(east, -1);
      const loop = {
        x0: x0 + insetOf(spec, reachOf(west, 1)),
        y0: south.at + reachOf(south, 1) + insetOf(spec, reachOf(south, 1)),
        x1: x1 - insetOf(spec, reachOf(east, -1)),
        y1: north.at - reachOf(north, -1) - insetOf(spec, reachOf(north, -1)),
      };
      const reach = Math.max(0, (loop.x1 - loop.x0) / 2 - 25);
      const mid = (loop.x0 + loop.x1) / 2;
      const southGate = Math.round(mid + gates[j]![i]! * reach),
        northGate = Math.round(mid + gates[j + 1]![i]! * reach);
      // The cross off the middle by its own draw, kept 20 m from the gates and 40 m in from the
      // loop's corners.
      const shift = ctx.random(`cross:${i},${j}`);
      const along = (lo: number, hi: number, avoid: number[]) => {
        let c = Math.round(
          (lo + hi) / 2 + (hi - lo) * (spec.crossShift ?? 0) * shift.uniform(-1, 1),
        );
        for (const g of avoid) if (Math.abs(c - g) < 20) c = c < g ? g - 20 : g + 20;
        return Math.min(hi - 40, Math.max(lo + 40, c));
      };
      const cross = spec.crossShift
        ? { x: along(loop.x0, loop.x1, [southGate, northGate]), y: along(loop.y0, loop.y1, []) }
        : { x: mid, y: (loop.y0 + loop.y1) / 2 };
      const lot = {
        x0,
        y0: south.at + reachOf(south, 1),
        x1,
        y1: north.at - reachOf(north, -1),
      };
      const southStreet = south.at + Math.max(...south.tracks),
        northStreet = north.at + Math.min(...north.tracks);
      const westStreet = west.at + Math.max(...west.tracks),
        eastStreet = east.at + Math.min(...east.tracks);
      // The access road, its own draw: from a side on a minor street where there is one.
      const draw = ctx.random(`access:${i},${j}`);
      const weights = spec.access ?? [1, 0, 0, 0];
      let pick = draw.next() * weights.reduce((t, w) => t + w, 0);
      const access = ACCESS.find((_, k) => (pick -= weights[k]!) < 0) ?? 'loop';
      const sides = [
        {
          line: south,
          vertical: false,
          street: southStreet,
          edge: lot.y0,
          far: northStreet,
          inward: 1,
          lo: lot.x0,
          hi: lot.x1,
        },
        {
          line: north,
          vertical: false,
          street: northStreet,
          edge: lot.y1,
          far: southStreet,
          inward: -1,
          lo: lot.x0,
          hi: lot.x1,
        },
        {
          line: west,
          vertical: true,
          street: westStreet,
          edge: lot.x0,
          far: eastStreet,
          inward: 1,
          lo: lot.y0,
          hi: lot.y1,
        },
        {
          line: east,
          vertical: true,
          street: eastStreet,
          edge: lot.x1,
          far: westStreet,
          inward: -1,
          lo: lot.y0,
          hi: lot.y1,
        },
      ];
      const minor = sides.filter((d) => !d.line.corridor);
      const side = (minor.length ? minor : sides)[Math.floor(draw.next() * (minor.length || 4))]!;
      // A point at `a` along the side and `b` across it (from the street's carriageway in).
      const P = (a: number, b: number): Point => (side.vertical ? { x: b, y: a } : { x: a, y: b });
      const deep = Math.abs(side.far - side.street);
      const f = draw.uniform(0.3, 0.7),
        g = draw.uniform(0.4, 0.6),
        w = Math.round(draw.uniform(70, 90)),
        d = Math.round(draw.uniform(45, 65));
      const inAt = (t: number) => Math.round(side.edge + side.inward * t);
      let roads: Point[][];
      let hub: Point;
      if (access === 'spur') {
        const a = Math.round(side.lo + 40 + (side.hi - side.lo - 80) * f);
        const end = inAt(Math.max(50, g * deep));
        roads = [[P(a, side.street), P(a, end)]];
        hub = P(a, end);
      } else if (access === 'u') {
        const a = Math.round(side.lo + 30 + (side.hi - side.lo - 60 - w) * f);
        roads = [[P(a, side.street), P(a, inAt(d)), P(a + w, inAt(d)), P(a + w, side.street)]];
        hub = P(a + w / 2, inAt(d / 2));
      } else if (access === 'through') {
        const a = Math.round(side.lo + 40 + (side.hi - side.lo - 80) * f);
        roads = [[P(a, side.street), P(a, side.far)]];
        hub = P(a, (side.street + side.far) / 2);
      } else {
        roads = [
          [
            { x: loop.x0, y: loop.y0 },
            { x: loop.x1, y: loop.y0 },
            { x: loop.x1, y: loop.y1 },
            { x: loop.x0, y: loop.y1 },
            { x: loop.x0, y: loop.y0 },
          ],
          [
            { x: southGate, y: southStreet },
            { x: southGate, y: loop.y0 },
          ],
          [
            { x: northGate, y: loop.y1 },
            { x: northGate, y: northStreet },
          ],
        ];
        hub = { x: northGate, y: loop.y1 };
      }
      out.push({
        index: [i, j],
        centre: { x: (west.at + east.at) / 2, y: (south.at + north.at) / 2 },
        cell: { x0: west.at, y0: south.at, x1: east.at, y1: north.at },
        lot,
        cross,
        loop,
        southGate,
        northGate,
        southStreet,
        northStreet,
        access,
        roads,
        hub,
      });
    }
  return out;
}

/**
 * The street grid and each estate's road: its loop in two halves between the gates, and the two
 * gates' spurs. A corridor is two carriageways `median` apart, joined across the median where the
 * gates face each other and about every `openings` between; slip roads cut the corners where
 * corridors cross.
 */
export function estateNetwork(ctx: Context, spec: EstateSpec, suffix: string): Network {
  const list = estates(ctx, spec);
  const lines = linesOf(ctx, spec);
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
  // A carriageway: vertical (x fixed) or west-east (y fixed), the extra stops along it.
  interface Track {
    vertical: boolean;
    c: number;
    line: Line;
    stops: number[];
  }
  const tracks: Track[] = [];
  for (const vertical of [true, false])
    for (const line of lines)
      for (const o of line.tracks) tracks.push({ vertical, c: line.at + o, line, stops: [] });
  const across = (vertical: boolean) =>
    tracks.filter((t) => t.vertical !== vertical).map((t) => t.c);
  const trackAt = (vertical: boolean, c: number) =>
    tracks.find((t) => t.vertical === vertical && Math.abs(t.c - c) < 1e-6);
  const streets: NetworkStreet[] = [];
  const half = spec.pitch / 2;
  const lo = lines[0]!.at,
    hi = lines.at(-1)!.at;

  // Gates: a spur from the near carriageway to the loop; where gates face each other across a
  // corridor, the median opens between them.
  const opened = new Map<Track, number[]>();
  for (const e of list) {
    if (e.access !== 'loop') {
      // A spur, a U or a road through: stops on the carriageways it leaves from.
      for (const road of e.roads) {
        // An end on a street: across a carriageway running the other way from its last piece.
        for (const [q, r] of [
          [road[0]!, road[1]!],
          [road.at(-1)!, road.at(-2)!],
        ] as const) {
          const vertical = Math.abs(q.x - r.x) > 1e-6;
          const t = trackAt(vertical, vertical ? q.x : q.y);
          if (t) t.stops.push(vertical ? q.y : q.x);
        }
        streets.push({ role: spec.road, nodes: road.map((q) => at(q.x, q.y)), name: '' });
      }
      continue;
    }
    const { x0, y0, x1, y1 } = e.loop;
    const road = name(' Garden Road');
    const s = at(e.southGate, y0),
      nGate = at(e.northGate, y1);
    // With the cross, the loop also stops where the cross meets it.
    const { x: cx, y: cy } = e.cross;
    const through = spec.cross && spec.through;
    const loopHalf = (x: number) => {
      const between = (g: number) => spec.cross && (cx - g) * (x - cx) > 0;
      // With a street through, the loop's piece between a gate and the cross is the street's.
      const south = between(e.southGate) ? [at(cx, y0)] : [];
      const north = between(e.northGate) ? [at(cx, y1)] : [];
      return [
        ...(through && south.length ? [] : [s]),
        ...south,
        at(x, y0),
        ...(spec.cross ? [at(x, cy)] : []),
        at(x, y1),
        ...north,
        ...(through && north.length ? [] : [nGate]),
      ];
    };
    streets.push(
      { role: spec.road, nodes: loopHalf(x0), name: road },
      { role: spec.road, nodes: loopHalf(x1), name: road },
    );
    if (through) {
      const ends = (g: number, y: number) => (Math.abs(g - cx) > 1e-6 ? [at(cx, y)] : []);
      streets.push(
        {
          role: through,
          nodes: [
            at(e.southGate, e.southStreet),
            s,
            ...ends(e.southGate, y0),
            at(cx, cy),
            ...ends(e.northGate, y1).reverse(),
            nGate,
            at(e.northGate, e.northStreet),
          ],
          name: name(' Street'),
        },
        { role: spec.road, nodes: [at(x0, cy), at(cx, cy), at(x1, cy)], name: '' },
      );
    } else {
      streets.push(
        { role: spec.road, nodes: [at(e.southGate, e.southStreet), s], name: '' },
        { role: spec.road, nodes: [at(e.northGate, e.northStreet), nGate], name: '' },
      );
      if (spec.cross)
        streets.push(
          { role: spec.road, nodes: [at(cx, y0), at(cx, cy), at(cx, y1)], name: '' },
          { role: spec.road, nodes: [at(x0, cy), at(cx, cy), at(x1, cy)], name: '' },
        );
    }
    for (const [c, x] of [
      [e.southStreet, e.southGate],
      [e.northStreet, e.northGate],
    ] as const) {
      const t = trackAt(false, c)!;
      t.stops.push(x);
      if (t.line.tracks.length === 2) opened.set(t, [...(opened.get(t) ?? []), x]);
    }
  }
  // Median openings: at gates, and about every `openings` along the rest.
  for (const vertical of [true, false])
    for (const line of lines) {
      if (line.tracks.length !== 2) continue;
      const [a, b] = line.tracks.map((o) => trackAt(vertical, line.at + o)!) as [Track, Track];
      const xs = new Set<number>([...(opened.get(a) ?? []), ...(opened.get(b) ?? [])]);
      if (spec.openings > 0) {
        const crossings = [...new Set(lines.map((l) => l.at))];
        for (let k = 1; k < crossings.length; k++) {
          const from = crossings[k - 1]! + spec.median,
            to = crossings[k]! - spec.median;
          const count = Math.round((to - from) / spec.openings) - 1;
          for (let q = 1; q <= count; q++) {
            const x = Math.round(from + ((to - from) * q) / (count + 1));
            if ([...xs].some((g) => Math.abs(g - x) < 40)) continue;
            xs.add(x);
          }
        }
      }
      for (const x of xs) {
        a.stops.push(x);
        b.stops.push(x);
        const p = (t: Track) => (vertical ? at(t.c, x) : at(x, t.c));
        streets.push({ role: line.role, nodes: [p(a), p(b)], name: '' });
      }
    }
  // Slip roads where corridors cross: one across each corner of the crossing, from `slip` along
  // one carriageway to `slip` along the other, bowed toward the corner, on the side away from the
  // median.
  if (spec.slip > 0)
    for (const v of lines)
      for (const h of lines) {
        if (!v.corridor || !h.corridor) continue;
        for (const sx of [-1, 1] as const)
          for (const sy of [-1, 1] as const) {
            const ox = sx > 0 ? Math.max(...v.tracks) : Math.min(...v.tracks),
              oy = sy > 0 ? Math.max(...h.tracks) : Math.min(...h.tracks);
            // Only where two whole corridors cross, not on the area's edge.
            if (v.tracks.length !== 2 || h.tracks.length !== 2) continue;
            const x = v.at + ox,
              y = h.at + oy;
            const ax = x + sx * spec.slip,
              by = y + sy * spec.slip;
            if (ax < lo || ax > hi || by < lo || by > hi) continue;
            if (Math.abs(ax - v.at) > half - 30 || Math.abs(by - h.at) > half - 30) continue;
            trackAt(false, y)!.stops.push(ax);
            trackAt(true, x)!.stops.push(by);
            // Curved toward the corner: its middle 0.4 of the way from the chord to the corner.
            const mx = (ax + x) / 2 + 0.4 * (x - (ax + x) / 2),
              my = (y + by) / 2 + 0.4 * (y - (y + by) / 2);
            streets.push({ role: v.role, nodes: [at(ax, y), at(mx, my), at(x, by)], name: '' });
          }
      }
  // The carriageways, each from the first track across it to the last.
  const named = new Map<string, string>();
  for (const t of tracks) {
    const key = `${t.vertical}:${t.line.at}`;
    const others = across(t.vertical);
    const ds = [...new Set([...others, ...t.stops])].sort((p, q) => p - q);
    const from = Math.min(...others),
      to = Math.max(...others);
    const nodes = ds
      .filter((d) => d >= from - 1e-6 && d <= to + 1e-6)
      .map((d) => (t.vertical ? at(t.c, d) : at(d, t.c)));
    if (!named.has(key)) named.set(key, name(suffix));
    streets.push({ role: t.line.role, nodes, name: named.get(key)! });
  }
  return { points, streets };
}

/** The estate a block lies in: the one whose square holds the block's face's middle. */
export function estateOf(list: readonly Estate[], block: Block): Estate | null {
  const lot = block.lot ?? block.face;
  const b = boxOf(lot);
  const c = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  return (
    list.find((e) => c.x > e.cell.x0 && c.x < e.cell.x1 && c.y > e.cell.y0 && c.y < e.cell.y1) ??
    null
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

/** Whether two outlines of any shape or turn keep `gap` apart (TASK-567). */
export function clearOf(a: readonly Point[], b: readonly Point[], gap: number): boolean {
  const p = boxOf(a),
    q = boxOf(b);
  if (
    p.maxX + gap <= q.minX ||
    q.maxX + gap <= p.minX ||
    p.maxY + gap <= q.minY ||
    q.maxY + gap <= p.minY
  )
    return true;
  if (inside(a[0]!, [...b]) || inside(b[0]!, [...a])) return false;
  for (let i = 0; i < a.length; i++)
    for (let j = 0; j < b.length; j++)
      if (
        segmentDistance(a[i]!, a[(i + 1) % a.length]!, b[j]!, b[(j + 1) % b.length]!) <
        Math.max(gap - 1e-6, 1e-9)
      )
        return false;
  return true;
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

/* ---------------------------------------------------------------------------------------------- */
/* TASK-567: plans drawn once an estate, in frames turned with no angle computed. */

/** A ring given in a frame's coordinates (s along `u`, t along `v`), counter-clockwise whatever
 * the frame's handedness. */
export function framed(
  o: Point,
  u: Point,
  v: Point,
  local: readonly (readonly [number, number])[],
): Point[] {
  const ring = local.map(([s, t]) => add(add(o, u, s), v, t));
  return signedArea(ring) < 0 ? ring.reverse() : ring;
}

/**
 * Building plans in a frame: `W` along s, `L` along t, wings `w` deep. A rectangle; an L (one wing
 * along s, one along t); a U or Π (a base along s, two wings up along t); an H (two wings along t
 * joined by a bar `b` deep across their middle).
 */
export function plan(
  kind: 'rect' | 'L' | 'U' | 'H',
  W: number,
  L: number,
  w: number,
  b = w,
): [number, number][] {
  if (kind === 'L')
    return [
      [0, 0],
      [W, 0],
      [W, w],
      [w, w],
      [w, L],
      [0, L],
    ];
  if (kind === 'U')
    return [
      [0, 0],
      [W, 0],
      [W, L],
      [W - w, L],
      [W - w, w],
      [w, w],
      [w, L],
      [0, L],
    ];
  if (kind === 'H') {
    const t1 = (L - b) / 2,
      t2 = (L + b) / 2;
    return [
      [0, 0],
      [w, 0],
      [w, t1],
      [W - w, t1],
      [W - w, 0],
      [W, 0],
      [W, L],
      [W - w, L],
      [W - w, t2],
      [w, t2],
      [w, L],
      [0, L],
    ];
  }
  return [
    [0, 0],
    [W, 0],
    [W, L],
    [0, L],
  ];
}

/** A direction turned off east by a slope (tan of the angle) drawn from `random`: within ±`most`,
 * at least `least` where turned at all; unturned with chance `straight`. */
export function turned(random: Random, straight: number, least: number, most: number): Point {
  const keep = random.next() < straight;
  const t = random.uniform(least, most) * (random.next() < 0.5 ? -1 : 1);
  return keep ? EAST : unit({ x: 1, y: t });
}

const plans = new WeakMap<Context, Map<string, Draft[]>>();

/** A plan made once a run (`ctx`) and key: the drafts of a whole estate, given to their plots by
 * `onPlot`. */
export function planOnce(ctx: Context, key: string, make: () => Draft[]): Draft[] {
  let byKey = plans.get(ctx);
  if (!byKey) plans.set(ctx, (byKey = new Map()));
  let out = byKey.get(key);
  if (!out) byKey.set(key, (out = make()));
  return out;
}

/** The plan's drafts that lie inside the plot, as the plot's own. */
export const onPlot = (drafts: readonly Draft[], plot: Plot): Draft[] =>
  drafts.filter((d) => fits(d.ring, plot)).map((d) => ({ ...d, plot: plot.id }));

export interface GroupRule {
  /** Slab length, least and most. */
  length: readonly [number, number];
  depth: number;
  /** Clear ground between the rows of a group (the sun spacing), and between groups (a yard). */
  rowGap: number;
  yard: readonly [number, number];
  /** Weights of a group's size: 1, 2, 3, 4 rows. */
  sizes: readonly number[];
  /** Clear ground between two slabs of a row (the fire spacing). */
  endGap: number;
}

/**
 * Slabs in rows across a convex ground, the rows running along `u`: rows in groups (a group's
 * rows `rowGap` apart, groups a yard apart), the stack centred across the ground; each row one or
 * two slabs of a drawn length, set off along the row by its own draw (staggered). Each ring with
 * its row's group and whether it is in the last row.
 */
export function groupRows(
  ground: readonly Point[],
  u: Point,
  rule: GroupRule,
  random: Random,
): { ring: Point[]; group: number; last: boolean }[] {
  const n = left(u);
  const b0 = boxOf(ground);
  const c = { x: (b0.minX + b0.maxX) / 2, y: (b0.minY + b0.maxY) / 2 };
  const local = ground.map((p) => ({ x: dot(sub(p, c), u), y: dot(sub(p, c), n) }));
  const b = boxOf(local);
  const span = b.maxY - b.minY;
  const rows: { t: number; group: number }[] = [];
  const total = rule.sizes.reduce((s, w) => s + w, 0);
  let t = 0;
  for (let group = 0; t + rule.depth <= span; group++) {
    let pick = random.next() * total,
      size = 1;
    for (const [k, w] of rule.sizes.entries())
      if ((pick -= w) < 0) {
        size = k + 1;
        break;
      }
    for (let k = 0; k < size && t + rule.depth <= span; k++) {
      rows.push({ t, group });
      t += rule.depth + rule.rowGap;
    }
    t += random.uniform(rule.yard[0], rule.yard[1]) - rule.rowGap;
  }
  if (!rows.length) return [];
  const used = rows.at(-1)!.t + rule.depth;
  const out: { ring: Point[]; group: number; last: boolean }[] = [];
  for (const [k, row] of rows.entries()) {
    const y0 = b.minY + (span - used) / 2 + row.t,
      y1 = y0 + rule.depth;
    const s0 = spanAt(local, y0 + 1e-6),
      s1 = spanAt(local, y1 - 1e-6);
    if (!s0 || !s1) continue;
    const lo = Math.max(s0[0], s1[0]),
      hi = Math.min(s0[1], s1[1]);
    const target = random.uniform(rule.length[0], rule.length[1]);
    const two = random.next() < 0.7;
    let count = two && hi - lo >= 2 * rule.length[0] + rule.endGap ? 2 : 1;
    const l = Math.min(target, (hi - lo - (count - 1) * rule.endGap) / count);
    if (l < rule.length[0] - 1e-6) continue;
    const free = hi - lo - count * l - (count - 1) * rule.endGap;
    let x = lo + free * random.uniform(0.15, 0.85);
    for (; count > 0; count--) {
      out.push({
        ring: framed(
          c,
          u,
          n,
          plan('rect', l, rule.depth, 0).map(([s, q]) => [s + x, q + y0]),
        ),
        group: row.group,
        last: k === rows.length - 1,
      });
      x += l + rule.endGap;
    }
  }
  return out;
}
