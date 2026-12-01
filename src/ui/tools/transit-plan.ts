import { distance, nearestOnPolyline, pointAtDistance, trimPolyline } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import { busStopRules, inJunctionGroup } from '../../importers/osm/bus-stops';
import type { CompiledCity } from '../../network';
import { crossingSpan } from '../../network/crossings';
import { createWays } from '../../network/transit';
import type { CLeg, CTransitStop } from '../../network/types';
import {
  SERVICE_DAY_S,
  vehicleClasses,
  type City,
  type Command,
  type LineId,
  type Pattern,
  type PatternId,
  type Service,
  type ServiceWindow,
  type TransitStopId,
  type TransitStopSpec,
  type VehicleType,
} from '../../schema';
import { planStops } from '../../transit/lines';

// TASK-456: what the Transit tool and the inspectors make of the operations plan; no store and no
// map here.

type RoadPoint = Extract<TransitStopSpec['at'], { kind: 'road' }>;
type LanePoint = Pick<CTransitStop, 'lane' | 'positionM'>;

interface CityWays {
  ways: ReturnType<typeof createWays>;
  /** The ways looked up so far: a drawn line is laid out anew for every stop under the pointer. */
  legs: Map<string, CLeg | null>;
}
const waysOfCity = new WeakMap<CompiledCity, CityWays>();
function cityWays(compiled: CompiledCity) {
  let known = waysOfCity.get(compiled);
  if (!known) waysOfCity.set(compiled, (known = { ways: createWays(compiled), legs: new Map() }));
  return known;
}
const waysOf = (compiled: CompiledCity) => cityWays(compiled).ways;

/** The way of a bus between two stops, as the compile routes it. */
function legBetween(compiled: CompiledCity, from: CTransitStop, to: CTransitStop, maxMps: number) {
  const { ways, legs } = cityWays(compiled);
  const key = [from.idx, to.idx, maxMps].join();
  let leg = legs.get(key);
  if (leg === undefined) legs.set(key, (leg = ways.route(from, to, maxMps, false)));
  return leg;
}

const isUsable = (stop: CTransitStop) => stop.kind === 'road' && stop.lane >= 0;
/** The stops a bus line may call at. */
export const usableStops = ({ transit }: CompiledCity) => (transit?.stops ?? []).filter(isUsable);
export function usableStop({ transit }: CompiledCity, id: TransitStopId) {
  const stop = transit?.stops[transit.index.stop.get(id) ?? -1];
  return stop && isUsable(stop) ? stop : undefined;
}

/**
 * The ways of a bus from stop to stop, as the compile routes them, null where there is none. Of the
 * pattern `kept`, the ways between stops that still follow one another stay as they are.
 */
export function legsOf(
  compiled: CompiledCity,
  ids: TransitStopId[],
  maxMps: number,
  kept?: PatternId,
): (CLeg | null)[] {
  const { transit } = compiled;
  const known = new Map<string, CLeg>();
  const pattern = transit?.patterns[transit.index.pattern.get(kept ?? '') ?? -1];
  pattern?.legs.forEach((leg, i) => {
    const ends = pattern.stops.slice(i, i + 2).map(({ stop }) => transit!.stops[stop]!.id);
    known.set(ends.join(), leg);
  });
  return ids.slice(1).map((id, i) => {
    const same = known.get([ids[i], id].join());
    if (same) return same;
    const from = usableStop(compiled, ids[i]!);
    const to = usableStop(compiled, id);
    return from && to ? legBetween(compiled, from, to, maxMps) : null;
  });
}

/** A way on the map, along its lanes and over its junctions. */
export function legLine(compiled: CompiledCity, leg: CLeg, from: LanePoint, to: LanePoint): Vec2[] {
  const { lanes, movements } = compiled;
  const cut = (lane: number, fromM: number, toM: number) =>
    toM > fromM ? trimPolyline(lanes[lane]!.polyline, fromM, lanes[lane]!.lengthM - toM) : [];
  if (leg.roads.length === 1) return cut(from.lane, from.positionM, to.positionM);
  const ways = waysOf(compiled);
  const line = cut(from.lane, from.positionM, lanes[from.lane]!.lengthM);
  leg.roads.slice(1).forEach((road, i) => {
    const movement = movements[ways.next(leg.roads[i]!).get(road)!]!;
    line.push(...movement.polyline);
    if (i === leg.roads.length - 2) line.push(...cut(to.lane, 0, to.positionM));
    else line.push(...lanes[movement.toLane]!.polyline);
  });
  return line;
}

