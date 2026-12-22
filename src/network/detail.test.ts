import { expect, test } from 'vitest';
import { detailAround, detailCentre, detailTest, openingDetail } from './detail';

test('the detail covers the cells around the focus and nothing beyond', () => {
  const area = detailAround({ x: 500, y: -500 }, 1000, 1000);
  expect(area.cells).toHaveLength(9);
  const inside = detailTest(area);
  expect(inside({ x: -400, y: -1400 })).toBe(true);
  expect(inside({ x: 1999, y: 999 })).toBe(true);
  expect(inside({ x: 2001, y: 0 })).toBe(false);
  expect(inside({ x: 0, y: -2001 })).toBe(false);
  expect(detailCentre(area)).toEqual({ x: 500, y: -500 });
});

test('a small place compiles everything; a large one opens with the cells round its middle', () => {
  expect(
    openingDetail([
      { x: 0, y: 0 },
      { x: 5000, y: 3000 },
    ]),
  ).toBeUndefined();
  const area = openingDetail([
    { x: -11000, y: -11000 },
    { x: 11000, y: 11000 },
  ])!;
  expect(area.cells).toHaveLength(36);
  expect(detailCentre(area)).toEqual({ x: 0, y: 0 });
});
