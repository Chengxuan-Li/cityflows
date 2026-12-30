/** The tiles of the plain town (plain.ts): asked of a few workers, the most wanted first, and kept for
 * the scenes that draw them (around.ts). */
import { tileKey, type Rules, type TileId } from '../contract';
import type { PlainTile } from './plain';
import type { PlainReply, PlainRequest } from './plain.worker';

/** The meshes of the tiles may hold so much, bytes; the least wanted are dropped first. */
const MAX_BYTES = 600e6;

export interface Standing {
  made: PlainTile;
  frame: { lon: number; lat: number };
}
export interface Drawing {
  add(key: string, standing: Standing): void;
  remove(key: string): void;
}

interface PoolWorker {
  worker: Worker;
  busy?: string;
}

export class Outskirts {
  readonly tiles = new Map<string, Standing & { version: string }>();
  /** What each tile took to read, to build and to place in the scenes, ms, and when it stood; and those
   * that failed. */
  readonly built: [read: number, build: number, placed: number, at: number][] = [];
  readonly failed = new Map<string, string>();
  /** Told as a tile stands or has failed. */
  onChange: (() => void) | undefined;
  private readonly pool: PoolWorker[] = [];
  private readonly drawings = new Set<Drawing>();
  private wanted: TileId[] = [];
  private rules: Rules | undefined;

  constructor(workers: number) {
    // Their script is loaded with the page, not once the first tile is wanted.
    for (let i = 0; i < workers; i++) this.pool.push(this.start());
  }

  /** The tiles to have, the most wanted first, under the visitor's rules or else each under its
   * region's. A tile built under other rules stands until the new one is there. */
  want(tiles: TileId[], rules?: Rules) {
    if (rules?.version !== this.rules?.version) this.failed.clear();
    this.wanted = tiles;
    this.rules = rules;
    this.next();
  }

  /** Whether a tile stands under the rules of now, or will not. */
  settled(tile: TileId) {
    const key = tileKey(tile);
    return this.isNow(key) || this.failed.has(key);
  }

  /** Draws the tiles there are and that come. */
  use(drawing: Drawing) {
    if (this.drawings.has(drawing)) return;
    this.drawings.add(drawing);
    for (const [key, standing] of this.tiles) drawing.add(key, standing);
  }
  leave(drawing: Drawing) {
    if (this.drawings.delete(drawing)) for (const key of this.tiles.keys()) drawing.remove(key);
  }

  report = () => ({
    tiles: this.tiles.size,
    wanted: this.wanted.length,
    failed: Object.fromEntries(this.failed),
    MB: Math.round([...this.tiles.values()].reduce((sum, { made }) => sum + made.bytes, 0) / 1e6),
    ms: this.built,
  });

  private isNow = (key: string) => this.tiles.get(key)?.version === (this.rules?.version ?? '');

  private next() {
    const order = new Map(this.wanted.map((tile, i) => [tileKey(tile), i]));
    const kept = [...this.tiles].sort(
      ([a], [b]) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity),
    );
    let bytes = 0;
    for (const [key, { made }] of kept) {
      bytes += made.bytes;
      if (bytes > MAX_BYTES) this.drop(key);
    }
    // Those not there yet are further off still than the one that passed the limit.
    if (bytes > MAX_BYTES) return;
    for (const tile of this.wanted) {
      const key = tileKey(tile);
      if (this.settled(tile) || this.pool.some(({ busy }) => busy === key)) continue;
      const free = this.pool.find(({ busy }) => !busy);
      if (!free) return;
      free.busy = key;
      const request: PlainRequest = { tile, ...(this.rules && { rules: this.rules }) };
      free.worker.postMessage(request);
    }
  }

  private start() {
    const worker = new Worker(new URL('./plain.worker.ts', import.meta.url), { type: 'module' });
    const mine: PoolWorker = { worker };
    const done = () => {
      delete mine.busy;
      this.next();
      this.onChange?.();
    };
    worker.addEventListener('message', ({ data }: MessageEvent<PlainReply>) => {
      if (data.type === 'failed') this.failed.set(tileKey(data.tile), data.error);
      else {
        const start = performance.now();
        this.show(data);
        const now = performance.now();
        this.built.push([...data.ms, Math.round(now - start), Math.round(now)]);
      }
      done();
    });
    worker.addEventListener('error', ({ message }) => {
      if (mine.busy) this.failed.set(mine.busy, message);
      done();
    });
    return mine;
  }

  private show({ made, frame, version }: Extract<PlainReply, { type: 'built' }>) {
    const key = tileKey(made.tile);
    // Built under rules that were changed meanwhile.
    if (version !== (this.rules?.version ?? '')) return;
    if (this.tiles.has(key)) this.drop(key);
    const standing = { made, frame, version };
    this.tiles.set(key, standing);
    for (const drawing of this.drawings) drawing.add(key, standing);
  }

  private drop(key: string) {
    this.tiles.delete(key);
    for (const drawing of this.drawings) drawing.remove(key);
  }
}
