// Prototype (not for main): a mark in the tab's storage while a near detail is being built. When V8 runs
// out of memory the page's process ends without a word, so only the next load can say what happened.

const KEY = 'globe-near-detail';

export class NearMark {
  /** The tile whose near detail the last visit of this tab was building when it ended: undefined if it
   * was building none, or was left in order. */
  readonly left?: string;
  private now?: string;

  constructor(private readonly store: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {
    this.left = this.quietly(() => store.getItem(KEY)) ?? undefined;
    if (this.left) this.quietly(() => store.removeItem(KEY));
  }

  /** The tile whose near detail is being built now, if one is. */
  set(tile: string | undefined) {
    if (tile === this.now) return;
    this.now = tile;
    this.quietly(() => (tile ? this.store.setItem(KEY, tile) : this.store.removeItem(KEY)));
  }

  /** A browser may refuse the storage: the mark is then not there. */
  private quietly<T>(work: () => T): T | undefined {
    try {
      return work();
    } catch {
      return undefined;
    }
  }
}

/** The line of the panel about the last visit; empty if there is nothing to say. */
export const endedLine = (tile: string | undefined) =>
  tile
    ? `The last visit ended while the near detail of ${tile} was being built. If the page went away by itself, it had probably run out of memory.`
    : '';
