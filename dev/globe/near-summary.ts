// Prototype (not for main): what the page's half of a near detail (near-local.ts) needs of the other, which
// is hosted: as an object, and as bytes. near-live.ts makes it of an imported city. NOTHING IN IT GOES BY A
// BUILDING: it is hosted with the other half, and buildings are of mixed licences. The bytes are plain:
// whoever stores or sends them packs them, and can say of which release and which code they are.
import type { AirsideGraph } from '../../src/network/airside';
import type { AllotmentLayout } from '../../src/render/allotments';
import type { StreetLamp, AccessSign } from '../../src/render/street';
import { createTerrain, type Terrain } from '../../src/render3d/terrain';
import { cumulativeLengths, polylineLength } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import type { Airport } from '../../src/schema/airport';
import type {
  City,
  ContextFeature,
  HandrailSide,
  MarkingThemeId,
  RoadClass,
} from '../../src/schema/city';
import {
  ColumnReader,
  ColumnWriter,
  flag,
  hold,
  json,
  line,
  list,
  mapId,
  maybe,
  MOST_PLACE,
  must,
  noted,
  num,
  numbers,
  outline,
  parsed,
  place,
  record,
  refused,
  text,
  valuesIn,
  whole,
  wide,
  type Field,
  type Column,
  type ValueOf,
} from './near-columns';
import { FORM } from './near-form';
import {
  landKinds,
  landLimits,
  limits,
  MOST_AIRSIDE_M2,
  MOST_BENT,
  MOST_CLIPPED,
  MOST_CELLS_A_KM,
  MOST_DECKS,
  MOST_HEADER,
  MOST_JSON,
  MOST_LAND_CORNERS,
  MOST_LAND_M2,
  MOST_LETTERS,
  MOST_MET,
  MOST_NODES,
  MOST_PARTS,
  MOST_ROADS_AT,
  MOST_ROOFED,
  MOST_TRIED,
  type OfAreas,
  type Within,
} from './near-limits';
import { isAbout, isAirport, isAirside, isLayout, type InJson, type Is } from './near-shapes';
import { clippedOf, triedOf } from './near-work';
import { boxOf, type Box, type Region } from './units';

// --- What it says ---------------------------------------------------------------------------------
//
// All of it lies in the block's own frame but for the region, and in the order of the city it was made of:
// many a maker goes by that. Numbers that name a road, a node or a link are places in the lists here.
//
// What is an `outline` is given to the centimetre where no building goes by it (near-live.ts `stepped`): it
// says where trees may stand, and that is most of the summary. All else is as the city has it.

const named = <T extends string>() => text as unknown as Field<T>;

/** How a road's surface lies (src/render3d/heights.ts `RoadHeight`), of one that lies by a footbridge. */
const profile = record({
  /** Its reference line, and where on it the road starts, metres. */
  along: line,
  startM: num,
  ...{ lengthM: num, fromM: num, toM: num, deckM: num },
  ...{ fromSlope: maybe(num), toSlope: maybe(num), lift: maybe(numbers) },
  /** The heights at the ends of a bridge that goes straight from one to the other. */
  spans: maybe(record({ from: num, to: num })),
});

const node = record({
  ...{ pos: place, grade: num, outline },
  /** Of its surface. */
  heightM: num,
});
const road = record({
  ...{ id: text, class: named<RoadClass>(), corridor: maybe(text) },
  ...{ from: whole, to: whole, grade: num, surface: outline },
  /** All its lanes together. */
  widthM: wide,
  /** The middle of its first lane, where a street's trees go by it. */
  lane: maybe(outline),
  height: maybe(profile),
});
/** A road as it is mapped. */
const street = record({
  ...{ id: text, line, offsetM: wide, widthsM: list(wide) },
  /** The ids in OpenStreetMap of its way and of the node that it starts at, where they are known: its trees
   * are drawn by them. */
  ...{ way: maybe(mapId), node: maybe(mapId) },
});

/** The paths round the footbridges, and what else is made of a path by the same maker (near-live.ts
 * `pathsRound`). */
