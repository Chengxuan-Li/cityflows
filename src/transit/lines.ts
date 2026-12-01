import { airportSchedules } from '../demand/flight-schedule';
import { distance } from '../geo/polyline';
import { createRandom } from '../geo/random';
import type { Vec2 } from '../geo/vec2';
import type { CConnector, CompiledCity } from '../network';
import { createWays } from '../network/transit';
import { createRouteProvider, freeFlowLinkCosts, type Route, type RouteProvider } from '../routing';
import {
  vehicleClasses,
  type City,
  type LineTurn,
  type RoadId,
  type Scenario,
  type Service,
  type ServiceWindow,
  type TransitStopId,
} from '../schema';
import { stopPlaces, type BusStop, type StopPlace } from '../importers/osm/bus-stops';

// TASK-421, TASK-453: made-up bus lines over the bus stops of a city's plan (`planStops`). Pure: the
// same input and seed give the same lines; `generate.ts` writes them into the plan. The service is
// generated, not observed.

export interface BusLineOptions {
  /** Absent: one line per four stop places, between 2 and 8. */
  maxLines?: number;
  maxHubs: number;
  /** People within this straight-line distance of a served stop are covered. */
  walkM: number;
  minLengthM: number;
  maxLengthM: number;
  minStops: number;
  /** Closer than this along the way to the stop before or the waypoint after, a stop is passed. */
  minSpacingM: number;
  /** Calling at a stop on the way may add this much distance. */
  callDetourM: number;
  /** A line turns round over streets at its end within this, else over the map's gateways. Not by
   * a U-turn inside a junction group. */
  turnM: number;
  /** A line must add this share of the city's people, or two stop places. */
  minNewShare: number;
}

export const busLineDefaults: BusLineOptions = {
  maxHubs: 6,
  walkM: 400,
  minLengthM: 700,
  maxLengthM: 12000,
  minStops: 3,
  minSpacingM: 150,
  callDetourM: 80,
  turnM: 1500,
  minNewShare: 0.03,
};

export type LineStop = Pick<
  BusStop,
  'id' | 'name' | 'point' | 'heading' | 'lane' | 'road' | 'at' | 'place'
>;

/** A line that stays: what it serves is served, and its name is taken. */
export interface KeptLine {
  name: string;
  stops: TransitStopId[];
  roads: RoadId[];
}

/** A bus route of the map (`osm-routes.ts`): per direction the stops its elements may mean. */
export interface MappedRoute {
  name: string;
  color?: string;
  headwayS?: number;
  osmIds: number[];
  directions: [TransitStopId[][], TransitStopId[][]];
}

export interface BusLineInput {
  compiled: CompiledCity;
  stops: LineStop[];
  places: StopPlace[];
  /** Residents and jobs, and where they are. */
  people: { pos: Vec2; count: number }[];
  /** Rail stations and terminals. */
  stations: { name: string; pos: Vec2 }[];
  /** 24 relative weights of travel by hour. */
  hourWeights: number[];
  seed: number;
  /** They count towards `maxLines`. */
  kept?: KeptLine[];
  /** Lines of their own before any is made up, but for those of a kept line's name. */
  routes?: MappedRoute[];
  options?: Partial<BusLineOptions>;
}

/** One stop-to-stop drive of a pattern. */
export interface BusLeg {
  from: TransitStopId;
  to: TransitStopId;
  roads: RoadId[];
  lengthM: number;
}

/** One direction, as the plan's `Pattern` holds it but for `legs` and `headsign`. */
export interface BusPattern {
  headsign: string;
  stops: { stop: TransitStopId }[];
  path: { kind: 'roads'; roads: RoadId[] };
  service: Extract<Service, { kind: 'headway' }>;
  turn: LineTurn;
  legs: BusLeg[];
}

export interface BusLine {
  name: string;
  color: string;
  patterns: [BusPattern, BusPattern];
  /** The hub it is made from, or none if it is a route of the map: that is `route`. */
  hub: string | null;
  route?: MappedRoute;
  stats: {
    lengthM: [number, number];
    /** People within reach of a stop of either pattern. */
    people: number;
    /** Length over the straight line between the pattern's ends; infinite on a round trip. */
    detour: [number, number];
    /** Share of the stop places of either pattern that both call at. */
    bothWays: number;
    /** Share of the length on residential and service roads. */
    minorShare: number;
    /** Share of the length on streets of the lines before it. */
    overlap: number;
    /** Whether a bus turns round in the street after the first and the second pattern. */
    uturns: [boolean, boolean];
  };
}

export type DropReason =
  | 'no_route' // a waypoint has no legal bus route, one way or the other
  | 'too_short'
  | 'too_long'
  | 'few_stops'
  | 'no_turn' // no way round at an end, neither over streets nor over gateways
  | 'loops' // drives a street twice in one direction of the line
  | 'indirect' // more than 2.5 times the straight line, both ways, or 4 times one way
  | 'uneven' // one direction more than 1.8 times the other
  | 'minor_loop' // a detour over residential and service roads only
  | 'overlaps' // more than 70% on streets of earlier lines
  | 'adds_little';

/** Why no line calls at a hub: what stopped most of the ways over it, and if they have no route: */
export type HubReason =
  | DropReason
  | 'private_roads' // there is one over private roads, which a line does not use
  | 'no_way_out' // a bus gets to it, but from it to no other stop on the map
  | 'no_way_in'; // the other way round

interface Hub {
  place: number;
  name: string;
  people: number;
  station: string | null;
}

export interface BusLinePlan {
  /** With the names of the lines that call there, or the reason why none does. */
  hubs: (Hub & { lines: string[]; reason: HubReason | null })[];
  lines: BusLine[];
  dropped: { waypoints: string[]; reason: DropReason }[];
  /** Routes of the map that are no line here. */
  droppedRoutes: { name: string; reason: DropReason }[];
  /** Stop places no hub reaches and none can be reached from, so on no line. */
  unreachable: number[];
}

