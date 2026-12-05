import {
  cumulativeLengths,
  distance,
  nearestOnPolyline,
  pointAtDistance,
  pointInPolygon,
} from '../../geo/polyline';
import { lonLatToLocal } from '../../geo/projection';
import type { Vec2 } from '../../geo/vec2';
import type { OsmData, OsmTags } from './parse';
import type { CompiledCity, CRoad } from '../../network';
import {
  allocateId,
  vehicleClasses,
  type City,
  type OperationsPlan,
  type RoadId,
  type TransitStopSpec,
  type UnusedStopReason,
} from '../../schema';

// TASK-421, TASK-451: the bus stops of an OSM extract on the compiled city's lanes, and their
// place in the city's operations plan (`ImportOptions.busStops`).

export const busStopRules = {
  /** A pole or platform stands at most this far from the edge of the lane it serves. */
  kerbReachM: 15,
  /** Of the roads it could serve, those this much farther than the nearest are second choices. */
  kerbSlackM: 1,
  /** A pole may be snapped along its road by this much to clear the junctions at its ends. */
  shiftM: 35,
  /** The bus stands clear of the road's start by its length, and of the stop line. */
  clearStartM: 12,
  clearEndM: 2,
  minRoadM: 8,
  /** A platform and a pole of one name on one road this close are one stop. */
  mergeM: 30,
  /** A stop position joins a stop of its name this close. */
  positionReachM: 60,
  /** Stops of one name this close are one stop place. */
  placeReachM: 150,
  /** Stops of different names facing each other this close are one stop place. */
  oppositeReachM: 60,
  /** A mapped bay has no mapped length: it holds one 12 m bus. */
  bayLengthM: 15,
};

/** `no_road`: none within reach. `no_bus_access`: the roads within reach close to buses, are
 * private, lot aisles or motorways. `wrong_side`: only roads whose kerb is on the other side.
 * `no_room`: the road is too short, or the stop too far past its end. `cut_off`: not on the main
 * network, so a bus cannot come from it or go on to it. `junction_group` is the importer's. */
export type UnusedReason = Exclude<UnusedStopReason, 'junction_group'>;

export interface BusStop {
  /** `bs:<lowest OSM id>`, with a `b` for the inferred other direction. */
  id: string;
  name: string;
  /** The mapped pole, platform or stop position. */
  pos: Vec2;
  /** Where the bus stops, on the lane's centre line, and its direction of travel. */
  point: Vec2;
  heading: Vec2;
  /** Compiled indices. */
  lane: number;
  road: number;
  at: { kind: 'road'; roadId: RoadId; lane: number; positionM: number };
  bay: TransitStopSpec['bay'];
  shelter?: boolean;
  /** Its stop place: an index into `BusStopReading.places`. */
  place: number;
  /** The stop facing it, if it has one. */
  opposite: string | null;
  osmIds: number[];
  /** Assumed, for a stop position without a mapped platform: that there is one, and its side; for
   * a mapped bay, its length. */
  inferred: ('platform' | 'side' | 'bayLength')[];
}

/** The stops a rider knows by one name: both sides of a street, or the bays of a bus station. */
export interface StopPlace {
  name: string;
  pos: Vec2;
  /** Indices into `BusStopReading.stops`. */
  stops: number[];
}

export interface BusStopReading {
  /** Mapped elements of bus stops: poles, platforms and stop positions. */
  mapped: number;
  stops: BusStop[];
  places: StopPlace[];
  unused: { osmId: number; name: string; pos: Vec2; reason: UnusedReason }[];
}

const bus = vehicleClasses.indexOf('bus');
const otherModes = ['tram', 'train', 'subway', 'light_rail', 'ferry', 'monorail'] as const;
const normalize = (name: string) => name.normalize('NFKC').toLocaleLowerCase('en').trim();
const same = (a: string, b: string) => normalize(a) === normalize(b);
const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.y * b.y;

/** Which element of a bus stop the tags describe, if any. */
export function busElement(t: OsmTags): 'platform' | 'position' | null {
  const byBus =
    t.highway === 'bus_stop' ||
    [t.bus, t.trolleybus].some((v) => v === 'yes' || v === 'designated');
  if (t.public_transport === 'stop_position') return byBus ? 'position' : null;
  if (byBus && (t.highway === 'bus_stop' || t.public_transport === 'platform')) return 'platform';
  if (t.public_transport !== 'platform' && t.highway !== 'platform') return null;
  if (byBus) return 'platform';
  return t.railway || t.bus || otherModes.some((mode) => t[mode]) ? null : 'platform';
}

