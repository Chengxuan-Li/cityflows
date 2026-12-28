import { expect, test, vi } from 'vitest';
import { BufferGeometry, Float32BufferAttribute } from 'three';
import type { Vec2 } from '../../src/geo/vec2';
import { mapPalettes } from '../../src/render/style';
import { clipGround, createTerrain, terrainAreas } from '../../src/render3d/terrain';
import { buildWater } from '../../src/render3d/water';
import type { ContextFeature } from '../../src/schema';

// clipper2-ts 2.0.1-18 can go for ever round a ring with a stretch of constant y that turns back on
// itself (`withoutTurns`, terrain.ts), which cutting an outline to a box leaves along the box's
// edge. No time limit stops a synchronous loop, so here the library refuses such a ring at once.
vi.mock('clipper2-ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('clipper2-ts')>();
  const turnsBack = (ring: readonly Vec2[], precision: number) => {
    const p = ring.map((v) => [v.x, v.y].map((c) => Math.round(c * 10 ** precision)));
    // The steps between unlike points, twice round, so that a stretch over the ring's end counts.
    const steps = [...p, ...p]
      .map((a, i, all) => [a, all[(i + 1) % all.length]!] as const)
      .filter(([a, b]) => a[0] !== b[0] || a[1] !== b[1]);
    return steps.some(([a, b], i) => {
      const c = steps[i + 1]?.[1];
      return !!c && a[1] === b[1] && b[1] === c[1] && b[0]! > a[0]! !== c[0]! > b[0]!;
    });
  };
  const booleanOpD: typeof real.booleanOpD = (...args) => {
    const [, subject, clip, , precision = 2] = args;
    for (const ring of [...subject, ...(clip ?? [])])
      if (turnsBack(ring, precision)) throw new Error('a flat stretch turns back on itself');
    return real.booleanOpD(...args);
  };
  return { ...real, booleanOpD };
});

/** The plan area of a geometry's triangles. */
function planArea(geometry: BufferGeometry) {
  const p = geometry.getAttribute('position'),
    index = geometry.index;
  let area = 0;
  for (let i = 0; i < (index?.count ?? p.count); i += 3) {
    const [a, b, c] = [0, 1, 2].map((j) => {
      const k = index ? index.getX(i + j) : i + j;
      return { x: p.getX(k), y: p.getZ(k) };
    }) as [Vec2, Vec2, Vec2];
    area += Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
  }
  return area;
}
const shoelace = (ring: readonly Vec2[]) =>
  Math.abs(
    ring.reduce((sum, p, i) => {
      const q = ring[(i + 1) % ring.length]!;
      return sum + (p.x * q.y - q.x * p.y) / 2;
    }, 0),
  );

/** A 10 m terrain grid falling `slope` metres to the metre eastward. */
function terrainOf(cols: number, rows: number, slope: number, features: ContextFeature[] = []) {
  const bytes = Buffer.alloc(cols * rows * 2);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      bytes.writeInt16LE(Math.round((cols - c) * 100 * slope), (r * cols + c) * 2);
  return createTerrain(
    {
      source: 'Test elevations',
      originM: { x: 0, y: 0 },
      cellM: 10,
      cols,
      rows,
      baseM: 100,
      heights: bytes.toString('base64'),
    },
    features,
  );
}

test('a junction outline that just touches the next terrain cell is drawn', () => {
  // Weil am Rhein: the tip reaches 4 micrometres over the cell's edge, y = 0.
  const outline = [
    { x: 9.3, y: 0.06 },
    { x: 8.5, y: -0.4 },
    { x: 8, y: -0.5 },
    { x: 5.66179, y: 0.000004 },
    { x: 5.6, y: -3 },
    { x: 9.9, y: -3 },
  ];
  expect(planArea(terrainAreas([outline], terrainOf(2, 2, 0.1)))).toBeCloseTo(shoelace(outline), 3);
});

test('ground is cut to a boundary that just touches the box round a triangle', () => {
  const ground = () =>
    new BufferGeometry().setAttribute(
      'position',
      new Float32BufferAttribute([0, 0, 0, 10, 0, 0, 0, 0, 10], 3),
    );
  // The box is the triangle's and 1 m: the tip lies on its edge y = -1. Over 32 points, or the
  // boundary is not cut.
  const boundary = (tipY: number) => [
    { x: 9.3, y: -0.94 },
    { x: 8.5, y: -1.4 },
    { x: 8, y: -1.5 },
    { x: 5.66179, y: tipY },
    { x: 5.6, y: -4 },
    { x: 14, y: -4 },
    ...Array.from({ length: 30 }, (_, i) => ({ x: 14 - i / 2, y: 6 + (i % 2) / 10 })),
    { x: -3, y: -0.5 },
  ];
  const clear = planArea(clipGround(ground(), boundary(-1.001)));
  expect(clear).toBeGreaterThan(40);
  expect(planArea(clipGround(ground(), boundary(-0.999996)))).toBeCloseTo(clear, 4);
});

test('a river that just touches the box round a tile of its surface is drawn', () => {
  // The surface is cut to tiles of 32 m and 1 m: a finger of the river ends on the edge y = 31.
  const river = [
    { x: 10, y: 33 },
    { x: 50, y: 33 },
    { x: 56, y: 29 },
    { x: 54, y: 27 },
    { x: 45, y: 31 },
    { x: 46, y: 26 },
    { x: 60, y: 26 },
    { x: 62, y: 33 },
    { x: 150, y: 34 },
    { x: 150, y: 50 },
    { x: 10, y: 49 },
  ];
  const features: ContextFeature[] = [
    { kind: 'area', class: 'water', sub: 'river', rings: [[...river, river[0]!]] },
    {
      kind: 'line',
      class: 'waterway',
      sub: 'river',
      line: [
        { x: 10, y: 41 },
        { x: 150, y: 42 },
      ],
    },
  ];
  const water = buildWater({}, features, mapPalettes.light, [], terrainOf(17, 9, 0.02, features));
  expect(planArea(water.surface.geometry)).toBeCloseTo(shoelace(river), 0);
});