const walkNode = record({
  ...{ pos: place, layer: num, links: list(whole) },
  /** Where it is on a bridge: the height of what it stands on, and its own above that. */
  ...{ groundM: maybe(num), liftM: maybe(num) },
});
const walkLink = record({
  ...{ line, lengthM: num, kind: text, layer: num, widthM: wide, generated: flag },
  ...{ from: whole, to: whole },
  /** The road or the junction that it is a pavement of. */
  ...{ road: maybe(whole), node: maybe(whole) },
  ...{ handrail: maybe(list(named<HandrailSide>())), covered: flag },
  /** It dips under a deck, or is carried up to one. */
  ...{ dips: flag, climbs: flag },
  /** Its height along it, and that of what it spans, at even steps. */
  ...{ lift: maybe(numbers), spans: maybe(numbers) },
});

const track = record({
  ...{ line, layer: num, kind: text, service: maybe(text), form: maybe(text) },
  ...{ tunnel: flag, bridge: flag, covered: flag },
});
const platform = record({
  layer: num,
  /** Its outline, or the line it is mapped as. */
  ...{ ring: maybe(line), line: maybe(line) },
});

/** Things by the road, each with the height of the ground at its foot. */
const lamp = record({
  ...{ pos: place, baseM: num, heightM: num, heading: num },
  source: named<StreetLamp['source']>(),
});
const sign = record({
  ...{ pos: place, baseM: num, heading: num },
  rules: list(named<AccessSign['rules'][number]>()),
});
const beacon = record({ pos: place, baseM: num });
const support = record({
  ...{ x: num, y: num, height: num, clearanceM: num },
  end: record({ x: num, y: num, height: num }),
});
/** The box of a head: its middle, and how it is turned round the upright axis. */
const head = record({ pos: place, middleM: num, turn: num });

/** The most that may be said of a kind of land, in fields: 16 times what was met, and more than
 * schema/city.ts has for a feature. Each feature of the kind has a copy, which counts as so many things. */
const MOST_SAID = 64;
/** The least that things in a row may stand apart, metres: they are set one after the other. The map says it
 * of none, and the trees of a generated town stand 4 m apart at least. */
const LEAST_APART_M = 1;
const measures = {
  count: '',
  corners: 'corners of ',
  metres: 'metres of ',
  m2: 'square metres of ',
};
/** Holds features, one after the other, against how much of its class there may be, and of the kinds that a maker
 * makes much of; and all of them against how many corners they may have and how much ground they may cover. */
function counting(name: string, within: Within) {
  const had: Record<string, number> = {};
  const add = (what: string, n: number, most: number) =>
    within(`its ${name}, ${what}:`, (had[what] = (had[what] ?? 0) + n), most);
  return ({ kind, class: of, sub }: Partial<ContextFeature>, rings: readonly Vec2[][]) => {
    const { minX, minY, maxX, maxY } = boxOf(rings[0]!);
    const isPoint = kind === 'point';
    const has: OfAreas = {
      count: 1,
      corners: isPoint ? 0 : rings.reduce((sum, { length }) => sum + length, 0),
      metres: rings.reduce((sum, ring) => sum + polylineLength(ring), 0),
      m2: kind === 'area' ? (maxX - minX) * (maxY - minY) : 0,
    };
    const hold = (what: string, most: Partial<OfAreas>) => {
      for (const key of Object.keys(most) as (keyof OfAreas)[])
        if (has[key]) add(`${measures[key]}${what}`, has[key], most[key]!);
    };
    const classes: Partial<Record<string, Partial<OfAreas>>> = landLimits[kind!];
    // A point is told apart from a line of the same class.
    hold(isPoint ? `${of} (points)` : of!, classes[of!]!);
    for (const { name, of: some, most } of landKinds)
      if (some.has(of!) || some.has(sub!)) hold(name, most);
    if (isPoint) return;
    add('corners', has.corners, MOST_LAND_CORNERS);
    add('square metres', has.m2, MOST_LAND_M2);
  };
}
/** A feature of the land: what is said of it, and its place. */
function apart(value: ContextFeature): { about: object; ref?: string; rings: Vec2[][] } {
  const { ref, ...rest } = value;
  if (rest.kind === 'area') {
    const { rings, ...about } = rest;
    return { ref, rings, about };
  }
  if (rest.kind === 'line') {
    const { line, ...about } = rest;
    return { ref, rings: [line], about };
  }
  const { pos, ...about } = rest;
  return { ref, rings: [[pos]], about };
}
/** Where a feature of the land is none that a summary has, by what is said of it, as it comes out of JSON:
 * for whoever writes one, and for both that read one. */
