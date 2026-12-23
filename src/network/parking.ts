import { nearestOnPolyline, pointAtDistance, polylineLength } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import { SIMPLIFY_M } from './simplify';
import {
  allocateId,
  vehicleClasses,
  type City,
  type ParkingFacility,
  type Place,
  type VehicleClass,
  type TripRequest,
} from '../schema';
import type { CConnector, CLane, CLot, CompiledCity, CParking, Diagnostic } from './types';
import { compileStrip, pairedRoads, type StripLayout } from './strips';
import { parkingEgress } from './parking-egress';
import { STALL_LINK_M } from './lot-paths';
import { isLaneDrop } from './lane-drop';

/** TASK-267: a parking entry at a lane's end stays valid when a later compile measures the lane
 * a few ulps shorter (York's lot 1346647913 on Bootham Row, left-hand: 30.03074235393875 m
 * snapped against 30.03074235393865 m). It is compiled at the end. */
const LANE_END_TOLERANCE_M = 1e-6;
/** TASK-523: a place compiled by detail has simplified lanes, a little
 * shorter (up to a centimetre) than the lines its entries were placed on. */
const endTolerance = (compiled: CompiledCity) =>
  compiled.detail ? SIMPLIFY_M : LANE_END_TOLERANCE_M;

/** Source aisle permissions also apply to the fitted off-street leg at a mapped mouth. */
export function parkingConnectorPermitted(
  compiled: CompiledCity,
  connector: number,
  vehicleClass: VehicleClass,
  purpose: TripRequest['purpose'] | undefined,
  direction: 'in' | 'out',
): boolean {
  const c = compiled.connectors[connector];
  const records =
    c &&
    compiled.parking[c.parking ?? -1]?.source.mappedPortals?.filter((p) => p.connectorId === c.id);
  if (!records?.length) return true;
  const kind = vehicleClasses.indexOf(vehicleClass);
  return records.some((p) => {
    if (p.direction !== direction) return false;
    const road = compiled.roads[compiled.index.road.get(p.aisleRoadId)!];
    if (!road || !road.lanes.some((i) => compiled.lanes[i]!.allowed.includes(vehicleClass)))
      return false;
    return (
      road.access[kind] !== 'no' && (road.access[kind] !== 'delivery' || purpose === 'delivery')
    );
  });
}

/** Used by import and the editor; compile uses a copy for legacy files and pure fixtures. */
export function addImplicitGarages(city: City, carShare = 1): void {
  // The facilities by owner, in their order, read once (each place scanned them all: A2's 611k
  // facilities and 90k places kept the compile busy for hours).
  const byPlace = new Map<string | null, ParkingFacility[]>();
  for (const f of Object.values(city.parking ?? {})) {
    const list = byPlace.get(f.placeId);
    if (list) list.push(f);
    else byPlace.set(f.placeId, [f]);
  }
  for (const place of Object.values(city.places).sort((a, b) => a.id.localeCompare(b.id))) {
    if (place.kind === 'gateway' || !(place.population || place.jobs)) continue;
    const own = byPlace.get(place.id) ?? [];
    const total = Math.max(1, Math.ceil(place.population * carShare), place.jobs);
    // A block place aggregates several buildings: one mapped garage does not describe the
    // unmapped parking of all the other buildings. Preserve mapped slots and infer the rest.
    if (
      own.length &&
      (!place.provenance.inferred?.includes('blockAggregation') ||
        (place.provenance.osmIds?.length ?? 0) < 2 ||
        own.some((f) => f.provenance.inferred?.includes('implicitGarage')))
    )
      continue;
    const capacity = total - own.reduce((sum, f) => sum + f.capacity, 0);
    if (capacity <= 0) continue;
    const id = allocateId(city, 'pk');
    (city.parking ??= {})[id] = {
      id,
      kind: 'garage',
      name: place.name,
      placeId: place.id,
      access: 'private',
      capacity,
      connectors: place.connectors,
      shape: place.shape,
      provenance: { source: 'generated', inferred: ['implicitGarage', 'capacity', 'access'] },
    };
  }
}

/** Appended after garages and generated geometry, retaining every existing connector index.
 * Traffic cells, phase 4: `strips` holds roadside facilities' layouts worked out elsewhere (none
 * where the road has no curb lane for them). */
