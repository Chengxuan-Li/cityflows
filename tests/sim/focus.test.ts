import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { cellKey } from '../../src/network/detail';
import { farRoads } from '../../src/sim/far-field';
import {
  FOCUS_CAP_FROM_M,
  FOCUS_MAX_M,
  FOCUS_MIN_MARGIN_M,
  focusArea,
  nextFocus,
} from '../../src/sim/focus';
import { setup } from './fixtures';

// TASK-523 (plan Task 8): the simulation's focus from the camera's view.

const view = (x: number, y: number, size: number) => ({
  minX: x,
  minY: y,
  maxX: x + size,
  maxY: y + size,
});

test('the focus is the view plus a margin that fills it to about FOCUS_MAX_M, on whole cells', () => {
  // Phase E: a 900 m view gets a margin of 1,550 m (filling 4 km), then whole cells.
  const focus = nextFocus(view(5300, 7700, 900), null);
  expect(focus).toEqual({ minX: 3000, minY: 6000, maxX: 8000, maxY: 11000 });
  expect(5300 - focus.minX).toBeGreaterThanOrEqual(1550);
  expect(focus.maxY - 8600).toBeGreaterThanOrEqual(1550);
  expect(FOCUS_MAX_M % 1000).toBe(0);
});

test('the focus holds while the view moves inside it, and follows it out', () => {
  const first = nextFocus(view(5300, 7700, 900), null);
  // A pan of 500 m keeps the view 1 km inside the focus: it holds.
  expect(nextFocus(view(5800, 7700, 900), first)).toBe(first);
  // Further on it moves.
  const moved = nextFocus(view(7300, 7700, 900), first);
  expect(moved).not.toBe(first);
  expect(moved.minX).toBe(5000);
  // Zoomed out past 3 km, the focus is 4 km round the view's centre; zoomed in to a street
  // inside it, it holds.
  const wide = nextFocus(view(0, 0, 10000), null);
  expect(wide).toEqual({ minX: 3000, minY: 3000, maxX: 7000, maxY: 7000 });
  expect(nextFocus(view(4000, 4000, 300), wide)).toBe(wide);
});

/** A road 12 km long, a node every km, on the x axis. */
function longRoad() {
  const { city, node, street } = buildCity('a 12 km road', 1);
  const nodes = Array.from({ length: 13 }, (_, i) => node(1000 * i, 0));
  for (let i = 0; i < 12; i++) street(nodes[i]!, nodes[i + 1]!, 1);
  return setup(city);
}

test('a street-level view has at least FOCUS_MIN_MARGIN_M of focus round it: no far road in view', () => {
  const compiled = longRoad();
  for (const size of [300, 1000, 2500, FOCUS_CAP_FROM_M]) {
    const shown = view(5000, -size / 2, size);
    const focus = nextFocus(shown, null);
    expect(shown.minX - focus.minX).toBeGreaterThanOrEqual(FOCUS_MIN_MARGIN_M);
    expect(focus.maxX - shown.maxX).toBeGreaterThanOrEqual(FOCUS_MIN_MARGIN_M);
    const far = farRoads(compiled, focusArea(focus));
    for (const lane of compiled.lanes) {
      if (!far[lane.road]) continue;
      const xs = lane.polyline.map((p) => p.x);
      expect(Math.max(...xs) < shown.minX || Math.min(...xs) > shown.maxX).toBe(true);
    }
  }
});

test('a view of a whole region leaves roads in the far field', () => {
  // Phase E: before the cap, a view of the whole place put every road in the focus, and the far
  // field (meso) had none: the page ran micro whatever the switch said.
  const compiled = longRoad();
  const whole = { minX: -500, minY: -6500, maxX: 12500, maxY: 6500 };
  const far = farRoads(compiled, focusArea(nextFocus(whole, null)));
  expect(far.reduce((n, f) => n + f, 0)).toBeGreaterThan(0);
});

test('a focus over the cap is never kept: a whole-region view gets at most 4 x 4 cells', () => {
  // Phase E (M2c): a large current focus (the walk detail's 7 x 7 cells, or one from before the
  // cap) must not survive a view it contains by hysteresis.
  const large = { minX: 0, minY: 0, maxX: 7000, maxY: 7000 };
  const focus = nextFocus(view(-3000, -3000, 13000), large);
  expect(focus).not.toEqual(large);
  expect(focusArea(focus).cells.length).toBeLessThanOrEqual(16);
  expect(focus.maxX - focus.minX).toBeLessThanOrEqual(FOCUS_MAX_M);
  expect(focus.maxY - focus.minY).toBeLessThanOrEqual(FOCUS_MAX_M);
  // A street view inside the large focus does not keep it either: it gets its own (the view plus
  // its margin, grown to whole cells: at most one cell over the cap).
  const inside = nextFocus(view(3000, 3000, 1000), large);
  expect(inside).not.toEqual(large);
  expect(inside.maxX - inside.minX).toBeLessThanOrEqual(FOCUS_MAX_M + 1000);
});

test('a focus covers its cells', () => {
  const area = focusArea({ minX: 0, minY: -1000, maxX: 2000, maxY: 1000 });
  expect(area.cellM).toBe(1000);
  expect(area.cells.sort((a, b) => a - b)).toEqual(
    [cellKey(0, -1), cellKey(0, 0), cellKey(1, -1), cellKey(1, 0)].sort((a, b) => a - b),
  );
});
