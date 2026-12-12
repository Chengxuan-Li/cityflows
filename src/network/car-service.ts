import { vehicleClasses } from '../schema';
import { isLaneDrop } from './lane-drop';
import { reachableLanes } from './lane-reach';
import type { CompiledCity, CParking, CPlace } from './types';
import { zoneReach } from './zones';

const CLOSED = -2;
const cache = new WeakMap<CompiledCity, ReturnType<typeof derive>>();

/**
 * TASK-155: whether a car trip between two places, at least one of them a gateway, can be
 * served at all. A gateway's component is what its departure lanes reach (or what reaches its
 * arrival lanes), following movements and adjacent-lane changes along legal car lanes: public
 * roads and the trip end's own private/destination zone, entering another zone only to end in
 * it or in a zone on its chain (TASK-294), as the router allows. Lane changes are made as the
 * router makes them (TASK-351), but stations are ignored, so this only rules out trips no route can
 * serve, such as those from a motorway piece the crop cut off.
 * A non-gateway end counts its own connectors and every facility it could park at, where a car
 * arriving there may park and leave again. TASK-283: a trip leaving the person's home is judged by
 * their own car, which stands in a facility the home owns, not by every facility the home could
 * use: a public car park in a pocket behind destination streets made every home look served by
 * the pocket's gateway, and those trips failed `no_route` (TASK-270). The car may stand in any
 * facility the home owns, so each needs a route (Cambridge's block of 1,696 residents owns a
 * garage of 4 that reaches its north-east and one of 1,692 that does not).
 */
export function carService(city: CompiledCity) {
  let service = cache.get(city);
  if (!service) cache.set(city, (service = derive(city)));
  return service;
}

