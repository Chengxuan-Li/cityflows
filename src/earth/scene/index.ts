/** The town in the app's own scene, behind `scene=app` in the page's address. main.ts loads this only
 * with that switch.
 *
 * What the visitor sees, in order: the plain town (outskirts.ts) as soon as the tiles near the place
 * stand, mostly before the flight ends; then the full piece in one cut, once a second scene, hidden, has
 * it whole. The two scenes take turns: the next piece is built in the one that is not shown. */
import './scene.css';
import type { Map as GlMap } from 'maplibre-gl';
import type { Rules, TileId } from '../contract';
import type { View } from '../page/address';
import { distanceTo, tilesInView } from '../page/footprint';
import { wireBar, type BarParts } from './bar';
import type { Outskirts } from './outskirts';
import { PIECE_M, PIECE_SIDES_M } from './piece-size';
import { SPECIMEN_AT } from './specimen';
import type { SceneTimes, TownScene } from './town-scene';
import { fovAt } from './view';
import { pieceReceiver, type BuiltPiece, type PieceReply, type PieceRequest } from './wire';

/** Below this zoom a town is a small part of the view: the map stands alone. */
const LEAST_ZOOM = 13.5;
/** So far from its middle the visitor gets another piece, as a share of its side. */
const LEAVE = 0.4;
/** A new flight that ends so near the place before keeps what is shown, metres. */
const STAY_M = 3000;
/** The plain town is shown once the tiles this near the middle of the view stand, metres. */
const NEAR_M = 900;
/** The scene's own limit; the map's is a little lower over the ground. */
const MAX_PITCH = 80;
/** As a flight arrives, near the streets, and among them. */
const WARM_VIEWS: View[] = [
  { ...SPECIMEN_AT, zoom: 16, bearing: 0, pitch: 50 },
  { ...SPECIMEN_AT, zoom: 18, bearing: 30, pitch: 60 },
  { ...SPECIMEN_AT, zoom: 20, bearing: 120, pitch: 78 },
];
/** The fade from one scene to the other (scene.css), ms. */
const FADE_MS = 700;

interface Parts extends BarParts {
  map: GlMap;
  viewOf(): View;
  /** The rules of the address or of the visitor; none while they are the place's own. */
  rules(): Rules | undefined;
  /** A phone, or a graphics card that showed itself too slow: it gets the plain town alone. */
  weak(): boolean;
  /** There is memory for a piece larger than the first. */
  roomy: boolean;
  /** The app's scene cannot be had: the page's own drawing of the town is to stand in. */
  giveUp(): void;
}

/** What the timings read; ms since the page opened. */
interface Marks {
  asked?: number;
  /** The plain town starts to fade in. */
  plain?: number;
  /** The piece came back from its worker. */
  built?: number;
  /** The full piece starts to fade in. */
  shown?: number;
  worker?: Record<string, number>;
  scene?: SceneTimes;
  /** When each side of the piece stood. */
  sides?: Record<number, number>;
  without?: string[];
  error?: string;
}

/** The threads left beside the page's own, the map's and the piece's. */
const spare = (navigator.hardwareConcurrency || 4) - 3;
/** On a machine of few cores the piece waits for the plain town, which is what is seen first. */
const few = spare < 2;