/** The ways of a compiled bus line, one per direction; none on rail or of a line that is off. */
export function linePaths(compiled: CompiledCity, line: number): Vec2[][] {
  const { lines, patterns, stops: all } = compiled.transit!;
  return lines[line]!.patterns.map((idx) => {
    const { stops, legs } = patterns[idx]!;
    const at = (i: number) => all[stops[i]!.stop]!;
    return legs.flatMap((leg, i) => legLine(compiled, leg, at(i), at(i + 1)));
  });
}

/**
 * The stops with one clicked. While a line is drawn (`append`) it comes last, and the first one
 * closes a ring. Of a line that is there, one of its stops goes out and another comes in where it
 * lengthens the line least.
 */
export function withStop(
  compiled: CompiledCity,
  ids: TransitStopId[],
  id: TransitStopId,
  append: boolean,
): TransitStopId[] {
  if (append) return ids.at(-1) === id ? ids : [...ids, id];
  if (ids.includes(id)) return ids.filter((other) => other !== id);
  const at = (i: number) => (ids[i] === undefined ? undefined : usableStop(compiled, ids[i])?.pos);
  const { pos } = usableStop(compiled, id)!;
  const away = (a: Vec2 | undefined, b: Vec2 | undefined) =>
    a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  let best = ids.length;
  let least = Infinity;
  for (let i = 0; i <= ids.length; i++) {
    const longer = away(at(i - 1), pos) + away(pos, at(i)) - away(at(i - 1), at(i));
    if (longer < least) [least, best] = [longer, i];
  }
  return ids.toSpliced(best, 0, id);
}

/** The stops of the way back: those facing the stops, and the ends' own where none faces them. */
export function returnStops(
  city: City,
  compiled: CompiledCity,
  ids: TransitStopId[],
): TransitStopId[] {
  const { stops } = planStops(city, compiled);
  /** Of its stop place, the nearest stop the other way. */
  const facing = (id: TransitStopId) => {
    const own = stops.find((stop) => stop.id === id);
    if (!own) return undefined;
    const pos = usableStop(compiled, id)!.pos!;
    const away = (other: TransitStopId) => distance(usableStop(compiled, other)!.pos!, pos);
    return stops
      .filter(
        ({ place, heading }) =>
          place === own.place && heading.x * own.heading.x + heading.y * own.heading.y < -0.5,
      )
      .sort((a, b) => away(a.id) - away(b.id))[0]?.id;
  };
  const back = ids.toReversed().flatMap((id, i) => {
    const end = i === 0 || i === ids.length - 1;
    return facing(id) ?? (end ? id : []);
  });
  return back.filter((id, i) => id !== back[i - 1]);
}

/** How a bus gets from the last stop of a pattern to the first of the next; none if it cannot. */
function turnTo(
  compiled: CompiledCity,
  from: TransitStopId,
  to: TransitStopId,
  maxMps: number,
): Pick<Pattern, 'turn'> {
  if (from === to) return { turn: { kind: 'sameStop' } };
  const [a, b] = [usableStop(compiled, from), usableStop(compiled, to)];
  return a && b && waysOf(compiled).route(a, b, maxMps, true) ? { turn: { kind: 'loop' } } : {};
}

/** A 12 m bus, for a plan without one; its figures are assumed. */
export const assumedBus: Omit<VehicleType, 'id'> = {
  mode: 'bus',
  lengthM: 12,
  widthM: 2.55,
  maxSpeedMps: 50 / 3.6,
  accelMps2: 1,
  brakeMps2: 1.2,
  doors: 3,
  seats: 30,
  places: 70,
  boardSPerPerson: 2,
  alightSPerPerson: 1,
};
/** The vehicle type new lines take. */
export const busType = (city: City) =>
  Object.values(city.transit?.vehicleTypes ?? {}).find(({ mode }) => mode === 'bus');

const lineColors = ['#0072b2', '#b84700', '#117733', '#882255', '#4b3aa8', '#7a5a00'];
/** The least dwell at the stops of a drawn line. */
const DWELL_S = 15;
const newService: Service = {
  kind: 'headway',
  windows: [{ fromS: 6 * 3600, toS: 24 * 3600, headwayS: 900 }],
};

/** The least number that names no line. */
function nextLineName(city: City): string {
  const names = new Set(Object.values(city.transit?.lines ?? {}).map(({ name }) => name));
  let number = 1;
  while (names.has(String(number))) number++;
  return String(number);
}

/** Why the stops make no line, or null. */
export function lineProblem(
  city: City,
  ids: TransitStopId[],
  legs: (CLeg | null)[],
): string | null {
  if (ids.length < 2) return 'A line needs two stops.';
  const cut = legs.indexOf(null);
  if (cut < 0) return null;
  const name = (i: number) => city.transit?.stops[ids[i]!]?.name || 'an unnamed stop';
  return `No way for a bus from ${name(cut)} to ${name(cut + 1)}.`;
}

