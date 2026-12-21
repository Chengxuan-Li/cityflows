import { Box3, InstancedMesh, Matrix4, Vector3 } from 'three';
import { expect, test } from 'vitest';
import type { SolarTables } from '../render/solar';
import { SolarField, solarReach } from './solar';

/** `n` tables of 20 m in a row along x, 30 m apart, facing south. */
function row(n: number, axis = 0): SolarTables {
  return {
    count: n,
    x: Float64Array.from({ length: n }, (_, i) => i * 30 * Math.cos(axis)),
    y: Float64Array.from({ length: n }, (_, i) => i * 30 * Math.sin(axis)),
    axis: new Float32Array(n).fill(axis),
    lengthM: new Float32Array(n).fill(20),
    facing: new Int8Array(n).fill(1),
  };
}
const mesh = (field: SolarField, name: string) =>
  field.group.getObjectByName(name) as InstancedMesh;
/** The world box of instance `i` of a mesh. */
function box(m: InstancedMesh, i: number) {
  const matrix = new Matrix4();
  m.getMatrixAt(i, matrix);
  m.geometry.computeBoundingBox();
  return m.geometry.boundingBox!.clone().applyMatrix4(matrix);
}

test('tables stand within the reach, posts only near the focus, none on Low', () => {
  const field = new SolarField(row(40), () => 0);
  expect(field.update({ x: 0, y: 0 }, solarReach.balanced)).toBe(true);
  // 0 to 480 m: 17 within 500 m, the farthest shrunk away (under 2% of its size) left out.
  expect(field.count).toBe(17);
  expect(mesh(field, 'solar panels').count).toBe(17);
  // Within 250 m: 9 tables, 6 pairs of posts each.
  expect(mesh(field, 'solar posts').count).toBe(9 * 6);
  // A table near the focus at full size: 20 m long, its high edge about 2.5 m up, its low edge
  // 0.8 m, toward +y (the south).
  const b: Box3 = box(mesh(field, 'solar panels'), 0);
  expect(b.max.x - b.min.x).toBeCloseTo(20, 1);
  expect(b.max.y).toBeCloseTo(2.5, 1);
  expect(b.max.z - b.min.z).toBeCloseTo(3.67, 1);
  // Not built again until the focus has moved a third of the reach.
  expect(field.update({ x: 100, y: 0 }, 500)).toBe(false);
  expect(field.update({ x: 200, y: 0 }, 500)).toBe(true);
  expect(field.update({ x: 200, y: 0 }, solarReach.low)).toBe(true);
  expect(field.count).toBe(0);
  expect(field.update({ x: 900, y: 0 }, solarReach.low)).toBe(false);
  field.dispose();
});

test('a table follows the ground along its row; its posts stay upright and reach into it', () => {
  // The ground rises 1 m in 10 toward +x, and 2 m in 10 toward +y (across the row).
  const groundAt = (x: number, y: number) => 0.1 * x + 0.2 * y + 50;
  const field = new SolarField(row(1), groundAt);
  field.update({ x: 0, y: 0 }, 500);
  const panel = mesh(field, 'solar panels');
  const matrix = new Matrix4();
  panel.getMatrixAt(0, matrix);
  // The table's ends: its middle 1.6 m above the ground under it, each end as high above its own.
  for (const end of [-0.5, 0.5]) {
    const p = new Vector3(end, 1.6454, 0).applyMatrix4(matrix);
    expect(p.y - groundAt(p.x, p.z)).toBeCloseTo(1.6454, 3);
  }
  // Posts: upright (their columns unsheared), standing in the ground at either side of the row.
  const posts = mesh(field, 'solar posts');
  for (let i = 0; i < posts.count; i++) {
    const b = box(posts, i);
    const centre = b.getCenter(new Vector3());
    expect(b.max.x - b.min.x).toBeCloseTo(0.08, 3);
    for (const z of [b.min.z, b.max.z]) expect(b.min.y).toBeLessThan(groundAt(centre.x, z) - 0.4);
  }
  field.dispose();
});

test('tables turn with their row and face the equator by their facing', () => {
  const tables = row(1, Math.PI / 6);
  tables.facing[0] = -1;
  const field = new SolarField(tables, () => 0);
  field.update({ x: 0, y: 0 }, 500);
  const matrix = new Matrix4();
  mesh(field, 'solar panels').getMatrixAt(0, matrix);
  // The low edge (+z in the unit table) lies toward -v: (sin a, -cos a).
  const low = new Vector3(0, 0.8, 1.8).applyMatrix4(matrix);
  expect(low.x).toBeCloseTo(Math.sin(Math.PI / 6) * 1.8, 2);
  expect(low.z).toBeCloseTo(-Math.cos(Math.PI / 6) * 1.8, 2);
  field.dispose();
});
