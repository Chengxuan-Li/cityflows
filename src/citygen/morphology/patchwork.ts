import type { Random } from '../../geo/random';
import {
  add,
  cross,
  dot,
  inside,
  isSimple,
  left,
  lerp,
  segmentDistance,
  sub,
  unit,
  type Point,
} from './geometry';
import { faces, lotLine } from './network';
import { planarize, toNetwork, type Line } from './planar';
import type { Block, Network, StreetRole } from './types';

/**
 * TASK-558: a street fabric in patches. Fixed lines (boulevards, main roads, the area's frame)
 * divide the area into patches; each patch is filled with its own oriented fabric: parallel rows
 * (terrace streets, the old fabric's long streets) and short cross streets between neighbouring
 * rows, staggered from band to band so that most junctions are Ts, as in the references (Paris's
 * wedges between boulevards, terraces laid out estate by estate at their own angle).
 */

/** The faces the fixed lines make: the patches, counter-clockwise, each edge's street role. */
export const patches = (fixed: Line[]) => faces(toNetwork(planarize(fixed, 0.5)));

/** A direction for a pseudo-angle (`streets.ts`, 0 to 4 a full turn), without trigonometry. */
export function direction(q: number): Point {
  const r = ((q % 4) + 4) % 4;
  const k = Math.floor(r),
    f = r - k;
  const d = [
    { x: 1 - f, y: f },
    { x: -f, y: 1 - f },
    { x: -(1 - f), y: -f },
    { x: f, y: -(1 - f) },
  ][k]!;
  return unit(d);
}

/** The pieces of segment a→b inside a simple polygon. */
export function clipSegment(poly: readonly Point[], a: Point, b: Point): [Point, Point][] {
  const d = sub(b, a);
  const ts = [0, 1];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!,
      e = sub(poly[(i + 1) % poly.length]!, p);
    const den = cross(d, e);
    if (Math.abs(den) < 1e-12) continue;
    const t = cross(sub(p, a), e) / den,
      s = cross(sub(p, a), d) / den;
    if (t > 0 && t < 1 && s >= 0 && s <= 1) ts.push(t);
  }
  ts.sort((x, y) => x - y);
  const out: [Point, Point][] = [];
  for (let k = 1; k < ts.length; k++) {
    if (ts[k]! - ts[k - 1]! < 1e-9) continue;
    if (inside(lerp(a, b, (ts[k - 1]! + ts[k]!) / 2), [...poly]))
      out.push([lerp(a, b, ts[k - 1]!), lerp(a, b, ts[k]!)]);
  }
  return out;
}

export interface FabricRule {
  /** Along the rows. */
  u: Point;
  /** Row centre to row centre, and cross street to cross street along a band. */
  rowSpacing: number;
  crossSpacing: number;
  /** Share of bands whose cross streets start afresh rather than continue the band before. */
  stagger: number;
  /** Row offsets drawn up to this share of the spacing either way. */
  jitter: number;
  /** Cross streets lean along the rows by this share of the band they cross (0: square). */
  skew?: number;
  row: { role: StreetRole; name: () => string };
  cross: { role: StreetRole; name: () => string };
  /** A service alley down the middle of each band. */
  alley?: boolean;
}

/** Where a fabric's rows run and where each band's cross streets start: shared by every patch
 * that takes the same fabric, so that its streets run on across the lines between them. */
export interface Layout {
  u: Point;
  rows: number[];
  offsets: number[];
  skew: number;
}

/** A fabric laid over `extent`: rows dividing it into bands as near the spacing as whole bands
 * come, each band's cross streets continuing the band before's or, `stagger` of the time, not. */
export function layout(
  extent: readonly Point[],
  rule: FabricRule,
  random: Random,
  skew = rule.skew ?? 0,
  anchor?: Point,
): Layout {
  const u = rule.u,
    v = left(u);
  const vs = extent.map((p) => dot(p, v));
  const v0 = Math.min(...vs),
    v1 = Math.max(...vs);
  const rows: number[] = [];
  if (anchor) {
    // Rows at whole spacings from a line through `anchor` (the street the fabric runs along), so
    // that none runs alongside it.
    const a = dot(anchor, v),
      step = rule.rowSpacing;
    for (let k = Math.ceil((v0 - a) / step); a + k * step < v1; k++)
      if (k !== 0) rows.push(a + step * (k + random.uniform(-rule.jitter, rule.jitter)));
  } else {
    const count = Math.max(1, Math.round((v1 - v0) / rule.rowSpacing));
    const step = (v1 - v0) / count;
    for (let k = 1; k < count; k++)
      rows.push(v0 + step * (k + random.uniform(-rule.jitter, rule.jitter)));
  }
  const offsets: number[] = [];
  let offset = random.uniform(0, rule.crossSpacing);
  for (let k = 0; k <= rows.length; k++) {
    if (k > 0 && random.next() < rule.stagger) offset = random.uniform(0, rule.crossSpacing);
    offsets.push(offset);
  }
  return { u, rows, offsets, skew };
}

