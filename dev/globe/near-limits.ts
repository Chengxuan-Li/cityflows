// Prototype (not for main): how much a summary (near-summary.ts) that comes from a host may have of each
// thing. The makers of the page's half go along lines post by post and light by light, and through some lists
// pair by pair: a summary of a megabyte can say more than a browser has memory for, in one stage. So the reader
// holds every list and every line by its name before anything is built, and one without a limit here is an
// error of ours.
//
// A summary that a job has made itself is read whole all the same, and what is past a limit is only noted: the
// nine tiles are not the world, and a tile with more than is allowed here is slow to build, as it always was,
// but is not to lose its buildings and trees for that.
//
// `met` has the most of the nine tiles that were measured first (Freiburg, Tokyo twice, Zurich, Stuttgart,
// Phoenix, Frankfurt's airport, a wood, open land), and ten times that is allowed. What those have none or few of
// has what is allowed itself, by `most`; so has that of which one of their 99 neighbours has much more.
//
// THE COMPILER HOLDS THESE LISTS TO THE TYPES: each list that a summary can have, also deep in its JSON, has a
// limit here, one of places or pieces a limit of metres too, and so has each class of the land, or this does not
// compile. A class that is not here is none that a summary may have (near-shapes.ts `isAbout`).
import type { Vec2 } from '../../src/geo/vec2';
import type { AirsideGraph } from '../../src/network/airside';
import type { AllotmentLayout } from '../../src/render/allotments';
import type { Airport } from '../../src/schema/airport';
import type { ContextArea, ContextLine, ContextPoint } from '../../src/schema/city';
import type { InJson } from './near-shapes';
import type { Said } from './near-summary';

/** Holds a number against the most that it may be, and says what it is of. */
export type Within = (what: string, n: number, most: number, unit?: string) => void;

export interface Most {
  /** Entries of all lists of the name together, and of one. A line's are its corners. */
  all: number;
  one: number;
  /** Metres of the longest, and of all together. */
  longM?: number;
  allM?: number;
}
type MostLong = Required<Most>;
const TIMES = 10;
function most(all: number, one?: number): Most;
function most(all: number, one: number, longM: number, allM: number): MostLong;
function most(all: number, one = all, longM?: number, allM?: number): Most {
  return { all, one, ...(longM !== undefined && { longM, allM }) };
}
function met(all: number, one?: number): Most;
function met(all: number, one: number, longM: number, allM: number): MostLong;
function met(all: number, one = all, longM?: number, allM?: number): Most {
  if (longM === undefined) return most(TIMES * all, TIMES * one);
  return most(TIMES * all, TIMES * one, TIMES * longM, TIMES * allM!);
}
/** What a maker holds against all others of its kind, or of its place: four times the most that was met. */
const pairs = (all: number, one = all) => most(4 * all, 4 * one);
/** Places that are no line, one here and one there: from one to the next nothing is made. */
const places = (all: number, one = all) => most(all, one, Infinity, Infinity);

/** Whether the entries of a list are places, or pieces from a place to a place. */
type IsLong<I> = [I] extends [Vec2]
  ? [Vec2] extends [I]
    ? true
    : false
  : [I] extends [{ from: Vec2; to: Vec2 }]
    ? true
    : false;
/** The names of all lists in a thing, as the reader has them (near-columns.ts): `[]` for what is in one, and `{}`
 * for things by names of their own. Those that are long, or the others. */
type Lists<T, P extends string, Long extends boolean> = T extends Float64Array
  ? Long extends false
    ? P
    : never
  : T extends readonly (infer I)[]
    ? (IsLong<I> extends Long ? P : never) | Lists<I, `${P}[]`, Long>
    : T extends object
      ? string extends keyof T
        ? (Long extends false ? `${P}{}` : never) | Lists<T[string], `${P}{}`, Long>
        : {
            [K in keyof T & string]-?: Lists<T[K], P extends '' ? K : `${P}.${K}`, Long>;
          }[keyof T & string]
      : never;
type Limits<T> = Record<Lists<T, '', false>, Most> & Record<Lists<T, '', true>, MostLong>;
/** What goes in columns. Of a feature of the land that is its place alone. */
type InColumns = Omit<Said, 'plots' | 'airport' | 'airside' | 'land' | 'waters'> & {
  plots: { site: number }[];
  land: { rings: Vec2[][] }[];
  waters: { rings: Vec2[][] }[];
};

