// Prototype (not for main): generated tiles kept in the browser (IndexedDB), on the user's device
// only. The key names everything the geometry depends on, so a changed rule or a new release is a
// new key and a revisit of an unchanged tile reads its buffers back.
//
// `contentKey` hashes what the tile depends on, `packTile` makes compact bytes of it, and
// `cachePut` and `cacheGet` take any value under any key. The jobs go through stored.ts, which reads it.
import { tileFrame, tileKey, type TileId } from './overture';
import type { BufferRef, PackedLayer } from './pack';
import { repeats } from './repeats';
import type { Level } from './select';
import { TooLarge } from './too-large';

/** Bump when the generator's output changes. */
export const GENERATOR = 'g10';
/** The tiles unused for longest go when the store holds more than this. */
export const LIMIT_BYTES = 1200e6;

const NAME = 'cityflows-globe-tiles';
interface Row {
  key: string;
  stored: number;
  bytes: number;
}
let opened: Promise<IDBDatabase> | undefined;

const open = () =>
  (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('tiles');
      // Small rows beside the tiles, so the oldest are found without reading the buffers. `stored`
      // is when the tile was last stored or read.
      request.result.createObjectStore('index', { keyPath: 'key' }).createIndex('stored', 'stored');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));

const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });

const result = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/** A transaction that ends with the signal: one that is left open holds up every other worker's
 * for as long as this one runs without a pause. */
function begin(
  db: IDBDatabase,
  stores: string | string[],
  mode: IDBTransactionMode,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const tx = db.transaction(stores, mode);
  signal?.addEventListener('abort', () => {
    try {
      tx.abort();
    } catch {
      // It is over already.
    }
  });
  return tx;
}

/** Reads a tile. It does not mark the tile as used, since that has to wait for the other workers'
 * writing: whoever reads calls `touch` once the tile is handed on. */
export async function cacheGet<T>(key: string, signal?: AbortSignal): Promise<T | undefined> {
  try {
    const tx = begin(await open(), 'tiles', 'readonly', signal);
    return await result(tx.objectStore('tiles').get(key) as IDBRequest<T | undefined>);
  } catch {
    return undefined;
  }
}

/** Marks a tile as used now. One evicted in the meantime has no row, and gets none. To be waited
 * for before the worker's next job: a job that runs without a pause would keep it open. */
export async function touch(key: string, signal?: AbortSignal) {
  const tx = begin(await open(), 'index', 'readwrite', signal);
  const rows = tx.objectStore('index');
  const row = await result(rows.get(key) as IDBRequest<Row | undefined>);
  if (row) rows.put({ ...row, stored: Date.now() } satisfies Row);
  await done(tx);
}

/** Whether a tile is stored, without reading it. */
export async function cacheHas(key: string, signal?: AbortSignal) {
  try {
    const tx = begin(await open(), 'index', 'readonly', signal);
    return (await result(tx.objectStore('index').count(key))) > 0;
  } catch {
    return false;
  }
}

/** What went wrong with the store, in words that are the same each time. */
export const causeOf = (error: unknown) => {
  const { name, message } = (error ?? {}) as Partial<Error>;
  return name || message ? [name, message].filter(Boolean).join(': ') : 'the store gave no reason';
};

/** Stores a value. It never throws: gives why the value is not stored, and nothing if it is. A full
 * or forbidden store costs no tile, which is made again the next time. */
export async function cachePut(
  key: string,
  value: unknown,
  bytes: number,
  limit = LIMIT_BYTES,
  signal?: AbortSignal,
): Promise<string | undefined> {
  try {
    const db = await open();
    const tx = begin(db, ['tiles', 'index'], 'readwrite', signal);
    tx.objectStore('tiles').put(value, key);
    tx.objectStore('index').put({ key, stored: Date.now(), bytes } satisfies Row);
    await done(tx);
    // It is stored, whatever becomes of the oldest.
    await evict(db, limit, signal).catch(() => undefined);
    return undefined;
  } catch (error) {
    return causeOf(error);
  }
}

