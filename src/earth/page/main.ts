/** The preview's page (earth.html): a globe, a search box, the flight down, and the town. */
import { addProtocol, Map as GlMap, setWorkerUrl, type VectorTileSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import {
  tileAt,
  tileKey,
  type BuildReply,
  type Camera,
  type FetchTile,
  type Rules,
  type TileFeatures,
} from '../contract';
import { plain } from '../rules';
import { wireInvitations } from '../invite/dialog';
import { watchLoss } from '../fallback/trouble';
import { wireDrop } from '../drop';
import {
  countryAt,
  elevationStats,
  fetchBlocks,
  fetchBuilding,
  fetchCover,
  fetchTile,
  fetchTileFirst,
  fetchTowns,
  onSourceChange,
  stats,
  warm,
} from '../tiles/remote';
import { TOWNS_ARCHIVE } from '../tiles/coarse';
import { Ahead } from './ahead';
import { MAX_PITCH, MAX_ZOOM, lightOf, readAddress, wantsTerrain, writeAddress } from './address';
import type { Place, View } from './address';
import { arrivalAt, flightEase, flightMs, tilesOnTheWay, townNear, type TownAt } from './arrival';
import { BlockStream } from './block-stream';
import { BlocksLayer } from './blocks-layer';
import { wireCard } from './building-card';
import { farLook } from './far-look';
import { coarseInView, furthestBlocksM, tilesInView } from './footprint';
import { BLOCKS_FROM, BLOCKS_Z, HOUSES_FROM, NEAR_ZOOM } from './handover';
import { wireCompare } from './compare';
import { discPx, globeBeside, hasGrown, movedFor, zoomFor } from './first-globe';
import { Ground } from './ground';
import { LOADS, LoadGuard, rememberedStep, rememberStep } from './load-guard';
import { retryMap } from './map-retry';
import { LongWait } from './long-wait';
import {
  COVER,
  COVER_GROUND,
  farLayers,
  FIRST_NAMES,
  LETTERS,
  MAP_SOURCE,
  mapStyle,
  TOWN_GROUND,
  TOWNS,
  townTints,
} from './map-style';
import { Region } from './region';
import { RingStream } from './ring-stream';
import { search, searchCredits, type Found } from './place-service';
import { keepOwn, withOwn } from './own-place';
import { coordinates, label } from './place-words';
import { RULES_ZOOM, wireRules } from './rules-wire';
import { turnGlobe, type Turning } from './idle-turn';
import { bindSearch, remembering } from './search';
import { keepSwitch, notShown, REFUSED, SWITCHED, takeSwitch, wireSwitch } from './switch-view';
import { showSimulated } from './simulated';
import { LEVELS, nearOnly, sparing } from './tile-levels';
import { wireTerrain } from './terrain';
import { atItsCentre } from './town-centre';
import { TownLayer } from './town-layer';
import {
  canDrawDetailed,
  chooseView,
  chosenView,
  foundWeak,
  rememberWeak,
  sceneIn,
  whichView,
} from './which-view';
import { themeIn, withTheme } from '../tiles/try-theme';
import { warmPrograms } from './warm-programs';
import { WhoDraws } from './who-draws';
import type { AppView } from '../scene';

setWorkerUrl(mapWorkerUrl);
for (const [{ protocol }, read] of [
  [COVER, fetchCover],
  [TOWNS, fetchTowns],
] as const)
  addProtocol(protocol, async ({ url }, { signal }) => {
    const [z, x, y] = url.split('://')[1]!.split('/').map(Number) as [number, number, number];
    return { data: await read({ z, x, y }, signal) };
  });
/** Whether there is an archive of towns from afar (../tiles/coarse.ts). */
const hasTowns = TOWNS_ARCHIVE !== '';
// Its directory, before a place is known.
if (hasTowns) void fetchTowns({ z: 0, x: 0, y: 0 }).catch(() => {});

/** Below this zoom the town is drawn in blocks. */
const MIN_ZOOM = NEAR_ZOOM;
/** Above this one a click no longer chooses a place. */
const CHOOSING_ZOOM = 12.5;
/** Where a flight ends the buildings of so many tiles stand before the camera is near. */
const LANDING_TILES = 2;
/** The whole globe. */
const START: View = { lon: 12, lat: 28, zoom: 1.9, bearing: 0, pitch: 0 };

const gigabytes = (navigator as { deviceMemory?: number }).deviceMemory ?? 4;
/** A phone, or a machine as small: fewer tiles, and buildings without their small parts. */
const small =
  gigabytes < 4 || matchMedia('(pointer: coarse), (max-width: 640px), (max-height: 480px)').matches;
/** What the tiles may hold, bytes. */
const room = (small ? 200 : gigabytes < 8 ? 500 : 900) * 2 ** 20;

/** The side of the shadows' picture: the large one is 128 MB on the graphics card, the small one 32. */
const shadowPx = small || gigabytes < 8 ? 2048 : 4096;

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const said = element('said');

const start = withOwn(location.hash, readAddress(location.hash));
/** For tests: the design theme that the address asks for on every building (tiles/try-theme.ts). */
const tried = themeIn(location.hash);
/** The page opened by a switch from the other view. */
const kept = takeSwitch(location.hash);
let place = start?.place;
/** The view the address names, if it names one: it stays in the address, and a switch writes the other. */
const named = sceneIn(location.hash);
const memory = (navigator as { deviceMemory?: number }).deviceMemory;
/** Which view opens, and who decided (which-view.ts). A full piece of a large town takes a gigabyte, so
 * a computer gets the detailed view only with 8 GB, or with eight threads where the browser does not
 * tell its memory. */
const opened: ReturnType<typeof whichView> =
  !named && kept?.to
    ? // A switch of a moment ago, also where the browser keeps nothing from visit to visit.
      { scene: kept.to, by: kept.left.slow ? 'device' : 'visitor' }
    : whichView(named, chosenView(), {
        small,
        weak:
          foundWeak() ||
          // In this tab even the lighter view gave up its shadows.
          LOADS[rememberedStep()]?.shadows === false ||
          (memory === undefined ? (navigator.hardwareConcurrency ?? 4) < 8 : memory < 8) ||
          !canDrawDetailed(),
      });
/** The town opens in the app's own scene (../scene). */
const inApp = opened.scene === 'app';
/** The light the address came with, for that scene. */
const startLight = lightOf(location.hash);
/** The other one: the ground has its heights, in either drawing. */
const wantsHeights = wantsTerrain(location.hash);
/** The town in the app's scene, or this page's own. */
const draws = new WhoDraws<AppView, { camera: Camera; soon?: Camera }>(
  inApp,
  ({ camera, soon }) => stream.setView(camera, soon),
  () => {
    look();
    tell();
    keepAddress();
    switcher.inEditor(true);
    switcher.say(REFUSED);
  },
);
/** Whether the visitor did anything before the globe was there. */
let touched = false;
for (const name of ['pointerdown', 'keydown', 'wheel'])
  window.addEventListener(name, () => (touched = true), { once: true });
/** The globe beside the text of the first page, for the page's size now. A link opens without that text
 * (earth.html): it is measured as it will stand on the way back to the globe. */
function besideText() {
  const { clientWidth: width, clientHeight: height } = element('map');
  const { dataset } = document.body;
  const now = { ...dataset };
  dataset.at = 'globe';
  delete dataset.land;
  const text = document.querySelector('.ask')!.getBoundingClientRect();
  Object.assign(dataset, now);
  const foot = document.querySelector<HTMLElement>('.credits')!.offsetHeight;
  return globeBeside(text, { width, height }, foot, discPx(START, height));
}
let firstGlobe = besideText();
const firstZoom = () => zoomFor(firstGlobe.radius, START.lat, element('map').clientHeight);
const opening = kept?.view ?? start?.view ?? { ...START, zoom: firstZoom() };

const map = new GlMap({
  container: 'map',
  // In a low window the globe of the first page is smaller than zoom 0 draws it.
  minZoom: -2,
  style: mapStyle(hasTowns),
  center: [opening.lon, opening.lat],
  zoom: opening.zoom,
  bearing: opening.bearing,
  pitch: opening.pitch,
  maxPitch: MAX_PITCH,
  maxZoom: MAX_ZOOM,
  // The page's footer names all the sources.
  attributionControl: false,
  canvasContextAttributes: { antialias: true },
});
map.on('error', ({ error }) => console.warn('map', error.message));
retryMap(map);

/** What a weak graphics card is spared. */
const guard = new LoadGuard(({ keep }) => {
  rememberStep(guard.step);
  const held = draws.byApp ? (draws.app?.bytes ?? 0) : town.report().bytes;
  if (keep < 1) spared = Math.min(spared, held) * keep;
  look();
  draws.app?.lighter();
  map.triggerRepaint();
  // The detailed view opened because the device looked fit for it, and it is not: the lighter one
  // opens in its place once the camera rests.
  if (opened.by === 'device' && draws.byApp && !guard.load.shadows) {
    const leave = () => switchView('replaceState', true);
    if (map.isMoving()) map.once('moveend', leave);
    else leave();
  }
}, rememberedStep());
/** What the guard leaves for the tiles, bytes. */
let spared = Infinity;

const ground = wantsHeights ? new Ground(map) : undefined;
if (ground) wireTerrain(map, ground, () => bound && { slow: slowLink });
element('terrain-credit').hidden = !ground;
const town = new TownLayer({
  shadows: () => guard.load.shadows,
  reachOf: furthestBlocksM,
  ground,
});
const blocks = new BlocksLayer(
  town,
  () => draws.app,
  () => ({ pending, endZoom: bound?.zoom }),
);
map.on('load', () => {
  map.addLayer(town, FIRST_NAMES);
  map.addLayer(blocks, town.id);
});
map.once('load', () => {
  sparing(map, MAP_SOURCE, () => (bound ? { slow: slowLink } : wider ? { wider } : undefined));
  nearOnly(map, COVER.protocol, () => !!bound);
});
let compiledAhead = () => 0;
map.once('load', () => (compiledAhead = warmPrograms(map, !!ground)));

// ---------------------------------------------------------------------------------------------
// The tiles round the view.

interface Mark {
  at: number;
  tile: string;
}
/** What the pictures and the timings read (bench/earth-shots.mjs); ms since the page opened. */
const times: {
  chosen?: number;
  arrived?: number;
  first?: number;
  /** Every tile in view stands; the last of `builds` brings the last windows. */
  full?: number;
  /** When each tile's features were there, and when it came back from its worker. */
  features: Mark[];
  builds: (Mark & { ms: number; detail?: string; bytes: number })[];
} = { features: [], builds: [] };

void warm();

/** The country chooses the regional rules; where a tile does not say its own, the place does. */
const inCountry = (features: TileFeatures): TileFeatures =>
  features.country || !place?.country
    ? features
    : { ...features, country: place.country, subdivision: place.subdivision };
const withCountry =
  (fetchPlain: FetchTile): FetchTile =>
  async (z, x, y, signal) => {
    const fetchIt = withTheme(fetchPlain, tried);
    const features = await fetchIt(z, x, y, signal);
    times.features.push({ at: performance.now(), tile: tileKey({ z, x, y }) });
    return inCountry(features);
  };
const newWorker = () => {
  const worker = new Worker(new URL('../build.worker.ts', import.meta.url), { type: 'module' });
  worker.addEventListener('message', ({ data }: MessageEvent<BuildReply>) => {
    if (data.type !== 'built') return;
    const { tile, detail, bytes } = data.built;
    times.builds.push({ at: performance.now(), tile: tileKey(tile), ms: data.ms, detail, bytes });
  });
  return worker;
};
const rules = wireRules({
  element: element('rules'),
  camera: () => cameraOf(bound ?? viewOf()),
  setRules: (next) => {
    stream.setRules(next);
    lookFromAfar();
  },
  keepAddress,
  link: () => linkNow(),
  onRules(own, changed) {
    compare.setRules(own, changed);
    draws.app?.rulesChanged();
  },
  onLeft: () => {
    place = undefined;
    element<HTMLInputElement>('words').value = '';
    choices.hidden = true;
  },
  keys: window,
  atTown: () => document.body.dataset.at === 'town',
});
const detailOf = (distanceM: number) =>
  small || distanceM > guard.load.townReachM ? ('light' as const) : ('town' as const);
const stream = new RingStream({
  fetchTile: rules.first(withCountry(fetchTile)),
  fetchTileFirst: rules.first(withCountry(fetchTileFirst)),
  newWorker,
  rules: plain,
  get maxBytes() {
    return Math.min(room, spared);
  },
  detailOf,
  stays: true,
});
/** What stands for the towns that are too far for buildings. */
const blockStream = new BlockStream({
  fetch: fetchBlocks,
  add: (tile, made) => blocks.add(tile, made),
  remove: (tile) => blocks.remove(tile),
  // On a slow link not before the map wants the same tiles.
  from: () => (slowLink ? BLOCKS_Z : BLOCKS_FROM),
  far: hasTowns,
  stands: (tile) => (draws.app?.town ?? town).hasRisen(tile),
});
blocks.onSpent = (tile) => blockStream.drop(tile);
let regional: Rules | undefined;
const region = new Region({
  countryAt,
  regional: () => import('../rules/regional'),
  onRules(found) {
    regional = found;
    lookFromAfar();
  },
});
let farRules: Rules | undefined;
/** The towns from afar in the tones of the rules: the place's or the visitor's, else the region's. */
function lookFromAfar() {
  const own = rules.isAway(bound ?? viewOf()) ? undefined : rules.shown();
  const now = own ?? regional ?? plain;
  if (now.version === farRules?.version || !map.getLayer(TOWN_GROUND[0])) return;
  farRules = now;
  blocks.setRules(now);
  const { ground } = farLook(now);
  for (const [layer, colour] of Object.entries(townTints(hasTowns, ground)))
    map.setPaintProperty(layer, 'fill-color', colour);
}
/** The town under the place's own rules beside it, while the visitor compares. */
const compare = wireCompare({
  map,
  town,
  panel: element('rules'),
  camera: () => cameraOf(bound ?? viewOf()),
  ahead: () => !small && gigabytes >= 8 && guard.load.beforeInFull,
  onNews: () => card.show(),
  shadowPx,
  shadows: () => guard.load.beforeInFull && guard.load.shadows,
  // Tiles are read once for both: this one asks for the full answers, which are kept.
  stream: (own, hold) =>
    new RingStream(
      {
        fetchTile: withCountry(fetchTile),
        newWorker,
        rules: own,
        maxBytes: Math.max(room / 3, room - town.report().bytes),
        detailOf: (distanceM) => (guard.load.beforeInFull ? detailOf(distanceM) : 'light'),
        hold,
      },
      small ? 1 : 3,
    ),
});
const card = wireCard({
  ...{ map, town, compare, panel: element('rules'), minZoom: MIN_ZOOM },
  featureOf: ({ tile, id }) => fetchBuilding(tile, id).then(inCountry),
  told: rules.told,
});

/** While the page itself ends a movement: a flight that gives way to the next one, say. */
let turning = false;
let pending = 0;
let failures: string[] = [];
/** The view a flight ends at: its tiles are loaded on the way. */
let bound: View | undefined;

const viewOf = (): View => {
  const { lng, lat } = map.getCenter();
  return { lon: lng, lat, zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() };
};
const cameraOf = (view: View): Camera => ({
  lon: view.lon,
  lat: view.lat,
  zoom: view.zoom,
  bearingDeg: view.bearing,
  pitchDeg: view.pitch,
  widthPx: map.getContainer().clientWidth,
  heightPx: map.getContainer().clientHeight,
  minZoom: MIN_ZOOM,
});
const ahead = new Ahead();
/** By how many zooms the view of a visitor who zooms out fast is wider in a moment; else 0. */
let wider = 0;
const FAST_OUT = 1;
/** Has the ground cover round a view read that begins to zoom out of a town: the map asks for it too
 * late, and piece by piece. */
function coverRound(camera: Camera) {
  for (const tile of coarseInView({ ...camera, zoom: BLOCKS_FROM }, COVER.maxzoom).slice(0, 4))
    fetchCover(tile).catch(() => {});
}
const look = () => {
  const camera = cameraOf(bound ?? viewOf());
  if (bound || !map.isMoving()) ahead.rest();
  const soon = bound ? camera : ahead.of(camera, performance.now());
  wider = camera.zoom - soon.zoom >= FAST_OUT ? camera.zoom - soon.zoom : 0;
  draws.see({ camera, soon });
  // In a flight they come after the first buildings (`readAhead`).
  if (!bound) {
    if (camera.zoom >= HOUSES_FROM && soon.zoom < HOUSES_FROM) coverRound(soon);
    blockStream.setView(camera, soon);
  }
  if (!bound) region.look(viewOf());
  if (!draws.byApp) compare.setView(camera);
  lookFromAfar();
};

let again: ReturnType<typeof setTimeout> | undefined;
stream.onChange = (change) => {
  for (const tile of change.dropped) town.remove(tile);
  for (const built of [...change.added, ...change.rebuilt]) town.add(built);
  guard.rest(performance.now());
  rules.heard(change);
  lookFromAfar();
  compare.heard(change);
  pending = change.pending;
  failures = change.failed.map(({ error }) => error);
  if (failures.length) console.warn('tiles', failures);
  const { nextMs } = stream.failing;
  clearTimeout(again);
  if (nextMs !== undefined) again = setTimeout(look, nextMs + 50);
  tell();
};
onSourceChange(() => (element('fallback').hidden = false));
town.onShown = () => {
  times.first ??= performance.now();
  if (!pending) times.full ??= performance.now();
};

// ---------------------------------------------------------------------------------------------
// What the page says.

element('search-credits').replaceChildren(
  ...searchCredits.flatMap(({ text, href }, i) => {
    const link = document.createElement('a');
    Object.assign(link, { href, textContent: text });
    return i ? [', ', link] : [link];
  }),
);

/** The map of a link's view is not there yet. */
let opens = !!start;
/** Buildings of the place are on their way and none stands yet. */
// The wait for the page itself counts: on a slow link it is most of what the visitor has waited.
const wait = new LongWait(tell, performance.now());

function tell() {
  const near = map.getZoom() >= CHOOSING_ZOOM || bound !== undefined;
  document.body.dataset.at = near ? 'town' : 'globe';
  // Nearer than this the map lies under the heading, which is told apart from the dark sky only.
  const land = hasGrown(firstGlobe, discNow());
  document.body.toggleAttribute('data-land', land);
  document.body.toggleAttribute('data-loading', opens && (near || land));
  element('place-name').textContent = place?.name ?? coordinates(bound ?? viewOf());
  const { givenUp, nextMs } = draws.byApp
    ? { givenUp: !!draws.app?.failing(), nextMs: undefined }
    : stream.failing;
  const waits = draws.byApp ? !!draws.app?.waiting() : pending > 0;
  element('place-state').textContent = bound
    ? 'On the way'
    : opens
      ? 'Loading the map'
      : nextMs !== undefined
        ? 'Some buildings could not be loaded. Trying again.'
        : waits
          ? 'Buildings are going up'
          : givenUp
            ? 'Some buildings could not be loaded.'
            : '';
  element('retry').hidden = !givenUp || nextMs !== undefined || waits || !!bound;
  const standing = !!town.report().tiles;
  const waiting = opens || ((waits || nextMs !== undefined) && !standing);
  // A building that stands ends the wait at once. A pause before the first one does not (long-wait.ts).
  if (standing && !waiting) wait.end();
  else wait.waiting = waiting;
  element('slow').hidden = !wait.isLong;
  showSimulated(element('simulated'), bound ?? viewOf());
}

const discNow = () =>
  discPx({ zoom: map.getZoom(), lat: map.getCenter().lat }, map.getContainer().clientHeight);
// A link's place is named while its map loads. An address that names none opens as the globe.
if (start) tell();
else {
  document.body.dataset.at = 'globe';
  delete document.body.dataset.land;
  delete document.body.dataset.loading;
}

/** Moves the map's element, so that the globe stands beside the text while it is small. */
function moveAside() {
  const { clientWidth: width, clientHeight: height, style } = map.getContainer();
  const { x, y } = movedFor(firstGlobe, discNow(), { width, height });
  style.transform = x || y ? `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)` : '';
}
moveAside();
map.on('move', moveAside);
/** The page has another size, or its letters are there. */
function placeAnew() {
  // Without the headline there is nothing to stand beside.
  if (document.body.dataset.at === 'globe' && !document.body.hasAttribute('data-land')) {
    firstGlobe = besideText();
    if (!start && !bound && !touched && Math.abs(map.getZoom() - firstZoom()) > 0.01) {
      // The visitor went nowhere: the address stays as it is.
      turning = true;
      map.setZoom(firstZoom());
      turning = false;
    }
  }
  moveAside();
}
map.on('resize', placeAnew);
void document.fonts.ready.then(placeAnew);
// Until the style is there the map is flat, and a low window holds it larger and nearer the equator.
map.once('style.load', () => {
  if (start || bound || touched) return;
  turning = true;
  map.jumpTo({ center: [START.lon, START.lat], zoom: firstZoom() });
  turning = false;
  moveAside();
});
element('retry').addEventListener('click', () =>
  draws.byApp ? draws.app?.retry() : stream.retry(),
);

const addressOf = (view: View, scene = draws.byApp) =>
  writeAddress({
    view,
    place: rules.isAway(view) ? undefined : place,
    rules: rules.inAddress(),
    // A link opens what suits whoever opens it, unless this page was opened with a view by name.
    ...(named && { scene: scene ? ('app' as const) : ('light' as const) }),
    // The editor has one light: the address keeps the scene's for the way back.
    light: draws.app ? draws.app.light() : startLight,
    ...(wantsHeights && { terrain: true }),
  });
/** What the globe turns to the front. */
const middleOf = ({ lon }: View) => ({ lon });
const linkNow = () => new URL(addressOf(bound ?? viewOf()), location.href).href;

wireInvitations({
  panel: element('rules'),
  // The scene's buildings are not counted.
  rules: { ...rules, counted: () => (draws.byApp ? undefined : rules.counted()) },
  place: () => place,
  // Of the place the rules were chosen for: a view far from it has another country, perhaps.
  codes: () => (rules.isAway(bound ?? viewOf()) ? undefined : rules.codes()),
  at: () => bound ?? viewOf(),
  link: () => linkNow(),
});

wireDrop(map);

/** The page is about to open anew: its address is written. */
let leaving = false;
/** Opens the other view of the same: a new entry in the browser's history, or in the place of this one. */
function switchView(put: 'pushState' | 'replaceState' = 'pushState', slow = false) {
  if (leaving) return;
  const view = bound ?? viewOf();
  const to = draws.byApp ? 'light' : 'app';
  // The visitor's own choice is kept for the next visit; a view that was too slow is not one.
  if (slow) rememberWeak();
  else chooseView(to);
  if (named) {
    history.replaceState(SWITCHED, '');
    history[put](SWITCHED, '', addressOf(view, !draws.byApp));
  } else history.replaceState(history.state, '', addressOf(view));
  leaving = true;
  const { hash } = location;
  keepOwn(hash, place);
  const isOpen = (box: string) => !!document.querySelector(`${box}:not([hidden])`);
  const left = {
    ...{ comparing: compare.on, card: isOpen('.card'), model: isOpen('.drop') },
    look: !!draws.app && !draws.app.likeEditor(),
    ...(slow && { slow }),
  };
  keepSwitch({ hash, view, rules: rules.keep(), left, to });
  location.reload();
}
const switcher = wireSwitch(() => switchView());
switcher.inEditor(!inApp);
if (kept && !inApp) switcher.say(notShown(kept.left));
// It was read by then.
map.on('movestart', ({ originalEvent }) => originalEvent && switcher.say(''));

if (inApp) {
  const script = async () => {
    const { openAppView } = await import('../scene');
    return openAppView({
      ...{ map, viewOf, link: linkNow },
      rules: () => (rules.inAddress() ? rules.shown() : undefined),
      weak: () => small || !guard.load.shadows,
      roomy: gigabytes >= 8,
      room: () => Math.min(room, spared),
      look: { shadowPx, shadows: () => guard.load.shadows },
      terrain: wantsHeights,
      ...(tried && { theme: tried }),
      place: () => (rules.isAway(bound ?? viewOf()) ? undefined : place),
      onNews: tell,
      ...(startLight && { light: startLight }),
      onLight: keepAddress,
      onCover: () => map.triggerRepaint(),
      toEditor: () => switchView(),
      toGlobe: () => goTo({ ...START, ...middleOf(viewOf()), zoom: firstZoom() }),
      giveUp: () => {
        if (opened.by === 'device') rememberWeak();
        draws.own();
      },
    });
  };
  void draws.open(script).then((app) => {
    if (app && kept) {
      const white = !!start?.rules && app.isWhite();
      switcher.say(notShown({ ...kept.left, plain: app.isPlain(), white }));
    }
    if (bound) app?.goingTo(bound);
    else if (start && times.arrived) app?.rested(true);
    if (!start && !bound) app?.warm();
  });
}

/** The globe's own slow turn, before the visitor does anything. */
let idleTurn: Turning | undefined;

function putAddress(view: View) {
  if (leaving) return;
  const text = addressOf(view);
  if (text !== location.hash) history.replaceState(history.state, '', text);
  keepOwn(location.hash, place);
}
function keepAddress() {
  if (!bound && !idleTurn?.on) putAddress(viewOf());
}
// On the way the place that was chosen is what counts.
watchLoss(map, () => putAddress(bound ?? viewOf()));

// ---------------------------------------------------------------------------------------------
// Going to a place.

const tilesUrl = () => map.getSource<VectorTileSource>(MAP_SOURCE)?.tiles?.[0];

/** A link that takes longer for the first tiles (about 0.7 MB) has none to spare. */
const SLOW_LINK_MS = 600;
let slowLink = false;
map.cancelPendingTileRequestsWhileZooming = false;
/** On a fast link a tile that comes when the flight is a zoom further still fills the gap until the
 * next is there; on a slow one it holds up the next. */
function slowIs(slow: boolean) {
  if (slow === slowLink) return;
  slowLink = slow;
  map.cancelPendingTileRequestsWhileZooming = slow;
  for (const [layer, until] of Object.entries(farLayers(slow)))
    map.setLayerZoomRange(layer, 0, until);
}

/** In a flight the ground cover, which is only colour, waits until the link has shown that it is fast. A
 * source of which no layer is shown asks for no tiles. */
function showCover(shown: boolean) {
  for (const id of COVER_GROUND)
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', shown ? 'visible' : 'none');
}

/** Has the browser fetch the flat map's tiles for the way down; what fails, the map asks for. On a
 * slow link the order counts: the streets under the first buildings go with those buildings' data,
 * then comes the region they lie in, and the streets round them last. */
async function readAhead(view: View) {
  const url = tilesUrl();
  if (!url) return;
  const read = (tiles: { z: number; x: number; y: number }[], priority: RequestPriority) =>
    Promise.allSettled(
      tiles.map(async ({ z, x, y }) => {
        const answer = await fetch(
          url.replace('{z}', `${z}`).replace('{x}', `${x}`).replace('{y}', `${y}`),
          { priority },
        );
        await answer.arrayBuffer();
      }),
    );
  const { under, round, above } = tilesOnTheWay(view, map.getZoom());
  const { z, x, y } = tileAt(view.lon, view.lat);
  const end = cameraOf(view);
  // They weigh a tenth of what the streets under them do, and stand for the town until all is there.
  const wide = { ...end, zoom: Math.min(view.zoom, BLOCKS_Z) };
  if (hasTowns) blockStream.setView(wide, wide, true);
  const buildings =
    view.zoom >= MIN_ZOOM && !draws.byApp ? fetchTileFirst(z, x, y).catch(() => {}) : undefined;
  slowIs(false);
  const late = setTimeout(() => slowIs(true), SLOW_LINK_MS);
  const streets = read(under, 'high').then(() => {
    if (!slowLink && bound === view) showCover(true);
  });
  await Promise.all([streets, buildings]);
  clearTimeout(late);
  if (bound !== view) return;
  // On the way down the view is wider than where it ends.
  blockStream.setView(end, slowLink && !hasTowns ? end : wide);
  const way = above.filter(({ z }) => z > map.getZoom());
  if (!slowLink) return void read([...round, ...way], 'low');
  // The few light ones of the way are over before the others are needed.
  await read(
    way.filter(({ z }) => LEVELS.some(({ level, slow }) => slow && level === z)),
    'high',
  );
  if (bound === view) void read(round, 'low');
}

/** The codes that choose the regional rules, by the borders of the building data. */
async function findCountry({ lon, lat }: View, chosen: Place) {
  const { country, subdivision } = await countryAt(lon, lat);
  if (place !== chosen || !country) return;
  place = { ...chosen, country, subdivision };
  keepAddress();
}

function goTo(view: View, chosen?: Place, link?: string) {
  // Else the end of the flight before would be taken for this one's.
  turning = true;
  idleTurn?.stop();
  map.stop();
  turning = false;
  place = chosen;
  wait.end();
  if (chosen) void findCountry(view, chosen);
  if (view.zoom >= BLOCKS_FROM) region.goTo(view, chosen);
  bound = view;
  showCover(false);
  Object.assign(times, {
    chosen: performance.now(),
    arrived: undefined,
    first: undefined,
    full: undefined,
    features: [],
    builds: [],
  });
  // Those that are built first. The app's scene has none: its trees would end with them in the wood.
  const under = draws.byApp ? [] : tilesInView(cameraOf(view)).slice(0, LANDING_TILES);
  blocks.landing = new Set(under.map(tileKey));
  if (view.zoom >= MIN_ZOOM) look();
  // After the tiles of the place before are given up, and before one of this place is built.
  rules.choose(view, chosen, link);
  map.flyTo({
    center: [view.lon, view.lat],
    zoom: view.zoom,
    bearing: view.bearing,
    pitch: view.pitch,
    duration: flightMs(viewOf(), view),
    easing: flightEase,
    essential: !matchMedia('(prefers-reduced-motion: reduce)').matches,
  });
  void readAhead(view);
  draws.app?.goingTo(view);
  tell();
}

// A flight ends where it was bound for, or where the visitor took the camera out of it.
map.on('moveend', () => {
  if (turning) return;
  let landed = false;
  if (bound && !map.isMoving()) {
    bound = undefined;
    blocks.landing = new Set();
    slowIs(false);
    showCover(true);
    times.arrived = performance.now();
    landed = true;
  }
  look();
  rules.moved();
  draws.app?.rested(landed);
  keepAddress();
  tell();
});
let looked = 0;
map.on('move', () => {
  if (bound || performance.now() - looked < 120) return;
  looked = performance.now();
  look();
});
map.on('resize', look);
map.on('render', () => {
  // What the last step took away shows in the frames once the lighter tiles are there.
  if (stream.building || draws.app?.building()) guard.rest(performance.now());
  if (map.isMoving() && !bound && map.getZoom() >= MIN_ZOOM)
    guard.frame(performance.now(), compare.report().state === 'on');
  else guard.still();
});
map.once('idle', () => {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!start && !bound && !touched && !still) idleTurn = turnGlobe(map);
});
map.once('load', () => {
  // A tile's streets are drawn when the letters of its names are there. The globe needs none of
  // these, and on a slow link they would be asked for in the middle of the flight.
  for (const url of LETTERS) fetch(url, { priority: 'low' }).catch(() => {});
  opens = false;
  if (start) times.arrived = performance.now();
  if (start?.place || start?.rules || opening.zoom >= RULES_ZOOM)
    rules.choose(opening, start?.place, start?.rules, kept?.rules);
  // On a phone they are a closed sheet.
  if (kept && !draws.byApp) element('rules').querySelector<HTMLElement>('.side-open')!.click();
  look();
  if (start) draws.app?.rested(true);
  tell();
});
window.addEventListener('hashchange', () => {
  const now = sceneIn(location.hash);
  const other = !!now && (now === 'app') !== draws.byApp;
  // Back or Forward over a switch: what is on screen now goes along, as with the button.
  if (other && history.state === SWITCHED) return switchView('replaceState');
  // The switches are read once, as the page opens.
  const switched = other || wantsTerrain(location.hash) !== wantsHeights;
  const lit =
    JSON.stringify(lightOf(location.hash)) !== JSON.stringify(lightOf(addressOf(viewOf())));
  if (switched || (draws.byApp && lit)) return location.reload();
  const address = readAddress(location.hash);
  if (address) goTo(address.view, address.place, address.rules);
});

