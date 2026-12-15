import Flatbush from 'flatbush';
import { earcut } from 'pixi.js';
import {
  areaD,
  booleanOpD,
  Clipper64,
  ClipType,
  EndType,
  FillRule,
  inflatePathsD,
  JoinType,
  PathType,
  ReuseableDataContainer64,
  scalePaths64,
  type Paths64,
} from 'clipper2-ts';
import {
  distance,
  cumulativeLengths,
  headingAtDistance,
  pointAtDistance,
  pointInPolygon,
  segmentIntersection,
} from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity, CWalkLink } from '../network';
import { cityGrades } from './grades';
import type { CityGeometry } from './types';

export interface WalkShape {
  link: CWalkLink;
  layer: number;
  sidewalk: boolean;
  polygons: Vec2[][];
  hatches: Vec2[][];
}
const positive = (ring: Vec2[]) => (areaD(ring) < 0 ? [...ring].reverse() : ring);
/** TASK-261: the outer wedge of a round join at `p`, where a strip of half width `radius` arriving
 * from `q` meets one leaving towards `r`; none when they run straight on within a degree. Arc
 * steps of at most 30 degrees keep it within 4% of the radius of the circle. */
function joinWedge(q: Vec2, p: Vec2, r: Vec2, radius: number): Vec2[] | undefined {
  const a = Math.atan2(p.y - q.y, p.x - q.x);
  let turn = Math.atan2(r.y - p.y, r.x - p.x) - a;
  turn = Math.atan2(Math.sin(turn), Math.cos(turn));
  if (Math.abs(turn) < Math.PI / 180) return undefined;
  // The outer side is opposite the turn; its normal swings by the turn across the gap.
  const from = a - Math.sign(turn) * (Math.PI / 2);
  const steps = Math.ceil(Math.abs(turn) / (Math.PI / 6));
  const ring = [p];
  for (let k = 0; k <= steps; k++) {
    const angle = from + (turn * k) / steps;
    ring.push({ x: p.x + radius * Math.cos(angle), y: p.y + radius * Math.sin(angle) });
  }
  return positive(ring);
}
/** One paving footprint for both renderers, with building holes and same-grade asphalt removed. */
const walkShapes = new WeakMap<
  CompiledCity,
  { features: unknown; links: CompiledCity['walk']['links']; shapes: WalkShape[] }
>();

/** TASK-198: computed once per city for both views (the 3D build would repeat the 2D one). */
export function walkGeometry(city: CompiledCity, source?: CityGeometry): WalkShape[] {
  const steps = walkGeometrySteps(city, source);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** `walkGeometry` a piece at a time (render3d/steps.ts): on a large place the shapes took 2.7 s
 * of the 3D build in one task (TASK-523). */
export function* walkGeometrySteps(
  city: CompiledCity,
  source?: CityGeometry,
): Generator<undefined, WalkShape[], unknown> {
  const features = source?.context?.features;
  const cached = walkShapes.get(city);
  if (cached && cached.features === features && cached.links === city.walk.links)
    return cached.shapes;
  const shapes = yield* buildWalkGeometry(city, source);
  walkShapes.set(city, { features, links: city.walk.links, shapes });
  walkObstacles.delete(city);
  return shapes;
}

/** TASK-523: the whole walk's shapes if they are made already (`walkGeometrySteps`). */
export function cachedWalkGeometry(
  city: CompiledCity,
  source?: CityGeometry,
): WalkShape[] | undefined {
  const cached = walkShapes.get(city);
  return cached && cached.features === source?.context?.features && cached.links === city.walk.links
    ? cached.shapes
    : undefined;
}

/** TASK-523: the shapes of `links` alone (a few footbridge decks), as `walkGeometrySteps` makes
 * them but clipped only by the obstacles near them, so in another order (the same paving); not
 * cached. A link the walk does not draw, or whose shape clips away, has none. */
export function* walkShapesOfSteps(
  city: CompiledCity,
  source: CityGeometry | undefined,
  links: readonly CWalkLink[],
): Generator<undefined, WalkShape[], unknown> {
  if (!links.length) return [];
  return yield* buildWalkGeometry(city, source, new Set(links));
}

/** TASK-523 (Phase E): the whole walk's shapes, each to `visit` as it is made and none kept, in
 * `walkGeometrySteps`' order (the cached ones when they are made already): the 3D's whole walk,
 * built beside a finished scene, holds one link's shape at a time instead of all of them. */
export function* walkShapesEachSteps(
  city: CompiledCity,
  source: CityGeometry | undefined,
  visit: (shape: WalkShape) => void,
): Generator<undefined, void, unknown> {
  const cached = cachedWalkGeometry(city, source);
  if (cached) {
    for (const [i, shape] of cached.entries()) {
      if (i % 64 === 63) yield;
      visit(shape);
    }
    return;
  }
  yield* buildWalkGeometry(city, source, undefined, visit);
}

/** TASK-523: drops a city's cached walk shapes (a large map's 2D keeps them only as drawn). */
export function forgetWalkGeometry(city: CompiledCity): void {
  walkShapes.delete(city);
  walkObstacles.delete(city);
}

/** TASK-523: a walk link's paving stays within this of its line: its widest half (1.5 m) and a
 * metre to spare (`walkReach`). */
export const WALK_PAVING_REACH_M = 2.5;

/** Whether a ring's box meets the box round the walk's links, grown by a walk's widest half
 * (and a metre to spare). */
function walkReach(city: CompiledCity): (ring: readonly Vec2[]) => boolean {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const link of city.walk.links)
    for (const p of link.line) {
      if (p.x < x0) x0 = p.x;
      if (p.y < y0) y0 = p.y;
      if (p.x > x1) x1 = p.x;
      if (p.y > y1) y1 = p.y;
    }
  const m = WALK_PAVING_REACH_M;
  return (ring) => {
    let a = Infinity,
      b = Infinity,
      c = -Infinity,
      d = -Infinity;
    for (const p of ring) {
      if (p.x < a) a = p.x;
      if (p.y < b) b = p.y;
      if (p.x > c) c = p.x;
      if (p.y > d) d = p.y;
    }
    return a <= x1 + m && c >= x0 - m && b <= y1 + m && d >= y0 - m;
  };
}

