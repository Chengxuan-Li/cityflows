import {
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { gunzipSync, gzipSync } from 'node:zlib';
import { localToLonLat } from '../src/geo/projection';
import type { Tree } from '../src/render/vegetation';
import {
  addRoofFaces,
  farRoofAttributes,
  FAR_ROOFS_VERSION,
  roofFaces,
} from '../src/tiled/far-roofs';
import { gunzip } from '../src/tiled/format';
import {
  decodeTile3d,
  encodeTile3d,
  FAR3D_KIND,
  type MeshSource,
  type PlainMesh,
} from '../src/tiled/geometry3d';
import { parseKey, sizeAt, tileSquare } from '../src/tiled/grid';
import { clumpsOf, packClumps } from '../src/tiled/layers/clumps/build';
import { CLUMPS_LAYER, CLUMPS_VERSION } from '../src/tiled/layers/clumps/pack';
import { decodeLayerTile, encodeLayerTile } from '../src/tiled/layers/format';
import { tileTrees } from '../src/tiled/layers/vegetation/view';
import { openArchive, writeArchive, type Archive, type ArchiveTile } from '../src/tiled/pmtiles';
import type { PackFile } from '../src/tiled/release';
import { sha256 } from './tiles-pool';

// Large regions (docs/decisions/2026-12-20-large-regions-plan.md, "Far tier: tree clumps and roof
// colours"): far layers derived from a release's built tiles, in its packs, with no unit build.
// bench/tiles-pack.ts `--far-derive` runs it before the release, for each pack of
// <root>/packs/latest.json:
// - `clumps`: the far (z14) tiles of tree clumps (layer `vegetation-far`, src/tiled/layers/clumps)
//   from the trees of its near `vegetation-lite` tiles;
// - `roofs`: its far tiles again, each far building given the colour and finish of the roof the
//   near tier draws over it (src/tiled/far-roofs.ts), from its near `3d` and `roofs` tiles.
// A pack that gains or changes an archive is written as a new pack (pack.json names it by its
// hash): its other files hard-linked from the old one (never written to: a changed archive is a new
// file), its old opening bundles left out (the release writes them anew with --open-bundles). An
// archive derived by this version from the same source archives is left as it is.
//
// The tiles are made on worker threads, a far tile's near tiles read from the pack's archives by
// each worker, in small batches taken from one queue as each worker finishes its last (continuous
// batching: the packs differ some hundredfold in trees and buildings).

export type FarDerived = 'clumps' | 'roofs';
/** Far tiles a batch. */
const BATCH = 6;

interface Job {
  pack: number;
  kind: FarDerived;
  dir: string;
  /** The pack's archives' files, by layer. */
  files: Record<string, string>;
  grid: PackFile['grid'];
  /** Far tiles (z14 x, y). */
  tiles: [number, number][];
}
interface Made {
  x: number;
  y: number;
  data: Uint8Array;
  /** Its entry in the archive's metadata. */
  entry: Record<string, unknown>;
  /** Counts for the log: trees and clumps, or buildings and those roofed. */
  counts: [number, number];
}

const gzip = (bytes: Uint8Array) => new Uint8Array(gzipSync(bytes, { level: 9 }));

/** An archive read by ranges, its file open until `close`. */
async function openRanged(file: string) {
  const fd = openSync(file, 'r');
  const archive = await openArchive(async (offset, length) => {
    const out = new Uint8Array(length);
    const n = readSync(fd, out, 0, length, offset);
    return out.subarray(0, n);
  }, gunzip);
  return { archive, close: () => closeSync(fd) };
}

/** A far tile's clumps from its four near tiles (null with none). */
async function clumpTile(
  source: Archive,
  grid: PackFile['grid'],
  x: number,
  y: number,
): Promise<Made | null> {
  const trees: Tree[] = [];
  const over: number[] = [];
  const nearM = sizeAt(grid, 15);
  for (let j = 0; j < 2; j++)
    for (let i = 0; i < 2; i++) {
      const gz = await source.tile(15, 2 * x + i, 2 * y + j);
      if (!gz) continue;
      const tile = decodeLayerTile(new Uint8Array(gunzipSync(gz)));
      tile.tileM = nearM;
      // On a zero terrain the ground a tree stands on is its height over the terrain's.
      for (const name of ['trees', 'groves'] as const) {
        const set = tileTrees(tile, name, () => 0);
        if (!set) continue;
        for (const t of set.trees) {
          trees.push(t);
          over.push(set.groundAt(t.pos));
        }
      }
    }
  const square = tileSquare(grid, 14, x, y);
  const origin = { x: square.minX, z: square.minY };
  const size = sizeAt(grid, 14);
  const clumps = clumpsOf(trees, (i) => over[i]!, origin, size);
  if (!clumps.length) return null;
  const encoded = encodeLayerTile(CLUMPS_LAYER, `${x}-${y}`, origin, {
    instances: { clumps: packClumps(clumps, origin, size) },
  })!;
  const data = gzip(encoded.bytes);
  return {
    x,
    y,
    data,
    entry: { bytes: data.length, raw: encoded.bytes.length, instances: clumps.length },
    counts: [trees.length, clumps.length],
  };
}

/** A far tile with its buildings' roofs (far-roofs.ts) from its four near blocks' `3d` and
 * `roofs` tiles (one without buildings as it was, its entry kept). */
async function roofTile(
  far: Archive,
  near: Archive,
  roofs: Archive | null,
  x: number,
  y: number,
): Promise<Made | null> {
  const gz = (await far.tile(14, x, y))!;
  const tile = decodeTile3d(new Uint8Array(gunzipSync(gz)));
  const buildings = tile.meshes.farBuildings;
  if (!buildings) return { x, y, data: gz, entry: {}, counts: [0, 0] };
  const faces = roofFaces();
  for (let j = 0; j < 2; j++)
    for (let i = 0; i < 2; i++) {
      const n = await near.tile(15, 2 * x + i, 2 * y + j);
      if (n) {
        const t = decodeTile3d(new Uint8Array(gunzipSync(n)));
        if (t.meshes.detailedBuildings)
          addRoofFaces(t.meshes.detailedBuildings, t.meta.origin, faces);
      }
      const r = await roofs?.tile(15, 2 * x + i, 2 * y + j);
      if (r) {
        const t = decodeLayerTile(new Uint8Array(gunzipSync(r)));
        if (t.meshes.roofs) addRoofFaces(t.meshes.roofs, t.origin, faces);
      }
    }
  const { roof, colour, buildings: count, roofed } = farRoofAttributes(buildings, faces);
  const meshes: Record<string, PlainMesh> = { ...tile.meshes };
  meshes.farBuildings = {
    index: buildings.index,
    attributes: {
      ...buildings.attributes,
      farRoof: { array: roof, itemSize: 4, normalized: false },
      farRoofColour: { array: colour, itemSize: 4, normalized: true },
    },
  };
  // The positions as stored are from the tile's corner: back in the world (exactly, in Float64)
  // for the encoder, which takes the corner off again.
  const world = (m: PlainMesh): MeshSource => {
    const p = m.attributes.position!.array;
    const out = new Float64Array(p.length);
    for (let k = 0; k < p.length; k += 3) {
      out[k] = p[k]! + tile.meta.origin.x;
      out[k + 1] = p[k + 1]!;
      out[k + 2] = p[k + 2]! + tile.meta.origin.z;
    }
    return {
      attributes: { ...m.attributes, position: { array: out, itemSize: 3, normalized: false } },
      index: { array: m.index },
    };
  };
  const encoded = encodeTile3d(
    FAR3D_KIND,
    tile.meta.tile,
    tile.meta.origin,
    Object.fromEntries(Object.entries(meshes).map(([k, m]) => [k, world(m)])),
  );
  const data = gzip(encoded.bytes);
  return {
    x,
    y,
    data,
    entry: { bytes: data.length, raw: encoded.bytes.length },
    counts: [count, roofed],
  };
}

/** Runs `jobs` on `threads` worker threads, each taking the next job as it finishes its last;
 * `done(job, made)` as each finishes. */
async function runPool(
  jobs: Job[],
  threads: number,
  done: (job: Job, made: Made[]) => void,
): Promise<void> {
  let next = 0;
  const thread = () =>
    new Promise<void>((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { kind: 'far-derive' } });
      const take = () => {
        if (next >= jobs.length) {
          void worker.terminate().then(() => resolve());
          return;
        }
        const job = jobs[next++]!;
        worker.once('message', (made: Made[]) => {
          done(job, made);
          take();
        });
        worker.postMessage(job);
      };
      worker.once('error', reject);
      take();
    });
  await Promise.all(Array.from({ length: Math.min(threads, jobs.length) }, thread));
}