const stationReachM = 300;
/** A station is worth this share of the city's people to the line that first serves it. */
const stationShare = 0.08;
const palette = [
  '#0072b2',
  '#d55e00',
  '#009e73',
  '#cc3f8c',
  '#b8860b',
  '#5b4bb5',
  '#8c2d04',
  '#17a2b8',
  '#6b8e23',
  '#c2185b',
];
const serviceDay = { fromS: 5 * 3600, toS: 24 * 3600 };
const maxBusSpeedMps = 50 / 3.6;
/** Poles of a place tried as a waypoint. */
const maxPoles = 10;
const spokesPerHub = 30;
const spokesPerOneWayHub = 8;

/** The stops of the city's plan a bus can serve, in the order of their ids, and their places as the
 * stop reader makes them. `compiled` is the city's. */
export function planStops(
  city: City,
  compiled: CompiledCity,
): { stops: LineStop[]; places: StopPlace[] } {
  const number = ({ id }: { id: string }) => Number(id.slice(id.indexOf(':') + 1));
  const stops = Object.values(city.transit?.stops ?? {})
    .sort((a, b) => number(a) - number(b))
    .flatMap(({ id, name, at, bay, osmIds = [] }): BusStop[] => {
      const { lane, pos, heading } =
        compiled.transit!.stops[compiled.transit!.index.stop.get(id)!]!;
      if (at.kind !== 'road' || lane < 0) return [];
      return [
        {
          id,
          name,
          pos: pos!,
          point: pos!,
          heading: { x: Math.cos(heading!), y: Math.sin(heading!) },
          lane,
          road: compiled.lanes[lane]!.road,
          at,
          bay,
          place: -1,
          opposite: null,
          osmIds,
          inferred: [],
        },
      ];
    });
  const places = stopPlaces(stops);
  return { stops, places };
}

/** Passengers a day at the airport's terminals, by its stands for passengers: the schedule's
 * movements, each with `perMovement`, at the buildings nearest to the stands. An airport without
 * a schedule of its own has none. */
function terminalPassengers({ airport }: City, perMovement: number): BusLineInput['people'] {
  const movements = airportSchedules[airport?.icao ?? '']?.dailyMovements;
  if (!airport || !movements) return [];
  const terminals = Object.values(airport.terminals).map(({ rings }) => mean(rings[0]!));
  const stands = Object.values(airport.stands).filter(
    ({ kind }) => kind === 'contact' || kind === 'remote',
  );
  const at = terminals.map(() => 0);
  for (const { pos } of stands) {
    const away = terminals.map((terminal) => distance(terminal, pos));
    const nearest = away.indexOf(Math.min(...away));
    if (nearest >= 0) at[nearest]!++;
  }
  return terminals.flatMap((pos, i) =>
    at[i] ? [{ pos, count: Math.round((movements * perMovement * at[i]) / stands.length) }] : [],
  );
}

const mean = (points: Vec2[]): Vec2 => ({
  x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
  y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
});

/** The people and stations of a city and its demand by hour; gateways are not in the city.
 * `passengersPerMovement`: the passengers of its terminals count as people too. Not by default: the
 * schedules say how many aircraft come and go, nothing says how many ride in them. */
export function busLineCityInput(
  city: City,
  demand: Pick<Scenario['demand'], 'workStart' | 'workDuration'>,
  passengersPerMovement = 0,
): Pick<BusLineInput, 'people' | 'stations' | 'hourWeights'> {
  const people: BusLineInput['people'] = [];
  const stations: BusLineInput['stations'] = [];
  const profile = new Array<number>(24).fill(0);
  for (const place of Object.values(city.places).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (place.kind === 'gateway') continue;
    const ring = place.shape.kind === 'polygon' ? place.shape.ring : [place.shape.pos];
    const pos = mean(ring);
    const count = place.population + place.jobs;
    if (count > 0) people.push({ pos, count });
    if (place.kind === 'station' || place.kind === 'airport')
      stations.push({ name: place.name, pos });
    if (place.profile)
      for (let hour = 0; hour < 24; hour++)
        profile[hour]! += count * (place.profile.arrivals[hour]! + place.profile.departures[hour]!);
  }
  if (passengersPerMovement) people.push(...terminalPassengers(city, passengersPerMovement));
  if (profile.some((weight) => weight > 0)) return { people, stations, hourWeights: profile };
  // No place has hours of its own: the way to work and back, as the scenario draws them.
  const { workStart, workDuration } = demand;
  const density = (meanS: number, sdS: number, hour: number) =>
    Math.exp(-0.5 * (((hour + 0.5) * 3600 - meanS) / sdS) ** 2) / sdS;
  const sdS = Math.max(1800, workStart.sdS);
  const backS = Math.max(1800, Math.hypot(workStart.sdS, workDuration.sdS));
  const hourWeights = profile.map(
    (_, hour) =>
      density(workStart.meanS, sdS, hour) +
      density(workStart.meanS + workDuration.meanS, backS, hour),
  );
  return { people, stations, hourWeights };
}

/** Headways by hour: the line's shortest where travel is at least half its busiest hour, twice
 * that by day, and at most half an hour early and late. */
export function headwayWindows(hourWeights: number[], people: number): ServiceWindow[] {
  const peakS = people >= 10000 ? 600 : people >= 4000 ? 900 : 1200;
  const most = Math.max(...hourWeights);
  const windows: ServiceWindow[] = [];
  for (let hour = serviceDay.fromS / 3600; hour < serviceDay.toS / 3600; hour++) {
    const headwayS =
      hourWeights[hour]! >= most / 2
        ? peakS
        : hour >= 6 && hour < 20
          ? Math.min(1800, 2 * peakS)
          : 1800;
    const last = windows.at(-1);
    if (last?.headwayS === headwayS) last.toS = (hour + 1) * 3600;
    else windows.push({ fromS: hour * 3600, toS: (hour + 1) * 3600, headwayS });
  }
  return windows;
}

type Point = Pick<CConnector, 'lane' | 'positionM'>;

