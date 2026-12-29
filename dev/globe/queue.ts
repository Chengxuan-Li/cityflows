// Prototype (not for main): the order in which wanted work is handed to the workers. Knows
// nothing of three.js, nor of what a job is made of. It fetches what a tile is made of, hands the tile
// to a worker, and lets go of both when the tile is no longer wanted.
import { WORLD, tileFrame, tileKey, tileOfUnit, type TileId } from './overture';
import type { Level } from './select';

/** A tile of an archive, or of anything else the caller can fetch. */
export interface Source {
  theme: string;
  tile: TileId;
  /** Fetched before the job, which starts without it where its fetch failed: the job asks for it
   * itself (`need`), and says what comes of it. */
  ahead?: true;
}
const sourceKey = ({ theme, tile }: Source) => `${theme}/${tileKey(tile)}`;

/** What a fetch gives: the data, nothing where there is none, and the bytes it took on the link: none
 * for what the browser had kept, which tells nothing of the size (`Estimates`). */
export interface Fetched {
  data?: ArrayBuffer;
  bytes: number;
}

/** A tile that is wanted and not there yet. */
export interface TileRequest {
  /** Names the work with all it depends on (level, tile, rules): another key is other work. */
  key: string;
  tile: TileId;
  level: Level;
  /** What is fetched before a worker gets it, in this order. Empty: nothing. */
  sources: readonly Source[];
  /** Whether the tile is in the camera's view; it is unless this says no. */
  inView?: boolean;
}

/** Where the order is measured from: the camera's target in units, and the camera's height over
 * the ground in metres. */
export interface QueueView {
  ux: number;
  uy: number;
  heightM: number;
}

// The order, the caps and the pauses are Frankfurt's: src/tiled/release.ts (`priorityOf`,
// `bytesFor`) and src/tiled/tiles.ts (`createFetchQueue`, `createLoader`) on claude/a2-round2.

/** Each level's handicap, metres. The coarse tiles are the view's first picture and go before all;
 * the plain tiles go after every full one, and the near detail after both. The steps are larger
 * than any distance at which such a tile is wanted, so the levels do not mix. */
const COARSE_M = -1e8;
const LEVEL_M: Readonly<Record<Level, number>> = {
  L5: COARSE_M,
  L4: COARSE_M,
  L3: COARSE_M,
  L2: COARSE_M,
  L1: 0,
  'L1-plain': 5e4,
  N: 1e5,
};
/** The handicap of a tile out of the camera's view, metres. */
const OUT_OF_VIEW_M = 2000;

/** The place of a tile in the order, lowest first: metres from the target less the camera's height,
 * with the handicaps. */
export const priorityOf = (level: Level, inView: boolean, distanceM: number, heightM: number) =>
  LEVEL_M[level] + (inView ? 0 : OUT_OF_VIEW_M) + Math.max(0, distanceM - heightM);

/** Fetches in flight at most. */
export const MAX_FETCHES = 8;
/** Bytes in flight at most (beyond one fetch) while the best that waits has this priority: about
 * half a second of a home link, less for what comes later, so that the link is free when something
 * better is asked for. */
export const bytesFor = (priority: number) =>
  priority < 1000 ? 4e6 : priority < 3000 ? 2.5e6 : 1.5e6;

/** A fetch without an end is given up after this long, milliseconds, and counts as failed: a job that
 * waits for it goes on without it or fails, and with it the only near detail there may be. What may be
 * in flight at once comes within it on a link of half a megabit a second. */
export const FETCH_MS = 90_000;
/** A fetch was not answered in time. The signal of the request it ends has it as its reason. */
export class OutOfTime extends Error {
  constructor(ms: number) {
    super(`no answer for ${ms / 1000} s`);
  }
}

/** Milliseconds until a fetch that failed `failures` times is asked for again. */
export const retryAfter = (failures: number) => Math.min(120000, 4000 * 2 ** (failures - 1));

/** Bytes on the link of one fetch, by theme and zoom: about what the tiles over Freiburg,
 * Frankfurt, Manhattan and Tokyo come to in release 2026-12-16.0, packed. The zooms are those of the
 * levels: 14 (and 13 for the base) for `L1` and `N`, then 12, 10, 8 and 6 for `L2` to `L5`. */
