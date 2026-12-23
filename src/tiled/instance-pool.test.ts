import {
  BoxGeometry,
  Color,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  Scene,
  Vector3,
  type Object3D,
} from 'three';
import { describe, expect, it } from 'vitest';
import { createInstancePools, poolable } from './instance-pool';

/** A tile's instanced mesh at its corner, with `n` boxes along x. */
function tileMesh(material: MeshLambertMaterial, corner: number, n: number) {
  const mesh = new InstancedMesh(new BoxGeometry(1, 2, 1), material, n);
  for (let i = 0; i < n; i++) {
    mesh.setMatrixAt(i, new Matrix4().makeTranslation(10 * i, 1, 0));
    mesh.setColorAt(i, new Color(i / n, 0.5, 1));
  }
  mesh.position.set(corner, 0, 5000);
  mesh.updateMatrix();
  return mesh;
}

const worldOf = (mesh: InstancedMesh, i: number) => {
  const m = new Matrix4();
  mesh.getMatrixAt(i, m);
  mesh.updateMatrixWorld(true);
  return new Vector3().setFromMatrixPosition(m.premultiply(mesh.matrixWorld));
};

describe('the tiled view’s instance pools', () => {
  it('draws the instances of tiles’ meshes alike as one mesh, where they stand', () => {
    const scene = new Scene();
    const material = new MeshLambertMaterial();
    const a = tileMesh(material, 0, 3),
      b = tileMesh(material, 500, 2);
    const other = tileMesh(new MeshLambertMaterial(), 1000, 4);
    scene.add(a, b, other);
    const made: Object3D[] = [];
    const pools = createInstancePools({
      parent: scene,
      made: (pool) => made.push(pool),
      dropped: (pool) => made.splice(made.indexOf(pool), 1),
    });
    expect([a, b, other].every(poolable)).toBe(true);
    pools.update([a, b, other].map((mesh) => ({ mesh, drawn: true })));
    expect(made.length).toBe(2);
    const pool = made.find((p) => (p as InstancedMesh).material === material) as InstancedMesh;
    expect(pool.count).toBe(5);
    // The members are out of the drawing; their instances stand where they did.
    expect(a.layers.isEnabled(0)).toBe(false);
    const want = [0, 1, 2].map((i) => worldOf(a, i)).concat([0, 1].map((i) => worldOf(b, i)));
    for (let i = 0; i < 5; i++) expect(worldOf(pool, i).distanceTo(want[i]!)).toBeLessThan(1e-3);
    // Its bounds, from its members', hold them all.
    const sphere = pool.boundingSphere!.clone().applyMatrix4(pool.matrixWorld);
    for (let i = 0; i < 5; i++) expect(sphere.containsPoint(worldOf(pool, i))).toBe(true);
    const c = new Color();
    pool.getColorAt(4, c);
    expect(c.r).toBeCloseTo(0.5);

    // One hidden: made again without it; none drawn: dropped.
    pools.update([
      { mesh: a, drawn: false },
      { mesh: b, drawn: true },
      { mesh: other, drawn: false },
    ]);
    expect(made.length).toBe(1);
    expect((made[0] as InstancedMesh).count).toBe(2);
    pools.dispose();
    expect(made.length).toBe(0);
  });

  it('keeps out what sorts or places itself', () => {
    const glass = tileMesh(new MeshLambertMaterial({ transparent: true }), 0, 2);
    const placed = tileMesh(new MeshLambertMaterial(), 0, 2);
    placed.frustumCulled = false;
    expect(poolable(glass)).toBe(false);
    expect(poolable(placed)).toBe(false);
  });
});
