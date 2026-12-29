// Prototype (not for main): when the globe's map reads its archives anew. The map does not ask again for
// an archive whose opening failed, so that one stray answer would leave it without that archive.

/** Milliseconds before each time that an archive is read anew. After the last the map stays as it is: a
 * file of which a part is refused each time, while the rest is there, would have it read for ever. */
export const REREAD_PAUSES_MS = [0, 4000, 8000, 16_000, 32_000];

export class MapReread {
  /** Of each archive: how often it was read anew, whether that is under way, and whether the map lacks
   * something of it because it is gone. */
  private readonly states: Map<string, { times: number; busy: boolean; lacks: boolean }>;

  constructor(
    themes: readonly string[],
    /** Whether an archive is gone, once that is found out (fetcher.ts `lookFor`). */
    private readonly isGone: (theme: string) => Promise<boolean>,
    private readonly read: (theme: string) => void,
  ) {
    this.states = new Map(themes.map((theme) => [theme, { times: 0, busy: false, lacks: false }]));
  }

  /** The server said of something the map asked for of `source` that it is not there. Nothing is asked
   * while that archive is known to be gone: the Fetcher looks whether it is back, and tells `back`. */
  async refused(source?: string) {
    const state = this.states.get(source!);
    if (!state || state.busy || state.lacks || state.times >= REREAD_PAUSES_MS.length) return;
    state.busy = true;
    state.lacks = await this.isGone(source!);
    if (!state.lacks) {
      const pause = REREAD_PAUSES_MS[state.times++]!;
      if (pause) await new Promise((done) => setTimeout(done, pause));
    }
    // What is refused from here on is of the archive read anew.
    state.busy = false;
    if (!state.lacks) this.read(source!);
  }

  /** An archive that was gone is there after all. */
  back(theme: string) {
    const state = this.states.get(theme);
    if (!state?.lacks) return;
    state.lacks = false;
    this.read(theme);
  }
}