function derive(city: CompiledCity) {
  const car = vehicleClasses.indexOf('car');
  const zone = Int32Array.from(city.lanes, (lane) => {
    const road = city.roads[lane.road]!,
      access = road.access[car];
    if (!lane.allowed.includes('car')) return CLOSED;
    // TASK-294: an open road in a pocket carries the pocket's zone.
    if (access === 'yes') return road.zone[car]!;
    return access === 'private' || access === 'destination' ? road.zone[car]! : CLOSED;
  });
  const zones = zoneReach(city, car);
  // Zones on one chain from the outside: a trip ending in one may use the other (TASK-294).
  const nested = (a: number, b: number) =>
    a === b || zones[a]!.includes(b) || zones[b]!.includes(a);
  const forward = city.lanes.map((): number[] => []);
  const link = (from: number, to: number) => forward[from]!.push(to);
  const moves = city.lanes.map((): number[] => []);
  for (const movement of city.movements)
    if (!movement.neverGreen && !isLaneDrop(city, movement)) {
      link(movement.fromLane, movement.toLane);
      moves[movement.fromLane]!.push(movement.toLane);
    }
  // TASK-351: trips are judged with lane changes as the router makes them (`reachableLanes`, as
  // TASK-286's gateways): Zurich's terminal loop on Flughafenstrasse reaches the rest of the
  // landside only by changes on roads too short for them, and its cars failed `no_route`.
  const routed = city.lanes.map((): number[] => []),
    routedBack = city.lanes.map((): number[] => []);
  const open = city.lanes.map((lane) => zone[lane.idx] !== CLOSED);
  for (const lane of city.lanes) {
    for (const side of [lane.left, lane.right]) if (side !== -1) link(lane.idx, side);
    const endM = Math.max(0, city.roads[lane.road]!.lengthM - 10);
    for (const { lane: from } of reachableLanes(city, open, lane.idx, endM, 30))
      for (const to of [from, ...moves[from]!]) {
        routed[lane.idx]!.push(to);
        routedBack[to]!.push(lane.idx);
      }
  }

  /** The zones a search from `lane` may enter besides the public lanes. */
  const ownZones = (lane: number) => zones[zone[lane]!] ?? [zone[lane]!];
  /** `firstPhase`, if given, sees the lanes reached by public and own-zone lanes, and the own
   * zones, before the search steps into other zones. */
  function reach(
    seeds: number[],
    edges: number[][],
    firstPhase?: (queue: readonly number[], own: ReadonlySet<number>) => void,
  ) {
    const reached = new Uint8Array(city.lanes.length);
    const own = new Set(seeds.flatMap(ownZones));
    const queue: number[] = [];
    for (const lane of seeds)
      if (zone[lane] !== CLOSED && !reached[lane]) {
        reached[lane] = 1;
        queue.push(lane);
      }
    for (let head = 0; head < queue.length; head++)
      for (const next of edges[queue[head]!]!)
        if (!reached[next] && (zone[next] === -1 || own.has(zone[next]!))) {
          reached[next] = 1;
          queue.push(next);
        }
    firstPhase?.(queue, own);
    const zoned: number[] = [];
    for (const at of queue)
      for (const next of edges[at]!)
        if (!reached[next] && zone[next]! >= 0) {
          reached[next] = 1;
          zoned.push(next);
        }
    for (let head = 0; head < zoned.length; head++) {
      const at = zoned[head]!;
      for (const next of edges[at]!)
        if (!reached[next] && zone[next]! >= 0 && nested(zone[next]!, zone[at]!)) {
          reached[next] = 1;
          zoned.push(next);
        }
    }
    return reached;
  }

  const gateway = (place: CPlace) => place.kind === 'gateway';
  const lanes = (connectors: number[]) => connectors.map((idx) => city.connectors[idx]!.lane);
  // Every facility the place's cars could use, as `sim/parking` admits them (own, public, or an
  // unowned lot), without its distance limit: a superset never rules out a servable trip.
  // TASK-523: held as the place's own, those every place may use, and the customer lots only a
  // place other than a home may use, not as a list per place (Lübeck's region: every place listed
  // every public facility, tens of thousands of places by thousands of facilities).
  const own = new Map<number, CParking[]>();
  const common: CParking[] = [],
    customerLots: CParking[] = [];
  for (const f of city.parking) {
    const list = own.get(f.place);
    if (list) list.push(f);
    else own.set(f.place, [f]);
    const owner = city.places[f.place];
    const unownedLot = f.kind === 'lot' && owner?.kind === 'parking' && !owner.events.length;
    if (f.access === 'public' || (unownedLot && f.access !== 'customers')) common.push(f);
    else if (unownedLot) customerLots.push(f);
  }
  const facilitySets = (place: CPlace) => [
    own.get(place.idx) ?? [],
    common,
    place.kind !== 'residential' ? customerLots : [],
  ];
  const sharedSome = new WeakMap<Uint8Array, Map<string, boolean>>();
  /** Whether `reached` holds a lane of the place's connectors or (but for a gateway) of a
   * facility it could use; `way` picks the connectors in or out. */
  const touches = (place: CPlace, way: 'connectorsIn' | 'connectorsOut', reached: Uint8Array) => {
    const hit = (connectors: number[]) => connectors.some((c) => reached[city.connectors[c]!.lane]);
    if (hit(place[way])) return true;
    if (gateway(place)) return false;
    if ((own.get(place.idx) ?? []).some((f) => hit(f[way]))) return true;
    let memo = sharedSome.get(reached);
    if (!memo) sharedSome.set(reached, (memo = new Map()));
    const shared = (name: string, list: CParking[]) => {
      let result = memo.get(name + way);
      if (result === undefined) memo.set(name + way, (result = list.some((f) => hit(f[way]))));
      return result;
    };
    return (
      shared('common', common) ||
      (place.kind !== 'residential' && shared('customers', customerLots))
    );
  };
  const exitLanes = (place: CPlace) =>
    lanes([
      ...place.connectorsOut,
      ...(gateway(place)
        ? []
        : facilitySets(place).flatMap((list) => list.flatMap((f) => f.connectorsOut))),
    ]);
  const entryLanes = (place: CPlace) =>
    lanes([
      ...place.connectorsIn,
      ...(gateway(place)
        ? []
        : facilitySets(place).flatMap((list) => list.flatMap((f) => f.connectorsIn))),
    ]);
  // TASK-283: where a resident's car stands at home: in any facility the home owns with an exit
  // (the engine stocks its cars there), else at its own connectors.
  const homeStands = (place: number) => {
    const owned = (own.get(place) ?? []).filter((f) => f.connectorsOut.length);
    return owned.length
      ? owned.map((f) => lanes(f.connectorsOut))
      : [lanes(city.places[place]!.connectorsOut)];
  };
  // TASK-523: what a car reaches from public lanes (zone -1) is the same from every lane of one
  // strongly connected part of them: a search from lanes all in one part runs once a part, not
  // once a place, facility or lane (the Lübeck region searched its 39,000 lanes for each of
  // 30,000 facilities, and again for each trip's origin). A graph and its reverse have the same
  // parts, so the arrivals' search (`routedBack`) shares the routes' parts.
  const isPublic = (lane: number) => zone[lane] === -1;
  const shared = (edges: number[][], part: Int32Array) => {
    const fromPart = new Map<number, Uint8Array>();
    return (seeds: number[]) => {
      const first = seeds.length ? part[seeds[0]!]! : -1;
      if (first < 0 || seeds.some((lane) => part[lane] !== first)) return reach(seeds, edges);
      let reached = fromPart.get(first);
      if (!reached) fromPart.set(first, (reached = reach(seeds, edges)));
      return reached;
    };
  };
  const routedPart = strongParts(routed, isPublic);
  const reachForward = shared(forward, strongParts(forward, isPublic)),
    reachRouted = shared(routed, routedPart),
    reachRoutedBack = shared(routedBack, routedPart);
  // TASK-523: a place's exits include every facility all places (or all but homes) may use, so
  // each place's search started from thousands of lanes in many parts and ran in full. Those
  // common lanes' own search is made once; where the place's own lanes all lie in its first
  // phase and add no zone, the place's search reaches exactly the same lanes (that phase is
  // closed under the lanes it may enter, and the rest follows from it).
  const bases = new Map<
    boolean,
    { reached: Uint8Array; first: Uint8Array; own: ReadonlySet<number> }
  >();
  const commonBase = (homes: boolean) => {
    let base = bases.get(homes);
    if (!base) {
      const first = new Uint8Array(city.lanes.length);
      let zonesIn: ReadonlySet<number> = new Set();
      const seeds = lanes(
        [...common, ...(homes ? [] : customerLots)].flatMap((f) => f.connectorsOut),
      );
      const reached = reach(seeds, routed, (queue, own) => {
        for (const lane of queue) first[lane] = 1;
        zonesIn = own;
      });
      bases.set(homes, (base = { reached, first, own: zonesIn }));
    }
    return base;
  };
  const reachExits = (place: CPlace) => {
    const base = commonBase(place.kind === 'residential');
    const seeds = lanes([
      ...place.connectorsOut,
      ...(own.get(place.idx) ?? []).flatMap((f) => f.connectorsOut),
    ]);
    if (
      seeds.every(
        (lane) =>
          ownZones(lane).every((z) => base.own.has(z)) &&
          (zone[lane] === CLOSED || base.first[lane]),
      )
    )
      return base.reached;
    return reachRouted(exitLanes(place));
  };
  const departures = new Map<number, Uint8Array>(),
    arrivals = new Map<number, Uint8Array>(),
    onward = new Map<string, Uint8Array>(),
    fromFacility = new Map<number, Uint8Array>(),
    fromLane = new Map<number, Uint8Array>();
  const memo = (map: Map<number, Uint8Array>, place: number, make: () => Uint8Array) => {
    let result = map.get(place);
    if (!result) map.set(place, (result = make()));
    return result;
  };
  return {
    /** Place indices. `fromHome`: the trip leaves the person's home, where their own car
     * stands. */
    served(from: number, to: number, fromHome = false) {
      if (gateway(city.places[from]!)) {
        const reached = memo(departures, from, () => reachRouted(exitLanes(city.places[from]!)));
        return touches(city.places[to]!, 'connectorsIn', reached);
      }
      // TASK-351: when the public network splits inside the map (Zurich: Kloten and the airport
      // landside meet only on airport roads), a car between two places may find no road at all,
      // which the engine fails as `no_route`: it must reach the destination or any facility it
      // could park at, as `reachesParking` judges it there.
      if (!gateway(city.places[to]!)) {
        const reaches = (search: () => Uint8Array, key: string) => {
          let reached = onward.get(key);
          if (!reached) onward.set(key, (reached = search()));
          return touches(city.places[to]!, 'connectorsIn', reached);
        };
        if (fromHome)
          return homeStands(from).every((stand, i) =>
            reaches(() => reachRouted(stand), `${from}:${i}`),
          );
        return reaches(() => reachExits(city.places[from]!), `${from}`);
      }
      const reached = memo(arrivals, to, () => reachRoutedBack(entryLanes(city.places[to]!)));
      if (fromHome) return homeStands(from).every((stand) => stand.some((lane) => reached[lane]));
      return touches(city.places[from]!, 'connectorsOut', reached);
    },
    /** TASK-351: whether a car leaving `facility` can reach the place or a facility it could
     * park at (where the public network splits, a street space near home may not). */
    leaves(facility: number, place: number) {
      let reached = fromFacility.get(facility);
      if (!reached)
        fromFacility.set(
          facility,
          (reached = reachForward(lanes(city.parking[facility]!.connectorsOut))),
        );
      return touches(city.places[place]!, 'connectorsIn', reached);
    },
    /** TASK-351: the `connectors` a car leaving from `lane` can reach (a map exit's connectors
     * in another part of a split network cannot be). */
    reachable(lane: number, connectors: number[]) {
      let reached = fromLane.get(lane);
      if (!reached) fromLane.set(lane, (reached = reachForward([lane])));
      return connectors.filter((c) => reached[city.connectors[c]!.lane]);
    },
    /** Whether a car on any of `lanes` can reach a facility the place's cars could park at. */
    reachesParking(lanes: number[], place: number) {
      const reached = reachForward(lanes);
      return facilitySets(city.places[place]!).some((list) =>
        list.some((f) => f.connectorsIn.some((c) => reached[city.connectors[c]!.lane])),
      );
    },
  };
}

