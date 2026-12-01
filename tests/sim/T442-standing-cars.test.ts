import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { compile, type CompiledCity } from '../../src/network';
import type { SimParams, TripRequest } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { OFF_LANE } from '../../src/sim/vehicle';
import { parkingWorld } from '../parking-world';
import { scenario, setup } from './fixtures';

// TASK-442: a car standing at one place for `respawnS` at its destination, or in a lot, leaves as a
// jam head does (T30): its trip starts again, and fails as gridlocked after `maxRespawns`.
const { respawnS, fadeS, maxRespawns } = DEFAULT_SIM_PARAMS.gridlock;
type Engine = ReturnType<typeof createEngine>;

const total = (engine: Engine) =>
  Object.values(engine.metrics().trips).reduce((sum, count) => sum + count, 0);

/** One street from a home to a gate that lets in `perMin` cars a minute. */
function gate(perMin: number) {
  const { city, node, road, place } = buildCity('Gate', 442);
  const street = road(node(0, 0), node(400, 0), { speedKmh: 30 });
  place('Home', 'residential', { x: 0, y: 10 }, [{ road: street, direction: 'out' }]);
  place('Gate', 'work', { x: 300, y: 10 }, [{ road: street, direction: 'in', positionM: 300 }]);
  const [home, target] = Object.values(city.places);
  target!.connectors[0]!.throughputPerMin = perMin;
  const trips = (count: number): TripRequest[] =>
    Array.from({ length: count }, (_, i) => ({
      id: `trip:${i}`,
      personId: null,
      originPlaceId: home!.id,
      destinationPlaceId: target!.id,
      departS: 100 + i * 5,
      mode: 'car',
      vehicleClass: 'car',
      purpose: 'private',
      legs: [],
    }));
  return { compiled: setup(city), trips };
}

test('T442 a car standing at a destination that never admits it leaves, and fails in the end', () => {
  // The gate lets in the first car, and the second 6,000 s later (TASK-448: its rate, no capacity).
  const { compiled, trips } = gate(0.01);
  const engine = createEngine();
  engine.load({ compiled, trips: trips(2), scenario: scenario(), debugParkingClaims: true });
  const stood: number[] = [];
  let standingS = 0;
  let lowestFade = 1;
  while (engine.timeS < 1300) {
    engine.step();
    expect(total(engine)).toBe(2);
    const car = engine.inspect(2);
    if (car?.state === 'queued_destination') {
      standingS += 0.1;
      const { id, fade } = engine.snapshot();
      lowestFade = Math.min(lowestFade, fade[id.indexOf(2)]!);
    } else if (standingS) {
      stood.push(standingS);
      standingS = 0;
    }
  }
  // Its time runs from when it stopped, a moment before it queued there.
  expect(stood).toHaveLength(maxRespawns + 1);
  for (const s of stood) {
    expect(s).toBeGreaterThan(respawnS - 15);
    expect(s).toBeLessThanOrEqual(respawnS + 0.1);
  }
  expect(lowestFade).toBeLessThan(0.2 / fadeS);
  expect(engine.inspect(2)).toMatchObject({
    state: 'failed',
    failReason: 'gridlocked',
    respawns: maxRespawns,
  });
});

test('T442 a queue that moves up one car a minute is left alone', () => {
  const { compiled, trips } = gate(1);
  const engine = createEngine();
  engine.load({ compiled, trips: trips(10), scenario: scenario() });
  let longestTripS = 0;
  while (engine.timeS < 1000) engine.step();
  for (const { departedS, arrivedS, freeFlowS } of engine.metrics().tripOutcomes!)
    longestTripS = Math.max(longestTripS, arrivedS! - departedS! - freeFlowS!);
  expect(longestTripS).toBeGreaterThan(2 * respawnS);
  expect(engine.metrics()).toMatchObject({ respawns: 0, trips: { completed: 10, failed: 0 } });
});

/** The authored lot, stocked, with one connector that lets a car through every `gapS`. */
function lot(gapS: number, visits: number, leaving: number) {
  const w = parkingWorld();
  w.home.kind = 'gateway';
  w.home.population = 0;
  w.shop.jobs = 0;
  if (visits) w.shop.capacity = visits;
  const source = w.city.parking![w.id]!;
  source.placeId = w.shop.id;
  source.occupancyAtStart = visits ? 0.2 : 0.5;
  source.connectors[0]!.throughputPerMin = 60 / gapS;
  const result = compile(w.city);
  if (!result.ok) throw new Error('Lot compile');
  const trips: TripRequest[] = [
    ...Array.from({ length: visits }, (_, i) => ({
      ...w.trip(`in:${i}`, 100 + i),
      personId: null,
    })),
    ...Array.from({ length: leaving }, (_, i) => ({
      ...w.trip(`out:${i}`, 100 + i),
      personId: null,
      originPlaceId: w.shop.id,
      destinationPlaceId: w.home.id,
    })),
  ];
  return { compiled: result.compiled, trips, scenario: { ...w.scenario, endS: 6000 } };
}

