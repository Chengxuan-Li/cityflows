import { areaD, booleanOpD, ClipType, FillRule } from 'clipper2-ts';
import Flatbush from 'flatbush';
import {
  nearestOnPolyline,
  pointInPolygon,
  polylineCrossings,
  prepareRing,
  ringsOverlap,
} from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import { compileWithoutWalk, type CompiledCity, type Diagnostic } from '../../network';
import { lotTurnaroundPad, lotTurnaroundPath } from '../../network/lot-turnaround';
import {
  allocateId,
  vehicleClasses,
  type City,
  type Node,
  type ParkingFacility,
} from '../../schema';
import { clip, polygonSources } from './buildings';
import { clipPart, type Bounds } from './clip';
import type { OsmData, OsmTags } from './parse';
import { createRoads, roadSpecs } from './roads';
import { junctions, splitWay } from './split';
import { addMappedLotPortals, joinLotAisles } from './lot-junctions';
import { matchParkingEntrances, type ParkingFootprint } from './parking';
import { connectCarExits, parkingEntranceConnector } from './places';

export const surfaceLot = (tag: OsmTags) =>
  tag.amenity === 'parking' &&
  (tag.parking === 'surface' || (!tag.parking && (!tag.building || tag.building === 'no')));

/** Infer a turnaround only at the mapped end of a two-way aisle with a clear turning pad. */
export function addLotTurnarounds(city: City, data: OsmData, net: CompiledCity): void {
  if (!net.lots?.length) return;
  const incident = net.nodes.map(() => [] as number[]);
  for (const { idx, from, to } of net.roads) {
    incident[from]!.push(idx);
    incident[to]!.push(idx);
  }
  const sources = new Set(data.node.map((node) => node.id));
  const restricted = new Set(
    data.relation
      .filter(({ tag }) => tag.type === 'restriction')
      .flatMap(({ member }) =>
        member.filter((m) => m.role === 'via' && m.type === 'node').map((m) => m.ref),
      ),
  );
  const portals = new Set(
    Object.values(city.parking ?? {}).flatMap((lot) => [
      ...(lot.entries ?? []),
      ...(lot.mappedPortals ?? []).map((p) => p.nodeId),
    ]),
  );
  for (const lot of net.lots) {
    const source = city.parking![lot.id];
    if (source?.shape?.kind !== 'polygon') continue;
    const aisles = new Set(lot.aisles);
    const obstacles = [...(source.exclusions ?? []), ...lot.stalls.map((stall) => stall.corners)];
    const nearby = boxIndex(obstacles.map(boxOfPoints));
    for (const id of aisles) {
      const road = net.roads[net.index.road.get(id)!]!;
      const end = net.nodes[road.to]!;
      const node = city.nodes[end.id]!;
      if (
        road.lanes.length !== 1 ||
        !road.streetGroupId ||
        node.control !== 'uncontrolled' ||
        node.turnRules.length ||
        portals.has(node.id) ||
        !node.provenance.osmIds?.some((osm) => sources.has(osm)) ||
        node.provenance.osmIds.some((osm) => restricted.has(osm))
      )
        continue;
      if (incident[end.idx]!.length !== 2) continue;
      const [a, b] = incident[end.idx]!;
      const reverse = net.roads[a === road.idx ? b! : a!]!;
      if (
        !aisles.has(reverse.id) ||
        road.streetGroupId !== reverse.streetGroupId ||
        reverse.from !== road.to ||
        reverse.to !== road.from ||
        reverse.lanes.length !== 1 ||
        [road, reverse].some((r) => r.access[0] === 'no' || r.access[0] === 'delivery')
      )
        continue;
      const from = net.lanes[road.lanes[0]!]!,
        to = net.lanes[reverse.lanes[0]!]!;
      if (!from.allowed.includes('car') || !to.allowed.includes('car')) continue;
      const line = lotTurnaroundPath(from, to);
      if (!line) continue;
      const pad = lotTurnaroundPad(line);
      const overlaps = (type: ClipType, polygon: Vec2[]) =>
        booleanOpD(type, pad, [polygon], FillRule.EvenOdd, 3).length > 0;
      if (
        overlaps(ClipType.Difference, source.shape.ring) ||
        nearby(boxOfPoints(pad.flat()), 0.01).some((i) =>
          overlaps(ClipType.Intersection, obstacles[i]!),
        )
      )
        continue;
      node.turnRules.push({
        from: road.id,
        to: reverse.id,
        allowed: true,
        provenance: { source: 'osm', inferred: ['lotTurnaround'] },
      });
    }
  }
}

