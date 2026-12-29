// Prototype (not for main): bakes the near detail of zoom-14 tiles outside the browser, for
// bench/globe-bake.mjs. The tile is made by the page's own job (job-detail.ts), which reads and posts
// as it does in a worker; this file stands in for the page round it, and packs what comes, a file a
// layer, in the form the browser stores (cache.ts). Nothing here reads a file or the network: the
// caller gives what is read, and keeps what is made. Of the same code it makes street packs
// (street-pack.ts), what a page may fetch in place of building it.
import { PbfReader } from 'pbf';
import { assembleBuildings } from './assemble';
import { packTile, unpackTile } from './cache';
import { RASTER } from './coarse';
import { buildDetail, detailLayers, type DetailLayer, type DetailStats } from './detail';
import {
  detail,
  keptOf,
  type DetailMessage,
  type DetailTimes,
  type KeptPart,
  type PartMessage,
} from './job-detail';
import { isAsWholeAsCanBe } from './near-lacks';
import type { CutSummary } from './near-summary';
import {
  EXTENT,
  WORLD,
  parentsOf,
  tileFrame,
  tileKey,
  tilesRound,
  type TileFrame,
  type TileId,
} from './overture';
import { nowhereIn } from './pack';
import { layerFile, readLayer, readSummaryFile, summaryFile } from './pack-file';
import { retryAfter } from './queue';
import { buildingsBeside, factsRound, regionOf, type Region } from './seams';
import { nearKey, sheetsAt, worldSheet, type Sheets } from './sheets';
import { generatorsOf } from './stored';
import {
  BAKER,
  packFiles,
  packForm,
  sha256,
  worldHash,
  type FileRecord,
  type PackFileName,
  type PackManifest,
} from './street-pack';
import { readWebp } from './webp';
import {
  answered,
  forgetTiles,
  heightAt,
  loadBase,
  loadBuildings,
  loadHeights,
  loadStreets,
  type NeedMessage,
} from './worker-data';

export { Fetcher } from './fetcher';
export { HEIGHTS } from './cache';
export { OutOfTime } from './queue';
export { packPath } from './street-pack';

