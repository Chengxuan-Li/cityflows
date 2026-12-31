import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { gunzipSync, gzipSync } from 'node:zlib';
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
  FAR_STEP_M,
  type MeshSource,
  type PlainMesh,
} from '../src/tiled/geometry3d';
import { sizeAt, tileSquare } from '../src/tiled/grid';
import { clumpsOf, packClumps } from '../src/tiled/layers/clumps/build';
import { CLUMPS_LAYER, CLUMPS_VERSION } from '../src/tiled/layers/clumps/pack';
import { decodeLayerTile, encodeLayerTile } from '../src/tiled/layers/format';
import { tileTrees } from '../src/tiled/layers/vegetation/view';
import { openArchive, writeArchive, type Archive, type ArchiveTile } from '../src/tiled/pmtiles';
import type { PackFile } from '../src/tiled/release';
import { sha256 } from './tiles-pool';
// TASK-736: meshoptimizer's index codec, for the stepped meshes.
import './meshopt';

// Large regions (docs/decisions/2026-12-20-large-regions-plan.md, "The far tier: tree clumps and
// roof colours"): far layers derived from a release's built tiles into its join, with no unit
// build and the packs as they are (their folders are named by their contents and hosted; a layer
// added to them would rename every one). bench/tiles-pack.ts `--far-derive` runs it in the
// release, from the packs' archives:
// - `clumps`: the far (z14) tiles of tree clumps (layer `vegetation-far`, src/tiled/layers/clumps)
//   from the trees of the near `vegetation-lite` tiles, in `join/vegetation-far.<hash>.pmtiles`;
// - `roofs`: the far tiles with buildings again, each far building given the colour and finish of
//   the roof the near tier draws over it (src/tiled/far-roofs.ts), from the near `3d` and `roofs`
//   tiles, in `join/far.<hash>.pmtiles`, which the page reads in place of the packs' far tiles;
//   stored by steps (TASK-728, geometry3d.ts `FAR_STEP_M`: a page before it cannot read them).
// Each is listed in the release's `join.layers`. An archive derived by this version from the same
// source archives (its metadata's `derived`) is taken again as it is.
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
 * `roofs` tiles (null without buildings: the page reads the pack's). */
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
  if (!buildings) return null;
  const faces = roofFaces();
  for (let j = 0; j < 2; j++)
    for (let i = 0; i < 2; i++) {
      const n = await near.tile(15, 2 * x + i, 2 * y + j);
      if (n) {
        const t = decodeTile3d(new Uint8Array(gunzipSync(n)));
        if (t.meshes.detailedBuildings)
          addRoofFaces(t.meshes.detailedBuildings, t.meta.origin, faces, t.palette?.colours);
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
  // TASK-728: stored by steps, as the far tier needs them (geometry3d.ts `FAR_STEP_M`).
  const encoded = encodeTile3d(
    FAR3D_KIND,
    tile.meta.tile,
    tile.meta.origin,
    Object.fromEntries(Object.entries(meshes).map(([k, m]) => [k, world(m)])),
    [],
    undefined,
    undefined,
    FAR_STEP_M,
  );
  const data = gzip(encoded.bytes);
  return {
    x,
    y,
    data,
    entry: { bytes: data.length, raw: encoded.decoded },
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

/** Where a derived join archive's tiles come from: the packs' source archives' hashes. */
const derivationOf = (kind: FarDerived, files: PackFile[]): Derivation => ({
  version: KINDS[kind].version,
  from: files.flatMap((f) =>
    KINDS[kind].sources.filter((s) => f.archives[s]).map((s) => f.archives[s]!.sha256),
  ),
});

/** A join archive of `layer` derived as `derivation`, already in `root/join`, or null. */
async function joinedBefore(root: string, layer: string, derivation: Derivation) {
  if (!existsSync(`${root}/join`)) return null;
  for (const name of readdirSync(`${root}/join`)) {
    if (!name.startsWith(`${layer}.`) || !name.endsWith('.pmtiles')) continue;
    const opened = await openRanged(`${root}/join/${name}`);
    opened.close();
    const meta = opened.archive.metadata as { derived?: Derivation; tiles: object };
    if (JSON.stringify(meta.derived) === JSON.stringify(derivation))
      return {
        path: `join/${name}`,
        sha256: sha256(readFileSync(`${root}/join/${name}`)),
        tiles: Object.keys(meta.tiles).length,
      };
  }
  return null;
}

/**
 * The release's derived far join archives (`kinds`) from its packs (`packs[k]` in `root`, its
 * pack file `files[k]`), on `threads` worker threads: by layer name, each one archive in
 * `root/join` named by its hash, as `ReleaseFile.join.layers` lists them. An archive derived by
 * this version from the same source archives is taken as it is.
 */
export async function deriveFarJoin(
  root: string,
  packs: readonly { path: string }[],
  files: readonly PackFile[],
  kinds: readonly FarDerived[],
  threads = Math.max(1, Math.min(32, availableParallelism() >> 2)),
): Promise<Record<string, { path: string; sha256: string; tiles: number }>> {
  const t0 = performance.now();
  const out: Record<string, { path: string; sha256: string; tiles: number }> = {};
  const todo: FarDerived[] = [];
  for (const kind of kinds) {
    const before = await joinedBefore(root, KINDS[kind].layer, derivationOf(kind, [...files]));
    if (before) out[KINDS[kind].layer] = before;
    else todo.push(kind);
  }
  const jobs: Job[] = [];
  for (const kind of todo)
    for (let k = 0; k < files.length; k++) {
      const file = files[k]!;
      const missing = KINDS[kind].sources.filter((s) => !file.archives[s] && s !== 'roofs');
      if (missing.length)
        throw new Error(
          `${packs[k]!.path}: no ${missing.join(', ')} archive to derive the far ${kind} from`,
        );
      const dir = `${root}/${packs[k]!.path.replace(/\/$/, '')}`;
      const read = kind === 'clumps' ? file.archives['vegetation-lite']! : file.archives.far!;
      const opened = await openRanged(`${dir}/${read.file}`);
      opened.close();
      const tiles = KINDS[kind].tiles(opened.archive).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
      const names = Object.fromEntries(Object.entries(file.archives).map(([n, a]) => [n, a.file]));
      for (let b = 0; b < tiles.length; b += BATCH)
        jobs.push({
          pack: k,
          kind,
          dir,
          files: names,
          grid: file.grid,
          tiles: tiles.slice(b, b + BATCH),
        });
    }
  if (!jobs.length) return out;
  console.info(`far join (${todo.join(', ')}): ${jobs.length} batches on ${threads} threads`);
  const made = new Map<FarDerived, Made[]>(todo.map((k) => [k, []]));
  await runPool(jobs, threads, (job, list) => made.get(job.kind)!.push(...list));
  // The release's box, for the archives' bounds.
  const box = [
    Math.min(...files.map((f) => f.frame.bbox[0])),
    Math.min(...files.map((f) => f.frame.bbox[1])),
    Math.max(...files.map((f) => f.frame.bbox[2])),
    Math.max(...files.map((f) => f.frame.bbox[3])),
  ] as [number, number, number, number];
  mkdirSync(`${root}/join`, { recursive: true });
  for (const kind of todo) {
    const { layer } = KINDS[kind];
    const list = made.get(kind)!.sort((a, b) => a.y - b.y || a.x - b.x);
    const tiles: ArchiveTile[] = list.map((m) => ({ z: 14, x: m.x, y: m.y, data: m.data }));
    const entries = Object.fromEntries(list.map((m) => [`${m.x}-${m.y}`, m.entry]));
    const bytes = writeArchive(
      tiles,
      {
        layer,
        grid: 'far',
        zoom: 14,
        level: 1,
        tiles: entries,
        derived: derivationOf(kind, [...files]),
      },
      gzip,
      box,
    );
    const hash = sha256(bytes);
    const path = `join/${layer}.${hash.slice(0, 16)}.pmtiles`;
    if (!existsSync(`${root}/${path}`)) writeFileSync(`${root}/${path}`, bytes);
    out[layer] = { path, sha256: hash, tiles: tiles.length };
    const [a, b] = list.reduce(([x, y], m) => [x + m.counts[0], y + m.counts[1]], [0, 0]);
    console.info(
      kind === 'clumps'
        ? `far clumps: ${a} trees in ${b} clumps, ${tiles.length} tiles, ${(bytes.length / 1e6).toFixed(1)} MB -> ${path}`
        : `far roofs: ${b} of ${a} far buildings roofed, ${tiles.length} tiles, ${(bytes.length / 1e6).toFixed(1)} MB -> ${path}`,
    );
  }
  console.info(`far join: ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  return out;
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
