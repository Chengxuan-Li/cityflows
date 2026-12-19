import {
  add,
  boxOf,
  cleanRing,
  clipConvex,
  contains,
  dist,
  dot,
  inside,
  isSimple,
  left,
  minWidth,
  orientedBox,
  overlapArea,
  pointSegment,
  ringSegment,
  scale,
  signedArea,
  splitRing,
  sub,
  triangulate,
  unit,
  type Box,
  type Point,
} from './geometry';
import { ROLES } from './network';
import type { Block, Layout, Plot, StreetRole } from './types';

/**
 * TASK-561: the ground the greenery stage plants: where a street's carriageway ends, the gardens
 * a house plot leaves in front of and behind its building, the open ground round apartment blocks,
 * and an index of what a tree must keep clear of.
 */

/** Lane widths as the importer draws them: 3.5 m on the classified roads, 3 m on the rest. */
const WIDE_LANES = new Set(['primary', 'secondary', 'tertiary']);
/** Centreline to kerb: half the carriageway. A two-way street of one lane (a living street, an
 * alley) is one carriageway that oncoming cars share, which the importer draws a lane's width
 * each way (`importers/osm/roads.ts`, TASK-233): its kerb is a lane's width out (TASK-565). */
export function kerbM(role: StreetRole): number {
  const r = ROLES[role];
  const lane = WIDE_LANES.has(r.highway) ? 3.5 : 3;
  return r.lanes === 1 ? lane : (r.lanes / 2) * lane;
}
/** The parking lane along a kerb (the importer's roadside strips are 2 m). */
export const PARKING_LANE_M = 2;
/** The renderer keeps every tree's crown this far from a junction's node
 * (`render/vegetation.ts`, `vegetationClearance`); the sight triangle needs about as much. */
export const JUNCTION_CLEAR_M = 15;
/** The renderer keeps every crown this far beyond the carriageway's width from an entrance the
 * importer makes where a drive or a garage meets a street (`render/vegetation.ts`,
 * `ENTRANCE_CLEAR_M`; src/citygen may not import the renderer, tests check the two agree). */
export const ENTRANCE_CLEAR_M = 4;
/** Overlaps up to this are rounding (the morphology tests' tolerance). */
export const TOLERANCE_M2 = 0.05;

/** A ring that may be written: simple, counter-clockwise, of some size and width. */
export function usable(ring: Point[] | null | undefined, minM2: number, minWidthM: number) {
  if (!ring || ring.length < 3) return null;
  const r = cleanRing(ring);
  if (r.length < 3 || signedArea(r) < minM2 || !isSimple(r)) return null;
  return minWidth(r) >= minWidthM ? r : null;
}

/** Boxes of rings, segments and points in 25 m cells, for the "what is near" queries. */
export class Index<T> {
  private cells = new Map<string, { item: T; box: Box }[]>();
  private cell: number;
  constructor(cell = 25) {
    this.cell = cell;
  }
  add(item: T, box: Box) {
    for (let y = Math.floor(box.minY / this.cell); y <= Math.floor(box.maxY / this.cell); y++)
      for (let x = Math.floor(box.minX / this.cell); x <= Math.floor(box.maxX / this.cell); x++) {
        const key = `${x},${y}`;
        if (!this.cells.has(key)) this.cells.set(key, []);
        this.cells.get(key)!.push({ item, box });
      }
  }
  near(p: Point, r: number): T[] {
    const out = new Set<T>();
    for (let y = Math.floor((p.y - r) / this.cell); y <= Math.floor((p.y + r) / this.cell); y++)
      for (let x = Math.floor((p.x - r) / this.cell); x <= Math.floor((p.x + r) / this.cell); x++)
        for (const { item, box } of this.cells.get(`${x},${y}`) ?? [])
          if (
            p.x >= box.minX - r &&
            p.x <= box.maxX + r &&
            p.y >= box.minY - r &&
            p.y <= box.maxY + r
          )
            out.add(item);
    return [...out];
  }
}

/** What a tree keeps clear of: buildings, parking and its drives, playgrounds and pools, other
 * trees by both crowns. `clear(p, r)` for a crown of radius `r` at `p`. */
