import type { CompiledCity } from '../network';
import { createGraphCache } from '../routing/graph';
import { vehicleClasses, type VehicleClass } from '../schema';
import { parkingConnectorPermitted } from '../network/parking';
import { zoneThresholds, type LaneStations } from '../network/parking-egress';
import { roadBasis } from '../network/road-basis';

const graphFor = createGraphCache();
const cache = new WeakMap<CompiledCity, Map<string, ReturnType<typeof derive>>>();
const reachability = new WeakMap<CompiledCity, Map<string, LaneStations>>();

/** Derived once per compile/class: reach the circulation core legal from the origin's access zone.
 * TASK-523: by the road basis, kept when the walk detail moves. */
export function parkingEgress(
  given: CompiledCity,
  changeDistanceM: number,
  vehicleClass: VehicleClass = 'car',
  delivery = false,
) {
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
  const kind = vehicleClasses.indexOf(vehicleClass),
    graph = graphFor(city, null);
  let shared = reachability.get(city);
  if (!shared) reachability.set(city, (shared = new Map()));
  const outgoing = graph.outgoing.map((moves) => moves.map((i) => city.movements[i]!.toLane));
  const incoming = city.lanes.map((): number[] => []);
  for (let from = 0; from < outgoing.length; from++)
    for (const to of outgoing[from]!) incoming[to]!.push(from);
  // TASK-523: each zone's thresholds grow from the base's (`zoneThresholds`), not afresh.
  const { latest } = zoneThresholds(
    city,
    outgoing,
    incoming,
    vehicleClass,
    delivery,
    changeDistanceM,
    shared,
  );
  const connectors = Uint8Array.from(city.connectors, (c) => {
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
  const facilities = Uint8Array.from(city.parking, (f) =>
    Number(f.connectorsOut.some((c) => connectors[c])),
  );
  const lots = city.parking.map((f) =>
    f.kind === 'lot' ? city.lots!.find((l) => l.id === f.id)!.circulation! : undefined,
  );
  const spaces = Uint8Array.from(city.parkingSpaces ?? [], (s) => {
    const facility = city.parking[s.parking]!;
    if (facility.kind !== 'lot') return connectors[s.connector]!;
    if (s.departure !== undefined) return connectors[s.departure]!;
    const lot = lots[facility.idx]!;
    return Number(
      lot.entries.some(
        (e) =>
          facility.connectorsOut.includes(e.connector) &&
          e.direction !== 'in' &&
          connectors[e.connector] &&
          Number.isFinite(e.distances[lot.stallNodes[s.lotStall!]!]),
      ),
    );
  });
  return { connectors, facilities, spaces };
}
