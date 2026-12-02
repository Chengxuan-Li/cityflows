import { MinHeap } from '../geo/heap';
import { compileRail, type RailGraph, type RailLine } from '../network/rail';
import { namesTracks } from '../network/rail-lines';
import {
  buildTimetable,
  directions,
  offsetOf,
  routeAlong,
  stepNodes,
  trainDefaults,
  trainPoint,
  type TrainKind,
  type TrainRoute,
} from '../network/trains';
import {
  allocateId,
  SERVICE_DAY_S,
  type City,
  type Line,
  type TransitPatch,
  type TransitStopSpec,
  type VehicleType,
} from '../schema';
import { trainBoarding } from './boarding';

// TASK-454: the train and tram service derived from the tracks (`network/trains.ts`), written once
// as generated lines of the plan. The service is made up, not observed.

type Step = RailLine['steps'][number];

/** A route moved off a platform track that trains used in both directions. */
export interface MovedRoute {
  id: string;
  /** The route that comes the other way and keeps the track. */
  opposite: string;
  /** Track ids, in the route's direction: what it ran on and what it runs on instead. */
  from: string[];
  to: string[];
}

export interface GeneratedRailLines {
  /** With `nextId`, what `setTransit` applies; empty where the plan has rail lines already. */
  transit: TransitPatch;
  nextId: number;
  moved: MovedRoute[];
}

/** Sizes and speeds are those trains run at (`trainDefaults`), which no vehicle type changes yet; the
 * rest is assumed, with the riders' figures of a run, and `inferred` says so. */
function vehicleType(mode: TrainKind): Omit<VehicleType, 'id'> {
  const { lengthM, speedMps } = trainDefaults[mode];
  const accelMps2 = mode === 'tram' ? 1 : trainDefaults.accelerationMps2;
  const { boardS, alightS } = trainBoarding[mode === 'tram' ? 'tram' : 'sbahn'];
  const rest = {
    tram: { widthM: 2.3, doors: 8, seats: 75, places: 210 },
    sbahn: { widthM: 3, doors: 24, seats: 384, places: 1088 },
    mainline: { widthM: 3, doors: 16, seats: 480, places: 800 },
  }[mode];
  return {
    mode,
    lengthM,
    maxSpeedMps: speedMps,
    accelMps2,
    brakeMps2: accelMps2,
    ...rest,
    boardSPerPerson: boardS,
    alightSPerPerson: alightS,
    provenance: {
      source: 'generated',
      inferred: [
        'lengthM',
        'widthM',
        'maxSpeedMps',
        'accelMps2',
        'brakeMps2',
        'doors',
        'seats',
        'places',
        'boardSPerPerson',
        'alightSPerPerson',
      ],
    },
  };
}

const color: Record<TrainKind, string> = {
  tram: '#438b99',
  sbahn: '#bc4647',
  mainline: '#607e99',
};

/** The tracks of platforms both routes call at that they use in opposite directions. */
function sharedTracks(rail: RailGraph, a: TrainRoute, b: TrainRoute): number[] {
  const both = rail.platforms.filter((p) =>
    [a, b].every((route) => route.stops.some((s) => s.platform === p.id)),
  );
  return a.sections.flatMap(({ track, forward }) =>
    b.sections.some((s) => s.track === track && s.forward !== forward) &&
    both.some((p) => p.tracks.includes(rail.tracks[track]!.id))
      ? [track]
      : [],
  );
}

/** The shortest way of a train route between its ends without `barred`: over its own tracks, and
 * over running tracks, sidings and crossovers that no route uses, none against its direction. */
function wayAround(
  rail: RailGraph,
  routes: TrainRoute[],
  route: TrainRoute,
  barred: number[],
): Step[] | null {
  const allowed = directions(rail);
  const own = new Map(route.sections.map((s) => [s.track, s.forward]));
  const used = new Set(routes.flatMap((r) => r.sections.map((s) => s.track)));
  const { kind } = rail.tracks[route.sections[0]!.track]!;
  const steps = rail.tracks.flatMap(({ idx: track }): Step[] => [
    { track, forward: true },
    { track, forward: false },
  ]);
  const open = ({ track, forward }: Step) => {
    if (barred.includes(track)) return false;
    if (used.has(track)) return own.get(track) === forward;
    const { service = 'siding', ...other } = rail.tracks[track]!;
    return (
      other.kind === kind &&
      (service === 'siding' || service === 'crossover') &&
      (allowed[track] === 'both' || allowed[track] === (forward ? 'forward' : 'backward'))
    );
  };
  const costM = new Map<number, number>();
  const before = new Map<number, number>();
  const heap = new MinHeap();
  const relax = (step: number, atM: number, from?: number) => {
    if (!open(steps[step]!)) return;
    const m = atM + rail.tracks[steps[step]!.track]!.lengthM;
    if (m >= (costM.get(step) ?? Infinity)) return;
    costM.set(step, m);
    if (from !== undefined) before.set(step, from);
    heap.push(step, m);
  };
  steps.forEach((step, i) => {
    if (stepNodes(rail, step)[0] === route.from) relax(i, 0);
  });
  for (let at = heap.pop(); at !== undefined; at = heap.pop()) {
    if (heap.cost > costM.get(at)!) continue;
    const [, node] = stepNodes(rail, steps[at]!);
    if (node === route.to) {
      const way = [at];
      while (before.has(way[0]!)) way.unshift(before.get(way[0]!)!);
      return way.map((i) => steps[i]!);
    }
    for (const c of rail.connections)
      if (c.node === node && c.from === steps[at]!.track)
        relax(2 * c.to + (rail.tracks[c.to]!.fromNode === node ? 0 : 1), costM.get(at)!, at);
  }
  return null;
}

