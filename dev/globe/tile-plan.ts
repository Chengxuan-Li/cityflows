// Prototype (not for main): the tiles as decisions. Which are held, asked for, being built, ready,
// drawn and let go of, and which job has run too long. Knows no three.js and no DOM: what a tile
// is made into (`M`) and what a worker is (`W`) are the caller's (`PlanHost`; on the page tiles.ts).
//
// A slot is a tile at a level. What it is made into can be older than what is asked for it now
// (a rule changed): it is drawn until the new one is there.
import { BUDGET_BYTES, Budget, Staging, type Group, type Piece } from './budget';
import { tileKey, type TileId } from './overture';
import {
  RequestQueue,
  retryAfter,
  type Fetched,
  type QueueOptions,
  type Source,
  type TileRequest,
} from './queue';
import { drawSet, zoomOf, type Drawn, type Level, type Wanted } from './select';
import {
  levelRule,
  nameOf,
  noChoice,
  ringRule,
  ringsApart,
  sameTile,
  turns,
  type Ask,
  type Choice,
  type PlanView,
} from './tile-rule';

/** A job whose worker says nothing for this long, while it waits for nothing from the page, is
 * stuck. Each part of a near detail counts as a word. The longest silence is before its first: about
 * 7 s in a dense town, 25 s in the densest there is; a busy machine can make that twice as long. */
export const STUCK_MS = 60_000;
/** A near detail whose worker was ended for its silence is begun this often in all: a busy machine can be
 * silent for once, and what hangs by itself hangs again. */
const STUCK_TRIES = 2;
/** So many jobs that hung a worker stay known: they are not begun again when their place is entered again. */
export const HUNG_MOST = 200;
/** Selections are at least this far apart while the camera moves, and while it rests. */
const MOVING_MS = 100;
const RESTING_MS = 250;
/** Of the least factor a view needed, what is left at the next selection of a moving camera. */
const FLOOR_KEPT = 0.98;
/** Tiles asked for at a time. The queue puts coarse tiles before all others, so a whole view given
 * at once would bring its horizon before the street at the camera's feet. */
const WINDOW = 16;
/** What joins the scene in one go (budget.ts `Staging`) is for a frame of this length. A slower
 * frame takes as many goes as it is long, up to a limit, so that slow drawing does not also make the
 * tiles late. */
const FRAME_MS = 33;
const MOST_GOES = 8;
/** A tile whose job fails this often is left alone, but for the next. */
const TRIES = 4;
/** One that failed so often for the network alone is asked for again this much later, milliseconds, and
 * so on until it comes: half a minute without a network would else leave it out for good. It is as long
 * as the longest pause of a source (queue.ts `retryAfter`), so that each such try asks the network. */
const LATE_MS = 120_000;
/** Milliseconds from the `n`th failure for the network to the next try. */
const pauseAfter = (n: number) => (n < TRIES ? retryAfter(n) : LATE_MS);
/** Frames further apart than this: the page was hidden or the computer slept, and what a worker did
 * meanwhile, or did not, says nothing. */
const SLEPT_MS = 5000;

export interface PlanSettings {
  /** `rings`: the first rule, a fixed square of tiles in memory without a limit. */
  select: 'levels' | 'rings';
  near: number;
  far: number;
  detail: number;
  budget?: Readonly<Record<Group, number>>;
}

export interface Slot<M> {
  readonly name: string;
  readonly tile: TileId;
  readonly level: Level;
  /** The version of the rules it is asked for with. */
  rules: string;
  /** `first`: it can be drawn, and more is to come. */
  state: 'queued' | 'building' | 'first' | 'complete' | 'failed';
  /** What can be drawn, and the rules it was made with. */
  made?: M;
  madeWith?: string;
  /** Not all of what can be drawn has joined: from the first piece until the last. */
  partly?: boolean;
  /** Everything a job sends of it is here (or waits to join the scene). */
  arrived: boolean;
  /** What is fetched for it; undefined until that is known. */
  sources?: readonly Source[] | 'asked';
  /** Complete, but for these layers, with the reason of each. */
  lacks?: string;
  /** Complete, but for something that did not come and may yet: how often it was tried, and when it is
   * made again to have it (page clock; `Infinity`: never). `faults`: how often another cause than the
   * network kept it from that. It is drawn as it is till then. */
  short?: { n: number; at: number; faults: number };
  /** Page clock: asked for, first drawn, complete. */
  asked: number;
  firstAt?: number;
  completeAt?: number;
}

interface Request<M> extends TileRequest {
  slot: Slot<M>;
}

export interface PlanHost<M, W> {
  /** The workers; a stuck one is replaced in this list. */
  workers: W[];
  fetch: QueueOptions<Request<M>, W>['fetch'];
  cached(source: Source): boolean;
  /** What a tile is made of: nothing if it is stored already. */
  sources(slot: Slot<M>): readonly Source[] | Promise<readonly Source[]>;
  /** The version of the rules a tile depends on. */
  rules(tile: TileId, level: Level): string;
  /** Gives true for a job that makes a part of the tile anew and not all of it. */
  start(worker: W, id: number, slot: Slot<M>): boolean | void;
  cancel(worker: W, id: number): void;
  /** Such a job for a part of a tile got stuck: the next is to be for the whole of it. */
  whole?(slot: Slot<M>, reason: string): void;
  /** Whether a tile that is all there would now come out better than it did. */
  better(slot: Slot<M>): boolean;
  /** Ends a worker that is stuck and gives another in its place. */
  renew(worker: W): W;
  /** Lets go of what a tile was made into. */
  discard(slot: Slot<M>, made: M): void;
  /** What a near detail holds as it is drawn. */
  bytesOf(slot: Slot<M>, made: M): number;
  /** What is drawn from now on, and nothing else that is held. */
  draw(drawn: ReadonlyMap<string, DrawnSlot<M>>): void;
  /** A job failed or was stopped, for the tile of this name. */
  failed(name: string, reason: string): void;
  /** An archive does not answer, or does again (`TilePlan.away`). */
  onAway?(): void;
  /** A tile is let go of, whether it was made or not. */
  dropped(name: string): void;
}

