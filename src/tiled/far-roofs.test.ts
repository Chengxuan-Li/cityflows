import { describe, expect, it } from 'vitest';
import {
  addFarRoofFaces,
  addRoofFaces,
  farRoofAttributes,
  roofColourOf,
  roofFaces,
  roofLookup,
} from './far-roofs';
import type { PlainMesh } from './geometry3d';

/** A near building mesh of quads (corners from `origin`): each its four corners at a height, its
 * facade (finish, packed colour) and vertex colour. */
function near(
  quads: {
    x0: number;
    z0: number;
    x1: number;
    z1: number;
    y: number;
    fin: number;
    rgb: number;
    c: number;
  }[],
): PlainMesh {
  const p: number[] = [],
    f: number[] = [],
    c: number[] = [],
    index: number[] = [];
  for (const q of quads) {
    const v = p.length / 3;
    for (const [x, z] of [
      [q.x0, q.z0],
      [q.x1, q.z0],
      [q.x1, q.z1],
      [q.x0, q.z1],
    ] as const) {
      p.push(x, q.y, z);
      f.push(0, q.fin, q.rgb, 0);
      c.push(q.c, q.c, q.c);
    }
    index.push(v, v + 2, v + 1, v, v + 3, v + 2);
  }
  // A wall too, which is no roof.
  const v = p.length / 3;
  p.push(0, 0, 0, 10, 0, 0, 10, 10, 0);
  f.push(0, 9, 0xffffff, 0, 0, 9, 0xffffff, 0, 0, 9, 0xffffff, 0);
  c.push(1, 1, 1, 1, 1, 1, 1, 1, 1);
  index.push(v, v + 1, v + 2);
  return {
    attributes: {
      position: { array: Float32Array.from(p), itemSize: 3, normalized: false },
      facade: { array: Float32Array.from(f), itemSize: 4, normalized: false },
      color: { array: Uint8Array.from(c), itemSize: 3, normalized: true },
    },
    index: Uint16Array.from(index),
  };
}

/** A far mesh with one vertex a building, at its middle. */
const far = (middles: [number, number][]): PlainMesh => ({
  attributes: {
    position: { array: new Float32Array(middles.length * 3), itemSize: 3, normalized: false },
    farCentre: {
      array: Float32Array.from(middles.flatMap(([x, z]) => [x, z, 0, 0])),
      itemSize: 4,
      normalized: false,
    },
  },
  index: new Uint16Array(0),
});

describe('far roofs', () => {
  it('give each far building the highest near roof over its middle, or none', () => {
    const faces = roofFaces();
    const origin = { x: 100, z: 200 };
    addRoofFaces(
      near([
        // A flat top, and a guessed gable over part of it (higher).
        { x0: 0, z0: 0, x1: 20, z1: 20, y: 10, fin: 7, rgb: 0x808080, c: 90 },
        { x0: 10, z0: 0, x1: 20, z1: 20, y: 14, fin: 1, rgb: 0xa95a3d, c: 200 },
      ]),
      origin,
      faces,
    );
    expect(faces.top).toHaveLength(4);
    const { roof, colour, buildings, roofed } = farRoofAttributes(
      far([
        [105, 210],
        [115, 210],
        [150, 250],
      ]),
      faces,
    );
    expect([buildings, roofed]).toEqual([3, 2]);
    expect(Array.from(roof.slice(0, 4))).toEqual([7, 0x80, 0x80, 0x80]);
    expect(Array.from(colour.slice(0, 4))).toEqual([90, 90, 90, 0]);
    expect(Array.from(roof.slice(4, 8))).toEqual([1, 0xa9, 0x5a, 0x3d]);
    expect(Array.from(colour.slice(4, 8))).toEqual([200, 200, 200, 0]);
    // None found: the last byte says so.
    expect(Array.from(colour.slice(8, 12))).toEqual([0, 0, 0, 255]);
  });

  it('TASK-728: read a near tile palette colours; give the coarse boxes the far roofs found', () => {
    const mesh = near([{ x0: 0, z0: 0, x1: 20, z1: 20, y: 10, fin: 0, rgb: 0, c: 0 }]);
    delete mesh.attributes.color;
    mesh.attributes.colourIndex = {
      array: new Uint16Array(7).fill(1),
      itemSize: 1,
      normalized: false,
    };
    const faces = roofFaces();
    addRoofFaces(mesh, { x: 0, z: 0 }, faces, Uint8Array.from([0, 0, 0, 0, 51, 102, 153, 255]));
    expect(faces.info.slice(4, 7)).toEqual([51, 102, 153]);
    // No finish: the vertex colour, linear bytes.
    expect(roofColourOf(faces, 0)).toEqual([0.2, 0.4, 0.6]);
    // A far building (a flat top at 5 m) with its roof found, finish 1 in sRGB #ffffff, and one
    // without: only the first's faces count.
    const top = (x: number) => [x, 5, 0, x + 10, 5, 0, x + 10, 5, 10, x, 5, 10];
    const fb: PlainMesh = {
      attributes: {
        position: {
          array: Float32Array.from([...top(0), ...top(20)]),
          itemSize: 3,
          normalized: false,
        },
        farRoof: {
          array: Uint8Array.from([
            ...Array(4).fill([1, 255, 255, 255]).flat(),
            ...Array(16).fill(0),
          ]),
          itemSize: 4,
          normalized: false,
        },
        farRoofColour: {
          array: Uint8Array.from([...Array(16).fill(0), ...Array(4).fill([0, 0, 0, 255]).flat()]),
          itemSize: 4,
          normalized: true,
        },
      },
      index: Uint16Array.from([0, 2, 1, 0, 3, 2, 4, 6, 5, 4, 7, 6]),
    };
    const coarse = roofFaces();
    addFarRoofFaces(fb, { x: 100, z: 0 }, coarse);
    const at = roofLookup(coarse);
    expect(roofColourOf(coarse, at(105, 5))).toEqual([1, 1, 1]);
    expect(at(125, 5)).toBe(-1);
  });
});
