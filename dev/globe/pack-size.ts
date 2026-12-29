// Prototype (not for main): two stored forms of a triangle mesh, to find out how small a street pack
// can be (bench/globe-pack-size.mjs). Nothing the page runs reads this file.
//
// `columns` is the form of cache.ts, mesh by mesh, with one change or several: what a change brings on
// its own. `linked` is the form proposed for a hosted pack. It says of a triangle by which edge it
// hangs on one just told, and of its third corner where it lies from there; normals are worked out from
// the triangles, and stored only where they are something else. Both sides work with whole numbers and
// with + - * / of doubles, which every engine rounds alike, so what the encoder foresees the decoder
// finds, to the bit.
import { repeats } from './repeats';

type Bytes = Uint8Array<ArrayBuffer>;
export type Indices = Uint32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>;
/** A mesh as the generators leave it: `position`, and what else a vertex carries. */
export interface PlainMesh {
  attributes: Record<string, { array: Float32Array<ArrayBuffer>; itemSize: number }>;
  index?: Indices;
}
/** A mesh as it could be drawn. `normal` has 16 bits a number and four to a vertex (`shortNormals` of
 * pack.ts does the same), or is as it was. */
export interface DrawnMesh {
  position: Float32Array<ArrayBuffer>;
  normal?: Float32Array<ArrayBuffer> | Int16Array<ArrayBuffer>;
  uv?: Float32Array<ArrayBuffer>;
  rest: Record<string, Float32Array<ArrayBuffer>>;
  index?: Indices;
}

/** Where a tile's positions may lie. Across the ground a step is the tile's side by 2^`tileBits`, from
 * the tile's middle: its edges are on the grid, and the tile beyond has the same places there. Heights
 * are steps from the ellipsoid's zero, the same for every tile. */
export interface Fineness {
  sideM: number;
  tileBits: number;
  heightStep: number;
}
const stepOf = ({ sideM, tileBits }: Fineness) => sideM / 2 ** tileBits;

/** Positions as whole steps. */
export function toSteps(position: Float32Array, fine: Fineness) {
  const across = stepOf(fine),
    up = fine.heightStep;
  const steps = new Int32Array(position.length);
  for (let i = 0; i < steps.length; i++) {
    const at = Math.round(position[i]! / (i % 3 === 1 ? up : across));
    if (!(Math.abs(at) < 2 ** 30)) throw new Error('a position that steps cannot tell');
    steps[i] = at;
  }
  return steps;
}
function toMetres(steps: Int32Array, fine: Fineness) {
  const across = stepOf(fine),
    up = fine.heightStep;
  const position = new Float32Array(steps.length);
  for (let i = 0; i < steps.length; i += 3) {
    position[i] = steps[i]! * across;
    position[i + 1] = steps[i + 1]! * up;
    position[i + 2] = steps[i + 2]! * across;
  }
  return position;
}

// --- Streams ---

const zigzag = (value: number) => (value << 1) ^ (value >> 31);
const unzigzag = (value: number) => (value >>> 1) ^ -(value & 1);

/** Whole numbers with the bytes of one weight together, as few as the largest needs: the first byte
 * says how many. */
export function planes(values: Uint32Array, count = values.length): Bytes {
  let all = 0;
  for (let i = 0; i < count; i++) all |= values[i]!;
  const width = all >>> 24 ? 4 : all >>> 16 ? 3 : all >>> 8 ? 2 : all ? 1 : 0;
  const out = new Uint8Array(1 + count * width);
  out[0] = width;
  for (let w = 0, k = 1; w < width; w++)
    for (let i = 0; i < count; i++) out[k++] = values[i]! >>> (8 * w);
  return out;
}
export function fromPlanes(bytes: Uint8Array, count: number) {
  const width = bytes[0]!;
  if (bytes.length !== 1 + count * width) throw new Error('a stream of another length');
  const values = new Uint32Array(count);
  for (let w = 0, at = 1; w < width; w++, at += count)
    for (let i = 0; i < count; i++) values[i]! |= bytes[at + i]! << (8 * w);
  return values;
}
/** Rows of numbers by columns, each number less the one before it. */
function differences(rows: Int32Array, stride: number) {
  const count = rows.length / stride,
    column = new Uint32Array(count);
  const out: Bytes[] = [];
  for (let c = 0; c < stride; c++) {
    for (let row = 0, before = 0; row < count; row++) {
      const value = rows[row * stride + c]!;
      column[row] = zigzag((value - before) | 0);
      before = value;
    }
    out.push(planes(column));
  }
  return out;
}
/** Reads streams one after another. */
class Reader {
  private next = 0;
  constructor(private readonly streams: readonly Uint8Array[]) {}
  bytes() {
    const stream = this.streams[this.next++];
    if (!stream) throw new Error('a stream is missing');
    return stream;
  }
  numbers(count: number) {
    return fromPlanes(this.bytes(), count);
  }
  rows(count: number, stride: number) {
    const rows = new Int32Array(count * stride);
    for (let c = 0; c < stride; c++) {
      const column = this.numbers(count);
      for (let row = 0, value = 0, i = c; row < count; row++, i += stride)
        rows[i] = value = (value + unzigzag(column[row]!)) | 0;
    }
    return rows;
  }
}