/** What has become of the near detail of a tile that is to have it. */
export interface NearDetail {
  tile: string;
  /** `no room`: the near details of nearer tiles take all the memory set aside. */
  state: 'queued' | 'building' | 'done' | 'failed' | 'no room';
  /** Why it failed; of one that is done, the layers that could not be made, and why. */
  reason?: string;
}

export interface DrawnSlot<M> {
  slot: Slot<M> & { made: M };
  /** The cells it leaves out (`Drawn.mask`); 0 for none. */
  mask: number;
}

interface Joining<M> extends Piece {
  slot: Slot<M>;
  join: () => void;
  discard?: () => void;
}

interface Failure {
  n: number;
  /** How often it failed for another cause than the network. */
  faults: number;
  /** When it is asked for again; `Infinity`: not before the rules change. */
  at: number;
  reason: string;
  stuck?: boolean;
}
/** It had its tries, and nothing is to count on it: it may still come if it was only late. */
const isOver = (failure?: Pick<Failure, 'n' | 'at'>) =>
  failure !== undefined && (failure.at === Infinity || failure.n >= TRIES);

export class TilePlan<M, W> {
  readonly slots = new Map<string, Slot<M>>();
  readonly budget: Budget;
  private readonly queue: RequestQueue<Request<M>, W>;
  private readonly staging = new Staging<Joining<M>>();
  /** The job each worker is on, wanted or not, and when it was last heard from. */
  private readonly jobs = new Map<
    W,
    { id: number; key: string; heard: number; needs: number; part?: boolean }
  >();
  /** By name and rules, so that a changed rule is a new chance. */
  private readonly failures = new Map<string, Failure>();
  /** How often a job was ended for its silence, by the same key. */
  private readonly hung = new Map<string, number>();
  /** The rules' version by slot name: it is asked for at every selection. */
  private readonly versions = new Map<string, string>();
  private view?: PlanView;
  private choice = noChoice;
  /** What was given to the queue and is still wanted: it stays there although better comes. */
  private offered = new Set<string>();
  drawn: ReadonlyMap<string, DrawnSlot<M>> = new Map();
  /** Tiles to be drawn whose ground nothing covers. */
  private bare: string[] = [];
  private selectedAt = -Infinity;
  private tickedAt = 0;
  /** The view changed since the last selection; something else did; a turn may have come. */
  private moved = false;
  private again = false;
  private offering = false;
  /** The near detail that holds back later turns (`offer`). */
  private holding: Slot<M>[] = [];
  private drawing = false;

  constructor(
    readonly settings: PlanSettings,
    private readonly host: PlanHost<M, W>,
  ) {
    const none = { N: Infinity, L1: Infinity, coarse: Infinity };
    this.budget = new Budget(
      settings.select === 'rings' ? none : (settings.budget ?? BUDGET_BYTES),
    );
    this.queue = new RequestQueue<Request<M>, W>({
      workers: host.workers,
      fetch: (source, signal): Promise<Fetched> => host.fetch(source, signal),
      cached: (source) => host.cached(source),
      start: (worker, id, { slot, key }) => {
        const job = { id, key, heard: performance.now(), needs: 0 };
        this.jobs.set(worker, job);
        slot.state = 'building';
        this.offering = true;
        if (host.start(worker, id, slot)) Object.assign(job, { part: true });
      },
      cancel: (worker, id) => host.cancel(worker, id),
      lost: ({ slot }, error) => this.fail(slot, error.message, { forGood: true }),
      onAway: () => host.onAway?.(),
      // The near detail is drawn over its tile, and hides what of it it replaces.
      mayStart: ({ level, tile }) => {
        if (level !== 'N') return true;
        const under = this.slots.get(nameOf({ tile, level: 'L1' }));
        if (under?.state !== 'complete' || under.madeWith !== under.rules) return false;
        // What the near details before it came to may have left it no room: a tile takes a minute to
        // build, and would be dropped at the next selection, which says that there is `no room`.
        const { near } = this.choice;
        const place = near.findIndex((wanted) => sameId(wanted.tile, tile));
        if (place < this.nearLimit(near)) return true;
        this.again = true;
        return false;
      },
    });
  }

  // --- The view ---------------------------------------------------------------------------------

  /** Forgets all that is held: a new place. */
  clear() {
    for (const name of [...this.slots.keys()]) this.drop(name);
    this.choice = noChoice;
    this.versions.clear();
    this.offered.clear();
    this.budget.clear();
    // What hung a worker will hang it again.
    for (const [key, { stuck }] of this.failures) if (!stuck) this.failures.delete(key);
    this.queue.want([], { ux: 0, uy: 0, heightM: 0 });
    this.view = undefined;
    // Until a view is seen there is no telling what is wanted: not nothing (`pending`).
    this.moved = false;
    this.again = true;
    this.show();
  }

  /** What the camera sees. The tiles follow at the next `tick`. */
  see(view: PlanView) {
    if (this.view && sameView(this.view, view)) return;
    if (!this.view || leaps(this.view, view)) {
      this.selectedAt = -Infinity;
      this.budget.loosen(0);
    }
    this.view = view;
    this.moved = true;
  }

