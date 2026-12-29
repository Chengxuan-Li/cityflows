// Prototype (not for main): the form of cache.ts, mesh by mesh, with one change or several: what a
// change brings on its own (bench/globe-pack-size.mjs). Only an experiment: nothing the page runs reads
// this file, and the form proposed is in linked.ts.
import {
  NONE,
  Reader,
  beside,
  bitsOf,
  chained,
  differences,
  drawnNormals,
  fromTable,
  indicesFor,
  numbered,
  planes,
  stepOf,
  toMetres,
  toOct,
  toSteps,
  uvMetres,
  uvOf,
  type Bytes,
  type DrawnMesh,
  type Fineness,
  type PlainMesh,
  type Stored,
} from './linked';
import { repeats } from './repeats';

export interface ColumnOptions {
  fine: Fineness;
  /** Every vertex once, with an index. */
  shared?: boolean;
  /** Triangles that hang together follow each other, and vertices come in the order they are first
   * used; an index says how far it is behind the newest. With `shared`. */
  ordered?: boolean;
  /** Positions by the square they are in, of so many a side, and 16 bits from its corner. */
  squares?: number;
  /** Bits of each of a normal's two numbers; without it, three numbers of 1/4096. */
  octBits?: number;
  /** What is neither place nor normal nor `uv` as numbers of rows in a table. */
  rows?: boolean;
  /** `uv` left out where it is the place on the ground, scaled. */
  flatUv?: boolean;
}
interface ColumnHead {
  options: ColumnOptions;
  vertices: number;
  indices: number;
  uvM?: number;
  lists: { name: string; stride: number; distinct: number }[];
  table?: { names: string[]; strides: number[]; rows: number };
}

const plainSteps = 4096;
export function columns(mesh: PlainMesh, options: ColumnOptions): Stored<ColumnHead> {
  const { fine, shared, ordered, squares, octBits, rows: tabled, flatUv } = options;
  const { position, normal, ...others } = mesh.attributes;
  const all = position!.array.length / 3;
  const lists: { name: string; rows: Int32Array; stride: number }[] = [];
  const steps = toSteps(position!.array, fine);
  if (!steps) throw new Error('a position that steps cannot tell');
  if (squares) {
    const size = 2 ** fine.tileBits / squares,
      half = 2 ** (fine.tileBits - 1);
    if (size > 2 ** 16) throw new Error('squares too large for 16 bits');
    const rows = new Int32Array(all * 4);
    for (let i = 0; i < all; i++) {
      const [x, y, z] = [steps[i * 3]! + half, steps[i * 3 + 1]!, steps[i * 3 + 2]! + half];
      const [column, row] = [x, z].map((v) => Math.min(squares - 1, Math.max(0, (v / size) | 0)));
      rows.set([row! * squares + column!, x - column! * size, y, z - row! * size], i * 4);
    }
    lists.push({ name: 'position', rows, stride: 4 });
  } else lists.push({ name: 'position', rows: steps, stride: 3 });
  if (normal) {
    const rows = new Int32Array(all * (octBits ? 2 : 3)),
      n = normal.array;
    if (octBits)
      for (let i = 0; i < all; i++)
        toOct(n[i * 3]!, n[i * 3 + 1]!, n[i * 3 + 2]!, octBits, rows, i * 2);
    else for (let i = 0; i < rows.length; i++) rows[i] = Math.round(n[i]! * plainSteps);
    lists.push({ name: 'normal', rows, stride: octBits ? 2 : 3 });
  }
  const uvM = flatUv ? uvMetres(mesh, 2 * stepOf(fine)) : undefined;
  if (uvM !== undefined) delete others.uv;
  const rest = Object.entries(others).map(([name, { array, itemSize }]) => ({
    name,
    rows: bitsOf(array),
    stride: itemSize,
  }));
  let table: { rows: Int32Array; stride: number } | undefined;
  if (tabled && rest.length) {
    const { rows, stride } = beside(rest, all);
    const { ids, distinct } = numbered(rows, stride);
    table = { rows: distinct, stride };
    lists.push({ name: 'row', rows: new Int32Array(ids), stride: 1 });
  } else lists.push(...rest);

  let index = mesh.index as Uint32Array | undefined,
    kept: Uint32Array | undefined;
  if (shared) {
    const { rows, stride } = beside(lists, all);
    const { ids, count } = numbered(rows, stride);
    const firsts = new Uint32Array(count);
    for (let i = all - 1; i >= 0; i--) firsts[ids[i]!] = i;
    let corners = index ? Uint32Array.from(index, (v) => ids[v]!) : ids;
    if (ordered) corners = chained(corners, count);
    // Numbered again as they are used.
    const place = new Uint32Array(count).fill(NONE);
    kept = new Uint32Array(count);
    let seen = 0;
    index = corners.map((v) => {
      if (place[v] === NONE) {
        kept![seen] = firsts[v]!;
        place[v] = seen++;
      }
      return place[v]!;
    });
    kept = kept.subarray(0, seen);
  }
  const vertices = kept?.length ?? all;
  const streams: Bytes[] = [];
  const told = lists.map(({ name, rows, stride }) => {
    let own = rows;
    if (kept) {
      own = new Int32Array(vertices * stride);
      for (let i = 0; i < vertices; i++)
        for (let c = 0; c < stride; c++) own[i * stride + c] = rows[kept[i]! * stride + c]!;
    }
    if (name === 'row') {
      streams.push(...differences(own, 1));
      return { name, stride, distinct: vertices };
    }
    const { codes, distinct } = repeats(own, stride);
    streams.push(planes(codes), ...differences(distinct, stride));
    return { name, stride, distinct: distinct.length / stride };
  });
  if (index) {
    if (ordered) {
      let next = 0;
      const behind = new Uint32Array(index.length);
      for (let i = 0; i < index.length; i++) {
        behind[i] = next - index[i]!;
        if (index[i] === next) next++;
      }
      streams.push(planes(behind));
    } else streams.push(...differences(new Int32Array(index), 1));
  }
  const { rows: tableRows, stride: tableStride } = table ?? {};
  if (tableRows) streams.push(...differences(tableRows, tableStride!));
  return {
    head: {
      options,
      vertices,
      indices: index?.length ?? 0,
      ...(uvM !== undefined && { uvM }),
      lists: told,
      ...(table && {
        table: {
          names: rest.map(({ name }) => name),
          strides: rest.map(({ stride }) => stride),
          rows: table.rows.length / table.stride,
        },
      }),
    },
    streams,
  };
}

