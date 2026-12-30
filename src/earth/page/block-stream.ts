/** Which tiles of blocks are there: the coarse ones in view, nearest the middle first, from the zoom at
 * which they begin; near the ground those of single houses, where no buildings stand yet; and those
 * seen before, up to a number, so that who comes back finds them. */
import type { Camera, TileId } from '../contract';
import type { Blocks } from '../build/blocks';
import { coarseInView, coarseKey, tilesInView, type CoarseId } from './footprint';
import { BLOCKS_FROM, BLOCKS_Z, FAR_FROM, FAR_Z, HOUSES_FROM, HOUSES_Z } from './handover';

const FETCHES = 4;
/** In one view, and kept in all: of the coarse a town's is 0.2 to 3 MB, of the others up to 8. */
const MOST = { far: 12, coarse: 20, houses: 12 };
const KEPT = { far: 24, coarse: 32, houses: 16 };
/** The coarsest are asked for a little before they are seen. */
const FAR_SOON = 0.4;
/** After a failure a tile is left alone this long, ms; after so many it is given up. A tile that nobody
 * has is asked for again a good while later: the archive may have been out of reach. */
const REST_MS = 5000;
const NONE_MS = 30_000;
const TRIES = 3;

interface Options {
  /** Nothing where nobody has the tile. */
  fetch(tile: CoarseId, signal: AbortSignal): Promise<Blocks | undefined>;
  add(tile: CoarseId, blocks: Blocks): void;
  remove(tile: CoarseId): void;
  /** The zoom from which they are asked for: a slow link has other things to do before. */
  from?: () => number;
  /** Whether there are coarser ones, for the views further out. */
  far?: boolean;
  /** Whether a tile's own buildings stand already. */
  stands?: (tile: TileId) => boolean;
}

export class BlockStream {
  private wanted: CoarseId[] = [];
  /** In the order they were last seen. */
  private readonly there = new Map<string, CoarseId>();
  private readonly fetching = new Map<string, AbortController>();
  private readonly failed = new Map<string, { until: number; times: number }>();

  constructor(private readonly options: Options) {}

  /** `soon`: where the camera will be in a moment. `farAlone`: the coarsest, and no others yet. */
  setView(camera: Camera, soon = camera, farAlone = false) {
    const from = farAlone ? Infinity : (this.options.from?.() ?? BLOCKS_FROM);
    const views = [camera, soon].filter(({ zoom }) => zoom >= from);
    const { stands = () => false, far: hasFar } = this.options;
    const far = [camera, soon]
      .filter(({ zoom }) => hasFar && zoom >= FAR_FROM - FAR_SOON && zoom < HOUSES_FROM)
      .flatMap((view) => coarseInView(view, FAR_Z).slice(0, MOST.far));
    const near = views.flatMap((view) =>
      tilesInView({ ...view, minZoom: HOUSES_FROM })
        .filter((tile) => !stands(tile))
        .slice(0, MOST.houses),
    );
    const coarse = views.flatMap((view) => coarseInView(view, BLOCKS_Z).slice(0, MOST.coarse));
    const found = new Map<string, CoarseId>(
      [...far.slice(0, 1), ...coarse.slice(0, 1), ...near, ...far, ...coarse].map((tile) => [
        coarseKey(tile),
        tile,
      ]),
    );
    this.wanted = [...found.values()];
    for (const [key, stop] of this.fetching)
      if (!found.has(key)) {
        stop.abort();
        this.fetching.delete(key);
      }
    for (const [key, tile] of found) if (this.there.delete(key)) this.there.set(key, tile);
    for (const [z, most] of [
      [FAR_Z, KEPT.far],
      [BLOCKS_Z, KEPT.coarse],
      [HOUSES_Z, KEPT.houses],
    ] as const) {
      const its = [...this.there].filter(([, tile]) => tile.z === z);
      for (const [key, tile] of its.slice(0, Math.max(0, its.length - most)))
        if (!found.has(key)) this.drop(tile);
    }
    this.work();
  }

  /** Nobody looks at the blocks: asks for no more. */
  rest() {
    this.wanted = [];
    for (const stop of this.fetching.values()) stop.abort();
    this.fetching.clear();
  }

  /** Nobody needs a tile any more. */
  drop(tile: CoarseId) {
    if (this.there.delete(coarseKey(tile))) this.options.remove(tile);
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
      if (blocks) {
        this.there.set(key, tile);
        this.options.add(tile, blocks);
      } else this.failed.set(key, { times: 0, until: performance.now() + NONE_MS });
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