  /** A setting changed: select again. */
  reconsider() {
    this.again = true;
    this.selectedAt = -Infinity;
    this.budget.loosen(0);
  }

  /** Called once a frame with the page's clock. True when what is drawn may look different. */
  tick(now: number) {
    if (now - this.tickedAt > SLEPT_MS) for (const job of this.jobs.values()) job.heard = now;
    this.watch(now);
    const goes = Math.round(Math.min(MOST_GOES, Math.max(1, (now - this.tickedAt) / FRAME_MS)));
    this.tickedAt = now;
    const joined = Array.from({ length: goes }, () => this.staging.frame()).flat();
    this.join(joined);
    if (this.retryDue(now) || this.isMendDue(now)) this.again = true;
    const wait = this.moved ? MOVING_MS : RESTING_MS;
    if (this.holding.some((slot) => this.waitsLong(slot))) this.offering = true;
    if (this.view && (this.moved || this.again) && now - this.selectedAt >= wait) this.select(now);
    else if (this.offering) this.offer();
    if (this.drawing) this.show();
    return joined.length > 0;
  }

  /** Pieces join the scene. One that cannot fails its tile, and takes what comes after it of the tile
   * with it; the others of the frame join. One whose tile went since, for the room that another piece of the
   * frame took, does not. */
  private join(pieces: readonly Joining<M>[]) {
    const broken = new Set<string>();
    for (const { key, slot, join, discard } of pieces)
      if (broken.has(key) || this.slots.get(key) !== slot) discard?.();
      else
        try {
          join();
        } catch (error) {
          broken.add(key);
          discard?.();
          this.breaks(slot, error);
        }
  }

  /** Something of a tile went wrong here, and not in its job. */
  private breaks(slot: Slot<M>, error: unknown) {
    this.unstage(slot);
    this.fail(slot, String(error));
  }

  private rule(factor: number, previous: Choice['previous']): Choice {
    const { near, far, detail } = this.settings;
    // A tile out of the near ring keeps its full view, and no near detail is begun there.
    const full = (tile: TileId) => this.slots.has(nameOf({ tile, level: 'L1' }));
    if (this.settings.select === 'rings') return ringRule(this.view!, { near, far, detail }, full);
    return levelRule(this.view!, {
      previous,
      factor,
      near,
      detail,
      full,
      bytesOf: (name, level) => this.budget.bytesOf(name, level),
      limit: (this.settings.budget ?? BUDGET_BYTES).L1,
      nearLimit: (nearest) => this.nearLimit(nearest),
    });
  }

  /** How many of the tiles that would get the near detail fit, the nearest first. One that had its tries
   * holds nothing, whatever it came to before. */
  private nearLimit(nearest: readonly Wanted[]) {
    const failed = nearest.filter(({ tile, level }) => {
      const name = nameOf({ tile, level });
      return isOver(this.failures.get(keyOf({ name, rules: this.rulesOf(tile, level) })));
    });
    return this.budget.nearLimit(nearest.map(nameOf), new Set(failed.map(nameOf)));
  }

  /** The rules a tile is asked for with. */
  private rulesOf(tile: TileId, level: Level) {
    const name = nameOf({ tile, level });
    let rules = this.versions.get(name);
    if (rules === undefined) this.versions.set(name, (rules = this.host.rules(tile, level)));
    return rules;
  }

  private select(now: number) {
    if (!this.view) return;
    this.selectedAt = now;
    const moves = this.moved;
    if (moves) this.budget.loosen(FLOOR_KEPT);
    this.moved = this.again = false;
    // Near detail that is drawn and no longer wanted may go: its tile is drawn without it.
    const drawn = [...this.drawn.keys()].filter((name) => !name.startsWith('N '));
    const keysOf = (choice: Choice) =>
      choice.asks.map((ask) => ({ key: nameOf(ask), level: ask.level }));
    // Every try starts from the choice that was held: one that starts from a try that was too much
    // keeps some of its tiles (`RETURN`, select.ts), and the factor would climb past what is needed.
    const { previous } = this.choice;
    if (!moves) this.budget.rest((factor) => keysOf(this.rule(factor, previous)));
    let factor: number, keys: { key: string; level: Level }[];
    // Too much was wanted: again at once with a larger factor.
    for (let n = 0; ; n++) {
      factor = this.budget.factor;
      this.choice = this.rule(factor, previous);
      keys = keysOf(this.choice);
      for (const name of this.budget.want(keys, drawn, !moves)) this.drop(name);
      if (this.budget.factor > factor) this.again = true;
      if (this.budget.factor <= factor || n === 4) break;
    }
    // Whether less would do is found out once the camera stands.
    if (moves && this.budget.factor > 1) this.again = true;
    const { asks } = this.choice;
    for (const ask of asks) this.hold(ask, now);
    this.mend(now);
    const asked = new Set(keys.map(({ key }) => key));
    for (const slot of [...this.slots.values()]) {
      if (asked.has(slot.name)) continue;
      if (slot.level === 'N' && this.staysOld(slot)) {
        this.drop(slot.name);
        continue;
      }
      // Its job, if it has one, is cancelled (`offer`). What it made so far is kept only while it is
      // drawn: it will never be complete.
      if (slot.arrived) continue;
      if (slot.level === 'N') this.takeBack(slot);
      if (slot.made && this.drawn.has(slot.name)) slot.state = 'first';
      else this.drop(slot.name);
    }
    if (this.settings.select === 'rings') this.fallBehind();
    this.improve();
    this.drawing = true;
    this.offer();
  }

