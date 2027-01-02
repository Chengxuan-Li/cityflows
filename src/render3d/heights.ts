import {
  alongOnPolyline,
  boxOf,
  cumulativeLengths,
  headingAtDistance,
  pointAtDistance,
  nearestOnPolyline,
  pointInPolygon,
  polylineCrossings,
  preparePolygon,
  polylineAlong,
  polylineAway,
  polylineCrosser,
  polylineNearest,
  segmentDistance,
  type NearestOnPolyline,
} from '../geo/polyline';
import Flatbush from 'flatbush';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity, CRoad, CWalkLink } from '../network';
import { gradeProfiles, profileAt, profileHeightAt, type RoadProfile } from '../network/heights';
import {
  freeboardM,
  navigationClearanceM,
  smallCraftClearanceM,
  soffitM,
} from '../network/navigation';
import {
  railGrade,
  railHeightAt,
  railHeights,
  trackGrade,
  type RailGraph,
  type RailHeights,
} from '../network/rail';
import { catenaryRule } from '../network/catenary';
import { STOP_BACK_M } from '../network/stops';
import { bedWidthM, trackDeckM } from '../render/deck-sizes';
import type { ContextFeature } from '../schema';
import { waterwayWidthM } from '../render/style';
import type { CityGeometry } from '../render/types';
import { MinHeap } from '../routing/heap';
import { footbridgeSize, isFootbridge } from './footbridges';
import { trainVariants } from './train-variants';
import { createTerrain, terrainHeights, type Terrain } from './terrain';
import { walkLevels } from './walk';
import { barriersOf } from './water-barriers';
import { terrainWater, waterLevels } from './water';
import { finish } from './steps';

const nearest = new WeakMap<readonly Vec2[], (p: Vec2) => number>();

/** `roadStation` of `network/heights`, the station on `road`'s reference line abreast of `point`,
 * to the bit, from an index of the line built on first use (TASK-278: the walk network's height
 * lookups on Sindelfingen's A 81 ramps were 3.4 s of its 3D build in TASK-266's profile). */
export function roadStation(road: CRoad, point: Vec2): number {
  let along = nearest.get(road.reference);
  if (!along) nearest.set(road.reference, (along = polylineAlong(road.reference)));
  return along(point) - road.stations[0]!;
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
  /** TASK-515, TASK-518: the surface of a bridge over water (`profileBridges`), sampled at even
   * stations from 0 to the length, about `liftStepM` apart; it replaces the grade profile. */
  lift?: Float64Array;
  /** A bridge on terrain: `ground` is the line it spans between its abutments (`bridgeSpans`), not
   * the ground under it. */
  spans?: boolean;
}