/** What a derived archive is made from: its sources' hashes, and the derivation's version. */
interface Derivation {
  version: number;
  from: string[];
}

/** Each kind's layer, the layers it reads, its version, and its far tiles in a pack. */
const KINDS: Record<
  FarDerived,
  { layer: string; sources: string[]; version: number; tiles(archive: Archive): [number, number][] }
> = {
  clumps: {
    layer: CLUMPS_LAYER,
    sources: ['vegetation-lite'],
    version: CLUMPS_VERSION,
    // Every far tile over a near tile with trees.
    tiles(lite) {
      const far = new Set<string>();
      for (const key of Object.keys((lite.metadata as { tiles: object }).tiles)) {
        const [x, y] = key.split('_').map(Number) as [number, number];
        far.add(`${x >> 1}-${y >> 1}`);
      }
      return [...far].map((k) => k.split('-').map(Number) as [number, number]);
    },
  },
  roofs: {
    layer: 'far',
    sources: ['far', '3d', 'roofs'],
    version: FAR_ROOFS_VERSION,
    tiles: (far) =>
      Object.keys((far.metadata as { tiles: object }).tiles).map(
        (k) => k.split('-').map(Number) as [number, number],
      ),
  },
};

interface PackState {
  shard: string;
  path: string;
  file: PackFile;
  jobs: number;
  /** Per kind derived here: what from, the tiles made, and the archive's old metadata (the far
   * layer's tiles kept where they have no buildings). */
  kinds: Map<FarDerived, { from: Derivation; made: Made[]; old: Archive | null }>;
  t0: number;
}

