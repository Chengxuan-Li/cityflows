import type { Random } from '../../geo/random';
import {
  add,
  boxOf,
  boxesMeet,
  cleanRing,
  cross,
  dist,
  dot,
  inside,
  isSimple,
  left,
  lerp,
  meet,
  minWidth,
  orientedBox,
  overlapArea,
  pointPolyline,
  pointSegment,
  polylineLength,
  signedArea,
  splitRing,
  sub,
  triangulate,
  unit,
  type Point,
} from './geometry';
import { CORNER_COS } from './network';
import type { Block, Plot, StreetRole, Subdivision } from './types';

/**
 * TASK-556: a block's lot divided into plots.
 *
 * Perimeter strips (`kind: 'perimeter'`), the plot pattern of a street-fronted block: every
 * fronting side of the lot line gets a strip `depth` deep, cut across into plots of a drawn
 * frontage. Sides joined at gentle bends (a curved street) make one run, cut by length along it, so
 * a curve gives wedge plots and a cul-de-sac's cap pie plots. Where two fronting sides meet at a
 * corner the corner is one plot, square to both. The cuts run from the front line to the back line
 * point for point, so neighbouring plots share their side exactly. A depth that does not fit
 * (strips of opposite sides overlapping, a back line turning over) is tried smaller, down to half;
 * plots that still overlap or leave the lot are left out. What the strips leave inside is the
 * block's yard.
 *
 * Recursive splits (`kind: 'split'`): the oriented box's long side cut across near its middle until
 * each piece is small enough; a piece without a fronting side stays open.
 */

/** No plot narrower than this (its oriented box's short side). */
export const MIN_PLOT_WIDTH_M = 3.5;
/** Overlap below this is rounding: plots share their sides. */
const OVERLAP_M2 = 0.05;
/** A capped corner plot's fronts, at most this share of the depth (`capCorners`). */
const CAP = 0.6;
/** Depths tried: the asked one, then smaller. */
const DEPTH_STEPS = [1, 0.9, 0.8, 0.7, 0.6, 0.5];

export type PlotDraft = Omit<Plot, 'id' | 'block' | 'use'>;

export interface Parcels {
  plots: PlotDraft[];
  /** The ground the strips leave inside the block, where it makes one simple ring. */
  yard: Point[] | null;
  /** The depth used. */
  depth: number;
}

export function subdivide(block: Block, rule: Subdivision, random: Random): Parcels {
  const lot = block.lot;
  if (!lot || rule.kind === 'none') return { plots: [], yard: null, depth: 0 };
  if (rule.kind === 'whole')
    return {
      plots: [{ ring: lot, kind: 'whole', frontage: 0, depth: 0 }],
      yard: null,
      depth: 0,
    };
  if (rule.kind === 'split') return splitPlots(block, rule, random);
  const tris = triangulate(lot);
  let best: Parcels | null = null;
  let bestArea = -1;
  for (const step of DEPTH_STEPS) {
    const depth = rule.depth * step;
    const draw = random.derive(step);
    const drafts = perimeter(
      block,
      depth,
      rule.frontage,
      rule.fronting,
      draw,
      rule.joined,
      rule.capCorners,
    );
    if (!drafts) continue;
    const { kept, dropped } = keepClean(
      drafts.plots,
      tris,
      rule.capCorners ? lot : undefined,
      rule.minDepth ?? 0,
      JOIN_MAX * rule.frontage[1],
    );
    const area = kept.reduce((s, p) => s + signedArea(p.ring), 0);
    // The first depth that drops no plot; with `fullest` (TASK-564), the depth whose kept plots
    // cover the most of the lot, a dropped plot or two (a gap in the row) against a shallow
    // block all round.
    // TASK-566: the yard only where no plot reaches into it (plots trimmed or joined where they
    // meet do not follow the strips' back lines).
    const yard =
      drafts.yard && kept.every((p) => overlapArea(drafts.yard!, p.ring) <= OVERLAP_M2)
        ? drafts.yard
        : null;
    // A depth that draws no plot at all drops none, but is no answer (TASK-565).
    if (!dropped && kept.length && !rule.fullest) return { plots: kept, yard, depth };
    if (area > bestArea + (rule.fullest ? 1 : 0)) {
      bestArea = area;
      best = { plots: kept, yard: dropped ? null : yard, depth };
    }
  }
  return best ?? { plots: [], yard: null, depth: 0 };
}