/** What the page builds where its address says nothing else (main.ts). */
export const pageRelease = '2026-12-16.0';
export const pageOptions = { cells: 160, landCover: false, crowns: 'model' } as const;
/** The rules a tile is made by: those of the world, and no region's or patch's. */
const sheets: Sheets = { world: worldSheet };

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
  /** `BAKER`. */
  baker: string;
  heights: HeightSource;
  options: { layers: readonly string[]; cells: number; landCover: boolean; crowns: string };
  /** The rules, as the page's key of such a tile has them (stored.ts `nearKeys`). */
  sheets: string;
}
interface Made {
  /** Every layer that was made. One that was asked for and is not here failed: see `errors`. */
  layers: Record<string, LayerRecord>;
  /** Whether there is a near detail at all, and what its stages failed with. */
  ok: boolean;
  errors: string[];
  /** How many of `errors` say what the importer leaves out of these facts each time (`DetailStats`). */
  lasting?: number;
  /** What the build wrote to the console as an error: geometry that is nowhere, above all. */
  warnings: string[];
  leftOut: string;
  counts: DetailStats['counts'];
  osm?: DetailStats['osm'];
  /** By which rules it was drawn, and its streets with their lanes: what the page keeps beside the layers
   * to know what an edit reaches. */
  uses: DetailTimes['uses'];
  lanes: DetailStats['lanes'];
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
/** `made` is as whole as it can be (`isAsWholeAsCanBe`): it may be without its car parks, and `errors` says
 * so. `incomplete` lacks a layer or its streets, or a stage of one failed, or the importer ran out of
 * memory, or there is no near detail at all. The page draws such a tile too, and stores it only where the
 * importer leaves out the streets each time (job-detail.ts). Of a `failed` one there is nothing. */
export type State = 'made' | 'incomplete' | 'failed';
export interface Manifest extends Basis, Maker, Outcome {
  state: State;
  sources: Sources;
}

/** Where a tile's data came from. */
export interface Sources {
  data: { name: string; of: string; credit: string; licence?: string; release?: string }[];
  note: string;
}
/** Those of tiles made so: what is known of them, as facts. */
export function sourcesOf({
  release,
  heights,
  landCover = pageOptions.landCover,
}: Pick<BakeOptions, 'release' | 'heights'> & { landCover?: boolean }): Sources {
  return {
    data: [
      {
        name: 'OpenStreetMap',
        of: 'the map, through Overture Maps Foundation',
        credit: '© OpenStreetMap contributors',
        licence: 'ODbL 1.0, https://www.openstreetmap.org/copyright',
      },
      {
        name: 'Overture Maps Foundation',
        of: 'the map',
        credit: '© Overture Maps Foundation',
        release,
        licence: 'by theme and source, https://docs.overturemaps.org/attribution',
      },
      // The page credits it so, and names no licence.
      ...(heights === 'mapterhorn'
        ? [{ name: 'Mapterhorn', of: 'the heights of the ground', credit: '© Mapterhorn' }]
        : []),
      ...(landCover
        ? [
            {
              name: 'ESA WorldCover',
              of: 'land cover, through Overture Maps Foundation',
              credit: '© ESA WorldCover',
              licence: 'CC BY 4.0, https://creativecommons.org/licenses/by/4.0/',
            },
          ]
        : []),
    ],
    note: 'Files of a prototype, not for publication.',
  };
}
/** The same in lines, for whoever makes the tiles. */
export const sourceLines = ({ data, note }: Sources) => [
  ...data.map(({ name, of, credit, licence, release }) => {
    const said = [
      credit,
      ...(release ? [`release ${release}`] : []),
      ...(licence ? [licence] : []),
    ];
    return `source: ${name}, ${of}. ${said.join('; ')}`;
  }),
  note,
];

/** What came of a tile of which these layers were asked for. */
export function stateOf({ made, error }: Outcome, layers: readonly string[]): State {
  if (error !== undefined || !made) return 'failed';
  const whole = isAsWholeAsCanBe(made) && layers.every((name) => made.layers[name]);
  return whole ? 'made' : 'incomplete';
}

const basisOf = (tile: TileId, { release, heights, layers }: BakeOptions): Basis => ({
  tile: tileKey(tile),
  release,
  versions: generatorsOf('N'),
  baker: BAKER,
  heights,
  options: { layers, ...pageOptions },
  sheets: nearKey(sheetsAt(sheets, 'N'), tile),
});

/** Whether the files a manifest names are there with the size it gives. `sizeOf`: of a file of the tile, if
 * it is there. */
export const hasItsFiles = ({ made }: Manifest, sizeOf: (file: string) => number | undefined) =>
  Object.values(made?.layers ?? {}).every(({ file, packedBytes }) => sizeOf(file) === packedBytes);

/** A text without the places of files on this machine, which tell whose it is. What follows one on its line
 * goes with it, since a name may hold any character; what went wrong stands before it. */
export const withoutPaths = (text: string) =>
  text.replace(
    /(?:file:\/\/\/?)?(?:(?<![A-Za-z])[A-Za-z]:[\\/]|\\\\|(?<![\w.])\/(?:home|Users|root|tmp|var|mnt|opt)\/).*/g,
    '<path>',
  );
const messageOf = (error: unknown) =>
  withoutPaths(String((error as Error | undefined)?.message ?? error));
/** What `work` gives, or `otherwise` of what it throws, at once or later. */
const caught = async <T>(work: () => T | Promise<T>, otherwise: (error: unknown) => T) => {
  try {
    return await work();
  } catch (error) {
    return otherwise(error);
  }
};

// --- A run ---

export interface Bakery {
  /** The manifest of a tile that is there already. One that cannot be read is as good as none. */
  found(tile: TileId): Manifest | undefined;
  bake(tile: TileId): Promise<Outcome>;
  /** Keeps a manifest: the last thing that is written of a tile. */
  keep(tile: TileId, manifest: Manifest): void;
  tell?(manifest: Manifest, skipped: boolean): void;
}
export interface RunOptions {
  /** Tiles at a time. */
  jobs?: number;
  /** Leaves the incomplete tiles of an earlier run as they are. */
  leaveIncomplete?: boolean;
}

const noCounts = () => ({ made: 0, incomplete: 0, failed: 0, skipped: 0 });
const failed = (error: unknown): { error: string } => ({ error: messageOf(error) });
/** Does some work for each tile, `jobs` at a time. */
async function eachOf(
  tiles: readonly TileId[],
  jobs: number,
  work: (tile: TileId) => Promise<void>,
) {
  const waiting = [...tiles];
  const inTurn = async () => {
    for (let tile = waiting.shift(); tile; tile = waiting.shift()) await work(tile);
  };
  await Promise.all(Array.from({ length: jobs }, inTurn));
}
/** What `find` gives, if that was made of the same. One that cannot be read is as good as none. */
async function foundOf<T extends object>(find: () => T | undefined, basis: object) {
  const before = await caught(find, () => undefined);
  const [was, is] = [before ?? {}, basis] as Record<string, unknown>[];
  const same = (name: string) => JSON.stringify(was![name]) === JSON.stringify(is![name]);
  return Object.keys(basis).every(same) ? before : undefined;
}

/** Bakes tiles, each once at most. One that was made of the same before is skipped; one that was
 * incomplete or failed then is tried again. Whatever goes wrong with a tile, the run goes on. Gives how
 * many are now in each state, those that were skipped included, and how many were skipped. */
export async function bakeAll(
  tiles: readonly TileId[],
  options: BakeOptions,
  maker: Maker,
  { found, bake, keep, tell }: Bakery,
  { jobs = 1, leaveIncomplete = false }: RunOptions = {},
) {
  const counts = noCounts();
  await eachOf(tiles, jobs, async (tile) => {
    const basis = basisOf(tile, options);
    const before = await foundOf(() => found(tile), basis);
    if (before) {
      const state = stateOf(before, options.layers);
      if (state === 'made' || (state === 'incomplete' && leaveIncomplete)) {
        counts[state]++;
        counts.skipped++;
        tell?.(before, true);
        return;
      }
    }
    const outcome = await caught(() => bake(tile), failed);
    if (outcome.error !== undefined) outcome.error = withoutPaths(outcome.error);
    const manifestOf = (of: Outcome): Manifest => ({
      ...{ ...basis, sources: sourcesOf(options), ...maker },
      ...{ state: stateOf(of, options.layers), ...of },
    });
    // Without its manifest a tile is not there, and is made again the next time.
    const kept = await caught(() => {
      keep(tile, manifestOf(outcome));
      return outcome;
    }, failed);
    const manifest = manifestOf(kept);
    counts[manifest.state]++;
    tell?.(manifest, false);
  });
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

/** Whether bytes are a tile of an archive, unpacked: layers one after another up to the end. What is in
 * them is not looked at. */
export function factsSound(bytes: Uint8Array) {
  const LAYER = (3 << 3) | 2;
  const pbf = new PbfReader(bytes);
  while (pbf.pos < bytes.length) {
    if (pbf.readVarint() !== LAYER) return false;
    const length = pbf.readVarint();
    pbf.pos += length;
  }
  return pbf.pos === bytes.length;
}

/** The pixels of a height tile (WebP). Throws unless it is a whole picture of the size all of them have. */
export function heightPixels(bytes: Uint8Array) {
  const { width, height, pixels } = readWebp(bytes);
  if (width !== RASTER || height !== RASTER)
    throw new Error(`a height tile of ${width} by ${height} pixels, not ${RASTER}`);
  return pixels;
}
/** What to keep of an answer of the height tiles' server: the tile, or no byte where it says that there is
 * none (404: the open sea). Any other answer says nothing of the ground, and throws. */
export function heightFile(status: number, body: Uint8Array) {
  if (status === 404) return new Uint8Array(0);
  if (status !== 200) throw new Error(`status ${status}`);
  heightPixels(body);
  return body;
}

/** The ground of `heights: "synthetic"`, metres at a unit: low waves, the same everywhere. */
export const waves = (ux: number, uy: number) =>
  40 + 8 * Math.sin(ux / 900) + 6 * Math.cos(uy / 1300);
/** Those heights as a height tile has them. */
function wavesTile({ z, x, y }: TileId): Uint8ClampedArray {
  const side = RASTER,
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
    let drawn: Uint8ClampedArray | undefined;
    const blank = (width: number, height: number) => {
      return { width, height, data: new Uint8ClampedArray(4 * width * height) };
    };
    const known: Record<string | symbol, unknown> = {
      canvas: this,
      drawImage: (image: { pixels?: Uint8ClampedArray }) => void (drawn = image.pixels),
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

/** Does what a worker of the page does, with what is read for it. `hear` gets what it posts. Gives what was
 * written to the console as an error. */
async function standingIn(
  heights: HeightSource,
  reads: BakeReads,
  hear: (message: PartMessage | DetailMessage) => void,
  work: () => Promise<void>,
): Promise<string[]> {
  const answer = async ({ id, theme, tile: at }: NeedMessage) => {
    try {
      answered({ type: 'have', id, data: await reads.facts(theme, at) });
    } catch (error) {
      answered({ type: 'have', id, refused: messageOf(error) });
    }
  };
  const postMessage = (message: NeedMessage | PartMessage | DetailMessage) =>
    message.type === 'need' ? void answer(message) : hear(message);
  /** The job reads a height tile as a worker does: it fetches it, and draws it on a canvas. */
  const fetch = async (url: string) => {
    const name = /mapterhorn\.com\/(\d+)\/(\d+)\/(\d+)\.webp$/.exec(url);
    if (!name) throw new Error(`a baker does not fetch ${url}`);
    const [z, x, y] = name.slice(1).map(Number) as [number, number, number];
    const read = async () => {
      const bytes = await reads.heights({ z, x, y });
      return bytes && heightPixels(bytes);
    };
    const pixels = heights === 'synthetic' ? wavesTile({ z, x, y }) : await read();
    return { status: pixels ? 200 : 404, ok: !!pixels, blob: () => Promise.resolve({ pixels }) };
  };

  const warnings: string[] = [];
  /** The job says there which objects are nowhere (pack.ts `nowhereIn`). */
  const error = (...said: unknown[]) => {
    warnings.push(withoutPaths(said.map(String).join(' ')));
    outside.error(...said);
  };
  const outside = console;
  const stand = {
    console: Object.assign(Object.create(outside) as Console, { error }),
    self: { postMessage },
    fetch,
    createImageBitmap: (image: object) => Promise.resolve({ ...image, close: () => undefined }),
    OffscreenCanvas: Canvas,
    document: { createElement: () => new Canvas() },
  };
  await asWorker(stand, async () => {
    try {
      await work();
    } finally {
      forgetTiles();
    }
  });
  return warnings;
}

/** A layer's file, unpacked (`readBaked`). */
export interface BakedLayer {
  parts: KeptPart[];
}
/** The value of a layer's file: its parts, whose `layer.buffers` are found by the names of attributes
 * through `layer.geometries` (pack.ts `BufferRef`). */
export const readBaked = (bytes: Uint8Array<ArrayBuffer>) => unpackTile<BakedLayer>(bytes);

/** Takes the pictures out of the parts of a layer, which node cannot draw, and gives how many there were. */
function withoutPictures(parts: readonly KeptPart[]) {
  let pictures = 0;
  for (const { layer } of parts)
    for (const texture of layer.textures)
      if (texture.bitmap) {
        delete texture.bitmap;
        pictures++;
      }
  return pictures;
}

/** The parts of a layer as one file, and what there is to say of it. */
async function packLayer(tile: TileId, parts: KeptPart[]) {
  const pictures = withoutPictures(parts);
  const sum = (list: number[]) => list.reduce((all, one) => all + one, 0);
  const sizes = parts.flatMap(({ layer }) => Object.values(layer.sizes));
  const bytes = await packTile(tile, { parts } satisfies BakedLayer);
  return {
    objects: sum(sizes.map(({ objects }) => objects)),
    triangles: sum(sizes.map(({ triangles }) => triangles)),
    rawBytes: sum(parts.flatMap(({ layer }) => layer.buffers.map((buffer) => buffer.byteLength))),
    packedBytes: bytes.byteLength,
    sha256: await sha256(bytes),
    pictures,
    bytes,
  };
}

/** Makes a tile, and hands over the file of each layer. One tile at a time: the job finds what it reads
 * and posts to in the global scope. The tiles of one process must have the same source of heights, since
 * the job keeps the height tiles it has read (worker-data.ts). */
export async function bakeTile(
  tile: TileId,
  { release, heights, layers }: BakeOptions,
  reads: BakeReads,
  keep: (file: string, bytes: Uint8Array<ArrayBuffer>) => void,
): Promise<Made> {
  const started = performance.now();
  const parts: KeptPart[] = [];
  let done: DetailMessage | undefined;
  const hear = (message: PartMessage | DetailMessage) => {
    if (message.type === 'detail') return void (done = message);
    const { layer, name, place, block, blocks, bytes, rest, density } = message;
    const about = { name, place, block, blocks, bytes };
    parts.push(keptOf({ layer, ...about, ...(rest && { rest }), ...(density && { density }) }));
  };
  const warnings = await standingIn(heights, reads, hear, () => {
    const job = { id: 1, tile, sheets, release, useCache: false, layers: [...layers] };
    return detail({ type: 'detail', ...job, ...pageOptions });
  });

  // Packed once all is built, as the page stores it, so that neither is in the other's time.
  const packing = performance.now();
  const records: Made['layers'] = {},
    packErrors: string[] = [];
  for (const name of layers) {
    const own = parts.filter(({ about }) => about.name === name);
    if (!own.length) continue;
    const packed = await caught(
      () => packLayer(tile, own),
      (error) => void packErrors.push(`${name}: packing: ${messageOf(error)}`),
    );
    if (!packed) continue;
    const { bytes, ...record } = packed,
      file = `${name}.pack`;
    // Not caught: a tile whose file cannot be written has failed.
    keep(file, bytes);
    records[name] = { file, ...record };
  }
  const { ok, errors, lasting, stages, counts, osm, uses, lanes } = done!.stats,
    { fetchMs, decodeMs, assembleMs } = done!.stats;
  const ended = performance.now();
  return {
    layers: records,
    ok: ok && !packErrors.length,
    errors: [...errors.map(withoutPaths), ...packErrors],
    ...(lasting && { lasting }),
    warnings,
    leftOut:
      'pictures that are drawn on a canvas, which node has not: each is an entry of `textures` without its `bitmap`',
    counts,
    ...(osm && { osm }),
    uses,
    lanes,
    ms: {
      ...{ fetch: fetchMs, decode: decodeMs, assemble: assembleMs, stages },
      ...{ pack: ended - packing, whole: ended - started },
    },
  };
}

// --- Packs ---

/** The layers of a pack. */
const hosted = packFiles.filter((name) => name !== 'summary');
export type PackBasisOptions = Pick<BakeOptions, 'release' | 'heights'>;

/** Reads what the near detail of a tile is made of, as the page's job does (job-detail.ts `factsOf`), and
 * lets go of the decoded tiles. */
async function factsOf(frame: TileFrame) {
  const { tile } = frame;
  const all = <T>(list: readonly TileId[], load: (job: number, at: TileId) => Promise<T>) =>
    Promise.all(list.map(async (at) => ({ tile: at, ...(await load(1, at)) })));
  const tiles = tilesRound(tile);
  const [buildings, bases, streets] = await Promise.all([
    all(tiles, loadBuildings),
    all(parentsOf(tiles), loadBase),
    all(tiles, loadStreets),
    loadHeights(tile),
  ]);
  const facts = factsRound(frame, streets, bases);
  const region = regionOf(frame, facts);
  // The ground under all that is imported.
  const [west, north, east, south] = region.read.map((at) => Math.floor(at / EXTENT));
  for (let y = north!; y <= south!; y++)
    for (let x = west!; x <= east!; x++) await loadHeights({ z: tile.z, x, y });
  const own = sheetsAt(sheets, 'N');
  const { features } = assembleBuildings(frame, buildings[0]!, buildings.slice(1), own);
  const beside = buildingsBeside(frame, buildings, region, own).features;
  forgetTiles();
  return { facts, region, features, beside, sheets: own };
}

/** Where what is in a file of a pack came from. No building is named, since no file is to have anything of
 * one: Tasks 4F3 and 4F4 still have to take out what there is (street-pack.ts). */
function packSourcesOf(name: PackFileName, options: PackBasisOptions): Sources {
  const { data, note } = sourcesOf(options);
  const of = {
    streets: 'streets, paths, places and parking',
    ground: 'land and water',
    rail: 'railways',
    bridges: 'streets and railways on bridges and in tunnels',
    summary: 'streets, paths, railways, land and water',
  }[name];
  return {
    data: data.map((source) =>
      source.name === 'OpenStreetMap'
        ? { ...source, of: `${of}, through Overture Maps Foundation` }
        : source.name === 'Overture Maps Foundation'
          ? { ...source, of: 'the same: its themes transportation and base' }
          : source,
    ),
    note,
  };
}

/** What a pack is made by. One that is there already is taken for the one asked for by these. */
const packBasisOf = async (tile: TileId, { release, heights }: PackBasisOptions) =>
  ({
    ...{ tile: tileKey(tile), release, versions: generatorsOf('N'), baker: BAKER },
    ...{ form: packForm, world: await worldHash(), heights },
    options: { unit: 'tile', ...pageOptions },
  }) satisfies Partial<PackManifest>;
type PackBasis = Awaited<ReturnType<typeof packBasisOf>>;

/** What was made of a tile for its pack. */
export interface PackMade {
  /** Why there is no pack: what the tile lacks. Empty where there is one, and its files are written. */
  lacks: string[];
  /** What its manifest says beside what it was made by. */
  says?: Omit<PackManifest, keyof PackBasis>;
  /** What was written to the console as an error. */
  warnings: string[];
  /** Milliseconds: to the end of the build, and with the files. */
  ms: { build: number; whole: number };
}

/** Makes the pack of a tile, and hands over its files, but for the manifest: all of them, or none where the
 * tile is not as whole as its facts let it be. One tile at a time, as `bakeTile`. */
export async function bakePack(
  tile: TileId,
  options: PackBasisOptions,
  reads: BakeReads,
  keep: (file: string, bytes: Uint8Array<ArrayBuffer>) => void,
): Promise<PackMade> {
  const started = performance.now();
  const frame = tileFrame(tile);
  const parts: KeptPart[] = [];
  let summary: CutSummary | undefined, region!: Region, stats!: DetailStats;
  const nothing = () => undefined;
  const warnings = await standingIn(options.heights, reads, nothing, async () => {
    const { facts, features, beside, sheets, ...read } = await factsOf(frame);
    region = read.region;
    const asked = { ...pageOptions, layers: hosted, sheets };
    const made = buildDetail(frame, facts, features, heightAt, asked, beside, {
      handOver: (_, cut) => void (summary = cut),
    });
    stats = made.stats;
    for (const { transfer, ...part } of made.parts) {
      void transfer;
      // The second part of the bridges is the footbridges.
      if (part.name === 'bridges' && part.rest) continue;
      for (const what of nowhereIn(part.layer))
        console.error(`near detail ${tileKey(tile)} is nowhere in ${what}`);
      parts.push(keptOf(part));
    }
  });
  const build = performance.now() - started;
  const partsOf = (name: string) => parts.filter(({ about }) => about.name === name);
  const { ok, lasting, counts, lanes } = stats;
  const errors = stats.errors.map(withoutPaths);
  const lacks = isAsWholeAsCanBe(stats)
    ? hosted.filter((name) => !partsOf(name).length).map((name) => `${name}: it was not made`)
    : errors.length
      ? errors
      : ['there is no near detail'];
  if (!summary && !lacks.length) lacks.push('there is no summary');
  if (!summary || lacks.length)
    return { lacks, warnings, ms: { build, whole: performance.now() - started } };

  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const record = async (
    name: PackFileName,
    bytes: Uint8Array<ArrayBuffer>,
    pictures = 0,
  ): Promise<FileRecord> => {
    const file = `${name}.pack`;
    files.set(file, bytes);
    return {
      ...{ file, bytes: bytes.length, sha256: await sha256(bytes) },
      form: name === 'summary' ? 'summary' : 'linked',
      sources: packSourcesOf(name, options),
      ...(pictures && { pictures }),
    };
  };
  const recordOf = async (name: (typeof hosted)[number]) => {
    const own = partsOf(name);
    if (!own.some(({ layer }) => layer.objects.length)) return null;
    const pictures = withoutPictures(own);
    const bytes = await layerFile(tile, own);
    // What the page would refuse, for its size or for a fault of the writer, is no pack.
    await readLayer(bytes);
    return record(name, bytes, pictures);
  };
  const told = await summaryFile(summary);
  await readSummaryFile(told);
  const layers = {
    streets: await recordOf('streets'),
    ground: await recordOf('ground'),
    summary: await record('summary', told),
    rail: await recordOf('rail'),
    bridges: await recordOf('bridges'),
  };
  // Not before all are made: a pack is there whole or not at all.
  for (const [file, bytes] of files) keep(file, bytes);
  return {
    lacks,
    says: {
      ...{ counts, ok, errors, ...(lasting && { lasting }), lanes },
      ...{ read: region.read, region, layers },
    },
    warnings,
    ms: { build, whole: performance.now() - started },
  };
}

/** Whether the files that a manifest names are there with the size it gives (`hasItsFiles`). */
export const hasPackFiles = (
  { layers }: PackManifest,
  sizeOf: (file: string) => number | undefined,
) => Object.values(layers).every((record) => !record || sizeOf(record.file) === record.bytes);

export type PackOutcome = Pick<Outcome, 'error' | 'memory' | 'cpuMs'> & { made?: PackMade };
/** What a run says of a tile. */
export interface PackNews {
  tile: string;
  /** `made`: it has a pack. `incomplete`: the tile lacks something, and `failed`: there is nothing of it. */
  state: State;
  /** It was there. */
  skipped: boolean;
  /** Why it has none, or what the importer leaves out of it each time. */
  why: string[];
  manifest?: PackManifest;
  outcome?: PackOutcome;
}
export interface PackBakery {
  /** The manifest of a pack that is there already. One that cannot be read is as good as none. */
  found(tile: TileId): PackManifest | undefined;
  /** Makes a pack, and writes its files. */
  bake(tile: TileId): Promise<PackOutcome>;
  /** Writes the text of a manifest: the last thing that is written of a tile, and only of one with a pack. */
  keep(tile: TileId, manifest: string): void;
  tell?(news: PackNews): void;
}

/** Bakes the packs of tiles, as `bakeAll` bakes tiles. A tile that lacks something has no manifest, and is
 * made again the next time. Two runs of the same code write the same: a manifest says nothing of time,
 * place or memory. */
export async function bakePacks(
  tiles: readonly TileId[],
  options: PackBasisOptions,
  { commit, clean, node }: Maker,
  { found, bake, keep, tell }: PackBakery,
  { jobs = 1 }: Pick<RunOptions, 'jobs'> = {},
) {
  const counts = noCounts();
  await eachOf(tiles, jobs, async (tile) => {
    const basis = await packBasisOf(tile, options);
    const before = await foundOf(() => found(tile), basis);
    const say = (state: State, why: string[], more: Partial<PackNews> = {}) => {
      counts[state]++;
      tell?.({ tile: basis.tile, state, skipped: false, why, ...more });
    };
    if (before) {
      counts.skipped++;
      return say('made', before.errors, { skipped: true, manifest: before });
    }
    const outcome = await caught<PackOutcome>(() => bake(tile), failed);
    const { made, error } = outcome;
    if (error !== undefined || !made)
      return say('failed', [withoutPaths(error ?? 'nothing was made')], { outcome });
    if (!made.says) return say('incomplete', made.lacks, { outcome });
    const manifest = { ...basis, commit, clean, node, ...made.says };
    const kept = await caught<{ error?: string }>(() => {
      keep(tile, `${JSON.stringify(manifest)}\n`);
      return {};
    }, failed);
    if (kept.error !== undefined) return say('failed', [kept.error], { outcome });
    say('made', manifest.errors, { manifest, outcome });
  });
  return counts;
}