interface Element {
  osmId: number;
  kind: 'platform' | 'position';
  name: string;
  points: Vec2[]; // the node, or the way's vertices
  pos: Vec2;
  layer: string | undefined;
  shelter: string | undefined;
}
interface Snap {
  road: number;
  lane: number;
  positionM: number;
  point: Vec2;
  heading: Vec2;
}
interface Draft {
  name: string;
  pos: Vec2;
  snap: Snap;
  osmIds: number[];
  inferred: BusStop['inferred'];
}

/** The bus stop elements of an extract in the city's frame, by OSM id. */
function readElements(data: OsmData, geo: NonNullable<City['geo']>): Element[] {
  const local = new Map(data.node.map((n) => [n.id, lonLatToLocal(geo, n)]));
  const areaNames = new Map<string, string>();
  for (const r of data.relation)
    if (r.tag.public_transport === 'stop_area' && r.tag.name)
      for (const m of r.member) {
        const key = `${m.type}/${m.ref}`;
        if (!areaNames.has(key)) areaNames.set(key, r.tag.name);
      }
  const elements: Element[] = [];
  const read = (type: 'node' | 'way', osmId: number, tag: OsmTags, refs: number[]) => {
    const kind = busElement(tag);
    if (!kind) return;
    const points = [...new Set(refs)].flatMap((id) => local.get(id) ?? []);
    if (!points.length) return;
    elements.push({
      osmId,
      kind,
      name: tag.name ?? areaNames.get(`${type}/${osmId}`) ?? '',
      points,
      pos: centre(points),
      layer: tag.layer,
      shelter: tag.shelter,
    });
  };
  for (const n of data.node) read('node', n.id, n.tag, [n.id]);
  for (const w of data.way) read('way', w.id, w.tag, w.nd);
  return elements.sort((a, b) => a.osmId - b.osmId);
}

function centre(points: Vec2[]): Vec2 {
  return {
    x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
    y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
  };
}

function insideTest(geo: NonNullable<City['geo']>) {
  const nw = lonLatToLocal(geo, { lon: geo.bbox[0], lat: geo.bbox[3] });
  const se = lonLatToLocal(geo, { lon: geo.bbox[2], lat: geo.bbox[1] });
  const ring = geo.boundary?.map(([lon, lat]) => lonLatToLocal(geo, { lon, lat }));
  if (ring) ring.push(ring[0]!);
  return (p: Vec2) =>
    ring ? pointInPolygon(p, ring) : p.x >= nw.x && p.x <= se.x && p.y >= nw.y && p.y <= se.y;
}

/** Whether the stop stands at a bay its way maps (`bus_bay`). The tag's sides are those of the
 * way's direction: of a two-way street driven on the left, the right side is the kerb of the
 * traffic against it. A bay off the kerb of travel (on a one-way street's far side) is no bay of
 * a stop. */
function createBays(data: OsmData, city: City, compiled: CompiledCity) {
  const geo = city.geo!;
  const tagged = new Set(data.way.filter((w) => w.tag.bus_bay).map((w) => w.id));
  if (!tagged.size) return () => false;
  const nodes = new Map(data.node.map((n) => [n.id, n]));
  const ways = new Map(data.way.map((w) => [w.id, w]));
  return ({ road, point, heading }: Snap) => {
    const osmIds = city.roads[compiled.roads[road]!.id]!.provenance.osmIds ?? [];
    if (!osmIds.some((id) => tagged.has(id))) return false;
    const [way] = osmIds
      .flatMap((id) => {
        const way = ways.get(id);
        const line = (way?.nd ?? []).flatMap((nd) => {
          const node = nodes.get(nd);
          return node ? [lonLatToLocal(geo, node)] : [];
        });
        return way && line.length > 1
          ? [{ id, tag: way.tag, ...nearestOnPolyline(line, point) }]
          : [];
      })
      .sort((a, b) => a.away - b.away || a.id - b.id);
    if (!way) return false;
    const along = dot(way.direction, heading) > 0;
    const kerb = along === (compiled.drivingSide === 'right') ? 'right' : 'left';
    const oneway = way.tag.oneway === 'yes' || way.tag.oneway === '-1';
    return [kerb, 'both', ...(oneway ? ['yes'] : [])].includes(way.tag.bus_bay ?? '');
  };
}

