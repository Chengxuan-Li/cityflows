import type { GeoReference } from '../geo/projection';
import { createFileCache } from './file-cache';
import { COARSE_LAYER, gunzip } from './format';
import {
  frameOf,
  localFrame,
  parseKey,
  sizeAt,
  tileSquare,
  within,
  type Frame,
  type FrameId,
  type GlobalGrid,
  type TileKey,
} from './grid';
import { archiveGroup, decodeOpenBundle, type ArchiveGroup } from './pack-open';
import type { PlaceName } from './place-names';
import { openArchive, type Archive, type RangeReader } from './pmtiles';
import { createFetchQueue, Skipped, type Bounds, type Coalesce, type SpanRead } from './tiles';

/** A notice the data ask for and its licence's address (src/importers/terrain-sources.ts). */
export interface Credit {
  text: string;
  url: string;
}

/**
 * Large regions, Stage 1 (docs/decisions/2026-12-20-large-regions-plan.md, "Shipping"): where the
 * tiled page reads its files. A tile host holds either a place's folder as the tiled test built it
 * (`manifest.json`, `core.bin.gz`, `3d-manifest.json`, `3d/`, `far/`, `layers/<name>/`, read by
 * plain GETs), or a release (`current.json` naming `releases/<hash>.json`, which lists the packs by
 * shard and the join's files). A pack is a folder of PMTiles archives, one a layer, and a
 * `pack.json`; the page reads an archive by byte ranges (pmtiles.ts).
 *
 * The page asks for the folder layout's paths either way (`json`, `bytes`). From a release the
 * manifests are made as the packs open, round the camera (`want`), their tiles keyed as on a
 * place's own grid from the release's view corner (`view.first`), so the views read them as
 * before; `onChange` tells them when tiles were added. Places, squares and the camera's point are
 * in the release's frame (grid.ts `Frame`).
 *
 * The reader is the apps' (docs/decisions/2026-12-28-shared-basis.md, "The release"): what an app
 * ships beside the tiles (a place's traffic, its trains, an airport's day) is an extension it
 * registers (`TileSource.register`), a folder in the release's join (`join.ext`). The layers that
 * open with the coarse levels are named by the release's layer entries (`group`) or by the app
 * (`openSource`'s `everyLevel`).
 */

export const PACK_KIND = 'cityflows-pack';
export const RELEASE_KIND = 'cityflows-release';
/** 2: near blocks (z15), the view's zoom, coarse levels. A field added since (`join.ext`, a layer
 * entry's `group` and `class`, a frame's `kind`) keeps the version. */
export const RELEASE_VERSION = 2;
/** The release versions this reader reads. */
export const RELEASE_READS: readonly number[] = [RELEASE_VERSION];

/** The frame a release or pack names: a frame's id (grid.ts), or as release version 2 wrote it, the
 * place's local frame (a `GeoReference`, with its import's other fields). */
export type FileFrame = FrameId | (GeoReference & { kind?: undefined });

/** The frame a file names; throws for a frame this reader does not know. */
export const frameOfFile = (frame: FileFrame): Frame =>
  frame.kind === undefined
    ? localFrame({ origin: frame.origin, scale: frame.scale })
    : frameOf(frame);

/** A folder an app ships in the release's join (`join.ext`), its files read by the page under the
 * mount its extension registers. */
export interface JoinEntry {
  path: string;
  sha256: string;
  files: number;
}

type GridKind = 'near' | 'far' | 'ground';

export interface PackFile {
  kind: typeof PACK_KIND;
  version: number;
  /** The tile files' format (format.ts `TILED_FORMAT_VERSION`). */
  format: number;
  /** Its shard, `z/x/y` (z10, or z11 when split). */
  shard: string;
  place: string;
  /** The frame the tiles are in, and the global grid in it (grid.ts). */
  frame: FileFrame;
  grid: GlobalGrid;
  /** The z16 tiles it covers (the shard's within the place's range), inclusive. */
  range: { x0: number; y0: number; x1: number; y1: number };
  builder: string;
  /** The hash of the place's input (its project's files). */
  input: string;
  osm: { snapshot: string | null };
  terrain: boolean;
  /** The notices its data ask for (OSM, each terrain model), shown together on the page. */
  credits?: Credit[];
  /** False when a tile was not built (a later build fills it in). */
  complete: boolean;
  archives: Record<
    string,
    {
      file: string;
      grid: GridKind;
      zoom: number;
      level: number;
      tiles: number;
      missing: number;
      bytes: number;
      tileBytes: number;
      sha256: string;
    }
  >;
  /** The shard import's record (edge nodes by OSM id), when the place is a shard import. */
  interfaces: { file: string; sha256: string } | null;
}

export interface ReleaseFile {
  kind: typeof RELEASE_KIND;
  version: number;
  format: number;
  place: string;
  frame: FileFrame;
  grid: GlobalGrid;
  builder: string;
  osm: { snapshot: string | null };
  terrain: boolean;
  /** Every pack's notices, each once. */
  credits?: Credit[];
  levels: number[];
  /** Each layer's grid, zoom and level; the packer may name its opening group (`group`: `coarse`
   * for a layer drawn at every level) and its class in the page's queue (`class`, `layerClass`). */
  layers: Record<
    string,
    { grid: GridKind; zoom: number; level: number; group?: ArchiveGroup; class?: number }
  >;
  /** What the 3D tiles' manifest names (as the 3D tiles' build writes it). */
  meshes: { kinds: { near: string; far: string }; near: string[]; far: string[] };
  /** The views' grid: the near tiles' zoom (z15 blocks), its first tile (on the z14 grid), its size
   * in near tiles and its corner in the frame. */
  view: {
    zoom: number;
    first: [number, number];
    cols: number;
    rows: number;
    origin: { x: number; z: number };
  };
  packs: {
    shard: string;
    path: string;
    sha256: string;
    complete: boolean;
    /** Its opening bundles by group, in its folder (pack-open.ts; the packer's
     * `--open-bundles`); a release without them opens each archive by its own requests. */
    open?: Partial<Record<ArchiveGroup, string>>;
  }[];
  join: {
    /** The coarse stand-ins over the packs (z8 to z13: coarse.ts), one archive; `levels`, each
     * level's geometric error by zoom (coarse.ts `coarseErrorM`; none in a release before them). */
    coarse?: {
      path: string;
      sha256: string;
      tiles: number;
      /** Read by lod.ts (the levels by screen-space error); without, lod.ts `LEVEL_ERROR_M`. */
      levels?: Record<string, { errorM: number }>;
    } | null;
    /** The region's settlements' and summits' names (place-names.ts), one gzipped JSON file. */
    placeNames?: { path: string; sha256: string; names: number } | null;
    /** Far layers derived from the packs' tiles (a pack step of the join), by layer, an
     * archive each: `vegetation-far` (the tree clumps), and `far` (the far tiles with their roofs'
     * colours), read in place of a pack's tile wherever it has one. */
    layers?: Record<string, { path: string; sha256: string; tiles: number }>;
    /** What the apps ship beside the tiles, by the name an app registers (`Extension`). */
    ext?: Record<string, JoinEntry>;
    /** Release version 2 wrote an app's folders as entries of their own (Frankfurt's `traffic`,
     * `trains`, `airport`): read as `ext` entries of that name. */
    [name: string]: unknown;
  };
}