const EXPECTED_BYTES: Readonly<Record<string, Readonly<Record<number, number>>>> = {
  buildings: { 14: 450e3, 13: 160e3, 12: 90e3, 10: 7e3, 8: 1e3, 6: 1e3 },
  base: { 13: 1300e3, 12: 95e3, 10: 520e3, 8: 1450e3, 6: 2300e3 },
  transportation: { 14: 800e3, 13: 360e3, 12: 290e3, 10: 530e3, 8: 970e3, 6: 900e3 },
};
const EXPECTED_ELSE = 500e3;
/** How far an estimate moves towards each size seen. */
const LEARN = 0.25;

/** What a fetch is expected to take: the table, corrected by what came. */
export class Estimates {
  private readonly learned = new Map<string, number>();

  of({ theme, tile }: Source) {
    return (
      this.learned.get(`${theme}/${tile.z}`) ?? EXPECTED_BYTES[theme]?.[tile.z] ?? EXPECTED_ELSE
    );
  }

  seen(source: Source, bytes: number) {
    const was = this.of(source);
    this.learned.set(`${source.theme}/${source.tile.z}`, was + (bytes - was) * LEARN);
  }
}

/** The answer to a job that asks for a source although it is no longer wanted. */
export class Unwanted extends Error {
  constructor() {
    super('no longer wanted');
    this.name = 'Unwanted';
  }
}

export interface QueueOptions<T extends TileRequest, W> {
  workers: readonly W[];
  /** Fetches a source. It fails with `permanent: true` on the error where asking again cannot
   * help: the archive is gone. Any other failure is tried again. */
  fetch: (source: Source, signal: AbortSignal) => Promise<Fetched>;
  /** Whether a source is at hand, so that its fetch takes no place in flight. */
  cached?: (source: Source) => boolean;
  /** Hands a tile to a worker. */
  start: (worker: W, id: number, item: T) => void;
  /** Tells a worker that the job it is on is no longer wanted (cancel.ts). */
  cancel: (worker: W, id: number) => void;
  /** Whether a tile whose sources are in can start: near detail waits for the tile it is for. */
  mayStart?: (item: T) => boolean;
  /** A tile is given up, since the archive of something it is made of is gone. It is told again each
   * time the tile is wanted again. */
  lost?: (item: T, error: Error) => void;
  /** An archive does not answer, or does again (`away`). */
  onAway?: () => void;
}

/** A wanted tile's place in the order. */
interface Place {
  priority: number;
  /** Units from the target to the tile's nearest point, and to its centre. */
  edge: number;
  centre: number;
}

interface Entry<T> {
  item: T;
  place: Place;
  /** The job that makes it. */
  job?: number;
  /** What that job asked for beside the tile's own sources. */
  asked: Source[];
}

interface Load {
  source: Source;
  /** That of the first tile that wants it. */
  priority: number;
  state: 'waiting' | 'loading' | 'ready';
  data?: ArrayBuffer;
  abort?: AbortController;
  /** Bytes it is counted for while it is in flight. */
  counted?: number;
  /** Jobs that wait for it. */
  jobs: { id: number; resolve: (data?: ArrayBuffer) => void; reject: (error: Error) => void }[];
}

function placeOf(item: TileRequest, view: QueueView): Place {
  const span = WORLD / 2 ** item.tile.z;
  let dx = (item.tile.x + 0.5) * span - view.ux;
  dx = Math.abs(dx - Math.round(dx / WORLD) * WORLD); // The shorter way round the Earth.
  const dy = Math.abs((item.tile.y + 0.5) * span - view.uy);
  const edge = Math.hypot(Math.max(0, dx - span / 2), Math.max(0, dy - span / 2));
  const { mPerUnit } = tileFrame(tileOfUnit(view.ux, view.uy));
  const priority = priorityOf(
    item.level,
    item.inView !== false,
    edge * mPerUnit,
    Math.max(0, view.heightM),
  );
  return { priority, edge, centre: Math.hypot(dx, dy) };
}

const inOrder = (a: Entry<TileRequest>, b: Entry<TileRequest>) =>
  a.place.priority - b.place.priority ||
  a.place.edge - b.place.edge ||
  a.place.centre - b.place.centre ||
  (a.item.key < b.item.key ? -1 : 1);

