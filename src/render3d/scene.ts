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
  WebGLRenderer,
} from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { lonLatToLocal } from '../geo/projection';
import type { Vec2 } from '../geo/vec2';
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
import { buildGeometry, buildGeometrySteps, buildMapContext, buildPlaces } from './geometry';
import { pickLane3D, pickVehicle3D, vehicleScreenPoint } from './picking';
import { signalMountM, signalRotationY } from './signals';
import { buildBeacons } from './markings';
import {
  buildContext,
  buildingMaterial,
  fadeToFocus,
  groundMaterial,
  setBuildingLights,
} from './context';
import {
  buildWater,
  nearestLevel,
  setReflective,
  skipWater,
  waterLevelAt,
  type Water,
} from './water';
import { reflect, WaterReflection } from './reflection';
import { setWaterWind, waterUniforms, waterWindOf } from './water-shader';
import {
  defaultVisual,
  foliageSeason,
  type Season,
  lampColors,
  lightKey,
  mixWeights,
  platformLights,
  sceneLight,
  type VisualSettings,
} from '../render/lighting';
import type { LonLat } from '../geo/projection';
import { buildHalos, buildPools, type LightPoint } from './lights';
import { tramStopSize } from '../render/tram-stops';
import { buildVegetation, surfaceTexture, treeDetailM, type TreeLook } from './vegetation';
import { setSnow, snowColours, snowUniforms, snowy } from './snow';
import type { placeTrees, Tree } from '../render/vegetation';
import { placeDetails, type placeStreet } from '../render/street';
import { buildStreet } from './street';
import { Vehicles3D } from './vehicles';
import { buildWalkSignals, Walkers3D } from './walkers';
import { clipGround, groundMesh } from './terrain';
import { lotGeometry } from './stalls';
import { stripGeometry } from './strips';
import { VehicleDetailView, vehicleShadowLayer } from './vehicle-detail';
import { buildTerrainGround } from './context';
import { Parking3D } from './parking';
import { ParkedCars3D } from './parked-cars';
import { buildWalk } from './walk';
import { buildFootbridges } from './footbridges';
import { buildRail, pickRail3D } from './rail';
import { buildCatenary } from './catenary';
import { Trains3D } from './trains';
import { Aircraft3D } from './aircraft';
import { GroundVehicles3D } from './ground-vehicles';
import { AircraftModels } from './aircraft-models';
import { AirfieldLights3D, pixelScale } from './airfield-lights';
import { Apron3D } from './apron';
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
import {
  detailFocus,
  focusAround,
  focusDetails,
  focusSource,
  FOCUS_MOVE_M,
  type Focus,
} from '../render/focus';
import { Labels3D, loadLabelAtlas } from './labels';
import type { DebugSettings } from '../render/debug-settings';
import { flatHeights, type DebugHeights, type DebugPalette } from '../render/debug-geometry';
import { DebugPasses } from './debug-passes';
import { StylePass, type StyleParts } from './style-pass';
import {
  fairWeather,
  hazeFog,
  setSky,
  SkyDome,
  toneMappings,
  type EffectsFrame,
  type Weather,
} from './effects';
import { weatherLight, weatherOf } from './weather';
import { Clouds } from './clouds';
import { Precipitation } from './precipitation';
import type { Element } from './style-looks';
import { rooftopPropsSteps, type rooftopProps } from './rooftops';
import { greenerySteps, type greenery } from './greenery';
import { advance, type Steps } from './steps';
import { detailRanges, projector3D, sceneHeights } from './debug-scene';

const PIER_COLOUR = 0x95a29c;
/** The side of a plain ground (`geo.surroundings`), m: 200 km each way from the centre, five
 * times the farthest orbit (`maxDistance`), so its edge is lost in the distance. */
const PLAIN_M = 400_000;

/** The diorama's roof props, signs and greenery, around `centre` in `season`. */
interface StyleExtras {
  group: Group;
  roofs: ReturnType<typeof rooftopProps>;
  plants: ReturnType<typeof greenery>;
  centre: Vec2;
  season: Season;
}

function disposeExtras(extras: StyleExtras) {
  extras.group.removeFromParent();
  extras.roofs.dispose();
  extras.plants.dispose();
}

/**
 * Snow on the carriageway: a fifth of the cover, grey slush. Winter service ploughs and grits
 * the roads first and traffic melts and throws off the rest, so roads stay darker than the
 * snowy ground; footways, cleared by the frontagers along a narrow path, half; car parks,
 * cleared round the parked cars, 0.6; airside paving, cleared under the airport's snow plan
 * (ICAO Annex 14), as roads.
 */