const choose = ({ name, country, subdivision, region, ...at }: Omit<Found, 'admin'>) =>
  goTo(arrivalAt(at), { name, country, subdivision, region });

/** The answers of the last search, the one the flight takes first and marked. The list closes when
 * the visitor chooses, takes the map, or arrives; its button opens it again. */
const choices = element<HTMLDetailsElement>('choices');
let choosing = 0;
function pick(places: Found[], at: number) {
  const mine = ++choosing;
  element('answers').replaceChildren(
    ...places.map((found, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label(found);
      if (i === at) button.ariaCurrent = 'true';
      button.addEventListener('click', () => pick(places, i));
      const item = document.createElement('li');
      item.append(button);
      return item;
    }),
  );
  choices.hidden = places.length < 2;
  choices.open = false;
  // Most towns stay in the tile the search names: its buildings are asked for at once.
  draws.see({ camera: cameraOf(arrivalAt(places[at]!)) });
  rules.choose(arrivalAt(places[at]!), places[at]);
  void atItsCentre(places[at]!, tilesUrl()).then((found) => {
    if (mine === choosing) choose(found);
  });
}

bindSearch(
  element<HTMLFormElement>('search'),
  () => element<HTMLInputElement>('words').value,
  remembering(search),
  {
    asking: () => {
      choices.hidden = true;
      said.textContent = 'Looking for it';
    },
    found: (places) => {
      said.textContent = places.length
        ? ''
        : 'No place of that name. Check the spelling, or add the country.';
      if (!places.length) return;
      element('words').blur();
      pick(places, 0);
    },
    failed: () => {
      said.textContent = 'The place search does not answer. Try again, or click the globe.';
    },
  },
);
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-try]'))
  button.addEventListener('click', () => {
    element<HTMLInputElement>('words').value = button.dataset.try!;
    element<HTMLFormElement>('search').requestSubmit();
  });
