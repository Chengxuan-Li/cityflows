import { describe, expect, test } from 'vitest';
import { regionWindows, windowFor, type LonLatBox } from './windows';

// TASK-523 (plan Task 5a, D1/D2): a region's full detail served as overlapping square windows.
const square: LonLatBox = { west: 10.532417, south: 53.769186, east: 10.867583, north: 53.966814 };

describe('regionWindows', () => {
  const windows = regionWindows('luebeck-region', square, 4, 6);

  test('a 6 x 6 grid of 4 km windows covers the square, edge to edge', () => {
    expect(windows).toHaveLength(36);
    expect(windows[0]!.id).toBe('luebeck-region-w0-0');
    expect(windows.at(-1)!.id).toBe('luebeck-region-w5-5');
    const west = Math.min(...windows.map((w) => w.box.west));
    const east = Math.max(...windows.map((w) => w.box.east));
    const south = Math.min(...windows.map((w) => w.box.south));
    const north = Math.max(...windows.map((w) => w.box.north));
    expect([west, south, east, north]).toEqual([
      square.west,
      square.south,
      square.east,
      square.north,
    ]);
  });

  test('each window is 4 km a side and overlaps its neighbours', () => {
    const kmPerLat = 111.32;
    for (const w of windows) {
      expect((w.box.north - w.box.south) * kmPerLat).toBeCloseTo(4, 2);
      const kmPerLon = kmPerLat * Math.cos((((w.box.north + w.box.south) / 2) * Math.PI) / 180);
      expect((w.box.east - w.box.west) * kmPerLon).toBeCloseTo(4, 1);
    }
    const [a, b] = [windows[0]!, windows[1]!];
    expect(b.box.west).toBeLessThan(a.box.east);
  });

  test('its polygon runs round its box', () => {
    const { box, polygon } = windows[7]!;
    expect(polygon).toEqual([
      [box.west, box.south],
      [box.east, box.south],
      [box.east, box.north],
      [box.west, box.north],
    ]);
  });
});

describe('windowFor', () => {
  const windows = regionWindows('luebeck-region', square, 4, 6);

  test("the Altstadt's focus opens the window whose centre is nearest", () => {
    const focus = { lon: 10.687, lat: 53.866 };
    const chosen = windowFor(windows, focus)!;
    const d = (w: (typeof windows)[number]) =>
      Math.hypot(w.centre.lon - focus.lon, (w.centre.lat - focus.lat) * 1.7);
    expect(Math.min(...windows.map(d))).toBe(d(chosen));
    expect(focus.lon).toBeGreaterThan(chosen.box.west);
    expect(focus.lon).toBeLessThan(chosen.box.east);
  });

  test('a window not built is passed over', () => {
    const focus = windows[9]!.centre;
    expect(windowFor(windows, focus)!.id).toBe(windows[9]!.id);
    expect(windowFor(windows, focus, (id) => id !== windows[9]!.id)!.id).not.toBe(windows[9]!.id);
  });

  test('a focus outside the square opens the nearest window', () => {
    expect(windowFor(windows, { lon: 10, lat: 53 })!.id).toBe('luebeck-region-w0-0');
    expect(windowFor(windows, { lon: 11, lat: 54 })!.id).toBe('luebeck-region-w5-5');
  });
});
