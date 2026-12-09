import { Group, InstancedMesh, Matrix4, MeshLambertMaterial, SphereGeometry } from 'three';
import { branchedGeometry } from './branched-trees';
import { describe, expect, test } from 'vitest';
import { crownGeometry, crownTwins } from './crowns';

// The model city's puffy crowns (docs/decisions/2026-12-09-model-city-style.md).
describe('crowns', () => {
  test("a crown stays inside its kit's unit envelope, coloured darker underneath", () => {
    const g = crownGeometry('round');
    g.computeBoundingBox();
    const box = g.boundingBox!;
    expect(box.min.y).toBeGreaterThanOrEqual(-1e-6);
    expect(box.max.y).toBeLessThan(1.1);
    expect(Math.max(-box.min.x, box.max.x)).toBeLessThan(2.2);
    const pos = g.getAttribute('position'),
      colour = g.getAttribute('color');
    let low = 0,
      high = 0,
      nLow = 0,
      nHigh = 0;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (y > 0.4 && y < 0.5) {
        low += colour.getX(i);
        nLow++;
      }
      if (y > 0.85) {
        high += colour.getX(i);
        nHigh++;
      }
    }
    expect(high / nHigh).toBeGreaterThan(low / nLow);
  });

  test('twins share their kit mesh instances and swap visibility with it', () => {
    const group = new Group();
    const kit = new InstancedMesh(new SphereGeometry(), new MeshLambertMaterial(), 3);
    kit.name = 'tree-round';
    const cone = new InstancedMesh(new SphereGeometry(), new MeshLambertMaterial(), 2);
    cone.name = 'tree-cone';
    group.add(kit, cone);
    const twins = crownTwins(group, false);
    const twin = group.getObjectByName('crowns-round') as InstancedMesh;
    expect(twin.instanceMatrix).toBe(kit.instanceMatrix);
    expect(twin.count).toBe(3);
    expect(group.getObjectByName('crowns-cone')).toBeUndefined();
    twins.show(true);
    expect([kit.visible, twin.visible, cone.visible]).toEqual([false, true, true]);
    twins.show(false);
    expect([kit.visible, twin.visible]).toEqual([true, false]);
    twins.dispose();
    expect(group.getObjectByName('crowns-round')).toBeUndefined();
    expect(kit.visible).toBe(true);
    // Bare winter broadleaves keep their kit.
    crownTwins(group, true);
    expect(group.getObjectByName('crowns-round')).toBeUndefined();
  });

  test('branched trees stand in the unit envelope; bare ones have wood and no leaves', () => {
    for (const kit of ['round', 'spreading', 'columnar', 'umbrella', 'cone', 'cypress'] as const) {
      const g = branchedGeometry(kit, false);
      g.computeBoundingBox();
      const box = g.boundingBox!;
      expect(box.min.y).toBeGreaterThanOrEqual(-0.06);
      expect(box.max.y).toBeLessThan(1.15);
      expect(Math.max(-box.min.x, box.max.x, -box.min.z, box.max.z)).toBeLessThan(1.6);
    }
    const leafy = branchedGeometry('round', false).getAttribute('position').count;
    const bare = branchedGeometry('round', true).getAttribute('position').count;
    expect(bare).toBeLessThan(leafy);
    expect(bare).toBeGreaterThan(200);
  });

  test('the trees near the focus are drawn branched, and only while the style shows', () => {
    const group = new Group();
    const kit = new InstancedMesh(new SphereGeometry(), new MeshLambertMaterial(), 3);
    kit.name = 'tree-round';
    [0, 100, 1000].forEach((x, i) => kit.setMatrixAt(i, new Matrix4().makeTranslation(x, 0, 0)));
    group.add(kit);
    const twins = crownTwins(group, false);
    const branched = group.getObjectByName('branched-round') as InstancedMesh;
    twins.focus({ x: 0, y: 0 }, 200);
    expect(twins.branched).toBe(0);
    twins.show(true);
    twins.focus({ x: 0, y: 0 }, 200);
    expect([twins.branched, branched.count, branched.visible]).toEqual([2, 2, true]);
    expect(branched.instanceMatrix.array[16 + 12]).toBe(100);
    twins.focus({ x: 990, y: 0 }, 200);
    expect(twins.branched).toBe(1);
    twins.show(false);
    expect([twins.branched, branched.visible]).toEqual([0, false]);
    twins.dispose();
    expect(group.getObjectByName('branched-round')).toBeUndefined();
  });
});
