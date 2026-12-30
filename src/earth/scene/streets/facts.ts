// Overture's published vector tiles of streets and land read as facts. No DOM, no network.
//
// Coordinates here are "units": the pixels of a z14 tile's 4096 grid counted from the world's
// north-west corner (2^26 units round the Earth, 0.6 m at the equator). They are integers, the
// same in every tile and every session, so pieces of one building cut by a tile edge meet exactly.
import { VectorTile, type VectorTileFeature } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { FillRule, union } from 'clipper2-ts';

export interface TileId {
  z: number;
  x: number;
  y: number;
}

/** The tiles a zoom up that hold them, each once. The base has no zoom 14. */
export const parentsOf = (tiles: readonly TileId[]): TileId[] => [
  ...new Map(
    tiles.map(({ z, x, y }) => [`${x >> 1}/${y >> 1}`, { z: z - 1, x: x >> 1, y: y >> 1 }]),
  ).values(),
];

export const EXTENT = 4096;
/** Units round the Earth. */
export const WORLD = EXTENT * 2 ** 14;
export const EARTH_M = 2 * Math.PI * 6378137;

/** The tiles of zoom 14 that a box touches. */
export function tilesOn({ minX, minY, maxX, maxY }: Box): TileId[] {
  const tiles: TileId[] = [];
  for (let y = Math.floor(minY / EXTENT); y * EXTENT < maxY; y++)
    for (let x = Math.floor(minX / EXTENT); x * EXTENT < maxX; x++) tiles.push({ z: 14, x, y });
  return tiles;
}

export type Unit = [number, number];
export type Props = Record<string, string | number | boolean>;

/** A tile's own metric frame: Web Mercator scaled by the cosine of the latitude at the tile's
 * centre, x east and y south from the centre, as src/geo/projection.ts. A tile is an exact
 * axis-aligned square in it, and what is generated in it does not depend on the session. */
export interface TileFrame {
  tile: TileId;
  /** Units of the tile's centre. */
  cx: number;
  cy: number;
  /** Metres to a unit. */
  mPerUnit: number;
  /** The tile's side, metres. */
  sideM: number;
  origin: { lon: number; lat: number };
  scale: number;
}

export function unitToLonLat(ux: number, uy: number) {
  const lon = (ux / WORLD) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * uy) / WORLD))) * 180) / Math.PI;
  return { lon, lat };
}

export function lonLatToUnit(lon: number, lat: number): Unit {
  const s = Math.sin((lat * Math.PI) / 180);
  return [((lon + 180) / 360) * WORLD, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * WORLD];
}

export function tileFrame(tile: TileId): TileFrame {
  const span = WORLD / 2 ** tile.z;
  const cx = (tile.x + 0.5) * span,
    cy = (tile.y + 0.5) * span;
  const origin = unitToLonLat(cx, cy);
  const scale = Math.cos((origin.lat * Math.PI) / 180);
  const mPerUnit = (EARTH_M / WORLD) * scale;
  return { tile, cx, cy, mPerUnit, sideM: span * mPerUnit, origin, scale };
}

export interface RawFeature {
  /** Overture's id (GERS). */
  id: string;
  /** 1 point, 2 line, 3 polygon. */
  type: number;
  props: Props;
  /** Points and lines: one list of units a part. Polygons: the rings as the tile gives them,
   * exterior rings wound clockwise on screen. */
  geometry: Unit[][];
  /** A polygon that reaches the tile's edge, so another tile may hold more of it. */
  crosses: boolean;
}

/** One layer of a vector tile at any zoom, in units. */
export function decodeLayer(tile: VectorTile, name: string, id: TileId): RawFeature[] {
  const layer = tile.layers[name];
  if (!layer) return [];
  const span = WORLD / 2 ** id.z,
    k = span / layer.extent,
    x0 = id.x * span,
    y0 = id.y * span;
  const out: RawFeature[] = [];
  for (let i = 0; i < layer.length; i++) {
    const feature: VectorTileFeature = layer.feature(i);
    let crosses = false;
    const geometry = feature.loadGeometry().map((ring) =>
      ring.map((p): Unit => {
        if (p.x <= 0 || p.y <= 0 || p.x >= layer.extent || p.y >= layer.extent) crosses = true;
        return [Math.round(x0 + p.x * k), Math.round(y0 + p.y * k)];
      }),
    );
    const props = feature.properties as Props;
    out.push({
      id: String(props.id ?? feature.id ?? `${name}-${i}`),
      type: feature.type,
      props,
      geometry,
      crosses: crosses && feature.type === 3,
    });
  }
  return out;
}

export function readTile(data: ArrayBuffer) {
  return new VectorTile(new PbfReader(new Uint8Array(data)));
}

/** The first entry of `sources` that describes the whole feature (its `property` is empty). */
export function geometrySource(props: Props) {
  try {
    const list = JSON.parse(String(props.sources ?? '[]')) as {
      provider?: string;
      dataset?: string;
      record_id?: string;
      property?: string;
      update_time?: string;
      license?: string;
    }[];
    return list.find((s) => !s.property) ?? list[0];
  } catch {
    return undefined;
  }
}

/** What the text of a property says; undefined where it is missing or cannot be read, and for `null`. */
function parsed(value: unknown): unknown {
  if (typeof value !== 'string') return undefined;
  try {
    return JSON.parse(value) ?? undefined;
  } catch {
    return undefined;
  }
}
/** A property that the tiles give as a list of objects in JSON; empty where it is anything else. */
export function listOf<T extends object>(value: unknown): T[] {
  const list = parsed(value);
  return Array.isArray(list)
    ? list.filter((entry): entry is T => typeof entry === 'object' && entry !== null)
    : [];
}
/** Likewise of one that they give as one object. */
export function recordOf<T extends object>(value: unknown): T | undefined {
  const found = parsed(value);
  return typeof found === 'object' && !Array.isArray(found) ? (found as T) : undefined;
}

