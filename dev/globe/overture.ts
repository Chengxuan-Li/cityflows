// Prototype (not for main): Overture's published vector tiles read as facts. No DOM, no network:
// the worker fetches, this file decodes.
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
export const tileKey = (t: TileId) => `${t.z}/${t.x}/${t.y}`;

/** A tile and the eight beside it, itself first. No row lies past a pole; past the date line the
 * units would not go on, so there it ends as well. */
export const tilesRound = ({ z, x, y }: TileId): TileId[] =>
  [0, -1, 1]
    .flatMap((dy) => [0, -1, 1].map((dx) => ({ z, x: x + dx, y: y + dy })))
    .filter((at) => Math.min(at.x, at.y) >= 0 && Math.max(at.x, at.y) < 2 ** z);
/** The tiles a zoom up that hold them, each once. The base has no zoom 14. */
export const parentsOf = (tiles: readonly TileId[]): TileId[] => [
  ...new Map(
    tiles.map(({ z, x, y }) => [`${x >> 1}/${y >> 1}`, { z: z - 1, x: x >> 1, y: y >> 1 }]),
  ).values(),
];

export const EXTENT = 4096;
/** Units round the Earth. */
export const WORLD = EXTENT * 2 ** 14;
const EARTH_M = 2 * Math.PI * 6378137;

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

/** The z14 tile a unit lies in. */
export const tileOfUnit = (ux: number, uy: number): TileId => ({
  z: 14,
  x: Math.floor(ux / EXTENT),
  y: Math.floor(uy / EXTENT),
});

export const toLocal = (frame: TileFrame, [ux, uy]: Unit) => ({
  x: (ux - frame.cx) * frame.mPerUnit,
  y: (uy - frame.cy) * frame.mPerUnit,
});

