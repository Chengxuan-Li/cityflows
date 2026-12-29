// Prototype (not for main): a mark in the tab's storage while a near detail is being built. When V8 runs
// out of memory the page's process ends without a word, so only the next load can say what happened.

const KEY = 'globe-near-detail';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export class NearMark {
  /** The tile whose near detail the last visit of this tab was building when it ended: undefined if it
   * was building none, or was left in order. */
  readonly left?: string;
  private now?: string;

  /** `store` gives the tab's storage: where the browser blocks site data, the very reading of
   * `sessionStorage` throws. */
  constructor(private readonly store: () => Store) {
    this.left = this.quietly((store) => store.getItem(KEY)) ?? undefined;
    if (this.left) this.quietly((store) => store.removeItem(KEY));
  }

  /** The tile whose near detail is being built now, if one is. */
  set(tile: string | undefined) {
    if (tile === this.now) return;
    this.now = tile;
    this.quietly((store) => (tile ? store.setItem(KEY, tile) : store.removeItem(KEY)));
  }

  /** A browser may refuse the storage: the mark is then not there. */
  private quietly<T>(work: (store: Store) => T): T | undefined {
    try {
      return work(this.store());
    } catch {
      return undefined;
    }
  }
}

/** Keeps the mark while a near detail is built and the page is seen. The browser may discard a hidden page,
 * and a page that is left was left in order: neither says anything of memory. Gives what is to be called in
 * every frame. */
export function keepMark(
  mark: NearMark,
  building: () => string | undefined,
  page: EventTarget & { readonly hidden: boolean },
  frames: EventTarget,
) {
  const each = () => mark.set(page.hidden ? undefined : building());
  page.addEventListener('visibilitychange', each);
  frames.addEventListener('pagehide', () => mark.set(undefined));
  return each;
}

/** The line of the panel about the last visit; empty if there is nothing to say. */
export const endedLine = (tile: string | undefined) =>
  tile
    ? `The last visit ended while the near detail of ${tile} was being built. If the page went away by itself, it had probably run out of memory.`
    : '';
