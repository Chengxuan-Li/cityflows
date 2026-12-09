import { expect, test } from 'vitest';
import { createAircraftFleet } from '../../src/sim/aircraft';
import { overlaps, runwayConflictCheck } from './aircraft-checks';
import { airportFixture } from './airside-fixture';
import { setup } from './fixtures';

// TASK-507 (owner item 8): crossings of one runway at different taxiways go together where the
// stretches of runway they cover are apart. On the fixture's `joint` option three B738 are towed
// from the south stands across the runway: from E1 to O by the x = -340 connector, from E2 to N by
// x = -300 (40 m east: with 36 m wingspans the two spans are 4 m apart, under JOINT_GAP_M), and,
// requested 20 s later, from C2 to M by x = 300, reaching the runway as O crosses.

function scenario(arrival = false) {
  const { city, stands } = airportFixture({ joint: true });
  const graph = setup(city).airside!;
  const fleet = createAircraftFleet(graph, 1);
  const tows = new Map<number, string>();
  const tow = (from: string, to: 'N' | 'M' | 'O') => {
    const parked = fleet.spawnParked({ typeId: 'B738', stand: from });
    if (!parked.ok) throw new Error(parked.reason);
    expect(fleet.requestTow(parked.id, { stand: stands[to]! }).ok).toBe(true);
    tows.set(parked.id, to);
  };
  tow(stands.E1, 'O');
  tow(stands.E2, 'N');
  if (arrival)
    expect(fleet.requestArrival({ typeId: 'B738', runwayEnd: '27', stand: stands.C1 }).ok).toBe(
      true,
    );
  const conflicts = runwayConflictCheck(graph);
  const together: string[][] = [];
  let landingWithCrossing = 0;
  let real = 0;
  for (let step = 0; step * 0.1 <= 1500; step++) {
    if (step === 200) tow(stands.C2, 'M');
    fleet.step(step / 10);
    if (step % 10) continue;
    const poses = fleet.snapshot();
    expect(overlaps(poses), `bodies at ${step / 10} s`).toEqual([]);
    real += conflicts(poses);
    const on = poses.filter((p) => p.onRunway && tows.has(p.id)).map((p) => tows.get(p.id)!);
    if (on.length > 1) together.push(on.sort());
    if (
      on.length &&
      poses.some((p) => !tows.has(p.id) && p.onRunway && p.state !== 'taxi' && p.state !== 'tow')
    )
      landingWithCrossing++;
  }
  return { fleet, together, landingWithCrossing, real };
}

test('crossings at different taxiways go together; one whose span overlaps waits', () => {
  const { fleet, together, real } = scenario();
  expect(fleet.metrics()).toMatchObject({ towed: 3, stuck: 0 });
  // On the 506 branch each crossing held the whole runway: never two on it at once.
  expect(together.some((on) => on.includes('O') && on.includes('M'))).toBe(true);
  expect(together.some((on) => on.includes('N') && on.includes('O'))).toBe(false);
  // M's grant joins O's; N's waits for O to release the runway (with no gap between spans it
  // went 17 s sooner, beside O).
  expect(fleet.orderCounters()).toMatchObject({ crossings: 3, jointCrossings: 1 });
  expect(real).toBe(0);
});

test('joint crossings never share the runway with a landing', () => {
  const { fleet, landingWithCrossing, real } = scenario(true);
  expect(fleet.metrics()).toMatchObject({ towed: 3, landed: 1, stuck: 0 });
  expect(landingWithCrossing).toBe(0);
  expect(real).toBe(0);
});