/** Puts elements on the kerb lane of the road they serve. */
function createSnapper(city: City, compiled: CompiledCity) {
  const kerbSide = compiled.drivingSide === 'right' ? 1 : -1;
  const aisles = new Set(Object.values(city.parking ?? {}).flatMap((p) => p.aisles ?? []));
  const open = (road: CRoad) =>
    (road.access[bus] === 'yes' || road.access[bus] === 'destination') &&
    road.roadClass !== 'motorway' &&
    !aisles.has(road.id);
  /** The outermost lane on the kerb side that takes buses. */
  const kerbLane = (road: CRoad) =>
    (kerbSide === 1 ? [...road.lanes].reverse() : road.lanes).find((lane) =>
      compiled.lanes[lane]!.allowed.includes('bus'),
    );
  const main = mainNetwork(compiled);
  const boxes = compiled.roads.map((road) => {
    const points = road.lanes.flatMap((lane) => compiled.lanes[lane]!.polyline);
    const reach = busStopRules.kerbReachM + 10;
    return {
      minX: Math.min(...points.map((p) => p.x)) - reach,
      maxX: Math.max(...points.map((p) => p.x)) + reach,
      minY: Math.min(...points.map((p) => p.y)) - reach,
      maxY: Math.max(...points.map((p) => p.y)) + reach,
    };
  });
  const near = (p: Vec2) =>
    compiled.roads.filter(({ idx }) => {
      const b = boxes[idx]!;
      return p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;
    });
  /** The place on `lane` beside `p`, or null when the road leaves the bus no room there. */
  const onLane = (lane: number, p: Vec2): Snap | null => {
    const { polyline, stopM, road, lengthM } = compiled.lanes[lane]!;
    const beside = nearestOnPolyline(polyline, p);
    const startM = Math.min(busStopRules.clearStartM, lengthM / 2);
    const endM = Math.max(startM, stopM - busStopRules.clearEndM);
    const positionM = Math.max(startM, Math.min(endM, beside.along));
    const point = pointAtDistance(polyline, cumulativeLengths(polyline), positionM);
    if (lengthM < busStopRules.minRoadM || Math.abs(positionM - beside.along) > busStopRules.shiftM)
      return null;
    return { road, lane, positionM, point, heading: nearestOnPolyline(polyline, point).direction };
  };
  /** `ways`: the ways of the stop positions of its name, which come before any other road. */
  const platform = (e: Element, ways: Set<number>): Snap | UnusedReason => {
    const mapped = near(e.pos).filter((road) => onWays(road, ways));
    const first = besideKerb(e, mapped);
    return typeof first === 'string' ? besideKerb(e, near(e.pos)) : first;
  };
  const onWays = (road: CRoad, ways: Set<number>) =>
    city.roads[road.id]!.provenance.osmIds?.some((id) => ways.has(id)) === true;
  const besideKerb = (e: Element, roads: CRoad[]): Snap | UnusedReason => {
    const found: { away: number; side: boolean; open: boolean; main: boolean; lane: number }[] = [];
    for (const road of roads) {
      if (e.layer !== undefined && Number(e.layer) !== road.grade) continue;
      const usable = open(road) ? kerbLane(road) : undefined;
      const lane = compiled.lanes[usable ?? road.lanes[0]!]!;
      let away = Infinity;
      let lateral = 0;
      for (const p of [e.pos, ...e.points]) {
        const n = nearestOnPolyline(lane.polyline, p);
        if (n.away >= away) continue;
        away = n.away;
        // Right of travel is (-dy, dx): y points south.
        lateral =
          kerbSide * ((p.y - n.point.y) * n.direction.x - (p.x - n.point.x) * n.direction.y);
      }
      away = Math.max(0, away - lane.widthM / 2);
      if (away <= busStopRules.kerbReachM)
        found.push({
          away,
          side: lateral >= 0,
          open: usable !== undefined,
          main: main.has(road.idx),
          lane: lane.idx,
        });
    }
    if (!found.length) return 'no_road';
    const opened = found.filter((f) => f.open);
    if (!opened.length) return 'no_bus_access';
    const joined = opened.filter((f) => f.main);
    if (!joined.length) return 'cut_off';
    const sided = joined.filter((f) => f.side).sort((a, b) => a.away - b.away || a.lane - b.lane);
    if (!sided.length) return 'wrong_side';
    const limit = sided[0]!.away + busStopRules.kerbSlackM;
    for (const f of sided) {
      const at = f.away <= limit ? onLane(f.lane, e.pos) : null;
      if (at) return at;
    }
    return 'no_room';
  };
  /** A stop position's places, nearest first: one per direction of the way it lies on. */
  const position = (e: Element, ways: Set<number>): Snap[] | UnusedReason => {
    const roads = near(e.pos).filter((road) => onWays(road, ways));
    if (!roads.length) return 'no_road';
    const opened = roads.filter(open);
    if (!opened.length) return 'no_bus_access';
    const joined = opened.filter((road) => main.has(road.idx));
    if (!joined.length) return 'cut_off';
    const snaps: Snap[] = [];
    const options = joined
      .flatMap((road) => kerbLane(road) ?? [])
      .map((lane) => ({
        lane,
        away: nearestOnPolyline(compiled.lanes[lane]!.polyline, e.pos).away,
      }))
      .filter((o) => o.away <= busStopRules.kerbReachM)
      .sort((a, b) => a.away - b.away || a.lane - b.lane);
    for (const { lane } of options) {
      const at = onLane(lane, e.pos);
      if (at && snaps.length < 2 && !snaps.some((s) => dot(s.heading, at.heading) > 0.3))
        snaps.push(at);
    }
    return snaps.length ? snaps : 'no_room';
  };
  return { platform, position };
}