/** The join's entries the reader itself reads, never an app's. */
const JOIN_OWN = new Set(['coarse', 'placeNames', 'layers', 'ext']);

/** The join's folder of extension `name`: `join.ext`'s, else release version 2's own entry. */
function joinEntry(release: ReleaseFile, name: string): JoinEntry | null {
  const own = release.join.ext?.[name];
  if (own) return own;
  const legacy = JOIN_OWN.has(name) ? null : release.join[name];
  return legacy && typeof (legacy as JoinEntry).path === 'string' ? (legacy as JoinEntry) : null;
}

/**
 * What an app ships beside the tiles, registered on its source (`TileSource.register`): the files
 * of the folder layout under `mount` that `isPath` takes (the path after the mount; every one
 * without it), read from the release's join folder of this name (a place's folder holds them at
 * their paths).
 */
export interface Extension {
  name: string;
  /** Its paths' prefix in the folder layout ('' for the root, else ending in '/'). */
  mount: string;
  isPath?: (rest: string) => boolean;
  /** Its requests' class in the page's one queue (`CLASS_M`, the caller's priority added); none:
   * fetched at once, beside the queue (files a worker waits for, not tiles). */
  priorityClass?: number;
  /** TASK-726: its files wait for the 3D view's own tiles (`TileSource.openExtras`), then go in
   * the queue after the view's tiles and before those out of view (`AFTER_VIEW_M`): the car
   * traffic, the trains and the airport's day come once the view stands. */
  afterView?: boolean;
  /** Bytes of its files kept for the session (file-cache.ts), in one cache with the other
   * extensions' (its size their sum): files its views let go and ask for again. None: not kept. */
  keepBytes?: number;
  /** A JSON file of it (the path after the mount) whose `credits` the source's notices take where
   * the release names none. */
  credits?: string;
}

/** The extension a path is of, and the path after its mount. */
function extensionOf(extensions: readonly Extension[], path: string) {
  for (const ext of extensions)
    if (path.startsWith(ext.mount)) {
      const rest = path.slice(ext.mount.length);
      if (!ext.isPath || ext.isPath(rest)) return { ext, rest };
    }
  return null;
}

/** The archive's metadata, as the packer writes it. */
interface ArchiveMeta {
  layer: string;
  grid: GridKind;
  zoom: number;
  tiles: Record<string, Record<string, unknown> & { box?: { min: number[]; max: number[] } }>;
}

export interface TileSource {
  /** A JSON file of the folder layout, or null where there is none. */
  json<T>(path: string): Promise<T | null>;
  /** A file of the folder layout (gzipped tiles as stored), its request waiting in the source's one
   * queue by `priority` (lower first, read again while it waits; Infinity: no longer wanted, and it
   * is dropped with `Skipped`). */
  bytes(path: string, priority?: () => number): Promise<Uint8Array>;
  /** Reorders the waiting requests (once a frame, after the priorities changed). */
  reorder(): void;
  /** Large regions: opens the packs' archives within `reachM` of (`x`, `z`), nearest first, their
   * near layers' (the near tiles') within `nearReachM` and their coarse stand-ins' within
   * `coarseReachM`. */
  want(x: number, z: number, reachM: number, coarseReachM?: number, nearReachM?: number): void;
  /** TASK-726: how the packs learn what is in the camera's view (a square on the ground, metres,
   * y the frame's z): read at each `want`. */
  setInView(seen: (square: Bounds) => boolean): void;
  /** TASK-726: the packs in view (`setInView`) wanted and not yet open (0 for a folder). */
  viewPacks(): number;
  /** TASK-726: lets the extensions' files that wait for the view (`Extension.afterView`) go. */
  openExtras(): void;
  /** The coarse tiles known (`z/x/y`; coarse.ts), filled in as packs open (none in a folder). */
  coarseKeys(): ReadonlySet<string>;
  /** The coarse zooms' geometric errors the release gives, metres, by zoom (lod.ts). */
  coarseErrors?(): Record<number, number>;
  /** A coarse tile's file (gzipped, a layer tile: coarse.ts `coarseTile` reads it). */
  coarseTile(z: number, x: number, y: number, priority?: () => number): Promise<Uint8Array>;
  /** Large regions: the region's place names (place-names.ts; none in a folder or an older
   * release), read once. */
  placeNames(): Promise<PlaceName[]>;
  /** Tells `listener` whenever the manifests gained tiles. */
  onChange(listener: () => void): void;
  /** The notices the data ask for: a release's, else those of its extensions' `credits` files. */
  credits(): Promise<Credit[]>;
  /** Registers what the app ships beside the tiles (before reading any of its files). */
  register(ext: Extension): void;
  /** Whether it ships extension `name` (a place's folder: always; a release: where its join has
   * it). */
  joined(name: string): boolean;
  /** Whether the manifests fill in as packs open (a release). */
  readonly lazy: boolean;
  /** A release's global grid in its frame (none for a place's folder). */
  readonly grid: GlobalGrid | null;
  /** A release's frame (none for a place's folder). */
  readonly frame: Frame | null;
  /** Packs open, and wanted or opening; requests in flight and waiting. */
  stats(): {
    packs: number;
    open: number;
    opening: number;
    archives: number;
    error: string | null;
    requests: { active: number; waiting: number; bytes: number };
    /** TASK-584: the files kept beside the tiles (`Extension.keepBytes`): read, answered from
     * those kept or in flight, let go, and the bytes and files kept. */
    files?: { reads: number; hits: number; dropped: number; bytes: number; files: number };
  };
}