/** How far `to` lies right of `from` at their first call, metres. */
function rightward(rail: RailGraph, from: TrainRoute, to: TrainRoute): number {
  const a = trainPoint(rail, from, from.stops[0]!.positionM);
  const b = trainPoint(rail, to, to.stops[0]!.positionM);
  return Math.cos(a.heading) * (b.y - a.y) - Math.sin(a.heading) * (b.x - a.x);
}

/** Two routes that run on one platform track against each other get a track each where the map has
 * another one of the same platforms, joined to both ends of a route and used by no other: the route
 * that has it on its right hand takes it, as untagged pairs are read elsewhere (`directions`). */
export function separateTracks(
  rail: RailGraph,
  given: TrainRoute[],
): { routes: TrainRoute[]; moved: MovedRoute[] } {
  const routes = [...given];
  const moved: MovedRoute[] = [];
  const calls = (route: TrainRoute) => JSON.stringify(route.stops.map((s) => s.platform));
  const move = (i: number, opposite: TrainRoute, barred: number[]): boolean => {
    const route = routes[i]!;
    const steps = route.terminal === undefined ? wayAround(rail, routes, route, barred) : null;
    const next = steps && routeAlong(rail, 'train', steps);
    if (!next || calls(next) !== calls(route) || rightward(rail, route, next) <= 0) return false;
    const only = (a: TrainRoute, b: TrainRoute) =>
      a.sections.flatMap(({ track }) =>
        b.sections.some((s) => s.track === track) ? [] : [rail.tracks[track]!.id],
      );
    moved.push({
      id: route.id,
      opposite: opposite.id,
      from: only(route, next),
      to: only(next, route),
    });
    routes[i] = next;
    return true;
  };
  for (let i = 0; i < routes.length; i++)
    for (let j = i + 1; j < routes.length; j++) {
      const barred = sharedTracks(rail, routes[i]!, routes[j]!);
      if (barred.length) void (move(i, routes[j]!, barred) || move(j, routes[i]!, barred));
    }
  return { routes, moved };
}

/** The city with its rail service derived, whatever its plan says of it. */
export function withoutRailLines(city: City): City {
  if (!city.transit) return city;
  const lines = Object.entries(city.transit.lines).filter(([, { mode }]) => mode === 'bus');
  return { ...city, transit: { ...city.transit, lines: Object.fromEntries(lines) } };
}

/** Today's trains and trams as generated lines: a line a route, over its tracks, at its headway and
 * its departures of the timetable, each direction of a platform track on its own (`separateTracks`). */
export function generateRailLines(city: City): GeneratedRailLines {
  const { transit: plan } = city;
  const counter = { nextId: city.nextId };
  const transit: TransitPatch = { set: {}, remove: {} };
  const rail = compileRail(city);
  if (
    !rail ||
    Object.values(plan?.lines ?? {}).some(
      ({ mode, patterns }) => mode !== 'bus' && patterns.some(namesTracks),
    )
  )
    return { transit, nextId: counter.nextId, moved: [] };

  const trains = buildTimetable(rail);
  const { routes, moved } = separateTracks(rail, trains.routes);
  const tables = [{ ...trains, routes }, buildTimetable(rail, 'tram')];
  // The two routes that shared a track ask by their ids again, which the track had kept them from;
  // the others keep their departures.
  const apart = new Set(moved.flatMap(({ id, opposite }) => [id, opposite]));

  const stops = new Map<string, string>();
  for (const { id, at } of Object.values(plan?.stops ?? {}))
    if (at.kind === 'platform' || at.kind === 'tramStop') stops.set(at.id, id);
  const stopOf = (kind: TrainKind, { platform, name }: TrainRoute['stops'][number]) => {
    const known = stops.get(platform);
    if (known) return known;
    const id = allocateId(counter, 'sp');
    const at: TransitStopSpec['at'] = {
      kind: kind === 'tram' ? 'tramStop' : 'platform',
      id: platform,
    };
    const provenance = { source: 'generated' as const };
    (transit.set.stops ??= {})[id] = { id, name, at, bay: { kind: 'lane' }, provenance };
    stops.set(platform, id);
    return id;
  };
  const types = new Map<TrainKind, string>();
  const typeOf = (kind: TrainKind) => {
    let id = types.get(kind);
    if (id) return id;
    id = allocateId(counter, 'vt');
    (transit.set.vehicleTypes ??= {})[id] = { id, ...vehicleType(kind) };
    types.set(kind, id);
    return id;
  };

  for (const { routes, departures } of tables)
    for (const [i, route] of routes.entries()) {
      const { kind } = route;
      const { headwayS } = trainDefaults[kind];
      const asked = departures.flatMap((d) => (d.route === i ? [d.requestedS] : []));
      const fromS = apart.has(route.id) ? offsetOf(route.id, headwayS) : Math.min(...asked);
      const id = allocateId(counter, 'ln');
      const line: Line = {
        id,
        name: `${kind === 'tram' ? 'Tram' : 'Train'} ${i + 1}`,
        mode: kind,
        color: color[kind],
        patterns: [
          {
            id: allocateId(counter, 'pt'),
            stops: route.stops.map((stop) => ({ stop: stopOf(kind, stop) })),
            path: {
              kind: 'rail',
              over: {
                from: rail.nodes[route.from]!.id,
                tracks: route.sections.map(({ track }) => rail.tracks[track]!.id),
              },
            },
            service: {
              kind: 'headway',
              windows: [{ fromS, toS: SERVICE_DAY_S, headwayS }],
            },
          },
        ],
        vehicleType: typeOf(kind),
        provenance: { source: 'generated' },
      };
      (transit.set.lines ??= {})[id] = line;
    }
  return { transit, nextId: counter.nextId, moved };
}