/** The edit that adds a drawn line, with a way back over the facing stops where there is one. */
export function drawnLine(
  city: City,
  compiled: CompiledCity,
  ids: TransitStopId[],
  thereAndBack: boolean,
): { command: Command; lineId: LineId; patterns: number } | string {
  const type = busType(city);
  const { maxSpeedMps } = type ?? assumedBus;
  const problem = lineProblem(city, ids, legsOf(compiled, ids, maxSpeedMps));
  if (problem) return problem;
  const pattern = (stops: TransitStopId[], onward: TransitStopId): Omit<Pattern, 'id'> => ({
    stops: stops.map((stop) => ({ stop, minDwellS: DWELL_S })),
    service: newService,
    ...turnTo(compiled, stops.at(-1)!, onward, maxSpeedMps),
  });
  const ring = ids[0] === ids.at(-1);
  const home = thereAndBack && !ring ? returnStops(city, compiled, ids) : [];
  const back = lineProblem(city, home, legsOf(compiled, home, maxSpeedMps)) === null;
  const patterns = back
    ? [pattern(ids, home[0]!), pattern(home, ids[0]!)]
    : [pattern(ids, ids[0]!)];
  const addLine: Command = {
    kind: 'addLine',
    line: {
      name: nextLineName(city),
      mode: 'bus',
      color: lineColors[Object.keys(city.transit?.lines ?? {}).length % lineColors.length]!,
      vehicleType: type?.id ?? `vt:${city.nextId}`,
      patterns,
    },
  };
  const commands: Command[] = [{ kind: 'setVehicleType', vehicleType: assumedBus }, addLine];
  return {
    command: type ? addLine : { kind: 'batch', label: 'Draw line', commands },
    lineId: `ln:${city.nextId + (type ? 0 : 1)}`,
    patterns: patterns.length,
  };
}

/** The edit that gives a pattern other stops; a binding way stays between the stops that stay. */
export function changedStops(
  city: City,
  compiled: CompiledCity,
  lineId: LineId,
  patternId: PatternId,
  ids: TransitStopId[],
): Command | string {
  const plan = city.transit!;
  const line = plan.lines[lineId]!;
  const maxMps = plan.vehicleTypes[line.vehicleType]?.maxSpeedMps ?? Infinity;
  const legs = legsOf(compiled, ids, maxMps, patternId);
  const problem = lineProblem(city, ids, legs);
  if (problem) return problem;
  const changed = line.patterns.map((pattern): Pattern => {
    if (pattern.id !== patternId) return pattern;
    const calls = new Map(pattern.stops.map((call) => [call.stop, call]));
    const stops = ids.map((stop) => calls.get(stop) ?? { stop, minDwellS: DWELL_S });
    if (pattern.path?.kind !== 'roads') return { ...pattern, stops };
    const roads = legs.flatMap((leg, i) => leg!.roads.slice(i ? 1 : 0));
    const path = { kind: 'roads' as const, roads: roads.map((road) => compiled.roads[road]!.id) };
    return { ...pattern, stops, path };
  });
  // Where an end of a direction is another stop now, so is the way round to the next one.
  const ends = (patterns: Pattern[], i: number) =>
    [
      patterns[i]!.stops.at(-1)?.stop ?? '',
      patterns[(i + 1) % patterns.length]!.stops[0]?.stop ?? '',
    ] as const;
  const commands = changed.flatMap((pattern, i): Command[] => {
    const [from, to] = ends(changed, i);
    const next: Omit<Pattern, 'id'> & { id?: PatternId } = { ...pattern };
    if (
      pattern.turn &&
      pattern.turn.kind !== 'gateway' &&
      [from, to].join() !== ends(line.patterns, i).join()
    ) {
      delete next.turn;
      Object.assign(next, turnTo(compiled, from, to, maxMps));
    } else if (pattern === line.patterns[i]) return [];
    delete next.id;
    return [{ kind: 'setPattern', lineId, patternId: pattern.id, pattern: next }];
  });
  return commands.length === 1 ? commands[0]! : { kind: 'batch', label: 'Change stops', commands };
}

export interface RoadSnap {
  at: RoadPoint;
  pos: Vec2;
}
export type Refusal = 'no_road' | 'no_bus_access' | 'no_room' | 'junction_group' | 'rail_crossing';

const busClass = vehicleClasses.indexOf('bus');

/**
 * Where a bus stands for a click: at the kerb lane of the nearest carriageway, clear of the
 * junctions and crossings at its ends. A depot (`stop` false) may be anywhere on the lane.
 */
