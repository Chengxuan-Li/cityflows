import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import type { TripRequest, VehicleClass } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { scenario, setup } from './fixtures';

// TASK-470: two streams of equal rank into one road that a signal 120 m on keeps full. Cars of the
// through stream follow each other closely; one vehicle of the other waits at the head of its lane.
function mouth(vehicleClass: VehicleClass) {
  const { city, node, road, place } = buildCity('Exit room', 1);
  city.drivingSide = 'left';
  const centre = node(0, 0),
    light = node(120, 0);
  const through = road(node(-290, -78), centre),
    turning = road(node(-97, 26), centre),
    exit = road(centre, light),
    out = road(light, node(400, 0)),
    side = road(node(120, 100), light);
  light.control = 'signal';
  light.signal = {
    offsetS: 0,
    amberS: 3,
    allRedS: 1,
    phases: [
      { durationS: 5, groups: [{ from: exit.id, to: out.id }] },
      { durationS: 11, groups: [{ from: side.id, to: out.id }] },
    ],
  };
  place('West', 'gateway', { x: -290, y: -78 }, [
    { road: through, direction: 'out', positionM: 10 },
  ]);
  place('South', 'gateway', { x: -97, y: 26 }, [
    { road: turning, direction: 'out', positionM: 20 },
  ]);
  place('East', 'work', { x: 400, y: 0 }, [{ road: out, direction: 'in', positionM: 250 }]);
  const [west, south, east] = Object.values(city.places);
  const trip = (i: number, from: string, departS: number, kind: VehicleClass): TripRequest => ({
    id: `trip:${i}`,
    personId: null,
    originPlaceId: from,
    destinationPlaceId: east!.id,
    departS,
    mode: 'car',
    vehicleClass: kind,
    purpose: 'private',
    legs: [],
  });
  const trips = [trip(0, south!.id, 500, vehicleClass)];
  for (let i = 1; i <= 250; i++) trips.push(trip(i, west!.id, 100 + 4 * i, 'car'));
  return { compiled: setup(city), trips, turning, through, exit };
}

test.each(['car', 'bus'] as const)(
  'a %s at the head of its lane is not passed for ever by shorter bodies it outwaits',
  (vehicleClass) => {
    const { compiled, trips, turning, through, exit } = mouth(vehicleClass);
    const engine = createEngine();
    const mine = compiled.movements.find(
      (m) => compiled.lanes[m.fromLane]!.id === `${turning.id}#0`,
    )!;
    const theirs = compiled.movements.find(
      (m) => compiled.lanes[m.fromLane]!.id === `${through.id}#0`,
    )!;
    expect(compiled.lanes[mine.toLane]!.id).toBe(`${exit.id}#0`);
    expect(mine.priority).toBe(theirs.priority);
    let waitingS = 0;
    let gone = false;
    let passed = 0;
    engine.load({
      compiled,
      trips,
      scenario: scenario(),
      params: { maxReplans: 0 },
      intersectionObserver: (_, movement, reason) => {
        if (movement.idx === theirs.idx && reason === 'granted' && waitingS > 10 && !gone) passed++;
      },
    });
    for (let i = 0; i < 8000; i++) {
      engine.step();
      const head = engine.inspect(1);
      gone ||= waitingS > 0 && head?.lane !== mine.fromLane;
      if (head?.state === 'driving' && head.lane === mine.fromLane && head.speedMps === 0)
        waitingS += 0.1;
    }
    expect(engine.inspect(1)).toMatchObject({ state: 'completed', respawns: 0 });
    // Those that fit beside it until there is room for it: none after that.
    expect(passed).toBeLessThanOrEqual(1);
    expect(waitingS).toBeLessThan(90);
  },
);