// --- Normals in two whole numbers ---

/** A direction as a place on an octahedron laid flat, its tip up: `bits` a number, signed. Straight up
 * is 0, 0. Written to `out`. */
export function toOct(x: number, y: number, z: number, bits: number, out: Int32Array, at: number) {
  const most = 2 ** (bits - 1) - 1;
  const sum = Math.abs(x) + Math.abs(y) + Math.abs(z);
  let u = 0,
    v = 0;
  if (sum > 0) {
    u = x / sum;
    v = z / sum;
    if (y < 0) {
      const fold = (1 - Math.abs(v)) * (u < 0 ? -1 : 1);
      v = (1 - Math.abs(u)) * (v < 0 ? -1 : 1);
      u = fold;
    }
  }
  out[at] = Math.round(u * most);
  out[at + 1] = Math.round(v * most);
}
/** The direction of such a place, of any length. */
export function fromOct(
  u: number,
  v: number,
  bits: number,
  out: { [i: number]: number },
  at: number,
) {
  const most = 2 ** (bits - 1) - 1;
  let x = u / most,
    z = v / most;
  const y = 1 - Math.abs(x) - Math.abs(z);
  if (y < 0) {
    const fold = (1 - Math.abs(z)) * (x < 0 ? -1 : 1);
    z = (1 - Math.abs(x)) * (z < 0 ? -1 : 1);
    x = fold;
  }
  out[at] = x;
  out[at + 1] = y;
  out[at + 2] = z;
}
/** Directions told by `fromOct`, for a normalised 16-bit attribute. */
function drawnNormals(oct: Int32Array, count: number, bits: number) {
  const out = new Int16Array(count * 4),
    n = new Float64Array(3);
  for (let i = 0; i < count; i++) {
    fromOct(oct[i * 2]!, oct[i * 2 + 1]!, bits, n, 0);
    const by = 32767 / Math.sqrt(n[0]! * n[0]! + n[1]! * n[1]! + n[2]! * n[2]!);
    out[i * 4] = Math.round(n[0]! * by);
    out[i * 4 + 1] = Math.round(n[1]! * by);
    out[i * 4 + 2] = Math.round(n[2]! * by);
  }
  return out;
}

// --- Numbers of rows ---

const bitsOf = (array: Float32Array<ArrayBuffer>) =>
  new Int32Array(array.buffer, array.byteOffset, array.length);
/** Each row's number, the first row being 0 and a new one the next. */
function numbered(rows: Int32Array, stride: number) {
  const { codes, distinct } = repeats(rows, stride);
  const ids = new Uint32Array(codes.length);
  let seen = 0;
  for (let i = 0; i < codes.length; i++) ids[i] = codes[i] ? seen - codes[i]! : seen++;
  return { ids, distinct, count: distinct.length / stride };
}
/** Lists of rows, side by side. */
function beside(lists: { rows: Int32Array; stride: number }[], count: number) {
  const stride = lists.reduce((sum, list) => sum + list.stride, 0);
  const rows = new Int32Array(count * stride);
  let c = 0;
  for (const list of lists)
    for (let k = 0; k < list.stride; k++, c++)
      for (let row = 0; row < count; row++)
        rows[row * stride + c] = list.rows[row * list.stride + k]!;
  return { rows, stride };
}
/** Bits of numbers with 16 bits or 32, as few as `count` rows need. */
const indicesFor = (count: number, length: number): Indices =>
  // The highest number of 16 bits is no vertex: WebGL takes it for the end of a strip.
  count > 0xffff ? new Uint32Array(length) : new Uint16Array(length);

/** The metres to a unit of a mesh's `uv`, where that is no more than the place on the ground. */
function uvMetres({ attributes: { position, uv } }: PlainMesh, within: number) {
  if (!uv || uv.itemSize !== 2) return undefined;
  let along = 0,
    square = 0;
  for (let i = 0; i < uv.array.length; i++) {
    const at = position!.array[(i >> 1) * 3 + (i & 1) * 2]!;
    along += at * uv.array[i]!;
    square += at * at;
  }
  // As few digits as tell it: the generators' own number, 2.56 say.
  const metres = Number((square / along).toPrecision(5));
  if (!Number.isFinite(metres)) return undefined;
  for (let i = 0; i < uv.array.length; i++) {
    const at = position!.array[(i >> 1) * 3 + (i & 1) * 2]!;
    if (!(Math.abs(at - uv.array[i]! * metres) <= within)) return undefined;
  }
  return metres;
}
function uvOf(position: Float32Array, metres: number) {
  const uv = new Float32Array((position.length / 3) * 2);
  for (let i = 0; i < uv.length; i++) uv[i] = position[(i >> 1) * 3 + (i & 1) * 2]! / metres;
  return uv;
}