/** The tiles that are wanted and not there yet: their fetches, then their jobs. */
export class RequestQueue<T extends TileRequest, W> {
  readonly estimates = new Estimates();
  /** By key, in the order of service. */
  private entries = new Map<string, Entry<T>>();
  /** What the entries need, by source, in the order of service. */
  private loads = new Map<string, Load>();
  /** The job each worker is on; without an entry once it is cancelled. Its level stays: a job holds its
   * memory until its worker says that it stopped. */
  private readonly busy = new Map<W, { id: number; level: Level; entry?: Entry<T> }>();
  /** The worker that built a near detail last, and of which tile: it keeps the city of that (kept.ts). */
  private lastNear?: { worker: W; tile: string };
  /** Sources that failed: how often, and when to ask again (never, for a final failure). Kept when
   * the tile is dropped, so that a camera that moves does not ask a failing host again at once. */
  private readonly failed = new Map<string, { n: number; at: number; error: Error }>();
  /** The archives, by theme, whose last answer was none: since when, by the page's clock, and why. */
  private readonly silent = new Map<string, { since: number; reason: string }>();
  private loading = 0;
  private loadingBytes = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private nextJob = 1;
  private readonly counts = { fetched: 0, aborted: 0, retried: 0, cancelled: 0 };

  constructor(private readonly options: QueueOptions<T, W>) {}

  /** An id for a job, also for one the caller hands out itself. */
  nextId() {
    return this.nextJob++;
  }

  /** What is wanted now and not there yet; leave out what is held and what failed for good. Ranks
   * it, and lets go of the rest: what waits is dropped, what loads is aborted, and a job is
   * cancelled. */
  want(items: readonly T[], view: QueueView) {
    const next = new Map<string, Entry<T>>();
    for (const item of items) {
      const gone = this.goneOf(item);
      if (gone) {
        this.options.lost?.(item, gone);
        continue;
      }
      const entry = this.entries.get(item.key) ?? { item, place: placeOf(item, view), asked: [] };
      entry.item = item;
      entry.place = placeOf(item, view);
      next.set(item.key, entry);
    }
    for (const [worker, running] of this.busy) {
      if (!running.entry || next.has(running.entry.item.key)) continue;
      running.entry = undefined;
      this.counts.cancelled++;
      this.refuse(running.id);
      this.options.cancel(worker, running.id);
    }
    this.entries = new Map([...next].sort(([, a], [, b]) => inOrder(a, b)));
    this.relist();
    this.pump();
  }

  /** The tile a job is for, while it is wanted: a result of any other job is discarded. */
  current(id: number): T | undefined {
    for (const running of this.busy.values()) if (running.id === id) return running.entry?.item;
    return undefined;
  }

  /** A worker is done with a job: with its last result, an error, or since it was cancelled. Gives
   * the tile if it is still wanted. The caller takes the result, then calls `pump`. */
  finish(worker: W, id: number): T | undefined {
    const running = this.busy.get(worker);
    if (running?.id !== id) return undefined;
    this.busy.delete(worker);
    const { entry } = running;
    if (!entry) return undefined;
    this.refuse(id);
    this.entries.delete(entry.item.key);
    this.relist();
    return entry.item;
  }

  /** A source for job `id` of a worker: at once if the tile was fetched with it, else fetched with
   * the place of its tile. The buffer is shared, so it must be copied before it is transferred.
   * Fails with `Unwanted` if the job is not wanted, or no longer; and with the fetch's own error
   * after one failure, or at once while that source waits out a pause or its archive is gone: the job
   * goes on without it or fails, but does not hold its worker until the host answers. */
  need(worker: W, id: number, source: Source): Promise<ArrayBuffer | undefined> {
    const running = this.busy.get(worker);
    const entry = running?.entry;
    if (running?.id !== id || !entry) return Promise.reject(new Unwanted());
    const key = sourceKey(source);
    const failure = this.failed.get(key);
    if (failure && failure.at > performance.now()) return Promise.reject(failure.error);
    if (![...entry.item.sources, ...entry.asked].some((had) => sourceKey(had) === key)) {
      entry.asked.push(source);
      this.relist();
    }
    const load = this.loads.get(key)!;
    if (load.state === 'ready') return Promise.resolve(load.data);
    return new Promise((resolve, reject) => {
      load.jobs.push({ id, resolve, reject });
      this.pump();
    });
  }

  /** Starts what can start. The queue calls it when what is wanted changes and when a fetch ends;
   * the caller after a job's result, and when `mayStart` may answer otherwise. */
  pump() {
    this.startFetches();
    this.startJobs();
  }

  stats() {
    let waiting = 0;
    for (const load of this.loads.values()) if (load.state === 'waiting') waiting++;
    return {
      ...this.counts,
      tiles: this.entries.size,
      waiting,
      loading: this.loading,
      loadingBytes: this.loadingBytes,
      jobs: this.busy.size,
      failing: this.failed.size,
    };
  }