/** A legal bus drive between two stops, or between a stop and a gateway. */
interface Drive {
  roads: number[];
  fromM: number;
  toM: number;
  lengthM: number;
  costS: number;
  turns: number;
  uturn: boolean;
}

const busClass = vehicleClasses.indexOf('bus');
const isPrivate = (compiled: CompiledCity, road: number) =>
  compiled.roads[road]!.access[busClass] === 'private';

/** Legal bus routes by `routing` on a copy of the city that has the stops as connectors, with
 * costs that favour streets with bus stops and bigger roads. Between stops a bus does not turn
 * round in the street.
 *
 * A line is public, so private roads are closed to it but for those of the stops a drive starts
 * and ends at: `routing` would let it through all private roads that touch its stop's zone (from
 * Heathrow's central area, public but for the map's edge, through the whole airside). `anyRoad`
 * takes that rule away. */
function createDrives(compiled: CompiledCity, stops: LineStop[], anyRoad = false) {
  const first = compiled.connectors.length;
  const connector = (stop: LineStop, i: number): CConnector => ({
    idx: first + i,
    id: stop.id,
    place: -1,
    lane: stop.lane,
    positionM: stop.at.positionM,
    direction: 'both',
    throughputPerMin: 0,
  });
  const all: CompiledCity = {
    ...compiled,
    connectors: [...compiled.connectors, ...stops.map(connector)],
  };
  const withoutUturns = (at: (node: number) => boolean): CompiledCity['movements'] =>
    compiled.movements.map((m) =>
      m.turn === 'uturn' && at(m.node) ? { ...m, neverGreen: true } : m,
    );
  const onward = withoutUturns(() => true);
  const outsideGroups = withoutUturns((node) => compiled.nodes[node]!.group !== undefined);
  /** Its private roads closed to buses, but for `kept`. */
  const publicCity = (movements: CompiledCity['movements'], kept: number[]): CompiledCity => ({
    ...all,
    movements,
    roads: compiled.roads.map((road) =>
      anyRoad || !isPrivate(compiled, road.idx) || kept.includes(road.idx)
        ? road
        : {
            ...road,
            access: road.access.with(busClass, 'no'),
            zone: road.zone.with(busClass, -1),
          },
    ),
  });
  const withStop = new Set(stops.map((stop) => stop.road));
  const freeS = freeFlowLinkCosts(compiled).roadTravelTimeS;
  const costs = {
    version: 0,
    roadTravelTimeS: freeS.map((s, idx) => {
      const road = compiled.roads[idx]!;
      const slow = Math.max(s, road.lengthM / maxBusSpeedMps);
      if (withStop.has(idx)) return slow * 0.6;
      if (road.roadClass === 'service') return slow * 2;
      if (road.roadClass === 'residential') return slow * 1.4;
      return road.roadClass === 'motorway' ? slow * 2 : slow;
    }),
  };
  const provider: RouteProvider = createRouteProvider();
  const cached = (movements: CompiledCity['movements']) => {
    const cache = new Map<number, Drive | null>();
    const cities = new Map<string, CompiledCity>();
    const cityOf = (kept: number[]) => {
      const key = kept.join();
      let city = cities.get(key);
      if (!city) cities.set(key, (city = publicCity(movements, kept)));
      return city;
    };
    return (from: number, to: number): Drive | null => {
      const key = from * all.connectors.length + to;
      const known = cache.get(key);
      if (known !== undefined) return known;
      const a = all.connectors[from]!;
      const b = all.connectors[to]!;
      const ends = [a, b].flatMap((c) =>
        c.idx >= first && isPrivate(compiled, stops[c.idx - first]!.road)
          ? [stops[c.idx - first]!.road]
          : [],
      );
      const result = provider.route(cityOf(ends), costs, {
        fromLane: a.lane,
        fromPosM: a.positionM,
        toConnector: to,
        vehicleClass: 'bus',
        desiredSpeedFactor: 1,
        noise: 0,
        seed: 0,
      });
      const found = result.ok ? measure(result.route, a, b) : null;
      cache.set(key, found);
      return found;
    };
  };
  const measure = (route: Route, a: CConnector, b: CConnector): Drive => {
    const { roads, movements } = route;
    let lane = a.lane;
    let startM = a.positionM;
    let lengthM = 0;
    let turns = 0;
    let uturn = false;
    for (const idx of movements) {
      const movement = compiled.movements[idx]!;
      lengthM += Math.max(0, compiled.lanes[lane]!.lengthM - startM);
      lengthM += movement.lengthM;
      if (movement.turn === 'left' || movement.turn === 'right') turns++;
      uturn ||= movement.turn === 'uturn';
      lane = movement.toLane;
      startM = 0;
    }
    lengthM += Math.max(0, b.positionM - startM);
    return {
      roads,
      fromM: a.positionM,
      toM: b.positionM,
      lengthM,
      costS: route.costS,
      turns,
      uturn,
    };
  };
  const drive = cached(onward);
  const driveAround = cached(outsideGroups);
  const gateway = (direction: 'in' | 'out') =>
    compiled.connectors
      .filter(
        (c) =>
          compiled.places[c.place]?.kind === 'gateway' &&
          c.direction !== direction &&
          compiled.lanes[c.lane]!.allowed.includes('bus'),
      )
      .map((c) => c.idx);
  // `in`: where vehicles arrive, that is leave the map.
  const exits = gateway('out');
  const entries = gateway('in');
  const cheapest = (connectors: number[], of: (c: number) => Drive | null) => {
    let best: { connector: number; drive: Drive } | null = null;
    for (const c of connectors) {
      const d = of(c);
      if (d && (!best || d.costS < best.drive.costS)) best = { connector: c, drive: d };
    }
    return best;
  };
  return {
    between: (from: number, to: number) => drive(first + from, first + to),
    /** Where a line ends, a turn in the street is allowed too. */
    around: (from: number, to: number) => driveAround(first + from, first + to),
    off: (from: number) => cheapest(exits, (c) => drive(first + from, c)),
    on: (to: number) => cheapest(entries, (c) => drive(c, first + to)),
  };
}

