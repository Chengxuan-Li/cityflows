/** OpenFreeMap's vector tiles (OpenMapTiles schema): the woods of a tile, and its buildings where
 * Overture's cannot be read. */
import { VectorTile, type VectorTileLayer } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import type { Vec2 } from '../../geo/vec2';
import type { ContextAreaFeature } from '../../schema/city';
import { TILE_Z, type TileFeatures, type TileId } from '../contract';
import type { CoarseId } from '../page/footprint';
import { builtSquares, giveFacts, outlinesNear, type Made, type Outlined } from '../types/facts';
import { heightOf } from './facts';
import { Kept, type Host } from './net';
import {
  EXTENT,
  areaOf,
  boxOf,
  clipTo,
  isCut,
  isOwn,
  joinPieces,
  metresPerUnit,
  polygonsOf,
  sharedArea,
  shift,
  shiftBox,
  toFrame,
  type Box,
  type Piece,
  type Polygon,
  type Unit,
} from './shapes';

const TILE_JSON = 'https://tiles.openfreemap.org/planet';
const LEAST_M2 = 1;
/** What OpenMapTiles gives a building of which no height and no floors are mapped, metres. */
const UNMAPPED_M = 5;

/** Something built, seen from afar. */
export interface Built {
  polygon: Polygon;
  /** Where it is mapped. */
  heightM?: number;
  /** Of houses grown together, the part of their ground for which it is, 0 to 1; absent, all. */
  mapped?: number;
}

interface Look {
  heightM?: number;
  minHeightM?: number;
  colour?: string;
}
interface Outline extends Piece {
  look: Look;
  /** Outlines that look otherwise are not pieces of one building. */
  looks: string;
}
interface Wood {
  sub: string;
  polygon: Polygon;
}

function outlinesOf(layer: VectorTileLayer | undefined): Outline[] {
  const outlines: Outline[] = [];
  let reach = 0;
  // One feature holds all the buildings that look the same.
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const feature = layer!.feature(i);
    const {
      render_height: top,
      render_min_height: from,
      colour,
      hide_3d: hidden,
    } = feature.properties;
    // The outline of a building whose parts are drawn instead.
    if (feature.type !== 3 || hidden) continue;
    const heightM = heightOf(top),
      minHeightM = heightOf(from);
    const look: Look = {
      ...(heightM && heightM !== UNMAPPED_M && { heightM }),
      ...(minHeightM && { minHeightM }),
      ...(typeof colour === 'string' && { colour }),
    };
    const looks = `${String(top)} ${String(from)} ${String(colour)}`;
    for (const polygon of polygonsOf(ringsOf(feature))) {
      const box = boxOf(polygon);
      reach = Math.max(reach, -box.minX, -box.minY, box.maxX - EXTENT, box.maxY - EXTENT);
      outlines.push({ polygons: [polygon], box, reach: 0, cut: false, look, looks });
    }
  }
  for (const outline of outlines) {
    outline.reach = reach;
    outline.cut = isCut(outline.box, reach);
  }
  return outlines;
}

function woodsOf(layer: VectorTileLayer | undefined): Wood[] {
  const woods: Wood[] = [];
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const feature = layer!.feature(i);
    if (feature.type !== 3 || feature.properties.class !== 'wood') continue;
    const sub = feature.properties.subclass === 'wood' ? 'wood' : 'forest';
    for (const polygon of clipTo(polygonsOf(ringsOf(feature)), 0)) woods.push({ sub, polygon });
  }
  return woods;
}

/** A tile with the middles of the streets in it, in its frame: with them the builder knows which wall is a
 * building's front (src/render3d/themes/extras.ts). Nothing draws them: the map does. */
export type StreetedTile = TileFeatures & { streets?: Vec2[][] };

/** The classes of the streets that the app drives on (src/importers/osm/filter.ts), as OpenMapTiles has
 * them. */
