import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import type { City, SimParams, TripRequest } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { busDefaults } from '../../src/transit/bus-operations';
import { parkingWorld } from '../parking-world';
import { finished, withBusPlan, type BusCall, type BusRun, onLanes } from './bus-fixtures';
import { scenario, setup } from './fixtures';

// TASK-452: the 180 s gridlock rule (TASK-077, TASK-442) and buses.
const { respawnS } = DEFAULT_SIM_PARAMS.gridlock;

/** A one-lane street with a junction at 500 m; the onward road goes on 300 m. */
function street() {
  const { city, node, road, place } = buildCity('Dwell', 1);
  const junction = node(500, 0);
  const main = road(node(0, 0), junction);
  const onward = road(junction, node(800, 0));
  road(junction, node(500, 200)); // so it is a junction
  place('Origin', 'gateway', { x: 5, y: 10 }, [{ road: main, direction: 'out', positionM: 100 }]);
  place('End', 'gateway', { x: 790, y: 10 }, [{ road: onward, direction: 'in', positionM: 280 }]);
  const [origin, end] = Object.values(city.places);
  for (const p of [origin!, end!]) p.connectors[0]!.throughputPerMin = 600;
  const cars = (departs: number[]) =>
    departs.map((departS, i): TripRequest => ({
      id: `car:${i}`,
      personId: null,
      originPlaceId: origin!.id,
      destinationPlaceId: end!.id,
      departS,
      mode: 'car',
      vehicleClass: 'car',
      purpose: 'private',
      legs: [],
    }));
  const run = (departS: number, stop: Partial<BusCall>): BusRun => ({
    id: `${departS}`,
    departS,
    start: { laneId: `${main.id}#0`, positionM: 80 },
    stops: [{ laneId: `${onward.id}#0`, positionM: 13, dwellS: 20, bay: 'lane', ...stop }],
    exit: { laneId: `${onward.id}#0`, positionM: 250 },
  });
  return { city, main, onward, cars, run };
}

function load(city: City, trips: TripRequest[] = [], params: Partial<SimParams> = {}) {
  const compiled = setup(city);
  const engine = onLanes(createEngine(), compiled);
  engine.load({
    compiled,
    scenario: scenario(),
    trips,
    params: { idm: { ...DEFAULT_SIM_PARAMS.idm, desiredSpeedSd: 0 }, ...params },
    busService: true,
    debugLaneOrder: true,
  });
  return engine;
}

test('T452 a car behind a 200 s dwell is not respawned', () => {
  const { city, cars, run } = street();
  const engine = load(withBusPlan(city, [run(110, { dwellS: 200 })]), cars([125, 128, 131]));
  let stoodS = 0;
  let longest = 0;
  while (finished(engine) < 4 && engine.timeS < 900) {
    engine.step();
    const car = engine.inspect(1);
    stoodS = car?.state === 'driving' && car.speedMps === 0 ? stoodS + 0.1 : 0;
    longest = Math.max(longest, stoodS);
  }
  expect(longest).toBeGreaterThan(respawnS + 2);
  expect(engine.metrics()).toMatchObject({ respawns: 0, trips: { completed: 3 } });
});

test('T452 nor is a car on the junction behind one, nor one queued up behind those', () => {
  // The bus stops 10 m farther on: a car fits behind it, half on the movement.
  const { city, cars, run } = street();
  const engine = load(
    withBusPlan(city, [run(110, { dwellS: 400, positionM: 18 })]),
    cars([125, 127, 129, 131, 133, 135]),
  );
  while (finished(engine) < 7 && engine.timeS < 1200) engine.step();
  expect(engine.metrics()).toMatchObject({ respawns: 0, trips: { completed: 6 } });
});

