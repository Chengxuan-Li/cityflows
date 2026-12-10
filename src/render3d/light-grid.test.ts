import { describe, expect, test } from 'vitest';
import { lightGrid } from './light-grid';

// The model city's night light grid (docs/decisions/2026-12-09-model-city-style.md, Night).
describe('light grid', () => {
  const lamp = (x: number, y: number) => ({ x, y, z: 0, radiusM: 8, color: 0xffc47e });
  test('a lit street glows along its length; its lamps are pools; dark land stays dark', () => {
    // Lamps every 20 m along 500 m of street, and open land 300 m off.
    const lamps = Array.from({ length: 26 }, (_, i) => lamp(i * 20, 0));
    const grid = lightGrid(lamps, (x) => (x < 250 ? 0.6 : 0), undefined, 1)!;
    const [between, street, built] = grid.at(250, 0);
    expect(grid.at(240, 0)[0]).toBeGreaterThan(0.6);
    expect(between).toBeLessThan(0.1);
    expect(street).toBeGreaterThan(0.5);
    expect(grid.at(250, 300)).toEqual([0, 0, 0]);
    expect(built).toBeLessThan(grid.at(100, 0)[2]);
    expect(grid.at(100, 0)[2]).toBeGreaterThan(0.4);
    grid.dispose();
  });

  test('no lamps and no buildings, no grid', () => {
    expect(lightGrid([], undefined, undefined)).toBeUndefined();
  });
});
