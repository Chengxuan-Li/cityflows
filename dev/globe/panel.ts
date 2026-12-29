// Prototype (not for main): the panel beside the view, an ordered list of sections. Each writes
// its own HTML from the tiles' report and answers the events of its own controls. main.ts lists
// them in order and keeps the state they share.
import { detailLayers, type DetailLayer } from './detail';
import { esc, firstLine, firstLines } from './esc';
import type { Picked } from './explain';
import { themes } from './fetcher';
import type { Globe } from './globe';
import { morph } from './morph';
import { endedLine } from './near-mark';
import type { PatchFile } from './patches';
import type { StoreCounts } from './stored';
import { places, regions } from './places';
import { roofChoices, worldSheet, type Region, type Sheet, type Sheets } from './sheets';
import type { Settings, Tiles } from './tiles';
import type { View } from './view';

export type Report = ReturnType<Tiles['report']>;

export interface Section {
  id: string;
  html(report: Report): string;
  /** Every `change`, `input` and `click` of the panel, whichever section it came from. */
  on(event: Event): void;
}

/** What the page is at, as the sections read and set it. */
export interface PanelState {
  sheets: Sheets;
  place?: { lon: number; lat: number; name?: string };
  /** The building clicked last, explained. */
  picked?: Picked;
  mode: 'globe' | 'view';
  /** Which sheet the controls edit. */
  editing: 'region' | 'world';
  cacheText: string;
  /** The patch files in force, and why others were not taken. */
  patchFiles: readonly PatchFile[];
  refusedPatches: readonly string[];
  /** The tile the last visit was building near detail for when it ended, not in order (near-mark.ts). */
  endedAt?: string;
}

/** What main.ts lends the sections. */
export interface PanelApp {
  readonly state: PanelState;
  readonly settings: Settings;
  readonly tiles: Tiles;
  readonly view: View;
  readonly globe: Globe;
  render(): void;
  show(mode: 'globe' | 'view'): void;
  enter(lon: number, lat: number, name?: string): void;
  /** Flies to a place and on into the 3D view; absent while the page keeps to one side. */
  flyTo?(lon: number, lat: number, name?: string): void;
  apply(): void;
  setRegion(region: Region | undefined): void;
  refreshCache(): Promise<void>;
  /** Puts patch files in the place of those in force; none takes them all away. */
  setPatches(files: readonly PatchFile[]): void;
  /** Moves the cut between before and after. */
  setSplit(share: number): void;
}

const parseHtml = (html: string): Node => {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content;
};

export class Panel {
  private html = '';

  constructor(
    private readonly element: HTMLElement,
    readonly sections: readonly Section[],
    private readonly parse = parseHtml,
  ) {
    for (const type of ['change', 'input', 'click'])
      element.addEventListener(type, (event) => {
        // A control may stand elsewhere now than was written last.
        this.html = '';
        for (const section of sections) section.on(event);
      });
  }

  /** Called up to every 120 ms while tiles arrive: only what says something else than before is changed, so
   * that a control can be used meanwhile (morph.ts). */
  render(report: Report) {
    const html = this.sections
      .map((section) => `<div data-section="${section.id}">${section.html(report)}</div>`)
      .join('');
    if (html === this.html) return;
    this.html = html;
    morph(this.element, this.parse(html));
  }
}

export const fmt = (ms: number | undefined) =>
  ms === undefined ? '…' : `${(ms / 1000).toFixed(2)} s`;
export const mb = (bytes: number) => `${(bytes / 1e6).toFixed(0)} MB`;

type Control = HTMLInputElement | HTMLSelectElement;
/** The control an event came from, and the `data-do` that names what it does. */
const controlOf = (event: Event) => {
  const target = event.target as Control;
  return { target, action: target.dataset.do };
};

const near = (a: { lon: number; lat: number }, b: { lon: number; lat: number }) =>
  Math.abs(a.lon - b.lon) < 0.02 && Math.abs(a.lat - b.lat) < 0.02;

