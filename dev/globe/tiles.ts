// Prototype (not for main): the tiles on the page. It gives the workers the jobs the plan starts
// (tile-plan.ts: which tiles, in what order, what is drawn and what goes), makes what they send into
// objects of the scene (tile-layer.ts, detail-layer.ts) and keeps those in the scene's frame.
import { Group, type Object3D } from 'three';
import type { Element } from '../../src/render3d/style-looks';
import { textureBytes } from './budget';
import { cacheHas } from './cache';
import { cancelMessage } from './cancel';
import { coarseLevels, type CoarseLevel } from './coarse';
import type { DetailLayer } from './detail';
import { DetailLayers, type NearPart } from './detail-layer';
import { FactStore } from './facts';
import { Fetcher } from './fetcher';
import type { BuildJob } from './job-build';
import type { CoarseJob, CoarseStats } from './job-coarse';
import type { DetailJob, DetailMessage, DetailTimes, PartMessage } from './job-detail';
import type { RebuildJob, RebuiltMessage, UnlikeMessage } from './job-rebuild';
import { idsOf, rangeOf, type IdTable } from './ids';
import { forgetMessage } from './kept';
import { inTime } from './in-time';
import type { Eye } from './clumps';
import {
  EXTENT,
  WORLD,
  parentsOf,
  tileFrame,
  tileKey,
  tilesRound,
  unitToLonLat,
  type TileFrame,
  type TileId,
} from './overture';
import { explain, type Picked } from './explain';
import { overviewOf, reportOf, type TileReport } from './patch-report';
import type { PatchSet, TilePatches } from './patches';
import type { LaneStreet } from './lanes';
import type { HeldTile } from './tools';
import { NEAR_WAIT_MS, type Programs } from './programs';
import { isAsWholeAsCanBe } from './near-lacks';
import { nearEdit, type NearEdit } from './near-rebuild';
import { nearestFirst } from './quarters';
import type { Source } from './queue';
import { changeOf, readAlike } from './rebuild';
import type { Unfit } from './replace';
import { SceneFrame, type Shift } from './scene-frame';
import { zoomOf, type Level } from './select';
import {
  lanesAt,
  nearKey,
  paintKey,
  regionTouches,
  scopeAt,
  shapeKey,
  sheetsAt,
  type Ruling,
  type Sheets,
} from './sheets';
import {
  addNews,
  nearKeys,
  noNews,
  takeNews,
  viewKey,
  type StoreMessage,
  type StoreNews,
} from './stored';
import { GROUND_N, TileLayers, type Dressed, type Layer, type TileResult } from './tile-layer';
import { TilePlan, type DrawnSlot, type PlanSettings, type Slot } from './tile-plan';
import { nameOf, ringsApart, type PlanView } from './tile-rule';
import type { HaveMessage, NeedMessage } from './worker-data';

export interface Settings extends PlanSettings {
  release: string;
  useCache: boolean;
  workers: number;
  /** The layers of the near detail that are built (detail.ts): streets, the graded ground, trees and
   * the rest. */
  layers: DetailLayer[];
  /** Cells of its terrain grid along a tile's side. */
  cells: number;
  /** Satellite land cover under it, where OSM maps nothing. */
  landCover: boolean;
  /** The model city's lobed crowns, or the plain kits'. */
  crowns: 'model' | 'kit';
  /** What the near detail of a tile is built in: all of it at once (`tile`, also without this), or
   * its four quarters one after the other, the nearest first. */
  block?: 'tile' | 'quarter';
}

type TileSlot = Slot<Layer>;

/** What a worker sends: one of its jobs' results, or a request of its own. */
type Message =
  | NeedMessage
  | StoreMessage
  | { type: 'cancelled' | 'cache'; id: number }
  | { type: 'error'; id: number; message: string; late: boolean }
  | (TileResult & {
      type: 'first' | 'complete' | 'coarse';
      id: number;
      trees?: Float32Array;
      patches?: TileReport;
      /** Of `complete`: something did not come that may yet (`Slot.short`), or is of these archives,
       * which are gone. */
      short?: boolean | string[];
    })
  | PartMessage
  | DetailMessage
  | RebuiltMessage
  | UnlikeMessage;

/** Why an edit has all of a tile built, or all of its near detail. Found before any job is sent: `coarse`
 * does not tell its buildings, on another `outline` of a region the ground is another, `unmade` was not
 * there yet or not all of it, the near detail goes with the view `under` it that is built whole, and
 * where some of its `streets` get other lanes nearly every layer of it may be another.
 * Found after a job for a part was sent: the facts are not those it was built of (`read`), or not as many
 * buildings (`count`); the job `failed` or got `stuck`; or the view it was for is gone (`behind`). */
const whys = [
  ...(['coarse', 'outline', 'unmade', 'under', 'streets'] as const),
  ...(['read', 'count', 'failed', 'stuck', 'behind'] as const),
];
type Why = (typeof whys)[number];
const noWhys = () => Object.fromEntries(whys.map((why) => [why, 0])) as Record<Why, number>;

/** What a change of the rules and patches did. The tiles are those of the view, and the counts go on
 * until the near detail is there too, which is after `ms`. An edit that comes before the last is done
 * begins anew, and has what is still to come of that. */
export interface Change {
  /** Buildings whose drawing changed. */
  buildings: number;
  /** Tiles that were asked whether the change reaches them: those `tiles` that are built again, in part
   * or whole, and those `kept`. */
  looked: number;
  tiles: number;
  kept: number;
  /** Tiles that keep their shape, or have it already, and are painted anew. */
  painted: number;
  /** Tiles of which some buildings were made and put in place; and those of which the layer of buildings
   * was made, and why (`Unfit`). */
  inPlace: number;
  layers: number;
  layersFor: Record<Unfit, number>;
  /** Near details of which some parts were made, and those parts. */
  near: number;
  nearParts: number;
  /** Tiles, and near details, of which all was asked to be built. */
  whole: Record<Why, number>;
  nearWhole: Record<Why, number>;
  startedAt: number;
  /** Till all tiles of the change were drawn; without their near detail. */
  ms?: number;
}

/** What of a tile an edit rebuilds (`settle`), by the rules of the key `rules`, and nothing else of it:
 * buildings of its own view, or layers of its near detail. */
interface Edit {
  rules: string;
  /** The view that it is for: with another in its place all is built. */
  layer: Layer;
  /** The last job that was sent for it: an answer of any other is not taken for one. */
  job?: number;
  /** Buildings, by their places in the view's list. */
  changed?: number[];
  near?: NearEdit;
}

/** What came of a near detail so far: from which job, for which view of the tile it is over, and
 * whether a part found that view gone. */
interface Arrival {
  job: number;
  layer?: Layer;
  lost: boolean;
  drawn: boolean;
  /** Parts that have joined. */
  parts: number;
}

const texturePx = (level: Level) => (level === 'L1' ? 2048 : level === 'L1-plain' ? 1024 : 256);
/** The levels whose tiles have ground, the finest first. */
const grounds: readonly Level[] = ['L1', 'L1-plain', 'L2', 'L3', 'L4', 'L5'];

/** A click finds buildings to this distance, metres: farther out the globe takes over (handover.ts). */
const PICK_M = 200_000;
/** No ground is higher, metres. */
const HIGHEST_M = 9000;
/** A click this far over a roof still counts for it, metres: a step of the ray is 2 m. */
const TOP_M = 3;
/** How a click's ray goes on over ground that nothing holds, metres. */
const NO_GROUND_STEP_M = 20;

interface KnownTile {
  tile: TileId;
  built: number;
}
/** So many zoom-14 tiles stay known: a square of 45 by 45, some 70 km a side in Germany, which is far
 * more than are held at once. */
export const KNOWN_MOST = 2000;

/** Forgets the tiles farthest from a place, till no more than `most` are left. */
export function keepNearest(
  known: Map<string, { tile: TileId }>,
  { ux, uy }: { ux: number; uy: number },
  most: number,
) {
  if (known.size <= most) return;
  const far = ({ z, x, y }: TileId) => {
    const span = WORLD / 2 ** z;
    const east = Math.abs((x + 0.5) * span - wrapUnit(ux));
    return Math.hypot(Math.min(east, WORLD - east), (y + 0.5) * span - uy);
  };
  [...known]
    .map(([key, { tile }]) => ({ key, off: far(tile) }))
    .sort((a, b) => b.off - a.off || (a.key < b.key ? -1 : 1))
    .slice(0, known.size - most)
    .forEach(({ key }) => known.delete(key));
}

/** How long tiles are painted anew in a frame, milliseconds: it ends with the step that passes it. */
const PAINT_MS = 4;

/** The browser's store is asked whether it has a tile for no longer than this, milliseconds. */
const STORE_MS = 1000;

/** The zoom-14 tiles in a coarser one. */
const childrenOf = ({ z, x, y }: TileId): TileId[] => {
  const n = 2 ** (14 - z);
  return Array.from({ length: n * n }, (_, i) => ({
    z: 14,
    x: x * n + (i % n),
    y: y * n + Math.floor(i / n),
  }));
};

const countOf = ({ children = [], beside = [] }: Pick<CoarseJob, 'children' | 'beside'>) =>
  children.length + beside.length;

/** The zoom-14 tiles just outside a coarser one, corners included. */
const roundOf = ({ z, x, y }: TileId): TileId[] => {
  const n = 2 ** (14 - z);
  return Array.from({ length: (n + 2) ** 2 }, (_, i) => ({
    dx: (i % (n + 2)) - 1,
    dy: Math.floor(i / (n + 2)) - 1,
  }))
    .filter(({ dx, dy }) => dx < 0 || dy < 0 || dx === n || dy === n)
    .map(({ dx, dy }) => ({ z: 14, x: x * n + dx, y: y * n + dy }));
};

/** What a coarse tile reads (worker-data.ts `loadCoarseBase`, `loadFootprints`, `loadLines`). */
const coarseSourcesOf = (tile: TileId, level: CoarseLevel): Source[] => {
  const { footprints, thinning } = coarseLevels[level];
  return [
    { theme: 'base', tile },
    ...(footprints ? [{ theme: 'buildings', tile }] : []),
    ...thinning.map(({ zoom }) => ({
      theme: 'transportation',
      tile: { z: zoom, x: tile.x >> (tile.z - zoom), y: tile.y >> (tile.z - zoom) },
    })),
  ];
};

