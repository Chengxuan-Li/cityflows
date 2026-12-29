// Prototype (not for main): any place on Earth in CityFlows's 3D view, from Overture's published
// tiles, with one rule sheet for the world and one for a region. See the note
// next-F-globe-prototype.md (kept outside the repository).
import { Mesh, MeshBasicMaterial, SphereGeometry } from 'three';
import { numberOf } from './address';
import { unitToLonLat } from './overture';
import { worldSheet, type Region, type Sheets } from './sheets';
import { detailLayers, type DetailLayer } from './detail';
import { settled } from './settled';
import { Tiles } from './tiles';
import { agentTools } from './tools';
import { View } from './view';
import { Globe } from './globe';
import { Flight } from './flight';
import { GLOBE_ABOVE_M, Handover } from './handover';
import { NearMark, keepMark } from './near-mark';
import { shiftPoint } from './scene-frame';
import { explainSection } from './explain';
import { patchSet, patchText, readPatchFile, type PatchFile } from './patches';
import { regions } from './places';
import {
  Panel,
  awaySection,
  changeSection,
  creditOf,
  detailSection,
  goneSection,
  mb,
  patchesSection,
  placeSection,
  previewSection,
  regionSection,
  rulesSection,
  tilesSection,
  levelsSection,
  type PanelApp,
  type PanelState,
} from './panel';

const params = new URLSearchParams(location.search);
type Range = readonly [least: number, most: number];
const number = (name: string, fallback: number, range: Range) =>
  numberOf(params, name, fallback, range);
const count = (name: string, fallback: number, range: Range) =>
  numberOf(params, name, fallback, range, true);

const settings = {
  release: params.get('release') ?? '2026-12-16.0',
  // `rings`: the first rule, a fixed square of tiles round the target.
  select: params.get('select') === 'rings' ? ('rings' as const) : ('levels' as const),
  near: count('near', 1, [0, 16]),
  far: count('far', 2, [0, 16]),
  useCache: params.get('cache') !== '0',
  // Three at most: with four, a camera that moves over Shinjuku while tiles load brought the page and its
  // workers to 2.7 GB of the 4 GB of JavaScript heap they share, where a near detail needs room.
  workers: count(
    'workers',
    Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 2)),
    [1, 8],
  ),
  // The near detail: on how many tiles, which layers, how fine a terrain grid.
  detail: count('detail', 1, [0, 9]),
  layers: (params.get('layers')?.split(',') ?? [...detailLayers]).filter((name) =>
    (detailLayers as readonly string[]).includes(name),
  ) as DetailLayer[],
  cells: count('cells', 160, [40, 320]),
  landCover: params.get('cover') === '1',
  crowns: params.get('crowns') === 'kit' ? ('kit' as const) : ('model' as const),
  // `quarter`: a tile's near detail is built in four blocks, the nearest first.
  block: params.get('block') === 'quarter' ? ('quarter' as const) : ('tile' as const),
};

const mark = new NearMark(() => sessionStorage);

const state: PanelState = {
  sheets: { world: structuredClone(worldSheet) },
  mode: 'globe',
  editing: 'world',
  cacheText: '',
  patchFiles: [],
  refusedPatches: [],
  endedAt: mark.left,
};
const tiles = new Tiles(state.sheets, settings);
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const view = new View(canvas, tiles);
if (params.get('look') === 'plain') view.setLook('plain');
// The shader programs are compiled in the background from here on, before any tile comes; what joins
// the scene waits for its own.
tiles.programs = view.programs;
void view.warmUp();
const divider = document.querySelector<HTMLElement>('#divider')!;
const marker = new Mesh(
  new SphereGeometry(3, 16, 12),
  new MeshBasicMaterial({ color: 0xd2452f, depthTest: false }),
);
marker.visible = false;
marker.renderOrder = 10;
view.scene.add(marker);

