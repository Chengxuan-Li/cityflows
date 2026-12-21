import { expect, test } from 'vitest';
import type { ContextFeature } from '../schema';
import { plumeEmitters, plumeShape, plumeWeather, riseAt, type Emitter } from './plumes';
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
  const emitters = plumeEmitters(instances, features);
  expect(emitters.map((e) => [e.kind, e.x])).toEqual([
    ['tower', 0],
    ['chimney', 400],
    ['chimney', 1000],
  ]);
  expect(emitters[0]).toMatchObject({ ground: 10, top: 151, radiusM: 30 });
  // None without a cooling tower or chimney.
  expect(plumeEmitters(instances.slice(6), features)).toEqual([]);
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
