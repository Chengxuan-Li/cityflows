import {
  areaD,
  booleanOpD,
  ClipType,
  EndType,
  FillRule,
  inflatePathsD,
  JoinType,
  unionD,
} from 'clipper2-ts';
import Flatbush from 'flatbush';
import { pointInPolygon, segmentDistance } from '../geo/polyline';
import { createRandom, type Random } from '../geo/random';
import type { Vec2 } from '../geo/vec2';
import type { ContextFeature } from '../schema';
import { coverAxis, ringSeed } from './land-cover';
import type { CityGeometry } from './types';

// Allotment gardens (docs/findings/2026-12-12-land-cover, owner 2026-12-20): OSM maps a site's
// outline and seldom its plots, so the renderer lays them out by one rule. Blocks run along the
// site's long axis, each two rows of plots back to back with a grass path between blocks and a
// cross path every few plots. A plot has a hedge along its path with a gate, a shed, vegetable beds
// and fruit trees and bushes. Mapped buildings, paths and roads in a site keep their place: a plot
// they cross is left out, and a small mapped building stands in for its plot's shed. Everything is
// drawn from the site's outline and a seed of it, so the 2D map, the 3D ground and the vegetation
// agree.

type Area = Extract<ContextFeature, { kind: 'area' }>;

/** A door or a window in a shed's wall: on its front (toward its path), back or a side; `alongM`
 * from the wall's middle (to the right, seen from outside), its sill above the floor. */
export interface ShedOpening {
  kind: 'door' | 'window';
  side: 'front' | 'back' | 'left' | 'right';
  alongM: number;
  widthM: number;
  heightM: number;
  sillM: number;
}
export interface AllotmentShed {
  /** A tool shed, a garden house (a Laube, a den: larger, windows, often a terrace under its
   * roof) or a greenhouse. */
  kind: 'shed' | 'den' | 'greenhouse';
  /** The footprint's centre, its turn (radians, the site's axis) and size, m. */
  pos: Vec2;
  angle: number;
  widthM: number;
  depthM: number;
  /** Eaves above the ground (a lean-to's low, back eaves), m. */
  wallM: number;
  /** A gable roof, its ridge `roofM` above the eaves; a lean-to (`mono`) rising toward the front
   * at `pitch` radians; a felt roof all but flat. */
  roofKind: 'gable' | 'mono' | 'flat';
  roofM: number;
  pitch: number;
  walls: number;
  roof: number;
  /** Window frames and corner boards, and the door. */
  trim: number;
  door: number;
  openings: ShedOpening[];
  /** A covered porch or terrace in front of it, m deep (0 none), toward `facing`, the plot's
   * path. */
  porchM: number;
  facing: Vec2;
}
/** A fence: the site's (`perimeter`, a tall mesh fence), a low wire one between neighbours along a
 * path, a wooden one between plots back to back, a low picket one along a plot's path. */
export interface AllotmentFence {
  from: Vec2;
  to: Vec2;
  kind: 'perimeter' | 'wire' | 'wood' | 'picket';
  heightM: number;
}
export interface AllotmentHedge {
  from: Vec2;
  to: Vec2;
  heightM: number;
  widthM: number;
}
/** What a bed grows: vegetables in heads, potatoes, beans and peas up canes, or flowers to cut. */
export type BedCrop = 'vegetables' | 'potatoes' | 'beans' | 'flowers';
/** A thing in a plot: a compost bin, a water butt, a bench, a table, a trampoline, a polytunnel
 * or a cold frame; its middle, turn (radians), size and colour. */
export interface AllotmentProp {
  kind: 'compost' | 'butt' | 'bench' | 'table' | 'trampoline' | 'tunnel' | 'coldframe';
  pos: Vec2;
  angle: number;
  widthM: number;
  depthM: number;
  colour: number;
}
export interface AllotmentPlot {
  /** The plot's lawn, closed, inside its cell by a hedge's width. */
  ring: Vec2[];
  /** Vegetable beds, closed rings inside the lawn. */
  beds: Vec2[][];
  /** What each of `beds` grows. */
  crops: BedCrop[];
  /** The beds in wooden frames, raised beds (some of `beds`). */
  raised: Vec2[][];
  /** A paved terrace in front of a garden house, closed. */
  terraces: Vec2[][];
  props: AllotmentProp[];
  sheds: AllotmentShed[];
  /** The hedge along the path, in pieces either side of the gate. */
  hedges: AllotmentHedge[];
  /** A low picket fence along the path where there is no hedge, either side of the gate. */
  fences: AllotmentFence[];
  /** Where fruit trees and berry bushes stand. */
  trees: Vec2[];
  bushes: Vec2[];
  /** Flowering shrubs in the plot's front and by its shed. */
  shrubs: Vec2[];
}
export interface AllotmentLayout {
  axis: number;
  plots: AllotmentPlot[];
  /** The site's fence along its boundary, open where a path or road comes in, and the fences
   * between plots. */
  fences: AllotmentFence[];
  /** The shrubby hedge inside the site's fence, and the shrubs and trees in it. */
  hedges: AllotmentHedge[];
  shrubs: Vec2[];
  trees: Vec2[];
  /** The worn dirt paths between and round the plots, each its rings (outer first, closed). */
  paths: Vec2[][][];
}

/** The rule's sizes, m: a plot's frontage and depth (German allotments are some 300 m², 400 at
 * most), the paths between blocks and across them, and a cross path after this many plots. */
export const allotmentSize = {
  frontM: [11, 15] as const,
  depthM: [21, 26] as const,
  /** A row across a strip between paths is fitted to it: between these depths, else none. */
  minDepthM: 12,
  maxDepthM: 32,
  /** A plot the site's edge cuts is kept if this much of it is left, m². */
  minPlotM2: 110,
  pathM: 3,
  crossPathM: 2.5,
  plotsBetweenCrossPaths: 7,
  /** The gap between neighbouring plots' lawns, where their hedges and fences stand. */
  gapM: 0.8,
  /** A shed's floor at most, and a garden house's with its terrace (the Bundeskleingartengesetz's
   * 24 m²). */
  shedM2: 15,
  denM2: 24,
  /** The band inside a site's boundary its fence and hedge stand in. */
  perimeterM: 1.9,
};

/** Stained boards (brown, sage, a Swedish red, pine, blue-grey, weathered grey) and white. */
const shedWalls = [
  0x8b6a4a, 0x7a5e44, 0x6b4f3a, 0x7d9277, 0x5f7656, 0x8e3b2e, 0xc9a15a, 0x6f7f8c, 0x9a9389,
  0xe6e1d6, 0xb9b2a3,
];
const wallWeights = [4, 3, 3, 2, 1.5, 1.5, 1.2, 1, 2, 1.5, 1];
const doorColours = [0x2f5d3a, 0x8c2f2a, 0x2d4f7a, 0xd9d4c5, 0x3a3a36];
const shedRoofs = [0x55595e, 0x3f4246, 0x6b6f73, 0x8a4a3a, 0x5b6f4e, 0xa9aba8, 0x2f6fb0];
/** How often each roof colour comes: felt greys most, a red tile, green, pale, a blue tarp. */
const roofWeights = [5, 4, 3, 2, 1.2, 1, 0.5];

