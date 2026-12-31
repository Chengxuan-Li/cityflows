import { describe, expect, it } from 'vitest';
import { Group, InstancedMesh, Matrix4, Vector3 } from 'three';
import { createGeoReference, lonLatToLocal } from '../../src/geo/projection';
import { firstVisual, mixWeights, treeKits } from '../../src/render/lighting';
import { treeKit } from '../../src/render3d/vegetation';
import {
  farShape,
  reachOf,
  shapeOf,
  treePlace,
  Trees,
  type Planting,
} from '../../src/earth/scene/trees';

const row = (count: number, stepM: number): Planting => ({
  ...shapeOf('round', false, true),
  matrices: new Float32Array(
    Array.from({ length: count }, (_, i) =>
      new Matrix4()
        .makeScale(2, 10, 2)
        .setPosition(i * stepM, 0, 0)
        .toArray(),
    ).flat(),
  ),
  colours: new Float32Array(3 * count).fill(0.5),
});

describe('the trees of the plain town', () => {
  it('stand on a trunk in every kit, far off too', () => {
    for (const { kit } of treeKits)
      for (const winter of [false, true]) {
        const shape = farShape(shapeOf(kit, winter, true));
        const at = shape.getAttribute('position');
        const lowest = Math.min(...Array.from({ length: at.count }, (_, i) => at.getY(i)));
        expect(Math.abs(lowest), kit).toBeLessThan(0.02);
        const p = new Vector3();
        const foot = Array.from({ length: at.count }, (_, i) =>
          p.fromBufferAttribute(at, i).clone(),
        )
          .filter(({ y }) => y < 0.02)
          .map(({ x, z }) => Math.hypot(x, z));
        expect(Math.max(...foot), kit).toBeLessThan(0.15);
        if (shapeOf(kit, winter, true).form === 'leaf')
          expect((shape.index?.count ?? at.count) / 3).toBeLessThan(80);
      }
  });

  it('are the app’s near what the camera looks at, each drawn once', () => {
    const into = new Group();
    const trees = new Trees(into);
    const plants = [row(200, 10)];
    const stand = trees.stand(plants);
    trees.keep(stand, plants, { x: 100, y: 0, k: 1 }, (x) => x !== 50);
    expect(stand.meshes[0]!.count).toBe(199);
    trees.focus(100, 0, 300);
    const { branched, crowns } = reachOf(300);
    const near = into.children as InstancedMesh[];
    const expected = (reach: number) => Math.ceil(reach / 10) - (reach > 50 ? 1 : 0);
    expect(trees.detailed).toBe(expected(crowns));
    expect(near.map(({ count }) => count).sort((a, b) => a - b)).toEqual(
      [expected(branched), expected(crowns) - expected(branched)].sort((a, b) => a - b),
    );
    const at = new Matrix4();
    near.find(({ count }) => count === expected(branched))!.getMatrixAt(0, at);
    expect(new Vector3().setFromMatrixPosition(at).x).toBe(100);
    trees.focus(100, 0, 5000);
    expect(trees.detailed).toBe(0);
    trees.destroy();
    expect(into.children).toHaveLength(0);
  });

  it('keep their kit in another frame', () => {
    const frames = [
      { lon: 7.85, lat: 47.99 },
      { lon: 7.8437, lat: 47.9973 },
    ].map(createGeoReference);
    const weights = mixWeights({ ...firstVisual, speciesMix: 'auto' }, frames[0]!.origin);
    const tree = (i: number) => ({ lon: 7.846 + i * 1.1e-5, lat: 47.993 + i * 0.7e-5 });
    const kits = frames.map((geo) =>
      Array.from({ length: 300 }, (_, i) => {
        const pos = lonLatToLocal(geo, tree(i));
        const one = { pos, heightM: 9, crownM: 5, leafType: 'broadleaved', source: 'osm' } as const;
        return treeKit(one, weights, treePlace(geo)(pos));
      }),
    );
    expect(new Set(kits[0]).size).toBeGreaterThan(1);
    expect(kits[0]).toEqual(kits[1]);
  });
});