export interface RawFeature {
  /** Overture's id (GERS). */
  id: string;
  /** 1 point, 2 line, 3 polygon. */
  type: number;
  props: Props;
  /** Points and lines: one list of units a part. Polygons: the rings as the tile gives them,
   * exterior rings wound clockwise on screen. */
  geometry: Unit[][];
  /** Of a street of which only parts are read (seams.ts `factsOfUnit`): the middle of the line that each
   * part of `geometry` is of. */
  middles?: Unit[];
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
  if (!between) return true;
  const [a, b] = between;
  return at === undefined ? b - a >= 0.5 : at >= a - 1e-6 && at <= b + 1e-6;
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
/** What the rules of access say of a street at a place along it, as OSM's tags. A rule for some hours, or
 * for vehicles over a limit, closes the street to nobody else, nor one way of it: it is passed over. */
export function accessAt(props: Props, at: number | undefined) {
  const tags: { access?: string; oneway?: string; motor_vehicle?: string } = {};
  for (const { access_type: type, when } of rulesAt<AccessRule>(props.access_restrictions, at)) {
    const { heading, mode, recognized, using, vehicle, during } = when ?? {};
    if (vehicle || during) continue;
    if (type !== 'denied') {
      if (recognized?.includes('as_private') && !mode) tags.access = 'private';
    } else if (!mode && !using && !recognized) {
      if (heading) tags.oneway = heading === 'backward' ? 'yes' : '-1';
      else tags.access = 'no';
    } else if (!heading && mode?.includes('motor_vehicle')) tags.motor_vehicle = 'no';
  }
  return tags;
}

const osmTypes: Record<string, string> = { n: 'node', w: 'way', r: 'relation' };

/** The feature's ref (TASK-593): the OSM object Overture names as its source, else Overture's own
 * id. `record_id` reads `w291779618@5`: type, id, version. */
export function refOf(props: Props, id: string, kind = 'building') {
  const source = geometrySource(props);
  const match = /^([nwr])(\d+)(?:@\d+)?$/.exec(source?.record_id ?? '');
  const fromOsm =
    match && (source?.provider === 'osm' || /openstreetmap/i.test(source?.dataset ?? ''));
  return {
    ref: fromOsm ? `osm:${osmTypes[match[1]!]}/${match[2]}` : `overture:${kind}/${id}`,
    osm: Boolean(fromOsm),
    dataset: source?.dataset ?? source?.provider ?? 'unknown',
    updated: source?.update_time,
  };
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

export const bboxOf = (rings: Unit[][]) => {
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

/** The tile that draws a feature some tiles share: the one that holds the middle of the box
 * round all its pieces. Integers only, so each tile that holds a piece names the same one. */
export function ownerOf(pieces: Unit[][][]): TileId {
  const box = bboxOf(pieces.flat());
  return tileOfUnit((box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2);
}

const roofShapes = new Set([
  'flat',
  'gabled',
  'hipped',
  'pyramidal',
  'skillion',
  'mansard',
  'gambrel',
  'half-hipped',
  'round',
  'dome',
  'onion',
]);

/** Where Overture had a feature or one of its properties from. */
export interface MapSource {
  /** Overture's name of the property (`height`); absent for the whole feature, which holds for
   * every property with no entry of its own. */
  property?: string;
  dataset: string;
  /** The dataset's own id: `w291779618@5` is version 5 of an OSM way. */
  record?: string;
  /** The dataset's own, 0 to 1. */
  confidence?: number;
}

/** What Overture states about a building or a part, in CityFlows's terms. Nothing is guessed
 * here: a value that is absent stays absent, and a sheet (sheets.ts) fills it. */
export interface BuildingFacts {
  sub?: string;
  heightM?: number;
  levels?: number;
  minHeightM?: number;
  /** The lowest floor, where `minHeightM` was worked out from it (3 m a floor). */
  minFloor?: number;
  roofShape?: string;
  roofHeightM?: number;
  roofColour?: string;
  roofMaterial?: string;
  roofOrientation?: 'along' | 'across';
  roofDirectionDeg?: number;
  colour?: string;
  material?: string;
  name?: string;
  /** The tiles' `@height_source`. It names the dataset of the outline, also where the height came
   * from another; `sources` tells them apart. */
  heightSource?: string;
  /** Overture's `sources`, as far as an explanation (explain.ts) needs them. */
  sources?: MapSource[];
}

const numberOf = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const textOf = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

/** Overture's `sources`, one entry for the feature and one for each property from elsewhere. */
function sourcesOf(props: Props): MapSource[] | undefined {
  let list: unknown;
  try {
    list = JSON.parse(String(props.sources ?? '[]'));
  } catch {
    return undefined;
  }
  if (!Array.isArray(list)) return undefined;
  const found = (list as (Record<string, unknown> | null)[]).flatMap((entry): MapSource[] => {
    const dataset = textOf(entry?.dataset) ?? textOf(entry?.provider);
    if (!entry || !dataset) return [];
    // A JSON pointer: `/properties/height`.
    const property = textOf(entry.property)?.replace(/^\/?properties\//, '');
    const record = textOf(entry.record_id),
      confidence = numberOf(entry.confidence);
    return [
      {
        ...(property && { property }),
        dataset,
        ...(record && { record }),
        ...(confidence !== undefined && { confidence }),
      },
    ];
  });
  return found.length ? found : undefined;
}

export function factsOf(props: Props): BuildingFacts {
  const shape = textOf(props.roof_shape)?.replace('_', '-');
  const orientation = textOf(props.roof_orientation);
  const minHeight = numberOf(props.min_height),
    minFloor = numberOf(props.min_floor);
  const facts: BuildingFacts = {
    sub: textOf(props.class) ?? textOf(props.subtype),
    heightM: numberOf(props.height),
    levels: numberOf(props.num_floors),
    minHeightM: minHeight ?? (minFloor ? minFloor * 3 : undefined),
    minFloor: minHeight === undefined && minFloor ? minFloor : undefined,
    roofShape: shape && roofShapes.has(shape) ? shape : undefined,
    roofHeightM: numberOf(props.roof_height),
    roofColour: textOf(props.roof_color),
    roofMaterial: textOf(props.roof_material),
    roofOrientation: orientation === 'along' || orientation === 'across' ? orientation : undefined,
    roofDirectionDeg: numberOf(props.roof_direction),
    colour: textOf(props.facade_color),
    material: textOf(props.facade_material),
    name: textOf(props['@name']),
    heightSource: textOf(props['@height_source']),
    sources: sourcesOf(props),
  };
  for (const key of Object.keys(facts) as (keyof BuildingFacts)[])
    if (facts[key] === undefined) delete facts[key];
  return facts;
}