const PIT_REACH_M = 2;

export class Clearance {
  private rings = new Index<{ ring: Point[]; margin: number }>();
  private segments = new Index<{ a: Point; b: Point; half: number }>();
  private trees = new Index<{ p: Point; r: number }>(16);
  private pits = new Index<{ ring: Point[]; margin: number }>();
  /** The trees accepted so far. */
  count = 0;
  ring(ring: Point[], margin = 0) {
    this.rings.add({ ring, margin }, boxOf(ring));
  }
  /** A ring the trunk keeps `margin` off, whatever its crown (a kerb band: a crown may reach over
   * the bays, the trunk stands in the sidewalk). */
  trunk(ring: Point[], margin: number) {
    this.pits.add({ ring, margin }, boxOf(ring));
  }
  segment(a: Point, b: Point, half: number) {
    const box = boxOf([a, b]);
    this.segments.add(
      { a, b, half },
      {
        minX: box.minX - half,
        minY: box.minY - half,
        maxX: box.maxX + half,
        maxY: box.maxY + half,
      },
    );
  }
  clear(p: Point, r: number): boolean {
    for (const { ring, margin } of this.rings.near(p, r + 2))
      if (inside(p, ring) || ringSegment(ring, p, p) < r + margin) return false;
    for (const s of this.segments.near(p, r))
      if (pointSegment(p, s.a, s.b) < s.half + r) return false;
    for (const t of this.trees.near(p, r + 8)) if (dist(p, t.p) < r + t.r) return false;
    for (const { ring, margin } of this.pits.near(p, PIT_REACH_M))
      if (inside(p, ring) || ringSegment(ring, p, p) < margin) return false;
    return true;
  }
  tree(p: Point, r: number) {
    this.trees.add({ p, r }, { minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });
    this.count++;
  }
}

/**
 * The plot's frame: its longest edge on the block's lot line (the street front) as `a`→`b`, `n`
 * its inward normal (the plot ring is counter-clockwise, so the left), and the plot's depth along
 * `n`. Null for a plot without a street front.
 */
export function frameOf(plot: Plot, block: Block) {
  const lot = block.lot;
  if (!lot) return null;
  const ring = plot.ring;
  let best: { a: Point; b: Point; l: number } | null = null;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    const l = dist(a, b);
    if (l < 2 || (best && l <= best.l)) continue;
    const m = scale(add(a, b), 0.5);
    if ([a, b, m].every((p) => ringSegment(lot, p, p) < 0.3)) best = { a, b, l };
  }
  if (!best) return null;
  const u = unit(sub(best.b, best.a)),
    n = left(u);
  const depths = ring.map((p) => dot(sub(p, best.a), n));
  const along = ring.map((p) => dot(sub(p, best.a), u));
  return {
    o: best.a,
    u,
    n,
    depth: Math.max(...depths),
    low: Math.min(...depths),
    span: [Math.min(...along), Math.max(...along)] as const,
  };
}
export type Frame = NonNullable<ReturnType<typeof frameOf>>;

/** The ring cut to the band d0 ≤ n·(p − o) ≤ d1 and s0 ≤ u·(p − o) ≤ s1 of the frame. */
export function band(ring: Point[], f: Frame, d0: number, d1: number, s0 = -1e4, s1 = 1e4) {
  const at = (s: number, d: number) => add(add(f.o, f.u, s), f.n, d);
  // (u, n) is counter-clockwise, so this rectangle is too.
  return clipConvex(ring, [at(s0, d0), at(s1, d0), at(s1, d1), at(s0, d1)]);
}

export interface GardenBand {
  ring: Point[];
  side: 'front' | 'rear' | 'between';
}

/**
 * A house plot's gardens: the plot between its street front and its building (the front garden),
 * behind its last building (the rear garden), and between two buildings one behind the other (a
 * house and its back garage). Each is the plot cut across by lines through the buildings' nearest
 * and farthest points, so no garden reaches into a building, whatever the buildings' angle. A
 * parking area or drive on the plot cuts the garden it crosses into the pieces either side of it.
 */
