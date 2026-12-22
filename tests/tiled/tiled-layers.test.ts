import { BufferAttribute, BufferGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';

describe('tiled region, phase D: layer tiles', () => {
  it('TASK-D0 a layer tile reads back its meshes, instances and extra', () => {
    const g = new BufferGeometry();
    g.setAttribute(
      'position',
      new BufferAttribute(new Float32Array([1000, 0, 2000, 1010, 0, 2000, 1000, 5, 2010]), 3),
    );
    g.setAttribute('normal', new BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
    const origin = { x: 1000, z: 2000 };
    const encoded = encodeLayerTile('test', '3_4', origin, {
      meshes: { flat: g },
      instances: {
        trees: {
          at: { array: new Float32Array([1, 2, 3, 4, 5, 6]), itemSize: 3 },
          kind: { array: new Uint8Array([7, 8]), itemSize: 1 },
        },
      },
      extra: { names: ['Marienkirche'] },
    });
    expect(encoded).not.toBeNull();
    const tile = decodeLayerTile(encoded!.bytes);
    expect(tile.layer).toBe('test');
    expect(tile.key).toBe('3_4');
    expect(tile.origin).toEqual(origin);
    expect([...tile.meshes.flat!.attributes.position!.array]).toEqual([
      0, 0, 0, 10, 0, 0, 0, 5, 10,
    ]);
    expect([...tile.meshes.flat!.index]).toEqual([0, 1, 2]);
    expect(tile.meshes.flat!.attributes.normal!.normalized).toBe(true);
    expect([...tile.instances.trees!.at!.array]).toEqual([1, 2, 3, 4, 5, 6]);
    expect([...tile.instances.trees!.kind!.array]).toEqual([7, 8]);
    expect(tile.extra).toEqual({ names: ['Marienkirche'] });
    expect(tile.box).toEqual({ min: [1000, 0, 2000], max: [1010, 5, 2010] });
  });

  it('TASK-D0 an empty layer tile is not written', () => {
    expect(
      encodeLayerTile('test', '0_0', { x: 0, z: 0 }, { meshes: {}, instances: {} }),
    ).toBeNull();
  });
});
