/**
 * Tiled region, phase B: which tiles the page asks for and keeps. The map tiles in a view, nearest
 * its middle first; and a loader that keeps at most a few requests in flight, the wanted ones
 * first in the order given, and holds what it loaded in a least-recently-used cache. Pure but for
 * the `load` it is given (the page's fetch), so a test drives it with its own. A request in flight
 * that is no longer wanted is cancelled through the `AbortSignal` its task or load is given (a
 * task or load that does not heed it runs on, as before).
 */

export interface Grid {
  origin: { x: number; y: number };
  tileM: number;
  cols: number;
  rows: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** The keys (`<col>-<row>`) of the grid's tiles that meet `view` grown by `marginM`, of those in
 * `exists`, nearest the view's middle first (then by key). */
export function tilesInView(grid: Grid, view: Bounds, exists: ReadonlySet<string>, marginM = 0) {
  const { origin, tileM } = grid;
  const c0 = Math.max(0, Math.floor((view.minX - marginM - origin.x) / tileM));
  const c1 = Math.min(grid.cols - 1, Math.floor((view.maxX + marginM - origin.x) / tileM));
  const r0 = Math.max(0, Math.floor((view.minY - marginM - origin.y) / tileM));
  const r1 = Math.min(grid.rows - 1, Math.floor((view.maxY + marginM - origin.y) / tileM));
  const cx = (view.minX + view.maxX) / 2;
  const cy = (view.minY + view.maxY) / 2;
  const out: { key: string; d: number }[] = [];
  for (let c = c0; c <= c1; c++)
    for (let r = r0; r <= r1; r++) {
      const key = `${c}-${r}`;
      if (!exists.has(key)) continue;
      const x = origin.x + (c + 0.5) * tileM;
      const y = origin.y + (r + 0.5) * tileM;
      out.push({ key, d: Math.hypot(x - cx, y - cy) });
    }
  out.sort((a, b) => a.d - b.d || (a.key < b.key ? -1 : 1));
  return out.map((t) => t.key);
}

/** A request the fetch queue dropped: no longer wanted when its turn came, or cancelled in flight. */
export class Skipped extends Error {
  constructor() {
    super('skipped');
  }
}

/** TASK-737: a byte range of a file, read by `SpanRead`. */
export interface Span {
  file: string;
  offset: number;
  length: number;
}
/** Reads `length` bytes of `file` from `offset`, calling `progress` with the bytes so far (into the
 * one array the read fills) as they arrive. */
export type SpanRead = (
  file: string,
  offset: number,
  length: number,
  signal: AbortSignal,
  progress: (bytes: Uint8Array, received: number) => void,
) => Promise<Uint8Array>;

/** TASK-737: how the queue merges byte ranges (`runSpan`): those of one file within `gap` bytes of
 * each other, waiting with a priority within `within` of the best one's, go as one request of at
 * most `most` bytes (more only for the first range). */
export interface Coalesce {
  read: SpanRead;
  gap: number;
  within: number;
  most: number;
}

/**
 * Large regions: one queue for the page's tile requests, at most `maxInFlight` at once. A request
 * waits with its priority (lower first), read again whenever a place frees, so a camera that
 * moves reorders what waits; one whose priority has become Infinity (no longer wanted) is dropped
 * (`Skipped`). With its size (bytes, where known), it starts only while the bytes in flight stay
 * within `bytesFor` its priority (no more for a worse one), or nothing else is in flight: a large
 * tile wanted first is not slowed by others sharing the link, and a link is kept free for the
 * better requests still to come. A running task whose priority reads as Infinity when the queue
 * pumps is cancelled: its `signal` aborts, and if it then fails it ends as `Skipped`. Its place
 * frees when it settles, so the cap holds for tasks that do not heed the signal.
 *
 * TASK-737: a byte range (`runSpan`) that starts takes with it the ranges of the same file waiting
 * next to it (`Coalesce`): one request for the run of a layer's tiles a view wants, which lie side
 * by side in its archive (clustered by Hilbert order). The first range starts by the rules above;
 * those it takes go with it whatever the bytes in flight (they are no worse wanted, and one
 * request costs a round trip less than two). Each range's bytes are its own as soon as they
 * arrive, and they count in flight only until then, so a large request no longer holds back the
 * next ones once most of it is in. The request is cancelled only once none of its ranges is wanted.
 */
export function createFetchQueue(
  maxInFlight: number,
  bytesFor: (priority: number) => number = () => Infinity,
  coalesce?: Coalesce,
) {
  interface Waiting {
    priority: () => number;
    size: number;
    span?: Span;
    /** A span's bytes, when it went with another's request. */
    resolve?: (bytes: Uint8Array) => void;
    reject?: (e: Error) => void;
    /** A task's start (none for a span). */
    start?: () => void;
    skip: () => void;
  }
  const waiting: Waiting[] = [];
  const running = new Set<{ priority: () => number; cancel: AbortController }>();
  let active = 0,
    activeBytes = 0,
    merged = 0;
  /** The ranges waiting that go with `first`'s (itself included), sorted by offset. */
  function runOf(first: Waiting, bestP: number) {
    const span = first.span!;
    let lo = span.offset,
      hi = span.offset + span.length;
    const group = [first];
    if (!coalesce) return { group, lo, hi };
    const budget = Math.max(span.length, coalesce.most);
    const near = waiting
      .filter((w) => w !== first && w.span?.file === span.file)
      .map((w) => ({ w, p: w.priority() }))
      .filter(({ p }) => p <= bestP + coalesce.within)
      .sort((a, b) => a.p - b.p);
    for (let grew = true; grew;) {
      grew = false;
      for (let k = 0; k < near.length; k++) {
        const { offset, length } = near[k]!.w.span!;
        if (offset > hi + coalesce.gap || offset + length < lo - coalesce.gap) continue;
        const [a, b] = [Math.min(lo, offset), Math.max(hi, offset + length)];
        if (b - a > budget) continue;
        [lo, hi] = [a, b];
        group.push(near[k]!.w);
        near.splice(k--, 1);
        grew = true;
      }
    }
    group.sort((a, b) => a.span!.offset - b.span!.offset);
    return { group, lo, hi };
  }
  function startRun(first: Waiting, bestP: number) {
    const { group, lo, hi } = runOf(first, bestP);
    for (const w of group) if (w !== first) waiting.splice(waiting.indexOf(w), 1);
    merged += group.length - 1;
    const size = hi - lo;
    active++;
    activeBytes += size;
    const self = {
      priority: () => Math.min(...group.map((w) => w.priority())),
      cancel: new AbortController(),
    };
    running.add(self);
    let next = 0;
    /** The bytes it still counts in flight, and those received since the queue last pumped. */
    let counted = size,
      freed = 0;
    const deliver = (bytes: Uint8Array, received: number) => {
      if (received < size) {
        freed += counted - (size - received);
        activeBytes -= counted - (size - received);
        counted = size - received;
      }
      for (; next < group.length; next++) {
        const { offset, length } = group[next]!.span!;
        if (offset + length - lo > received) break;
        // A copy each: the decoder takes its tile's buffer for its worker.
        group[next]!.resolve!(bytes.slice(offset - lo, offset - lo + length));
      }
      if (freed >= 262144) {
        freed = 0;
        pump();
      }
    };
    void coalesce!
      .read(first.span!.file, lo, size, self.cancel.signal, deliver)
      .then((bytes) => {
        deliver(bytes, size);
        if (next < group.length) throw new Error(`${first.span!.file}: range cut short`);
      })
      .catch((e: unknown) => {
        const error = self.cancel.signal.aborted ? new Skipped() : (e as Error);
        for (; next < group.length; next++) group[next]!.reject!(error);
      })
      .finally(() => {
        running.delete(self);
        active--;
        activeBytes -= counted;
        pump();
      });
  }
  function pump() {
    for (const r of running)
      if (!r.cancel.signal.aborted && r.priority() === Infinity) r.cancel.abort();
    while (active < maxInFlight && waiting.length) {
      let best = -1,
        bestP = Infinity;
      for (let k = waiting.length - 1; k >= 0; k--) {
        const p = waiting[k]!.priority();
        if (p === Infinity) {
          waiting.splice(k, 1)[0]!.skip();
          if (best > k) best--;
          continue;
        }
        if (p <= bestP) [best, bestP] = [k, p];
      }
      if (best < 0) return;
      const first = waiting[best]!;
      if (active > 0 && activeBytes + first.size > bytesFor(bestP)) return;
      waiting.splice(best, 1);
      if (first.span && coalesce) startRun(first, bestP);
      else {
        active++;
        activeBytes += first.size;
        first.start!();
      }
    }
  }
  function run<T>(
    priority: () => number,
    task: (signal: AbortSignal) => Promise<T>,
    size = 0,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      waiting.push({
        priority,
        size,
        skip: () => reject(new Skipped()),
        start: () => {
          const self = { priority, cancel: new AbortController() };
          running.add(self);
          let going: Promise<T>;
          try {
            going = task(self.cancel.signal);
          } catch (e) {
            going = Promise.reject(e as Error);
          }
          void going
            .then(resolve, (e: unknown) =>
              reject(self.cancel.signal.aborted ? new Skipped() : (e as Error)),
            )
            .finally(() => {
              running.delete(self);
              active--;
              activeBytes -= size;
              pump();
            });
        },
      });
      pump();
    });
  }
  return {
    run,
    /** A byte range of a file (`Coalesce`; without it, a request of its own). */
    runSpan(priority: () => number, span: Span): Promise<Uint8Array> {
      if (!coalesce) throw new Error('runSpan: a queue made without Coalesce');
      return new Promise<Uint8Array>((resolve, reject) => {
        waiting.push({
          priority,
          size: span.length,
          span,
          resolve,
          reject,
          skip: () => reject(new Skipped()),
        });
        pump();
      });
    },
    /** Reorders what waits (a frame's new priorities) and cancels what runs no longer wanted. */
    pump,
    stats: () => ({ active, waiting: waiting.length, bytes: activeBytes, merged }),
  };
}
export type FetchQueue = ReturnType<typeof createFetchQueue>;

