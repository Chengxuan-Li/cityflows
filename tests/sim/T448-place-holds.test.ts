import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { compile } from '../../src/network';
import type { Place, TripRequest } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { parkingWorld } from '../parking-world';
import { scenario, setup } from './fixtures';

// TASK-448: the 180 s rule (TASK-442) does not count a car at its destination while the place's
// events or its capacity hold it out: that wait ends by rule.
const { respawnS } = DEFAULT_SIM_PARAMS.gridlock;
type Engine = ReturnType<typeof createEngine>;

/** One street from a home past a gate, with a way out again, to a map exit. */
function gate() {
  const { city, node, road, place } = buildCity('Place holds', 448);
  const street = road(node(0, 0), node(500, 0), { speedKmh: 30 });
  place('Home', 'residential', { x: 0, y: 10 }, [{ road: street, direction: 'out' }]);
  place('Gate', 'station', { x: 300, y: 10 }, [
    { road: street, direction: 'in', positionM: 300 },
    { road: street, direction: 'out', positionM: 340 },
  ]);
  place('Edge', 'gateway', { x: 460, y: 10 }, [{ road: street, direction: 'in', positionM: 460 }]);
  const [home, target, edge] = Object.values(city.places) as [Place, Place, Place];
  const trip = (i: number, from: Place, to: Place, departS: number): TripRequest => ({
    id: `trip:${i}`,
    personId: null,
    originPlaceId: from.id,
    destinationPlaceId: to.id,
    departS,
    mode: 'car',
    vehicleClass: 'car',
    purpose: 'private',
    legs: [],
  });
  return { city, home, target, edge, trip };
}

const total = (engine: Engine) =>
  Object.values(engine.metrics().trips).reduce((sum, count) => sum + count, 0);

function start(city: ReturnType<typeof gate>['city'], trips: TripRequest[]) {
  const engine = createEngine();
  engine.load({ compiled: setup(city), trips, scenario: scenario(), debugParkingClaims: true });
  return engine;
}

/** Steps to `untilS` and returns how long car `id` stood at its destination, always opaque. */
function standing(engine: Engine, id: number, untilS: number) {
  let standingS = 0;
  const cars = total(engine);
  while (engine.timeS < untilS - 1e-9) {
    engine.step();
    expect(total(engine)).toBe(cars);
    if (engine.inspect(id)?.state !== 'queued_destination') continue;
    standingS += 0.1;
    const snapshot = engine.snapshot();
    expect(snapshot.fade[snapshot.id.indexOf(id)]).toBe(1);
  }
  return standingS;
}

test('T448 early guests wait at an event gate for as long as it takes, and enter as it allows', () => {
  const { city, home, target, trip } = gate();
  target.events = [
    { id: 'e', name: 'Event', startS: 900, durationS: 200, arrivals: 2, departures: 0 },
  ];
  const engine = start(city, [trip(0, home, target, 100), trip(1, home, target, 105)]);
  expect(standing(engine, 1, 1200)).toBeGreaterThan(4 * respawnS);
  // The allowance is one guest from 1,000 s and two from 1,100 s.
  const [first, second] = engine.metrics().tripOutcomes!;
  expect(first!.arrivedS).toBeCloseTo(1000, 0);
  expect(second!.arrivedS).toBeCloseTo(1100, 0);
  expect(engine.metrics()).toMatchObject({ respawns: 0, trips: { completed: 2, failed: 0 } });
});

test('T448 a car waits at a full place and enters when someone leaves', () => {
  const { city, home, target, edge, trip } = gate();
  target.capacity = 1;
  const engine = start(city, [
    trip(0, home, target, 100),
    trip(1, home, target, 105),
    trip(2, target, edge, 900),
  ]);
  expect(standing(engine, 2, 1000)).toBeGreaterThan(4 * respawnS);
  expect(engine.inspect(2)!.arrivedS).toBeGreaterThanOrEqual(900);
  expect(engine.inspect(2)!.arrivedS).toBeLessThan(905);
  expect(engine.metrics()).toMatchObject({ respawns: 0, trips: { completed: 3, failed: 0 } });
});

test('T448 a live edit keeps the hold; one that ends it starts the 180 s of what is left', () => {
  const { city, home, target, trip } = gate();
  // Full, and its connector lets one car through every 6,000 s.
  target.connectors[0]!.throughputPerMin = 0.01;
  target.capacity = 1;
  const engine = start(city, [trip(0, home, target, 100), trip(1, home, target, 105)]);
  standing(engine, 2, 600);
  let version = 0;
  const edit = () => engine.patch({ ...setup(city), version: ++version });
  edit();
  expect(total(engine)).toBe(2);
  expect(standing(engine, 2, 1000)).toBeCloseTo(400, 1);
  // With room inside, its connector still keeps it out.
  target.capacity = null;
  edit();
  expect(total(engine)).toBe(2);
  engine.step((respawnS - 1) * 10);
  expect(engine.inspect(2)).toMatchObject({ state: 'queued_destination', respawns: 0 });
  engine.step(10);
  expect(total(engine)).toBe(2);
  expect(engine.inspect(2)!.respawns).toBe(1);
});

test('T448 guard: a car at a lot entrance that stands 180 s leaves, its place not full', () => {
  const w = parkingWorld();
  w.home.kind = 'gateway';
  w.home.population = 0;
  w.shop.jobs = 0;
  w.shop.capacity = 2;
  const source = w.city.parking![w.id]!;
  source.placeId = w.shop.id;
  source.occupancyAtStart = 0.2;
  // The entrance lets one car through every 400 s.
  source.connectors[0]!.throughputPerMin = 60 / 400;
  const result = compile(w.city);
  if (!result.ok) throw new Error('Lot compile');
  const engine = createEngine();
  engine.load({
    compiled: result.compiled,
    trips: [100, 101].map((departS, i) => ({ ...w.trip(`in:${i}`, departS), personId: null })),
    scenario: { ...w.scenario, endS: 6000 },
    debugParkingClaims: true,
  });
  let standingS = 0;
  while (engine.timeS < 1000 && !engine.inspect(2)?.respawns) {
    engine.step();
    expect(total(engine)).toBe(2);
    if (engine.inspect(2)?.state === 'queued_destination') standingS += 0.1;
  }
  expect(engine.inspect(2)).toMatchObject({ state: 'queued_origin', respawns: 1 });
  expect(standingS).toBeGreaterThan(respawnS - 15);
  expect(standingS).toBeLessThanOrEqual(respawnS + 0.1);
});
