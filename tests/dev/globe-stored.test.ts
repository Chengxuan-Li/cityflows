// Prototype (not for main): tiles that the browser keeps (dev/globe/stored.ts), as the jobs read and
// store them and as the page asks for them. A second visit builds nothing and shows the same; what
// changes a tile's bytes makes it anew, and what only paints does not; and a store that fails never
// costs a tile.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BuildJob, Packed } from '../../dev/globe/job-build';
import type { CoarseJob } from '../../dev/globe/job-coarse';
import type { DetailJob, DetailMessage, PartMessage } from '../../dev/globe/job-detail';
import type { RebuildJob, RebuiltMessage } from '../../dev/globe/job-rebuild';
import type { TileId } from '../../dev/globe/overture';
import { unitToLonLat } from '../../dev/globe/overture';
import { patchSet, readPatchFile, type PatchValues } from '../../dev/globe/patches';
import type { Uses } from '../../dev/globe/rebuild';
import { worldSheet, type Sheets } from '../../dev/globe/sheets';
import type { TileBuildings } from '../../dev/globe/assemble';
import { MemoryDb } from './globe-memory-db';
import './globe-town';

const here: TileId = { z: 14, x: 8549, y: 5695 };
const over: TileId = { z: 12, x: here.x >> 2, y: here.y >> 2 };