const globe = new Globe(document.querySelector<HTMLElement>('#map')!, settings.release, {
  onRegion: (polygon) => {
    setRegion({ name: 'Drawn region', polygon, sheet: state.sheets.region?.sheet ?? {} });
    render();
  },
  async isGone(theme) {
    const gone = await tiles.fetcher.lookFor(theme);
    render();
    return !!gone;
  },
});
tiles.fetcher.whenBack((theme) => globe.reread.back(theme));

function show(next: 'globe' | 'view') {
  state.mode = next;
  document.body.dataset.mode = next;
  if (next === 'globe') globe.resize();
  render();
}

/** The camera of a place that is entered. */
const opening = () => ({
  distance: number('dist', 900, [30, 2 * GLOBE_ABOVE_M]),
  pitch: number('pitch', 38, [1, 90]),
  bearing: number('bearing', 20, [-360, 360]),
});

function enter(lon: number, lat: number, name?: string) {
  endFlight();
  state.place = { lon, lat, name };
  state.picked = undefined;
  marker.visible = false;
  tiles.clearBefore();
  tiles.enter(lon, lat);
  const { distance, pitch, bearing } = opening();
  view.reset(distance, pitch, bearing);
  show('view');
}

// Far out the globe takes the 3D view's place, and the reverse. `handover=0` keeps the side that
// was chosen, for pictures of one side at the other's distance.
const handsOver = params.get('handover') !== '0';
const handover = new Handover({
  view,
  globe,
  mode: () => state.mode,
  show: (mode) => {
    if (mode === 'view') {
      // The place the camera came down to. A flight has set its own, with its name.
      if (!flight.on) {
        const { lon, lat } = view.at();
        state.place = { lon, lat };
      }
      state.picked = undefined;
      marker.visible = false;
    }
    show(mode);
  },
  // Only the globe has a region drawn on it: "Enter 3D here" may leave the drawing unfinished.
  held: () => state.mode === 'globe' && globe.drawing,
});

/** Beyond this distance the map is made ready under the 3D view: its first tiles take seconds. */
const MAP_AHEAD_M = 60_000;
/** The pause between two poses it is given, milliseconds. */
const MAP_AHEAD_MS = 1000;
let mapAhead: { at: number; pose: string } | undefined;
function keepMapAhead(now: number) {
  // While a hand-over runs it sets both sides itself.
  if (state.mode !== 'view' || view.element.style.display === 'block') return;
  const pose = view.at();
  if (pose.distance < MAP_AHEAD_M) {
    if (mapAhead) globe.element.style.display = '';
    mapAhead = undefined;
    return;
  }
  const text = Object.values(pose)
    .map((value) => value.toPrecision(5))
    .join(' ');
  if (mapAhead && (now - mapAhead.at < MAP_AHEAD_MS || mapAhead.pose === text)) return;
  mapAhead = { at: now, pose: text };
  globe.element.style.display = 'block';
  globe.goTo(pose);
}

const flight = new Flight({ view, globe, mode: () => state.mode, show, handover });
const endFlight = () => flight.end();
function flyTo(lon: number, lat: number, name?: string) {
  state.place = { lon, lat, name };
  flight.begin({ lon, lat, ...opening() });
  render();
}
// Whoever takes the camera has it.
for (const element of [canvas, document.querySelector<HTMLElement>('#map')!])
  for (const type of ['pointerdown', 'wheel', 'keydown'])
    element.addEventListener(type, endFlight, { capture: true, passive: true });

const keptMark = keepMark(mark, () => tiles.nearBuilding(), document, window);
view.onFrame = (now) => {
  keptMark();
  flight.follow(now);
  if (handsOver) {
    handover.update(now);
    keepMapAhead(now);
  }
  flight.settle();
};
view.onShift = (by) => {
  const { x, z } = shiftPoint(by, marker.position);
  marker.position.set(x, marker.position.y, z);
};

