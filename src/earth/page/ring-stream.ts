/** The simplest loader that works: the tiles in view, nearest the middle first, built in a few
 * workers, dropped when they leave the view or the limit of bytes is passed. It speaks the
 * contract alone, so another loader can take its place. */
import {
  changedBetween,
  tileKey,
  type BuildReply,
  type BuildRequest,
  type Camera,
  type CreateStream,
  type Detail,
  type Rules,
  type Stream,
  type StreamChange,
  type StreamOptions,
  type TileBuilt,
  type TileFeatures,
  type TileId,
} from '../contract';
import { distanceTo, tilesInView } from './footprint';

/** A tile stays until it is this far out of the view, in tiles: a small turn drops nothing. */
const KEPT_MARGIN = 0.5;
/** A loaded tile keeps its level until it is this far past the limit, metres: a camera on the
 * limit does not have it built to and fro. */
const LEVEL_MARGIN_M = 200;
/** Tiles fetched at once. The first goes alone: on a slow link others beside it only delay the
 * first buildings. */
const FETCHES = 4;
/** What a tile is first built at where levels are asked for: a quarter of the work, so that
 * something stands soon. Its own level follows when all tiles in view are shown. */
const FIRST_LEVEL: Detail = 'light';
/** After a failure a tile is left alone this long, and each time twice as long. */
const REST_MS = 4000;

/** The rank of a tile kept though it is out of the view: after all others. */
const ASIDE = 1e9;

interface Entry {
  tile: TileId;
  /** Its place in the order from the middle of the view. */
  rank: number;
  /** The level it is to be built at. */
  detail: Detail;
  fetching?: AbortController;
  features?: TileFeatures;
  /** The job that builds it now, and which `setRules` that job was given. */
  job?: { worker: PoolWorker; id: number; rules: number; detail: Detail };
  /** What is shown of it: enough to count changes, not the meshes, which the page holds. */
  shown?: Pick<TileBuilt, 'ids' | 'drawn' | 'bytes'> & {
    rules: number;
    /** The level it holds, and the one that was asked for: a build that does not heed the level is
     * not asked again and again. */
    detail: Detail;
    asked: Detail;
  };
}

interface PoolWorker {
  worker: Worker;
  job?: number;
}

/** The workers to build in: some of the machine's threads, the page keeps the rest. */
export const poolSize = (threads = globalThis.navigator?.hardwareConcurrency ?? 4) =>
  Math.max(1, Math.min(4, threads - 2));

const nothing = (): StreamChange => ({
  added: [],
  rebuilt: [],
  dropped: [],
  buildingsChanged: 0,
  pending: 0,
  failed: [],
});

export class RingStream implements Stream {
  onChange: ((change: StreamChange) => void) | null = null;
  private readonly entries = new Map<string, Entry>();
  /** The bytes of each tile that was built once, by its level, so that one too many is not built again and
   * again as the limit drops it. */
  private readonly sizes = new Map<string, number>();
  private readonly resting = new Map<string, { until: number; times: number }>();
  private readonly pool: PoolWorker[] = [];
  private rules: Rules;
  /** How often `setRules` was called: a tile built for an earlier count is out of date. */
  private rulesCount = 0;
  private jobs = 0;
  private change = nothing();
  private telling = false;
  private lastPending = 0;
  private over = false;

  constructor(
    private readonly options: StreamOptions,
    private readonly workers = poolSize(),
  ) {
    this.rules = options.rules;
    // Its script is loaded with the page, not once the first tile is there.
    this.addWorker();
  }

  setView(camera: Camera) {
    if (this.over) return;
    const wanted = this.within(
      tilesInView(camera).map((tile) => ({ tile, detail: this.detailFor(tile, camera) })),
    );
    const near = new Set(tilesInView(camera, KEPT_MARGIN).map(tileKey));
    const ranks = new Map(
      wanted.map(({ tile, detail }, rank) => [tileKey(tile), { rank, detail }]),
    );
    for (const [key, entry] of this.entries) {
      const now = ranks.get(key);
      if (now) Object.assign(entry, now);
      else if (entry.shown && near.has(key) && this.fits()) entry.rank = ASIDE;
      else this.drop(key, entry);
    }
    wanted.forEach(({ tile, detail }, rank) => {
      const key = tileKey(tile);
      const rest = this.resting.get(key);
      if (this.entries.has(key) || (rest && rest.until > performance.now())) return;
      this.entries.set(key, { tile, rank, detail });
    });
    this.work();
    this.tell();
  }