/**
 * The named bus stops of an extract, each on the kerb lane a bus can stop in. A pole or platform
 * serves the nearest road within reach that takes buses and has it on its kerb side. A stop
 * position joins the platforms of its name nearby; alone, it is a stop for each direction of its
 * way. Everything mapped that gives no stop is listed with the reason.
 */
export function readBusStops(data: OsmData, city: City, compiled: CompiledCity): BusStopReading {
  if (!city.geo) throw new Error('Bus stops need a georeferenced city');
  const elements = readElements(data, city.geo);
  const inside = insideTest(city.geo);
  const snapper = createSnapper(city, compiled);
  const unused: BusStopReading['unused'] = [];
  const leave = (e: Element, reason: UnusedReason) =>
    unused.push({ osmId: e.osmId, name: e.name, pos: e.pos, reason });
  const usable = elements.filter((e) => {
    if (!inside(e.pos)) leave(e, 'outside');
    else if (!e.name) leave(e, 'unnamed');
    else return true;
    return false;
  });

  const drafts: Draft[] = [];
  const failed: { e: Element; reason: UnusedReason }[] = [];
  const nearestDraft = (e: Element, among: Draft[], reachM: number) =>
    among
      .map((d) => ({ d, away: distance(d.snap.point, e.pos) }))
      .filter(({ d, away }) => away <= reachM && same(d.name, e.name))
      .sort((a, b) => a.away - b.away || a.d.osmIds[0]! - b.d.osmIds[0]!)[0]?.d;
  const positions = usable.filter((e) => e.kind === 'position');
  const waysOf = new Map(positions.map((e) => [e.osmId, new Set<number>()]));
  for (const w of data.way) for (const nd of w.nd) waysOf.get(nd)?.add(w.id);
  for (const e of usable.filter((e) => e.kind === 'platform')) {
    const ways = positions
      .filter((p) => same(p.name, e.name) && distance(p.pos, e.pos) <= busStopRules.positionReachM)
      .flatMap((p) => [...waysOf.get(p.osmId)!]);
    const snap = snapper.platform(e, new Set(ways));
    if (typeof snap === 'string') {
      failed.push({ e, reason: snap });
      continue;
    }
    const twin = drafts.find(
      (d) =>
        d.snap.road === snap.road &&
        same(d.name, e.name) &&
        Math.abs(d.snap.positionM - snap.positionM) <= busStopRules.mergeM,
    );
    if (twin) twin.osmIds.push(e.osmId);
    else drafts.push({ name: e.name, pos: e.pos, snap, osmIds: [e.osmId], inferred: [] });
  }
  for (const e of positions) {
    const joined = nearestDraft(e, drafts, busStopRules.positionReachM);
    if (joined) {
      joined.osmIds.push(e.osmId);
      continue;
    }
    const snaps = snapper.position(e, waysOf.get(e.osmId)!);
    if (typeof snaps === 'string') {
      failed.push({ e, reason: snaps });
      continue;
    }
    for (const snap of snaps)
      drafts.push({
        name: e.name,
        pos: e.pos,
        snap,
        osmIds: [e.osmId],
        inferred: snaps.length > 1 ? ['platform', 'side'] : ['platform'],
      });
  }
  // A platform no road takes belongs to the stop its name's position made.
  for (const { e, reason } of failed) {
    const assumed = drafts.filter((d) => d.inferred.length);
    const d = e.kind === 'platform' ? nearestDraft(e, assumed, 40) : undefined;
    if (d) d.osmIds.push(e.osmId);
    else leave(e, reason);
  }

  const stops: BusStop[] = [];
  const ids = new Set<string>();
  const hasBay = createBays(data, city, compiled);
  const shelters = new Map(elements.map((e) => [e.osmId, e.shelter]));
  for (const { name, pos, snap, osmIds, inferred } of drafts) {
    const { road, lane, positionM, point, heading } = snap;
    osmIds.sort((a, b) => a - b);
    let id = `bs:${osmIds[0]}`;
    if (ids.has(id)) id += 'b';
    ids.add(id);
    const layby = hasBay(snap);
    const tags = osmIds.map((osmId) => shelters.get(osmId));
    const shelter = tags.includes('yes') ? true : tags.includes('no') ? false : undefined;
    stops.push({
      id,
      name,
      pos,
      point,
      heading,
      lane,
      road,
      at: {
        kind: 'road',
        roadId: compiled.roads[road]!.id,
        lane: compiled.lanes[lane]!.lane,
        positionM,
      },
      bay: layby ? { kind: 'layby', lengthM: busStopRules.bayLengthM } : { kind: 'lane' },
      ...(shelter === undefined ? {} : { shelter }),
      place: -1,
      opposite: null,
      osmIds,
      inferred: layby ? [...inferred, 'bayLength'] : inferred,
    });
  }
  stops.sort((a, b) => a.osmIds[0]! - b.osmIds[0]! || (a.id < b.id ? -1 : 1));
  const places = stopPlaces(stops);
  const used = new Set(stops.flatMap((s) => s.osmIds));
  unused.sort((a, b) => a.osmId - b.osmId);
  return {
    mapped: elements.length,
    stops,
    places,
    unused: unused.filter((u, i) => !used.has(u.osmId) && u.osmId !== unused[i - 1]?.osmId),
  };
}

