import { headingAtDistance, pointAtDistance } from '../geo/polyline';
import type { CConnector, CLane, CMovement, CompiledCity } from '../network';
import type { LaneId, SimParams, TripRequest } from '../schema';
import { DRIVING, IN_LOT, QUEUED_DESTINATION, type TripState, type Vehicles } from './vehicle';

// TASK-424: a bus driving and stopping prototype. A bus is an ordinary vehicle of class `bus`
// whose destination is its next stop; the engine drives it as it drives any car. Nothing here
// runs unless the load input names bus runs.

export interface BusPoint {
  laneId: LaneId;
  /** Where the front of the bus stands, along the lane. */
  positionM: number;
}

export interface BusCall extends BusPoint {
  /** Seconds at the stop, or a function of the arrival time. It must be deterministic. */
  dwellS: number | ((arriveS: number) => number);
  /** `lane`: the bus dwells in its lane. `layby`: beside it, in a bay for one bus. */
  bay: 'lane' | 'layby';
  /** Scheduled departure. An early bus waits for it at a timing point only. */
  departS?: number;
  timingPoint?: boolean;
}

export interface BusRun {
  id: string;
  departS: number;
  start: BusPoint;
  stops: BusCall[];
  /** Where the bus leaves the run, at speed. */
  exit: BusPoint;
}

export interface BusCallRecord {
  arriveS: number;
  /** The dwell and any wait for the timetable are over. */
  readyS: number;
  /** It moves on: at `readyS` in the lane, later out of a bay without a gap. NaN until then. */
  departS: number;
  /** Of the dwell, the wait for the timetable. */
  heldS: number;
  /** It stood in the bay, not in the lane. */
  inBay: boolean;
  /** It came by a missed turn or a head detour, not by its planned way. */
  detoured: boolean;
}