/** The heading: globe or 3D view, the test places and the look. */
export const placeSection = (app: PanelApp): Section => ({
  id: 'place',
  html() {
    const { view } = app;
    const { mode, place } = app.state;
    const where = place
      ? `${place.name ? `${esc(place.name)} · ` : ''}${place.lat.toFixed(4)}, ${place.lon.toFixed(4)}`
      : 'no place chosen';
    return `<h1>Globe prototype</h1>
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
        <option value="model" ${view.chosenLook === 'model' ? 'selected' : ''}>Model city</option>
        <option value="plain" ${view.chosenLook === 'plain' ? 'selected' : ''}>Plain</option>
      </select></label>
    </p>`;
  },
  on(event) {
    const { globe, view, state } = app;
    const { target, action } = controlOf(event);
    if (event.type === 'click') {
      if (action === 'globe') app.show('globe');
      else if (action === 'enter') {
        const centre = globe.centre();
        const { place } = state;
        app.enter(centre.lon, centre.lat, place && near(place, centre) ? place.name : undefined);
      }
    }
    if (event.type !== 'change') return;
    if (action === 'look')
      void view.changeLook(target.value === 'plain' ? 'plain' : 'model').then(app.render);
    if (action === 'place' && target.value) {
      const chosen = places[Number(target.value)]!;
      // The list is one of things to do: the same place can be chosen again.
      target.value = '';
      state.place = chosen;
      if (state.mode === 'view') app.enter(chosen.lon, chosen.lat, chosen.name);
      else if (app.flyTo) app.flyTo(chosen.lon, chosen.lat, chosen.name);
      else {
        globe.flyTo(chosen.lon, chosen.lat, 13);
        app.render();
      }
    }
  },
});

/** That the release is gone from Overture's server: the page is bare then, and not since the world is. */
export const goneSection = (app: PanelApp): Section => ({
  id: 'gone',
  html({ gone }) {
    if (!gone) return '';
    return `<p class="result"><b>Release ${esc(app.settings.release)} cannot be read any more:</b> ${esc(gone)}. Only what this browser has kept of it is drawn. Overture takes a release off its server some weeks after it came out; open the page with <code>?release=</code> and the name of a newer one.</p>`;
  },
  on() {},
});

/** Which of Overture's archives do not answer, and since when: the tiles that are made of them wait. A height
 * tile that does not come fails its tile, which is told under the levels. */
export const awaySection = (app: PanelApp): Section => ({
  id: 'away',
  html({ away }) {
    if (app.state.mode !== 'view' || !away.length) return '';
    const names = away.map(({ theme }) => `"${theme}"`);
    const server = 'Overture’s server (tiles.overturemaps.org)';
    const what =
      names.length === themes.length
        ? `${server} has`
        : names.length > 1
          ? `The archives ${names.join(' and ')} on ${server} have`
          : `The archive ${names[0]} on ${server} has`;
    const since = new Date(Math.min(...away.map((one) => one.since))).toLocaleTimeString('en-GB');
    return `<p class="result"><b>${esc(what)} not answered since ${since}:</b> ${esc(firstLine(away[0]!.reason))}. The tiles that wait for it are asked for again until they come.</p>`;
  },
  on() {},
});

/** The shader programs: how many there are, and what did not go as it should (warm.ts `report`). */
export const programRows = (programs: Report['programs']) => {
  if (!programs) return '';
  const { kinds, ready, waiting, standIns, coldStandIns, failed, notAhead, parallel } = programs;
  const said = [
    [waiting, 'wait for theirs'],
    [standIns, 'drawn by stand-ins'],
    [coldStandIns, 'joined before their stand-ins were ready'],
    [failed, 'kinds failed'],
    [notAhead.length, 'kinds were not known ahead'],
  ] as const;
  const rest = said.filter(([count]) => count).map(([count, what]) => `${count} ${what}`);
  return `<tr><td>Shader programs</td><td>${programs.programs} (${parallel ? `${ready} of ${kinds} kinds ready` : `${kinds} kinds; readiness unknown: this browser cannot tell`})${rest.length ? `; ${rest.join('; ')}` : ''}</td></tr>`;
};

/** What stands for the near detail's trees (clumps.ts), by tile: with the trees in the clumps, all that
 * it has. */
export const treeRows = (tiles: Pick<Report['tiles'][number], 'tile' | 'detailTrees'>[]) =>
  tiles
    .flatMap(({ tile, detailTrees }) => {
      if (!detailTrees) return [];
      const n = (step: 'model-crown' | 'low-crown' | 'clump' | 'gathered') =>
        detailTrees[step].toLocaleString('en');
      return `<tr><td>Near trees of ${esc(tile)}</td><td>${n('model-crown')} model crowns, ${n('low-crown')} low crowns, ${n('clump')} clumps of ${n('gathered')} trees</td></tr>`;
    })
    .join('');

