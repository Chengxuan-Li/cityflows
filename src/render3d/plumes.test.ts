import { expect, test } from 'vitest';
import type { ContextFeature } from '../schema';
import {
  coolingCells,
  centreline,
  plumeEmitters,
  plumeShape,
  plumeWeather,
  riseAt,
  type Emitter,
} from './plumes';
import { buildStructures } from './structures';
import { weatherOf } from './weather';

// The plumes' emitters, their weather and their shape (plumes.ts); the drawing is the GPU's.

const point = (x: number, y: number, sub: string, more: object = {}): ContextFeature => ({
  kind: 'point',
  class: 'structure',
  pos: { x, y },
  sub,
  ...more,
});
const square = (x: number, y: number, r: number) => [
  [
    { x: x - r, y: y - r },
    { x: x + r, y: y - r },
    { x: x + r, y: y + r },
    { x: x - r, y: y + r },
    { x: x - r, y: y - r },
  ],
];
const flat = { grid: undefined, groundAt: () => 10 };

test('working cooling towers and plant chimneys emit; idle ones, short ones outside industry and other structures do not', () => {
  const features: ContextFeature[] = [
    point(0, 0, 'cooling_tower', { heightM: 141, diameterM: 100 }),
    point(200, 0, 'cooling_tower:idle', { heightM: 141, diameterM: 100 }),
    point(400, 0, 'chimney', { heightM: 250 }),
    point(600, 0, 'chimney'),
    point(1000, 0, 'chimney'),
    point(1100, 0, 'chimney:idle'),
    point(1200, 0, 'mast:communication:tube'),
    { kind: 'area', class: 'landuse', sub: 'industrial', rings: square(1050, 0, 100) },
  ];
  const instances = buildStructures(features, flat)!.instances;
  const emitters = plumeEmitters(instances, features, () => 10);
  expect(emitters.map((e) => [e.kind, e.x])).toEqual([
    ['tower', 0],
    ['chimney', 400],
    ['chimney', 1000],
  ]);
  expect(emitters[0]).toMatchObject({ ground: 10, top: 151, radiusM: 30 });
  // None without a cooling tower or chimney.
  expect(plumeEmitters(instances.slice(6), features, () => 10)).toEqual([]);
});

test("a building's chimney part and a cooling tower's building emit from their tops", () => {
  const building = (x: number, heightM: number, sub = 'structure_chimney'): ContextFeature => ({
    kind: 'area',
    class: 'building',
    rings: square(x, 0, 30),
    parts: [{ rings: square(x, 0, 8), sub, heightM }],
  });
  const features: ContextFeature[] = [
    building(0, 195),
    building(200, 40),
    building(400, 195, 'tower'),
    building(500, 195, 'structure_chimney_idle'),
    building(600, 40),
    { kind: 'area', class: 'building', rings: square(800, 0, 10), sub: 'structure_cooling_tower' },
    { kind: 'area', class: 'landuse', sub: 'industrial', rings: square(600, 0, 100) },
  ];
  const emitters = plumeEmitters([], features, (x) => 5 + x / 100);
  expect(emitters).toEqual([
    {
      kind: 'chimney',
      x: 0,
      z: 0,
      ground: expect.closeTo(4.92),
      top: expect.closeTo(199.92),
      radiusM: expect.closeTo(4.51, 2),
    },
    expect.objectContaining({ x: 600, top: expect.closeTo(50.92) }),
    // A block of cooling cells, at the default building's height.
    // A block of cooling cells (here one), its fan plume rising to 1.5 times its height.
    expect.objectContaining({ kind: 'tower', x: 800, radiusM: 7, riseCapM: expect.any(Number) }),
  ]);
});

test('humid, cold weather gives longer, denser plumes; a deck or fog puts a lid on them', () => {
  const w = (preset: keyof typeof weatherOf, season: 'summer' | 'winter' = 'summer') =>
    plumeWeather(weatherOf[preset], season);
  const order = (['clear', 'partlyCloudy', 'overcast', 'rain', 'snow'] as const).map((p) => w(p));
  for (let i = 1; i < order.length; i++) {
    expect(order[i]!.density).toBeGreaterThan(order[i - 1]!.density);
  }
  // Rain's fresh breeze tears its plume, so snow's is the longest, clear sky's the shortest.
  expect(Math.min(...order.map((o) => o.lengthD))).toBe(order[0]!.lengthD);
  expect(Math.max(...order.map((o) => o.lengthD))).toBe(order[4]!.lengthD);
  expect(w('fog').lengthD).toBeGreaterThan(4 * w('clear').lengthD);
  expect(w('clear', 'winter').lengthD).toBeGreaterThan(w('clear').lengthD);
  expect(w('clear').lidM).toBeNull();
  expect(w('fog').lidM).toBe(300);
  expect(w('overcast').lidM).toBe(weatherOf.overcast.clouds!.baseM);
  expect(w('rain').turbulence).toBeGreaterThan(w('clear').turbulence);
});