const weighted = (rng: Random, weights: number[]) => {
  let u = rng.next() * weights.reduce((sum, w) => sum + w, 0);
  for (let i = 0; i < weights.length; i++) if ((u -= weights[i]!) < 0) return i;
  return weights.length - 1;
};

/** What a plot must keep clear of in a site: mapped buildings (a small one inside a plot is its
 * shed), paths and roads. */
export interface AllotmentObstacles {
  /** Building footprints, outer rings. */
  buildings: Vec2[][];
  /** Lines and their half widths: walk links, roads, waterways. */
  lines: { line: Vec2[]; halfM: number }[];
  /** Areas no plot overlaps: mapped paths, water. */
  areas?: Vec2[][];
}

/** The plots of a site with `rings` (outer and holes). The site is cut along its mapped paths,
 * roads and water first, and each piece laid out along its own long axis, so the blocks follow
 * the paths. */
export function allotmentLayout(
  rings: Vec2[][],
  obstacles: AllotmentObstacles = { buildings: [], lines: [] },
): AllotmentLayout {
  const outer = rings[0]!;
  const blocked = obstacleTest(obstacles);
  const seed = Math.floor(ringSeed(outer) * 4294967296);
  const plots: AllotmentPlot[] = [];
  const fences: AllotmentFence[] = [];
  const worn: Vec2[][][] = [];
  const paths = guides(rings, obstacles);
  const wound = windRings(rings);
  // The site less the band its fence and hedge stand in.
  const band = inflatePathsD(
    wound,
    -allotmentSize.perimeterM,
    JoinType.Miter,
    EndType.Polygon,
    2,
    2,
  );
  for (const [k, piece] of sitePieces(rings, obstacles).entries()) {
    const laid = layoutPiece(piece, band, blocked, createRandom(seed).derive(k), paths);
    plots.push(...laid.plots);
    fences.push(...laid.fences);
    worn.push(...laid.paths);
  }
  const edge = perimeter(wound, obstacles, createRandom(seed).derive('perimeter'));
  return {
    axis: coverAxis(outer),
    plots,
    fences: [...edge.fences, ...fences],
    ...edge.green,
    paths: worn,
  };
}

/** Rings wound as Clipper wants, open: the outer anticlockwise, holes clockwise. */
const windRings = (rings: Vec2[][]) =>
  rings.map((r, k) => {
    const ring = open(r);
    return ringArea(ring) > 0 === (k === 0) ? ring : ring.reverse();
  });

/** Whether `p` is inside Clipper's `rings` (open, outers anticlockwise, holes clockwise). */
const insideRings = (p: Vec2, rings: readonly Vec2[][]) => {
  let winding = 0;
  for (const ring of rings)
    if (pointInPolygon(p, close(ring))) winding += Math.sign(ringArea(ring));
  return winding > 0;
};

/** The runs of the segment `a`-`b` where `ok` holds, sampled every half metre, those a metre long
 * or more. */
function runs(a: Vec2, b: Vec2, ok: (p: Vec2) => boolean): [Vec2, Vec2][] {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const n = Math.max(1, Math.ceil(length / 0.5));
  const at = (i: number) => ({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n });
  const found: [Vec2, Vec2][] = [];
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const good = ok(at(i));
    if (good && start < 0) start = i;
    if ((!good || i === n) && start >= 0) {
      const end = good ? i : i - 1;
      if (((end - start) / n) * length >= 1) found.push([at(start), at(end)]);
      start = -1;
    }
  }
  return found;
}

/** A site's fence along its boundary and the shrubby hedge inside it, open where a mapped path,
 * road or stream comes in and clear of mapped paths, water and buildings; shrubs and now and then
 * a tree in the hedge. */
function perimeter(wound: Vec2[][], obstacles: AllotmentObstacles, rng: Random) {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const p of wound[0]!) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  const near = (points: readonly Vec2[], pad: number) =>
    points.some((p) => p.x >= x0 - pad && p.x <= x1 + pad && p.y >= y0 - pad && p.y <= y1 + pad);
  const lines = obstacles.lines.filter(({ line, halfM }) => near(line, halfM + 5));
  const areas = (obstacles.areas ?? []).filter((ring) => near(ring, 2));
  const buildings = obstacles.buildings.filter((ring) => near(ring, 2));
  // The entrances: where a line crosses the boundary, open by its half width and a bit.
  const gates: { at: Vec2; radius: number }[] = [];
  for (const { line, halfM } of lines)
    for (const ring of wound)
      for (let k = 1; k < line.length; k++)
        for (let e = 0; e < ring.length; e++) {
          const a = ring[e]!,
            b = ring[(e + 1) % ring.length]!;
          const p = line[k - 1]!,
            q = line[k]!;
          if (!crosses(p, q, a, b)) continue;
          const t = cross(a, b, p) / (cross(a, b, p) - cross(a, b, q));
          gates.push({
            at: { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t },
            radius: halfM + 1.2,
          });
        }
  const ok = (pad: number) => (p: Vec2) =>
    !gates.some((g) => Math.hypot(p.x - g.at.x, p.y - g.at.y) < g.radius) &&
    !lines.some(({ line, halfM }) => {
      for (let k = 1; k < line.length; k++)
        if (segmentDistance(p, line[k - 1]!, line[k]!) < halfM + pad) return true;
      return false;
    }) &&
    !areas.some((ring) => pointInPolygon(p, ring)) &&
    !buildings.some((ring) => pointInPolygon(p, ring));
  const along = (inset: number, pad: number) => {
    const found: [Vec2, Vec2][] = [];
    const test = ok(pad);
    for (const ring of inflatePathsD(
      wound,
      -inset,
      JoinType.Miter,
      EndType.Polygon,
      2,
      2,
    ) as Vec2[][])
      for (let e = 0; e < ring.length; e++)
        found.push(...runs(ring[e]!, ring[(e + 1) % ring.length]!, test));
    return found;
  };
  const height = rng.uniform(1.5, 1.9);
  const fences: AllotmentFence[] = along(0.2, 0).map(([from, to]) => ({
    from,
    to,
    kind: 'perimeter',
    heightM: height,
  }));
  // The hedge in pieces of three to five metres, each its own height and width, so it reads as
  // shrubs grown together; a shrub or a tree in it every so often.
  const hedges: AllotmentHedge[] = [];
  const shrubs: Vec2[] = [];
  const trees: Vec2[] = [];
  for (const [a, b] of along(1, 0.4)) {
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    let t = 0;
    while (t < length - 0.5) {
      const step = Math.min(length - t, rng.uniform(2.5, 5));
      const from = { x: a.x + ((b.x - a.x) * t) / length, y: a.y + ((b.y - a.y) * t) / length };
      const to = {
        x: a.x + ((b.x - a.x) * (t + step)) / length,
        y: a.y + ((b.y - a.y) * (t + step)) / length,
      };
      if (rng.next() < 0.9)
        hedges.push({ from, to, heightM: rng.uniform(1.4, 2.4), widthM: rng.uniform(0.8, 1.3) });
      const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
      const roll = rng.next();
      if (roll < 0.08) trees.push(mid);
      else if (roll < 0.4) shrubs.push(mid);
      t += step;
    }
  }
  return { fences, green: { hedges, shrubs, trees } };
}

