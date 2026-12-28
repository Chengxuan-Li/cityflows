// Prototype (not for main): how the vertices of a tile's own view are laid out, in as few bytes as draw
// the same. Runs in a worker, so that the page only hands the buffers on (tile-layer.ts); the shader
// that reads the buildings is in palette.ts, which has the colours too.
import { DataUtils } from 'three';
import type { Packed } from './job-build';
import { indexed, shortNormals } from './pack';
import { repeats } from './repeats';

// The layout of a tile's vertices, in place of the app's attributes. Those that say one thing of a
// whole wall or roof are in a table of the tile's surfaces, a number of it a vertex; those that say
// nothing are gone.
//   position   as the app has it: rounded to a centimetre it shows, the heights above all;
//   normal     four Int16: the normal, and how far the smooth normal is turned from it; of a plain
//              block, whose faces look sideways, up or down, two: `plainNormals`;
//   wall       with windows, where on the wall it is (`windowInfo.xy`) as two floats; of a plain
//              block its row and its height over the building's foot;
//   surface    with windows alone: its place in `surfaces`.

/** Rows side by side in the texture. */
export const ROWS_ACROSS = 512;
/** The most the smooth normal of a wall is turned from its own, radians, which the fourth number of a
 * normal is a share of: `smoothFacadeNormals` takes corners up to 32 degrees for a curve. */
export const BEND_MOST = 0.6;
/** The second number of a plain block's normal is that turn as a share of this; over it, the face
 * looks up, and under its negative, down. */
export const UPRIGHT = 0.9;
/** Steps to a metre of a plain block's heights. */
export const HEIGHT_STEPS = 64;

/** Row numbers for `count` vertices, in as few bytes as hold them. Never 32-bit integers: three.js
 * binds those as such, and the shader reads a float, which holds every row below 2 ** 24. */
export const rowArray = (count: number, rows: number) =>
  rows > 0x10000 ? new Float32Array(count) : new Uint16Array(count);

/** The normals of plain blocks, sideways, up or down, as the way they face (a share of half a turn,
 * from east by south) and the turn of the smooth normal (`UPRIGHT`). */
export function plainNormals(normals: ArrayLike<number>, turn?: (vertex: number) => number) {
  const count = normals.length / 3,
    array = new Int16Array(count * 2);
  for (let i = 0; i < count; i++) {
    const [x, y, z] = [normals[i * 3]!, normals[i * 3 + 1]!, normals[i * 3 + 2]!];
    const up = Math.abs(y) > 0.5;
    if (!up) array[i * 2] = Math.round((Math.atan2(z, x) / Math.PI) * 32767);
    array[i * 2 + 1] = Math.round((up ? Math.sign(y) : (turn?.(i) ?? 0) * UPRIGHT) * 32767);
  }
  return { array, itemSize: 2, normalized: true };
}

/** A plain block's vertices: the row of each, and its height over the building's foot, metres. */
export function plainWalls(rows: ArrayLike<number>, heights: (vertex: number) => number) {
  let most = 0;
  for (let i = 0; i < rows.length; i++) most = Math.max(most, rows[i]!);
  const array = rowArray(rows.length * 2, most + 1);
  for (let i = 0; i < rows.length; i++) {
    array[i * 2] = rows[i]!;
    array[i * 2 + 1] = Math.min(65535, Math.max(0, Math.round(heights(i) * HEIGHT_STEPS)));
  }
  return { array, itemSize: 2, normalized: false };
}

/** Lays a tile's buildings out in as few bytes as draw the same: after `takeColours`, with the
 * smooth normals. `plain` as there. `hidden`: vertices of triangles that are left out, not 0. */
export function lighten(
  { attributes, ids }: Packed,
  plain: boolean,
  hidden?: Uint8Array,
): Omit<Packed, 'painting'> {
  const of = (name: string) => attributes[name]!.array as Float32Array;
  const [normal, smooth, info, row] = ['normal', 'smoothNormal', 'windowInfo', 'row'].map(of) as [
    Float32Array,
    Float32Array,
    Float32Array,
    Float32Array,
  ];
  const turn = (i: number) => {
    const [x, z, u, w] = [normal[i * 3]!, normal[i * 3 + 2]!, smooth[i * 3]!, smooth[i * 3 + 2]!];
    return Math.atan2(x * w - z * u, x * u + z * w) / BEND_MOST;
  };
  const position = attributes.position!;
  if (plain) {
    const wall = plainWalls(row, (i) => info[i * 3 + 1]!);
    return indexed(
      { attributes: { position, normal: plainNormals(normal, turn), wall }, ids },
      hidden,
    );
  }

  const count = row.length;
  const seed = of('windowSeed'),
    facade = of('facade');
  // Its row, seed, kind (`facade.x`) and storey height, then the wall's height, and where its run of
  // windows starts and how long it is: every bit of them, since the windows are drawn by hashes.
  const all = new Float32Array(count * 8),
    wall = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    all[i * 8] = row[i]!;
    all[i * 8 + 1] = seed[i]!;
    all[i * 8 + 2] = facade[i * 4]!;
    all[i * 8 + 3] = info[i * 3 + 2]!;
    for (let k = 1; k < 4; k++) all[i * 8 + 3 + k] = facade[i * 4 + k]!;
    wall[i * 2] = info[i * 3]!;
    wall[i * 2 + 1] = info[i * 3 + 1]!;
  }
  const { codes, distinct } = repeats(new Int32Array(all.buffer), 8);
  // Whole lines of the texture (`surfaceTexture`).
  const line = ROWS_ACROSS * 4;
  const surfaces = new Float32Array(Math.ceil(distinct.length / line) * line);
  surfaces.set(
    new Float32Array(distinct.buffer as ArrayBuffer, distinct.byteOffset, distinct.length),
  );
  const surface = rowArray(count, distinct.length / 8);
  let seen = 0;
  for (let i = 0; i < count; i++) surface[i] = codes[i] ? seen - codes[i]! : seen++;
  const packed = indexed(
    {
      attributes: {
        position,
        normal: { array: shortNormals(normal, turn), itemSize: 4, normalized: true },
        wall: { array: wall, itemSize: 2, normalized: false },
        surface: { array: surface, itemSize: 1, normalized: false },
      },
      ids,
    },
    hidden,
  );
  return { ...packed, surfaces };
}

/** The ground of a tile as it is drawn: a normal is four Int16, a place in the picture two half floats.
 * The corners stay as they are, since they meet those of the tiles beside it. */
export interface Ground {
  positions: Float32Array;
  normals: Int16Array;
  uvs: Uint16Array;
  indices: Uint16Array;
}

/** A ground mesh (ground.ts `groundMesh`, coarse.ts `coarseGround`) as it is drawn. In the worker:
 * the page gets every tile's as it comes, between two frames. */
export function lightGround<T extends { normals: Float32Array; uvs: Float32Array }>(
  mesh: T,
): Omit<T, 'normals' | 'uvs'> & Pick<Ground, 'normals' | 'uvs'> {
  const count = mesh.normals.length / 3,
    normals = new Int16Array(count * 4);
  // As long as they can be, no more is tried (`shortNormals`): at most 0.0016 degrees off, and
  // nothing is laid out along them.
  for (let i = 0; i < count; i++)
    for (let k = 0; k < 3; k++) normals[i * 4 + k] = Math.round(mesh.normals[i * 3 + k]! * 32767);
  return {
    ...mesh,
    normals,
    // They are 64ths, which half a float holds to the bit; rounded, they shift the picture's colours.
    uvs: Uint16Array.from(mesh.uvs, DataUtils.toHalfFloat),
  };
}