/** The legs of one direction. */
type Way = { from: number; to: number; drive: Drive }[];
interface Turn {
  turn: LineTurn;
  uturn: boolean;
}

/** A place seen from a hub; where the map cuts a street off, with only one of the ways. */
interface Spoke {
  place: number;
  out: Drive | null;
  back: Drive | null;
  /** Places on the way, and streets with their length. */
  places: Set<number>;
  streets: Map<string, number>;
}
interface Candidate {
  key: string;
  /** The places each direction goes by. */
  ways: [number[], number[]];
  hub: number;
  places: Set<number>;
  streets: Map<string, number>;
  lengthM: number;
  turns: number;
  straightM: number;
  bias: number;
  failed: boolean;
}

/**
 * Bus lines over the stop places:
 * 1. Hubs: the place nearest each station, then the places with most people in walking distance.
 * 2. Spokes: the bus route from each hub to each place and back, preferring streets with stops.
 * 3. Candidates: each spoke, and each two spokes of a hub that do not double back.
 * 4. Greedy: the candidate with most people and places not yet served, per length and turns, less
 *    for streets that lines already use and for indirect ways; then the next.
 * 5. Hub floor: a line for each hub still without one, or the reason why there is none.
 * Each direction calls at its own stops on its own way, checked leg by leg with `routing`.
 */
