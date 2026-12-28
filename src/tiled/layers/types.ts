import type {
  BufferGeometry,
  Object3D,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three';
import type { MapStyle } from '../../render/lighting';
import type { MapPalette } from '../../render/style';
import type { Element } from '../../render3d/style-looks';
import type { TiledArray } from '../format';
import type { MeshSource, PlainMesh } from '../geometry3d';
import type { PlaceName } from '../place-names';

/**
 * Tiled region, phase D (docs/decisions/2026-12-20-tiled-region.md): the 3D view's other kinds
 * (ground, water, trees, furniture, rail, the airside, roofs, labels) as layers. A layer is built
 * offline into tiles of its own (`build`) and drawn by the tiled 3D view from them (`view`); the
 * two halves meet only in the tile files, so the page never imports a builder.
 *
 * Grids (all on the 3D grid's corner, `3d-manifest.json` `origin`):
 * - `near`: 500 m tiles, keys `<i>_<j>`, wanted and shown as the near 3D tiles are (within 2 km of
 *   the target while the camera is within 5 km);
 * - `far`: 2 km tiles, keys `<c>-<r>`, wanted and shown as the far layer's tiles are (out to the
 *   horizon, hidden where every near tile under them is shown);
 * - `ground`: 2 km tiles, keys `<c>-<r>`, every one within reach wanted and shown, near tiles or
 *   not (the ground under everything).
 */
export type LayerGrid = 'near' | 'far' | 'ground';

/** What a layer's tile holds: meshes (welded and quantised as the 3D tiles' are, positions from
 * the tile's corner), instance arrays (as given: Float32 or smaller, the layer's own layout) and a
 * JSON value of its own (labels' text, a lamp's kind, ...). */
export interface LayerTileContent {
  meshes?: Record<string, BufferGeometry | MeshSource>;
  instances?: Record<string, Record<string, { array: TiledArray; itemSize: number }>>;
  extra?: unknown;
}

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

/** A layer's name in the build cache's key: with its tiles' format when it declares one. */
export const layerCacheName = (builder: { name: string; format?: number }) =>
  builder.format ? `${builder.name}@${builder.format}` : builder.name;

/** A layer tile as the page decodes it. */
export interface LayerTile {
  layer: string;
  /** `<i>_<j>` (near) or `<c>-<r>` (far, ground). */
  key: string;
  /** Its corner, world x and z: add it to its meshes' positions (place the meshes there). */
  origin: { x: number; z: number };
  /** Its side, metres, from its layer's manifest (set by the page; 500 or 2,000 on a place's own
   * grid, the global grid's L0 or L1 side in a release, src/tiled/grid.ts). */
  tileM?: number;
  meshes: Record<string, PlainMesh>;
  instances: Record<string, Record<string, { array: TiledArray; itemSize: number }>>;
  extra: unknown;
  /** The box of its meshes, world metres, y up (absent without meshes). */
  box?: { min: [number, number, number]; max: [number, number, number] };
  /** The tile's file as fetched (gzip), set by the page for the raster ground (`ground/raster-view.ts`),
   * which keeps it to make its full textures anew. */
  gz?: Uint8Array;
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
   * a session and kept (release.ts `SIDE_FILE_BYTES`), so a view may let go of what it decoded and
   * ask again. */
  files?: (path: string, priority?: () => number) => Promise<Uint8Array>;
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
