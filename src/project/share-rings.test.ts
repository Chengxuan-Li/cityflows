import { expect, test } from 'vitest';
import type { City } from '../schema';
import { shareExclusionRings } from './share-rings';

const ring = (x: number) => [
  { x, y: 0 },
  { x: x + 1, y: 0 },
  { x: x + 1, y: 1 },
];

test('equal exclusion rings share one array, the building’s; the document reads the same', () => {
  const city = {
    context: { features: [{ kind: 'area', class: 'building', rings: [ring(0)] }] },
    parking: {
      a: { exclusions: [ring(0), ring(5)] },
      b: { exclusions: [ring(5), ring(0)] },
      c: {},
    },
  } as unknown as City;
  const before = JSON.stringify(city);
  shareExclusionRings(city);
  expect(JSON.stringify(city)).toBe(before);
  const building = (city.context!.features[0] as { rings: unknown[] }).rings[0];
  const [a, b] = [city.parking!.a!.exclusions!, city.parking!.b!.exclusions!];
  expect(a[0]).toBe(building);
  expect(b[1]).toBe(building);
  expect(b[0]).toBe(a[1]);
});
