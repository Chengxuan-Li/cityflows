/** The flat map: OpenFreeMap's vector tiles (the OpenMapTiles schema) and its fonts. Land, water, woods
 * and roads as plain shapes, few names, and no buildings: those are ours (town-layer.ts). From far off
 * it is a globe in quiet colours; on the way down it takes those of the app's own scene, in which the
 * way ends. */
import type {
  ExpressionSpecification,
  FillLayerSpecification,
  LayerSpecification,
  LineLayerSpecification,
  StyleSpecification,
} from 'maplibre-gl';
import { between } from '../build/mix';
import { COARSE, TOWN_STEPS } from '../tiles/coarse-form';
import { COVER_LAYER } from '../tiles/cover';
import { BLOCKS_FROM, FAR_FROM, FAR_WHOLE, HOUSES_FROM, TINT_FROM, TINT_TO } from './handover';
import { FAR_HAZE, HAZE, SKY } from './light';
import { LEVELS } from './tile-levels';

const HOST = 'https://tiles.openfreemap.org';
const GLYPHS = `${HOST}/fonts/{fontstack}/{range}.pbf`;
/** The font of all names but the countries'. */
const FONT = 'Noto Sans Regular';
export const MAP_SOURCE = 'openmaptiles';
/** The same tiles for the globe, coarse ones, and the zoom at which the others take over; the coarse
 * water stays a little longer, until that is there. */
const WORLD = 'world';
const WORLD_TO = LEVELS[0].from;
const OVERLAP = 1.2;
/** The water and the borders of the globe, by how long they stay. On a slow link that is until the
 * tiles of the region are there: the coast is coarse then, but the sea is not land. */
export const farLayers = (slow: boolean) => ({
  'world-water': slow ? 10.5 : WORLD_TO + OVERLAP,
  'world-borders': slow ? 10.5 : WORLD_TO,
});
/** The first layer of names: the buildings are drawn below it. */
export const FIRST_NAMES = 'water-names';
/** Where people live and work, as one tint: from afar it stands for the town, in the tone of its roofs
 * (far-look.ts). Near, homes stand in gardens and works on paving; what only the land cover calls a town
 * is land there. */
export const TOWN_GROUND = ['town', 'town-works', 'town-cover'] as const;
/** Overture's land cover (../tiles/cover.ts), which the page reads itself, by this protocol. Of one
 * zoom: coarser tiles are 0.4 to 1.6 MB each, and of finer ones a view that zooms out needs too many
 * at once. */
export const COVER = { protocol: 'cover', minzoom: 11, maxzoom: 11 };
/** The archive of towns (../tiles/coarse.ts), read by the page in the same way, where there is one: the
 * built-up ground as areas of a tint, and from its finest tiles the blocks themselves, flat, for the
 * globe, on which nothing else is raised. */
export const TOWNS = { protocol: 'towns', minzoom: 6, maxzoom: 11 };
export const TOWNS_GROUND = ['towns-ground', 'towns-blocks'] as const;

/** From far off. */
const colours = {
  land: '#eeebe3',
  town: '#e8e4db',
  paved: '#e8e4db',
  field: '#ece8d6',
  vines: '#ece8d6',
  orchard: '#ece8d6',
  grass: '#d9e2c4',
  meadow: '#d9e2c4',
  scrub: '#d9e2c4',
  wood: '#c6d5b3',
  sand: '#f0e6c8',
  rock: '#e0dcd4',
  bare: '#e9e3d3',
  ice: '#f7fafb',
  water: '#a0c7d8',
  road: '#ffffff',
  edge: '#d5cfc3',
  /** Main roads from far off, where they have no edges. */
  farMajor: '#dcb98a',
  rail: '#c4beb4',
  border: '#a8a093',
  text: '#3f4b5b',
  halo: 'rgba(255, 255, 255, 0.85)',
};

/** Near the ground: the colours of the app's Model city for each kind (render/land-cover.ts, grass.ts,
 * style-looks.ts), in its daylight (far-look.ts `onTheGround`). Kinds that are one colour from far off
 * are several here. */
