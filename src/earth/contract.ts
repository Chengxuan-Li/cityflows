/**
 * The contract between the preview page (branch `proto/earth`) and the tile loader (branch
 * `proto/earth-stream`). One file: types, the worker's messages and three small pure functions.
 * The page owns `fetchTile`, `buildTile` and what is drawn; the loader owns the `Stream`.
 *
 * Grid: the global z/x/y grid of Web Mercator, tiles of zoom 14 only.
 *
 * Coordinates: everything a tile holds is in that tile's own frame: metres, x east and y south
 * from the tile's centre (as src/geo/projection.ts), heights up from the ground at 0. A tile is
 * under 2.5 km across, so 32-bit positions are exact to well under a millimetre, and what is built
 * for a tile does not depend on where the visit started. The page places each tile's meshes by its
 * frame, relative to the visited place.
 *
 * Buildings at an edge: a building belongs to exactly one tile, the one that holds the centre of
 * its outline's bounding box (`ownerOf`). `fetchTile` gives a tile its own buildings whole, with
 * what neighbouring tiles hold of them joined on, and none of its neighbours' buildings. So each
 * building is drawn once, and tiles may be loaded and dropped in any order.
 *
 * To change this file: raise `CONTRACT`, push to `proto/earth`, and say so; neither side changes
 * the other's half without that. Contract 10 is the places branch's (`TileFeatures.edits`), not yet
 * here; 11 is the building types' (docs/building-types.md).
 */
import type { ContextFeature } from '../schema/city';

export const CONTRACT = 11;

/** The only zoom of tiles. */
export const TILE_Z = 14;

export interface TileId {
  z: typeof TILE_Z;
  x: number;
  y: number;
}

export const tileKey = ({ z, x, y }: TileId) => `${z}/${x}/${y}`;

/** Tiles to a side of the world at `TILE_Z`. */
const SIDE = 2 ** TILE_Z;

/** The tile a place lies in. */
export function tileAt(lon: number, lat: number): TileId {
  const s = Math.sin((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180);
  const x = ((lon + 180) / 360) * SIDE;
  const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * SIDE;
  const wrap = (n: number) => ((Math.floor(n) % SIDE) + SIDE) % SIDE;
  return { z: TILE_Z, x: wrap(x), y: Math.max(0, Math.min(SIDE - 1, Math.floor(y))) };
}

/** A tile's frame: where its centre is, and how long its side is on the ground there. */
export interface TileFrame {
  tile: TileId;
  /** The centre, degrees. */
  lon: number;
  lat: number;
  /** The tile's side on the ground at its centre, metres. */
  sideM: number;
}

export function frameOf(tile: TileId): TileFrame {
  const lon = ((tile.x + 0.5) / SIDE) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (tile.y + 0.5)) / SIDE))) * 180) / Math.PI;
  const EARTH_M = 2 * Math.PI * 6378137;
  return { tile, lon, lat, sideM: (EARTH_M / SIDE) * Math.cos((lat * Math.PI) / 180) };
}

/** The tile that owns a building: the one that holds the centre of the bounding box of its whole
 * outline. `box` is in the frame of `from`: metres, x east, y south. */
export function ownerOf(
  from: TileId,
  box: { minX: number; minY: number; maxX: number; maxY: number },
): TileId {
  const { sideM } = frameOf(from);
  const dx = Math.floor((box.minX + box.maxX) / 2 / sideM + 0.5);
  const dy = Math.floor((box.minY + box.maxY) / 2 / sideM + 0.5);
  return {
    z: TILE_Z,
    x: (((from.x + dx) % SIDE) + SIDE) % SIDE,
    y: Math.max(0, Math.min(SIDE - 1, from.y + dy)),
  };
}

// ---------------------------------------------------------------------------------------------
// The page's half.

/** Where a tile's buildings came from. */
export type BuildingSource = 'overture' | 'openfreemap';

