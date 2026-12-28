import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TileSource } from '../../release';
import { createTileDecoder, type WorkerLike } from '../../tile-decoder';
import { createTileHandler, type FromWorker, type ToWorker } from '../../tile-protocol';
import { encodeLayerTile, type LayerManifest } from '../format';
import {
  blockHeightAt,
  GroundHeights,
  TERRAIN_HEIGHTS,
  type HeightsExtra,
  type HeightsTile,
} from './heights';
import { createGround, type GroundOptions } from './view';

/** A source of two heights tiles (0-0 and 1-0, 1 km), each a 3 by 3 block at its own slope. */
function source(withTerrain: boolean) {
  const block = (c: number): HeightsExtra & { h: Int16Array } => ({
    originM: { x: c * 1000, y: 0 },
    cellM: 500,
    cols: 3,
    rows: 3,
    baseM: 100,
    h: Int16Array.from({ length: 9 }, (_, k) => (c + 1) * (k % 3) * 10),
  });
  const files = new Map<string, Uint8Array>();
  for (const c of [0, 1]) {
    const { h, ...extra } = block(c);
    const tile = encodeLayerTile(
      TERRAIN_HEIGHTS,
      `${c}-0`,
      { x: c * 1000, z: 0 },
      {
        instances: { heights: { h: { array: h, itemSize: 1 } } },
        extra,
      },
    )!;
    files.set(`layers/${TERRAIN_HEIGHTS}/${c}-0.bin.gz`, new Uint8Array(gzipSync(tile.bytes)));
  }
  const manifest: LayerManifest = {
    layer: TERRAIN_HEIGHTS,
    grid: 'ground',
    origin: { x: 0, z: 0 },
    tileM: 1000,
    complete: true,
    tiles: Object.fromEntries(
      [0, 1].map((c) => [`${c}-0`, { bytes: 1, raw: 1, ms: 0, triangles: 0, instances: 9 }]),
    ),
  };
  const read: string[] = [];
  const tiles = {
    json: async (path: string) =>
      withTerrain && path === `layers/${TERRAIN_HEIGHTS}/manifest.json` ? manifest : null,
    bytes: async (path: string) => {
      read.push(path);
      // Its own bytes each read, as a fetch gives (a decoder takes them over).
      return files.get(path)!.slice();
    },
    onChange: () => {},
    lazy: false,
  } as unknown as TileSource;
  return { tiles, read, block };
}

describe('tiled region: the ground from heights tiles', () => {
  it('streams the tiles round the target and gives their heights, a stand-in until then', async () => {
    const { tiles, read, block } = source(true);
    const ground = createGround(Promise.resolve(tiles), () => 42);
    // The tiles a drawn square waits for.
    await ground.ready({ minX: 100, minZ: 100, maxX: 200, maxZ: 200 });
    expect(ground.terrain).toBe(true);
    expect(read).toEqual([`layers/${TERRAIN_HEIGHTS}/0-0.bin.gz`]);
    expect(ground.sample(250, 300)).toEqual({ h: blockHeightAt(block(0), 250, 300), exact: true });
    // The other tile's point: from the nearest held until its own comes.
    expect(ground.sample(1500, 300).exact).toBe(false);
    ground.want(1500, 300, 600);
    await ground.ready({ minX: 1400, minZ: 100, maxX: 1600, maxZ: 200 });
    expect(ground.sample(1500, 300)).toEqual({
      h: blockHeightAt(block(1), 1500, 300),
      exact: true,
    });
    expect(ground.version).toBe(2);
    expect(ground.error()).toBeNull();
  });

  it('a place without the layer is flat', async () => {
    const { tiles } = source(false);
    const ground = createGround(Promise.resolve(tiles), () => 42);
    await ground.ready({ minX: 0, minZ: 0, maxX: 10, maxZ: 10 });
    expect(ground.terrain).toBe(false);
    expect(ground.sample(5, 5)).toEqual({ h: 0, exact: true });
  });
});

const flush = () => new Promise((r) => setTimeout(r, 0));

/** A message as `postMessage` delivers it: cloned, its transferred buffers moved. */
const sent = <T>(message: T, transfer: Transferable[]): T =>
  structuredClone(message, { transfer: transfer as Transferable[] });

/** A worker of the real handler, its messages cloned and transferred both ways and its answers a
 * task later; with `hold`, it takes its messages only when `release`d (in the order sent). What it
 * answered, by type, in `answered`. */
function cloningWorker(hold = false) {
  let deliver: (m: FromWorker) => void = () => {};
  const queued: ToWorker[] = [];
  const answered: string[] = [];
  const handle = createTileHandler((m, t) => {
    const copy = sent(m, t);
    answered.push(m.type);
    setTimeout(() => deliver(copy));
  });
  const worker: WorkerLike = {
    post: (m, t) => void (hold ? queued.push(sent(m, t)) : handle(sent(m, t))),
    listen(onMessage) {
      deliver = onMessage;
      setTimeout(() => deliver({ type: 'ready' }));
    },
    terminate: () => {},
  };
  const release = () => {
    hold = false;
    for (const m of queued.splice(0)) void handle(m);
  };
  return { worker, answered, queued, release };
}