/** The surface's height above the ground at station `s`: the grade profile, or its bridge profile. */
export function gradeAt(road: RoadHeight, s: number): number {
  const lift = road.lift;
  if (!lift) return profileHeightAt(road, s);
  const x = (Math.max(0, Math.min(road.lengthM, s)) / road.lengthM) * (lift.length - 1);
  const i = Math.min(lift.length - 2, Math.floor(x));
  return lift[i]! + (lift[i + 1]! - lift[i]!) * (x - i);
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

export const cityHeights = (city: CompiledCity, source: CityGeometry) =>
  finish(heightParts(city, source));

/** `cityHeights`, a little at a time (steps.ts). */
export function* heightParts(city: CompiledCity, source: CityGeometry) {
  const profiles = gradeProfiles(city);
  const nodeGrades = city.nodes.map((n) => n.grade),
    roadGrades = city.roads.map((r) => r.grade);
  const nodes = profiles.nodes.slice();
  const roads = profiles.roads.map((road): RoadHeight => ({ ...road }));
  const walks: (Float64Array | undefined)[] = [];
  const features = source.context?.features ?? [];
  const raw = terrainHeights(source.terrain);
  const graded = (holdAbutments?: boolean) =>
    createTerrain(
      source.terrain,
      source.context?.features,
      source.terrain
        ? ungradedAt(
            source.groundMeets,
            source.terrain,
            raw,
            gradedGround(city, createTerrain(source.terrain, [], raw), raw, holdAbutments),
          )
        : raw,
    );
  const terrain = graded(source.spansByLayer);
  /** What a bridge clears by its height: the ground without what its abutments hold up, which fills the most
   * of what lies under a short one. */
  const open = source.spansByLayer && source.terrain ? graded() : terrain;
  if (source.waterAt) terrain.waterAt = source.waterAt;
  yield;
  const water = waterUnder(features, !source.terrain, source.terrain ? terrain : undefined);
  const barrierLines = source.terrain ? barriersOf(features).flatMap((b) => b.pieces) : [];
  const spansOf = (...[to, at, deckAt]: [RoadHeight[], number[], TrackDeckAt?]) =>
    source.terrain
      ? bridgeSpans(city, terrain, to, at, barrierLines, source.spansByLayer, deckAt, {
          ground: source.groundMeets,
          landing: onRoads?.roads,
          open,
        })
      : undefined;
  let railSpans: ReturnType<typeof trackSpans> | undefined, onRoads: TracksOnRoads | undefined;
  if (source.spansByLayer && source.terrain && city.rail) {
    onRoads = tracksOnRoads(city, city.rail);
    let tops: TrackTops | undefined;
    if (onRoads.tracks.size) {
      // A track has the height of the road whose deck it lies on, and a walk beside it the track's:
      // the roads are made once before, for the tracks.
      const first = { roads: roads.map((road) => ({ ...road })), nodes: nodes.slice() };
      // A walk on a track's deck asks nothing of the road beside it here either: the tracks would
      // else lie on a road that is made lower after them.
      const { isBeside } = onRoads;
      const over = spansOf(first.roads, first.nodes, (p, _, ...at) =>
        isBeside(p, ...at) ? terrain.groundAt(p.x, p.y) : undefined,
      );
      profileBridges(city, features, water, first.roads, first.nodes, [], over, onRoads);
      const under = new Map<number, (s: number) => number>();
      tops = onRoads.tops(terrain, (road, s) => {
        const height = first.roads[road]!;
        let ground = over?.roads[road] ?? under.get(road);
        if (!ground) {
          ground = easedGround(city, terrain, city.roads[road]!, height).ground;
          under.set(road, ground);
        }
        return gradeAt(height, s) + ground(s);
      });
    }
    railSpans = trackSpans(
      city.rail,
      terrain,
      railHeights(city, roadGrades, nodeGrades),
      tops,
      open,
    );
  }
  const spans = spansOf(roads, nodes, railSpans?.deckAt);
  yield;
  const clearance = profileBridges(city, features, water, roads, nodes, walks, spans, onRoads);
  yield;
  const bankPaths = profileBankPaths(city, source, water, roads, walks, spans);
  const dipped = new Set(bankPaths.dipped);
  yield;
  const joins = profileRampJoins(city, source, roads, nodes, walks, spans);
  const ramped = new Set(joins.carried);
  /** A junction's height above the ground (before the terrain is added below). */
  const nodeLift = nodes.slice();
  /** A walk link on a road 518 lifted: a sidewalk, a mapped way on it, or a crossing over it. */
  const onLifted = (l: CWalkLink) => {
    const road = l.road ?? (l.kind === 'crossing' ? l.crossing?.road : undefined);
    return road !== undefined && !!roads[road]!.lift;
  };
  if (spans) {
    for (const road of city.roads) {
      const height = roads[road.idx]!;
      const span = spans.roads[road.idx];
      if (span) {
        height.ground = span;
        height.spans = true;
        continue;
      }
      const { ground, at, blend } = easedGround(city, terrain, road, height);
      const level = levelRoad(height);
      height.ground = ground;
      if (roadGrades[road.idx] === 0) {
        height.crossfall = (s, p) => (terrain.surfaceAt(p.x, p.y) - at(s)) * (1 - blend(s));
        if (level) height.surface = (p) => terrain.surfaceAt(p.x, p.y);
      }
    }
    for (const node of city.nodes) {
      const ground = terrain.groundAt(node.pos.x, node.pos.y),
        span = spans.nodes[node.idx];
      nodes[node.idx]! += span ?? ground;
      if (span !== undefined) nodeLift[node.idx]! += span - ground;
    }
    // A footbridge on its span keeps its grade profile above the span, sampled, as the walk
    // meshes and walkers read it.
    for (const l of city.walk.links) {
      const profile = spans.walkProfiles[l.idx];
      if (!profile || walks[l.idx]) continue;
      const count = Math.max(1, Math.ceil(l.lengthM / liftStepM));
      walks[l.idx] = Float64Array.from({ length: count + 1 }, (_, i) =>
        profileHeightAt(profile, (i * l.lengthM) / count),
      );
    }
  }
  return {
    nodes,
    roads,
    terrain,
    /** What a track's rail heights stand on: the ground, or the line its bridge spans (`trackSpans`). */
    railGroundAt: (p: Vec2, track?: number): number =>
      railSpans?.lineAt(p, track) ?? terrain.groundAt(p.x, p.y),
    /** The same under a corner of the tracks' bridge decks. */
    deckGroundAt: (p: Vec2): number =>
      railSpans?.lineAt(p, undefined, true) ?? terrain.groundAt(p.x, p.y),
    /** The network's rail heights as they are over those lines. */
    overSpans: (rail: RailHeights): RailHeights => railSpans?.over(rail) ?? rail,
    /** The top of the deck of a track's spanning bridge at a place (`trackSpans`). */
    trackDeckAt: railSpans?.deckAt,
    /** The tracks that have their height from a road's deck (`tracksOnRoads`). */
    tracksOnRoads: onRoads?.tracks,
    /** How far the deck of a track's bridge over a deep valley can rise over its line at a place. */
    trackRiseAt: (p: Vec2, track: number): number => railSpans?.riseAt(p, track) ?? Infinity,
    nodeGrades,
    clearance,
    walks,
    /** By walk link index, the line a footbridge on terrain spans (`bridgeSpans`), `s` along it:
     * the ground its profile in `walks` stands on. */
    walkGround: spans?.walks ?? [],
    /** By walk node index, the line's height at a raised walk node on a bridge, and the node's
     * height above it where `bridgeSpans` or `profileBridges` set one. */
    walkNodeGround: spans?.walkNodes ?? [],
    walkNodeLift: spans?.walkNodeBase ?? [],
    /** TASK-519: the paths at grade under low decks and what their dips leave. */
    bankPaths: bankPaths.crossings,
    bridgeWalkAt: walkLookup(
      city,
      roads,
      walks,
      (l) => (!!walks[l.idx] && !dipped.has(l.idx) && !ramped.has(l.idx)) || onLifted(l),
      undefined,
      spans,
    ),
    /** TASK-519: the bank paths dipped under a deck (walk link indices), and a walker's height
     * above the ground on one. */
    bankDips: dipped as ReadonlySet<number>,
    bankWalkAt: walkLookup(city, roads, walks, (l) => dipped.has(l.idx)),
    /** TASK-520: the raised surfaces walk links at grade meet, and the links carried up to them
     * (walk link indices). */
    rampJoins: joins.joins,
    rampLinks: ramped as ReadonlySet<number>,
    /** TASK-520: a walker's height above the ground on a link at grade carried up to a raised
     * surface, or on a sidewalk, way, crossing or corner at grade on a road or junction TASK-518
     * lifted. */
    rampWalkAt: walkLookup(
      city,
      roads,
      walks,
      (l) =>
        ramped.has(l.idx) ||
        (l.layer === 0 && (onLifted(l) || (l.node !== undefined && nodeLift[l.node]! > 0.005))),
      nodeLift,
      spans,
    ),
    /** TASK-518: the drawn water surface at a point over lowered water (none on terrain, where the
     * view keeps the water at the ground). */
    waterAt: (x: number, y: number): number | undefined =>
      source.terrain ? undefined : water.at({ x, y })?.levelM,
    /** Owner 2026-12-19: where a pier or a post stands, its foot: the ground, or over the drawn
     * water its surface less `pierEmbedM`, so that it stands in the water in every look. */
    foundationAt: (x: number, y: number): number => {
      const ground = terrain.groundAt(x, y);
      const wet = water.at({ x, y });
      return wet ? ground + Math.min(0, wet.levelM) - pierEmbedM : ground;
    },
  };
}

/** How far a pier or a post goes on below the water's surface, so it reads as founded. */
export const pierEmbedM = 0.6;

/**
 * TASK-518: a walker's height above the ground on a walk link `included` takes (a footbridge whose
 * profile `profileBridges` set, or a road bridge's footway that rides on the road; TASK-519: a bank
 * path's dip), at `p`; undefined anywhere else, where a walker keeps its layer's (TASK-111).
 */
function walkLookup(
  city: CompiledCity,
  roads: readonly RoadHeight[],
  walks: readonly (Float64Array | undefined)[],
  included: (l: CWalkLink) => boolean,
  nodeLift?: readonly number[],
  spans?: BridgeSpans,
) {
  let index: Flatbush | undefined, found: CWalkLink[];
  return (p: Vec2): number | undefined => {
    if (!index) {
      found = city.walk.links.filter(included);
      index = new Flatbush(Math.max(1, found.length));
      for (const l of found) {
        const b = boxOf(l.line);
        index.add(b.minX - l.widthM, b.minY - l.widthM, b.maxX + l.widthM, b.maxY + l.widthM);
      }
      if (!found.length) index.add(0, 0, 0, 0);
      index.finish();
    }
    // TASK-520: the nearest such link (at a junction, a sidewalk rather than the crossing beside it).
    let best: CWalkLink | undefined, nearest: NearestOnPolyline | undefined;
    for (const i of index.search(p.x, p.y, p.x, p.y)) {
      const l = found[i];
      if (!l) continue;
      const near = nearestOnPolyline(l.line, p);
      if (near.away > l.widthM / 2 + 0.5 || near.away >= (nearest?.away ?? Infinity)) continue;
      [best, nearest] = [l, near];
    }
    if (!best) return undefined;
    // TASK-520: a corner of a raised junction is at the junction's height.
    if (nodeLift && best.node !== undefined && !walks[best.idx]) return nodeLift[best.node]!;
    // TASK-520: a crossing over a lifted road is on the surface of the carriageway under the
    // walker, of those it spans.
    let r = walks[best.idx] ? undefined : (best.road ?? best.crossing?.road);
    if (best.road === undefined && best.crossing)
      for (const { lane } of best.crossing.spans) {
        const road = city.roads[city.lanes[lane]!.road]!;
        if (pointInPolygon(p, [...road.surface, road.surface[0]!])) r = road.idx;
      }
    // On a bridge's span, plus the span's height over the ground here.
    const over = (h: number, span: number | undefined) =>
      span === undefined ? h : h + span - spans!.terrain.groundAt(p.x, p.y);
    if (r !== undefined) {
      const s = roadStation(city.roads[r]!, p);
      return over(gradeAt(roads[r]!, s), spans?.roads[r]?.(s));
    }
    return over(
      gradeAt(
        { lengthM: best.lengthM, fromM: 0, toM: 0, deckM: 0, lift: walks[best.idx] },
        nearest!.along,
      ),
      spans?.walks[best.idx]?.(nearest!.along),
    );
  };
}

/** Apply the road's transverse terrain slope, or the ground junction's local surface. */
export function terrainVehicleOffset(
  city: CompiledCity,
  heights: ReturnType<typeof cityHeights>,
  segment: number,
  point: Vec2,
  /** The point's `roadStation` on the segment's road, where the caller has it. */
  station?: number,
) {
  if (!heights.terrain.grid) return 0;
  if (segment >= 0) {
    const road = city.roads[city.lanes[segment]!.road]!;
    const crossfall = heights.roads[road.idx]!.crossfall;
    return crossfall ? crossfall(station ?? roadStation(road, point), point) : 0;
  }
  const node = city.nodes[city.movements[-segment - 1]!.node]!;
  return heights.nodeGrades[node.idx] === 0
    ? heights.terrain.surfaceAt(point.x, point.y) - heights.terrain.groundAt(node.pos.x, node.pos.y)
    : 0;
}

/** The ground graded for the roads (`gradedGround`): their profile's sample spacing and smoothing
 * passes (a binomial filter of about 25 m deviation at that spacing), the crossfall they keep at
 * most, and the shoulder over which the ground beside them eases back to the hillside. */
export const grading = {
  sampleM: 5,
  passes: 50,
  crossfall: 0.02,
  shoulderM: 15,
  /** The shoulder raises or lowers the ground this much at most, or what a bank of `bankSlope`
   * from the plane leaves, if more: a gorge beside a road stays open, an embankment has sides. */
  shoulderDropM: 2,
  bankSlope: 1,
  /** Beyond an end the road holds (at a bridge, ramp or tunnel), the ground eases back over this
   * (beyond a raised abutment, a grid cell on). */
  endM: 5,
  /** A bridge over a gorge: its approach climbs from each abutment to the rim at this grade at
   * most, the rim found within `rimSearchM` of the abutment along the road leading away from the
   * bridge, where the ground stops rising more steeply than `rimGrade`. */
  approachGrade: 0.06,
  rimGrade: 0.12,
  rimSearchM: 120,
};

/**
 * On terrain, the grid's heights (metres above its base, as `terrainHeights` gives them) graded for
 * the roads at grade. Draped on the bare ground a road kinked at every cell of the 10 m grid and
 * tilted with the hillside, and its sidewalks and paint with it. Here each road at grade gets a
 * profile along its reference line from the ground under it, sampled every `grading.sampleM` and
 * smoothed over the network: grade changes ease over tens of metres, a node is shared by the roads
 * it joins so they meet at one height, and at a junction the profile runs on along the roads that
 * cross it straight, so a side street meets the street it joins at that street's height. A dead
 * end, and an end at a node a bridge, ramp or tunnel meets, keeps the ground's height (a bridge's
 * abutment over a gorge is first raised toward the rims: `raiseAbutments`). Across, each road
 * takes the hillside's slope, smoothed alike and held to `grading.crossfall`. A grid node within a
 * sidewalk and a grid cell of a carriageway (every ground triangle the sidewalk lies on) takes that
 * plane's height there, eased back to its own over `grading.shoulderM`, the cut or fill no more
 * than `grading.shoulderDropM` there or a bank of `grading.bankSlope` leaves; among several roads
 * the nearer carriageway weighs more. Past an end the road holds, the ground eases back within
 * `grading.endM`, so a gorge under a bridge stays open. Everything on the terrain (the roads,
 * sidewalks and paint draped on it, the junctions, places, buildings and bridges' abutments) then
 * stands on the graded ground.
 */
export function gradedGround(
  city: CompiledCity,
  bare: Terrain,
  raw: Float64Array,
  /** On Earth: the ground past every bridge's abutment lies on the approach's plane, over the whole of the
   * cell it ends in. It took the street's that passes under the bridge, and the deck's end sank with it. */
  holdAbutments = false,
): Float64Array {
  const grid = bare.grid!;
  const overM = (holdAbutments ? Math.SQRT2 : 1) * grid.cellM;
  const ground = (p: Vec2) => bare.groundAt(p.x, p.y);
  const atGrade = (r: CRoad) =>
    r.grade === 0 && city.nodes[r.from]!.grade === 0 && city.nodes[r.to]!.grade === 0;
  const held = city.nodes.map((n) => n.grade !== 0);
  for (const r of city.roads) if (!atGrade(r)) held[r.from] = held[r.to] = true;

  // The profile graph: the nodes, then each road's samples between its ends.
  const value = city.nodes.map((n) => ground(n.pos));
  const around: number[][] = city.nodes.map(() => []);
  const chains = city.roads.filter(atGrade).map((r) => {
    const line = r.reference;
    const cumulative = cumulativeLengths(line);
    const lengthM = cumulative.at(-1)!;
    const count = Math.max(1, Math.ceil(lengthM / grading.sampleM));
    const vertices = [r.from];
    const cross = [0];
    // The surface's edges, from the reference line at their stations.
    let half = 0;
    const edges = r.surface.length / 2;
    for (let i = 0, j = 1; i < edges; i++) {
      const s = r.stations[i]!;
      while (j < line.length - 1 && cumulative[j]! < s) j++;
      const a = line[j - 1]!,
        b = line[j]!,
        t = (s - cumulative[j - 1]!) / (cumulative[j]! - cumulative[j - 1]! || 1);
      const x = a.x + (b.x - a.x) * t,
        y = a.y + (b.y - a.y) * t;
      for (const p of [r.surface[i]!, r.surface[2 * edges - 1 - i]!])
        half = Math.max(half, Math.hypot(p.x - x, p.y - y));
    }
    const reachM = half + sidewalkM;
    for (let k = 1, j = 1; k < count; k++) {
      const s = (k * lengthM) / count;
      while (j < line.length - 1 && cumulative[j]! < s) j++;
      const a = line[j - 1]!,
        b = line[j]!,
        t = (s - cumulative[j - 1]!) / (cumulative[j]! - cumulative[j - 1]!);
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      // Across, on the side where `side` below is positive.
      const scale = reachM / Math.hypot(b.x - a.x, b.y - a.y);
      const nx = (a.y - b.y) * scale,
        ny = (b.x - a.x) * scale;
      vertices.push(value.length);
      value.push(ground(p));
      around.push([]);
      cross.push(
        (ground({ x: p.x + nx, y: p.y + ny }) - ground({ x: p.x - nx, y: p.y - ny })) /
          (2 * reachM),
      );
    }
    vertices.push(r.to);
    cross[0] = cross[1] ?? 0;
    cross.push(cross.at(-1)!);
    for (let k = 1; k < vertices.length; k++) {
      around[vertices[k - 1]!]!.push(vertices[k]!);
      around[vertices[k]!]!.push(vertices[k - 1]!);
    }
    return { road: r, lengthM, half, vertices, cross };
  });
  const leaving: Leaving[][] = city.nodes.map(() => []);
  chains.forEach(({ road }, chain) => {
    for (const forward of [true, false])
      leaving[forward ? road.from : road.to]!.push({
        chain,
        forward,
        out: leave(road.reference, forward),
      });
  });
  const raised = raiseAbutments(city, chains, leaving, value, held, ground);
  if (holdAbutments)
    for (const r of city.roads)
      for (const n of r.grade >= 1 ? [r.from, r.to] : [])
        if (city.nodes[n]!.grade === 0) raised.add(n);
  // At a junction the profile runs on through it along the roads that cross it straight (a side
  // street meets the street it joins at that street's height); elsewhere it joins them all.
  leaving.forEach((roads, node) => {
    const straight = roads.filter(({ out }) =>
      roads.some((other) => out && other.out && out.x * other.out.x + out.y * other.out.y < -0.9),
    );
    if (straight.length && straight.length < roads.length)
      around[node] = straight.map(({ chain, forward }) => {
        const { vertices } = chains[chain]!;
        return forward ? vertices[1]! : vertices.at(-2)!;
      });
  });
  // A dead end (all its roads leave it one way: a street's two directions) keeps the ground's
  // height, so the road keeps its grade to it.
  const ends = leaving.map(
    (roads) =>
      roads.length > 0 &&
      roads.every(({ out }) => !!out && out.x * roads[0]!.out!.x + out.y * roads[0]!.out!.y > 0.9),
  );
  let profile = Float64Array.from(value),
    next = profile.slice();
  for (let pass = 0; pass < grading.passes; pass++) {
    for (let v = 0; v < profile.length; v++) {
      const near = around[v]!;
      if ((v < held.length && (held[v] || ends[v])) || !near.length) continue;
      let sum = 0;
      for (const w of near) sum += profile[w]!;
      next[v] = (profile[v]! + sum / near.length) / 2;
    }
    [profile, next] = [next, profile];
  }
  for (const chain of chains) {
    let cross = chain.cross;
    for (let pass = 0; pass < grading.passes; pass++)
      cross = cross.map(
        (c, k) =>
          (cross[Math.max(0, k - 1)]! + 2 * c + cross[Math.min(cross.length - 1, k + 1)]!) / 4,
      );
    chain.cross = cross.map((c) => Math.max(-grading.crossfall, Math.min(grading.crossfall, c)));
  }

  // Each grid node near a road at grade: the road's plane there, by weight.
  const cells = grid.cols * grid.rows;
  const weights = new Float64Array(cells),
    targets = new Float64Array(cells),
    most = new Float32Array(cells),
    outside = new Float32Array(cells).fill(Infinity),
    seen = new Int32Array(cells).fill(-1);
  // The ground triangles a sidewalk beside the carriageway lies on reach a grid cell beyond it.
  const full = sidewalkM + grid.cellM,
    reach = full + grading.shoulderM;
  const ease = (u: number) => (u <= 0 ? 1 : u >= 1 ? 0 : 1 - u * u * (3 - 2 * u));
  // Per road, each grid node within reach, nearest first: its distance from the reference line,
  // station, offset across and distance past a held end.
  const away = new Float64Array(cells),
    along = new Float64Array(cells),
    side = new Float64Array(cells),
    past = new Float64Array(cells);
  const touched: number[] = [];
  chains.forEach(({ road, lengthM, half, vertices, cross }, i) => {
    const line = road.reference;
    const margin = half + reach;
    touched.length = 0;
    for (let j = 1, start = 0; j < line.length; j++) {
      const a = line[j - 1]!,
        b = line[j]!,
        length = Math.hypot(b.x - a.x, b.y - a.y);
      if (!(length > 0)) continue;
      const ux = (b.x - a.x) / length,
        uy = (b.y - a.y) / length;
      const first = start === 0,
        last = j === line.length - 1;
      const c0 = Math.max(
        0,
        Math.ceil((Math.min(a.x, b.x) - margin - grid.originM.x) / grid.cellM),
      );
      const c1 = Math.min(
        grid.cols - 1,
        Math.floor((Math.max(a.x, b.x) + margin - grid.originM.x) / grid.cellM),
      );
      const r0 = Math.max(
        0,
        Math.ceil((Math.min(a.y, b.y) - margin - grid.originM.y) / grid.cellM),
      );
      const r1 = Math.min(
        grid.rows - 1,
        Math.floor((Math.max(a.y, b.y) + margin - grid.originM.y) / grid.cellM),
      );
      for (let row = r0; row <= r1; row++)
        for (let col = c0; col <= c1; col++) {
          const cell = row * grid.cols + col;
          const dx = grid.originM.x + col * grid.cellM - a.x,
            dy = grid.originM.y + row * grid.cellM - a.y;
          const u = dx * ux + dy * uy,
            v = ux * dy - uy * dx;
          const t = Math.max(0, Math.min(length, u));
          const d = Math.hypot(u - t, v);
          if (seen[cell] !== i) {
            seen[cell] = i;
            touched.push(cell);
          } else if (d >= away[cell]!) continue;
          away[cell] = d;
          along[cell] = start + t;
          side[cell] = v;
          // Past a raised abutment the ground lies on the approach's plane a cell on.
          past[cell] =
            first && u < 0 && held[road.from]
              ? -u - (raised.has(road.from) ? overM : 0)
              : last && u > length && held[road.to]
                ? u - length - (raised.has(road.to) ? overM : 0)
                : 0;
        }
      start += length;
    }
    const at = (s: number, values: (k: number) => number) => {
      const x = Math.max(0, Math.min(1, s / lengthM)) * (vertices.length - 1);
      const k = Math.min(vertices.length - 2, Math.floor(x));
      return values(k) + (values(k + 1) - values(k)) * (x - k);
    };
    for (const cell of touched) {
      const beyond = away[cell]! - half;
      // Past an end the road holds, the ground eases back soon.
      const w = ease((beyond - full) / grading.shoulderM) * ease(past[cell]! / grading.endM);
      if (!(w > 0)) continue;
      outside[cell] = Math.min(outside[cell]!, Math.max(0, beyond - full, past[cell]!));
      const s = along[cell]!;
      const target = at(s, (k) => profile[vertices[k]!]!) + at(s, (k) => cross[k]!) * side[cell]!;
      const k = w / (1 + Math.max(0, beyond)) ** 2;
      weights[cell]! += k;
      targets[cell]! += k * target;
      most[cell] = Math.max(most[cell]!, w);
    }
  });
  const graded = raw.slice();
  for (let cell = 0; cell < cells; cell++) {
    const w = most[cell]!;
    if (!(w > 0)) continue;
    const change = targets[cell]! / weights[cell]! - grid.baseM - raw[cell]!;
    const bound = outside[cell]!
      ? Math.max(w * grading.shoulderDropM, Math.abs(change) - grading.bankSlope * outside[cell]!)
      : Infinity;
    graded[cell] = raw[cell]! + Math.max(-bound, Math.min(bound, w * change));
  }
  return graded;
}

/** The graded ground, easing back to the bare one over `edgeM` inside the box and bare from its edge
 * out (`CityGeometry.groundMeets`). */
function ungradedAt(
  box: CityGeometry['groundMeets'],
  { originM, cellM, cols }: NonNullable<CityGeometry['terrain']>,
  raw: Float64Array,
  graded: Float64Array,
  edgeM = 30,
) {
  if (!box) return graded;
  return graded.map((h, i) => {
    const x = originM.x + (i % cols) * cellM,
      y = originM.y + Math.floor(i / cols) * cellM;
    // The grid's lines lie on the edge to a few centimetres.
    const inside = Math.min(x - box.min.x, box.max.x - x, y - box.min.y, box.max.y - y) - 0.5;
    return raw[i]! + (h - raw[i]!) * Math.min(1, Math.max(0, inside / edgeM));
  });
}

/**
 * A bridge over a gorge stands at the gorge's rims. A mapped bridge often starts down the gorge's
 * side, where the ground under its abutments lies: its approach followed the ground down and
 * climbed steeply onto a deck that sat below the rims. Walking from each abutment (a node at grade
 * a bridge road ends at) along the road leading straight away from the bridge, the rim is where the
 * ground stops rising more steeply than `grading.rimGrade`; the abutment is raised to the lowest
 * height from which the approach climbs to the ground at `grading.approachGrade` at most, by the
 * rim, and the approach's profile is raised to that climb where the ground lies below it (the
 * grid then fills the ground beside it: an embankment). Only abutments the bridge's ground falls
 * `gorgeDepthM` below are raised; `bridgeSpans` then spans the gorge from them.
 */
/** The unit direction a line leaves its start (or its end) in. */
function leave(line: readonly Vec2[], forward: boolean) {
  const a = forward ? line[0]! : line.at(-1)!;
  for (let i = 1; i < line.length; i++) {
    const b = forward ? line[i]! : line.at(-1 - i)!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length > 0.5) return { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  }
  return undefined;
}

interface Leaving {
  chain: number;
  forward: boolean;
  /** The direction it leaves the node in. */
  out: Vec2 | undefined;
}

function raiseAbutments(
  city: CompiledCity,
  chains: readonly { road: CRoad; lengthM: number; vertices: number[] }[],
  leaving: readonly Leaving[][],
  value: number[],
  held: readonly boolean[],
  ground: (p: Vec2) => number,
) {
  const raised = new Set<number>();
  for (const bridge of city.roads) {
    if (bridge.grade < 1) continue;
    const under = (() => {
      let lowest = Infinity;
      const cumulative = cumulativeLengths(bridge.reference);
      for (let s = 0; s <= cumulative.at(-1)!; s += grading.sampleM)
        lowest = Math.min(lowest, ground(pointAtDistance(bridge.reference, cumulative, s)));
      return lowest;
    })();
    for (const forward of [true, false]) {
      const abutment = forward ? bridge.from : bridge.to;
      if (city.nodes[abutment]!.grade !== 0) continue;
      const into = leave(bridge.reference, forward);
      if (!into) continue;
      // The road leading straight away from the bridge, its vertices and their distances (and,
      // to be raised alike, those of the roads beside it: a street's other direction).
      const path = [{ vertex: abutment, d: 0 }],
        beside: { vertex: number; d: number }[] = [];
      const visited = new Set([abutment]);
      let at = abutment,
        heading = { x: -into.x, y: -into.y },
        d = 0;
      while (d < grading.rimSearchM) {
        let best: Leaving | undefined,
          straightest = Math.SQRT1_2;
        const ahead = leaving[at]!.filter(
          ({ out }) => !!out && out.x * heading.x + out.y * heading.y > Math.SQRT1_2,
        );
        for (const option of ahead) {
          const cos = option.out!.x * heading.x + option.out!.y * heading.y;
          if (cos >= straightest) [best, straightest] = [option, cos];
        }
        if (!best) break;
        const orderOf = ({ chain, forward }: Leaving) =>
          forward ? chains[chain]!.vertices : [...chains[chain]!.vertices].reverse();
        for (const option of ahead) {
          if (option === best) continue;
          const order = orderOf(option),
            step = chains[option.chain]!.lengthM / (order.length - 1);
          for (let k = 1; k < order.length - 1; k++)
            beside.push({ vertex: order[k]!, d: d + k * step });
        }
        const { road, lengthM } = chains[best.chain]!;
        const order = orderOf(best);
        const step = lengthM / (order.length - 1);
        for (let k = 1; k < order.length; k++) path.push({ vertex: order[k]!, d: d + k * step });
        d += lengthM;
        at = order.at(-1)!;
        const back = leave(road.reference, !best.forward);
        if (!back || visited.has(at)) break;
        visited.add(at);
        heading = { x: -back.x, y: -back.y };
      }
      const rise = (k: number) => {
        const j = path.findIndex((p) => p.d >= path[k]!.d + 2 * grading.sampleM);
        return j < 0
          ? undefined
          : (value[path[j]!.vertex]! - value[path[k]!.vertex]!) / (path[j]!.d - path[k]!.d);
      };
      let rim = -1;
      for (let k = 0; k < path.length; k++) {
        const r = rise(k);
        if (r === undefined) break;
        if (r < grading.rimGrade) {
          rim = k;
          break;
        }
      }
      if (rim <= 0) continue;
      let top = -Infinity;
      for (let k = 0; k <= rim; k++)
        top = Math.max(top, value[path[k]!.vertex]! - grading.approachGrade * path[k]!.d);
      if (top - value[abutment]! < 0.5 || under > top - gorgeDepthM) continue;
      value[abutment] = top;
      raised.add(abutment);
      // The approach climbs from the abutment until it meets the ground.
      const meets = path.find(
        (p, k) =>
          k > 0 && (value[p.vertex]! >= top + grading.approachGrade * p.d || !!held[p.vertex]),
      );
      for (const p of [...path, ...beside])
        if (p.d > 0 && p.d < (meets?.d ?? Infinity))
          value[p.vertex] = Math.max(value[p.vertex]!, top + grading.approachGrade * p.d);
    }
  }
  return raised;
}

/**
 * On terrain, the line each bridge spans. Heights above the ground are measured, everywhere else,
 * from the ground under the point; under a bridge over a gorge (Ithaca's creeks run 10 to 30 m
 * down) that is the gorge's floor, so a deck profiled above it ran down one side and up the other.
 * A bridge instead stands on the line between its abutments: the ground where it lands at each end,
 * joined straight along it, and its profile (the grade's, or `profileBridges`') is measured from
 * that line. Its structure is every way of the bridge grade joined through raised nodes; a node at
 * grade, or one a way at grade meets, is an abutment, and the line through a raised node is the
 * mean of its neighbours' by length (a straight line along a chain, a weighted one at a raised
 * junction), never below the ground there. A footbridge's (TASK-515's footways beside a road bridge
 * included) is joined through raised walk nodes alike, and where it runs abreast of a road bridge
 * (within `sidewalkM` of the carriageway and within 15 degrees of it) it takes the road's line, so
 * road and footway stay one deck. Beside a track on its bridge it takes the track's (`trackSpans`), on
 * Earth. Render only; heights above these lines take their place in `RoadHeight.ground` and
 * `walkGround`.
 */
export interface BridgeSpans {
  terrain: Terrain;
  /** By road index, the bridge roads': the line's height at station `s`. */
  roads: (((s: number) => number) | undefined)[];
  /** By node index, the raised nodes on a bridge: the line's height there. */
  nodes: (number | undefined)[];
  /** By walk link index, the footbridges': the line's height `s` along the link. */
  walks: (((s: number) => number) | undefined)[];
  /** By walk node index, the raised walk nodes on a footbridge (or on a road bridge). */
  walkNodes: (number | undefined)[];
  /** By walk link index, a footbridge's grade profile above its line (its layer's, scaled as a road
   * bridge's is), and by walk node index, a raised walk node's. */
  walkProfiles: (RoadProfile | undefined)[];
  walkNodeBase: (number | undefined)[];
  /** The road bridge a point of a walk `widthM` wide (heading `heading`) runs abreast of, and the
   * station there. `layer`: the walk's, which the road must have too where the source asks for it
   * (`CityGeometry.spansByLayer`). */
  beside: (
    p: Vec2,
    widthM: number,
    heading?: number,
    layer?: number,
  ) => { road: number; s: number } | undefined;
  /** By walk node index, the highest layer of the footbridges there. */
  walkLayers: readonly number[];
  /** Whether a track's deck carries the walk link `s` along it, or the walk node. */
  onTrack: (link: number, s: number) => boolean;
  nodeOnTrack: ReadonlySet<number>;
}

/** The values at a graph's free vertices that are the mean of their neighbours' (weighted by
 * inverse length), no lower than `floor`, with `pinned` held; a vertex no pin reaches has none. */
function spanLevels(
  count: number,
  edges: readonly (readonly [number, number, number])[],
  pinned: ReadonlyMap<number, number>,
  floor: (v: number) => number,
) {
  const around: [number, number][][] = Array.from({ length: count }, () => []);
  for (const [a, b, lengthM] of edges) {
    const w = 1 / Math.max(0.1, lengthM);
    around[a]!.push([b, w]);
    around[b]!.push([a, w]);
  }
  const value: (number | undefined)[] = new Array<number | undefined>(count);
  const order = [...pinned.keys()];
  for (const [v, h] of pinned) value[v] = h;
  for (let k = 0; k < order.length; k++)
    for (const [w] of around[order[k]!]!)
      if (value[w] === undefined) {
        value[w] = value[order[k]!];
        order.push(w);
      }
  const free = order.filter((v) => !pinned.has(v));
  for (let pass = 0; pass < 10000 && free.length; pass++) {
    let change = 0;
    for (const v of free) {
      let sum = 0,
        weight = 0;
      for (const [w, k] of around[v]!) {
        sum += k * value[w]!;
        weight += k;
      }
      const h = Math.max(sum / weight, floor(v));
      change = Math.max(change, Math.abs(h - value[v]!));
      value[v] = h;
    }
    if (change < 1e-9) break;
  }
  return value;
}

/** A bridge spans the line between its abutments (`bridgeSpans`) where the ground under it falls
 * this far below that line somewhere: a gorge or a valley, not a stream's bank or a dip in the
 * terrain grid under a bridge at grade with its approaches, which keeps its heights. */
export const gorgeDepthM = 2;

/** Owner 2026-12-21: a footbridge with most of its length within this of a weir, dam or lock
 * gate line, running along it, is that barrier's walkway (`bridgeSpans`). */
export const overBarrierM = 8;

/** Whether most of footbridge `l` runs along one of `lines` (within `overBarrierM`, within 30
 * degrees of it). */
function alongBarrier(l: CWalkLink, lines: readonly (readonly Vec2[])[]) {
  const box = boxOf(l.line);
  const near = lines.filter((line) => {
    const b = boxOf(line);
    return (
      b.minX - overBarrierM <= box.maxX &&
      box.minX <= b.maxX + overBarrierM &&
      b.minY - overBarrierM <= box.maxY &&
      box.minY <= b.maxY + overBarrierM
    );
  });
  if (!near.length || !(l.lengthM > 0)) return false;
  const count = Math.max(1, Math.ceil(l.lengthM / liftStepM));
  let on = 0;
  for (let i = 0; i <= count; i++) {
    const s = (i * l.lengthM) / count;
    const p = pointAtDistance(l.line, l.cumulative, s),
      heading = headingAtDistance(l.line, l.cumulative, s);
    if (
      near.some((line) => {
        const n = nearestOnPolyline(line, p);
        return (
          n.away <= overBarrierM &&
          Math.abs(Math.sin(heading - Math.atan2(n.direction.y, n.direction.x))) < 0.5
        );
      })
    )
      on++;
  }
  return on * 2 > count + 1;
}

export function bridgeSpans(
  city: CompiledCity,
  terrain: Terrain,
  roadHeights: RoadHeight[],
  nodeHeights: number[],
  barrierLines: readonly (readonly Vec2[])[] = [],
  byLayer = false,
  trackDeck?: TrackDeckAt,
  /** Where the ground ends and a bridge with it, and the roads with tracks, which end on the ground there;
   * and the ground that a bridge is open over. */
  edge?: {
    ground?: CityGeometry['groundMeets'];
    landing?: ReadonlyMap<number, number>;
    open?: Terrain;
  },
): BridgeSpans {
  const ground = (p: Vec2) => terrain.groundAt(p.x, p.y);
  const under = (p: Vec2) => (edge?.open ?? terrain).groundAt(p.x, p.y);
  const lengthOf = (r: CRoad) => r.stations.at(-1)! - r.stations[0]!;
  const samples = (lengthM: number) => {
    const count = Math.max(1, Math.ceil(lengthM / liftStepM));
    return Array.from({ length: count + 1 }, (_, i) => (i * lengthM) / count);
  };
  /** How far the ground under a span falls below it at most. */
  const depthUnder = (lengthM: number, span: (s: number) => number, at: (s: number) => Vec2) =>
    Math.max(...samples(lengthM).map((s) => span(s) - under(at(s))));
  // The grade profile above the span (a layer's 5 m) is what a bridge clears where nothing under
  // it asks more; over a gorge the span already clears it. Each structure keeps the share of its
  // profile the ground under its deck (where the profile is within a tenth of its top, not on its
  // ramps) still lacks, at the point that lacks most: all of it over flat ground, none over a gorge
  // deeper than the profile.
  const lacking = (
    lengthM: number,
    profile: (s: number) => number,
    span: (s: number) => number,
    at: (s: number) => Vec2,
  ) => {
    const stations = samples(lengthM);
    const heights = stations.map(profile);
    const top = Math.max(...heights);
    let share = 0;
    for (const [i, s] of stations.entries())
      if (heights[i]! >= 0.9 * top && heights[i]! > 0)
        share = Math.max(share, 1 - (span(s) - under(at(s))) / heights[i]!);
    return Math.min(1, share);
  };

  // The road bridges: their abutments, the line through their raised nodes, and their structures.
  const bridge = city.roads.filter((r) => r.grade >= 1);
  const onBridge = city.nodes.map(() => false),
    atGrade = city.nodes.map(() => false);
  for (const r of city.roads)
    for (const n of [r.from, r.to]) (r.grade >= 1 ? onBridge : atGrade)[n] = true;
  const abutment = (n: number) => city.nodes[n]!.grade < 1 || atGrade[n]!;
  const pinned = new Map<number, number>();
  for (const n of city.nodes)
    if (onBridge[n.idx] && abutment(n.idx)) pinned.set(n.idx, ground(n.pos));
  // Cut at the edge of the ground, one with tracks comes down with them, and over water it runs on level.
  const box = edge?.ground;
  const cut = new Set(
    bridge
      .flatMap((r) => (box && edge.landing?.has(r.idx) ? [r.from, r.to] : []))
      .filter((n) => {
        const { x, y } = city.nodes[n]!.pos;
        const inside = Math.min(x - box!.min.x, box!.max.x - x, y - box!.min.y, box!.max.y - y);
        return !abutment(n) && inside < 1;
      }),
  );
  for (const n of cut) {
    const { pos } = city.nodes[n]!;
    nodeHeights[n] = 0;
    if (terrain.waterAt?.(pos.x, pos.y) !== undefined) continue;
    atGrade[n] = true;
    pinned.set(n, ground(pos));
  }
  for (const r of cut.size ? bridge : []) {
    const height = roadHeights[r.idx]!;
    if (cut.has(r.from)) [height.fromM, height.fromSlope] = [0, 0];
    if (cut.has(r.to)) [height.toM, height.toSlope] = [0, 0];
  }
  const levels = spanLevels(
    city.nodes.length,
    bridge.map((r) => [r.from, r.to, lengthOf(r)] as const),
    pinned,
    (n) => ground(city.nodes[n]!.pos),
  );
  const roads: BridgeSpans['roads'] = city.roads.map(() => undefined);
  const pointAt = new Map<CRoad, (s: number) => Vec2>();
  for (const r of bridge) {
    const lengthM = lengthOf(r);
    const cumulative = cumulativeLengths(r.reference);
    const at = (s: number) => pointAtDistance(r.reference, cumulative, s + r.stations[0]!);
    pointAt.set(r, at);
    // An abutment's end lies on the ground where the road meets it, past its junction.
    const [a, b] = [r.from, r.to].map((n, end) =>
      abutment(n) ? ground(at(end ? lengthM : 0)) : levels[n],
    );
    if (a === undefined || b === undefined || !(lengthM > 0)) continue;
    roads[r.idx] = (s) => a + (b - a) * Math.max(0, Math.min(1, s / lengthM));
  }
  const roadGroup = new UnionFind(city.roads.length);
  if (byLayer) {
    const ways = bridge.flatMap((r): SpanWay[] => {
      const own = roads[r.idx];
      if (!own) return [];
      const ring = [...r.surface, r.surface[0]!];
      const halfM = Math.max(...ring.map((p) => nearestOnPolyline(r.reference, p).away));
      const [grade, lengthM] = [roadRampGrade(r), lengthOf(r)];
      return [
        { ...{ idx: r.idx, from: r.from, to: r.to, layer: r.grade, line: r.reference }, halfM, own, grade, lengthM, start: r.stations[0]! }, // prettier-ignore
      ];
    });
    const common = together(ways, [...pinned.keys()], carriagewayGapM);
    for (const [idx, line] of common.lines) roads[idx] = line;
    for (const [n, h] of common.nodes) levels[n] = h;
    for (const [a, b] of common.pairs) roadGroup.join(a, b);
  }
  const throughNode = new Map<number, number>();
  for (const r of bridge)
    for (const n of [r.from, r.to]) {
      if (abutment(n) || !roads[r.idx]) continue;
      const other = throughNode.get(n);
      if (other === undefined) throughNode.set(n, r.idx);
      else roadGroup.join(other, r.idx);
    }
  const roadDepth = new Map<number, number>();
  for (const r of bridge) {
    if (!roads[r.idx]) continue;
    const g = roadGroup.find(r.idx);
    const depth = depthUnder(lengthOf(r), roads[r.idx]!, pointAt.get(r)!);
    roadDepth.set(g, Math.max(roadDepth.get(g) ?? -Infinity, depth));
  }
  for (const r of bridge)
    if (roads[r.idx] && roadDepth.get(roadGroup.find(r.idx))! < gorgeDepthM)
      roads[r.idx] = undefined;
  const spanning = bridge.filter((r) => roads[r.idx]);
  const nodes: BridgeSpans['nodes'] = city.nodes.map(() => undefined);
  for (const [n, r] of throughNode) if (roads[r]) nodes[n] = levels[n];

  const roadShare = new Map<number, number>();
  for (const r of spanning) {
    const share = lacking(
      lengthOf(r),
      (s) => profileHeightAt(roadHeights[r.idx]!, s),
      roads[r.idx]!,
      pointAt.get(r)!,
    );
    const g = roadGroup.find(r.idx);
    roadShare.set(g, Math.max(roadShare.get(g) ?? 0, share));
  }
  const shareOf = (road: number) => roadShare.get(roadGroup.find(road))!;
  for (const [n, r] of throughNode) if (roads[r]) nodeHeights[n]! *= shareOf(r);
  for (const r of spanning) {
    const height = roadHeights[r.idx]!,
      share = shareOf(r.idx);
    height.deckM *= share;
    if (!abutment(r.from)) {
      height.fromM = nodeHeights[r.from]!;
      height.fromSlope = (height.fromSlope ?? 0) * share;
    }
    if (!abutment(r.to)) {
      height.toM = nodeHeights[r.to]!;
      height.toSlope = (height.toSlope ?? 0) * share;
    }
  }

  // A point of a footbridge abreast of a road bridge (within `sidewalkM` of its paved edge, and
  // running within 15 degrees of it): the road's line there.
  const rings = spanning.map((r) => [...r.surface, r.surface[0]!]);
  const lines = spanning.map((r) => cumulativeLengths(r.reference));
  const index = new Flatbush(Math.max(1, spanning.length));
  for (const ring of rings) {
    const b = boxOf(ring),
      reach = sidewalkM + 10;
    index.add(b.minX - reach, b.minY - reach, b.maxX + reach, b.maxY + reach);
  }
  if (!spanning.length) index.add(0, 0, 0, 0);
  index.finish();
  const beside = (p: Vec2, widthM: number, heading?: number, layer?: number) => {
    let best: { road: number; s: number } | undefined,
      nearestM = Infinity;
    for (const i of index.search(p.x, p.y, p.x, p.y)) {
      const r = spanning[i];
      if (!r || (byLayer && layer !== undefined && layer !== r.grade)) continue;
      const edge = pointInPolygon(p, rings[i]!) ? 0 : nearestOnPolyline(rings[i]!, p).away;
      const near = nearestOnPolyline(r.reference, p);
      const s = near.along - r.stations[0]!;
      if (s <= 0 || s >= lengthOf(r) || edge > sidewalkM + widthM || edge >= nearestM) continue;
      if (
        heading !== undefined &&
        Math.abs(Math.sin(heading - headingAtDistance(r.reference, lines[i]!, near.along))) >
          besideSin
      )
        continue;
      [best, nearestM] = [{ road: r.idx, s }, edge];
    }
    return best;
  };

  // The footbridges, alike: abutments on the ground, or abreast of a road bridge.
  const links = city.walk.links.filter((l) => l.kind !== 'steps' && isFootbridge(city, l));
  const walkLevel = walkLevels(city);
  const gradeOf = (l: CWalkLink): RoadProfile => ({
    lengthM: l.lengthM,
    fromM: walkLevel[l.from]! * 5,
    toM: walkLevel[l.to]! * 5,
    deckM: l.layer * 5,
  });
  // Owner 2026-12-21: a footbridge along a weir, dam or lock gate is one level deck over all its
  // bays, as high as its grade profile reaches over the ground anywhere along it (a pier, a
  // bank), not rising and sagging with the piers and the water under it. Its raised nodes are
  // held there, its line runs level between them and it keeps its whole profile.
  const along = barrierLines.length ? links.filter((l) => alongBarrier(l, barrierLines)) : [];
  const levelNodes = new Map<number, number>();
  if (along.length) {
    const group = new UnionFind(city.walk.links.length);
    const first = new Map<number, number>();
    for (const l of along)
      for (const n of [l.from, l.to]) {
        const other = first.get(n);
        if (other === undefined) first.set(n, l.idx);
        else group.join(other, l.idx);
      }
    const top = new Map<number, number>();
    for (const l of along) {
      const g = group.find(l.idx);
      for (const s of samples(l.lengthM)) {
        const h = ground(pointAtDistance(l.line, l.cumulative, s)) + profileHeightAt(gradeOf(l), s);
        top.set(g, Math.max(top.get(g) ?? -Infinity, h));
      }
    }
    for (const l of along)
      for (const n of [l.from, l.to])
        if (walkLevel[n]! >= 1) levelNodes.set(n, top.get(group.find(l.idx))!);
  }
  const levelled = new Set(along.map((l) => l.idx));
  const widest = city.walk.nodes.map(() => 0);
  for (const l of links) for (const n of [l.from, l.to]) widest[n] = Math.max(widest[n]!, l.widthM);
  const walkLayers = city.walk.nodes.map(() => 0);
  for (const l of links)
    for (const n of [l.from, l.to]) walkLayers[n] = Math.max(walkLayers[n]!, l.layer);
  const walkPins = new Map<number, number>();
  const onRoad = new Set<number>(),
    nodeOnTrack = new Set<number>();
  const onTrack = new Map<number, { step: number; at: Set<number> }>();
  for (const l of links)
    for (const n of [l.from, l.to]) {
      if (walkPins.has(n)) continue;
      const held = levelNodes.get(n);
      if (held !== undefined) {
        walkPins.set(n, held - walkLevel[n]! * 5);
        continue;
      }
      const p = city.walk.nodes[n]!.pos;
      const b = beside(p, widest[n]!, undefined, walkLayers[n]);
      if (b) {
        walkPins.set(n, roads[b.road]!(b.s));
        onRoad.add(n);
        continue;
      }
      const deck = trackDeck?.(p, 'beside', walkLayers[n], undefined, widest[n]! / 2);
      if (deck !== undefined) {
        walkPins.set(n, deck);
        onRoad.add(n);
        nodeOnTrack.add(n);
      } else if (walkLevel[n]! < 1) walkPins.set(n, ground(p));
    }
  const walkValues = spanLevels(
    city.walk.nodes.length,
    links.map((l) => [l.from, l.to, l.lengthM] as const),
    walkPins,
    (n) => ground(city.walk.nodes[n]!.pos),
  );
  const walks: BridgeSpans['walks'] = city.walk.links.map(() => undefined);
  // A footbridge's share of its profile: that of the road bridges it runs abreast of, or its own.
  const linkShare = new Map<number, number>();
  // A structure joins through its raised walk nodes; it spans where it runs abreast of a road
  // bridge that does, or over a gorge of its own.
  const walkGroup = new UnionFind(city.walk.links.length);
  const walkThrough = new Map<number, number>();
  const walkSpans = new Map<number, boolean>();
  for (const l of links) {
    const from = walkValues[l.from],
      to = walkValues[l.to];
    if (from === undefined || to === undefined || !(l.lengthM > 0)) continue;
    const stations = samples(l.lengthM),
      count = stations.length - 1,
      step = l.lengthM / count;
    const line = new Float64Array(count + 1).fill(NaN);
    [line[0], line[count]] = [from, to];
    let share: number | undefined;
    for (let i = 1; i < count; i++) {
      const p = pointAtDistance(l.line, l.cumulative, stations[i]!),
        heading = headingAtDistance(l.line, l.cumulative, stations[i]!);
      const b = beside(p, l.widthM, heading, l.layer);
      if (!b) {
        // Beside a track on its bridge the walk lies on the track's deck, whose height has the
        // track's profile in it already.
        const deck = trackDeck?.(p, 'beside', l.layer, heading, l.widthM / 2);
        if (deck === undefined) continue;
        line[i] = deck;
        share ??= 0;
        const on = onTrack.get(l.idx) ?? { step, at: new Set() };
        onTrack.set(l.idx, on);
        on.at.add(i);
        continue;
      }
      line[i] = roads[b.road]!(b.s);
      share = Math.max(share ?? 0, shareOf(b.road));
    }
    // Straight between the points it is known at.
    for (let i = 0, j; i < count; i = j) {
      for (j = i + 1; Number.isNaN(line[j]!); j++);
      for (let k = i + 1; k < j; k++)
        line[k] = line[i]! + ((line[j]! - line[i]!) * (k - i)) / (j - i);
    }
    const span = (s: number) => {
      const x = Math.max(0, Math.min(count, s / step)),
        i = Math.min(count - 1, Math.floor(x));
      return line[i]! + (line[i + 1]! - line[i]!) * (x - i);
    };
    const at = (s: number) => pointAtDistance(l.line, l.cumulative, s);
    walks[l.idx] = span;
    linkShare.set(
      l.idx,
      levelled.has(l.idx)
        ? 1
        : (share ?? lacking(l.lengthM, (s) => profileHeightAt(gradeOf(l), s), span, at)),
    );
    for (const n of [l.from, l.to]) {
      if (walkLevel[n]! < 1 && !onRoad.has(n)) continue;
      const other = walkThrough.get(n);
      if (other === undefined) walkThrough.set(n, l.idx);
      else walkGroup.join(other, l.idx);
    }
    walkSpans.set(
      l.idx,
      share !== undefined ||
        levelled.has(l.idx) ||
        onRoad.has(l.from) ||
        onRoad.has(l.to) ||
        depthUnder(l.lengthM, span, at) >= gorgeDepthM,
    );
  }
  const spannedGroups = new Set(
    [...walkSpans].filter(([, spans]) => spans).map(([i]) => walkGroup.find(i)),
  );
  const walkNodes: BridgeSpans['walkNodes'] = city.walk.nodes.map(() => undefined);
  const nodeShare = new Map<number, number>();
  for (const [i, share] of linkShare) {
    if (!spannedGroups.has(walkGroup.find(i))) {
      walks[i] = undefined;
      linkShare.delete(i);
      continue;
    }
    // A raised walk node keeps the least share of the links it joins, so no link dips to it.
    for (const n of [city.walk.links[i]!.from, city.walk.links[i]!.to]) {
      walkNodes[n] = walkValues[n];
      nodeShare.set(n, Math.min(nodeShare.get(n) ?? 1, share));
    }
  }
  for (const n of levelNodes.keys()) if (nodeShare.has(n)) nodeShare.set(n, 1);
  const walkProfiles: BridgeSpans['walkProfiles'] = city.walk.links.map(() => undefined);
  for (const [i, share] of linkShare) {
    const l = city.walk.links[i]!,
      grade = gradeOf(l);
    walkProfiles[i] = {
      lengthM: l.lengthM,
      fromM: grade.fromM * nodeShare.get(l.from)!,
      toM: grade.toM * nodeShare.get(l.to)!,
      deckM: grade.deckM * share,
    };
  }
  const walkNodeBase: BridgeSpans['walkNodeBase'] = city.walk.nodes.map(() => undefined);
  for (const [n, share] of nodeShare) walkNodeBase[n] = walkLevel[n]! * 5 * share;
  return {
    ...{ terrain, roads, nodes, walks, walkNodes, walkProfiles, walkNodeBase, beside },
    ...{ walkLayers, nodeOnTrack },
    onTrack: (link, s) => {
      const on = onTrack.get(link);
      return !!on?.at.has(Math.round(s / on.step));
    },
  };
}

/** Beside a track's centre line its bridge's deck reaches so far, metres. */
const railDeckReachM = 8;

/**
 * On terrain, the lines the tracks' bridges span, as `bridgeSpans` has them for the roads: without them a
 * track lies as high over the ground under it as the network has it, down one side of a gorge and up the
 * other. A structure is every bridge joined through nodes where no other track meets it, straight between
 * the ground at its ends; it spans where the ground falls `gorgeDepthM` below that line. There the network's
 * profile counts only by the share of it that the ground lacks where it is deepest (a track's profile is at
 * its full height over the abutments already, where nothing passes under it), and the ramps that lead up to
 * it are as much lower.
 */
function trackSpans(
  graph: RailGraph,
  terrain: Terrain,
  rails: RailHeights,
  carried?: TrackTops,
  open = terrain,
) {
  const onRoads = carried?.decks ?? new Map<number, Float64Array>();
  const layerOf = (t: RailGraph['tracks'][number]) => carried?.layers.get(t.idx) ?? t.layer;
  const ground = (p: Vec2) => open.groundAt(p.x, p.y);
  const { bridges, isBridge, group, abutments } = trackBridges(graph);
  const { ends, lineOf } = trackLines(graph, terrain);
  const stations = (t: RailGraph['tracks'][number]) => stationsOn(t.lengthM);
  const under = (t: RailGraph['tracks'][number], s: number) =>
    lineOf(t, s) - ground(pointAtDistance(t.line, t.cumulative, s));
  const depths = new Map<number, number>();
  for (const t of bridges) {
    if (!ends.has(t.idx)) continue;
    const g = group.find(t.idx);
    depths.set(g, Math.max(depths.get(g) ?? 0, ...stations(t).map((s) => under(t, s))));
  }
  const spanning = bridges.filter(
    (t) => onRoads.has(t.idx) || (ends.has(t.idx) && depths.get(group.find(t.idx))! >= gorgeDepthM),
  );
  const spans = new Set(spanning.map((t) => t.idx));

  const near = graph.tracks.filter((t) => trackGrade(t) !== 'tunnel');
  const index = new Flatbush(Math.max(1, near.length));
  for (const t of near) {
    const b = boxOf(t.line),
      r = railDeckReachM;
    index.add(b.minX - r, b.minY - r, b.maxX + r, b.maxY + r);
  }
  if (!near.length) index.add(0, 0, 0, 0);
  index.finish();
  // Tracks abreast on one layer lie on one deck, though each has its own ground at its ends.
  const ways = spanning
    .filter((t) => !onRoads.has(t.idx))
    .map((t): SpanWay => ({
      ...{ idx: t.idx, from: t.fromNode, to: t.toNode, layer: t.layer, line: t.line, start: 0 },
      ...{ lengthM: t.lengthM, halfM: 0, own: (s) => lineOf(t, s) },
      grade: railGrade.maxGrade(t.kind),
    }));
  const common = together(ways, abutments, railDeckReachM);
  const deckLine = (t: RailGraph['tracks'][number], s: number) => {
    const top = onRoads.get(t.idx);
    return top ? sampledAt(top, s / t.lengthM) : common.lines.get(t.idx)!(s);
  };
  /** The line of a track's bridge at a place, or without a track that of the nearest one's (`deck`: of the
   * nearest bridge's, whatever passes under it). */
  const lineAt = (p: Vec2, track?: number, deck = false) => {
    if (track !== undefined && !spans.has(track)) return undefined;
    let best: { t: RailGraph['tracks'][number]; along: number } | undefined,
      away = railDeckReachM;
    if (track === undefined) {
      for (const i of index.search(p.x, p.y, p.x, p.y)) {
        const t = near[i];
        const on = t && (!deck || isBridge.has(t.idx)) && nearestOnPolyline(t.line, p);
        if (on && on.away < away) [best, away] = [{ t, along: on.along }, on.away];
      }
      if (!best || !spans.has(best.t.idx)) return undefined;
    } else {
      const t = graph.tracks[track]!;
      best = { t, along: nearestOnPolyline(t.line, p).along };
    }
    return deckLine(best.t, best.along);
  };

  const tops = new Map<number, number>();
  for (const t of spanning) {
    const g = group.find(t.idx);
    tops.set(g, Math.max(tops.get(g) ?? 0, ...rails.profiles[t.idx]!));
  }
  const shareOf = (t: number) => {
    if (!spans.has(t)) return 1;
    // The road's height has in it what it clears.
    if (onRoads.has(t)) return 0;
    const g = group.find(t);
    return Math.max(0, 1 - depths.get(g)! / (tops.get(g)! || 1));
  };
  const over = (rail: RailHeights): RailHeights => {
    if (!spanning.length) return rail;
    // A ramp has the share of the bridge it leads to, and between two it goes from one to the other.
    const nodes = new Map<number, number>();
    const heap = new MinHeap();
    const away = new Map<number, number>();
    for (const t of bridges)
      for (const n of [t.fromNode, t.toNode]) {
        nodes.set(n, Math.max(nodes.get(n) ?? 0, shareOf(t.idx)));
        if (!away.has(n)) heap.push(n, 0);
        away.set(n, 0);
      }
    for (let n = heap.pop(); n !== undefined; n = heap.pop()) {
      const d = heap.cost;
      if (d > away.get(n)!) continue;
      for (const i of graph.nodes[n]!.tracks) {
        const t = graph.tracks[i]!;
        const to = t.fromNode === n ? t.toNode : t.fromNode;
        if (d + t.lengthM >= (away.get(to) ?? Infinity)) continue;
        away.set(to, d + t.lengthM);
        nodes.set(to, nodes.get(n)!);
        heap.push(to, d + t.lengthM);
      }
    }
    const profiles = graph.tracks.map((t) => {
      const profile = rail.profiles[t.idx]!;
      const [a, b] = isBridge.has(t.idx)
        ? [shareOf(t.idx), shareOf(t.idx)]
        : [nodes.get(t.fromNode) ?? 1, nodes.get(t.toNode) ?? 1];
      const approach = carried?.approaches.get(t.idx);
      if (!approach && ((a === 1 && b === 1) || !profile.some((h) => h > 0))) return profile;
      const points = profile.length > 1 ? profile : Float64Array.of(profile[0]!, profile[0]!);
      const ramp = points.map((h, i) =>
        h > 0 ? h * (a + ((b - a) * i) / (points.length - 1)) : h,
      );
      // Down from a road's deck, and up to the next bridge.
      const fine = approach && approach.length >= ramp.length ? approach : ramp;
      return approach
        ? fine.map((_, i) =>
            Math.max(...[approach, ramp].map((of) => sampledAt(of, i / (fine.length - 1)))),
          )
        : ramp;
    });
    return { ...rail, profiles };
  };
  const spanned = over(rails);
  /** The top of a spanning bridge's deck at a place on it, or also `beside` it, by the nearest track on
   * `layer` that runs along `heading` there (any where they are not given). */
  const deckAt = (
    p: Vec2,
    reach: 'on' | 'beside',
    layer?: number,
    heading?: number,
    /** From the place to the edge of what lies there. */
    halfM = 0,
  ) => {
    let best: number | undefined,
      nearestM = Infinity;
    for (const i of index.search(p.x - halfM, p.y - halfM, p.x + halfM, p.y + halfM)) {
      const t = near[i];
      if (!t || !spans.has(t.idx) || (layer !== undefined && layerOf(t) !== layer)) continue;
      const on = nearestOnPolyline(t.line, p);
      const reachM = reach === 'on' ? bedWidthM(t) / 2 + trackDeckM : railDeckReachM + halfM;
      if (on.along <= 0 || on.along >= t.lengthM || on.away > reachM || on.away >= nearestM)
        continue;
      if (heading !== undefined && !alike(heading, on.direction)) continue;
      [best, nearestM] = [deckLine(t, on.along) + railHeightAt(spanned, t, on.along), on.away];
    }
    return best;
  };
  const riseAt = (p: Vec2, track: number) => {
    if (onRoads.has(track)) return 0;
    const t = graph.tracks[track]!;
    return spans.has(track) && !shareOf(track)
      ? common.rise(track, nearestOnPolyline(t.line, p).along)
      : Infinity;
  };
  return { lineAt, over, deckAt, riseAt };
}
type TrackDeckAt = ReturnType<typeof trackSpans>['deckAt'];

/** The tracks' bridges, and the nodes where one comes to the ground: another track's or the last. */
function trackBridges(graph: RailGraph) {
  const bridges = graph.tracks.filter((t) => trackGrade(t) === 'bridge' && t.lengthM > 0);
  const isBridge = new Set(bridges.map((t) => t.idx));
  const abutments = new Set<number>();
  const group = new UnionFind(graph.tracks.length);
  for (const t of bridges)
    for (const n of [t.fromNode, t.toNode]) {
      const { tracks } = graph.nodes[n]!;
      if (tracks.length < 2 || tracks.some((other) => !isBridge.has(other))) abutments.add(n);
      else for (const other of tracks) group.join(other, t.idx);
    }
  return { bridges, isBridge, group, abutments };
}

/** The straight lines of the tracks' bridges from the ground at one end to that at the other. */
function trackLines(graph: RailGraph, terrain: Terrain) {
  const ground = (n: number) => terrain.groundAt(graph.nodes[n]!.pos.x, graph.nodes[n]!.pos.y);
  const { bridges, abutments } = trackBridges(graph);
  const levels = spanLevels(
    graph.nodes.length,
    bridges.map((t) => [t.fromNode, t.toNode, t.lengthM] as const),
    new Map([...abutments].map((n) => [n, ground(n)])),
    ground,
  );
  const ends = new Map<number, readonly [number, number]>();
  for (const t of bridges) {
    const [a, b] = [levels[t.fromNode], levels[t.toNode]];
    if (a !== undefined && b !== undefined) ends.set(t.idx, [a, b]);
  }
  const lineOf = (t: RailGraph['tracks'][number], s: number) => {
    const [a, b] = ends.get(t.idx)!;
    return a + (b - a) * Math.max(0, Math.min(1, s / t.lengthM));
  };
  return { ends, lineOf };
}

/** Stations `liftStepM` apart or a little less, from 0 to the length. */
const stationsOn = (lengthM: number) => {
  const count = Math.max(1, Math.ceil(lengthM / liftStepM));
  return Array.from({ length: count + 1 }, (_, i) => (i * lengthM) / count);
};
/** Even samples at a share of their length. */
const sampledAt = (samples: Float64Array, share: number) => {
  const x = Math.max(0, Math.min(1, share)) * (samples.length - 1),
    i = Math.min(samples.length - 2, Math.floor(x));
  return samples[i]! + (samples[i + 1]! - samples[i]!) * (x - i);
};
const alike = (heading: number, { x, y }: Vec2) =>
  Math.abs(Math.sin(heading - Math.atan2(y, x))) <= besideSin;

/** A bridge's way with the line it would span alone. */
interface SpanWay {
  idx: number;
  from: number;
  to: number;
  layer: number;
  line: readonly Vec2[];
  /** Where on its line it starts. */
  start: number;
  lengthM: number;
  /** From its line to its edge. */
  halfM: number;
  own: (s: number) => number;
  /** The steepest it may be. */
  grade: number;
}

/** The ways of one kind no further apart than `gapM`, on one layer and side by side, lie on one deck: each
 * goes to the mean of their lines, from an abutment on at no more than its grade. The further a way is from
 * its ends the more it counts, so that one which is mapped shorter comes to the deck of the others. */
function together(ways: readonly SpanWay[], abutments: Iterable<number>, gapM: number) {
  /** So far a way can have come from its abutments, over or under its own line, at a node. */
  const room = new Map<number, number>();
  const around = new Map<number, [number, number][]>();
  const heap = new MinHeap();
  for (const { from, to, lengthM, grade } of ways)
    for (const [a, b] of [
      [from, to],
      [to, from],
    ] as const)
      around.set(a, [...(around.get(a) ?? []), [b, lengthM * grade]]);
  for (const n of abutments) {
    if (!around.has(n)) continue;
    room.set(n, 0);
    heap.push(n, 0);
  }
  for (let n = heap.pop(); n !== undefined; n = heap.pop()) {
    const at = heap.cost;
    if (at > room.get(n)!) continue;
    for (const [to, rise] of around.get(n)!)
      if (at + rise < (room.get(to) ?? Infinity)) {
        room.set(to, at + rise);
        heap.push(to, at + rise);
      }
  }
  const byIdx = new Map(ways.map((way) => [way.idx, way]));
  const rise = (idx: number, s: number) => {
    const { from, to, lengthM, grade } = byIdx.get(idx)!;
    return Math.min(
      (room.get(from) ?? Infinity) + s * grade,
      (room.get(to) ?? Infinity) + (lengthM - s) * grade,
    );
  };
  const index = new Flatbush(Math.max(1, ways.length));
  for (const { line, halfM } of ways) {
    const b = boxOf(line),
      r = halfM + gapM;
    index.add(b.minX - r, b.minY - r, b.maxX + r, b.maxY + r);
  }
  if (!ways.length) index.add(0, 0, 0, 0);
  index.finish();
  const pairs: [number, number][] = [];
  const samples = ways.map((way) => {
    const { idx, line, start, lengthM, layer, halfM, own } = way;
    const cumulative = cumulativeLengths(line);
    return Float64Array.from(stationsOn(lengthM), (s) => {
      const p = pointAtDistance(line, cumulative, start + s),
        heading = headingAtDistance(line, cumulative, start + s);
      const [alone, most] = [own(s), rise(idx, s)];
      const counts = Math.min(1000, most);
      let sum = alone * counts,
        weight = counts;
      for (const i of index.search(p.x - halfM, p.y - halfM, p.x + halfM, p.y + halfM)) {
        const other = ways[i];
        if (!other || other === way || other.layer !== layer) continue;
        const on = nearestOnPolyline(other.line, p),
          at = on.along - other.start;
        if (at <= 0 || at >= other.lengthM || on.away - halfM - other.halfM > gapM) continue;
        if (!alike(heading, on.direction)) continue;
        const k = Math.min(1000, rise(other.idx, at));
        sum += other.own(at) * k;
        weight += k;
        if (pairs.at(-1)?.[1] !== other.idx || pairs.at(-1)?.[0] !== idx)
          pairs.push([idx, other.idx]);
      }
      return weight ? alone + Math.max(-most, Math.min(most, sum / weight - alone)) : alone;
    });
  });
  // Where ways go on through a node between the ends, they meet.
  const nodes = new Map<number, number>();
  for (const n of around.keys()) {
    if (room.get(n) === 0) continue;
    const at = ways.flatMap(({ from, to }, i) => [
      ...(from === n ? [samples[i]![0]!] : []),
      ...(to === n ? [samples[i]!.at(-1)!] : []),
    ]);
    nodes.set(n, at.reduce((sum, h) => sum + h, 0) / at.length);
  }
  const lines = new Map<number, (s: number) => number>();
  ways.forEach(({ idx, from, to, lengthM }, i) => {
    const line = samples[i]!,
      last = line.length - 1;
    const [a, b] = [
      (nodes.get(from) ?? line[0]!) - line[0]!,
      (nodes.get(to) ?? line[last]!) - line[last]!,
    ];
    const met = line.map((h, k) => h + a * (1 - k / last) + b * (k / last));
    lines.set(idx, (s) => sampledAt(met, s / lengthM));
  });
  return { lines, nodes, pairs, rise };
}

/** The ground under a road that spans nothing: as the terrain has it (`at`), and the further the road is over it
 * (`blend`) the more straight from its one end to the other. */
function easedGround(city: CompiledCity, terrain: Terrain, road: CRoad, height: RoadHeight) {
  const cumulative = cumulativeLengths(road.reference);
  const at = (s: number) => {
    const p = pointAtDistance(road.reference, cumulative, s + road.stations[0]!);
    return terrain.groundAt(p.x, p.y);
  };
  const [from, to] = [road.from, road.to].map((n, end) => {
    const { grade, pos } = city.nodes[n]!;
    return grade ? terrain.groundAt(pos.x, pos.y) : at(end ? height.lengthM : 0);
  }) as [number, number];
  const linear = (s: number) => from + (to - from) * Math.max(0, Math.min(1, s / height.lengthM));
  const amplitude = Math.max(
    Math.abs(height.deckM),
    Math.abs(height.fromM),
    Math.abs(height.toM),
    ...(height.lift ?? []),
  );
  const blend = (s: number) =>
    amplitude ? Math.min(1, Math.abs(gradeAt(height, s)) / amplitude) : 0;
  const ground = amplitude ? (s: number) => at(s) * (1 - blend(s)) + linear(s) * blend(s) : at;
  return { ground, at, blend };
}

/** The tracks that lie on a road's bridge, and the roads that carry one. */
export interface TracksOnRoads {
  tracks: ReadonlySet<number>;
  /** By road, the steepest its tracks may be. */
  roads: ReadonlyMap<number, number>;
  /** By track, the layer of the deck it lies on. */
  layers: ReadonlyMap<number, number>;
  /** Whether a place lies beside one of them, as `trackSpans` has it for a walk. */
  isBeside: (p: Vec2, layer?: number, heading?: number, halfM?: number) => boolean;
  tops: (terrain: Terrain, surface: (road: number, s: number) => number) => TrackTops;
}
interface TrackTops {
  /** By track on a road's bridge, its height every `liftStepM`. */
  decks: ReadonlyMap<number, Float64Array>;
  /** By track at grade that leads up to one, its height over the ground every `liftStepM`. */
  approaches: ReadonlyMap<number, Float64Array>;
  layers: ReadonlyMap<number, number>;
}

/** On Earth, the tracks whose bridge runs beside a road's on its layer for the most of its length, or beside
 * such a track's: they are one bridge, and the track has the road's height. It is the road that has the ends
 * right: its ground is graded and its abutments are raised to the rim of a valley (`raiseAbutments`), and it
 * clears what it crosses. Where the track's own ground at its ends differs it goes from there to the deck at
 * its grade, outside the bridge where the road's ends beside it and the ground soon rises to it. A layer
 * says which of two ways is the higher where one crosses or covers the other: a track beside the road from
 * the one abutment to the other, and nowhere over or under it, lies on the same deck whatever its layer. */
function tracksOnRoads(city: CompiledCity, graph: RailGraph): TracksOnRoads {
  const { bridges, group, abutments } = trackBridges(graph);
  /** What a track can lie on or beside: a road, or a track that lies on one. */
  interface Carrier {
    road?: number;
    track?: number;
    layer: number;
    line: readonly Vec2[];
    start: number;
    lengthM: number;
    /** A road's paved edge. */
    ring?: readonly Vec2[];
    /** The nodes at its start and its end, and whether it comes to the ground there. */
    nodes: readonly [number, number];
    lands: readonly [boolean, boolean];
  }
  interface On {
    on: Carrier;
    s: number;
    awayM: number;
  }
  const beside = new Map<number, On[][]>();
  const roads = new Map<number, number>();
  const layers = new Map<number, number>();
  /** The node where a carrier comes to the ground beside a place: of a short one's two the nearer. */
  const landsBeside = ({ on, s }: On) => {
    const gaps = [s, on.lengthM - s].map((m, end) =>
      on.lands[end] && m <= railDeckReachM ? m : Infinity,
    ) as [number, number];
    return Math.min(...gaps) < Infinity ? on.nodes[gaps[1] < gaps[0] ? 1 : 0] : undefined;
  };
  const boxes = bridges.map((t) => boxOf(t.line));
  const findOn = (carriers: readonly Carrier[]) => {
    const index = new Flatbush(Math.max(1, carriers.length));
    for (const { ring, line } of carriers) {
      const b = boxOf(ring ?? line),
        r = railDeckReachM;
      index.add(b.minX - r, b.minY - r, b.maxX + r, b.maxY + r);
    }
    if (!carriers.length) index.add(0, 0, 0, 0);
    index.finish();
    // A bridge is every carrier of a layer that is joined to the others through nodes over the ground.
    const whole = new UnionFind(carriers.length);
    const through = new Map<string, number>();
    carriers.forEach(({ layer, nodes, lands }, i) =>
      nodes.forEach((n, end) => {
        if (lands[end]) return;
        const other = through.get(`${layer}:${n}`);
        if (other === undefined) through.set(`${layer}:${n}`, i);
        else whole.join(i, other);
      }),
    );
    const bridgeOf = new Map(carriers.map((on, i) => [on, whole.find(i)]));
    const placesOf = (t: RailGraph['tracks'][number], s: number): On[] => {
      const p = pointAtDistance(t.line, t.cumulative, s),
        heading = headingAtDistance(t.line, t.cumulative, s);
      return index.search(p.x, p.y, p.x, p.y).flatMap((i): On[] => {
        const on = carriers[i];
        if (!on) return [];
        const near = nearestOnPolyline(on.line, p);
        const along = near.along - on.start,
          s = Math.max(0, Math.min(on.lengthM, along));
        if (Math.abs(along - s) > railDeckReachM || !alike(heading, near.direction)) return [];
        const awayM = !on.ring
          ? near.away
          : pointInPolygon(p, on.ring)
            ? 0
            : nearestOnPolyline(on.ring, p).away;
        return awayM > railDeckReachM ? [] : [{ on, s, awayM }];
      });
    };
    const groups = new Map<number, { t: RailGraph['tracks'][number]; at: On[][] }[]>();
    bridges.forEach((t, i) => {
      if (beside.has(t.idx)) return;
      const { minX, minY, maxX, maxY } = boxes[i]!;
      const any = carriers.length && index.search(minX, minY, maxX, maxY).length;
      const at = stationsOn(t.lengthM).map((s) => (any ? placesOf(t, s) : []));
      const g = group.find(t.idx);
      groups.set(g, [...(groups.get(g) ?? []), { t, at }]);
    });
    /** Whether it runs for the most of its length where `is` has it. */
    const mostly = (
      links: readonly { t: RailGraph['tracks'][number]; at: On[][] }[],
      is: (on: On, t: RailGraph['tracks'][number]) => boolean,
    ) => {
      // prettier-ignore
      let on = 0,
        of = 0;
      for (const { t, at } of links) {
        const step = t.lengthM / (at.length - 1);
        on += step * at.filter((list) => list.some((place) => is(place, t))).length;
        of += step * at.length;
      }
      return on * 2 > of;
    };
    return [...groups.values()].flatMap((links) => {
      const places = links.flatMap(({ at }) => at);
      if (mostly(links, ({ on }, t) => on.layer === t.layer))
        return links.map(({ t, at }) => ({
          t,
          at: at.map((list) => list.filter(({ on }) => on.layer === t.layer)),
        }));
      // Else the nearest bridge of another layer that it runs beside from the one end to the other.
      let best: number | undefined,
        nearestM = Infinity;
      for (const bridge of new Set(places.flat().map(({ on }) => bridgeOf.get(on)!))) {
        const nearOn = (list: readonly On[]) =>
          list
            .filter(({ on }) => bridgeOf.get(on) === bridge)
            .reduce<On | undefined>((a, b) => (a && a.awayM <= b.awayM ? a : b), undefined);
        let sumM = 0;
        const clear = links.every(({ t, at }) =>
          at.every((list) => {
            const near = nearOn(list);
            sumM += near?.awayM ?? 0;
            return near && near.awayM > (near.on.ring ? 0 : bedWidthM(t));
          }),
        );
        if (!clear || sumM >= nearestM) continue;
        const ends = links.flatMap(({ t, at }) =>
          [t.fromNode, t.toNode].flatMap((n, end) =>
            abutments.has(n)
              ? [at[end ? at.length - 1 : 0]!.filter(({ on }) => bridgeOf.get(on) === bridge).map(landsBeside)] // prettier-ignore
              : [],
          ),
        );
        const landings = new Set(ends.flat().filter((n) => n !== undefined));
        if (landings.size < 2 || !ends.every((found) => found.some((n) => n !== undefined)))
          continue;
        [best, nearestM] = [bridge, sumM];
      }
      if (best === undefined) return [];
      const { layer } = carriers[best]!;
      for (const { t } of links) layers.set(t.idx, layer);
      return links.map(({ t, at }) => ({
        t,
        at: at.map((list) => list.filter(({ on }) => on.layer === layer)),
      }));
    });
  };
  let carriers = city.roads
    .filter((r) => r.grade >= 1 && r.surface.length > 2)
    .map((r): Carrier => ({
      ...{ road: r.idx, layer: r.grade, line: r.reference, ring: [...r.surface, r.surface[0]!] },
      ...{ start: r.stations[0]!, lengthM: r.stations.at(-1)! - r.stations[0]! },
      nodes: [r.from, r.to],
      lands: [city.nodes[r.from]!.grade < 1, city.nodes[r.to]!.grade < 1],
    }));
  while (carriers.length) {
    const found = findOn(carriers);
    for (const { t, at } of found) {
      beside.set(t.idx, at);
      for (const { on } of at.flat())
        if (on.road !== undefined)
          roads.set(on.road, Math.min(roads.get(on.road) ?? 1, railGrade.maxGrade(t.kind)));
    }
    carriers = found.map(({ t }) => ({
      ...{ track: t.idx, line: t.line, start: 0, lengthM: t.lengthM },
      layer: layers.get(t.idx) ?? t.layer,
      nodes: [t.fromNode, t.toNode],
      lands: [abutments.has(t.fromNode), abutments.has(t.toNode)],
    }));
  }
  const streets = city.roads.filter((r) => r.grade === 0 && r.surface.length > 2);
  const streetIndex = new Flatbush(Math.max(1, streets.length));
  for (const r of streets) {
    const b = boxOf(r.surface);
    streetIndex.add(b.minX, b.minY, b.maxX, b.maxY);
  }
  if (!streets.length) streetIndex.add(0, 0, 0, 0);
  streetIndex.finish();
  const streetsAt = (p: Vec2) =>
    streetIndex
      .search(p.x, p.y, p.x, p.y)
      .flatMap((i) => (streets[i] && pointInPolygon(p, streets[i].surface) ? [streets[i]] : []));
  /** The heights over the ground, by track, down from a deck at its end at a node, and how much too high the
   * deck is there to reach the ground before a street, a station or another bridge. In the cell of the grid
   * that the abutment ends in the ground is half the valley's, and so is a street's: there it has the height
   * that it has further on. */
  const downFrom = (terrain: Terrain, node: number, deckM: number, bridge: number) => {
    const found = new Map<number, Float64Array>();
    let over = 0;
    const cellM = Math.SQRT2 * (terrain.grid?.cellM ?? 0);
    const abutment = graph.nodes[node]!.pos;
    /** The highest a street is, as far again from the abutment as the cell reaches. */
    const furtherOn = ({ reference }: CRoad) => {
      const cumulative = cumulativeLengths(reference);
      let top = -Infinity;
      for (const s of stationsOn(cumulative.at(-1)!)) {
        const p = pointAtDistance(reference, cumulative, s);
        const away = Math.hypot(p.x - abutment.x, p.y - abutment.y);
        if (away > cellM && away <= 2 * cellM) top = Math.max(top, terrain.groundAt(p.x, p.y));
      }
      return top;
    };
    const walk = (n: number, h: number, from: number, goneM = 0) => {
      const { tracks, pos } = graph.nodes[n]!;
      const onward = tracks.filter((i) => i !== from);
      if (
        !onward.length ||
        onward.some((i) => found.has(i) || trackGrade(graph.tracks[i]!) !== 'ground')
      )
        over = Math.max(over, h - terrain.groundAt(pos.x, pos.y));
      else
        for (const i of onward) {
          const t = graph.tracks[i]!,
            grade = railGrade.maxGrade(t.kind);
          const atStart = t.fromNode === n,
            stations = stationsOn(t.lengthM);
          const heights = new Float64Array(stations.length);
          found.set(i, heights);
          const down = stations.every((along, k) => {
            const p = pointAtDistance(t.line, t.cumulative, atStart ? along : t.lengthM - along);
            const top = h - along * grade - terrain.groundAt(p.x, p.y);
            if (top <= 0) return false;
            const crossed = streetsAt(p);
            if (crossed.length) {
              if (goneM + along > cellM) {
                over = Math.max(over, top);
                return false;
              }
              const street = Math.max(...crossed.map(furtherOn));
              if (street > -Infinity)
                over = Math.max(over, Math.min(top, h - along * grade - street));
            }
            heights[atStart ? k : stations.length - 1 - k] = top;
            return true;
          });
          if (down)
            walk(atStart ? t.toNode : t.fromNode, h - t.lengthM * grade, i, goneM + t.lengthM);
        }
    };
    walk(node, deckM, bridge);
    return { found, over };
  };
  const tops: TracksOnRoads['tops'] = (terrain, surface) => {
    const { lineOf, ends } = trackLines(graph, terrain);
    const all = new Map<number, Float64Array>(),
      approaches = new Map<number, Float64Array>();
    // In the order they were found in, so that what one lies beside has its height.
    for (const [idx, at] of beside) {
      if (!ends.has(idx)) continue;
      const t = graph.tracks[idx]!;
      const stations = stationsOn(t.lengthM),
        step = t.lengthM / (stations.length - 1);
      const own = stations.map((s) => lineOf(t, s));
      // That of the road it lies on, or of several beside it of the nearest the most.
      const off = at.map((list, i) => {
        let sum = 0,
          weight = 0;
        for (const { on, s, awayM } of list) {
          const top = on.track === undefined ? undefined : all.get(on.track);
          if (on.road === undefined && !top) continue;
          const k = 1 / (0.3 + awayM) ** 2;
          sum += k * (top ? sampledAt(top, s / on.lengthM) : surface(on.road!, s));
          weight += k;
        }
        return weight ? sum / weight - own[i]! : 0;
      });
      const top = Float64Array.from(own, (h, i) => h + off[i]!);
      for (let i = 0, j; i < at.length; i = j) {
        for (j = i + 1; j < at.length && !at[j]!.length === !at[i]!.length; j++);
        if (!at[i]!.length) continue;
        // From its own ground or line to the deck, and back.
        const ramps: { end: number; way: number; e: number }[] = [];
        for (const [end, way, held] of [
          [i, 1, i > 0 || abutments.has(t.fromNode)],
          [j - 1, -1, j < at.length || abutments.has(t.toNode)],
        ] as const) {
          if (!held) continue;
          let e = off[end]!;
          // Outside the bridge, where the road comes to the ground beside it.
          const node = end === 0 ? t.fromNode : end === at.length - 1 ? t.toNode : undefined;
          if (e > 0 && node !== undefined && at[end]!.some((on) => landsBeside(on) !== undefined)) {
            const deckM = top[end]!;
            let down = downFrom(terrain, node, deckM, idx);
            e = Math.min(e, down.over);
            if (e > 0) down = downFrom(terrain, node, deckM - e, idx);
            for (const [i, heights] of down.found) {
              const known = approaches.get(i);
              approaches.set(i, known ? heights.map((h, k) => Math.max(h, known[k]!)) : heights);
            }
          }
          ramps.push({ end, way, e });
        }
        const rise = railGrade.maxGrade(t.kind) * step;
        if (ramps.reduce((sum, { e }) => sum + Math.abs(e) / rise, 0) <= j - 1 - i)
          for (const { end, way, e } of ramps)
            for (let k = 0; k * rise < Math.abs(e); k++)
              top[end + way * k]! -= e * (1 - (k * rise) / Math.abs(e));
        // Too short to come up to the deck and down again: as near to it as its grade lets it.
        else
          for (let k = i; k < j; k++) {
            const reached = (sign: 1 | -1) =>
              Math.min(
                ...ramps.map(({ end, e }) => sign * (off[end]! - e) + rise * Math.abs(k - end)),
              );
            const [high, low] = [reached(1), -reached(-1)];
            top[k] =
              own[k]! + (high < low ? (high + low) / 2 : Math.min(high, Math.max(low, off[k]!)));
          }
      }
      all.set(idx, top);
    }
    return { decks: all, approaches, layers };
  };
  const carried = bridges.filter((t) => beside.has(t.idx));
  const index = new Flatbush(Math.max(1, carried.length));
  for (const { line } of carried) {
    const b = boxOf(line);
    index.add(b.minX, b.minY, b.maxX, b.maxY);
  }
  if (!carried.length) index.add(0, 0, 0, 0);
  index.finish();
  const isBeside: TracksOnRoads['isBeside'] = (p, layer, heading, halfM = 0) => {
    const r = railDeckReachM + halfM;
    return index.search(p.x - r, p.y - r, p.x + r, p.y + r).some((i) => {
      const t = carried[i];
      if (!t || (layer !== undefined && (layers.get(t.idx) ?? t.layer) !== layer)) return false;
      const { along, away, direction } = nearestOnPolyline(t.line, p);
      if (along <= 0 || along >= t.lengthM || away > r) return false;
      return heading === undefined || alike(heading, direction);
    });
  };
  return { tracks: new Set(beside.keys()), layers, roads, isBeside, tops };
}

/** Disjoint sets of indices. */
class UnionFind {
  private readonly parent: Int32Array;
  constructor(count: number) {
    this.parent = Int32Array.from({ length: count }, (_, i) => i);
  }
  find(i: number): number {
    while (this.parent[i] !== i) i = this.parent[i] = this.parent[this.parent[i]!]!;
    return i;
  }
  join(a: number, b: number) {
    this.parent[this.find(a)] = this.find(b);
  }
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

/** Samples every `railGrade.stepM` along the tracks `usable` takes (none on the others, whose
 * count is -1), and the edges between them: along a track at its grade limit's cost, and free
 * across a rail node and to a nearby parallel bed on the same layer. */
function profileGraph(graph: RailGraph, usable: (t: RailGraph['tracks'][number]) => boolean) {
  const samples: { track: number; p: Vec2; s: number; heading: number }[] = [];
  const starts: number[] = [],
    steps: number[] = [],
    counts: number[] = [];
  for (const t of graph.tracks) {
    starts[t.idx] = samples.length;
    const n = usable(t) ? Math.max(1, Math.ceil(t.lengthM / railGrade.stepM)) : -1;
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
  // None at all where every track lies on a road.
  const spatial = new Flatbush(Math.max(1, samples.length));
  for (const { p } of samples) spatial.add(p.x, p.y, p.x, p.y);
  if (!samples.length) spatial.add(0, 0, 0, 0);
  spatial.finish();
  const near = (p: Vec2, r: number) =>
    samples.length ? spatial.search(p.x - r, p.y - r, p.x + r, p.y + r) : [];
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
  return { samples, starts, steps, counts, near, neighbors };
}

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
  const { samples, starts, steps, counts, near, neighbors } = profileGraph(
    graph,
    (t) =>
      !sharedRoadDecks.has(t.idx) &&
      (base.grades[t.idx] === 'bridge' ||
        (base.grades[t.idx] === 'ground' &&
          !(t.kind === 'tram' && (t.form ?? 'embedded') === 'embedded'))),
  );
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

/** A terrain model's cutting (`fitCuttingsToTerrain`): how far out either side of a track the
 * ground it was cut from is looked for, and how far below the model's floor the bed is kept. */
export const terrainCutting = { reachM: [10, 20, 30, 40], bedM: 0.5 };

/** What a rail tunnel's bore and mouth clear, from the track's centre and the rail top: the widest
 * rolling stock drawn (train-variants.ts) and the overhead line's messenger wire (the contact wire
 * and the messenger above it), with `marginM` beside and above. */
export const railEnvelope = (() => {
  const marginM = 0.5;
  const widest = Math.max(...Object.values(trainVariants).map((v) => v!.widthM));
  return {
    halfM: widest / 2 + marginM,
    topM: catenaryRule.contactM + catenaryRule.messengerM + marginM,
    /** Ground kept over a mouth's roof. */
    coverM: 0.2,
  };
})();

/** Tunnel portals side by side, the parallel tracks of one bore, as one mouth: heading within 20
 * degrees, and within `acrossM` of a neighbour across the tracks and `alongM` along them. Each
 * group's face lies at `c`, `u` the unit into the bore, `half` its half span: every member's bed
 * and 1 m beside it (the tube's wall, rail.ts), and at least `railEnvelope.halfM` from its
 * centre line. `through`: a short bore whose mouths, one at either end, meet (`mouthM` each). */
export function railPortalGroups(graph: RailGraph, rail: RailHeights, mouthM: number) {
  const acrossM = 12,
    alongM = 6,
    parallel = Math.cos((20 * Math.PI) / 180);
  const tunnelPortals = rail.portals.filter((p) => p.kind === 'tunnel');
  const ends = tunnelPortals.map((portal) => {
    const track = graph.tracks[portal.track]!,
      s0 = portal.atEnd ? track.lengthM : 0;
    const heading =
      headingAtDistance(track.line, track.cumulative, s0) + (portal.atEnd ? Math.PI : 0);
    const other = tunnelPortals.some((p) => p.track === track.idx && p.atEnd !== portal.atEnd);
    return {
      portal,
      track,
      s0,
      dir: portal.atEnd ? -1 : 1,
      p: graph.nodes[portal.node]!.pos,
      u: { x: Math.cos(heading), y: Math.sin(heading) },
      half: Math.max(bedWidthM(track) / 2 + 1, railEnvelope.halfM),
      through: other && track.lengthM <= 2 * mouthM,
    };
  });
  const root = ends.map((_, i) => i);
  const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i]!)));
  ends.forEach((a, i) =>
    ends.forEach((b, j) => {
      if (j <= i || a.u.x * b.u.x + a.u.y * b.u.y < parallel) return;
      const dx = b.p.x - a.p.x,
        dy = b.p.y - a.p.y;
      if (Math.abs(dx * a.u.x + dy * a.u.y) < alongM && Math.abs(dx * a.u.y - dy * a.u.x) < acrossM)
        root[find(j)] = find(i);
    }),
  );
  const groups = new Map<number, typeof ends>();
  ends.forEach((end, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), end]));
  return [...groups.values()].map((members) => {
    const sum = members.reduce((s, m) => ({ x: s.x + m.u.x, y: s.y + m.u.y }), { x: 0, y: 0 });
    const length = Math.hypot(sum.x, sum.y) || 1;
    const u = { x: sum.x / length, y: sum.y / length },
      v = { x: -u.y, y: u.x };
    const o = members[0]!.p;
    let along = 0,
      left = Infinity,
      right = -Infinity;
    for (const m of members) {
      const dx = m.p.x - o.x,
        dy = m.p.y - o.y,
        across = dx * v.x + dy * v.y;
      along += (dx * u.x + dy * u.y) / members.length;
      left = Math.min(left, across - m.half);
      right = Math.max(right, across + m.half);
    }
    const mid = (left + right) / 2;
    return {
      c: { x: o.x + u.x * along + v.x * mid, y: o.y + u.y * along + v.y * mid },
      u,
      half: (right - left) / 2,
      members,
      through: members.every((m) => m.through),
    };
  });
}

