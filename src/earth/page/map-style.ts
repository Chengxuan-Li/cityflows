/** The flat map: OpenFreeMap's vector tiles (the OpenMapTiles schema) and its fonts, in quiet
 * colours. Land, water, woods and roads as plain shapes, few names, and no buildings: those are
 * ours (town-layer.ts). */
import type {
  ExpressionSpecification,
  FillLayerSpecification,
  LayerSpecification,
  LineLayerSpecification,
  StyleSpecification,
} from 'maplibre-gl';
import { between } from '../build/mix';
import { HAZE, SKY } from './light';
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
/** Where people live, as one tint: from afar it stands for the town, in the tone of its roofs
 * (far-look.ts). */
export const TOWN_GROUND = 'town';

const colours = {
  land: '#eeebe3',
  town: '#e8e4db',
  field: '#ece8d6',
  grass: '#d9e2c4',
  wood: '#c6d5b3',
  sand: '#f0e6c8',
  rock: '#e0dcd4',
  ice: '#f7fafb',
  water: '#a0c7d8',
  road: '#ffffff',
  edge: '#d5cfc3',
  major: '#fbf3df',
  /** Main roads from far off, where they have no edges. */
  farMajor: '#dcb98a',
  rail: '#c4beb4',
  border: '#a8a093',
  text: '#3f4b5b',
  halo: 'rgba(255, 255, 255, 0.85)',
};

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
  const line = (part: 'edge' | 'road', colour: string, more: number): LayerSpecification => ({
    id: `${id}-${part}`,
    type: 'line',
    source,
    'source-layer': 'transportation',
    minzoom: part === 'edge' ? Math.max(minzoom, 12) : minzoom,
    filter: ['all', classIs(...classes), overGround],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color':
        major && part === 'road'
          ? ['interpolate', ['linear'], ['zoom'], 10.5, colours.farMajor, 13, colour]
          : colour,
      'line-width': width(more),
    },
  });
  return [
    line('edge', colours.edge, 1.6),
    line('road', major ? colours.major : colours.road, 0),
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

/** The tint of the built-up ground by zoom: a town's tone from afar, `0xrrggbb`, until its blocks come
 * (handover.ts), then the quiet ground between them. As one colour and not as a thin one, so that
 * areas that lie over each other are not seen. */
export function townTint(tone?: number): ExpressionSpecification {
  const quiet = parseInt(colours.town.slice(1), 16);
  const land = parseInt(colours.land.slice(1), 16);
  const css = (hex: number) => `#${hex.toString(16).padStart(6, '0')}`;
  const from = tone === undefined ? quiet : between(land, tone, 0.85);
  return ['interpolate', ['linear'], ['zoom'], 12.7, css(from), 13.3, css(quiet)];
}

/** The letters of most names' labels, Latin and its accents. */
export const LETTERS = ['0-255', '256-511'].map((range) =>
  GLYPHS.replace('{fontstack}', encodeURIComponent(FONT)).replace('{range}', range),
);

export function mapStyle(): StyleSpecification {
  const roads = [
    road('path', ['path', 'track'], 14.5, 2.2, 0.6),
    road('service', ['service'], 13.5, 4, 0.5),
    road('street', ['minor'], 12, 7, 0.5),
    road('collector', ['tertiary', 'secondary'], 9, 10, 0.5),
    road('main', ['primary', 'trunk'], 7, 13, 0.6),
    road('motorway', ['motorway'], 5, 20, 0.6),
  ];
  const far = farLayers(false);
  const layers: LayerSpecification[] = [
    { id: 'land', type: 'background', paint: { 'background-color': colours.land } },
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
    // Under the woods and fields: the bounds of a suburb take in what lies round it.
    fill(
      TOWN_GROUND,
      'landuse',
      townTint(),
      classIs(
        ...['residential', 'suburb', 'quarter', 'neighbourhood'],
        ...['commercial', 'retail', 'industrial'],
      ),
      zoomed(1, 6, 0.5, 8, 0.95),
    ),
    fill(
      'cover',
      'landcover',
      [
        'match',
        ['get', 'class'],
        'wood',
        colours.wood,
        'grass',
        colours.grass,
        'farmland',
        colours.field,
        'sand',
        colours.sand,
        'rock',
        colours.rock,
        'ice',
        colours.ice,
        'wetland',
        colours.grass,
        colours.land,
      ],
      undefined,
      zoomed(1, 6, 0.6, 9, 1),
    ),
    fill(
      'green',
      'landuse',
      colours.grass,
      classIs('cemetery', 'pitch', 'stadium', 'zoo', 'playground', 'track'),
    ),
    {
      id: 'waterways',
      type: 'line',
      source,
      'source-layer': 'waterway',
      filter: overGround,
      paint: { 'line-color': colours.water, 'line-width': zoomed(1.5, 8, 0.5, 14, 2, 18, 14) },
    },
    { ...fill('world-water', 'water', colours.water), source: WORLD, maxzoom: far['world-water'] },
    fill('water', 'water', colours.water, overGround),
    fill('squares', 'transportation', colours.road, ['==', ['geometry-type'], 'Polygon']),
    ...roads.map(([edge]) => edge),
    ...roads.map(([, surface]) => surface),
    {
      id: 'rail',
      type: 'line',
      source,
      'source-layer': 'transportation',
      minzoom: 11,
      filter: ['all', classIs('rail', 'transit'), overGround],
      paint: { 'line-color': colours.rail, 'line-width': zoomed(1.5, 11, 0.5, 15, 1.4, 19, 5) },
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
      'horizon-color': HAZE,
      'fog-color': HAZE,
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
