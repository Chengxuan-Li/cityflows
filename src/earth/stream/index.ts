/** The tile loader (contract: `Stream`). It decides which zoom-14 tiles to fetch and build, in what
 * order, and which to drop:
 *
 * - Order: the tiles in view, nearest the eye first, then a margin round them. A destination given
 *   to `prepare` (the end of a flight) is loaded as if it were in view, so that its buildings are
 *   ready on arrival.
 * - Fetches: a few at once, aborted when their tile is no longer wanted.
 * - Builds: a small pool of workers, each given one job at a time and the next waiting, so a change
 *   of view or rules costs at most the job running; stale jobs are cancelled.
 * - Rules: the decoded features of loaded tiles are kept; `setRules` rebuilds them from the eye
 *   outwards, and each tile is reported (`rebuilt`) only when its new version is ready, so the old
 *   one stays drawn until then and nothing flashes.
 * - Memory: the built tiles' bytes stay under `maxBytes`; tiles that leave the view are kept while
 *   there is room and dropped farthest first when there is not. A tile in view is never dropped to
 *   make room for another; the farther ones then wait.
 * - Distance: beyond `nearM` a tile is built with `farRules` (plainer), when given.
 * - Failure: a tile that cannot be fetched or built is reported and tried again later, while the
 *   view still wants it; until then the map's own ground shows there.
 *
 * Changes are reported through `onChange` after the call that caused them, at most once a turn of
 * the event loop. */
import {
  changedBetween,
  type Camera,
  type Rules,
  type Stream,
  type StreamChange,
  type StreamOptions,
  type TileBuilt,
  type TileFeatures,
  type TileId,
} from '../contract';
import { Pool, type PoolReply } from './pool';
import { tilesAround, tilesForView, viewDefaults, type ViewOptions, type WantedTile } from './view';

/** The loader's own settings, beyond the contract's. */
export interface StreamTuning extends Partial<ViewOptions> {
  /** Build workers (default: the cores less one, 1 to 4). */
  workers?: number;
  /** Fetches at once (default 6). */
  fetches?: number;
  /** The rules for tiles beyond `nearM`; without it they are built as the near ones. */
  farRules?: (rules: Rules) => Rules;
  /** Pauses before a failed tile is tried again, milliseconds. */
  retryMs?: readonly number[];
  /** Clock, for tests. */
  now?: () => number;
}

/** A `Stream` with what the loader adds to the contract (proposed for contract 3). */
export interface LoaderStream extends Stream {
  /** Loads the view a camera will have, as if it were in view (a flight's end); `null` ends it.
   * Nothing is drawn or dropped for it that the present view would not. */
  prepare(destination: Camera | null): void;
  /** Counts for the page's debug panel and the probes. */
  stats(): LoaderStats;
}

export interface LoaderStats {
  wanted: number;
  inView: number;
  shown: number;
  pending: number;
  fetching: number;
  building: number;
  bytes: number;
  failed: number;
  /** Tiles built, and the milliseconds the workers spent on them. */
  builds: number;
  buildMs: number;
}

interface Entry {
  tile: TileId;
  key: string;
  features?: TileFeatures;
  fetch?: AbortController;
  /** The job building it, and with what rules version. */
  job?: number;
  jobRules?: string;
  /** What the page draws for it now. */
  shown?: { rules: string; bytes: number; ids: string[]; drawn: Uint32Array };
  failures: number;
  retryAt: number;
  error?: string;
}