const near = {
  land: '#74894f',
  /** Gardens and yards, with the shadows of the houses. */
  town: '#616f3c',
  /** Works, shops and railways: paved, with their shadows. */
  paved: '#928774',
  field: '#9b9351',
  vines: '#907d52',
  orchard: '#83914b',
  grass: '#7d984d',
  meadow: '#939255',
  scrub: '#6b7a40',
  /** Crowns, not the ground under them. */
  wood: '#6b8336',
  sand: '#cbb283',
  rock: '#9e917b',
  /** Dry open ground without a use: between the rock and the sand. */
  bare: '#a79a76',
  ice: '#e4e8e8',
  water: '#455657',
  road: '#857a6a',
  /** Pavements. */
  edge: '#aa9a82',
  farMajor: '#857a6a',
  rail: '#86796c',
} satisfies Partial<typeof colours>;
/** Between these zooms the one colours become the others. */
const TURNS = [11, 12.5] as const;
const turned = (from: string | ExpressionSpecification, to: string | ExpressionSpecification) =>
  ['interpolate', ['linear'], ['zoom'], TURNS[0], from, TURNS[1], to] as ExpressionSpecification;
/** A colour of the ground at every zoom. */
const ground = (name: keyof typeof near) => turned(colours[name], near[name]);

const zoomed = (base: number, ...stops: number[]) =>
  ['interpolate', ['exponential', base], ['zoom'], ...stops] as unknown as ExpressionSpecification;
const classIs = (...names: string[]) =>
  ['in', ['get', 'class'], ['literal', names]] as ExpressionSpecification;
const overGround = ['!=', ['get', 'brunnel'], 'tunnel'] as ExpressionSpecification;
const source = MAP_SOURCE;

/** A kind of road: its edge under all roads, its surface above all edges. `width` is the width in
 * metres; near the ground the line has that width there. */
function road(id: string, classes: string[], minzoom: number, metres: number, thin: number) {
  // A metre in pixels at a zoom, at 45 degrees of latitude: near enough for a flat drawing.
  const wide = (zoom: number) => (metres * 512 * 2 ** zoom) / (40075017 * Math.SQRT1_2);
  const width = (more: number) =>
    zoomed(2, minzoom, thin + more / 2, 15, Math.max(thin, wide(15)) + more, 20, wide(20) + more);
  const major = classes.includes('motorway') || classes.includes('primary');
  const line = (
    part: 'edge' | 'road',
    colour: ExpressionSpecification,
    more: number,
  ): LayerSpecification => ({
    id: `${id}-${part}`,
    type: 'line',
    source,
    'source-layer': 'transportation',
    minzoom: part === 'edge' ? Math.max(minzoom, 12) : minzoom,
    filter: ['all', classIs(...classes), overGround],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': colour,
      'line-width': width(more),
    },
  });
  return [
    line('edge', ground('edge'), 1.6),
    line('road', major ? ground('farMajor') : ground('road'), 0),
  ] as const;
}

const fill = (
  id: string,
  layer: string,
  colour: string | ExpressionSpecification,
  filter?: ExpressionSpecification,
  opacity?: ExpressionSpecification,
): FillLayerSpecification => ({
  id,
  type: 'fill',
  source,
  'source-layer': layer,
  ...(filter ? { filter } : {}),
  paint: { 'fill-color': colour, ...(opacity ? { 'fill-opacity': opacity } : {}) },
});

const names = (
  id: string,
  filter: ExpressionSpecification,
  size: ExpressionSpecification,
  zooms: { minzoom?: number; maxzoom?: number },
  more: { capitals?: boolean; colour?: string; layer?: string; from?: string } = {},
): LayerSpecification => ({
  id,
  type: 'symbol',
  source: more.from ?? source,
  'source-layer': more.layer ?? 'place',
  ...zooms,
  filter,
  layout: {
    'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name:latin'], ['get', 'name']],
    'text-font': [more.capitals ? 'Noto Sans Bold' : FONT],
    'text-size': size,
    'text-max-width': 8,
    'text-padding': 12,
    ...(more.capitals
      ? { 'text-transform': 'uppercase' as const, 'text-letter-spacing': 0.12 }
      : {}),
    ...(more.layer ? {} : { 'symbol-sort-key': ['coalesce', ['get', 'rank'], 99] as const }),
  } as Extract<LayerSpecification, { type: 'symbol' }>['layout'],
  paint: {
    'text-color': more.colour ?? colours.text,
    'text-halo-color': colours.halo,
    'text-halo-width': 1.4,
  },
});

const borders = (id: string, from: string): LineLayerSpecification => ({
  id,
  type: 'line',
  source: from,
  'source-layer': 'boundary',
  filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
  paint: { 'line-color': colours.border, 'line-width': zoomed(1, 0, 0.4, 8, 1.4) },
});