/** The most lists, records, places, and values in JSON or of a feature that are made of a summary: 3.7 times
 * those of central Tokyo, which has the most of the tiles that were built. They come to up to 370 MB that are
 * held, and to 0.9 GB while they are read. */
export const MOST_THINGS = 2 ** 22;
/** The longest that all lines of a summary may be together, metres: 4.4 times what central Tokyo has. */
export const MOST_LINES_M = 1e7;
/** The widest that anything may be, metres: 16 times the widest runway that was met. */
export const MOST_WIDTH_M = 1000;
/** The most of the numbers that are said of a thing in JSON or of the land, by their names; other metres are no
 * more than those of a place. No maker goes up what it may be given of the land step by step, but a tree keeps
 * off all that is within its crown. The highest there is has 830 m, and a map has no more than some 10 levels. */
export const MOST_SIZE: Record<string, number> = {
  ...{ widthM: MOST_WIDTH_M, depthM: MOST_WIDTH_M, diameterM: MOST_WIDTH_M, crownM: MOST_WIDTH_M },
  ...{ heightM: 1000, layer: 20 },
};
/** The longest that a text may be that is said of the land: OpenStreetMap has none that is longer. And of how many
 * parts, with a `;` between: a tower for wires gets its arms by them, and those that are met have two. */
export const MOST_LETTERS = 255;
export const MOST_PARTS = 6;
/** The most bytes of what goes as JSON: 2.5 times the plots of a site of 100 ha, and as much more than
 * the most that was met; and 12 times the airport of Frankfurt. */
export const MOST_JSON = { plots: 1.8e7, airport: 2e6 };
/** The bytes that a header may have: 6.5 times those of the largest that was met. */
export const MOST_HEADER = 2 ** 20;
/** The most nodes that a grid may have: five times those of central Tokyo. */
export const MOST_NODES = 2 ** 20;
/** How small a cell of it may be, by how many go to a kilometre: they are 10 to 15 m wide, and under 5 m only
 * past 71 degrees of latitude. What lies on the ground is cut by them. */
export const MOST_CELLS_A_KM = 200;

/** By the names of the columns: a list by its own, and a line by that of its list of places. */
const columns: Limits<InColumns> = {
  nodes: pairs(2_865),
  'nodes[].outline': met(246_514, 484, 192, 110_972),
  roads: pairs(5_041),
  // Four times those of a neighbour of central Tokyo, together: 358,520 corners and 778 km, and half as much.
  'roads[].surface': most(1_440_000, 8_180, 43_450, 3_200_000),
  'roads[].lane': most(680_000, 4_090, 21_690, 1_450_000),
  'roads[].height.along': met(24_610, 387, 2_178, 86_108),
  'roads[].height.lift': most(90_000, 10_000),
  streets: pairs(5_041),
  'streets[].line': met(58_190, 1_919, 2_178, 349_455),
  'streets[].widthsM': met(5_782, 3),
  // A city that tells of each tree has some ten thousand; the app draws 60,000 at most.
  land: most(60_000),
  'land[].rings': most(100_000, 5_000),
  'land[].rings[]': most(150_000, 5_000, 76_710, 1_864_620),
  waters: most(5_000),
  'waters[].rings': most(10_000, 5_000),
  'waters[].rings[]': most(20_000, 5_000, 64_450, 500_000),
  plots: most(100),
  strips: met(1_420),
  // One of Phoenix goes on for 8.9 km.
  'strips[]': most(818_000, 20_000, 40_000, 1_602_230),
  shut: met(19_806),
  'shut[]': met(79_323, 29, 1_775, 114_726),
  entrances: met(1_029),
  paths: met(6_845),
  // Of two corners each, but nothing says so.
  'paths[].line': { ...met(13_690, 2, 454, 144_622), one: 1_000 },
  lifts: met(1_852),
  'lifts[].line': { ...met(3_707, 5, 362, 18_228), one: 1_000 },
  walkNodes: met(7_489),
  'walkNodes[].links': pairs(34_192, 166),
  walkLinks: met(17_096),
  // Four times what was met together: a path's sides are cut where they meet.
  'walkLinks[].line': most(212_632, 1_560, 4_990, 420_188),
  'walkLinks[].handrail': met(17_096, 2),
  'walkLinks[].lift': met(6_012, 438),
  'walkLinks[].spans': met(6_012, 438),
  tracks: met(549),
  'tracks[].line': met(2_888, 82, 5_167, 147_824),
  platforms: met(50),
  'platforms[].ring': met(346, 27, 835, 18_592),
  'platforms[].line': met(346, 27, 835, 18_592),
  islands: met(63),
  'islands[].ring': met(763, 48, 67, 3_683),
  cuttings: met(35),
  'cuttings[]': met(6_641, 1_435, 1_243, 5_240),
  trenches: met(52),
  // And a tunnel beside it for 6 km, with 8,383 corners.
  'trenches[]': most(79_260, 40_000, 25_000, 50_050),
  cuts: most(1_000),
  'cuts[]': most(10_000, 5_000),
  'cuts[][]': most(100_000, 5_000, 64_450, 183_660),
  lamps: met(5_350),
  signs: most(5_000),
  'signs[].rules': most(20_000, 20),
  beacons: met(378),
  supports: met(289),
  heads: met(836),
};

