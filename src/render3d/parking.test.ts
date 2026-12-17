import { Matrix4 } from 'three';
import { expect, test } from 'vitest';
import type { CompiledCity } from '../network';
import { Parking3D } from './parking';

const city = {
  parking: [
    { idx: 0, centroid: { x: 10, y: 20 }, capacity: 40 },
    { idx: 1, centroid: { x: -30, y: 5 }, capacity: 12 },
  ],
} as unknown as CompiledCity;

test('the 3D parking markers read the ground once and are laid out again only when their radius changes', () => {
  let reads = 0;
  const parking = new Parking3D(city, (p) => (reads++, p.x / 10));
  expect(reads).toBe(2);
  const mesh = parking.group.children[0] as unknown as {
    instanceMatrix: { version: number };
    getMatrixAt(i: number, m: Matrix4): void;
  };
  // Zoomed in, the radius stays at its floor: nothing is written or uploaded again.
  parking.update(2, null);
  const version = mesh.instanceMatrix.version;
  parking.update(3.5, null);
  parking.update(3.5, 1);
  expect(mesh.instanceMatrix.version).toBe(version);
  // Zoomed out, it grows with the zoom: every marker is laid out again, at the same height (the
  // selection ring alone reads the ground again).
  const before = reads;
  parking.update(0.1, null);
  expect(mesh.instanceMatrix.version).toBe(version + 1);
  expect(reads).toBe(before);
  const m = new Matrix4();
  mesh.getMatrixAt(1, m);
  expect(m.elements[0]).toBeCloseTo(70);
  expect(m.elements[13]).toBeCloseTo(-3 + 1);
  expect(m.elements[14]).toBeCloseTo(5);
});