export function gardenBands(
  plot: Plot,
  block: Block,
  buildings: Point[][],
  paved: Point[][],
  minDepthM = 1.5,
): GardenBand[] {
  const f = frameOf(plot, block);
  if (!f || !buildings.length) return [];
  const spans = buildings
    .map((r) => {
      const d = r.map((p) => dot(sub(p, f.o), f.n));
      return [Math.min(...d), Math.max(...d)] as [number, number];
    })
    .sort((p, q) => p[0] - q[0]);
  const merged: [number, number][] = [];
  for (const s of spans)
    if (merged.length && s[0] <= merged.at(-1)![1])
      merged.at(-1)![1] = Math.max(merged.at(-1)![1], s[1]);
    else merged.push([...s]);
  const gaps: { d0: number; d1: number; side: GardenBand['side'] }[] = [];
  gaps.push({ d0: f.low - 1, d1: merged[0]![0], side: 'front' });
  for (let k = 1; k < merged.length; k++)
    gaps.push({ d0: merged[k - 1]![1], d1: merged[k]![0], side: 'between' });
  gaps.push({ d0: merged.at(-1)![1], d1: f.depth + 1, side: 'rear' });
  const out: GardenBand[] = [];
  for (const g of gaps) {
    if (Math.min(g.d1, f.depth) - Math.max(g.d0, 0) < minDepthM) continue;
    let pieces = [band(plot.ring, f, g.d0, g.d1)];
    for (const p of paved) {
      const next: Point[][] = [];
      for (const piece of pieces) {
        if (piece.length < 3 || overlapArea(piece, p) <= TOLERANCE_M2) {
          next.push(piece);
          continue;
        }
        const s = p.map((q) => dot(sub(q, f.o), f.u));
        next.push(
          band(piece, f, -1e4, 1e4, -1e4, Math.min(...s)),
          band(piece, f, -1e4, 1e4, Math.max(...s), 1e4),
        );
      }
      pieces = next;
    }
    for (const piece of pieces) {
      const ring = usable(piece, 6, 1.5);
      if (!ring) continue;
      if (buildings.some((b) => overlapArea(ring, b) > TOLERANCE_M2)) continue;
      if (paved.some((b) => overlapArea(ring, b) > TOLERANCE_M2)) continue;
      out.push({ ring, side: g.side });
    }
  }
  return out;
}

/**
 * The pieces of `piece` outside the convex ring `c`: the piece cut by the line of each edge in
 * turn, the part beyond it kept, the part inside going on to the next edge. Line cuts only (no
 * polygon clipping library: TASK-461's rule), and no piece keeps a hole.
 */
function minusConvex(piece: Point[], c: readonly Point[]): Point[][] {
  const ccw = signedArea([...c]) < 0 ? [...c].reverse() : [...c];
  const out: Point[][] = [];
  let within: Point[][] = [piece];
  for (let i = 0; i < ccw.length && within.length; i++) {
    const a = ccw[i]!,
      e = sub(ccw[(i + 1) % ccw.length]!, a);
    if (dot(e, e) < 1e-12) continue;
    const next: Point[][] = [];
    for (const q of within) {
      const { left: l, right: r } = splitRing(q, a, unit(e));
      next.push(...l);
      out.push(...r);
    }
    within = next;
  }
  return out;
}

/** The ring's oriented box grown by `apron` on every side. */
function grownBox(ring: readonly Point[], apron: number): Point[] {
  const b = orientedBox(ring);
  const hu = b.length / 2 + apron,
    hv = b.width / 2 + apron;
  return [
    add(add(b.centre, b.u, -hu), b.v, -hv),
    add(add(b.centre, b.u, hu), b.v, -hv),
    add(add(b.centre, b.u, hu), b.v, hv),
    add(add(b.centre, b.u, -hu), b.v, hv),
  ];
}

/** `pieces` less each convex ring of `cuts` that reaches into them. */
function minusAll(pieces: Point[][], cuts: Point[][]): Point[][] {
  for (const c of cuts)
    pieces = pieces.flatMap((q) => (overlapArea(q, c) > TOLERANCE_M2 ? minusConvex(q, c) : [q]));
  return pieces;
}

