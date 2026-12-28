// Prototype (not for main): what the shader reads of a tile's buildings at each corner of their
// triangles (dev/globe/palette.ts `paintedWalls`), for the tests, in the terms of the app's own
// attributes (src/render3d/context.ts).
import type { Packed } from '../../dev/globe/job-build';
import { BEND_MOST, HEIGHT_STEPS, UPRIGHT } from '../../dev/globe/palette';

export interface Corner {
  position: number[];
  normal: number[];
  smoothNormal: number[];
  windowInfo: number[];
  windowSeed: number;
  facade: number[];
  row: number;
}

/** A triangle without a surface has no normal. */
const unit = (v: number[]) => v.map((n) => n / (Math.hypot(...v) || 1));

/** A vertex, unpacked. */
export function vertexOf({ attributes, surfaces }: Packed, i: number): Corner {
  const at = (name: string) => {
    const { array, itemSize, normalized } = attributes[name]!;
    const list = array as Float32Array | Int16Array | Int8Array;
    const most = !normalized ? 1 : list instanceof Int8Array ? 127 : 32767;
    return Array.from(list.subarray(i * itemSize, (i + 1) * itemSize), (v) => v / most);
  };
  // A plain block's faces: the way it faces, and the turn of the smooth normal, or up or down.
  const [angle, turned] = at('normal') as [number, number];
  const plain =
    Math.abs(turned) > UPRIGHT
      ? [0, Math.sign(turned), 0, 0]
      : [Math.cos(angle * Math.PI), 0, Math.sin(angle * Math.PI), turned / UPRIGHT];
  const [x, y, z, bend] = (surfaces ? at('normal') : plain) as [number, number, number, number];
  const [c, s] = [Math.cos(bend * BEND_MOST), Math.sin(bend * BEND_MOST)];
  const [along, up] = at('wall') as [number, number];
  const shape = {
    position: at('position'),
    normal: unit([x, y, z]),
    smoothNormal: unit([x * c - z * s, y, z * c + x * s]),
  };
  if (!surfaces)
    return {
      ...shape,
      windowInfo: [0, up / HEIGHT_STEPS, 0],
      windowSeed: 0,
      facade: [0, 0, 0, 0],
      row: along,
    };
  const from = at('surface')[0]! * 8;
  const [row, windowSeed, kind, pitch, ...rest] = surfaces.subarray(from, from + 7);
  return {
    ...shape,
    windowInfo: [along, up, pitch!],
    windowSeed: windowSeed!,
    facade: [kind!, ...rest],
    row: row!,
  };
}

/** The vertices of the triangles, in the order they are drawn. */
export const cornersOf = (packed: Packed) =>
  Array.from(packed.index as Uint32Array, (i) => vertexOf(packed, i));
