import {
  add,
  boxOf,
  contains,
  cross,
  dist,
  dot,
  inside,
  left,
  len,
  orientedBox,
  pointPolyline,
  ringSegment,
  scale,
  segmentDistance,
  sub,
  unit,
  type Point,
} from './geometry';
import { insertPoint, ROLES } from './network';
import type { Layout, Plot, StreetRole } from './types';

/**
 * TASK-560: where parking can go on a plot, and how a drive reaches it from a street.
 *
 * A frame is a plot's own axes: `u` along its street front (the lot line, counter-clockwise), `n`
 * into the plot; a box is a rectangle in it. The free box of a plot is its largest rectangle clear
 * of its line and of every building by the given margins. A drive leaves a box's side square to
 * it and meets a street's centreline square, clear of the street's junctions, of other drives'
 * mouths, of buildings, other car parks and other plots.
 */

export interface Frame {
  u: Point;
  n: Point;
}
export interface Box {
  a0: number;
  a1: number;
  b0: number;
  b1: number;
}

export const at = (f: Frame, a: number, b: number): Point => add(scale(f.u, a), f.n, b);
export const local = (f: Frame, p: Point) => ({ a: dot(p, f.u), b: dot(p, f.n) });
/** The box as a counter-clockwise ring. */
export const boxRing = (f: Frame, { a0, a1, b0, b1 }: Box): Point[] => [
  at(f, a0, b0),
  at(f, a1, b0),
  at(f, a1, b1),
  at(f, a0, b1),
];

/** A plot's frame: along its longest front segment, else its oriented box. */
export function plotFrame(plot: Plot): Frame {
  let u = orientedBox(plot.ring).u;
  if (plot.front && plot.front.length > 1) {
    let longest = 0;
    for (let i = 1; i < plot.front.length; i++) {
      const l = dist(plot.front[i]!, plot.front[i - 1]!);
      if (l > longest) [longest, u] = [l, unit(sub(plot.front[i]!, plot.front[i - 1]!))];
    }
  }
  return { u, n: left(u) };
}

/** Whether the ring keeps `margin` from every obstacle (and does not overlap one). */
export function clearOf(ring: Point[], obstacles: readonly Point[][], margin: number): boolean {
  const box = boxOf(ring);
  for (const o of obstacles) {
    const ob = boxOf(o);
    if (
      ob.minX > box.maxX + margin ||
      ob.maxX < box.minX - margin ||
      ob.minY > box.maxY + margin ||
      ob.maxY < box.minY - margin
    )
      continue;
    if (o.some((p) => inside(p, ring)) || ring.some((p) => inside(p, o))) return false;
    for (let i = 0; i < ring.length; i++)
      if (ringSegment(o, ring[i]!, ring[(i + 1) % ring.length]!) < margin) return false;
  }
  return true;
}

/**
 * The boxes of free ground in `ring` (a plot), on a grid of `step` metres: clear of its line by
 * `margin` and of each obstacle by `gap`. Each maximal box is scored by `score(along u, along n)`;
 * the best few are returned, best first, each checked exactly.
 */
export function freeBoxes(
  ring: Point[],
  obstacles: readonly Point[][],
  f: Frame,
  margin: number,
  gap: number,
  score: (lu: number, ln: number) => number,
  count = 4,
  step = 1,
): Box[] {
  const as = ring.map((p) => dot(p, f.u)),
    bs = ring.map((p) => dot(p, f.n));
  const A0 = Math.min(...as),
    B0 = Math.min(...bs);
  const nx = Math.floor((Math.max(...as) - A0) / step),
    ny = Math.floor((Math.max(...bs) - B0) / step);
  if (nx < 2 || ny < 2) return [];
  const near = obstacles.filter((o) => {
    const ob = boxOf(o),
      rb = boxOf(ring);
    return !(
      ob.minX > rb.maxX + gap ||
      ob.maxX < rb.minX - gap ||
      ob.minY > rb.maxY + gap ||
      ob.maxY < rb.minY - gap
    );
  });
  // A cell is free when its centre lies inside, half a diagonal further than the margins.
  const half = step * 0.71;
  const free = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const c = at(f, A0 + (i + 0.5) * step, B0 + (j + 0.5) * step);
      if (!inside(c, ring) || pointPolyline(c, [...ring, ring[0]!]) < margin + half) continue;
      if (near.some((o) => inside(c, o) || pointPolyline(c, [...o, o[0]!]) < gap + half)) continue;
      free[j * nx + i] = 1;
    }
  // Every maximal box, by the histogram of free runs along n.
  const heights = new Int32Array(nx);
  const found: { box: Box; score: number }[] = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) heights[i] = free[j * nx + i] ? heights[i]! + 1 : 0;
    const stack: number[] = [];
    for (let i = 0; i <= nx; i++) {
      const h = i < nx ? heights[i]! : 0;
      while (stack.length && heights[stack.at(-1)!]! >= h) {
        const top = stack.pop()!;
        const height = heights[top]!;
        if (!height) continue;
        const from = stack.length ? stack.at(-1)! + 1 : 0;
        const box = {
          a0: A0 + from * step,
          a1: A0 + i * step,
          b0: B0 + (j + 1 - height) * step,
          b1: B0 + (j + 1) * step,
        };
        const s = score(box.a1 - box.a0, box.b1 - box.b0);
        if (s > 0) found.push({ box, score: s });
      }
      stack.push(i);
    }
  }
  found.sort(
    (p, q) =>
      q.score - p.score ||
      q.box.a1 - q.box.a0 + q.box.b1 - q.box.b0 - (p.box.a1 - p.box.a0 + p.box.b1 - p.box.b0) ||
      p.box.b0 - q.box.b0 ||
      p.box.a0 - q.box.a0,
  );
  const out: Box[] = [];
  for (const { box } of found) {
    if (out.length >= count) break;
    // Distinct from those kept: not the same box shifted by a cell.
    if (out.some((o) => Math.abs(o.a0 - box.a0) + Math.abs(o.b0 - box.b0) < 3 * step)) continue;
    const exact = boxRing(f, box);
    if (!contains(ring, exact) || !clearOf(exact, near, gap)) continue;
    out.push(box);
  }
  return out;
}