/** What was read for the jobs, and what they posted. */
const worker = vi.hoisted(() => ({
  read: [] as string[],
  posted: [] as { type: string }[],
  failing: '' as string,
  /** Whether it is refused for good. */
  gone: false,
  /** What the importer stops with, a call each. */
  stops: [] as Error[],
  /** Set: a building reaches into the tile beside it, which cannot be read. */
  lacks: false,
}));
vi.mock('../../dev/globe/worker-data', async (original) => {
  const { town } = await import('./globe-town');
  const { EXTENT } = await import('../../dev/globe/overture');
  const home = { z: 14, x: 8549, y: 5695 };
  const made = () => town(home);
  const real = await original<typeof import('../../dev/globe/worker-data')>();
  const { Refused } = real;
  const read =
    <T>(name: string, give: (tile: TileId) => T) =>
    (_: number, tile: TileId) => {
      worker.read.push(name);
      if (worker.failing === name) return Promise.reject(new Refused('cut off', worker.gone));
      return Promise.resolve(give(tile));
    };
  const none = { buildings: [], parts: [] };
  const buildingsOf = ({ x }: TileId) => {
    if (x !== home.x) return none;
    const { buildings, parts } = made().own;
    const last = buildings.at(-1)!;
    const edge = (home.x + 1) * EXTENT;
    const geometry = last.geometry.map((ring) =>
      ring.map(([ux, uy], i): [number, number] => [i % 3 ? edge + 20 : ux, uy]),
    );
    const over = { ...last, id: 'gers-over', geometry, crosses: true };
    return { buildings: worker.lacks ? [...buildings, over] : buildings, parts };
  };
  return {
    ...real,
    loadBuildings: (job: number, tile: TileId) =>
      worker.lacks && tile.x !== home.x
        ? Promise.reject(new Refused('cut off', worker.gone))
        : read('buildings', buildingsOf)(job, tile),
    loadBase: read('base', () => made().facts),
    loadStreets: read('streets', () => made().facts),
    request: (job: number, theme: string, tile: TileId) => read(theme, () => undefined)(job, tile),
    loadCoarseBase: read('base', () => ({ ...made().facts, kept: 1, skipped: 0 })),
    loadFootprints: read('buildings', () => ({ features: made().own.buildings, skipped: 0 })),
    loadLines: read('transportation', () => ({ segments: [], seen: [new Set(), new Set()] })),
    loadCoarseHeights: (tile: TileId) => read('heights', () => made().heightAt)(0, tile),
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
vi.mock('../../src/importers/osm/index', async (original) => {
  const real = await original<typeof import('../../src/importers/osm/index')>();
  return {
    ...real,
    importOsmData: (...args: Parameters<typeof real.importOsmData>) => {
      if (worker.failing === 'importer') throw new TypeError('no way out');
      const stops = worker.stops.shift();
      if (stops) throw stops;
      return real.importOsmData(...args);
    },
  };
});
vi.mock('../../src/render3d/water', async (original) => {
  const real = await original<typeof import('../../src/render3d/water')>();
  return {
    ...real,
    buildWater: (...args: Parameters<typeof real.buildWater>) => {
      if (worker.failing === 'water') throw new Error('no water');
      return real.buildWater(...args);
    },
  };
});
const { build, neighboursOf } = await import('../../dev/globe/job-build');
const { rebuild } = await import('../../dev/globe/job-rebuild');
const { putInPlace, tableFor } = await import('../../dev/globe/replace');
const { coarse } = await import('../../dev/globe/job-coarse');
const { detail } = await import('../../dev/globe/job-detail');
const { detailLayers } = await import('../../dev/globe/detail');
const { unpack } = await import('../../dev/globe/unpack');
const { takeNews, versions } = await import('../../dev/globe/stored');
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
  worker.stops = [];
  worker.lacks = false;
  await cache.cacheClear();
  takeNews();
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
    // Neither a tile's own view nor a coarse tile has lanes.
    const lanes: Sheets = { world: { ...worldSheet, 'lanes.minor.two-way': 2 } };
    expect((await visit(job({ sheets: lanes }))).cache).toBe('hit');
    // The version of its own code, and not that of the others.
    const own = job().type === 'coarse' ? 'coarse' : 'view';
    for (const name of ['view', 'coarse', 'detail'] as const) {
      const was = versions[name];
      versions[name] = 'next';
      expect((await visit(job())).cache).toBe(name === own ? 'miss' : 'hit');
      versions[name] = was;
    }
    expect((await visit(job())).cache).toBe('hit');
  });

  it('is made anew where what is stored of it cannot be used, and stored again', async () => {
    const { messages } = await visit(job());
    takeNews();
    const [key] = [...memory.stores.get('index')!.rows.keys()];
    const again = async () => {
      const made = await visit(job());
      expect(made).toMatchObject({ cache: 'miss' });
      expect(made.messages).toEqual(messages);
      const news = takeNews()!;
      expect(news).toMatchObject({ stored: 1, read: 0, missed: 1, refused: 0 });
      expect((await visit(job())).cache).toBe('hit');
      takeNews();
      return news.causes;
    };
    // Of an older shape, under a version that was not raised.
    await cache.tilePut(key!, here, { stats: {} });
    expect(await again()).toEqual([expect.stringMatching(/could not be used.*it has no/)]);
    // A picture that cannot be decoded.
    const decode = globalThis.createImageBitmap;
    vi.stubGlobal('createImageBitmap', (from: Notes | Blob) =>
      from instanceof Blob ? Promise.reject(new Error('no picture')) : decode(from as never),
    );
    const undecoded = await visit(job());
    vi.stubGlobal('createImageBitmap', decode);
    expect(undecoded.cache).toBe('miss');
    expect(undecoded.messages).toEqual(messages);
    // And bytes that are none of the store's.
    await cache.cachePut(key!, new Uint8Array(40), 40);
    takeNews();
    expect(await again()).toHaveLength(1);
  });

  it('is read back after an edit of colours alone', async () => {
    await visit(job());
    expect((await visit(job({ sheets: blue }))).cache).toBe('hit');
  });

  it('is there although it cannot be stored, or the store cannot be read', async () => {
    const { messages } = await visit(job());
    await cache.cacheClear();
    takeNews();
    vi.spyOn(Notes.prototype, 'convertToBlob').mockRejectedValue(new Error('no picture'));
    expect((await visit(job())).messages).toEqual(messages);
    expect(takeNews()).toMatchObject({
      ...{ stored: 0, refused: 1 },
      causes: ['a tile could not be packed (Error: no picture)'],
    });
    vi.restoreAllMocks();
    memory.refuses = true;
    expect((await visit(job())).messages).toEqual(messages);
    memory.refuses = false;
    expect(takeNews()).toMatchObject({
      ...{ stored: 0, refused: 1 },
      causes: ['QuotaExceededError: the disk is full'],
    });
    expect((await cache.cacheStats()).tiles).toBe(0);
    // A store that does not answer.
    memory.hangs = true;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const slow = visit(job());
    const late = setInterval(() => vi.advanceTimersByTime(100), 1);
    const made = await slow;
    clearInterval(late);
    vi.useRealTimers();
    expect(made.messages).toEqual(messages);
    memory.hangs = false;
    expect(takeNews()).toMatchObject({
      ...{ stored: 0, refused: 2 },
      causes: ['reading took longer than 3 s', 'storing took longer than 3 s'],
    });
  });

  it('is made without the store where the page may not hash', async () => {
    vi.stubGlobal('crypto', {});
    expect((await visit(job())).cache).toBe('miss');
    expect((await visit(job())).cache).toBe('miss');
  });
});