  /** Whether a near detail that is not asked for is of older rules than those in force: nothing would build
   * it again, and the tile beside it may be drawn by the new ones. One whose job is done joins yet. */
  private staysOld({ tile, level, rules, madeWith, arrived }: Slot<M>) {
    const now = this.rulesOf(tile, level);
    return rules !== now || (!arrived && madeWith !== now);
  }

  /** Once all else is done, a tile that would come out better is made again, one at a time. */
  private improve() {
    const slots = this.choice.asks.map((ask) => this.slots.get(nameOf(ask)));
    if (slots.some((slot) => slot && this.comes(slot))) return;
    const slot = slots.find((slot) => slot?.state === 'complete' && this.host.better(slot));
    if (slot) Object.assign(slot, { arrived: false, state: 'first', sources: undefined });
  }

  /** Whether a tile is due to be made again for what it lacks. Not while its near detail hides that, which
   * would go with the view it is drawn over; nor while that is being built. */
  private mends({ state, short, tile }: Slot<M>, now: number) {
    if (state !== 'complete' || !short || short.at > now) return false;
    const near = this.slots.get(nameOf({ tile, level: 'N' }));
    return near?.made === undefined && this.nearBuilding() !== tileKey(tile);
  }

  private isMendDue(now: number) {
    return this.choice.asks.some((ask) => {
      const slot = this.slots.get(nameOf(ask));
      return slot && this.mends(slot, now);
    });
  }

  private mend(now: number) {
    for (const ask of this.choice.asks) {
      const slot = this.slots.get(nameOf(ask));
      if (slot && this.mends(slot, now))
        Object.assign(slot, { arrived: false, state: 'first', sources: undefined });
    }
  }

  /** The job that was to mend a tile did not: it stays drawn as it is, and is tried again later: without
   * end where it was only `late`, else until it failed so as often as a tile may. False for any other job. */
  private staysShort(slot: Slot<M>, { late = false, forGood = false } = {}) {
    const { short, made, madeWith, rules, partly } = slot;
    if (!short || made === undefined || madeWith !== rules || partly) return false;
    this.unstage(slot);
    const n = short.n + 1;
    const faults = short.faults + Number(!late);
    // The first of its tries was the one that made it.
    const final = forGood || faults >= TRIES - 1;
    slot.short = { n, faults, at: final ? Infinity : performance.now() + pauseAfter(n) };
    Object.assign(slot, { arrived: true, state: 'complete' });
    this.offering = true;
    return true;
  }

  /** The first rule lets go by distance: one ring past the last, and the near detail of all but the
   * nearest two more than are wanted, so that a camera that moves to and fro builds none twice. */
  private fallBehind() {
    const { ux, uy } = this.view!.target;
    const centre = { z: 14, x: Math.floor(ux / 4096), y: Math.floor(uy / 4096) };
    for (const { name, tile, level } of [...this.slots.values()]) {
      if (ringsApart(tile, centre) > this.settings.far + 1) this.drop(name);
      // The plain tile goes once the full one is drawn.
      else if (level === 'L1-plain' && this.slots.get(nameOf({ tile, level: 'L1' }))?.made)
        this.drop(name);
    }
    const near = [...this.slots.values()].filter(({ level }) => level === 'N');
    const keep = this.settings.detail ? this.settings.detail + 2 : 0;
    const wanted = new Set(this.choice.asks.map(nameOf));
    near
      .sort(
        (a, b) =>
          Number(wanted.has(b.name)) - Number(wanted.has(a.name)) ||
          ringsApart(a.tile, centre) - ringsApart(b.tile, centre),
      )
      .slice(keep)
      .forEach(({ name }) => this.drop(name));
  }

  private hold({ tile, level }: Ask, now: number) {
    const name = nameOf({ tile, level });
    const rules = this.rulesOf(tile, level);
    let slot = this.slots.get(name);
    if (!slot) {
      slot = { name, tile, level, rules, state: 'queued', arrived: false, asked: now };
      this.slots.set(name, slot);
    } else if (slot.rules !== rules) {
      Object.assign(slot, { rules, arrived: false, state: 'queued', sources: undefined });
      Object.assign(slot, { asked: now, firstAt: undefined, completeAt: undefined });
      if (slot.short) slot.short = { ...slot.short, n: 0, faults: 0 };
    }
    if (!slot.arrived) {
      const failure = this.failures.get(keyOf(slot));
      if (failure && failure.at > now) slot.state = 'failed';
      else if (slot.state === 'failed') slot.state = 'queued';
    }
  }

  /** New rules. The tiles they reach are built again when they are next selected, which is at once
   * for those wanted. Gives the tiles that are wanted, by whether the change reaches them. */
  setRules() {
    this.versions.clear();
    this.budget.loosen(0);
    const changed: string[] = [],
      kept: string[] = [];
    for (const ask of this.choice.asks) {
      if (ask.level === 'N') continue;
      const slot = this.slots.get(nameOf(ask));
      if (slot)
        (slot.rules === this.host.rules(slot.tile, slot.level) ? kept : changed).push(slot.name);
    }
    this.selectedAt = performance.now();
    this.select(this.selectedAt);
    return { changed, kept };
  }

  // --- The work ---------------------------------------------------------------------------------

