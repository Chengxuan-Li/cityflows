// Prototype (not for main): bakes the near detail of zoom-14 tiles outside the browser, for
// bench/globe-bake.mjs. The tile is made by the page's own job (job-detail.ts), which reads and posts
// as it does in a worker; this file stands in for the page round it, and packs what comes, a file a
// layer, in the form the browser stores (cache.ts). Nothing here reads a file or the network: the
// caller gives what is read, and keeps what is made.
import { packTile, unpackTile } from './cache';
import { detailLayers, type DetailLayer, type DetailStats } from './detail';
import { detail, keptOf, type DetailMessage, type KeptPart, type PartMessage } from './job-detail';
import { WORLD, tileKey, type TileId } from './overture';
import { retryAfter } from './queue';
import { worldSheet } from './sheets';
import { generatorsOf } from './stored';
import { answered, forgetTiles, type NeedMessage } from './worker-data';

export { Fetcher } from './fetcher';
export { HEIGHTS } from './cache';

/** What the page builds where its address says nothing else (main.ts). */
export const pageRelease = '2026-12-16.0';
const pageOptions = { cells: 160, landCover: false, crowns: 'model' } as const;

// --- What is asked for ---

/** Where heights come from: Mapterhorn's tiles, or `waves`. */
export type HeightSource = 'mapterhorn' | 'synthetic';
export interface BakeOptions {
  release: string;
  heights: HeightSource;
  layers: readonly DetailLayer[];
}

/** The layers named in a list with commas, in the order they are made; all of them without one. */
export function layersNamed(text?: string): DetailLayer[] {
  const names = text?.split(',').map((name) => name.trim());
  const unknown = names?.find((name) => !detailLayers.includes(name as DetailLayer));
  if (unknown !== undefined) throw new Error(`no such layer: "${unknown}"`);
  return detailLayers.filter((name) => !names || names.includes(name));
}

/** The tiles a text names, each once: `14/x/y` at the start of a line. What follows on the line is a
 * remark, and so is a line that starts with `#`. */
export function tilesIn(text: string): TileId[] {
  const tiles = new Map<string, TileId>();
  for (const line of text.split('\n')) {
    const [name] = line.trim().split(/\s+/);
    if (!name || name.startsWith('#')) continue;
    const [z, x, y] = (/^(\d+)\/(\d+)\/(\d+)$/.exec(name) ?? []).slice(1).map(Number);
    if (z !== 14 || !(Math.max(x!, y!) < 2 ** 14)) throw new Error(`not a zoom-14 tile: "${name}"`);
    tiles.set(name, { z, x: x!, y: y! });
  }
  return [...tiles.values()];
}

// --- What comes of it ---

export interface LayerRecord {
  file: string;
  objects: number;
  triangles: number;
  /** Bytes of its buffers as they are drawn, and of its file. */
  rawBytes: number;
  packedBytes: number;
  /** Of the file. */
  sha256: string;
  /** Pictures that are not in the file (`leftOut`). */
  pictures: number;
}
/** What a tile was made from. A tile that is there already is taken for the one asked for by these. */
interface Basis {
  tile: string;
  release: string;
  /** `GENERATOR` is `layout`; the others are the versions of stored.ts and three.js. */
  versions: Record<string, string>;
  heights: HeightSource;
  options: { layers: readonly string[]; cells: number; landCover: boolean; crowns: string };
}
interface Made {
  /** Every layer that was made. One that was asked for and is not here failed: see `errors`. */
  layers: Record<string, LayerRecord>;
  /** Whether there is a near detail at all, and what its stages failed with. */
  ok: boolean;
  errors: string[];
  leftOut: string;
  counts: DetailStats['counts'];
  osm?: DetailStats['osm'];
  /** Milliseconds. `stages` are those of `DetailStats`; `whole` is the time from the start to the last
   * file. */
  ms: {
    fetch: number;
    decode: number;
    assemble: number;
    stages: Record<string, number>;
    pack: number;
    whole: number;
  };
}
/** What the process took that made the tile, bytes. */
export interface Memory {
  /** V8's used heap at its highest, garbage not yet collected included: just before a collection. */
  peakHeap: number;
  /** The most that was still in use after a full collection; 0 if there was none. */
  peakLive: number;
  /** All memory of the process, the buffers outside the heap included. */
  peakRss: number;
}
export interface Outcome {
  made?: Made;
  /** Why there is nothing: the build threw, or its process ended. */
  error?: string;
  memory?: Memory;
  /** Processor time, all threads, milliseconds. */
  cpuMs?: number;
}
/** What made it: the same for all tiles of a run. */
export interface Maker {
  commit: string;
  /** Whether the working tree had no change beside the commit. */
  clean: boolean;
  node: string;
  heapLimitMb: number;
}
export interface Manifest extends Basis, Maker, Outcome {}