export function fromColumns({ head, streams }: Stored<ColumnHead>): DrawnMesh {
  const { options, vertices, indices, uvM, lists, table } = head;
  const { fine, ordered, squares, octBits } = options;
  const read = new Reader(streams);
  const drawn: DrawnMesh = { position: new Float32Array(0), rest: {} };
  let ids: Int32Array | undefined;
  for (const { name, stride, distinct } of lists) {
    if (name === 'row') {
      ids = read.rows(vertices, 1);
      continue;
    }
    const codes = read.numbers(vertices),
      known = read.rows(distinct, stride);
    const rows = new Int32Array(vertices * stride);
    for (let i = 0, k = 0, seen = 0; i < vertices; i++) {
      let from = (codes[i] ? seen - codes[i]! : seen++) * stride;
      for (let c = 0; c < stride; c++) rows[k++] = known[from++]!;
    }
    if (name === 'position') {
      let steps = rows;
      if (squares) {
        const size = 2 ** fine.tileBits / squares,
          half = 2 ** (fine.tileBits - 1);
        steps = new Int32Array(vertices * 3);
        for (let i = 0; i < vertices; i++) {
          const square = rows[i * 4]!,
            column = square % squares;
          steps[i * 3] = rows[i * 4 + 1]! + column * size - half;
          steps[i * 3 + 1] = rows[i * 4 + 2]!;
          steps[i * 3 + 2] = rows[i * 4 + 3]! + ((square - column) / squares) * size - half;
        }
      }
      drawn.position = toMetres(steps, fine);
    } else if (name === 'normal' && octBits) {
      drawn.normal = drawnNormals(rows, vertices, octBits);
    } else if (name === 'normal') {
      const normal = (drawn.normal = new Float32Array(rows.length));
      for (let i = 0; i < rows.length; i++) normal[i] = rows[i]! / plainSteps;
    } else {
      const bits = new Float32Array(rows.buffer);
      if (name === 'uv') drawn.uv = bits;
      else drawn.rest[name] = bits;
    }
  }
  if (indices) {
    drawn.index = indicesFor(vertices, indices);
    if (ordered) {
      const behind = read.numbers(indices);
      for (let i = 0, next = 0; i < indices; i++) {
        drawn.index[i] = next - behind[i]!;
        if (!behind[i]) next++;
      }
    } else drawn.index.set(read.rows(indices, 1));
  }
  if (table) {
    const stride = table.strides.reduce((sum, n) => sum + n, 0);
    Object.assign(drawn.rest, fromTable(read.rows(table.rows, stride), table, ids!, vertices));
    if (drawn.rest.uv) {
      drawn.uv = drawn.rest.uv;
      delete drawn.rest.uv;
    }
  }
  if (uvM !== undefined) drawn.uv = uvOf(drawn.position, uvM);
  return drawn;
}