/** TASK-523: what clips the walk's paving (roads, junctions, buildings), indexed; kept while only
 * some links' shapes are made (`walkShapesOfSteps`), so each is clipped as in the whole walk, by
 * the same obstacles in the same order, until the whole walk's shapes are made. */
const walkObstacles = new WeakMap<
  CompiledCity,
  {
    features: unknown;
    links: CompiledCity['walk']['links'];
    obstacles: { rings: Vec2[][]; layer: number; building: boolean }[];
    tree: Flatbush;
    clipData: (ReuseableDataContainer64 | undefined)[];
  }
>();

/** The box of `points`, as Flatbush takes it. */
function box(points: readonly Vec2[]) {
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
  return [x0, y0, x1, y1] as const;
}

function* walkObstaclesSteps(city: CompiledCity, source?: CityGeometry) {
  const features = source?.context?.features;
  const cached = walkObstacles.get(city);
  if (cached && cached.features === features && cached.links === city.walk.links) return cached;
  const { roadGrades, nodeGrades } = cityGrades(city);
  yield;
  // TASK-523: a place compiled by detail has its walk only in the detail area; an obstacle beyond
  // the walk's extent clips nothing, so only those near it are copied and indexed.
  const near = city.detail ? walkReach(city) : () => true;
  const obstacles: { rings: Vec2[][]; layer: number; building: boolean }[] = [];
  let done = 0;
  for (const r of city.roads) {
    if (++done % 2048 === 0) yield;
    if (near(r.surface))
      obstacles.push({ rings: [positive(r.surface)], layer: roadGrades[r.idx]!, building: false });
  }
  for (const n of city.nodes) {
    if (++done % 2048 === 0) yield;
    if (n.outline.length && near(n.outline))
      obstacles.push({ rings: [positive(n.outline)], layer: nodeGrades[n.idx]!, building: false });
  }
  for (const f of source?.context?.features ?? []) {
    if (++done % 2048 === 0) yield;
    if (f.kind === 'area' && f.class === 'building' && near(f.rings[0]!))
      obstacles.push({
        rings: [positive(f.rings[0]!), ...f.rings.slice(1).map((r) => [...positive(r)].reverse())],
        layer: 0,
        building: true,
      });
  }
  yield;
  const tree = new Flatbush(Math.max(1, obstacles.length));
  for (const o of obstacles) tree.add(...box(o.rings[0]!));
  if (!obstacles.length) tree.add(0, 0, 0, 0);
  tree.finish();
  const clipData: (ReuseableDataContainer64 | undefined)[] = [];
  const built = { features, links: city.walk.links, obstacles, tree, clipData };
  walkObstacles.set(city, built);
  return built;
}