function load(
  w: { compiled: CompiledCity; trips: TripRequest[]; scenario: ReturnType<typeof scenario> },
  gridlock: Partial<SimParams['gridlock']> = {},
  params: Partial<SimParams> = {},
) {
  const engine = createEngine();
  engine.load({
    ...w,
    params: { ...params, gridlock: { ...DEFAULT_SIM_PARAMS.gridlock, ...gridlock } },
    debugParkingClaims: true,
    debugLaneOrder: true,
  });
  return engine;
}

const stock = (engine: Engine) => engine.snapshot().parkingOccupancy!.reduce((a, b) => a + b, 0);

test('T442 a car standing at its lot exit leaves, its trip starts again, deterministically', () => {
  // The exit lets one car through every 400 s: the second waits there for it.
  const w = lot(400, 0, 2);
  const engine = load(w);
  const twin = load(w);
  const parked = stock(engine);
  let exitS = 0;
  for (let step = 0; step < 9000; step++) {
    engine.step();
    twin.step();
    expect(twin.stateHash()).toBe(engine.stateHash());
    expect(total(engine)).toBe(2);
    if (engine.inspect(2)?.parkingPhase === 'exit') exitS += 0.1;
  }
  expect(exitS).toBeGreaterThan(respawnS - 1);
  expect(exitS).toBeLessThan(respawnS + 1);
  expect(engine.inspect(2)).toMatchObject({
    state: 'completed',
    respawns: 1,
    routeReason: 'respawn',
  });
  expect(engine.metrics().trips).toMatchObject({ completed: 2, failed: 0 });
  // Both cars left the stock once.
  expect(parked - stock(engine)).toBe(2);
});

test('T442 a car taken from its lot after its last respawn fails as gridlocked', () => {
  const engine = load(lot(6000, 0, 2), { maxRespawns: 0 });
  engine.step(4000);
  expect(engine.inspect(2)).toMatchObject({ state: 'failed', failReason: 'gridlocked' });
  expect(engine.metrics().trips).toMatchObject({ completed: 1, failed: 1, driving: 0 });
});

test('T442 an arrival waiting in its lot leaves with its bay and its place; one parking stays', () => {
  // Slow pull-ins of 300 s: cars stand behind them, back to one still on its street lane.
  const slow = { parallel: 300, angled: 300, perpendicular: 300 };
  const gridlock = { respawnS: 60, fadeS: 1, maxRespawns: 20 };
  const engine = load(lot(1, 8, 0), gridlock, { parkManoeuvreS: slow });
  const ids = [1, 2, 3, 4, 5, 6, 7, 8];
  let parkingS = 0;
  let mostParkingS = 0;
  const takenFrom: number[] = [];
  let previous: { phase: string | null; lane: number }[] = [];
  for (let step = 0; step < 25000 && engine.metrics().trips.completed < 8; step++) {
    engine.step();
    expect(total(engine)).toBe(8);
    const cars = ids.map((id) => engine.inspect(id));
    parkingS = cars[0]?.parkingPhase === 'park' ? parkingS + 0.1 : 0;
    mostParkingS = Math.max(mostParkingS, parkingS);
    for (const [i, car] of cars.entries())
      if (previous[i]?.phase && car!.state === 'queued_origin') {
        expect(previous[i].phase).toBe('drive_in');
        takenFrom.push(previous[i].lane);
      }
    previous = cars.map((car) => ({ phase: car?.parkingPhase ?? null, lane: car?.lane ?? -1 }));
  }
  expect(mostParkingS).toBeGreaterThan(290);
  // Off the lanes, and one that held the street lane it had turned in from.
  expect(takenFrom.some((lane) => lane === OFF_LANE)).toBe(true);
  expect(takenFrom.some((lane) => lane >= 0)).toBe(true);
  // Every car came back and parked, each in a bay of its own, in a place that takes just these
  // eight, and no claim is left.
  const { trips, parking, respawns } = engine.metrics();
  expect(respawns).toBeGreaterThanOrEqual(takenFrom.length);
  expect(trips).toMatchObject({ completed: 8, failed: 0 });
  expect(parking!.arrivals).toBe(8);
  expect(parking!.claims!.active).toBe(0);
});

test('T442 a car waiting in a lot, and one taken from it, survive a live edit', () => {
  const w = lot(400, 0, 2);
  const engine = load(w);
  for (let step = 0; step < 3000 && engine.inspect(2)?.parkingPhase !== 'exit'; step++)
    engine.step();
  engine.step(600);
  engine.patch({ ...w.compiled, version: w.compiled.version + 1 });
  expect(total(engine)).toBe(2);
  expect(engine.inspect(2)!.parkingPhase).toBe('exit');
  // The edit did not restart its wait.
  engine.step((respawnS - 60) * 10 + 5);
  expect(engine.inspect(2)).toMatchObject({ state: 'queued_origin', respawns: 1 });
  engine.patch({ ...w.compiled, version: w.compiled.version + 2 });
  expect(total(engine)).toBe(2);
  engine.step(6000);
  expect(engine.metrics().trips).toMatchObject({ completed: 2, failed: 0 });
});
