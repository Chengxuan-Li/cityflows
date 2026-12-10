import {
  cumulativeLengths,
  headingAtDistance,
  pointAtDistance,
  nearestOnPolyline,
  pointInPolygon,
  polylineCrossings,
  polylineNearest,
  segmentDistance,
  type NearestOnPolyline,
} from '../geo/polyline';
import Flatbush from 'flatbush';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity, CRoad, CWalkLink } from '../network';
import { gradeProfiles, profileAt, profileHeightAt, type RoadProfile } from '../network/heights';
import { navigationClearanceM } from '../network/navigation';
import {
  railGrade,
  railHeightAt,
  trackGrade,
  type RailGraph,
  type RailHeights,
} from '../network/rail';
import { STOP_BACK_M } from '../network/stops';
import type { ContextFeature } from '../schema';
import { waterwayWidthM } from '../render/style';
import type { CityGeometry } from '../render/types';
import { MinHeap } from '../routing/heap';
import { isFootbridge } from './footbridges';
import { createTerrain } from './terrain';
import { walkLevels } from './walk';

const nearest = new WeakMap<readonly Vec2[], (p: Vec2) => NearestOnPolyline>();

/** `roadStation` of `network/heights`, the station on `road`'s reference line abreast of `point`,
 * to the bit, from an index of the line built on first use (TASK-278: the walk network's height
 * lookups on Sindelfingen's A 81 ramps were 3.4 s of its 3D build in TASK-266's profile). */
export function roadStation(road: CRoad, point: Vec2): number {
  let find = nearest.get(road.reference);
  if (!find) nearest.set(road.reference, (find = polylineNearest(road.reference)));
  return find(point).along - road.stations[0]!;
}

/** TASK-278: `height` once per distinct point. A shape's triangles split to 2 m on a ramp share
 * most of their corners (Sindelfingen: 1.22 million lookups at about 0.26 million points). */
export function once(height: (p: Vec2) => number) {
  // By x, the points' y and height pairs: a row seldom holds more than one point (TASK-357: a
  // short array per x rather than a map).
  const known = new Map<number, number[]>();
  return (p: Vec2) => {
    const row = known.get(p.x);
    if (row) for (let i = 0; i < row.length; i += 2) if (row[i] === p.y) return row[i + 1]!;
    const z = height(p);
    if (row) row.push(p.y, z);
    else known.set(p.x, [p.y, z]);
    return z;
  };
}

export interface RoadHeight extends RoadProfile {
  ground?: (s: number) => number;
  crossfall?: (s: number, p: Vec2) => number;
  /** TASK-514: a level road at grade on terrain lies on the ground's own surface, which its
   * station, ground and crossfall reproduce (to the last bit or so) at far greater cost. */
  surface?: (p: Vec2) => number;
  /** TASK-515: the surface raised over a waterway (`raiseOverWaterways`), sampled at even
   * stations from 0 to the length, about `liftStepM` apart; the grade profile still holds where it
   * is higher. */
  lift?: Float64Array;
}

/** The surface's height above the ground at station `s`: the grade profile, or its lift. */
export function gradeAt(road: RoadHeight, s: number): number {
  const grade = profileHeightAt(road, s),
    lift = road.lift;
  if (!lift) return grade;
  const x = (Math.max(0, Math.min(road.lengthM, s)) / road.lengthM) * (lift.length - 1);
  const i = Math.min(lift.length - 2, Math.floor(x));
  return Math.max(grade, lift[i]! + (lift[i + 1]! - lift[i]!) * (x - i));
}

/** A surface above the ground somewhere along the road: a deck, a ramp or a lift. */
export const raisedRoad = (road: RoadHeight) =>
  Math.max(road.fromM, road.toM, road.deckM) > 0 || !!road.lift;

export function heightAt(road: RoadHeight, s: number): number {
  const grade = gradeAt(road, s);
  return road.ground ? road.ground(s) + grade : grade;
}

/** A road at grade with no terrain under it: its surface is 0 at every station. */
export function levelRoad(road: RoadHeight): boolean {
  return (
    !road.ground &&
    !road.lift &&
    !road.deckM &&
    !road.fromM &&
    !road.toM &&
    !road.fromSlope &&
    !road.toSlope &&
    road.lengthM > 0
  );
}

/** The surface height of `road` abreast of `p`, with the terrain's crossfall. TASK-206: on a level
 * road the station search (a nearest point on the reference line, half of Freiburg's 3D build) is
 * skipped; the height is the 0 it would give. */
export function roadSurfaceAt(road: CRoad, height: RoadHeight, p: Vec2): number {
  if (levelRoad(height)) return 0;
  if (height.surface) return height.surface(p);
  const s = roadStation(road, p);
  return heightAt(height, s) + (height.crossfall?.(s, p) ?? 0);
}

