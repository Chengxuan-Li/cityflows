import { encodeGenRequest, type GenResult } from './gen-buildings';
import { gunzip } from './format';
import { sizeAt, tileAt } from './grid';
import type { LayerManifest } from './layers/format';
import { TERRAIN_HEIGHTS } from './layers/terrain/heights';
import type { TileSource } from './release';
import { createTileDecoder, type WorkerLike } from './tile-decoder';
import type { FromWorker } from './tile-protocol';

/**
 * TASK-714 (a test; docs/decisions/2026-12-29-split-variant.md): the page's side of the buildings
 * made in the browser. With `&gen=buildings`, each near block of the generating unit
 * (`&gen-unit=<z11 x>-<z11 y>`, Frankfurt's Kaiserstrasse unit by default) that the 3D view loads
 * is made in a pool of decode workers (gen-worker.ts) from its z16 tiles' facts and footprints,
 * and those round them, and the heights tiles under it (only the unit's own: one terrain a pack,
 * TASK-721); the view puts the result in place of the shipped near tile's `detailedBuildings` and
 * the roofs layer's tile. A block is made once for both and handed to each as it asks; asked again
 * after both took theirs, it is made again (as a tile evicted is fetched again).
 */

/** The page's option: the unit to generate, or null (the default page). */
export function genOption(search = globalThis.location?.search ?? '') {
  const query = new URLSearchParams(search);
  if (query.get('gen') !== 'buildings') return null;
  const [x, y] = (query.get('gen-unit') ?? '1073-693').split('-').map(Number) as [number, number];
  return { unit: { x, y } };
}

function genWorker(): WorkerLike | null {
  if (typeof Worker === 'undefined') return null;
  const worker = new Worker(new URL('./gen-worker.ts', import.meta.url), { type: 'module' });
  return {
    post: (message, transfer) => worker.postMessage(message, transfer),
    listen(onMessage, onError) {
      worker.onmessage = (event: MessageEvent<FromWorker>) => onMessage(event.data);
      worker.onerror = (event: ErrorEvent) => {
        event.preventDefault();
        onError(new Error(event.message || 'The generation worker failed'));
      };
    },
    terminate: () => worker.terminate(),
  };
}

/** The bytes read for the generation, by kind, and the blocks made. */
export interface GenStats {
  unit: string;
  blocks: number;
  failed: number;
  /** Worker ms a block (its total), in order made; the stages summed. */
  ms: number[];
  stages: Record<string, number>;
  bytes: { facts: number; footprints: number; heights: number; index: number };
  /** Files read (each once: the page keeps the last ones). */
  files: number;
  buildings: number;
  triangles: number;
  /** Each block's wait, ms: from its first ask until its result was in. */
  waits: number[];
  error: string | null;
}

interface Entry {
  promise: Promise<GenResult | null>;
  taken: { near: boolean; roofs: boolean };
  /** The consumers waiting and their priorities. */
  waiting: Set<() => number>;
  abort: AbortController;
}

const KEEP_FILES = 96;