/** How long the tiles took and what they hold. */
export const tilesSection = (app: PanelApp): Section => ({
  id: 'tiles',
  html(report) {
    if (app.state.mode !== 'view') return '';
    const { cacheText } = app.state;
    const stats = report.tiles.flatMap((tile) => (tile.stats ? [tile.stats] : []));
    const sum = (key: 'buildings' | 'osm' | 'other' | 'triangles' | 'bytes' | 'trees') =>
      stats.reduce((total, s) => total + (s[key] ?? 0), 0);
    const hits = stats.filter((s) => s.cache === 'hit').length;
    return `<h2>Tiles</h2>
    <table>
      <tr><td>First view, tile under the camera</td><td>${fmt(report.firstViewCentreMs)}</td></tr>
      <tr><td>First view, the near tiles</td><td>${fmt(report.firstViewNearMs)}</td></tr>
      <tr><td>Complete, the near tiles</td><td>${fmt(report.completeNearMs)}</td></tr>
      <tr><td>Complete, all tiles</td><td>${fmt(report.completeAllMs)}</td></tr>
      <tr><td>Tiles</td><td>${report.tiles.length} (${hits} from the cache)</td></tr>
      <tr><td>Buildings</td><td>${sum('buildings').toLocaleString()} (${sum('osm').toLocaleString()} with an OSM id)</td></tr>
      <tr><td>Trees</td><td>${sum('trees').toLocaleString()}</td></tr>
      <tr><td>Triangles, buffers</td><td>${(sum('triangles') / 1e6).toFixed(2)} M, ${mb(sum('bytes'))}</td></tr>
      ${programRows(report.programs)}
      ${treeRows(report.tiles)}
      <tr><td>Cache</td><td>${cacheText || '…'} <button data-do="clear">Clear</button></td></tr>
      ${storeRows(report.store)}
    </table>`;
  },
  on(event) {
    if (event.type === 'click' && controlOf(event).action === 'clear')
      void app.tiles.cache('clear').then(app.refreshCache);
  },
});

/** What the browser's store did since the page was opened, and what went wrong with it. */
function storeRows({ tiles, facts }: Report['store']) {
  const row = (label: string, { read, stored, missed, refused, skipped }: StoreCounts) =>
    `<tr><td>${label}</td><td>${read} read, ${stored} stored, ${missed} not there${skipped ? `, ${skipped} drawn incomplete and not stored` : ''}${refused ? `, <b>${refused} refused</b>` : ''}</td></tr>`;
  const causes = [...new Set([...tiles.causes, ...facts.causes])];
  return `${row('Tiles in the cache', tiles)}
      ${row('Building facts in it', facts)}
      ${causes.map((cause) => `<tr><td>Cache trouble</td><td>${esc(cause)}</td></tr>`).join('')}`;
}

const levelNames: Record<string, string> = {
  N: 'Near detail',
  L1: 'Every building, zoom 14',
  'L1-plain': 'The same, plainer',
  L2: 'Zoom 12',
  L3: 'Zoom 10',
  L4: 'Zoom 8',
  L5: 'Zoom 6',
};

/** So many tiles that failed for one reason are named. */
const FAILED = 3;

/** What each level of the ground holds, and what the load did to it. */
export const levelsSection = (app: PanelApp): Section => ({
  id: 'levels',
  html({ levels, factor, tiles }) {
    if (app.state.mode !== 'view') return '';
    // One reason may fail them all.
    const failed = new Map<string, string[]>();
    for (const { level, tile, error } of tiles) {
      if (!error) continue;
      const reason = firstLines(error);
      failed.set(reason, [...(failed.get(reason) ?? []), `${level} ${tile}`]);
    }
    // Where the near detail is drawn, it hides that.
    const lacking = tiles.filter((tile) => tile.short && tile.level !== 'N');
    const stay = lacking.filter((tile) => tile.stays).length,
      short = lacking.length - stay;
    const named = (names: readonly string[]) =>
      `${names.slice(0, FAILED).join(', ')}${names.length > FAILED ? ` and ${names.length - FAILED} more` : ''}`;
    return `<h2>Levels</h2>
    <table class="levels">
      <tr><td></td><td>wanted</td><td>ready</td><td>drawn</td><td></td></tr>
      ${levels
        .filter((row) => row.wanted || row.ready || row.bytes)
        .map(
          (row) =>
            `<tr><td>${levelNames[row.level]}</td><td>${row.wanted}</td><td>${row.ready}</td><td>${row.drawn}</td><td>${mb(row.bytes)}</td></tr>`,
        )
        .join('')}
    </table>
    <p class="muted">${
      factor > 1.005
        ? `Drawn ${factor.toFixed(1)} times coarser than the rule asks, to stay within the memory set aside.`
        : 'As fine as the rule asks.'
    }</p>
    ${short ? `<p class="muted">${short === 1 ? '1 tile is' : `${short} tiles are`} drawn without something that did not come over the network, and made again once it does.</p>` : ''}
    ${stay ? `<p class="muted">${stay === 1 ? '1 tile stays' : `${stay} tiles stay`} without something that could not be had.</p>` : ''}
    ${[...failed].map(([error, names]) => `<p class="muted">${esc(named(names))}: ${esc(error)}</p>`).join('')}`;
  },
  on() {},
});

