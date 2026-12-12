import { describe, expect, test } from 'vitest';
import { builtDensity } from './built-density';

// How built up the ground is, for the model city's lawns (docs/decisions/2026-12-09-model-city-style.md).
describe('built density', () => {
  const square = (x: number, y: number, s: number) => [
    { x, y },
    { x: x + s, y },
    { x: x + s, y: y + s },
    { x, y: y + s },
  ];
  test('a dense block reads built up, open land beside it does not', () => {
    // A 120 m block of 10 m houses 2 m apart, and nothing for 200 m east of it.
    const rings = [];
    for (let i = 0; i < 10; i++)
      for (let j = 0; j < 10; j++) rings.push(square(i * 12, j * 12, 10));
    rings.push(square(400, 0, 10));
    const features = rings.map((ring) => ({ kind: 'area', class: 'building', rings: [ring] }));
    const built = builtDensity(features as never)!;
    expect(built.at(60, 60)).toBeGreaterThan(0.6);
    expect(built.at(260, 60)).toBeLessThan(0.05);
    expect(built.at(405, 5)).toBeLessThan(0.3);
    expect(built.rect[2]).toBeGreaterThan(0);
    built.dispose();
  });

  test('no buildings, no map', () => {
    expect(builtDensity([])).toBeUndefined();
  });
});
