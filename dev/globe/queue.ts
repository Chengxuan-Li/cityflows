// Prototype (not for main): the order in which wanted work is handed to the workers. Knows
// nothing of three.js, nor of what a job is made of.
import type { TileId } from './overture';

/** What the order reads of a tile that is held. */
export interface Waiting {
  tile: TileId;
  detail: 'near' | 'far';
  state: 'queued' | 'building' | 'first' | 'complete' | 'failed';
  layer?: { detail?: unknown; detailState?: 'queued' | 'building' | 'failed' };
}

export interface Work<T> {
  /** `build`: the tile's own view. `detail`: its near detail. */
  type: 'build' | 'detail';
  slot: T;
}

/** Tiles between a tile and the one under the camera; the plain ones wait for those in full. */
export function rank(slot: Waiting, centre: TileId) {
  const distance = Math.max(Math.abs(slot.tile.x - centre.x), Math.abs(slot.tile.y - centre.y));
  return distance + (slot.detail === 'far' ? 10 : 0);
}

/** The work that waits, first to last. `detailWanted` gives the tiles that are to have the near
 * detail, the nearest first. */
export function workOf<T extends Waiting>(
  slots: readonly T[],
  centre: TileId,
  detailWanted: () => readonly T[],
): Work<T>[] {
  const queued = slots
    .filter((slot) => slot.state === 'queued')
    .sort((a, b) => rank(a, centre) - rank(b, centre));
  // The near detail waits for every tile's own view.
  if (queued.length) return queued.map((slot) => ({ type: 'build', slot }));
  return detailWanted()
    .filter(
      (slot) =>
        slot.state === 'complete' &&
        slot.layer &&
        !slot.layer.detail &&
        (slot.layer.detailState ?? 'queued') === 'queued',
    )
    .map((slot) => ({ type: 'detail', slot }));
}

/** The workers, and which job each is busy with. */
export class Queue<W> {
  readonly workers: W[] = [];
  private readonly busy = new Map<W, number>();
  private nextJob = 1;

  nextId() {
    return this.nextJob++;
  }

  /** Hands work to the workers that are free, in the order it is given. */
  pump<T>(work: readonly T[], start: (worker: W, id: number, work: T) => void) {
    let next = 0;
    for (const worker of this.workers) {
      if (this.busy.has(worker)) continue;
      if (next === work.length) return;
      const id = this.nextId();
      this.busy.set(worker, id);
      start(worker, id, work[next++]!);
    }
  }

  /** A worker finished a job. */
  done(worker: W, id: number) {
    if (this.busy.get(worker) === id) this.busy.delete(worker);
  }
}
