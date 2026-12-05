import { distance, nearestOnPolyline } from '../geo/polyline';
import { createRandom } from '../geo/random';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import { serviceDwellS, trainPoseAt, trainRunId } from '../network/trains';
import {
  PLATFORM_DETOUR,
  transitNetwork,
  type BusNetwork,
  type TransitKind,
  type TransitNetwork,
} from '../routing/transit';
import type { SimParams } from '../schema';
import { trainBoarding, type BusRiders, type BusService } from '../transit/boarding';
import type { Trains } from './trains/engine';

/** TASK-174: places per vehicle at full population (`personsPerResident` 1), scaled like demand. A
 * 36 m four-section tram about 210 (Munich's Avenio), a 135 m two-unit S-Bahn 2 x 544 (ET 423).
 * TASK-455: a 12 m bus 32 seated and 51 standing (CaetanoBus e.City Gold 12 m, data sheet,
 * https://caetanobus.pt/wp-content/uploads/2025/06/e.City-Gold-12m_EN.pdf, whose 85 count the driver
 * and a wheelchair too), where the plan's vehicle type names no places or assumes them. */
export const TRANSIT_CAPACITY: Record<TransitKind, number> = {
  bus: 83,
  tram: 210,
  sbahn: 1088,
};
/** A rider who has waited this long gives up and walks on from the stop. */
export const MAX_WAIT_S = 30 * 60;
/** Public ids of riders on platforms in the walker snapshot start above the walkers'. */
export const TRANSIT_RIDER_ID = 2 ** 30;

/** A run of a route the simulation is running: its departure index, cycle and age. */
export interface TransitService {
  departure: number;
  cycle: number;
  ageS: number;
  /** TASK-455: a train with a state of its own. Its age is that of the stop it last reached, and it
   * leaves that stop then, NaN once it has; `hold`: not before. */
  call?: { departS: number; hold: (untilS: number) => void };
}

export interface TransitRiderInput {
  personId: string;
  tripId: string;
  /** Where the rider steps off the walk network onto the platform. */
  from: Vec2;
  stop: number;
  /** Routes that reach `toStop` from `stop`; the rider boards the first with room. */
  routes: readonly number[];
  toStop: number;
  /** Where the rider walks to off the platform at `toStop`. */
  exit: Vec2;
  timeS: number;
  onBoard: (timeS: number, vehicle: string, line: string) => void;
  /** Off at a stop: `toStop`, or another where a bus did not call there. */
  onAlight: (timeS: number, stop: number) => void;
  onGiveUp: (timeS: number) => void;
  /** TASK-455: the run they plan to take. */
  run?: string;
  /** TASK-455: that run will not come; `gone`: nor will another, the stop is gone. Asked once: where
   * the rider goes now, or whether they wait on or leave. */
  onFail?: (timeS: number, gone: boolean) => TransitTarget | 'wait' | 'leave';
}
export type TransitTarget = Pick<TransitRiderInput, 'routes' | 'toStop' | 'exit' | 'run'>;

/** A TASK-128 rider: where it gets off, and where its walk out starts (null: no walk route). */
interface Expected {
  personId: string;
  arrivalS: number;
  walkS: number;
  door: Vec2;
  exit: () => Vec2 | null;
  onOff: ((timeS: number) => void) | null;
}

type Phase = 'platform' | 'waiting' | 'boarding' | 'aboard' | 'alighting' | 'done';
interface Rider {
  personId: string;
  tripId: string;
  /** TASK-128's station riders: seated in the S-Bahn, outside the mode choice. */
  background: boolean;
  phase: Phase;
  stop: number;
  routes: readonly number[];
  toStop: number;
  exit: Vec2;
  spot: Vec2;
  from: Vec2;
  /** Getting off: the points walked between the door (`from`) and `exit`. */
  via: Vec2[];
  to: Vec2;
  startS: number;
  endS: number;
  waitSinceS: number;
  vehicle: string | null;
  /** On a bus: the call to get off at, and whether they were set down short of it. */
  toCall: number;
  asked: boolean;
  input: TransitRiderInput | null;
  /** A TASK-128 rider's walk out may start. */
  onOff: ((timeS: number) => void) | null;
}
interface Vehicle {
  key: string;
  id: string;
  line: number;
  departure: number;
  cycle: number;
  ageS: number;
  /** TASK-455: a bus's run, else -1; the stop it last called at; until when persons are in its doors;
   * and who came aboard and was left there. */
  run: number;
  stop: number;
  busyS: number;
  boarded: number;
  denied: number;
  aboard: number[];
  /** Background riders who come in on this run, by the visit where they alight. */
  seated: boolean;
}

