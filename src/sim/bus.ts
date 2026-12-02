import { headingAtDistance, pointAtDistance } from '../geo/polyline';
import { createRandom } from '../geo/random';
import type { CConnector, CLane, CMovement, CompiledCity } from '../network';
import {
  freeFlowLinkCosts,
  type RouteProvider,
  type RouteRequest,
  type RouteResult,
} from '../routing';
import { createGraphCache } from '../routing/graph';
import { resolveLanes } from '../routing/lanes';
import { vehicleClasses, type Scenario, type SimParams } from '../schema';
import { busTimes, type Operations } from '../transit/blocks';
import { busDefaults, createBusOperations, type BusMover } from '../transit/bus-operations';
import type { MoverPoint } from '../transit/mover';
import type { BusAsking } from './bus-yield';
import type { BusDetail, BusMetrics } from './types';
import {
  COMPLETED,
  DRIVING,
  FAILED,
  IN_LOT,
  OFF_LANE,
  QUEUED_DESTINATION,
  type TripState,
  type Vehicles,
} from './vehicle';

// TASK-424, TASK-452: the buses of an operations plan, one vehicle a block. A bus is an ordinary
// vehicle of class `bus` whose destination is its next stop; the engine drives it as it drives any
// car. Its id follows the cars', it has no trip, and it is never respawned. Nothing here runs
// unless the load input asks for the bus service and the plan has runs.

export interface BusCallRecord {
  /** The plan's stop. */
  stop: string;
  arriveS: number;
  /** The dwell and any wait for the timetable are over. */
  readyS: number;
  /** It moves on: at `readyS` in the lane, later out of a bay without a gap. NaN until then. */
  departS: number;
  /** Of the wait, what is for the timetable. */
  heldS: number;
  /** It stood beside the lane, in a lay-by or a layover bay. */
  inBay: boolean;
  /** Why it came by another way than the plan's: it missed a turn, a road of the way is closed, or
   * the lanes do not lead along it. */
  detour: 'missed_turn' | 'closed_road' | 'lanes' | null;
}

export interface BusRecord {
  /** The block. */
  id: string;
  /** Its id in snapshots. */
  vehicle: number;
  departedS: number | null;
  exitedS: number | null;
  calls: BusCallRecord[];
  /** Times the 180 s gridlock rule would have taken it off the road. */
  sparedJams: number;
}

/** Sliding between lane and bay. The lane is held while the bus pulls in, and from the moment it
 * pulls out. */
export const BAY_MOVE_S = 3;
/** Roads off a bus's binding way count this many times their free-flow time on the way back. */
const OFF_WAY = 10;
const busClass = vehicleClasses.indexOf('bus');

/**
 * The city with a connector, of no place, where a bus stands at each stop, and where one leaves the
 * road at a depot or the map's edge. Nothing before them changes index. A stop less than a bus past
 * the lane's start, or past a rail crossing, is served farther on, so that the bus stands clear.
 */
export function withBusPoints(city: CompiledCity, lengthM: number): CompiledCity {
  const { transit } = city;
  if (!transit) return city;
  const connectors = city.connectors.slice();
  const lanes = city.lanes.slice();
  const index = { ...city.index, connector: new Map(city.index.connector) };
  const add = (id: string, lane: number, positionM: number) => {
    const idx = connectors.length;
    index.connector.set(id, idx);
    const throughputPerMin = 60;
    connectors.push({ idx, id, place: -1, lane, positionM, direction: 'in', throughputPerMin });
    return idx;
  };
  for (const stop of transit.stops) {
    if (stop.lane === -1) continue;
    const lane = city.lanes[stop.lane]!;
    const idx = add(`bus:${stop.id}`, lane.idx, clearOf(city, lane, stop.positionM, lengthM));
    // What keeps clear of a lane's connectors keeps clear of the stop (the rail crossings' storage).
    lanes[lane.idx] = { ...lanes[lane.idx]!, connectors: [...lanes[lane.idx]!.connectors, idx] };
  }
  for (const depot of transit.depots)
    depot.in.forEach((at, i) => add(`bus:${depot.id}:${i}`, at.lane, at.positionM));
  for (const place of city.places)
    if (place.kind === 'gateway')
      for (const c of place.connectorsIn) {
        const { id, lane, positionM } = city.connectors[c]!;
        if (city.lanes[lane]!.allowed.includes('bus')) add(`bus:${id}`, lane, positionM);
      }
  return { ...city, connectors, lanes, index };
}

