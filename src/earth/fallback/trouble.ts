/** Whether this device copes with the live preview. What went wrong is kept while the tab is open: a
 * graphics card that gave the page up, and a page that the browser ended without a word, as a
 * phone does when its memory is full. After the first time the page opens again and draws less;
 * after the second it shows a recording (fallback.ts). */
import type { Map as GlMap } from 'maplibre-gl';
import { rememberedStep, rememberStep } from '../page/load-guard';

/** Why there is no live preview: no WebGL 2, too little memory, two bad ends, or an error at the
 * start. */
export type Reason = 'webgl' | 'small' | 'trouble' | 'start';

/** When it went wrong, each time, ms. */
const ENDS = 'earth-ends';
/** There while the page is open and seen. */
const OPEN = 'earth-open';
/** The visitor wants the live preview all the same. */
const ANYWAY = 'earth-anyway';
/** So many bad ends in so long are enough. */
const ENOUGH = 2;
const LONG_MS = 10 * 60_000;
/** The step of the load guard after a bad end: no shadows, windows only near by. */
const LIGHTER = 3;
/** A device of this memory or less (GB, as far as the browser tells) cannot hold a town. */
const SMALL_GB = 1;

type Kept = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export class Trouble {
  constructor(
    private readonly kept: Kept,
    private readonly now: () => number = Date.now,
  ) {}

  private get ends() {
    const from = this.now() - LONG_MS;
    const times = (this.kept.getItem(ENDS) ?? '').split(' ').map(Number);
    return times.filter((time) => time > from);
  }

  /** It went wrong once more. */
  note() {
    this.kept.setItem(ENDS, [...this.ends, this.now()].join(' '));
  }

  /** The page opens: why it must not be the live one, if so. */
  begin(device: { webgl2: boolean; gigabytes?: number }): Reason | undefined {
    // It was open and seen, and never said that it closed.
    if (this.kept.getItem(OPEN)) this.note();
    this.kept.removeItem(OPEN);
    if (!device.webgl2) return 'webgl';
    if (this.ends.length >= ENOUGH) return 'trouble';
    if ((device.gigabytes ?? Infinity) <= SMALL_GB && !this.kept.getItem(ANYWAY)) return 'small';
    return undefined;
  }

  get lighter() {
    return this.ends.length > 0;
  }

  /** The live page is seen, or not: a page in the background may be ended for no fault of its own. */
  seen(is: boolean) {
    if (is) this.kept.setItem(OPEN, '1');
    else this.kept.removeItem(OPEN);
  }

  /** The visitor wants to try the live preview. */
  forgive() {
    this.kept.removeItem(ENDS);
    this.kept.setItem(ANYWAY, '1');
  }
}

/** The tab's own store, or one that forgets where the browser gives none. */
function store(): Kept {
  try {
    sessionStorage.setItem(OPEN + '?', '');
    return sessionStorage;
  } catch {
    return { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  }
}

export const trouble = new Trouble(store());

/** Opens the page: says why it cannot be the live one, or begins to watch how that ends. */
export function beginPage(): Reason | undefined {
  const { deviceMemory: gigabytes } = navigator as { deviceMemory?: number };
  const why = trouble.begin({ webgl2: 'WebGL2RenderingContext' in window, gigabytes });
  if (why) return why;
  if (trouble.lighter) rememberStep(Math.max(LIGHTER, rememberedStep()));
  const seen = () => trouble.seen(!document.hidden);
  seen();
  document.addEventListener('visibilitychange', seen);
  window.addEventListener('pageshow', seen);
  window.addEventListener('pagehide', () => trouble.seen(false));
  return undefined;
}

/** When the graphics card gives the page up, the buildings are gone with it, for the page keeps no
 * copy of them. So the page opens again where it was; `keep` writes that into the address. */
export function watchLoss(map: Pick<GlMap, 'once'>, keep: () => void) {
  map.once('webglcontextlost', () => {
    trouble.note();
    keep();
    const again = () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', again);
      location.reload();
    };
    // Unseen it would only be given up again.
    document.addEventListener('visibilitychange', again);
    again();
  });
}