/** Roads with a corner in the same cell of so many metres: a tree is held against all of its place. */
export const MOST_ROADS_AT = { cellM: 50, roads: TIMES * 29 };
/** Paths with a deck, of the links above, and those with a roof or with rails that are mapped, which take ten
 * times as much: links, and metres. */
export const MOST_DECKS = { links: TIMES * 4_062, metres: TIMES * 25_581 };
export const MOST_ROOFED = { links: TIMES * 165, metres: TIMES * 6_404 };
/** And those that dip or climb, which are cut in quarters of a metre, and take thirty times as much again: seven
 * of 28 m were met. */
export const MOST_BENT = { links: 500, metres: 2_000 };
/** Paths that meet at a place: each is joined with each other one, and that of all joins. In pairs for all
 * places together. */
export const MOST_MET = { one: 4 * 11, pairs: TIMES * 37_584 };

/** Of a class or a kind of the land. */
export interface OfPoints {
  count: number;
}
export interface OfLines extends OfPoints {
  corners: number;
  /** Of an area all round. */
  metres: number;
}
export interface OfAreas extends OfLines {
  /** Of the boxes round them. */
  m2: number;
}
const points = (count: number): OfPoints => ({ count });
const lines = (count: number, corners: number, metres: number): OfLines => ({
  ...{ count, corners, metres },
});
const areas = (count: number, corners: number, metres: number, m2: number): OfAreas => ({
  ...{ count, corners, metres, m2 },
});
/** THE KINDS AND CLASSES OF THE LAND THAT A SUMMARY MAY HAVE, and how much of each. There is no building among
 * them: those are the page's own (near-local.ts), and a maker goes up the wall of one by its height. The most
 * that any of the 108 tiles has is beside it: count, corners, metres, square metres. */
export const landLimits: {
  area: Record<Exclude<ContextArea, 'building'>, OfAreas>;
  line: Record<ContextLine, OfLines>;
  point: Record<ContextPoint, OfPoints>;
} = {
  area: {
    water: areas(1_000, 20_000, 500_000, 8.9e7), // 36, 1,245, 54,558, 1.2e7
    green: areas(10_000, 75_000, 1_860_000, 8.9e7), // 485, 7,278, 255,567, 1.8e7
    landuse: areas(5_000, 66_000, 1_060_000, 8.9e7), // 425, 6,628, 106,582, 9.9e6
    parking: areas(1_000, 5_000, 100_000, 5e6), // 38, 230, 6,722, 1.3e5
  },
  line: {
    // Rails go as tracks: these are none of a summary's own, nor is anything made of them.
    ...{ rail: lines(1_000, 5_000, 100_000), tram: lines(1_000, 5_000, 100_000) },
    // The banks of each are held against those of each other one, and plants are set along them.
    waterway: lines(750, 1_500, 40_000), // 83, 417, 26,567
    tree_row: lines(2_000, 10_000, 100_000), // 200, 571, 9,055
    // Each is a block of its own, however short.
    ...{ city_wall: lines(5_000, 10_000, 300_000), city_gate: lines(100, 1_000, 5_000) }, // 2, 6, 32; none
    // Up to a hundred wires hang between two corners.
    power_line: lines(500, 5_000, 400_000), // 9, 46, 7,025
    monorail: lines(700, 4_300, 170_000), // 69, 429, 16,851
    // See `landKinds` for the three together.
    ...{ weir: lines(100, 1_000, 5_000), dam: lines(100, 1_000, 5_000) }, // 4, 8, 176; none
    lock_gate: lines(100, 1_000, 5_000), // none
    landform: lines(1_000, 10_000, 400_000), // 6, 25, 1,679
  },
  point: {
    // A city that tells of each has some ten thousand; the app draws 60,000 at most.
    tree: points(60_000), // 4,515
    street_lamp: points(10_000), // 762
    elevator: points(500), // none
    wind_turbine: points(500), // 1
    // Braces go up a mast or a tower on each of its sides.
    structure: points(1_000), // 36
    // Each may be of a design and a height of its own, and is then made on its own.
    ...{ power_tower: points(1_000), power_portal: points(1_000), power_pole: points(5_000) }, // none
    ...{ power_substation: points(100), power_transformer: points(500) }, // 8, 5
    landform: points(2_000), // 9
  },
};
/** And of what a maker holds against each other, or makes much of, whatever its class is: by the class or the kind
 * (`sub`) of a feature. */