// --- Order ---

const NONE = 0xffffffff;
/** The triangles (three numbers each) so that one follows another it shares an edge with, where there
 * is one, by the edges told last. Among equals the first in the list goes first. Gives `of`, a number a
 * corner, in that order. */
export function chained(corners: Uint32Array, points: number, of = corners) {
  // The corners an edge starts from, listed by the point there.
  const first = new Uint32Array(points).fill(NONE),
    next = new Uint32Array(corners.length);
  for (let i = corners.length - 1; i >= 0; i--) {
    next[i] = first[corners[i]!]!;
    first[corners[i]!] = i;
  }
  const after = (i: number) => (i % 3 === 2 ? i - 2 : i + 1);
  const used = new Uint8Array(corners.length / 3),
    order = new Uint32Array(used.length);
  /** Finds a triangle left with an edge from `a` to `b`. */
  const beyond = (a: number, b: number) => {
    let before = NONE;
    for (let i = first[a]!; i !== NONE; i = next[i]!) {
      if (used[(i / 3) | 0]) {
        // Out of the list for good.
        if (before === NONE) first[a] = next[i]!;
        else next[before] = next[i]!;
        continue;
      }
      if (corners[after(i)] === b) return i;
      before = i;
    }
    return NONE;
  };
  const edges = new Uint32Array(2 * RECENT);
  let told = 0,
    count = 0,
    from = 0;
  while (count < order.length) {
    let found = NONE;
    for (let back = 0; back < Math.min(told, RECENT - 1) && found === NONE; back++) {
      const slot = ((told - 1 - back) % RECENT) * 2;
      found = beyond(edges[slot]!, edges[slot + 1]!);
    }
    if (found === NONE) {
      while (used[from]) from++;
      found = from * 3;
    }
    const triangle = (found / 3) | 0;
    used[triangle] = 1;
    order[count++] = triangle;
    const second = after(found),
      third = after(second);
    // The edge it was found by is done; the other two wait, turned round as a neighbour has them.
    for (const [a, b] of [
      [third, second],
      [found, third],
    ] as const) {
      const slot = (told++ % RECENT) * 2;
      edges[slot] = corners[a]!;
      edges[slot + 1] = corners[b]!;
    }
  }
  const out = new Uint32Array(corners.length);
  for (let i = 0; i < count; i++)
    for (let k = 0; k < 3; k++) out[i * 3 + k] = of[order[i]! * 3 + k]!;
  return out;
}
/** Edges and points that a triangle may name by how long ago they came. */
const RECENT = 16;

// --- The form of cache.ts, and changes to it ---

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
export interface Stored<Head> {
  head: Head;
  streams: Bytes[];
}
interface ColumnHead {
  options: ColumnOptions;
  vertices: number;
  indices: number;
  uvM?: number;
  lists: { name: string; stride: number; distinct: number }[];
  table?: { names: string[]; strides: number[] };
}

const plainSteps = 4096;
export function columns(mesh: PlainMesh, options: ColumnOptions): Stored<ColumnHead> {
  const { fine, shared, ordered, squares, octBits, rows: tabled, flatUv } = options;
  const { position, normal, ...others } = mesh.attributes;
  const all = position!.array.length / 3;
  const lists: { name: string; rows: Int32Array; stride: number }[] = [];
  const steps = toSteps(position!.array, fine);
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
    const { ids, count } = numbered(beside(lists, all).rows, beside(lists, all).stride);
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
        table: { names: rest.map(({ name }) => name), strides: rest.map(({ stride }) => stride) },
      }),
    },
    streams,
  };
}

/** Rows by their numbers in a table, a list for each name. */
function fromTable(
  table: Int32Array,
  { names, strides }: { names: string[]; strides: number[] },
  ids: ArrayLike<number>,
  count: number,
) {
  const stride = strides.reduce((sum, n) => sum + n, 0);
  let from = 0;
  return Object.fromEntries(
    names.map((name, k) => {
      const size = strides[k]!,
        out = new Float32Array(count * size),
        bits = bitsOf(out);
      for (let i = 0; i < count; i++)
        for (let c = 0; c < size; c++) bits[i * size + c] = table[ids[i]! * stride + from + c]!;
      from += size;
      return [name, out];
    }),
  );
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
    let count = 0;
    for (const id of ids!) count = Math.max(count, id + 1);
    Object.assign(drawn.rest, fromTable(read.rows(count, stride), table, ids!, vertices));
    if (drawn.rest.uv) {
      drawn.uv = drawn.rest.uv;
      delete drawn.rest.uv;
    }
  }
  if (uvM !== undefined) drawn.uv = uvOf(drawn.position, uvM);
  return drawn;
}

