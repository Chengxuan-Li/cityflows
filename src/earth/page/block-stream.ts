/** Which coarse tiles of blocks are there: those in view, nearest the middle first, from the zoom at
 * which they begin; and those seen before, up to a number, so that who comes back finds them. */
import type { Camera } from '../contract';
import type { Blocks } from '../build/blocks';
import { coarseInView, coarseKey, type CoarseId } from './footprint';
import { BLOCKS_FROM, BLOCKS_Z } from './handover';

const FETCHES = 4;
/** In one view, and kept in all: a town's is 0.2 to 1 MB. */
const MOST = 20;
const KEPT = 32;
/** After a failure a tile is left alone this long, ms; after so many it is given up. */
const REST_MS = 5000;
const TRIES = 3;

interface Options {
  fetch(tile: CoarseId, signal: AbortSignal): Promise<Blocks>;
  add(tile: CoarseId, blocks: Blocks): void;
  remove(tile: CoarseId): void;
  /** The zoom from which they are asked for: a slow link has other things to do before. */
  from?: () => number;
}

export class BlockStream {
  private wanted: CoarseId[] = [];
  /** In the order they were last seen. */
  private readonly there = new Map<string, CoarseId>();
  private readonly fetching = new Map<string, AbortController>();
  private readonly failed = new Map<string, { until: number; times: number }>();

  constructor(private readonly options: Options) {}

  /** `soon`: where the camera will be in a moment. */
  setView(camera: Camera, soon = camera) {
    const from = this.options.from?.() ?? BLOCKS_FROM;
    const views = [camera, soon].filter(({ zoom }) => zoom >= from);
    const found = new Map(
      views
        .flatMap((view) => coarseInView(view, BLOCKS_Z).slice(0, MOST))
        .map((tile) => [coarseKey(tile), tile]),
    );
    this.wanted = [...found.values()];
    for (const [key, stop] of this.fetching)
      if (!found.has(key)) {
        stop.abort();
        this.fetching.delete(key);
      }
    for (const [key, tile] of found) if (this.there.delete(key)) this.there.set(key, tile);
    for (const [key, tile] of this.there) {
      if (this.there.size <= KEPT) break;
      if (found.has(key)) break;
      this.there.delete(key);
      this.options.remove(tile);
    }
    this.work();
  }

  private work() {
    for (const tile of this.wanted) {
      if (this.fetching.size >= FETCHES) return;
      const key = coarseKey(tile);
      const until = this.failed.get(key)?.until ?? 0;
      if (this.there.has(key) || this.fetching.has(key) || until > performance.now()) continue;
      void this.fetch(key, tile);
    }
  }

  private async fetch(key: string, tile: CoarseId) {
    const stop = new AbortController();
    this.fetching.set(key, stop);
    try {
      const blocks = await this.options.fetch(tile, stop.signal);
      if (stop.signal.aborted) return;
      this.there.set(key, tile);
      this.options.add(tile, blocks);
    } catch (error) {
      if (stop.signal.aborted) return;
      const times = (this.failed.get(key)?.times ?? 0) + 1;
      this.failed.set(key, {
        times,
        until: times < TRIES ? performance.now() + REST_MS : Infinity,
      });
      console.warn('blocks', key, error);
    }
    this.fetching.delete(key);
    this.work();
  }
}
