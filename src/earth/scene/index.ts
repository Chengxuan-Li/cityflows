/** The town in the app's own scene, behind `scene=app` in the page's address. main.ts loads this only
 * with that switch.
 *
 * What the visitor sees, in order: the page's blocks from afar, as without the switch; near the town the
 * plain town (outskirts.ts) in their place, tile by tile (rising.ts), mostly before the flight ends; then
 * the full piece in one fade, once a second scene, hidden, has it whole. The two scenes take turns: the next
 * piece is built in the one that is not shown. */
import './scene.css';
import type { Map as GlMap } from 'maplibre-gl';
import { frameOf, tileAt, tileKey, type Rules, type TileId } from '../contract';
import type { PlacesOnPage } from '../places/on-page';
import type { SharedLight, View } from '../page/address';
import { useVisual } from '../../ui/lighting-store';
import { distanceTo, tilesInView } from '../page/footprint';
import { isNear, NEAR_ZOOM } from '../page/handover';
import { fetchFarLand } from '../tiles/remote';
import { wireBar, type BarParts } from './bar';
import { showsAll } from './layers';
import type { Outskirts } from './outskirts';
import { PIECE_M, PIECE_SIDES_M } from './piece-size';
import { SPECIMEN_AT } from './specimen';
import { switching } from './switching';
import { likeTheMap, sharedLight, takeLight, type SceneLimits } from './light';
import { Rising } from './rising';
import type { SceneTimes, TownScene } from './town-scene';
import { fovAt } from './view';
import { pieceReceiver, type BuiltPiece, type PieceReply, type PieceRequest } from './wire';

/** Below this one the visitor has left the town. */
const LEFT_ZOOM = 10;
/** So far from its middle the visitor gets another piece, as a share of its side. */
const LEAVE = 0.4;
/** A new flight that ends so near the place before keeps what is shown, metres. */
const STAY_M = 3000;
/** The plain town gets another origin so far from the one before, metres: its bare ground and its grid of
 * how built up the land is reach a few kilometres. */
const MOVE_M = 2000;
/** A full piece that fails is tried so often in all. */
const TRIES = 2;
/** These tiles, so near the middle of the view, are the place: without one of them there is no town to be
 * seen, metres. */
const NEAR_M = 900;
/** The land with heights reaches so far round the place, metres: past the haze. */
const FAR_M = 12_000;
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
/** Other rules are drawn once they have stayed for so long: a visitor undoes several steps at a go, ms. */
const RULES_MS = 300;
/** A piece waits so long for the models in it; the buildings of those that come later stay as generated, ms. */
const MODELS_MS = 5000;
/** What a frame may spend on reading a piece from its worker, ms. */
const READ_MS = 8;

interface Parts extends Omit<BarParts, 'at'> {
  map: GlMap;
  viewOf(): View;
  /** The rules of the address or of the visitor; none while they are the place's own. */
  rules(): Rules | undefined;
  /** A phone, or a graphics card that showed itself too slow: it gets the plain town alone. */
  weak(): boolean;
  /** There is memory for a piece larger than the first. */
  roomy: boolean;
  /** What the page allows on this device: bytes for the tiles, the shadows' picture and whether there are any. */
  room(): number;
  look: Omit<SceneLimits, 'fine' | 'visual'>;
  /** The ground has its heights. */
  terrain?: boolean;
  /** What the address says of the light. */
  light?: SharedLight;
  /** Told as `light` changes. */
  onLight(): void;
  /** Where the visitor's place is, as far as the search or the address said it. */
  place(): PieceRequest['place'];
  /** What is said of single places, where the address asks for it (../places). */
  places?: Promise<PlacesOnPage | undefined>;
  /** The app's scene cannot be had, and is gone: the page's own drawing of the town is to stand in. */
  giveUp(): void;
  /** Told as `failing` may have changed. */
  onNews(): void;
  /** Told as `covers` changes. */
  onCover(): void;
}