async function evict(db: IDBDatabase, limit: number, signal?: AbortSignal) {
  const rows = (await result(
    begin(db, 'index', 'readonly', signal).objectStore('index').index('stored').getAll(),
  )) as Row[];
  let total = rows.reduce((sum, row) => sum + row.bytes, 0);
  if (total <= limit) return;
  const tx = begin(db, ['tiles', 'index'], 'readwrite', signal);
  for (const row of rows) {
    if (total <= limit * 0.8) break;
    tx.objectStore('tiles').delete(row.key);
    tx.objectStore('index').delete(row.key);
    total -= row.bytes;
  }
  await done(tx);
}

export async function cacheStats() {
  try {
    const db = await open();
    const rows = (await result(db.transaction('index').objectStore('index').getAll())) as {
      bytes: number;
    }[];
    return { tiles: rows.length, bytes: rows.reduce((sum, row) => sum + row.bytes, 0) };
  } catch {
    return { tiles: 0, bytes: 0 };
  }
}

export async function cacheClear() {
  try {
    const db = await open();
    const tx = db.transaction(['tiles', 'index'], 'readwrite');
    tx.objectStore('tiles').clear();
    tx.objectStore('index').clear();
    await done(tx);
  } catch {
    // nothing to clear
  }
}

/** The version of the ground heights, bumped by hand when their source changes: they come from an
 * address that names no release (tiles.mapterhorn.com). */
export const HEIGHTS = '1';

/** What a tile depends on. */
export interface KeyParts {
  /** The release of the facts, such as `2026-12-16.0`. */
  release: string;
  tile: TileId;
  level: Level;
  /** The rules in force on the tile (`sheetKey` of `sheetsAt` the level). */
  sheets: string;
  /** The version of each generator used, by name, and with them whatever else changes what they
   * make: `heights` (`HEIGHTS`) at every level, and the job's own options, such as `texturePx`. */
  generators: Record<string, string>;
  /** The patches that touch the tile, hashed; empty where there are none. */
  patches: string;
}

/** The key of a tile: a SHA-256 of its parts, as hex. Undefined where the page may not hash (plain
 * http, but for localhost): the tile is then made without the cache. */