function setRegion(region: Region | undefined) {
  state.sheets = { ...state.sheets, region };
  if (region) state.editing = 'region';
  else state.editing = 'world';
  globe.showRegion(region?.polygon);
  apply();
}

/** What an agent asks and proposes (tools.ts). A preview is drawn as an edit is, and is not in the panel's
 * rules; an edit made there takes its place. */
const tools = agentTools({
  inForce: () => tiles.inForce(),
  held: () => tiles.held(),
  put(sheets, patches, how) {
    tiles.clearBefore();
    tiles.setSheets(sheets, patches);
    // Once it is dropped the picture is the one from before, over its whole width.
    view.split = how === 'preview' ? 0.5 : 0;
    render();
  },
});

/** Sends the sheets to the tiles: those the change reaches are built again. On the globe too, or the 3D
 * view would come with the rules it was left with. */
function apply() {
  // Not those of a preview.
  const { patches } = tools.base();
  tiles.clearBefore();
  tiles.setSheets(structuredClone(state.sheets), patches);
  view.split = state.mode === 'view' ? 0.5 : 0;
  render();
}

async function refreshCache() {
  const stats = await tiles.cache('stats');
  state.cacheText = `${stats.tiles} tiles, ${mb(stats.bytes)}`;
  render();
}

// --- Patch files (patches.ts) ---

/** Puts patch files in the place of those in force. */
function setPatches(files: readonly PatchFile[]) {
  const set = patchSet(files);
  state.patchFiles = set.files;
  state.refusedPatches = [];
  tiles.clearBefore();
  // The sheets the tiles have, without a preview's: the panel's may hold an edit that is not applied.
  tiles.setSheets(tools.base().sheets, set);
  // As `apply`: the 3D view does not come back cut in two.
  if (state.mode === 'globe') view.split = 0;
  render();
}

/** Reads patch files and adds them to those in force. One that is refused changes nothing, and the
 * panel says why. */
async function readPatches(sources: readonly { name: string; text(): Promise<string> }[]) {
  const refused: string[] = [];
  const read = await Promise.all(
    sources.map(async ({ name, text }) => {
      try {
        return [readPatchFile(await text())];
      } catch (error) {
        refused.push(`${name.slice(0, 80)}: ${(error as Error).message}`);
        return [];
      }
    }),
  );
  const files = read.flat();
  if (files.length) setPatches([...state.patchFiles, ...files]);
  state.refusedPatches = refused;
  render();
}

/** A patch file is waited for no longer than this, milliseconds. */
const PATCHES_MS = 10_000;
const patchesAt = (url: string) => ({
  name: url,
  text: async () => {
    const response = await fetch(url, {
      credentials: 'omit',
      signal: AbortSignal.timeout(PATCHES_MS),
    });
    if (!response.ok) throw new Error(`status ${response.status}`);
    return patchText(response);
  },
});

const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;
document.addEventListener('dragover', (event) => {
  if (hasFiles(event)) event.preventDefault();
});
document.addEventListener('drop', (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  void readPatches(
    [...event.dataTransfer!.files].map((file) => ({
      name: file.name,
      text: () => patchText(file),
    })),
  );
});

/** Moves the cut between before and after. */
function setSplit(share: number) {
  view.split = share;
  divider.hidden = !(tiles.hasBefore && view.split > 0);
  divider.style.left = `${view.split * canvas.clientWidth}px`;
  view.redraw();
}

const app: PanelApp = {
  state,
  settings,
  tiles,
  view,
  globe,
  render,
  // A button of the panel: it ends a flight, which would change the side again.
  show: (side) => flight.press(side),
  enter,
  flyTo: handsOver ? flyTo : undefined,
  apply,
  setRegion,
  refreshCache,
  setPatches,
  setSplit,
};
// The panel, top to bottom.
const panel = new Panel(document.querySelector<HTMLElement>('#panel')!, [
  placeSection(app),
  goneSection(app),
  awaySection(app),
  // High up, where it is seen without scrolling.
  previewSection(() => tools.previewed()),
  tilesSection(app),
  levelsSection(app),
  detailSection(app),
  rulesSection(app),
  changeSection(app),
  regionSection(app),
  patchesSection(app),
  explainSection(() => state.picked),
]);

