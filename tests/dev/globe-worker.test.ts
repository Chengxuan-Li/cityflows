// Prototype (not for main): how the worker answers a job that failed (dev/globe/worker.ts). Heights
// that did not come are told from facts that cannot be drawn, since only the first are asked again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXTENT, WORLD, type TileId } from '../../dev/globe/overture';
import { isCoarseBase } from '../../dev/globe/worker-data';

vi.mock('../../dev/globe/jobs', async () => {
  const { loadBuildings, loadCoarseHeights } = await import('../../dev/globe/worker-data');
  return {
    jobs: {
      heights: ({ tile }: { tile: { z: number; x: number; y: number } }) => loadCoarseHeights(tile),
      buildings: async ({ id, tiles }: { id: number; tiles: TileId[] }) => {
        for (const tile of tiles) await loadBuildings(id, tile);
      },
      broken: () => Promise.reject(new TypeError('no such ring')),
      detail: () => Promise.resolve(),
      cache: () => Promise.resolve(),
    },
  };
});

const swept = vi.hoisted(() => ({ times: 0 }));
vi.mock('../../dev/globe/sweep', () => ({ sweep: () => void swept.times++ }));

const posted: { type: string; id: number; message: string; late: boolean }[] = [];
const scope = {
  postMessage: (message: (typeof posted)[number]) => void posted.push(message),
  onmessage: undefined as unknown as (event: object) => Promise<void>,
};
let next = 0;
const run = async (type: string) => {
  const id = ++next;
  await scope.onmessage({ data: { type, id, tile: { z: 12, x: 2146, y: 1387 } } });
  return posted.find((message) => message.id === id)!;
};

beforeEach(async () => {
  vi.stubGlobal('self', scope);
  await import('../../dev/globe/worker');
});
afterEach(() => {
  vi.unstubAllGlobals();
  posted.length = 0;
});

const cutOff = () =>
  new Response(new ReadableStream({ start: (body) => body.error(new TypeError('network error')) }));
it.each<[string, () => Promise<Response>]>([
  ['passed the time limit', () => Promise.reject(new DOMException('slow', 'TimeoutError'))],
  ['was reset', () => Promise.reject(new TypeError('Failed to fetch'))],
  ['was cut off in its body', () => Promise.resolve(cutOff())],
  ['got a 503', () => Promise.resolve(new Response('', { status: 503 }))],
])('says that a height tile %s, so that the tile is tried again', async (_, answer) => {
  vi.stubGlobal('fetch', answer);
  const message = await run('heights');
  expect(message).toMatchObject({ type: 'error', late: true });
  expect(message.message).toContain('height tile ');
});

it('does not say so of facts that cannot be drawn', async () => {
  expect(await run('broken')).toMatchObject({ type: 'error', late: false });
});

it.each([
  [{ refused: 'the host is away' }, true],
  [{ refused: 'the archive is gone', gone: true }, false],
])('tells a tile that may come later from one that never will (%o)', async (answer, late) => {
  const id = ++next;
  const done = scope.onmessage({ data: { type: 'buildings', id, tiles: [{ z: 14, x: 1, y: 1 }] } });
  await vi.waitFor(() => expect(posted).toHaveLength(1));
  await scope.onmessage({ data: { type: 'have', id: posted[0]!.id, ...answer } });
  await done;
  expect(posted[1]).toMatchObject({ type: 'error', id, late });
  expect(posted[1]!.message).toContain(answer.refused);
});

describe('the tiles a worker has decoded', () => {
  const tile = (x: number) => ({ z: 14, x, y: 0 });
  /** Runs a job that reads the buildings of some tiles, and counts how often the page is asked for one. */
  const asks = async (reads: number[], meanwhile = () => Promise.resolve()) => {
    const id = ++next;
    const done = scope.onmessage({ data: { type: 'buildings', id, tiles: reads.map(tile) } });
    let over = false;
    void done.then(() => (over = true));
    let needs = 0;
    while (!over) {
      await new Promise((resolve) => setTimeout(resolve));
      await meanwhile();
      for (const need of posted.splice(0)) {
        expect(need.type).toBe('need');
        needs++;
        await scope.onmessage({ data: { type: 'have', id: need.id } });
      }
    }
    return needs;
  };

  it('are read once for a job, a tile and all that are beside it', async () => {
    const round = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    expect(await asks([...round, ...round])).toBe(9);
  });

  it('stay while the page asks what is stored in the middle of a job', async () => {
    const stats = () => scope.onmessage({ data: { type: 'cache', id: ++next } });
    expect(await asks([0, 1, 0, 1, 0], stats)).toBe(2);
  });

  it('are not kept once it is over', async () => {
    expect(await asks([0])).toBe(1);
    expect(await asks([0])).toBe(1);
  });
});