/** A stop on the inner road of a junction group, or with the tail of a standing bus in the group:
 * it would block the group's signal. */
export function inJunctionGroup(
  { road, at }: Pick<BusStop, 'road' | 'at'>,
  compiled: CompiledCity,
): boolean {
  const { group, from } = compiled.roads[road]!;
  return (
    group !== undefined ||
    (at.positionM < busStopRules.clearStartM && compiled.nodes[from]!.group !== undefined)
  );
}

/** Writes the extract's bus stops into the city's plan, the unused elements with their reason.
 * `compiled` is the city's. Call it last: the ids follow every other id. */
export function importBusStops(city: City, data: OsmData, compiled: CompiledCity): void {
  const reading = readBusStops(data, city, compiled);
  const stops: OperationsPlan['stops'] = {};
  const add = (stop: Omit<TransitStopSpec, 'id'>) => {
    const id = allocateId(city, 'sp');
    stops[id] = { id, ...stop };
  };
  for (const stop of reading.stops) {
    const { name, at, pos, bay, shelter, osmIds, inferred } = stop;
    const refused = inJunctionGroup(stop, compiled);
    add({
      name,
      at: refused ? { kind: 'unused', pos, reason: 'junction_group' } : at,
      bay: refused ? { kind: 'lane' } : bay,
      ...(shelter === undefined ? {} : { shelter }),
      osmIds,
      provenance: { source: 'osm', ...(inferred.length && !refused ? { inferred } : {}) },
    });
  }
  for (const { osmId, name, pos, reason } of reading.unused)
    add({
      name,
      at: { kind: 'unused', pos, reason },
      bay: { kind: 'lane' },
      osmIds: [osmId],
      provenance: { source: 'osm' },
    });
  if (Object.keys(stops).length)
    city.transit = { stops, lines: {}, vehicleTypes: {}, depots: {}, source: 'imported' };
}

