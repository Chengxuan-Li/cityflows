import Flatbush from 'flatbush';
import { SIDE_BY_SIDE_EDGE_M, sideBySideEdges } from './side-by-side';
import {
  cumulativeLengths,
  distance,
  headingAtDistance,
  nearestOnPolyline,
  parallelOffset,
  pointAtDistance,
  preparePolygon,
  type Box,
  boxOf,
} from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity, CRoad } from '../network';
import { crossingEnabled, crossingPlacement } from '../network/crossings';
import type { AccessValue, ContextFeature, MarkingThemeId } from '../schema';
import { cityMarkingTheme } from '../schema/marking-theme';
import { boundsOf } from './camera';
import { cityGrades } from './grades';
import { busLabels } from './marking-geometry';
import type { CityGeometry } from './types';
import { hedgeStepOf, placeTrees, placeTreesSteps, type Tree } from './vegetation';
import { builtUpTest } from './built-up';
import { paintedCity } from './road-paint';
import { stripsOn } from '../network/strips';
import { focusSource, focusSourceNear, inFocus, nodesNear, roadsNear, type Focus } from './focus';

export interface StreetLamp {
  road?: number;
  pos: Vec2;
  heightM: number;
  heading: number;
  source: 'osm' | 'generated';
  mount?: string;
}
export type SignRule = Exclude<AccessValue, 'yes'>;
export interface AccessSign {
  road: number;
  pos: Vec2;
  heading: number;
  rules: SignRule[];
}
export interface Curb {
  road: number;
  points: Vec2[];
  /** Half the strip's width; 0.1 m when absent. */
  halfWidthM?: number;
}
export const signLabels: Record<SignRule, string> = {
  no: 'Verbot der Einfahrt',
  destination: 'Anlieger frei',
  delivery: 'Lieferverkehr frei',
  private: 'Privatweg',
};

export const themedSignLabels: Record<MarkingThemeId, Record<SignRule, string>> = {
  de: signLabels,
  us: {
    no: 'DO NOT ENTER',
    destination: 'LOCAL TRAFFIC ONLY',
    delivery: 'DELIVERIES ONLY',
    private: 'PRIVATE ROAD',
  },
  uk: {
    no: 'No entry',
    destination: 'Except for access',
    delivery: 'Except for loading',
    private: 'Private road',
  },
};

/** Conservative Arial plate bounds, shared across themes so switching style never moves posts.
 * Two rectangles retain the empty space alongside the disc instead of reserving one big box. */
export function signFootprint(sign: AccessSign) {
  const labels = sign.rules.filter((r) => r !== 'no');
  const width = Math.max(
    2.5,
    ...Object.values(themedSignLabels).flatMap((table) =>
      labels.map((r) => table[r].length * 0.85 * 0.65 + 0.6),
    ),
  );
  const { x, y } = sign.pos;
  return [
    { left: x - 1.25, right: x + 1.25, top: y - 1.25, bottom: y + 1.25 },
    ...(labels.length
      ? [
          {
            left: x - width / 2,
            right: x + width / 2,
            top: y + 1.45,
            bottom: y + 1.9 + labels.length * 1.1,
          },
        ]
      : []),
  ];
}