// --- The form proposed ---

export interface LinkOptions {
  fine: Fineness;
  /** Bits of each of a normal's two numbers. */
  octBits: number;
  /** How far a normal may turn, in degrees, to be one that the triangles foretell. 0: every normal is
   * stored. */
  bendDeg: number;
  /** Leaves the triangles in the order they came. */
  asTheyCame?: boolean;
}
interface LinkHead {
  fine: Fineness;
  triangles: number;
  points: number;
  /** Points told with their place across the ground; the others are above or below one. */
  across: number;
  vertices: number;
  /** Triangles that hang on none told before. */
  loose: number;
  /** Points named by how far back they came. */
  far: number;
  octBits?: number;
  /** Normals stored as numbers. */
  stated?: number;
  uvM?: number;
  /** What else a vertex carries: a table's columns and rows, and how many numbers of rows are told. */
  table?: { names: string[]; strides: number[]; rows: number; told: number };
}

/** The height at which a new point is looked for: on the plane of the triangle beyond the edge it hangs
 * on. Where that is steep or thin its plane says little of what is beside it, and the point is looked
 * for where it closes a parallelogram, as it is across the ground. */
function heightAt(steps: Int32Array, a: number, b: number, c: number, x: number, z: number) {
  const ax = steps[a]!,
    ay = steps[a + 1]!,
    az = steps[a + 2]!;
  const ux = steps[b]! - ax,
    uy = steps[b + 1]! - ay,
    uz = steps[b + 2]! - az,
    vx = steps[c]! - ax,
    vy = steps[c + 1]! - ay,
    vz = steps[c + 2]! - az;
  const other = ay + uy - vy;
  const area = ux * vz - uz * vx;
  if (area === 0) return other;
  const px = x - ax,
    pz = z - az;
  const at = Math.round(ay + ((px * vz - pz * vx) * uy + (ux * pz - uz * px) * vy) / area);
  return Math.abs(at - other) <= PLANE_REACH ? at : other;
}
/** Steps a plane may lead a height away from the parallelogram's. */
const PLANE_REACH = 4096;

/** Twice each triangle's area along its normal; and the sum of those round each point as a normal in
 * two numbers. */
function turned(
  corners: Uint32Array,
  steps: Int32Array,
  points: number,
  fine: Fineness,
  octBits: number,
) {
  const across = stepOf(fine),
    up = fine.heightStep;
  const faces = new Float64Array(corners.length),
    smooth = new Float64Array(points * 3);
  for (let i = 0; i < corners.length; i += 3) {
    const a = corners[i]! * 3,
      b = corners[i + 1]! * 3,
      c = corners[i + 2]! * 3;
    const ax = steps[a]!,
      ay = steps[a + 1]!,
      az = steps[a + 2]!;
    const ux = (steps[b]! - ax) * across,
      uy = (steps[b + 1]! - ay) * up,
      uz = (steps[b + 2]! - az) * across,
      vx = (steps[c]! - ax) * across,
      vy = (steps[c + 1]! - ay) * up,
      vz = (steps[c + 2]! - az) * across;
    const x = uy * vz - uz * vy,
      y = uz * vx - ux * vz,
      z = ux * vy - uy * vx;
    faces[i] = x;
    faces[i + 1] = y;
    faces[i + 2] = z;
    smooth[a]! += x;
    smooth[a + 1]! += y;
    smooth[a + 2]! += z;
    smooth[b]! += x;
    smooth[b + 1]! += y;
    smooth[b + 2]! += z;
    smooth[c]! += x;
    smooth[c + 1]! += y;
    smooth[c + 2]! += z;
  }
  const mean = new Int32Array(points * 2);
  for (let p = 0; p < points; p++)
    toOct(smooth[p * 3]!, smooth[p * 3 + 1]!, smooth[p * 3 + 2]!, octBits, mean, p * 2);
  return { faces, mean };
}