const open = (ring: readonly Vec2[]) =>
  ring.length > 1 && ring[0]!.x === ring.at(-1)!.x && ring[0]!.y === ring.at(-1)!.y
    ? ring.slice(0, -1)
    : [...ring];
const close = (ring: readonly Vec2[]) => [...ring, ring[0]!];

/** A site's pieces between the mapped paths, roads and water that cross it, each its rings (outer
 * first, closed); the site itself where nothing crosses it. */
function sitePieces(rings: Vec2[][], obstacles: AllotmentObstacles): Vec2[][][] {
  const outer = rings[0]!;
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const p of outer) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  const touches = (points: readonly Vec2[], pad: number) =>
    points.some((p) => p.x >= x0 - pad && p.x <= x1 + pad && p.y >= y0 - pad && p.y <= y1 + pad);
  const cutters: Vec2[][] = [];
  for (const { line, halfM } of obstacles.lines)
    if (touches(line, halfM))
      cutters.push(
        ...(inflatePathsD([line], halfM, JoinType.Round, EndType.Round, 2, 2) as Vec2[][]),
      );
  for (const ring of obstacles.areas ?? []) if (touches(ring, 0)) cutters.push(open(ring));
  if (!cutters.length) return [rings];
  const result = booleanOpD(
    ClipType.Difference,
    rings.map(open),
    unionD(cutters, FillRule.NonZero),
    FillRule.NonZero,
  ) as Vec2[][];
  return grouped(result, 150);
}

/** Clipper's rings as areas, each its rings (outer first, closed): outers wind as the largest ring
 * does, those under `minM2` left out, and each hole goes to the outer it lies in. */
function grouped(result: Vec2[][], minM2: number): Vec2[][][] {
  const largest = result.reduce((a, b) => (Math.abs(areaD(b)) > Math.abs(areaD(a)) ? b : a), []);
  const sign = Math.sign(areaD(largest));
  const outers = result.filter((r) => Math.sign(areaD(r)) === sign && Math.abs(areaD(r)) > minM2);
  const pieces = outers.map((r) => [close(r)]);
  for (const hole of result.filter((r) => Math.sign(areaD(r)) !== sign)) {
    const at = outers.findIndex((r) => pointInPolygon(hole[0]!, close(r)));
    if (at >= 0) pieces[at]!.push(close(hole));
  }
  return pieces;
}

/** The segments of the mapped paths, roads and waterways near a site: what its plots line up
 * with. */
function guides(rings: Vec2[][], obstacles: AllotmentObstacles): [Vec2, Vec2][] {
  const outer = rings[0]!;
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const p of outer) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  const segments: [Vec2, Vec2][] = [];
  for (const { line } of obstacles.lines)
    for (let k = 1; k < line.length; k++) {
      const a = line[k - 1]!,
        b = line[k]!;
      if (
        Math.max(a.x, b.x) < x0 - 10 ||
        Math.min(a.x, b.x) > x1 + 10 ||
        Math.max(a.y, b.y) < y0 - 10 ||
        Math.min(a.y, b.y) > y1 + 10
      )
        continue;
      segments.push([a, b]);
    }
  return segments;
}

/** The direction of the paths along a piece (`guides`), radians in [0, pi), weighted by their
 * length within 8 m of it; none where less than 20 m of path runs beside it. */
function pathAxis(outer: Vec2[], paths: [Vec2, Vec2][]): number | undefined {
  let sxx = 0,
    syy = 0,
    sxy = 0,
    total = 0;
  for (const [a, b] of paths) {
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    let near = pointInPolygon(mid, outer);
    for (let k = 1; !near && k < outer.length; k++)
      near = segmentDistance(mid, outer[k - 1]!, outer[k]!) < 8;
    if (!near) continue;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (!length) continue;
    sxx += (dx * dx) / length;
    syy += (dy * dy) / length;
    sxy += (dx * dy) / length;
    total += length;
  }
  if (total < 20) return undefined;
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return angle < 0 ? angle + Math.PI : angle;
}

/** One piece's plots: rows along its paths (or its long axis), fitted to its width across them so
 * the plots reach the paths on both sides: rows in pairs back to back, a path between pairs, each
 * row's front on a path. A plot the piece's edge cuts is cut with it and kept if enough is left. */