  /** Gives the queue what is next. */
  private offer() {
    this.offering = false;
    if (!this.view) return;
    const list: Request<M>[] = [];
    const offered = new Set<string>();
    /** The first near detail of a view is to start before a worker is given anything of a later turn:
     * but not while it waits for what may never come (`waitsLong`), nor while one is built whose job was
     * cancelled (queue.ts `startJobs`). Once one has started nothing is held back any more. */
    this.holding = [];
    const nearBegan =
      this.nearBuilding() !== undefined ||
      this.choice.asks.some((ask) => {
        const slot = ask.turn === turns.near && this.slots.get(nameOf(ask));
        return slot && slot.state !== 'queued';
      });
    let room = this.settings.select === 'rings' ? Infinity : WINDOW;
    // It is drawn over the tile's own view, which a tile out of view has in a later turn.
    const under = new Set(
      this.choice.asks
        .filter(({ turn }) => turn === turns.near)
        .map(({ tile }) => nameOf({ tile, level: 'L1' })),
    );
    for (const ask of this.choice.asks) {
      const slot = this.slots.get(nameOf(ask));
      if (!slot || slot.arrived || !this.comes(slot)) continue;
      const known = this.offered.has(slot.name);
      if (
        !known &&
        (room <= 0 || (this.holding.length && ask.turn > turns.near && !under.has(slot.name)))
      )
        continue;
      room--;
      if (ask.turn === turns.near && !nearBegan && !this.waitsLong(slot)) this.holding.push(slot);
      if (slot.sources === undefined) this.findSources(slot);
      if (slot.sources === undefined || slot.sources === 'asked') continue;
      offered.add(slot.name);
      const { tile, level, sources } = slot;
      list.push({ key: keyOf(slot), tile, level, sources, inView: ask.inView, slot });
    }
    this.offered = offered;
    const { camera, target } = this.view;
    this.queue.want(list, { ux: target.ux, uy: target.uy, heightM: camera.heightM });
  }

  /** Whether a near detail waits for what may never come, itself or the view of its tile that it is
   * drawn over. */
  private waitsLong(slot: Slot<M>) {
    const under = this.slots.get(nameOf({ tile: slot.tile, level: 'L1' }));
    return (
      this.queue.waitsLong(keyOf(slot)) || (under ? this.queue.waitsLong(keyOf(under)) : false)
    );
  }

  private findSources(slot: Slot<M>) {
    const found = this.host.sources(slot);
    if (!(found instanceof Promise)) return void (slot.sources = found);
    const { rules } = slot;
    slot.sources = 'asked';
    const isAsked = () => slot.rules === rules && slot.sources === 'asked';
    void found.then(
      (sources) => {
        if (!isAsked()) return;
        slot.sources = sources;
        this.offering = true;
      },
      (error: unknown) => {
        if (isAsked() && this.slots.get(slot.name) === slot) this.breaks(slot, error);
      },
    );
  }

  /** A worker sent something: it is not stuck. */
  heard(worker: W) {
    const job = this.jobs.get(worker);
    if (job) job.heard = performance.now();
  }

  /** The tile a job is for, while it is wanted. */
  current(id: number): Slot<M> | undefined {
    return this.queue.current(id)?.slot;
  }

  /** What a job asks for (`RequestQueue.need`). The wait does not count as silence. */
  async need(worker: W, id: number, source: Source) {
    const job = this.jobs.get(worker);
    if (job?.id === id) job.needs++;
    try {
      return await this.queue.need(worker, id, source);
    } finally {
      if (job) {
        job.needs--;
        job.heard = performance.now();
      }
    }
  }

  /** A worker is done with a job. Gives its tile, if it is still wanted: the caller stages what came
   * (`stage`) or says that it failed (`fail`). */
  finish(worker: W, id: number): Slot<M> | undefined {
    if (this.jobs.get(worker)?.id === id) this.jobs.delete(worker);
    const slot = this.queue.finish(worker, id)?.slot;
    if (slot) slot.arrived = true;
    this.offering = true;
    return slot;
  }

  /** The queue goes on to its next job. Called after `finish`, once the result is taken. */
  pump() {
    this.queue.pump();
  }

  /** Workers that are busy, also with jobs that are no longer wanted. */
  running() {
    return this.queue.stats().jobs;
  }

  /** Something of a tile that joins the scene in one of the next frames. */
  stage(
    slot: Slot<M>,
    piece: { geometry: number; textures: number; join: () => void; discard?: () => void },
  ) {
    this.staging.add({ key: slot.name, slot, ...piece });
  }

  /** A tile can be drawn: called as its first piece joins, with the rules it was asked with. Gives
   * what it was before. */
  ready(slot: Slot<M>, made: M, rules = slot.rules): M | undefined {
    const before = slot.made;
    slot.made = made;
    slot.madeWith = rules;
    slot.partly = true;
    this.drawing = true;
    if (slot.level === 'L1' && before !== undefined) this.uncover(slot.tile);
    // The rules changed, or its job failed, since it was made: it is to be made again.
    if (rules !== slot.rules || slot.state === 'failed') return before;
    if (slot.state !== 'complete') slot.state = 'first';
    slot.firstAt = performance.now();
    return before;
  }

  /** The near detail of a tile went with the view of it that it was drawn over: made again. */
  private uncover(tile: TileId) {
    const near = this.slots.get(nameOf({ tile, level: 'N' }));
    if (!near) return;
    Object.assign(near, { made: undefined, partly: false });
    this.budget.release(near.name);
    for (const piece of this.staging.drop(near.name)) piece.discard?.();
    if (near.arrived) Object.assign(near, { arrived: false, state: 'queued' });
    this.again = true;
  }

  /** A tile is all there: called as its last piece joins, with the rules it was asked with. `lacks`: but
   * for these layers, which could not be made. `short`: whether something of it did not come that may
   * yet, or is of an archive that is `gone`; not said where only a part of the tile was made. */
  complete(slot: Slot<M>, rules = slot.rules, lacks?: string, short?: boolean | 'gone') {
    // True of what is there now, also if other rules have come: they may leave it as it is (`keep`).
    Object.assign(slot, { partly: false, lacks });
    if (rules !== slot.rules) return;
    slot.state = 'complete';
    slot.completeAt = performance.now();
    if (short !== undefined) {
      const n = (slot.short?.n ?? 0) + 1;
      const faults = slot.short?.faults ?? 0;
      const at = short === 'gone' ? Infinity : performance.now() + pauseAfter(n);
      slot.short = short ? { n, faults, at } : undefined;
    }
    this.failures.delete(keyOf(slot));
    this.hung.delete(keyOf(slot));
    this.offering = this.drawing = true;
    // Smaller tiles may be wanted by the bytes that came, and a plain tile may go.
    this.again = true;
  }

