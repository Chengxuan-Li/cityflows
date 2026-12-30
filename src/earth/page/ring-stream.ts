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
import { countOf } from '../tiles/packed';
import { distanceTo, seesTile, tilesInView } from './footprint';

/** A tile stays until it is this far out of the view, in tiles: a small turn drops nothing. */
const KEPT_MARGIN = 0.5;
/** Where the page hides what is not to be seen (`stays`), tiles stay this far, below the view's least
 * zoom too, down to this one: who comes back finds the town standing. They hold this part of the
 * limit at most. */
const STAY = { margin: 1.5, zoom: 11, part: 0.6 };
/** A camera that will have zoomed this much in a moment is on its way: what it passes gets no
 * second build. */
const PASSING_ZOOM = 0.15;
/** And on a fast way in only so many tiles, those nearest to where it goes, are built: a build takes
 * seconds, and the others would have left the view before they stand. */
const PASSING_TILES = 2;
/** A loaded tile keeps its level until it is this far past the limit, metres: a camera on the
 * limit does not have it built to and fro. */
const LEVEL_MARGIN_M = 200;
/** Tiles fetched at once. The first goes alone until it is there or has failed: on a slow link
 * others beside it only delay the first buildings. */
const FETCHES = 4;
/** What a tile is first built at where levels are asked for: a quarter of the work, so that
 * something stands soon. Its own level follows when all tiles in view are shown. */
const FIRST_LEVEL: Detail = 'light';
/** After a failure a tile is left alone this long, and each time twice as long. */
const REST_MS = 4000;
/** After so many failures it is not tried again until `retry`. */
const TRIES = 3;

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
  /** Whether the quick answer was asked for, and how often what is known of the tile changed. */
  quick?: boolean;
  answer: number;
  /** The job that builds it now, and which `setRules` that job was given. */
  job?: { worker: PoolWorker; id: number } & Made;
  /** What is shown of it: enough to count changes, not the meshes, which the page holds. */
  shown?: Pick<TileBuilt, 'ids' | 'drawn' | 'bytes' | 'detail'> & Made;
}

/** What a build was made from: the count of the rules and of the tile's answers, and the level that
 * was asked for (the build may not heed it, and is not asked again and again). */
interface Made {
  rules: number;
  answer: number;
  asked: Detail;
}

interface PoolWorker {
  worker: Worker;
  job?: number;
  /** It was given a job that was given up since, and may be busy with it still. */
  late?: boolean;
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

/** This loader's own options, beside the contract's. */
interface RingOptions extends StreamOptions {
  /** While it says so, tiles stay at the level they are first built at. `setView` asks again. */
  hold?: () => boolean;
  /** Tiles out of the view, or seen from too far, are kept for a while: the page hides them. */
  stays?: boolean;
}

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
  private camera?: Camera;
  private passing = false;
  private closing = false;
  private over = false;

  constructor(
    private readonly options: RingOptions,
    private readonly workers = poolSize(),
  ) {
    this.rules = options.rules;
    // Its script is loaded with the page, not once the first tile is there.
    this.addWorker();
  }