describe('a tile’s own view', () => {
  it('is all posted before it is stored', async () => {
    worker.posted = [];
    const sent: string[][] = [];
    memory.onWrite = () => sent.push(worker.posted.map(({ type }) => type));
    await build(own());
    memory.onWrite = undefined;
    expect(sent[0]).toEqual(['first', 'complete']);
  });
  it('is another one with a picture of another size', async () => {
    await visit(own());
    expect((await visit(own({ texturePx: 1024 }))).cache).toBe('miss');
    expect((await visit(own())).cache).toBe('hit');
  });
  it('is not stored without its roads', async () => {
    worker.failing = 'transportation';
    await visit(own());
    // The page is told that it is drawn and not stored.
    expect(takeNews()).toMatchObject({ stored: 0, skipped: 1, refused: 0, causes: [] });
    worker.failing = '';
    expect((await visit(own())).cache).toBe('miss');
    expect(takeNews()).toMatchObject({ stored: 1, skipped: 0 });
    // Without the store there is nothing to say.
    worker.failing = 'transportation';
    await visit(own({ useCache: false }));
    expect(takeNews()).toBeUndefined();
  });
  it('is not stored without what the tile beside it has of a building', async () => {
    worker.lacks = true;
    await visit(own());
    expect((await visit(own())).cache).toBe('miss');
  });
  it('has no neighbour past the date line, which would never come', () => {
    const last = { z: 14, x: 2 ** 14 - 1, y: 5695 };
    const reaching = (tile: TileId) => {
      const [x, y] = [tile.x * 4096, tile.y * 4096];
      const ring = [
        [x - 5, y + 100],
        [x + 4100, y + 100],
        [x + 4100, y + 4100],
      ];
      const own = { buildings: [{ crosses: true, geometry: [ring] }], parts: [] };
      return neighboursOf(tile, own as unknown as TileBuildings).map((at) => [at.x, at.y - tile.y]);
    };
    expect(reaching(here)).toHaveLength(5);
    expect(reaching(last)).toEqual([
      [2 ** 14 - 1, 1],
      [2 ** 14 - 2, 0],
      [2 ** 14 - 2, 1],
    ]);
    expect(reaching({ ...last, x: 0 })).toEqual([
      [0, 1],
      [1, 0],
      [1, 1],
    ]);
  });
  it('says that it lacks something, where that may come yet', async () => {
    const short = async () => (await visit(own())).messages.at(-1)!.short;
    expect(await short()).toBe(false);
    await cache.cacheClear();
    worker.failing = 'transportation';
    expect(await short()).toBe(true);
    // Of an archive that is gone, but for the word that may be taken back.
    worker.gone = true;
    expect(await short()).toEqual(['transportation']);
    worker.lacks = true;
    expect(await short()).toEqual(['transportation', 'buildings']);
    worker.failing = '';
    expect(await short()).toEqual(['buildings']);
    worker.gone = false;
    expect(await short()).toBe(true);
  });
  it.each(['transportation', 'beside'])(
    'is sent whole or not at all once it is drawn without something (%s)',
    async (what) => {
      if (what === 'beside') worker.lacks = true;
      else worker.failing = what;
      await expect(visit(own({ whole: true }))).rejects.toThrow('cut off');
      expect(worker.posted).toEqual([]);
      worker.failing = '';
      worker.lacks = false;
      const { messages } = await visit(own({ whole: true }));
      expect(messages.map(({ type }) => type)).toEqual(['first', 'complete']);
      expect(messages[1]!.short).toBe(false);
    },
  );
});

