import { InstancedMesh, Matrix4, MeshLambertMaterial, Vector3 } from 'three';
import { expect, test } from 'vitest';
import type { City } from '../schema';
import { coverAxis } from '../render/land-cover';
import { cropPlants, cropReach } from './crops';

type Features = NonNullable<City['context']>['features'];
const field = (sub: string, size = 200): Features[number] => ({
  kind: 'area',
  class: 'landuse',
  sub,
  rings: [
    [
      { x: -size / 2, y: -size / 4 },
      { x: size / 2, y: -size / 4 },
      { x: size / 2, y: size / 4 },
      { x: -size / 2, y: size / 4 },
      { x: -size / 2, y: -size / 4 },
    ],
  ],
});
const plants = (crops: ReturnType<typeof cropPlants>) =>
  crops.group.children.flatMap((m) => {
    const mesh = m as InstancedMesh;
    const matrix = new Matrix4();
    return Array.from({ length: mesh.count }, (_, i) => {
      mesh.getMatrixAt(i, matrix);
      return { shape: mesh.name, at: new Vector3().setFromMatrixPosition(matrix) };
    });
  });

test('cereal grows in rows within the reach, the nearest first, the tramlines bare', () => {
  const f = field('farmland:cereal');
  const crops = cropPlants([f], () => 0, { x: 0, y: 0 }, 60, 'summer', 5000);
  const list = plants(crops);
  expect(list.length).toBeGreaterThan(1000);
  expect(list.length).toBeLessThanOrEqual(5000);
  expect(crops.count).toBe(list.length);
  const axis = coverAxis(f.kind === 'area' ? f.rings[0]! : []);
  for (const { at } of list) {
    expect(Math.hypot(at.x, at.z)).toBeLessThanOrEqual(60);
    // No plant on a wheel track (1 m either side of a tramline, 21 m apart).
    const v = -Math.sin(axis) * at.x + Math.cos(axis) * at.z;
    const d = Math.abs(((((v / 21 + 0.5) % 1) + 1) % 1) - 0.5) * 21;
    expect(Math.abs(d - 1)).toBeGreaterThan(0.2);
  }
  crops.dispose();
});

test('no crop on ploughed land or grass, nor maize in winter; rapeseed flowers in spring', () => {
  for (const sub of ['farmland:ploughed', 'farmland:grass'])
    expect(cropPlants([field(sub)], () => 0, { x: 0, y: 0 }, 60, 'summer', 5000).count).toBe(0);
  expect(
    cropPlants([field('farmland:maize')], () => 0, { x: 0, y: 0 }, 60, 'winter', 5000).count,
  ).toBe(0);
  const rapeseed = cropPlants(
    [field('farmland:rapeseed')],
    () => 0,
    { x: 0, y: 0 },
    40,
    'spring',
    5000,
  );
  expect(rapeseed.group.children.map((m) => m.name).sort()).toEqual(['crops bush', 'crops head']);
  // The drawn styles know the plants, and the flowers among them (style-looks.ts).
  const defines = (name: string) =>
    Object.keys(
      (rapeseed.group.getObjectByName(name) as InstancedMesh<never, MeshLambertMaterial>).material
        .defines ?? {},
    ).sort();
  expect(defines('crops bush')).toEqual(['CF_CROP']);
  expect(defines('crops head')).toEqual(['CF_CROP', 'CF_CROP_BLOOM']);
});

test('reach by preset: none on Low, more above Balanced', () => {
  expect(cropReach.low.budget).toBe(0);
  expect(cropReach.high.budget).toBeGreaterThan(cropReach.balanced.budget);
  expect(cropReach.custom).toEqual(cropReach.balanced);
});

test('TASK-706: a plant stands where it stood when the crops are grown round another focus', () => {
  const f = field('farmland:cereal');
  const key = ({ at }: { at: Vector3 }) => `${at.x.toFixed(4)},${at.z.toFixed(4)}`;
  const a = cropPlants([f], () => 0, { x: 0, y: 0 }, 60, 'summer', 50000);
  const b = cropPlants([f], () => 0, { x: 13.7, y: 2.9 }, 60, 'summer', 50000);
  const near = ({ at }: { at: Vector3 }) => Math.hypot(at.x - 7, at.z - 1.5) < 30;
  const mine = new Set(plants(a).filter(near).map(key));
  const theirs = plants(b).filter(near).map(key);
  expect(theirs.length).toBeGreaterThan(200);
  expect(theirs.filter((k) => mine.has(k)).length).toBe(theirs.length);
  a.dispose();
  b.dispose();
});
