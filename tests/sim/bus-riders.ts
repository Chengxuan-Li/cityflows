import { buildCity } from '../../src/fixtures/build-city';
import type { CompiledCity } from '../../src/network';
import type { City, DrivingSide, OperationsPlan, TripRequest } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { withBusPlan, type BusRun } from './bus-fixtures';
import { scenario, setup } from './fixtures';

// TASK-455: a street of 3 km with homes at one end and offices at the other, too far to walk, and a
// bus line eastwards: stops at `sp:100` (its start), `sp:101` (Homes), `sp:102` (the middle),
// `sp:103` (Offices) and `sp:104` (its end). Both places are on the side the buses stop at.

export type BusCity = City & { transit: OperationsPlan };
export const stopIds = { homes: 'sp:101', middle: 'sp:102', offices: 'sp:103' };

/** Runs at the times given, each a line of its own (`ln:100` on), and with `west` one the other way,
 * with stops across the street from Homes' and the one in the middle. `dwellS` of every call between the
 * first and the last; `places` of a bus, and the seconds a person takes. */
export function busStreet({
  departS = [400],
  side = 'right' as DrivingSide,
  dwellS = 10,
  places = 70,
  boardS = 2,
  alightS = 1,
  west = undefined as number | undefined,
} = {}): BusCity {
  const { city, node, street, place } = buildCity('Bus street', 1);
  city.drivingSide = side;
  const nodes = [0, 1000, 2000, 3000].map((x) => node(x, 0));
  const pairs = nodes.slice(1).map((b, i) => street(nodes[i]!, b));
  for (const [i, x] of [1000, 2000].entries()) street(nodes[i + 1]!, node(x, 200));
  if (side === 'left') for (const road of Object.values(city.roads)) road.lateralOffsetM *= -1;
  const [first, second, third] = pairs.map(([east]) => east);
  const both = ([east, west]: (typeof pairs)[number], positionM: number) => [
    { road: east, direction: 'out' as const, positionM },
    { road: west, direction: 'in' as const, positionM: 1000 - positionM },
  ];
  const y = side === 'left' ? -40 : 40;
  place('Homes', 'residential', { x: 300, y }, both(pairs[0]!, 300));
  place('Offices', 'work', { x: 2700, y }, both(pairs[2]!, 700));
  const runs = departS.map((at): BusRun => ({
    id: `${at}`,
    departS: at,
    start: { laneId: `${first!.id}#0`, positionM: 60 },
    stops: [
      { laneId: `${first!.id}#0`, positionM: 320, dwellS, bay: 'lane' },
      { laneId: `${second!.id}#0`, positionM: 500, dwellS, bay: 'lane' },
      { laneId: `${third!.id}#0`, positionM: 680, dwellS, bay: 'lane' },
    ],
    exit: { laneId: `${third!.id}#0`, positionM: 900 },
  }));
  if (west !== undefined) {
    const [back, , on] = pairs.map(([, westward]) => westward);
    runs.push({
      id: 'west',
      departS: west,
      start: { laneId: `${on!.id}#0`, positionM: 60 },
      stops: [{ laneId: `${back!.id}#0`, positionM: 680, dwellS, bay: 'lane' }],
      exit: { laneId: `${back!.id}#0`, positionM: 900 },
    });
  }
  const planned = withBusPlan(city, runs);
  Object.assign(planned.transit.vehicleTypes['vt:1']!, {
    places,
    boardSPerPerson: boardS,
    alightSPerPerson: alightS,
  });
  return planned;
}

/** Persons without a car who leave home for the offices, and stay there. */
export function commuters(city: City, departS: number[]): TripRequest[] {
  const [homes, offices] = Object.values(city.places);
  return departS.map((at, i) => ({
    id: `trip:${i}`,
    personId: `person:${i}`,
    originPlaceId: homes!.id,
    destinationPlaceId: offices!.id,
    departS: at,
    mode: 'walk',
    vehicleClass: 'car',
    purpose: 'private',
    legs: [{ mode: 'walk', fromPlaceId: homes!.id, toPlaceId: offices!.id }],
  }));
}

export function load(city: City, trips: TripRequest[], personsPerResident = 1) {
  const compiled = setup(city);
  const settings = scenario();
  settings.demand.personsPerResident = personsPerResident;
  // Always the least cost: nobody walks the 2.4 km.
  settings.demand.modeChoice = { enabled: true, sensitivityPerMin: 10, walkPreferenceMin: -20 };
  const engine = createEngine();
  engine.load({ compiled, scenario: settings, trips, busService: true });
  return { engine, compiled };
}
export type Engine = ReturnType<typeof createEngine>;

export const until = (engine: Engine, timeS: number) => {
  while (engine.timeS < timeS - 1e-6) engine.step();
};
export const trip = (engine: Engine, person: number) =>
  engine.inspectPerson(`person:${person}`)!.trips[0]!;
export const legs = (engine: Engine, person: number) => trip(engine, person).legs;
export const kinds = (engine: Engine, person: number) =>
  legs(engine, person).map(({ kind }) => kind);
export const ridden = (engine: Engine, person: number) =>
  legs(engine, person).flatMap(({ kind, vehicle }) => (kind === 'ride' ? [vehicle!] : []));
export const edited = (city: BusCity, change: (city: BusCity) => void): CompiledCity => {
  const next = structuredClone(city);
  change(next);
  next.version = city.version + 1;
  return setup(next);
};