/** What a tile holds, ready for `buildTile`. Plain data: it can be posted to a worker as it is. */
export interface TileFeatures {
  tile: TileId;
  frame: TileFrame;
  /** The features the generator takes (src/schema/city.ts), in the tile's frame. Buildings are
   * areas of class `building`: this tile's own, whole, each with its source id in `ref`. Wooded
   * areas and other land may follow for trees; roads, water and land are drawn by the map itself. */
  features: ContextFeature[];
  /** The country the tile's centre lies in (ISO 3166-1 alpha-2, upper case) and its subdivision
   * (ISO 3166-2), where known: they choose the regional rules. */
  country?: string;
  subdivision?: string;
  source: BuildingSource;
  /** The data release the features were read from. */
  release: string;
  /** The `ref`s of the outlines and parts whose own `roof.shape` is not mapped (contract 7; until
   * then, of whole buildings): the schema wants a shape wherever a roof's colour, material or other
   * detail is mapped, so the reader writes `flat` there and names that outline or that part here.
   * An outline whose shape is mapped is not named for a part of it that lacks one, nor a part for
   * its outline; one without any `roof` is not named either. The rules decide a named roof's shape;
   * its mapped colour stays. */
  roofShapeUnmapped?: string[];
  /** Whether more of this tile is to come (contract 4): a first, quick answer may hold only the
   * buildings that lie wholly inside the tile, read from the tile's own data. The full answer
   * replaces it. Absent on a full answer. */
  partial?: boolean;
  /** The features as bytes, for the way from one worker to another (contract 8): with them,
   * `features` is empty, and who builds unpacks them (tiles/packed.ts). */
  packed?: ArrayBuffer;
  /** How many features the bytes hold (contract 8): so that two answers can be compared unread. */
  count?: number;
  /** Where the buildings among them are (contract 8): so that the page counts them unread. */
  buildings?: Buildings;
}

/** The buildings of a tile, as far as the page's counts need them. */
export interface Buildings {
  refs: string[];
  /** The middle of each: east and south in the tile's frame, metres. */
  middles: Float32Array;
  /** What the map gives of it, in bits: 1 its roof's shape, 2 its height, 4 a colour or a material of
   * its walls or roof (2 and 4 since contract 9). */
  mapped: Uint8Array;
}

/** The tile's features. Rejects when the tile cannot be read; a tile without buildings resolves
 * with an empty list. Aborting `signal` rejects with an `AbortError`. The page caches what it has
 * fetched, so asking again is cheap. */
export type FetchTile = (
  z: typeof TILE_Z,
  x: number,
  y: number,
  signal?: AbortSignal,
) => Promise<TileFeatures>;

/** The roof shapes a rule may name: all of them shapes the generator draws. */
export type RuleRoof =
  'flat' | 'gabled' | 'hipped' | 'half-hipped' | 'gambrel' | 'pyramidal' | 'mansard' | 'skillion';

/** A colour, `#rrggbb`, and how many of the buildings take it: shares need not sum to 1. */
export interface RuleColour {
  colour: string;
  share: number;
}

/** How buildings are drawn where nothing is mapped (contract 4). Plain data: it goes to a worker, a
 * file and a link's address as it is. The loader reads `version` alone and hands the rest through;
 * a mapped value always wins over a rule. Fields may be added. */
export interface Rules {
  /** Names the values (src/earth/rules `versionOf`): equal versions draw the same. */
  version: string;
  /** The set these came from (`current`, `plain`, a regional pack's name), who made it and what
   * from, and on what terms; `credit` is the line to show. */
  name: string;
  author?: string;
  source?: string;
  licence?: string;
  credit?: string;
  /** Mean height of buildings without a mapped height or levels, metres. Below two storeys'
   * height a building stands at one storey or two, by its seed, as many of each as keep the mean. */
  defaultHeightM: number;
  /** The same for blocks of flats and other large buildings; absent, `defaultHeightM`. */
  apartmentHeightM?: number;
  /** Shares of the roof shapes where none is mapped; empty keeps the generator's own. */
  roofShapes: Partial<Record<RuleRoof, number>>;
  /** The same for blocks of flats and other large buildings; absent, `roofShapes`. */
  apartmentRoofShapes?: Partial<Record<RuleRoof, number>>;
  /** Degrees; 0 keeps the generator's own. */
  roofPitchDeg: number;
  /** An empty list keeps the generator's own colours. */
  roofColours: RuleColour[];
  /** For flat roofs; absent, they take `roofColours`; empty keeps the generator's own. */
  flatRoofColours?: RuleColour[];
  wallColours: RuleColour[];
  /** Why a rule is as it is, where an edit said so (contract 9). Not drawn, and no part of `version`. */
  reasons?: Partial<Record<RuleName, RuleReason>>;
  /** Rules that a visitor changed (contract 11, docs/building-types.md): they win over a building's
   * type. Worked out against the region's own set (src/earth/rules `withChanged`), never written down. */
  changed?: RuleName[];
  /** `none` draws no types (contract 11): for the picture before, and for comparing. */
  types?: 'none';
}

