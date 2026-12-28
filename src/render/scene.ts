import { withAllotmentAreas } from './allotments';
import { detailFocus } from './focus';
import { cityMarkingTheme } from '../schema/marking-theme';
import { markingThemes } from './style';
import {
  Application,
  Container,
  Graphics,
  Polygon,
  updateRenderGroupTransforms,
  type RenderGroup,
} from 'pixi.js';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import type { ContextFeature, Place } from '../schema';
import { cityGrades } from './grades';
import { Camera } from './camera';
import { FrameDemand, renderContinuously } from './frame-demand';
import type { DebugProjector } from './debug-canvas';
import { drawVegetation } from './layers/vegetation';
import type { placeTrees } from './vegetation';
import { placeDetailsSteps, type placeStreet } from './street';
import { drawStreet } from './layers/street';
import { drawContext } from './layers/context';
import { drawLandforms } from './layers/landforms';
import { maskPlaceShape, maskRoundaboutIslands, roundaboutDiscs } from './islands';
import { airsideAreas } from './airside-geometry';
import { airsideMarkings } from './airside-markings';
import { drawAirside, drawAirsidePaint } from './layers/airside';
import { drawRail } from './layers/rail';
import { catenaryZooms, drawCatenary } from './layers/catenary';
import { drawMonorail } from './monorail';
import { drawPower } from './layers/power';
import { catenary } from '../network/catenary';
import { drawTrains, pickTrain, trainLayers } from './layers/trains';
import { Aircraft2D, pickAircraft } from './layers/aircraft';
import { GroundVehicles2D } from './layers/ground-vehicles';
import { GroundVehicleTracks, shownVehicle } from './ground-vehicles';
import { AircraftPoseTrack } from './aircraft-pose';
import { apronLayout, JetBridgeStates } from './apron';
import { AirfieldLights2D } from './layers/airfield-lights';
import { boxOf, type Box } from '../geo/polyline';
import { drawStations } from './layers/stations';
import { createLabelLayer } from './layers/labels';
import { labelCandidates, labelLayersOf, Occupancy } from './labels';
import {
  airportWords,
  describeAircraft,
  describeTrain,
  type VehicleLabelKind,
} from './vehicle-describe';
import type { VehicleAnchor } from './vehicle-labels';
import { trackGrade } from '../network/rail';
import { drawTramStops } from './layers/tram-stops';
import { drawBusLines, noBusLines } from './layers/bus-lines';
import { drawBusStops } from './layers/bus-stops';
import { busLineShapes } from './bus-lines';
import {
  busStopPoint,
  noBusStops,
  pickBusStop,
  placeBusStops,
  type BusStopPlacement,
} from './bus-stops';
import { noTramStops, placeTramStops } from './tram-stops';
import { drawLevelCrossings } from './layers/level-crossings';
import { noLevelCrossings } from './level-crossings';
import { displaySource, noFurniture, placeStationFurniture } from './station-furniture';
import { trainTimetable, type TrainPose } from '../network/trains';
import { plannedTrains } from '../network/trams';
import { railGeometry, pickRail } from './rail-geometry';
import { drawLots } from './layers/stalls';
import { forgetWalkGeometry, walkGeometry, walkGeometrySteps } from './walk-geometry';
import { advance } from '../render3d/steps';
import { walkStatesOn } from './walk-states';
import { SIDE_BY_SIDE_EDGE_M, sideBySideEdges } from './side-by-side';
import { drawWalk } from './layers/walk';
import { drawHillshade } from './layers/hillshade';
import { drawEditOverlay, type EditOverlay } from './layers/edit-overlay';
import { drawJunctionMarkings } from './layers/junction-markings';
import { drawJunction, drawRoadJoins, roadStrip } from './layers/nodes';
import { drawRoute, drawSelection } from './layers/overlay';
import { drawMultiSelection } from './layers/overlay';
import { HeatLayer } from './layers/heat';
import { drawPlaces } from './layers/places';
import { drawParking } from './layers/parking';
import { drawMovementArrow, drawRoad, drawCrossings, updateZoomFade } from './layers/roads';
import { drawTransitions } from './layers/transitions';
import { paintedCity } from './road-paint';
import { drawSignal } from './layers/signals';
import {
  createWalkerLayer,
  drawWalkerRoute,
  drawWalkers,
  drawWalkSignals,
  type WalkerLayer,
} from './layers/walkers';
import { drawSigns } from './layers/signs';
import { DeckCoverage, deckCover, DeckGhosts, drawGradeShadows } from './layers/shadows';
import { Tiles } from './layers/tiles';
import { createVehicleLayer, offView, Vehicles } from './layers/vehicles';
import { carried } from './follow';
import { ParkedCars } from './layers/parked-cars';
import { stripTicks } from './strip-geometry';
import { createPicker, pickParking, pickVehicle } from './picking';
import { mapPalettes, style, type MapPalette } from './style';
import { drawSignalPreview } from './layers/signal-preview';
import { NightLayer, tinted } from './layers/night';
import {
  defaultVisual,
  mapVisual,
  lightKey,
  platformLights,
  sceneLight,
  type VisualSettings,
} from './lighting';
import type { LonLat } from '../geo/projection';
import type {
  AircraftPose,
  Pick,
  CityGeometry,
  Scene,
  SignalStates,
  WalkerSnapshot,
} from './types';
import { defaultLayers, type LayerVisibility } from './types';
import { slimGraphics } from './slim-graphics';
import { rasterStamp as stampOf, rasterStep, TerrainRaster, tiledLayersOf } from './terrain-raster';
import { drawnSize, TiledGraphics, type ViewBox } from './tiled-graphics';

/** TASK-523: maps larger than this build their tiled layers near the view only. */
const STREAM_TILES_M = 3000;
/** TASK-523: the time a frame spends building tiles, at most (one tile a layer at least). */
const TILE_BUDGET_MS = 8;
/** TASK-523: the milliseconds a frame a moved walk detail's drawing is worked out. */
const WALK_MOVE_MS = 6;
/** TASK-523: streamed tiles join the stage at most this often (the first at once); see
 * `TiledGraphics.update`. */
const TILE_ATTACH_MS = 250;
/** TASK-523: the zooms (pixels a metre) below which a streamed map draws, builds and tessellates
 * none of a layer whose parts are under a pixel across there: the place connectors' dots (1.4 m),
 * and the sidewalk and footway paving (about 2.5 m). Smaller maps draw them at every zoom. */
const CONNECTOR_ZOOM = 0.7,
  PAVING_ZOOM = 0.4;
/** TASK-523: the screen pixels a metre (device pixels) up to which a streamed map's terrain draws
 * from rasters (`TerrainRaster`), at the power of two at or above the zoom's: on the Lübeck
 * region's 2 km cells at most 500 texture pixels a side. */
const RASTER_MAX_DEVICE_ZOOM = 0.25;
/** TASK-523: the GPU bytes the terrain rasters hold at most (all grades): past it, detail cells
 * away from the view go, the longest unseen first, and the cells beyond the view are not
 * prefetched. The view's own cells are always drawn. */
const RASTER_BUDGET_BYTES = 96e6;
/** TASK-523: how long the zoom rests before the rasters' detail is drawn at its step (a wheel
 * gesture's steps come up to some 1.5 s apart). */
const RASTER_SETTLE_MS = 2000;
const everywhere: ViewBox = { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity };
const grown = (box: ViewBox, by: number): ViewBox => ({
  minX: box.minX - by,
  minY: box.minY - by,
  maxX: box.maxX + by,
  maxY: box.maxY + by,
});

export function orderedLayers(layers: readonly number[]): number[] {
  return [...new Set([0, ...layers])].sort((a, b) => a - b);
}

export function pickThroughNode(
  city: CompiledCity,
  point: Vec2,
  zoom: number,
  grades: number[],
  minimumGrade: number,
) {
  let selected: CompiledCity['nodes'][number] | undefined;
  let closest = Infinity;
  for (const node of city.nodes) {
    if (node.outline.length || !node.movements.length || grades[node.idx]! < minimumGrade) continue;
    const distance = Math.hypot(point.x - node.pos.x, point.y - node.pos.y);
    if (distance > 6 / zoom || (grades[node.idx] === minimumGrade && distance >= closest)) continue;
    selected = node;
    minimumGrade = grades[node.idx]!;
    closest = distance;
  }
  return selected;
}

export function createGrade(layer: number) {
  const group = new Container();
  const terrain = new Container();
  const surfaces = new TiledGraphics();
  const rail = new TiledGraphics();
  const railDetail = new TiledGraphics();
  const trains = new Graphics();
  const tram = new TiledGraphics();
  const sidewalks = new TiledGraphics();
  const footways = new TiledGraphics();
  const markings = new TiledGraphics();
  const nodes = new TiledGraphics();
  const guides = new TiledGraphics();
  const arrows = new TiledGraphics();
  const crossings = new TiledGraphics();
  const places = new Graphics();
  // TASK-167: place tints sit under the road surfaces at every zoom; outlines of lots and point
  // markers stay in `places` above.
  const placeFills = new TiledGraphics();
  const connectors = new TiledGraphics();
  const signals = new Container();
  signals.isRenderGroup = true;
  const vehicles = createVehicleLayer();
  const walkers = createWalkerLayer();
  const parkedCars = createVehicleLayer();
  const bands = new TiledGraphics();
  const slotTicks = new TiledGraphics();
  terrain.addChild(
    placeFills,
    rail,
    railDetail,
    footways,
    sidewalks,
    bands,
    surfaces,
    slotTicks,
    markings,
    arrows,
    nodes,
    tram,
    guides,
    crossings,
  );
  group.addChild(
    terrain,
    connectors,
    places,
    signals,
    parkedCars.container,
    vehicles.container,
    trains,
    walkers.container,
  );
  return {
    layer,
    group,
    terrain,
    surfaces,
    sidewalks,
    rail,
    railDetail,
    trains,
    footways,
    tram,
    markings,
    nodes,
    guides,
    arrows,
    crossings,
    places,
    placeFills,
    connectors,
    signals,
    vehicles,
    walkers,
    parkedCars,
    bands,
    slotTicks,
    terrainSize: 0,
    cacheResolution: 0,
  };
}

/** TASK-548: what a draw does to a render group's update lists, for the map while it is hidden
 *  (the 3D view shows). Pixi keeps every object added since its last draw in them, so a hidden
 *  map whose city kept being replaced (the Building lab) kept every city before; a change of
 *  structure has the next draw rebuild its instructions, which is when Pixi drops the list of
 *  changed views too. */
function settleHidden(group: RenderGroup) {
  if (group.structureDidChange) {
    group.childrenRenderablesToUpdate.list.length = 0;
    group.childrenRenderablesToUpdate.index = 0;
  }
  updateRenderGroupTransforms(group);
  for (const child of group.renderGroupChildren) settleHidden(child);
}