map.on('mousedown', () => (choices.open = false));
map.on('touchstart', () => (choices.open = false));

// A click on the globe chooses the town it means, or goes closer where there is none.
map.on('click', ({ point, lngLat }) => {
  if (map.getZoom() >= CHOOSING_ZOOM) return;
  choices.hidden = true;
  choosing++;
  const towns = map
    .querySourceFeatures(MAP_SOURCE, {
      sourceLayer: 'place',
      filter: ['in', ['get', 'class'], ['literal', ['city', 'town', 'village']]],
    })
    .flatMap(({ geometry, properties }): TownAt[] => {
      if (geometry.type !== 'Point') return [];
      const [lon, lat] = geometry.coordinates as [number, number];
      const { x, y } = map.project([lon, lat]);
      const name = String(
        properties['name:en'] ?? properties['name:latin'] ?? properties.name ?? '',
      );
      return [{ name, lon, lat, rank: Number(properties.rank ?? 20), x, y }];
    });
  const meant = townNear(towns, point.x, point.y);
  if (meant) return choose(meant);
  // From the whole globe to where the map's finer tiles draw the coast.
  const zoom = map.getZoom() + 3.6;
  const here = { lon: lngLat.lng, lat: lngLat.lat };
  if (zoom >= CHOOSING_ZOOM) goTo(arrivalAt(here));
  else map.flyTo({ center: lngLat, zoom });
});

declare global {
  interface Window {
    earth: unknown;
  }
}
window.earth = {
  map,
  times,
  report: () => ({
    ...town.report(),
    before: compare.report(),
    blocks: blocks.report(),
    compiledAhead: compiledAhead(),
    room,
    ...(tried && { theme: tried }),
    guard: { step: guard.step, frameMs: guard.frameMs },
    pending,
    failures,
    place,
    times: { ...times },
    net: stats(),
    ...(ground && { elevation: elevationStats() }),
    ...(draws.app && { app: draws.app.report() }),
  }),
};
