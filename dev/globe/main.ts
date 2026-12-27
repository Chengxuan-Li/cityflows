// Prototype (not for main): any place on Earth in CityFlows's 3D view, from Overture's published
// tiles, with one rule sheet for the world and one for a region. See the note
// next-F-globe-prototype.md (kept outside the repository).
import { Mesh, MeshBasicMaterial, SphereGeometry } from 'three';
import { unitToLonLat } from './overture';
import { roofChoices, worldSheet, type Region, type Sheet, type Sheets } from './sheets';
import { detailLayers, type DetailLayer } from './detail';
import { Tiles } from './tiles';
import { View } from './view';
import { Globe } from './globe';
import { places, regions } from './places';

const params = new URLSearchParams(location.search);
const number = (name: string, fallback: number) =>
  params.has(name) && Number.isFinite(Number(params.get(name)))
    ? Number(params.get(name))
    : fallback;

const settings = {
  release: params.get('release') ?? '2026-12-16.0',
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

let sheets: Sheets = { world: structuredClone(worldSheet) };
const tiles = new Tiles(sheets, settings);
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const view = new View(canvas, tiles);
if (params.get('look') === 'plain') view.setLook('plain');
const panel = document.querySelector<HTMLElement>('#panel')!;
const divider = document.querySelector<HTMLElement>('#divider')!;
const marker = new Mesh(
  new SphereGeometry(3, 16, 12),
  new MeshBasicMaterial({ color: 0xd2452f, depthTest: false }),
);
marker.visible = false;
marker.renderOrder = 10;
view.scene.add(marker);

let place: { lon: number; lat: number; name?: string } | undefined;
let explained = '';
let mode: 'globe' | 'view' = 'globe';
/** Which sheet the controls edit. */
let editing: 'region' | 'world' = 'world';

const globe = new Globe(document.querySelector<HTMLElement>('#map')!, settings.release, {
  onRegion: (polygon) => {
    setRegion({ name: 'Drawn region', polygon, sheet: sheets.region?.sheet ?? {} });
    render();
  },
});

function show(next: 'globe' | 'view') {
  mode = next;
  document.body.dataset.mode = next;
  if (next === 'globe') globe.resize();
  render();
}

function enter(lon: number, lat: number, name?: string) {
  place = { lon, lat, name };
  explained = '';
  marker.visible = false;
  tiles.clearBefore();
  tiles.enter(lon, lat);
  view.reset(number('dist', 900), number('pitch', 38), number('bearing', 20));
  show('view');
}

function setRegion(region: Region | undefined) {
  sheets = { ...sheets, region };
  if (region) editing = 'region';
  else editing = 'world';
  globe.showRegion(region?.polygon);
  if (mode === 'view') apply();
}

/** Sends the sheets to the tiles: those the change reaches are built again. */
function apply() {
  tiles.clearBefore();
  tiles.setSheets(structuredClone(sheets));
  view.split = 0.5;
  render();
}

const fmt = (ms: number | undefined) => (ms === undefined ? '…' : `${(ms / 1000).toFixed(2)} s`);
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(0)} MB`;
const esc = (text: unknown) =>
  String(text).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!,
  );

let cacheText = '';
async function refreshCache() {
  const stats = await tiles.cache('stats');
  cacheText = `${stats.tiles} tiles, ${mb(stats.bytes)}`;
  render();
}

function current(): Sheet {
  return editing === 'region' && sheets.region
    ? { ...sheets.world, ...sheets.region.sheet }
    : sheets.world;
}

function edit<K extends keyof Sheet>(key: K, value: Sheet[K]) {
  if (editing === 'region' && sheets.region)
    sheets = {
      ...sheets,
      region: { ...sheets.region, sheet: { ...sheets.region.sheet, [key]: value } },
    };
  else sheets = { ...sheets, world: { ...sheets.world, [key]: value } };
}

/** The near detail: what each layer cost in the tiles that have it, and a switch for each. */
function detailHtml(report: ReturnType<Tiles['report']>) {
  const choice = `<p class="row"><label>Near detail on <select data-do="detail">${[0, 1, 2, 4, 6, 9]
    .map(
      (count) =>
        `<option value="${count}" ${settings.detail === count ? 'selected' : ''}>${count ? `the ${count} nearest tile${count > 1 ? 's' : ''}` : 'no tile'}</option>`,
    )
    .join('')}</select></label></p>`;
  if (!settings.detail) return `<h2>Near detail</h2>${choice}`;
  const done = report.tiles.flatMap((tile) =>
    tile.detailState === 'done' && tile.detailStats ? [tile] : [],
  );
  const failed = report.tiles.filter((tile) => tile.detailState === 'failed');
  const ms: Record<string, number> = {},
    bytes: Record<string, number> = {},
    triangles: Record<string, number> = {};
  for (const tile of done) {
    for (const [stage, took] of Object.entries(tile.detailStats!.stages)) {
      const layer = stage.split(':')[0]!;
      ms[layer] = (ms[layer] ?? 0) + took;
    }
    for (const [layer, size] of Object.entries(tile.detailStats!.sizes)) {
      bytes[layer] = (bytes[layer] ?? 0) + size.bytes;
      triangles[layer] = (triangles[layer] ?? 0) + size.triangles;
    }
  }
  const n = Math.max(1, done.length);
  const total = done.reduce((sum, tile) => sum + tile.detailStats!.totalMs, 0);
  const slowest = Math.max(0, ...done.map((tile) => tile.detailDoneMs ?? 0));
  return `<h2>Near detail</h2>${choice}
    <p class="muted">${done.length} of ${report.detailWanted} tiles${failed.length ? `, ${failed.length} failed` : ''}. Times are a tile's average in a worker.</p>
    <table>
      <tr><td>Shared work (import, network, heights)</td><td>${fmt((ms.core ?? 0) / n)}</td><td></td></tr>
      ${detailLayers
        .filter((layer) => settings.layers.includes(layer))
        .map(
          (layer) =>
            `<tr><td><label><input type="checkbox" data-layer="${layer}" ${tiles.shown.has(layer) ? 'checked' : ''}/> ${layer}</label></td><td>${fmt((ms[layer] ?? 0) / n)}</td><td>${((triangles[layer] ?? 0) / n / 1000).toFixed(0)} k tri, ${mb((bytes[layer] ?? 0) / n)}</td></tr>`,
        )
        .join('')}
      <tr><td>All of it, a tile</td><td>${fmt(total / n)}</td><td></td></tr>
      <tr><td>Slowest tile, asked to drawn</td><td>${fmt(slowest || undefined)}</td><td></td></tr>
    </table>
    ${failed.map((tile) => `<p class="muted">${esc(tile.tile)}: ${esc(tile.detailError ?? '')}</p>`).join('')}`;
}

function render() {
  const report = tiles.report();
  const stats = report.tiles.flatMap((tile) => (tile.stats ? [tile.stats] : []));
  const sum = (key: 'buildings' | 'osm' | 'other' | 'triangles' | 'bytes' | 'trees') =>
    stats.reduce((total, s) => total + (s[key] ?? 0), 0);
  const hits = stats.filter((s) => s.cache === 'hit').length;
  const sheet = current();
  const shares = sheet['roof.shape'];
  const change = report.lastChange;
  const where = place
    ? `${place.name ? `${esc(place.name)} · ` : ''}${place.lat.toFixed(4)}, ${place.lon.toFixed(4)}`
    : 'no place chosen';
  panel.innerHTML = `
    <h1>Globe prototype</h1>
    <p class="row">
      <button data-do="globe" ${mode === 'globe' ? 'disabled' : ''}>Globe</button>
      <button data-do="enter" ${mode === 'view' ? 'disabled' : ''}>Enter 3D here</button>
      <select data-do="place"><option value="">Test places…</option>${places
        .map((p, i) => `<option value="${i}">${esc(p.name)}</option>`)
        .join('')}</select>
    </p>
    <p class="muted">${where}</p>
    <p class="row">
      <label>Look <select data-do="look">
        <option value="model" ${view.style === 'model' ? 'selected' : ''}>Model city</option>
        <option value="plain" ${view.style === 'plain' ? 'selected' : ''}>Plain</option>
      </select></label>
    </p>
    ${
      mode === 'view'
        ? `<h2>Tiles</h2>
    <table>
      <tr><td>First view, tile under the camera</td><td>${fmt(report.firstViewCentreMs)}</td></tr>
      <tr><td>First view, the near tiles</td><td>${fmt(report.firstViewNearMs)}</td></tr>
      <tr><td>Complete, the near tiles</td><td>${fmt(report.completeNearMs)}</td></tr>
      <tr><td>Complete, all tiles</td><td>${fmt(report.completeAllMs)}</td></tr>
      <tr><td>Tiles</td><td>${report.tiles.length} (${hits} from the cache)</td></tr>
      <tr><td>Buildings</td><td>${sum('buildings').toLocaleString()} (${sum('osm').toLocaleString()} with an OSM id)</td></tr>
      <tr><td>Trees</td><td>${sum('trees').toLocaleString()}</td></tr>
      <tr><td>Triangles, buffers</td><td>${(sum('triangles') / 1e6).toFixed(2)} M, ${mb(sum('bytes'))}</td></tr>
      <tr><td>Cache</td><td>${cacheText || '…'} <button data-do="clear">Clear</button></td></tr>
    </table>`
        : ''
    }
    ${mode === 'view' ? detailHtml(report) : ''}
    <h2>Rules</h2>
    <p class="row">
      <label><input type="radio" name="scope" value="world" ${editing === 'world' ? 'checked' : ''}/> World</label>
      <label><input type="radio" name="scope" value="region" ${editing === 'region' ? 'checked' : ''} ${sheets.region ? '' : 'disabled'}/> ${esc(sheets.region?.name ?? 'Region (none)')}</label>
    </p>
    <p class="muted">A rule fills what the map leaves open. A mapped height or roof shape is never changed.</p>
    <table class="rules">
      ${roofChoices
        .filter((choice) => ['flat', 'gabled', 'hipped'].includes(choice))
        .map(
          (choice) =>
            `<tr><td>Roof: ${choice}</td><td><input type="range" min="0" max="1" step="0.05" data-share="${choice}" value="${shares[choice] ?? 0}"/></td><td>${Math.round(
              ((shares[choice] ?? 0) /
                Math.max(
                  1e-9,
                  Object.values(shares).reduce((a, b) => a + (b ?? 0), 0),
                )) *
                100,
            )} %</td></tr>`,
        )
        .join('')}
      <tr><td>Default height</td><td><input type="number" min="3" max="60" step="0.5" data-rule="height.default" value="${sheet['height.default']}"/></td><td>m</td></tr>
      <tr><td>Storey height</td><td><input type="number" min="2" max="6" step="0.1" data-rule="storey.height" value="${sheet['storey.height']}"/></td><td>m</td></tr>
    </table>
    <p class="row">
      <button data-do="apply" ${mode === 'view' ? '' : 'disabled'}>Apply</button>
      <button data-do="reset">Reset rules</button>
    </p>
    ${
      change
        ? `<p class="result">${change.buildings.toLocaleString()} buildings changed in ${change.tiles} tiles; ${change.kept} tiles were left alone. Redrawn in ${fmt(change.ms)}.</p>
    <p class="row"><label>Before <input type="range" min="0" max="1" step="0.01" data-do="split" value="${view.split}"/> After</label></p>`
        : ''
    }
    <h2>Region</h2>
    <p class="row">
      <select data-do="region"><option value="">${sheets.region ? esc(sheets.region.name) : 'Choose a region…'}</option>${regions
        .map((r, i) => `<option value="${i}">${esc(r.name)}</option>`)
        .join('')}<option value="here">2 km square round this place</option></select>
      <button data-do="draw" ${mode === 'globe' ? '' : 'disabled'}>${globe.drawing ? 'Finish drawing' : 'Draw on the globe'}</button>
      <button data-do="noregion" ${sheets.region ? '' : 'disabled'}>Remove</button>
    </p>
    <h2>Building</h2>
    <div class="explain">${explained || '<p class="muted">Click a building in the 3D view.</p>'}</div>
  `;
  divider.hidden = !(mode === 'view' && tiles.hasBefore && view.split > 0);
  divider.style.left = `${view.split * canvas.clientWidth}px`;
}

panel.addEventListener('change', (event) => {
  const target = event.target as HTMLInputElement | HTMLSelectElement;
  if (target.dataset.layer) {
    tiles.show(target.dataset.layer as DetailLayer, (target as HTMLInputElement).checked);
    return view.redraw();
  }
  if (target.name === 'scope') {
    editing = target.value as typeof editing;
    return render();
  }
  if (target.dataset.share) {
    edit('roof.shape', {
      ...current()['roof.shape'],
      [target.dataset.share]: Number(target.value),
    });
    return render();
  }
  if (target.dataset.rule) {
    edit(target.dataset.rule as 'height.default' | 'storey.height', Number(target.value));
    return render();
  }
  if (target.dataset.do === 'detail') {
    tiles.setDetail(Number(target.value));
    return render();
  }
  if (target.dataset.do === 'look') {
    view.setLook(target.value === 'plain' ? 'plain' : 'model');
    return;
  }
  if (target.dataset.do === 'place' && target.value) {
    const chosen = places[Number(target.value)]!;
    globe.flyTo(chosen.lon, chosen.lat, 13);
    place = chosen;
    if (mode === 'view') enter(chosen.lon, chosen.lat, chosen.name);
    else render();
  }
  if (target.dataset.do === 'region' && target.value) {
    if (target.value === 'here') {
      const centre = place ?? globe.centre();
      const dLat = 1 / 111.32,
        dLon = dLat / Math.cos((centre.lat * Math.PI) / 180);
      setRegion({
        name: 'Square round this place',
        polygon: [
          [centre.lon - dLon, centre.lat - dLat],
          [centre.lon + dLon, centre.lat - dLat],
          [centre.lon + dLon, centre.lat + dLat],
          [centre.lon - dLon, centre.lat + dLat],
        ],
        sheet: {},
      });
    } else {
      const chosen = regions[Number(target.value)]!;
      setRegion({ name: chosen.name, polygon: chosen.polygon, sheet: {} });
    }
    render();
  }
});

panel.addEventListener('input', (event) => {
  const target = event.target as HTMLInputElement;
  if (target.dataset.do !== 'split') return;
  view.split = Number(target.value);
  divider.hidden = !(tiles.hasBefore && view.split > 0);
  divider.style.left = `${view.split * canvas.clientWidth}px`;
  view.redraw();
});

panel.addEventListener('click', (event) => {
  const action = (event.target as HTMLElement).dataset.do;
  if (action === 'globe') show('globe');
  else if (action === 'enter') {
    const centre = globe.centre();
    enter(centre.lon, centre.lat, place && near(place, centre) ? place.name : undefined);
  } else if (action === 'apply') apply();
  else if (action === 'reset') {
    sheets = {
      world: structuredClone(worldSheet),
      ...(sheets.region && { region: { ...sheets.region, sheet: {} } }),
    };
    if (mode === 'view') apply();
    else render();
  } else if (action === 'clear') void tiles.cache('clear').then(refreshCache);
  else if (action === 'draw') {
    globe.draw(!globe.drawing);
    render();
  } else if (action === 'noregion') setRegion(undefined);
});

const near = (a: { lon: number; lat: number }, b: { lon: number; lat: number }) =>
  Math.abs(a.lon - b.lon) < 0.02 && Math.abs(a.lat - b.lat) < 0.02;

// A click that is not the end of a drag explains the building under it.
let down: { x: number; y: number } | undefined;
canvas.addEventListener('pointerdown', (event) => (down = { x: event.clientX, y: event.clientY }));
canvas.addEventListener('pointerup', (event) => {
  if (!down || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) return;
  const ray = view.ray(event.clientX, event.clientY);
  const found = tiles.pick(ray.origin, ray.direction);
  if (!found) {
    explained = '';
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
    explained = `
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
    sheets = structuredClone(next);
    apply();
  },
  sheets: () => structuredClone(sheets),
  setRegion,
  centreLonLat: () => {
    const pose = view.pose();
    const [ux, uy] = tiles.toUnit(pose.x, pose.z);
    return unitToLonLat(ux, uy);
  },
  idle: () => tiles.pending().complete === 0,
  /** Every tile drawn and every near detail in (or failed). */
  settled: () => tiles.pending().complete === 0 && tiles.report().detailPending === 0,
  settings,
};
(window as unknown as { globe: typeof api }).globe = api;

const regionParam = params.get('region');
if (regionParam) {
  const preset = regions.find((r) => r.id === regionParam);
  if (preset)
    sheets = { ...sheets, region: { name: preset.name, polygon: preset.polygon, sheet: {} } };
  tiles.sheets = structuredClone(sheets);
  globe.showRegion(sheets.region?.polygon);
  if (sheets.region) editing = 'region';
}
if (params.has('lat') && params.has('lon'))
  enter(number('lon', 0), number('lat', 0), params.get('name') ?? undefined);
else show('globe');
