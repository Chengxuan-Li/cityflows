import { expect, test } from 'vitest';
import { themeLayout, themes } from '../../src/render3d/themes';

// TASK-571: group A's themes. The Haussmann street storey leaves its entresol a row of windows of
// its own over the shopfront (the shader draws them where 1 m is left between the fascia and the
// storey's top), and the medieval theme is a plastered, shuttered, tiled town without balconies.

test('T571 Haussmann: the entresol has room over the shopfront and its fascia', () => {
  const f = themes.haussmann.facade!;
  const fasciaTop = Math.min(f.ground.shop.glazingM + 0.8, f.ground.heightM - 0.15);
  const room = f.ground.heightM - 0.35 - (fasciaTop + 0.35);
  expect(room).toBeGreaterThanOrEqual(1);
  expect(f.ground.levels).toBe(2);
  // The noble floor's windows are the tallest.
  const h = f.windows.heightScale!;
  expect(h[0]).toBeGreaterThan(h[1]);
  expect(h[1]).toBeGreaterThanOrEqual(h[2]);
  const l = themeLayout(f, 20, 6, false);
  expect(l.streetH).toBe(f.ground.heightM);
  expect(l.storeys).toBeGreaterThanOrEqual(4);
});

test('T571 medieval: plaster, small windows, tiles, no balconies', () => {
  const t = themes.medieval;
  const f = t.facade!;
  expect(f.wall.material).toBe('render');
  expect(f.wall.colours.length).toBeGreaterThanOrEqual(8);
  expect(f.balconyLines).toBeUndefined();
  expect(f.balconettes).toBeUndefined();
  expect(f.windows.french).toBeUndefined();
  expect(f.windows.widthM).toBeLessThan(1.1);
  expect(f.ground.shop.arched).toBe(true);
  expect(f.shutters?.kind).toBe('louvred');
  expect(t.roof!.pitched!.tile).toBeGreaterThan(0.8);
  expect(t.roof!.mansard).toEqual({ tile: 1 });
});
