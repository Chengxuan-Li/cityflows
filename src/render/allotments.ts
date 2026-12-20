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

export interface AllotmentShed {
  /** The footprint's centre, its turn (radians, the site's axis) and size, m. */
  pos: Vec2;
  angle: number;
  widthM: number;
  depthM: number;
  /** Eaves above the ground, and the ridge above the eaves, m. */
  wallM: number;
  roofM: number;
  walls: number;
  roof: number;
  greenhouse: boolean;
  /** A covered porch in front of it, m deep (0 none), toward `facing`, the plot's path. */
  porchM: number;
  facing: Vec2;
}
export interface AllotmentPlot {
  /** The plot's lawn, closed, inside its cell by a hedge's width. */
  ring: Vec2[];
  /** Vegetable beds, closed rings inside the lawn. */
  beds: Vec2[][];
  sheds: AllotmentShed[];
  /** The hedge along the path, in pieces either side of the gate: from, to, height m. */
  hedges: { from: Vec2; to: Vec2; heightM: number }[];
  /** Where fruit trees and berry bushes stand. */
  trees: Vec2[];
  bushes: Vec2[];
}
export interface AllotmentLayout {
  axis: number;
  plots: AllotmentPlot[];
}

/** The rule's sizes, m: a plot's frontage and depth (German allotments are some 300 m², 400 at
 * most), the paths between blocks and across them, and a cross path after this many plots. */
export const allotmentSize = {
  frontM: [11, 15] as const,
  depthM: [21, 26] as const,
  pathM: 3,
  crossPathM: 2.5,
  plotsBetweenCrossPaths: 7,
  /** The gap between neighbouring plots' lawns, where their hedges and fences stand. */
  gapM: 0.8,
  /** A shed's floor at most (the Bundeskleingartengesetz's 24 m² with its porch). */
  shedM2: 20,
};

const shedWalls = [0x8b6a4a, 0x7a5e44, 0x5f7656, 0xe6e1d6, 0x9c8a6e, 0x6b4f3a, 0xb9b2a3];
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
  const paths = guides(rings, obstacles);
  for (const [k, piece] of sitePieces(rings, obstacles).entries())
    plots.push(...layoutPiece(piece, blocked, createRandom(seed).derive(k), paths));
  return { axis: coverAxis(outer), plots };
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
  // Outers wind as the largest ring does; each hole goes to the outer it lies in.
  const largest = result.reduce((a, b) => (Math.abs(areaD(b)) > Math.abs(areaD(a)) ? b : a), []);
  const sign = Math.sign(areaD(largest));
  const outers = result.filter((r) => Math.sign(areaD(r)) === sign && Math.abs(areaD(r)) > 150);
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