/** The heights tiles a ground took (`GroundHeights.add`), by key, and a grid of its samples. */
async function taken(options: GroundOptions) {
  const added = vi.spyOn(GroundHeights.prototype, 'add');
  const { tiles } = source(true);
  const ground = createGround(Promise.resolve(tiles), () => 42, options);
  await ground.ready({ minX: 0, minZ: 0, maxX: 2000, maxZ: 1000 });
  const got = new Map<string, HeightsTile>();
  for (const [tile] of added.mock.calls) got.set(tile.key, tile);
  added.mockRestore();
  const samples: { h: number; exact: boolean }[] = [];
  for (let x = 0; x <= 2000; x += 125)
    for (let z = 0; z <= 1000; z += 125) samples.push(ground.sample(x, z));
  return { got, samples, ground };
}

const bytesOf = (a: Int16Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);

describe('tiled region: the ground through a tile decoder', () => {
  afterEach(() => vi.restoreAllMocks());

  it('gives the same heights with and without the decoder, byte for byte', async () => {
    const here = await taken({});
    const fallback = createTileDecoder({ workers: 1, makeWorker: () => null });
    const workers = createTileDecoder({ workers: 2, makeWorker: () => cloningWorker().worker });
    for (const decoder of [fallback, workers]) {
      const there = await taken({ decoder });
      expect([...there.got.keys()].sort()).toEqual(['0-0', '1-0']);
      for (const [key, tile] of here.got) {
        const other = there.got.get(key)!;
        expect(other).toEqual(tile);
        expect(other.h).toBeInstanceOf(Int16Array);
        expect(bytesOf(other.h).equals(bytesOf(tile.h))).toBe(true);
      }
      expect(there.samples).toEqual(here.samples);
      expect(there.ground.error()).toBeNull();
    }
    expect(fallback.stats()).toMatchObject({ done: 2, fallback: true });
    expect(workers.stats()).toMatchObject({ done: 2, fallback: false, workers: 2 });
  });

  it('hands the decoder its bytes, the tile priority and the signal', async () => {
    const real = createTileDecoder({ makeWorker: () => null });
    const asked: { kind: string; priority: number; aborted: boolean }[] = [];
    const decoder: GroundOptions['decoder'] = {
      decode(kind, bytes, options) {
        asked.push({
          kind,
          priority: options.priority!(),
          aborted: options.signal!.aborted,
        });
        return real.decode(kind, bytes, options);
      },
    };
    const { tiles } = source(true);
    const ground = createGround(Promise.resolve(tiles), () => 42, { decoder });
    await ground.ready({ minX: 100, minZ: 100, maxX: 200, maxZ: 200 });
    // A tile a drawn square waits for goes first of all.
    expect(asked).toEqual([{ kind: 'heights', priority: -2e9, aborted: false }]);
  });

  it('cancels in the worker a heights tile no longer wanted, and reads it again once wanted', async () => {
    const w = cloningWorker(true);
    const decoder = createTileDecoder({ workers: 1, makeWorker: () => w.worker });
    const { tiles, read, block } = source(true);
    const ground = createGround(Promise.resolve(tiles), () => 42, { decoder });
    await ground.ready({ minX: 0, minZ: 0, maxX: 0, maxZ: 0 });
    // Only 1-0 in reach: its request goes to the (held) worker.
    ground.want(1500, 300, 400);
    for (let i = 0; i < 20 && !w.queued.length; i++) await flush();
    expect(w.queued.map((m) => m.type)).toEqual(['decode']);
    // Away from it: the loader drops it and the decoder tells the worker.
    ground.want(100, 300, 400);
    expect(w.queued.map((m) => m.type)).toEqual(['decode', 'cancel']);
    w.release();
    await ground.ready({ minX: 100, minZ: 100, maxX: 200, maxZ: 200 });
    expect(w.answered).toEqual(['dropped', 'done']);
    expect(ground.sample(1500, 300).exact).toBe(false);
    expect(ground.error()).toBeNull();
    expect(decoder.stats()).toMatchObject({ done: 1, dropped: 1, errors: 0 });
    // Wanted again: read and decoded anew.
    ground.want(1500, 300, 400);
    await ground.ready({ minX: 1400, minZ: 100, maxX: 1600, maxZ: 200 });
    expect(ground.sample(1500, 300)).toEqual({
      h: blockHeightAt(block(1), 1500, 300),
      exact: true,
    });
    expect(read.filter((p) => p.endsWith('/1-0.bin.gz'))).toHaveLength(2);
  });

  it('reports a file the decoder cannot read as the ground error, as without one', async () => {
    const decoder = createTileDecoder({ makeWorker: () => null });
    const { tiles } = source(true);
    const broken = {
      ...tiles,
      bytes: async () => new Uint8Array([1, 2, 3]),
    } as unknown as TileSource;
    const ground = createGround(Promise.resolve(broken), () => 42, { decoder });
    await ground.ready({ minX: 100, minZ: 100, maxX: 200, maxZ: 200 });
    expect(ground.sample(150, 150)).toEqual({ h: 42, exact: false });
    expect(ground.error()).toMatch(/^terrain-heights 0-0: /);
  });
});
