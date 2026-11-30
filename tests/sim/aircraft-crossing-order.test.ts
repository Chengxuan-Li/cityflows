import { expect, test, vi } from 'vitest';
import { createAircraftFleet } from '../../src/sim/aircraft';
import { overlaps } from './aircraft-checks';
import { airportFixture } from './airside-fixture';
import { setup } from './fixtures';

// TASK-367: the order at a runway crossing inside an arrival's way off (`T367=c`), on the fixture
// (tests/sim/airside-fixture.ts, `north`): a B738 towed from L1 to N crosses the runway at the
// x = -300 connector, which two B738 landing on 27 for C1 and C2 leave the runway by. The tow is
// ordered first (requested before them). Without the rule it reaches the connector and stands at
// its hold, in the first arrival's way off, waiting for a crossing that arrival's booking holds:
// the arrival goes around. With it, the tow is ordered after that arrival and waits short of the
// connector, then crosses behind it.

function scenario(
  arrivalsAtS: number,
  crossing: string | undefined,
  commitment: string | undefined,
) {
  const { city, stands } = airportFixture({ north: true });
  vi.stubEnv('T366', commitment);
  vi.stubEnv('T367', crossing);
  const fleet = createAircraftFleet(setup(city).airside!, 1);
  vi.unstubAllEnvs();
  const parked = fleet.spawnParked({ typeId: 'B738', stand: stands.L1 });
  if (!parked.ok) throw new Error(parked.reason);
  expect(fleet.requestTow(parked.id, { stand: stands.N! }).ok).toBe(true);
  for (let step = 0; step * 0.1 <= 1200; step++) {
    const timeS = step / 10;
    if (timeS === arrivalsAtS)
      for (const stand of [stands.C1, stands.C2])
        expect(fleet.requestArrival({ typeId: 'B738', runwayEnd: '27', stand }).ok).toBe(true);
    fleet.step(timeS);
    if (step % 10 === 0) expect(overlaps(fleet.snapshot()), `bodies at ${timeS} s`).toEqual([]);
  }
  return {
    metrics: fleet.metrics(),
    goAround: fleet.arrivalCauses().goAround,
    tail: fleet.arrivalCauses().tailOnRunway,
    order: fleet.orderCounters(),
  };
}

test.for([
  [75, 'commit:wait:tow-moving', undefined],
  [105, 'commit:wait:tow-still<gate', '0'],
] as const)('arrivals at %i s with rules off: one goes around (%s)', ([atS, why, off]) => {
  const { metrics, goAround, order } = scenario(atS, off, off);
  expect(metrics).toMatchObject({ landed: 2, towed: 1, goArounds: 1, stuck: 0 });
  expect(goAround).toEqual({ [why]: 1 });
  expect(order).toMatchObject({ heldShort: 0, exitSwaps: 0, crossShort: 0 });
});

test.for([75, 105])('T367=c, arrivals at %i s: the tow crosses behind the first', (atS) => {
  const { metrics, tail, order } = scenario(atS, 'c', '0');
  expect(metrics).toMatchObject({ landed: 2, towed: 1, goArounds: 0, stuck: 0 });
  expect(order.crossShort).toBe(1);
  expect(tail).toEqual({ s: 0, ids: [] });
});

test.for([
  ['h', 105, 'heldShort'],
  ['s', 105, 'exitSwaps'],
] as const)('T366=%s avoids the go-around with arrivals at %i s', ([rule, atS, counter]) => {
  const { metrics, tail, order } = scenario(atS, '0', rule);
  expect(metrics).toMatchObject({ landed: 2, towed: 1, goArounds: 0, stuck: 0 });
  expect(order[counter]).toBeGreaterThan(0);
  expect(tail).toEqual({ s: 0, ids: [] });
});