/** What a zoom-14 tile's own view reads, and its near detail: that of the tiles beside it too, for its
 * margin. Those are fetched ahead only: the job fails, and is tried again, where one does not come
 * (job-detail.ts). */
export const sourcesOf = (tile: TileId, level: Level): Source[] => {
  const of = (tiles: readonly TileId[]): Source[] => [
    ...tiles.map((at) => ({ theme: 'buildings', tile: at })),
    ...parentsOf(tiles).map((at) => ({ theme: 'base', tile: at })),
    ...tiles.map((at) => ({ theme: 'transportation', tile: at })),
  ];
  const own = of([tile]);
  if (level !== 'N') return own;
  const has = new Set(own.map(({ theme, tile: at }) => `${theme}/${tileKey(at)}`));
  const beside = of(tilesRound(tile)).filter((s) => !has.has(`${s.theme}/${tileKey(s.tile)}`));
  return [...own, ...beside.map((source) => ({ ...source, ahead: true as const }))];
};

/** The skirts between a coarse tile and the finer ones in it go at least this deep, metres. */
const LEAST_SKIRT_M = 40;

const newWorker = () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });

export class Tiles {
  readonly root = new Group();
  /** What was drawn before the last rule change, for the before-and-after view. */
  readonly beforeRoot = new Group();
  /** What each mesh is drawn as in the app's drawn styles (style-pass.ts `StyleParts`). */
  readonly parts = new Map<Object3D, Element>();
  private readonly plan: TilePlan<Layer, Worker>;
  private readonly workers: Worker[];
  /** The worker that has the city of the near detail it built last (kept.ts), or is making it. */
  private keeper?: { worker: Worker; name: string; tile: TileId; kept?: DetailMessage['kept'] };
  /** The shader programs that whatever joins the scene waits for (`stage`). Set before the first place
   * is entered; without them nothing waits. */
  programs?: Programs;
  private readonly layers = new TileLayers(this.parts, () => this.programs);
  private readonly details = new DetailLayers(this.parts, () => this.programs);
  /** What of a tile waits for its programs, in the order it came (`stage`). */
  private readonly lines = new WeakMap<TileSlot, object[]>();
  /** Workers that have answered, and those that broke before they did, with what was said. */
  private readonly spoke = new WeakSet<Worker>();
  private readonly dead = new WeakMap<Worker, string>();
  /** The jobs of which an answer could not be used here, and why, until their last answer. */
  private readonly unusable = new Map<number, string>();
  /** Something joined the scene in this frame. */
  private joined = false;
  /** By slot name. */
  private readonly before = new Map<string, Layer>();
  private readonly frames = new WeakMap<TileSlot, TileFrame>();
  /** The first view a job sent, for what it sends after it. */
  private readonly arriving = new WeakMap<TileSlot, Layer>();
  /** The parts a near detail's job has sent. */
  private readonly nearing = new WeakMap<TileSlot, Arrival>();
  /** How many zoom-14 tiles' buildings a coarse tile was made with (`childrenHere`). */
  private readonly children = new WeakMap<TileSlot, number>();
  /** The known zoom-14 tiles, by key: those that have joined, held or not, and what each says of the
   * ground under it (`TileStats.builtOnUrban`). A number stays when its tile goes, so that the ground
   * does not change colour then: the refined ground hangs on where the session has been. */
  private readonly known = new Map<string, KnownTile>();
  /** Page clock, by slot name: when its near detail was asked of a worker. */
  private readonly detailAsked = new Map<string, number>();
  /** What a near detail that failed measured before it stopped. */
  private readonly detailStats = new Map<string, DetailTimes>();
  /** What the page asked of the cache (`cache`), by the id it was sent with. */
  private readonly cacheAsks = new Map<
    number,
    { worker: Worker; op: 'clear' | 'stats'; done: (stats: CacheStats) => void }
  >();
  private nextCacheAsk = 1e9;
  /** The layers of the near detail that are shown. */
  readonly shown = this.details.shown;
  onDensity: () => void = () => {};
  readonly fetcher: Fetcher;
  /** The buildings that the browser keeps from one visit to the next; none without its store. */
  private readonly facts?: FactStore;
  /** What the jobs and the kept buildings had of the browser's store. */
  private readonly store = { tiles: noNews(), facts: noNews() };
  private readonly scene = new SceneFrame();
  private target = { ux: 0, uy: 0 };
  /** Where the camera is, for the trees of the near detail. */
  private eye: Eye = { ux: 0, uy: 0, heightM: 0 };
  /** False until a place is chosen: nothing is asked for before. */
  entered = false;
  /** The page's clock when the place was entered or the rules last changed. */
  epoch = performance.now();
  /** Fires whenever a tile arrives or changes. */
  onChange: () => void = () => {};
  /** The last change of the rules or patches. */
  lastChange?: Change;
  /** The tiles of that change whose new view is still to come, by slot name. */
  private changing = new Set<string>();
  /** The tiles that are to be built anew in part. */
  private readonly edits = new WeakMap<TileSlot, Edit>();
  /** The jobs under way that make a part of a tile and not all of it. */
  private readonly partJobs = new Set<number>();
  /** Tiles that are held in colours of older rules, the next to be painted first, and the rule change
   * since which each is. */
  private unpainted: { slot: TileSlot; since: number }[] = [];
  /** The one that is being painted, over several frames. */
  private inPaint?: { slot: TileSlot; layer: Layer; steps: Generator<void, number> };
  private changes = 0;

  /** The patches in force, and what became of them in each view of a zoom-14 tile. */
  private patches?: PatchSet;
  private readonly patched = new WeakMap<Layer, TileReport>();
  /** What a tile shows while it does not yet show the rules and patches in force. */
  private readonly shows = new WeakMap<Layer, Ruling>();
  /** The same of a part of the near detail, with the version of the rules it was made by. */
  private readonly partShows = new WeakMap<NearPart, Ruling & { rules: string }>();
  /** By what the last job of a tile makes it. */
  private readonly sent = new WeakMap<TileSlot, Ruling>();
  /** `patchesAt`, by tile key and what for, for the patches in force. */
  private touching = new Map<string, TilePatches | undefined>();

  constructor(
    public sheets: Sheets,
    readonly settings: Settings,
    private readonly makeWorker: () => Worker = newWorker,
  ) {
    if (settings.useCache)
      this.facts = new FactStore(settings.release, () => {
        const news = takeNews();
        if (news) this.heardOfStore('facts', news);
      });
    this.fetcher = new Fetcher(settings.release, undefined, this.facts);
    this.fetcher.whenBack((theme) => {
      this.plan.returned(theme);
      this.onChange();
    });
    this.workers = Array.from({ length: settings.workers }, () => this.openWorker());
    this.plan = new TilePlan<Layer, Worker>(settings, {
      workers: this.workers,
      fetch: (source, signal) => this.fetcher.fetch(source, signal),
      cached: ({ theme, tile }) => this.fetcher.has(theme, tile),
      sources: (slot) => this.sourcesFor(slot),
      rules: (tile, level) => this.rulesOf(tile, level),
      start: (worker, id, slot) => {
        if (slot.level === 'N') {
          this.detailAsked.set(slot.name, performance.now());
          this.detailStats.delete(slot.name);
          this.keeps(worker, slot);
        }
        this.sent.set(slot, this.rulingAt(slot.tile));
        worker.postMessage(this.jobOf(slot, id));
        const dead = this.dead.get(worker);
        if (dead !== undefined) queueMicrotask(() => this.plan.broke(worker, dead));
        const isPart = this.editOf(slot, id) !== undefined;
        if (isPart) this.partJobs.add(id);
        // It was to be a part, of a view that has gone since: the near detail's with its tile's own.
        else if (this.edits.get(slot)?.rules === slot.rules)
          this.givesUp(slot, slot.level === 'N' ? 'under' : 'behind');
        return isPart;
      },
      whole: (slot, reason) => this.givesUp(slot, 'stuck', reason),
      cancel: (worker, id) => {
        this.partJobs.delete(id);
        worker.postMessage(cancelMessage(id));
      },
      better: (slot) =>
        slot.level === 'L2' &&
        countOf(this.childrenHere(slot.tile)) > (this.children.get(slot) ?? 0),
      renew: (worker) => this.renewWorker(worker),
      discard: (slot, layer) => {
        if (slot.level === 'N') return this.details.drop(layer);
        this.dispose(layer);
        const old = this.before.get(slot.name);
        if (old) this.dispose(old);
        this.before.delete(slot.name);
      },
      bytesOf: (_, layer) => this.details.bytesOf(layer),
      draw: (drawn) => this.draw(drawn),
      failed: (name, reason) => {
        console.error(name.startsWith('N ') ? 'detail' : 'tile', name, reason);
        this.settleChange(name);
        this.onChange();
      },
      onAway: () => this.onChange(),
      dropped: (name) => {
        if (this.keeper?.name === name) this.forget();
        this.detailAsked.delete(name);
        this.detailStats.delete(name);
        this.settleChange(name);
      },
    });
  }

  // --- The scene's frame ------------------------------------------------------------------------

  /** Starts a session at a place: the origin of the scene's frame. The tiles are asked for once the
   * camera is there (`see`). */
  enter(lon: number, lat: number) {
    this.clearBefore();
    this.plan.clear();
    this.scene.anchor(lon, lat);
    this.epoch = performance.now();
    this.lastChange = undefined;
    this.changing.clear();
    this.unpainted = [];
    this.inPaint = undefined;
    this.entered = true;
  }

  /** Moves the scene's anchor to the camera's target once that is far from it (scene-frame.ts), and
   * places all that is held again. The caller shifts what it has in the scene by what this gives,
   * before the next picture. */
  follow(x: number, z: number): Shift | undefined {
    const shift = this.scene.follow(x, z);
    if (!shift) return undefined;
    for (const slot of this.plan.slots.values()) {
      const at = this.scene.place(this.frameOf(slot));
      if (slot.made && slot.level !== 'N') this.layers.place(slot.made, at);
      const before = this.before.get(slot.name);
      if (before) this.layers.place(before, at);
    }
    this.details.moved();
    return shift;
  }

