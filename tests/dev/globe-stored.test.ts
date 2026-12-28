// Prototype (not for main): tiles that the browser keeps (dev/globe/stored.ts), as the jobs read and
// store them and as the page asks for them. A second visit builds nothing and shows the same; what
// changes a tile's bytes makes it anew, and what only paints does not; and a store that fails never
// costs a tile.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BuildJob, Packed } from '../../dev/globe/job-build';
import type { CoarseJob } from '../../dev/globe/job-coarse';
import type { TileId } from '../../dev/globe/overture';
import { worldSheet, type Sheets } from '../../dev/globe/sheets';
import { MemoryDb } from './globe-memory-db';
import './globe-town';

const here: TileId = { z: 14, x: 8549, y: 5695 };
const over: TileId = { z: 12, x: here.x >> 2, y: here.y >> 2 };

/** What was read for the jobs, and what they posted. */
const worker = vi.hoisted(() => ({
  read: [] as string[],
  posted: [] as { type: string }[],
  failing: '' as string,
  held: false,
}));
vi.mock('../../dev/globe/worker-data', async (original) => {
  const { town } = await import('./globe-town');
  const home = { z: 14, x: 8549, y: 5695 };
  const made = () => town(home);
  const read =
    <T>(name: string, give: (tile: TileId) => T) =>
    (_: number, tile: TileId) => {
      worker.read.push(name);
      if (worker.failing === name) return Promise.reject(new Error('cut off'));
      return Promise.resolve(give(tile));
    };
  const none = { buildings: [], parts: [] };
  return {
    ...(await original<object>()),
    loadBuildings: read('buildings', ({ x }) => (x === home.x ? made().own : none)),
    loadBase: read('base', () => made().facts),
    loadStreets: read('streets', () => made().facts),
    request: (job: number, theme: string, tile: TileId) => read(theme, () => undefined)(job, tile),
    loadCoarseBase: read('base', () => ({ ...made().facts, kept: 1, skipped: 0 })),
    loadFootprints: read('buildings', () => ({ features: made().own.buildings, skipped: 0 })),
    loadLines: read('transportation', () => ({ segments: [], seen: [new Set(), new Set()] })),
    loadCoarseHeights: (tile: TileId) => read('heights', () => made().heightAt)(0, tile),
    heldBuildings: ({ x, y }: TileId) =>
      worker.held && x === home.x && y === home.y ? made().own : undefined,
    baseFor: (base: object) => base,
    loadHeights: (tile: TileId) => read('heights', () => undefined)(0, tile),
    heightAt: made().heightAt,
    // As the browser does: what is handed over is gone here.
    post: (message: { type: string }, transfer: Transferable[] = []) =>
      worker.posted.push(
        structuredClone(message, { transfer: transfer.filter((t) => t instanceof ArrayBuffer) }),
      ),
  };
});
const { build } = await import('../../dev/globe/job-build');
const { coarse } = await import('../../dev/globe/job-coarse');
const { versions } = await import('../../dev/globe/stored');
const cache = await import('../../dev/globe/cache');

/** A canvas that notes what is painted: its picture is those notes. */
class Notes {
  log: unknown[] = [];
  getContext() {
    const { log } = this;
    return new Proxy({} as Record<string, unknown>, {
      get:
        (_, name) =>
        (...args: unknown[]) => {
          if (name === 'getImageData')
            return { data: new Uint8ClampedArray(512 ** 2 * 4).fill(200) };
          log.push([name, ...(JSON.parse(JSON.stringify(args)) as unknown[])]);
        },
      set: (_, name, value) => log.push([name, value]) > 0,
    });
  }
  convertToBlob() {
    return Promise.resolve(new Blob([JSON.stringify(this.log)]));
  }
}