/** Patches on one of the town's houses. */
const patched = (set: PatchValues, tile: TileId, ref = 'osm:way/200') =>
  patchesAt(here, set, ref).at(tile);
/** A set of one patch, anchored at the house's place in a tile. */
const patchesAt = (tile: TileId, set: PatchValues, ref = 'osm:way/200') => {
  const { lon, lat } = unitToLonLat(tile.x * 4096 + 2250, tile.y * 4096 + 1716);
  const header = { id: 'a', licence: 'CC0-1.0', credit: 'A', source: 'B', date: '2026-12-01' };
  const patches = [{ ref, anchor: [lon, lat], set }];
  return patchSet([readPatchFile(JSON.stringify({ header, patches }))]);
};

describe('a tile with patches', () => {
  type Picks = { ref: string; topM: number; facts: object }[];
  const first = ({ messages }: Visit) =>
    messages[0] as unknown as { picks: Picks; patches: { hash: string; applied: object[] } };

  it('is made anew for each set of patches, and keeps what became of them', async () => {
    await visit(own());
    const patches = patched({ height: 25 }, here);
    const made = await visit(own({ patches }));
    expect(made.cache).toBe('miss');
    expect(first(made).picks.find(({ ref }) => ref === 'osm:way/200')).toMatchObject({ topM: 25 });
    const again = await visit(own({ patches }));
    expect(again.cache).toBe('hit');
    expect(first(again).patches).toEqual(first(made).patches);
    expect(first(again).patches).toMatchObject({
      hash: patches.hash,
      applied: [{ file: 'a', ref: 'osm:way/200' }],
      unmatched: [],
    });
    expect((await visit(own({ patches: patched({ height: 26 }, here) }))).cache).toBe('miss');
    // A patch that finds nothing is one of the tile's, too.
    const lost = patched({ height: 26 }, here, 'osm:way/99');
    await visit(own({ patches: lost }));
    const known = await visit(own({ patches: lost }));
    expect(known.cache).toBe('hit');
    expect(first(known).patches).toMatchObject({ unmatched: [{ ref: 'osm:way/99' }] });
    expect((await visit(own())).cache).toBe('hit');
  });

  it('is read back for a patch that only paints: the page paints it (palette.ts)', async () => {
    await visit(own());
    const painted = await visit(own({ patches: patched({ roofColour: '#112233' }, here) }));
    expect(painted.cache).toBe('hit');
  });

  it('says what it was built by, stored or not (rebuild.ts)', async () => {
    const usesOf = ({ messages }: Visit) => messages[0]!.uses as Uses;
    const made = usesOf(await visit(own()));
    expect(made.classes).toMatchObject({ house: 30, garage: 1 });
    expect(made.generators).toMatchObject({ view: versions.view, facts: versions.facts });
    expect(usesOf(await visit(own()))).toEqual(made);
    const coarseOnes = usesOf(await visit(far()));
    expect(coarseOnes.generators).toMatchObject({ coarse: versions.coarse });
    expect(coarseOnes.classes.house).toBeGreaterThan(0);
  });

  it('is one tile of the store at a coarse level, whose boxes alone are patched', async () => {
    const children = [here];
    const top = ({ messages }: Visit) => {
      const { array } = (messages[0]!.buildings as Packed).attributes.position!;
      return Math.max(...(array as Float32Array).filter((_, i) => i % 3 === 1));
    };
    const plain = await visit(far({ children }));
    const tall = await visit(far({ children, patches: patched({ height: 200 }, over) }));
    expect(tall.cache).toBe('hit');
    expect(top(tall)).toBeGreaterThan(top(plain) + 100);
    // Read from the store or made, a patch that paints gives the same.
    const patches = patched({ roofColour: '#112233' }, over);
    const stored = await visit(far({ children, patches }));
    await cache.cacheClear();
    const made = await visit(far({ children, patches }));
    expect([stored.cache, made.cache]).toEqual(['hit', 'miss']);
    expect(stored.messages).toEqual(made.messages);
    expect(stored.messages).not.toEqual(plain.messages);
  });
});

