import { InstancedMesh, LineSegments, Matrix4, Quaternion, Vector3 } from 'three';
import { expect, test } from 'vitest';
import type { ContextFeature } from '../schema';
import { structureOutlines, structureSize } from '../render/structures';
import type { Graphics } from 'pixi.js';
import { drawStructures } from '../render/layers/structures';
import type { MapPalette } from '../render/style';
import { buildStructures } from './structures';

// The structures' 3D build (structures.ts): instances by shape, each standing on the lowest ground
// under its foot (or on a roof), and a guyed mast's guys down to the ground.

const point = (x: number, y: number, sub: string, more: object = {}): ContextFeature => ({
  kind: 'point',
  class: 'structure',
  pos: { x, y },
  sub,
  ...more,
});
/** A slope: up 0.1 m a metre eastward. */
const terrain = { grid: undefined, groundAt: (x: number) => 0.1 * x };

test('instances by shape, each from the lowest ground under its foot to its height above it', () => {
  const features = [
    point(100, 0, 'chimney', { heightM: 120, diameterM: 8 }),
    point(200, 0, 'chimney'),
    point(300, 0, 'storage_tank', { diameterM: 20 }),
    point(400, 0, 'cooling_tower', { heightM: 141, diameterM: 100 }),
    point(500, 0, 'mast:communication:guyed_tube', { heightM: 116.17 }),
    point(600, 0, 'tower:observation:lattice'),
    point(700, 0, 'crane:gantry'),
    point(800, 0, 'unknown'),
  ];
  const built = buildStructures(features, terrain)!;
  expect(built.counts).toMatchObject({
    chimneyMarked: 1,
    chimney: 1,
    tank: 1,
    coolingTower: 1,
    mastAntennas: 1,
    lookout: 1,
    craneGantry: 1,
    guys: 9,
    lifted: 0,
  });
  expect(built.counts.braces).toBeGreaterThan(0);
  const meshes = built.group.children.filter((o): o is InstancedMesh => o instanceof InstancedMesh);
  expect(meshes).toHaveLength(7);
  const m = new Matrix4(),
    at = new Vector3(),
    scale = new Vector3();
  for (const mesh of meshes)
    for (let k = 0; k < mesh.count; k++) {
      mesh.getMatrixAt(k, m);
      m.decompose(at, new Quaternion(), scale);
      const instance = built.instances.find((i) => i.pos.x === at.x)!;
      const s = instance.structure;
      const reach = mesh.name.includes('crane') ? 0.6 * s.heightM : s.diameterM / 2;
      // The lowest of the centre and four points round it, on a slope the western one (to the
      // millimetre: the instance matrices are 32-bit).
      expect(instance.base).toBeCloseTo(0.1 * (at.x - reach), 6);
      const crane = mesh.name.includes('crane');
      expect(at.y).toBeCloseTo(instance.base - (crane ? 0 : 1), 3);
      expect(at.y + scale.y).toBeCloseTo(instance.base + s.heightM, 3);
    }
  built.dispose();
});

test('a guyed mast has nine guys, each from the mast to its anchor on the ground', () => {
  const built = buildStructures(
    [point(50, 50, 'mast:other:guyed_tube', { heightM: 100 })],
    terrain,
  )!;
  const guys = built.group.getObjectByName('structures guys') as LineSegments;
  const p = guys.geometry.getAttribute('position');
  expect(p.count).toBe(18);
  for (let i = 1; i < p.count; i += 2) {
    expect(p.getY(i)).toBeCloseTo(0.1 * p.getX(i), 4);
    expect(Math.hypot(p.getX(i) - 50, p.getZ(i) - 50)).toBeCloseTo(60, 3);
  }
});

test('a mast in a building taller than itself stands on its roof', () => {
  const ring = [
    { x: -10, y: -10 },
    { x: 10, y: -10 },
    { x: 10, y: 10 },
    { x: -10, y: 10 },
    { x: -10, y: -10 },
  ];
  const features: ContextFeature[] = [
    { kind: 'area', class: 'building', rings: [ring], heightM: 20 },
    point(0, 0, 'mast:communication:tube', { heightM: 6 }),
    // A chimney in a hall rises from the ground.
    point(5, 5, 'chimney', { heightM: 6 }),
  ];
  const flat = { grid: undefined, groundAt: () => 0 };
  const built = buildStructures(features, flat)!;
  expect(built.counts.lifted).toBe(1);
  expect(built.instances.map((i) => i.base)).toEqual([20, 0]);
});