function wrongOf(about: unknown) {
  const wrong = isAbout(about);
  if (wrong !== undefined) return wrong;
  const { spacingM = Infinity } = about as { spacingM?: number };
  if (spacingM < LEAST_APART_M) return '.spacingM';
  return Object.keys(about!).length <= MOST_SAID && valuesIn(about) < Infinity ? undefined : '';
}
/** And whether its place is one of its kind. */
const isPlaced = ({ kind }: Partial<ContextFeature>, rings: readonly Vec2[][]) =>
  !!rings[0]?.length &&
  (kind === 'area' || rings.length === 1) &&
  (kind !== 'point' || rings[0].length === 1);
/** Whether a feature of a city is one that a summary may have. The importer gives others: a covered reservoir
 * is a building to it. Nothing is made of those in the page's half, which has its own buildings. */
export function isLand(value: ContextFeature) {
  const { about, rings } = apart(value);
  const told = parsed(JSON.stringify(about));
  return wrongOf(told) === undefined && isPlaced(told!, rings) && rings.flat().every(isNear);
}
const isNear = (p: Vec2) =>
  isPlace(p) && Math.abs(p.x) <= MOST_PLACE && Math.abs(p.y) <= MOST_PLACE;

/** All but its place and its ref many have alike: that is said once, as JSON. */
const plain = record({ about: text, ref: maybe(text), rings: list(line) });
const feature: Field<ContextFeature> = {
  write(values, to, name) {
    plain.write(
      values.map((value) => {
        const { about, ...rest } = apart(value);
        return { ...rest, about: JSON.stringify(about) };
      }),
      to,
      name,
    );
  },
  read(count, from, name) {
    const known = new Map<string, Partial<ContextFeature>>();
    const aboutOf = (text: string) => {
      const last = known.get(text);
      if (last) return last;
      const about = parsed(text) as Partial<ContextFeature>;
      const wrong = wrongOf(about);
      must(wrong === undefined, `its ${name}${wrong}`);
      for (const [key, value] of Object.entries(about))
        if (typeof value === 'string') {
          from.within(`its ${name}.${key} of`, value.length, MOST_LETTERS, ' letters');
          from.within(`its ${name}.${key} of`, value.split(';').length, MOST_PARTS, ' parts');
        }
      known.set(text, about);
      return about;
    };
    const counted = counting(name, from.within);
    return plain.read(count, from, name).map(({ about: text, ref, rings }) => {
      const about = aboutOf(text);
      from.make(Object.keys(about).length);
      must(isPlaced(about, rings), `its ${name}`);
      counted(about, rings);
      hold(about, name, from);
      const [first] = rings as [Vec2[]];
      const where =
        about.kind === 'area'
          ? { rings }
          : about.kind === 'line'
            ? { line: first }
            : { pos: first[0]! };
      return { ...about, ...where, ...(ref !== undefined && { ref }) } as ContextFeature;
    });
  },
};

/** The same of what goes as JSON: why a summary may not have it. */
const wrongIn = <T>(value: T | undefined, is: Is<InJson<T>>) =>
  value === undefined ? undefined : (is(value) ?? (valuesIn(value) < Infinity ? undefined : ''));
/** Leaves out of what an importer made what no summary may have, and says what that is: it is to cost a tile no
 * more than what hangs on it. */
export function sound(
  { plots, airport, airside, ...told }: Told,
  leftOut: (what: string) => void,
): Told {
  const isSound = (what: string, wrong: string | undefined) => {
    if (wrong !== undefined) leftOut(`its ${what}${wrong} is wrong: left out`);
    return wrong === undefined;
  };
  return {
    ...told,
    plots: plots.filter(({ layout }) => isSound('plots[].layout', wrongIn(layout, isLayout))),
    ...(airport && isSound('airport', wrongIn(airport, isAirport)) && { airport }),
    ...(airside &&
      isSound('airside', wrongIn(airside, isAirside) ?? wrongLine(airside)) && { airside }),
  };
}