  /** The scene's x and z of a unit. */
  toScene(ux: number, uy: number) {
    return this.scene.toScene(ux, uy);
  }
  toUnit(x: number, z: number): [number, number] {
    return this.scene.toUnit(x, z);
  }

  private frameOf(slot: TileSlot) {
    let frame = this.frames.get(slot);
    if (!frame) this.frames.set(slot, (frame = tileFrame(slot.tile)));
    return frame;
  }

  // --- The view ---------------------------------------------------------------------------------

  /** What the camera sees, in units (view.ts `sight`): the tiles follow it. */
  see(view: PlanView) {
    if (!this.entered) return;
    this.target = view.target;
    this.eye = view.camera;
    this.plan.see(view);
  }

  /** Called once a frame with the page's clock: what waits to join the scene, and work that waits
   * for several tiles to settle. */
  tick(now: number) {
    this.joined = false;
    this.plan.tick(now);
    if (this.joined) this.onChange();
    this.paintNext();
    if (this.details.refresh(() => this.inScene())) this.onDensity();
    this.details.followTrees(this.inScene(), this.eye, now, () => this.onChange());
    this.matchBefore();
  }

  private inScene() {
    return this.made().filter(({ group }) => group.parent === this.root);
  }

  /** The tiles drawn from now on, and which cells each leaves out. */
  private draw(drawn: ReadonlyMap<string, DrawnSlot<Layer>>) {
    for (const slot of this.plan.slots.values()) {
      if (!slot.made) continue;
      const on = drawn.has(slot.name);
      if (slot.level === 'N') this.details.turn(slot.made, on);
      else if (!on) this.root.remove(slot.made.group);
      else {
        this.layers.cut(slot.made, drawn.get(slot.name)!.mask);
        if (slot.made.group.parent !== this.root) this.root.add(slot.made.group);
      }
    }
    for (const [name, layer] of this.before) {
      const now = drawn.get(name);
      if (now) {
        this.layers.cut(layer, now.mask);
        this.beforeRoot.add(layer.group);
      } else this.beforeRoot.remove(layer.group);
    }
    this.matchBefore();
    // The near tile is another one now. Where none is near, the camera may come down again.
    const near = [...this.plan.wanted()].filter((name) => name.startsWith('N '));
    if (this.keeper && near.length && !near.includes(this.keeper.name)) this.forget();
    this.onChange();
  }

  /** What is left of a view of which only a part was made anew is shown where the new part is. */
  private matchBefore() {
    for (const [name, layer] of this.before) {
      const now = this.plan.slots.get(name)?.made;
      // One that was replaced whole stands for itself.
      if (!now || layer.ground) continue;
      this.details.turn(layer, Boolean(now.detail?.on));
      if (layer.buildings) layer.buildings.visible = now.buildings?.visible ?? false;
    }
  }

  /** What is drawn now and has something in `beforeRoot` that it replaced: whole tiles and parts of
   * them. */
  replacing(): Object3D[] {
    return this.root.children
      .flatMap((group) => [group, ...group.children])
      .filter(({ userData, visible }) => userData.replaces && visible);
  }

  /** The layers that are held as they are now. */
  private made() {
    return [...this.plan.slots.values()].flatMap(({ level, made }) =>
      made && level !== 'N' ? [made] : [],
    );
  }

  // --- Workers ----------------------------------------------------------------------------------

  private openWorker() {
    const worker = this.makeWorker();
    worker.onmessage = (event) => {
      this.spoke.add(worker);
      this.received(worker, event.data as Message);
    };
    // Else its job would be waited for until it counts as stuck.
    worker.onerror = ({ message }) => this.broke(worker, message);
    worker.onmessageerror = () => this.broke(worker, 'an answer that cannot be read');
    return worker;
  }

  private broke(worker: Worker, message: string) {
    if (this.spoke.has(worker)) return this.plan.broke(worker, `its worker broke: ${message}`);
    // It never began. Another in its place at once would do no better, and so on without end: the next
    // job that it is given fails, and is tried again later.
    this.dead.set(worker, `its worker broke: ${message || 'its code did not load'}`);
    if (this.plan.isBusy(worker)) this.plan.broke(worker, this.dead.get(worker)!);
  }

  /** A worker begins a near detail, and keeps its city for the next edit. It is the last to get other
   * work from now on, so that it is free when the edit comes; if it is not, another worker makes all of
   * it again, which is right too, and the one before keeps nothing. */
  private keeps(worker: Worker, { name, tile }: TileSlot) {
    if (this.keeper && this.keeper.worker !== worker) this.forget();
    this.keeper = { worker, name, tile };
    this.workers.splice(this.workers.indexOf(worker), 1);
    this.workers.push(worker);
  }

  private forget() {
    const { worker, tile } = this.keeper!;
    this.keeper = undefined;
    worker.postMessage(forgetMessage(tile));
  }

  private renewWorker(stuck: Worker) {
    stuck.onmessage = stuck.onerror = stuck.onmessageerror = null;
    stuck.terminate();
    if (this.keeper?.worker === stuck) this.keeper = undefined;
    const worker = this.openWorker();
    for (const [id, ask] of this.cacheAsks) {
      if (ask.worker !== stuck) continue;
      ask.worker = worker;
      worker.postMessage({ type: 'cache', op: ask.op, id });
    }
    return worker;
  }

  /** The tile whose near detail a worker is on, if one is. */
  nearBuilding = () => this.plan.nearBuilding();

  /** What a tile is made of; nothing if the browser has it stored. */
  private sourcesFor(slot: TileSlot): Source[] | Promise<Source[]> {
    const { tile, level } = slot;
    if (this.editOf(slot)?.changed) return [{ theme: 'buildings', tile }];
    const sources =
      zoomOf(level) < 14 ? coarseSourcesOf(tile, level as CoarseLevel) : sourcesOf(tile, level);
    if (!this.settings.useCache) return sources;
    const looked = level === 'L2' && this.facts?.look([...childrenOf(tile), ...roundOf(tile)]);
    return Promise.all([this.isStored(tile, level), looked]).then(([has]) => (has ? [] : sources));
  }

  /** Whether the browser has a tile, all of it: asked by the keys that its job reads. */
  private async isStored(tile: TileId, level: Level) {
    const { sheets } = this,
      patches = this.patchesAt(tile, level);
    const basis = { release: this.settings.release, sheets, patches };
    const keys =
      level === 'N'
        ? await nearKeys(tile, basis, this.nearOptions(tile))
        : [await viewKey(level, tile, basis, texturePx(level))];
    const has = (key?: string) =>
      key !== undefined && inTime((signal) => cacheHas(key, signal), STORE_MS, false);
    return keys !== undefined && (await Promise.all(keys.map(has))).every(Boolean);
  }

  private nearOptions(tile: TileId) {
    const { layers, cells, landCover, crowns, block } = this.settings;
    const quarters = block === 'quarter' && { quarters: nearestFirst(tile, this.target) };
    return { layers, cells, landCover, crowns, ...quarters };
  }

  /** The zoom-14 tiles in a coarse one whose buildings are at hand, and those beside it that their
   * buildings may reach into. */
  private childrenHere(tile: TileId): Pick<CoarseJob, 'children' | 'beside'> {
    const here = (at: TileId) => this.fetcher.has('buildings', at) || !!this.facts?.has(at);
    const children = childrenOf(tile).filter(here);
    const touched = ({ x, y }: TileId) =>
      children.some((child) => Math.abs(child.x - x) <= 1 && Math.abs(child.y - y) <= 1);
    return { children, beside: roundOf(tile).filter((at) => touched(at) && here(at)) };
  }

  /** Tells the coarse ground over a zoom-14 tile, or the coarse tile itself, how much is built on in
   * the tiles that are known (coarse.ts `refined`). */
  private refine(tile: TileId) {
    const down = tile.z - zoomOf('L2');
    const over = { z: tile.z - down, x: tile.x >> down, y: tile.y >> down };
    const layer = this.plan.slots.get(nameOf({ tile: over, level: 'L2' }))?.made;
    if (layer) this.layers.refine(layer, this.measuredIn(over));
  }

  private measuredIn = (tile: TileId) =>
    childrenOf(tile).map((child) => this.known.get(tileKey(child))?.built);

  private jobOf(slot: TileSlot, id: number): BuildJob | DetailJob | CoarseJob | RebuildJob {
    const { sheets, settings } = this;
    const { tile, level } = slot;
    const patches = this.patchesAt(tile, level);
    const edit = this.editOf(slot);
    if (edit) edit.job = id;
    if (edit?.changed) {
      const { changed, layer } = edit;
      const detail = level === 'L1' ? 'near' : 'far';
      const table = this.layers.tableOf(layer);
      return {
        type: 'rebuild',
        id,
        tile,
        detail,
        sheets,
        patches,
        changed,
        table,
        read: layer.uses?.read,
        count: layer.picks.length,
      };
    }
    if (level === 'N')
      return {
        type: 'detail',
        id,
        tile,
        sheets,
        patches,
        release: settings.release,
        useCache: settings.useCache,
        ...this.nearOptions(tile),
        keepsCity: true,
        ...(edit?.near && { only: edit.near }),
      };
    if (zoomOf(level) < 14) {
      const children = level === 'L2' ? this.childrenHere(tile) : {};
      this.children.set(slot, countOf(children));
      const { release, useCache } = settings;
      return {
        type: 'coarse',
        id,
        tile,
        level: level as CoarseLevel,
        sheets,
        patches,
        release,
        useCache,
        ...children,
      };
    }
    return {
      type: 'build',
      id,
      tile,
      detail: level === 'L1' ? 'near' : 'far',
      sheets,
      patches,
      release: settings.release,
      useCache: settings.useCache,
      texturePx: texturePx(level),
      ...(slot.short && slot.madeWith === slot.rules && { whole: true }),
    };
  }