export async function contentKey(parts: KeyParts): Promise<string | undefined> {
  const subtle = crypto.subtle as SubtleCrypto | undefined;
  if (!subtle) return undefined;
  const { release, tile, level, sheets, generators, patches } = parts;
  const versions = Object.keys(generators)
    .sort()
    .map((name) => [name, generators[name]]);
  const text = JSON.stringify([release, tileKey(tile), level, sheets, versions, patches]);
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Stores what was made of a tile (see `packTile`). Tests alone use it: the jobs store through stored.ts,
 * which limits the time that each step takes. */
export async function tilePut(
  key: string,
  tile: TileId,
  value: object,
  limit = LIMIT_BYTES,
  signal?: AbortSignal,
) {
  const bytes = await packTile(tile, value);
  return cachePut(key, bytes, bytes.byteLength, limit, signal);
}

export async function cacheDrop(key: string, signal?: AbortSignal) {
  const tx = begin(await open(), ['tiles', 'index'], 'readwrite', signal);
  tx.objectStore('tiles').delete(key);
  tx.objectStore('index').delete(key);
  await done(tx);
}

// The stored form, gzipped as a whole (its checksum tells a damaged entry):
//   FORMAT, the length of the text (two uint32), the text, the numbers.
// The text is the value as JSON, with a mark `{ $: ... }` in place of what JSON cannot say. Arrays of
// numbers are taken as rows (a vertex, an instance), each column as whole numbers: a coordinate as
// steps of a grid, everything else as the bits it has. A mesh without an index repeats its rows, so
// a row met before is told by how many distinct rows ago it came, and the distinct rows are stored
// once, column by column, each number less the one before it. The bytes of one weight stand together.

/** Changed when the stored form changes: an entry of another form is dropped as unreadable. */
const FORMAT = 0x43470001;

/** A column's grid: a value is a whole number of steps, less the shift. */
type Grid = [step: number, shift: number];
interface Rows {
  stride: number;
  /** A grid for each column, where the numbers need not keep their bits. */
  grids?: Grid[];
}
interface StoredArray extends Partial<Rows> {
  type: string;
  length: number;
  /** Where its bytes start. */
  at: number;
  /** Bytes a number of each stream; none for an array kept as raw bytes. */
  widths?: number[];
  /** Distinct rows, where the first stream says which row is which. */
  distinct?: number;
}
interface StoredBuffer {
  byteLength: number;
  parts: (StoredArray & { offset: number })[];
}
type Mark =
  | { $: 'undefined' }
  | { $: 'number'; text: string }
  | { $: 'array'; array: StoredArray }
  | { $: 'layer'; layer: unknown; buffers: StoredBuffer[] }
  | { $: 'blob' | 'bitmap'; type: string; at: number; size: number };

type Numbers = Float32Array | Uint32Array | Int32Array | Uint16Array | Int16Array;
const arrayTypes = {
  Float32Array,
  Uint32Array,
  Int32Array,
  Uint16Array,
  Int16Array,
  Float64Array,
  Uint8Array,
  Uint8ClampedArray,
  Int8Array,
};
const typeOf = (name: string) => {
  // What every object has, such as `constructor`, is none.
  if (!Object.hasOwn(arrayTypes, name)) throw new Error(`cannot store a ${name}`);
  return arrayTypes[name as keyof typeof arrayTypes];
};
/** Those stored by columns; the rest are pictures and the like, kept as bytes. */
const isNumbers = (array: ArrayBufferView): array is Numbers =>
  array instanceof Float32Array ||
  array instanceof Uint32Array ||
  array instanceof Int32Array ||
  array instanceof Uint16Array ||
  array instanceof Int16Array;

/** Heights: the same for every tile, so that two tiles agree along their edge. */
const HEIGHT: Grid = [1 / 1024, 0];
/** Components of a unit vector; 0 and 1 are on the grid. */
const NORMAL: Grid = [1 / 4096, 0];

/** The grids of a tile's coordinates. Across the ground a step is the tile's side by a power of
 * two, at most 1/1024 m, and the grid starts at the tile's middle: the source's whole units, the
 * edges among them, lie on it, and are the same step in the tile across the edge. */
function gridsOf(tile: TileId, offset: { x: number; y: number }) {
  const { sideM } = tileFrame(tile);
  const step = sideM / 2 ** Math.ceil(Math.log2(sideM * 1024));
  const x: Grid = [step, offset.x],
    z: Grid = [step, offset.y];
  return {
    position: [x, HEIGHT, z],
    normal: [NORMAL, NORMAL, NORMAL],
  };
}

/** Numbers in a row, for the arrays that do not say. */
const strides: Record<string, number> = {
  positions: 3,
  normals: 4,
  uvs: 2,
  trees: 5,
  ranges: 3,
  texels: 4,
  fixed: 4,
  surfaces: 8,
};

class Encoder {
  private chunks: Uint8Array<ArrayBuffer>[] = [];
  private size = 0;
  private pictures: (() => Promise<void>)[] = [];
  constructor(private readonly tile: TileId) {}

  private bytes(chunk: Uint8Array<ArrayBuffer>) {
    const at = this.size;
    this.chunks.push(chunk);
    this.size += chunk.byteLength;
    return at;
  }

  /** Whole numbers, the bytes of one weight together; returns the bytes a number. */
  private stream(values: Uint32Array) {
    let all = 0;
    for (let i = 0; i < values.length; i++) all |= values[i]!;
    const width = all >>> 24 ? 4 : all >>> 16 ? 3 : all >>> 8 ? 2 : 1;
    const out = new Uint8Array(values.length * width);
    for (let w = 0, k = 0; w < width; w++)
      for (let i = 0; i < values.length; i++) out[k++] = values[i]! >>> (8 * w);
    this.bytes(out);
    return width;
  }

  private array(array: ArrayBufferView, rowsOf: Rows): StoredArray {
    const type = array.constructor.name;
    typeOf(type);
    if (!isNumbers(array)) {
      const { buffer, byteOffset, byteLength } = array;
      const at = this.bytes(new Uint8Array(buffer as ArrayBuffer, byteOffset, byteLength).slice());
      return { type, length: (array as Uint8Array).length, at };
    }
    const { length } = array;
    const divides = length % rowsOf.stride === 0;
    const stride = divides ? rowsOf.stride : 1;
    const float = array instanceof Float32Array;
    const steps = float && divides && rowsOf.grids ? onGrids(array, rowsOf.grids) : undefined;
    const grids = steps && rowsOf.grids;
    const bits =
      steps ??
      (float
        ? new Int32Array(array.buffer as ArrayBuffer, array.byteOffset, length)
        : new Int32Array(array));
    const at = this.size;
    const stored: StoredArray = { type, length, at, stride, ...(grids && { grids }) };
    const widths: number[] = [];
    let rows = bits;
    // An index seldom repeats: its numbers are stored as they come.
    if (float) {
      const { codes, distinct } = repeats(bits, stride);
      widths.push(this.stream(codes));
      rows = distinct;
      stored.distinct = distinct.length / stride;
    }
    const column = new Uint32Array(rows.length / stride);
    for (let c = 0; c < stride; c++) {
      for (let row = 0, before = 0; row < column.length; row++) {
        const value = rows[row * stride + c]!;
        const change = (value - before) | 0;
        column[row] = (change << 1) ^ (change >> 31);
        before = value;
      }
      widths.push(this.stream(column));
    }
    return { ...stored, widths };
  }

  private layer(layer: PackedLayer, offset: { x: number; y: number }): Mark {
    const grids = gridsOf(this.tile, offset);
    const stretches = new Map<string, { ref: BufferRef; rows: Rows }>();
    const add = (ref: BufferRef | undefined, stride: number, of?: Grid[]) => {
      if (!ref) return;
      const key = `${ref.buffer}:${ref.offset}:${ref.length}:${ref.type}:${stride}`;
      const known = stretches.get(key);
      if (!known) stretches.set(key, { ref, rows: { stride, ...(of && { grids: of }) } });
      else if (!of) delete known.rows.grids;
    };
    // A shape that a matrix may enlarge keeps its bits, or its error would grow with it.
    const still = new Set(layer.geometries.keys());
    for (const { kind, geometry, matrix } of layer.objects)
      if (kind === 'instanced' || matrix.some((v, i) => v !== (i % 5 ? 0 : 1)))
        still.delete(geometry);
    layer.geometries.forEach((geometry, i) => {
      for (const [name, { array, itemSize }] of Object.entries(geometry.attributes)) {
        const placed = still.has(i) && geometry.instanceCount === undefined;
        add(array, itemSize, placed ? gridFor(grids, name, itemSize) : undefined);
      }
      add(geometry.index?.array, 1);
    });
    for (const object of layer.objects) {
      // To the bit: a crown takes its shade from its place, and would change it between visits.
      add(object.instanceMatrix, 16);
      add(object.instanceColor, object.colourSize ?? 3);
      add(object.ids?.ranges, 3);
    }
    for (const texture of layer.textures) {
      add(texture.data, 1);
      for (const level of texture.mipmaps ?? []) add(level.data, 1);
    }
    const buffers = layer.buffers.map((buffer, i): StoredBuffer => {
      const own = [...stretches.values()]
        .filter(({ ref }) => ref.buffer === i)
        .sort((a, b) => a.ref.offset - b.ref.offset)
        .map(({ ref, rows }) => ({
          offset: ref.offset,
          rows,
          array: new (typeOf(ref.type))(buffer, ref.offset, ref.length),
        }));
      const { byteLength } = buffer;
      // Two readings of the same bytes: only the bytes themselves serve both.
      if (own.some((a, k) => k && own[k - 1]!.offset + own[k - 1]!.array.byteLength > a.offset))
        return {
          byteLength,
          parts: [{ offset: 0, ...this.array(new Uint8Array(buffer), { stride: 1 }) }],
        };
      return {
        byteLength,
        parts: own.map(({ offset, rows, array }) => ({ offset, ...this.array(array, rows) })),
      };
    });
    return { $: 'layer', layer: this.value({ ...layer, buffers: [] }), buffers };
  }

  private picture(picture: Blob | ImageBitmap): Mark {
    const mark = {
      $: 'blob' as 'blob' | 'bitmap',
      type: picture instanceof Blob ? picture.type : '',
      at: 0,
      size: 0,
    };
    this.pictures.push(async () => {
      let blob = picture as Blob;
      if (!(picture instanceof Blob)) {
        mark.$ = 'bitmap';
        const canvas = new OffscreenCanvas(picture.width, picture.height);
        canvas.getContext('2d')!.drawImage(picture, 0, 0);
        blob = await canvas.convertToBlob({ type: 'image/png' });
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      Object.assign(mark, { type: blob.type, at: this.bytes(bytes), size: bytes.length });
    });
    return mark;
  }

  /** A value as JSON can say it; `name` is the one it has in what holds it. */
  value(value: unknown, name = ''): unknown {
    if (value === undefined) return { $: 'undefined' } satisfies Mark;
    if (typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0)))
      return { $: 'number', text: Object.is(value, -0) ? '-0' : String(value) } satisfies Mark;
    if (typeof value === 'function' || typeof value === 'symbol')
      throw new Error(`cannot store a ${typeof value}`);
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map((item) => this.value(item));
    if (ArrayBuffer.isView(value))
      return {
        $: 'array',
        array: this.array(value, { stride: strides[name] ?? 1 }),
      } satisfies Mark;
    if (
      value instanceof Blob ||
      (typeof ImageBitmap !== 'undefined' && value instanceof ImageBitmap)
    )
      return this.picture(value);
    // A map, a bare buffer and the like would come back as an empty object.
    if (Object.getPrototypeOf(value) !== Object.prototype) {
      const { name } = (value.constructor ?? {}) as { name?: string };
      throw new Error(`cannot store ${name ? `a ${name}` : 'an object without a prototype'}`);
    }
    const { attributes, layer, offset } = value as {
      attributes?: Record<string, { array: ArrayBufferView; itemSize: number }>;
      layer?: PackedLayer;
      offset?: { x: number; y: number };
    };
    const own = Object.entries(value).map(([key, item]) => {
      // A mesh in the tile's frame (`Packed`), and a near detail in its own. A layer's geometries
      // have `attributes` too, which say where in its buffers to look.
      if (key === 'attributes' && attributes && isMesh(attributes))
        return [key, this.attributes(attributes)];
      if (key === 'layer' && layer?.buffers) return [key, this.layer(layer, offset ?? origin)];
      return [key, this.value(item, key)];
    });
    return Object.fromEntries(own);
  }

  private attributes(attributes: Record<string, { array: ArrayBufferView; itemSize: number }>) {
    const grids = gridsOf(this.tile, origin);
    return Object.fromEntries(
      Object.entries(attributes).map(([name, { array, itemSize, ...rest }]) => {
        const rows = { stride: itemSize, grids: gridFor(grids, name, itemSize) };
        const mark = { $: 'array', array: this.array(array, rows) } satisfies Mark;
        return [name, { array: mark, itemSize, ...rest }];
      }),
    );
  }

  async done(value: unknown) {
    for (const picture of this.pictures) await picture();
    const text = new TextEncoder().encode(JSON.stringify(value));
    return new Blob([new Uint32Array([FORMAT, text.length]), text, ...this.chunks]);
  }
}