const tower: Emitter = { kind: 'tower', x: 0, z: 0, ground: 0, top: 141, radiusM: 30 };

test('the plume rises, levels out and bends downwind, lower in strong wind and under a lid', () => {
  const calm = plumeShape(tower, plumeWeather(weatherOf.clear, 'summer'));
  // Wind from 250°: downwind is toward 70°, east-north-east (north is −z).
  expect(calm.axis[0]).toBeCloseTo(Math.sin((70 * Math.PI) / 180));
  expect(calm.axis[1]).toBeCloseTo(-Math.cos((70 * Math.PI) / 180));
  const rises = [0, 50, 200, 1000, 5000].map((x) => riseAt(calm, x));
  for (let i = 1; i < rises.length; i++) expect(rises[i]!).toBeGreaterThan(rises[i - 1]!);
  expect(rises[4]!).toBeLessThanOrEqual(calm.riseM);
  // Briggs: the final rise of a big tower on a gentle day is several hundred metres.
  expect(calm.riseM).toBeGreaterThan(300);
  const windy = plumeShape(tower, { ...plumeWeather(weatherOf.clear, 'summer'), windMs: 12 });
  expect(windy.riseM).toBeLessThan(calm.riseM / 2);
  const fog = plumeShape(tower, plumeWeather(weatherOf.fog, 'summer'));
  expect(fog.capped).toBe(true);
  expect(fog.riseM).toBeLessThanOrEqual(300 - 141);
  // The box holds the plume: from below the rim to over its rise, out to its visible length.
  expect(fog.min[1]).toBeLessThan(0);
  expect(fog.max[1]).toBeGreaterThan(fog.riseM);
  expect(fog.max[0]).toBeGreaterThan(fog.lengthM / 2);
  const chimney = plumeShape(
    { ...tower, kind: 'chimney', radiusM: 4, top: 250 },
    plumeWeather(weatherOf.clear, 'summer'),
  );
  expect(chimney.lengthM).toBeLessThan(calm.lengthM);
  expect(chimney.density).toBeLessThan(calm.density);
});

test("the ribbon's centreline points lie evenly along the plume, from the outlet up", () => {
  const shape = plumeShape(tower, plumeWeather(weatherOf.rain, 'winter'));
  const points = centreline(shape, 32);
  expect(points).toHaveLength(33);
  expect(points[0]).toEqual([0, 0, 0]);
  expect(points[32]![2]).toBeCloseTo(shape.lengthM, 0);
  for (let k = 1; k < points.length; k++) {
    const [x0, h0] = points[k - 1]!,
      [x1, h1] = points[k]!;
    expect(Math.hypot(x1 - x0, h1 - h0)).toBeCloseTo(shape.lengthM / 32, 0);
    expect(h1).toBeCloseTo(riseAt(shape, x1), 1);
  }
});

test('a block of cooling cells: a fan plume a cell along its long axis', () => {
  // 72 m by 18 m, turned 30° off the axes: four cells in a row.
  const c = Math.cos(Math.PI / 6),
    s = Math.sin(Math.PI / 6);
  const at = (u: number, v: number) => ({ x: 100 + u * c - v * s, y: 50 + u * s + v * c });
  // From a short side first, so the long axis is not the first edge's.
  const cells = coolingCells([at(-36, 9), at(-36, -9), at(36, -9), at(36, 9)]);
  expect(cells).toHaveLength(4);
  cells.forEach((cell, k) => {
    const want = at(-27 + 18 * k, 0);
    // In either direction along the axis.
    const other = at(27 - 18 * k, 0);
    const near = (p: { x: number; y: number }) => Math.hypot(cell.x - p.x, cell.z - p.y) < 1e-6;
    expect(near(want) || near(other)).toBe(true);
    expect(cell.radiusM).toBeCloseTo(6.3);
  });
  // A square block 40 m across: two by two.
  expect(coolingCells([at(0, 0), at(40, 0), at(40, 40), at(0, 40)])).toHaveLength(4);
  const block = plumeShape(
    { kind: 'tower', x: 0, z: 0, ground: 0, top: 20, radiusM: 5.25, riseCapM: 10 },
    plumeWeather(weatherOf.rain, 'winter'),
  );
  expect(block.riseM).toBe(10);
});
