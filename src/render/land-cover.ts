import type { Vec2 } from '../geo/vec2';
import type { ContextFeature } from '../schema';

/**
 * Land cover (docs/findings/2026-12-12-land-cover): how each kind the importer names
 * (src/importers/osm/land-cover.ts, the area's `sub`) looks, one entry a kind. Its colours on the
 * light and dark map and in the model city; the texture the 3D ground draws on it (context.ts,
 * `groundMaterial`) and the 2D map's pattern; and what grows on it (vegetation.ts). The drawn styles
 * take their own ground or grass by the light colour's hue, as for every area.
 */

/** The ground's procedural textures. Their order is the shader's pattern number. */
export const patterns = [
  'plain',
  // The place's grass (grass.ts): lawns and meadows.
  'lawn',
  'meadow',
  // Noise patches of the accent colour at `periodM`: rough grass, scrub, wetland.
  'mottle',
  // Ploughed or drilled furrows across the field's long axis, `periodM` apart.
  'furrows',
  // Planted rows along the long axis, `periodM` apart, bare soil between.
  'rows',
  // Mown stripes along the long axis, `periodM` wide.
  'stripes',
  // Heather: small clumps of the accent in a brown-green ground.
  'heather',
  // Wet ground: dark pools and a sheen.
  'wet',
  // Sand, shingle and rock: a fine grain, and ripples on sand.
  'grain',
  // Forest floor: leaf litter and moss under the crowns.
  'litter',
  // Ground solar: rows of panel tables `periodM` apart across the equator-facing axis
  // (`coverAxisOf`), the accent the panels' own colour.
  'panels',
] as const;
export type Pattern = (typeof patterns)[number];

export type TreeSource =
  'osm' | 'row' | 'wood' | 'scrub' | 'park' | 'street' | 'orchard' | 'shrub' | 'hedge';

/** A plant of a cover: its share of conifers, height and crown ranges, and what it counts as. */
export interface Plant {
  needle: number;
  heightM: [number, number];
  crownM: [number, number];
  source: TreeSource;
}
/** How plants stand on a cover: `scatter`, uniformly at random, one per `m2`; `clusters`, as many,
 * kept where a value noise of `scaleM` is high, so thickets and clearings; `rows`, a lattice along
 * the area's long axis, `rowM` between rows and `alongM` along them, each plant moved up to
 * `jitterM` and a share `gaps` missing. Scattered plants stand at least 0.7 √`m2` apart, clustered
 * ones `spacingM`. */
export type Cover =
  | { kind: 'scatter'; m2: number; plant: Plant }
  | { kind: 'clusters'; m2: number; plant: Plant; spacingM: number; scaleM: number }
  | {
      kind: 'rows';
      rowM: number;
      alongM: number;
      jitterM: number;
      gaps: number;
      plant: Plant;
    };

export interface LandCoverType {
  /** Light and dark map colours, and the model city's. */
  light: number;
  dark: number;
  model: number;
  /** The Standard 3D view's ground (light appearance): halfway from the map's pale colour to the
   * model city's, so lawns, meadows and fields read as natural greens and crops under the 3D
   * light rather than washed out (or, through the grass shader, as lime). */
  ground: number;
  /** Over the light colour, the texture's second colour (a multiplier, white for none). */
  accent: number;
  pattern: Pattern;
  /** The texture's period, metres. */
  periodM: number;
  /** How strongly the texture shows, 0 to 1. */
  contrast: number;
  /** A sown field's tramlines (the sprayer's wheel tracks), this far apart along its long axis,
   * metres: the field's drilling direction still shows where its rows are finer than a pixel. */
  tramM?: number;
  /** Draw order among land cover: 1 the broad cover, 2 the details over it (a bunker on a
   * fairway on the course). Built land use (residential and the like) is 0. */
  layer: 1 | 2;
  /** A grassy kind's ground is the place's grass (render3d/grass.ts) in its colour: mown (a lawn)
   * or long (a meadow); its pattern goes over that. */
  grass?: 'lawn' | 'meadow';
  /** Plants on it, and along its edge (a forest's margin). */
  cover?: Cover;
  edge?: { spacingM: number; plant: Plant };
  /** Nothing generated grows on it, nor reaches over it (greens, bunkers). */
  open?: boolean;
  /** Drawn over the water it reaches into (TASK-488's beaches). */
  overWater?: boolean;
  /** Its broad category (`coverCategory`), which decides how its edge meets its neighbour's. */
  category: CoverCategory;
  /** How it takes rain and snow (`coverWeather`). */
  weather: CoverWeather;
}

/** The broad categories of land cover: open country (fields, meadows, heath, wetland), woods,
 * managed green (parks, lawns, golf, cemeteries), built or paved ground, and bare ground. */
export type CoverCategory = 'rural' | 'woodland' | 'managed' | 'built' | 'bare';

