/** A piece of ground round a place as a city of the app: its streets and land through the app's own
 * importer and compiler, its buildings as the preview reads them, under the place's rules. No DOM, no
 * network: it runs in the piece's worker. */
import { lonLatToLocal } from '../../geo/projection';
import { importOsmData } from '../../importers/osm';
import { compileDroppingParking } from '../../importers/osm/parking';
import type { OsmData } from '../../importers/osm/parse';
import type { ImportResult } from '../../importers/types';
import { compile, type CompiledCity } from '../../network';
import type { City, ContextAreaFeature } from '../../schema/city';
import type { Rules, TileFeatures } from '../contract';
import { ruledBuildings } from '../rules/apply';
import { drivesLeft } from './driving-side';
import { pieceLand, type HeightAt } from './land';
import { overTheEdge, type Extent } from './open-water';
import { PIECE_M } from './piece-size';
import { EARTH_M, lonLatToUnit, unitToLonLat, WORLD, type Box, type Unit } from './streets/facts';
import { madeId } from './streets/osm';
import type { WaterGrid, Waters } from './water-level';

/** The ground of a piece round a place: its box in units (streets/facts.ts), and the metres to one. At
 * 180 degrees it ends: the importer takes no box over that line. */
export function groundOf({ lon, lat }: { lon: number; lat: number }, sideM = PIECE_M) {
  const mPerUnit = (EARTH_M / WORLD) * Math.cos((lat * Math.PI) / 180);
  const [x, y] = lonLatToUnit(lon, lat);
  const half = sideM / 2 / mPerUnit;
  const [minX, maxX] = [Math.max(0, x - half), Math.min(WORLD, x + half)];
  const box: Box = { minX, minY: y - half, maxX, maxY: y + half };
  return { box, mPerUnit };
}

/** The ground has no street: the app has no city there. */
export class NoStreets extends Error {}

export interface PieceInput {
  box: Box;
  streets: OsmData;
  tiles: readonly TileFeatures[];
  rules: Rules;
  /** Where the piece lies (ISO 3166-1 alpha-2); absent, as its tiles say. */
  country?: string;
  /** How high the ground lies; absent, it is level. */
  heights?: HeightAt;
  /** And the water on it, where there is some. */
  waters?: Waters | undefined;
  /** What the importer made of these very streets, by what was left out. It is the longest step, and the
   * same under any rules: whoever keeps this for the next build of the piece has it done once. */
  imports?: Map<string, ImportResult>;
}
export interface Piece {
  city: City;
  compiled: CompiledCity;
  /** What had to be left out for the importer or the compiler to take the rest. */
  without: string[];
  /** How high the water lies, in the city's frame. */
  water?: WaterGrid;
}

/** Told as each step ends. */
type Told = (step: 'import' | 'compile') => void;

const isParking = (tag: Record<string, string | undefined>) =>
  ['parking', 'parking_space', 'parking_entrance'].includes(tag.amenity ?? '') ||
  tag.parking !== undefined;

const withoutParking = (data: OsmData): OsmData => ({
  ...data,
  node: data.node.map((node) => (isParking(node.tag) ? { ...node, tag: {} } : node)),
  way: data.way.filter(({ tag }) => !isParking(tag)),
  relation: data.relation.filter(({ tag }) => !isParking(tag)),
});

/** Minor service ways, which the importer of a whole country's streets stops on most often. */
const withoutService = (data: OsmData): OsmData => ({
  ...withoutParking(data),
  way: data.way.filter(({ tag }) => tag.highway !== 'service' && !isParking(tag)),
});

/** A piece's water goes on under the plain town's for this far, metres: further than the scene looks for
 * a bank (water.ts `SHORE_MAX_M`). */
const WATER_OVER_M = 60;

/** No street has a corner this near the edge of a piece, metres, nor goes through it for less. */
const EDGE_M = 1;
/** The streets so that the importer's cut at the edge of the box leaves nothing of a few centimetres, on
 * which it stops: a corner on the edge or just inside is moved out over it, and a street that only
 * crosses a corner of the box is parted there. What then lies in the box is `EDGE_M` long at least. */