/** Plots that are simple, wide enough, inside the lot and clear of the plots kept before them.
 * With the lot (`capCorners`, TASK-566), a plot that crosses the lot line or overlaps a plot kept
 * before it is trimmed where the two meet instead (`trimmed`), and a plot still left out goes to
 * its neighbour along the street: the one kept before it, else the next. */
function keepClean(
  plots: PlotDraft[],
  tris: [Point, Point, Point][],
  lot?: Point[],
  minDepth = 0,
  maxFrontage = Infinity,
): { kept: PlotDraft[]; dropped: number } {
  const kept: PlotDraft[] = [];
  const boxes: ReturnType<typeof boxOf>[] = [];
  let dropped = 0;
  const clean = (plot: PlotDraft, skip: number, changed: Map<number, PlotDraft>) => {
    const ring = plot.ring;
    const area = signedArea(ring);
    const box = boxOf(ring);
    return (
      ring.length >= 3 &&
      area > 1 &&
      isSimple(ring) &&
      minWidth(ring) >= MIN_PLOT_WIDTH_M &&
      Math.abs(insideArea(ring, tris) - area) < OVERLAP_M2 + 1e-4 * area &&
      // With `minDepth` (TASK-566): deep enough for a house, and not a wedge to a point (the
      // inside of a bend), or it goes to its neighbour.
      (!minDepth ||
        (meanDepth(plot) >= minDepth &&
          (plot.kind !== 'middle' ||
            polylineLength(plot.back!) >= 0.25 * polylineLength(plot.front!)))) &&
      kept.every((other, k) => {
        const ring2 = (changed.get(k) ?? other).ring;
        return k === skip || !boxesMeet(box, boxOf(ring2)) || overlapArea(ring, ring2) < OVERLAP_M2;
      })
    );
  };
  /** The plot trimmed against the lot and the kept plots, kept if clean; whether it was. */
  const keep = (draft: PlotDraft, replace = -1): boolean => {
    const next = lot
      ? trimmed(draft, lot, kept, boxes, replace, minDepth)
      : { plot: draft, changed: new Map<number, PlotDraft>() };
    if (!next || !clean(next.plot, replace, next.changed)) return false;
    for (const [k, other] of next.changed) {
      kept[k] = other;
      boxes[k] = boxOf(other.ring);
    }
    if (replace >= 0) {
      kept[replace] = next.plot;
      boxes[replace] = boxOf(next.plot.ring);
    } else {
      kept.push(next.plot);
      boxes.push(boxOf(next.plot.ring));
    }
    return true;
  };
  let orphan: PlotDraft | null = null;
  for (const draft of plots) {
    const before = orphan;
    orphan = null;
    if (lot && before && follows(before, draft, maxFrontage) && keep(joinPlots(before, draft)))
      continue;
    if (keep(draft)) continue;
    const last = kept.length - 1;
    if (
      lot &&
      last >= 0 &&
      follows(kept[last]!, draft, maxFrontage) &&
      keep(joinPlots(kept[last]!, draft), last)
    )
      continue;
    if (lot && draft.kind === 'middle') orphan = draft;
    dropped++;
  }
  return { kept, dropped };
}

/** A plot joined with its neighbour is at most this many widest plots wide: a run of plots each
 * too shallow alone is not joined into one long strip, its ground stays yard. */
const JOIN_MAX = 2;

/** Whether `b` is the next plot of `a`'s run along the street (and the two together are no
 * wider than `maxFrontage`). */
const follows = (a: PlotDraft, b: PlotDraft, maxFrontage = Infinity) =>
  a.frontage + b.frontage <= maxFrontage &&
  a.kind === 'middle' &&
  b.kind === 'middle' &&
  a.front!.length === a.back!.length &&
  b.front!.length === b.back!.length &&
  dist(a.front!.at(-1)!, b.front![0]!) < 1e-6;

