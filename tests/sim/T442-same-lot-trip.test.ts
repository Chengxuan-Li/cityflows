import { expect, test } from 'vitest';
import { compile } from '../../src/network';
import { allocateId, type TripRequest } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { parkingWorld } from '../parking-world';

/**
 * TASK-442: Munich's pk:2048 (`docs/findings/2026-11-30-munich-day`, root B). The lot has one
 * connector, entry and exit, and serves two places: a trip between them leaves the lot and parks
 * in it again.
 */
function sameLotWorld() {
  const w = parkingWorld();
  w.home.kind = 'gateway';
  w.home.population = 0;
  w.shop.jobs = 0;
  const lot = w.city.parking![w.id]!;
  lot.placeId = w.shop.id;
  lot.occupancyAtStart = 0.5;
  const cafe = allocateId(w.city, 'p');
  w.city.places[cafe] = {
    ...w.shop,
    id: cafe,
    name: 'Cafe',
    shape: { kind: 'point', pos: { x: 200, y: 55 } },
    connectors: [],
  };
  const result = compile(w.city);
  if (!result.ok) throw new Error('Same-lot world compile');
  const trip = (id: string, to: string, departS: number): TripRequest => ({
    ...w.trip(id, departS),
    personId: null,
    originPlaceId: w.shop.id,
    destinationPlaceId: to,
  });
  return {
    net: result.compiled,
    scenario: w.scenario,
    back: (departS: number) => trip('back', cafe, departS),
    away: (departS: number) => trip('away', w.home.id, departS),
  };
}

function run(trips: (w: ReturnType<typeof sameLotWorld>) => TripRequest[]) {
  const w = sameLotWorld(),
    engine = createEngine();
  engine.load({
    compiled: w.net,
    trips: trips(w),
    scenario: { ...w.scenario, endS: 3000 },
    debugParkingClaims: true,
  });
  const starts = [NaN, NaN],
    joins = [NaN, NaN];
  let together = 0;
  for (let step = 0; step < 6000; step++) {
    engine.step();
    const cars = [engine.inspect(1), engine.inspect(2)];
    for (const [i, car] of cars.entries()) {
      if (car?.state === ('in_lot' as string) && Number.isNaN(starts[i])) starts[i] = engine.timeS;
      if (car?.state === 'driving' && Number.isNaN(joins[i])) joins[i] = engine.timeS;
    }
    if (cars.every((car) => car?.parkingPhase && car.state !== 'completed')) together++;
  }
  return { engine, starts, joins, together };
}

test('T442 a departure waits for a car that leaves the same lot only to park in it again', () => {
  // The other car becomes ready while the first drives out; before, it started then and held at
  // the mouth for a gap the first, waiting at the entry for it, never gave.
  const { engine, starts, joins } = run((w) => [w.back(100), w.away(112)]);
  expect(starts[0]).toBeLessThan(112);
  expect(starts[1]).toBeGreaterThan(joins[0]!);
  expect(engine.metrics()).toMatchObject({
    respawns: 0,
    trips: { completed: 2, failed: 0, driving: 0, queuedDestination: 0 },
  });
});

test('T442 a car bound for the lot it leaves waits for the cars leaving it', () => {
  const { engine, starts, joins } = run((w) => [w.away(100), w.back(105)]);
  expect(starts[0]).toBeLessThan(105);
  expect(starts[1]).toBeGreaterThan(joins[0]!);
  expect(engine.metrics()).toMatchObject({
    respawns: 0,
    trips: { completed: 2, failed: 0, driving: 0, queuedDestination: 0 },
  });
});

test('T442 departures that leave the lot for good still overlap', () => {
  const { engine, starts, joins, together } = run((w) => [
    w.away(100),
    { ...w.away(105), id: 'b' },
  ]);
  expect(starts[1]).toBeLessThan(joins[0]!);
  expect(together).toBeGreaterThan(0);
  expect(engine.metrics().trips).toMatchObject({ completed: 2, failed: 0 });
});