/** The fields of `Rules` that say how buildings are drawn (contract 9). */
export type RuleName =
  | 'defaultHeightM'
  | 'apartmentHeightM'
  | 'roofShapes'
  | 'apartmentRoofShapes'
  | 'roofPitchDeg'
  | 'roofColours'
  | 'flatRoofColours'
  | 'wallColours';

export interface RuleReason {
  why?: string;
  /** Where it is known from, or the word `estimate`. */
  evidence?: string;
}

/** A change of some rules (contract 9); src/earth/rules `applyEdit` makes it, `validateEdit` reads one
 * from outside. What it does not name stays as it is drawn, so edits of different fields give the same
 * in either order. */
export interface RuleEdit extends RuleReason {
  /** New values, each in place of the whole old one. An empty list or mix is the generator's own. */
  set?: Partial<Pick<Rules, RuleName>>;
  /** Fields that go back to the map or, where it says nothing, the generator. */
  clear?: RuleName[];
}

/** One mesh of a built tile, in the tile's frame, y up: `positions` are x east, y up, z south. */
export interface TileMesh {
  /** The page's name for how it is drawn (`walls`, `roofs`, `glass`, `trees`). */
  material: string;
  positions: Float32Array;
  normals: Float32Array;
  /** One `r, g, b` a vertex, 0 to 255; absent where the material has one colour. */
  colours?: Uint8Array;
  index: Uint32Array;
  /** For a click: `owner[i]` is the place in `TileBuilt.ids` of the building that triangle `i`
   * belongs to. Absent on meshes that are of no building. */
  owner?: Uint32Array;
  /** Further values a vertex that the material's shader reads (the facades' windows), by the
   * attribute's name. The loader hands them through; their buffers are in `transfer`. */
  attributes?: Record<string, TileAttribute>;
}

/** One further vertex attribute of a mesh (contract 2). */
export interface TileAttribute {
  array: Float32Array | Uint8Array | Uint16Array | Int16Array;
  /** Numbers a vertex. */
  itemSize: number;
  /** Whether whole numbers stand for 0 to 1 (or -1 to 1). */
  normalized?: boolean;
}

/** A tile as built. All its typed arrays are in `transfer`. */
export interface TileBuilt {
  tile: TileId;
  frame: TileFrame;
  /** `Rules.version` it was built with. */
  rules: string;
  meshes: TileMesh[];
  /** The source ids of the buildings drawn, in a fixed order for the tile. */
  ids: string[];
  /** For each of `ids`, a hash of how it was drawn: equal hashes, the same picture. */
  drawn: Uint32Array;
  /** What the tile holds in memory, bytes of all its arrays. */
  bytes: number;
  transfer: ArrayBuffer[];
  /** The level it was built at (contract 3); absent means `town`. */
  detail?: Detail;
}

/** How much of each building is built (contract 3). `town`, where nothing is said: walls, roofs,
 * windows, doors and what stands on the roofs. `full` adds what is seen only from near
 * (balconies). `light`, for a phone or a far tile: walls, roofs and a band of windows a storey. It
 * is the view's and the device's matter, so it is no part of the rules. */
export type Detail = 'full' | 'town' | 'light';

export interface BuildOptions {
  detail?: Detail;
}

/** Builds a tile's meshes. Pure: the same features and rules give the same bytes. It runs in a
 * worker (`build.worker.ts`), which speaks `BuildRequest` and `BuildReply`. */
export type BuildTile = (features: TileFeatures, rules: Rules, options?: BuildOptions) => TileBuilt;

/** To the build worker. `cancel` asks it to drop a job it has not finished; a reply to a cancelled
 * job may still come and is to be thrown away. */