describe('a tile after an edit of a shape', () => {
  type First = { buildings: Packed; picks: { ref: string }[]; patches: object; uses: Uses };
  const first = async (more: Partial<BuildJob>) =>
    (await visit(own(more))).messages[0] as unknown as First;
  const anew = async (more: Partial<RebuildJob>) => {
    worker.posted = [];
    worker.read = [];
    const job: RebuildJob = {
      ...{ type: 'rebuild', id: 2, tile: here, detail: 'near', sheets: world },
      ...{ changed: [], count: undefined, read: undefined },
      ...more,
    };
    await rebuild(job);
    expect(worker.posted).toHaveLength(1);
    return worker.posted[0] as unknown as RebuiltMessage;
  };

  it('has the buildings of it alone made, and is then as one that is built so', async () => {
    const old = await first({});
    const patches = patched({ height: 13 }, here);
    const at = old.picks.findIndex(({ ref }) => ref === 'osm:way/200');
    const table = tableFor(old.buildings),
      { read } = old.uses;
    const count = old.picks.length;
    const made = await anew({ patches, changed: [at], table, count, read });
    expect([...new Set(worker.read)].sort()).toEqual(['buildings', 'heights']);
    expect(made.picks.map(({ at: place }) => place)).toEqual([at]);
    const now = await first({ patches, useCache: false });
    putInPlace(old.buildings, made.replacement!);
    const bytes = ({ attributes, index, surfaces, painting }: Packed) => ({
      ...{ attributes, index, surfaces },
      ...{ texels: painting!.texels, buildings: painting!.buildings },
    });
    expect(bytes(old.buildings)).toEqual(bytes(now.buildings));
    expect(made.picks[0]!.pick).toEqual(now.picks[at]);
    expect(made).toMatchObject({ patches: now.patches, uses: now.uses });
  });

  it('has all of them made where the page cannot say where they are', async () => {
    const now = await first({ sheets: taller });
    const { read } = now.uses,
      count = now.picks.length;
    const made = await anew({ sheets: taller, changed: [3], count, read });
    expect(made).toMatchObject({ unfit: 'table' });
    expect(made.replacement).toBeUndefined();
    expect(made.buildings).toEqual(now.buildings);
    expect(made.picks.map(({ pick }) => pick)).toEqual(now.picks);
  });

  it('is not made of other facts than the tile: the job says so', async () => {
    const { uses, picks } = await first({});
    const { read } = uses,
      count = picks.length;
    const other = { ...read!, buildings: '0' },
      lower = { ...read!, ground: '0' };
    const unlike = { type: 'unlike', id: 2, tile: here };
    for (const read of [other, lower, undefined])
      expect(await anew({ changed: [0], count, read })).toEqual({ ...unlike, why: 'read' });
    for (const n of [count - 1, count + 1])
      expect(await anew({ changed: [0], count: n, read })).toEqual({ ...unlike, why: 'count' });
  });

  it('is not made by half: the job fails without the tile beside it', async () => {
    worker.lacks = true;
    await expect(anew({ changed: [0] })).rejects.toThrow('cut off');
  });
});

describe('a coarse tile', () => {
  const boxesOf = ({ messages }: Visit) =>
    (messages[0]!.buildings as Packed | undefined)?.attributes.position!.array.byteLength;

  it('has the boxes of the tiles at hand, stored or not', async () => {
    const bare = await visit(far());
    expect(boxesOf(bare)).toBeUndefined();
    const children = [here];
    const second = await visit(far({ children }));
    expect(second.cache).toBe('hit');
    expect(boxesOf(second)).toBeGreaterThan(0);
    // And what was made with boxes is stored without them.
    await cache.cacheClear();
    const made = await visit(far({ children }));
    expect(made).toMatchObject({ cache: 'miss' });
    expect(made.messages).toEqual(second.messages);
    expect(boxesOf(await visit(far()))).toBeUndefined();
  });

  it('comes from the store in the colours of now, its towns too', async () => {
    const children = [here];
    await visit(far({ children }));
    const stored = await visit(far({ children, sheets: blue }));
    await cache.cacheClear();
    const made = await visit(far({ children, sheets: blue }));
    expect([stored.cache, made.cache]).toEqual(['hit', 'miss']);
    expect(stored.messages).toEqual(made.messages);
  });
});

