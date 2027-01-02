/** Overture's buildings of a tile: read from the published archive, those that a tile's edge cuts
 * joined, each in the one tile that owns it. */
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { PMTiles, type RangeResponse, type Source } from 'pmtiles';
import type { ContextAreaFeature } from '../../schema/city';
import { TILE_Z, type TileId } from '../contract';
import { builtSquares, giveFacts, outlinesNear, type Made, type Outlined } from '../types/facts';
import { factsOf, isUnderground, type Props } from './facts';
import { Kept, type Host } from './net';
import {
  EXTENT,
  areaOf,
  boxOf,
  isCut,
  isOwn,
  joinPieces,
  metresPerUnit,
  polygonsOf,
  shift,
  shiftBox,
  stepsOn,
  toFrame,
  type Box,
  type Piece,
  type Polygon,
  type Unit,
} from './shapes';

/** The release that is read. Overture takes a release off its server when it is about two months
 * old: this must move on with it, or the page falls back to OpenFreeMap. */
export const OVERTURE_RELEASE = '2026-12-16.0';

/** Overture's own address, which is read where a build names no other: the public bucket that
 * docs.overturemaps.org/examples/overture-tiles names for these files. */
export const OVERTURE_OWN_HOST =
  'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles';
/** The server of a copy of our own, as a build names it: an `https` address with the same paths
 * below it (`<release>/<theme>.pmtiles`). Anything else is Overture's own. */
export function overtureHost(setting: string | undefined): string {
  const address = setting?.trim().replace(/\/+$/, '') ?? '';
  return /^https:\/\/[^\s/?#]+(\/[^\s?#]*)?$/.test(address) ? address : OVERTURE_OWN_HOST;
}
/** The one place that says where our copy of Overture's files is: the variable
 * VITE_EARTH_OVERTURE_HOST of a build, so that the server changes with no change of the code. */
export const OVERTURE_HOST = overtureHost(
  import.meta.env?.VITE_EARTH_OVERTURE_HOST as string | undefined,
);
/** The archives our copy holds. The others are read from Overture's own server whatever a build
 * names: there they would not be found, and the country, the land cover and the streets with them. */
export const COPIED_THEMES: readonly string[] = ['buildings'];
/** The server an archive is read from, where a build names `named`. */
export const hostOf = (theme: string, named = OVERTURE_HOST) =>
  COPIED_THEMES.includes(theme) ? named : OVERTURE_OWN_HOST;
export const archiveUrl = (theme: string, release = OVERTURE_RELEASE, named = OVERTURE_HOST) =>
  `${hostOf(theme, named)}/${release}/${theme}.pmtiles`;

/** An outline or a part smaller than this is not drawn, square metres. */
const LEAST_M2 = { building: 1, part: 0.5 };

/** Buildings that were left out, by why. */
export interface LeftOut {
  underground: number;
  tooSmall: number;
}

/** An archive on a server, read by ranges. */
export class Archive {
  private tiles: PMTiles | undefined;
  constructor(
    private readonly host: Host,
    readonly url: string,
  ) {}

  /** A tile's bytes, unpacked; undefined where the archive has no such tile. */
  async read(z: number, x: number, y: number, signal?: AbortSignal) {
    const tiles = (this.tiles ??= new PMTiles(this.source()));
    try {
      return (await tiles.getZxy(z, x, y, signal))?.data;
    } catch (error) {
      // The library keeps a header or a directory that failed to load, and would fail for ever.
      if (!signal?.aborted && this.tiles === tiles) this.tiles = undefined;
      throw error;
    }
  }

  /** Reads the header and the root directory, which are one request, before a tile is asked for. */
  async warm() {
    const tiles = (this.tiles ??= new PMTiles(this.source()));
    try {
      await tiles.getHeader();
    } catch (error) {
      if (this.tiles === tiles) this.tiles = undefined;
      throw error;
    }
  }

  private source(): Source {
    const { host, url } = this;
    return {
      getKey: () => url,
      getBytes: async (offset, length, signal): Promise<RangeResponse> => ({
        data: await host.read(url, signal, { offset, length }),
      }),
    };
  }
}

interface CutPiece extends Piece {
  props: Props;
}
type Parts = Map<string, Map<string, CutPiece[]>>;

/** What a tile's data hold: the tile's own buildings that are whole there, ready; and what may be
 * a piece of a building that another tile holds more of. */
interface Read {
  done: ContextAreaFeature[];
  /** The ids of `done`, and of what was left out: nobody else need look for them. */
  settled: Set<string>;
  shared: Map<string, CutPiece>;
  /** Parts of the buildings that are not in `done`, by building and part. */
  parts: Parts;
  leftOut: LeftOut;
  /** All that stands over the ground in the tile's data, and how much of its squares is built on: for
   * what is measured of its buildings (../types/facts.ts). */
  outlines: Outlined[];
  squares: number[];
}

interface Raw {
  id: string;
  props: Props;
  rings: Unit[][];
  box: Box;
}
function layerOf(tile: VectorTile, name: string): Raw[] {
  const layer = tile.layers[name];
  const found: Raw[] = [];
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const feature = layer!.feature(i);
    if (feature.type !== 3) continue;
    const rings = feature.loadGeometry().map((ring) => ring.map(({ x, y }): Unit => [x, y]));
    const props = feature.properties as Props;
    found.push({ id: String(props.id ?? feature.id), props, rings, box: boxOf(rings) });
  }
  return found;
}