function* buildWalkGeometry(
  city: CompiledCity,
  source?: CityGeometry,
  /** TASK-523: only these links (`walkShapesOfSteps`). */
  only?: ReadonlySet<CWalkLink>,
  /** TASK-523: each shape as it is made, instead of in the list returned (`walkShapesEachSteps`). */
  visit?: (shape: WalkShape) => void,
): Generator<undefined, WalkShape[], unknown> {
  const { obstacles, tree, clipData } = yield* walkObstaclesSteps(city, source);
  let done = 0;
  const scale = 1000;
  const invScale = 1 / scale;
  const shapes: WalkShape[] = [];
  const drawn = (link: CWalkLink) =>
    link.kind !== 'access' && link.kind !== 'crossing' && link.kind !== 'living_street';
  for (const link of city.walk.links) {
    if (!drawn(link) || (only && !only.has(link))) continue;
    if (++done % 16 === 0) yield;
    const sidewalk = link.kind === 'sidewalk' || link.kind === 'corner';
    const width = sidewalk ? 2 : Math.min(link.widthM, 3);
    let rings = inflatePathsD([link.line], width / 2, JoinType.Round, EndType.Butt, 2, 3);
    if (!rings.length) continue;
    // TASK-261: every OSM segment is its own link, so a curved walk is a chain of butt-ended
    // strips whose outer corners left notches along curves and radial wedges round tight ends
    // (owner's bug 3). Where another drawn link continues at an angle, a round join's wedge on
    // the outer side of the bend closes the notch; dead ends stay square.
    let joined = false;
    for (const end of [false, true]) {
      const node = end ? link.to : link.from;
      const p = end ? link.line.at(-1)! : link.line[0]!;
      const q = end ? link.line.at(-2)! : link.line[1]!;
      for (const i of city.walk.nodes[node]!.links) {
        const other = city.walk.links[i]!;
        if (i === link.idx || !drawn(other)) continue;
        const wedge = joinWedge(
          q,
          p,
          other.from === node ? other.line[1]! : other.line.at(-2)!,
          width / 2,
        );
        if (wedge) {
          rings.push(wedge);
          joined = true;
        }
      }
    }
    const clips = tree.search(...box(rings.flat())).filter((i) => {
      const o = obstacles[i];
      return o && (o.layer === link.layer || (o.building && link.layer === 0));
    });
    // The same road or building clips many links. Reuse its quantized vertices and local minima
    // while keeping each link's original obstacle order and millimetre scale.
    if (clips.length) {
      const clipper = new Clipper64();
      clipper.addSubject(scalePaths64(rings, scale));
      for (const i of clips) {
        let data = clipData[i];
        if (!data) {
          data = new ReuseableDataContainer64();
          data.addPaths(scalePaths64(obstacles[i]!.rings, scale), PathType.Clip, false);
          clipData[i] = data;
        }
        clipper.addReuseableData(data);
      }
      const solution: Paths64 = [];
      rings = clipper.execute(ClipType.Difference, FillRule.NonZero, solution)
        ? solution.map((path) =>
            path.map((p) => ({ x: p.x * invScale, y: p.y * invScale, z: p.z || 0 })),
          )
        : [];
    } else if (joined) rings = booleanOpD(ClipType.Union, rings, null, FillRule.NonZero, 3);
    // Millimetre clipping can leave collinear slivers too small to triangulate or display.
    rings = rings.filter((ring) => Math.abs(areaD(ring)) > 0.005);
    if (!rings.length) continue;
    const polygons = rings
      .filter((r) => areaD(r) > 0)
      .flatMap((outer) => {
        const holes = rings.filter(
          (r) => areaD(r) < 0 && pointInPolygon(r[0]!, [...outer, outer[0]!]),
        );
        const points = [...outer, ...holes.flat()],
          starts: number[] = [];
        let offset = outer.length;
        for (const hole of holes) {
          starts.push(offset);
          offset += hole.length;
        }
        const indices = earcut(
          points.flatMap((p) => [p.x, p.y]),
          starts,
          2,
        );
        if (!indices.length) throw new Error(`Cannot triangulate walk link ${link.id}`);
        return Array.from({ length: indices.length / 3 }, (_, i) => [
          points[indices[i * 3]!]!,
          points[indices[i * 3 + 1]!]!,
          points[indices[i * 3 + 2]!]!,
        ]);
      });
    const hatches: Vec2[][] = [];
    if (link.kind === 'steps') {
      const lengths = cumulativeLengths(link.line);
      for (let s = 0.5; s < link.lengthM; s += 0.6) {
        const p = pointAtDistance(link.line, lengths, s),
          a = headingAtDistance(link.line, lengths, s);
        const line = [-width * 0.4, width * 0.4].map((d) => ({
          x: p.x - Math.sin(a) * d,
          y: p.y + Math.cos(a) * d,
        }));
        const a0 = line[0]!,
          b0 = line[1]!,
          cuts = [0, 1];
        for (const ring of rings)
          for (let i = 0; i < ring.length; i++) {
            const hit = segmentIntersection(a0, b0, ring[i]!, ring[(i + 1) % ring.length]!);
            if (hit) cuts.push(distance(a0, hit) / distance(a0, b0));
          }
        cuts.sort((a, b) => a - b);
        const at = (t: number) => ({ x: a0.x + (b0.x - a0.x) * t, y: a0.y + (b0.y - a0.y) * t });
        for (let i = 1; i < cuts.length; i++) {
          const lo = cuts[i - 1]!,
            hi = cuts[i]!;
          if (hi - lo < 1e-6) continue;
          const mid = at((lo + hi) / 2);
          if (rings.filter((r) => pointInPolygon(mid, [...r, r[0]!], 0)).length % 2)
            hatches.push([at(lo), at(hi)]);
        }
      }
    }
    const shape = { link, layer: link.layer, sidewalk, polygons, hatches };
    if (visit) visit(shape);
    else shapes.push(shape);
  }
  return shapes;
}