function footprintsOverlap(
  a: ReturnType<typeof signFootprint>,
  b: ReturnType<typeof signFootprint>,
) {
  return a.some((a) =>
    b.some((b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top),
  );
}

export function signCollisions(signs: readonly AccessSign[]) {
  const footprints = signs.map(signFootprint);
  const pairs: { roads: [number, number]; footprint: boolean; post: boolean }[] = [];
  for (let i = 0; i < signs.length; i++)
    for (let j = i + 1; j < signs.length; j++) {
      const footprint = footprintsOverlap(footprints[i]!, footprints[j]!);
      const post = distance(signs[i]!.pos, signs[j]!.pos) < 1.5;
      if (footprint || post)
        pairs.push({ roads: [signs[i]!.road, signs[j]!.road], footprint, post });
    }
  return {
    footprints: pairs.filter((p) => p.footprint).length,
    posts: pairs.filter((p) => p.post).length,
    pairs,
  };
}

/** Same-rule entries of one street group closer than this keep one sign. */
const MERGE_RADIUS_M = 15;

function resolveSigns(city: CompiledCity, entries: AccessSign[]) {
  const before = signCollisions(entries);
  const signs: AccessSign[] = [],
    footprints: ReturnType<typeof signFootprint>[] = [],
    groups = new Map<string, Vec2[]>();
  let moved = 0,
    merged = 0;
  for (const sign of entries) {
    const road = city.roads[sign.road]!;
    const key =
      road.streetGroupId === null
        ? null
        : JSON.stringify([road.streetGroupId, road.access, [...sign.rules].sort()]);
    // Lead: only a neighbouring entry merges; the far end of a long street keeps its own sign.
    const kept = key === null ? undefined : groups.get(key);
    if (kept?.some((p) => distance(p, sign.pos) < MERGE_RADIUS_M)) {
      merged++;
      continue;
    }
    if (key !== null) groups.set(key, [...(kept ?? []), sign.pos]);
    const half = road.surface.length / 2;
    const side = city.drivingSide === 'right' ? 1 : -1;
    const edge = side === 1 ? road.surface.slice(half).reverse() : road.surface.slice(0, half);
    const lengths = cumulativeLengths(edge),
      end = Math.min(12, lengths.at(-1)!);
    let station = Math.min(4, lengths.at(-1)! / 2);
    const original = sign.pos;
    while (
      signs.some(
        (other, i) =>
          distance(other.pos, sign.pos) < 1.5 ||
          footprintsOverlap(footprints[i]!, signFootprint(sign)),
      ) &&
      station < end
    ) {
      station = Math.min(end, station + 0.5);
      const h = headingAtDistance(edge, lengths, station),
        p = pointAtDistance(edge, lengths, station);
      sign.heading = h;
      sign.pos = { x: p.x - Math.sin(h) * side * 0.9, y: p.y + Math.cos(h) * side * 0.9 };
    }
    if (sign.pos !== original) moved++;
    signs.push(sign);
    footprints.push(signFootprint(sign));
  }
  return { signs, placement: { before, after: signCollisions(signs), moved, merged } };
}

/** TASK-106 predates lamp points; keep its input restricted to the features it owns. */
const placements = new WeakMap<
  CompiledCity,
  WeakMap<
    CityGeometry,
    { key: string; trees: ReturnType<typeof placeTrees>; street: ReturnType<typeof placeStreet> }
  >
>();

/** TASK-198: a city's trees and street furniture, placed once for both views (the landing
 *  city's 3D view would otherwise place them again after the 2D view did). */
export function placeDetails(...args: Parameters<typeof placeDetailsSteps>) {
  const steps = placeDetailsSteps(...args);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** `placeDetails` a piece at a time, so a view can place over several frames (TASK-523; TASK-529's
 * open spreads a city's build over frames with it, as `placeDetailsParts`). */
export function* placeDetailsSteps(city: CompiledCity, source: CityGeometry, focus?: Focus) {
  city = paintedCity(city);
  let bySource = placements.get(city);
  if (!bySource) placements.set(city, (bySource = new WeakMap()));
  // TASK-523: one placement a city and source, for one focus (the last placed).
  const key = focus ? `${focus.minX},${focus.minY},${focus.maxX},${focus.maxY}` : '';
  let placed = bySource.get(source);
  if (!placed || placed.key !== key) {
    placed = { key, ...(yield* placeDetailsInSteps(city, source, focus)) };
    bySource.set(source, placed);
  }
  return placed;
}

/** TASK-529's name for `placeDetailsSteps` over the whole city. */
export const placeDetailsParts = (city: CompiledCity, source: CityGeometry) =>
  placeDetailsSteps(city, source);

/** `placeDetails` without its cache: the 3D view's focus beyond the 2D view's detail area
 * (TASK-523) places its own, and leaves the 2D view's placement in the cache. */
export function placeDetailsIn(...args: Parameters<typeof placeDetailsInSteps>) {
  const steps = placeDetailsInSteps(...args);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** `placeDetailsIn` a piece at a time (render3d/steps.ts). */
export function* placeDetailsInSteps(city: CompiledCity, source: CityGeometry, focus?: Focus) {
  city = paintedCity(city);
  const focused = focusSource(source, focus);
  yield;
  const trees = yield* placeTreesSteps(city, treeContext(focused), focus);
  return { trees, street: yield* placeStreetSteps(city, focused, trees.trees, focus) };
}

/** TASK-523 (close-up first): how far beyond the square kept a placement round it alone places
 * (`placeDetailsNearSteps`): a plant's neighbours and what it keeps clear of lie within it. */
const NEAR_MARGIN_M = 100;

/** The tree features' index and hedge spacing of a whole focus's placement (`treeContext` of its
 * features), kept for the next near placement in it. */
const wholeTrees = new WeakMap<
  CityGeometry,
  { key: string; rank: Int32Array; others: boolean; hedgeStep: number }
>();

/** TASK-523 (close-up first): the trees and street furniture `placeDetailsInSteps(city, source,
 * focus)` places in the square `near`, placed round it alone, so the view near the camera has
 * them long before the whole focus is placed. Each feature's plants draw as there (by its index in
 * the whole focus's list; the hedges spaced by all of the focus's), only those within
 * `NEAR_MARGIN_M` of `near` are placed, and they keep clear of what stands there. They are the
 * same in `near` but for a plant whose neighbour beyond the margin kept it out, the plants of an
 * area beyond the whole focus's count or cap, and a lamp the built-up test places by what lies
 * beyond the margin; the whole focus's placement replaces them (render3d/scene.ts). */
export function* placeDetailsNearSteps(
  city: CompiledCity,
  source: CityGeometry,
  focus: Focus,
  near: Box,
) {
  city = paintedCity(city);
  const within = {
    minX: near.minX - NEAR_MARGIN_M,
    minY: near.minY - NEAR_MARGIN_M,
    maxX: near.maxX + NEAR_MARGIN_M,
    maxY: near.maxY + NEAR_MARGIN_M,
  };
  const picked = focusSourceNear(source, focus, within);
  yield;
  const key = `${focus.minX},${focus.minY},${focus.maxX},${focus.maxY}`;
  let whole = wholeTrees.get(source);
  if (whole?.key !== key) {
    // As `treeContext` of the whole focus's: its points that are not trees left out, if any.
    const features = picked.whole();
    const others = features.some(notTree);
    const rank = new Int32Array(features.length);
    const kept: ContextFeature[] = [];
    for (const [i, f] of features.entries()) {
      rank[i] = kept.length;
      if (!others || !notTree(f)) kept.push(f);
    }
    wholeTrees.set(source, (whole = { key, rank, others, hedgeStep: hedgeStepOf(kept) }));
    yield;
  }
  const treeFeatures: ContextFeature[] = [],
    index: number[] = [];
  for (const [k, f] of (picked.source.context?.features ?? []).entries()) {
    if (whole.others && notTree(f)) continue;
    treeFeatures.push(f);
    index.push(whole.rank[picked.wholeIndex[k]!]!);
  }
  const trees = yield* placeTreesSteps(
    city,
    { ...picked.source, context: { ...picked.source.context, features: treeFeatures } },
    focus,
    { index, hedgeStep: whole.hedgeStep, within },
  );
  return {
    trees,
    street: yield* placeStreetSteps(city, picked.source, trees.trees, focus, within),
  };
}

/** The context trees are placed from: no lamps or (TASK-274) elevators among the tree points. */
export function treeContext(source: CityGeometry): CityGeometry {
  if (!source.context?.features.some(notTree)) return source;
  return {
    ...source,
    context: { ...source.context, features: source.context.features.filter((f) => !notTree(f)) },
  };
}
const notTree = (f: ContextFeature) => f.kind === 'point' && f.class !== 'tree';

type Obstacle = { rings: Vec2[][]; road?: number; grade?: number };
const closed = (ring: Vec2[]) => [...ring, ring[0]!];
/** `nearestOnPolyline(ring, p).away < margin`, with its arithmetic, stopping at the first hit and
 * skipping segments whose box is beyond the margin (lead, TASK-107 merge: placement time). */
function nearRing(
  ringRuns: Map<readonly Vec2[], { from: number; to: number; box: Box }[]>,
  ring: readonly Vec2[],
  p: Vec2,
  margin: number,
) {
  // TASK-287: by runs of 16 edges under their box, so a long ring (a road surface, a river)
  // tests only the edges near the point; a run's box test rejects exactly the edges each
  // edge's own test would.
  let runs = ringRuns.get(ring);
  if (!runs) {
    runs = [];
    for (let from = 1; from < ring.length; from += 16)
      runs.push({
        from,
        to: Math.min(ring.length, from + 16),
        box: boxOf(ring, from - 1, Math.min(ring.length, from + 16)),
      });
    ringRuns.set(ring, runs);
  }
  for (const { from, to, box } of runs) {
    if (
      box.minX - p.x > margin + 1e-9 ||
      p.x - box.maxX > margin + 1e-9 ||
      box.minY - p.y > margin + 1e-9 ||
      p.y - box.maxY > margin + 1e-9
    )
      continue;
    if (nearEdges(ring, from, to, p, margin)) return true;
  }
  return false;
}
function nearEdges(ring: readonly Vec2[], from: number, to: number, p: Vec2, margin: number) {
  for (let i = from; i < to; i++) {
    const a = ring[i - 1]!,
      b = ring[i]!;
    if (
      Math.min(a.x, b.x) - p.x > margin + 1e-9 ||
      p.x - Math.max(a.x, b.x) > margin + 1e-9 ||
      Math.min(a.y, b.y) - p.y > margin + 1e-9 ||
      p.y - Math.max(a.y, b.y) > margin + 1e-9
    )
      continue;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length === 0) continue;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length ** 2));
    if (distance(p, { x: a.x + t * dx, y: a.y + t * dy }) < margin) return true;
  }
  return false;
}

/** The vehicle edge remains fixed; furniture follows the outside of a parking band. */
export function parkingBandEdge(
  city: CompiledCity,
  road: CRoad,
  side: 'left' | 'right',
  edge: Vec2[],
) {
  const strips = stripsOn(city, road.idx, side);
  if (!strips.length) return edge;
  const lengths = cumulativeLengths(edge),
    referenceLengths = cumulativeLengths(road.reference);
  const end = lengths.at(-1)!;
  const stations = new Set<number>(lengths);
  // Lead (TASK-103 merge): sample every metre only along the runs (plus 1 m); elsewhere the
  // offset is zero and the edge's own vertices give the same line.
  const runs: [number, number][] = [];
  for (const strip of strips) {
    const [a, b] = [strip.fromM, strip.toM].map(
      (s) => nearestOnPolyline(edge, pointAtDistance(road.reference, referenceLengths, s)).along,
    ) as [number, number];
    for (const at of [a, b])
      for (const delta of [-0.001, 0.001]) stations.add(Math.max(0, Math.min(end, at + delta)));
    runs.push([Math.min(a, b) - 1, Math.max(a, b) + 1]);
  }
  for (const [from, to] of runs)
    for (let s = Math.max(0, Math.ceil(from)); s < Math.min(end, to); s += 1) stations.add(s);
  const sign = side === 'left' ? -1 : 1;
  return [...stations]
    .sort((a, b) => a - b)
    .map((s) => {
      const p = pointAtDistance(edge, lengths, s),
        h = headingAtDistance(edge, lengths, s);
      const station = nearestOnPolyline(road.reference, p).along;
      const width =
        strips.find((strip) => station >= strip.fromM && station <= strip.toM)?.widthM ?? 0;
      return { x: p.x - Math.sin(h) * sign * width, y: p.y + Math.cos(h) * sign * width };
    });
}

/** Immutable render data only: neither canonical entities nor compiled arrays are written. */
export function placeStreet(...args: Parameters<typeof placeStreetSteps>) {
  const steps = placeStreetSteps(...args);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** `placeStreet` a piece at a time (render3d/steps.ts, TASK-523): the same furniture, yielding every
 * 50 lamps and every 20 roads (TASK-529). */
export function* placeStreetSteps(
  city: CompiledCity,
  source: CityGeometry,
  trees: readonly Tree[],
  focus?: Focus,
  /** TASK-523 (close-up first): placed round this box alone (`placeDetailsNearSteps`): the roads
   * that meet it, against the roads and junctions near it. */
  area?: Box,
) {
  city = paintedCity(city);
  const features = source.context?.features ?? [];
  const { roadGrades, nodeGrades } = cityGrades(city);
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
  const lamps: StreetLamp[] = features.flatMap((f) =>
    f.kind === 'point' && f.class === 'street_lamp'
      ? [
          {
            pos: f.pos,
            heightM: f.heightM ?? 7,
            heading: 0,
            source: 'osm' as const,
            ...(f.sub && { mount: f.sub }),
          },
        ]
      : [],
  );
  // OSM lamps have no road ID. Associate nearby carriageway edges for display grade/height.
  // TASK-206: a road whose surface box is beyond the best distance so far cannot be nearer.
  // TASK-523: the roads near a lamp come from an index of their boxes (the same roads, in index
  // order, that the box test below keeps), not from a scan of every road per lamp.
  const surfaceBoxes: ReturnType<typeof boundsOf>[] = [];
  for (const road of roads) surfaceBoxes[road.idx] = boundsOf(road.surface);
  const boxed = roads.filter((road) => roadGrades[road.idx]! >= 0 && road.surface.length > 0);
  const roadIndex = new Flatbush(Math.max(1, boxed.length));
  for (const road of boxed) {
    const box = surfaceBoxes[road.idx]!;
    roadIndex.add(box.minX, box.minY, box.maxX, box.maxY);
  }
  if (!boxed.length) roadIndex.add(Infinity, Infinity, Infinity, Infinity);
  roadIndex.finish();
  let done = 0;
  for (const lamp of lamps) {
    if (++done % 50 === 0) yield;
    let best = 2.5;
    const reach = 2.6;
    const near = roadIndex
      .search(lamp.pos.x - reach, lamp.pos.y - reach, lamp.pos.x + reach, lamp.pos.y + reach)
      .filter((i) => i < boxed.length)
      .map((i) => boxed[i]!)
      .sort((a, b) => a.idx - b.idx);
    for (const road of near) {
      const box = surfaceBoxes[road.idx]!,
        { x, y } = lamp.pos;
      if (
        box.minX - x > best + 1e-9 ||
        x - box.maxX > best + 1e-9 ||
        box.minY - y > best + 1e-9 ||
        y - box.maxY > best + 1e-9
      )
        continue;
      const away = nearestOnPolyline(closed(road.surface), lamp.pos).away;
      if (away < best) {
        best = away;
        lamp.road = road.idx;
      }
    }
  }
  const osmLamps = [...lamps];
  // Curb openings belong to physical bay access, not TASK-118's road-route endpoints.
  const access = city.connectors
    .filter((c) => {
      const f = city.parking[c.parking ?? -1];
      return (
        f?.kind !== 'roadside' &&
        (f?.kind !== 'lot' || f.source.connectors.some((e) => e.id === c.id))
      );
    })
    .map(({ lane, positionM }) => ({ lane, positionM }));
  for (const f of city.parking) {
    if (f.kind !== 'lot' || f.source.provenance.inferred?.includes('driveway')) continue;
    if (
      f.source.provenance.source === 'osm' &&
      !f.source.entries?.length &&
      !f.source.connectors.length
    )
      continue;
    const bays = (f.spaces ?? []).map((i) => city.parkingSpaces![i]!);
    access.push(...bays.map(({ lane, positionM }) => ({ lane, positionM })));
    for (const id of f.source.aisles ?? []) {
      const r = city.roads[city.index.road.get(id)!];
      if (!r || ['no', 'delivery'].includes(r.access[0]!)) continue;
      for (const idx of r.lanes) {
        const lane = city.lanes[idx]!;
        if (lane.allowed.includes('car') && !bays.some((s) => s.lane === idx))
          access.push({ lane: idx, positionM: lane.lengthM / 2 });
      }
    }
  }
  const signs: AccessSign[] = [],
    curbs: Curb[] = [];
  const obstacles: Obstacle[] = [];
  for (const road of roads)
    if (road.surface.length)
      obstacles.push({
        rings: [closed(road.surface)],
        road: road.idx,
        grade: roadGrades[road.idx]!,
      });
  for (const node of nodes)
    if (node.outline.length)
      obstacles.push({ rings: [closed(node.outline)], grade: nodeGrades[node.idx]! });
  for (const f of features)
    if (f.kind === 'area' && ['building', 'water'].includes(f.class))
      obstacles.push({ rings: f.rings });
  // TASK-523: by call, not kept by ring for good (162 MB on Lübeck and surroundings).
  const ringRuns = new Map<readonly Vec2[], { from: number; to: number; box: Box }[]>();
  const index = new Flatbush(Math.max(1, obstacles.length));
  for (const obstacle of obstacles) {
    const ring = obstacle.rings[0]!;
    index.add(
      Math.min(...ring.map((p) => p.x)),
      Math.min(...ring.map((p) => p.y)),
      Math.max(...ring.map((p) => p.x)),
      Math.max(...ring.map((p) => p.y)),
    );
  }
  if (!obstacles.length) index.add(0, 0, 0, 0);
  index.finish();
  // pointInPolygon per ring, prepared once per ring (same answers).
  const polygons = new Map<readonly Vec2[], (p: Vec2) => boolean>();
  const within = (p: Vec2, ring: readonly Vec2[]) => {
    let test = polygons.get(ring);
    if (!test) polygons.set(ring, (test = preparePolygon(ring)));
    return test(p);
  };
  const inside = (p: Vec2, rings: Vec2[][]) =>
    within(p, rings[0]!) && !rings.slice(1).some((r) => within(p, r));
  const clear = (p: Vec2, margin: number, ownRoad = -1) =>
    !index.search(p.x - margin, p.y - margin, p.x + margin, p.y + margin).some((i) => {
      const o = obstacles[i];
      if (!o || ('road' in o && o.road === ownRoad)) return false;
      if (ownRoad !== -1 && o.grade !== undefined && o.grade !== roadGrades[ownRoad]) return false;
      return o.rings.some((ring) => nearRing(ringRuns, ring, p, margin)) || inside(p, o.rings);
    });
  const treeIndex = new Flatbush(Math.max(1, trees.length));
  for (const tree of trees) treeIndex.add(tree.pos.x, tree.pos.y, tree.pos.x, tree.pos.y);
  if (!trees.length) treeIndex.add(0, 0, 0, 0);
  treeIndex.finish();
  const lampIndex = new Flatbush(Math.max(1, osmLamps.length));
  for (const lamp of osmLamps) lampIndex.add(lamp.pos.x, lamp.pos.y, lamp.pos.x, lamp.pos.y);
  if (!osmLamps.length) lampIndex.add(0, 0, 0, 0);
  lampIndex.finish();
  const incoming = city.nodes.map(() => [] as CRoad[]);
  const corridors = new Map<string, CRoad[]>();
  const groups = new Map<string, CRoad[]>();
  for (const road of city.roads) {
    incoming[road.to]!.push(road);
    if (road.corridorId) {
      const roads = corridors.get(road.corridorId);
      if (roads) roads.push(road);
      else corridors.set(road.corridorId, [road]);
    }
    if (road.streetGroupId !== null) {
      const roads = groups.get(road.streetGroupId);
      if (roads) roads.push(road);
      else groups.set(road.streetGroupId, [road]);
    }
  }
  const nodeIndex = new Flatbush(Math.max(1, nodes.length));
  for (const {
    pos: { x, y },
  } of nodes)
    nodeIndex.add(x, y, x, y);
  if (!nodes.length) nodeIndex.add(Infinity, Infinity, Infinity, Infinity);
  nodeIndex.finish();

  // The access points on a road or its street group, in order (TASK-287: grouped once, not
  // filtered from all of them per road).
  const street = (road: CRoad) =>
    road.streetGroupId !== null ? `g:${road.streetGroupId}` : `r:${road.idx}`;
  const accessByStreet = new Map<string, typeof access>();
  for (const c of access) {
    const key = street(city.roads[city.lanes[c.lane]!.road]!);
    const list = accessByStreet.get(key) ?? [];
    list.push(c);
    accessByStreet.set(key, list);
  }
  // TASK-523: a place compiled by detail reaches into the country, whose roads are unlit: lamps
  // the map does not have are generated where it is built up only (render/built-up.ts).
  const builtUp = city.detail ? builtUpTest(features) : undefined;
  yield;
  const signCounts = { no: 0, destination: 0, delivery: 0, private: 0 };
  let labels = 0;
  for (const road of area ? roadsNear(city, grown(0)) : city.roads) {
    if (road.idx % 20 === 19) yield;
    if (!inFocus(focus, road.surface)) continue;
    labels += busLabels(city, road, source).length;
    const rules: SignRule[] = [];
    // TASK-432: a lot's own junction (inside the lot, reached only by service roads: its aisles
    // and drive) is signed where the lot meets the street, not inside it.
    const inLot =
      city.nodes[road.from]!.lotInterior &&
      incoming[road.from]!.every((r) => r.roadClass === 'service');
    for (const [kind, value] of road.access.entries()) {
      if (value === 'yes' || inLot) continue;
      // Ignore an opposing carriageway: driving back out of a zone is not an entry.
      const previous = incoming[road.from]!.filter((r) => r.from !== road.to);
      if (
        (!incoming[road.from]!.length ||
          previous.some(
            (r) =>
              r.access[kind] === 'yes' ||
              (r.access[kind] !== value &&
                (road.zone[kind] === -1 || r.zone[kind] !== road.zone[kind])),
          )) &&
        !rules.includes(value)
      )
        rules.push(value);
    }
    const half = road.surface.length / 2;
    const edges = [road.surface.slice(0, half), road.surface.slice(half).reverse()];
    const curbSide = city.drivingSide === 'right' ? 1 : 0;
    if (rules.length) {
      const edge = edges[curbSide]!,
        lengths = cumulativeLengths(edge);
      const station = Math.min(4, lengths.at(-1)! / 2);
      const h = headingAtDistance(edge, lengths, station),
        p = pointAtDistance(edge, lengths, station);
      const side = curbSide === 1 ? 1 : -1;
      signs.push({
        road: road.idx,
        rules,
        heading: h,
        pos: { x: p.x - Math.sin(h) * side * 0.9, y: p.y + Math.cos(h) * side * 0.9 },
      });
    }
    const ground = !roadGrades[road.idx] && !nodeGrades[road.from] && !nodeGrades[road.to];
    const crossings = [false, true].flatMap((end) =>
      crossingEnabled(city, road, end, source)
        ? crossingPlacement(city, road, end, source).stripes
        : [],
    );
    const connectors = (accessByStreet.get(street(road)) ?? []).map((c) => {
      const lane = city.lanes[c.lane]!;
      return pointAtDistance(lane.polyline, lane.cumulative, c.positionM);
    });
    const width = road.lanes.reduce((n, i) => n + city.lanes[i]!.widthM, 0);
    for (const [side, baseEdge] of edges.entries()) {
      if (baseEdge.length < 2 || (road.streetGroupId && side !== curbSide)) continue;
      const original = parkingBandEdge(city, road, side === 0 ? 'left' : 'right', baseEdge);
      const sign = side === 0 ? -1 : 1;
      // On divided roads the inward edge belongs to a median, not a verge.
      const centre = city.lanes[road.lanes[0]!]!.polyline;
      const midpoint = original[Math.floor(original.length / 2)]!;
      const near = nearestOnPolyline(centre, midpoint);
      const outward = { x: -near.direction.y * sign, y: near.direction.x * sign };
      if (
        road.corridorId &&
        corridors.get(road.corridorId)!.some((other) => {
          if (other === road) return false;
          const q = nearestOnPolyline(city.lanes[other.lanes[0]!]!.polyline, near.point).point;
          return (q.x - near.point.x) * outward.x + (q.y - near.point.y) * outward.y > 0.1;
        })
      )
        continue;
      const edge = parallelOffset(original, sign * 0.1),
        lengths = cumulativeLengths(edge),
        length = lengths.at(-1)!;
      const gaps = [
        ...crossings.map((stripe) => {
          const stations = stripe.map((p) => nearestOnPolyline(edge, p).along);
          return [Math.min(...stations) - 0.5, Math.max(...stations) + 0.5];
        }),
        ...connectors.map((p) => {
          const at = nearestOnPolyline(edge, p).along;
          return [at - 3, at + 3];
        }),
      ];
      const inGap = (s: number, margin = 0) =>
        gaps.some(([a, b]) => s >= a! - margin && s <= b! + margin);
      let run: Vec2[] = [];
      const flush = () => {
        if (run.length > 1) curbs.push({ road: road.idx, points: run });
        run = [];
      };
      // Sampling at <=1m keeps curb bases on terrain and cuts every access/crossing gap.
      const stations = [
        ...new Set([
          0,
          length,
          ...Array.from({ length: Math.max(0, Math.floor(length)) }, (_, i) => i + 0.5),
          ...Array.from(lengths).slice(1, -1),
        ]),
      ]
        .filter((s) => s >= 0 && s <= length)
        .sort((a, b) => a - b);
      if (ground)
        for (const s of stations) {
          const p = pointAtDistance(edge, lengths, s);
          if (inGap(s) || !clear(p, 0.05, road.idx)) flush();
          else run.push(p);
        }
      flush();
      if (roadGrades[road.idx]! < 0 || nodeGrades[road.from]! < 0 || nodeGrades[road.to]! < 0)
        continue;
      if (!['residential', 'service', 'tertiary', 'secondary', 'primary'].includes(road.roadClass))
        continue;
      if (side !== curbSide && width < 10) continue;
      const spacing = ['residential', 'service'].includes(road.roadClass) ? 30 : 40;
      const verge = parallelOffset(original, sign * 0.5),
        vergeLengths = cumulativeLengths(verge);
      const paired =
        road.streetGroupId === null
          ? undefined
          : groups.get(road.streetGroupId)!.find((other) => other.idx !== road.idx);
      const physicalWidth =
        width + (paired?.lanes.reduce((sum, i) => sum + city.lanes[i]!.widthM, 0) ?? 0);
      const lampStations: number[] = [];
      if (physicalWidth >= 10) {
        const anchor = paired && paired.idx < road.idx ? paired : road;
        const lengths = cumulativeLengths(anchor.reference);
        const opposite = paired ? anchor !== road : side !== curbSide;
        for (let s = 15 + (opposite ? spacing / 2 : 0); s < lengths.at(-1)! - 12; s += spacing) {
          const at = nearestOnPolyline(verge, pointAtDistance(anchor.reference, lengths, s)).along;
          if (at > 0 && at < vergeLengths.at(-1)!) lampStations.push(at);
        }
      } else for (let s = 15; s < vergeLengths.at(-1)! - 12; s += spacing) lampStations.push(s);
      for (const s of lampStations) {
        const p = pointAtDistance(verge, vergeLengths, s);
        if (
          (builtUp && !builtUp(p)) ||
          !clear(p, 0.15) ||
          nodeIndex
            .search(p.x - 12, p.y - 12, p.x + 12, p.y + 12)
            .some((i) => !!nodes[i] && distance(nodes[i]!.pos, p) < 12) ||
          inGap(nearestOnPolyline(edge, p).along, 3) ||
          connectors.some((q) => distance(p, q) < width + 4)
        )
          continue;
        if (
          treeIndex
            .search(p.x - 8, p.y - 8, p.x + 8, p.y + 8)
            .some((i) => trees[i] && distance(p, trees[i]!.pos) < 8)
        )
          continue;
        if (
          lampIndex
            .search(p.x - 25, p.y - 25, p.x + 25, p.y + 25)
            .some((i) => osmLamps[i] && distance(p, osmLamps[i]!.pos) < 25)
        )
          continue;
        const h = headingAtDistance(verge, vergeLengths, s);
        lamps.push({
          pos: p,
          heightM: width >= 10 ? 9 : 7,
          heading: h + (side === 0 ? Math.PI / 2 : -Math.PI / 2),
          source: 'generated',
          road: road.idx,
        });
      }
    }
  }
  // TASK-131 (B55): a low curb along the edge line between two roads drawn side by side, as wide
  // as the 2D strip.
  for (const { roads, line } of sideBySideEdges(city, source))
    curbs.push({ road: roads[0], points: line, halfWidthM: SIDE_BY_SIDE_EDGE_M / 2 });
  const resolved = resolveSigns(city, signs);
  for (const sign of resolved.signs) for (const rule of sign.rules) signCounts[rule]++;
  return {
    theme: cityMarkingTheme(source),
    lamps,
    signs: resolved.signs,
    curbs,
    counts: {
      lamps: { osm: osmLamps.length, generated: lamps.length - osmLamps.length },
      signs: signCounts,
      busLabels: labels,
      signEntries: resolved.signs.length,
      signPlacement: resolved.placement,
      curbs: curbs.length,
    },
  };
}
