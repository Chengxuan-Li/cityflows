import Flatbush from 'flatbush';
import {
  cumulativeLengths,
  distance,
  nearestOnPolyline,
  pointAtDistance,
  pointInPolygon,
  polylineNearest,
  preparePolygon,
  type NearestOnPolyline,
} from '../geo/polyline';
import { createRandom } from '../geo/random';
import { childSeed, featureSeed, hashText } from '../geo/seed';
import { crossingEnabled, crossingPlacement } from '../network/crossings';
import type { ContextFeature } from '../schema';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import type { CityGeometry } from './types';
import { cityGrades } from './grades';
import { inFocus, nodesNear, roadsNear, type Box, type Focus } from './focus';
import { bedWidthM } from './rail-geometry';
import { groundFeature, waterwayWidthM } from './style';
import { isStructure, structureSize } from './structures';
import { allotmentLayouts } from './allotments';
import { towerBaseM } from './layers/turbines';
import { monorailDeckM } from './monorail';
import { cliffBackM, cliffBand, cliffWidthM, isCliff } from './landforms';
import {
  coverAxis,
  landCoverOf,
  valueNoise,
  type Cover,
  type Plant,
  type TreeSource,
} from './land-cover';

export type { TreeSource };
export interface Tree {
  pos: Vec2;
  heightM: number;
  crownM: number;
  leafType: 'broadleaved' | 'needleleaved';
  source: TreeSource;
}
type Area = Extract<ContextFeature, { kind: 'area' }>;
type Obstacle =
  | { rings: Vec2[][]; parkingBand?: boolean }
  | { pos: Vec2; radius: number }
  | { line: Vec2[]; width: number };
/** TASK-523: point-in-rings and distance-to-ring tests for many points, with a ring of 16 points
 * or more prepared on its first test (`preparePolygon`, `polylineNearest`: the same answers to
 * the bit), and kept for one placement only. */
function ringTests() {
  const polygons = new Map<readonly Vec2[], (p: Vec2) => boolean>();
  const nearest = new Map<readonly Vec2[], (p: Vec2) => NearestOnPolyline>();
  const within = (p: Vec2, ring: readonly Vec2[]) => {
    if (ring.length < 16) return pointInPolygon(p, ring);
    let test = polygons.get(ring);
    if (!test) polygons.set(ring, (test = preparePolygon(ring)));
    return test(p);
  };
  return {
    inside: (p: Vec2, rings: readonly (readonly Vec2[])[]) =>
      within(p, rings[0]!) && !rings.slice(1).some((r) => within(p, r)),
    away: (line: readonly Vec2[], p: Vec2) => {
      if (line.length < 16) return nearestOnPolyline(line, p).away;
      let near = nearest.get(line);
      if (!near) nearest.set(line, (near = polylineNearest(line)));
      return near(p).away;
    },
  };
}
const closed = (ring: Vec2[]) => [...ring, ring[0]!];
/** `nearestOnPolyline(points, p).away < reach`, to the bit, measuring only the segments whose box
 * `p` lies within `reach` of (with a millimetre against rounding): a road surface's or a water
 * body's whole outline is not walked for each plant near its box. */
function near(points: readonly Vec2[], p: Vec2, reach: number) {
  const r = reach + 1e-3;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!,
      b = points[i]!;
    if (
      p.x < Math.min(a.x, b.x) - r ||
      p.x > Math.max(a.x, b.x) + r ||
      p.y < Math.min(a.y, b.y) - r ||
      p.y > Math.max(a.y, b.y) + r
    )
      continue;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length === 0) continue;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length ** 2));
    if (distance(p, { x: a.x + t * dx, y: a.y + t * dy }) < reach) return true;
  }
  return false;
}
const ringArea = (ring: Vec2[]) =>
  Math.abs(
    ring.reduce((sum, p, i) => {
      const q = ring[(i + 1) % ring.length]!;
      return sum + p.x * q.y - p.y * q.x;
    }, 0) / 2,
  );

/** Clear ground round an entrance (a connector to a garage, a drive or a lot), metres beyond the
 * width of the road's carriageway: the importer's own entrances, which a generator cannot see,
 * keep their trees too (src/citygen/morphology/greenery-ground.ts mirrors it, TASK-564). */
export const ENTRANCE_CLEAR_M = 4;

