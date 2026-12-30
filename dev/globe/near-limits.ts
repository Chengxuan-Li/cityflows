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
// `met` has the most of the nine tiles that were measured (Freiburg, Tokyo twice, Zurich, Stuttgart, Phoenix,
// Frankfurt's airport, a wood, open land), and ten times that is allowed. What those have none or few of has
// what is allowed itself, by `most`.

/** Holds a number against the most that it may be, and says what it is of. */
export type Within = (what: string, n: number, most: number, unit?: string) => void;

export interface Most {
  /** Entries of all lists of the name together, and of one. A line's are its corners. */
  all: number;
  one: number;
  /** Metres of the longest, and of all together. */
  longM: number;
  allM: number;
}
const TIMES = 10;
const most = (all: number, one = all, longM = Infinity, allM = Infinity): Most => ({
  ...{ all, one, longM, allM },
});
const met = (all: number, one = all, longM = Infinity, allM = Infinity) =>
  most(TIMES * all, TIMES * one, TIMES * longM, TIMES * allM);
/** What a maker holds against all others of its kind, or of its place: four times the most that was met. */
const pairs = (all: number, one = all) => most(4 * all, 4 * one);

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
/** The most bytes of what goes as JSON: 1.5 times the plots of a site of 100 ha, or some 20 times those of
 * Stuttgart's 7 sites; and 12 times the airport of Frankfurt. */
export const MOST_JSON = { plots: 1.1e7, airport: 2e6 };
/** The bytes that a header may have: 6.5 times those of the largest that was met. */
export const MOST_HEADER = 2 ** 20;
/** The most nodes that a grid may have: five times those of central Tokyo. */
export const MOST_NODES = 2 ** 20;
/** How small a cell of it may be, by how many go to a kilometre: they are 10 to 15 m wide, and under 5 m only
 * past 71 degrees of latitude. What lies on the ground is cut by them. */
export const MOST_CELLS_A_KM = 200;

/** By the names of the columns: a list by its own, and a line by that of its list of places. */
export const limits: Record<string, Most> = {
  nodes: pairs(2_865),
  'nodes[].outline': met(246_514, 484, 192, 110_972),
  roads: pairs(5_041),
  'roads[].surface': met(279_956, 818, 4_345, 646_960),
  'roads[].lane': met(123_715, 409, 2_169, 284_447),
  'roads[].height.along': met(24_610, 387, 2_178, 86_108),
  'roads[].height.lift': most(60_000, 1_230),
  streets: pairs(5_041),
  'streets[].line': met(58_190, 1_919, 2_178, 349_455),
  'streets[].widthsM': met(5_782, 3),
  // A city that tells of each tree has some ten thousand; the app draws 60,000 at most.
  land: most(60_000),
  'land[].rings': most(100_000, 5_000),
  'land[].rings[]': most(150_000, 5_000, 76_710, 1_864_620),
  waters: most(5_000),
  'waters[].rings': most(10_000, 5_000),
  'waters[].rings[]': most(20_000, 5_000, 64_450, 183_660),
  plots: met(7),
  strips: met(1_420),
  'strips[]': met(81_798, 766, 1_529, 160_223),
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
  'walkLinks[].line': met(53_158, 156, 499, 105_047),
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
  'trenches[]': met(7_926, 1_451, 969, 5_005),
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
/** Features of the land by their class, or by what they are of it, that a maker holds against each other or
 * against all buildings and paths. */
export const MOST_OF_CLASS: Record<string, number> = {
  ...{ weir: 100, dam: 100, lock_gate: 100 },
  ...{ elevator: 500, substation: 100 },
  // Each may be of a design and a height of its own, and is then made on its own.
  power_tower: 1_000,
  // Each is a block of its own, however short.
  ...{ city_wall: 5_000, city_gate: 100 },
};
/** Corners of all that is no point: each tree that is tried in a wood is held against all of its. */
export const MOST_LAND_CORNERS = TIMES * 9_621;
/** And of those of a class: up to a hundred wires hang between two of a power line, and what grows by the water
 * is held against all of its. The banks of a stream or a river are held against those of each other one: 256
 * corners were met. */
export const MOST_CORNERS_OF_CLASS: Record<string, number> = {
  ...{ power_line: 5_000, water: 20_000, waterway: 1_500 },
};
/** Metres of all lines of a class, or of a kind of one: a cliff is a face of rock, made metre by metre from its
 * foot to its top, and plants are set along the banks of a stream, of which 7.9 km were met. */
export const MOST_METRES_OF: Record<string, number> = { cliff: 400_000, waterway: 40_000 };
/** The boxes round the areas of the land, square metres: woods and fields are planted by their size. */
export const MOST_LAND_M2 = TIMES * 8.9e6;
/** Allotments of 100 ha on one site are to be read: the largest that was met has 3.5 ha, and others some 30. These
 * are the most that the app lays out on so much ground, whether that is a square, a strip, a triangle or a star,
 * and 1.5 times that is allowed. */
const hectares = (all: number, one: number, longM = Infinity, allM = Infinity) =>
  most(1.5 * all, 1.5 * one, 1.5 * longM, 1.5 * allM);
/** What is in JSON goes by the schema of an airport (src/schema/airport.ts) and by the plots of a site. Things
 * under names of their own have a `{}`. */
const plots: Record<string, Most> = {
  plots: hectares(3_444, 3_444),
  fences: hectares(2_188, 2_188, 2_450, 38_892),
  hedges: met(689, 252, 5, 2_525),
  shrubs: most(10_000),
  trees: most(10_000),
  'plots[].ring': hectares(17_216, 200, 500, 238_665),
  'plots[].fences': hectares(1_540, 12, 70, 7_610),
  'plots[].hedges': hectares(4_014, 12, 80, 18_528),
  'plots[].raised': hectares(12_032, 140),
  'plots[].raised[]': hectares(60_160, 40, 100, 124_198),
  'plots[].props': hectares(8_646, 40),
  'plots[].sheds': hectares(3_646, 12),
  'plots[].sheds[].openings': hectares(8_238, 40),
  'plots[].bushes': most(20_000),
  'plots[].shrubs': most(10_000),
  'plots[].trees': hectares(8_186, 6_000),
};
const airport: Record<string, Most> = {
  boundary: most(100),
  'boundary[]': met(345, 345, 26_809, 26_809),
  'nodes{}': met(341),
  'edges{}': met(172),
  'edges{}.line': met(896, 22, 5_186, 48_231),
  'runways{}': most(40),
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
};
const airside: Record<string, Most> = {
  nodes: met(341),
  'nodes[].edges': most(7_000, 100),
  edges: met(172),
  'edges[].line': met(896, 22, 5_186, 48_231),
  'edges[].cumulative': met(896, 22),
  runways: most(40),
  'runways[].line': most(1_000, 200, 39_930, 79_860),
  holds: most(1_000),
  stands: most(1_000),
  'stands[].leadIn': most(5_000, 100),
  crossings: met(45),
};
const under = (name: string, some: Record<string, Most>) =>
  Object.fromEntries(Object.entries(some).map(([key, value]) => [`${name}.${key}`, value]));
Object.assign(
  limits,
  under('plots[].layout', plots),
  under('airport', airport),
  under('airside', airside),
);
/** Of any other list in JSON: no maker here goes through one. */
export const ANY_OTHER = most(5_000, 5_000, 10_000, 100_000);
/** The boxes round the pieces of the taxiways and runways, square metres. */
export const MOST_AIRSIDE_M2 = TIMES * 22.3e6;