/** What the timings read; ms since the page opened. */
interface Marks {
  asked?: number;
  /** The plain town can be drawn. */
  plain?: number;
  /** Its first tile starts to fade in, and the scene hides the map whole. */
  seen?: number;
  whole?: number;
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
  const { map, viewOf, rules, weak, onNews } = parts;
  const sides = few || !parts.roomy ? PIECE_SIDES_M.slice(0, 1) : PIECE_SIDES_M;
  document.body.dataset.scene = 'app';
  const holder = document.createElement('div');
  holder.id = 'scenes';
  holder.setAttribute('aria-hidden', 'true');
  document.getElementById('map')!.after(holder);
  if (parts.light) takeLight(parts.light);
  const bar = wireBar({ ...parts, at: () => at ?? viewOf() });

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
  const ruledNow = () => rules()?.version ?? '';
  let ruling: ReturnType<typeof setTimeout> | undefined;
  let last = 0;
  let building = false;
  /** The view a flight ends at. */
  let bound: View | undefined;
  /** The tiles of the place itself. */
  let near: TileId[] = [];
  /** The plain town can be drawn, or the full piece. */
  let standing = false;
  const rising = new Rising();
  const look = switching({
    ...{ shown: () => rising.seen, at: () => at ?? viewOf(), say: bar.prepare },
    styled: () => front?.styled() ?? Promise.resolve(),
  });
  let stood: () => void = () => {};
  let preparing: Promise<void> | undefined;
  /** The side of the full piece that stands, metres; 0, none. */
  let full = 0;
  /** Ends when the scene that was shown before is free. */
  let faded: Promise<void> = Promise.resolve();
  /** The app's scene is given up. */
  let over = false;

  // Only where it differs by more than rounding: each change says that the map rests, which starts the
  // next leg of the globe's idle turn.
  const widen = (fov = fovAt(map.getZoom())) => {
    if (Math.abs(map.getVerticalFieldOfView() - fov) > 1e-3) map.setVerticalFieldOfView(fov);
  };
  const lowest = map.getMaxPitch();
  map.setMaxPitch(MAX_PITCH);
  const moved = () => widen();
  map.on('move', moved);
  // Over the place of a link nothing moves the map before the scene is seen beside its blocks. On level
  // ground it stays as it was.
  if (parts.terrain) widen();
  const unwatch = useVisual.subscribe(() => {
    parts.onLight();
    // The scene takes the light at its next frame; the plain town's trees are planted anew.
    if (at) surround();
  });

  /** Ends the app's scene for good and frees what it holds. */
  function close() {
    if (over) return;
    over = true;
    last++;
    covers = false;
    building = false;
    map.off('move', moved);
    map.off('render', step);
    unwatch();
    look.stop();
    clearTimeout(ruling);
    map.setMaxPitch(lowest);
    widen(fovAt(0));
    endPiece();
    worker?.terminate();
    outskirts?.close();
    for (const scene of [front, back]) scene?.destroy();
    front = back = outskirts = worker = undefined;
    holder.remove();
    bar.remove();
    delete document.body.dataset.scene;
  }
  const giveUp = (why: string) => {
    if (over) return;
    marks.error ??= why;
    console.warn('scene', why);
    close();
    parts.giveUp();
  };