export interface TransitMetrics {
  /** Per line: boardings and alightings of persons in the mode choice and of TASK-128's riders,
   * and the most riders aboard at once. */
  lines: {
    route: number;
    name: string;
    kind: TransitKind;
    capacity: number;
    boardings: number;
    alightings: number;
    riderBoardings: number;
    riderAlightings: number;
    peakLoad: number;
  }[];
  stops: { id: string; name: string; boardings: number; alightings: number }[];
  waits: { count: number; meanS: number; maxS: number };
  /** Riders left on the platform because a vehicle they could take was full. */
  deniedBoardings: number;
  /** Riders who waited `MAX_WAIT_S` and walked on. */
  gaveUp: number;
  /** TASK-455: riders set down at another stop than theirs, where their bus called no more. */
  setDown?: number;
  waiting: number;
  aboard: number;
}

export interface TransitSnapshot {
  /** Riders on platforms, drawn like walkers: walking on or off the platform, or waiting. */
  count: number;
  id: Uint32Array;
  x: Float32Array;
  y: Float32Array;
  heading: Float32Array;
  state: Uint8Array;
  layer: Int8Array;
  /** Vehicles in service with riders' person ids, keyed by their train pose id. */
  vehicles: { id: string; capacity: number; riders: string[] }[];
}

/** The runs the timetable puts in service at `timeS` (where no crossing controller holds any). */
export function scheduledServices(network: TransitNetwork, timeS: number): TransitService[] {
  const { table } = network;
  const result: TransitService[] = [];
  for (const line of network.lines) {
    const route = table.routes[line.route]!;
    table.departures.forEach((departure, index) => {
      if (departure.route !== line.route) return;
      const newest = Math.floor((timeS - departure.timeS) / table.periodS);
      for (let k = newest; k >= newest - Math.ceil(route.durationS / table.periodS); k--) {
        const ageS = timeS - departure.timeS - k * table.periodS;
        if (ageS >= 0 && ageS < route.durationS) result.push({ departure: index, cycle: k, ageS });
      }
    });
  }
  return result;
}

/** TASK-455: the stateful trains in the map or due and outside it, by the stops they have called at. */
export function trainServices(
  trains: Pick<Trains, 'active' | 'layout' | 'holdUntil'>,
  { routes }: Pick<TransitNetwork['table'], 'routes'>,
): TransitService[] {
  return trains.active().map((run) => {
    const { stops } = trains.layout.lines[run.route]!.motion;
    const stands = !Number.isNaN(run.leaveS);
    const last = stops
      .slice(0, run.stop + Number(stands))
      .findLast(({ stop }) => stop !== -1)?.stop;
    const at = stands && stops[run.stop]!.stop !== -1;
    return {
      departure: run.departure,
      cycle: run.cycle,
      ageS: last === undefined ? -1 : routes[run.route]!.stops[last]!.arrivalS,
      call: {
        departS: at ? Math.max(run.leaveS, run.holdUntilS) : NaN,
        hold: (untilS) => trains.holdUntil(run.seq, untilS),
      },
    };
  });
}

const lerp = (a: Vec2, b: Vec2, f: number) => ({
  x: a.x + (b.x - a.x) * f,
  y: a.y + (b.y - a.y) * f,
});

/**
 * TASK-174: riders on platforms and in vehicles. The vehicles are the runs the simulation runs
 * (`services`, the crossing controller's clocks or the timetable). A rider walks from the walk
 * network to a spot on the platform and waits; a standing run of one of the rider's routes with room
 * takes them (a full one leaves them for the next); they walk to its nearest door and are aboard.
 * When the run arrives at their stop they get off at a door along it and walk off the platform.
 */