/** Two neighbouring plots of a run as one. */
function joinPlots(a: PlotDraft, b: PlotDraft): PlotDraft {
  const front = [...a.front!, ...b.front!.slice(1)],
    back = [...a.back!, ...b.back!.slice(1)];
  return {
    ...a,
    ring: cleanRing([...front, ...[...back].reverse()]),
    frontage: a.frontage + b.frontage,
    depth: Math.max(a.depth, b.depth),
    front,
    back,
  };
}

/**
 * TASK-566: plots that meet are trimmed as a straight skeleton divides a block: each keeps the
 * ground nearer its own front line than the other's, so the strips of two sides meet on the
 * bisector of their streets (a mitre at a corner, the middle line between two sides closer than
 * twice the depth) and the ring of plots round a block closes. A plot that crosses the lot line
 * is trimmed the same way against the side it crosses. A front that would be cut, or a piece
 * narrower than a plot, leaves the plot out as before.
 */
function trimmed(
  draft: PlotDraft,
  lot: Point[],
  kept: PlotDraft[],
  boxes: ReturnType<typeof boxOf>[],
  skip: number,
  minDepth: number,
): { plot: PlotDraft; changed: Map<number, PlotDraft> } | null {
  let plot: PlotDraft = draft;
  // The lot sides it crosses: the nearest to each of its points outside the lot.
  const crossed = new Set<number>();
  for (const p of plot.ring) {
    if (inside(p, lot)) continue;
    let best = -1,
      bestD = 0.05;
    for (let i = 0; i < lot.length; i++) {
      const d = pointSegment(p, lot[i]!, lot[(i + 1) % lot.length]!);
      if (d > bestD) continue;
      [best, bestD] = [i, d];
    }
    if (best < 0) {
      for (let i = 0; i < lot.length; i++) {
        const d = pointSegment(p, lot[i]!, lot[(i + 1) % lot.length]!);
        if (best < 0 || d < bestD) [best, bestD] = [i, d];
      }
      crossed.add(best);
    }
  }
  for (const i of crossed) {
    const a = lot[i]!,
      u = unit(sub(lot[(i + 1) % lot.length]!, a));
    plot = split(plot, null, [{ a, n: left(u) }], minDepth)?.[0] ?? shallower(plot, lot) ?? null!;
    if (plot && meanDepth(plot) < minDepth) return null;
    if (!plot) return null;
  }
  // A lot corner inside it (the end of a blind lane behind it): its back comes forward to there.
  if (
    lot.some((v) => inside(v, plot.ring) && pointPolyline(v, [...plot.ring, plot.ring[0]!]) > 0.05)
  ) {
    const next = shallower(plot, lot);
    if (!next || meanDepth(next) < minDepth) return null;
    plot = next;
  }
  const changed = new Map<number, PlotDraft>();
  for (let k = 0; k < kept.length; k++) {
    if (k === skip || !boxesMeet(boxOf(plot.ring), boxes[k]!)) continue;
    if (overlapArea(plot.ring, kept[k]!.ring) < OVERLAP_M2) continue;
    const next = split(plot, kept[k]!, frontLines(kept[k]!), minDepth);
    if (!next || !next[1]) return null;
    plot = next[0];
    changed.set(k, next[1]);
  }
  return { plot, changed };
}

/** The plot cut parallel to its longest front, a metre short of the nearest lot corner inside it;
 * null where under 6 m would be left. */
function shallower(plot: PlotDraft, lot: Point[]): PlotDraft | null {
  let line: Line | null = null,
    longest = 0;
  for (const [j, l] of frontLines(plot).entries()) {
    const d = dist(plot.front![j]!, plot.front![j + 1]!);
    if (d > longest) [line, longest] = [l, d];
  }
  if (!line) return null;
  const { a, n } = line;
  let depth = Infinity;
  for (const v of lot)
    if (inside(v, plot.ring) && pointPolyline(v, [...plot.ring, plot.ring[0]!]) > 0.05)
      depth = Math.min(depth, dot(n, sub(v, a)) - 1);
  if (depth === Infinity) {
    // No corner inside: as deep as its points inside the lot reach.
    depth = 0;
    for (const p of plot.ring) if (inside(p, lot)) depth = Math.max(depth, dot(n, sub(p, a)));
  }
  if (depth < 6) return null;
  return cut(plot, (x) => dot(n, sub(x, a)) - depth);
}

