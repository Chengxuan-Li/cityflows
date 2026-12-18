import { describe, expect, test } from 'vitest';
import type { Vec2 } from '../geo/vec2';
import { buildContext } from './context';
import { buildingBase, edgeGround, footingSize, plinthWalls } from './footing';
import { createTerrain } from './terrain';

/** A 10 m grid over 0 to 100 m each way, its heights (metres over 100) from `height`. */
function grid(height: (x: number, y: number) => number) {
  const cols = 11,
    rows = 11;
  const bytes = Buffer.alloc(cols * rows * 2);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      bytes.writeInt16LE(Math.round(height(c * 10, r * 10) * 10), (r * cols + c) * 2);
  return {
    source: 'Test elevations',
    originM: { x: 0, y: 0 },
    cellM: 10,
    cols,
    rows,
    baseM: 100,
    heights: bytes.toString('base64'),
  };
}

const box = (x: number, y: number, w: number, d: number): Vec2[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + d },
  { x, y: y + d },
  { x, y },
];

describe('building base on a slope', () => {
  // The ground rises `grade` metres a metre eastward.
  const slope = (grade: number) => createTerrain(grid((x) => grade * x));

  test('stands on the uphill ground while the drop is a storey or less', () => {
    // 12 m deep at 20 %: a 2.4 m drop.
    const terrain = slope(0.2);
    const base = buildingBase([box(30, 30, 12, 10)], terrain);
    expect(base).toBeCloseTo(100 + 0.2 * 42, 5);
  });

  test('keeps a storey of plinth, then splits a deeper drop evenly', () => {
    // 20 m at 25 %: a 5 m drop, a 3 m plinth and 2 m dug in.
    expect(buildingBase([box(20, 30, 20, 10)], slope(0.25))).toBeCloseTo(100 + 5 + 3, 5);
    // 40 m at 40 %: a 16 m drop, 8 m either way, never more than half the drop.
    const terrain = slope(0.4);
    const base = buildingBase([box(20, 30, 40, 10)], terrain);
    expect(base).toBeCloseTo(100 + 8 + 8, 5);
    expect(base - (100 + 8)).toBeLessThanOrEqual(16 / 2 + 1e-9);
    expect(100 + 24 - base).toBeLessThanOrEqual(16 / 2 + 1e-9);
  });

  test('on level ground is the ground', () => {
    expect(buildingBase([box(30, 30, 12, 10)], createTerrain(grid(() => 7)))).toBe(107);
  });

  test("reads the outline's ground exactly, between the grid's samples too", () => {
    // A ridge along the cells' folds that sampling every 10 m would step over.
    const terrain = createTerrain(grid((x, y) => ((x + y) % 20 === 0 ? 6 : 0)));
    const a = { x: 3, y: 41 },
      b = { x: 77, y: 52 };
    const [low, high] = edgeGround(a, b, terrain);
    let lo = Infinity,
      hi = -Infinity;
    for (let i = 0; i <= 20000; i++) {
      const h = terrain.surfaceAt(a.x + ((b.x - a.x) * i) / 20000, a.y + ((b.y - a.y) * i) / 20000);
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
    }
    // At or beyond every sample, and within a millimetre of the densest.
    expect(low).toBeLessThanOrEqual(lo);
    expect(high).toBeGreaterThanOrEqual(hi);
    expect(lo - low).toBeLessThan(0.001);
    expect(high - hi).toBeLessThan(0.001);
    expect(high).toBeCloseTo(106, 6);
  });
});

describe('plinth', () => {
  test('meets the ground all along the downhill edges, and the buried edges have none', () => {
    // A bowl-shaped slope, so the ground along each edge bends between the grid lines.
    const terrain = createTerrain(grid((x, y) => 0.15 * x + 0.002 * (y - 50) ** 2));
    const rings = [box(23, 27, 31, 18), box(30, 32, 8, 6).reverse()];
    const base = buildingBase(rings, terrain);
    const positions = plinthWalls(rings, base, terrain);
    expect(positions.length).toBeGreaterThan(0);
    // Each wall is two triangles: corners a-low, a-base, b-base, a-low, b-base, b-low.
    const walls: { a: Vec2; b: Vec2; low: number }[] = [];
    for (let i = 0; i < positions.length; i += 18) {
      expect(positions[i + 4]).toBe(base);
      expect(positions[i + 7]).toBe(base);
      walls.push({
        a: { x: positions[i]!, y: positions[i + 2]! },
        b: { x: positions[i + 15]!, y: positions[i + 17]! },
        low: positions[i + 1]!,
      });
    }
    for (const ring of rings)
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1]!,
          b = ring[i]!;
        const wall = walls.find(
          (w) =>
            (w.a.x === a.x && w.a.y === a.y && w.b.x === b.x && w.b.y === b.y) ||
            (w.a.x === b.x && w.a.y === b.y && w.b.x === a.x && w.b.y === a.y),
        );
        const exposed = edgeGround(a, b, terrain)[0] < base - footingSize.minimumM;
        expect(!!wall).toBe(exposed);
        if (!wall) continue;
        // No gap: at every point of the edge the wall reaches from below the ground to the base.
        for (let t = 0; t <= 1; t += 0.01) {
          const h = terrain.surfaceAt(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
          expect(wall.low).toBeLessThanOrEqual(h - footingSize.sinkM + 1e-9);
        }
      }
  });

  test('the drawn building stands on its base, its plinth down to the ground', () => {
    const terrain = createTerrain(grid((x) => 0.2 * x));
    const ring = box(30, 30, 12, 10);
    const context = buildContext(
      [{ kind: 'area', class: 'building', rings: [ring], heightM: 9 }],
      terrain,
    );
    for (const mesh of [context.buildings, context.detailedBuildings]) {
      mesh.computeBoundingBox();
      expect(mesh.boundingBox!.max.y).toBeCloseTo(100 + 8.4 + 9, 4);
      expect(mesh.boundingBox!.min.y).toBeCloseTo(100 + 6 - footingSize.sinkM, 4);
    }
    expect(context.roofs[0]!.base).toBeCloseTo(108.4, 5);
    context.buildings.dispose();
    context.detailedBuildings.dispose();
    context.ground.dispose();
  });
});

test('level ground draws the buildings as on a flat map, lifted to the ground', () => {
  const features = [
    { kind: 'area', class: 'building', rings: [box(30, 30, 12, 10)], heightM: 9, levels: 3 },
    {
      kind: 'area',
      class: 'building',
      rings: [box(60, 20, 15, 25), box(65, 28, 5, 6).reverse()],
      roof: { shape: 'gabled' },
      heightM: 12,
    },
  ] as const;
  const flat = buildContext(features.map((f) => structuredClone(f)) as never);
  const level = buildContext(
    features.map((f) => structuredClone(f)) as never,
    createTerrain(grid(() => 4)),
  );
  for (const key of ['buildings', 'detailedBuildings'] as const) {
    const a = flat[key],
      b = level[key];
    expect(Object.keys(b.attributes).sort()).toEqual(Object.keys(a.attributes).sort());
    for (const name of Object.keys(a.attributes)) {
      const x = a.getAttribute(name).array,
        y = b.getAttribute(name).array;
      expect(y.length).toBe(x.length);
      for (let i = 0; i < x.length; i++)
        expect(y[i]).toBeCloseTo(name === 'position' && i % 3 === 1 ? x[i]! + 104 : x[i]!, 4);
    }
    a.dispose();
    b.dispose();
  }
});