function layoutPiece(
  rings: Vec2[][],
  band: Vec2[][],
  blocked: ReturnType<typeof obstacleTest>,
  rng: Random,
  paths: [Vec2, Vec2][],
): { plots: AllotmentPlot[]; fences: AllotmentFence[]; paths: Vec2[][][] } {
  const outer = rings[0]!;
  // Along the paths and roads beside it, else its long axis.
  const axis = pathAxis(outer, paths) ?? coverAxis(outer);
  const c = Math.cos(axis),
    s = Math.sin(axis);
  // Along (u) and across (v) the piece.
  const toWorld = (u: number, v: number): Vec2 => ({ x: c * u - s * v, y: s * u + c * v });
  let u0 = Infinity,
    u1 = -Infinity,
    v0 = Infinity,
    v1 = -Infinity;
  for (const p of outer) {
    const u = c * p.x + s * p.y,
      v = -s * p.x + c * p.y;
    u0 = Math.min(u0, u);
    u1 = Math.max(u1, u);
    v0 = Math.min(v0, v);
    v1 = Math.max(v1, v);
  }
  const size = allotmentSize;
  // The piece inside the site's fence and hedge, and that less half the gap between plots.
  const zone = booleanOpD(
    ClipType.Intersection,
    windRings(rings),
    band,
    FillRule.NonZero,
    2,
  ) as Vec2[][];
  const inner = inflatePathsD(zone, -size.gapM / 2, JoinType.Miter, EndType.Polygon, 2, 2);
  if (!inner.length) return { plots: [], fences: [], paths: [] };
  const inZone = (p: Vec2) => insideRings(p, zone);
  // How many rows across, and how deep: nearest the middle of the plots' depths.
  const across = v1 - v0;
  const target = (size.depthM[0] + size.depthM[1]) / 2;
  let rows = 0,
    depth = 0;
  for (let r = 1; r <= 40; r++) {
    const d = (across - (Math.ceil(r / 2) - 1) * size.pathM) / r;
    if (d < size.minDepthM) break;
    if (d > size.maxDepthM) continue;
    // Pairs back to back are the rule: an odd row, with a path of its own, only where it fits
    // the depths much better.
    const miss = (r: number, d: number) => Math.abs(d - target) + (r > 1 && r % 2 ? 4 : 0);
    if (!rows || miss(r, d) < miss(rows, depth)) {
      rows = r;
      depth = d;
    }
  }
  if (!rows) {
    if (across < size.minDepthM) return { plots: [], fences: [], paths: [] };
    rows = 1;
    depth = Math.min(across, size.maxDepthM);
  }
  const front = rng.uniform(size.frontM[0], size.frontM[1]);
  const plots: AllotmentPlot[] = [];
  const fences: AllotmentFence[] = [];
  const fenceRng = rng.derive('fences');
  // Fences between plots, kept after the plots are laid where there is a plot either side of them
  // (not along a path the piece wraps round).
  const pending: AllotmentFence[] = [];
  const fence = (from: Vec2, to: Vec2, kind: AllotmentFence['kind'], heightM: number) =>
    pending.push({ from, to, kind, heightM });
  let v = v0;
  for (let row = 0; row < rows; row++) {
    // A pair's first row faces the path before it, its second the path after it.
    const second = row % 2 === 1;
    const frontV = second ? v + 2 * depth : v;
    const inward = second ? -1 : 1;
    // Neighbours along the row get a low wire fence between them now and then; a pair's first row
    // a wooden one along its back, toward the second, most plots.
    const backed = !second && row + 1 < rows;
    let previous: { ub: number } | undefined;
    let count = 0;
    let ua = u0 + rng.uniform(0, front * 0.4);
    while (ua < u1) {
      const width = front * rng.uniform(0.86, 1.14);
      const cell = { ua, ub: ua + width, va: frontV, vb: frontV + inward * depth };
      ua += width;
      const crossPath = ++count % size.plotsBetweenCrossPaths === 0;
      if (crossPath) ua += size.crossPathM;
      const neighbour = previous && Math.abs(previous.ub - cell.ua) < 1e-6;
      previous = undefined;
      const rect = [
        toWorld(cell.ua, cell.va),
        toWorld(cell.ub, cell.va),
        toWorld(cell.ub, cell.vb),
        toWorld(cell.ua, cell.vb),
      ];
      if (ringArea(rect) < 0) rect.reverse();
      const cut = booleanOpD(ClipType.Intersection, [rect], inner, FillRule.NonZero, 2) as Vec2[][];
      const ring = cut.reduce<Vec2[] | undefined>(
        (a, b) => (!a || Math.abs(ringArea(b)) > Math.abs(ringArea(a)) ? b : a),
        undefined,
      );
      if (!ring) continue;
      const area = Math.abs(ringArea(ring));
      if (area < size.minPlotM2 || area < 0.35 * width * depth) continue;
      if (ringArea(ring) < 0) ring.reverse();
      const hit = blocked(ring);
      if (hit === 'blocked') continue;
      if (!crossPath) previous = cell;
      if (neighbour && fenceRng.next() < 0.3)
        fence(
          toWorld(cell.ua, frontV + inward * 0.3),
          toWorld(cell.ua, cell.vb),
          'wire',
          fenceRng.uniform(0.8, 1.1),
        );
      if (backed && fenceRng.next() < 0.7)
        fence(
          toWorld(cell.ua, cell.vb),
          toWorld(cell.ub, cell.vb),
          'wood',
          fenceRng.uniform(1.4, 1.8),
        );
      plots.push(
        plot(
          cell,
          inward,
          [...ring, ring[0]!],
          toWorld,
          axis,
          rng.derive(plots.length),
          hit === 'shed',
        ),
      );
    }
    if (second || row === rows - 1) v += (second ? 2 : 1) * depth + size.pathM;
  }
  const boxes = plots.map((plot) => {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const p of plot.ring) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    return { x0, y0, x1, y1, ring: plot.ring };
  });
  const inPlot = (p: Vec2) =>
    boxes.some(
      (b) => p.x >= b.x0 && p.x <= b.x1 && p.y >= b.y0 && p.y <= b.y1 && pointInPolygon(p, b.ring),
    );
  for (const { from, to, kind, heightM } of pending) {
    const dx = to.x - from.x,
      dy = to.y - from.y;
    const length = Math.hypot(dx, dy) || 1;
    const nx = (-dy / length) * 1.5,
      ny = (dx / length) * 1.5;
    const between = (p: Vec2) =>
      inZone(p) && inPlot({ x: p.x + nx, y: p.y + ny }) && inPlot({ x: p.x - nx, y: p.y - ny });
    for (const [a, b] of runs(from, to, between)) fences.push({ from: a, to: b, kind, heightM });
  }
  return { plots, fences, paths: wornPaths(plots, zone) };
}

/** The worn paths of a piece's plots: a dirt track along each row's front and round the block,
 * with a strip of grass between it and the plots (and the gaps between neighbours, where their
 * hedges and fences stand). */
function wornPaths(plots: AllotmentPlot[], zone: Vec2[][]): Vec2[][][] {
  if (!plots.length) return [];
  const lawns = unionD(
    plots.map((plot) => open(plot.ring)),
    FillRule.NonZero,
  ) as Vec2[][];
  const grow = (rings: Vec2[][], by: number, join: JoinType) =>
    inflatePathsD(rings, by, join, EndType.Polygon, 2, 2) as Vec2[][];
  // The lawns closed over the gaps between neighbours, and their verges; the ground a path's
  // width round them, so the tracks from facing rows meet.
  const closed = grow(grow(lawns, 0.45, JoinType.Miter), -0.45, JoinType.Miter);
  const verges = grow(closed, 0.5, JoinType.Round);
  const near = booleanOpD(
    ClipType.Intersection,
    grow(lawns, allotmentSize.pathM * 0.75, JoinType.Round),
    zone,
    FillRule.NonZero,
    2,
  );
  const worn = booleanOpD(ClipType.Difference, near, verges, FillRule.NonZero, 2) as Vec2[][];
  return worn.length ? grouped(worn, 2) : [];
}

/** Whether a plot's cell is clear: `blocked` if a mapped path or road crosses it or a building
 * larger than a shed stands in it, `shed` if a shed's worth of mapped building stands in it. */