/** The tint of the built-up ground by zoom: a town's tone from afar, `0xrrggbb`, which gives way to the
 * ground between its blocks when they are there (handover.ts). As one colour and not as a thin one, so that
 * areas that lie over each other are not seen. */
export function townTint(tone?: number, end: string = near.town): ExpressionSpecification {
  const [from, to] = tonesOf(tone, end);
  return [
    ...['interpolate', ['linear'], ['zoom'], TURNS[0], from],
    // Not before the blocks are there: between the two the town would be a green field.
    ...[BLOCKS_FROM, to, TINT_FROM, to, TINT_TO, end],
  ] as ExpressionSpecification;
}
function tonesOf(tone: number | undefined, end: string) {
  if (tone === undefined) return [colours.town, end] as const;
  return [css(between(parseInt(colours.land.slice(1), 16), tone, 0.65)), css(tone)] as const;
}
const css = (hex: number) => `#${hex.toString(16).padStart(6, '0')}`;

/** The colours of the layers that stand for a town from afar, `tone` its ground's. Those of the archive's
 * towns give way to the blocks sooner, and to the same tint under them; its blocks have that tint while they
 * are flat, so that a town is no other where the archive ends. */
export function townTints(towns: boolean, tone?: number) {
  const [ground, works, cover] = TOWN_GROUND;
  const own = {
    [ground]: townTint(tone),
    [works]: townTint(tone, near.paved),
    [cover]: townTint(tone, near.land),
  };
  if (!towns) return own;
  const { minzoom, maxzoom } = TOWNS;
  const [from, to] = tonesOf(tone, near.town);
  return {
    ...own,
    [TOWNS_GROUND[0]]: [
      ...['interpolate', ['linear'], ['zoom'], minzoom, seeThrough(from), minzoom + 0.8, from],
      ...[maxzoom, from, maxzoom + 0.5, to, FAR_FROM, to, FAR_WHOLE, seeThrough(to)],
    ] as ExpressionSpecification,
    [TOWNS_GROUND[1]]: own[ground],
  };
}
const seeThrough = (colour: string) =>
  `rgba(${[1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16)).join()}, 0)`;

/** The areas of a town's tint lie in each other: how strong each is, so that together they are what
 * they should be. */
const townsOpacity = [
  ...['match', ['get', COARSE.step]],
  ...TOWN_STEPS.flatMap(({ tint }, i) => [
    i + 1,
    1 - (1 - tint) / (1 - (TOWN_STEPS[i - 1]?.tint ?? 0)),
  ]),
  0,
] as unknown as ExpressionSpecification;

/** The letters of most names' labels, Latin and its accents. */
export const LETTERS = ['0-255', '256-511'].map((range) =>
  GLYPHS.replace('{fontstack}', encodeURIComponent(FONT)).replace('{range}', range),
);

/** What grows or lies on the ground: a layer for each kind, not one with a colour by class. Of such a
 * layer the map fixes the colours by zoom tile by tile, and a tile that stays while finer or coarser
 * ones come would stand out. */
const COVERS: [name: keyof typeof near, classes: string[], subclasses?: string[]][] = [
  ['field', ['farmland']],
  ['vines', ['farmland'], ['vineyard']],
  ['orchard', ['farmland'], ['orchard', 'plant_nursery']],
  ['grass', ['grass', 'wetland']],
  ['meadow', ['grass'], ['meadow', 'grassland', 'heath', 'fell', 'tundra']],
  ['scrub', ['grass'], ['scrub', 'shrubbery']],
  ['wood', ['wood']],
  ['sand', ['sand']],
  ['rock', ['rock']],
  ['ice', ['ice']],
];

/** The same kinds by Overture's land cover (../tiles/cover.ts), which knows the whole land: where the
 * map has no use of the land, in most of the open country outside Europe and in much of it, the ground
 * would be of the one colour of the land. Under all that the map knows. */
const OPEN: [name: keyof typeof near, subtypes: string[]][] = [
  ['field', ['crop']],
  ['meadow', ['grass', 'moss']],
  ['scrub', ['shrub']],
  ['bare', ['barren']],
  ['wood', ['forest', 'mangrove']],
  ['grass', ['wetland']],
  ['ice', ['snow']],
];
/** The layers of the land cover: the open ground by its kinds, and what is built up. */
export const COVER_GROUND = [...OPEN.map(([name]) => `open-${name}`), TOWN_GROUND[2]];

