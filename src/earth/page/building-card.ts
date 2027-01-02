/** A click on a building: what is drawn of it, and for each value whether the map, the rules or the
 * generator gave it. main.ts gives it the page's parts. */
import './building-card.css';
import type { Map as GlMap } from 'maplibre-gl';
import type { AreaSourced, ContextAreaFeature } from '../../schema/city';
import type { Rules, TileFeatures } from '../contract';
import { machineSources } from '../places/machine';
import type { PlacedBuilding } from '../places/on-page';
import type { Explained, From } from '../rules/explain';
import type { BuildingAt, TownLayer } from './town-layer';
import type { Whose } from './whose';

/** One value of the card. */
export interface Line {
  name: string;
  value?: string;
  /** To be shown beside it. */
  colour?: string;
  from: string;
  /** Two entries of a place file differ on it (../places). */
  conflict?: true;
}

/** What the sources that Overture names for its buildings are; the page asked sixteen towns round the
 * world for them. Those that a machine worked out are in ../places/machine.ts. */
const SOURCES: Record<string, 'mapped' | 'from'> = {
  OpenStreetMap: 'mapped',
  // Measured, or drawn by an office or a community.
  'USGS Lidar': 'from',
  'Esri Community Maps': 'from',
  'City of Vancouver': 'from',
  'Instituto Geográfico Nacional (España)': 'from',
};

/** Where a value of the map is from, and of which kind that is. */
export function origin(source: string) {
  const name = source.startsWith('osm:') ? 'OpenStreetMap' : source;
  if (machineSources.has(name)) return `estimated (${name})`;
  const kind = Object.hasOwn(SOURCES, name) ? SOURCES[name]! : 'from';
  return kind === 'from' ? `from ${name}` : `${kind} (${name})`;
}

const words = (text: string) => {
  const plain = text.replace(/[_-]+/g, ' ').trim();
  return plain.charAt(0).toUpperCase() + plain.slice(1);
};
/** Another number only from a tenth on. */
const metres = (m: number) => `${Number(m.toFixed(1))} m`;

/** The card's values. Whose the rules are comes from the page, not from the rules themselves. */
export function linesOf(said: Explained, building: ContextAreaFeature, ruleName: string): Line[] {
  const { sources = {}, roof } = building;
  /** A value without a source of its own has the building's. */
  const from = (how: From, ...fields: AreaSourced[]) => {
    if (how !== 'mapped') return how === 'rule' ? `rule: ${ruleName}` : 'generated';
    const source = [...fields, 'rings' as const].map((field) => sources[field]?.source);
    const first = source.find(Boolean);
    return first ? origin(first) : 'mapped';
  };
  const { heightM, roofShape, roofPitchDeg, roofColour, wallColour } = said;
  const colour = (
    name: string,
    { value, from: how }: Explained['wallColour'],
    material?: string,
  ) => ({
    name,
    ...(value
      ? { value, colour: value }
      : how === 'mapped' && { value: words(material ?? 'By material') }),
  });
  const flat = roofShape.value === 'flat';
  return [
    {
      name: 'Height',
      ...(heightM.value !== undefined && { value: metres(heightM.value) }),
      from: from(heightM.from, building.heightM === undefined ? 'levels' : 'heightM'),
    },
    {
      name: 'Roof shape',
      ...(roofShape.value && { value: words(roofShape.value) }),
      from: from(roofShape.from, 'roof'),
    },
    flat && roofPitchDeg.from !== 'mapped'
      ? { name: 'Roof pitch', value: 'None', from: 'the roof is flat' }
      : {
          name: 'Roof pitch',
          ...(roofPitchDeg.value !== undefined
            ? { value: `${Math.round(roofPitchDeg.value)}°` }
            : roof?.heightM && { value: `Roof ${metres(roof.heightM)} high` }),
          from: from(roofPitchDeg.from, 'roof'),
        },
    {
      ...colour('Roof colour', roofColour, roof?.material),
      from: from(roofColour.from, 'roof.colour', 'roof.material'),
    },
    {
      ...colour('Wall colour', wallColour, building.material),
      from: from(wallColour.from, 'colour', 'material'),
    },
  ];
}

