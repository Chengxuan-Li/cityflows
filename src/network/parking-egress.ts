import type { CompiledCity } from './types';
import { isLaneDrop } from './lane-drop';
import { vehicleClasses, type VehicleClass } from '../schema';
import { lotOf, parkingConnectorPermitted } from './parking';
import { zoneReach } from './zones';
import { zoneCoreDelta } from './zone-delta';
import { roadBasis } from './road-basis';

/** TASK-523: set to compute every zone from scratch as well and fail on any difference. */
const checkDeltas = typeof process !== 'undefined' && !!process.env?.CITYFLOWS_EGRESS_CHECK;
const baseIds = new WeakMap<CompiledCity, Map<string, number>>();

const cache = new WeakMap<CompiledCity, Map<string, ReturnType<typeof derive>>>();
const reachability = new WeakMap<CompiledCity, Map<string, LaneStations>>();

/** A station on each lane (`latest(zone)`): a whole array, or the base's but for a few lanes. A
 * zone's thresholds differ from the base's on the lanes its few restricted lanes lead into, so a
 * place with thousands of zones keeps those lanes alone, not an array of every lane per zone (on
 * the joined A2 region, 886,096 lanes, 7 MB a zone, built and kept for each). */
export interface LaneStations {
  at(lane: number): number;
}
const denseStations = (stations: Float64Array): LaneStations => ({ at: (lane) => stations[lane]! });
const sparseStations = (base: Float64Array, lanes: Map<number, number>): LaneStations => ({
  at: (lane) => lanes.get(lane) ?? base[lane]!,
});

/** TASK-523: drops what `parkingEgress` keeps for `city` (240 MB of lane arrays on the Lübeck
 * region); a later call derives it again, the same. */
export function forgetParkingEgress(given: CompiledCity): void {
  const city = roadBasis(given);
  cache.delete(city);
  reachability.delete(city);
  baseIds.delete(city);
}

/**
 * The circulation core a car must reach to leave, or come from to arrive: the largest strongly
 * connected part of the `allowed` lanes, by movements (a lane needing a change is not itself a
 * core seed). TASK-351: when the public network splits inside the map (Zurich: Kloten and the
 * airport landside meet only on private and no-access airport roads), every other strongly
 * connected part that a map entry feeds and a map exit drains, by movements and lane changes,
 * joins it: the roads go on beyond the map. A part with no way in or no way out stays apart.
 */
export function circulationCore(
  city: CompiledCity,
  outgoing: number[][],
  incoming: number[][],
  allowed: ArrayLike<boolean | number>,
) {
  // Iterative Kosaraju.
  const seen = new Uint8Array(city.lanes.length),
    order: number[] = [];
  for (const lane of city.lanes) {
    if (!allowed[lane.idx] || seen[lane.idx]) continue;
    const stack = [lane.idx];
    while (stack.length) {
      const at = stack.pop()!;
      if (at < 0) {
        order.push(~at);
        continue;
      }
      if (seen[at]) continue;
      seen[at] = 1;
      stack.push(~at);
      for (const to of outgoing[at]!) if (allowed[to] && !seen[to]) stack.push(to);
    }
  }
  seen.fill(0);
  const components: number[][] = [];
  for (const at of order.reverse()) {
    if (seen[at]) continue;
    const component: number[] = [],
      stack = [at];
    seen[at] = 1;
    while (stack.length) {
      const to = stack.pop()!;
      component.push(to);
      for (const from of incoming[to]!)
        if (allowed[from] && !seen[from]) {
          seen[from] = 1;
          stack.push(from);
        }
    }
    components.push(component);
  }
  const largest = components.reduce((a, c) => Math.max(a, c.length), 0);
  const exits: number[] = [],
    entries: number[] = [];
  for (const place of city.places)
    if (place.kind === 'gateway') {
      for (const c of place.connectorsIn) exits.push(city.connectors[c]!.lane);
      for (const c of place.connectorsOut) entries.push(city.connectors[c]!.lane);
    }
  const reach = (seeds: number[], edges: number[][]) => {
    const reached = new Uint8Array(city.lanes.length),
      queue: number[] = [];
    const visit = (lane: number) => {
      if (lane === -1 || !allowed[lane] || reached[lane]) return;
      reached[lane] = 1;
      queue.push(lane);
    };
    seeds.forEach(visit);
    for (let head = 0; head < queue.length; head++) {
      const at = queue[head]!;
      edges[at]!.forEach(visit);
      visit(city.lanes[at]!.left);
      visit(city.lanes[at]!.right);
    }
    return reached;
  };
  const drained = reach(exits, incoming),
    fed = reach(entries, outgoing);
  return components
    .filter(
      (c) => c.length === largest || (c.length > 1 && drained[c[0]!] === 1 && fed[c[0]!] === 1),
    )
    .flat();
}