/** A plot's area over its front's length; a corner's is not counted. */
const meanDepth = (plot: PlotDraft) =>
  plot.kind === 'corner'
    ? Infinity
    : signedArea(plot.ring) / Math.max(1e-9, polylineLength(plot.front!));

interface Line {
  a: Point;
  /** The inward normal. */
  n: Point;
}

const frontLines = (plot: PlotDraft): Line[] =>
  plot.front!.slice(1).map((b, j) => ({
    a: plot.front![j]!,
    n: left(unit(sub(b, plot.front![j]!))),
  }));

/** The plot and the other (a kept plot; null for the lot line, `lines` its side) trimmed on the
 * bisector of a front line of each: of the pairs that part them, the one that keeps the most. */
function split(
  plot: PlotDraft,
  other: PlotDraft | null,
  lines: Line[],
  minDepth: number,
): [PlotDraft, PlotDraft | null] | null {
  let best: [PlotDraft, PlotDraft | null] | null = null,
    bestArea = 0;
  for (const p of frontLines(plot))
    for (const q of lines) {
      const d = sub(p.n, q.n);
      if (dot(d, d) < 0.1) continue;
      // Nearer p than q: n_p·(x - a_p) <= n_q·(x - a_q).
      const g = (x: Point) => dot(p.n, sub(x, p.a)) - dot(q.n, sub(x, q.a));
      const mine = cut(plot, g);
      const theirs = other && cut(other, (x) => -g(x));
      if (!mine || (other && !theirs)) continue;
      if (meanDepth(mine) < minDepth || (theirs && meanDepth(theirs) < minDepth)) continue;
      if (theirs && overlapArea(mine.ring, theirs.ring) >= OVERLAP_M2) continue;
      const area = signedArea(mine.ring) + (theirs ? signedArea(theirs.ring) : 0);
      if (area > bestArea) [best, bestArea] = [[mine, theirs], area];
    }
  return best;
}

/** The plot less the side where g > 0; null where that cuts its front or leaves no clean plot.
 * A straight plot's front and back stay point for point (a cut across its back adds a pair), so
 * a band at any share of its depth stays inside it (`footprints.ts`). */
function cut(plot: PlotDraft, g: (x: Point) => number): PlotDraft | null {
  const front = plot.front!,
    back = plot.back!;
  if (front.some((f) => g(f) > 0.01)) return null;
  if (plot.ring.every((x) => g(x) <= 1e-9)) return plot;
  const on = (a: Point, b: Point) => lerp(a, b, g(a) / (g(a) - g(b)));
  let f: Point[], b: Point[], depth: number;
  if (front.length === back.length) {
    f = [];
    b = [];
    let ratio = 0;
    for (let k = 0; k < front.length; k++) {
      const x = g(back[k]!) > 0 ? on(front[k]!, back[k]!) : back[k]!;
      ratio = Math.max(ratio, dist(front[k]!, x) / Math.max(1e-9, dist(front[k]!, back[k]!)));
      f.push(front[k]!);
      b.push(x);
      const n = back[k + 1];
      if (n && g(back[k]!) > 0 !== g(n) > 0) {
        const s = g(back[k]!) / (g(back[k]!) - g(n));
        f.push(lerp(front[k]!, front[k + 1]!, s));
        b.push(lerp(back[k]!, n, s));
      }
    }
    depth = plot.depth * ratio;
  } else {
    // A corner: its back from the last front point round to the first.
    const line = [front.at(-1)!, ...back, front[0]!];
    b = [];
    for (let k = 1; k < line.length; k++) {
      const p = line[k - 1]!,
        q = line[k]!;
      if (g(p) > 0 !== g(q) > 0) b.push(on(p, q));
      if (k + 1 < line.length && g(q) <= 0) b.push(q);
    }
    f = front;
    depth = plot.depth;
  }
  const ring = cleanRing(front.length === back.length ? [...f, ...[...b].reverse()] : [...f, ...b]);
  if (ring.length < 3 || signedArea(ring) < 1 || !isSimple(ring)) return null;
  if (minWidth(ring) < MIN_PLOT_WIDTH_M) return null;
  return { ...plot, ring, front: f, back: b, depth };
}