const coresLessOne = () =>
  Math.max(
    1,
    Math.min(4, ((typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 2) - 1),
  );

export function createStream(options: StreamOptions & StreamTuning): LoaderStream {
  const view: ViewOptions = {
    farthestM: options.farthestM ?? viewDefaults.farthestM,
    nearM: options.nearM ?? viewDefaults.nearM,
    margin: options.margin ?? viewDefaults.margin,
  };
  const now = options.now ?? (() => performance.now());
  const retryMs = options.retryMs ?? [2000, 5000, 15000, 60000];
  const maxFetches = options.fetches ?? 6;
  let rules = options.rules;
  let farRules = options.farRules ? options.farRules(rules) : rules;
  let camera: Camera | null = null;
  let destination: Camera | null = null;
  let wanted: WantedTile[] = [];
  let wantedKeys = new Map<string, WantedTile>();
  const entries = new Map<string, Entry>();
  const jobs = new Map<number, Entry>();
  let bytes = 0;
  let fetching = 0;
  let builds = 0;
  let buildMs = 0;
  let disposed = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  // What waits to be reported.
  let change: StreamChange = {
    added: [],
    rebuilt: [],
    dropped: [],
    buildingsChanged: 0,
    pending: 0,
    failed: [],
  };
  let reportQueued = false;
  let lastPending = -1;
  let dirty = true;

  const pool = new Pool(options.newWorker, options.workers ?? coresLessOne(), 2, onBuilt);

  const rulesFor = (w: WantedTile | undefined) => (w?.far ? farRules : rules);

  function queueReport() {
    if (reportQueued || disposed) return;
    reportQueued = true;
    setTimeout(() => {
      reportQueued = false;
      if (disposed) return;
      const c = change;
      c.pending = pendingCount();
      const empty = !c.added.length && !c.rebuilt.length && !c.dropped.length && !c.failed.length;
      if (empty && c.pending === lastPending) return;
      lastPending = c.pending;
      change = { added: [], rebuilt: [], dropped: [], buildingsChanged: 0, pending: 0, failed: [] };
      stream.onChange?.(c);
    }, 0);
  }

  const pendingCount = () => wanted.filter((w) => w.inView && !entries.get(w.key)?.shown).length;

  function computeWanted() {
    const seen = camera ? tilesForView(camera, view) : [];
    let list = seen;
    if (destination) {
      const there = tilesAround(destination, view);
      const have = new Set(seen.map((w) => w.key));
      // The destination's tiles count as in view; they follow the present view's own.
      list = [
        ...seen.filter((w) => w.inView),
        ...there.filter((w) => !have.has(w.key)),
        ...seen.filter((w) => !w.inView),
      ];
    }
    wanted = list;
    wantedKeys = new Map(list.map((w) => [w.key, w]));
  }

  function entryOf(w: WantedTile): Entry {
    let e = entries.get(w.key);
    if (!e) {
      e = { tile: w.tile, key: w.key, failures: 0, retryAt: 0 };
      entries.set(w.key, e);
    }
    return e;
  }

  function drop(e: Entry) {
    if (e.fetch) {
      e.fetch.abort();
      e.fetch = undefined;
    }
    if (e.job) {
      pool.cancel(e.job);
      jobs.delete(e.job);
      e.job = undefined;
    }
    if (e.shown) {
      bytes -= e.shown.bytes;
      change.dropped.push(e.tile);
      queueReport();
    }
    entries.delete(e.key);
  }

  /** Frees room for a tile at place `rank` of the wanted list until `need` more bytes fit: tiles
   * no longer wanted first, then wanted ones ranked after it, farthest first. */
  function makeRoom(need: number, rank: number): boolean {
    if (bytes + need <= options.maxBytes) return true;
    const spare = [...entries.values()].filter((e) => e.shown && !wantedKeys.has(e.key));
    // Without a view to measure by, the order they came in is as good as any.
    for (const e of spare) {
      drop(e);
      if (bytes + need <= options.maxBytes) return true;
    }
    // Then margin tiles, farthest first.
    const margin = wanted
      .slice(rank + 1)
      .filter((w) => !w.inView && entries.get(w.key)?.shown)
      .reverse();
    for (const w of margin) {
      drop(entries.get(w.key)!);
      if (bytes + need <= options.maxBytes) return true;
    }
    return bytes + need <= options.maxBytes;
  }

  /** The bytes a tile not yet built may take: the mean of those built; nothing before the first. */
  const guessBytes = () => {
    const shown = [...entries.values()].filter((e) => e.shown);
    return shown.length ? bytes / shown.length : 0;
  };

  function pump() {
    if (disposed) return;
    if (dirty) {
      computeWanted();
      dirty = false;
      // Stop what is no longer wanted: fetches, builds, and the features of tiles not shown.
      for (const e of entries.values()) {
        if (wantedKeys.has(e.key)) continue;
        if (e.fetch) {
          e.fetch.abort();
          e.fetch = undefined;
        }
        if (e.job) {
          pool.cancel(e.job);
          jobs.delete(e.job);
          e.job = undefined;
        }
        if (!e.shown) entries.delete(e.key);
      }
    }
    const t = now();
    let room = true;
    let nextRetry = Infinity;
    for (const [rank, w] of wanted.entries()) {
      const e = entryOf(w);
      const want = rulesFor(w);
      // Rebuilt for the latest rules, from the eye outwards.
      if (e.features && e.shown?.rules !== want.version && e.jobRules !== want.version) {
        if (e.retryAt > t) {
          nextRetry = Math.min(nextRetry, e.retryAt);
          continue;
        }
        if (e.job) {
          pool.cancel(e.job);
          jobs.delete(e.job);
          e.job = undefined;
        }
        if (!e.shown && !(room = room && makeRoom(guessBytes(), rank))) continue;
        if (!pool.free) continue;
        const job = pool.build(e.features, want);
        if (job) {
          e.job = job;
          e.jobRules = want.version;
          jobs.set(job, e);
        }
        continue;
      }
      if (e.features || e.fetch) continue;
      if (e.retryAt > t) {
        nextRetry = Math.min(nextRetry, e.retryAt);
        continue;
      }
      if (fetching >= maxFetches) continue;
      if (!(room = room && makeRoom(guessBytes(), rank))) continue;
      startFetch(e);
    }
    if (nextRetry < Infinity && !retryTimer)
      retryTimer = setTimeout(
        () => {
          retryTimer = undefined;
          pump();
        },
        Math.max(50, nextRetry - t),
      );
  }

  function fail(e: Entry, error: string) {
    e.failures++;
    e.error = error;
    e.retryAt = now() + retryMs[Math.min(e.failures, retryMs.length) - 1]!;
    change.failed.push({ tile: e.tile, error });
    queueReport();
  }

  function startFetch(e: Entry) {
    const stop = new AbortController();
    e.fetch = stop;
    fetching++;
    options.fetchTile(e.tile.z, e.tile.x, e.tile.y, stop.signal).then(
      (features) => {
        fetching--;
        if (e.fetch !== stop || disposed) return;
        e.fetch = undefined;
        e.features = features;
        e.failures = 0;
        pump();
      },
      (error: unknown) => {
        fetching--;
        if (e.fetch !== stop || disposed) return;
        e.fetch = undefined;
        fail(e, String((error as Error)?.message ?? error));
        pump();
      },
    );
  }

  function onBuilt(reply: PoolReply) {
    const e = jobs.get(reply.job);
    jobs.delete(reply.job);
    if (!e || e.job !== reply.job || disposed) return;
    e.job = undefined;
    const version = e.jobRules;
    e.jobRules = undefined;
    if (!reply.built) {
      fail(e, reply.error ?? 'build failed');
      pump();
      return;
    }
    const built: TileBuilt = reply.built;
    builds++;
    buildMs += reply.ms ?? 0;
    if (!wantedKeys.has(e.key) || version !== rulesFor(wantedKeys.get(e.key)).version) {
      pump(); // built for a view or rules that have passed: thrown away
      return;
    }
    const before = e.shown;
    // A new tile beyond the view that finds no room is let go; one in view is always shown.
    if (
      !before &&
      !makeRoom(
        built.bytes,
        wanted.findIndex((w) => w.key === e.key),
      ) &&
      !wantedKeys.get(e.key)!.inView
    ) {
      e.features = undefined;
      e.retryAt = now() + 1000; // not again at once: the view may move and make room
      pump();
      return;
    }
    e.shown = {
      rules: built.rules,
      bytes: built.bytes,
      ids: built.ids,
      drawn: built.drawn.slice(),
    };
    bytes += built.bytes - (before?.bytes ?? 0);
    if (before) {
      change.rebuilt.push(built);
      change.buildingsChanged += changedBetween(before, built);
    } else change.added.push(built);
    queueReport();
    pump();
  }

  const stream: LoaderStream = {
    onChange: null,
    setView(next) {
      if (disposed) return;
      if (
        camera &&
        Math.abs(camera.lon - next.lon) < 1e-7 &&
        Math.abs(camera.lat - next.lat) < 1e-7 &&
        Math.abs(camera.zoom - next.zoom) < 1e-4 &&
        Math.abs(camera.bearingDeg - next.bearingDeg) < 0.05 &&
        Math.abs(camera.pitchDeg - next.pitchDeg) < 0.05 &&
        camera.widthPx === next.widthPx &&
        camera.heightPx === next.heightPx &&
        camera.minZoom === next.minZoom
      )
        return;
      camera = { ...next };
      dirty = true;
      pump();
      queueReport();
    },
    prepare(next) {
      if (disposed) return;
      destination = next ? { ...next } : null;
      // Ending a flight changes nothing until the view says where it is: the camera may still be
      // up high, and what was loaded for the destination is about to be in view.
      if (!next) return;
      dirty = true;
      pump();
    },
    setRules(next) {
      if (disposed || next.version === rules.version) return;
      rules = next;
      farRules = options.farRules ? options.farRules(next) : next;
      pump();
    },
    stats: () => ({
      wanted: wanted.length,
      inView: wanted.filter((w) => w.inView).length,
      shown: [...entries.values()].filter((e) => e.shown).length,
      pending: pendingCount(),
      fetching,
      building: jobs.size,
      bytes,
      failed: [...entries.values()].filter((e) => e.error && !e.features).length,
      builds,
      buildMs,
    }),
    dispose() {
      disposed = true;
      clearTimeout(retryTimer);
      for (const e of entries.values()) e.fetch?.abort();
      entries.clear();
      jobs.clear();
      pool.dispose();
    },
  };
  return stream;
}