/**
 * TASK-523: the latest stations on each lane from which a car of `vehicleClass` still reaches the
 * circulation core legal from an access zone (`latest(zone)`), grown for each zone from the
 * lanes every such car may use (`zoneCoreDelta`); shared by the compiler and the engine, each with
 * its own movement graph (`outgoing`, `incoming`) and cache (`shared`).
 */
export function zoneThresholds(
  city: CompiledCity,
  outgoing: number[][],
  incoming: number[][],
  vehicleClass: VehicleClass,
  delivery: boolean,
  changeDistanceM: number,
  shared: Map<string, LaneStations>,
) {
  const kind = vehicleClasses.indexOf(vehicleClass);
  const coreFor = (allowed: ArrayLike<boolean | number>) =>
    circulationCore(city, outgoing, incoming, allowed);

  const allowedFor = (zone: number, near = zoneReach(city, kind)[zone] ?? []) =>
    city.lanes.map((lane) => {
      if (!lane.allowed.includes(vehicleClass)) return false;
      const road = city.roads[lane.road]!,
        access = road.access[kind];
      return (
        access === 'yes' ||
        (access === 'delivery' && delivery) ||
        ((access === 'private' || access === 'destination') && near.includes(road.zone[kind]!))
      );
    });
  // TASK-523: a zone's lanes are the base (lanes every such car may use) and the restricted
  // lanes of the zones it reaches; its core and thresholds grow from the base's (`zoneCoreDelta`).
  const baseAllowed = new Uint8Array(city.lanes.length);
  const restrictedLanes = new Map<number, number[]>();
  for (const lane of city.lanes) {
    if (!lane.allowed.includes(vehicleClass)) continue;
    const road = city.roads[lane.road]!,
      access = road.access[kind];
    if (access === 'yes' || (access === 'delivery' && delivery)) baseAllowed[lane.idx] = 1;
    else if (access === 'private' || access === 'destination') {
      const list = restrictedLanes.get(road.zone[kind]!);
      if (list) list.push(lane.idx);
      else restrictedLanes.set(road.zone[kind]!, [lane.idx]);
    }
  }
  const zoneLanes = (zone: number) =>
    (zoneReach(city, kind)[zone] ?? [])
      .flatMap((z) => restrictedLanes.get(z) ?? [])
      .sort((x, y) => x - y);
  let ids = baseIds.get(city);
  if (!ids) baseIds.set(city, (ids = new Map()));
  const baseString = baseAllowed.join('');
  const baseId = ids.get(baseString) ?? ids.size;
  ids.set(baseString, baseId);
  let deltas: ReturnType<typeof zoneCoreDelta> | undefined;
  const zoneDelta = (lanes: readonly number[]) =>
    (deltas ??= zoneCoreDelta(city, outgoing, incoming, baseAllowed)).delta(lanes);
  const same = (a: Float64Array, b: Float64Array, what: string) => {
    for (let i = 0; i < a.length; i++)
      if (!Object.is(a[i], b[i])) throw new Error(`parking egress: ${what} differs at lane ${i}`);
  };

  function latestFrom(allowed: ArrayLike<boolean | number>) {
    const core = coreFor(allowed);
    const result = new Float64Array(city.lanes.length).fill(-Infinity);
    for (const lane of core) result[lane] = city.lanes[lane]!.lengthM;
    return spreadLatest(result, core, allowed);
  }
  function spreadLatest(
    result: Float64Array,
    queue: number[],
    allowed: ArrayLike<boolean | number>,
  ) {
    const extend = (from: number, station: number) => {
      if (station >= 0 && station > result[from]! && allowed[from]) {
        result[from] = station;
        queue.push(from);
      }
    };
    for (let head = 0; head < queue.length; head++) {
      const to = queue[head]!,
        lane = city.lanes[to]!;
      for (const from of incoming[to]!) extend(from, city.lanes[from]!.lengthM);
      for (const from of [lane.left, lane.right])
        if (from !== -1)
          extend(
            from,
            Math.min(result[to]!, lane.lengthM, city.lanes[from]!.lengthM) - changeDistanceM,
          );
    }
    return result;
  }
  let latestBase: Float64Array | undefined, baseStations: LaneStations | undefined;
  // The base's thresholds, grown in place for one zone at a time and put back after: a zone's
  // differ on the lanes the spread reached alone (`sparseStations`).
  let work: Float64Array | undefined;
  const byZone = new Map<number, LaneStations>();
  function latest(zone: number): LaneStations {
    let result = byZone.get(zone);
    if (result) return result;
    const lanes = zoneLanes(zone);
    // Classes/zones with identical permissions have the same movement graph and thresholds.
    const key = `${changeDistanceM}:${baseId}|${lanes.join(',')}`;
    const cached = shared!.get(key);
    if (cached) {
      byZone.set(zone, cached);
      return cached;
    }
    latestBase ??= latestFrom(baseAllowed);
    baseStations ??= denseStations(latestBase);
    let dense: Float64Array | undefined;
    if (!lanes.length) result = baseStations;
    else {
      const d = zoneDelta(lanes);
      if (d.shrunk) result = denseStations((dense = latestFrom(d.allowed)));
      else {
        // The base's thresholds hold in the zone; they grow from its new core lanes and from
        // the lanes whose movements or lane changes now lead into its restricted lanes.
        const grown = (work ??= latestBase.slice());
        const queue: number[] = [];
        for (const lane of d.newCore) {
          grown[lane] = city.lanes[lane]!.lengthM;
          queue.push(lane);
        }
        for (const x of lanes)
          for (const to of [...outgoing[x]!, ...deltas!.sideOf[x]!])
            if (grown[to]! > -Infinity) queue.push(to);
        // Every lane the spread changes enters its queue.
        spreadLatest(grown, queue, d.allowed);
        const changed = new Map<number, number>();
        for (const lane of queue)
          if (!Object.is(grown[lane], latestBase[lane])) {
            changed.set(lane, grown[lane]!);
            grown[lane] = latestBase[lane]!;
          }
        result = changed.size ? sparseStations(latestBase, changed) : baseStations;
        if (checkDeltas) {
          dense = latestBase.slice();
          for (const [lane, station] of changed) dense[lane] = station;
        }
      }
    }
    if (checkDeltas) same(dense ?? latestBase, latestFrom(allowedFor(zone)), `latest(${zone})`);
    byZone.set(zone, result);
    shared!.set(key, result);
    return result;
  }
  return {
    coreFor,
    allowedFor,
    baseAllowed,
    zoneLanes,
    zoneDelta,
    same,
    latest,
    sideOf: () => (deltas ??= zoneCoreDelta(city, outgoing, incoming, baseAllowed)).sideOf,
  };
}