/** A street's junctions: points shared with another street, and its ends. */
export function junctionPoints(layout: Layout): Map<number, Point[]> {
  const { points, streets } = layout.network;
  const uses = new Map<number, number>();
  for (const s of streets) for (const id of new Set(s.nodes)) uses.set(id, (uses.get(id) ?? 0) + 1);
  const out = new Map<number, Point[]>();
  for (const [k, s] of streets.entries())
    out.set(
      k,
      s.nodes
        .filter((id, i) => uses.get(id)! > 1 || i === 0 || i === s.nodes.length - 1)
        .map((id) => points[id]!),
    );
  return out;
}

/** The mouths of the drives placed so far. */
export function mouths(layout: Layout): Point[] {
  return (layout.parking ?? []).flatMap((p) =>
    p.drive ? [layout.network.points[p.drive.mouth]!] : p.access ? [p.access.mouth] : [],
  );
}

/** How far a drive's mouth stays from a junction of its street, by the street's role. */
const JUNCTION_CLEAR_M: Record<StreetRole, number> = {
  arterial: 25,
  collector: 20,
  local: 15,
  'cul-de-sac': 15,
  street: 15,
  lane: 12,
  alley: 10,
  footway: 10,
};
/** Mouths of two drives stay this far apart. */
const MOUTH_GAP_M = 12;
/** The longest drive from the box's side to the street's centreline. */
const DRIVE_REACH_M = 40;
/** A drive (6 m wide) stays this far, centreline to outline, from buildings and other car parks. */
const DRIVE_CLEAR_M = 3.5;

export interface Drive {
  street: number;
  role: StreetRole;
  mouth: Point;
  /** Where the drive meets the box's side. */
  gate: Point;
  length: number;
}

/**
 * The drive from `gate` (on a box's side) out along `out` to the nearest street it meets square
 * (within 20 degrees), or null when no street qualifies: clear of the street's junctions and
 * other mouths, of buildings and car parks, and on its way out inside `plot` wherever it crosses
 * the block's lot.
 */
export function driveFrom(
  layout: Layout,
  plot: Plot,
  gate: Point,
  out: Point,
  junctions: Map<number, Point[]>,
  bounds: number,
  ignore: readonly Point[][] = [],
): Drive | null {
  const { points, streets } = layout.network;
  let best: Drive | null = null;
  for (const [k, s] of streets.entries()) {
    for (let i = 1; i < s.nodes.length; i++) {
      const a = points[s.nodes[i - 1]!]!,
        b = points[s.nodes[i]!]!;
      const d = sub(b, a);
      const c = cross(out, d);
      if (Math.abs(c) < 1e-9) continue;
      const t = cross(sub(a, gate), d) / c;
      const v = cross(sub(a, gate), out) / c;
      if (t <= 0.5 || t > DRIVE_REACH_M || v < 0 || v > 1 || (best && t >= best.length)) continue;
      // Square: the drive's direction across the street's within 20 degrees of its normal.
      if (Math.abs(dot(out, d)) / len(d) > 0.34) continue;
      best = { street: k, role: s.role, mouth: add(gate, out, t), gate, length: t };
    }
  }
  if (!best) return null;
  const { mouth } = best;
  if (Math.abs(mouth.x) > bounds || Math.abs(mouth.y) > bounds) return null;
  if (junctions.get(best.street)!.some((j) => dist(j, mouth) < JUNCTION_CLEAR_M[best.role]))
    return null;
  for (const [k, list] of junctions)
    if (k !== best.street && list.some((j) => dist(j, mouth) < JUNCTION_CLEAR_M.local)) return null;
  if (mouths(layout).some((m) => dist(m, mouth) < MOUTH_GAP_M)) return null;
  // No other street crosses it.
  for (const [k, s] of streets.entries()) {
    if (k === best.street) continue;
    for (let i = 1; i < s.nodes.length; i++)
      if (segmentDistance(gate, mouth, points[s.nodes[i - 1]!]!, points[s.nodes[i]!]!) < 4)
        return null;
  }
  const obstacles = [
    ...layout.buildings.map((b) => b.ring),
    ...(layout.parking ?? []).filter((p) => p.form !== 'on-street').map((p) => p.ring),
    ...(layout.parking ?? []).flatMap((p) => (p.structures ?? []).map((s) => s.ring)),
  ].filter((r) => !ignore.includes(r));
  for (const o of obstacles) if (ringSegment(o, gate, mouth) < DRIVE_CLEAR_M) return null;
  // On the block's own ground it crosses its plot only.
  const block = layout.blocks[plot.block]!;
  const lot = block.lot;
  if (lot)
    for (let s = 0; s <= best.length; s += 1) {
      const p = add(gate, out, s);
      if (
        inside(p, lot) &&
        !inside(p, plot.ring) &&
        pointPolyline(p, [...plot.ring, plot.ring[0]!]) > 0.5
      )
        return null;
    }
  return best;
}

/** Puts the drive's mouth into its street; returns its point index. */
export const openMouth = (layout: Layout, drive: Drive) =>
  insertPoint(layout.network, drive.street, drive.mouth);

/** A role's rank as a drive's street: the quieter the better. */
export const quiet = (role: StreetRole) =>
  role === 'arterial' ? 3 : role === 'collector' ? 2 : role === 'alley' ? 1 : 0;

export { ROLES };