/** The edges and points told last, which the next triangle may hang on. */
class Recent {
  /** Of each edge its two points, as the next triangle has them, and the corner beyond. */
  readonly edges = new Uint32Array(3 * RECENT);
  readonly points = new Uint32Array(RECENT);
  toldEdges = 0;
  toldPoints = 0;
  edge(a: number, b: number, beyond: number) {
    const slot = (this.toldEdges++ % RECENT) * 3;
    this.edges[slot] = a;
    this.edges[slot + 1] = b;
    this.edges[slot + 2] = beyond;
  }
  point(p: number) {
    this.points[this.toldPoints++ % RECENT] = p;
  }
  /** The newest edge that a triangle of these points has too, told by how many came after it, and the
   * corner of the triangle it starts from. */
  hangsOn(points: ArrayLike<number>) {
    for (let edge = 0; edge < Math.min(this.toldEdges, LOOSE); edge++) {
      const slot = ((this.toldEdges - 1 - edge) % RECENT) * 3;
      for (let turn = 0; turn < 3; turn++)
        if (points[turn] === this.edges[slot] && points[(turn + 1) % 3] === this.edges[slot + 1])
          return { edge, turn };
    }
    return { edge: LOOSE, turn: 0 };
  }
}
/** A triangle that hangs on no edge. */
const LOOSE = 15;
/** A point: new; new, and right above or below the edge's start or its end; one of the last twelve told
 * (from `HAND` on, the last first); or one from further back. */
const NEW = 0,
  OVER_START = 1,
  OVER_END = 2,
  HAND = 3,
  FAR = 15;

/** How a vertex comes by its normal and row, two bits a corner: it is the one drawn last at its point,
 * or its normal is the triangle's, or the mean of those round the point, or stored. */
const AGAIN = 0,
  FACE = 1,
  SMOOTH = 2,
  STATED = 3;

