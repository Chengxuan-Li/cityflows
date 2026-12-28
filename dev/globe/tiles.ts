// Prototype (not for main): the tiles round the camera. Asks the workers for them nearest first,
// places each in the session's frame, hands its buffers to the GPU and drops what falls behind.
// Which tiles: select.ts. In what order: queue.ts. What is drawn: tile-layer.ts, detail-layer.ts.
import { Group, type Object3D } from 'three';
import type { Element } from '../../src/render3d/style-looks';
import { EXTENT, tileFrame, tileKey, type TileFrame, type TileId } from './overture';
import { regionTouches, sheetKey, type Sheets } from './sheets';
import { cacheHas, cacheKey } from './cache';
import { Fetcher } from './fetcher';
import type { Density, DetailLayer } from './detail';
import { DetailLayers } from './detail-layer';
import type { PackedLayer } from './pack';
import { Queue, workOf } from './queue';
import { SceneFrame } from './scene-frame';
import { byDistance, select } from './select';
import { GROUND_N, TileLayers, type Layer, type TileResult } from './tile-layer';
import type { BuildJob, DetailJob, DetailTimes } from './worker';

export interface Settings {
  release: string;
  /** Tiles each way round the camera's tile drawn in full; one more ring is drawn plain. */
  near: number;
  far: number;
  useCache: boolean;
  workers: number;
  /** How many of the tiles nearest the camera's target get the near detail (detail.ts): streets,
   * the graded ground, trees and the rest. 0: none. */
  detail: number;
  /** The layers of it that are built. */
  layers: DetailLayer[];
  /** Cells of its terrain grid along a tile's side. */
  cells: number;
  /** Satellite land cover under it, where OSM maps nothing. */
  landCover: boolean;
  /** The model city's lobed crowns, or the plain kits'. */
  crowns: 'model' | 'kit';
}

interface Slot {
  tile: TileId;
  frame: TileFrame;
  detail: 'near' | 'far';
  /** What is drawn. */
  layer?: Layer;
  /** What was drawn before the last rule change, for the before-and-after view. */
  before?: Layer;
  job?: number;
  state: 'queued' | 'building' | 'first' | 'complete' | 'failed';
  /** When the tile was asked for, on the page's clock. */
  asked: number;
  firstAt?: number;
  completeAt?: number;
  error?: string;
}

export class Tiles {
  readonly root = new Group();
  readonly beforeRoot = new Group();
  /** What each mesh is drawn as in the app's drawn styles (style-pass.ts `StyleParts`). */
  readonly parts = new Map<Object3D, Element>();
  private readonly slots = new Map<string, Slot>();
  private readonly queue = new Queue<Worker>();
  private readonly jobs = new Map<number, Slot>();
  private readonly detailJobs = new Map<number, { slot: Slot; layer: Layer }>();
  private readonly layers = new TileLayers(this.parts);
  private readonly details = new DetailLayers(this.parts);
  /** The layers of the near detail that are shown. */
  readonly shown = this.details.shown;
  onDensity: () => void = () => {};
  readonly fetcher: Fetcher;
  private readonly scene = new SceneFrame();
  private centre: TileId = { z: 14, x: 0, y: 0 };
  /** The camera's target in units, and the rings round it, as of the last `moveTo`. */
  private view = { ux: 0, uy: 0, near: 0, far: 0 };
  /** False until a place is chosen: nothing is asked for before. */
  private entered = false;
  /** The page's clock when the place was entered or the rules last changed. */
  epoch = performance.now();
  /** Fires whenever a tile arrives or changes. */
  onChange: () => void = () => {};
  /** After a rule change: buildings whose drawing changed, tiles rebuilt, tiles left alone. */
  lastChange?: { buildings: number; tiles: number; kept: number; startedAt: number; ms?: number };