/** Which tiles that are to have near detail go without it, or without a layer of it, and why; empty while
 * none does. */
export const nearLine = ({ near }: Pick<Report, 'near'>) => {
  const missing = near.flatMap(({ tile, state, reason }) =>
    state === 'failed'
      ? [`${tile}: ${firstLines(reason ?? 'no reason given')}`]
      : state === 'no room'
        ? [`${tile}: no room in the memory set aside`]
        : [],
  );
  const lacking = near.flatMap(({ tile, state, reason }) =>
    state === 'done' && reason ? [`The near detail of ${tile} lacks ${firstLines(reason)}.`] : [],
  );
  return [...(missing.length ? [`No near detail on ${missing.join('; ')}.`] : []), ...lacking].join(
    ' ',
  );
};

/** The near detail: what each layer cost in the tiles that have it, and a switch for each. */
export const detailSection = (app: PanelApp): Section => ({
  id: 'detail',
  html(report) {
    if (app.state.mode !== 'view') return '';
    const { settings, tiles } = app;
    const choice = `<p class="row"><label>Near detail on <select data-do="detail">${[
      0, 1, 2, 4, 6, 9,
    ]
      .map(
        (count) =>
          `<option value="${count}" ${settings.detail === count ? 'selected' : ''}>${count ? `the ${count} nearest tile${count > 1 ? 's' : ''}` : 'no tile'}</option>`,
      )
      .join('')}</select></label></p>`;
    // Before all else: it must be seen without scrolling.
    const lines = [endedLine(app.state.endedAt), settings.detail ? nearLine(report) : '']
      .filter(Boolean)
      .map((line) => `<p><b>${esc(line)}</b></p>`);
    const head = `<h2>Near detail</h2>${lines.join('')}${choice}`;
    if (!settings.detail) return head;
    const done = report.tiles.flatMap((tile) =>
      tile.detailState === 'done' && tile.detailStats ? [tile] : [],
    );
    const failed = report.near.filter(({ state }) => state === 'failed');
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
    return `${head}
    <p class="muted">${done.length} of ${report.detailWanted} tiles${failed.length ? `, ${failed.length} failed` : ''}${report.detailWanted < settings.detail ? `; ${settings.detail} were asked for, and no more are near enough or fit the memory set aside` : ''}. Times are a tile's average in a worker.</p>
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
    </table>`;
  },
  on(event) {
    if (event.type !== 'change') return;
    const { target, action } = controlOf(event);
    if (target.dataset.layer) {
      app.tiles.show(target.dataset.layer as DetailLayer, (target as HTMLInputElement).checked);
      app.view.redraw();
    } else if (action === 'detail') {
      app.tiles.setDetail(Number(target.value));
      app.render();
    }
  },
});

