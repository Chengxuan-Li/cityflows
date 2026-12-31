import { expect, test } from 'vitest';
import {
  createFetchQueue,
  createLoader,
  RETRY_MS,
  Skipped,
  tilesInView,
  type SpanRead,
} from './tiles';

const grid = { origin: { x: -2000, y: -2000 }, tileM: 1000, cols: 4, rows: 4 };
const all = new Set(
  Array.from({ length: 16 }, (_, i) => `${i % 4}-${Math.floor(i / 4)}`).filter((k) => k !== '3-3'),
);

test('the tiles in a view: those it meets that exist, nearest its middle first', () => {
  // A view round (-400, -400): it meets columns and rows 1 and 2.
  const keys = tilesInView(grid, { minX: -900, minY: -900, maxX: 100, maxY: 100 }, all);
  expect(keys).toEqual(['1-1', '1-2', '2-1', '2-2']);
  // Grown by a margin, clamped to the grid; 3-3 does not exist.
  const wide = tilesInView(grid, { minX: 500, minY: 500, maxX: 900, maxY: 900 }, all, 600);
  expect(wide[0]).toBe('2-2');
  expect(wide).not.toContain('3-3');
  expect(new Set(wide)).toEqual(new Set(['1-1', '1-2', '1-3', '2-1', '2-2', '2-3', '3-1', '3-2']));
});

function fakeLoads() {
  const pending = new Map<string, () => void>();
  const load = (key: string) =>
    new Promise<{ value: string; bytes: number }>((resolve) =>
      pending.set(key, () => resolve({ value: `v${key}`, bytes: 10 })),
    );
  const finish = async (key: string) => {
    pending.get(key)!();
    pending.delete(key);
    await new Promise((r) => setTimeout(r, 0));
  };
  return { pending, load, finish };
}

test('the loader asks for the wanted tiles in order, a few at a time', async () => {
  const { pending, load, finish } = fakeLoads();
  const loader = createLoader({ cap: 10, maxInFlight: 2, load });
  loader.want(['a', 'b', 'c', 'd']);
  expect([...pending.keys()]).toEqual(['a', 'b']);
  await finish('b');
  expect([...pending.keys()]).toEqual(['a', 'c']);
  // A new view: what it wants now goes first; a tile in flight is not asked for again.
  loader.want(['x', 'a', 'd']);
  await finish('c');
  expect([...pending.keys()]).toEqual(['a', 'x']);
  await finish('a');
  await finish('x');
  await finish('d');
  expect(loader.requestOrder()).toEqual(['a', 'b', 'c', 'x', 'd']);
  expect(loader.stats()).toMatchObject({ loaded: 5, bytes: 50, inFlight: 0, requested: 5 });
  expect(loader.get('x')).toBe('vx');
});

test('past its cap the loader drops the least recently used tile, never a wanted one', async () => {
  const { load, finish } = fakeLoads();
  const evicted: string[] = [];
  const loader = createLoader({ cap: 3, maxInFlight: 4, load, onEvict: (k) => evicted.push(k) });
  loader.want(['a', 'b', 'c']);
  for (const k of ['a', 'b', 'c']) await finish(k);
  // Wanting `b` again makes it the most recent: `a` and `c` go first, in that order.
  loader.want(['b']);
  loader.want(['d', 'e']);
  await finish('d');
  expect(evicted).toEqual(['a']);
  await finish('e');
  expect(evicted).toEqual(['a', 'c']);
  expect([...loader.entries()].map(([k]) => k)).toEqual(['b', 'd', 'e']);
  // A view wanting more than the cap keeps them all.
  loader.want(['b', 'd', 'e', 'f']);
  await finish('f');
  expect(loader.stats().loaded).toBe(4);
  expect(evicted).toEqual(['a', 'c']);
  expect(loader.stats().bytes).toBe(40);
});

test('past its byte cap the loader keeps the tiles a view turned from, up to keepBytes', async () => {
  const { load, finish } = fakeLoads();
  const evicted: string[] = [];
  const loader = createLoader({
    cap: Infinity,
    capBytes: 20,
    keepBytes: 20,
    maxInFlight: 4,
    load,
    onEvict: (k) => evicted.push(k),
  });
  // The wanted tiles alone are over the cap: all kept.
  loader.want(['a', 'b', 'c']);
  for (const k of ['a', 'b', 'c']) await finish(k);
  // Turned to `d`: of the three it turned from, the least recent goes, two stay.
  loader.want(['d']);
  await finish('d');
  expect(evicted).toEqual(['a']);
  // Turned back: those two are there, not asked for again.
  const asked = loader.stats().requested;
  loader.want(['b', 'c', 'd']);
  expect(loader.stats().requested).toBe(asked);
  expect(loader.has('b') && loader.has('c')).toBe(true);
});