/** The meshes under `root`, with their geometries, materials and maps, freed. */
function disposeObject(root: Object3D) {
  root.traverse((object) => {
    if (object instanceof Mesh) {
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

/** TASK-523: how long a frame builds the next focus (steps.ts). */
const REFOCUS_BUDGET_MS = 8;
/** TASK-523: how far in from the focus's edge its buildings start to sink (`fadeToFocus`). */
const FOCUS_FADE_M = 500;

const ROAD_SNOW = 0.2,
  FOOT_SNOW = 0.5,
  LOT_SNOW = 0.6;
export class Scene3D {
  private readonly scene = new Scene();
  private readonly demand = new FrameDemand();
  private readonly invalidate = this.demand.invalidate;
  private vehicleAgeS = 0;
  private colourByClass = false;
  private readonly renderer: WebGLRenderer;
  private readonly camera = new PerspectiveCamera(45, 1, 0.2, 50000);
  private readonly controls: MapControls;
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
  private railVisible = true;
  private catenary: ReturnType<typeof buildCatenary> | undefined;
  private overheadVisible = true;
  private trains: Trains3D | undefined;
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
  private selectedTrain: string | null = null;
  private railSelection: string | undefined;
  private source: CityGeometry | undefined;
  private geometry: ReturnType<typeof buildGeometry> | undefined;
  /** TASK-523: the next focus, built a few milliseconds a frame while the last one draws. */
  private refocus:
    | {
        focus: Focus;
        startMs: number;
        workMs: number;
        steps: Steps<NonNullable<Scene3D['geometry']>>;
      }
    | undefined;
  /** TASK-523: the objects made from the focus's geometry, which a refocus replaces. */
  private focused: Object3D[] = [];
  /** Lights over rail and tram platforms (a refocus draws the night lights again). */
  private platformPools: LightPoint[] = [];
  /** Signal poles, arms and boxes, which cast shadows with the furniture. */
  private signalPosts: InstancedMesh[] = [];
  /** TASK-523: where a place compiled by detail is built (`render/focus.ts`). */
  private focus: Focus | undefined;
  private vegetation: ReturnType<typeof buildVegetation> | undefined;
  /** TASK-513: whether the snowy materials' programs carry the snow term; unset after a rebuild. */
  private snowShown: boolean | undefined;
  private streetCounts: ReturnType<typeof placeStreet>['counts'] | undefined;
  private street: ReturnType<typeof buildStreet> | undefined;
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
  private lastSignalKey = '';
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
  private walkVisibility = { sidewalks: true, footways: true };
  private footbridges: Group | undefined;
  /** TASK-519: whether bank paths dipped under decks open the ground. */
  private bankCuts = false;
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
  /** TASK-512: the weather whose wind and rain the water's waves were last set for. */
  private waterWeather: Weather | undefined;
  /** TASK-512: the scene the water reflects, and whether the water is reflective, reflects the
   * scene and shows its moving waves, as the last frame drew it. */
  private readonly reflection = new WaterReflection();
  private waterLook = { reflective: false, scene: false, moving: false, plane: 0 };
  private waterFrameMs = 0;
  private readonly frustum = new Frustum();
  /** TASK-512: where the bridge piers stand, for their feet in the lowered water. */
  private pierSpots: readonly { x: number; y: number; height: number; base: number }[] = [];
  /** The diorama's roof props, signs and greenery, around `centre` in `season`. */
  private styleExtras: StyleExtras | undefined;
  /** The style extras being built to replace `styleExtras`, a few milliseconds a frame. */
  private extrasBuild:
    | {
        steps: Steps<StyleExtras>;
        centre: Vec2;
        season: Season;
        /** The time spent on it so far. */
        ms: number;
        /** Built, and its programs compiling (`ready` once they are). */
        built?: StyleExtras;
        ready?: boolean;
      }
    | undefined;
  /** What was taken out of the scene this frame, disposed after the frame is drawn: the
   * replacements' materials then share its programs instead of compiling them again. */
  private retired: (() => void)[] = [];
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
    this.controls.minPolarAngle = (5 * Math.PI) / 180;
    this.controls.maxPolarAngle = (80 * Math.PI) / 180;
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
    city = paintedCity(city);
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
    this.refocus = undefined;
    this.disposeContent();
    if (this.city !== city) {
      this.vehicles.clear();
      this.walkers.mesh.count = 0;
      this.parkedSnapshot = null;
    }
    this.city = city;
    // TASK-523: a place compiled by detail is built round the camera's target (render/focus.ts).
    this.focus = city.detail
      ? focusAround({ x: this.controls.target.x, y: this.controls.target.z })
      : undefined;
    if (this.focus)
      this.canvas.dataset.focus = `${this.focus.centre.x.toFixed(0)},${this.focus.centre.y.toFixed(0)}`;
    const renderedSource = withRoundaboutIslands(
      this.terrainEnabled ? source : { ...source, terrain: undefined },
    );
    this.builtPalette = this.palette;
    // TASK-523: the old build's arrays go before the new one is made, not after (a disposed
    // geometry keeps its arrays while referenced): on a large place both did not fit at once.
    this.geometry = undefined;
    this.rail = undefined;
    const geometry = (this.geometry = buildGeometry(
      city,
      renderedSource,
      Boolean(renderedSource.terrain) || Boolean(this.focus),
      this.palette,
      this.focus,
    ));
    const terrain = geometry.heights.terrain;
    this.platformPools = [];
    this.rail = buildRail(city, renderedSource, geometry.heights);
    this.crossingStates = undefined;
    if (city.rail) {
      const table = trainTimetable(city.rail);
      this.trains = new Trains3D(
        city.rail,
        geometry.heights,
        this.rail.heights!,
        railTimetable(city.rail),
        city.drivingSide,
      );
      this.content.add(this.trains.group);
      this.stations = new Stations3D(
        placeStationFurniture(city, renderedSource),
        city.rail,
        table,
        geometry.heights,
      );
      this.content.add(this.stations.group);
      const tramStops = placeTramStops(city, renderedSource);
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
      for (const p of platformLights(city, tramStops))
        this.platformPools.push({
          ...p,
          z:
            terrain.groundAt(p.x, p.y) +
            p.layer * 5 +
            (p.island ? tramStopSize.islandM + 0.02 : 0.1),
          color: lampColors.platform,
        });
      this.levelCrossings = new LevelCrossings3D(
        city.rail.facilities ?? [],
        geometry.heights,
        city.rail,
      );
      this.content.add(this.levelCrossings.group);
    } else this.trains = this.stations = this.tramStops = this.levelCrossings = undefined;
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
    this.content.add(this.rail.group);
    this.catenary = buildCatenary(city, geometry.heights, this.rail.heights);
    this.catenary.setBelowGround(this.belowGround);
    this.content.add(this.catenary.group);
    this.setRail(this.railVisible);
    this.parking = new Parking3D(city, (p) => terrain.groundAt(p.x, p.y));
    this.parking.group.visible = this.parkingVisible;
    this.parking.setCounts(this.parkingCounts);
    this.content.add(this.parking.group);
    this.parkedCars = new ParkedCars3D(
      city,
      geometry.heights,
      this.vehicles.modelGeometries,
      this.focus,
    );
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
    const add = (shape: BufferGeometry, color: number, shadow = true, lies?: number) =>
      this.addMesh(shape, color, shadow, lies);
    this.focused = [];
    this.addSurfaces(city, geometry);
    const walk = buildWalk(city, renderedSource, geometry.heights);
    this.walk = {
      sidewalks: add(walk.sidewalks, this.palette.walk.sidewalk, false, FOOT_SNOW),
      footways: add(walk.footways, this.palette.walk.footway, false, FOOT_SNOW),
      steps: add(walk.steps, this.palette.walk.steps, false, FOOT_SNOW),
    };
    const footbridges = buildFootbridges(city, renderedSource, geometry.heights);
    this.footbridges = footbridges.group;
    this.bankCuts = footbridges.opensGround;
    this.content.add(footbridges.group);
    this.canvas.dataset.footbridges = JSON.stringify(footbridges.counts);
    this.setWalkLayers(this.walkVisibility.sidewalks, this.walkVisibility.footways);
    this.addDetails(city, source, renderedSource, geometry);
    const lots = lotGeometry(city, renderedSource, terrain);
    this.lotSurface = add(lots.surface, this.palette.context.parking, false, LOT_SNOW);
    const strips = stripGeometry(city, renderedSource, geometry.heights);
    add(strips.surface, style.context.parking, false, LOT_SNOW);
    add(strips.paint, style.stall, false, LOT_SNOW);
    this.parkingStalls = add(lots.paint, style.stall, false, LOT_SNOW);
    this.parkingStalls.visible = this.parkingStallsVisible;
    this.canvas.dataset.parkingStalls = String(
      this.parkingStallsVisible
        ? (city.lots?.reduce((sum, lot) => sum + lot.stallCount, 0) ?? 0)
        : 0,
    );
    this.addGround(geometry);
    this.walkSignals = buildWalkSignals(city, geometry.heights);
    this.content.add(this.walkSignals.group);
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
          ? new PlaneGeometry(PLAIN_M, PLAIN_M)
          : ring
            ? new ShapeGeometry(new Shape(ring.map(({ x, y }) => new Vector2(x, -y))))
            : new PlaneGeometry(width, depth),
      snowy(new MeshLambertMaterial({ color: this.palette.background }), 1),
    );
    this.ground.renderOrder = 2;
    // TASK-488: water below the land behind its banks, on flat ground (on terrain it stays flat).
    this.water = renderedSource.terrain
      ? undefined
      : this.addWater(focusSource(renderedSource, this.focus), this.palette);
    this.applyWater();
    if (!renderedSource.terrain) {
      this.ground.rotation.x = -Math.PI / 2;
      if (ring || plain) this.ground.position.set(0, -0.04, 0);
      else
        this.ground.position.set((box.min.x + box.max.x) / 2, -0.04, (box.min.z + box.max.z) / 2);
    }
    this.ground.receiveShadow = true;
    this.content.add(this.ground);
    if (grid) {
      const surface = this.ground.geometry.clone().translate(0, 0.015, 0);
      this.terrainGround = buildTerrainGround(
        surface,
        withRoundaboutIslands(source).context?.features ?? [],
        this.palette,
      );
      surface.dispose();
      this.surroundings!.geometry.dispose();
      this.surroundings!.material.forceSinglePass = true;
      this.updateTerrainBackdrop();
    }
    this.setBelowGround(this.belowGround);
    this.labels.setCity(city, source, geometry.heights, this.focus);
    this.updateLabelDataset();
    this.signalCity = city;
    this.lastSignalKey = '';
    this.setSignals(0);
    this.canvas.dataset.markingTheme = cityMarkingTheme(source);
    this.canvas.dataset.buildMs = (performance.now() - start).toFixed(1);
    this.canvas.dataset.terrain = String(Boolean(renderedSource.terrain));
    const groundHeight = terrain.groundAt(this.controls.target.x, this.controls.target.z);
    this.camera.position.y += groundHeight - this.controls.target.y;
    this.controls.target.y = groundHeight;
    this.canvas.dataset.meshes = String(this.content.children.length + 1);
    this.collectFurniture();
    this.applyCasters();
    this.lightKey = '';
    this.applyLight();
    this.snowShown = undefined;
    this.compilePending = true;
  }

  /** TASK-341: the trees in the settings' look, rebuilt only when it changes. */
  /** TASK-523: once the camera's target is `FOCUS_MOVE_M` from the focus, builds the geometry
   * round it a few milliseconds a frame (steps.ts) while the old focus draws, then swaps. A build
   * runs to its end; a target that has moved on by then starts the next. */
  private followFocus() {
    const aim = this.controls.target;
    if (!this.focus || !this.city || !this.source || !this.geometry) return;
    if (
      !this.refocus &&
      Math.hypot(aim.x - this.focus.centre.x, aim.z - this.focus.centre.y) > FOCUS_MOVE_M
    ) {
      const focus = focusAround({ x: aim.x, y: aim.z });
      const source = this.source;
      const rendered = withRoundaboutIslands(
        this.terrainEnabled ? source : { ...source, terrain: undefined },
      );
      this.refocus = {
        focus,
        startMs: performance.now(),
        workMs: 0,
        steps: buildGeometrySteps(
          this.city,
          rendered,
          true,
          this.palette,
          focus,
          this.geometry.heights,
        ),
      };
    }
    if (!this.refocus) return;
    const sliceStart = performance.now();
    const built = advance(this.refocus.steps, REFOCUS_BUDGET_MS);
    const refocus = this.refocus;
    refocus.workMs += performance.now() - sliceStart;
    if (!built) {
      this.invalidate();
      return;
    }
    this.refocus = undefined;
    this.swapFocus(refocus.focus, built.value);
    // The build's own time and the time from its start to the swap (bench/region-perf.ts).
    this.canvas.dataset.refocus = JSON.stringify({
      workMs: Math.round(refocus.workMs),
      wallMs: Math.round(performance.now() - refocus.startMs),
      swapMs: Number(this.canvas.dataset.swapMs),
    });
  }

  /** TASK-523: the focus's objects made again from `geometry`, built round `focus`. */
  private swapFocus(focus: Focus, geometry: NonNullable<Scene3D['geometry']>) {
    const start = performance.now();
    const city = this.city!,
      source = this.source!;
    const renderedSource = withRoundaboutIslands(
      this.terrainEnabled ? source : { ...source, terrain: undefined },
    );
    this.disposeFocused();
    this.focus = focus;
    this.canvas.dataset.focus = `${focus.centre.x.toFixed(0)},${focus.centre.y.toFixed(0)}`;
    this.geometry = geometry;
    this.parkedCars?.setFocus(focus);
    this.updateParkedDataset();
    this.addSurfaces(city, geometry);
    this.addDetails(city, source, renderedSource, geometry);
    this.addGround(geometry, true);
    this.water = renderedSource.terrain
      ? undefined
      : this.addWater(focusSource(renderedSource, focus), this.palette);
    this.applyWater();
    this.setBelowGround(this.belowGround);
    this.labels.setCity(city, source, geometry.heights, focus);
    this.updateLabelDataset();
    this.lastSignalKey = '';
    this.collectFurniture();
    this.applyCasters();
    this.lightKey = '';
    this.applyLight();
    this.snowShown = undefined;
    this.compilePending = true;
    this.shadowView = '';
    this.invalidate();
    this.canvas.dataset.swapMs = (performance.now() - start).toFixed(1);
  }

  /** Drops the focus's objects (`swapFocus`). */
  private disposeFocused() {
    this.disposeStyleExtras();
    if (this.geometry && this.buildings) {
      const context = this.geometry.context;
      (this.buildings.geometry === context.buildings
        ? context.detailedBuildings
        : context.buildings
      ).dispose();
    }
    for (const object of this.focused.splice(0)) {
      object.removeFromParent();
      disposeObject(object);
    }
    this.removeWater();
  }

  private removeWater() {
    if (!this.water) return;
    for (const mesh of [
      this.water.body,
      this.water.footprint,
      this.water.surface,
      ...(this.water.surface.children as Mesh<BufferGeometry, MeshLambertMaterial>[]),
    ]) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh.material.dispose();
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

  /** TASK-513: `lies`, the share of the weather's snow cover that lies on the surface (snow.ts). */
  private addMesh(shape: BufferGeometry, color: number, shadow = true, lies?: number) {
    const mesh = new Mesh(shape, new MeshLambertMaterial({ color, side: DoubleSide }));
    if (lies !== undefined) snowy(mesh.material, lies);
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
  private addFocusMesh(shape: BufferGeometry, color: number, shadow = true, lies?: number) {
    return this.addFocused(this.addMesh(shape, color, shadow, lies));
  }

  /** The road surfaces. */
  private addSurfaces(city: CompiledCity, geometry: NonNullable<Scene3D['geometry']>) {
    const terrain = geometry.heights.terrain;
    // Large airfields share the same opaque asphalt texture across road surfaces. Drawing
    // an untextured copy underneath repeats the entire road and its shadow pass.
    if (!city.airside)
      this.addFocusMesh(geometry.surfaces, style.asphalt, !terrain.grid, ROAD_SNOW);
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
    const asphalt = this.addFocusMesh(geometry.surfaces, style.asphalt, !terrain.grid, ROAD_SNOW);
    asphalt.material.map = surfaceTexture('asphalt');
  }

  /** Trees, street furniture, night lights, slabs and paint. */
  private addDetails(
    city: CompiledCity,
    source: CityGeometry,
    renderedSource: CityGeometry,
    geometry: NonNullable<Scene3D['geometry']>,
  ) {
    const terrain = geometry.heights.terrain;
    const placementStart = performance.now();
    const details = focusDetails(placeDetails(city, source, detailFocus(city)), this.focus);
    const placed = details.trees;
    this.canvas.dataset.treePlacementMs = String(performance.now() - placementStart);
    this.treeCounts = placed.counts;
    this.canvas.dataset.treeCounts = JSON.stringify(placed.counts);
    this.canvas.dataset.treeCap = String(placed.capped);
    // TASK-509: none in a rail cutting, where the ground is open.
    this.trees = {
      trees: placed.trees.filter((t) => !this.rail?.inCutting(t.pos)),
      groundAt: (p) => terrain.groundAt(p.x, p.y),
    };
    this.treeLook = '';
    this.buildTrees();
    const streetStart = performance.now();
    const furniture = details.street;
    this.streetCounts = furniture.counts;
    this.canvas.dataset.streetCounts = JSON.stringify(furniture.counts);
    this.canvas.dataset.streetPlacementMs = String(performance.now() - streetStart);
    this.street = buildStreet(furniture, city, geometry.heights);
    this.street.signs.add(buildBeacons(city, renderedSource, geometry.heights));
    this.addFocused(this.street.group);
    this.night = {
      lampPools: buildPools(this.street.lampLights.map((l) => l.pool)),
      lampHalos: buildHalos(this.street.lampLights.map((l) => l.halo)),
      platformPools: buildPools(this.platformPools),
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
    for (const mesh of Object.values(this.night)) this.addFocused(mesh);
    this.canvas.dataset.nightLights = JSON.stringify(
      Object.fromEntries(Object.entries(this.night).map(([key, mesh]) => [key, mesh.count])),
    );
    reflect(this.addFocusMesh(geometry.slabs, 0x899b99));
    const paint = this.addFocusMesh(geometry.markings, 0xffffff, false, ROAD_SNOW);
    paint.material.vertexColors = true;
    this.paint = [
      paint,
      this.addFocusMesh(
        geometry.crossings,
        markingThemes[cityMarkingTheme(source)].colors.stop,
        false,
        ROAD_SNOW,
      ),
    ];
  }

  /** TASK-523: a place built round the camera thins its buildings out toward the focus's edge
   * (`fadeToFocus`), on flat ground. */
  private fadeBuildings() {
    if (this.focus && this.buildings && !(this.terrainEnabled && this.source?.terrain))
      fadeToFocus(this.buildings.material, this.focus, FOCUS_FADE_M);
  }

  /** The context's open ground: one ordered mesh (`groundMaterial`). */
  private addSurroundings(geometry: NonNullable<Scene3D['geometry']>) {
    // On terrain the terrain's ground (`buildTerrainGround`) has the whole place's.
    const wide = Boolean(this.focus) && !(this.terrainEnabled && this.source?.terrain);
    const ground = wide ? this.wideGround() : geometry.context.ground;
    if (wide) geometry.context.ground.dispose();
    this.surroundings = this.focus
      ? this.addMesh(ground, 0xffffff, false)
      : this.addFocusMesh(ground, 0xffffff, false);
    this.surroundings.material.vertexColors = true;
    this.surroundings.material.dispose();
    this.surroundings.material = snowy(groundMaterial(), 1);
    // Broad terrain first, then water/green and lines, in one ordered mesh.
    // It cannot write depth against itself where context areas overlap.
    this.surroundings.material.depthWrite = false;
    // Tiles are transparent too: keep terrain after them even at full opacity.
    this.surroundings.material.transparent = true;
    this.surroundings.renderOrder = 3;
    this.setSurroundings(this.surroundingsVisible, this.buildingsVisible);
  }

  /** TASK-523: the whole place's open ground, for a place built round the camera: a few
   * thousand land-use, green and water areas and waterways, light beside its buildings. */
  private wideGround() {
    const source = this.source!;
    const features = (source.context?.features ?? []).filter(
      (f) =>
        (f.kind === 'area' && f.class !== 'building') ||
        (f.kind === 'line' && f.class === 'waterway'),
    );
    const ground = buildContext(
      features,
      undefined,
      true,
      this.palette,
      undefined,
      Boolean(source.airport),
    ).ground;
    return ground;
  }

  /** Place tints, airside paving, buildings, the surroundings, piers and signals. */
  private addGround(geometry: NonNullable<Scene3D['geometry']>, refocus = false) {
    // Open ground, roofs and place areas take the whole cover.
    const places = this.addFocusMesh(geometry.places, 0xffffff, false, 1);
    places.material.vertexColors = true;
    places.name = 'places';
    places.visible = this.placesVisible;
    if (geometry.airside)
      this.addFocusMesh(geometry.airside, 0xffffff, false, ROAD_SNOW).material.vertexColors = true;
    this.buildings = this.addFocusMesh(
      this.buildingDetails ? geometry.context.detailedBuildings : geometry.context.buildings,
      0xffffff,
    );
    this.buildings.material.dispose();
    this.buildings.material = snowy(buildingMaterial(this.palette.buildings.window), 1);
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
    } else this.addSurroundings(geometry);
    const transform = new Object3D();

    const piers = new InstancedMesh(
      new BoxGeometry(1.2, 1, 1.2),
      new MeshLambertMaterial({ color: PIER_COLOUR }),
      geometry.piers.length,
    );
    this.pierSpots = geometry.piers;
    geometry.piers.forEach((pier, i) => {
      transform.position.set(pier.x, pier.base + pier.height / 2, pier.y);
      transform.scale.set(1, pier.height, 1);
      transform.updateMatrix();
      piers.setMatrixAt(i, transform.matrix);
    });
    piers.castShadow = piers.receiveShadow = true;
    this.addFocused(piers);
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
    for (const mesh of [poles, arms, boxes, this.lamps]) this.addFocused(mesh);
    this.signalPosts = [poles, arms, boxes];
  }

  private buildTrees() {
    if (!this.trees) return;
    const v = this.visual;
    const look: TreeLook = {
      weights: mixWeights(v, this.lightOrigin),
      season: foliageSeason(v, this.lightOrigin),
      colour: v.foliageColour,
      variation: v.colourVariation,
      castShadow: v.casters.trees,
      seasonal: v.seasonalTrees,
    };
    const key = JSON.stringify({ ...look, castShadow: undefined });
    if (key === this.treeLook) return;
    this.treeLook = key;
    this.invalidate();
    this.shadowView = '';
    const visible = this.vegetation && {
      natural: this.vegetation.natural.visible,
      street: this.vegetation.street.visible,
    };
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
    // TASK-513: crowns and branches hold most of the snow on their upper faces; wind and
    // their movement shed some, so 0.7 of the cover, up to 85° (snow.ts).
    this.vegetation.group.traverse((object) => {
      if (object instanceof InstancedMesh) snowy(object.material as MeshLambertMaterial, 0.7, 85);
    });
    this.snowShown = undefined;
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

  /** TASK-163, TASK-341: the view's lighting and quality settings at the project's `origin`.
   * View-only: they never reach the simulation, the project or their hashes. */
  setVisual(settings: VisualSettings, timeS: number, origin?: LonLat) {
    // Following the clock, the light moves once a simulated minute.
    const minute = settings.mode === 'clock' ? Math.floor(timeS / 60) : 0;
    if (settings === this.visual && minute === this.lightMinute && origin === this.lightOrigin)
      return;
    const previous = this.visual;
    this.visual = settings;
    this.lightMinute = minute;
    this.lightOrigin = origin;
    this.weather = weatherOf[settings.weather];
    this.light = weatherLight(
      sceneLight(settings, minute * 60, this.palette.background, origin),
      this.weather,
    );
    if (settings !== previous) this.applyQuality(previous);
    this.buildTrees();
    this.applyLight();
    if (settings.style !== this.styles.selected) this.selectStyle();
  }

  /** Switches to the visual settings' style once its programs are compiled; until then the scene
   * draws in the style before (docs/decisions/2026-12-08-map-styles.md). */
  private selectStyle() {
    const style = this.visual.style;
    if (style === 'diorama') this.updateStyleExtras(true);
    void this.styles.select(style, this.scene, this.styleParts()).then(() => {
      this.canvas.dataset.style = this.styles.style;
      this.shadowView = '';
      this.invalidate();
    });
  }

  /** Resolves once `style` (by default the chosen one) draws; the capture tool waits for it
   * before the app's next frame has passed the visual settings on. */
  whenStyled(style = this.visual.style) {
    if (style !== this.styles.selected) {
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

  /** What each part of the scene is drawn as in a drawn style. */
  private styleParts(): StyleParts {
    const roots = new Map<Object3D, Element | 'station'>();
    const put = (o: Object3D | undefined, e: Element | 'station') => o && roots.set(o, e);
    put(this.ground, 'ground');
    put(this.surroundings, 'surroundings');
    put(this.buildings, 'building');
    put(this.footbridges, 'deck');
    for (const o of Object.values(this.walk ?? {})) put(o, 'walk');
    put(this.street?.group, 'furniture');
    put(this.vegetation?.group, 'tree');
    put(this.vehicles.group, 'vehicle');
    put(this.parkedCars?.group, 'vehicle');
    put(this.walkers.mesh, 'vehicle');
    put(this.rail?.group, 'rail');
    put(this.catenary?.group, 'rail');
    put(this.trains?.group, 'vehicle');
    put(this.stations?.group, 'station');
    put(this.tramStops?.group, 'station');
    put(this.aircraft?.group, 'aircraft');
    put(this.groundVehicles?.group, 'vehicle');
    put(this.content.getObjectByName('places'), 'place');
    return { roots, airside: this.geometry?.airside };
  }

  /** The diorama's extras within 1.5 km of the camera's target, built again once the target has
   * moved 500 m or the season changed. Seeded by each outline, so a rebuild moves nothing. */
  /** The diorama's extras round the orbit target, rebuilt 500 m on, a piece a frame: built at
   * once, they held a frame for up to 0.2 s (docs/findings/2026-12-11-camera-stall). */
  private updateStyleExtras(visible: boolean) {
    const features = this.source?.context?.features;
    if (!features || !this.geometry) return;
    const centre = { x: this.controls.target.x, y: this.controls.target.z };
    const season = foliageSeason(this.visual, this.lightOrigin);
    const latest = this.extrasBuild ?? this.styleExtras;
    if (
      !latest ||
      latest.season !== season ||
      Math.hypot(centre.x - latest.centre.x, centre.y - latest.centre.y) > 500
    ) {
      this.dropExtrasBuild();
      this.extrasBuild = {
        steps: this.styleExtrasSteps(features, centre, season),
        centre,
        season,
        ms: 0,
      };
    }
    const build = this.extrasBuild;
    if (build && !build.built) {
      const start = performance.now();
      const built = advance(build.steps, 4);
      build.ms += performance.now() - start;
      if (built) {
        build.built = built.value;
        void this.styles
          .prepare(built.value.group, this.scene, this.styles.selected, this.styleParts())
          .then(() => {
            build.ready = true;
            this.invalidate();
          });
      }
      this.invalidate();
    }
    if (build?.built && build.ready) {
      this.extrasBuild = undefined;
      const old = this.styleExtras;
      if (old) this.retire(() => disposeExtras(old), old.group);
      this.scene.add(build.built.group);
      this.styleExtras = build.built;
      this.canvas.dataset.styleExtrasMs = build.ms.toFixed(1);
      this.invalidate();
    }
    if (this.styleExtras) {
      this.styleExtras.group.visible = visible && this.surroundingsVisible && this.buildingsVisible;
      this.styleExtras.roofs.setNight(this.light.artificial);
    }
  }

  private *styleExtrasSteps(
    features: NonNullable<NonNullable<CityGeometry['context']>['features']>,
    centre: Vec2,
    season: StyleExtras['season'],
  ): Steps<StyleExtras> {
    const terrain = this.geometry!.heights.terrain;
    const groundAt = (x: number, z: number) => terrain.groundAt(x, z);
    const roofs = yield* rooftopPropsSteps(features, groundAt, centre, 1500);
    const plants = yield* greenerySteps(features, groundAt, centre, 1500, season);
    const group = new Group().add(roofs.group, plants.group);
    return { group, roofs, plants, centre, season };
  }

  /** Takes `group` out of the scene now and runs `dispose` after the frame is drawn. */
  private retire(dispose: () => void, group: Object3D) {
    group.removeFromParent();
    this.retired.push(dispose);
  }

  /** Drops the replacement being built; one built is disposed of (a build stopped half way has
   * made nothing that needs it, steps.ts). */
  private dropExtrasBuild() {
    const built = this.extrasBuild?.built;
    if (built) disposeExtras(built);
    this.extrasBuild = undefined;
  }

  private disposeStyleExtras() {
    this.dropExtrasBuild();
    if (this.styleExtras) disposeExtras(this.styleExtras);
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
    this.sun.shadow.radius = v.shadowSoft ? 3 : 1;
    // Each material applies the tone curve in its own shader: request every new program at once.
    const toneMapping = toneMappings[v.toneMapping];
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
    this.invalidate();
    this.light = weatherLight(
      sceneLight(this.visual, this.lightMinute * 60, palette.background, this.lightOrigin),
      this.weather,
    );
    if (this.city && this.source && this.builtPalette !== palette) this.recolour();
    this.applyLight();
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
    const rendered = withRoundaboutIslands(
      this.renderedTerrain ? source : { ...source, terrain: undefined },
    );
    this.invalidate();
    this.shadowView = '';
    // As after a rebuild, the next frame draws the rail paint from its mesh.
    this.rail?.paintCache.reset();
    this.builtPalette = palette;
    const places = this.content.getObjectByName('places') as Mesh;
    places.geometry.dispose();
    places.geometry = geometry.places = buildPlaces(city, rendered, geometry.heights, palette);
    // TASK-523: a place built round the camera draws its surroundings there only.
    const focused = focusSource(rendered, this.focus);
    const previous = geometry.context;
    previous.buildings.dispose();
    previous.detailedBuildings.dispose();
    const context = (geometry.context = buildMapContext(
      city,
      focused,
      geometry.heights,
      Boolean(rendered.terrain) || Boolean(this.focus),
      palette,
    ));
    const buildings = this.buildings!;
    buildings.geometry = this.buildingDetails ? context.detailedBuildings : context.buildings;
    buildings.material.dispose();
    buildings.material = snowy(buildingMaterial(palette.buildings.window), 1);
    buildings.material.side = DoubleSide;
    this.fadeBuildings();
    this.snowShown = undefined;
    this.canvas.dataset.contextBuildMs = context.buildMs.toFixed(1);
    if (rendered.terrain) {
      this.terrainGround!.opaque.dispose();
      this.terrainGround!.transparent.dispose();
      const surface = this.ground!.geometry.clone().translate(0, 0.015, 0);
      this.terrainGround = buildTerrainGround(surface, source.context?.features ?? [], palette);
      surface.dispose();
      context.ground.dispose();
      this.updateTerrainBackdrop();
    } else {
      previous.ground.dispose();
      if (this.focus) {
        context.ground.dispose();
        this.surroundings!.geometry.dispose();
        this.surroundings!.geometry = this.wideGround();
      } else this.surroundings!.geometry = context.ground;
    }
    if (this.water) {
      this.removeWater();
      this.water = this.addWater(focusSource(rendered, this.focus), palette);
    }
    const walk = this.walk!;
    walk.sidewalks.material.color.set(palette.walk.sidewalk);
    walk.footways.material.color.set(palette.walk.footway);
    walk.steps.material.color.set(palette.walk.steps);
    this.lotSurface!.material.color.set(palette.context.parking);
    this.ground!.material.color.set(palette.background);
    this.lightKey = '';
    this.canvas.dataset.paletteMs = (performance.now() - start).toFixed(1);
  }

  private applyLight() {
    const light = this.light;
    const key = `${lightKey(light)},${this.visual.shadows},${this.streetLightsVisible},${this.railVisible},${this.visual.weather}`;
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
    if (this.airfieldLights)
      this.canvas.dataset.airfieldLights = JSON.stringify(this.airfieldLights.counts());
    if (this.street) (this.street.heads.material as MeshLambertMaterial).emissiveIntensity = lamps;
    if (this.buildings) setBuildingLights(this.buildings.material, light.windows, light.windowGlow);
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
      mode: this.visual.mode,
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
    this.vehicles.setSnapshot(snapshot);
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
    if (this.geometry) this.walkers.setSnapshot(snapshot.walkers, this.geometry.heights);
    this.canvas.dataset.walkers = String(this.walkers.mesh.count);
    this.invalidate();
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
    const states = new Map<number, ReturnType<typeof signalLight>>();
    for (const head of this.geometry.heads) {
      const index = loaded?.index.node.get(this.city.nodes[head.node]!.id);
      const signal = index === undefined ? null : loaded!.nodes[index]!.signal;
      if (signal && !states.has(head.node))
        states.set(head.node, signalLight(signal, head.node, timeS, this.signalStates));
    }
    if (this.walkSignals?.update(timeS, loaded, this.signalStates)) this.invalidate();
    const key = [...states].map(([n, s]) => `${n}:${s.phase}:${s.state}:${s.next}`).join('|');
    if (key === this.lastSignalKey) return;
    this.lastSignalKey = key;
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
    this.rail?.setBelowGround(enabled);
    this.catenary?.setBelowGround(enabled);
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
  /** TASK-183: the Labels layer. */
  setLabels(visible: boolean) {
    if (!this.labels.setVisible(visible)) return;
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
    const water = buildWater(source.roads ?? {}, source.context?.features ?? [], palette);
    this.canvas.dataset.water = JSON.stringify(water.stats);
    if (water.empty) return undefined;
    this.content.add(water.body, water.footprint, water.surface);
    reflect(water.body);
    this.addPierFeet(water);
    reflect(...water.surface.children);
    setWaterWind(water.surface.geometry, waterWindOf(this.weather));
    this.waterWeather = this.weather;
    this.applyWater(water);
    return water;
  }
  /** TASK-512: with the reflective look, the bridge piers that stand in the water reach down into it
   * (TASK-488 lowered the water; the piers stop at the ground), so they meet their reflections. A
   * child of the reflective surface, so it shows with it and Low draws as before. */
  private addPierFeet(water: Water) {
    const feet = this.pierSpots.flatMap((pier) => {
      const level = waterLevelAt(water.levels, pier.x, pier.y);
      return level === undefined || pier.base <= level ? [] : [{ ...pier, level }];
    });
    if (!feet.length) return;
    const mesh = new InstancedMesh(
      new BoxGeometry(1.2, 1, 1.2),
      new MeshLambertMaterial({ color: PIER_COLOUR }),
      feet.length,
    );
    const transform = new Object3D();
    feet.forEach((foot, i) => {
      const bottom = foot.level - 0.6;
      transform.position.set(foot.x, (bottom + foot.base) / 2, foot.y);
      transform.scale.set(1, foot.base - bottom, 1);
      transform.updateMatrix();
      mesh.setMatrixAt(i, transform.matrix);
    });
    mesh.name = 'pier feet';
    mesh.castShadow = mesh.receiveShadow = true;
    water.surface.add(mesh);
  }
  /** The water shows with the surroundings; the ground, the flat context ground and the tiles skip
   * its footprint while it shows. Below ground it is translucent, as the ground is. */
  private applyWater(water = this.water) {
    const shown = !!water && this.surroundingsVisible;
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
    // TASK-509: and the rail cuttings' footprint, which marks the same stencil; TASK-519: and the
    // bank paths' cuts.
    const skip = shown || !!this.rail?.opensGround || this.bankCuts;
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
    const index =
      this.vehicles.poses.snapshot?.id.subarray(0, this.vehicles.mesh.count).indexOf(id) ?? -1;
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
    if (index !== null) return { kind: 'vehicle', id: this.vehicles.poses.snapshot!.id[index]! };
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

  render(elapsedS: number, timeS: number, playing: boolean) {
    const renderStart = performance.now();
    this.controls.update();
    this.followFocus();
    this.setSignals(timeS);
    if (this.city?.rail && this.trains && this.railVisible && this.trainTimeS !== timeS) {
      const snapshot = this.vehicles.poses.snapshot;
      const poses = snapshot?.rail?.trains ?? plannedTrains(this.city.rail, timeS).poses();
      this.trains.update(poses, this.belowGround, this.selectedTrain);
      this.stations?.update(timeS, displaySource(snapshot?.rail, this.statefulTrains));
      this.canvas.dataset.trains = String(poses.length);
      this.canvas.dataset.trams = String(poses.filter((p) => p.kind === 'tram').length);
      this.trainTimeS = timeS;
      this.invalidate();
    }
    if (import.meta.env.MODE === 'test') this.stations?.report(this.canvas, this.railVisible);
    const advancing = this.vehicleAgeS !== elapsedS;
    if (advancing && this.vehicles.mesh.count) this.invalidate();
    this.vehicleAgeS = elapsedS;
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
    // Labels settle by the clock (120 ms and three animation frames still), so a test capture's two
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
    // TASK-511: falling rain or snow draws every frame (held still under reduced motion); the
    // clouds drift with the simulation's clock.
    const weatherShown = this.plainStandard();
    if (
      weatherShown &&
      this.visual.precipitation &&
      this.weather.precipitation &&
      !this.reducedMotion?.matches
    )
      this.invalidate();
    if (weatherShown && this.visual.clouds && this.weather.clouds && timeS !== this.cloudTimeS)
      this.invalidate();
    if (!this.demand.consume(renderContinuously())) return;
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
      this.vehicles.animate(elapsedS, this.city, this.geometry.heights, this.vehicleDetail);
    const index =
      this.selectedId === null
        ? -1
        : (this.vehicles.poses.snapshot?.id
            .subarray(0, this.vehicles.mesh.count)
            .indexOf(this.selectedId) ?? -1);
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
      .concat(this.lightKey, this.styles.style);
    this.renderer.shadowMap.autoUpdate = !cacheShadows;
    if (shadowView !== this.shadowView) this.renderer.shadowMap.needsUpdate = true;
    this.shadowView = shadowView;
    if (this.styles.selected === 'diorama') this.updateStyleExtras(this.styles.style === 'diorama');
    else if (this.styleExtras || this.extrasBuild) this.disposeStyleExtras();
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
    const clouds = this.clouds.update(
      this.camera,
      this.weather,
      { timeS, focus, haze: hazy ? this.weather.visibilityM : 0 },
      plain && v.clouds,
    );
    const falling = this.precipitation.update(
      this.renderer,
      this.camera,
      this.reducedMotion?.matches ? 0 : now / 1000,
      plain && v.precipitation,
    );
    if (clouds !== cloudsShown || falling !== fallShown) this.compilePending = true;
    // TASK-513: the snow cover, in Standard with its switch on, while the weather has snow lying.
    const snow = plain && v.snowCover ? this.weather.snowCover : 0;
    snowUniforms.snowCover.value = snow;
    snowUniforms.snowColour.value.setHex(
      this.palette === mapPalettes.dark ? snowColours.dark : snowColours.light,
    );
    if (snow > 0 !== this.snowShown) {
      if (setSnow(this.content, snow > 0)) this.compilePending = true;
      this.snowShown = snow > 0;
    }
    const weatherState = JSON.stringify({
      weather: v.weather,
      clouds,
      precipitation: falling ? this.weather.precipitation : null,
      visibilityM: this.weather.visibilityM,
      snowCover: snow,
    });
    if (this.canvas.dataset.weather !== weatherState) this.canvas.dataset.weather = weatherState;
    this.updateWater(plain, now);
    // The cached rail paint is drawn to the screen as it is, past the tone curve, the haze and the
    // frame.
    const cachedRail = this.rail?.paintCache.update(
      this.renderer,
      this.camera,
      this.railVisible &&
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
    if (import.meta.env.MODE === 'test') this.timeGpu(() => this.drawScene());
    else this.drawScene();
    for (const dispose of this.retired.splice(0)) dispose();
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
      if (
        this.waterLook.scene &&
        this.reflection.update(
          this.renderer,
          this.scene,
          this.camera,
          this.waterLook.plane,
          this.reflectedView(),
          this.water?.levels,
        ) === 'deferred'
      )
        this.invalidate();
      if (import.meta.env.MODE === 'test')
        this.canvas.dataset.waterReflections = String(this.reflection.draws);
      if (this.framed) this.styles.drawStandard(this.scene, effects, this.labels.group);
      else if (this.styles.style === 'standard') this.renderer.render(this.scene, this.camera);
      else
        this.styles.draw(
          this.scene,
          this.light,
          this.sun,
          this.styleParts(),
          // A drawn style keeps its own sky, haze and grade; it takes the focal blur.
          v.focalBlur
            ? {
                effects: { ...effects, toneMapped: false },
                overlay: this.labels.group,
              }
            : undefined,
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

  /** TASK-512: the water's look for this frame: reflective only in Standard as the viewer sees it
   * (the drawn styles and the debug views keep the flat water), reflecting the scene where the
   * setting asks, mirrored in the level of the water nearest the orbit target. The waves move by
   * the clock, held still for a viewer who prefers reduced motion, and in tests unless the view
   * draws continuously, so pictures repeat. */
  private updateWater(plain: boolean, now: number) {
    const water = this.water,
      v = this.visual;
    const reflective = !!water && plain && v.water === 'reflective';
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
      this.footbridges?.visible,
      this.railVisible,
      this.belowGround,
    ].join();
  }

  /** TASK-510: whether Standard draws as the viewer sees it, with its effects; the drawn styles
   * keep their own sky and grade, and the debug views draw as before the effects. */
  private plainStandard() {
    const debug = this.debug;
    return (
      this.styles.style === 'standard' &&
      (!debug || (debug.rendered && debug.shading === 'normal' && !debug.overlays.wireframe))
    );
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
    const count = (array: ArrayLike<number> & { buffer: ArrayBufferLike; byteLength: number }) => {
      if (buffers.has(array.buffer)) return;
      buffers.add(array.buffer);
      bytes += array.byteLength;
    };
    const geometries = new Set<BufferGeometry>();
    this.scene.traverse((object) => {
      const geometry = (object as { geometry?: BufferGeometry }).geometry;
      if (!geometry?.isBufferGeometry || geometries.has(geometry)) return;
      geometries.add(geometry);
      for (const attribute of Object.values(geometry.attributes))
        if ('array' in attribute) count(attribute.array);
      if (geometry.index) count(geometry.index.array);
    });
    const { memory } = this.renderer.info;
    return {
      geometryMB: bytes / 1e6,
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

  private disposeContent() {
    this.disposeStyleExtras();
    this.rail?.paintCache.dispose();
    if (this.geometry && this.buildings) {
      const context = this.geometry.context;
      (this.buildings.geometry === context.buildings
        ? context.detailedBuildings
        : context.buildings
      ).dispose();
    }
    this.walk = undefined;
    if (this.terrainGround) {
      const { opaque, transparent } = this.terrainGround;
      (this.surroundings?.geometry === opaque ? transparent : opaque).dispose();
    }
    this.terrainGround = undefined;
    this.parkedCars?.destroy();
    this.parkedCars = undefined;
    disposeObject(this.content);
    this.content.clear();
    this.focused = [];
    this.water = undefined;
  }
  destroy() {
    this.canvas.removeEventListener('webglcontextrestored', this.restoreContext);
    this.observer.disconnect();
    this.controls.dispose();
    this.basemap?.destroy();
    this.disposeContent();
    for (const dispose of this.retired.splice(0)) dispose();
    this.vehicles.destroy();
    this.walkers.destroy();
    this.labels.destroy();
    this.styles.dispose();
    this.skyDome.dispose();
    this.reflection.dispose();
    this.clouds.dispose();
    this.precipitation.dispose();
    this.selection.geometry.dispose();
    this.selection.material.dispose();
    this.debugPasses?.dispose();
    this.sun.shadow.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