  private received(worker: Worker, message: Message) {
    this.plan.heard(worker);
    if (message.type === 'need') return this.answer(worker, message);
    if (message.type === 'store') return this.heardOfStore('tiles', message.news);
    if (message.type === 'cache') {
      const { stats } = message as unknown as { stats: CacheStats };
      this.cacheAsks.get(message.id)?.done(stats);
      this.cacheAsks.delete(message.id);
      return;
    }
    // More of the same job is to come.
    const more = message.type === 'first' || message.type === 'part';
    const slot = more ? this.plan.current(message.id) : this.plan.finish(worker, message.id);
    const { id } = message;
    let why = this.unusable.get(id);
    // A tile that is no longer wanted: its result is not used. Nor is what comes after an answer that
    // could not be.
    if (!slot || why !== undefined) {
      if ('bitmap' in message) message.bitmap?.close();
    } else
      try {
        this.take(slot, message);
      } catch (error) {
        this.unusable.set(id, (why = String(error)));
      }
    if (more) return;
    this.unusable.delete(id);
    if (slot && why !== undefined) {
      this.plan.unstage(slot);
      if (this.partJobs.delete(id)) this.buildWhole(slot, 'failed', why);
      else this.plan.fail(slot, why);
    }
    this.plan.pump();
  }

  /** Adds what the browser's store did, and says once of each cause what went wrong. */
  private heardOfStore(of: 'tiles' | 'facts', news: StoreNews) {
    const { tiles, facts } = this.store;
    for (const cause of news.causes)
      if (![...tiles.causes, ...facts.causes].includes(cause))
        console.warn(`globe store: ${cause}. Tiles are drawn all the same, and made again.`);
    addNews(this.store[of], news);
    this.onChange();
  }

  private take(slot: TileSlot, message: Exclude<Message, NeedMessage | StoreMessage>) {
    const isPart = this.partJobs.has(message.id);
    if (message.type !== 'part') this.partJobs.delete(message.id);
    if (message.type === 'error') {
      // What was to be a part of it is built whole: that may go well, or fails as it ever did.
      if (isPart) this.buildWhole(slot, 'failed', message.message);
      else this.plan.fail(slot, message.message, message);
    } else if (isPart && !this.editOf(slot, message.id)) {
      // Of a view that is gone, or for an edit that another has taken the place of: a part of what is
      // wanted now is no use, and is not all of it either.
      if (message.type === 'part') return;
      if (this.editOf(slot)) this.plan.redo(slot, true);
      else this.buildWhole(slot, 'behind');
    } else if (message.type === 'unlike') this.buildWhole(slot, message.why);
    else if (message.type === 'rebuilt') this.takeRebuilt(slot, message);
    else if (message.type === 'part') this.takePart(slot, message);
    else if (message.type === 'detail') this.takeDetail(slot, message);
    else if (message.type === 'first') this.takeFirst(slot, message);
    else if (message.type === 'complete') this.takeRest(slot, message);
    else if (message.type === 'coarse') this.takeCoarse(slot, message);
  }

  /** A worker reads a tile of an archive: a copy, since other workers may read it too. */
  private answer(worker: Worker, { id, job, theme, tile }: NeedMessage) {
    const have = (rest: Omit<HaveMessage, 'type' | 'id'>) =>
      worker.postMessage(
        { type: 'have', id, ...rest } satisfies HaveMessage,
        rest.data ? [rest.data] : [],
      );
    void this.plan.need(worker, job, { theme, tile }).then(
      (data) => have({ data: data?.slice(0) }),
      (error: unknown) => {
        const { message, permanent } = (error ?? {}) as Partial<Error & { permanent: boolean }>;
        have({ refused: String(message ?? error), ...(permanent && { gone: true }) });
      },
    );
  }

  // --- What joins the scene ---------------------------------------------------------------------

  /** Has a piece of a tile join the scene in one of the next frames, once the shader programs of its
   * `objects` are ready and all that came before it of the tile has joined. Till then the plan does
   * not know that it is there, so what it is to replace stays drawn; and the plan has it let go of
   * like any other piece that waits for its frame, since it takes its turn again in each. `over`: the
   * tile's own view that a near detail is drawn over. The plan takes all pieces of a frame out of its
   * line before the first joins, so it does not find those that are to go with a view that is replaced
   * in the same frame: each looks for itself. */
  private stage(
    slot: TileSlot,
    piece: { geometry: number; textures: number; join: () => void; discard?: () => void },
    objects: readonly Object3D[] = [],
    { over, waitMs }: { over?: Layer; waitMs?: number } = {},
  ) {
    const { programs } = this;
    const gone = () => over !== undefined && this.under(slot, false) !== over;
    const whole = {
      ...piece,
      join: () => {
        if (gone()) return piece.discard?.();
        this.joined = true;
        piece.join();
      },
    };
    let line = this.lines.get(slot);
    if (!line) this.lines.set(slot, (line = []));
    let ready = !programs || !objects.length;
    if (ready && !line.length) return this.plan.stage(slot, whole);
    if (!ready)
      void Promise.all(objects.map((object) => programs!.whenReady(object, waitMs))).then(
        () => (ready = true),
        (error: unknown) => {
          console.error('shader programs', slot.name, error);
          ready = true;
        },
      );
    const place = {};
    line.push(place);
    const leave = () => line.splice(line.indexOf(place), 1);
    const discard = () => {
      leave();
      piece.discard?.();
    };
    const wait = () => {
      if (gone()) return discard();
      if (!ready || line[0] !== place)
        return this.plan.stage(slot, { geometry: 0, textures: 0, join: wait, discard });
      leave();
      this.plan.stage(slot, whole);
    };
    wait();
  }

  /** A tile's first view: its buildings on the ground. */
  private takeFirst(slot: TileSlot, message: TileResult & { patches?: TileReport }) {
    const { rules } = slot;
    const layer = this.layers.make(message, this.scene.place(this.frameOf(slot)));
    if (message.patches) this.patched.set(layer, message.patches);
    const made = this.sent.get(slot);
    this.stage(
      slot,
      {
        geometry: message.stats?.bytes ?? 0,
        textures: message.bitmap ? textureBytes(texturePx(slot.level)) : 0,
        join: () => {
          // The anchor may have moved since.
          this.layers.place(layer, this.scene.place(this.frameOf(slot)));
          // Rules of its shape have changed since: it is drawn as it was made, until the next one.
          const old = slot.rules === rules ? undefined : made;
          if (old) this.shows.set(layer, old);
          this.paint(slot, layer, old);
          this.replace(slot, this.plan.ready(slot, layer, rules), layer);
          const built = message.stats?.builtOnUrban;
          if (built === undefined) return;
          this.known.set(tileKey(slot.tile), { tile: slot.tile, built });
          keepNearest(this.known, this.target, KNOWN_MOST);
          this.refine(slot.tile);
        },
        discard: () => this.dispose(layer),
      },
      [layer.group],
    );
    this.arriving.set(slot, layer);
    this.plan.weigh(slot, this.layers.bytesOf(message.stats, slot.level, texturePx(slot.level)));
  }

  /** The edit that a tile's next job is for; with `job`, the one that this job was sent for. Nothing if
   * the rules, or the view of the tile, are others by now. */
  private editOf(slot: TileSlot, job?: number) {
    const edit = this.edits.get(slot);
    const holds = edit?.rules === slot.rules && edit.layer === slot.made;
    return holds && (job === undefined || edit.job === job) ? edit : undefined;
  }

  /** A part of a tile is of no use, or did not come out: all of it is built. */
  private buildWhole(slot: TileSlot, why: Why, reason?: string) {
    this.givesUp(slot, why, reason);
    this.plan.redo(slot, true);
  }

  /** The next job of a tile is for all of it: counted, and said if something went wrong. Without that
   * partial rebuilding could stop working, and the page would only be slow. A near detail that was to
   * stay as it is (`TilePlan.keep`) goes with its tile's own view, and counts too. */
  private givesUp(slot: TileSlot, why: Why, reason?: string) {
    this.edits.delete(slot);
    if (this.lastChange) this.lastChange[slot.level === 'N' ? 'nearWhole' : 'whole'][why]++;
    const near = this.plan.slots.get(nameOf({ tile: slot.tile, level: 'N' }));
    const stood = slot.level === 'L1' && near?.made && near.madeWith === near.rules;
    if (this.lastChange && stood) this.lastChange.nearWhole.under++;
    if (reason !== undefined)
      console.warn(`${slot.name}: a part of it ${why}, all of it is built. ${reason}`);
  }

  /** Buildings of a tile's own view that were made anew: put in the place of what they were, or all of
   * them in the place of all. The rest of the tile stays, and with it its near detail.
   *
   * What the page wants may have changed since the job was sent. Other rules of shape have asked for the
   * tile again (`TilePlan.hold`), and this is let go. Another view of the tile, or one that was read
   * otherwise (`Uses.read`: `picks` would not be the same buildings), is built whole. Other colours alone
   * are no reason to ask again: the tile is painted as it joins. */
  private takeRebuilt(slot: TileSlot, message: RebuiltMessage) {
    const { rules } = slot;
    const edit = this.editOf(slot, message.id)!;
    const { layer } = edit;
    const { replacement, buildings } = message;
    const dressed = buildings && this.layers.dress(buildings);
    const letGo = () => dressed && this.layers.undress(dressed);
    this.stage(
      slot,
      {
        geometry: message.bytes ?? 0,
        textures: 0,
        join: () => {
          if (slot.rules !== rules) return letGo();
          if (this.editOf(slot, message.id) !== edit) {
            letGo();
            // One for the same rules that came since has a job of its own.
            return this.editOf(slot) ? undefined : this.buildWhole(slot, 'behind');
          }
          if (!readAlike(message.uses.read, layer.uses?.read)) {
            letGo();
            return this.buildWhole(slot, 'read');
          }
          // It would end by writing what the buildings were.
          if (this.inPaint?.layer === layer) this.inPaint = undefined;
          const { lastChange } = this;
          for (const { at, pick } of message.picks) {
            if (lastChange && layer.picks[at]!.drawn !== pick.drawn) lastChange.buildings++;
            layer.picks[at] = pick;
          }
          if (replacement) this.layers.putIn(layer, replacement, message.paint);
          else if (dressed) this.keepBuildings(slot, layer, dressed, message);
          if (lastChange) lastChange[replacement ? 'inPlace' : 'layers']++;
          if (lastChange && message.unfit) lastChange.layersFor[message.unfit]++;
          layer.uses = message.uses;
          this.patched.set(layer, message.patches);
          this.edits.delete(slot);
          slot.madeWith = rules;
          slot.firstAt = performance.now();
          this.paint(slot, layer);
          this.plan.complete(slot, rules);
          this.settleChange(slot.name);
        },
        discard: letGo,
      },
      dressed ? [dressed.buildings] : [],
    );
  }