/**
 * How a kind takes the weather (TASK-516's wet and snowy surfaces, render3d/wet-snow.ts), drawn by
 * render3d/land-cover.ts over its texture. `wetDark`: its albedo soaked, over dry (soil darkens
 * more than grass), more saturated as it darkens; `sheen`: the share of a wet surface's sky
 * reflection it shows (mud and wetland glisten, grass does not); `puddles`: how readily water
 * stands in its lows (a field's tramlines and furrows, a wetland's pools; 0, none); `snow`: how
 * much of it a full snow covers where its pattern is light (1 all of it); `snowSign`: +1 the snow
 * gathers in the pattern (furrows, ruts), -1 the pattern pokes through (heather, reeds, clumps),
 * 0 neither (a forest floor's snow is patchy under the crowns).
 */
export interface CoverWeather {
  wetDark: number;
  sheen: number;
  puddles: number;
  snow: number;
  snowSign: -1 | 0 | 1;
}

const tree = (needle: number, heightM: [number, number], crownM: [number, number]): Plant => ({
  needle,
  heightM,
  crownM,
  source: 'wood',
});
const shrub = (heightM: [number, number], crownM: [number, number], needle = 0): Plant => ({
  needle,
  heightM,
  crownM,
  source: 'shrub',
});
const fruit = (heightM: [number, number], crownM: [number, number]): Plant => ({
  needle: 0,
  heightM,
  crownM,
  source: 'orchard',
});
const forest = (needle: number): Partial<LandCoverType> => ({
  pattern: 'litter',
  periodM: 6,
  contrast: 0.5,
  // V106's density: a tree to 40 m².
  cover: { kind: 'scatter', m2: 40, plant: tree(needle, [8, 14], [4, 6]) },
  edge: { spacingM: 7, plant: shrub([2, 4.5], [2.5, 4]) },
});
/** A colour's dark-appearance variant: its hue at about a fifth of its lightness, less saturated,
 * as TASK-166 darkened the greens. */
function dark(light: number): number {
  const r = ((light >> 16) & 255) / 255,
    g = ((light >> 8) & 255) / 255,
    b = (light & 255) / 255;
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const k = 0.2 / Math.max(y, 1e-3);
  const channel = (c: number) => Math.round(Math.min(1, y * k + (c - y) * k * 0.9) * 255);
  return (channel(r) << 16) | (channel(g) << 8) | channel(b);
}
/** Halfway (`t`) from one colour to another, channel by channel. */
function mixHex(a: number, b: number, t: number): number {
  const channel = (shift: number) =>
    Math.round(((a >> shift) & 255) * (1 - t) + ((b >> shift) & 255) * t) << shift;
  return channel(16) | channel(8) | channel(0);
}
/** The weather of each category, and of the kinds that differ from theirs (`coverWeather`). */
const weathers = {
  rural: { wetDark: 0.82, sheen: 0, puddles: 0, snow: 1, snowSign: 0 },
  // Under the crowns the snow lies in patches; no water stands on the litter.
  woodland: { wetDark: 0.8, sheen: 0, puddles: 0, snow: 0.55, snowSign: 0 },
  managed: { wetDark: 0.86, sheen: 0, puddles: 0, snow: 1, snowSign: 0 },
  built: { wetDark: 0.7, sheen: 0.3, puddles: 0.6, snow: 1, snowSign: 0 },
  bare: { wetDark: 0.74, sheen: 0.15, puddles: 0.3, snow: 1, snowSign: 0 },
  // Sown and ploughed soil: dark and saturated wet, puddles along the tramlines and in the
  // furrows' lows; under snow mostly white, the furrows full and the ridges a little darker.
  sown: { wetDark: 0.6, sheen: 0.15, puddles: 1, snow: 0.86, snowSign: 1 },
  ploughed: { wetDark: 0.55, sheen: 0.2, puddles: 1, snow: 0.82, snowSign: 1 },
  // Heather, scrub and reeds poke through the snow.
  clumps: { wetDark: 0.8, sheen: 0, puddles: 0, snow: 0.5, snowSign: -1 },
  // Wet ground: a sheen, water in its pools, its pools and tussocks showing through the snow.
  wet: { wetDark: 0.74, sheen: 0.6, puddles: 1, snow: 0.6, snowSign: -1 },
  mud: { wetDark: 0.7, sheen: 0.8, puddles: 1, snow: 1, snowSign: 0 },
  panels: { wetDark: 0.8, sheen: 0.3, puddles: 0, snow: 0.75, snowSign: -1 },
} satisfies Record<string, CoverWeather>;

type Entry = Omit<
  LandCoverType,
  | 'dark'
  | 'ground'
  | 'accent'
  | 'pattern'
  | 'periodM'
  | 'contrast'
  | 'layer'
  | 'category'
  | 'weather'
> &
  Partial<LandCoverType>;
const entry = (e: Entry): LandCoverType => ({
  // Set below by kind (`coverCategories`, `coverWeather`).
  category: 'rural',
  weather: weathers.rural,
  dark: dark(e.light),
  ground: mixHex(e.light, e.model, 0.5),
  accent: 0xffffff,
  pattern: 'plain',
  periodM: 4,
  contrast: 0.5,
  layer: 1,
  ...e,
});
const lawn = (light: number, model: number, more: Partial<LandCoverType> = {}) =>
  entry({
    light,
    model,
    pattern: 'lawn',
    grass: more.pattern === 'meadow' ? 'meadow' : 'lawn',
    ...more,
  });
