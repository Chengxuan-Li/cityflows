import {
  Box3,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  DoubleSide,
  Frustum,
  InstancedBufferAttribute,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  LinearMipmapLinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshDepthMaterial,
  MeshLambertMaterial,
  Object3D,
  PerspectiveCamera,
  Scene,
  Sphere,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderer,
  type Material,
} from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import type { Vec2 } from '../geo/vec2';
import { punctualityColours } from '../render/debug-geometry';
import type { DemoCameraPose } from '../render/demo-camera';
import { mapPalettes, markingThemes, style } from '../render/style';
import { buildingMaterial } from '../render3d/context';
import { hasThemedWalls } from '../render3d/facade-style';
import {
  farBuildingMaterial,
  farDepthMaterial,
  farRoadMaterial,
  setFarFocus,
  type FarLayer,
} from '../render3d/far';
import { focusTilesUniforms, setFocusTiles } from '../render3d/focus-tiles';
import { flatOrder } from '../render3d/ground-depth';
import { paintUniforms, thinPaint } from '../render3d/markings';
import { reflect } from '../render3d/reflection';
import { VehicleDetailBatches, VehicleDetailView } from '../render3d/vehicle-detail';
import { vehicleModelIndex, VehicleModelSet } from '../render3d/vehicle-models';
import { surfaceTexture } from '../render3d/vegetation';
import { vehicleClasses } from '../schema/city';
import { lampColors } from '../render/lighting';
import { lightGridSteps, type LightGrid } from '../render3d/light-grid';
import { advance, type Steps } from '../render3d/steps';
import { createGlowOverlay, nightGlow } from './night-glow';
import { punctualityBand } from '../sim/debug-snapshot';
import type { TiledDemoCamera } from './demo';
import { placePuppets, pointOnLine, type CellDetail, type MapTile } from './detail';
import { carried, type FollowPose, type FollowTarget } from '../render/follow';
import { createCameraFollow } from './follow-camera';
import { MATERIAL_ATTRIBUTES, type MeshKind } from './geometry3d';
import type { DensityView, RoadHeightsView } from './layers/decks/view';
import type { LayerManifest } from './layers/format';
import type { LayerTile } from './layers/tile';
import { createGround } from './layers/terrain/view';
import type {
  LayerFrame,
  LayerView,
  LayerViewModule,
  StyleRole,
  TiledVehicle,
} from './layers/types';
import { layerViews } from './layers/views';
import { aircraftLabelAnchors } from './layers/aircraft/view';
import { sceneLabels } from './layers/labels/view';
import { trainLabelAnchors } from './layers/trains/view';
import { Occupancy } from '../render/labels';
import { Projector } from '../render3d/labels';
import type { VehicleDescription, VehicleLabelKind } from '../render/vehicle-describe';
import {
  VehicleLabelLayout,
  type PlacedVehicleLabel,
  type VehicleAnchor,
} from '../render/vehicle-labels';
import { createLook, type Look, type LookStyle } from './look';
import type { SnapshotMessage } from './protocol';
import { toBufferGeometry } from './three-adapter';
import { createBuildingPicker } from './building-pick';
import { atlasIndex, PaletteAtlas, type TilePalette } from './tile-palette';
import { createTileDecoder, type TileDecoder } from './tile-decoder';
import type { DecodeMs } from './tile-protocol';
import { carMatrix, createCarLines, placeCars, shareOnLine } from './cars';
import {
  distanceToSquare,
  farCovered,
  quantiles,
  tilesByPriority,
  type TileSquare,
} from './stream3d';
import { createCoarseView, type CoarseView } from './coarse-view';
import { createFrameScale, scaleMode } from './frame-scale';
import { createInstancePools, poolable, type PoolMember } from './instance-pool';
import { CLUMPS_LAYER } from './layers/clumps/pack';
import { GROUND_RASTER, groundMode } from './layers/ground/raster-format';
import { layerClass, priorityOf } from './release';
import type { TileSource } from './release';
import { createLoader, type Bounds } from './tiles';
import {
  distanceTo,
  focalPx,
  LEVEL_ERROR_M,
  LodBudget,
  LodState,
  screenErrorPx,
  type LodCamera,
} from './lod';

/**
 * Tiled region, phase C2: the tiled page's 3D view. It compiles nothing: the region's 3D tiles
 * (phase C1's build) stream from the tile host round the camera's target, the near tiles (500 m)
 * within 2 km nearest first and those in the view before the rest, the far layer's tiles (2 km)
 * out to the horizon wherever a near tile is not shown, four requests in flight, kept least
 * recently used first past a budget of geometry bytes. Each mesh is drawn with the app's material
 * for its kind. The traffic is the worker's snapshots, as the 2D view draws them: the coarse cars
 * as boxes along their roads' lines from the loaded map tiles, the activated cells' puppets on
 * their lanes. The demo camera is a marker with its footprint on the ground; the owner's camera
 * only watches, by hand or following the demo camera from behind and above.
 *
 * Phase D: the layers (layers/views.ts) stream with the tiles; everything draws in the Model
 * style's look (look.ts), each mesh as its part (`look.tag`) with the scene's shadow flags, a
 * tile joining once its programs are compiled. The near tiles' bridge piers are drawn, and the
 * cars stand on the raised roads' surfaces (layers/decks `road-heights`).
 *
 * On a place with terrain the ground's height comes from the `terrain-heights` layer
 * (layers/terrain): the camera's target stands on the ground as the app's `setView` puts it (eased
 * there as the heights come in), the cars, the demo camera's marks and the layers' things placed
 * in the page stand on it, a layer's tile waits for the heights under it, and the look's flat
 * plain is off (the app draws none round a place with terrain). A flat place is at 0 as before.
 */

interface Entry3d {
  bytes: number;
  raw: number;
  triangles: Record<string, number>;
  box?: { min: [number, number, number]; max: [number, number, number] };
}
interface Manifest3d {
  origin: { x: number; z: number };
  tileM: number;
  farM: number;
  grid: { cols: number; rows: number };
  near: Record<string, Entry3d>;
  far: Record<string, Entry3d>;
  /** The near and far tiles' lowest and highest y (absent in older manifests). */
  heightRange?: { near?: [number, number]; far?: [number, number] };
  /** TASK-584: a release's changes so far (release.ts), as `LayerManifest.version`. */
  version?: number;
}

interface Tile3d {
  key: string;
  far: boolean;
  /** A layer's tile (phase D): its layer; its key is `L:<layer>:<key>`. */
  layer?: string;
  meshes: Object3D[];
  /** Phase D: its programs in the look are compiled (it may join the scene). */
  ready: boolean;
  /** Geometry bytes (attributes and index, as decoded), gzipped bytes fetched, triangles. */
  bytes: number;
  gz: number;
  triangles: number;
  /** When its bytes arrived, it was decoded and its programs were ready (performance.now()). */
  arrived: number;
  decoded: number;
  readyAt: number;
  /** TASK-722: a near tile's building palette, its place in the atlas (tile-palette.ts). */
  palette?: TilePalette;
}

/** Without coarse levels (a place's folder, an older release): near tiles within this of the
 * target, while the camera is at most `NEAR_DISTANCE_M` from it (further off the far layer alone
 * shows); with them the levels go by screen-space error (lod.ts). far tiles out to this or 1.5 times the camera's
 * distance; the geometry kept at most, bytes; uploaded a frame at most, bytes. */
const NEAR_RADIUS_M = 2000;
const NEAR_DISTANCE_M = 5000;
/** Seen from higher up, the near tiles reach less far (the far layer's buildings beyond): the full
 * radius to this camera distance, then 400 m less a kilometre further off, down to the least. */
const NEAR_RADIUS_FULL_M = 2000;
const NEAR_RADIUS_LEAST_M = 1200;
const nearRadius = (distance: number) =>
  Math.max(NEAR_RADIUS_LEAST_M, NEAR_RADIUS_M - Math.max(0, distance - NEAR_RADIUS_FULL_M) * 0.4);
const FAR_REACH_M = 12_000;
/** TASK-577: how bright the far roads glow at night at full lamps (as the coarse roads). */
const FAR_ROADS_NIGHT = 0.25;
/** TASK-577: the light grid is made again at most this often after dark, ms, 1 ms a frame. */
const LIGHT_GRID_EVERY_MS = 1500;
const BUDGET_BYTES = 150e6;
/** The tiles no longer wanted kept past `BUDGET_BYTES`, bytes as the GPU holds them (hidden, not
 * drawn): a camera turning round one place turns back to them without fetching and building them
 * again (tiles.ts `createLoader`). With the wanted tiles alone over the budget (central Frankfurt's
 * some 300 MB), every tile turned out of view was dropped at once: turning ±40° there for a
 * minute fetched again 3.5 times what the view had loaded, and hid most of the near tier at each
 * turn's end. */
const KEEP_BYTES = 300e6;
/** Large regions: what each class of tiles may want at once, by the bytes their manifests give
 * (about what they decode to), nearest the target first: the near tiles and near layers, the
 * ground-grid layers, the far tiles and far layers. Lübeck's poses want under these (its old town
 * about 360 MB in all); on terrain a z14 ground tile decodes to some 13 MB, so the detailed ground
 * reaches a few kilometres and the coarse levels' ground fills beyond (coarse-view.ts); the raster
 * ground (some 7 MB a tile decoded) reaches farther, so its budget is the larger. */
const WANT_BYTES = { near: 300e6, ground: 300e6, far: 160e6 };
/** Near layers drawn only in the inner part of the near tier: where the far tier's error on screen
 * is over this share of the threshold (lod.ts; the near tier is where it is over 1). The walks and
 * parking (`ground-near`, a few metres wide) only at twice it; the trees at one and a half. */
const NEAR_LAYER_SHARE: Readonly<Record<string, number>> = {
  'ground-near': 2,
  // The trees one by one in the inner part; beyond, the far tier's tree clumps (layers/clumps,
  // which give way wherever the near trees are drawn).
  vegetation: 1.5,
  'vegetation-lite': 1.5,
};
/** Ground-grid layers too fine for the whole far tier (the railway's track, some 5 MB a tile
 * decoded, under a pixel wide past a few kilometres): only where the far tier's error on screen is
 * over this share of the threshold (lod.ts), about twice as far as the near tier reaches. */
const GROUND_NEAR_LAYERS: Readonly<Record<string, number>> = { rail: 0.5 };
const UPLOAD_BYTES = 6e6;
/** TASK-727: the longest a building mesh draws with the quick stand-in while its own program
 * compiles (`standIn`), ms: a compile that never ends (its program deleted) gives it back then. */
const STAND_IN_MS = 60_000;
/** Requests a loader keeps waiting in the source's queue (release.ts: at most 8 in flight in all,
 * by priority). TASK-737: enough that a layer's tiles round the view wait there together, so the
 * queue reads neighbours in one request (tiles.ts `Coalesce`; 16 left most of them apart). */
const IN_FLIGHT = 128;
/** The tiles wanted are worked out again (`want`, some 3 ms at Frankfurt's centre) at most this
 * often while the camera moves, and while it stands this often (tiles join and leave, a release's
 * manifests fill in), ms. */
const WANT_MOVING_MS = 100;
const WANT_STILL_MS = 250;
/** TASK-726: the car traffic, trains and airport's day (release.ts `Extension.afterView`) wait for
 * the view's own tiles (`viewState`: complete at two `want`s running), at most this long from the
 * first frame, ms (a camera that never stands). */
const EXTRAS_WAIT_MS = 30_000;
/** While the camera stands and no tile joins or leaves, only the cars move: the sun's shadow map
 * is drawn again every n frames, n a frame for each this many metres from the camera to its
 * target, at most `SHADOW_EVERY_MAX` (from 1.8 km a car's shadow lags it by a pixel or so, where
 * the map's texels are 1.6 m), every frame below the first step. */
const SHADOW_STEP_M = 600;
const SHADOW_EVERY_MAX = 4;
/** An instanced mesh of a tile (street furniture, roof props, shrubs, the rail's fittings) is not
 * drawn, nor its shadow, where even its nearest piece would be less than this many pixels across
 * (its shape's bounding sphere at its largest scale, from the nearest point of the mesh's bounds):
 * some 150 of central Frankfurt's 1,200 draws from its first view. */
const SUBPIXEL_PX = 1;
/** Out of the camera's view a tile is fetched only this near its target (turning about it finds
 * them in), metres: near tiles and layers, and the far and ground-grid ones. */
const OUT_OF_VIEW_NEAR_M = 600;
const OUT_OF_VIEW_FAR_M = 1500;
/** The ground on terrain (`&ground=`, raster-format.ts): the `ground` layer's mesh, or the raster
 * ground beyond `meshM` of the target where the release has it. */
const GROUND_MODE = groundMode();
const CAMERA = 0x1f4e9c;
const ACTIVATED = 0xc2185b;
/** The coarse cars' box (length, height, width) and the puppets' (a little larger), metres; their
 * floor above the flat ground (the road surfaces lie 0.05 to 0.3 m up). */
const CAR = [4.5, 1.5, 1.8] as const;
const PUPPET = [5, 1.8, 2.1] as const;
const LIFT_M = 0.12;
/** A car shorter than this on the screen is not placed (nor drawn), px. */
const CAR_MIN_PX = 0.5;
/** A car this far out of the view is still placed (its shadow may fall in it), metres. */
const CAR_MARGIN_M = 50;
/** The overlays' height above the ground. */
const OVERLAY_M = 0.6;
/** Following the demo camera: the owner's camera eases there with this time constant, ms. */
const FOLLOW_EASE_MS = 450;
/** The target's height eases to the ground's with this time constant as the heights come, ms. */
const GROUND_EASE_MS = 300;
const FOLLOW_PITCH_DEG = 38;

const palette = mapPalettes.light;
const bandColours = (lighten: number) =>
  [...punctualityColours, 0x8e8e93].map((hex) => {
    const c = new Color(hex).lerp(new Color(0xffffff), lighten);
    return [c.r, c.g, c.b] as const;
  });
const CAR_BANDS = bandColours(0.3);
const PUPPET_BANDS = bandColours(0);

export interface View3dStats {
  near: {
    shown: number;
    kept: number;
    wanted: number;
    gzMB: number;
    /** The wanted near tiles by state: not yet loaded, loaded but not in the scene (its programs
     * compiling, or waiting for its frame's upload), in the scene but held back (its square's
     * coarse level still shows), shown (`quick`: with the stand-in buildings); and those within
     * 700 m of the camera, and of those the ones not shown. */
    states: Record<
      'loading' | 'building' | 'gated' | 'shown' | 'quick' | 'close' | 'closeMissing',
      number
    >;
    /** The near tiles' waits from wanted to shown, ms, for those within 700 m of the camera and
     * the others (`fetchMedian`: until their bytes arrived). */
    waits: Record<'close' | 'far', { n: number; median: number; p95: number; fetchMedian: number }>;
  };
  far: { shown: number; kept: number; wanted: number; gzMB: number };
  requested: number;
  inFlight: number;
  evicted: number;
  geometryMB: number;
  budgetMB: number;
  triangles: number;
  calls: number;
  frameMs: { median: number; p95: number; frames: number };
  /** The tiles joined so far, their way from arrival into the scene (medians, and p95), ms. */
  joins: {
    tiles: number;
    decodeMs: number;
    prepareMs: number;
    prepareP95Ms: number;
    waitMs: number;
    allMs: number;
    allP95Ms: number;
    /** Near building meshes drawn with the quick program, waiting for the full one. */
    quick: number;
  };
  /** A tile's decode (TASK-709: in the page's decode workers, tile-decoder.ts), ms a tile: the
   * worker's gunzip and decode (`inline`: tiles decoded on the main thread, the pool's fallback),
   * then the main thread's GPU objects from what it handed back (one synchronous piece, `buildMs`,
   * its longest `buildMaxMs`); and the pool's state. */
  decode: {
    tiles: number;
    gunzipMs: number;
    decodeMs: number;
    buildMs: number;
    buildMaxMs: number;
    inline: number;
    /** The terrain's heights tiles (the ground's, not counted above): those decoded, ms a tile in
     * the worker, and how many on the main thread. */
    heights: { tiles: number; gunzipMs: number; decodeMs: number; inline: number };
    pool: ReturnType<TileDecoder['stats']>;
  };
  /** Phase D: each layer with a manifest, its tiles shown and kept, their gz MB, the GPU bytes of
   * those kept (geometry, and a view's textures), and the triangles its shown tiles draw. */
  layers: Record<
    string,
    { shown: number; kept: number; gzMB: number; geometryMB: number; triangles: number }
  >;
  /** Large regions: a release's packs (all zero for a place's folder). */
  packs: ReturnType<TileSource['stats']> | null;
  /** Large regions: the coarse tiles shown by zoom, kept, their geometry and the L2 tiles that give
   * way to the detailed levels. */
  coarse: ReturnType<CoarseView['stats']>;
  /** The levels by screen-space error (lod.ts): the threshold under the budget, px; the far squares
   * refined to the near tier; how far from the camera they reach, metres. */
  lod: {
    tauPx: number;
    nearTauPx: number;
    nearSquares: number;
    nearReachM: number;
    load: { near: number; ground: number; far: number };
  };
  /** The ground: whether the place has terrain (null: not known yet), the heights' version, and
   * the ground's height under the target and whether its own heights tile gave it. */
  ground: { terrain: boolean | null; version: number; targetM: number; exact: boolean };
  cars: number;
  puppets: number;
  camera: { centre: Vec2; zoom: number; pitch: number; bearing: number };
  following: boolean;
  /** The GPU WebGL names (the panel suggests High performance on built-in graphics). */
  gpu: string | null;
  /** TASK-581: the weather drawn (weather.ts `stats`). */
  weather: ReturnType<Look['weather']['stats']>;
  /** TASK-726: the view's own tiles (the wanted ones in the camera's view, every layer) not yet
   * shown (not in the scene, or held back by its square's coarse level; a failed one counts as
   * done), and the packs in view not yet open (release.ts `viewPacks`). Both 0: the view is
   * complete. TASK-732: the view's tiles, those pending, and of those the ones whose bytes are in
   * (decoding, building or held back), by their class in the page's queue (release.ts
   * `layerClass`, an array by class). */
  view: {
    pending: number;
    packs: number;
    tiles: number;
    waiting: string[];
    classes: { tiles: number[]; pending: number[]; arrived: number[] };
  };
}