export function createScene(canvas: HTMLCanvasElement): Scene & {
  setVehicleGeometry(city: CompiledCity, laneChangeDurationS: number): void;
  /** `motionTimeS`: the moment shown (TASK-523), timetabled trains drawn at it while playing. */
  animateVehicles(elapsedS: number, playing?: boolean, motionTimeS?: number): void;
  setWalkerRoute(links: readonly number[] | null): void;
  setLighting(settings: VisualSettings, timeS: number, origin?: LonLat): void;
  setMapPalette(palette: MapPalette): void;
  /** TASK-400: whether the scene draws (Rendered view); off, only the canvas, the selection and
   *  the edit overlays remain under the debug overlays. */
  setDebugScene(rendered: boolean): void;
  debugProjector(): DebugProjector;
  /** TASK-400: the last frame's draw calls and triangles, and the GPU's textures and buffers. */
  debugStats(): { calls: number; triangles: number; textures: number; buffers: number };
  /** TASK-711: the trains and aircraft drawn whose kind is in `kinds`, on screen, with their
   *  words and the map's metres per pixel. */
  vehicleLabelAnchors(kinds: ReadonlySet<VehicleLabelKind>): VehicleAnchor[];
  /** TASK-711: what the vehicle labels keep clear of: the names shown that rank above them. */
  vehicleLabelObstacles(): Occupancy;
} {
  const app = new Application();
  const demand = new FrameDemand();
  const invalidate = demand.invalidate;
  let active = true;
  let animation = 0;
  let vehicleAgeS = 0;
  let previewLoaded: CompiledCity | null | undefined;
  let previewTimeS = NaN;
  let previewNode: string | null = null;
  const world = new Container();
  world.eventMode = 'none';
  const map = new Container();
  const routeOverlay = new Graphics();
  const walkerRoute = new Graphics();
  const lineOverlay = new Container();
  const selectionOverlay = new Graphics();
  const multiSelectionOverlay = new Graphics();
  const vehicleRing = new Graphics()
    .circle(0, 0, 6)
    .stroke({ width: 1.25, color: style.selection });
  vehicleRing.visible = false;
  const heatOverlay = new Graphics();
  const heat = new HeatLayer();
  const difference = new Graphics();
  let differenceCount = 0;
  heatOverlay.addChild(heat.roads, heat.queues);
  const disconnectedOverlay = new Graphics();
  const signalPreview = new Graphics();
  const parking = new Graphics();
  // TASK-163: the evening tint and lights sit over the map, under selection and overlays.
  const labels = createLabelLayer();
  const night = new NightLayer();
  // TASK-301: airfield and aircraft lights, with the evening's other glows.
  const airfieldLights = new AirfieldLights2D(night.textures.glow);
  night.container.addChild(airfieldLights.container);
  let lighting = defaultVisual;
  let lightMinute = 0;
  let lightOrigin: LonLat | undefined;
  let light = sceneLight(defaultVisual, 0);
  let drawnLight = '';
  // TASK-298: aircraft over the map, under the evening tint.
  const aircraft = new Aircraft2D();
  let aircraftPoses: AircraftPose[] = [];
  let aircraftTracks = new Map<number, AircraftPoseTrack>();
  let aircraftPlaying = false;
  let mapBounds: Box | null = null;
  // TASK-466: the edge of the 2D aircraft and ground vehicle layers (and aircraft picking): the
  // map's, widened to the airside's nodes and stands (a generated airport has no road south of its
  // terminal). Jet bridges are drawn unbounded.
  let airsideBounds: Box | null = null;
  // TASK-315: jet bridges, docked by the aircraft snapshot.
  let jetBridges: JetBridgeStates | null = null;
  let aircraftTimeS = 0;
  // TASK-316: airside ground vehicles, under the aircraft.
  const groundVehicles = new GroundVehicles2D();
  const groundTracks = new GroundVehicleTracks();
  const redrawGroundVehicles = () => {
    const byId = new Map(aircraftPoses.map((p) => [p.id, p]));
    const shown = groundTracks.poses.filter((p) => shownVehicle(p, byId));
    groundVehicles.draw(shown, airsideBounds);
    canvas.dataset.groundVehicles = String(shown.length);
  };
  const redrawAircraft = () => {
    redrawGroundVehicles();
    aircraft.draw(
      aircraftPoses,
      airsideBounds,
      selection?.kind === 'aircraft' ? selection.id : null,
      city?.airside,
      jetBridges ? { states: jetBridges, timeS: aircraftTimeS } : undefined,
    );
    canvas.dataset.aircraft = String(
      aircraftPoses.filter(
        (p) =>
          airsideBounds &&
          p.x >= airsideBounds.minX &&
          p.x <= airsideBounds.maxX &&
          p.y >= airsideBounds.minY &&
          p.y <= airsideBounds.maxY,
      ).length,
    );
  };
  // Power lines over every grade (their wires pass over bridges), under the labels.
  const powerLayer = new Container();
  let power: ReturnType<typeof drawPower>;
  const updatePower = () => {
    powerLayer.visible = layerVisibility.context;
    power?.update(camera.zoom);
  };
  const redrawPower = () => {
    for (const child of powerLayer.removeChildren()) child.destroy({ children: true });
    power = drawPower(contextFeatures, palette);
    if (power) powerLayer.addChild(power.container);
    canvas.dataset.power = power ? JSON.stringify(power.counts) : '';
    updatePower();
  };
  world.addChild(
    map,
    powerLayer,
    groundVehicles.container,
    aircraft.container,
    night.container,
    lineOverlay,
    labels.container,
    routeOverlay,
    walkerRoute,
    selectionOverlay,
    vehicleRing,
    heatOverlay,
  );
  world.addChild(multiSelectionOverlay);
  world.addChild(disconnectedOverlay, signalPreview, parking);
  const editOverlay = new Graphics();
  let editPreview: EditOverlay | null = null;
  world.addChild(editOverlay);
  app.stage.addChild(world);

  const vehicles = new Vehicles();
  const parkedCars = new ParkedCars();
  let surroundings: ReturnType<typeof drawContext> | undefined;
  // Cliffs, summits and rocks (layers/landforms.ts): none where the place has none.
  let landforms: ReturnType<typeof drawLandforms> | undefined;
  const updateLandforms = () => landforms?.update(camera.zoom, layerVisibility.context);
  /** Draws the landforms of `features` in `palette`: the ground part over the street grade's
   * place tints, with the walls; the symbols above its places. */
  const placeLandforms = (features: readonly ContextFeature[]) => {
    landforms?.destroy();
    landforms = drawLandforms(features, palette);
    if (!landforms) return;
    if (!surroundings) {
      landforms.destroy();
      return void (landforms = undefined);
    }
    const walls = surroundings.walls.parent!;
    walls.addChildAt(landforms.ground, walls.getChildIndex(surroundings.walls) + 1);
    const street = visibleGrades.find((grade) => grade.layer === 0)!;
    street.group.addChildAt(landforms.markers, street.group.getChildIndex(street.places) + 1);
    updateLandforms();
  };
  let lots: ReturnType<typeof drawLots> | undefined;
  // TASK-166: the canvas, land use, buildings, lots, place tints and paving follow the appearance.
  let palette = mapPalettes.light;
  let contextFeatures: readonly ContextFeature[] = [];
  let airsidePaint: Graphics | undefined;
  let hillshade: ReturnType<typeof drawHillshade> | undefined;
  let contextCount = 0;
  let vegetation: ReturnType<typeof drawVegetation> | undefined;
  let furniture: ReturnType<typeof drawStreet> = [];
  let furnitureCounts: ReturnType<typeof placeStreet>['counts'] | undefined;
  let treeCounts: ReturnType<typeof placeTrees>['counts'] | undefined;
  let city: CompiledCity | undefined;
  let trainPoses: TrainPose[] = [];
  let trainTimeS = 0;
  /** TASK-710: the moment `trainPoses` are of (a snapshot's or `trainTimeS`), and the shown one. */
  let trainPosesS = 0;
  let shownS = 0;
  let statefulTrains = false;
  let trainsVisible = true;
  let stations: ReturnType<typeof drawStations> | undefined;
  let tramStops: ReturnType<typeof drawTramStops> | undefined;
  let busPlacements: BusStopPlacement[] = [];
  let busStops: ReturnType<typeof drawBusStops> | undefined;
  let busLines: ReturnType<typeof drawBusLines> | undefined;
  let levelCrossings: ReturnType<typeof drawLevelCrossings> | undefined;
  let crossingStates: Uint8Array | undefined;
  let overhead: { grades: ReturnType<typeof drawCatenary>; counts: string } | undefined;
  /** The guideways' bands (monorail.ts), shown with the rail layer. */
  let guideways: Container[] = [];
  /** TASK-134: overhead lines with Rail and Overhead lines on; supports and wires by zoom. */
  const updateCatenary = () => {
    const visible = layerVisibility.rail && layerVisibility.overheadLines;
    for (const { container, supports, wires } of overhead?.grades.values() ?? []) {
      container.visible = visible;
      supports.visible = camera.zoom >= catenaryZooms.supports;
      wires.visible = camera.zoom >= catenaryZooms.wires;
    }
    canvas.dataset.catenary = visible && overhead ? overhead.counts : '';
  };
  const drawSelected = (of: CompiledCity) => {
    const stop = selection?.kind === 'busStop' ? selection.stop : null;
    drawSelection(
      selectionOverlay,
      of,
      shapes,
      selection,
      camera.zoom,
      stop === null
        ? null
        : (busPlacements.find((p) => p.stop === stop)?.sign ??
            busStopPoint(of, sourceGeometry, stop)),
    );
  };
  const updateStations = () => {
    busStops?.update(camera.zoom, layerVisibility.busStops);
    busLines?.update(camera.zoom, layerVisibility.busLines);
    levelCrossings?.update(camera.zoom, layerVisibility.rail);
    canvas.dataset.levelCrossings = JSON.stringify(
      layerVisibility.rail && levelCrossings ? levelCrossings.counts : noLevelCrossings,
    );
    canvas.dataset.levelCrossingStates = JSON.stringify(
      layerVisibility.rail ? Array.from(crossingStates ?? []) : [],
    );
    if (!stations) return;
    const a = camera.screenToWorld({ x: 0, y: 0 }),
      b = camera.screenToWorld({ x: app.screen.width, y: app.screen.height });
    const view = { minX: a.x, minY: a.y, maxX: b.x, maxY: b.y };
    stations.setSource(displaySource(vehicles.snapshot?.rail, statefulTrains));
    stations.update(camera.zoom, view, trainTimeS, layerVisibility.rail);
    tramStops?.update(camera.zoom, view, layerVisibility.rail);
    if (import.meta.env.MODE === 'test') {
      canvas.dataset.tramStopLabels = String(tramStops?.labelCount ?? 0);
      canvas.dataset.stationLabels = String(stations.labelCount);
      canvas.dataset.stationDisplays = JSON.stringify(
        layerVisibility.rail ? stations.displayTexts(trainTimeS) : [],
      );
    }
  };
  const updateLabels = () => {
    const a = camera.screenToWorld({ x: 0, y: 0 }),
      b = camera.screenToWorld({ x: app.screen.width, y: app.screen.height });
    labels.update(
      camera.zoom,
      { minX: a.x, minY: a.y, maxX: b.x, maxY: b.y },
      labelLayersOf(layerVisibility),
      app.renderer,
    );
    if (import.meta.env.MODE === 'test') canvas.dataset.labels = JSON.stringify(labels.counts);
  };
  const updateTrainPoses = () => {
    if (!layerVisibility.rail) return;
    const controlled = vehicles.snapshot?.rail;
    trainPoses =
      controlled?.trains ?? (city?.rail ? plannedTrains(city.rail, trainTimeS).poses() : []);
    trainPosesS = controlled?.trains ? vehicles.snapshot!.timeS : trainTimeS;
    redrawTrains();
  };
  const redrawTrains = () => {
    if (!city?.rail) return;
    drawTrains(
      trainLayers(visibleGrades),
      city.rail,
      trainPoses,
      selection?.kind === 'train' ? selection.id : null,
    );
    canvas.dataset.trains = String(layerVisibility.rail ? trainPoses.length : 0);
    canvas.dataset.trams = String(
      layerVisibility.rail ? trainPoses.filter((p) => p.kind === 'tram').length : 0,
    );
  };
  let parkingCounts: ArrayLike<number> | null = null;
  /** The parking changed while it did not show (the 3D view, or the layer off; TASK-523): drawn
   * when it shows again. */
  let parkingStale = false;
  /** The zoom the parking was last drawn at (its squares and outlines keep a screen size). */
  let parkingZoom = NaN;
  /** TASK-523: every lot drawn again only where it shows: in the active 2D view with the layer on
   * (off by default); otherwise drawn when it next shows. A pan keeps the drawing. */
  const redrawParking = () => {
    if (!city) return;
    if (!active || !parking.visible) {
      parkingStale = true;
      return;
    }
    parkingStale = false;
    parkingZoom = camera.zoom;
    drawParking(parking, city, parkingCounts, camera.zoom);
  };
  let tiles: Tiles | undefined;
  let tilesEnabled = defaultLayers.basemap;
  let sourceGeometry: CityGeometry | undefined;
  let shapes: Place['shape'][] = [];
  let staticPick: ReturnType<typeof createPicker> | undefined;
  let updateSignals: ((timeS: number, states?: SignalStates) => void)[] = [];
  let updatePlaces: ((zoom: number) => void) | undefined;
  let redrawPlaces = () => {};
  let redrawWalk = () => {};
  /** TASK-523: draws the walk of a moved walk detail (`withWalkDetail`). */
  let moveWalkDetail: (next: CompiledCity) => void = () => {};
  /** TASK-523: a moved walk detail's drawing, worked out a few milliseconds a frame (the old one
   * stays up meanwhile); it ends in the step that puts the new one up, in one frame. */
  let walkMove: Generator<unknown, () => void, unknown> | undefined;
  let drawnWalk: CompiledCity['walk'] | undefined;
  /** A walk detail moved while the map was hidden (3D shown): drawn when it is shown again. */
  let hiddenWalkMove: CompiledCity | undefined;
  let pendingDetails: (() => Generator) | undefined;
  /** TASK-529: the details (trees, street furniture, the walk) drawn in parts. */
  function* buildDetails() {
    const details = pendingDetails;
    pendingDetails = undefined;
    if (details) yield* details();
  }
  function drawDetails() {
    for (const part of buildDetails()) void part;
  }
  let layerVisibility: LayerVisibility = defaultLayers;
  let visibleGrades: ReturnType<typeof createGrade>[] = [];
  let walkerLayers = new Map<number, WalkerLayer>();
  let walkerSnapshot: WalkerSnapshot | undefined;
  let selectedWalker = -1;
  let drawnWalkers = false;
  const redrawWalkers = () => {
    // Without test pedestrians the layers stay empty: nothing to clear or draw.
    if (!walkerSnapshot && !drawnWalkers) return;
    drawWalkers(walkerLayers, walkerSnapshot, camera.zoom, selectedWalker);
    drawnWalkers = !!walkerSnapshot;
  };
  let gradeShadows: ReturnType<typeof drawGradeShadows>[] = [];
  let ghosts: DeckGhosts[] = [];
  let rebuildShadows = () => {};

  let redrawTerrain = () => {};

  // TASK-523: the map's tiled layers. A map larger than STREAM_TILES_M builds only the tiles near
  // the view, a few milliseconds' worth a frame, and destroys those far from it; a smaller one
  // builds them all at its first frame.
  let tiledLayers: TiledGraphics[] = [];
  let streamTiles = false;
  let tilesWaiting = false;
  let firstTiled = 0;
  let tilesAttachedAt = -Infinity;
  /** TASK-523: by grade, its terrain's overview rasters (streamed maps only). */
  const rasters = new Map<ReturnType<typeof createGrade>, TerrainRaster>();
  /** TASK-523: the rasters' resolutions for this frame. `resolution` is the zoom's quarter-octave
   * step (0 past the raster zooms: the rasters hide at once, the vector tiles take over), counted
   * from the first zoom the rasters were wanted at (the fitted view's: `rasterStep`), the base's
   * resolution. `detail` is the zoom itself once it has rested RASTER_SETTLE_MS, drawn for the
   * cells in view texel for pixel (coordinator, 15 Dec: only 1:1 is as sharp as the vector map); a
   * zoom gesture draws nothing for the zooms it passes through, and shows the cells drawn already. */
  let rasterZoom = NaN;
  let rasterZoomAt = -Infinity;
  let settledZoom = 0;
  let rasterAnchor = 0;
  function rasterResolution(now: number): {
    resolution: number;
    detail: number;
    rested: boolean;
  } {
    const device = camera.zoom * window.devicePixelRatio;
    const inRange = device > 0 && device <= RASTER_MAX_DEVICE_ZOOM;
    if (inRange && !rasterAnchor) rasterAnchor = device;
    const resolution = inRange ? rasterStep(device, rasterAnchor) : 0;
    if (camera.zoom !== rasterZoom) {
      rasterZoom = camera.zoom;
      rasterZoomAt = now;
    }
    const rested = now - rasterZoomAt >= RASTER_SETTLE_MS;
    if (!resolution) settledZoom = 0;
    else if (rested) settledZoom = device;
    return { resolution, detail: settledZoom, rested };
  }
  /** The visual inputs of the rasters beyond the terrain's drawing: the map's palette (its
   * theme) and the screen's pixel ratio. The night tint is the map's, applied over the rasters
   * as over the tiles, so a raster holds none. */
  let paletteStamp = 0;
  const rasterStamp = () => stampOf(paletteStamp, window.devicePixelRatio);
  /** Test builds: whether rasters were being drawn at the last frame (a burst's end is logged). */
  let wasRastering = false;
  /** Every tiled layer of the map, those of a terrain waiting off the stage behind its raster
   * (`TerrainRaster.show`) too. */
  const mapTiled = () => tiledLayersOf(map, rasters.values());
  /** The overview's resolution: the lowest step the rasters were asked for (the fitted view's).
   * Every cell is kept at it through the zooms above. */
  let floorResolution = Infinity;
  function dropRasters() {
    for (const raster of rasters.values()) raster.destroy();
    rasters.clear();
    floorResolution = Infinity;
    rasterAnchor = 0;
  }
  function updateTiledLayers(): boolean {
    let near: ViewBox | null = null;
    let keep: ViewBox | null = null;
    let view: ViewBox | null = null;
    if (streamTiles) {
      const a = camera.screenToWorld({ x: 0, y: 0 }),
        b = camera.screenToWorld({ x: app.screen.width, y: app.screen.height });
      view = {
        minX: Math.min(a.x, b.x),
        minY: Math.min(a.y, b.y),
        maxX: Math.max(a.x, b.x),
        maxY: Math.max(a.y, b.y),
      };
      const side = Math.max(view.maxX - view.minX, view.maxY - view.minY);
      near = grown(view, side * 0.25);
      keep = grown(view, side);
    }
    const start = performance.now();
    let changed = false;
    // A streamed map's terrain at overview zoom: its rasters, built a few cells a frame, stand in
    // for its tiles, which are left to them.
    const rastered = new Set<TiledGraphics>();
    let rastering = false;
    const { resolution, detail, rested } =
      streamTiles && near ? rasterResolution(start) : { resolution: 0, detail: 0, rested: true };
    // The base follows a zoom out past it once the zoom rests (the first at once: the overview).
    if (resolution && (rested || floorResolution === Infinity))
      floorResolution = Math.min(floorResolution, resolution);
    const base = Math.min(floorResolution, resolution || Infinity);
    for (const grade of visibleGrades) {
      let raster = rasters.get(grade);
      if (!resolution) {
        if (raster?.active) {
          raster.hide();
          changed = true;
        }
        continue;
      }
      if (!raster) rasters.set(grade, (raster = new TerrainRaster(grade.terrain)));
      if (!raster.active) {
        raster.show();
        changed = true;
      }
      const spent = performance.now() - start;
      // The textures stay within RASTER_BUDGET_BYTES, all grades' together.
      let others = 0;
      for (const other of rasters.values()) if (other !== raster) others += other.bytes;
      const step = raster.step(
        app.renderer,
        {
          view: view!,
          near: near!,
          base: floorResolution,
          detail: Math.max(detail, floorResolution),
          drawDetail: rested,
          budgetBytes: RASTER_BUDGET_BYTES - others,
          device: camera.zoom * window.devicePixelRatio,
        },
        Math.max(0, TILE_BUDGET_MS - spent),
        rasterStamp(),
      );
      if (step.changed) changed = true;
      if (step.pending) rastering = true;
      for (const layer of raster.layers) rastered.add(layer);
    }
    // A zoom above the base still resting keeps frames coming, so its detail is drawn once it
    // has rested.
    if (resolution && !rested && camera.zoom * window.devicePixelRatio > base) rastering = true;
    if (import.meta.env.MODE === 'test' && wasRastering !== rastering) {
      wasRastering = rastering;
      const all = [...rasters.values()];
      const sum = (key: keyof TerrainRaster['stats']) =>
        all.reduce((n, raster) => n + raster.stats[key], 0);
      const checks = sum('checks');
      console.debug(
        '[raster]',
        rastering ? 'drawing' : 'drawn',
        JSON.stringify({
          cells: sum('drawn'),
          base: sum('drawnBase'),
          detail: sum('drawnDetail'),
          stale: sum('stale'),
          staleCells: sum('staleCells'),
          shed: sum('shed'),
          mb: Math.round(all.reduce((n, raster) => n + raster.bytes, 0) / 1e6),
          resolution,
          detailStep: detail,
          checks,
          checkMs: checks ? +(sum('checkMs') / checks).toFixed(2) : 0,
          checkMaxMs: +Math.max(0, ...all.map((raster) => raster.stats.checkMaxMs)).toFixed(2),
        }),
      );
    }
    // Round the layers, so no layer waits behind another's tiles every frame.
    firstTiled = (firstTiled + 1) % Math.max(1, tiledLayers.length);
    for (let i = 0; i < tiledLayers.length; i++) {
      const layer = tiledLayers[(firstTiled + i) % tiledLayers.length]!;
      if (rastered.has(layer)) continue;
      const spent = performance.now() - start;
      const building = !streamTiles || spent < TILE_BUDGET_MS;
      // Not streaming, every tile stays: a null `keep` would release them all each frame.
      if (
        layer.update(
          building ? (near ?? everywhere) : null,
          keep ?? everywhere,
          TILE_BUDGET_MS - spent,
          !streamTiles,
        )
      )
        changed = true;
    }
    const building =
      rastering ||
      (streamTiles &&
        tiledLayers.some((layer) => !rastered.has(layer) && layer.pendingNear(near!)));
    // Streamed tiles join in batches: the first after a pause at once (the view's center, built
    // first), then every TILE_ATTACH_MS, and the last when none is left to build.
    if (streamTiles && (!building || start - tilesAttachedAt >= TILE_ATTACH_MS)) {
      let attached = false;
      for (const layer of tiledLayers) if (layer.attach()) attached = true;
      if (attached) {
        changed = true;
        tilesAttachedAt = start;
      }
    }
    tilesWaiting = building || tiledLayers.some((layer) => layer.waiting);
    if (changed)
      for (const grade of visibleGrades)
        if (grade.cacheResolution) grade.terrain.updateCacheTexture();
    if (import.meta.env.MODE === 'test') {
      const counts = tiledLayers.map((layer) => layer.counts);
      canvas.dataset.tiles = JSON.stringify({
        tiles: counts.reduce((n, c) => n + c.tiles, 0),
        built: counts.reduce((n, c) => n + c.built, 0),
        recordedMB: Math.round(tiledLayers.reduce((n, layer) => n + layer.recordedBytes, 0) / 1e6),
        rasterMB: Math.round([...rasters.values()].reduce((n, r) => n + r.bytes, 0) / 1e6),
        rasterDrawn: [...rasters.values()].reduce((n, r) => n + r.stats.drawn, 0),
        rastered: resolution,
        waiting: tilesWaiting,
      });
    }
    return changed;
  }

  /** Whether a streamed map's layer of parts drawn at `zoom` and above is under a pixel here. */
  const subPixel = (zoom: number) => streamTiles && camera.zoom < zoom;
  function showPaving(grade: (typeof visibleGrades)[number]) {
    const paving = !subPixel(PAVING_ZOOM);
    const sidewalks = layerVisibility.sidewalks && paving,
      footways = layerVisibility.footways && paving;
    if (grade.sidewalks.visible !== sidewalks || grade.footways.visible !== footways) {
      grade.sidewalks.visible = sidewalks;
      grade.footways.visible = footways;
      grade.terrain.updateCacheTexture();
    }
  }
  function updateTerrainCache() {
    for (const grade of visibleGrades) grade.slotTicks.alpha = Math.min(1, camera.zoom / 1.5);
    if (lots) lots.stalls.alpha = Math.min(1, camera.zoom / 1.5);
    // At overview zoom both markings and arrows are invisible. Rasterize the static
    // terrain once at a power-of-two screen resolution, leaving cars/signals live.
    // A 2048 px edge cap bounds texture storage; detailed views use vector geometry.
    const overview = camera.zoom < 0.7;
    const resolution = 2 ** Math.ceil(Math.log2(camera.zoom * window.devicePixelRatio));
    if (surroundings) surroundings.ties.visible = !overview && layerVisibility.context;
    for (const grade of visibleGrades) {
      // Twin rails are 0.18 m wide: below 3 px/m they are sub-pixel slivers that cost frame time.
      const detail = layerVisibility.rail && camera.zoom >= 3;
      if (grade.rail.visible !== layerVisibility.rail || grade.railDetail.visible !== detail) {
        grade.rail.visible = layerVisibility.rail;
        grade.railDetail.visible = detail;
        grade.tram.visible = layerVisibility.rail;
        grade.terrain.updateCacheTexture();
      }
      for (const graphics of [grade.markings, grade.guides, grade.arrows, grade.crossings])
        updateZoomFade(graphics, camera.zoom);
      for (const child of grade.signals.children)
        if (child instanceof Graphics) updateZoomFade(child, camera.zoom);
      showPaving(grade);
      grade.connectors.visible = layerVisibility.connectors && !subPixel(CONNECTOR_ZOOM);
      grade.markings.visible = !overview && layerVisibility.markings;
      grade.guides.visible = !overview && layerVisibility.markings;
      grade.arrows.visible = !overview && layerVisibility.markings;
      grade.crossings.visible = !overview && layerVisibility.markings;
      if (grade.layer === 0 && airsidePaint && airsidePaint.visible !== layerVisibility.markings) {
        airsidePaint.visible = layerVisibility.markings;
        grade.terrain.updateCacheTexture();
      }
      const next =
        !streamTiles && overview && grade.terrainSize * resolution <= 2048 ? resolution : 0;
      if (next === grade.cacheResolution) continue;
      grade.terrain.cacheAsTexture(false);
      if (next) grade.terrain.cacheAsTexture({ resolution: next, antialias: true });
      grade.cacheResolution = next;
    }
    for (const child of night.signals.children)
      if (child instanceof Graphics) updateZoomFade(child, camera.zoom);
    for (const ghost of ghosts) ghost.sync();
  }

  /** The clear colour sits under the map's tint, as the map does. */
  function syncBackground() {
    void ready.then(() => {
      if (!destroyed) app.renderer.background.color = tinted(palette.background, night.mapTint);
    });
  }

  /** TASK-163: draw the current light; a no-op while nothing it depends on changed. */
  function applyLight() {
    const key = `${lightKey(light)},${layerVisibility.streetLights},${layerVisibility.signals},${layerVisibility.rail}`;
    if (key === drawnLight) return;
    drawnLight = key;
    invalidate();
    const on = night.setLight(light, layerVisibility);
    if (on && !airfieldLights.container.visible)
      airfieldLights.updateAircraft(aircraftPoses, mapBounds);
    airfieldLights.container.visible = on;
    map.tint = night.mapTint;
    syncBackground();
    vehicles.setLights(
      on
        ? {
            containers: night.vehicleLights,
            vehicle: night.textures.vehicle,
            glow: night.textures.glow,
          }
        : null,
    );
    canvas.dataset.lighting = JSON.stringify({
      mode: lighting.mode,
      artificial: Number(light.artificial.toFixed(3)),
    });
  }

  function applyVisibility() {
    updateLandforms();
    if (trainsVisible !== layerVisibility.rail) {
      trainsVisible = layerVisibility.rail;
      if (trainsVisible) updateTrainPoses();
    }
    for (const grade of visibleGrades) grade.trains.visible = layerVisibility.rail;
    for (const container of guideways) container.visible = layerVisibility.rail;
    canvas.dataset.trains = String(layerVisibility.rail ? trainPoses.length : 0);
    canvas.dataset.trams = String(
      layerVisibility.rail ? trainPoses.filter((p) => p.kind === 'tram').length : 0,
    );
    updateStations();
    updateCatenary();
    updatePower();
    updateLabels();
    canvas.dataset.stationFurniture = JSON.stringify(
      layerVisibility.rail && stations ? stations.counts : noFurniture,
    );
    canvas.dataset.tramStops = JSON.stringify(
      layerVisibility.rail && tramStops ? tramStops.counts : noTramStops,
    );
    if (busStops)
      canvas.dataset.busStops = JSON.stringify(
        layerVisibility.busStops ? busStops.counts : noBusStops,
      );
    else delete canvas.dataset.busStops;
    if (busLines)
      canvas.dataset.busLines = JSON.stringify(
        layerVisibility.busLines ? busLines.counts : noBusLines,
      );
    else delete canvas.dataset.busLines;
    for (const grade of visibleGrades)
      grade.parkedCars.container.visible = layerVisibility.parkedCars;
    canvas.dataset.parkedCars = String(layerVisibility.parkedCars ? parkedCars.count : 0);
    canvas.dataset.parkingSpaces = String(city?.parkingSpaces?.length ?? 0);
    canvas.dataset.parkingStrips = String(city?.strips?.length ?? 0);
    if (lots && lots.stalls.visible !== layerVisibility.parkingStalls) {
      lots.stalls.visible = layerVisibility.parkingStalls;
      visibleGrades[0]!.terrain.updateCacheTexture();
    }
    canvas.dataset.parkingStalls = String(
      layerVisibility.parkingStalls
        ? (city?.lots?.reduce((s, lot) => s + lot.stallCount, 0) ?? 0)
        : 0,
    );
    for (const grade of visibleGrades) showPaving(grade);
    canvas.dataset.sidewalks = String(layerVisibility.sidewalks);
    canvas.dataset.railTracks = String(layerVisibility.rail ? (city?.rail?.tracks.length ?? 0) : 0);
    selectionOverlay.visible =
      layerVisibility.rail ||
      (selection?.kind !== 'track' &&
        selection?.kind !== 'platform' &&
        !(
          selection?.kind === 'place' &&
          sourceGeometry?.places[city!.places[selection.place]!.id]?.station
        ));
    canvas.dataset.footways = String(layerVisibility.footways);
    if (hillshade && hillshade.visible !== layerVisibility.terrain) {
      hillshade.visible = layerVisibility.terrain;
      const grade = visibleGrades[0]!;
      grade.terrainSize = drawnSize(grade.terrain);
      updateTerrainCache();
      grade.terrain.updateCacheTexture();
    }
    for (const layer of furniture) {
      layer.container.visible = camera.zoom >= 1.5;
      layer.lamps.visible = layerVisibility.streetLights;
      layer.signs.visible = layerVisibility.signs;
    }
    canvas.dataset.streetLights = String(
      layerVisibility.streetLights
        ? furnitureCounts
          ? furnitureCounts.lamps.osm + furnitureCounts.lamps.generated
          : 0
        : 0,
    );
    canvas.dataset.accessSigns = String(
      layerVisibility.signs ? (furnitureCounts ? furnitureCounts.signEntries : 0) : 0,
    );
    updateTerrainCache();
    canvas.dataset.terrain = String(Boolean(hillshade && layerVisibility.terrain));
    if (surroundings && surroundings.walls.visible !== layerVisibility.context) {
      surroundings.setVisible(layerVisibility.context);
      const grade = visibleGrades[0]!;
      grade.terrainSize = drawnSize(grade.terrain);
      updateTerrainCache();
      grade.terrain.updateCacheTexture();
    }
    if (
      vegetation &&
      (vegetation.natural.visible !== layerVisibility.trees ||
        vegetation.street.visible !== layerVisibility.streetTrees)
    ) {
      vegetation.natural.visible = layerVisibility.trees;
      vegetation.street.visible = layerVisibility.streetTrees;
      visibleGrades[0]!.terrain.updateCacheTexture();
    }
    canvas.dataset.trees = String(
      layerVisibility.trees && treeCounts
        ? Object.entries(treeCounts).reduce((sum, [key, n]) => sum + (key === 'street' ? 0 : n), 0)
        : 0,
    );
    canvas.dataset.streetTrees = String(
      layerVisibility.streetTrees ? (treeCounts?.street ?? 0) : 0,
    );
    canvas.dataset.contextFeatures = String(layerVisibility.context ? contextCount : 0);
    difference.visible = layerVisibility.difference;
    if (import.meta.env.MODE === 'test')
      canvas.dataset.differenceRoads = String(layerVisibility.difference ? differenceCount : 0);
    heat.roads.visible = layerVisibility.heat;
    heat.queues.visible = layerVisibility.queues;
    heat.refresh();
    parking.visible = layerVisibility.parkingOccupancy;
    if (parking.visible && parkingStale) redrawParking();
    canvas.dataset.parkingFacilities = String(
      layerVisibility.parkingOccupancy ? (city?.parking.length ?? 0) : 0,
    );
    routeOverlay.visible = layerVisibility.routes;
    walkerRoute.visible = layerVisibility.routes && layerVisibility.pedestrians;
    for (const layer of walkerLayers.values())
      layer.container.visible = layerVisibility.pedestrians;
    disconnectedOverlay.visible = layerVisibility.disconnected;
    for (const grade of visibleGrades) {
      if (grade.placeFills.visible !== layerVisibility.places) {
        grade.placeFills.visible = layerVisibility.places;
        grade.terrain.updateCacheTexture();
      }
      grade.places.visible = layerVisibility.places;
      grade.connectors.visible = layerVisibility.connectors && !subPixel(CONNECTOR_ZOOM);
      grade.signals.visible = layerVisibility.signals;
    }
    const tint = surroundings?.aerodromeTint;
    if (tint && tint.visible !== layerVisibility.places) {
      tint.visible = layerVisibility.places;
      visibleGrades[0]!.terrain.updateCacheTexture();
    }
    for (const ghost of ghosts) ghost.signals.visible = layerVisibility.signals;
    if (import.meta.env.MODE === 'test')
      canvas.dataset.gradeEffects = JSON.stringify({
        graphics: gradeShadows.length * 2,
        ghosts: ghosts.length,
        tunnels: visibleGrades.filter((grade) => grade.surfaces.alpha !== 1).length,
      });
  }
  let selection: Pick | null = null;
  let selectedVehicle = -1;
  /** TASK-523: the view moved since the vehicles were last drawn (only those near it are). */
  let vehicleViewMoved = true;
  let destroyed = false;
  // TASK-400: draw calls and triangles, counted from the first stats readout on.
  let counting = false;
  const drawCounts = { calls: 0, triangles: 0 };
  const lastDraw = { calls: 0, triangles: 0 };
  let sceneDrawn = true;
  let resizeObserver: ResizeObserver | undefined;
  const ready = app
    .init({
      canvas,
      autoStart: false,
      width: Math.max(1, canvas.clientWidth),
      height: Math.max(1, canvas.clientHeight),
      resolution: window.devicePixelRatio,
      antialias: true,
      backgroundColor: tinted(palette.background, night.mapTint),
      preference: 'webgl',
      // The discrete GPU on a laptop with two, as the 3D view asks (render3d/scene.ts).
      powerPreference: 'high-performance',
    })
    .then(() => {
      if (destroyed) {
        app.destroy(false, { children: true });
        return;
      }
      slimGraphics(app.renderer);
      resizeObserver = new ResizeObserver(() => {
        app.renderer.resize(Math.max(1, canvas.clientWidth), Math.max(1, canvas.clientHeight));
        vehicleViewMoved = true;
        invalidate();
      });
      resizeObserver.observe(canvas);
      if (import.meta.env.MODE === 'test') {
        canvas.dataset.frames = '0';
        canvas.dataset.active = String(active);
        const render = app.renderer.render.bind(app.renderer) as (
          options: unknown,
          legacyOptions?: unknown,
        ) => void;
        app.renderer.render = (options, legacyOptions?: unknown) => {
          const start = performance.now();
          render(options, legacyOptions);
          performance.measure('cityflows:render', { start, end: performance.now() });
          performance.clearMeasures('cityflows:render');
        };
      }
      let lastFrame = performance.now();
      const frame = (now: number) => {
        animation = requestAnimationFrame(frame);
        // Preserve the ticker's fade delta cap on slow frames.
        const deltaMS = Math.min(1000 / app.ticker.minFPS, Math.max(0, now - lastFrame));
        lastFrame = now;
        if (!active) {
          if (app.stage.renderGroup) settleHidden(app.stage.renderGroup);
          return;
        }
        if (walkMove) {
          const done = advance(walkMove, WALK_MOVE_MS);
          if (done) {
            walkMove = undefined;
            done.value();
          }
        }
        if (tiledLayers.length && (demand.pending || tilesWaiting) && updateTiledLayers())
          invalidate();
        if (tilesEnabled && tiles && (demand.pending || tiles.needsUpdate)) {
          const { width, height } = app.screen;
          if (tiles.update(camera, width, height, deltaMS)) invalidate();
        }
        if (demand.consume(renderContinuously())) {
          drawCounts.calls = drawCounts.triangles = 0;
          app.render();
          if (counting) Object.assign(lastDraw, drawCounts);
          if (import.meta.env.MODE === 'test')
            canvas.dataset.frames = String(Number(canvas.dataset.frames) + 1);
        }
      };
      animation = requestAnimationFrame(frame);
    });

  void Promise.all([ready, labels.fontsReady]).then(() => {
    if (destroyed) return;
    updateLabels();
    invalidate();
  });

  function updateVehicleRing(): void {
    vehicleRing.visible = selectedVehicle >= 0;
    if (selectedVehicle >= 0)
      vehicleRing.position.set(vehicles.x[selectedVehicle]!, vehicles.y[selectedVehicle]!);
  }

  const camera = new Camera(() => {
    invalidate();
    vehicleViewMoved = true;
    const { x, y } = camera.worldToScreen({ x: 0, y: 0 });
    world.position.set(x, y);
    world.scale.set(camera.zoom);
    vehicleRing.scale.set(1 / camera.zoom);
    vehicles.setZoom(camera.zoom);
    parkedCars.setStyle(camera.zoom, layerVisibility.vehicleClasses);
    // Before the terrain's cache: the hachures it holds follow the zoom.
    updateLandforms();
    updateTerrainCache();
    for (const layer of furniture) layer.container.visible = camera.zoom >= 1.5;
    updateCatenary();
    updatePower();
    drawEditOverlay(editOverlay, editPreview, camera.zoom);
    updatePlaces?.(camera.zoom);
    updateStations();
    if (city && (parkingStale || camera.zoom !== parkingZoom)) redrawParking();
    updateLabels();
    if (city) drawSelected(city);
    redrawWalkers();
  });
  vehicles.setZoom(camera.zoom);

  return {
    ready,
    camera,
    setDebugScene(rendered) {
      if (rendered === sceneDrawn) return;
      sceneDrawn = rendered;
      for (const container of [
        map,
        groundVehicles.container,
        aircraft.container,
        night.container,
        labels.container,
        heatOverlay,
        disconnectedOverlay,
        signalPreview,
        parking,
      ])
        container.renderable = rendered;
      invalidate();
    },
    debugProjector() {
      const { width, height } = app.screen;
      const zoom = camera.zoom;
      const origin = camera.worldToScreen({ x: 0, y: 0 });
      const low = camera.screenToWorld({ x: 0, y: 0 });
      const high = camera.screenToWorld({ x: width, y: height });
      return {
        key: `${zoom},${origin.x},${origin.y},${width},${height}`,
        width,
        height,
        scale: zoom,
        bounds: { minX: low.x, minY: low.y, maxX: high.x, maxY: high.y },
        project(x, y, _z, out) {
          out[0] = x * zoom + origin.x;
          out[1] = y * zoom + origin.y;
          return true;
        },
      };
    },
    debugStats() {
      if (!counting) {
        counting = true;
        const gl = (app.renderer as unknown as { gl: WebGL2RenderingContext }).gl;
        const count = (mode: number, vertices: number, instances = 1) => {
          drawCounts.calls++;
          if (mode === gl.TRIANGLES) drawCounts.triangles += (vertices / 3) * instances;
        };
        const elements = gl.drawElements.bind(gl);
        gl.drawElements = (mode, n, type, offset) => {
          count(mode, n);
          elements(mode, n, type, offset);
        };
        const arrays = gl.drawArrays.bind(gl);
        gl.drawArrays = (mode, first, n) => {
          count(mode, n);
          arrays(mode, first, n);
        };
        const instanced = gl.drawElementsInstanced.bind(gl);
        gl.drawElementsInstanced = (mode, n, type, offset, instances) => {
          count(mode, n, instances);
          instanced(mode, n, type, offset, instances);
        };
        invalidate();
      }
      const renderer = app.renderer as unknown as {
        texture: { managedTextures: readonly unknown[] };
        buffer: { _managedBuffers: { items: Record<number, unknown> } };
      };
      return {
        ...lastDraw,
        textures: renderer.texture.managedTextures.length,
        buffers: Object.keys(renderer.buffer._managedBuffers.items).length,
      };
    },
    setActive(next) {
      // TASK-523: while the 3D view shows a large map, its built 2D tiles go (Pixi's and the GPU's
      // copies, gigabytes on the full region); they are built again from their records, near the
      // view first, when the map shows again.
      if (!next && active && streamTiles) for (const layer of tiledLayers) layer.update(null, null);
      active = next;
      if (import.meta.env.MODE === 'test') canvas.dataset.active = String(active);
      if (active && hiddenWalkMove) {
        const moved = hiddenWalkMove;
        hiddenWalkMove = undefined;
        moveWalkDetail(moved);
      }
      if (active && parkingStale) redrawParking();
      if (active) invalidate();
    },
    setCity(compiled, source, deferDetails = false) {
      for (const part of this.buildCity(compiled, source, deferDetails)) void part;
    },
    *buildCity(compiled, source, deferDetails = false) {
      // TASK-523: the same city with its walk detail moved draws its walk again, and only that.
      if (
        city?.version === compiled.version &&
        sourceGeometry === source &&
        compiled.detail &&
        drawnWalk !== compiled.walk
      ) {
        drawnWalk = compiled.walk;
        // TASK-523: on top of the 3D view's own build, the hidden map's would double the peak.
        if (active) moveWalkDetail(compiled);
        else hiddenWalkMove = compiled;
        return;
      }
      hiddenWalkMove = undefined;
      walkMove = undefined;
      compiled = paintedCity(compiled);
      const markingTheme = markingThemes[cityMarkingTheme(source)];
      // Versions identify edits within a city. Different source cities can share a version.
      if (city?.version === compiled.version && sourceGeometry === source) return;
      invalidate();
      previewLoaded = undefined;
      drawnWalk = compiled.walk;
      const rebuildStart = import.meta.env.MODE === 'test' ? performance.now() : 0;
      city = compiled;
      // The map's edge: its nodes' extent (aircraft beyond it are not drawn in 2D).
      mapBounds = compiled.nodes.length ? boxOf(compiled.nodes.map((n) => n.pos)) : null;
      const airsidePoints = [
        ...(compiled.airside?.nodes ?? []).map((n) => n.pos),
        ...(compiled.airside?.stands ?? []).map((s) => s.pos),
      ];
      airsideBounds =
        compiled.nodes.length || airsidePoints.length
          ? boxOf([...compiled.nodes.map((n) => n.pos), ...airsidePoints])
          : null;
      aircraftPoses = [];
      // Drop the last city's trains: while 3D is shown this view gets no snapshots, and a selection
      // would redraw them on this city's rail.
      trainPoses = [];
      jetBridges =
        compiled.airside && source?.airport
          ? new JetBridgeStates(
              apronLayout(source.airport, compiled.airside, source.context).bridges,
            )
          : null;
      aircraftTracks.clear();
      airfieldLights.setCity(compiled.airside, source?.airport?.approachAids);
      parkingCounts = null;
      redrawParking();
      vehicles.setLights(null);
      vehicles.setGeometry(compiled);
      if (sourceGeometry?.geo !== source?.geo) {
        tiles?.destroy();
        // TASK-461: a generated city lies nowhere on the map, so it has no tiles.
        tiles =
          source?.geo && source.geo.source.kind !== 'generated' ? new Tiles(source.geo) : undefined;
      }
      sourceGeometry = source;
      selection = null;
      selectedVehicle = -1;
      updateVehicleRing();
      selectionOverlay.clear();
      multiSelectionOverlay.clear();
      routeOverlay.clear();
      walkerRoute.clear();
      walkerSnapshot = undefined;
      selectedWalker = -1;
      heatOverlay.clear();
      heat.setCity(compiled);
      disconnectedOverlay.clear();
      signalPreview.clear();
      tiles?.container.removeFromParent();
      // The heat tint lives in the base grade so it sits under vehicles and signals.
      heat.roads.removeFromParent();
      difference.removeFromParent();
      difference.clear();
      differenceCount = 0;
      for (const ghost of ghosts) ghost.destroy();
      ghosts = [];
      gradeShadows = [];
      hillshade?.destroy({ texture: true, textureSource: true });
      hillshade = undefined;
      dropRasters();
      for (const child of map.removeChildren()) child.destroy({ children: true, context: true });
      updateSignals = [];

      if (tiles) map.addChild(tiles.container);
      const started = performance.now();
      const features = (
        source ? maskRoundaboutIslands(source.context?.features ?? [], source) : []
      ).filter((f) => !compiled.rail || (f.class !== 'rail' && f.class !== 'tram'));
      // TASK-198: trees, street furniture, the walk network, stations, walk signals and junction
      // guide lines are drawn by `details` below: at the end of setCity, or after the landing
      // city's first frame and its walk graph (`deferDetails`).
      treeCounts = undefined;
      furnitureCounts = undefined;
      const tramPlacements = compiled.rail
        ? placeTramStops(compiled, source ?? { nodes: {}, places: {} })
        : [];
      night.setPoints([], platformLights(compiled, tramPlacements));
      for (const child of night.signals.removeChildren()) child.destroy();
      vegetation = drawVegetation([]);
      furniture = [];
      // An allotment site's plots, beds and sheds (allotments.ts) are drawn over it, not counted.
      contextFeatures = source ? withAllotmentAreas(features, source, true) : features;
      const airport = source?.airport;
      const airside = airport ? airsideAreas(airport) : [];
      airsidePaint = undefined;
      canvas.dataset.airsideAreas = String(airside.length);
      surroundings = drawContext(contextFeatures, palette, !!airport);
      redrawPower();
      contextCount = features.length;
      map.addChild(surroundings.container);
      if (import.meta.env.MODE === 'test')
        canvas.dataset.contextRebuildMs = String(performance.now() - started);
      yield;
      const { nodeGrades, roadGrades } = cityGrades(city);
      labels.setCandidates(labelCandidates(compiled, source ?? { nodes: {}, places: {} }));
      visibleGrades = orderedLayers([
        ...nodeGrades,
        ...roadGrades,
        ...compiled.walk.links.map((l) => l.layer),
        // TASK-198: while the walk graph is deferred, the mapped walk network's grades.
        ...(compiled.walk.links.length
          ? []
          : [
              ...Object.values(source?.walk?.links ?? {}).map((l) => l.layer ?? 0),
              ...Object.values(source?.walk?.nodes ?? {}).map((n) => n.layer),
            ]),
        ...(compiled.rail?.tracks.map((t) => t.layer) ?? []),
        ...(compiled.rail?.platforms.map((p) => p.layer) ?? []),
      ]).map(createGrade);
      const grades = new Map(visibleGrades.map((grade) => [grade.layer, grade]));
      if (airport) {
        const { terrain, placeFills } = grades.get(0)!;
        const shapes = airsideMarkings(airport);
        airsidePaint = drawAirsidePaint(shapes);
        terrain.addChildAt(drawAirside(airside), terrain.getChildIndex(placeFills) + 1);
        terrain.addChildAt(airsidePaint, terrain.getChildIndex(placeFills) + 2);
        if (import.meta.env.MODE === 'test') canvas.dataset.airsideMarkings = String(shapes.length);
      } else {
        delete canvas.dataset.airsideMarkings;
      }
      yield;
      stations = undefined;
      tramStops = compiled.rail ? drawTramStops(tramPlacements) : undefined;
      for (const [layer, { container }] of tramStops?.grades ?? []) {
        const grade = grades.get(layer) ?? grades.get(0)!;
        grade.group.addChildAt(container, grade.group.getChildIndex(grade.places) + 1);
      }
      busPlacements = placeBusStops(compiled, source);
      busStops = compiled.transit ? drawBusStops(busPlacements) : undefined;
      for (const [layer, { container }] of busStops?.grades ?? []) {
        const grade = grades.get(layer) ?? grades.get(0)!;
        grade.group.addChildAt(container, grade.group.getChildIndex(grade.places) + 1);
      }
      busLines?.graphics.destroy();
      const lineShapes = busLineShapes(compiled, source);
      busLines = lineShapes.length ? drawBusLines(lineShapes) : undefined;
      if (busLines) lineOverlay.addChild(busLines.graphics);
      levelCrossings = drawLevelCrossings(compiled.rail?.facilities ?? [], compiled.rail);
      crossingStates = undefined;
      for (const [layer, { container }] of levelCrossings.grades) {
        const grade = grades.get(layer) ?? grades.get(0)!;
        grade.group.addChildAt(container, grade.group.getChildIndex(grade.places) + 1);
      }
      if (compiled.rail) {
        const lines = catenary(compiled, roadGrades, nodeGrades);
        overhead = {
          grades: drawCatenary(lines),
          counts: JSON.stringify({
            supports: lines.supports.length,
            masts: lines.supports.reduce((n, s) => n + s.masts.length, 0),
            wires: lines.wires.filter((w) => !w.hidden).length,
          }),
        };
        // Above the trains: the wires hang over them.
        for (const [layer, { container }] of overhead.grades) {
          const grade = grades.get(layer) ?? grades.get(0)!;
          grade.group.addChildAt(container, grade.group.getChildIndex(grade.trains) + 1);
        }
      } else overhead = undefined;
      // The guideways (monorail.ts) over the trains, a bridge's at its layer or the highest below.
      guideways = [];
      for (const [layer, container] of drawMonorail(features)) {
        guideways.push(container);
        container.visible = layerVisibility.rail;
        const grade = visibleGrades.findLast((g) => g.layer <= layer)!;
        grade.group.addChildAt(container, grade.group.getChildIndex(grade.trains) + 1);
      }
      for (const shape of railGeometry(compiled, source)) {
        const grade = grades.get(shape.layer)!;
        const over = shape.tram === 'rail' || shape.tram === 'street' || shape.over;
        drawRail(over ? grade.tram : shape.detail ? grade.railDetail : grade.rail, shape);
      }
      yield;
      walkerLayers = new Map(visibleGrades.map((grade) => [grade.layer, grade.walkers]));
      drawnWalkers = false;
      let walkDrawn = false;
      // TASK-523: the painted city with the walk detail drawn, which moves with the camera.
      let walkCity = compiled;
      redrawWalk = () => {
        for (const grade of visibleGrades) {
          grade.sidewalks.clear();
          grade.footways.clear();
        }
        if (!walkDrawn) return;
        for (const shape of walkGeometry(walkCity, source)) {
          const grade = grades.get(shape.layer)!;
          drawWalk(shape.sidewalk ? grade.sidewalks : grade.footways, shape, palette.walk);
        }
        // TASK-523: a large map keeps its walk only as the tiles' record; a redraw (or the 3D
        // view) works the shapes out again.
        if (streamTiles) forgetWalkGeometry(walkCity);
      };
      const walkLights: Graphics[] = [];
      const walkLightUpdates = new Set<(timeS: number, states?: SignalStates) => void>();
      const drawWalkLights = () => {
        const lit = walkCity.walk;
        for (const node of walkCity.nodes)
          if (node.signal) {
            const light = drawWalkSignals(
              walkCity,
              node,
              grades.get(nodeGrades[node.idx]!)!.signals,
              walkLights,
            );
            // TASK-523: the states come for the session's walk (`drawnWalk`), which a moved
            // detail changes a few frames before these lights do.
            const update = (timeS: number, states?: SignalStates) =>
              light(timeS, states && drawnWalk && walkStatesOn(drawnWalk, lit, states));
            walkLightUpdates.add(update);
            updateSignals.push(update);
          }
      };
      moveWalkDetail = (next) => {
        const moved = { ...compiled, walk: next.walk, nodes: next.nodes, detail: next.detail };
        walkMove = (function* () {
          // The moved walk's shapes, cached for the redraw below (`walkGeometry`), and the trees
          // and street furniture round the moved detail, cached for `placeAndDraw`.
          if (walkDrawn) yield* walkGeometrySteps(moved, source);
          if (walkDrawn && source) yield* placeDetailsSteps(compiled, source, detailFocus(moved));
          return () => putUpWalk(moved);
        })();
        invalidate();
      };
      const putUpWalk = (moved: CompiledCity) => {
        walkCity = moved;
        redrawWalk();
        if (!walkDrawn) return;
        // TASK-523: the trees and street furniture follow the detail.
        const street = placeAndDraw(walkCity);
        for (const layer of furniture) layer.container.destroy({ children: true });
        furniture = drawStreet(street, roadGrades);
        for (const layer of furniture) grades.get(layer.grade)!.group.addChild(layer.container);
        applyVisibility();
        for (const light of walkLights.splice(0)) light.destroy();
        updateSignals = updateSignals.filter((update) => !walkLightUpdates.has(update));
        walkLightUpdates.clear();
        drawWalkLights();
        for (const update of walkLightUpdates) update(0);
        invalidate();
      };
      redrawWalk();
      for (const { group } of visibleGrades) map.addChild(group);
      for (const strip of compiled.strips ?? [])
        grades.get(roadGrades[strip.road]!)!.bands.poly(strip.polygon).fill(style.context.parking);
      for (const tick of stripTicks(compiled, source))
        grades
          .get(roadGrades[tick.road]!)!
          .slotTicks.poly(tick.points, false)
          .stroke({ color: style.stall, width: 0.12, alpha: 0.8 });
      // The bottom grade shares its overview texture with surroundings: same draw order,
      // without another map-sized textured quad on software GPUs.
      visibleGrades[0]!.terrain.addChildAt(surroundings.container, 0);
      visibleGrades[0]!.terrain.addChildAt(vegetation.container, 1);
      // Walls go above the street grade's place tints (the bottom grade may be a tunnel grade).
      const street = grades.get(0)!;
      street.terrain.addChildAt(
        surroundings.walls,
        street.terrain.getChildIndex(street.placeFills) + 1,
      );
      landforms = undefined;
      placeLandforms(contextFeatures);
      lots = drawLots(compiled, source, palette.context.parking);
      visibleGrades[0]!.terrain.addChildAt(lots.container, 1);
      if (source?.terrain) {
        hillshade = drawHillshade(source.terrain);
        hillshade.visible = layerVisibility.terrain;
        visibleGrades[0]!.terrain.addChildAt(hillshade, 0);
      }
      const base = grades.get(0)!;
      base.group.addChildAt(heat.roads, base.group.getChildIndex(base.connectors));
      base.group.addChildAt(difference, base.group.getChildIndex(base.connectors));
      applyVisibility();
      tiledLayers = mapTiled();
      streamTiles =
        !!mapBounds &&
        Math.max(mapBounds.maxX - mapBounds.minX, mapBounds.maxY - mapBounds.minY) > STREAM_TILES_M;
      // TASK-389: place tints stop at a roundabout's ring and island.
      const discs = source ? roundaboutDiscs(source) : [];
      shapes = city.places.map(({ id, centroid }) => {
        const shape = source?.places[id]?.shape;
        return shape ? maskPlaceShape(shape, discs) : { kind: 'point', pos: centroid };
      });
      staticPick = createPicker(city, shapes, roadGrades);
      const pickBase = staticPick;
      const nodeAreas = city.nodes.map(
        (node) => new Polygon(node.outline.flatMap(({ x, y }) => [x, y])),
      );
      staticPick = (point, zoom) => {
        const hit = pickBase(point, zoom);
        const minimumGrade = hit?.kind === 'lane' ? roadGrades[hit.road]! : -Infinity;
        const through = pickThroughNode(compiled, point, zoom ?? 1, nodeGrades, minimumGrade);
        if (through && (!hit || hit.kind === 'lane' || hit.kind === 'node'))
          return { kind: 'node', node: through.idx };
        if (hit && hit.kind !== 'node') return hit;
        const node = nodeAreas.findIndex((area) => area.contains(point.x, point.y));
        if (node >= 0) return { kind: 'node', node };
        // Keep the center handle of an authored roundabout selectable for removal.
        return hit?.kind === 'node' && source?.nodes[compiled.nodes[hit.node]!.id]?.roundabout
          ? hit
          : null;
      };

      yield;
      const sideBySide = sideBySideEdges(compiled, source);
      // TASK-529: in parts of 10 roads or junctions while the city is built.
      const drawTerrain = function* () {
        for (const grade of visibleGrades) {
          grade.terrain.cacheAsTexture(false);
          grade.cacheResolution = 0;
          for (const graphics of [
            grade.surfaces,
            grade.markings,
            grade.arrows,
            grade.nodes,
            grade.crossings,
          ])
            graphics.clear();
        }
        for (const road of compiled.roads) {
          if (road.idx % 10 === 9) yield;
          const grade = grades.get(roadGrades[road.idx]!)!;
          drawRoad(
            grade.surfaces,
            grade.markings,
            compiled,
            road,
            layerVisibility.roadClasses,
            grade.crossings,
            sourceGeometry,
            markingTheme,
          );
          drawTransitions(
            grade.surfaces,
            grade.markings,
            compiled,
            road,
            layerVisibility.roadClasses,
            markingTheme,
            sourceGeometry,
          );
          drawRoadJoins(grade.surfaces, compiled, road, layerVisibility.roadClasses);
          drawCrossings(grade.crossings, compiled, road, sourceGeometry, markingTheme);
        }
        // Junctions draw over every road, in whichever tile each lies.
        for (const grade of visibleGrades) {
          grade.surfaces.phase();
          grade.nodes.phase();
        }
        for (const node of compiled.nodes) {
          if (node.idx % 10 === 9) yield;
          const grade = grades.get(nodeGrades[node.idx]!)!;
          drawJunction(grade.surfaces, grade.nodes, compiled, node, layerVisibility.roadClasses);
        }
        // TASK-131 (B55): two roads side by side on their OSM lines, an edge line between them,
        // over the junction surface where it runs on into a junction both meet at.
        for (const { roads, line } of sideBySide)
          grades
            .get(roadGrades[roads[0]]!)!
            .nodes.poly(line, false)
            .stroke({ color: style.walk.sidewalk, width: SIDE_BY_SIDE_EDGE_M, cap: 'round' });
        for (const movement of compiled.movements) {
          const node = compiled.nodes[movement.node]!;
          if (!movement.neverGreen && node.outline.length && !roadStrip(compiled, node))
            drawMovementArrow(
              grades.get(nodeGrades[movement.node]!)!.arrows,
              movement,
              markingTheme,
            );
        }
        updateTerrainCache();
      };
      redrawTerrain = () => {
        for (const part of drawTerrain()) void part;
      };
      yield* drawTerrain();
      yield;
      canvas.dataset.markingTheme = markingTheme.id;
      for (const node of city.nodes) {
        const grade = grades.get(nodeGrades[node.idx]!)!;
        drawSigns(city, node, grade.signals);
        if (node.signal) updateSignals.push(drawSignal(city, node, grade.signals, night.signals));
      }
      redrawPlaces = () => {
        const { places, connectors, placeFills } = grades.get(0)!;
        for (const child of places.removeChildren()) child.destroy();
        places.clear();
        placeFills.clear();
        connectors.clear();
        const tint = surroundings?.aerodromeTint;
        tint?.clear();
        if (tint) tint.visible = layerVisibility.places;
        updatePlaces = drawPlaces(
          places,
          city!,
          shapes,
          connectors,
          placeFills,
          palette.placeBase,
          tint,
        );
        updatePlaces(camera.zoom);
      };
      redrawPlaces();
      for (const grade of visibleGrades) {
        grade.terrainSize = drawnSize(grade.terrain);
      }
      updateTerrainCache();
      for (const update of updateSignals) update(0);
      yield;
      vehicles.setLayers(
        visibleGrades.map((grade) => grade.vehicles),
        city.lanes.map(({ road }) => grades.get(roadGrades[road]!)!.vehicles),
        city.movements.map(({ node }) => grades.get(nodeGrades[node]!)!.vehicles),
      );
      night.setVehicleGrades(
        visibleGrades.map((grade) => deckCover(compiled, roadGrades, nodeGrades, grade.layer)),
      );
      drawnLight = '';
      applyLight();
      parkedCars.setGeometry(
        compiled,
        visibleGrades.map((grade) => grade.parkedCars),
        city.lanes.map(({ road }) => grades.get(roadGrades[road]!)!.parkedCars),
      );
      yield;
      rebuildShadows = () => {
        for (const effect of gradeShadows) {
          effect.shadow.removeFromParent();
          effect.edges.removeFromParent();
          effect.shadow.destroy({ context: true });
          effect.edges.destroy({ context: true });
        }
        gradeShadows = [];
        for (const ghost of ghosts) ghost.destroy();
        ghosts = [];
        for (const grade of visibleGrades) {
          grade.terrain.cacheAsTexture(false);
          grade.cacheResolution = 0;
          // Dim the tunnel grade's road layers, not the surroundings (TASK-096) that share the
          // bottom grade's terrain cache.
          const alpha = layerVisibility.shadows && grade.layer < 0 ? style.tunnelAlpha : 1;
          for (const child of grade.terrain.children)
            if (child !== surroundings?.container && child !== vegetation?.container)
              child.alpha = alpha;
        }
        if (layerVisibility.shadows) {
          const coverage = new DeckCoverage(compiled, roadGrades, nodeGrades);
          for (const [i, grade] of visibleGrades.entries()) {
            if (grade.layer !== 0) {
              const effect = drawGradeShadows(
                compiled,
                grade.layer,
                visibleGrades[i - 1]?.layer,
                roadGrades,
                nodeGrades,
              );
              if (grade.layer > 0) grade.terrain.addChildAt(effect.shadow, 0);
              else grade.terrain.addChild(effect.shadow);
              grade.terrain.addChild(effect.edges);
              gradeShadows.push(effect);
            }
            if (i === visibleGrades.length - 1) continue;
            const ghost = new DeckGhosts(
              grade.layer,
              coverage,
              grade.signals,
              grade.vehicles.container,
            );
            map.addChild(ghost.container);
            ghosts.push(ghost);
          }
        }
        for (const grade of visibleGrades) {
          grade.terrainSize = drawnSize(grade.terrain);
        }
        updateTerrainCache();
        applyVisibility();
      };
      rebuildShadows();
      if (import.meta.env.MODE === 'test') {
        performance.measure('cityflows:rebuild', { start: rebuildStart, end: performance.now() });
        performance.clearMeasures('cityflows:rebuild');
      }
      /** Places trees and street furniture (in the detail area of a place compiled by detail) and
       * draws the trees and lamp light; the furniture is drawn by the caller. In parts (TASK-529);
       * `placeAndDraw` at once. */
      const placeAndDrawSteps = function* (focusOf: CompiledCity) {
        const context = source ?? { nodes: {}, places: {} };
        const placementStart = performance.now();
        const details = yield* placeDetailsSteps(compiled, context, detailFocus(focusOf));
        const placed = details.trees;
        treeCounts = placed.counts;
        canvas.dataset.treePlacementMs = String(performance.now() - placementStart);
        canvas.dataset.treeCounts = JSON.stringify(placed.counts);
        canvas.dataset.treeCap = String(placed.capped);
        yield;
        const streetStart = performance.now();
        const street = details.street;
        night.setPoints(
          street.lamps.map(({ pos, heading, source }) => {
            // Generated heads reach over the road; mapped lamps centre on the post (as in 3D).
            const reach = source === 'generated' ? 2.5 : 0;
            return {
              x: pos.x + reach * Math.cos(heading),
              y: pos.y + reach * Math.sin(heading),
              radiusM: 8,
            };
          }),
          platformLights(compiled, tramPlacements),
        );
        furnitureCounts = street.counts;
        canvas.dataset.streetCounts = JSON.stringify(street.counts);
        canvas.dataset.streetPlacementMs = String(performance.now() - streetStart);
        const vegetationStart = performance.now();
        const terrain = visibleGrades[0]!.terrain;
        const fresh = drawVegetation(placed.trees);
        terrain.addChildAt(fresh.container, terrain.getChildIndex(vegetation!.container));
        vegetation!.container.destroy({ children: true });
        vegetation = fresh;
        tiledLayers = mapTiled();
        canvas.dataset.vegetationRebuildMs = String(performance.now() - vegetationStart);
        return street;
      };
      const placeAndDraw = (focusOf: CompiledCity) => {
        const steps = placeAndDrawSteps(focusOf);
        for (;;) {
          const step = steps.next();
          if (step.done) return step.value;
        }
      };
      const details = function* () {
        if (destroyed || city !== compiled) return;
        const context = source ?? { nodes: {}, places: {} };
        const street = yield* placeAndDrawSteps(compiled);
        walkDrawn = true;
        yield;
        redrawWalk();
        yield;
        // Guide lines do not depend on road-class tones; like the markings, they are hidden at
        // the overview zoom a city opens on.
        // Stations place their entrances on walk nodes; walk signals mark signalised crossings.
        stations = compiled.rail
          ? drawStations(
              placeStationFurniture(compiled, context),
              compiled.rail,
              trainTimetable(compiled.rail),
            )
          : undefined;
        for (const [layer, { container }] of stations?.grades ?? []) {
          const grade = grades.get(layer) ?? grades.get(0)!;
          const after = [
            tramStops?.grades.get(layer)?.container,
            levelCrossings?.grades.get(layer)?.container,
            grade.places,
          ].find((c) => c?.parent === grade.group)!;
          grade.group.addChildAt(container, grade.group.getChildIndex(after) + 1);
        }
        updateStations();
        yield;
        drawWalkLights();
        for (const node of compiled.nodes)
          drawJunctionMarkings(
            grades.get(nodeGrades[node.idx]!)!.guides,
            compiled,
            node,
            markingTheme,
          );
        yield;
        furniture = drawStreet(street, roadGrades);
        for (const layer of furniture) grades.get(layer.grade)!.group.addChild(layer.container);
        drawnLight = '';
        applyLight();
        applyVisibility();
        for (const grade of visibleGrades) {
          grade.terrain.cacheAsTexture(false);
          grade.cacheResolution = 0;
        }
        updateTerrainCache();
        invalidate();
      };
      pendingDetails = details;
      if (!deferDetails) yield* buildDetails();
    },
    drawDetails,
    buildDetails,
    setStatefulTrains(stateful) {
      statefulTrains = stateful;
    },
    setTiles(enabled) {
      invalidate();
      tilesEnabled = enabled;
      if (!enabled) tiles?.clearView();
    },
    setParkedCars(snapshot) {
      parkedCars.setSnapshot(snapshot);
      canvas.dataset.parkedCars = String(layerVisibility.parkedCars ? parkedCars.count : 0);
      invalidate();
    },
    setSnapshot(snapshot, playbackSpeed = 0) {
      invalidate();
      if (!city) return;
      // Playing, the next frame places the trains at the shown moment (TASK-523: behind this
      // snapshot), not here.
      if (!(playbackSpeed > 0)) trainTimeS = shownS = snapshot.timeS;
      // Paused (a step, a seek), the cars are drawn where the snapshot has them: no frame moves
      // them on from where they were.
      vehicles.update(snapshot, playbackSpeed > 0);
      crossingStates = snapshot.rail?.crossings;
      levelCrossings?.setSnapshot(crossingStates, snapshot.timeS, snapshot.rail?.railReady);
      updateTrainPoses();
      updateStations();
      vehicleAgeS = 0;
      walkerSnapshot = snapshot.walkers;
      redrawWalkers();
      if (snapshot.aircraft) {
        const tracks = new Map<number, AircraftPoseTrack>();
        for (const pose of snapshot.aircraft) {
          const track = aircraftTracks.get(pose.id);
          if (track) track.update(pose, snapshot.timeS, playbackSpeed);
          tracks.set(pose.id, track ?? new AircraftPoseTrack(pose, snapshot.timeS));
        }
        aircraftTracks = tracks;
        aircraftPoses = [...tracks.values()].map(({ pose }) => pose);
      } else {
        aircraftTracks.clear();
        aircraftPoses = [];
      }
      jetBridges?.update(snapshot.aircraft ?? [], snapshot.timeS);
      groundTracks.update(snapshot.groundVehicles ?? [], snapshot.timeS, playbackSpeed);
      aircraftTimeS = snapshot.timeS;
      redrawAircraft();
      airfieldLights.update(snapshot.airfield, snapshot.aircraft ?? []);
      airfieldLights.updateAircraft(aircraftPoses, mapBounds);
      if (import.meta.env.MODE === 'test')
        canvas.dataset.walkers = String(walkerSnapshot?.count ?? 0);
      for (const update of updateSignals) update(snapshot.timeS, snapshot.signals);
      for (const ghost of ghosts) ghost.sync();
      if (selection?.kind === 'vehicle') {
        selectedVehicle = snapshot.id.subarray(0, snapshot.count).indexOf(selection.id);
        updateVehicleRing();
      }
    },
    setWalkerRoute(links) {
      invalidate();
      if (city && links) drawWalkerRoute(walkerRoute, city, links);
      else walkerRoute.clear();
    },
    setVehicleGeometry(compiled, laneChangeDurationS) {
      vehicles.setGeometry(compiled, laneChangeDurationS);
    },
    animateVehicles(elapsedS, playing = false, motionTimeS) {
      if (elapsedS === vehicleAgeS && !playing && !aircraftPlaying && !vehicleViewMoved) return;
      if (vehicleViewMoved) {
        // Paused too, a pan brings the vehicles near the new view in.
        const a = camera.screenToWorld({ x: 0, y: 0 }),
          b = camera.screenToWorld({ x: app.screen.width, y: app.screen.height });
        vehicles.setView({
          minX: Math.min(a.x, b.x),
          minY: Math.min(a.y, b.y),
          maxX: Math.max(a.x, b.x),
          maxY: Math.max(a.y, b.y),
        });
        vehicleViewMoved = false;
      }
      aircraftPlaying = playing;
      vehicleAgeS = elapsedS;
      shownS = playing && motionTimeS !== undefined ? motionTimeS : trainPosesS;
      if (vehicles.snapshot?.count) invalidate();
      // Road vehicles at the shown moment (TASK-523: behind the newest snapshot while playing).
      const shown = vehicles.snapshot;
      vehicles.animate(
        playing && shown && motionTimeS !== undefined ? motionTimeS - shown.timeS : elapsedS,
      );
      // Timetabled trains between snapshots too: else they moved in jumps, a snapshot apart.
      if (
        playing &&
        motionTimeS !== undefined &&
        motionTimeS !== trainTimeS &&
        city?.rail &&
        layerVisibility.rail &&
        !vehicles.snapshot?.rail?.trains
      ) {
        trainTimeS = motionTimeS;
        updateTrainPoses();
        invalidate();
      }
      let moved = false;
      for (const track of aircraftTracks.values())
        if (track.sample(elapsedS, playing)) moved = true;
      if (groundTracks.sample(elapsedS, playing)) moved = true;
      if (moved) {
        redrawAircraft();
        if (airfieldLights.container.visible)
          airfieldLights.updateAircraft(aircraftPoses, mapBounds);
        invalidate();
      }
      for (const ghost of ghosts) ghost.sync();
      updateVehicleRing();
    },
    followPose(target) {
      if (target.kind === 'aircraft') {
        const pose = aircraftTracks.get(target.id)?.pose;
        return pose
          ? { x: pose.x, y: pose.y, heightM: 0, heading: pose.heading, speedMps: pose.speedMps }
          : null;
      }
      if (target.kind === 'train') {
        const pose = trainPoses.find((p) => p.id === target.id);
        return pose
          ? carried(
              {
                ...pose.centre,
                heightM: 0,
                heading: pose.cars[0]?.heading ?? 0,
                speedMps: pose.speedMps,
              },
              shownS - trainPosesS,
            )
          : null;
      }
      const snapshot = vehicles.snapshot;
      const i = snapshot ? snapshot.id.subarray(0, snapshot.count).indexOf(target.id) : -1;
      if (i < 0) return null;
      // A car the frame did not pose (far outside the view) is where its snapshot has it.
      const drawn = i < vehicles.x.length && vehicles.x[i] !== offView;
      return {
        x: drawn ? vehicles.x[i]! : snapshot!.x[i]!,
        y: drawn ? vehicles.y[i]! : snapshot!.y[i]!,
        heightM: 0,
        heading: snapshot!.heading[i]!,
        speedMps: snapshot!.speed[i]!,
      };
    },
    vehicleLabelAnchors(kinds) {
      const result: VehicleAnchor[] = [];
      const mpp = 1 / camera.zoom;
      const rail = city?.rail;
      if (rail && layerVisibility.rail)
        for (const pose of trainPoses) {
          const words = describeTrain(rail, city!.transit, pose);
          if (!kinds.has(words.kind)) continue;
          // The middle car of those drawn: tunnels and roofs hide trains in 2D (layers/trains.ts).
          const cars = pose.cars.filter((car) => {
            const track = rail.tracks[car.track];
            return track && trackGrade(track) !== 'tunnel' && trackGrade(track) !== 'covered';
          });
          const car = cars[(cars.length - 1) >> 1];
          if (!car) continue;
          const at = camera.worldToScreen(car);
          result.push({ ...words, key: `train:${pose.id}`, ...at, mpp });
        }
      if (kinds.has('aircraft'))
        for (const { pose } of aircraftTracks.values()) {
          const { x, y } = pose.visual;
          // As drawn: within the airside's bounds (layers/aircraft.ts).
          if (
            airsideBounds &&
            (x < airsideBounds.minX ||
              x > airsideBounds.maxX ||
              y < airsideBounds.minY ||
              y > airsideBounds.maxY)
          )
            continue;
          const at = camera.worldToScreen(pose.visual);
          const words = describeAircraft(pose, airportWords(city?.airside));
          result.push({ ...words, key: `aircraft:${pose.id}`, ...at, mpp });
        }
      return result;
    },
    vehicleLabelObstacles() {
      const occupied = new Occupancy();
      for (const { candidate, bounds } of labels.visibleLabels) {
        if (candidate.style === 'minor' || candidate.kind === 'landform') continue;
        const a = camera.worldToScreen({ x: bounds.minX, y: bounds.minY }),
          b = camera.worldToScreen({ x: bounds.maxX, y: bounds.maxY });
        occupied.add([
          Math.min(a.x, b.x),
          Math.min(a.y, b.y),
          Math.max(a.x, b.x),
          Math.max(a.y, b.y),
        ]);
      }
      return occupied;
    },
    setSelection(next) {
      invalidate();
      selection = next;
      redrawTrains();
      if (city) drawSelected(city);
      const snapshot = vehicles.snapshot;
      selectedVehicle =
        snapshot && selection?.kind === 'vehicle'
          ? snapshot.id.subarray(0, snapshot.count).indexOf(selection.id)
          : -1;
      updateVehicleRing();
      selectedWalker = selection?.kind === 'walker' ? selection.id : -1;
      redrawWalkers();
      redrawAircraft();
    },
    setMultiSelection(roads) {
      invalidate();
      if (city) drawMultiSelection(multiSelectionOverlay, city, roads);
    },
    setSignalPreview(loaded, timeS, states) {
      const nodeId = selection?.kind === 'node' ? city!.nodes[selection.node]!.id : null;
      if (loaded === previewLoaded && timeS === previewTimeS && nodeId === previewNode) return;
      previewLoaded = loaded;
      previewTimeS = timeS;
      previewNode = nodeId;
      invalidate();
      const preview = drawSignalPreview(signalPreview, loaded, nodeId, timeS, states);
      canvas.setAttribute(
        'aria-description',
        preview ? `Signal ${nodeId}: phase ${preview.phase + 1}, ${preview.state}` : '',
      );
      if (import.meta.env.MODE === 'test') canvas.dataset.signalPreview = JSON.stringify(preview);
    },
    setRouteOverlay(route) {
      invalidate();
      if (city) drawRoute(routeOverlay, city, route);
    },
    setEditOverlay(overlay) {
      invalidate();
      editPreview = overlay;
      drawEditOverlay(editOverlay, overlay, camera.zoom);
    },
    setHeat(ratios) {
      invalidate();
      if (city) heat.setHeat(ratios);
    },
    setParkingOccupancy(counts) {
      // Snapshots arrive while paused too; redraw only for a changed count (TASK-115).
      const same =
        counts === parkingCounts ||
        (counts !== null &&
          parkingCounts !== null &&
          counts.length === parkingCounts.length &&
          Array.prototype.every.call(counts, (n: number, i: number) => n === parkingCounts![i]));
      parkingCounts = counts;
      if (same) return;
      invalidate();
      // TASK-523: behind the 3D view, redrawing every lot for each snapshot was 15 MB/s of
      // garbage on the full region (`redrawParking` waits until it shows).
      redrawParking();
    },
    setDifference(roads) {
      invalidate();
      difference.clear();
      differenceCount = 0;
      const max = Math.max(1, ...(roads ?? []).map(({ vehicles }) => Math.abs(vehicles)));
      for (const road of roads ?? []) {
        if (!road.vehicles) continue;
        difference.poly(road.surface).fill({
          color: road.vehicles > 0 ? 0xb97750 : 0x4d8e94,
          alpha: 0.35 + (0.5 * Math.abs(road.vehicles)) / max,
        });
        differenceCount++;
      }
      applyVisibility();
    },
    setQueues(snapshot) {
      invalidate();
      if (city) heat.setQueues(snapshot);
    },
    setLayerVisibility(layers) {
      invalidate();
      const recolor = layers.roadClasses !== layerVisibility.roadClasses;
      const reshade = layers.shadows !== layerVisibility.shadows;
      layerVisibility = layers;
      vehicles.setColourByClass(layers.vehicleClasses);
      parkedCars.setStyle(camera.zoom, layers.vehicleClasses);
      if (recolor) redrawTerrain();
      if (reshade) rebuildShadows();
      applyVisibility();
      applyLight();
    },
    setMapPalette(next) {
      if (next === palette) return;
      palette = next;
      paletteStamp++;
      invalidate();
      canvas.dataset.mapPalette = palette === mapPalettes.dark ? 'dark' : 'light';
      labels.setColours(palette.label);
      syncBackground();
      if (!surroundings || !lots) return;
      const terrain = visibleGrades[0]!.terrain;
      const context = drawContext(contextFeatures, palette, !!sourceGeometry?.airport);
      context.setVisible(layerVisibility.context);
      terrain.addChildAt(context.container, terrain.getChildIndex(surroundings.container));
      const walls = surroundings.walls.parent!;
      walls.addChildAt(context.walls, walls.getChildIndex(surroundings.walls));
      surroundings.container.destroy({ children: true, context: true });
      surroundings = context;
      redrawPower();
      placeLandforms(contextFeatures);
      tiledLayers = mapTiled();
      const fresh = drawLots(city!, sourceGeometry, palette.context.parking);
      fresh.stalls.visible = lots.stalls.visible;
      terrain.addChildAt(fresh.container, terrain.getChildIndex(lots.container));
      lots.container.destroy({ children: true, context: true });
      lots = fresh;
      redrawPlaces();
      redrawWalk();
      for (const grade of visibleGrades) {
        grade.terrain.cacheAsTexture(false);
        grade.cacheResolution = 0;
      }
      updateTerrainCache();
      updateLabels();
    },
    setLighting(settings, timeS, origin) {
      // Following the clock, the light moves once a simulated minute.
      const minute = settings.mode === 'clock' ? Math.floor(timeS / 60) : 0;
      if (settings === lighting && minute === lightMinute && origin === lightOrigin) return;
      lighting = settings;
      lightMinute = minute;
      lightOrigin = origin;
      light = sceneLight(mapVisual(settings), minute * 60, undefined, origin);
      applyLight();
    },
    setDisconnected(lanes) {
      invalidate();
      disconnectedOverlay.clear();
      if (!city) return;
      for (const index of lanes) {
        const lane = city.lanes[index]!;
        disconnectedOverlay.poly(lane.polyline, false).stroke({
          width: lane.widthM + 1,
          color: style.signalAmber,
          alpha: 0.8,
          cap: 'round',
        });
      }
    },
    pick(screenX, screenY) {
      const point = camera.screenToWorld({ x: screenX, y: screenY });
      const snapshot = vehicles.snapshot;
      const body = vehicles.pickBody(point);
      const vehicle =
        body !== null
          ? { kind: 'vehicle' as const, id: body }
          : snapshot &&
            pickVehicle(point, camera.zoom, snapshot.id, vehicles.x, vehicles.y, snapshot.count);
      const walker =
        layerVisibility.pedestrians && walkerSnapshot
          ? pickVehicle(
              point,
              camera.zoom,
              walkerSnapshot.id,
              walkerSnapshot.x,
              walkerSnapshot.y,
              walkerSnapshot.count,
            )
          : null;
      const parked = layerVisibility.parkedCars ? parkedCars.pick(point) : null;
      const staticHit = staticPick?.(point, camera.zoom);
      const roadGrade =
        city && staticHit?.kind === 'lane'
          ? cityGrades(city).roadGrades[staticHit.road]!
          : -Infinity;
      const train =
        city?.rail && layerVisibility.rail
          ? pickTrain(
              trainPoses,
              point,
              camera.zoom,
              city.rail,
              staticHit?.kind === 'node' ? cityGrades(city).nodeGrades[staticHit.node]! : roadGrade,
            )
          : null;
      return (
        pickAircraft(aircraftPoses, point, airsideBounds) ??
        train ??
        vehicle ??
        (walker?.kind === 'vehicle' ? { kind: 'walker' as const, id: walker.id } : null) ??
        (parked === null ? null : { kind: 'parked' as const, space: parked }) ??
        (city && layerVisibility.parkingOccupancy ? pickParking(city, point, camera.zoom) : null) ??
        (layerVisibility.busStops ? pickBusStop(busPlacements, point, camera.zoom) : null) ??
        (city && layerVisibility.rail ? pickRail(city, point, camera.zoom, roadGrade) : null) ??
        staticHit ??
        null
      );
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(animation);
      for (const ghost of ghosts) ghost.destroy();
      vehicles.destroy();
      night.destroy();
      parkedCars.destroy();
      hillshade?.destroy({ texture: true, textureSource: true });
      labels.destroy();
      tiles?.destroy();
      if (resizeObserver) {
        resizeObserver.disconnect();
        app.destroy(false, { children: true, context: true });
      }
    },
  };
}