/** The rules: a sheet for the world and one for the region. */
export const rulesSection = (app: PanelApp): Section => {
  const { state } = app;
  function current(): Sheet {
    const { editing, sheets } = state;
    return editing === 'region' && sheets.region
      ? { ...sheets.world, ...sheets.region.sheet }
      : sheets.world;
  }

  function edit<K extends keyof Sheet>(key: K, value: Sheet[K]) {
    const { editing, sheets } = state;
    if (editing === 'region' && sheets.region)
      state.sheets = {
        ...sheets,
        region: { ...sheets.region, sheet: { ...sheets.region.sheet, [key]: value } },
      };
    else state.sheets = { ...sheets, world: { ...sheets.world, [key]: value } };
  }

  return {
    id: 'rules',
    html() {
      const { editing, sheets } = state;
      const sheet = current();
      const shares = sheet['roof.shape'];
      return `<h2>Rules</h2>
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
            `<tr><td>Roof: ${choice}</td><td><input type="range" min="0" max="1" step="0.05" data-share="${choice}" value="${esc(shares[choice] ?? 0)}"/></td><td>${Math.round(
              ((shares[choice] ?? 0) /
                Math.max(
                  1e-9,
                  Object.values(shares).reduce((a, b) => a + (b ?? 0), 0),
                )) *
                100,
            )} %</td></tr>`,
        )
        .join('')}
      <tr><td>Default height</td><td><input type="number" min="3" max="60" step="0.5" data-rule="height.default" value="${esc(sheet['height.default'])}"/></td><td>m</td></tr>
      <tr><td>Storey height</td><td><input type="number" min="2" max="6" step="0.1" data-rule="storey.height" value="${esc(sheet['storey.height'])}"/></td><td>m</td></tr>
    </table>
    <p class="row">
      <button data-do="apply">Apply</button>
      <button data-do="reset">Reset rules</button>
    </p>`;
    },
    on(event) {
      const { target, action } = controlOf(event);
      if (event.type === 'click') {
        if (action === 'apply') app.apply();
        else if (action === 'reset') {
          const { region } = state.sheets;
          state.sheets = {
            world: structuredClone(worldSheet),
            ...(region && { region: { ...region, sheet: {} } }),
          };
          app.apply();
        }
      }
      if (event.type !== 'change') return;
      if ((target as HTMLInputElement).name === 'scope') {
        state.editing = target.value as PanelState['editing'];
        app.render();
      } else if (target.dataset.share) {
        edit('roof.shape', {
          ...current()['roof.shape'],
          [target.dataset.share]: Number(target.value),
        });
        app.render();
      } else if (target.dataset.rule) {
        const rule = target.dataset.rule as 'height.default' | 'storey.height';
        const { value, min, max } = target as HTMLInputElement;
        // The box holds a typed number to neither end, and an empty one is not 0.
        if (value.trim() && Number.isFinite(Number(value)))
          edit(rule, Math.min(Number(max), Math.max(Number(min), Number(value))));
        target.value = String(current()[rule]);
        app.render();
      }
    },
  };
};

/** That what is drawn is not by the rules below alone: an agent tries an edit (tools.ts). `id`: the preview's,
 * if one is on. */
export const previewSection = (id: () => string | undefined): Section => ({
  id: 'preview',
  html() {
    const on = id();
    return on
      ? `<p class="result">A preview of the agent tools is on (${esc(on)}): it goes when they drop it, or with an edit here.</p>`
      : '';
  },
  on() {},
});

/** What the last change of the rules did, with the cut between before and after. */
export const changeSection = (app: PanelApp): Section => ({
  id: 'change',
  html({ lastChange: change }) {
    if (!change || app.state.mode !== 'view') return '';
    const { view } = app;
    const { inPlace, layers, nearWhole } = change;
    // It is not in the time, which is that of the tiles' own views.
    const { streets } = nearWhole;
    const lanes = streets
      ? ` The near detail of ${streets} tile${streets > 1 ? 's' : ''} is built anew, for other lanes.`
      : '';
    const time = change.tiles || !streets ? ` Redrawn in ${fmt(change.ms)}.` : '';
    const alone = inPlace + layers && ` (${inPlace + layers} of them in their buildings alone)`;
    return `<p class="result">${change.buildings.toLocaleString()} buildings changed in ${change.tiles} tiles${alone || ''}; ${change.kept} tiles were left alone.${time}${lanes}</p>
    <p class="row"><label>Before <input type="range" min="0" max="1" step="0.01" data-do="split" value="${view.split}"/> After</label></p>`;
  },
  on(event) {
    const { target, action } = controlOf(event);
    if (event.type !== 'input' || action !== 'split') return;
    // It moves without a render, and the next one compares with what is written here (morph.ts).
    target.setAttribute('value', target.value);
    app.setSplit(Number(target.value));
  },
});