  /** Draws a tile with other buildings, and keeps those it had for the before-and-after view. */
  private keepBuildings(
    slot: TileSlot,
    layer: Layer,
    dressed: Dressed,
    { bytes = 0, triangles = 0 }: RebuiltMessage,
  ) {
    const old = this.layers.swap(layer, dressed);
    const before = this.beforeOf(slot, layer);
    // What it was before the change is there already.
    if (before.buildings || before.ground) this.dispose(old);
    else {
      const { buildings, painting, rows, surfaces } = old;
      Object.assign(before, { buildings, painting, rows, surfaces });
      if (buildings) before.group.add(buildings);
    }
    dressed.buildings.userData.replaces = true;
    this.details.apply(layer);
    const held = this.plan.budget.held(slot.name);
    if (!layer.stats) return;
    this.plan.weigh(slot, held + bytes - layer.stats.bytes);
    layer.stats = { ...layer.stats, bytes, triangles };
  }

  /** What is kept of what a tile's own view was before the last change. */
  private beforeOf(slot: TileSlot, layer: Layer) {
    let before = this.before.get(slot.name);
    if (!before) {
      this.before.set(slot.name, (before = this.layers.bare(layer)));
      if (this.plan.drawn.has(slot.name)) this.beforeRoot.add(before.group);
    }
    return before;
  }

  /** A coarse tile, all at once. */
  private takeCoarse(slot: TileSlot, message: TileResult) {
    const { rules } = slot;
    const frame = this.frameOf(slot),
      errorM = (message.stats as CoarseStats).errorM;
    const layer = this.layers.make(message, this.scene.place(frame), {
      sideM: frame.sideM,
      depthM: Math.max(LEAST_SKIRT_M, errorM),
    });
    this.stage(
      slot,
      {
        geometry: message.stats!.bytes,
        textures: textureBytes(texturePx(slot.level)),
        join: () => {
          this.layers.place(layer, this.scene.place(frame));
          this.paint(slot, layer);
          this.replace(slot, this.plan.ready(slot, layer, rules), layer);
          if (slot.level === 'L2') this.refine(slot.tile);
          this.plan.complete(slot, rules);
        },
        discard: () => this.dispose(layer),
      },
      [layer.group],
    );
    this.plan.weigh(slot, this.layers.bytesOf(message.stats, slot.level, texturePx(slot.level)));
  }

  /** The rest of it: the roads painted on the ground, and the plain trees. */
  private takeRest(
    slot: TileSlot,
    {
      bitmap,
      trees,
      stats,
      short = false,
    }: TileResult & { trees?: Float32Array; short?: boolean | string[] },
  ) {
    const { rules } = slot;
    const layer = this.arriving.get(slot);
    this.arriving.delete(slot);
    if (!layer) {
      bitmap?.close();
      return this.plan.redo(slot);
    }
    const grown = trees ? this.layers.grow(trees) : [];
    this.stage(
      slot,
      {
        geometry: trees ? trees.length * 15 : 0,
        textures: bitmap ? textureBytes(texturePx(slot.level)) : 0,
        join: () => {
          if (bitmap) this.layers.setTexture(layer, bitmap);
          if (trees) this.layers.plant(layer, grown);
          this.details.apply(layer);
          layer.stats = stats;
          // The archives may be back since the job asked. It needs all of them to be whole.
          const isGone = Array.isArray(short) && short.some((theme) => this.fetcher.isGone(theme));
          this.plan.complete(slot, rules, undefined, isGone ? 'gone' : !!short);
        },
        discard: () => {
          bitmap?.close();
          this.layers.fell(grown);
        },
      },
      grown,
    );
    this.plan.weigh(slot, this.layers.bytesOf(stats, slot.level, texturePx(slot.level), trees));
  }

  /** The tile's own view a near detail is drawn over, if it is as the rules now have it (or
   * whatever it is). */
  private under(slot: TileSlot, current = true) {
    const under = this.plan.slots.get(nameOf({ tile: slot.tile, level: 'L1' }));
    return !current || under?.madeWith === under?.rules ? under?.made : undefined;
  }

  private arrivalOf(slot: TileSlot, job: number) {
    let arrival = this.nearing.get(slot);
    if (arrival?.job !== job) {
      arrival = { job, layer: this.under(slot), lost: false, drawn: false, parts: 0 };
      this.nearing.set(slot, arrival);
    }
    // That view may have been made again since the first part: what joined it went with it.
    if (!arrival.layer || arrival.layer !== this.under(slot)) arrival.lost = true;
    return arrival;
  }

  /** A layer of the near detail, over the tile it belongs to. */
  private takePart(slot: TileSlot, message: PartMessage) {
    const arrival = this.arrivalOf(slot, message.id);
    const { layer, lost } = arrival;
    if (!layer || lost) return;
    const { rules } = slot;
    const asked = this.detailAsked.get(slot.name) ?? performance.now();
    const part = this.details.make(layer, message, this.frameOf(slot), this.eye);
    const made = this.sent.get(slot);
    if (made) this.partShows.set(part, { ...made, rules });
    const own = this.plan.slots.get(nameOf({ tile: slot.tile, level: 'L1' }));
    const edit = this.editOf(slot, message.id) && {
      before: () => (own && part.name === 'buildings' ? this.beforeOf(own, layer) : undefined),
    };
    this.stage(
      slot,
      {
        geometry: part.bytes,
        textures: 0,
        join: () => {
          if (!arrival.drawn) this.plan.ready(slot, layer, rules);
          arrival.drawn = true;
          arrival.parts++;
          this.details.join(layer, part, asked, edit);
        },
        discard: () => this.details.discard(layer, part),
      },
      [part.group],
      { over: layer, waitMs: NEAR_WAIT_MS },
    );
    // With what is still drawn of an older one. Last: tiles may go for it, this one too.
    const soFar = edit ? undefined : this.details.bytesOf(layer, message.id);
    this.plan.weigh(slot, this.details.bytesOf(layer), soFar);
  }

  /** The end of a near detail's job. It is complete once all its parts have joined, which come before
   * this in the same line. */
  private takeDetail(slot: TileSlot, { id, stats, kept }: DetailMessage) {
    if (this.keeper?.name === slot.name) this.keeper.kept = kept;
    const edit = this.editOf(slot, id),
      made = this.sent.get(slot);
    // A layer that failed would stay as it was before the edit. What failed then too is no news.
    const had = edit?.layer.detail?.stats?.errors ?? [];
    const failed = stats.errors.filter((error) => !had.includes(error));
    if (edit && (!stats.ok || failed.length))
      return this.buildWhole(slot, 'failed', failed.join('; ') || 'not all of it could be made');
    if (!stats.ok) {
      this.detailStats.set(slot.name, stats);
      return this.plan.fail(slot, stats.errors.join('; ') || 'no detail for this tile');
    }
    const arrival = this.arrivalOf(slot, id);
    const { layer, lost } = arrival;
    if (!layer || lost) return this.plan.redo(slot);
    const { rules } = slot;
    const asked = this.detailAsked.get(slot.name) ?? performance.now();
    const piece = {
      geometry: 0,
      textures: 0,
      join: () => {
        // The parts that were not made anew are of other buildings than these.
        if (edit && stats.uses.known !== layer.detail?.stats?.uses.known)
          return this.buildWhole(slot, 'read');
        if (!arrival.drawn) this.plan.ready(slot, layer, rules);
        this.details.finish(layer, id, stats, asked, edit?.near);
        if (edit) {
          this.edits.delete(slot);
          if (this.lastChange) {
            this.lastChange.near++;
            this.lastChange.nearParts += arrival.parts;
          }
          // As the job was sent: the rules in force may be others by now.
          if (made) this.nearStands(layer, made, rules);
          this.plan.weigh(slot, this.details.bytesOf(layer));
        }
        // After an edit also what it lacked before, of layers that were not made anew.
        this.plan.complete(slot, rules, layer.detail?.stats?.errors.join('; ') || undefined);
      },
    };
    this.stage(slot, piece, [], { over: layer });
    if (!edit) this.plan.weigh(slot, this.details.bytesOf(layer, id));
  }

  /** A tile's new view takes the place of the one it had. */
  private replace(slot: TileSlot, was: Layer | undefined, now: Layer) {
    if (was) {
      if (this.changing.has(slot.name)) {
        const old = this.before.get(slot.name);
        if (old) this.dispose(old);
        this.root.remove(was.group);
        this.before.set(slot.name, was);
        now.group.userData.replaces = true;
        const drawn = new Map(was.picks.map((pick) => [pick.ref, pick.drawn]));
        for (const pick of now.picks)
          if (drawn.get(pick.ref) !== pick.drawn) this.lastChange!.buildings++;
      } else this.dispose(was);
    }
    this.settleChange(slot.name);
  }

  // --- The rules --------------------------------------------------------------------------------

  /** The version of the rules a tile is built by. Colours are rows of a texture (palette.ts), so the
   * rules that only paint are in it for the near detail alone, whose colours are in its vertices. */
  private rulesOf(tile: TileId, level: Level) {
    const sheets = sheetsAt(this.sheets, level);
    // Of coarse tiles only the boxes have a shape that a patch can change.
    const shaped = zoomOf(level) === 14 || level === 'L2';
    const patches = shaped ? this.patchesAt(tile, level)?.patches : undefined;
    return (level === 'N' ? nearKey : shapeKey)(sheets, tile, patches);
  }

  /** The patches that touch a tile, for the near detail those that touch the tiles beside it too
   * (`PatchSet.round`); undefined where there are none. */
  private patchesAt(tile: TileId, level?: Level) {
    const near = level === 'N';
    const key = tileKey(tile) + (near ? ' near' : '');
    if (!this.touching.has(key)) {
      const patches = near ? this.patches?.round(tile) : this.patches?.at(tile);
      this.touching.set(key, patches?.hash ? patches : undefined);
    }
    return this.touching.get(key);
  }