export interface Frame3d {
  snapshot: SnapshotMessage | null;
  /** TASK-577: the day clock (day-clock.ts) and whether the cars show (inside the car run's
   * window; outside it the roads are empty). */
  cars: boolean;
  dayTimeS: number;
  roadTile: readonly (MapTile | null)[];
  roadLine: ReadonlyMap<number, number>;
  /** TASK-738: changes whenever `roadTile` and `roadLine` do. */
  roadsVersion: number;
  details: ReadonlyMap<number, CellDetail>;
  demo: TiledDemoCamera | null;
  hulls: readonly (readonly Vec2[])[];
}

/** An instanced box whose capacity grows by doubling; `made` is told of each mesh made. */
function boxes(
  size: readonly [number, number, number],
  scene: Scene,
  made: (mesh: InstancedMesh) => void,
) {
  const geometry = new BoxGeometry(size[0], size[1], size[2]).translate(0, size[1] / 2, 0);
  const material = new MeshLambertMaterial();
  let mesh: InstancedMesh | null = null;
  let record = new Int32Array(0);
  return {
    /** Room for `n`; the matrices and the records to fill. */
    reserve(n: number) {
      if (!mesh || mesh.instanceMatrix.count < n) {
        let size = 1024;
        while (size < n) size *= 2;
        if (mesh) {
          scene.remove(mesh);
          mesh.dispose();
        }
        mesh = new InstancedMesh(geometry, material, size);
        mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(size * 3), 3);
        mesh.frustumCulled = false;
        made(mesh);
        scene.add(mesh);
        record = new Int32Array(size);
      }
      return { matrix: mesh.instanceMatrix.array as Float32Array, record };
    },
    /** The boxes shown or not (the near cars draw as models instead, `vehicleModels`). */
    show(visible: boolean) {
      if (mesh) mesh.visible = visible;
    },
    commit(n: number, colour: (k: number) => readonly [number, number, number]) {
      if (!mesh) return;
      const colours = mesh.instanceColor!.array as Float32Array;
      for (let k = 0; k < n; k++) colours.set(colour(k), 3 * k);
      mesh.count = n;
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, 16 * n);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.clearUpdateRanges();
      mesh.instanceColor!.addUpdateRange(0, 3 * n);
      mesh.instanceColor!.needsUpdate = true;
    },
  };
}

/**
 * The cars near the camera as the app draws them (render3d/vehicles.ts, TASK-533): its car models,
 * each car's picked by its id from Europe's mix, near models within the near depth, mid models
 * further, boxes beyond, chosen by the app's `VehicleDetailView` from the camera's scale; only
 * while the view is close enough for models (the app's `vehicleDetailZoom`), else none (the
 * page's boxes draw every car). Each car is given by its box's matrix (centred on the car, length
 * along x, unscaled: stream3d.ts `carMatrix`) and its colour.
 */
function vehicleModels(scene: Scene, made: (object: Object3D) => void) {
  const set = new VehicleModelSet();
  const view = new VehicleDetailView();
  // The template the far level draws with: a centred unit box, scaled by each car's matrix.
  const base = new InstancedMesh(
    new BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
    new MeshLambertMaterial(),
    0,
  );
  const batches = new VehicleDetailBatches(base, set, true, { value: 1 });
  scene.add(batches.group);
  made(batches.group);
  const car = vehicleClasses.indexOf('car');
  const size = new Matrix4().makeScale(CAR[0], CAR[1], CAR[2]);
  const matrix = new Matrix4();
  let colours = new InstancedBufferAttribute(new Float32Array(3 * 1024), 3);
  let models = new Uint8Array(1024);
  return {
    /** Whether models draw this frame (the camera close enough): `update` first. */
    update(camera: PerspectiveCamera, zoom: number, distance: number) {
      view.update(camera, zoom, distance);
      batches.group.visible = view.active;
      return view.active;
    },
    /** The cars of `sets` (each its matrices, ids and colours, `n` of them) drawn as models. */
    draw(
      sets: readonly {
        n: number;
        matrices: Float32Array;
        id: (k: number) => number;
        colour: (k: number) => readonly [number, number, number];
      }[],
    ) {
      let total = 0;
      for (const s of sets) total += s.n;
      if (colours.count < total) {
        let n = colours.count;
        while (n < total) n *= 2;
        colours = new InstancedBufferAttribute(new Float32Array(3 * n), 3);
        models = new Uint8Array(n);
      }
      let at = 0;
      for (const s of sets)
        for (let k = 0; k < s.n; k++, at++) {
          models[at] = vehicleModelIndex(car, s.id(k), 'eu');
          const [r, g, b] = s.colour(k);
          colours.setXYZ(at, r, g, b);
        }
      batches.reserve(total, (i) => models[i]!);
      // Meshes the batches made larger: shadows as the boxes', then the drawn style's depth.
      for (const child of batches.group.children)
        if (!child.castShadow) {
          child.castShadow = child.receiveShadow = true;
          made(child);
        }
      batches.clear();
      at = 0;
      for (const s of sets)
        for (let k = 0; k < s.n; k++, at++) {
          matrix.fromArray(s.matrices, 16 * k).multiply(size);
          batches.append(view, at, matrix, models[at]!, colours);
        }
      batches.flush();
    },
  };
}

/** Lines or triangles on the ground whose points change every frame. */
function dynamic<T extends Mesh | LineSegments>(object: T) {
  let array = new Float32Array(3 * 64);
  object.geometry.setAttribute('position', new BufferAttribute(array, 3));
  object.frustumCulled = false;
  return {
    object,
    set(points: readonly number[]) {
      if (points.length > array.length) {
        let size = array.length;
        while (size < points.length) size *= 2;
        array = new Float32Array(size);
        object.geometry.setAttribute('position', new BufferAttribute(array, 3));
      }
      array.set(points);
      object.geometry.getAttribute('position').needsUpdate = true;
      object.geometry.setDrawRange(0, points.length / 3);
    },
  };
}

