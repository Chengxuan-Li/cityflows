// Prototype (not for main): the order of work, its fetches, retries and cancelling
// (dev/globe/queue.ts, cancel.ts), and the reader of the archives under it (fetcher.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  JobCancelled,
  cancelJob,
  cancelMessage,
  checkpoint,
  isCancelled,
  jobEnded,
  jobStarted,
} from '../../dev/globe/cancel';
import { Fetcher, GONE_PAUSES_MS } from '../../dev/globe/fetcher';
import { EXTENT, tileKey, type TileId } from '../../dev/globe/overture';
import {
  Estimates,
  FETCH_MS,
  MAX_FETCHES,
  OutOfTime,
  RequestQueue,
  Unwanted,
  bytesFor,
  priorityOf,
  retryAfter,
  type Fetched,
  type Source,
  type TileRequest,
} from '../../dev/globe/queue';
import type { Level } from '../../dev/globe/select';

const centre: TileId = { z: 14, x: 8549, y: 5695 };
const at = (dx: number, dy = 0): TileId => ({ z: 14, x: centre.x + dx, y: centre.y + dy });

const view = { ux: (centre.x + 0.5) * EXTENT, uy: (centre.y + 0.5) * EXTENT, heightM: 0 };
const ask = (
  level: Level,
  tile: TileId = centre,
  rest: Partial<TileRequest> = {},
): TileRequest => ({
  key: `${level}/${tileKey(tile)}`,
  level,
  tile,
  sources: [{ theme: level === 'N' ? 'near' : 'buildings', tile }],
  ...rest,
});

interface Sent {
  name: string;
  signal: AbortSignal;
  arrive(bytes?: number): Promise<void>;
  fail(error?: Error): Promise<void>;
}

/** A queue whose fetches are settled by hand, and which takes no notice of an abort, as the worst
 * of fetches would. */