const origin = { x: 0, y: 0 };
const isMesh = (attributes: Record<string, { array: unknown }>) =>
  Object.values(attributes).every(({ array }) => ArrayBuffer.isView(array));
const gridFor = (grids: ReturnType<typeof gridsOf>, name: string, itemSize: number) =>
  itemSize !== 3
    ? undefined
    : name === 'position'
      ? grids.position
      : name === 'normal' || name === 'smoothNormal'
        ? grids.normal
        : undefined;

/** Rows as whole steps of a grid a column; none where a number is not finite or too far off to be
 * told in steps. */
function onGrids(array: Float32Array, grids: Grid[]) {
  const steps = new Int32Array(array.length);
  for (let i = 0; i < array.length; i++) {
    const [step, shift] = grids[i % grids.length]!;
    const at = Math.round((array[i]! + shift) / step);
    if (!(Math.abs(at) < 2 ** 31)) return undefined;
    steps[i] = at;
  }
  return steps;
}

const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

/** Holds what is said of an array against itself and against the body, before room is made for it or any of
 * it is read: each of its rows has a byte there at least, and each column has a stream. */
function holdArray(
  body: Uint8Array,
  { type, length, at, stride = 1, widths, distinct }: StoredArray,
) {
  const { BYTES_PER_ELEMENT } = typeOf(type);
  const hold = (holds: boolean) => {
    if (!holds) throw new Error('an array that contradicts itself');
  };
  hold(isCount(length) && isCount(at));
  let size = length * BYTES_PER_ELEMENT;
  if (widths) {
    hold(isCount(stride) && stride > 0 && length % stride === 0);
    const count = length / stride,
      codes = distinct === undefined ? 0 : 1;
    hold(!codes || (isCount(distinct) && distinct <= count));
    hold(Array.isArray(widths) && widths.length === stride + codes);
    hold(widths.every((width) => isCount(width) && width >= 1 && width <= 4));
    size = widths.reduce(
      (sum, width, i) => sum + width * (i < codes ? count : (distinct ?? count)),
      0,
    );
  }
  if (at + size > body.length) throw new Error('an array past the end');
}