function render() {
  // A new rule or patch shows in the explanation when it shows in the building.
  if (state.picked) state.picked = tiles.explain(state.picked.explanation.ref) ?? state.picked;
  panel.render(tiles.report());
  // Whom the patch files name that are drawn, a preview's too, is said where the map's sources are.
  const credit = creditOf(tiles.inForce().patches?.files ?? []);
  const element = document.querySelector('#patch-credit')!;
  if (element.textContent !== credit) element.textContent = credit;
  divider.hidden = !(state.mode === 'view' && tiles.hasBefore && view.split > 0);
  divider.style.left = `${view.split * canvas.clientWidth}px`;
}

// A click that is not the end of a drag explains the building under it.
let down: { x: number; y: number } | undefined;
canvas.addEventListener('pointerdown', (event) => (down = { x: event.clientX, y: event.clientY }));
canvas.addEventListener('pointerup', (event) => {
  if (!down || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) return;
  const ray = view.ray(event.clientX, event.clientY);
  const found = tiles.pick(ray.origin, ray.direction);
  if (!found) {
    state.picked = undefined;
    marker.visible = false;
  } else {
    state.picked = tiles.explain(found.ref);
    marker.position.set(found.at.x, found.at.y, found.at.z);
    marker.scale.setScalar(Math.max(0.6, view.pose().distance / 500));
    marker.visible = true;
  }
  view.redraw();
  render();
});

let timer = 0;
const base = tiles.onChange;
tiles.onChange = () => {
  base();
  if (!timer)
    timer = window.setTimeout(() => {
      timer = 0;
      render();
      if (tiles.pending().complete === 0) void refreshCache();
    }, 120);
};

// What the measurement and picture scripts drive.
const api = {
  tiles,
  view,
  globe,
  /** The side the page shows. */
  mode: () => state.mode,
  report: () => tiles.report(),
  /** Why a building that is drawn looks as it does, by its ref: data that JSON can hold. With
   * `rebuilding` while it is still drawn by the rules and patches before the last change. */
  explain: (ref: string) => {
    const { explanation, rebuilding } = tiles.explain(ref) ?? {};
    return explanation && { ...explanation, ...(rebuilding && { rebuilding }) };
  },
  enter,
  flyTo,
  show,
  apply,
  setSheets(next: Sheets) {
    state.sheets = structuredClone(next);
    apply();
  },
  sheets: () => structuredClone(state.sheets),
  setRegion,
  centreLonLat: () => {
    const pose = view.pose();
    const [ux, uy] = tiles.toUnit(pose.x, pose.z);
    return unitToLonLat(ux, uy);
  },
  idle: () => tiles.pending().complete === 0,
  settled: () => settled({ flight, handover, tiles, view }),
  settings,
  tools,
};
(window as unknown as { globe: typeof api }).globe = api;

const regionParam = params.get('region');
if (regionParam) {
  const preset = regions.find((r) => r.id === regionParam);
  if (preset)
    state.sheets = {
      ...state.sheets,
      region: { name: preset.name, polygon: preset.polygon, sheet: {} },
    };
  tiles.sheets = structuredClone(state.sheets);
  globe.showRegion(state.sheets.region?.polygon);
  if (state.sheets.region) state.editing = 'region';
}
// The tiles are asked for once the patches are here, or every patched one would be built twice.
if (params.has('patches')) await readPatches(params.getAll('patches').map(patchesAt));
if (params.has('lat') && params.has('lon'))
  enter(
    number('lon', 0, [-180, 180]),
    number('lat', 0, [-85, 85]),
    params.get('name') ?? undefined,
  );
else show('globe');
