import {
  cumulativeLengths,
  headingAtDistance,
  pointAtDistance,
  polylineCrossings,
  polylineNearest,
  segmentDistance,
  type NearestOnPolyline,
} from '../geo/polyline';
import Flatbush from 'flatbush';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity, CRoad } from '../network';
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
import { createTerrain } from './terrain';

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
  const clearance = raiseOverWaterways(city, source.context?.features ?? [], roads, nodes);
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
  return { nodes, roads, terrain, nodeGrades, clearance };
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

export const railSheetReachM = 5;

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
  // The deck sheet blends samples up to 5 m away. Include their interpolation neighbours.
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
/** The road deck's depth under its surface, as drawn (`geometry.ts`) and as `levelClearanceM` assumes. */
export const roadDeckM = 0.8;
export const liftStepM = 1;

/** What holds a road at its grade profile: a junction or the end of the mapped road, a bus stop, a
 * place's entrance, rail on or over the road, another road over it, or a tunnel. */
export type LiftPin = 'junction' | 'end' | 'stop' | 'entrance' | 'rail' | 'overpass' | 'tunnel';

export interface WaterwayCrossing {
  road: number;
  /** Station of the crossing (the waterway's centre line), clamped to the road. */
  s: number;
  /** The surface the clearance asks for: the navigation clearance and the deck. */
  needM: number;
  /** The lowest surface over the waterway's drawn width: the grade profile's, and the raised one. */
  baseM: number;
  heightM: number;
  /** Where the clearance is out of reach: the pin whose ramp at `roadRampGrade` bounds it. */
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
 * Render only, as the rail's clearance floors (`raiseRailProfiles`): `network/heights.ts`, which the
 * simulation reads to tell levels apart, keeps the grade profile. A raised stretch only gains height
 * over what it already clears (an overpass pins it), so the levels it tells apart are the same.
 * Mutates `roads` (their `lift`) and `nodes`.
 */
export function raiseOverWaterways(
  city: CompiledCity,
  features: readonly ContextFeature[],
  roads: RoadHeight[],
  nodes: number[],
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
  const widthOf = (r: CRoad) => r.lanes.reduce((sum, l) => sum + city.lanes[l]!.widthM, 0);

  // Each crossing's station span on the deck: the waterway's drawn width, along the road.
  const crossings: { road: number; s: number; from: number; to: number; needM: number }[] = [];
  for (const w of waterways)
    for (const i of roadIndex.search(...box(w.line)).sort((a, b) => a - b)) {
      const r = city.roads[i]!;
      if (r.grade < 1) continue;
      const lengthM = roads[r.idx]!.lengthM;
      for (const hit of polylineCrossings(r.reference, w.line)) {
        const s = Math.max(0, Math.min(lengthM, hit.alongA - r.stations[0]!));
        const u = headingAtDistance(r.reference, cumulativeLengths(r.reference), hit.alongA);
        const v = headingAtDistance(w.line, cumulativeLengths(w.line), hit.alongB);
        const half = waterwayWidthM(w) / 2 / Math.max(0.5, Math.abs(Math.sin(u - v)));
        crossings.push({
          road: r.idx,
          s,
          from: Math.max(0, s - half),
          to: Math.min(lengthM, s + half),
          needM: navigationClearanceM(w) + roadDeckM,
        });
      }
    }
  if (!crossings.length) return [];

  // Vertices: the nodes, then each reached road's interior samples (its ends are its nodes).
  const at: number[][] = city.nodes.map(() => []);
  for (const r of city.roads) {
    at[r.from]!.push(r.idx);
    at[r.to]!.push(r.idx);
  }
  const nodePin = city.nodes.map((n): LiftPin | undefined => {
    const others = new Set(at[n.idx]!.map((i) => city.roads[i]!.from + city.roads[i]!.to - n.idx));
    if (n.grade < 0) return 'tunnel';
    if (others.size < 2) return 'end';
    return n.outline.length ||
      n.control !== 'uncontrolled' ||
      n.group !== undefined ||
      others.size > 2
      ? 'junction'
      : undefined;
  });
  const base: number[] = nodes.slice(),
    pins: (LiftPin | undefined)[] = nodePin.slice(),
    owner: number[] = nodes.map(() => -1);
  const sampled: { first: number; count: number; step: number }[] = [];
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
  const sample = (r: CRoad) => {
    if (sampled[r.idx]) return sampled[r.idx]!;
    const height = roads[r.idx]!;
    const count = Math.max(1, Math.ceil(height.lengthM / liftStepM)),
      step = height.lengthM / count;
    const entry = { first: base.length - 1, count, step };
    sampled[r.idx] = entry;
    // Station spans that hold the road: its stops, its places' entrances, other roads over it.
    const spans: [number, number, LiftPin][] = [];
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
    for (const i of roadIndex.search(...box(r.reference))) {
      const o = city.roads[i]!;
      if (o.grade <= r.grade) continue;
      const shared = [o.from, o.to].filter((n) => n === r.from || n === r.to);
      for (const hit of polylineCrossings(r.reference, o.reference)) {
        if (
          shared.some(
            (n) =>
              Math.hypot(hit.point.x - city.nodes[n]!.pos.x, hit.point.y - city.nodes[n]!.pos.y) <
              1,
          )
        )
          continue;
        const s = hit.alongA - r.stations[0]!,
          half = widthOf(o) / 2 + 2;
        spans.push([s - half, s + half, 'overpass']);
      }
    }
    const reach = widthOf(r) + 1,
      cumulative = cumulativeLengths(r.reference);
    for (let i = 1; i < count; i++) {
      const s = i * step;
      const p = pointAtDistance(r.reference, cumulative, s + r.stations[0]!);
      base.push(profileHeightAt(height, s));
      owner.push(r.idx);
      pins.push(
        r.grade < 0
          ? 'tunnel'
          : (spans.find(([a, b]) => a <= s && s <= b)?.[2] ??
              (railOn(p, reach) ? 'rail' : undefined)),
      );
    }
    return entry;
  };
  const vertex = (r: CRoad, i: number) => {
    const { first, count } = sample(r);
    return i <= 0 ? r.from : i >= count ? r.to : first + i;
  };
  const neighbors = (v: number, visit: (w: number, cost: number) => void) => {
    const roadsAt = v < nodes.length ? at[v]!.map((i) => city.roads[i]!) : [city.roads[owner[v]!]!];
    for (const r of roadsAt) {
      const { first, count, step } = sample(r);
      const i = v < nodes.length ? (r.from === v ? 0 : count) : v - first;
      const cost = step * roadRampGrade(r);
      if (i > 0) visit(vertex(r, i - 1), cost);
      if (i < count) visit(vertex(r, i + 1), cost);
    }
  };
  // A cone down the ramp grade from each source's height, stopped by the pins and by the grade
  // profile; it keeps the highest value it reaches and returns the pins it meets.
  const heap = new MinHeap();
  const cone = (sources: [number, number][]) => {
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
      if (-heap.cost === top.get(v)) neighbors(v, (w, cost) => reach(w, top.get(v)! - cost));
    return { top, met };
  };
  const spans = crossings.map((c) => {
    const r = city.roads[c.road]!,
      { step } = sample(r);
    return Array.from({ length: Math.round(c.to / step) - Math.round(c.from / step) + 1 }, (_, i) =>
      vertex(r, Math.round(c.from / step) + i),
    );
  });
  // 1. The pins the sources meet. 2. The most each pin allows over that stretch: up the ramp grade
  // from it, or along the grade profile where that is higher (a raised stretch leaves the profile
  // at the ramp grade). 3. The sources as far as the pins allow them, down the ramp grade again,
  // within what the pins allow (step 2) all along.
  const solve = (sources: (value: (v: number, h: number) => number) => [number, number][]) => {
    const wanted = cone(sources((_, h) => h));
    const allowed = new Map<number, { h: number; pin: LiftPin }>();
    for (const v of wanted.met) {
      allowed.set(v, { h: base[v]!, pin: pins[v]! });
      heap.push(v, base[v]!);
    }
    for (let v = heap.pop(); v !== undefined; v = heap.pop()) {
      const from = allowed.get(v)!;
      if (heap.cost !== from.h) continue;
      neighbors(v, (w, cost) => {
        const h = Math.max(base[w]!, from.h + cost);
        if (!wanted.top.has(w) || h >= (allowed.get(w)?.h ?? Infinity)) return;
        allowed.set(w, { h, pin: from.pin });
        heap.push(w, h);
      });
    }
    const { top } = cone(
      sources((v, h) => (pins[v] ? base[v]! : Math.min(h, allowed.get(v)?.h ?? Infinity))),
    );
    const height = (v: number) =>
      Math.max(base[v]!, Math.min(top.get(v) ?? -Infinity, allowed.get(v)?.h ?? Infinity));
    return { height, allowed };
  };
  // First the clearance over each waterway's width, to find what the pins allow. A deck they hold
  // short is left as it is. One that clears is raised, and re-graded whole: its own crest (the
  // grade profile's) falls away at the ramp grade as well.
  const over = (value: (v: number, h: number) => number, i: number) =>
    spans[i]!.map((v): [number, number] => [v, value(v, crossings[i]!.needM)]);
  const first = solve((value) => crossings.flatMap((_, i) => over(value, i)));
  const clears = crossings.map((c, i) => spans[i]!.every((v) => first.height(v) >= c.needM - 1e-6));
  const rising = new Set(
    crossings
      .filter((_, i) => clears[i] && spans[i]!.some((v) => first.height(v) > base[v]! + 1e-6))
      .map((c) => c.road),
  );
  const { height } = solve((value) => [
    ...crossings.flatMap((c, i) => (rising.has(c.road) && clears[i] ? over(value, i) : [])),
    ...[...rising].flatMap((road) => {
      const r = city.roads[road]!;
      return Array.from({ length: sample(r).count + 1 }, (_, k): [number, number] => {
        const v = vertex(r, k);
        return [v, value(v, base[v]!)];
      });
    }),
  ]);
  // The raised profiles, sampled; a road's ends meet its raised nodes.
  for (let n = 0; n < nodes.length; n++) nodes[n] = height(n);
  sampled.forEach(({ count }, idx) => {
    const r = city.roads[idx]!;
    const lifted = Array.from({ length: count + 1 }, (_, i) => height(vertex(r, i)));
    if (lifted.some((h, i) => h > base[vertex(r, i)]!))
      roads[idx]!.lift = Float64Array.from(lifted);
  });
  return crossings.map(({ road, s, needM }, i): WaterwayCrossing => {
    const short = spans[i]!.find((v) => first.height(v) < needM - 1e-6);
    return {
      road,
      s,
      needM,
      baseM: Math.min(...spans[i]!.map((v) => base[v]!)),
      heightM: Math.min(...spans[i]!.map(height)),
      ...(short !== undefined && { heldBy: pins[short] ?? first.allowed.get(short)?.pin }),
    };
  });
}
