// Prototype (not for main): when the globe's map reads its archives anew. The map does not ask again for
// an archive whose opening failed, so that one stray answer would leave it without that archive.

/** Milliseconds before each time that the archives are read anew. After the last the map stays as it is: a
 * file of which a part is refused each time, while the rest is there, would have it read for ever. */
export const REREAD_PAUSES_MS = [0, 4000, 8000, 16_000, 32_000];

export class MapReread {
  private times = 0;
  private busy = false;
  /** It was refused what is of an archive that is gone. */
  private lacks = false;

  constructor(
    /** Whether an archive is gone, once that is found out (fetcher.ts `lookForAll`). */
    private readonly isGone: () => Promise<boolean>,
    private readonly read: () => void,
  ) {}

  /** The server said of something the map asked for that it is not there. */
  async refused() {
    if (this.busy || this.times >= REREAD_PAUSES_MS.length) return;
    this.busy = true;
    const isGone = await this.isGone();
    this.lacks ||= isGone;
    if (!isGone) {
      const pause = REREAD_PAUSES_MS[this.times++]!;
      if (pause) await new Promise((done) => setTimeout(done, pause));
    }
    // What is refused from here on is of the archives read anew.
    this.busy = false;
    if (!isGone) this.read();
  }

  /** An archive that was gone is there after all. */
  back() {
    if (!this.lacks) return;
    this.lacks = false;
    this.read();
  }
}