  /** The job of a near detail stopped, or failed. What it made is half of a picture: some layers
   * near, the ground lowered under them, the rest the tile's own or of older rules. So that all goes
   * and the tile is drawn without it. What is there of an older job alone is whole, and stays while
   * another is to come; if none is (`forGood`), it would hide for ever what the rules say now. */
  private takeBack(slot: Slot<M>, forGood = false) {
    this.unstage(slot);
    if (!slot.partly && !(forGood && slot.madeWith !== slot.rules)) {
      // What waited to join was counted too.
      if (slot.made === undefined) this.budget.release(slot.name);
      else this.weigh(slot, this.host.bytesOf(slot, slot.made));
      return;
    }
    if (slot.made !== undefined) this.host.discard(slot, slot.made);
    Object.assign(slot, { made: undefined, madeWith: undefined, partly: false });
    this.budget.release(slot.name);
    this.drawing = true;
  }

  /** After a failure of a tile at a level: its near detail is not to stay as it is, half made. If it
   * was the tile under it that failed, the near detail cannot go on. */
  private failedAt({ tile, level }: Slot<M>) {
    const near = this.slots.get(nameOf({ tile, level: 'N' }));
    if (near && !near.arrived && (level === 'N' || level === 'L1'))
      this.takeBack(near, isOver(this.failures.get(keyOf(near))));
  }

  /** What has come of a tile and has not joined does not join. */
  unstage(slot: Slot<M>) {
    for (const piece of this.staging.drop(slot.name)) piece.discard?.();
  }

  /** New rules that leave what a tile is made into as it is: it stands for them too. Called before
   * `setRules`. */
  keep(slot: Slot<M>, rules: string) {
    this.unstage(slot);
    Object.assign(slot, { rules, madeWith: rules, arrived: true, state: 'complete' });
  }

  /** What came of a tile cannot be used: it is made once more, of other things if `anew`. */
  redo(slot: Slot<M>, anew = false) {
    Object.assign(slot, { arrived: false, state: 'queued' });
    if (anew) slot.sources = undefined;
    this.offering = true;
    // One that is no longer asked for goes: a selection sees to it.
    if (!this.choice.asks.some((ask) => nameOf(ask) === slot.name)) this.again = true;
  }

  /** A tile holds `bytes` in all. `soFar`: more of it is to come, and this much of what it will be
   * is here (the rest of `bytes` is what it was). */
  weigh(slot: Slot<M>, bytes: number, soFar?: number) {
    for (const name of this.budget.hold(slot.name, slot.level, bytes, soFar)) this.drop(name);
  }

  /** A job failed: the tile is asked for again after a pause, the near detail not at all (the same
   * facts fail the same way), unless it was only `late`: the network did not bring what it needs.
   * Those are asked for until they come, or until they failed four times for another cause.
   * `forGood`: what it is made of is not there any more. */
  fail(slot: Slot<M>, reason: string, { late = false, forGood = false } = {}) {
    if (this.staysShort(slot, { late, forGood })) return;
    const key = keyOf(slot);
    const had = this.failures.get(key);
    const n = (had?.n ?? 0) + 1;
    const faults = (had?.faults ?? 0) + Number(!late);
    const final = forGood || (!late && slot.level === 'N') || faults >= TRIES;
    const at = final ? Infinity : performance.now() + pauseAfter(n);
    this.failures.set(key, { n, faults, at, reason });
    Object.assign(slot, { arrived: false, state: 'failed', sources: undefined });
    this.failedAt(slot);
    // The next has its place in the queue, also where the tile never had a job; one that is still under
    // way for it is cancelled.
    this.offering = true;
    this.host.failed(slot.name, reason);
  }

  /** Why a tile is not there. */
  failureOf(slot: Slot<M>) {
    return slot.state === 'failed' ? this.failures.get(keyOf(slot))?.reason : undefined;
  }

  /** Why a tile was given up, if it was: it had its tries. What was only late is asked for after them too,
   * now and then, and stays given up until it comes: nobody is to wait for that. */
  givenUp(slot: Slot<M>) {
    const failure = this.failures.get(keyOf(slot));
    return slot.state !== 'complete' && isOver(failure) ? failure!.reason : undefined;
  }

  /** The near detail that failed gets another chance, but for what hung its worker. */
  forgive() {
    for (const [key, { stuck }] of this.failures)
      if (key.startsWith('N ') && !stuck) this.failures.delete(key);
  }

  /** An archive that was gone is there after all. Every tile that failed, for whatever cause but a hung
   * worker, is asked for again, and so is what is drawn without something and had been given up. */
  returned(theme: string) {
    this.queue.returned(theme);
    for (const [key, { stuck }] of this.failures) if (!stuck) this.failures.delete(key);
    for (const slot of this.slots.values())
      if (slot.short?.at === Infinity) slot.short = { n: 0, faults: 0, at: performance.now() };
    this.reconsider();
  }

  /** Whether more of a tile is to come. Not of one that failed, nor of the near detail of one: it
   * cannot begin, and must hold nothing else back. */
  private comes({ state, level, tile }: Slot<M>) {
    if (state === 'complete' || state === 'failed') return false;
    return level !== 'N' || this.slots.get(nameOf({ tile, level: 'L1' }))?.state !== 'failed';
  }