const STREETS = new Set([
  ...['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service'],
]);
function streetsOf(layer: VectorTileLayer | undefined): Unit[][] {
  const streets: Unit[][] = [];
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const feature = layer!.feature(i);
    const { class: kind, service, brunnel } = feature.properties;
    if (feature.type !== 2 || !STREETS.has(String(kind)) || brunnel === 'tunnel') continue;
    if (service === 'driveway' || service === 'parking_aisle') continue;
    streets.push(...ringsOf(feature));
  }
  return streets;
}

/** A tile's data, each layer read when it is first asked for. */
function readTile(data: ArrayBuffer) {
  const { layers } = new VectorTile(new PbfReader(new Uint8Array(data)));
  let outlines: Outline[] | undefined, woods: Wood[] | undefined, streets: Unit[][] | undefined;
  return {
    outlines: () => (outlines ??= outlinesOf(layers.building)),
    /** The same, also where `outlines` was narrowed to some. */
    all: () => (outlines ??= outlinesOf(layers.building)),
    woods: () => (woods ??= woodsOf(layers.landcover)),
    streets: () => (streets ??= streetsOf(layers.transportation)),
  };
}
type Read = ReturnType<typeof readTile>;

const ringsOf = (feature: { loadGeometry(): { x: number; y: number }[][] }) =>
  feature.loadGeometry().map((ring) => ring.map(({ x, y }): Unit => [x, y]));

/** Whether two tiles' outlines are pieces of one building: they agree where both tiles look. */
function areOne(a: Placed, b: Placed) {
  if (a.looks !== b.looks || (a.dx === b.dx && a.dy === b.dy)) return false;
  const [p, q] = [a.placed, b.placed];
  if (p.minX > q.maxX || q.minX > p.maxX || p.minY > q.maxY || q.minY > p.maxY) return false;
  if (!a.cut && !b.cut) return false;
  const ours = shift(a.polygons, a.dx, a.dy),
    theirs = shift(b.polygons, b.dx, b.dy);
  const seen = Math.min(
    ...[
      { polygons: ours, by: b },
      { polygons: theirs, by: a },
    ].map(({ polygons, by }) =>
      clipTo(polygons, by.reach, by.dx, by.dy).reduce((sum, polygon) => sum + areaOf(polygon), 0),
    ),
  );
  return seen > 0 && sharedArea(ours, theirs) > seen / 2;
}

/** One name for an outline in whichever tile it is found whole, and for each piece of a cut one. */
const nameOf = ({ box, looks, polygons }: Outline, dx: number, dy: number) => {
  const { minX, minY, maxX, maxY } = shiftBox(box, dx, dy);
  return `${minX} ${minY} ${maxX} ${maxY} ${looks} ${polygons[0]![0]!.length}`;
};

type Placed = Outline & { dx: number; dy: number; placed: Box };

/** The buildings a tile owns, of its own data and that of its neighbours. The tiles give no ids,
 * so pieces are matched by where they lie. */