/** The area of `ring` inside the triangles of a lot. */
function insideArea(ring: Point[], tris: [Point, Point, Point][]): number {
  let total = 0;
  for (const tri of tris) total += overlapArea(ring, tri);
  return total;
}

interface Edge {
  a: Point;
  b: Point;
  u: Point;
  n: Point;
  length: number;
  front: boolean;
  chamfer: boolean;
}

/** The plots of perimeter strips `depth` deep; null where a back line turns over. */
function perimeter(
  block: Block,
  depth: number,
  frontage: readonly [number, number],
  fronting: readonly StreetRole[],
  random: Random,
  joined?: Joined,
  capCorners = false,
): { plots: PlotDraft[]; yard: Point[] | null } | null {
  const lot = block.lot!;
  const n = lot.length;
  const edges: Edge[] = lot.map((a, i) => {
    const b = lot[(i + 1) % n]!;
    const u = unit(sub(b, a));
    return {
      a,
      b,
      u,
      n: left(u),
      length: dist(a, b),
      front: fronting.includes(block.edgeRoles[i]!) || block.chamfer[i] === true,
      chamfer: block.chamfer[i] === true,
    };
  });
  const e = (i: number) => edges[(i + n) % n]!;
  const offset = (i: number, d = depth) => (e(i).front && !e(i).chamfer ? d : 0);
  /** Where the back lines (at depth `d`) of the edges before and after vertex i meet. */
  const backAt = (i: number, before = i - 1, after = i, d = depth): Point => {
    const p = e(before),
      q = e(after);
    return (
      meet(add(p.a, p.n, offset(before, d)), p.u, add(q.a, q.n, offset(after, d)), q.u) ??
      add(lot[(i + n) % n]!, q.n, offset(after, d))
    );
  };
  const back = lot.map((_, i) => backAt(i));
  const soft = (i: number) =>
    e(i - 1).front &&
    e(i).front &&
    !e(i - 1).chamfer &&
    !e(i).chamfer &&
    dot(e(i - 1).u, e(i).u) >= CORNER_COS;

  // Corners: at a sharp convex vertex between two fronting sides, or at a chamfer between them.
  interface End {
    front: Point;
    back: Point;
  }
  const starts = new Map<number, End>(); // run starting with edge i
  const ends = new Map<number, End>(); // run ending with edge i
  const plots: PlotDraft[] = [];
  const foot = (p: Point, edge: Edge) => {
    const t = dot(sub(p, edge.a), edge.u);
    return t > 0.5 && t < edge.length - 0.5 ? add(edge.a, edge.u, t) : null;
  };
  for (let i = 0; i < n; i++) {
    const prev = e(i - 1),
      next = e(i);
    if (next.chamfer && prev.front && !prev.chamfer && e(i + 1).front && !e(i + 1).chamfer) {
      const after = e(i + 1);
      const inner = backAt(i, i - 1, i + 1);
      const a = foot(inner, prev),
        c = foot(inner, after);
      if (!a || !c) continue;
      plots.push({
        ring: cleanRing([a, next.a, next.b, c, inner]),
        kind: 'corner',
        frontage: dist(a, next.a) + next.length + dist(next.b, c),
        depth,
        front: [a, next.a, next.b, c],
        back: [inner],
        frontRole: busier(block.edgeRoles[(i - 1 + n) % n]!, block.edgeRoles[(i + 1) % n]!),
      });
      ends.set((i - 1 + n) % n, { front: a, back: inner });
      starts.set((i + 1) % n, { front: c, back: inner });
      continue;
    }
    if (next.chamfer || prev.chamfer) continue;
    if (!prev.front || !next.front || soft(i) || cross(prev.u, next.u) <= 0) continue;
    let inner = back[i]!;
    let a = foot(inner, prev),
      c = foot(inner, next);
    // TASK-564: at an acute corner the back lines meet far inside, and the corner plot would
    // be a long wedge narrowing to a point. Capped, its two fronts are at most `CAP` of the depth and
    // its back is where the cuts square to them meet (on the corner's bisector): a short kite,
    // the runs beside it deepening from there.
    // TASK-566: and its fronts take at most half of either side, so that the corners at the two
    // ends of a short side meet instead of overlapping along it.
    const reach = dot(sub(lot[i]!, inner), prev.u);
    const half = Math.min(prev.length, next.length) / 2 - 0.25;
    if (capCorners && (!a || !c || reach > CAP * depth || reach > half)) {
      const s = Math.min(CAP * depth, half);
      const x =
        s > 2 ? meet(add(lot[i]!, prev.u, -s), prev.n, add(lot[i]!, next.u, s), next.n) : null;
      if (!x) continue;
      a = add(lot[i]!, prev.u, -s);
      c = add(lot[i]!, next.u, s);
      inner = x;
      // The yard turns at the kite's back, not at the far meeting of the back lines, which would
      // reach into the plots beside it (TASK-565).
      back[i] = x;
    }
    if (!a || !c) continue;
    plots.push({
      ring: cleanRing([a, lot[i]!, c, inner]),
      kind: 'corner',
      frontage: dist(a, lot[i]!) + dist(lot[i]!, c),
      depth,
      front: [a, lot[i]!, c],
      back: [inner],
      frontRole: busier(block.edgeRoles[(i - 1 + n) % n]!, block.edgeRoles[i]!),
    });
    ends.set((i - 1 + n) % n, { front: a, back: inner });
    starts.set(i, { front: c, back: inner });
  }

  // Runs: fronting edges joined at gentle bends.
  const runStart = (i: number) => e(i).front && !e(i).chamfer && !soft(i);
  const firsts = edges.map((_, i) => i).filter(runStart);
  const closed = !firsts.length && edges.every((edge) => edge.front && !edge.chamfer);
  if (closed) firsts.push(0);
  for (const first of firsts) {
    const run: number[] = [first];
    for (let k = first + 1; k < first + n && soft(k) && !(closed && k % n === first); k++)
      run.push(k % n);
    const last = run.at(-1)!;
    const start = starts.get(first) ?? { front: lot[first]!, back: back[first]! };
    const end = ends.get(last) ?? {
      front: lot[(last + 1) % n]!,
      back: back[(last + 1) % n]!,
    };
    const front = [start.front, ...run.slice(1).map((i) => lot[i]!), end.front];
    const roles = [...run.map((i) => block.edgeRoles[i]!), block.edgeRoles[last]!];
    // A run whose back line folds so that plots fan into a point (a front of more than one plot
    // over a back of under a quarter of it) tries shallower ones, its ends kept; failing those,
    // the first that untangles.
    let chosen: Point[] | null = null,
      fallback: Point[] | null = null;
    for (const share of [1, 0.75, 0.5, 0.35]) {
      const d = depth * share;
      const backs = [start.back, ...run.slice(1).map((i) => backAt(i, i - 1, i, d)), end.back];
      if (untangle(front, backs, d, capCorners) < 0) continue;
      const fans = front.some((f, j) => {
        if (j + 1 >= front.length) return false;
        const l = dist(f, front[j + 1]!);
        return l > 1.5 * frontage[0] && dist(backs[j]!, backs[j + 1]!) < 0.25 * l;
      });
      if (!fans) {
        chosen = backs;
        break;
      }
      fallback ??= backs;
    }
    const backs = chosen ?? fallback;
    if (backs)
      plots.push(...cutRun(front, backs, roles, depth, frontage, random, joined, capCorners));
  }

  // The yard: the back points round the block, where every side fronts.
  let yard: Point[] | null = null;
  if (edges.every((edge) => edge.front)) {
    const ring: Point[] = [];
    for (let i = 0; i < n; i++) {
      if (e(i).chamfer) continue;
      ring.push(e(i - 1).chamfer ? backAt(i - 1, i - 2, i) : back[i]!);
    }
    const clean = cleanRing(ring);
    if (clean.length >= 3 && signedArea(clean) > 20 && isSimple(clean)) yard = clean;
  }
  return { plots, yard };
}

