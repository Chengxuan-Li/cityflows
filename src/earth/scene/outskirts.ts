/** The tiles of the plain town (plain.ts): asked of a few workers, the most wanted first, and kept for
 * the scenes that draw them (around.ts). */
import type { VisualSettings } from '../../render/lighting';
import { tileKey, type Rules, type TileId } from '../contract';
import type { Place } from '../places/types';
import { treesKey } from './light';
import type { PlainTile } from './plain';
import type { PlainReply, PlainRequest } from './plain.worker';

/** A tile that fails is asked for so often in all, then again only as the visitor comes back to it. */
const TRIES = 2;
/** The nearest tiles stand whatever they hold: without them there is no town. */
const LEAST = 4;

export interface Standing {
  made: PlainTile;
  frame: { lon: number; lat: number };
}
export interface Drawing {
  add(key: string, standing: Standing): void;
  remove(key: string): void;
}

interface PoolWorker {
  worker?: Worker;
  busy?: string;
}

export class Outskirts {
  readonly tiles = new Map<string, Standing & { version: string; fine: boolean }>();
  /** What each tile took to read, to build and to place in the scenes, ms, and when it stood; and those
   * that failed. */
  readonly built: [read: number, build: number, placed: number, at: number][] = [];
  readonly failed = new Map<string, string>();
  /** Why no tile will ever come: the workers' script cannot run here. */
  broken: string | undefined;
  /** Told as a tile stands or has failed. */
  onChange: (() => void) | undefined;
  private readonly pool: PoolWorker[] = [];
  private readonly drawings = new Set<Drawing>();
  private readonly tries = new Map<string, number>();
  private wanted: TileId[] = [];
  private rules: Rules | undefined;
  private place: PlainRequest['place'];
  private look: VisualSettings | undefined;
  private fine: ReadonlySet<string> = new Set();
  /** The rules and the look of the trees the tiles are wanted with. */
  private version = '';
  /** Workers that ended one after the other, with no answer between. */
  private ended = 0;
  /** The wanted tiles fill the room there is. */
  private crowded = false;

  constructor(
    workers: number,
    /** What the tiles' meshes may hold, bytes; the least wanted are dropped first. */
    private readonly room: () => number,
    /** The ground has its heights. */
    private readonly terrain = false,
    /** What is said of places with ground in a tile (../places); undefined where nothing is. */
    private readonly placesIn: (tile: TileId) => Promise<Place[]> | undefined = () => undefined,
  ) {
    // Their script is loaded with the page, not once the first tile is wanted.
    for (let i = 0; i < workers; i++) this.start((this.pool[i] = {}));
  }

  /** The tiles to have, the most wanted first, under the visitor's rules or else each under its
   * region's, their trees in the look of the settings; those in `fine` with what stands on the roofs,
   * which is as much again to hold. A tile built under other rules stands until the
   * new one is there. */
  want(
    tiles: TileId[],
    rules?: Rules,
    place?: PlainRequest['place'],
    look: VisualSettings | undefined = this.look,
    fine: readonly TileId[] = [],
  ) {
    const keys = new Set(tiles.map(tileKey));
    const version = `${rules?.version ?? ''} ${look ? treesKey(look) : ''}`;
    const other = version !== this.version;
    for (const key of this.tries.keys())
      if (other || !keys.has(key)) {
        this.tries.delete(key);
        this.failed.delete(key);
      }
    const before = this.wanted.map(tileKey);
    if (other || before.length !== keys.size || !before.every((key) => keys.has(key)))
      this.crowded = false;
    this.wanted = tiles;
    this.rules = rules;
    this.place = place;
    this.look = look;
    this.fine = new Set(fine.map(tileKey));
    this.version = version;
    this.next();
  }

  /** Asks again for those that failed. */
  retry() {
    this.tries.clear();
    this.failed.clear();
    this.next();
  }

  /** Lets everything go, what is being built too. */
  clear() {
    this.wanted = [];
    this.tries.clear();
    this.failed.clear();
    for (const slot of this.pool) if (slot.busy) this.start(slot);
    for (const key of [...this.tiles.keys()]) this.drop(key);
  }
  close() {
    this.onChange = undefined;
    this.clear();
    for (const slot of this.pool.splice(0)) slot.worker?.terminate();
  }

  /** Whether a tile stands under the rules of now, or will not. */
  settled(tile: TileId) {
    return this.stands(tile) || this.failed.has(tileKey(tile));
  }
  stands = (tile: TileId) => this.tiles.get(tileKey(tile))?.version === this.version;