/** How often a host's passing refusal is asked again: a rate limit (429, as r2.dev's public
 * address gives a burst of range requests), a server error (5xx) or a dropped connection. A pack's
 * file or archive that fails to open stays closed for the page's life, so one refused read would
 * otherwise leave that pack's layer (its terrain, say) out for good. */
const RETRIES = 5;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A host's answer other than success; `permanent` where asking again cannot help (a 4xx but a
 * timeout or rate limit), which the loader then does not ask again (tiles.ts `createLoader`). */
export class HttpError extends Error {
  readonly permanent: boolean;
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.permanent = status >= 400 && status < 500 && status !== 408 && status !== 429;
  }
}

/** What the page's tile host answered, for the panel: requests, and of those the ones refused for
 * a moment (429, 5xx, a dropped connection) and asked again, the failures (after the asks again),
 * and the range reads the host answered with the whole file (no byte ranges). */
export const hostStats = { requests: 0, refused: 0, failed: 0, wholeFile: 0, bytes: 0 };

async function fetchOk(url: URL, init?: RequestInit) {
  for (let attempt = 0; ; attempt++) {
    let response: Response | null = null;
    hostStats.requests++;
    try {
      response = await fetch(url, init);
    } catch (e) {
      // Cancelled (no longer wanted): not the host's failure.
      if (init?.signal?.aborted) throw e;
      if (attempt >= RETRIES) {
        hostStats.failed++;
        throw e;
      }
      hostStats.refused++;
    }
    if (response?.ok) return response;
    if (response) {
      void response.body?.cancel();
      if (attempt >= RETRIES || (response.status !== 429 && response.status < 500)) {
        hostStats.failed++;
        throw new HttpError(`${url.pathname}: ${response.status}`, response.status);
      }
      hostStats.refused++;
    }
    // The host's Retry-After if it gives one (seconds, at most 30), else a doubling pause, jittered
    // so that a burst refused together does not come back together.
    const after = Number(response?.headers.get('Retry-After'));
    await pause(
      after > 0 ? Math.min(after, 30) * 1000 : 250 * 2 ** attempt * (0.5 + Math.random()),
    );
    init?.signal?.throwIfAborted();
  }
}

/** The bytes of a file. */
const bytesOf = async (url: URL, signal?: AbortSignal) =>
  new Uint8Array(await (await fetchOk(url, { signal })).arrayBuffer());

export interface SourceOptions {
  /** The layers whose archives open with the coarse levels, as they are drawn at every level
   * (pack-open.ts `archiveGroup`), besides the coarse levels and those the release's layer
   * entries name (`group`): the packer's set. */
  everyLevel?: readonly string[];
}

/** The tile host at `base`: a release if it has `current.json`, else a place's folder. */
export async function openSource(base: string, options: SourceOptions = {}): Promise<TileSource> {
  // A host's passing refusal is asked again (`fetchOk`), not taken for a place's folder.
  const current = await fetchOk(new URL('current.json', base), { cache: 'no-cache' })
    .then((r) => r.json() as Promise<{ release: string }>)
    .catch((e: unknown) => {
      // A place's folder has no current.json: the probe's 404 is not a host failure.
      if (e instanceof HttpError && e.status === 404) hostStats.failed--;
      return null;
    });
  const extensions: Extension[] = [];
  if (!current) return keepFiles(folderSource(base, extensions), extensions);
  const url = new URL(current.release, base);
  const release = (await (await fetchOk(url)).json()) as ReleaseFile;
  if (release.kind !== RELEASE_KIND || !RELEASE_READS.includes(release.version))
    throw new Error(`${current.release}: not a release this page reads`);
  const frame = frameOfFile(release.frame);
  return keepFiles(releaseSource(base, release, frame, extensions, options), extensions);
}

/** TASK-584: the files beside the tiles that the layers' views read through the source (the 3D
 * view's `LayerViewContext.files`) are kept for the session (file-cache.ts) where their extension
 * asks (`keepBytes`): Frankfurt's trains' index and geometry tiles and its airport's hour files,
 * which their views let go and ask for again (a train tile out of reach and back, an hour past and
 * come round). The cache is made at the first such read, its size the extensions' sum. */
function keepFiles(source: TileSource, extensions: readonly Extension[]): TileSource {
  let cache: ReturnType<typeof createFileCache> | null = null;
  return {
    ...source,
    bytes(path, priority) {
      const kept = extensionOf(extensions, path)?.ext.keepBytes;
      if (!kept) return source.bytes(path, priority);
      cache ??= createFileCache(
        (p, q) => source.bytes(p, q),
        extensions.reduce((n, e) => n + (e.keepBytes ?? 0), 0),
      );
      return cache.bytes(path, priority);
    },
    stats: () => ({
      ...source.stats(),
      files: cache?.stats() ?? { reads: 0, hits: 0, dropped: 0, bytes: 0, files: 0 },
    }),
  };
}

/** The page's tile requests in flight at most (a home link's round trips are what it waits on;
 * more at once only share its bandwidth). */
const REQUESTS = 8;
/** The bytes in flight at most (beyond one request) while the best waiting request has a
 * priority (`priorityOf`): about half a second of a home link for the buildings near the camera,
 * less for what comes later (TASK-726: the steps follow `CLASS_M`'s), so that what comes first
 * arrives first and a better request finds the link free. */