export function createView3d(
  canvas: HTMLCanvasElement,
  sourceReady: Promise<TileSource>,
  options: {
    onOwnerInput: () => void;
    /** The page's tile decoder (tile-decoder.ts), shared by its views; one of its own without. */
    decoder?: TileDecoder;
  },
) {
  // TASK-709: the tiles' files are gunzipped and decoded in the page's decode workers (the near,
  // far and layer tiles here, the coarse levels in coarse-view.ts, the raster ground's full
  // classes in its view); the GPU objects are made here from what they hand back.
  const decoder = options.decoder ?? createTileDecoder();
  // With a stencil, as the scene's (the ground skips the lowered water by it).
  // The discrete GPU on a laptop with two, as the app's 3D view asks (render3d/scene.ts).
  const renderer = new WebGLRenderer({
    canvas,
    antialias: true,
    stencil: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  const gpuInfo = renderer.getContext().getExtension('WEBGL_debug_renderer_info');
  const gpu = gpuInfo
    ? String(renderer.getContext().getParameter(gpuInfo.UNMASKED_RENDERER_WEBGL))
    : null;
  // `&scale=`: a lower resolution, fixed or while the GPU is short of time (frame-scale.ts).
  const frameScale = createFrameScale(
    renderer,
    scaleMode(window.location.search),
    renderer.getPixelRatio(),
  );
  const scene = new Scene();
  const camera = new PerspectiveCamera(45, 1, 0.2, 50_000);
  const controls = new MapControls(camera, canvas);
  controls.minPolarAngle = (5 * Math.PI) / 180;
  controls.maxPolarAngle = (80 * Math.PI) / 180;
  /** TASK-582: how far the camera may tip toward the horizon at `distance` from its target, rad:
   * 80 degrees from the vertical as before, out to 88 for a camera within 150 m (from 600 m), so a
   * view from the street can look up at the clouds; still 2 degrees over the target, a few metres
   * up at 150 m. */
  const polarLimit = (distance: number) => {
    const k = Math.min(1, Math.max(0, (600 - distance) / 450));
    return ((80 + 8 * k * k * (3 - 2 * k)) * Math.PI) / 180;
  };
  controls.minDistance = 10;
  controls.maxDistance = 40_000;
  controls.zoomToCursor = true;
  controls.screenSpacePanning = false;
  controls.enableDamping = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // A drag or turn in progress: the labels are not placed meanwhile (labels.ts `setInteracting`).
  let held = false;
  /** TASK-711: the vehicle labels' layout, and whether something hides each labelled vehicle. */
  const vehicleLayout = new VehicleLabelLayout();
  const vehicleSight = new Map<string, { atMs: number; hidden: boolean }>();
  controls.addEventListener('start', () => (held = true));
  controls.addEventListener('end', () => (held = false));
  // TASK-710: the vehicle the camera follows (follow-camera.ts), the chase view, what the last
  // frame drew of it, and why the follow ended (read by `followState`).
  const follower = createCameraFollow(camera, controls);
  let riding: { target: FollowTarget; follow: boolean; chase: boolean } | null = null;
  let ridden: {
    name: string;
    detail: string | null;
    words: TiledVehicle['words'];
    speedMps: number;
  } | null = null;
  let rideEnded: 'gone' | 'panned' | null = null;
  /** A followed car's place at its last two snapshots, for its motion between them. */
  let carTrack: (FollowPose & { timeS: number })[] = [];
  /** Where the last frame drew the selected vehicle. */
  let drawnAt: FollowPose | null = null;
  const toCanvas = (p: FollowPose) => {
    const v = new Vector3(p.x, p.heightM, p.y).project(camera);
    return { x: ((v.x + 1) * canvas.clientWidth) / 2, y: ((1 - v.y) * canvas.clientHeight) / 2 };
  };
  /** The camera stops following ('panned': the vehicle stays watched; 'gone': it left). */
  const stopRide = (why: 'gone' | 'panned') => {
    if (why === 'gone') riding = null;
    else riding!.follow = false;
    rideEnded = why;
    controls.zoomToCursor = true;
  };
  /** A vehicle followed: the camera moves with it. */
  const carriedBy = () => !!riding?.follow;
  // The owner's own pan, turn or zoom ends the following.
  canvas.addEventListener('pointerdown', options.onOwnerInput);
  canvas.addEventListener('wheel', options.onOwnerInput, { passive: true });

  // The light, ground, sky and haze, and how a frame is drawn (look.ts): the Model style's, or
  // Standard's with `&look=standard`.
  const lookStyle: LookStyle =
    new URLSearchParams(window.location.search).get('look') === 'standard' ? 'standard' : 'model';
  const look = createLook(renderer, scene, camera, lookStyle);
  // Test builds: the scene and its look, for headless checks.
  if (import.meta.env.MODE === 'test')
    (window as unknown as { cityflowsTiled3d?: unknown }).cityflowsTiled3d = {
      renderer,
      scene,
      camera,
      look,
      tiles: () => inScene,
    };

  // Each kind's material, as the 3D view's (scene.ts addSurfaces, addPaint; context.ts; far.ts).
  const surfaces = new MeshLambertMaterial({ color: style.asphalt, side: DoubleSide });
  surfaces.map = surfaceTexture('asphalt');
  const markings = new MeshLambertMaterial({ color: 0xffffff, side: DoubleSide });
  markings.vertexColors = true;
  thinPaint(markings);
  const far: FarLayer = {
    buildings: new BufferGeometry(),
    roads: new BufferGeometry(),
    uniforms: {
      farFocus: { value: new Vector4() },
      farFadeM: { value: 1 },
      farGuess: { value: 0 },
      farFlatRoof: { value: new Color(palette.buildings.flatRoof) },
      farPitchedRoof: { value: new Color(palette.buildings.pitchedRoof) },
      ...focusTilesUniforms,
    },
    counts: { buildings: 0, ridges: 0, guessed: 0 },
  };
  /** Each kind's material, draw order, part in the drawn style (scene.ts styleParts: the far
   * buildings and roads as the buildings and roads, slabs and piers by their colour as decks) and
   * shadows (scene.ts addMesh, addSurfaces on flat ground, addPaint, addFarSteps, addPiers). */
  interface KindLook {
    material: Material;
    order: number;
    role: StyleRole;
    cast: boolean;
  }
  // TASK-722: the near tiles' building palettes, one texture (tile-palette.ts).
  const paletteAtlas = new PaletteAtlas();
  const materials: Partial<Record<MeshKind, KindLook>> = {
    surfaces: { material: surfaces, order: flatOrder.road, role: 'road', cast: true },
    slabs: {
      material: new MeshLambertMaterial({ color: 0x899b99, side: DoubleSide }),
      order: 0,
      role: 'deck',
      cast: true,
    },
    markings: { material: markings, order: flatOrder.markings, role: 'marking', cast: false },
    crossings: {
      material: new MeshLambertMaterial({
        color: markingThemes.de.colors.stop,
        side: DoubleSide,
      }),
      order: flatOrder.crossings,
      role: 'marking',
      cast: false,
    },
    detailedBuildings: {
      material: buildingMaterial(palette.buildings.window, paletteAtlas.uniform),
      order: 0,
      role: 'building',
      cast: true,
    },
    farBuildings: {
      material: farBuildingMaterial(far, palette.buildings.window, true),
      order: 0,
      role: 'building',
      cast: true,
    },
    farRoads: { material: farRoadMaterial(far), order: 0, role: 'road', cast: false },
  };
  // TASK-577: the buildings' lit windows (context.ts `setBuildingLights`) are compiled in from the
  // start and only their levels follow the light: switching LIT_WINDOWS at dusk compiled the
  // buildings' programs again (some 9 s under ANGLE's Direct3D 11). By day their glow is 0.
  const windowLights = [materials.detailedBuildings!, materials.farBuildings!].map(
    ({ material }) => {
      const m = material as MeshLambertMaterial;
      m.defines = { ...m.defines, LIT_WINDOWS: '' };
      return m.userData.lights as Record<'windowShare' | 'windowGlow', { value: number }>;
    },
  );
  /** TASK-735: the near buildings' material with the design themes' code (context.ts
   * `CF_THEMES`), for a tile with a themed wall, made for the first; its lights are the near
   * buildings'. Every other tile's program goes without that code (half its compile). */
  let themedBuildings: MeshLambertMaterial | null = null;
  function themedMaterial() {
    if (themedBuildings) return themedBuildings;
    const plain = materials.detailedBuildings!.material as MeshLambertMaterial;
    themedBuildings = buildingMaterial(palette.buildings.window, paletteAtlas.uniform, true);
    themedBuildings.defines = { ...plain.defines, CF_THEMES: '' };
    themedBuildings.userData.lights = plain.userData.lights;
    return themedBuildings;
  }
  // TASK-577: the glow over the light grid's settled land from far (night-glow.ts).
  const glowOverlay = createGlowOverlay();
  scene.add(glowOverlay.mesh);
  look.tag(glowOverlay.mesh, 'other');
  const farRoads = materials.farRoads!.material as MeshLambertMaterial;
  farRoads.emissive.setHex(lampColors.street);
  // The far buildings' shadows sink with them where a near tile is shown (far.ts).
  const farDepth = farDepthMaterial(far);
  /** Each kind's programs in the look, compiled once at the start (on the first frame with a
   * size) rather than when its first tile arrives: under ANGLE's Direct3D 11 the Model city's
   * building shader takes seconds to compile (some 9 s on the lab server), and every near tile
   * waits for it. A triangle of each kind, with the attributes its tiles carry. */
  let warmed = false;
  function warmUp() {
    warmed = true;
    const kinds = Object.entries(materials) as [MeshKind, KindLook][];
    const quick = materials.detailedBuildings && {
      ...materials.detailedBuildings,
      material: quickBuildings,
    };
    for (const [name, kind] of quick ? [['detailedBuildings', quick] as const, ...kinds] : kinds) {
      const geometry = new BufferGeometry();
      for (const [attribute, size] of Object.entries(MATERIAL_ATTRIBUTES[name]))
        geometry.setAttribute(attribute, new BufferAttribute(new Float32Array(3 * size), size));
      const mesh = new Mesh(geometry, kind.material);
      mesh.receiveShadow = true;
      mesh.castShadow = kind.cast;
      if (name === 'farBuildings') mesh.customDepthMaterial = farDepth;
      look.tag(mesh, kind.role);
      const done = () => {
        look.untag(mesh);
        geometry.dispose();
      };
      look.prepare([mesh]).then(done, done);
    }
    // TASK-583: and the night glow's, hidden by day: it compiled at the first dusk (a 40-60 ms
    // frame with the clock running).
    void look.prepare([glowOverlay.mesh]);
  }

  /**
   * Until the Model city's near building program is ready (its window grid and facade styles take
   * some 9 s to compile under ANGLE's Direct3D 11), the near tiles' buildings and the roofs layer's
   * guessed roofs draw with this one (`standIn`): the same shader with those parts' varyings held
   * constant, which the compiler drops (well under a second). Once their own program is ready
   * they take it back, so only the windows and facades appear. The main app's shaders are
   * untouched.
   */
  const quickBuildings = buildingMaterial(palette.buildings.window, paletteAtlas.uniform);
  quickBuildings.defines = { ...quickBuildings.defines, CF_QUICK_FACADES: '' };
  const buildingHook = quickBuildings.onBeforeCompile.bind(quickBuildings);
  quickBuildings.onBeforeCompile = (shader, renderer) => {
    buildingHook(shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace(
      'varying vec3 vWindowInfo;\n',
      'varying vec3 vWindowInfo;\n#ifdef CF_QUICK_FACADES\n#define vWindowInfo vec3(0.0)\n#endif\n',
    );
  };
  /** The meshes drawn with `quickBuildings` while their own program compiles, by that program
   * (its material and the attributes it reads), and the programs ready. */
  const waiting = new Map<string, Mesh[]>();
  const readyPrograms = new Set<string>();
  const quickMeshes = new Set<Mesh>();
  /** A building material's (context.ts `buildingMaterial`: the near tiles' detailed buildings, the
   * roofs layer's guessed roofs), not a far building's nor the quick one. */
  const heavy = (m: Material) =>
    m !== quickBuildings &&
    (m.userData as { lights?: { windowShare?: unknown } }).lights?.windowShare !== undefined &&
    !(m as MeshLambertMaterial).defines?.CF_FAR;
  /** Puts `quickBuildings` in for each of `objects`' building meshes whose own program is not
   * ready, and compiles that program in the background (once, from a stand-in sharing the mesh's
   * geometry); once it is ready every mesh waiting for it takes its own material back. */
  function standIn(objects: readonly Object3D[]) {
    for (const object of objects) {
      const mesh = object as Mesh;
      if (!mesh.isMesh || Array.isArray(mesh.material) || !heavy(mesh.material)) continue;
      const full = mesh.material;
      const key = `${full.uuid}:${Object.keys(mesh.geometry.attributes).sort().join(',')}`;
      if (readyPrograms.has(key)) continue;
      mesh.material = quickBuildings;
      quickMeshes.add(mesh);
      const list = waiting.get(key);
      if (list) {
        list.push(mesh);
        continue;
      }
      waiting.set(key, [mesh]);
      const stand = new Mesh(mesh.geometry, full);
      stand.castShadow = mesh.castShadow;
      stand.receiveShadow = mesh.receiveShadow;
      look.tag(stand, 'building');
      const swap = () => {
        look.untag(stand);
        readyPrograms.add(key);
        for (const m of waiting.get(key) ?? []) if (quickMeshes.delete(m)) m.material = full;
        waiting.delete(key);
      };
      // TASK-727: until that program is ready, not the tiles' 2 s (look.ts `PREPARE_MS`): under
      // ANGLE's Direct3D 11 the Model buildings' program takes 11 to 15 s to compile, and meshes
      // given it back at 2 s drew with it unready, which held the main thread till it was linked
      // (2 to 3 s at a time; the loads stood still meanwhile).
      look.prepare([stand], STAND_IN_MS).then(swap, swap);
    }
  }
  /**
   * The shadow map's depth material for instanced casters, with and without instance colours.
   * three's shadow pass draws every caster without its own with one shared depth material, whose
   * program depends on whether the mesh is instanced and has colours: a pass that goes back and
   * forth between plain and instanced meshes (the layers' tiles mix them) looks its program up
   * again at each change (some 100 times a frame at Frankfurt's centre, 1.5 ms). These are that
   * material's like (the default `MeshDepthMaterial`), each kept to one kind of mesh. Not for a
   * material whose shadow needs its own copy (an alpha-tested map, alpha to coverage).
   */
  const instancedDepth = [new MeshDepthMaterial(), new MeshDepthMaterial()] as const;
  function ownDepth(objects: readonly Object3D[]) {
    for (const object of objects)
      object.traverse((child) => {
        const mesh = child as InstancedMesh;
        if (!mesh.isInstancedMesh || mesh.customDepthMaterial || Array.isArray(mesh.material))
          return;
        const m = mesh.material as MeshLambertMaterial;
        if (m.alphaToCoverage || (m.alphaTest > 0 && (m.map || m.alphaMap)) || m.displacementMap)
          return;
        // By its colours when it is drawn (a light set gains them as it is recoloured); one set
        // on it later replaces it.
        Object.defineProperty(mesh, 'customDepthMaterial', {
          configurable: true,
          get: () => instancedDepth[mesh.instanceColor ? 1 : 0],
          set: (value: Material) =>
            Object.defineProperty(mesh, 'customDepthMaterial', { value, writable: true }),
        });
      });
  }
  /** Each instanced mesh's largest piece: its shape's bounding radius at its largest scale. */
  const pieceRadius = new WeakMap<InstancedMesh, number>();
  const bounds = new Sphere();
  /** Shows the tiles' instanced meshes whose pieces would draw a pixel or more (`SUBPIXEL_PX`), by
   * their default layer (the host and the views set their `visible`). */
  function cullSubpixel() {
    const height = renderer.getDrawingBufferSize(drawingSize).y;
    const pxPerRad = height / (2 * Math.tan((camera.fov * Math.PI) / 360));
    for (const tile of inScene.values())
      for (const root of tile.meshes)
        root.traverse((child) => {
          const mesh = child as InstancedMesh;
          if (!mesh.isInstancedMesh || !mesh.frustumCulled || !mesh.count) return;
          let radius = pieceRadius.get(mesh);
          if (radius === undefined) {
            const g = mesh.geometry;
            if (!g.boundingSphere) g.computeBoundingSphere();
            const m = mesh.instanceMatrix.array;
            let scale = 0;
            for (let i = 0; i < mesh.count; i++)
              for (let c = 0; c < 3; c++) {
                const k = 16 * i + 4 * c;
                scale = Math.max(scale, Math.hypot(m[k]!, m[k + 1]!, m[k + 2]!));
              }
            pieceRadius.set(mesh, (radius = g.boundingSphere!.radius * scale));
          }
          if (!mesh.boundingSphere) mesh.computeBoundingSphere();
          bounds.copy(mesh.boundingSphere!).applyMatrix4(mesh.matrixWorld);
          const d = Math.max(
            camera.near,
            camera.position.distanceTo(bounds.center) - bounds.radius,
          );
          const small = (2 * radius * pxPerRad) / d < SUBPIXEL_PX;
          if (small) tiny.add(mesh);
          else tiny.delete(mesh);
          // The pools draw the others (`pooled`).
          if (!isPooled(mesh)) {
            if (small) mesh.layers.disable(0);
            else mesh.layers.enable(0);
          }
        });
  }
  const drawingSize = new Vector2();
  /** The tiles' instanced meshes too small to draw (`cullSubpixel`). */
  const tiny = new WeakSet<InstancedMesh>();

  /** The tiles' instanced things drawn across tiles, a mesh a kind (instance-pool.ts). */
  const pools = createInstancePools({
    parent: scene,
    made(pool, from) {
      look.tag(pool, look.roleOf(from));
      ownDepth([pool]);
    },
    dropped: (pool) => look.untag(pool),
  });
  const poolableOf = new WeakMap<InstancedMesh, boolean>();
  const isPooled = (mesh: InstancedMesh) => {
    let on = poolableOf.get(mesh);
    if (on === undefined) poolableOf.set(mesh, (on = poolable(mesh)));
    return on;
  };
  /** The pools' members this frame: the poolable instanced meshes of the tiles in the scene. */
  function* poolMembers(): Generator<PoolMember> {
    for (const tile of inScene.values())
      for (const root of tile.meshes) {
        if (!root.parent || root.parent === look.overlay) continue;
        const found: InstancedMesh[] = [];
        root.traverseVisible((child) => {
          const mesh = child as InstancedMesh;
          if (mesh.isInstancedMesh && isPooled(mesh)) found.push(mesh);
        });
        for (const mesh of found) yield { mesh, drawn: !tiny.has(mesh) };
      }
  }
  // The bridge piers (scene.ts addPiers).
  const pierMaterial = new MeshLambertMaterial({ color: 0x95a29c });

  let manifest: Manifest3d | null = null;
  /** Each tile's square by its key, and the bytes its manifest gives (`raw`: about what it
   * decodes to), for the budgets of `want`. */
  let nearSquareOf = new Map<string, TileSquare>(),
    farSquareOf = new Map<string, TileSquare>();
  const layerSquareOf = new Map<string, TileSquare>();
  const rawOf = (key: string): number => {
    if (key.startsWith('n:')) return manifest?.near[key.slice(2)]?.raw ?? 0;
    if (key.startsWith('f:')) return manifest?.far[key.slice(2)]?.raw ?? 0;
    const at = key.indexOf(':', 2);
    const m = layers.get(key.slice(2, at))?.manifest;
    return m?.tiles[key.slice(at + 1)]?.raw ?? 0;
  };
  let nearSquares: TileSquare[] = [];
  let farSquares: TileSquare[] = [];
  const boxOf = new Map<string, Box3>();
  let error: string | null = null;
  const decode = { tiles: 0, gunzipMs: 0, decodeMs: 0, buildMs: 0, buildMaxMs: 0, inline: 0 };
  /** The terrain's heights tiles, decoded for the ground (layers/terrain/view.ts). */
  const heightsDecode = { tiles: 0, gunzipMs: 0, decodeMs: 0, inline: 0 };
  const decoded = (ms: DecodeMs, inline: boolean, buildMs: number) => {
    decode.tiles++;
    decode.gunzipMs += ms.gunzip;
    decode.decodeMs += ms.decode;
    if (inline) decode.inline++;
    decode.buildMs += buildMs;
    decode.buildMaxMs = Math.max(decode.buildMaxMs, buildMs);
  };
  /** Each tile's way into the scene, ms: decoding, its programs' preparation, waiting to join,
   * and in all (from its bytes' arrival). */
  const joins: [number, number, number, number][] = [];
  let evicted = 0;

  // The tiles' files: a place's folder, or a release whose manifests fill in as its packs open
  // round the camera (release.ts); the squares and boxes are made again as they do.
  let source: TileSource | null = null;
  /** The near and far tiles' squares and boxes, from the manifest as it stands. */
  /** The 3D manifest's version when last indexed (TASK-584). */
  let indexed3d: number | undefined;
  function index3d(m: Manifest3d) {
    indexed3d = m.version;
    const square = (prefix: string, key: string, sizeM: number, sep: string) => {
      const [c, r] = key.split(sep).map(Number) as [number, number];
      const minX = m.origin.x + c * sizeM,
        minZ = m.origin.z + r * sizeM;
      return { key: prefix + key, minX, minZ, maxX: minX + sizeM, maxZ: minZ + sizeM };
    };
    nearSquares = Object.keys(m.near).map((k) => square('n:', k, m.tileM, '_'));
    farSquares = Object.keys(m.far).map((k) => square('f:', k, m.farM, '-'));
    nearSquareOf = new Map(nearSquares.map((s) => [s.key, s]));
    farSquareOf = new Map(farSquares.map((s) => [s.key, s]));
    for (const [prefix, entries] of [
      ['n:', m.near],
      ['f:', m.far],
    ] as const)
      for (const [key, entry] of Object.entries(entries))
        if (entry.box && !boxOf.has(prefix + key))
          boxOf.set(
            prefix + key,
            new Box3(new Vector3(...entry.box.min), new Vector3(...entry.box.max)),
          );
  }
  void sourceReady
    .then((s) => {
      source = s;
      s.setInView(squareInView);
      // TASK-584: only the manifests that changed (each is indexed whole).
      s.onChange(() => {
        if (manifest && manifest.version !== indexed3d) index3d(manifest);
        for (const state of layers.values())
          if (state.manifest && state.manifest.version !== state.indexed) indexLayer(state);
        lastWanted = '';
      });
      return s.json<Manifest3d>('3d-manifest.json');
    })
    .then((m) => {
      if (!m) throw new Error('3d-manifest.json: none');
      manifest = m;
      index3d(m);
      // The far layer gives way, by tile, wherever a near tile is shown (the whole grid is the
      // focus's box; the fade is a metre).
      gridBox = {
        minX: m.origin.x,
        minY: m.origin.z,
        maxX: m.origin.x + m.grid.cols * m.tileM,
        maxY: m.origin.z + m.grid.rows * m.tileM,
      };
      setFarFocus(
        far,
        {
          ...gridBox,
          centre: { x: (gridBox.minX + gridBox.maxX) / 2, y: (gridBox.minY + gridBox.maxY) / 2 },
        },
        1,
      );
      maskDirty = true;
    })
    .catch((e: unknown) => (error = String(e)));
  let gridBox: Bounds | null = null;

  // The ground's height (layers/terrain): until a point's heights are in, the middle of the 3D
  // tiles' heights.
  // Its tiles decoded in the page's decode workers (the TASK-704 follow-up), counted apart from the
  // drawn tiles' (no GPU objects to build).
  const ground = createGround(
    sourceReady,
    () => {
      const range = manifest?.heightRange?.near ?? manifest?.heightRange?.far;
      return range ? (range[0] + range[1]) / 2 : null;
    },
    {
      decoder: {
        async decode(kind, bytes, options) {
          const got = await decoder.decode(kind, bytes, options);
          heightsDecode.tiles++;
          heightsDecode.gunzipMs += got.ms.gunzip;
          heightsDecode.decodeMs += got.ms.decode;
          if (got.inline) heightsDecode.inline++;
          return got;
        },
      },
    },
  );
  const groundOf = (x: number, z: number) => ground.at(x, z);

  // Large regions: a release's coarse levels (coarse-view.ts), and where the detailed ones show.
  const coarse = createCoarseView({
    scene,
    sourceReady,
    decoder,
    grid: () => source?.grid ?? null,
    tag: (o) => look.tag(o),
    untag: (o) => look.untag(o),
    prepare: (objects) => look.prepare(objects),
  });
  /** With coarse levels, the far and ground tiles are fetched only where the coarse quad tree
   * gives way to them (and reach no further), and show once the coarse tile has given way (its
   * detailed tiles all in: `detailReady`); without, as before. */
  const detailIn = (s: TileSquare) =>
    !coarse.active || coarse.detailWanted((s.minX + s.maxX) / 2, (s.minZ + s.maxZ) / 2);
  const detailShownIn = (s: TileSquare | undefined) =>
    !coarse.active || !s || coarse.detailAt((s.minX + s.maxX) / 2, (s.minZ + s.maxZ) / 2);
  /** The levels by screen-space error (lod.ts): the far tier's squares refined to the near tier,
   * and the threshold under the budget. */
  const farLod = new LodState();
  /** TASK-733: the ground squares the mesh ground draws in (the `lod` mode's share of the
   * threshold, raster-format.ts `MESH_GROUND_SHARE`), with the levels' hysteresis. */
  const meshLod = new LodState();
  /** The threshold for the coarse levels giving way to the far and ground tiles (under their
   * budgets) and for the far tier giving way to the near one (under the near budget). */
  const lodBudget = new LodBudget();
  const nearBudget = new LodBudget();
  /** Each class's wanted bytes against its budget, the last selection's. */
  const lodLoad = { near: 0, ground: 0, far: 0 };
  let nearReachM = 0;
  const lodCamera = (): LodCamera => ({
    x: camera.position.x,
    y: camera.position.y,
    z: camera.position.z,
    focalPx: focalPx(Math.max(1, canvas.clientHeight), camera.fov),
    groundY: controls.target.y,
  });
  /** Whether the detailed levels under a square (a coarse tile's) are in: each far tile and
   * ground tile wanted there is in the scene, its programs ready. */
  const detailReady = (sq: { minX: number; minY: number; maxX: number; maxY: number }) => {
    const m = manifest;
    if (!m) return false;
    const c0 = Math.floor((sq.minX + 1 - m.origin.x) / m.farM),
      c1 = Math.floor((sq.maxX - 1 - m.origin.x) / m.farM),
      r0 = Math.floor((sq.minY + 1 - m.origin.z) / m.farM),
      r1 = Math.floor((sq.maxY - 1 - m.origin.z) / m.farM);
    // A tile whose load failed does not hold the coarse tile (it is asked for again meanwhile).
    const isIn = (key: string) => !!inScene.get(key)?.ready || loader.failed(key);
    for (let c = c0; c <= c1; c++)
      for (let r = r0; r <= r1; r++) {
        const k = `${c}-${r}`;
        if (wantedFar.has(`f:${k}`) && !isIn(`f:${k}`)) return false;
        for (const name of ['ground', GROUND_RASTER, 'water-far']) {
          const key = `L:${name}:${k}`;
          if (!wantedLayers.has(key) || isIn(key)) continue;
          // The raster ground stands in for the mesh ground till it comes (as `stage` shows it
          // where that is not in): a square gave way only once its four mesh ground tiles were
          // in, some 11 MB mostly off the screen, its near tiles loaded seconds before.
          if (name === 'ground' && isIn(`L:${GROUND_RASTER}:${k}`)) continue;
          return false;
        }
      }
    return true;
  };

  // Phase D: the layers (layers/views.ts), each from its own manifest; one that has none is off.
  const layerTime = { value: 0 };
  interface LayerState {
    module: LayerViewModule;
    view: LayerView;
    manifest: LayerManifest | null;
    /** Its manifest's version when last indexed (TASK-584). */
    indexed?: number;
    squares: TileSquare[];
    /** Its squares to read: less those its stand-in has (`LayerViewModule.replaces`; a release
     * may have the stand-in in some packs only), none for a stand-in with `&trees=full`. */
    read: TileSquare[];
  }
  const layers = new Map<string, LayerState>();
  /** `&trees=full`: the layers as built before their stand-ins (`LayerViewModule.replaces`). */
  const fullLayers = new URLSearchParams(window.location.search).get('trees') === 'full';
  /** Each replaced layer's stand-in. */
  const replacedBy = new Map<string, LayerState>();
  for (const module of layerViews) {
    const state: LayerState = {
      module,
      view: module.create({
        scene,
        renderer,
        camera,
        look: look.state,
        time: layerTime,
        ground,
        setPlumes: look.setPlumes,
        overlay: look.overlay,
        placeNames: () => sourceReady.then((s) => s.placeNames()),
        files: (path, priority) => sourceReady.then((s) => s.bytes(path, priority)),
        decoder,
        tag: (o, role) => look.tag(o, role),
      }),
      manifest: null,
      squares: [],
      read: [],
    };
    layers.set(module.name, state);
    if (module.replaces) replacedBy.set(module.replaces, state);
    void sourceReady
      .then((s) => s.json<LayerManifest>(`layers/${module.name}/manifest.json`))
      .then((m) => {
        if (!m) return;
        state.manifest = m;
        indexLayer(state);
      })
      .catch((e: unknown) => (error = `layer ${module.name}: ${String(e)}`));
  }

  /** A layer's squares and boxes, from its manifest as it stands. */
  function indexLayer(state: LayerState) {
    const m = state.manifest!;
    state.indexed = m.version;
    const prefix = `L:${m.layer}:`;
    const sep = m.grid === 'near' ? '_' : '-';
    state.squares = Object.keys(m.tiles).map((key) => {
      const [c, r] = key.split(sep).map(Number) as [number, number];
      const minX = m.origin.x + c * m.tileM,
        minZ = m.origin.z + r * m.tileM;
      return { key: prefix + key, minX, minZ, maxX: minX + m.tileM, maxZ: minZ + m.tileM };
    });
    for (const s of state.squares) layerSquareOf.set(s.key, s);
    for (const [key, entry] of Object.entries(m.tiles))
      if (entry.box && !boxOf.has(prefix + key))
        boxOf.set(
          prefix + key,
          new Box3(new Vector3(...entry.box.min), new Vector3(...entry.box.max)),
        );
    // What it reads, and what the layer it stands in for reads.
    const replaced = state.module.replaces && layers.get(state.module.replaces);
    for (const other of replaced ? [state, replaced] : [state]) {
      const instead = fullLayers ? null : replacedBy.get(other.module.name)?.manifest;
      const at = `L:${other.module.name}:`.length;
      other.read =
        other.module.replaces && fullLayers
          ? []
          : instead
            ? other.squares.filter((s) => !(s.key.slice(at) in instead.tiles))
            : other.squares;
    }
  }

  /** A layer tile's square on the ground. */
  function layerSquare(m: LayerManifest, key: string) {
    const [c, r] = key.split(m.grid === 'near' ? '_' : '-').map(Number) as [number, number];
    const minX = m.origin.x + c * m.tileM,
      minZ = m.origin.z + r * m.tileM;
    return { minX, minZ, maxX: minX + m.tileM, maxZ: minZ + m.tileM };
  }

  /** Whether the raster ground draws: asked for, and the release has it. */
  const rasterGround = () => GROUND_MODE.mode !== 'mesh' && !!layers.get(GROUND_RASTER)?.manifest;
  /** The raster ground's tiles known (by `<c>-<r>`, as the mesh ground's). */
  const rasterTiles = () => layers.get(GROUND_RASTER)!.manifest!.tiles;
  /** Whether the mesh ground's tile `key` (`<c>-<r>`) is in the scene and wanted. */
  const meshGroundIn = (key: string) =>
    inScene.has(`L:ground:${key}`) && wantedLayers.has(`L:ground:${key}`);

  /** A layer tile's objects and their geometry bytes. */
  function layerTile(key: string, decoded: LayerTile, gz: number): Tile3d {
    const name = key.slice(2, key.indexOf(':', 2));
    const state = layers.get(name)!;
    decoded.tileM = state.manifest!.tileM;
    const objects = state.view.objects(decoded);
    // Its part in the drawn style, by its roots' `userData.styleRole`.
    for (const o of objects) look.tag(o);
    let bytes = 0;
    const seen = new Set<unknown>();
    for (const o of objects)
      o.traverse((child) => {
        const g = (child as Mesh).geometry as BufferGeometry | undefined;
        if (!g || seen.has(g)) return;
        seen.add(g);
        // A shape the layer's view keeps for every tile (layers/levels.ts shared) is not the tile's.
        if (!g.userData.shared) {
          for (const a of Object.values(g.attributes)) bytes += a.array.byteLength;
          if (g.index) bytes += g.index.array.byteLength;
        }
        const im = (child as InstancedMesh).instanceMatrix as BufferAttribute | undefined;
        if (im && !seen.has(im)) {
          seen.add(im);
          bytes += im.array.byteLength;
        }
      });
    let triangles = 0;
    for (const m of Object.values(decoded.meshes)) triangles += m.index.length / 3;
    // What a view keeps on the GPU beside its geometry (the raster ground's textures).
    for (const o of objects) bytes += (o.userData.gpuBytes as number | undefined) ?? 0;
    return {
      key,
      far: false,
      layer: name,
      meshes: objects,
      bytes,
      gz,
      triangles,
      ready: false,
      arrived: 0,
      decoded: 0,
      readyAt: 0,
    };
  }

  /** Tiles decoded and waiting to join the scene (`UPLOAD_BYTES` a frame), and those in it. */
  const pending: Tile3d[] = [];
  const inScene = new Map<string, Tile3d>();
  /** The near tiles shown: in the scene and wanted. */
  const shown = new Set<string>();
  /** Each wanted near tile's first frame wanted (ms), and each near tile's wait from then until
   * shown: [ms, its distance from the camera (m), ms until its bytes arrived]. */
  const nearWantedAt = new Map<string, number>();
  const nearWaits: [number, number, number][] = [];
  let maskDirty = true;
  /** TASK-738: changes whenever what the coarse levels and the traffic read of the view may have:
   * the camera moved or its canvas resized, a tile joined, showed, hid or left, a load failed,
   * the tiles wanted changed. A frame at the same version redoes none of their work. */
  let viewVersion = 0;

  const loader = createLoader<Tile3d>({
    cap: Infinity,
    capBytes: BUDGET_BYTES,
    keepBytes: KEEP_BYTES,
    maxInFlight: IN_FLIGHT,
    load: async (key, signal) => {
      const priority = () => priorityOfKey.get(key) ?? Infinity;
      if (key.startsWith('L:')) {
        const at = key.indexOf(':', 2);
        const name = key.slice(2, at),
          tileKey = key.slice(at + 1);
        const path = `layers/${name}/${tileKey}.bin.gz`;
        // On terrain its objects are made on the ground: the heights under it first.
        const [gz] = await Promise.all([
          source!.bytes(path, priority),
          ground.ready(layerSquare(layers.get(name)!.manifest!, tileKey)),
        ]);
        const t0 = performance.now();
        const gzLength = gz.byteLength;
        // The bytes are handed to the worker (never read here after); the raster ground keeps its
        // file to make its full textures anew (raster-view.ts), handed back with the tile.
        const {
          value,
          ms,
          gz: kept,
          inline,
        } = await decoder.decode('layer', gz, {
          priority,
          signal,
          keepGz: name === GROUND_RASTER,
        });
        if (kept) value.gz = kept;
        const t1 = performance.now();
        const tile = layerTile(key, value, gzLength);
        tile.arrived = t0;
        decoded(ms, inline, performance.now() - t1);
        return { value: tile, bytes: tile.bytes };
      }
      const isFar = key.startsWith('f:');
      const name = key.slice(2);
      const gz = await source!.bytes(`${isFar ? 'far' : '3d'}/${name}.bin.gz`, priority);
      const t0 = performance.now();
      const gzLength = gz.byteLength;
      const { value, ms, inline } = await decoder.decode(isFar ? 'far3d' : 'near3d', gz, {
        priority,
        signal,
      });
      const t1 = performance.now();
      const { meta, meshes, piers } = value;
      const tile: Tile3d = {
        key,
        far: isFar,
        meshes: [],
        bytes: 0,
        gz: gzLength,
        triangles: 0,
        ready: false,
        arrived: t0,
        decoded: 0,
        readyAt: 0,
      };
      if (value.palette) tile.palette = paletteAtlas.place(value.palette);
      const box = meta.box;
      for (const [name, plain] of Object.entries(meshes) as [
        MeshKind,
        (typeof meshes)[MeshKind],
      ][]) {
        const kind = materials[name];
        if (!kind || !plain) continue;
        // Its bounds from the tile's (no pass over the positions), from the tile's corner; the
        // far buildings' ridges rise in the shader (far.ts): a few metres more. The arrays leave
        // once uploaded (as the scene's far layer's; empty, their counts kept): the budget counts
        // them as the GPU holds them.
        // TASK-722: the buildings' colour index into the atlas.
        const geometry = toBufferGeometry(
          name === 'detailedBuildings' ? atlasIndex(plain, tile.palette) : plain,
          {
            ...(box && { bounds: { box, origin: meta.origin, pad: isFar ? 30 : 0 } }),
            release: true,
          },
        );
        for (const attribute of [...Object.values(geometry.attributes), geometry.index!])
          tile.bytes += attribute.array.byteLength;
        tile.triangles += plain.index.length / 3;
        const themed = name === 'detailedBuildings' && hasThemedWalls(plain.attributes.uv?.array);
        const mesh = new Mesh(geometry, themed ? themedMaterial() : kind.material);
        mesh.name = name;
        mesh.position.set(meta.origin.x, 0, meta.origin.z);
        mesh.renderOrder = kind.order;
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        mesh.raycast = () => {};
        mesh.receiveShadow = true;
        mesh.castShadow = kind.cast;
        if (name === 'farBuildings') mesh.customDepthMaterial = farDepth;
        // TASK-512: they show in the water (scene.ts: the buildings, slabs and piers).
        if (name === 'detailedBuildings' || name === 'slabs') reflect(mesh);
        look.tag(mesh, kind.role);
        tile.meshes.push(mesh);
      }
      // The bridge piers (scene.ts addPiers): x, z, height and base a pier.
      if (piers.length) {
        const count = piers.length / 4;
        const mesh = new InstancedMesh(new BoxGeometry(1.2, 1, 1.2), pierMaterial, count);
        const m = new Matrix4();
        for (let k = 0; k < count; k++) {
          const height = piers[4 * k + 2]!;
          m.makeScale(1, height, 1).setPosition(
            piers[4 * k]!,
            piers[4 * k + 3]! + height / 2,
            piers[4 * k + 1]!,
          );
          mesh.setMatrixAt(k, m);
        }
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.name = 'piers';
        mesh.raycast = () => {};
        reflect(mesh);
        look.tag(mesh, 'deck');
        tile.bytes += mesh.instanceMatrix.array.byteLength;
        tile.triangles += 12 * count;
        tile.meshes.push(mesh);
      }
      decoded(ms, inline, performance.now() - t1);
      return { value: tile, bytes: tile.bytes };
    },
    onLoad: (_, tile) => {
      pending.push(tile);
      tile.decoded = performance.now();
      ownDepth(tile.meshes);
      // Its programs in the look, compiled in the background before it joins (scene.ts prepare);
      // its buildings drawn plainer meanwhile where theirs take long.
      standIn(tile.meshes);
      const ready = () => {
        tile.ready = true;
        tile.readyAt = performance.now();
      };
      look.prepare(tile.meshes).then(ready, ready);
    },
    onEvict: (key, tile) => {
      evicted++;
      viewVersion++;
      for (const object of tile.meshes) quickMeshes.delete(object as Mesh);
      const at = pending.indexOf(tile);
      if (at >= 0) pending.splice(at, 1);
      for (const object of tile.meshes) {
        object.removeFromParent();
        look.untag(object);
        object.traverse((child) => {
          const geometry = (child as Mesh).geometry as BufferGeometry | undefined;
          if (!geometry?.userData.shared) geometry?.dispose();
          if (child instanceof InstancedMesh) child.dispose();
        });
      }
      if (tile.palette) paletteAtlas.remove(tile.palette);
      inScene.delete(key);
      if (shown.delete(key.slice(2))) maskDirty = true;
    },
    onError: (key, e) => {
      viewVersion++;
      error = `${key}: ${String(e)}`;
    },
  });

  // Traffic and the demo camera's marks. The cars cast shadows and draw as vehicles (scene.ts
  // applyCasters, styleParts).
  const vehicle = (mesh: InstancedMesh) => {
    mesh.castShadow = mesh.receiveShadow = true;
    ownDepth([mesh]);
    look.tag(mesh, 'vehicle');
  };
  const cars = boxes(CAR, scene, vehicle);
  const puppets = boxes(PUPPET, scene, vehicle);
  // Near the camera, the cars as the app's models (`vehicleModels`), in place of the boxes.
  const models = vehicleModels(scene, (object) => {
    if ((object as InstancedMesh).isInstancedMesh) ownDepth([object]);
    else look.tag(object, 'vehicle');
  });
  const marker = new Mesh(
    new ConeGeometry(0.5, 1.4, 4, 1)
      .rotateY(Math.PI / 4)
      .translate(0, -0.7, 0)
      .rotateX(-Math.PI / 2),
    new MeshLambertMaterial({ color: CAMERA, emissive: CAMERA, emissiveIntensity: 0.35 }),
  );
  marker.frustumCulled = false;
  const overlay = (colour: number, opacity: number) =>
    new MeshBasicMaterial({ color: colour, transparent: true, opacity, depthWrite: false });
  const cameraLines = dynamic(
    new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: CAMERA })),
  );
  const hullLines = dynamic(
    new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: ACTIVATED })),
  );
  const zoneFill = dynamic(new Mesh(new BufferGeometry(), overlay(CAMERA, 0.18)));
  const hullFill = dynamic(new Mesh(new BufferGeometry(), overlay(ACTIVATED, 0.12)));
  for (const o of [
    marker,
    cameraLines.object,
    hullLines.object,
    zoneFill.object,
    hullFill.object,
  ]) {
    // The marks keep their colours: not tinted as unlit surfaces are, drawn as `other`.
    for (const m of [(o as Mesh).material].flat()) m.userData.lit = true;
    look.tag(o, 'other');
    scene.add(o);
  }
  zoneFill.object.renderOrder = hullFill.object.renderOrder = 5;

  // The owner's view (scene.ts setView's maths): the target on the ground under the centre (a
  // stand-in height until its heights are in, then eased there: `settleTarget`).
  function setView(centre: Vec2, zoom: number, pitch = 55, bearing = 0) {
    viewSet = true;
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = damping;
    const { h, exact } = ground.sample(centre.x, centre.y);
    controls.target.set(centre.x, h, centre.y);
    camera.position.copy(poseFor(centre, zoom, pitch, bearing));
    camera.position.y += h;
    targetSettled = exact;
    controls.maxPolarAngle = polarLimit(camera.position.distanceTo(controls.target));
    controls.update();
  }
  let targetSettled = false;
  /** Eases the target (and the camera with it) to the ground's height under it, until its own
   * heights tile has given it. */
  function settleTarget(dt: number) {
    if (targetSettled) return;
    const t = controls.target;
    const { h, exact } = ground.sample(t.x, t.z);
    if (Math.abs(h - t.y) < 0.01) {
      camera.position.y += h - t.y;
      t.y = h;
      targetSettled = exact;
      return;
    }
    const dy = (h - t.y) * (1 - Math.exp(-dt / GROUND_EASE_MS));
    t.y += dy;
    camera.position.y += dy;
  }
  function poseFor(centre: Vec2, zoom: number, pitch: number, bearing: number) {
    const distance =
      Math.max(1, canvas.clientHeight) / (2 * Math.tan((camera.fov * Math.PI) / 360) * zoom);
    return distanceFor(centre, distance, pitch, bearing);
  }
  function distanceFor(centre: Vec2, distance: number, pitch: number, bearing: number) {
    const angle = (pitch * Math.PI) / 180,
      azimuth = (bearing * Math.PI) / 180;
    return new Vector3(
      centre.x + distance * Math.cos(angle) * Math.sin(azimuth),
      distance * Math.sin(angle),
      centre.y + distance * Math.cos(angle) * Math.cos(azimuth),
    );
  }
  function getView() {
    const offset = camera.position.clone().sub(controls.target);
    const length = offset.length();
    return {
      centre: { x: controls.target.x, y: controls.target.z },
      zoom:
        Math.max(1, canvas.clientHeight) / (2 * Math.tan((camera.fov * Math.PI) / 360) * length),
      pitch: (Math.asin(offset.y / length) * 180) / Math.PI,
      bearing: (Math.atan2(offset.x, offset.z) * 180) / Math.PI,
    };
  }
  let viewSet = false;
  let pendingView: [Vec2, number, number, number] | null = null;

  /** The owner's camera behind and above the demo camera, looking where it looks: its target where
   * the demo camera's axis meets the ground (at most 500 m ahead), eased there each frame. */
  function followTarget(pose: DemoCameraPose) {
    const rad = (pose.headingDeg * Math.PI) / 180;
    const ahead = Math.min(
      500,
      pose.heightM / Math.tan((Math.max(5, pose.pitchDeg) * Math.PI) / 180),
    );
    const centre = { x: pose.x + Math.sin(rad) * ahead, y: pose.y - Math.cos(rad) * ahead };
    const distance = Math.min(9000, Math.max(250, pose.heightM * 2 + 150));
    const h = ground.at(centre.x, centre.y);
    const position = distanceFor(centre, distance, FOLLOW_PITCH_DEG, -pose.headingDeg);
    position.y += h;
    return { target: new Vector3(centre.x, h, centre.y), position };
  }
  let followed = false;

  // Screen and ground: the demo camera's handles (demo.ts) are placed and dragged through these.
  const ndc = new Vector3();
  const toScreen = (p: Vec2): Vec2 => {
    ndc.set(p.x, ground.at(p.x, p.y), p.y).project(camera);
    if (ndc.z > 1) return { x: -9999, y: -9999 };
    return {
      x: ((ndc.x + 1) / 2) * canvas.clientWidth,
      y: ((1 - ndc.y) / 2) * canvas.clientHeight,
    };
  };
  const toWorld = (s: Vec2): Vec2 => {
    const ray = new Vector3(
      (s.x / Math.max(1, canvas.clientWidth)) * 2 - 1,
      1 - (s.y / Math.max(1, canvas.clientHeight)) * 2,
      0.5,
    )
      .unproject(camera)
      .sub(camera.position)
      .normalize();
    // Above the horizon: as far as 30 km along the ground in that direction. On terrain the
    // ground's height where the ray meets it, a few times over (from the target's).
    let h = ground.terrain ? controls.target.y : 0;
    let reach = 30_000;
    for (let k = 0; k < (ground.terrain ? 4 : 1); k++) {
      reach = ray.y < -1e-4 ? Math.min(30_000, (h - camera.position.y) / ray.y) : 30_000;
      if (reach <= 0) break;
      h = ground.at(camera.position.x + ray.x * reach, camera.position.z + ray.z * reach);
    }
    return { x: camera.position.x + ray.x * reach, y: camera.position.z + ray.z * reach };
  };

  const frustum = new Frustum();
  const projScreen = new Matrix4();
  let lastWanted = '';
  let wantedNear = new Set<string>();
  let wantedFar = new Set<string>();
  let wantedLayers = new Set<string>();
  /** TASK-726: the wanted tiles in the camera's view at the last `want`. */
  let wantedInView: string[] = [];
  /** TASK-726: the view's own tiles not yet shown (stats().view; `waiting`, a few of them). */
  function viewState() {
    const classes = {
      tiles: [0, 0, 0, 0, 0, 0],
      pending: [0, 0, 0, 0, 0, 0],
      arrived: [0, 0, 0, 0, 0, 0],
    };
    const waiting = wantedInView.filter((key) => {
      const cls = classOfKey.get(key) ?? 4;
      classes.tiles[cls]!++;
      const wait = waits(key);
      if (wait) classes.pending[cls]!++;
      if (wait && loader.has(key)) classes.arrived[cls]!++;
      return wait;
    });
    return {
      pending: waiting.length,
      packs: source?.viewPacks() ?? 0,
      tiles: wantedInView.length,
      waiting: waiting.slice(0, 8),
      classes,
    };
  }
  /** Whether a tile of the view is not yet shown. */
  function waits(key: string) {
    if (loader.failed(key)) return false;
    const tile = inScene.get(key);
    if (!tile?.ready) return true;
    const name = tile.layer;
    if (name && layers.get(name)?.module.everyLevel) return false;
    const sq = tile.far
      ? farSquareOf.get(key)
      : name
        ? layerSquareOf.get(key)
        : nearSquareOf.get(key);
    return !detailShownIn(sq);
  }
  /** TASK-726: the extensions' files let go (`EXTRAS_WAIT_MS`), and the wants in a row the view
   * was complete; the first frame's time. */
  let extrasOpened = false;
  let completeWants = 0;
  let firstFrameMs: number | null = null;
  /** Each wanted tile's place in the page's one request queue (release.ts `priorityOf`), and its
   * class there. */
  const priorityOfKey = new Map<string, number>();
  const classOfKey = new Map<string, number>();
  function updateFrustum() {
    projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projScreen);
  }
  /** Whether a square on the ground (its things up to a few hundred metres high) is in view. */
  const squareBox = new Box3();
  const squareInView = (s: { minX: number; minY: number; maxX: number; maxY: number }) => {
    const lo = ground.terrain ? controls.target.y - 600 : -50;
    squareBox.min.set(s.minX, lo, s.minY);
    squareBox.max.set(s.maxX, lo + 1500, s.maxY);
    return frustum.intersectsBox(squareBox);
  };
  function want() {
    if (!manifest) return;
    updateFrustum();
    const squareOf = (key: string) =>
      key.startsWith('n:')
        ? nearSquareOf.get(key)
        : key.startsWith('f:')
          ? farSquareOf.get(key)
          : layerSquareOf.get(key);
    // By its box, else (a tile without one) by its square on the ground.
    const inView = (key: string) => {
      const box = boxOf.get(key);
      if (box) return frustum.intersectsBox(box);
      const sq = squareOf(key);
      return !!sq && squareInView({ minX: sq.minX, minY: sq.minZ, maxX: sq.maxX, maxY: sq.maxZ });
    };
    const target = { x: controls.target.x, z: controls.target.z };
    const distance = camera.position.distanceTo(controls.target);
    const m = manifest;
    const perFar = m.farM / m.tileM;
    // The near tier where the far tier's error on screen is over the threshold (lod.ts), in the
    // squares the coarse levels give way to; a near layer's tile likewise, the near ground's
    // where it is over twice that.
    const cam = lodCamera();
    const tau = nearBudget.tauPx;
    const farRefined = new Map<string, number>();
    let reachNear = 0;
    /** The far square (`c`, `r`)'s error on screen when refined (0 when not). */
    const farError = (c: number, r: number) => {
      const key = `${c}-${r}`;
      let e = farRefined.get(key);
      if (e === undefined) {
        const sq = {
          key,
          minX: m.origin.x + c * m.farM,
          minZ: m.origin.z + r * m.farM,
          maxX: m.origin.x + (c + 1) * m.farM,
          maxZ: m.origin.z + (r + 1) * m.farM,
        };
        e = 0;
        if (detailIn(sq)) {
          const px = screenErrorPx(cam, sq, LEVEL_ERROR_M[14]!);
          if (farLod.refine(key, px, tau)) {
            e = px;
            reachNear = Math.max(reachNear, distanceTo(cam, sq) + m.farM);
          }
        }
        farRefined.set(key, e);
      }
      return e;
    };
    /** A square's far tier's error on screen, refined or not. */
    const farPx = (s: TileSquare) => screenErrorPx(cam, s, LEVEL_ERROR_M[14]!);
    /** A near-grid square's far square's error on screen when refined. */
    const nearError = (s: TileSquare) =>
      farError(
        Math.floor((s.minX + 1 - m.origin.x) / m.farM),
        Math.floor((s.minZ + 1 - m.origin.z) / m.farM),
      );
    const near = tilesByPriority(
      nearSquares.filter((s) => nearError(s) > 0),
      target,
      Infinity,
      inView,
    );
    wantedNear = new Set(near.map((k) => k.slice(2)));
    // A far tile whose near tiles are all shown has nothing to show.
    const farOpen = farSquares.filter((t) => {
      if (!detailIn(t)) return false;
      const [c, r] = t.key.slice(2).split('-').map(Number) as [number, number];
      return !farCovered(
        c,
        r,
        perFar,
        (k) => k in m.near,
        (k) => shown.has(k),
      );
    });
    const reach = coarse.active ? Infinity : Math.max(FAR_REACH_M, distance * 1.5);
    void NEAR_DISTANCE_M;
    void nearRadius;
    const farKeys = tilesByPriority(farOpen, target, reach, inView);
    wantedFar = new Set(farKeys);
    // The far tier's tree clumps (layers/clumps) under the near tiles too: the near trees are
    // drawn only in the near tier's inner part (`NEAR_LAYER_SHARE`) and once their tiles are in,
    // and the clumps give way where they are drawn (their mask), not where the near 3D tiles are.
    // Opened at the Taunus edge above Oberursel (0.3 px a metre), a far tile whose near tiles all
    // showed hid its clumps while the trees there were not wanted: bare ground over a block of
    // the woods (TASK-580).
    const clumpKeys = layers.get(CLUMPS_LAYER)?.manifest
      ? tilesByPriority(farSquares.filter(detailIn), target, reach, inView)
      : [];
    // The layers' tiles: a near layer's within the near tiles' reach (from its own tiles: a wood
    // has trees but no 3D near tile), a far one's where the far layer's are, the ground's every one
    // in reach. In view: by its own box, or as the far tile it goes with.
    const layerNear: [string, boolean][] = [],
      layerGround: [string, boolean][] = [],
      layerFar: [string, boolean][] = [];
    wantedLayers = new Set();
    for (const [name, state] of layers) {
      const m = state.manifest;
      if (!m) continue;
      const prefix = `L:${name}:`;
      if (m.grid === 'near') {
        const least = (NEAR_LAYER_SHARE[name] ?? 0) * tau;
        for (const key of tilesByPriority(
          state.read.filter((s) => nearError(s) > least),
          target,
          Infinity,
          inView,
        ))
          layerNear.push([key, inView(key) || inView(`n:${key.slice(prefix.length)}`)]);
      } else if (m.grid === 'far')
        for (const k of name === CLUMPS_LAYER ? clumpKeys : farKeys) {
          const key = k.slice(2);
          if (key in m.tiles) layerFar.push([prefix + key, inView(k)]);
        }
      else if (state.module.everyLevel) {
        // TASK-589: a layer drawn at every level (the airfields): each of its tiles in the region,
        // in view or not (a few, of a few tens of kB), the coarse levels shown or the detailed.
        for (const s of state.squares) layerGround.push([s.key, true]);
      } else {
        const radius = coarse.active ? Infinity : reach;
        // The mesh ground only near the target where the raster ground stands in beyond, and
        // where a pack has no raster tile.
        const raster = name === 'ground' && rasterGround() ? rasterTiles() : null;
        const least = GROUND_NEAR_LAYERS[name];
        const squares = state.squares.filter(
          (s) =>
            detailIn(s) &&
            (least === undefined || farPx(s) > least * tau) &&
            (!raster ||
              !(s.key.slice(9) in raster) ||
              (GROUND_MODE.mode === 'lod'
                ? meshLod.refine(s.key, nearError(s), GROUND_MODE.share * tau)
                : distanceToSquare(s, target.x, target.z) <= GROUND_MODE.meshM)),
        );
        for (const key of tilesByPriority(squares, target, radius, inView))
          layerGround.push([key, inView(key)]);
      }
    }
    // Within each class's budget, nearest first.
    /** The keys within `bytes`, nearest first, tier by tier (`tier`: lower first; 0 for all). */
    const budget = (keys: string[], bytes: number, tier?: (key: string) => number) => {
      const ranked = keys
        .map((key) => {
          const s = squareOf(key);
          const d = s ? distanceToSquare(s, target.x, target.z) : Infinity;
          return { key, d: d + (tier?.(key) ?? 0) * 1e9 };
        })
        .sort((a, b) => a.d - b.d);
      const kept = new Set<string>();
      let sum = 0;
      for (const { key } of ranked) {
        sum += rawOf(key);
        if (sum > bytes) break;
        kept.add(key);
      }
      return kept;
    };
    // Out of view, only near the target.
    const close = (key: string, seen: boolean, ringM: number) => {
      if (seen) return true;
      const sq = squareOf(key);
      return !!sq && distanceToSquare(sq, target.x, target.z) <= ringM;
    };
    near.splice(0, near.length, ...near.filter((k) => close(k, inView(k), OUT_OF_VIEW_NEAR_M)));
    farKeys.splice(
      0,
      farKeys.length,
      ...farKeys.filter((k) => close(k, inView(k), OUT_OF_VIEW_FAR_M)),
    );
    for (const [list, ring] of [
      [layerNear, OUT_OF_VIEW_NEAR_M],
      [layerGround, OUT_OF_VIEW_FAR_M],
      [layerFar, OUT_OF_VIEW_FAR_M],
    ] as const)
      list.splice(0, list.length, ...list.filter(([k, seen]) => close(k, seen, ring)));
    // Over a class's budget the threshold grows (coarser levels, far ones first) rather than the
    // farthest tiles being dropped; the budgets below then cut only while it catches up.
    const sum = (keys: Iterable<string>) => {
      let n = 0;
      for (const k of keys) n += rawOf(k);
      return n;
    };
    lodLoad.near = sum([...near, ...layerNear.map(([k]) => k)]) / WANT_BYTES.near;
    lodLoad.ground = sum(layerGround.map(([k]) => k)) / WANT_BYTES.ground;
    lodLoad.far = sum([...farKeys, ...layerFar.map(([k]) => k)]) / WANT_BYTES.far;
    nearBudget.update(lodLoad.near, 1);
    lodBudget.update(Math.max(lodLoad.ground, lodLoad.far), 1);
    farLod.commit();
    meshLod.commit();
    nearReachM = reachNear;
    const keptNear = budget([...near, ...layerNear.map(([k]) => k)], WANT_BYTES.near);
    // The ground itself first (the others' archives open later: they would push it out). And each
    // ground tile kept keeps its built density, which colours it (a few kB a tile: without it the
    // model city's lawns spread over the built-up land), and its water, past the budget: the
    // ground has a hole where the water lies, which shows the plain until the water's tile is in
    // (the Main at Frankfurt and the Rhine at Eltville from 0.2 px a metre, beige; some 1 MB a tile).
    // TASK-589: a layer drawn at every level before them all (a few tens of kB).
    const everyLevel = (k: string) =>
      !!layers.get(k.slice(2, k.indexOf(':', 2)))?.module.everyLevel;
    const keptGround = budget(
      layerGround.map(([k]) => k),
      WANT_BYTES.ground,
      (k) =>
        everyLevel(k)
          ? -1
          : k.startsWith('L:ground:') || k.startsWith(`L:${GROUND_RASTER}:`)
            ? 0
            : 1,
    );
    for (const [k] of layerGround) {
      const layer = ['L:water-far:', 'L:built-density:'].find((p) => k.startsWith(p));
      const square = layer && k.slice(layer.length);
      if (
        square &&
        (keptGround.has(`L:ground:${square}`) || keptGround.has(`L:${GROUND_RASTER}:${square}`))
      )
        keptGround.add(k);
    }
    const keptFar = budget([...farKeys, ...layerFar.map(([k]) => k)], WANT_BYTES.far);
    const keep = (k: string) => keptNear.has(k) || keptGround.has(k) || keptFar.has(k);
    near.splice(0, near.length, ...near.filter(keep));
    farKeys.splice(0, farKeys.length, ...farKeys.filter(keep));
    wantedNear = new Set(near.map((k) => k.slice(2)));
    wantedFar = new Set(farKeys);
    const now = performance.now();
    for (const k of near) if (!nearWantedAt.has(k)) nearWantedAt.set(k, now);
    for (const k of nearWantedAt.keys()) if (!wantedNear.has(k.slice(2))) nearWantedAt.delete(k);
    for (const list of [layerNear, layerGround, layerFar])
      list.splice(0, list.length, ...list.filter(([k]) => keep(k)));
    for (const list of [layerNear, layerGround, layerFar])
      for (const [key] of list) wantedLayers.add(key);
    // (A layer drawn at every level ranks as in view wherever it is: in the view only where it is.)
    wantedInView = [
      ...near.filter(inView),
      ...farKeys.filter(inView),
      ...[layerNear, layerGround, layerFar].flatMap((list) =>
        list.filter(([k, seen]) => seen && (!everyLevel(k) || inView(k))).map(([k]) => k),
      ),
    ];
    // One order for every request (release.ts `priorityOf`): nearest the camera first, each
    // class (the ground, the near tiles that make the city, the other near layers, the far and
    // ground-grid ones) after the one before by a handicap, out of view later. By the distance
    // from the camera, as the levels choose (lod.ts), less its height over the ground (the same
    // order; a square under the camera at 0, as the target's was): what is near and large on the
    // screen first. From the target, the foreground (the bottom of the screen) ranked with what
    // lay as far beyond the target (a strip under the horizon), and the near tiles closest to the
    // camera waited behind the ground round the target.
    const height = cam.y - cam.groundY;
    priorityOfKey.clear();
    classOfKey.clear();
    // TASK-726: a coarse tile gives way to the detailed levels (every tile under it, the near
    // buildings too) only once the far, raster ground and far water tiles under it are all in
    // (`detailReady`), those out of the camera's view too: where it is refined and has not, those
    // rank as in view, else they came after the whole view (at the street view the near buildings
    // showed 4 s later on a home link).
    const rank = (key: string, seen: boolean) => {
      let cls: number;
      let gate = key.startsWith('f:');
      if (key.startsWith('n:')) cls = layerClass('3d', 'near');
      else if (gate) cls = layerClass('far', 'far');
      else {
        const name = key.slice(2, key.indexOf(':', 2));
        cls = layerClass(name, layers.get(name)?.manifest?.grid ?? 'ground');
        gate = name === GROUND_RASTER || name === 'water-far';
        // TASK-726: the mesh ground with the raster ground's class where no raster tile stands in
        // for it (the coarse tile waits for it then: `detailReady`).
        if (name === 'ground' && !(rasterGround() && key.slice(9) in rasterTiles())) {
          cls = layerClass(GROUND_RASTER, 'ground');
          gate = true;
        }
      }
      classOfKey.set(key, cls);
      const sq = squareOf(key);
      const waitedFor = gate && !!sq && detailIn(sq) && !detailShownIn(sq);
      priorityOfKey.set(
        key,
        priorityOf(cls, seen || waitedFor, sq ? Math.max(0, distanceTo(cam, sq) - height) : 1e7),
      );
    };
    for (const k of near) rank(k, inView(k));
    for (const k of farKeys) rank(k, inView(k));
    for (const list of [layerNear, layerGround, layerFar])
      for (const [k, seen] of list) rank(k, seen);
    const order = [...priorityOfKey.keys()].sort(
      (a, b) => priorityOfKey.get(a)! - priorityOfKey.get(b)!,
    );
    const key = order.join();
    if (key !== lastWanted || loader.hasSkipped()) {
      viewVersion++;
      lastWanted = key;
      loader.want(order);
    }
    source?.reorder();
  }

  /** Joins decoded tiles whose programs are ready to the scene, a few MB a frame, in the order
   * they came, and shows the near tiles wanted. The labels layer's objects draw over the finished
   * frame (look.ts `overlay`). Whether what is shown changed. */
  function stage() {
    let added = 0;
    let changed = false;
    const show = (object: Object3D, on: boolean) => {
      if (object.visible !== on) changed = true;
      object.visible = on;
    };
    for (let k = 0; k < pending.length && added < UPLOAD_BYTES;) {
      const tile = pending[k]!;
      if (!tile.ready) {
        k++;
        continue;
      }
      pending.splice(k, 1);
      const parent =
        tile.layer === 'labels' || tile.layer === 'place-labels' ? look.overlay : scene;
      for (const mesh of tile.meshes) {
        parent.add(mesh);
        // A tile's objects stand still once built (their places set as they were made): their
        // world matrices once, then out of the scene's walk each frame (some 8 % of a frame at
        // Frankfurt's centre went to updateMatrixWorld). Not the labels, which follow the camera.
        if (parent === scene) {
          mesh.updateMatrixWorld(true);
          mesh.traverse((o) => {
            if (!o.children.length) o.matrixWorldAutoUpdate = false;
          });
        }
      }
      inScene.set(tile.key, tile);
      added += tile.bytes;
      if (joins.length < 4000) {
        const now = performance.now();
        joins.push([
          tile.decoded - tile.arrived,
          tile.readyAt - tile.decoded,
          now - tile.readyAt,
          now - tile.arrived,
        ]);
      }
    }
    for (const [key, tile] of inScene) {
      // A layer's tile shows while wanted (as the tile it goes with is); a raster ground tile not
      // where the mesh ground's own is in.
      if (tile.layer) {
        const on =
          wantedLayers.has(key) &&
          (!!layers.get(tile.layer)?.module.everyLevel || detailShownIn(layerSquareOf.get(key))) &&
          !(tile.layer === GROUND_RASTER && meshGroundIn(key.slice(GROUND_RASTER.length + 3)));
        for (const object of tile.meshes) show(object, on);
        continue;
      }
      // A far tile shows while wanted: in reach and not covered by the near tiles shown.
      if (tile.far) {
        const on = wantedFar.has(key) && detailShownIn(farSquareOf.get(key));
        for (const mesh of tile.meshes) show(mesh, on);
        continue;
      }
      const name = key.slice(2);
      const on = wantedNear.has(name) && detailShownIn(nearSquareOf.get(key));
      for (const mesh of tile.meshes) show(mesh, on);
      if (on !== shown.has(name)) {
        if (on) {
          shown.add(name);
          const at = nearWantedAt.get(key);
          const sq = nearSquareOf.get(key);
          if (at !== undefined && sq && nearWaits.length < 4000) {
            const now = performance.now();
            nearWaits.push([now - at, distanceTo(lodCamera(), sq), Math.max(0, tile.arrived - at)]);
          }
        } else shown.delete(name);
        maskDirty = true;
      }
    }
    if (maskDirty && manifest && gridBox) {
      maskDirty = false;
      changed = true;
      setFocusTiles(gridBox, manifest.grid.cols, manifest.grid.rows, (i, j) =>
        shown.has(`${i}_${j}`),
      );
    }
    return changed || added > 0;
  }

  // Phase D: the raised roads' heights (layers/decks), so the cars stand on decks and ramps; the
  // built density for the model city's lawns.
  const roadHeights = layers.get('road-heights')?.view as RoadHeightsView | undefined;
  const density = layers.get('built-density')?.view as DensityView | undefined;
  /** TASK-577: the Model pass's light grid (light-grid.ts: its night air and the warm bounce off
   * built-up ground) from the built density round the target, made again a few ms a frame
   * (steps.ts) whenever that changes after dark; the lamps' own pools are the street layer's. */
  let lightGridOf: { texture: unknown; version: number; atMs: number } | null = null;
  let lightGridJob: Steps<LightGrid | undefined> | null = null;
  let litGrid: LightGrid | undefined;
  function buildLightGrid() {
    const texture = density?.texture;
    if (texture && look.light.artificial > 0) {
      // Begun again at most every `LIGHT_GRID_EVERY_MS`: the density's window moves with the
      // target, and a grid begun anew each time it does never ended while the view moved.
      const now = performance.now();
      if (
        (lightGridOf?.texture !== texture || lightGridOf.version !== texture.version) &&
        (!lightGridOf || now - lightGridOf.atMs >= LIGHT_GRID_EVERY_MS)
      ) {
        lightGridOf = { texture, version: texture.version, atMs: now };
        const { data, width, height } = texture.image as {
          data: Uint8Array;
          width: number;
          height: number;
        };
        const [x0, z0, sx, sz] = density!.rect;
        const copy = data.slice();
        const built = (x: number, z: number) => {
          const i = Math.floor((x - x0) * sx * width),
            j = Math.floor((z - z0) * sz * height);
          return i < 0 || j < 0 || i >= width || j >= height ? 0 : copy[j * width + i]! / 255;
        };
        // Cells of 16 m at least: a 2,048 a side grid took some 0.3 s to blur and 16 MB to upload.
        lightGridJob = lightGridSteps(
          [],
          built,
          density!.rect,
          1.3,
          Math.max(16, 1 / (sx * width)),
        );
      }
    }
    if (!lightGridJob) return;
    const made = advance(lightGridJob, 1);
    if (!made) return;
    lightGridJob = null;
    litGrid?.dispose();
    litGrid = made.value;
    if (litGrid) {
      // Mipmapped: the detailed ground's glow from far reads it (night-glow.ts).
      litGrid.texture.generateMipmaps = true;
      litGrid.texture.minFilter = LinearMipmapLinearFilter;
    }
    look.setLights(litGrid);
    nightGlow.cfGlowGrid.value = litGrid?.texture ?? null;
    nightGlow.cfGlowRect.value.set(...(litGrid?.rect ?? [0, 0, 0, 0]));
  }
  const heightOf =
    roadHeights && ((road: number, share: number) => roadHeights.heightAt(road, share));

  let carCount = 0;
  let puppetCount = 0;
  /** TASK-590: the cars' places on their lines, and the puppets, kept for the snapshot's records. */
  const carLines = createCarLines();
  let puppetMemo: {
    records: object;
    details: ReadonlyMap<number, unknown>;
    placed: ReturnType<typeof placePuppets>;
  } | null = null;
  /** Whether a car at (x, z) may show: within `CAR_MARGIN_M` of the view's frustum at any height
   * from 600 m under the target to 900 m over it (a car off the screen may cast its shadow on it).
   * The others are not placed: on terrain each car's ground height is looked up, some 3 ms a
   * frame at Frankfurt's centre for the cars of all the map tiles loaded round it. */
  /** Nor is a car farther from the camera than this, metres (squared), where it would be under
   * `CAR_MIN_PX` long on the screen (set each frame by `drawTraffic`): zoomed out over the region
   * the cars of every map tile loaded were placed on the terrain each frame, some 40 ms of a 60 ms
   * frame at 0.015 px a metre, where a car is a twentieth of a pixel. */
  let carReach2 = Infinity;
  const carShows = (x: number, z: number) => {
    const dx = x - camera.position.x,
      dz = z - camera.position.z,
      dy = camera.position.y - controls.target.y;
    if (dx * dx + dz * dz + dy * dy > carReach2) return false;
    const lo = controls.target.y - 600,
      hi = controls.target.y + 900;
    for (const { normal: n, constant } of frustum.planes)
      if (n.x * x + n.z * z + constant + Math.max(n.y * lo, n.y * hi) < -CAR_MARGIN_M) return false;
    return true;
  };
  /** TASK-590: whether any car in a box (min x, min z, max x, max z) may show, by `carShows`'s
   * tests on the box's nearest point and its corners. */
  const carBoxShows = (box: Float64Array) => {
    const [x0, z0, x1, z1] = box as unknown as [number, number, number, number];
    const cx = camera.position.x,
      cz = camera.position.z;
    const dx = Math.max(x0 - cx, 0, cx - x1),
      dz = Math.max(z0 - cz, 0, cz - z1),
      dy = camera.position.y - controls.target.y;
    if (dx * dx + dz * dz + dy * dy > carReach2) return false;
    const lo = controls.target.y - 600,
      hi = controls.target.y + 900;
    for (const { normal: n, constant } of frustum.planes) {
      const most =
        Math.max(n.x * x0, n.x * x1) + Math.max(n.z * z0, n.z * z1) + Math.max(n.y * lo, n.y * hi);
      if (most + constant < -CAR_MARGIN_M) return false;
    }
    return true;
  };
  /** TASK-738: whether two snapshots hold the same records at the same time. */
  const sameSnapshot = (a: SnapshotMessage | null, b: SnapshotMessage | null) => {
    if (a === b) return true;
    if (!a || !b || a.timeS !== b.timeS || a.records.count !== b.records.count) return false;
    const n = a.records.count;
    const fields = ['id', 'road', 'along', 'next', 'cell', 'waiting', 'delayS'] as const;
    return fields.every((f) => {
      const x = a.records[f],
        y = b.records[f];
      // (By their bits: a float's NaN equals itself.)
      const wide = x.BYTES_PER_ELEMENT === 4;
      const u = wide ? new Int32Array(x.buffer, x.byteOffset, n) : x,
        v = wide ? new Int32Array(y.buffer, y.byteOffset, n) : y;
      for (let i = 0; i < n; i++) if (u[i] !== v[i]) return false;
      return true;
    });
  };
  /** TASK-738: what the traffic was last drawn from. */
  let trafficOf: {
    snapshot: SnapshotMessage | null;
    roadTile: Frame3d['roadTile'];
    roadsVersion: number;
    details: ReadonlyMap<number, CellDetail>;
    version: number;
  } | null = null;
  function drawTraffic(input: Frame3d) {
    const snap = input.cars ? input.snapshot : null;
    // The same snapshot (paused, or between two of them), cells, roads and view: drawn as it is
    // (a few ms a frame at the street with the uploads). The worker posts its snapshot ten times a
    // second while paused too, the same records in new arrays.
    const last = trafficOf;
    if (
      last &&
      sameSnapshot(last.snapshot, snap) &&
      last.roadTile === input.roadTile &&
      last.roadsVersion === input.roadsVersion &&
      last.version === viewVersion &&
      last.details.size === input.details.size &&
      [...input.details].every(([c, detail]) => last.details.get(c) === detail)
    ) {
      // (Compared once: the next frame finds it the same snapshot.)
      last.snapshot = snap;
      return;
    }
    trafficOf = {
      snapshot: snap,
      roadTile: input.roadTile,
      roadsVersion: input.roadsVersion,
      details: new Map(input.details),
      version: viewVersion,
    };
    carCount = puppetCount = 0;
    const distance = camera.position.distanceTo(controls.target);
    // The camera's scale at its target, px a metre, as the app's 3D view gives its cars.
    const zoom = canvas.clientHeight / (2 * Math.tan((camera.fov * Math.PI) / 360) * distance);
    const modelled = !!snap && models.update(camera, zoom, distance);
    cars.show(!modelled);
    puppets.show(!modelled);
    if (!snap) {
      cars.commit(0, () => CAR_BANDS[0]!);
      puppets.commit(0, () => PUPPET_BANDS[0]!);
      drawnCars = [];
      return;
    }
    const { records } = snap;
    // TASK-590: the puppets are the snapshot's (and the cells' loaded, a map made each frame):
    // placed again only when either changes, not every frame.
    const memo = puppetMemo;
    const same =
      !!memo &&
      memo.records === records &&
      memo.details.size === input.details.size &&
      [...input.details].every(([c, detail]) => memo.details.get(c) === detail);
    const placed = !input.details.size
      ? null
      : same
        ? memo.placed
        : placePuppets(input.details, records, snap.timeS);
    puppetMemo = placed && (same ? memo : { records, details: new Map(input.details), placed });
    let skip: Uint8Array | null = null;
    let puppetMatrices: Float32Array | null = null;
    if (placed) {
      skip = new Uint8Array(records.count);
      for (const i of placed.record) skip[i] = 1;
      const out = puppets.reserve(placed.count);
      puppetMatrices = out.matrix;
      for (let k = 0; k < placed.count; k++) {
        const a = placed.heading[k]!;
        // The puppet's place is its front; its body runs back along its heading.
        const half = PUPPET[0] / 2;
        const x = placed.x[k]! - Math.cos(a) * half,
          z = placed.y[k]! - Math.sin(a) * half;
        // On a raised road: its surface's height at the share of its line nearest the puppet.
        let y = LIFT_M + (ground.terrain ? ground.at(x, z) : 0);
        const road = records.road[placed.record[k]!]!;
        const tile = input.roadTile[road];
        if (roadHeights?.has(road) && tile) {
          const share = shareOnLine(
            tile.offsets,
            tile.xy,
            tile.cum,
            input.roadLine.get(road)!,
            x,
            z,
          );
          y += roadHeights.heightAt(road, share);
        }
        carMatrix(out.matrix, 16 * k, x, y, z, a);
      }
      puppetCount = placed.count;
      puppets.commit(
        placed.count,
        (k) => PUPPET_BANDS[punctualityBand(records.delayS[placed.record[k]!]!)]!,
      );
    } else puppets.commit(0, () => PUPPET_BANDS[0]!);
    const carReach = (CAR[0] * focalPx(Math.max(1, canvas.clientHeight), camera.fov)) / CAR_MIN_PX;
    carReach2 = carReach * carReach;
    // Higher above the ground than that, no car can show.
    const above = camera.position.y - controls.target.y;
    const out = cars.reserve(records.count);
    carCount =
      above > carReach
        ? 0
        : placeCars(
            records,
            input.roadTile,
            input.roadLine,
            skip,
            LIFT_M,
            out.matrix,
            out.record,
            heightOf,
            ground.terrain ? groundOf : undefined,
            carShows,
            carLines,
            carBoxShows,
          );
    cars.commit(carCount, (k) => CAR_BANDS[punctualityBand(records.delayS[out.record[k]!]!)]!);
    drawnRecords = records;
    drawnCars = [
      {
        matrix: puppetMatrices ?? new Float32Array(0),
        record: placed?.record ?? new Int32Array(0),
        n: placed && puppetMatrices ? placed.count : 0,
      },
      { matrix: out.matrix, record: out.record, n: carCount },
    ];
    if (modelled)
      models.draw([
        {
          n: placed && puppetMatrices ? placed.count : 0,
          matrices: puppetMatrices ?? out.matrix,
          id: (k) => records.id[placed!.record[k]!]!,
          colour: (k) => PUPPET_BANDS[punctualityBand(records.delayS[placed!.record[k]!]!)]!,
        },
        {
          n: carCount,
          matrices: out.matrix,
          id: (k) => records.id[out.record[k]!]!,
          colour: (k) => CAR_BANDS[punctualityBand(records.delayS[out.record[k]!]!)]!,
        },
      ]);
  }

  /** The cars and puppets the last frame drew (matrices, records), for picking. */
  let drawnCars: { matrix: Float32Array; record: Int32Array; n: number }[] = [];
  let drawnRecords: SnapshotMessage['records'] | null = null;

  /** TASK-710: car `id` as the frame shows it: a puppet as drawn, else on its road's line from the
   * snapshot, carried on to the day clock by its motion between the last two snapshots (they come
   * ten a second); null while not shown, undefined once its trip is over. */
  function carVehicle(input: Frame3d, id: number): TiledVehicle | null | undefined {
    const snap = input.snapshot;
    if (!snap || !input.cars) return null;
    const { records } = snap;
    const i = records.id.subarray(0, records.count).indexOf(id);
    if (i < 0) return undefined;
    let raw: FollowPose | null = null;
    const puppets = drawnCars[0]!;
    for (let k = 0; k < puppets.n && !raw; k++)
      if (puppets.record[k] === i) {
        const e = puppets.matrix.subarray(16 * k, 16 * k + 16);
        raw = {
          x: e[12]!,
          y: e[14]!,
          heightM: e[13]!,
          heading: Math.atan2(e[2]!, e[0]!),
          speedMps: 0,
        };
      }
    if (!raw) {
      const road = records.road[i]!;
      const tile = input.roadTile[road];
      if (!tile) return null;
      const line = input.roadLine.get(road)!;
      const total = tile.cum[tile.offsets[line + 1]! - 1]! - tile.cum[tile.offsets[line]!]!;
      const point = { x: 0, y: 0, heading: 0 };
      pointOnLine(tile.offsets, tile.xy, tile.cum, line, records.along[i]! * total, point);
      raw = {
        x: point.x,
        y: point.y,
        heightM:
          LIFT_M +
          (heightOf ? heightOf(road, records.along[i]!) : 0) +
          (ground.terrain ? ground.at(point.x, point.y) : 0),
        heading: point.heading,
        speedMps: 0,
      };
    }
    if (carTrack.at(-1)?.timeS !== snap.timeS)
      carTrack = [...carTrack.slice(-1), { ...raw, timeS: snap.timeS }];
    const [a, b] = carTrack.length === 2 ? carTrack : [null, null];
    const spanS = a && b ? b.timeS - a.timeS : 0;
    const vx = spanS > 0 ? (b!.x - a!.x) / spanS : 0,
      vy = spanS > 0 ? (b!.y - a!.y) / spanS : 0;
    const speedMps = Math.hypot(vx, vy);
    // A jump (a respawn, a seek) is no motion.
    const moving = speedMps > 0.3 && speedMps < 70;
    const pose = carried(
      {
        ...raw,
        heading: moving ? Math.atan2(vy, vx) : raw.heading,
        speedMps: moving ? speedMps : 0,
      },
      input.dayTimeS - snap.timeS,
    );
    return { pose, words: { text: `Car ${id}`, name: `Car ${id}` } };
  }

  /** TASK-710: the selected vehicle as this frame draws it, and the camera with it while it is
   * followed. */
  function ride(now: number, input: Frame3d, heightPx: number) {
    const target = riding!.target;
    let vehicle: TiledVehicle | null | undefined;
    if (target.kind === 'vehicle') vehicle = carVehicle(input, target.id);
    else
      for (const { view } of layers.values()) {
        vehicle = view.vehicle?.(target);
        if (vehicle !== undefined) break;
      }
    if (vehicle === undefined) return stopRide('gone');
    if (!vehicle) return;
    const { words } = vehicle;
    ridden = {
      name: words.name,
      detail: words.detail ?? null,
      words,
      speedMps: vehicle.pose.speedMps,
    };
    drawnAt = vehicle.pose;
    if (riding!.follow) follower.move(vehicle.pose, now, riding!.chase, held, heightPx);
  }

  // TASK-712: the building under a screen point, its facts, and its highlight (building-pick.ts).
  let picked: Object3D | null = null;
  const buildingPicker = createBuildingPicker({
    camera,
    canvas,
    tiles: () => inScene.values(),
    tileBytes: (key) =>
      source!.bytes(`${key.startsWith('f:') ? 'far' : '3d'}/${key.slice(2)}.bin.gz`, () => 0),
    decode: (gz, far) =>
      decoder.decode(far ? 'far3d' : 'near3d', gz, { priority: -1 }).then((d) => d.value),
    groundAt: (x, z) => ground.at(x, z),
    grid: () => source?.grid ?? null,
    hasFacts: () => !!source?.joined('facts'),
    factsBytes: (path) => source!.bytes(path),
    factsJson: (path) => source!.json(path),
    palette: (key) => inScene.get(key)?.palette ?? null,
    drawsPalette: () => look.drawn() === 'standard',
    setHighlight(object) {
      if (picked) {
        scene.remove(picked);
        look.untag(picked);
      }
      picked = object;
      if (!object) return;
      for (const m of [(object as Mesh).material].flat()) m.userData.lit = true;
      look.tag(object, 'other');
      scene.add(object);
    },
  });

  /** TASK-710: the vehicle drawn nearest a screen point (CSS pixels), within a few pixels. */
  function pickVehicle(x: number, y: number): FollowTarget | null {
    let best = null as { target: FollowTarget; px: number } | null;
    for (const { view } of layers.values()) {
      const hit = view.pickVehicle?.(x, y, best?.px ?? style.vehiclePickRadiusPx + 4);
      if (hit && hit.px < (best?.px ?? Infinity)) best = hit;
    }
    const p = new Vector3();
    for (const set of drawnCars)
      for (let k = 0; k < set.n; k++) {
        p.set(set.matrix[16 * k + 12]!, set.matrix[16 * k + 13]! + 0.75, set.matrix[16 * k + 14]!);
        p.project(camera);
        if (p.z < -1 || p.z > 1) continue;
        const d = Math.hypot(
          ((p.x + 1) * canvas.clientWidth) / 2 - x,
          ((1 - p.y) * canvas.clientHeight) / 2 - y,
        );
        if (d < (best?.px ?? style.vehiclePickRadiusPx + 4))
          best = { target: { kind: 'vehicle', id: drawnRecords!.id[set.record[k]!]! }, px: d };
      }
    return best?.target ?? null;
  }

  function drawDemo(input: Frame3d) {
    const demo = input.demo;
    marker.visible = !!demo;
    if (!demo) return;
    const pose = demo.pose();
    const rad = (pose.headingDeg * Math.PI) / 180,
      pitch = (pose.pitchDeg * Math.PI) / 180;
    // Its height is above the ground under it.
    const eye = pose.heightM + ground.at(pose.x, pose.y);
    marker.position.set(pose.x, eye, pose.y);
    marker.lookAt(
      pose.x + Math.sin(rad) * Math.cos(pitch),
      eye - Math.sin(pitch),
      pose.y - Math.cos(rad) * Math.cos(pitch),
    );
    marker.scale.setScalar(Math.max(8, camera.position.distanceTo(marker.position) * 0.04));
    const { trapezoid, zone } = demo.footprint();
    const lines: number[] = [];
    const over = (p: Vec2) => OVERLAY_M + ground.at(p.x, p.y);
    const loop = (ring: readonly Vec2[], out: number[]) => {
      ring.forEach((p, k) => {
        const q = ring[(k + 1) % ring.length]!;
        out.push(p.x, over(p), p.y, q.x, over(q), q.y);
      });
    };
    loop(trapezoid, lines);
    loop(zone, lines);
    for (const p of trapezoid) lines.push(pose.x, eye, pose.y, p.x, over(p), p.y);
    cameraLines.set(lines);
    const fan = (ring: readonly Vec2[], out: number[]) => {
      for (let k = 1; k + 1 < ring.length; k++)
        for (const p of [ring[0]!, ring[k]!, ring[k + 1]!]) out.push(p.x, over(p), p.y);
    };
    const zoneTriangles: number[] = [];
    fan(zone, zoneTriangles);
    zoneFill.set(zoneTriangles);
    const hullEdges: number[] = [],
      hullTriangles: number[] = [];
    for (const c of demo.activated()) {
      const ring = input.hulls[c];
      if (!ring?.length) continue;
      loop(ring, hullEdges);
      fan(ring, hullTriangles);
    }
    hullLines.set(hullEdges);
    hullFill.set(hullTriangles);
  }

  const frameTimes: number[] = [];
  let lastFrameMs = 0;
  let marked = false;
  let triangles = 0;
  let calls = 0;
  let size = { w: 0, h: 0 };
  let plainOff = false;
  /** When the tiles wanted were last worked out, and the camera's pose then. */
  let wantedAt = -Infinity;
  /** Frames since the shadow map was drawn. */
  let shadowAge = 0;
  const lastPose: number[] = [];
  let lastTargetY = NaN;

  return {
    toScreen,
    toWorld,
    pickVehicle,
    /** TASK-712: the building drawn under a screen point (CSS px) and its facts, or null. */
    pickBuilding: buildingPicker.pick,
    /** TASK-712: outlines a picked building lightly (null: none). */
    showBuilding: buildingPicker.show,
    /** TASK-710: the selected vehicle (null: none), whether the camera follows it and whether
     * from behind it. A vehicle newly followed is glided onto from where the view is. */
    follow(target: FollowTarget | null, follow: boolean, chase: boolean) {
      const same =
        !!target &&
        !!riding &&
        target.kind === riding.target.kind &&
        target.id === riding.target.id;
      if (!same) {
        riding = target && { target, follow: false, chase };
        ridden = drawnAt = null;
        rideEnded = null;
        carTrack = [];
      }
      if (riding && follow !== riding.follow) follower.reset();
      if (riding) Object.assign(riding, { follow, chase });
      controls.zoomToCursor = !carriedBy();
      canvas.dataset.follow = carriedBy() ? String(target!.id) : '';
    },
    /** What the followed vehicle is and its speed as last drawn, and why the follow ended by
     * itself since the last call ('gone': it left the service; 'panned': the user's pan). */
    followState() {
      const ended = rideEnded;
      rideEnded = null;
      return { ridden, ended };
    },
    /** As `followState`, not taking the end, with where the selected vehicle was drawn (canvas
     * pixels) and the camera's target (for the scripts). */
    peekFollow() {
      return {
        ridden,
        ended: rideEnded,
        at: drawnAt && toCanvas(drawnAt),
        target: { x: controls.target.x, y: controls.target.z },
        following: carriedBy(),
      };
    },
    /** The ground round the target that the traffic's map tiles should cover. */
    groundBounds(): Bounds {
      const t = controls.target;
      const reach = Math.max(2000, camera.position.distanceTo(t) * 2);
      return { minX: t.x - reach, minY: t.z - reach, maxX: t.x + reach, maxY: t.z + reach };
    },
    /** Draws a frame at `now`. */
    frame(now: number, input: Frame3d) {
      if (lastFrameMs) {
        frameTimes.push(now - lastFrameMs);
        if (frameTimes.length > 3600) frameTimes.shift();
      }
      const dt = lastFrameMs ? now - lastFrameMs : 16;
      lastFrameMs = now;
      const w = canvas.clientWidth,
        h = canvas.clientHeight;
      if (!w || !h) return;
      if (w !== size.w || h !== size.h) {
        viewVersion++;
        size = { w, h };
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }
      // Over the old town until told otherwise (or following the demo camera).
      // A view asked for before the canvas had a size (its distance comes from the height).
      if (pendingView) {
        setView(...pendingView);
        pendingView = null;
      }
      if (!viewSet) setView({ x: -950, y: 35 }, 0.6, 50, 30);
      if (!warmed) warmUp();
      const bounds = input.demo?.followBounds();
      const pose = input.demo?.pose();
      if (bounds && pose) {
        const goal = followTarget(pose);
        const k = followed ? 1 - Math.exp(-dt / FOLLOW_EASE_MS) : 1;
        controls.target.lerp(goal.target, k);
        camera.position.lerp(goal.position, k);
        followed = true;
      } else {
        followed = false;
        // A followed vehicle sets the target's height itself.
        if (!carriedBy()) settleTarget(dt);
      }
      // The look's plain is the ground of a flat place only.
      if (ground.terrain && !plainOff) {
        plainOff = true;
        look.setPlain(false);
      }
      controls.maxPolarAngle = polarLimit(camera.position.distanceTo(controls.target));
      if (carriedBy()) follower.beforeControls();
      controls.update();
      if (carriedBy() && follower.panned(h)) stopRide('panned');
      const distance = camera.position.distanceTo(controls.target);
      camera.updateMatrixWorld();
      const eye = camera.matrixWorld.elements;
      const moved = eye.some((v, k) => v !== lastPose[k]);
      if (moved) lastPose.splice(0, 16, ...eye);
      // (The target's height too: the squares in view are measured from it.)
      if (moved || controls.target.y !== lastTargetY) viewVersion++;
      lastTargetY = controls.target.y;
      const wantNow = !lastWanted || now - wantedAt >= (moved ? WANT_MOVING_MS : WANT_STILL_MS);
      if (wantNow) ground.want(controls.target.x, controls.target.z, Math.max(2000, distance * 2));
      // A release's packs within the far tiles' reach (and a near tile's more); with coarse
      // levels, within the detailed and the coarse levels' reach of the camera.
      updateFrustum();
      coarse.frame(
        viewVersion,
        lodCamera(),
        lodBudget.tauPx,
        (x, z) => {
          // Whether the detailed ground's tile at (x, z) shows (the mesh's or the raster's).
          return ['ground', GROUND_RASTER].some((name) => {
            const m = layers.get(name)?.manifest;
            if (!m) return false;
            const key = `L:${name}:${Math.floor((x - m.origin.x) / m.tileM)}-${Math.floor((z - m.origin.z) / m.tileM)}`;
            return !!inScene.get(key)?.meshes.some((o) => o.visible);
          });
        },
        detailReady,
        squareInView,
        camera.far,
      );
      // The packs' near layers where the near tier is wanted (lod.ts), with a margin.
      const nearReach =
        nearReachM > 0
          ? nearReachM + 500
          : distance <= NEAR_DISTANCE_M && !coarse.active
            ? Math.hypot(
                controls.target.x - camera.position.x,
                controls.target.z - camera.position.z,
              ) +
              NEAR_RADIUS_M +
              500
            : 0;
      if (coarse.active) {
        const r = coarse.reach();
        controls.maxDistance = 200_000;
        source?.want(camera.position.x, camera.position.z, r.detail, r.coarse, nearReach);
      } else
        source?.want(
          controls.target.x,
          controls.target.z,
          Math.max(FAR_REACH_M, distance * 1.5) + NEAR_RADIUS_M,
        );
      camera.near = Math.max(0.2, distance / 10);
      camera.far = Math.max(20_000, distance * 10);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      look.frame(camera, controls.target, distance);
      const lit = look.light;
      for (const w of windowLights) {
        w.windowShare.value = lit.windows;
        w.windowGlow.value = lit.windowGlow;
      }
      // TASK-577: from far the lit streets and blocks (coarse-view.ts `setNight`; the far roads as
      // the coarse ones).
      const windows = (lit.windows / 0.4) * lit.windowGlow;
      coarse.setNight(lit.lamps, windows);
      nightGlow.cfGlowWindows.value = windows;
      nightGlow.cfGlowLamps.value = lit.lamps;
      glowOverlay.place(controls.target.y);
      farRoads.emissiveIntensity = FAR_ROADS_NIGHT * lit.lamps;
      if (wantNow) {
        wantedAt = now;
        want();
      }
      const staged = stage();
      if (staged) viewVersion++;
      // TASK-726: the traffic, trains and airport once the view is complete (or at the latest).
      firstFrameMs ??= now;
      if (wantNow && !extrasOpened && source) {
        const v = viewState();
        completeWants = v.tiles > 0 && v.pending === 0 && v.packs === 0 ? completeWants + 1 : 0;
        if (completeWants >= 2 || now - firstFrameMs >= EXTRAS_WAIT_MS) {
          extrasOpened = true;
          source.openExtras();
        }
      }
      if (wantNow || staged) cullSubpixel();
      layerTime.value = now / 1000;
      const layerFrame: LayerFrame = {
        nowMs: now,
        target: controls.target,
        distance,
        // The signals and plumes run on the car run's clock while the cars show, else the day's.
        simTimeS: input.cars ? (input.snapshot?.timeS ?? null) : input.dayTimeS,
        dayTimeS: input.dayTimeS,
        // TASK-710: while a vehicle carries the camera, the labels wait as while it is held, and
        // are placed now and then (follow-camera.ts).
        held: held || (carriedBy() && follower.hold),
        placeLabels: carriedBy() && follower.takePlace(),
      };
      if (layerFrame.placeLabels) follower.placed(now);
      for (const { view } of layers.values()) view.frame?.(layerFrame);
      // After the views' own levels of detail.
      pools.update(poolMembers());
      if (density) look.setDensity(density.texture, density.rect);
      buildLightGrid();
      // The far layer's guessed ridges rise in the style that guesses roofs (scene.ts addFarSteps).
      far.uniforms.farGuess.value = look.drawn() === 'model' ? 1 : 0;
      drawTraffic(input);
      if (riding) ride(now, input, h);
      drawDemo(input);
      renderer.getDrawingBufferSize(paintUniforms.paintViewport.value);
      // The shadow map: every frame while the view or the sun moves (TASK-577: a preset eased,
      // the Clock), else every few (`SHADOW_STEP_M`); not while the shadow is faded out (night),
      // but for the frames that tiles join in (TASK-583): their depth programs compile as they
      // join, as by day, not all at once when the sun rises (five programs, a 100 ms frame at
      // dawn after a night on the clock).
      shadowAge++;
      const shadowDue =
        moved ||
        staged ||
        look.sunMoved() ||
        shadowAge >= Math.min(SHADOW_EVERY_MAX, Math.floor(distance / SHADOW_STEP_M));
      if (shadowDue) {
        shadowAge = 0;
        look.shadowDrawn();
      }
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate =
        (shadowDue && (look.sun.shadow.intensity > 0 || !look.sun.shadow.map)) || staged;
      frameScale.around(() => look.render(camera));
      triangles = renderer.info.render.triangles;
      calls = renderer.info.render.calls;
      // The first frame in the look chosen with a near tile shown.
      if (!marked && shown.size && look.drawn() === lookStyle) {
        marked = true;
        performance.mark('cityflows:first-frame-3d');
      }
    },
    setView(centre: Vec2, zoom: number, pitch = 55, bearing = 0) {
      followed = false;
      // Not laid out yet (the 3D view made while hidden): a camera a few metres off the ground,
      // which wanted every tile in reach; set once the canvas has its height.
      if (!canvas.clientHeight) {
        pendingView = [centre, zoom, pitch, bearing];
        viewSet = true;
        return;
      }
      setView(centre, zoom, pitch, bearing);
    },
    getView,
    /** The viewer's Look settings at a simulated time and place (look.ts `setVisual`). */
    setVisual: look.setVisual,
    /** TASK-711: the vehicle labels of `kinds` for the frame just drawn (the trains and aircraft
     * the layers posed), clear of the map's labels placed above them and of each other; none
     * hidden by a building or deck (tested at most every 200 ms a vehicle). */
    vehicleLabels(kinds: ReadonlySet<VehicleLabelKind>, now: number): PlacedVehicleLabel[] {
      if (!kinds.size) {
        vehicleLayout.clear();
        return [];
      }
      const view = { camera, width: canvas.clientWidth, height: canvas.clientHeight };
      const p = new Projector(view);
      const labels = sceneLabels(scene);
      const anchors: VehicleAnchor[] = [];
      // TASK-719: the followed vehicle's label always shows (the layout's `first`), hidden or not.
      const followed = riding?.follow ? riding.target : null;
      const first =
        followed?.kind === 'train'
          ? `train:${followed.route}`
          : followed?.kind === 'aircraft'
            ? `aircraft:${followed.id}`
            : null;
      const add = (key: string, words: VehicleDescription, x: number, y: number, z: number) => {
        if (!kinds.has(words.kind) || !p.project(x, z, y)) return;
        const sx = p.sx,
          sy = p.sy,
          mpp = p.depth / p.focal;
        let seen = vehicleSight.get(key);
        if (!seen || now - seen.atMs > 200) {
          seen = { atMs: now, hidden: !!labels?.hides(p, x, z, y) };
          vehicleSight.set(key, seen);
        }
        if (key === first || !seen.hidden) anchors.push({ ...words, key, x: sx, y: sy, mpp });
      };
      for (const a of trainLabelAnchors) add(a.key, a, a.x, a.y, a.z);
      for (const a of aircraftLabelAnchors) add(a.key, a, a.x, a.y, a.z);
      if (vehicleSight.size > 4 * anchors.length + 256)
        for (const [key, seen] of vehicleSight)
          if (now - seen.atMs > 2000) vehicleSight.delete(key);
      return vehicleLayout.place(
        anchors,
        labels?.obstacles(view) ?? new Occupancy(),
        view,
        now,
        held,
        first,
      );
    },
    /** TASK-711: forgets the vehicle labels (the 2D map shown). */
    clearVehicleLabels() {
      vehicleLayout.clear();
    },
    stats(): View3dStats {
      const kinds = { near: { shown: 0, kept: 0, gz: 0 }, far: { shown: 0, kept: 0, gz: 0 } };
      const byLayer: View3dStats['layers'] = {};
      for (const [name, state] of layers)
        if (state.manifest)
          byLayer[name] = { shown: 0, kept: 0, gzMB: 0, geometryMB: 0, triangles: 0 };
      for (const [, { value }] of loader.entries()) {
        if (value.layer) {
          const l = byLayer[value.layer]!;
          l.kept++;
          l.gzMB += value.gz / 1e6;
          l.geometryMB += value.bytes / 1e6;
          continue;
        }
        const k = value.far ? kinds.far : kinds.near;
        k.kept++;
        k.gz += value.gz;
      }
      for (const tile of inScene.values())
        if (tile.layer && tile.meshes[0]?.visible) {
          const l = byLayer[tile.layer]!;
          l.shown++;
          // The triangles its visible meshes draw (an instanced mesh's times its instances).
          for (const o of tile.meshes)
            o.traverseVisible((child) => {
              const g = (child as Mesh).geometry as BufferGeometry | undefined;
              if (!g) return;
              const n = (g.index?.count ?? g.getAttribute('position')?.count ?? 0) / 3;
              l.triangles += n * ((child as InstancedMesh).count ?? 1);
            });
        }
      for (const l of Object.values(byLayer)) {
        l.gzMB = Math.round(l.gzMB * 100) / 100;
        l.geometryMB = Math.round(l.geometryMB * 10) / 10;
      }
      for (const tile of inScene.values())
        if (tile.far && !tile.layer && tile.meshes[0]?.visible) kinds.far.shown++;
      kinds.near.shown = shown.size;
      const s = loader.stats();
      const t = quantiles(frameTimes);
      const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
      return {
        near: {
          shown: kinds.near.shown,
          kept: kinds.near.kept,
          wanted: wantedNear.size,
          gzMB: round(kinds.near.gz / 1e6, 2),
          // The wanted near tiles by state, and those within 700 m of the camera not shown.
          states: (() => {
            const st = {
              loading: 0,
              building: 0,
              gated: 0,
              shown: 0,
              quick: 0,
              close: 0,
              closeMissing: 0,
            };
            const cam = lodCamera();
            for (const name of wantedNear) {
              const key = `n:${name}`;
              const sq = nearSquareOf.get(key);
              const close = !!sq && distanceTo(cam, sq) < 700;
              if (close) st.close++;
              if (shown.has(name)) {
                st.shown++;
                if (inScene.get(key)?.meshes.some((m) => quickMeshes.has(m as Mesh))) st.quick++;
                continue;
              }
              if (close) st.closeMissing++;
              if (inScene.has(key)) st.gated++;
              else if (loader.has(key)) st.building++;
              else st.loading++;
            }
            return st;
          })(),
          waits: (() => {
            const of = (rows: [number, number, number][]) => {
              const a = quantiles(rows.map((r) => r[0]));
              const f = quantiles(rows.map((r) => r[2]));
              return {
                n: rows.length,
                median: round(a.median),
                p95: round(a.p95),
                fetchMedian: round(f.median),
              };
            };
            return {
              close: of(nearWaits.filter((r) => r[1] < 700)),
              far: of(nearWaits.filter((r) => r[1] >= 700)),
            };
          })(),
        },
        far: {
          shown: kinds.far.shown,
          kept: kinds.far.kept,
          wanted: wantedFar.size,
          gzMB: round(kinds.far.gz / 1e6, 2),
        },
        requested: s.requested,
        inFlight: s.inFlight,
        evicted,
        geometryMB: round(s.bytes / 1e6),
        budgetMB: (WANT_BYTES.near + WANT_BYTES.ground + WANT_BYTES.far) / 1e6,
        triangles,
        calls,
        frameMs: { median: round(t.median), p95: round(t.p95), frames: frameTimes.length },
        joins: (() => {
          const q = (i: number) => quantiles(joins.map((j) => j[i]!));
          const [d, p, w, a] = [q(0), q(1), q(2), q(3)];
          return {
            tiles: joins.length,
            decodeMs: round(d.median),
            prepareMs: round(p.median),
            prepareP95Ms: round(p.p95),
            waitMs: round(w.median),
            allMs: round(a.median),
            allP95Ms: round(a.p95),
            quick: quickMeshes.size,
          };
        })(),
        decode: {
          tiles: decode.tiles,
          gunzipMs: round(decode.gunzipMs / Math.max(1, decode.tiles)),
          decodeMs: round(decode.decodeMs / Math.max(1, decode.tiles)),
          buildMs: round(decode.buildMs / Math.max(1, decode.tiles)),
          buildMaxMs: round(decode.buildMaxMs),
          inline: decode.inline,
          heights: {
            tiles: heightsDecode.tiles,
            gunzipMs: round(heightsDecode.gunzipMs / Math.max(1, heightsDecode.tiles)),
            decodeMs: round(heightsDecode.decodeMs / Math.max(1, heightsDecode.tiles)),
            inline: heightsDecode.inline,
          },
          pool: decoder.stats(),
        },
        layers: byLayer,
        packs: source?.stats() ?? null,
        coarse: coarse.stats(),
        lod: {
          tauPx: Math.round(lodBudget.tauPx * 100) / 100,
          nearTauPx: Math.round(nearBudget.tauPx * 100) / 100,
          nearSquares: farLod.size,
          nearReachM: Math.round(nearReachM),
          load: {
            near: Math.round(lodLoad.near * 100) / 100,
            ground: Math.round(lodLoad.ground * 100) / 100,
            far: Math.round(lodLoad.far * 100) / 100,
          },
        },
        ground: (() => {
          const s = ground.sample(controls.target.x, controls.target.z);
          return {
            terrain: ground.terrain,
            version: ground.version,
            targetM: round(s.h, 2),
            exact: s.exact,
          };
        })(),
        cars: carCount,
        puppets: puppetCount,
        camera: getView(),
        following: followed,
        gpu,
        weather: look.weather.stats(),
        view: viewState(),
      };
    },
    resetFrameTimes() {
      frameTimes.length = 0;
    },
    error: () => error ?? ground.error(),
    requestOrder: () => loader.requestOrder(),
    destroy() {
      canvas.removeEventListener('pointerdown', options.onOwnerInput);
      canvas.removeEventListener('wheel', options.onOwnerInput);
      controls.dispose();
      for (const tile of inScene.values())
        for (const object of tile.meshes)
          object.traverse((child) => (child as Mesh).geometry?.dispose());
      for (const { view } of layers.values()) view.dispose?.();
      pierMaterial.dispose();
      for (const m of instancedDepth) m.dispose();
      pools.dispose();
      farDepth.dispose();
      litGrid?.dispose();
      glowOverlay.dispose();
      look.dispose();
      renderer.dispose();
    },
  };
}
export type View3d = ReturnType<typeof createView3d>;
