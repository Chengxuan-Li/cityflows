// Prototype (not for main): how the worker answers a job that failed (dev/globe/worker.ts). Heights
// that did not come are told from facts that cannot be drawn, since only the first are asked again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TileId } from '../../dev/globe/overture';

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
  const asks = async (...reads: number[]) => {
    const id = ++next;
    const done = scope.onmessage({ data: { type: 'buildings', id, tiles: reads.map(tile) } });
    let over = false;
    void done.then(() => (over = true));
    let needs = 0;
    while (!over) {
      await new Promise((resolve) => setTimeout(resolve));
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
    expect(await asks(...round, ...round)).toBe(9);
  });

  it('are not kept once it is over', async () => {
    expect(await asks(0)).toBe(1);
    expect(await asks(0)).toBe(1);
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
});
