import { expect, test } from 'vitest';
import { detailAround } from '../network';
import type { CompiledCity } from '../network';
import {
  detailFocus,
  focusAround,
  focusCentre,
  focusDetails,
  focusSource,
  inFocus,
  ownsFeature,
  roadsNear,
  TILE_M,
  tileFocus,
  tilesIn,
} from './focus';
import type { ContextFeature } from '../schema';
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

test("TASK-523 tiles: a focus is its 8 by 8 tiles, and each thing is one tile's", () => {
  const origin = { x: -2000, y: -2000 };
  // A focus round a grid corner, and round a point a little off it: the same 64 tiles.
  expect(tilesIn(origin, focusAround({ x: 0, y: 0 }))).toHaveLength(64);
  const off = tilesIn(origin, focusAround({ x: 200, y: -100 }));
  expect(off).toHaveLength(64);
  expect(Math.min(...off.map((t) => t.i))).toBe(0);
  // A thing across tiles (a road, a building) is drawn by the one tile its middle lies in.
  const line = [
    { x: -100, y: 10 },
    { x: 700, y: 10 },
  ];
  const owners = tilesIn(origin, focusAround({ x: 0, y: 0 })).filter(({ i, j }) =>
    inFocus(tileFocus(origin, i, j), line),
  );
  expect(owners).toEqual([{ i: 4, j: 4 }]);
  // A point on a tile edge belongs to the tile above it.
  const point = [{ x: 0, y: 0 }];
  expect(
    tilesIn(origin, focusAround({ x: 0, y: 0 })).filter(({ i, j }) =>
      inFocus(tileFocus(origin, i, j), point),
    ),
  ).toEqual([{ i: 4, j: 4 }]);
  // A tile's build looks at what lies near it too, and draws its own alone.
  const tile = tileFocus(origin, 4, 4);
  expect(tile.maxX - tile.minX).toBeGreaterThan(TILE_M);
  const near = { kind: 'point', class: 'tree', pos: { x: -10, y: 10 } } as ContextFeature;
  const source = {
    nodes: {},
    places: {},
    context: { features: [near] },
  } as unknown as CityGeometry;
  expect(focusSource(source, tile).context!.features).toEqual([near]);
  expect(ownsFeature(tile, near)).toBe(false);
  expect(ownsFeature(tileFocus(origin, 3, 4), near)).toBe(true);
});

test('TASK-523: the roads near a focus, from an index, are those whose box meets it, in order', () => {
  const road = (x: number) => ({
    surface: [
      { x, y: 0 },
      { x: x + 10, y: 5 },
    ],
  });
  const city = { roads: [road(0), road(500), road(-300), road(90)] } as unknown as CompiledCity;
  const focus = focusAround({ x: 50, y: 0 }, 60);
  expect(roadsNear(city, focus)).toEqual(city.roads.filter((r) => inFocus(focus, r.surface)));
  expect(roadsNear(city, undefined)).toBe(city.roads);
});
