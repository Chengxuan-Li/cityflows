import { generatePopulation, scheduleTrips } from '../../src/demand';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { town } from '../../src/fixtures/town';
import { compile, type CompiledCity } from '../../src/network';
import type { City, TripRequest } from '../../src/schema';
import type { BusCall, BusRun } from '../../src/sim/bus';
import { createEngine } from '../../src/sim/engine';

// TASK-424: a made-up five-bus line on the town and on the grid, for the tests and the bench.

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
  const { path, stops, blockS } = busLines[name];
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
    let dwells = 0;
    return {
      id: `${name}:${i + 1}`,
      departS,
      start: { laneId: at(0), positionM: 30 },
      stops: stops.map(([block, bay], k) => {
        const timingPoint = k % 4 === 3;
        const dwellS = timingPoint ? 30 : 20;
        dwells += dwellS;
        return {
          laneId: at(block),
          positionM: stopM,
          bay,
          dwellS,
          timingPoint,
          departS: departS + block * blockS + dwells,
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
    adjust?: (runs: BusRun[]) => void;
  } = {},
) {
  const { seed = 1, headwayS = 480, buses = true, debug = false, adjust } = options;
  const city = name === 'town' ? town(seed) : grid5x5(seed);
  const result = compile(city);
  if (!result.ok) throw new Error(`${name} must compile`);
  const { compiled } = result;
  const scenario = defaultScenario(name, seed);
  scenario.startS = 7.5 * 3600;
  scenario.endS = 8.5 * 3600;
  scenario.demand.personsPerResident = personsPerResident;
  const population = generatePopulation(city, scenario.demand);
  const trips: TripRequest[] = scheduleTrips(city, population, scenario, compiled);
  const runs = buses ? lineRuns(city, compiled, name, scenario.startS + 300, headwayS) : [];
  adjust?.(runs);
  const engine = createEngine();
  engine.load({
    compiled,
    scenario,
    trips,
    population,
    ...(buses && { buses: runs }),
    debugLaneOrder: debug,
    debugSkips: debug,
  });
  return { engine, compiled, scenario, runs, carTrips: trips.length, steps: 36000 };
}
