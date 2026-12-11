import { MeshLambertMaterial, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { shrubGeometry, shrubMeshes, shrubShape, shrubShapes } from './shrubs';

describe('shrubs', () => {
  it('picks every shape, by position only', () => {
    const seen = new Map<string, number>();
    for (let i = 0; i < 2000; i++) {
      const x = (i % 50) * 3.7,
        z = Math.floor(i / 50) * 2.9;
      const shape = shrubShape(x, z);
      expect(shrubShape(x, z)).toBe(shape);
      seen.set(shape, (seen.get(shape) ?? 0) + 1);
    }
    for (const shape of shrubShapes) expect(seen.get(shape)).toBeGreaterThan(100);
  });

  it('stands each shape on the ground, about a unit across', () => {
    for (const shape of [...shrubShapes, 'twigs'] as const) {
      const g = shrubGeometry(shape);
      g.computeBoundingBox();
      const box = g.boundingBox!;
      expect(box.min.y).toBeLessThanOrEqual(0.05);
      expect(box.min.y).toBeGreaterThan(-0.35);
      expect(Math.max(box.max.x - box.min.x, box.max.z - box.min.z)).toBeGreaterThan(0.9);
      expect(Math.max(box.max.x - box.min.x, box.max.z - box.min.z)).toBeLessThan(2.6);
      g.dispose();
    }
  });

  it('builds one instanced mesh per shape in use', () => {
    const material = new MeshLambertMaterial();
    const list = Array.from({ length: 300 }, (_, i) => ({
      at: new Vector3(i * 1.3, 0, (i * 7) % 11),
      r: 1,
      colour: 0x446633,
    }));
    const built = shrubMeshes(list, material);
    expect(built.meshes.length).toBe(shrubShapes.length);
    expect(built.meshes.reduce((sum, m) => sum + m.count, 0)).toBe(list.length);
    built.dispose();
  });
});