  /** `soon` is where the camera will be in a moment (ahead.ts): the tiles that will be in view then
   * are fetched and built, and none that will have left it. */
  setView(camera: Camera, soon = camera) {
    if (this.over) return;
    this.camera = soon;
    this.passing = Math.abs(soon.zoom - camera.zoom) > PASSING_ZOOM;
    this.closing = this.passing && soon.zoom > camera.zoom;
    const wanted = this.within(
      tilesInView(soon).map((tile) => ({ tile, detail: this.detailFor(tile, soon) })),
    );
    const stays = this.toKeep(camera, soon);
    const ranks = new Map(
      wanted.map(({ tile, detail }, rank) => [tileKey(tile), { rank, detail }]),
    );
    for (const [key, entry] of this.entries) {
      const now = ranks.get(key);
      if (now) Object.assign(entry, now);
      else if (stays.has(key)) entry.rank = ASIDE;
      else this.drop(key, entry);
    }
    wanted.forEach(({ tile, detail }, rank) => {
      const key = tileKey(tile);
      if (this.entries.has(key) || this.rests(tile)) return;
      this.entries.set(key, { tile, rank, detail, answer: 0 });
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

  /** Of the tiles in view, those that failed: how many are given up, and the ms until the next of
   * the others may be tried again, by `setView`. */
  get failing() {
    const past = this.camera
      ? tilesInView(this.camera).flatMap((tile) => this.resting.get(tileKey(tile)) ?? [])
      : [];
    const next = Math.min(...past.map(({ until }) => until));
    return {
      givenUp: past.filter(({ until }) => until === Infinity).length,
      nextMs: next < Infinity ? Math.max(0, next - performance.now()) : undefined,
    };
  }

  /** Tries at once all that failed. */
  retry() {
    this.resting.clear();
    if (this.camera) this.setView(this.camera);
  }

  /** The bytes of the tiles shown. */
  get bytes() {
    let sum = 0;
    for (const { shown } of this.entries.values()) sum += shown?.bytes ?? 0;
    return sum;
  }

  /** Whether a tile is being built, its first time or anew. */
  get building() {
    return this.pool.some(({ job }) => job !== undefined);
  }

  /** Of the tiles there are, those that stay though the view does not ask for them. */
  private toKeep(camera: Camera, soon: Camera) {
    const seen = new Set(tilesInView(camera).map(tileKey));
    const keep = new Set<string>();
    // A build that runs cannot be stopped: while its tile is in view it is worth showing.
    for (const [key, { job }] of this.entries) if (job && seen.has(key)) keep.add(key);
    const { stays, maxBytes } = this.options;
    // Nor is it lost for a camera that stops short of the town: it has it when it goes on.
    if (
      stays &&
      camera.zoom < camera.minZoom &&
      camera.zoom >= STAY.zoom &&
      soon.zoom >= camera.zoom
    ) {
      const sees = seesTile(camera, STAY.margin);
      for (const [key, { job, tile }] of this.entries) if (job && sees(tile)) keep.add(key);
    }
    if (!stays) {
      if (this.bytes > maxBytes) return keep;
      const near = new Set(tilesInView(camera, KEPT_MARGIN).map(tileKey));
      for (const [key, { shown }] of this.entries) if (shown && near.has(key)) keep.add(key);
      return keep;
    }
    if (Math.max(camera.zoom, soon.zoom) < STAY.zoom) return keep;
    const views = [camera, soon].map((view) => seesTile(view, STAY.margin));
    const near = [...this.entries]
      .filter(([, { shown, tile }]) => shown && views.some((sees) => sees(tile)))
      .map(([key, { tile, shown }]) => ({
        ...{ key, bytes: shown!.bytes, far: distanceTo(tile, camera) },
        most: maxBytes * (seen.has(key) ? 1 : STAY.part),
      }))
      .sort((a, b) => b.most - a.most || a.far - b.far);
    let sum = 0;
    for (const { key, bytes, most } of near) if ((sum += bytes) <= most) keep.add(key);
    return keep;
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
    if (worker.job === id) Object.assign(worker, { job: undefined, late: true });
    entry.job = undefined;
  }

  /** Starts what can be started, the nearest tiles first: those not shown yet, those of earlier
   * rules, and when every tile in view is shown those of another level or of a first answer. */
  private work() {
    const inOrder = [...this.entries.values()]
      .filter(({ rank }) => rank < ASIDE)
      .sort((a, b) => a.rank - b.rank);
    let fetching = inOrder.filter((entry) => entry.fetching).length;
    const oneCame = inOrder.some(({ features }) => features) || this.resting.size > 0;
    const atOnce = oneCame ? FETCHES : 1;
    // The full answers wait until every tile has its first one.
    const lacking = inOrder.filter(({ features }) => !features);
    const wanting = lacking.length ? lacking : inOrder.filter(({ features }) => features!.partial);
    for (const entry of wanting)
      if (!entry.fetching && fetching < atOnce && !this.rests(entry.tile)) {
        fetching++;
        void this.fetch(entry);
      }
    const ready = inOrder.filter(({ features, job }) => features && !job);
    const { detailOf, hold } = this.options;
    for (const entry of ready)
      if (!entry.shown && !(this.closing && entry.rank >= PASSING_TILES))
        this.build(entry, detailOf ? FIRST_LEVEL : entry.detail);
    // At the level they are shown at, so that what the rules changed can be counted.
    for (const entry of ready)
      if (entry.shown && entry.shown.rules !== this.rulesCount)
        this.build(entry, entry.shown.asked);
    if (hold?.() || this.passing) return;
    if (inOrder.some(({ shown }) => !shown)) return;
    for (const entry of ready) {
      // One build does for the level and for the full answer, if that is still to come.
      const soon = entry.features!.partial && !this.rests(entry.tile);
      if (!entry.job && !soon && !this.isCurrent(entry)) this.build(entry, entry.detail);
    }
  }

  /** Whether it failed a moment ago. */
  private rests(tile: TileId) {
    return (this.resting.get(tileKey(tile))?.until ?? 0) > performance.now();
  }

  private isCurrent({ shown, detail, answer }: Entry) {
    return shown!.asked === detail && shown!.answer === answer;
  }

  private async fetch(entry: Entry) {
    const { z, x, y } = entry.tile;
    const stop = (entry.fetching = new AbortController());
    const { fetchTile, fetchTileFirst } = this.options;
    const quick = !entry.quick && fetchTileFirst;
    entry.quick = true;
    try {
      const features = await (quick || fetchTile)(z, x, y, stop.signal);
      if (stop.signal.aborted) return;
      // The first answer's buildings are all in the full one: as many are the same ones.
      const before = entry.features;
      const same =
        before !== undefined &&
        countOf(before) === countOf(features) &&
        before.country === features.country &&
        before.subdivision === features.subdivision;
      if (!same) entry.answer++;
      entry.features = features;
      // Nothing is left to try where no build follows.
      if (entry.shown && !features.partial) this.resting.delete(tileKey(entry.tile));
    } catch (error) {
      if (stop.signal.aborted) return;
      // Without a quick answer the full one is asked for.
      if (!quick) this.fail(entry, 'fetch', error instanceof Error ? error.message : String(error));
    }
    entry.fetching = undefined;
    this.work();
    this.tell();
  }

  private build(entry: Entry, asked: Detail) {
    const free = this.freeWorker();
    if (!free) return;
    const id = ++this.jobs;
    free.job = id;
    entry.job = { worker: free, id, rules: this.rulesCount, answer: entry.answer, asked };
    free.worker.postMessage({
      type: 'build',
      job: id,
      features: entry.features!,
      rules: this.rules,
      options: { detail: asked },
    } satisfies BuildRequest);
  }

  private freeWorker(): PoolWorker | undefined {
    const free = this.pool.filter(({ job }) => job === undefined);
    // One that is late takes the job after the other: it waits there, and may be given up again.
    const idle = free.find(({ late }) => !late);
    return idle ?? (this.pool.length < this.workers ? this.addWorker() : free[0]);
  }

  private addWorker() {
    const made: PoolWorker = { worker: this.options.newWorker() };
    made.worker.onmessage = ({ data }: MessageEvent<BuildReply>) => this.answered(made, data);
    // A worker that cannot run at all says so here, without a job's number, and often before it has
    // one. It would never answer: the next tile gets a new one.
    made.worker.onerror = (event) => {
      if (!this.pool.includes(made)) return;
      this.pool.splice(this.pool.indexOf(made), 1);
      made.worker.terminate();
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
    // It does its jobs in turn: whatever it answers, no other is before the one it has now.
    from.late = false;
    const entry = [...this.entries.values()].find(({ job }) => job?.id === reply.job);
    if (entry) {
      // Rules that changed meanwhile: what came is shown, being newer than what is there, and
      // the tile is built once more.
      const job = entry.job!;
      entry.job = undefined;
      if (reply.type === 'built') this.show(entry, reply.built, job);
      else this.fail(entry, 'build', reply.error);
    }
    this.work();
    this.tell();
  }

  private show(entry: Entry, built: TileBuilt, { rules, answer, asked }: Made) {
    const { ids, drawn, bytes, detail } = built;
    const key = tileKey(entry.tile);
    if (entry.shown) {
      // Another level draws every building otherwise, and a full answer has more of them: those are
      // no changes of the rules'.
      if (entry.shown.detail === detail && entry.shown.answer === answer)
        this.change.buildingsChanged += changedBetween(entry.shown, built);
      const same = (one: TileBuilt) => tileKey(one.tile) === key;
      const added = this.change.added.findIndex(same);
      if (added >= 0) this.change.added[added] = built;
      else this.change.rebuilt = [...this.change.rebuilt.filter((one) => !same(one)), built];
    } else this.change.added.push(built);
    entry.shown = { ids, drawn, bytes, detail, rules, answer, asked };
    this.sizes.set(key + asked, bytes);
    if (!entry.features?.partial) this.resting.delete(key);
    this.shed();
  }

  private fail(entry: Entry, reason: 'fetch' | 'build', error: string) {
    const key = tileKey(entry.tile);
    this.change.failed.push({ tile: entry.tile, error });
    // A tile that is shown stays as it is; its build is not tried again.
    const { rulesCount: rules } = this;
    const { answer, detail: asked } = entry;
    if (entry.shown && reason === 'build')
      return void Object.assign(entry.shown, { rules, answer, asked });
    const times = (this.resting.get(key)?.times ?? 0) + 1;
    const until = times < TRIES ? performance.now() + REST_MS * 2 ** (times - 1) : Infinity;
    this.resting.set(key, { until, times });
    // A tile that has a first answer keeps it, and its full one is asked for after the rest.
    if (reason === 'fetch' && entry.features) return;
    this.entries.delete(key);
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