export function linked(mesh: PlainMesh, options: LinkOptions): Stored<LinkHead> {
  const { fine, octBits, bendDeg } = options;
  const { position, normal, ...others } = mesh.attributes;
  const uvM = uvMetres(mesh, 2 * stepOf(fine));
  if (uvM !== undefined) delete others.uv;
  const all = position!.array.length / 3;
  const { ids, distinct, count } = numbered(toSteps(position!.array, fine), 3);
  const rest = Object.entries(others).map(([name, { array, itemSize }]) => ({
    name,
    rows: bitsOf(array),
    stride: itemSize,
  }));
  const tabled = rest.length ? beside(rest, all) : undefined;
  const table = tabled && numbered(tabled.rows, tabled.stride);

  // The triangles by their points, each with the vertices it had: those with two corners in one place
  // cover nothing and go.
  const { index } = mesh;
  const from = index?.length ?? all;
  let corners = new Uint32Array(from),
    n = 0;
  for (let i = 0; i < from; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => (index ? index[i + k]! : i + k)) as [
      number,
      number,
      number,
    ];
    if (ids[a] === ids[b] || ids[b] === ids[c] || ids[c] === ids[a]) continue;
    corners[n++] = a;
    corners[n++] = b;
    corners[n++] = c;
  }
  corners = corners.slice(0, n);
  if (!options.asTheyCame) {
    // Put in order by their points; the vertices go along.
    const own = corners;
    corners = chained(
      own.map((v) => ids[v]!),
      count,
      own,
    );
  }

  // Where each triangle hangs, and the points numbered as they come.
  const triangles = n / 3;
  const place = new Uint32Array(count).fill(NONE),
    points = new Uint32Array(n),
    steps = new Int32Array(count * 3);
  const recent = new Recent();
  const hangs = new Uint8Array(triangles),
    pairs: number[] = [],
    far: number[] = [];
  /** How far each new point is from where it is looked for. */
  const off = [new Uint32Array(count), new Uint32Array(count), new Uint32Array(count)] as const;
  let next = 0,
    across = 0,
    lastFar = 0;
  /** Tells a point: for a new one the edge it hangs on, and the corner beyond; for one of a triangle that
   * hangs on none the point before it, three times. */
  const tell = (v: number, a: number, b: number, c: number) => {
    const id = ids[v]!;
    let p = place[id]!;
    if (p === NONE) {
      const at = id * 3,
        [x, y, z] = [distinct[at]!, distinct[at + 1]!, distinct[at + 2]!];
      const over = (q: number) => next > 0 && steps[q * 3] === x && steps[q * 3 + 2] === z;
      const kind = over(a) ? OVER_START : over(b) ? OVER_END : NEW;
      let height = kind === NEW ? 0 : steps[(kind === OVER_START ? a : b) * 3 + 1]!;
      if (kind === NEW) {
        // The first point's three are itself, at 0.
        const [i, j, k] = [a * 3, b * 3, c * 3];
        off[0][across] = zigzag((x - (steps[i]! + steps[j]! - steps[k]!)) | 0);
        off[2][across++] = zigzag((z - (steps[i + 2]! + steps[j + 2]! - steps[k + 2]!)) | 0);
        height = heightAt(steps, i, j, k, x, z);
      }
      place[id] = p = next++;
      off[1][p] = zigzag((y - height) | 0);
      steps[p * 3] = x;
      steps[p * 3 + 1] = y;
      steps[p * 3 + 2] = z;
      recent.point(p);
      return [p, kind] as const;
    }
    for (let back = 0; back < Math.min(recent.toldPoints, FAR - HAND); back++)
      if (recent.points[(recent.toldPoints - 1 - back) % RECENT] === p)
        return [p, HAND + back] as const;
    far.push(zigzag(p - lastFar));
    lastFar = p;
    recent.point(p);
    return [p, FAR] as const;
  };
  for (let t = 0; t < triangles; t++) {
    const own = corners.slice(t * 3, t * 3 + 3);
    const { edge, turn } = recent.hangsOn(own.map((v) => place[ids[v]!]!));
    const [a, b, c] = [own[turn]!, own[(turn + 1) % 3]!, own[(turn + 2) % 3]!];
    const last = Math.max(0, next - 1);
    let p: number, q: number, r: number, kind: number;
    if (edge === LOOSE) {
      let kindB: number, kindC: number;
      [p, kind] = tell(a, last, last, last);
      [q, kindB] = tell(b, p, p, p);
      [r, kindC] = tell(c, q, q, q);
      pairs.push(kindB | (kindC << 4));
      recent.edge(q, p, r);
    } else {
      const slot = ((recent.toldEdges - 1 - edge) % RECENT) * 3;
      const beyond = recent.edges[slot + 2]!;
      p = place[ids[a]!]!;
      q = place[ids[b]!]!;
      [r, kind] = tell(c, p, q, beyond);
    }
    recent.edge(r, q, p);
    recent.edge(p, r, q);
    hangs[t] = (edge << 4) | kind;
    points.set([p, q, r], t * 3);
    corners.set([a, b, c], t * 3);
  }

  const streams = [
    hangs,
    Uint8Array.from(pairs),
    planes(Uint32Array.from(far)),
    planes(off[0], across),
    planes(off[1], next),
    planes(off[2], across),
  ];
  const head: LinkHead = {
    fine,
    triangles,
    points: next,
    across,
    vertices: next,
    loose: pairs.length,
    far: far.length,
    ...(uvM !== undefined && { uvM }),
  };
  if (!normal && !table) return { head, streams };

  // Vertices: how each corner comes by its normal and its row.
  const within = Math.cos((bendDeg * Math.PI) / 180);
  const { faces, mean } = turned(points, steps, next, fine, octBits);
  const kinds = new Uint8Array(triangles);
  const made = new Vertices(next, n);
  const stated: number[][] = [[], []],
    rows: number[] = [];
  /** The table's rows as they come into use. */
  const rowPlace = new Uint32Array(table?.count ?? 0).fill(NONE),
    rowOrder: number[] = [];
  const oct = new Int32Array(6),
    vector = new Float64Array(3);
  let before = 0;
  const several = (table?.count ?? 0) > 1;
  for (let i = 0; i < n; i++) {
    const v = corners[i]!,
      p = points[i]!,
      face = i - (i % 3);
    const id = table ? table.ids[v]! : 0;
    // One not met before is the next.
    const row = table && rowPlace[id] !== NONE ? rowPlace[id]! : rowOrder.length;
    let kind = FACE;
    if (normal) {
      let [x, y, z] = normal.array.subarray(v * 3, v * 3 + 3) as unknown as [
        number,
        number,
        number,
      ];
      let length = Math.sqrt(x * x + y * y + z * z);
      if (!(length > 0)) {
        // None was made: the triangle's own.
        [x, y, z] = faces.subarray(face, face + 3) as unknown as [number, number, number];
        length = Math.sqrt(x * x + y * y + z * z);
      }
      const near = (at: number) => {
        fromOct(oct[at]!, oct[at + 1]!, octBits, vector, 0);
        const [a, b, c] = vector as unknown as [number, number, number];
        return a * x + b * y + c * z >= within * length * Math.sqrt(a * a + b * b + c * c);
      };
      toOct(faces[face]!, faces[face + 1]!, faces[face + 2]!, octBits, oct, 0);
      oct[2] = mean[p * 2]!;
      oct[3] = mean[p * 2 + 1]!;
      const again = made.at[p]!;
      if (again !== NONE) made.normalOf(again, oct, 4);
      const same = again !== NONE && made.rows[again] === row && near(4);
      // The mean of the triangles round a point is the same for all of its corners: fewest vertices. With
      // rows, one more vertex told is one more row.
      kind = !bendDeg
        ? STATED
        : several && same
          ? AGAIN
          : near(2)
            ? SMOOTH
            : same
              ? AGAIN
              : near(0)
                ? FACE
                : STATED;
      if (kind === STATED) {
        toOct(x, y, z, octBits, oct, 0);
        // From the corner before it, else from the vertex drawn last at its point.
        if (i > face) made.normalOf(before, oct, 2);
        else if (again !== NONE) oct.copyWithin(2, 4, 6);
        stated[0]!.push(zigzag(oct[0]! - oct[2]!));
        stated[1]!.push(zigzag(oct[1]! - oct[3]!));
      } else if (kind === SMOOTH) oct.copyWithin(0, 2, 4);
    } else if (made.at[p] !== NONE && made.rows[made.at[p]!] === row) kind = AGAIN;
    kinds[face / 3]! |= kind << (2 * (i % 3));
    if (kind === AGAIN) {
      before = made.at[p]!;
      continue;
    }
    before = made.vertex(p, oct[0]!, oct[1]!, row);
    if (table) {
      rows.push(rowOrder.length - row);
      if (row === rowOrder.length) {
        rowPlace[id] = row;
        rowOrder.push(id);
      }
    }
  }
  streams.push(kinds);
  if (normal) streams.push(...stated.map((list) => planes(Uint32Array.from(list))));
  if (table) {
    const { stride } = tabled!;
    const used = new Int32Array(rowOrder.length * stride);
    rowOrder.forEach((id, i) =>
      used.set(table.distinct.subarray(id * stride, (id + 1) * stride), i * stride),
    );
    streams.push(planes(Uint32Array.from(rows)), ...differences(used, stride));
  }
  return {
    head: {
      ...head,
      vertices: made.count,
      ...(normal && { octBits, stated: stated[0]!.length }),
      ...(table && {
        table: {
          names: rest.map(({ name }) => name),
          strides: rest.map(({ stride }) => stride),
          rows: rowOrder.length,
          told: rows.length,
        },
      }),
    },
    streams,
  };
}