export function compileVisibleParking(
  city: City,
  compiled: CompiledCity,
  centroid: (shape: Place['shape']) => Vec2 | null,
  strips?: ReadonlyMap<string, StripLayout | null>,
): void {
  // TASK-523: looked up once, not per facility.
  const paired = pairedRoads(city);
  const lots = new Map<string, NonNullable<CompiledCity['lots']>[number]>();
  for (const lot of compiled.lots ?? []) if (!lots.has(lot.id)) lots.set(lot.id, lot);
  for (const source of Object.values(city.parking ?? {}).sort((a, b) => a.id.localeCompare(b.id))) {
    if (source.kind === 'garage') continue;
    const lot = lots.get(source.id);
    const strip = source.strip;
    const road = strip && compiled.roads[compiled.index.road.get(strip.roadId)!];
    const firstLane = road && compiled.lanes[road.lanes[0]!]!;
    const center = source.shape
      ? centroid(source.shape)
      : strip?.ring
        ? centroid({ kind: 'polygon', ring: strip.ring })
        : firstLane && strip
          ? pointAtDistance(firstLane.polyline, firstLane.cumulative, (strip.fromM + strip.toM) / 2)
          : null;
    if (!center) continue;
    const place = source.placeId === null ? -1 : (compiled.index.place.get(source.placeId) ?? -1);
    const facility: CParking = {
      idx: compiled.parking.length,
      id: source.id,
      kind: source.kind,
      name: source.name,
      capacity: source.kind === 'lot' ? (lot?.stallCount ?? 0) : source.capacity,
      access: source.access,
      place,
      centroid: center,
      connectorsIn: [],
      connectorsOut: [],
      occupancyAtStart: source.occupancyAtStart ?? null,
      residents: place === -1 ? 0 : city.places[source.placeId!]!.population,
      source,
      spaces: [],
    };
    compiled.parking.push(facility);
    compiled.index.parking.set(facility.id, facility.idx);
    const connector = (lane: number, positionM: number, id: string) => {
      const idx = compiled.connectors.length;
      compiled.connectors.push({
        idx,
        id,
        lane,
        positionM,
        place,
        parking: facility.idx,
        direction: 'both',
        throughputPerMin: 30,
      });
      compiled.index.connector.set(id, idx);
      compiled.lanes[lane]!.connectors.push(idx);
      facility.connectorsIn.push(idx);
      facility.connectorsOut.push(idx);
      return idx;
    };
    if (source.kind === 'roadside' && strip) {
      const given = strips?.get(source.id);
      if (given === undefined) compileStrip(city, compiled, facility, paired);
      else compileStrip(city, compiled, facility, paired, given ?? undefined);
      for (const [localIdx, idx] of facility.spaces!.entries()) {
        const space = compiled.parkingSpaces![idx]!;
        space.connector = connector(space.lane, space.positionM, `c:${source.id}:${localIdx}`);
      }
    } else if (source.kind === 'lot' && lot) {
      const lanes = lotCarLanes(city, compiled, source);
      const entries = lotEntrances(city, compiled, source, lot, lanes).map((e) => {
        const idx = connector(e.lane, e.positionM, e.id);
        compiled.connectors[idx]!.direction = e.direction;
        compiled.connectors[idx]!.throughputPerMin = e.throughputPerMin;
        if (e.direction === 'out')
          facility.connectorsIn = facility.connectorsIn.filter((i) => i !== idx);
        if (e.direction === 'in')
          facility.connectorsOut = facility.connectorsOut.filter((i) => i !== idx);
        return idx;
      });
      const entry = compiled.connectors[entries[0]!];
      if (!entry) continue;
      for (const [lotStall, stall] of lot.stalls.entries()) {
        const candidate = !source.provenance.inferred?.includes('driveway')
          ? lanes
              .map((lane) => ({ lane, hit: nearestOnPolyline(lane.polyline, stall.position) }))
              .sort((a, b) => a.hit.away - b.hit.away || a.lane.idx - b.lane.idx)[0]
          : undefined;
        const lane = candidate?.lane.idx ?? entry.lane,
          positionM = candidate?.hit.along ?? entry.positionM;
        const idx = (compiled.parkingSpaces ??= []).length;
        const c = entry.idx;
        compiled.parkingSpaces.push({
          lotStall,
          idx,
          parking: facility.idx,
          lane,
          positionM,
          position: stall.position,
          heading: stall.heading,
          widthM: stall.widthM,
          lengthM: stall.lengthM,
          connector: c,
          layout: stall.layout ?? 'perpendicular',
          manoeuvre: true,
        });
        facility.spaces!.push(idx);
      }
      facility.capacity = facility.spaces!.length;
    }
  }
}