/**
 * Derives `kinds` into the packs of `root` (packs/latest.json) where they are missing or were
 * derived from other sources or by another version (all with `force`), on `threads` worker
 * threads. Returns the new pack folder of each shard whose pack changed (for latest.json).
 */
export async function deriveFarLayers(
  root: string,
  kinds: readonly FarDerived[],
  options: { threads?: number; force?: boolean } = {},
): Promise<Record<string, string>> {
  const threads = options.threads ?? Math.max(1, Math.min(32, availableParallelism() >> 2));
  const latest = JSON.parse(readFileSync(`${root}/packs/latest.json`, 'utf8')) as Record<
    string,
    string
  >;
  const t0 = performance.now();
  const states: PackState[] = [];
  const jobs: Job[] = [];
  const metadataOf = async (path: string) => {
    const opened = await openRanged(path);
    opened.close();
    return opened.archive;
  };
  for (const [shard, path] of Object.entries(latest).sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const file = JSON.parse(readFileSync(`${root}/${path}/pack.json`, 'utf8')) as PackFile;
    const state: PackState = {
      shard,
      path,
      file,
      jobs: 0,
      kinds: new Map(),
      t0: performance.now(),
    };
    for (const kind of kinds) {
      const { layer, sources, version } = KINDS[kind];
      const missing = sources.filter((s) => !file.archives[s] && s !== 'roofs');
      if (missing.length)
        throw new Error(`${path}: no ${missing.join(', ')} archive to derive the far ${kind} from`);
      // A source derived here (the far layer's roofs) counts by its own sources.
      const from: Derivation = {
        version,
        from: sources
          .filter((s) => s !== layer && file.archives[s])
          .map((s) => file.archives[s]!.sha256),
      };
      const have = file.archives[layer];
      const old = have ? await metadataOf(`${root}/${path}/${have.file}`) : null;
      const derived = (old?.metadata as { derived?: Derivation } | undefined)?.derived;
      if (!options.force && derived && JSON.stringify(derived) === JSON.stringify(from)) continue;
      const read = kind === 'clumps' ? file.archives['vegetation-lite']! : file.archives.far!;
      const tiles = KINDS[kind]
        .tiles(await metadataOf(`${root}/${path}/${read.file}`))
        .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
      state.kinds.set(kind, { from, made: [], old });
      const files = Object.fromEntries(Object.entries(file.archives).map(([n, a]) => [n, a.file]));
      for (let k = 0; k < tiles.length; k += BATCH) {
        jobs.push({
          pack: states.length,
          kind,
          dir: `${root}/${path}`,
          files,
          grid: file.grid,
          tiles: tiles.slice(k, k + BATCH),
        });
        state.jobs++;
      }
    }
    if (state.jobs) states.push(state);
  }
  console.info(
    `far derive (${kinds.join(', ')}): ${states.length} of ${Object.keys(latest).length} packs, ${jobs.length} batches on ${threads} threads`,
  );
  const moved: Record<string, string> = {};
  const totals = Object.fromEntries(kinds.map((k) => [k, { a: 0, b: 0, bytes: 0 }]));
  await runPool(jobs, threads, (job, made) => {
    const state = states[job.pack]!;
    state.kinds.get(job.kind)!.made.push(...made);
    if (--state.jobs > 0) return;
    const written = writePack(root, state);
    moved[state.shard] = written.path;
    const parts: string[] = [];
    for (const [kind, { made: all }] of state.kinds) {
      const t = totals[kind]!;
      for (const m of all) [t.a, t.b] = [t.a + m.counts[0], t.b + m.counts[1]];
      t.bytes += written.bytes[kind]!;
      parts.push(`${kind} ${all.length} tiles ${(written.bytes[kind]! / 1e6).toFixed(2)} MB`);
    }
    console.info(
      `far derive ${state.shard}: ${parts.join(', ')}, in ${((performance.now() - state.t0) / 1000).toFixed(1)} s -> ${written.path}`,
    );
  });
  for (const [kind, t] of Object.entries(totals))
    console.info(
      kind === 'clumps'
        ? `far clumps: ${t.a} trees in ${t.b} clumps, ${(t.bytes / 1e6).toFixed(1)} MB`
        : `far roofs: ${t.b} of ${t.a} far buildings roofed, far archives ${(t.bytes / 1e6).toFixed(1)} MB`,
    );
  console.info(
    `far derive: ${Object.keys(moved).length} packs in ${((performance.now() - t0) / 1000).toFixed(1)} s`,
  );
  return moved;
}