function ownBuildings(
  tile: TileId,
  reads: { dx: number; dy: number; read: Read }[],
): ContextAreaFeature[] {
  const mPerUnit = metresPerUnit(tile),
    least = LEAST_M2 / mPerUnit ** 2;
  /** `whole`: the tile's own data hold all of it. */
  const found: { polygon: Polygon; look: Look; looks: string; id: string; whole: boolean }[] = [];
  const near: Placed[] = [],
    known = new Set<string>();
  for (const { dx, dy, read } of reads)
    for (const outline of read.outlines()) {
      const { box, reach, cut, polygons, look } = outline;
      const alone =
        box.minX > reach &&
        box.minY > reach &&
        box.maxX < EXTENT - reach &&
        box.maxY < EXTENT - reach;
      if (alone) {
        if (!dx && !dy)
          found.push({
            ...{ polygon: polygons[0]!, look, looks: outline.looks },
            ...{ id: nameOf(outline, 0, 0), whole: true },
          });
        continue;
      }
      const placed = shiftBox(box, dx, dy);
      if (!cut) {
        // Two tiles hold the same whole outline.
        const key = nameOf(outline, dx, dy);
        const twin = `${key} ${dx} ${dy}`;
        if (known.has(key) && !known.has(twin)) continue;
        known.add(key).add(twin);
      }
      near.push({ ...outline, dx, dy, placed });
    }
  const grouped = new Set<Placed>();
  const cuts = near.filter(({ cut }) => cut);
  // The pieces of one building, each of which has a name of its own.
  const groups = new Map<string, string>();
  const add = (group: Placed[]) => {
    const names = group.map((one) => nameOf(one, one.dx, one.dy));
    for (const name of names) groups.set(name, names[0]!);
    const wholes = group.filter(({ cut }) => !cut);
    const polygons = wholes.length
      ? wholes.flatMap((whole) => shift(whole.polygons, whole.dx, whole.dy))
      : joinPieces(group);
    for (const polygon of polygons)
      if (isOwn(boxOf(polygon)))
        found.push({
          ...{ polygon, look: group[0]!.look, looks: group[0]!.looks, id: names[0]! },
          whole: wholes.some(({ dx, dy }) => !dx && !dy),
        });
  };
  for (const first of cuts) {
    if (grouped.has(first)) continue;
    grouped.add(first);
    const group = [first];
    for (const one of group) {
      if (!one.cut) continue;
      for (const other of near)
        if (!grouped.has(other) && areOne(one, other)) {
          grouped.add(other);
          group.push(other);
        }
    }
    add(group);
  }
  for (const outline of near) if (!grouped.has(outline)) add([outline]);

  const names = new Map<string, number>();
  const made: (Made & { whole: boolean })[] = [];
  const buildings = found
    .filter(({ polygon }) => areaOf(polygon) > least)
    .map(({ polygon, look, looks, id, whole }): ContextAreaFeature => {
      // Named by its place on the Earth and its look: the same in whichever order tiles come.
      const box = boxOf(polygon);
      const name = `openfreemap:building/${tile.x * EXTENT + box.minX}-${tile.y * EXTENT + box.minY}-${box.maxX - box.minX}x${box.maxY - box.minY}@${looks.replaceAll(' ', ',')}`;
      const nth = names.get(name) ?? 0;
      names.set(name, nth + 1);
      const building: ContextAreaFeature = {
        kind: 'area',
        class: 'building',
        rings: toFrame(polygon, mPerUnit),
        ref: nth ? `${name}#${nth}` : name,
        ...look,
      };
      made.push({ id, polygon, building, whole });
      return building;
    });

  // Those that the tile holds whole are measured by its own data, as in the quick first answer.
  const outlinedIn = (read: Read, dx: number, dy: number): Outlined[] =>
    read.all().flatMap((one) => {
      const name = nameOf(one, dx, dy);
      return one.polygons.map((polygon) => ({ id: groups.get(name) ?? name, polygon }));
    });
  const [home] = reads.filter(({ dx, dy }) => !dx && !dy);
  const own = outlinedIn(home!.read, 0, 0),
    squares = builtSquares(own);
  giveFacts(
    made.filter(({ whole }) => whole),
    own,
    tile,
    squares,
  );
  const joined = made.filter(({ whole }) => !whole);
  if (joined.length)
    giveFacts(
      joined,
      reads.flatMap(({ dx, dy, read }) => outlinesNear(joined, outlinedIn(read, dx, dy), dx, dy)),
      tile,
      squares,
    );
  return buildings;
}

/** Tiles kept as read. */
const KEPT = 64;

export class OpenFreeMapTiles {
  private readonly kept = new Kept<Read>(KEPT);
  private readonly index = new Kept<string>(1);
  /** The version of the tiles, once it is known. */
  release = '';

  constructor(private readonly host: Host) {}

