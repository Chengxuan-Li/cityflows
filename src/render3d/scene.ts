import { allotmentLayouts, withAllotmentAreas } from '../render/allotments';
import { buildAllotments, type AllotmentMeshes } from './allotments';
import { buildStructures, type StructureMeshes } from './structures';
import { plumeEmitters, Plumes, type Emitter } from './plumes';
import { withoutStructureOutlines } from '../render/structures';
import { buildLandforms, type LandformMeshes } from './landforms';
import { withRoundaboutIslands } from '../render/islands';
import { cityMarkingTheme } from '../schema/marking-theme';
import {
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
  Raycaster,
  Scene,
  ShaderMaterial,
  Shape,
  ShapeGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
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
  defaultLayers,
  type CityGeometry,
  type Pick,
  type ParkedCarsSnapshot,
} from '../render/types';
import type { PresentationSnapshot } from '../render/vehicle-pose';
import { Basemap3D } from './basemap';
import {
  buildGeometry,
  buildGeometryParts,
  buildMapContext,
  buildPlaces,
  type BuiltAhead,
} from './geometry';
import { pickLane3D, pickVehicle3D, vehicleScreenPoint } from './picking';
import { signalMountM, signalRotationY } from './signals';
import { buildBeacons, paintUniforms, thinPaint } from './markings';
import { buildingMaterial, groundMaterial, setBuildingLights } from './context';
import {
  waterParts,
  nearestLevel,
  setReflective,
  shoreDistance,
  skipWater,
  type Water,
  banksWithin,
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
import { buildVegetation, surfaceTexture, treeDetailM, type TreeLook } from './vegetation';
import { treeCap, vegetationClearance, type placeTrees, type Tree } from '../render/vegetation';
import { placeDetailsParts, type placeStreet } from '../render/street';
import { streetParts, type buildStreet } from './street';
import { Vehicles3D } from './vehicles';
import { vehicleRegion } from './vehicle-models';
import { buildWalkSignals, Walkers3D } from './walkers';
import { clipGround, groundMeshParts, openGround } from './terrain';
import { lotGeometry } from './stalls';
import { stripGeometry } from './strips';
import { VehicleDetailView, vehicleShadowLayer } from './vehicle-detail';
import { blendBands, buildTerrainGround, terrainGroundParts } from './context';
import { Parking3D } from './parking';
import { ParkedCars3D } from './parked-cars';
import { groundTier, setGroundTier } from './ground-depth';
import { buildWalkParts } from './walk';
import { footbridgeParts } from './footbridges';
import { buildMonorail } from './monorail';
import { pickRail3D, railParts, type buildRail } from './rail';
import { markTrench, skipTrench, tunnelParts, type buildTunnels } from './tunnels';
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
import { trainTimetable } from '../network/trains';
import { plannedTrains, railTimetable } from '../network/trams';
import { paintedCity } from '../render/road-paint';
import { Labels3D, loadLabelAtlas } from './labels';
import { boundaryLine } from './boundary';
import { Overlays3D } from './overlays';

/** A callout's flight: its length, and the zoom it ends at least at (pixels per metre). */
const flightMs = 900;
const flightZoom = 1.2;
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
import { guessedRoofParts, type guessedRoofs } from './guessed-roofs';
import { roofRegion } from './roof-finish';
import { grassPalette, setGrass } from './grass';
import { groundCoverParts, groveDensity, modelShrub, type groundCover } from './ground-cover';
import { groveParts, grovesIn, type PlantFrame } from './groves';
import { buildWaterPlants, waterPlantParts } from './water-plants';
import { slopeTrees } from './slopes';
import { builtDensity, type BuiltDensity } from './built-density';
import { lightGrid, type LightGrid } from './light-grid';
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
import { rooftopProps } from './rooftops';
import { worksBuildings } from './water-barriers';
import { buildingBase } from './footing';
import { balconies, balconyRadiusM } from './balconies';
import { garageDoorRadiusM, garageDoors, withUnlabelledGarages } from './garage-doors';
import { asMapped } from './mapped-source';
import { themeExtras, themeRadiusM } from './themes/extras';
import { greeneryParts, type greenery } from './greenery';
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

/** Frees the meshes under an object, their materials with them; TASK-548: lines too (the overhead wires):
 * their geometry and material outlived every build. */
function disposeMeshes(root: Object3D) {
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

export class Scene3D {
  private readonly scene = new Scene();
  private readonly demand = new FrameDemand();
  readonly invalidate = this.demand.invalidate;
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
  private followed: number | null = null;
  private followFrom: Vector3 | null = null;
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
  /** Off, the rails carry no trains: the town of src/earth/scene has no timetable to keep. */
  trainsRun = true;
  /** The ground that greenery and the banks of water stand on; absent, all. */
  standsWithin: { min: Vec2; max: Vec2 } | undefined;
  /** Off, the style's extras (roof props, groves and the like) stay where they were built when the view
   * moves on: a town of src/earth/scene is small enough to have them all. */
  extrasFollow = true;
  /** The programs of a precompiled build are asked for one part of the city at a time. */
  byPart = false;
  /** What a tree's kit and tone are picked by (vegetation.ts); absent, its place in the city. */
  treePlace: TreeLook['placeOf'];
  /** What the groves are laid out in (groves.ts); absent, the city's own frame. */
  plantFrame: PlantFrame | undefined;
  private selectedTrain: string | null = null;
  private railSelection: string | undefined;
  private source: CityGeometry | undefined;
  private geometry: ReturnType<typeof buildGeometry> | undefined;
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
  private water: Water | undefined;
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
  /** How built up the ground is, for the model city's lawns, and the features it came from. */
  private density: { features: unknown; built: BuiltDensity | undefined } | undefined;
  /** The model city's light grid (light-grid.ts), from the street lamps and the built density. */
  private lightGrid: { lamps: unknown; built: unknown; grid: LightGrid | undefined } | undefined;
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
  /** TASK-512: the scene the water reflects, and whether the water is reflective, reflects the
   * scene and shows its moving waves, as the last frame drew it. */
  private readonly reflection = new WaterReflection();
  private waterLook = { reflective: false, scene: false, moving: false, plane: 0 };
  /** The drawn styles' water: metres to the bank, made when their reflective water first shows. */
  private shore: { water: Water; grid: ReturnType<typeof shoreDistance> } | undefined;
  private waterFrameMs = 0;
  /** Crop plants near the target (crops.ts), in every style; the next set while it is built. */
  private crops: (Crops & { centre: Vec2; key: unknown[] }) | undefined;
  private cropBuild:
    | { steps: Steps<Crops>; centre: Vec2; key: unknown[]; built?: Crops; ready?: boolean }
    | undefined;
  /** What is drawn beside the city by whoever holds the scene (the globe preview, src/earth): each mesh
   * says what it is drawn as in `userData.element`. Empty in the app. */
  readonly outside = new Group();
  /** Called after each frame that was drawn, while its picture is still the renderer's: the globe's page
   * lets its map be seen through it. None in the app. */
  onDrawn: ((renderer: WebGLRenderer, camera: PerspectiveCamera) => void) | undefined;
  private readonly frustum = new Frustum();
  /** TASK-512: where the bridge piers stand, for their feet in the lowered water. */
  /** A drawn style's roof props, signs and greenery, around `centre` in `season`. */
  private styleExtras:
    | {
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
        cover: (ReturnType<typeof groundCover> & { centre: Vec2 }) | undefined;
        /** The model city's groves: their trees and puffy crowns (groves.ts). */
        groves:
          | { vegetation: ReturnType<typeof buildVegetation>; crowns: CrownTwins; count: number }
          | undefined;
        /** The model city's lily pads, reeds and willows (water-plants.ts). */
        waterPlants: ReturnType<typeof buildWaterPlants> | undefined;
        centre: Vec2;
        season: string;
        style: DrawnMapStyle;
        /** The tree look the groves were built in. */
        treeLook: string;
      }
    | undefined;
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
      this.outside,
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
      this.labels.setInteracting(true);
    });
    this.controls.addEventListener('end', () => this.labels.setInteracting(false));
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
    for (const part of this.buildCity(city, source, terrainEnabled)) void part;
  }

  /** TASK-529: `setCity` a part at a time. It yields the name of each part in `cityParts` as that
   * part begins, and nothing (`undefined`) within a long part; the city is drawn once it is done,
   * so the caller can spread the build over frames and the page stays responsive. Nothing else
   * may be asked of the view between its yields. `precompile`: it ends once the GPU has compiled
   * the new programs, in parallel (`compileAsync`), and the first frame does not wait for them.
   * `ahead`: what of it a worker built already. */
  *buildCity(
    city: CompiledCity,
    source: CityGeometry,
    terrainEnabled = this.terrainEnabled,
    precompile = false,
    ahead?: BuiltAhead,
  ): Generator<string | undefined> {
    city = paintedCity(city);
    // TASK-555: garages the map leaves unlabelled are drawn as garages (garage-doors.ts).
    source = withUnlabelledGarages(source);
    this.terrainEnabled = terrainEnabled;
    if (
      this.city === city &&
      this.source === source &&
      this.renderedTerrain === this.terrainEnabled &&
      this.builtPalette === this.palette
    )
      return;
    this.invalidate();
    const start = performance.now();
    this.shadowView = '';
    this.disposeContent();
    if (this.city !== city) {
      this.vehicles.clear();
      this.walkers.mesh.count = 0;
      this.parkedSnapshot = null;
    }
    this.city = city;
    const renderedSource = withPlatformRoofs(
      withRoundaboutIslands(this.terrainEnabled ? source : { ...source, terrain: undefined }),
    );
    this.builtPalette = this.palette;
    yield cityParts[0]!;
    const geometry = (this.geometry = yield* buildGeometryParts(
      city,
      renderedSource,
      Boolean(renderedSource.terrain),
      this.palette,
      ahead,
    ));
    yield cityParts[1]!;
    const terrain = geometry.heights.terrain;
    let platformPools: LightPoint[] = [];
    this.rail = yield* railParts(city, renderedSource, geometry.heights);
    // On terrain the ground made below (and its tiles) leaves the rail cuttings open.
    openGround(terrain, this.rail.openedGround);
    this.earthworks = undefined;
    yield;
    this.paintEarthworks(renderedSource);
    yield;
    this.tunnels = yield* tunnelParts(city, geometry.heights, this.rail.heights);
    yield;
    const cutting = this.rail.group.getObjectByName('rail cutting footprint');
    if (cutting) markTrench(cutting as Mesh);
    const opensGround = this.tunnels.opensGround || this.rail.opensGround;
    this.content.add(this.tunnels.group);
    this.canvas.dataset.tunnels = JSON.stringify(this.tunnels.counts);
    const rise = this.rail.heights ? trackRise(city, this.rail.heights) : undefined;
    this.trackDetail = rise && new TrackDetail3D(city, geometry.heights, this.rail.heights!, rise);
    if (this.trackDetail) {
      this.rail.group.add(this.trackDetail.group, this.trackDetail.samples);
      fadePaint(this.rail.paint.material, this.trackDetail.radius);
    }
    yield cityParts[2]!;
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
      const furniture = placeStationFurniture(
        city,
        renderedSource,
        platformSlabs(city.rail, this.rail.heights!, rise!),
      );
      this.stations = new Stations3D(furniture, city.rail, table, geometry.heights);
      this.content.add(this.stations.group);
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
      platformPools = this.stations.platforms.lights(city, tramStops);
      this.levelCrossings = new LevelCrossings3D(
        city.rail.facilities ?? [],
        geometry.heights,
        city.rail,
      );
      this.content.add(this.levelCrossings.group);
    } else this.trains = this.stations = this.tramStops = this.levelCrossings = undefined;
    yield cityParts[3]!;
    this.busStops = city.transit
      ? new BusStops3D(placeBusStops(city, source), city, geometry.heights)
      : undefined;
    if (this.busStops) this.content.add(this.busStops.group);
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
    yield cityParts[4]!;
    this.content.add(this.rail.group);
    yield;
    this.catenary = buildCatenary(city, geometry.heights, this.rail.heights, rise);
    this.catenary.setBelowGround(this.belowGround);
    this.content.add(this.catenary.group);
    yield;
    this.power = buildPower(renderedSource.context?.features ?? [], (x, y) =>
      terrain.groundAt(x, y),
    );
    if (this.power) this.content.add(this.power.group);
    this.canvas.dataset.power = this.power ? JSON.stringify(this.power.counts) : '';
    this.setRail(this.railVisible);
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
    const region = vehicleRegion(source);
    this.vehicles.setRegion(region);
    this.parkedCars = new ParkedCars3D(city, geometry.heights, this.vehicles.models, region);
    this.parkedCars.group.visible = this.parkedVisible;
    this.parkedCars.setStyle(this.getView().zoom, this.colourByClass);
    this.parkedCars.setSnapshot(this.parkedSnapshot);
    this.content.add(this.parkedCars.group);
    this.updateParkedDataset();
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
    yield cityParts[5]!;
    const add = (shape: BufferGeometry, color: number, shadow = true) => {
      const mesh = new Mesh(shape, new MeshLambertMaterial({ color, side: DoubleSide }));
      mesh.receiveShadow = true;
      mesh.castShadow = shadow;
      this.content.add(mesh);
      return mesh;
    };
    // Large airfields share the same opaque asphalt texture across road surfaces. Drawing
    // an untextured copy underneath repeats the entire road and its shadow pass.
    if (!city.airside) add(geometry.surfaces, style.asphalt, !terrain.grid);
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
      this.content.add(caster);
    }
    const asphalt = add(geometry.surfaces, style.asphalt, !terrain.grid);
    const walk = yield* buildWalkParts(city, renderedSource, geometry.heights, this.tunnels.rings);
    this.walk = {
      sidewalks: add(walk.sidewalks, this.palette.walk.sidewalk, false),
      footways: add(walk.footways, this.palette.walk.footway, false),
      steps: add(walk.steps, this.palette.walk.steps, false),
    };
    yield;
    const footbridges = yield* footbridgeParts(city, renderedSource, geometry.heights);
    this.footbridges = footbridges.group;
    this.bankCuts = footbridges.opensGround;
    this.inBankCut = footbridges.inCut;
    this.content.add(footbridges.group);
    this.canvas.dataset.footbridges = JSON.stringify(footbridges.counts);
    yield;
    const monorail = buildMonorail(city, renderedSource, geometry.heights, this.rail.heights);
    this.monorail = monorail?.group;
    if (monorail) {
      monorail.group.visible = this.railVisible;
      this.content.add(monorail.group);
      this.canvas.dataset.monorail = JSON.stringify(monorail.counts);
    } else delete this.canvas.dataset.monorail;
    this.setWalkLayers(this.walkVisibility.sidewalks, this.walkVisibility.footways);
    asphalt.material.map = surfaceTexture('asphalt');
    yield cityParts[6]!;
    const placementStart = performance.now();
    // From the map's own source, as the 2D view places them: placed once for both (TASK-198).
    const details = yield* placeDetailsParts(city, asMapped(source));
    const placed = details.trees;
    this.canvas.dataset.treeCap = String(placed.capped);
    // TASK-509: none in a rail cutting, where the ground is open; none reaching a track bed.
    const clear = this.vegetationClear();
    yield;
    const kept = placed.trees.filter((t) =>
      clear(t.pos, t.crownM / 2, t.source === 'osm' || t.source === 'row'),
    );
    // Wooded banks on the terrain's steep open ground (slopes.ts), within what the placement
    // leaves of the tree cap; none on flat ground.
    const generated = placed.trees.length - placed.counts.osm;
    const banks = slopeTrees(
      terrain,
      renderedSource.context?.features ?? [],
      clear,
      kept,
      Math.max(0, treeCap - generated),
    );
    yield;
    this.canvas.dataset.treePlacementMs = String(performance.now() - placementStart);
    this.treeCounts = { ...placed.counts, wood: placed.counts.wood + banks.length };
    this.canvas.dataset.treeCounts = JSON.stringify(this.treeCounts);
    this.trees = {
      trees: kept.concat(banks),
      groundAt: (p) => terrain.groundAt(p.x, p.y),
    };
    this.treeLook = '';
    this.buildTrees();
    yield;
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
    this.structures = buildStructures(renderedSource.context?.features ?? [], terrain);
    this.canvas.dataset.structures = JSON.stringify(this.structures?.counts ?? {});
    if (this.structures) this.content.add(this.structures.group);
    this.plumeEmitters = this.structures
      ? plumeEmitters(this.structures.instances, renderedSource.context?.features ?? [], (x, y) =>
          terrain.groundAt(x, y),
        )
      : [];
    this.canvas.dataset.plumes =
      import.meta.env.MODE === 'test'
        ? JSON.stringify(this.plumeEmitters.map((e) => [e.kind, e.x, e.z, e.top].map(String)))
        : String(this.plumeEmitters.length);
    this.landforms = buildLandforms(renderedSource.context?.features ?? [], terrain, this.palette);
    if (this.landforms) {
      this.landforms.group.visible = this.surroundingsVisible;
      this.content.add(this.landforms.group);
    }
    this.canvas.dataset.landforms = JSON.stringify(this.landforms?.counts ?? {});
    yield cityParts[7]!;
    const streetStart = performance.now();
    const furniture = details.street;
    this.streetCounts = furniture.counts;
    this.canvas.dataset.streetCounts = JSON.stringify(furniture.counts);
    this.canvas.dataset.streetPlacementMs = String(performance.now() - streetStart);
    this.street = yield* streetParts(furniture, city, geometry.heights);
    yield;
    this.street.signs.add(buildBeacons(city, renderedSource, geometry.heights));
    this.content.add(this.street.group);
    this.night = {
      lampPools: buildPools(this.street.lampLights.map((l) => l.pool)),
      lampHalos: buildHalos(this.street.lampLights.map((l) => l.halo)),
      platformPools: buildPools(platformPools),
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
    this.content.add(...Object.values(this.night));
    // The drawn styles' water draws the street lamps out into streaks after dark.
    reflectInStyles(this.street.heads, this.night.lampHalos);
    this.canvas.dataset.nightLights = JSON.stringify(
      Object.fromEntries(Object.entries(this.night).map(([key, mesh]) => [key, mesh.count])),
    );
    yield cityParts[8]!;
    reflect(add(geometry.slabs, 0x899b99));
    const paint = add(geometry.markings, 0xffffff, false);
    paint.material.vertexColors = true;
    thinPaint(paint.material);
    this.paint = [
      paint,
      add(geometry.crossings, markingThemes[cityMarkingTheme(source)].colors.stop, false),
    ];
    yield;
    const lots = lotGeometry(city, renderedSource, terrain);
    this.lotSurface = add(lots.surface, this.palette.context.parking, false);
    if (opensGround) skipTrench(this.lotSurface.material);
    const strips = stripGeometry(city, renderedSource, geometry.heights);
    this.stripSurface = add(strips.surface, style.context.parking, false);
    add(strips.paint, style.stall, false);
    this.parkingStalls = add(lots.paint, style.stall, false);
    this.parkingStalls.visible = this.parkingStallsVisible;
    this.canvas.dataset.parkingStalls = String(
      this.parkingStallsVisible
        ? (city.lots?.reduce((sum, lot) => sum + lot.stallCount, 0) ?? 0)
        : 0,
    );
    const places = add(geometry.places, 0xffffff, false);
    places.material.vertexColors = true;
    places.name = 'places';
    if (opensGround) skipTrench(places.material);
    places.visible = this.placesVisible;
    for (const { kind, geometry: shape } of geometry.airside ?? []) {
      const airside = add(shape, 0xffffff, false);
      airside.material.vertexColors = true;
      setGroundTier(airside.material, groundTier[kind]);
    }
    this.buildings = add(
      this.buildingDetails ? geometry.context.detailedBuildings : geometry.context.buildings,
      0xffffff,
    );
    this.buildings.material.dispose();
    this.buildings.material = buildingMaterial(this.palette.buildings.window);
    this.buildings.material.side = DoubleSide;
    this.canvas.dataset.contextBuildMs = geometry.context.buildMs.toFixed(1);
    this.canvas.dataset.buildingTriangles = JSON.stringify(geometry.context.buildingTriangles);
    this.canvas.dataset.roofStats = JSON.stringify(geometry.context.roofStats);
    this.canvas.dataset.buildingDetails = String(this.buildingDetails);
    this.surroundings = add(geometry.context.ground, 0xffffff, false);
    this.surroundings.material.vertexColors = true;
    this.surroundings.material.dispose();
    this.surroundings.material = groundMaterial();
    // Broad terrain first, then water/green and lines, in one ordered mesh.
    // It cannot write depth against itself where context areas overlap.
    this.surroundings.material.depthWrite = false;
    // Tiles are transparent too: keep terrain after them even at full opacity.
    this.surroundings.material.transparent = true;
    this.surroundings.renderOrder = 3;
    this.setSurroundings(this.surroundingsVisible, this.buildingsVisible);
    yield cityParts[9]!;
    const transform = new Object3D();
    setGroundTier(places.material, groundTier.places);
    const piers = new InstancedMesh(
      new BoxGeometry(1.2, 1, 1.2),
      new MeshLambertMaterial({ color: PIER_COLOUR }),
      geometry.piers.length,
    );
    geometry.piers.forEach((pier, i) => {
      transform.position.set(pier.x, pier.base + pier.height / 2, pier.y);
      transform.scale.set(1, pier.height, 1);
      transform.updateMatrix();
      piers.setMatrixAt(i, transform.matrix);
    });
    piers.castShadow = piers.receiveShadow = true;
    this.content.add(piers);
    // TASK-512: bridges, their piers and the buildings show in the water.
    reflect(
      piers,
      this.buildings,
      this.footbridges,
      this.rail?.group.getObjectByName('rail-structures'),
    );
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
    this.content.add(poles, arms, boxes, this.lamps);
    this.walkSignals = buildWalkSignals(city, geometry.heights);
    this.content.add(this.walkSignals.group);
    yield cityParts[10]!;
    geometry.surfaces.computeBoundingBox();
    const box = geometry.surfaces.boundingBox!;
    if (box.isEmpty()) {
      box.min.set(-50, 0, -50);
      box.max.set(50, 0, 50);
    }
    const width = Math.max(100, box.max.x - box.min.x + 500),
      depth = Math.max(100, box.max.z - box.min.z + 500);
    const grid = renderedSource.terrain;
    const within = grid && this.standsWithin;
    // The grid's line nearest the edge of what stands here: round it another ground goes on.
    const line = (v: number, origin: number) =>
      origin + Math.round((v - origin) / grid!.cellM) * grid!.cellM;
    const bounds = within
      ? {
          minX: line(within.min.x, grid.originM.x),
          minY: line(within.min.y, grid.originM.y),
          maxX: line(within.max.x, grid.originM.x),
          maxY: line(within.max.y, grid.originM.y),
        }
      : {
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
    this.ground = new Mesh(
      renderedSource.terrain
        ? ring
          ? clipGround(yield* groundMeshParts(terrain, bounds, -0.04), ring)
          : yield* groundMeshParts(terrain, bounds, -0.04)
        : ring
          ? new ShapeGeometry(new Shape(ring.map(({ x, y }) => new Vector2(x, -y))))
          : new PlaneGeometry(width, depth),
      new MeshLambertMaterial({ color: this.palette.background }),
    );
    this.ground.renderOrder = 2;
    setGroundTier(this.ground.material, groundTier.base);
    // TASK-488: water below the land behind its banks; on terrain it follows the ground.
    yield;
    this.water = yield* this.waterParts(renderedSource, this.palette);
    yield;
    this.applyWater();
    if (!renderedSource.terrain) {
      this.ground.rotation.x = -Math.PI / 2;
      if (ring) this.ground.position.set(0, -0.04, 0);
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
      yield;
      this.terrainGround = yield* terrainGroundParts(
        surface,
        withAllotmentAreas(islands.context?.features ?? [], islands),
        this.palette,
      );
      surface.dispose();
      this.surroundings.geometry.dispose();
      this.surroundings.material.forceSinglePass = true;
      blendBands(this.surroundings.material);
      this.updateTerrainBackdrop();
    }
    yield cityParts[11]!;
    this.setBelowGround(this.belowGround);
    yield* this.labels.cityParts(city, source, geometry.heights);
    this.raisePlatformLabels(city);
    yield;
    this.overlays.setCity(city, source, geometry.heights);
    yield;
    this.updateOverlayDataset();
    this.updateLabelDataset();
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
    this.furniture = [];
    for (const group of [this.street.group, this.walkSignals.group])
      group.traverse((object) => {
        if (object instanceof Mesh && object.castShadow) this.furniture.push(object);
      });
    this.furniture.push(poles, arms, boxes);
    this.applyCasters();
    this.lightKey = '';
    this.applyLight();
    this.compilePending = true;
    if (!precompile) return;
    let compiled = false;
    const done = () => (compiled = true);
    // The style's extras (built at the first frame otherwise) are part of what it draws.
    if (styleExtras(this.styles.selected))
      yield* this.styleExtrasParts(styleExtras(this.styles.style));
    yield;
    if (this.byPart) {
      if (this.styles.selected !== 'standard') this.styles.compileGrade();
      for (const part of [...this.content.children]) {
        void this.styles.prepare(part, this.scene, this.styles.selected, this.styleParts());
        yield;
      }
    }
    this.styles.compileAsync(this.scene, this.styleParts()).then(done, done);
    while (!compiled) yield;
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
      ...(this.treePlace && { placeOf: this.treePlace }),
    };
  }

  /** Where no vegetation grows in 3D (render/vegetation.ts, with the track beds), for the trees
   * and the style extras; and none in a rail cutting (TASK-509). Built once per city. */
  private vegetationClear() {
    const { city, source } = this;
    if (!city || !source) return () => true;
    if (this.clearance?.city !== city || this.clearance.source !== source)
      this.clearance = { city, source, clear: vegetationClearance(city, source, true) };
    const clear = this.clearance.clear;
    const within = this.standsWithin;
    const planted = (p: Vec2) =>
      !within ||
      (p.x > within.min.x && p.x < within.max.x && p.y > within.min.y && p.y < within.max.y);
    return (p: Vec2, radius: number, mapped = false) =>
      planted(p) && clear(p, radius, mapped) && !this.rail?.inCutting(p) && !this.tunnels?.open(p);
  }

  /** TASK-341: the trees in the settings' look, rebuilt only when it changes. */
  private buildTrees() {
    if (!this.trees) return;
    const look = this.currentTreeLook();
    const key = JSON.stringify({ ...look, castShadow: undefined });
    if (key === this.treeLook) return;
    this.treeLook = key;
    this.invalidate();
    this.shadowView = '';
    const visible = this.vegetation && {
      natural: this.vegetation.natural.visible,
      street: this.vegetation.street.visible,
    };
    this.crowns?.dispose();
    this.crowns = undefined;
    if (this.vegetation) {
      this.vegetation.group.traverse((object) => {
        if (object instanceof InstancedMesh) {
          object.geometry.dispose();
          (object.material as MeshLambertMaterial).dispose();
          object.dispose();
        }
      });
      this.vegetation.group.removeFromParent();
    }
    this.vegetation = buildVegetation(this.trees.trees, this.trees.groundAt, look);
    if (visible) {
      this.vegetation.natural.visible = visible.natural;
      this.vegetation.street.visible = visible.street;
    }
    this.content.add(this.vegetation.group);
    this.crowns = crownTwins(this.vegetation.group, look.season === 'winter');
    // TASK-512: the trees show in the water too.
    reflect(this.vegetation.group);
    this.canvas.dataset.treeKits = JSON.stringify(this.vegetation.counts);
    this.canvas.dataset.treeLook = JSON.stringify({ season: look.season, seasonal: look.seasonal });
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

  /** The style the scene draws in now. */
  get style() {
    return this.styles.style;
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

  /** Compiles what the scene holds now in the background, before it is drawn for the first time. */
  async compileAhead() {
    await this.styles.compileAsync(this.scene, this.styleParts());
  }

  /** Takes the city's meshes out of the picture and puts back one more at each step, for a caller that
   * draws in between: what each brings to the graphics card then comes in a frame of its own. */
  *firstDraws(): Generator<undefined> {
    const hidden: { mesh: Object3D; mask: number }[] = [];
    this.content.traverse((mesh) => {
      if (!(mesh instanceof Mesh)) return;
      hidden.push({ mesh, mask: mesh.layers.mask });
      mesh.layers.mask = 0;
    });
    const back = () => {
      const next = hidden.shift();
      if (next) next.mesh.layers.mask |= next.mask;
      this.invalidate();
    };
    try {
      while (hidden.length) {
        yield;
        back();
      }
      yield;
    } finally {
      while (hidden.length) back();
    }
  }

  /** How built up the ground is, city and `outside`, in place of the city's own grid (its corner in x and
   * z, and one over its width and depth): the globe preview's. */
  setBuiltDensity(...grid: Parameters<StylePass['setDensity']>) {
    this.ownDensity = false;
    this.styles.setDensity(...grid);
    this.invalidate();
  }

  /** Whether the grid is the city's own: a style chosen later does not put it back in place of another. */
  private ownDensity = true;

  /** What each part of the scene is drawn as in a drawn style. */
  private styleParts(): StyleParts {
    const roots = new Map<Object3D, Element | 'station' | 'lot'>();
    const put = (o: Object3D | undefined, e: Element | 'station' | 'lot') => o && roots.set(o, e);
    this.outside.traverse((o) => put(o, (o.userData.element as Element | undefined) ?? 'other'));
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
    put(this.styleExtras?.guessed?.group, 'building');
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
    put(this.styleExtras?.pitches?.group, 'marking');
    // Tufts are drawn as the lawn they grow from (no outline round each), flowers as markings
    // (their own colour, lines only up close), shrubs as trees.
    const cover = this.styleExtras?.cover?.parts;
    put(cover?.tufts, 'surroundings');
    put(cover?.blooms, 'marking');
    put(cover?.bushes, 'tree');
    // The greenery's shrubs too; its flower beds keep their colour.
    for (const o of this.styleExtras?.plants.group.children ?? [])
      if (o.name.startsWith('shrub-')) put(o, 'tree');
    put(this.styleExtras?.groves?.vegetation.group, 'tree');
    put(this.styleExtras?.waterPlants?.group, 'tree');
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
    for (const child of this.water?.surface.children ?? []) put(child, 'other');
    // The buildings' own parts the building use overlay colours with them (owner, 2026-12-19).
    const extras = this.styleExtras;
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

  /** A drawn style's extras within 1.5 km of the camera's target, built again once the target has
   * moved 500 m or the season changed. Seeded by each outline, so a rebuild moves nothing. */
  private updateStyleExtras(visible: boolean) {
    for (const part of this.styleExtrasParts(visible)) void part;
  }

  /** TASK-529: `updateStyleExtras`, yielding within its greenery and ground cover. */
  private *styleExtrasParts(visible: boolean): Generator<undefined> {
    const features = this.source?.context?.features;
    if (!features || !this.geometry) return;
    if (this.density?.features !== features) {
      this.density?.built?.dispose();
      const built = builtDensity(features);
      this.density = { features, built };
      if (this.ownDensity)
        this.styles.setDensity(built?.texture ?? null, built?.rect ?? [0, 0, 0, 0]);
    }
    const lamps = this.street?.lampLights;
    if (
      this.styles.selected === 'model' &&
      (this.lightGrid?.lamps !== lamps || this.lightGrid?.built !== this.density.built)
    ) {
      this.lightGrid?.grid?.dispose();
      const built = this.density.built;
      const grid = lightGrid(
        (lamps ?? []).map((l) => l.pool),
        built?.at,
        built?.rect,
        looks.model.lamps?.poolScale,
      );
      this.lightGrid = { lamps, built, grid };
      this.styles.setLights(grid);
    }
    const centre = { x: this.controls.target.x, y: this.controls.target.z };
    const season = foliageSeason(this.visual, this.lightOrigin);
    const extras = this.styleExtras;
    if (
      !extras ||
      extras.season !== season ||
      extras.style !== this.styles.selected ||
      extras.treeLook !== this.treeLook ||
      (this.extrasFollow &&
        Math.hypot(centre.x - extras.centre.x, centre.y - extras.centre.y) > 500)
    ) {
      this.disposeStyleExtras();
      const terrain = this.geometry.heights.terrain;
      const groundAt = (x: number, z: number) => terrain.groundAt(x, z);
      const start = performance.now();
      const style = this.styles.selected;
      const extras = style === 'standard' ? undefined : looks[style].extras;
      // The buildings of weirs, dams and lock gates as buildContext draws them: works sheds,
      // without shop awnings (water-barriers.ts).
      const works = worksBuildings(features);
      const guessed =
        extras?.guessedRoofs && this.buildings
          ? yield* guessedRoofParts(
              this.geometry.context.roofs,
              works,
              centre,
              1500,
              this.buildings.material,
              this.roofRegion(),
              this.roofSun(),
            )
          : undefined;
      yield;
      const roofs = rooftopProps(
        withoutStructureOutlines(guessed?.kept ?? works, features),
        (rings) => (terrain.grid ? buildingBase(rings, terrain) : 0),
        centre,
        1500,
        !!extras?.signs,
        extras?.guessedRoofs
          ? {
              region: this.roofRegion(),
              sun: this.roofSun(),
              ...(guessed && { roofs: guessed.roofInfo }),
            }
          : undefined,
      );
      yield;
      const clear = this.vegetationClear();
      // The model city's shrubs take its seasonal colours and gather where the groves' noise
      // puts thickets (ground-cover.ts).
      const plants = yield* greeneryParts(features, groundAt, centre, 1500, season, {
        clear,
        ...(extras?.groves && {
          shrub: (u: number) => modelShrub(season, u),
          hub: (p: Vec2) => Math.abs(groveDensity(p.x, p.y) - 0.55) < 0.1,
          leafy: true,
        }),
      });
      const group = new Group().add(roofs.group, plants.group);
      if (guessed) group.add(guessed.group);
      // TASK-544: balconies on the model city's residential facades, near the camera.
      const balconyParts = extras?.guessedRoofs
        ? balconies(
            this.geometry.context.roofs,
            centre,
            balconyRadiusM,
            this.roofRegion(),
            this.roofSun(),
          )
        : undefined;
      if (balconyParts) group.add(balconyParts.group);
      // TASK-552: doors on the model city's garages, facing the nearest road or car park (TASK-555),
      // as far as the guessed roofs.
      const doorParts = extras?.guessedRoofs
        ? garageDoors(
            this.geometry.context.roofs,
            [
              ...Object.values(this.source?.roads ?? {}).map((road) => road.centerline),
              ...features.flatMap((f) =>
                f.kind === 'area' && f.class === 'parking'
                  ? [[...f.rings[0]!, f.rings[0]![0]!]]
                  : [],
              ),
            ],
            centre,
            garageDoorRadiusM,
            this.roofRegion(),
          )
        : undefined;
      if (doorParts) group.add(doorParts.group);
      // TASK-570: the design themes' own objects (balcony lines, chimney stacks and the like),
      // in a city that draws themes.
      const themeParts =
        extras?.guessedRoofs && this.source?.context?.themes === 'tagged'
          ? themeExtras(
              this.geometry.context.roofs,
              Object.values(this.source.roads ?? {}).map((road) => road.centerline),
              centre,
              themeRadiusM,
            )
          : undefined;
      if (themeParts) group.add(themeParts.group);
      yield;
      let groves: NonNullable<typeof this.styleExtras>['groves'];
      if (extras?.groves && this.trees) {
        const look = this.currentTreeLook();
        const trees = yield* (this.plantFrame ? grovesIn.bind(null, this.plantFrame) : groveParts)(
          features,
          centre,
          1500,
          clear,
          this.density?.built?.at,
          this.trees.trees,
        );
        const vegetation = buildVegetation(trees, this.trees.groundAt, look);
        vegetation.group.name = 'groves';
        yield;
        const crowns = crownTwins(vegetation.group, look.season === 'winter');
        group.add(vegetation.group);
        groves = { vegetation, crowns, count: trees.length };
      }
      yield;
      // The model city's water plants: lily pads, reeds and willows along the banks.
      const waterPlants =
        extras?.groves && this.water
          ? buildWaterPlants(
              yield* waterPlantParts(
                this.water.levels,
                centre,
                1500,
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
      const pitches = extras?.pitches ? pitchMarkings(features, groundAt, centre, 1500) : undefined;
      if (pitches) group.add(pitches.group);
      // The guessed roofs, groves, props and plants show in the drawn styles' water.
      reflect(group);
      this.scene.add(group);
      this.styleExtras = {
        group,
        roofs,
        plants,
        guessed,
        pitches,
        balconies: balconyParts,
        garageDoors: doorParts,
        themes: themeParts,
        cover: undefined,
        groves,
        waterPlants,
        centre,
        season,
        style,
        treeLook: this.treeLook,
      };
      this.shadowView = '';
      this.surfacesMarkedMs = -Infinity;
      this.canvas.dataset.styleExtrasMs = (performance.now() - start).toFixed(1);
      this.canvas.dataset.styleExtras = JSON.stringify({
        roofs: guessed?.count ?? 0,
        roofParts: guessed?.accessories ?? 0,
        pitches: pitches?.count ?? 0,
        groves: groves?.count ?? 0,
        waterPlants: waterPlants?.counts,
        garageDoors: doorParts?.count ?? 0,
        themes: themeParts?.count ?? 0,
      });
    }
    yield* this.groundCoverParts(centre, season);
    this.styleExtras!.group.visible = visible && this.surroundingsVisible && this.buildingsVisible;
    this.styleExtras!.roofs.setNight(this.light.artificial);
  }

  /** The ground cover, nearer and denser than the other extras: within 450 m of the target, built
   * again once it has moved 200 m. */
  private *groundCoverParts(centre: Vec2, season: Season): Generator<undefined> {
    const extras = this.styleExtras,
      features = this.source?.context?.features;
    const style = this.styles.selected;
    if (!extras || !features || !this.geometry) return;
    if (style === 'standard' || !looks[style].extras?.groundCover) return;
    const cover = extras.cover;
    if (cover && Math.hypot(centre.x - cover.centre.x, centre.y - cover.centre.y) < 200) return;
    cover?.dispose();
    const terrain = this.geometry.heights.terrain;
    const zone = climateZone(lightPlace(this.visual, this.lightOrigin));
    const built = yield* groundCoverParts(
      features,
      (x, z) => terrain.groundAt(x, z),
      centre,
      450,
      zone,
      season,
      this.vegetationClear(),
      undefined,
      this.openLawn(features, centre, 300),
    );
    extras.group.add(built.group);
    extras.cover = { ...built, centre };
    this.canvas.dataset.groundCover = String(built.count);
    // TASK-524: its materials take the weather's code at the next frame, not up to 2 s later.
    this.surfacesMarkedMs = -Infinity;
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
      // A few milliseconds a frame, so the camera never waits on it.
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
      this.invalidate();
    }
    if (build?.built && build.ready) {
      this.cropBuild = undefined;
      this.crops?.group.removeFromParent();
      this.crops?.dispose();
      this.crops = { ...build.built, centre: build.centre, key: build.key };
      this.scene.add(this.crops.group);
      this.canvas.dataset.crops = String(this.crops.count);
      this.invalidate();
    }
    if (this.crops) this.crops.group.visible = visible && this.visual.weather !== 'snow';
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

  private disposeStyleExtras() {
    if (!this.styleExtras) return;
    this.styleExtras.cover?.dispose();
    const groves = this.styleExtras.groves;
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
    this.styleExtras.waterPlants?.dispose();
    this.styleExtras.group.removeFromParent();
    this.styleExtras.roofs.dispose();
    this.styleExtras.plants.dispose();
    this.styleExtras.guessed?.dispose();
    this.styleExtras.pitches?.dispose();
    this.styleExtras.balconies?.dispose();
    this.styleExtras.garageDoors?.dispose();
    this.styleExtras.themes?.dispose();
    this.styleExtras = undefined;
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
    const rendered = withPlatformRoofs(
      withRoundaboutIslands(this.renderedTerrain ? source : { ...source, terrain: undefined }),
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
    const previous = geometry.context;
    previous.buildings.dispose();
    previous.detailedBuildings.dispose();
    const context = (geometry.context = buildMapContext(
      city,
      rendered,
      geometry.heights,
      Boolean(rendered.terrain),
      palette,
    ));
    const buildings = this.buildings!;
    buildings.geometry = this.buildingDetails ? context.detailedBuildings : context.buildings;
    buildings.material.dispose();
    buildings.material = buildingMaterial(palette.buildings.window);
    buildings.material.side = DoubleSide;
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
      this.surroundings!.geometry = context.ground;
    }
    if (this.water) {
      // Every mesh under the body and the surface: the waterworks and the docks are groups.
      const meshes: Mesh[] = [this.water.footprint];
      for (const root of [this.water.body, this.water.surface])
        root.traverse((o) => {
          if (o instanceof Mesh) meshes.push(o);
        });
      for (const mesh of meshes) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
        for (const m of [mesh.material].flat()) m.dispose();
      }
      this.water = finish(this.waterParts(rendered, palette));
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

  /** Lights the windows and the churches of a wall material (`buildingMaterial`) as the city's own are now. */
  lightWalls(material: MeshLambertMaterial) {
    const { windows, windowGlow, lamps } = this.light;
    setBuildingLights(material, windows, windowGlow, this.visual.churchLights ? lamps : undefined);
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
    // Unlit surfaces (rail paint, wires, sign faces, pedestrians) take the light a flat surface
    // receives, so they darken with the rest of the scene instead of glowing.
    const [r, g, b] = light.ambient;
    this.scene.traverse((object) => {
      const material = (object as Partial<Mesh>).material;
      if (!material) return;
      for (const m of [material].flat())
        if ((m instanceof MeshBasicMaterial || m instanceof LineBasicMaterial) && !m.userData.lit) {
          const base = (m.userData.baseColor ??= m.color.clone()) as Color;
          m.color.setRGB(base.r * r, base.g * g, base.b * b);
        }
    });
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
    if (this.street) (this.street.heads.material as MeshLambertMaterial).emissiveIntensity = lamps;
    if (this.buildings) this.lightWalls(this.buildings.material);
    if (this.night) {
      const { lampPools, lampHalos, platformPools, signalHalos } = this.night;
      lampPools.visible = lampHalos.visible = lamps > 0 && this.streetLightsVisible;
      platformPools.visible = railLights > 0 && this.railVisible;
      signalHalos.visible = railLights > 0;
      (lampPools.material as MeshBasicMaterial).opacity = Math.min(1, 0.42 * lamps);
      (platformPools.material as MeshBasicMaterial).opacity = Math.min(1, 0.32 * railLights);
      (lampHalos.material as ShaderMaterial).uniforms.intensity!.value = 0.9 * lamps;
      (signalHalos.material as ShaderMaterial).uniforms.intensity!.value = 0.8 * railLights;
    }
    this.canvas.dataset.lighting = JSON.stringify({
      mode: litBy(this.visual).mode,
      artificial: Number(on.toFixed(3)),
      windows: Number(light.windows.toFixed(3)),
      shadows: this.sun.castShadow,
    });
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

  /** Station names and platform numbers stand on the raised slab, not in it. */
  private raisePlatformLabels(city: CompiledCity) {
    const ground = this.labels.pointHeight,
      platforms = this.stations?.platforms;
    if (!platforms) return;
    const stations = new Set(
      city.places.filter((p) => p.kind === 'station').map((p) => p.centroid),
    );
    this.labels.pointHeight = (p) => {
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
  /** Boxes of the page over the view that no name goes under (the globe preview's; none in the app). */
  setCovered(boxes: number[][]) {
    this.labels.setCovered(boxes);
    this.invalidate();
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
  private *waterParts(
    source: CityGeometry,
    palette: MapPalette,
  ): Generator<undefined, Water | undefined> {
    const water = yield* waterParts(
      source.roads ?? {},
      source.context?.features ?? [],
      palette,
      Object.values(source.walk?.links ?? {}),
      source.terrain ? this.geometry?.heights.terrain : undefined,
    );
    this.canvas.dataset.water = JSON.stringify(water.stats);
    if (water.empty) return undefined;
    if (this.standsWithin) banksWithin(water, this.standsWithin);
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
    if (water) {
      water.body.visible = water.footprint.visible = shown;
      setReflective(water, this.waterLook.reflective);
      for (const material of [water.body.material, water.surface.material])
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

  setView(centre: Vec2, zoom: number, pitch = 55, bearing = 0, heightM?: number) {
    this.controls.maxPolarAngle = maxPolarAngle;
    this.targetLiftM = 0;
    // Consume and clear the previous gesture before installing the next view.
    const damping = this.controls.enableDamping;
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.enableDamping = damping;
    const ground = heightM ?? this.geometry?.heights.terrain.groundAt(centre.x, centre.y) ?? 0;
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

  /** TASK-301: keeps the camera on an aircraft (null: stops). Orbiting and zooming still work;
   * a pan offsets the view from it. */
  follow(id: number | null) {
    if (id === this.followed) return;
    this.followed = id;
    this.followFrom = null;
    this.canvas.dataset.follow = id === null ? '' : String(id);
    this.invalidate();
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
    if (this.followed === null) return;
    const at = aircraft.positionOf(this.followed);
    if (!at) {
      this.follow(null);
      return;
    }
    const from = this.followFrom ?? this.controls.target;
    if (at.distanceToSquared(from) > 1e-8) {
      const delta = at.clone().sub(from);
      this.camera.position.add(delta);
      this.controls.target.add(delta);
      this.invalidate();
    }
    this.followFrom = at.clone();
  }

  /** `motionTimeS` (TASK-523): the moment the moving things are shown at, between snapshots. */
  render(elapsedS: number, timeS: number, playing: boolean, motionTimeS = timeS) {
    const renderStart = performance.now();
    if (this.flight) this.fly(renderStart);
    this.controls.update();
    this.setSignals(timeS);
    // Timetabled trains at the shown moment, so they glide between the clock's ticks.
    const trainTimeS = playing ? motionTimeS : timeS;
    if (this.city?.rail && this.trains && this.railVisible && this.trainTimeS !== trainTimeS) {
      const snapshot = this.vehicles.poses.snapshot;
      const poses = this.trainsRun
        ? (snapshot?.rail?.trains ?? plannedTrains(this.city.rail, trainTimeS).poses())
        : [];
      this.trains.update(poses, this.belowGround, this.selectedTrain);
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
    this.camera.far = Math.max(
      this.aircraft || this.outside.children.length ? 15_000 : 5000,
      distance * 10,
    );
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    const now = performance.now();
    // Labels settle by the clock (60 ms and two animation frames still), so a test capture's two
    // frames could straddle the settling: a capture places them at once instead.
    if (
      this.labels.update(
        { camera: this.camera, width: this.canvas.clientWidth, height: this.canvas.clientHeight },
        now,
        import.meta.env.MODE === 'test' && this.capture !== null,
      )
    ) {
      this.invalidate();
      this.updateLabelDataset();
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
    if (!this.demand.consume(renderContinuously())) return;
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
      !this.outside.children.length &&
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
    if (styleExtras(this.styles.selected)) this.updateStyleExtras(styleExtras(this.styles.style));
    else if (this.styleExtras) this.disposeStyleExtras();
    this.updateCrops(this.surroundingsVisible);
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
    if (this.compilePending) {
      if (framed) this.styles.compileFrame(this.scene);
      else this.renderer.compile(this.scene, this.camera);
      this.styles.compile(this.scene, this.styleParts());
    }
    this.compilePending = false;
    const draw = () => {
      this.clouds.draw(this.renderer, this.camera);
      this.drawScene();
      this.onDrawn?.(this.renderer, this.camera);
    };
    if (import.meta.env.MODE === 'test') this.timeGpu(draw);
    else draw();
    if (import.meta.env.MODE === 'test') {
      this.canvas.dataset.railPaint = cachedRail ? 'cached' : 'mesh';
      this.canvas.dataset.frames = String(Number(this.canvas.dataset.frames) + 1);
      this.canvas.dataset.triangles = String(this.renderer.info.render.triangles);
      this.canvas.dataset.drawCalls = String(this.renderer.info.render.calls);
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
    const reflective = !!water && (plain || drawn) && v.water === 'reflective';
    let visible = false,
      plane = this.waterLook.plane;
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

  /** For a scene that is seen again after a while (the globe preview's): what lies on its surfaces is what
   * lies in `other`, which it takes the place of, or else settles at once as in a view just opened. Its own
   * may be the snow of a weather long gone. */
  takeSurfaces(other?: Scene3D) {
    this.surfaces = other?.surfaces;
    this.surfaceMs = other?.surfaceMs ?? 0;
    this.invalidate();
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

  /** Where the line of sight through a point of the canvas (parts of its width and height) meets the
   * city's buildings or what stands as one in `outside` (src/earth), and its way there. */
  hitBuilding({ x, y }: Vec2) {
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(2 * x - 1, 1 - 2 * y), this.camera);
    const meshes: Object3D[] = this.buildings && this.buildingsVisible ? [this.buildings] : [];
    this.outside.traverseVisible((o) => {
      if (o.userData.element === 'building' || o.userData.isBuilding) meshes.push(o);
    });
    const [hit] = ray.intersectObjects(meshes, false);
    return hit && { point: hit.point, along: ray.ray.direction };
  }

  /** Leaves the scene without a city, as before its first: only `outside` is drawn. How it is drawn (light,
   * palette, layers, style) stays as it was set. */
  clearCity() {
    this.disposeContent();
    this.forgetCity();
  }

  /** As `clearCity`, but the city is kept, unseen: three.js drops a compiled program with the last
   * material that has it, so those of this city stay compiled for the cities that come. */
  shelveCity() {
    this.shelf.push(...this.content.children);
    for (const kept of [this.styleExtras, this.crops, this.solar?.field])
      if (kept && kept.group.parent !== this.content) this.shelf.push(kept.group);
    for (const object of this.shelf) object.removeFromParent();
    this.styleExtras = this.crops = this.cropBuild = undefined;
    this.disposePlumes();
    this.forgetCity();
  }
  private readonly shelf: Object3D[] = [];

  private forgetCity() {
    this.city = this.source = this.geometry = undefined;
    this.renderedTerrain = true;
    this.buildings = this.surroundings = this.ground = this.boundary = undefined;
    this.lotSurface = this.stripSurface = this.parkingStalls = undefined;
    this.terrainGround = undefined;
    this.trees = this.vegetation = this.crowns = this.treeCounts = undefined;
    this.treeLook = '';
    this.allotments = this.solar = this.structures = this.landforms = this.turbines = undefined;
    this.plumeEmitters = [];
    this.water = this.shore = undefined;
    this.rail = this.earthworks = this.tunnels = this.trackDetail = undefined;
    this.catenary = this.power = this.levelCrossings = undefined;
    this.crossingStates = undefined;
    this.trains = this.stations = this.tramStops = this.busStops = undefined;
    this.trainTimeS = NaN;
    this.selectedTrain = null;
    this.railSelection = undefined;
    this.aircraft = this.groundVehicles = this.airfieldLights = this.apron = undefined;
    this.followed = this.followFrom = null;
    this.walk = this.walkSignals = this.footbridges = this.monorail = undefined;
    this.bankCuts = false;
    this.inBankCut = undefined;
    this.street = this.streetCounts = this.night = this.lamps = undefined;
    this.furniture = [];
    this.paint = [];
    this.parking = this.parkedCars = undefined;
    this.parkingSpots = [];
    this.parkedSnapshot = this.parkingCounts = null;
    this.selectedId = this.selectedParking = this.selectedSpace = null;
    this.selection.visible = false;
    this.signalCity = this.signalIndex = null;
    this.signalStates = undefined;
    this.signalCount = 0;
    this.drainFrom = undefined;
    this.snowBanks = this.roofSnow = undefined;
    this.clearance = this.density = this.lightGrid = this.debugHeightsOf = undefined;
    this.vehicles.clear();
    this.walkers.snapshot = undefined;
    this.walkers.mesh.count = 0;
    this.overlays.clearCity();
    this.labels.clearCity();
    this.basemap?.destroy();
    this.basemap = undefined;
    // Three.js holds what the last frame drew until it draws another.
    this.renderer.renderLists.dispose();
    this.shadowView = this.lightKey = '';
    this.compilePending = false;
    this.invalidate();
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
    disposeMeshes(this.content);
    this.content.clear();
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
    for (const object of this.shelf) disposeMeshes(object);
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
