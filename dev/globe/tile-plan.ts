// Prototype (not for main): the tiles as decisions. Which are held, asked for, being built, ready,
// drawn and let go of, and which job has run too long. Knows no three.js and no DOM: what a tile
// is made into (`M`) and what a worker is (`W`) are the caller's (`PlanHost`; on the page tiles.ts).
//
// A slot is a tile at a level. What it is made into can be older than what is asked for it now
// (a rule changed): it is drawn until the new one is there.
import { BUDGET_BYTES, Budget, Staging, type Group, type Piece } from './budget';
import type { TileId } from './overture';
import {
  RequestQueue,
  retryAfter,
  type Fetched,
  type QueueOptions,
  type Source,
  type TileRequest,
} from './queue';
import type { Drawn, Level, Wanted } from './select';
import {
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
 * stuck. The near detail of a dense town tile, the longest there is, takes about 10 s, and it says
 * nothing meanwhile; a busy machine can make that three times as long. */
export const STUCK_MS = 60_000;
/** Selections are at least this far apart while the camera moves, and while it rests. */
const MOVING_MS = 100;
const RESTING_MS = 250;
/** Tiles asked for at a time. The queue puts coarse tiles before all others, so a whole view given
 * at once would bring its horizon before the street at the camera's feet. */
const WINDOW = 16;
/** What joins the scene in one go (budget.ts `Staging`) is for a frame of this length. A slower
 * frame takes as many goes as it is long, up to a limit, so that slow drawing does not also make the
 * tiles late. */
const FRAME_MS = 33;
const MOST_GOES = 8;
/** A tile whose job fails this often is left alone. */
const TRIES = 4;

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
  /** Everything a job sends of it is here (or waits to join the scene). */
  arrived: boolean;
  /** What is fetched for it; undefined until that is known. */
  sources?: readonly Source[] | 'asked';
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
  start(worker: W, id: number, slot: Slot<M>): void;
  cancel(worker: W, id: number): void;
  /** Ends a worker that is stuck and gives another in its place. */
  renew(worker: W): W;
  /** Lets go of what a tile was made into. */
  discard(slot: Slot<M>, made: M): void;
  /** What is drawn from now on, and nothing else that is held. */
  draw(drawn: ReadonlyMap<string, DrawnSlot<M>>): void;
  /** A job failed or was stopped, for the tile of this name. */
  failed(name: string, reason: string): void;
}

export interface DrawnSlot<M> {
  slot: Slot<M> & { made: M };
  /** The cells it leaves out (`Drawn.mask`); 0 for none. */
  mask: number;
}

interface Joining extends Piece {
  join: () => void;
  discard?: () => void;
}

interface Failure {
  n: number;
  /** When it is asked for again; `Infinity`: not before the rules change. */
  at: number;
  reason: string;
  stuck?: boolean;
}