function rig(options: { workers?: string[]; cached?: (source: Source) => boolean } = {}) {
  const sent: Sent[] = [];
  const started: { worker: string; id: number; key: string }[] = [];
  const cancelled: { worker: string; id: number }[] = [];
  const lost: string[] = [];
  const heard: number[] = [];
  const queue = new RequestQueue<TileRequest, string>({
    workers: options.workers ?? [],
    cached: options.cached,
    fetch: (source, signal) =>
      new Promise<Fetched>((resolve, reject) => {
        const settled = () => vi.advanceTimersByTimeAsync(0).then(() => undefined);
        sent.push({
          name: `${source.theme}/${tileKey(source.tile)}`,
          signal,
          arrive: (bytes = 1000) => {
            resolve({ data: new ArrayBuffer(8), bytes });
            return settled();
          },
          fail: (error = new Error('connection reset')) => {
            reject(error);
            return settled();
          },
        });
      }),
    start: (worker, id, item) => started.push({ worker, id, key: item.key }),
    cancel: (worker, id) => cancelled.push({ worker, id }),
    lost: ({ key }, error) => lost.push(`${key}: ${error.message}`),
    onAway: () => heard.push(performance.now()),
  });
  const names = () => sent.map((s) => s.name);
  return { queue, sent, started, cancelled, lost, heard, names };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('priority', () => {
  it('is the distance less the camera height, with handicaps by level and out of view', () => {
    expect(priorityOf('L1', true, 1500, 400)).toBe(1100);
    expect(priorityOf('L1', true, 300, 400)).toBe(0);
    expect(priorityOf('L1', false, 1500, 400) - priorityOf('L1', true, 1500, 400)).toBe(2000);
    // Half the world away and out of view, a coarse tile still goes before the nearest L1.
    for (const level of ['L2', 'L3', 'L4', 'L5'] as const)
      expect(priorityOf(level, false, 2e7, 0)).toBeLessThan(priorityOf('L1', true, 0, 0));
    expect(priorityOf('L1', false, 20000, 0)).toBeLessThan(priorityOf('L1-plain', true, 0, 0));
    expect(priorityOf('L1-plain', false, 20000, 0)).toBeLessThan(priorityOf('N', true, 0, 0));
  });

  it('lets fewer bytes be in flight the later the class', () => {
    expect(bytesFor(priorityOf('L4', true, 9e5, 0))).toBe(4e6);
    expect([0, 1500, 9000].map(bytesFor)).toEqual([4e6, 2.5e6, 1.5e6]);
  });
});

describe('RequestQueue', () => {
  it('serves a mixed set coarse first, then L1 by distance and view, then N', async () => {
    const { queue, sent, names } = rig();
    queue.want(
      [
        ask('N'),
        ask('L1', at(2)),
        ask('L1', at(1), { inView: false }),
        ask('L1'),
        ask('L3', { z: 10, x: centre.x >> 4, y: centre.y >> 4 }),
        ask('L1-plain', at(0, 1)),
      ],
      view,
    );
    for (let k = 0; k < sent.length; k++) await sent[k]!.arrive();
    expect(names()).toEqual([
      `buildings/10/${centre.x >> 4}/${centre.y >> 4}`,
      `buildings/${tileKey(centre)}`,
      `buildings/${tileKey(at(2))}`,
      `buildings/${tileKey(at(1))}`,
      `buildings/${tileKey(at(0, 1))}`,
      `near/${tileKey(centre)}`,
    ]);
  });

  it('measures across the antimeridian', () => {
    const { queue, names } = rig();
    const west = { z: 14, x: 2 ** 14 - 1, y: 5000 },
      east = { z: 14, x: 3, y: 5000 };
    queue.want([ask('L1', east), ask('L1', west)], { ux: 100, uy: 5000.5 * EXTENT, heightM: 0 });
    expect(names()[0]).toBe(`buildings/${tileKey(west)}`);
  });

  it('keeps at most 8 fetches in flight, and ranks what waits again', async () => {
    const { queue, sent, names } = rig();
    const row = Array.from({ length: 12 }, (_, k) => ask('L1', at(k)));
    const small = row.map((r) => ({ ...r, sources: [{ theme: 'small', tile: r.tile }] }));
    for (let k = 0; k < 60; k++) queue.estimates.seen({ theme: 'small', tile: centre }, 1);
    queue.want(small, view);
    expect(sent).toHaveLength(MAX_FETCHES);
    // The camera goes to the far end of the row: what waits there goes next.
    queue.want(small, { ...view, ux: view.ux + 11 * EXTENT });
    await sent[3]!.arrive();
    expect(names()[8]).toBe(`small/${tileKey(at(11))}`);
    expect(queue.stats().loading).toBe(MAX_FETCHES);
  });

  it('holds the bytes in flight to the cap of the best that waits', async () => {
    const { queue, sent } = rig();
    const big = (k: number) => ask('L1', at(k), { sources: [{ theme: 'big', tile: at(k) }] });
    for (let k = 0; k < 60; k++) queue.estimates.seen({ theme: 'big', tile: centre }, 1.6e6);
    queue.want([0, 1, 2, 3, 4].map(big), view);
    // Two of 1.6 MB fit under 4 MB while the best that waits is near; the third would pass it.
    expect(sent).toHaveLength(2);
    expect(queue.stats().loadingBytes).toBeLessThanOrEqual(4e6);
    // The next is over 1 km away: 2.5 MB, which one more beside the one in flight would pass.
    await sent[0]!.arrive(1.6e6);
    expect(sent).toHaveLength(2);
    // One larger than any cap still goes when nothing else is in flight.
    await sent[1]!.arrive(1.6e6);
    expect(sent).toHaveLength(3);
  });

  it('learns nothing of sizes from a tile that did not come over the link', async () => {
    const { queue, sent } = rig();
    const before = queue.estimates.of({ theme: 'buildings', tile: centre });
    queue.want([ask('L1'), ask('L1', at(1))], view);
    // The browser had it.
    await sent[0]!.arrive(0);
    expect(queue.estimates.of({ theme: 'buildings', tile: centre })).toBe(before);
    await sent[1]!.arrive(before * 2);
    expect(queue.estimates.of({ theme: 'buildings', tile: centre })).toBeGreaterThan(before);
  });

  it('drops what is no longer wanted while it waits', async () => {
    const { queue, sent, names } = rig();
    const row = Array.from({ length: 30 }, (_, k) => ask('L1', at(k)));
    queue.want(row, view);
    const before = sent.length;
    queue.want(row.slice(0, before), view);
    for (const fetch of sent.slice()) await fetch.arrive();
    expect(names()).toHaveLength(before);
  });

  it('aborts the fetch of a dropped tile and ignores its late result', async () => {
    const { queue, sent, started } = rig({ workers: ['a'] });
    queue.want([ask('L1')], view);
    queue.want([], view);
    expect(sent[0]!.signal.aborted).toBe(true);
    expect(queue.stats()).toMatchObject({ loading: 0, loadingBytes: 0 });
    // Wanted again: a fetch of its own, and only that one counts.
    queue.want([ask('L1')], view);
    expect(sent).toHaveLength(2);
    await sent[0]!.arrive();
    expect(started).toEqual([]);
    expect(queue.stats().loading).toBe(1);
    await sent[1]!.arrive();
    expect(started).toHaveLength(1);
  });

  it('does not count an aborted fetch as a failure', async () => {
    const { queue, sent } = rig();
    queue.want([ask('L1')], view);
    queue.want([], view);
    await sent[0]!.fail(new DOMException('aborted', 'AbortError'));
    queue.want([ask('L1')], view);
    expect(sent).toHaveLength(2);
  });

  it('fetches what two tiles share once, and aborts it when neither is wanted', () => {
    const { queue, sent } = rig();
    const base: Source = { theme: 'base', tile: { z: 13, x: 4274, y: 2847 } };
    const a = ask('L1', centre, { sources: [base] }),
      b = ask('L1', at(1), { sources: [base] });
    queue.want([a, b], view);
    expect(sent).toHaveLength(1);
    queue.want([b], view);
    expect(sent[0]!.signal.aborted).toBe(false);
    queue.want([], view);
    expect(sent[0]!.signal.aborted).toBe(true);
  });

  it('starts a source at hand without taking a place in flight', () => {
    const { queue, sent } = rig({ cached: (source) => source.theme === 'held' });
    const held = Array.from({ length: 12 }, (_, k) =>
      ask('L1', at(k), { sources: [{ theme: 'held', tile: at(k) }] }),
    );
    queue.want(held, view);
    expect(sent).toHaveLength(12);
    expect(queue.stats().loading).toBe(0);
  });

  it('asks again after 4 s, doubling to 2 min', async () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(retryAfter)).toEqual([
      4000, 8000, 16000, 32000, 64000, 120000, 120000, 120000,
    ]);
    const { queue, sent } = rig();
    queue.want([ask('L1')], view);
    await sent[0]!.fail();
    await vi.advanceTimersByTimeAsync(3900);
    expect(sent).toHaveLength(1);
    // Dropped and wanted again, it still waits out its pause.
    queue.want([], view);
    queue.want([ask('L1')], view);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent).toHaveLength(2);
    await sent[1]!.fail();
    await vi.advanceTimersByTimeAsync(7900);
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent).toHaveLength(3);
    // One that came through starts from 4 s again.
    await sent[2]!.arrive();
    queue.want([], view);
    queue.want([ask('L1')], view);
    await sent[3]!.fail();
    await vi.advanceTimersByTimeAsync(4100);
    expect(sent).toHaveLength(5);
  });

  const gone = () => Object.assign(new Error('the archive is gone'), { permanent: true });

  it('gives up a tile whose archive is gone, says so, and builds nothing of it', async () => {
    const { queue, sent, started, lost } = rig({ workers: ['a'] });
    // Both are made of it.
    const [one, two] = ['L1', 'L1-plain'].map((level) =>
      ask(level as Level, centre, { sources: [{ theme: 'buildings', tile: centre }] }),
    );
    queue.want([one!, two!], view);
    await sent[0]!.fail(gone());
    expect(lost).toEqual([one!, two!].map(({ key }) => `${key}: the archive is gone`));
    expect(queue.stats().tiles).toBe(0);
    // Wanted again, whenever that is, it is given up at once, and the host is not asked.
    await vi.advanceTimersByTimeAsync(600000);
    queue.want([one!], view);
    expect(lost).toHaveLength(3);
    expect(sent).toHaveLength(1);
    expect(started).toEqual([]);
  });

  it('refuses a job what is of an archive that is gone, then and later', async () => {
    const { queue, sent, started } = rig({ workers: ['a'] });
    const beside = { theme: 'buildings', tile: at(1) };
    queue.want([ask('N', centre, { sources: [{ ...beside, ahead: true }] })], view);
    await sent[0]!.fail(gone());
    // It was fetched ahead only: the job says what comes of it.
    const { worker, id } = started[0]!;
    const refused = { permanent: true, message: 'the archive is gone' };
    await expect(queue.need(worker, id, beside)).rejects.toMatchObject(refused);
    const asked = expect(queue.need(worker, id, { ...beside, tile: at(2) })).rejects.toMatchObject(
      refused,
    );
    await sent[1]!.fail(gone());
    await asked;
    await vi.advanceTimersByTimeAsync(600000);
    expect(sent).toHaveLength(2);
  });

  it('asks again for what is of an archive that is back, and of no other', async () => {
    const { queue, sent, lost } = rig({ workers: ['a'] });
    const of = (theme: string, tile = centre) =>
      ask('L1', tile, { key: `${theme}/${tileKey(tile)}`, sources: [{ theme, tile }] });
    const both = [of('buildings'), of('base', at(1))];
    queue.want(both, view);
    await sent[0]!.fail(gone());
    await sent[1]!.fail(gone());
    expect(lost).toHaveLength(2);
    queue.returned('buildings');
    queue.want(both, view);
    expect(sent.slice(2).map(({ name }) => name)).toEqual([`buildings/${tileKey(centre)}`]);
    expect(lost).toHaveLength(3);
  });

  it('hands a tile to a worker once all its sources are in, the best first', async () => {
    const { queue, sent, started } = rig({ workers: ['a'] });
    const two = ask('L1', centre, {
      sources: [
        { theme: 'buildings', tile: centre },
        { theme: 'transportation', tile: centre },
      ],
    });
    queue.want([two, ask('L1', at(1)), ask('L1', at(2))], view);
    await sent[0]!.arrive();
    expect(started).toEqual([]);
    await sent[1]!.arrive();
    expect(started.map((s) => s.key)).toEqual([two.key]);
    await sent[3]!.arrive();
    await sent[2]!.arrive();
    expect(started).toHaveLength(1);
    expect(queue.current(started[0]!.id)).toBe(two);
    expect(queue.finish('a', started[0]!.id)).toBe(two);
    queue.pump();
    expect(started[1]!.key).toBe(ask('L1', at(1)).key);
  });

  it('does not give a worker to near detail while a tile is still on its way', async () => {
    const { queue, sent, started } = rig({ workers: ['a', 'b'] });
    const near = ask('N', centre, { sources: [] });
    queue.want([near, ask('L1')], view);
    expect(started).toEqual([]);
    // One that waits out a pause does not hold it back.
    await sent[0]!.fail();
    expect(started.map((s) => s.key)).toEqual([near.key]);
  });

  it('gives a free worker to near detail that is ready while another waits for its data', () => {
    const { queue, started } = rig({ workers: ['a'] });
    const ready = ask('N', at(1), { sources: [] });
    queue.want([ask('N'), ready], view);
    expect(started.map((s) => s.key)).toEqual([ready.key]);
  });

  it('waits for what the caller says a job needs first', () => {
    let drawn = false;
    const started: string[] = [];
    const queue = new RequestQueue<TileRequest, string>({
      workers: ['a'],
      fetch: () => Promise.reject(new Error('not asked')),
      start: (_worker, _id, item) => started.push(item.key),
      cancel: () => undefined,
      mayStart: (item) => item.level !== 'N' || drawn,
    });
    queue.want([ask('N', centre, { sources: [] })], view);
    expect(started).toEqual([]);
    drawn = true;
    queue.pump();
    expect(started).toHaveLength(1);
  });

  it('cancels the job of a dropped tile, discards its result and keeps its worker until then', () => {
    const { queue, started, cancelled } = rig({ workers: ['a'] });
    const first = ask('L1', centre, { sources: [] }),
      second = ask('L1', at(1), { sources: [] });
    queue.want([first], view);
    const { id } = started[0]!;
    queue.want([second], view);
    expect(cancelled).toEqual([{ worker: 'a', id }]);
    expect(queue.current(id)).toBeUndefined();
    expect(started).toHaveLength(1);
    expect(queue.finish('a', id)).toBeUndefined();
    queue.pump();
    expect(started[1]).toMatchObject({ worker: 'a', key: second.key });
    // The same job is not finished twice, nor does an old id free the worker.
    expect(queue.finish('a', id)).toBeUndefined();
    expect(queue.stats().jobs).toBe(1);
  });

  it('builds a tile again under another key, as after a rule change', () => {
    const { queue, started, cancelled } = rig({ workers: ['a', 'b'] });
    queue.want([ask('L1', centre, { key: 'old rules', sources: [] })], view);
    queue.want([ask('L1', centre, { key: 'new rules', sources: [] })], view);
    expect(cancelled).toHaveLength(1);
    expect(started.map((s) => s.key)).toEqual(['old rules', 'new rules']);
  });

  it('serves what a running job asks for, with the place of its tile', async () => {
    const { queue, sent, names, started } = rig({ workers: ['a'] });
    const own = ask('L1');
    queue.want([own], view);
    await sent[0]!.arrive();
    // What the tile was fetched with is at hand.
    const { id } = started[0]!;
    await expect(queue.need('a', id, own.sources[0]!)).resolves.toBeInstanceOf(ArrayBuffer);
    const neighbour: Source = { theme: 'buildings', tile: at(-1) };
    const answer = queue.need('a', id, neighbour);
    expect(names()[1]).toBe(`buildings/${tileKey(at(-1))}`);
    await sent[1]!.arrive();
    await expect(answer).resolves.toBeInstanceOf(ArrayBuffer);
    expect(queue.finish('a', id)).toBe(own);
  });

  it('refuses what a cancelled job asks for, and aborts what it waited for', async () => {
    const { queue, sent, started } = rig({ workers: ['a'] });
    queue.want([ask('L1', centre, { sources: [] })], view);
    const neighbour: Source = { theme: 'buildings', tile: at(-1) };
    const { id } = started[0]!;
    const answer = queue.need('a', id, neighbour);
    const refused = expect(answer).rejects.toBeInstanceOf(Unwanted);
    queue.want([], view);
    await refused;
    expect(sent[0]!.signal.aborted).toBe(true);
    await expect(queue.need('a', id, neighbour)).rejects.toBeInstanceOf(Unwanted);
    // Nor is a late request of it charged to the job the worker is on by then.
    queue.finish('a', id);
    queue.want([ask('L1', at(3), { sources: [] })], view);
    expect(started).toHaveLength(2);
    await expect(queue.need('a', id, neighbour)).rejects.toBeInstanceOf(Unwanted);
    expect(sent).toHaveLength(1);
  });

  it('answers a job when what it asked for fails, so that no worker is held', async () => {
    const { queue, sent, names, started } = rig({ workers: ['a', 'b'] });
    const row = [0, 1, 2].map((k) => ask('L1', at(k), { sources: [] }));
    const neighbour: Source = { theme: 'buildings', tile: at(-1) };
    queue.want(row, view);
    const [a, b] = started.map((s) => s.id);
    const refused = [queue.need('a', a!, neighbour), queue.need('b', b!, neighbour)].map((need) =>
      expect(need).rejects.toThrow('500'),
    );
    expect(sent).toHaveLength(1);
    await sent[0]!.fail(new Error('500'));
    await Promise.all(refused);
    // Asked again while the host rests: answered at once, without a request.
    await expect(queue.need('a', a!, neighbour)).rejects.toThrow('500');
    expect(queue.finish('a', a!)).toBe(row[0]);
    queue.pump();
    expect(started[2]!.key).toBe(row[2]!.key);
    // No tile is made of it, so it is not asked for again by itself.
    await vi.advanceTimersByTimeAsync(20000);
    expect(sent).toHaveLength(1);
    // A tile that is made of it does ask again.
    queue.want([ask('L1', at(-1))], view);
    expect(names()).toEqual([1, 2].map(() => `buildings/${tileKey(at(-1))}`));
  });

  it('goes on asking for a failed source that a tile is made of, after answering the job', async () => {
    const { queue, sent, started } = rig({ workers: ['a', 'b'] });
    const shared: Source = { theme: 'buildings', tile: at(1) };
    queue.want([ask('L1', centre, { sources: [] }), ask('L1', at(1))], view);
    const refused = expect(queue.need('a', started[0]!.id, shared)).rejects.toThrow('reset');
    await sent[0]!.fail();
    await refused;
    await vi.advanceTimersByTimeAsync(4100);
    expect(sent).toHaveLength(2);
    await sent[1]!.arrive();
    expect(started).toHaveLength(2);
  });

  it('refuses a cancelled job even where another tile wants the same source', async () => {
    const { queue, sent, started } = rig({ workers: ['a'] });
    const shared: Source = { theme: 'buildings', tile: at(1) };
    queue.want([ask('L1', centre, { sources: [] })], view);
    const refused = expect(queue.need('a', started[0]!.id, shared)).rejects.toBeInstanceOf(
      Unwanted,
    );
    queue.want([ask('L1', at(1))], view);
    await refused;
    expect(sent).toHaveLength(1);
    expect(sent[0]!.signal.aborted).toBe(false);
  });
});