/** Append after the public-road and place import so their IDs and inferred attributes stay stable. */
type Box = { minX: number; minY: number; maxX: number; maxY: number };
const boxOfPoints = (points: readonly Vec2[]): Box => {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
};
/** TASK-523: the indices of `boxes` meeting a box (bounds included), ascending, so a filter
 * over them keeps a scan's order. */
function boxIndex(boxes: readonly Box[]) {
  const index = new Flatbush(Math.max(1, boxes.length));
  for (const b of boxes) index.add(b.minX, b.minY, b.maxX, b.maxY);
  if (!boxes.length) index.add(Infinity, Infinity, Infinity, Infinity);
  index.finish();
  return (b: Box, padM = 0): number[] =>
    boxes.length
      ? index
          .search(b.minX - padM, b.minY - padM, b.maxX + padM, b.maxY + padM)
          .sort((x, y) => x - y)
      : [];
}

export function addLots(
  city: City,
  data: OsmData,
  positions: Map<number, Vec2>,
  bounds: Bounds,
  diagnostics: Diagnostic[],
  {
    sources = polygonSources(data, surfaceLot),
    includeAisles = true,
    compiled,
    garageFootprints,
  }: {
    sources?: ReturnType<typeof polygonSources>;
    includeAisles?: boolean;
    compiled?: CompiledCity;
    garageFootprints?: ReadonlyMap<string, ParkingFootprint>;
  } = {},
) {
  const close = (ring: Vec2[]) => [...ring, ring[0]!];
  const shapes = sources.flatMap((source) => {
    const rings = source.rings.flatMap(({ role, ids }) => {
      const points = ids.slice(0, -1).map((id) => positions.get(id));
      if (!points.every((p): p is Vec2 => !!p)) return [];
      const ring = clip(points, bounds);
      return ring.length >= 3 && Math.abs(areaD(ring)) >= 4 ? [{ role, ring }] : [];
    });
    return rings
      .filter((r) => r.role === 'outer')
      .map(({ ring }) => ({
        ...source,
        ring,
        holes: rings
          .filter((r) => r.role === 'inner' && pointInPolygon(r.ring[0]!, close(ring)))
          .map((r) => r.ring),
      }));
  });
  const footprints = new Map(garageFootprints);
  const buildings = (
    shapes.length ? polygonSources(data, (tag) => !!tag.building && tag.building !== 'no') : []
  ).flatMap((source) =>
    source.rings
      .filter((r) => r.role === 'outer')
      .flatMap(({ ids }) => {
        const ring = ids.slice(0, -1).map((id) => positions.get(id));
        return ring.every((p): p is Vec2 => !!p) ? [ring] : [];
      }),
  );
  // TASK-523: places and buildings a lot may touch, found by box; places by name too.
  const placeList = Object.values(city.places);
  const polygonPlaces = placeList.flatMap((place, i) =>
    place.shape.kind === 'polygon' ? [{ i, box: boxOfPoints(close(place.shape.ring)) }] : [],
  );
  const placesNear = boxIndex(polygonPlaces.map((p) => p.box));
  const placesNamed = new Map<string, number[]>();
  placeList.forEach((place, i) => {
    const key = place.name.toLocaleLowerCase();
    const list = placesNamed.get(key);
    if (list) list.push(i);
    else placesNamed.set(key, [i]);
  });
  const buildingsNear = boxIndex(buildings.map((b) => boxOfPoints(close(b))));
  const lots = shapes.map(({ id: osmId, tag, ring, holes }) => {
    const id = allocateId(city, 'pk');
    const capacity = /^\d+$/.test(tag.capacity ?? '') ? Number(tag.capacity) : undefined;
    const boundary = close(ring),
      prepared = prepareRing(boundary);
    const touches = (other: Vec2[]) => {
      const otherBoundary = close(other),
        candidate = prepareRing(otherBoundary);
      const a = prepared.box,
        b = candidate.box;
      if (a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY) return false;
      return (
        ringsOverlap(prepared, candidate, 0) ||
        polylineCrossings(boundary, otherBoundary).length > 0
      );
    };
    const nearby = new Set([
      ...(tag.name ? (placesNamed.get(tag.name.toLocaleLowerCase()) ?? []) : []),
      ...placesNear(prepared.box).map((k) => polygonPlaces[k]!.i),
    ]);
    const matches = [...nearby]
      .sort((a, b) => a - b)
      .map((i) => placeList[i]!)
      .filter(
        (place) =>
          (tag.name && place.name.toLocaleLowerCase() === tag.name.toLocaleLowerCase()) ||
          (place.shape.kind === 'polygon' && touches(place.shape.ring)),
      );
    const parkingPlace = matches.find(
      (place) => place.kind === 'parking' && place.provenance.osmIds?.includes(osmId),
    );
    const lot: ParkingFacility = {
      id,
      kind: 'lot',
      name: tag.name ?? null,
      capacity: capacity ?? 0,
      access:
        tag.access === 'customers'
          ? 'customers'
          : tag.access === undefined || ['yes', 'permissive', 'designated'].includes(tag.access)
            ? 'public'
            : 'private',
      placeId: parkingPlace?.id ?? (matches.length === 1 ? matches[0]!.id : null),
      shape: { kind: 'polygon', ring },
      connectors: [],
      aisles: [],
      entries: [],
      exclusions: [
        ...holes,
        ...buildingsNear(prepared.box)
          .map((i) => buildings[i]!)
          .filter(touches),
      ],
      provenance: {
        source: 'osm',
        osmIds: [osmId],
        inferred: capacity === undefined ? ['capacity'] : [],
      },
    };
    (city.parking ??= {})[id] = lot;
    footprints.set(id, { rings: [ring], holes, parking: 'surface' });
    return lot;
  });
  const entrances =
    garageFootprints &&
    matchParkingEntrances(city, data, positions, bounds, footprints, diagnostics);
  if (!lots.length) return { entrances };
  const lotsNear = boxIndex(
    lots.map((lot) => boxOfPoints(lot.shape?.kind === 'polygon' ? close(lot.shape.ring) : [])),
  );
  /** The lots whose box meets the line's, in order: the only ones `touchesLot` can accept. */
  const lotsBy = (line: Vec2[]) => lotsNear(boxOfPoints(line)).map((i) => lots[i]!);
  const touchesLot = (line: Vec2[], lot: ParkingFacility) =>
    lot.shape?.kind === 'polygon' &&
    (line.some((p) =>
      pointInPolygon(p, lot.shape!.kind === 'polygon' ? close(lot.shape!.ring) : []),
    ) ||
      polylineCrossings(line, close(lot.shape.ring)).length > 0);
  const ways = data.way.filter(
    (way) =>
      includeAisles &&
      way.tag.highway === 'service' &&
      way.tag.service === 'parking_aisle' &&
      way.nd.every((id) => positions.has(id)) &&
      ((line) => lotsBy(line).some((lot) => touchesLot(line, lot)))(
        way.nd.map((id) => positions.get(id)!),
      ),
  );
  const publicRoads = Object.values(city.roads);
  const publicNodes = new Set(Object.keys(city.nodes));
  const nodes = new Map<number, Node>();
  for (const node of Object.values(city.nodes))
    for (const osmId of node.provenance.osmIds ?? []) nodes.set(osmId, node);
  const splits = junctions(ways, [...nodes.keys()]);
  const getNode = (osmId: number, pos: Vec2) => {
    let node = nodes.get(osmId);
    if (node) return node;
    const id = allocateId(city, 'n');
    node = {
      id,
      pos,
      layer: 0,
      control: 'uncontrolled',
      minorRoads: [],
      turnRules: [],
      signal: null,
      provenance: { source: 'osm', osmIds: [osmId], inferred: [] },
    };
    nodes.set(osmId, node);
    city.nodes[id] = node;
    return node;
  };
  for (const way of ways) {
    let segment = 0;
    for (const ids of splitWay(
      way.nd.filter((id, i) => id !== way.nd[i - 1]),
      splits,
    )) {
      const points = ids.map((osmId) => ({
        key: String(osmId),
        osmId,
        pos: positions.get(osmId)!,
      }));
      for (const part of clipPart(points, bounds, `aisle/${way.id}/${segment}`, new Set())) {
        // TASK-198: an aisle the polygon ring cuts would end inside the lot; it is not kept.
        if (bounds.ring && (part.cutStart || part.cutEnd)) continue;
        const line = part.points.map((p) => p.pos);
        const owners = lotsBy(line).filter((lot) => touchesLot(line, lot));
        if (!owners.length) continue;
        const first = part.points[0]!,
          last = part.points.at(-1)!;
        const from = getNode(first.osmId ?? -city.nextId, first.pos);
        const to = getNode(last.osmId ?? -city.nextId, last.pos);
        if (from.id === to.id) continue;
        // Consolidation may have moved a shared public node; the aisle follows that endpoint.
        part.points[0] = { ...first, pos: from.pos };
        part.points[part.points.length - 1] = { ...last, pos: to.pos };
        const specs = roadSpecs(way, 'service', diagnostics).map((spec) => {
          const access = { ...spec.access };
          if (!access.all || access.all === 'yes') access.all = 'destination';
          for (const kind of vehicleClasses)
            if (access[kind] === 'yes') access[kind] = 'destination';
          return {
            ...spec,
            access,
            speedLimitMps: 10 / 3.6,
            provenance: {
              ...spec.provenance,
              inferred: [
                ...spec.provenance.inferred.filter((k) => k !== 'speedLimitMps'),
                'lotAccess',
              ],
            },
          };
        });
        const roads = createRoads(city, way, 'service', specs, part, segment++, from.id, to.id);
        for (const lot of owners) lot.aisles!.push(...roads.map((r) => r.road.id));
      }
    }
  }
  const aisleIds = new Set(lots.flatMap((lot) => lot.aisles!));
  // A new mouth can consume a short road's existing connector. Keep that mapped access
  // disconnected and diagnose it rather than moving an unrelated place or its demand.
  const attached =
    compiled && !includeAisles ? { ok: true as const, compiled } : compileWithoutWalk(city);
  if (!attached.ok) {
    const blocked = new Set(
      attached.diagnostics
        .filter((d) => d.code === 'connector_invalid')
        .flatMap((d) => d.refs)
        .filter((id) => city.roads[id])
        .flatMap((id) => {
          const road = city.roads[id]!;
          return [road.from, road.to].filter(
            (node) =>
              publicNodes.has(node) &&
              [...aisleIds].some(
                (id) => city.roads[id]!.from === node || city.roads[id]!.to === node,
              ),
          );
        }),
    );
    for (const old of blocked) {
      const id = allocateId(city, 'n');
      city.nodes[id] = {
        ...structuredClone(city.nodes[old]!),
        id,
        control: 'uncontrolled',
        minorRoads: [],
        turnRules: [],
        signal: null,
        provenance: { source: 'osm', inferred: ['unreachableLotEntry'] },
      };
      for (const aisle of aisleIds) {
        const road = city.roads[aisle]!;
        if (road.from === old) road.from = id;
        if (road.to === old) road.to = id;
      }
      diagnostics.push({
        severity: 'warning',
        code: 'parking_entry_unreachable',
        refs: [old, id],
        message: `Mapped lot entry at ${old} cannot fit without consuming an existing place connector; entry left unreachable`,
      });
    }
  }
  // Entry reachability propagates through the mapped aisle network, including one-way direction.
  const withAisles = attached.ok ? attached : compileWithoutWalk(city);
  if (!withAisles.ok) return { entrances };
  const unreachable: ParkingFacility[] = [];
  let snapEntrance: ReturnType<typeof parkingEntranceConnector> | undefined;
  // TASK-523: the public roads at each node, the drivable aisles leaving each node, and the
  // compiled lanes by box, found once rather than per lot.
  const publicAt = new Map<string, typeof publicRoads>();
  for (const road of publicRoads)
    for (const id of road.from === road.to ? [road.from] : [road.from, road.to]) {
      const list = publicAt.get(id);
      if (list) list.push(road);
      else publicAt.set(id, [road]);
    }
  const aislesFrom = new Map<string, string[]>();
  for (const id of aisleIds) {
    const road = city.roads[id]!;
    if (['no', 'delivery'].includes(road.access?.car ?? road.access?.all ?? 'yes')) continue;
    const list = aislesFrom.get(road.from);
    if (list) list.push(id);
    else aislesFrom.set(road.from, [id]);
  }
  const laneBoxes = withAisles.compiled.lanes.map((lane) => boxOfPoints(lane.polyline));
  const lanesNear = boxIndex(laneBoxes);
  for (const lot of lots) {
    const aisleNodes = new Set(
      lot.aisles!.flatMap((id) => [city.roads[id]!.from, city.roads[id]!.to]),
    );
    lot.entries = [...aisleNodes]
      .filter((id) =>
        (publicAt.get(id) ?? []).some(
          (road) => !['no', 'private', 'delivery'].includes(road.access?.all ?? 'yes'),
        ),
      )
      .sort();
    // The drivable aisles reached from the entries, one-way direction included (the closure a
    // repeated sweep over every aisle found).
    const reachable = new Set(lot.entries);
    const traversed = new Set<string>();
    const queue = [...lot.entries];
    while (queue.length)
      for (const id of aislesFrom.get(queue.pop()!) ?? []) {
        traversed.add(id);
        const to = city.roads[id]!.to;
        if (!reachable.has(to)) {
          reachable.add(to);
          queue.push(to);
        }
      }
    if (!lot.aisles!.some((id) => traversed.has(id))) {
      const ring = lot.shape!.kind === 'polygon' ? close(lot.shape!.ring) : [];
      const box = (points: Vec2[]) => ({
        minX: Math.min(...points.map((p) => p.x)),
        minY: Math.min(...points.map((p) => p.y)),
        maxX: Math.max(...points.map((p) => p.x)),
        maxY: Math.max(...points.map((p) => p.y)),
      });
      const near = box(ring);
      const candidates = (
        ring.length
          ? lanesNear(near, 30).map((i) => withAisles.compiled.lanes[i]!)
          : withAisles.compiled.lanes
      )
        .flatMap((lane) => {
          const road = city.roads[withAisles.compiled.roads[lane.road]!.id]!;
          // Every candidate measure below is a distance between the ring and the lane, so a lane
          // whose box lies over 30 m from the ring's box cannot come within 30 m.
          if (ring.length) {
            const own = laneBoxes[lane.idx]!;
            if (
              own.minX > near.maxX + 30 ||
              own.maxX < near.minX - 30 ||
              own.minY > near.maxY + 30 ||
              own.maxY < near.minY - 30
            )
              return [];
          }
          if (
            aisleIds.has(road.id) ||
            !lane.allowed.includes('car') ||
            ['no', 'delivery'].includes(road.access?.car ?? road.access?.all ?? 'yes')
          )
            return [];
          let best = ring
            .map((p) => nearestOnPolyline(lane.polyline, p))
            .sort((a, b) => a.away - b.away)[0];
          for (const p of lane.polyline) {
            const hit = nearestOnPolyline(ring, p);
            if (best && hit.away < best.away)
              best = { ...nearestOnPolyline(lane.polyline, p), away: hit.away };
            if (pointInPolygon(p, ring)) best = { ...nearestOnPolyline(lane.polyline, p), away: 0 };
          }
          const crossing = polylineCrossings(lane.polyline, ring)[0];
          if (crossing) best = { ...nearestOnPolyline(lane.polyline, crossing.point), away: 0 };
          if (!best || best.away > 30) return [];
          return [{ lane, road, hit: best }];
        })
        .sort((a, b) => a.hit.away - b.hit.away || a.lane.idx - b.lane.idx);
      const nearest = candidates[0];
      if (nearest) {
        lot.connectors.push({
          id: allocateId(city, 'c'),
          roadId: nearest.road.id,
          lane: nearest.lane.lane,
          positionM: Math.max(0, Math.min(nearest.lane.lengthM, nearest.hit.along)),
          direction: 'both',
          throughputPerMin: 30,
        });
        lot.provenance.inferred!.push('driveway');
      } else {
        const mapped = entrances?.get(lot);
        if (mapped?.length) {
          snapEntrance ??= parkingEntranceConnector(city, withAisles.compiled);
          const usable = mapped.filter((entry) => snapEntrance!(entry, aisleIds));
          if (
            usable.some((entry) => entry.direction !== 'out') &&
            usable.some((entry) => entry.direction !== 'in')
          )
            continue;
        }
        unreachable.push(lot);
        diagnostics.push({
          severity: 'warning',
          code: 'parking_unreachable',
          refs: [lot.id],
          message: `Lot ${lot.name ?? lot.id} has no reachable aisle or permitted road within 30 m; left out`,
        });
      }
    }
  }
  // TASK-281: a lot no car reaches has no stall a car can use, only stalls drawn without a path
  // and a facility without an exit (Lübeck's Am Güterbahnhof, whose road the polygon prunes). It
  // is left out with the aisles only it owns; its place stays. TASK-207 curated three such lots
  // out of Freiburg by id.
  if (!unreachable.length) return { compiled: withAisles.compiled, entrances };
  const kept = new Set(lots.filter((lot) => !unreachable.includes(lot)).flatMap((l) => l.aisles!));
  const removed = new Set(unreachable.flatMap((lot) => lot.aisles!).filter((id) => !kept.has(id)));
  for (const lot of unreachable) delete city.parking![lot.id];
  if (!removed.size) return { compiled: withAisles.compiled, entrances };
  const ends = [...removed].flatMap((id) => [city.roads[id]!.from, city.roads[id]!.to]);
  for (const id of removed) delete city.roads[id];
  const used = new Set(Object.values(city.roads).flatMap((road) => [road.from, road.to]));
  for (const id of ends) if (!used.has(id)) delete city.nodes[id];
  for (const node of Object.values(city.nodes)) {
    node.turnRules = node.turnRules.filter((r) => !removed.has(r.from) && !removed.has(r.to));
    node.minorRoads = node.minorRoads.filter((id) => !removed.has(id));
  }
  const result = compileWithoutWalk(city);
  return { compiled: result.ok ? result.compiled : undefined, entrances };
}

