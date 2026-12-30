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

/** The directions of a mesh in 8 bits and its colours in 16, for the many tiles round a piece. */
export function packed(arrays: Arrays): Arrays {
  return Object.fromEntries(
    Object.entries(arrays).map(([name, attribute]) => {
      const full = name === 'color' ? 65535 : /normal/i.test(name) ? 127 : 0;
      if (!full) return [name, attribute];
      const from = attribute.array;
      const count = from.length / 3;
      const to = full === 127 ? new Int8Array(count * 4) : new Uint16Array(count * 4);
      for (let i = 0; i < count; i++) {
        for (let k = 0; k < 3; k++) to[4 * i + k] = Math.round(from[3 * i + k]! * full);
        if (full !== 127) to[4 * i + 3] = full;
      }
      return [name, { array: to, itemSize: 4, normalized: true }];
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