function obstacleTest(obstacles: AllotmentObstacles) {
  // Rings first, each with whether it rules a plot out (a building larger than a shed, an area),
  // then lines.
  const rings = [
    ...obstacles.buildings.map((ring) => ({ ring, block: Math.abs(ringArea(ring)) > 40 })),
    ...(obstacles.areas ?? []).map((ring) => ({ ring, block: true })),
  ];
  const n = rings.length + obstacles.lines.length;
  const index = new Flatbush(Math.max(1, n));
  const boxes: [number, number, number, number][] = [];
  const box = (points: Vec2[], pad: number) => {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const p of points) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    boxes.push([x0 - pad, y0 - pad, x1 + pad, y1 + pad]);
    index.add(x0 - pad, y0 - pad, x1 + pad, y1 + pad);
  };
  for (const { ring } of rings) box(ring, 0);
  for (const { line, halfM } of obstacles.lines) box(line, halfM);
  if (!n) index.add(0, 0, 0, 0);
  index.finish();
  return (corners: Vec2[]): 'clear' | 'shed' | 'blocked' => {
    if (!n) return 'clear';
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const p of corners) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    const ring = [...corners, corners[0]!];
    let result: 'clear' | 'shed' = 'clear';
    for (const i of index.search(x0, y0, x1, y1)) {
      if (i < rings.length) {
        const other = rings[i]!;
        const touches =
          other.ring.some((p) => pointInPolygon(p, ring)) ||
          corners.some((p) => pointInPolygon(p, other.ring)) ||
          other.ring.some(
            (p, k) =>
              k > 0 &&
              corners.some((a, e) =>
                crosses(other.ring[k - 1]!, p, a, corners[(e + 1) % corners.length]!),
              ),
          );
        if (!touches) continue;
        if (other.block) return 'blocked';
        result = 'shed';
        continue;
      }
      const { line, halfM } = obstacles.lines[i - rings.length]!;
      // Crossing the cell, or within its half width of an edge.
      if (line.some((p) => pointInPolygon(p, ring))) return 'blocked';
      for (let k = 1; k < line.length; k++)
        for (let e = 0; e < corners.length; e++) {
          const a = corners[e]!,
            b = corners[(e + 1) % corners.length]!;
          if (crosses(line[k - 1]!, line[k]!, a, b)) return 'blocked';
          if (
            segmentDistance(a, line[k - 1]!, line[k]!) < halfM ||
            segmentDistance(line[k]!, a, b) < halfM
          )
            return 'blocked';
        }
    }
    return result;
  };
}

const cross = (o: Vec2, a: Vec2, b: Vec2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const crosses = (a: Vec2, b: Vec2, c: Vec2, d: Vec2) =>
  cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0;
const ringArea = (ring: readonly Vec2[]) => {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!,
      q = ring[(i + 1) % ring.length]!;
    sum += p.x * q.y - q.x * p.y;
  }
  return sum / 2;
};

/** One plot in its cell, its lawn `ring` (the cell less the gap, cut by the piece's edge): `a`
 * along its path from `ua` to `ub`, `b` in from its front at `va`. What does not fit in its lawn
 * (a shed, a hedge's run, a bed's corner, a tree) is moved or left out. */
