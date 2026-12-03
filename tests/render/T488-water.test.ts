import { Color, type BufferGeometry } from 'three';
import { expect, test } from 'vitest';
import { pointInPolygon } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import type { ContextFeature, Road } from '../../src/schema';
import { mapPalettes } from '../../src/render/style';
import { buildWater } from '../../src/render3d/water';

// TASK-488 phase 2: water below the land behind a bank inside the water polygon's edge.

const rectangle = (x: number, y: number, width: number, depth: number): Vec2[] => [
  { x, y },
  { x: x + width, y },
  { x: x + width, y: y + depth },
  { x, y: y + depth },
  { x, y },
];
const road = (line: Vec2[]) => ({ 'r:1': { centerline: line } as Road });
const water = (ring: Vec2[], sub?: string): ContextFeature => ({
  kind: 'area',
  class: 'water',
  rings: [ring],
  ...(sub && { sub }),
});
const vertices = (geometry: BufferGeometry) => {
  const p = geometry.getAttribute('position'),
    c = geometry.getAttribute('color');
  return Array.from({ length: p.count }, (_, i) => ({
    at: { x: p.getX(i), y: p.getZ(i) },
    height: p.getY(i),
    colour: new Color(c.getX(i), c.getY(i), c.getZ(i)),
  }));
};
const same = (a: Color, b: number) => a.getHex() === new Color(b).getHex();

test('T488 a river lies below the ground, walled beside a road and sloped elsewhere, inside its edge', () => {
  // A 40 m river along x; a road runs 8 m north of its north edge, nothing beside the south edge.
  const river = rectangle(0, 0, 200, 40);
  const palette = mapPalettes.light;
  const { body, footprint, stats } = buildWater(
    road([
      { x: 0, y: -8 },
      { x: 200, y: -8 },
    ]),
    [water(river)],
    palette,
  );
  const all = vertices(body.geometry);
  for (const v of all) {
    expect(pointInPolygon(v.at, river), JSON.stringify(v.at)).toBe(true);
    expect(v.height).toBeLessThanOrEqual(-0.04 + 1e-6);
  }
  const surface = all.filter((v) => same(v.colour, palette.context.water));
  expect(Math.max(...surface.map((v) => v.height))).toBeCloseTo(-2);
  expect(stats.wallM).toBeGreaterThanOrEqual(200);
  expect(stats.slopeM).toBeGreaterThanOrEqual(200);
  // The north edge is a vertical wall; the south slope's foot reaches 8 m in, below the surface.
  const walls = all.filter((v) => same(v.colour, palette.context.waterWall));
  expect(walls.some((v) => v.at.y === 0 && v.height < -2)).toBe(true);
  const slopes = all.filter((v) => same(v.colour, palette.context.waterBank));
  expect(slopes.some((v) => Math.abs(v.at.y - 32) < 1e-3 && v.height < -2)).toBe(true);
  expect(footprint.geometry.getAttribute('position').count).toBeGreaterThan(0);
});

test('T488 two touching water areas have no bank between them', () => {
  const { body, stats } = buildWater(
    {},
    [water(rectangle(0, 0, 100, 30)), water(rectangle(100, 0, 100, 30))],
    mapPalettes.light,
  );
  expect(stats.rings).toBe(1);
  for (const v of vertices(body.geometry))
    if (v.height > -0.1)
      expect([0, 30].includes(v.at.y) || [0, 200].includes(v.at.x), JSON.stringify(v.at)).toBe(
        true,
      );
});

test('T488 a waterway inside a water area makes no bank, whichever way either winds', () => {
  const along = [
    { x: 10, y: 15 },
    { x: 190, y: 15 },
  ];
  for (const line of [along, [...along].reverse()])
    for (const ring of [rectangle(0, 0, 200, 30), [...rectangle(0, 0, 200, 30)].reverse()]) {
      const { body, stats } = buildWater(
        {},
        [water(ring), { kind: 'line', class: 'waterway', line }],
        mapPalettes.light,
      );
      expect(stats.rings).toBe(1);
      for (const v of vertices(body.geometry))
        if (v.height > -0.1)
          expect([0, 30].includes(v.at.y) || [0, 200].includes(v.at.x)).toBe(true);
    }
});

test('T488 a basin is walled with nothing beside it; a pond is sloped', () => {
  const palette = mapPalettes.dark;
  const basin = buildWater({}, [water(rectangle(0, 0, 60, 40), 'basin')], palette);
  expect(basin.stats.slopeM).toBe(0);
  expect(basin.stats.wallM).toBeCloseTo(200);
  expect(vertices(basin.body.geometry).some((v) => same(v.colour, palette.context.waterWall))).toBe(
    true,
  );
  const pond = buildWater({}, [water(rectangle(0, 0, 60, 40), 'pond')], palette);
  expect(pond.stats.wallM).toBe(0);
  expect(vertices(pond.body.geometry).some((v) => same(v.colour, palette.context.waterBank))).toBe(
    true,
  );
});

test('T488 a slope never reaches across a narrow neck: every bank vertex stays in the water', () => {
  // A 100 m lake with a 3 m channel 40 m long: the lake's mean width sets 8 m slopes, wider than
  // the channel, so its feet are shortened.
  const lake: Vec2[] = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 48.5 },
    { x: 140, y: 48.5 },
    { x: 140, y: 51.5 },
    { x: 100, y: 51.5 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
    { x: 0, y: 0 },
  ];
  const { body, stats } = buildWater({}, [water(lake)], mapPalettes.light);
  expect(stats.shortened).toBeGreaterThan(0);
  for (const v of vertices(body.geometry))
    expect(pointInPolygon(v.at, lake, 1e-3), JSON.stringify(v.at)).toBe(true);
});