const bytesFor = (priority: number) => (priority < 2000 ? 4e6 : priority < 6000 ? 2.5e6 : 1.5e6);
/** An archive's opening reads its header and root directory (pmtiles.ts), about this much. */
const OPEN_BYTES = 16384;
/** A tile's stored size from its archive's metadata (0 if unknown). */
const sizeOf = (meta: ArchiveMeta, key: string) => Number(meta.tiles[key]?.bytes) || 0;

/** Each class's handicap, metres (`layerClass`; TASK-726, the owner's order): the heights; the
 * buildings and what the coarse levels wait for before they give way to them; the streets, rail,
 * footbridges and labels; the ground's mesh, water, vegetation and the other near layers; the far
 * and ground-grid layers; the coarse stand-ins (a few kB each, the view's first picture) before
 * all. A step about the near tier's reach: near the camera each class comes after the one before. */
const CLASS_M = [0, 0, 2000, 4000, 8000, -1e8];
/** The handicap of a tile out of the camera's view, metres (TASK-726: after every tile in it, as a
 * pack out of view after every pack in it). */
const OUT_OF_VIEW_M = 1e6;
/** TASK-726: the extensions' files that wait for the view (`Extension.afterView`) go after the
 * view's tiles, before those out of view. */
const AFTER_VIEW_M = OUT_OF_VIEW_M / 2;

/**
 * The order the page asks for things, lowest first (tiles.ts `createFetchQueue`): by distance,
 * metres (the 3D view's: from the camera, less its height over the ground), with its class's
 * handicap and one for a tile out of view: the ground under the camera first, then the city round
 * it with the ground further out, the far layers last. (The packs' files and archive directories
 * go before, negative.)
 */
export function priorityOf(layerClass: number, inView: boolean, distanceM: number) {
  return CLASS_M[layerClass]! + (inView ? 0 : OUT_OF_VIEW_M) + distanceM;
}
export function layerClass(layer: string, grid: 'near' | 'far' | 'ground' | 'coarse') {
  if (layer === 'terrain-heights') return 0;
  // The buildings (the near tiles' and their roofs; the far tiles', which stand in for them until
  // they show), and what a coarse tile waits for before it gives way to them (view3d.ts
  // `detailReady`): the raster ground, the far water that fills the ground's holes and the built
  // density that colours it (a few kB a tile: the model city's lawns spread over the built-up land
  // without it). The mesh ground, where the raster ground stands in for it, comes with the rest.
  if (
    layer === '3d' ||
    layer === 'roofs' ||
    layer === 'far' ||
    layer === 'ground-raster' ||
    layer === 'built-density' ||
    layer === 'water-far'
  )
    return 1;
  if (
    layer === 'street' ||
    layer === 'rail-near' ||
    layer === 'footbridges' ||
    layer === 'labels' ||
    layer === 'place-labels'
  )
    return 2;
  if (grid === 'near' || layer === 'ground') return 3;
  if (grid === 'coarse' || layer === COARSE_LAYER) return 5;
  return 4;
}

/** A place's folder: every file at its path, the extensions' too. */
function folderSource(base: string, extensions: Extension[]): TileSource {
  const queue = createFetchQueue(REQUESTS);
  return {
    async json<T>(path: string) {
      const r = await fetch(new URL(path, base));
      return r.ok ? ((await r.json()) as T) : null;
    },
    async bytes(path, priority = () => 0) {
      return queue.run(priority, (signal) => bytesOf(new URL(path, base), signal));
    },
    reorder: () => queue.pump(),
    want() {},
    setInView() {},
    viewPacks: () => 0,
    openExtras() {},
    coarseKeys: () => new Set<string>(),
    coarseTile: () => Promise.reject(new Error('A place folder has no coarse tiles')),
    placeNames: () => Promise.resolve([]),
    onChange() {},
    async credits() {
      const lists = await Promise.all(
        extensions.flatMap((e) =>
          e.credits
            ? [
                fetch(new URL(`${e.mount}${e.credits}`, base)).then(async (r) =>
                  r.ok ? (((await r.json()) as { credits?: Credit[] }).credits ?? []) : [],
                ),
              ]
            : [],
        ),
      );
      return lists.flat();
    },
    register: (ext) => void extensions.push(ext),
    joined: () => true,
    lazy: false,
    grid: null,
    frame: null,
    stats: () => ({
      packs: 0,
      open: 0,
      opening: 0,
      archives: 0,
      error: null,
      requests: queue.stats(),
    }),
  };
}

/** The most a range read takes of a whole file a host answers with instead of the range: beyond
 * it the answer is cut off and the read fails (to be asked again), not downloaded. A pack's ground
 * archive is up to 300 MB: a host that ignores ranges (or a cache answering with a whole stored
 * file) would spend minutes of a link on one tile. */
export const WHOLE_FILE = { most: 4e6 };

/** A byte range of `url`: by a Range request (or the whole file from a host without ranges, if
 * small). */