/** The array a `StoredArray` was made from, written to `out` if given. */
function decodeArray(body: Uint8Array<ArrayBuffer>, stored: StoredArray, out?: ArrayBufferView) {
  holdArray(body, stored);
  const { type, length, stride = 1, grids, widths, distinct } = stored;
  const target = (out ?? new (typeOf(type))(length)) as Numbers;
  let { at } = stored;
  if (!widths) {
    const size = target.byteLength;
    new Uint8Array(target.buffer, target.byteOffset, size).set(body.subarray(at, at + size));
    return target;
  }
  let next = 0;
  const stream = (count: number) => {
    const width = widths[next++]!;
    const values = new Uint32Array(count);
    for (let w = 0; w < width; w++, at += count)
      for (let i = 0; i < count; i++) values[i]! |= body[at + i]! << (8 * w);
    return values;
  };
  const codes = distinct === undefined ? undefined : stream(length / stride);
  const count = distinct ?? length / stride;
  const rows = codes ? new Float32Array(count * stride) : target;
  const bits = codes && new Int32Array(rows.buffer);
  for (let c = 0; c < stride; c++) {
    const column = stream(count);
    const grid = grids?.[c];
    for (let row = 0, value = 0, i = c; row < count; row++, i += stride) {
      const change = column[row]!;
      value = (value + ((change >>> 1) ^ -(change & 1))) | 0;
      if (grid) rows[i] = value * grid[0] - grid[1];
      else if (bits) bits[i] = value;
      else rows[i] = value;
    }
  }
  if (codes) {
    // As bits: a copy through numbers could change a NaN's.
    const to = new Int32Array(target.buffer, target.byteOffset, length);
    for (let row = 0, k = 0, seen = 0; row < codes.length; row++) {
      const code = codes[row]!;
      let from = (code ? seen - code : seen++) * stride;
      for (let c = 0; c < stride; c++) to[k++] = bits![from++]!;
    }
  }
  return target;
}