/** Derived once per compile/class: reach the circulation core legal from the origin's access zone. */
export function parkingEgress(
  given: CompiledCity,
  changeDistanceM: number,
  vehicleClass: VehicleClass = 'car',
  delivery = false,
) {
  // TASK-523: by the road basis, kept when the walk detail moves.
  const city = roadBasis(given);
  let entries = cache.get(city);
  if (!entries) cache.set(city, (entries = new Map()));
  const key = `${vehicleClass}:${delivery}:${changeDistanceM}`;
  let result = entries.get(key);
  if (!result) entries.set(key, (result = derive(city, changeDistanceM, vehicleClass, delivery)));
  return result;
}

function derive(
  city: CompiledCity,
  changeDistanceM: number,
  vehicleClass: VehicleClass,
  delivery: boolean,
) {
  const kind = vehicleClasses.indexOf(vehicleClass);
  let shared = reachability.get(city);
  if (!shared) reachability.set(city, (shared = new Map()));
  const outgoing = city.lanes.map((): number[] => []);
  for (const movement of city.movements)
    if (!movement.neverGreen && !isLaneDrop(city, movement))
      outgoing[movement.fromLane]!.push(movement.toLane);
  const incoming = city.lanes.map((): number[] => []);
  for (let from = 0; from < outgoing.length; from++)
    for (const to of outgoing[from]!) incoming[to]!.push(from);
  const zones = zoneThresholds(
    city,
    outgoing,
    incoming,
    vehicleClass,
    delivery,
    changeDistanceM,
    shared,
  );
  const { coreFor, allowedFor, baseAllowed, zoneLanes, zoneDelta, same, latest } = zones;
  // The forward counterpart is used only when placing a new, bidirectional portal.
  const arrivals = new Map<number, Float64Array>();
  function earliestFrom(allowed: ArrayLike<boolean | number>) {
    const queue = coreFor(allowed);
    const first = new Float64Array(city.lanes.length).fill(Infinity);
    for (const lane of queue) first[lane] = 0;
    return spreadEarliest(first, queue, allowed);
  }
  function spreadEarliest(
    first: Float64Array,
    queue: number[],
    allowed: ArrayLike<boolean | number>,
  ) {
    const extend = (to: number, station: number) => {
      if (allowed[to] && station <= city.lanes[to]!.lengthM && station < first[to]!) {
        first[to] = station;
        queue.push(to);
      }
    };
    for (let head = 0; head < queue.length; head++) {
      const from = queue[head]!,
        lane = city.lanes[from]!;
      for (const to of outgoing[from]!) extend(to, 0);
      for (const to of [lane.left, lane.right])
        if (to !== -1 && first[from]! + changeDistanceM <= lane.lengthM)
          extend(to, first[from]! + changeDistanceM);
    }
    return first;
  }
  let earliestBase: Float64Array | undefined;
  function earliestArrival(laneIndex: number) {
    const zone = city.roads[city.lanes[laneIndex]!.road]!.zone[kind]!;
    let first = arrivals.get(zone);
    if (!first) {
      const lanes = zoneLanes(zone);
      earliestBase ??= earliestFrom(baseAllowed);
      if (!lanes.length) first = earliestBase;
      else {
        const d = zoneDelta(lanes);
        if (d.shrunk) first = earliestFrom(d.allowed);
        else {
          first = earliestBase.slice();
          const queue: number[] = [];
          for (const lane of d.newCore) {
            first[lane] = 0;
            queue.push(lane);
          }
          for (const x of lanes)
            for (const from of [...incoming[x]!, ...zones.sideOf()[x]!])
              if (first[from]! < Infinity) queue.push(from);
          spreadEarliest(first, queue, d.allowed);
        }
      }
      if (checkDeltas) same(first, earliestFrom(allowedFor(zone)), `earliestArrival(${zone})`);
      arrivals.set(zone, first);
    }
    return first[laneIndex]!;
  }
  // Lazy, like `spaces`: compile asks for `latestDeparture` before it appends bay departures.
  let connectors: Uint8Array | undefined, facilities: Uint8Array | undefined;
  const connectorExits = () =>
    Uint8Array.from(city.connectors, (c) => {
      const road = city.roads[city.lanes[c.lane]!.road]!;
      return Number(
        parkingConnectorPermitted(
          city,
          c.idx,
          vehicleClass,
          delivery ? 'delivery' : 'private',
          'out',
        ) && latest(road.zone[kind]!).at(c.lane) + 1e-9 >= c.positionM,
      );
    });
  let spaces: Uint8Array | undefined;
  const parkingSpaces = () => {
    const lots = city.parking.map((f) =>
      f.kind === 'lot' ? lotOf(city, f.id)!.circulation! : undefined,
    );
    return Uint8Array.from(city.parkingSpaces ?? [], (s) => {
      const facility = city.parking[s.parking]!;
      if (facility.kind !== 'lot') return result.connectors[s.connector]!;
      if (s.departure !== undefined) return result.connectors[s.departure]!;
      const lot = lots[facility.idx]!;
      return Number(
        lot.entries.some(
          (e) =>
            facility.connectorsOut.includes(e.connector) &&
            e.direction !== 'in' &&
            result.connectors[e.connector] &&
            Number.isFinite(e.distances[lot.stallNodes[s.lotStall!]!]),
        ),
      );
    });
  };
  const latestDeparture = (lane: number) =>
    latest(city.roads[city.lanes[lane]!.road]!.zone[kind]!).at(lane);
  const result = {
    get connectors() {
      return (connectors ??= connectorExits());
    },
    get facilities() {
      return (facilities ??= Uint8Array.from(city.parking, (f) =>
        Number(f.connectorsOut.some((c) => result.connectors[c])),
      ));
    },
    get spaces() {
      return (spaces ??= parkingSpaces());
    },
    latestDeparture,
    earliestArrival,
  };
  return result;
}
