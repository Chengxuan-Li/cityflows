import { allotmentLayouts, withAllotmentAreas } from '../render/allotments';
import { buildAllotments, type AllotmentMeshes } from './allotments';
import { buildStructures, type StructureMeshes } from './structures';
import { plumeEmitters, Plumes, type Emitter } from './plumes';
import { withoutStructureOutlines } from '../render/structures';
import { buildLandforms, type LandformMeshes } from './landforms';
import { withRoundaboutIslands } from '../render/islands';
import { withTerminals } from '../render/terminals';
import { cityMarkingTheme } from '../schema/marking-theme';
import {
  Box3,
  BoxGeometry,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  Float32BufferAttribute,
  Frustum,
  Group,
  HemisphereLight,
  InstancedMesh,
  Line,
  LineBasicMaterial,
  Fog,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  NoToneMapping,
  Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Shape,
  ShapeGeometry,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { groundFootprint } from './footprint';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { lonLatToLocal } from '../geo/projection';
import type { Vec2 } from '../geo/vec2';
import { pointInPolygon } from '../geo/polyline';
import type { ContextFeature } from '../schema';
import type { CompiledCity } from '../network';
import { movementLight, signalLight } from '../render/layers/signals';
import type { SignalStates } from '../render/types';
import { mapPalettes, markingThemes, style, type MapPalette } from '../render/style';
import { FrameDemand, renderContinuously } from '../render/frame-demand';
import { boundsOf, frameView, type Bounds } from '../render/camera';
import {
  carried,
  chaseAzimuth,
  FollowLabels,
  followPanPx,
  followSnapM,
  glideLeft,
  sameFollow,
  type FollowPose,
  type FollowTarget,
} from '../render/follow';
import {
  defaultLayers,
  type CityGeometry,
  type Pick,
  type ParkedCarsSnapshot,
} from '../render/types';
import type { PresentationSnapshot } from '../render/vehicle-pose';
import { Basemap3D } from './basemap';
import { buildFarLamps, farLampPointsSteps } from './far-lights';
import {
  buildFarLayerSteps,
  farBuildingMaterial,
  farDepthMaterial,
  farRoadMaterial,
  setFarFocus,
  type FarLayer,
} from './far';
import {
  buildGeometry,
  buildGeometrySteps,
  buildMapContext,
  buildPlaces,
  forgetPlaceAreas,
} from './geometry';
import { pickLane3D, pickVehicle3D, vehicleScreenPoint } from './picking';
import { ownColours } from './building-palette';
import { signalMountM, signalRotationY } from './signals';
import { buildBeacons, paintUniforms, thinPaint } from './markings';
import {
  buildContextSteps,
  buildingMaterial,
  fadeToFocus,
  groundMaterial,
  setBuildingLights,
} from './context';
import {
  buildFarWater,
  buildFarWaterSteps,
  buildWater,
  buildWaterSteps,
  nearestLevel,
  setFarWaterFocus,
  setReflective,
  shoreDistance,
  skipWater,
  type Water,
} from './water';
import { reflect, reflectInStyles, WaterReflection } from './reflection';
import { setWaterWind, waterUniforms, waterWindOf } from './water-shader';
import {
  currentPreset,
  defaultVisual,
  climateZone,
  foliageSeason,
  lightPlace,
  drawnStyle,
  type DrawnMapStyle,
  type Season,
  lightKey,
  mixWeights,
  litBy,
  sceneLight,
  type VisualSettings,
} from '../render/lighting';
import type { LonLat } from '../geo/projection';
import { railBrand } from '../render/rail-brands';
import { buildHalos, buildPools, type LightPoint } from './lights';
import {
  buildVegetation,
  buildVegetationSteps,
  surfaceTexture,
  treeDetailM,
  type TreeLook,
} from './vegetation';
import {
  treeCap,
  vegetationClearance,
  vegetationClearanceSteps,
  type placeTrees,
  type Tree,
} from '../render/vegetation';
import {
  placeDetailsSteps,
  placeDetailsInSteps,
  placeDetailsNearSteps,
  type placeDetailsIn,
  type placeStreet,
} from '../render/street';
import { forgetWalkGeometry } from '../render/walk-geometry';
import { buildStreet, buildStreetSteps } from './street';
import { Vehicles3D } from './vehicles';
import { vehicleRegion } from './vehicle-models';
import { buildWalkSignals, Walkers3D } from './walkers';
import { clipGround, groundMesh, openGround } from './terrain';
import { lotGeometry } from './stalls';
import { stripGeometry } from './strips';
import { VehicleDetailView, vehicleShadowLayer } from './vehicle-detail';
import { blendBands, buildTerrainGround } from './context';
import { flatOrder, groundTier, setGroundTier } from './ground-depth';
import { Parking3D } from './parking';
import { ParkedCars3D } from './parked-cars';
import { buildWalkSteps, walkLinksIn } from './walk';
import { buildFootbridgesSteps } from './footbridges';
import { buildMonorail } from './monorail';
import { buildRail, buildRailSteps, pickRail3D } from './rail';
import { buildTunnels, buildTunnelsSteps, markTrench, skipTrench } from './tunnels';
import { fadePaint, TrackDetail3D } from './track-detail';
import { trackRise } from './track-rise';
import { buildCatenary } from './catenary';
import { buildPower, type PowerMeshes } from './power';
import { Trains3D } from './trains';
import { Aircraft3D } from './aircraft';
import { GroundVehicles3D } from './ground-vehicles';
import { AircraftModels } from './aircraft-models';
import { AirfieldLights3D, pixelScale } from './airfield-lights';
import { Apron3D } from './apron';
import { Turbines3D } from './turbines';
import { platformLevel, platformSlabs, withPlatformRoofs } from './platforms';
import { Stations3D } from './stations';
import { TramStops3D } from './tram-stops';
import { BusStops3D } from './bus-stops';
import { busStopZoom, noBusStops, placeBusStops } from '../render/bus-stops';
import { LevelCrossings3D } from './level-crossings';
import { noLevelCrossings } from '../render/level-crossings';
import { displaySource, noFurniture, placeStationFurniture } from '../render/station-furniture';
import { noTramStops, placeTramStops } from '../render/tram-stops';
import { trainTimetable, type TrainPose } from '../network/trains';
import { plannedTrains, railTimetable } from '../network/trams';
import { paintedCity } from '../render/road-paint';
import {
  detailFocus,
  FOCUS_HALF_M,
  focusAround,
  focusCentre,
  focusDetailsSteps,
  focusSource,
  FOCUS_MOVE_M,
  inFocus,
  tileBox,
  tileFocus,
  ownsFeature,
  rimFocus,
  rimSides,
  tilesIn,
  TILE_M,
  type Box,
  type Focus,
} from '../render/focus';
import { TilePool } from './tile-pool';
import { smoothFacadeNormals } from './facade-normals';
import { FacadeSeams, seamCells } from './facade-seams';
import { opaqueOrder, redrawLater } from './draw-order';
import { clearFocusTiles, setFocusTiles } from './focus-tiles';
import { Labels3D, loadLabelAtlas, Projector, type PreparedLabels } from './labels';
import {
  airportWords,
  describeAircraft,
  describeTrain,
  type VehicleDescription,
  type VehicleLabelKind,
} from '../render/vehicle-describe';
import type { VehicleAnchor } from '../render/vehicle-labels';
import { boundaryLine } from './boundary';
import { Overlays3D } from './overlays';
import type { LabelLayers } from '../render/labels';
import type { DebugSettings } from '../render/debug-settings';
import { flatHeights, type DebugHeights, type DebugPalette } from '../render/debug-geometry';
import { DebugPasses } from './debug-passes';
import { elementOf, fogScatter, nightScatter, StylePass, type StyleParts } from './style-pass';
import {
  anyWeather,
  setWeatherDefine,
  settled,
  stepSurfaces,
  surfaceTarget,
  surfaceUniforms,
  weatherKind,
  weatherMaterial,
  type SurfaceState,
} from './wet-snow';
import { DrainMap, type DrainSources } from './drain-map';
import { pileGround, SnowPiles } from './snow-banks';
import { RoofSnow } from './roof-snow';
import { looks, type Element } from './style-looks';
import { crownTwins, type CrownTwins } from './crowns';
import { guessedRoofsSteps, type guessedRoofs } from './guessed-roofs';
import { roofRegion } from './roof-finish';
import { grassPalette, setGrass } from './grass';
import { groundCoverSteps, groveDensity, modelShrub, type GroundCover } from './ground-cover';
import { groveTreesSteps } from './groves';
import { buildWaterPlants, waterPlantSpots } from './water-plants';
import { slopeTrees } from './slopes';
import { builtDensity, type BuiltDensity } from './built-density';
import { lightGrid, lightGridSteps, type LightGrid } from './light-grid';
import { pitchMarkings } from './pitches';
import {
  fairWeather,
  hazeFog,
  setSky,
  SkyDome,
  toneMappings,
  type EffectsFrame,
  type Weather,
} from './effects';
import { cloudLayers, fallsAt, weatherLight, weatherOf } from './weather';
import { Clouds } from './clouds';
import { Precipitation } from './precipitation';
import { rooftopPropsSteps, type rooftopProps } from './rooftops';
import { worksBuildings } from './water-barriers';
import { buildingBase } from './footing';
import { balconies, balconyRadiusM } from './balconies';
import { garageDoorRadiusM, garageDoors, withUnlabelledGarages } from './garage-doors';
import { asMapped } from './mapped-source';
import { themeExtras, themeRadiusM } from './themes/extras';
import { greenerySteps, type greenery } from './greenery';
import { advance, finish, type Steps } from './steps';
import { CROP_FADE_M, cropPlantsSteps, cropReach, type Crops } from './crops';
import { solarTables } from '../render/solar';
import { SolarField, solarReach } from './solar';
import { detailRanges, projector3D, sceneHeights } from './debug-scene';

/** Whether `style` draws roof props and greenery near the camera (docs/decisions/2026-12-08-map-styles.md). */
function styleExtras(style: DrawnMapStyle) {
  const extras = style === 'standard' ? undefined : looks[style].extras;
  return !!extras && (extras.roofs || extras.plants);
}
const PIER_COLOUR = 0x95a29c;
/** The controls' lowest view: 10° above the horizon (TASK-553: the lab's street view lowers it). */
const maxPolarAngle = (80 * Math.PI) / 180;
/** A callout's flight: its length, and the zoom it ends at least at (pixels per metre). */
const flightMs = 900;
const flightZoom = 1.2;
/** The side of a plain ground (`geo.surroundings`), m: 200 km each way from the centre, five
 * times the farthest orbit (`maxDistance`), so its edge is lost in the distance. */
const PLAIN_M = 400_000;
const PLAIN_CELLS = 64;

/** A drawn style's roof props, signs and greenery, around `centre` in `season`. */
interface StyleExtras {
  group: Group;
  roofs: ReturnType<typeof rooftopProps>;
  plants: ReturnType<typeof greenery>;
  guessed: ReturnType<typeof guessedRoofs> | undefined;
  pitches: ReturnType<typeof pitchMarkings> | undefined;
  /** TASK-544: the model city's balconies. */
  balconies: ReturnType<typeof balconies> | undefined;
  /** TASK-552: the model city's garage doors. */
  garageDoors: ReturnType<typeof garageDoors> | undefined;
  /** TASK-570: the design themes' objects, in a city that draws themes. */
  themes: ReturnType<typeof themeExtras> | undefined;
  /** The model city's groves: their trees and puffy crowns (groves.ts). */
  groves:
    | { vegetation: ReturnType<typeof buildVegetation>; crowns: CrownTwins; count: number }
    | undefined;
  /** The model city's lily pads, reeds and willows (water-plants.ts). */
  waterPlants: ReturnType<typeof buildWaterPlants> | undefined;
  centre: Vec2;
  /** TASK-523 (close-up first): built for the close ring alone, those within `r` of `at`: as the
   * whole set round `centre` would have them there (`styleExtrasSteps`). */
  near?: { at: Vec2; r: number };
  season: string;
  style: DrawnMapStyle;
  /** The tree look the groves were built in. */
  treeLook: string;
}

/** How far from the focus's aim the style's extras are built (`styleExtrasSteps`). */
const EXTRAS_M = 1500;

/** The style extras being built to replace those drawn, a few milliseconds a frame (the close
 * ring's at the close budget). */
type ExtrasBuild = {
  steps: Steps<StyleExtras>;
  centre: Vec2;
  near?: { at: Vec2; r: number };
  season: string;
  style: DrawnMapStyle;
  treeLook: string;
  /** The time spent on it so far. */
  ms: number;
  /** Built, and its programs compiling (`ready` once they are). */
  built?: StyleExtras;
  ready?: boolean;
};

function disposeExtras(extras: StyleExtras) {
  extras.group.removeFromParent();
  const groves = extras.groves;
  if (groves) {
    groves.crowns.dispose();
    groves.vegetation.group.traverse((object) => {
      if (object instanceof InstancedMesh) {
        object.geometry.dispose();
        (object.material as MeshLambertMaterial).dispose();
        object.dispose();
      }
    });
  }
  extras.roofs.dispose();
  extras.plants.dispose();
  extras.guessed?.dispose();
  extras.pitches?.dispose();
  extras.balconies?.dispose();
  extras.garageDoors?.dispose();
  extras.themes?.dispose();
  extras.waterPlants?.dispose();
}

/**
 * Snow on the carriageway: a fifth of the cover, grey slush. Winter service ploughs and grits
 * the roads first and traffic melts and throws off the rest, so roads stay darker than the
 * snowy ground; footways, cleared by the frontagers along a narrow path, half; car parks,
 * cleared round the parked cars, 0.6; airside paving, cleared under the airport's snow plan
 * (ICAO Annex 14), as roads.
 */
/** The meshes under `root`, with their geometries, materials and maps, freed; lines too (TASK-548:
 * the overhead wires' geometry and material outlived every build). */
function disposeObject(root: Object3D) {
  root.traverse((object) => {
    if (object instanceof Mesh || object instanceof Line) {
      object.geometry.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) {
        if (material instanceof MeshLambertMaterial || material instanceof MeshBasicMaterial)
          material.map?.dispose();
        material.dispose();
      }
      if (object instanceof InstancedMesh) object.dispose();
    }
  });
}

/** TASK-523: how long a frame builds the near square round a new aim (steps.ts, `followFocus`):
 * until it is in, the view near the camera lacks its windows, trees and street furniture, so it
 * takes more of the frame than the rest of the focus does (`backgroundBudget`), and more still
 * while the camera stands (a moving view keeps more of its frame rate). */
const NEAR_BUDGET_MS = { moving: 12, still: 20 };
/** TASK-523: while only the near square is drawn, how far the aim may move from its centre before
 * the near square is built again round it (its trees reach `NEAR_HALF_M`). */
const NEAR_MOVE_M = 400;
/** TASK-523 (close-up first): once the camera stands after a move (the place's build complete),
 * how far the aim may lie from the near square's centre (built round where the move was led to,
 * `aimLead`) before it is built again round the aim. Not while the build's second part is under
 * way: a view turned about as it loads would build its near square again and again. */
const NEAR_SETTLE_M = 150;
/** TASK-523: how far ahead of a moving aim the next near square is built, at most: where the
 * camera will be once it is in, at the speed it moves. Within `NEAR_MOVE_M`, so a camera that
 * stops meanwhile still stands in it. */
const NEAR_LEAD_M = 300;
/** TASK-523 (close-up first): how far from the camera's ground point the close ring reaches. A
 * view from street level shows what lies within it large, so its tiles in view (their facades and
 * windows), its trees and street furniture, and the style's roofs and roof props there come before
 * anything farther (`advanceBuilds`). */
const CLOSE_M = 300;
/** TASK-523 (close-up first): how long a frame builds the close ring: as the near square while the
 * camera moves, more while it stands. */
const CLOSE_BUDGET_MS = { moving: 12, still: 24 };
/** The distance from `p` to `box` (0 inside it). */
const boxDistance = (box: Box, p: Vec2) =>
  Math.hypot(
    Math.max(box.minX - p.x, 0, p.x - box.maxX),
    Math.max(box.minY - p.y, 0, p.y - box.maxY),
  );
/** TASK-523: the parts of a focus build (`focusSteps`), for the view's progress line. */
export const focusParts = [
  'streets and buildings',
  'water and labels',
  'trees and street furniture',
  'tree and light models',
];
/** TASK-523 (tiles): the kinds of the focus's geometry its tiles share one mesh each of
 * (`TilePool`), and where each is in the scene's geometry. */
const pooledKinds = [
  'surfaces',
  'slabs',
  'markings',
  'crossings',
  'buildings',
  'detailedBuildings',
] as const;
type PooledKind = (typeof pooledKinds)[number];

/** TASK-523 (tiles): a tile of the focus whose streets and buildings are in (`addTile`). */
type BuiltTile = {
  i: number;
  j: number;
  piers: NonNullable<Scene3D['geometry']>['piers'];
  roofs: NonNullable<Scene3D['geometry']>['context']['roofs'];
};

/** TASK-523 (tiles): a tile's build under way (`advanceBuilds`). */
type TileJob = {
  i: number;
  j: number;
  key: string;
  steps: Steps<NonNullable<Scene3D['geometry']>>;
  startMs: number;
  workMs: number;
};

/** TASK-523 (close-up first): which tiles a frame builds (`advanceBuilds`): those of the close
 * ring in view, of the near square round the aim, or any of the focus. */
type TilePhase = 'close' | 'near' | 'all';

const tileKey = (i: number, j: number) => `${i},${j}`;
const focusKey = (focus: Box) => `${focus.minX},${focus.minY},${focus.maxX},${focus.maxY}`;
const sameBox = (a: Focus | undefined, b: Focus | undefined) =>
  !!a && !!b && a.minX === b.minX && a.minY === b.minY && a.maxX === b.maxX && a.maxY === b.maxY;

/** TASK-523: how far in from the focus's edge its buildings start to sink (`fadeToFocus`). */
const FOCUS_FADE_M = 500;
/** TASK-523 (Phase E): a place built round the camera draws its first frame from what lies within
 * this far of the focus's centre (its focus the square out to here and the buildings' fade beyond,
 * its walk, trees and street furniture this square), the far layer and the ground; the rest of
 * the focus follows (`completionSteps`). */
const NEAR_HALF_M = 600;
/** TASK-523 (Phase E): how long a frame builds the whole focus and the rest of the walk
 * (`backgroundBudget`): while the camera moves (or did within `CAMERA_STILL_MS`), some, so the
 * moving view keeps most of its frame rate while the place still loads; while it stands, what the
 * last frame's own work left idle of its interval, less `COMPLETE_SPARE_MS` (a frame the GPU holds
 * to 33 ms whose own work is 14 ms leaves the page 19 ms that delay it no further), within these
 * bounds. Once all is in, a frame builds nothing. */
const COMPLETE_MOVING_MS = 6,
  COMPLETE_STILL_MS = { least: 6, most: 12 },
  COMPLETE_SPARE_MS = 2,
  CAMERA_STILL_MS = 300;

/** `steps`, calling `stage` with each named part as the next begins (the build's heap readings,
 * TASK-523). A part runs from its label's first yield to the next label's, so a label names the
 * work after it: one yielded at a part's end names the next part's time. */
function* stagedSteps<T>(steps: Steps<T>, stage: (label: string) => void): Steps<T> {
  let last: unknown;
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    if (step.value !== last && typeof step.value === 'string') {
      if (typeof last === 'string' || last === undefined) stage(String(last ?? 'heights'));
      last = step.value;
    }
    yield step.value;
  }
}

/** TASK-523: the longest a slice of a sliced build (`setCityInSlices`) runs before the page gets
 * the thread back. */
const BUILD_SLICE_MS = 50;
/** TASK-523 (Phase E): the longest a sliced build waits for its first draw's programs. */
const PROGRAMS_WAIT_MS = 4000;

/** TASK-523: after each major part of a sliced build, this long with the thread idle, so the
 * collector's incremental and concurrent marking can finish and collect the part's garbage: on
 * the full square from a freshly collected heap, the build otherwise ran to 4 GB before its
 * first full collection. At most `BUILD_IDLE_TOTAL_MS` a build. Test builds read
 * `localStorage['cityflows.buildIdleMs']` (bench/region-perf.ts's A/B). */
const BUILD_IDLE_MS = 30,
  BUILD_IDLE_TOTAL_MS = 500;
const buildIdleMs = () => {
  if (import.meta.env.MODE !== 'test') return BUILD_IDLE_MS;
  const set = Number(globalThis.localStorage?.getItem('cityflows.buildIdleMs') ?? NaN);
  return Number.isFinite(set) ? set : BUILD_IDLE_MS;
};
/** The build's parts after which it rests (`BUILD_IDLE_MS`): its stages, and the geometry's
 * heaviest parts. */
const restsAfter = (stage: string) =>
  !stage.startsWith('geometry ') ||
  stage === 'geometry context' ||
  stage === 'geometry markings' ||
  stage === 'geometry canopies';

/** The next task: `scheduler.yield` where the browser has it (the slice keeps its place ahead of
 * other queued work), else a zero timeout. */
const nextTask = () => {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  return scheduler?.yield ? scheduler.yield() : new Promise<void>((done) => setTimeout(done, 0));
};

/** Unlit surfaces (rail paint, wires, sign faces, pedestrians) under `root` take the light a flat
 * surface receives, so they darken with the rest of the scene instead of glowing. */
function tintUnlit(root: Object3D, [r, g, b]: readonly [number, number, number]) {
  root.traverse((object) => {
    const material = (object as Partial<Mesh>).material;
    if (!material) return;
    for (const m of [material].flat())
      if ((m instanceof MeshBasicMaterial || m instanceof LineBasicMaterial) && !m.userData.lit) {
        const base = (m.userData.baseColor ??= m.color.clone()) as Color;
        m.color.setRGB(base.r * r, base.g * g, base.b * b);
      }
  });
}

/** What makes a tree look differ (casting a shadow is set on the trees as they are). */
const treeLookKey = (look: TreeLook) => JSON.stringify({ ...look, castShadow: undefined });

/** TASK-523 (Phase E): trees and night light points made before they join the scene. */
type DetailParts = {
  trees: { look: TreeLook; vegetation: ReturnType<typeof buildVegetation>; crowns: CrownTwins };
  night: Scene3D['night'];
};

/** TASK-523 (test builds): `steps`, logging each step over 50 ms with the build's part under way
 * (bench/region-perf.ts prints them), to find what still holds the page. */
function* loggedSteps<T>(steps: Steps<T>, part: () => string): Steps<T> {
  for (;;) {
    const start = performance.now();
    const step = steps.next();
    const ms = performance.now() - start;
    if (ms > 50) console.debug('[3d-step]', part(), String(step.value ?? ''), Math.round(ms));
    if (step.done) return step.value;
    yield step.value;
  }
}

/** `steps`, keeping in `longest[name]` the longest of their steps (ms). */
function* timedSteps<T>(
  name: string,
  steps: Steps<T>,
  longest: Record<string, number>,
  /** With it, the steps' whole time too (ms). */
  totals?: Record<string, number>,
): Steps<T> {
  for (;;) {
    const start = performance.now();
    const step = steps.next();
    const key = step.done ? `${name}:end` : `${name}:${String(step.value ?? '')}`;
    const spent = performance.now() - start;
    const ms = Math.round(spent);
    longest[key] = Math.max(longest[key] ?? 0, ms);
    if (totals) totals[name] = (totals[name] ?? 0) + spent;
    // TASK-523 (test builds): the refocus steps that hold a frame, for bench/region-perf.ts.
    if (import.meta.env.MODE === 'test' && ms > 50) console.debug('[3d-step] refocus', key, ms);
    if (step.done) return step.value;
    yield;
  }
}

/** TASK-523: a new focus, built (`Scene3D.focusSteps`) and waiting to be swapped in. */
type FocusParts = {
  geometry: NonNullable<Scene3D['geometry']>;
  palette: MapPalette;
  water: Water | undefined;
  labels: PreparedLabels;
  details: {
    details: ReturnType<typeof placeDetailsIn>;
    trees: Tree[];
    /** The wooded banks among 	rees (slopes.ts). */
    banks: number;
    street: ReturnType<typeof buildStreet>;
    placementMs: number;
    streetMs: number;
  };
  /** Phase E: made before the swap, so the swap only puts them in. */
  made: DetailParts;
};

/** TASK-523: a focus build under way (`Scene3D.followFocus`): the near square round a new aim,
 * built first and swapped in as soon as it is ready, or the whole focus after it. */
type FocusJob = {
  near: boolean;
  focus: Focus;
  /** The whole focus its trees and street furniture are placed in (placement caps its counts), so
   * those near the camera stay as they are when the whole focus follows. */
  placedIn: Focus;
  startMs: number;
  workMs: number;
  /** The longest slice: what the old focus's frames carry at most. */
  sliceMs: number;
  steps: Steps<Partial<FocusParts>>;
  /** A near square: when its geometry was swapped in (`focusSteps`). */
  geometryAt?: number;
  /** What it has made so far, freed if it is dropped (`disposeFocusParts`). */
  made: Partial<FocusParts>;
  /** The part of `focusParts` under way. */
  part: number;
  /** TASK-523 (close-up first): a near square's first part where the trees drawn miss the close
   * ring in view: the trees and street furniture of this square round the camera's ground point,
   * swapped in before the rest (`focusSteps`); `closeDone` once they are. */
  close?: Focus;
  closeDone?: boolean;
};

/** Frees what a focus build made that never joined the scene (a build dropped as the camera moved
 * on: what it had queued for upload goes from the queue with it). */