const field = (light: number, model: number, more: Partial<LandCoverType> = {}) =>
  entry({
    light,
    model,
    pattern: 'furrows',
    accent: 0xe8dcc8,
    periodM: 0.75,
    contrast: 0.6,
    tramM: 21,
    ...more,
  });

/** Every kind the importer makes, by key. `wood`, `wood:*` and `nature_reserve` read as `forest`
 * (`landCoverOf`). */
export const landCoverTypes: Record<string, LandCoverType> = {
  // Lawns and parks: the existing green, with the place's grass.
  park: lawn(0xcfe7c5, 0x7fae52, {
    dark: 0x223628,
    cover: {
      kind: 'scatter',
      m2: 300,
      plant: { ...tree(0.15, [8, 14], [4, 6]), source: 'park' },
    },
  }),
  garden: lawn(0xcfe7c5, 0x7fae52, {
    dark: 0x223628,
    cover: { kind: 'scatter', m2: 250, plant: fruit([3, 6], [2.5, 4]) },
  }),
  grass: lawn(0xcfe7c5, 0x7fae52, { dark: 0x223628 }),
  village_green: lawn(0xcfe7c5, 0x7fae52, { dark: 0x223628 }),
  recreation_ground: lawn(0xcfe7c5, 0x7fae52, { dark: 0x223628 }),
  pitch: lawn(0xcfe7c5, 0x7fae52, { dark: 0x223628, layer: 2, open: true }),
  playground: lawn(0xcfe7c5, 0x7fae52, { dark: 0x223628, layer: 2, open: true }),
  flowerbed: entry({
    light: 0xe6d8d2,
    model: 0x9b7a6c,
    pattern: 'heather',
    accent: 0xf0b8c8,
    periodM: 0.6,
    contrast: 0.8,
    layer: 2,
  }),
  greenfield: entry({
    grass: 'meadow',
    light: 0xdfe6c9,
    model: 0x98a05e,
    pattern: 'mottle',
    accent: 0xd8c9a8,
    periodM: 5,
  }),
  animal_keeping: entry({
    grass: 'lawn',
    light: 0xd8e3c0,
    model: 0x8e9c58,
    pattern: 'mottle',
    accent: 0xcdbb98,
    periodM: 3,
  }),
  // Meadows and grassland: longer grass, with the odd solitary tree.
  meadow: lawn(0xd6e6c0, 0x93a75c, {
    pattern: 'meadow',
    cover: { kind: 'scatter', m2: 6000, plant: tree(0.05, [10, 16], [6, 9]) },
  }),
  grassland: entry({
    grass: 'meadow',
    light: 0xdce4bf,
    model: 0xa0a464,
    pattern: 'mottle',
    accent: 0xe2d9a8,
    periodM: 7,
  }),
  // Fields: an untagged crop is one of the looks below by a hash of the field (`landCoverOf`).
  farmland: field(0xeee5c6, 0xc2ad68),
  'farmland:cereal': field(0xf0e3bd, 0xc9b46a, { accent: 0xe9d3a0 }),
  'farmland:maize': field(0xd3e2b8, 0x6f9a42, {
    pattern: 'rows',
    accent: 0xc8b79a,
    periodM: 0.75,
  }),
  'farmland:rapeseed': field(0xf1eaa8, 0xbcc83a, { accent: 0xa6c24c, periodM: 0.5 }),
  'farmland:vegetables': field(0xdcdcc0, 0x8c8a55, {
    pattern: 'rows',
    accent: 0xb89f82,
    periodM: 0.9,
  }),
  'farmland:grass': lawn(0xd3e8c0, 0x88ab56, { pattern: 'stripes', periodM: 6, contrast: 0.3 }),
  'farmland:flowers': field(0xefdcdc, 0xb79aa0, {
    pattern: 'rows',
    accent: 0xc8e0b8,
    periodM: 0.8,
  }),
  'farmland:ploughed': field(0xe4d6c2, 0x8f7558, {
    accent: 0xc4ae94,
    periodM: 0.6,
    contrast: 0.7,
    tramM: 0,
  }),
  'farmland:young': field(0xdbe6c0, 0x93ad58, { accent: 0xd8c8ae, periodM: 0.15, contrast: 0.5 }),
  // Planted rows: orchards, vineyards, nurseries.
  orchard: entry({
    grass: 'lawn',
    light: 0xd4e6bd,
    model: 0x88a551,
    pattern: 'rows',
    accent: 0xe1dcc0,
    periodM: 6,
    contrast: 0.35,
    cover: {
      kind: 'rows',
      rowM: 6,
      alongM: 4.5,
      jitterM: 0.3,
      gaps: 0.06,
      plant: fruit([3.5, 5.5], [3, 4]),
    },
  }),
  'orchard:meadow': lawn(0xd6e6c0, 0x93a75c, {
    pattern: 'meadow',
    cover: {
      kind: 'rows',
      rowM: 11,
      alongM: 11,
      jitterM: 2.5,
      gaps: 0.2,
      plant: fruit([5, 8], [5, 7]),
    },
  }),
  vineyard: entry({
    light: 0xdfe2c0,
    model: 0x9a8e62,
    pattern: 'rows',
    accent: 0xb6c890,
    periodM: 2.2,
    contrast: 0.6,
    cover: {
      kind: 'rows',
      rowM: 2.2,
      alongM: 1.2,
      jitterM: 0.05,
      gaps: 0.04,
      plant: fruit([1.4, 1.8], [0.8, 1]),
    },
  }),
  plant_nursery: entry({
    light: 0xd5e5c4,
    model: 0x7f9a52,
    pattern: 'rows',
    accent: 0xd4c7ad,
    periodM: 1.8,
    contrast: 0.5,
    cover: {
      kind: 'rows',
      rowM: 1.8,
      alongM: 1.5,
      jitterM: 0.1,
      gaps: 0.15,
      plant: { ...shrub([0.8, 2.5], [0.8, 1.4], 0.4), source: 'orchard' },
    },
  }),
  // Allotments (src/render/allotments.ts): the site is its grass paths, a little worn; its plots'
  // lawns and beds are areas of their own over it, and its trees stand in the plots.
  allotments: lawn(0xd0e4b6, 0x86a958),
  'allotments:plot': lawn(0xc4e0aa, 0x72a244, { layer: 2 }),
  // The worn paths between the plots: yellowish dirt, a little darker here and there.
  'allotments:path': entry({
    light: 0xe9dcb8,
    model: 0xcdb27f,
    pattern: 'mottle',
    accent: 0xbb9d6c,
    periodM: 2.4,
    contrast: 0.3,
    layer: 2,
  }),
  // A garden house's terrace: pale concrete slabs.
  'allotments:terrace': entry({
    light: 0xe4e0d6,
    model: 0xb4ad9f,
    pattern: 'mottle',
    accent: 0xc9c3b5,
    periodM: 0.6,
    contrast: 0.25,
    layer: 2,
  }),
  // Beds of potatoes and of beans up canes, and flowers to cut.
  'allotments:bed:potatoes': entry({
    light: 0xd6c8a6,
    model: 0x86704f,
    pattern: 'rows',
    accent: 0x8fae62,
    periodM: 0.75,
    contrast: 0.7,
    layer: 2,
  }),
  'allotments:bed:beans': entry({
    light: 0xd8c6a8,
    model: 0x8c7356,
    pattern: 'rows',
    accent: 0x7f9f58,
    periodM: 1.1,
    contrast: 0.55,
    layer: 2,
  }),
  'allotments:flowers': entry({
    light: 0xe0d2c6,
    model: 0x8f7a62,
    pattern: 'rows',
    accent: 0xd88aa8,
    periodM: 0.6,
    contrast: 0.7,
    layer: 2,
  }),
  'allotments:bed': entry({
    light: 0xd8c6a8,
    model: 0x8c7356,
    pattern: 'rows',
    accent: 0xa9c486,
    periodM: 0.7,
    contrast: 0.6,
    layer: 2,
  }),
  cemetery: lawn(0xd2e3cb, 0x7c9a55, {
    cover: {
      kind: 'scatter',
      m2: 120,
      plant: { ...tree(0.5, [4, 10], [2, 4.5]), source: 'park' },
    },
  }),
  // Woods.
  forest: entry({ light: 0xb9dcae, model: 0x5f7a3c, accent: 0xc8b89a, ...forest(0.15) }),
  'forest:broadleaved': entry({ light: 0xbcdeae, model: 0x627f3e, accent: 0xc8b089, ...forest(0) }),
  'forest:needleleaved': entry({
    light: 0xb0d4ab,
    model: 0x56703a,
    accent: 0xb8a890,
    ...forest(1),
  }),
  'forest:mixed': entry({ light: 0xb6d9ad, model: 0x5b763c, accent: 0xc4b294, ...forest(0.5) }),
  // Scrub and heath: thickets and clumps by a noise map.
  scrub: entry({
    light: 0xc8e0b6,
    model: 0x6f8c45,
    pattern: 'mottle',
    accent: 0xb4cc98,
    periodM: 4,
    cover: {
      kind: 'clusters',
      m2: 60,
      spacingM: 2.6,
      scaleM: 22,
      plant: { ...shrub([3, 6], [3, 4]), source: 'scrub' },
    },
  }),
  heath: entry({
    light: 0xdcd3cc,
    model: 0x8a7468,
    pattern: 'heather',
    accent: 0xc9a8c4,
    periodM: 0.8,
    contrast: 0.7,
    cover: {
      kind: 'clusters',
      m2: 400,
      spacingM: 2,
      scaleM: 30,
      plant: shrub([0.8, 2.5], [1.2, 2.5], 0.5),
    },
  }),
  // Wetland: wet ground, reeds in the texture (and the model city's tufts), trees in a swamp.
  wetland: entry({
    light: 0xc8e2d4,
    model: 0x6c8a63,
    pattern: 'wet',
    accent: 0xa8c8c8,
    periodM: 9,
  }),
  'wetland:marsh': entry({
    light: 0xcae3cf,
    model: 0x7a9060,
    pattern: 'wet',
    accent: 0xb0cfc4,
    periodM: 8,
  }),
  'wetland:reedbed': entry({
    light: 0xd6dfb6,
    model: 0xa39a64,
    pattern: 'mottle',
    accent: 0xe4d6a4,
    periodM: 2,
    contrast: 0.7,
  }),
  'wetland:swamp': entry({
    light: 0xb5d7c0,
    model: 0x5d7449,
    pattern: 'wet',
    accent: 0x9cbcb4,
    periodM: 6,
    cover: {
      kind: 'clusters',
      m2: 80,
      spacingM: 4,
      scaleM: 25,
      plant: tree(0, [6, 12], [3.5, 5.5]),
    },
  }),
  'wetland:bog': entry({
    light: 0xd6d6bf,
    model: 0x857a58,
    pattern: 'heather',
    accent: 0xc4b48c,
    periodM: 1.5,
    cover: {
      kind: 'clusters',
      m2: 600,
      spacingM: 4,
      scaleM: 35,
      plant: tree(0.3, [3, 7], [2, 3.5]),
    },
  }),
  'wetland:wet_meadow': lawn(0xcfe7cc, 0x7aa05a, {
    pattern: 'wet',
    grass: 'meadow',
    accent: 0xbcd8c8,
    periodM: 10,
    contrast: 0.35,
  }),
  // Golf: the course is rough with stands of trees; its parts are drawn over it, open.
  golf_course: entry({
    grass: 'lawn',
    light: 0xcfe6bf,
    model: 0x7da04c,
    pattern: 'mottle',
    accent: 0xc0dca8,
    periodM: 6,
    cover: {
      kind: 'clusters',
      m2: 500,
      spacingM: 5,
      scaleM: 40,
      plant: tree(0.3, [8, 15], [4, 7]),
    },
  }),
  'golf:rough': entry({
    grass: 'meadow',
    light: 0xcfe5bc,
    model: 0x82a04e,
    pattern: 'mottle',
    accent: 0xc8dcaa,
    periodM: 3,
    layer: 2,
  }),
  'golf:fairway': lawn(0xbfe3b0, 0x77b04a, {
    pattern: 'stripes',
    periodM: 8,
    contrast: 0.35,
    layer: 2,
    open: true,
  }),
  'golf:tee': lawn(0xb8e0a9, 0x72b24a, {
    pattern: 'stripes',
    periodM: 2,
    contrast: 0.3,
    layer: 2,
    open: true,
  }),
  'golf:green': lawn(0xaedca0, 0x6cb848, {
    pattern: 'stripes',
    periodM: 1.5,
    contrast: 0.25,
    layer: 2,
    open: true,
  }),
  'golf:bunker': entry({
    light: 0xf1e8c8,
    model: 0xd8c89a,
    pattern: 'grain',
    periodM: 1,
    layer: 2,
    open: true,
  }),
  // Bare and hard ground.
  farmyard: entry({
    light: 0xe9e5dc,
    model: 0xa39d90,
    pattern: 'mottle',
    accent: 0xd8d0c0,
    periodM: 3,
    contrast: 0.3,
  }),
  greenhouse_horticulture: entry({
    light: 0xe4ebe8,
    model: 0xc8d0cc,
    pattern: 'stripes',
    periodM: 3.2,
    contrast: 0.25,
  }),
  brownfield: entry({
    light: 0xe5e0d4,
    model: 0xa39a88,
    pattern: 'mottle',
    accent: 0xd8dcc0,
    periodM: 5,
  }),
  quarry: entry({
    light: 0xe0dcd6,
    model: 0xb0aa9c,
    pattern: 'grain',
    accent: 0xd0c8bc,
    periodM: 6,
    contrast: 0.7,
  }),
  landfill: entry({
    light: 0xe2ddd2,
    model: 0x9d9584,
    pattern: 'mottle',
    accent: 0xd0d4c0,
    periodM: 4,
  }),
  beach: entry({
    light: 0xefe3c0,
    model: 0xd9c9a0,
    pattern: 'grain',
    accent: 0xe8d8b0,
    periodM: 2,
    overWater: true,
  }),
  sand: entry({
    light: 0xefe3c0,
    model: 0xd9c9a0,
    pattern: 'grain',
    accent: 0xe8d8b0,
    periodM: 2,
    overWater: true,
  }),
  shingle: entry({
    light: 0xe1ded6,
    model: 0xb8b2a6,
    pattern: 'grain',
    accent: 0xc8c4bc,
    periodM: 0.3,
    overWater: true,
  }),
  dune: entry({
    light: 0xebe2c4,
    model: 0xd2c59a,
    pattern: 'grain',
    accent: 0xd8dcb0,
    periodM: 3,
    overWater: true,
    cover: { kind: 'clusters', m2: 300, spacingM: 3, scaleM: 18, plant: shrub([0.6, 1.5], [1, 2]) },
  }),
  mud: entry({
    light: 0xd9d2c4,
    model: 0x8a7d68,
    pattern: 'wet',
    accent: 0xc4c0b8,
    periodM: 5,
    overWater: true,
  }),
  rock: entry({
    light: 0xdddbd6,
    model: 0xa8a49c,
    pattern: 'grain',
    accent: 0xc8c4bc,
    periodM: 1.5,
    contrast: 0.7,
  }),
  // Ground solar (src/importers/osm/solar.ts), last so the kinds above keep their numbers: a park's
  // rows of panels over meadow, a mapped array of them, a park whose arrays are mapped (its fenced
  // meadow between them), and a floating park's floats on a lake.
  solar: entry({
    light: 0xcdd5df,
    model: 0x93a75c,
    ground: 0xa9b97f,
    grass: 'meadow',
    pattern: 'panels',
    accent: 0x2b3547,
    periodM: 9,
    contrast: 0.9,
  }),
  'solar:array': entry({
    light: 0xcdd5df,
    model: 0x93a75c,
    ground: 0xa9b97f,
    grass: 'meadow',
    pattern: 'panels',
    accent: 0x2b3547,
    periodM: 9,
    contrast: 0.9,
    layer: 2,
  }),
  'solar:grounds': lawn(0xdfe4d0, 0x93a75c, { pattern: 'meadow' }),
  'solar:floating': entry({
    light: 0xc6d0dc,
    model: 0x6f7f8a,
    pattern: 'panels',
    accent: 0x2b3547,
    periodM: 3,
    contrast: 0.9,
    overWater: true,
  }),
};
const kindsOf = (category: CoverCategory, keys: string[]) =>
  keys.map((key) => [key, category] as const);
