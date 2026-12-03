import { Color } from 'three';
import { expect, it } from 'vitest';
import { pointInPolygon } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { ContextFeature, Road } from '../schema';
import { mapPalettes } from '../render/style';
import { buildWater } from './water';

const rectangle = (x: number, y: number, width: number, depth: number): Vec2[] => [
  { x, y },
  { x: x + width, y },
  { x: x + width, y: y + depth },
  { x, y: y + depth },
  { x, y },
];
const road = (line: Vec2[]) => ({ 'r:1': { centerline: line } as Road });

it('TASK-488 lowers a river behind a wall beside a road and a slope elsewhere, inside its edge', () => {
  // A 40 m river along x; a road runs 8 m north of its north edge, nothing beside the south edge.
  const river = rectangle(0, 0, 200, 40);
  const { body, footprint, stats } = buildWater(
    road([
      { x: 0, y: -8 },
      { x: 200, y: -8 },
    ]),
    [{ kind: 'area', class: 'water', rings: [river] }],
    mapPalettes.light,
  );
  const p = body.geometry.getAttribute('position');
  const colour = body.geometry.getAttribute('color');
  const water = new Color(mapPalettes.light.context.water);
  const grass = new Color(mapPalettes.light.context.green);
  let surface = Infinity;
  for (let i = 0; i < p.count; i++) {
    const at = { x: p.getX(i), y: p.getZ(i) };
    // The drop is inside the polygon: no vertex beyond its edge, none above the ground plane.
    expect(at.x).toBeGreaterThanOrEqual(-1e-6);
    expect(at.x).toBeLessThanOrEqual(200 + 1e-6);
    expect(at.y).toBeGreaterThanOrEqual(-1e-6);
    expect(at.y).toBeLessThanOrEqual(40 + 1e-6);
    expect(p.getY(i)).toBeLessThanOrEqual(-0.04 + 1e-6);
    if (Math.abs(colour.getX(i) - water.r) < 1e-6 && Math.abs(colour.getZ(i) - water.b) < 1e-6)
      surface = Math.min(surface, -p.getY(i));
  }
  expect(surface).toBeCloseTo(2);
  // The north edge (by the road) is walled, the south edge sloped; the ends are 40 m of slope
  // or wall each, by the road's reach.
  expect(stats.wallM).toBeGreaterThanOrEqual(200);
  expect(stats.slopeM).toBeGreaterThanOrEqual(200);
  // A slope's foot reaches 8 m in at the south edge, coloured as grass.
  let southFoot = false;
  for (let i = 0; i < p.count; i++)
    if (
      Math.abs(p.getZ(i) - 32) < 1e-6 &&
      Math.abs(colour.getY(i) - grass.g) < 1e-6 &&
      p.getY(i) < -2
    )
      southFoot = true;
  expect(southFoot).toBe(true);
  expect(footprint.geometry.getAttribute('position').count).toBeGreaterThan(0);
});

it('TASK-488 puts no bank between two touching water areas', () => {
  const features: ContextFeature[] = [
    { kind: 'area', class: 'water', rings: [rectangle(0, 0, 100, 30)] },
    { kind: 'area', class: 'water', rings: [rectangle(100, 0, 100, 30)] },
  ];
  const { body, stats } = buildWater({}, features, mapPalettes.light);
  expect(stats.rings).toBe(1);
  const p = body.geometry.getAttribute('position');
  for (let i = 0; i < p.count; i++)
    if (p.getY(i) > -0.1) {
      // Bank tops lie on the united outline only, never on the shared edge at x = 100.
      const at = { x: p.getX(i), y: p.getZ(i) };
      expect(at.y === 0 || at.y === 30 || at.x === 0 || at.x === 200, JSON.stringify(at)).toBe(
        true,
      );
      expect(pointInPolygon(at, rectangle(0, 0, 200, 30))).toBe(true);
    }
});

it('TASK-488 makes no bank along a waterway inside a water area, whichever way either winds', () => {
  const along = [
    { x: 10, y: 15 },
    { x: 190, y: 15 },
  ];
  for (const line of [along, [...along].reverse()])
    for (const ring of [rectangle(0, 0, 200, 30), [...rectangle(0, 0, 200, 30)].reverse()]) {
      const { body, stats } = buildWater(
        {},
        [
          { kind: 'area', class: 'water', rings: [ring] },
          { kind: 'line', class: 'waterway', line },
        ],
        mapPalettes.light,
      );
      expect(stats.rings).toBe(1);
      const p = body.geometry.getAttribute('position');
      for (let i = 0; i < p.count; i++)
        if (p.getY(i) > -0.1)
          expect([0, 30].includes(p.getZ(i)) || [0, 200].includes(p.getX(i))).toBe(true);
    }
});