function putPart(parts: Parts, building: string, id: string, piece: CutPiece) {
  let of = parts.get(building);
  if (!of) parts.set(building, (of = new Map()));
  const pieces = of.get(id);
  if (pieces) pieces.push(piece);
  else of.set(id, [piece]);
}

/** A building in its tile's frame. One of several outlines gives several features, whose refs end
 * in `#0`, `#1` and so on; its parts go to the first. Each is added to `made` too. */
function featuresOf(
  id: string,
  props: Props,
  polygons: Polygon[],
  parts: Iterable<[string, Props, Polygon[]]>,
  mPerUnit: number,
  made: Made[],
): ContextAreaFeature[] {
  const least = LEAST_M2.building / mPerUnit ** 2,
    leastPart = LEAST_M2.part / mPerUnit ** 2;
  const large = polygons.filter((polygon) => areaOf(polygon) > least);
  const features = large.map((polygon, i): ContextAreaFeature => {
    const ref = `overture:building/${id}${large.length > 1 ? `#${i}` : ''}`;
    return { kind: 'area', class: 'building', ...factsOf(props, toFrame(polygon, mPerUnit), ref) };
  });
  made.push(...features.map((building, i) => ({ id, polygon: large[i]!, building })));
  const [first] = features;
  if (!first) return features;
  const drawn = [...parts].flatMap(([partId, partProps, outlines]) => {
    const kept = isUnderground(partProps) ? [] : outlines.filter((p) => areaOf(p) > leastPart);
    return kept.map((polygon, i) =>
      factsOf(
        partProps,
        toFrame(polygon, mPerUnit),
        `overture:building_part/${partId}${kept.length > 1 ? `#${i}` : ''}`,
      ),
    );
  });
  if (drawn.length) first.parts = drawn;
  return features;
}