function plot(
  cell: { ua: number; ub: number; va: number; vb: number },
  inward: number,
  ring: Vec2[],
  toWorld: (u: number, v: number) => Vec2,
  axis: number,
  rng: Random,
  mappedShed: boolean,
): AllotmentPlot {
  const gap = allotmentSize.gapM / 2;
  const width = cell.ub - cell.ua - 2 * gap,
    depth = Math.abs(cell.vb - cell.va) - 2 * gap;
  const at = (a: number, b: number) => toWorld(cell.ua + gap + a, cell.va + inward * (gap + b));
  const inLawn = (a: number, b: number) => pointInPolygon(at(a, b), ring);
  const rect = (a0: number, b0: number, a1: number, b1: number) => {
    const r = [at(a0, b0), at(a1, b0), at(a1, b1), at(a0, b1)];
    // Anticlockwise, as the importer's outer rings.
    if (ringArea(r) < 0) r.reverse();
    return r;
  };
  // Toward the plot's path.
  const inner = at(0, 1),
    edge = at(0, 0);
  const facing = { x: edge.x - inner.x, y: edge.y - inner.y };
  // A hedge along the path on most plots, a low picket fence on some, with a gate a metre and a
  // bit wide: in runs where the lawn reaches the path.
  const hedges: AllotmentHedge[] = [];
  const fences: AllotmentFence[] = [];
  const inFront = (p: Vec2) => pointInPolygon(p, ring);
  const edging = rng.next();
  if (edging < 0.85) {
    const hedge = edging < 0.6;
    const heightM = hedge ? rng.uniform(0.9, 1.7) : rng.uniform(0.8, 1);
    const widthM = rng.uniform(0.5, 0.7);
    const gate = rng.uniform(1.2, Math.max(1.2, width - 2.4));
    for (const [from, to] of [
      [0.2, gate],
      [gate + 1.2, width - 0.2],
    ] as const)
      if (to > from)
        for (const [a, b] of runs(at(from, hedge ? 0.3 : 0.1), at(to, hedge ? 0.3 : 0.1), inFront))
          if (hedge) hedges.push({ from: a, to: b, heightM, widthM });
          else fences.push({ from: a, to: b, kind: 'picket', heightM });
  }
  // The shed or garden house: a little behind the middle, to one side, unless a mapped building is
  // the plot's; on the other side if it does not fit, else none.
  const sheds: AllotmentShed[] = [];
  const kindRoll = rng.next();
  const den = kindRoll < 0.38;
  const shedW = den ? rng.uniform(4, 6) : rng.uniform(2.4, 4.2);
  const shedD = Math.min(
    den ? rng.uniform(3.2, 4.5) : rng.uniform(2.2, 3.8),
    (den ? allotmentSize.denM2 * 0.8 : allotmentSize.shedM2) / shedW,
  );
  const porchM = Math.min(
    rng.next() < (den ? 0.6 : 0.3) ? (den ? rng.uniform(1.5, 2.5) : rng.uniform(0.8, 1.5)) : 0,
    den ? allotmentSize.denM2 / shedW - shedD : 1.5,
  );
  const shedB = depth * rng.uniform(0.42, 0.7);
  const fits = (a: number, w: number, b: number, d: number) =>
    [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].every(([x, y]) => inLawn(a + (x! * w) / 2, b + (y! * d) / 2));
  let left = rng.next() < 0.5;
  const sideA = (onLeft: boolean, w: number) => (onLeft ? 1 + w / 2 : width - 1 - w / 2);
  if (!fits(sideA(left, shedW), shedW, shedB - porchM / 2, shedD + porchM)) left = !left;
  const shedA = sideA(left, shedW);
  const hasShed =
    !mappedShed && kindRoll < 0.93 && fits(shedA, shedW, shedB - porchM / 2, shedD + porchM);
  const walls = shedWalls[weighted(rng, wallWeights)]!;
  const roof = shedRoofs[weighted(rng, roofWeights)]!;
  const roofRoll = rng.next();
  const roofKind = roofRoll < (den ? 0.55 : 0.45) ? 'gable' : roofRoll < 0.88 ? 'mono' : 'flat';
  const wallM = den ? rng.uniform(2.3, 2.6) : rng.uniform(2, 2.3);
  const roofM = den ? rng.uniform(0.8, 1.4) : rng.uniform(0.4, 0.9);
  const pitch = roofKind === 'mono' ? rng.uniform(0.14, 0.26) : 0.05;
  const trim = rng.next() < 0.6 ? 0xeeeae0 : rng.next() < 0.5 ? 0x3a3a36 : walls;
  const door = rng.next() < 0.5 ? walls : doorColours[Math.floor(rng.next() * doorColours.length)]!;
  if (hasShed)
    sheds.push({
      kind: den ? 'den' : 'shed',
      pos: at(shedA, shedB),
      angle: axis,
      widthM: shedW,
      depthM: shedD,
      wallM,
      roofKind,
      roofM,
      pitch,
      walls,
      roof,
      trim,
      door,
      openings: openings(den, shedW, shedD, wallM, rng),
      porchM,
      facing,
    });
  // Beds: in front of the shed and behind it, across the plot but for a lawn edge, or on one side
  // of it; some plots are mostly lawn. Cut by the lawn's edge.
  const beds: Vec2[][] = [];
  const lawnM2 = Math.abs(ringArea(ring.slice(0, -1)));
  const share = rng.next() < 0.12 ? 0 : rng.uniform(0.18, 0.45);
  // Beds stand clear of the shed and its porch; on some plots they are raised, in strips a
  // metre and a bit wide in wooden frames with paths between.
  const crops: BedCrop[] = [];
  const raised: Vec2[][] = [];
  const framed = rng.next() < 0.35;
  /** A rectangle in the plot's frame cut by its lawn, its pieces of `minM2` or more. */
  const inLawnRect = (a0: number, b0: number, a1: number, b1: number, minM2: number) => {
    const cut = booleanOpD(
      ClipType.Intersection,
      [rect(a0, b0, a1, b1)],
      [ring.slice(0, -1)],
      FillRule.NonZero,
      2,
    ) as Vec2[][];
    return cut
      .filter((piece) => Math.abs(ringArea(piece)) >= minM2)
      .map((piece) => {
        if (ringArea(piece) < 0) piece.reverse();
        return [...piece, piece[0]!];
      });
  };
  // A paved terrace in front of most garden houses, beyond the porch.
  const terraces: Vec2[][] = [];
  const shedFront = shedB - shedD / 2 - porchM;
  let terraceM = 0;
  if (hasShed && den && rng.next() < 0.55) {
    terraceM = rng.uniform(2, 3);
    const spread = rng.uniform(0, 1);
    terraces.push(
      ...inLawnRect(
        shedA - shedW / 2 - spread,
        shedFront - terraceM,
        shedA + shedW / 2 + spread,
        shedFront,
        3,
      ),
    );
    if (!terraces.length) terraceM = 0;
  }
  const shedFrom = shedFront - terraceM - 1.2,
    shedTo = shedB + shedD / 2 + 1.2;
  const pickCrop = (): BedCrop =>
    (['vegetables', 'potatoes', 'beans', 'flowers'] as const)[weighted(rng, [5, 2, 1.5, 1.2])]!;
  const bed = (a0: number, a1: number, b0: number, b1: number, frame: boolean, crop: BedCrop) => {
    for (const closed of inLawnRect(a0, b0, a1, b1, frame ? 1.5 : 3)) {
      beds.push(closed);
      crops.push(crop);
      if (frame) raised.push(closed);
    }
  };
  const bedAcross = (a0: number, a1: number, b0: number, b1: number) => {
    if (a1 - a0 < 1.5 || b1 - b0 < 1.2) return;
    if (!framed) return bed(a0, a1, b0, b1, false, pickCrop());
    for (let a = a0; a + 0.9 <= a1; a += 1.7)
      bed(a, Math.min(a + 1.2, a1), b0, b1, true, pickCrop());
  };
  if (share > 0) {
    let want = share * lawnM2;
    const runs: [number, number][] = [
      [1.8, shedFrom],
      [shedTo, depth - 1],
    ];
    for (const [from, to] of rng.next() < 0.5 ? runs : runs.reverse()) {
      if (want <= 0 || to - from < 1.5) continue;
      const half = rng.next() < 0.45;
      const onLeft = rng.next() < 0.5;
      const a0 = half && !onLeft ? width * rng.uniform(0.4, 0.55) : rng.uniform(0.6, 1.4),
        a1 = half && onLeft ? width * rng.uniform(0.45, 0.6) : width - rng.uniform(0.6, 1.4);
      const length = Math.min(to - from, want / (a1 - a0));
      // One bed, or two with a path between where it is long.
      if (length > 6) {
        const part = (length - 0.6) / 2;
        bedAcross(a0, a1, from, from + part);
        bedAcross(a0, a1, from + part + 0.6, from + length);
      } else bedAcross(a0, a1, from, from + length);
      want -= length * (a1 - a0);
    }
  }
  // A greenhouse now and then, beside the shed's other side.
  if (hasShed && rng.next() < 0.14) {
    const w = rng.uniform(2, 3),
      d = rng.uniform(2.5, 3.5);
    const a = sideA(!left, w);
    if (fits(a, w, shedB, d))
      sheds.push({
        kind: 'greenhouse',
        pos: at(a, shedB),
        angle: axis,
        widthM: w,
        depthM: d,
        wallM: 1.8,
        roofKind: 'gable',
        roofM: 0.6,
        pitch: 0,
        walls: 0xdfe8e4,
        roof: 0xdfe8e4,
        trim: 0xdfe8e4,
        door: 0xdfe8e4,
        openings: [],
        porchM: 0,
        facing,
      });
  }
  // Fruit trees on the lawn, clear of the shed and the beds; berry bushes along the sides.
  const onBed = (a: number, b: number, margin: number) =>
    beds.some((bed) => {
      const p = at(a, b);
      return pointInPolygon(p, bed) || bed.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < margin);
    });
  const nearShed = (a: number, b: number, margin: number) =>
    sheds.some((shed) => {
      const p = at(a, b);
      return (
        Math.hypot(p.x - shed.pos.x, p.y - shed.pos.y) <
        Math.max(shed.widthM, shed.depthM + shed.porchM) / 2 + margin
      );
    });
  const onTerrace = (a: number, b: number, margin: number) =>
    terraces.length > 0 &&
    a > shedA - shedW / 2 - 1 - margin &&
    a < shedA + shedW / 2 + 1 + margin &&
    b > shedFront - terraceM - margin &&
    b < shedFront + margin;
  // Things in the plot: compost bins at its back, a water butt by the shed, a bench before it, a
  // table on the terrace; now and then a trampoline, a polytunnel or a cold frame.
  const props: AllotmentProp[] = [];
  const nearProp = (a: number, b: number, margin: number) =>
    props.some((prop) => {
      const p = at(a, b);
      return (
        Math.hypot(p.x - prop.pos.x, p.y - prop.pos.y) <
        Math.max(prop.widthM, prop.depthM) / 2 + margin
      );
    });
  const free = (a: number, b: number, r: number) =>
    inLawn(a, b) &&
    inLawn(a - r, b - r) &&
    inLawn(a + r, b - r) &&
    inLawn(a + r, b + r) &&
    inLawn(a - r, b + r) &&
    !onBed(a, b, r) &&
    !nearShed(a, b, r) &&
    !onTerrace(a, b, r) &&
    !nearProp(a, b, r * 0.5);
  const prop = (
    kind: AllotmentProp['kind'],
    a: number,
    b: number,
    widthM: number,
    depthM: number,
    colour: number,
    turn = 0,
  ) => props.push({ kind, pos: at(a, b), angle: axis + turn, widthM, depthM, colour });
  const wood = [0x7a5f45, 0x8c7356, 0x6b543f][Math.floor(rng.next() * 3)]!;
  if (rng.next() < 0.8) {
    const a = left ? width - 1.4 : 1.4;
    const b = depth - 1.4;
    const plastic = rng.next() < 0.3;
    const bins = rng.next() < 0.5 ? 2 : 1;
    for (let k = 0; k < bins; k++) {
      const ak = a + (left ? -1.15 : 1.15) * k;
      if (free(ak, b, 0.55)) prop('compost', ak, b, 1, 1, plastic ? 0x2b2e2b : wood);
    }
  }
  if (hasShed && rng.next() < 0.7) {
    const a = shedA + (left ? 1 : -1) * (shedW / 2 + 0.45),
      b = shedB + shedD / 2 - 0.45;
    if (inLawn(a, b))
      prop('butt', a, b, 0.65, 0.65, [0x2f4a33, 0x1f2224, 0x3a5d8a][Math.floor(rng.next() * 3)]!);
  }
  if (terraces.length && rng.next() < 0.7) {
    const b = shedFront - terraceM / 2;
    prop('table', shedA, b, 1.4, 0.85, rng.next() < 0.5 ? 0xe8e8e2 : wood);
    prop('bench', shedA, b - 0.8, 1.4, 0.4, wood);
    prop('bench', shedA, b + 0.8, 1.4, 0.4, wood, Math.PI);
  } else if (hasShed && rng.next() < 0.45) {
    const b = shedFront - 0.75;
    if (inLawn(shedA, b) && !onBed(shedA, b, 0.3))
      prop('bench', shedA, b, 1.5, 0.45, rng.next() < 0.4 ? 0xe8e8e2 : wood);
  }
  const extras: [AllotmentProp['kind'], number][] = [
    ['trampoline', 0.1],
    ['tunnel', 0.07],
    ['coldframe', 0.25],
  ];
  for (const [kind, chance] of extras) {
    if (rng.next() >= chance) continue;
    for (let tries = 0; tries < 12; tries++) {
      const a = rng.uniform(2, width - 2),
        b = rng.uniform(3, depth - 2);
      if (kind === 'trampoline') {
        const size = rng.uniform(3, 3.7);
        if (!free(a, b, size / 2 + 0.3)) continue;
        prop(kind, a, b, size, size, [0x2f6fb0, 0x3f8a4a, 0x2b2e2b][Math.floor(rng.next() * 3)]!);
      } else if (kind === 'tunnel') {
        const w = rng.uniform(2.6, 3.2),
          d = rng.uniform(4.5, 7);
        // Its length across the plot, so it fits the plot's narrower way.
        if (![-1, 1].every((y) => free(a, b + (y * d) / 2 - y, w / 2))) continue;
        prop(kind, a, b, w, d, 0xe9eef0, Math.PI / 2);
      } else {
        if (!free(a, b, 0.7)) continue;
        prop(kind, a, b, 1.2, 0.8, wood);
      }
      break;
    }
  }
  const nearTree = (p: Vec2, list: Vec2[], margin: number) =>
    list.some((t) => Math.hypot(t.x - p.x, t.y - p.y) < margin);
  const trees: Vec2[] = [];
  const want = Math.floor(rng.uniform(1, 6.5));
  for (let tries = 0; trees.length < want && tries < 24; tries++) {
    const a = rng.uniform(1.8, width - 1.8),
      b = rng.uniform(2.5, depth - 1.8);
    if (!inLawn(a, b) || onBed(a, b, 0.5) || nearShed(a, b, 2) || onTerrace(a, b, 1.5)) continue;
    if (nearProp(a, b, 1.5)) continue;
    const p = at(a, b);
    if (nearTree(p, trees, 3.5)) continue;
    trees.push(p);
  }
  // Berry bushes along the sides, and flowering shrubs in front and by the shed.
  const bushes: Vec2[] = [];
  const bushCount = Math.floor(rng.uniform(2, 9));
  for (let i = 0; i < bushCount; i++) {
    const side = rng.next() < 0.5 ? 0.7 : width - 0.7;
    const b = rng.uniform(2, depth - 1);
    if (!inLawn(side, b) || nearShed(side, b, 0.8) || onBed(side, b, 0.2)) continue;
    if (nearProp(side, b, 0.6) || nearTree(at(side, b), bushes, 1)) continue;
    bushes.push(at(side, b));
  }
  const shrubs: Vec2[] = [];
  const shrubCount = Math.floor(rng.uniform(0, 4));
  for (let i = 0; i < shrubCount; i++) {
    const byShed = hasShed && rng.next() < 0.4;
    const a = byShed
      ? shedA + (left ? 1 : -1) * (shedW / 2 + rng.uniform(1, 1.8))
      : rng.uniform(1.2, width - 1.2);
    const b = byShed ? shedB + rng.uniform(-1, 1) : rng.uniform(1.1, 1.8);
    if (!inLawn(a, b) || onBed(a, b, 0.6) || nearShed(a, b, 0.6) || onTerrace(a, b, 0.4)) continue;
    if (nearProp(a, b, 0.6) || nearTree(at(a, b), [...trees, ...shrubs], 1.5)) continue;
    shrubs.push(at(a, b));
  }
  return {
    ring,
    beds,
    crops,
    raised,
    terraces,
    props,
    sheds,
    hedges,
    fences,
    trees,
    bushes,
    shrubs,
  };
}