export function heightSlopeAt(road: RoadHeight, s: number): number {
  if (s < 0 || s > road.lengthM) return 0;
  const a = Math.max(0, s - 0.1),
    b = Math.min(road.lengthM, s + 0.1);
  const ground = road.ground ? (road.ground(b) - road.ground(a)) / (b - a) : 0;
  if (road.lift) return ground + (gradeAt(road, b) - gradeAt(road, a)) / (b - a);
  const { fromM, toM, fromSlope, toSlope, lengthM, t } = profileAt(road, s);
  return (
    ground +
    ((toM - fromM) * 6 * t * (1 - t)) / lengthM +
    fromSlope * (1 - t) * (1 - 3 * t) +
    toSlope * t * (3 * t - 2)
  );
}

export function cityHeights(city: CompiledCity, source: CityGeometry) {
  const profiles = gradeProfiles(city);
  const nodeGrades = city.nodes.map((n) => n.grade),
    roadGrades = city.roads.map((r) => r.grade);
  const nodes = profiles.nodes.slice();
  const roads = profiles.roads.map((road): RoadHeight => ({ ...road }));
  const walks: (Float64Array | undefined)[] = [];
  const clearance = raiseOverWaterways(city, source.context?.features ?? [], roads, nodes, walks);
  const terrain = createTerrain(source.terrain, source.context?.features);
  if (source.terrain) {
    for (const road of city.roads) {
      const height = roads[road.idx]!;
      const cumulative = cumulativeLengths(road.reference);
      const at = (s: number) => {
        const p = pointAtDistance(road.reference, cumulative, s + road.stations[0]!);
        return terrain.groundAt(p.x, p.y);
      };
      const fromNode = city.nodes[road.from]!,
        toNode = city.nodes[road.to]!;
      const from = nodeGrades[road.from] ? terrain.groundAt(fromNode.pos.x, fromNode.pos.y) : at(0);
      const to = nodeGrades[road.to]
        ? terrain.groundAt(toNode.pos.x, toNode.pos.y)
        : at(height.lengthM);
      const linear = (s: number) =>
        from + (to - from) * Math.max(0, Math.min(1, s / height.lengthM));
      const amplitude = Math.max(
        Math.abs(height.deckM),
        Math.abs(height.fromM),
        Math.abs(height.toM),
        ...(height.lift ?? []),
      );
      const blend = (s: number) =>
        amplitude ? Math.min(1, Math.abs(gradeAt(height, s)) / amplitude) : 0;
      const level = levelRoad(height);
      height.ground = amplitude ? (s) => at(s) * (1 - blend(s)) + linear(s) * blend(s) : at;
      if (roadGrades[road.idx] === 0) {
        height.crossfall = (s, p) => (terrain.surfaceAt(p.x, p.y) - at(s)) * (1 - blend(s));
        if (level) height.surface = (p) => terrain.surfaceAt(p.x, p.y);
      }
    }
    for (const node of city.nodes) nodes[node.idx]! += terrain.groundAt(node.pos.x, node.pos.y);
  }
  return { nodes, roads, terrain, nodeGrades, clearance, walks };
}

/** Apply the road's transverse terrain slope, or the ground junction's local surface. */
export function terrainVehicleOffset(
  city: CompiledCity,
  heights: ReturnType<typeof cityHeights>,
  segment: number,
  point: Vec2,
) {
  if (!heights.terrain.grid) return 0;
  if (segment >= 0) {
    const road = city.roads[city.lanes[segment]!.road]!;
    return heights.roads[road.idx]!.crossfall?.(roadStation(road, point), point) ?? 0;
  }
  const node = city.nodes[city.movements[-segment - 1]!.node]!;
  return heights.nodeGrades[node.idx] === 0
    ? heights.terrain.surfaceAt(point.x, point.y) - heights.terrain.groundAt(node.pos.x, node.pos.y)
    : 0;
}

export interface RailClearanceFloor {
  p: Vec2;
  layer: number;
  height: number;
}

/** How far the rail structures' height sheet reaches from a track's centerline (`heightField`
 * in rail.ts): past the widest gap between beds that a deck or embankment closes (5 m, plus the
 * beds' halves) and the 1.5 m over which a track's weight fades. */
export const railSheetReachM = 10;

/** A render-only lower envelope, falling away from each clearance floor at the rail's grade
 * limit. It joins at rail nodes and follows nearby parallel beds on the same layer. The network
 * profile (including its pins and its copy used in 2D) is left intact. */