  /** The archives that do not answer while a tile waits for something of them: since when, by the page's
   * clock, and why. */
  away() {
    const waits = new Set<string>();
    for (const [key, { source }] of this.loads) if (this.failed.has(key)) waits.add(source.theme);
    return [...this.silent]
      .filter(([theme]) => waits.has(theme))
      .map(([theme, silence]) => ({ theme, ...silence }));
  }

  /** An archive that was gone is there after all: what is of it is asked for again. */
  returned(theme: string) {
    for (const [key, { at }] of this.failed)
      if (at === Infinity && key.startsWith(`${theme}/`)) this.failed.delete(key);
  }

  /** Whether a tile waits for what may never come: for nothing but what is fetched `ahead` for it, or for
   * a source that failed, until that is there. */
  waitsLong(key: string) {
    const entry = this.entries.get(key);
    if (!entry || entry.job !== undefined) return false;
    const missing = this.missing(entry.item);
    if (!missing.length) return false;
    return (
      missing.every(({ ahead }) => ahead) ||
      missing.some((source) => this.failed.has(sourceKey(source)))
    );
  }

  /** What a tile's job cannot start without yet. A source fetched `ahead` is no longer waited for
   * once it failed, until it is asked for again. */
  private missing({ sources }: T) {
    const now = performance.now();
    return sources.filter((source) => {
      const key = sourceKey(source);
      if (this.loads.get(key)!.state === 'ready') return false;
      return !source.ahead || (this.failed.get(key)?.at ?? 0) <= now;
    });
  }

  /** Why a tile cannot be made, if the archive of something it is made of is gone. */
  private goneOf({ sources }: T) {
    for (const source of sources) {
      const failure = source.ahead ? undefined : this.failed.get(sourceKey(source));
      if (failure?.at === Infinity) return failure.error;
    }
    return undefined;
  }

  /** Lists what the entries need, in their order, and lets go of what none needs any more. */
  private relist() {
    const loads = new Map<string, Load>();
    for (const { item, place, asked } of this.entries.values())
      for (const source of [...item.sources, ...asked]) {
        const key = sourceKey(source);
        if (loads.has(key)) continue;
        const load = this.loads.get(key) ?? {
          source,
          priority: 0,
          state: 'waiting',
          jobs: [],
        };
        load.priority = place.priority;
        loads.set(key, load);
      }
    for (const [key, load] of this.loads) {
      if (loads.has(key) || load.state !== 'loading') continue;
      this.landed(load);
      this.counts.aborted++;
      load.abort!.abort();
    }
    this.loads = loads;
  }