/** A shed's door and windows: the door on its front to one side; a tool shed a window beside it
 * on half of them and one in a side now and then; a garden house one or two wide windows beside
 * its door and more in its sides and back. */
function openings(den: boolean, w: number, d: number, wallM: number, rng: Random): ShedOpening[] {
  const found: ShedOpening[] = [];
  const doorW = den ? rng.uniform(0.85, 1) : rng.uniform(0.75, 0.95);
  const doorH = Math.min(wallM - 0.15, rng.uniform(1.8, 2));
  const doorSide = rng.next() < 0.5 ? -1 : 1;
  const doorAt = doorSide * Math.max(0, w / 2 - 0.4 - doorW / 2);
  found.push({
    kind: 'door',
    side: 'front',
    alongM: doorAt,
    widthM: doorW,
    heightM: doorH,
    sillM: 0.05,
  });
  // What is left of the front beside the door.
  const from = doorSide < 0 ? doorAt + doorW / 2 + 0.3 : -w / 2 + 0.3,
    to = doorSide < 0 ? w / 2 - 0.3 : doorAt - doorW / 2 - 0.3;
  const windowW = den ? rng.uniform(1, 1.4) : rng.uniform(0.5, 0.8);
  const windowH = den ? rng.uniform(0.8, 1.1) : rng.uniform(0.45, 0.65);
  const sill = Math.min(wallM - windowH - 0.25, den ? 0.9 : 1.1);
  const front = den
    ? to - from >= 2 * windowW + 0.4 && rng.next() < 0.5
      ? 2
      : 1
    : rng.next() < 0.5
      ? 1
      : 0;
  if (front && to - from >= windowW)
    for (let k = 0; k < front; k++)
      found.push({
        kind: 'window',
        side: 'front',
        alongM: from + ((to - from) * (2 * k + 1)) / (2 * front),
        widthM: windowW,
        heightM: windowH,
        sillM: sill,
      });
  for (const side of ['left', 'right', 'back'] as const) {
    const chance = den ? (side === 'back' ? 0.3 : 0.5) : side === 'back' ? 0 : 0.2;
    const span = side === 'back' ? w : d;
    const size = Math.min(windowW, span - 0.8);
    if (size < 0.4 || rng.next() >= chance) continue;
    found.push({ kind: 'window', side, alongM: 0, widthM: size, heightM: windowH, sillM: sill });
  }
  return found;
}