export function raiseRailProfiles(
  graph: RailGraph,
  base: RailHeights,
  floors: readonly RailClearanceFloor[],
  sharedRoadDecks: ReadonlySet<number>,
  atPavement: (t: RailGraph['tracks'][number], p: Vec2, h: number) => boolean,
): RailHeights {
  if (!floors.length) return base;
  const samples: { track: number; p: Vec2; s: number; heading: number }[] = [];
  const starts: number[] = [],
    steps: number[] = [],
    counts: number[] = [];
  for (const t of graph.tracks) {
    starts[t.idx] = samples.length;
    const usable =
      !sharedRoadDecks.has(t.idx) &&
      (base.grades[t.idx] === 'bridge' ||
        (base.grades[t.idx] === 'ground' &&
          !(t.kind === 'tram' && (t.form ?? 'embedded') === 'embedded')));
    const n = usable ? Math.max(1, Math.ceil(t.lengthM / railGrade.stepM)) : -1;
    counts[t.idx] = n;
    const step = (steps[t.idx] = t.lengthM / n);
    for (let i = 0; i <= n; i++) {
      const s = i * step;
      samples.push({
        track: t.idx,
        s,
        p: pointAtDistance(t.line, t.cumulative, s),
        heading: headingAtDistance(t.line, t.cumulative, s),
      });
    }
  }
  const spatial = new Flatbush(samples.length);
  for (const { p } of samples) spatial.add(p.x, p.y, p.x, p.y);
  spatial.finish();
  const near = (p: Vec2, r: number) => spatial.search(p.x - r, p.y - r, p.x + r, p.y + r);
  const pinned = (node: RailGraph['nodes'][number]) =>
    node.kind === 'level_crossing' ||
    node.tracks.some((i) => counts[i]! < 0) ||
    (node.tracks.length === 1 && node.layer === 0 && !node.boundary);
  const fixed = new Set<number>();
  for (const crossing of graph.facilities ?? [])
    for (const { track, fromM, toM } of crossing.railSpans ?? []) {
      if (counts[track]! < 0) continue;
      const start = starts[track]!,
        step = steps[track]!;
      for (
        let i = Math.max(0, Math.floor(fromM / step));
        i <= Math.min(counts[track]!, Math.ceil(toM / step));
        i++
      )
        fixed.add(start + i);
    }
  const trackById = new Map(graph.tracks.map((t) => [t.id, t]));
  for (const platform of graph.platforms)
    for (const id of platform.tracks) {
      const t = trackById.get(id);
      if (!t || base.grades[t.idx] !== 'ground' || counts[t.idx]! < 0) continue;
      const shape = platform.shape;
      const line =
        shape.kind === 'polygon' ? shape.ring : shape.kind === 'line' ? shape.line : [shape.pos];
      const find = polylineNearest(t.line);
      const along = line.map((p) => find(p).along);
      const start = starts[t.idx]!,
        step = steps[t.idx]!;
      for (
        let i = Math.max(0, Math.ceil((Math.min(...along) - 5) / step));
        i <= Math.min(counts[t.idx]!, (Math.max(...along) + 5) / step);
        i++
      )
        fixed.add(start + i);
    }
  const original = Float64Array.from(samples, ({ track, s }) =>
    railHeightAt(base, graph.tracks[track]!, s),
  );
  const floor = new Float64Array(samples.length).fill(-Infinity);
  const anchors = new Set<number>();
  const heap = new MinHeap();
  const lift = (i: number, height: number) => {
    if (height <= floor[i]! || height <= original[i]! || anchors.has(i)) return;
    const { track, p } = samples[i]!;
    const t = graph.tracks[track]!;
    const endpoint =
      i === starts[track]
        ? graph.nodes[t.fromNode]
        : i === starts[track]! + counts[track]!
          ? graph.nodes[t.toNode]
          : undefined;
    if (
      fixed.has(i) ||
      (endpoint && pinned(endpoint)) ||
      (base.grades[track] === 'ground' && atPavement(t, p, original[i]!))
    ) {
      anchors.add(i);
      return;
    }
    floor[i] = height;
    heap.push(i, -height);
  };
  // The deck sheet blends samples up to `railSheetReachM` away. Include their interpolation
  // neighbours.
  const reach = railSheetReachM + railGrade.stepM;
  for (const { p, height, layer } of floors)
    for (const i of near(p, reach)) {
      const q = samples[i]!;
      const t = graph.tracks[q.track]!;
      if (
        t.layer === layer &&
        (base.grades[t.idx] === 'bridge' || original[i]! > 0.2) &&
        Math.hypot(q.p.x - p.x, q.p.y - p.y) <= reach
      )
        lift(i, height);
    }
  const parallel = Math.cos(Math.PI / 6);
  const ties = new Map<number, { i: number; d: number }>();
  const neighbors = (i: number, visit: (j: number, cost: number) => void) => {
    const a = samples[i]!,
      t = graph.tracks[a.track]!,
      start = starts[t.idx]!,
      end = start + counts[t.idx]!,
      cost = steps[t.idx]! * railGrade.maxGrade(t.kind);
    if (i > start) visit(i - 1, cost);
    if (i < end) visit(i + 1, cost);
    if (i === start || i === end) {
      const node = i === start ? t.fromNode : t.toNode;
      for (const j of graph.nodes[node]!.tracks)
        if (counts[j]! >= 0)
          visit(starts[j]! + (graph.tracks[j]!.fromNode === node ? 0 : counts[j]!), 0);
    }
    ties.clear();
    const shared = railGrade.sharedBedM;
    for (const j of near(a.p, shared + railGrade.stepM / 2)) {
      const b = samples[j]!;
      if (b.track === a.track || graph.tracks[b.track]!.layer !== t.layer) continue;
      const dx = a.p.x - b.p.x,
        dy = a.p.y - b.p.y,
        ux = Math.cos(b.heading),
        uy = Math.sin(b.heading),
        along = dx * ux + dy * uy,
        d = dx * dx + dy * dy;
      if (
        d >= (ties.get(b.track)?.d ?? Infinity) ||
        Math.abs(dx * uy - dy * ux) >= shared ||
        b.s + along < 0 ||
        b.s + along > graph.tracks[b.track]!.lengthM ||
        Math.abs(Math.cos(a.heading - b.heading)) < parallel
      )
        continue;
      ties.set(b.track, { i: j, d });
    }
    for (const { i: j } of ties.values()) visit(j, 0);
  };
  for (let i = heap.pop(); i !== undefined; i = heap.pop()) {
    const h = -heap.cost;
    if (h === floor[i]) neighbors(i, (j, cost) => lift(j, h - cost));
  }
  // Propagate the cap from a fixed surface or portal back into the raised profile. A low
  // crossing near an anchor may have too little room for the ramp; keep the gradient there.
  for (const i of anchors) heap.push(i, original[i]!);
  for (let i = heap.pop(); i !== undefined; i = heap.pop()) {
    const h = heap.cost;
    if (h !== Math.max(original[i]!, floor[i]!)) continue;
    neighbors(i, (j, cost) => {
      const cap = Math.max(original[j]!, h + cost);
      if (cap >= floor[j]!) return;
      floor[j] = cap;
      heap.push(j, cap);
    });
  }
  const profiles = graph.tracks.map((t) => {
    const start = starts[t.idx]!,
      count = counts[t.idx]!;
    if (count < 0 || !floor.subarray(start, start + count + 1).some(Number.isFinite))
      return base.profiles[t.idx]!;
    return Float64Array.from(floor.subarray(start, start + count + 1), (h, i) =>
      Math.max(h, original[start + i]!),
    );
  });
  return { ...base, profiles };
}

