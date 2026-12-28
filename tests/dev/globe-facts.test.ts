// Prototype (not for main): the buildings that the browser keeps for the boxes of coarse tiles
// (dev/globe/facts.ts), under the reader of the archives (dev/globe/fetcher.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cacheClear } from '../../dev/globe/cache';
import { FactStore } from '../../dev/globe/facts';
import { Fetcher } from '../../dev/globe/fetcher';
import type { TileId } from '../../dev/globe/overture';
import { takeNews } from '../../dev/globe/stored';
import { MemoryDb } from './globe-memory-db';

const tile: TileId = { z: 14, x: 8549, y: 5695 };
const none: TileId = { ...tile, x: 0 };
const release = '2026-12-16.0';
const facts = new TextEncoder().encode('buildings of a tile').buffer;
const memory = new MemoryDb();

/** A visit: a reader whose archive has `tile` alone, gzipped as the real one is. */
async function visit(of = release) {
  const zipped = await new Response(
    new Blob([facts]).stream().pipeThrough(new CompressionStream('gzip')),
  ).arrayBuffer();
  const keeper = new FactStore(of);
  const fetcher = new Fetcher(of, undefined, keeper);
  const asked: number[] = [];
  let has = false;
  for (const theme of ['buildings', 'base'])
    (fetcher as unknown as { archives: Map<string, unknown> }).archives.set(theme, {
      file: { take: () => (has ? zipped.slice(0) : undefined) },
      tiles: {
        getZxy: (_: number, x: number) => {
          asked.push(x);
          has = x === tile.x;
          return Promise.resolve(has ? { data: facts.slice(0) } : undefined);
        },
      },
    });
  await keeper.look([tile, none]);
  return { keeper, fetcher, asked };
}
const text = (data?: ArrayBuffer) => new TextDecoder().decode(data);

beforeEach(async () => {
  vi.stubGlobal('indexedDB', memory);
  await cacheClear();
  takeNews();
});
afterEach(() => vi.unstubAllGlobals());

describe('the buildings of a zoom-14 tile', () => {
  it('come from the browser on the next visit, the same bytes', async () => {
    const first = await visit();
    expect(first.keeper.has(tile)).toBe(false);
    expect(text(await first.fetcher.get('buildings', tile))).toBe('buildings of a tile');
    expect(await first.fetcher.get('buildings', none)).toBeUndefined();
    await vi.waitFor(() => expect(first.keeper.has(none) && first.keeper.has(tile)).toBe(true));
    const second = await visit();
    expect(second.keeper.has(tile) && second.keeper.has(none)).toBe(true);
    expect(text(await second.fetcher.get('buildings', tile))).toBe('buildings of a tile');
    // That the archive has no such tile is kept too.
    expect(await second.fetcher.get('buildings', none)).toBeUndefined();
    expect(second.asked).toEqual([]);
    expect(second.fetcher).toMatchObject({ requests: 0, inFlight: 0 });
    // Another release is another tile.
    expect((await visit('2027-01-20.0')).keeper.has(tile)).toBe(false);
  });

  it('are fetched where what is kept cannot be read, and kept again', async () => {
    const first = await visit();
    await first.fetcher.get('buildings', tile);
    await vi.waitFor(() => expect(first.keeper.has(tile)).toBe(true));
    const { rows } = memory.stores.get('tiles')!;
    const [key] = [...rows.keys()];
    rows.set(key!, (rows.get(key!) as Uint8Array).slice(0, 12));
    const second = await visit();
    expect(text(await second.fetcher.get('buildings', tile))).toBe('buildings of a tile');
    expect(second.asked).toEqual([tile.x]);
    await vi.waitFor(() => expect(second.keeper.has(tile)).toBe(true));
    expect(text(await (await visit()).fetcher.get('buildings', tile))).toBe('buildings of a tile');
  });

  it('are given all the same by a store that refuses them, which is noted', async () => {
    memory.refuses = true;
    const { keeper, fetcher } = await visit();
    expect(text(await fetcher.get('buildings', tile))).toBe('buildings of a tile');
    await vi.waitFor(() =>
      expect(takeNews()).toMatchObject({
        refused: 1,
        causes: [expect.stringMatching(/disk is full/)],
      }),
    );
    memory.refuses = false;
    expect(keeper.has(tile)).toBe(false);
  });

  it('are the only tiles kept', async () => {
    const { fetcher } = await visit();
    await fetcher.get('base', tile);
    await fetcher.get('buildings', { ...tile, z: 12 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(memory.stores.get('index')!.rows.size).toBe(0);
  });
});