const layoutsOf = new WeakMap<readonly ContextFeature[], Map<Area, AllotmentLayout>>();

/** Every allotment site's layout in a city, found once per feature list. */
export function allotmentLayouts(source: Pick<CityGeometry, 'context' | 'walk' | 'roads'>) {
  const features = source.context?.features ?? [];
  let layouts = layoutsOf.get(features);
  if (layouts) return layouts;
  layouts = new Map();
  layoutsOf.set(features, layouts);
  const sites = features.filter(
    (f): f is Area => f.kind === 'area' && f.class === 'green' && f.sub === 'allotments',
  );
  if (!sites.length) return layouts;
  const obstacles: AllotmentObstacles = { buildings: [], lines: [], areas: [] };
  for (const f of features) {
    if (f.kind === 'area' && f.class === 'building') obstacles.buildings.push(f.rings[0]!);
    else if (f.kind === 'area' && (f.sub === 'path' || f.class === 'water'))
      obstacles.areas!.push(f.rings[0]!);
    else if (f.kind === 'line' && f.class === 'waterway')
      obstacles.lines.push({ line: f.line, halfM: (f.widthM ?? 2) / 2 + 0.5 });
  }
  for (const link of Object.values(source.walk?.links ?? {}))
    obstacles.lines.push({ line: link.line, halfM: 1.2 });
  for (const road of Object.values(source.roads ?? {}))
    if (road.centerline.length >= 2) obstacles.lines.push({ line: road.centerline, halfM: 3 });
  for (const site of sites) layouts.set(site, allotmentLayout(site.rings, obstacles));
  return layouts;
}

/** The plots and beds of every allotment site, as land cover areas to draw over it
 * (`allotments:plot`, `allotments:bed`): the 2D map and the 3D ground draw them as any land cover,
 * with their textures, weather and drawn styles. With `sheds` (the 2D map; the 3D view builds its
 * own, render3d/allotments.ts), each shed's footprint too, as a building. */
export function allotmentAreas(
  source: Pick<CityGeometry, 'context' | 'walk' | 'roads'>,
  sheds = false,
): Area[] {
  const areas: Area[] = [];
  for (const layout of allotmentLayouts(source).values()) {
    for (const rings of layout.paths)
      areas.push({ kind: 'area', class: 'green', sub: 'allotments:path', rings });
    for (const plot of layout.plots) {
      areas.push({ kind: 'area', class: 'green', sub: 'allotments:plot', rings: [plot.ring] });
      for (const [k, bed] of plot.beds.entries())
        areas.push({ kind: 'area', class: 'green', sub: bedKinds[plot.crops[k]!], rings: [bed] });
      for (const terrace of plot.terraces)
        areas.push({ kind: 'area', class: 'green', sub: 'allotments:terrace', rings: [terrace] });
      if (sheds)
        for (const shed of plot.sheds) {
          const c = Math.cos(shed.angle),
            s = Math.sin(shed.angle);
          const corner = (a: number, b: number) => ({
            x: shed.pos.x + (c * a * shed.widthM - s * b * shed.depthM) / 2,
            y: shed.pos.y + (s * a * shed.widthM + c * b * shed.depthM) / 2,
          });
          const ring = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
          areas.push({
            kind: 'area',
            class: 'building',
            rings: [[...ring, ring[0]!]],
            heightM:
              shed.wallM +
              (shed.roofKind === 'gable'
                ? shed.roofM
                : (shed.depthM + shed.porchM) * Math.tan(shed.pitch)),
          });
        }
    }
  }
  return areas;
}

/** The land cover kind of a bed by its crop (land-cover.ts). */
const bedKinds: Record<BedCrop, string> = {
  vegetables: 'allotments:bed',
  potatoes: 'allotments:bed:potatoes',
  beans: 'allotments:bed:beans',
  flowers: 'allotments:flowers',
};

const withAreas = [
  new WeakMap<readonly ContextFeature[], readonly ContextFeature[]>(),
  new WeakMap<readonly ContextFeature[], readonly ContextFeature[]>(),
];

/** `features` with the allotment plots and beds after them (`allotmentAreas`, with `sheds` their
 * sheds), or `features` itself where there are none; the same list for the same `features`, so
 * what is keyed by it (the crop plants, crops.ts) is found once. */
export function withAllotmentAreas(
  features: readonly ContextFeature[],
  source: Pick<CityGeometry, 'context' | 'walk' | 'roads'>,
  sheds = false,
): readonly ContextFeature[] {
  const kept = withAreas[+sheds]!;
  let result = kept.get(features);
  if (!result) {
    const areas = allotmentAreas(source, sheds);
    result = areas.length ? [...features, ...areas] : features;
    kept.set(features, result);
  }
  return result;
}