/**
 * A back line that turns over (the inside of a curve tighter than the depth, a short side) is
 * folded: the two ends of a reversed segment meet where the back lines of its neighbours do, so
 * the plots there narrow to a point at the back. The number of folds; -1 where the run cannot
 * be folded.
 */
/** `repair` (with `capCorners`, TASK-564): end folds move every neighbour behind at once, and a
 * reversed piece between neighbours in line closes at its middle; without it, as before. */
function untangle(front: Point[], backs: Point[], depth: number, repair = false): number {
  const lineOf = (j: number) => {
    const u = unit(sub(front[j + 1]!, front[j]!));
    return { at: add(front[j]!, left(u), depth), u };
  };
  let folds = 0;
  for (let guard = 0; guard < 4 * front.length; guard++, folds++) {
    let j = -1;
    for (let k = 0; k + 1 < front.length; k++)
      if (dot(sub(backs[k + 1]!, backs[k]!), sub(front[k + 1]!, front[k]!)) < -1e-6) {
        j = k;
        break;
      }
    if (j < 0) return folds;
    // At an end of the run the end's back point stays and its neighbours come to it: all of
    // those whose back lies behind it (TASK-564; one at a time, two ends can trade a reversal
    // back and forth until the guard gives up).
    const last = front.length - 1;
    if (j === 0) {
      let m = 1;
      while (
        repair &&
        m + 1 < last &&
        dot(sub(backs[m + 1]!, backs[0]!), sub(front[m + 1]!, front[m]!)) < 0
      )
        m++;
      for (let k = 1; k <= m; k++) backs[k] = backs[0]!;
      continue;
    }
    if (j + 2 >= front.length) {
      let m = j;
      while (
        repair &&
        m - 1 > 0 &&
        dot(sub(backs[last]!, backs[m - 1]!), sub(front[m]!, front[m - 1]!)) < 0
      )
        m--;
      for (let k = m; k < last; k++) backs[k] = backs[last]!;
      continue;
    }
    const a = lineOf(j - 1),
      b = lineOf(j + 1);
    // Neighbours in line (a sliver of a side between two straight pieces, TASK-564): the
    // reversed piece closes up at its middle.
    const x =
      meet(a.at, a.u, b.at, b.u) ??
      (repair && Math.abs(cross(a.u, b.u)) < 1e-6 ? lerp(backs[j]!, backs[j + 1]!, 0.5) : null);
    if (!x) return -1;
    backs[j] = x;
    backs[j + 1] = x;
  }
  return -1;
}