  constructor(
    public sheets: Sheets,
    readonly settings: Settings,
  ) {
    this.fetcher = new Fetcher(settings.release);
    for (let i = 0; i < settings.workers; i++) {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event) => this.received(worker, event.data);
      this.queue.workers.push(worker);
    }
  }

  /** The built density under the detail tiles, one grid for the style pass's lawns. */
  get density() {
    return this.details.density;
  }

  /** Starts a session at a place: the origin of the scene's frame. */
  enter(lon: number, lat: number) {
    for (const key of [...this.slots.keys()]) this.drop(key);
    this.scene.anchor(lon, lat);
    this.epoch = performance.now();
    this.lastChange = undefined;
    this.entered = true;
    this.moveTo(0, 0);
  }

  /** The scene's x and z of a unit. */
  toScene(ux: number, uy: number) {
    return this.scene.toScene(ux, uy);
  }
  toUnit(x: number, z: number): [number, number] {
    return this.scene.toUnit(x, z);
  }

  /** Asks for the tiles round a point of the scene and drops those far from it. */
  moveTo(x: number, z: number) {
    if (!this.entered) return;
    const [ux, uy] = this.toUnit(x, z);
    const centre = { z: 14, x: Math.floor(ux / EXTENT), y: Math.floor(uy / EXTENT) };
    this.centre = centre;
    const { near, far } = this.settings;
    for (const [key, slot] of this.slots) {
      const distance = Math.max(Math.abs(slot.tile.x - centre.x), Math.abs(slot.tile.y - centre.y));
      if (distance > far + 1) this.drop(key);
      // The near detail stays while the tile is near, and goes when it is not.
      else if (distance > near && slot.layer?.detail) this.details.drop(slot.layer);
    }
    this.view = { ux, uy, near, far };
    this.trimDetail();
    for (const { tile, level } of this.wanted()) {
      if (level === 'N') continue; // Asked for when a worker is free (`pump`).
      const detail = level === 'L1' ? 'near' : 'far';
      const key = tileKey(tile);
      const slot = this.slots.get(key);
      if (!slot) {
        // A near tile is asked for now, unless it is in the cache and needs nothing from the
        // network. A far tile is asked for when a worker starts on it, so that it does not take
        // bandwidth from the first view.
        const texturePx = detail === 'near' ? 2048 : 1024;
        const { release, useCache } = this.settings;
        if (detail === 'far') {
          // Nothing yet.
        } else if (!useCache) this.fetcher.prefetch(tile);
        else
          void cacheHas(
            cacheKey(release, tile, detail, texturePx, sheetKey(this.sheets, tile)),
          ).then((has) => {
            if (!has) this.fetcher.prefetch(tile);
          });
        this.slots.set(key, {
          tile,
          frame: tileFrame(tile),
          detail,
          state: 'queued',
          asked: performance.now(),
        });
      } else if (slot.detail !== detail && detail === 'near') {
        // A plain tile that came near is built again in full; what is drawn stays until then.
        slot.detail = detail;
        if (slot.state !== 'building') slot.state = 'queued';
        slot.asked = performance.now();
        slot.firstAt = slot.completeAt = undefined;
      }
    }
    this.pump();
  }

  /** New rules: the tiles whose key changed are built again; the others stay as they are. */
  setSheets(sheets: Sheets) {
    const previous = this.sheets;
    this.sheets = sheets;
    this.epoch = performance.now();
    let tiles = 0,
      kept = 0;
    for (const slot of this.slots.values()) {
      if (sheetKey(previous, slot.tile) === sheetKey(sheets, slot.tile)) {
        kept++;
        continue;
      }
      tiles++;
      if (slot.before) this.dispose(slot.before);
      slot.before = slot.layer;
      if (slot.before) {
        this.root.remove(slot.before.group);
        this.beforeRoot.add(slot.before.group);
      }
      slot.layer = undefined;
      slot.state = 'queued';
      slot.job = undefined;
      slot.asked = performance.now();
      slot.firstAt = slot.completeAt = undefined;
    }
    this.lastChange = { buildings: 0, tiles, kept, startedAt: this.epoch };
    this.pump();
    this.onChange();
  }

  /** What the view wants (select.ts), given the tiles that are held. */
  private wanted() {
    const full = [...this.slots.values()].filter((slot) => slot.detail === 'near');
    return select({
      ...this.view,
      detail: this.settings.detail,
      full: full.map((slot) => slot.tile),
    });
  }

  /** The tiles that get the near detail: the nearest to the camera's target. */
  private detailWanted() {
    return this.wanted().flatMap(({ tile, level }) => {
      const slot = level === 'N' ? this.slots.get(tileKey(tile)) : undefined;
      return slot?.detail === 'near' ? [slot] : [];
    });
  }

  /** Lets go of the near detail of tiles that fell behind: those wanted keep theirs, and two
   * more, so that a camera that moves back and forth does not build a tile twice. */
  private trimDetail() {
    const keep = this.settings.detail ? this.settings.detail + 2 : 0;
    const held = [...this.slots.values()].filter((slot) => slot.layer?.detail);
    byDistance(held, this.view.ux, this.view.uy)
      .slice(keep)
      .forEach((slot) => this.details.drop(slot.layer!));
  }

  /** How many tiles get the near detail, from now on. */
  setDetail(count: number) {
    this.settings.detail = count;
    for (const slot of this.slots.values())
      if (slot.layer?.detailState === 'failed') slot.layer.detailState = undefined;
    this.trimDetail();
    if (count === 0)
      for (const slot of this.slots.values()) if (slot.layer?.detail) this.details.drop(slot.layer);
    this.pump();
    this.onChange();
  }

  private pump() {
    const work = workOf([...this.slots.values()], this.centre, () => this.detailWanted());
    this.queue.pump(work, (worker, id, { type, slot }) => {
      if (type === 'detail') {
        const layer = slot.layer!;
        layer.detailState = 'building';
        layer.detailAsked = performance.now();
        this.detailJobs.set(id, { slot, layer });
        const job: DetailJob = {
          type: 'detail',
          id,
          tile: slot.tile,
          sheets: this.sheets,
          layers: this.settings.layers,
          cells: this.settings.cells,
          landCover: this.settings.landCover,
          crowns: this.settings.crowns,
        };
        worker.postMessage(job);
        return;
      }
      slot.state = 'building';
      slot.job = id;
      this.jobs.set(id, slot);
      const job: BuildJob = {
        type: 'build',
        id,
        tile: slot.tile,
        detail: slot.detail,
        sheets: this.sheets,
        release: this.settings.release,
        useCache: this.settings.useCache,
        texturePx: slot.detail === 'near' ? 2048 : 1024,
      };
      worker.postMessage(job);
    });
  }

  private received(
    worker: Worker,
    message: TileResult & {
      type: 'first' | 'complete' | 'error' | 'cache' | 'need' | 'detail';
      id: number;
      layer?: PackedLayer;
      offset?: { x: number; y: number };
      density?: Density;
      theme?: string;
      tile?: TileId;
      trees?: Float32Array;
      message?: string;
    },
  ) {
    if (message.type === 'cache') return;
    // A worker's own requests ('need') count ids of their own: only a result ends a detail job.
    const detailed =
      message.type === 'detail' || message.type === 'error'
        ? this.detailJobs.get(message.id)
        : undefined;
    if (detailed) {
      this.detailJobs.delete(message.id);
      this.queue.done(worker, message.id);
      const { slot, layer } = detailed;
      const current = this.slots.get(tileKey(slot.tile)) === slot && slot.layer === layer;
      const stats = message.stats as unknown as DetailTimes | undefined;
      if (message.type === 'detail' && current && message.layer && stats) {
        this.details.attach(layer, message.layer, message.offset!, stats, message.density);
        layer.detailState = undefined;
      } else if (current) {
        layer.detailState = 'failed';
        layer.detailError =
          message.message ?? stats?.errors.join('; ') ?? 'no detail for this tile';
        if (stats) layer.detailStats = stats;
        console.error('detail', tileKey(slot.tile), layer.detailError);
      }
      this.pump();
      this.onChange();
      return;
    }
    if (message.type === 'need') {
      // A worker asks for a tile of an archive: a copy, since other workers may ask for it too.
      void this.fetcher
        .get(message.theme!, message.tile!)
        .catch(() => undefined)
        .then((data) => {
          const copy = data?.slice(0);
          worker.postMessage({ type: 'have', id: message.id, data: copy }, copy ? [copy] : []);
        });
      return;
    }
    const slot = this.jobs.get(message.id);
    const finished = message.type !== 'first';
    if (finished) {
      this.jobs.delete(message.id);
      this.queue.done(worker, message.id);
    }
    // A tile dropped or asked for again while it was being built: its result is not used.
    if (!slot || slot.job !== message.id) {
      message.bitmap?.close();
      if (finished) this.pump();
      return;
    }
    if (message.type === 'error') {
      slot.state = 'failed';
      slot.error = message.message;
      console.error('tile', tileKey(slot.tile), message.message);
    } else if (message.type === 'first') {
      const previous = slot.layer;
      slot.layer = this.layers.make(
        message,
        this.scene.place(slot.frame),
        Boolean(slot.before),
        sheetKey(this.sheets, slot.tile),
      );
      this.root.add(slot.layer.group);
      if (previous) this.dispose(previous);
      slot.state = 'first';
      slot.firstAt = performance.now();
      if (this.lastChange && slot.before && slot.layer) {
        const was = new Map(slot.before.picks.map((pick) => [pick.ref, pick.drawn]));
        for (const pick of slot.layer.picks)
          if (was.get(pick.ref) !== pick.drawn) this.lastChange.buildings++;
      }
    } else if (slot.layer) {
      if (message.bitmap) this.layers.setTexture(slot.layer, message.bitmap);
      if (message.trees) this.layers.plant(slot.layer, message.trees);
      slot.layer.stats = message.stats;
      slot.state = 'complete';
      slot.completeAt = performance.now();
    }
    if (this.lastChange && !this.lastChange.ms && this.pending().first === 0)
      this.lastChange.ms = performance.now() - this.lastChange.startedAt;
    if (finished) this.pump();
    this.onChange();
  }

  /** Shows or hides a layer of the near detail in every tile. */
  show(name: DetailLayer, on: boolean) {
    if (on) this.shown.add(name);
    else this.shown.delete(name);
    for (const slot of this.slots.values())
      for (const layer of [slot.layer, slot.before]) if (layer) this.details.apply(layer);
    this.onChange();
  }

  /** Called once a frame: work that waits for several tiles to settle. */
  tick() {
    const layers = () => [...this.slots.values()].flatMap((slot) => slot.layer ?? []);
    if (this.details.refresh(layers)) this.onDensity();
  }

  private dispose(layer: Layer) {
    this.details.drop(layer);
    this.layers.dispose(layer);
  }

  private drop(key: string) {
    const slot = this.slots.get(key);
    if (!slot) return;
    if (slot.layer) this.dispose(slot.layer);
    if (slot.before) this.dispose(slot.before);
    this.slots.delete(key);
  }

  /** Forgets the "before" state of the last rule change. */
  clearBefore() {
    for (const slot of this.slots.values()) {
      if (slot.before) this.dispose(slot.before);
      slot.before = undefined;
      if (slot.layer) slot.layer.group.userData.replaces = false;
    }
  }

  get hasBefore() {
    return [...this.slots.values()].some((slot) => slot.before);
  }

  /** Tiles still to show their first view, and still to complete. */
  pending() {
    let first = 0,
      complete = 0;
    for (const slot of this.slots.values()) {
      if (slot.state === 'queued' || slot.state === 'building') first++;
      if (slot.state !== 'complete' && slot.state !== 'failed') complete++;
    }
    return { first, complete };
  }

  /** The ground's height at a point of the scene, from the tile that holds it. */
  groundAt(x: number, z: number): number | undefined {
    const [ux, uy] = this.toUnit(x, z);
    const slot = this.slots.get(`14/${Math.floor(ux / EXTENT)}/${Math.floor(uy / EXTENT)}`);
    const heights = (slot?.layer ?? slot?.before)?.heights;
    if (!slot || !heights) return undefined;
    const fx = ((ux - slot.tile.x * EXTENT) / EXTENT) * (GROUND_N - 1),
      fy = ((uy - slot.tile.y * EXTENT) / EXTENT) * (GROUND_N - 1);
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

  /** The building a ray meets first: stepped along the ray, 2 m at a time. */
  pick(
    origin: { x: number; y: number; z: number },
    direction: { x: number; y: number; z: number },
  ) {
    for (let t = 5; t < 6000; t += 2) {
      const x = origin.x + direction.x * t,
        y = origin.y + direction.y * t,
        z = origin.z + direction.z * t;
      const ground = this.groundAt(x, z);
      if (ground === undefined) continue;
      if (y < ground - 1) return undefined;
      if (y > ground + 400) continue;
      const [ux, uy] = this.toUnit(x, z);
      const home = { x: Math.floor(ux / EXTENT), y: Math.floor(uy / EXTENT) };
      // A building may be drawn by the tile next door.
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const slot = this.slots.get(`14/${home.x + dx}/${home.y + dy}`);
          if (!slot?.layer) continue;
          const lx = (ux - slot.frame.cx) * slot.frame.mPerUnit,
            ly = (uy - slot.frame.cy) * slot.frame.mPerUnit;
          for (const pick of slot.layer.picks) {
            if (lx < pick.box[0] || ly < pick.box[1] || lx > pick.box[2] || ly > pick.box[3])
              continue;
            if (y > ground + pick.topM + 3) continue;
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
            if (inside) return { pick, tile: slot.tile, at: { x, y, z } };
          }
        }
    }
    return undefined;
  }

  /** What the page and the measurements read. */
  report() {
    const tiles = [...this.slots.values()].map((slot) => ({
      tile: tileKey(slot.tile),
      detail: slot.detail,
      state: slot.state,
      distance: Math.max(
        Math.abs(slot.tile.x - this.centre.x),
        Math.abs(slot.tile.y - this.centre.y),
      ),
      firstAt: slot.firstAt === undefined ? undefined : slot.firstAt - this.epoch,
      completeAt: slot.completeAt === undefined ? undefined : slot.completeAt - this.epoch,
      touched: regionTouches(this.sheets.region, slot.tile),
      stats: slot.layer?.stats,
      error: slot.error,
      detailState: slot.layer?.detail ? 'done' : slot.layer?.detailState,
      detailStats: slot.layer?.detail?.stats ?? slot.layer?.detailStats,
      detailUnpackMs: slot.layer?.detail?.unpackMs,
      detailDoneMs: slot.layer?.detail?.doneMs,
      detailError: slot.layer?.detailError,
    }));
    const wanted = this.detailWanted();
    const done = (
      which: 'firstAt' | 'completeAt',
      filter: (t: (typeof tiles)[number]) => boolean,
    ) => {
      const set = tiles.filter(filter);
      return set.length && set.every((t) => t[which] !== undefined || t.state === 'failed')
        ? Math.max(0, ...set.map((t) => t[which] ?? 0))
        : undefined;
    };
    return {
      centre: tileKey(this.centre),
      /** The page's clock at the moment the times below count from. */
      epochMs: this.epoch,
      tiles,
      /** Milliseconds from entering (or from the rule change) to the tile under the camera, to
       * every near tile, and to everything. */
      firstViewCentreMs: done('firstAt', (t) => t.distance === 0),
      firstViewNearMs: done('firstAt', (t) => t.detail === 'near'),
      completeNearMs: done('completeAt', (t) => t.detail === 'near'),
      completeAllMs: done('completeAt', () => true),
      pending: this.pending(),
      /** Tiles whose near detail is still to come. */
      detailPending: wanted.filter(
        (slot) => !slot.layer?.detail && slot.layer?.detailState !== 'failed',
      ).length,
      detailWanted: wanted.length,
      lastChange: this.lastChange,
    };
  }

  cache(op: 'clear' | 'stats') {
    return new Promise<{ tiles: number; bytes: number }>((resolve) => {
      const worker = this.queue.workers[0]!;
      const id = this.queue.nextId();
      const listen = (event: MessageEvent) => {
        if (event.data?.type !== 'cache' || event.data.id !== id) return;
        worker.removeEventListener('message', listen);
        resolve(event.data.stats);
      };
      worker.addEventListener('message', listen);
      worker.postMessage({ type: 'cache', op, id });
    });
  }
}