export const landKinds: { name: string; of: ReadonlySet<string>; most: OfAreas }[] = [
  // What stands under water is cut by each piece of them.
  {
    ...{ name: 'barriers', of: new Set(['weir', 'dam', 'lock_gate']) },
    most: areas(150, 1_500, 8_000, 1e6),
  },
  // A face of rock, made metre by metre from its foot to its top.
  {
    ...{ name: 'cliffs', of: new Set(['cliff']) },
    most: areas(1_000, 10_000, 400_000, 8.9e7),
  },
  // What grows in the water keeps off each. 21, 255, 4,331, 6.5e4 were met.
  { name: 'piers', of: new Set(['pier']), most: areas(500, 3_000, 45_000, 1e6) },
  // A yard with all that stands in it. 3, 35, 959, 5.1e4 were met.
  {
    ...{ name: 'substations', of: new Set(['substation']) },
    most: areas(100, 2_000, 20_000, 2e6),
  },
];
/** Corners of all that is no point: each tree that is tried in a wood is held against all of its. */
export const MOST_LAND_CORNERS = TIMES * 9_621;
/** The boxes round the areas of the land, square metres: woods and fields are planted by their size. */
export const MOST_LAND_M2 = TIMES * 8.9e6;
/** The corners that all trees which may be tried are held against (near-work.ts), some 45 of them in a
 * microsecond. It is not twice what was met, 2.2e9 in wooded hills by Tokyo, so there is little to take away: those
 * have their trees after a quarter of the tries at the most, but woods that lie over one another need them all, and
 * take one and a half minutes, with a pause after every 500. */
export const MOST_TRIED = 4e9;
/** The corners of the roads and junctions that are cut out of all paths (near-work.ts): four times those of
 * central Tokyo. They are cut in one stage, some ten in a microsecond. */
export const MOST_CLIPPED = 1.2e8;
/** Allotments of 100 ha on one site are to be read: others have some 30, and those of one tile of Stuttgart 2,429
 * plots together. These are the most that the app lays out on so much ground, whether that is a square, a strip, a
 * triangle or a star, and so many times that is allowed. */
const SITES = 2.5;
function hectares(all: number, one: number): Most;
function hectares(all: number, one: number, longM: number, allM: number): MostLong;
function hectares(all: number, one: number, longM?: number, allM?: number): Most {
  if (longM === undefined) return most(SITES * all, SITES * one);
  return most(SITES * all, SITES * one, SITES * longM, SITES * allM!);
}
/** What is in JSON goes by the schema of an airport (src/schema/airport.ts) and by the plots of a site. Things
 * under names of their own have a `{}`. */