const said = record({
  nodes: list(node),
  roads: list(road),
  streets: list(street),
  /** The mapped land, without the buildings; and the water beside the block too, by which the heights of its
   * bridges go: whole where the land has only a piece. */
  ...{ land: list(feature), waters: list(feature) },
  /** How the ground has laid out each site of allotments, which is a feature of the land: the sheds, fences
   * and plants of the plots stand by the beds that are drawn there. */
  plots: list(record({ site: whole, layout: json<AllotmentLayout>(MOST_JSON.plots, isLayout) })),
  /** Parking along a kerb: a tree may hang over it. */
  strips: list(outline),
  /** Car parks, and the stripes of the crossings: nothing grows there. */
  shut: list(outline),
  /** Where a drive leaves a road. */
  entrances: list(record({ pos: place, road: whole })),
  /** The mapped paths, all of them. */
  paths: list(record({ line, kind: text })),
  /** Those that end where paths of another level do: an elevator may stand there. */
  lifts: list(record({ line, layer: num })),
  walkNodes: list(walkNode),
  walkLinks: list(walkLink),
  tracks: list(track),
  platforms: list(platform),
  /** The outlines of the islands that were made for stops of a tram. */
  islands: list(record({ ring: line, layer: num })),
  /** What is opened in the ground: for a railway's cutting, and for the ramp of a tunnel. */
  cuttings: list(line),
  trenches: list(line),
  /** What is cut from the ground near a cliff: water, and what is opened. */
  cuts: list(list(line)),
  lamps: list(lamp),
  signs: list(sign),
  beacons: list(beacon),
  /** Whose signs they are. */
  theme: maybe(named<MarkingThemeId>()),
  supports: list(support),
  heads: list(head),
  airport: maybe(json<Airport>(MOST_JSON.airport, isAirport)),
  airside: maybe(json<AirsideGraph>(MOST_JSON.airport, isAirside)),
});
export type Said = ValueOf<typeof said>;
export type SummaryRoad = ValueOf<typeof road>;
export type RoadProfile = ValueOf<typeof profile>;
export type WalkNode = ValueOf<typeof walkNode>;
export type WalkLink = ValueOf<typeof walkLink>;

/** The ground as the streets graded it, by the grid of all that the block reads: its margin round the block
 * (seams.ts), and further along the streets that are followed past that. */
export interface Ground extends Pick<
  NonNullable<City['terrain']>,
  'cols' | 'rows' | 'cellM' | 'baseM' | 'originM'
> {
  /** Tenths of a metre above `baseM` as the heights came, a row after the other. */
  raw: Int16Array;
  /** The nodes that were graded, by their places in the grid from the first on, and their heights above
   * `baseM`, metres. */
  graded: { at: Uint32Array; heights: Float64Array };
}

/** Of a block. */
export interface Told extends ValueOf<typeof said> {
  /** Where its own frame lies (near-part.ts `placeOf`): the import laid it out. */
  geo: Pick<NonNullable<City['geo']>, 'origin' | 'scale'>;
  country?: City['country'];
  /** The ground that was read, in units: which buildings beside the tile count hangs on it. */
  region: Region;
  /** Whether it has rails, and how many tracks are mapped. */
  rail: boolean;
  mappedTracks: number;
  ground: Ground;
}
/** It as whoever builds by it has it: read from its bytes, also where they were never sent. */
export interface Summary extends Told {
  terrain: Terrain;
}

const isWhole = (n: unknown, from: number, to: number): n is number =>
  Number.isInteger(n) && (n as number) >= from && (n as number) <= to;
const isPlace = (p: unknown) => {
  const { x, y } = (p ?? {}) as Partial<Vec2>;
  return Number.isFinite(x) && Number.isFinite(y);
};
const isBox = (box: unknown): box is Box =>
  Array.isArray(box) && box.length === 4 && box.every(Number.isFinite);

/** What a metre of the import's projection may come to: at 85 degrees of latitude that is 0.09. */
const isScale = (n: unknown) => Number.isFinite(n) && (n as number) > 0.05 && (n as number) < 2;

/** Heights as a terrain has them, metres above its base. */
export const metresOf = ({ raw, graded }: Pick<Ground, 'raw' | 'graded'>) => {
  const all = Float64Array.from(raw, (n) => n / 10);
  graded.at.forEach((at, i) => (all[at] = graded.heights[i]!));
  return all;
};
/** The grid without its heights, as the app has one. */
export const gridOf = ({ cols, rows, cellM, baseM, originM }: Ground) => ({
  ...{ cols, rows, cellM, baseM, originM },
  ...{ source: 'Mapterhorn (prototype)', heights: '' },
});

