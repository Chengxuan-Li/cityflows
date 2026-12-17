import { Mesh, MeshBasicMaterial } from 'three';
import { expect, test } from 'vitest';
import { opaqueOrder, redrawLater } from './draw-order';

const item = (material: MeshBasicMaterial, renderOrder = 0, id = 0) => ({
  groupOrder: 0,
  renderOrder,
  material,
  materialVariant: 0,
  z: 0,
  id,
});

test('TASK-523 materials made again draw after those made meanwhile, in the order they were made', () => {
  const surfaces = new MeshBasicMaterial(),
    buildings = new MeshBasicMaterial();
  const far = new MeshBasicMaterial();
  const roots = [new Mesh(undefined, surfaces), new Mesh(undefined, buildings)];
  // Made first, the focus's meshes draw before the far layer.
  expect(opaqueOrder(item(buildings), item(far))).toBeLessThan(0);
  redrawLater(roots);
  // As if made again now: after it, and in their own order still.
  expect(opaqueOrder(item(buildings), item(far))).toBeGreaterThan(0);
  expect(opaqueOrder(item(surfaces), item(buildings))).toBeLessThan(0);
  // A material made later still draws after them; a render order still comes first.
  const trees = new MeshBasicMaterial();
  expect(opaqueOrder(item(buildings), item(trees))).toBeLessThan(0);
  expect(opaqueOrder(item(far, 1), item(buildings))).toBeGreaterThan(0);
  // Made again once more, they keep their order among themselves.
  redrawLater(roots);
  expect(opaqueOrder(item(surfaces), item(buildings))).toBeLessThan(0);
  expect(opaqueOrder(item(buildings), item(trees))).toBeGreaterThan(0);
});