/** TASK-523: the strongly connected part of each node among those `inside` keeps (by the edges
 * between them), numbered from 0; -1 for a node outside. Tarjan's algorithm, without recursion. */
export function strongParts(edges: readonly number[][], inside: (node: number) => boolean) {
  const n = edges.length;
  const part = new Int32Array(n).fill(-1);
  const index = new Int32Array(n).fill(-1),
    low = new Int32Array(n);
  const onStack = new Uint8Array(n);
  const stack: number[] = [],
    calls: number[] = [],
    nextEdge: number[] = [];
  let counter = 0,
    parts = 0;
  for (let root = 0; root < n; root++) {
    if (index[root] !== -1 || !inside(root)) continue;
    index[root] = low[root] = counter++;
    stack.push(root);
    onStack[root] = 1;
    calls.push(root);
    nextEdge.push(0);
    while (calls.length) {
      const v = calls[calls.length - 1]!;
      const out = edges[v]!;
      const i = nextEdge[nextEdge.length - 1]!;
      if (i < out.length) {
        nextEdge[nextEdge.length - 1] = i + 1;
        const w = out[i]!;
        if (!inside(w)) continue;
        if (index[w] === -1) {
          index[w] = low[w] = counter++;
          stack.push(w);
          onStack[w] = 1;
          calls.push(w);
          nextEdge.push(0);
        } else if (onStack[w]) low[v] = Math.min(low[v]!, index[w]!);
        continue;
      }
      calls.pop();
      nextEdge.pop();
      if (calls.length) {
        const u = calls[calls.length - 1]!;
        low[u] = Math.min(low[u]!, low[v]!);
      }
      if (low[v] === index[v]) {
        let w: number;
        do {
          w = stack.pop()!;
          onStack[w] = 0;
          part[w] = parts;
        } while (w !== v);
        parts++;
      }
    }
  }
  return part;
}