/** A tile's data, read by itself. */
export function readTile(data: ArrayBuffer | undefined, tile: TileId): Read {
  const read: Read = {
    done: [],
    settled: new Set(),
    shared: new Map(),
    parts: new Map(),
    leftOut: { underground: 0, tooSmall: 0 },
    outlines: [],
    squares: [],
  };
  if (!data) return read;
  const mPerUnit = metresPerUnit(tile);
  const layers = new VectorTile(new PbfReader(new Uint8Array(data)));
  const buildings = layerOf(layers, 'building'),
    parts = layerOf(layers, 'building_part');
  let reach = 0;
  for (const { box } of [...buildings, ...parts])
    reach = Math.max(reach, -box.minX, -box.minY, box.maxX - EXTENT, box.maxY - EXTENT);
  const pieceOf = ({ props, rings, box }: Raw): CutPiece => ({
    props,
    polygons: polygonsOf(rings),
    box,
    reach,
    cut: isCut(box, reach),
  });

  const cutParts = new Set<string>();
  for (const raw of parts) {
    const building = String(raw.props.building_id ?? ''),
      piece = pieceOf(raw);
    if (piece.cut) cutParts.add(building);
    putPart(read.parts, building, raw.id, piece);
  }
  const made: Made[] = [];
  for (const raw of buildings) {
    const { id, props } = raw,
      piece = pieceOf(raw),
      own = isOwn(raw.box);
    if (isUnderground(props)) {
      if (own && !piece.cut) read.leftOut.underground++;
      continue;
    }
    read.outlines.push(...piece.polygons.map((polygon) => ({ id, polygon })));
    if (!own || piece.cut || cutParts.has(id)) {
      read.shared.set(id, piece);
      continue;
    }
    const partsHere = [...(read.parts.get(id) ?? [])].map(
      ([partId, [part]]): [string, Props, Polygon[]] => [partId, part!.props, part!.polygons],
    );
    const features = featuresOf(id, props, piece.polygons, partsHere, mPerUnit, made);
    if (!features.length) read.leftOut.tooSmall++;
    read.done.push(...features);
    read.settled.add(id);
    read.parts.delete(id);
  }
  read.squares = builtSquares(read.outlines);
  giveFacts(made, read.outlines, tile, read.squares);
  return read;
}

type Placed = CutPiece & { dx: number; dy: number };
/** Most tiles round its own that are searched for one building, in each direction. */
const FAR = 3;

/** The tile's own buildings that no one tile holds whole and to itself. `read` gives the tile so
 * many tiles east and south of it. */
async function joinShared(
  tile: TileId,
  read: (dx: number, dy: number) => Promise<Read>,
  leftOut: LeftOut,
): Promise<ContextAreaFeature[]> {
  const steps = [0, -1, 1].flatMap((dy) => [0, -1, 1].map((dx) => [dx, dy] as const));
  const round = new Map<string, { dx: number; dy: number; read: Read }>();
  const add = async (dx: number, dy: number) => {
    const at = { dx, dy, read: await read(dx, dy) };
    round.set(`${dx},${dy}`, at);
    return at;
  };
  // In the order of `steps`, whichever came first.
  const near = await Promise.all(steps.map(([dx, dy]) => read(dx, dy)));
  near.forEach((got, i) => {
    const [dx, dy] = steps[i]!;
    round.set(`${dx},${dy}`, { dx, dy, read: got });
  });

  const ids = new Set([...round.values()].flatMap((at) => [...at.read.shared.keys()]));
  const mPerUnit = metresPerUnit(tile);
  const features: ContextAreaFeature[] = [],
    made: Made[] = [];
  for (const id of ids) {
    const pieces: Placed[] = [];
    let settled = false;
    const take = (at: { dx: number; dy: number; read: Read }) => {
      settled ||= at.read.settled.has(id);
      const piece = at.read.shared.get(id);
      if (piece) pieces.push({ ...piece, dx: at.dx, dy: at.dy });
      return piece;
    };
    const boxNow = () => {
      const box = boxOf([]);
      for (const { box: own, dx, dy } of pieces) {
        const b = shiftBox(own, dx, dy);
        box.minX = Math.min(box.minX, b.minX);
        box.minY = Math.min(box.minY, b.minY);
        box.maxX = Math.max(box.maxX, b.maxX);
        box.maxY = Math.max(box.maxY, b.maxY);
      }
      return box;
    };
    for (const at of round.values()) take(at);
    // A tile that holds all of it, and owns it, has it already.
    if (settled) continue;
    const box = boxNow();
    // One whose box does not reach into the tile does not have its centre there.
    if (box.maxX < 0 || box.maxY < 0 || box.minX > EXTENT || box.minY > EXTENT) continue;
    let whole = pieces.find((piece) => !piece.cut);
    if (!whole) {
      // Follow it over every edge that cuts it, which leaves the tiles read so far only for a
      // building wider than a tile.
      const seen = new Set(steps.map(([dx, dy]) => `${dx},${dy}`));
      for (let i = 0; i < pieces.length && !whole; i++) {
        const piece = pieces[i]!;
        for (const [sx, sy] of stepsOn(piece)) {
          const [dx, dy] = [piece.dx + sx, piece.dy + sy];
          if (seen.has(`${dx},${dy}`) || Math.max(Math.abs(dx), Math.abs(dy)) > FAR) continue;
          seen.add(`${dx},${dy}`);
          const got = take(round.get(`${dx},${dy}`) ?? (await add(dx, dy)));
          if (got && !got.cut) whole = pieces.at(-1);
        }
      }
      if (settled) continue;
    }
    if (!isOwn(whole ? shiftBox(whole.box, whole.dx, whole.dy) : boxNow())) continue;
    const outlineOf = (all: Placed[]) => {
      const one = all.find((piece) => !piece.cut);
      return one ? shift(one.polygons, one.dx, one.dy) : joinPieces(all);
    };
    const parts = new Map<string, Placed[]>();
    for (const { dx, dy, read: from } of round.values())
      for (const [partId, list] of from.parts.get(id) ?? [])
        for (const part of list) {
          const known = parts.get(partId);
          if (known) known.push({ ...part, dx, dy });
          else parts.set(partId, [{ ...part, dx, dy }]);
        }
    const found = featuresOf(
      id,
      pieces[0]!.props,
      outlineOf(pieces),
      [...parts].map(([partId, all]) => [partId, all[0]!.props, outlineOf(all)]),
      mPerUnit,
      made,
    );
    if (!found.length) leftOut.tooSmall++;
    features.push(...found);
  }
  const around = [...round.values()].flatMap(({ dx, dy, read: { outlines } }) =>
    outlinesNear(made, outlines, dx, dy),
  );
  giveFacts(made, around, tile, round.get('0,0')!.read.squares);
  return features;
}