/** Apply source-proven joins last, so parking access cannot renumber unrelated walk/rail data. */
export function restoreLotJunctions(
  city: City,
  data: OsmData,
  positions: Map<number, Vec2>,
  bounds: Bounds,
  diagnostics: Diagnostic[],
  compiled: CompiledCity,
): CompiledCity | undefined {
  return restoreJoins(city, data, positions, bounds, diagnostics, compiled, false)?.compiled;
}

/** TASK-432 (sprint group C): a car-park aisle meets a street only at a junction (an access or
 * a mouth), and a carriageway is never drawn through another without one. After every other
 * import, the airside's included, so that no id moves: an aisle crossing a street at a node of
 * both ways, or ending on it off its smoothed vertex, is split there and joined to a plain service
 * road; across any other street it ends at the kerb on each side, through mapped portals. */
export function restoreLotCrossings(
  city: City,
  data: OsmData,
  positions: Map<number, Vec2>,
  bounds: Bounds,
  diagnostics: Diagnostic[],
  compiled: CompiledCity,
) {
  const result = restoreJoins(city, data, positions, bounds, diagnostics, compiled, true);
  if (result?.cut.length)
    addMappedLotPortals(city, data, diagnostics, result.compiled, new Set(result.cut));
}

function restoreJoins(
  city: City,
  data: OsmData,
  positions: Map<number, Vec2>,
  bounds: Bounds,
  diagnostics: Diagnostic[],
  compiled: CompiledCity,
  late: boolean,
) {
  const lots = Object.values(city.parking ?? {}).filter((lot) => lot.kind === 'lot');
  const aisleIds = new Set(lots.flatMap((lot) => lot.aisles ?? []));
  const holes = new Map(
    polygonSources(data, surfaceLot).map((source) => [
      source.id,
      source.rings.flatMap(({ role, ids }) => {
        if (role !== 'inner') return [];
        const points = ids.slice(0, -1).map((id) => positions.get(id));
        if (!points.every((p): p is Vec2 => p !== undefined)) return [];
        const ring = clip(points, bounds);
        return ring.length >= 3 ? [ring] : [];
      }),
    ]),
  );
  const result = joinLotAisles(
    city,
    data,
    positions,
    Object.values(city.roads).filter((r) => !aisleIds.has(r.id)),
    lots.flatMap((lot) =>
      (lot.aisles ?? []).map((id) => ({
        id,
        holes: holes.get(lot.provenance.osmIds?.[0] ?? -1) ?? [],
      })),
    ),
    diagnostics,
    compiled,
    late,
  );
  if (!result) return;
  const joined = new Set(result.nodes);
  // A late join replaces the mapped portals the end had at the street's kerb, and its notes.
  if (late)
    for (const lot of lots) {
      const dropped = new Set(
        (lot.mappedPortals ?? []).filter((p) => joined.has(p.nodeId)).map((p) => p.connectorId),
      );
      if (!dropped.size) continue;
      lot.mappedPortals = lot.mappedPortals!.filter((p) => !joined.has(p.nodeId));
      lot.connectors = lot.connectors.filter((c) => !dropped.has(c.id));
    }
  if (late)
    for (let i = diagnostics.length - 1; i >= 0; i--)
      if (
        ['parking_entry_unreachable', 'parking_mapped_portal'].includes(diagnostics[i]!.code) &&
        joined.has(diagnostics[i]!.refs[0]!)
      )
        diagnostics.splice(i, 1);
  const affected: ParkingFacility[] = [];
  const previous = new Map<string, ParkingFacility['connectors']>();
  for (const lot of lots) {
    const roads = (lot.aisles ?? [])
      .map((id) => city.roads[id]!)
      .filter((road) => joined.has(road.from) || joined.has(road.to));
    if (!roads.length) continue;
    affected.push(lot);
    previous.set(lot.id, lot.connectors);
    lot.entries = [
      ...new Set([
        ...(lot.entries ?? []),
        ...roads.flatMap((r) => [r.from, r.to].filter((id) => joined.has(id))),
      ]),
    ].sort();
    lot.connectors = [];
    lot.provenance.inferred = lot.provenance.inferred?.filter((value) => value !== 'driveway');
  }
  connectCarExits(city, result.compiled, undefined, new Set(affected.map((lot) => lot.id)));
  for (const lot of affected) {
    const retained = previous.get(lot.id)!;
    const used = new Set<string>();
    for (const connector of lot.connectors) {
      const old = retained.find(
        (c) =>
          !used.has(c.id) &&
          c.roadId === connector.roadId &&
          c.lane === connector.lane &&
          Math.abs(c.positionM - connector.positionM) < 1e-6,
      );
      if (!old) continue;
      connector.id = old.id;
      connector.direction = old.direction === connector.direction ? old.direction : 'both';
      connector.throughputPerMin = old.throughputPerMin;
      used.add(old.id);
    }
    lot.connectors.push(...retained.filter((c) => !used.has(c.id)));
    // A late join is the lot's way in for the aisles leaving it and its way out for those
    // arriving there. Exits from the aisles' ends give only the first; a one-way aisle that ends
    // at the join (where its portal stood, Heathrow's long-stay rows) otherwise leads nowhere.
    if (!late) continue;
    for (const road of (lot.aisles ?? []).map((id) => city.roads[id]!)) {
      const compiledRoad = result.compiled.roads[result.compiled.index.road.get(road.id)!];
      if (!joined.has(road.to) || !compiledRoad) continue;
      for (const idx of compiledRoad.lanes) {
        const lane = result.compiled.lanes[idx]!;
        if (
          !lane.allowed.includes('car') ||
          lot.connectors.some(
            (c) =>
              c.roadId === road.id &&
              c.lane === lane.lane &&
              c.direction !== 'in' &&
              lane.lengthM - c.positionM < 1e-6,
          )
        )
          continue;
        lot.connectors.push({
          id: allocateId(city, 'c'),
          roadId: road.id,
          lane: lane.lane,
          positionM: lane.lengthM,
          direction: 'out',
          throughputPerMin: 30,
        });
      }
    }
  }
  return result;
}