export type BuildRequest =
  | { type: 'build'; job: number; features: TileFeatures; rules: Rules; options?: BuildOptions }
  | { type: 'cancel'; job: number };

/** From the build worker. `built` comes with `built.transfer` as its transfer list. */
export type BuildReply =
  | { type: 'built'; job: number; built: TileBuilt; ms: number }
  | { type: 'failed'; job: number; error: string };

/** How many buildings are drawn otherwise in `after` than in `before` (the same tile). One that
 * came or went counts too. */
export function changedBetween(
  before: Pick<TileBuilt, 'ids' | 'drawn'>,
  after: Pick<TileBuilt, 'ids' | 'drawn'>,
): number {
  const was = new Map<string, number>();
  before.ids.forEach((id, i) => was.set(id, before.drawn[i]!));
  let changed = 0;
  after.ids.forEach((id, i) => {
    if (was.get(id) !== after.drawn[i]) changed++;
    was.delete(id);
  });
  return changed + was.size;
}

// ---------------------------------------------------------------------------------------------
// The loader's half.

/** What the loader is told of the view. */
export interface Camera {
  /** The point on the ground at the middle of the view, degrees. */
  lon: number;
  lat: number;
  /** The map's zoom there (Web Mercator, 512 px tiles), bearing clockwise from north and pitch
   * from straight down, degrees. */
  zoom: number;
  bearingDeg: number;
  pitchDeg: number;
  /** The view's size, CSS pixels. */
  widthPx: number;
  heightPx: number;
  /** Below this zoom no building is drawn and nothing need be loaded. */
  minZoom: number;
}

/** What changed since the last report. The page makes its GPU objects from `added` and `rebuilt`
 * and must free those of `rebuilt` (the old ones) and `dropped` at once: when the loader reports a
 * tile dropped, it counts that memory as given back. */
export interface StreamChange {
  added: TileBuilt[];
  /** Tiles built again after `setRules`; each replaces the tile of the same id. */
  rebuilt: TileBuilt[];
  dropped: TileId[];
  /** Buildings drawn otherwise by `rebuilt` than before (`changedBetween`, summed). */
  buildingsChanged: number;
  /** Tiles wanted for the view and not yet shown; 0 when the view is full. */
  pending: number;
  /** Tiles that could not be fetched or built, with the reason; they are tried again when the
   * view next asks for them. */
  failed: { tile: TileId; error: string }[];
}

export interface Stream {
  /** Decides what loads, in what order, and what is dropped. May be called every frame. `soon` is
   * where the camera will be in a moment, where the page can tell (contract 8): what will have
   * left the view by then need not be loaded. */
  setView(camera: Camera, soon?: Camera): void;
  /** Rebuilds the loaded tiles from the camera outwards, without fetching them again; tiles
   * loaded later are built with these rules. */
  setRules(rules: Rules): void;
  /** Called with each change, never inside `setView` or `setRules` themselves. */
  onChange: ((change: StreamChange) => void) | null;
  /** Ends workers and requests. Nothing is reported after it. */
  dispose(): void;
}

/** What the page gives the loader to work with. */
export interface StreamOptions {
  fetchTile: FetchTile;
  /** A quick first answer for a tile (contract 5): `TileFeatures.partial` set, from the tile's own
   * data alone. Where given, the loader may ask both at once, show the first answer as soon as it
   * comes (under `added`, at any level it likes) and replace it with the full one (under `rebuilt`,
   * adding nothing to `buildingsChanged`); a full answer that brings nothing more need not be
   * built again. */
  fetchTileFirst?: FetchTile;
  /** A new build worker (`build.worker.ts`); the loader decides how many and ends them. */
  newWorker: () => Worker;
  rules: Rules;
  /** The most the loaded tiles may hold, bytes (`TileBuilt.bytes`, summed). The page chooses it
   * by the device. */
  maxBytes: number;
  /** The level a tile is built at, by the distance on the ground from the middle of the view to
   * the tile's nearest point, metres (contract 3). Absent: every tile at `town`. When the answer
   * for a loaded tile changes, the loader builds it again and reports it under `rebuilt`; such a
   * rebuild adds nothing to `buildingsChanged`. */
  detailOf?: (distanceM: number) => Detail;
}

export type CreateStream = (options: StreamOptions) => Stream;