  /** Draws the tiles there are and that come. */
  use(drawing: Drawing) {
    if (this.drawings.has(drawing)) return;
    this.drawings.add(drawing);
    for (const [key, standing] of this.tiles) drawing.add(key, standing);
  }
  leave(drawing: Drawing) {
    if (this.drawings.delete(drawing)) for (const key of this.tiles.keys()) drawing.remove(key);
  }

  /** Nothing is being built: what stands is all there will be of what is wanted. */
  get resting() {
    return !this.pool.some(({ busy }) => busy);
  }

  get bytes() {
    return [...this.tiles.values()].reduce((sum, { made }) => sum + made.bytes, 0);
  }

  report = () => ({
    tiles: this.tiles.size,
    wanted: this.wanted.length,
    failed: Object.fromEntries(this.failed),
    MB: Math.round(this.bytes / 1e6),
    ms: this.built,
  });

  private next() {
    if (this.broken) return;
    const order = new Map(this.wanted.map((tile, i) => [tileKey(tile), i]));
    const rank = (key: string) => order.get(key) ?? Infinity;
    const room = this.room();
    let bytes = 0;
    for (const [key, { made }] of [...this.tiles].sort(([a], [b]) => rank(a) - rank(b))) {
      bytes += made.bytes;
      if (bytes <= room || rank(key) < LEAST) continue;
      this.drop(key);
      // Those not there yet are further off still.
      this.crowded ||= order.has(key);
    }
    for (const [i, tile] of this.wanted.entries()) {
      if (this.crowded && i >= LEAST) return;
      const key = tileKey(tile);
      if (
        this.failed.has(key) ||
        (this.stands(tile) && this.enough(key)) ||
        this.pool.some(({ busy }) => busy === key)
      )
        continue;
      const free = this.pool.find(({ busy }) => !busy);
      if (!free) return;
      free.busy = key;
      const { version, rules, place, look } = this;
      const request: PlainRequest = {
        ...{ tile, version, fine: this.fine.has(key) },
        ...(rules && { rules }),
        ...(place && { place }),
        ...(look && { look }),
        ...(this.terrain && { terrain: true }),
      };
      const places = this.placesIn(tile);
      if (!places) {
        free.worker!.postMessage(request);
        continue;
      }
      const { worker } = free;
      void places.then((list) => {
        if (free.worker === worker && free.busy === key)
          worker!.postMessage({ ...request, places: list } satisfies PlainRequest);
      });
    }
  }

  /** Gives a place in the pool a new worker. */
  private start(slot: PoolWorker) {
    slot.worker?.terminate();
    delete slot.busy;
    const worker = new Worker(new URL('./plain.worker.ts', import.meta.url), { type: 'module' });
    slot.worker = worker;
    const mine = () => slot.worker === worker;
    worker.addEventListener('message', ({ data }: MessageEvent<PlainReply>) => {
      if (!mine()) return;
      this.ended = 0;
      const key = slot.busy;
      delete slot.busy;
      if (data.type === 'failed') this.fail(key, data.error);
      else {
        const start = performance.now();
        this.show(data);
        const now = performance.now();
        this.built.push([...data.ms, Math.round(now - start), Math.round(now)]);
      }
      this.next();
      this.onChange?.();
    });
    // One that cannot run says so here, often before it has a tile, and never answers again.
    const end = (why: string) => {
      if (!mine()) return;
      this.fail(slot.busy, why);
      // Each has had a second one.
      if (++this.ended >= 2 * this.pool.length) this.broken = why;
      else this.start(slot);
      this.next();
      this.onChange?.();
    };
    worker.addEventListener('error', ({ message }) => end(message || 'A worker failed'));
    worker.addEventListener('messageerror', () => end('An answer could not be read'));
  }

  private fail(key: string | undefined, why: string) {
    if (!key) return;
    const tries = (this.tries.get(key) ?? 0) + 1;
    this.tries.set(key, tries);
    if (tries >= TRIES) this.failed.set(key, why);
  }

  private enough = (key: string) => this.tiles.get(key)!.fine || !this.fine.has(key);

  private show({ made, frame, version, fine }: Extract<PlainReply, { type: 'built' }>) {
    const key = tileKey(made.tile);
    // Built under rules, or in a look, that were changed meanwhile.
    if (version !== this.version) return;
    if (this.tiles.has(key)) this.drop(key);
    const standing = { made, frame, version, fine };
    this.tiles.set(key, standing);
    for (const drawing of this.drawings) drawing.add(key, standing);
  }

  private drop(key: string) {
    this.tiles.delete(key);
    for (const drawing of this.drawings) drawing.remove(key);
  }
}
