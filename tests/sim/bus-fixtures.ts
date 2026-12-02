import { generatePopulation, scheduleTrips } from '../../src/demand';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { town } from '../../src/fixtures/town';
import { compile, type CompiledCity } from '../../src/network';
import type { City, OperationsPlan, TransitStopSpec, TripRequest } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';

// TASK-424: a made-up five-bus line on the town and on the grid. TASK-452: as an operations plan.

export interface BusPoint {
  laneId: string;
  positionM: number;
}
export interface BusCall extends BusPoint {
  dwellS: number;
  bay: 'lane' | 'layby';
  timingPoint?: boolean;
  /** Buses the bay, or the lane, has room for; one by default. */
  places?: number;
  /** Drivers let it out of the bay; as the country's rule says by default. */
  letOut?: boolean;
}
export interface BusRun {
  id: string;
  departS: number;
  start: BusPoint;
  stops: BusCall[];
  exit: BusPoint;
}

/** The city with a bus line for each run: from a layover bay at its start, on routed ways, to its
 * exit, where it ends. `paths`: binding ones, by run. The planned speed is at most `maxSpeedMps`. */
export function withBusPlan(
  source: City,
  runs: BusRun[],
  { maxSpeedMps = 50 / 3.6, paths = [] as (string[] | undefined)[] } = {},
): City & { transit: OperationsPlan } {
  const plan: OperationsPlan = {
    stops: {},
    lines: {},
    vehicleTypes: {
      'vt:1': {
        id: 'vt:1',
        mode: 'bus',
        lengthM: 12,
        widthM: 2.55,
        maxSpeedMps,
        accelMps2: 1,
        brakeMps2: 1.2,
        doors: 3,
        seats: 30,
        places: 70,
        boardSPerPerson: 2,
        alightSPerPerson: 1,
      },
    },
    depots: {},
    source: 'generated',
  };
  const ids = new Map<string, string>();
  const stop = (
    { laneId, positionM }: BusPoint,
    bay: BusCall['bay'] = 'lane',
    places = 1,
    letOut?: boolean,
  ) => {
    const key = `${laneId} ${positionM} ${bay}`;
    let id = ids.get(key);
    if (!id) {
      id = `sp:${100 + ids.size}`;
      ids.set(key, id);
      const [roadId, lane] = laneId.split('#');
      const spec: TransitStopSpec = {
        id,
        name: id,
        at: { kind: 'road', roadId: roadId!, lane: Number(lane), positionM },
        bay: bay === 'lane' ? { kind: 'lane' } : { kind: 'layby', lengthM: 15, capacity: places },
        ...(bay === 'lane' && { capacity: places }),
        ...(letOut !== undefined && { letOut }),
      };
      plan.stops[id] = spec;
    }
    return id;
  };
  runs.forEach(({ id, departS, start, stops, exit }, i) => {
    const ln = `ln:${100 + i}`;
    plan.lines[ln] = {
      id: ln,
      name: id,
      mode: 'bus',
      vehicleType: 'vt:1',
      patterns: [
        {
          id: `pt:${100 + i}`,
          stops: [
            { stop: stop(start) },
            ...stops.map((call) => ({
              stop: stop(call, call.bay, call.places, call.letOut),
              minDwellS: call.dwellS,
              timingPoint: call.timingPoint ?? false,
            })),
            { stop: stop(exit) },
          ],
          ...(paths[i] && { path: { kind: 'roads' as const, roads: paths[i] } }),
          service: { kind: 'trips', departS: [departS] },
        },
      ],
    };
  });
  return { ...source, transit: plan };
}

/** The buses of `withBusPlan`, without the calls at their start and exit. */
export const busRecords = (engine: ReturnType<typeof createEngine>) =>
  engine
    .buses()
    .map((bus) => ({ ...bus, calls: bus.calls.slice(1, 1 + stopCount(engine, bus.id)) }));
const stopCount = (engine: ReturnType<typeof createEngine>, block: string) =>
  engine.busRuns().find(({ run }) => run.startsWith(`pt:${block.slice(3).split('/')[0]}@`))!.calls
    .length - 2;
/** TASK-481: the engine, its steps checking once a simulated second that no bus on the road is
 * farther on than its lane or movement is long; its patches change the city checked against. */
export function onLanes<E extends ReturnType<typeof createEngine>>(
  engine: E,
  compiled: CompiledCity,
): E {
  const { step, patch } = engine;
  let steps = 0;
  engine.step = (n = 1) => {
    for (let i = 0; i < n; i++) {
      step(1);
      if (++steps % 10) continue;
      for (const { vehicle, id } of engine.buses()) {
        const bus = engine.inspect(vehicle);
        if (bus?.state !== 'driving') continue;
        const segment = compiled.lanes[bus.lane] ?? compiled.movements[-bus.lane - 1]!;
        if (bus.positionM > segment.lengthM + 1e-6)
          throw new Error(
            `Bus ${id} at ${bus.positionM} m on ${segment.id} of ${segment.lengthM} m`,
          );
      }
    }
  };
  engine.patch = (next) => patch((compiled = next));
  return engine;
}
/** Cars at their destinations and buses off the road. */
export const finished = (engine: ReturnType<typeof createEngine>) =>
  engine.metrics().trips.completed +
  engine.buses().filter(({ exitedS }) => exitedS !== null).length;