/** Each kind's category (`CoverCategory`); the rest is open country. */
const coverCategories = new Map<string, CoverCategory>([
  ...kindsOf('managed', [
    'park',
    'garden',
    'grass',
    'village_green',
    'recreation_ground',
    'pitch',
    'playground',
    'flowerbed',
    'allotments',
    'allotments:plot',
    'allotments:path',
    'allotments:bed',
    'allotments:bed:potatoes',
    'allotments:bed:beans',
    'allotments:flowers',
    'cemetery',
    'golf_course',
    'golf:fairway',
    'golf:tee',
    'golf:green',
    'golf:rough',
  ]),
  ...kindsOf('woodland', ['forest', 'forest:broadleaved', 'forest:needleleaved', 'forest:mixed']),
  ...kindsOf('built', [
    'farmyard',
    'greenhouse_horticulture',
    'brownfield',
    'landfill',
    'allotments:terrace',
    'solar',
    'solar:array',
    'solar:grounds',
    'solar:floating',
  ]),
  ...kindsOf('bare', ['golf:bunker', 'quarry', 'beach', 'sand', 'shingle', 'dune', 'mud', 'rock']),
]);
/** The weather of the kinds that differ from their category's. */
const kindWeathers: Record<string, CoverWeather> = {
  'farmland:ploughed': weathers.ploughed,
  'allotments:bed': weathers.sown,
  'allotments:bed:potatoes': weathers.sown,
  'allotments:bed:beans': weathers.sown,
  'allotments:flowers': weathers.sown,
  'allotments:path': weathers.bare,
  heath: weathers.clumps,
  scrub: weathers.clumps,
  'wetland:reedbed': { ...weathers.clumps, sheen: 0.4 },
  'wetland:bog': { ...weathers.wet, snow: 0.55 },
  mud: weathers.mud,
  // Panels shed the snow and show through it; the meadow under them is managed grass.
  solar: weathers.panels,
  'solar:array': weathers.panels,
  'solar:floating': weathers.panels,
  'solar:grounds': weathers.managed,
};
for (const [key, type] of Object.entries(landCoverTypes)) {
  type.category = coverCategories.get(key) ?? 'rural';
  type.weather =
    kindWeathers[key] ??
    (key.startsWith('farmland') && type.pattern !== 'stripes'
      ? weathers.sown
      : type.pattern === 'wet'
        ? weathers.wet
        : weathers[type.category]);
}

