import { describe, expect, it } from 'vitest';
import {
  decodeTile3d,
  encodeTile3d,
  FAR3D_KIND,
  planes,
  rangesOf,
  refAt,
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
    // TASK-712: no table given, none written or read.
    expect(tile.ids).toBeUndefined();
    expect(tile.meta.ids).toBeUndefined();
  });

  it('TASK-712: keeps which ref drew which triangles, per mesh', () => {
    const origin = { x: 1000, z: 2000 };
    const two = (x: number): MeshSource => {
      const a = quad(x, 2000),
        b = quad(x + 20, 2000);
      const join = (name: string) => {
        const p = a.attributes[name]!.array as Float32Array,
          q = b.attributes[name]!.array as Float32Array;
        const out = new Float32Array(p.length + q.length);
        out.set(p);
        out.set(q, p.length);
        return { array: out, itemSize: a.attributes[name]!.itemSize, normalized: false };
      };
      return {
        attributes: { position: join('position'), normal: join('normal'), color: join('color') },
        index: null,
      };
    };
    const encoded = encodeTile3d(
      TILE3D_KIND,
      [3, 4],
      origin,
      { detailedBuildings: two(1000) },
      [],
      {
        // Out of order, a run that meets one of its ref (joined), an empty one, and a mesh not
        // written (dropped).
        detailedBuildings: [
          { ref: 'osm:way/2', first: 2, count: 1 },
          { ref: 'osm:way/1', first: 0, count: 1 },
          { ref: 'osm:way/1', first: 1, count: 1 },
          { ref: 'osm:way/9', first: 3, count: 0 },
        ],
        slabs: [{ ref: 'osm:way/7', first: 0, count: 2 }],
      },
    );
    expect(encoded.meta.ids).toEqual({
      refs: ['osm:way/1', 'osm:way/2'],
      ranges: { detailedBuildings: 2 },
    });
    const tile = decodeTile3d(encoded.bytes);
    expect([...tile.ids!.ranges.detailedBuildings!]).toEqual([0, 1, 0, 2, 2, 1]);
    expect([0, 1, 2, 3, 4].map((t) => refAt(tile.ids, 'detailedBuildings', t))).toEqual([
      'osm:way/1',
      'osm:way/1',
      'osm:way/2',
      null,
      null,
    ]);
    expect(refAt(tile.ids, 'buildings', 0)).toBeNull();
    expect(rangesOf(tile.ids, 'osm:way/1')).toEqual({ detailedBuildings: [[0, 2]] });
    // The meshes are those of the tile without the table.
    const plain = decodeTile3d(
      encodeTile3d(TILE3D_KIND, [3, 4], origin, { detailedBuildings: two(1000) }).bytes,
    );
    expect(tile.meshes).toEqual(plain.meshes);
    // Runs that overlap or pass the mesh are refused.
    expect(() =>
      encodeTile3d(TILE3D_KIND, [3, 4], origin, { slabs: quad(1000, 2000) }, [], {
        slabs: [
          { ref: 'a:b/1', first: 0, count: 2 },
          { ref: 'a:b/2', first: 1, count: 1 },
        ],
      }),
    ).toThrow(/overlap/);
    expect(() =>
      encodeTile3d(TILE3D_KIND, [3, 4], origin, { slabs: quad(1000, 2000) }, [], {
        slabs: [{ ref: 'a:b/1', first: 1, count: 2 }],
      }),
    ).toThrow(/passes/);
  });
});
