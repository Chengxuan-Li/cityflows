import { InstancedBufferGeometry, InstancedMesh, Mesh, Vector3 } from 'three';
import { expect, test } from 'vitest';
import type { ContextFeature } from '../schema';
import { buildPower, farSupportM } from './power';
import { wireAlpha } from './power-wires';

const run = [0, 350, 700].map((x) => ({ x, y: 0 }));
const features: ContextFeature[] = [
  {
    kind: 'line',
    class: 'power_line',
    sub: 'line',
    line: run,
    voltageKv: 380,
    cables: 6,
    bundle: 4,
  },
  ...run.map((pos): ContextFeature => ({ kind: 'point', class: 'power_tower', pos, sub: 'donau' })),
];
const meshes = (group: THREE_Group) =>
  group.children.filter((o): o is InstancedMesh => o instanceof InstancedMesh);
type THREE_Group = NonNullable<ReturnType<typeof buildPower>>['group'];

test('a three-tower line: one model near and far, every tower once', () => {
  const power = buildPower(features, () => 0)!;
  expect(power.counts).toMatchObject({ supports: 3, implied: 0, spans: 2, templates: 1 });
  // Cables x bundle + an earth wire, per span.
  expect(power.counts.wires).toBe(2 * (6 * 4 + 1));
  const towers = meshes(power.group).filter((m) => m.name === 'power tower');
  expect(towers).toHaveLength(2);
  expect(towers.reduce((sum, m) => sum + m.count, 0)).toBe(3);
  // Far from the camera, the towers draw their far model, which has fewer triangles.
  power.setCamera(new Vector3(350, 100, farSupportM + 500));
  const [near, far] = towers;
  expect([near!.count, far!.count]).toEqual([0, 3]);
  const triangles = (m: InstancedMesh) => m.geometry.getAttribute('position').count / 3;
  expect(triangles(far!)).toBeLessThan(triangles(near!) / 8);
  power.setCamera(new Vector3(350, 100, 0));
  expect([near!.count, far!.count]).toEqual([3, 0]);
});

test('no power line, nothing built', () => {
  expect(buildPower([], () => 0)).toBeUndefined();
});

test('one wire mesh, an instance a wire; a wire under 1.2 px fades by the ratio', () => {
  const power = buildPower(features, () => 0)!;
  const wires = power.group.getObjectByName('power wires') as Mesh<InstancedBufferGeometry>;
  expect(wires.geometry.instanceCount).toBe(power.counts.wires);
  expect(wireAlpha(3)).toBe(1);
  expect(wireAlpha(1.2)).toBe(1);
  expect(wireAlpha(0.3)).toBeCloseTo(0.25, 6);
});