describe('near detail, which holds most of the memory a page has', () => {
  const free = ['a', 'b', 'c', 'd'];
  const [one, two] = [0, 1].map((k) => ask('N', at(k), { sources: [] })) as [
    TileRequest,
    TileRequest,
  ];

  it('is built one at a time, whatever workers are free', () => {
    const { queue, started } = rig({ workers: free });
    queue.want([one, two], view);
    expect(started.map((s) => s.key)).toEqual([one.key]);
    queue.pump();
    expect(started).toHaveLength(1);
    // The next begins once the first has ended.
    expect(queue.finish(started[0]!.worker, started[0]!.id)).toBe(one);
    queue.pump();
    expect(started.map((s) => s.key)).toEqual([one.key, two.key]);
  });

  it('keeps no other tile from the free workers', () => {
    const { queue, started } = rig({ workers: free });
    queue.want([one, two], view);
    const plain = ask('L1', at(3), { sources: [] });
    queue.want([one, two, plain], view);
    expect(started.map((s) => s.key)).toEqual([one.key, plain.key]);
  });

  it('goes to the worker that built the last one, where the memory is that this has left', () => {
    const { queue, started } = rig({ workers: free });
    const plain = ask('L1', at(3), { sources: [] });
    queue.want([plain, one, two], view);
    expect(started.map((s) => s.worker)).toEqual(['a', 'b']);
    queue.finish('a', started[0]!.id);
    queue.finish('b', started[1]!.id);
    queue.pump();
    expect(started.at(-1)).toMatchObject({ key: two.key, worker: 'b' });
  });

  it.each([2, 3])('of the same tile waits for that worker, of %i, and for no other', (n) => {
    const { queue, started } = rig({ workers: free.slice(0, n) });
    queue.want([one], view);
    const { worker, id } = started[0]!;
    queue.finish(worker, id);
    // An edit that reaches more tiles than there are workers: they go first, and take all of them.
    const plain = [3, 4, 5, 6].map((k) => ask('L1', at(k), { sources: [] }));
    const again = { ...one, key: `${one.key} edited` };
    queue.want([again, ...plain], view);
    expect(started.slice(1).map((s) => s.key)).toEqual(plain.slice(0, n).map(({ key }) => key));
    // The others are free first, each time: it is not given to them.
    const done = new Set([id]);
    const finish = (of: (s: (typeof started)[number]) => boolean) => {
      const job = started.find((s) => !done.has(s.id) && of(s));
      if (!job) return false;
      done.add(job.id);
      queue.finish(job.worker, job.id);
      queue.pump();
      return true;
    };
    while (finish((s) => s.worker !== worker));
    expect(started.map((s) => s.key)).not.toContain(again.key);
    while (finish((s) => s.worker === worker && s.key !== again.key));
    expect(started.at(-1)).toMatchObject({ key: again.key, worker });
  });

  it('of the same tile does not wait for a worker that is gone, and another tile’s for none', () => {
    const workers = ['a', 'b'];
    const { queue, started } = rig({ workers });
    queue.want([one], view);
    queue.finish('a', started[0]!.id);
    const plain = ask('L1', at(3), { sources: [] });
    queue.want([plain, one], view);
    expect(started.map((s) => `${s.worker} ${s.key}`)).toEqual([`a ${one.key}`, `a ${plain.key}`]);
    // It is ended while it is at the other's job, as one that is stuck.
    workers[0] = 'c';
    queue.finish('a', started[1]!.id);
    queue.pump();
    expect(started.at(-1)).toMatchObject({ key: one.key, worker: 'c' });
    queue.finish('c', started.at(-1)!.id);
    queue.want([plain, { ...two }], view);
    expect(started.at(-1)).toMatchObject({ key: two.key, worker: 'b' });
  });

  it('still holds its memory when it is cancelled, until its worker says that it stopped', () => {
    const { queue, started, cancelled } = rig({ workers: free });
    queue.want([one], view);
    const [{ worker, id }] = started as [(typeof started)[number]];
    queue.want([two], view);
    expect(cancelled).toEqual([{ worker, id }]);
    queue.pump();
    expect(started).toHaveLength(1);
    expect(queue.finish(worker, id)).toBeUndefined();
    queue.pump();
    expect(started.map((s) => s.key)).toEqual([one.key, two.key]);
  });
});