test('the fetch queue starts the best waiting request as a place frees, and drops the unwanted', async () => {
  const queue = createFetchQueue(2);
  const started: string[] = [];
  const release = new Map<string, () => void>();
  const priority = new Map([
    ['a', 5],
    ['b', 4],
    ['c', 3],
    ['d', 1],
    ['e', 2],
  ]);
  const run = (key: string) =>
    queue.run(
      () => priority.get(key)!,
      () =>
        new Promise<string>((resolve) => {
          started.push(key);
          release.set(key, () => resolve(key));
        }),
    );
  const results = ['a', 'b', 'c', 'd', 'e'].map(run);
  // Two at once, in the order asked while places were free.
  expect(started).toEqual(['a', 'b']);
  expect(queue.stats()).toEqual({ active: 2, waiting: 3, bytes: 0, merged: 0 });
  // d is no longer wanted; c now comes first.
  priority.set('d', Infinity);
  priority.set('c', 0);
  release.get('a')!();
  await results[0];
  await Promise.resolve();
  expect(started).toEqual(['a', 'b', 'c']);
  await expect(results[3]).rejects.toBeInstanceOf(Skipped);
  release.get('b')!();
  await results[1];
  await Promise.resolve();
  expect(started).toEqual(['a', 'b', 'c', 'e']);
});

test('the fetch queue keeps the link free for better requests to come', async () => {
  // At most 3 at once; 3 MB in flight while the best waiting is better than 10, else 1 MB.
  const queue = createFetchQueue(3, (p) => (p < 10 ? 3e6 : 1e6));
  const started: string[] = [];
  const release = new Map<string, () => void>();
  const run = (key: string, p: number, size = 1e6) =>
    queue.run(
      () => p,
      () =>
        new Promise<string>((resolve) => {
          started.push(key);
          release.set(key, () => resolve(key));
        }),
      size,
    );
  const low = [run('x', 20), run('y', 20)];
  expect(started).toEqual(['x']);
  const high = [run('a', 1), run('b', 2), run('c', 3)];
  expect(started).toEqual(['x', 'a', 'b']);
  expect(queue.stats()).toEqual({ active: 3, waiting: 2, bytes: 3e6, merged: 0 });
  release.get('x')!();
  await low[0];
  await Promise.resolve();
  expect(started).toEqual(['x', 'a', 'b', 'c']);
  for (const k of ['a', 'b', 'c']) release.get(k)!();
  await Promise.all(high);
  await Promise.resolve();
  expect(started).toEqual(['x', 'a', 'b', 'c', 'y']);
  // A request larger than the cap starts once nothing else is in flight.
  const big = run('big', 1, 10e6);
  expect(started).toHaveLength(5);
  release.get('y')!();
  await low[1];
  await Promise.resolve();
  expect(started.at(-1)).toBe('big');
  release.get('big')!();
  await big;
});

test('a failed load is asked for again after a pause while wanted; a permanent one is not', async () => {
  const saved = { ...RETRY_MS };
  RETRY_MS.first = 20;
  RETRY_MS.most = 40;
  try {
    const calls = new Map<string, number>();
    const loaded: string[] = [];
    const errors: string[] = [];
    const loader = createLoader<string>({
      cap: 10,
      maxInFlight: 2,
      load: (key) => {
        const n = (calls.get(key) ?? 0) + 1;
        calls.set(key, n);
        // `a` fails twice (a rate limit) then loads; `b` is missing for good.
        if (key === 'a' && n <= 2) return Promise.reject(new Error('429'));
        if (key === 'b')
          return Promise.reject(Object.assign(new Error('404'), { permanent: true }));
        return Promise.resolve({ value: key, bytes: 1 });
      },
      onLoad: (key) => loaded.push(key),
      onError: (key) => errors.push(key),
    });
    loader.want(['a', 'b']);
    await new Promise((r) => setTimeout(r, 300));
    expect(loaded).toEqual(['a']);
    expect(calls.get('a')).toBe(3);
    expect(calls.get('b')).toBe(1);
    expect(errors).toEqual(['a', 'b', 'a']);
    expect(loader.stats()).toMatchObject({ loaded: 1, failed: 1, retried: 2 });
  } finally {
    Object.assign(RETRY_MS, saved);
  }
});

