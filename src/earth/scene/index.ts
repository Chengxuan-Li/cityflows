/** The town in the app's own scene, behind `scene=app` in the page's address: where the visitor lands,
 * the piece of ground round the landing is built off the page's thread and fades in over the preview's
 * map. main.ts loads this only with that switch. */
import './scene.css';
import type { Map as GlMap } from 'maplibre-gl';
import type { Rules } from '../contract';
import type { View } from '../page/address';
import { tilesInView } from '../page/footprint';
import { wireBar, type BarParts } from './bar';
import { PIECE_M } from './piece-size';
import type { SceneTimes, TownScene } from './town-scene';
import { fovAt } from './view';
import { receiveCompiled, type BuiltPiece, type PieceReply, type PieceRequest } from './wire';

/** Below this zoom a piece is a small part of the view: the map stands alone. */
const LEAST_ZOOM = 13.5;
/** So far from its middle the visitor gets another piece, metres. */
const LEAVE_M = PIECE_M * 0.4;
/** The scene's own limit; the map's is a little lower over the ground. */
const MAX_PITCH = 80;

interface Parts extends BarParts {
  map: GlMap;
  viewOf(): View;
  /** The rules of the address or of the visitor; none while they are the place's own. */
  rules(): Rules | undefined;
}

/** What the timings read; ms since the page opened. */
interface Marks {
  asked?: number;
  /** The piece came back from its worker. */
  built?: number;
  /** The scene starts to fade in. */
  shown?: number;
  /** What the worker's reply held the page for, ms. */
  receiveMs?: number;
  worker?: Record<string, number>;
  scene?: SceneTimes;
  without?: string[];
  error?: string;
}

export function openAppView(parts: Parts) {
  const { map, viewOf, rules } = parts;
  document.body.dataset.scene = 'app';
  const canvas = document.createElement('canvas');
  canvas.id = 'scene';
  canvas.setAttribute('aria-hidden', 'true');
  document.getElementById('map')!.after(canvas);
  const bar = wireBar(parts);

  const widen = () => {
    const fov = fovAt(map.getZoom());
    if (Math.abs(map.getVerticalFieldOfView() - fov) > 1e-3) map.setVerticalFieldOfView(fov);
  };
  map.setMaxPitch(MAX_PITCH);
  map.on('move', () => {
    widen();
    if (map.getZoom() < LEAST_ZOOM) scene?.hide();
    else if (ready && !map.isMoving()) scene?.show();
  });

  let scene: TownScene | undefined;
  let worker: Worker | undefined;
  let marks: Marks = {};
  /** The middle of the piece that is asked for or shown, and the rules it was asked with. */
  let at: { lon: number; lat: number } | undefined;
  let ruled = '';
  /** The answer to the last request. */
  let piece: Promise<BuiltPiece> | undefined;
  /** The scene stands. */
  let ready = false;
  let last = 0;

  /** The tiles round the piece for the view as it is, nearest its middle first. */
  function surround() {
    const { clientWidth: widthPx, clientHeight: heightPx } = canvas;
    const { lon, lat, zoom, pitch: pitchDeg, bearing: bearingDeg } = viewOf();
    scene?.outskirts.want(
      tilesInView({ lon, lat, zoom, pitchDeg, bearingDeg, widthPx, heightPx, minZoom: 12 }, 0.6),
      rules(),
    );
  }

  const makeScene = async () => {
    const { TownScene } = await import('./town-scene');
    return (scene ??= new TownScene(canvas, map, viewOf));
  };

  function ask(view: { lon: number; lat: number }) {
    const id = ++last;
    const wanted = rules();
    at = { lon: view.lon, lat: view.lat };
    ruled = wanted?.version ?? '';
    ready = false;
    marks = { asked: performance.now() };
    // One that still builds the piece before is given up.
    worker?.terminate();
    const mine = (worker = new Worker(new URL('./city.worker.ts', import.meta.url), {
      type: 'module',
    }));
    piece = new Promise<BuiltPiece>((resolve, reject) => {
      mine.addEventListener('message', (event: MessageEvent<PieceReply>) => {
        const start = performance.now();
        const { data } = event;
        if (data.type === 'failed') return reject(new Error(data.error));
        marks.built = start;
        marks.worker = data.ms;
        marks.without = data.without;
        const compiled = receiveCompiled(data.compiled);
        marks.receiveMs = performance.now() - start;
        resolve({ ...data, compiled });
        mine.terminate();
        if (worker === mine) worker = undefined;
      });
      mine.addEventListener('error', ({ message }) => reject(new Error(message)));
    });
    piece.catch((error: unknown) => {
      if (id !== last) return;
      marks.error = String(error);
      console.warn('scene', error);
      bar.say('This place could not be opened in the full scene. The simple view stays.');
    });
    mine.postMessage({ id, ...at, ...(wanted && { rules: wanted }) } satisfies PieceRequest);
    void makeScene();
  }

  /** The visitor has landed, or the map has come to rest over a town. */
  async function stand() {
    const id = last;
    bar.say('Opening the streets');
    try {
      const [built, stage] = await Promise.all([piece!, makeScene()]);
      if (id !== last) return;
      surround();
      const times = await stage.build(built, () => id === last);
      if (!times || id !== last) return;
      marks.scene = times;
      ready = true;
      bar.say('');
      if (map.getZoom() < LEAST_ZOOM) return;
      marks.shown = performance.now();
      stage.show();
    } catch {
      // Said above.
    }
  }

  const isAway = (view: View) => {
    if (!at) return true;
    const east = (view.lon - at.lon) * Math.cos((at.lat * Math.PI) / 180);
    return Math.max(Math.abs(east), Math.abs(view.lat - at.lat)) * 111_320 > LEAVE_M;
  };

  return {
    /** A flight to a view begins. */
    goingTo(view: View) {
      scene?.hide();
      if (view.zoom >= LEAST_ZOOM) ask(view);
      else {
        last++;
        at = undefined;
        ready = false;
        worker?.terminate();
        bar.say('');
      }
    },
    /** The map has come to rest; `landed`, after such a flight or as the page opened. */
    rested(landed: boolean) {
      const view = viewOf();
      if (view.zoom < LEAST_ZOOM) return;
      const again = !landed && (isAway(view) || (rules()?.version ?? '') !== ruled);
      if (again || !at) ask(view);
      if (landed || again) void stand();
      else if (ready) scene?.show();
      if (ready && !again) surround();
    },
    report: () => ({ ...marks, ready, at, outskirts: scene?.outskirts.report() }),
  };
}
export type AppView = ReturnType<typeof openAppView>;