function rangeReader(url: URL): RangeReader {
  return async (offset, length, signal) => {
    const response = await fetchOk(url, {
      headers: { Range: `bytes=${offset}-${offset + length - 1}` },
      signal,
    });
    if (response.status !== 206) {
      hostStats.wholeFile++;
      // (A host that gives no length is read as before.)
      const size = Number(response.headers.get('Content-Length'));
      if (size > WHOLE_FILE.most) {
        void response.body?.cancel();
        throw new HttpError(`${url.pathname}: ${response.status} without the range asked`, 503);
      }
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    hostStats.bytes += bytes.length;
    return response.status === 206 ? bytes : bytes.subarray(offset, offset + length);
  };
}

/** TASK-737: a byte range of `file` read as it arrives (tiles.ts `SpanRead`; a host without ranges
 * as `rangeReader`). */
const readSpan: SpanRead = async (file, offset, length, signal, progress) => {
  const url = new URL(file);
  const response = await fetchOk(url, {
    headers: { Range: `bytes=${offset}-${offset + length - 1}` },
    signal,
  });
  if (response.status !== 206 || !response.body) {
    if (response.status !== 206) hostStats.wholeFile++;
    const size = Number(response.headers.get('Content-Length'));
    if (response.status !== 206 && size > WHOLE_FILE.most) {
      void response.body?.cancel();
      throw new HttpError(`${url.pathname}: ${response.status} without the range asked`, 503);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    hostStats.bytes += bytes.length;
    return response.status === 206 ? bytes : bytes.subarray(offset, offset + length);
  }
  const out = new Uint8Array(length);
  const reader = response.body.getReader();
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (received + value.length > length) {
      void reader.cancel();
      throw new Error(`${url.pathname}: more bytes than the range asked`);
    }
    out.set(value, received);
    received += value.length;
    hostStats.bytes += value.length;
    progress(out, received);
  }
  if (received < length) throw new Error(`${url.pathname}: range cut short`);
  return out;
};
/** TASK-737: tiles of one archive within 16 kB of each other in it, waiting together, go as one
 * request of up to 4 MB (tiles.ts `Coalesce`): a view's tiles of a layer lie side by side in its
 * archive, and a request's round trip (some 0.1-0.3 s from the Worker) costs more than the bytes
 * between them. Those out of the camera's view do not go with those in it. */
const COALESCE: Coalesce = {
  read: readSpan,
  gap: 16384,
  within: OUT_OF_VIEW_M / 4,
  most: 4e6,
};

/** A pack's archives open in three groups, each within its own reach of the camera: the near
 * layers' (the near tiles, wanted within 2 km), the coarse stand-ins' (seen from far) and the rest
 * (the far and ground-grid layers). */
type Group = ArchiveGroup;
type OpenBundle = ReturnType<typeof decodeOpenBundle>;
const GROUPS: Group[] = ['near', 'detail', 'coarse'];

interface Pack {
  shard: TileKey;
  path: string;
  square: { minX: number; minY: number; maxX: number; maxY: number };
  file: Promise<PackFile> | null;
  state: Record<Group, 'closed' | 'opening' | 'open'>;
  /** Its distance from the camera's ground point at the last `want`. */
  d: number;
  /** TASK-726: whether it was in the camera's view at the last `want` (`setInView`). */
  seen: boolean;
  archives: Map<string, Promise<Archive>>;
  /** Its opening bundles' names (the release's `packs[].open`), and those read or reading. */
  open: Partial<Record<Group, string>>;
  bundles: Partial<Record<Group, Promise<OpenBundle | null>>>;
}

/** Packs whose files are asked for at once (a few kB each, in the one queue). */
const IN_FLIGHT = 8;

function releaseSource(
  base: string,
  release: ReleaseFile,
  frame: Frame,
  extensions: Extension[],
  options: SourceOptions,
): TileSource {
  const { grid, view } = release;
  const queue = createFetchQueue(REQUESTS, bytesFor, COALESCE);
  /** Each archive's file (TASK-737: its tiles' ranges merge by file). */
  const fileOf = new WeakMap<Archive, string>();
  const located = (url: URL) => (archive: Archive) => (fileOf.set(archive, url.href), archive);
  /** The ranges of an archive its pack's opening bundle holds (a few-kB layer's tiles). */
  const heldOf = new WeakMap<Archive, (offset: number, length: number) => Uint8Array | null>();
  /** A tile's bytes from its archive: a range the queue may merge with its neighbours' where its
   * directory is at hand, else read with the directory it needs. */
  const tileBytes = (
    archive: Archive,
    z: number,
    x: number,
    y: number,
    priority: () => number,
    size: number,
  ) => {
    const at = archive.locate(z, x, y);
    if (at === null) return Promise.resolve(null);
    const held = at && heldOf.get(archive)?.(at.offset, at.length);
    if (held) return Promise.resolve(held);
    if (at) return queue.runSpan(priority, { file: fileOf.get(archive)!, ...at });
    return queue.run(priority, (signal) => archive.tile(z, x, y, signal), size);
  };
  const everyLevel = new Set([
    COARSE_LAYER,
    ...(options.everyLevel ?? []),
    ...Object.keys(release.layers).filter((name) => release.layers[name]!.group === 'coarse'),
  ]);
  const groupOf = (layer: string): Group =>
    release.layers[layer]?.group ?? archiveGroup(layer, release.layers[layer]?.grid, everyLevel);
  const classOf = (layer: string) =>
    release.layers[layer]?.class ?? layerClass(layer, release.layers[layer]?.grid ?? 'ground');
  /** An archive's opening (its directory, a few kB) goes before its layer's tiles (and after a
   * lower class's); the coarse levels' (where the detailed levels show), the heights' and the
   * ground's go first of all, after the packs' files. */
  const openPriority = (layer: string, pack: { d: number; seen: boolean }) => {
    const cls = layer === COARSE_LAYER ? 0 : classOf(layer);
    // TASK-726: a pack out of view, after the view's tiles, as its own tiles are.
    if (!pack.seen) return OUT_OF_VIEW_M + CLASS_M[cls]! - 1000 + pack.d;
    return cls <= 1 ? -5e8 + cls * 1e7 + Math.min(pack.d, 9e6) : CLASS_M[cls]! - 1000 + pack.d;
  };
  const [fx, fy] = view.first;
  const listeners: (() => void)[] = [];
  /** Tells the listeners, at most every few tens of milliseconds (they index the manifests). */
  let notifying = false;
  const notify = () => {
    if (notifying) return;
    notifying = true;
    setTimeout(() => {
      notifying = false;
      for (const listener of listeners) listener();
    }, 30);
  };
  const packs: Pack[] = release.packs.map((p) => {
    const shard = parseKey(p.shard);
    return {
      shard,
      path: p.path,
      square: tileSquare(grid, shard.z, shard.x, shard.y),
      file: null,
      state: { near: 'closed', detail: 'closed', coarse: 'closed' },
      d: Infinity,
      seen: true,
      archives: new Map(),
      open: p.open ?? {},
      bundles: {},
    };
  });
  const complete = release.packs.every((p) => p.complete);
  const tileM = sizeAt(grid, view.zoom),
    farM = sizeAt(grid, 14);
  const has = (layer: string) => layer in release.layers;

  // The manifests, filled as packs open (the views keep these objects and read them again).
  type Entries = Record<string, Record<string, unknown>>;
  const manifest3d =
    has('3d') || has('far')
      ? {
          format: release.format,
          place: release.place,
          kinds: release.meshes.kinds,
          meshes: { near: release.meshes.near, far: release.meshes.far },
          origin: view.origin,
          tileM,
          farM,
          grid: { cols: view.cols, rows: view.rows },
          complete,
          heightRange: {} as { near?: [number, number]; far?: [number, number] },
          version: 0,
          near: {} as Entries,
          far: {} as Entries,
        }
      : null;
  const layerManifests = new Map<
    string,
    { tiles: Entries; version: number } & Record<string, unknown>
  >();
  for (const [name, layer] of Object.entries(release.layers))
    if (name !== '3d' && name !== 'far' && name !== COARSE_LAYER)
      layerManifests.set(name, {
        layer: name,
        grid: layer.grid,
        origin: view.origin,
        tileM: layer.grid === 'near' ? tileM : farM,
        complete,
        tiles: {},
        version: 0,
      });

  /** The view's first tile at `zoom` (as coarse as the view's or coarser). */
  const firstAt = (zoom: number) => [fx / 2 ** (view.zoom - zoom), fy / 2 ** (view.zoom - zoom)];
  /** A layer's global key, `x_y` (near) or `x-y`, as the view's grid keys it. */
  const relative = (key: string, near: boolean, zoom: number) => {
    const [x, y] = key.split(near ? '_' : '-').map(Number) as [number, number];
    const [ox, oy] = firstAt(zoom);
    return `${x - ox!}${near ? '_' : '-'}${y - oy!}`;
  };

  /** The coarse tiles known (`z/x/y`): the packs' L2 as they open, the join's L3 and L4 (and
   * its L2 tiles with their pictures of the ground, which it then serves instead of the packs'). */
  const coarse = new Set<string>();
  const inJoin = new Set<string>();
  let joinCoarse: Promise<Archive | null> = Promise.resolve(null);
  if (release.join.coarse) {
    const coarsePath = release.join.coarse.path;
    joinCoarse = queue
      .run(
        () => -5e8,
        () =>
          openArchive(rangeReader(new URL(coarsePath, base)), gunzip).then(
            located(new URL(coarsePath, base)),
          ),
        OPEN_BYTES,
      )
      .then((archive) => {
        for (const key of Object.keys((archive.metadata as ArchiveMeta).tiles)) {
          coarse.add(key);
          inJoin.add(key);
        }
        for (const listener of listeners) listener();
        return archive;
      });
    joinCoarse.catch((e: unknown) => (error = `coarse: ${String(e)}`));
  }
  /** The far layers derived into the join (`ReleaseFile.join.layers`), opened at once. A layer
   * only there (the tree clumps) joins its manifest a pack at a time, as the pack's archives of its
   * group open (`mergeJoin`), as if it were the pack's; the far layer's stays the packs' (its join
   * archive only stands in for their tiles' bytes). */
  const joinLayers = new Map<string, Promise<Archive | null>>();
  for (const [name, entry] of Object.entries(release.join.layers ?? {})) {
    const opened = queue.run(
      () => -5e8,
      () =>
        openArchive(rangeReader(new URL(entry.path, base)), gunzip).then(
          located(new URL(entry.path, base)),
        ),
      OPEN_BYTES,
    );
    joinLayers.set(
      name,
      opened.catch((e: unknown) => {
        error = `join ${name}: ${String(e)}`;
        return null;
      }),
    );
  }
  async function mergeJoin(pack: Pack, group: Group) {
    for (const [name, opened] of joinLayers) {
      if (name === 'far' || groupOf(name) !== group) continue;
      const archive = await opened;
      if (!archive) continue;
      const meta = archive.metadata as ArchiveMeta;
      const tiles: ArchiveMeta['tiles'] = {};
      for (const [key, entry] of Object.entries(meta.tiles)) {
        const [x, y] = key.split('-').map(Number) as [number, number];
        if (within({ z: meta.zoom, x, y }, pack.shard)) tiles[key] = entry;
      }
      merge(name, { ...meta, tiles });
      notify();
    }
  }
  /** The region's place names, read when first asked (some 100 kB gzipped for 3,900 names). */
  let placeNames: Promise<PlaceName[]> | null = null;
  const readPlaceNames = async () => {
    const file = release.join.placeNames;
    if (!file) return [];
    const gz = await queue.run(
      () => -5e8,
      () => bytesOf(new URL(file.path, base)),
    );
    return JSON.parse(new TextDecoder().decode(await gunzip(gz))) as PlaceName[];
  };

  function merge(name: string, meta: ArchiveMeta) {
    const near = meta.grid === 'near';
    if (name === COARSE_LAYER) {
      for (const key of Object.keys(meta.tiles)) {
        const [x, y] = key.split('-');
        coarse.add(`${meta.zoom}/${x}/${y}`);
      }
      return;
    }
    const layer = layerManifests.get(name);
    const owner = name === '3d' || name === 'far' ? manifest3d : layer;
    const into = name === '3d' ? manifest3d?.near : name === 'far' ? manifest3d?.far : layer?.tiles;
    if (!owner || !into) return;
    for (const [key, entry] of Object.entries(meta.tiles))
      into[relative(key, near, meta.zoom)] = entry;
    // TASK-584: the views index a manifest again only when its version moved.
    owner.version++;
    if (manifest3d && (name === '3d' || name === 'far')) {
      const which = name === '3d' ? 'near' : 'far';
      let [lo, hi] = manifest3d.heightRange[which] ?? [Infinity, -Infinity];
      for (const entry of Object.values(meta.tiles))
        if (entry.box)
          [lo, hi] = [Math.min(lo, entry.box.min[1]!), Math.max(hi, entry.box.max[1]!)];
      if (lo <= hi) manifest3d.heightRange[which] = [lo, hi];
    }
  }

  /** Where a pack's files and bundles wait: those in view first of all, those out of view after the
   * view's tiles (TASK-726: the view's packs before the neighbours'). */
  const packPriority = (pack: Pack) =>
    (pack.seen ? -1e9 : OUT_OF_VIEW_M - 2000) + Math.min(pack.d, 4e8);
  /** A pack's file (its archives' list), read once; a failed read is forgotten (`openPack`). */
  function packFile(pack: Pack) {
    return (pack.file ??= queue.run(
      () => packPriority(pack),
      () =>
        fetchOk(new URL(`${pack.path}pack.json`, base)).then((r) => r.json() as Promise<PackFile>),
      4096,
    ));
  }

  /** A group's archives of a pack (name → file): its bundle's (which holds every archive of the
   * group the host has), else its pack file's. */
  async function groupArchives(pack: Pack, group: Group) {
    // A pack with bundles has one for each group it hosts archives of: none, no archives.
    if (Object.keys(pack.open).length && !pack.open[group])
      return { bundle: null, list: [] as (readonly [string, string])[] };
    const bundle = await bundleOf(pack, group);
    if (bundle) return { bundle, list: [...bundle.archives].map(([n, e]) => [n, e.file] as const) };
    const file = await packFile(pack);
    const list = Object.entries(file.archives)
      .filter(([n]) => groupOf(n) === group)
      .map(([n, a]) => [n, a.file] as const);
    return { bundle, list };
  }

  async function openPack(pack: Pack, group: Group) {
    pack.state[group] = 'opening';
    try {
      // Its archives open in the queue's order, each layer's tiles known as its own opens (the
      // pack counts as open at once: its tiles wait for their archive).
      const { bundle, list } = await groupArchives(pack, group);
      for (const [name, file] of list)
        if (!pack.archives.has(name)) openOne(pack, name, file, bundle);
    } catch (e) {
      error = `pack ${pack.path}: ${String(e)}`;
      // Not kept: the next tile asked of it opens it again (`archiveOf`).
      pack.file = null;
    } finally {
      pack.state[group] = 'open';
      void mergeJoin(pack, group);
      // TASK-584: told with the others (every 30 ms at most), not once a pack's group: each time
      // the 3D view indexed its manifests again, some 2 s of the first load's main thread in all.
      notify();
      for (const resolve of waiters.splice(0)) resolve();
      pump();
    }
  }
  /** A pack's opening bundle for a group, read once (one request); null where the release has
   * none, or it failed (its archives then open by their own requests). */
  function bundleOf(pack: Pack, group: Group): Promise<OpenBundle | null> {
    const name = pack.open[group];
    if (!name) return Promise.resolve(null);
    return (pack.bundles[group] ??= queue
      .run(
        () => packPriority(pack) + 1,
        () =>
          fetchOk(new URL(`${pack.path}${name}`, base))
            .then((r) => r.arrayBuffer())
            .then((b) => decodeOpenBundle(new Uint8Array(b))),
        65536,
      )
      .catch((e: unknown) => {
        if (!(e instanceof Skipped)) error = `pack ${pack.path} ${name}: ${String(e)}`;
        delete pack.bundles[group];
        return null;
      }));
  }

  /** One archive of a pack, opening (from its group's bundle if read, else by its own requests);
   * one that fails is forgotten, so a later tile opens it again. */
  function openOne(pack: Pack, name: string, file: string, bundle: OpenBundle | null = null) {
    const url = new URL(`${pack.path}${file}`, base);
    const read = rangeReader(url);
    const archive = (
      bundle?.archives.has(name)
        ? openArchive(bundle.reader(name, read), gunzip).then((opened) => {
            heldOf.set(opened, (offset, length) => bundle.held(name, offset, length));
            return opened;
          })
        : queue.run(
            () => openPriority(name, pack),
            () => openArchive(read, gunzip),
            OPEN_BYTES,
          )
    ).then(located(url));
    pack.archives.set(name, archive);
    archive.then(
      (opened) => {
        merge(name, opened.metadata as ArchiveMeta);
        notify();
      },
      (e: unknown) => {
        if (!(e instanceof Skipped)) error = `pack ${pack.path} ${name}: ${String(e)}`;
        const permanent = e instanceof HttpError && e.permanent;
        if (!permanent && pack.archives.get(name) === archive) pack.archives.delete(name);
      },
    );
    return archive;
  }
  let error: string | null = null;
  const waiters: (() => void)[] = [];

  const wanted: Record<Group, Pack[]> = { near: [], detail: [], coarse: [] };
  /** TASK-726: whether a square is in the camera's view (the 3D view's, `setInView`). */
  let seen: (square: Bounds) => boolean = () => true;
  /** TASK-726: the extensions' files that wait for the view go once this resolves (`openExtras`). */
  let openExtras = () => {};
  const extrasOpen = new Promise<void>((resolve) => (openExtras = resolve));
  function pump() {
    for (const group of GROUPS) {
      let opening = packs.filter((p) => p.state[group] === 'opening').length;
      for (const pack of wanted[group]) {
        if (opening >= IN_FLIGHT) break;
        if (pack.state[group] !== 'closed') continue;
        opening++;
        void openPack(pack, group);
      }
    }
  }

  /** The open pack holding a tile, opened first if it is not (a tile asked for before its pack). */
  async function archiveOf(layer: string, t: TileKey) {
    const pack = packs.find((p) => within(t, p.shard));
    if (!pack) return null;
    const group = groupOf(layer);
    if (pack.state[group] === 'closed') void openPack(pack, group);
    while (pack.state[group] !== 'open')
      await new Promise<void>((resolve) => waiters.push(resolve));
    const open = pack.archives.get(layer);
    if (open) return await open;
    // A pack whose list failed: closed again, to be opened by the next ask (the loader's retry).
    const listed = await groupArchives(pack, group).catch(() => null);
    if (!listed) {
      pack.state[group] = 'closed';
      throw new Error(`pack ${pack.path}: not open`);
    }
    const file = listed.list.find(([n]) => n === layer)?.[1];
    if (!file) return null;
    return await (pack.archives.get(layer) ?? openOne(pack, layer, file, listed.bundle));
  }

  /** An extension's file in its join folder. */
  function extUrl(ext: Extension, rest: string) {
    const entry = joinEntry(release, ext.name);
    if (!entry) throw new HttpError(`${ext.mount}${rest}: the release has no ${ext.name}`, 404);
    return new URL(`${entry.path}${rest}`, base);
  }

  return {
    async json<T>(path: string) {
      const of = extensionOf(extensions, path);
      if (of) return (await (await fetchOk(extUrl(of.ext, of.rest))).json()) as T;
      if (path === '3d-manifest.json') return manifest3d as T | null;
      const layer = /^layers\/([^/]+)\/manifest\.json$/.exec(path)?.[1];
      return ((layer && layerManifests.get(layer)) ?? null) as T | null;
    },
    async bytes(path, priority = () => 0) {
      // An app's folder of the join: fetched at once, or in the queue by its class (Frankfurt's
      // airport hours as the near tiles, its trains' tiles as the far layers').
      const of = extensionOf(extensions, path);
      if (of) {
        const url = extUrl(of.ext, of.rest);
        const cls = of.ext.priorityClass;
        const after = of.ext.afterView ? AFTER_VIEW_M : 0;
        if (after) await extrasOpen;
        if (cls === undefined && !after) return bytesOf(url);
        return queue.run(
          () => after + (cls === undefined ? 0 : CLASS_M[cls]!) + priority(),
          (signal) => bytesOf(url, signal),
        );
      }
      const m = /^(?:(3d|far)|layers\/([^/]+))\/(\d+)[_-](\d+)\.bin\.gz$/.exec(path);
      if (!m) throw new Error(`${path}: not in a release`);
      const layer = m[1] ?? m[2]!;
      const i = Number(m[3]),
        j = Number(m[4]);
      const z = release.layers[layer]?.zoom;
      if (z === undefined) throw new Error(`${path}: no layer ${layer} in the release`);
      const [ox, oy] = firstAt(z);
      const t = { z, x: ox! + i, y: oy! + j };
      // A far layer derived into the join: its tile there, wherever it has one.
      const joined = await joinLayers.get(layer);
      const archive =
        joined && `${t.x}-${t.y}` in (joined.metadata as ArchiveMeta).tiles
          ? joined
          : await archiveOf(layer, t);
      const meta = archive?.metadata as ArchiveMeta | undefined;
      const size = meta ? sizeOf(meta, `${t.x}${meta.grid === 'near' ? '_' : '-'}${t.y}`) : 0;
      const bytes = archive && (await tileBytes(archive, t.z, t.x, t.y, priority, size));
      if (!bytes)
        throw new HttpError(`${path}: 404 (no tile ${t.z}/${t.x}/${t.y} in its pack)`, 404);
      return bytes;
    },
    reorder: () => queue.pump(),
    want(x, z, reachM, coarseReachM = reachM, nearReachM = reachM) {
      const d = (p: Pack) =>
        Math.hypot(
          Math.max(p.square.minX - x, 0, x - p.square.maxX),
          Math.max(p.square.minY - z, 0, z - p.square.maxY),
        );
      for (const p of packs) {
        p.d = d(p);
        p.seen = seen(p.square);
      }
      // TASK-726: those in view first (they open first), each set nearest first.
      const by = (reach: number) =>
        packs
          .filter((p) => p.d <= reach)
          .sort((a, b) => Number(b.seen) - Number(a.seen) || a.d - b.d);
      wanted.near = by(nearReachM);
      wanted.detail = by(reachM);
      wanted.coarse = by(coarseReachM);
      pump();
    },
    setInView(test) {
      seen = test;
    },
    openExtras,
    viewPacks() {
      let n = 0;
      for (const p of packs)
        if (p.seen && GROUPS.some((g) => p.state[g] !== 'open' && wanted[g].includes(p))) n++;
      return n;
    },
    coarseKeys: () => coarse,
    coarseErrors: () =>
      Object.fromEntries(
        Object.entries(release.join.coarse?.levels ?? {}).map(([z, l]) => [Number(z), l.errorM]),
      ),
    async coarseTile(z, x, y, priority = () => CLASS_M[5]!) {
      const joined = inJoin.has(`${z}/${x}/${y}`);
      const archive = joined ? await joinCoarse : await archiveOf(COARSE_LAYER, { z, x, y });
      const meta = archive?.metadata as ArchiveMeta | undefined;
      const size = meta ? sizeOf(meta, joined ? `${z}/${x}/${y}` : `${x}-${y}`) : 0;
      const bytes = archive && (await tileBytes(archive, z, x, y, priority, size));
      if (!bytes) throw new Error(`coarse ${z}/${x}/${y}: 404`);
      return bytes;
    },
    placeNames: () => (placeNames ??= readPlaceNames()),
    onChange(listener) {
      listeners.push(listener);
    },
    async credits() {
      if (release.credits?.length) return release.credits;
      const lists = await Promise.all(
        extensions.flatMap((e) =>
          e.credits && joinEntry(release, e.name)
            ? [
                fetchOk(extUrl(e, e.credits))
                  .then((r) => r.json() as Promise<{ credits?: Credit[] }>)
                  .then((file) => file.credits ?? []),
              ]
            : [],
        ),
      );
      return lists.flat();
    },
    register: (ext) => void extensions.push(ext),
    joined: (name) => !!joinEntry(release, name),
    lazy: true,
    grid,
    frame,
    stats: () => ({
      packs: packs.length,
      open: packs.filter((p) => p.state.detail === 'open').length,
      opening: packs.filter((p) => p.state.detail === 'opening').length,
      archives: packs.reduce((n, p) => n + p.archives.size, 0),
      error,
      requests: queue.stats(),
    }),
  };
}