describe('a fetch that never ends', () => {
  it('fails after a while, is given up on the network, and is asked for again', async () => {
    const { queue, sent, started } = rig({ workers: ['a'] });
    queue.want([ask('L1')], view);
    await vi.advanceTimersByTimeAsync(FETCH_MS - 1);
    expect(sent[0]!.signal.aborted).toBe(false);
    expect(queue.stats().loading).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent[0]!.signal.aborted).toBe(true);
    // Told from one that is no longer wanted (fetcher.ts `giveUp`).
    expect(sent[0]!.signal.reason).toBeInstanceOf(OutOfTime);
    expect(queue.stats()).toMatchObject({ loading: 0, loadingBytes: 0, failing: 1 });
    // What it still gives is too late.
    await sent[0]!.arrive();
    expect(started).toEqual([]);
    await vi.advanceTimersByTimeAsync(retryAfter(1));
    expect(sent).toHaveLength(2);
    await sent[1]!.arrive();
    expect(started).toHaveLength(1);
  });

  it('does not keep the near detail that waits for it from failing, and the next from its turn', async () => {
    const { queue, started } = rig({ workers: ['a', 'b'] });
    const [one, two] = [0, 1].map((k) => ask('N', at(k), { sources: [] }));
    queue.want([one!, two!], view);
    const { worker, id } = started[0]!;
    const refused = expect(
      queue.need(worker, id, { theme: 'transportation', tile: at(2) }),
    ).rejects.toThrow('no answer');
    await vi.advanceTimersByTimeAsync(FETCH_MS);
    await refused;
    // As job-detail.ts does then.
    expect(queue.finish(worker, id)).toBe(one);
    queue.pump();
    expect(started.map((s) => s.key)).toEqual([one!.key, two!.key]);
  });

  it('is no fetch that ended in time', async () => {
    const { queue, sent } = rig();
    queue.want([ask('L1')], view);
    await sent[0]!.arrive();
    await vi.advanceTimersByTimeAsync(2 * FETCH_MS);
    expect(sent[0]!.signal.aborted).toBe(false);
    expect(queue.stats().failing).toBe(0);
  });
});

