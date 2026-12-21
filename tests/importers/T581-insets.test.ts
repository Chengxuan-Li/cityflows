import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { pointInPolygon } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import {
  cityNodeGrid,
  insetBox,
  nodeSurfaceAt,
  terrainInset,
  type NodeGrid,
} from '../../src/importers/lidar/ground';
import { applyLidar } from '../../src/importers/lidar/apply';
import { compile } from '../../src/network';
import { openProject } from '../../src/project/open';
import { saveProject, saveProjectJson } from '../../src/project/save';
import { cityHeights } from '../../src/render3d/heights';
import { createTerrain, drape, groundMesh, terrainLattice } from '../../src/render3d/terrain';
import { buildingBase } from '../../src/render3d/footing';
import { citySchema, scenarioSchema, type City, type TerrainInset } from '../../src/schema';
import { BufferAttribute, BufferGeometry } from 'three';

// TASK-581: finer terrain insets in the city's grid, from the contract to the 3D ground.

const encode = (values: number[]) => {
  const bytes = new Uint8Array(values.length * 2);
  values.forEach((v, i) => {
    const d = Math.round(v * 10);
    bytes[2 * i] = d & 0xff;
    bytes[2 * i + 1] = (d >> 8) & 0xff;
  });
  return Buffer.from(bytes).toString('base64');
};
/** The city's ground: 3% east, 2% south, about 200 m. */
const slope = (p: Vec2) => 0.03 * p.x + 0.02 * p.y;
/** The survey's ground: the slope with a 3 m mound at (150, 150). */
const surveyed = (p: Vec2) => slope(p) + 3 * Math.exp(-((p.x - 150) ** 2 + (p.y - 150) ** 2) / 800);

function grid(): NonNullable<City['terrain']> {
  const cols = 81,
    rows = 81;
  const values: number[] = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) values.push(slope({ x: -100 + 10 * c, y: -100 + 10 * r }));
  return {
    source: 'test tiles',
    originM: { x: -100, y: -100 },
    cellM: 10,
    cols,
    rows,
    baseM: 200,
    heights: encode(values),
  };
}
const area: Vec2[] = [
  { x: 110, y: 110 },
  { x: 190, y: 110 },
  { x: 190, y: 190 },
  { x: 110, y: 190 },
  { x: 110, y: 110 },
];
/** The survey's ground as a 1 m node grid, absolute metres. */
const survey: NodeGrid = {
  x0: 0,
  y0: 0,
  cellM: 1,
  cols: 301,
  rows: 301,
  z: Float64Array.from(
    { length: 301 * 301 },
    (_, k) => 200 + surveyed({ x: k % 301, y: Math.floor(k / 301) }),
  ),
};
function withInset(): City {
  const terrain = grid();
  return {
    ...grid5x5(),
    terrain: { ...terrain, insets: [terrainInset(terrain, survey, area, 'lidar')] },
  };
}

