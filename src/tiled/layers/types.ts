import type { Object3D, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from 'three';
import type { MapStyle } from '../../render/lighting';
import type { MapPalette } from '../../render/style';
import type { Element } from '../../render3d/style-looks';
import type { PlaceName } from '../place-names';
import type { TileDecoder } from '../tile-decoder';
import type { LayerGrid, LayerTile, LayerTileContent } from './tile';

// TASK-709: the tile's contract (grids, a tile's content, a decoded tile, the cache name) is the
// shared core's (layers/tile.ts, docs/decisions/2026-12-28-shared-basis.md cut 5); the build and
// view contracts below are Frankfurt's.
export { layerCacheName, type LayerGrid, type LayerTile, type LayerTileContent } from './tile';

/**
 * Tiled region, phase D (docs/decisions/2026-12-20-tiled-region.md): the 3D view's other kinds
 * (ground, water, trees, furniture, rail, the airside, roofs, labels) as layers. A layer is built
 * offline into tiles of its own (`build`) and drawn by the tiled 3D view from them (`view`); the
 * two halves meet only in the tile files, so the page never imports a builder. The grids:
 * layers/tile.ts `LayerGrid`.
 */

/** What a builder is given: the place opened, compiled and painted as the page's 3D view has it. */
export interface LayerBuildContext {
  place: string;
  /** The compiled city (network/compile), its drawn source (CityGeometry, with roundabout
   * islands), the painted city and the heights made once for the whole place. */
  compiled: import('../../network').CompiledCity;
  source: import('../../render/types').CityGeometry;
  painted: ReturnType<typeof import('../../render/road-paint').paintedCity>;
  heights: ReturnType<typeof import('../../render3d/heights').cityHeights>;
  /** The 3D grid's corner (world x, y = the scene's z) and size in near tiles. */
  origin: { x: number; y: number };
  cols: number;
  rows: number;
  tileM: number;
  farM: number;
  /** The palette the tiles are built in (the Model style's, phase D). */
  palette: MapPalette;
  /** Large regions, Stage 1: the run calls `prepareArea` with each shard's square before its
   * tiles (the global grid), so whole-place work may wait for it. */
  byArea?: boolean;
}

export interface LayerBuilder {
  name: string;
  grid: LayerGrid;
  /** Built only when asked for by name (bench/tiles-build-layers.ts `--layers`), and packed only
   * where built: a layer that stands in for another while it is tried (`vegetation-lite`). */
  optional?: boolean;
  /** The tiles' format, where a layer has had more than one: part of the build cache's key
   * (`layerCacheName`), so a new format is built again rather than taken from the cache under the
   * same builder version. Without it, the layer's cache key is as before. */
  format?: number;
  /** TASK-728: its meshes stored by steps to this many metres (geometry3d.ts `storedMesh`: the far
   * water, the terrain ground; a page before it cannot read them). */
  stepM?: number;
  /** Once a place, before its tiles (whole-place work to cut later). */
  prepare?(ctx: LayerBuildContext): void | Promise<void>;
  /** Large regions, Stage 1 (optional): before the tiles of another area than the last (on the
   * global grid, a shard's square, bench/tiles-build-layers.ts `--global`), for whole-place work
   * that can be built for that area alone and cut (the terrain ground). Every tile it is called
   * for lies in `area`. A builder without it does its whole-place work in `prepare`. */
  prepareArea?(
    ctx: LayerBuildContext,
    area: { minX: number; minY: number; maxX: number; maxY: number },
  ): void;
  /** Tile (i, j) of the layer's grid (500 m or 2 km), or null when it has nothing. */
  tile(ctx: LayerBuildContext, i: number, j: number): LayerTileContent | null;
}

/** The look a layer draws in (`src/tiled/look.ts` keeps it): the style's palette and light. */
export interface TiledLook {
  /** The style chosen (the Look page's in the app's interface). */
  style: MapStyle;
  palette: MapPalette;
  /** Towards the sun, world, normalised. */
  sunDirection: Vector3;
  /** TASK-577: the light drawn now (eased between presets, the Clock's each frame): its
   * artificial lights (lamps, windows, airfield lights) say how far the night has come. Absent
   * where a test makes a look of its own. */
  light?: import('../../render/lighting').SceneLight;
}

/** The ground's height under a point, world metres: the terrain's (layer `terrain-heights`) on a
 * place with terrain, 0 on a flat one. `version` grows whenever a height may have changed (a
 * heights tile came or went), so what was placed on the ground can be placed again. */
export interface TiledGround {
  at(x: number, z: number): number;
  readonly version: number;
}

/** What a layer's view is given once. `time.value` is the page's seconds (for water, wind). */
export interface LayerViewContext {
  scene: Scene;
  renderer: WebGLRenderer;
  camera: PerspectiveCamera;
  look: TiledLook;
  time: { value: number };
  ground: TiledGround;
  /** Sets what the drawn style marches for the plumes after the scene (style-pass.ts
   * `StylePass.plumes`; null for none). */
  setPlumes?(draw: import('../../render3d/style-pass').StylePass['plumes']): void;
  /** What draws over the finished frame, sharp (look.ts `overlay`: the labels). */
  overlay?: Object3D;
  /** Large regions: the region's place names (place-names.ts), for the labels. */
  placeNames?: () => Promise<readonly PlaceName[]>;
  /** TASK-578: a file of the tile host's (release.ts `TileSource.bytes`: the release's
   * `join.trains` files as `trains/...`, TASK-579 its `join.airport` files as `airport/...`), its
   * request in the page's one queue by `priority`. TASK-584: those two folders' files are read once
   * a session and kept (extensions.ts `SIDE_FILE_BYTES`), so a view may let go of what it decoded and
   * ask again. */
  files?: (path: string, priority?: () => number) => Promise<Uint8Array>;
  /** TASK-709: the page's tile decoder (tile-decoder.ts), for a view that decodes a tile's file
   * again (the raster ground's full classes); a view makes one of its own without. */
  decoder?: TileDecoder;
  /** TASK-578/579: tags an object the view adds to the scene itself with its part in the drawn
   * style (look.ts `tag`). */
  tag?: (object: Object3D, role: StyleRole) => void;
}

/** Per frame: the camera's target on the ground and its distance to it, and the simulation's
 * clock (seconds of the day of the latest snapshot; null before the first; TASK-577: outside the
 * car run's window, the day clock, so the signals and plumes run on). */
export interface LayerFrame {
  nowMs: number;
  target: Vector3;
  distance: number;
  simTimeS: number | null;
  /** The day's clock, seconds since local midnight, for what runs the whole day (trains, trams,
   * aircraft, the light): the car traffic's clock while that runs (07:00-10:00), else the page's
   * own (TASK-577, src/tiled/day-clock.ts: it moves every frame while playing, follows play, pause
   * and speed, and wraps at 24:00). Null or absent before the page knows the time. */
  dayTimeS?: number | null;
  /** The user holds the camera (a drag or turn, the controls' start to end): labels wait. */
  held?: boolean;
  /** TASK-710: a followed vehicle carries the camera and asks for the labels to be placed now
   * (render/follow.ts `FollowLabels`); meanwhile `held` holds them. */
  placeLabels?: boolean;
}

/** TASK-710: a vehicle a layer draws, as the view follows it: where the frame draws it, what it is
 * (TASK-711: its label's words, render/vehicle-describe.ts `VehicleWords`). */
export interface TiledVehicle {
  pose: import('../../render/follow').FollowPose;
  words: import('../../render/vehicle-describe').VehicleWords;
}

export interface LayerView {
  /** The objects of a decoded tile, placed in the world (the host adds, shows, hides and drops
   * them, and disposes their geometries). Tag each root with `userData.styleRole` (the drawn
   * styles' part: style-pass.ts `StyleParts`) and set its shadow flags as the scene does. */
  objects(tile: LayerTile): Object3D[];
  /** Once a frame, before drawing. */
  frame?(frame: LayerFrame): void;
  /** TASK-710: the layer's vehicle drawn nearest a screen point (CSS pixels) within `px`, or null. */
  pickVehicle?(
    x: number,
    y: number,
    px: number,
  ): { target: import('../../render/follow').FollowTarget; px: number } | null;
  /** TASK-710: one of the layer's vehicles as the last frame drew it; null while it is not drawn,
   * undefined once it has left the day's service (or is not the layer's). */
  vehicle?(target: import('../../render/follow').FollowTarget): TiledVehicle | null | undefined;
  dispose?(): void;
}

export interface LayerViewModule {
  name: string;
  grid: LayerGrid;
  /** A layer this one draws instead: where the tiles have both, the other is not read (`&trees=full`
   * reads the other and not this one: view3d.ts). */
  replaces?: string;
  /** TASK-589: a ground-grid layer wanted and shown at every level, the coarse levels' too, in view
   * or not (its tiles few and small: the airfields, layers/airfield). Its archive should open with
   * the coarse levels (pack-open.ts `archiveGroup`), or the view learns of its tiles only where a
   * pack's detailed levels opened. */
  everyLevel?: boolean;
  create(ctx: LayerViewContext): LayerView;
}

/** The drawn styles' role of an object (style-pass.ts `StyleParts.roots`). */
export type StyleRole = Element | 'station' | 'lot';