  /** The scene hides the map whole. */
  let covers = false;
  const coversNow = (is: boolean) => {
    if (is === covers) return;
    covers = is;
    if (is) marks.whole ??= performance.now();
    parts.onCover();
  };
  /** The visitor goes elsewhere: what is seen fades away as one picture. */
  const hidden = () => {
    front?.hide();
    rising.reset();
    coversNow(false);
  };
  let stepped = 0;
  /** With each frame of the map, whose blocks have said just before which tiles are to stand. */
  function step() {
    const now = performance.now();
    const ms = Math.min(50, now - stepped);
    stepped = now;
    const together = !likeTheMap(useVisual.getState().visual);
    const changes = rising.step({
      ...{ zoom: map.getZoom(), ms, ready: standing, together },
      complete:
        full > 0 ||
        (together ? near.every((tile) => outskirts!.settled(tile)) : !!outskirts?.resting),
    });
    if (rising.seen) {
      marks.seen ??= now;
      front!.show(true);
    } else front?.hide();
    coversNow(rising.whole === 1);
    if (changes) map.triggerRepaint();
  }
  map.on('render', step);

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
    const { visual } = useVisual.getState();
    outskirts?.want(wanted, rules(), parts.place(), visual, weak() ? [] : near);
    settle();
  }

  /** The land round the place as far as it is seen, for both scenes. The town does not wait for it. */
  let farAt: LonLat | undefined;
  async function lookFar(to: LonLat) {
    if (metres(farAt, to) <= MOVE_M) return;
    farAt = to;
    try {
      const land = await fetchFarLand({ lon: to.lon, lat: to.lat, reachM: FAR_M });
      if (farAt === to && !over) for (const scene of [front, back]) scene?.setFar(land);
    } catch (error) {
      console.warn('scene', error);
      if (farAt === to) farAt = undefined;
    }
  }

  /** Has the plain town drawn once some of the place stands. */
  function settle() {
    if (outskirts?.broken) return giveUp(outskirts.broken);
    onNews();
    // Without a view over a town there is none to wait for.
    if (!at || !outskirts || !near.length) return;
    const all = near.every((tile) => outskirts!.settled(tile));
    if (standing) return void (all && stood());
    if (!near.some(outskirts.stands)) {
      if (!all) return;
      // Nothing of this town could be read: the map stands alone, and the page says so (`failing`).
      marks.error ??= [...outskirts.failed.values()][0];
      bar.say('');
      return stood();
    }
    if (preparing) return;
    const id = last;
    const ready = front!.prepare().catch((error: unknown) => console.warn('scene', error));
    preparing = ready.then(() => {
      preparing = undefined;
      if (over) return;
      if (id !== last) return settle();
      if (standing) return;
      standing = true;
      marks.plain = performance.now();
      map.triggerRepaint();
      settle();
    });
  }

  const scenes = (async () => {
    const [{ TownScene }, { Outskirts }, placed] = await Promise.all([
      import('./town-scene'),
      import('./outskirts'),
      parts.places,
    ]);
    if (over) return;
    outskirts = new Outskirts(
      ...([Math.max(1, Math.min(4, spare)), parts.room, !!parts.terrain] as const),
      placed && ((tile) => placed.near({ frame: frameOf(tile) })),
    );
    outskirts.onChange = () => {
      settle();
      // The next frame has the new tile come.
      map.triggerRepaint();
    };
    outskirts.use(rising);
    const limits = { ...parts.look, visual: look.visual, fine: parts.roomy && !weak() };
    const scene = () =>
      new TownScene(
        ...([holder, map, viewOf, limits, rising, !!parts.terrain, giveUp] as const),
        placed?.models,
      );
    front = scene();
    if (!weak()) back = scene();
  })();
  scenes.catch((error: unknown) => giveUp(String(error)));

  /** Gives up the piece that is being built, with its worker. */
  function endPiece() {
    if (!busy) return;
    busy = false;
    worker?.terminate();
    worker = undefined;
    givenUp(new Error('given up'));
  }

  /** The piece of a request, from the worker that is kept for the next one; none where there is no
   * street. */
  function pieceOf(request: PieceRequest): Promise<BuiltPiece | undefined> {
    endPiece();
    worker ??= new Worker(new URL('./city.worker.ts', import.meta.url), { type: 'module' });
    busy = true;
    const mine = worker;
    return new Promise<BuiltPiece | undefined>((resolve, reject) => {
      givenUp = reject;
      const done = () => {
        if (worker === mine) busy = false;
        mine.onmessage = mine.onerror = mine.onmessageerror = null;
      };
      const receive = pieceReceiver();
      // An answer is read when its data is first asked for: a few of them a frame.
      const letters: MessageEvent<PieceReply>[] = [];
      const read = () => {
        const until = performance.now() + READ_MS;
        while (letters.length && busy && worker === mine && performance.now() < until)
          answer(letters.shift()!.data);
        if (letters.length && busy && worker === mine) requestAnimationFrame(read);
      };
      mine.onmessage = (letter: MessageEvent<PieceReply>) => {
        if (letters.push(letter) === 1) requestAnimationFrame(read);
      };
      const answer = (data: PieceReply) => {
        if (data.type === 'failed') {
          done();
          return data.bare ? resolve(undefined) : reject(new Error(data.error));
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
      // It never answers again: the next piece gets a new one.
      const end = (why: string) => {
        done();
        mine.terminate();
        if (worker === mine) worker = undefined;
        reject(new Error(why));
      };
      mine.onerror = ({ message }) => end(message || 'The worker failed');
      mine.onmessageerror = () => end('An answer could not be read');
      mine.postMessage(request);
    });
  }

  /** What is said of places in a piece, with the models that are there by the time it is built. */
  async function placedIn(at: LonLat, sideM: number) {
    const placed = await parts.places;
    // The piece reaches over its side: to the ends of the buildings on its edge.
    const square = { frame: { tile: tileAt(at.lon, at.lat), ...at, sideM: 1.2 * sideM } };
    const places = await placed?.near(square);
    if (!places?.length) return {};
    return { places, modelled: await placed!.modelled(square, places, MODELS_MS) };
  }

  /** Nothing of the town by the view could be read. */
  const none = () => near.length > 0 && near.every((tile) => outskirts?.failed.has(tileKey(tile)));
  const afterFade = () => new Promise((resolve) => setTimeout(resolve, FADE_MS));

  /** Shows the scene that was built, in place of the one before, which is cleared once it is faded. */
  function turnOver() {
    const gone = front!;
    [front, back] = [back!, gone];
    // The plain town may not stand yet: the full piece is there first, with what there is round it.
    standing = true;
    front.show(false, gone);
    map.triggerRepaint();
    faded = afterFade().then(() => {
      if (over) return;
      gone.hide();
      outskirts!.leave(gone.around);
      return gone.plain(at ?? SPECIMEN_AT);
    });
  }

  /** `anew`: the town stands, and is drawn again under other rules. */
  async function ask(view: { lon: number; lat: number }, anew = false) {
    const id = ++last;
    const current = () => id === last;
    const wanted = rules();
    at = { lon: view.lon, lat: view.lat };
    ruled = wanted?.version ?? '';
    marks = { asked: performance.now() };
    await scenes;
    if (!current()) return;
    // The plain town goes with the visitor; a full piece has its own origin.
    if (!standing || (!full && metres(front!.origin, at) > MOVE_M)) {
      full = 0;
      await front!.plain(at);
      if (!current()) return;
      outskirts!.use(front!.around);
    }
    surround();
    if (parts.terrain) void lookFar(at);
    building = true;
    if (anew) bar.say('Drawing the town with these rules');
    let quiet = '';
    try {
      if (few && !standing) await new Promise<void>((resolve) => (stood = resolve));
      if (!current()) return;
      // Where a full piece stands, the visitor went on from it: the next is one of the large ones at once.
      for (const sideM of full && sides.length > 1 ? sides.slice(1) : sides) {
        if (!back || weak()) {
          if (anew && !near.every((tile) => outskirts!.settled(tile)))
            await new Promise<void>((resolve) => (stood = resolve));
          return;
        }
        if (!full) bar.say('The streets get their details');
        const place = parts.place();
        const request = {
          ...{ id, ...at, sideM },
          ...(wanted && { rules: wanted }),
          ...(place && { place }),
          ...(parts.terrain && { terrain: true }),
          ...(await placedIn(at, sideM)),
        };
        if (!current()) return;
        const piece = await tried(() => pieceOf(request), current);
        await faded;
        if (!current()) return;
        if (!piece) {
          await leaveBehind();
          return;
        }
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
      quiet = 'The streets stay plain here: their details could not be loaded.';
      await leaveBehind();
    } finally {
      if (current()) {
        building = false;
        bar.say(none() ? '' : quiet);
      }
    }
  }
  /** The plain town has its place where the visitor is now, not by a piece whose ground ends a few
   * kilometres off. */
  async function leaveBehind() {
    if (!full || !at || metres(front!.origin, at) <= STAY_M) return;
    await front!.plain(at);
    full = 0;
  }
  async function tried<T>(work: () => Promise<T>, current: () => boolean): Promise<T> {
    for (let i = 1; ; i++)
      try {
        return await work();
      } catch (error) {
        if (i === TRIES || !current()) throw error;
        console.warn('scene', error);
      }
  }

  /** The visitor is back on the globe: nothing is built any more, and what stood is freed once it has
   * faded. */
  function leave() {
    if (!at) return;
    last++;
    at = undefined;
    building = standing = false;
    full = 0;
    near = [];
    bar.say('');
    endPiece();
    hidden();
    outskirts?.want([]);
    faded = Promise.all([faded, afterFade()]).then(async () => {
      if (at || over) return;
      outskirts?.clear();
      await Promise.all([front, back].map((scene) => scene?.plain(SPECIMEN_AT)));
    });
    onNews();
  }

  /** While the visitor looks at the globe: both scenes draw a few made-up houses, hidden, so that their
   * programs are compiled before the first flight ends. */
  async function warm() {
    await scenes;
    const idle = () => !last;
    if (!idle()) return;
    const piece = await pieceOf({ id: 0, ...SPECIMEN_AT, specimen: true });
    const { made, frame } = piece!.plain!;
    for (const scene of [front, back]) {
      if (!idle()) return;
      if (!scene) continue;
      scene.around.add('specimen', { made, frame });
      await scene.warm(piece!, WARM_VIEWS, idle);
      scene.around.remove('specimen');
    }
    await front!.plain(SPECIMEN_AT);
    warmed = performance.now();
  }
  let warmed: number | undefined;

  const metresTo = (view: LonLat) => metres(at, view);
  const hasLeft = (view: LonLat) => metresTo(view) > LEAVE * Math.max(full, PIECE_M);
  /** Another piece for the view; about the same place one with the same streets, which come sooner. */
  const askAgain = (view: View, anew: boolean) => void ask(at && !hasLeft(view) ? at : view, anew);

  return {
    /** A flight to a view begins. */
    goingTo(view: View) {
      bound = view;
      if (metresTo(view) > STAY_M || view.zoom < NEAR_ZOOM) {
        hidden();
        standing = false;
      }
      if (view.zoom >= NEAR_ZOOM) return void ask(view);
      leave();
    },
    /** The map has come to rest; `landed`, after such a flight or as the page opened. */
    rested(landed: boolean) {
      // A flight goes on: the map says that it rests, too, where its opening is changed on the way.
      if (over || (bound && !landed)) return;
      bound = undefined;
      const view = viewOf();
      if (view.zoom < LEFT_ZOOM) return leave();
      if (!isNear(view.zoom, rising.seen)) return;
      const others = !!at && ruledNow() !== ruled;
      if (!at || others || (!landed && hasLeft(view))) askAgain(view, others);
      else surround();
      map.triggerRepaint();
    },
    /** The rules may be others now. What stands stays until the town is there as they have it. */
    rulesChanged() {
      clearTimeout(ruling);
      ruling = setTimeout(() => {
        // On a flight, or from afar, the next rest of the map sees to it.
        if (over || !at || bound || ruledNow() === ruled) return;
        if (isNear(map.getZoom(), rising.seen)) askAgain(viewOf(), true);
      }, RULES_MS);
    },
    /** The plain town, for the hand-over of the blocks. */
    town: rising,
    /** Places on the ground of the building at a point of the view (town-scene.ts). */
    groundAt: (at: { x: number; y: number }) => front?.groundAt(at) ?? [],
    /** None of the town by the view stands yet, and it is on its way. */
    waiting: () => !!at && !standing && !none(),
    /** A piece is on its way or grows: frames are slow for that. */
    building: () => building,
    warm: () => void warm().catch((error: unknown) => last || console.warn('scene', error)),
    /** Some of the town by the view could not be loaded, and is not there. */
    failing: () => !full && !!at && near.some((tile) => outskirts?.failed.has(tileKey(tile))),
    retry() {
      marks.error = undefined;
      outskirts?.retry();
      if (at && !full) void ask(viewOf());
    },
    /** The page allows less than before. */
    lighter() {
      if (at) surround();
    },
    /** The light as a link names it. */
    light: sharedLight,
    /** What is drawn, and its light, are as in the page's own drawing. */
    likeEditor: () => likeTheMap(useVisual.getState().visual) && showsAll(),
    /** The look leaves the colours out. */
    isWhite: () => useVisual.getState().visual.allWhite,
    /** No full piece comes here. */
    isPlain: weak,
    /** What the tiles hold, bytes. */
    get bytes() {
      return outskirts?.bytes ?? 0;
    },
    /** The scene hides the map's own ground whole. */
    get covers() {
      return covers;
    },
    close,
    report: () => ({ ...marks, at, standing, warmed, outskirts: outskirts?.report() }),
  };
}
type LonLat = { lon: number; lat: number };
/** The larger of the distances east and north. */
function metres(from: LonLat | undefined, to: LonLat) {
  if (!from) return Infinity;
  const east = (to.lon - from.lon) * Math.cos((from.lat * Math.PI) / 180);
  return Math.max(Math.abs(east), Math.abs(to.lat - from.lat)) * 111_320;
}
export type AppView = ReturnType<typeof openAppView>;