/** The region that has rules of its own. */
export const regionSection = (app: PanelApp): Section => ({
  id: 'region',
  html() {
    const { globe } = app;
    const { mode, sheets } = app.state;
    return `<h2>Region</h2>
    <p class="row">
      <select data-do="region"><option value="">${sheets.region ? esc(sheets.region.name) : 'Choose a region…'}</option>${regions
        .map((r, i) => `<option value="${i}">${esc(r.name)}</option>`)
        .join('')}<option value="here">2 km square round this place</option></select>
      <button data-do="draw" ${mode === 'globe' ? '' : 'disabled'}>${globe.drawing ? 'Finish drawing' : 'Draw on the globe'}</button>
      <button data-do="noregion" ${sheets.region ? '' : 'disabled'}>Remove</button>
    </p>`;
  },
  on(event) {
    const { globe, state } = app;
    const { target, action } = controlOf(event);
    if (event.type === 'click') {
      if (action === 'draw') {
        globe.draw(!globe.drawing);
        app.render();
      } else if (action === 'noregion') app.setRegion(undefined);
    }
    if (event.type !== 'change') return;
    if (action === 'region' && target.value) {
      const { value } = target;
      // Its first line names the region that is there.
      target.value = '';
      if (value === 'here') {
        const centre = state.place ?? globe.centre();
        const dLat = 1 / 111.32,
          dLon = dLat / Math.cos((centre.lat * Math.PI) / 180);
        app.setRegion({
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
        const chosen = regions[Number(value)]!;
        app.setRegion({ name: chosen.name, polygon: chosen.polygon, sheet: {} });
      }
      app.render();
    }
  },
});

/** A credit in the page's footer is cut to so many characters: the panel has all of it. */
const CREDIT_CHARS = 120;
const cut = (text: string) =>
  text.length > CREDIT_CHARS ? `${text.slice(0, CREDIT_CHARS - 1)}…` : text;
/** Whom the patch files name, for the footer. */
export const creditOf = (files: readonly PatchFile[]) =>
  files.map(({ header }) => ` · ${cut(header.credit)} (${cut(header.licence)})`).join('');

/** The patch files: whose they are, and what became of each patch. A file is outside data: all of it is
 * shown as text, and none of it as a link. */
export const patchesSection = (app: PanelApp): Section => ({
  id: 'patches',
  html({ patches: found }) {
    const { patchFiles, refusedPatches } = app.state;
    const refused = refusedPatches.map((why) => `<p class="result">${esc(why)}</p>`).join('');
    if (!patchFiles.length)
      return `<h2>Patches</h2>${refused}
    <p class="muted">Drop a patch file on the page to correct single buildings.</p>`;
    const files = patchFiles
      .map(({ header, patches, rejected }) => {
        const { id, credit, licence, source, date } = header;
        const left = rejected.map(
          ({ index, ref, reason }) => `Entry ${index + 1}${ref ? `, ${ref}` : ''}: ${reason}`,
        );
        return `<p><b>${esc(id)}</b>: ${patches.length} patches<br/>
      <span class="muted">${esc(`${credit}, ${licence}. ${source}, ${date}.`)}</span></p>
      ${listOf(`${left.length} not valid, and not used`, left)}`;
      })
      .join('');
    if (!found) return `<h2>Patches</h2>${refused}${files}`;
    const at = (ref: string, file: string) => (patchFiles.length > 1 ? `${ref} (${file})` : ref);
    const parted = found.applied.flatMap(({ ref, file, parts }) =>
      parts
        ? [
            `${at(ref, file)}: mapped in ${parts.total} parts, ${parts.ownHeight} with a height of their own, which it does not change`,
          ]
        : [],
    );
    const missed = found.unmatched.map(({ ref, file, reason, nearest, provisional }) => {
      if (reason === 'too-large')
        return `${at(ref, file)}: the building is too large, and may be patched in part only`;
      const near = nearest ? `; the nearest is ${nearest.ref}, ${nearest.distanceM} m away` : '';
      return provisional
        ? `${at(ref, file)}: provisional, not found so far; the tiles round it are not all built`
        : `${at(ref, file)}: no building with this ref at its anchor${near}`;
    });
    return `<h2>Patches</h2>${refused}${files}
    <table>
      <tr><td>Applied</td><td>${found.applied.length}</td></tr>
      <tr><td>Without a building, or not whole</td><td>${found.unmatched.length}</td></tr>
      <tr><td>In tiles not built yet</td><td>${found.waiting}</td></tr>
    </table>
    ${listOf('', missed)}${listOf(`${parted.length} on buildings with parts`, parted)}
    <p class="row"><button data-do="nopatches">Remove patches</button></p>`;
  },
  on(event) {
    if (event.type === 'click' && controlOf(event).action === 'nopatches') app.setPatches([]);
  },
});

/** So many lines of a list are shown. */
const LINES = 12;
/** Lines under a heading; nothing where there are none. */
function listOf(heading: string, lines: readonly string[]) {
  if (!lines.length) return '';
  const more = lines.length > LINES ? `<br/>and ${lines.length - LINES} more` : '';
  return `<p class="muted listed">${heading ? `${esc(heading)}:<br/>` : ''}${lines.slice(0, LINES).map(esc).join('<br/>')}${more}</p>`;
}