/** Where nothing grows: road and junction surfaces, crossings, stops, parking, buildings, water,
 * paths, piers, pitches, playgrounds and mapped lines; with `tracks`, also the beds of rail and
 * tram track at or above ground (the 3D view's vegetation). `clear(p, radius, mapped)` is false
 * where a plant of `radius` at `p` would reach one; a mapped plant may stand in a parking band.
 * Every junction also keeps `junctionM` round its node clear (TASK-524's snow piles keep only its
 * surface). */
export function vegetationClearance(...args: Parameters<typeof vegetationClearanceSteps>) {
  const steps = vegetationClearanceSteps(...args);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** `vegetationClearance` a piece at a time (render3d/steps.ts): a quarter of a second of the 3D
 * build in one task on a large place (TASK-523). */
export function* vegetationClearanceSteps(
  city: CompiledCity,
  source: CityGeometry,
  tracks = false,
  junctionM = 15,
  /** TASK-523 (close-up first): asked area this box alone (by plants of a crown of a few
   * metres): the city's roads, junctions, crossings, stops and parking near it are its obstacles,
   * not all of them. */
  area?: Box,
): Generator<undefined, (p: Vec2, radius: number, mapped: boolean) => boolean, unknown> {
  const features = source.context?.features ?? [];
  const obstacles: Obstacle[] = [];
  let done = 0;
  /** Whether the box of `points` meets `area`, 30 m round it. */
  const meets = (points: readonly Vec2[]) => {
    if (!area) return true;
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of points) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    return (
      minX <= area.maxX + 30 &&
      maxX >= area.minX - 30 &&
      minY <= area.maxY + 30 &&
      maxY >= area.minY - 30
    );
  };
  const grown = (margin: number) =>
    area && {
      minX: area.minX - margin,
      minY: area.minY - margin,
      maxX: area.maxX + margin,
      maxY: area.maxY + margin,
      centre: { x: 0, y: 0 },
    };
  const roads = area ? roadsNear(city, grown(30)) : city.roads;
  const nodes = area ? nodesNear(city, grown(100)) : city.nodes;
  const roadsHere = area && new Set(roads.map((r) => r.idx));
  for (const strip of city.strips ?? [])
    if (meets(strip.polygon)) obstacles.push({ rings: [closed(strip.polygon)], parkingBand: true });
  for (const lot of Object.values(source.parking ?? {}))
    if (lot.kind === 'lot' && lot.shape?.kind === 'polygon' && meets(lot.shape.ring))
      obstacles.push({ rings: [closed(lot.shape.ring)] });
  for (const road of roads) {
    if (++done % 2048 === 0) yield;
    if (road.surface.length) obstacles.push({ rings: [closed(road.surface)] });
  }
  for (const node of nodes) {
    if (++done % 2048 === 0) yield;
    if (junctionM > 0) obstacles.push({ pos: node.pos, radius: junctionM });
    if (node.outline.length) obstacles.push({ rings: [closed(node.outline)] });
  }
  for (const road of roads) {
    if (++done % 512 === 0) yield;
    for (const end of [false, true]) {
      if (crossingEnabled(city, road, end, source))
        for (const stripe of crossingPlacement(city, road, end, source).stripes)
          obstacles.push({ rings: [closed(stripe)] });
    }
  }
  for (const connector of city.connectors) {
    if (++done % 2048 === 0) yield;
    if (connector.parking !== undefined && city.parking[connector.parking]!.kind === 'roadside')
      continue;
    const lane = city.lanes[connector.lane]!;
    if (roadsHere && !roadsHere.has(lane.road)) continue;
    const road = city.roads[lane.road]!;
    const width = road.lanes.reduce((sum, i) => sum + city.lanes[i]!.widthM, 0);
    obstacles.push({
      pos: pointAtDistance(lane.polyline, lane.cumulative, connector.positionM),
      radius: width + ENTRANCE_CLEAR_M,
    });
  }
  for (const feature of features) {
    if (++done % 2048 === 0) yield;
    if (
      feature.kind === 'area' &&
      (['building', 'water', 'parking'].includes(feature.class) ||
        feature.sub === 'path' ||
        feature.sub === 'pier' ||
        landCoverOf(feature)?.type.open)
    )
      obstacles.push({ rings: feature.rings });
    // No tree in a chimney, mast or tank (structures.ts), nor in the two metres round its foot.
    if (isStructure(feature)) {
      const structure = structureSize(feature);
      if (structure) obstacles.push({ pos: feature.pos, radius: structure.diameterM / 2 + 2 });
    }
    // A cliff's band of rock (landforms.ts) and its rock behind the edge, where its 3D face and
    // lid stand; an untagged one as wide as its band can be, as its height comes from the terrain.
    if (isCliff(feature))
      obstacles.push({
        rings: [cliffBand(feature, feature.heightM ? cliffWidthM(feature.heightM) : 8, cliffBackM)],
      });
    if (feature.kind === 'line' && groundFeature(feature))
      obstacles.push({
        line: feature.line,
        width: feature.class === 'waterway' ? waterwayWidthM(feature) : (feature.widthM ?? 2.5),
      });
    // A wind turbine's tower and its crane pad, kept clear in a forest.
    if (feature.kind === 'point' && feature.class === 'wind_turbine')
      obstacles.push({
        pos: feature.pos,
        radius: towerBaseM(feature.heightM ?? 135, feature.crownM ?? 115) / 2 + 15,
      });
    // A guideway (render3d/monorail.ts): no tree through its deck or beside it.
    if (feature.kind === 'line' && feature.class === 'monorail')
      obstacles.push({ line: feature.line, width: (feature.widthM ?? monorailDeckM) + 2 });
  }
  // No tree, shrub or tuft on a track bed, with half a metre each side, or, beside heavy rail,
  // within the trains' clearance (a metre and a half past the ballast's shoulder); none on a
  // platform either.
  if (tracks) {
    for (const track of city.rail?.tracks ?? [])
      if (track.layer >= 0)
        obstacles.push({
          line: track.line,
          width: bedWidthM(track) + (track.kind === 'tram' ? 1 : 3),
        });
    for (const platform of Object.values(city.rail?.platforms ?? {}))
      if (platform.layer >= 0 && platform.shape.kind === 'polygon')
        obstacles.push({ rings: [closed(platform.shape.ring)] });
      else if (platform.layer >= 0 && platform.shape.kind === 'line')
        obstacles.push({ line: platform.shape.line, width: 4 });
  }
  yield;
  const index = new Flatbush(Math.max(1, obstacles.length));
  // Each obstacle's outer box without padding: off an area's box (by more than `pointInPolygon`'s
  // 1 µm) a plant is not inside it (TASK-532).
  const boxes = new Float64Array(obstacles.length * 4);
  for (const [k, obstacle] of obstacles.entries()) {
    if (++done % 4096 === 0) yield;
    const points =
      'rings' in obstacle
        ? obstacle.rings[0]!
        : 'line' in obstacle
          ? obstacle.line
          : [obstacle.pos];
    const padding =
      'radius' in obstacle ? obstacle.radius : 'width' in obstacle ? obstacle.width / 2 : 0;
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
    index.add(x0 - padding, y0 - padding, x1 + padding, y1 + padding);
    boxes.set([x0 - 1e-3, y0 - 1e-3, x1 + 1e-3, y1 + 1e-3], k * 4);
  }
  if (!obstacles.length) index.add(0, 0, 0, 0);
  index.finish();
  yield;
  const { inside, away } = ringTests();
  // TASK-532: an area's rings are tested only once a plant comes into its box; TASK-523: a ring of
  // 16 points or more prepared on its first test (`ringTests`). The same answers either way.
  const inArea = (p: Vec2, i: number, rings: Vec2[][]) =>
    !(
      p.x < boxes[i * 4]! ||
      p.y < boxes[i * 4 + 1]! ||
      p.x > boxes[i * 4 + 2]! ||
      p.y > boxes[i * 4 + 3]!
    ) && inside(p, rings);
  // TASK-532: a short line's segments measured only near `p`; TASK-523: a long one by its index.
  const within = (line: readonly Vec2[], p: Vec2, reach: number) =>
    line.length < 16 ? near(line, p, reach) : away(line, p) < reach;
  const clear = (p: Vec2, radius: number, mapped: boolean) => {
    for (const i of index.search(p.x - radius, p.y - radius, p.x + radius, p.y + radius)) {
      const obstacle = obstacles[i];
      if (!obstacle) continue;
      if ('rings' in obstacle && obstacle.parkingBand) {
        if (!mapped && inArea(p, i, obstacle.rings)) return false;
        continue;
      }
      if ('pos' in obstacle) {
        if (distance(p, obstacle.pos) < obstacle.radius + radius) return false;
      } else if ('line' in obstacle) {
        if (within(obstacle.line, p, obstacle.width / 2 + radius)) return false;
      } else if (
        inArea(p, i, obstacle.rings) ||
        (radius > 0 && obstacle.rings.some((r) => within(r, p, radius)))
      )
        return false;
    }
    return true;
  };
  return clear;
}