/** The vertices made so far, found by their point. */
class Vertices {
  /** The vertex drawn last at a point. */
  readonly at: Uint32Array;
  /** The one made before a vertex at the same point. */
  private readonly before: Uint32Array;
  readonly points: Uint32Array;
  readonly octs: Int32Array;
  readonly rows: Uint32Array;
  private readonly newest: Uint32Array;
  count = 0;
  constructor(points: number, most: number) {
    this.at = new Uint32Array(points).fill(NONE);
    this.newest = new Uint32Array(points).fill(NONE);
    this.before = new Uint32Array(most);
    this.points = new Uint32Array(most);
    this.octs = new Int32Array(most * 2);
    this.rows = new Uint32Array(most);
  }
  normalOf(vertex: number, out: Int32Array, at: number) {
    out[at] = this.octs[vertex * 2]!;
    out[at + 1] = this.octs[vertex * 2 + 1]!;
  }
  /** The vertex of a point with this normal and row, made if there is none. */
  vertex(point: number, u: number, v: number, row: number) {
    const { octs, rows } = this;
    for (let i = this.newest[point]!; i < this.count; i = this.before[i]!)
      if (octs[i * 2] === u && octs[i * 2 + 1] === v && rows[i] === row)
        return (this.at[point] = i);
    const made = this.count++;
    if (made >= rows.length) throw new Error('more vertices than were told');
    this.before[made] = this.newest[point]!;
    this.newest[point] = made;
    this.points[made] = point;
    octs[made * 2] = u;
    octs[made * 2 + 1] = v;
    rows[made] = row;
    return (this.at[point] = made);
  }
}

