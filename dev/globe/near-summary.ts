// Prototype (not for main): what the buildings of a near detail need of its streets (near-buildings.ts),
// as live objects and as bytes. near-live.ts makes it of an imported city, and cuts it to what lies round
// the tile. The bytes are plain: whoever stores or sends them packs them, and can say of which release and
// which code they are.
import type { Vec2 } from '../../src/geo/vec2';
import type { WalkGraph } from '../../src/network/walk';
import { createTerrain, type Terrain } from '../../src/render3d/terrain';
import type { City, ContextFeature } from '../../src/schema/city';
import type { Box, Region } from './units';

/** Of a block, in its own frame but for the region. */
export interface Summary {
  /** Where that frame lies (near-part.ts `placeOf`): the import laid it out. */
  geo: Pick<NonNullable<City['geo']>, 'origin' | 'scale'>;
  country?: City['country'];
  /** The ground that was read, in units: which buildings beside the tile count hangs on it. */
  region: Region;
  /** The ground as the streets graded it. Its heights are read, and none of its patches. */
  terrain: Terrain;
  /** The centre lines of the streets. */
  lines: readonly (readonly Vec2[])[];
  /** The mapped land, without the buildings, in its order. */
  land: readonly ContextFeature[];
  /** Roofs on posts that stand over a footbridge, by their ref: how high the app raises them, metres. */
  canopies: ReadonlyMap<string, number>;
  /** What is cut from the ground near a cliff besides the buildings: water, and what is opened for rails. */
  cuts: readonly Vec2[][][];
  /** The mapped paths that end at an elevator. */
  walks: readonly Pick<WalkGraph['links'][number], 'line' | 'layer'>[];
  /** Whether the block has rails, and an airport. */
  rail: boolean;
  airport: boolean;
}

/** The graded ground of a block as far as it is read: of its grid's nodes those in a box, and some more. */
export interface Ground extends Pick<
  NonNullable<City['terrain']>,
  'cols' | 'rows' | 'cellM' | 'baseM' | 'originM'
> {
  /** The first column and row, and the last. */
  box: Box;
  /** Metres above `baseM`, a row after the other. */
  heights: Float64Array;
  /** Nodes outside the box, by their place in the whole grid. */
  more: { at: Uint32Array; heights: Float64Array };
}

/** A summary of what lies round the tile alone (near-live.ts `cutSummary`): one that can be stored. */
export interface CutSummary extends Summary {
  ground: Ground;
}

/** It as terrain, on the lattice of the whole grid: a height next to a node of its own is the same number as
 * on that. What is not there is no number, so that nothing can be read of it unseen. */
export function terrainOf({ box, heights, more, ...grid }: Ground): Terrain {
  const all = new Float64Array(grid.cols * grid.rows).fill(NaN);
  const [west, north, east, south] = box;
  const width = east - west + 1;
  for (let row = north; row <= south; row++) {
    const from = (row - north) * width;
    all.set(heights.subarray(from, from + width), row * grid.cols + west);
  }
  more.at.forEach((at, i) => (all[at] = more.heights[i]!));
  return createTerrain({ ...grid, source: 'Mapterhorn (prototype)', heights: '' }, [], all);
}

// --- As bytes -------------------------------------------------------------------------------------
//
// A header in JSON, and then the numbers in columns, each in one piece from a multiple of eight bytes on:
//   'NEAR' (4 bytes), FORM (4), the bytes of the header (4), 0 (4), the header, the columns.
// All in the order of bytes that every browser's machine has (little-endian). A double is written as it is:
// the buildings come out the same to the byte. Doubles in the header go through JSON, which gives back the
// same number.

/** Raised by hand with any change of what follows. */
const FORM = 1;
const MAGIC = 0x5241454e;
const columnsOf = { f64: Float64Array, u32: Uint32Array };
type Column = Float64Array | Uint32Array;

interface Header {
  geo: Summary['geo'];
  country?: Summary['country'];
  region: Region;
  rail: boolean;
  airport: boolean;
  canopies: [ref: string, heightM: number][];
  grid: Omit<Ground, 'heights' | 'more'>;
  /** How many centre lines there are. */
  lines: number;
  /** The levels of the paths. */
  walks: number[];
  /** How many rings each cut has. */
  cuts: number[];
  /** What is said of the land, each once; and by feature its ref. */
  said: object[];
  refs: (string | null)[];
  columns: [name: string, type: keyof typeof columnsOf, length: number][];
}

const padded = (n: number) => Math.ceil(n / 8) * 8;