  /** What became of the patches so far: undefined without any. */
  private patchOverview() {
    if (!this.patches?.files.length) return undefined;
    const reports: TileReport[] = [],
      built = new Set<string>();
    for (const slot of this.plan.slots.values()) {
      const { tile, level, made, rules, madeWith } = slot;
      if (!made || rules !== madeWith || (level !== 'L1' && level !== 'L1-plain')) continue;
      built.add(tileKey(tile));
      const patches = this.patchesAt(tile);
      if (!patches) continue;
      let report = this.patched.get(made);
      // Made under other patches, which only painted it otherwise.
      if (report?.hash !== patches.hash)
        this.patched.set(made, (report = reportOf(this.frameOf(slot), made.picks, patches)));
      reports.push(report);
    }
    return overviewOf(this.patches, reports, (tile) => built.has(tileKey(tile)));
  }

  /** The work of painting a tile by the rules and patches in force; undefined if it is so painted. */
  private paintSteps({ tile, level }: TileSlot, layer: Layer, by = this.rulingAt(tile)) {
    const sheets = sheetsAt(by.sheets, level),
      patches = by.patches ?? [],
      key = paintKey(sheets, tile, patches);
    const now = this.layers.paintedBy(layer);
    if (now === undefined || now === key) return undefined;
    return this.layers.repaint(layer, sheets, key, patches);
  }

  /** Paints a tile that joins, all at once: it may have been stored or asked for under other rules. */
  private paint(slot: TileSlot, layer: Layer, by?: Ruling) {
    const steps = this.paintSteps(slot, layer, by);
    while (steps && !steps.next().done);
  }

  /** Goes on painting the tiles that wait for it, for `PAINT_MS` of a frame. */
  private paintNext() {
    if (!this.painting) return;
    const end = performance.now() + PAINT_MS;
    const here = (slot: TileSlot, layer: Layer) =>
      this.plan.slots.get(slot.name) === slot && slot.made === layer;
    let finished = false;
    do {
      if (!this.inPaint) {
        const next = this.unpainted.shift();
        if (!next) break;
        const { slot } = next,
          layer = slot.made;
        const steps = layer && here(slot, layer) ? this.paintSteps(slot, layer) : undefined;
        finished ||= !steps;
        if (steps) this.inPaint = { slot, layer: layer!, steps };
        continue;
      }
      const { slot, layer, steps } = this.inPaint;
      const step = here(slot, layer) ? steps.next() : undefined;
      if (step && !step.done) continue;
      this.inPaint = undefined;
      finished = true;
      if (step?.done && this.lastChange && this.plan.drawn.has(slot.name))
        this.lastChange.buildings += step.value;
    } while (performance.now() < end);
    if (!finished) return;
    this.settleChange('');
    this.onChange();
  }

  /** All of a near detail is as `ruling` has it, of the key `rules`, whatever it was made by. */
  private nearStands({ detail }: Layer, ruling: Ruling, rules: string) {
    for (const part of detail?.parts.values() ?? []) this.partShows.set(part, { ...ruling, rules });
  }

  /** Finds what the rules and patches now in force change of the tiles that are held. By what each was
   * built by (rebuild.ts), and by its buildings' facts, a tile stands as it is (`TilePlan.keep`), or is
   * given an `Edit`; the plan has all others built whole, those that are given for the reason they have. */
  private settle() {
    const whole = new Map<TileSlot, Why>();
    const slots = [...this.plan.slots.values()];
    /** The tile's key now, if there is anything to find out. */
    const asked = (slot: TileSlot) => {
      const { tile, level, made, madeWith, partly } = slot;
      const rules = this.rulesOf(tile, level);
      // The job under way is for these very rules.
      if (this.edits.get(slot)?.rules === rules && slot.rules === rules) return undefined;
      this.edits.delete(slot);
      if (!made || partly || madeWith === undefined) return undefined;
      if (madeWith !== rules) return { layer: made, rules };
      if (slot.rules !== rules) this.plan.keep(slot, rules);
      return undefined;
    };
    for (const slot of slots) {
      const { tile, level } = slot;
      const change = level === 'N' ? undefined : asked(slot);
      if (!change) continue;
      const { layer, rules } = change;
      const sheets = sheetsAt(this.sheets, level),
        patches = this.patchesAt(tile, level)?.patches;
      const picks = level === 'L1' || level === 'L1-plain' ? layer.picks : undefined;
      const built = { uses: layer.uses, picks };
      const changed = changeOf(this.frameOf(slot), built, { sheets, patches });
      if (changed === 'none') this.plan.keep(slot, rules);
      else if (changed === 'tile') whole.set(slot, picks ? 'outline' : 'coarse');
      else this.edits.set(slot, { rules, layer, changed });
    }
    // The near detail goes with its tile's own view where all of that is built.
    for (const slot of slots) {
      const change = slot.level === 'N' ? asked(slot) : undefined;
      if (!change) continue;
      const { layer, rules } = change,
        { tile } = slot;
      const own = this.plan.slots.get(nameOf({ tile, level: 'L1' }));
      const stays = own && own.made === layer && !own.partly;
      if (!stays || !(this.edits.has(own) || own.madeWith === this.rulesOf(tile, 'L1'))) {
        whole.set(slot, 'under');
        continue;
      }
      const near = this.nearChange(slot, layer);
      if (near) {
        if (typeof near === 'object') {
          this.edits.set(slot, { rules, layer, near });
          // It is found from what is drawn. What came for older rules would be drawn over that.
          this.plan.unstage(slot);
          const arrival = this.nearing.get(slot);
          if (arrival) arrival.lost = true;
        } else whole.set(slot, near);
        continue;
      }
      this.plan.keep(slot, rules);
      this.nearStands(layer, this.rulingAt(tile), rules);
    }
    return whole;
  }

  /** What of a near detail the rules and patches in force change: nothing if undefined, all of it for a
   * reason. */
  private nearChange(slot: TileSlot, { detail, picks, uses }: Layer): NearEdit | Why | undefined {
    // Where a neighbour did not come for the tile's own view, that has other buildings.
    if (!detail?.stats?.uses || detail.stats.uses.known !== uses?.read?.known) return 'read';
    const { tile } = slot;
    const near = ({ sheets, patches }: Ruling) => ({ sheets: sheetsAt(sheets, 'N'), patches });
    const parts = [...detail.parts.values()].filter(({ name }) => name === 'buildings');
    const was = (block: number) => {
      const part = parts.find((part) => part.block === block);
      const shows = part && this.partShows.get(part);
      return shows && near(shows);
    };
    const now = near({ sheets: this.sheets, patches: this.patchesAt(tile, 'N')?.patches });
    const isOther = (street: LaneStreet) => lanesAt(now.sheets, street).lanes !== street.lanes;
    if (detail.stats.lanes.some(isOther)) return 'streets';
    const edit = nearEdit(this.frameOf(slot), detail.stats, picks, was, now);
    const layers = edit?.layers.filter((name) => this.settings.layers.includes(name));
    return edit && layers?.length ? { ...edit, layers } : undefined;
  }

  /** New rules: of the tiles whose key changed what the change reaches is built again (`settle`), and
   * what they drew is drawn until then; the rest keeps its geometry, and is painted anew where its
   * colours changed. Those that have waited for that through more changes come first, or quick edits
   * would leave the last tiles as they are for good; one that is being painted is finished first, for
   * the same reason.
   * Without `patches` those in force stay; an empty set (patches.ts `patchSet`) takes them away. */
  setSheets(sheets: Sheets, patches = this.patches) {
    for (const slot of this.plan.slots.values())
      if (slot.made && this.isUpToDate(slot, slot.made))
        this.shows.set(slot.made, this.rulingAt(slot.tile));
    this.sheets = sheets;
    if (patches !== this.patches) this.touching = new Map();
    this.patches = patches;
    const change = ++this.changes;
    this.epoch = performance.now();
    const wholeFor = this.settle();
    /** Counts of some tiles whose rules are others now those that are built whole, by why. */
    const countWhole = (names: Iterable<string>) => {
      const counts = noWhys();
      for (const name of names) {
        const slot = this.plan.slots.get(name);
        if (slot && !this.edits.has(slot)) counts[wholeFor.get(slot) ?? 'unmade']++;
      }
      return counts;
    };
    const near = [...this.plan.slots.values()].flatMap(({ name, tile, level, rules }) =>
      level === 'N' && rules !== this.rulesOf(tile, 'N') ? [name] : [],
    );
    const { changed, kept } = this.plan.setRules();
    // Those that are not asked for are let go of and not built.
    const wanted = this.plan.wanted();
    const nearWhole = countWhole(near.filter((name) => wanted.has(name)));
    // Those that went meanwhile will not show it.
    this.changing = new Set(changed.filter((name) => this.plan.slots.has(name)));
    const waited = new Map(this.unpainted.map(({ slot, since }) => [slot, since]));
    const held = [...this.plan.slots.values()].filter((slot) => {
      const { level, made, rules, madeWith } = slot;
      if (level === 'N' || !made || rules !== madeWith) return false;
      return slot === this.inPaint?.slot || this.paintSteps(slot, made) !== undefined;
    });
    const { drawn } = this.plan;
    const hidden = ({ slot }: { slot: TileSlot }) => Number(!drawn.has(slot.name));
    this.unpainted = held
      .map((slot) => ({ slot, since: waited.get(slot) ?? change }))
      .sort((a, b) => a.since - b.since || hidden(a) - hidden(b));
    this.lastChange = {
      buildings: 0,
      looked: changed.length + kept.length,
      tiles: changed.length,
      ...{ inPlace: 0, layers: 0, layersFor: { many: 0, room: 0, table: 0 } },
      ...{ near: 0, nearParts: 0, whole: countWhole(changed), nearWhole },
      kept: kept.length,
      painted: held.length,
      startedAt: this.epoch,
    };
    this.settleChange('');
    this.onChange();
  }

  /** A tile of the last rule change shows its new view, or never will. */
  private settleChange(name: string) {
    this.changing.delete(name);
    const over = !this.changing.size && !this.painting;
    if (this.lastChange && this.lastChange.ms === undefined && over)
      this.lastChange.ms = performance.now() - this.lastChange.startedAt;
  }

  /** Forgets the "before" state of the last rule change. */
  clearBefore() {
    for (const layer of this.before.values()) this.dispose(layer);
    this.before.clear();
    for (const { group } of this.made())
      for (const object of [group, ...group.children]) object.userData.replaces = false;
  }

  get hasBefore() {
    return this.before.size > 0;
  }

  // --- The near detail --------------------------------------------------------------------------

  /** The built density under the detail tiles, one grid for the style pass's lawns. */
  get density() {
    return this.details.density;
  }