/** How large a cell of it can be at all, metres: at 85 degrees of latitude they have 1.3. */
const CELL_M = [1, 100] as const;
function terrainOf(ground: Ground, within: Within): Terrain {
  const { cols, rows, cellM, baseM, originM, raw } = ground;
  within('its ground, nodes:', raw.length, MOST_NODES);
  must(isWhole(cols, 2, raw.length) && isWhole(rows, 2, raw.length), 'its grid');
  must(cols * rows === raw.length, 'its ground');
  must([cellM, baseM].every(Number.isFinite), 'its grid');
  must(cellM >= CELL_M[0] && cellM <= CELL_M[1] && Math.abs(baseM) <= MOST_PLACE, 'its grid');
  within('its ground, cells to a kilometre:', 1000 / cellM, MOST_CELLS_A_KM);
  must(isPlace(originM) && Math.hypot(originM.x, originM.y) <= MOST_PLACE, 'its grid');
  return createTerrain(gridOf(ground), [], metresOf(ground));
}

// --- As bytes -------------------------------------------------------------------------------------
//
// A header in JSON, and then the numbers in columns (near-columns.ts), each from a multiple of eight bytes on:
//   'NEAR' (4 bytes), FORM (4), the bytes of the header (4), 0 (4), the header, the columns.
// The places of the graded nodes are steps from one to the next.
// All in the order of bytes that every browser's machine has (little-endian). A double is written as it is:
// what is built by it comes out the same to the byte. Doubles in the header go through JSON, which gives
// back the same number.

// FORM (near-form.ts) is raised by hand with any change of what follows, or of `said`.
const MAGIC = 0x5241454e;

interface Header extends Pick<Told, 'geo' | 'country' | 'region' | 'rail' | 'mappedTracks'> {
  grid: Omit<Ground, 'raw' | 'graded'>;
  /** Every text that is said, once. */
  texts: string[];
  columns: Column[];
}

const padded = (n: number) => Math.ceil(n / 8) * 8;

export function summaryBytes(summary: Told): Uint8Array {
  const { geo, country, region, rail, mappedTracks, ground } = summary;
  const { raw, graded, ...grid } = ground;
  const to = new ColumnWriter();
  to.add('raw', raw);
  to.add('graded', graded.heights);
  // As steps, most of which are 1: that is a twentieth of the bytes.
  to.add(
    'gradedAt',
    graded.at.map((at, i, all) => at - (i ? all[i - 1]! : 0)),
  );
  said.write([summary], to, '');
  const header: Header = {
    geo: { origin: geo.origin, scale: geo.scale },
    ...(country && { country }),
    ...{ region, rail, mappedTracks, grid },
    ...{ texts: to.texts, columns: to.told },
  };
  const text = new TextEncoder().encode(JSON.stringify(header));
  const columns = to.bytes();
  const start = 16 + padded(text.length);
  const bytes = new Uint8Array(start + columns.length);
  bytes.set(new Uint8Array(Uint32Array.of(MAGIC, FORM, text.length, 0).buffer));
  bytes.set(text, 16);
  bytes.set(columns, start);
  return bytes;
}

/** The header, as far as what follows builds on it. */
function headerOf(bytes: Uint8Array): Header {
  const header = parsed(bytes) as Partial<Header> | null | undefined;
  must(typeof header === 'object' && header !== null, 'its header');
  const { geo, country, region, grid, texts, columns, mappedTracks } = header;
  must([texts, columns].every(Array.isArray), 'its header');
  must(
    columns!.every((column) => Array.isArray(column) && typeof column[0] === 'string'),
    'its columns',
  );
  must(
    texts!.every((text) => typeof text === 'string'),
    'its texts',
  );
  must(!!geo && isScale(geo.scale), 'its frame');
  must(country === undefined || typeof country === 'string', 'its country');
  must(isPlace({ x: geo.origin?.lon, y: geo.origin?.lat }), 'its frame');
  must(!!region && [region.own, region.near, region.read].every(isBox), 'its region');
  must(Array.isArray(region.along) && region.along.every(isBox), 'its region');
  must(!!grid && isWhole(mappedTracks, 0, Number.MAX_SAFE_INTEGER), 'its header');
  return header as Header;
}

/** The plots of a site lie in one. */
function laidOut({ plots, land }: Told) {
  for (const { site } of plots) {
    const feature = land[site];
    must(feature?.kind === 'area' && feature.sub === 'allotments', 'its plots');
  }
}