export function createTransit(
  city: CompiledCity,
  network: TransitNetwork,
  params: SimParams,
  scenarioSeed: number,
  personsPerResident: number,
  services: (timeS: number) => TransitService[],
  /** TASK-455: the trains keep no timetable, so their riders wait for them: TASK-128's walks out
   * start when the train has come, and on the platform they give up as others do. */
  stateful = false,
  /** TASK-455: the buses on the road, and what their network is built from. */
  buses: { plan: BusNetwork; service: () => BusService } | null = null,
) {
  const rail = city.rail!;
  const { table, lines } = network;
  let { stops } = network;
  const lineOf = new Map(lines.map((line, l) => [line.route, l]));
  const patternOf = (line: number) => lines[line]!.route - table.routes.length;
  function typeOf(line: number) {
    const { patterns, lines: planned, vehicleTypes } = buses!.plan.transit;
    return vehicleTypes[planned[patterns[patternOf(line)]!.line]!.vehicleType]!;
  }
  /** Places that a generated type only assumes are none. */
  function placesOf(line: number) {
    const { kind } = lines[line]!;
    const { places, provenance } = kind === 'bus' ? typeOf(line) : {};
    const named = provenance?.inferred?.includes('places') ? 0 : places;
    return named || TRANSIT_CAPACITY[kind];
  }
  /** Seconds in the doors, by person. */
  function boardingOf(line: number) {
    const { kind } = lines[line]!;
    if (kind !== 'bus') return trainBoarding[kind];
    const { boardSPerPerson, alightSPerPerson } = typeOf(line);
    return { boardS: boardSPerPerson, alightS: alightSPerPerson };
  }
  const capacityOf = (line: number) => Math.max(1, Math.round(placesOf(line) * personsPerResident));
  const runs = buses?.plan.runs ?? [];
  const runOf = new Map(runs.map(({ id, idx }) => [id, idx]));
  const busKey = (run: number) => `b${run}`;
  const busStops = buses?.plan.transit.stops.map(({ id }) => network.index.get(id) ?? -1) ?? [];
  const speed = params.walkSpeedMps;
  const riders: Rider[] = [];
  /** Riders on platforms (walking on, waiting, boarding, walking off); those who came during a
   * step join at its end. */
  const active: number[] = [];
  const arrived: number[] = [];
  const denied = new Set<string>();
  const waiting: number[][] = stops.map(() => []);
  const vehicles = new Map<string, Vehicle>();
  /** TASK-128 riders by the stop and second their train arrives, for seating them on board. */
  const expected = new Map<string, Expected[]>();
  const random = createRandom(scenarioSeed).derive('transit');
  const counts = {
    lines: lines.map(() => ({ boardings: 0, alightings: 0, rider: [0, 0], peak: 0 })),
    stops: stops.map(() => ({ boardings: 0, alightings: 0 })),
    waits: [] as number[],
    denied: 0,
    gaveUp: 0,
    setDown: 0,
  };
  let choiceRiders = 0;
  let stepped = false;
  let lastS = 0;

  /** A spot on the platform, drawn per person and stop: platforms are small convex shapes. */
  function spotOn(stop: number, personId: string) {
    const draw = random.derive(personId).derive(stop);
    const { shape, centre } = stops[stop]!;
    if (shape.length === 1) return shape[0]!;
    const corner = shape[Math.floor(draw.next() * shape.length)]!;
    return lerp(centre, corner, 0.7 * draw.next());
  }
  function body(vehicle: Vehicle): Vec2[] {
    if (vehicle.run !== -1) {
      const service = buses!.service();
      const under = service.under(vehicle.run);
      const at = under && service.state(under.block);
      if (!at) return [];
      const { lengthM, widthM } = typeOf(vehicle.line);
      const side = (city.drivingSide === 'right' ? widthM : -widthM) / 2;
      const [dx, dy] = [Math.cos(at.heading), Math.sin(at.heading)];
      const front = { x: at.x - dy * side, y: at.y + dx * side };
      return [{ x: front.x - dx * lengthM, y: front.y - dy * lengthM }, front];
    }
    const pose = trainPoseAt(rail, table, vehicle.departure, vehicle.cycle, vehicle.ageS);
    return pose ? pose.cars.flatMap((car) => [car.rear, car.front]) : [];
  }
  const pathM = (points: Vec2[]) =>
    points.slice(1).reduce((n, p, k) => n + distance(points[k]!, p), 0);
  function add(rider: Rider) {
    riders.push(rider);
    if (rider.phase !== 'aboard') arrived.push(riders.length - 1);
    return riders.length - 1;
  }
  function walkOnto(index: number, timeS: number) {
    const rider = riders[index]!;
    rider.phase = 'platform';
    rider.to = rider.spot;
    rider.startS = timeS;
    rider.endS = timeS + (distance(rider.from, rider.spot) * PLATFORM_DETOUR) / speed;
  }
  /** Off at a stop that is not theirs. */
  function setDown(vehicle: Vehicle, index: number, stop: number, timeS: number) {
    const rider = riders[index]!;
    if (rider.toStop !== stop) {
      rider.toStop = stop;
      const { access, centre } = stops[stop]!;
      rider.exit = access[0]?.point ?? centre;
      counts.setDown++;
    }
    alight(vehicle, index, timeS);
  }
  function alight(vehicle: Vehicle, index: number, timeS: number) {
    const rider = riders[index]!;
    const line = vehicle.line;
    // Still on the platform list.
    const boarding = rider.phase === 'boarding';
    rider.phase = 'alighting';
    // Off a door onto the platform, then to where the rider leaves it. TASK-128's riders were seated
    // with their door and path to their walk's entrance.
    if (!rider.background) {
      const door = body(vehicle);
      const draw = random.derive(rider.personId).derive('door');
      rider.from = door.length
        ? door[Math.floor(draw.next() * door.length)]!
        : stops[rider.toStop]!.centre;
      rider.via = [spotOn(rider.toStop, rider.personId)];
    }
    rider.to = rider.exit;
    rider.startS = timeS;
    if (!rider.background || rider.endS <= timeS)
      rider.endS =
        timeS + (pathM([rider.from, ...rider.via, rider.exit]) * PLATFORM_DETOUR) / speed;
    rider.vehicle = null;
    if (!boarding) arrived.push(index);
    counts.stops[rider.toStop]!.alightings++;
    if (rider.background) counts.lines[line]!.rider[1]!++;
    else counts.lines[line]!.alightings++;
  }

  /** Riders waiting at a stop board a vehicle, in order, while it has room. `endS`: when the one who
   * boards, `walkS` from its nearest door, is aboard. */
  function takeOn(
    vehicle: Vehicle,
    stop: number,
    timeS: number,
    takes: (rider: Rider) => boolean,
    endS: (walkS: number) => number,
  ) {
    const queue = waiting[stop]!;
    if (!queue.length) return;
    const capacity = capacityOf(vehicle.line);
    const route = lines[vehicle.line]!.route;
    const remaining: number[] = [];
    let door: Vec2[] | null = null;
    for (const index of queue) {
      const rider = riders[index]!;
      if (rider.phase !== 'waiting' || !rider.routes.includes(route) || !takes(rider)) {
        remaining.push(index);
        continue;
      }
      if (vehicle.aboard.length >= capacity) {
        if (!denied.has(`${vehicle.key}:${index}`)) {
          denied.add(`${vehicle.key}:${index}`);
          counts.denied++;
          vehicle.denied++;
        }
        remaining.push(index);
        continue;
      }
      door ??= body(vehicle);
      const target = door.length ? nearestOnPolyline(door, rider.spot).point : rider.spot;
      rider.phase = 'boarding';
      rider.from = rider.spot;
      rider.to = target;
      rider.startS = timeS;
      rider.endS = endS((distance(rider.spot, target) * PLATFORM_DETOUR) / speed);
      rider.vehicle = vehicle.key;
      vehicle.aboard.push(index);
      vehicle.boarded++;
      counts.waits.push(timeS - rider.waitSinceS);
      counts.stops[rider.stop]!.boardings++;
      if (rider.background) counts.lines[vehicle.line]!.rider[0]!++;
      else counts.lines[vehicle.line]!.boardings++;
    }
    waiting[stop] = remaining;
  }
  /** Riders waiting at a bus stop get on the bus that stands there, until `readyS` at least. */
  function takeOnBus(vehicle: Vehicle, call: number, timeS: number, readyS: number) {
    const { calls } = runs[vehicle.run]!;
    const before = vehicle.aboard.length;
    const { boardS } = boardingOf(vehicle.line);
    const toCall = (rider: Rider) =>
      calls.findIndex((c, i) => i > call && busStops[c.stop] === rider.toStop);
    takeOn(
      vehicle,
      vehicle.stop,
      timeS,
      (rider) => toCall(rider) !== -1,
      (walkS) => {
        vehicle.busyS = Math.max(vehicle.busyS, timeS) + boardS;
        return Math.max(timeS + walkS, vehicle.busyS);
      },
    );
    const peak = counts.lines[vehicle.line]!;
    peak.peak = Math.max(peak.peak, vehicle.aboard.length);
    const departS = Math.max(readyS, vehicle.busyS);
    for (const index of vehicle.aboard.slice(before)) {
      const rider = riders[index]!;
      rider.toCall = toCall(rider);
      rider.endS = Math.min(rider.endS, departS - params.dtS);
    }
  }
  const busRiders: BusRiders = {
    open(run, call, timeS, doorsS, readyS) {
      const key = busKey(run);
      let vehicle = vehicles.get(key);
      if (!vehicle) {
        vehicle = {
          key,
          id: runs[run]!.id,
          line: lineOf.get(table.routes.length + runs[run]!.pattern)!,
          departure: -1,
          cycle: 0,
          ageS: 0,
          run,
          stop: -1,
          busyS: -Infinity,
          boarded: 0,
          denied: 0,
          aboard: [],
          seated: true,
        };
        vehicles.set(key, vehicle);
      }
      const { calls } = runs[run]!;
      vehicle.stop = busStops[calls[call]!.stop]!;
      vehicle.busyS = doorsS;
      const { alightS } = boardingOf(vehicle.line);
      const last = call === calls.length - 1;
      const staying: number[] = [];
      const aboard = vehicle.aboard.length;
      for (const index of vehicle.aboard)
        if (last || riders[index]!.toCall <= call) {
          setDown(vehicle, index, vehicle.stop, vehicle.busyS);
          vehicle.busyS += alightS;
        } else staying.push(index);
      vehicle.aboard = staying;
      const alighted = aboard - staying.length;
      takeOnBus(vehicle, call, Math.max(timeS, doorsS), readyS);
      return { alighted, busyS: vehicle.busyS };
    },
    close(run) {
      const vehicle = vehicles.get(busKey(run))!;
      const { boarded, denied } = vehicle;
      vehicle.boarded = vehicle.denied = 0;
      return { boarded, denied };
    },
  };
  /** The buses standing at stops take riders on; those whose run is over have set theirs down. */
  function stepBuses(timeS: number) {
    const service = buses!.service();
    for (const [key, vehicle] of vehicles) {
      if (vehicle.run === -1) continue;
      const under = service.under(vehicle.run);
      if (!under) {
        for (const index of vehicle.aboard) setDown(vehicle, index, vehicle.stop, timeS);
        vehicles.delete(key);
        continue;
      }
      const { standing } = under;
      if (!standing || timeS < standing.doorsS || timeS >= standing.readyS) continue;
      takeOnBus(vehicle, under.call, timeS, standing.readyS);
      service.keep(vehicle.run, vehicle.busyS);
    }
  }
  /** A waiting rider whose bus will not come goes where they are sent; true if they leave. */
  function failed(rider: Rider, timeS: number) {
    const run = runOf.get(rider.input?.run ?? '');
    if (run === undefined || rider.asked) return false;
    const service = buses!.service();
    const call = runs[run]!.calls.findIndex(({ stop }) => busStops[stop] === rider.stop);
    if (!service.fails(run, call, timeS)) return false;
    rider.asked = true;
    const next = rider.input!.onFail?.(timeS, service.gone(run, call)) ?? 'wait';
    if (next === 'leave') return true;
    if (next !== 'wait') Object.assign(rider, next);
    return false;
  }

  return {
    network,
    busRiders,
    /** Whether a bus will make a call, for the router; absent without buses. */
    serves: buses
      ? (run: number, call: number, timeS: number) => {
          const service = buses.service();
          return !service.over(run) && !service.fails(run, call, timeS);
        }
      : undefined,
    /** TASK-455: after a live edit: the stops where they are now. */
    patch(next: CompiledCity): TransitNetwork | null {
      city = next;
      const { walkSpeedMps, walkStepsFactor } = params;
      if (!buses)
        return transitNetwork(next, walkSpeedMps, walkStepsFactor, undefined, undefined, stateful);
      for (const { id, idx } of runs) runOf.set(id, idx); // TASK-456: with the runs of the edit
      network = transitNetwork(next, walkSpeedMps, walkStepsFactor, buses.plan, network, stateful)!;
      stops = network.stops;
      waiting.forEach((queue, stop) => {
        const moved = queue.filter((index) => {
          const rider = riders[index]!;
          const spot = spotOn(stop, rider.personId);
          if (rider.phase !== 'waiting' || distance(spot, rider.spot) < 0.01) return false;
          rider.from = rider.spot;
          rider.spot = spot;
          walkOnto(index, lastS);
          return true;
        });
        if (moved.length) waiting[stop] = queue.filter((index) => !moved.includes(index));
      });
      return network;
    },
    get choiceRiders() {
      return choiceRiders;
    },
    capacity: (route: number) => capacityOf(lineOf.get(route)!),
    /** A rider of the mode choice arrives where the walk network meets the platform. */
    wait(input: TransitRiderInput) {
      choiceRiders++;
      const index = add({
        personId: input.personId,
        tripId: input.tripId,
        background: false,
        phase: 'platform',
        stop: input.stop,
        routes: input.routes,
        toStop: input.toStop,
        exit: input.exit,
        spot: spotOn(input.stop, input.personId),
        from: input.from,
        via: [],
        to: input.from,
        startS: input.timeS,
        endS: input.timeS,
        waitSinceS: input.timeS,
        vehicle: null,
        toCall: -1,
        asked: false,
        input,
        onOff: null,
      });
      walkOnto(index, input.timeS);
    },
    /** A TASK-128 rider arrives on the S-Bahn run that stops at `platform` at `arrivalS`, gets off
     * at `door` and walks off the platform to `exit` (where their walk starts; without a walk
     * route, the entrance nearest the platform's middle), reaching it at `walkS`, their walk's
     * departure. TASK-455: `onOff` when they have, or had before the run was loaded. */
    expect(
      personId: string,
      platform: string,
      arrivalS: number,
      walkS: number,
      door: Vec2,
      exit: () => Vec2 | null,
      onOff: ((timeS: number) => void) | null = null,
    ) {
      const key = `${platform}@${Math.round(arrivalS)}`;
      const rider = { personId, arrivalS, walkS, door, exit, onOff };
      const list = expected.get(key);
      if (list) list.push(rider);
      else expected.set(key, [rider]);
    },
    /** A TASK-128 rider back at the station walks onto a platform and leaves on the next S-Bahn
     * with room there. */
    leave(personId: string, stop: number, from: Vec2, timeS: number) {
      const routes = lines.filter((l) => l.visits.some((v) => v.stop === stop)).map((l) => l.route);
      const index = add({
        personId,
        tripId: `${personId}:back`,
        background: true,
        phase: 'platform',
        stop,
        routes,
        toStop: -1,
        exit: from,
        spot: spotOn(stop, personId),
        from,
        via: [],
        to: from,
        startS: timeS,
        endS: timeS,
        waitSinceS: timeS,
        vehicle: null,
        toCall: -1,
        asked: false,
        input: null,
        onOff: null,
      });
      walkOnto(index, timeS);
    },
    step(timeS: number) {
      lastS = timeS;
      active.push(...arrived);
      arrived.length = 0;
      if (buses) stepBuses(timeS);
      const seen = new Set<string>();
      for (const service of services(timeS)) {
        const departure = table.departures[service.departure]!;
        const l = lineOf.get(departure.route);
        if (l === undefined) continue;
        const line = lines[l]!;
        const key = `${service.departure}:${service.cycle}`;
        seen.add(key);
        let vehicle = vehicles.get(key);
        const lastAge = vehicle?.ageS ?? service.ageS;
        if (!vehicle) {
          vehicle = {
            key,
            id: trainRunId(table, service),
            line: l,
            departure: service.departure,
            cycle: service.cycle,
            ageS: service.ageS,
            run: -1,
            stop: -1,
            busyS: -Infinity,
            boarded: 0,
            denied: 0,
            aboard: [],
            seated: false,
          };
          vehicles.set(key, vehicle);
        }
        vehicle.ageS = service.ageS;
        const startS = departure.timeS + service.cycle * table.periodS;
        if (!vehicle.seated) {
          vehicle.seated = true;
          for (const visit of line.visits) {
            if (visit.arrivalS <= service.ageS) continue;
            const stop = stops[visit.stop]!;
            const stopKey = `${stop.id}@${Math.round(startS + visit.arrivalS)}`;
            const arriving = expected.get(stopKey);
            if (stateful) expected.delete(stopKey);
            for (const { personId, walkS, door, exit: walkStart, onOff } of arriving ?? []) {
              const exit =
                walkStart() ??
                stop.access.reduce((a, b) =>
                  distance(a.point, stop.centre) <= distance(b.point, stop.centre) ? a : b,
                ).point;
              // They step off onto the platform beside their door and walk along it to its edge
              // nearest that entrance.
              const edge = stop.shape.length > 2 ? [...stop.shape, stop.shape[0]!] : stop.shape;
              const onto = (p: Vec2) =>
                edge.length > 1 ? nearestOnPolyline(edge, p).point : edge[0]!;
              const index = add({
                personId,
                tripId: `${personId}:out`,
                background: true,
                phase: 'aboard',
                stop: visit.stop,
                routes: [line.route],
                toStop: visit.stop,
                exit,
                spot: door,
                from: door,
                via: [onto(door), onto(exit)],
                to: exit,
                startS: timeS,
                endS: walkS,
                waitSinceS: timeS,
                vehicle: key,
                toCall: -1,
                asked: false,
                input: null,
                onOff,
              });
              vehicle.aboard.push(index);
            }
          }
        }
        if (line.kind === 'bus') continue;
        const dwellS = serviceDwellS(line.kind);
        const { boardS, alightS } = boardingOf(l);
        for (const visit of line.visits) {
          if (lastAge < visit.arrivalS && visit.arrivalS <= service.ageS) {
            const staying: number[] = [];
            for (const index of vehicle.aboard)
              if (riders[index]!.toStop === visit.stop) alight(vehicle, index, timeS);
              else staying.push(index);
            vehicle.busyS = timeS + (vehicle.aboard.length - staying.length) * alightS;
            vehicle.aboard = staying;
          }
          if (service.call) {
            if (service.ageS !== visit.arrivalS || Number.isNaN(service.call.departS)) continue;
          } else if (service.ageS < visit.arrivalS || service.ageS >= visit.arrivalS + dwellS)
            continue;
          const departS = service.call?.departS ?? timeS + (visit.arrivalS + dwellS - service.ageS);
          takeOn(
            vehicle,
            visit.stop,
            timeS,
            () => true,
            (walkS) => {
              if (!service.call) return Math.min(departS - params.dtS, timeS + walkS);
              vehicle.busyS = Math.max(vehicle.busyS, timeS) + boardS;
              const goesS = Math.max(departS, vehicle.busyS);
              return Math.min(goesS - params.dtS, Math.max(timeS + walkS, vehicle.busyS));
            },
          );
          if (service.call && vehicle.busyS > departS) service.call.hold(vehicle.busyS);
        }
        const peak = counts.lines[l]!;
        peak.peak = Math.max(peak.peak, vehicle.aboard.length);
      }
      // Runs that left the city: TASK-128's riders on board are done; anyone else gets off at the
      // last stop the run called at (a run never ends before its last stop, but a live edit may
      // rebuild the controller's clocks).
      for (const [key, vehicle] of vehicles) {
        if (seen.has(key) || vehicle.run !== -1) continue;
        for (const index of vehicle.aboard) {
          const rider = riders[index]!;
          if (rider.background) {
            rider.phase = 'done';
            rider.onOff?.(timeS);
          } else {
            rider.toStop = lines[vehicle.line]!.visits.at(-1)!.stop;
            alight(vehicle, index, timeS);
          }
        }
        vehicles.delete(key);
      }
      // Their trains had come when the run was loaded.
      if (stateful && !stepped)
        for (const [key, list] of expected)
          if (list[0]!.arrivalS < timeS) {
            for (const { onOff } of list) onOff?.(timeS);
            expected.delete(key);
          }
      stepped = true;
      // Riders on platforms: arrive at their spot, finish boarding or walking off, or give up.
      let kept = 0;
      for (const index of active) {
        const rider = riders[index]!;
        if (rider.phase === 'waiting') {
          if ((stateful || !rider.background) && timeS - rider.waitSinceS >= MAX_WAIT_S) {
            rider.phase = 'done';
            waiting[rider.stop] = waiting[rider.stop]!.filter((i) => i !== index);
            counts.gaveUp++;
            rider.input?.onGiveUp(timeS);
          } else if (buses && failed(rider, timeS)) {
            rider.phase = 'done';
            waiting[rider.stop] = waiting[rider.stop]!.filter((i) => i !== index);
          }
        } else if (timeS >= rider.endS) {
          if (rider.phase === 'platform') {
            rider.phase = 'waiting';
            rider.waitSinceS = timeS;
            waiting[rider.stop]!.push(index);
          } else if (rider.phase === 'boarding') {
            rider.phase = 'aboard';
            const vehicle = vehicles.get(rider.vehicle!);
            rider.input?.onBoard(
              timeS,
              vehicle?.id ?? rider.vehicle!,
              vehicle ? lines[vehicle.line]!.name : '',
            );
          } else if (rider.phase === 'alighting') {
            rider.phase = 'done';
            rider.input?.onAlight(timeS, rider.toStop);
            rider.onOff?.(timeS);
          }
        }
        if (rider.phase !== 'done' && rider.phase !== 'aboard') active[kept++] = index;
      }
      active.length = kept;
      active.push(...arrived);
      arrived.length = 0;
    },
    snapshot(timeS: number): TransitSnapshot {
      const visible = [...active, ...arrived];
      const n = visible.length;
      const snapshot: TransitSnapshot = {
        count: n,
        id: new Uint32Array(n),
        x: new Float32Array(n),
        y: new Float32Array(n),
        heading: new Float32Array(n),
        state: new Uint8Array(n),
        layer: new Int8Array(n),
        vehicles: [...vehicles.values()].map((v) => ({
          id: v.id,
          capacity: capacityOf(v.line),
          riders: v.aboard.map((i) => riders[i]!.personId),
        })),
      };
      visible.forEach((index, i) => {
        const rider = riders[index]!;
        const moving = rider.phase !== 'waiting';
        const f =
          rider.endS > rider.startS
            ? Math.min(1, Math.max(0, (timeS - rider.startS) / (rider.endS - rider.startS)))
            : 1;
        // Getting off walks door, platform, exit; the others walk straight.
        const path =
          rider.phase === 'alighting'
            ? [rider.from, ...rider.via, rider.to]
            : [rider.from, rider.to];
        const legs = path.slice(1).map((p, k) => distance(path[k]!, p));
        let along = f * legs.reduce((a, b) => a + b, 0),
          k = 0;
        while (k < legs.length - 1 && along > legs[k]!) along -= legs[k++]!;
        const a = path[k]!,
          b = path[k + 1]!;
        const at = moving ? lerp(a, b, legs[k]! ? Math.min(1, along / legs[k]!) : 1) : rider.spot;
        snapshot.id[i] = TRANSIT_RIDER_ID + index;
        snapshot.x[i] = at.x;
        snapshot.y[i] = at.y;
        snapshot.heading[i] = moving ? Math.atan2(b.y - a.y, b.x - a.x) : 0;
        // The walkers' states: 1 walking, 2 waiting.
        snapshot.state[i] = moving ? 1 : 2;
        snapshot.layer[i] = stops[rider.phase === 'alighting' ? rider.toStop : rider.stop]!.layer;
      });
      return snapshot;
    },
    /** A rider on a platform by its public id: who, which trip and what they do. */
    inspect(id: number) {
      const rider = riders[id - TRANSIT_RIDER_ID];
      if (!rider) return null;
      return {
        personId: rider.personId,
        tripId: rider.tripId,
        phase: rider.phase,
        stop: stops[rider.phase === 'alighting' ? rider.toStop : rider.stop]!.id,
        sinceS: rider.phase === 'waiting' ? rider.waitSinceS : rider.startS,
      };
    },
    metrics(): TransitMetrics {
      const waits = counts.waits;
      return {
        lines: lines.map((line, l) => ({
          route: line.route,
          name: line.name,
          kind: line.kind,
          capacity: capacityOf(l),
          boardings: counts.lines[l]!.boardings,
          alightings: counts.lines[l]!.alightings,
          riderBoardings: counts.lines[l]!.rider[0]!,
          riderAlightings: counts.lines[l]!.rider[1]!,
          peakLoad: counts.lines[l]!.peak,
        })),
        stops: stops.map((stop, s) => ({ id: stop.id, name: stop.name, ...counts.stops[s]! })),
        waits: {
          count: waits.length,
          meanS: waits.length ? waits.reduce((a, b) => a + b, 0) / waits.length : 0,
          maxS: waits.length ? Math.max(...waits) : 0,
        },
        deniedBoardings: counts.denied,
        gaveUp: counts.gaveUp,
        ...(buses && { setDown: counts.setDown }),
        waiting: [...active, ...arrived].filter((i) => riders[i]!.phase !== 'alighting').length,
        aboard: [...vehicles.values()].reduce((n, v) => n + v.aboard.length, 0),
      };
    },
    /** Riders' phases and vehicles' loads, for the state hash once a choice rider has come. */
    hash(word: (hash: number, value: number) => number, hash: number) {
      if (!choiceRiders) return hash;
      for (const rider of riders)
        hash = word(
          hash,
          ['platform', 'waiting', 'boarding', 'aboard', 'alighting', 'done'].indexOf(rider.phase),
        );
      for (const key of [...vehicles.keys()].sort())
        hash = word(hash, vehicles.get(key)!.aboard.length);
      return hash;
    },
  };
}

export type Transit = ReturnType<typeof createTransit>;