export function fromLinked({ head, streams }: Stored<LinkHead>): DrawnMesh {
  const { fine, triangles, points: count, across, vertices, loose, far } = head;
  const { octBits, stated, uvM, table } = head;
  const read = new Reader(streams);
  const hangs = read.bytes(),
    pairs = read.bytes(),
    back = read.numbers(far);
  if (hangs.length !== triangles || pairs.length !== loose)
    throw new Error('triangles are missing');
  const [offX, offY, offZ] = [read.numbers(across), read.numbers(count), read.numbers(across)];
  const steps = new Int32Array(count * 3),
    points = new Uint32Array(triangles * 3);
  const recent = new Recent();
  let next = 0,
    nextAcross = 0,
    nextFar = 0,
    lastFar = 0,
    nextPair = 0;
  const tell = (kind: number, a: number, b: number, c: number) => {
    if (kind < HAND) {
      const p = next++,
        to = p * 3;
      let from: number;
      if (kind === NEW) {
        const [i, j, k] = [a * 3, b * 3, c * 3];
        const x = steps[i]! + steps[j]! - steps[k]! + unzigzag(offX[nextAcross]!),
          z = steps[i + 2]! + steps[j + 2]! - steps[k + 2]! + unzigzag(offZ[nextAcross++]!);
        from = heightAt(steps, i, j, k, x, z);
        steps[to] = x;
        steps[to + 2] = z;
      } else {
        const over = (kind === OVER_START ? a : b) * 3;
        steps[to] = steps[over]!;
        from = steps[over + 1]!;
        steps[to + 2] = steps[over + 2]!;
      }
      steps[to + 1] = from + unzigzag(offY[p]!);
      recent.point(p);
      return p;
    }
    if (kind !== FAR) return recent.points[(recent.toldPoints - 1 - (kind - HAND)) % RECENT]!;
    const p = (lastFar += unzigzag(back[nextFar++]!));
    recent.point(p);
    return p;
  };
  for (let t = 0, i = 0; t < triangles; t++) {
    const told = hangs[t]!,
      edge = told >> 4;
    let p: number, q: number, r: number;
    if (edge === LOOSE) {
      const pair = pairs[nextPair++]!,
        last = Math.max(0, next - 1);
      p = tell(told & 15, last, last, last);
      q = tell(pair & 15, p, p, p);
      r = tell(pair >> 4, q, q, q);
      recent.edge(q, p, r);
    } else {
      const slot = ((recent.toldEdges - 1 - edge) % RECENT) * 3;
      p = recent.edges[slot]!;
      q = recent.edges[slot + 1]!;
      r = tell(told & 15, p, q, recent.edges[slot + 2]!);
    }
    recent.edge(r, q, p);
    recent.edge(p, r, q);
    points[i++] = p;
    points[i++] = q;
    points[i++] = r;
  }
  if (next !== count || nextFar !== far || nextAcross !== across)
    throw new Error('points are missing');
  const drawn: DrawnMesh = { position: toMetres(steps, fine), rest: {} };
  drawn.index = indicesFor(vertices, points.length);
  if (octBits === undefined && !table) drawn.index.set(points);
  else {
    const kinds = read.bytes();
    if (kinds.length !== triangles) throw new Error('corners are missing');
    const lit = octBits !== undefined;
    const us = lit && read.numbers(stated!),
      vs = lit && read.numbers(stated!);
    const rows = table && read.numbers(table.told);
    const { faces, mean } = lit ? turned(points, steps, count, fine, octBits) : {};
    const made = new Vertices(count, vertices);
    const { at, octs } = made,
      { index } = drawn;
    const oct = new Int32Array(2);
    let nextStated = 0,
      nextRow = 0,
      newest = 0;
    for (let i = 0, t = 0; i < points.length; t++) {
      const own = kinds[t]!,
        face = i;
      for (let k = 0; k < 6; k += 2, i++) {
        const kind = (own >> k) & 3,
          p = points[i]!;
        if (kind === AGAIN) {
          index[i] = at[p]!;
          continue;
        }
        let u = 0,
          v = 0;
        if (kind === FACE && faces) {
          toOct(faces[face]!, faces[face + 1]!, faces[face + 2]!, octBits!, oct, 0);
          u = oct[0]!;
          v = oct[1]!;
        } else if (mean) {
          const from = kind === SMOOTH ? NONE : k ? index[i - 1]! : at[p]!;
          u = from === NONE ? mean[p * 2]! : octs[from * 2]!;
          v = from === NONE ? mean[p * 2 + 1]! : octs[from * 2 + 1]!;
          if (kind === STATED && us && vs) {
            u += unzigzag(us[nextStated]!);
            v += unzigzag(vs[nextStated++]!);
          }
        }
        let row = 0;
        if (rows) {
          row = newest - rows[nextRow++]!;
          if (row === newest) newest++;
        }
        index[i] = made.vertex(p, u, v, row);
      }
    }
    if (made.count !== vertices) throw new Error('vertices are missing');
    const position = new Float32Array(vertices * 3);
    for (let i = 0; i < vertices; i++) {
      const p = made.points[i]! * 3;
      position[i * 3] = drawn.position[p]!;
      position[i * 3 + 1] = drawn.position[p + 1]!;
      position[i * 3 + 2] = drawn.position[p + 2]!;
    }
    drawn.position = position;
    if (lit) drawn.normal = drawnNormals(octs, vertices, octBits);
    if (table) {
      const stride = table.strides.reduce((sum, size) => sum + size, 0);
      drawn.rest = fromTable(read.rows(table.rows, stride), table, made.rows, vertices);
      if (drawn.rest.uv) {
        drawn.uv = drawn.rest.uv;
        delete drawn.rest.uv;
      }
    }
  }
  if (uvM !== undefined) drawn.uv = uvOf(drawn.position, uvM);
  return drawn;
}