describe('TASK-581 terrain insets', () => {
  test('the inset covers the area and a 30 m band in whole city cells, at 2 m', () => {
    const terrain = grid();
    expect(insetBox(terrain, area)).toEqual([80, 80, 220, 220]);
    const inset = withInset().terrain!.insets![0]!;
    expect(inset).toMatchObject({
      source: 'lidar',
      originM: { x: 80, y: 80 },
      cellM: 2,
      cols: 71,
      rows: 71,
    });
    expect(citySchema.safeParse(withInset()).success).toBe(true);
  });

  test.each([
    ['bytes', (i: TerrainInset) => ({ ...i, cols: i.cols + 1 }), 'byte length'],
    ['cell', (i: TerrainInset) => ({ ...i, cellM: 3 }), 'divide'],
    ['lines', (i: TerrainInset) => ({ ...i, originM: { x: 82, y: 80 } }), "grid's lines"],
    ['outside', (i: TerrainInset) => ({ ...i, originM: { x: 600, y: 80 } }), 'within the grid'],
  ])('the boundary rejects an inset off the contract: %s', (_, change, message) => {
    const city = withInset();
    const bad = {
      ...city,
      terrain: { ...city.terrain!, insets: [change(city.terrain!.insets![0]!)] },
    };
    const parsed = citySchema.safeParse(bad);
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.error?.issues)).toContain(message);
  });

  test('the boundary rejects overlapping insets', () => {
    const city = withInset();
    const inset = city.terrain!.insets![0]!;
    const parsed = citySchema.safeParse({
      ...city,
      terrain: { ...city.terrain!, insets: [inset, inset] },
    });
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.error?.issues)).toContain('overlap');
  });

  test.each([saveProject, saveProjectJson])('insets survive save and open (%#)', async (save) => {
    const city = citySchema.parse(withInset());
    const project = { city, scenarios: [scenarioSchema.parse(defaultScenario('grid5x5'))] };
    expect(await openProject(await save(project))).toEqual({ ok: true, project });
  });

  test('applyLidar sets the ground into the terrain, replacing its own earlier insets only', () => {
    const terrain = grid();
    const inset = terrainInset(terrain, survey, area, 'lidar');
    const other = { ...inset, source: 'other', originM: { x: -100, y: -100 }, cols: 11, rows: 11 };
    const city = {
      ...grid5x5(),
      terrain: { ...terrain, insets: [other, { ...inset, heights: inset.heights }] },
    };
    const source = { name: 'Survey', licence: 'public domain', attribution: 'Survey' };
    const result = {
      buildings: new Map(),
      keepHeight: new Set<number>(),
      crowns: [],
      areas: [area],
    };
    const next = applyLidar(city, 'lidar', source, { ...result, ground: [inset] });
    expect(next.terrain!.insets!.map((i) => i.source)).toEqual(['other', 'lidar']);
    expect(next.terrain!.source).toBe('test tiles');
    // Without ground the terrain is left as it was.
    expect(applyLidar(city, 'lidar', source, result).terrain).toBe(city.terrain);
  });

  test('the 3D terrain draws the survey inside the area, the city at the inset edge, no step between', () => {
    const city = withInset();
    const terrain = createTerrain(city.terrain);
    const plain = createTerrain(grid());
    // Inside the area: the survey's ground (decimetres, triangles).
    for (const p of [
      { x: 150, y: 150 },
      { x: 121.3, y: 177.9 },
    ])
      expect(Math.abs(terrain.surfaceAt(p.x, p.y) - 200 - surveyed(p))).toBeLessThan(0.1);
    // At and beyond the inset's edge: exactly the city's surface.
    for (const p of [
      { x: 80, y: 133 },
      { x: 220, y: 97.5 },
      { x: 140, y: 80 },
      { x: 60, y: 60 },
    ])
      expect(terrain.surfaceAt(p.x, p.y)).toBeCloseTo(plain.surfaceAt(p.x, p.y), 9);
    // Across the band, no step: neighbouring samples 0.1 m apart differ by less than the
    // steeper slope allows.
    for (let x = 60; x < 240; x += 0.1) {
      const step = Math.abs(terrain.surfaceAt(x + 0.1, 150) - terrain.surfaceAt(x, 150));
      expect(step, `${x}`).toBeLessThan(0.1 * 0.3);
    }
    // The lattice is the inset's only where a box meets it.
    expect(terrainLattice(terrain, 0, 0, 10, 10).cellM).toBe(10);
    expect(terrainLattice(terrain, 70, 70, 85, 85).cellM).toBe(2);
  });

  test('the ground mesh lies on the drawn surface and shares every inset edge node', () => {
    const terrain = createTerrain(withInset().terrain);
    const mesh = groundMesh(terrain, { minX: -100, minY: -100, maxX: 700, maxY: 700 });
    const p = mesh.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i),
        y = p.getZ(i);
      expect(Math.abs(p.getY(i) - terrain.surfaceAt(x, y)), `${x}, ${y}`).toBeLessThan(1e-3);
    }
    const index = mesh.index!;
    // The mesh's area in plan is the box's: nothing missing, nothing doubled.
    let area2 = 0;
    for (let i = 0; i < index.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((j) => index.getX(i + j));
      area2 += Math.abs(
        (p.getX(b!) - p.getX(a!)) * (p.getZ(c!) - p.getZ(a!)) -
          (p.getX(c!) - p.getX(a!)) * (p.getZ(b!) - p.getZ(a!)),
      );
    }
    expect(area2 / 2).toBeCloseTo(800 * 800, 0);
    // Watertight: every edge inside the box is shared by two triangles (a T-junction at the
    // inset's edge would leave edges with one).
    const edges = new Map<string, number>();
    const key = (i: number) => `${Math.round(p.getX(i) * 1000)},${Math.round(p.getZ(i) * 1000)}`;
    for (let i = 0; i < index.count; i += 3)
      for (let j = 0; j < 3; j++) {
        const u = key(index.getX(i + j)),
          v = key(index.getX(i + ((j + 1) % 3)));
        const edge = u < v ? `${u}|${v}` : `${v}|${u}`;
        edges.set(edge, (edges.get(edge) ?? 0) + 1);
      }
    const onBox = (k: string) =>
      k.split('|').every((c) => {
        const [x, y] = c.split(',').map(Number);
        return x === -100000 || x === 700000 || y === -100000 || y === 700000;
      });
    const open = [...edges].filter(([k, n]) => n !== 2 && !(n === 1 && onBox(k)));
    expect(open).toEqual([]);
  });

  test('a draped surface across the inset edge follows the drawn surface', () => {
    const terrain = createTerrain(withInset().terrain);
    const flat = new BufferGeometry().setAttribute(
      'position',
      new BufferAttribute(new Float32Array([40, 0, 140, 170, 0, 160, 60, 0, 175]), 3),
    );
    const draped = drape(flat, terrain, 0);
    const p = draped.getAttribute('position');
    expect(p.count).toBeGreaterThan(30);
    for (let i = 0; i < p.count; i++)
      expect(Math.abs(p.getY(i) - terrain.surfaceAt(p.getX(i), p.getZ(i)))).toBeLessThan(1e-3);
    // Pieces split at the inset's 2 m lines inside it, so the surface between corners is flat.
    for (let i = 0; i < p.count; i += 3) {
      const x = (p.getX(i) + p.getX(i + 1) + p.getX(i + 2)) / 3,
        y = (p.getZ(i) + p.getZ(i + 1) + p.getZ(i + 2)) / 3,
        h = (p.getY(i) + p.getY(i + 1) + p.getY(i + 2)) / 3;
      expect(Math.abs(h - terrain.surfaceAt(x, y))).toBeLessThan(1e-3);
    }
  });

  test('a building on the mound stands on the survey ground', () => {
    const terrain = createTerrain(withInset().terrain);
    const house = [
      { x: 145, y: 145 },
      { x: 155, y: 145 },
      { x: 155, y: 155 },
      { x: 145, y: 155 },
      { x: 145, y: 145 },
    ];
    const base = buildingBase([house], terrain);
    let high = -Infinity;
    for (const q of house) high = Math.max(high, 200 + surveyed(q));
    // Uphill ground along the outline, within the decimetre storage.
    expect(Math.abs(base - high)).toBeLessThan(0.15);
    expect(pointInPolygon({ x: 150, y: 150 }, area)).toBe(true);
  });

  test('compile ignores the insets; the 3D heights read them', () => {
    const city = withInset();
    const hash = (value: unknown) =>
      createHash('sha256')
        .update(JSON.stringify(value, (_, v: unknown) => (v instanceof Map ? [...v] : v)))
        .digest('hex');
    const plain = compile({ ...city, terrain: grid() });
    expect(hash(compile(city))).toBe(hash(plain));
    expect(hash(compile(city))).toBe(hash(compile(grid5x5())));
    if (!plain.ok) throw new Error('compile failed');
    const heights = cityHeights(plain.compiled, city);
    expect(heights.terrain.insets?.length).toBe(1);
    expect(
      Math.abs(heights.terrain.groundAt(150, 150) - 200 - surveyed({ x: 150, y: 150 })),
    ).toBeLessThan(0.3);
  });

  test("the city's grid decodes to its node heights", () => {
    const g = cityNodeGrid(grid());
    expect(g.z[0]).toBeCloseTo(200 + slope({ x: -100, y: -100 }), 1);
    expect(nodeSurfaceAt(g, 25, 35)).toBeCloseTo(200 + slope({ x: 25, y: 35 }), 1);
  });
});
