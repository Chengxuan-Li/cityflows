import { expect, test } from 'vitest';
import { createAircraftFleet } from '../../src/sim/aircraft';
import { airportFixture } from './airside-fixture';
import { setup } from './fixtures';

test('keeps arrival wake spacing after the leader leaves final for taxi', () => {
  const { city, stands } = airportFixture();
  const airport = city.airport!;
  for (const edge of Object.values(airport.edges)) if (edge.maxCode === 'E') edge.maxCode = 'F';
  for (const runway of Object.values(airport.runways)) runway.maxCode = 'F';
  airport.stands[stands.E1!]!.maxCode = 'F';
  const fleet = createAircraftFleet(setup(city).airside!, 1);
  const leader = fleet.requestArrival({ typeId: 'A388', runwayEnd: '27', stand: stands.E1! });
  if (!leader.ok) throw new Error(leader.reason);

  const thresholds: number[] = [];
  let following = false;
  for (let tick = 0; tick < 6000 && thresholds.length < 2; tick++) {
    fleet.step(tick / 10);
    for (const event of fleet.drainEvents())
      if (event.kind === 'landed' && event.arrival) thresholds.push(event.arrival.thresholdS);
    if (!following && fleet.statusOf(leader.id) === 'taxi') {
      const follower = fleet.requestArrival({ typeId: 'PC24', runwayEnd: '27', stand: stands.C2! });
      if (!follower.ok) throw new Error(follower.reason);
      following = true;
    }
  }

  expect(following).toBe(true);
  expect(thresholds).toHaveLength(2);
  // Super to light: 8 nautical miles at the PC-24's 53 m/s approach speed.
  expect(thresholds[1]! - thresholds[0]!).toBeGreaterThanOrEqual((8 * 1852) / 53 - 1e-9);
});