  /** How many tiles get the near detail, from now on. */
  setDetail(count: number) {
    this.settings.detail = count;
    this.plan.forgive();
    if (count === 0)
      for (const { name, level } of [...this.plan.slots.values()])
        if (level === 'N') this.plan.drop(name);
    this.plan.reconsider();
    this.onChange();
  }

  /** Shows or hides a layer of the near detail in every tile. */
  show(name: DetailLayer, on: boolean) {
    if (on) this.shown.add(name);
    else this.shown.delete(name);
    for (const layer of [...this.made(), ...this.before.values()]) this.details.apply(layer);
    this.onChange();
  }

  private dispose(layer: Layer) {
    this.details.drop(layer);
    this.layers.dispose(layer);
  }

  // --- What the page reads ----------------------------------------------------------------------

  /** Tiles still to show their first view, and still to complete. */
  pending() {
    const { first, complete } = this.plan.pending();
    return { first, complete };
  }

  /** Tiles are still being painted in the colours of the rules in force, some in each frame. */
  get painting() {
    return this.unpainted.length > 0 || this.inPaint !== undefined;
  }

  /** Jobs the workers are busy with, those for tiles that are no longer wanted included. */
  running() {
    return this.plan.running();
  }

  /** The slot that draws the ground at a unit, with its ground: the finest that is drawn, else the
   * finest that is held. */
  private groundTile(ux: number, uy: number) {
    let held: { slot: TileSlot; layer: Layer } | undefined;
    for (const level of grounds) {
      const z = zoomOf(level),
        span = WORLD / 2 ** z;
      const tile = { z, x: Math.floor(wrapUnit(ux) / span), y: Math.floor(uy / span) };
      const slot = this.plan.slots.get(nameOf({ tile, level }));
      if (!slot?.made?.heights) continue;
      if (this.plan.drawn.has(slot.name)) return { slot, layer: slot.made };
      held ??= { slot, layer: slot.made };
    }
    return held;
  }

  /** The ground's height at a point of the scene, from the tile that holds it. */
  groundAt(x: number, z: number): number | undefined {
    const [ux, uy] = this.toUnit(x, z);
    const found = this.groundTile(ux, uy);
    if (!found) return undefined;
    const { tile } = found.slot,
      heights = found.layer.heights!;
    const span = WORLD / 2 ** tile.z;
    const fx = (wrapUnit(ux) / span - tile.x) * (GROUND_N - 1),
      fy = (uy / span - tile.y) * (GROUND_N - 1);
    const c = Math.min(GROUND_N - 2, Math.max(0, Math.floor(fx))),
      r = Math.min(GROUND_N - 2, Math.max(0, Math.floor(fy)));
    const dx = fx - c,
      dy = fy - r,
      i = r * GROUND_N + c;
    return (
      (heights[i]! * (1 - dx) + heights[i + 1]! * dx) * (1 - dy) +
      (heights[i + GROUND_N]! * (1 - dx) + heights[i + GROUND_N + 1]! * dx) * dy
    );
  }

  /** What draws a zoom-14 tile's buildings now, if one does. */
  private buildingsOf(x: number, y: number) {
    const tile = { z: 14, x: ((x % 2 ** 14) + 2 ** 14) % 2 ** 14, y };
    for (const level of ['L1', 'L1-plain'] as const) {
      const drawn = this.plan.drawn.get(nameOf({ tile, level }));
      if (drawn) return drawn.slot;
    }
    return undefined;
  }