const memory = new MemoryDb();
beforeEach(async () => {
  vi.stubGlobal('indexedDB', memory);
  vi.stubGlobal('OffscreenCanvas', Notes);
  vi.stubGlobal('createImageBitmap', async (from: Notes | Blob) => ({
    picture: from instanceof Blob ? await from.text() : JSON.stringify(from.log),
  }));
  worker.failing = '';
  worker.held = false;
  await cache.cacheClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const release = '2026-12-16.0';
const world: Sheets = { world: worldSheet };
const blue: Sheets = { world: { ...worldSheet, 'roof.colour': { '#2255cc': 1 } } };
const taller: Sheets = { world: { ...worldSheet, 'height.default': 14 } };

const own = (more: Partial<BuildJob> = {}): BuildJob => ({
  type: 'build',
  ...{ id: 1, tile: here, detail: 'near', texturePx: 2048, release, sheets: world, useCache: true },
  ...more,
});
const far = (more: Partial<CoarseJob> = {}): CoarseJob => ({
  type: 'coarse',
  ...{ id: 1, tile: over, level: 'L2', release, sheets: world, useCache: true },
  ...more,
});

const without = (message: Record<string, unknown>, name: string) =>
  Object.fromEntries(Object.entries(message).filter(([key]) => key !== name));

interface Visit {
  /** The messages, without what they measured. */
  messages: Record<string, unknown>[];
  /** What was read of the network. */
  read: string[];
  cache: string;
}
/** Runs a job: what it posted, and what it read. */
async function visit(job: BuildJob | CoarseJob): Promise<Visit> {
  worker.read = [];
  worker.posted = [];
  await (job.type === 'build' ? build(job) : coarse(job));
  const messages = worker.posted as unknown as (Record<string, unknown> & {
    stats: { cache: string };
  })[];
  return {
    messages: messages.map((message) => without(message, 'stats')),
    read: worker.read,
    cache: messages[0]!.stats.cache,
  };
}

/** Puts one mesh's positions in the place of another's, once they are found to be within 1 mm. */
function samePlace(messages: Visit['messages'], first: Visit['messages']) {
  const position = (list: Visit['messages']) =>
    (list[0]!.buildings as Packed | undefined)?.attributes.position;
  const [a, b] = [position(first), position(messages)];
  if (!a || !b) return;
  const [was, is] = [a.array as Float32Array, b.array as Float32Array];
  expect(is.length).toBe(was.length);
  let most = 0;
  was.forEach((value, i) => (most = Math.max(most, Math.abs(value - is[i]!))));
  expect(most).toBeLessThan(6e-4);
  b.array = was;
}

describe.each<[string, (more?: { sheets?: Sheets; release?: string }) => BuildJob | CoarseJob]>([
  ['with windows', (more) => own(more)],
  ['of plain blocks', (more) => own({ detail: 'far', texturePx: 1024, ...more })],
  ['at a coarse level', (more) => far(more)],
])('a tile %s', (_, job) => {
  it('is read back on the second visit: nothing is fetched, and the same is posted', async () => {
    const first = await visit(job());
    expect(first.cache).toBe('miss');
    expect(first.read).toContain('heights');
    const second = await visit(job()),
      third = await visit(job());
    expect(second).toMatchObject({ cache: 'hit', read: [] });
    expect(third).toEqual(second);
    samePlace(second.messages, first.messages);
    // The last message of a new tile brings the picture with the roads; a stored one has it at once.
    const picture = (messages: Visit['messages']) => messages.findLast((m) => m.bitmap)!.bitmap;
    expect(picture(second.messages)).toEqual(picture(first.messages));
    const rest = (messages: Visit['messages']) =>
      messages.map((message) => without(message, 'bitmap'));
    expect(rest(second.messages)).toEqual(rest(first.messages));
  });

  it('outlives the worker that made it', async () => {
    await visit(job());
    vi.resetModules();
    const [view, over] = await Promise.all([
      import('../../dev/globe/job-build'),
      import('../../dev/globe/job-coarse'),
    ]);
    worker.read = [];
    worker.posted = [];
    const again = job();
    await (again.type === 'build' ? view.build(again) : over.coarse(again));
    expect(worker.posted[0]).toMatchObject({ stats: { cache: 'hit' } });
    expect(worker.read).toEqual([]);
  });

  it('is made anew for another release, other rules or another version of its code', async () => {
    await visit(job());
    expect((await visit(job({ release: '2027-01-20.0' }))).cache).toBe('miss');
    expect((await visit(job({ sheets: taller }))).cache).toBe('miss');
    for (const name of ['facts', 'layout'] as const) {
      const was = versions[name];
      versions[name] = 'next';
      expect((await visit(job())).cache).toBe('miss');
      versions[name] = was;
    }
    expect((await visit(job())).cache).toBe('hit');
  });

  it('is read back after an edit of colours alone', async () => {
    await visit(job());
    expect((await visit(job({ sheets: blue }))).cache).toBe('hit');
  });

  it('is there although it cannot be stored, or the store cannot be read', async () => {
    const { messages } = await visit(job());
    await cache.cacheClear();
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Notes.prototype, 'convertToBlob').mockRejectedValue(new Error('no picture'));
    expect((await visit(job())).messages).toEqual(messages);
    expect(warned).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
    memory.refuses = true;
    expect((await visit(job())).messages).toEqual(messages);
    memory.refuses = false;
    expect((await cache.cacheStats()).tiles).toBe(0);
    vi.stubGlobal('indexedDB', {
      open: () => {
        throw new Error('forbidden');
      },
    });
    expect((await visit(job())).messages).toEqual(messages);
  });

  it('is made without the store where the page may not hash', async () => {
    vi.stubGlobal('crypto', {});
    expect((await visit(job())).cache).toBe('miss');
    expect((await visit(job())).cache).toBe('miss');
  });
});

describe('a tile’s own view', () => {
  it('is not stored without its roads', async () => {
    worker.failing = 'transportation';
    await visit(own());
    worker.failing = '';
    expect((await visit(own())).cache).toBe('miss');
  });
});

describe('a coarse tile', () => {
  const boxesOf = ({ messages }: Visit) =>
    (messages[0]!.buildings as Packed | undefined)?.attributes.position!.array.byteLength;

  it('has the boxes of the tiles at hand, stored or not', async () => {
    const bare = await visit(far());
    expect(boxesOf(bare)).toBeUndefined();
    worker.held = true;
    const second = await visit(far());
    expect(second.cache).toBe('hit');
    expect(boxesOf(second)).toBeGreaterThan(0);
    // And what was made with boxes is stored without them.
    await cache.cacheClear();
    const made = await visit(far());
    expect(made).toMatchObject({ cache: 'miss' });
    expect(made.messages).toEqual(second.messages);
    worker.held = false;
    expect(boxesOf(await visit(far()))).toBeUndefined();
  });

  it('comes from the store in the colours of now, its towns too', async () => {
    worker.held = true;
    await visit(far());
    const stored = await visit(far({ sheets: blue }));
    await cache.cacheClear();
    const made = await visit(far({ sheets: blue }));
    expect([stored.cache, made.cache]).toEqual(['hit', 'miss']);
    expect(stored.messages).toEqual(made.messages);
  });
});
