import { add, dist, dot, scale, sub, type Point } from './geometry';
import { at, boxRing, driveFrom, quiet, type Box, type Drive, type Frame } from './parking-site';
import type { Layout, Plot } from './types';

/**
 * TASK-560: a surface lot's layout, in standard dimensions: bays 2.5 × 5 m at right angles to
 * two-way aisles 6 m wide, rows back to back (EAA/ULI 90-degree module). The importer lays its
 * own bays along the aisles (`network/stalls.ts`): 0.2 m off the aisle's edge, so a bay row
 * reaches 5.2 m out, two rows back to back 10.4 m (here 10.6, a hair apart); none within 6 m of
 * an aisle's dead end or of the lot's mouth, up to the corners of its inner junctions (a node more
 * than 3 m inside the lot, `LOT_EDGE_M`). The lot is drawn to that rule:
 *
 *  - one aisle: a single module 17 m deep, the drive into its end (along it) or its side;
 *  - two or more: rows 16.6 m apart, joined at both ends by cross aisles 3.5 m in from the lot's
 *    ends (inner junctions), the drive into a cross aisle or the outer row's side.
 *
 * The drive meets the street square, at least a junction's clearance from its corners
 * (`parking-site.ts`), from the quietest street that reaches the lot.
 */

export const BAY_W = 2.5;
export const BAY_L = 5;
export const AISLE_W = 6;
/** The importer's gap between an aisle's edge and its bays. */
const BAY_GAP = 0.2;
/** Lot edge to the outer bays' backs. */
const EDGE = 0.3;
/** Lot edge to an aisle's centre, its bays between. */
const FIRST = EDGE + BAY_L + BAY_GAP + AISLE_W / 2; // 8.5
/** Between the centres of two aisles, their bays back to back. */
const PITCH = AISLE_W + 2 * (BAY_L + BAY_GAP) + 0.2; // 16.6
/** A cross aisle's centre from the lot's end: an inner junction (over 3 m in). */
const CROSS = 3.5;
/** The importer's clearance of bays from a dead end or the lot's mouth. */
const DEAD_END = 6;
/** A side drive's junction stays this far from an aisle's ends. */
const SIDE_ENTRY_CLEAR = 9;

/** A lot of a single row, along one side of its aisle, its other edge 0.3 m past the aisle. */
export const SINGLE = FIRST + AISLE_W / 2 + EDGE; // 11.8
/** Lot depth across k aisles. */
export const lotDepth = (k: number) => 2 * FIRST + (k - 1) * PITCH;
/** Aisles that fit across `w`. */
export const aislesIn = (w: number) =>
  w < lotDepth(1) ? 0 : Math.floor((w - lotDepth(1)) / PITCH) + 1;

/** Bays a lot of `l` along its rows and `w` across holds, roughly (both orientations). */
export function bayEstimate(l: number, w: number): number {
  const one = (along: number, across: number) => {
    const k = aislesIn(across);
    // A single row along one aisle (`SINGLE`): half the bays.
    if (!k)
      return across >= SINGLE && along >= 2 * DEAD_END + 4 * BAY_W
        ? Math.floor((along - 2 * DEAD_END) / BAY_W)
        : 0;
    const run = k === 1 ? along - 2 * DEAD_END : along - 2 * (CROSS + AISLE_W / 2) - 1;
    return run < 4 * BAY_W ? 0 : 2 * k * Math.floor(run / BAY_W);
  };
  return Math.max(one(l, w), one(w, l));
}

export interface LotPlan {
  ring: Point[];
  aisles: Point[][];
  drive: Drive;
  /** The drive's line, mouth first, to its junction with the aisles. */
  line: Point[];
  bays: Point[][];
  trees: Point[];
  rules: string[];
}

interface Row {
  /** Along-row extent of the aisle's line, and its across position. */
  x0: number;
  x1: number;
  y: number;
  /** Ends at a dead end (6 m clear), not at a cross aisle. */
  dead0: boolean;
  dead1: boolean;
}

/**
 * A lot in `box` (in the plot's frame `f`), its rows along u (`alongU`) or along n; null when no
 * drive reaches it. `treeEvery`: a tree island every so many bays of the outer rows.
 */
