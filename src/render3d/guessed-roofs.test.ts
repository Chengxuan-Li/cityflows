import { describe, expect, it } from 'vitest';
import { MeshLambertMaterial } from 'three';
import { guessRoof, guessedRoofs } from './guessed-roofs';

const box = (x: number, w: number, d: number) => [
  { x, y: 0 },
  { x: x + w, y: 0 },
  { x: x + w, y: d },
  { x, y: d },
];
const building = (x: number, w: number, d: number, extra: object = {}) =>
  ({ kind: 'area', class: 'building', rings: [box(x, w, d)], levels: 3, ...extra }) as never;

describe('guessed roofs', () => {
  it('leaves tagged, large, tall and hall buildings flat', () => {
    expect(guessRoof(building(0, 10, 8, { roof: { shape: 'flat' } }))).toBeUndefined();
    expect(guessRoof(building(0, 40, 30))).toBeUndefined();
    expect(guessRoof(building(0, 10, 8, { levels: 9 }))).toBeUndefined();
    expect(guessRoof(building(0, 10, 8, { sub: 'warehouse' }))).toBeUndefined();
  });

  it('roofs most small untagged houses, the same way every time', () => {
    const houses = Array.from({ length: 200 }, (_, i) => building(i * 20, 10, 8));
    const guesses = houses.map(guessRoof);
    const roofed = guesses.filter(Boolean);
    expect(roofed.length / houses.length).toBeGreaterThan(0.7);
    expect(roofed.length / houses.length).toBeLessThan(0.95);
    expect(houses.map(guessRoof)).toEqual(guesses);
    for (const g of roofed) expect(g!.roofM).toBeGreaterThanOrEqual(2);
  });

  it('keeps the roofed buildings out of the roof props', () => {
    const houses = Array.from({ length: 40 }, (_, i) => building(i * 20, 10, 8));
    const roofs = guessedRoofs(houses, () => 0, { x: 0, y: 0 }, 5000, new MeshLambertMaterial());
    expect(roofs.count).toBeGreaterThan(0);
    expect(roofs.kept.length + roofs.count).toBe(houses.length);
    roofs.dispose();
  });
});
