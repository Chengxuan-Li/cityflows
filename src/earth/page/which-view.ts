/** Which of the page's two views opens: the detailed one, the app's own scene (../scene), on a computer,
 * and the lighter one, this page's own tiles, on a phone and on a computer that draws the detailed one
 * too slowly. The visitor's own choice goes before the device, and a view that the address names before
 * both. A link that names none opens what suits whoever opens it. */

export type Scene = 'app' | 'light';

/** Who decided. */
export type By = 'address' | 'visitor' | 'device';

export interface Device {
  /** A phone, or a machine as small (main.ts `small`). */
  small: boolean;
  /** The detailed view was too slow here, or cannot be drawn at all. */
  weak: boolean;
}

/** The view an address names: `scene=app` or `scene=light`; undefined for any other word or none. */
export function sceneIn(hash: string): Scene | undefined {
  const word = new URLSearchParams(hash.replace(/^#/, '')).get('scene');
  return word === 'app' || word === 'light' ? word : undefined;
}

export function whichView(
  named: Scene | undefined,
  chosen: Scene | undefined,
  { small, weak }: Device,
): { scene: Scene; by: By } {
  if (named) return { scene: named, by: 'address' };
  if (chosen) return { scene: chosen, by: 'visitor' };
  return { scene: small || weak ? 'light' : 'app', by: 'device' };
}

const CHOICE = 'earth-view';
const WEAK = 'earth-view-slow';
/** So long a device counts as too slow: a busy hour is not the machine. */
export const WEAK_DAYS = 30;
const DAY_MS = 86_400_000;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
// A browser may keep nothing, and say so by an error.
const local = (): Store | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

/** The view the visitor chose on this device, in whichever tab. */
export function chosenView(store = local()): Scene | undefined {
  try {
    const word = store?.getItem(CHOICE);
    return word === 'app' || word === 'light' ? word : undefined;
  } catch {
    return undefined;
  }
}

/** The visitor chose a view: it opens from now on, and what was found of the device no longer counts. */
export function chooseView(scene: Scene, store = local()) {
  try {
    store?.setItem(CHOICE, scene);
    store?.removeItem(WEAK);
  } catch {
    // The next page decides by the device again.
  }
}

/** Whether the detailed view was found too slow here of late. */
export function foundWeak(now = Date.now(), store = local()): boolean {
  try {
    const at = Number(store?.getItem(WEAK));
    return at > 0 && now - at < WEAK_DAYS * DAY_MS;
  } catch {
    return false;
  }
}

export function rememberWeak(now = Date.now(), store = local()) {
  try {
    store?.setItem(WEAK, `${now}`);
  } catch {
    // It is found again.
  }
}

/** Whether this browser can draw the detailed view at all: WebGL 2 on a graphics card. One that draws
 * in software would show a frame every few seconds. */
export function canDrawDetailed(canvas = document.createElement('canvas')): boolean {
  try {
    const gl = canvas.getContext('webgl2');
    if (!gl) return false;
    const names = gl.getExtension('WEBGL_debug_renderer_info');
    const card = names ? String(gl.getParameter(names.UNMASKED_RENDERER_WEBGL)) : '';
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return !/swiftshader|llvmpipe|software|basic render/i.test(card);
  } catch {
    return false;
  }
}