export function planLot(
  layout: Layout,
  plot: Plot,
  f: Frame,
  box: Box,
  alongU: boolean,
  junctions: Map<number, Point[]>,
  bounds: number,
  treeEvery: number,
): LotPlan | null {
  // The lot's own axes: x along its rows, y across; ex, ey in the plan.
  const ex = alongU ? f.u : f.n,
    ey = alongU ? f.n : f.u;
  const L = alongU ? box.a1 - box.a0 : box.b1 - box.b0;
  const W = alongU ? box.b1 - box.b0 : box.a1 - box.a0;
  const single = !aislesIn(W) && W >= SINGLE;
  const k = single ? 1 : aislesIn(W);
  if (!k || L < 2 * DEAD_END + 4 * BAY_W) return null;
  const depth = single ? SINGLE : lotDepth(k);
  // Rows along u keep the lot against the front (b0); rows along n centre it across.
  const origin = alongU ? at(f, box.a0, box.b0) : at(f, (box.a0 + box.a1) / 2 - depth / 2, box.b0);
  // ey must turn left of ex for a counter-clockwise ring; across u, n's left is -u.
  const flip = !alongU;
  const P = (x: number, y: number) => add(add(origin, ex, x), ey, flip ? depth - y : y);
  const ys = Array.from({ length: k }, (_, i) => FIRST + i * PITCH);
  const rows: Row[] =
    k === 1
      ? [{ x0: 1, x1: L - 1, y: ys[0]!, dead0: true, dead1: true }]
      : ys.map((y) => ({ x0: CROSS, x1: L - CROSS, y, dead0: false, dead1: false }));

  // Entry candidates: (gate on the lot edge, outward direction, junction point inside, kind).
  type Entry = {
    gate: Point;
    out: Point;
    join: Point;
    x: number;
    y: number;
    end: boolean;
    /** The side of the row the drive crosses (-1 below it, 1 above). */
    side: number;
  };
  const entries: Entry[] = [];
  const outY0 = scale(ey, flip ? 1 : -1),
    outYW = scale(outY0, -1);
  const span = (from: number, to: number, stepM = 2) => {
    const mid = (from + to) / 2;
    const out: number[] = [];
    for (let d = 0; mid - d >= from || mid + d <= to; d += stepM) {
      if (mid + d <= to) out.push(mid + d);
      if (d && mid - d >= from) out.push(mid - d);
    }
    return out;
  };
  // The sides along the rows: into the outer rows at a T.
  const first = rows[0]!,
    last = rows.at(-1)!;
  for (const x of span(first.x0 + SIDE_ENTRY_CLEAR, first.x1 - SIDE_ENTRY_CLEAR)) {
    entries.push({
      gate: P(x, 0),
      out: outY0,
      join: P(x, first.y),
      x,
      y: first.y,
      end: false,
      side: -1,
    });
    entries.push({
      gate: P(x, depth),
      out: outYW,
      join: P(x, last.y),
      x,
      y: last.y,
      end: false,
      side: 1,
    });
  }
  // The ends: along the single aisle, or into a cross aisle (in line with a row, or between two).
  const ends = k === 1 ? [ys[0]!] : [...ys, ...ys.slice(1).map((y, i) => (y + ys[i]!) / 2)];
  for (const y of ends) {
    const x0 = k === 1 ? 1 : CROSS,
      x1 = k === 1 ? L - 1 : L - CROSS;
    entries.push({
      gate: P(0, y),
      out: scale(ex, -1),
      join: P(x0, y),
      x: x0,
      y,
      end: true,
      side: 0,
    });
    entries.push({ gate: P(L, y), out: ex, join: P(x1, y), x: x1, y, end: true, side: 0 });
  }
  let best: { e: Entry; d: Drive; score: number } | null = null;
  for (const e of entries) {
    const d = driveFrom(layout, plot, e.gate, e.out, junctions, bounds);
    if (!d) continue;
    const score = quiet(d.role) * 100 + d.length + dist(e.gate, P(L / 2, depth / 2)) * 0.05;
    if (!best || score < best.score - 1e-9) best = { e, d, score };
  }
  if (!best) return null;
  const { e, d } = best;

  // The aisles: the rows (with the drive's junction on its row), and the cross aisles.
  const aisles: Point[][] = [];
  for (const r of rows) {
    const xs = [r.x0, r.x1];
    if (Math.abs(e.y - r.y) < 1e-6 && e.x > r.x0 + 1e-6 && e.x < r.x1 - 1e-6) xs.push(e.x);
    // A single aisle entered at its end starts at the drive's junction, a metre into the lot.
    aisles.push([...new Set(xs)].sort((a, b) => a - b).map((x) => P(x, r.y)));
  }
  if (k > 1)
    for (const x of [CROSS, L - CROSS]) {
      const yy = [...ys];
      if (Math.abs(e.x - x) < 1e-6 && !ys.some((y) => Math.abs(y - e.y) < 1e-6)) yy.push(e.y);
      aisles.push(yy.sort((a, b) => a - b).map((y) => P(x, y)));
    }

  // The bays, as the importer would lay them: both sides of each row, clear of the cross
  // aisles, the dead ends, the lot's mouth and the drive.
  const bays: Point[][] = [];
  const trees: Point[] = [];
  const notches: { x0: number; x1: number; y0: number; y1: number }[] = [];
  const driveX = e.end ? null : e.x;
  for (const [ri, r] of rows.entries()) {
    const from = r.dead0 ? r.x0 + DEAD_END : r.x0 + AISLE_W / 2 + 0.5;
    const to = r.dead1 ? r.x1 - DEAD_END : r.x1 - AISLE_W / 2 - 0.5;
    for (const side of single ? [-1] : [-1, 1]) {
      const outer = (ri === 0 && side < 0) || (ri === rows.length - 1 && side > 0);
      const near = r.y + side * (AISLE_W / 2 + BAY_GAP),
        far = r.y + side * (AISLE_W / 2 + BAY_GAP + BAY_L);
      let n = 0;
      for (let x = from; x + BAY_W <= to + 1e-9; x += BAY_W) {
        // The drive's surface and the 6 m about the mouth's end of a single aisle.
        if (
          driveX !== null &&
          side === e.side &&
          Math.abs(e.y - r.y) < 1e-6 &&
          x < driveX + AISLE_W / 2 + 0.5 &&
          x + BAY_W > driveX - AISLE_W / 2 - 0.5
        )
          continue;
        if (e.end && k === 1 && dist(P(x + BAY_W / 2, r.y), e.join) < DEAD_END + BAY_W / 2)
          continue;
        n++;
        if (outer && treeEvery > 0 && n % (treeEvery + 1) === 0) {
          notches.push({ x0: x, x1: x + BAY_W, y0: Math.min(near, far), y1: Math.max(near, far) });
          trees.push(P(x + BAY_W / 2, (near + far) / 2 + side * 0.15));
          continue;
        }
        bays.push([P(x, near), P(x + BAY_W, near), P(x + BAY_W, far), P(x, far)]);
      }
    }
  }
  for (const b of bays) if (sideOf(b) < 0) b.reverse();

  // The ring, with a notch for each tree island on the outer rows.
  const ring = lotRing(P, L, depth, notches);
  const line = [d.mouth, e.join];
  return {
    ring,
    aisles,
    drive: d,
    line,
    bays,
    trees,
    rules: [
      `${Math.round(L)} × ${Math.round(depth)} m, ${k} aisle${k > 1 ? 's' : ''} 6 m wide${k > 1 ? ', cross aisles at both ends' : single ? ', bays along one side' : ''}`,
      `Bays 2.5 × 5 m at right angles, ${bays.length} laid out`,
      `Drive from ${d.role === 'cul-de-sac' ? 'a cul-de-sac' : `the ${d.role}`}, square to it, clear of its junctions`,
      ...(trees.length ? [`${trees.length} tree islands, one every ${treeEvery} bays`] : []),
    ],
  };
}