type Joined = Extract<Subdivision, { kind: 'perimeter' }>['joined'];

const scaleTo = (v: Point, l: number): Point => ({ x: v.x / l, y: v.y / l });

/** A run's strip cut across into plots of drawn frontage, point for point between its lines. */
function cutRun(
  front: Point[],
  backs: Point[],
  roles: StreetRole[],
  depth: number,
  [fmin, fmax]: readonly [number, number],
  random: Random,
  joined?: Joined,
  short = false,
): PlotDraft[] {
  const cum = [0];
  for (let j = 1; j < front.length; j++) cum.push(cum[j - 1]! + dist(front[j - 1]!, front[j]!));
  const total = cum.at(-1)!;
  // A run shorter than a plot is one plot (`short`, TASK-566: the narrow house between two
  // corners that closes the street wall), else none.
  if (total < (short ? MIN_PLOT_WIDTH_M : fmin)) return [];
  const cuts = [0];
  let at = 0;
  while (total - at > fmax) {
    let w = random.uniform(fmin, fmax);
    // Only a rule with joined plots draws for them, so that other rules' plots stay as they were.
    if (joined && random.next() < joined.share) w *= random.uniform(joined.wide[0], joined.wide[1]);
    if (total - at - w < fmin) {
      if ((total - at) / 2 < fmin) break;
      w = (total - at) / 2;
    }
    at += w;
    // A cut within a metre of a bend moves onto it.
    const near = cum.findIndex((c, j) => j > 0 && j < cum.length - 1 && Math.abs(c - at) < 1);
    if (near >= 0 && cum[near]! - cuts.at(-1)! >= fmin * 0.8 && total - cum[near]! >= fmin * 0.8)
      at = cum[near]!;
    cuts.push(at);
  }
  cuts.push(total);
  // A cut runs square to the front, from its point to the back line of the same segment, or to
  // that segment's nearer end where it would miss it (a plot at a bend or a slanted run end).
  const pointAt = (a: number) => {
    let j = 0;
    while (j + 2 < cum.length && cum[j + 1]! <= a) j++;
    const span = cum[j + 1]! - cum[j]!;
    const s = span > 0 ? Math.min(1, Math.max(0, (a - cum[j]!) / span)) : 0;
    const f = add(front[j]!, sub(front[j + 1]!, front[j]!), s);
    if (s === 0) return { f, b: backs[j]! };
    if (s === 1) return { f, b: backs[j + 1]! };
    const k = sub(backs[j + 1]!, backs[j]!);
    const kl = Math.sqrt(dot(k, k));
    if (kl < 1e-6) return { f, b: backs[j]! };
    const n = left(unit(sub(front[j + 1]!, front[j]!)));
    const x = meet(f, n, backs[j]!, scaleTo(k, kl));
    const t = x ? dot(sub(x, backs[j]!), k) / (kl * kl) : s;
    return { f, b: add(backs[j]!, k, Math.min(1, Math.max(0, t))) };
  };
  const out: PlotDraft[] = [];
  for (let k = 0; k + 1 < cuts.length; k++) {
    const a0 = cuts[k]!,
      a1 = cuts[k + 1]!;
    const p0 = pointAt(a0),
      p1 = pointAt(a1);
    const inner = cum
      .map((c, j) => ({ c, j }))
      .filter(({ c }) => c > a0 + 1e-6 && c < a1 - 1e-6)
      .map(({ j }) => j);
    const f = [p0.f, ...inner.map((j) => front[j]!), p1.f];
    const b = [p0.b, ...inner.map((j) => backs[j]!), p1.b];
    let j = 0;
    while (j + 2 < cum.length && cum[j + 1]! <= (a0 + a1) / 2) j++;
    out.push({
      ring: cleanRing([...f, ...[...b].reverse()]),
      kind: 'middle',
      frontage: a1 - a0,
      depth,
      front: f,
      back: b,
      frontRole: roles[j]!,
    });
  }
  return out;
}