export function openAppView(parts: Parts) {
  const { map, viewOf, rules, giveUp, weak } = parts;
  const sides = few || !parts.roomy ? PIECE_SIDES_M.slice(0, 1) : PIECE_SIDES_M;
  document.body.dataset.scene = 'app';
  const holder = document.createElement('div');
  holder.id = 'scenes';
  holder.setAttribute('aria-hidden', 'true');
  document.getElementById('map')!.after(holder);
  const bar = wireBar(parts);

  let outskirts: Outskirts | undefined;
  /** The one shown, or about to be, and the one a piece is built in, if there is to be one. */
  let front: TownScene | undefined, back: TownScene | undefined;
  let worker: Worker | undefined;
  /** The worker builds a piece now, and tells who waits for it that it will not come. */
  let busy = false;
  let givenUp: (error: Error) => void = () => {};
  let marks: Marks = {};
  /** The middle of the piece that is asked for or shown, and the rules it was asked with. */
  let at: { lon: number; lat: number } | undefined;
  let ruled = '';
  let last = 0;
  let building = false;
  /** The view a flight ends at. */
  let bound: View | undefined;
  /** The tiles without which the plain town is not shown. */
  let near: TileId[] = [];
  /** The plain town stands, or the full piece. */
  let standing = false;
  let stood: () => void = () => {};
  let preparing: Promise<void> | undefined;
  /** The side of the full piece that stands, metres; 0, none. */
  let full = 0;
  /** Ends when the scene that was shown before is free. */
  let faded: Promise<void> = Promise.resolve();

  const widen = () => {
    const fov = fovAt(map.getZoom());
    if (Math.abs(map.getVerticalFieldOfView() - fov) > 1e-3) map.setVerticalFieldOfView(fov);
  };
  map.setMaxPitch(MAX_PITCH);
  map.on('move', () => {
    widen();
    showing();
  });

  const showing = () => {
    if (map.getZoom() < LEAST_ZOOM) front?.hide();
    else if (standing) front?.show();
  };

  /** The tiles for the view as it is, or as the flight will end, nearest its middle first. */
  function surround() {
    const { clientWidth: widthPx, clientHeight: heightPx } = holder;
    const view = bound ?? viewOf();
    const { zoom, pitch: pitchDeg, bearing: bearingDeg } = view;
    const wanted = tilesInView(
      {
        ...{ lon: view.lon, lat: view.lat, zoom, pitchDeg, bearingDeg, widthPx, heightPx },
        minZoom: 12,
      },
      0.6,
    );
    near = wanted.filter((tile) => distanceTo(tile, view) < NEAR_M);
    outskirts?.want(wanted, rules());
    settle();
  }

  /** Shows the plain town once enough of it stands. */
  function settle() {
    if (standing || !at || !outskirts || !near.every((tile) => outskirts!.settled(tile))) return;
    if (!outskirts.tiles.size) {
      // Nothing could be read at all.
      marks.error ??= [...outskirts.failed.values()][0];
      return giveUp();
    }
    if (preparing) return;
    const id = last;
    preparing = front!.prepare().then(() => {
      preparing = undefined;
      if (id !== last) return settle();
      if (standing) return;
      standing = true;
      marks.plain = performance.now();
      showing();
      stood();
    });
  }

  const scenes = (async () => {
    const [{ TownScene }, { Outskirts }] = await Promise.all([
      import('./town-scene'),
      import('./outskirts'),
    ]);
    outskirts = new Outskirts(Math.max(1, Math.min(4, spare)));
    outskirts.onChange = settle;
    front = new TownScene(holder, map, viewOf);
    if (!weak()) back = new TownScene(holder, map, viewOf);
  })();
  scenes.catch((error: unknown) => {
    marks.error = String(error);
    console.warn('scene', error);
    giveUp();
  });

  /** The piece of a request, from the worker that is kept for the next one. */
  function pieceOf(request: PieceRequest): Promise<BuiltPiece> {
    // One that still builds the piece before is given up.
    if (busy) {
      worker?.terminate();
      givenUp(new Error('given up for a later one'));
    }
    if (busy || !worker)
      worker = new Worker(new URL('./city.worker.ts', import.meta.url), { type: 'module' });
    busy = true;
    const mine = worker;
    return new Promise<BuiltPiece>((resolve, reject) => {
      givenUp = reject;
      const done = () => {
        if (worker === mine) busy = false;
        mine.onmessage = mine.onerror = null;
      };
      const receive = pieceReceiver();
      mine.onmessage = ({ data }: MessageEvent<PieceReply>) => {
        if (data.type === 'failed') {
          done();
          return reject(new Error(data.error));
        }
        const piece = receive(data);
        if (!piece) return;
        done();
        if (!request.specimen)
          Object.assign(marks, {
            built: performance.now(),
            worker: piece.ms,
            without: piece.without,
          });
        resolve(piece);
      };
      mine.onerror = ({ message }) => {
        done();
        reject(new Error(message));
      };
      mine.postMessage(request);
    });
  }

  /** Shows the scene that was built, in place of the one before, which is cleared once it is faded. */
  function turnOver() {
    const gone = front!;
    [front, back] = [back!, gone];
    // The plain town may not stand yet: the full piece is there first, with what there is round it.
    standing = true;
    showing();
    faded = new Promise((resolve) => setTimeout(resolve, FADE_MS)).then(() => {
      gone.hide();
      outskirts!.leave(gone.around);
      return gone.plain(at ?? SPECIMEN_AT);
    });
  }

  async function ask(view: { lon: number; lat: number }) {
    const id = ++last;
    const current = () => id === last;
    const wanted = rules();
    at = { lon: view.lon, lat: view.lat };
    ruled = wanted?.version ?? '';
    marks = { asked: performance.now() };
    await scenes;
    if (!current()) return;
    if (!standing) {
      full = 0;
      await front!.plain(at);
      if (!current()) return;
      outskirts!.use(front!.around);
    }
    surround();
    building = true;
    try {
      if (few && !standing) await new Promise<void>((resolve) => (stood = resolve));
      if (!current()) return;
      // Where a full piece stands, the visitor went on from it: the next is one of the large ones at once.
      for (const sideM of full && sides.length > 1 ? sides.slice(1) : sides) {
        if (!back || weak()) return;
        if (!full) bar.say('The streets get their details');
        const piece = await pieceOf({ id, ...at, sideM, ...(wanted && { rules: wanted }) });
        await faded;
        if (!current()) return;
        outskirts!.use(back.around);
        const times = await back.build(piece, current, full > 0);
        if (!times) return;
        marks.scene = times;
        (marks.sides ??= {})[sideM] = Math.round(performance.now());
        marks.shown ??= performance.now();
        turnOver();
        full = sideM;
        bar.say('');
      }
    } catch (error) {
      if (!current()) return;
      marks.error = String(error);
      console.warn('scene', error);
    } finally {
      if (current()) {
        building = false;
        bar.say('');
      }
    }
  }

  /** While the visitor looks at the globe: both scenes draw a few made-up houses, hidden, so that their
   * programs are compiled before the first flight ends. */
  async function warm() {
    await scenes;
    const idle = () => !last;
    if (!idle()) return;
    const piece = await pieceOf({ id: 0, ...SPECIMEN_AT, specimen: true });
    const { made, frame } = piece.plain!;
    for (const scene of [front, back]) {
      if (!idle()) return;
      if (!scene) continue;
      scene.around.add('specimen', { made, frame });
      await scene.warm(piece, WARM_VIEWS, idle);
      scene.around.remove('specimen');
    }
    await front!.plain(SPECIMEN_AT);
    warmed = performance.now();
  }
  let warmed: number | undefined;

  const metresTo = (view: { lon: number; lat: number }) => {
    if (!at) return Infinity;
    const east = (view.lon - at.lon) * Math.cos((at.lat * Math.PI) / 180);
    return Math.max(Math.abs(east), Math.abs(view.lat - at.lat)) * 111_320;
  };

  return {
    /** A flight to a view begins. */
    goingTo(view: View) {
      bound = view;
      if (metresTo(view) > STAY_M || view.zoom < LEAST_ZOOM) {
        front?.hide();
        standing = false;
      }
      if (view.zoom >= LEAST_ZOOM) return void ask(view);
      last++;
      building = false;
      at = undefined;
      bar.say('');
    },
    /** The map has come to rest; `landed`, after such a flight or as the page opened. */
    rested(landed: boolean) {
      bound = undefined;
      const view = viewOf();
      if (view.zoom < LEAST_ZOOM) return;
      if (
        !at ||
        (!landed &&
          (metresTo(view) > LEAVE * Math.max(full, PIECE_M) || (rules()?.version ?? '') !== ruled))
      )
        void ask(view);
      else surround();
      showing();
    },
    /** A piece is on its way or grows: frames are slow for that. */
    building: () => building,
    warm: () => void warm().catch((error: unknown) => last || console.warn('scene', error)),
    report: () => ({ ...marks, at, standing, warmed, outskirts: outskirts?.report() }),
  };
}
export type AppView = ReturnType<typeof openAppView>;
