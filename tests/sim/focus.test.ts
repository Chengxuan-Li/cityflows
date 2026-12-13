import { expect, test } from 'vitest';
import { cellKey } from '../../src/network/detail';
import { FOCUS_MARGIN_M, focusArea, nextFocus } from '../../src/sim/focus';

// TASK-523 (plan Task 8): the simulation's focus from the camera's view.

const view = (x: number, y: number, size: number) => ({
  minX: x,
  minY: y,
  maxX: x + size,
  maxY: y + size,
});

test('the focus is the view plus at least 2 km, on whole cells', () => {
  const focus = nextFocus(view(5300, 7700, 900), null);
  expect(focus).toEqual({ minX: 3000, minY: 5000, maxX: 9000, maxY: 11000 });
  expect(5300 - focus.minX).toBeGreaterThanOrEqual(FOCUS_MARGIN_M);
  expect(focus.maxY - 8600).toBeGreaterThanOrEqual(FOCUS_MARGIN_M);
});

test('the focus holds while the view moves inside it, and follows it out', () => {
  const first = nextFocus(view(5300, 7700, 900), null);
  // A pan of 800 m keeps the view 1 km inside the focus: it holds.
  expect(nextFocus(view(6100, 7700, 900), first)).toBe(first);
  // Further on it moves.
  const moved = nextFocus(view(7300, 7700, 900), first);
  expect(moved).not.toBe(first);
  expect(moved.minX).toBe(5000);
  // Zoomed in to a street, the focus shrinks once it is over four times what the view needs.
  const wide = nextFocus(view(0, 0, 10000), null);
  expect(nextFocus(view(4000, 4000, 300), wide)).not.toBe(wide);
  expect(nextFocus(view(4000, 4000, 3000), wide)).toBe(wide);
});

test('a focus covers its cells', () => {
  const area = focusArea({ minX: 0, minY: -1000, maxX: 2000, maxY: 1000 });
  expect(area.cellM).toBe(1000);
  expect(area.cells.sort((a, b) => a - b)).toEqual(
    [cellKey(0, -1), cellKey(0, 0), cellKey(1, -1), cellKey(1, 0)].sort((a, b) => a - b),
  );
});
