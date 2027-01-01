/** Meshes as plain arrays, as they go from a worker to the page. */
import { BufferAttribute, BufferGeometry } from 'three';

type Numbers = Float32Array | Int8Array | Uint16Array | Uint32Array;
/** A mesh by its attributes' names; `index` is its index. */
export type Arrays = Record<string, { array: Numbers; itemSize: number; normalized?: boolean }>;

export function arraysOf({ attributes, index }: BufferGeometry): Arrays {
  return Object.fromEntries(
    Object.entries({ ...attributes, ...(index && { index }) }).map(
      ([name, { array, itemSize, normalized }]) => [
        name,
        { array: array as Numbers, itemSize, ...(normalized && { normalized }) },
      ],
    ),
  );
}

/** The directions of a mesh in 8 bits and its colours in 16, for the many tiles round a piece. Colours stay
 * of three parts, as the piece's are: with four another program would be compiled for the same walls, the
 * dearest of all. */
export function packed(arrays: Arrays): Arrays {
  return Object.fromEntries(
    Object.entries(arrays).map(([name, attribute]) => {
      const from = attribute.array;
      if (name === 'color') {
        const array = new Uint16Array(from.length);
        for (let i = 0; i < array.length; i++) array[i] = Math.round(from[i]! * 65535);
        return [name, { array, itemSize: 3, normalized: true }];
      }
      if (!/normal/i.test(name)) return [name, attribute];
      const array = new Int8Array((from.length / 3) * 4);
      for (let i = 0; i < from.length / 3; i++)
        for (let k = 0; k < 3; k++) array[4 * i + k] = Math.round(from[3 * i + k]! * 127);
      return [name, { array, itemSize: 4, normalized: true }];
    }),
  );
}

export function geometryOf(arrays: Arrays) {
  const geometry = new BufferGeometry();
  for (const [name, { array, itemSize, normalized }] of Object.entries(arrays)) {
    const attribute = new BufferAttribute(array, itemSize, normalized);
    if (name === 'index') geometry.setIndex(attribute);
    else geometry.setAttribute(name, attribute);
  }
  return geometry;
}

export const buffersIn = (arrays: Arrays) =>
  Object.values(arrays).map(({ array }) => array.buffer as ArrayBuffer);