export function createBuildingGen(
  sourceReady: Promise<TileSource>,
  unit: { x: number; y: number },
) {
  // The core's pool, with workers that also generate (gen-worker.ts); never the main-thread
  // fallback (its handler does not generate).
  const pool = createTileDecoder({ makeWorker: genWorker });
  const entries = new Map<string, Entry>();
  const files = new Map<string, Promise<Uint8Array | null>>();
  const stats: GenStats = {
    unit: `${unit.x}-${unit.y}`,
    blocks: 0,
    failed: 0,
    ms: [],
    stages: {},
    bytes: { facts: 0, footprints: 0, heights: 0, index: 0 },
    files: 0,
    buildings: 0,
    triangles: 0,
    waits: [],
    error: null,
  };
  let source: TileSource | null = null;
  void sourceReady.then((s) => (source = s));

  /** A file the generation reads, kept for the next blocks (gzipped as stored), or null where
   * there is none. */
  const file = (path: string, kind: keyof GenStats['bytes'], priority: () => number) => {
    let got = files.get(path);
    if (got) {
      files.delete(path);
      files.set(path, got);
      return got;
    }
    got = source!.bytes(path, priority).then(
      (bytes) => {
        stats.bytes[kind] += bytes.byteLength;
        stats.files++;
        return bytes;
      },
      () => null,
    );
    files.set(path, got);
    while (files.size > KEEP_FILES) files.delete(files.keys().next().value!);
    return got;
  };
  /** The z16 keys of a z12 tile that hold facts (the extension's index). */
  const index = (x12: number, y12: number, priority: () => number) =>
    file(`facts/index/12-${x12}-${y12}.json`, 'index', priority).then(async (bytes) => {
      if (!bytes) return new Set<string>();
      const plain = bytes[0] === 0x1f && bytes[1] === 0x8b ? await gunzip(bytes) : bytes;
      return new Set((JSON.parse(new TextDecoder().decode(plain)) as { facts: string[] }).facts);
    });

  async function make(key: string, entry: Entry): Promise<GenResult | null> {
    const s = source ?? (await sourceReady);
    const grid = s.grid!;
    const [bx, by] = key.split('_').map(Number) as [number, number];
    const t0 = performance.now();
    const priority = () => Math.min(...[...entry.waiting].map((p) => p()), Infinity);
    // The z16 tiles of the block and the ring round them that hold facts (the extension's index).
    const keys: string[] = [];
    for (let y = 2 * by - 1; y <= 2 * by + 2; y++)
      for (let x = 2 * bx - 1; x <= 2 * bx + 2; x++) keys.push(`${x}-${y}`);
    const held = new Set<string>();
    for (const k of [
      ...new Set(
        keys.map((k) =>
          k
            .split('-')
            .map((v) => Number(v) >> 4)
            .join('-'),
        ),
      ),
    ]) {
      const [x12, y12] = k.split('-').map(Number) as [number, number];
      for (const f of await index(x12, y12, priority)) held.add(f);
    }
    const factsKeys = keys.filter((k) => held.has(k));
    // The unit's heights tiles under the block's focus (its 250 m round it).
    const m = await s.json<LayerManifest>(`layers/${TERRAIN_HEIGHTS}/manifest.json`);
    const sizeM = sizeAt(grid, 15);
    const corner = { x: grid.origin.x + bx * sizeM, z: grid.origin.y + by * sizeM };
    const heightKeys: string[] = [];
    if (m)
      for (const k of Object.keys(m.tiles)) {
        const [c, r] = k.split('-').map(Number) as [number, number];
        const minX = m.origin.x + c * m.tileM,
          minZ = m.origin.z + r * m.tileM;
        if (minX > corner.x + sizeM + 250 || minX + m.tileM < corner.x - 250) continue;
        if (minZ > corner.z + sizeM + 250 || minZ + m.tileM < corner.z - 250) continue;
        const t = tileAt(grid, 14, minX + m.tileM / 2, minZ + m.tileM / 2);
        if (t.x >> 3 === unit.x && t.y >> 3 === unit.y) heightKeys.push(k);
      }
    const [factsFiles, heightsFiles] = await Promise.all([
      Promise.all(
        factsKeys.map(async (k) => ({
          k,
          facts: await file(`facts/16/${k}.facts.json.gz`, 'facts', priority),
          footprints: await file(`facts/16/${k}.footprints.json.gz`, 'footprints', priority),
        })),
      ),
      Promise.all(
        heightKeys.map(async (k) => ({
          k,
          gz: await file(`layers/${TERRAIN_HEIGHTS}/${k}.bin.gz`, 'heights', priority),
        })),
      ),
    ]);
    const request = encodeGenRequest(
      { block: { x: bx, y: by }, corner, sizeM, region: 'tile', sun: 1 },
      {
        facts: Object.fromEntries(
          factsFiles
            .filter((f) => f.facts && f.footprints)
            .map((f) => [f.k, { facts: f.facts!, footprints: f.footprints! }]),
        ),
        heights: Object.fromEntries(heightsFiles.filter((h) => h.gz).map((h) => [h.k, h.gz!])),
      },
    );
    // The answer is the app kind's (gen-worker.ts): a GenResult under the `tiled` kind.
    const { value } = await pool.decode('tiled', request, { priority, signal: entry.abort.signal });
    const result = value as unknown as GenResult;
    stats.blocks++;
    stats.ms.push(result.ms.total ?? 0);
    for (const [stage, ms] of Object.entries(result.ms))
      stats.stages[stage] = (stats.stages[stage] ?? 0) + ms;
    stats.buildings += result.counts.buildings;
    stats.triangles += result.counts.triangles;
    stats.waits.push(performance.now() - t0);
    return result;
  }

  /** The block's generated part (`near` or `roofs`), made once for both; null where the block
   * has nothing or its making failed. A consumer's abort leaves it to the others; with none left
   * the making is cancelled. */
  async function take<K extends 'near' | 'roofs'>(
    key: string,
    part: K,
    priority: () => number,
    signal?: AbortSignal,
  ): Promise<GenResult[K] | null> {
    let entry = entries.get(key);
    if (!entry || entry.taken[part]) {
      entry = {
        promise: null!,
        taken: { near: false, roofs: false },
        waiting: new Set(),
        abort: new AbortController(),
      };
      const made = entry;
      entry.promise = make(key, entry).catch((e: unknown) => {
        if (!made.abort.signal.aborted) {
          stats.failed++;
          stats.error = `gen ${key}: ${String(e)}`;
        }
        entries.delete(key);
        return null;
      });
      entries.set(key, entry);
    }
    const mine = entry;
    mine.waiting.add(priority);
    const onAbort = () => {
      mine.waiting.delete(priority);
      if (!mine.waiting.size) {
        mine.abort.abort();
        if (entries.get(key) === mine) entries.delete(key);
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const result = await mine.promise;
      if (signal?.aborted) return null;
      mine.taken[part] = true;
      if (mine.taken.near && mine.taken.roofs && entries.get(key) === mine) entries.delete(key);
      return result?.[part] ?? null;
    } finally {
      mine.waiting.delete(priority);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  return {
    /** The block (`<x>_<y>`, the release's z15 grid) of a near square, if the unit generates it. */
    blockOf(square: { minX: number; minZ: number }): string | null {
      const grid = source?.grid;
      if (!grid) return null;
      const s = sizeAt(grid, 15);
      const t = tileAt(grid, 15, square.minX + s / 2, square.minZ + s / 2);
      return t.x >> 4 === unit.x && t.y >> 4 === unit.y ? `${t.x}_${t.y}` : null;
    },
    near: (key: string, priority: () => number, signal?: AbortSignal) =>
      take(key, 'near', priority, signal),
    roofs: (key: string, priority: () => number, signal?: AbortSignal) =>
      take(key, 'roofs', priority, signal),
    stats: () => ({ ...stats, pool: pool.stats() }),
    dispose: () => pool.dispose(),
  };
}

export type BuildingGen = ReturnType<typeof createBuildingGen>;
