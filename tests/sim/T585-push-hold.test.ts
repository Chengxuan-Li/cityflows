import { expect, test } from 'vitest';
import { createAircraftFleet } from '../../src/sim/aircraft';
import { overlaps } from './aircraft-checks';
import { airportFixture } from './airside-fixture';
import { setup } from './fixtures';

// TASK-585: Frankfurt's first-day deadlock, small (tests/sim/airside-fixture.ts, `hook` and
// `far`: an aircraft at K stands in a B777's way along the parallel taxiway to J). An E190 lands
// for K and a B777 behind it for J; parked, the E190 is towed west to C2 and leaves from there.
// Before TASK-585 the B777 appeared while the E190 was still on final, taxied up to its parked
// body and stood in its push; the tow, ordered after the B777, waited for it to pass, and the
// B777 could not pass before the E190 had left. Now the B777 does not appear while the one ahead
// is to park across its way, and one that waits for a parked aircraft holds short of its push.

function run(towTo: 'C2' | 'R') {
  const { city, stands } = airportFixture({ hook: true, far: true });
  const fleet = createAircraftFleet(setup(city).airside!, 1);
  const first = fleet.requestArrival({ typeId: 'E190', runwayEnd: '27', stand: stands.K! });
  const heavy = fleet.requestArrival({ typeId: 'B77W', runwayEnd: '27', stand: stands.J! });
  if (!first.ok || !heavy.ok) throw new Error('requests');
  let towed = false;
  let left = false;
  let heavyParkedS = Infinity;
  for (
    let step = 0;
    step * 0.1 <= 2400 && (heavyParkedS === Infinity || (left && !fleet.metrics().departed));
    step++
  ) {
    const timeS = step / 10;
    if (!towed && fleet.idle(first.id)) {
      towed = true;
      expect(fleet.requestTow(first.id, { stand: stands[towTo] }).ok).toBe(true);
    } else if (towed && !left && fleet.metrics().towed === 1 && fleet.idle(first.id)) {
      left = true;
      expect(fleet.requestDeparture(first.id, '27').ok).toBe(true);
    }
    fleet.step(timeS);
    if (heavyParkedS === Infinity && fleet.idle(heavy.id)) heavyParkedS = timeS;
    if (step % 10 === 0) expect(overlaps(fleet.snapshot()), `bodies at ${timeS} s`).toEqual([]);
  }
  return { fleet, heavyParkedS };
}

test('an arrival behind one that parks across its way waits until that one has gone', () => {
  const { fleet, heavyParkedS } = run('C2');
  expect(heavyParkedS).toBeLessThan(2400);
  expect(fleet.metrics()).toMatchObject({ landed: 2, towed: 1, departed: 1, stuck: 0 });
  expect(fleet.orderCounters().deadlocks).toBe(0);
});

test('towed the other way, the B777 is not held', () => {
  // The tow to R goes east of the B777's way: nothing to wait for but the tow's push.
  const { fleet, heavyParkedS } = run('R');
  expect(heavyParkedS).toBeLessThan(900);
  expect(fleet.metrics()).toMatchObject({ landed: 2, towed: 1, stuck: 0 });
});