/** Tiles kept as read, for the neighbours that need them. */
const KEPT = 64;

/** Reads tiles of the archive. */
export class OvertureTiles {
  private readonly kept = new Kept<Read>(KEPT);
  readonly archive: Archive;
  readonly leftOut: LeftOut = { underground: 0, tooSmall: 0 };

  constructor(
    private readonly host: Host,
    readonly release: string,
  ) {
    this.archive = new Archive(host, archiveUrl('buildings', release));
  }

  /** A tile's data; `dx` and `dy` tiles east and south of `tile`. */
  private at(tile: TileId, dx: number, dy: number, signal?: AbortSignal): Promise<Read> {
    const side = 2 ** TILE_Z;
    const y = tile.y + dy;
    const other: TileId = { z: TILE_Z, x: (((tile.x + dx) % side) + side) % side, y };
    if (y < 0 || y >= side) return Promise.resolve(readTile(undefined, other));
    return this.kept.get(
      `${other.x}/${y}`,
      async (stop) => readTile(await this.archive.read(TILE_Z, other.x, y, stop), other),
      signal,
    );
  }

  /** Those of the buildings a tile owns that its own data hold whole: one tile is read. They are
   * the very features that `read` gives. */
  async readFirst(tile: TileId, signal?: AbortSignal): Promise<ContextAreaFeature[]> {
    return [...(await this.at(tile, 0, 0, signal)).done];
  }

  /** The buildings a tile owns, whole. */
  async read(tile: TileId, signal?: AbortSignal): Promise<ContextAreaFeature[]> {
    // Its own tile is asked for first.
    const own = this.at(tile, 0, 0, signal);
    const leftOut = { underground: 0, tooSmall: 0 };
    const joined = await joinShared(
      tile,
      (dx, dy) => (dx || dy ? this.at(tile, dx, dy, signal) : own),
      leftOut,
    );
    const { done, leftOut: left } = await own;
    this.leftOut.underground += left.underground;
    this.leftOut.tooSmall += left.tooSmall + leftOut.tooSmall;
    return [...done, ...joined];
  }

  /** Whether the archive's first bytes can still be read. */
  async isThere() {
    try {
      await this.host.read(this.archive.url, undefined, { offset: 0, length: 127 });
      return true;
    } catch {
      return false;
    }
  }
}
