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
import { gunzip } from '../src/tiled/format';
import { parseKey, sizeAt, tileSquare } from '../src/tiled/grid';
import { clumpsOf, packClumps } from '../src/tiled/layers/clumps/build';
import { CLUMPS_LAYER, CLUMPS_VERSION } from '../src/tiled/layers/clumps/pack';
import { decodeLayerTile, encodeLayerTile } from '../src/tiled/layers/format';
import { tileTrees } from '../src/tiled/layers/vegetation/view';
import { openArchive, writeArchive, type Archive, type ArchiveTile } from '../src/tiled/pmtiles';
import type { PackFile } from '../src/tiled/release';
import { sha256 } from './tiles-pool';

// Large regions (docs/decisions/2026-12-20-large-regions-plan.md, "Far tier: tree clumps"): far
// layers derived from a release's built tiles, in its packs, with no unit build. bench/tiles-pack.ts
// `--far-clumps` runs it before the release: for each pack of <root>/packs/latest.json, the far
// (z14) tiles of tree clumps (layer `vegetation-far`, src/tiled/layers/clumps) from the trees of
// its near `vegetation-lite` tiles. A pack that gains or changes an archive is written as a new
// pack (pack.json names it by its hash): its other files hard-linked from the old one, its old
// opening bundles left out (the release writes them anew with --open-bundles). A pack whose
// archive was derived by this version from the same source archive is left as it is.
//
// The tiles are made on worker threads, a far tile's four near tiles read from the source archive
// by each worker, in small batches taken from one queue as each worker finishes its last
// (continuous batching: the packs' woods differ some hundredfold in trees).

const SOURCE = 'vegetation-lite';
/** Far tiles a batch. */
const BATCH = 6;