const through = (blob: Blob, change: CompressionStream | DecompressionStream) =>
  new Response(blob.stream().pipeThrough(change)).arrayBuffer();

/** What was made of a tile, as compact bytes. `value` is plain data with typed arrays, `Blob`s,
 * `ImageBitmap`s and packed layers in it, any part of which may be absent. Known by their names:
 * - `attributes`: a mesh in the tile's frame (`Packed`). Its `position` is kept within 0.5 mm and
 *   its `normal` and `smoothNormal` within 1/8192; everything else to the bit, as is an array with
 *   a number that is not finite.
 * - `layer`: a `PackedLayer`, in a frame that starts at the `offset` beside it. The same holds for
 *   its meshes; instances, their shapes and their matrices, are kept to the bit.
 * Anything else (a `Map`, a bare `ArrayBuffer`, a function) is refused with an error.
 * Its arrays are read before the first wait; the value itself is left as it was. */
export async function packTile(tile: TileId, value: object) {
  const encoder = new Encoder(tile);
  const blob = await encoder.done(encoder.value(value));
  return new Uint8Array(await through(blob, new CompressionStream('gzip')));
}

/** Gunzips what is `most` bytes at most. A gzip says at its end how many it holds: room is made for so many,
 * and it is read no further than that. */
export async function inflated(bytes: Uint8Array<ArrayBuffer>, most: number) {
  // The least that a gzip has: its head, an empty block, a checksum and the size.
  if (bytes.length < 20) throw new Error('a gzip that is cut off');
  const size = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 4, 4).getUint32(
    0,
    true,
  );
  if (size > most) throw new TooLarge(`a gzip of ${size} bytes, of ${most} at most`);
  const all = new Uint8Array(size);
  const reader = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'))
    .getReader();
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > size) {
      reader.cancel().catch(() => undefined);
      throw new Error('a gzip of more bytes than it says');
    }
    all.set(value, at);
    at += value.length;
  }
  if (at !== size) throw new Error('a gzip of fewer bytes than it says');
  return all;
}

