import type { GeoReference } from '../geo/projection';
import { gunzip } from './format';
import { parseKey, sizeAt, tileSquare, within, type GlobalGrid, type TileKey } from './grid';
import { COARSE_LAYER } from './coarse';
import { openArchive, type Archive } from './pmtiles';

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
 * before; `onChange` tells them when tiles were added.
 */

export const PACK_KIND = 'cityflows-pack';
export const RELEASE_KIND = 'cityflows-release';
/** 2: near blocks (z15), the view's zoom, coarse levels. */
export const RELEASE_VERSION = 2;

type GridKind = 'near' | 'far' | 'ground';

export interface PackFile {
  kind: typeof PACK_KIND;
  version: number;
  /** The tile files' format (format.ts `TILED_FORMAT_VERSION`). */
  format: number;
  /** Its shard, `z/x/y` (z10, or z11 when split). */
  shard: string;
  place: string;
  /** The local frame the tiles are in, and the global grid in it (grid.ts). */
  frame: GeoReference;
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
  frame: GeoReference;
  grid: GlobalGrid;
  builder: string;
  osm: { snapshot: string | null };
  terrain: boolean;
  /** Every pack's notices, each once. */
  credits?: Credit[];
  levels: number[];
  layers: Record<string, { grid: GridKind; zoom: number; level: number }>;
  /** What the 3D tiles' manifest names (as bench/tiles-build-3d.ts writes it). */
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
  packs: { shard: string; path: string; sha256: string; complete: boolean }[];
  join: {
    traffic: { path: string; sha256: string; files: number } | null;
    /** The coarse stand-ins over the packs (L3 z10, L4 z8: coarse.ts), one archive. */
    coarse?: { path: string; sha256: string; tiles: number } | null;
  };
}

/** The archive's metadata, as bench/tiles-pack.ts writes it. */
interface ArchiveMeta {
  layer: string;
  grid: GridKind;
  zoom: number;
  tiles: Record<string, Record<string, unknown> & { box?: { min: number[]; max: number[] } }>;
}

export interface TileSource {
  /** A JSON file of the folder layout, or null where there is none. */
  json<T>(path: string): Promise<T | null>;
  /** A file of the folder layout (gzipped tiles as stored). */
  bytes(path: string): Promise<Uint8Array>;
  /** Large regions: opens the packs within `reachM` of (`x`, `z`), nearest first, and their coarse
   * stand-ins within `coarseReachM`. */
  want(x: number, z: number, reachM: number, coarseReachM?: number): void;
  /** The coarse tiles known (`z/x/y`; coarse.ts), filled in as packs open (none in a folder). */
  coarseKeys(): ReadonlySet<string>;
  /** A coarse tile's file (gzipped, a layer tile: coarse.ts `coarseTile` reads it). */
  coarseTile(z: number, x: number, y: number): Promise<Uint8Array>;
  /** Tells `listener` whenever the manifests gained tiles. */
  onChange(listener: () => void): void;
  /** The notices the data ask for: a release's, or the place folder's traffic manifest's. */
  credits(): Promise<Credit[]>;
  /** Whether the manifests fill in as packs open (a release). */
  readonly lazy: boolean;
  /** A release's global grid in its frame (none for a place's folder). */
  readonly grid: GlobalGrid | null;
  /** A release's local frame (none for a place's folder). */
  readonly frame: GeoReference | null;
  /** Whether it has traffic (a place's folder always has; a release may not). */
  readonly traffic: boolean;
  /** Packs open, and wanted or opening. */
  stats(): {
    packs: number;
    open: number;
    opening: number;
    archives: number;
    error: string | null;
  };
}

async function fetchOk(url: URL, init?: RequestInit) {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`${url.pathname}: ${response.status}`);
  return response;
}

/** The tile host at `base`: a release if it has `current.json`, else a place's folder. */
export async function openSource(base: string): Promise<TileSource> {
  const current = await fetch(new URL('current.json', base), { cache: 'no-cache' })
    .then((r) => (r.ok ? (r.json() as Promise<{ release: string }>) : null))
    .catch(() => null);
  if (!current) return folderSource(base);
  const url = new URL(current.release, base);
  const release = (await (await fetchOk(url)).json()) as ReleaseFile;
  if (release.kind !== RELEASE_KIND || release.version !== RELEASE_VERSION)
    throw new Error(`${current.release}: not a release this page reads`);
  return releaseSource(base, release);
}