interface Job {
  pack: number;
  dir: string;
  file: string;
  grid: PackFile['grid'];
  /** Far tiles (z14 x, y). */
  tiles: [number, number][];
}
interface Made {
  x: number;
  y: number;
  data: Uint8Array;
  raw: number;
  clumps: number;
  trees: number;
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
  return {
    x,
    y,
    data: gzip(encoded.bytes),
    raw: encoded.bytes.length,
    clumps: clumps.length,
    trees: trees.length,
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

interface PackState {
  shard: string;
  path: string;
  file: PackFile;
  from: string;
  jobs: number;
  made: Made[];
  t0: number;
}

/**
 * Derives the far clumps into the packs of `root` (packs/latest.json) that lack them or have them
 * from another source or version (all with `force`), on `threads` worker threads. Returns the new
 * pack folder of each shard whose pack changed (for latest.json).
 */
export async function deriveFarClumps(
  root: string,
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
  for (const [shard, path] of Object.entries(latest).sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const file = JSON.parse(readFileSync(`${root}/${path}/pack.json`, 'utf8')) as PackFile;
    const source = file.archives[SOURCE];
    if (!source) throw new Error(`${path}: no ${SOURCE} archive to derive the far clumps from`);
    const have = file.archives[CLUMPS_LAYER];
    if (have && !options.force) {
      const opened = await openRanged(`${root}/${path}/${have.file}`);
      opened.close();
      const meta = opened.archive.metadata as { derived?: { version: number; from: string } };
      if (meta.derived?.version === CLUMPS_VERSION && meta.derived.from === source.sha256) continue;
    }
    const opened = await openRanged(`${root}/${path}/${source.file}`);
    opened.close();
    const far = new Set<string>();
    for (const key of Object.keys((opened.archive.metadata as { tiles: object }).tiles)) {
      const [x, y] = key.split('_').map(Number) as [number, number];
      far.add(`${x >> 1}-${y >> 1}`);
    }
    const tiles = [...far]
      .map((k) => k.split('-').map(Number) as [number, number])
      .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const pack = states.length;
    states.push({
      shard,
      path,
      file,
      from: source.sha256,
      jobs: 0,
      made: [],
      t0: performance.now(),
    });
    for (let k = 0; k < tiles.length; k += BATCH) {
      jobs.push({
        pack,
        dir: `${root}/${path}`,
        file: source.file,
        grid: file.grid,
        tiles: tiles.slice(k, k + BATCH),
      });
      states[pack]!.jobs++;
    }
  }
  console.info(
    `far clumps: ${states.length} of ${Object.keys(latest).length} packs to derive, ${jobs.length} batches on ${threads} threads`,
  );
  const moved: Record<string, string> = {};
  let trees = 0,
    clumps = 0,
    bytes = 0;
  await runPool(jobs, threads, (job, made) => {
    const state = states[job.pack]!;
    state.made.push(...made);
    if (--state.jobs > 0) return;
    const written = writePack(root, state);
    moved[state.shard] = written.path;
    for (const m of state.made) [trees, clumps] = [trees + m.trees, clumps + m.clumps];
    bytes += written.bytes;
    console.info(
      `far clumps ${state.shard}: ${state.made.length} tiles, ${state.made.reduce((n, m) => n + m.clumps, 0)} clumps, ${(written.bytes / 1e6).toFixed(2)} MB, in ${((performance.now() - state.t0) / 1000).toFixed(1)} s -> ${written.path}`,
    );
  });
  console.info(
    `far clumps: ${Object.keys(moved).length} packs, ${trees} trees in ${clumps} clumps, ${(bytes / 1e6).toFixed(1)} MB, in ${((performance.now() - t0) / 1000).toFixed(1)} s`,
  );
  return moved;
}

/** The pack of `state` with its clumps' archive: a new folder named by its pack.json's hash. */
function writePack(root: string, state: PackState) {
  const { file } = state;
  const made = [...state.made].sort((a, b) => a.y - b.y || a.x - b.x);
  const tiles: ArchiveTile[] = made.map((m) => ({ z: 14, x: m.x, y: m.y, data: m.data }));
  const entries = Object.fromEntries(
    made.map((m) => [`${m.x}-${m.y}`, { bytes: m.data.length, raw: m.raw, instances: m.clumps }]),
  );
  const shard = parseKey(file.shard);
  const square = tileSquare(file.grid, shard.z, shard.x, shard.y);
  const sw = localToLonLat(file.frame, { x: square.minX, y: square.maxY }),
    ne = localToLonLat(file.frame, { x: square.maxX, y: square.minY });
  const bytes = writeArchive(
    tiles,
    {
      layer: CLUMPS_LAYER,
      grid: 'far',
      zoom: 14,
      level: 1,
      tiles: entries,
      derived: { version: CLUMPS_VERSION, from: state.from },
    },
    gzip,
    [sw.lon, sw.lat, ne.lon, ne.lat],
  );
  const name = `${CLUMPS_LAYER}.pmtiles`;
  const packFile: PackFile = {
    ...file,
    archives: {
      ...file.archives,
      [CLUMPS_LAYER]: {
        file: name,
        grid: 'far',
        zoom: 14,
        level: 1,
        tiles: tiles.length,
        missing: 0,
        bytes: bytes.length,
        tileBytes: tiles.reduce((n, t) => n + t.data.length, 0),
        sha256: sha256(bytes),
      },
    },
  };
  const old = `${root}/${state.path}`;
  const tmp = `${root}/packs/.tmp-derive-${file.shard.replaceAll('/', '-')}`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  for (const f of readdirSync(old))
    if (f !== 'pack.json' && f !== name && !f.startsWith('open-'))
      linkSync(`${old}/${f}`, `${tmp}/${f}`);
  writeFileSync(`${tmp}/${name}`, bytes);
  const json = JSON.stringify(packFile, null, 1);
  writeFileSync(`${tmp}/pack.json`, json);
  const path = `packs/${file.shard.replaceAll('/', '-')}.${sha256(json).slice(0, 16)}`;
  if (existsSync(`${root}/${path}`)) rmSync(tmp, { recursive: true, force: true });
  else renameSync(tmp, `${root}/${path}`);
  return { path, bytes: bytes.length };
}

if (!isMainThread && (workerData as { kind?: string } | null)?.kind === 'far-derive') {
  // The archive of the last job, kept while the jobs are of its pack.
  let open: ({ key: string } & Awaited<ReturnType<typeof openRanged>>) | null = null;
  parentPort!.on('message', (job: Job) => {
    void (async () => {
      const key = `${job.dir}/${job.file}`;
      if (open?.key !== key) {
        open?.close();
        open = { key, ...(await openRanged(key)) };
      }
      const made: Made[] = [];
      for (const [x, y] of job.tiles) {
        const m = await clumpTile(open.archive, job.grid, x, y);
        if (m) made.push(m);
      }
      parentPort!.postMessage(made);
    })();
  });
}
