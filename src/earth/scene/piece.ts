/** A piece of ground round a place as a city of the app: its streets and land through the app's own
 * importer and compiler, its buildings as the preview reads them, under the place's rules. No DOM, no
 * network: it runs in the piece's worker. */
import { lonLatToLocal } from '../../geo/projection';
import { importOsmData } from '../../importers/osm';
import { compileDroppingParking } from '../../importers/osm/parking';
import type { OsmData } from '../../importers/osm/parse';
import { compile, type CompiledCity } from '../../network';
import type { City, ContextAreaFeature } from '../../schema/city';
import type { Rules, TileFeatures } from '../contract';
import { ruledBuildings } from '../rules/apply';
import { drivesLeft } from './driving-side';
import { overTheEdge, type Extent } from './open-water';
import { PIECE_M } from './piece-size';
import { EARTH_M, EXTENT, lonLatToUnit, unitToLonLat, WORLD, type Box } from './streets/facts';

/** The ground of a piece round a place: its box in units (streets/facts.ts), and the metres to one. */
export function groundOf({ lon, lat }: { lon: number; lat: number }, sideM = PIECE_M) {
  const mPerUnit = (EARTH_M / WORLD) * Math.cos((lat * Math.PI) / 180);
  const [x, y] = lonLatToUnit(lon, lat);
  const half = sideM / 2 / mPerUnit;
  const box: Box = { minX: x - half, minY: y - half, maxX: x + half, maxY: y + half };
  return { box, mPerUnit };
}

/** The tiles of zoom 14 whose buildings stand on a box. */
export function tilesOn({ minX, minY, maxX, maxY }: Box) {
  const tiles: { x: number; y: number }[] = [];
  for (let y = Math.floor(minY / EXTENT); y * EXTENT < maxY; y++)
    for (let x = Math.floor(minX / EXTENT); x * EXTENT < maxX; x++) tiles.push({ x, y });
  return tiles;
}

export interface PieceInput {
  box: Box;
  streets: OsmData;
  tiles: readonly TileFeatures[];
  rules: Rules;
  /** Where the piece lies (ISO 3166-1 alpha-2); absent, as its tiles say. */
  country?: string;
}
export interface Piece {
  city: City;
  compiled: CompiledCity;
  /** What had to be left out for the importer or the compiler to take the rest. */
  without: string[];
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

/** A street's corner this near the edge of a piece, metres, is moved out over it. */
const EDGE_M = 1;
/** The streets with no corner on the edge of the box or just inside it. The importer cuts a street at the
 * edge, and stops on the piece of a few centimetres that is left of one that ends there. */
export function clearOfEdge(data: OsmData, box: Box, mPerUnit: number): OsmData {
  const reach = EDGE_M / mPerUnit;
  const corners = new Set(data.way.flatMap(({ tag, nd }) => (tag.highway ? nd : [])));
  const out = (at: number, min: number, max: number) =>
    Math.abs(at - min) < reach ? min - reach : Math.abs(at - max) < reach ? max + reach : at;
  return {
    ...data,
    node: data.node.map((node) => {
      if (!corners.has(node.id)) return node;
      const [x, y] = lonLatToUnit(node.lon, node.lat);
      const [toX, toY] = [out(x, box.minX, box.maxX), out(y, box.minY, box.maxY)];
      return toX === x && toY === y ? node : { ...node, ...unitToLonLat(toX, toY) };
    }),
  };
}

export function pieceOf(
  { box, streets: given, tiles, rules, country: known }: PieceInput,
  told: Told = () => {},
): Piece {
  const [first] = tiles;
  // Unknown to the search and to the borders, as at sea or where they cannot be read: it drives on the
  // right, as two people in three do.
  const country = known ?? tiles.find((tile) => tile.country)?.country;
  const nw = unitToLonLat(box.minX, box.minY),
    se = unitToLonLat(box.maxX, box.maxY);
  const mPerUnit = (EARTH_M / WORLD) * Math.cos((((nw.lat + se.lat) / 2) * Math.PI) / 180);
  const streets = clearOfEdge(given, box, mPerUnit);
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
      const imported = importOsmData(typeof data === 'function' ? data() : data, options);
      if (!imported.ok) throw new Error(imported.diagnostics.at(-1)?.message);
      told('import');
      const city = imported.city;
      if (country) city.country = country.toLowerCase();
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
      return { city, compiled: result.compiled, without };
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