/** Whether what is said of the length of a line, and of how far along it each corner is, goes by it: the
 * lights stand by what is said. */
const isMeasured = (
  { line, cumulative, lengthM }: AirsideGraph['edges'][number],
  isNear = (a: number, b: number) => Math.abs(a - b) <= 0.01,
) => {
  if (line.length < 2) return false;
  const far = cumulativeLengths(line);
  return (
    cumulative.length === far.length &&
    cumulative.every((m, i) => isNear(m, far[i]!)) &&
    isNear(lengthM, far.at(-1)!)
  );
};
/** Where a line of an airport's network is none, or not as long as it is said to be. */
const wrongLine = ({ edges, runways }: AirsideGraph) =>
  runways.some(({ line }) => line.length < 2)
    ? '.runways[].line'
    : edges.some((edge) => !isMeasured(edge))
      ? '.edges[].line'
      : undefined;
/** The boxes round the pieces of the edges, as wide as they are, square metres: each is looked up by the cells
 * that its box lies in. */
const boxed = (edges: readonly { line: Vec2[]; widthM: number }[]) =>
  edges.reduce(
    (sum, { line, widthM }) =>
      line.reduce((all, b, i) => {
        const a = line[Math.max(0, i - 1)]!;
        return all + (Math.abs(b.x - a.x) + widthM) * (Math.abs(b.y - a.y) + widthM);
      }, sum),
    0,
  );
/** The runways and edges of an airport go by their lines. What else does not fit in it costs its layer. */
function airborne({ airport, airside }: Told, within: Within) {
  // A runway's pavement goes along each edge that it names, also along one that it names twice.
  const lengths = new Map(
    Object.entries(airport?.edges ?? {}).map(([id, { line }]) => [id, polylineLength(line)]),
  );
  let paved = 0;
  for (const runway of Object.values(airport?.runways ?? {}))
    for (const id of runway.edges) paved += lengths.get(id) ?? 0;
  within('its airport, edges of runways:', paved, limits['airport.edges{}.line']!.allM!, ' m');
  if (!airside) return;
  const { edges } = airside;
  const wrong = wrongLine(airside);
  must(wrong === undefined, `its airside${wrong}`);
  within('its airport, ground of edges:', boxed(edges), MOST_AIRSIDE_M2, ' m2');
}

/** What names another thing by its number names one that is there. And what is said to be so long is no
 * longer than its line. */
function linked({ nodes, roads, streets, entrances, walkNodes, walkLinks }: Told, within: Within) {
  const isIn = (n: number | undefined, list: readonly unknown[]) =>
    n === undefined || n < list.length;
  must(
    roads.every(({ from, to }) => isIn(from, nodes) && isIn(to, nodes)),
    'its roads',
  );
  // Each is one of those that are mapped, by its name.
  const mapped = new Set(streets.map(({ id }) => id));
  must(
    roads.every(({ id }) => mapped.has(id)),
    'its roads',
  );
  const isWithin = (m: number, line: readonly Vec2[]) => m >= 0 && m <= polylineLength(line) + 1;
  must(
    roads.every(
      ({ height }) =>
        !height ||
        (height.along.length > 1 &&
          height.lift?.length !== 1 &&
          isWithin(height.startM, height.along) &&
          isWithin(height.lengthM, height.along)),
    ),
    'its roads',
  );
  const at = new Map<string, number>();
  for (const { surface } of roads) {
    const { cellM } = MOST_ROADS_AT;
    const cells = new Set(
      surface.map(({ x, y }) => `${Math.floor(x / cellM)},${Math.floor(y / cellM)}`),
    );
    for (const cell of cells) {
      const count = (at.get(cell) ?? 0) + 1;
      within('its roads at one place:', count, MOST_ROADS_AT.roads);
      at.set(cell, count);
    }
  }
  must(
    entrances.every(({ road }) => isIn(road, roads)),
    'its entrances',
  );
  must(
    walkNodes.every(({ links }) => links.every((link) => isIn(link, walkLinks))),
    'its paths',
  );
  must(
    walkLinks.every(
      ({ from, to, road, node, line, lengthM, lift, spans }) =>
        isIn(from, walkNodes) &&
        isIn(to, walkNodes) &&
        isIn(road, roads) &&
        isIn(node, nodes) &&
        line.length > 1 &&
        isWithin(lengthM, line) &&
        lift?.length !== 1 &&
        spans?.length !== 1,
    ),
    'its paths',
  );
  // Those that src/render/walk-geometry.ts does not draw meet none.
  const isDrawn = ({ kind }: WalkLink) => !['access', 'crossing', 'living_street'].includes(kind);
  let pairs = 0;
  for (const { links } of walkNodes) {
    const met = links.filter((link) => isDrawn(walkLinks[link]!)).length;
    pairs += met ** 2;
    within('its paths that meet at one place:', met, MOST_MET.one);
    within('its paths that meet, pairs:', pairs, MOST_MET.pairs);
  }
  // These are made piece by piece (src/render3d/footbridges.ts).
  const isDeck = ({ layer, from, to }: WalkLink) =>
    Math.max(layer, walkNodes[from]!.layer, walkNodes[to]!.layer) > 0;
  const isRoofed = ({ covered, handrail }: WalkLink) => covered || !!handrail;
  for (const [is, most, what] of [
    [isDeck, MOST_DECKS, 'with a deck'],
    [isRoofed, MOST_ROOFED, 'with a roof or rails'],
    [({ dips, climbs }: WalkLink) => dips || climbs, MOST_BENT, 'that dip or climb'],
  ] as const) {
    const some = walkLinks.filter(is);
    const metres = some.reduce((sum, { line }) => sum + polylineLength(line), 0);
    within(`its paths ${what}:`, some.length, most.links);
    within(`its paths ${what}:`, metres, most.metres, ' m');
  }
}