  /** How many of the tiles asked for failed, or are drawn without something, and are tried again within
   * seconds: whoever judges the page waits for those. None after the last of its tries, though it may
   * still come (`LATE_MS`), nor one whose near detail hides what it lacks. */
  trying() {
    return this.choice.asks.filter((ask) => {
      const slot = this.slots.get(nameOf(ask));
      if (slot?.state === 'failed') return !isOver(this.failures.get(keyOf(slot)));
      return slot?.short && !isOver(slot.short) && this.mends(slot, Infinity);
    }).length;
  }

  private retryDue(now: number) {
    for (const slot of this.slots.values())
      if (slot.state === 'failed' && (this.failures.get(keyOf(slot))?.at ?? 0) <= now) return true;
    return false;
  }

  /** Ends the workers whose job is stuck. */
  private watch(now: number) {
    for (const [worker, job] of [...this.jobs])
      if (!job.needs && now - job.heard >= STUCK_MS)
        this.stop(worker, `stopped: no answer for ${STUCK_MS / 1000} s`, true);
  }

  /** Whether a worker is on a job. */
  isBusy(worker: W) {
    return this.jobs.has(worker);
  }

  /** A worker broke, whatever it was at: another takes its place. */
  broke(worker: W, reason: string) {
    if (this.host.workers.includes(worker)) this.stop(worker, reason, false);
  }

  /** Ends a worker, and with it its job, if it has one. The near detail is tried once more, at once. No other
   * job that `hangs` is; one whose worker broke fails as any does. */
  private stop(worker: W, reason: string, hangs: boolean) {
    const { workers } = this.host;
    workers[workers.indexOf(worker)] = this.host.renew(worker);
    const job = this.jobs.get(worker);
    const slot = job && this.finish(worker, job.id);
    if (job?.part) {
      // The tile itself may well be made: only what hangs that is given up. All of it then has
      // the tries that any has.
      if (slot) {
        this.host.whole?.(slot, reason);
        this.redo(slot, true);
      }
    } else if (job && !(slot && this.staysShort(slot))) {
      if (hangs || job.key.startsWith('N ')) this.hangs(job.key, slot, reason);
      else if (slot) this.fail(slot, reason);
    }
    this.pump();
  }

  private hangs(key: string, slot: Slot<M> | undefined, reason: string) {
    const times = (this.hung.get(key) ?? 0) + 1;
    const again = key.startsWith('N ') && times < STUCK_TRIES;
    this.hung.delete(key);
    if (again) this.hung.set(key, times);
    else this.failures.set(key, { n: 1, faults: 1, at: Infinity, reason, stuck: true });
    const stuck = [...this.failures].filter(([, failure]) => failure.stuck).map(([name]) => name);
    for (const [map, keys] of [
      [this.hung, [...this.hung.keys()]] as const,
      [this.failures, stuck] as const,
    ])
      for (const old of keys.slice(0, -HUNG_MOST)) map.delete(old);
    if (slot) {
      Object.assign(slot, { arrived: false, state: again ? 'queued' : 'failed' });
      this.failedAt(slot);
    }
    this.host.failed(key.split('|')[0]!, again ? `${reason} (it is tried once more)` : reason);
  }

  // --- What is held and drawn -------------------------------------------------------------------

  /** Lets go of a tile, and of the near detail that is drawn over it. */
  drop(name: string) {
    const slot = this.slots.get(name);
    if (!slot) return;
    if (slot.level === 'L1') this.drop(nameOf({ tile: slot.tile, level: 'N' }));
    for (const piece of this.staging.drop(name)) piece.discard?.();
    if (slot.made !== undefined) this.host.discard(slot, slot.made);
    slot.made = undefined;
    this.slots.delete(name);
    this.budget.release(name);
    this.host.dropped(name);
    this.drawing = this.offering = true;
  }

  /** What draws a tile at a level, if anything can: full and plain stand for one another. */
  private madeFor({ tile, level }: Wanted) {
    const other = sameTile[level];
    for (const at of other ? [level, other] : [level]) {
      const slot = this.slots.get(nameOf({ tile, level: at }));
      if (slot?.made !== undefined) return slot as DrawnSlot<M>['slot'];
    }
    return undefined;
  }

  private show() {
    this.drawing = false;
    const drawn = new Map<string, DrawnSlot<M>>();
    const items = this.settings.select === 'rings' ? this.allHeld() : this.byLevel();
    for (const item of items) {
      const slot = this.madeFor(item);
      if (slot) drawn.set(slot.name, { slot, mask: item.mask ?? 0 });
    }
    // Near detail stays while its tile is drawn in full, wanted or not, until its bytes are needed or the
    // rules are others (`staysOld`).
    for (const slot of this.slots.values())
      if (slot.level === 'N' && slot.made && drawn.has(nameOf({ tile: slot.tile, level: 'L1' })))
        drawn.set(slot.name, { slot: slot as DrawnSlot<M>['slot'], mask: 0 });
    // What is no longer drawn may go: the next selection sees to it.
    if (drawn.size !== this.drawn.size || [...drawn.keys()].some((name) => !this.drawn.has(name)))
      this.again = true;
    this.drawn = drawn;
    this.bare = this.uncovered(items);
    this.host.draw(drawn);
  }

  private byLevel(): Drawn[] {
    const leaves = this.choice.leaves.filter(({ level }) => level !== 'N');
    // Out of view, and past the budget: the tile over it is drawn, so that this one can go.
    const wanted = this.wanted();
    const past = new Set(leaves.map(nameOf).filter((name) => !wanted.has(name)));
    return drawSet(
      leaves,
      (tile, level) =>
        !past.has(nameOf({ tile, level })) && this.madeFor({ tile, level }) !== undefined,
    );
  }