describe('the garbage of a worker', () => {
  it('is collected after every job, whatever became of it, before the next one', async () => {
    for (const type of ['detail', 'broken', 'unknown']) {
      swept.times = 0;
      await run(type);
      expect(swept.times).toBe(1);
    }
  });

  it('is collected at once of a city that it is to forget, and that alone', async () => {
    const { kept, forgetMessage } = await import('../../dev/globe/kept');
    const near = { z: 14, x: 8549, y: 5695 };
    const basis = { tile: near, release: 'test', landCover: false, quartered: false };
    const compiled = { roads: [], lanes: [], movements: [], nodes: [], walk: { links: [] } };
    kept.claim(basis);
    const core = { city: {}, compiled, waters: [], outlines: new Float64Array(0) };
    kept.keep(basis, {} as never, 0, core as never);
    // The jobs of others leave it, and so does the sweep after them.
    await run('detail');
    expect(kept.of(basis, [0])).toBeDefined();
    swept.times = 0;
    await scope.onmessage({ data: forgetMessage({ ...near, x: 1 }) });
    expect([swept.times, kept.of(basis, [0]) === undefined]).toEqual([0, false]);
    await scope.onmessage({ data: forgetMessage(near) });
    expect([swept.times, kept.of(basis, [0]) === undefined]).toEqual([1, true]);
    // It is no job: nobody waits for an answer.
    expect(posted.filter(({ id }) => id === 0)).toEqual([]);
  });

  it('is none after a look at the store, which may come in the middle of another job', async () => {
    swept.times = 0;
    await run('cache');
    expect(swept.times).toBe(0);
  });
});

describe('the heights beside the date line', () => {
  it('are those of the other side', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      urls.push(new URL(url).pathname);
      return Promise.resolve(new Response('picture'));
    });
    vi.stubGlobal('createImageBitmap', () => Promise.resolve({ close: () => {} }));
    // Every pixel 100 m high (`readRaster`).
    const data = new Uint8ClampedArray(512 * 512 * 4).map((_, i) => [128, 100, 0, 255][i % 4]!);
    const context = { drawImage: () => {}, getImageData: () => ({ data }) };
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        getContext = () => context;
      },
    );
    const { heightAt, loadHeights } = await import('../../dev/globe/worker-data');
    const y = 5693;
    await loadHeights({ z: 14, x: 2 ** 14 - 1, y });
    expect(urls.sort()).toEqual(['/12/0/1423.webp', '/12/4095/1423.webp']);
    const row = (y + 0.5) * EXTENT;
    expect([WORLD - 300, WORLD - 1, WORLD, WORLD + 300].map((ux) => heightAt(ux, row))).toEqual([
      100, 100, 100, 100,
    ]);
    await loadHeights({ z: 14, x: 0, y });
    expect([-300, -1, 0, 300].map((ux) => heightAt(ux, row))).toEqual([100, 100, 100, 100]);
    // Past the pole there is nothing, and nothing is asked.
    urls.length = 0;
    await loadHeights({ z: 14, x: 5001, y: 0 });
    expect(urls).toEqual(['/12/1250/0.webp']);
  });
});

describe('what a coarse tile takes of the base layers', () => {
  const POLYGON = 3,
    LINE = 2;
  it('is areas that say what they are, and rivers', () => {
    expect(isCoarseBase('land_cover', POLYGON, { subtype: 'forest' })).toBe(true);
    expect(isCoarseBase('land_use', POLYGON, { class: 'park' })).toBe(true);
    expect(isCoarseBase('land', POLYGON, {})).toBe(false);
    expect(isCoarseBase('water', LINE, { class: 'river' })).toBe(true);
    expect(isCoarseBase('water', LINE, {})).toBe(false);
    expect(isCoarseBase('land_use', LINE, { class: 'track' })).toBe(false);
    expect(isCoarseBase('water', 1, { class: 'spring' })).toBe(false);
  });
});