export function generateBusLines(input: BusLineInput): BusLinePlan {
  const { compiled, stops, places, people, seed, kept = [] } = input;
  const options = { ...busLineDefaults, ...input.options };
  const limit = options.maxLines ?? Math.max(2, Math.min(8, Math.round(places.length / 4)));
  const maxLines = limit - kept.length;
  const drives = createDrives(compiled, stops);
  const drawn = createWays(compiled);
  const random = createRandom(seed);

  const placePeople = places.map(
    (place) =>
      new Set(
        people.flatMap((p, i) =>
          place.stops.some((s) => distance(stops[s]!.point, p.pos) <= options.walkM) ? [i] : [],
        ),
      ),
  );
  const count = (set: Iterable<number>) => {
    let sum = 0;
    for (const i of set) sum += people[i]!.count;
    return sum;
  };
  const total = count(new Set(placePeople.flatMap((set) => [...set])));
  const hubs = chooseHubs(input, options, placePeople.map(count));
  const stopped = new Map(hubs.map(({ place }) => [place, new Map<DropReason, number>()]));
  const note = (hub: number, reason: DropReason) => {
    const reasons = stopped.get(hub)!;
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  };

  const streetOf = (road: number) => {
    const r = compiled.roads[road]!;
    return `${Math.min(r.from, r.to)}-${Math.max(r.from, r.to)}`;
  };
  const minor = (road: number) =>
    ['residential', 'service'].includes(compiled.roads[road]!.roadClass);
  const stopsOn = new Map<number, number[]>();
  stops.forEach((stop, i) => stopsOn.set(stop.road, [...(stopsOn.get(stop.road) ?? []), i]));
  for (const list of stopsOn.values())
    list.sort((a, b) => stops[a]!.at.positionM - stops[b]!.at.positionM || a - b);
  /** The stops a drive passes, in order, without the ones at its ends. */
  const passed = (d: Drive): number[] =>
    d.roads.flatMap((road, i) =>
      (stopsOn.get(road) ?? []).filter((s) => {
        const at = stops[s]!.at.positionM;
        return (i > 0 || at > d.fromM) && (i < d.roads.length - 1 || at < d.toM);
      }),
    );
  const addStreets = (streets: Map<string, number>, ds: Drive[]) => {
    for (const d of ds)
      for (const road of d.roads) {
        const key = streetOf(road);
        streets.set(key, (streets.get(key) ?? 0) + compiled.roads[road]!.lengthM);
      }
  };
  const index = new Map(stops.map((stop, i) => [stop.id, i]));
  const poles = (place: number) => places[place]!.stops.slice(0, maxPoles);

  // Spokes.
  const unreached = new Set(places.map((_, i) => i));
  const spokes = hubs.map((hub) =>
    places.flatMap((_, place): Spoke[] => {
      if (place === hub.place) return [];
      const best = (from: number[], to: number[]) => {
        let found: Drive | null = null;
        for (const a of from)
          for (const b of to) {
            const d = drives.between(a, b);
            if (d && (!found || d.costS < found.costS)) found = d;
          }
        return found;
      };
      const out = best(poles(hub.place), poles(place));
      const back = best(poles(place), poles(hub.place));
      if (!out && !back) {
        note(hub.place, 'no_route');
        return [];
      }
      unreached.delete(place);
      unreached.delete(hub.place);
      const both = [out, back].filter((d) => d !== null);
      const onWay = both.flatMap(passed).map((s) => stops[s]!.place);
      const streets = new Map<string, number>();
      addStreets(streets, both);
      return [{ place, out, back, places: new Set([hub.place, place, ...onWay]), streets }];
    }),
  );

  const peopleOf = (set: Iterable<number>) => {
    const all = new Set<number>();
    for (const place of set) for (const i of placePeople[place]!) all.add(i);
    return all;
  };
  const lines: BusLine[] = [];
  const dropped: BusLinePlan['dropped'] = [];
  const servedPlaces = new Set<number>();
  const servedPeople = new Set<number>();
  const usedStreets = new Set<string>();
  const names = new Set(kept.map(({ name }) => name));
  const serve = (served: Set<number>, roads: RoadId[]) => {
    for (const place of served) servedPlaces.add(place);
    for (const i of peopleOf(served)) servedPeople.add(i);
    for (const id of roads) usedStreets.add(streetOf(compiled.index.road.get(id)!));
  };
  const placesOf = (ids: TransitStopId[]) =>
    new Set(ids.flatMap((id) => (index.has(id) ? [stops[index.get(id)!]!.place] : [])));
  for (const line of kept) serve(placesOf(line.stops), line.roads);
  const stationPlaces = new Set(placesAtStations(input).map(({ place }) => place));
  const perPlace = places.length ? total / places.length : 0;
  const gain = (c: { places: Set<number> }) => {
    const covered = peopleOf(c.places);
    let fresh = 0;
    let again = 0;
    for (const i of covered)
      if (servedPeople.has(i)) again += people[i]!.count;
      else fresh += people[i]!.count;
    let newPlaces = 0;
    let newStations = 0;
    for (const place of c.places) {
      if (servedPlaces.has(place)) continue;
      newPlaces++;
      if (stationPlaces.has(place)) newStations++;
    }
    const placeValue = perPlace * newPlaces + stationShare * total * newStations;
    return { fresh, newPlaces, value: fresh + placeValue + 0.03 * again };
  };
  const overlapOf = (streets: Map<string, number>) => {
    let all = 0;
    let shared = 0;
    for (const [key, m] of streets) {
      all += m;
      if (usedStreets.has(key)) shared += m;
    }
    return all > 0 ? shared / all : 0;
  };
  const score = (c: Candidate) => {
    const detour = c.lengthM / Math.max(1, c.straightM);
    const direct = Math.min(1, 1.5 / detour);
    const cost = 4 + c.lengthM / 1000 + 0.1 * c.turns;
    const sides = c.ways[0].length === c.ways[1].length ? 1 : 0.8;
    return ((gain(c).value * direct * sides * (1 - 0.9 * overlapOf(c.streets))) / cost) * c.bias;
  };

  const candidates: Candidate[] = [];
  const length = (s: Spoke) => {
    const ms = [s.out, s.back].flatMap((d) => (d ? [d.lengthM] : []));
    return {
      mean: ms.reduce((sum, m) => sum + m, 0) / ms.length,
      min: Math.min(...ms),
      max: Math.max(...ms),
    };
  };
  const bends = (s: Spoke) => {
    const ds = [s.out, s.back].filter((d) => d !== null);
    return ds.reduce((sum, d) => sum + d.turns, 0) / ds.length;
  };
  const candidate = (hub: number, ways: Candidate['ways'], parts: Spoke[]): Candidate => {
    const key = ways.map((way) => way.join('>')).join(' ');
    const streets = new Map<string, number>();
    for (const part of parts)
      for (const [street, m] of part.streets) streets.set(street, (streets.get(street) ?? 0) + m);
    const sum = (of: (s: Spoke) => number) => parts.reduce((s, part) => s + of(part), 0);
    return {
      key,
      ways,
      hub,
      places: new Set(parts.flatMap((part) => [...part.places])),
      streets,
      lengthM: sum((s) => length(s).mean),
      turns: sum(bends),
      straightM: distance(places[parts[0]!.place]!.pos, places[parts[1]?.place ?? hub]!.pos),
      bias: 1 + random.derive(key).uniform(-0.05, 0.05),
      failed: false,
    };
  };
  const addCandidate = (hub: number, ways: Candidate['ways'], parts: Spoke[]) => {
    // Where the map cuts a street off, one direction may end at the hub, but not both directions.
    if (ways[0].filter((place) => ways[1].includes(place)).length < 2) note(hub, 'no_route');
    else candidates.push(candidate(hub, ways, parts));
  };
  const worth = (s: Spoke) => gain(s).value / (1 + length(s).mean / 1000 + 0.05 * bends(s));
  const best = (all: Spoke[], n: number) =>
    all
      .map((s) => ({ s, worth: worth(s) }))
      .sort((a, b) => b.worth - a.worth || a.s.place - b.s.place)
      .slice(0, n)
      .map(({ s }) => s);
  /** Ways that call at a hub in one direction only, for where the map or its one-way streets leave
   * no way back: past it; from it or to it as an end. */
  const oneWayCandidates = (h: number) => {
    const hub = hubs[h]!.place;
    const within = spokes[h]!.filter((s) => length(s).max <= options.maxLengthM);
    const [from, to] = [within.filter((s) => s.back), within.filter((s) => s.out)].map((all) =>
      best(all, spokesPerOneWayHub),
    ) as [Spoke[], Spoke[]];
    /** The other end of the way back: on the way there, or one the hub has a way to or from too. */
    const others = (s: Spoke, all: Spoke[]) =>
      [...new Set([...s.places, ...all.map(({ place }) => place)])].filter(
        (place) => place !== hub && place !== s.place,
      );
    const past = from.flatMap((a) =>
      to.flatMap((b) =>
        a === b
          ? []
          : [
              candidate(
                hub,
                [
                  [a.place, hub, b.place],
                  [b.place, a.place],
                ],
                [a, b],
              ),
            ],
      ),
    );
    const ends = [
      ...to.flatMap((b) =>
        others(b, to).map((q) =>
          candidate(
            hub,
            [
              [hub, b.place],
              [b.place, q],
            ],
            [b],
          ),
        ),
      ),
      ...from.flatMap((a) =>
        others(a, from).map((q) =>
          candidate(
            hub,
            [
              [a.place, hub],
              [q, a.place],
            ],
            [a],
          ),
        ),
      ),
    ];
    return [past, ends];
  };

  const roadIds = (roads: number[]) => roads.map((road) => compiled.roads[road]!.id);
  const build = (c: Candidate, floor = false): BusLine | DropReason => {
    const ring = chooseStops(c.ways);
    if (!ring) return 'no_route';
    const ways = [callAlong(ring[0]), callAlong(ring[1])] as const;
    const lengths = ways.map((way) => way.reduce((sum, leg) => sum + leg.drive.lengthM, 0));
    const ends = ways.map((way) => [way[0]!.from, way.at(-1)!.to] as const);
    if (Math.min(...lengths) < options.minLengthM) return 'too_short';
    if (Math.max(...lengths) > options.maxLengthM) return 'too_long';
    const counts = ways.map((way) => way.length + 1);
    if ((floor ? Math.max(...counts) : Math.min(...counts)) < options.minStops) return 'few_stops';
    if (Math.max(...lengths) > 1.8 * Math.min(...lengths)) return 'uneven';
    const turns = [turn(ends[0]![1], ends[1]![0]), turn(ends[1]![1], ends[0]![0])] as const;
    if (!turns[0] || !turns[1]) return 'no_turn';
    for (const way of ways) {
      const seen = new Set<number>();
      const streets = new Map<string, Set<number>>();
      let twice = 0;
      let length = 0;
      way.forEach(({ drive }, i) =>
        drive.roads.forEach((road, j) => {
          if (i > 0 && j === 0) return; // the road of the stop before
          const m = compiled.roads[road]!.lengthM;
          const own = streets.get(streetOf(road)) ?? new Set<number>();
          own.add(road);
          streets.set(streetOf(road), own);
          if (seen.has(road) || own.size > 1) twice += m;
          seen.add(road);
          length += m;
        }),
      );
      if (twice > 0.2 * length) return 'loops';
    }
    const detour = ways.map(
      (_, i) => lengths[i]! / distance(stops[ends[i]![0]]!.point, stops[ends[i]![1]]!.point),
    );
    if (Math.min(...detour) > 2.5 || Math.max(...detour) > 4) return 'indirect';
    const line = assemble(ways, [turns[0], turns[1]], places[c.hub]!.name);
    if (line.stats.minorShare > 0.9 && Math.min(...detour) > 2) return 'minor_loop';
    if (line.stats.overlap > 0.7 && !floor) return 'overlaps';
    return line;
  };

  /** A line of a way per direction and the turn after each. */
  const assemble = (
    ways: readonly [Way, Way],
    turns: [Turn, Turn],
    hub: string | null,
    route?: MappedRoute,
  ): BusLine => {
    const lengths = ways.map((way) => way.reduce((sum, leg) => sum + leg.drive.lengthM, 0));
    const stopsOf = (way: Way) => [way[0]!.from, ...way.map((leg) => leg.to)];
    const detour = ways.map((way, i) => {
      const [first, last] = [way[0]!.from, way.at(-1)!.to];
      return lengths[i]! / distance(stops[first]!.point, stops[last]!.point);
    });
    const roads = ways.flatMap((way) => way.flatMap(({ drive }) => drive.roads));
    const all = roads.reduce((sum, road) => sum + compiled.roads[road]!.lengthM, 0);
    const small = roads.filter(minor).reduce((s, road) => s + compiled.roads[road]!.lengthM, 0);
    const called = ways.map((way) => new Set(stopsOf(way).map((s) => stops[s]!.place)));
    const union = new Set([...called[0]!, ...called[1]!]);
    const streets = new Map<string, number>();
    addStreets(
      streets,
      ways.flatMap((way) => way.map((leg) => leg.drive)),
    );
    const reach = new Set<number>();
    for (const s of ways.flatMap(stopsOf))
      people.forEach((p, i) => {
        if (distance(stops[s]!.point, p.pos) <= options.walkM) reach.add(i);
      });
    const windows = route?.headwayS
      ? [{ ...serviceDay, headwayS: route.headwayS }]
      : headwayWindows(input.hourWeights, count(reach));
    const pattern = (i: 0 | 1): BusPattern => ({
      headsign: stops[ways[i].at(-1)!.to]!.name,
      stops: stopsOf(ways[i]).map((s) => ({ stop: stops[s]!.id })),
      path: {
        kind: 'roads',
        roads: ways[i].flatMap(({ drive }, leg) => roadIds(drive.roads.slice(leg ? 1 : 0))),
      },
      service: { kind: 'headway', windows: windows.map((w) => ({ ...w })) },
      turn: turns[i].turn,
      legs: ways[i].map(({ from, to, drive }) => ({
        from: stops[from]!.id,
        to: stops[to]!.id,
        roads: roadIds(drive.roads),
        lengthM: drive.lengthM,
      })),
    });
    let n = 1;
    while (names.has(String(n))) n++;
    return {
      name: route?.name ?? String(n),
      color: route?.color ?? palette[(route ? lines.length : n - 1) % palette.length]!,
      patterns: [pattern(0), pattern(1)],
      hub,
      ...(route && { route }),
      stats: {
        lengthM: [lengths[0]!, lengths[1]!],
        people: count(reach),
        detour: [detour[0]!, detour[1]!],
        bothWays:
          [...union].filter((p) => called[0]!.has(p) && called[1]!.has(p)).length / union.size,
        minorShare: small / all,
        overlap: overlapOf(streets),
        uturns: [turns[0].uturn, turns[1].uturn],
      },
    };
  };

  /** The line of a route of the map: its stops in their order, by the drives that cost least. */
  const buildRoute = (route: MappedRoute): BusLine | DropReason => {
    const ways = route.directions.map((elements): Way => {
      let layer: { cost: number; path: number[] }[] = [{ cost: 0, path: [] }];
      for (const ids of elements) {
        const reached = ids.flatMap((id) => {
          const to = index.get(id);
          if (to === undefined) return [];
          const ways = layer.flatMap(({ cost, path }) => {
            const s = path.length ? drives.between(path.at(-1)!, to)?.costS : 0;
            return s === undefined ? [] : [{ cost: cost + s, path: [...path, to] }];
          });
          const [first, ...rest] = ways;
          return first ? [rest.reduce((a, b) => (b.cost < a.cost ? b : a), first)] : [];
        });
        layer = reached;
      }
      const path = layer.sort((a, b) => a.cost - b.cost)[0]?.path ?? [];
      return path.slice(1).map((to, i) => {
        const from = path[i]!;
        return { from, to, drive: drives.between(from, to)! };
      });
    });
    const [there, back] = ways;
    if (!there?.length || !back?.length) return 'no_route';
    const turns = [turn(there.at(-1)!.to, back[0]!.from), turn(back.at(-1)!.to, there[0]!.from)];
    if (!turns[0] || !turns[1]) return 'no_turn';
    return assemble([there, back], [turns[0], turns[1]], null, route);
  };

  /** The pole of each waypoint in each direction that makes the round trip cheapest. */
  const chooseStops = ([there, back]: Candidate['ways']): [number[], number[]] | null => {
    const sequence = [...there, ...back];
    const turnAt = there.length - 1;
    const hop = (i: number, a: number, b: number) => {
      if (i !== turnAt && i !== sequence.length - 1) return drives.between(a, b)?.costS ?? Infinity;
      // Turning round where it stands is no turn: the riders would be driven round instead.
      if (a === b) return 240;
      const d = drives.around(a, b);
      return d && d.lengthM <= options.turnM ? Math.min(d.costS, 300) : 240;
    };
    let best: number[] | null = null;
    let bestCost = Infinity;
    for (const start of poles(sequence[0]!)) {
      let layer = new Map([[start, { cost: 0, path: [start] }]]);
      for (let i = 0; i < sequence.length - 1; i++) {
        const next: typeof layer = new Map();
        for (const to of poles(sequence[i + 1]!))
          for (const [from, { cost, path }] of layer) {
            const c = cost + hop(i, from, to);
            if (c < (next.get(to)?.cost ?? Infinity))
              next.set(to, { cost: c, path: [...path, to] });
          }
        layer = next;
      }
      for (const [last, { cost, path }] of layer) {
        const c = cost + hop(sequence.length - 1, last, start);
        if (c < bestCost) {
          best = path;
          bestCost = c;
        }
      }
    }
    return best && [best.slice(0, turnAt + 1), best.slice(turnAt + 1)];
  };

  /** The legs of one direction: every stop on the way, one per place. */
  const callAlong = (waypoints: number[]): Way => {
    const legs: Way = [];
    const done = new Set(waypoints.map((s) => stops[s]!.place));
    let from = waypoints[0]!;
    for (const goal of waypoints.slice(1)) {
      let rest = drives.between(from, goal)!;
      const skipped = new Set<number>();
      for (;;) {
        const next = passed(rest).find(
          (s) => !skipped.has(s) && !done.has(stops[s]!.place) && s !== from,
        );
        if (next === undefined) break;
        const call = drives.between(from, next);
        const onward = drives.between(next, goal);
        if (
          call &&
          onward &&
          call.lengthM >= options.minSpacingM &&
          onward.lengthM >= options.minSpacingM &&
          call.lengthM + onward.lengthM <= rest.lengthM + options.callDetourM
        ) {
          legs.push({ from, to: next, drive: call });
          done.add(stops[next]!.place);
          from = next;
          rest = onward;
        } else skipped.add(next);
      }
      legs.push({ from, to: goal, drive: rest });
      from = goal;
    }
    return legs;
  };

  const pointOf = (s: number) => ({ lane: stops[s]!.lane, positionM: stops[s]!.at.positionM });
  const drawnPublic = (connectors: number[], s: number, ends: (at: Point) => [Point, Point]) => {
    const legs = connectors.flatMap((idx) => {
      const [a, b] = ends(compiled.connectors[idx]!);
      return drawn.route(a, b, maxBusSpeedMps, true) ?? [];
    });
    if (!legs.length) return false;
    const [first] = legs.sort((a, b) => a.driveS - b.driveS);
    return first!.roads.every((road) => road === stops[s]!.road || !isPrivate(compiled, road));
  };

  const turn = (from: number, to: number): Turn | null => {
    if (from === to) return { turn: { kind: 'sameStop' }, uturn: false };
    const plain = drives.between(from, to);
    const d = plain && plain.lengthM <= options.turnM ? plain : drives.around(from, to);
    if (d && d.lengthM <= options.turnM)
      return { turn: { kind: 'loop', roads: roadIds(d.roads) }, uturn: d.uturn };
    const off = drives.off(from);
    const on = drives.on(to);
    if (!off || !on) return null;
    const [out, back] = [off, on].map(({ connector }) => compiled.connectors[connector]!.place);
    // The compile draws these ways anew, by its own rule for roads with limited access.
    const { connectorsIn } = compiled.places[out!]!;
    const { connectorsOut } = compiled.places[back!]!;
    if (
      !drawnPublic(connectorsIn, from, (at) => [pointOf(from), at]) ||
      !drawnPublic(connectorsOut, to, (at) => [at, pointOf(to)])
    )
      return null;
    const [outId, backId] = [compiled.places[out!]!.id, compiled.places[back!]!.id];
    return { turn: { kind: 'gateway', out: outId, in: backId }, uturn: false };
  };

  const callers = kept.map((line) => ({ name: line.name, places: placesOf(line.stops) }));
  const calls = (line: BusLine) =>
    placesOf(line.patterns.flatMap((p) => p.stops.map(({ stop }) => stop)));
  const add = (line: BusLine) => {
    const served = calls(line);
    lines.push(line);
    names.add(line.name);
    callers.push({ name: line.name, places: served });
    serve(
      served,
      line.patterns.flatMap((p) => p.path.roads),
    );
  };
  const droppedRoutes: BusLinePlan['droppedRoutes'] = [];
  for (const route of input.routes ?? []) {
    if (names.has(route.name)) continue;
    const built = buildRoute(route);
    if (typeof built === 'string') droppedRoutes.push({ name: route.name, reason: built });
    else add(built);
  }

  hubs.forEach((hub, h) => {
    const own = spokes[h]!.filter((s) => {
      const { min, max } = length(s);
      if (max > options.maxLengthM) note(hub.place, 'too_long');
      else if (max > 3 * min) note(hub.place, 'uneven');
      else return true;
      return false;
    });
    const to = (s: Spoke) => (s.out ? [s.place] : []);
    const from = (s: Spoke) => (s.back ? [s.place] : []);
    for (const s of own)
      addCandidate(
        hub.place,
        [
          [hub.place, ...to(s)],
          [...from(s), hub.place],
        ],
        [s],
      );
    const top = best(own, spokesPerHub);
    top.forEach((a, i) => {
      for (const b of top.slice(i + 1)) {
        let shared = 0;
        for (const [street, m] of a.streets) if (b.streets.has(street)) shared += m;
        const whole = (s: Spoke) => [...s.streets.values()].reduce((sum, m) => sum + m, 1);
        if (shared <= 0.25 * Math.min(whole(a), whole(b)))
          addCandidate(
            hub.place,
            [
              [...from(a), hub.place, ...to(b)],
              [...from(b), hub.place, ...to(a)],
            ],
            [a, b],
          );
      }
    });
  });

  while (lines.length < maxLines) {
    const open = candidates
      .filter((c) => !c.failed)
      .map((c) => ({ c, score: score(c) }))
      .sort((a, b) => b.score - a.score || (a.c.key < b.c.key ? -1 : 1));
    let line: BusLine | null = null;
    for (const { c } of open) {
      const { fresh, newPlaces } = gain(c);
      let built: BusLine | DropReason = 'adds_little';
      if (newPlaces >= 2 || fresh >= options.minNewShare * total) built = build(c);
      if (typeof built !== 'string') {
        // What its stops really serve, not what its way passes.
        const got = gain({ places: calls(built) });
        if (got.newPlaces >= 2 || got.fresh >= options.minNewShare * total) {
          line = built;
        } else built = 'adds_little';
      }
      c.failed = true;
      if (line) break;
      if (typeof built !== 'string') continue;
      note(c.hub, built);
      if (built !== 'adds_little')
        dropped.push({ waypoints: c.ways[0].map((p) => places[p]!.name), reason: built });
    }
    if (!line) break;
    add(line);
  }

  // The hub floor: a line for each hub without one, over streets of other lines and for few people
  // too, with two stops in one direction, and above `maxLines`. Of those the one that serves most
  // such hubs, then the next.
  const servedBy = (hub: Hub) => callers.filter((line) => line.places.has(hub.place));
  const floorFailed = new Map<number, Map<DropReason, number>>();
  const floorLine = (hub: Hub): BusLine | null => {
    const failed = new Map<DropReason, number>();
    floorFailed.set(hub.place, failed);
    const over = candidates.filter((c) => c.ways.some((way) => way.includes(hub.place)));
    for (const all of [over, ...oneWayCandidates(hubs.indexOf(hub))]) {
      const ranked = all
        .map((c) => ({ c, score: score(c) }))
        .sort((a, b) => b.score - a.score || (a.c.key < b.c.key ? -1 : 1));
      for (const { c } of ranked) {
        const built = build(c, true);
        if (typeof built !== 'string') return built;
        failed.set(built, (failed.get(built) ?? 0) + 1);
      }
    }
    return null;
  };
  for (;;) {
    const without = hubs.filter((hub) => !servedBy(hub).length);
    const found = without.flatMap((hub) => {
      const line = floorLine(hub);
      if (!line) return [];
      const at = calls(line);
      return [{ line, serves: without.filter(({ place }) => at.has(place)).length }];
    });
    if (!found.length) break;
    add(found.reduce((a, b) => (b.serves > a.serves ? b : a)).line);
  }

  let anyDrives: ReturnType<typeof createDrives> | undefined;
  /** Why no way over a hub has a route. */
  const cutOff = (h: number): HubReason => {
    const at = poles(hubs[h]!.place);
    const anyRoad = (anyDrives ??= createDrives(compiled, stops, true));
    const joined = (from: number[], to: number[]) =>
      from.some((a) => to.some((b) => anyRoad.between(a, b)));
    const bothWays = new Set(spokes[h]!.filter((s) => s.out && s.back).map((s) => s.place));
    for (const [place] of places.entries())
      if (
        place !== hubs[h]!.place &&
        !bothWays.has(place) &&
        joined(at, poles(place)) &&
        joined(poles(place), at)
      )
        return 'private_roads';
    if (!spokes[h]!.some((s) => s.out)) return 'no_way_out';
    if (!spokes[h]!.some((s) => s.back)) return 'no_way_in';
    return most(floorFailed.get(hubs[h]!.place)) ?? 'no_route';
  };
  const most = (reasons?: Map<DropReason, number>) =>
    [...(reasons ?? [])].sort((a, b) => b[1] - a[1])[0]?.[0];
  return {
    hubs: hubs.map((hub, h) => {
      const names = servedBy(hub).map(({ name }) => name);
      const reason = most(stopped.get(hub.place)) ?? 'no_route';
      return {
        ...hub,
        lines: names,
        reason: names.length ? null : reason === 'no_route' ? cutOff(h) : reason,
      };
    }),
    lines,
    dropped,
    droppedRoutes,
    unreachable: [...unreached],
  };
}

