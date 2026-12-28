// Prototype (not for main): a coarse tile drawn without some of its 16 cells, where finer tiles are
// drawn (select.ts `Drawn.mask`). The mesh keeps its corners and changes its list of triangles, so
// that every pass of the renderer, the shadows' included, sees the same ground.
import { GROUND_CELLS } from './ground';
import type { TileFrame } from './overture';

/** Corners along a side of the ground mesh, and squares to a cell. */
const N = GROUND_CELLS + 1;
const PER_CELL = GROUND_CELLS / 4;
/** Where the cells meet inside the tile, in corners from its edge. */
const LINES = [1, 2, 3].map((k) => k * PER_CELL);

export interface GroundParts {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array;
}

export interface Cut<T extends ArrayBufferView = ArrayBufferView> {
  /** As long as the longest list, so that the buffer on the GPU keeps its size. */
  indices: T;
  /** Writes the triangles of the cells that `mask` leaves in to `indices`; gives how many entries. */
  write(mask: number): number;
}

const has = (mask: number, row: number, column: number) => (mask >> (4 * row + column)) & 1;

/** A ground mesh (ground.ts `groundMesh`) that can leave cells out. Where a drawn cell meets one
 * that is left out it gets a skirt of `depthM`, as at the tile's edge: the finer tile there does not
 * have the same heights. */
export function cutGround(ground: GroundParts, depthM: number): GroundParts & { cut: Cut } {
  const first = ground.positions.length / 3;
  const count = first + 2 * LINES.length * N;
  const grown = (from: Float32Array, size: number) => {
    const to = new Float32Array(count * size);
    to.set(from);
    return to;
  };
  const positions = grown(ground.positions, 3),
    normals = grown(ground.normals, 3),
    uvs = grown(ground.uvs, 2);
  /** The lower corners of the skirts inside: the lines from west to east, then north to south. */
  const lower = (vertical: boolean, line: number, k: number) =>
    first + ((vertical ? LINES.length : 0) + line) * N + k;
  const corner = (vertical: boolean, at: number, k: number) => (vertical ? k * N + at : at * N + k);
  for (const vertical of [false, true])
    LINES.forEach((at, line) => {
      let low = Infinity;
      for (let k = 0; k < N; k++) {
        const from = corner(vertical, at, k),
          to = lower(vertical, line, k);
        positions.copyWithin(to * 3, from * 3, from * 3 + 3);
        normals.copyWithin(to * 3, from * 3, from * 3 + 3);
        uvs.copyWithin(to * 2, from * 2, from * 2 + 2);
        low = Math.min(low, positions[from * 3 + 1]!);
      }
      // One line under the lowest corner, as `coarseGround` lets down the skirts at the edges.
      for (let k = 0; k < N; k++) positions[lower(vertical, line, k) * 3 + 1] = low - depthM;
    });

  const whole = ground.indices;
  const indices = new Uint16Array(whole.length + 24 * PER_CELL * 6);
  const squares = GROUND_CELLS * GROUND_CELLS;
  const write = (mask: number) => {
    if (!mask) {
      indices.set(whole);
      return whole.length;
    }
    let n = 0;
    // The mesh's order: its squares by row, then the skirts of the north, south, west and east.
    for (let i = 0; i * 6 < whole.length; i++) {
      const along = Math.floor(((i - squares) % GROUND_CELLS) / PER_CELL),
        side = Math.floor((i - squares) / GROUND_CELLS);
      const [row, column] =
        i < squares
          ? [Math.floor(i / GROUND_CELLS / PER_CELL), Math.floor((i % GROUND_CELLS) / PER_CELL)]
          : ([
              [0, along],
              [3, along],
              [along, 0],
              [along, 3],
            ][side] as [number, number]);
      if (has(mask, row, column)) continue;
      for (let j = 0; j < 6; j++) indices[n++] = whole[i * 6 + j]!;
    }
    for (const vertical of [false, true])
      LINES.forEach((at, line) => {
        for (let along = 0; along < 4; along++) {
          const before = vertical ? has(mask, along, line) : has(mask, line, along),
            after = vertical ? has(mask, along, line + 1) : has(mask, line + 1, along);
          if (before === after) continue;
          // It faces the cell that is left out; the turn is that of `groundMesh`'s own skirts.
          const flip = vertical ? Boolean(after) : Boolean(before);
          for (let k = along * PER_CELL; k < (along + 1) * PER_CELL; k++) {
            const a = corner(vertical, at, k),
              b = corner(vertical, at, k + 1),
              c = lower(vertical, line, k),
              d = lower(vertical, line, k + 1);
            indices.set(flip ? [a, b, c, b, d, c] : [a, c, b, b, c, d], n);
            n += 6;
          }
        }
      });
    return n;
  };
  return { positions, normals, uvs, indices, cut: { indices, write } };
}

/** The same for the boxes on it (coarse.ts `boxMesh`): one belongs to the cell its centre is in. */
export function cutBoxes(
  positions: Float32Array,
  whole: Uint16Array | Uint32Array,
  frame: Pick<TileFrame, 'sideM'>,
  corners = 20,
  entries = 30,
): Cut {
  const boxes = positions.length / 3 / corners;
  const cells = new Uint8Array(boxes);
  const cell = (metres: number) =>
    Math.max(0, Math.min(3, Math.floor((metres / frame.sideM + 0.5) * 4)));
  for (let b = 0; b < boxes; b++) {
    let x = 0,
      z = 0;
    for (let i = 0; i < corners; i++) {
      x += positions[(b * corners + i) * 3]! / corners;
      z += positions[(b * corners + i) * 3 + 2]! / corners;
    }
    cells[b] = 4 * cell(z) + cell(x);
  }
  const indices = whole.slice();
  return {
    indices,
    write(mask) {
      let n = 0;
      for (let b = 0; b < boxes; b++) {
        if ((mask >> cells[b]!) & 1) continue;
        indices.set(whole.subarray(b * entries, (b + 1) * entries), n);
        n += entries;
      }
      return n;
    },
  };
}