describe('the near detail', () => {
  const near = (more: Partial<DetailJob> = {}): DetailJob => ({
    type: 'detail',
    ...{ id: 1, tile: here, release, sheets: world, useCache: true },
    layers: [...detailLayers],
    ...{ cells: 160, landCover: false, crowns: 'kit' },
    ...more,
  });
  const run = async (job: DetailJob) => {
    worker.read = [];
    worker.posted = [];
    await detail(job);
    const sent = worker.posted as unknown as (PartMessage | DetailMessage)[];
    return {
      parts: sent.filter((message) => message.type === 'part'),
      stats: (sent.at(-1) as DetailMessage).stats,
      read: worker.read,
    };
  };
  type Parts = Awaited<ReturnType<typeof run>>['parts'];
  /** All of the parts but their buffers and when they were made. */
  const plain = (parts: Parts) =>
    parts.map(({ layer, ...rest }) => ({ ...rest, atMs: 0, layer: { ...layer, buffers: [] } }));
  /** The furthest that a mesh's corner is from where it was, metres. */
  const furthest = (was: Parts, is: Parts) => {
    let most = 0;
    was.forEach(({ layer }, i) => {
      for (const { attributes } of layer.geometries) {
        const at = attributes.position!.array;
        const [a, b] = [layer, is[i]!.layer].map(
          ({ buffers }) => new Float32Array(buffers[at.buffer]!, at.offset, at.length),
        ) as [Float32Array, Float32Array];
        a.forEach((value, k) => (most = Math.max(most, Math.abs(value - b[k]!))));
      }
    });
    return most;
  };

  it('is read back on the second visit: every part at once, and nothing is fetched', async () => {
    const first = await run(near());
    expect(first.stats).toMatchObject({ ok: true, cache: 'miss' });
    expect(new Set(first.parts.map(({ name }) => name))).toEqual(new Set(detailLayers));
    const seconds = first.parts.filter(({ rest }) => rest).map(({ name }) => name);
    expect(seconds).toEqual(['streets', 'decor', 'bridges']);
    expect(first.parts).toHaveLength(detailLayers.length + seconds.length);
    const second = await run(near()),
      third = await run(near());
    expect(second.read).toEqual([]);
    expect(second.stats).toMatchObject({ ok: true, cache: 'hit', counts: first.stats.counts });
    expect(new Set(second.parts.map(({ atMs }) => atMs)).size).toBe(1);
    expect(plain(second.parts)).toEqual(plain(first.parts));
    expect(furthest(first.parts, second.parts)).toBeLessThan(6e-4);
    expect(third.parts.map(({ layer }) => layer)).toEqual(second.parts.map(({ layer }) => layer));
    for (const { layer } of second.parts) expect(() => unpack(layer)).not.toThrow();
  });

  it.each([
    ['of a tile', undefined],
    ['of quarters', [1, 0, 3, 2]],
  ])('%s has both parts of its streets, stored or not', async (_, quarters) => {
    const first = await run(near({ quarters, layers: ['streets', 'ground'] }));
    const second = await run(near({ quarters, layers: ['streets', 'ground'] }));
    expect([first.stats.cache, second.stats.cache]).toEqual(['miss', 'hit']);
    const streets = ({ parts }: { parts: Parts }) =>
      parts
        .filter(({ name }) => name === 'streets')
        .map(({ block, rest, layer }) => ({ block, rest, objects: layer.objects.length }));
    expect(streets(second)).toEqual(streets(first));
    expect(streets(second).map(({ block, rest }) => [block, rest])).toEqual(
      (quarters ?? [0]).flatMap((block) => [
        [block, undefined],
        [block, true],
      ]),
    );
    // A quarter may have no kerb or path, but not all of them.
    for (const part of [undefined, true])
      expect(streets(second).some(({ rest, objects }) => rest === part && objects > 0)).toBe(true);
  });

  it('sends some layers of some quarters alone after an edit, stored or not', async () => {
    const layers: DetailJob['layers'] = ['buildings', 'bridges', 'decor'];
    const only = { layers, blocks: [1, 2] };
    const quarters = [1, 0, 3, 2];
    const named = ({ parts }: { parts: Parts }) =>
      parts.map(({ name, block, rest }) => `${name} ${block}${rest ? ' rest' : ''}`);
    const made = await run(near({ quarters, only }));
    expect(made.stats).toMatchObject({ ok: true, cache: 'miss' });
    // Of the bridges and the decor the part that reads the buildings.
    expect(named(made)).toEqual([
      ...['buildings 1', 'decor 1 rest', 'bridges 1 rest'],
      ...['buildings 2', 'decor 2 rest', 'bridges 2 rest'],
    ]);
    expect(made.parts.some(({ density }) => density)).toBe(false);
    // Half a near detail is not kept.
    expect((await cache.cacheStats()).tiles).toBe(0);
    const whole = await run(near({ quarters }));
    expect(whole.stats.cache).toBe('miss');
    const read = await run(near({ quarters, only }));
    expect(read.stats).toMatchObject({ ok: true, cache: 'hit' });
    expect(named(read)).toEqual(named(made));
    expect(read.stats.uses).toEqual(made.stats.uses);
    expect(plain(read.parts)).toEqual(plain(made.parts));
  });

  it('is kept by quarters where it is built in quarters, and read in the order asked for', async () => {
    await run(near());
    const first = await run(near({ quarters: [2, 0, 3, 1] }));
    expect(first.stats.cache).toBe('miss');
    expect((await cache.cacheStats()).tiles).toBe(5);
    const second = await run(near({ quarters: [1, 3, 0, 2] }));
    expect(second.stats.cache).toBe('hit');
    expect([...new Set(second.parts.map(({ block }) => block))]).toEqual([1, 3, 0, 2]);
    const sorted = (parts: Parts) => [...parts].sort((a, b) => a.block - b.block);
    expect(plain(sorted(second.parts))).toEqual(plain(sorted(first.parts)));
    expect(furthest(sorted(first.parts), sorted(second.parts))).toBeLessThan(6e-4);
    // One quarter gone: the tile is built.
    const rows = memory.stores.get('index')!.rows;
    rows.delete([...rows.keys()].at(-1)!);
    memory.stores.get('tiles')!.rows.delete([...memory.stores.get('tiles')!.rows.keys()].at(-1)!);
    expect((await run(near({ quarters: [0, 1, 2, 3] }))).stats.cache).toBe('miss');
  });

  it('is built anew for whatever changes it, its colours too', async () => {
    await run(near());
    const others: Partial<DetailJob>[] = [
      { release: '2027-01-20.0' },
      { sheets: taller },
      { sheets: blue },
      { sheets: { world: { ...worldSheet, 'lanes.minor.two-way': 2 } } },
      { cells: 80 },
      { landCover: true },
      { crowns: 'model' },
      { layers: ['streets'] },
      { patches: patched({ height: 25 }, here) },
      { patches: patched({ roofColour: '#112233' }, here) },
    ];
    for (const other of others) expect((await run(near(other))).stats.cache).toBe('miss');
    const was = versions.detail;
    versions.detail = 'next';
    expect((await run(near())).stats.cache).toBe('miss');
    versions.detail = was;
    // A rule that the coarse ground alone reads is none of its own, nor is the order of the layers.
    const ground: Sheets = { world: { ...worldSheet, 'urban.built-missing': 0.01 } };
    const layers = [...detailLayers].reverse();
    expect((await run(near({ sheets: ground, layers }))).stats.cache).toBe('hit');
  });

  it('is built anew for the shapes of the buildings beside it, not for their colours', async () => {
    const corner = (x: number, y: number): [number, number] => {
      const { lon, lat } = unitToLonLat((here.x + x) * 4096, (here.y + y) * 4096);
      return [lon, lat];
    };
    const region = (sheet: Partial<Sheets['world']>): Sheets => ({
      ...world,
      region: {
        ...{ name: 'beside', sheet },
        polygon: [corner(1.2, 0.2), corner(1.8, 0.2), corner(1.8, 0.8), corner(1.2, 0.8)],
      },
    });
    await run(near());
    const again = async (more: Partial<DetailJob>) => (await run(near(more))).stats.cache;
    expect(await again({ sheets: region({ 'roof.colour': { '#2255cc': 1 } }) })).toBe('hit');
    expect(await again({ sheets: region({ 'height.default': 14 }) })).toBe('miss');
    // What the page gives a job: the patches of the nine tiles.
    const round = (set: PatchValues) =>
      patchesAt({ ...here, x: here.x + 2 }, set, 'osm:way/9').round(here);
    expect(await again({ patches: round({ roofColour: '#112233' }) })).toBe('hit');
    expect(await again({ patches: round({ height: 25 }) })).toBe('miss');
  });

  it('is built anew where what is stored of it cannot be used', async () => {
    const { parts } = await run(near());
    const [key] = [...memory.stores.get('index')!.rows.keys()];
    await cache.tilePut(key!, here, { parts: [{ layer: {}, about: {} }], stats: { ok: true } });
    const again = await run(near());
    expect(again.stats).toMatchObject({ ok: true, cache: 'miss' });
    expect(plain(again.parts)).toEqual(plain(parts));
    expect((await run(near())).stats.cache).toBe('hit');
  });

  it('is not stored if a tile beside it could not be read', async () => {
    worker.lacks = true;
    // It is not made without it either (job-detail.ts).
    await expect(run(near())).rejects.toThrow('facts of 14/8548/5695');
    expect(await cache.cacheStats()).toMatchObject({ tiles: 0 });
    worker.lacks = false;
    expect((await run(near())).stats.cache).toBe('miss');
  });

  it('is not stored without one of its layers, and that is counted', async () => {
    worker.failing = 'water';
    const { stats } = await run(near());
    expect(stats.errors).toHaveLength(1);
    expect(takeNews()).toMatchObject({ stored: 0, skipped: 1, refused: 0, causes: [] });
    worker.failing = '';
    expect((await run(near())).stats.cache).toBe('miss');
    expect(takeNews()).toMatchObject({ stored: 1, skipped: 0 });
  });

  it('is stored without what the importer stops on, which it would the next time too', async () => {
    worker.failing = 'importer';
    const { stats } = await run(near());
    expect(stats.errors).toHaveLength(1);
    expect(takeNews()).toMatchObject({ stored: 1, skipped: 0 });
    const again = await run(near());
    // What it lacks is still said.
    expect(again.stats).toMatchObject({ cache: 'hit', errors: stats.errors });
  });

  it('is not stored if one quarter ran out of room, though the errors read alike', async () => {
    // Each quarter is tried twice, and the error tells of the first try.
    const data = new TypeError('no way out');
    worker.stops = [data, data, data, new RangeError('Array buffer allocation failed')];
    const { stats } = await run(near({ quarters: [0, 1], layers: ['streets', 'ground'] }));
    expect(worker.stops).toEqual([]);
    expect(stats.errors).toHaveLength(2);
    expect(stats.errors[0]).toBe(stats.errors[1]);
    expect(takeNews()).toMatchObject({ stored: 0, skipped: 1 });
    // Both stopped by the data.
    worker.stops = [data, data, data, data];
    await run(near({ quarters: [0, 1], layers: ['streets', 'ground'] }));
    expect(takeNews()).toMatchObject({ skipped: 0 });
  });

  it('is there although it cannot be stored', async () => {
    const { parts } = await run(near());
    await cache.cacheClear();
    takeNews();
    memory.refuses = true;
    const again = await run(near());
    memory.refuses = false;
    expect(takeNews()).toMatchObject({
      ...{ stored: 0, refused: 1 },
      causes: ['QuotaExceededError: the disk is full'],
    });
    expect(again.stats).toMatchObject({ ok: true, cache: 'miss' });
    expect(plain(again.parts)).toEqual(plain(parts));
  });
});