export class TilePlan<M, W> {
  readonly slots = new Map<string, Slot<M>>();
  readonly budget: Budget;
  private readonly queue: RequestQueue<Request<M>, W>;
  private readonly staging = new Staging<Joining>();
  /** The job each worker is on, wanted or not, and when it was last heard from. */
  private readonly jobs = new Map<W, { id: number; key: string; heard: number; needs: number }>();
  /** By name and rules, so that a changed rule is a new chance. */
  private readonly failures = new Map<string, Failure>();
  /** The rules' version by slot name: it is asked for at every selection. */
  private readonly versions = new Map<string, string>();
  private view?: PlanView;
  private choice = noChoice;
  /** What was given to the queue and is still wanted: it stays there although better comes. */
  private offered = new Set<string>();
  drawn: ReadonlyMap<string, DrawnSlot<M>> = new Map();
  private selectedAt = -Infinity;
  private tickedAt = 0;
  /** The view changed since the last selection; something else did; a turn may have come. */
  private moved = false;
  private again = false;
  private offering = false;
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
        this.jobs.set(worker, { id, key, heard: performance.now(), needs: 0 });
        slot.state = 'building';
        this.offering = true;
        host.start(worker, id, slot);
      },
      cancel: (worker, id) => host.cancel(worker, id),
      // The near detail is drawn over its tile, and hides what of it it replaces.
      mayStart: ({ level, tile }) => {
        if (level !== 'N') return true;
        const under = this.slots.get(nameOf({ tile, level: 'L1' }));
        return under?.state === 'complete' && under.madeWith === under.rules;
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
    this.view = view;
    this.moved = true;
  }

  /** A setting changed: select again. */
  reconsider() {
    this.again = true;
    this.selectedAt = -Infinity;
  }

  /** Called once a frame with the page's clock. True when what is drawn may look different. */
  tick(now: number) {
    this.watch(now);
    const goes = Math.round(Math.min(MOST_GOES, Math.max(1, (now - this.tickedAt) / FRAME_MS)));
    this.tickedAt = now;
    const joined = Array.from({ length: goes }, () => this.staging.frame()).flat();
    for (const { join } of joined) join();
    if (this.retryDue(now)) this.again = true;
    const wait = this.moved ? MOVING_MS : RESTING_MS;
    if (this.view && (this.moved || this.again) && now - this.selectedAt >= wait) this.select(now);
    else if (this.offering) this.offer();
    if (this.drawing) this.show();
    return joined.length > 0;
  }

  private rule(): Choice {
    const { near, far, detail } = this.settings;
    // A tile out of the near ring keeps its full view, and no near detail is begun there.
    return ringRule(this.view!, { near, far, detail }, (tile) =>
      this.slots.has(nameOf({ tile, level: 'L1' })),
    );
  }

  private select(now: number) {
    if (!this.view) return;
    this.selectedAt = now;
    this.moved = this.again = false;
    this.choice = this.rule();
    const { asks } = this.choice;
    const keys = asks.map((ask) => ({ key: nameOf(ask), level: ask.level }));
    for (const name of this.budget.want(keys, this.drawn.keys())) this.drop(name);
    for (const ask of asks) this.hold(ask, now);
    const asked = new Set(keys.map(({ key }) => key));
    for (const slot of [...this.slots.values()]) {
      if (asked.has(slot.name)) continue;
      // Its job, if it has one, is cancelled (`offer`): what it made so far can still be drawn.
      if (!slot.arrived && !slot.made && !this.staging.waits(slot.name)) this.drop(slot.name);
      else if (!slot.arrived && slot.made) slot.state = 'first';
    }
    if (this.settings.select === 'rings') this.fallBehind();
    this.drawing = true;
    this.offer();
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
    let rules = this.versions.get(name);
    if (rules === undefined) this.versions.set(name, (rules = this.host.rules(tile, level)));
    let slot = this.slots.get(name);
    if (!slot) {
      slot = { name, tile, level, rules, state: 'queued', arrived: false, asked: now };
      this.slots.set(name, slot);
    } else if (slot.rules !== rules) {
      Object.assign(slot, { rules, arrived: false, state: 'queued', sources: undefined });
      Object.assign(slot, { asked: now, firstAt: undefined, completeAt: undefined });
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
    /** The near detail is to start before a worker is given anything of a later turn. */
    let nearWaits = false,
      room = this.settings.select === 'rings' ? Infinity : WINDOW;
    for (const ask of this.choice.asks) {
      const slot = this.slots.get(nameOf(ask));
      if (!slot || slot.arrived || slot.state === 'failed') continue;
      const known = this.offered.has(slot.name);
      if (!known && (room <= 0 || (nearWaits && ask.turn > turns.near))) continue;
      room--;
      if (ask.turn === turns.near && slot.state !== 'building') nearWaits = true;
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

  private findSources(slot: Slot<M>) {
    const found = this.host.sources(slot);
    if (!(found instanceof Promise)) return void (slot.sources = found);
    const { rules } = slot;
    slot.sources = 'asked';
    void found.then((sources) => {
      if (slot.rules !== rules || slot.sources !== 'asked') return;
      slot.sources = sources;
      this.offering = true;
    });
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
    this.staging.add({ key: slot.name, ...piece });
  }

  /** A tile can be drawn: called as its first piece joins. Gives what it was before. */
  ready(slot: Slot<M>, made: M): M | undefined {
    const before = slot.made;
    slot.made = made;
    slot.madeWith = slot.rules;
    if (slot.state !== 'complete') slot.state = 'first';
    slot.firstAt = performance.now();
    this.drawing = true;
    return before;
  }

  /** A tile is all there: called as its last piece joins. */
  complete(slot: Slot<M>) {
    slot.state = 'complete';
    slot.completeAt = performance.now();
    this.failures.delete(keyOf(slot));
    this.offering = this.drawing = true;
    // Smaller tiles may be wanted by the bytes that came, and a plain tile may go.
    this.again = true;
  }

  /** What came of a tile cannot be used: it is made once more. */
  redo(slot: Slot<M>) {
    Object.assign(slot, { arrived: false, state: 'queued' });
    this.offering = true;
  }

  /** A tile holds `bytes` in all. */
  weigh(slot: Slot<M>, bytes: number) {
    for (const name of this.budget.hold(slot.name, slot.level, bytes)) this.drop(name);
  }

  /** A job failed: the tile is asked for again after a pause, the near detail not at all (the same
   * facts fail the same way). */
  fail(slot: Slot<M>, reason: string) {
    const key = keyOf(slot);
    const n = (this.failures.get(key)?.n ?? 0) + 1;
    const final = slot.level === 'N' || n >= TRIES;
    const at = final ? Infinity : performance.now() + retryAfter(n);
    this.failures.set(key, { n, at, reason });
    Object.assign(slot, { arrived: false, state: 'failed', sources: undefined });
    this.host.failed(slot.name, reason);
  }

  /** Why a tile is not there. */
  failureOf(slot: Slot<M>) {
    return slot.state === 'failed' ? this.failures.get(keyOf(slot))?.reason : undefined;
  }

  /** The near detail that failed gets another chance, but for what hung its worker. */
  forgive() {
    for (const [key, { stuck }] of this.failures)
      if (key.startsWith('N ') && !stuck) this.failures.delete(key);
  }

  private retryDue(now: number) {
    for (const slot of this.slots.values())
      if (slot.state === 'failed' && (this.failures.get(keyOf(slot))?.at ?? 0) <= now) return true;
    return false;
  }

  /** Ends the workers whose job is stuck. */
  private watch(now: number) {
    for (const [worker, job] of [...this.jobs]) {
      if (job.needs > 0 || now - job.heard < STUCK_MS) continue;
      const { workers } = this.host;
      workers[workers.indexOf(worker)] = this.host.renew(worker);
      const slot = this.finish(worker, job.id);
      const reason = `stopped: no answer for ${STUCK_MS / 1000} s`;
      this.failures.set(job.key, { n: 1, at: Infinity, reason, stuck: true });
      if (slot) Object.assign(slot, { arrived: false, state: 'failed' });
      this.host.failed(job.key.split('|')[0]!, reason);
      this.pump();
    }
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
    for (const item of this.drawSet()) {
      const slot = this.madeFor(item);
      if (slot) drawn.set(slot.name, { slot, mask: item.mask ?? 0 });
    }
    this.drawn = drawn;
    this.host.draw(drawn);
  }

  private drawSet(): Drawn[] {
    // All that is held, each tile once; near detail over the tile it belongs to.
    const held = [...this.slots.values()].filter(
      (slot) =>
        slot.made !== undefined &&
        !(slot.level === 'L1-plain' && this.madeFor({ ...slot, level: 'L1' })?.level === 'L1'),
    );
    return held.map(({ tile, level }) => ({ tile, level }));
  }

  /** Wanted tiles with nothing drawn for them; tiles still on their way; near detail likewise. */
  pending() {
    let first = 0,
      complete = 0,
      near = 0;
    for (const ask of this.choice.asks) {
      const slot = this.slots.get(nameOf(ask));
      const coming = slot?.state !== 'complete' && slot?.state !== 'failed';
      if (ask.level === 'N') near += Number(coming);
      else complete += Number(coming);
    }
    for (const leaf of this.choice.leaves) {
      if (leaf.level === 'N' || this.madeFor(leaf)) continue;
      if (this.slots.get(nameOf(leaf))?.state !== 'failed') first++;
    }
    // A selection is due: what it will want is not known yet.
    if (this.moved || this.again) complete = Math.max(1, complete);
    return { first, complete, near };
  }

  /** The tiles that are asked for, by name. */
  wanted() {
    return new Set(this.choice.asks.map(nameOf));
  }

  stats() {
    return this.queue.stats();
  }
}

/** Names the work: a tile at a level, by certain rules. */
const keyOf = (slot: { name: string; rules: string }) => `${slot.name}|${slot.rules}`;

const sameView = (a: PlanView, b: PlanView) =>
  a.camera.ux === b.camera.ux &&
  a.camera.uy === b.camera.uy &&
  a.camera.heightM === b.camera.heightM &&
  a.target.ux === b.target.ux &&
  a.target.uy === b.target.uy &&
  a.aspect === b.aspect &&
  a.heightPx === b.heightPx &&
  a.farM === b.farM &&
  a.fovDeg === b.fovDeg;