export function summaryBytes(summary: CutSummary): Uint8Array {
  const { geo, country, region, rail, airport, ground, canopies, lines, land, walks, cuts } =
    summary;
  const { heights, more, ...grid } = ground;
  /** Every line and ring, one after the other. */
  const paths: (readonly Vec2[])[] = [...lines, ...walks.map(({ line }) => line)];
  const said = new Map<string, number>();
  const kinds: number[] = [],
    rings: number[] = [],
    refs: (string | null)[] = [];
  for (const { ref, ...feature } of land) {
    let about: object;
    if (feature.kind === 'point') {
      const { pos, ...rest } = feature;
      paths.push([pos]);
      about = rest;
    } else if (feature.kind === 'line') {
      const { line, ...rest } = feature;
      paths.push(line);
      about = rest;
    } else {
      const { rings: own, ...rest } = feature;
      paths.push(...own);
      about = rest;
    }
    rings.push(feature.kind === 'area' ? feature.rings.length : 1);
    refs.push(ref ?? null);
    const text = JSON.stringify(about);
    if (!said.has(text)) said.set(text, said.size);
    kinds.push(said.get(text)!);
  }
  for (const cut of cuts) paths.push(...cut);
  const points = new Float64Array(2 * paths.reduce((sum, path) => sum + path.length, 0));
  let n = 0;
  for (const path of paths)
    for (const { x, y } of path) {
      points[n++] = x;
      points[n++] = y;
    }
  const columns: [string, keyof typeof columnsOf, Column][] = [
    ['heights', 'f64', heights],
    ['more', 'f64', more.heights],
    ['points', 'f64', points],
    ['moreAt', 'u32', more.at],
    ['lengths', 'u32', Uint32Array.from(paths, ({ length }) => length)],
    ['kinds', 'u32', Uint32Array.from(kinds)],
    ['rings', 'u32', Uint32Array.from(rings)],
  ];
  const header: Header = {
    geo: { origin: geo.origin, scale: geo.scale },
    ...(country && { country }),
    ...{ region, rail, airport, canopies: [...canopies], grid },
    lines: lines.length,
    walks: walks.map(({ layer }) => layer),
    cuts: cuts.map(({ length }) => length),
    said: [...said.keys()].map((text) => JSON.parse(text) as object),
    refs,
    columns: columns.map(([name, type, { length }]) => [name, type, length]),
  };
  const text = new TextEncoder().encode(JSON.stringify(header));
  const start = 16 + padded(text.length);
  const bytes = new Uint8Array(
    start + columns.reduce((sum, [, , { byteLength }]) => sum + padded(byteLength), 0),
  );
  bytes.set(new Uint8Array(Uint32Array.of(MAGIC, FORM, text.length, 0).buffer));
  bytes.set(text, 16);
  let at = start;
  for (const [, , column] of columns) {
    bytes.set(new Uint8Array(column.buffer, column.byteOffset, column.byteLength), at);
    at += padded(column.byteLength);
  }
  return bytes;
}

/** The same summary. Throws on bytes that are of another form, or not whole. */
export function readSummary(bytes: Uint8Array): CutSummary {
  const must = (holds: boolean, what: string) => {
    if (!holds) throw new Error(`not a summary of a near detail: ${what}`);
  };
  must(bytes.length >= 16, 'too short');
  const [magic, form, size] = new Uint32Array(bytes.slice(0, 16).buffer);
  must(magic === MAGIC, 'other bytes');
  must(form === FORM, `form ${form}, and this code reads ${FORM}`);
  let at = 16 + padded(size!);
  must(at <= bytes.length, 'cut off');
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + size!))) as Header;
  const columns = new Map<string, Column>();
  for (const [name, type, length] of header.columns) {
    const Kind = columnsOf[type];
    const end = at + length * Kind.BYTES_PER_ELEMENT;
    must(end <= bytes.length, 'cut off');
    // A copy, which starts where such numbers may.
    columns.set(name, new Kind(bytes.slice(at, end).buffer));
    at += padded(end - at);
  }
  must(at === bytes.length, 'too long');
  const column = <T extends Column>(name: string, Kind: new (...args: never[]) => T): T => {
    const found = columns.get(name);
    if (!(found instanceof Kind)) throw new Error(`a summary without its ${name}`);
    return found;
  };
  const points = column('points', Float64Array),
    lengths = column('lengths', Uint32Array);
  let path = 0,
    point = 0;
  const next = (): Vec2[] => {
    must(path < lengths.length, 'too few lines');
    const line = Array.from({ length: lengths[path++]! }, (_, i) => ({
      x: points[2 * (point + i)]!,
      y: points[2 * (point + i) + 1]!,
    }));
    point += line.length;
    must(2 * point <= points.length, 'too few points');
    return line;
  };
  const some = (count: number) => Array.from({ length: count }, next);
  const lines = some(header.lines);
  const walks = header.walks.map((layer) => ({ line: next(), layer }));
  const kinds = column('kinds', Uint32Array),
    rings = column('rings', Uint32Array);
  must(kinds.length === rings.length && kinds.length === header.refs.length, 'its land');
  const land = header.refs.map((ref, i) => {
    const about = header.said[kinds[i]!] as ContextFeature;
    const paths = some(rings[i]!);
    const place =
      about.kind === 'area'
        ? { rings: paths }
        : about.kind === 'line'
          ? { line: paths[0]! }
          : { pos: paths[0]![0]! };
    return { ...about, ...place, ...(ref !== null && { ref }) } as ContextFeature;
  });
  const cuts = header.cuts.map(some);
  must(path === lengths.length && 2 * point === points.length, 'more than it says');
  const { grid } = header;
  const [west, north, east, south] = grid.box;
  const ground: Ground = {
    ...grid,
    heights: column('heights', Float64Array),
    more: { at: column('moreAt', Uint32Array), heights: column('more', Float64Array) },
  };
  must(ground.heights.length === (east - west + 1) * (south - north + 1), 'its ground');
  must(ground.more.at.length === ground.more.heights.length, 'its ground');
  const { geo, country, region, rail, airport } = header;
  return {
    ...{ geo, ...(country && { country }), region, rail, airport },
    canopies: new Map(header.canopies),
    ...{ ground, terrain: terrainOf(ground), lines, walks, land, cuts },
  };
}