const basisOf = (tile: TileId, { release, heights, layers }: BakeOptions): Basis => ({
  tile: tileKey(tile),
  release,
  versions: generatorsOf('N'),
  heights,
  options: { layers, ...pageOptions },
});

/** A text without the places of files on this machine, which tell whose it is. */
export const withoutPaths = (text: string) =>
  text.replace(
    /(?:file:\/\/\/?)?(?:(?<![A-Za-z])[A-Za-z]:[\\/]|\/(?:home|Users|root|tmp|var|mnt|opt)\/)[^\s'")]*/g,
    '<path>',
  );
const messageOf = (error: unknown) =>
  withoutPaths(String((error as Error | undefined)?.message ?? error));

// --- A run ---

export interface Bakery {
  /** The manifest of a tile that is there already. */
  found(tile: TileId): Manifest | undefined;
  bake(tile: TileId): Promise<Outcome>;
  /** Keeps a manifest: the last thing that is written of a tile. */
  keep(tile: TileId, manifest: Manifest): void;
  tell?(manifest: Manifest, skipped: boolean): void;
}

/** Bakes tiles, `jobs` at a time. A tile that was made from the same before is skipped; one that threw
 * is tried again. One that throws is recorded, and the run goes on. */
export async function bakeAll(
  tiles: readonly TileId[],
  options: BakeOptions,
  maker: Maker,
  { found, bake, keep, tell }: Bakery,
  jobs = 1,
) {
  const counts = { made: 0, failed: 0, skipped: 0 };
  const waiting = [...tiles];
  const work = async () => {
    for (let tile = waiting.shift(); tile; tile = waiting.shift()) {
      const basis = basisOf(tile, options);
      const before = found(tile);
      const same = (name: string) =>
        JSON.stringify(before?.[name as keyof Basis]) ===
        JSON.stringify(basis[name as keyof Basis]);
      if (before?.made && Object.keys(basis).every(same)) {
        counts.skipped++;
        tell?.(before, true);
        continue;
      }
      const outcome = await bake(tile).catch((error: unknown): Outcome => ({
        error: String((error as Error | undefined)?.message ?? error),
      }));
      if (outcome.error !== undefined) outcome.error = withoutPaths(outcome.error);
      counts[outcome.error === undefined ? 'made' : 'failed']++;
      const manifest = { ...basis, ...maker, ...outcome };
      keep(tile, manifest);
      tell?.(manifest, false);
    }
  };
  await Promise.all(Array.from({ length: jobs }, work));
  return counts;
}

/** What `work` gives, asked again after a pause if it fails, but for a failure that asking again cannot
 * mend (fetcher.ts `permanent`). */
export async function withRetries<T>(work: () => Promise<T>, pause = wait, tries = 5): Promise<T> {
  for (let failures = 1; ; failures++)
    try {
      return await work();
    } catch (error) {
      if (failures >= tries || (error as { permanent?: boolean }).permanent) throw error;
      await pause(retryAfter(failures));
    }
}
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// --- A tile ---

/** What is read for a tile. */
export interface BakeReads {
  /** A tile of an archive, unpacked; nothing where the archive has none. */
  facts(theme: string, tile: TileId): Promise<ArrayBuffer | undefined>;
  /** The bytes of a height tile (WebP); nothing where there is none. Not asked for synthetic heights. */
  heights(tile: TileId): Promise<Uint8Array | undefined>;
}

/** A picture's pixels, four bytes each, as a canvas gives them. */
type Pixels = Uint8ClampedArray;

/** The ground of `heights: "synthetic"`, metres at a unit: low waves, the same everywhere. */
export const waves = (ux: number, uy: number) =>
  40 + 8 * Math.sin(ux / 900) + 6 * Math.cos(uy / 1300);
/** Those heights as a height tile has them. */
function wavesTile({ z, x, y }: TileId): Pixels {
  const side = 512,
    pixelU = WORLD / 2 ** z / side;
  const pixels = new Uint8ClampedArray(4 * side * side);
  for (let i = 0; i < side * side; i++) {
    const at = (tile: number, pixel: number) => (tile * side + pixel + 0.5) * pixelU;
    const steps = Math.round((waves(at(x, i % side), at(y, Math.floor(i / side))) + 32768) * 256);
    pixels.set([steps >> 16, (steps >> 8) & 255, steps & 255, 255], 4 * i);
  }
  return pixels;
}

/** A canvas that draws nothing, but gives a height tile back that was drawn on it. */
class Canvas {
  constructor(
    public width = 1,
    public height = 1,
  ) {}
  getContext() {
    let drawn: Pixels | undefined;
    const blank = (width: number, height: number) => {
      return { width, height, data: new Uint8ClampedArray(4 * width * height) };
    };
    const known: Record<string | symbol, unknown> = {
      canvas: this,
      drawImage: (image: { pixels?: Pixels }) => void (drawn = image.pixels),
      getImageData: (_x: number, _y: number, width: number, height: number) =>
        drawn ? { width, height, data: drawn } : blank(width, height),
      createImageData: blank,
      measureText: () => ({ width: 10 }),
    };
    const nothing = () => ({ addColorStop: () => undefined });
    return new Proxy(known, { get: (of, name) => of[name] ?? nothing, set: () => true });
  }
  transferToImageBitmap() {
    return { width: this.width, height: this.height };
  }
}

/** Runs `work` with what a worker has and node has not. */
async function asWorker<T>(stand: Record<string, unknown>, work: () => Promise<T>) {
  const scope = globalThis as unknown as Record<string, unknown>;
  const before = Object.entries(stand).map(([name]) => [name, scope[name]] as const);
  Object.assign(scope, stand);
  try {
    return await work();
  } finally {
    for (const [name, value] of before)
      if (value === undefined) delete scope[name];
      else scope[name] = value;
  }
}

const hex = async (bytes: Uint8Array<ArrayBuffer>) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

/** A layer's file, unpacked (`readBaked`). */
export interface BakedLayer {
  parts: KeptPart[];
}
/** The value of a layer's file: its parts, whose `layer.buffers` are found by the names of attributes
 * through `layer.geometries` (pack.ts `BufferRef`). */
export const readBaked = (bytes: Uint8Array<ArrayBuffer>) => unpackTile<BakedLayer>(bytes);

/** The parts of a layer as one file, without the pictures node cannot draw, and what there is to say of it. */
async function packLayer(tile: TileId, parts: KeptPart[]) {
  let pictures = 0;
  for (const { layer } of parts)
    for (const texture of layer.textures)
      if (texture.bitmap) {
        delete texture.bitmap;
        pictures++;
      }
  const sum = (list: number[]) => list.reduce((all, one) => all + one, 0);
  const sizes = parts.flatMap(({ layer }) => Object.values(layer.sizes));
  const bytes = await packTile(tile, { parts } satisfies BakedLayer);
  return {
    objects: sum(sizes.map(({ objects }) => objects)),
    triangles: sum(sizes.map(({ triangles }) => triangles)),
    rawBytes: sum(parts.flatMap(({ layer }) => layer.buffers.map((buffer) => buffer.byteLength))),
    packedBytes: bytes.byteLength,
    sha256: await hex(bytes),
    pictures,
    bytes,
  };
}

/** Makes a tile, and hands over the file of each layer. One tile at a time: the job finds what it reads
 * and posts to in the global scope. */
export async function bakeTile(
  tile: TileId,
  { release, heights, layers }: BakeOptions,
  reads: BakeReads,
  keep: (file: string, bytes: Uint8Array<ArrayBuffer>) => void,
): Promise<Made> {
  const started = performance.now();
  const parts: KeptPart[] = [];
  let done: DetailMessage | undefined;

  const answer = async ({ id, theme, tile: at }: NeedMessage) => {
    try {
      answered({ type: 'have', id, data: await reads.facts(theme, at) });
    } catch (error) {
      answered({ type: 'have', id, refused: messageOf(error) });
    }
  };
  const postMessage = (message: NeedMessage | PartMessage | DetailMessage) => {
    if (message.type === 'need') void answer(message);
    else if (message.type === 'detail') done = message;
    else {
      const { layer, name, place, block, blocks, bytes, rest, density } = message;
      const about = { name, place, block, blocks, bytes };
      parts.push(keptOf({ layer, ...about, ...(rest && { rest }), ...(density && { density }) }));
    }
  };
  /** The job reads a height tile as a worker does: it fetches it, and draws it on a canvas. */
  const fetch = async (url: string) => {
    const name = /mapterhorn\.com\/(\d+)\/(\d+)\/(\d+)\.webp$/.exec(url);
    if (!name) throw new Error(`a baker does not fetch ${url}`);
    const [z, x, y] = name.slice(1).map(Number) as [number, number, number];
    const read = async () => {
      const bytes = await reads.heights({ z, x, y });
      return bytes && pixelsOf(bytes);
    };
    const pixels = heights === 'synthetic' ? wavesTile({ z, x, y }) : await read();
    return { status: pixels ? 200 : 404, ok: !!pixels, blob: () => Promise.resolve({ pixels }) };
  };

  const stand = {
    self: { postMessage },
    fetch,
    createImageBitmap: (image: object) => Promise.resolve({ ...image, close: () => undefined }),
    OffscreenCanvas: Canvas,
    document: { createElement: () => new Canvas() },
  };
  await asWorker(stand, async () => {
    try {
      const sheets = { world: worldSheet };
      const job = { id: 1, tile, sheets, release, useCache: false, layers: [...layers] };
      await detail({ type: 'detail', ...job, ...pageOptions });
    } finally {
      forgetTiles();
    }
  });

  // Packed once all is built, as the page stores it, so that neither is in the other's time.
  const packing = performance.now();
  const records: Made['layers'] = {},
    packErrors: string[] = [];
  for (const name of layers) {
    const own = parts.filter(({ about }) => about.name === name);
    if (!own.length) continue;
    try {
      const file = `${name}.pack`;
      const { bytes, ...record } = await packLayer(tile, own);
      keep(file, bytes);
      records[name] = { file, ...record };
    } catch (error) {
      packErrors.push(`${name}: packing: ${messageOf(error)}`);
    }
  }
  const { ok, errors, stages, counts, osm, fetchMs, decodeMs, assembleMs } = done!.stats;
  const ended = performance.now();
  return {
    layers: records,
    ok: ok && !packErrors.length,
    errors: [...errors.map(withoutPaths), ...packErrors],
    leftOut:
      'pictures that are drawn on a canvas, which node has not: each is an entry of `textures` without its `bitmap`',
    counts,
    ...(osm && { osm }),
    ms: {
      ...{ fetch: fetchMs, decode: decodeMs, assemble: assembleMs, stages },
      ...{ pack: ended - packing, whole: ended - started },
    },
  };
}

// --- Height tiles: lossless WebP, which node cannot read ---
// As RFC 9649, section 3, tells it. Mapterhorn's tiles have no other form, since heights in colours
// bear no loss.

/** A canonical prefix code: how many codes there are of each length, and the symbols in order. */
interface Code {
  counts: Uint16Array;
  symbols: Uint16Array;
  /** The one symbol of a code that has no other, and takes no bits. */
  only?: number;
}
function codeOf(lengths: Uint8Array): Code {
  const counts = new Uint16Array(16);
  for (const length of lengths) counts[length]!++;
  counts[0] = 0;
  const at = new Uint16Array(17);
  for (let n = 1; n < 16; n++) at[n + 1] = at[n]! + counts[n]!;
  const symbols = new Uint16Array(at[16]!);
  lengths.forEach((length, symbol) => {
    if (length) symbols[at[length]!++] = symbol;
  });
  return { counts, symbols, ...(symbols.length < 2 && { only: symbols[0] ?? 0 }) };
}

/** The places that the 120 short distances mean, `[left, up]` of the pixel, the nearest first. */
const nearPlaces = Array.from({ length: 128 }, (_, i) => [8 - (i % 16), i >> 4] as const)
  .filter(([x, y]) => y > 0 || x > 0)
  .sort(([ax, ay], [bx, by]) => ax * ax + ay * ay - bx * bx - by * by || by - ay || bx - ax);
const lengthOrder = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

const average = (a: number, b: number) => (((a ^ b) & 0xfefefefe) >>> 1) + (a & b);
const plus = (a: number, b: number) =>
  ((((a & 0xff00ff00) + (b & 0xff00ff00)) & 0xff00ff00) |
    (((a & 0xff00ff) + (b & 0xff00ff)) & 0xff00ff)) >>>
  0;
/** A colour of which each byte is made of those of three others. */
const byBytes = (
  a: number,
  b: number,
  c: number,
  f: (a: number, b: number, c: number) => number,
) => {
  let out = 0;
  for (let s = 0; s < 32; s += 8)
    out |= Math.max(0, Math.min(255, f((a >>> s) & 255, (b >>> s) & 255, (c >>> s) & 255))) << s;
  return out;
};
const apart = (a: number, b: number) => {
  let sum = 0;
  for (let s = 0; s < 32; s += 8) sum += Math.abs(((a >>> s) & 255) - ((b >>> s) & 255));
  return sum;
};
/** The predictors, by number, from the pixels to the left, above, above right and above left. */
const predictors: ((l: number, t: number, tr: number, tl: number) => number)[] = [
  () => 0xff000000,
  (l) => l,
  (_l, t) => t,
  (_l, _t, tr) => tr,
  (_l, _t, _tr, tl) => tl,
  (l, t, tr) => average(average(l, tr), t),
  (l, _t, _tr, tl) => average(l, tl),
  (l, t) => average(l, t),
  (_l, t, _tr, tl) => average(tl, t),
  (_l, t, tr) => average(t, tr),
  (l, t, tr, tl) => average(average(l, tl), average(t, tr)),
  (l, t, _tr, tl) => (apart(t, tl) < apart(l, tl) ? l : t),
  (l, t, _tr, tl) => byBytes(l, t, tl, (a, b, c) => a + b - c),
  (l, t, _tr, tl) => byBytes(average(l, t), tl, 0, (a, b) => a + Math.trunc((a - b) / 2)),
];

/** The longest side of a picture that is read; a height tile has 512. */
const MOST_PX = 1024;

/** The pixels of a lossless WebP picture. */
export function pixelsOf(file: Uint8Array): Pixels {
  const name = (at: number) => String.fromCharCode(...file.subarray(at, at + 4));
  if (name(0) !== 'RIFF' || name(8) !== 'WEBP') throw new Error('not a WebP picture');
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const cutOff = 'a WebP picture that is cut off';
  /** The end of the chunk at a place. An odd size is followed by a byte of nothing. */
  const endOf = (at: number) => {
    const size = at + 8 <= file.length ? view.getUint32(at + 4, true) : Infinity;
    if (at + 8 + size > file.length) throw new Error(cutOff);
    return at + 8 + size + (size % 2);
  };
  let start = 12;
  while (endOf(start) < file.length && name(start) !== 'VP8L') start = endOf(start);
  if (file[start + 8] !== 0x2f) throw new Error('not a lossless WebP picture');

  let at = (start + 9) * 8;
  const end = Math.min(file.length, endOf(start)) * 8;
  const bit = () => {
    if (at >= end) throw new Error(cutOff);
    const value = (file[at >> 3]! >> (at & 7)) & 1;
    at++;
    return value;
  };
  const bits = (count: number) => {
    let value = 0;
    for (let i = 0; i < count; i++) value |= bit() << i;
    return value;
  };
  const symbolOf = ({ counts, symbols, only }: Code) => {
    if (only !== undefined) return only;
    let code = 0,
      first = 0,
      index = 0;
    for (let length = 1; length < 16; length++) {
      code |= bit();
      const count = counts[length]!;
      if (code - first < count) return symbols[index + code - first]!;
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error('a WebP picture with a code that is not there');
  };
  const readCode = (size: number): Code => {
    const lengths = new Uint8Array(size);
    if (bit()) {
      const two = bit();
      lengths[bits(bit() ? 8 : 1)] = 1;
      if (two) lengths[bits(8)] = 1;
      return codeOf(lengths);
    }
    const ofLengths = new Uint8Array(19);
    const count = 4 + bits(4);
    for (let i = 0; i < count; i++) ofLengths[lengthOrder[i]!] = bits(3);
    const code = codeOf(ofLengths);
    let left = bit() ? 2 + bits(2 + 2 * bits(3)) : size;
    for (let i = 0, before = 8; i < size && left > 0; left--) {
      const length = symbolOf(code);
      if (length < 16) {
        lengths[i++] = length;
        if (length) before = length;
      } else {
        const times = length === 16 ? 3 + bits(2) : length === 17 ? 3 + bits(3) : 11 + bits(7);
        lengths.fill(length === 16 ? before : 0, i, i + times);
        i += times;
      }
    }
    return codeOf(lengths);
  };
  /** The number a prefix stands for, of a length or of a distance. */
  const numberOf = (prefix: number) => {
    if (prefix < 4) return prefix + 1;
    const extra = (prefix - 2) >> 1;
    return ((2 + (prefix & 1)) << extra) + bits(extra) + 1;
  };

  /** A picture as its codes say it, a colour (ARGB) a pixel. Only the outermost has several sets of
   * codes, told by a picture of its own. */
  const image = (width: number, height: number, outermost = false): Uint32Array => {
    const cacheBits = bit() ? bits(4) : 0;
    const cache = new Uint32Array(cacheBits ? 1 << cacheBits : 0);
    let setBits = 0,
      setOf: Uint32Array | undefined,
      sets = 1;
    if (outermost && bit()) {
      setBits = bits(3) + 2;
      setOf = tiles(width, height, setBits).map((colour) => (colour >>> 8) & 0xffff);
      sets = setOf.reduce((most, set) => Math.max(most, set), 0) + 1;
    }
    const codes = Array.from({ length: sets }, () =>
      [280 + cache.length, 256, 256, 256, 40].map(readCode),
    );
    const across = (width + (1 << setBits) - 1) >> setBits;
    const out = new Uint32Array(width * height);
    let i = 0;
    const put = (colour: number) => {
      out[i++] = colour;
      if (cacheBits) cache[Math.imul(0x1e35a7bd, colour) >>> (32 - cacheBits)] = colour;
    };
    while (i < out.length) {
      const set = setOf
        ? setOf[(Math.floor(i / width) >> setBits) * across + ((i % width) >> setBits)]!
        : 0;
      const [green, red, blue, alpha, distance] = codes[set]! as [Code, Code, Code, Code, Code];
      const symbol = symbolOf(green);
      if (symbol < 256) {
        const r = symbolOf(red),
          b = symbolOf(blue);
        put(((symbolOf(alpha) << 24) | (r << 16) | (symbol << 8) | b) >>> 0);
      } else if (symbol < 280) {
        const length = numberOf(symbol - 256),
          far = numberOf(symbolOf(distance));
        const place = nearPlaces[far - 1];
        const back = place ? Math.max(1, place[0] + place[1] * width) : far - nearPlaces.length;
        if (back > i) throw new Error('a WebP picture that copies from before its start');
        for (const last = Math.min(out.length, i + length); i < last;) put(out[i - back]!);
      } else put(cache[symbol - 280]!);
    }
    return out;
  };
  /** A small picture of which each pixel says something of a square of a larger one. */
  const tiles = (width: number, height: number, size: number) =>
    image((width + (1 << size) - 1) >> size, (height + (1 << size) - 1) >> size);

  const width = bits(14) + 1,
    height = bits(14) + 1;
  if (Math.max(width, height) > MOST_PX)
    throw new Error(`a WebP picture of ${width} by ${height} pixels is no height tile`);
  // Whether it has an alpha, which a canvas would tell in the pixels, and the version.
  bits(4);
  /** What undoes each change that was made to the colours, in the order they were made. */
  const undo: ((colours: Uint32Array) => Uint32Array)[] = [];
  let packedWidth = width;
  const changed = new Set<number>();
  while (bit()) {
    const kind = bits(2);
    if (changed.has(kind)) throw new Error('a WebP picture whose colours are changed twice alike');
    changed.add(kind);
    if (kind === 2)
      undo.push((colours) =>
        colours.map((c) => plus(c, (((c >>> 8) & 255) << 16) | ((c >>> 8) & 255))),
      );
    else if (kind === 3) {
      const palette = image(bits(8) + 1, 1);
      for (let i = 1; i < palette.length; i++) palette[i] = plus(palette[i]!, palette[i - 1]!);
      const { length } = palette;
      const shift = length > 16 ? 0 : length > 4 ? 1 : length > 2 ? 2 : 3;
      const across = (packedWidth + (1 << shift) - 1) >> shift,
        each = 8 >> shift;
      packedWidth = across;
      undo.push((colours) =>
        new Uint32Array(width * height).map((_, i) => {
          const x = i % width;
          const packed = colours[Math.floor(i / width) * across + (x >> shift)]! >>> 8;
          const entry = (packed >> ((x & ((1 << shift) - 1)) * each)) & ((1 << each) - 1);
          return palette[entry] ?? 0;
        }),
      );
    } else {
      const size = bits(3) + 2;
      const across = (packedWidth + (1 << size) - 1) >> size,
        line = packedWidth;
      const says = tiles(line, height, size);
      const saysOf = (i: number) =>
        says[(Math.floor(i / line) >> size) * across + ((i % line) >> size)]!;
      if (kind === 0)
        undo.push((colours) => {
          for (let i = 0; i < colours.length; i++) {
            const left = colours[i - 1]!,
              up = colours[i - line]!;
            const guess = !i
              ? 0xff000000
              : i < line
                ? left
                : i % line === 0
                  ? up
                  : (predictors[(saysOf(i) >>> 8) & 15] ?? predictors[0]!)(
                      left,
                      up,
                      colours[i - line + 1]!,
                      colours[i - line - 1]!,
                    );
            colours[i] = plus(colours[i]!, guess);
          }
          return colours;
        });
      else
        undo.push((colours) => {
          const signed = (byte: number) => (byte << 24) >> 24;
          const change = (by: number, of: number) => (signed(by) * signed(of)) >> 5;
          return colours.map((c, i) => {
            const by = saysOf(i),
              green = (c >>> 8) & 255;
            const red = (((c >>> 16) & 255) + change(by & 255, green)) & 255;
            const blue =
              ((c & 255) + change((by >>> 8) & 255, green) + change((by >>> 16) & 255, red)) & 255;
            return ((c & 0xff00ff00) | (red << 16) | blue) >>> 0;
          });
        });
    }
  }
  const colours = undo.reduceRight((made, step) => step(made), image(packedWidth, height, true));
  const pixels = new Uint8ClampedArray(4 * colours.length);
  colours.forEach((c, i) => {
    pixels[4 * i] = (c >>> 16) & 255;
    pixels[4 * i + 1] = (c >>> 8) & 255;
    pixels[4 * i + 2] = c & 255;
    pixels[4 * i + 3] = c >>> 24;
  });
  return pixels;
}