/** A lot's aisle lanes that cars may drive. */
function lotCarLanes(city: City, compiled: CompiledCity, source: ParkingFacility): CLane[] {
  return (source.aisles ?? []).flatMap((id) => {
    const r = compiled.roads[compiled.index.road.get(id)!];
    return (
      r?.lanes
        .map((i) => compiled.lanes[i]!)
        .filter(
          (l) =>
            l.allowed.includes('car') &&
            !['no', 'delivery'].includes(
              city.roads[id]!.access?.car ?? city.roads[id]!.access?.all ?? 'yes',
            ),
        ) ?? []
    );
  });
}

/** A lot's connectors as `compileVisibleParking` makes them, in order: its mapped entries on
 * lanes that exist; without any, its aisles' entries (`lanes`: `lotCarLanes`). Traffic cells,
 * phase 4: also what a worker's lot circulation takes for them (`network/cell-parking.ts`). */
export function lotEntrances(
  city: City,
  compiled: CompiledCity,
  source: ParkingFacility,
  lot: CLot,
  lanes = lotCarLanes(city, compiled, source),
): Pick<CConnector, 'id' | 'lane' | 'positionM' | 'direction' | 'throughputPerMin'>[] {
  const entries = source.connectors.flatMap((entry) => {
    const r = compiled.roads[compiled.index.road.get(entry.roadId)!];
    const l = r && compiled.lanes[r.lanes[entry.lane]!];
    return l
      ? [
          {
            id: entry.id,
            lane: l.idx,
            positionM: Math.min(entry.positionM, l.lengthM),
            direction: entry.direction,
            throughputPerMin: entry.throughputPerMin,
          },
        ]
      : [];
  });
  // Mapped aisles stay in the vehicle network, but parking search ends at their entry.
  // A hand-drawn standalone aisle uses its first stall access as its local portal.
  if (!entries.length)
    for (const lane of lanes) {
      const r = city.roads[compiled.roads[lane.road]!.id]!;
      const start = source.entries?.includes(r.from) || !source.entries?.length;
      const end = source.entries?.includes(r.to);
      if (!start && !end) continue;
      if (source.provenance.source === 'osm' && !source.entries?.length) continue;
      entries.push({
        id: `c:${source.id}:entry:${lane.id}`,
        lane: lane.idx,
        positionM:
          !source.entries?.length && lot.stalls.length
            ? Math.min(
                ...lot.stalls.map(
                  (s) => nearestOnPolyline(lane.polyline, s.access ?? s.position).along,
                ),
              )
            : start
              ? 0
              : lane.lengthM,
        direction: 'both',
        throughputPerMin: 30,
      });
    }
  return entries;
}