/** The same summary, of bytes that come from a host. Throws on such that are of another form, not whole, or that
 * contradict themselves: each count is held against what there is before room is made for it. And on such as say
 * more than near-limits.ts allows. */
export const readSummary = (bytes: Uint8Array): Summary => summaryOfBytes(bytes, refused);
/** The same of bytes that this very job has made, or an earlier one on the page for an edit. It asks the same of
 * them, but for the limits: `past` says what is past which, and nothing is left out for that. */
export function readOwnSummary(bytes: Uint8Array): { summary: Summary; past: string[] } {
  const { within, past } = noted();
  return { summary: summaryOfBytes(bytes, within), past: past() };
}
function summaryOfBytes(bytes: Uint8Array, within: Within): Summary {
  must(bytes.length >= 16, 'too short');
  const [magic, form, size] = new Uint32Array(bytes.slice(0, 16).buffer);
  must(magic === MAGIC, 'other bytes');
  must(form === FORM, `form ${form}, and this code reads ${FORM}`);
  within('its header of', size!, MOST_HEADER, ' bytes');
  const start = 16 + padded(size!);
  must(start <= bytes.length, 'cut off');
  const header = headerOf(bytes.subarray(16, 16 + size!));
  const from = new ColumnReader(
    bytes.subarray(start),
    header.columns,
    header.texts,
    limits,
    within,
  );
  const raw = from.take('raw', 'i16'),
    heights = from.take('graded', 'f64');
  must(
    heights.every((n) => Math.abs(n) <= MOST_PLACE),
    'its ground',
  );
  const at = from.take('gradedAt', 'u32', heights.length);
  for (let i = 1; i < at.length; i++) {
    const next = at[i - 1]! + at[i]!;
    must(at[i]! > 0 && next < raw.length, 'its ground');
    at[i] = next;
  }
  must(!at.length || at[0]! < raw.length, 'its ground');
  const { geo, country, region, rail, mappedTracks, grid } = header;
  const { cols, rows, cellM, baseM, originM } = grid;
  const ground: Ground = {
    ...{ cols, rows, cellM, baseM, originM },
    ...{ raw, graded: { at, heights } },
  };
  const terrain = terrainOf(ground, within);
  const [rest] = said.read(1, from, '');
  from.end();
  const told: Told = {
    ...rest!,
    ...{ geo, ...(country && { country }), region, rail: rail === true, mappedTracks, ground },
  };
  linked(told, within);
  laidOut(told);
  airborne(told, within);
  within('its paths, corners that are cut out of them:', clippedOf(told), MOST_CLIPPED);
  within('its trees, corners that they are held against:', triedOf(told), MOST_TRIED);
  return { ...told, terrain };
}