/** The keys of `landCoverTypes` in a fixed order: a key's index is its number on the 3D ground. */
export const landCoverKeys = Object.keys(landCoverTypes);

/** The looks an untagged field takes, in proportion. */
const fieldLooks: [string, number][] = [
  ['farmland:cereal', 4],
  ['farmland:young', 3],
  ['farmland:ploughed', 2],
  ['farmland:maize', 2],
  ['farmland:grass', 1],
  ['farmland:rapeseed', 1],
];
const fieldTotal = fieldLooks.reduce((sum, [, w]) => sum + w, 0);

/** A repeatable hash of a ring, 0 to 1: its first vertex and length. */
export function ringSeed(ring: readonly Vec2[]): number {
  const p = ring[0] ?? { x: 0, y: 0 };
  let h = Math.imul(Math.round(p.x * 10), 0x9e3779b1) ^ Math.imul(Math.round(p.y * 10), 0x85ebca6b);
  h = Math.imul(h ^ ring.length, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x27d4eb2d);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

type Area = Extract<ContextFeature, { kind: 'area' }>;

/** The land cover of a green or land use area, with its key, or none (built land use, buildings,
 * water, parking). An untagged field takes one of `fieldLooks` by its ring's hash. */
export function landCoverOf(feature: Pick<Area, 'class' | 'sub' | 'rings'>) {
  if (feature.class !== 'green' && feature.class !== 'landuse') return;
  let key = feature.sub ?? (feature.class === 'green' ? 'grass' : '');
  if (key === 'wood' || key.startsWith('wood:')) key = 'forest' + key.slice(4);
  // A nature reserve is planted and grained as a wood: in a city it is mostly a wooded gorge,
  // ravine or bank (Ithaca's Cascadilla Gorge).
  if (key === 'nature_reserve') key = 'forest';
  if (key === 'farmland') {
    let u = ringSeed(feature.rings[0]!) * fieldTotal;
    for (const [look, weight] of fieldLooks)
      if ((u -= weight) < 0) {
        key = look;
        break;
      }
  }
  const type = landCoverTypes[key];
  return type && { key, index: landCoverKeys.indexOf(key), type };
}

/** The direction of a ring's long axis, radians from +x toward +y, in [0, π): the principal axis
 * of its edges, each weighted by its length (rows, furrows and stripes follow it). */
export function coverAxis(ring: readonly Vec2[]): number {
  let sxx = 0,
    syy = 0,
    sxy = 0;
  for (let i = 1; i < ring.length; i++) {
    const dx = ring[i]!.x - ring[i - 1]!.x,
      dy = ring[i]!.y - ring[i - 1]!.y;
    const length = Math.hypot(dx, dy);
    if (!length) continue;
    // Each edge's direction, doubled so opposite edges agree, weighted by its length.
    sxx += (dx * dx) / length;
    syy += (dy * dy) / length;
    sxy += (dx * dy) / length;
  }
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return angle < 0 ? angle + Math.PI : angle;
}

/** The rows of ground solar face the equator: they run east-west (axis 0), or along the area's
 * long axis where that lies within 30° of east-west (a park drawn square to a skewed field edge);
 * a north-south strip takes rows across it. */
export function equatorAxis(ring: readonly Vec2[]): number {
  const axis = coverAxis(ring);
  return Math.min(axis, Math.PI - axis) <= Math.PI / 6 + 1e-9 ? axis : 0;
}

const PHASE_STEP_M = 0.1;
/** An axis on a grid of 2^-15 rad, so that it and `AXIS_STRIDE` times a whole number up to 127
 * add exactly in a float32 (below 512, its step is 2^-15). */
const AXIS_GRID = 2 ** 15;
const AXIS_STRIDE = 4;

/** Ground solar's rows: their axis (`equatorAxis`, on a grid of 2^-15 rad, which the 3D ground
 * reads exactly) and where they start across it (m, within the pattern's period, a multiple of
 * 0.1 m). The bands are centred across the outline, as many whole ones as fit, so a mapped array's
 * one or two rows fall on its panels rather than a band cut by its outline with no table on it. */
export function solarRows(feature: Pick<Area, 'sub' | 'rings'>): {
  axis: number;
  steps: number;
} {
  const ring = feature.rings[0]!;
  const axis = Math.round(equatorAxis(ring) * AXIS_GRID) / AXIS_GRID;
  const period = landCoverTypes[feature.sub ?? '']?.periodM ?? 9;
  // The pattern's band: 40% of the period (render3d/land-cover.ts).
  const band = 0.4 * period;
  let vMin = Infinity,
    vMax = -Infinity;
  for (const p of ring) {
    const v = -Math.sin(axis) * p.x + Math.cos(axis) * p.y;
    vMin = Math.min(vMin, v);
    vMax = Math.max(vMax, v);
  }
  const spare = vMax - vMin - band;
  const start = vMin + (spare < 0 ? spare : spare % period) / 2;
  const count = Math.round(period / PHASE_STEP_M);
  const steps =
    ((Math.round((((start % period) + period) % period) / PHASE_STEP_M) % count) + count) % count;
  return { axis, steps };
}

/** Where a solar area's rows start (m), from `solarRows`' steps. */
export const solarPhase = (steps: number) => steps * PHASE_STEP_M;

/** The axis a land cover area's pattern and plants follow: `coverAxis` for most kinds, ground
 * solar's rows' (`solarRows`). */
export function coverAxisOf(feature: Pick<Area, 'sub' | 'rings'>): number {
  return feature.sub?.startsWith('solar') ? solarRows(feature).axis : coverAxis(feature.rings[0]!);
}

/** The 3D ground's `coverAxis` attribute: `coverAxisOf`, and for ground solar `AXIS_STRIDE` times
 * where its rows start (in 0.1 m steps), which render3d/land-cover.ts takes off with
 * `floor(axis * 0.25)`. Exact in a float32: every axis lies in [0, π), a solar one on a grid of
 * 2^-15 rad, and the sum below 512. */
export function coverAxisAttribute(feature: Pick<Area, 'sub' | 'rings'>): number {
  if (!feature.sub?.startsWith('solar')) return coverAxis(feature.rings[0]!);
  const { axis, steps } = solarRows(feature);
  return axis + AXIS_STRIDE * steps;
}

/** The colour of each kind for one appearance. */
export const landCoverColours = (appearance: 'light' | 'dark' | 'model' | 'ground') =>
  Object.fromEntries(landCoverKeys.map((key) => [key, landCoverTypes[key]![appearance]]));

/** The model city's extras by kind (docs/decisions/2026-12-09-model-city-style.md): its groves
 * (groves.ts) on parks and open green, its tufts (ground-cover.ts) on grass, scrub, heath and wet
 * ground, its shrubs and flower beds (greenery.ts) in parks and gardens. Fields, woods and bare
 * ground have their own cover or none. A lawn (grass, a village green, a recreation ground) stays
 * open: an occasional grove tree, tufts and flower beds, no shrubs; a meadow sparse clumps. */
const groveShares: Readonly<Record<string, number>> = {
  park: 1,
  garden: 1,
  cemetery: 1,
  meadow: 0.2,
  grassland: 0.2,
  grass: 0.04,
  village_green: 0.04,
  recreation_ground: 0.04,
};
const lawns = ['grass', 'village_green', 'recreation_ground'];
const shrubbed = [
  'park',
  'garden',
  'cemetery',
  'playground',
  'scrub',
  'flowerbed',
  ...landCoverKeys.filter((key) => key.startsWith('forest')),
];
const extras = {
  tufts: new Set([
    ...Object.keys(groveShares),
    'playground',
    'scrub',
    'heath',
    'greenfield',
    'animal_keeping',
    'orchard',
    'orchard:meadow',
    'golf_course',
    'golf:rough',
    'dune',
    ...landCoverKeys.filter((key) => key.startsWith('wetland')),
  ]),
  shrubs: new Set(shrubbed),
  beds: new Set([...shrubbed, ...lawns]),
};
/** The share of the model city's groves an area takes, 0 for none: a town's meadow takes its
 * sparse clumps, an open pasture of the country (2 ha and more) none. */
export const modelGroveShare = (feature: Pick<Area, 'class' | 'sub' | 'rings'>) => {
  if (feature.class !== 'green') return 0;
  const key = landCoverOf(feature)?.key ?? '';
  if ((key === 'meadow' || key === 'grassland') && ringArea(feature.rings[0]!) >= 20000) return 0;
  return groveShares[key] ?? 0;
};
export const modelExtra = (
  feature: Pick<Area, 'class' | 'sub' | 'rings'>,
  extra: keyof typeof extras | 'groves',
) => {
  if (extra === 'groves') return modelGroveShare(feature) > 0;
  if (feature.class !== 'green') return false;
  return extras[extra].has(landCoverOf(feature)?.key ?? '');
};
const ringArea = (ring: readonly Vec2[]) => {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!,
      q = ring[(i + 1) % ring.length]!;
    sum += p.x * q.y - q.x * p.y;
  }
  return Math.abs(sum / 2);
};

