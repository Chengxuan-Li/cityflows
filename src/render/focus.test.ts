import { expect, test } from 'vitest';
import { detailAround } from '../network';
import type { CompiledCity } from '../network';
import { detailFocus, focusAround, focusCentre, focusDetails, focusSource, inFocus } from './focus';
import type { CityGeometry } from './types';

test('a focus keeps what meets its box; no focus keeps everything', () => {
  const focus = focusAround({ x: 0, y: 0 }, 100);
  expect(inFocus(focus, [{ x: 150, y: 0 }])).toBe(false);
  expect(
    inFocus(focus, [
      { x: -150, y: 0 },
      { x: 150, y: 0 },
    ]),
  ).toBe(true);
  expect(inFocus(undefined, [{ x: 1e6, y: 0 }])).toBe(true);
  const source = {
    nodes: {},
    places: {},
    context: {
      features: [
        { kind: 'point', class: 'tree', pos: { x: 50, y: 0 } },
        { kind: 'point', class: 'tree', pos: { x: 500, y: 0 } },
      ],
    },
  } as unknown as CityGeometry;
  expect(focusSource(source, focus).context!.features).toHaveLength(1);
  expect(focusSource(source, undefined)).toBe(source);
  const details = {
    trees: { trees: [{ pos: { x: 0, y: 0 } }, { pos: { x: 0, y: 300 } }] },
    street: { lamps: [], signs: [{ pos: { x: 99, y: 99 } }], curbs: [] },
  };
  const near = focusDetails(details, focus);
  expect(near.trees.trees).toHaveLength(1);
  expect(near.street.signs).toHaveLength(1);
});

test("a place's detail area is its focus for placing trees and furniture", () => {
  const detail = detailAround({ x: 0, y: 0 }, 3000);
  const focus = detailFocus({ detail } as CompiledCity)!;
  expect([focus.minX, focus.minY, focus.maxX, focus.maxY]).toEqual([-3000, -3000, 3000, 3000]);
  expect(detailFocus({} as CompiledCity)).toBeUndefined();
});

test('the focus is built round the camera, toward its target', () => {
  // Over its target: the target.
  expect(focusCentre({ x: 300, y: 400 }, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
  // A low camera 3 km off: 1 km in from the camera, so both stand in the 4 km box.
  const centre = focusCentre({ x: 0, y: 3000 }, { x: 0, y: 0 });
  expect(centre.x).toBeCloseTo(0);
  expect(centre.y).toBeCloseTo(2000);
  const box = focusAround(centre);
  // From high over it, round the target.
  expect(focusCentre({ x: 0, y: 3000 }, { x: 0, y: 0 }, 1500)).toEqual({ x: 0, y: 0 });
  for (const p of [
    { x: 0, y: 3000 },
    { x: 0, y: 0 },
  ])
    expect(inFocus(box, [p])).toBe(true);
});