/**
 * On terrain, the heights of track below grade (a ramp down to a tunnel, and the tunnel) for the
 * 3D view, where the terrain model already holds its cutting. The network's heights lie below the
 * ground under the track; a fine model (Hesse's DGM1, 10 m) holds the real cutting there, so they
 * counted its depth twice and drew the bed up to 7 m under the model's floor. A coarse model
 * (GLO-30) holds no cutting and still needs the network's depth.
 *
 * So the depth the model already holds is taken off: at each sample of ground track the cut is the
 * ground either side (the lower of the two, at the highest of `terrainCutting.reachM`) above the
 * model under the track. The bed keeps the network's depth less that cut, and at least
 * `terrainCutting.bedM` while the network's is deeper, so the cutting stays open over the model's
 * floor. A tunnel's portal keeps its depth below the model, which is the hillside at the mouth, and
 * with the bore at least the depth that clears `railEnvelope` under the ground.
 * Then a lower envelope at the rail's grade limit, over the same graph as `raiseRailProfiles`,
 * carries the portal's depth out along the approach and into the bore. It lowers the bed at the
 * portals, in the bores and where the model holds a cut deeper than `terrainCutting.bedM`; other
 * ground track keeps at least the network's heights, which the model does not contradict. Without
 * terrain, and on track never below grade, the heights are `base`.
 */