describe('an archive that does not answer', () => {
  const of = (theme: string, tile = centre): TileRequest =>
    ask('L1', tile, { key: `${theme}/${tileKey(tile)}`, sources: [{ theme, tile }] });
  const away = (queue: RequestQueue<TileRequest, string>) =>
    queue.away().map(({ theme, reason }) => `${theme}: ${reason}`);

  it('is named from its first failure on, with the time of that, until it answers', async () => {
    const { queue, sent, heard } = rig();
    queue.want([of('buildings'), of('base')], view);
    expect(queue.away()).toEqual([]);
    // The base is asked for first.
    await sent[0]!.arrive();
    await vi.advanceTimersByTimeAsync(1000);
    const since = performance.now();
    await sent[1]!.fail(new Error('Failed to fetch'));
    expect(queue.away()).toEqual([{ theme: 'buildings', since, reason: 'Failed to fetch' }]);
    expect(heard).toHaveLength(1);
    // Asked again without an answer, it is away since then still, and nothing new is said.
    await vi.advanceTimersByTimeAsync(4100);
    expect(queue.away()).toHaveLength(1);
    await sent[2]!.fail(new Error('Failed to fetch'));
    expect(queue.away()).toEqual([{ theme: 'buildings', since, reason: 'Failed to fetch' }]);
    expect(heard).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(8100);
    await sent[3]!.arrive();
    expect(queue.away()).toEqual([]);
    expect(heard).toHaveLength(2);
  });

  it('is there again with the first tile that comes, though others wait out a pause', async () => {
    const { queue, sent } = rig();
    const all = [of('buildings'), of('buildings', at(1))];
    queue.want(all, view);
    for (const fetch of sent.slice()) await fetch.fail();
    expect(away(queue)).toEqual(['buildings: connection reset']);
    queue.want([...all, of('buildings', at(2))], view);
    // From the browser's store: that says nothing of the server.
    await sent[2]!.arrive(0);
    expect(queue.away()).toHaveLength(1);
    queue.want([...all, of('buildings', at(3))], view);
    await sent[3]!.arrive();
    expect(queue.away()).toEqual([]);
  });

  it('is of no matter where nothing waits for it, or where it is gone', async () => {
    const { queue, sent } = rig();
    queue.want([of('buildings')], view);
    await sent[0]!.fail();
    queue.want([], view);
    expect(queue.away()).toEqual([]);
    queue.want([of('base')], view);
    await sent[1]!.fail(Object.assign(new Error('it is gone'), { permanent: true }));
    expect(queue.away()).toEqual([]);
  });
});

