// Prototype (not for main): how the worker answers a job that failed (dev/globe/worker.ts). Heights
// that did not come are told from facts that cannot be drawn, since only the first are asked again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../dev/globe/jobs', async () => {
  const { loadBuildings, loadCoarseHeights } = await import('../../dev/globe/worker-data');
  return {
    jobs: {
      heights: ({ tile }: { tile: { z: number; x: number; y: number } }) => loadCoarseHeights(tile),
      buildings: ({ id, tile }: { id: number; tile: { z: number; x: number; y: number } }) =>
        loadBuildings(id, tile),
      broken: () => Promise.reject(new TypeError('no such ring')),
    },
  };
});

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

describe('the tiles a worker has decoded', () => {
  /** Reads the buildings of a tile, and says whether the worker asked the page for them. */
  const asks = async (x: number) => {
    const id = ++next;
    const done = scope.onmessage({ data: { type: 'buildings', id, tile: { z: 14, x, y: 0 } } });
    await vi.waitFor(() => new Promise((resolve) => setTimeout(resolve)));
    const need = posted.find(({ type }) => type === 'need');
    posted.length = 0;
    if (need) await scope.onmessage({ data: { type: 'have', id: need.id } });
    await done;
    return Boolean(need);
  };

  it('are kept for the next job, as many as two near details of tiles side by side read', async () => {
    for (let x = 0; x < 12; x++) expect(await asks(x)).toBe(true);
    expect(await asks(0)).toBe(false);
    expect(await asks(100)).toBe(true);
    // The one not read for longest went.
    expect(await asks(1)).toBe(true);
    expect(await asks(0)).toBe(false);
  });

  it('are dropped when the page says so', async () => {
    expect(await asks(200)).toBe(true);
    expect(await asks(200)).toBe(false);
    await scope.onmessage({ data: { type: 'forget' } });
    expect(await asks(200)).toBe(true);
    // No job was meant: nothing is answered.
    expect(posted).toEqual([]);
  });
});