/** Where the building itself is mapped. */
export function sourceOf({ ref = '', sources }: ContextAreaFeature): {
  /** Its id in Overture. */
  overture?: string;
  osm?: { name: string; href: string };
  /** The data its outline is from, where that is not OpenStreetMap. */
  dataset?: string;
} {
  const overture = /^overture:building\/([^#]+)/.exec(ref)?.[1];
  const whole = sources?.rings?.source;
  const osm = /^osm:((?:node|way|relation)\/\d+)$/.exec(whole ?? '')?.[1];
  return {
    ...(overture && { overture }),
    ...(osm
      ? { osm: { name: osm.replace('/', ' '), href: `https://www.openstreetmap.org/${osm}` } }
      : whole && { dataset: whole }),
  };
}

interface Parts {
  map: GlMap;
  town: TownLayer;
  /** The comparison (compare.ts). */
  compare: {
    /** The town "before", where that is what is seen at this part of the view's width. */
    beforeAt(part: number): TownLayer | undefined;
    choose(building?: BuildingAt): void;
    readonly on: boolean;
  };
  /** The building at a point of the view (parts of it) where the app's scene draws the town; undefined
   * where the page does. */
  inApp(x: number, y: number): Promise<BuildingAt | undefined> | undefined;
  /** The tile with this building, which is kept from when it was built. */
  featureOf(at: BuildingAt): Promise<TileFeatures>;
  /** The rules on screen or the place's own, and whose they are. */
  told(before: boolean): { rules: Rules; whose: Whose } | undefined;
  /** What place files say of it (../places); undefined where they are off or say nothing. */
  placed(at: BuildingAt): Promise<PlacedBuilding | undefined>;
  /** The rules panel, on a phone a sheet that is closed for the card. */
  panel: HTMLElement;
  /** Below this zoom no building stands. */
  minZoom: number;
}

interface Chosen {
  building: ContextAreaFeature;
  tile: TileFeatures;
  /** It was clicked on the side "before". */
  before: boolean;
  placed?: PlacedBuilding & { say: typeof import('../places/card') };
}

const make = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  ...children: (Node | string)[]
) => {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
};

/** Between the card and a building that would lie under it, CSS pixels. */
const CLEAR_PX = 50;

export function wireCard(parts: Parts) {
  const { map, town, compare, inApp, featureOf, told, placed: placedOf, panel, minZoom } = parts;
  const card = make('section', 'card');
  card.ariaLabel = 'The chosen building';
  card.hidden = true;
  const title = make('h2');
  const shut = make('button', 'card-close', '×');
  Object.assign(shut, { type: 'button', ariaLabel: 'Close' });
  const body = make('div', 'card-body');
  card.append(make('header', '', title, shut), body);
  panel.before(card);

  let chosen: Chosen | undefined;
  /** The generator comes with it, so it is loaded at the first click. */
  let explain: typeof import('../rules/explain').explainBuilding | undefined;
  let turn = 0;

  function choose(at?: BuildingAt) {
    town.choose(at);
    compare.choose(at);
  }
  function close() {
    turn++;
    chosen = undefined;
    card.hidden = true;
    choose();
  }

  async function click(x: number, y: number) {
    const mine = ++turn;
    const before = compare.beforeAt(x);
    const at = await (inApp(x, y) ?? (before ?? town).pick(x, y));
    if (mine !== turn) return;
    if (!at) return close();
    choose(at);
    const placed = await placedOf(at);
    const [tile, read, say] = await Promise.all([
      placed?.tile ?? featureOf(at).catch(() => undefined),
      import('../rules/explain').catch(() => undefined),
      placed && import('../places/card').catch(() => undefined),
    ]);
    if (mine !== turn) return;
    const building =
      placed?.building ??
      tile?.features.find((f): f is ContextAreaFeature => f.kind === 'area' && f.ref === at.id);
    if (!building || !read) return close();
    explain = read.explainBuilding;
    chosen = { building, tile: tile!, before: !!before };
    if (placed && say) chosen.placed = { ...placed, say };
    if (panel.hasAttribute('data-open')) panel.querySelector<HTMLElement>('.side-open')!.click();
    show();
    uncover(x, y);
  }

  /** Moves the map where the card covers what was clicked: aside, or up on a narrow view. */
  function uncover(x: number, y: number) {
    const view = map.getContainer().getBoundingClientRect(),
      { left, right, top, bottom } = card.getBoundingClientRect();
    const [atX, atY] = [view.left + x * view.width, view.top + y * view.height];
    if (atX < left || atX > right || atY < top || atY > bottom) return;
    const aside = right + CLEAR_PX < view.right - CLEAR_PX;
    map.panBy(aside ? [atX - right - CLEAR_PX, 0] : [0, atY - top + CLEAR_PX]);
  }

  function show() {
    if (!chosen || !explain) return;
    if (!compare.on) chosen.before = false;
    const { building, tile, before, placed } = chosen;
    const now = told(before);
    if (!now) return close();
    const rules = placed?.rules(now.rules) ?? now.rules;
    const said = explain(building, rules, tile, placed?.say.decidedFor(placed.standing, building));
    title.textContent = building.sub ? words(building.sub) : 'Building';
    const list = make('dl');
    const usual = linesOf(said, building, now.whose.name);
    const { lines, entries } = placed?.say.placeLines(
      usual,
      said,
      placed.standing,
      building,
      placed.asModel,
    ) ?? {
      lines: usual,
      entries: [],
    };
    for (const { name, value, colour, from, conflict } of lines) {
      const what = make('dd');
      if (colour) {
        const patch = make('i', 'card-colour');
        patch.style.backgroundColor = colour;
        what.append(patch);
      }
      if (value) what.append(value);
      what.append(make('span', conflict ? 'card-from card-conflict' : 'card-from', from));
      list.append(make('dt', '', name), what);
    }
    const notes = [];
    if (compare.on) notes.push(make('p', 'card-side', before ? 'Before' : 'After: your rules'));
    notes.push(list);
    if (building.parts?.length)
      notes.push(make('p', '', `Mapped in ${building.parts.length} parts; this is the largest.`));
    if (placed) notes.push(...placed.say.notesOf(entries));
    const { line } = now.whose;
    if (line && lines.some(({ from }) => from.startsWith('rule'))) notes.push(make('p', '', line));
    const { overture, osm, dataset } = sourceOf(building);
    if (osm) {
      const link = make('a', '', osm.name);
      Object.assign(link, { href: osm.href, target: '_blank', rel: 'noopener' });
      notes.push(make('p', '', 'OpenStreetMap: ', link));
    } else if (dataset) notes.push(make('p', '', `Outline: ${origin(dataset)}`));
    if (overture) notes.push(make('p', 'card-id', `Overture: ${overture}`));
    notes.push(
      make(
        'p',
        'card-end',
        placed
          ? 'An accepted entry for this building wins over the map, and the map over the rest.'
          : 'Mapped values always win. Edit the map, or change the rules.',
      ),
    );
    body.replaceChildren(...notes);
    card.hidden = false;
  }

  shut.addEventListener('click', close);
  window.addEventListener('keydown', ({ key, target }) => {
    if (key === 'Escape' && chosen && !(target as Element).closest?.('dialog')) close();
  });
  // The map tells of a click only where the pointer was not dragged.
  map.on('click', ({ point }) => {
    if (map.getZoom() < minZoom) return;
    const { clientWidth, clientHeight } = map.getContainer();
    void click(point.x / clientWidth, point.y / clientHeight);
  });
  /** To be called when the rules or the comparison are others. */
  return { show };
}
