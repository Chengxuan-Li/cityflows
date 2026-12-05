import { areaD } from 'clipper2-ts';
import { expect, test } from 'vitest';
import type { Vec2 } from '../../src/geo/vec2';
import { seaPolygons } from '../../src/importers/osm/coastline';
import type { OsmData } from '../../src/importers/osm/parse';

// TASK-488 phase 3: the sea from `natural=coastline` ways (land left, sea right), closed against
// the bounds. In the local frame (y south) a coastline running east has the sea to its south.

const square: Vec2[] = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 100 },
  { x: 0, y: 100 },
];
function osm(lines: Vec2[][], closed: boolean[] = []) {
  const positions = new Map<number, Vec2>();
  let id = 1;
  const data: OsmData = { node: [], relation: [], way: [] };
  lines.forEach((line, w) => {
    const ids = line.map((p) => {
      positions.set(id, p);
      return id++;
    });
    if (closed[w]) ids.push(ids[0]!);
    data.way.push({ id: w + 1, nd: ids, tag: { natural: 'coastline' } });
  });
  return { data, positions };
}
const area = (polygons: Vec2[][][]) =>
  polygons.reduce((s, rings) => s + rings.reduce((t, r) => t + areaD(r), 0), 0);

test('T488 a coastline crossing the bounds gives the sea on its right', () => {
  const { data, positions } = osm([
    [
      { x: -10, y: 50 },
      { x: 50, y: 50 },
      { x: 110, y: 50 },
    ],
  ]);
  const { polygons, open } = seaPolygons(data, positions, square);
  expect(open).toBe(0);
  expect(area(polygons)).toBeCloseTo(5000);
  for (const ring of polygons.flat()) for (const p of ring) expect(p.y).toBeGreaterThanOrEqual(50);
});

test('T488 a coastline split into ways, and one crossing twice, close the sea along the boundary', () => {
  // A bay: the coast enters on the west, dips south, and leaves on the west again; sea inside it.
  const { data, positions } = osm([
    [
      { x: -10, y: 20 },
      { x: 60, y: 20 },
    ],
    [
      { x: 60, y: 20 },
      { x: 60, y: 80 },
      { x: -10, y: 80 },
    ],
  ]);
  data.way[1]!.nd[0] = data.way[0]!.nd.at(-1)!;
  // Running east then south then west, the sea is on the left: inside the bay.
  const { polygons } = seaPolygons(data, positions, square);
  expect(area(polygons)).toBeCloseTo(60 * 60);
});

test('T488 an island ring is a hole in the sea; a closed counter-clockwise ring is sea', () => {
  const island = [
    { x: 40, y: 70 },
    { x: 40, y: 80 },
    { x: 50, y: 80 },
    { x: 50, y: 70 },
  ];
  expect(areaD(island)).toBeLessThan(0);
  const { data, positions } = osm(
    [
      [
        { x: -10, y: 50 },
        { x: 110, y: 50 },
      ],
      island,
    ],
    [false, true],
  );
  const { polygons } = seaPolygons(data, positions, square);
  expect(area(polygons)).toBeCloseTo(5000 - 100);
  expect(polygons[0]).toHaveLength(2);
  // A lagoon: sea enclosed by land, inside the bounds, with no coastline crossing them.
  const lagoon = osm([[...island].reverse()], [true]);
  expect(area(seaPolygons(lagoon.data, lagoon.positions, square).polygons)).toBeCloseTo(100);
});

test("T488 the polygon import's ring clips the sea", () => {
  const triangle = [
    { x: 0, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ];
  const { data, positions } = osm([
    [
      { x: -10, y: 50 },
      { x: 110, y: 50 },
    ],
  ]);
  // The triangle's part south of y = 50: a trapezium of 5000 - 1250.
  expect(area(seaPolygons(data, positions, triangle).polygons)).toBeCloseTo(3750);
});

test('T488 with no coastline crossing, the bounds are sea or land by the nearest one', () => {
  const east = osm([
    [
      { x: -50, y: 150 },
      { x: 150, y: 150 },
    ],
  ]);
  expect(seaPolygons(east.data, east.positions, square).polygons).toEqual([]);
  const west = osm([
    [
      { x: 150, y: 150 },
      { x: -50, y: 150 },
    ],
  ]);
  expect(area(seaPolygons(west.data, west.positions, square).polygons)).toBeCloseTo(10000);
});

test('T488 a coastline ending inside the bounds gives no sea', () => {
  const { data, positions } = osm([
    [
      { x: -10, y: 50 },
      { x: 50, y: 50 },
    ],
  ]);
  expect(seaPolygons(data, positions, square)).toEqual({ polygons: [], open: 1 });
});