  setRules(rules: Rules) {
    if (this.over) return;
    if (rules.version === this.rules.version) return;
    this.rules = rules;
    this.rulesCount++;
    this.work();
    this.tell();
  }

  dispose() {
    this.over = true;
    this.onChange = null;
    for (const { fetching } of this.entries.values()) fetching?.abort();
    for (const { worker } of this.pool) worker.terminate();
    this.entries.clear();
    this.pool.length = 0;
  }

  /** The bytes of the tiles shown. */
  get bytes() {
    let sum = 0;
    for (const { shown } of this.entries.values()) sum += shown?.bytes ?? 0;
    return sum;
  }

  private fits() {
    return this.bytes <= this.options.maxBytes;
  }

  /** The level of a tile from here. */
  private detailFor(tile: TileId, camera: Camera): Detail {
    const { detailOf } = this.options;
    if (!detailOf) return 'town';
    const far = distanceTo(tile, camera);
    const had = this.entries.get(tileKey(tile))?.detail;
    return had &&
      [-LEVEL_MARGIN_M, LEVEL_MARGIN_M].some((more) => detailOf(Math.max(0, far + more)) === had)
      ? had
      : detailOf(far);
  }

  /** As many of the tiles, from the first on, as the limit has room for by what is known of
   * their sizes; always the first. */
  private within(tiles: { tile: TileId; detail: Detail }[]) {
    let sum = 0;
    const end = tiles.findIndex(({ tile, detail }, i) => {
      sum += this.sizes.get(tileKey(tile) + detail) ?? 0;
      return i > 0 && sum > this.options.maxBytes;
    });
    return end < 0 ? tiles : tiles.slice(0, end);
  }

  private drop(key: string, entry: Entry) {
    entry.fetching?.abort();
    if (entry.job) this.cancel(entry);
    this.entries.delete(key);
    if (!entry.shown) return;
    const before = this.change.added.length;
    this.change.added = this.change.added.filter(({ tile }) => tileKey(tile) !== key);
    this.change.rebuilt = this.change.rebuilt.filter(({ tile }) => tileKey(tile) !== key);
    // One the page was never told of is not told to be gone either.
    if (this.change.added.length === before) this.change.dropped.push(entry.tile);
  }

  /** Drops the furthest tiles while the shown ones hold more than the limit. */
  private shed() {
    const shown = [...this.entries].filter(([, { shown }]) => shown);
    shown.sort(([, a], [, b]) => b.rank - a.rank);
    let sum = this.bytes;
    for (const [key, entry] of shown.slice(0, -1)) {
      if (sum <= this.options.maxBytes) break;
      sum -= entry.shown!.bytes;
      this.drop(key, entry);
    }
  }

  private cancel(entry: Entry) {
    const { worker, id } = entry.job!;
    worker.worker.postMessage({ type: 'cancel', job: id } satisfies BuildRequest);
    if (worker.job === id) worker.job = undefined;
    entry.job = undefined;
  }

  /** Starts what can be started, the nearest tiles first: those not shown yet, those of earlier
   * rules, and when every tile in view is shown those of another level. */
  private work() {
    const inOrder = [...this.entries.values()].sort((a, b) => a.rank - b.rank);
    let fetching = inOrder.filter((entry) => entry.fetching).length;
    const atOnce = inOrder.some(({ features }) => features) ? FETCHES : 1;
    for (const entry of inOrder)
      if (!entry.features && !entry.fetching && fetching < atOnce) {
        fetching++;
        void this.fetch(entry);
      }
    const ready = inOrder.filter(({ features, job }) => features && !job);
    for (const entry of ready)
      if (!entry.shown) this.build(entry, this.options.detailOf ? FIRST_LEVEL : entry.detail);
    for (const entry of ready)
      if (entry.shown && entry.shown.rules !== this.rulesCount) this.build(entry, entry.detail);
    if (inOrder.some(({ rank, shown }) => rank < ASIDE && !shown)) return;
    for (const entry of ready)
      if (!entry.job && entry.shown!.asked !== entry.detail) this.build(entry, entry.detail);
  }

