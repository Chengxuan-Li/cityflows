/** Keeps the picture moving on a weak graphics card: while the camera moves it times the frames,
 * and when they stay slow it takes something away for the rest of the session. Nothing comes back,
 * so the picture does not change to and fro, and the visitor is told nothing. */

/** Where the step is kept while the tab is open. */
const KEY = 'earth-load';
// A browser may keep nothing, and say so by an error.
export function rememberedStep() {
  try {
    return Number(sessionStorage.getItem(KEY));
  } catch {
    return 0;
  }
}
export function rememberStep(step: number) {
  try {
    sessionStorage.setItem(KEY, `${step}`);
  } catch {
    // The next page load finds out anew.
  }
}

/** What is drawn at a step. */
export interface Load {
  /** Whether the town "before", while the visitor compares, has its windows and shadows. */
  beforeInFull: boolean;
  shadows: boolean;
  /** Tiles this near the middle of the view are built at `town`, metres; below 0 none is. */
  townReachM: number;
  /** The share of what is on the graphics card now that may stay on it. */
  keep: number;
}

const all: Load = { beforeInFull: true, shadows: true, townReachM: 1200, keep: 1 };
const alone: Load = { ...all, beforeInFull: false };
const flat: Load = { ...alone, shadows: false };
/** What goes, in this order. The last ones each take the furthest tiles of what is left. */
export const LOADS: readonly Load[] = [
  all,
  alone,
  flat,
  { ...flat, townReachM: 600 },
  { ...flat, townReachM: -1 },
  { ...flat, townReachM: -1, keep: 0.6 },
  { ...flat, townReachM: -1, keep: 0.6 },
];

/** A frame that takes longer is slow. A browser that saves power draws thirty a second, one each
 * 33 ms: that is not the card's doing, and nothing taken away would help. */
export const SLOW_MS = 36;
/** The frames of so long are looked at together, and so many at least: half of them slow is slow, a
 * few are not. */
const LOOK_MS = 1500;
const FRAMES = 4;
/** After a change, and after tiles came, frames are slow for reasons of their own. */
const REST_MS = 700;
/** A longer gap is no frame: the page was away, or stood still. */
const GAP_MS = 3000;
/** Where a session goes on at most: what the last steps keep is told by what is there. */
const LAST_KEPT = LOADS.findLastIndex(({ keep }) => keep === 1);

export class LoadGuard {
  private last?: number;
  private restUntil = 0;
  private frames: number[] = [];

  /** `onStep` is told when less is to be drawn. */
  constructor(
    private readonly onStep: (load: Load) => void,
    private at = 0,
  ) {
    this.at = Math.min(LAST_KEPT, Math.max(0, Math.floor(at) || 0));
  }

  get step() {
    return this.at;
  }

  get load(): Load {
    return LOADS[this.at]!;
  }

  /** Middle time of the frames looked at now, ms; for the page's own numbers. */
  get frameMs() {
    const inOrder = [...this.frames].sort((a, b) => a - b);
    return inOrder[inOrder.length >> 1] ?? 0;
  }

  /** To be told of each frame drawn while the camera moves over a town. */
  frame(now: number, comparing: boolean) {
    const took = this.last === undefined ? Infinity : now - this.last;
    this.last = now;
    if (took > GAP_MS || now < this.restUntil) return;
    this.frames.push(took);
    const long = this.frames.reduce((sum, ms) => sum + ms, 0);
    if (this.frames.length < FRAMES || long < LOOK_MS) return;
    const slow = this.frameMs > SLOW_MS;
    // The next look begins with the newer half of this one.
    if (!slow) return void this.frames.splice(0, this.frames.length >> 1);
    if (this.at === LOADS.length - 1) return void (this.frames = []);
    // Without a comparison its step takes nothing away.
    this.at += this.at === 0 && !comparing ? 2 : 1;
    this.rest(now);
    this.onStep(this.load);
  }

  /** The camera stands still. */
  still() {
    this.last = undefined;
  }

  /** Something other than the camera makes frames slow for a moment. */
  rest(now: number) {
    this.restUntil = now + REST_MS;
    this.frames = [];
  }
}