/**
 * TASK-515: the steepest ramp a road bridge is re-graded to when it rises over a waterway: the
 * permitted relaxation of DMRB CD 109 (Highway link design, revision 1) Table 5.1, which clause 5.1
 * says shall not be exceeded: 4% on motorways, 8% on all-purpose roads (their desirable maximum is 3%,
 * and 4% or 6%). The rise is fitted into ground that is already built up, so the relaxation applies.
 */
export const roadRampGrade = (road: Pick<CRoad, 'roadClass'>) =>
  road.roadClass === 'motorway' ? 0.04 : 0.08;
/**
 * TASK-515: the steepest ramp a footway is re-graded to: 6%, the most DIN 18040 allows a
 * barrier-free ramp in public space (DIN 18040-3 asks at most 3% of a footway, up to 6% with rest
 * landings). A road bridge that carries footways ramps at this grade too, so the two stay level.
 */
export const footwayRampGrade = 0.06;
/**
 * TASK-515: a separately mapped path is a road bridge's footway when it crosses the same waterway
 * within this much of the carriageway's drawn edge, plus its own width (it may be mapped on its far
 * edge, or past a verge): a pavement, the 2.5 m `stairEnds` also takes.
 */
export const sidewalkM = 2.5;
/** ...and runs within 15 degrees of the road there. */
const besideSin = Math.sin((15 * Math.PI) / 180);
/**
 * TASK-515: two carriageways crossing the same water within 15 degrees and this far apart (edge to
 * edge) are one bridge: a dual road's central reserve, its hard strips and a footway between. The
 * bundled dual bridges are 2.7 to 8.3 m apart; the nearest separate bridge is 22.9 m off.
 */
export const carriagewayGapM = 10;
/** The road deck's depth under its surface, as drawn (`geometry.ts`) and as `levelClearanceM` assumes. */
export const roadDeckM = 0.8;
export const liftStepM = 1;

/** What holds a road or a footway at its grade profile: a junction or the end of the mapped way, a
 * bus stop, a place's entrance, rail on or over it, a road or a footbridge over it, or a tunnel. */
export type LiftPin =
  'junction' | 'end' | 'stop' | 'entrance' | 'rail' | 'overpass' | 'footbridge' | 'tunnel';

export interface WaterwayCrossing {
  road: number;
  /** Station of the crossing (the waterway's centre line), clamped to the road. */
  s: number;
  /** The surface the clearance asks for: the navigation clearance and the deck. */
  needM: number;
  /** The lowest surface over the waterway's drawn width: the grade profile's, and the raised one. */
  baseM: number;
  heightM: number;
  /** The walk links (`city.walk.links`) that are this bridge's footways over the waterway. */
  footways: number[];
  /** Where the clearance is out of reach, on the road or one of its footways: the pin whose ramp
   * bounds it. */
  heldBy?: LiftPin;
}

/**
 * TASK-515: a road bridge's underside clears every open waterway it crosses by the waterway's
 * navigation clearance (`navigationClearanceM`, TASK-509), over the waterway's drawn width. The
 * surface there is raised to `clearance + roadDeckM`, and it falls away along the road at
 * `roadRampGrade` until it meets the grade profile, across continuation nodes onto the approach
 * roads; the raised deck's own crest is re-graded the same way. A pin (`LiftPin`) holds its own
 * height and bounds the rise around it to the same grade: a deck it holds short of the clearance is
 * left as it is and reported, not forced up. The surface is never lowered.
 *
 * The footways mapped beside the road (within `sidewalkM` of it, crossing the same waterway) are
 * the same bridge: they take the same rise, at `footwayRampGrade` along their own links (the road
 * too), with their own pins. The bridge rises as a whole or not at all, so its decks never split.
 *
 * Render only, as the rail's clearance floors (`raiseRailProfiles`): `network/heights.ts`, which the
 * simulation reads to tell levels apart, keeps the grade profile. A raised stretch only gains height
 * over what it already clears (an overpass or a footbridge pins it), so the levels it tells apart
 * are the same. Mutates `roads` (their `lift`), `nodes` and `walks` (the footways' lifts, by walk
 * link, sampled as a road's).
 */