  /** A tile's bytes. */
  private async load({ z, x, y }: CoarseId, signal?: AbortSignal) {
    const address = await this.index.get(
      '',
      async (stop) => {
        const text = new TextDecoder().decode(await this.host.read(TILE_JSON, stop));
        const url = (JSON.parse(text) as { tiles: string[] }).tiles[0]!;
        this.release = /planet\/([^/]+)\//.exec(url)?.[1] ?? url;
        return url;
      },
      signal,
    );
    const url = address
      .replace('{z}', String(z))
      .replace('{x}', String(x))
      .replace('{y}', String(y));
    return this.host.read(url, signal);
  }

  private async at(tile: TileId, dx: number, dy: number, signal?: AbortSignal): Promise<Read> {
    const side = 2 ** TILE_Z;
    const x = (((tile.x + dx) % side) + side) % side,
      y = tile.y + dy;
    if (y < 0 || y >= side) return readTile(new ArrayBuffer(0));
    return this.kept.get(
      `${x}/${y}`,
      async (stop) => readTile(await this.load({ z: TILE_Z, x, y }, stop)),
      signal,
    );
  }

  /** What is built on in a tile, cut at its edges. At zoom 13 the tiles hold the buildings without
   * heights, those near each other as one; at zoom 14 one by one, with the heights that are mapped.
   * The page's map has the tile already, or wants it next, so the browser fetches it once for both. */
  async builtGround(tile: CoarseId, signal?: AbortSignal): Promise<Built[]> {
    const { layers } = new VectorTile(new PbfReader(new Uint8Array(await this.load(tile, signal))));
    return outlinesOf(layers.building).flatMap(({ polygons, box, look: { heightM } }): Built[] => {
      const within = box.minX >= 0 && box.minY >= 0 && box.maxX <= EXTENT && box.maxY <= EXTENT;
      return (within ? polygons : clipTo(polygons, 0)).map((polygon) => ({ polygon, heightM }));
    });
  }

  /** Those of the buildings a tile owns that its own data hold whole, as `read` gives them. */
  async readFirst(tile: TileId, signal?: AbortSignal): Promise<ContextAreaFeature[]> {
    const read = await this.at(tile, 0, 0, signal);
    const whole = read.outlines().filter(({ cut }) => !cut);
    return ownBuildings(tile, [{ dx: 0, dy: 0, read: { ...read, outlines: () => whole } }]);
  }

  /** The buildings a tile owns, whole. */
  async read(tile: TileId, signal?: AbortSignal): Promise<ContextAreaFeature[]> {
    const steps = [0, -1, 1].flatMap((dy) => [0, -1, 1].map((dx) => ({ dx, dy })));
    return ownBuildings(
      tile,
      await Promise.all(
        steps.map(async ({ dx, dy }) => ({ dx, dy, read: await this.at(tile, dx, dy, signal) })),
      ),
    );
  }

  /** The middles of the streets of a tile and a little round it, to a decimetre. The same data as the
   * woods'. */
  async streets(tile: TileId, signal?: AbortSignal): Promise<Vec2[][]> {
    const mPerUnit = metresPerUnit(tile);
    const read = await this.at(tile, 0, 0, signal);
    const metres = (unit: number) => Math.round((unit - EXTENT / 2) * mPerUnit * 10) / 10;
    return read.streets().map((line) => line.map(([x, y]) => ({ x: metres(x), y: metres(y) })));
  }

  /** The woods of a tile, cut at its edges. */
  async woods(tile: TileId, signal?: AbortSignal): Promise<ContextAreaFeature[]> {
    const mPerUnit = metresPerUnit(tile);
    const read = await this.at(tile, 0, 0, signal);
    return read.woods().map(({ sub, polygon }) => ({
      kind: 'area',
      class: 'green',
      sub,
      rings: toFrame(polygon, mPerUnit),
    }));
  }
}
