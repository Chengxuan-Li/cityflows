// Prototype (not for main): any place on Earth in CityFlows's 3D view, from Overture's published
// tiles, with one rule sheet for the world and one for a region. See the note
// next-F-globe-prototype.md (kept outside the repository).
import { Mesh, MeshBasicMaterial, SphereGeometry } from 'three';
import { unitToLonLat } from './overture';
import { worldSheet, type Region, type Sheets } from './sheets';
import { detailLayers, type DetailLayer } from './detail';
import { Tiles } from './tiles';
import { View } from './view';
import { Globe } from './globe';
import { regions } from './places';
import {
  Panel,
  buildingSection,
  changeSection,
  detailSection,
  esc,
  mb,
  placeSection,
  regionSection,
  rulesSection,
  tilesSection,
  type PanelApp,
  type PanelState,
} from './panel';

const params = new URLSearchParams(location.search);
const number = (name: string, fallback: number) =>
  params.has(name) && Number.isFinite(Number(params.get(name)))
    ? Number(params.get(name))
    : fallback;

const settings = {
  release: params.get('release') ?? '2026-12-16.0',
  // `rings`: the first rule, a fixed square of tiles round the target.
  select: params.get('select') === 'rings' ? ('rings' as const) : ('levels' as const),
  near: number('near', 1),
  far: number('far', 2),
  useCache: params.get('cache') !== '0',
  workers: number('workers', Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2))),
  // The near detail: on how many tiles, which layers, how fine a terrain grid.
  detail: number('detail', 1),
  layers: (params.get('layers')?.split(',') ?? [...detailLayers]).filter((name) =>
    (detailLayers as readonly string[]).includes(name),
  ) as DetailLayer[],
  cells: number('cells', 160),
  landCover: params.get('cover') === '1',
  crowns: params.get('crowns') === 'kit' ? ('kit' as const) : ('model' as const),
};

const state: PanelState = {
  sheets: { world: structuredClone(worldSheet) },
  explained: '',
  mode: 'globe',
  editing: 'world',
  cacheText: '',
};
const tiles = new Tiles(state.sheets, settings);
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const view = new View(canvas, tiles);
if (params.get('look') === 'plain') view.setLook('plain');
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
});

function show(next: 'globe' | 'view') {
  state.mode = next;
  document.body.dataset.mode = next;
  if (next === 'globe') globe.resize();
  render();
}

function enter(lon: number, lat: number, name?: string) {
  state.place = { lon, lat, name };
  state.explained = '';
  marker.visible = false;
  tiles.clearBefore();
  tiles.enter(lon, lat);
  view.reset(number('dist', 900), number('pitch', 38), number('bearing', 20));
  show('view');
}

function setRegion(region: Region | undefined) {
  state.sheets = { ...state.sheets, region };
  if (region) state.editing = 'region';
  else state.editing = 'world';
  globe.showRegion(region?.polygon);
  if (state.mode === 'view') apply();
}

/** Sends the sheets to the tiles: those the change reaches are built again. */
function apply() {
  tiles.clearBefore();
  tiles.setSheets(structuredClone(state.sheets));
  view.split = 0.5;
  render();
}

async function refreshCache() {
  const stats = await tiles.cache('stats');
  state.cacheText = `${stats.tiles} tiles, ${mb(stats.bytes)}`;
  render();
}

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
  show,
  enter,
  apply,
  setRegion,
  refreshCache,
  setSplit,
};
// The panel, top to bottom.
const panel = new Panel(document.querySelector<HTMLElement>('#panel')!, [
  placeSection(app),
  tilesSection(app),
  detailSection(app),
  rulesSection(app),
  changeSection(app),
  regionSection(app),
  buildingSection(app),
]);

function render() {
  panel.render(tiles.report());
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
    state.explained = '';
    marker.visible = false;
  } else {
    const { pick, tile } = found;
    const fact = (label: string, value: unknown) =>
      value === undefined ? '' : `<tr><td>${label}</td><td>${esc(value)}</td></tr>`;
    const why = (label: string, w: (typeof pick.why)['height']) =>
      `<tr><td>${label}</td><td><b>${esc(w.value)}</b><br/><span class="${w.source}">${
        w.source === 'mapped'
          ? 'mapped'
          : `estimated by the rule <code>${esc(w.rule)}</code>${w.scope ? ` of the sheet “${esc(w.scope)}”` : ''}`
      }</span></td></tr>`;
    state.explained = `
      <table>
        ${fact('Name', pick.name)}
        <tr><td>Ref</td><td><code>${esc(pick.ref)}</code></td></tr>
        <tr><td>Overture id</td><td><code>${esc(pick.gers)}</code></td></tr>
        ${fact('Source', `${pick.dataset}${pick.updated ? `, object last edited ${pick.updated.slice(0, 10)}` : ''}`)}
        ${fact('Kind', pick.facts.sub)}
        ${fact('Mapped floors', pick.facts.levels)}
        ${fact('Mapped roof height', pick.facts.roofHeightM)}
        ${fact('Mapped colour', pick.facts.colour)}
        ${fact('Parts', pick.parts || undefined)}
        ${why('Height', pick.why.height)}
        ${why('Roof', pick.why.roof)}
        ${fact('Scope', pick.scope ?? 'world')}
        ${fact('Drawn by tile', `${tile.z}/${tile.x}/${tile.y}`)}
      </table>`;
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
  report: () => tiles.report(),
  enter,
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
  /** Every tile drawn and every near detail in (or failed). */
  settled: () =>
    tiles.pending().complete === 0 && tiles.report().detailPending === 0 && tiles.running() === 0,
  settings,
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
if (params.has('lat') && params.has('lon'))
  enter(number('lon', 0), number('lat', 0), params.get('name') ?? undefined);
else show('globe');
