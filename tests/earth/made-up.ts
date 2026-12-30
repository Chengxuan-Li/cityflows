import { frameOf, type TileFeatures } from '../../src/earth/contract';
import type { ContextAreaFeature, ContextFeature } from '../../src/schema/city';

const ring = (x: number, y: number, w: number, d: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + d },
  { x, y: y + d },
  { x, y },
];
export const building = (
  ref: string,
  x: number,
  y: number,
  w: number,
  d: number,
  more: Partial<ContextAreaFeature> = {},
): ContextAreaFeature => ({
  kind: 'area',
  class: 'building',
  ref,
  rings: [ring(x, y, w, d)],
  ...more,
});

/** A made-up street: plain, mapped, with a courtyard, with parts, and of several kinds. */
export const street = [
  building('a', 0, 0, 12, 10),
  building('b', 12, 0, 11, 10, { heightM: 14, levels: 4 }),
  building('c', 40, 0, 14, 9, { roof: { shape: 'hipped', heightM: 4 }, heightM: 12 }),
  building('d', 70, 0, 40, 30, {
    rings: [ring(70, 0, 40, 30), ring(80, 10, 20, 10)],
    levels: 5,
    sub: 'office',
  }),
  building('e', 0, 60, 60, 40, { sub: 'retail' }),
  building('f', 120, 0, 20, 20, {
    parts: [
      { rings: [ring(120, 0, 20, 10)], heightM: 9 },
      { rings: [ring(120, 10, 20, 10)], heightM: 24, roof: { shape: 'pyramidal', heightM: 6 } },
    ],
  }),
  building('g', -900, -900, 13, 11, { levels: 2 }),
  building('h', 0, 200, 16, 40, { sub: 'church', heightM: 15 }),
  building('i', 100, 200, 30, 14, { sub: 'apartments', levels: 6 }),
];
export const tile = (features: ContextFeature[]): TileFeatures => {
  const id = { z: 14, x: 8549, y: 5695 } as const;
  return {
    ...{ tile: id, frame: frameOf(id), features, country: 'DE' },
    ...{ source: 'overture', release: 'made-up' },
  };
};