/** The stop place each station has in reach, nearest first. */
function placesAtStations({ places, stops, stations }: BusLineInput) {
  return stations.flatMap((station) => {
    const near = places
      .map((place, i) => ({
        place: i,
        away: Math.min(...place.stops.map((s) => distance(stops[s]!.point, station.pos))),
      }))
      .filter(({ away }) => away <= stationReachM)
      .sort((a, b) => a.away - b.away || a.place - b.place)[0];
    return near ? [{ place: near.place, station: station.name }] : [];
  });
}

function chooseHubs(input: BusLineInput, options: BusLineOptions, peopleNear: number[]): Hub[] {
  const { places } = input;
  const limit = Math.max(2, Math.min(options.maxHubs, Math.round(places.length / 8)));
  const hubs: Hub[] = [];
  const byStation = placesAtStations(input).sort(
    (a, b) => peopleNear[b.place]! - peopleNear[a.place]! || a.place - b.place,
  );
  const add = (place: number, station: string | null) => {
    if (hubs.length < limit && !hubs.some((hub) => hub.place === place))
      hubs.push({ place, name: places[place]!.name, people: peopleNear[place]!, station });
  };
  for (const { place, station } of byStation) add(place, station);
  const busiest = places.map((_, i) => i).sort((a, b) => peopleNear[b]! - peopleNear[a]! || a - b);
  for (const place of busiest)
    if (!hubs.some((hub) => distance(places[hub.place]!.pos, places[place]!.pos) < 400))
      add(place, null);
  return hubs;
}