/** The most trees generated for a city (all but the mapped ones), for the draw and memory cost;
 * the 3D view's wooded banks (render3d/slopes.ts) take what the placement leaves of it. */
export const treeCap = 60000;

/** Pure display geometry. Exclusions test the whole canopy, including imported trees. */
export function placeTrees(...args: Parameters<typeof placeTreesSteps>) {
  const steps = placeTreesSteps(...args);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** `placeTrees` a piece at a time (render3d/steps.ts): the 3D view's focus beyond the 2D view's
 * detail area places its own while the last focus draws (TASK-523), and a city's build is spread
 * over frames while it opens (TASK-529: every 200 points, every row, every 20 roads and every area).
 * The same trees in the same order. */
export function* placeTreesSteps(
  city: CompiledCity,
  source: CityGeometry,
  focus?: Focus,
  near?: NearPlacement,
): Generator<undefined, { trees: Tree[]; counts: Record<TreeSource, number>; capped: boolean }> {
  const trees: Tree[] = [];
  const counts: Record<TreeSource, number> = {
    osm: 0,
    row: 0,
    wood: 0,
    scrub: 0,
    park: 0,
    street: 0,
    orchard: 0,
    shrub: 0,
    hedge: 0,
  };
  let generated = 0,
    capped = false;
  const features = source.context?.features ?? [];
  // TASK-523 (close-up first): a feature's plants draw as the whole focus's placement draws them.
  // TASK-706: its seed is its own (below); `key` only breaks ties between equal seeds as the whole
  // focus's list order does, so a tile's placement visits its features in the whole's order.
  const key = near ? (i: number) => near.index[i]! : (i: number) => i;
  const within = near?.within;
  const placedHere = (p: Vec2) =>
    !within ||
    (p.x >= within.minX && p.x <= within.maxX && p.y >= within.minY && p.y <= within.maxY);
  // TASK-593: every random sequence is its map object's (`ref`), and the features are visited in
  // the order of their seeds: a feature added to or taken from the list changes the trees near it
  // and no others, and the list's order changes none.
  const seeds = new Map<ContextFeature, number>();
  const seedOf = (feature: ContextFeature) => {
    let seed = seeds.get(feature);
    if (seed === undefined) seeds.set(feature, (seed = featureSeed(feature)));
    return seed;
  };
  const random = (feature: ContextFeature, key: string) =>
    createRandom(childSeed(seedOf(feature), key));
  const ordered = features
    .map((feature, i) => ({ feature, i }))
    .sort((a, b) => seedOf(a.feature) - seedOf(b.feature) || key(a.i) - key(b.i));
  const clear = yield* vegetationClearanceSteps(city, source, false, 15, within);
  // A small dynamic grid bounds Poisson-disc neighbour work, including the 60000-tree case.
  const cells = new Map<string, Tree[]>();
  const neighbours = (p: Vec2, radius: number, reject: (t: Tree) => boolean) => {
    for (let y = Math.floor((p.y - radius) / 8); y <= Math.floor((p.y + radius) / 8); y++)
      for (let x = Math.floor((p.x - radius) / 8); x <= Math.floor((p.x + radius) / 8); x++)
        if (cells.get(`${x},${y}`)?.some(reject)) return true;
    return false;
  };
  /** `spacing`: the least distance to any other tree; `floor`, to any, without it (2 m). */
  const add = (tree: Tree, spacing = 0, floor = 2) => {
    if (!placedHere(tree.pos)) return false;
    if (!clear(tree.pos, tree.crownM / 2, tree.source === 'osm' || tree.source === 'row'))
      return false;
    if (
      neighbours(
        tree.pos,
        Math.max(spacing, 8),
        (other) =>
          distance(tree.pos, other.pos) <
          Math.max(
            spacing,
            tree.source === 'street' && (other.source === 'osm' || other.source === 'row')
              ? 8
              : floor,
          ),
      )
    )
      return false;
    if (tree.source !== 'osm' && generated >= treeCap) {
      capped = true;
      return false;
    }
    trees.push(tree);
    counts[tree.source]++;
    if (tree.source !== 'osm') generated++;
    const key = `${Math.floor(tree.pos.x / 8)},${Math.floor(tree.pos.y / 8)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key)!.push(tree);
    return true;
  };
  const make = (
    pos: Vec2,
    source: TreeSource,
    rng: ReturnType<typeof createRandom>,
    tagged?: Extract<ContextFeature, { kind: 'point' }>,
  ): Tree => ({
    pos,
    source,
    heightM:
      tagged?.heightM ?? rng.uniform(source === 'scrub' ? 3 : 8, source === 'scrub' ? 6 : 14),
    crownM:
      tagged?.crownM ??
      rng.uniform(
        source === 'street' || source === 'scrub' ? 3 : 4,
        source === 'street' ? 4.5 : source === 'scrub' ? 4 : 6,
      ),
    leafType:
      tagged?.sub === 'needleleaved' || (!tagged?.sub && rng.next() < 0.15)
        ? 'needleleaved'
        : 'broadleaved',
  });
  for (const [i, { feature }] of ordered.entries()) {
    if (i % 200 === 199) yield;
    if (feature.kind === 'point') add(make(feature.pos, 'osm', random(feature, 'tree'), feature));
  }
  // Hedges (Knicks): shrubs close along the line, an oak standing over them now and then. Their
  // shrubs share `hedgeBudget`, spaced wider where there are more metres of hedge.
  const hedgeStep = near?.hedgeStep ?? hedgeStepOf(features);
  yield;
  for (const { feature } of ordered) {
    if (feature.kind !== 'line' || feature.class !== 'tree_row') continue;
    yield;
    // The parts a boundary cuts one way into share its ref: each takes its first point as well.
    const lengths = cumulativeLengths(feature.line),
      rng = random(feature, `row:${feature.line[0]!.x},${feature.line[0]!.y}`);
    const hedge = feature.sub === 'hedge';
    let oak = hedge ? rng.uniform(5, 30) : Infinity;
    for (let s = 0; s <= lengths.at(-1)!; s += hedge ? hedgeStep : (feature.spacingM ?? 8)) {
      if (generated >= treeCap) {
        capped = true;
        break;
      }
      const pos = pointAtDistance(feature.line, lengths, s);
      if (!hedge) add(make(pos, 'row', rng));
      else if (s >= oak) {
        add(plantAt(pos, overstander, rng), 0, 1.5);
        oak = s + rng.uniform(25, 50);
      } else add(plantAt(pos, hedgeShrub, rng), 0, Math.min(1.5, hedgeStep * 0.75));
    }
  }
  const corridors = new Map<string, typeof city.roads>();
  for (const road of city.roads)
    if (road.corridorId) {
      if (!corridors.has(road.corridorId)) corridors.set(road.corridorId, []);
      corridors.get(road.corridorId)!.push(road);
    }
  // Street trees stand on the ground: none along bridges, tunnels or the ramps onto them, where
  // a ground-level tree would grow through a deck (seen in 3D at the TASK-105 merge).
  const { nodeGrades, roadGrades } = cityGrades(city);
  let roads = 0;
  // TASK-565: a city whose street trees are all mapped (a generated town) gets none of ours.
  const streets =
    source.context?.streetTrees === 'mapped'
      ? []
      : within
        ? roadsNear(city, { ...within, centre: { x: 0, y: 0 } })
        : city.roads;
  // TASK-593: a street's trees by its way and first node in the map, not by its id in the city
  // (a counter: one road more renumbers the rest).
  const streetKey = (id: string) => {
    const road = source.roads?.[id];
    const way = road?.provenance.osmIds?.[0],
      node = road && source.nodes[road.from]?.provenance.osmIds?.[0];
    return way === undefined ? id : `way/${way}:${node ?? ''}`;
  };
  const streetSeeds = new Map(streets.map((road) => [road, hashText(streetKey(road.id))]));
  for (const road of [...streets].sort(
    (a, b) => streetSeeds.get(a)! - streetSeeds.get(b)! || a.id.localeCompare(b.id),
  )) {
    if (++roads % 20 === 0) yield;
    if (!['residential', 'tertiary', 'secondary', 'primary'].includes(road.roadClass)) continue;
    if (!inFocus(focus, road.surface)) continue;
    if (roadGrades[road.idx] || nodeGrades[road.from] || nodeGrades[road.to]) continue;
    const half = road.surface.length / 2;
    const edges = [road.surface.slice(0, half), road.surface.slice(half).reverse()];
    for (const [side, edge] of edges.entries()) {
      if (edge.length < 2) continue;
      const lengths = cumulativeLengths(edge),
        rng = createRandom(childSeed(streetSeeds.get(road)!, side));
      for (let station = 15; station < lengths.at(-1)! - 15; station += 12) {
        if (generated >= treeCap) {
          capped = true;
          break;
        }
        const p = pointAtDistance(edge, lengths, station + rng.uniform(-2, 2));
        const direction = nearestOnPolyline(edge, p).direction;
        const sign = side === 0 ? -1 : 1;
        const offset = { x: -direction.y * sign, y: direction.x * sign };
        // A divided corridor's inward side is a median, even where the gap is wide.
        const centre = nearestOnPolyline(city.lanes[road.lanes[0]!]!.polyline, p).point;
        const median =
          road.corridorId &&
          corridors.get(road.corridorId)!.some((other) => {
            if (other === road) return false;
            const q = nearestOnPolyline(city.lanes[other.lanes[0]!]!.polyline, centre).point;
            return (q.x - centre.x) * offset.x + (q.y - centre.y) * offset.y > 0.1;
          });
        if (median) continue;
        add(make({ x: p.x + offset.x * 2.5, y: p.y + offset.y * 2.5 }, 'street', rng), 8);
      }
    }
  }
  // Planted from the city's middle out: where the generated trees reach the cap, the woods at
  // its edge go short rather than the ones in town (whole Ithaca's hillside forests filled it
  // before its gorges).
  const planted = features.flatMap((feature, i) => {
    if (feature.kind !== 'area') return [];
    const type = landCoverOf(feature)?.type;
    if (!type || (!type.cover && !type.edge && feature.sub !== 'allotments')) return [];
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const p of feature.rings[0]!) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    const away = Math.hypot(Math.max(x0, 0, -x1), Math.max(y0, 0, -y1));
    return [{ i, feature, type, away }];
  });
  planted.sort(
    (a, b) => a.away - b.away || seedOf(a.feature) - seedOf(b.feature) || key(a.i) - key(b.i),
  );
  for (const { i, feature, type } of planted) {
    yield;
    const rng = random(feature, 'area');
    // An allotment site's fruit trees and berry bushes stand in its plots (allotments.ts).
    const plots = feature.sub === 'allotments' ? allotmentLayouts(source).get(feature) : undefined;
    for (const plot of plots?.plots ?? []) {
      if (generated >= treeCap) {
        capped = true;
        break;
      }
      for (const pos of plot.trees) add(plantAt(pos, plotTree, rng), 0, 1.5);
      for (const pos of plot.bushes) add(plantAt(pos, berryBush, rng), 0, 0.8);
      for (const pos of plot.shrubs) add(plantAt(pos, gardenShrub, rng), 0, 1);
    }
    // And in the hedge inside its fence, shrubs and now and then a tree.
    if (plots && generated < treeCap) {
      for (const pos of plots.trees) add(plantAt(pos, edgeTree, rng), 0, 2);
      for (const pos of plots.shrubs) add(plantAt(pos, edgeShrub, rng), 0, 1);
    }
    const rings = ringTests();
    // A plant stands inside the area, its crown too.
    const fits = (tree: Tree) =>
      rings.inside(tree.pos, feature.rings) &&
      !feature.rings.some((r) => rings.away(r, tree.pos) < tree.crownM / 2);
    if (type.cover) {
      const before = generated;
      // Near: a candidate beyond `within` is not placed either way, so it is not tested.
      const coverFits = within ? (tree: Tree) => placedHere(tree.pos) && fits(tree) : fits;
      yield* placeCover(feature.rings, type.cover, rng, coverFits, (tree, spacing, floor) => {
        if (generated >= treeCap) {
          capped = true;
          return 'stop';
        }
        if (type.cover!.kind === 'rows' && generated - before >= rowsBudget) return 'stop';
        const added = add(tree, spacing, floor);
        if (added) near?.covers?.set(tree, i);
        return added;
      });
    }
    // A forest's margin: shrubs along its outer edge, just inside it.
    if (type.edge) {
      const ring = feature.rings[0]!;
      const lengths = cumulativeLengths(ring);
      for (
        let s = rng.uniform(0, type.edge.spacingM);
        s < lengths.at(-1)!;
        s += type.edge.spacingM
      ) {
        if (generated >= treeCap) {
          capped = true;
          break;
        }
        const p = pointAtDistance(ring, lengths, s);
        const direction = nearestOnPolyline(ring, p).direction;
        for (const side of [-1, 1]) {
          const inward = rng.uniform(1.2, 2.5) * side;
          const tree = plantAt(
            { x: p.x - direction.y * inward, y: p.y + direction.x * inward },
            type.edge.plant,
            rng,
          );
          if (fits(tree)) {
            add(tree, 0, 1.5);
            break;
          }
        }
      }
    }
  }
  return { trees, counts, capped };
}

/** TASK-523 (close-up first): a placement round `within` alone, as a whole focus places its
 * plants there (render/street.ts `placeDetailsNearSteps`): `index[i]` is the index the feature
 * at `i` has in the whole focus's list, `hedgeStep` the spacing all of its hedges share. */
export interface NearPlacement {
  index: readonly number[];
  hedgeStep: number;
  within: Box;
  /** When given, each tree an area's cover placed (`placeCover`), by the area's index in this
   * placement's list (the tiled region's lighter trees: src/tiled/layers/vegetation/forest.ts). */
  covers?: Map<Tree, number>;
}

/** How far apart the shrubs of `features`'s hedges stand: they share `hedgeBudget`. */
export function hedgeStepOf(features: readonly ContextFeature[]) {
  const hedgeM = features.reduce(
    (sum, f) =>
      f.kind === 'line' && f.class === 'tree_row' && f.sub === 'hedge'
        ? sum + cumulativeLengths(f.line).at(-1)!
        : sum,
    0,
  );
  return Math.max(2, hedgeM / hedgeBudget);
}

/** At most this many shrubs along a place's hedges, and plants in rows on one area (a vineyard's
 * hectare has some 4,000 vines). */
const hedgeBudget = 20000,
  rowsBudget = 6000;
const hedgeShrub: Plant = { needle: 0, heightM: [2.5, 4], crownM: [2.2, 3.2], source: 'hedge' };
const overstander: Plant = { needle: 0, heightM: [12, 18], crownM: [7, 10], source: 'row' };
/** An allotment plot's fruit tree, mostly kept low on a dwarfing stock, and its berry bush. */
const plotTree: Plant = { needle: 0, heightM: [2.6, 5], crownM: [2, 3.6], source: 'orchard' };
const berryBush: Plant = { needle: 0, heightM: [0.8, 1.5], crownM: [0.8, 1.3], source: 'shrub' };
/** A plot's flowering shrub: lilac, hydrangea, buddleia. */
const gardenShrub: Plant = { needle: 0, heightM: [1.4, 2.6], crownM: [1.3, 2.2], source: 'shrub' };
/** A tree and a shrub in the hedge inside an allotment site's fence. */
const edgeTree: Plant = { needle: 0, heightM: [6, 11], crownM: [4, 7], source: 'row' };
const edgeShrub: Plant = { needle: 0, heightM: [2, 3.5], crownM: [1.8, 3], source: 'hedge' };

/** A plant at `pos`, its size and leaf by `rng`. */
export function plantAt(pos: Vec2, plant: Plant, rng: ReturnType<typeof createRandom>): Tree {
  return {
    pos,
    source: plant.source,
    heightM: rng.uniform(plant.heightM[0], plant.heightM[1]),
    crownM: rng.uniform(plant.crownM[0], plant.crownM[1]),
    leafType: rng.next() < plant.needle ? 'needleleaved' : 'broadleaved',
  };
}

/** Plants of `cover` over `rings` (land-cover.ts `Cover`): candidates are drawn by `rng`, kept where
 * `fits`, and handed to `add` with their spacing until it says `stop`. Yields every `coverStep`
 * tries (TASK-529): the same plants in the same order. */
export function* placeCover(
  rings: Vec2[][],
  cover: Cover,
  rng: ReturnType<typeof createRandom>,
  fits: (tree: Tree) => boolean,
  add: (tree: Tree, spacing: number, floor: number) => boolean | 'stop',
): Generator<undefined, void> {
  const outer = rings[0]!;
  const area = ringArea(outer) - rings.slice(1).reduce((sum, r) => sum + ringArea(r), 0);
  if (cover.kind === 'rows') {
    // A lattice along the long axis, from the area's corner: rows `rowM` apart, plants `alongM`.
    const angle = coverAxis(outer);
    const u = { x: Math.cos(angle), y: Math.sin(angle) },
      v = { x: -u.y, y: u.x };
    let u0 = Infinity,
      u1 = -Infinity,
      v0 = Infinity,
      v1 = -Infinity;
    for (const p of outer) {
      const a = p.x * u.x + p.y * u.y,
        b = p.x * v.x + p.y * v.y;
      u0 = Math.min(u0, a);
      u1 = Math.max(u1, a);
      v0 = Math.min(v0, b);
      v1 = Math.max(v1, b);
    }
    const spacing = Math.min(cover.rowM, cover.alongM) * 0.6;
    let cells = 0;
    for (let b = v0 + cover.rowM / 2; b < v1; b += cover.rowM)
      for (let a = u0 + cover.alongM / 2; a < u1; a += cover.alongM) {
        if (++cells % coverStep === 0) yield;
        // Gaps: a plant missing now and then, a few in a run where the noise is low.
        const missing = rng.next() < cover.gaps;
        const ja = rng.uniform(-cover.jitterM, cover.jitterM),
          jb = rng.uniform(-cover.jitterM, cover.jitterM) * 0.5;
        if (missing || valueNoise(a / 23 + 11.3, b / 31 - 7.1) < cover.gaps * 0.8) continue;
        const pos = { x: u.x * (a + ja) + v.x * (b + jb), y: u.y * (a + ja) + v.y * (b + jb) };
        const tree = plantAt(pos, cover.plant, rng);
        if (!fits(tree)) continue;
        if (add(tree, spacing, Math.min(2, spacing)) === 'stop') return;
      }
    return;
  }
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
  const target = Math.round(area / cover.m2);
  const spacing = cover.kind === 'scatter' ? Math.sqrt(cover.m2) * 0.7 : cover.spacingM;
  let placed = 0;
  for (let attempt = 0; placed < target && attempt < Math.min(target, treeCap) * 40; attempt++) {
    if (attempt % coverStep === coverStep - 1) yield;
    const pos = { x: rng.uniform(x0, x1), y: rng.uniform(y0, y1) };
    // Clusters: kept where two octaves of noise are high, so thickets with clearings between.
    if (cover.kind === 'clusters') {
      const n =
        0.65 * valueNoise(pos.x / cover.scaleM, pos.y / cover.scaleM) +
        0.35 * valueNoise(pos.x / (cover.scaleM * 0.37) + 5.2, pos.y / (cover.scaleM * 0.37) - 1.7);
      const t = Math.min(1, Math.max(0, (n - 0.38) / 0.3));
      if (rng.next() >= t * t * (3 - 2 * t)) continue;
    }
    const tree = plantAt(pos, cover.plant, rng);
    if (!fits(tree)) continue;
    const added = add(tree, spacing, Math.min(2, spacing));
    if (added === 'stop') return;
    if (added) placed++;
  }
}

/** How many candidates `placeCover` tries between its yields. */
const coverStep = 2000;

export type Surface = 'grass' | 'meadow' | 'forest' | 'pavement' | 'asphalt';
export function groundSurface(feature: Area): Surface | undefined {
  if (feature.class === 'parking' || feature.sub === 'path') return 'pavement';
  const pattern = landCoverOf(feature)?.type.pattern;
  if (pattern === 'lawn') return 'grass';
  if (pattern === 'meadow') return 'meadow';
  if (pattern === 'litter' || feature.sub === 'scrub') return 'forest';
  if (feature.class === 'green' && !pattern) return 'grass';
}

/** A repeatable, faint greyscale grain; consumers tint it with their existing palette. */
export function surfaceGrain(surface: Surface): Uint8Array {
  const random = createRandom(106).derive(surface),
    pixels = new Uint8Array(64 * 64 * 4);
  for (let i = 0; i < 64 * 64; i++) {
    const grain = Math.round(random.uniform(surface === 'forest' ? 228 : 240, 255));
    pixels.set([grain, grain, grain, 255], i * 4);
  }
  return pixels;
}