export function raiseOverWaterways(
  city: CompiledCity,
  features: readonly ContextFeature[],
  roads: RoadHeight[],
  nodes: number[],
  walks: (Float64Array | undefined)[] = [],
): WaterwayCrossing[] {
  const waterways = features.filter(
    (f): f is Extract<ContextFeature, { kind: 'line' }> =>
      f.kind === 'line' && f.class === 'waterway',
  );
  if (!waterways.length || !city.roads.some((r) => r.grade >= 1)) return [];
  const box = (line: readonly Vec2[]) =>
    [
      Math.min(...line.map((p) => p.x)),
      Math.min(...line.map((p) => p.y)),
      Math.max(...line.map((p) => p.x)),
      Math.max(...line.map((p) => p.y)),
    ] as const;
  const roadIndex = new Flatbush(city.roads.length);
  for (const r of city.roads) roadIndex.add(...box(r.reference));
  roadIndex.finish();
  const links = city.walk.links;
  const walkIndex = new Flatbush(Math.max(1, links.length));
  for (const l of links) walkIndex.add(...box(l.line));
  if (!links.length) walkIndex.add(0, 0, 0, 0);
  walkIndex.finish();
  const widthOf = (r: CRoad) => r.lanes.reduce((sum, l) => sum + city.lanes[l]!.widthM, 0);
  const levels = walkLevels(city);
  // The walk ways a raised deck can carry: footbridges, not their stairs.
  const liftable = (l: CWalkLink) => l.kind !== 'steps' && isFootbridge(city, l);

  // Ways are elements: road i is element i, walk link j element `R + j`.
  const R = city.roads.length;
  interface Way {
    line: readonly Vec2[];
    start: number;
    lengthM: number;
    from: number;
    to: number;
    base: (s: number) => number;
    layer: number;
    width: number;
    road?: CRoad;
  }
  const walkVertex = new Map<number, number>(),
    walkNodeOf = new Map<number, number>();
  const base: number[] = nodes.slice(),
    pins: (LiftPin | undefined)[] = [],
    owner: number[] = nodes.map(() => -1);
  const at: number[][] = city.nodes.map(() => []);
  for (const r of city.roads) {
    at[r.from]!.push(r.idx);
    at[r.to]!.push(r.idx);
  }
  for (const n of city.nodes) {
    const others = new Set(at[n.idx]!.map((i) => city.roads[i]!.from + city.roads[i]!.to - n.idx));
    pins.push(
      n.grade < 0
        ? 'tunnel'
        : others.size < 2
          ? 'end'
          : n.outline.length ||
              n.control !== 'uncontrolled' ||
              n.group !== undefined ||
              others.size > 2
            ? 'junction'
            : undefined,
    );
  }
  // A walk node carries a lift on when it joins exactly two ways that can take one.
  const vertexOfWalkNode = (n: number) => {
    let v = walkVertex.get(n);
    if (v !== undefined) return v;
    const node = city.walk.nodes[n]!;
    const liftableLinks = node.links.filter((i) => liftable(links[i]!)).length;
    v = base.length;
    base.push(levels[n]! * 5);
    owner.push(-1);
    pins.push(
      node.layer < 0
        ? 'tunnel'
        : node.links.length < 2
          ? 'end'
          : node.links.length > 2 || liftableLinks < 2
            ? 'junction'
            : undefined,
    );
    walkVertex.set(n, v);
    walkNodeOf.set(v, n);
    return v;
  };
  const ways: Way[] = [];
  const way = (e: number): Way => {
    if (ways[e]) return ways[e]!;
    if (e < R) {
      const r = city.roads[e]!,
        height = roads[e]!;
      return (ways[e] = {
        line: r.reference,
        start: r.stations[0]!,
        lengthM: height.lengthM,
        from: r.from,
        to: r.to,
        base: (s) => profileHeightAt(height, s),
        layer: r.grade,
        width: widthOf(r),
        road: r,
      });
    }
    const l = links[e - R]!;
    const profile = {
      lengthM: l.lengthM,
      fromM: levels[l.from]! * 5,
      toM: levels[l.to]! * 5,
      deckM: l.layer * 5,
    };
    return (ways[e] = {
      line: l.line,
      start: 0,
      lengthM: l.lengthM,
      from: vertexOfWalkNode(l.from),
      to: vertexOfWalkNode(l.to),
      base: (s) => profileHeightAt(profile, s),
      layer: l.layer,
      width: l.widthM,
    });
  };

  // Each road crossing's station span on the deck (the waterway's drawn width, along the road),
  // and its footways' spans on theirs.
  interface Span {
    way: number;
    s: number;
    from: number;
    to: number;
  }
  const crossings: (Span & {
    needM: number;
    footways: Span[];
    waterway: number;
    point: Vec2;
    u: number;
  })[] = [];
  const across = (
    line: readonly Vec2[],
    cumulative: Float64Array,
    along: number,
    w: Extract<ContextFeature, { kind: 'line' }>,
    alongW: number,
  ) => {
    const u = headingAtDistance(line, cumulative, along);
    const v = headingAtDistance(w.line, cumulativeLengths(w.line), alongW);
    return { u, half: waterwayWidthM(w) / 2 / Math.max(0.5, Math.abs(Math.sin(u - v))) };
  };
  for (const [k, w] of waterways.entries()) {
    const reach = box(w.line);
    const near = walkIndex
      .search(...reach)
      .filter((j) => j < links.length && links[j]!.layer >= 1 && liftable(links[j]!));
    for (const i of roadIndex.search(...reach).sort((a, b) => a - b)) {
      const r = city.roads[i]!;
      if (r.grade < 1) continue;
      const lengthM = roads[r.idx]!.lengthM,
        ring = [...r.surface, r.surface[0]!];
      for (const hit of polylineCrossings(r.reference, w.line)) {
        const s = Math.max(0, Math.min(lengthM, hit.alongA - r.stations[0]!));
        const { u, half } = across(
          r.reference,
          cumulativeLengths(r.reference),
          hit.alongA,
          w,
          hit.alongB,
        );
        const footways: Span[] = [];
        for (const j of near.sort((a, b) => a - b)) {
          const l = links[j]!;
          for (const h of polylineCrossings(l.line, w.line)) {
            const side = across(l.line, l.cumulative, h.alongA, w, h.alongB);
            const edge = pointInPolygon(h.point, ring) ? 0 : nearestOnPolyline(ring, h.point).away;
            if (Math.abs(Math.sin(side.u - u)) > besideSin || edge > sidewalkM + l.widthM) continue;
            const t = Math.max(0, Math.min(l.lengthM, h.alongA));
            footways.push({
              way: R + j,
              s: t,
              from: Math.max(0, t - side.half),
              to: Math.min(l.lengthM, t + side.half),
            });
          }
        }
        crossings.push({
          way: r.idx,
          s,
          from: Math.max(0, s - half),
          to: Math.min(lengthM, s + half),
          needM: navigationClearanceM(w) + roadDeckM,
          footways,
          waterway: k,
          point: hit.point,
          u,
        });
      }
    }
  }
  if (!crossings.length) return [];
  // Bridges: a road, the other carriageways beside it over the same water (`carriagewayGapM`) and
  // the footways beside any of them.
  const group = new Map<number, number>();
  const find = (e: number): number => {
    const g = group.get(e) ?? e;
    if (g === e) return e;
    const root = find(g);
    group.set(e, root);
    return root;
  };
  const join = (a: number, b: number) => {
    if (find(a) !== find(b)) group.set(find(a), find(b));
  };
  for (const c of crossings) for (const f of c.footways) join(f.way, c.way);
  for (const a of crossings)
    for (const b of crossings) {
      if (a === b || a.waterway !== b.waterway || find(a.way) === find(b.way)) continue;
      const r = city.roads[b.way]!;
      const ring = [...r.surface, r.surface[0]!];
      const gap = pointInPolygon(a.point, ring) ? 0 : nearestOnPolyline(ring, a.point).away;
      if (Math.abs(Math.sin(a.u - b.u)) <= besideSin && gap <= carriagewayGapM) join(a.way, b.way);
    }
  const members = new Map<number, number>();
  for (const c of crossings)
    for (const e of [c.way, ...c.footways.map((f) => f.way)]) members.set(e, find(e));
  const size = new Map<number, number>();
  for (const g of members.values()) size.set(g, (size.get(g) ?? 0) + 1);
  const carried = new Set(crossings.flatMap((c) => (c.footways.length ? [find(c.way)] : [])));
  // A road bridge with footways ramps at theirs, on its approaches too: the cone from its spans
  // keeps that grade.
  const gradeOf = (e: number, footway: boolean) => {
    const r = e < R ? city.roads[e]! : undefined;
    if (!r) return footwayRampGrade;
    return footway ? Math.min(footwayRampGrade, roadRampGrade(r)) : roadRampGrade(r);
  };

  let tracks: Flatbush | undefined, segments: [Vec2, Vec2][];
  const railOn = (p: Vec2, reach: number) => {
    if (!tracks) {
      segments = (city.rail?.tracks ?? [])
        .filter((t) => trackGrade(t) !== 'tunnel')
        .flatMap((t) => t.line.slice(1).map((q, i): [Vec2, Vec2] => [t.line[i]!, q]));
      tracks = new Flatbush(Math.max(1, segments.length));
      for (const [a, b] of segments) tracks.add(...box([a, b]));
      if (!segments.length) tracks.add(0, 0, 0, 0);
      tracks.finish();
    }
    return tracks
      .search(p.x - reach, p.y - reach, p.x + reach, p.y + reach)
      .some((i) => i < segments.length && segmentDistance(p, ...segments[i]!) < reach);
  };
  const sampled: { first: number; count: number; step: number }[] = [];
  const sample = (e: number) => {
    if (sampled[e]) return sampled[e]!;
    const w = way(e),
      r = w.road;
    const count = Math.max(1, Math.ceil(w.lengthM / liftStepM)),
      step = w.lengthM / count;
    const entry = { first: base.length - 1, count, step };
    sampled[e] = entry;
    // Station spans that hold the way: stops and places' entrances on a road, and other roads or
    // footbridges over it.
    const spans: [number, number, LiftPin][] = [];
    if (r) {
      for (const stop of city.transit?.stops ?? [])
        if (stop.lane >= 0 && city.lanes[stop.lane]!.road === r.idx && stop.pos) {
          const s = roadStation(r, stop.pos);
          spans.push([s - STOP_BACK_M, s, 'stop']);
        }
      for (const lane of r.lanes)
        for (const c of city.lanes[lane]!.connectors) {
          const l = city.lanes[lane]!;
          const s = roadStation(
            r,
            pointAtDistance(l.polyline, l.cumulative, city.connectors[c]!.positionM),
          );
          spans.push([s - 3, s + 3, 'entrance']);
        }
    }
    const ends = r ? [r.from, r.to].map((n) => city.nodes[n]!.pos) : [];
    const over = (line: readonly Vec2[], half: number, pin: LiftPin) => {
      for (const hit of polylineCrossings(w.line, line)) {
        // A road that only meets this one at a shared node passes no higher over it.
        if (ends.some((p) => Math.hypot(hit.point.x - p.x, hit.point.y - p.y) < 1)) continue;
        const s = hit.alongA - w.start;
        spans.push([s - half, s + half, pin]);
      }
    };
    for (const i of roadIndex.search(...box(w.line))) {
      const o = city.roads[i]!;
      if (o.grade > w.layer) over(o.reference, widthOf(o) / 2 + 2, 'overpass');
    }
    for (const j of walkIndex.search(...box(w.line))) {
      const l = links[j];
      if (l && R + j !== e && l.layer > w.layer && isFootbridge(city, l))
        over(l.line, l.widthM / 2 + 2, 'footbridge');
    }
    const reach = w.width + 1,
      cumulative = cumulativeLengths(w.line);
    for (let i = 1; i < count; i++) {
      const s = i * step;
      const p = pointAtDistance(w.line, cumulative, s + w.start);
      base.push(w.base(s));
      owner.push(e);
      pins.push(
        w.layer < 0
          ? 'tunnel'
          : (spans.find(([a, b]) => a <= s && s <= b)?.[2] ??
              (railOn(p, reach) ? 'rail' : undefined)),
      );
    }
    return entry;
  };
  const vertex = (e: number, i: number) => {
    const { first, count } = sample(e);
    return i <= 0 ? way(e).from : i >= count ? way(e).to : first + i;
  };
  const neighbors = (v: number, footway: boolean, visit: (w: number, cost: number) => void) => {
    const walkNode = walkNodeOf.get(v);
    const ats =
      v < nodes.length
        ? at[v]!
        : walkNode !== undefined
          ? city.walk.nodes[walkNode]!.links.filter((j) => liftable(links[j]!)).map((j) => R + j)
          : [owner[v]!];
    for (const e of ats) {
      const { first, count, step } = sample(e);
      const i = v === way(e).from ? 0 : v === way(e).to ? count : v - first;
      const cost = step * gradeOf(e, footway);
      if (i > 0) visit(vertex(e, i - 1), cost);
      if (i < count) visit(vertex(e, i + 1), cost);
    }
  };
  // A cone down the ramp grade from each source's height, stopped by the pins and by the grade
  // profile; it keeps the highest value it reaches and returns the pins it meets.
  const heap = new MinHeap();
  const cone = (sources: [number, number][], footway: boolean) => {
    const top = new Map<number, number>(),
      met = new Set<number>();
    const reach = (v: number, h: number) => {
      if (h <= (top.get(v) ?? -Infinity) || h < base[v]!) return;
      if (pins[v]) return void met.add(v);
      top.set(v, h);
      heap.push(v, -h);
    };
    for (const [v, h] of sources) reach(v, h);
    for (let v = heap.pop(); v !== undefined; v = heap.pop())
      if (-heap.cost === top.get(v))
        neighbors(v, footway, (w, cost) => reach(w, top.get(v)! - cost));
    return { top, met };
  };
  const vertices = (span: Span) => {
    const { step } = sample(span.way);
    const a = Math.round(span.from / step),
      b = Math.round(span.to / step);
    return Array.from({ length: b - a + 1 }, (_, i) => vertex(span.way, a + i));
  };
  const spans = crossings.map((c) => ({
    road: vertices(c),
    footways: c.footways.map(vertices),
    all: [c, ...c.footways].flatMap(vertices),
  }));
  // 1. The pins the sources meet. 2. The most each pin allows over that stretch: up the ramp grade
  // from it, or along the grade profile where that is higher (a raised stretch leaves the profile
  // at the ramp grade). 3. The sources as far as the pins allow them, down the ramp grade again,
  // within what the pins allow (step 2) all along. Bridges with footways and without are solved
  // apart, at their grades.
  type Sources = (value: (v: number, h: number) => number) => [number, number][];
  const solve = (sources: Sources, footway: boolean) => {
    const wanted = cone(
      sources((_, h) => h),
      footway,
    );
    const allowed = new Map<number, { h: number; pin: LiftPin }>();
    for (const v of wanted.met) {
      allowed.set(v, { h: base[v]!, pin: pins[v]! });
      heap.push(v, base[v]!);
    }
    for (let v = heap.pop(); v !== undefined; v = heap.pop()) {
      const from = allowed.get(v)!;
      if (heap.cost !== from.h) continue;
      neighbors(v, footway, (w, cost) => {
        const h = Math.max(base[w]!, from.h + cost);
        if (!wanted.top.has(w) || h >= (allowed.get(w)?.h ?? Infinity)) return;
        allowed.set(w, { h, pin: from.pin });
        heap.push(w, h);
      });
    }
    const { top } = cone(
      sources((v, h) => (pins[v] ? base[v]! : Math.min(h, allowed.get(v)?.h ?? Infinity))),
      footway,
    );
    const height = (v: number) =>
      Math.max(base[v]!, Math.min(top.get(v) ?? -Infinity, allowed.get(v)?.h ?? Infinity));
    return { height, allowed };
  };
  const withFootways = crossings.map((c) => carried.has(find(c.way)));
  const over = (value: (v: number, h: number) => number, i: number) =>
    spans[i]!.all.map((v): [number, number] => [v, value(v, crossings[i]!.needM)]);
  const pass = (footway: boolean, pick: (i: number) => boolean, decks: number[] = []) =>
    solve(
      (value) => [
        ...crossings.flatMap((_, i) =>
          withFootways[i] === footway && pick(i) ? over(value, i) : [],
        ),
        ...decks.flatMap((e) =>
          Array.from({ length: sample(e).count + 1 }, (_, k): [number, number] => {
            const v = vertex(e, k);
            return [v, value(v, base[v]!)];
          }),
        ),
      ],
      footway,
    );
  // First the clearances, to find what the pins allow. A deck they hold short is left as it is.
  // One that clears is raised, and re-graded whole: its own crest (the grade profile's) falls away
  // at the ramp grade as well. A bridge of more than one way (carriageways, footways) rises only if
  // all of it clears, everywhere it crosses water.
  const first = [pass(false, () => true), pass(true, () => true)];
  const firstOf = (i: number) => first[withFootways[i] ? 1 : 0]!;
  const clears = crossings.map((c, i) =>
    spans[i]!.all.every((v) => firstOf(i).height(v) >= c.needM - 1e-6),
  );
  const held = new Set(
    crossings.flatMap((c, i) => (size.get(find(c.way))! > 1 && !clears[i] ? [find(c.way)] : [])),
  );
  const rises = (i: number) =>
    clears[i]! &&
    !held.has(find(crossings[i]!.way)) &&
    spans[i]!.all.some((v) => firstOf(i).height(v) > base[v]! + 1e-6);
  const decks = (footway: boolean) => [
    ...new Set(
      crossings.flatMap((c, i) =>
        withFootways[i] === footway && rises(i) ? [c.way, ...c.footways.map((f) => f.way)] : [],
      ),
    ),
  ];
  const last = [pass(false, rises, decks(false)), pass(true, rises, decks(true))];
  const height = (v: number) => Math.max(last[0]!.height(v), last[1]!.height(v));
  // The raised profiles, sampled; a way's ends meet its raised nodes.
  for (let n = 0; n < nodes.length; n++) nodes[n] = height(n);
  sampled.forEach(({ count }, e) => {
    const lifted = Array.from({ length: count + 1 }, (_, i) => height(vertex(e, i)));
    if (!lifted.some((h, i) => h > base[vertex(e, i)]!)) return;
    if (e < R) roads[e]!.lift = Float64Array.from(lifted);
    else walks[e - R] = Float64Array.from(lifted);
  });
  return crossings.map(({ way: road, s, needM, footways }, i): WaterwayCrossing => {
    const short = spans[i]!.all.find((v) => firstOf(i).height(v) < needM - 1e-6);
    const pin =
      short !== undefined
        ? (pins[short] ?? firstOf(i).allowed.get(short)?.pin)
        : held.has(find(road))
          ? crossings
              .map((c, k) => (find(c.way) === find(road) && !clears[k] ? k : -1))
              .filter((k) => k >= 0)
              .map((k) => {
                const v = spans[k]!.all.find(
                  (x) => firstOf(k).height(x) < crossings[k]!.needM - 1e-6,
                )!;
                return pins[v] ?? firstOf(k).allowed.get(v)?.pin;
              })[0]
          : undefined;
    return {
      road,
      s,
      needM,
      baseM: Math.min(...spans[i]!.road.map((v) => base[v]!)),
      heightM: Math.min(...spans[i]!.road.map(height)),
      footways: [...new Set(footways.map((f) => f.way - R))],
      ...(pin !== undefined && { heldBy: pin }),
    };
  });
}