/** A rule of a street or a rail that may hold for a part of its length: from and to, 0 to 1. */
export interface Scoped {
  between?: [number, number];
}
/** Whether such a rule holds at a place along the segment; `at` undefined: the place is unknown, and it
 * holds if it covers most of the segment. */
export function holdsAt({ between }: Scoped, at: number | undefined) {
  if (!Array.isArray(between)) return true;
  const [a, b] = between;
  return at === undefined ? b - a > 0.5 : at >= a - 1e-6 && at <= b + 1e-6;
}
/** A property's rules that hold at a place along the segment. */
export const rulesAt = <T extends Scoped>(value: unknown, at: number | undefined) =>
  listOf<T>(value).filter((rule) => holdsAt(rule, at));
/** The flags of a street or a rail there. */
export const flagsAt = (value: unknown, at: number | undefined) =>
  new Set(rulesAt<Scoped & { values?: string[] }>(value, at).flatMap(({ values }) => values ?? []));

/** The classes that have link roads, as OSM has them. */
const linked = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
/** Whether a street is a link there: a ramp, or a lane that turns off by itself. */
export const isLink = ({ class: kind, subclass, road_flags: flags }: Props, at?: number) =>
  linked.has(String(kind)) && (subclass === 'link' || flagsAt(flags, at).has('is_link'));

interface AccessRule extends Scoped {
  access_type?: string;
  /** All of what is named must hold. `vehicle`: a limit of height, width, length or weight, for those
   * over it. `during`: the hours. */
  when?: {
    heading?: string;
    mode?: string[];
    recognized?: string[];
    using?: string[];
    vehicle?: object[];
    during?: string;
  };
}
/** Whether it says something of the street for all and always, as OSM's tags do: a rule for some hours, or
 * for vehicles over a limit, closes the street to nobody else, nor one way of it. */
const isPlain = ({ when }: AccessRule) => !when?.vehicle && !when?.during;
/** The rules of a street that change along it, access among them. */
export const changingOn = (props: Props): Scoped[] => [
  ...[props.road_flags, props.rail_flags, props.level_rules].flatMap((rules) =>
    listOf<Scoped>(rules),
  ),
  ...listOf<AccessRule>(props.access_restrictions).filter(isPlain),
];
/** What the rules of access say of a street at a place along it, as OSM's tags. */
export function accessAt(props: Props, at: number | undefined) {
  const tags: { access?: string; oneway?: string; motor_vehicle?: string } = {};
  const all = rulesAt<AccessRule>(props.access_restrictions, at).filter(isPlain);
  for (const { access_type: type, when } of all) {
    const { heading, mode, recognized, using } = when ?? {};
    if (type !== 'denied') {
      if (recognized?.includes('as_private') && !mode) tags.access = 'private';
    } else if (!mode && !using && !recognized) {
      if (heading) tags.oneway = heading === 'backward' ? 'yes' : '-1';
      else tags.access = 'no';
    } else if (!heading && mode?.includes('motor_vehicle')) tags.motor_vehicle = 'no';
  }
  return tags;
}

const area2 = (ring: Unit[]) => {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
    sum += (ring[j]![0] - ring[i]![0]) * (ring[j]![1] + ring[i]![1]);
  return sum;
};

const inside = (p: Unit, ring: Unit[]) => {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!,
      b = ring[j]!;
    if (
      a[1] > p[1] !== b[1] > p[1] &&
      p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]
    )
      hit = !hit;
  }
  return hit;
};

/** Rings sorted into polygons: each outer ring with the holes that lie in it. */
export function polygonsOf(rings: Unit[][]): Unit[][][] {
  const closed = rings
    .map((ring) => {
      const last = ring.at(-1),
        first = ring[0];
      return last && first && last[0] === first[0] && last[1] === first[1]
        ? ring.slice(0, -1)
        : ring;
    })
    .filter((ring) => ring.length >= 3);
  if (!closed.length) return [];
  // The largest ring is an outer one; the rings wound as it is are outer too.
  const areas = closed.map(area2);
  let largest = 0;
  for (let i = 1; i < areas.length; i++)
    if (Math.abs(areas[i]!) > Math.abs(areas[largest]!)) largest = i;
  const sign = Math.sign(areas[largest]!) || 1;
  const outers = closed.filter((_, i) => Math.sign(areas[i]!) === sign);
  const polygons = outers.map((outer) => [outer]);
  closed.forEach((ring, i) => {
    if (Math.sign(areas[i]!) === sign || !areas[i]) return;
    const home = polygons.find((polygon) => inside(ring[0]!, polygon[0]!));
    home?.push(ring);
  });
  return polygons;
}

/** The pieces of one feature from several tiles as one outline: their union, exact in units. */
export function joinPieces(pieces: Unit[][][]): Unit[][][] {
  const paths = pieces.flat().map((ring) => ring.map(([x, y]) => ({ x, y })));
  const merged = union(paths, FillRule.NonZero);
  return polygonsOf(merged.map((path) => path.map((p): Unit => [p.x, p.y])));
}

/** West, north, east and south, in units. */
export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
export const bboxOf = (rings: Unit[][]): Box => {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const ring of rings)
    for (const [x, y] of ring) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  return { minX, minY, maxX, maxY };
};