  /** Tiles to be drawn with nothing drawn on their ground: neither they, nor one over them, nor
   * some in them. */
  private uncovered(drawn: readonly Drawn[]) {
    const is = new Set(drawn.map(({ tile }) => tileKey(tile)));
    const holds = new Set(drawn.flatMap(({ tile }) => above(tile).map(tileKey)));
    return this.choice.asks
      .filter(
        ({ leaf, turn, tile }) =>
          leaf &&
          turn === turns.view &&
          ![tile, ...above(tile)].some((over) => is.has(tileKey(over))) &&
          !holds.has(tileKey(tile)),
      )
      .map(nameOf);
  }

  /** All that is held, each tile once. */
  private allHeld(): Drawn[] {
    const held = [...this.slots.values()].filter(
      (slot) =>
        slot.made !== undefined &&
        slot.level !== 'N' &&
        !(slot.level === 'L1-plain' && this.madeFor({ ...slot, level: 'L1' })?.level === 'L1'),
    );
    return held.map(({ tile, level }) => ({ tile, level }));
  }

  /** Wanted tiles with nothing drawn for them; tiles still on their way; near detail likewise. */
  pending() {
    // Before the first selection for a view, nothing is known to be drawn for it.
    const first = this.unseen
      ? 1
      : this.bare.filter((name) => this.slots.get(name)?.state !== 'failed').length;
    let complete = 0,
      near = 0;
    for (const ask of this.choice.asks) {
      const slot = this.slots.get(nameOf(ask));
      const coming = !slot || this.comes(slot);
      if (ask.level === 'N') near += Number(coming);
      else complete += Number(coming);
    }
    // A selection is due: what it will want is not known yet.
    if (this.moved || this.again) complete = Math.max(1, complete);
    return { first, complete, near };
  }

  /** The tile whose near detail a worker is on, also where the job was cancelled and has not stopped. */
  nearBuilding() {
    for (const { key } of this.jobs.values())
      if (key.startsWith('N ')) return key.slice(2).split('|')[0];
    return undefined;
  }

  /** The near detail of every tile that is to have it by the settings, the nearest first: also of those
   * that are not asked for, since there is no room or their own tile failed. */
  nearDetail(): NearDetail[] {
    const asked = this.wanted();
    return this.choice.near.map((wanted): NearDetail => {
      const name = nameOf(wanted),
        tile = tileKey(wanted.tile);
      const slot = this.slots.get(name);
      if (slot?.state === 'complete')
        return { tile, state: 'done', ...(slot.lacks && { reason: slot.lacks }) };
      const rules = slot?.rules ?? this.rulesOf(wanted.tile, 'N');
      const failure = this.failures.get(keyOf({ name, rules }));
      if (failure && (slot?.state === 'failed' || isOver(failure)))
        return { tile, state: 'failed', reason: failure.reason };
      const under = this.slots.get(nameOf({ tile: wanted.tile, level: 'L1' }));
      if (under?.state === 'failed')
        return { tile, state: 'failed', reason: `its tile failed: ${this.failureOf(under)}` };
      if (!asked.has(name)) return { tile, state: 'no room' };
      return { tile, state: slot && slot.state !== 'queued' ? 'building' : 'queued' };
    });
  }

  /** Whether no selection was made for the view, or one near it. */
  private get unseen() {
    return !this.view || this.selectedAt === -Infinity;
  }

  /** The tiles that are asked for, by name. */
  wanted() {
    return new Set(this.choice.asks.map(nameOf));
  }

  /** The tiles that are to be drawn, by name. */
  leaves() {
    return new Set(this.choice.leaves.map(nameOf));
  }

  stats() {
    return this.queue.stats();
  }

  /** The archives that do not answer while a tile waits for them (`RequestQueue.away`). */
  away() {
    return this.queue.away();
  }
}

/** The tiles over a tile, the nearest first. */
const above = ({ z, x, y }: TileId): TileId[] =>
  Array.from({ length: Math.max(0, (z - zoomOf('L5')) / 2) }, (_, i) => ({
    z: z - 2 * (i + 1),
    x: x >> (2 * (i + 1)),
    y: y >> (2 * (i + 1)),
  }));

const sameId = (a: TileId, b: TileId) => a.z === b.z && a.x === b.x && a.y === b.y;

/** Names the work: a tile at a level, by certain rules. */
const keyOf = (slot: { name: string; rules: string }) => `${slot.name}|${slot.rules}`;

/** Whether the camera went further than in a frame of a drag or a flight: what it sees now is not
 * what was selected with a margin round it. */
const leaps = (a: PlanView, b: PlanView) => {
  const units = Math.hypot(a.target.ux - b.target.ux, a.target.uy - b.target.uy);
  const across = Math.hypot(a.camera.ux - a.target.ux, a.camera.uy - a.target.uy);
  const ratio = b.camera.heightM / Math.max(1, a.camera.heightM);
  return ratio > 1.15 || ratio < 0.85 || units > across / 2;
};

const sameView = (a: PlanView, b: PlanView) =>
  a.camera.ux === b.camera.ux &&
  a.camera.uy === b.camera.uy &&
  a.camera.heightM === b.camera.heightM &&
  a.target.ux === b.target.ux &&
  a.target.uy === b.target.uy &&
  a.aspect === b.aspect &&
  a.heightPx === b.heightPx &&
  a.farM === b.farM &&
  a.clearM === b.clearM &&
  a.fovDeg === b.fovDeg;
