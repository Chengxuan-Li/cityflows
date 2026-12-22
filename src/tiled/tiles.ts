/**
 * Tiled region, phase B: which tiles the page asks for and keeps. The map tiles in a view, nearest
 * its middle first; and a loader that keeps at most a few requests in flight, the wanted ones
 * first in the order given, and holds what it loaded in a least-recently-used cache. Pure but for
 * the `load` it is given (the page's fetch), so a test drives it with its own.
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

/** A request the fetch queue dropped: no longer wanted when its turn came. */
export class Skipped extends Error {
  constructor() {
    super('skipped');
  }
}

/**
 * Large regions: one queue for the page's tile requests, at most `maxInFlight` at once. A request
 * waits with its priority (lower first), read again whenever a place frees, so a camera that
 * moves reorders what waits; one whose priority has become Infinity (no longer wanted) is dropped
 * (`Skipped`). With its size (bytes, where known), it starts only while the bytes in flight stay
 * within `bytesFor` its priority (no more for a worse one), or nothing else is in flight: a large
 * tile wanted first is not slowed by others sharing the link, and a link is kept free for the
 * better requests still to come.
 */
export function createFetchQueue(
  maxInFlight: number,
  bytesFor: (priority: number) => number = () => Infinity,
) {
  const waiting: {
    priority: () => number;
    size: number;
    start: () => void;
    skip: () => void;
  }[] = [];
  let active = 0,
    activeBytes = 0;
  function pump() {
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
      const { size } = waiting[best]!;
      if (active > 0 && activeBytes + size > bytesFor(bestP)) return;
      active++;
      activeBytes += size;
      waiting.splice(best, 1)[0]!.start();
    }
  }
  return {
    run<T>(priority: () => number, task: () => Promise<T>, size = 0): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        waiting.push({
          priority,
          size,
          skip: () => reject(new Skipped()),
          start: () => {
            let running: Promise<T>;
            try {
              running = task();
            } catch (e) {
              running = Promise.reject(e as Error);
            }
            void running.then(resolve, reject).finally(() => {
              active--;
              activeBytes -= size;
              pump();
            });
          },
        });
        pump();
      });
    },
    /** Reorders what waits (a frame's new priorities). */
    pump,
    stats: () => ({ active, waiting: waiting.length, bytes: activeBytes }),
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
 * wanted goes. A failed load is kept out of the cache and reported (`failed`).
 */
export function createLoader<T>(options: {
  cap: number;
  capBytes?: number;
  maxInFlight: number;
  load: (key: string) => Promise<Loaded<T>>;
  onLoad?: (key: string, value: T) => void;
  onEvict?: (key: string, value: T) => void;
  onError?: (key: string, error: unknown) => void;
}) {
  const { cap, maxInFlight, load } = options;
  const capBytes = options.capBytes ?? Infinity;
  const cache = new Map<string, Loaded<T>>();
  const inFlight = new Set<string>();
  const failed = new Set<string>();
  let wanted: string[] = [];
  let wantedSet = new Set<string>();
  let requested = 0;
  let bytes = 0;
  const order: string[] = [];

  const over = () => cache.size > cap || bytes > capBytes;
  function evict() {
    if (!over()) return;
    for (const key of [...cache.keys()]) {
      if (!over()) break;
      if (wantedSet.has(key)) continue;
      const gone = cache.get(key)!;
      bytes -= gone.bytes;
      cache.delete(key);
      options.onEvict?.(key, gone.value);
    }
  }

  function pump() {
    for (const key of wanted) {
      if (inFlight.size >= maxInFlight) break;
      if (cache.has(key) || inFlight.has(key) || failed.has(key)) continue;
      inFlight.add(key);
      requested++;
      order.push(key);
      load(key).then(
        (loaded) => {
          inFlight.delete(key);
          cache.set(key, loaded);
          bytes += loaded.bytes;
          evict();
          options.onLoad?.(key, loaded.value);
          pump();
        },
        (error: unknown) => {
          inFlight.delete(key);
          // Skipped (no longer wanted when its turn came): asked for again when wanted.
          if (!(error instanceof Skipped)) {
            failed.add(key);
            options.onError?.(key, error);
          }
          pump();
        },
      );
    }
  }

  return {
    want(keys: readonly string[]) {
      wanted = keys.slice();
      wantedSet = new Set(wanted);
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
    entries: () => cache.entries(),
    stats: () => ({
      loaded: cache.size,
      bytes,
      inFlight: inFlight.size,
      requested,
      failed: failed.size,
    }),
    /** Every key requested, in the order the requests went. */
    requestOrder: () => order.slice(),
  };
}
