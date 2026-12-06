import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import type { TripRequest } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { scenario, setup } from './fixtures';

/** Two signalised crossroads whose nodes stand `spacingM` apart on a west-east street, with the
 * link between them; the far signal's west green starts 10 s after the near one's. */
function twoSignals(spacingM: number) {
  const { city, node, road, place, signal } = buildCity('Two signals', 1);
  const a = node(100, 0),
    b = node(100 + spacingM, 0);
  const west = node(0, 0),
    east = node(300 + spacingM, 0);
  const [inWest, outWest] = [road(west, a), road(a, west)];
  const [link, back] = [road(a, b), road(b, a)];
  const [inEast, outEast] = [road(east, b), road(b, east)];
  const cross = (at: typeof a) =>
    [-1, 1].map((side) => {
      const end = node(at.pos.x, side * 150);
      return [road(end, at), road(at, end)] as [typeof link, typeof link];
    });
  const [aNorth, aSouth] = cross(a);
  const [bNorth, bSouth] = cross(b);
  signal(a, [[inWest, outWest], aNorth!, [back, link], aSouth!]);
  signal(b, [[link, back], bNorth!, [inEast, outEast], bSouth!]);
  b.signal!.offsetS = 10;
  place('Origin', 'gateway', west.pos, [{ road: inWest, direction: 'out', positionM: 20 }]);
  place('Destination', 'work', east.pos, [{ road: outEast, direction: 'in', positionM: 150 }]);
  const [origin, destination] = Object.values(city.places);
  const trips: TripRequest[] = Array.from({ length: 30 }, (_, i) => ({
    id: `trip:${i}`,
    personId: null,
    originPlaceId: origin!.id,
    destinationPlaceId: destination!.id,
    departS: 100 + i * 4,
    mode: 'car',
    vehicleClass: 'car',
    purpose: 'private',
    legs: [],
  }));
  const compiled = setup(city);
  return { compiled, trips, link: compiled.lanes[compiled.index.lane.get(`${link.id}#0`)!]! };
}

test('T501: a link between two signals too short for a car is marked; a longer one is not', () => {
  const short = twoSignals(14).link;
  expect(short.stopM).toBeLessThan(6.5);
  expect(short.noRoom).toBe(true);
  const long = twoSignals(40).link;
  expect(long.stopM).toBeGreaterThan(6.5);
  expect(long.noRoom).toBeUndefined();
});

test('T501: two signals 5 m apart: no car stands on the link, and the pair drains', () => {
  const { compiled, trips, link } = twoSignals(14);
  expect(link.lengthM).toBeGreaterThan(4);
  expect(link.lengthM).toBeLessThan(6.5);
  const engine = createEngine();
  engine.load({ compiled, trips, scenario: scenario(), params: { maxReplans: 0 } });
  let standing = 0;
  for (let step = 0; step < 12000; step++) {
    engine.step();
    const snapshot = engine.snapshot();
    for (const id of snapshot.id) {
      const car = engine.inspect(id)!;
      if (car.lane === link.idx && car.speedMps < 0.1) standing++;
    }
  }
  expect(standing).toBe(0);
  expect(engine.metrics().trips).toMatchObject({ completed: trips.length, failed: 0 });
});