/**
 * The open ground of a ring once `holes` (buildings, car parks) are taken out, each as its
 * oriented box grown by its `apron` (an L-shaped building takes its box: the ground in its angle
 * stays out). Every piece is a simple ring without a hole (a closed way can carry none).
 */
export function openGround(ring: Point[], holes: { ring: Point[]; apron: number }[]): Point[][] {
  const pieces = minusAll(
    [ring],
    holes.map((h) => grownBox(h.ring, h.apron)),
  );
  return pieces.flatMap((p) => {
    const r = usable(p, 25, 3);
    return r ? [r] : [];
  });
}

/** The ring less the `cut` rings that overlap it (a yard less the slivers of plots that reach
 * into it), cut by each of their triangles: the clean pieces. */
export function less(ring: Point[], cut: Point[][]): Point[][] {
  const hits = cut.filter((c) => overlapArea(ring, c) > TOLERANCE_M2);
  if (!hits.length) return [ring];
  return minusAll(
    [ring],
    hits.flatMap((h) => triangulate(h)),
  ).flatMap((p) => {
    const r = usable(p, 25, 3);
    return r ? [r] : [];
  });
}

/** The buildings, parking areas and drives of a plot, as the garden and tree rules need them. */
export function plotContents(layout: Layout) {
  const buildings = new Map<number, Point[][]>();
  for (const b of layout.buildings) {
    if (!buildings.has(b.plot)) buildings.set(b.plot, []);
    buildings.get(b.plot)!.push(b.ring);
  }
  const paved = new Map<number, Point[][]>();
  for (const p of layout.parking ?? []) {
    if (!paved.has(p.plot)) paved.set(p.plot, []);
    paved.get(p.plot)!.push(p.ring);
  }
  return { buildings, paved };
}

/** Drives as segments with their half width: a parking area's access, mouth to entry to end. */
export function drives(layout: Layout): { a: Point; b: Point; half: number }[] {
  return (layout.parking ?? []).flatMap((p) => {
    const out: { a: Point; b: Point; half: number }[] = [];
    if (p.access)
      out.push(
        { a: p.access.mouth, b: p.access.entry, half: 3 },
        { a: p.access.entry, b: p.access.end, half: 3 },
      );
    // TASK-560's drive, two-way (6 m), from its mouth on the street.
    if (p.drive) {
      const line = [layout.network.points[p.drive.mouth]!, ...p.drive.line.slice(1)];
      for (let k = 1; k < line.length; k++) out.push({ a: line[k - 1]!, b: line[k]!, half: 3 });
    }
    return out;
  });
}

/** A rectangle `w` × `h` inside `ring`, along its oriented box, clear of `keep` by `gapM`: tried
 * at the box's corners, then its middle. Null where none fits. */
export function fitRect(
  ring: Point[],
  w: number,
  h: number,
  keep: (r: Point[]) => boolean,
): Point[] | null {
  const box = orientedBox(ring);
  if (box.length < w + 2 || box.width < h + 2) return null;
  const spots: [number, number][] = [];
  for (const fu of [-1, 1, 0]) for (const fv of [-1, 1, 0]) spots.push([fu, fv]);
  for (const inset of [3, 6, 10])
    for (const [fu, fv] of spots) {
      const cu = fu * (box.length / 2 - w / 2 - inset),
        cv = fv * (box.width / 2 - h / 2 - inset);
      if ((fu && box.length / 2 - w / 2 - inset < 0) || (fv && box.width / 2 - h / 2 - inset < 0))
        continue;
      const c = add(add(box.centre, box.u, cu), box.v, cv);
      const at = (su: number, sv: number) => add(add(c, box.u, (su * w) / 2), box.v, (sv * h) / 2);
      const r = [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)];
      const ccw = signedArea(r) > 0 ? r : r.reverse();
      if (contains(ring, ccw) && ccw.every((p) => ringSegment(ring, p, p) > 1) && keep(ccw))
        return ccw;
    }
  return null;
}