test('untagged sizes by kind', () => {
  const size = (sub: string, more: object = {}) =>
    structureSize(point(0, 0, sub, more) as Extract<ContextFeature, { kind: 'point' }>)!;
  expect(size('chimney')).toMatchObject({ heightM: 30, diameterM: 2 });
  expect(size('mast:lighting:tube')).toMatchObject({ heightM: 15, diameterM: 0.4 });
  expect(size('mast:communication:lattice', { heightM: 120 })).toMatchObject({ diameterM: 1.5 });
  expect(size('tower:communication:concrete')).toMatchObject({ heightM: 60, diameterM: 6 });
  expect(size('water_tower')).toMatchObject({ heightM: 30, diameterM: 12 });
  expect(size('storage_tank', { diameterM: 40 })).toMatchObject({ heightM: 20 });
  expect(size('storage_tank', { diameterM: 4 })).toMatchObject({ heightM: 5 });
  expect(size('cooling_tower', { diameterM: 100 })).toMatchObject({ heightM: 130 });
  expect(size('cooling_tower')).toMatchObject({ heightM: 100, diameterM: 77 });
  expect(size('crane:tower')).toMatchObject({ heightM: 40, diameterM: 36 });
});

test('an idle chimney or cooling tower is drawn as one', () => {
  const features = [
    point(0, 0, 'chimney:idle', { heightM: 120 }),
    point(100, 0, 'chimney:idle'),
    point(200, 0, 'cooling_tower:idle', { heightM: 141, diameterM: 100 }),
  ];
  const sizes = features.map((f) => structureSize(f as Extract<ContextFeature, { kind: 'point' }>));
  expect(sizes).toMatchObject([
    { kind: 'chimney', type: 'idle', heightM: 120 },
    { kind: 'chimney', type: 'idle', heightM: 30, diameterM: 2 },
    { kind: 'cooling_tower', type: 'idle', heightM: 141, diameterM: 100 },
  ]);
  const built = buildStructures(features, terrain)!;
  expect(built.counts).toMatchObject({ chimneyMarked: 1, chimney: 1, coolingTower: 1 });
  // The 2D layer: a dark disc for each chimney, a pale one for the tower.
  const fills: number[] = [];
  const g = {
    circle: () => g,
    fill: (c: number) => (fills.push(c), g),
    stroke: () => g,
  };
  drawStructures(g as unknown as Graphics, features, {
    context: { building: 1, buildingEdge: 2 },
  } as unknown as MapPalette);
  expect(fills).toEqual([2, 2, 1]);
});

test('the cooling tower narrows to its throat and widens to its top', () => {
  const built = buildStructures([point(0, 0, 'cooling_tower', { heightM: 100 })], {
    grid: undefined,
    groundAt: () => 0,
  })!;
  const mesh = built.group.children[0] as InstancedMesh;
  const p = mesh.geometry.getAttribute('position');
  const radius = (y: number) => {
    let r = 0;
    for (let i = 0; i < p.count; i++)
      if (Math.abs(p.getY(i) - y) < 1e-6) r = Math.max(r, Math.hypot(p.getX(i), p.getZ(i)));
    return r;
  };
  const rings = [...new Set(Array.from({ length: p.count }, (_, i) => p.getY(i)))].sort();
  const throat = Math.min(...rings.filter((y) => y > 0 && y < 0.99).map(radius));
  expect(throat).toBeLessThan(radius(0));
  expect(throat).toBeLessThan(radius(1));
  expect(radius(0)).toBeCloseTo(0.5, 6);
});

test('no structures, nothing built', () => {
  expect(buildStructures([], terrain)).toBeUndefined();
});

test('the 2D and 3D buildings leave out the round outline a structure point stands for, only that', () => {
  const ring = (cx: number, cy: number, r: number, n: number) => {
    const points = Array.from({ length: n }, (_, i) => ({
      x: cx + r * Math.cos((i / n) * 2 * Math.PI),
      y: cy + r * Math.sin((i / n) * 2 * Math.PI),
    }));
    return [...points, points[0]!];
  };
  const area = (rings: { x: number; y: number }[][]): ContextFeature => ({
    kind: 'area',
    class: 'building',
    rings,
  });
  const tank = area([ring(100, 100, 10, 24)]);
  // A hall round a chimney with its diameter at the hall's centre, and an untagged hall.
  const hall = area([ring(300, 100, 30, 4)]);
  const other = area([ring(500, 100, 10, 24)]);
  const features = [
    tank,
    hall,
    other,
    point(100.2, 100, 'storage_tank', { diameterM: 20 }),
    point(300, 100, 'chimney', { diameterM: 4 }),
    point(500, 100, 'mast'),
  ];
  expect(structureOutlines(features)).toEqual(new Set([tank]));
  expect(structureOutlines(features)).toBe(structureOutlines(features));
});