export function compileParking(
  city: City,
  compiled: CompiledCity,
  diagnostics: Diagnostic[],
  centroid: (shape: Place['shape']) => Vec2 | null,
): void {
  const inferred = { ...city, parking: { ...city.parking } };
  addImplicitGarages(inferred);
  // TASK-523: the facilities by owner, read once (each implicit garage scanned them all).
  let owned: Map<string | null, ParkingFacility[]> | undefined;
  const byPlace = () => {
    if (owned) return owned;
    owned = new Map();
    for (const f of Object.values(inferred.parking ?? {})) {
      const list = owned.get(f.placeId);
      if (list) list.push(f);
      else owned.set(f.placeId, [f]);
    }
    return owned;
  };
  for (const source of Object.values(inferred.parking ?? {}).sort((a, b) =>
    a.id.localeCompare(b.id),
  )) {
    const place = source.placeId === null ? -1 : compiled.index.place.get(source.placeId);
    const error = (message: string) =>
      diagnostics.push({ severity: 'error', code: 'parking_invalid', refs: [source.id], message });
    if (place === undefined) {
      error(`Parking ${source.id} names unknown place ${source.placeId}`);
      continue;
    }
    if (!Number.isInteger(source.capacity) || source.capacity < 0) {
      error(`Parking ${source.id} needs a nonnegative slot count`);
      continue;
    }
    const mappedKeys = new Set<string>();
    for (const portal of source.mappedPortals ?? []) {
      const key = `${portal.connectorId}:${portal.direction}`;
      const entry = source.connectors.find((c) => c.id === portal.connectorId);
      const road = city.roads[portal.aisleRoadId];
      const street = entry && city.roads[entry.roadId];
      const node = city.nodes[portal.nodeId];
      const lane =
        entry && compiled.lanes[compiled.index.lane.get(`${entry.roadId}#${entry.lane}`)!];
      if (
        source.kind !== 'lot' ||
        mappedKeys.has(key) ||
        !entry ||
        !road ||
        !source.aisles?.includes(road.id) ||
        !node ||
        !street ||
        !lane ||
        (street.layer ?? 0) !== (road.layer ?? 0) ||
        nearestOnPolyline(street.centerline, node.pos).away > 1 ||
        Math.abs(nearestOnPolyline(lane.polyline, node.pos).along - entry.positionM) > 1 ||
        (portal.direction === 'in' ? road.from : road.to) !== portal.nodeId ||
        (entry.direction !== 'both' && entry.direction !== portal.direction)
      )
        error(
          `Mapped parking portal ${portal.connectorId} needs its own connector and a matching directed aisle mouth`,
        );
      mappedKeys.add(key);
    }
    if (source.kind !== 'garage') {
      if (source.kind === 'roadside') {
        const strip = source.strip,
          road = strip && city.roads[strip.roadId];
        if (
          !strip ||
          !road ||
          strip.fromM < 0 ||
          strip.toM <= strip.fromM ||
          strip.toM > polylineLength(road.centerline) + 1e-6
        )
          error(`Parking ${source.id} needs an existing road and a positive strip run within it`);
      }
      for (const entry of source.connectors) {
        const road = compiled.roads[compiled.index.road.get(entry.roadId)!];
        const lane = road && compiled.lanes[road.lanes[entry.lane]!];
        if (
          !lane ||
          entry.positionM < 0 ||
          entry.positionM > lane.lengthM + endTolerance(compiled) ||
          entry.throughputPerMin <= 0
        )
          error(`Parking entry ${entry.id} has an invalid road, lane, position or throughput`);
      }
      continue;
    }
    const implicit = source.provenance.inferred?.includes('implicitGarage');
    const entries =
      implicit && place !== -1 ? city.places[source.placeId!]!.connectors : source.connectors;
    const shape = source.shape;
    const first = entries[0];
    const lane =
      first &&
      compiled.lanes[
        compiled.roads[compiled.index.road.get(first.roadId)!]?.lanes[first.lane] ?? -1
      ];
    const center = shape
      ? centroid(shape)
      : place !== -1
        ? compiled.places[place]!.centroid
        : lane
          ? pointAtDistance(lane.polyline, lane.cumulative, first!.positionM)
          : null;
    if (!center) {
      error(`Parking ${source.id} needs a nondegenerate shape, owner place or entry position`);
      continue;
    }
    const facility: CParking = {
      idx: compiled.parking.length,
      id: source.id,
      kind: source.kind,
      name: source.name,
      // An inferred capacity follows its place's current residents and jobs, less the place's
      // other garages, so the nameplate holds the initial stock after the place is edited
      // (owner, 2026-11-08).
      capacity:
        implicit && source.provenance.inferred!.includes('capacity') && place !== -1
          ? Math.max(
              source.capacity,
              Math.max(
                city.places[source.placeId!]!.population,
                city.places[source.placeId!]!.jobs,
              ) -
                (byPlace().get(source.placeId!) ?? [])
                  .filter((f) => f.id !== source.id)
                  .reduce((sum, f) => sum + f.capacity, 0),
            )
          : source.capacity,
      access: source.access,
      place,
      centroid: center,
      connectorsIn: [],
      connectorsOut: [],
      occupancyAtStart: source.occupancyAtStart ?? null,
      residents: place === -1 ? 0 : city.places[source.placeId!]!.population,
      source,
    };
    compiled.parking.push(facility);
    compiled.index.parking.set(facility.id, facility.idx);
    for (const entry of entries) {
      const road = compiled.roads[compiled.index.road.get(entry.roadId)!];
      const lane = road && compiled.lanes[road.lanes[entry.lane]!];
      if (
        !lane ||
        entry.positionM < 0 ||
        entry.positionM > lane.lengthM + endTolerance(compiled) ||
        entry.throughputPerMin <= 0
      ) {
        error(`Parking entry ${entry.id} has an invalid road, lane, position or throughput`);
        continue;
      }
      const existing = compiled.index.connector.get(entry.id);
      const idx = existing ?? compiled.connectors.length;
      if (existing === undefined) {
        compiled.connectors.push({
          ...entry,
          idx,
          lane: lane.idx,
          positionM: Math.min(entry.positionM, lane.lengthM),
          place,
          parking: facility.idx,
        });
        compiled.index.connector.set(entry.id, idx);
        lane.connectors.push(idx);
      } else if (!implicit || compiled.connectors[idx]!.parking !== undefined) {
        error(`Parking entry ${entry.id} duplicates another connector`);
        continue;
      } else compiled.connectors[idx]!.parking = facility.idx;
      if (entry.direction !== 'out') facility.connectorsIn.push(idx);
      if (entry.direction !== 'in') facility.connectorsOut.push(idx);
    }
  }
}