function disposeFocusParts(parts: Partial<FocusParts>) {
  const g = parts.geometry;
  if (g)
    for (const shape of [
      g.surfaces,
      g.slabs,
      g.markings,
      g.crossings,
      g.places,
      g.context.buildings,
      g.context.detailedBuildings,
      g.context.ground,
      ...(g.airside ?? []).map((a) => a.geometry),
    ])
      shape?.dispose();
  // As the scene frees its own (`removeWater`, `disposeFocused`, `disposeTrees`).
  if (parts.water)
    for (const mesh of [
      parts.water.body,
      parts.water.footprint,
      parts.water.surface,
      ...(parts.water.surface.children as Mesh<BufferGeometry, MeshLambertMaterial>[]),
    ]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  if (parts.details) disposeObject(parts.details.street.group);
  if (parts.made) {
    parts.made.trees.crowns.dispose();
    parts.made.trees.vegetation.group.traverse((object) => {
      if (object instanceof InstancedMesh) {
        object.geometry.dispose();
        (object.material as MeshLambertMaterial).dispose();
        object.dispose();
      }
    });
    for (const mesh of Object.values(parts.made.night ?? {})) disposeObject(mesh);
  }
}

/** TASK-529: the parts of a 3D city build (`Scene3D.buildCity`), in order. */
export const cityParts = [
  'roads',
  'rail',
  'stations',
  'bus stops and airfield',
  'overhead lines and parking',
  'footpaths',
  'trees',
  'street furniture',
  'buildings',
  'signals',
  'the ground',
  'labels',
];
/** TASK-529: the part of `cityParts` that begins at a label the build yields (`citySteps`)... */
const CITY_PART_AT: Record<string, number> = {
  released: 0,
  'track detail': 2,
  'bus stop places': 3,
  airside: 4,
  'walk signals': 9,
};
/** ...and the one that begins once a stage of the build has ended (`citySteps`'s `stage`). */
const CITY_PART_AFTER: Record<string, number> = {
  start: 0,
  geometry: 1,
  rail: 2,
  'transit, airside, parking': 5,
  footbridges: 6,
  details: 8,
  water: 10,
  labels: 11,
};

/** TASK-711: how often a labelled vehicle is tested for something hiding it from the camera. */
const hiddenCheckMs = 200;
/** An aircraft's label hangs from this far over its drawn origin, about its fuselage's top. */
const aircraftLabelLiftM = 6;

export class Scene3D {
  private readonly scene = new Scene();
  private readonly demand = new FrameDemand();
  private readonly invalidate = this.demand.invalidate;
  /** TASK-743: a build goes on at the next frame, which need not draw (`buildSlices`). */
  private sliceWanted = false;
  private vehicleAgeS = 0;
  private roadVehicleAgeS = 0;
  private colourByClass = false;
  private readonly renderer: WebGLRenderer;
  private readonly camera = new PerspectiveCamera(45, 1, 0.2, 50000);
  private readonly controls: MapControls;
  /** TASK-553: the camera target's height above the ground; 0 but in the lab's street view. */
  private targetLiftM = 0;
  private readonly observer: ResizeObserver;
  private readonly sun = new DirectionalLight(0xffffff, 0.95);
  // TASK-162: more sky, less sun: lighter, softer shadows for the flat Sonoma look.
  private readonly sky = new HemisphereLight(0xffffff, 0xd9dad6, 2);
  /** TASK-163, TASK-341: view-only lighting and quality; the Day preset reproduces the lights
   * above exactly, and the defaults (Balanced) the look before TASK-341. */
  private visual: VisualSettings = defaultVisual;
  private lightMinute = 0;
  private lightOrigin: LonLat | undefined;
  private light = sceneLight(defaultVisual, 0);
  /** The settings the built scene follows: trees, casters, shadow map and pixel ratio. */
  private treeLook = '';
  private trees: { trees: readonly Tree[]; groundAt: (p: Vec2) => number } | undefined;
  private furniture: Mesh[] = [];
  /** TASK-166: the canvas, land use, buildings, lots, place tints and paving follow the appearance. */
  private palette = mapPalettes.light;
  private builtPalette = mapPalettes.light;
  private lightKey = '';
  private streetLightsVisible = true;
  private night:
    | {
        lampPools: InstancedMesh;
        lampHalos: InstancedMesh;
        platformPools: InstancedMesh;
        signalHalos: InstancedMesh;
      }
    | undefined;
  /** TASK-183: street, station, stop and place names. */
  private readonly labels = new Labels3D(loadLabelAtlas());
  private readonly vehicles = new Vehicles3D();
  private readonly walkers = new Walkers3D();
  private walkSignals: ReturnType<typeof buildWalkSignals> | undefined;
  private pedestrians = true;
  private readonly selection = new Mesh(
    new BoxGeometry(1.18, 1.27, 1.44).translate(-0.5, 0.53, 0),
    new MeshBasicMaterial({ color: style.selection, wireframe: true }),
  );
  private content = new Group();
  private city: CompiledCity | undefined;
  private rail: ReturnType<typeof buildRail> | undefined;
  /** The rail's earthwork slopes, drawn as the ground they border (`paintEarthworks`). */
  private earthworks: Mesh | undefined;
  /** Road trenches and portals, and every tunnel's mouth. */
  private tunnels: ReturnType<typeof buildTunnels> | undefined;
  private railVisible = true;
  /** Plan v2 step 7: the data overlays drawn in the scene. */
  private readonly overlays = new Overlays3D();
  /** The garages and lots of the shown city, for the parking overlay's counts. */
  parkingSpots: readonly { idx: number; x: number; y: number; h: number; capacity: number }[] = [];
  /** Plan v2 step 4: the dashed edge of a polygon import. */
  private boundary: ReturnType<typeof boundaryLine> | undefined;
  private boundaryVisible = true;
  /** Plan v2 step 5: the camera's eased flight to a callout's place, while it lasts. */
  private flight:
    | { from: ReturnType<Scene3D['getView']>; to: ReturnType<Scene3D['getView']>; startMs: number }
    | undefined;
  private catenary: ReturnType<typeof buildCatenary> | undefined;
  /** Power lines' supports and wires (power.ts); none where the map has no power line. */
  private power: PowerMeshes | undefined;
  private overheadVisible = true;
  private trains: Trains3D | undefined;
  /** TASK-711: whether something hides each labelled vehicle, and when that was tested. */
  private readonly vehicleSight = new Map<string, { atMs: number; hidden: boolean }>();
  /** 3D track near the camera, over the rail paint (`track-detail.ts`). */
  private trackDetail: TrackDetail3D | undefined;
  private aircraft: Aircraft3D | undefined;
  /** TASK-316: airside ground vehicles. */
  private groundVehicles: GroundVehicles3D | undefined;
  /** TASK-318: real aircraft models, kept across cities once loaded. */
  private readonly aircraftModels = new AircraftModels();
  /** TASK-301: airfield lights, the aircraft the camera follows, and the aircraft animation's
   * wall clock (it stands still while the run is paused). */
  private airfieldLights: AirfieldLights3D | undefined;
  /** TASK-315: jet bridges, masts, stand boards and terminal glazing. */
  private apron: Apron3D | undefined;
  /** Wind turbines (turbines.ts), shown with the surroundings. */
  private turbines: Turbines3D | undefined;
  /** TASK-710: the vehicle the camera follows: the lag of the glide onto it (null before its
   * first frame), whether in the chase view, the labels' pacing and its pose in the last frame. */
  private followed: {
    target: FollowTarget;
    chase: boolean;
    lag: Vector3 | null;
    labels: FollowLabels;
    pose: FollowPose | null;
    lastMs: number;
    panPx: number;
  } | null = null;
  /** The user's pan (or a callout's flight) took the camera from the followed vehicle. */
  private followLeft = false;
  /** The labels are held for the follow (`FollowLabels.hold`), and placed at the next frame. */
  private followHold = false;
  private followPlace = false;
  /** The user holds the camera (the controls' start to end). */
  private userHolds = false;
  private aircraftFrameMs = performance.now();
  private stations: Stations3D | undefined;
  private tramStops: TramStops3D | undefined;
  private busStops: BusStops3D | undefined;
  private busStopsVisible = true;
  private levelCrossings: LevelCrossings3D | undefined;
  private crossingStates: Uint8Array | undefined;
  private trainTimeS = NaN;
  /** TASK-454: as `Scene.setStatefulTrains`. */
  statefulTrains = false;
  private selectedTrain: string | null = null;
  /** The trains as last posed (TASK-710: a followed train in a tunnel is not drawn). */
  private trainPoses: TrainPose[] = [];
  /** The moment those poses are of (a snapshot's, or the shown one), and the shown moment. */
  private trainPosesS = 0;
  private trainShownS = 0;
  private railSelection: string | undefined;
  private source: CityGeometry | undefined;
  private geometry: ReturnType<typeof buildGeometry> | undefined;
  /** TASK-523: the next focus, built a few milliseconds a frame while the last one draws. */
  /** `setCity`'s source as drawn (`withRoundaboutIslands`, terrain as set): one object a build,
   * so what is cached on it (the footbridge model) holds across a refocus (TASK-523). */
  private renderedSource: CityGeometry | undefined;
  /** When the last focus swap ended: the frame after it is timed (`afterSwapMs`). */
  private swappedAt: number | undefined;
  /** TASK-523 (Phase E): the rest of the walk, built after the first frame (`completionSteps`). */
  private completion: Steps<void> | undefined;
  /** TASK-523: the focus builds under way (`followFocus`): the near square round a new aim, and
   * the whole focus that follows it (set aside while a near square is built). */
  private nearJob: FocusJob | undefined;
  private wholeJob: FocusJob | undefined;
  /** TASK-523 (tiles): the corner of the focus's tile grid (`render/focus.ts` `TILE_M`), set by the
   * build round the first aim; undefined for a place built whole. */
  private tileOrigin: Vec2 | undefined;
  /** The tiles of the focus (`this.focus`, their box), nearest to the aim first as they are built. */
  private targetTiles: { i: number; j: number; key: string }[] = [];
  /** The tiles whose streets and buildings are in, and the one under way. */
  private builtTiles = new Map<string, BuiltTile>();
  private tileJob: TileJob | undefined;
  /** TASK-523 (tiles, rim): the rim pieces in (render/focus.ts `rimFocus`), by `rimKeys`, and
   * the one under way. */
  private rimPieces = new Map<string, BuiltTile>();
  private rimJob: (TileJob & { focus: Focus }) | undefined;
  /** TASK-523 (tiles): the model city's facade normals smoothed across the parts of a pool. */
  private seams: Partial<Record<PooledKind, FacadeSeams>> = {};
  /** Tile builds set aside for nearer ones (`advanceTiles`). */
  private parkedTiles: TileJob[] = [];
  /** Where the tiles are built round: the aim, led on while it moves (`aimLead`). */
  private tileAim: Vec2 | undefined;
  /** One geometry each kind (`TilePool`), shared by the tiles; the scene's geometry draws them. */
  private pools: Record<PooledKind, TilePool> | undefined;
  /** The focus whose water, labels, trees and street furniture are in (`wholeJob` builds them). */
  private detailTarget: Focus | undefined;
  /** The square whose trees and street furniture are drawn (the near square's, or the focus's). */
  private detailFocus: Focus | undefined;
  /** The focus the water and labels drawn were built for (the far water gives way inside it). */
  private waterFocus: Focus | undefined;
  /** Where the far lamps give way to the focus's own street lamps (`setHole`). */
  private lampHole: Focus | undefined;
  /** Test builds: how many tiles were built, and dropped before they were in. */
  private tileCounts = { built: 0, dropped: 0, removed: 0 };
  /** TASK-523 (close-up first): the camera's ground point and view this frame (`noteClose`). */
  private readonly closeView = {
    at: { x: 0, y: 0 },
    ground: 0,
    frustum: new Frustum(),
    matrix: new Matrix4(),
    box: new Box3(),
    point: new Vector3(),
    points: [] as Vec2[],
  };
  /** The square whose trees and street furniture are drawn (the near square's 600 m, its close
   * ring's, the whole focus's). */
  private treesKeep: Box | undefined;
  /** The trees and street furniture last placed in a whole focus beyond the 2D view's detail area
   * (`detailSteps`): a near square placed in it, and the whole focus after, place them once. */
  private placedFor: { key: string; details: ReturnType<typeof placeDetailsIn> } | undefined;
  /** Test builds: where a focus build's time goes (`focusSteps`, `detailSteps`). */
  private detailTotals: Record<string, number> | undefined;
  /** The focus aim of the last frames, for its speed (`aimLead`). */
  private aims: { x: number; y: number; t: number }[] = [];
  /** How long a near square's build takes from its start to its geometry's swap (a running mean). */
  private nearWallMs = 2000;
  /** Test builds' stage log for the build's second part (`citySteps`). */
  private completionStage: ((name: string) => void) | undefined;
  /** TASK-523: the far layer of a place built round the camera (far.ts). */
  private far:
    | {
        layer: FarLayer;
        buildings: Mesh;
        roads: Mesh;
        /** The place's street lamps beyond the focus (far-lights.ts). */
        lamps: ReturnType<typeof buildFarLamps>;
        lampPoints: Float32Array;
      }
    | undefined;
  /** Whether a tunnel or rail cutting opens the ground (`skipTrench`). */
  private opensGround = false;
  /** TASK-523: the objects made from the focus's geometry, which a refocus replaces. */
  private focused: Object3D[] = [];
  /** TASK-523: the focus's street furniture and night lights (`addFocusedDetail`). */
  private focusedDetails: Object3D[] = [];
  /** Lights over rail and tram platforms (a refocus draws the night lights again). */
  private platformPools: LightPoint[] = [];
  /** Signal poles, arms and boxes, which cast shadows with the furniture. */
  private signalPosts: InstancedMesh[] = [];
  /** TASK-523: where a place compiled by detail is built (`render/focus.ts`). */
  private focus: Focus | undefined;
  private vegetation: ReturnType<typeof buildVegetation> | undefined;
  private streetCounts: ReturnType<typeof placeStreet>['counts'] | undefined;
  private street: ReturnType<typeof buildStreet> | undefined;
  /** Allotment sheds and hedges (allotments.ts), shown with the buildings. */
  private allotments: AllotmentMeshes | undefined;
  /** Ground solar's panel tables near the target (solar.ts), shown with the buildings: placed the
   * first time a preset draws them; whether they are ready to draw in the style they were last
   * built in. */
  private solar:
    | { place: () => SolarField | undefined; field?: SolarField; style?: string; ready: boolean }
    | undefined;
  /** Chimneys, masts, towers, tanks, cooling towers and cranes (structures.ts), shown with the
   * buildings. */
  private structures: StructureMeshes | undefined;
  /** The chimneys and cooling towers giving off vapour (plumes.ts), and their plumes, made only
   * while a style that draws them (looks' `extras.plumes`: the model city) shows them. */
  private plumeEmitters: Emitter[] = [];
  private plumes: Plumes | undefined;
  private plumeMs = 0;
  /** Cliff faces and boulders (landforms.ts), shown with the surroundings. */
  private landforms: LandformMeshes | undefined;
  private paint: Mesh[] = [];
  private treeCounts: ReturnType<typeof placeTrees>['counts'] | undefined;
  private ground: Mesh<BufferGeometry, MeshLambertMaterial> | undefined;
  private terrainEnabled = true;
  private parkingStallsVisible = true;
  private parkingStalls?: Mesh;
  private renderedTerrain = true;
  private terrainGround: ReturnType<typeof buildTerrainGround> | undefined;
  private buildings: Mesh<BufferGeometry, MeshLambertMaterial> | undefined;
  private surroundings: Mesh<BufferGeometry, MeshLambertMaterial> | undefined;
  private surroundingsVisible = true;
  /** TASK-488: the lowered water and its banks, and the footprint the ground skips. */
  private water: ReturnType<typeof buildWater> | undefined;
  /** TASK-523: a place built round the camera's water beyond its focus (`buildFarWater`). */
  private farWater: Water | undefined;
  private buildingsVisible = true;
  private buildingDetails = true;
  private lamps: InstancedMesh | undefined;
  private selectedId: number | null = null;
  private selectedParking: number | null = null;
  private parking: Parking3D | undefined;
  private parkedCars: ParkedCars3D | undefined;
  private parkedSnapshot: ParkedCarsSnapshot | null = null;
  private parkedVisible = true;
  private selectedSpace: number | null = null;
  private parkingVisible = false;
  private parkingCounts: ArrayLike<number> | null = null;
  private signalCity: CompiledCity | null = null;
  /** TASK-170: the snapshot's signal states, in the displayed city's order. */
  private signalStates: SignalStates | undefined;
  /** TASK-523 (street): the signal states last coloured, node by node in the heads' order
   * (`signalCount` of them; none after a reset), and each head's node index in the loaded city
   * (-1: none), kept per loaded city and heads. */
  private signalCount = 0;
  private readonly signalNodes: number[] = [];
  private readonly signalPhases: number[] = [];
  private readonly signalStages: string[] = [];
  private readonly signalNexts: number[] = [];
  private signalIndex: { loaded: CompiledCity; heads: unknown; index: Int32Array } | null = null;
  private capture: { images: string[]; resolve: (images: string[]) => void } | null = null;
  /** TASK-510, tests only: the GPU time of each frame's draw, where the timer query exists. */
  private gpuTimer:
    | { gl: WebGL2RenderingContext; ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } }
    | null
    | undefined;
  private readonly gpuQueries: WebGLQuery[] = [];
  private gpuTime = { totalMs: 0, frames: 0 };
  private belowGround = false;
  private placesVisible = true;
  private walk:
    | Record<'sidewalks' | 'footways' | 'steps', Mesh<BufferGeometry, MeshLambertMaterial>>
    | undefined;
  private lotSurface: Mesh<BufferGeometry, MeshLambertMaterial> | undefined;
  private stripSurface: Mesh<BufferGeometry, MeshLambertMaterial> | undefined;
  private walkVisibility = { sidewalks: true, footways: true };
  private footbridges: Group | undefined;
  /** The people mover's guideways (monorail.ts). */
  private monorail: Group | undefined;
  /** TASK-519: whether bank paths dipped under decks open the ground. */
  private bankCuts = false;
  /** TASK-519: whether a point lies in a bank path's cut, where the ground is opened. */
  private inBankCut: ((p: Vec2) => boolean) | undefined;
  private basemap: Basemap3D | undefined;
  private tilesEnabled = defaultLayers.basemap;
  private lastRenderMs = performance.now();
  private readonly vehicleDetail = new VehicleDetailView();
  private shadowView = '';
  private compilePending = false;
  // TASK-400: the developer debug views; null draws the scene exactly as without them.
  private debug: DebugSettings | null = null;
  private debugKey = '';
  private debugPasses: DebugPasses | undefined;
  /** The drawn styles (docs/decisions/2026-12-08-map-styles.md). */
  private readonly styles: StylePass;
  /** The model city's puffy crowns beside the kit trees (crowns.ts). */
  private crowns: CrownTwins | undefined;
  private clearance:
    | {
        city: CompiledCity;
        source: CityGeometry;
        clear: ReturnType<typeof vegetationClearance>;
      }
    | undefined;
  /** TASK-510, TASK-511: the current weather, the one source for the sky, the air, the light, the
   * clouds, the rain or snow, and TASK-512's water. Visual only. */
  weather: Weather = fairWeather;
  /** TASK-511: the weather's cloud layer and its rain or snow. */
  private readonly clouds = new Clouds();
  private readonly precipitation = new Precipitation();
  /** The simulation time the clouds last drifted to. */
  private cloudTimeS = 0;
  private readonly reducedMotion =
    typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  /** The sky behind Standard's scene (TASK-510). */
  private readonly skyDome = new SkyDome();
  /** Whether Standard drew into the frame target for the focal blur, last frame. */
  private framed = false;
  /** Whether the last build ran to its end (TASK-523: a sliced build can be dropped half way). */
  private built = false;
  /** How built up the ground is, for the model city's lawns, and the features it came from. */
  private density: { features: unknown; built: BuiltDensity | undefined } | undefined;
  /** The model city's light grid (light-grid.ts), from the street lamps and the built density. */
  private lightGrid:
    { lamps: unknown; built: unknown; far: unknown; grid: LightGrid | undefined } | undefined;
  /** TASK-523: the next light grid of a place compiled by detail, made a piece a frame. */
  private lightGridBuild:
    | { lamps: unknown; built: unknown; far: unknown; steps: Steps<LightGrid | undefined> }
    | undefined;
  /** TASK-524: the water and snow lying (wet-snow.ts), when they last moved, whether they draw and
   * are still moving, and when the scene's materials were last looked over for them. */
  private surfaces: SurfaceState | undefined;
  private surfaceMs = 0;
  private surfacesOn = false;
  /** TASK-524: where water drains and snow is cleared round the view, drawn while either lies. */
  private drain: DrainMap | undefined;
  private drainFrom: { sources: DrainSources; version: string; ms: number } | undefined;
  /** TASK-524: the snow-banks beside the cleared walks and roads, built when snow first lies. */
  private snowBanks: SnowPiles | undefined;
  /** TASK-524: the snow lying on the roofs, built round the view when snow first lies. */
  private roofSnow: RoofSnow | undefined;
  private surfacesMoving = false;
  private surfacesMarkedMs = -Infinity;
  /** TASK-512: the weather whose wind and rain the water's waves were last set for. */
  private waterWeather: Weather | undefined;
  private farWeather: Weather | undefined;
  private farReflective = false;
  /** TASK-512: the scene the water reflects, and whether the water is reflective, reflects the
   * scene and shows its moving waves, as the last frame drew it. */
  private readonly reflection = new WaterReflection();
  private waterLook = { reflective: false, scene: false, moving: false, plane: 0 };
  /** The drawn styles' water: metres to the bank, made when their reflective water first shows. */
  private shore: { water: Water; grid: ReturnType<typeof shoreDistance> } | undefined;
  private waterFrameMs = 0;
  private readonly frustum = new Frustum();
  /** The model city's ground cover (ground-cover.ts) round `centre`, for the climate, season and
   * features of `key`; and the one being built to replace it, a few milliseconds a frame. */
  private cover: (GroundCover & { centre: Vec2; key: unknown[] }) | undefined;
  private coverBuild:
    | {
        steps: Steps<GroundCover>;
        centre: Vec2;
        key: unknown[];
        /** Built, and its programs compiling (`ready` once they are). */
        built?: GroundCover;
        ready?: boolean;
      }
    | undefined;
  /** Crop plants near the target (crops.ts), in every style; the next set while it is built. */
  private crops: (Crops & { centre: Vec2; key: unknown[] }) | undefined;
  private cropBuild:
    | { steps: Steps<Crops>; centre: Vec2; key: unknown[]; built?: Crops; ready?: boolean }
    | undefined;
  /** What was taken out of the scene this frame, disposed after the frame is drawn: the
   * replacements' materials then share its programs instead of compiling them again. */
  private retired: (() => void)[] = [];
  /** The style extras being built to replace `styleExtras`, a few milliseconds a frame. */
  private extrasBuild: ExtrasBuild | undefined;
  /** A drawn style's roof props, signs and greenery, around `centre` in `season`. */
  private styleExtras: StyleExtras | undefined;
  /** TASK-523: the focus swapped since `styleExtras` were built (`swapFocus`): they are built again
   * round it, the last showing until they are in. */
  private extrasStale = false;
  private debugHeightsOf:
    { city: CompiledCity; geometry: unknown; heights: DebugHeights } | undefined;
  private readonly restoreContext = () => {
    this.renderer.setClearColor(this.light.background);
    this.rail?.paintCache.reset();
    this.shadowView = '';
    this.invalidate();
  };

  constructor(private readonly canvas: HTMLCanvasElement) {
    const renderer = (this.renderer = new WebGLRenderer({
      canvas,
      antialias: true,
      stencil: true,
      // A hint only: on a Windows laptop with two GPUs set to "Let Windows decide", the browser
      // still drew on its built-in Intel graphics with it (an RTX 5070 laptop, 2026-12-24); the
      // system's per-app graphics setting decides, which the Look panel suggests (`integratedGpu`).
      powerPreference: 'high-performance',
    }));
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    renderer.setClearColor(style.background);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    renderer.setOpaqueSort(opaqueOrder);
    renderer.toneMapping = toneMappings[this.visual.toneMapping];
    this.styles = new StylePass(renderer, this.camera);
    canvas.dataset.style = 'standard';
    this.scene.add(
      this.sky,
      this.sun,
      this.sun.target,
      this.content,
      this.vehicles.group,
      this.walkers.mesh,
      this.selection,
      this.labels.group,
      this.overlays.group,
      this.skyDome.mesh,
      this.clouds.group,
      this.precipitation.mesh,
    );
    this.selection.visible = false;
    this.selection.material.userData.lit = true;
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.00008;
    this.sun.shadow.normalBias = 0.05;
    this.sun.shadow.camera.layers.enable(vehicleShadowLayer);
    // TASK-512: the reflected scene is lit as the scene is.
    reflect(this.sky, this.sun);
    this.controls = new MapControls(this.camera, canvas);
    this.controls.addEventListener('change', this.invalidate);
    // A gesture takes the camera back from a callout's flight.
    this.controls.addEventListener('start', () => {
      this.flight = undefined;
      // No label placement while the camera is held (labels.ts `setInteracting`).
      this.userHolds = true;
      this.labels.setInteracting(true);
    });
    this.controls.addEventListener('end', () => {
      this.userHolds = false;
      this.labels.setInteracting(this.followHold);
    });
    this.controls.minPolarAngle = (5 * Math.PI) / 180;
    this.controls.maxPolarAngle = maxPolarAngle;
    this.controls.minDistance = 10;
    this.controls.maxDistance = 40000;
    this.controls.zoomToCursor = true;
    this.controls.screenSpacePanning = false;
    this.controls.enableDamping = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    this.resize();
    canvas.addEventListener('webglcontextrestored', this.restoreContext);
    canvas.dataset.view = '3d';
    if (import.meta.env.MODE === 'test') canvas.dataset.frames = '0';
  }

  private resize() {
    const width = Math.max(1, this.canvas.clientWidth),
      height = Math.max(1, this.canvas.clientHeight);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }

  setCity(city: CompiledCity, source: CityGeometry, terrainEnabled = this.terrainEnabled) {
    finish(this.citySteps(city, source, terrainEnabled));
    // The whole focus of a place built round the camera, at once (`followFocus` builds it a
    // slice a frame).
    if (this.tileOrigin && this.focus) {
      // TASK-523 (tiles): all its tiles, then its water, labels, trees and street furniture.
      this.finishTiles();
      const job = this.startJob(false, this.focus.centre, this.focus);
      if (job) this.endJob(job, finish(job.steps));
    } else if (this.focus && this.focusHalf() < FOCUS_HALF_M) {
      const job = this.startJob(false, this.focus.centre);
      if (job) this.endJob(job, finish(job.steps));
    }
    const completion = this.completion;
    if (completion) {
      finish(completion);
      if (this.completion === completion) this.completion = undefined;
    }
    this.markComplete();
  }

  /** TASK-523: `setCity` a slice at a time, `sliceMs` a task, yielding to the page between: on the
   * full square the build was one task of 20 to 25 s, a frozen page and a main thread whose
   * collector could not run until its end. Resolves false if `cancelled` says so before the end
   * (the scene is then half built: `built` stays false and the next `setCity` starts over). */
  async setCityInSlices(
    city: CompiledCity,
    source: CityGeometry,
    terrainEnabled: boolean,
    cancelled: () => boolean,
    sliceMs = BUILD_SLICE_MS,
  ): Promise<boolean> {
    const steps =
      import.meta.env.MODE === 'test'
        ? loggedSteps(this.citySteps(city, source, terrainEnabled), () => this.buildStage)
        : this.citySteps(city, source, terrainEnabled);
    const idleMs = buildIdleMs();
    let rested = 0,
      stage = this.buildStage;
    for (;;) {
      if (cancelled()) return false;
      if (advance(steps, sliceMs)) {
        // The programs the first draw takes, for up to `PROGRAMS_WAIT_MS` (`citySteps`).
        const ready = this.programsReady;
        this.programsReady = undefined;
        if (ready)
          await Promise.race([
            ready,
            new Promise<void>((done) => setTimeout(done, PROGRAMS_WAIT_MS)),
          ]);
        return !cancelled();
      }
      if (
        this.buildStage !== stage &&
        restsAfter(this.buildStage) &&
        idleMs > 0 &&
        rested < BUILD_IDLE_TOTAL_MS
      ) {
        const ms = Math.min(idleMs, BUILD_IDLE_TOTAL_MS - rested);
        rested += ms;
        await new Promise<void>((done) => setTimeout(done, ms));
      } else await nextTask();
      stage = this.buildStage;
    }
  }

  /** TASK-529: `setCity` a part at a time, for the loading screen. It yields the name of each part
   * in `cityParts` as that part begins (read off the build's own stages, `citySteps`), and nothing
   * (`undefined`) within a part; the caller spreads it over frames. Nothing else may be asked of
   * the view between its yields. `precompile`: it ends once the programs the first draw takes are
   * compiled (`programsReady`, for up to `PROGRAMS_WAIT_MS`). As with `setCityInSlices`, the rest
   * of a focus is built after, a few milliseconds a frame (`advanceBuilds`).
   *
   * TASK-523 (Phase E): a number is a rest, the milliseconds the caller leaves the thread idle
   * before asking for more: `setCityInSlices`'s rests after its parts (`restsAfter`), so the
   * collector can take each part's garbage, and 0 (the frame's slice ends) while it waits for the
   * programs, which compile off the thread. */
  *buildCity(
    city: CompiledCity,
    source: CityGeometry,
    terrainEnabled = this.terrainEnabled,
    precompile = false,
  ): Generator<string | number | undefined> {
    let part = -1;
    const begin = (index: number | undefined) => {
      if (index === undefined || index <= part) return undefined;
      part = index;
      return cityParts[index];
    };
    const steps =
      import.meta.env.MODE === 'test'
        ? loggedSteps(this.citySteps(city, source, terrainEnabled), () => this.buildStage)
        : this.citySteps(city, source, terrainEnabled);
    const idleMs = buildIdleMs();
    let rested = 0,
      stage = this.buildStage;
    for (;;) {
      const step = steps.next();
      if (step.done) break;
      yield begin(
        Math.max(
          typeof step.value === 'string' ? (CITY_PART_AT[step.value] ?? -1) : -1,
          CITY_PART_AFTER[this.buildStage] ?? -1,
        ),
      );
      if (
        this.buildStage !== stage &&
        restsAfter(this.buildStage) &&
        idleMs > 0 &&
        rested < BUILD_IDLE_TOTAL_MS
      ) {
        const ms = Math.min(idleMs, BUILD_IDLE_TOTAL_MS - rested);
        rested += ms;
        yield ms;
      }
      stage = this.buildStage;
    }
    const ready = this.programsReady;
    this.programsReady = undefined;
    if (!precompile || !ready) return;
    let compiled = false;
    const done = () => (compiled = true);
    void Promise.race([ready, new Promise<void>((end) => setTimeout(end, PROGRAMS_WAIT_MS))]).then(
      done,
      done,
    );
    while (!compiled) yield 0;
  }

  /** TASK-523 (Phase E): the programs requested at the build's end (`citySteps`). */
  private programsReady: Promise<unknown> | undefined;

  /** The part of the build under way (`setCityInSlices`), for the page's progress line. */
  buildStage = '';
  /** TASK-523 (Phase E): the part of the completion under way, for test builds' step log. */
  private completionPart = '';

  /** TASK-523: what a place built round the camera builds beside its frames while the 3D view
   * draws (so not in 2D), nearest first: the near square round a new aim (`NEAR_BUDGET_MS` a
   * frame), then the whole focus round it, then the rest of the walk (`backgroundBudget`). Each
   * focus build swaps its streets and buildings in first, then its trees and street furniture
   * (`focusSteps`). A move keeps what is done: the walk goes on after, and a whole focus that
   * still holds the aim after its near square is built. */
  private advanceBuilds(now: number) {
    this.completionMs = 0;
    // Not in the frame that compiles (the build's first): that frame is the first one seen.
    if (this.compilePending) return;
    if (this.tileOrigin) {
      this.noteClose();
      if (import.meta.env.MODE === 'test') this.markClose();
    }
    this.followFocus(now);
    const aim = this.tileOrigin && this.tileAim;
    const moving = now - this.cameraMovedMs < CAMERA_STILL_MS;
    const nearMs = moving ? NEAR_BUDGET_MS.moving : NEAR_BUDGET_MS.still;
    // TASK-523 (close-up first): the close ring in view first, its tiles, then its trees and
    // street furniture (the near square's build begins with them), then the style's roofs and
    // props there (`updateStyleExtras` builds them in this frame). TASK-523 (tiles): then the
    // tiles near the aim, the near square's water, labels, trees and street furniture, the rest of
    // the tiles, the whole focus's, and the walk.
    const close = this.nearJob?.close && !this.nearJob.closeDone ? this.nearJob : undefined;
    const job = this.nearJob ?? (aim && this.nextTile(aim, 'all') ? undefined : this.wholeJob);
    if (aim && this.advanceTiles(aim, 'close', this.closeBudget())) {
      this.markComplete();
    } else if (close) {
      this.advanceJob(close, this.closeBudget());
    } else if (aim && this.extrasBuild?.near && !this.extrasBuild.built) {
      // The frame's building time is the close ring's roofs and props'.
    } else if (aim && this.advanceTiles(aim, 'near', nearMs)) {
      this.markComplete();
    } else if (job) {
      this.advanceJob(job, job.near ? nearMs : this.backgroundBudget(now));
    } else if (aim && this.advanceTiles(aim, 'all', this.backgroundBudget(now))) {
      this.markComplete();
    } else if (aim && this.advanceRim(this.backgroundBudget(now))) {
      this.markComplete();
    } else if (this.completion) {
      const completion = this.completion;
      if (advance(completion, this.backgroundBudget(now)) && this.completion === completion) {
        this.completion = undefined;
        this.markComplete();
      }
    } else return;
    this.completionMs = performance.now() - now;
    this.invalidate();
  }

  /** Builds `job` for up to `budgetMs`, and swaps it in once it is done. */
  private advanceJob(job: FocusJob, budgetMs: number) {
    const start = performance.now();
    const built = advance(job.steps, budgetMs);
    const sliceMs = performance.now() - start;
    job.workMs += sliceMs;
    job.sliceMs = Math.max(job.sliceMs, sliceMs);
    if (built) this.endJob(job, built.value);
  }

  /** TASK-523 (close-up first): how long a frame builds the close ring (`CLOSE_BUDGET_MS`). */
  private closeBudget() {
    return performance.now() - this.cameraMovedMs < CAMERA_STILL_MS
      ? CLOSE_BUDGET_MS.moving
      : CLOSE_BUDGET_MS.still;
  }

  /** TASK-523 (Phase E): how long a frame builds what is not urgent: while the camera moves (or
   * did within `CAMERA_STILL_MS`), `COMPLETE_MOVING_MS`, so the moving view keeps its frame rate;
   * while it stands, what the last frame's own work left idle of its interval, less
   * `COMPLETE_SPARE_MS`, within `COMPLETE_STILL_MS`. */
  private backgroundBudget(now: number) {
    if (now - this.cameraMovedMs < CAMERA_STILL_MS) return COMPLETE_MOVING_MS;
    return Math.min(
      COMPLETE_STILL_MS.most,
      Math.max(
        COMPLETE_STILL_MS.least,
        this.frameIntervalMs - this.frameWorkMs - COMPLETE_SPARE_MS,
      ),
    );
  }

  /** TASK-523: the build's second part is done once the whole focus round the aim and the whole
   * walk are in (`data-complete`; it stays so while later moves build their focus). */
  private markComplete() {
    if (this.nearJob || this.wholeJob || this.completion) return;
    if (this.tileOrigin) {
      if (this.tileJob || this.builtTiles.size < this.targetTiles.length) return;
      if (this.rimMissing()) return;
      if (!sameBox(this.detailTarget, this.focus)) return;
    } else if (this.focus && this.focusHalf() < FOCUS_HALF_M) return;
    this.canvas.dataset.complete = 'true';
    this.completionStage?.('complete');
    this.completionStage = undefined;
  }

  /** Half the side of the square drawn in detail. */
  private focusHalf() {
    return this.focus ? (this.focus.maxX - this.focus.minX) / 2 : 0;
  }

  /** TASK-523: what the view builds beside its frames (`advanceBuilds`), for its progress line:
   * the phase, what of it is under way, and the parts built of all still to come in order (the
   * near square's `focusParts`, the whole focus's after them, then the walk), so the count goes
   * on from the near square to the whole focus rather than starting again. */
  buildProgress():
    { phase: 'near' | 'whole' | 'walk'; now: string; done: number; total: number } | undefined {
    const walk = this.completion ? 1 : 0;
    const job = this.nearJob ?? this.wholeJob;
    if (this.tileOrigin) {
      // TASK-523 (tiles): the focus's tiles, then its water, labels, trees and street furniture.
      const tiles = this.targetTiles.length;
      const built = this.targetTiles.filter((t) => this.builtTiles.has(t.key)).length;
      const set = job ? job.part : sameBox(this.detailTarget, this.focus) ? focusParts.length : 0;
      const total = tiles + focusParts.length + walk;
      const done = built + set;
      if (done === tiles + focusParts.length && !walk) return undefined;
      const aim = this.tileAim ?? this.focus!.centre;
      const near = !!this.nextTile(aim, 'near');
      if (built < tiles && (near || !job))
        return { phase: near ? 'near' : 'whole', now: focusParts[0]!, done, total };
      if (job) return { phase: 'whole', now: focusParts[job.part]!, done, total };
      return { phase: 'walk', now: 'footpaths', done, total };
    }
    const total = 2 * focusParts.length + walk;
    if (job)
      return {
        phase: job.near ? 'near' : 'whole',
        now: focusParts[job.part]!,
        done: (job.near ? 0 : focusParts.length) + job.part,
        total,
      };
    if (walk) return { phase: 'walk', now: 'footpaths', done: total - 1, total };
    return undefined;
  }

  /** TASK-523 (Phase E): when the camera last moved, and the last frame's own work (without the
   * completion's), for the completion's budget. */
  private cameraMovedMs = -Infinity;
  private cameraPose = '';
  private frameWorkMs = 0;
  /** From the last frame's start to this one's. */
  private frameIntervalMs = 0;
  private lastFrameStartMs = -Infinity;
  private completionMs = 0;

  /** Notes the moment the camera moved, if it did since the last frame. */
  private noteCameraMove(now: number) {
    const { position: p, quaternion: q } = this.camera;
    const pose = `${p.x},${p.y},${p.z},${q.x},${q.y},${q.z},${q.w}`;
    if (pose !== this.cameraPose) this.cameraMovedMs = now;
    this.cameraPose = pose;
  }

  private *citySteps(
    city: CompiledCity,
    source: CityGeometry,
    terrainEnabled: boolean,
  ): Steps<void> {
    city = paintedCity(city);
    // TASK-555: garages the map leaves unlabelled are drawn as garages (garage-doors.ts).
    source = withUnlabelledGarages(source);
    this.terrainEnabled = terrainEnabled;
    if (
      this.city === city &&
      this.source === source &&
      this.renderedTerrain === this.terrainEnabled &&
      this.builtPalette === this.palette &&
      this.built
    )
      return;
    this.built = false;
    this.invalidate();
    // TASK-523: the old scene goes whole, and the page has a turn, before the new one is made:
    // a rebuild after the walk detail moved held both scenes at once (4.98 GB on the region).
    const changed = this.city !== city;
    this.releaseCity();
    const start = performance.now();
    // TASK-523: the JS heap after each part of the build (test builds; the region harness reads
    // `buildStages`: name, ms, MB including garbage not yet collected).
    const stages: [string, number, number][] = [];
    const stage = (name: string) => {
      this.buildStage = name;
      this.canvas.dataset.buildStage = name;
      if (import.meta.env.MODE !== 'test') return;
      const memory = (performance as { memory?: { usedJSHeapSize: number } }).memory;
      stages.push([
        name,
        Math.round(performance.now() - start),
        Math.round((memory?.usedJSHeapSize ?? 0) / 1e6),
      ]);
      // As it goes, so a build that dies still names its last part (bench/region-perf.ts).
      console.debug('[3d-build]', ...stages.at(-1)!);
    };
    if (changed) {
      this.vehicles.clear();
      this.walkers.mesh.count = 0;
      this.parkedSnapshot = null;
    }
    stage('start');
    yield 'released';
    this.city = city;
    // TASK-523: a place compiled by detail is built round the camera (render/focus.ts).
    const whole = city.detail ? focusAround(this.focusAim()) : undefined;
    // TASK-523 (tiles): the focus is built a tile at a time on a grid laid from its first corner;
    // the first frame draws the tiles round its centre, the water, labels, trees and street
    // furniture of the square `first` (`NEAR_HALF_M`); the rest follow nearest first.
    this.dropTiles();
    this.tileOrigin = whole && { x: whole.minX, y: whole.minY };
    this.focus = whole;
    const first = whole && focusAround(whole.centre, NEAR_HALF_M + FOCUS_FADE_M);
    this.waterFocus = first;
    this.detailFocus = first;
    if (whole) {
      this.canvas.dataset.focusHalf = String(FOCUS_HALF_M);
      this.canvas.dataset.focus = `${whole.centre.x.toFixed(0)},${whole.centre.y.toFixed(0)}`;
      this.canvas.dataset.detailFocus = `${this.canvas.dataset.focus},${NEAR_HALF_M + FOCUS_FADE_M}`;
    }
    const near = whole && focusAround(whole.centre, NEAR_HALF_M);
    this.canvas.dataset.complete = String(!near);
    // TASK-588: as drawn, its airport's terminal buildings marked (render/terminals.ts).
    const renderedSource = withTerminals(
      withPlatformRoofs(
        withRoundaboutIslands(this.terrainEnabled ? source : { ...source, terrain: undefined }),
      ),
    );
    this.renderedSource = renderedSource;
    this.builtPalette = this.palette;
    const geometry = (this.geometry = yield* stagedSteps(
      whole
        ? this.tiledGeometrySteps(city, renderedSource, focusAround(whole.centre, TILE_M * 2 - 1))
        : buildGeometrySteps(
            city,
            renderedSource,
            Boolean(renderedSource.terrain),
            this.palette,
            undefined,
          ),
      (label) => stage(`geometry ${label}`),
    ));
    stage('geometry');
    yield;
    const terrain = geometry.heights.terrain;
    this.platformPools = [];
    // Its parts' heap and time too, as the geometry's.
    this.rail = yield* stagedSteps(
      buildRailSteps(city, renderedSource, geometry.heights),
      (label) => stage(`rail ${label}`),
    );
    // On terrain the ground made below (and its tiles) leaves the rail cuttings open.
    openGround(terrain, this.rail.openedGround);
    this.earthworks = undefined;
    this.paintEarthworks(renderedSource);
    yield;
    this.tunnels = yield* stagedSteps(
      buildTunnelsSteps(city, geometry.heights, this.rail.heights),
      (label) => stage(`tunnels ${label}`),
    );
    const cutting = this.rail.group.getObjectByName('rail cutting footprint');
    if (cutting) markTrench(cutting as Mesh);
    this.opensGround = this.tunnels.opensGround || this.rail.opensGround;
    stage('rail');
    yield 'rail end';
    this.content.add(this.tunnels.group);
    this.canvas.dataset.tunnels = JSON.stringify(this.tunnels.counts);
    const rise = this.rail.heights ? trackRise(city, this.rail.heights) : undefined;
    this.trackDetail = rise && new TrackDetail3D(city, geometry.heights, this.rail.heights!, rise);
    if (this.trackDetail) {
      this.rail.group.add(this.trackDetail.group, this.trackDetail.samples);
      fadePaint(this.rail.paint.material, this.trackDetail.radius);
    }
    // TASK-523: each of these a step of its own; together they held the page 0.55 s.
    yield 'track detail';
    this.crossingStates = undefined;
    if (city.rail) {
      const table = trainTimetable(city.rail);
      this.trains = new Trains3D(
        city.rail,
        geometry.heights,
        this.rail.heights!,
        railTimetable(city.rail),
        city.drivingSide,
        rise,
        {
          rail: railBrand(renderedSource, 'rail'),
          metro: railBrand(renderedSource, 'metro'),
          tram: railBrand(renderedSource, 'tram'),
        },
      );
      this.content.add(this.trains.group);
      yield 'trains';
      const furniture = placeStationFurniture(
        city,
        renderedSource,
        platformSlabs(city.rail, this.rail.heights!, rise!),
      );
      this.stations = new Stations3D(furniture, city.rail, table, geometry.heights);
      this.content.add(this.stations.group);
      yield 'stations';
      const tramStops = placeTramStops(city, renderedSource, furniture.slabs);
      this.tramStops = new TramStops3D(tramStops, geometry.heights);
      this.content.add(this.tramStops.group);
      // Illuminated name boards and screens stay lit after dark; other unlit faces are shaded.
      for (const mesh of [
        ...this.stations.panels,
        ...this.stations.displays.map((d) => d.mesh),
        ...this.tramStops.panels,
      ])
        for (const material of [mesh.material].flat())
          if (material instanceof MeshBasicMaterial) material.userData.lit = true;
      this.platformPools = this.stations.platforms.lights(city, tramStops);
      this.levelCrossings = new LevelCrossings3D(
        city.rail.facilities ?? [],
        geometry.heights,
        city.rail,
      );
      this.content.add(this.levelCrossings.group);
      yield 'stops, crossings';
    } else this.trains = this.stations = this.tramStops = this.levelCrossings = undefined;
    const busStops = city.transit ? placeBusStops(city, source) : undefined;
    yield 'bus stop places';
    this.busStops = busStops ? new BusStops3D(busStops, city, geometry.heights) : undefined;
    if (this.busStops) this.content.add(this.busStops.group);
    yield 'bus stops';
    this.applyBusStops();
    this.trainTimeS = NaN;
    this.railSelection = undefined;
    // TASK-298: aircraft, at the airfield's elevation (the middle of its first runway).
    const runway = city.airside?.runways[0];
    const middle = runway?.line[Math.floor(runway.line.length / 2)];
    const airfieldM = middle ? terrain.groundAt(middle.x, middle.y) : 0;
    this.aircraft = city.airside
      ? new Aircraft3D(airfieldM, this.aircraftModels, this.invalidate)
      : undefined;
    if (this.aircraft) this.content.add(this.aircraft.group);
    this.groundVehicles = city.airside ? new GroundVehicles3D(airfieldM) : undefined;
    if (this.groundVehicles) this.content.add(this.groundVehicles.group);
    this.apron =
      city.airside && source.airport
        ? new Apron3D(source.airport, city.airside, renderedSource.context, airfieldM, (x, y) =>
            terrain.groundAt(x, y),
          )
        : undefined;
    if (this.apron) this.content.add(this.apron.group);
    this.airfieldLights = city.airside
      ? new AirfieldLights3D(city.airside, source.airport?.approachAids, (x, y) =>
          terrain.groundAt(x, y),
        )
      : undefined;
    if (this.airfieldLights) this.content.add(this.airfieldLights.group);
    const contextFeatures = renderedSource.context?.features ?? [];
    this.turbines = contextFeatures.some((f) => f.class === 'wind_turbine')
      ? new Turbines3D(contextFeatures, (x, y) => terrain.groundAt(x, y))
      : undefined;
    if (this.turbines) {
      this.turbines.setWind(this.weather);
      this.content.add(this.turbines.group);
    }
    this.canvas.dataset.turbines = this.turbines ? JSON.stringify(this.turbines.counts()) : '';
    yield 'turbines';
    this.content.add(this.rail.group);
    yield 'airside';
    this.catenary = buildCatenary(city, geometry.heights, this.rail.heights, rise);
    this.catenary.setBelowGround(this.belowGround);
    this.content.add(this.catenary.group);
    this.power = buildPower(renderedSource.context?.features ?? [], (x, y) =>
      terrain.groundAt(x, y),
    );
    if (this.power) this.content.add(this.power.group);
    this.canvas.dataset.power = this.power ? JSON.stringify(this.power.counts) : '';
    this.setRail(this.railVisible);
    yield 'catenary';
    this.parking = new Parking3D(city, (p) => terrain.groundAt(p.x, p.y));
    // Plan v2 step 7: the garages and lots the parking overlay counts, largest first.
    this.parkingSpots = city.parking
      .filter((f) => f.kind !== 'roadside' && f.capacity > 0)
      .sort((a, b) => b.capacity - a.capacity || a.idx - b.idx)
      .map((f) => ({
        idx: f.idx,
        x: f.centroid.x,
        y: f.centroid.y,
        h: terrain.groundAt(f.centroid.x, f.centroid.y) + 2,
        capacity: f.capacity,
      }));
    this.parking.group.visible = this.parkingVisible;
    this.parking.setCounts(this.parkingCounts);
    this.content.add(this.parking.group);
    yield 'parking';
    const region = vehicleRegion(source);
    this.vehicles.setRegion(region);
    this.parkedCars = new ParkedCars3D(
      city,
      geometry.heights,
      this.vehicles.models,
      region,
      first ?? this.focus,
    );
    this.parkedCars.group.visible = this.parkedVisible;
    this.parkedCars.setStyle(this.getView().zoom, this.colourByClass);
    this.parkedCars.setSnapshot(this.parkedSnapshot);
    this.content.add(this.parkedCars.group);
    this.updateParkedDataset();
    yield 'parked cars';
    if (this.source?.geo !== source.geo || this.renderedTerrain !== this.terrainEnabled) {
      this.basemap?.destroy();
      // TASK-461: a generated city lies nowhere on the map, so it has no tiles.
      this.basemap =
        source.geo && source.geo.source.kind !== 'generated'
          ? new Basemap3D(source.geo, terrain)
          : undefined;
      if (this.basemap) {
        this.basemap.group.visible = this.tilesEnabled;
        this.scene.add(this.basemap.group);
      }
    }
    this.source = source;
    this.renderedTerrain = this.terrainEnabled;
    const add = (shape: BufferGeometry, color: number, shadow = true) =>
      this.addMesh(shape, color, shadow);
    this.focused = [];
    this.focusedDetails = [];
    stage('transit, airside, parking');
    yield;
    this.addSurfaces(city, geometry);
    const walk = yield* buildWalkSteps(
      city,
      renderedSource,
      geometry.heights,
      this.tunnels.rings,
      near && walkLinksIn(city, near),
    );
    this.walk = {
      sidewalks: add(walk.sidewalks, this.palette.walk.sidewalk, false),
      footways: add(walk.footways, this.palette.walk.footway, false),
      steps: add(walk.steps, this.palette.walk.steps, false),
    };
    this.walk.sidewalks.renderOrder = this.walk.footways.renderOrder = flatOrder.walk;
    this.walk.steps.renderOrder = flatOrder.walkSteps;
    stage('walk');
    yield;
    // TASK-523 (Phase E): what is in the scene so far uploaded now, a share a step, so the GPU
    // process takes it in while the rest is built rather than in the first frame.
    yield* this.uploadBuiltSteps();
    stage('uploads');
    const footbridges = yield* stagedSteps(
      buildFootbridgesSteps(city, renderedSource, geometry.heights),
      (label) => stage(`footbridges ${label}`),
    );
    this.footbridges = footbridges.group;
    this.bankCuts = footbridges.opensGround;
    this.inBankCut = footbridges.inCut;
    this.content.add(footbridges.group);
    this.canvas.dataset.footbridges = JSON.stringify(footbridges.counts);
    const monorail = buildMonorail(city, renderedSource, geometry.heights, this.rail.heights);
    this.monorail = monorail?.group;
    if (monorail) {
      monorail.group.visible = this.railVisible;
      this.content.add(monorail.group);
      this.canvas.dataset.monorail = JSON.stringify(monorail.counts);
    } else delete this.canvas.dataset.monorail;
    this.setWalkLayers(this.walkVisibility.sidewalks, this.walkVisibility.footways);
    // TASK-523: the walk, rail passages and footbridges are built; a refocus needs no walk shapes.
    forgetWalkGeometry(city);
    stage('footbridges');
    yield;
    // TASK-523: the details and the water a step at a time, so a sliced build yields inside them.
    this.addDetails(
      city,
      source,
      renderedSource,
      geometry,
      // Placed in the whole focus, as it will be (placement caps its counts), and kept near.
      yield* this.detailSteps(city, source, renderedSource, geometry, whole, near),
    );
    this.treesKeep = near;
    stage('details');
    yield;
    this.addPlaceObjects(source, renderedSource, terrain);
    stage('place objects');
    yield;
    const lots = lotGeometry(city, renderedSource, terrain);
    yield;
    this.lotSurface = add(lots.surface, this.palette.context.parking, false);
    setGroundTier(this.lotSurface.material, groundTier.lots);
    if (this.opensGround) skipTrench(this.lotSurface.material);
    const strips = stripGeometry(city, renderedSource, geometry.heights);
    this.stripSurface = add(strips.surface, style.context.parking, false);
    this.stripSurface.renderOrder = flatOrder.strip;
    add(strips.paint, style.stall, false).renderOrder = flatOrder.stripPaint;
    this.parkingStalls = add(lots.paint, style.stall, false);
    this.parkingStalls.renderOrder = flatOrder.stallPaint;
    this.parkingStalls.visible = this.parkingStallsVisible;
    this.canvas.dataset.parkingStalls = String(
      this.parkingStallsVisible
        ? (city.lots?.reduce((sum, lot) => sum + lot.stallCount, 0) ?? 0)
        : 0,
    );
    stage('lots, strips');
    yield;
    const wide = this.wideSurroundings();
    const wideGround = wide ? yield* this.wideGroundSteps() : undefined;
    stage('wide ground');
    yield 'wide ground';
    const farWater = wide
      ? yield* buildFarWaterSteps(renderedSource.context?.features ?? [], this.palette)
      : undefined;
    stage('far water');
    yield 'far water';
    this.addGround(geometry, false, wideGround, farWater);
    stage('ground');
    yield;
    yield* this.uploadBuiltSteps();
    // TASK-523 (Phase E): most of the scene is in, in its light: its programs compile in the
    // background (KHR_parallel_shader_compile) while the far layer, the water and the labels are
    // built, so the first frame does not wait on them.
    this.lightKey = '';
    this.applyLight();
    this.standardHaze();
    void this.compileInBackground('build');
    // A drawn style's variants of what is made so far, compiled while the rest is built; those of
    // what joins later at the build's end.
    const drawnAtGround = this.styles.style;
    const styled: Promise<unknown>[] = [];
    if (drawnAtGround !== 'standard')
      styled.push(this.styles.prepare(this.scene, this.scene, drawnAtGround, this.styleParts()));
    const atGround = new Set([...this.scene.children, ...this.content.children]);
    yield;
    if (this.focus) yield* this.addFarSteps(city, renderedSource, geometry, stage);
    // Until the second part, the far lamps light all but the near street lamps' square.
    if (near) this.far?.lamps.setHole((this.lampHole = near));
    stage('far');
    yield;
    this.walkSignals = buildWalkSignals(city, geometry.heights);
    this.content.add(this.walkSignals.group);
    yield 'walk signals';
    geometry.surfaces.computeBoundingBox();
    const box = geometry.surfaces.boundingBox!;
    if (box.isEmpty()) {
      box.min.set(-50, 0, -50);
      box.max.set(50, 0, 50);
    }
    const width = Math.max(100, box.max.x - box.min.x + 500),
      depth = Math.max(100, box.max.z - box.min.z + 500);
    const grid = renderedSource.terrain;
    const bounds = {
      minX: Math.min(box.min.x - 250, grid?.originM.x ?? Infinity),
      minY: Math.min(box.min.z - 250, grid?.originM.y ?? Infinity),
      maxX: Math.max(
        box.max.x + 250,
        grid ? grid.originM.x + (grid.cols - 1) * grid.cellM : -Infinity,
      ),
      maxY: Math.max(
        box.max.z + 250,
        grid ? grid.originM.y + (grid.rows - 1) * grid.cellM : -Infinity,
      ),
    };
    // TASK-198: a polygon import's ground is its boundary ring, the city's natural edge; on
    // terrain (TASK-201) the terrain ground cut to that ring.
    const ring = renderedSource.geo?.boundary?.map(([lon, lat]) =>
      lonLatToLocal(renderedSource.geo!, { lon, lat }),
    );
    // A place whose ground goes on as a plain (`geo.surroundings`, 2026-12-11): one flat ground
    // reaching the horizon at the farthest orbit (`maxDistance`), drawn as each style's ground.
    const plain = !renderedSource.terrain && renderedSource.geo?.surroundings === 'plain';
    this.ground = new Mesh(
      renderedSource.terrain
        ? ring
          ? clipGround(groundMesh(terrain, bounds, -0.04), ring)
          : groundMesh(terrain, bounds, -0.04)
        : plain
          ? // In cells of 6.25 km: a vertex 200 km out is off by a centimetre in single precision,
            // which would tilt the whole plane against the layers above it.
            new PlaneGeometry(PLAIN_M, PLAIN_M, PLAIN_CELLS, PLAIN_CELLS)
          : ring
            ? new ShapeGeometry(new Shape(ring.map(({ x, y }) => new Vector2(x, -y))))
            : new PlaneGeometry(width, depth),
      new MeshLambertMaterial({ color: this.palette.background }),
    );
    yield;
    this.ground.renderOrder = 2;
    setGroundTier(this.ground.material, groundTier.base);
    // TASK-488: water below the land behind its banks; on terrain it follows the ground.
    this.water = this.attachWater(
      yield* this.waterSteps(renderedSource, this.palette, this.waterFocus),
    );
    this.applyWater();
    stage('water');
    yield;
    if (!renderedSource.terrain) {
      this.ground.rotation.x = -Math.PI / 2;
      if (ring || plain) this.ground.position.set(0, -0.04, 0);
      else
        this.ground.position.set((box.min.x + box.max.x) / 2, -0.04, (box.min.z + box.max.z) / 2);
    }
    this.ground.receiveShadow = true;
    this.content.add(this.ground);
    this.boundary = ring
      ? boundaryLine(ring, (x, y) => terrain.groundAt(x, y), this.palette.label.street)
      : undefined;
    if (this.boundary) {
      this.boundary.visible = this.boundaryVisible;
      this.content.add(this.boundary);
    }
    if (grid) {
      const surface = this.ground.geometry.clone().translate(0, 0.015, 0);
      const islands = withRoundaboutIslands(source);
      this.terrainGround = buildTerrainGround(
        surface,
        withAllotmentAreas(islands.context?.features ?? [], islands),
        this.palette,
      );
      surface.dispose();
      this.surroundings!.geometry.dispose();
      this.surroundings!.material.forceSinglePass = true;
      blendBands(this.surroundings!.material);
      this.updateTerrainBackdrop();
    }
    this.setBelowGround(this.belowGround);
    const prepared = yield* this.labels.prepare(city, source, geometry.heights, this.waterFocus);
    this.raisePlatformLabels(prepared);
    this.labels.apply(prepared);
    this.overlays.setCity(city, source, geometry.heights);
    this.updateOverlayDataset();
    this.updateLabelDataset();
    stage('labels');
    yield;
    yield* this.uploadBuiltSteps();
    this.signalCity = city;
    this.signalCount = 0;
    this.setSignals(0);
    this.canvas.dataset.markingTheme = cityMarkingTheme(source);
    this.canvas.dataset.buildMs = (performance.now() - start).toFixed(1);
    this.canvas.dataset.terrain = String(Boolean(renderedSource.terrain));
    // The target on the ground (or, after the lab's street view, as high above it as it was set).
    const groundHeight =
      terrain.groundAt(this.controls.target.x, this.controls.target.z) + this.targetLiftM;
    this.camera.position.y += groundHeight - this.controls.target.y;
    this.controls.target.y = groundHeight;
    this.canvas.dataset.meshes = String(this.content.children.length + 1);
    this.collectFurniture();
    this.applyCasters();
    this.lightKey = '';
    this.applyLight();
    // TASK-523 (Phase E): every program the first draw takes, its own and the water reflection's,
    // in the view's haze, compiled in parallel before it (`setCityInSlices` waits for them): the
    // draw alone compiled them one at a time, 0.4 s on the region.
    // The water's look as the draw sets it: the reflection's programs only where it draws one.
    this.camera.updateMatrixWorld();
    this.updateWater(this.standardHaze().plain, performance.now());
    // A drawn style's own variants too (a new viewer's first is the model city's): the draw asked
    // for them all at once.
    const drawn = this.styles.style;
    if (drawn !== 'standard') {
      // The style changed meanwhile: all of it; else what joined since the ground.
      const later =
        drawn === drawnAtGround
          ? [...this.scene.children, ...this.content.children].filter((o) => !atGround.has(o))
          : [this.scene];
      const parts = this.styleParts();
      for (const object of later)
        styled.push(this.styles.prepare(object, this.scene, drawn, parts));
    }
    this.programsReady = Promise.all([
      this.compileInBackground('end', this.waterLook.scene),
      ...styled,
    ]);
    this.compilePending = true;
    stage('end');
    if (stages.length) this.canvas.dataset.buildStages = JSON.stringify(stages);
    this.built = true;
    if (near && whole && this.focus) {
      // TASK-523: the whole focus follows (`followFocus`), then the rest of the walk.
      const record = (name: string) => {
        stage(name);
        this.canvas.dataset.buildStages = JSON.stringify(stages);
      };
      this.completionStage = record;
      const completion = this.completionSteps(city, renderedSource, geometry, record);
      // Test builds log its steps over 50 ms, as the first part's (`loggedSteps`).
      this.completion =
        import.meta.env.MODE === 'test'
          ? loggedSteps(completion, () => 'completion ' + this.completionPart)
          : completion;
    }
  }

  /** TASK-523 (Phase E): the walk the first frame left out, built after it and swapped in (the
   * whole focus comes first, as a refocus builds it, `followFocus`). Near the camera it is what was
   * drawn (`NEAR_HALF_M`); beyond, it appears. A move meanwhile changes nothing of it: the walk is
   * the whole place's. */
  private *completionSteps(
    city: CompiledCity,
    renderedSource: CityGeometry,
    geometry: NonNullable<Scene3D['geometry']>,
    stage: (name: string) => void,
  ): Steps<void> {
    this.completionPart = 'walk';
    // A link's shape at a time, none kept: the walk's obstacles go with the last of them.
    const walk = yield* buildWalkSteps(
      city,
      renderedSource,
      geometry.heights,
      this.tunnels?.rings ?? [],
      undefined,
      true,
    );
    forgetWalkGeometry(city);
    yield;
    yield* this.uploadSteps(Object.values(walk));
    this.completionPart = 'swap walk';
    this.swapWalk(walk);
    stage('complete walk');
  }

  /** TASK-523 (Phase E): a focus's trees and night light points, made a step each beside the scene,
   * and their programs requested, so its swap (`swapFocus`) only puts them in. */
  private *detailPartsSteps(
    geometry: NonNullable<Scene3D['geometry']>,
    prepared: ReturnType<Scene3D['detailSteps']> extends Steps<infer T> ? T : never,
  ): Steps<DetailParts> {
    const look = this.currentTreeLook();
    const terrain = geometry.heights.terrain;
    const vegetation = yield* buildVegetationSteps(
      prepared.trees,
      (p) => terrain.groundAt(p.x, p.y),
      look,
    );
    yield 'vegetation';
    const crowns = crownTwins(vegetation.group, look.season === 'winter');
    yield 'crowns';
    const night = yield* this.makeNightSteps(geometry, prepared.street);
    yield 'night';
    yield* this.warmProgramsSteps('focus details', [
      prepared.street.group,
      vegetation.group,
      ...Object.values(night),
    ]);
    return { trees: { look, vegetation, crowns }, night };
  }

  /** TASK-523 (Phase E): the whole walk for the walk near the camera, in the same meshes. */
  private swapWalk(walk: {
    sidewalks: BufferGeometry;
    footways: BufferGeometry;
    steps: BufferGeometry;
  }) {
    if (!this.walk) {
      for (const g of Object.values(walk)) g.dispose();
      return;
    }
    // The old disposed after the next draw, which no longer has them.
    for (const key of ['sidewalks', 'footways', 'steps'] as const) {
      const old = this.walk[key].geometry;
      this.disposeLater(() => old.dispose());
      this.walk[key].geometry = walk[key];
    }
    // What is made from the walk's paving is made again.
    const banks = this.snowBanks;
    if (banks) {
      banks.group.removeFromParent();
      this.disposeLater(() => banks.dispose());
      this.snowBanks = undefined;
    }
    this.drain?.reset();
    this.drainFrom = undefined;
    this.shadowView = '';
    this.surfacesMarkedMs = -Infinity;
    this.invalidate();
  }

  /** TASK-523: keeps the detail round the camera's aim, nearest first (`advanceBuilds` builds it).
   * Once the aim has moved `FOCUS_MOVE_M` from the whole focus drawn (or `NEAR_MOVE_M` from a near
   * square drawn alone), the near square round it is built first, a little ahead of a moving aim
   * (`aimLead`), and swapped in as soon as it is ready; then the whole focus round it. A whole focus
   * under way that still holds the aim is kept (set aside while the near square is built, so the
   * work done stays); one the aim has left, or a near square it has left, is dropped. */
  private followFocus(now: number) {
    if (!this.focus || !this.city || !this.source || !this.geometry) return;
    const aim = this.focusAim();
    const lead = this.aimLead(aim, now);
    const off = (centre: Vec2) => Math.hypot(aim.x - centre.x, aim.y - centre.y);
    if (this.tileOrigin) {
      // TASK-523 (tiles): the focus follows the aim a tile at a time; its water, labels, trees and
      // street furniture are built for it whole (`wholeJob`), one under way kept while it still
      // holds the aim.
      this.tileAim = lead;
      const { centre } = this.focus;
      if (Math.max(Math.abs(aim.x - centre.x), Math.abs(aim.y - centre.y)) >= TILE_M)
        this.retarget(aim);
      // As a focus built whole: the trees and street furniture of the near square round a new
      // aim first, then the whole focus's.
      if (this.wholeJob && off(this.wholeJob.focus.centre) > FOCUS_MOVE_M)
        this.dropJob(this.wholeJob);
      if (this.nearJob && off(this.nearJob.focus.centre) > NEAR_HALF_M + FOCUS_FADE_M)
        this.dropJob(this.nearJob);
      const drawn = this.detailFocus;
      const whole = !!drawn && drawn.maxX - drawn.minX >= 2 * FOCUS_HALF_M;
      const still =
        now - this.cameraMovedMs >= CAMERA_STILL_MS && this.canvas.dataset.complete === 'true';
      const move = whole ? FOCUS_MOVE_M : still ? NEAR_SETTLE_M : NEAR_MOVE_M;
      if (!this.nearJob && (!drawn || off(drawn.centre) > move))
        this.startJob(true, lead, this.focus);
      if (!this.nearJob && !this.wholeJob && !sameBox(this.detailTarget, this.focus))
        this.startJob(false, this.focus.centre, this.focus);
      return;
    }
    if (this.wholeJob && off(this.wholeJob.focus.centre) > FOCUS_MOVE_M)
      this.dropJob(this.wholeJob);
    if (this.nearJob && off(this.nearJob.focus.centre) > NEAR_HALF_M + FOCUS_FADE_M)
      this.dropJob(this.nearJob);
    const whole = this.focusHalf() >= FOCUS_HALF_M;
    if (!this.nearJob && off(this.focus.centre) > (whole ? FOCUS_MOVE_M : NEAR_MOVE_M))
      this.startJob(true, lead);
    // After the near square, the whole focus round it.
    if (!this.nearJob && !this.wholeJob && !whole) this.startJob(false, this.focus.centre);
  }

  /** TASK-523: where the next near square is built: the aim, moved on by its speed over the last
   * near square's build time, at most `NEAR_LEAD_M` (a jump moves it on by nothing). */
  private aimLead(aim: Vec2, now: number): Vec2 {
    const aims = this.aims;
    aims.push({ ...aim, t: now });
    while (aims.length > 2 && now - aims[0]!.t > 300) aims.shift();
    const first = aims[0]!;
    const dt = (now - first.t) / 1000;
    if (aims.length < 3 || dt < 0.1) return aim;
    for (let i = 1; i < aims.length; i++)
      if (Math.hypot(aims[i]!.x - aims[i - 1]!.x, aims[i]!.y - aims[i - 1]!.y) > 150) return aim;
    const vx = (aim.x - first.x) / dt,
      vy = (aim.y - first.y) / dt;
    const leadS = this.nearWallMs / 1000;
    const d = Math.hypot(vx, vy) * leadS;
    if (d < 1) return aim;
    const k = Math.min(d, NEAR_LEAD_M) / d;
    return { x: aim.x + vx * leadS * k, y: aim.y + vy * leadS * k };
  }

  /** TASK-523: starts building the near square round `centre` (placed as the whole focus under
   * way, or the whole focus round it, will place it) or the whole focus round it. */
  private startJob(near: boolean, centre: Vec2, target?: Focus) {
    if (!this.city || !this.source || !this.renderedSource || !this.geometry) return undefined;
    const whole = target ?? focusAround(centre);
    const focus = near ? focusAround(centre, NEAR_HALF_M + FOCUS_FADE_M) : whole;
    const placedIn = near && this.wholeJob ? this.wholeJob.focus : whole;
    // TASK-523 (close-up first): round the camera's ground point, led on as the aim is.
    const aim = this.focusAim(),
      { at } = this.closeView;
    const close =
      near && this.tileOrigin && !this.closeWithin(this.treesKeep)
        ? focusAround({ x: at.x + centre.x - aim.x, y: at.y + centre.y - aim.y }, CLOSE_M)
        : undefined;
    const job: FocusJob = {
      near,
      focus,
      placedIn,
      startMs: performance.now(),
      workMs: 0,
      sliceMs: 0,
      steps: undefined as unknown as Steps<Partial<FocusParts>>,
      made: {},
      part: 0,
      ...(close && { close }),
    };
    const steps = this.focusSteps(
      this.city,
      this.source,
      this.renderedSource,
      focus,
      this.geometry.heights,
      job,
      near ? focusAround(centre, NEAR_HALF_M) : focus,
    );
    // Test builds log its steps over 50 ms, as the build's (`loggedSteps`).
    job.steps =
      import.meta.env.MODE === 'test'
        ? loggedSteps(steps, () => `${near ? 'near' : 'whole'} ${focusParts[job.part]}`)
        : steps;
    if (near) this.nearJob = job;
    else this.wholeJob = job;
    return job;
  }

  /** TASK-523: swaps in what `job` built (a near square: its trees, street furniture and night
   * lights, its geometry being in already). A near square lights all but its own street lamps'
   * square with the far lamps; the whole focus after it keeps the labels placed in it. */
  private endJob(job: FocusJob, parts: Partial<FocusParts>) {
    if (this.nearJob === job) this.nearJob = undefined;
    if (this.wholeJob === job) this.wholeJob = undefined;
    const swapStart = performance.now();
    // Its geometry is in already (`focusSteps`).
    this.swapFocus(
      job.focus,
      parts,
      undefined,
      job.near ? focusAround(job.focus.centre, NEAR_HALF_M) : job.focus,
      'details',
    );
    this.treesKeep = job.near ? focusAround(job.focus.centre, NEAR_HALF_M) : job.focus;
    if (this.tileOrigin) {
      // TASK-523 (tiles): its trees, street furniture and parked cars are in.
      if (!job.near) this.detailTarget = job.focus;
      this.detailFocus = job.focus;
      this.parkedCars?.setFocus(job.focus);
      this.updateParkedDataset();
    }
    const swapMs = Math.round(performance.now() - swapStart);
    if (import.meta.env.MODE === 'test' && swapMs > 50)
      console.debug('[3d-step] refocus swap', swapMs);
    const wallMs = performance.now() - job.startMs;
    // How long until a near square shows (its geometry): how far ahead the next is built.
    if (job.near)
      this.nearWallMs = (this.nearWallMs + (job.geometryAt ?? performance.now()) - job.startMs) / 2;
    // The build's own time and the time from its start to the swap (bench/region-perf.ts).
    this.canvas.dataset.refocus = JSON.stringify({
      phase: job.near ? 'near' : 'whole',
      workMs: Math.round(job.workMs),
      wallMs: Math.round(wallMs),
      ...(job.geometryAt && { geometryMs: Math.round(job.geometryAt - job.startMs) }),
      sliceMs: Math.round(job.sliceMs),
      swapMs: Number(this.canvas.dataset.swapMs),
    });
    if (!job.near) this.completionStage?.('complete focus');
    this.markComplete();
  }

  /** TASK-523 (tiles): the focus's geometry for the build's first frame: the whole place's parts
   * (place tints, airside, signals), then the tiles of the square `first` covers, a tile at a
   * time. The rest of the focus's tiles follow, nearest first (`advanceTiles`). */
  private *tiledGeometrySteps(
    city: CompiledCity,
    rendered: CityGeometry,
    first: Focus,
  ): Steps<NonNullable<Scene3D['geometry']>> {
    const origin = this.tileOrigin!;
    // Nowhere: none of the place's streets or buildings, its tints, airside and signals alone.
    const far = { x: origin.x + 1e9, y: origin.y + 1e9 };
    const nowhere: Focus = {
      ...focusAround(far, 1),
      own: focusAround(far, 1),
    };
    const global = yield* buildGeometrySteps(city, rendered, true, this.palette, nowhere);
    const pools = (this.pools = Object.fromEntries(
      pooledKinds.map((kind) => [kind, new TilePool()]),
    ) as Record<PooledKind, TilePool>);
    const geometry: NonNullable<Scene3D['geometry']> = {
      ...global,
      piers: [],
      context: { ...global.context, roofs: [] },
    };
    // TASK-722: each tile is built with its own palette; pooled, their colours are their own.
    ownColours(global.context.buildings, global.context.palette);
    ownColours(global.context.detailedBuildings, global.context.palette);
    for (const kind of pooledKinds) {
      const part =
        kind === 'buildings' || kind === 'detailedBuildings' ? global.context[kind] : global[kind];
      pools[kind].add('global', part);
      part.dispose();
      this.setPooled(geometry, kind, pools[kind].geometry);
      pools[kind].onReplace = (old, next) => this.replacePooled(kind, old, next);
    }
    global.context.ground.dispose();
    geometry.context.ground = new BufferGeometry();
    this.geometry = geometry;
    this.targetTiles = this.orderTiles(tilesIn(origin, this.focus!), first.centre);
    for (const { i, j, key } of this.targetTiles) {
      const box = tileFocus(origin, i, j).own!;
      if (
        box.maxX <= first.minX ||
        box.minX >= first.maxX ||
        box.maxY <= first.minY ||
        box.minY >= first.maxY
      )
        continue;
      const built = yield* buildGeometrySteps(
        city,
        rendered,
        true,
        this.palette,
        tileFocus(origin, i, j),
        geometry.heights,
        true,
      );
      this.addTile(i, j, key, built, false);
      yield 'tile';
    }
    this.tilesChanged(false);
    return geometry;
  }

  /** Points the scene's geometry at a pool's geometry. */
  private setPooled(
    geometry: NonNullable<Scene3D['geometry']>,
    kind: PooledKind,
    pooled: BufferGeometry,
  ) {
    if (kind === 'buildings' || kind === 'detailedBuildings') geometry.context[kind] = pooled;
    else geometry[kind] = pooled;
  }

  /** A pool made again larger: its meshes draw the new geometry, the old freed after the frame. */
  private replacePooled(kind: PooledKind, old: BufferGeometry, next: BufferGeometry) {
    if (this.geometry) this.setPooled(this.geometry, kind, next);
    for (const object of this.focused)
      object.traverse((o) => {
        if ((o as Mesh).isMesh && (o as Mesh).geometry === old) (o as Mesh).geometry = next;
      });
    this.disposeLater(() => old.dispose());
  }

  /** `tiles` nearest to `aim` first (by the distance to the tile's square). */
  private orderTiles(tiles: { i: number; j: number }[], aim: Vec2) {
    const origin = this.tileOrigin!;
    const distance = ({ i, j }: { i: number; j: number }) => {
      const x0 = origin.x + i * TILE_M,
        y0 = origin.y + j * TILE_M;
      const dx = Math.max(x0 - aim.x, 0, aim.x - (x0 + TILE_M)),
        dy = Math.max(y0 - aim.y, 0, aim.y - (y0 + TILE_M));
      return Math.hypot(dx, dy);
    };
    return tiles
      .map((t) => ({ ...t, key: tileKey(t.i, t.j), d: distance(t) }))
      .sort((a, b) => a.d - b.d)
      .map(({ i, j, key }) => ({ i, j, key }));
  }

  /** Puts a built tile's streets, paint, buildings and piers in (`live`: the scene drawn, so its
   * meshes follow now; else the build's own meshes are made after). */
  private addTile(
    i: number,
    j: number,
    key: string,
    built: NonNullable<Scene3D['geometry']>,
    live = true,
  ) {
    this.poolPart(key, built, tileFocus(this.tileOrigin!, i, j));
    this.builtTiles.set(key, { i, j, piers: built.piers, roofs: built.context.roofs });
    this.tileCounts.built++;
    if (!live) return;
    this.tilesChanged(true);
    // The style's extras round the aim (guessed roofs, roof props) take its roofs.
    const aim = this.tileAim ?? this.focus!.centre;
    const own = tileFocus(this.tileOrigin!, i, j).own!;
    if (
      Math.hypot(
        Math.max(own.minX - aim.x, 0, aim.x - own.maxX),
        Math.max(own.minY - aim.y, 0, aim.y - own.maxY),
      ) <= 1500
    )
      this.extrasStale = true;
  }

  /** Puts a tile's or a rim piece's streets, paint and buildings (built in `focus`) in the pools.
   * The model city's smoothed facade normals are made per part, and again across the parts where
   * their walls meet (`FacadeSeams`: the corner lines of the things beside the part it does not
   * draw), as for one geometry of the whole focus. */
  private poolPart(key: string, built: NonNullable<Scene3D['geometry']>, focus: Focus) {
    const pools = this.pools!;
    let cells: Set<number> | undefined;
    // TASK-722: as the global part (`tiledGeometrySteps`), its colours its own.
    ownColours(built.context.buildings, built.context.palette);
    ownColours(built.context.detailedBuildings, built.context.palette);
    built.context.palette.texture.dispose();
    for (const kind of pooledKinds) {
      const part =
        kind === 'buildings' || kind === 'detailedBuildings' ? built.context[kind] : built[kind];
      const smooth = !!part.getAttribute('windowInfo') && !!part.getAttribute('normal');
      if (smooth) smoothFacadeNormals(part);
      pools[kind].add(key, part);
      part.dispose();
      if (!smooth) continue;
      cells ??= seamCells(focusSource(this.renderedSource!, focus).context?.features ?? [], (f) =>
        ownsFeature(focus, f),
      );
      const seams = (this.seams[kind] ??= new FacadeSeams(pools[kind]));
      seams.add(key, (cell) => cells!.has(cell));
    }
    built.context.ground.dispose();
    built.places.dispose();
  }

  /** Takes a tile's or rim piece's part out of the pools. */
  private unpoolPart(key: string) {
    for (const kind of pooledKinds) {
      this.seams[kind]?.remove(key);
      this.pools![kind].remove(key);
    }
  }

  /** Takes a tile the focus has left out. */
  private removeTile(key: string) {
    if (!this.builtTiles.delete(key)) return;
    this.unpoolPart(key);
    this.tileCounts.removed++;
  }

  /** TASK-523 (tiles, rim): the rim pieces the focus draws: one for each of its edge tiles, by the
   * tile and the sides of the focus it lies on (`rimSides`; a piece depends on these alone). */
  private rimKeys() {
    const keys = new Map<string, { i: number; j: number }>();
    const focus = this.focus!;
    for (const { i, j, key } of this.targetTiles) {
      const sides = rimSides(this.tileOrigin!, i, j, focus);
      if (sides) keys.set(`rim:${key}:${sides}`, { i, j });
    }
    return keys;
  }

  /** TASK-523 (tiles, rim): drops the rim pieces (and the build under way) the focus no longer
   * draws; all of them without `keep`. */
  private dropRim(keep?: Map<string, unknown>) {
    for (const key of [...this.rimPieces.keys()])
      if (!keep?.has(key)) {
        this.rimPieces.delete(key);
        if (this.pools) this.unpoolPart(key);
      }
    if (this.rimJob && !keep?.has(this.rimJob.key)) {
      this.rimJob.steps.return(undefined as never);
      this.rimJob = undefined;
    }
  }

  /** TASK-523 (tiles, rim): once all the focus's tiles are in, builds its rim pieces (the things
   * that meet the focus but whose middle no tile holds) for up to `budgetMs`; whether one was under
   * way. */
  private advanceRim(budgetMs: number) {
    if (!this.tileOrigin || !this.focus || this.tileJob) return false;
    if (this.targetTiles.some((t) => !this.builtTiles.has(t.key))) return false;
    const end = performance.now() + budgetMs;
    let worked = false;
    while (performance.now() < end) {
      let job = this.rimJob;
      if (!job) {
        const missing = [...this.rimKeys()].find(([key]) => !this.rimPieces.has(key));
        if (!missing) break;
        const [key, { i, j }] = missing;
        const focus = rimFocus(this.tileOrigin, i, j, this.focus);
        job = this.rimJob = {
          i,
          j,
          key,
          focus,
          steps: buildGeometrySteps(
            this.city!,
            this.renderedSource!,
            true,
            this.palette,
            focus,
            this.geometry!.heights,
            true,
          ),
          startMs: performance.now(),
          workMs: 0,
        };
      }
      worked = true;
      const start = performance.now();
      const built = advance(job.steps, Math.max(0, end - start));
      job.workMs += performance.now() - start;
      if (!built) break;
      this.rimJob = undefined;
      this.poolPart(job.key, built.value, job.focus);
      this.rimPieces.set(job.key, {
        i: job.i,
        j: job.j,
        piers: built.value.piers,
        roofs: built.value.context.roofs,
      });
      this.tilesChanged(true);
    }
    return worked;
  }

  /** TASK-523 (tiles, rim): whether a rim piece of the focus is still to be built. */
  private rimMissing() {
    if (!this.tileOrigin || !this.focus) return false;
    return !!this.rimJob || [...this.rimKeys().keys()].some((key) => !this.rimPieces.has(key));
  }

  /** After tiles came or went: the piers and roofs of those in, the far layer's holes, and what
   * is drawn from the streets (the drain map, the shadows). */
  private tilesChanged(live: boolean) {
    const geometry = this.geometry!;
    const tiles = [...this.builtTiles.values(), ...this.rimPieces.values()];
    geometry.piers = tiles.flatMap((t) => t.piers);
    geometry.context.roofs = tiles.flatMap((t) => t.roofs);
    const focus = this.focus!;
    const origin = this.tileOrigin!;
    const i0 = Math.round((focus.minX - origin.x) / TILE_M),
      j0 = Math.round((focus.minY - origin.y) / TILE_M);
    const columns = Math.round((focus.maxX - focus.minX) / TILE_M),
      rows = Math.round((focus.maxY - focus.minY) / TILE_M);
    setFocusTiles(focus, columns, rows, (i, j) => this.builtTiles.has(tileKey(i0 + i, j0 + j)));
    this.markTiles();
    if (!live) return;
    const old = this.piers;
    if (old) {
      old.removeFromParent();
      const at = this.focused.indexOf(old);
      if (at >= 0) this.focused.splice(at, 1);
      this.disposeLater(() => disposeObject(old));
    }
    this.addPiers(geometry.piers);
    this.applyCasters();
    this.drain?.reset();
    this.drainFrom = undefined;
    this.shadowView = '';
    this.surfacesMarkedMs = -Infinity;
    this.invalidate();
  }

  /** Test builds: the square round the focus's centre whose tiles are all in (`data-focus-cover`:
   * its centre and half side, 0 for none). */
  private markTiles() {
    const focus = this.focus!;
    const { x, y } = focus.centre;
    let half = 0;
    for (let r = TILE_M; r <= (focus.maxX - focus.minX) / 2; r += TILE_M) {
      const all = this.targetTiles.every(({ i, j }) => {
        const box = tileFocus(this.tileOrigin!, i, j).own!;
        const meets = box.maxX > x - r && box.minX < x + r && box.maxY > y - r && box.minY < y + r;
        return !meets || this.builtTiles.has(tileKey(i, j));
      });
      if (!all) break;
      half = r;
    }
    this.canvas.dataset.focusCover = `${x.toFixed(0)},${y.toFixed(0)},${half}`;
    if (import.meta.env.MODE === 'test')
      this.canvas.dataset.focusTiles = JSON.stringify({
        in: this.builtTiles.size,
        of: this.targetTiles.length,
        rim: this.rimPieces.size,
        ...this.tileCounts,
      });
  }

  /** TASK-523 (tiles): the focus round `aim`: its tiles, those it left taken out and a build of
   * one under way dropped; those it keeps stay as they are. */
  private retarget(aim: Vec2) {
    const origin = this.tileOrigin!;
    const tiles = tilesIn(origin, focusAround(aim));
    const keys = new Set(tiles.map((t) => tileKey(t.i, t.j)));
    const xs = tiles.map((t) => t.i),
      ys = tiles.map((t) => t.j);
    const box = {
      minX: origin.x + Math.min(...xs) * TILE_M,
      minY: origin.y + Math.min(...ys) * TILE_M,
      maxX: origin.x + (Math.max(...xs) + 1) * TILE_M,
      maxY: origin.y + (Math.max(...ys) + 1) * TILE_M,
    };
    const focus: Focus = {
      ...box,
      centre: { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 },
    };
    for (const key of [...this.builtTiles.keys()]) if (!keys.has(key)) this.removeTile(key);
    this.dropTileBuilds((job) => !keys.has(job.key));
    this.focus = focus;
    this.targetTiles = this.orderTiles(tiles, aim);
    this.dropRim(this.rimKeys());
    if (this.far) setFarFocus(this.far.layer, focus, FOCUS_FADE_M);
    this.fadeBuildings();
    this.canvas.dataset.focusHalf = String((focus.maxX - focus.minX) / 2);
    this.canvas.dataset.focus = `${focus.centre.x.toFixed(0)},${focus.centre.y.toFixed(0)}`;
    this.tilesChanged(true);
  }

  /** TASK-523 (close-up first): the camera's ground point and its view this frame (`closeView`),
   * and the points of the close ring's ground in view. */
  private noteClose() {
    const view = this.closeView;
    this.camera.updateMatrixWorld();
    view.matrix.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    view.frustum.setFromProjectionMatrix(view.matrix);
    const at = (view.at = { x: this.camera.position.x, y: this.camera.position.z });
    view.ground = this.controls.target.y;
    const point = view.point;
    view.points = [];
    for (let r = 25; r <= CLOSE_M; r += 25)
      for (let a = 0; a < 360; a += 10) {
        const p = {
          x: at.x + r * Math.cos((a * Math.PI) / 180),
          y: at.y + r * Math.sin((a * Math.PI) / 180),
        };
        if (view.frustum.containsPoint(point.set(p.x, view.ground, p.y))) view.points.push(p);
      }
  }

  /** Whether `extras` (as the style, season and tree look now want them) hold the roofs and props
   * of the close ring in view: within their reach of where they were built round. */
  private extrasCover(extras: StyleExtras | ExtrasBuild | undefined) {
    if (
      !extras ||
      extras.style !== this.styles.selected ||
      extras.season !== foliageSeason(this.visual, this.lightOrigin) ||
      extras.treeLook !== this.treeLook
    )
      return false;
    const { at, r } = extras.near ?? { at: extras.centre, r: EXTRAS_M };
    // A building's roof is built where its outline's first corner lies within reach.
    return this.closeView.points.every((p) => Math.hypot(p.x - at.x, p.y - at.y) <= r - 50);
  }

  /** TASK-523 (close-up first): what of the close ring in view is still to come: its tiles (their
   * facades and windows), its trees and street furniture, and the style's guessed roofs and roof
   * props. */
  private closeMissing() {
    return {
      tiles: !!this.tileOrigin && !!this.tileAim && !!this.nextTile(this.tileAim, 'close'),
      trees: !this.closeWithin(this.treesKeep),
      extras: styleExtras(this.styles.selected) && !this.extrasCover(this.styleExtras),
    };
  }

  /** Test builds: what of the close ring in view is in (`data-close-up`: the camera's ground
   * point, and 1 or 0 for its tiles, trees and the style's extras), as it changes. */
  private markClose() {
    const missing = this.closeMissing();
    const { at } = this.closeView;
    const mark = {
      x: Math.round(at.x / 10) * 10,
      y: Math.round(at.y / 10) * 10,
      tiles: missing.tiles ? 0 : 1,
      trees: missing.trees ? 0 : 1,
      extras: missing.extras ? 0 : 1,
    };
    const text = JSON.stringify(mark);
    if (this.canvas.dataset.closeUp !== text) this.canvas.dataset.closeUp = text;
  }

  /** Whether every point of the close ring in view lies in `box`. */
  private closeWithin(box: Box | undefined) {
    return (
      !!box &&
      this.closeView.points.every(
        (p) => p.x >= box.minX && p.x <= box.maxX && p.y >= box.minY && p.y <= box.maxY,
      )
    );
  }

  /** Whether the ground in `box`, or what stands on it, is in view. */
  private inView(box: Box) {
    const { frustum, box: b, ground } = this.closeView;
    b.min.set(box.minX, ground - 100, box.minY);
    b.max.set(box.maxX, ground + 200, box.maxY);
    return frustum.intersectsBox(b);
  }

  /** Whether `box` meets the close ring round the camera's ground point where it is in view. */
  private closeInView(box: Box) {
    const { at } = this.closeView;
    if (boxDistance(box, at) > CLOSE_M) return false;
    return this.inView({
      minX: Math.max(box.minX, at.x - CLOSE_M),
      minY: Math.max(box.minY, at.y - CLOSE_M),
      maxX: Math.min(box.maxX, at.x + CLOSE_M),
      maxY: Math.min(box.maxY, at.y + CLOSE_M),
    });
  }

  /** TASK-523 (close-up first): whether `phase` builds the tile: 'close', one meeting the close
   * ring in view; 'near', one within `NEAR_HALF_M` of `aim`; 'all', any. */
  private tileIn(tile: { i: number; j: number }, aim: Vec2, phase: TilePhase) {
    const box = tileBox(this.tileOrigin!, tile.i, tile.j);
    return phase === 'close'
      ? this.closeInView(box)
      : phase === 'near'
        ? boxDistance(box, aim) <= NEAR_HALF_M
        : true;
  }

  /** TASK-523 (tiles): the next tile `phase` builds (`tileIn`), not in yet: the nearest to the
   * camera's ground point, those in view first (in 'all', as if 1 km nearer). */
  private nextTile(aim: Vec2, phase: TilePhase) {
    const origin = this.tileOrigin!;
    const { at } = this.closeView;
    let best: { i: number; j: number; key: string } | undefined,
      bestScore = Infinity;
    for (const tile of this.targetTiles) {
      if (this.builtTiles.has(tile.key) || !this.tileIn(tile, aim, phase)) continue;
      const box = tileBox(origin, tile.i, tile.j);
      const score =
        boxDistance(box, at) +
        (phase === 'close' || this.inView(box) ? 0 : phase === 'near' ? 1e6 : 1000);
      if (score < bestScore) [best, bestScore] = [tile, score];
    }
    return best;
  }

  /** TASK-523 (tiles): builds tiles for up to `budgetMs`, one after another, as `nextTile` orders
   * them for `phase`; whether any was under way. A tile under way that `phase` does not build is
   * set aside (`parkedTiles`) for the one it does, and taken up again in its turn. */
  private advanceTiles(aim: Vec2, phase: TilePhase, budgetMs: number) {
    const end = performance.now() + budgetMs;
    let worked = false;
    while (performance.now() < end) {
      let job = this.tileJob;
      if (job && !this.tileIn(job, aim, phase)) {
        const tile = this.nextTile(aim, phase);
        if (!tile) break;
        this.parkedTiles.push(job);
        // At most a few set aside: the oldest goes (its tile is built again in its turn).
        if (this.parkedTiles.length > 2) this.parkedTiles.shift()!.steps.return(undefined as never);
        job = this.tileJob = undefined;
      }
      if (!job) {
        const tile = this.nextTile(aim, phase);
        if (!tile) break;
        const parked = this.parkedTiles.findIndex((p) => p.key === tile.key);
        if (parked >= 0) {
          this.tileJob = this.parkedTiles.splice(parked, 1)[0]!;
          continue;
        }
        const steps = buildGeometrySteps(
          this.city!,
          this.renderedSource!,
          true,
          this.palette,
          tileFocus(this.tileOrigin!, tile.i, tile.j),
          this.geometry!.heights,
          true,
        );
        job = this.tileJob = {
          ...tile,
          steps:
            import.meta.env.MODE === 'test' ? loggedSteps(steps, () => `tile ${tile.key}`) : steps,
          startMs: performance.now(),
          workMs: 0,
        };
      }
      worked = true;
      const start = performance.now();
      const built = advance(job.steps, Math.max(0, end - start));
      job.workMs += performance.now() - start;
      if (!built) break;
      this.tileJob = undefined;
      this.addTile(job.i, job.j, job.key, built.value);
    }
    return worked;
  }

  /** TASK-523 (tiles): the focus's tiles, built whole at once (`setCity`). */
  private finishTiles() {
    if (!this.tileOrigin) return;
    while (this.advanceTiles(this.focus!.centre, 'all', Infinity));
    while (this.advanceRim(Infinity));
  }

  /** TASK-523 (tiles): whether a tile within `withinM` of `aim` is still to be built (the style's
   * extras round the aim wait for them). */
  private tilesMissingNear(aim: Vec2, withinM = 1500) {
    if (!this.tileOrigin) return false;
    const origin = this.tileOrigin;
    return this.targetTiles.some(({ i, j, key }) => {
      if (this.builtTiles.has(key)) return false;
      const x0 = origin.x + i * TILE_M,
        y0 = origin.y + j * TILE_M;
      return (
        Math.hypot(
          Math.max(x0 - aim.x, 0, aim.x - (x0 + TILE_M)),
          Math.max(y0 - aim.y, 0, aim.y - (y0 + TILE_M)),
        ) <= withinM
      );
    });
  }

  /** TASK-523 (tiles): stops the tile builds under way or set aside (those `which` names). */
  private dropTileBuilds(which: (job: TileJob) => boolean = () => true) {
    const drop = (job: TileJob) => {
      job.steps.return(undefined as never);
      this.tileCounts.dropped++;
      if (import.meta.env.MODE === 'test')
        console.debug('[3d-step] dropped tile', job.key, Math.round(job.workMs));
    };
    if (this.tileJob && which(this.tileJob)) {
      drop(this.tileJob);
      this.tileJob = undefined;
    }
    this.parkedTiles = this.parkedTiles.filter((job) => {
      if (!which(job)) return true;
      drop(job);
      return false;
    });
  }

  /** TASK-523 (tiles): the tiles and their pools let go (the next city, or a palette change). */
  private dropTiles() {
    this.dropTileBuilds();
    this.builtTiles.clear();
    this.targetTiles = [];
    this.tileOrigin = undefined;
    this.detailTarget = undefined;
    this.pools = undefined;
    // The rim pieces went with the pools.
    this.dropRim();
    this.seams = {};
    clearFocusTiles();
  }

  /** TASK-523: drops a focus build the aim has left, and frees what it made. */
  private dropJob(job: FocusJob) {
    if (this.nearJob === job) this.nearJob = undefined;
    if (this.wholeJob === job) this.wholeJob = undefined;
    job.steps.return({});
    disposeFocusParts(job.made);
    if (import.meta.env.MODE === 'test')
      console.debug(
        '[3d-step] dropped',
        job.near ? 'near' : 'whole',
        focusParts[job.part],
        Math.round(job.workMs),
      );
  }

  /** TASK-523: where the focus is built round: the camera's ground point, moved toward its target
   * (`focusCentre`). */
  private focusAim() {
    const { position } = this.camera,
      { target } = this.controls;
    return focusCentre(
      { x: position.x, y: position.z },
      { x: target.x, y: target.z },
      position.y - target.y,
    );
  }

  /** TASK-523: everything a new focus draws, built a part at a time while the old one draws:
   * the geometry, the water and the labels (`focusGeometrySteps`), then the trees and street
   * furniture (`focusDetailSteps`). With `job`, what it has made so far is kept on it (freed if it
   * is dropped) with the part under way, and its trees and street furniture are placed in
   * `job.placedIn` and kept within `keep`. A near square (`job.near`) swaps in its geometry as
   * soon as it is built, and returns its trees and street furniture alone. */
  private *focusSteps(
    city: CompiledCity,
    source: CityGeometry,
    rendered: CityGeometry,
    focus: Focus,
    heights: NonNullable<Scene3D['geometry']>['heights'],
    job?: FocusJob,
    keep: Focus = focus,
  ): Steps<Partial<FocusParts>> {
    // The longest step of each part (bench/region-perf.ts reads `refocusSteps`), and in test
    // builds each part's whole time (`refocusParts`).
    const longest: Record<string, number> = {};
    const totals: Record<string, number> = {};
    if (import.meta.env.MODE === 'test') this.detailTotals = totals;
    const timing = { longest, totals };
    if (job?.close) {
      // TASK-523 (close-up first): the close ring's trees and street furniture first, placed
      // there alone (`detailSteps`'s `near`).
      const parts = yield* this.focusDetailSteps(
        city,
        source,
        rendered,
        this.geometry!,
        job,
        job.close,
        timing,
        true,
      );
      this.swapFocus(job.close, parts, undefined, job.close, 'details');
      this.treesKeep = job.close;
      job.made = {};
      job.part = 0;
      job.closeDone = true;
      if (import.meta.env.MODE === 'test')
        console.debug('[3d-step] close trees', Math.round(performance.now() - job.startMs));
      yield 'close';
    }
    const shapes = yield* this.focusGeometrySteps(
      city,
      source,
      rendered,
      focus,
      heights,
      job,
      timing,
    );
    if (job) {
      const swapStart = performance.now();
      // A whole focus round a near square drawn alone keeps that square's labels where they are
      // (TASK-523, tiles: the focus stays the tiles' box, the labels show the near square's).
      const shown = this.tileOrigin ? this.waterFocus : this.focus;
      const keep =
        !job.near && shown && (shown.maxX - shown.minX) / 2 < FOCUS_HALF_M
          ? focusAround(shown.centre, NEAR_HALF_M)
          : undefined;
      if (this.tileOrigin) {
        this.swapWater(focus, shapes, keep);
        // A focus built whole makes its meshes again here: the tiled focus's draw where those
        // would among the rest (draw-order.ts).
        redrawLater(this.focused);
      } else this.swapFocus(focus, shapes, keep, undefined, 'geometry');
      // In the scene now: a drop after frees the rest alone.
      job.made = {};
      job.geometryAt = performance.now();
      if (import.meta.env.MODE === 'test' && performance.now() - swapStart > 50)
        console.debug(
          '[3d-step] geometry swap',
          job.near ? 'near' : 'whole',
          Math.round(performance.now() - swapStart),
        );
    }
    // TASK-523 (close-up first): a near square's placed round it alone, the whole focus's after.
    const details = yield* this.focusDetailSteps(
      city,
      source,
      rendered,
      shapes.geometry,
      job,
      keep,
      timing,
      !!job?.near && !!this.tileOrigin,
    );
    this.canvas.dataset.refocusSteps = JSON.stringify(longest);
    if (import.meta.env.MODE === 'test')
      this.canvas.dataset.refocusParts = JSON.stringify({
        phase: job ? (job.near ? 'near' : 'whole') : 'focus',
        ...Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, Math.round(v)])),
      });
    return job ? details : { ...shapes, ...details };
  }

  /** `focusSteps`'s geometry, water and labels, uploaded. */
  private *focusGeometrySteps(
    city: CompiledCity,
    source: CityGeometry,
    rendered: CityGeometry,
    focus: Focus,
    heights: NonNullable<Scene3D['geometry']>['heights'],
    job: FocusJob | undefined,
    { longest, totals }: { longest: Record<string, number>; totals: Record<string, number> },
  ) {
    const palette = this.palette;
    const made: Partial<FocusParts> = job?.made ?? {};
    made.palette = palette;
    if (job) job.part = 0;
    // TASK-523 (tiles): the streets and buildings are the tiles' (`advanceTiles`).
    const geometry = this.tileOrigin
      ? this.geometry!
      : (made.geometry = yield* timedSteps(
          'geometry',
          buildGeometrySteps(city, rendered, true, palette, focus, heights),
          longest,
          totals,
        ));
    if (job) job.part = 1;
    const water = (made.water = yield* timedSteps(
      'water',
      this.waterSteps(rendered, palette, focus),
      longest,
      totals,
    ));
    const labels = (made.labels = yield* timedSteps(
      'labels',
      this.labels.prepare(city, source, geometry.heights, focus),
      longest,
      totals,
    ));
    this.raisePlatformLabels(labels);
    // Phase E: uploaded before the swap, which then puts them in without a long frame.
    yield* timedSteps(
      'uploads',
      this.uploadSteps([
        ...(this.tileOrigin
          ? []
          : [
              geometry.surfaces,
              geometry.slabs,
              geometry.markings,
              geometry.crossings,
              geometry.places,
              this.buildingDetails
                ? geometry.context.detailedBuildings
                : geometry.context.buildings,
              ...(geometry.airside ?? []).map((a) => a.geometry),
            ]),
        water?.body,
        water?.footprint,
        water?.surface,
      ]),
      longest,
      totals,
    );
    return { geometry, palette, water, labels };
  }

  /** `focusSteps`'s trees, street furniture and night lights, made and uploaded. */
  private *focusDetailSteps(
    city: CompiledCity,
    source: CityGeometry,
    rendered: CityGeometry,
    geometry: NonNullable<Scene3D['geometry']>,
    job: FocusJob | undefined,
    keep: Focus,
    { longest, totals }: { longest: Record<string, number>; totals: Record<string, number> },
    near = false,
  ) {
    const made: Partial<FocusParts> = job?.made ?? {};
    if (job) job.part = 2;
    const details = (made.details = yield* timedSteps(
      'details',
      this.detailSteps(city, source, rendered, geometry, job?.placedIn ?? keep, keep, near),
      longest,
      totals,
    ));
    if (job) job.part = 3;
    const models = (made.made = yield* timedSteps(
      'made',
      this.detailPartsSteps(geometry, details),
      longest,
      totals,
    ));
    yield* timedSteps(
      'uploads',
      this.uploadSteps([
        details.street.group,
        models.trees.vegetation.group,
        ...Object.values(models.night ?? {}),
      ]),
      longest,
      totals,
    );
    return { details, made: models };
  }

  /** TASK-523 (tiles): the focus's water and labels, built for `focus` while the last show (the
   * tiles bring its streets and buildings); with `keep`, the labels placed in it stay (`swapFocus`). */
  private swapWater(focus: Focus, parts: Partial<FocusParts>, keep?: Focus) {
    const start = performance.now();
    const later: (() => void)[] = [];
    this.removeWater(later);
    this.disposeLater(() => {
      for (const dispose of later) dispose();
    });
    const renderedSource = this.renderedSource!;
    if (parts.water && parts.palette !== this.palette)
      for (const mesh of [parts.water.body, parts.water.footprint, parts.water.surface])
        disposeObject(mesh);
    this.water =
      parts.water && parts.palette === this.palette
        ? this.attachWater(parts.water)
        : this.addWater(renderedSource, this.palette);
    this.waterFocus = focus;
    setFarWaterFocus(focus);
    this.applyWater();
    this.setBelowGround(this.belowGround);
    this.labels.apply(parts.labels!, keep);
    this.updateLabelDataset();
    const light = this.light;
    if (this.water)
      for (const mesh of [this.water.body, this.water.footprint, this.water.surface])
        tintUnlit(mesh, light.ambient);
    this.shadowView = '';
    this.invalidate();
    this.canvas.dataset.swapMs = (performance.now() - start).toFixed(1);
  }

  /** With `keep` (Phase E's completion), the labels placed in that square stay where they are.
   * The far lamps light all but `lampHole`, where the focus's own street lamps stand. A focus
   * build swaps in its geometry (`only` 'geometry': streets, buildings, water, labels)
   * as soon as it is built, the street furniture, trees and night lights drawn meanwhile staying,
   * and its own of those after ('details'). */
  private swapFocus(
    focus: Focus,
    parts: Partial<FocusParts>,
    keep?: Focus,
    lampHole: Focus = focus,
    only?: 'geometry' | 'details',
  ) {
    const geometry = only === 'details' ? this.geometry! : parts.geometry!;
    const start = performance.now();
    // Where the swap's time goes (bench/region-perf.ts reads `swapStages`).
    const stages: Record<string, number> = {};
    let last = start;
    const lap = (name: string) => {
      const now = performance.now();
      stages[name] = Math.round(now - last);
      last = now;
    };
    const city = this.city!,
      source = this.source!,
      renderedSource = this.renderedSource!;
    this.disposeFocused(only);
    lap('dispose');
    if (only !== 'geometry') this.far?.lamps.setHole((this.lampHole = lampHole));
    if (only !== 'details') {
      this.focus = focus;
      if (this.far) setFarFocus(this.far.layer, focus, FOCUS_FADE_M);
      setFarWaterFocus(focus);
      this.canvas.dataset.focusHalf = String((focus.maxX - focus.minX) / 2);
      this.canvas.dataset.focus = `${focus.centre.x.toFixed(0)},${focus.centre.y.toFixed(0)}`;
      this.geometry = geometry;
      this.parkedCars?.setFocus(focus);
      this.updateParkedDataset();
      const material = this.buildings?.material;
      this.addSurfaces(city, geometry);
      // The guessed roofs drawn meanwhile take the new buildings' material (theirs goes with them).
      const guessed = this.styleExtras?.guessed?.group;
      if (material && this.buildings)
        guessed?.traverse((object) => {
          if (object instanceof Mesh && object.material === material)
            object.material = this.buildings!.material;
        });
      lap('surfaces');
    }
    if (only === undefined)
      this.addDetails(city, source, renderedSource, geometry, parts.details, parts.made);
    else if (only === 'details') this.addDetailParts(geometry, parts.details!, parts.made);
    else this.addPaint(source, geometry);
    if (only !== 'geometry')
      this.canvas.dataset.detailFocus = `${focus.centre.x.toFixed(0)},${focus.centre.y.toFixed(0)},${(focus.maxX - focus.minX) / 2}`;
    lap('details');
    if (only !== 'details') {
      this.addGround(geometry, true);
      lap('ground');
      // The water was built in the old palette if it changed meanwhile: built again in this one.
      if (parts.water && parts.palette !== this.palette)
        for (const mesh of [parts.water.body, parts.water.footprint, parts.water.surface])
          disposeObject(mesh);
      this.water =
        parts.water && parts.palette === this.palette
          ? this.attachWater(parts.water)
          : this.addWater(renderedSource, this.palette);
      this.applyWater();
      lap('water');
      this.setBelowGround(this.belowGround);
      this.labels.apply(parts.labels!, keep);
      this.updateLabelDataset();
      lap('labels');
      this.signalCount = 0;
    }
    this.collectFurniture();
    this.applyCasters();
    // TASK-523 (Phase E): the light as `applyLight` sets it, on the new parts alone; the rest of
    // the scene has it already. Their programs were requested as they were made (`focusSteps`),
    // so the next frame compiles none of the scene's again.
    const light = this.light;
    // The lists `disposeFocused` emptied hold only the new parts.
    for (const object of [
      ...(only !== 'details' ? this.focused : []),
      ...(only !== 'geometry' ? this.focusedDetails : []),
    ])
      tintUnlit(object, light.ambient);
    if (this.water && only !== 'details')
      for (const mesh of [this.water.body, this.water.footprint, this.water.surface])
        tintUnlit(mesh, light.ambient);
    if (this.buildings)
      setBuildingLights(
        this.buildings.material,
        light.windows,
        light.windowGlow,
        this.visual.churchLights ? light.lamps : undefined,
      );
    this.lightStreet(light);
    if (this.night) this.far?.lamps.setLevel(light.lamps, this.streetLightsVisible);
    lap('light');
    this.shadowView = '';
    this.invalidate();
    this.canvas.dataset.swapMs = (performance.now() - start).toFixed(1);
    this.canvas.dataset.swapStages = JSON.stringify(stages);
    if (import.meta.env.MODE === 'test') {
      // Test builds: the focus's drawn meshes, by kind (TASK-523 tiles: the draw calls it adds).
      const kinds: Record<string, number> = {};
      for (const root of [...this.focused, ...this.focusedDetails])
        root.traverse((o) => {
          if (!(o as Mesh).isMesh) return;
          const k = (o as InstancedMesh).isInstancedMesh ? 'instanced' : 'mesh';
          kinds[k] = (kinds[k] ?? 0) + 1;
        });
      this.canvas.dataset.focusMeshes = JSON.stringify(kinds);
    }
    this.swappedAt = performance.now();
  }

  /** Drops the focus's objects (`swapFocus`; with `only`, its geometry or its street furniture and
   * night lights): out of the scene now, disposed of once the next frame is drawn (TASK-523,
   * Phase E: the swap's own time). */
  private disposeFocused(only?: 'geometry' | 'details') {
    // TASK-523: the style's extras (guessed roofs, roof props, groves) are built again round the
    // new focus while the last show; its streets and buildings alone, with its trees to follow,
    // keep them as they are (`swapFocus` gives their roofs the new buildings' material). A build of
    // them under way read the focus swapped out. The crops and ground cover do not depend on it.
    if (only !== 'geometry' || this.extrasBuild) {
      this.dropExtrasBuild();
      this.extrasStale = true;
    }
    const later: (() => void)[] = [];
    if (this.geometry && this.buildings && only !== 'details') {
      const context = this.geometry.context;
      const other =
        this.buildings.geometry === context.buildings
          ? context.detailedBuildings
          : context.buildings;
      later.push(() => other.dispose());
    }
    const dropped = [
      ...(only !== 'details' ? this.focused.splice(0) : []),
      ...(only !== 'geometry' ? this.focusedDetails.splice(0) : []),
    ];
    for (const object of dropped) {
      object.removeFromParent();
      later.push(() => disposeObject(object));
    }
    if (only !== 'details') this.removeWater(later);
    this.disposeLater(() => {
      for (const dispose of later) dispose();
    });
  }

  /** Takes the water out; its disposal into `later` when given. */
  private removeWater(later?: (() => void)[]) {
    if (!this.water) return;
    // Every mesh under the body and the surface: the waterworks and the docks are groups.
    const meshes: Mesh[] = [this.water.footprint];
    for (const root of [this.water.body, this.water.surface])
      root.traverse((o) => {
        if (o instanceof Mesh) meshes.push(o);
      });
    for (const mesh of meshes) {
      mesh.removeFromParent();
      const dispose = () => {
        mesh.geometry.dispose();
        for (const m of [mesh.material].flat()) m.dispose();
      };
      if (later) later.push(dispose);
      else dispose();
    }
    this.water = undefined;
  }

  /** The furniture that casts shadows (`applyCasters`). */
  private collectFurniture() {
    this.furniture = [];
    for (const group of [this.street?.group, this.walkSignals?.group])
      group?.traverse((object) => {
        if (object instanceof Mesh && object.castShadow) this.furniture.push(object);
      });
    this.furniture.push(...this.signalPosts);
  }

  private addMesh(shape: BufferGeometry, color: number, shadow = true) {
    const mesh = new Mesh(shape, new MeshLambertMaterial({ color, side: DoubleSide }));
    mesh.receiveShadow = true;
    mesh.castShadow = shadow;
    this.content.add(mesh);
    return mesh;
  }
  /** TASK-523: an object built from the focus's geometry, which a refocus replaces. */
  private addFocused<T extends Object3D>(object: T): T {
    this.content.add(object);
    this.focused.push(object);
    return object;
  }
  /** TASK-523: the focus's street furniture and night lights, which a near square's build
   * replaces apart from its geometry (`swapFocus`). */
  private addFocusedDetail<T extends Object3D>(object: T): T {
    this.content.add(object);
    this.focusedDetails.push(object);
    return object;
  }
  private addFocusMesh(shape: BufferGeometry, color: number, shadow = true) {
    return this.addFocused(this.addMesh(shape, color, shadow));
  }

  /** The road surfaces. */
  private addSurfaces(city: CompiledCity, geometry: NonNullable<Scene3D['geometry']>) {
    const terrain = geometry.heights.terrain;
    // Large airfields share the same opaque asphalt texture across road surfaces. Drawing
    // an untextured copy underneath repeats the entire road and its shadow pass.
    if (!city.airside)
      this.addFocusMesh(geometry.surfaces, style.asphalt, !terrain.grid).renderOrder =
        flatOrder.road;
    if (terrain.grid) {
      // Ground asphalt cannot cast a useful shadow onto itself. Only decks and
      // raised approaches enter the shadow pass; their visible mesh is unchanged.
      const positions: number[] = [],
        p = geometry.surfaces.getAttribute('position');
      const count = geometry.surfaces.index?.count ?? p.count;
      for (let i = 0; i < count; i += 3) {
        const indices = [0, 1, 2].map((j) => geometry.surfaces.index?.getX(i + j) ?? i + j);
        if (!indices.some((j) => p.getY(j) - terrain.groundAt(p.getX(j), p.getZ(j)) > 0.3))
          continue;
        for (const j of indices) positions.push(p.getX(j), p.getY(j), p.getZ(j));
      }
      const caster = new Mesh(
        new BufferGeometry().setAttribute('position', new Float32BufferAttribute(positions, 3)),
        new MeshBasicMaterial({
          side: DoubleSide,
          colorWrite: false,
          depthWrite: false,
        }),
      );
      caster.castShadow = true;
      caster.layers.set(vehicleShadowLayer);
      this.addFocused(caster);
    }
    const asphalt = this.addFocusMesh(geometry.surfaces, style.asphalt, !terrain.grid);
    asphalt.material.map = surfaceTexture('asphalt');
    asphalt.renderOrder = flatOrder.road;
  }

  /** TASK-523 (Phase E): geometry made beside the drawn scene, to be uploaded to the GPU a share
   * a frame before it joins the scene (`uploadSteps`): uploaded in the frame that first drew it,
   * a whole focus held that frame 150 ms or more on the region. */
  private uploads: (BufferGeometry | InstancedMesh)[] = [];
  private uploadScene: Scene | undefined;

  /** TASK-523 (Phase E): the scene's geometry not uploaded yet, uploaded a share a step during the
   * build (which draws no frame meanwhile). */
  private *uploadBuiltSteps() {
    const parts: (BufferGeometry | InstancedMesh)[] = [];
    this.content.traverse((o) => {
      const item =
        o instanceof InstancedMesh
          ? o
          : (o as Mesh).geometry instanceof BufferGeometry
            ? (o as Mesh).geometry
            : undefined;
      if (!item || this.builtUploads.has(item)) return;
      this.builtUploads.add(item);
      parts.push(item);
    });
    this.uploads.push(...parts);
    // Nothing else queues uploads during the build (a refocus waits for it).
    while (this.uploads.length) {
      this.uploadSome();
      yield 'uploads';
    }
  }
  private builtUploads = new WeakSet<BufferGeometry | InstancedMesh>();

  /** Queues `parts`' geometry for upload and waits, a frame a step, until it is all uploaded. */
  private *uploadSteps(
    parts: readonly (Object3D | BufferGeometry | undefined)[],
  ): Generator<string, void, unknown> {
    const queue = new Set<BufferGeometry | InstancedMesh>();
    const take = (item: BufferGeometry | InstancedMesh) => {
      if (queue.has(item)) return;
      queue.add(item);
      // One disposed of meanwhile (a refocus dropped this focus) is not uploaded again.
      const geometry = item instanceof InstancedMesh ? item.geometry : item;
      geometry.addEventListener('dispose', () => {
        const at = this.uploads.indexOf(item);
        if (at >= 0) this.uploads.splice(at, 1);
      });
    };
    for (const part of parts) {
      if (!part) continue;
      if (part instanceof BufferGeometry) take(part);
      else
        part.traverse((o) => {
          if (o instanceof InstancedMesh) take(o);
          else if ((o as Mesh).geometry instanceof BufferGeometry) take((o as Mesh).geometry);
        });
    }
    this.uploads.push(...queue);
    while (queue.size && [...queue].some((item) => this.uploads.includes(item))) yield 'uploads';
  }

  /** Draws the next share of `uploads` with nothing written (no colour, no depth), so three
   * uploads their buffers now; up to 8 MB a frame. */
  private uploadSome() {
    const scene = (this.uploadScene ??= new Scene());
    scene.overrideMaterial ??= new MeshBasicMaterial({
      colorWrite: false,
      depthWrite: false,
      depthTest: false,
    });
    let bytes = 0;
    while (this.uploads.length && bytes < 8e6) {
      const item = this.uploads.shift()!;
      const geometry = item instanceof InstancedMesh ? item.geometry : item;
      let proxy: Mesh;
      if (item instanceof InstancedMesh) {
        const instanced = new InstancedMesh(geometry, undefined, item.count);
        instanced.instanceMatrix = item.instanceMatrix;
        instanced.instanceColor = item.instanceColor;
        proxy = instanced;
      } else proxy = new Mesh(geometry);
      proxy.frustumCulled = false;
      scene.add(proxy);
      for (const attribute of [
        ...Object.values(geometry.attributes),
        ...(geometry.index ? [geometry.index] : []),
      ])
        bytes += (attribute.array as ArrayLike<number> & { byteLength?: number }).byteLength ?? 0;
    }
    const autoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.renderer.render(scene, this.camera);
    this.renderer.autoClear = autoClear;
    scene.clear();
  }

  /** TASK-523 (Phase E): compiles the scene's programs in the background, and with `reflected`
   * those it draws into a render target (the water's reflection: linear colour, no tone curve);
   * resolves once they are ready. Test builds log how many it made and when. */
  private compileInBackground(label: string, reflected = false): Promise<unknown> {
    const start = performance.now();
    const before = this.renderer.info.programs?.length ?? 0;
    const programs = [this.renderer.compileAsync(this.scene, this.camera)];
    if (reflected) {
      // The programs are made as the compile is asked for (its waiting alone is deferred).
      const target = new WebGLRenderTarget(1, 1);
      const previous = this.renderer.getRenderTarget();
      this.renderer.setRenderTarget(target);
      programs.push(this.renderer.compileAsync(this.scene, this.camera));
      this.renderer.setRenderTarget(previous);
      target.dispose();
    }
    const compiling = Promise.all(programs);
    if (import.meta.env.MODE !== 'test') return compiling;
    const issued = performance.now() - start;
    void compiling.then(() =>
      console.debug(
        '[3d-programs]',
        'background ' + label,
        Math.round(issued),
        Math.round(performance.now() - start),
        before,
        this.renderer.info.programs?.length ?? 0,
      ),
    );
    return compiling;
  }

  /** Phase E (TASK-523): requests the programs of parts about to join the drawn scene, a part a
   * step, so that the frame they join does not compile them. */
  private *warmProgramsSteps(label: string, parts: readonly Object3D[]) {
    let busy = 0;
    const before = this.renderer.info.programs?.length ?? 0;
    for (const part of parts) {
      if (!part.visible) continue;
      const start = performance.now();
      this.renderer.compile(part, this.camera, this.scene);
      busy += performance.now() - start;
      yield;
    }
    if (import.meta.env.MODE === 'test')
      console.debug(
        '[3d-programs]',
        label,
        Math.round(busy),
        before,
        this.renderer.info.programs?.length ?? 0,
      );
  }

  /** Trees, street furniture, night lights, slabs and paint. */
  /** The focus's trees and street furniture before they are drawn (`addDetails`), a part at a
   * time: a refocus prepares them while the old focus draws (TASK-523). */
  private *detailSteps(
    city: CompiledCity,
    source: CityGeometry,
    renderedSource: CityGeometry,
    geometry: NonNullable<Scene3D['geometry']>,
    focus: Focus | undefined,
    /** TASK-523 (Phase E): only those within this part of `focus`, placed as for `focus`. */
    keep: Focus | undefined = focus,
    /** TASK-523 (close-up first): placed round `keep` alone, as `focus` places them there
     * (`placeDetailsNearSteps`), unless `focus`'s placement is at hand. */
    near = false,
  ) {
    const placementStart = performance.now();
    // TASK-523: the 2D view's placement covers its detail area; a focus reaching beyond it places
    // its own, so the trees and street furniture stand wherever the camera is.
    const detail = detailFocus(city);
    const within =
      !focus ||
      !detail ||
      (focus.minX >= detail.minX &&
        focus.maxX <= detail.maxX &&
        focus.minY >= detail.minY &&
        focus.maxY <= detail.maxY);
    // Test builds: each part's time (`refocusParts`).
    const totals = this.detailTotals,
      longest = {};
    // From the map's own source, as the 2D view places them: placed once for both (TASK-198).
    const mapped = asMapped(source);
    const placed = yield* timedSteps(
      'placing',
      within
        ? placeDetailsSteps(city, mapped, detail)
        : near && keep && this.placedFor?.key !== focusKey(focus!)
          ? placeDetailsNearSteps(city, mapped, focus!, keep)
          : this.placedInSteps(city, mapped, focus!),
      longest,
      totals,
    );
    const details = yield* timedSteps('keeping', focusDetailsSteps(placed, keep), longest, totals);
    yield 'placed';
    // TASK-509: none in a rail cutting, where the ground is open; none reaching a track bed.
    const clear = yield* timedSteps('clearance', this.vegetationClearSteps(), longest, totals);
    const trees: Tree[] = [];
    for (const [i, t] of details.trees.trees.entries()) {
      if (i % 500 === 499) yield 'clearing';
      if (clear(t.pos, t.crownM / 2, t.source === 'osm' || t.source === 'row')) trees.push(t);
    }
    yield 'cleared trees';
    // Wooded banks on the terrain's steep open ground (slopes.ts), within what the placement
    // leaves of the tree cap; none on flat ground. Those of the focus on a place built round the
    // camera.
    const generated = details.trees.trees.length - details.trees.counts.osm;
    const banks = slopeTrees(
      geometry.heights.terrain,
      renderedSource.context?.features ?? [],
      clear,
      trees,
      Math.max(0, treeCap - generated),
    ).filter((t) => inFocus(keep, [t.pos]));
    const placementMs = performance.now() - placementStart;
    yield 'cleared';
    const streetStart = performance.now();
    const street = yield* timedSteps(
      'furniture',
      buildStreetSteps(details.street, city, geometry.heights),
      longest,
      totals,
    );
    yield 'street';
    street.signs.add(buildBeacons(city, renderedSource, geometry.heights));
    return {
      details,
      trees: trees.concat(banks),
      banks: banks.length,
      street,
      placementMs,
      streetMs: performance.now() - streetStart,
    };
  }

  /** The whole place's allotments, ground solar, structures, plumes' emitters and landforms, made
   * once a build. */
  private addPlaceObjects(
    source: CityGeometry,
    renderedSource: CityGeometry,
    terrain: NonNullable<Scene3D['geometry']>['heights']['terrain'],
  ) {
    const clear = this.vegetationClear();
    // The allotments' sheds and hedges, laid out as their plots on the ground and their trees.
    this.allotments = buildAllotments(
      allotmentLayouts(asMapped(source)).values(),
      (x, y) => terrain.groundAt(x, y),
      (p, radius) => clear(p, radius),
    );
    this.canvas.dataset.allotments = JSON.stringify(this.allotments.counts);
    this.content.add(this.allotments.group);
    // Ground solar's panel tables (render/solar.ts): placed once, when a preset first draws them
    // (none on Low); built near the target.
    const solarFeatures = asMapped(source).context?.features ?? [];
    const south = (source.geo?.origin.lat ?? 1) < 0 ? -1 : 1;
    this.solar = solarFeatures.some((f) => f.sub === 'solar' || f.sub === 'solar:array')
      ? {
          place: () => {
            const tables = solarTables(solarFeatures, (p, radius) => clear(p, radius), south);
            this.canvas.dataset.solarTables = String(tables.count);
            return tables.count
              ? new SolarField(tables, (x, y) => terrain.groundAt(x, y))
              : undefined;
          },
          ready: false,
        }
      : undefined;
    const features = renderedSource.context?.features ?? [];
    this.structures = buildStructures(features, terrain);
    this.canvas.dataset.structures = JSON.stringify(this.structures?.counts ?? {});
    if (this.structures) this.content.add(this.structures.group);
    this.plumeEmitters = this.structures
      ? plumeEmitters(this.structures.instances, features, (x, y) => terrain.groundAt(x, y))
      : [];
    this.canvas.dataset.plumes =
      import.meta.env.MODE === 'test'
        ? JSON.stringify(this.plumeEmitters.map((e) => [e.kind, e.x, e.z, e.top].map(String)))
        : String(this.plumeEmitters.length);
    this.landforms = buildLandforms(features, terrain, this.palette);
    if (this.landforms) {
      this.landforms.group.visible = this.surroundingsVisible;
      this.content.add(this.landforms.group);
    }
    this.canvas.dataset.landforms = JSON.stringify(this.landforms?.counts ?? {});
  }

  /** TASK-523: the trees and street furniture placed in `focus` beyond the 2D view's detail area,
   * kept for the next build placed in the same focus (`placedFor`). */
  private *placedInSteps(city: CompiledCity, source: CityGeometry, focus: Focus) {
    const key = focusKey(focus);
    if (this.placedFor?.key === key) return this.placedFor.details;
    const details = yield* placeDetailsInSteps(city, source, focus);
    this.placedFor = { key, details };
    return details;
  }

  private addDetails(
    city: CompiledCity,
    source: CityGeometry,
    renderedSource: CityGeometry,
    geometry: NonNullable<Scene3D['geometry']>,
    prepared = finish(this.detailSteps(city, source, renderedSource, geometry, this.focus)),
    made?: DetailParts,
  ) {
    this.addDetailParts(geometry, prepared, made);
    this.addPaint(source, geometry);
  }

  /** The road slabs and paint of `addDetails`. */
  private addPaint(source: CityGeometry, geometry: NonNullable<Scene3D['geometry']>) {
    reflect(this.addFocusMesh(geometry.slabs, 0x899b99));
    const paint = this.addFocusMesh(geometry.markings, 0xffffff, false);
    paint.material.vertexColors = true;
    thinPaint(paint.material);
    paint.renderOrder = flatOrder.markings;
    const crossings = this.addFocusMesh(
      geometry.crossings,
      markingThemes[cityMarkingTheme(source)].colors.stop,
      false,
    );
    crossings.renderOrder = flatOrder.crossings;
    this.paint = [paint, crossings];
  }

  /** The trees, street furniture and night lights of `addDetails`. */
  private addDetailParts(
    geometry: NonNullable<Scene3D['geometry']>,
    prepared: ReturnType<Scene3D['detailSteps']> extends Steps<infer T> ? T : never,
    made?: DetailParts,
  ) {
    const terrain = geometry.heights.terrain;
    const { details, trees, street } = prepared;
    const placed = details.trees;
    this.canvas.dataset.treePlacementMs = String(prepared.placementMs);
    this.treeCounts = { ...placed.counts, wood: placed.counts.wood + prepared.banks };
    this.canvas.dataset.treeCounts = JSON.stringify(this.treeCounts);
    this.canvas.dataset.treeCap = String(placed.capped);
    this.trees = { trees, groundAt: (p) => terrain.groundAt(p.x, p.y) };
    this.treeLook = '';
    if (made) this.attachTrees(made.trees);
    else this.buildTrees();
    this.streetCounts = details.street.counts;
    this.canvas.dataset.streetCounts = JSON.stringify(details.street.counts);
    this.canvas.dataset.streetPlacementMs = String(prepared.streetMs);
    this.street = street;
    this.addFocusedDetail(street.group);
    this.night = made?.night ?? this.makeNight(geometry, street);
    for (const mesh of Object.values(this.night)) this.addFocusedDetail(mesh);
    // The drawn styles' water draws the street lamps out into streaks after dark.
    reflectInStyles(street.heads, this.night.lampHalos);
    this.canvas.dataset.nightLights = JSON.stringify(
      Object.fromEntries(Object.entries(this.night).map(([key, mesh]) => [key, mesh.count])),
    );
  }

  /** The night's light points: the focus's lamps, platforms and signals. */
  private makeNight(
    geometry: NonNullable<Scene3D['geometry']>,
    street: { lampLights: readonly { pool: LightPoint; halo: LightPoint }[] },
  ) {
    return finish(this.makeNightSteps(geometry, street));
  }

  /** `makeNight` a kind of light a step (TASK-523, Phase E). */
  private *makeNightSteps(
    geometry: NonNullable<Scene3D['geometry']>,
    street: { lampLights: readonly { pool: LightPoint; halo: LightPoint }[] },
  ) {
    const lampPools = buildPools(street.lampLights.map((l) => l.pool));
    yield 'lamp pools';
    const lampHalos = buildHalos(street.lampLights.map((l) => l.halo));
    yield 'lamp halos';
    const platformPools = buildPools(this.platformPools);
    yield 'platform pools';
    return {
      lampPools,
      lampHalos,
      platformPools,
      signalHalos: buildHalos(
        geometry.heads.map((head) => ({
          x: head.x,
          y: head.y,
          z: head.height + signalMountM,
          radiusM: 0.75,
          color: style.signalRed,
        })),
      ),
    };
  }

  /** TASK-523: the far layer of a place built round the camera (far.ts), made once a city. */
  private *addFarSteps(
    city: CompiledCity,
    renderedSource: CityGeometry,
    geometry: NonNullable<Scene3D['geometry']>,
    /** Test builds' stage log (`citySteps`). */
    stage: (name: string) => void = () => {},
  ) {
    const start = performance.now();
    const far = yield* stagedSteps(
      buildFarLayerSteps(
        city,
        renderedSource.context?.features ?? [],
        geometry.heights.terrain,
        this.palette,
      ),
      (label) => stage(`far ${label}`),
    );
    stage('far layer');
    setFarFocus(far, this.focus!, FOCUS_FADE_M);
    setFarWaterFocus(this.waterFocus ?? this.focus!);
    const buildings = new Mesh(
      far.buildings,
      farBuildingMaterial(far, this.palette.buildings.window),
    );
    buildings.castShadow = buildings.receiveShadow = true;
    buildings.customDepthMaterial = farDepthMaterial(far);
    // The guessed ridges rise in the style that guesses roofs (far.ts).
    buildings.onBeforeRender = () => {
      const style = this.styles.selected;
      this.far!.layer.uniforms.farGuess.value =
        style !== 'standard' && looks[style].extras?.guessedRoofs ? 1 : 0;
    };
    const roads = new Mesh(far.roads, farRoadMaterial(far));
    roads.receiveShadow = true;
    // Their boxes span the whole place: never culled.
    buildings.frustumCulled = roads.frustumCulled = false;
    // Their arrays leave once uploaded (far.ts): never picked.
    buildings.raycast = roads.raycast = () => {};
    buildings.name = 'far buildings';
    roads.name = 'far roads';
    const lampPoints = yield* farLampPointsSteps(
      city,
      renderedSource.context?.features ?? [],
      geometry.heights.terrain,
    );
    const lamps = buildFarLamps(lampPoints, () => this.night);
    lamps.setHole((this.lampHole = this.focus));
    this.content.add(buildings, roads, lamps.mesh);
    this.far = { layer: far, buildings, roads, lamps, lampPoints };
    this.canvas.dataset.far = JSON.stringify({
      buildMs: Math.round(performance.now() - start),
      buildingVertices: far.buildings.getAttribute('position').count,
      ...far.counts,
      roadVertices: far.roads.getAttribute('position').count,
      lamps: lamps.count,
    });
  }

  /** TASK-523: a place built round the camera thins its buildings out toward the focus's edge
   * (`fadeToFocus`), on flat ground. */
  private fadeBuildings() {
    if (!this.focus || !this.buildings || (this.terrainEnabled && this.source?.terrain)) return;
    // TASK-523 (tiles): a material that has it already takes the new box (its program keeps the
    // uniforms it was compiled with).
    const fade = this.buildings.material.userData.focusFade as
      { focusBox: { value: Vector4 } } | undefined;
    if (fade)
      fade.focusBox.value.set(this.focus.minX, this.focus.minY, this.focus.maxX, this.focus.maxY);
    else fadeToFocus(this.buildings.material, this.focus, FOCUS_FADE_M);
  }

  /** The bridge piers, one instanced mesh (TASK-523 tiles: made again as tiles come and go). */
  private addPiers(spots: NonNullable<Scene3D['geometry']>['piers']) {
    const transform = new Object3D();
    const piers = new InstancedMesh(
      new BoxGeometry(1.2, 1, 1.2),
      new MeshLambertMaterial({ color: PIER_COLOUR }),
      spots.length,
    );
    spots.forEach((pier, i) => {
      transform.position.set(pier.x, pier.base + pier.height / 2, pier.y);
      transform.scale.set(1, pier.height, 1);
      transform.updateMatrix();
      piers.setMatrixAt(i, transform.matrix);
    });
    piers.castShadow = piers.receiveShadow = true;
    piers.name = 'piers';
    this.addFocused(piers);
    // TASK-512: they show in the water.
    reflect(piers);
    this.piers = piers;
    return piers;
  }
  private piers: InstancedMesh | undefined;

  /** The context's open ground: one ordered mesh (`groundMaterial`). */
  private addSurroundings(
    geometry: NonNullable<Scene3D['geometry']>,
    wideGround?: ReturnType<Scene3D['wideGround']>,
    farWater?: ReturnType<typeof buildFarWater>,
  ) {
    // On terrain the terrain's ground (`buildTerrainGround`) has the whole place's.
    const wide = this.wideSurroundings();
    const ground = wide ? (wideGround ?? this.wideGround()) : geometry.context.ground;
    if (wide) {
      geometry.context.ground.dispose();
      this.addFarWater(farWater);
    }
    this.surroundings = this.focus
      ? this.addMesh(ground, 0xffffff, false)
      : this.addFocusMesh(ground, 0xffffff, false);
    this.surroundings.material.vertexColors = true;
    this.surroundings.material.dispose();
    this.surroundings.material = groundMaterial(Boolean(this.focus));
    // Broad terrain first, then water/green and lines, in one ordered mesh.
    // It cannot write depth against itself where context areas overlap.
    this.surroundings.material.depthWrite = false;
    // Tiles are transparent too: keep terrain after them even at full opacity.
    this.surroundings.material.transparent = true;
    this.surroundings.renderOrder = 3;
    this.setSurroundings(this.surroundingsVisible, this.buildingsVisible);
  }

  /** TASK-523: the water beyond the focus of a place built round the camera, made once (again
   * for a new palette). */
  private addFarWater(built?: ReturnType<typeof buildFarWater>) {
    for (const mesh of [this.farWater?.body, this.farWater?.footprint, this.farWater?.surface])
      if (mesh) {
        mesh.removeFromParent();
        disposeObject(mesh);
      }
    const far = built ?? buildFarWater(this.renderedSource!.context?.features ?? [], this.palette);
    this.canvas.dataset.farWater = JSON.stringify(far.stats);
    this.farWater = far.empty ? undefined : far;
    if (!this.farWater) return;
    this.content.add(far.body, far.footprint, far.surface);
    reflect(far.body);
    setWaterWind(far.surface.geometry, waterWindOf(this.weather));
    this.applyWater();
  }

  /** TASK-523: the whole place's open ground, for a place built round the camera: a few
   * thousand land-use, green and water areas and waterways, light beside its buildings. */
  private wideGround() {
    return finish(this.wideGroundSteps());
  }

  /** `wideGround` a few features at a time (steps.ts): 0.7 s of the 3D build in one task on the
   * full region (TASK-523). */
  private *wideGroundSteps() {
    const source = this.source!;
    const features = (source.context?.features ?? []).filter(
      (f) =>
        (f.kind === 'area' && f.class !== 'building') ||
        (f.kind === 'line' && f.class === 'waterway'),
    );
    yield;
    const ground = (yield* buildContextSteps(
      features,
      undefined,
      true,
      this.palette,
      undefined,
      Boolean(source.airport),
      undefined,
      false,
      false,
    )).ground;
    return ground;
  }

  /** Whether the surroundings are the whole place's open ground (`wideGround`). */
  private wideSurroundings() {
    return Boolean(this.focus) && !(this.terrainEnabled && this.source?.terrain);
  }
  /** Place tints, airside paving, buildings, the surroundings, piers and signals. */
  private addGround(
    geometry: NonNullable<Scene3D['geometry']>,
    refocus = false,
    wideGround?: ReturnType<Scene3D['wideGround']>,
    farWater?: ReturnType<typeof buildFarWater>,
  ) {
    const places = this.addFocusMesh(geometry.places, 0xffffff, false);
    places.material.vertexColors = true;
    places.name = 'places';
    setGroundTier(places.material, groundTier.places);
    if (this.opensGround) skipTrench(places.material);
    places.visible = this.placesVisible;
    for (const { kind, geometry: shape } of geometry.airside ?? []) {
      const airside = this.addFocusMesh(shape, 0xffffff, false);
      airside.material.vertexColors = true;
      setGroundTier(airside.material, groundTier[kind]);
    }
    this.buildings = this.addFocusMesh(
      this.buildingDetails ? geometry.context.detailedBuildings : geometry.context.buildings,
      0xffffff,
    );
    this.buildings.material.dispose();
    // TASK-735: the themes' code compiled in where the city draws themes (geometry.ts).
    this.buildings.material = buildingMaterial(
      this.palette.buildings.window,
      geometry.context.palette,
      this.source?.context?.themes === 'tagged',
    );
    this.buildings.material.side = DoubleSide;
    this.fadeBuildings();
    this.canvas.dataset.contextBuildMs = geometry.context.buildMs.toFixed(1);
    this.canvas.dataset.buildingTriangles = JSON.stringify(geometry.context.buildingTriangles);
    this.canvas.dataset.roofStats = JSON.stringify(geometry.context.roofStats);
    this.canvas.dataset.buildingDetails = String(this.buildingDetails);
    // TASK-523: a place built round the camera has its woods, fields and water everywhere
    // (`wideGround`), made once; a refocus keeps them.
    if (this.focus && this.surroundings && refocus) {
      geometry.context.ground.dispose();
      this.setSurroundings(this.surroundingsVisible, this.buildingsVisible);
    } else this.addSurroundings(geometry, wideGround, farWater);
    this.addPiers(geometry.piers);
    const transform = new Object3D();
    // TASK-512: bridges, their piers and the buildings show in the water.
    reflect(this.buildings, this.footbridges, this.rail?.group.getObjectByName('rail-structures'));
    const poles = new InstancedMesh(
      new BoxGeometry(0.15, 6, 0.15),
      new MeshLambertMaterial({ color: 0x637773 }),
      geometry.supports.length,
    );
    const arms = new InstancedMesh(
      new BoxGeometry(1, 1, 1),
      new MeshLambertMaterial({ color: 0x637773 }),
      geometry.supports.length,
    );
    const boxes = new InstancedMesh(
      new BoxGeometry(0.55, 0.95, 0.4),
      new MeshLambertMaterial({ color: 0x344843 }),
      geometry.heads.length,
    );
    this.lamps = new InstancedMesh(
      new PlaneGeometry(0.32, 0.32).translate(0, 0, 0.205),
      new MeshBasicMaterial(),
      geometry.heads.length,
    );
    (this.lamps.material as MeshBasicMaterial).userData.lit = true;
    transform.scale.setScalar(1);
    geometry.supports.forEach((support, i) => {
      transform.position.set(support.x, support.height + support.clearanceM / 2, support.y);
      transform.updateMatrix();
      poles.setMatrixAt(i, transform.matrix);
      const from = new Vector3(support.x, support.height + support.clearanceM, support.y);
      const to = new Vector3(support.end.x, support.end.height + support.clearanceM, support.end.y);
      const direction = to.clone().sub(from);
      transform.position.copy(from).add(to).multiplyScalar(0.5);
      transform.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), direction.clone().normalize());
      transform.scale.set(0.12, direction.length(), 0.12);
      transform.updateMatrix();
      arms.setMatrixAt(i, transform.matrix);
      transform.rotation.set(0, 0, 0);
      transform.scale.setScalar(1);
    });
    geometry.heads.forEach((head, i) => {
      transform.position.set(head.x, head.height + signalMountM, head.y);
      transform.rotation.set(0, signalRotationY(head.heading), 0);
      transform.updateMatrix();
      boxes.setMatrixAt(i, transform.matrix);
      this.lamps!.setMatrixAt(i, transform.matrix);
    });
    poles.castShadow = arms.castShadow = boxes.castShadow = true;
    for (const mesh of [poles, arms, boxes, this.lamps]) this.addFocused(mesh);
    this.signalPosts = [poles, arms, boxes];
  }

  private currentTreeLook(): TreeLook {
    const v = this.visual;
    return {
      weights: mixWeights(v, this.lightOrigin),
      season: foliageSeason(v, this.lightOrigin),
      colour: v.foliageColour,
      variation: v.colourVariation,
      castShadow: v.casters.trees,
      seasonal: v.seasonalTrees,
    };
  }

  /** Where no vegetation grows in 3D (render/vegetation.ts, with the track beds), for the trees
   * and the style extras; and none in a rail cutting (TASK-509). Built once per city, a piece at
   * a time (steps.ts, TASK-523); in 2D let go (`releaseRefocusCaches`). */
  private *vegetationClearSteps(): Steps<(p: Vec2, radius: number, mapped?: boolean) => boolean> {
    const { city, source } = this;
    if (!city || !source) return () => true;
    if (this.clearance?.city !== city || this.clearance.source !== source)
      this.clearance = {
        city,
        source,
        clear: yield* vegetationClearanceSteps(city, source, true),
      };
    // TASK-523: looked up at each call, not held, so the clearance goes when the scene lets go of
    // it in 2D even where something keeps this test; a test called after that builds it again.
    return (p: Vec2, radius: number, mapped = false) =>
      this.clearanceOf(city, source)(p, radius, mapped) &&
      !this.rail?.inCutting(p) &&
      !this.tunnels?.open(p);
  }

  /** `vegetationClearSteps` at once. */
  private vegetationClear() {
    return finish(this.vegetationClearSteps());
  }

  private clearanceOf(city: CompiledCity, source: CityGeometry) {
    if (this.clearance?.city === city && this.clearance.source === source)
      return this.clearance.clear;
    // Every caller in the build and refocus asks `vegetationClearSteps` first, which builds it a
    // piece at a time; built here it is one long task, so test builds say so (bench/region-perf).
    if (import.meta.env.MODE === 'test')
      console.warn('[clearance] built in one task, not a piece at a time');
    const clear = finish(vegetationClearanceSteps(city, source, true));
    if (this.city === city && this.source === source) this.clearance = { city, source, clear };
    return clear;
  }

  /** TASK-341: the trees in the settings' look, rebuilt only when it changes. */
  private buildTrees() {
    if (!this.trees) return;
    const look = this.currentTreeLook();
    if (treeLookKey(look) === this.treeLook) return;
    const visible = this.treesVisible();
    // The old go first, before the new are made.
    if (this.vegetation && this.crowns) {
      this.vegetation.group.removeFromParent();
      this.disposeTrees({ vegetation: this.vegetation, crowns: this.crowns });
      this.vegetation = this.crowns = undefined;
    }
    const vegetation = buildVegetation(this.trees.trees, this.trees.groundAt, look);
    this.attachTrees(
      { look, vegetation, crowns: crownTwins(vegetation.group, look.season === 'winter') },
      visible,
    );
  }

  private treesVisible() {
    return (
      this.vegetation && {
        natural: this.vegetation.natural.visible,
        street: this.vegetation.street.visible,
      }
    );
  }

  /** Puts trees made for a look in the scene, for those before; the look now asked for if it has
   * changed since they were made. */
  private attachTrees(made: DetailParts['trees'], visible = this.treesVisible()) {
    if (treeLookKey(made.look) !== treeLookKey(this.currentTreeLook())) {
      this.disposeTrees(made);
      this.treeLook = '';
      this.buildTrees();
      return;
    }
    this.treeLook = treeLookKey(made.look);
    this.invalidate();
    this.shadowView = '';
    if (this.vegetation && this.crowns) {
      const old = { vegetation: this.vegetation, crowns: this.crowns };
      old.vegetation.group.removeFromParent();
      // After the next draw, which no longer has them.
      this.disposeLater(() => this.disposeTrees(old));
    }
    const { look, vegetation, crowns } = made;
    this.vegetation = vegetation;
    this.crowns = crowns;
    if (visible) {
      this.vegetation.natural.visible = visible.natural;
      this.vegetation.street.visible = visible.street;
    }
    this.content.add(this.vegetation.group);
    // TASK-512: the trees show in the water too.
    reflect(this.vegetation.group);
    this.canvas.dataset.treeKits = JSON.stringify(this.vegetation.counts);
    this.canvas.dataset.treeLook = JSON.stringify({ season: look.season, seasonal: look.seasonal });
  }

  private disposeTrees({
    vegetation,
    crowns,
  }: {
    vegetation: DetailParts['trees']['vegetation'];
    crowns: CrownTwins;
  }) {
    crowns.dispose();
    vegetation.group.traverse((object) => {
      if (object instanceof InstancedMesh) {
        object.geometry.dispose();
        (object.material as MeshLambertMaterial).dispose();
        object.dispose();
      }
    });
  }

  /** TASK-341: each caster class on or off in the sun's shadow. */
  private applyCasters() {
    const c = this.visual.casters;
    if (this.buildings) this.buildings.castShadow = c.buildings;
    this.vehicles.mesh.castShadow = c.vehicles;
    this.walkers.mesh.castShadow = c.people;
    for (const mesh of this.furniture) mesh.castShadow = c.furniture;
    this.vegetation?.setCastShadow(c.trees);
    this.aircraft?.setQuality(c.aircraft, this.visual.dropLines);
  }

  /** The scene's light: the settings' at `minute`, in their weather. All white is lit by the
   * clear Day light whatever the time and weather (lighting.ts litBy); the rain or snow still
   * falls. */
  private litLight(settings: VisualSettings, minute: number, canvas: number, origin?: LonLat) {
    const light = sceneLight(litBy(settings), minute * 60, canvas, origin);
    return settings.allWhite ? light : weatherLight(light, this.weather);
  }

  /** TASK-163, TASK-341: the view's lighting and quality settings at the project's `origin`.
   * View-only: they never reach the simulation, the project or their hashes. */
  setVisual(settings: VisualSettings, timeS: number, origin?: LonLat) {
    // Following the clock, the light moves once a simulated minute; All white keeps the day's.
    const minute = litBy(settings).mode === 'clock' ? Math.floor(timeS / 60) : 0;
    if (settings === this.visual && minute === this.lightMinute && origin === this.lightOrigin)
      return;
    const previous = this.visual;
    this.visual = settings;
    this.lightMinute = minute;
    this.lightOrigin = origin;
    this.weather = weatherOf[settings.weather];
    this.turbines?.setWind(this.weather);
    this.light = this.litLight(settings, minute, this.palette.background, origin);
    if (settings !== previous) this.applyQuality(previous);
    this.buildTrees();
    // The lawns' colours: the place's climate in the season the trees show.
    setGrass(
      grassPalette(climateZone(lightPlace(settings, origin)), foliageSeason(settings, origin)),
    );
    this.applyLight();
    this.styles.occlusion = settings.ambientOcclusion;
    this.styles.occlusionStrength = settings.occlusionStrength;
    this.styles.setBuildingColour(settings.buildingSaturation, settings.buildingHue);
    this.styles.bloom = settings.bloom;
    this.styles.sky = settings.sky;
    this.styles.haze = settings.haze;
    this.styles.fog = {
      visibilityM: this.weather.visibilityM * settings.fogDistance,
      heightM: settings.fogHeight,
      cover: this.weather.clouds?.cover ?? 0,
      wet: !!this.weather.precipitation,
    };
    this.styles.setAllWhite(settings.allWhite);
    if (drawnStyle(settings) !== this.styles.selected) this.selectStyle();
  }

  /** Switches to the visual settings' style once its programs are compiled; until then the scene
   * draws in the style before (docs/decisions/2026-12-08-map-styles.md). */
  private selectStyle() {
    const style = drawnStyle(this.visual);
    if (styleExtras(style)) this.updateStyleExtras(true);
    void this.styles.select(style, this.scene, this.styleParts()).then(() => {
      this.canvas.dataset.style = this.styles.style;
      this.shadowView = '';
      this.invalidate();
    });
  }

  /** Resolves once `style` (by default the chosen one) draws; the capture tool waits for it
   * before the app's next frame has passed the visual settings on. */
  whenStyled(style = this.visual.style) {
    if (drawnStyle({ ...this.visual, style }) !== this.styles.selected) {
      this.visual = { ...this.visual, style };
      this.selectStyle();
    }
    return this.styles.whenReady();
  }

  /** The outline weight over the style's own: the capture tool's `ink`. */
  setStyleInk(ink: number) {
    this.styles.ink = ink;
    this.invalidate();
  }

  /** What each part of the scene is drawn as in a drawn style; with `extras` and `cover` in place
   * of the ones shown, for a replacement's programs. */
  private styleParts(
    extras = this.styleExtras,
    cover: { parts: GroundCover['parts'] } | undefined = this.cover,
  ): StyleParts {
    const roots = new Map<Object3D, Element | 'station' | 'lot'>();
    const put = (o: Object3D | undefined, e: Element | 'station' | 'lot') => o && roots.set(o, e);
    put(this.ground, 'ground');
    put(this.surroundings, 'surroundings');
    // The lowered water's banks and surface take the style's ground, grass and water by colour;
    // the falls on terrain and their foam keep their own colours, as markings do.
    put(this.water?.body, 'surroundings');
    put(this.water?.body.getObjectByName('water falls'), 'marking');
    put(this.water?.body.getObjectByName('docks'), 'deck');
    put(this.water?.body.getObjectByName('waterworks'), 'deck');
    put(this.water?.body.getObjectByName('works gates'), 'furniture');
    put(this.water?.body.getObjectByName('works foam'), 'marking');
    put(this.buildings, 'building');
    put(this.far?.buildings, 'building');
    put(this.far?.roads, 'road');
    put(extras?.guessed?.group, 'building');
    put(this.allotments?.sheds, 'furniture');
    put(this.allotments?.roofs, 'furniture');
    put(this.allotments?.wedges, 'furniture');
    put(this.allotments?.details, 'furniture');
    put(this.allotments?.rounds, 'furniture');
    put(this.allotments?.tunnels, 'furniture');
    put(this.allotments?.hedges, 'tree');
    put(this.solar?.field?.group, 'furniture');
    put(this.structures?.group, 'furniture');
    put(this.landforms?.group, 'furniture');
    put(extras?.pitches?.group, 'marking');
    // Tufts are drawn as the lawn they grow from (no outline round each), flowers as markings
    // (their own colour, lines only up close), shrubs as trees.
    put(cover?.parts.tufts, 'surroundings');
    put(cover?.parts.blooms, 'marking');
    put(cover?.parts.bushes, 'tree');
    // The greenery's shrubs too; its flower beds keep their colour.
    for (const o of extras?.plants.group.children ?? [])
      if (o.name.startsWith('shrub-')) put(o, 'tree');
    put(extras?.groves?.vegetation.group, 'tree');
    put(extras?.waterPlants?.group, 'tree');
    // Crops in their own colours, as the flowers.
    put(this.crops?.group, 'marking');
    put(this.cropBuild?.built?.group, 'marking');
    put(this.footbridges, 'deck');
    put(this.monorail, 'deck');
    // Plan v2 step 7: the overlays draw as the buildings, roads and markings they colour.
    for (const [mesh, e] of this.overlays.styleRoots()) put(mesh, e);
    for (const o of Object.values(this.walk ?? {})) put(o, 'walk');
    put(this.street?.group, 'furniture');
    put(this.vegetation?.group, 'tree');
    put(this.vehicles.group, 'vehicle');
    put(this.parkedCars?.group, 'vehicle');
    put(this.walkers.mesh, 'vehicle');
    put(this.rail?.group, 'rail');
    put(this.tunnels?.group, 'deck');
    put(this.tunnels?.mouths, 'other');
    put(this.catenary?.group, 'rail');
    put(this.power?.group, 'furniture');
    put(this.trains?.group, 'vehicle');
    put(this.stations?.group, 'station');
    put(this.tramStops?.group, 'station');
    put(this.aircraft?.group, 'aircraft');
    put(this.turbines?.group, 'other');
    put(this.groundVehicles?.group, 'vehicle');
    put(this.content.getObjectByName('places'), 'place');
    put(this.lotSurface, 'lot');
    put(this.stripSurface, 'lot');
    // The reflective water's surface; its wet line is its child.
    put(this.water?.surface, 'water');
    put(this.farWater?.surface, 'water');
    for (const child of this.water?.surface.children ?? []) put(child, 'other');
    // The buildings' own parts the building use overlay colours with them (owner, 2026-12-19).
    const tinted = new Set<Object3D>();
    for (const o of [
      extras?.roofs.group,
      extras?.balconies?.group,
      extras?.garageDoors?.group,
      extras?.themes?.group,
    ])
      if (o) tinted.add(o);
    return { roots, tinted, airside: this.geometry?.airside?.map((part) => part.geometry) };
  }

  /** TASK-541: the roofing region the model city's roofs follow (roof-finish.ts). */
  private roofRegion() {
    return roofRegion(this.source?.country, this.source?.geo?.origin);
  }

  /** Where the sun stands at noon, for the solar panels: south of the city, or north of it. */
  private roofSun() {
    return (this.source?.geo?.origin.lat ?? 1) < 0 ? -1 : 1;
  }

  /** The drawn styles' extras, their ground cover and the crops, built a few milliseconds a frame.
   * A frame that only builds draws nothing (`sliceWanted`): the picture is the same until a build
   * is in, and drawing it once a slice cost a software renderer some ten frames an edit
   * (TASK-743). */
  private buildSlices() {
    if (styleExtras(this.styles.selected)) this.updateStyleExtras(styleExtras(this.styles.style));
    else if (this.styleExtras || this.extrasBuild) this.disposeStyleExtras();
    this.updateCrops(this.surroundingsVisible);
  }

  /** A drawn style's extras within 1.5 km of the camera's target, built again once the target has
   * moved 500 m or the season changed. Seeded by each outline, so a rebuild moves nothing. */
  private updateStyleExtras(visible: boolean) {
    // TASK-588: its terminal buildings marked, as the buildings were drawn.
    const features = this.source && withTerminals(this.source).context?.features;
    if (!features || !this.geometry) return;
    if (this.density?.features !== features) {
      this.density?.built?.dispose();
      const built = builtDensity(features);
      this.density = { features, built };
      this.styles.setDensity(built?.texture ?? null, built?.rect ?? [0, 0, 0, 0]);
    }
    const lamps = this.street?.lampLights;
    // TASK-523: and a place built round the camera's lamps beyond its focus (far-lights.ts).
    const far = this.far?.lampPoints;
    if (
      this.styles.selected === 'model' &&
      (this.lightGrid?.lamps !== lamps ||
        this.lightGrid?.built !== this.density.built ||
        this.lightGrid?.far !== far)
    ) {
      const built = this.density.built;
      const args = [
        (lamps ?? []).map((l) => l.pool),
        built?.at,
        built?.rect,
        looks.model.lamps?.poolScale,
        undefined,
        undefined,
        far && { points: far, hole: this.lampHole ?? this.focus },
      ] as const;
      let made: { value: LightGrid | undefined } | undefined;
      if (!this.focus) made = { value: lightGrid(...args) };
      else {
        // TASK-523: a focus's lamps light the grid a piece a frame; the last grid shows meanwhile.
        let job = this.lightGridBuild;
        if (!job || job.lamps !== lamps || job.built !== built || job.far !== far)
          job = this.lightGridBuild = { lamps, built, far, steps: lightGridSteps(...args) };
        made = advance(job.steps, 4);
        if (made) this.invalidate();
        else this.sliceWanted = true;
      }
      if (made) {
        this.lightGridBuild = undefined;
        this.lightGrid?.grid?.dispose();
        this.lightGrid = { lamps, built, far, grid: made.value };
        this.styles.setLights(made.value);
      }
    }
    // TASK-523: round the focus's aim on a place built round the camera, so a low camera has its
    // roof props and guessed roofs round it.
    const centre = this.focus
      ? this.focusAim()
      : { x: this.controls.target.x, y: this.controls.target.z };
    const season = foliageSeason(this.visual, this.lightOrigin);
    const style = this.styles.selected;
    const latest = this.extrasBuild ?? this.styleExtras;
    // TASK-523 (close-up first): where those drawn miss the close ring in view, its own are built
    // first, once its tiles (their roofs) and trees are in, at the close budget; the whole set
    // follows as before.
    const missing = this.tileOrigin && this.closeMissing();
    const building = this.extrasBuild;
    if (
      missing &&
      missing.extras &&
      !missing.tiles &&
      !(this.nearJob?.close && !this.nearJob.closeDone) &&
      !(building && this.extrasCover(building) && (building.near || building.built))
    ) {
      this.dropExtrasBuild();
      const near = { at: this.closeView.at, r: CLOSE_M + 150 };
      this.extrasBuild = {
        steps: this.styleExtrasSteps(features, centre, season, style, near),
        centre,
        near,
        season,
        style,
        treeLook: this.treeLook,
        ms: 0,
      };
    } else if (
      !latest ||
      latest.season !== season ||
      latest.style !== style ||
      latest.treeLook !== this.treeLook ||
      (this.extrasStale && !this.extrasBuild && !this.tilesMissingNear(centre)) ||
      (latest.near && latest === this.styleExtras) ||
      Math.hypot(centre.x - latest.centre.x, centre.y - latest.centre.y) > 500
    ) {
      this.dropExtrasBuild();
      this.extrasStale = false;
      this.extrasBuild = {
        steps: this.styleExtrasSteps(features, centre, season, style),
        centre,
        season,
        style,
        treeLook: this.treeLook,
        ms: 0,
      };
    }
    const build = this.extrasBuild;
    // TASK-523: not while the near square round a new aim builds (the last extras show); the close
    // ring's at once.
    if (
      build &&
      !build.built &&
      (build.near ||
        !((this.nearJob || this.tilesMissingNear(centre, NEAR_HALF_M)) && this.styleExtras))
    ) {
      const start = performance.now();
      const built = advance(build.steps, build.near ? this.closeBudget() : 4);
      build.ms += performance.now() - start;
      if (built) {
        build.built = built.value;
        void this.styles
          .prepare(built.value.group, this.scene, style, this.styleParts(built.value))
          .then(() => {
            build.ready = true;
            this.invalidate();
          });
      }
      if (!build.built) this.sliceWanted = true;
    }
    if (build?.built && build.ready) {
      this.extrasBuild = undefined;
      this.disposeStyleExtras(true);
      const extras = build.built;
      this.scene.add(extras.group);
      this.styleExtras = extras;
      this.shadowView = '';
      this.surfacesMarkedMs = -Infinity;
      this.canvas.dataset.styleExtrasMs = build.ms.toFixed(1);
      if (import.meta.env.MODE === 'test')
        this.canvas.dataset.styleExtrasAt = JSON.stringify(
          extras.near
            ? { x: Math.round(extras.near.at.x), y: Math.round(extras.near.at.y), r: extras.near.r }
            : { x: Math.round(extras.centre.x), y: Math.round(extras.centre.y), r: EXTRAS_M },
        );
      this.canvas.dataset.styleExtras = JSON.stringify({
        roofs: extras.guessed?.count ?? 0,
        roofParts: extras.guessed?.accessories ?? 0,
        pitches: extras.pitches?.count ?? 0,
        groves: extras.groves?.count ?? 0,
        waterPlants: extras.waterPlants?.counts,
        garageDoors: extras.garageDoors?.count ?? 0,
        themes: extras.themes?.count ?? 0,
      });
      this.invalidate();
    }
    const shown = visible && this.surroundingsVisible && this.buildingsVisible;
    if (this.styleExtras) {
      this.styleExtras.group.visible = shown;
      this.styleExtras.roofs.setNight(this.light.artificial);
    }
    this.updateGroundCover(centre, season, shown);
  }

  /** A drawn style's extras within 1.5 km of `centre`, a piece at a time (steps.ts): built at
   * once, they held a frame for up to 0.4 s (docs/findings/2026-12-11-camera-stall). */
  private *styleExtrasSteps(
    features: NonNullable<NonNullable<CityGeometry['context']>['features']>,
    centre: Vec2,
    season: Season,
    style: DrawnMapStyle,
    near?: { at: Vec2; r: number },
  ): Steps<StyleExtras> {
    const terrain = this.geometry!.heights.terrain;
    const groundAt = (x: number, z: number) => terrain.groundAt(x, z);
    const extras = style === 'standard' ? undefined : looks[style].extras;
    // TASK-523 (close-up first): the close ring's alone, those near `near.at` of what the whole set
    // round `centre` builds, each as that builds it.
    let roofSources = this.geometry!.context.roofs;
    if (near) {
      features = focusSource(withTerminals(this.source!), focusAround(near.at, near.r)).context!
        .features;
      roofSources = roofSources.filter(({ outline }) => {
        const c = outline.rings[0]![0]!;
        return Math.hypot(c.x - near.at.x, c.y - near.at.y) <= near.r;
      });
    }
    // The buildings of weirs, dams and lock gates as buildContext draws them: works sheds,
    // without shop awnings (water-barriers.ts).
    const works = worksBuildings(features);
    const guessed =
      extras?.guessedRoofs && this.buildings
        ? yield* guessedRoofsSteps(
            roofSources,
            works,
            centre,
            EXTRAS_M,
            this.buildings.material,
            this.roofRegion(),
            this.roofSun(),
          )
        : undefined;
    const roofs = yield* rooftopPropsSteps(
      withoutStructureOutlines(guessed?.kept ?? works, features),
      (rings) => (terrain.grid ? buildingBase(rings, terrain) : 0),
      centre,
      EXTRAS_M,
      !!extras?.signs,
      extras?.guessedRoofs
        ? {
            region: this.roofRegion(),
            sun: this.roofSun(),
            ...(guessed && { roofs: guessed.roofInfo }),
          }
        : undefined,
    );
    const clear = yield* this.vegetationClearSteps();
    // The model city's shrubs take its seasonal colours and gather where the groves' noise
    // puts thickets (ground-cover.ts).
    const plants = yield* greenerySteps(features, groundAt, centre, EXTRAS_M, season, {
      clear,
      ...(extras?.groves && {
        shrub: (u: number) => modelShrub(season, u),
        hub: (p: Vec2) => Math.abs(groveDensity(p.x, p.y) - 0.55) < 0.1,
        leafy: true,
      }),
    });
    const group = new Group().add(roofs.group, plants.group);
    if (guessed) group.add(guessed.group);
    yield;
    // TASK-544: balconies on the model city's residential facades, near the camera.
    const balconyParts = extras?.guessedRoofs
      ? balconies(roofSources, centre, balconyRadiusM, this.roofRegion(), this.roofSun())
      : undefined;
    if (balconyParts) group.add(balconyParts.group);
    yield;
    // TASK-552: doors on the model city's garages, facing the nearest road or car park (TASK-555),
    // as far as the guessed roofs.
    const doorParts = extras?.guessedRoofs
      ? garageDoors(
          roofSources,
          [
            ...Object.values(this.source?.roads ?? {}).map((road) => road.centerline),
            ...features.flatMap((f) =>
              f.kind === 'area' && f.class === 'parking' ? [[...f.rings[0]!, f.rings[0]![0]!]] : [],
            ),
          ],
          centre,
          garageDoorRadiusM,
          this.roofRegion(),
        )
      : undefined;
    if (doorParts) group.add(doorParts.group);
    yield;
    // TASK-570: the design themes' own objects (balcony lines, chimney stacks and the like),
    // in a city that draws themes.
    const themeParts =
      extras?.guessedRoofs && this.source?.context?.themes === 'tagged'
        ? themeExtras(
            roofSources,
            Object.values(this.source.roads ?? {}).map((road) => road.centerline),
            centre,
            themeRadiusM,
          )
        : undefined;
    if (themeParts) group.add(themeParts.group);
    let groves: StyleExtras['groves'];
    if (extras?.groves && this.trees) {
      const trees = yield* groveTreesSteps(
        features,
        centre,
        EXTRAS_M,
        clear,
        this.density?.built?.at,
        this.trees.trees,
      );
      yield;
      const look = this.currentTreeLook();
      const vegetation = buildVegetation(trees, this.trees.groundAt, look);
      vegetation.group.name = 'groves';
      const crowns = crownTwins(vegetation.group, look.season === 'winter');
      group.add(vegetation.group);
      groves = { vegetation, crowns, count: trees.length };
    }
    yield;
    // The model city's water plants: lily pads, reeds and willows along the banks.
    const waterPlants =
      extras?.groves && this.water
        ? buildWaterPlants(
            waterPlantSpots(
              this.water.levels,
              centre,
              EXTRAS_M,
              clear,
              groundAt,
              features.flatMap((f) =>
                f.kind === 'area' && (f.class === 'water' || f.sub === 'pier')
                  ? [{ class: f.class, sub: f.sub, rings: f.rings }]
                  : [],
              ),
              this.density?.built?.at,
            ),
            season,
          )
        : undefined;
    if (waterPlants) group.add(waterPlants.group);
    yield;
    const pitches = extras?.pitches
      ? pitchMarkings(features, groundAt, centre, EXTRAS_M)
      : undefined;
    if (pitches) group.add(pitches.group);
    // The guessed roofs, groves, props and plants show in the drawn styles' water.
    reflect(group);
    return {
      group,
      roofs,
      plants,
      guessed,
      pitches,
      balconies: balconyParts,
      garageDoors: doorParts,
      themes: themeParts,
      groves,
      waterPlants,
      centre,
      ...(near && { near }),
      season,
      style,
      treeLook: this.treeLook,
    };
  }

  /** The ground cover, nearer and denser than the other extras: within 450 m of the target, built
   * again once it has moved 200 m. It is built a few milliseconds a frame, the cover before
   * showing until the new one is done: built at once, it held a frame for up to a second
   * (docs/findings/2026-12-11-camera-stall). */
  private updateGroundCover(centre: Vec2, season: Season, visible: boolean) {
    const features = this.source?.context?.features;
    const style = this.styles.selected;
    if (!features || !this.geometry || style === 'standard' || !looks[style].extras?.groundCover)
      return this.disposeGroundCover();
    const zone = climateZone(lightPlace(this.visual, this.lightOrigin));
    const key = [features, zone, season];
    const latest = this.coverBuild ?? this.cover;
    if (
      !latest ||
      latest.key.some((k, i) => k !== key[i]) ||
      Math.hypot(centre.x - latest.centre.x, centre.y - latest.centre.y) >= 200
    ) {
      this.dropCoverBuild();
      const terrain = this.geometry.heights.terrain;
      const openAt = this.openLawn(features, centre, 300);
      const clearThenCover = function* (scene: Scene3D) {
        const clear = yield* scene.vegetationClearSteps();
        return yield* groundCoverSteps(
          features,
          (x, z) => terrain.groundAt(x, z),
          centre,
          450,
          zone,
          season,
          clear,
          undefined,
          openAt,
        );
      };
      this.coverBuild = {
        steps: clearThenCover(this),
        centre,
        key,
      };
    }
    const build = this.coverBuild;
    if (build && !build.built) {
      const built = advance(build.steps, 4);
      if (built) {
        build.built = built.value;
        void this.styles
          .prepare(built.value.group, this.scene, style, this.styleParts(undefined, built.value))
          .then(() => {
            build.ready = true;
            this.invalidate();
          });
      }
      if (!build.built) this.sliceWanted = true;
    }
    if (build?.built && build.ready) {
      this.coverBuild = undefined;
      this.retire(this.cover);
      this.cover = { ...build.built, centre: build.centre, key: build.key };
      this.scene.add(this.cover.group);
      this.canvas.dataset.groundCover = String(this.cover.count);
      // TASK-524: its materials take the weather's code at the next frame, not up to 2 s later.
      this.surfacesMarkedMs = -Infinity;
      this.invalidate();
    }
    if (this.cover) this.cover.group.visible = visible;
  }

  /** Where the model city draws open ground as lawn within `radiusM` of `centre`: residential
   * land (style-looks.ts openGround) under about half built up. Bare ground elsewhere may be sand,
   * a yard or a site, so it takes none. Buildings, water and roads are the cover's `clear`. */
  private openLawn(features: readonly ContextFeature[], centre: Vec2, radiusM: number) {
    const built = this.density?.built;
    if (!built) return undefined;
    const homes = features.flatMap((f) => {
      if (f.kind !== 'area' || !f.rings[0] || f.class !== 'landuse' || f.sub !== 'residential')
        return [];
      const ring = f.rings[0];
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const p of ring) {
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y);
        maxY = Math.max(maxY, p.y);
      }
      if (minX > centre.x + radiusM || maxX < centre.x - radiusM) return [];
      if (minY > centre.y + radiusM || maxY < centre.y - radiusM) return [];
      return [{ ring, holes: f.rings.slice(1), minX, minY, maxX, maxY }];
    });
    if (!homes.length) return undefined;
    return (x: number, y: number) =>
      built.at(x, y) < 0.42 &&
      homes.some(
        (a) =>
          x >= a.minX &&
          x <= a.maxX &&
          y >= a.minY &&
          y <= a.maxY &&
          pointInPolygon({ x, y }, a.ring) &&
          !a.holes.some((h) => pointInPolygon({ x, y }, h)),
      );
  }

  /** Drops the replacement being built; one built is disposed of (a build stopped half way has
   * made nothing that needs it, steps.ts). */
  private dropCoverBuild() {
    this.coverBuild?.built?.dispose();
    this.coverBuild = undefined;
  }

  private dropExtrasBuild() {
    const built = this.extrasBuild?.built;
    if (built) disposeExtras(built);
    this.extrasBuild = undefined;
  }

  /** The crop plants round the target: built again a little at a time once it has moved a third
   * of their reach, or the season, the preset or the place changed; none on Low, none under snow,
   * which covers them, and none while the camera is too far off for any to show (each shrinks
   * away by `CROP_FADE_M` from it): a flyover would otherwise start a build every frame. */
  private updateCrops(visible: boolean) {
    // With the allotments' beds (allotments.ts), the same list each frame.
    const features =
      this.source?.context && withAllotmentAreas(this.source.context.features, this.source);
    const reach = cropReach[currentPreset(this.visual)];
    if (!features || !this.geometry || !reach.budget) return this.disposeCrops();
    if (this.camera.position.distanceTo(this.controls.target) > reach.radiusM + CROP_FADE_M[1])
      return this.disposeCrops();
    const centre = { x: this.controls.target.x, y: this.controls.target.z };
    const season = foliageSeason(this.visual, this.lightOrigin);
    const style = this.styles.selected;
    const key = [features, season, reach, style];
    const latest = this.cropBuild ?? this.crops;
    if (
      !latest ||
      latest.key.some((k, i) => k !== key[i]) ||
      Math.hypot(centre.x - latest.centre.x, centre.y - latest.centre.y) >= reach.radiusM / 3
    ) {
      this.cropBuild?.built?.dispose();
      const terrain = this.geometry.heights.terrain;
      this.cropBuild = {
        steps: cropPlantsSteps(
          features,
          (x, z) => terrain.groundAt(x, z),
          centre,
          reach.radiusM,
          season,
          reach.budget,
          style !== 'standard',
        ),
        centre,
        key,
      };
    }
    const build = this.cropBuild;
    if (build && !build.built) {
      const built = advance(build.steps, 4);
      if (built) {
        build.built = built.value;
        if (style === 'standard') build.ready = true;
        else
          void this.styles
            .prepare(built.value.group, this.scene, style, this.styleParts())
            .then(() => {
              build.ready = true;
              this.invalidate();
            });
      }
      if (!build.built) this.sliceWanted = true;
    }
    if (build?.built && build.ready) {
      this.cropBuild = undefined;
      this.retire(this.crops);
      this.crops = { ...build.built, centre: build.centre, key: build.key };
      this.scene.add(this.crops.group);
      this.canvas.dataset.crops = String(this.crops.count);
      this.invalidate();
    }
    // TASK-595: no crops standing out of snow lying (snow, after snow).
    if (this.crops)
      this.crops.group.visible = visible && weatherOf[this.visual.weather].snowCover === 0;
  }

  /** Ground solar's tables round the target (solar.ts), built again once it has moved a third of
   * their reach; none on Low. As the camera draws back past 1.5 times the reach, the ring of
   * tables shrinks to nothing by 2.5 times, in tenths. In a drawn style they show once its
   * programs are compiled. Kept in snow: panels shed it. */
  private updateSolar(visible: boolean) {
    const solar = this.solar;
    if (!solar) return;
    const full = solarReach[currentPreset(this.visual)];
    if (full && !solar.field) {
      solar.field = solar.place();
      if (!solar.field) {
        this.solar = undefined;
        return;
      }
    }
    const field = solar.field;
    if (!field) return;
    const off = this.camera.position.distanceTo(this.controls.target) / Math.max(full, 1);
    const reach = full * Math.min(1, Math.max(0, Math.round((2.5 - off) * 10) / 10));
    const style = this.styles.selected;
    const centre = { x: this.controls.target.x, y: this.controls.target.z };
    // A cached light map (terrain without traffic) is drawn again for the tables' shadows.
    const changed = () => {
      this.renderer.shadowMap.needsUpdate = true;
      this.invalidate();
    };
    if (field.update(centre, reach) || solar.style !== style) {
      if (!field.group.parent) this.scene.add(field.group);
      this.canvas.dataset.solar = String(field.count);
      changed();
      if (solar.style !== style) {
        solar.style = style;
        solar.ready = style === 'standard';
        if (style !== 'standard')
          void this.styles.prepare(field.group, this.scene, style, this.styleParts()).then(() => {
            if (solar.style === style) solar.ready = true;
            changed();
          });
      }
    }
    if (field.group.visible !== (visible && solar.ready)) {
      field.group.visible = visible && solar.ready;
      changed();
    }
  }

  private disposeCrops() {
    this.cropBuild?.built?.dispose();
    this.cropBuild = undefined;
    this.crops?.group.removeFromParent();
    this.crops?.dispose();
    this.crops = undefined;
  }

  private disposeGroundCover() {
    this.dropCoverBuild();
    this.cover?.dispose();
    this.cover = undefined;
  }

  /** TASK-523 (Phase E): disposes once the frame after this one is drawn, so a swap's frame does
   * not also pay for what it replaced. */
  private disposeLater(dispose: () => void) {
    this.retired.push(() => this.retired.push(dispose));
  }

  /** Takes `part` out of the scene now and disposes of it once this frame is drawn. */
  private retire(part: { group: Object3D; dispose(): void } | undefined) {
    if (!part) return;
    part.group.removeFromParent();
    this.retired.push(() => part.dispose());
  }

  /** Disposes of the style extras; for a rebuild (`rebuilt`), the ground cover stays, and the
   * extras are disposed once the frame is drawn (`retire`). */
  private disposeStyleExtras(rebuilt = false) {
    const extras = this.styleExtras;
    if (!rebuilt) {
      this.disposeGroundCover();
      this.dropExtrasBuild();
    }
    if (!extras) return;
    this.styleExtras = undefined;
    if (rebuilt) this.retire({ group: extras.group, dispose: () => disposeExtras(extras) });
    else disposeExtras(extras);
  }

  private applyQuality(previous: VisualSettings) {
    const v = this.visual;
    this.invalidate();
    this.shadowView = '';
    const size = v.shadowResolution;
    if (this.sun.shadow.mapSize.x !== size) {
      this.sun.shadow.mapSize.set(size, size);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    // PCF with a wider sampling disk: three removed PCFSoftShadowMap (r187).
    this.sun.shadow.radius = v.shadowSoft ? 3 * v.shadowSoftness : 1;
    // The drawn styles fit the shadow map tighter and draw crisp by default; soft follows the setting.
    this.styles.shadowRadius = v.shadowSoft ? 3 * v.shadowSoftness : 1;
    // Each material applies the tone curve in its own shader: request every new program at once.
    // All white tone-maps as the other styles do (owner, 2026-12-19): the model city's filmic curve
    // flattened its white model and paled the overlays' colours on it.
    const toneMapping = toneMappings[v.allWhite ? 'highlights' : v.toneMapping];
    if (this.renderer.toneMapping !== toneMapping) {
      this.renderer.toneMapping = toneMapping;
      this.compilePending = true;
    }
    if (v.renderScale !== previous.renderScale) {
      this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio) * v.renderScale);
      this.resize();
    }
    this.applyCasters();
    this.canvas.dataset.quality = JSON.stringify({
      shadowRange: v.shadowRange,
      shadowResolution: size,
      shadowSoft: v.shadowSoft,
      shadowSoftness: v.shadowSoftness,
      casters: v.casters,
      renderScale: v.renderScale,
      pixelRatio: this.renderer.getPixelRatio(),
      dropLines: v.dropLines,
      toneMapping: v.toneMapping,
      sky: v.sky,
      haze: v.haze,
      focalBlur: v.focalBlur,
      blurStrength: v.blurStrength,
    });
  }

  /** TASK-166: the map's ground and buildings for the appearance. */
  setMapPalette(palette: MapPalette) {
    if (palette === this.palette) return;
    this.palette = palette;
    this.canvas.dataset.mapPalette = palette === mapPalettes.dark ? 'dark' : 'light';
    this.labels.setColours(palette.label);
    this.boundary?.material.color.setHex(palette.label.street);
    this.invalidate();
    this.light = this.litLight(this.visual, this.lightMinute, palette.background, this.lightOrigin);
    if (this.city && this.source && this.builtPalette !== palette) this.recolour();
    this.applyLight();
  }

  /** The rail's earthwork slopes (rail.ts `earthworks`) in the colour and grain of the land cover
   * they lie in, as the ground beside them is drawn (`buildTerrainGround`), in the palette. */
  private paintEarthworks(source: CityGeometry) {
    const slopes = this.rail?.earthworks;
    if (!slopes) return;
    const painted = buildTerrainGround(
      slopes,
      withAllotmentAreas(source.context?.features ?? [], source),
      this.palette,
      false,
    );
    painted.transparent.dispose();
    if (this.earthworks) {
      this.earthworks.geometry.dispose();
      this.earthworks.geometry = painted.opaque;
      return;
    }
    const material = groundMaterial();
    material.transparent = false;
    material.depthWrite = true;
    material.side = DoubleSide;
    this.earthworks = new Mesh(painted.opaque, material);
    this.earthworks.name = 'rail-earthworks';
    this.earthworks.receiveShadow = true;
    this.rail!.group.add(this.earthworks);
  }

  /** TASK-176: an appearance change recolours the built scene, the same scene a rebuild in the new
   * palette gives: the place tints and the context (buildings, land use) are built again, and the
   * paving, lot, ground and window colours set on their materials. Nothing else depends on it. */
  private recolour() {
    const start = performance.now();
    const palette = this.palette,
      city = this.city!,
      source = this.source!,
      geometry = this.geometry!;
    const rendered = withTerminals(
      withPlatformRoofs(
        withRoundaboutIslands(this.renderedTerrain ? source : { ...source, terrain: undefined }),
      ),
    );
    this.invalidate();
    this.shadowView = '';
    // As after a rebuild, the next frame draws the rail paint from its mesh.
    this.rail?.paintCache.reset();
    this.paintEarthworks(rendered);
    this.builtPalette = palette;
    const places = this.content.getObjectByName('places') as Mesh;
    places.geometry.dispose();
    places.geometry = geometry.places = buildPlaces(city, rendered, geometry.heights, palette);
    // TASK-523: a place built round the camera draws its surroundings there only.
    const previous = geometry.context;
    let context = previous;
    if (this.tileOrigin) {
      // TASK-523 (tiles): the tiles are built again in the new palette, nearest first.
      for (const key of [...this.builtTiles.keys()]) this.removeTile(key);
      this.dropTileBuilds();
      this.dropRim();
      this.tilesChanged(true);
      this.canvas.dataset.complete = 'false';
    } else {
      const focused = focusSource(rendered, this.focus);
      previous.buildings.dispose();
      previous.detailedBuildings.dispose();
      previous.palette.texture.dispose();
      context = geometry.context = buildMapContext(
        city,
        focused,
        geometry.heights,
        Boolean(rendered.terrain) || Boolean(this.focus),
        palette,
      );
    }
    const buildings = this.buildings!;
    if (!this.tileOrigin)
      buildings.geometry = this.buildingDetails ? context.detailedBuildings : context.buildings;
    buildings.material.dispose();
    buildings.material = buildingMaterial(
      palette.buildings.window,
      context.palette,
      this.source?.context?.themes === 'tagged',
    );
    buildings.material.side = DoubleSide;
    this.fadeBuildings();
    this.canvas.dataset.contextBuildMs = context.buildMs.toFixed(1);
    if (rendered.terrain) {
      this.terrainGround!.opaque.dispose();
      this.terrainGround!.transparent.dispose();
      const surface = this.ground!.geometry.clone().translate(0, 0.015, 0);
      this.terrainGround = buildTerrainGround(
        surface,
        withAllotmentAreas(source.context?.features ?? [], source),
        palette,
      );
      surface.dispose();
      context.ground.dispose();
      this.updateTerrainBackdrop();
    } else {
      previous.ground.dispose();
      if (this.focus) {
        context.ground.dispose();
        this.surroundings!.geometry.dispose();
        this.surroundings!.geometry = this.wideGround();
        this.addFarWater();
      } else this.surroundings!.geometry = context.ground;
    }
    if (this.water) {
      this.removeWater();
      this.water = this.addWater(rendered, palette);
    }
    // TASK-523: the far buildings' colours are the palette's (far.ts).
    if (this.far) {
      const far = finish(
        buildFarLayerSteps(
          city,
          rendered.context?.features ?? [],
          geometry.heights.terrain,
          palette,
        ),
      );
      setFarFocus(far, this.focus!, FOCUS_FADE_M);
      const { buildings, roads } = this.far;
      for (const mesh of [buildings, roads]) {
        mesh.geometry.dispose();
        (mesh.material as MeshLambertMaterial).dispose();
      }
      buildings.geometry = far.buildings;
      buildings.material = farBuildingMaterial(far, palette.buildings.window);
      buildings.customDepthMaterial?.dispose();
      buildings.customDepthMaterial = farDepthMaterial(far);
      roads.geometry = far.roads;
      roads.material = farRoadMaterial(far);
      this.far.layer = far;
    }
    const walk = this.walk!;
    walk.sidewalks.material.color.set(palette.walk.sidewalk);
    walk.footways.material.color.set(palette.walk.footway);
    walk.steps.material.color.set(palette.walk.steps);
    this.lotSurface!.material.color.set(palette.context.parking);
    this.ground!.material.color.set(palette.background);
    this.landforms?.setPalette(palette);
    this.lightKey = '';
    this.canvas.dataset.paletteMs = (performance.now() - start).toFixed(1);
  }

  private applyLight() {
    const light = this.light;
    const key = `${lightKey(light)},${this.visual.shadows},${this.streetLightsVisible},${this.railVisible},${this.visual.weather},${this.visual.churchLights}`;
    if (key === this.lightKey) return;
    this.lightKey = key;
    this.invalidate();
    this.shadowView = '';
    this.sky.color.setHex(light.sky);
    this.sky.groundColor.setHex(light.ground);
    this.sky.intensity = light.skyIntensity;
    this.sun.color.setHex(light.sunColor);
    this.sun.intensity = light.sunIntensity;
    this.sun.castShadow = light.shadows && this.visual.shadows && light.sunIntensity > 0;
    this.renderer.setClearColor(light.background);
    setSky(light, this.weather);
    this.clouds.setWeather(this.weather, light);
    this.precipitation.setWeather(this.weather, light);
    tintUnlit(this.scene, light.ambient);
    // TASK-341: each source at its own level.
    const on = light.artificial,
      { lamps, railLights, airfieldLights } = light;
    this.vehicles.setLights(light.vehicleLights);
    this.trains?.setLights(railLights);
    this.levelCrossings?.setNight(railLights);
    this.aircraft?.setLight(airfieldLights);
    this.groundVehicles?.setLight(airfieldLights);
    this.apron?.setLight(airfieldLights);
    this.airfieldLights?.setLight(airfieldLights);
    this.turbines?.setLight(airfieldLights);
    if (this.airfieldLights)
      this.canvas.dataset.airfieldLights = JSON.stringify(this.airfieldLights.counts());
    if (this.buildings)
      setBuildingLights(
        this.buildings.material,
        light.windows,
        light.windowGlow,
        this.visual.churchLights ? lamps : undefined,
      );
    if (this.far)
      setBuildingLights(
        this.far.buildings.material as MeshLambertMaterial,
        light.windows,
        light.windowGlow,
      );
    this.lightStreet(light);
    if (this.night) this.far?.lamps.setLevel(lamps, this.streetLightsVisible);
    this.canvas.dataset.lighting = JSON.stringify({
      mode: litBy(this.visual).mode,
      artificial: Number(on.toFixed(3)),
      windows: Number(light.windows.toFixed(3)),
      shadows: this.sun.castShadow,
    });
  }

  /** The street lamps' heads and the night's light points at the light's levels. */
  private lightStreet(light: Scene3D['light']) {
    const { lamps, railLights } = light;
    if (this.street) (this.street.heads.material as MeshLambertMaterial).emissiveIntensity = lamps;
    if (!this.night) return;
    const { lampPools, lampHalos, platformPools, signalHalos } = this.night;
    lampPools.visible = lampHalos.visible = lamps > 0 && this.streetLightsVisible;
    platformPools.visible = railLights > 0 && this.railVisible;
    signalHalos.visible = railLights > 0;
    (lampPools.material as MeshBasicMaterial).opacity = Math.min(1, 0.42 * lamps);
    (platformPools.material as MeshBasicMaterial).opacity = Math.min(1, 0.32 * railLights);
    (lampHalos.material as ShaderMaterial).uniforms.intensity!.value = 0.9 * lamps;
    (signalHalos.material as ShaderMaterial).uniforms.intensity!.value = 0.8 * railLights;
  }

  setVehicleGeometry(city: CompiledCity, durationS: number) {
    this.vehicles.setGeometry(city, durationS);
  }
  private updateParkedDataset() {
    this.canvas.dataset.parkedCars = String(this.parkedVisible ? (this.parkedCars?.count ?? 0) : 0);
    this.canvas.dataset.parkingSpaces = String(this.city?.parkingSpaces?.length ?? 0);
    this.canvas.dataset.parkingStrips = String(this.city?.strips?.length ?? 0);
  }
  setParkedCars(snapshot: ParkedCarsSnapshot | null) {
    if (snapshot === this.parkedSnapshot) return;
    this.parkedSnapshot = snapshot;
    this.parkedCars?.setSnapshot(snapshot);
    this.updateParkedDataset();
    this.invalidate();
  }
  setParkedCarsVisible(visible: boolean) {
    if (visible === this.parkedVisible) return;
    this.parkedVisible = visible;
    if (this.parkedCars) this.parkedCars.group.visible = visible;
    this.updateParkedDataset();
    this.invalidate();
  }
  setSnapshot(snapshot: PresentationSnapshot, playbackSpeed = 0) {
    this.signalStates = snapshot.signals;
    this.crossingStates = snapshot.rail?.crossings;
    this.levelCrossings?.setSnapshot(this.crossingStates, snapshot.timeS, snapshot.rail?.railReady);
    this.canvas.dataset.levelCrossingStates = JSON.stringify(
      this.railVisible ? Array.from(this.crossingStates ?? []) : [],
    );
    this.vehicles.setSnapshot(snapshot, playbackSpeed > 0);
    this.aircraft?.update(snapshot.aircraft ?? [], snapshot.timeS, playbackSpeed);
    this.canvas.dataset.aircraft = String(this.aircraft?.count ?? 0);
    this.groundVehicles?.update(
      snapshot.groundVehicles ?? [],
      snapshot.aircraft ?? [],
      snapshot.timeS,
      playbackSpeed,
    );
    if (this.apron) {
      this.apron.update(snapshot.aircraft ?? [], snapshot.timeS);
      this.canvas.dataset.apron = JSON.stringify(this.apron.counts());
    }
    if (this.airfieldLights) {
      this.airfieldLights.update(snapshot.airfield, snapshot.aircraft ?? []);
      this.canvas.dataset.airfieldLights = JSON.stringify(this.airfieldLights.counts());
    }
    this.trainTimeS = NaN;
    if (this.geometry) {
      this.walkers.setSnapshot(snapshot.walkers, this.geometry.heights);
      const platforms = this.stations?.platforms;
      const people = snapshot.walkers;
      if (people && platforms) {
        // Walker picking reads this same instance matrix.
        const matrices = this.walkers.mesh.instanceMatrix.array;
        for (let i = 0; i < people.count; i++) {
          const p = { x: people.x[i]!, y: people.y[i]! };
          const slab = platforms.at(p, people.layer[i]);
          const z = slab ? platformLevel(slab, p) : this.tramStops?.islandLevel(p, people.layer[i]);
          if (z !== undefined)
            matrices[16 * i + 13] = this.geometry.heights.terrain.groundAt(p.x, p.y) + z;
        }
      }
    }
    this.canvas.dataset.walkers = String(this.walkers.mesh.count);
    this.invalidate();
  }
  private raisePlatformLabels(labels: PreparedLabels) {
    const ground = labels.pointHeight,
      platforms = this.stations?.platforms;
    if (!platforms) return;
    const stations = new Set(
      labels.city.places.filter((p) => p.kind === 'station').map((p) => p.centroid),
    );
    labels.pointHeight = (p) => {
      const s = platforms.at(p);
      // MapIcons adds the layer itself on platform reference chips.
      return (
        ground(p) +
        (s
          ? platformLevel(s, p) - (stations.has(p) ? 0 : s.layer * 5)
          : (this.tramStops?.islandLevel(p) ?? 0))
      );
    };
  }
  /** TASK-111: the Pedestrians layer. */
  setPedestrians(visible: boolean) {
    if (visible !== this.pedestrians) this.invalidate();
    this.pedestrians = visible;
    this.walkers.mesh.visible = visible;
  }
  setColourVehiclesByClass(enabled: boolean) {
    if (enabled === this.colourByClass) return;
    this.colourByClass = enabled;
    this.vehicles.setColourByClass(enabled);
    this.parkedCars?.setStyle(this.getView().zoom, enabled);
    this.invalidate();
  }
  setSelection(pick: Pick | null) {
    const train = pick?.kind === 'train' ? pick.id : null;
    if (train !== this.selectedTrain) {
      this.selectedTrain = train;
      this.trainTimeS = NaN;
      this.invalidate();
    }
    const key = JSON.stringify(pick);
    if (this.railSelection !== key) {
      this.railSelection = key;
      this.rail?.select(pick);
      this.stations?.platforms.select(pick);
      this.trackDetail?.select(pick);
      this.busStops?.select(pick?.kind === 'busStop' ? pick.stop : null);
      this.invalidate();
    }
    const id = pick?.kind === 'vehicle' ? pick.id : null;
    const parking = pick?.kind === 'parking' ? pick.parking : null;
    const space = pick?.kind === 'parked' ? pick.space : null;
    if (space !== this.selectedSpace) this.invalidate();
    this.selectedSpace = space;
    if (id !== this.selectedId || parking !== this.selectedParking) this.invalidate();
    this.selectedId = id;
    this.selectedParking = parking;
  }
  setParkingOccupancy(counts: ArrayLike<number> | null) {
    const same =
      counts === this.parkingCounts ||
      (counts !== null &&
        this.parkingCounts !== null &&
        counts.length === this.parkingCounts.length &&
        Array.prototype.every.call(counts, (n: number, i: number) => n === this.parkingCounts![i]));
    this.parkingCounts = counts;
    if (same) return;
    this.parking?.setCounts(counts);
    this.invalidate();
  }
  setParkingVisible(visible: boolean) {
    if (visible !== this.parkingVisible) this.invalidate();
    this.parkingVisible = visible;
    if (this.parking) this.parking.group.visible = visible;
    this.canvas.dataset.parkingFacilities = String(visible ? (this.city?.parking.length ?? 0) : 0);
  }

  setSignals(timeS: number, loaded: CompiledCity | null = this.signalCity) {
    this.signalCity = loaded;
    if (!this.geometry || !this.lamps || !this.city) return;
    const { heads } = this.geometry;
    // Each head's node in the loaded city, looked up by id once per loaded city and heads.
    let index: Int32Array | null = null;
    if (loaded) {
      if (this.signalIndex?.loaded !== loaded || this.signalIndex.heads !== heads)
        this.signalIndex = {
          loaded,
          heads,
          index: Int32Array.from(
            heads,
            (head) => loaded.index.node.get(this.city!.nodes[head.node]!.id) ?? -1,
          ),
        };
      index = this.signalIndex.index;
    }
    // The states node by node (each node once, in the heads' order), against those last coloured.
    const same = (a: number, b: number) => a === b || (a !== a && b !== b);
    const states = new Map<number, ReturnType<typeof signalLight>>();
    let count = 0,
      changed = false;
    for (let h = 0; h < heads.length; h++) {
      const head = heads[h]!;
      const at = index ? index[h]! : -1;
      const signal = at < 0 ? null : loaded!.nodes[at]!.signal;
      if (!signal || states.has(head.node)) continue;
      const light = signalLight(signal, head.node, timeS, this.signalStates);
      states.set(head.node, light);
      if (
        !changed &&
        (count >= this.signalCount ||
          this.signalNodes[count] !== head.node ||
          !same(this.signalPhases[count]!, light.phase) ||
          this.signalStages[count] !== `${light.state}` ||
          !same(this.signalNexts[count]!, light.next))
      )
        changed = true;
      this.signalNodes[count] = head.node;
      this.signalPhases[count] = light.phase;
      this.signalStages[count] = `${light.state}`;
      this.signalNexts[count] = light.next;
      count++;
    }
    if (count !== this.signalCount) changed = true;
    this.signalCount = count;
    if (this.walkSignals?.update(timeS, loaded, this.signalStates)) this.invalidate();
    if (!changed) return;
    this.invalidate();
    const color = new Color();
    this.geometry.heads.forEach((head, i) => {
      const state = states.get(head.node);
      const index = loaded?.index.node.get(this.city!.nodes[head.node]!.id);
      const signal = index === undefined ? null : loaded!.nodes[index]!.signal;
      const movement = this.city!.movements[head.movement]!.id;
      const mapped = loaded?.index.movement.get(movement);
      const light =
        state && signal && mapped !== undefined ? movementLight(signal, state, mapped) : 'red';
      color.setHex(
        light === 'green'
          ? style.signalGreen
          : light === 'amber'
            ? style.signalAmber
            : style.signalRed,
      );
      this.lamps!.setColorAt(i, color);
      this.night?.signalHalos.setColorAt(i, color);
    });
    if (this.lamps.instanceColor) this.lamps.instanceColor.needsUpdate = true;
    const halos = this.night?.signalHalos.instanceColor;
    if (halos) halos.needsUpdate = true;
  }

  setBelowGround(enabled: boolean) {
    if (this.belowGround !== enabled) this.trainTimeS = NaN;
    if (this.belowGround !== enabled) this.invalidate();
    this.belowGround = enabled;
    if (this.turbines) this.turbines.group.visible = this.surroundingsVisible && !enabled;
    this.rail?.setBelowGround(enabled);
    const underground = this.stations?.platforms.group.getObjectByName('tunnel platforms');
    if (underground) underground.visible = enabled;
    this.catenary?.setBelowGround(enabled);
    this.tunnels?.setBelowGround(enabled);
    if (this.surroundings) this.surroundings.material.opacity = enabled ? 0.4 : 1;
    this.applyWater();
    this.updateTerrainBackdrop();
    if (!this.ground || this.ground.material.transparent === enabled) return;
    this.ground.material.transparent = enabled;
    this.ground.material.opacity = enabled ? 0.4 : 1;
    this.ground.material.depthWrite = !enabled;
    this.ground.material.needsUpdate = true;
  }
  setTiles(enabled: boolean) {
    if (this.tilesEnabled !== enabled) this.invalidate();
    this.tilesEnabled = enabled;
    if (this.basemap) this.basemap.group.visible = enabled;
    this.applyWater();
    this.updateTerrainBackdrop();
  }
  private updateTerrainBackdrop() {
    if (!this.terrainGround || !this.ground || !this.surroundings) return;
    const surface = this.tilesEnabled ? this.terrainGround.transparent : this.terrainGround.opaque;
    this.surroundings.geometry = surface;
    if (this.geometry) this.geometry.context.ground = surface;
    const transparent = this.tilesEnabled || this.belowGround;
    if (this.surroundings.material.transparent !== transparent) {
      this.surroundings.material.transparent = transparent;
      this.surroundings.material.needsUpdate = true;
    }
    this.surroundings.material.depthWrite = !transparent;
    this.ground.visible = this.tilesEnabled || !this.surroundingsVisible;
  }
  setTerrain(enabled: boolean) {
    if (enabled === this.terrainEnabled) return;
    this.terrainEnabled = enabled;
    if (this.city && this.source) this.setCity(this.city, this.source);
  }

  setParkingStalls(enabled: boolean) {
    if (this.parkingStallsVisible !== enabled) this.invalidate();
    this.parkingStallsVisible = enabled;
    if (this.parkingStalls) this.parkingStalls.visible = enabled;
    this.canvas.dataset.parkingStalls = String(
      enabled ? (this.city?.lots?.reduce((sum, lot) => sum + lot.stallCount, 0) ?? 0) : 0,
    );
  }
  /** Plan v2 step 7: the overlays shown. */
  setOverlays(layers: {
    lineOverlay: boolean;
    speedOverlay: boolean;
    parkingOverlay: boolean;
    useOverlay: boolean;
    airportOverlay: boolean;
  }) {
    const drawn = this.overlays.setShown(layers);
    // The building use colours the style's own buildings (style-pass.ts setUseMap).
    this.styles.setUseMap(this.overlays.useMap());
    const refs = this.labels.setAirportRefs(layers.airportOverlay);
    if (drawn || refs) {
      this.invalidate();
      this.updateOverlayDataset();
    }
  }
  /** Each road's mean speed over its limit, for the road speeds overlay. */
  setSpeeds(ratios: ArrayLike<number> | null) {
    this.overlays.setSpeeds(ratios);
    this.invalidate();
  }
  private updateOverlayDataset() {
    if (import.meta.env.MODE === 'test')
      this.canvas.dataset.overlays = JSON.stringify(this.overlays.counts);
  }
  /** Plan v2 step 5: whether the callouts show. */
  setCallouts(visible: boolean) {
    if (this.labels.setCallouts(visible)) this.invalidate();
  }
  /** The callouts placed for the settled camera, and a number that changes when they do. */
  get callouts() {
    return this.labels.callouts;
  }
  get calloutVersion() {
    return this.labels.calloutVersion;
  }
  /** A world point (x, height, y) on the canvas, in pixels; null behind the camera. */
  spotToScreen(spot: { x: number; y: number; h: number }) {
    const p = new Vector3(spot.x, spot.h, spot.y).applyMatrix4(this.camera.matrixWorldInverse);
    if (p.z >= -this.camera.near) return null;
    p.applyMatrix4(this.camera.projectionMatrix);
    return {
      x: ((p.x + 1) * this.canvas.clientWidth) / 2,
      y: ((1 - p.y) * this.canvas.clientHeight) / 2,
    };
  }
  /** Eases the camera over to `centre`, near enough to see the place, keeping pitch and bearing. */
  flyTo(centre: Vec2) {
    if (this.followed) this.followLeft = true;
    const from = this.getView();
    this.flight = {
      from,
      to: { ...from, centre, zoom: Math.max(from.zoom, flightZoom) },
      startMs: performance.now(),
    };
    this.invalidate();
  }
  private fly(now: number) {
    const { from, to, startMs } = this.flight!;
    const t = Math.min(1, (now - startMs) / flightMs);
    // Ease in and out; the zoom moves by equal ratios.
    const u = t * t * (3 - 2 * t);
    this.setView(
      {
        x: from.centre.x + (to.centre.x - from.centre.x) * u,
        y: from.centre.y + (to.centre.y - from.centre.y) * u,
      },
      from.zoom * Math.pow(to.zoom / from.zoom, u),
      from.pitch,
      from.bearing,
    );
    if (t >= 1) this.flight = undefined;
    this.invalidate();
  }
  setBoundary(visible: boolean) {
    if (visible === this.boundaryVisible) return;
    this.boundaryVisible = visible;
    if (this.boundary) this.boundary.visible = visible;
    this.invalidate();
  }
  /** TASK-183: the label layers. */
  setLabels(layers: LabelLayers) {
    if (!this.labels.setLayers(layers)) return;
    this.invalidate();
    this.updateLabelDataset();
  }
  private updateLabelDataset() {
    if (import.meta.env.MODE === 'test')
      this.canvas.dataset.labels = JSON.stringify(this.labels.counts);
  }
  setPlaces(visible: boolean) {
    // Called every frame; a build applies `placesVisible` itself (TASK-357: no tree search).
    if (this.placesVisible === visible) return;
    this.invalidate();
    this.placesVisible = visible;
    const places = this.content.getObjectByName('places');
    if (places) places.visible = visible;
  }

  setBusStops(visible: boolean) {
    if (this.busStopsVisible === visible) return;
    this.invalidate();
    this.busStopsVisible = visible;
    this.applyBusStops();
  }
  private applyBusStops() {
    if (!this.busStops) {
      delete this.canvas.dataset.busStops;
      return;
    }
    this.busStops.group.visible = this.busStopsVisible;
    this.canvas.dataset.busStops = JSON.stringify(
      this.busStopsVisible ? this.busStops.counts : noBusStops,
    );
  }

  setStreet(lights: boolean, signs: boolean, curbs: boolean, markings: boolean) {
    if (!this.street) return;
    if (lights !== this.streetLightsVisible) {
      this.streetLightsVisible = lights;
      this.applyLight();
    }
    this.street.lamps.visible = lights;
    this.street.signs.visible = signs;
    this.street.curbs.visible = curbs;
    for (const paint of this.paint) paint.visible = markings;
    const counts = this.streetCounts!;
    this.canvas.dataset.streetLights = String(
      lights ? counts.lamps.osm + counts.lamps.generated : 0,
    );
    this.canvas.dataset.accessSigns = String(signs ? counts.signEntries : 0);
    this.canvas.dataset.curbs = String(curbs ? counts.curbs : 0);
  }
  setTrees(trees: boolean, streetTrees: boolean) {
    if (!this.vegetation) return;
    if (this.vegetation.natural.visible !== trees || this.vegetation.street.visible !== streetTrees)
      this.invalidate();
    this.vegetation.natural.visible = trees;
    this.vegetation.street.visible = streetTrees;
    const counts = this.treeCounts!;
    this.canvas.dataset.trees = String(
      trees ? counts.osm + counts.row + counts.wood + counts.scrub + counts.park : 0,
    );
    this.canvas.dataset.streetTrees = String(streetTrees ? counts.street : 0);
  }
  /** TASK-488: build the lowered water, add it and cut the ground's footprint. */
  private addWater(source: CityGeometry, palette: MapPalette) {
    return this.attachWater(
      finish(this.waterSteps(source, palette, this.waterFocus ?? this.focus)),
    );
  }

  /** The water of `source`, built a ring at a time (a refocus builds it while the old focus
   * draws), not yet in the scene (`attachWater`). */
  private *waterSteps(source: CityGeometry, palette: MapPalette, focus: Focus | undefined) {
    // TASK-523: round the camera, the roads and walks there only (the banks look at them), and the
    // whole place's water cut to the focus's box (the far water carries on beyond it).
    const roads = focus
      ? Object.fromEntries(
          Object.entries(source.roads ?? {}).filter(([, road]) => inFocus(focus, road.centerline)),
        )
      : (source.roads ?? {});
    yield 'water roads';
    const features = focusSource(source, focus).context?.features ?? [];
    yield 'water features';
    const walks = Object.values(source.walk?.links ?? {}).filter(
      (link) => !focus || inFocus(focus, link.line),
    );
    yield 'water walks';
    // On terrain the water follows the ground (water.ts), uncut: a focus cut is flat ground's.
    const terrain = source.terrain ? this.geometry?.heights.terrain : undefined;
    return yield* buildWaterSteps(
      roads,
      features,
      palette,
      walks,
      terrain,
      focus && !terrain ? { features: source.context?.features ?? [], box: focus } : undefined,
    );
  }

  private attachWater(water: Water) {
    this.canvas.dataset.water = JSON.stringify(water.stats);
    if (water.empty) return undefined;
    this.content.add(water.body, water.footprint, water.surface);
    reflect(water.body);
    reflect(...water.surface.children);
    setWaterWind(water.surface.geometry, waterWindOf(this.weather));
    this.waterWeather = this.weather;
    this.applyWater(water);
    return water;
  }
  /** The water shows with the surroundings; the ground, the flat context ground and the tiles skip
   * its footprint while it shows. Below ground it is translucent, as the ground is. On terrain it
   * fills the ground's hole, so it shows with the ground, and it has no footprint. */
  private applyWater(water = this.water) {
    const shown = !!water && (this.surroundingsVisible || water.onTerrain);
    for (const w of [water, this.farWater]) {
      if (!w) continue;
      w.body.visible = w.footprint.visible = w === water ? shown : this.surroundingsVisible;
      setReflective(w, w === water ? this.waterLook.reflective : this.farReflective);
      for (const material of [w.body.material, w.surface.material])
        if (material.transparent !== this.belowGround) {
          material.transparent = this.belowGround;
          material.opacity = this.belowGround ? 0.4 : 1;
          material.depthWrite = !this.belowGround;
          material.needsUpdate = true;
        }
    }
    // TASK-509: and the rail cuttings' and the tunnel trenches' footprints, which mark it too;
    // TASK-519: and the bank paths' cuts.
    const skip =
      (shown && !water!.onTerrain) ||
      (!!this.farWater && this.surroundingsVisible) ||
      !!this.rail?.opensGround ||
      !!this.tunnels?.opensGround ||
      this.bankCuts;
    for (const material of [this.ground?.material, this.surroundings?.material])
      if (material) skipWater(material, skip);
    if (this.basemap) this.basemap.skipWater = skip;
    this.canvas.dataset.waterShown = String(shown);
    if (water) this.canvas.dataset.waterOpacity = String(water.body.material.opacity);
  }
  setSurroundings(visible: boolean, buildings: boolean) {
    if (this.surroundingsVisible !== visible || this.buildingsVisible !== buildings)
      this.invalidate();
    this.surroundingsVisible = visible;
    this.buildingsVisible = buildings;
    if (this.surroundings) this.surroundings.visible = visible;
    if (this.buildings) this.buildings.visible = visible && buildings;
    if (this.allotments) this.allotments.group.visible = visible && buildings;
    if (this.turbines) this.turbines.group.visible = visible && !this.belowGround;
    if (this.structures) this.structures.group.visible = visible && buildings;
    if (this.landforms) this.landforms.group.visible = visible;
    this.applyWater();
    this.labels.setBuildings(visible && buildings);
    this.updateTerrainBackdrop();
    const count = this.geometry?.context;
    const buildingCount = visible && buildings ? (count?.buildingCount ?? 0) : 0;
    this.canvas.dataset.buildings = String(buildingCount);
    this.canvas.dataset.contextFeatures = String(
      buildingCount + (visible ? (count?.groundCount ?? 0) : 0),
    );
  }

  setBuildingDetails(enabled: boolean) {
    if (this.buildingDetails === enabled) return;
    this.buildingDetails = enabled;
    this.invalidate();
    if (this.buildings && this.geometry)
      this.buildings.geometry = enabled
        ? this.geometry.context.detailedBuildings
        : this.geometry.context.buildings;
    this.canvas.dataset.buildingDetails = String(enabled);
  }

  setView(centre: Vec2, zoom: number, pitch = 55, bearing = 0) {
    this.controls.maxPolarAngle = maxPolarAngle;
    this.targetLiftM = 0;
    // Consume and clear the previous gesture before installing the next view.
    const damping = this.controls.enableDamping;
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.enableDamping = damping;
    const ground = this.geometry?.heights.terrain.groundAt(centre.x, centre.y) ?? 0;
    this.controls.target.set(centre.x, ground, centre.y);
    const distance =
      this.canvas.clientHeight / (2 * Math.tan((this.camera.fov * Math.PI) / 360) * zoom);
    const angle = (pitch * Math.PI) / 180,
      azimuth = (bearing * Math.PI) / 180;
    this.camera.position.set(
      centre.x + distance * Math.cos(angle) * Math.sin(azimuth),
      ground + distance * Math.sin(angle),
      centre.y + distance * Math.cos(angle) * Math.cos(azimuth),
    );
    this.controls.update();
  }
  /** TASK-553: the Building lab's street view: the eye `eyeHeightM` above the ground at `eye`,
   *  looking at the point `targetHeightM` above the ground at `target`, up or down. The controls
   *  may tilt as far as this view, and a new city keeps the target that high above its ground,
   *  until the next `setView`. */
  lookFrom(eye: Vec2, eyeHeightM: number, target: Vec2, targetHeightM: number) {
    const damping = this.controls.enableDamping;
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.enableDamping = damping;
    const groundAt = (p: Vec2) => this.geometry?.heights.terrain.groundAt(p.x, p.y) ?? 0;
    this.targetLiftM = targetHeightM;
    this.controls.target.set(target.x, groundAt(target) + targetHeightM, target.y);
    this.camera.position.set(eye.x, groundAt(eye) + eyeHeightM, eye.y);
    const offset = this.camera.position.clone().sub(this.controls.target);
    const polar = Math.acos(Math.max(-1, Math.min(1, offset.y / offset.length())));
    this.controls.maxPolarAngle = Math.max(maxPolarAngle, polar + 1e-4);
    this.controls.update();
  }
  captureFrames(): Promise<string[]> {
    return new Promise((resolve) => {
      this.capture = { images: [], resolve };
      this.invalidate();
    });
  }
  getView() {
    const offset = this.camera.position.clone().sub(this.controls.target);
    return {
      centre: { x: this.controls.target.x, y: this.controls.target.z },
      zoom:
        this.canvas.clientHeight /
        (2 * Math.tan((this.camera.fov * Math.PI) / 360) * offset.length()),
      pitch: (Math.asin(offset.y / offset.length()) * 180) / Math.PI,
      bearing: (Math.atan2(offset.x, offset.z) * 180) / Math.PI,
    };
  }
  /** TASK-203: the view at this pitch and bearing that fits the ground points into `area`
   *  (canvas pixels), centred. */
  frame(points: readonly Vec2[], area: Bounds, pitch: number, bearing: number) {
    const { minX, minY, maxX, maxY } = boundsOf(points);
    // Start well back, so every point is in front of the camera and below the horizon.
    const zoom =
      0.25 *
      Math.min(
        (area.maxX - area.minX) / Math.max(1, maxX - minX),
        (area.maxY - area.minY) / Math.max(1, maxY - minY),
      );
    this.setView({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 }, zoom, pitch, bearing);
    frameView(points, area, {
      worldToScreen: (point) => this.worldToScreen(point),
      zoomBy: (factor) => {
        const { centre, zoom } = this.getView();
        this.setView(centre, zoom * factor, pitch, bearing);
      },
      panBy: (dx, dy) => this.panScreen(this.getView().centre, dx, dy),
    });
  }
  /** Moves the camera so the ground point sits `dx`, `dy` pixels from where it shows now, keeping
   *  zoom, pitch and bearing. A target above the horizon is left alone. */
  panScreen(point: Vec2, dx: number, dy: number) {
    const plane = (this.geometry?.heights.terrain.groundAt(point.x, point.y) ?? 0) + 1;
    const at = this.worldToScreen(point);
    const ray = new Vector3(
      ((at.x + dx) / this.canvas.clientWidth) * 2 - 1,
      1 - ((at.y + dy) / this.canvas.clientHeight) * 2,
      0.5,
    )
      .unproject(this.camera)
      .sub(this.camera.position);
    if (ray.y >= 0) return;
    const reach = ray
      .multiplyScalar((plane - this.camera.position.y) / ray.y)
      .add(this.camera.position);
    const shift = new Vector3(point.x - reach.x, 0, point.y - reach.z);
    this.camera.position.add(shift);
    this.controls.target.add(shift);
    this.controls.update();
  }
  /** TASK-523 (plan Task 8): the view's box on the ground (`groundFootprint`). */
  groundFootprint() {
    return groundFootprint(this.camera, this.controls.target);
  }
  worldToScreen(point: Vec2, heightM = 1) {
    const p = new Vector3(
      point.x,
      (this.geometry?.heights.terrain.groundAt(point.x, point.y) ?? 0) + heightM,
      point.y,
    ).project(this.camera);
    return {
      x: ((p.x + 1) * this.canvas.clientWidth) / 2,
      y: ((1 - p.y) * this.canvas.clientHeight) / 2,
    };
  }
  aircraftToScreen(id: number) {
    const at = this.aircraft?.positionOf(id);
    if (!at) return null;
    const p = at.clone().project(this.camera);
    return {
      x: ((p.x + 1) * this.canvas.clientWidth) / 2,
      y: ((1 - p.y) * this.canvas.clientHeight) / 2,
    };
  }
  /** TASK-711: the trains and aircraft drawn for the camera just drawn whose kind is in `kinds`,
   * on screen, each with its words and metres per pixel at it; none hidden by a building or deck
   * (tested at most every `hiddenCheckMs` a vehicle). */
  vehicleLabelAnchors(
    kinds: ReadonlySet<VehicleLabelKind>,
    nowMs: number,
    /** TASK-719: the followed vehicle's key: its label shows even where something hides it. */
    first: string | null = null,
  ): VehicleAnchor[] {
    const result: VehicleAnchor[] = [];
    if (!kinds.size) return result;
    const p = new Projector({
      camera: this.camera,
      width: this.canvas.clientWidth,
      height: this.canvas.clientHeight,
    });
    const add = (key: string, words: VehicleDescription, x: number, y: number, h: number) => {
      if (!p.project(x, y, h)) return;
      const sx = p.sx,
        sy = p.sy,
        mpp = p.depth / p.focal;
      let seen = this.vehicleSight.get(key);
      if (!seen || nowMs - seen.atMs > hiddenCheckMs) {
        seen = { atMs: nowMs, hidden: this.labels.hides(p, x, y, h) };
        this.vehicleSight.set(key, seen);
      }
      if (key === first || !seen.hidden) result.push({ ...words, key, x: sx, y: sy, mpp });
    };
    const rail = this.city?.rail;
    if (rail && this.trains && this.railVisible)
      for (const { pose, x, y, h } of this.trains.anchors) {
        const words = describeTrain(rail, this.city!.transit, pose);
        if (kinds.has(words.kind)) add(`train:${pose.id}`, words, x, y, h);
      }
    if (this.aircraft && kinds.has('aircraft'))
      for (const pose of this.vehicles.poses.snapshot?.aircraft ?? []) {
        const at = this.aircraft.positionOf(pose.id);
        if (at)
          add(
            `aircraft:${pose.id}`,
            describeAircraft(pose, airportWords(this.city?.airside)),
            at.x,
            at.z,
            at.y + aircraftLabelLiftM,
          );
      }
    if (this.vehicleSight.size > 4 * result.length + 256)
      for (const [key, seen] of this.vehicleSight)
        if (nowMs - seen.atMs > 10 * hiddenCheckMs) this.vehicleSight.delete(key);
    return result;
  }
  /** TASK-711: what the vehicle labels keep clear of, for the camera just drawn. */
  vehicleLabelObstacles() {
    return this.labels.obstacles({
      camera: this.camera,
      width: this.canvas.clientWidth,
      height: this.canvas.clientHeight,
    });
  }
  /** TASK-711: whether the user holds the camera (a drag or turn in progress). */
  get cameraHeld() {
    return this.labels.held;
  }
  vehicleToScreen(id: number) {
    // TASK-523: null for a car the last frame did not draw (far outside the view).
    const index = this.vehicles.instanceOf(id);
    return index < 0
      ? null
      : vehicleScreenPoint(
          this.vehicles.mesh,
          index,
          this.camera,
          this.canvas.clientWidth,
          this.canvas.clientHeight,
        );
  }
  pick(x: number, y: number): Pick | null {
    const aircraft = this.aircraft?.pick(
      this.camera,
      x,
      y,
      this.canvas.clientWidth,
      this.canvas.clientHeight,
    );
    if (aircraft) return aircraft;
    if (this.trains && this.railVisible) {
      const car = pickVehicle3D(
        this.trains.pickMesh,
        this.camera,
        x,
        y,
        this.canvas.clientWidth,
        this.canvas.clientHeight,
      );
      if (car !== null) return this.trains.pick(car);
    }
    const index = pickVehicle3D(
      this.vehicles.mesh,
      this.camera,
      x,
      y,
      this.canvas.clientWidth,
      this.canvas.clientHeight,
    );
    if (index !== null) return { kind: 'vehicle', id: this.vehicles.idAt(index) };
    const walker =
      this.pedestrians && this.walkers.mesh.count
        ? pickVehicle3D(
            this.walkers.mesh,
            this.camera,
            x,
            y,
            this.canvas.clientWidth,
            this.canvas.clientHeight,
          )
        : null;
    if (walker !== null) return { kind: 'walker', id: this.walkers.snapshot!.id[walker]! };
    if (this.parkedVisible && this.parkedCars) {
      const parked = pickVehicle3D(
        this.parkedCars.mesh,
        this.camera,
        x,
        y,
        this.canvas.clientWidth,
        this.canvas.clientHeight,
      );
      if (parked !== null) return { kind: 'parked', space: this.parkedCars.spaceAt(parked) };
    }
    if (this.parkingVisible && this.city) {
      const tolerance = Math.max(7, 5 * this.getView().zoom);
      for (let i = this.city.parking.length - 1; i >= 0; i--) {
        const facility = this.city.parking[i]!,
          p = this.worldToScreen(facility.centroid);
        if (Math.abs(p.x - x) <= tolerance && Math.abs(p.y - y) <= tolerance)
          return { kind: 'parking', parking: facility.idx };
      }
    }
    if (!this.city) return null;
    const stop =
      this.busStops && this.busStopsVisible && this.getView().zoom >= busStopZoom
        ? this.busStops.pick({ x, y }, (at) => {
            const p = at.clone().project(this.camera);
            return p.z > 1
              ? null
              : {
                  x: ((p.x + 1) * this.canvas.clientWidth) / 2,
                  y: ((1 - p.y) * this.canvas.clientHeight) / 2,
                };
          })
        : null;
    if (stop) return stop;
    const rail = this.railVisible
      ? pickRail3D(
          this.city,
          this.rail?.heights,
          { x, y },
          (p, heightM) => this.worldToScreen(p, heightM + 0.06),
          this.belowGround,
          this.stations?.platforms,
        )
      : null;
    return (
      rail ??
      pickLane3D(
        this.city,
        { x, y },
        (p, heightM) => this.worldToScreen(p, heightM + 0.02),
        this.belowGround,
        this.geometry?.heights.roads,
      )
    );
  }

  /** TASK-710 (TASK-301): keeps the camera on a vehicle (null: stops), `chase`: behind it. Called
   * each frame; a new vehicle is glided onto from where the view is. Orbiting and zooming turn and
   * close on it (zoom to the cursor is off meanwhile); a pan ends it (`takeFollowLeft`). */
  follow(target: FollowTarget | null, chase = false) {
    if (target && this.followed && sameFollow(target, this.followed.target)) {
      if (chase !== this.followed.chase) this.invalidate();
      this.followed.chase = chase;
      return;
    }
    if (!target && !this.followed) return;
    this.followed = target && {
      target,
      chase,
      lag: null,
      labels: new FollowLabels(),
      pose: null,
      lastMs: NaN,
      panPx: 0,
    };
    this.followLeft = false;
    this.followHold = this.followPlace = false;
    this.labels.setInteracting(this.userHolds);
    this.controls.zoomToCursor = !target;
    this.canvas.dataset.follow = target ? String(target.id) : '';
    this.invalidate();
  }

  /** The followed vehicle as the last frame drew it; null while it is not drawn. */
  get followPose() {
    return this.followed?.pose ?? null;
  }

  /** Whether the user took the camera from the followed vehicle since the last call. */
  takeFollowLeft() {
    const left = this.followLeft;
    this.followLeft = false;
    return left;
  }

  /** Where the frame draws `target` (after its vehicles are posed), or null. A car the frame did
   * not pose is at its snapshot place on the ground; a train in a tunnel (not drawn) at its
   * centre on the ground. */
  private followPoseOf(target: FollowTarget): FollowPose | null {
    const ground = (x: number, y: number) => this.geometry?.heights.terrain.groundAt(x, y) ?? 0;
    if (target.kind === 'aircraft') return this.aircraft?.poseOf(target.id) ?? null;
    if (target.kind === 'train') {
      const pose = this.trainPoses.find((p) => p.id === target.id);
      const drawn =
        this.trains?.poseOf(target.id) ??
        (pose && {
          ...pose.centre,
          heightM: ground(pose.centre.x, pose.centre.y),
          heading: pose.cars[0]?.heading ?? 0,
          speedMps: pose.speedMps,
        });
      return drawn ? carried(drawn, this.trainShownS - this.trainPosesS) : null;
    }
    const snapshot = this.vehicles.poses.snapshot;
    const i = snapshot ? snapshot.id.subarray(0, snapshot.count).indexOf(target.id) : -1;
    if (i < 0) return null;
    const instance = this.vehicles.instanceOf(target.id);
    if (instance < 0) {
      const x = snapshot!.x[i]!,
        y = snapshot!.y[i]!;
      return {
        x,
        y,
        heightM: ground(x, y),
        heading: snapshot!.heading[i]!,
        speedMps: snapshot!.speed[i]!,
      };
    }
    this.vehicles.mesh.getMatrixAt(instance, this.followMatrix);
    const e = this.followMatrix.elements;
    return {
      x: e[12]!,
      y: e[14]!,
      heightM: e[13]!,
      heading: Math.atan2(e[2]!, e[0]!),
      speedMps: snapshot!.speed[i]!,
    };
  }
  private readonly followMatrix = new Matrix4();

  /** Moves the camera with the followed vehicle, at its place in this frame: the glide's lag
   * shrinks, the user's distance, pitch and bearing are kept (in the chase view the bearing turns
   * behind the vehicle while the user does not hold the camera), and the labels are paced. */
  private applyFollow(now: number) {
    const f = this.followed!;
    const dtS = Number.isFinite(f.lastMs) ? Math.min(0.1, (now - f.lastMs) / 1000) : 0;
    f.lastMs = now;
    const pose = (f.pose = this.followPoseOf(f.target));
    if (!pose) return;
    const target = this.controls.target;
    const at = new Vector3(pose.x, pose.heightM, pose.y);
    if (!f.lag) f.lag = target.clone().sub(at);
    else {
      f.lag.multiplyScalar(glideLeft(dtS));
      if (f.lag.length() < followSnapM) f.lag.set(0, 0, 0);
    }
    const next = at.add(f.lag);
    const offset = this.camera.position.clone().sub(target);
    let turned = false;
    if (f.chase && !this.userHolds) {
      const across = Math.hypot(offset.x, offset.z),
        azimuth = Math.atan2(offset.z, offset.x);
      const turn = chaseAzimuth(azimuth, pose.heading, dtS);
      if (Math.abs(turn - azimuth) * across > 1e-3) {
        offset.set(across * Math.cos(turn), offset.y, across * Math.sin(turn));
        turned = true;
      }
    }
    const carried = next.distanceToSquared(target) > 1e-8;
    if (carried || turned) {
      target.copy(next);
      this.camera.position.copy(next).add(offset);
      if (turned) this.camera.lookAt(target);
      this.camera.updateMatrixWorld();
      this.invalidate();
    }
    if (f.lag.lengthSq() > 0) this.invalidate();
    const metresPerPx =
      (2 * offset.length() * Math.tan((this.camera.fov * Math.PI) / 360)) /
      Math.max(1, this.canvas.clientHeight);
    const { hold, place } = f.labels.frame(now, carried || turned, next.x, next.z, metresPerPx);
    if (hold !== this.followHold) this.labels.setInteracting(this.userHolds || hold);
    this.followHold = hold;
    if (place) {
      this.followPlace = true;
      this.invalidate();
    }
  }

  private animateAircraft(elapsedS: number, advancing: boolean, playing: boolean) {
    const aircraft = this.aircraft!;
    const now = performance.now();
    const dtS = advancing ? Math.min(0.1, (now - this.aircraftFrameMs) / 1000) : 0;
    this.aircraftFrameMs = now;
    if (advancing && aircraft.animating) this.invalidate();
    const scale = pixelScale(this.camera, this.canvas.clientHeight);
    aircraft.setPixelScale(scale);
    this.airfieldLights?.setPixelScale(scale);
    aircraft.animate(elapsedS, dtS, playing);
    const ground = this.groundVehicles;
    if (ground) {
      ground.setPixelScale(scale);
      if (ground.animate(elapsedS, dtS, playing)) this.invalidate();
      if (import.meta.env.MODE === 'test')
        this.canvas.dataset.groundVehicles = JSON.stringify(ground.report());
    }
  }

  /** `motionTimeS` (TASK-523): the moment the moving things are shown at, between snapshots. */
  render(elapsedS: number, timeS: number, playing: boolean, motionTimeS = timeS) {
    const renderStart = performance.now();
    if (this.flight) this.fly(renderStart);
    // TASK-710: a pan moves the controls' target off the followed vehicle (rotation and zoom,
    // with zoom to the cursor off, leave it); a few pixels of it end the follow.
    const followFrom = this.followed && !this.followLeft ? this.controls.target.clone() : null;
    this.controls.update();
    if (followFrom) {
      const offsetM = this.camera.position.distanceTo(this.controls.target);
      const metresPerPx =
        (2 * offsetM * Math.tan((this.camera.fov * Math.PI) / 360)) /
        Math.max(1, this.canvas.clientHeight);
      this.followed!.panPx += followFrom.distanceTo(this.controls.target) / metresPerPx;
      if (this.followed!.panPx > followPanPx) this.followLeft = true;
    }
    this.noteCameraMove(renderStart);
    this.frameIntervalMs = renderStart - this.lastFrameStartMs;
    this.lastFrameStartMs = renderStart;
    this.advanceBuilds(performance.now());
    const afterSwap = this.swappedAt !== undefined && this.swappedAt < renderStart;
    this.setSignals(timeS);
    // Timetabled trains at the shown moment, so they glide between the clock's ticks.
    const trainTimeS = playing ? motionTimeS : timeS;
    this.trainShownS = trainTimeS;
    if (this.city?.rail && this.trains && this.railVisible && this.trainTimeS !== trainTimeS) {
      const snapshot = this.vehicles.poses.snapshot;
      const poses = snapshot?.rail?.trains ?? plannedTrains(this.city.rail, trainTimeS).poses();
      this.trains.update(poses, this.belowGround, this.selectedTrain);
      this.trainPoses = poses;
      this.trainPosesS = snapshot?.rail?.trains ? snapshot.timeS : trainTimeS;
      this.stations?.update(trainTimeS, displaySource(snapshot?.rail, this.statefulTrains));
      this.canvas.dataset.trains = String(poses.length);
      this.canvas.dataset.trams = String(poses.filter((p) => p.kind === 'tram').length);
      this.trainTimeS = trainTimeS;
      this.invalidate();
    }
    if (import.meta.env.MODE === 'test') this.stations?.report(this.canvas, this.railVisible);
    const advancing = this.vehicleAgeS !== elapsedS;
    // Road vehicles at the shown moment (TASK-523: behind the newest snapshot while playing).
    const shown = this.vehicles.poses.snapshot;
    const vehicleAgeS = playing && shown ? motionTimeS - shown.timeS : elapsedS;
    if ((advancing || vehicleAgeS !== this.roadVehicleAgeS) && this.vehicles.mesh.count)
      this.invalidate();
    this.vehicleAgeS = elapsedS;
    this.roadVehicleAgeS = vehicleAgeS;
    if (this.aircraft) this.animateAircraft(elapsedS, advancing, playing);
    if (this.apron?.animate(elapsedS) || (advancing && this.apron?.moving)) this.invalidate();
    // Keep centimetre-separated ground/paint resolvable at city-scale camera distances.
    const distance = this.camera.position.distanceTo(this.controls.target);
    this.camera.near = Math.max(0.2, distance / 10);
    // TASK-298: approaches and climbs reach some 10 km beyond an airport's runway ends.
    this.camera.far = Math.max(this.aircraft ? 15_000 : 5000, distance * 10);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    const now = performance.now();
    // Labels settle by the clock (60 ms and two animation frames still), so a test capture's two
    // frames could straddle the settling: a capture places them at once instead.
    // TASK-710: while a vehicle carries the camera, `applyFollow` asks for its placements.
    const followPlace = this.followPlace;
    this.followPlace = false;
    if (
      this.labels.update(
        { camera: this.camera, width: this.canvas.clientWidth, height: this.canvas.clientHeight },
        now,
        (import.meta.env.MODE === 'test' && this.capture !== null) || followPlace,
      )
    ) {
      this.invalidate();
      this.updateLabelDataset();
      this.followed?.labels.placed(now, this.controls.target.x, this.controls.target.z);
    }
    if (
      this.basemap &&
      (this.demand.pending || this.basemap.needsUpdate) &&
      this.basemap.update(
        this.camera,
        this.canvas.clientWidth,
        this.canvas.clientHeight,
        now - this.lastRenderMs,
        this.belowGround,
      )
    )
      this.invalidate();
    this.lastRenderMs = now;
    this.canvas.dataset.tiles = String(this.tilesEnabled ? (this.basemap?.visibleCount ?? 0) : 0);
    this.canvas.dataset.crossings = String(
      this.geometry?.crossings.getAttribute('position').count ?? 0,
    );
    // TASK-512: the waves keep moving while reflective water is in view, at up to 30 frames a second.
    if (this.waterLook.moving && now - this.waterFrameMs >= 1000 / 30) this.invalidate();
    // The wind turbines' rotors turn on the wall clock, as the water; their night lights flash.
    if (
      this.turbines?.update(
        now,
        this.camera,
        this.canvas.clientHeight,
        !this.reducedMotion?.matches && (import.meta.env.MODE !== 'test' || renderContinuously()),
      )
    )
      this.invalidate();
    if (this.updatePlumes(now, playing)) this.invalidate();
    // TASK-511: falling rain or snow draws every frame (held still under reduced motion); the
    // clouds drift with the simulation's clock.
    const weatherShown = this.asSeen();
    if (
      weatherShown &&
      this.visual.precipitation &&
      this.weather.precipitation &&
      !this.reducedMotion?.matches
    )
      this.invalidate();
    if (
      weatherShown &&
      this.visual.clouds &&
      cloudLayers(this.weather).length &&
      timeS !== this.cloudTimeS
    )
      this.invalidate();
    // TASK-524: water and snow build up and fade at up to 10 frames a second.
    if (this.surfacesMoving && now - this.surfaceMs >= 100) this.invalidate();
    const slice = this.sliceWanted;
    this.sliceWanted = false;
    if (!this.demand.consume(renderContinuously())) {
      if (slice) this.buildSlices();
      return;
    }
    // As the labels: a test capture's two frames could straddle the chunks built under the frame
    // budget, so a capture builds every chunk in range at once (TASK-532).
    if (
      this.railVisible &&
      this.trackDetail?.update(
        this.camera,
        import.meta.env.MODE === 'test' && this.capture !== null ? Infinity : undefined,
      )
    )
      this.invalidate();
    if (import.meta.env.MODE === 'test' && this.trackDetail) {
      const counts = JSON.stringify(this.trackDetail.counts());
      if (this.canvas.dataset.trackDetail !== counts) this.canvas.dataset.trackDetail = counts;
    }
    if (this.trains) {
      this.trains.setDetail(this.camera, pixelScale(this.camera, this.canvas.clientHeight));
      if (import.meta.env.MODE === 'test')
        this.canvas.dataset.trainLevels = JSON.stringify(this.trains.counts());
    }
    if (this.aircraft) {
      this.aircraft.setDetail(this.camera, pixelScale(this.camera, this.canvas.clientHeight));
      const models = JSON.stringify({
        levels: this.aircraft.levels(),
        loads: this.aircraftModels.loads,
      });
      if (this.canvas.dataset.aircraftModels !== models)
        this.canvas.dataset.aircraftModels = models;
    }
    const zoom =
      this.canvas.clientHeight / (2 * Math.tan((this.camera.fov * Math.PI) / 360) * distance);
    const vehicleViewChanged = this.vehicleDetail.update(this.camera, zoom, distance);
    this.parking?.update(zoom, this.selectedParking);
    this.parkedCars?.setStyle(zoom, this.colourByClass);
    this.parkedCars?.setDetail(this.vehicleDetail, vehicleViewChanged);
    if (this.city && this.geometry)
      // TASK-523: only the cars that can be in view are posed and drawn.
      this.vehicles.animate(
        vehicleAgeS,
        this.city,
        this.geometry.heights,
        this.vehicleDetail,
        this.camera,
      );
    // TASK-710: the camera moves with the followed vehicle once every moving thing is posed.
    if (this.followed) this.applyFollow(now);
    const index = this.selectedId === null ? -1 : this.vehicles.instanceOf(this.selectedId);
    this.selection.visible = index >= 0;
    if (index >= 0) {
      this.vehicles.mesh.getMatrixAt(index, this.selection.matrix);
      this.selection.matrixAutoUpdate = false;
    }
    if (this.selectedSpace !== null && this.parkedCars && this.parkedVisible) {
      const parkedIndex = this.parkedCars.instanceOf(this.selectedSpace);
      this.selection.visible = parkedIndex >= 0;
      if (parkedIndex >= 0) {
        this.parkedCars.mesh.getMatrixAt(parkedIndex, this.selection.matrix);
        this.selection.matrix.elements[12]! += 0.5 * this.selection.matrix.elements[0]!;
        this.selection.matrix.elements[14]! += 0.5 * this.selection.matrix.elements[2]!;
        this.selection.matrixAutoUpdate = false;
      }
    }
    // Fit the shadow map to the camera's ground target, rather than the whole city; TASK-341's
    // shading range widens it to 2 or 4 times the camera's distance.
    const range = { near: 0.9, medium: 2, far: 4 }[this.visual.shadowRange];
    const extent = Math.max(40, this.camera.position.distanceTo(this.controls.target) * range);
    // TASK-523: the far buildings cast shadows only when the shadow's square reaches past the
    // focus's fade (it is drawn without culling: otherwise 1.4 million vertices a shadow update).
    if (this.far && this.focus) {
      const { x, z } = this.controls.target,
        f = this.focus;
      const edge = Math.min(x - f.minX, f.maxX - x, z - f.minY, f.maxY - z) - FOCUS_FADE_M;
      this.far.buildings.castShadow = extent > edge;
    }
    // A world-space texel offset keeps broad roofs free of self-shadow stripes.
    this.sun.shadow.normalBias = Math.max(0.05, (2 * extent) / this.sun.shadow.mapSize.x);
    const target = this.controls.target;
    this.sun.target.position.copy(target);
    // TASK-163: along the preset's sun; the Day sun sits at (-1, 1.5, -1) extents, as before.
    const [dx, dy, dz] = this.light.sun,
      reach = extent * Math.hypot(1, 1.5, 1);
    this.sun.position.set(target.x + dx * reach, target.y + dy * reach, target.z + dz * reach);
    const shadow = this.sun.shadow.camera;
    shadow.left = shadow.bottom = -extent;
    shadow.right = shadow.top = extent;
    shadow.far = extent * 5;
    shadow.updateProjectionMatrix();
    this.vegetation?.update(distance);
    this.styleExtras?.groves?.vegetation.update(distance);
    this.power?.setCamera(this.camera.position, this.visual.allWhite);
    this.catenary?.setZoom(
      this.canvas.clientHeight / (2 * Math.tan((this.camera.fov * Math.PI) / 360) * distance),
    );
    // Reuse an unchanged light map. Moving vehicles always refresh their shadows.
    const cacheShadows =
      Boolean(this.geometry?.heights.terrain.grid) &&
      this.vehicles.mesh.count === 0 &&
      this.walkers.mesh.count === 0;
    const shadowView = [
      this.camera.position.x,
      this.camera.position.y,
      this.camera.position.z,
      target.x,
      target.y,
      target.z,
      this.canvas.clientWidth,
      this.canvas.clientHeight,
      this.surroundingsVisible ? 1 : 0,
      this.buildingsVisible ? 1 : 0,
      this.buildingDetails ? 1 : 0,
      this.vehicles.mesh.count,
      this.walkers.mesh.count,
      this.vegetation?.natural.visible ? 1 : 0,
      this.vegetation?.street.visible ? 1 : 0,
    ]
      .map((n) => n.toFixed(4))
      .join(',')
      .concat(
        this.lightKey,
        this.styles.style,
        this.turbines?.shadowKey(target, extent, this.sun.shadow.mapSize.x) ?? '',
      );
    this.renderer.shadowMap.autoUpdate = !cacheShadows;
    if (shadowView !== this.shadowView) this.renderer.shadowMap.needsUpdate = true;
    this.shadowView = shadowView;
    this.buildSlices();
    this.updateSolar(this.surroundingsVisible && this.buildingsVisible);
    const look = this.styles.style === 'standard' ? undefined : looks[this.styles.style];
    this.crowns?.show(!!look?.extras?.crowns);
    if (this.crowns) {
      // Up close the model city's trees grow branches: those within a radius of the orbit target,
      // set by how near the camera is.
      const d = this.camera.position.distanceTo(this.controls.target);
      const radius = d < 700 ? Math.min(320, Math.max(140, d * 0.9)) : 0;
      this.crowns.focus({ x: this.controls.target.x, y: this.controls.target.z }, radius);
      const groves = this.styleExtras?.groves;
      if (groves) {
        groves.vegetation.setCastShadow(this.visual.casters.trees);
        groves.crowns.show(!!look?.extras?.crowns);
        groves.crowns.focus({ x: this.controls.target.x, y: this.controls.target.z }, radius);
        groves.vegetation.group.visible = !!this.vegetation?.natural.visible;
      }
      this.canvas.dataset.branchedTrees = String(this.crowns.branched);
    }
    if (this.night) {
      const lamps = look?.lamps;
      const pools = this.night.lampPools.material as MeshBasicMaterial;
      (pools.userData.poolScale as { value: number }).value = lamps?.poolScale ?? 1;
      pools.color.setScalar(lamps?.poolGlow ?? 1);
      const halo = (this.night.lampHalos.material as ShaderMaterial).uniforms;
      halo.boost!.value = lamps?.haloGlow ?? 1;
      // The model city's night air spreads a mist of light round each head: wider in fog.
      const air =
        look?.frame.effects && this.visual.haze ? nightScatter(this.styles.fog) / fogScatter : 0;
      halo.spread!.value = 1 + 2 * air;
      halo.mist!.value = 1.2 * air;
    }
    // TASK-510: Standard's effects. Each changes the programs once, when it turns on or off.
    const v = this.visual;
    const { plain, framed, hazy, focus } = this.standardHaze();
    // TASK-511: the cloud layer, and the rain or snow round the camera.
    this.cloudTimeS = timeS;
    const cloudsShown = this.clouds.group.visible,
      fallShown = this.precipitation.mesh.visible;
    this.clouds.setStyle(this.styles.style, this.styles.skyColors);
    const clouds = this.clouds.update(
      this.renderer,
      this.camera,
      this.weather,
      // The drawn styles' haze is their frame's, so the clouds fade into it at the horizon too.
      { timeS, focus, haze: hazy || (!plain && v.haze) ? this.weather.visibilityM : 0 },
      // The drawn styles show the weather's clouds and rain or snow too, over their own sky.
      this.asSeen() && v.clouds,
    );
    this.styles.setClouds(this.clouds.cover);
    const falling = this.precipitation.update(
      this.renderer,
      this.camera,
      this.reducedMotion?.matches ? 0 : now / 1000,
      this.asSeen() && v.precipitation && fallsAt(this.weather, this.camera.position.y),
    );
    if (clouds !== cloudsShown || falling !== fallShown) this.compilePending = true;
    const weatherState = JSON.stringify({
      weather: v.weather,
      clouds,
      precipitation: falling ? this.weather.precipitation : null,
      visibilityM: this.weather.visibilityM,
    });
    if (this.canvas.dataset.weather !== weatherState) this.canvas.dataset.weather = weatherState;
    this.updateWater(plain, now);
    this.renderer.getDrawingBufferSize(paintUniforms.paintViewport.value);
    this.updateSurfaces(now);
    // The cached rail paint is drawn to the screen as it is, past the tone curve, the haze and the
    // frame. Nor where the 3D track stands: the cache tests one depth a pixel, which loses the
    // paint's edges under the ballast's toes (TASK-532), where the mesh tests each sample.
    const cachedRail = this.rail?.paintCache.update(
      this.renderer,
      this.camera,
      this.railVisible &&
        !this.trackDetail?.shown &&
        !this.belowGround &&
        !this.geometry?.heights.terrain.grid &&
        !framed &&
        !hazy &&
        v.toneMapping === 'off',
    );
    if (framed !== this.framed) this.compilePending = true;
    this.framed = framed;
    // TASK-206: a rebuilt scene's programs are all requested before the draw, so the GPU process
    // compiles them in parallel; the draw alone compiles and waits for them one at a time (Freiburg's
    // first 3D frame: 0.33 s instead of 0.53 s).
    // Test builds log the programs a compile made, its time and the draw's after it.
    // Test builds log a frame's compile and draw where it made programs (or was asked to compile).
    const compiled =
      import.meta.env.MODE === 'test'
        ? {
            asked: this.compilePending,
            start: performance.now(),
            before: this.renderer.info.programs?.length ?? 0,
            ms: 0,
          }
        : undefined;
    if (this.compilePending) {
      if (framed) this.styles.compileFrame(this.scene);
      else this.renderer.compile(this.scene, this.camera);
      this.styles.compile(this.scene, this.styleParts());
    }
    this.compilePending = false;
    if (compiled) compiled.ms = performance.now() - compiled.start;
    const draw = () => {
      this.clouds.draw(this.renderer, this.camera);
      this.drawScene();
    };
    if (import.meta.env.MODE === 'test') this.timeGpu(draw);
    else draw();
    if (
      compiled &&
      (compiled.asked || (this.renderer.info.programs?.length ?? 0) > compiled.before)
    )
      console.debug(
        '[3d-programs]',
        (compiled.asked ? '' : 'unasked ') + (framed ? 'draw framed' : 'draw'),
        Math.round(compiled.ms),
        Math.round(performance.now() - compiled.start - compiled.ms),
        compiled.before,
        this.renderer.info.programs?.length ?? 0,
      );
    for (const dispose of this.retired.splice(0)) dispose();
    if (import.meta.env.MODE === 'test') {
      this.canvas.dataset.railPaint = cachedRail ? 'cached' : 'mesh';
      this.canvas.dataset.frames = String(Number(this.canvas.dataset.frames) + 1);
      this.canvas.dataset.triangles = String(this.renderer.info.render.triangles);
      this.canvas.dataset.drawCalls = String(this.renderer.info.render.calls);
    }
    if (this.uploads.length) this.uploadSome();
    this.frameWorkMs = performance.now() - renderStart - this.completionMs;
    if (afterSwap) {
      // TASK-523: the first frame to draw a new focus (its uploads and programs).
      this.canvas.dataset.afterSwapMs = (performance.now() - renderStart).toFixed(1);
      this.swappedAt = undefined;
    }
    if (import.meta.env.MODE === 'test') {
      performance.measure('cityflows:render3d', { start: renderStart, end: performance.now() });
      performance.clearMeasures('cityflows:render3d');
    }
    if (import.meta.env.MODE === 'test' && this.capture) {
      this.capture.images.push(this.canvas.toDataURL('image/png'));
      if (this.capture.images.length === 2) {
        this.capture.resolve(this.capture.images);
        this.capture = null;
      } else this.invalidate();
    }
    this.canvas.dataset.vehicles = String(this.vehicles.mesh.count);
  }

  /** Runs `draw` inside a GPU timer query and adds the finished queries' times to
   * `data-gpu-time` (total ms and frames, for a sampler to difference); frames the GPU flagged as
   * disjoint are left out. */
  private timeGpu(draw: () => void) {
    if (this.gpuTimer === undefined) {
      const gl = this.renderer.getContext() as WebGL2RenderingContext;
      const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
      this.gpuTimer = ext ? { gl, ext } : null;
    }
    const timer = this.gpuTimer;
    if (!timer) return draw();
    const { gl, ext } = timer;
    const query = gl.createQuery()!;
    gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
    try {
      draw();
    } finally {
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      this.gpuQueries.push(query);
    }
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean;
    while (this.gpuQueries.length) {
      const first = this.gpuQueries[0]!;
      if (!gl.getQueryParameter(first, gl.QUERY_RESULT_AVAILABLE)) break;
      if (!disjoint) {
        this.gpuTime.totalMs += (gl.getQueryParameter(first, gl.QUERY_RESULT) as number) / 1e6;
        this.gpuTime.frames++;
      }
      gl.deleteQuery(first);
      this.gpuQueries.shift();
    }
    this.canvas.dataset.gpuTime = JSON.stringify(this.gpuTime);
  }

  /** The scene draw: as it always was, unless a debug view changes it (TASK-400). Rendered view
   *  off leaves the canvas plain; a shading draws every material's debug variant; the wireframe
   *  goes over either, or alone. */
  private drawScene() {
    const debug = this.debug;
    const wire = !!debug?.overlays.wireframe;
    if (!debug || (debug.rendered && debug.shading === 'normal' && !wire)) {
      const v = this.visual;
      const effects: EffectsFrame = {
        blurStrength: v.blurStrength,
        focus: this.camera.position.distanceTo(this.controls.target),
        toneMapped: true,
      };
      // A drawn style draws the reflection in its own variants, inside its draw.
      const reflectWater = (draw?: (mirrored: PerspectiveCamera) => void) => {
        if (
          this.waterLook.scene &&
          this.reflection.update(
            this.renderer,
            this.scene,
            this.camera,
            this.waterLook.plane,
            this.reflectedView(),
            this.water?.levels,
            draw,
          ) === 'deferred'
        )
          this.invalidate();
        if (import.meta.env.MODE === 'test')
          this.canvas.dataset.waterReflections = String(this.reflection.draws);
      };
      if (this.framed || this.styles.style === 'standard') reflectWater();
      if (this.framed) this.styles.drawStandard(this.scene, effects, this.labels.group);
      else if (this.styles.style === 'standard') this.renderer.render(this.scene, this.camera);
      else
        this.styles.draw(
          this.scene,
          this.light,
          this.sun,
          this.styleParts(),
          // A drawn style keeps its own sky, haze and grade, unless it takes TASK-510's (the model
          // city); every one takes the focal blur.
          // The model city keeps a mild tilt-shift with the tone curve on (above Low).
          v.focalBlur || (looks[this.styles.style].frame.tiltShift && v.toneMapping !== 'off')
            ? {
                effects: {
                  ...effects,
                  blurStrength: v.focalBlur
                    ? v.blurStrength
                    : looks[this.styles.style].frame.tiltShift!,
                  toneMapped: !!looks[this.styles.style].frame.effects,
                },
                overlay: this.labels.group,
              }
            : undefined,
          () => reflectWater((mirrored) => this.styles.reflected(this.scene, mirrored)),
        );
      return;
    }
    const { renderer } = this;
    const passes = (this.debugPasses ??= new DebugPasses());
    const autoClear = renderer.autoClear;
    // The debug views draw as before the effects (TASK-400): no tone curve either.
    const toneMapping = renderer.toneMapping;
    renderer.toneMapping = NoToneMapping;
    renderer.info.autoReset = false;
    renderer.info.reset();
    renderer.autoClear = false;
    try {
      renderer.clear();
      const { shading } = debug;
      if (debug.rendered && shading === 'normal') renderer.render(this.scene, this.camera);
      else if (debug.rendered && shading !== 'normal') {
        // The elevation ramp spans the city's junctions, from 2 m below the lowest to 30 m above.
        const nodes = this.geometry?.heights.nodes ?? [];
        let low = Infinity;
        for (const z of nodes) low = Math.min(low, z);
        if (!Number.isFinite(low)) low = 0;
        let high = low;
        for (const z of nodes) high = Math.max(high, z);
        passes.uniforms.debugLow.value = low - 2;
        passes.uniforms.debugHigh.value = Math.max(high, low) + 30;
        passes.draw(renderer, this.scene, this.camera, shading);
      }
      if (wire) passes.draw(renderer, this.scene, this.camera, 'wireframe');
    } finally {
      renderer.toneMapping = toneMapping;
      renderer.autoClear = autoClear;
      renderer.info.autoReset = true;
    }
  }

  /** TASK-512: the water's look for this frame: reflective in Standard and in the drawn styles with
   * a water look of their own as the viewer sees them (the line style and the debug views keep the
   * flat water), reflecting the scene where the setting asks, mirrored in the level of the water
   * nearest the orbit target. The waves move by the clock, held still for a viewer who prefers
   * reduced motion, and in tests unless the view draws continuously, so pictures repeat. */
  private updateWater(plain: boolean, now: number) {
    const water = this.water,
      v = this.visual;
    // The drawn styles with a water look of their own draw it too, through their frame pass.
    const style = this.styles.style;
    const drawn = style !== 'standard' && !!looks[style].water && this.asSeen();
    // The far water takes the look whether or not the focus has water of its own.
    this.farReflective = (plain || drawn) && v.water === 'reflective';
    const reflective = !!water && this.farReflective;
    let visible = false,
      plane = this.waterLook.plane;
    const far = this.farWater;
    if (far) {
      if (this.farWeather !== this.weather) {
        setWaterWind(far.surface.geometry, waterWindOf(this.weather));
        this.farWeather = this.weather;
      }
      if (this.farReflective && !far.surface.visible && far.body.visible)
        this.compilePending = true;
      setReflective(far, this.farReflective);
    }
    if (water) {
      // TASK-511's weather sets the wind and rain the waves grow in.
      if (this.waterWeather !== this.weather) {
        setWaterWind(water.surface.geometry, waterWindOf(this.weather));
        this.waterWeather = this.weather;
      }
      const shown = water.surface.visible;
      setReflective(water, reflective);
      if (drawn && reflective && this.shore?.water !== water) {
        this.shore?.grid?.texture.dispose();
        const start = performance.now();
        const grid = shoreDistance(water.rings);
        this.shore = { water, grid };
        waterUniforms.waterShore.value = grid?.texture ?? null;
        waterUniforms.waterShoreRect.value.set(...(grid?.rect ?? [0, 0, 0, 0]));
        this.canvas.dataset.waterShoreMs = (performance.now() - start).toFixed(1);
      }
      if (water.surface.visible && !shown) this.compilePending = true;
      visible =
        water.surface.visible &&
        this.frustum
          .setFromProjectionMatrix(
            new Matrix4().multiplyMatrices(
              this.camera.projectionMatrix,
              this.camera.matrixWorldInverse,
            ),
          )
          .intersectsBox(water.surface.geometry.boundingBox!);
      if (visible)
        plane = nearestLevel(water.levels, this.controls.target.x, this.controls.target.z);
    }
    const clock =
      !this.reducedMotion?.matches && (import.meta.env.MODE !== 'test' || renderContinuously());
    waterUniforms.waterTime.value = clock ? now / 1000 : 0;
    this.waterFrameMs = now;
    const look = { reflective, scene: visible && v.waterScene, moving: visible && clock, plane };
    if (
      Object.entries(look).some(
        ([key, value]) => this.waterLook[key as keyof typeof look] !== value,
      )
    ) {
      this.waterLook = look;
      this.canvas.dataset.waterLook = JSON.stringify(look);
    }
    this.canvas.dataset.waterLook ??= JSON.stringify(look);
    if (!look.scene) this.reflection.off();
    if (import.meta.env.MODE === 'test')
      this.canvas.dataset.waterReflections = String(this.reflection.draws);
  }

  /** TASK-524: the water and snow lying on the city's surfaces this frame (wet-snow.ts). They move
   * toward the weather's in real time, and settle at once in a view that has just opened, for a
   * viewer who prefers reduced motion, and in tests unless the view draws continuously, so pictures
   * repeat. The code compiles into the weathered materials only while something lies, in a style
   * that draws it, as the viewer sees it. */
  private updateSurfaces(now: number) {
    const animate =
      !this.reducedMotion?.matches && (import.meta.env.MODE !== 'test' || renderContinuously());
    const target = surfaceTarget(this.weather);
    const s = (this.surfaces =
      this.surfaces && animate
        ? stepSurfaces(this.surfaces, this.weather, (now - this.surfaceMs) / 1000)
        : target);
    this.surfaceMs = now;
    const shown = this.visual.surfaceWeather && this.asSeen() && this.styles.style !== 'line';
    this.surfacesMoving = shown && !settled(s, target);
    const on = shown && anyWeather(s);
    const u = surfaceUniforms;
    u.surfWet.value = s.wet;
    u.surfPuddle.value = s.puddles;
    u.surfSnow.value = s.snow;
    u.surfTime.value = animate ? now / 1000 : 0;
    u.surfRain.value = this.weather.precipitation === 'rain' ? 1 : 0;
    u.poolReach.value = 1 + 2 * s.wet;
    if (on && (s.puddles > 0 || s.snow > 0) && this.geometry) {
      const drain = (this.drain ??= new DrainMap());
      const t = this.controls.target;
      // What it is drawn from is looked over every 2 s, as the materials are, not every frame.
      if (!this.drainFrom || now - this.drainFrom.ms > 2000) {
        const sources = this.drainSources();
        const version = Object.values(sources)
          .flat()
          .map((o) => o.id)
          .join();
        this.drainFrom = { sources, version, ms: now };
      }
      const { sources, version } = this.drainFrom;
      if (drain.update(this.renderer, { x: t.x, z: t.z }, sources, version)) this.invalidate();
      const [x, z, scale] = drain.box()!;
      const drawn = `${x},${z}`;
      if (this.canvas.dataset.drain !== drawn) this.canvas.dataset.drain = drawn;
      u.surfDrain.value = drain.texture;
      u.surfDrainBox.value.set(x, z, scale, 1);
    } else u.surfDrainBox.value.w = 0;
    if (on && s.snow > 0 && this.geometry && this.walk && this.city && this.source) {
      if (!this.snowBanks) {
        const start = performance.now();
        const { sidewalks, footways, steps } = this.walk;
        const terrain = this.geometry.heights.terrain;
        // Piles keep off what the vegetation keeps off, but a junction's surroundings.
        const clearance = vegetationClearance(this.city, this.source, true, 0);
        const clearanceMs = performance.now() - start;
        // Nor where the ground is opened: a rail cutting, a tunnel's mouth, a bank path's cut.
        const opened = (x: number, z: number) => {
          const p = { x, y: z };
          return !!this.rail?.inCutting(p) || !!this.tunnels?.open(p) || !!this.inBankCut?.(p);
        };
        const clear = (x: number, z: number) => clearance({ x, y: z }, 0, false) && !opened(x, z);
        this.snowBanks = new SnowPiles(
          pileGround(
            [sidewalks, footways, steps],
            this.drainSources().road,
            clear,
            (x, z) => terrain.groundAt(x, z),
            opened,
          ),
        );
        this.content.add(this.snowBanks.group);
        this.snowBanks.stats.startMs = performance.now() - start;
        this.snowBanks.stats.clearanceMs = clearanceMs;
      }
      this.snowBanks.group.visible = true;
      // The lamps' pools carry on over the banks (snow-banks.ts).
      const pools = this.night?.lampPools;
      this.snowBanks.setPools(
        this.street?.lampLights,
        (pools?.material as MeshBasicMaterial | undefined)?.userData.poolScale?.value ?? 1,
        pools,
      );
      const { built, pending } = this.snowBanks.update(this.camera.position);
      if (built || pending) {
        this.invalidate();
        const { piles, tiles, edges, startMs, clearanceMs, edgesMs, frameMs, buildMs } =
          this.snowBanks.stats;
        this.canvas.dataset.snowBanks = JSON.stringify({
          pieces: piles,
          tiles,
          edges,
          startMs: Math.round(startMs),
          clearanceMs: Math.round(clearanceMs),
          edgesMs: Math.round(edgesMs),
          frameMs: Math.round(frameMs),
          buildMs: Math.round(buildMs),
          pending,
        });
      }
    } else if (this.snowBanks) this.snowBanks.group.visible = false;
    if (on && s.snow > 0 && this.geometry && this.buildings?.visible) this.updateRoofSnow();
    else if (this.roofSnow) this.roofSnow.group.visible = false;
    // New materials (trees, a style's extras, parked cars' models) are looked over every 2 s.
    if (
      on !== this.surfacesOn ||
      (on && (this.compilePending || now - this.surfacesMarkedMs > 2000))
    ) {
      if (this.markSurfaces(on)) this.compilePending = true;
      this.surfacesOn = on;
      this.surfacesMarkedMs = now;
    }
    const state = JSON.stringify({
      on,
      wet: Math.round(s.wet * 100) / 100,
      puddles: Math.round(s.puddles * 100) / 100,
      snow: Math.round(s.snow * 100) / 100,
    });
    if (this.canvas.dataset.surfaces !== state) this.canvas.dataset.surfaces = state;
  }

  /** TASK-524: the snow on the roofs round the view (roof-snow.ts), on the roofs as the style shown
   * draws them: plain blocks without building details, the model city's guessed roofs and the
   * drawn styles' roof props. */
  private updateRoofSnow() {
    const geometry = this.geometry!;
    if (this.roofSnow?.roofs !== geometry.context.roofs) {
      this.roofSnow?.dispose();
      this.roofSnow = new RoofSnow(geometry.context.roofs);
      this.content.add(this.roofSnow.group);
    }
    const extras = styleExtras(this.styles.style) ? this.styleExtras : undefined;
    this.roofSnow.setLook({
      blocks: !this.buildingDetails,
      // The guessed roofs' reach round the extras' centre (updateStyleExtras).
      ...(extras?.guessed && {
        guessed: {
          centre: extras.centre,
          radiusM: 1500,
          region: this.roofRegion(),
          sun: this.roofSun(),
        },
      }),
      ...(extras && { plans: extras.roofs.plans }),
    });
    this.roofSnow.group.visible = true;
    const { built, pending } = this.roofSnow.update(this.camera.position);
    if (built || pending) {
      this.invalidate();
      const { roofs, tiles, triangles, indexMs, frameMs, roofMs, buildMs } = this.roofSnow.stats;
      this.canvas.dataset.roofSnow = JSON.stringify({
        roofs,
        tiles,
        triangles,
        indexMs: Math.round(indexMs),
        frameMs: Math.round(frameMs),
        roofMs: Math.round(roofMs),
        buildMs: Math.round(buildMs),
        pending,
      });
    }
  }

  /** What the drainage map is drawn from: the carriageway (and car parks), the buildings, the
   * walks. */
  private drainSources(): DrainSources {
    const surfaces = this.geometry?.surfaces;
    const road: Object3D[] = this.content.children.filter(
      (o) => (o as Mesh).isMesh && (o as Mesh).geometry === surfaces,
    );
    if (this.lotSurface) road.push(this.lotSurface);
    if (this.stripSurface) road.push(this.stripSurface);
    const building: Object3D[] = [];
    if (this.buildings) building.push(this.buildings);
    if (this.styleExtras?.guessed?.group) building.push(this.styleExtras.guessed.group);
    return { road, building, walk: Object.values(this.walk ?? {}) };
  }

  /** Gives the Lambert materials of the parts that weather (wet-snow.ts `surfaceKinds`, by the
   * drawn styles' elements; of the vehicles, only the parked) the weather's code, on or off, and
   * the lamp pools their reflections. Airside stays as it is. Returns whether a program changed. */
  private markSurfaces(on: boolean) {
    const parts = this.styleParts();
    const parked = this.parkedCars?.group;
    const airside = new Set<Object3D | undefined>([
      this.apron?.group,
      this.aircraft?.group,
      this.groundVehicles?.group,
      this.airfieldLights?.group,
    ]);
    const under = (o: Object3D, root: Object3D | undefined) => {
      for (let q: Object3D | null = o; q; q = q.parent) if (q === root) return true;
      return false;
    };
    let changed = false;
    this.scene.traverse((o) => {
      const mesh = o as Mesh;
      // The falls on terrain (drawn as markings) are water: they take no weather.
      if (!mesh.isMesh || !mesh.material || mesh.name === 'water falls') return;
      const element = elementOf(mesh, 'model', parts);
      // Besides the surfaces: the drawn styles' shrubs take snow as trees do, a tram's grass bed as
      // the ground, and the props (street furniture, stops, roof props, bus stops) on their tops.
      const kind = weatherKind(
        element,
        under(mesh, this.styleExtras?.plants.group)
          ? 'shrub'
          : mesh.name === 'tram-grass-bed'
            ? 'grass-bed'
            : under(mesh, this.styleExtras?.roofs.group) || under(mesh, this.busStops?.group)
              ? 'prop'
              : undefined,
      );
      if (!kind || (kind === 'vehicle' && !under(mesh, parked))) return;
      for (let q: Object3D | null = mesh; q; q = q.parent) if (airside.has(q)) return;
      for (const m of [mesh.material].flat())
        if (m instanceof MeshLambertMaterial && weatherMaterial(m, kind, on)) changed = true;
    });
    if (this.night)
      changed = setWeatherDefine(this.night.lampPools.material as MeshBasicMaterial, on) || changed;
    return changed;
  }

  /** TASK-512: what besides the camera changes the reflected picture. */
  private reflectedView() {
    return [
      this.lightKey,
      this.buildings?.visible,
      this.buildings?.geometry.id,
      this.water?.body.id,
      this.water?.body.visible,
      this.vegetation?.group.id,
      this.vegetation?.natural.visible,
      this.vegetation?.street.visible,
      this.styles.style,
      this.styleExtras?.group.id,
      this.styleExtras?.group.visible,
      this.footbridges?.visible,
      this.railVisible,
      this.belowGround,
    ].join();
  }

  /** TASK-510: whether Standard draws as the viewer sees it, with its effects; the drawn styles
   * keep their own sky and grade, and the debug views draw as before the effects. */
  /** TASK-510: Standard's sky dome and haze, as the view's settings have them (`render`; and before
   * a build's programs are requested, TASK-523). */
  private standardHaze() {
    const v = this.visual;
    const plain = this.plainStandard();
    const framed = plain && v.focalBlur;
    // The sky dome; with the dome off but a tone curve on, the flat background, so the curve reaches
    // the background as it reaches the haze that meets it.
    this.skyDome.mesh.visible = plain && (v.sky || v.toneMapping !== 'off');
    this.skyDome.dome = v.sky;
    const hazy = plain && v.haze;
    if (hazy !== !!this.scene.fog) this.compilePending = true;
    // The haze starts at the orbit target, so the subject stays clear.
    const focus = this.camera.position.distanceTo(this.controls.target);
    this.scene.fog = hazy
      ? hazeFog(this.scene.fog as Fog | null, focus, this.weather, !framed)
      : null;
    return { plain, framed, hazy, focus };
  }

  private plainStandard() {
    return this.styles.style === 'standard' && this.asSeen();
  }
  /** Whether the scene draws as the viewer sees it, not a debug view. */
  private asSeen() {
    const debug = this.debug;
    return !debug || (debug.rendered && debug.shading === 'normal' && !debug.overlays.wireframe);
  }

  /** TASK-400: the debug views' settings for this view (null: off). */
  setDebug(settings: DebugSettings | null, palette: DebugPalette | null) {
    const key = settings
      ? `${JSON.stringify(settings)}|${palette?.ramp.join()}|${palette?.ink.blue}`
      : '';
    if (key === this.debugKey) return;
    this.debugKey = key;
    this.debug = settings;
    if (palette)
      (this.debugPasses ??= new DebugPasses()).setColours(palette.ramp, palette.ink.blue);
    this.invalidate();
  }

  /** TASK-400: where the debug overlays sit on this view. */
  debugProjector() {
    return projector3D(
      this.camera,
      this.controls.target,
      this.canvas.clientWidth,
      this.canvas.clientHeight,
    );
  }

  /** TASK-400: the scene's surface heights, by `city`'s indices. */
  debugHeights(city: CompiledCity): DebugHeights {
    const geometry = this.geometry;
    if (!geometry) return flatHeights;
    const known = this.debugHeightsOf;
    if (known?.city === city && known.geometry === geometry) return known.heights;
    const heights = sceneHeights(city, geometry.heights);
    this.debugHeightsOf = { city, geometry, heights };
    return heights;
  }

  /** TASK-400 Detail ranges, with a key that changes when they do. */
  debugRanges() {
    const target = this.controls.target;
    const distance = this.camera.position.distanceTo(target);
    const items = detailRanges({
      content: this.content,
      sun: this.sun,
      target,
      cameraDistance: distance,
      treeDetailM,
      carModels: this.vehicleDetail.active
        ? { depthM: this.vehicleDetail.depthM, camera: this.camera.position }
        : null,
    });
    const key = [
      ...this.camera.matrixWorld.elements,
      this.sun.shadow.camera.right,
      this.content.children.length,
    ]
      .map((v) => v.toFixed(3))
      .join(',');
    return { items, key };
  }

  /** TASK-400: the last frame's draws (every debug pass) and the GPU's resident resources. */
  debugStats() {
    const { render, memory } = this.renderer.info;
    return {
      calls: render.calls,
      triangles: render.triangles,
      geometries: memory.geometries,
      textures: memory.textures,
    };
  }

  /** TASK-523: the bytes of every geometry in the scene (attributes and indices, each buffer once),
   * and the GPU's resident counts, for the region harness (`bench/region-perf.ts`). */
  memoryStats() {
    const buffers = new Set<ArrayBufferLike>();
    let bytes = 0;
    // TASK-523: the bytes by object (its name, else its parent's, else its type).
    const byObject: Record<string, number> = {};
    const count = (
      key: string,
      array: (ArrayLike<number> & { buffer: ArrayBufferLike; byteLength: number }) | null,
    ) => {
      // The far layer's arrays leave once uploaded (far.ts).
      if (!array || buffers.has(array.buffer)) return;
      buffers.add(array.buffer);
      bytes += array.byteLength;
      byObject[key] = (byObject[key] ?? 0) + array.byteLength;
    };
    const geometries = new Set<BufferGeometry>();
    this.scene.traverse((object) => {
      const geometry = (object as { geometry?: BufferGeometry }).geometry;
      if (!geometry?.isBufferGeometry || geometries.has(geometry)) return;
      geometries.add(geometry);
      const key = object.name || object.parent?.name || object.type;
      for (const attribute of Object.values(geometry.attributes))
        if ('array' in attribute) count(key, attribute.array);
      if (geometry.index) count(key, geometry.index.array);
    });
    const { memory } = this.renderer.info;
    return {
      geometryMB: bytes / 1e6,
      byObjectMB: Object.fromEntries(
        Object.entries(byObject)
          .sort((x, y) => y[1] - x[1])
          .slice(0, 30)
          .map(([key, b]) => [key, Math.round(b / 1e5) / 10]),
      ),
      sceneGeometries: geometries.size,
      geometries: memory.geometries,
      textures: memory.textures,
    };
  }

  setWalkLayers(sidewalks: boolean, footways: boolean) {
    if (this.walkVisibility.sidewalks !== sidewalks || this.walkVisibility.footways !== footways)
      this.invalidate();
    this.walkVisibility = { sidewalks, footways };
    if (this.walk) {
      this.walk.sidewalks.visible = sidewalks;
      this.walk.footways.visible = this.walk.steps.visible = footways;
      this.footbridges!.visible = footways;
    }
    this.canvas.dataset.sidewalks = String(sidewalks);
    this.canvas.dataset.footways = String(footways);
  }
  setRail(visible: boolean) {
    if (this.railVisible !== visible) {
      this.invalidate();
      this.trainTimeS = NaN;
    }
    this.railVisible = visible;
    this.applyLight();
    if (this.rail) this.rail.group.visible = visible;
    if (this.monorail) this.monorail.visible = visible;
    if (this.trains) this.trains.group.visible = visible;
    if (this.stations) this.stations.group.visible = visible;
    if (this.tramStops) this.tramStops.group.visible = visible;
    if (this.levelCrossings) this.levelCrossings.group.visible = visible;
    this.canvas.dataset.levelCrossings = JSON.stringify(
      visible && this.levelCrossings ? this.levelCrossings.counts : noLevelCrossings,
    );
    this.canvas.dataset.levelCrossingStates = JSON.stringify(
      visible ? Array.from(this.crossingStates ?? []) : [],
    );
    if (!visible) this.canvas.dataset.trains = this.canvas.dataset.trams = '0';
    this.setOverheadLines(this.overheadVisible);

    this.canvas.dataset.railTracks = String(visible ? (this.city?.rail?.tracks.length ?? 0) : 0);
    this.canvas.dataset.stationFurniture = JSON.stringify(
      visible && this.stations ? this.stations.furnitureCounts : noFurniture,
    );
    this.canvas.dataset.tramStops = JSON.stringify(
      visible && this.tramStops ? this.tramStops.counts : noTramStops,
    );
  }

  /** TASK-134: overhead lines, shown with Rail. */
  setOverheadLines(visible: boolean) {
    if (this.overheadVisible !== visible) this.invalidate();
    this.overheadVisible = visible;
    const shown = visible && this.railVisible;
    if (this.catenary) this.catenary.group.visible = shown;
    this.canvas.dataset.catenary =
      shown && this.catenary ? JSON.stringify(this.catenary.counts) : '';
  }

  /** The plumes for this frame: made while the shown style draws them over a place with emitters
   * and the structures show, gone otherwise. Their billows move on the wall clock while the
   * simulation plays (held under reduced motion, and in tests unless the view draws
   * continuously); true when a frame is wanted (Plumes.update). */
  private updatePlumes(now: number, playing: boolean) {
    const dtS = Math.min(0.1, Math.max(0, (now - this.plumeMs) / 1000));
    this.plumeMs = now;
    const style = this.styles.style;
    const shown =
      style !== 'standard' &&
      !!looks[style].extras?.plumes &&
      this.plumeEmitters.length > 0 &&
      !!this.structures?.group.visible &&
      !this.belowGround;
    if (!shown) {
      this.disposePlumes();
      return false;
    }
    if (!this.plumes) {
      const plumes = (this.plumes = new Plumes(this.plumeEmitters));
      this.styles.plumes = (depth) => {
        // Low: ribbons only.
        const texture = plumes.draw(
          this.renderer,
          this.camera,
          depth,
          currentPreset(this.visual) === 'low',
        );
        if (import.meta.env.MODE === 'test')
          this.canvas.dataset.plumesDrawn = JSON.stringify(plumes.drawn);
        return texture && { texture, sun: plumes.sun, sky: plumes.sky };
      };
    }
    this.plumes.setWeather(this.weather, foliageSeason(this.visual, this.lightOrigin), this.light);
    const running =
      playing &&
      !this.reducedMotion?.matches &&
      (import.meta.env.MODE !== 'test' || renderContinuously());
    return this.plumes.update(now, dtS, running, this.camera, this.canvas.clientHeight);
  }

  private disposePlumes() {
    if (!this.plumes) return;
    this.plumes.dispose();
    this.plumes = undefined;
    delete this.canvas.dataset.plumesDrawn;
    this.styles.plumes = null;
  }

  private disposeContent() {
    this.disposeStyleExtras();
    this.disposeCrops();
    this.rail?.paintCache.dispose();
    if (this.geometry && this.buildings) {
      const context = this.geometry.context;
      (this.buildings.geometry === context.buildings
        ? context.detailedBuildings
        : context.buildings
      ).dispose();
      context.palette.texture.dispose();
    }
    this.walk = undefined;
    this.drain?.reset();
    this.drainFrom = undefined;
    this.snowBanks?.dispose();
    this.snowBanks = undefined;
    this.roofSnow?.dispose();
    this.roofSnow = undefined;
    if (this.terrainGround) {
      const { opaque, transparent } = this.terrainGround;
      (this.surroundings?.geometry === opaque ? transparent : opaque).dispose();
    }
    this.terrainGround = undefined;
    this.parkedCars?.destroy();
    this.parkedCars = undefined;
    this.allotments = undefined;
    this.turbines = undefined;
    this.solar?.field?.dispose();
    this.solar = undefined;
    this.structures = undefined;
    this.disposePlumes();
    this.plumeEmitters = [];
    this.landforms = undefined;
    this.far?.lamps.dispose();
    disposeObject(this.content);
    this.content.clear();
    this.far = undefined;
    this.focused = [];
    this.focusedDetails = [];
    this.water = undefined;
    this.farWater = undefined;
  }
  /** TASK-523: everything a city's build made, its GPU buffers freed and every reference
   * dropped, so the fields are as they were before the first build (a disposed geometry keeps
   * its arrays while referenced): the next build starts on an empty scene, never beside the old
   * one. The tiles (`basemap`), the settings and the run's state (parking counts, weather) stay. */
  /** TASK-523: in 2D, the caches a refocus rebuilds a part at a time (the vegetation clearance,
   * the place areas): the 3D view keeps its scene for a quick return, not these. */
  releaseRefocusCaches() {
    this.clearance = undefined;
    this.placedFor = undefined;
    if (this.renderedSource) forgetPlaceAreas(this.renderedSource);
  }

  private releaseCity() {
    this.completion = undefined;
    this.disposeContent();
    // All of it, what a disposal defers to the next frame (`disposeLater`) too.
    while (this.retired.length) for (const dispose of this.retired.splice(0)) dispose();
    this.crowns?.dispose();
    this.crowns = undefined;
    this.vegetation = undefined;
    this.treeLook = '';
    this.trees = undefined;
    this.shore?.grid?.texture.dispose();
    this.shore = undefined;
    this.labels.clear();
    this.shadowView = '';
    // What the focus builds under way had made, which never joined the scene.
    for (const job of [this.nearJob, this.wholeJob]) if (job) disposeFocusParts(job.made);
    this.nearJob = this.wholeJob = undefined;
    this.placedFor = undefined;
    this.completionStage = undefined;
    this.aims = [];
    this.swappedAt = undefined;
    this.city = undefined;
    this.renderedSource = undefined;
    // TASK-523 (tiles): the pools' geometry went with the meshes that drew it.
    this.dropTiles();
    this.piers = undefined;
    this.waterFocus = undefined;
    this.focus = undefined;
    this.geometry = undefined;
    this.rail = undefined;
    this.tunnels = undefined;
    this.trackDetail = undefined;
    this.catenary = undefined;
    this.trains = undefined;
    this.stations = undefined;
    this.tramStops = undefined;
    this.levelCrossings = undefined;
    this.crossingStates = undefined;
    this.busStops = undefined;
    this.aircraft = undefined;
    this.groundVehicles = undefined;
    this.apron = undefined;
    this.airfieldLights = undefined;
    this.parking = undefined;
    this.platformPools = [];
    this.walkSignals = undefined;
    this.footbridges = undefined;
    this.inBankCut = undefined;
    this.bankCuts = false;
    this.opensGround = false;
    this.lotSurface = undefined;
    this.stripSurface = undefined;
    this.parkingStalls = undefined;
    this.ground = undefined;
    this.buildings = undefined;
    this.surroundings = undefined;
    this.lamps = undefined;
    this.night = undefined;
    this.paint = [];
    this.street = undefined;
    this.streetCounts = undefined;
    this.treeCounts = undefined;
    this.furniture = [];
    this.signalPosts = [];
    this.clearance = undefined;
    this.density = undefined;
    this.lightGrid = undefined;
    this.lightGridBuild = undefined;
    this.signalCity = null;
    this.signalStates = undefined;
    this.signalCount = 0;
  }

  /** The GPU the browser draws with, as WebGL names it; null where it does not say. */
  gpuName() {
    const gl = this.renderer.getContext();
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : null;
  }

  destroy() {
    this.canvas.removeEventListener('webglcontextrestored', this.restoreContext);
    this.observer.disconnect();
    this.controls.dispose();
    this.basemap?.destroy();
    this.disposeContent();
    // All of it, what a disposal defers to the next frame (`disposeLater`) too.
    while (this.retired.length) for (const dispose of this.retired.splice(0)) dispose();
    this.vehicles.destroy();
    this.walkers.destroy();
    this.labels.destroy();
    this.overlays.destroy();
    this.styles.dispose();
    this.skyDome.dispose();
    this.reflection.dispose();
    this.shore?.grid?.texture.dispose();
    this.clouds.dispose();
    this.precipitation.dispose();
    this.selection.geometry.dispose();
    this.selection.material.dispose();
    this.debugPasses?.dispose();
    this.sun.shadow.dispose();
    this.drain?.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