export function snapToRoad(
  city: City,
  compiled: CompiledCity,
  world: Vec2,
  reachM: number,
  stop = true,
): RoadSnap | Refusal {
  let road = -1;
  let nearest = Infinity;
  for (const lane of compiled.lanes) {
    const { away } = nearestOnPolyline(lane.polyline, world);
    if (away < nearest && away <= lane.widthM / 2 + reachM) [nearest, road] = [away, lane.road];
  }
  if (road < 0) return 'no_road';
  const { lanes, access, roadClass, id } = compiled.roads[road]!;
  const usable = lanes.filter((lane) => waysOf(compiled).usable(lane));
  const kerb = compiled.drivingSide === 'right' ? usable.at(-1) : usable[0];
  if (kerb === undefined || access[busClass] === 'private' || roadClass === 'motorway')
    return 'no_bus_access';
  const lane = compiled.lanes[kerb]!;
  const { along } = nearestOnPolyline(lane.polyline, world);
  const snapped = (positionM: number): RoadSnap => ({
    at: { kind: 'road', roadId: id, lane: lane.lane, positionM },
    pos: pointAtDistance(lane.polyline, lane.cumulative, positionM),
  });
  if (!stop) return snapped(Math.min(lane.stopM, along));
  const { clearStartM, clearEndM, minRoadM, shiftM } = busStopRules;
  const start = crossingSpan(compiled, lane, false, city);
  const end = crossingSpan(compiled, lane, true, city);
  const fromM = clearStartM + (start ? Math.max(start.nearM, start.farM) : 0);
  const toM = Math.min(lane.stopM - clearEndM, end ? Math.min(end.nearM, end.farM) : Infinity);
  const positionM = Math.max(fromM, Math.min(toM, along));
  if (lane.lengthM < minRoadM || toM < fromM || Math.abs(positionM - along) > shiftM)
    return 'no_room';
  const result = snapped(positionM);
  if (inJunctionGroup({ road, at: result.at }, compiled)) return 'junction_group';
  const onRails = (compiled.rail?.facilities ?? []).some(({ spans = [] }) =>
    spans.some(
      (span) =>
        span.segment === kerb && positionM >= span.fromM && positionM - clearStartM < span.toM,
    ),
  );
  return onRails ? 'rail_crossing' : result;
}

/** The edit that places a depot, and gives it to a line. */
export function placedDepot(
  city: City,
  at: { placeId: string } | RoadPoint,
  lineId: LineId | null,
): Command {
  const depot =
    'placeId' in at
      ? { at, capacity: null }
      : { at: { roadId: at.roadId, lane: at.lane, positionM: at.positionM }, capacity: null };
  if (lineId === null) return { kind: 'setDepot', depot };
  return {
    kind: 'batch',
    label: 'Place depot',
    commands: [
      { kind: 'setDepot', depot },
      { kind: 'setLine', lineId, depot: `dp:${city.nextId}` },
    ],
  };
}

/** What the edges of a window snap to on the day chart, and the least length of one. */
export const WINDOW_STEP_S = 900;

/** The windows with one changed, within the service day and clear of the ones beside it. */
export function withWindow(
  windows: ServiceWindow[],
  index: number,
  change: Partial<ServiceWindow>,
): ServiceWindow[] {
  const window = windows[index]!;
  const least = windows[index - 1]?.toS ?? 0;
  const most = windows[index + 1]?.fromS ?? SERVICE_DAY_S;
  const within = (s: number, from: number, to: number) => Math.max(from, Math.min(to, s));
  const next = { ...window, ...change };
  if (change.fromS !== undefined)
    next.fromS = within(change.fromS, least, window.toS - WINDOW_STEP_S);
  if (change.toS !== undefined) next.toS = within(change.toS, window.fromS + WINDOW_STEP_S, most);
  return windows.toSpliced(index, 1, next);
}

/** The windows with one more, in the longest time without one; null in a full day. */
export function withNewWindow(windows: ServiceWindow[]): ServiceWindow[] | null {
  const gaps = [...windows, null].map((window, i) => ({
    fromS: windows[i - 1]?.toS ?? 0,
    toS: window?.fromS ?? SERVICE_DAY_S,
    headwayS: (windows[i - 1] ?? window)?.headwayS ?? 900,
  }));
  const length = ({ fromS, toS }: ServiceWindow) => toS - fromS;
  const longest = gaps.reduce((a, b) => (length(b) >= length(a) ? b : a));
  return length(longest) < WINDOW_STEP_S
    ? null
    : windows.toSpliced(gaps.indexOf(longest), 0, longest);
}

/** A time of the service day, which runs past midnight: 25:30 is half past one in the night. */
export const clockOf = (s: number) =>
  [s / 3600, (s / 60) % 60].map((v) => String(Math.floor(v)).padStart(2, '0')).join(':');
export function secondsOf(clock: string): number | null {
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(clock.trim());
  if (!match) return null;
  const s = Number(match[1]) * 3600 + Number(match[2]) * 60;
  return s <= SERVICE_DAY_S ? s : null;
}