export function clearOfEdge(data: OsmData, box: Box, mPerUnit: number): OsmData {
  const reach = EDGE_M / mPerUnit;
  const corners = new Set(data.way.flatMap(({ tag, nd }) => (tag.highway ? nd : [])));
  const out = (at: number, min: number, max: number) =>
    Math.abs(at - min) < reach ? min - reach : Math.abs(at - max) < reach ? max + reach : at;
  const places = new Map<number, Unit>();
  const node = data.node.map((one) => {
    if (!corners.has(one.id)) return one;
    const [x, y] = lonLatToUnit(one.lon, one.lat);
    const to: Unit = [out(x, box.minX, box.maxX), out(y, box.minY, box.maxY)];
    places.set(one.id, to);
    return to[0] === x && to[1] === y ? one : { ...one, ...unitToLonLat(...to) };
  });
  const grazes = (a: number, b: number) => {
    const [from, to] = [places.get(a), places.get(b)];
    const length = from && to ? insideOf(from, to, box) : 0;
    return length > 0 && length < reach;
  };
  const way = data.way.flatMap((one) => {
    if (!one.tag.highway) return [one];
    const cuts = one.nd.flatMap((id, i) => (i && grazes(one.nd[i - 1]!, id) ? [i] : []));
    if (!cuts.length) return [one];
    return [0, ...cuts]
      .map((from, i) => ({ from, nd: one.nd.slice(from, cuts[i]) }))
      .filter(({ nd }) => nd.length > 1)
      .map(({ from, nd }) => ({ ...one, id: from ? madeId(`${one.id}:${from}`) : one.id, nd }));
  });
  return { ...data, node, way };
}
/** The streets that are no bridge, and the trams in them, on the ground: Overture gives a level to a whole
 * segment, so the street that leads to a bridge has the bridge's, and the app stood it on posts of that many
 * layers. Where the ground has its heights a street over it is a bridge and nothing else. Stairs go up to
 * one, a railway keeps its embankment, and so does a street that no street on the ground meets: it goes from
 * one bridge to the next. */
export function onTheGround(data: OsmData): OsmData {
  const streets = data.way.filter(({ tag }) =>
    tag.highway ? tag.highway !== 'steps' : tag.railway === 'tram',
  );
  const open = streets.filter(({ tag }) => !tag.bridge && !tag.tunnel);
  const raised = new Set(open.filter(({ tag }) => Number(tag.layer) > 0));
  const at = new Map<number, OsmData['way']>();
  for (const way of raised) for (const n of way.nd) at.set(n, [...(at.get(n) ?? []), way]);
  const met = open.filter((way) => !raised.has(way)).flatMap((way) => way.nd);
  const down = new Set<OsmData['way'][number]>();
  for (let n = met.pop(); n !== undefined; n = met.pop())
    for (const way of at.get(n) ?? []) {
      if (down.has(way)) continue;
      down.add(way);
      met.push(...way.nd);
    }
  return {
    ...data,
    way: data.way.map((way) => {
      if (!down.has(way)) return way;
      const tag = { ...way.tag };
      delete tag.layer;
      return { ...way, tag };
    }),
  };
}

/** How much of the straight line between two places lies in the box. */
function insideOf([ax, ay]: Unit, [bx, by]: Unit, { minX, minY, maxX, maxY }: Box) {
  let enter = 0,
    leave = 1;
  for (const [at, along, min, max] of [
    [ax, bx - ax, minX, maxX],
    [ay, by - ay, minY, maxY],
  ] as const) {
    if (!along) {
      if (at < min || at > max) return 0;
      continue;
    }
    const [one, other] = [(min - at) / along, (max - at) / along];
    enter = Math.max(enter, Math.min(one, other));
    leave = Math.min(leave, Math.max(one, other));
  }
  return Math.max(0, leave - enter) * Math.hypot(bx - ax, by - ay);
}