const plots: Limits<InJson<AllotmentLayout>> = {
  plots: hectares(3_444, 3_444),
  fences: hectares(2_188, 2_188, 2_450, 38_892),
  hedges: most(20_000, 8_000, 50, 70_000),
  ...{ shrubs: places(10_000), trees: places(10_000) },
  'plots[].ring': hectares(17_216, 200, 500, 238_665),
  'plots[].fences': hectares(1_540, 12, 70, 7_610),
  'plots[].hedges': hectares(4_014, 12, 80, 18_528),
  'plots[].raised': hectares(12_032, 140),
  'plots[].raised[]': hectares(60_160, 40, 100, 124_198),
  'plots[].props': hectares(8_646, 40),
  'plots[].sheds': hectares(3_646, 12),
  'plots[].sheds[].openings': hectares(8_238, 40),
  'plots[].bushes': places(40_000, 20_000),
  'plots[].shrubs': places(20_000, 10_000),
  'plots[].trees': places(20_000, 9_000),
};
/** No maker here asks how an airport is run. */
const operations = {
  'runwayOperations.configurations': most(500),
  'runwayOperations.configurations[].arrivalEnds': most(5_000, 50),
  'runwayOperations.configurations[].departureEnds': most(5_000, 50),
  'runwayOperations.concepts': most(5_000),
};
const airport: Limits<InJson<Airport>> = {
  boundary: most(100),
  'boundary[]': met(345, 345, 26_809, 26_809),
  'nodes{}': met(341),
  'edges{}': met(172),
  'edges{}.line': met(896, 22, 5_186, 48_231),
  'runways{}': most(40),
  'runways{}.ends': most(80, 2),
  // The same edge may be there twice, and its line is gone along each time.
  'runways{}.edges': most(400, 100),
  'runways{}.stopways': most(100),
  'runways{}.stopways[]': most(1_000, 100, 5_000, 50_000),
  'holdingPositions{}': most(1_000),
  'stands{}': most(1_000),
  'stands{}.leadIn': most(5_000, 100),
  'gates{}': most(1_000),
  'terminals{}': most(200),
  'terminals{}.rings': most(1_000),
  'terminals{}.rings[]': most(20_000, 5_000, 20_000, 100_000),
  jetBridges: most(1_000),
  'jetBridges[].line': most(5_000, 100, 500, 50_000),
  'helipads{}': most(200),
  'helipads{}.ring': most(5_000, 500, 1_000, 20_000),
  surfaces: most(400),
  'surfaces[].rings': most(2_000),
  'surfaces[].rings[]': { ...met(756, 439, 9_462, 20_823), all: 20_000 },
  hangars: most(500),
  'hangars[].rings': most(1_000),
  'hangars[].rings[]': most(10_000, 1_000, 5_000, 100_000),
  ...{ windsocks: most(100), approachAids: most(500), turnPads: most(200) },
  roadCrossings: most(1_000),
  'roadCrossings[].roads': most(5_000, 100),
  'roadCrossings[].roadOsmIds': most(5_000, 100),
  ...operations,
};
const airside: Limits<InJson<AirsideGraph>> = {
  nodes: met(341),
  'nodes[].edges': most(7_000, 100),
  'nodes[].runways': most(1_000, 40),
  edges: met(172),
  'edges[].line': met(896, 22, 5_186, 48_231),
  'edges[].cumulative': met(896, 22),
  runways: most(40),
  'runways[].line': most(1_000, 200, 39_930, 79_860),
  'runways[].ends': most(80, 2),
  'runways[].edges': most(400, 100),
  'runways[].nodes': most(1_000, 200),
  'runways[].stationsM': most(1_000, 200),
  holds: most(1_000),
  stands: most(1_000),
  'stands[].leadIn': most(5_000, 100),
  'stands[].roadBandsM': most(5_000, 100),
  'stands[].roadBandsM[]': most(10_000, 2),
  ...{ helipads: most(200), hangars: most(500) },
  crossings: met(45),
  'crossings[].stops': most(5_000, 100),
  ...operations,
};
const under = (name: string, some: Record<string, Most>) =>
  Object.fromEntries(Object.entries(some).map(([key, value]) => [`${name}.${key}`, value]));
export const limits: Record<string, Most> = {
  ...columns,
  ...under('plots[].layout', plots),
  ...under('airport', airport),
  ...under('airside', airside),
};
/** Of a list in JSON that the app's types do not know: no maker here goes through one. */
export const ANY_OTHER = most(5_000, 5_000, 10_000, 100_000);
/** The boxes round the pieces of the taxiways and runways, square metres. */
export const MOST_AIRSIDE_M2 = TIMES * 22.3e6;