function townsLayers(): FillLayerSpecification[] {
  const tints = townTints(true) as Record<string, ExpressionSpecification>;
  const its = { source: TOWNS.protocol, minzoom: TOWNS.minzoom };
  const [ground, blocks] = TOWNS_GROUND;
  const seen = fill(ground, COARSE.town, tints[ground]!, undefined, townsOpacity);
  // Without a line round them, which would be seen where two tiles meet.
  Object.assign(seen.paint!, { 'fill-antialias': false });
  return [
    { ...seen, ...its, maxzoom: FAR_WHOLE },
    {
      ...fill(
        blocks,
        COARSE.blocks,
        tints[blocks]!,
        undefined,
        zoomed(1, TOWNS.maxzoom, 0, TOWNS.maxzoom + 0.5, 1, FAR_WHOLE, 1, FAR_WHOLE + 0.3, 0),
      ),
      ...its,
      minzoom: TOWNS.maxzoom,
      maxzoom: FAR_WHOLE + 0.3,
    },
  ];
}

/** `towns`: with the layers of the archive of towns. */
export function mapStyle(towns = false): StyleSpecification {
  const paths = road('path', ['path', 'track'], 14.5, 2.2, 0.6);
  const roads = [
    road('service', ['service'], 13.5, 4, 0.5),
    road('street', ['minor'], 12, 7, 0.8),
    road('collector', ['tertiary', 'secondary'], 9, 10, 0.5),
    road('main', ['primary', 'trunk'], 7, 13, 0.6),
    road('motorway', ['motorway'], 5, 20, 0.6),
  ];
  const far = farLayers(false);
  const tints = townTints(false);
  const layers: LayerSpecification[] = [
    { id: 'land', type: 'background', paint: { 'background-color': ground('land') } },
    {
      id: 'relief',
      type: 'raster',
      source: 'relief',
      maxzoom: 10.5,
      paint: {
        'raster-opacity': zoomed(1, 0, 0.75, 5, 0.65, 8, 0.45, 10.5, 0),
        'raster-saturation': 0.15,
      },
    },
    ...OPEN.map(([name, subtypes]) => ({
      ...fill(
        `open-${name}`,
        COVER_LAYER,
        ground(name),
        ['in', ['get', 'subtype'], ['literal', subtypes]],
        zoomed(1, COVER.minzoom, 0, COVER.minzoom + 0.4, 1),
      ),
      source: COVER.protocol,
      minzoom: COVER.minzoom,
    })),
    // Under the woods and fields: the bounds of a suburb take in what lies round it.
    {
      ...fill(
        TOWN_GROUND[2],
        COVER_LAYER,
        tints[TOWN_GROUND[2]],
        ['==', ['get', 'subtype'], 'urban'],
        zoomed(1, COVER.minzoom, 0, COVER.minzoom + 0.4, 1),
      ),
      source: COVER.protocol,
      minzoom: COVER.minzoom,
      // It is as green as the land by then, but whoever zooms out from a town needs it in a moment.
      maxzoom: HOUSES_FROM,
    },
    // Not the bounds of suburbs and quarters: some towns have them and others none.
    ...(
      [
        [TOWN_GROUND[0], 'residential'],
        [TOWN_GROUND[1], 'commercial', 'retail', 'industrial', 'railway'],
      ] as const
    ).map(([id, ...classes]) =>
      fill(id, 'landuse', tints[id], classIs(...classes), zoomed(1, 6, 0.5, 8, 0.95)),
    ),
    ...(towns ? townsLayers() : []),
    ...COVERS.flatMap(([name, classes, subclasses]) => [
      // The crowns of a wood cover its paths.
      ...(name === 'wood' ? paths : []),
      fill(
        `cover-${name}`,
        'landcover',
        ground(name),
        subclasses
          ? ['all', classIs(...classes), ['in', ['get', 'subclass'], ['literal', subclasses]]]
          : classIs(...classes),
        zoomed(1, 6, 0.6, 9, 1),
      ),
    ]),
    fill(
      'green',
      'landuse',
      ground('grass'),
      classIs('cemetery', 'pitch', 'stadium', 'zoo', 'playground', 'track'),
    ),
    {
      id: 'waterways',
      type: 'line',
      source,
      'source-layer': 'waterway',
      filter: overGround,
      paint: { 'line-color': ground('water'), 'line-width': zoomed(1.5, 8, 0.5, 14, 2, 18, 14) },
    },
    { ...fill('world-water', 'water', colours.water), source: WORLD, maxzoom: far['world-water'] },
    fill('water', 'water', ground('water'), overGround),
    fill('squares', 'transportation', ground('road'), ['==', ['geometry-type'], 'Polygon']),
    ...roads.map(([edge]) => edge),
    ...roads.map(([, surface]) => surface),
    {
      id: 'rail',
      type: 'line',
      source,
      'source-layer': 'transportation',
      minzoom: 11,
      filter: ['all', classIs('rail', 'transit'), overGround],
      paint: { 'line-color': ground('rail'), 'line-width': zoomed(1.5, 11, 0.5, 15, 1.4, 19, 5) },
    },
    {
      id: 'region-borders',
      type: 'line',
      source,
      'source-layer': 'boundary',
      minzoom: 4,
      maxzoom: 11,
      filter: ['all', ['==', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]],
      paint: {
        'line-color': colours.border,
        'line-width': 0.8,
        'line-dasharray': [4, 3],
        'line-opacity': zoomed(1, 4, 0, 5.5, 0.7, 9, 0.7, 11, 0),
      },
    },
    { ...borders('world-borders', WORLD), maxzoom: far['world-borders'] },
    { ...borders('borders', source), maxzoom: 12 },
    names(
      FIRST_NAMES,
      ['==', ['geometry-type'], 'Point'],
      zoomed(1, 2, 10, 8, 13),
      { minzoom: 2, maxzoom: 13 },
      { layer: 'water_name', colour: '#5b8298' },
    ),
    names(
      'country-names',
      classIs('country'),
      zoomed(1, 1, 9, 6, 13),
      { minzoom: 1.5, maxzoom: 6 },
      { capitals: true, from: WORLD },
    ),
    names('city-names', classIs('city'), zoomed(1, 3, 10, 12, 18), { minzoom: 3, maxzoom: 14 }),
    names('town-names', classIs('town'), zoomed(1, 7, 10, 13, 15), { minzoom: 7, maxzoom: 14.5 }),
    names('village-names', classIs('village'), zoomed(1, 10, 10, 14, 13), {
      minzoom: 10,
      maxzoom: 15,
    }),
  ];
  return {
    version: 8,
    projection: { type: 'globe' },
    sky: {
      'sky-color': SKY,
      'horizon-color': turned(FAR_HAZE, HAZE),
      'fog-color': turned(FAR_HAZE, HAZE),
      'sky-horizon-blend': 0.7,
      'horizon-fog-blend': 0.6,
      'fog-ground-blend': 0.85,
      'atmosphere-blend': zoomed(1, 0, 1, 6, 1, 9, 0),
    },
    glyphs: GLYPHS,
    sources: {
      // A tile of zoom 2 or 3 holds the names of a thousand towns in all languages, 0.5 MB and
      // more. So the globe is drawn from the four tiles of zoom 1, a tenth of a MB each.
      [WORLD]: { type: 'vector', url: `${HOST}/planet`, maxzoom: 1 },
      [source]: { type: 'vector', url: `${HOST}/planet`, minzoom: LEVELS[0].level },
      [COVER.protocol]: {
        type: 'vector',
        tiles: [`${COVER.protocol}://{z}/{x}/{y}`],
        minzoom: COVER.minzoom,
        maxzoom: COVER.maxzoom,
      },
      ...(towns && {
        [TOWNS.protocol]: {
          type: 'vector' as const,
          tiles: [`${TOWNS.protocol}://{z}/{x}/{y}`],
          minzoom: TOWNS.minzoom,
          maxzoom: TOWNS.maxzoom,
        },
      }),
      // Natural Earth's shaded relief, for the look of the whole globe.
      relief: {
        type: 'raster',
        tiles: [`${HOST}/natural_earth/ne2sr/{z}/{x}/{y}.png`],
        tileSize: 512,
        // Finer ones are a hundred requests in a flight, most of them given up again, for which the
        // server closes the connection on a slow link.
        maxzoom: 2,
      },
    },
    layers: layers.map((layer) =>
      'source' in layer && layer.source === source
        ? { ...layer, minzoom: Math.max(layer.minzoom ?? 0, WORLD_TO) }
        : layer,
    ),
  };
}