/** The pack of `state` with its derived archives: a new folder named by its pack.json's hash. */
function writePack(root: string, state: PackState) {
  const { file } = state;
  const shard = parseKey(file.shard);
  const square = tileSquare(file.grid, shard.z, shard.x, shard.y);
  const sw = localToLonLat(file.frame, { x: square.minX, y: square.maxY }),
    ne = localToLonLat(file.frame, { x: square.maxX, y: square.minY });
  const archives = { ...file.archives };
  const written = new Map<string, Uint8Array>();
  const bytesOf: Partial<Record<FarDerived, number>> = {};
  for (const [kind, { from, made, old }] of state.kinds) {
    const layer = KINDS[kind].layer;
    const tiles: ArchiveTile[] = [];
    const entries: Record<string, unknown> = {};
    const oldTiles = (
      old?.metadata as { tiles?: Record<string, Record<string, unknown>> } | undefined
    )?.tiles;
    for (const m of made) {
      tiles.push({ z: 14, x: m.x, y: m.y, data: m.data });
      const key = `${m.x}-${m.y}`;
      entries[key] = kind === 'roofs' ? { ...oldTiles![key], ...m.entry } : m.entry;
    }
    tiles.sort((a, b) => a.y - b.y || a.x - b.x);
    const bytes = writeArchive(
      tiles,
      {
        ...(kind === 'roofs' ? (old!.metadata as object) : {}),
        layer,
        grid: 'far',
        zoom: 14,
        level: 1,
        tiles: entries,
        derived: from,
      },
      gzip,
      [sw.lon, sw.lat, ne.lon, ne.lat],
    );
    const name = `${layer}.pmtiles`;
    written.set(name, bytes);
    bytesOf[kind] = bytes.length;
    archives[layer] = {
      file: name,
      grid: 'far',
      zoom: 14,
      level: 1,
      tiles: tiles.length,
      missing: file.archives[layer]?.missing ?? 0,
      bytes: bytes.length,
      tileBytes: tiles.reduce((n, t) => n + t.data.length, 0),
      sha256: sha256(bytes),
    };
  }
  const packFile: PackFile = { ...file, archives };
  const old = `${root}/${state.path}`;
  const tmp = `${root}/packs/.tmp-derive-${file.shard.replaceAll('/', '-')}`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  for (const f of readdirSync(old))
    if (f !== 'pack.json' && !written.has(f) && !f.startsWith('open-'))
      linkSync(`${old}/${f}`, `${tmp}/${f}`);
  for (const [name, bytes] of written) writeFileSync(`${tmp}/${name}`, bytes);
  const json = JSON.stringify(packFile, null, 1);
  writeFileSync(`${tmp}/pack.json`, json);
  const path = `packs/${file.shard.replaceAll('/', '-')}.${sha256(json).slice(0, 16)}`;
  if (existsSync(`${root}/${path}`)) rmSync(tmp, { recursive: true, force: true });
  else renameSync(tmp, `${root}/${path}`);
  return { path, bytes: bytesOf };
}

if (!isMainThread && (workerData as { kind?: string } | null)?.kind === 'far-derive') {
  // The archives of the last job's pack, kept while the jobs are of that pack.
  let open: { dir: string; archives: Map<string, Awaited<ReturnType<typeof openRanged>>> } | null =
    null;
  const archive = async (job: Job, layer: string) => {
    if (open?.dir !== job.dir) {
      for (const a of open?.archives.values() ?? []) a.close();
      open = { dir: job.dir, archives: new Map() };
    }
    const file = job.files[layer];
    if (!file) return null;
    let a = open.archives.get(layer);
    if (!a) open.archives.set(layer, (a = await openRanged(`${job.dir}/${file}`)));
    return a.archive;
  };
  parentPort!.on('message', (job: Job) => {
    void (async () => {
      const made: Made[] = [];
      for (const [x, y] of job.tiles) {
        const m =
          job.kind === 'clumps'
            ? await clumpTile((await archive(job, 'vegetation-lite'))!, job.grid, x, y)
            : await roofTile(
                (await archive(job, 'far'))!,
                (await archive(job, '3d'))!,
                await archive(job, 'roofs'),
                x,
                y,
              );
        if (m) made.push(m);
      }
      parentPort!.postMessage(made);
    })();
  });
}
