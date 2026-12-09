import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { compile } from '../../src/network';
import { allocateId, vehicleClasses, type TripRequest } from '../../src/schema';
import { headingAtDistance, pointAtDistance } from '../../src/geo/polyline';
import { createParking } from '../../src/sim/parking';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { createVehicles } from '../../src/sim/vehicle';
import { manoeuvrePath, parkedPose, pathPose } from '../../src/sim/manoeuvre';
import { scenario } from './fixtures';

/** A street with two 5.5 m parallel bays on its kerb, a home before them and a shop after. */
function stripWorld() {
  const { city, node, road, place } = buildCity('Van bays', 503);
  const a = node(0, 0),
    b = node(300, 0),
    c = node(300, 100),
    d = node(0, 100);
  const street = road(a, b);
  road(b, c);
  road(c, d);
  road(d, a);
  place('Home', 'residential', { x: 20, y: 12 }, [
    { road: street, positionM: 20, direction: 'both' },
  ]);
  place('Shop', 'retail', { x: 230, y: 12 }, [{ road: street, positionM: 230, direction: 'both' }]);
  const [home, shop] = Object.values(city.places);
  home!.population = 2;
  shop!.jobs = 2;
  const id = allocateId(city, 'pk');
  city.parking = {
    [id]: {
      id,
      kind: 'roadside',
      name: null,
      capacity: 2,
      access: 'public',
      placeId: null,
      connectors: [],
      shape: null,
      strip: { roadId: street.id, side: 'right', fromM: 50, toM: 61, layout: 'parallel' },
      provenance: { source: 'authored' },
    },
  };
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const trip = (tripId: string, vehicleClass: TripRequest['vehicleClass']): TripRequest => ({
    id: tripId,
    personId: tripId,
    originPlaceId: home!.id,
    destinationPlaceId: shop!.id,
    vehicleClass,
    departS: 100,
    mode: 'car',
    purpose: 'private',
    legs: [],
  });
  return { compiled: result.compiled, trip };
}

const body = (pose: { x: number; y: number; heading: number }, lengthM: number, widthM: number) => {
  // The bench's contact rule (bench/car-overlaps.ts): each box 0.1 m smaller a side.
  const [l, w] = [lengthM - 0.2, widthM - 0.2],
    c = Math.cos(pose.heading),
    s = Math.sin(pose.heading);
  const middle = { x: pose.x - (c * lengthM) / 2, y: pose.y - (s * lengthM) / 2 };
  return [
    [1, 1],
    [1, -1],
    [-1, -1],
    [-1, 1],
  ].map(([i, j]) => ({
    x: middle.x + (c * i! * l - s * j! * w) / 2,
    y: middle.y + (s * i! * l + c * j! * w) / 2,
  }));
};
function overlap(a: { x: number; y: number }[], b: { x: number; y: number }[]) {
  let least = Infinity;
  for (const ring of [a, b])
    for (let i = 0; i < 2; i++) {
      const dx = ring[i + 1]!.x - ring[i]!.x,
        dy = ring[i + 1]!.y - ring[i]!.y,
        n = Math.hypot(dx, dy);
      const on = (q: { x: number; y: number }[]) => q.map((p) => (p.x * dx + p.y * dy) / n);
      const [pa, pb] = [on(a), on(b)];
      least = Math.min(least, Math.max(...pa) - Math.min(...pb), Math.max(...pb) - Math.min(...pa));
    }
  return least;
}

test.each([
  ['car', 'van'],
  ['van', 'car'],
] as const)(
  'TASK-503 a van takes a 5.5 m parallel bay beside a car only where both leave without touching (%s chooses first)',
  (first, second) => {
    const w = stripWorld();
    const requests = [w.trip('first', first), w.trip('second', second)];
    const vehicles = createVehicles(
      requests.length,
      w.compiled.lanes.length,
      w.compiled.movements.length,
    );
    requests.forEach(
      (trip, id) => (vehicles.vclass[id] = vehicleClasses.indexOf(trip.vehicleClass)),
    );
    const parking = createParking(
      w.compiled,
      requests,
      scenario(503),
      { ...DEFAULT_SIM_PARAMS, streetParkingShare: 0 },
      vehicles,
    );
    const bays = requests.map((_, id) => {
      expect(parking.choose(id, 100, () => true)).toBe(true);
      const space = parking.detail(id, 100).parkingSpace;
      return space === null ? undefined : w.compiled.parkingSpaces![space]!;
    });
    // The first takes a bay; the second takes the other only if both can leave it.
    expect(bays[0]).toBeDefined();
    const size = (id: number) => DEFAULT_SIM_PARAMS.vehicleClasses[requests[id]!.vehicleClass];
    for (const [id, bay] of bays.entries()) {
      const other = 1 - id;
      if (!bay || !bays[other]) continue;
      const { lengthM, widthM } = size(id),
        parked = body(
          parkedPose(bays[other]!, size(other).lengthM),
          size(other).lengthM,
          size(other).widthM,
        );
      const connector = w.compiled.connectors[bay.connector]!,
        lane = w.compiled.lanes[connector.lane]!;
      const kerb = {
        ...pointAtDistance(lane.polyline, lane.cumulative, connector.positionM),
        heading: headingAtDistance(lane.polyline, lane.cumulative, connector.positionM),
      };
      const pose = parkedPose(bay, lengthM);
      for (const path of [
        manoeuvrePath(kerb, pose, true, false, lengthM),
        manoeuvrePath(pose, kerb, true, true, lengthM),
      ])
        for (let at = 0; at <= path.lengthM; at += 0.1)
          expect(
            overlap(body(pathPose(path, at), lengthM, widthM), parked),
            `${requests[id]!.vehicleClass} in bay ${bay.idx} meets the ${requests[other]!.vehicleClass} in bay ${bays[other]!.idx}`,
          ).toBeLessThanOrEqual(0);
    }
  },
);