type Corner = readonly [x: number, y: number];
const blockM = { town: 100, grid5x5: 120 } as const;
/** Stop positions from the lane's start; dwells of 20 s, 30 s at the timing points. */
const stopM = 45;

interface Line {
  /** Grid corners the line drives through. */
  path: Corner[];
  /** Blocks of the path (0 is the first) with a stop, and how the bus stands there. */
  stops: [block: number, bay: BusCall['bay']][];
  /** Seconds a block is scheduled to take, stops aside. */
  blockS: number;
}

const corners = (...turns: Corner[]) => {
  const path: Corner[] = [turns[0]!];
  for (const [x, y] of turns.slice(1))
    for (let [px, py] = path.at(-1)!; px !== x || py !== y;) {
      px += Math.sign(x - px);
      py += Math.sign(y - py);
      path.push([px, py]);
    }
  return path;
};

export const busLines = {
  // Clockwise round the arterials, one and a quarter times: right turns only, as left turns are
  // banned at the arterial signals.
  town: {
    path: corners([2, 4], [12, 4], [12, 12], [4, 12], [4, 4], [8, 4]),
    stops: [
      [2, 'lane'],
      [5, 'layby'],
      [8, 'lane'],
      [12, 'layby'],
      [15, 'lane'],
      [19, 'lane'],
      [22, 'layby'],
      [26, 'lane'],
      [29, 'lane'],
      [32, 'layby'],
    ],
    blockS: 20,
  },
  // Along the two-lane middle row, then round the one-lane south side and back to the middle.
  grid5x5: {
    path: corners([0, 2], [4, 2], [4, 4], [0, 4], [0, 2], [2, 2], [2, 4]),
    stops: [
      [1, 'lane'],
      [3, 'layby'],
      [5, 'lane'],
      [7, 'lane'],
      [9, 'layby'],
      [11, 'lane'],
      [13, 'lane'],
      [15, 'lane'],
    ],
    blockS: 20,
  },
} satisfies Record<string, Line>;

export type LineName = keyof typeof busLines;

/** `count` runs of the line, `headwayS` apart from `firstS`. */
export function lineRuns(
  city: City,
  compiled: CompiledCity,
  name: LineName,
  firstS: number,
  headwayS: number,
  count = 5,
): BusRun[] {
  const { path, stops } = busLines[name];
  const at = (k: number) => {
    const [from, to] = [path[k]!, path[k + 1]!].map(([x, y]) =>
      Object.values(city.nodes).find(
        (n) => n.pos.x === x * blockM[name] && n.pos.y === y * blockM[name],
      ),
    );
    const road = Object.values(city.roads).find((r) => r.from === from!.id && r.to === to!.id)!;
    return compiled.lanes[compiled.roads[compiled.index.road.get(road.id)!]!.lanes.at(-1)!]!.id;
  };
  return Array.from({ length: count }, (_, i) => {
    const departS = firstS + i * headwayS;
    return {
      id: `${name}:${i + 1}`,
      departS,
      start: { laneId: at(0), positionM: 30 },
      stops: stops.map(([block, bay], k) => {
        const timingPoint = k % 4 === 3;
        return {
          laneId: at(block),
          positionM: stopM,
          bay,
          dwellS: timingPoint ? 30 : 20,
          timingPoint,
        };
      }),
      exit: { laneId: at(path.length - 2), positionM: 70 },
    };
  });
}

/** An hour of the fixture's morning with cars and, unless `buses` is false, the line's five buses. */
export function lineHour(
  name: LineName,
  personsPerResident: number,
  options: {
    seed?: number;
    headwayS?: number;
    buses?: boolean;
    debug?: boolean;
  } = {},
) {
  const { seed = 1, headwayS = 480, buses = true, debug = false } = options;
  const plain = name === 'town' ? town(seed) : grid5x5(seed);
  const built = (city: City) => {
    const result = compile(city);
    if (!result.ok) throw new Error(`${name} must compile`);
    return result.compiled;
  };
  const runs = lineRuns(plain, built(plain), name, 7.5 * 3600 + 300, headwayS);
  const { path, blockS } = busLines[name];
  const roads = path.slice(1).map(([x, y], k) => {
    const at = ([px, py]: Corner) =>
      Object.values(plain.nodes).find(
        (n) => n.pos.x === px * blockM[name] && n.pos.y === py * blockM[name],
      )!.id;
    const [from, to] = [at(path[k]!), at([x, y])];
    return Object.values(plain.roads).find((r) => r.from === from && r.to === to)!.id;
  });
  const city = buses
    ? withBusPlan(plain, runs, {
        maxSpeedMps: blockM[name] / blockS,
        paths: runs.map(() => roads.slice(0, path.length - 1)),
      })
    : plain;
  const compiled = built(city);
  const scenario = defaultScenario(name, seed);
  scenario.startS = 7.5 * 3600;
  scenario.endS = 8.5 * 3600;
  scenario.demand.personsPerResident = personsPerResident;
  const population = generatePopulation(city, scenario.demand);
  const trips: TripRequest[] = scheduleTrips(city, population, scenario, compiled);
  const engine = onLanes(createEngine(), compiled);
  engine.load({
    compiled,
    scenario,
    trips,
    population,
    busService: buses,
    debugLaneOrder: debug,
    debugSkips: debug,
  });
  return { engine, compiled, scenario, runs, carTrips: trips.length, steps: 36000 };
}