/** Value noise over the plane, 0 to 1, smooth across unit cells; repeatable. */
export function valueNoise(x: number, y: number): number {
  const ix = Math.floor(x),
    iy = Math.floor(y);
  const fx = x - ix,
    fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx),
    uy = fy * fy * (3 - 2 * fy);
  const h = (i: number, j: number) => {
    let k = Math.imul(i, 0x27d4eb2d) ^ Math.imul(j, 0x165667b1);
    k = Math.imul(k ^ (k >>> 15), 0x85ebca6b);
    k ^= k >>> 13;
    return (k >>> 0) / 4294967296;
  };
  const a = h(ix, iy),
    b = h(ix + 1, iy),
    c = h(ix, iy + 1),
    d = h(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** The 2D map's pattern for a texture (64 by 64, greyscale, white where it leaves the colour as is),
 * its period 16 texels: lines along x for rows, furrows and stripes, blotches and dots for the
 * rest. The map scales it to the kind's period and turns it to the area's long axis. */
export function patternPixels(pattern: Pattern, contrast: number): Uint8Array {
  const pixels = new Uint8Array(64 * 64 * 4);
  const depth = 60 * contrast;
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 64; x++) {
      // Periodic noise: the lattice wraps at 4 cells across the tile.
      const n = (s: number, ox = 0) => {
        const fx = (x / 16) * s + ox,
          fy = (y / 16) * s;
        const wrap = 4 * s;
        const h = (i: number, j: number) =>
          valueNoise(((i % wrap) + wrap) % wrap, ((j % wrap) + wrap) % wrap);
        const ix = Math.floor(fx),
          iy = Math.floor(fy);
        const tx = fx - ix,
          ty = fy - iy;
        const ux = tx * tx * (3 - 2 * tx),
          uy = ty * ty * (3 - 2 * ty);
        return (
          h(ix, iy) * (1 - ux) * (1 - uy) +
          h(ix + 1, iy) * ux * (1 - uy) +
          h(ix, iy + 1) * (1 - ux) * uy +
          h(ix + 1, iy + 1) * ux * uy
        );
      };
      const v = y % 16;
      const dark =
        pattern === 'rows' || pattern === 'panels'
          ? v < 7
            ? 1
            : 0
          : pattern === 'furrows'
            ? v < 2
              ? 1
              : 0
            : pattern === 'stripes'
              ? Math.floor(y / 16) % 2
              : pattern === 'mottle' || pattern === 'litter'
                ? Math.max(0, n(1) - 0.5) * 2.5
                : pattern === 'heather'
                  ? n(4) > 0.6
                    ? 1
                    : 0.2 * n(1)
                  : pattern === 'wet'
                    ? (v === 8 && (x + 16 * Math.floor(y / 16)) % 16 < 9 ? 1 : 0) +
                      Math.max(0, n(1) - 0.65) * 2
                    : pattern === 'grain'
                      ? n(8) * 0.6
                      : 0;
      const value = Math.round(255 - Math.min(1, dark) * depth);
      pixels.set([value, value, value, 255], (y * 64 + x) * 4);
    }
  return pixels;
}