/** The rows, cross streets (and alleys) of a fabric inside one patch, clipped to it. */
export function fillPatch(poly: readonly Point[], rule: FabricRule, fabric: Layout): Line[] {
  const u = fabric.u,
    v = left(u);
  const us = poly.map((p) => dot(p, u)),
    vs = poly.map((p) => dot(p, v));
  const u0 = Math.min(...us) - 1,
    u1 = Math.max(...us) + 1;
  const v0 = Math.min(...vs) - 1,
    v1 = Math.max(...vs) + 1;
  const at = (a: number, b: number) => add({ x: u.x * a, y: u.y * a }, v, b);
  const out: Line[] = [];
  for (const b of fabric.rows) {
    if (b <= v0 || b >= v1) continue;
    const name = rule.row.name();
    for (const [p, q] of clipSegment(poly, at(u0, b), at(u1, b)))
      out.push({ points: [p, q], role: rule.row.role, name });
  }
  // Bands: between rows, the first and last open-ended.
  const bands = [-Infinity, ...fabric.rows, Infinity];
  for (let k = 0; k + 1 < bands.length; k++) {
    const lo = Math.max(v0, bands[k]!),
      hi = Math.min(v1, bands[k + 1]!);
    if (hi <= lo) continue;
    // Cross streets on the band's own phase, wherever the patch starts along it.
    const from =
      fabric.offsets[k]! +
      Math.ceil((u0 - fabric.offsets[k]!) / rule.crossSpacing) * rule.crossSpacing;
    // Leaning streets are placed where they cross the band's middle (its one row, if open).
    const mid = Number.isFinite(bands[k]!)
      ? Number.isFinite(bands[k + 1]!)
        ? (bands[k]! + bands[k + 1]!) / 2
        : bands[k]!
      : Number.isFinite(bands[k + 1]!)
        ? bands[k + 1]!
        : 0;
    const shift = (b: number) => fabric.skew * (b - mid);
    for (let a = from - rule.crossSpacing; a < u1 + rule.crossSpacing; a += rule.crossSpacing) {
      const name = rule.cross.name();
      for (const [p, q] of clipSegment(poly, at(a + shift(lo), lo), at(a + shift(hi), hi)))
        out.push({ points: [p, q], role: rule.cross.role, name });
    }
    if (rule.alley && Number.isFinite(bands[k]!) && Number.isFinite(bands[k + 1]!))
      for (const [p, q] of clipSegment(
        poly,
        at(u0, (bands[k]! + bands[k + 1]!) / 2),
        at(u1, (bands[k]! + bands[k + 1]!) / 2),
      ))
        out.push({ points: [p, q], role: 'alley', name: '' });
  }
  return out;
}

/**
 * Faces `network.ts` found no lot for (a street grazing them, not their own): the lot line pulled
 * back further, step by step, until it keeps clear of every street, where it then can.
 */
export function recoverLots(
  blocks: Block[],
  network: Network,
  clearance: (role: StreetRole) => number,
  minAreaM2: number,
) {
  const all = faces(network);
  const segments = network.streets.flatMap((s) =>
    s.nodes.slice(1).map((b, k) => ({
      a: network.points[s.nodes[k]!]!,
      b: network.points[b]!,
      clear: clearance(s.role),
    })),
  );
  const clear = (lot: Point[]) =>
    segments.every(({ a, b, clear }) =>
      lot.every((q, i) => segmentDistance(a, b, q, lot[(i + 1) % lot.length]!) >= clear - 0.5),
    );
  for (const block of blocks) {
    if (block.lot || block.area < minAreaM2) continue;
    const face = all[block.id]!;
    for (const extra of [0, 2, 4, 6]) {
      const line = lotLine(
        face.ring,
        face.edges,
        0,
        face.edges.map((e) => clearance(e.role) + extra),
      );
      if (!line || !isSimple(line.lot) || !clear(line.lot)) continue;
      block.lot = line.lot;
      block.edgeRoles = line.roles;
      block.edgeStreets = line.streets;
      block.chamfer = line.chamfer;
      break;
    }
  }
}