/** Recursive cuts across each piece's long side, near its middle. */
function splitPlots(
  block: Block,
  rule: Extract<Subdivision, { kind: 'split' }>,
  random: Random,
): Parcels {
  const lot = block.lot!;
  const fronts = lot
    .map((a, i) => ({ a, b: lot[(i + 1) % lot.length]!, role: block.edgeRoles[i]! }))
    .filter((edge) => rule.fronting.includes(edge.role));
  const queue = [lot];
  const done: Point[][] = [];
  while (queue.length) {
    const piece = queue.pop()!;
    if (signedArea(piece) <= rule.area * 1.4) {
      done.push(piece);
      continue;
    }
    const box = orientedBox(piece);
    const at = add(box.centre, box.u, random.uniform(-0.1, 0.1) * box.length);
    const parts = splitRing(piece, at, box.v);
    const all = [...parts.left, ...parts.right];
    if (all.length < 2 || all.some((p) => minWidth(p) < rule.minWidth)) done.push(piece);
    else queue.push(...all);
  }
  // A piece fronts where one of its edges lies along a fronting edge of the lot line.
  const fronted = (ring: Point[]) =>
    ring.some((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      return (
        dist(a, b) > 2 &&
        fronts.some((edge) => {
          const u = unit(sub(edge.b, edge.a));
          const t = dot(sub(mid, edge.a), u);
          return Math.abs(cross(u, sub(mid, edge.a))) < 0.05 && t > 0 && t < dist(edge.a, edge.b);
        })
      );
    });
  const plots = done.filter(fronted).map((ring): PlotDraft => {
    const box = orientedBox(ring);
    return {
      ring,
      kind: 'split',
      frontage: box.width,
      depth: box.length,
    };
  });
  return { plots, yard: null, depth: 0 };
}

const RANK: StreetRole[] = [
  'footway',
  'alley',
  'lane',
  'cul-de-sac',
  'street',
  'local',
  'collector',
  'arterial',
];
const busier = (a: StreetRole, b: StreetRole) => (RANK.indexOf(a) >= RANK.indexOf(b) ? a : b);

/** The plot's front length: its street side, or both for a corner. */
export const frontLength = (plot: Plot) => (plot.front ? polylineLength(plot.front) : 0);
