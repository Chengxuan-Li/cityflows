import { expect, test } from 'vitest';
import { brightRidge, drawnOnlyBy, fitShift, webTiles } from '../../bench/aerial-places';
import { createGeoReference, localToLonLat } from '../../src/geo/projection';
import type { Vec2 } from '../../src/geo/vec2';

test('web tiles cover a box and lie where Web Mercator puts them', () => {
  const origin = { lon: -71.00925, lat: 42.3631 };
  const box = { x0: -1410, y0: -670, x1: -1290, y1: -550 };
  const tiles = webTiles(box, origin, 20);
  expect(Math.min(...tiles.map((t) => t.x0))).toBeLessThanOrEqual(box.x0);
  expect(Math.max(...tiles.map((t) => t.x1))).toBeGreaterThanOrEqual(box.x1);
  expect(Math.min(...tiles.map((t) => t.y0))).toBeLessThanOrEqual(box.y0);
  expect(Math.max(...tiles.map((t) => t.y1))).toBeGreaterThanOrEqual(box.y1);
  // A tile's north-west corner by the slippy-map formula.
  const { col, row, x0, y0 } = tiles[0]!;
  const corner = localToLonLat(createGeoReference(origin), { x: x0, y: y0 });
  expect(corner.lon).toBeCloseTo((col / 2 ** 20) * 360 - 180, 8);
  expect(corner.lat).toBeCloseTo(
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / 2 ** 20))) * 180) / Math.PI,
    8,
  );
});

test('the shift of the imagery is fitted without a line painted elsewhere', () => {
  const shift = { x: 0.3, y: -0.2 };
  const rows = [0, 0.8, 1.6, 2.4].map((angle) => {
    const normal = { x: Math.cos(angle), y: Math.sin(angle) };
    return { normal, offset: normal.x * shift.x + normal.y * shift.y };
  });
  const fit = fitShift([...rows, { normal: { x: 1, y: 0 }, offset: -1.5 }]);
  expect(fit.shift.x).toBeCloseTo(shift.x, 6);
  expect(fit.shift.y).toBeCloseTo(shift.y, 6);
  expect(fit.residuals.at(-1)).toBeNull();
});

test('a painted line is the strongest ridge near the centre, not the one beyond reach', () => {
  const offsets = Array.from({ length: 81 }, (_, i) => Math.round((i - 40) * 5) / 100);
  const profile = offsets.map((o) =>
    Math.abs(o - 0.25) < 0.1 ? 140 : Math.abs(o + 1.75) < 0.1 ? 250 : 100,
  );
  const ridge = brightRidge(offsets, profile);
  expect(Math.abs(ridge.offset - 0.25)).toBeLessThanOrEqual(0.1);
  expect(ridge.contrast).toBe(40);
});

test('the carriageway only one drawing has is measured inside the box, per grade', () => {
  const square = (x0: number, x1: number, cls: string) => {
    const corners: [number, number][] = [
      [x0, 0],
      [x1, 0],
      [x1, 10],
      [x0, 10],
    ];
    return { cls, points: corners.map(([x, y]): Vec2 => ({ x, y })) };
  };
  const box = { x0: 0, y0: 0, x1: 20, y1: 20 };
  const parts = drawnOnlyBy([square(0, 30, 'kerb')], [square(0, 10, 'kerb')], box);
  expect(parts.map((part) => Math.abs(part.areaM2))).toEqual([100]);
  expect(drawnOnlyBy([square(0, 10, 'kerb')], [square(0, 10, 'kerb-off')], box)).toHaveLength(1);
});