const crossings = (city: CompiledCity, lane: number) =>
  (city.rail?.facilities ?? []).flatMap(({ spans = [] }) =>
    spans.filter(({ segment }) => segment === lane),
  );
const isClear = (city: CompiledCity, lane: CLane, frontM: number, lengthM: number) =>
  (frontM >= lengthM - 1e-6 || !lane.in.length) &&
  crossings(city, lane.idx).every(
    ({ fromM, toM }) => frontM < fromM || frontM - lengthM >= toM - 1e-6,
  );

function clearOf(city: CompiledCity, lane: CLane, positionM: number, lengthM: number) {
  let frontM = lane.in.length ? Math.max(positionM, lengthM) : positionM;
  for (const { fromM, toM } of crossings(city, lane.idx).sort((a, b) => a.fromM - b.fromM))
    if (frontM >= fromM && frontM - lengthM < toM) frontM = toM + lengthM;
  return Math.min(frontM, lane.stopM);
}

interface Hooks {
  /** Plans the lane for the vehicle's route, with the last one's missed turns forgotten. */
  plan(id: number, lane: number, positionM: number, reason: 'initial' | 'edit'): void;
  /** Out of its lane. */
  leaveLane(id: number): void;
  /** Into it, standing. */
  joinLane(id: number, at: MoverPoint): void;
  gap(id: number, at: MoverPoint): boolean;
  /** Keeps the bus on its lane this step: it needs another one before it may go on. */
  hold(id: number): void;
  transition(id: number, state: TripState): void;
  missedTurn(id: number): boolean;
  inGroup(id: number): boolean;
}

/** OFF: not in the city, or waiting to come onto the road. PULL_IN: at a stop, sliding into its
 * bay. DWELL: standing in its lane. */
type Phase = 'off' | 'road' | 'dwell' | 'pullIn' | 'bay';
const phases: Phase[] = ['off', 'road', 'dwell', 'pullIn', 'bay'];

interface StopAt extends MoverPoint {
  connector: number;
  capacity: number;
  bayCapacity: number;
  letOut: boolean;
}

interface Bus {
  id: number;
  block: string;
  phase: Phase;
  /** Waiting to come onto the road, at one of these points or at the stop's layover bay. */
  start: { points: MoverPoint[]; stop: number } | null;
  /** The stop it is sent to, or -1: to where it leaves the road. */
  stop: number;
  /** The connector it is sent to; -1 without one. */
  to: number;
  /** The binding way there, or null. */
  way: number[] | null;
  layoverUntilS: number;
  /** Told a new goal where it cannot be planned: on a movement or inside a junction. */
  replan: boolean;
  /** An edit touched its route. */
  broken: boolean;
  /** Where its front stands at a stop, off the lane or on it. */
  at: (MoverPoint & { stop: number }) | null;
  place: number;
  doorsS: number;
  /** Since when it has asked for a gap out of its bay; NaN when it does not. */
  asksSinceS: number;
  outS: number;
  sideM: number;
  speedFactor: number;
  detour: BusCallRecord['detour'];
  calls: BusCallRecord[];
  stays: boolean;
  sparedJams: number;
  /** When, and at what segment, the gridlock rule would have taken it, or it had waited
   * `blockedS` for a gap out of its bay. */
  jams: { timeS: number; segment: string }[];
  /** The call whose wait for a gap is among them. */
  waited: BusCallRecord | null;
  departedS: number | null;
  exitedS: number | null;
}