/**
 * TASK-152: a lot bay whose access point lies in the band of a vehicle-graph lane that carries
 * one of its own exits (a mapped aisle road, or a street a generated row adjoins) leaves into
 * that lane at its own station, by the kerbside departure rule, and then drives the lane as a
 * lane vehicle. Without this its drive-out ran inside the exit lane band, with no pose clear of
 * it, as a motion lane traffic cannot see. The lane must lead
 * by legal movements to the public network; on a two-way aisle whose near lane does not, the bay
 * leaves into the opposite lane of the same physical aisle (TASK-149's clear bay manoeuvre).
 * A one-way lane is never reversed. Departure connectors are appended, so every existing
 * connector keeps its index, and belong to no entry list: lot admission is unchanged.
 */
const lotIndex = new WeakMap<CLot[], Map<string, CLot>>();
/** TASK-523: a compiled lot by its facility's id (the first, as `find`), from a map kept per
 * lot list; Lübeck's region searched thousands of lots per bay. */
export function lotOf(compiled: CompiledCity, id: string): CLot | undefined {
  const lots = compiled.lots;
  if (!lots) return undefined;
  let byId = lotIndex.get(lots);
  if (!byId || byId.size > lots.length || !byId.has(id)) {
    byId = new Map();
    for (const lot of lots) if (!byId.has(lot.id)) byId.set(lot.id, lot);
    lotIndex.set(lots, byId);
  }
  return byId.get(id);
}

export function compileBayDepartures(compiled: CompiledCity): void {
  // A car departure's legal reach, by the access-zone rules routing uses, at the default
  // lane-change distance (as the compile diagnostics use it).
  const { latestDeparture } = parkingEgress(compiled, 30);
  const added: { space: number; lane: number; positionM: number; id: string }[] = [];
  for (const f of compiled.parking) {
    const lot = f.kind === 'lot' ? lotOf(compiled, f.id) : undefined;
    const graph = lot?.circulation;
    if (!lot || !graph) continue;
    const candidates = [
      ...new Set([
        ...lot.aisles.flatMap(
          (id) => compiled.roads[compiled.index.road.get(id) ?? -1]?.lanes ?? [],
        ),
        ...[...f.connectorsIn, ...f.connectorsOut].map((c) => compiled.connectors[c]!.lane),
      ]),
    ].filter((lane) => compiled.lanes[lane]!.allowed.includes('car'));
    const aisleLanes = aisleCarLanes(compiled, lot);
    for (const idx of f.spaces ?? []) {
      const space = compiled.parkingSpaces![idx]!,
        stall = lot.stalls[space.lotStall!]!;
      if (graph.unreachable.includes(space.lotStall!)) continue;
      const access = stall.access ?? stall.position;
      const hits = candidates
        .map((lane) => ({ lane, hit: nearestOnPolyline(compiled.lanes[lane]!.polyline, access) }))
        .sort((a, b) => a.hit.away - b.hit.away || a.lane - b.lane);
      // Only where one of the bay's own exits lies on that lane: its drive-out would run
      // inside the exit lane's band, with no pose clear of it (TASK-150's census).
      const exits = bayExits(compiled, idx);
      const exitLanes = new Set(exits.map((e) => e.lane));
      const near = hits.find(({ lane }) => exitLanes.has(lane));
      const inBand = (h: (typeof hits)[number] | undefined) =>
        !!h && h.hit.away <= compiled.lanes[h.lane]!.widthM / 2;
      // TASK-156: a bay on an aisle lane that does not carry its exits (Munich pk:2050, on the
      // dead-end half of its two-way aisle) leaves into the lane beside it when that lane passes
      // its exits. TASK-164: passing one is enough (Munich pk:2056, whose aisle lanes reach the
      // west exits but not mapped exit c:10872 onto r:669); the simulation keeps offering each
      // exit the departure misses (`departureMisses`), so no car loses a mapped way out.
      const own = inBand(near) ? near : hits.find(({ lane }) => aisleLanes.has(lane));
      if (!own || !inBand(own)) continue;
      const group = compiled.roads[compiled.lanes[own.lane]!.road]!.streetGroupId;
      const choice = hits.find(
        ({ lane, hit }) =>
          (lane === own.lane ||
            (group !== null &&
              compiled.roads[compiled.lanes[lane]!.road]!.streetGroupId === group &&
              hit.away <= STALL_LINK_M)) &&
          latestDeparture(lane) + 1e-9 >= hit.along &&
          (own === near ||
            exits.some((exit) => passes(compiled, lane, hit.along, exit, aisleLanes))),
      );
      if (choice)
        added.push({
          space: idx,
          lane: choice.lane,
          positionM: choice.hit.along,
          id: `c:${f.id}:depart:${space.lotStall}`,
        });
    }
  }
  for (const { space, lane, positionM, id } of added) {
    const idx = compiled.connectors.length,
      facility = compiled.parking[compiled.parkingSpaces![space]!.parking]!;
    compiled.connectors.push({
      idx,
      id,
      lane,
      positionM,
      place: facility.place,
      parking: facility.idx,
      direction: 'out',
      throughputPerMin: 30,
    });
    compiled.index.connector.set(id, idx);
    compiled.lanes[lane]!.connectors.push(idx);
    compiled.parkingSpaces![space]!.departure = idx;
  }
}