export interface BusRecord {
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
const UNLIMITED_PER_MIN = 1e6;

interface LoadInput {
  compiled: CompiledCity;
  trips: TripRequest[];
  buses?: BusRun[];
}

/** The input with a trip, a gateway place and connectors (start, stops, exit) appended for each
 * run, so that buses spawn, route and arrive as cars do. Nothing before them changes index. */
export function withBuses<T extends LoadInput>(input: T, lengthM: number): T {
  const { compiled, buses = [] } = input;
  const places = compiled.places.slice();
  const connectors = compiled.connectors.slice();
  const index = {
    ...compiled.index,
    place: new Map(compiled.index.place),
    connector: new Map(compiled.index.connector),
  };
  const trips = input.trips.slice();
  for (const run of buses) {
    const id = `bus:${run.id}`;
    const place = places.length;
    if (index.place.has(id)) throw new Error(`Bus run ${run.id}: the id is taken`);
    if (!run.stops.length) throw new Error(`Bus run ${run.id}: no stops`);
    const add = (name: string, at: BusPoint, direction: CConnector['direction'], rearM: number) => {
      const lane = compiled.lanes[compiled.index.lane.get(at.laneId) ?? -1];
      if (!lane?.allowed.includes('bus'))
        throw new Error(`Bus run ${run.id}: no bus may use lane ${at.laneId} (${name})`);
      if (at.positionM < rearM || at.positionM > lane.stopM)
        throw new Error(`Bus run ${run.id}: ${name} at ${at.positionM} m does not fit its lane`);
      const idx = connectors.length;
      index.connector.set(`${id}:${name}`, idx);
      connectors.push({
        idx,
        id: `${id}:${name}`,
        place,
        lane: lane.idx,
        positionM: at.positionM,
        direction,
        throughputPerMin: UNLIMITED_PER_MIN,
      });
      return { idx, lane };
    };
    const start = add('start', run.start, 'out', lengthM);
    run.stops.forEach((stop, i) => {
      const { lane } = add(`stop ${i}`, stop, 'in', lengthM);
      const kerb = compiled.drivingSide === 'right' ? lane.right : lane.left;
      if (stop.bay === 'layby' && kerb !== -1)
        throw new Error(`Bus run ${run.id}: stop ${i} has a bay but is not on the kerb lane`);
    });
    const exit = add('exit', run.exit, 'in', 0);
    index.place.set(id, place);
    places.push({
      idx: place,
      id,
      kind: 'gateway',
      centroid: start.lane.polyline[0]!,
      connectorsIn: [exit.idx],
      connectorsOut: [start.idx],
      capacity: null,
      events: [],
    });
    trips.push({
      id,
      personId: null,
      originPlaceId: id,
      destinationPlaceId: id,
      departS: run.departS,
      mode: 'car',
      vehicleClass: 'bus',
      purpose: 'private',
      legs: [],
    });
  }
  return { ...input, compiled: { ...compiled, places, connectors, index }, trips };
}

interface Hooks {
  /** Sets the route from a point of a lane to the vehicle's destination; false without one. */
  route(id: number, lane: number, positionM: number): boolean;
  /** Plans the lane for that route, with the last leg's missed turns forgotten. */
  setOff(id: number, lane: number, positionM: number): void;
  /** Out of its lane. */
  leaveLane(id: number): void;
  /** Back into it, standing. */
  joinLane(id: number, at: CConnector): void;
  gap(id: number, at: CConnector): boolean;
  /** Keeps the bus on its lane this step: it needs another one before it may go on. */
  hold(id: number): void;
  transition(id: number, state: TripState): void;
  detoured(id: number): boolean;
}

const [ROAD, DWELL, PULL_IN, BAY] = [0, 1, 2, 3] as const;

/** The runs of a loaded engine. The vehicles from `firstId` on are the buses, in run order. */
export function createBuses(
  compiled: CompiledCity,
  runs: BusRun[],
  firstId: number,
  vehicles: Vehicles,
  params: SimParams,
  hooks: Hooks,
) {
  const buses = runs.map((run, i) => {
    const at = (name: string) =>
      compiled.connectors[compiled.index.connector.get(`bus:${run.id}:${name}`)!]!;
    return {
      run,
      id: firstId + i,
      points: [...run.stops.map((_, k) => at(`stop ${k}`)), at('exit')],
      start: at('start'),
      /** The point it stands at or drives to; the last one is the exit. */
      next: 0,
      phase: ROAD as 0 | 1 | 2 | 3,
      doorsS: 0,
      outS: -Infinity,
      calls: [] as BusCallRecord[],
      sparedJams: 0,
    };
  });
  type Bus = (typeof buses)[number];
  const bays = new Set<string>();
  const bayOf = (at: CConnector) => `${at.lane}:${at.positionM}`;
  const busOf = (id: number): Bus | undefined => buses[id - firstId];
  const toStop = (bus: Bus) => bus.next < bus.run.stops.length;

  for (const { run, id, start, points } of buses) {
    let from = start;
    for (const to of points) {
      vehicles.destination[id] = to.idx;
      if (!hooks.route(id, from.lane, from.positionM))
        throw new Error(`Bus run ${run.id}: no way from ${from.id} to ${to.id}`);
      from = to;
    }
    vehicles.route[id] = null;
    vehicles.destination[id] = points[0]!.idx;
  }

  function kerbwardM(lane: CLane) {
    return compiled.drivingSide === 'right' ? lane.widthM : -lane.widthM;
  }

  /** Begins a dwell, ends it, or moves between lane and bay. */
  function stand(bus: Bus, timeS: number) {
    const { id } = bus;
    const at = bus.points[bus.next]!;
    const stop = bus.run.stops[bus.next]!;
    if (bus.phase === ROAD) {
      // A bay holds one bus; with it taken, the next one dwells in the lane and then goes first.
      const inBay = stop.bay === 'layby' && !bays.has(bayOf(at));
      if (inBay) bays.add(bayOf(at));
      bus.phase = inBay ? PULL_IN : DWELL;
      bus.doorsS = timeS + (inBay ? BAY_MOVE_S : 0);
      const dwellS = typeof stop.dwellS === 'number' ? stop.dwellS : stop.dwellS(timeS);
      const doneS = bus.doorsS + dwellS;
      const readyS = stop.timingPoint ? Math.max(doneS, stop.departS ?? -Infinity) : doneS;
      bus.calls.push({
        arriveS: timeS,
        readyS,
        departS: NaN,
        heldS: readyS - doneS,
        inBay,
        detoured: hooks.detoured(id),
      });
      hooks.transition(id, QUEUED_DESTINATION);
    }
    const call = bus.calls.at(-1)!;
    if (bus.phase === PULL_IN && timeS >= bus.doorsS - 1e-9) {
      hooks.leaveLane(id);
      hooks.transition(id, IN_LOT);
      bus.phase = BAY;
    }
    if (bus.phase === PULL_IN || timeS < call.readyS - 1e-9) return;
    if (bus.phase === BAY) {
      if (!hooks.gap(id, at)) return;
      bays.delete(bayOf(at));
      hooks.joinLane(id, at);
      bus.outS = timeS;
    }
    call.departS = timeS;
    vehicles.freeFlow[id] = vehicles.freeFlow[id]! + call.readyS - call.arriveS;
    vehicles.jamS[id] = 0;
    bus.phase = ROAD;
    vehicles.destination[id] = bus.points[++bus.next]!.idx;
    if (!hooks.route(id, at.lane, at.positionM))
      throw new Error(`Bus run ${bus.run.id}: its way to ${bus.points[bus.next]!.id} is gone`);
    hooks.transition(id, DRIVING);
    hooks.setOff(id, at.lane, at.positionM);
  }

  return {
    /** A vehicle at its destination: true while it is a bus at a stop. */
    atStop(id: number, timeS: number) {
      const bus = busOf(id);
      if (!bus || !toStop(bus)) return false;
      stand(bus, timeS);
      return true;
    },
    /** After the commit: buses in bays have no place in the lanes' order. */
    step(timeS: number) {
      for (const bus of buses) if (bus.phase === BAY) stand(bus, timeS);
    },
    /** The standing obstacle, ahead along its lane or movement, that brings a bus to its stop. It
     * counts from the segment before the stop's road. On that road but not in the stop's lane,
     * the bus goes no farther than the stop until it has changed over, and asks for no junction. */
    stopAhead(id: number, lane: CLane | undefined, path: CMovement | null, movement?: CMovement) {
      const bus = busOf(id);
      if (!bus || !toStop(bus)) return Infinity;
      const at = bus.points[bus.next]!;
      const road = compiled.lanes[at.lane]!.road;
      const { minGapM } = params.idm;
      const last = vehicles.route[id]!.roads.length - 1;
      const step = vehicles.routeStep[id]!;
      if (lane && step === last && lane.road === road) {
        if (at.positionM < vehicles.position[id]!) return Infinity;
        if (lane.idx === at.lane) return at.positionM + minGapM;
        hooks.hold(id);
        return at.positionM;
      }
      const along = path ?? movement;
      if (step !== last - 1 || !along || compiled.lanes[along.toLane]!.road !== road)
        return Infinity;
      return (lane?.lengthM ?? 0) + along.lengthM + at.positionM + minGapM;
    },
    inBay: (id: number) => busOf(id)?.phase === BAY,
    /** The pose of a bus standing in its bay, off the lanes. */
    pose(id: number) {
      const bus = busOf(id);
      if (bus?.phase !== BAY) return undefined;
      const at = bus.points[bus.next]!;
      const lane = compiled.lanes[at.lane]!;
      const point = pointAtDistance(lane.polyline, lane.cumulative, at.positionM);
      const heading = headingAtDistance(lane.polyline, lane.cumulative, at.positionM);
      const side = kerbwardM(lane);
      const x = point.x - Math.sin(heading) * side;
      const y = point.y + Math.cos(heading) * side;
      return { pose: { x, y, heading }, speed: 0, lane: lane.idx };
    },
    /** How far right of its lane's centre a bus is as it pulls in or out of a bay. */
    lateralM(id: number, timeS: number) {
      const bus = busOf(id);
      if (bus?.phase === PULL_IN)
        return (
          kerbwardM(compiled.lanes[bus.points[bus.next]!.lane]!) *
          (1 - (bus.doorsS - timeS) / BAY_MOVE_S)
        );
      const left = bus ? 1 - (timeS - bus.outS) / BAY_MOVE_S : 0;
      if (bus?.phase !== ROAD || left <= 0) return 0;
      return kerbwardM(compiled.lanes[bus.points[bus.next - 1]!.lane]!) * left;
    },
    /** Whether the gridlock rule must leave this vehicle on the road: no bus respawns. */
    spare(id: number) {
      const bus = busOf(id);
      if (!bus) return false;
      bus.sparedJams++;
      vehicles.jamS[id] = 0;
      return true;
    },
    records: (): BusRecord[] =>
      buses.map(({ run, id, calls, sparedJams }) => ({
        id: run.id,
        vehicle: id + 1,
        departedS: Number.isNaN(vehicles.departed[id]) ? null : vehicles.departed[id]!,
        exitedS: Number.isNaN(vehicles.arrived[id]) ? null : vehicles.arrived[id]!,
        calls: calls.map((call) => ({ ...call })),
        sparedJams,
      })),
    hash(hash: number) {
      for (const bus of buses)
        for (const value of [bus.next, bus.phase, Math.round((bus.calls.at(-1)?.readyS ?? 0) * 10)])
          hash = Math.imul(hash ^ value, 0x01000193);
      return hash >>> 0;
    },
  };
}