/** What `unpackTile` may take in and give, in bytes. */
export interface Room {
  /** Of the stored form, once it is no longer packed. */
  inflated: number;
  /** Of the text in it: a list in three bytes takes some fifty once it is read. */
  text: number;
  /** Of all arrays and buffers together. */
  drawn: number;
}

/** The value `packTile` was given. Throws where the bytes are damaged or of another form. Bytes from
 * elsewhere than the browser's own store are to be given a `room`: a small file may ask for a large one.
 * They may hold no picture then: how large one is nobody knows before it is drawn. */
export async function unpackTile<T extends object>(
  bytes: Uint8Array<ArrayBuffer>,
  room?: Room,
): Promise<T> {
  const all = room
    ? (await inflated(bytes, room.inflated)).buffer
    : await through(new Blob([bytes]), new DecompressionStream('gzip'));
  const [format, length] = new Uint32Array(all, 0, 2);
  if (format !== FORMAT) throw new Error('another stored form');
  if (room && length! > room.text)
    throw new TooLarge(`a text of ${length} bytes, of ${room.text} at most`);
  let left = room?.drawn ?? Infinity;
  const take = (what: string, size: number) => {
    left -= size;
    if (!(left >= 0)) throw new TooLarge(`${what} larger than there is room for`);
  };
  const text = new TextDecoder().decode(new Uint8Array(all, 8, length));
  const body = new Uint8Array(all, 8 + length!);
  const waiting: Promise<void>[] = [];
  const open = (value: unknown): unknown => {
    if (!value || typeof value !== 'object') return value;
    const mark = value as Mark;
    switch (mark.$) {
      case 'undefined':
        return undefined;
      case 'number':
        return Number(mark.text);
      case 'array':
        holdArray(body, mark.array);
        take('an array', mark.array.length * typeOf(mark.array.type).BYTES_PER_ELEMENT);
        return decodeArray(body, mark.array);
      case 'layer': {
        const buffers = mark.buffers.map(({ byteLength, parts }) => {
          // What no array reads of a buffer is not stored, so the body does not tell its size: that has only
          // the room to be held against. Its arrays lie in it one after the other, none twice.
          if (!isCount(byteLength)) throw new Error('a buffer of no size');
          let end = 0;
          for (const part of parts) {
            holdArray(body, part);
            const { type, offset, length } = part;
            if (!isCount(offset) || offset < end)
              throw new Error('a buffer with a part told twice');
            end = offset + length * typeOf(type).BYTES_PER_ELEMENT;
          }
          if (end > byteLength) throw new Error('a buffer smaller than its parts');
          take('a buffer', byteLength);
          const buffer = new ArrayBuffer(byteLength);
          for (const part of parts)
            decodeArray(body, part, new (typeOf(part.type))(buffer, part.offset, part.length));
          return buffer;
        });
        return { ...(open(mark.layer) as PackedLayer), buffers };
      }
      case 'blob':
      case 'bitmap':
        if (room) throw new Error('a picture');
        return new Blob([body.slice(mark.at, mark.at + mark.size)], { type: mark.type });
    }
    const out = Array.isArray(value) ? [] : {};
    for (const [key, item] of Object.entries(value)) {
      // Given to an object it would not be a name of its own.
      if (key === '__proto__') throw new Error('a name that is none');
      const opened = open(item);
      Object.assign(out, { [key]: opened });
      if ((item as Mark | null)?.$ === 'bitmap')
        waiting.push(
          createImageBitmap(opened as Blob).then((bitmap) => {
            Object.assign(out, { [key]: bitmap });
          }),
        );
    }
    return out;
  };
  const value = open(JSON.parse(text)) as T;
  await Promise.all(waiting);
  return value;
}

/** Every buffer and bitmap in a value, each once: what to hand over with it in a message. */
export function transferOf(value: unknown): Transferable[] {
  const found = new Set<Transferable>();
  const visit = (item: unknown) => {
    if (!item || typeof item !== 'object') return;
    if (ArrayBuffer.isView(item)) found.add(item.buffer as ArrayBuffer);
    else if (
      item instanceof ArrayBuffer ||
      (typeof ImageBitmap !== 'undefined' && item instanceof ImageBitmap)
    )
      found.add(item);
    else for (const part of Object.values(item)) visit(part);
  };
  visit(value);
  return [...found];
}