  private startFetches() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const waiting = [...this.loads].filter(([, load]) => load.state === 'waiting');
    const now = performance.now();
    let retry = Infinity;
    let full = false;
    for (const [key, load] of waiting) {
      if (this.options.cached?.(load.source)) {
        this.startFetch(key, load);
        continue;
      }
      const failure = this.failed.get(key);
      if (failure && failure.at > now) {
        retry = Math.min(retry, failure.at);
        continue;
      }
      // What does not fit waits, and so does all that comes after it.
      const bytes = this.estimates.of(load.source);
      full ||=
        this.loading >= MAX_FETCHES ||
        (this.loading > 0 && this.loadingBytes + bytes > bytesFor(load.priority));
      if (full) continue;
      if (failure) this.counts.retried++;
      load.counted = bytes;
      this.loading++;
      this.loadingBytes += bytes;
      this.startFetch(key, load);
    }
    if (retry < Infinity) this.timer = setTimeout(() => this.pump(), Math.ceil(retry - now));
  }

  private startFetch(key: string, load: Load) {
    const abort = new AbortController();
    load.abort = abort;
    load.state = 'loading';
    this.counts.fetched++;
    const fetched = async () => this.options.fetch(load.source, abort.signal);
    let limit: ReturnType<typeof setTimeout>;
    const late = new Promise<never>((_, reject) => {
      limit = setTimeout(() => reject(new OutOfTime(FETCH_MS)), FETCH_MS);
      abort.signal.addEventListener('abort', () => clearTimeout(limit), { once: true });
    });
    // An aborted fetch was let go of already: whatever it still gives is too late.
    Promise.race([fetched(), late]).then(
      ({ data, bytes }) => {
        if (abort.signal.aborted) return;
        clearTimeout(limit);
        this.landed(load);
        this.failed.delete(key);
        if (data && bytes) this.estimates.seen(load.source, bytes);
        // What the browser had says nothing of the server.
        if (bytes && this.silent.delete(load.source.theme)) this.options.onAway?.();
        this.ready(load, data);
      },
      (error: unknown) => {
        if (abort.signal.aborted) return;
        // Also what the time ran out for: the request itself goes on otherwise.
        abort.abort(error);
        this.landed(load);
        const n = (this.failed.get(key)?.n ?? 0) + 1;
        const final = (error as { permanent?: boolean } | undefined)?.permanent === true;
        const at = final ? Infinity : performance.now() + retryAfter(n);
        const reason = error instanceof Error ? error : new Error(String(error));
        this.failed.set(key, { n, at, error: reason });
        const { theme } = load.source;
        if (final) this.silent.delete(theme);
        else if (!this.silent.has(theme)) {
          this.silent.set(theme, { since: performance.now(), reason: reason.message });
          this.options.onAway?.();
        }
        load.state = 'waiting';
        // The jobs that asked for it go on; it is tried again only for tiles that are made of it.
        for (const job of load.jobs.splice(0)) job.reject(reason);
        for (const entry of this.entries.values())
          entry.asked = entry.asked.filter((source) => sourceKey(source) !== key);
        const lost = [...this.entries.values()].filter(
          ({ item, job }) => final && job === undefined && this.goneOf(item),
        );
        for (const { item } of lost) this.entries.delete(item.key);
        this.relist();
        for (const { item } of lost) this.options.lost?.(item, reason);
        this.pump();
      },
    );
  }

  /** A fetch is no longer in flight. */
  private landed(load: Load) {
    if (load.counted === undefined) return;
    this.loading--;
    this.loadingBytes -= load.counted;
    load.counted = undefined;
  }

  private ready(load: Load, data: ArrayBuffer | undefined) {
    load.state = 'ready';
    load.data = data;
    for (const job of load.jobs.splice(0)) job.resolve(data);
    this.pump();
  }

  /** Answers what a job still waits for. */
  private refuse(id: number) {
    for (const load of this.loads.values()) {
      const [mine, others] = [true, false].map((own) =>
        load.jobs.filter((job) => (job.id === id) === own),
      );
      load.jobs = others!;
      for (const job of mine!) job.reject(new Unwanted());
    }
  }

  private startJobs() {
    const free = this.options.workers.filter((worker) => !this.busy.has(worker));
    /** A tile's own view is still on its way: the near detail, which keeps a worker for seconds,
     * is not started before it. One that waits out a pause does not count. */
    let coming = false;
    /** One near detail at a time: while it is built it holds 1 GB and more of the 4 GB of JavaScript
     * heap that the page and all its workers share, and without room there the page's process ends. */
    let near = [...this.busy.values()].some(({ level }) => level === 'N');
    for (const entry of this.entries.values()) {
      if (!free.length) return;
      const { item } = entry;
      if (entry.job !== undefined || ((coming || near) && item.level === 'N')) continue;
      const missing = this.missing(item);
      if (missing.length) {
        const now = performance.now();
        coming ||=
          item.level !== 'N' &&
          missing.every((source) => (this.failed.get(sourceKey(source))?.at ?? 0) <= now);
        continue;
      }
      if (this.options.mayStart && !this.options.mayStart(item)) continue;
      let worker: W = free[0]!;
      if (item.level === 'N') {
        near = true;
        const last = this.lastNear;
        // The same tile again, as after an edit: its worker has the city already, and any other would
        // import it once more. The job that it is on now is a short one. It ends, or the worker is ended
        // once it is silent (tile-plan.ts `STUCK_MS`); waiting for a fetch is no silence, but that ends
        // too (`FETCH_MS`).
        if (last?.tile === tileKey(item.tile) && this.busy.has(last.worker)) continue;
        // What a near detail leaves in its worker for good (compiled code, what the app's modules keep)
        // is then in one of them, not in each. Its garbage is no reason: that is swept after every job.
        if (last && free.includes(last.worker)) worker = last.worker;
        this.lastNear = { worker, tile: tileKey(item.tile) };
      }
      free.splice(free.indexOf(worker), 1);
      entry.job = this.nextId();
      this.busy.set(worker, { id: entry.job, level: item.level, entry });
      this.options.start(worker, entry.job, item);
    }
  }
}