/** A lot's car aisle lanes. */
function aisleCarLanes(compiled: CompiledCity, lot: NonNullable<CompiledCity['lots']>[number]) {
  return new Set(
    lot.aisles
      .flatMap((id) => compiled.roads[compiled.index.road.get(id) ?? -1]?.lanes ?? [])
      .filter((lane) => compiled.lanes[lane]!.allowed.includes('car')),
  );
}

/** A lot bay's exits: its lot's outbound connectors whose circulation reaches its stall. */
function bayExits(compiled: CompiledCity, space: number) {
  const s = compiled.parkingSpaces![space]!,
    f = compiled.parking[s.parking]!,
    graph = lotOf(compiled, f.id)!.circulation!,
    node = graph.stallNodes[s.lotStall!]!;
  return graph.entries
    .filter(
      (e) =>
        e.direction !== 'in' &&
        f.connectorsOut.includes(e.connector) &&
        Number.isFinite(e.distances[node]),
    )
    .map((e) => compiled.connectors[e.connector]!);
}

/** TASK-164: the exits of a bay with a departure that the departure does not drive past, which
 * the bay keeps as lot exits (Munich pk:2056's c:10872 onto r:669, beyond a dead-end aisle). */
export function departureMisses(compiled: CompiledCity, space: number): number[] {
  const s = compiled.parkingSpaces![space]!,
    departure = compiled.connectors[s.departure!]!,
    lot = lotOf(compiled, compiled.parking[s.parking]!.id)!;
  const within = aisleCarLanes(compiled, lot);
  return bayExits(compiled, space)
    .filter((exit) => !passes(compiled, departure.lane, departure.positionM, exit, within))
    .map((exit) => exit.idx);
}

/** A lane vehicle leaving `lane` at `positionM` drives past `exit` by legal movements and lane
 * changes on the lot's aisle lanes and the exit's own lane (the same way out, not a detour),
 * so every route from the exit is open to it. */
function passes(
  compiled: CompiledCity,
  lane: number,
  positionM: number,
  exit: CompiledCity['connectors'][number],
  within: Set<number>,
) {
  const changeM = 30;
  const entry = new Map([[lane, positionM]]);
  const queue = [lane];
  for (let head = 0; head < queue.length; head++) {
    const at = queue[head]!,
      from = compiled.lanes[at]!,
      station = entry.get(at)!;
    if (at === exit.lane)
      return station <= exit.positionM + 1e-9 || (from.left === -1 && from.right === -1);
    const next: [number, number][] = from.out
      .map((i) => compiled.movements[i]!)
      .filter((m) => !m.neverGreen && !isLaneDrop(compiled, m))
      .map((m) => [m.toLane, 0]);
    for (const side of [from.left, from.right])
      if (side !== -1 && station + changeM <= Math.min(from.lengthM, compiled.lanes[side]!.lengthM))
        next.push([side, station + changeM]);
    for (const [to, enterM] of next)
      if ((within.has(to) || to === exit.lane) && enterM < (entry.get(to) ?? Infinity)) {
        entry.set(to, enterM);
        queue.push(to);
      }
  }
  return false;
}