describe('Estimates', () => {
  it('starts from the table and moves towards what is seen', () => {
    const estimates = new Estimates();
    const base: Source = { theme: 'base', tile: { z: 6, x: 33, y: 21 } };
    const table = estimates.of(base);
    expect(table).toBeGreaterThan(1e6);
    estimates.seen(base, table * 2);
    const once = estimates.of(base);
    expect(once).toBeGreaterThan(table);
    expect(once).toBeLessThan(table * 2);
    for (let k = 0; k < 40; k++) estimates.seen(base, table * 2);
    expect(estimates.of(base) / table).toBeCloseTo(2, 3);
    // Another zoom of the same theme keeps its own.
    expect(estimates.of({ theme: 'base', tile: { z: 12, x: 0, y: 0 } })).toBeLessThan(2e5);
    expect(estimates.of({ theme: 'unheard of', tile: centre })).toBeGreaterThan(0);
  });
});

describe('the cancel signal in a worker', () => {
  it('lets waiting messages in, then ends a cancelled job', async () => {
    vi.useRealTimers();
    jobStarted(7);
    await expect(checkpoint(7)).resolves.toBeUndefined();
    // The message lands while the job is between two stages.
    const next = checkpoint(7);
    cancelJob(cancelMessage(7).id);
    await expect(next).rejects.toBeInstanceOf(JobCancelled);
    expect(isCancelled(7)).toBe(true);
    expect(isCancelled(8)).toBe(false);
    jobEnded(7);
    expect(isCancelled(7)).toBe(false);
    // A message that crossed the job's last result leaves nothing behind.
    cancelJob(7);
    expect(isCancelled(7)).toBe(false);
  });
});

/** An archive of one tile, 0/0/0, as pmtiles reads it: a header, a root directory, the tile. */
function archive() {
  const directory = [1, 0, 1, 5, 1]; // one entry: id 0, run 1, length 5, offset 0
  const bytes = new Uint8Array(16384);
  const header = new DataView(bytes.buffer);
  header.setUint16(0, 0x4d50, true);
  header.setUint8(7, 3);
  const long = (offset: number, value: number) => header.setBigUint64(offset, BigInt(value), true);
  long(8, 127); // the root directory
  long(16, directory.length);
  long(56, 1000); // the tiles
  long(64, 5);
  header.setUint8(97, 1); // nothing compressed
  header.setUint8(98, 1);
  bytes.set(directory, 127);
  bytes.set([1, 2, 3, 4, 5], 1000);
  return bytes;
}