  private async fetch(entry: Entry) {
    const { z, x, y } = entry.tile;
    const stop = (entry.fetching = new AbortController());
    try {
      const features = await this.options.fetchTile(z, x, y, stop.signal);
      if (stop.signal.aborted) return;
      entry.features = features;
    } catch (error) {
      if (stop.signal.aborted) return;
      this.fail(entry, error instanceof Error ? error.message : String(error));
    }
    entry.fetching = undefined;
    this.work();
    this.tell();
  }

  private build(entry: Entry, detail: Detail) {
    const free = this.freeWorker();
    if (!free) return;
    const id = ++this.jobs;
    free.job = id;
    entry.job = { worker: free, id, rules: this.rulesCount, detail };
    free.worker.postMessage({
      type: 'build',
      job: id,
      features: entry.features!,
      rules: this.rules,
      options: { detail },
    } satisfies BuildRequest);
  }

  private freeWorker(): PoolWorker | undefined {
    const free = this.pool.find(({ job }) => job === undefined);
    return free || this.pool.length >= this.workers ? free : this.addWorker();
  }

  private addWorker() {
    const made: PoolWorker = { worker: this.options.newWorker() };
    made.worker.onmessage = ({ data }: MessageEvent<BuildReply>) => this.answered(made, data);
    // A worker that cannot run at all says so here, without a job's number.
    made.worker.onerror = (event) => {
      if (made.job !== undefined)
        this.answered(made, {
          type: 'failed',
          job: made.job,
          error: event.message || 'The build worker failed',
        });
    };
    this.pool.push(made);
    return made;
  }

  private answered(from: PoolWorker, reply: BuildReply) {
    if (this.over) return;
    if (from.job === reply.job) from.job = undefined;
    const entry = [...this.entries.values()].find(({ job }) => job?.id === reply.job);
    if (entry) {
      // Rules that changed meanwhile: what came is shown, being newer than what is there, and
      // the tile is built once more.
      const job = entry.job!;
      entry.job = undefined;
      if (reply.type === 'built') this.show(entry, reply.built, job);
      else this.fail(entry, reply.error);
    }
    this.work();
    this.tell();
  }

  private show(
    entry: Entry,
    built: TileBuilt,
    { rules, detail: asked }: { rules: number; detail: Detail },
  ) {
    const { ids, drawn, bytes, detail = 'town' } = built;
    const key = tileKey(entry.tile);
    if (entry.shown) {
      // Another level draws every building otherwise: that is no change of the rules'.
      if (entry.shown.detail === detail)
        this.change.buildingsChanged += changedBetween(entry.shown, built);
      const same = (one: TileBuilt) => tileKey(one.tile) === key;
      const added = this.change.added.findIndex(same);
      if (added >= 0) this.change.added[added] = built;
      else this.change.rebuilt = [...this.change.rebuilt.filter((one) => !same(one)), built];
    } else this.change.added.push(built);
    entry.shown = { ids, drawn, bytes, rules, detail, asked };
    this.sizes.set(key + asked, bytes);
    this.resting.delete(key);
    this.shed();
  }

  private fail(entry: Entry, error: string) {
    const key = tileKey(entry.tile);
    const times = (this.resting.get(key)?.times ?? 0) + 1;
    this.resting.set(key, { until: performance.now() + REST_MS * 2 ** (times - 1), times });
    this.change.failed.push({ tile: entry.tile, error });
    // A tile that is shown stays as it is; its rules are not tried again.
    if (entry.shown) Object.assign(entry.shown, { rules: this.rulesCount, asked: entry.detail });
    else this.entries.delete(key);
  }

  /** Reports what has changed, once for all that changed in this turn. */
  private tell() {
    if (this.telling) return;
    this.telling = true;
    queueMicrotask(() => {
      this.telling = false;
      if (this.over) return;
      const { change } = this;
      change.pending = [...this.entries.values()].filter(
        ({ rank, shown }) => rank < ASIDE && !shown,
      ).length;
      const { added, rebuilt, dropped, failed, pending } = change;
      const news = added.length + rebuilt.length + dropped.length + failed.length;
      if (!news && pending === this.lastPending) return;
      this.lastPending = pending;
      this.change = nothing();
      this.onChange?.(change);
    });
  }
}

export const createStream: CreateStream = (options) => new RingStream(options);
