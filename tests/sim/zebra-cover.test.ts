import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import type { City, TripRequest, VehicleClass } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { sampleCrossings } from './crossing-safety';
import { scenario as baseScenario, setup } from './fixtures';

// TASK-470: a bus stands over the westbound lane of a zebra at a junction, so the walkers there
// cannot step out. A vehicle that leaves the junction eastbound waited for them all the same, with
// its rear in the junction; where the first bus waits for that rear (Boston n:451, two buses),
// nobody ever moved again.

function walkPlace(city: City, name: string, pos: { x: number; y: number }) {
  const id = `p:${city.nextId++}`;
  city.places[id] = {
    id,
    name,
    kind: 'other',
    shape: { kind: 'point', pos },
    population: 0,
    jobs: 0,
    attraction: 1,
    capacity: null,
    connectors: [],
    profile: null,
    events: [],
    provenance: { source: 'generated' },
  };
  return id;
}

/** A street through a T junction with a zebra on its east arm. The place between that zebra and the
 * junction takes one westbound vehicle in two and a half minutes: the second stands over the
 * stripes. */
function covered() {
  const { city, node, street, place } = buildCity('Covered zebra', 1);
  const west = node(-300, 0),
    centre = node(0, 0),
    east = node(300, 0);
  const [westIn] = street(west, centre);
  const [eastOut, eastIn] = street(centre, east);
  street(centre, node(0, -150));
  const span = setup(city)
    .walk.links.flatMap((link) => link.crossing?.spans ?? [])
    .map((s) => ({ ...s, lane: setup(city).lanes[s.lane]! }))
    .find((s) => s.lane.id === `${eastIn.id}#0` && s.atM > s.lane.lengthM / 2)!;
  place('East homes', 'residential', { x: 290, y: -10 }, [
    { road: eastIn, direction: 'out', positionM: 150 },
  ]);
  place('Past the zebra', 'work', { x: 12, y: -20 }, [
    { road: eastIn, direction: 'in', positionM: span.atM + span.halfM + 2 },
  ]);
  place('West homes', 'residential', { x: -290, y: 10 }, [
    { road: westIn, direction: 'out', positionM: 150 },
  ]);
  place('East offices', 'work', { x: 290, y: 10 }, [
    { road: eastOut, direction: 'in', positionM: 250 },
  ]);
  const [eastHomes, past, westHomes, eastOffices] = Object.values(city.places);
  past!.connectors[0]!.throughputPerMin = 0.4;
  const north = walkPlace(city, 'North bank', { x: 24, y: -14 });
  const south = walkPlace(city, 'South bank', { x: 24, y: 14 });
  return { city, eastHomes, past, westHomes, eastOffices, north, south };
}

test.each(['car', 'truck'] as const)(
  'a %s leaving a junction does not wait in it for walkers who cannot step out',
  (vehicleClass: VehicleClass) => {
    const { city, eastHomes, past, westHomes, eastOffices, north, south } = covered();
    const compiled = setup(city);
    const trip = (i: number, from: string, to: string, departS: number, kind: VehicleClass) =>
      ({
        id: `trip:${i}`,
        personId: null,
        originPlaceId: from,
        destinationPlaceId: to,
        departS,
        mode: 'car',
        vehicleClass: kind,
        purpose: 'private',
        legs: [],
      }) satisfies TripRequest;
    const trips = [
      trip(0, eastHomes!.id, past!.id, 100, 'car'),
      trip(1, eastHomes!.id, past!.id, 110, 'bus'),
      trip(2, westHomes!.id, eastOffices!.id, 180, vehicleClass),
    ];
    const engine = createEngine();
    engine.load({
      compiled,
      trips,
      scenario: {
        ...baseScenario(),
        walkers: [{ fromPlaceId: north, toPlaceId: south, perHour: 400 }],
      },
    });
    let waited = 0;
    let arrivedS = NaN;
    for (let step = 0; step < 3000; step++) {
      engine.step();
      expect(sampleCrossings(engine, compiled)).toBeFalsy();
      const standing = engine.inspect(2)?.state === 'queued_destination';
      let waiting = 0;
      for (const id of engine.snapshot().walkers?.id ?? [])
        waiting += +(engine.inspectWalker(id)!.state === 'waiting');
      if (standing && waiting) waited++;
      if (Number.isNaN(arrivedS) && engine.inspect(3)?.state === 'completed') {
        arrivedS = engine.timeS;
        // It passed the waiting walkers while the vehicle that kept them from crossing stood there.
        expect(standing).toBe(true);
        expect(waiting).toBeGreaterThan(0);
      }
    }
    expect(waited).toBeGreaterThan(600);
    expect(arrivedS).toBeLessThan(250);
    // And the walkers cross when it is gone.
    expect(engine.inspect(2)!.state).toBe('completed');
    expect(engine.metrics().walkers!.completed).toBeGreaterThan(10);
  },
);