function folderSource(base: string): TileSource {
  return {
    async json<T>(path: string) {
      const r = await fetch(new URL(path, base));
      return r.ok ? ((await r.json()) as T) : null;
    },
    async bytes(path) {
      return new Uint8Array(await (await fetchOk(new URL(path, base))).arrayBuffer());
    },
    want() {},
    coarseKeys: () => new Set<string>(),
    coarseTile: () => Promise.reject(new Error('A place folder has no coarse tiles')),
    onChange() {},
    async credits() {
      const r = await fetch(new URL('manifest.json', base));
      return r.ok ? (((await r.json()) as { credits?: Credit[] }).credits ?? []) : [];
    },
    lazy: false,
    grid: null,
    frame: null,
    traffic: true,
    stats: () => ({ packs: 0, open: 0, opening: 0, archives: 0, error: null }),
  };
}

/** A byte range of `url`: by a Range request (or the whole file from a host without ranges). */
function rangeReader(url: URL) {
  return async (offset: number, length: number) => {
    const response = await fetchOk(url, {
      headers: { Range: `bytes=${offset}-${offset + length - 1}` },
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    return response.status === 206 ? bytes : bytes.subarray(offset, offset + length);
  };
}

/** A pack's archives open in two groups: the coarse stand-ins (seen from far) and the rest. */
type Group = 'detail' | 'coarse';
const groupOf = (layer: string): Group => (layer === COARSE_LAYER ? 'coarse' : 'detail');

interface Pack {
  shard: TileKey;
  path: string;
  square: { minX: number; minY: number; maxX: number; maxY: number };
  file: Promise<PackFile> | null;
  state: Record<Group, 'closed' | 'opening' | 'open'>;
  archives: Map<string, Promise<Archive>>;
}

const IN_FLIGHT = 2;

function releaseSource(base: string, release: ReleaseFile): TileSource {
  const { grid, view } = release;
  const [fx, fy] = view.first;
  const listeners: (() => void)[] = [];
  const packs: Pack[] = release.packs.map((p) => {
    const shard = parseKey(p.shard);
    return {
      shard,
      path: p.path,
      square: tileSquare(grid, shard.z, shard.x, shard.y),
      file: null,
      state: { detail: 'closed', coarse: 'closed' },
      archives: new Map(),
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
          near: {} as Entries,
          far: {} as Entries,
        }
      : null;
  const layerManifests = new Map<string, { tiles: Entries } & Record<string, unknown>>();
  for (const [name, layer] of Object.entries(release.layers))
    if (name !== '3d' && name !== 'far' && name !== COARSE_LAYER)
      layerManifests.set(name, {
        layer: name,
        grid: layer.grid,
        origin: view.origin,
        tileM: layer.grid === 'near' ? tileM : farM,
        complete,
        tiles: {},
      });

  /** The view's first tile at `zoom` (as coarse as the view's or coarser). */
  const firstAt = (zoom: number) => [fx / 2 ** (view.zoom - zoom), fy / 2 ** (view.zoom - zoom)];
  /** A layer's global key, `x_y` (near) or `x-y`, as the view's grid keys it. */
  const relative = (key: string, near: boolean, zoom: number) => {
    const [x, y] = key.split(near ? '_' : '-').map(Number) as [number, number];
    const [ox, oy] = firstAt(zoom);
    return `${x - ox!}${near ? '_' : '-'}${y - oy!}`;
  };

  /** The coarse tiles known (`z/x/y`): the packs' L2 as they open, the join's L3 and L4. */
  const coarse = new Set<string>();
  let joinCoarse: Promise<Archive | null> = Promise.resolve(null);
  if (release.join.coarse) {
    joinCoarse = openArchive(rangeReader(new URL(release.join.coarse.path, base)), gunzip).then(
      (archive) => {
        for (const key of Object.keys((archive.metadata as ArchiveMeta).tiles)) coarse.add(key);
        for (const listener of listeners) listener();
        return archive;
      },
    );
    joinCoarse.catch((e: unknown) => (error = `coarse: ${String(e)}`));
  }

  function merge(name: string, meta: ArchiveMeta) {
    const near = meta.grid === 'near';
    if (name === COARSE_LAYER) {
      for (const key of Object.keys(meta.tiles)) {
        const [x, y] = key.split('-');
        coarse.add(`${meta.zoom}/${x}/${y}`);
      }
      return;
    }
    const into =
      name === '3d'
        ? manifest3d!.near
        : name === 'far'
          ? manifest3d!.far
          : layerManifests.get(name)?.tiles;
    if (!into) return;
    for (const [key, entry] of Object.entries(meta.tiles))
      into[relative(key, near, meta.zoom)] = entry;
    if (manifest3d && (name === '3d' || name === 'far')) {
      const which = name === '3d' ? 'near' : 'far';
      let [lo, hi] = manifest3d.heightRange[which] ?? [Infinity, -Infinity];
      for (const entry of Object.values(meta.tiles))
        if (entry.box)
          [lo, hi] = [Math.min(lo, entry.box.min[1]!), Math.max(hi, entry.box.max[1]!)];
      if (lo <= hi) manifest3d.heightRange[which] = [lo, hi];
    }
  }

  async function openPack(pack: Pack, group: Group) {
    pack.state[group] = 'opening';
    try {
      pack.file ??= fetchOk(new URL(`${pack.path}pack.json`, base)).then(
        (r) => r.json() as Promise<PackFile>,
      );
      const file = await pack.file;
      await Promise.all(
        Object.entries(file.archives).map(async ([name, a]) => {
          if (groupOf(name) !== group) return;
          const archive = openArchive(rangeReader(new URL(`${pack.path}${a.file}`, base)), gunzip);
          pack.archives.set(name, archive);
          merge(name, (await archive).metadata as ArchiveMeta);
        }),
      );
    } catch (e) {
      error = `pack ${pack.path}: ${String(e)}`;
    } finally {
      pack.state[group] = 'open';
      for (const listener of listeners) listener();
      for (const resolve of waiters.splice(0)) resolve();
      pump();
    }
  }
  let error: string | null = null;
  const waiters: (() => void)[] = [];

  const wanted: Record<Group, Pack[]> = { detail: [], coarse: [] };
  function pump() {
    for (const group of ['detail', 'coarse'] as const) {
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
    return (await pack.archives.get(layer)) ?? null;
  }

  function trafficUrl(path: string) {
    const traffic = release.join.traffic;
    if (!traffic) throw new Error(`${path}: the release has no traffic`);
    return new URL(`${traffic.path}${path}`, base);
  }

  const isTraffic = (path: string) =>
    path === 'manifest.json' ||
    path === 'core.bin.gz' ||
    path.startsWith('map/') ||
    path.startsWith('cells/');

  return {
    async json<T>(path: string) {
      if (isTraffic(path)) return (await (await fetchOk(trafficUrl(path))).json()) as T;
      if (path === '3d-manifest.json') return manifest3d as T | null;
      const layer = /^layers\/([^/]+)\/manifest\.json$/.exec(path)?.[1];
      return ((layer && layerManifests.get(layer)) ?? null) as T | null;
    },
    async bytes(path) {
      if (isTraffic(path))
        return new Uint8Array(await (await fetchOk(trafficUrl(path))).arrayBuffer());
      const m = /^(?:(3d|far)|layers\/([^/]+))\/(\d+)[_-](\d+)\.bin\.gz$/.exec(path);
      if (!m) throw new Error(`${path}: not in a release`);
      const layer = m[1] ?? m[2]!;
      const i = Number(m[3]),
        j = Number(m[4]);
      const z = release.layers[layer]?.zoom;
      if (z === undefined) throw new Error(`${path}: no layer ${layer} in the release`);
      const [ox, oy] = firstAt(z);
      const t = { z, x: ox! + i, y: oy! + j };
      const archive = await archiveOf(layer, t);
      const bytes = archive && (await archive.tile(t.z, t.x, t.y));
      if (!bytes) throw new Error(`${path}: 404 (no tile ${t.z}/${t.x}/${t.y} in its pack)`);
      return bytes;
    },
    want(x, z, reachM, coarseReachM = reachM) {
      const d = (p: Pack) =>
        Math.hypot(
          Math.max(p.square.minX - x, 0, x - p.square.maxX),
          Math.max(p.square.minY - z, 0, z - p.square.maxY),
        );
      const by = (reach: number) => packs.filter((p) => d(p) <= reach).sort((a, b) => d(a) - d(b));
      wanted.detail = by(reachM);
      wanted.coarse = by(coarseReachM);
      pump();
    },
    coarseKeys: () => coarse,
    async coarseTile(z, x, y) {
      const archive = z === 12 ? await archiveOf(COARSE_LAYER, { z, x, y }) : await joinCoarse;
      const bytes = archive && (await archive.tile(z, x, y));
      if (!bytes) throw new Error(`coarse ${z}/${x}/${y}: 404`);
      return bytes;
    },
    onChange(listener) {
      listeners.push(listener);
    },
    async credits() {
      if (release.credits?.length) return release.credits;
      if (!release.join.traffic) return [];
      const manifest = (await (await fetchOk(trafficUrl('manifest.json'))).json()) as {
        credits?: Credit[];
      };
      return manifest.credits ?? [];
    },
    lazy: true,
    grid,
    frame: release.frame,
    traffic: !!release.join.traffic,
    stats: () => ({
      packs: packs.length,
      open: packs.filter((p) => p.state.detail === 'open').length,
      opening: packs.filter((p) => p.state.detail === 'opening').length,
      archives: packs.reduce((n, p) => n + p.archives.size, 0),
      error,
    }),
  };
}