export function pieceOf(
  { box, streets: given, tiles, rules, country: known, heights, waters, imports }: PieceInput,
  told: Told = () => {},
): Piece {
  const [first] = tiles;
  // Unknown to the search and to the borders, as at sea or where they cannot be read: it drives on the
  // right, as two people in three do.
  const country = known ?? tiles.find((tile) => tile.country)?.country;
  const nw = unitToLonLat(box.minX, box.minY),
    se = unitToLonLat(box.maxX, box.maxY);
  const mPerUnit = (EARTH_M / WORLD) * Math.cos((((nw.lat + se.lat) / 2) * Math.PI) / 180);
  const streets = clearOfEdge(heights ? onTheGround(given) : given, box, mPerUnit);
  const options = {
    importerVersion: 'earth-1',
    bbox: [nw.lon, se.lat, se.lon, nw.lat] as [number, number, number, number],
    terrain: false,
    drivingSide: drivesLeft(country) ? ('left' as const) : ('right' as const),
    // The city is compiled below, with its buildings.
    finalCompile: false,
  };
  const without: string[] = [];
  let failed: unknown;
  // The importer was written for whole extracts and stops on some pieces. What it stops on is mostly by
  // a car park or a service way: the rest is a town still.
  const tries = [
    ['', streets],
    ['car parks', () => withoutParking(streets)],
    ['car parks and service ways', () => withoutService(streets)],
  ] as const;
  for (const [left, data] of tries) {
    try {
      const imported =
        imports?.get(left) ?? importOsmData(typeof data === 'function' ? data() : data, options);
      imports?.set(left, imported);
      if (!imported.ok) {
        const last = imported.diagnostics.at(-1);
        throw new (last?.code === 'osm_no_drivable_ways' ? NoStreets : Error)(last?.message);
      }
      told('import');
      // What is kept stays as the importer left it.
      const city = imports ? structuredClone(imported.city) : imported.city;
      if (country) city.country = country.toLowerCase();
      if (heights)
        city.terrain = pieceLand(
          ...([city.geo!.origin, extentOf(city)] as const),
          ...([waters?.bed ?? heights, waters?.ground ?? heights] as const),
        );
      dropDemand(city);
      const others = (city.context?.features ?? []).filter((f) => f.class !== 'building');
      city.context = { ...city.context, features: [...others, ...buildingsOf(city, tiles, rules)] };
      let result = compile(city);
      if (!result.ok) {
        // A car park the compiler rejects is dropped, as the importer's own last compile does.
        compileDroppingParking(city, []);
        result = compile(city);
      }
      if (!result.ok) throw new Error(result.diagnostics.at(-1)?.message);
      told('compile');
      // For the scene alone: the network was made with what lies on the piece.
      const { features } = city.context!;
      city.context = {
        ...city.context,
        features: overTheEdge(features, extentOf(city), WATER_OVER_M),
      };
      if (first) city.geo!.source.snapshotDate = null;
      if (left) without.push(`${left}: ${String(failed)}`);
      const { lon, lat } = city.geo!.origin;
      const water = waters?.gridIn(
        lonLatToUnit(lon, lat),
        (EARTH_M / WORLD) * Math.cos((lat * Math.PI) / 180),
      );
      return { city, compiled: result.compiled, without, ...(water && { water }) };
    } catch (error) {
      failed ??= error;
    }
  }
  throw failed;
}

/** The ground of a city that was cut to its box. */
export function extentOf({ geo }: Pick<City, 'geo'>): Extent {
  const [west, south, east, north] = geo!.bbox;
  return {
    min: lonLatToLocal(geo!, { lon: west, lat: north }),
    max: lonLatToLocal(geo!, { lon: east, lat: south }),
  };
}

/** The tiles' buildings that stand in the city's box, under the rules, in the city's frame. */
function buildingsOf(
  city: City,
  tiles: readonly TileFeatures[],
  rules: Rules,
): ContextAreaFeature[] {
  const geo = city.geo!;
  const { min, max } = extentOf(city);
  return tiles.flatMap(({ frame, features, roofShapeUnmapped }) => {
    const at = lonLatToLocal(geo, frame);
    // Both frames are Mercator, each true to scale at its own latitude.
    const k = Math.cos((geo.origin.lat * Math.PI) / 180) / Math.cos((frame.lat * Math.PI) / 180);
    const moved = <T extends Pick<ContextAreaFeature, 'rings'>>(piece: T): T => ({
      ...piece,
      rings: piece.rings.map((ring) =>
        ring.map(({ x, y }) => ({ x: at.x + x * k, y: at.y + y * k })),
      ),
    });
    const own = features
      .filter((f): f is ContextAreaFeature => f.kind === 'area' && f.class === 'building')
      .map(moved)
      .filter(({ rings: [outline] }) => {
        const xs = outline!.map(({ x }) => x),
          ys = outline!.map(({ y }) => y);
        const x = (Math.min(...xs) + Math.max(...xs)) / 2,
          y = (Math.min(...ys) + Math.max(...ys)) / 2;
        return x >= min.x && x < max.x && y >= min.y && y < max.y;
      })
      .map((building) =>
        building.parts ? { ...building, parts: building.parts.map(moved) } : building,
      );
    return ruledBuildings(own, rules, roofShapeUnmapped);
  });
}

/** Takes out the places the importer makes up for the simulation's demand, and the garages it makes up
 * for them. A mapped car park that one of them owns stays, as nobody's. */
function dropDemand(city: City) {
  const gone = new Set<string>();
  for (const { id, provenance } of Object.values(city.places))
    if (provenance.inferred?.includes('blockAggregation')) {
      delete city.places[id];
      gone.add(id);
    }
  for (const facility of Object.values(city.parking ?? {})) {
    if (facility.placeId === null || !gone.has(facility.placeId)) continue;
    if (facility.provenance.inferred?.includes('implicitGarage')) delete city.parking![facility.id];
    else facility.placeId = null;
  }
}