const sideOf = (r: Point[]) => {
  let s = 0;
  for (let i = 0; i < r.length; i++) {
    const a = r[i]!,
      b = r[(i + 1) % r.length]!;
    s += a.x * b.y - b.x * a.y;
  }
  return s;
};

/** The lot's outline: its rectangle, cut in from the long sides at each tree island. */
function lotRing(
  P: (x: number, y: number) => Point,
  L: number,
  depth: number,
  notches: { x0: number; x1: number; y0: number; y1: number }[],
): Point[] {
  const low = notches.filter((n) => n.y0 < depth / 2).sort((a, b) => a.x0 - b.x0);
  const high = notches.filter((n) => n.y0 >= depth / 2).sort((a, b) => b.x0 - a.x0);
  const pts: Point[] = [P(0, 0)];
  for (const n of low) pts.push(P(n.x0, 0), P(n.x0, n.y1), P(n.x1, n.y1), P(n.x1, 0));
  pts.push(P(L, 0), P(L, depth));
  for (const n of high) pts.push(P(n.x1, depth), P(n.x1, n.y0), P(n.x0, n.y0), P(n.x0, depth));
  pts.push(P(0, depth));
  return sideOf(pts) < 0 ? pts.reverse() : pts;
}

/** The ring of a box in the frame (for callers that only need the outline). */
export const ringOf = (f: Frame, box: Box) => boxRing(f, box);
export const along = (a: Point, b: Point, p: Point) => dot(sub(p, a), sub(b, a)) / dist(a, b);