describe('Fetcher', () => {
  const tile: TileId = { z: 0, x: 0, y: 0 };
  let calls: { range: string; signal?: AbortSignal }[];
  /** What the host does with the next requests; served when it runs out. */
  let faults: ('serve' | 'fail' | 404 | 410 | 'hang')[];

  beforeEach(() => {
    vi.useRealTimers();
    calls = [];
    faults = [];
    const file = archive();
    vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
      const range = new Headers(init?.headers).get('range') ?? '';
      const signal = init?.signal ?? undefined;
      calls.push({ range, signal });
      const fault = faults.shift();
      if (fault === 'fail') return Promise.reject(new TypeError('Failed to fetch'));
      if (typeof fault === 'number') return Promise.resolve(new Response('', { status: fault }));
      if (fault === 'hang')
        return new Promise((_resolve, reject) =>
          signal!.addEventListener('abort', () => reject(signal!.reason as Error)),
        );
      const [from, to] = /(\d+)-(\d+)/.exec(range)!.slice(1).map(Number);
      const part = file.slice(from, to! + 1);
      return Promise.resolve(
        new Response(part, { status: 206, headers: { 'Content-Length': `${part.length}` } }),
      );
    });
  });
  afterEach(() => void vi.unstubAllGlobals());

  /** A reader that has opened its archive, so that the next request is a tile's. */
  async function opened() {
    const fetcher = new Fetcher('test');
    await fetcher.get('base', { z: 0, x: 0, y: 0 });
    // Forget the tile but not the archive.
    (fetcher as unknown as { tiles: Map<string, unknown> }).tiles.clear();
    calls.length = 0;
    return fetcher;
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

  it('reads a tile once for callers without a signal, as before', async () => {
    const fetcher = new Fetcher('test');
    const [a, b] = [fetcher.get('base', tile), fetcher.get('base', tile)];
    expect(a).toBe(b);
    expect([...new Uint8Array((await a)!)]).toEqual([1, 2, 3, 4, 5]);
    expect(fetcher).toMatchObject({ requests: 1, bytes: 5 });
    expect(fetcher.has('base', tile)).toBe(true);
    expect(fetcher.has('buildings', tile)).toBe(false);
  });

  it('gives the bytes that came over the link', async () => {
    const fetched = await new Fetcher('test').fetch(
      { theme: 'base', tile },
      new AbortController().signal,
    );
    expect(fetched.bytes).toBe(5);
    expect(fetched.data!.byteLength).toBe(5);
  });

  it('aborts the request on the network, and reads the tile afresh when asked again', async () => {
    const fetcher = await opened();
    faults = ['hang'];
    const abort = new AbortController();
    const got = fetcher.get('base', tile, abort.signal);
    await settle();
    expect(calls).toHaveLength(1);
    abort.abort();
    await expect(got).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls[0]!.signal!.aborted).toBe(true);
    expect((await fetcher.get('base', tile))!.byteLength).toBe(5);
  });

  it('goes on while another caller still wants the tile', async () => {
    const fetcher = await opened();
    faults = ['hang'];
    const [one, two] = [new AbortController(), new AbortController()];
    const first = fetcher.get('base', tile, one.signal),
      second = fetcher.get('base', tile, two.signal);
    await settle();
    one.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls[0]!.signal!.aborted).toBe(false);
    two.abort();
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls[0]!.signal!.aborted).toBe(true);
  });

  it('is not aborted under a caller without a signal', async () => {
    const fetcher = await opened();
    const abort = new AbortController();
    const plain = fetcher.get('base', tile);
    const other = fetcher.get('base', tile, abort.signal);
    abort.abort();
    await expect(other).rejects.toMatchObject({ name: 'AbortError' });
    expect((await plain)!.byteLength).toBe(5);
  });

  it('opens an archive again after its opening failed', async () => {
    const fetcher = new Fetcher('test');
    faults = ['fail'];
    await expect(fetcher.get('base', tile)).rejects.toThrow('Failed to fetch');
    expect((await fetcher.get('base', tile))!.byteLength).toBe(5);
  });

  it('opens an archive again whose opening failed after the only caller gave up', async () => {
    const fetcher = new Fetcher('test');
    let failOpening: (error: Error) => void = () => undefined;
    const served = globalThis.fetch;
    vi.stubGlobal('fetch', () => new Promise((_resolve, reject) => (failOpening = reject)));
    const abort = new AbortController();
    const got = fetcher.get('base', tile, abort.signal);
    await settle();
    abort.abort();
    await expect(got).rejects.toMatchObject({ name: 'AbortError' });
    failOpening(new TypeError('Failed to fetch'));
    await settle();
    vi.stubGlobal('fetch', served);
    expect((await fetcher.get('base', tile))!.byteLength).toBe(5);
  });

  it('opens an archive again whose opening was not answered in time, not one given up', async () => {
    const fetcher = new Fetcher('test');
    const served = globalThis.fetch;
    let opened = 0;
    vi.stubGlobal('fetch', () => (opened++, new Promise(() => {})));
    const ask = async (reason?: Error) => {
      const abort = new AbortController();
      const got = fetcher.get('base', tile, abort.signal);
      await settle();
      abort.abort(reason);
      await expect(got).rejects.toBe(abort.signal.reason);
    };
    await ask();
    await ask();
    expect(opened).toBe(1);
    // As the queue ends a fetch.
    await ask(new OutOfTime(FETCH_MS));
    vi.stubGlobal('fetch', served);
    expect((await fetcher.get('base', tile))!.byteLength).toBe(5);
  });

  describe('an answer that says that the archive is not there', () => {
    beforeEach(() => void vi.useFakeTimers());
    const release = '2026-12-16.0';
    /** What becomes of a request, and when, milliseconds. */
    const endOf = async (asked: Promise<unknown>) => {
      const began = performance.now();
      const ended = asked.then(
        () => ({ ms: performance.now() - began, error: undefined }),
        (error: Error) => ({ ms: performance.now() - began, error }),
      );
      await vi.advanceTimersByTimeAsync(10_000);
      return ended;
    };

    it.each([404, 410] as const)(
      'is taken for true once it came each time, within seconds, and then for good (%i)',
      async (status) => {
        const fetcher = new Fetcher(release);
        faults = Array<404 | 410>(1 + GONE_PAUSES_MS.length).fill(status);
        const said = `the archive "base" of Overture's release 2026-12-16.0 is gone (${status})`;
        const failure = { permanent: true, message: said };
        const { ms, error } = await endOf(fetcher.get('base', tile));
        expect(error).toMatchObject(failure);
        expect(ms).toBeLessThan(5000);
        expect(fetcher.gone).toBe(said);
        expect(calls).toHaveLength(1 + GONE_PAUSES_MS.length);
        // Every other tile of it is refused without a request.
        await expect(fetcher.get('base', { z: 3, x: 1, y: 1 })).rejects.toMatchObject(failure);
        expect(calls).toHaveLength(1 + GONE_PAUSES_MS.length);
        await expect(fetcher.get('buildings', tile)).resolves.toBeDefined();
      },
    );

    it.each([
      ['one stray answer', [404]],
      ['two in a row', [404, 410]],
      ['one, and then a network that is away', [404, 'fail']],
    ] as const)('is none after %s: the tile comes with its next try', async (_, answers) => {
      const fetcher = new Fetcher(release);
      faults = [...answers];
      const { error } = await endOf(fetcher.get('base', tile));
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toHaveProperty('permanent');
      expect(fetcher.gone).toBeUndefined();
      expect((await fetcher.get('base', tile))!.byteLength).toBe(5);
    });

    /** An archive that was called gone, asked for `ms` ago; who is told when it is back. */
    const lost = async (answers: (404 | 'fail')[], ms: number) => {
      const fetcher = new Fetcher(release);
      const back = vi.fn();
      fetcher.whenBack(back);
      faults = [404, 404, 404, 404, ...answers];
      const failed = expect(fetcher.get('base', tile)).rejects.toMatchObject({ permanent: true });
      await vi.advanceTimersByTimeAsync(4000);
      await failed;
      expect(fetcher.gone).toBeDefined();
      await vi.advanceTimersByTimeAsync(ms - 4000);
      return { fetcher, back };
    };

    it('is taken back once the header is there: the server repeats a stray one for 10 s', async () => {
      const { fetcher, back } = await lost([], 14_900);
      expect(back).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      expect(back.mock.calls).toEqual([['base']]);
      expect(fetcher.gone).toBeUndefined();
      expect((await fetcher.get('base', tile))!.byteLength).toBe(5);
      // Nothing more is asked.
      const asked = calls.length;
      await vi.advanceTimersByTimeAsync(600_000);
      expect(calls).toHaveLength(asked);
    });

    it.each([[404], ['fail']] as const)(
      'is asked for a last time a minute after the first (%s at 15 s)',
      async (answer) => {
        const { fetcher, back } = await lost([answer], 59_900);
        expect(back).not.toHaveBeenCalled();
        expect(fetcher.gone).toBeDefined();
        await vi.advanceTimersByTimeAsync(200);
        expect(back).toHaveBeenCalledTimes(1);
        expect(fetcher.gone).toBeUndefined();
      },
    );

    it('stands after that, and is not asked about where nobody waits for it', async () => {
      const { fetcher, back } = await lost([404, 404], 600_000);
      expect(back).not.toHaveBeenCalled();
      expect(fetcher.gone).toContain('is gone (404)');
      expect(calls).toHaveLength(6);
      const alone = new Fetcher(release);
      faults = [404, 404, 404, 404];
      await endOf(alone.get('base', tile));
      await vi.advanceTimersByTimeAsync(600_000);
      expect(calls).toHaveLength(6 + 4);
      expect(alone.gone).toBeDefined();
    });

    it('is still said of the one archive that is not back', async () => {
      const fetcher = new Fetcher(release);
      fetcher.whenBack(() => undefined);
      faults = Array<404>(8).fill(404);
      for (const of of ['base', 'buildings']) fetcher.get(of, tile).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fetcher.gone).toContain('"base"');
      // The first question at 15 s is that for the base.
      faults = ['serve', 404];
      await vi.advanceTimersByTimeAsync(20_000);
      expect(fetcher.gone).toContain('"buildings"');
    });

    it('has the archive looked for once, however many tiles were refused', async () => {
      const fetcher = new Fetcher(release);
      faults = [404];
      const tiles = [0, 1, 2, 3].map((x) => fetcher.get('base', { z: 2, x, y: 0 }));
      const ends = await Promise.all(tiles.map(endOf));
      expect(ends.every(({ error }) => error)).toBe(true);
      // Its opening, which they share, and its header once more.
      expect(calls).toHaveLength(2);
      expect(calls[1]!.range).toBe('bytes=0-126');
    });

    it('is looked into for the map too, of the archive that it was refused', async () => {
      const fetcher = new Fetcher(release);
      faults = [404];
      const answers: boolean[] = [];
      const look = () => endOf(fetcher.lookFor('base').then((gone) => answers.push(!!gone)));
      await look();
      expect(fetcher.gone).toBeUndefined();
      expect(calls).toHaveLength(2);
      faults = [404, 404, 404];
      await look();
      expect(fetcher.gone).toContain('"base"');
      expect(calls).toHaveLength(5);
      // It is known then.
      await look();
      expect(calls).toHaveLength(5);
      expect(answers).toEqual([false, true, true]);
    });
  });

  it('takes no other failure for that', async () => {
    const fetcher = new Fetcher('test');
    faults = ['fail'];
    const failure = await fetcher.get('base', tile).catch((e: unknown) => e);
    expect(failure).not.toHaveProperty('permanent');
    expect(fetcher.gone).toBeUndefined();
  });

  it('gives nothing for a tile the archive does not hold', async () => {
    await expect(new Fetcher('test').get('base', { z: 3, x: 1, y: 1 })).resolves.toBeUndefined();
  });
});