export function createBuses(
  compiled: CompiledCity,
  plan: Operations,
  firstId: number,
  vehicles: Vehicles,
  params: SimParams,
  scenario: Scenario,
  provider: RouteProvider,
  hooks: Hooks,
) {
  const loadedStops = compiled.transit!.stops.map(({ id }) => id);
  const lengthM = params.vehicleClasses.bus.lengthM;
  const spacingM = lengthM + params.idm.minGapM;
  const graphFor = createGraphCache();
  const random = createRandom(scenario.seed).derive('bus');
  const buses = plan.blocks.map((block, i): Bus => ({
    id: firstId + i,
    block: block.id,
    phase: 'off',
    start: null,
    stop: -1,
    to: -1,
    way: null,
    layoverUntilS: -Infinity,
    replan: false,
    broken: false,
    at: null,
    place: -1,
    doorsS: 0,
    asksSinceS: NaN,
    outS: -Infinity,
    sideM: 0,
    speedFactor: Math.max(0.1, random.derive(block.id).normal(1, params.idm.desiredSpeedSd)),
    detour: null,
    calls: [],
    stays: false,
    sparedJams: 0,
    jams: [],
    waited: null,
    departedS: null,
    exitedS: null,
  }));
  for (const bus of buses) {
    vehicles.vclass[bus.id] = busClass;
    vehicles.speedFactor[bus.id] = bus.speedFactor;
  }
  const busOf = (id: number): Bus | undefined => (id < firstId ? undefined : buses[id - firstId]);
  let stops: (StopAt | null)[] = [];
  /** The buses refused a gap out of their bay in this step. */
  const refused = new Set<Bus>();
  let freeFlow = freeFlowLinkCosts(compiled);
  function readCity() {
    const { transit } = compiled;
    freeFlow = freeFlowLinkCosts(compiled);
    stops = loadedStops.map((id) => {
      const connector = compiled.connectors[compiled.index.connector.get(`bus:${id}`) ?? -1];
      const stop = transit?.stops[transit.index.stop.get(id) ?? -1];
      if (!connector || !stop) return null;
      const { idx, lane, positionM } = connector;
      const { capacity, bayCapacity, letOut } = stop;
      return { connector: idx, lane, positionM, capacity, bayCapacity, letOut };
    });
  }
  readCity();

  const request = (id: number, at: MoverPoint, to: number): RouteRequest => ({
    fromLane: at.lane,
    fromPosM: at.positionM,
    toConnector: to,
    vehicleClass: 'bus',
    purpose: 'private',
    desiredSpeedFactor: vehicles.speedFactor[id]!,
    noise: 0,
    seed: 0,
  });

  /** The way from a point of a lane to a connector along the binding roads; off them where it has
   * left them, one is closed, or the lanes do not lead along them. */
  function route(
    bus: Bus,
    at: MoverPoint,
    to: number,
    way: number[] | null,
  ): { result: RouteResult; detour: BusCallRecord['detour'] } {
    const goal = compiled.connectors[to]!;
    const asked = request(bus.id, at, to);
    if (!way?.length) return { result: provider.route(compiled, freeFlow, asked), detour: null };
    const from = way.indexOf(compiled.lanes[at.lane]!.road);
    const roads = way.slice(from);
    const graph = graphFor(compiled, 'bus');
    if (from !== -1 && !roads.includes(-1) && roads.at(-1) === compiled.lanes[goal.lane]!.road) {
      const lanes = resolveLanes(compiled, graph, roads, asked, goal, params.laneChangeDistanceM);
      if (lanes)
        return { result: { ok: true, route: { roads, ...lanes, costS: 0 } }, detour: null };
    }
    const on = new Set(way);
    const roadTravelTimeS = freeFlow.roadTravelTimeS.map((s, road) =>
      on.has(road) ? s : s * OFF_WAY,
    );
    const result = provider.route(compiled, { roadTravelTimeS, version: 0 }, asked);
    const kept = result.ok && result.route.roads.join() === roads.join();
    const usable = (road: number) =>
      road !== -1 && compiled.roads[road]!.lanes.some((lane) => graph.allowed[lane]);
    return { result, detour: kept ? null : roads.every(usable) ? 'lanes' : 'closed_road' };
  }

  /** Plans the bus's route from a point of its lane; false without a way. */
  function setWay(bus: Bus, at: MoverPoint, reason: 'initial' | 'edit' = 'initial') {
    const { result, detour } = route(bus, at, bus.to, bus.way);
    if (!result.ok) return false;
    const { id } = bus;
    vehicles.destination[id] = bus.to;
    vehicles.route[id] = result.route;
    vehicles.routeStep[id] = 0;
    bus.detour = detour;
    bus.replan = false;
    bus.broken = false;
    hooks.plan(id, at.lane, at.positionM, reason);
    return true;
  }

  function sideOf(lane: CLane) {
    return compiled.drivingSide === 'right' ? lane.widthM : -lane.widthM;
  }
  const isKerb = (lane: CLane) =>
    (compiled.drivingSide === 'right' ? lane.right : lane.left) === -1;

  /** The place beside the lane that a bus on its way would take at its stop now: -1 for none, and it
   * stops in the lane. */
  function freePlace(bus: Bus, stop: StopAt, timeS: number) {
    const layover = bus.layoverUntilS > timeS + 2 * BAY_MOVE_S;
    const lane = compiled.lanes[stop.lane]!;
    if (!isKerb(lane)) return -1;
    const count = layover ? buses.length : stop.bayCapacity;
    const here = vehicles.lane[bus.id] === stop.lane ? vehicles.position[bus.id]! : -Infinity;
    for (let place = 0; place < count; place++) {
      const taken = buses.some(
        (other) =>
          other !== bus &&
          (other.phase === 'bay' || other.phase === 'pullIn') &&
          other.at!.stop === bus.stop &&
          other.place === place,
      );
      const frontM = stop.positionM - place * spacingM;
      if (frontM < lengthM) break;
      if (!taken && here <= frontM + 0.5) return place;
    }
    return layover ? 0 : -1;
  }

  /** Comes to stand at its stop: in the lane, or (`place`) about to slide into a bay. */
  function begin(bus: Bus, at: MoverPoint, timeS: number, place: number) {
    const { id } = bus;
    bus.at = { lane: at.lane, positionM: at.positionM, stop: bus.stop };
    bus.place = place;
    bus.sideM = sideOf(compiled.lanes[at.lane]!);
    bus.phase = place === -1 ? 'dwell' : 'pullIn';
    bus.doorsS = timeS + (place === -1 ? 0 : BAY_MOVE_S);
    vehicles.position[id] = at.positionM;
    vehicles.speed[id] = 0;
    hooks.transition(id, QUEUED_DESTINATION);
  }

  /** A call begins. `stays`: the bus stands there for the end of one run and the start of the next;
   * it waits for that off the lane. */
  function record(bus: Bus, timeS: number, untilS: number, stays: boolean) {
    bus.stays = stays;
    bus.calls.push({
      stop: loadedStops[bus.at!.stop]!,
      arriveS: timeS,
      readyS: untilS,
      departS: NaN,
      heldS: 0,
      inBay: bus.phase !== 'dwell',
      detour: stays ? null : hooks.missedTurn(bus.id) ? 'missed_turn' : bus.detour,
    });
  }

  /** Off its stop, to drive on or off the road. */
  function leaveStop(bus: Bus, timeS: number) {
    const call = bus.calls.at(-1);
    if (call && Number.isNaN(call.departS)) call.departS = timeS;
    bus.at = null;
    bus.layoverUntilS = -Infinity;
  }

  function offRoad(bus: Bus, timeS: number) {
    const { id } = bus;
    if (bus.at) leaveStop(bus, timeS);
    if (bus.phase !== 'off') {
      hooks.leaveLane(id);
      hooks.transition(id, COMPLETED);
      vehicles.arrived[id] = timeS;
      bus.exitedS = timeS;
    }
    vehicles.lane[id] = -1;
    vehicles.position[id] = 0;
    vehicles.speed[id] = 0;
    vehicles.route[id] = null;
    vehicles.jamS[id] = 0;
    bus.phase = 'off';
    bus.start = null;
  }

  function onRoad(bus: Bus, timeS: number) {
    if (bus.departedS === null) {
      bus.departedS = timeS;
      vehicles.departed[bus.id] = timeS;
    }
    bus.start = null;
  }

  /** Sends a bus to a stop or to where it leaves the road. */
  function go(bus: Bus, stop: number, to: number, way: number[] | null, timeS: number) {
    const before = { stop: bus.stop, to: bus.to, way: bus.way };
    const { id } = bus;
    Object.assign(bus, { stop, to, way });
    const none = () => {
      Object.assign(bus, before);
      return false;
    };
    if (bus.phase === 'off') {
      const from = bus.start!;
      if (from.stop === stop && !from.points.length) return true;
      const at = from.stop === -1 ? from.points : [stops[from.stop]].filter((at) => !!at);
      const ways = at.filter((point) => route(bus, point, to, way).result.ok);
      if (!ways.length) return none();
      if (from.stop === -1) from.points = ways;
      return true;
    }
    if (bus.phase === 'road') {
      if (before.to === to && vehicles.destination[id] === to && !bus.broken && !bus.replan)
        return true;
      const lane = compiled.lanes[vehicles.lane[id]!];
      const point = { lane: lane?.idx ?? -1, positionM: vehicles.position[id]! };
      if (!lane || hooks.inGroup(id)) {
        const exit = lane
          ? point
          : { lane: compiled.movements[-vehicles.lane[id]! - 1]!.toLane, positionM: 0 };
        if (!route(bus, exit, to, way).result.ok) return none();
        bus.replan = true;
        if (vehicles.destination[id] === -1) vehicles.destination[id] = to;
        return true;
      }
      return setWay(bus, point, 'edit') || none();
    }
    const { lane, positionM } = bus.at!;
    const { phase } = bus;
    if (!route(bus, bus.at!, to, way).result.ok) return none();
    if (phase === 'bay') {
      hooks.joinLane(id, { lane, positionM });
      bus.outS = timeS;
    }
    leaveStop(bus, timeS);
    vehicles.jamS[id] = 0;
    bus.phase = 'road';
    hooks.transition(id, DRIVING);
    setWay(bus, { lane, positionM });
    return true;
  }

  /** A bus waiting to come onto the road does, if it can. */
  function enter(bus: Bus, timeS: number) {
    const { id } = bus;
    const { points, stop } = bus.start!;
    if (stop !== -1) {
      const at = stops[stop];
      if (!at) return;
      if (stop === bus.stop && isKerb(compiled.lanes[at.lane]!)) {
        onRoad(bus, timeS);
        bus.place = freePlace(bus, at, timeS);
        if (bus.place === -1) bus.place = 0;
        bus.at = {
          lane: at.lane,
          positionM: Math.min(at.positionM, Math.max(lengthM, at.positionM - bus.place * spacingM)),
          stop,
        };
        bus.sideM = sideOf(compiled.lanes[at.lane]!);
        bus.phase = 'bay';
        bus.doorsS = timeS;
        vehicles.lane[id] = OFF_LANE;
        vehicles.position[id] = bus.at.positionM;
        hooks.transition(id, IN_LOT);
        return;
      }
      if (!hooks.gap(id, at)) return;
      onRoad(bus, timeS);
      bus.phase = 'road';
      hooks.joinLane(id, at);
      hooks.transition(id, DRIVING);
      if (stop === bus.stop) begin(bus, at, timeS, -1);
      else setWay(bus, at);
      return;
    }
    const at = points.find((point) => hooks.gap(id, point));
    if (!at) return;
    onRoad(bus, timeS);
    bus.phase = 'road';
    hooks.joinLane(id, at);
    hooks.transition(id, DRIVING);
    setWay(bus, at);
  }

  /** On its stop's lane: whether it has come to where it stands there. */
  function stand(bus: Bus, timeS: number) {
    const stop = stops[bus.stop];
    const { id } = bus;
    if (!stop || vehicles.state[id] !== DRIVING || vehicles.lane[id] !== stop.lane) return;
    if (bus.replan || vehicles.destination[id] !== stop.connector) return;
    // TASK-481: not on a pass of its stop's lane before the last.
    if (vehicles.routeStep[id] !== vehicles.route[id]!.roads.length - 1) return;
    const positionM = vehicles.position[id]!;
    const speed = vehicles.speed[id]!;
    const place = freePlace(bus, stop, timeS);
    const reached = (frontM: number) =>
      positionM >= frontM - 1e-9 || (speed <= 0.1 && positionM >= frontM - 0.05);
    if (positionM > stop.positionM + 0.5) return;
    if (place !== -1) {
      const frontM = stop.positionM - place * spacingM;
      if (!reached(frontM)) return;
      const near = Math.abs(positionM - frontM) <= 0.5;
      begin(bus, { lane: stop.lane, positionM: near ? frontM : positionM }, timeS, place);
      return;
    }
    if (reached(stop.positionM)) {
      begin(bus, stop, timeS, -1);
      return;
    }
    // Behind a bus that dwells here, where the stop holds more than one.
    const ahead = busOf(vehicles.previous[id]!);
    if (
      speed > 0.1 ||
      ahead?.phase !== 'dwell' ||
      ahead.at!.stop !== bus.stop ||
      ahead.at!.positionM - positionM > spacingM + 0.5 ||
      positionM < stop.positionM - (stop.capacity - 1) * spacingM - 0.5 ||
      !isClear(compiled, compiled.lanes[stop.lane]!, positionM, lengthM) ||
      buses.filter((b) => b.phase === 'dwell' && b.at!.stop === bus.stop).length >= stop.capacity
    )
      return;
    begin(bus, { lane: stop.lane, positionM }, timeS, -1);
  }

  function pose(bus: Bus) {
    const { lane: idx, positionM } = bus.at!;
    const lane = compiled.lanes[idx]!;
    const point = pointAtDistance(lane.polyline, lane.cumulative, positionM);
    const heading = headingAtDistance(lane.polyline, lane.cumulative, positionM);
    const x = point.x - Math.sin(heading) * bus.sideM;
    const y = point.y + Math.cos(heading) * bus.sideM;
    return { pose: { x, y, heading }, speed: 0, lane: idx };
  }

  const times = busTimes(compiled.transit!);
  const mover: BusMover = {
    times,
    hasStop: (stop) => !!stops[stop],
    leadS(from, stop) {
      const to = stops[stop];
      if (!to) return null;
      const ways = from.map((at) =>
        provider.route(compiled, freeFlow, request(firstId, at, to.connector)),
      );
      const s = Math.min(...ways.map((way) => (way.ok ? way.route.costS : Infinity)));
      return Number.isFinite(s) ? s : null;
    },
    state(block) {
      const bus = buses[block]!;
      if (bus.phase === 'off') return null;
      const field = vehicles.lane[bus.id]!;
      const speedMps = vehicles.speed[bus.id]!;
      const at = bus.at && { stop: bus.at.stop, sinceS: bus.doorsS };
      if (bus.phase === 'bay') return { ...pose(bus).pose, speedMps, at };
      const segment = compiled.lanes[field] ?? compiled.movements[-field - 1]!;
      const positionM = vehicles.position[bus.id]!;
      const { x, y } = pointAtDistance(segment.polyline, segment.cumulative, positionM);
      const heading = headingAtDistance(segment.polyline, segment.cumulative, positionM);
      return { x, y, heading, speedMps, at };
    },
    canEnter(block, place) {
      const bus = buses[block]!;
      if (place.kind !== 'road') return place.kind === 'stop';
      if (bus.phase === 'bay') {
        if (hooks.gap(bus.id, bus.at!)) return true;
        refused.add(bus);
        return false;
      }
      return bus.phase === 'dwell' || bus.phase === 'road';
    },
    command(block, command, timeS) {
      const bus = buses[block]!;
      const call = bus.calls.at(-1);
      switch (command.kind) {
        case 'leaveDepot':
          bus.start = { points: command.from ?? [], stop: command.stop ?? -1 };
          vehicles.speedFactor[bus.id] = bus.speedFactor;
          return true;
        case 'drive': {
          const done = go(
            bus,
            command.stop,
            stops[command.stop]!.connector,
            command.roads ?? null,
            timeS,
          );
          if (done) bus.layoverUntilS = command.layoverUntilS ?? -Infinity;
          return done;
        }
        case 'dwell':
          if (call && Number.isNaN(call.departS)) {
            call.departS = timeS;
            record(bus, timeS, command.untilS, true);
          } else record(bus, timeS, command.untilS, false);
          return true;
        case 'hold':
          call!.heldS = command.untilS - call!.readyS;
          call!.readyS = command.untilS;
          if (
            bus.phase === 'dwell' &&
            bus.stays &&
            command.untilS > timeS + 2 * BAY_MOVE_S &&
            isKerb(compiled.lanes[bus.at!.lane]!)
          ) {
            bus.phase = 'pullIn';
            bus.place = 0;
            bus.doorsS = timeS + BAY_MOVE_S;
            call!.inBay = true;
          }
          return true;
        case 'limit':
          vehicles.speedFactor[bus.id] = bus.speedFactor * command.factor;
          return true;
        case 'finish': {
          const points = command.to ?? [];
          if (!points.length || bus.phase === 'off') {
            offRoad(bus, timeS);
            return true;
          }
          const ends = compiled.connectors.filter(
            (c) =>
              c.id.startsWith('bus:') &&
              points.some((p) => p.lane === c.lane && p.positionM === c.positionM),
          );
          return ends.some((c) => go(bus, -1, c.idx, command.roads ?? null, timeS));
        }
        default:
          return false;
      }
    },
  };
  const operations = createBusOperations(compiled, plan, mover, scenario.startS);

  /** Buses the engine took off the road, as it does a car whose road is gone. */
  function takeOut() {
    for (const [block, bus] of buses.entries()) {
      if (bus.phase === 'off' || vehicles.state[bus.id] !== FAILED) continue;
      bus.phase = 'off';
      bus.at = null;
      operations.lost(block, vehicles.failReason[bus.id]!);
    }
  }

  return {
    operations,
    count: buses.length,
    get onRoad() {
      let count = 0;
      for (const { phase } of buses) if (phase !== 'off') count++;
      return count;
    },
    /** The route of a bus that left its way, from the start of a lane. */
    route(id: number, at: MoverPoint): RouteResult {
      const bus = busOf(id)!;
      return route(bus, at, vehicles.destination[id]!, bus.way).result;
    },
    /** Before the cars come onto the road: a bus that waits to takes the gap an origin's queue
     * would. */
    enter(timeS: number) {
      for (const bus of buses) if (bus.start && bus.to !== -1) enter(bus, timeS);
    },
    /** A vehicle at its destination: true if it is a bus. */
    atStop(id: number, connector: CConnector | undefined, timeS: number) {
      const bus = busOf(id);
      if (!bus) return false;
      if (bus.phase === 'road' && connector?.idx === bus.to && !bus.replan) {
        if (bus.stop === -1) {
          vehicles.position[id] = connector.positionM;
          offRoad(bus, timeS);
          return true;
        }
        stand(bus, timeS);
        // Past its stop, too fast to stand there: it goes round again.
        if (bus.phase === 'road' && vehicles.position[id]! > connector.positionM + 0.5)
          bus.replan = true;
      }
      // TASK-481: the engine takes no movement on for a vehicle at its destination, so one that
      // does not stand there goes no farther than its lane's end.
      const lane = compiled.lanes[vehicles.lane[id]!];
      if (lane && vehicles.state[id] === DRIVING && vehicles.position[id]! > lane.lengthM) {
        vehicles.position[id] = lane.lengthM;
        vehicles.speed[id] = 0;
      }
      return true;
    },
    /** After the commit. */
    step(timeS: number) {
      takeOut();
      for (const bus of buses) {
        const { id } = bus;
        if (bus.phase === 'pullIn' && timeS >= bus.doorsS - 1e-9) {
          hooks.leaveLane(id);
          hooks.transition(id, IN_LOT);
          bus.phase = 'bay';
        } else if (bus.phase === 'road') {
          const lane = compiled.lanes[vehicles.lane[id]!];
          if (bus.replan && lane && !hooks.inGroup(id))
            setWay(bus, { lane: lane.idx, positionM: vehicles.position[id]! }, 'edit');
          if (bus.stop !== -1) stand(bus, timeS);
        } else if (bus.phase === 'bay') {
          const call = bus.calls.at(-1);
          if (
            call &&
            bus.waited !== call &&
            Number.isNaN(call.departS) &&
            timeS - call.readyS >= busDefaults.blockedS - 1e-9
          ) {
            bus.waited = call;
            bus.jams.push({ timeS, segment: compiled.lanes[bus.at!.lane]!.id });
          }
        }
      }
      refused.clear();
      operations.step(timeS);
      for (const bus of buses)
        if (!refused.has(bus)) bus.asksSinceS = NaN;
        else if (Number.isNaN(bus.asksSinceS)) bus.asksSinceS = timeS;
    },
    /** The buses that ask for a gap out of their bay, where drivers let them out. */
    asking: (): BusAsking[] =>
      buses.flatMap(({ id, at, phase, asksSinceS }) =>
        phase === 'bay' && !Number.isNaN(asksSinceS) && stops[at!.stop]?.letOut
          ? [{ id, lane: at!.lane, positionM: at!.positionM, sinceS: asksSinceS }]
          : [],
      ),
    /** The standing obstacle, ahead along its lane or movement, that brings a bus to its stop. It
     * counts from the segment before the stop's road. On that road but not in the stop's lane,
     * the bus goes no farther than the stop until it has changed over, and asks for no junction. */
    stopAhead(
      id: number,
      timeS: number,
      lane: CLane | undefined,
      path: CMovement | null,
      movement?: CMovement,
    ) {
      const bus = busOf(id);
      const at = stops[bus?.stop ?? -1];
      if (!bus || !at || bus.replan) return Infinity;
      const road = compiled.lanes[at.lane]!.road;
      const { minGapM } = params.idm;
      const last = vehicles.route[id]!.roads.length - 1;
      const step = vehicles.routeStep[id]!;
      const place = freePlace(bus, at, timeS);
      const frontM = at.positionM - Math.max(0, place) * spacingM;
      if (lane && step === last && lane.road === road) {
        if (at.positionM < vehicles.position[id]!) return Infinity;
        if (lane.idx === at.lane) return frontM + minGapM;
        hooks.hold(id);
        return at.positionM;
      }
      const along = path ?? movement;
      if (step !== last - 1 || !along || compiled.lanes[along.toLane]!.road !== road)
        return Infinity;
      return (lane?.lengthM ?? 0) + along.lengthM + frontM + minGapM;
    },
    /** Out of a bay it joins the lane's traffic as a car does that leaves a parking space. */
    inBay: (id: number) => busOf(id)?.phase === 'bay',
    /** Standing at a stop in its lane. */
    standing: (id: number) => {
      const phase = busOf(id)?.phase;
      return phase === 'dwell' || phase === 'pullIn';
    },
    get anyStanding() {
      return buses.some(({ phase }) => phase === 'dwell' || phase === 'pullIn');
    },
    /** The pose of a bus standing in its bay, off the lanes. */
    pose(id: number) {
      const bus = busOf(id);
      return bus?.phase === 'bay' ? pose(bus) : undefined;
    },
    /** How far right of its lane's centre a bus is as it pulls in or out of a bay. */
    lateralM(id: number, timeS: number) {
      const bus = busOf(id);
      if (bus?.phase === 'pullIn') return bus.sideM * (1 - (bus.doorsS - timeS) / BAY_MOVE_S);
      const left = bus?.phase === 'road' ? 1 - (timeS - bus.outS) / BAY_MOVE_S : 0;
      return left > 0 ? bus!.sideM * left : 0;
    },
    /** Whether the gridlock rule must leave this vehicle on the road: no bus respawns. */
    spare(id: number, timeS: number) {
      const bus = busOf(id);
      if (!bus) return false;
      bus.sparedJams++;
      const field = vehicles.lane[id]!;
      const segment = compiled.lanes[field] ?? compiled.movements[-field - 1]!;
      bus.jams.push({ timeS, segment: segment.id });
      vehicles.jamS[id] = 0;
      return true;
    },
    needsRestart: (next: CompiledCity, timeS: number) => operations.needsRestart(next, timeS),
    /** The city of an edit, before the engine places its vehicles on it. `lane`, `road`: where an
     * old one is now, or -1. */
    patch(next: CompiledCity, lane: (old: number) => number) {
      compiled = next;
      readCity();
      for (const bus of buses) {
        if (bus.phase === 'bay') {
          const mapped = lane(bus.at!.lane);
          if (mapped === -1) {
            vehicles.state[bus.id] = FAILED;
            vehicles.failReason[bus.id] = 'stranded';
          } else {
            const { stopM } = compiled.lanes[mapped]!;
            bus.at = { ...bus.at!, lane: mapped, positionM: Math.min(bus.at!.positionM, stopM) };
          }
        }
        if (bus.start && bus.start.stop === -1)
          bus.start.points = bus.start.points.flatMap((p) => {
            const mapped = lane(p.lane);
            return mapped === -1 ? [] : [{ lane: mapped, positionM: p.positionM }];
          });
      }
    },
    /** The connector a bus is sent to, in the city of the edit: -1 if it is gone. */
    destination(id: number, mapped: number) {
      const bus = busOf(id)!;
      bus.to = bus.stop === -1 ? mapped : (stops[bus.stop]?.connector ?? -1);
      return bus.to;
    },
    /** Its place on the road after the edit, and whether the edit touched its route. */
    placed(id: number, at: MoverPoint, broken: boolean) {
      const bus = busOf(id)!;
      bus.broken ||= broken;
      if (!bus.at) return;
      if (at.lane >= 0) bus.at = { ...bus.at, ...at };
      else {
        // Out of its stop's lane, onto a junction: it has nowhere to stand.
        bus.phase = 'road';
        bus.at = null;
        bus.replan = true;
        hooks.transition(id, DRIVING);
      }
    },
    /** After the engine has placed its vehicles. */
    patched(road: (old: number) => number, timeS: number) {
      takeOut();
      operations.patch(compiled, road, timeS);
    },
    detail(id: number): BusDetail | undefined {
      return busOf(id) && operations.detail(id - firstId);
    },
    blockOf: (id: number) => busOf(id)?.block,
    records: (): BusRecord[] =>
      buses.map(({ id, block, calls, sparedJams, departedS, exitedS }) => ({
        id: block,
        vehicle: id + 1,
        departedS,
        exitedS,
        calls: calls.map((call) => ({ ...call })),
        sparedJams,
      })),
    metrics(): BusMetrics {
      const reasons = (list: (string | null)[]) => {
        const counts: Record<string, number> = {};
        for (const reason of list) if (reason) counts[reason] = (counts[reason] ?? 0) + 1;
        return counts;
      };
      const runs = operations.ledger.records();
      return {
        buses: buses.length,
        onRoad: this.onRoad,
        ledger: operations.ledger.totals(),
        cancelled: reasons(runs.map(({ reason }) => reason)),
        skipped: reasons(runs.flatMap(({ calls }) => calls.map(({ skipped }) => skipped))),
        detours: reasons(buses.flatMap(({ calls }) => calls.map(({ detour }) => detour))),
        blocked: buses.flatMap(({ id, block, jams }) =>
          jams.map((jam) => ({ vehicle: id + 1, block, ...jam })),
        ),
      };
    },
    hash(hash: number) {
      const word = (value: number) => {
        hash = Math.imul(hash ^ (value | 0), 0x01000193);
      };
      for (const bus of buses) {
        word(phases.indexOf(bus.phase));
        word(bus.stop);
        word(bus.place);
        word(Math.round(bus.doorsS * 10));
      }
      operations.hash(word);
      return hash >>> 0;
    },
  };
}
export type Buses = ReturnType<typeof createBuses>;