  /** The building a ray meets first: stepped along the ray, from where it comes to within
   * the height of the tallest building down to the ground, over the footprints (the meshes' own arrays are
   * gone once the GPU has them). With its ref, and where it is in each mesh that draws it (ids.ts). */
  pick(
    origin: { x: number; y: number; z: number },
    direction: { x: number; y: number; z: number },
  ) {
    // By what is drawn: rules, patches and the map set no bound that is of use.
    let tallest = 0;
    for (const { slot } of this.plan.drawn.values())
      for (const { topM } of slot.made.picks) tallest = Math.max(tallest, topM);
    tallest += TOP_M;
    // 2 m a step, and farther out about a third of a pixel's width.
    let step: number;
    for (let t = 5; t < PICK_M; t += step) {
      step = Math.max(2, t * 0.0003);
      const x = origin.x + direction.x * t,
        y = origin.y + direction.y * t,
        z = origin.z + direction.z * t;
      const ground = this.groundAt(x, z);
      if (ground === undefined) {
        step = Math.max(step, NO_GROUND_STEP_M);
        continue;
      }
      if (y < ground - 1) return undefined;
      const above = y - ground - tallest;
      if (above > 0) {
        if (direction.y >= 0 && y > HIGHEST_M + tallest) return undefined;
        // Neither the ray nor the ground is steeper than 45 degrees and straight up: half of what
        // is between them is surely clear.
        step = Math.max(step, above / 2);
        continue;
      }
      const [ux, uy] = this.toUnit(x, z);
      const home = { x: Math.floor(wrapUnit(ux) / EXTENT), y: Math.floor(uy / EXTENT) };
      // A building may be drawn by the tile next door.
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const slot = this.buildingsOf(home.x + dx, home.y + dy);
          if (!slot) continue;
          const frame = this.frameOf(slot);
          const lx = nearest(ux - frame.cx) * frame.mPerUnit,
            ly = (uy - frame.cy) * frame.mPerUnit;
          for (const pick of slot.made.picks) {
            if (lx < pick.box[0] || ly < pick.box[1] || lx > pick.box[2] || ly > pick.box[3])
              continue;
            if (y > ground + pick.topM + TOP_M) continue;
            let inside = false;
            const ring = pick.ring;
            for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
              const ax = ring[i]!,
                ay = ring[i + 1]!,
                bx = ring[j]!,
                by = ring[j + 1]!;
              if (ay > ly !== by > ly && lx < ((bx - ax) * (ly - ay)) / (by - ay) + ax)
                inside = !inside;
            }
            if (!inside) continue;
            const { ref } = pick;
            return {
              pick,
              ref,
              meshes: meshesOf(slot.made, ref),
              tile: slot.tile,
              at: { x, y, z },
            };
          }
        }
    }
    return undefined;
  }

  private rulingAt(tile: TileId): Ruling {
    return { sheets: this.sheets, patches: this.patchesAt(tile)?.patches };
  }

  /** The rules and patches that the tiles are drawn by, or will be once they are built. */
  inForce(): { sheets: Sheets; patches?: PatchSet } {
    return { sheets: this.sheets, ...(this.patches && { patches: this.patches }) };
  }

  /** The tiles that are held, for the agent tools to read (tools.ts): each at zoom 14 with its buildings, a
   * coarser one with what it was built by. One that is held at two levels is told of once, as it is
   * drawn. */
  held(): HeldTile[] {
    const tiles = new Map<string, HeldTile>();
    for (const slot of this.plan.slots.values()) {
      const { name, tile, level, made } = slot;
      if (!made || level === 'N') continue;
      const drawn = this.plan.drawn.has(name),
        key = tileKey(tile);
      if (tiles.has(key) && !drawn) continue;
      const streets = made.detail?.stats?.lanes,
        near = this.nearOf(tile);
      tiles.set(key, {
        ...{ tile, level, drawn, ...this.behind(slot, made) },
        ...(tile.z === 14 ? { picks: made.picks } : made.uses && { uses: made.uses }),
        ...(streets && { streets }),
        ...(near && { near }),
      });
    }
    return [...tiles.values()];
  }

  /** How the near detail of a tile stands to the rules in force, if it is asked for. One that failed for
   * now is awaited, as is one whose tile did: each has so many tries, so that the waiting ends. One that is
   * asked for after them all the same (`TilePlan.givenUp`) is failed until it comes. */
  private nearOf(tile: TileId): HeldTile['near'] {
    const slot = this.plan.slots.get(nameOf({ tile, level: 'N' }));
    if (!slot) return undefined;
    const isBuilt = slot.state === 'complete' && slot.madeWith === slot.rules;
    const under = this.plan.slots.get(nameOf({ tile, level: 'L1' }));
    const reason = this.plan.givenUp(slot);
    if (reason !== undefined) return { state: 'failed', errors: [reason] };
    const tiles = under && !isBuilt ? this.plan.givenUp(under) : undefined;
    if (tiles !== undefined) return { state: 'failed', errors: [`its tile failed: ${tiles}`] };
    const errors = (isBuilt && slot.made?.detail?.stats?.errors) || [];
    return { state: isBuilt ? 'built' : 'awaited', errors: [...errors] };
  }

  /** Whether anything that is drawn of a tile is of older rules or patches, its near detail too: `rebuilding`
   * while others are to come, `failed` where they did not. A near detail that is not asked for is never of
   * older ones (`TilePlan`), and one that failed is told also where the tile is drawn without it. */
  private behind(slot: TileSlot, made: Layer) {
    const near = this.plan.slots.get(nameOf({ tile: slot.tile, level: 'N' }));
    const hasFailed = (one: TileSlot) =>
      one.state === 'failed' || this.plan.givenUp(one) !== undefined;
    const isOld = (part: NearPart) => {
      const shows = this.partShows.get(part);
      return shows !== undefined && shows.rules !== near?.rules;
    };
    const old = [
      ...(this.isUpToDate(slot, made) ? [] : [slot]),
      ...(near &&
      (hasFailed(near) ||
        (near.made === made &&
          (near.madeWith !== near.rules || [...(made.detail?.parts.values() ?? [])].some(isOld))))
        ? [near]
        : []),
    ];
    const failed = old.some(hasFailed);
    // Where the tile's own view failed, its near detail cannot begin.
    const waits = old.length > 0 && !hasFailed(old[0]!);
    return { rebuilding: waits, ...(failed && { failed }) };
  }

  /** Whether a tile shows the rules and patches in force, colours included. */
  private isUpToDate(slot: TileSlot, layer: Layer) {
    return slot.rules === slot.madeWith && !this.paintSteps(slot, layer);
  }

  /** The older rules and patches that a building of a tile is still drawn by; undefined where those in
   * force are. The near detail is drawn over the tile's own view, and has its colours in its mesh; a
   * quarter of it can be older than the next. */
  private oldRuling(slot: TileSlot, made: Layer, ref: string): Ruling | undefined {
    const near = this.plan.drawn.get(nameOf({ tile: slot.tile, level: 'N' }))?.slot;
    const parts = [...(made.detail?.parts.values() ?? [])].filter(
      ({ name }) => name === 'buildings',
    );
    if (near?.made === made && parts.length && this.shown.has('buildings')) {
      const draws = ({ unpacked }: NearPart) =>
        [...unpacked.elements.keys()].some((object) => idsOf(object)?.refs.includes(ref));
      const by = parts.filter(draws);
      // One that is mapped in parts is there by their refs alone: as the oldest that is drawn.
      return (by.length ? by : parts)
        .map((part) => this.partShows.get(part))
        .find((shows) => shows && shows.rules !== near.rules);
    }
    return this.isUpToDate(slot, made) ? undefined : this.shows.get(made);
  }

  /** Why a building that is drawn looks as it does (explain.ts), by its ref; undefined where no tile
   * with buildings of its own draws it. */
  explain(ref: string): Picked | undefined {
    for (const { slot } of this.plan.drawn.values()) {
      const { tile, level, made } = slot;
      if (!made || (level !== 'L1' && level !== 'L1-plain')) continue;
      const pick = made.picks.find((pick) => pick.ref === ref);
      if (!pick) continue;
      const old = this.oldRuling(slot, made, ref);
      const { sheets, patches = [] } = old ?? this.rulingAt(tile);
      const { cx, cy, mPerUnit } = this.frameOf(slot);
      const [x0, y0, x1, y1] = pick.box;
      // The scope the tile took for it (assemble.ts).
      const { lon, lat } = unitToLonLat(
        cx + (x0 + x1) / 2 / mPerUnit,
        cy + (y0 + y1) / 2 / mPerUnit,
      );
      const { facts, areaM2, parts, ownHeight, gers, updated } = pick;
      return {
        explanation: explain(
          facts,
          ref,
          areaM2,
          scopeAt(sheetsAt(sheets, level), lon, lat),
          patches,
          {
            total: parts,
            ownHeight,
          },
        ),
        gers,
        ...(updated && { updated }),
        tile: tileKey(tile),
        ...(old && { rebuilding: true }),
      };
    }
    return undefined;
  }

  /** What the page and the measurements read. */
  report() {
    const { ux, uy } = this.target;
    const centre = { z: 14, x: Math.floor(wrapUnit(ux) / EXTENT), y: Math.floor(uy / EXTENT) };
    const wanted = this.plan.wanted(),
      leaves = this.plan.leaves();
    const nearDetail = this.plan.nearDetail();
    const nears = new Map(nearDetail.map((near) => [near.tile, near]));
    const tiles = [...this.plan.slots.values()].flatMap((slot) => {
      const { tile, level, made } = slot;
      if (level === 'N') return [];
      const near = this.plan.slots.get(nameOf({ tile, level: 'N' }));
      const k = 14 - tile.z;
      const over = { z: tile.z, x: centre.x >> k, y: centre.y >> k };
      const done = near?.state === 'complete';
      // One that is to have near detail and does not hold any has a state all the same.
      const told = level === 'L1' || level === 'L1-plain' ? nears.get(tileKey(tile)) : undefined;
      return [
        {
          tile: tileKey(tile),
          /** The level it is drawn at: `N` once its near detail is in. */
          level: done ? ('N' as const) : level,
          drawn: this.plan.drawn.has(slot.name),
          /** Its cells that finer tiles are drawn in, a bit each (cells.ts); 0: it is drawn whole. */
          mask: this.plan.drawn.get(slot.name)?.mask ?? 0,
          wanted: wanted.has(slot.name),
          /** It is to be drawn, and not only to stand in for finer tiles. */
          leaf: leaves.has(slot.name),
          detail: level === 'L1' ? ('near' as const) : ('far' as const),
          state: slot.state,
          distance: ringsApart(tile, over),
          firstAt: slot.firstAt === undefined ? undefined : slot.firstAt - this.epoch,
          completeAt: slot.completeAt === undefined ? undefined : slot.completeAt - this.epoch,
          touched: regionTouches(this.sheets.region, tile),
          stats: made?.stats,
          /** How many shader programs it is drawn with, its near detail and its shadows included. */
          programs: made && this.programs?.programsOf(made.group),
          error: this.plan.failureOf(slot),
          /** It is drawn without something that did not come: how often it was tried. */
          short: slot.short?.n,
          /** It is not made again for that: it had its tries, or what it lacks is gone. */
          stays: slot.short?.at === Infinity || undefined,
          detailState:
            told?.state ??
            (near && (done ? 'done' : near.state === 'first' ? 'building' : near.state)),
          detailStats: made?.detail?.stats ?? this.detailStats.get(`N ${tileKey(tile)}`),
          /** What is in of it, in the order it joined: when each part was made in its job, and when it
           * was drawn after the near detail was asked for. */
          detailParts: made?.detail && [...made.detail.parts.values()].map(partReport),
          detailUnpackMs:
            made?.detail &&
            [...made.detail.parts.values()].reduce((sum, { unpackMs }) => sum + unpackMs, 0),
          detailDoneMs: made?.detail?.doneMs,
          detailTrees: made?.detail && this.details.treesDrawn([made], this.eye),
          detailError: told?.reason ?? (near && this.plan.failureOf(near)),
        },
      ];
    });
    const done = (
      which: 'firstAt' | 'completeAt',
      filter: (t: (typeof tiles)[number]) => boolean,
    ) => {
      const set = tiles.filter((t) => t.wanted && filter(t));
      return set.length && set.every((t) => t[which] !== undefined || t.state === 'failed')
        ? Math.max(0, ...set.map((t) => t[which] ?? 0))
        : undefined;
    };
    return {
      centre: tileKey(centre),
      /** The page's clock at the moment the times below count from. */
      epochMs: this.epoch,
      tiles,
      /** Milliseconds from entering (or from the rule change) to the tile under the camera, to
       * every near tile, and to everything. */
      firstViewCentreMs: done('firstAt', (t) => t.leaf && t.distance === 0),
      firstViewNearMs: done('firstAt', (t) => t.detail === 'near'),
      completeNearMs: done('completeAt', (t) => t.detail === 'near'),
      completeAllMs: done('completeAt', () => true),
      /** The near detail whose city a worker keeps, how much that is, and whether its last job began
       * with what was kept. Not there while the first job of it runs, and where nothing is kept. */
      kept: this.keeper?.kept && { tile: tileKey(this.keeper.tile), ...this.keeper.kept },
      pending: this.pending(),
      /** Tiles that failed or lack something, and are tried again within seconds. */
      trying: this.plan.trying(),
      /** Tiles whose near detail is still to come. */
      detailPending: this.plan.pending().near,
      /** What became of the near detail of every tile that is to have it by the settings, the nearest
       * first. The page is at rest also where it failed or has no room: this says so. */
      near: nearDetail.map((one) => {
        const { tile, state, reason } = one;
        const stats = tiles.find((row) => row.tile === tile && row.detailStats)?.detailStats;
        // It is without the car parks that the importer always leaves out, and else whole.
        const lasting = state === 'done' && !!reason && !!stats && isAsWholeAsCanBe(stats);
        return lasting ? { ...one, lasting } : one;
      }),
      detailWanted: [...wanted].filter((name) => name.startsWith('N ')).length,
      lastChange: this.lastChange,
      /** The near detail's trees by what stands for them. */
      trees: this.details.treesDrawn(this.inScene(), this.eye),
      /** The shader programs that were compiled for the look that is drawn (warm.ts `report`). */
      programs: this.programs?.report(),
      /** What each level holds, and how much coarser than its rule the load makes the view. */
      levels: this.levels(),
      /** Why the release can be read no more, if so (fetcher.ts). */
      gone: this.fetcher.gone,
      /** Overture's archives that do not answer while tiles wait for them: since when (as `Date.now`), and
       * why. */
      away: this.plan
        .away()
        .map((one) => ({ ...one, since: Date.now() - performance.now() + one.since })),
      factor: this.plan.budget.factor,
      /** What was stored, read, missed and refused by the browser's store since the page was opened. */
      store: structuredClone(this.store),
      /** What became of the patches. */
      patches: this.patchOverview(),
    };
  }

  /** Tiles and bytes by level. */
  private levels() {
    const levels = new Map(
      (['N', ...grounds] as const).map((level) => [
        level,
        { level, wanted: 0, ready: 0, drawn: 0, bytes: 0 },
      ]),
    );
    for (const name of this.plan.wanted()) levels.get(name.split(' ')[0] as Level)!.wanted++;
    for (const { name, level, made } of this.plan.slots.values()) {
      const row = levels.get(level)!;
      if (made) row.ready++;
      if (this.plan.drawn.has(name)) row.drawn++;
      row.bytes += this.plan.budget.held(name);
    }
    return [...levels.values()];
  }

  cache(op: 'clear' | 'stats') {
    return new Promise<CacheStats>((answer) => {
      const done = (stats: CacheStats) => {
        // Not before: until then a job may still store what goes with the rest.
        if (op === 'clear') this.facts?.forget();
        answer(stats);
      };
      const id = this.nextCacheAsk++;
      const worker = this.workers[0]!;
      this.cacheAsks.set(id, { worker, op, done });
      worker.postMessage({ type: 'cache', op, id });
    });
  }
}

const partReport = ({ name, block, blocks, bytes, atMs, shownMs }: NearPart) => ({
  name,
  block,
  blocks,
  bytes,
  atMs,
  shownMs,
});

interface CacheStats {
  tiles: number;
  bytes: number;
}

/** A unit east of the antimeridian as the tiles count it, and a distance the shorter way round. */
const wrapUnit = (ux: number) => ((ux % WORLD) + WORLD) % WORLD;
const nearest = (du: number) => du - Math.round(du / WORLD) * WORLD;

/** The stretches of a tile's meshes that an object made, by its ref. */
function meshesOf(layer: Layer, ref: string) {
  const found: { mesh: Object3D; unit: IdTable['unit']; ranges: ReturnType<typeof rangeOf> }[] = [];
  layer.group.traverseVisible((mesh) => {
    const table = idsOf(mesh);
    const ranges = table ? rangeOf(table, ref) : [];
    if (table && ranges.length) found.push({ mesh, unit: table.unit, ranges });
  });
  return found;
}