/** One piece's plots: blocks along its long axis, from the offset that fits the most plots. */
function layoutPiece(
  rings: Vec2[][],
  blocked: ReturnType<typeof obstacleTest>,
  rng: Random,
  paths: [Vec2, Vec2][],
): AllotmentPlot[] {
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
  const inSite = (p: Vec2) =>
    pointInPolygon(p, outer) && !rings.slice(1).some((hole) => pointInPolygon(p, hole));
  const size = allotmentSize;
  const depth = rng.uniform(size.depthM[0], size.depthM[1]);
  const front = rng.uniform(size.frontM[0], size.frontM[1]);
  const pitch = 2 * depth + size.pathM;
  type Cell = { ua: number; ub: number; va: number; vb: number; inward: number; shed: boolean };
  /** The cells with the blocks `shift` m in from the piece's edge and the plots `slide` along. */
  const cells = (shift: number, slide: number, widths: Random, depth: number) => {
    const found: Cell[] = [];
    const pitch = 2 * depth + size.pathM;
    for (let vb = v0 + shift - pitch; vb <= v1; vb += pitch)
      for (const row of [0, 1]) {
        // A row's front, on its path, and which way its plots run from it.
        const frontV = row === 0 ? vb + size.pathM / 2 : vb + size.pathM / 2 + 2 * depth;
        const inward = row === 0 ? 1 : -1;
        let count = 0;
        let ua = u0 + size.crossPathM / 2 + slide;
        while (ua < u1) {
          const width = front * widths.uniform(0.86, 1.14);
          const cell = { ua, ub: ua + width, va: frontV, vb: frontV + inward * depth };
          ua += width;
          if (++count % size.plotsBetweenCrossPaths === 0) ua += size.crossPathM;
          const mid = (cell.ua + cell.ub) / 2,
            across = (cell.va + cell.vb) / 2;
          const corners = [
            toWorld(cell.ua, cell.va),
            toWorld(cell.ub, cell.va),
            toWorld(cell.ub, cell.vb),
            toWorld(cell.ua, cell.vb),
          ];
          const probes = [
            ...corners,
            toWorld(mid, across),
            toWorld(mid, cell.va),
            toWorld(mid, cell.vb),
            toWorld(cell.ua, across),
            toWorld(cell.ub, across),
          ];
          if (!probes.every(inSite)) continue;
          const hit = blocked(corners);
          if (hit !== 'blocked') found.push({ ...cell, inward, shed: hit === 'shed' });
        }
      }
    return found;
  };
  // Four shifts of the blocks across the piece and two slides along it; the one with most plots.
  const seed = Math.floor(rng.next() * 4294967296);
  const tries: Cell[][] = [];
  for (let k = 0; k < 16; k++)
    tries.push(
      cells(((k % 8) / 8) * pitch, (Math.floor(k / 8) / 2) * front, createRandom(seed), depth),
    );
  // Shallower plots, for the bands the full depth leaves.
  for (let k = 0; k < 8; k++)
    tries.push(cells((k / 8) * pitch, 0, createRandom(seed), depth * 0.8));
  // The full depth's grids first, the fullest first; the shallower after them.
  const order = tries
    .map((_, k) => k)
    .sort((a, b) => +(a >= 16) - +(b >= 16) || tries[b]!.length - tries[a]!.length || a - b);
  // The fullest grid, then the other grids' rows where they fit in what it leaves (a band between
  // two paths narrower than a block takes a row).
  const kept: Cell[] = [];
  const overlaps = (a: Cell, b: Cell) =>
    a.ua < b.ub - 0.01 &&
    b.ua < a.ub - 0.01 &&
    Math.min(a.va, a.vb) < Math.max(b.va, b.vb) - 0.01 &&
    Math.min(b.va, b.vb) < Math.max(a.va, a.vb) - 0.01;
  for (const k of order)
    for (const cell of tries[k]!) if (!kept.some((other) => overlaps(cell, other))) kept.push(cell);
  return kept.map((cell, i) => plot(cell, cell.inward, toWorld, axis, rng.derive(i), cell.shed));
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
              corners.some((a, e) => crosses(other.ring[k - 1]!, p, a, corners[(e + 1) % 4]!)),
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
        for (let e = 0; e < 4; e++) {
          const a = corners[e]!,
            b = corners[(e + 1) % 4]!;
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

/** One plot in its cell: `a` along its path from `ua` to `ub`, `b` in from its front at `va`. */
function plot(
  cell: { ua: number; ub: number; va: number; vb: number },
  inward: number,
  toWorld: (u: number, v: number) => Vec2,
  axis: number,
  rng: Random,
  mappedShed: boolean,
): AllotmentPlot {
  const gap = allotmentSize.gapM / 2;
  const width = cell.ub - cell.ua - 2 * gap,
    depth = Math.abs(cell.vb - cell.va) - 2 * gap;
  const at = (a: number, b: number) => toWorld(cell.ua + gap + a, cell.va + inward * (gap + b));
  const rect = (a0: number, b0: number, a1: number, b1: number) => {
    const ring = [at(a0, b0), at(a1, b0), at(a1, b1), at(a0, b1)];
    // Anticlockwise, as the importer's outer rings.
    if (ringArea(ring) < 0) ring.reverse();
    return [...ring, ring[0]!];
  };
  const ring = rect(0, 0, width, depth);
  // Toward the plot's path.
  const inner = at(0, 1),
    edge = at(0, 0);
  const facing = { x: edge.x - inner.x, y: edge.y - inner.y };
  // A hedge along the path, most plots, with a gate a metre and a bit wide.
  const hedges: AllotmentPlot['hedges'] = [];
  if (rng.next() < 0.75) {
    const heightM = rng.uniform(0.9, 1.7);
    const gate = rng.uniform(1.2, width - 2.4);
    hedges.push({ from: at(0.2, 0.2), to: at(gate, 0.2), heightM });
    hedges.push({ from: at(gate + 1.2, 0.2), to: at(width - 0.2, 0.2), heightM });
  }
  // The shed: a little behind the middle, to one side, unless a mapped building is the plot's.
  const sheds: AllotmentShed[] = [];
  const shedW = rng.uniform(2.6, 4.6);
  const shedD = Math.min(rng.uniform(2.4, 4.4), allotmentSize.shedM2 / shedW);
  const left = rng.next() < 0.5;
  const shedA = left ? 1 + shedW / 2 : width - 1 - shedW / 2;
  const shedB = depth * rng.uniform(0.42, 0.7);
  const hasShed = !mappedShed && rng.next() < 0.93;
  if (hasShed) {
    const roof = weighted(rng, roofWeights);
    sheds.push({
      pos: at(shedA, shedB),
      angle: axis,
      widthM: shedW,
      depthM: shedD,
      wallM: rng.uniform(2, 2.4),
      roofM: rng.uniform(0.35, 0.9),
      walls: shedWalls[Math.floor(rng.next() * shedWalls.length)]!,
      roof: shedRoofs[roof]!,
      greenhouse: false,
      porchM: rng.next() < 0.45 ? rng.uniform(1, 2) : 0,
      facing,
    });
  }
  // Beds: in front of the shed and behind it, across the plot but for a lawn edge; some plots
  // are mostly lawn.
  const beds: Vec2[][] = [];
  const share = rng.next() < 0.25 ? 0 : rng.uniform(0.1, 0.38);
  const shedFrom = shedB - shedD / 2 - 1.2,
    shedTo = shedB + shedD / 2 + 1.2;
  const bedAcross = (a0: number, a1: number, b0: number, b1: number) => {
    if (a1 - a0 < 1.5 || b1 - b0 < 1.2) return;
    beds.push(rect(a0, b0, a1, b1));
  };
  if (share > 0) {
    let want = share * width * depth;
    const runs: [number, number][] = [
      [1.8, shedFrom],
      [shedTo, depth - 1],
    ];
    for (const [from, to] of rng.next() < 0.5 ? runs : runs.reverse()) {
      if (want <= 0 || to - from < 1.5) continue;
      // Across the plot, or on one side of it beside a strip of lawn.
      const half = rng.next() < 0.45;
      const left = rng.next() < 0.5;
      const a0 = half && !left ? width * rng.uniform(0.4, 0.55) : rng.uniform(0.6, 1.4),
        a1 = half && left ? width * rng.uniform(0.45, 0.6) : width - rng.uniform(0.6, 1.4);
      const length = Math.min(to - from, want / (a1 - a0));
      // One bed, or two with a path between where it is long.
      if (length > 6) {
        const half = (length - 0.6) / 2;
        bedAcross(a0, a1, from, from + half);
        bedAcross(a0, a1, from + half + 0.6, from + length);
      } else bedAcross(a0, a1, from, from + length);
      want -= length * (a1 - a0);
    }
  }
  // A greenhouse now and then, beside the shed's other side.
  if (hasShed && rng.next() < 0.14) {
    const w = rng.uniform(2, 3),
      d = rng.uniform(2.5, 3.5);
    const a = left ? width - 1 - w / 2 : 1 + w / 2;
    sheds.push({
      pos: at(a, shedB),
      angle: axis,
      widthM: w,
      depthM: d,
      wallM: 1.8,
      roofM: 0.6,
      walls: 0xdfe8e4,
      roof: 0xdfe8e4,
      greenhouse: true,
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
        Math.max(shed.widthM, shed.depthM) / 2 + margin
      );
    });
  const trees: Vec2[] = [];
  const want = Math.floor(rng.uniform(1, 5.5));
  for (let tries = 0; trees.length < want && tries < 20; tries++) {
    const a = rng.uniform(1.8, width - 1.8),
      b = rng.uniform(2.5, depth - 1.8);
    if (onBed(a, b, 0.5) || nearShed(a, b, 2)) continue;
    const p = at(a, b);
    if (trees.some((t) => Math.hypot(t.x - p.x, t.y - p.y) < 3.5)) continue;
    trees.push(p);
  }
  const bushes: Vec2[] = [];
  const bushCount = Math.floor(rng.uniform(1, 6));
  for (let i = 0; i < bushCount; i++) {
    const side = rng.next() < 0.5 ? 0.7 : width - 0.7;
    const b = rng.uniform(2, depth - 1);
    if (nearShed(side, b, 0.8) || onBed(side, b, 0.2)) continue;
    bushes.push(at(side, b));
  }
  return { ring, beds, sheds, hedges, trees, bushes };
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
  for (const layout of allotmentLayouts(source).values())
    for (const plot of layout.plots) {
      areas.push({ kind: 'area', class: 'green', sub: 'allotments:plot', rings: [plot.ring] });
      for (const bed of plot.beds)
        areas.push({ kind: 'area', class: 'green', sub: 'allotments:bed', rings: [bed] });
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
            heightM: shed.wallM + shed.roofM,
          });
        }
    }
  return areas;
}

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