export interface Loaded<T> {
  value: T;
  bytes: number;
}

/**
 * A loader of keyed files: `want(keys)` names what is wanted now, in order; it starts the first
 * of those not loaded nor in flight while fewer than `maxInFlight` are, and as each finishes the
 * next. Loaded values are kept, most recently used last; past `cap` values, or past `capBytes`
 * bytes (their `bytes` summed; phase C2's 3D tiles), the least recently used one that is not
 * wanted goes, but never while those not wanted come to `keepBytes` or less: a view whose wanted
 * tiles alone are past `capBytes` (a camera turning in one place) keeps that many of those it
 * turned from, which it would otherwise drop at once and fetch and build again on turning back. A failed load is kept out of the cache and reported (`failed`), and asked for again
 * while still wanted after a pause that doubles with each failure (`RETRY_MS`): a host's passing
 * failure (a rate limit, a dropped connection) must not leave a tile out for the page's life. A
 * load in flight whose key a `want` no longer names is cancelled (its `signal` aborts); if it then
 * fails it is neither kept nor counted as failed, and is asked for again once wanted.
 */
export const RETRY_MS = { first: 4000, most: 120000 };
export function createLoader<T>(options: {
  cap: number;
  capBytes?: number;
  keepBytes?: number;
  maxInFlight: number;
  load: (key: string, signal: AbortSignal) => Promise<Loaded<T>>;
  onLoad?: (key: string, value: T) => void;
  onEvict?: (key: string, value: T) => void;
  onError?: (key: string, error: unknown) => void;
}) {
  const { cap, maxInFlight, load } = options;
  const capBytes = options.capBytes ?? Infinity;
  const keepBytes = options.keepBytes ?? 0;
  const cache = new Map<string, Loaded<T>>();
  /** The keys in flight, each with its cancel. */
  const inFlight = new Map<string, AbortController>();
  /** Each failed key: its failures and when it may be asked for again (ms, performance.now). */
  const failed = new Map<string, { n: number; at: number }>();
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Keys the queue dropped (`Skipped`) since the last `want`: asked for again only once the next
   * `want` names them. Asked for again at once, a key still in the list whose priority reads as
   * no longer wanted was dropped and asked for in a loop of promise callbacks that never let the
   * page's other work run (a release with the coarse levels at every zoom froze its page). */
  const skipped = new Set<string>();
  let retried = 0,
    cancelled = 0;
  let wanted: string[] = [];
  let wantedSet = new Set<string>();
  let requested = 0;
  let bytes = 0;
  const order: string[] = [];

  function evict() {
    let unwanted = 0;
    for (const [key, value] of cache) if (!wantedSet.has(key)) unwanted += value.bytes;
    const over = () => cache.size > cap || (bytes > capBytes && unwanted > keepBytes);
    if (!over()) return;
    for (const key of [...cache.keys()]) {
      if (!over()) break;
      if (wantedSet.has(key)) continue;
      const gone = cache.get(key)!;
      bytes -= gone.bytes;
      unwanted -= gone.bytes;
      cache.delete(key);
      options.onEvict?.(key, gone.value);
    }
  }

  function pump() {
    const now = performance.now();
    let nextRetry = Infinity;
    for (const key of wanted) {
      if (inFlight.size >= maxInFlight) break;
      if (cache.has(key) || inFlight.has(key) || skipped.has(key)) continue;
      const fail = failed.get(key);
      if (fail && fail.at > now) {
        nextRetry = Math.min(nextRetry, fail.at);
        continue;
      }
      if (fail) retried++;
      const cancel = new AbortController();
      inFlight.set(key, cancel);
      requested++;
      order.push(key);
      load(key, cancel.signal).then(
        (loaded) => {
          inFlight.delete(key);
          failed.delete(key);
          cache.set(key, loaded);
          bytes += loaded.bytes;
          evict();
          options.onLoad?.(key, loaded.value);
          pump();
        },
        (error: unknown) => {
          inFlight.delete(key);
          // Cancelled (no longer wanted): asked for again as soon as it is wanted.
          if (cancel.signal.aborted) cancelled++;
          // Skipped (no longer wanted when its turn came): asked for again when wanted next.
          else if (error instanceof Skipped) skipped.add(key);
          else {
            const n = (failed.get(key)?.n ?? 0) + 1;
            // A failure asking again cannot mend (a missing file) is not asked again.
            const permanent = !!(error as { permanent?: boolean } | null)?.permanent;
            const pause = Math.min(RETRY_MS.most, RETRY_MS.first * 2 ** (n - 1));
            failed.set(key, { n, at: permanent ? Infinity : performance.now() + pause });
            options.onError?.(key, error);
          }
          pump();
        },
      );
    }
    // A wanted key waiting out its pause: asked for again when it ends, even if nothing else moves.
    if (nextRetry < Infinity && !retryTimer)
      retryTimer = setTimeout(
        () => {
          retryTimer = null;
          pump();
        },
        Math.max(0, nextRetry - now),
      );
  }

  return {
    want(keys: readonly string[]) {
      skipped.clear();
      wanted = keys.slice();
      wantedSet = new Set(wanted);
      for (const [key, cancel] of inFlight) if (!wantedSet.has(key)) cancel.abort();
      // The wanted ones are the most recently used, the nearest last.
      for (let i = wanted.length - 1; i >= 0; i--) {
        const hit = cache.get(wanted[i]!);
        if (!hit) continue;
        cache.delete(wanted[i]!);
        cache.set(wanted[i]!, hit);
      }
      evict();
      pump();
    },
    get: (key: string) => cache.get(key)?.value,
    has: (key: string) => cache.has(key),
    /** Whether any key was dropped by the queue since the last `want` (call `want` again). */
    hasSkipped: () => skipped.size > 0,
    /** Whether the last load of `key` failed (it is asked for again later while wanted). */
    failed: (key: string) => failed.has(key),
    entries: () => cache.entries(),
    stats: () => ({
      loaded: cache.size,
      bytes,
      inFlight: inFlight.size,
      requested,
      failed: failed.size,
      retried,
      cancelled,
    }),
    /** Every key requested, in the order the requests went. */
    requestOrder: () => order.slice(),
  };
}