export function fitCuttingsToTerrain(
  graph: RailGraph,
  base: RailHeights,
  terrain: Terrain,
): RailHeights {
  if (!terrain.grid) return base;
  const below = (t: RailGraph['tracks'][number]) =>
    base.grades[t.idx] === 'tunnel' ||
    (base.grades[t.idx] === 'ground' && base.profiles[t.idx]!.some((h) => h < -0.2));
  if (!graph.tracks.some(below)) return base;
  const { samples, starts, counts, neighbors } = profileGraph(graph, below);
  const portals = new Set(base.portals.filter((p) => p.kind === 'tunnel').map((p) => p.node));
  const ground = (x: number, y: number) => terrain.groundAt(x, y);
  const under = new Float64Array(samples.length),
    lowest = new Float64Array(samples.length).fill(-Infinity),
    envelope = new Float64Array(samples.length);
  const heap = new MinHeap();
  samples.forEach(({ track, s, p, heading }, i) => {
    const t = graph.tracks[track]!;
    const h = railHeightAt(base, t, s),
      g = ground(p.x, p.y);
    under[i] = g;
    const tunnel = base.grades[track] === 'tunnel';
    const node =
      i === starts[track] ? t.fromNode : i === starts[track]! + counts[track]! ? t.toNode : -1;
    // The bore and its mouths under the model, the envelope clear under the cover.
    let fitted = Math.min(h, -railEnvelope.topM - railEnvelope.coverM);
    if (!tunnel && !portals.has(node)) {
      const nx = -Math.sin(heading),
        ny = Math.cos(heading);
      let cut = 0;
      for (const w of terrainCutting.reachM)
        cut = Math.max(
          cut,
          Math.min(ground(p.x + nx * w, p.y + ny * w), ground(p.x - nx * w, p.y - ny * w)) - g,
        );
      fitted = Math.min(h + cut, Math.max(h, -terrainCutting.bedM));
      if (cut <= terrainCutting.bedM) lowest[i] = g + h;
    }
    envelope[i] = g + fitted;
    heap.push(i, envelope[i]!);
  });
  for (let i = heap.pop(); i !== undefined; i = heap.pop()) {
    const z = heap.cost;
    if (z !== envelope[i]) continue;
    neighbors(i, (j, cost) => {
      if (z + cost >= envelope[j]!) return;
      envelope[j] = z + cost;
      heap.push(j, z + cost);
    });
  }
  const profiles = graph.tracks.map((t) => {
    const start = starts[t.idx]!,
      count = counts[t.idx]!,
      old = base.profiles[t.idx]!;
    if (count < 0) return old;
    const profile = Float64Array.from(
      { length: count + 1 },
      (_, k) => Math.max(lowest[start + k]!, envelope[start + k]!) - under[start + k]!,
    );
    return profile.every(
      (h, k) => Math.abs(h - railHeightAt(base, t, (k * t.lengthM) / count)) < 1e-9,
    )
      ? old
      : profile;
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
/** TASK-518: a bridge profile's kinks are rounded over this much either side (a vertical curve about
 * 10 m long), as a mean of its samples. */
export const roundM = 5;

/** What holds a road or a footway at its grade profile: a junction or the end of the mapped way, a
 * bus stop, a place's entrance, rail on or over it, a road or a footbridge over it, or a tunnel
 * (TASK-518: a raised road junction on a bridge does not; it is part of the bridge). */
export type LiftPin =
  | 'junction'
  | 'end'
  | 'stop'
  | 'entrance'
  | 'rail'
  | 'overpass'
  | 'footbridge'
  | 'tunnel'
  | 'viaduct';
/** TASK-518: how far along a structure from the water its profile is re-made; past it (a long
 * viaduct) the grade profile holds, as a pin (`viaduct`). Room for a 60 m ramp either side of a
 * wide river. */
export const structureM = 200;
/** Owner 2026-12-19: a way over water for no more than this keeps its approaches' level: a short
 * bridge over a canal or a stream spans it at the bank, as most do, rather than rising in a hump to
 * clear boats. Not over a navigable waterway (a tagged class or clearance over the small craft's
 * `smallCraftClearanceM`), which keeps its clearance; and its deck still clears a road or track under
 * it. */
export const shortSpanM = 20;
/** TASK-518: a ramp the pins would leave steeper than 1 in 2 reads as a wall; such a structure keeps
 * its grade profile and is reported held (`heldBy`), as TASK-515 held a deck. */
export const wallGrade = 0.5;

export interface WaterwayCrossing {
  road: number;
  /** Station of the crossing (the waterway's centre line), clamped to the road. */
  s: number;
  /** The surface the clearance asks for: the soffit over the water (`soffitM`) and the deck. */
  needM: number;
  /** The lowest surface over the waterway's drawn width: the grade profile's, and the new one. */
  baseM: number;
  heightM: number;
  /** The walk links (`city.walk.links`) that are this bridge's footways over the waterway. */
  footways: number[];
  /** Where a pin holds the deck over the water (a stop, an entrance, rail on the road): that pin. */
  heldBy?: LiftPin;
  /** TASK-518: where the pins leave the ramps too little room for the permitted grade, the pin that
   * made them steeper; the deck still clears what it crosses. */
  steepBy?: LiftPin;
  /** The grade of the steepest such ramp. */
  steepGrade?: number;
  /** TASK-518: where clearing a road beneath the structure would take a ramp steeper than
   * `wallGrade` from this pin, the structure keeps one profile and gives up that much of the road's
   * clearance (the deck rises from the pin at `wallGrade` at most). */
  cappedBy?: LiftPin;
  cappedM?: number;
}

/**
 * TASK-518: the upper envelope of `level` over a structure: for each vertex, the highest level it
 * lies between, the lower of two raised points on either side of it (or its own). The structure is
 * cut to a spanning tree that keeps the edges between unraised vertices first (Kruskal, by the
 * lower raised level of an edge's ends, ascending), so a loop is cut where both ends are raised.
 */
export function upperEnvelope(
  vertices: readonly number[],
  links: readonly (readonly [number, number])[],
  level: ReadonlyMap<number, number>,
): Map<number, number> {
  const index = new Map(vertices.map((v, i) => [v, i]));
  const n = vertices.length;
  const lv = vertices.map((v) => level.get(v) ?? -Infinity);
  const edges: [number, number, number][] = [];
  for (const [a, b] of links) {
    const i = index.get(a),
      j = index.get(b);
    if (i !== undefined && j !== undefined && i !== j) edges.push([i, j, Math.min(lv[i]!, lv[j]!)]);
  }
  edges.sort((a, b) => a[2] - b[2]);
  const parent = Array.from({ length: n }, (_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
  const tree: number[][] = vertices.map(() => []);
  for (const [i, j] of edges) {
    const [a, b] = [root(i), root(j)];
    if (a === b) continue;
    parent[a] = b;
    tree[i]!.push(j);
    tree[j]!.push(i);
  }
  // Rerooting: `down` the highest level in a vertex's subtree, `up` the highest outside it.
  const down = lv.slice(),
    up = vertices.map(() => -Infinity),
    seen = new Uint8Array(n),
    order: number[] = [],
    from = new Int32Array(n).fill(-1);
  for (let s = 0; s < n; s++) {
    if (seen[s]) continue;
    seen[s] = 1;
    const stack = [s];
    while (stack.length) {
      const v = stack.pop()!;
      order.push(v);
      for (const w of tree[v]!)
        if (!seen[w]) {
          seen[w] = 1;
          from[w] = v;
          stack.push(w);
        }
    }
  }
  for (let k = order.length - 1; k >= 0; k--) {
    const v = order[k]!;
    if (from[v]! >= 0) down[from[v]!] = Math.max(down[from[v]!]!, down[v]!);
  }
  const result = new Map<number, number>();
  for (const v of order) {
    // The highest levels of the branches around v: its children's subtrees and the rest.
    let first = up[v]!,
      second = -Infinity;
    for (const w of tree[v]!) {
      if (w === from[v]) continue;
      const d = down[w]!;
      if (d > first) [first, second] = [d, first];
      else if (d > second) second = d;
    }
    const f = Math.max(lv[v]!, second);
    if (f > -Infinity) result.set(vertices[v]!, f);
    // A child's outside: v itself, v's outside and its siblings' subtrees.
    for (const w of tree[v]!) {
      if (w === from[v]) continue;
      const sibling = down[w] === first ? second : first;
      up[w] = Math.max(lv[v]!, sibling);
    }
  }
  return result;
}

/** TASK-518: open water at a point, as the 3D view draws it: its level below the bank and the
 * clearance a bridge leaves over it. */
export interface WaterUnder {
  levelM: number;
  clearanceM: number;
}

/**
 * TASK-518: the water under a point. The water bodies are TASK-488's (areas and waterway ribbons
 * united, islands left out), at their level, or at the bank where the view keeps the water at ground
 * level. On `terrain` the level is the drawn water's (`terrainWater`) above the ground there, so a
 * bridge clears the water wherever it lies; a bank path keeps to the ground. The clearance is that
 * of the nearest waterway line in the body (`navigationClearanceM`); a body no waterway runs
 * through (a dock, a lake) takes a small craft's.
 */
export function waterUnder(
  features: readonly ContextFeature[],
  lowered: boolean,
  terrain?: Terrain,
) {
  const onTerrain = terrain && terrainWater(features, terrain);
  const lines = features.filter(
    (f): f is Extract<ContextFeature, { kind: 'line' }> =>
      f.kind === 'line' && f.class === 'waterway',
  );
  // Each line's box, so a body tests only the lines that reach it.
  const boxes = lines.map((w) => {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of w.line)
      [x0, y0, x1, y1] = [
        Math.min(x0, p.x),
        Math.min(y0, p.y),
        Math.max(x1, p.x),
        Math.max(y1, p.y),
      ];
    return { x0, y0, x1, y1 };
  });
  // TASK-523: on the full square this ran to 10 GB of garbage in the 3D build (a copy of the ring
  // for every line tested, the crossing list, a nearest-point result per lookup); the rings are
  // closed once and searched through prepared, allocation-free tests, with the same answers.
  const away = new Map<readonly Vec2[], (p: Vec2) => number>();
  const awayFrom = (line: readonly Vec2[]) =>
    away.get(line) ?? away.set(line, polylineAway(line)).get(line)!;
  const bodies = waterLevels(features).map((l) => {
    const ring = [...l.ring, l.ring[0]!];
    const inside = preparePolygon(ring);
    const crosses = polylineCrosser(ring);
    const holes = (l.holes ?? []).map((h) => [...h, h[0]!]);
    return {
      ...l,
      inside,
      islands: holes.map((h) => preparePolygon(h)),
      ringAway: polylineAway(ring),
      holeAway: holes.map((h) => polylineAway(h)),
      lines: lines.filter(
        (w, i) =>
          boxes[i]!.x1 >= l.minX &&
          boxes[i]!.x0 <= l.maxX &&
          boxes[i]!.y1 >= l.minY &&
          boxes[i]!.y0 <= l.maxY &&
          (w.line.some((p) => inside(p)) || crosses(w.line)),
      ),
    };
  });
  const index = new Flatbush(Math.max(1, bodies.length));
  for (const b of bodies) index.add(b.minX, b.minY, b.maxX, b.maxY);
  if (!bodies.length) index.add(0, 0, 0, 0);
  index.finish();
  const at = (p: Vec2): WaterUnder | undefined => {
    if (!bodies.length) return undefined;
    for (const i of index.search(p.x, p.y, p.x, p.y)) {
      const b = bodies[i]!;
      if (!b.inside(p) || b.islands.some((island) => island(p))) continue;
      let clearanceM = smallCraftClearanceM,
        nearest = Infinity;
      for (const w of b.lines) {
        const awayM = awayFrom(w.line)(p);
        if (awayM < nearest) {
          nearest = awayM;
          clearanceM = navigationClearanceM(w);
        }
      }
      return {
        levelM: onTerrain
          ? (onTerrain.levelAt(p) ?? terrain.groundAt(p.x, p.y)) - terrain.groundAt(p.x, p.y)
          : lowered
            ? b.y
            : 0,
        clearanceM,
      };
    }
    return undefined;
  };
  /** Whether a box meets a water body's extent. */
  const near = (x0: number, y0: number, x1: number, y1: number) =>
    bodies.length > 0 && index.search(x0, y0, x1, y1).length > 0;
  /** TASK-519: the water body nearest a point within `reach` of its drawn edge (0 inside it, an
   * island being land): its level, the distance and its mean width. */
  const beside = (p: Vec2, reach: number) => {
    let best: { levelM: number; awayM: number; widthM: number } | undefined;
    for (const i of index.search(p.x - reach, p.y - reach, p.x + reach, p.y + reach)) {
      const b = bodies[i];
      if (!b) continue;
      const island = b.islands.findIndex((inside) => inside(p));
      const awayM =
        island < 0 && b.inside(p) ? 0 : (island >= 0 ? b.holeAway[island]! : b.ringAway)(p);
      if (awayM <= reach && awayM < (best?.awayM ?? Infinity))
        best = { levelM: lowered ? b.y : 0, awayM, widthM: b.widthM ?? 0 };
    }
    return best;
  };
  return { at, near, beside };
}
export type WaterLookup = ReturnType<typeof waterUnder>;

/**
 * TASK-515, TASK-518: the vertical profile of every bridge over open water, road and footbridge
 * alike, in 3D. Render only: `network/heights.ts`, which the simulation reads to tell levels apart,
 * keeps the grade profile, and so do the archives and traffic.
 *
 * A bridge is the raised stretch of a way (its grade profile above the ground) that passes over open
 * water, with every raised way it joins through continuation nodes and raised junctions: one
 * connected structure, ending where it lands on the ground or meets a pin (`LiftPin`: the end of a
 * mapped way, a ground junction, a stop, an entrance, rail on or over it, a road or footbridge over
 * it, a tunnel; on a footbridge also a stair landing or any walk junction; `structureM` from the
 * water, a long viaduct), which keeps its height.
 *
 * 1. What it clears. Every point of the structure needs its deck's underside (`roadDeckM` under a
 *    road, `footbridgeSize.deckM` less the paving under a footbridge) over each obstacle under it:
 *    open water by its clearance over the water's surface (`waterUnder`, `soffitM`), and where the
 *    way crosses them (not where it runs beside them) a road at a lower grade by
 *    `railGrade.roadClearanceM` over its surface and track at grade by `railGrade.trackClearanceM`
 *    (its overhead line).
 * 2. One deck. Between any two points of the structure with a need, or a pin on the deck, the deck
 *    is no lower than the lower of the two (no sag between two raised points): the upper envelope
 *    (`upperEnvelope`), along ways that run on through their nodes.
 * 3. Ramps. From the deck the surface falls at the permitted grade (`roadRampGrade`, `footwayRampGrade`
 *    for footbridges and for roads with footways beside them, as TASK-515) to the ground, onto the
 *    approaches when it has to (it is never lowered outside the structure); a pin caps it at the
 *    steepest grade that still clears everything, and only then is it steeper than permitted
 *    (`steepBy`); past `wallGrade` that would be a wall, and the structure keeps its grade profile
 *    (`heldBy`), with the footways beside it. Kinks are rounded over `roundM` either side, never
 *    below what it clears or steeper than the ramps.
 *
 * Inside the structure the surface starts from the ground, so a deck higher than its obstacles ask
 * (a layer's 5 m over a river already below its bank) comes down, and one too low over a road under
 * it goes up. The footways mapped beside a road bridge (TASK-515's grouping: within `sidewalkM` of the
 * carriageway's edge, over the same water) stand at least as high as the road abreast, so road and
 * footways stay one deck. Mutates `roads` (their `lift`, the whole new profile), `nodes` and `walks`
 * (footbridge links' profiles, sampled as a road's).
 */
export function profileBridges(
  city: CompiledCity,
  features: readonly ContextFeature[],
  { at: water, near: nearWater }: WaterLookup,
  roads: RoadHeight[],
  nodes: number[],
  walks: (Float64Array | undefined)[] = [],
  spans?: BridgeSpans,
  /** On Earth, the tracks on roads' decks. Such a road is not held by them, and it does not rise over the
   * water for small boats, as no tram's bridge over a canal does. */
  onRoads?: TracksOnRoads,
): WaterwayCrossing[] {
  const waterways = features.filter(
    (f): f is Extract<ContextFeature, { kind: 'line' }> =>
      f.kind === 'line' && f.class === 'waterway',
  );
  const links = city.walk.links;
  const liftable = (l: CWalkLink) => l.kind !== 'steps' && isFootbridge(city, l);
  const candidates = [
    ...city.roads.filter((r) => r.grade >= 1).map((r) => r.idx),
    ...links.filter((l) => l.layer >= 1 && liftable(l)).map((l) => city.roads.length + l.idx),
  ];
  if (!candidates.length || !nearWater(-Infinity, -Infinity, Infinity, Infinity)) return [];
  const box = (line: readonly Vec2[]) =>
    [
      Math.min(...line.map((p) => p.x)),
      Math.min(...line.map((p) => p.y)),
      Math.max(...line.map((p) => p.x)),
      Math.max(...line.map((p) => p.y)),
    ] as const;
  const roadIndex = new Flatbush(Math.max(1, city.roads.length));
  // By the paved surface, which holds the reference line.
  for (const r of city.roads)
    roadIndex.add(...box(r.surface.length ? [...r.surface, ...r.reference] : r.reference));
  if (!city.roads.length) roadIndex.add(0, 0, 0, 0);
  roadIndex.finish();
  const walkIndex = new Flatbush(Math.max(1, links.length));
  for (const l of links) walkIndex.add(...box(l.line));
  if (!links.length) walkIndex.add(0, 0, 0, 0);
  walkIndex.finish();
  const widthOf = (r: CRoad) => r.lanes.reduce((sum, l) => sum + city.lanes[l]!.widthM, 0);
  const levels = walkLevels(city);
  const walkDeckM = footbridgeSize.deckM - 0.14;
  const eps = 0.05;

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
    owner: number[] = nodes.map(() => -1),
    pos: Vec2[] = city.nodes.map((n) => n.pos),
    layerOf: number[] = city.nodes.map((n) => n.grade);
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
  // A walk node carries the deck on when it joins exactly two ways that can take one; any other
  // (a stair landing, a junction of walks, an end) holds it.
  const vertexOfWalkNode = (n: number) => {
    let v = walkVertex.get(n);
    if (v !== undefined) return v;
    const node = city.walk.nodes[n]!;
    const liftableLinks = node.links.filter((i) => liftable(links[i]!));
    v = base.length;
    base.push(spans?.walkNodeBase[n] ?? levels[n]! * 5);
    owner.push(-1);
    pos.push(node.pos);
    layerOf.push(Math.max(0, ...liftableLinks.map((i) => links[i]!.layer)));
    pins.push(
      node.layer < 0
        ? 'tunnel'
        : node.links.length < 2
          ? 'end'
          : node.links.length > 2 || liftableLinks.length < 2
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
    const profile = spans?.walkProfiles[l.idx] ?? {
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

  let tracks: Flatbush | undefined, segments: [Vec2, Vec2][], ground: boolean[], carried: boolean[];
  const railNear = (p: Vec2, reach: number, atGrade = false) => {
    if (!tracks) {
      const open = (city.rail?.tracks ?? []).filter((t) => trackGrade(t) !== 'tunnel');
      segments = open.flatMap((t) => t.line.slice(1).map((q, i): [Vec2, Vec2] => [t.line[i]!, q]));
      ground = open.flatMap((t) => t.line.slice(1).map(() => trackGrade(t) === 'ground'));
      carried = open.flatMap((t) => t.line.slice(1).map(() => !!onRoads?.tracks.has(t.idx)));
      tracks = new Flatbush(Math.max(1, segments.length));
      for (const [a, b] of segments) tracks.add(...box([a, b]));
      if (!segments.length) tracks.add(0, 0, 0, 0);
      tracks.finish();
    }
    return tracks
      .search(p.x - reach, p.y - reach, p.x + reach, p.y + reach)
      .some(
        (i) =>
          i < segments.length &&
          (!atGrade || ground[i]) &&
          !carried[i] &&
          segmentDistance(p, ...segments[i]!) < reach,
      );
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
      pos.push(p);
      layerOf.push(w.layer);
      pins.push(
        w.layer < 0
          ? 'tunnel'
          : (spans.find(([a, b]) => a <= s && s <= b)?.[2] ??
              (r && !onRoads?.roads.has(e) && railNear(p, reach) ? 'rail' : undefined)),
      );
    }
    return entry;
  };
  const vertex = (e: number, i: number) => {
    const { first, count } = sample(e);
    return i <= 0 ? way(e).from : i >= count ? way(e).to : first + i;
  };
  const isWalk = (v: number) => walkNodeOf.has(v) || owner[v]! >= R;
  /** The vertices next to `v` along its ways, with the distance to each. */
  const neighbors = (v: number, visit: (w: number, lengthM: number) => void) => {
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
      if (i > 0) visit(vertex(e, i - 1), step);
      if (i < count) visit(vertex(e, i + 1), step);
    }
  };
  // A raised junction on a road bridge is part of the bridge; any other pin holds its height.
  const far = new Set<number>();
  const holds = (v: number) =>
    far.has(v) || (!!pins[v] && !(pins[v] === 'junction' && v < nodes.length && base[v]! > eps));
  const pinOf = (v: number): LiftPin => (far.has(v) ? 'viaduct' : pins[v]!);

  // 1. What each point clears: water, and where the way crosses them (not where it runs beside
  // them) roads at a lower grade and track at grade.
  const crossed: { from: number; to: number; road?: CRoad }[][] = [];
  const crossedBy = (e: number) => {
    if (crossed[e]) return crossed[e]!;
    const w = way(e),
      spans: { from: number; to: number; road?: CRoad }[] = [];
    const ends = w.road ? [w.road.from, w.road.to].map((n) => city.nodes[n]!.pos) : [];
    const cumulative = cumulativeLengths(w.line);
    const add = (line: readonly Vec2[], halfM: number, road?: CRoad) => {
      for (const hit of polylineCrossings(w.line, line)) {
        if (ends.some((q) => Math.hypot(hit.point.x - q.x, hit.point.y - q.y) < 1)) continue;
        const u = headingAtDistance(w.line, cumulative, hit.alongA);
        const v = headingAtDistance(line, cumulativeLengths(line), hit.alongB);
        const half = halfM / Math.max(0.3, Math.abs(Math.sin(u - v)));
        // Over a road, to the edges of its paved surface where the way crosses them.
        const edges = road?.surface.length
          ? polylineCrossings(w.line, [...road.surface, road.surface[0]!]).map(
              (e) => e.alongA - hit.alongA,
            )
          : [];
        const before = Math.max(...edges.filter((d) => d < 0)),
          after = Math.min(...edges.filter((d) => d > 0));
        const from = (Number.isFinite(before) ? Math.min(-half, before) : -half) - 0.5,
          to = (Number.isFinite(after) ? Math.max(half, after) : half) + 0.5;
        const at = hit.alongA - w.start;
        spans.push({ from: at + from, to: at + to, ...(road && { road }) });
      }
    };
    for (const i of roadIndex.search(...box(w.line))) {
      const o = city.roads[i];
      if (o && o.grade < w.layer) add(o.reference, widthOf(o) / 2, o);
    }
    railNear(w.line[0]!, 0);
    for (const i of tracks!.search(...box(w.line)))
      if (i < segments.length && ground[i]) add(segments[i]!, 1.6);
    return (crossed[e] = spans);
  };
  /** Water under a vertex, or under half the way to the next one (a stream narrower than the
   * samples' spacing is still cleared over its whole width). */
  const wetAt = (v: number) => {
    const p = pos[v]!;
    let wet = water(p);
    if (!wet)
      neighbors(v, (w) => {
        wet ??= water({ x: (p.x + pos[w]!.x) / 2, y: (p.y + pos[w]!.y) / 2 });
      });
    return wet;
  };
  /** On the first sample past the water's drawn edge, the water next to it: the deck holds the
   * clearance across the edge between two samples. */
  const pastEdge = (v: number) => {
    let wet: WaterUnder | undefined;
    if (owner[v]! >= 0)
      neighbors(v, (w) => {
        wet ??= water(pos[w]!);
      });
    return wet;
  };
  // What a vertex must clear, split: the water under it (and track), the water's edge beside it,
  // and the roads beneath it. The last two give way past a wall.
  const needs = new Map<number, number>(),
    waterNeeds = new Map<number, number>(),
    edgeNeeds = new Map<number, number>(),
    roadNeeds = new Map<number, number>();
  /** On terrain, a vertex's span (`bridgeSpans`), from which its height is measured, where it has
   * one; what it clears is measured from the ground under it. */
  const spanAt = (v: number): number | undefined => {
    if (!spans) return undefined;
    if (v < nodes.length) return spans.nodes[v];
    const n = walkNodeOf.get(v);
    if (n !== undefined) return spans.walkNodes[n];
    const e = owner[v]!,
      { first, step } = sample(e);
    return e < R ? spans.roads[e]?.((v - first) * step) : spans.walks[e - R]?.((v - first) * step);
  };
  /** How far the span lies above the ground under the vertex. */
  const depth = (v: number) => {
    const span = spanAt(v);
    return span === undefined ? 0 : span - spans!.terrain.groundAt(pos[v]!.x, pos[v]!.y);
  };
  /** How far the way under `v` runs over water, in one stretch through `v` (0 at a node or dry). */
  const wetRuns = new Map<number, number>();
  const wetRun = (v: number) => {
    let run = wetRuns.get(v);
    if (run !== undefined) return run;
    const e = owner[v]!;
    if (e < 0 || !wetAt(v)) return 0;
    const { first, count, step } = sample(e);
    const i = v - first;
    let lo = i,
      hi = i;
    while (lo > 1 && wetAt(vertex(e, lo - 1))) lo--;
    while (hi < count - 1 && wetAt(vertex(e, hi + 1))) hi++;
    run = (hi - lo + 1) * step;
    for (let k = lo; k <= hi; k++) wetRuns.set(vertex(e, k), run);
    return run;
  };
  const navigable = (wet: { clearanceM: number }) => wet.clearanceM > smallCraftClearanceM;
  /** A short crossing (`shortSpanM`) asks nothing of the water, and so neither does its edge. */
  const short = (v: number) => {
    const run = wetRun(v);
    if (run > 0) return run <= shortSpanM;
    let near = false;
    neighbors(v, (w) => {
      const r = wetRun(w);
      if (r > 0 && r <= shortSpanM) near = true;
    });
    return near;
  };
  /** A walk on a track's deck (`trackSpans`) is as high as that is, whatever it crosses. */
  const onTrack = (v: number) => {
    const n = walkNodeOf.get(v);
    if (n !== undefined) return !!spans?.nodeOnTrack.has(n);
    const e = owner[v]!;
    if (!spans || e < R) return false;
    const { first, step } = sample(e);
    return spans.onTrack(e - R, (v - first) * step);
  };
  /** On a road's deck with tracks on it, or beside it. */
  const carries = (v: number) => {
    const e = owner[v]!;
    return (
      !!onRoads && (e < R ? [e] : (besideRoads.get(e) ?? [])).some((r) => onRoads.roads.has(r))
    );
  };
  const need = (v: number) => {
    let n = needs.get(v);
    if (n !== undefined) return n;
    n = -Infinity;
    let overRoad = -Infinity;
    const L = layerOf[v]!,
      p = pos[v]!;
    if (L >= 1 && !onTrack(v)) {
      const deck = isWalk(v) ? walkDeckM : roadDeckM;
      const wet = wetAt(v);
      if (wet) {
        if (navigable(wet) || !(short(v) || carries(v)))
          n = soffitM(wet.levelM, wet.clearanceM) + deck;
      } else {
        const edge = pastEdge(v);
        if (edge && (navigable(edge) || !(short(v) || carries(v))))
          edgeNeeds.set(v, soffitM(edge.levelM, edge.clearanceM) + deck - depth(v));
      }
      const e = owner[v]!;
      if (e >= 0) {
        const { first, step } = sample(e);
        const s = (v - first) * step;
        for (const span of crossedBy(e))
          if (span.from <= s && s <= span.to) {
            if (span.road)
              overRoad = Math.max(
                overRoad,
                roadSurfaceAt(span.road, roads[span.road.idx]!, p) +
                  railGrade.roadClearanceM +
                  deck,
              );
            else n = Math.max(n, railGrade.trackClearanceM + deck);
          }
      }
      if (spans) {
        n -= depth(v);
        overRoad -= depth(v);
      }
    }
    waterNeeds.set(v, n);
    roadNeeds.set(v, overRoad);
    needs.set(v, (n = Math.max(n, overRoad)));
    return n;
  };

  // The road crossings, reported as TASK-515 did, and the footways beside them.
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
        const wet = water(hit.point);
        const span = spans?.roads[r.idx]?.(s);
        crossings.push({
          way: r.idx,
          s,
          from: Math.max(0, s - half),
          to: Math.min(lengthM, s + half),
          needM:
            soffitM(wet?.levelM ?? 0, navigationClearanceM(w)) +
            roadDeckM -
            (span === undefined ? 0 : span - spans!.terrain.groundAt(hit.point.x, hit.point.y)),
          footways,
          waterway: k,
          point: hit.point,
          u,
        });
      }
    }
  }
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
  const withWalks = new Set(crossings.flatMap((c) => (c.footways.length ? [find(c.way)] : [])));
  const besideRoads = new Map<number, number[]>();
  for (const c of crossings)
    for (const f of c.footways)
      for (const r of crossings)
        if (find(r.way) === find(c.way) && !besideRoads.get(f.way)?.includes(r.way))
          besideRoads.set(f.way, [...(besideRoads.get(f.way) ?? []), r.way]);

  // 2. The structures: from each point over water, the vertices of bridge ways and the raised ones
  // reachable without crossing a pin or landing on the ground.
  const seeds: number[] = [];
  for (const e of candidates) {
    if (!nearWater(...box(way(e).line))) continue;
    const { count } = sample(e);
    for (let i = 1; i < count; i++) {
      const v = vertex(e, i);
      if (!holds(v) && wetAt(v)) seeds.push(v);
    }
  }
  // A vertex on a bridge way, or raised above the ground (a ramp, a raised junction), within
  // `structureM` of the water along the structure; past that a long viaduct keeps its height.
  // A node where a bridge way lands joins it too, so the carriageways of one bridge, joined there,
  // are one structure.
  const joins = (w: number) => !holds(w) && (base[w]! > eps || layerOf[w]! >= 1 || owner[w]! < 0);
  const reached = new Map<number, number>();
  const heap = new MinHeap();
  for (const seed of seeds) {
    reached.set(seed, 0);
    heap.push(seed, 0);
  }
  for (let v = heap.pop(); v !== undefined; v = heap.pop()) {
    const dv = heap.cost;
    if (dv !== reached.get(v) || dv > structureM) continue;
    neighbors(v, (w, length) => {
      if (!joins(w) || dv + length >= (reached.get(w) ?? Infinity)) return;
      reached.set(w, dv + length);
      heap.push(w, dv + length);
    });
  }
  for (const [v, d] of reached) if (d > structureM) far.add(v);
  const region = new Map<number, number>();
  const regions: number[][] = [];
  for (const seed of seeds) {
    if (region.has(seed)) continue;
    const id = regions.length,
      members = [seed];
    region.set(seed, id);
    for (let k = 0; k < members.length; k++)
      neighbors(members[k]!, (w) => {
        if (region.has(w) || holds(w) || !reached.has(w)) return;
        region.set(w, id);
        members.push(w);
      });
    regions.push(members);
  }

  // 3. Each structure's profile. Roads first: their footways then stand at least as high abreast.
  const height = new Map<number, number>();
  /** Distances from `from` over the vertices `within` allows; pins are reached, not passed. */
  const distances = (from: number, within: (v: number) => boolean) => {
    const d = new Map<number, number>([[from, 0]]);
    heap.push(from, 0);
    for (let v = heap.pop(); v !== undefined; v = heap.pop()) {
      const dv = heap.cost;
      if (dv !== d.get(v) || (v !== from && holds(v))) continue;
      neighbors(v, (w, length) => {
        if (!within(w) && !holds(w)) return;
        const dw = dv + length;
        if (dw < (d.get(w) ?? Infinity)) {
          d.set(w, dw);
          heap.push(w, dw);
        }
      });
    }
    return d;
  };
  const roadAt = (r: CRoad, s: number) => {
    const { count, step } = sample(r.idx);
    const x = Math.max(0, Math.min(count, s / step)),
      i = Math.min(count - 1, Math.floor(x));
    const a = height.get(vertex(r.idx, i)) ?? base[vertex(r.idx, i)]!,
      b = height.get(vertex(r.idx, i + 1)) ?? base[vertex(r.idx, i + 1)]!;
    return a + (b - a) * (x - i);
  };
  /** Structures whose deck does not carry the water's edge out to the next sample. */
  const noEdge = new Set<number>();
  /** A structure's outcome: the pin that steepened its ramps most and that grade (when `steep`),
   * whether it is held, and how much clearance over a road beneath it gave up past a wall. */
  type Solved = {
    pin: LiftPin;
    grade: number;
    steep: boolean;
    held?: boolean;
    cappedM: number;
    cappedBy?: LiftPin;
  };
  const solve = (members: number[], id: number, limits?: Map<number, number>): Solved => {
    const inside = new Set(members);
    // Another structure's vertices are its own.
    const other = (v: number) => region.has(v) && region.get(v) !== id;
    const walk = isWalk(members[0]!);
    const grade = walk
      ? footwayRampGrade
      : Math.min(
          ...members.map((v) => {
            const e = v < nodes.length ? at[v]![0]! : owner[v]!;
            return Math.min(
              withWalks.has(find(e)) ? footwayRampGrade : roadRampGrade(city.roads[e]!),
              onRoads?.roads.get(e) ?? Infinity,
            );
          }),
        );
    const N = new Map<number, number>();
    /** On terrain, what a footway needs to stand as high as the road bridge abreast of it: given
     * up past a wall, as a road beneath is. */
    const abreastNeeds = new Map<number, number>();
    let cappedM = 0;
    const edgeOf = (v: number) => (noEdge.has(id) ? -Infinity : (edgeNeeds.get(v) ?? -Infinity));
    for (const v of members) {
      let n = Math.max(need(v), edgeOf(v));
      // Past a wall: a road beneath gives up its clearance down to what the pins allow, and the
      // water's edge beside the deck is not carried out.
      const limit = limits?.get(v);
      if (limits && n > waterNeeds.get(v)!) {
        const edge = edgeOf(v);
        const road = Math.min(roadNeeds.get(v)!, limit ?? Infinity);
        cappedM = Math.max(cappedM, roadNeeds.get(v)! - road);
        n = Math.max(waterNeeds.get(v)!, road, edge <= (limit ?? Infinity) ? edge : -Infinity);
      }
      // A footway beside a road bridge stands at least as high as the road abreast of it; on
      // terrain, from its span (`bridgeSpans`), and wherever it runs abreast of one.
      if (walk && v >= nodes.length && !walkNodeOf.has(v)) {
        for (const r of besideRoads.get(owner[v]!) ?? []) {
          const road = city.roads[r]!;
          const near = nearestOnPolyline(road.reference, pos[v]!);
          const s = near.along - road.stations[0]!;
          if (
            s > 0 &&
            s < roads[r]!.lengthM &&
            near.away <= widthOf(road) / 2 + sidewalkM + way(owner[v]!).width
          )
            n = Math.max(
              n,
              spans
                ? roadAt(road, s) +
                    (spans.roads[r]?.(s) ?? spans.terrain.groundAt(pos[v]!.x, pos[v]!.y)) -
                    (spanAt(v) ?? spans.terrain.groundAt(pos[v]!.x, pos[v]!.y))
                : roadAt(road, s),
            );
        }
        const l = city.walk.links[owner[v]! - R]!;
        const along = (v - sample(owner[v]!).first) * sample(owner[v]!).step;
        const abreast = spans?.beside(
          pos[v]!,
          l.widthM,
          headingAtDistance(l.line, l.cumulative, along),
          l.layer,
        );
        if (abreast) {
          const h =
            roadAt(city.roads[abreast.road]!, abreast.s) +
            spans!.roads[abreast.road]!(abreast.s) -
            (spanAt(v) ?? spans!.terrain.groundAt(pos[v]!.x, pos[v]!.y));
          abreastNeeds.set(v, h);
          n = Math.max(n, limits ? Math.min(h, limits.get(v) ?? Infinity) : h);
        }
      }
      if (n > -Infinity) N.set(v, n);
    }
    // The raised points: the needs and the pins on the deck.
    const raised = new Map(N);
    for (const v of members)
      neighbors(v, (w) => {
        if (holds(w) && base[w]! > eps) raised.set(w, base[w]!);
      });
    // The upper envelope: a member between two raised points is no lower than the lower of the
    // two. On a tree that is the second highest of the highest raised points in each branch
    // around it. A node links the ways on either side of it that run on through it (meeting at
    // more than 120 degrees), not those that turn back (two carriageways that meet at a bridge's
    // end are not between each other); a structure with loops left is cut to a tree where its
    // raised points are highest, so no loop is cut between two of them.
    const isNode = (v: number) => owner[v]! < 0;
    const links: [number, number][] = [];
    const nodesIn: number[] = [];
    for (const v of members) {
      if (isNode(v)) {
        nodesIn.push(v);
        const around: number[] = [];
        neighbors(v, (w) => {
          if ((inside.has(w) || raised.has(w)) && !around.includes(w)) around.push(w);
        });
        const at = pos[v]!;
        const unit = (w: number) => {
          const dx = pos[w]!.x - at.x,
            dy = pos[w]!.y - at.y,
            d = Math.hypot(dx, dy) || 1;
          return [dx / d, dy / d] as const;
        };
        for (let i = 0; i < around.length; i++)
          for (let j = i + 1; j < around.length; j++) {
            const [ax, ay] = unit(around[i]!),
              [bx, by] = unit(around[j]!);
            if (ax * bx + ay * by < -0.5) links.push([around[i]!, around[j]!]);
          }
        continue;
      }
      neighbors(v, (w) => {
        if ((inside.has(w) && !isNode(w)) || (raised.has(w) && !inside.has(w))) links.push([v, w]);
      });
    }
    const F = upperEnvelope(
      [...members.filter((v) => !isNode(v)), ...[...raised.keys()].filter((v) => !inside.has(v))],
      links,
      raised,
    );
    // A node: the lower of the two sides it runs on through, the highest such pair.
    for (const v of nodesIn) {
      let f = raised.get(v) ?? -Infinity;
      const around: number[] = [];
      neighbors(v, (w) => {
        if (!around.includes(w)) around.push(w);
      });
      for (let i = 0; i < around.length; i++)
        for (let j = i + 1; j < around.length; j++) {
          const a = around[i]!,
            b = around[j]!;
          const [ax, ay] = [pos[a]!.x - pos[v]!.x, pos[a]!.y - pos[v]!.y];
          const [bx, by] = [pos[b]!.x - pos[v]!.x, pos[b]!.y - pos[v]!.y];
          if (ax * bx + ay * by >= -0.5 * Math.hypot(ax, ay) * Math.hypot(bx, by)) continue;
          f = Math.max(
            f,
            Math.min(
              F.get(a) ?? raised.get(a) ?? -Infinity,
              F.get(b) ?? raised.get(b) ?? -Infinity,
            ),
          );
        }
      if (f > -Infinity) F.set(v, f);
    }
    for (const v of [...F.keys()]) if (!inside.has(v)) F.delete(v);
    // The floor: the ground inside the structure, the grade profile outside it.
    const floor = (v: number) => (inside.has(v) ? 0 : base[v]!);
    // Down the permitted grade from the deck, onto the approaches where the ramp still stands above
    // them; pins are not passed.
    const H = new Map<number, number>();
    for (const v of members) H.set(v, Math.max(0, F.get(v) ?? -Infinity));
    // The pins on the deck ramp down too, into the structure.
    const pinned = new Map([...raised].filter(([v]) => !inside.has(v)));
    for (const [v, h] of F) heap.push(v, -h);
    for (const [v, h] of pinned) heap.push(v, -h);
    for (let v = heap.pop(); v !== undefined; v = heap.pop()) {
      const h = -heap.cost;
      if (h !== (H.get(v) ?? pinned.get(v))) continue;
      neighbors(v, (w, length) => {
        const down = h - length * grade;
        if ((pinned.has(v) && !inside.has(w)) || other(w)) return;
        if (holds(w) || down <= floor(w) || down <= (H.get(w) ?? -Infinity)) return;
        H.set(w, down);
        heap.push(w, -down);
      });
    }
    // What must hold: the envelope inside, the grade profile on the approaches.
    const must = (v: number) => (inside.has(v) ? Math.max(0, F.get(v) ?? 0) : base[v]!);
    // The pins next to it cap the ramps: at the permitted grade, or as steep as clearing it asks.
    const touched = (v: number) => H.has(v);
    const pinsMet = new Set<number>();
    for (const v of H.keys())
      neighbors(v, (w) => {
        if (holds(w)) pinsMet.add(w);
      });
    const cap = new Map<number, number>(),
      wall = new Map<number, number>();
    let steep: { pin: LiftPin; grade: number } | undefined;
    for (const p of pinsMet) {
      const d = distances(p, touched);
      let g = grade;
      for (const [v, dv] of d) if (v !== p && dv > 0) g = Math.max(g, (must(v) - base[p]!) / dv);
      if (g > grade + 1e-9 && (!steep || g > steep.grade)) steep = { pin: pinOf(p), grade: g };
      for (const [v, dv] of d)
        if (v !== p) {
          cap.set(v, Math.min(cap.get(v) ?? Infinity, base[p]! + g * dv));
          wall.set(v, Math.min(wall.get(v) ?? Infinity, base[p]! + wallGrade * dv));
        }
    }
    if (steep && steep.grade > wallGrade) {
      if (limits) return { ...steep, held: true, steep: true, cappedM: 0 };
      // Steeper than `wallGrade` a ramp is a wall. Where a road beneath asks for it, that road's
      // clearance is given up down to what the pins allow at `wallGrade`, and the structure is
      // solved again with one profile; where the water asks for it, the structure keeps its grade
      // profile.
      const overWall = members.some(
        (v) =>
          Math.max(roadNeeds.get(v) ?? -Infinity, edgeOf(v), abreastNeeds.get(v) ?? -Infinity) >
          Math.max(waterNeeds.get(v) ?? -Infinity, wall.get(v) ?? Infinity) + 1e-9,
      );
      if (!limits && overWall) {
        const again = solve(members, id, wall);
        return again?.held ? again : { ...again!, cappedBy: steep.pin };
      }
      return { ...steep, held: true, steep: true, cappedM: 0 };
    }
    const solved = new Map<number, number>();
    for (const [v, h] of H) solved.set(v, Math.min(h, cap.get(v) ?? Infinity));
    // Round the kinks: each sample takes the mean over `roundM` either side along its way, no
    // higher than the caps and no lower than what it must hold with the permitted grade down from
    // it (so a rounded kink is never steeper than the ramps).
    const owners = new Set([...solved.keys()].filter((v) => owner[v]! >= 0).map((v) => owner[v]!));
    for (const e of owners) {
      const { count, step } = sample(e);
      const values = Array.from({ length: count + 1 }, (_, k) => {
        const v = vertex(e, k);
        return solved.get(v) ?? height.get(v) ?? base[v]!;
      });
      const floorAt = values.map((h, k) => {
        const v = vertex(e, k);
        return k > 0 && k < count && solved.has(v) ? must(v) : h;
      });
      for (let k = 1; k <= count; k++)
        floorAt[k] = Math.max(floorAt[k]!, floorAt[k - 1]! - grade * step);
      for (let k = count - 1; k >= 0; k--)
        floorAt[k] = Math.max(floorAt[k]!, floorAt[k + 1]! - grade * step);
      const reach = Math.max(1, Math.round(roundM / step));
      // The samples re-made, and those within reach of them (the foot of a ramp on an approach).
      const near = values.map(() => false);
      for (let k = 1; k < count; k++)
        if (solved.has(vertex(e, k)))
          for (let j = Math.max(1, k - reach); j <= Math.min(count - 1, k + reach); j++)
            near[j] = true;
      for (let k = 1; k < count; k++) {
        const v = vertex(e, k);
        if (!near[k] || holds(v) || other(v)) continue;
        const r = Math.min(reach, k, count - k);
        let sum = 0;
        for (let j = k - r; j <= k + r; j++) sum += values[j]!;
        const h = Math.min(Math.max(sum / (2 * r + 1), floorAt[k]!), cap.get(v) ?? Infinity);
        // An approach two structures ramp onto takes the higher.
        height.set(v, inside.has(v) ? h : Math.max(h, height.get(v) ?? -Infinity));
        writes[id]!.push(v);
      }
    }
    for (const [v, h] of solved)
      if (owner[v]! < 0) {
        height.set(v, inside.has(v) ? h : Math.max(h, height.get(v) ?? -Infinity));
        writes[id]!.push(v);
      }
    return { pin: steep?.pin ?? 'junction', grade: steep?.grade ?? grade, steep: !!steep, cappedM };
  };
  const writes = regions.map((): number[] => []);
  const steepByRegion = regions.map(() => undefined as Solved | undefined);
  // A road bridge and the footways beside it are one deck: where either is held, both are.
  const beside = regions.map((members) => {
    const roadsBeside = new Set(
      members.flatMap((v) => (owner[v]! >= R ? (besideRoads.get(owner[v]!) ?? []) : [])),
    );
    const ids = new Set<number>();
    for (const r of roadsBeside) {
      const { count } = sample(r);
      for (let k = 1; k < count; k++) {
        const g = region.get(vertex(r, k));
        if (g !== undefined) ids.add(g);
      }
    }
    return [...ids];
  });
  const hold = (id: number, by: Solved) => {
    for (const v of writes[id]!) height.delete(v);
    writes[id] = [];
    steepByRegion[id] = { ...by, held: true, cappedM: 0 };
  };
  const solveAll = () => {
    height.clear();
    writes.forEach((_, id) => (writes[id] = []));
    for (const walkPass of [false, true]) {
      // On terrain, a walk node a footbridge's deck holds at (a stair's landing, a junction of
      // walks) abreast of a road bridge holds the road's height there, as the deck beside it does.
      if (walkPass && spans)
        for (const [n, v] of walkVertex) {
          const abreast =
            pins[v] && spans.beside(city.walk.nodes[n]!.pos, 0, undefined, spans.walkLayers[n]);
          if (!abreast || spans.walkNodes[n] === undefined) continue;
          base[v] = spans.walkNodeBase[n] = Math.max(
            spans.walkNodeBase[n] ?? base[v]!,
            roadAt(city.roads[abreast.road]!, abreast.s) +
              spans.roads[abreast.road]!(abreast.s) -
              spans.walkNodes[n],
          );
        }
      regions.forEach((members, id) => {
        if (isWalk(members[0]!) === walkPass) steepByRegion[id] = solve(members, id);
      });
    }
    for (let changed = true; changed;) {
      changed = false;
      beside.forEach((roadRegions, walk) => {
        for (const road of roadRegions) {
          const [a, b] = [steepByRegion[walk], steepByRegion[road]];
          if (a?.held && !b?.held) hold(road, a);
          else if (b?.held && !a?.held) hold(walk, b);
          else continue;
          changed = true;
        }
      });
    }
  };
  solveAll();
  // The water's edge carried out to the next sample gives way too where a structure, or the deck
  // beside it, ended up held: those are solved again without it.
  regions.forEach((_, id) => {
    if (!steepByRegion[id]?.held) return;
    noEdge.add(id);
    for (const road of beside[id]!) noEdge.add(road);
    beside.forEach((roadRegions, walk) => {
      if (roadRegions.includes(id)) noEdge.add(walk);
    });
  });
  if (noEdge.size) solveAll();

  // The new profiles, sampled; a way's ends meet its nodes.
  for (const [v, h] of height) if (v < nodes.length) nodes[v] = h;
  sampled.forEach(({ count }, e) => {
    const profile = Array.from({ length: count + 1 }, (_, i) => {
      const v = vertex(e, i);
      return height.get(v) ?? base[v]!;
    });
    if (profile.every((h, i) => Math.abs(h - base[vertex(e, i)]!) < 1e-6)) return;
    if (e < R) roads[e]!.lift = Float64Array.from(profile);
    else walks[e - R] = Float64Array.from(profile);
  });
  const spanVertices = (span: Span) => {
    const { step } = sample(span.way);
    const a = Math.round(span.from / step),
      b = Math.round(span.to / step);
    return Array.from({ length: b - a + 1 }, (_, i) => vertex(span.way, a + i));
  };
  return crossings.map(({ way: road, s, needM, footways, ...span }): WaterwayCrossing => {
    const vs = spanVertices({ way: road, s, ...span });
    const final = (v: number) => height.get(v) ?? base[v]!;
    const short = vs.find((v) => final(v) < needM - 1e-6);
    const ids = vs.map((v) => region.get(v)).filter((id) => id !== undefined);
    const at = (id: number | undefined) => (id === undefined ? undefined : steepByRegion[id]);
    const steep = ids.find((id) => at(id)?.held || at(id)?.steep);
    const capped = at(ids.find((id) => (at(id)?.cappedM ?? 0) > 0));
    return {
      road,
      s,
      needM,
      baseM: Math.min(...vs.map((v) => base[v]!)),
      heightM: Math.min(...vs.map(final)),
      footways: [...new Set(footways.map((f) => f.way - R))],
      ...(short !== undefined && holds(short) && { heldBy: pinOf(short) }),
      ...(capped && { cappedBy: capped.cappedBy ?? capped.pin, cappedM: capped.cappedM }),
      ...(steep !== undefined &&
        (steepByRegion[steep]!.held
          ? { heldBy: steepByRegion[steep]!.pin, steepGrade: steepByRegion[steep]!.grade }
          : { steepBy: steepByRegion[steep]!.pin, steepGrade: steepByRegion[steep]!.grade })),
    };
  });
}

/**
 * TASK-519: the headroom a path needs under a structure, from its walking surface to the deck's
 * underside. A shared foot and cycle path (`highway=path`, usually `bicycle=designated` beside a
 * German river) needs ERA 2010's clear space for cycle traffic: 2.25 m of traffic space and 0.25 m
 * of safety space, 2.5 m (checked through the Bavarian cycle-route guide that quotes it). A
 * footway needs 2.3 m: the pedestrian headroom usually quoted from DMRB CD 143, just above the
 * German guides' 2.25 m traffic space (CD 143's clause not checked against its text; see the
 * TASK-519 findings).
 */
export const pathHeadroomM = (link: Pick<CWalkLink, 'kind'>) => (link.kind === 'path' ? 2.5 : 2.3);
/** TASK-519: a path may dip only in the river's corridor: inside the drawn water body (on its
 * bank) or within one water width W of its drawn edge (`bankBandM`), as a town river's berms beside
 * its low-water channel, but at least the 5 m riparian strip of WHG section 38 (3) and at most the
 * 14 m within which TASK-488 counts a road or a building as standing on the bank. */
export const bankBandM = (widthM: number) => Math.min(14, Math.max(5, widthM));
const paving = 0.14;
/** TASK-519: the least headroom a dip must win under a deck to be drawn. A shallower cut does not
 * change who fits under the deck (a cyclist's 2.25 m, a walker's 2.0 m) and reads as a defect in
 * the bank, so the path stays at grade and the crossing is reported. */
export const bankMinGainM = 0.3;

/** What holds a bank path's height: the end of the mapped way, a walk junction with anything but
 * another bank path (a sidewalk, a crossing, a footbridge), stairs, an entrance, a road or junction
 * at grade it crosses, or a point outside the corridor (`bankBandM`). */
export type BankPin = 'end' | 'junction' | 'stairs' | 'entrance' | 'road' | 'corridor';

/** TASK-519: a path at grade passing under a deck with less headroom than it needs, before and
 * after the dip. */
export interface BankCrossing {
  link: number;
  /** The deck: a footbridge's walk link id or a road id. */
  deck: string;
  needM: number;
  /** The least headroom under the deck at the path's grade, and with the dip. */
  beforeM: number;
  afterM: number;
  /** Whether the path lies in the corridor under the deck. */
  corridor: boolean;
  /** Where the path cannot dip far enough: the pin that holds it, or the water bound. */
  cappedBy?: BankPin | 'water';
  /** The headroom a dip would have won, under `bankMinGainM`: the path stays at grade. */
  shallowM?: number;
  /** The path's lowest floor under the deck, and that above the water's drawn surface. */
  floorM: number;
  aboveWaterM?: number;
}

/**
 * TASK-519: riverside paths dip under low decks, in 3D. A footway or path at grade (not stairs,
 * not a sidewalk, crossing or footbridge) that passes under a footbridge's or a road's deck with
 * less headroom than it needs (`pathHeadroomM`, from its paving to the deck's underside) gets its
 * own profile, as a riverside path runs down by the water under a bridge:
 *
 * 1. Where. Only in the river's corridor (`bankBandM`); a path elsewhere under a low deck is only
 *    reported.
 * 2. How deep. Under the deck the path's floor is the deck's underside less the headroom, never
 *    below the drawn water surface beside it plus `freeboardM` (TASK-518's freeboard of an untagged
 *    river: the floating debris a soffit clears also stays off the path).
 * 3. The profile. The dip holds its depth `roundM` past the deck and ramps up at 6%
 *    (`footwayRampGrade`, DIN 18040), rounded by the mean over `roundM` either side as TASK-518's
 *    crests are, never deeper than the deck asks carried up at the grade. The pins (`BankPin`) keep
 *    the ground's height; one too near caps the dip at what the grade allows from it, as does the
 *    water, and the shortfall is reported (`cappedBy`). A bank path joining the dip in the corridor
 *    carries it at the grade, so paths meet at one height; any other link at a junction pins it.
 * 4. Worth it. A dip that wins less than `bankMinGainM` under its deck is dropped (`shallowM`).
 *
 * Render only, like `profileBridges`: the profiles go to `walks` (by walk link, from the ground),
 * which the walk meshes and 3D walkers read. Returns every such crossing, dipped or not.
 */
export function profileBankPaths(
  city: CompiledCity,
  source: CityGeometry,
  { beside }: WaterLookup,
  roads: readonly RoadHeight[],
  walks: (Float64Array | undefined)[],
  spans?: BridgeSpans,
): { crossings: BankCrossing[]; dipped: number[] } {
  const links = city.walk.links,
    walkNodes = city.walk.nodes;
  const levels = walkLevels(city);
  const eligible = (l: CWalkLink) =>
    (l.kind === 'footway' || l.kind === 'path') &&
    l.layer === 0 &&
    !l.generated &&
    l.road === undefined &&
    l.node === undefined &&
    levels[l.from] === 0 &&
    levels[l.to] === 0 &&
    !isFootbridge(city, l);
  // The decks: footbridges (not stairs) and raised roads, with their surface above the ground.
  interface Deck {
    id: string;
    line: readonly Vec2[];
    widthM: number;
    surface: (p: Vec2) => number;
    underM: number;
    ends: Vec2[];
  }
  const decks: Deck[] = [];
  for (const l of links)
    if (l.layer >= 1 && l.kind !== 'steps' && isFootbridge(city, l)) {
      const profile: RoadHeight = {
        ...(spans?.walkProfiles[l.idx] ?? {
          lengthM: l.lengthM,
          fromM: levels[l.from]! * 5,
          toM: levels[l.to]! * 5,
          deckM: l.layer * 5,
        }),
        ...(walks[l.idx] && { lift: walks[l.idx] }),
      };
      decks.push({
        id: l.id,
        line: l.line,
        widthM: l.widthM,
        surface: (p) => {
          const along = alongOnPolyline(l.line, p),
            span = spans?.walks[l.idx]?.(along);
          const h = gradeAt(profile, along) + paving;
          return span === undefined ? h : h + span - spans!.terrain.groundAt(p.x, p.y);
        },
        underM: footbridgeSize.deckM,
        ends: [walkNodes[l.from]!.pos, walkNodes[l.to]!.pos],
      });
    }
  for (const r of city.roads)
    if (raisedRoad(roads[r.idx]!))
      decks.push({
        id: r.id,
        line: r.reference,
        widthM: r.lanes.reduce((sum, l) => sum + city.lanes[l]!.widthM, 0),
        surface: (p) => {
          const s = roadStation(r, p),
            span = spans?.roads[r.idx]?.(s);
          const h = gradeAt(roads[r.idx]!, s);
          return span === undefined ? h : h + span - spans!.terrain.groundAt(p.x, p.y);
        },
        underM: roadDeckM,
        ends: [],
      });
  if (!decks.length) return { crossings: [], dipped: [] };
  const deckIndex = new Flatbush(decks.length);
  for (const d of decks) {
    const b = boxOf(d.line);
    deckIndex.add(b.minX, b.minY, b.maxX, b.maxY);
  }
  deckIndex.finish();

  // The crossings: a deck's line over a path's, not where the two meet at a walk node.
  const crossings: {
    link: CWalkLink;
    deck: Deck;
    from: number;
    to: number;
    vertices: number[];
    beforeM: number;
  }[] = [];
  for (const l of links) {
    if (!eligible(l)) continue;
    const b = boxOf(l.line);
    for (const k of deckIndex.search(b.minX, b.minY, b.maxX, b.maxY)) {
      const d = decks[k]!;
      for (const hit of polylineCrossings(l.line, d.line)) {
        if (d.ends.some((q) => Math.hypot(q.x - hit.point.x, q.y - hit.point.y) < 1)) continue;
        const u = headingAtDistance(l.line, l.cumulative, hit.alongA);
        const v = headingAtDistance(d.line, cumulativeLengths(d.line), hit.alongB);
        const half = d.widthM / 2 / Math.max(0.3, Math.abs(Math.sin(u - v))) + l.widthM / 2;
        crossings.push({
          link: l,
          deck: d,
          from: Math.max(0, hit.alongA - half),
          to: Math.min(l.lengthM, hit.alongA + half),
          vertices: [],
          beforeM: Infinity,
        });
      }
    }
  }
  if (!crossings.length) return { crossings: [], dipped: [] };

  // The graph: walk nodes are vertices 0..N-1, then each bank path's samples (`liftStepM`).
  const N = walkNodes.length;
  const pos: Vec2[] = walkNodes.map((n) => n.pos),
    ownerOf: number[] = walkNodes.map(() => -1);
  const sampled = new Map<number, { first: number; count: number; step: number }>();
  const sample = (l: CWalkLink) => {
    let entry = sampled.get(l.idx);
    if (entry) return entry;
    const count = Math.max(1, Math.ceil(l.lengthM / liftStepM));
    entry = { first: pos.length - 1, count, step: l.lengthM / count };
    sampled.set(l.idx, entry);
    for (let i = 1; i < count; i++) {
      pos.push(pointAtDistance(l.line, l.cumulative, i * entry.step));
      ownerOf.push(l.idx);
    }
    return entry;
  };
  const vertex = (l: CWalkLink, i: number) => {
    const { first, count } = sample(l);
    return i <= 0 ? l.from : i >= count ? l.to : first + i;
  };
  const neighbors = (v: number, visit: (w: number, lengthM: number) => void) => {
    const at =
      v < N ? walkNodes[v]!.links.map((j) => links[j]!).filter(eligible) : [links[ownerOf[v]!]!];
    for (const l of at) {
      const { first, count, step } = sample(l);
      const i = v === l.from ? 0 : v === l.to ? count : v - first;
      if (i > 0) visit(vertex(l, i - 1), step);
      if (i < count) visit(vertex(l, i + 1), step);
    }
  };

  // The corridor: the water beside a vertex within its band.
  const corridorOf = new Map<number, { levelM: number } | null>();
  const corridor = (v: number) => {
    let c = corridorOf.get(v);
    if (c !== undefined) return c;
    const w = beside(pos[v]!, 14);
    c = w && w.awayM <= bankBandM(w.widthM) ? { levelM: w.levelM } : null;
    corridorOf.set(v, c);
    return c;
  };
  // Roads and junctions at grade, which a path crossing them meets at their height.
  let atGrade: Flatbush | undefined, gradeRings: Vec2[][];
  const onRoad = (p: Vec2) => {
    if (!atGrade) {
      gradeRings = [
        ...city.roads
          .filter((r) => !raisedRoad(roads[r.idx]!) && r.grade === 0)
          .map((r) => r.surface),
        ...city.nodes.filter((n) => n.grade === 0).map((n) => n.outline),
      ].filter((ring) => ring.length >= 3);
      atGrade = new Flatbush(Math.max(1, gradeRings.length));
      for (const ring of gradeRings) {
        const b = boxOf(ring);
        atGrade.add(b.minX, b.minY, b.maxX, b.maxY);
      }
      if (!gradeRings.length) atGrade.add(0, 0, 0, 0);
      atGrade.finish();
    }
    return atGrade
      .search(p.x, p.y, p.x, p.y)
      .some((i) => gradeRings[i] && pointInPolygon(p, [...gradeRings[i]!, gradeRings[i]![0]!]));
  };
  const pinOf = new Map<number, BankPin | null>();
  const pin = (v: number): BankPin | undefined => {
    let p = pinOf.get(v);
    if (p !== undefined) return p ?? undefined;
    p = null;
    if (v < N) {
      const node = walkNodes[v]!;
      // A place's generated access link is not drawn and holds nothing; a mapped entrance does.
      const at = node.links.map((j) => links[j]!).filter((l) => l.kind !== 'access');
      if (at.length < 2) p = 'end';
      else if (at.some((l) => l.kind === 'steps')) p = 'stairs';
      else if (node.sourceIds.some((id) => source.walk?.nodes[id]?.entrance)) p = 'entrance';
      else if (
        at.some((l) => l.kind === 'crossing' || l.kind === 'sidewalk' || l.kind === 'corner')
      )
        p = 'road';
      else if (!at.every(eligible)) p = 'junction';
    }
    if (!p && !corridor(v)) p = 'corridor';
    // A junction with a path that leaves the corridor.
    if (!p && v < N)
      neighbors(v, (w) => {
        if (!corridor(w)) p = 'corridor';
      });
    if (!p && onRoad(pos[v]!)) p = 'road';
    pinOf.set(v, p);
    return p ?? undefined;
  };

  // 2. What each sample under a deck asks: its floor (from the ground) for the headroom.
  const target = new Map<number, number>();
  for (const c of crossings) {
    const { count, step } = sample(c.link);
    const need = pathHeadroomM(c.link);
    for (let i = Math.floor(c.from / step); i <= Math.min(count, Math.ceil(c.to / step)); i++) {
      const v = vertex(c.link, i);
      const p = pos[v]!;
      const top = c.deck.surface(p);
      if (top <= paving + 0.05) continue;
      const under = top - c.deck.underM;
      c.vertices.push(v);
      c.beforeM = Math.min(c.beforeM, under - paving);
      // No deeper than the water allows: the dip's flat bottom then ends at the deck, not where a
      // ramp from an unreachable depth would cross the water's bound.
      if (pin(v)) continue;
      const floor = Math.max(under - need - paving, corridor(v)!.levelM + freeboardM);
      if (floor < -1e-6) target.set(v, Math.min(target.get(v) ?? 0, floor));
    }
  }
  const grade = footwayRampGrade;
  /** Distances from `from` along the bank paths within `reach`; pins are reached, not passed. */
  const heap = new MinHeap();
  const distances = (from: number, reach: number) => {
    const d = new Map<number, number>([[from, 0]]);
    heap.push(from, 0);
    for (let v = heap.pop(); v !== undefined; v = heap.pop()) {
      const dv = heap.cost;
      if (dv !== d.get(v) || (v !== from && pin(v))) continue;
      neighbors(v, (w, length) => {
        const dw = dv + length;
        if (dw <= reach && dw < (d.get(w) ?? Infinity)) {
          d.set(w, dw);
          heap.push(w, dw);
        }
      });
    }
    return d;
  };
  // 3. The dip: from each target its depth held `roundM` on, then up at the grade (`dip`); the
  // strict need, up at the grade from the target itself (`deep`).
  const profileFrom = (target: ReadonlyMap<number, number>) => {
    const dip = new Map<number, number>(),
      deep = new Map<number, number>();
    for (const [t, h] of target)
      for (const [v, d] of distances(t, -h / grade + 2 * roundM + liftStepM)) {
        dip.set(v, Math.min(dip.get(v) ?? 0, h + grade * Math.max(0, d - roundM)));
        deep.set(v, Math.min(deep.get(v) ?? 0, h + grade * d));
      }
    // The floor: the pins at the ground, each vertex no lower than the water beside it allows, both
    // carried down at the grade; and what set it.
    const floor = new Map<number, number>(),
      floorBy = new Map<number, BankPin | 'water'>();
    for (const v of dip.keys()) {
      const c = corridor(v);
      const own = pin(v) ? 0 : Math.min(0, c!.levelM + freeboardM);
      floor.set(v, own);
      floorBy.set(v, pin(v) ?? 'water');
      heap.push(v, -own);
    }
    for (let v = heap.pop(); v !== undefined; v = heap.pop()) {
      const h = -heap.cost;
      if (h !== floor.get(v)) continue;
      neighbors(v, (w, length) => {
        const down = h - grade * length;
        if (!floor.has(w) || down <= floor.get(w)!) return;
        floor.set(w, down);
        floorBy.set(w, floorBy.get(v)!);
        heap.push(w, -down);
      });
    }
    const H = new Map<number, number>();
    for (const [v, h] of dip) H.set(v, pin(v) ? 0 : Math.min(0, Math.max(h, floor.get(v)!)));

    // Each path's profile, rounded: the mean over `roundM` either side, no deeper than the strict
    // need and no lower than the floor.
    const touched = new Set([...H.keys()].filter((v) => v >= N).map((v) => ownerOf[v]!));
    for (const v of H.keys())
      if (v < N) for (const j of walkNodes[v]!.links) if (eligible(links[j]!)) touched.add(j);
    const final = new Map<number, number>(),
      profiles = new Map<number, Float64Array>();
    for (const j of [...touched].sort((a, b) => a - b)) {
      const l = links[j]!;
      const { count, step } = sample(l);
      const values = Array.from({ length: count + 1 }, (_, k) => H.get(vertex(l, k)) ?? 0);
      const reach = Math.max(1, Math.round(roundM / step));
      const profile = values.map((h, k) => {
        const v = vertex(l, k);
        if (k === 0 || k === count || !H.has(v) || pin(v)) return h;
        const r = Math.min(reach, k, count - k);
        let sum = 0;
        for (let i = k - r; i <= k + r; i++) sum += values[i]!;
        const h2 = Math.max(floor.get(v)!, Math.min(sum / (2 * r + 1), deep.get(v)!, 0));
        final.set(v, h2);
        return h2;
      });
      if (profile.some((h) => h < -1e-6)) profiles.set(j, Float64Array.from(profile));
    }
    for (const [v, h] of H) if (!final.has(v)) final.set(v, h);
    return { final, floorBy, profiles };
  };
  const roomAt = (c: (typeof crossings)[number], v: number, final: ReadonlyMap<number, number>) =>
    c.deck.surface(pos[v]!) - c.deck.underM - (final.get(v) ?? 0) - paving;
  // 4. A dip that wins less than `bankMinGainM` under its deck is dropped and the rest re-profiled
  // (a dip of one deck may deepen another's: repeated until none is dropped).
  const first = profileFrom(target);
  let result = first;
  const targeted = crossings.filter((c) => c.vertices.some((v) => target.has(v)));
  const done = new Set<(typeof crossings)[number]>(),
    shallow = new Map<(typeof crossings)[number], number>(),
    shallowBy = new Map<(typeof crossings)[number], BankPin | 'water'>();
  for (let pass = 0; pass < 4; pass++) {
    let dropped = false;
    for (const c of targeted) {
      if (done.has(c)) continue;
      const rooms = c.vertices.map((v) => roomAt(c, v, result.final));
      const gain = Math.min(...rooms) - c.beforeM;
      if (gain >= bankMinGainM) continue;
      done.add(c);
      // A pin at the deck leaves no dip to drop; the crossing keeps the pin's report.
      if (gain > 0.005) {
        const worst = c.vertices[rooms.indexOf(Math.min(...rooms))]!;
        shallow.set(c, gain);
        shallowBy.set(c, pin(worst) ?? result.floorBy.get(worst) ?? 'water');
      }
      for (const v of c.vertices) target.delete(v);
      dropped = true;
    }
    if (!dropped) break;
    result = profileFrom(target);
  }
  const { final, floorBy, profiles } = result;
  const dipped = [...profiles.keys()];
  for (const [j, profile] of profiles) walks[j] = profile;

  // One report per path and deck: a path that crosses a deck's line twice keeps the worse.
  const report = new Map<string, BankCrossing>();
  for (const c of crossings) {
    if (!c.vertices.length || c.beforeM >= pathHeadroomM(c.link) - 0.01) continue;
    const need = pathHeadroomM(c.link);
    let worst = c.vertices[0]!,
      afterM = Infinity;
    for (const v of c.vertices) {
      const room = roomAt(c, v, final);
      if (room < afterM) [worst, afterM] = [v, room];
    }
    const floorM = Math.min(...c.vertices.map((v) => final.get(v) ?? 0));
    const water = corridor(worst);
    const key = `${c.link.idx} ${c.deck.id}`;
    if ((report.get(key)?.afterM ?? Infinity) <= afterM) continue;
    report.set(key, {
      link: c.link.idx,
      deck: c.deck.id,
      needM: need,
      beforeM: c.beforeM,
      afterM,
      corridor: !!water,
      ...(afterM < need - 0.01 && {
        cappedBy:
          shallowBy.get(c) ??
          pin(worst) ??
          // A crossing left at grade keeps what held it before any dip was dropped.
          (afterM - c.beforeM > 0.005 ? floorBy : first.floorBy).get(worst) ??
          'water',
      }),
      ...(shallow.has(c) && { shallowM: Math.max(0, shallow.get(c)!) }),
      floorM,
      ...(water && { aboveWaterM: floorM - water.levelM }),
    });
  }
  return { crossings: [...report.values()], dipped };
}

/**
 * TASK-520: the steepest a walk link carried up to a raised surface ramps where 6% does not fit:
 * 1:12, the steepest running slope of a ramp run in the 2010 ADA Standards (405.2) and the limit
 * of the UK's Inclusive Mobility and BS 8300-1 for a short ramp.
 */
export const steepestWalkGrade = 1 / 12;

/** What holds a carried walk link at its own height: the end of the mapped way, stairs, a mapped
 * entrance, a road or walk surface at grade (a sidewalk, corner or crossing of a road at grade, or
 * a road or junction surface the link crosses), any other walk link at grade, a deck over it, or
 * another raised surface it meets lower down (`surface`). */
export type JoinPin = 'end' | 'stairs' | 'entrance' | 'road' | 'junction' | 'deck' | 'surface';

/** TASK-520: a raised walk or road surface that a walk link at grade meets, and the height the
 * link reaches there. */
export interface RampJoin {
  /** The carried link (`city.walk.links`). */
  link: number;
  /** The raised surface: a walk link's id at a walk node, or a road's (or junction's) id the link
   * crosses at its level. */
  surface: string;
  /** The walk node where they meet, when they meet at one. */
  node?: number;
  heightM: number;
  /** The link's height there; under `heightM` where a pin within reach holds it. */
  reachedM: number;
  cappedBy?: JoinPin;
}

/**
 * TASK-520: walk links at grade carry a raised surface's height in, in 3D. TASK-518 lifts a bridge's
 * approaches, and the sidewalks on them, above the ground on roads the network keeps at grade; a
 * footway or path the walk network joins to such a sidewalk, or that crosses such a road at its own
 * level (OSM's `layer`), met it with a step, and junction corners beside the ramp did too.
 *
 * The carriers: drawn walk links at grade with no profile of their own (not stairs, sidewalks,
 * crossings or ways on a road; a corner only at a junction at grade; not TASK-518's lifted or
 * TASK-519's dipped links). They meet every surface they join at its height: at a walk node, the
 * height of any other link there (a sidewalk on a lifted road, a lifted footway); along the link,
 * the surface of a road or junction at its level that it crosses. From there they ramp down at 6%
 * (`footwayRampGrade`, DIN 18040), rounded over `roundM` as TASK-518's ramps are. Pins keep their
 * height (`JoinPin`, the ground's): where one is too near for 6%, the ramp steepens up to
 * `steepestWalkGrade` from it, and a surface even that cannot reach is met short, reported with the
 * pin (`cappedBy`).
 *
 * Render only, like `profileBridges`: the profiles go to `walks` (by walk link, from the ground).
 */
export function profileRampJoins(
  city: CompiledCity,
  source: CityGeometry,
  roads: readonly RoadHeight[],
  nodes: readonly number[],
  walks: (Float64Array | undefined)[],
  spans?: BridgeSpans,
): { joins: RampJoin[]; carried: number[] } {
  const links = city.walk.links,
    walkNodes = city.walk.nodes;
  const levels = walkLevels(city);
  const N = walkNodes.length;
  const carriers = links.map(
    (l) =>
      !walks[l.idx] &&
      l.road === undefined &&
      (l.kind === 'corner' ? nodes[l.node!] === 0 : l.node === undefined) &&
      l.kind !== 'steps' &&
      l.kind !== 'access' &&
      l.kind !== 'sidewalk' &&
      l.kind !== 'crossing' &&
      l.kind !== 'living_street' &&
      l.layer === 0 &&
      levels[l.from] === 0 &&
      levels[l.to] === 0 &&
      !isFootbridge(city, l),
  );
  const carrier = (l: CWalkLink) => carriers[l.idx]!;
  const raisedM = 0.005;

  // The road and junction surfaces at grade that 518 raised, and every surface for the pins.
  interface Surface {
    id: string;
    ring: Vec2[];
    grade: number;
    at: (p: Vec2) => number;
    raised: boolean;
  }
  const surfaces: Surface[] = [
    ...city.roads.map((r) => ({
      id: r.id,
      ring: [...r.surface, r.surface[0]!],
      grade: r.grade,
      at: (p: Vec2) => {
        const s = roadStation(r, p),
          span = spans?.roads[r.idx]?.(s);
        const h = gradeAt(roads[r.idx]!, s);
        return span === undefined ? h : h + span - spans!.terrain.groundAt(p.x, p.y);
      },
      raised: r.grade === 0 && !!roads[r.idx]!.lift?.some((h) => h > raisedM),
    })),
    ...city.nodes.map((n) => ({
      id: n.id,
      ring: n.outline.length ? [...n.outline, n.outline[0]!] : [],
      grade: n.grade,
      at: (p: Vec2) => {
        const span = spans?.nodes[n.idx];
        return span === undefined
          ? nodes[n.idx]!
          : nodes[n.idx]! + span - spans!.terrain.groundAt(p.x, p.y);
      },
      raised: n.grade === 0 && nodes[n.idx]! > raisedM,
    })),
  ].filter((s) => s.ring.length >= 4);
  const lifted = surfaces.filter((s) => s.raised);
  const box = (ring: readonly Vec2[]) => {
    const b = boxOf(ring);
    return [b.minX, b.minY, b.maxX, b.maxY] as const;
  };
  const liftedIndex = new Flatbush(Math.max(1, lifted.length));
  for (const s of lifted) liftedIndex.add(...box(s.ring));
  if (!lifted.length) liftedIndex.add(0, 0, 0, 0);
  liftedIndex.finish();

  // The graph: walk nodes are vertices 0..N-1, then each carrier's samples (`liftStepM`).
  const pos: Vec2[] = walkNodes.map((n) => n.pos),
    ownerOf: number[] = walkNodes.map(() => -1);
  const sampled = new Map<number, { first: number; count: number; step: number }>();
  const sample = (l: CWalkLink) => {
    let entry = sampled.get(l.idx);
    if (entry) return entry;
    const count = Math.max(1, Math.ceil(l.lengthM / liftStepM));
    entry = { first: pos.length - 1, count, step: l.lengthM / count };
    sampled.set(l.idx, entry);
    for (let i = 1; i < count; i++) {
      pos.push(pointAtDistance(l.line, l.cumulative, i * entry.step));
      ownerOf.push(l.idx);
    }
    return entry;
  };
  const vertex = (l: CWalkLink, i: number) => {
    const { first, count } = sample(l);
    return i <= 0 ? l.from : i >= count ? l.to : first + i;
  };
  const neighbors = (v: number, visit: (w: number, lengthM: number) => void) => {
    const at =
      v < N ? walkNodes[v]!.links.map((j) => links[j]!).filter(carrier) : [links[ownerOf[v]!]!];
    for (const l of at) {
      const { first, count, step } = sample(l);
      const i = v === l.from ? 0 : v === l.to ? count : v - first;
      if (i > 0) visit(vertex(l, i - 1), step);
      if (i < count) visit(vertex(l, i + 1), step);
    }
  };

  // What fixes a vertex's height: a surface it meets (`h` above the ground, `by` its id) or a pin.
  type Anchor = { h: number; by?: string; pin?: JoinPin };
  let all: Flatbush | undefined, decks: CWalkLink[];
  /** The surfaces at `p` at grade (the highest), or a deck over the paving within `half` of it. */
  const covering = (p: Vec2, half = 0) => {
    if (!all) {
      decks = links.filter((l) => l.layer > 0 && l.kind !== 'steps' && isFootbridge(city, l));
      all = new Flatbush(Math.max(1, surfaces.length + decks.length));
      for (const s of surfaces) all.add(...box(s.ring));
      for (const l of decks) {
        const [x0, y0, x1, y1] = box(l.line);
        all.add(x0 - l.widthM, y0 - l.widthM, x1 + l.widthM, y1 + l.widthM);
      }
      if (!surfaces.length && !decks.length) all.add(0, 0, 0, 0);
      all.finish();
    }
    let at: Anchor | undefined,
      under = false,
      beside = false;
    for (const i of all.search(p.x - half, p.y - half, p.x + half, p.y + half)) {
      if (i >= surfaces.length) {
        const l = decks[i - surfaces.length];
        const away = l ? nearestOnPolyline(l.line, p).away - l.widthM / 2 : Infinity;
        if (away <= 0) under = true;
        else if (away <= half) beside = true;
        continue;
      }
      const s = surfaces[i]!;
      const inside = pointInPolygon(p, s.ring);
      if (s.grade > 0) {
        if (inside) under = true;
        else if (half && nearestOnPolyline(s.ring, p).away <= half) beside = true;
      } else if (inside && s.grade === 0) {
        const h = s.at(p);
        if (!at || h > at.h) at = { h, by: s.id, ...(h <= raisedM && { pin: 'road' as const }) };
      }
    }
    // Under a deck, or with its paving reaching under one off a raised surface, the link keeps its
    // height, so no headroom under a deck shrinks (TASK-519).
    const deck = { h: 0, pin: 'deck' as const };
    return under ? deck : (at ?? (beside ? deck : undefined));
  };
  const heightAtNode = (l: CWalkLink, v: number) => {
    const p = walkNodes[v]!.pos;
    const road = l.road ?? (l.kind === 'crossing' ? l.crossing?.road : undefined);
    if (road !== undefined && (l.road !== undefined || roads[road]!.lift))
      return gradeAt(roads[road]!, roadStation(city.roads[road]!, p));
    if (l.node !== undefined) return nodes[l.node]!;
    const lift = walks[l.idx];
    if (lift) return v === l.from ? lift[0]! : lift[lift.length - 1]!;
    return levels[v]! * 5;
  };
  const anchors = new Map<number, Anchor | null>();
  const anchor = (v: number): Anchor | undefined => {
    let a = anchors.get(v);
    if (a !== undefined) return a ?? undefined;
    a = null;
    if (v < N) {
      const node = walkNodes[v]!;
      const at = node.links.map((j) => links[j]!).filter((l) => l.kind !== 'access');
      let raised: CWalkLink | undefined,
        h = 0;
      for (const l of at) {
        if (carrier(l)) continue;
        const z = heightAtNode(l, v);
        if (Math.abs(z) > Math.abs(h)) [raised, h] = [l, z];
      }
      // A node on a raised road or junction at grade (a footway mapped onto the carriageway, as
      // OSM joins a crossing's approach to the road) meets its surface too.
      const { x, y } = node.pos;
      const on =
        (raised && Math.abs(h) > raisedM) || !liftedIndex.search(x, y, x, y).length
          ? undefined
          : covering(node.pos);
      if (raised && Math.abs(h) > raisedM) a = { h, by: raised.id };
      else if (on && on.h > raisedM) a = on;
      else if (at.length < 2) a = { h: 0, pin: 'end' };
      else if (at.some((l) => l.kind === 'steps')) a = { h: 0, pin: 'stairs' };
      else if (node.sourceIds.some((id) => source.walk?.nodes[id]?.entrance))
        a = { h: 0, pin: 'entrance' };
      else if (!at.every(carrier))
        a = {
          h: 0,
          pin: at.some(
            (l) =>
              !carrier(l) &&
              (l.kind === 'sidewalk' || l.kind === 'corner' || l.kind === 'crossing'),
          )
            ? 'road'
            : 'junction',
        };
    } else if (links[ownerOf[v]!]!.kind !== 'corner')
      a = covering(pos[v]!, links[ownerOf[v]!]!.widthM / 2) ?? null;
    anchors.set(v, a);
    return a ?? undefined;
  };

  // The seeds: walk nodes where a carrier meets a raised link, and carriers' samples on a raised
  // road or junction at grade.
  const seeds = new Set<number>();
  for (const l of links) {
    if (!carrier(l)) continue;
    for (const v of [l.from, l.to]) if ((anchor(v)?.h ?? 0) > raisedM) seeds.add(v);
    if (l.kind === 'corner') continue;
    const [x0, y0, x1, y1] = box(l.line);
    if (!lifted.length || !liftedIndex.search(x0, y0, x1, y1).length) continue;
    const { count } = sample(l);
    for (let i = 1; i < count; i++) {
      const v = vertex(l, i);
      if ((anchor(v)?.h ?? 0) > raisedM) seeds.add(v);
    }
  }
  if (!seeds.size) return { joins: [], carried: [] };

  // Down from each seed at 6% (`up`), to the ground or a pin; then up from each pin met at the
  // steepest permitted grade (`cap`), which binds where a pin is too near for 6%. A raised surface
  // keeps its height: a pin's reach stops at it.
  const heap = new MinHeap();
  const up = new Map<number, number>(),
    pins = new Set<number>();
  for (const v of seeds) {
    up.set(v, anchor(v)!.h);
    heap.push(v, -anchor(v)!.h);
  }
  for (let v = heap.pop(); v !== undefined; v = heap.pop()) {
    const u = -heap.cost;
    if (u !== up.get(v)) continue;
    neighbors(v, (w, length) => {
      const a = anchor(w);
      if (a) {
        if (a.h <= raisedM) pins.add(w);
        return;
      }
      const h = u - footwayRampGrade * length;
      if (h > 0 && h > (up.get(w) ?? 0)) {
        up.set(w, h);
        heap.push(w, -h);
      }
    });
  }
  const cap = new Map<number, number>(),
    capBy = new Map<number, JoinPin>();
  for (const v of pins) {
    const a = anchor(v)!;
    cap.set(v, a.h);
    capBy.set(v, a.pin ?? 'road');
    heap.push(v, a.h);
  }
  for (let v = heap.pop(); v !== undefined; v = heap.pop()) {
    const c = heap.cost;
    if (c !== cap.get(v)) continue;
    neighbors(v, (w, length) => {
      if (!up.has(w)) return;
      const h = c + steepestWalkGrade * length;
      if (h >= (cap.get(w) ?? Infinity)) return;
      cap.set(w, h);
      capBy.set(w, capBy.get(v)!);
      // A raised surface is met short there (a step at its edge), but the pin reaches no further.
      if (!anchor(w)) heap.push(w, h);
    });
  }
  // A walk node on a raised surface keeps its height; each carrier ends there as high as its own
  // cap lets it (below).
  const H = new Map<number, number>();
  for (const [v, u] of up)
    H.set(v, v < N && anchor(v) ? u : Math.max(0, Math.min(u, cap.get(v) ?? Infinity)));

  // Each carrier's profile, rounded inside the ramps: the mean over `roundM` either side, never
  // below the ramp nor above the cap; anchors and the link's ends keep their heights.
  const touched = new Set<number>();
  for (const v of up.keys())
    if (v >= N) touched.add(ownerOf[v]!);
    else for (const j of walkNodes[v]!.links) if (carrier(links[j]!)) touched.add(j);
  const carried: number[] = [];
  const ends = new Map<string, number>(),
    short = new Map<string, JoinPin | undefined>();
  for (const j of [...touched].sort((a, b) => a - b)) {
    const l = links[j]!;
    const { count, step } = sample(l);
    const values = Array.from({ length: count + 1 }, (_, k) => H.get(vertex(l, k)) ?? 0);
    for (const [k, inner] of [
      [0, 1],
      [count, count - 1],
    ] as const) {
      const v = vertex(l, k);
      if (!seeds.has(v) || v >= N) continue;
      values[k] = Math.min(values[k]!, values[inner]! + steepestWalkGrade * step);
      if (values[k]! < anchor(v)!.h - 0.02) short.set(`${j} ${v}`, capBy.get(vertex(l, inner)));
      ends.set(`${j} ${v}`, values[k]!);
    }
    const reach = Math.max(1, Math.round(roundM / step));
    const profile = values.map((h, k) => {
      const v = vertex(l, k);
      if (k === 0 || k === count || anchor(v)) return h;
      const r = Math.min(reach, k, count - k);
      let sum = 0;
      for (let i = k - r; i <= k + r; i++) sum += values[i]!;
      return Math.min(cap.get(v) ?? Infinity, Math.max(sum / (2 * r + 1), h));
    });
    if (!profile.some((h) => h > raisedM)) continue;
    walks[j] = Float64Array.from(profile);
    carried.push(j);
  }

  // One report per carrier and raised surface, where it falls shortest, with the pin that held it.
  const report = new Map<string, RampJoin>();
  for (const v of seeds) {
    const a = anchor(v)!;
    const owners = v < N ? walkNodes[v]!.links.filter((j) => carrier(links[j]!)) : [ownerOf[v]!];
    for (const link of owners) {
      const reachedM = v < N ? (ends.get(`${link} ${v}`) ?? H.get(v)!) : H.get(v)!;
      const key = `${link} ${a.by}`;
      const seen = report.get(key);
      if (seen && seen.heightM - seen.reachedM >= a.h - reachedM) continue;
      report.set(key, {
        link,
        surface: a.by!,
        ...(v < N && { node: v }),
        heightM: a.h,
        reachedM,
        ...(reachedM < a.h - 0.02 && {
          cappedBy: (v < N ? short.get(`${link} ${v}`) : capBy.get(v)) ?? 'surface',
        }),
      });
    }
  }
  return { joins: [...report.values()], carried };
}