/** The roads a bus can drive between in both directions, over the roads beyond the map's gateways
 * too; in a city without gateways, the largest such set. */
function mainNetwork(compiled: CompiledCity): Set<number> {
  const may = compiled.lanes.map((lane) => {
    const rule = compiled.roads[lane.road]!.access[bus];
    return lane.allowed.includes('bus') && (rule === 'yes' || rule === 'destination');
  });
  const next = compiled.roads.map(() => new Set<number>());
  const prior = compiled.roads.map(() => new Set<number>());
  for (const m of compiled.movements) {
    if (m.neverGreen || !may[m.fromLane] || !may[m.toLane]) continue;
    const from = compiled.lanes[m.fromLane]!.road;
    const to = compiled.lanes[m.toLane]!.road;
    next[from]!.add(to);
    prior[to]!.add(from);
  }
  // The roads beyond the map: a bus that leaves by one gateway may come back by another.
  const beyond = compiled.roads.length;
  next.push(new Set());
  prior.push(new Set());
  for (const c of compiled.connectors) {
    if (compiled.places[c.place]?.kind !== 'gateway' || !may[c.lane]) continue;
    const road = compiled.lanes[c.lane]!.road;
    if (c.direction !== 'out') {
      next[road]!.add(beyond);
      prior[beyond]!.add(road);
    }
    if (c.direction !== 'in') {
      next[beyond]!.add(road);
      prior[road]!.add(beyond);
    }
  }
  const both = (road: number) => {
    const back = reach(road, prior);
    return new Set([...reach(road, next)].filter((r) => back.has(r)));
  };
  const reach = (from: number, edges: Set<number>[]) => {
    const seen = new Set([from]);
    for (const road of seen) for (const to of edges[road]!) seen.add(to);
    return seen;
  };
  const open = both(beyond);
  if (open.size > 1) return open;
  let best = new Set<number>();
  const done = new Set<number>();
  for (let road = 0; road < compiled.roads.length; road++) {
    if (done.has(road) || !compiled.roads[road]!.lanes.some((lane) => may[lane])) continue;
    const set = both(road);
    for (const r of set) done.add(r);
    if (set.size > best.size) best = set;
  }
  return best;
}

/** Pairs stops that face each other and groups stops into places; writes `opposite` and `place`. */
export function stopPlaces(stops: BusStop[]): StopPlace[] {
  const parent = stops.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const join = (a: number, b: number) => {
    const x = find(a);
    const y = find(b);
    parent[Math.max(x, y)] = Math.min(x, y);
  };
  const pairs: { a: number; b: number; away: number; named: boolean }[] = [];
  for (let a = 0; a < stops.length; a++)
    for (let b = a + 1; b < stops.length; b++) {
      const s = stops[a]!;
      const t = stops[b]!;
      const away = distance(s.point, t.point);
      const named = same(s.name, t.name);
      if (named && away <= busStopRules.placeReachM) join(a, b);
      const reach = named ? busStopRules.placeReachM : busStopRules.oppositeReachM;
      if (away <= reach && dot(s.heading, t.heading) < -0.5) pairs.push({ a, b, away, named });
    }
  pairs.sort((p, q) => +q.named - +p.named || p.away - q.away || p.a - q.a || p.b - q.b);
  for (const { a, b } of pairs) {
    const s = stops[a]!;
    const t = stops[b]!;
    if (s.opposite || t.opposite) continue;
    s.opposite = t.id;
    t.opposite = s.id;
    join(a, b);
  }
  const index = new Map<number, number>();
  const places: StopPlace[] = [];
  stops.forEach((s, i) => {
    const root = find(i);
    if (!index.has(root)) {
      index.set(root, places.length);
      places.push({ name: s.name, pos: s.point, stops: [] });
    }
    s.place = index.get(root)!;
    places[s.place]!.stops.push(i);
  });
  for (const place of places) {
    const own = place.stops.map((i) => stops[i]!);
    const count = (name: string) => own.filter((s) => s.name === name).length;
    place.name = own
      .map((s) => s.name)
      .sort((a, b) => count(b) - count(a) || (a < b ? -1 : a > b ? 1 : 0))[0]!;
    place.pos = centre(own.map((s) => s.point));
  }
  return places;
}