test('T452 nor one in a lot whose exit a bus at its stop closes', () => {
  const w = parkingWorld();
  w.home.kind = 'gateway';
  w.home.population = 0;
  w.shop.jobs = 0;
  const lot = w.city.parking![w.id]!;
  lot.placeId = w.shop.id;
  lot.occupancyAtStart = 0.5;
  const laneId = `${w.street.id}#0`;
  const back = Object.values(w.city.roads)[1]!;
  const plan = withBusPlan(w.city, [
    {
      id: 'bus',
      departS: 110,
      start: { laneId, positionM: 60 },
      stops: [{ laneId, positionM: 155, dwellS: 400, bay: 'lane' }],
      exit: { laneId: `${back.id}#0`, positionM: 50 },
    },
  ]);
  const trip = {
    ...w.trip('out', 130),
    personId: null,
    originPlaceId: w.shop.id,
    destinationPlaceId: w.home.id,
  };
  const engine = load(plan, [trip], { streetParkingShare: 0 });
  let exitS = 0;
  while (finished(engine) < 2 && engine.timeS < 1500) {
    engine.step();
    if (engine.inspect(1)?.parkingPhase === 'exit') exitS += 0.1;
  }
  expect(exitS).toBeGreaterThan(respawnS + 10);
  expect(engine.metrics()).toMatchObject({ respawns: 0, trips: { completed: 1 } });
});

test('T452 a blocked bus stays and is reported', () => {
  // The first bus dwells 1,500 s just past the junction; the second stands at the junction.
  const { city, onward, run } = street();
  const next = { laneId: `${onward.id}#0`, positionM: 100 };
  const engine = load(withBusPlan(city, [run(110, { dwellS: 1500 }), run(120, next)]));
  const second = () => engine.inspect(2)!;
  while (engine.timeS < 1000) engine.step();
  const { lane, positionM } = second();
  const { blocked } = engine.metrics().buses!;
  expect(blocked.length).toBeGreaterThanOrEqual(4);
  for (const entry of blocked) expect(entry).toMatchObject({ vehicle: 2, block: 'ln:101/0' });
  expect(engine.busRuns()[1]!.state).toBe('running');
  while (engine.timeS < 150 + busDefaults.blockedS + 60) engine.step();
  // The rest of its block is given up, with the reason; the bus stands where it stood.
  expect(engine.busRuns()[1]).toMatchObject({ state: 'cancelled', reason: 'blocked' });
  expect(second()).toMatchObject({ state: 'driving', lane, positionM, respawns: 0 });
  expect(engine.metrics()).toMatchObject({ respawns: 0, failedByReason: { gridlocked: 0 } });
  expect(engine.snapshot().fade.every((fade) => fade === 1)).toBe(true);
  // Free again, it goes on to its stop and leaves the road there.
  while (finished(engine) < 2 && engine.timeS < 2500) engine.step();
  expect(finished(engine)).toBe(2);
  expect(engine.busRuns()[0]!.state).toBe('done');
  expect(engine.metrics().buses!.onRoad).toBe(0);
});

test('T452 a bus that finds no gap out of its bay for 900 s is reported, and goes on after', () => {
  const { city, main, cars, run } = street();
  const bay = { laneId: `${main.id}#0`, positionM: 300, dwellS: 40, bay: 'layby' as const };
  const stop = { ...bay, letOut: false };
  const stream = Array.from({ length: 600 }, (_, i) => 125 + 2 * i);
  const engine = load(withBusPlan(city, [run(110, stop)]), cars(stream));
  while (engine.timeS < 1000) engine.step();
  expect(engine.inspect(601)!.state).toBe('in_lot');
  expect(engine.metrics().buses!.blocked).toEqual([]);
  while (engine.timeS < 1200) engine.step();
  expect(engine.metrics().buses!.blocked).toMatchObject([
    { vehicle: 601, block: 'ln:100/0', segment: stop.laneId },
  ]);
  while (engine.busRuns()[0]!.state !== 'done' && engine.timeS < 3500) engine.step();
  expect(engine.busRuns()[0]!.state).toBe('done');
  expect(engine.metrics().buses!.blocked).toHaveLength(1);
});