test('a key the queue drops is asked for again only on the next want, never in a loop', async () => {
  const queue = createFetchQueue(1);
  let priority = Infinity;
  let loads = 0;
  const loader = createLoader<number>({
    cap: 10,
    maxInFlight: 4,
    load: async () => {
      loads++;
      return {
        value: await queue.run(
          () => priority,
          async () => 1,
        ),
        bytes: 1,
      };
    },
  });
  loader.want(['a']);
  queue.pump();
  // Let any promise callbacks run: a dropped key asked for again at once would spin here.
  for (let k = 0; k < 50; k++) await Promise.resolve();
  expect(loads).toBe(1);
  expect(loader.hasSkipped()).toBe(true);
  priority = 1;
  loader.want(['a']);
  for (let k = 0; k < 50; k++) await Promise.resolve();
  expect(loader.has('a')).toBe(true);
  expect(loads).toBe(2);
});

/** A task that runs until released, or fails once its signal aborts (as a fetch does). */
function abortable(started: string[], release: Map<string, () => void>, key: string) {
  return (signal: AbortSignal) =>
    new Promise<string>((resolve, reject) => {
      started.push(key);
      release.set(key, () => resolve(key));
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
}

test('the fetch queue cancels a running request no longer wanted; its place frees as it ends', async () => {
  const queue = createFetchQueue(2);
  const started: string[] = [];
  const release = new Map<string, () => void>();
  const priority = new Map([
    ['a', 1],
    ['b', 2],
    ['c', 3],
  ]);
  const signals = new Map<string, AbortSignal>();
  const a = queue.run(
    () => priority.get('a')!,
    (signal) => {
      signals.set('a', signal);
      return abortable(started, release, 'a')(signal);
    },
  );
  // `b` does not heed its signal: it runs on and holds its place.
  const b = queue.run(
    () => priority.get('b')!,
    (signal) => {
      signals.set('b', signal);
      return new Promise<string>((resolve) => {
        started.push('b');
        release.set('b', () => resolve('b'));
      });
    },
  );
  const c = queue.run(() => priority.get('c')!, abortable(started, release, 'c'));
  expect(started).toEqual(['a', 'b']);
  // A frame's priorities: `a` and `b` no longer wanted.
  priority.set('a', Infinity);
  priority.set('b', Infinity);
  queue.pump();
  expect(signals.get('a')!.aborted && signals.get('b')!.aborted).toBe(true);
  await expect(a).rejects.toBeInstanceOf(Skipped);
  await Promise.resolve();
  // `a`'s place went to `c`; `b`'s is held until it ends, and its answer still counts.
  expect(started).toEqual(['a', 'b', 'c']);
  expect(queue.stats()).toMatchObject({ active: 2, waiting: 0 });
  release.get('b')!();
  await expect(b).resolves.toBe('b');
  // A wanted request is never cancelled.
  queue.pump();
  release.get('c')!();
  await expect(c).resolves.toBe('c');
  expect(queue.stats()).toEqual({ active: 0, waiting: 0, bytes: 0, merged: 0 });
});

test('a failure of a running request that was not cancelled stays a failure', async () => {
  const queue = createFetchQueue(1);
  const run = queue.run(
    () => 1,
    () => Promise.reject(new Error('503')),
  );
  await expect(run).rejects.toThrow('503');
});

test('the loader cancels a load a new want no longer names, and asks again once wanted', async () => {
  const started: string[] = [];
  const release = new Map<string, () => void>();
  const signals = new Map<string, AbortSignal>();
  const loader = createLoader<string>({
    cap: 10,
    maxInFlight: 2,
    load: async (key, signal) => {
      signals.set(key, signal);
      return { value: await abortable(started, release, key)(signal), bytes: 1 };
    },
  });
  loader.want(['a', 'b', 'c']);
  expect(started).toEqual(['a', 'b']);
  // The view moved: `a` is no longer wanted and is cancelled; `c` takes its place.
  loader.want(['b', 'c']);
  expect(signals.get('a')!.aborted).toBe(true);
  expect(signals.get('b')!.aborted).toBe(false);
  for (let k = 0; k < 10; k++) await Promise.resolve();
  expect(started).toEqual(['a', 'b', 'c']);
  expect(loader.has('a') || loader.failed('a') || loader.hasSkipped()).toBe(false);
  expect(loader.stats()).toMatchObject({ inFlight: 2, cancelled: 1, failed: 0 });
  release.get('b')!();
  release.get('c')!();
  for (let k = 0; k < 10; k++) await Promise.resolve();
  // Wanted again: asked for again at once.
  loader.want(['a', 'b', 'c']);
  expect(started).toEqual(['a', 'b', 'c', 'a']);
  release.get('a')!();
  for (let k = 0; k < 10; k++) await Promise.resolve();
  expect(loader.get('a')).toBe('a');
  expect(loader.requestOrder()).toEqual(['a', 'b', 'c', 'a']);
});

test('TASK-737: ranges of one file waiting side by side go as one request, each answered as it arrives', async () => {
  const file = Uint8Array.from({ length: 100 }, (_, i) => i);
  const reads: [string, number, number][] = [];
  const finish: (() => void)[] = [];
  // A read that hands over its first 25 bytes at once, the rest when finished.
  const read: SpanRead = (name, offset, length, signal, progress) => {
    reads.push([name, offset, length]);
    const out = new Uint8Array(length);
    out.set(file.subarray(offset, offset + Math.min(25, length)));
    progress(out, Math.min(25, length));
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')));
      finish.push(() => {
        out.set(file.subarray(offset, offset + length));
        resolve(out);
      });
    });
  };
  const queue = createFetchQueue(1, () => Infinity, { read, gap: 4, within: 100, most: 1000 });
  const priority = new Map([
    ['a', 1],
    ['b', 2],
    ['c', 3],
    ['far', 3],
    ['late', 500],
    ['other', 0],
  ]);
  const span = (key: string, f: string, offset: number, length: number) =>
    queue.runSpan(() => priority.get(key)!, { file: f, offset, length });
  // A task holds the one place while the ranges come in.
  let free = () => {};
  void queue.run(
    () => -1,
    () => new Promise<void>((resolve) => (free = resolve)),
  );
  const got: Record<string, Uint8Array | Error> = {};
  const keep = (key: string) => (p: Promise<Uint8Array>) =>
    p.then(
      (b) => void (got[key] = b),
      (e: Error) => void (got[key] = e),
    );
  keep('b')(span('b', 'x', 30, 10)); // after a, 2 bytes between
  keep('a')(span('a', 'x', 10, 18));
  keep('c')(span('c', 'x', 0, 10)); // just before a
  keep('far')(span('far', 'x', 60, 30)); // 20 bytes past b: not merged
  keep('late')(span('late', 'x', 40, 5)); // next to b, but its priority is too far behind
  keep('other')(span('other', 'y', 40, 5)); // another file
  free();
  await new Promise((r) => setTimeout(r, 0));
  // The best (another file's) first, alone.
  expect(reads).toEqual([['y', 40, 5]]);
  finish.shift()!();
  await new Promise((r) => setTimeout(r, 0));
  // Then a with c and b: one read of 0-40; c (bytes 0-10) is answered with the first bytes.
  expect(reads[1]).toEqual(['x', 0, 40]);
  expect(queue.stats().merged).toBe(2);
  expect(Array.from(got.c as Uint8Array)).toEqual(Array.from(file.subarray(0, 10)));
  expect(got.a).toBeUndefined();
  finish.shift()!();
  await new Promise((r) => setTimeout(r, 0));
  expect(Array.from(got.a as Uint8Array)).toEqual(Array.from(file.subarray(10, 28)));
  expect(Array.from(got.b as Uint8Array)).toEqual(Array.from(file.subarray(30, 40)));
  // Then far, then late, each alone.
  expect(reads[2]).toEqual(['x', 60, 30]);
  // No longer wanted while it runs: cancelled, and it ends as skipped.
  priority.set('far', Infinity);
  priority.set('late', Infinity);
  queue.pump();
  await new Promise((r) => setTimeout(r, 0));
  expect(got.far).toBeInstanceOf(Skipped);
  expect(got.late).toBeInstanceOf(Skipped);
  expect(queue.stats()).toMatchObject({ active: 0, waiting: 0 });
});
