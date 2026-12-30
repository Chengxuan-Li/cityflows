import { Box3, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { isOwnData, readModel } from '../../src/earth/drop/read';
import { standingMatrix } from '../../src/earth/drop/standing';

const fileOf = (name: string, text: string, size = text.length) => ({
  ...{ name, size },
  arrayBuffer: () => Promise.resolve(new TextEncoder().encode(text).buffer as ArrayBuffer),
});

describe('a dropped model', () => {
  it('stands on its lowest point, turned clockwise and grown about its middle', () => {
    const box = new Box3(new Vector3(10, 5, 10), new Vector3(30, 9, 14));
    const matrix = standingMatrix(box, { east: 100, north: 50, up: 0, turn: 90, size: 2 });
    const at = (x: number, y: number, z: number) => {
      const p = new Vector3(x, y, z).applyMatrix4(matrix);
      return [p.x, p.y, p.z].map((n) => Math.round(n * 1000) / 1000 + 0);
    };
    expect(at(20, 5, 12)).toEqual([100, 0, -50]);
    // Its eastern end points south after a quarter turn to the right.
    expect(at(30, 5, 12)).toEqual([100, 0, -30]);
    expect(at(20, 9, 12)).toEqual([100, 8, -50]);
  });

  it('is refused with a reason when it is no glTF, too large, or needs other files', async () => {
    await expect(readModel(fileOf('house.obj', ''))).rejects.toThrow('.glb');
    await expect(readModel(fileOf('a.glb', '', 2 ** 30))).rejects.toThrow('too large');
    await expect(readModel(fileOf('a.gltf', 'hello'))).rejects.toThrow('not a glTF');
    const beside = {
      asset: { version: '2.0' },
      ...{ scenes: [{ nodes: [0] }], scene: 0, nodes: [{ mesh: 0 }] },
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
      bufferViews: [{ buffer: 0, byteLength: 36 }],
      buffers: [{ uri: 'https://example.org/a.bin', byteLength: 36 }],
    };
    await expect(readModel(fileOf('a.gltf', JSON.stringify(beside)))).rejects.toThrow('others');
  });

  it('may name only its own data', () => {
    expect(['data:,x', 'blob:http://x/1'].every(isOwnData)).toBe(true);
    expect(['https://x.test/a', '//x.test/a', 'a.bin', 'file:///a'].some(isOwnData)).toBe(false);
  });
});
