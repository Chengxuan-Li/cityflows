// Prototype (not for main): when the globe's map reads its archives anew. The map does not ask again for
// an archive whose opening failed, so that one stray answer would leave it without that archive.

/** Milliseconds before each time that an archive is read anew. After the last the map stays as it is: a
 * file of which a part is refused each time, while the rest is there, would have it read for ever. */
export const REREAD_PAUSES_MS = [0, 4000, 8000, 16_000, 32_000];

/** A tile of the map. */
interface MapTile {
  z: number;
  x: number;
  y: number;
}

/** Has the map read an archive anew: its `source` there is opened, or if it was open, `refresh` asks for the
 * tiles that it did not give. Opening it again would not do for those. MapLibre has every tile loaded once more
 * then, but one that failed waits there for a loading that is over, and the view stays without it. */
export function readAnew(
  source: { tiles?: string[]; setUrl(url: string): unknown } | undefined,
  url: string,
  refresh: () => void,
) {
  if (source?.tiles) refresh();
  else source?.setUrl(url);
}

interface State {
  /** How often the archive was read anew. */
  times: number;
  /** That is under way. */
  busy: boolean;
  /** The map lacks something of it because it is gone. */
  lacks: boolean;
  /** The tiles that were refused since it was read, by name. */
  tiles: Map<string, MapTile>;
}

export class MapReread {
  private readonly states: Map<string, State>;

  constructor(
    themes: readonly string[],
    /** Whether an archive is gone, once that is found out (fetcher.ts `lookFor`). */
    private readonly isGone: (theme: string) => Promise<boolean>,
    private readonly read: (theme: string, tiles: MapTile[]) => void,
  ) {
    this.states = new Map(
      themes.map((theme) => [theme, { times: 0, busy: false, lacks: false, tiles: new Map() }]),
    );
  }

  /** The server said of something the map asked for of `source` that it is not there: a `tile`, or what
   * the archive is opened with. Nothing is asked while that archive is known to be gone: the Fetcher
   * looks whether it is back, and tells `back`. */
  async refused(source?: string, tile?: MapTile) {
    const state = this.states.get(source!);
    if (tile) state?.tiles.set(`${tile.z}/${tile.x}/${tile.y}`, tile);
    if (!state || state.busy || state.lacks || state.times >= REREAD_PAUSES_MS.length) return;
    state.busy = true;
    state.lacks = await this.isGone(source!);
    if (!state.lacks) {
      const pause = REREAD_PAUSES_MS[state.times++]!;
      if (pause) await new Promise((done) => setTimeout(done, pause));
    }
    // What is refused from here on is of the archive read anew.
    state.busy = false;
    if (!state.lacks) this.again(source!, state);
  }

  /** An archive that was gone is there after all. */
  back(theme: string) {
    const state = this.states.get(theme);
    if (!state?.lacks) return;
    state.lacks = false;
    this.again(theme, state);
  }

  private again(theme: string, state: State) {
    const tiles = [...state.tiles.values()];
    state.tiles.clear();
    this.read(theme, tiles);
  }
}
