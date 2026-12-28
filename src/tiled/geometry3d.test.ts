import { describe, expect, it } from 'vitest';
import {
  decodeTile3d,
  encodeTile3d,
  FAR3D_KIND,
  planes,
  TILE3D_KIND,
  unplanes,
  welded,
  type MeshSource,
} from './geometry3d';

/** Two triangles sharing an edge, written as six vertices (as a builder writes them). */
function quad(x: number, z: number): MeshSource {
  const p = [0, 0, 0, 10, 0, 0, 0, 0, 10, 10, 0, 0, 10, 0, 10, 0, 0, 10];
  return {
    attributes: {
      position: {
        array: Float32Array.from(p, (v, i) => v + (i % 3 === 0 ? x : i % 3 === 2 ? z : 0)),
        itemSize: 3,
        normalized: false,
      },
      normal: {
        array: Float32Array.from({ length: 18 }, (_, i) => (i % 3 === 1 ? 1 : 0)),
        itemSize: 3,
        normalized: false,
      },
      color: { array: new Float32Array(18).fill(0.5), itemSize: 3, normalized: false },
    },
    index: null,
  };
}

describe('3D tiles', () => {
  it('welds equal vertices, keeps the triangles, quantises normals and colours', () => {
    const mesh = welded(quad(1000, 2000), { x: 1000, z: 2000 });
    expect([...mesh.index]).toEqual([0, 1, 2, 1, 3, 2]);
    expect([...mesh.attributes.position!.array]).toEqual([0, 0, 0, 10, 0, 0, 0, 0, 10, 10, 0, 10]);
    expect(mesh.attributes.normal!.array).toBeInstanceOf(Int8Array);
    expect([...mesh.attributes.normal!.array.slice(0, 3)]).toEqual([0, 127, 0]);
    expect([...mesh.attributes.color!.array.slice(0, 3)]).toEqual([128, 128, 128]);
    expect(mesh.attributes.color!.normalized).toBe(true);
  });

  it('stores an index a byte plane after another', () => {
    const index = Uint16Array.from([1, 258, 515]);
    expect([...planes(index)]).toEqual([1, 2, 3, 0, 1, 2]);
    expect([...unplanes(planes(index), 2)]).toEqual([1, 258, 515]);
    const wide = Uint32Array.from([70_000, 1]);
    expect([...unplanes(planes(wide), 4)]).toEqual([70_000, 1]);
  });

  it('reads a near and a far tile back: meshes, piers, box', () => {
    const origin = { x: 1000, z: 2000 };
    const near = encodeTile3d(TILE3D_KIND, [3, 4], origin, { slabs: quad(1000, 2000) }, [
      { x: 1005, y: 2005, height: 6, base: 0 },
    ]);
    const tile = decodeTile3d(near.bytes);
    expect(tile.kind).toBe(TILE3D_KIND);
    expect(tile.meta).toEqual(near.meta);
    expect(tile.meta.box).toEqual({ min: [1000, 0, 2000], max: [1010, 0, 2010] });
    expect([...tile.piers]).toEqual([1005, 2005, 6, 0]);
    expect(tile.meshes.slabs!.index.length).toBe(6);
    const far = decodeTile3d(encodeTile3d(FAR3D_KIND, [0, 0], origin, {}).bytes);
    expect(far.kind).toBe(FAR3D_KIND);
    expect(far.meshes).toEqual({});
    expect(far.meta.box).toBeUndefined();
  });
});
