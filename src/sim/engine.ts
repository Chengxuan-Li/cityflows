import { poseAtDistance } from '../geo/polyline';
import type { CConnector, CLane, CMovement, CompiledCity } from '../network';
import { DETAIL_CELL_M, type DetailArea } from '../network/detail';
import {
  createRouteProvider,
  freeFlowLinkCosts,
  movementPenaltyS,
  reachableLanes,
  roadAccessFilter,
  type LinkCosts,
  type Route,
  type RouteProvider,
  type RouteRequest,
  type RouteResult,
} from '../routing';
import { vehicleClasses, vehiclePurposes, type SimParams, type TripRequest } from '../schema';
import { busBlocks } from '../transit/bus-operations';
import type { Operations } from '../transit/blocks';
import type { RunRecord } from '../transit/ledger';
import { createBuses, withBusPoints, type BusRecord } from './bus';
import { adoptRoadBasis, keepRoads, roadBasis } from '../network/road-basis';
import { createConnectors } from './connectors';
import { createFarField, farRoads } from './far-field';
import {
  CELL,
  cellLayout,
  cellTiers,
  extendLayout,
  createCellModel,
  DEFAULT_CELL_PARAMS,
  QUEUE,
  type CellLayout,
  type CellModel,
} from './cells';
import { focusArea, type Bounds } from './focus';
import { MESO_SPACING_M } from './meso';
import { PUPPET_CAP, packPuppets, type PuppetEntry } from './puppets';
import { stateHash } from './hash';
import { idmAcceleration, stopAcceleration } from './idm';
import { createBusYield } from './bus-yield';
import { createOriginCourtesy } from './origin-courtesy';
import { createIntersections, type IntersectionObserver } from './intersection';
import { createLaneChanges } from './lane-change';
import { createLinkCosts } from './link-costs';
import { createMerges } from './merge';
import { createAccounting } from './metrics';
import { createParking } from './parking';
import { DEFAULT_SIM_PARAMS } from './params';
import {
  createProjector,
  disruptionsOnly,
  patchChanges,
  remapRoute,
  type PatchChanges,
} from './patch';
import {
  createSignalControl,
  patchSignals,
  signalDemand,
  timedSignals,
  type DemandTrip,
} from './signals';
import { createRerouter, vehicleRouteRequest } from './reroute';
import { remainingRouteCost } from '../routing/costs';
import { createWalkers } from './walkers';
import { longStanding } from '../network/trains';
import { createRailCrossings } from './rail-crossings';
import { createAircraftFleet, type AircraftFleet } from './aircraft';
import {
  markRings,
  punctualityBand,
  type CellPuppets,
  type CellsDebug,
  type CellsSummary,
  type DebugRequest,
  type DebugSnapshot,
  type WaitLink,
} from './debug-snapshot';
import type { AirportWind } from './runway-configuration';
import { createAirsideGiveWay } from './airside-give-way';
import {
  createFlightOperations,
  type FlightBoard,
  type FlightOperationsMetrics,
  type TurnaroundEvent,
} from './flight-operations';
import { createGroundVehicles } from './ground-vehicles';
import { mouthAt, keepClearStand } from './keep-clear';
import { keepClearZones } from '../network/keep-clear';
import { createPersons, hasPerson } from './persons';
import { transitNetwork } from '../routing/transit';
import { createTransit, scheduledServices, trainServices, TRANSIT_RIDER_ID } from './transit';
import { createWalkRouter } from '../routing/walk';
import type {
  PatchResult,
  TrafficEngine,
  VehicleCellDetail,
  VehicleDetail,
  VehicleSnapshot,
  VehicleState,
  WalkerDetail,
  WalkerSnapshot,
  SnapshotOptions,
} from './types';
import {
  createVehicles,
  createVehicleProfiles,
  DRIVING,
  QUEUED_ORIGIN,
  QUEUED_DESTINATION,
  PENDING,
  IN_LOT,
  OFF_LANE,
} from './vehicle';

/** TASK-193: added to the cost of each road a rerouting car has already driven on this trip, so
 * the search returns over as few of them as it can (finite, so a route that must return is still
 * found). */
const LAP_PENALTY_S = 1e6;
/** Traffic cells: the facilities a parking choice may find without a route before it gives up. */
const CELLS_PARKING_FAILURES = 8;

type LoadInput = Parameters<TrafficEngine['load']>[0] & {
  routeProvider?: RouteProvider;
  linkCosts?: LinkCosts;
  intersectionObserver?: IntersectionObserver;
  headDetourObserver?: (id: number, lane: number, movement: number) => void;
  originObserver?: (id: number, connector: CConnector, hasGap: boolean) => void;
  walkRouter?: ReturnType<typeof createWalkRouter>;
  debugParkingClaims?: boolean;
  /** TASK-187: check after every step that each lane's list is ordered by position. */
  debugLaneOrder?: boolean;
  /** TASK-211: take none of the step's exact shortcuts (a settled vehicle's rail pass, a car's
   * kept lane plan, the lot stop looked up only on the way to the destination's lane) and check
   * each against the full computation, so a run with it gives the same results. */
  debugSkips?: boolean;
  /** TASK-452: the bus runs and blocks of the plan, where the service is on (`load`). */
  busPlan?: Operations;
  /** Optional fleet driver for scripted scenarios. */
  airsideOperations?: (fleet: AircraftFleet) => {
    step(timeS: number): void;
    metrics?(): FlightOperationsMetrics;
    board?(timeS: number): FlightBoard;
    setWind?(wind: AirportWind): void;
    drainTurnarounds?(): TurnaroundEvent[];
  };
};
const detailStates: (VehicleState | null)[] = [
  null,
  'driving',
  'queued_destination',
  'queued_origin',
  'completed',
  'failed',
  'in_lot',
];

/** Traffic cells, debug overlay: the kinds of record counted by cell (`cellEvent`), and the
 * rolling window of the rates: the last `RATE_MINUTES` simulated minutes and the current one. */
const ENTERED = 0;
const DEPARTED = 1;
const EXITED = 2;
const ARRIVED = 3;
const RATE_MINUTES = 5;
const RATE_SLOTS = RATE_MINUTES + 1;
/** The cells debug summary's delay histogram: 5 s bins up to 4 h. */
const DELAY_BIN_S = 5;
const DELAY_BINS = (4 * 3600) / DELAY_BIN_S;
function createRun({
  compiled,
  trips: requested,
  scenario,
  params: overrides,
  routeProvider,
  linkCosts,
  intersectionObserver,
  headDetourObserver,
  originObserver,
  population,
  walkRouter: injectedWalkRouter,
  debugParkingClaims = false,
  debugLaneOrder = false,
  debugSkips = false,
  busPlan,
  farFieldFocus,
  farFieldCapacity,
  cellsCalibration,
  airsideOperations = (fleet) => createFlightOperations(fleet, scenario.seed, scenario.startS),
}: LoadInput) {
  const params: SimParams = {
    ...DEFAULT_SIM_PARAMS,
    ...scenario.simParams,
    ...overrides,
    intersection: {
      ...DEFAULT_SIM_PARAMS.intersection,
      ...scenario.simParams.intersection,
      ...overrides?.intersection,
    },
  };
  const { dtS, idm, spawnMinGapM } = params;
  // Traffic cells (phase 2): the cell tier, with the overlay router, link costs updated every
  // `updateS` (each moving `alpha` towards the new value), and a share of the reroute checks.
  const cellParams = { ...DEFAULT_CELL_PARAMS, ...params.cells };
  const cellsOn = params.farField === 'cells';
  /** The city as the caller gave it, before the bus points (TASK-489: `patch` compares with it). */
  let given = compiled;
  if (busPlan) compiled = withBusPoints(compiled, params.vehicleClasses.bus.lengthM);
  // TASK-523: the city's road work is keyed by its road basis from the start, so a first move of
  // the walk detail works none of it out again.
  adoptRoadBasis(compiled);
  const provider =
    routeProvider ??
    createRouteProvider({
      laneChangeDistanceM: params.laneChangeDistanceM,
      checkSkips: debugSkips,
      ...((params.router === 'overlay' || cellsOn) && { overlay: {} }),
    });
  const observedCosts = createLinkCosts(
    compiled,
    cellsOn
      ? { ...params, linkCostIntervalS: cellParams.updateS, linkCostAlpha: cellParams.alpha }
      : params,
    scenario.startS,
  );
  const costs = linkCosts ?? observedCosts.costs;
  const walkRouter = injectedWalkRouter ?? createWalkRouter(compiled.walk, debugSkips);
  // TASK-173: the trips as scheduled; each tour in the mode choice turns its car trips into walks
  // in this copy when it chooses to walk as it departs (`createPersons`).
  const trips = requested.slice();
  const parkingCheckSteps = Math.max(1, Math.round(1 / dtS));
  // TASK-452: the vehicles after the trips' are the buses, one a block.
  const firstBus = trips.length;
  const busCount = busPlan?.blocks.length ?? 0;
  const vehicles = createVehicles(
    firstBus + busCount,
    compiled.lanes.length,
    compiled.movements.length,
  );
  const profiles = createVehicleProfiles(params);
  const maxVehicleLength = Math.max(...profiles.map((p) => p.lengthM));
  const profile = (id: number) => profiles[vehicles.vclass[id]!]!;
  for (const [id, trip] of trips.entries()) {
    vehicles.vclass[id] = vehicleClasses.indexOf(trip.vehicleClass ?? 'car');
    vehicles.purpose[id] = vehiclePurposes.indexOf(
      trip.purpose ?? (trip.id.startsWith('through:') ? 'through' : 'private'),
    );
  }
  const reservationAcceleration = new Float64Array(vehicles.count);
  // TASK-523 (hard braking, `driver.anticipation`): the cars braking only for their ungranted
  // line, and the acceleration each would take without it, should the junction grant it now.
  const lineBound: number[] = [];
  const unboundAcceleration = new Float64Array(vehicles.count);
  // TASK-540: a car that asks for its movement in this step while its own (ungranted) line is what
  // brakes it, and the acceleration it has once granted: every other stop ahead, but not the line.
  const grantBound: number[] = [];
  const grantedAcceleration = new Float64Array(vehicles.count);
  let tick = 0;
  const time = () => scenario.startS + tick * dtS;
  const parking = createParking(compiled, trips, scenario, params, vehicles, debugSkips);
  const accounting = createAccounting(compiled, vehicles, parking, time, trips);
  const walkers = createWalkers(
    compiled,
    scenario,
    params,
    vehicles,
    trips.some((trip) => hasPerson(trip) || trip.mode === 'walk'),
    (link, timeS) => signalControl.walkGreen(link, timeS),
  );
  // TASK-174: riders on platforms and in vehicles, where the timetable calls at stops. The
  // vehicles are the crossing controller's runs, or the timetable's where it serves no crossing.
  // TASK-455: and the buses, where they run.
  const busNetwork = busPlan && { transit: compiled.transit!, runs: busPlan.runs };
  const network =
    walkers && (compiled.rail || busNetwork)
      ? transitNetwork(
          compiled,
          params.walkSpeedMps,
          params.walkStepsFactor,
          busNetwork,
          undefined,
          params.trains === 'stateful',
        )
      : null;
  const transit = network
    ? createTransit(
        compiled,
        network,
        params,
        scenario.seed,
        scenario.demand.personsPerResident,
        (timeS) => {
          const trains = railCrossings?.trains?.trains;
          if (trains) return trainServices(trains, network.table);
          return railCrossings?.services() ?? scheduledServices(network, timeS + dtS);
        },
        params.trains === 'stateful',
        busNetwork && { plan: busNetwork, service: () => buses!.operations },
      )
    : null;
  const persons = createPersons(
    compiled,
    trips,
    scenario,
    params,
    vehicles,
    parking,
    accounting,
    walkers,
    population,
    walkRouter,
    { provider, costs },
    transit,
  );
  const connectors = createConnectors(
    compiled,
    trips,
    scenario,
    params,
    vehicles,
    accounting,
    parking,
    persons,
    debugSkips,
  );
  // TASK-170: demand-split signals are timed by the scenario's car trips routed on free-flow
  // costs in the loaded city, from the origin connectors the trips were queued at; routed the
  // first time a demand-split signal needs them (at load, or a live edit that sets one).
  const demandTrips: DemandTrip[] = [];
  for (let id = 0; id < trips.length; id++) {
    const origin = connectors.origin(id);
    const destination = vehicles.destination[id]!;
    if (origin === -1 || destination === -1) continue;
    demandTrips.push({
      origin: compiled.connectors[origin]!,
      destination,
      vehicleClass: vehicleClasses[vehicles.vclass[id]!]!,
      purpose: vehiclePurposes[vehicles.purpose[id]!]!,
    });
  }
  // TASK-523: the loaded city's road basis (`adoptRoadBasis`, at the top), which keeps no walk graph.
  let loadedCity = roadBasis(compiled);
  let demand: Map<string, number> | undefined;
  const timed = (city: CompiledCity) =>
    timedSignals(
      city,
      city.nodes.some((node) => node.signal?.demandSplit)
        ? (demand ??= signalDemand(loadedCity, provider, demandTrips))
        : new Map(),
      params,
    );
  let signalControl = createSignalControl(
    compiled,
    timed(compiled),
    vehicles,
    params,
    scenario.startS,
    () => walkers?.walkCalls(),
    undefined,
    (id, stopM) => railCrossings?.holdRed(id, stopM) ?? -1,
    () => railCrossings?.redHolds() ?? [],
  );
  let merges = createMerges(compiled, vehicles, params, (id, ramp, movement) =>
    intersections.blocksEntry(id, ramp, movement),
  );
  let intersections = createIntersections(compiled, vehicles, params, merges.canEnter, {
    onDecision: intersectionObserver,
    acceleration: (id) => reservationAcceleration[id]!,
    groupRoute,
    routeVersion: () => costs.version,
    signalColors: (timeS, colors) => signalControl.update(timeS, colors),
    checkGranted: debugSkips,
  });
  let railCrossings = createRailCrossings(
    compiled,
    vehicles,
    params,
    scenario.startS,
    (m) => intersections.red(m),
    undefined,
    undefined,
    debugSkips,
  );
  // Airports run their own seeded flight day when the city carries an airside graph.
  const fleet = compiled.airside ? createAircraftFleet(compiled.airside, scenario.seed) : null;
  const operations = fleet ? airsideOperations(fleet) : null;
  // TASK-316: ground vehicles work the turnarounds; the aircraft never see them.
  const drainTurnarounds = operations?.drainTurnarounds?.bind(operations);
  const ground =
    fleet && drainTurnarounds
      ? createGroundVehicles(compiled, {
          snapshot: () => fleet.snapshot(),
          movementSpace: () => fleet.movementSpace(),
          drainTurnarounds,
        })
      : null;
  const airsideGiveWay = (city: CompiledCity) =>
    fleet && city.airside?.crossings.length
      ? createAirsideGiveWay(city, vehicles, params, fleet.crossingClosed)
      : null;
  let giveWay = airsideGiveWay(compiled);
  const hasGrant = (id: number) => intersections.grants[id] !== -1;
  const originCourtesy = createOriginCourtesy(
    compiled,
    vehicles,
    params,
    parking,
    (id) => hasGrant(id) || !!intersections.groupPaths[id],
  );
  // Neither a lane change nor a spawn lands on a lot car's crossing span (TASK-157) or on a span
  // a walker holds (TASK-165).
  const landingBlocked = (lane: number, fromM: number, toM: number) =>
    parking.crossingBlocks(lane, fromM, toM) || !!walkers?.holds(lane, fromM, toM);
  let laneChanges = createLaneChanges(
    compiled,
    vehicles,
    params,
    hasGrant,
    landingBlocked,
    debugSkips,
  );
  // TASK-169: each lane's keep-clear zones, and where a head held short of one stands.
  let keepClear = keepClearZones(compiled, true);
  // TASK-230: each connector's lane, read for every car each step (its destination's lane).
  let connectorLanes = Int32Array.from(compiled.connectors, (c) => c.lane);
  const keepClearStop = new Float64Array(vehicles.count).fill(Infinity);
  const keepClearHeld = new Uint8Array(vehicles.count);
  // TASK-180: the mouth (lane and zone start) where a standing car let a joining car in.
  const yieldedLane = new Int32Array(vehicles.count).fill(-1);
  const yieldedZoneM = new Float64Array(vehicles.count);
  // Where each car's front will come to stand, as far as this step knows (behind its leader's).
  const standFront = new Float64Array(vehicles.count).fill(Infinity);
  let allowedLanes = vehicleClasses.map((name) =>
    compiled.lanes.map((lane) => lane.allowed.includes(name)),
  );
  const signalEpochs = new Map<string, number>();
  const headRoutes = new Map<
    number,
    { request: RouteRequest; results: Map<number, RouteResult> }
  >();
  let headRouteVersion = costs.version;
  /** Traffic cells: a car's reroute check runs at one update in `rerouteShare` (a hash of the car
   * and the update). */
  const rerouteSample = (id: number, timeS: number) => {
    let h = Math.imul(id + 1, 0x9e3779b1) ^ Math.floor(timeS / cellParams.updateS);
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296 < cellParams.rerouteShare;
  };
  const rerouter = cellsOn
    ? createRerouter(
        compiled,
        vehicles,
        { ...params, rerouteIntervalS: cellParams.updateS },
        provider,
        costs,
        debugSkips,
        rerouteSample,
      )
    : createRerouter(compiled, vehicles, params, provider, costs, debugSkips);
  const roadEnteredS = new Float64Array(vehicles.count);
  const roadEnteredM = new Float64Array(vehicles.count);
  /** Traffic cells, debug overlay: the free-flow time of the roads each car has left behind on
   * its trip, and the road it is on (-1: none known). Written as cars move on; read only by
   * `inspect` and the cells debug snapshot (not hashed, no decision reads it). */
  const ffBehindS = new Float64Array(vehicles.count);
  const ffRoad = new Int32Array(vehicles.count).fill(-1);
  /** Car `id` is on road `road` now: the road it was on counts as behind it. */
  function onRoad(id: number, road: number) {
    const last = ffRoad[id]!;
    if (last !== -1 && last !== road) ffBehindS[id]! += roadFreeFlowS[last] ?? 0;
    ffRoad[id] = road;
  }
  const routeReasons: VehicleDetail['routeReason'][] = Array(vehicles.count).fill('initial');
  const fallback = new Uint8Array(vehicles.count);
  const waitingForLane = new Uint8Array(vehicles.count);
  const unresolvedHeads: (Set<number> | undefined)[] = Array(vehicles.count);
  const headDestination = new Int32Array(vehicles.count).fill(-1);
  const sharedFollower = new Int32Array(vehicles.count).fill(-1);
  const pendingHead = new Int32Array(vehicles.count).fill(-1);
  const arrival = new Int32Array(vehicles.count).fill(-1);
  const parkingEdit = new Uint8Array(vehicles.count);
  // TASK-523 (sim speed): the far field's queues, with `farField: 'meso'` on a place with a walk
  // detail; null otherwise, and then no hook below does anything. The focus is the place's
  // opening detail (or the headless run's fixed one) until the camera sets one (`setFocus`).
  // Traffic cells, Track 3: unless the tiers follow the camera (`followCamera`), a place opened
  // with neither has no focus, and its cells stand on `pinned` alone from the load.
  // The demo camera (`allCoarse`): a focus of no cells, so none is micro, whatever else.
  let focus: DetailArea | undefined =
    (cellsOn && cellParams.allCoarse
      ? { cellM: farFieldFocus?.cellM ?? compiled.detail?.cellM ?? DETAIL_CELL_M, cells: [] }
      : undefined) ??
    farFieldFocus ??
    compiled.detail ??
    (cellsOn && !cellParams.followCamera ? { cellM: DETAIL_CELL_M, cells: [] } : undefined);
  // Whether the camera has set the focus (`setFocus`, null included): till then a patch that
  // brings the walk detail (the page loads without one) gives the far field its focus.
  let focusSet = false;
  // The camera's last focus (`setFocus`): kept while the place has no walk detail yet, and
  // applied when a patch brings it (the page loads the region without one).
  let focusBounds: Bounds | null = null;
  // Traffic cells (phase 2): the tiers round the focus, the cell model, and the far field's queues
  // on the queue tier's roads. Phase 3: the tiers follow the focus (`setFocus`, `refocusCells`).
  let cells: CellModel | null = null;
  let layout: CellLayout | null = null;
  // Traffic cells, phase 3: the tiers stand on the union of the camera's latest focus and those
  // it set in the last `dwellS` (a cell the focus leaves keeps its finer tier that long; one it
  // reaches turns finer at once); during a warm-up (`holdCoarse`) on no focus at all.
  let latestFocus: DetailArea | undefined;
  const recentFocus: { cells: readonly number[]; untilS: number }[] = [];
  let appliedCells: readonly number[] = [];
  let coarse = false;
  let tierChanges = 0;
  let handedBack = 0;
  /** Records of cells no longer at the cell tier whose road's lanes had no room for them yet. */
  const handBackPending = new Set<number>();
  let roadFreeFlowS = freeFlowLinkCosts(compiled).roadTravelTimeS;
  /** Traffic cells, phase 5: the records an edit took back to the lanes, and those of them put on
   * their lane with no gap there (`handBack`'s `force`). */
  let editHandBacks = 0;
  let editForced = 0;
  const createFar = () => {
    if (cellsOn && focus) {
      layout = cellLayout(compiled, cellParams);
      const tiers = cellTiers(compiled, focus, cellParams, layout);
      cells = createCellModel(compiled, vehicles.count, tiers, cellParams, cellsCalibration);
      cells.tick(time());
      latestFocus = focus;
      appliedCells = focus.cells.slice().sort((a, b) => a - b);
      const queueRoads = Uint8Array.from(tiers.tier, (t) => Number(t === QUEUE));
      return createFarField(
        compiled,
        vehicles.count,
        focus,
        farFieldCapacity,
        queueRoads,
        cellParams.queueDischarge ? cells.dischargeVph : undefined,
      );
    }
    return params.farField === 'meso' && focus
      ? createFarField(compiled, vehicles.count, focus, farFieldCapacity)
      : null;
  };
  let farField = createFar();
  // TASK-523 (plan Task 8, option 5b): with `multiRate: 'core'`, the far field's roads round the
  // place's opening walk detail (`farRoads`, fixed: never the camera's focus) decide and move every
  // second step, 0.2 s at a time, and their cars stand on the steps between. A movement is coarse
  // only between two coarse roads, so a car changes its rate as it enters a lane. Lanes first,
  // then movements, as `vehicles.occupied` numbers its segments.
  const coarseFor = (city: CompiledCity) => {
    if (params.multiRate !== 'core' || !city.detail) return null;
    const far = farRoads(city, city.detail);
    const coarse = new Uint8Array(city.lanes.length + city.movements.length);
    for (const lane of city.lanes) coarse[lane.idx] = far[lane.road]!;
    for (const m of city.movements)
      coarse[city.lanes.length + m.idx] =
        far[city.lanes[m.fromLane]!.road]! & far[city.lanes[m.toLane]!.road]!;
    return coarse;
  };
  let coarseSegments = coarseFor(compiled);
  /** Whether segment `segment` (`vehicles.occupied`'s numbering) stands this step. */
  const standsNow = (segment: number) => (tick & 1) === 1 && coarseSegments?.[segment] === 1;
  /** Changes between the lanes and the far field's queues, both ways (`farFieldCounts`). */
  let handovers = 0;
  const order = new Uint32Array(vehicles.count);
  const acceleration = new Float64Array(vehicles.count);
  const limit = new Float64Array(vehicles.count);
  const respawning: number[] = [];
  let orderCount = 0;
  /** The step each car in `order` takes this time: `dtS`, or twice it on a coarse segment. */
  const stepDt = new Float64Array(vehicles.count);
  /** The step in which each car last stepped (with `multiRate`). */
  const lastStep = new Int32Array(vehicles.count);
  /** Where each car stood after its own last step (with `multiRate`): a car moved since by
   * something else (out of a lot, a connector, a respawn) steps 0.1 s, not the time it was away. */
  const stepPos = new Float64Array(vehicles.count);
  // TASK-452: null without the bus service, and then no hook below does anything.
  const buses = busPlan
    ? createBuses(compiled, busPlan, firstBus, vehicles, params, scenario, provider, {
        plan(id, lane, positionM, reason) {
          if (hasGrant(id)) intersections.release(id);
          vehicles.attemptedFallbacks[id] = undefined;
          unresolvedHeads[id] = undefined;
          visited[id] = undefined;
          routeReasons[id] = reason;
          planLane(id, lane, positionM);
        },
        leaveLane(id) {
          intersections.leaveGroup(id);
          if (vehicles.lane[id]! >= 0) clearLane(id);
          else if (vehicles.lane[id] !== OFF_LANE) {
            if (hasGrant(id)) intersections.release(id);
            vehicles.remove(id);
            vehicles.lane[id] = OFF_LANE;
          }
        },
        joinLane(id, { lane, positionM }) {
          vehicles.insert(id, lane, positionM);
          zipAtMouth(id, lane, positionM);
          roadEnteredS[id] = time();
          roadEnteredM[id] = positionM;
        },
        gap: (id, at) => hasSpawnGap(at, id),
        hold(id) {
          laneChanges.holding[id] = 1;
        },
        transition: accounting.transition,
        missedTurn: (id) => routeReasons[id] === 'missed_turn',
        inGroup: (id) => !!intersections.groupPaths[id],
      })
    : null;

  const busYield = buses
    ? createBusYield(compiled, vehicles, params, {
        committed: (id) => hasGrant(id) || !!intersections.groupPaths[id],
        parking: (id) => !!parking.moving[id],
        continuation: (movement) => !!intersections.continuations[movement],
      })
    : null;
  if (buses && transit) buses.operations.serve(transit.busRiders);

  function routeFrom(id: number, lane: number, positionM: number) {
    if (id >= firstBus) return buses!.route(id, { lane, positionM });
    const request = vehicleRouteRequest(vehicles, params, id, lane, positionM);
    return provider.route(compiled, costs, request);
  }

  /** Whether `routeFrom(id, lane, 0)` finds a route (TASK-523: the provider may know). */
  function reachableFrom(id: number, lane: number) {
    if (id >= firstBus || !provider.reachable) return routeFrom(id, lane, 0).ok;
    return provider.reachable(compiled, costs, vehicleRouteRequest(vehicles, params, id, lane, 0));
  }

  /** TASK-193: the route of a car that missed its turn or took a head detour, from `lane`. The
   * plain route stands unless it comes back over roads the trip has already driven (`left`, the
   * road being left, among them); then a route over fewer of them wins when one exists. Munich's
   * jam ring behind jg:10802 was fed by cars sent round a 2.5 km lap back to where they missed. */
  const avoidCosts: LinkCosts = { roadTravelTimeS: new Float64Array(0), version: 0 };
  const visited: (Set<number> | undefined)[] = Array(vehicles.count);
  function rerouteFrom(id: number, lane: number, left: number) {
    const result = routeFrom(id, lane, 0);
    if (id >= firstBus) return result;
    const seen = (visited[id] ??= new Set()).add(left);
    const revisits = (roads: number[]) => roads.slice(1).filter((road) => seen.has(road)).length;
    if (!result.ok) return result;
    const plain = revisits(result.route.roads);
    if (!plain) return result;
    avoidCosts.roadTravelTimeS = costs.roadTravelTimeS.slice();
    for (const road of seen)
      avoidCosts.roadTravelTimeS[road] = avoidCosts.roadTravelTimeS[road]! + LAP_PENALTY_S;
    avoidCosts.version++;
    const avoiding = provider.route(
      compiled,
      avoidCosts,
      vehicleRouteRequest(vehicles, params, id, lane, 0),
    );
    return avoiding.ok && revisits(avoiding.route.roads) < plain ? avoiding : result;
  }

  /** Lane changes a route needs after its first road: on each later road, from the lane it
   * enters by to the lane its next movement leaves from, or to the destination's lane. */
  function laterChanges(route: Route) {
    let changes = 0;
    for (let i = 0; i < route.movements.length; i++) {
      const entry = compiled.lanes[compiled.movements[route.movements[i]!]!.toLane]!;
      const leave = route.movements[i + 1];
      const lane =
        leave === undefined ? route.targetLanes.at(-1)![0]! : compiled.movements[leave]!.fromLane;
      changes += Math.abs(compiled.lanes[lane]!.lane - entry.lane);
    }
    return changes;
  }

  function headRouteFrom(id: number, lane: number) {
    const request = vehicleRouteRequest(vehicles, params, id, lane, 0);
    let cached = headRoutes.get(id);
    if (
      !cached ||
      cached.request.toConnector !== request.toConnector ||
      cached.request.vehicleClass !== request.vehicleClass ||
      cached.request.purpose !== request.purpose ||
      cached.request.desiredSpeedFactor !== request.desiredSpeedFactor ||
      cached.request.noise !== request.noise ||
      cached.request.seed !== request.seed
    ) {
      cached = { request, results: new Map() };
      headRoutes.set(id, cached);
    }
    const previous = cached.results.get(lane);
    if (previous) return previous;
    const result = provider.route(compiled, costs, request);
    cached.results.set(lane, result);
    return result;
  }

  function chooseParkingFrom(
    id: number,
    lane: number,
    positionM: number,
    timeS: number,
    atDeparture = false,
    rechoosing = false,
  ) {
    // Traffic cells: a car bound for a cell-tier cell takes the first facility with room in the
    // parking's own order (nearest first), without a route to each; routed as below only when
    // there is no route to it.
    const into = compiled.connectors[vehicles.destination[id]!];
    // Track 2: as it departs, a car looks at a bounded number of facilities with room
    // (`CellParams.departureFacilities`) and gives up routing after `CELLS_PARKING_FAILURES`.
    const bounded = atDeparture && cellParams.departureFacilities > 0;
    const maxFacilities = bounded ? cellParams.departureFacilities : Infinity;
    if (
      cells &&
      id < firstBus &&
      into &&
      cells.tiers.tier[compiled.lanes[into.lane]!.road] === CELL
    ) {
      if (!parking.choose(id, timeS, () => true, atDeparture, maxFacilities)) return undefined;
      const result = routeFrom(id, lane, positionM);
      if (result.ok) return result;
    }
    const routes = new Map<number, RouteResult>();
    // Traffic cells only, a guard (phase 1's stall at 07:57: a few cars re-choosing once a second
    // asked 180,000 routes a step, nearly all without a lane path from the lane they were on):
    // a re-choice en route gives up after `CELLS_PARKING_FAILURES` facilities without a route
    // (the car keeps its target and asks again a second later). Without cells only with
    // `CellParams.parkingGuard` (phase 5: the micro reference of an edit).
    let failures = 0;
    const guarded = cells !== null || cellParams.parkingGuard;
    if (
      !parking.choose(
        id,
        timeS,
        (into) => {
          if (guarded && (rechoosing || bounded) && failures >= CELLS_PARKING_FAILURES)
            return false;
          vehicles.destination[id] = into;
          const result = routeFrom(id, lane, positionM);
          if (!result.ok) {
            failures++;
            return false;
          }
          routes.set(into, result);
          return result.route.costS;
        },
        atDeparture,
        maxFacilities,
      )
    )
      return undefined;
    return routes.get(vehicles.destination[id]!)!;
  }

  function groupRoute(id: number, movement: (typeof compiled.movements)[number]) {
    const route = vehicles.route[id]!;
    const step = vehicles.routeStep[id]!;
    if (
      !fallback[id] &&
      movement.idx === vehicles.movement[id] &&
      route.roads[step + 1] === compiled.lanes[movement.toLane]!.road
    )
      return { route, step };
    const result = rerouteFrom(id, movement.toLane, compiled.lanes[movement.fromLane]!.road);
    return result.ok ? { route: result.route, step: -1 } : null;
  }

  function chooseParkingRoute(
    id: number,
    lane: number,
    positionM: number,
    timeS: number,
    keepCurrent = false,
  ) {
    const previousDestination = vehicles.destination[id]!;
    const result = chooseParkingFrom(id, lane, positionM, timeS, false, keepCurrent);
    if (!result?.ok) return false;
    if (keepCurrent && vehicles.destination[id] === previousDestination) return true;
    vehicles.route[id] = result.route;
    vehicles.routeStep[id] = 0;
    routeReasons[id] = 'parking';
    parkingEdit[id] = 0;
    return true;
  }

  function resumeParkingRoute(id: number, connector: CConnector, timeS: number) {
    const destination = compiled.connectors[vehicles.destination[id]!];
    if (
      parkingEdit[id] ||
      !destination ||
      (parking.required(id) && destination.parking === undefined)
    )
      return chooseParkingRoute(id, connector.lane, connector.positionM, timeS);
    const result = routeFrom(id, connector.lane, connector.positionM);
    if (!result.ok)
      return (
        parking.required(id) && chooseParkingRoute(id, connector.lane, connector.positionM, timeS)
      );
    vehicles.route[id] = result.route;
    vehicles.routeStep[id] = 0;
    return true;
  }

  function leaveRoad(id: number, timeS: number, positionM: number) {
    observedCosts.record(
      compiled.lanes[vehicles.lane[id]!]!.road,
      timeS - roadEnteredS[id]!,
      positionM - roadEnteredM[id]!,
    );
  }

  /** `planLane`'s fallback candidates: movement, then its penalty. */
  const fallbackCandidates: number[] = [];
  function planLane(id: number, lane: number, positionM: number) {
    headRoutes.delete(id);
    intersections.invalidatePlan(id);
    vehicles.headDetourS[id] = 0;
    sharedFollower[id] = -1;
    pendingHead[id] = -1;
    const destination = compiled.connectors[vehicles.destination[id]!]!;
    const route = vehicles.route[id]!;
    const step = vehicles.routeStep[id]!;
    const planned = compiled.movements[route.movements[step] ?? -1];
    arrival[id] = -1;
    vehicles.movement[id] = -1;
    fallback[id] = 0;
    waitingForLane[id] = 0;
    const cleared = intersections.groupPaths[id]?.movements.find(
      (m) => compiled.movements[m]!.fromLane === lane,
    );
    if (cleared !== undefined) {
      vehicles.movement[id] = cleared;
      return;
    }
    if (
      intersections.groupPaths[id] &&
      compiled.roads[compiled.lanes[lane]!.road]!.group !== undefined
    ) {
      waitingForLane[id] = 1;
      return;
    }
    // TASK-481: a bus arrives only on its route's last road; a way that passes its stop's lane
    // before it loops round to it drives on past the stop.
    if (
      destination.lane === lane &&
      destination.positionM >= positionM &&
      (id < firstBus || step === route.roads.length - 1)
    ) {
      arrival[id] = destination.idx;
    } else if (planned?.fromLane === lane && allowedLanes[vehicles.vclass[id]!]![planned.toLane]) {
      vehicles.movement[id] = planned.idx;
    } else {
      const permits = roadAccessFilter(
        compiled,
        vehicleRouteRequest(vehicles, params, id, lane, positionM),
      );
      let routePenalty = Infinity;
      let alternate = -1;
      // TASK-523 (sim speed): the fallback, the cheapest movement whose lane still reaches the
      // destination, is wanted only without an alternate; each reachability check is a route
      // search (a tenth of the region's simulation time at 08:00). Its candidates are kept in
      // the lane's order and checked below, as they were in this loop.
      fallbackCandidates.length = 0;
      for (const idx of compiled.lanes[lane]!.out) {
        const movement = compiled.movements[idx]!;
        if (
          movement.neverGreen ||
          !allowedLanes[vehicles.vclass[id]!]![movement.toLane] ||
          !permits(compiled.lanes[movement.toLane]!.road)
        )
          continue;
        const cost = movementPenaltyS(compiled, movement);
        fallbackCandidates.push(idx, cost);
        const next = compiled.lanes[movement.toLane]!;
        if (
          next.road !== route.roads[step + 1] ||
          !route.targetLanes[step]?.includes(lane) ||
          cost > routePenalty ||
          (cost === routePenalty && idx > alternate)
        )
          continue;
        const finalRoad = step + 1 === route.roads.length - 1;
        const targets = finalRoad ? [destination.lane] : route.targetLanes[step + 1]!;
        // Lead (TASK-131 merge): an inner road of a junction group can be shorter than 10 m; a
        // negative cutoff found no lane at all and sent a car already in its target lane to the
        // fallback, which stranded it when the new route looped back (Munich r:663 > r:275).
        const cutoff = finalRoad
          ? destination.positionM
          : Math.max(0, compiled.roads[next.road]!.lengthM - 10);
        for (const candidate of reachableLanes(
          compiled,
          allowedLanes[vehicles.vclass[id]!]!,
          next.idx,
          cutoff,
          params.laneChangeDistanceM,
        )) {
          if (!targets.includes(candidate.lane)) continue;
          routePenalty = cost;
          alternate = idx;
          break;
        }
      }
      // TASK-076: a car that gave its held change up takes the fallback and reroutes.
      if (alternate !== -1 && !laneChanges.gaveUp[id]) {
        vehicles.movement[id] = alternate;
        return;
      }
      let penalty = Infinity;
      for (let i = 0; i < fallbackCandidates.length; i += 2) {
        const idx = fallbackCandidates[i]!;
        const cost = fallbackCandidates[i + 1]!;
        if (
          !vehicles.attemptedFallbacks[id]?.has(idx) &&
          (cost < penalty || (cost === penalty && idx < vehicles.movement[id]!)) &&
          reachableFrom(id, compiled.movements[idx]!.toLane)
        ) {
          penalty = cost;
          vehicles.movement[id] = idx;
        }
      }
      if (vehicles.movement[id] !== -1) fallback[id] = 1;
      else waitingForLane[id] = Number(!route.targetLanes[step]?.includes(lane));
    }
  }

  function freeFlow(id: number, origin: Pick<CConnector, 'lane' | 'positionM'>) {
    const destination = compiled.connectors[vehicles.destination[id]!]!;
    let position = origin.positionM;
    let travel = 0;
    for (const idx of vehicles.route[id]!.movements) {
      const movement = compiled.movements[idx]!;
      const lane = compiled.lanes[movement.fromLane]!;
      const next = compiled.lanes[movement.toLane]!;
      travel += Math.max(0, lane.lengthM - position) / lane.speedLimitMps;
      travel += movement.lengthM / Math.min(lane.speedLimitMps, next.speedLimitMps);
      position = 0;
    }
    return (
      travel + (destination.positionM - position) / compiled.lanes[destination.lane]!.speedLimitMps
    );
  }

  /** Whether a car holds `idx` that may reach it before a vehicle joining its exit lane does. A
   * holder standing behind an ungranted car on the movement's own approach lane cannot (TASK-452,
   * TASK-523: a car whose grant commit dropped at the line, for a blocked exit or a full queue,
   * keeps those behind it standing with theirs), so a let-out does not wait for it. */
  function movementOccupied(idx: number) {
    let holders = intersections.occupancy[idx]!;
    if (holders <= 0) return false;
    let blocked = false;
    for (
      let id = vehicles.first(compiled.movements[idx]!.fromLane);
      id !== -1 && holders > 0;
      id = vehicles.next[id]!
    ) {
      const grant = intersections.grants[id]!;
      if (grant === idx) {
        if (blocked && vehicles.speed[id]! < 0.1) holders--;
      } else if (
        grant === -1 &&
        vehicles.movement[id] !== -1 &&
        !intersections.continuations[vehicles.movement[id]!]
      )
        blocked = true;
    }
    return holders > 0;
  }

  /** `lengthM`: the span behind `positionM` to keep clear, the vehicle's length by default
   * (TASK-157: a lot car's crossing span on a lane its merge crosses). */
  function hasSpawnGap(
    connector: Pick<CConnector, 'lane' | 'positionM'>,
    vehicle: number,
    lengthM = profile(vehicle).lengthM,
  ) {
    const { lane, positionM } = connector;
    const gap = Math.max(spawnMinGapM, idm.minGapM);
    const maxSpacing = maxVehicleLength + gap;
    // TASK-187: the checks below only conjoin, so their order is free. A car on the lane nearer
    // than the smallest gap any of them allows fails the lane check whatever the mouth rule says;
    // nearly every blocked origin fails so, each step, so this runs first.
    if (!laneClear(lane, positionM, lengthM, maxSpacing, idm.minGapM, false)) return false;
    if (
      positionM < intersections.reservedSpace[lane]! + lengthM + idm.minGapM &&
      intersections.reservedSpace[lane]! > 0
    )
      return false;
    if (railCrossings && !railCrossings.canSpawn(lane, positionM, lengthM)) return false;
    const spacing = lengthM + gap;
    // TASK-452: let out by a driver, a bus needs only the following gap to standing cars.
    const letOut = !!busYield?.letsOut(vehicle);
    if (landingBlocked(lane, positionM - spacing, positionM + gap)) return false;
    // TASK-169: a body joining in a mouth zone, which queued traffic keeps clear, needs only the
    // following gap to cars standing beside it; moving traffic keeps the spawn gap. TASK-180:
    // zip, one at a time: not again in front of a car that has let one in at this mouth.
    const zone = mouthAt(keepClear[lane]!, positionM - lengthM, positionM);
    const follower = zone ? followerAt(lane, positionM) : -1;
    const mouth =
      letOut ||
      (!!zone &&
        (follower === -1 ||
          yieldedLane[follower] !== lane ||
          yieldedZoneM[follower] !== zone.fromM));
    if (positionM < spacing) {
      for (const idx of compiled.lanes[lane]!.in) {
        if (movementOccupied(idx)) return false;
        if (!intersections.continuations[idx]) continue;
        // Continuations have no reservations; protect the spawn gap across their boundary.
        const movement = compiled.movements[idx]!;
        const occupant = vehicles.first(-idx - 1);
        if (
          occupant !== -1 &&
          positionM + movement.lengthM - vehicles.position[occupant]! < spacing
        )
          return false;
        const approach = vehicles.first(movement.fromLane);
        if (
          approach !== -1 &&
          positionM +
            movement.lengthM +
            compiled.lanes[movement.fromLane]!.lengthM -
            vehicles.position[approach]! <
            (letOut && vehicles.speed[approach]! < 0.1 ? lengthM + idm.minGapM : spacing)
        )
          return false;
      }
    }
    if (!laneClear(lane, positionM, lengthM, maxSpacing, gap, mouth)) return false;
    const source = compiled.lanes[lane]!;
    for (const side of [source.left, source.right])
      if (side !== -1 && !laneClear(side, positionM, lengthM, maxSpacing, gap, mouth, source.lane))
        return false;
    const isBus = vehicle >= firstBus;
    if (isBus ? buses!.inBay(vehicle) : parking.leavingSpace(vehicle)) {
      if (!isBus && !parking.departureRoom(vehicle)) return false;
      for (let id = vehicles.last(lane); id !== -1; id = vehicles.previous[id]!) {
        if (vehicles.position[id]! >= positionM) break;
        const gapM = positionM - lengthM - vehicles.position[id]!;
        const follower = profile(id);
        const insertion = idmAcceleration(
          follower.idm,
          vehicles.speed[id]!,
          Math.min(source.speedLimitMps * vehicles.speedFactor[id]!, follower.maxSpeedMps),
          0,
          gapM - vehicles.speed[id]! * dtS,
        );
        if (insertion < -params.mobil.safeDecelMps2) return false;
      }
    }
    if (source.lengthM - positionM < maxSpacing) {
      const tail = intersections.tailPast(lane, gap);
      if (tail !== -1 && source.lengthM - positionM + intersections.tailRearM() < gap) return false;
    }
    return true;
  }

  /** Whether the cars on `lane` up to `maxSpacing` past `positionM` keep `gap` to a body
   * `lengthM` long joining there; in a mouth (`mouth`), standing cars only the minimum gap.
   * TASK-460: with `leaving`, of the cars on `lane` those that change from lane `leaving` of its road,
   * which they hold until their body is across. */
  function laneClear(
    lane: number,
    positionM: number,
    lengthM: number,
    maxSpacing: number,
    gap: number,
    mouth: boolean,
    leaving = -1,
  ) {
    for (
      let id = vehicles.last(lane);
      id !== -1 && vehicles.position[id]! <= positionM + maxSpacing;
      id = vehicles.previous[id]!
    ) {
      if (
        leaving !== -1 &&
        !laneChanges.changesFrom(id, leaving - compiled.lanes[lane]!.lane, tick)
      )
        continue;
      const g = mouth && vehicles.speed[id]! < 0.1 ? idm.minGapM : gap;
      const required = vehicles.position[id]! >= positionM ? profile(id).lengthM + g : lengthM + g;
      if (Math.abs(vehicles.position[id]! - positionM) < required) return false;
    }
    return true;
  }

  /** The car behind `positionM` on `lane`, or -1. */
  function followerAt(lane: number, positionM: number) {
    let follower = -1;
    for (
      let id = vehicles.last(lane);
      id !== -1 && vehicles.position[id]! < positionM;
      id = vehicles.previous[id]!
    )
      follower = id;
    return follower;
  }

  /** TASK-180: after car `id` joined `lane` at `positionM`: a standing car it joined in front of
   * inside a mouth zone, nearer than the spawn gap, has let it in there. */
  function zipAtMouth(id: number, lane: number, positionM: number) {
    yieldedLane[id] = -1;
    const lengthM = profile(id).lengthM;
    const zone = mouthAt(keepClear[lane]!, positionM - lengthM, positionM);
    const follower = vehicles.next[id]!;
    if (
      zone &&
      follower !== -1 &&
      vehicles.speed[follower]! < 0.1 &&
      positionM - vehicles.position[follower]! < lengthM + Math.max(spawnMinGapM, idm.minGapM)
    ) {
      yieldedLane[follower] = lane;
      yieldedZoneM[follower] = zone.fromM;
    }
  }

  const spawnGap = (connector: CConnector, id: number) => {
    const gap = hasSpawnGap(connector, id);
    originCourtesy.consider(id, connector, gap, time());
    originObserver?.(id, connector, gap);
    return gap;
  };

  function releaseTrip(id: number, connector: CConnector, timeS: number) {
    const { lane, positionM } = connector;
    const result = parking.required(id)
      ? chooseParkingFrom(id, lane, positionM, timeS, true)
      : routeFrom(id, lane, positionM);
    if (!result?.ok) return false;
    if (parking.waitsForLeaving(id, connector.idx)) {
      parking.release(id, timeS);
      return 'wait';
    }
    vehicles.route[id] = result.route;
    vehicles.routeStep[id] = 0;
    ffBehindS[id] = 0;
    ffRoad[id] = result.route.roads[0] ?? -1;
    if (vehicles.respawns[id]) {
      // A respawned trip keeps its first departure, free-flow time and reroute schedule.
      routeReasons[id] = 'respawn';
    } else {
      vehicles.freeFlow[id] = freeFlow(id, connector);
      vehicles.departed[id] = timeS;
      rerouter.start(id, timeS);
    }
    roadEnteredS[id] = timeS;
    roadEnteredM[id] = positionM;
    planLane(id, lane, positionM);
    if (parking.startsInLot(id, connector.idx)) {
      vehicles.lane[id] = OFF_LANE;
      vehicles.position[id] = 0;
      vehicles.speed[id] = 0;
      accounting.transition(id, IN_LOT);
    } else {
      vehicles.insert(id, lane, positionM);
      zipAtMouth(id, lane, positionM);
      accounting.transition(id, DRIVING);
    }
    persons.departed(id, timeS);
    return true;
  }

  function proposeLaneChanges() {
    const { occupied } = vehicles;
    laneChanges.startProposals();
    for (let i = 0; i < occupied.length && occupied[i]! < compiled.lanes.length; i++) {
      const lane = compiled.lanes[occupied[i]!]!;
      if ((lane.left === -1 && lane.right === -1) || standsNow(lane.idx)) continue;
      for (let id = vehicles.first(lane.idx); id !== -1; id = vehicles.next[id]!) {
        if (
          vehicles.state[id] !== DRIVING ||
          parking.moving[id] ||
          intersections.groupPaths[id]?.movements.some(
            (m) => compiled.movements[m]!.fromLane === lane.idx,
          )
        )
          continue;
        const discretionary =
          !intersections.groupPaths[id] &&
          intersections.grants[id] === -1 &&
          lane.stopM - vehicles.position[id]! > params.intersection.decisionDistanceM;
        const cleared = intersections.groupPaths[id]?.movements.find(
          (m) => compiled.lanes[compiled.movements[m]!.fromLane]!.road === lane.road,
        );
        const requiredLane =
          cleared === undefined ? undefined : compiled.movements[cleared]!.fromLane;
        if (!laneChanges.propose(id, lane, tick, discretionary, requiredLane)) continue;
        // Gave the change up: take the TASK-048 fallback from this lane, if there is one.
        planLane(id, lane.idx, vehicles.position[id]!);
        if (fallback[id]) continue;
        laneChanges.gaveUp[id] = 0;
        if (params.driver.letWaitingHeadIn) laneChanges.keepAsking(id);
      }
    }
  }

  let leaderOffsetM = 0;
  /** The car that car `id` follows, or -1: `ahead` on its own lane or movement, else the nearest rear
   * on its way. At the end of a lane that is also any car that has left the lane, until its rear is
   * past the end and its front off the movement it took. TASK-460: the way goes on past a lane too
   * short for a body and a gap, for a car that arrives on its lane only to that lane's end.
   * `leaderOffsetM` is from the start of `id`'s lane or movement to the start of the leader's. */
  function leaderOf(
    id: number,
    ahead: number,
    lane: CLane | undefined,
    path: CMovement | null | undefined,
    movement: CMovement | undefined,
  ) {
    leaderOffsetM = 0;
    if (ahead !== -1) return ahead;
    const reachM = maxVehicleLength + idm.minGapM;
    let leader = -1;
    let rearM = Infinity;
    let distanceM = 0;
    let coveredM = 0;
    let next = path ?? (arrival[id] === -1 ? movement : undefined);
    for (let at = lane, step = vehicles.routeStep[id]! + 1; ; step++) {
      if (at) {
        distanceM += at.lengthM;
        const tail = intersections.tailPast(at.idx, 0);
        if (tail !== -1 && tail !== id && (arrival[id] === -1 || intersections.tailRearM() < 0)) {
          leader = tail;
          leaderOffsetM = distanceM + intersections.tailStartM();
          rearM = distanceM + intersections.tailRearM();
        }
      }
      if (!next) break;
      const entering = compiled.lanes[next.toLane]!;
      distanceM += next.lengthM;
      const tail = vehicles.last(entering.idx);
      if (tail !== -1 && tail !== id) {
        if (distanceM + vehicles.position[tail]! - profile(tail).lengthM < rearM) {
          leader = tail;
          leaderOffsetM = distanceM;
        }
      }
      coveredM += entering.lengthM;
      if (leader !== -1 || coveredM >= reachM) break;
      at = entering;
      next = compiled.movements[intersections.plannedFrom(id, at.idx, step)];
      coveredM += next?.lengthM ?? 0;
    }
    return leader;
  }

  /** TASK-523 (hard braking, `driver.anticipation`): the braking a car plans for a red signal at
   * the end of the next lane, for the movement its route takes from there, from within its
   * comfortable braking distance and the decision distance, on the movement into that lane or
   * granted towards it. It binds only while a stop at the comfortable deceleration (half as much
   * again at most) still suffices, so planning never brakes harder than the car would at the
   * line; Infinity where nothing binds. (A lower limit ahead and a blocked exit planned ahead
   * were tried and left out: with the same-step grant, either let the town gridlock.) */
  function anticipation(
    id: number,
    lane: CLane | undefined,
    path: CMovement | null,
    movement: CMovement | undefined,
    granted: boolean,
    position: number,
  ) {
    const onward = path ?? (granted ? movement : undefined);
    const speed = vehicles.speed[id]!;
    if (!onward || speed <= 0 || intersections.groupPaths[id]) return Infinity;
    const b = profile(id).idm.bMps2;
    const nextLane = compiled.lanes[onward.toLane]!;
    const toLine =
      (path ? path.lengthM - position : lane!.lengthM - position + onward.lengthM) +
      nextLane.stopM -
      idm.minGapM;
    if (
      toLine <= 0 ||
      toLine > (speed * speed) / (2 * b) + params.intersection.decisionDistanceM ||
      (speed * speed) / (2 * toLine) > 1.5 * b
    )
      return Infinity;
    const after =
      compiled.movements[vehicles.route[id]?.movements[vehicles.routeStep[id]! + 1] ?? -1];
    if (
      after?.fromLane !== nextLane.idx ||
      intersections.continuations[after.idx] ||
      !intersections.red(after.idx)
    )
      return Infinity;
    return stopAcceleration(speed, toLine, b, dtS);
  }

  function prepareTravel(timeS: number) {
    orderCount = 0;
    lineBound.length = 0;
    const anticipate = params.driver.anticipation;
    const { occupied } = vehicles;
    for (let i = 0; i < occupied.length; i++) {
      const segment = occupied[i]!;
      if (standsNow(segment)) continue;
      const coarse = coarseSegments?.[segment] === 1;
      const head = vehicles.head[segment]!;
      const lane = compiled.lanes[segment];
      const path = lane ? null : compiled.movements[segment - compiled.lanes.length]!;
      const field = lane ? segment : -path!.idx - 1;
      const speedLimit =
        lane?.speedLimitMps ??
        Math.min(
          compiled.lanes[path!.fromLane]!.speedLimitMps,
          compiled.lanes[path!.toLane]!.speedLimitMps,
        );
      let ahead = -1;
      for (let id = head; id !== -1; id = vehicles.next[id]!) {
        order[orderCount++] = id;
        // A coarse car steps the time since it last stepped: 0.2 s, and 0.1 s just after it came
        // from a fine segment or onto the road (no time lost or counted twice as it changes rate),
        // or after anything but its own step moved it.
        const dt =
          coarse && tick - lastStep[id]! === 2 && vehicles.position[id] === stepPos[id]
            ? 2 * dtS
            : dtS;
        lastStep[id] = tick;
        stepDt[id] = dt;
        if (ahead !== -1 || !lane) vehicles.headDetourS[id] = 0;
        if (debugSkips && !parking.moving[id] !== !parking.motion(id))
          throw new Error(`Vehicle ${id}: motion flag differs`);
        if (parking.moving[id] || vehicles.state[id] === QUEUED_DESTINATION) {
          standFront[id] = vehicles.position[id]!;
          ahead = id;
          continue;
        }
        const position = vehicles.position[id]!;
        keepClearStop[id] = Infinity;
        // A safe parking target can fill while the car is en route. Reconsider from here
        // once a second, before a one-way approach commits it to cruising past the target.
        if (
          lane &&
          id < firstBus &&
          !intersections.groupPaths[id] &&
          (tick + id) % parkingCheckSteps <= (coarse ? 1 : 0) &&
          intersections.grants[id] === -1 &&
          parking.needsChoice(id)
        ) {
          const previousDestination = vehicles.destination[id]!;
          if (chooseParkingRoute(id, lane.idx, position, timeS, true)) {
            if (vehicles.destination[id] !== previousDestination) planLane(id, lane.idx, position);
          } else vehicles.destination[id] = previousDestination;
        }
        if (lane) parking.approach(id, lane.idx, position, timeS);
        const destination = arrival[id] === -1 ? undefined : compiled.connectors[arrival[id]!];
        const movement =
          vehicles.movement[id] === -1 ? undefined : compiled.movements[vehicles.movement[id]!];
        if (laneChanges.holding[id] && intersections.grants[id] !== -1) intersections.release(id);
        // TASK-540: it asks for its movement only behind a car on its lane that may go on, and so
        // keeps its grant only behind one: a grant behind a car that lost its own (its exit filled)
        // held the movement and kept a bus in its bay beyond the junction waiting.
        const aheadMovement = ahead === -1 ? -1 : vehicles.movement[ahead]!;
        if (
          lane &&
          aheadMovement !== -1 &&
          intersections.grants[id] !== -1 &&
          intersections.grants[ahead] === -1 &&
          !(intersections.continuations[aheadMovement] && !laneChanges.holding[ahead]) &&
          !intersections.groupPaths[id]
        )
          intersections.release(id);
        const busStop = buses ? buses.stopAhead(id, timeS, lane, path, movement) : Infinity;
        const granted =
          intersections.grants[id] !== -1 ||
          (movement !== undefined && intersections.continuations[movement.idx]);
        let leader = leaderOf(id, ahead, lane, path, movement);
        let offset = leaderOffsetM;
        // TASK-444: a car that took another movement from this lane has its tail across the mouth.
        const turning = ahead === -1 ? (path ?? movement) : undefined;
        const tail = turning
          ? intersections.tailInMouth(id, turning, lane ? position - lane.lengthM : position)
          : -1;
        if (tail !== -1) {
          // Where this car's front meets the tail's body counts as the leader's rear.
          const meets = (lane?.lengthM ?? 0) + intersections.tailAtM();
          if (
            leader === -1 ||
            meets < offset + vehicles.position[leader]! - profile(leader).lengthM
          ) {
            leader = tail;
            offset = meets - vehicles.position[tail]! + profile(tail).lengthM;
          }
        }
        const rear =
          leader === -1 ? Infinity : offset + vehicles.position[leader]! - profile(leader).lengthM;
        limit[id] = Math.max(position, rear - idm.minGapM);
        let obstacle = rear;
        let leaderSpeed = leader === -1 ? 0 : vehicles.speed[leader]!;
        let stopAt = Infinity;
        let lineStop = false;
        if (
          lane &&
          destination &&
          id < firstBus &&
          (parking.needsManoeuvre(destination.idx) || !connectors.canArrive(destination, timeS, id))
        ) {
          // Put the virtual bumper beyond the portal so standstill occurs at the portal.
          stopAt = destination.positionM + idm.minGapM;
        } else if (
          lane &&
          ((movement && !granted) || laneChanges.holding[id] || waitingForLane[id])
        ) {
          stopAt = lane.stopM;
          lineStop = !laneChanges.holding[id] && !waitingForLane[id];
        }
        if (path) stopAt = intersections.zoneStop(path, position) + idm.minGapM;
        if (busStop < stopAt) stopAt = busStop;
        // A driver turning into this same mouth leaves the committed departure its
        // insertion gap. Ordinary through traffic keeps its normal priority. TASK-211: the stop
        // is on the destination's lane, so it binds only there or on the way onto it; the query
        // (pure, and costly at a busy lot) runs only then.
        const parkingLane = connectorLanes[vehicles.destination[id]!] ?? -1;
        const parkingOffset =
          lane?.idx === parkingLane
            ? 0
            : path?.toLane === parkingLane
              ? path.lengthM
              : movement?.toLane === parkingLane && lane
                ? lane.lengthM + movement.lengthM
                : Infinity;
        const parkingStop =
          parkingOffset < Infinity || debugSkips ? parking.arrivalStop(id) : undefined;
        if (parkingStop && parkingStop.lane !== parkingLane)
          throw new Error(`Vehicle ${id}: lot stop off its destination's lane`);
        const lotStop =
          parkingStop && parkingOffset < Infinity
            ? parkingOffset + parkingStop.positionM + idm.minGapM
            : Infinity;
        stopAt = Math.min(stopAt, lotStop);
        if (stopAt < obstacle) {
          obstacle = stopAt;
          leaderSpeed = 0;
        }
        // The stop is the ungranted line alone; `beyond` takes the nearest other standing stop or
        // virtual rear (a yielded-to car's, a leaving bus's, an origin's courtesy gap).
        const lineOnly =
          anticipate &&
          !!lane &&
          !!movement &&
          !granted &&
          stopAt === lane.stopM &&
          !laneChanges.holding[id] &&
          !waitingForLane[id];
        let beyond = Infinity;
        // TASK-157: so is the span a merging lot car crosses, on its lane or the next one.
        const crossingStop = lane
          ? Math.min(
              parking.crossingStop(lane.idx, position),
              movement
                ? lane.lengthM + movement.lengthM + parking.crossingStop(movement.toLane, 0)
                : Infinity,
            )
          : path!.lengthM + parking.crossingStop(path!.toLane, 0);
        if (crossingStop < Infinity) {
          beyond = Math.min(beyond, crossingStop);
          if (crossingStop < obstacle) {
            obstacle = crossingStop;
            leaderSpeed = 0;
          }
          limit[id] = Math.min(limit[id]!, Math.max(position, crossingStop - idm.minGapM));
        }
        // TASK-111: a held crossing's near edge is a standing obstacle, clamped like a stop line.
        const walkerStop = walkers?.blocking ? walkers.hold(id, lane, path) : Infinity;
        if (walkerStop < Infinity) {
          beyond = Math.min(beyond, walkerStop);
          if (walkerStop < obstacle) {
            obstacle = walkerStop;
            leaderSpeed = 0;
          }
          limit[id] = Math.min(limit[id]!, Math.max(position, walkerStop - idm.minGapM));
        }
        const railStop = railCrossings?.hold(id, field) ?? Infinity;
        railCrossings?.binding(id, railStop + idm.minGapM <= obstacle + 1e-6);
        if (railStop < Infinity) {
          beyond = Math.min(beyond, railStop + idm.minGapM);
          if (railStop + idm.minGapM < obstacle) {
            obstacle = railStop + idm.minGapM;
            leaderSpeed = 0;
          }
          limit[id] = Math.min(limit[id]!, Math.max(position, railStop));
        }
        // TASK-298: a crossing an aircraft occupies or approaches is a stop, as a rail one.
        const airsideStop = giveWay ? giveWay.hold(id, lane, path) : Infinity;
        if (airsideStop < Infinity) {
          beyond = Math.min(beyond, airsideStop + idm.minGapM);
          if (airsideStop + idm.minGapM < obstacle) {
            obstacle = airsideStop + idm.minGapM;
            leaderSpeed = 0;
          }
          limit[id] = Math.min(limit[id]!, Math.max(position, airsideStop));
        }
        const driving = profile(id);
        // TASK-169: keep clear. Where its front would stand (behind a leader, projected by the
        // leader's braking distance but no farther than behind the leader's own stand, or at a
        // stop) would leave its body on a keep-clear zone, it stops short of the zone: from 1.5
        // times its comfortable braking distance short of that stand (at least the decision
        // distance), if it can stop there at its comfortable deceleration, and then until it
        // stands there. A head at its stop line first moves up to the line if that clears the
        // zone; one waiting short of a zone for its junction counts that stand as its stop line.
        const zones = lane ? keepClear[lane.idx]! : undefined;
        const atStopLine = !!lane && stopAt === lane.stopM && obstacle === stopAt;
        let standM = obstacle - idm.minGapM + (leaderSpeed * leaderSpeed) / (2 * idm.bMps2);
        if (leader !== -1 && obstacle === rear)
          standM = Math.min(
            standM,
            offset + standFront[leader]! - profile(leader).lengthM - idm.minGapM,
          );
        const front = zones?.length
          ? keepClearStand(
              zones,
              driving.lengthM,
              standM,
              destination?.lane === lane!.idx ? destination.positionM : Infinity,
              atStopLine ? lane!.stopM : -Infinity,
            )
          : null;
        const ownSpeed = vehicles.speed[id]!;
        const braking = (ownSpeed * ownSpeed) / (2 * driving.idm.bMps2);
        const movesUp = front !== null && front > obstacle - idm.minGapM;
        if (
          front !== null &&
          (movesUp
            ? atStopLine && front + idm.minGapM <= rear
            : keepClearHeld[id]
              ? front >= position - 1e-6
              : front - position >= braking &&
                front - position <=
                  Math.max(params.intersection.decisionDistanceM, 1.5 * braking + idm.minGapM))
        ) {
          keepClearHeld[id] = 1;
          obstacle = front + idm.minGapM;
          leaderSpeed = 0;
          if (!movesUp) limit[id] = Math.min(limit[id]!, Math.max(position, front));
          if (ahead === -1) keepClearStop[id] = front;
        } else keepClearHeld[id] = 0;
        standFront[id] = keepClearHeld[id] ? front! : standM;
        const desiredSpeed = Math.min(speedLimit * vehicles.speedFactor[id]!, driving.maxSpeedMps);
        walkers?.account(
          id,
          walkerStop < Infinity && walkerStop <= obstacle,
          vehicles.speed[id]!,
          desiredSpeed,
          walkerStop - position,
        );
        const followingAcceleration = idmAcceleration(
          driving.idm,
          vehicles.speed[id]!,
          desiredSpeed,
          leaderSpeed,
          obstacle - position,
        );
        acceleration[id] = followingAcceleration;
        // TASK-443 (TASK-433's A): the head at a stop sign brakes to a stand where it waits (its line,
        // or the stand keep clear gives it) and follows only the car ahead past the line.
        if (
          params.driver.stopLineBraking &&
          movement &&
          atStopLine &&
          intersections.stopSign(movement)
        )
          acceleration[id] = Math.min(
            stopAcceleration(ownSpeed, obstacle - idm.minGapM - position, driving.idm.bMps2, dt),
            idmAcceleration(
              driving.idm,
              ownSpeed,
              desiredSpeed,
              leader === -1 ? 0 : vehicles.speed[leader]!,
              rear - position,
            ),
          );
        // TASK-443 (TASK-433's B): a signal's stop line binds also behind a leader still short of it:
        // the car brakes for both, not only for the nearer one.
        if (
          params.driver.signalLineBraking &&
          movement &&
          lane &&
          !granted &&
          stopAt === lane.stopM &&
          obstacle === rear &&
          !intersections.signalAllows(id, movement)
        )
          acceleration[id] = Math.min(
            followingAcceleration,
            idmAcceleration(driving.idm, ownSpeed, desiredSpeed, 0, stopAt - position),
          );
        const requester = lane ? laneChanges.yieldingTo[id]! : -1;
        const busRear = busYield ? busYield.rearM[id]! : NaN;
        if (requester !== -1 || busRear < Infinity) {
          // TASK-076: the requester's projected rear is a standing leader, braked for at no
          // more than bMps2 (the yielder was picked only if that suffices). TASK-452: so is the
          // rear of a bus that leaves its bay.
          const virtualRear = Math.min(
            requester === -1
              ? Infinity
              : vehicles.position[requester]! - profile(requester).lengthM,
            busRear < Infinity ? busRear : Infinity,
          );
          limit[id] = Math.min(limit[id]!, Math.max(position, virtualRear - idm.minGapM));
          beyond = Math.min(beyond, virtualRear);
          acceleration[id] = Math.min(
            acceleration[id]!,
            Math.max(
              -driving.idm.bMps2,
              idmAcceleration(
                driving.idm,
                vehicles.speed[id]!,
                desiredSpeed,
                0,
                virtualRear - position,
              ),
            ),
          );
        }
        const courtesy = lane ? originCourtesy.hold(id) : null;
        if (courtesy) {
          limit[id] = Math.min(limit[id]!, courtesy.frontM);
          beyond = Math.min(beyond, courtesy.frontM + idm.minGapM);
          acceleration[id] = Math.min(
            acceleration[id]!,
            Math.max(
              -params.mobil.safeDecelMps2,
              idmAcceleration(
                driving.idm,
                vehicles.speed[id]!,
                desiredSpeed,
                0,
                courtesy.frontM + idm.minGapM - position,
              ),
            ),
          );
        }
        // A grant removes the virtual stop line on the next step. Predict its motion
        // from physical following, including for grants awarded later in this resolve.
        // Evaluate at the capped speed: free-flow braking toward a lower limit is not a stop.
        const reservationLeader =
            lane && !granted ? (leader === -1 ? 0 : vehicles.speed[leader]!) : leaderSpeed,
          reservationRear = lane && !granted ? rear : obstacle;
        reservationAcceleration[id] =
          vehicles.speed[id]! <= desiredSpeed &&
          reservationLeader === leaderSpeed &&
          reservationRear === obstacle
            ? followingAcceleration
            : idmAcceleration(
                driving.idm,
                Math.min(vehicles.speed[id]!, desiredSpeed),
                desiredSpeed,
                reservationLeader,
                reservationRear - position,
              );
        if (movement?.turn === 'merge' && lane && !granted && stopAt < rear) {
          acceleration[id] = Math.min(
            merges.stopAcceleration(id, movement),
            idmAcceleration(
              driving.idm,
              vehicles.speed[id]!,
              desiredSpeed,
              leader === -1 ? 0 : vehicles.speed[leader]!,
              rear - position,
            ),
          );
        }

        const plan = anticipate
          ? anticipation(id, lane, path, movement, !!granted, position)
          : Infinity;
        if (
          lineOnly &&
          obstacle === stopAt &&
          !keepClearHeld[id] &&
          acceleration[id] === followingAcceleration
        ) {
          unboundAcceleration[id] = Math.min(
            plan,
            idmAcceleration(
              driving.idm,
              vehicles.speed[id]!,
              desiredSpeed,
              rear <= beyond && leader !== -1 ? vehicles.speed[leader]! : 0,
              Math.min(rear, beyond) - position,
            ),
          );
          lineBound.push(id);
        }
        if (plan < acceleration[id]!) acceleration[id] = plan;
        // Ask for entry before the ungranted stop line would force braking, and as soon as the
        // car ahead on this lane may enter, so a platoon flows through a green or continuation.
        const speed = vehicles.speed[id]!;
        const requestDistance = Math.max(
          params.intersection.decisionDistanceM,
          (speed * speed) / (2 * driving.idm.bMps2) + idm.minGapM,
        );
        if (
          lane &&
          movement &&
          !laneChanges.holding[id] &&
          requester === -1 &&
          // It stands for the bus on this lane, or at its stop line.
          !(busRear <= lane.lengthM || busRear === Infinity) &&
          !courtesy &&
          !granted &&
          (ahead === -1 ||
            intersections.grants[ahead] !== -1 ||
            (intersections.continuations[vehicles.movement[ahead]!] &&
              !laneChanges.holding[ahead])) &&
          Math.min(lane.stopM, keepClearStop[id]! + idm.minGapM) - position <= requestDistance
        ) {
          intersections.request(id, movement);
          // TASK-540: granted in this step's resolve, it drives on in this step. Braking for one
          // step at a line it may cross stood a car entering a short lane at speed (a junction's
          // inner road, a lane between two close nodes) still within one step.
          if (lineStop && !keepClearHeld[id] && obstacle === lane.stopM) {
            const stop = Math.min(
              busStop,
              lotStop,
              crossingStop,
              walkerStop,
              railStop + idm.minGapM,
              airsideStop + idm.minGapM,
            );
            const free = idmAcceleration(
              driving.idm,
              speed,
              desiredSpeed,
              stop < rear ? 0 : leader === -1 ? 0 : vehicles.speed[leader]!,
              Math.min(stop, rear) - position,
            );
            grantedAcceleration[id] =
              stop < rear && free < -driving.idm.bMps2
                ? Math.max(
                    free,
                    stopAcceleration(speed, stop - idm.minGapM - position, driving.idm.bMps2, dtS),
                  )
                : free;
            grantBound.push(id);
          }
        }
        ahead = id;
      }
    }
  }

  function resolve(timeS: number) {
    laneChanges.resolve(tick, (id, lane, positionM) => {
      if (intersections.grants[id] !== -1) intersections.release(id);
      vehicles.remove(id);
      vehicles.insert(id, lane, positionM);
      planLane(id, lane, positionM);
      vehicles.stopped[id] = 0;
      vehicles.junctionWaiting[id] = 0;
    });
    // Use the resolved lanes for following distances and entry requests while positions
    // and speeds are still from the start of the step.
    busYield?.update(buses!.asking(), timeS);
    prepareTravel(timeS);
    intersections.resolve();
    for (const id of grantBound)
      if (intersections.grants[id] !== -1) acceleration[id] = grantedAcceleration[id]!;
    grantBound.length = 0;
    // TASK-523 (hard braking): a car the junction has just let in does not brake for its line.
    // With `driver.anticipation` on, this takes over from TASK-540's same-step grant above for the
    // cars both cover (it also keeps the virtual rears and the planned stop past a short lane).
    for (const id of lineBound) {
      const movement = vehicles.movement[id]!;
      if (
        intersections.grants[id] !== -1 ||
        (movement !== -1 && intersections.continuations[movement])
      )
        acceleration[id] = unboundAcceleration[id]!;
    }
  }

  function detourHeads() {
    // Retain only this cost epoch's suffixes; physical eligibility below is never cached.
    if (headRouteVersion !== costs.version) {
      headRoutes.clear();
      headRouteVersion = costs.version;
    }
    for (const segment of vehicles.occupied) {
      const lane = compiled.lanes[segment];
      if (!lane) break;
      const id = vehicles.first(segment);
      const planned =
        vehicles.movement[id] === -1 ? undefined : compiled.movements[vehicles.movement[id]!];
      // TASK-452: a bus keeps to its binding way.
      const blocked =
        id < firstBus &&
        vehicles.state[id] === DRIVING &&
        !intersections.groupPaths[id] &&
        planned &&
        vehicles.speed[id]! < 0.1 &&
        lane.stopM - vehicles.position[id]! <= params.intersection.decisionDistanceM &&
        !laneChanges.holding[id]
          ? intersections.blockedExit(id, planned)
          : null;
      if (!blocked || !planned) {
        vehicles.headDetourS[id] = 0;
        sharedFollower[id] = -1;
        continue;
      }
      if (intersections.red(planned.idx)) continue;
      vehicles.headDetourS[id] = vehicles.headDetourS[id]! + dtS;
      const early = vehicles.headDetourS[id]! + 1e-9 < params.headDetourS;
      if (early) {
        const follower = vehicles.next[id]!;
        const next = compiled.movements[vehicles.movement[follower] ?? -1];
        const exit = intersections.exitLane(id, planned);
        const sharedQueue =
          follower !== -1 &&
          vehicles.state[follower] === DRIVING &&
          vehicles.speed[id] === 0 &&
          vehicles.speed[follower] === 0 &&
          vehicles.position[id]! - vehicles.position[follower]! <=
            profile(id).lengthM + idm.minGapM + 0.1 &&
          blocked === 'exit-full' &&
          next !== undefined &&
          !intersections.red(next.idx) &&
          exit !== -1 &&
          intersections.exitLane(follower, next) !== -1 &&
          intersections.exitLane(follower, next) !== exit &&
          !intersections.blockedExit(follower, next);
        if (!sharedQueue) {
          sharedFollower[id] = -1;
          continue;
        }
        if (sharedFollower[id] === follower) continue;
        sharedFollower[id] = follower;
      }
      if (lane.out.length < 2) continue;
      const permits = roadAccessFilter(
        compiled,
        vehicleRouteRequest(vehicles, params, id, lane.idx, vehicles.position[id]!),
      );
      let best = -1;
      let cost = Infinity;
      if (headDestination[id] !== vehicles.destination[id]) unresolvedHeads[id] = undefined;
      let plannedChanges = -1;
      for (const idx of lane.out) {
        const movement = compiled.movements[idx]!;
        const tail = vehicles.last(movement.toLane);
        if (
          idx === planned.idx ||
          movement.neverGreen ||
          (early && intersections.red(idx)) ||
          vehicles.attemptedFallbacks[id]?.has(idx) ||
          !allowedLanes[vehicles.vclass[id]!]![movement.toLane] ||
          !permits(compiled.lanes[movement.toLane]!.road) ||
          (tail !== -1 && vehicles.position[tail]! < profile(id).lengthM + idm.minGapM) ||
          intersections.blockedExit(id, movement)
        )
          continue;
        const result = headRouteFrom(id, movement.toLane);
        // TASK-208: another lane of the blocked movement's own next road gets round a car
        // standing on that road, but not round a queue beyond it: a route that needs two or more
        // lane changes after that road beyond the planned exit's runs beside the queue and has to
        // merge back into it (Munich r:53 and r:1306 into r:700 lane 0, then two changes into the
        // jughandle's lane 2 on r:698 and r:654, most of them missed). TASK-223: one extra change
        // is still taken; refusing it too held heads at many Munich stop lines (fixed-time +6.7%).
        if (
          result.ok &&
          compiled.lanes[movement.toLane]!.road === compiled.lanes[planned.toLane]!.road
        ) {
          if (plannedChanges === -1) {
            const own = headRouteFrom(id, planned.toLane);
            plannedChanges = own.ok ? laterChanges(own.route) : Infinity;
          }
          if (laterChanges(result.route) >= plannedChanges + 2) continue;
        }
        if (
          result.ok &&
          !result.route.movements.includes(planned.idx) &&
          !result.route.movements.some((m) => unresolvedHeads[id]?.has(m)) &&
          (result.route.costS < cost || (result.route.costS === cost && idx < best))
        ) {
          best = idx;
          cost = result.route.costS;
        }
      }
      if (best === -1) continue;
      if (hasGrant(id)) intersections.release(id);
      if (pendingHead[id] === -1) pendingHead[id] = planned.idx;
      vehicles.movement[id] = best;
      fallback[id] = 2;
      vehicles.headDetourS[id] = 0;
    }
  }

  function reachDestination(id: number, connector: CConnector, timeS: number) {
    if (buses?.atStop(id, connector, timeS)) return;
    vehicles.position[id] = connector.positionM;
    vehicles.speed[id] = 0;
    if (
      connector.parking !== undefined &&
      (parking.full(connector.idx, id) || !parking.admits(id, connector.idx))
    ) {
      parking.reject(id, timeS);
      const lane = vehicles.lane[id]!;
      const result = chooseParkingFrom(id, lane, connector.positionM, timeS);
      if (!result?.ok) {
        leaveRoad(id, timeS, connector.positionM);
        vehicles.remove(id);
        accounting.fail(id, 'no_parking');
        return;
      }
      vehicles.route[id] = result.route;
      vehicles.routeStep[id] = 0;
      routeReasons[id] = 'parking';
      if (vehicles.state[id] === QUEUED_DESTINATION) accounting.transition(id, DRIVING);
      planLane(id, lane, connector.positionM);
      return;
    }
    if (parking.needsManoeuvre(connector.idx)) {
      if (
        connectors.canArrive(connector, timeS, id) &&
        parking.startArrival(id, connector.idx, timeS)
      ) {
        if (!connectors.arrive(connector, timeS, id))
          throw new Error('Parking entry admission changed within a step');
        if (parking.lotArrival(connector.idx)) {
          leaveRoad(id, timeS, connector.positionM);
          // TASK-156: an entry on a public aisle lane keeps the arriving car in it.
          const held = parking.motion(id)!.laneHeld;
          if (!held) vehicles.remove(id);
          intersections.release(id);
          laneChanges.leaveLane(id);
          if (!held) {
            vehicles.lane[id] = OFF_LANE;
            vehicles.position[id] = 0;
          }
          accounting.transition(id, IN_LOT);
        } else accounting.transition(id, QUEUED_DESTINATION);
      } else {
        if (vehicles.state[id] !== QUEUED_DESTINATION)
          accounting.transition(id, QUEUED_DESTINATION);
        vehicles.waiting[id] = vehicles.waiting[id]! + dtS;
      }
      return;
    }
    if (connectors.arrive(connector, timeS, id)) {
      parking.arrive(id, connector.idx, timeS);
      leaveRoad(id, timeS, connector.positionM);
      vehicles.remove(id);
      accounting.complete(id, timeS);
    } else {
      if (vehicles.state[id] !== QUEUED_DESTINATION) accounting.transition(id, QUEUED_DESTINATION);
      else vehicles.waiting[id] = vehicles.waiting[id]! + dtS;
    }
  }

  function clearLane(id: number) {
    if (vehicles.lane[id] === OFF_LANE) return;
    leaveRoad(id, time(), vehicles.position[id]!);
    vehicles.remove(id);
    intersections.release(id);
    laneChanges.leaveLane(id);
    vehicles.lane[id] = OFF_LANE;
  }

  /** TASK-523 (sim speed): whether a car at step `step` of its route drives road `road` as a
   * queue: a far road that is neither the first nor the last of its route (it departs and
   * arrives in the lanes), with a movement on from it. Buses always drive in the lanes. */
  function drivesQueued(id: number, road: number, step: number) {
    if (!farField || id >= firstBus || !farField.far[road]) return false;
    const route = vehicles.route[id];
    return (
      !!route &&
      // A car still on a junction group's path drives it out on the lanes.
      !intersections.groupPaths[id] &&
      step > 0 &&
      step < route.roads.length - 1 &&
      route.roads[step] === road &&
      (route.movements[step] ?? -1) !== -1
    );
  }

  /** Whether movement `movement` takes a car at its route's step onto a far road whose queue
   * is full, or whose queue on the car's exit lane there reaches back to the lane's start: it
   * waits at its line (or the movement's end) until there is room. */
  function queueFull(id: number, movement: number) {
    if (!farField) return false;
    const route = vehicles.route[id];
    const step = vehicles.routeStep[id]!;
    if (!route || route.movements[step] !== movement) return false;
    const road = route.roads[step + 1]!;
    if (drivesCell(id, road, step + 1)) {
      const { cellOfRoad } = cells!.tiers;
      return !cells!.accepts(cellOfRoad[road]!, cellOfRoad[route.roads[step]!]!);
    }
    return drivesQueued(id, road, step + 1) && !queueRoom(id, road, step + 1);
  }

  /** TASK-523 (Phase E): whether a car can join `road`'s queue at its route's step `step`: the
   * queue has room, and the car's exit lane there has room at its start behind the last queued
   * car (spillback: a full lane holds the cars before it where they are). */
  function queueRoom(id: number, road: number, step: number) {
    if (!farField!.queues.hasRoom(road)) return false;
    const exit = compiled.movements[vehicles.route[id]!.movements[step]!]!.fromLane;
    return queueTailM(road, exit, id) >= 0;
  }

  /** The car's queue on its road, from `positionM` of `lane` to its handover point, in the
   * metres of its exit lane (where it is drawn and leaves for the lanes). */
  function enterQueue(id: number, lane: number, positionM: number, timeS: number) {
    onRoad(id, compiled.lanes[lane]!.road);
    const ff = farField!;
    const route = vehicles.route[id]!;
    const step = vehicles.routeStep[id]!;
    const road = route.roads[step]!;
    const exit = compiled.lanes[compiled.movements[route.movements[step]!]!.fromLane]!;
    const entry = compiled.lanes[lane]!;
    const toMicro =
      !drivesQueued(id, route.roads[step + 1]!, step + 1) &&
      !drivesCell(id, route.roads[step + 1]!, step + 1);
    if (ff.queues.road[id] === -1) handovers++;
    const endM = Math.max(0, exit.lengthM - ff.handoverM(road, toMicro));
    const fromM = Math.min(endM, (positionM * exit.lengthM) / Math.max(entry.lengthM, 1e-9));
    const speed = Math.max(
      0.1,
      Math.min(entry.speedLimitMps * vehicles.speedFactor[id]!, profile(id).maxSpeedMps),
    );
    // At least the free-flow time along the road; into a further far road, also the junction's
    // delay as the router counts it (a car handed back to the lanes drives the junction itself).
    const junctionS = toMicro
      ? 0
      : (cells ? cellParams.queuePenalties : 1) *
        movementPenaltyS(compiled, compiled.movements[route.movements[step]!]!);
    // Into a further far road the junction's discharge for the movement's class; back to the
    // lanes the road's own flow (the lanes then give the junction its capacity).
    ff.queues.enter(
      id,
      road,
      timeS,
      (endM - fromM) / speed + junctionS,
      fromM,
      endM,
      toMicro ? undefined : ff.dischargeS(route.movements[step]!),
    );
    ff.entryLane[id] = lane;
    vehicles.lane[id] = OFF_LANE;
    const tailM = queueTailM(road, exitLane(id), id);
    if (tailM < 0) joinedFull[joiningForced ? 'forced' : 'late']++;
    vehicles.position[id] = Math.max(0, Math.min(fromM, tailM));
    vehicles.speed[id] = speed;
    vehicles.movement[id] = -1;
    arrival[id] = -1;
  }

  /** A queued car's exit lane, where it is drawn and leaves the queue. */
  function exitLane(id: number) {
    return compiled.movements[vehicles.route[id]!.movements[vehicles.routeStep[id]!]!]!.fromLane;
  }

  /** How far along its exit lane a queued car may be drawn: short of the lane's last car. */
  function queueCap(id: number, lane = exitLane(id)) {
    const tail = vehicles.last(lane);
    return tail === -1 ? Infinity : vehicles.position[tail]! - profile(tail).lengthM - idm.minGapM;
  }

  /** Where a queued car is drawn: on its exit lane at its drawn position (`stepQueues`), and how
   * far it is still across from its entry lane. */
  function queuedPose(id: number) {
    const ff = farField!;
    const lane = exitLane(id);
    const positionM = vehicles.position[id]!;
    const span = ff.queues.toM[id]! - ff.queues.fromM[id]!;
    const across =
      span > 0 ? Math.min(1, Math.max(0, (positionM - ff.queues.fromM[id]!) / span)) : 1;
    return {
      lane,
      positionM,
      lateralM: ff.lateralM(ff.entryLane[id]!, lane) * (1 - across),
    };
  }

  /** Traffic cells, Track 3: each cell's box (its lanes' and their movements' points: min x, min
   * y, max x, max y), for `coarseCars`' view test; made again for a new city or layout. */
  let cellBoxes = new Float64Array(0);
  let cellBoxesOf: { city: CompiledCity; layout: CellLayout } | null = null;
  function boxesOfCells() {
    if (cellBoxesOf?.city === compiled && cellBoxesOf.layout === layout) return cellBoxes;
    const { cellCount, cellOfRoad } = layout!;
    cellBoxes = new Float64Array(4 * cellCount);
    for (let c = 0; c < cellCount; c++)
      cellBoxes.set([Infinity, Infinity, -Infinity, -Infinity], 4 * c);
    const grow = (c: number, points: readonly { x: number; y: number }[]) => {
      if (c < 0) return;
      for (const { x, y } of points) {
        cellBoxes[4 * c] = Math.min(cellBoxes[4 * c]!, x);
        cellBoxes[4 * c + 1] = Math.min(cellBoxes[4 * c + 1]!, y);
        cellBoxes[4 * c + 2] = Math.max(cellBoxes[4 * c + 2]!, x);
        cellBoxes[4 * c + 3] = Math.max(cellBoxes[4 * c + 3]!, y);
      }
    };
    for (const lane of compiled.lanes) grow(cellOfRoad[lane.road]!, lane.polyline);
    for (const m of compiled.movements)
      grow(cellOfRoad[compiled.lanes[m.fromLane]!.road]!, m.polyline);
    cellBoxesOf = { city: compiled, layout: layout! };
    return cellBoxes;
  }
  /** Records looked at by `coarseCars` so far (none while no coarse cell with records is in view). */
  let coarseScanned = 0;
  const coarseOrder: number[] = [];
  let coarseLane = new Int32Array(0);
  let coarseAlong = new Float64Array(0);
  let coarsePathM = new Float64Array(0);
  let coarseMovement = new Int32Array(0);
  let coarseRoadS = new Float64Array(0);
  let coarseNext = new Int32Array(0);
  let coarseRoad = new Int32Array(0);

  /**
   * Traffic cells, Track 3: where the records of the cell-tier cells in `view` are drawn, read
   * only (a code path apart from the hand-overs; nothing here changes the run). A record stands at
   * its progress along its stored route: the free-flow time its cell's clock has taken it (`gone`)
   * over its roads' free-flow times, each road with its movement on (the exit road without), on
   * the lane it turns from. On a lane the records keep, in order of arrival (the one further on
   * came first: a cell's records all go at its rate; at the end, by due time), `MESO_SPACING_M`
   * apart, so a queue at an exit stands back along its road. The progress is continuous in time
   * (a change of `g` changes its rate, not where it is). Only cells whose box meets `view` are
   * looked at, all their records (so a car is drawn at the same place whatever the view), and
   * only those whose point lies in `view` are returned.
   */
  /** Traffic cells, Track 3: where record `id` is at `timeS` on its route, by the cell clock's
   * free-flow time gone (a record waiting in its exit's queue at its exit road's end): its road,
   * the lane its next movement leaves from, that movement (-1 on its exit road), its lane and
   * movement's length, the road's free-flow time and how far along it is at free flow, in the
   * `coarse*` arrays. Read only (`coarseCars`, the demo camera's puppets). */
  function placeRecord(id: number, timeS: number) {
    const model = cells!;
    if (coarseLane.length < vehicles.count) {
      coarseLane = new Int32Array(vehicles.count);
      coarseAlong = new Float64Array(vehicles.count);
      coarsePathM = new Float64Array(vehicles.count);
      coarseMovement = new Int32Array(vehicles.count);
      coarseRoadS = new Float64Array(vehicles.count);
      coarseNext = new Int32Array(vehicles.count);
      coarseRoad = new Int32Array(vehicles.count);
    }
    const route = vehicles.route[id]!;
    const end = model.endStep[id]!;
    let step = vehicles.routeStep[id]!;
    let rest = model.waiting[id]
      ? Infinity
      : Math.min(model.freeFlowS[id]!, model.gone(id, timeS)) - model.passedS[id]!;
    while (step < end && rest >= roadFreeFlowS[route.roads[step]!]!) {
      rest -= roadFreeFlowS[route.roads[step]!]!;
      step++;
    }
    const road = route.roads[step]!;
    const next = route.movements[step] ?? -1;
    const into = step > 0 ? (route.movements[step - 1] ?? -1) : -1;
    const lane =
      next !== -1
        ? compiled.movements[next]!.fromLane
        : into !== -1
          ? compiled.movements[into]!.toLane
          : compiled.roads[road]!.lanes[0]!;
    const movement = step < end ? next : -1;
    const laneM = compiled.lanes[lane]!.lengthM;
    const pathM = laneM + (movement !== -1 ? compiled.movements[movement]!.lengthM : 0);
    const freeS = roadFreeFlowS[road]!;
    coarseLane[id] = lane;
    coarseMovement[id] = movement;
    coarseNext[id] = next;
    coarseRoad[id] = road;
    coarsePathM[id] = pathM;
    coarseRoadS[id] = freeS;
    coarseAlong[id] = freeS > 0 ? Math.min(1, Math.max(0, rest / freeS)) * pathM : pathM;
  }

  /** Traffic cells, the demo camera (note section 20): the stage-1 puppets of the records of
   * `wanted` cells at the cell tier (`packPuppets`), at most `PUPPET_CAP`, in record order. Read
   * only: computed from the coarse state for the snapshot, never written back. */
  function cellPuppets(wanted: readonly number[], timeS: number): CellPuppets {
    const model = cells!;
    const { cellTier, cellCount } = model.tiers;
    const asked = new Uint8Array(cellCount);
    for (const c of wanted) if (c >= 0 && c < cellCount && cellTier[c] === CELL) asked[c] = 1;
    const ids: number[] = [];
    let capped = 0;
    for (const id of model.records) {
      if (!asked[model.cell[id]!]) continue;
      if (ids.length >= PUPPET_CAP) {
        capped++;
        continue;
      }
      placeRecord(id, timeS);
      ids.push(id);
    }
    const entries: PuppetEntry[] = ids.map((id) => {
      const lane = coarseLane[id]!;
      const next = coarseNext[id]!;
      return {
        id,
        lane,
        freeM: coarseAlong[id]!,
        // A movement whose signal is not green holds the record at its lane's stop line.
        limitM: intersections.red(next) ? compiled.lanes[lane]!.stopM : Infinity,
        lengthM: profile(id).lengthM,
        dueS: model.dueS[id]!,
      };
    });
    const { atM, held } = packPuppets(entries);
    const n = ids.length;
    const out: CellPuppets = {
      id: new Uint32Array(n),
      cell: new Int32Array(n),
      road: new Int32Array(n),
      lane: new Int32Array(n),
      alongM: new Float32Array(n),
      freeM: new Float32Array(n),
      lengthM: new Float32Array(n),
      x: new Float32Array(n),
      y: new Float32Array(n),
      heading: new Float32Array(n),
      queued: new Uint8Array(n),
      held,
      delayS: new Float32Array(n),
      capped,
    };
    ids.forEach((id, i) => {
      const lane = coarseLane[id]!;
      const at = atM[i]!;
      const laneSegment = compiled.lanes[lane]!;
      const movement = coarseMovement[id]!;
      const onMovement = movement !== -1 && at > laneSegment.lengthM;
      const segment = onMovement ? compiled.movements[movement]! : laneSegment;
      poseAtDistance(
        segment.polyline,
        segment.cumulative,
        onMovement ? at - laneSegment.lengthM : at,
        pose,
      );
      // Back past the lane's start: on along its first stretch's line.
      if (at < 0) {
        pose.x += Math.cos(pose.heading) * at;
        pose.y += Math.sin(pose.heading) * at;
      }
      out.id[i] = id + 1;
      out.cell[i] = model.cell[id]!;
      out.road[i] = coarseRoad[id]!;
      out.lane[i] = lane;
      out.alongM[i] = at;
      out.freeM[i] = entries[i]!.freeM;
      out.lengthM[i] = entries[i]!.lengthM;
      out.x[i] = pose.x;
      out.y[i] = pose.y;
      out.heading[i] = pose.heading;
      out.queued[i] = model.waiting[id]!;
      out.delayS[i] = scheduleDelayS(id, timeS);
    });
    return out;
  }

  function coarseCars(view: Bounds) {
    const out: {
      id: number;
      segment: number;
      x: number;
      y: number;
      heading: number;
      speed: number;
    }[] = [];
    const model = cells;
    if (!model || !model.records.length) return out;
    const { cellCount, cellTier } = model.tiers;
    const boxes = boxesOfCells();
    const shown = new Uint8Array(cellCount);
    let any = false;
    for (let c = 0; c < cellCount; c++)
      if (
        cellTier[c] === CELL &&
        model.count[c]! > 0 &&
        boxes[4 * c]! <= view.maxX &&
        boxes[4 * c + 2]! >= view.minX &&
        boxes[4 * c + 1]! <= view.maxY &&
        boxes[4 * c + 3]! >= view.minY
      ) {
        shown[c] = 1;
        any = true;
      }
    if (!any) return out;
    const timeS = time();
    coarseOrder.length = 0;
    for (const id of model.records) {
      if (!shown[model.cell[id]!]) continue;
      coarseScanned++;
      placeRecord(id, timeS);
      coarseOrder.push(id);
    }
    // By lane; on a lane the one further on first, then by due time and id.
    coarseOrder.sort(
      (a, b) =>
        coarseLane[a]! - coarseLane[b]! ||
        coarseAlong[b]! - coarseAlong[a]! ||
        model.dueS[a]! - model.dueS[b]! ||
        a - b,
    );
    let lastLane = -1;
    let lastM = Infinity;
    for (const id of coarseOrder) {
      const lane = coarseLane[id]!;
      if (lane !== lastLane) lastM = Infinity;
      lastLane = lane;
      const free = coarseAlong[id]!;
      const at = Math.max(0, Math.min(free, lastM - MESO_SPACING_M));
      lastM = at;
      const laneSegment = compiled.lanes[lane]!;
      const movement = coarseMovement[id]!;
      const onMovement = movement !== -1 && at > laneSegment.lengthM;
      const segment = onMovement ? compiled.movements[movement]! : laneSegment;
      poseAtDistance(
        segment.polyline,
        segment.cumulative,
        onMovement ? at - laneSegment.lengthM : at,
        pose,
      );
      if (pose.x < view.minX || pose.x > view.maxX || pose.y < view.minY || pose.y > view.maxY)
        continue;
      const c = model.cell[id]!;
      const freeS = coarseRoadS[id]!;
      out.push({
        id,
        segment: onMovement ? -movement - 1 : lane,
        x: pose.x,
        y: pose.y,
        heading: pose.heading,
        speed:
          model.waiting[id] || at < free - 1e-6 || freeS <= 0
            ? 0
            : coarsePathM[id]! / freeS / model.g(c, model.count[c]!),
      });
    }
    return out;
  }

  // TASK-523 (Phase E): queued cars on one exit lane keep, in queue order, at least a car length
  // plus `QUEUE_GAP_M` apart. This is the queue's own position: drawn there and handed back to
  // the lanes there. A car joins a queue only when its exit lane has room at its start
  // (`queueRoom`): a full lane holds the cars before it (spillback), so a queued car is always on
  // its own exit lane. Only the gridlock rule's forced move can put one on another's tail.
  const QUEUE_GAP_M = 2;
  /** Per exit lane, how far the next queued car may stand (`stepQueues`): valid where
   * `queueLimitAt` holds the current road's stamp. */
  let queueLimitM = new Float64Array(0);
  let queueLimitAt = new Float64Array(0);
  let queueStamp = 0;
  /** Cars that joined a queue with no room at their exit lane's start (`queueRoom`): moved on
   * by the gridlock rule, or already past their line when the lane filled. */
  const joinedFull = { forced: 0, late: 0 };
  let joiningForced = false;
  /** Where a car joining `road`'s queue for `exit` may stand: behind the last such car. */
  function queueTailM(road: number, exit: number, id: number) {
    const cars = farField!.queues.cars(road);
    for (let k = cars.length - 1; k >= 0; k--) {
      const other = cars[k]!;
      if (other === id || exitLane(other) !== exit) continue;
      return vehicles.position[other]! - profile(other).lengthM - QUEUE_GAP_M;
    }
    return Infinity;
  }

  /** Queued cars drawn overlapping one another (pairs on one exit lane closer than the front
   * car's length), and closer than the queue's spacing (its length plus `QUEUE_GAP_M`). */
  function drawnQueueGaps() {
    const ff = farField;
    if (!ff) return { overlaps: 0, tooClose: 0 };
    const drawn: number[] = [];
    for (const road of ff.queues.active) for (const id of ff.queues.cars(road)) drawn.push(id);
    const lane = drawn.map(exitLane);
    const at = drawn.map((id) => vehicles.position[id]!);
    const order = drawn.map((_, i) => i);
    order.sort((a, b) => lane[a]! - lane[b]! || at[a]! - at[b]!);
    let overlaps = 0;
    let tooClose = 0;
    for (let i = 1; i < order.length; i++) {
      const back = order[i - 1]!,
        front = order[i]!;
      if (lane[back] !== lane[front]) continue;
      const gap = at[front]! - at[back]! - profile(drawn[front]!).lengthM;
      if (gap < 0) overlaps++;
      if (gap < QUEUE_GAP_M - 1e-6) tooClose++;
    }
    return { overlaps, tooClose };
  }

  /** Exit lanes whose queue reaches back to the lane's start (`queueRoom`: no car joins them). */
  function fullQueueLanes() {
    const ff = farField;
    if (!ff) return 0;
    const tail = new Map<number, number>();
    for (const road of ff.queues.active)
      for (const id of ff.queues.cars(road))
        tail.set(exitLane(id), vehicles.position[id]! - profile(id).lengthM - QUEUE_GAP_M);
    let full = 0;
    for (const limit of tail.values()) if (limit < 0) full++;
    return full;
  }

  /** The far road with the most queued cars, at its middle (the bench's close-up). */
  function busiestQueue() {
    const ff = farField!;
    let best = -1;
    for (const road of ff.queues.active)
      if (best === -1 || ff.queues.count(road) > ff.queues.count(best)) best = road;
    if (best === -1) return null;
    const lane = compiled.lanes[compiled.roads[best]!.lanes[0]!]!;
    const middle = lane.polyline[Math.floor(lane.polyline.length / 2)]!;
    return { x: middle.x, y: middle.y, queued: ff.queues.count(best) };
  }

  /** A queued car joins its exit lane where it is drawn (`queuedPose`), with a plan there. */
  function leaveQueue(id: number) {
    const { lane, positionM, lateralM } = queuedPose(id);
    const tail = vehicles.last(lane);
    let speed = vehicles.speed[id]!;
    if (tail !== -1 && vehicles.position[tail]! - positionM < 50)
      speed = Math.min(speed, vehicles.speed[tail]!);
    farField!.queues.remove(id);
    handovers++;
    vehicles.insert(id, lane, positionM);
    vehicles.speed[id] = speed;
    vehicles.stopped[id] = 0;
    vehicles.junctionWaiting[id] = 0;
    planLane(id, lane, positionM);
    if (lateralM !== 0) laneChanges.slide(id, lateralM, tick);
  }

  /** Lets the far roads' queues go on, one road to the next or back to the lanes. A queue's
   * head blocked longer than the gridlock time goes on anyway, so no queue waits for ever. */
  function stepQueues(timeS: number) {
    const ff = farField!;
    // Each queued car moves on towards where its queue has it, no faster than it drives, never
    // back, short of its exit lane's last car and a car length plus `QUEUE_GAP_M` behind the
    // car before it in the queue on the same exit lane.
    if (queueLimitM.length < compiled.lanes.length) {
      queueLimitM = new Float64Array(compiled.lanes.length);
      queueLimitAt = new Float64Array(compiled.lanes.length);
    }
    for (const road of ff.queues.active) {
      const cars = ff.queues.cars(road);
      const speedLimitMps = compiled.roads[road]!.speedLimitMps;
      queueStamp++;
      for (let rank = 0; rank < cars.length; rank++) {
        const id = cars[rank]!;
        const previous = vehicles.position[id]!;
        const exit = exitLane(id);
        const limit = queueLimitAt[exit] === queueStamp ? queueLimitM[exit]! : Infinity;
        // A car held at or behind its limit stays where it is, whatever its queue has for it.
        let positionM = previous;
        if (limit > previous) {
          const target = Math.min(ff.queues.positionM(id, timeS, rank), queueCap(id, exit));
          const speed = Math.max(
            0.1,
            Math.min(speedLimitMps * vehicles.speedFactor[id]!, profile(id).maxSpeedMps),
          );
          positionM = Math.max(previous, Math.min(target, previous + speed * dtS, limit));
        }
        queueLimitAt[exit] = queueStamp;
        queueLimitM[exit] = positionM - profile(id).lengthM - QUEUE_GAP_M;
        vehicles.position[id] = positionM;
        vehicles.speed[id] = (positionM - previous) / dtS;
      }
    }
    ff.queues.step(timeS, dtS, (id, road) => {
      if (cells && rerouter.takeDue(id)) reconsiderAt(id, vehicles.routeStep[id]!);
      const route = vehicles.route[id]!;
      const step = vehicles.routeStep[id]!;
      const movement = compiled.movements[route.movements[step]!]!;
      const next = route.roads[step + 1]!;
      const forced = timeS - ff.queues.readyS[id]! >= params.gridlock.respawnS;
      if (drivesCell(id, next, step + 1)) {
        const { cellOfRoad } = cells!.tiers;
        if (!forced && !cells!.accepts(cellOfRoad[next]!, cellOfRoad[road]!)) return false;
        observedCosts.record(road, timeS - roadEnteredS[id]!, ff.queues.toM[id]!);
        vehicles.routeStep[id] = step + 1;
        enterCell(id, timeS);
        return true;
      }
      if (drivesQueued(id, next, step + 1)) {
        const room = queueRoom(id, next, step + 1);
        if (!forced && !room) return false;
        joiningForced = !room;
        observedCosts.record(road, timeS - roadEnteredS[id]!, ff.queues.toM[id]!);
        (visited[id] ??= new Set()).add(next);
        vehicles.routeStep[id] = step + 1;
        onRoad(id, next);
        roadEnteredS[id] = timeS;
        roadEnteredM[id] = 0;
        enterQueue(id, movement.toLane, 0, timeS);
        joiningForced = false;
        return true;
      }
      // Back to the lanes where it is drawn, once there and with room behind the lane's last car.
      const positionM = vehicles.position[id]!;
      if (!forced && (positionM < ff.queues.toM[id]! - 1 || positionM > queueCap(id))) return false;
      leaveQueue(id);
      return true;
    });
  }

  /** Traffic cells (phase 2): whether a car at step `step` of its route drives road `road` as a
   * record of its cell (`cells.ts`): a cell-tier road between its first and last, with a movement
   * on, the car on no junction group's path. Buses always drive in the lanes. */
  function drivesCell(id: number, road: number, step: number) {
    if (!cells || id >= firstBus || cells.tiers.tier[road] !== CELL) return false;
    const route = vehicles.route[id];
    return (
      !!route &&
      !intersections.groupPaths[id] &&
      step > 0 &&
      step < route.roads.length - 1 &&
      route.roads[step] === road &&
      (route.movements[step] ?? -1) !== -1
    );
  }

  /** The car becomes a record of its road's cell, over the route steps from here that stay in
   * the cell (short of the route's last road), out of the lanes and the queues. */
  function enterCell(id: number, timeS: number) {
    const model = cells!;
    const { tier, cellOfRoad } = model.tiers;
    const route = vehicles.route[id]!;
    const step = vehicles.routeStep[id]!;
    const cell = cellOfRoad[route.roads[step]!]!;
    let end = step;
    let travelS = roadFreeFlowS[route.roads[step]!]!;
    while (
      end + 1 < route.roads.length - 1 &&
      tier[route.roads[end + 1]!] === CELL &&
      cellOfRoad[route.roads[end + 1]!] === cell &&
      (route.movements[end + 1] ?? -1) !== -1
    ) {
      end++;
      travelS += roadFreeFlowS[route.roads[end]!]!;
    }
    const from = step > 0 ? cellOfRoad[route.roads[step - 1]!]! : cell;
    model.take(cell, from);
    onRoad(id, route.roads[step]!);
    cellEvent(step === 1 && from === cell ? DEPARTED : ENTERED, cell, timeS);
    model.enter(id, cell, end, travelS, timeS);
    cellEntries++;
    vehicles.lane[id] = OFF_LANE;
    vehicles.movement[id] = -1;
    arrival[id] = -1;
    roadEnteredS[id] = timeS;
    roadEnteredM[id] = 0;
  }

  /** Moves a record's route step on along its roads: as far as its cell's progress clock has
   * taken it in free-flow time, or (`toEnd`, due) to its exit road. Each road passed records the
   * cell model's time on it as its observed cost. */
  function advanceRecord(id: number, timeS: number, toEnd: boolean) {
    const model = cells!;
    const route = vehicles.route[id]!;
    const end = model.endStep[id]!;
    let step = vehicles.routeStep[id]!;
    if (step >= end) return;
    const goneS = toEnd ? model.freeFlowS[id]! : model.gone(id, timeS);
    const factor = (timeS - model.enteredS[id]!) / Math.max(goneS, 1e-9);
    const reachedS = toEnd ? Infinity : goneS;
    while (step < end) {
      const road = route.roads[step]!;
      const passed = model.passedS[id]! + roadFreeFlowS[road]!;
      if (passed > reachedS) break;
      model.passedS[id] = passed;
      observedCosts.record(road, roadFreeFlowS[road]! * factor, compiled.roads[road]!.lengthM);
      step++;
      (visited[id] ??= new Set()).add(route.roads[step]!);
      roadEnteredS[id] = model.enteredS[id]! + passed * factor;
      onRoad(id, route.roads[step]!);
    }
    vehicles.routeStep[id] = step;
  }

  /** Traffic cells: due records join their exit's FIFO, the exits let them on, and every
   * `clockS` the records' route steps move on along their roads. */
  const dueRecords: number[] = [];
  let nextCellClockS = scenario.startS;
  let cellEntries = 0;
  /** Traffic cells, debug overlay: records in and out of each cell by simulated minute, the last
   * `RATE_MINUTES` and the current one (slot = minute mod RATE_SLOTS); written as records move,
   * read only by the cells debug snapshot (not hashed, no decision reads them). */
  let rateCounts = new Int32Array(0);
  const rateMinute = new Float64Array(RATE_SLOTS).fill(-1);
  function cellEvent(kind: number, c: number, timeS: number) {
    const cellCount = cells!.tiers.cellCount;
    if (rateCounts.length !== RATE_SLOTS * 4 * cellCount) {
      rateCounts = new Int32Array(RATE_SLOTS * 4 * cellCount);
      rateMinute.fill(-1);
    }
    const minute = Math.floor(timeS / 60);
    const slot = minute % RATE_SLOTS;
    if (rateMinute[slot] !== minute) {
      rateMinute[slot] = minute;
      rateCounts.fill(0, slot * 4 * cellCount, (slot + 1) * 4 * cellCount);
    }
    rateCounts[(slot * 4 + kind) * cellCount + c]!++;
  }
  let cellHandovers = 0;
  let cellReroutes = 0;
  /** Steps a record at its exit's front was held for room: by a cell, a queue, the lanes. */
  const cellBlocked = [0, 0, 0];
  const exitWaitS = new Float64Array(4096);
  const dueTimeS = new Float64Array(4096);
  let customizedVersion = costs.version;
  function stepCells(timeS: number) {
    const model = cells!;
    if (recentFocus.some(({ untilS }) => untilS <= timeS + 1e-9)) applyFocus(timeS);
    if (handBackPending.size) handBackRecords(timeS);
    if (timeS + 1e-9 >= nextCellClockS) {
      model.tick(timeS);
      for (const id of model.records) if (!model.waiting[id]) advanceRecord(id, timeS, false);
      while (timeS + 1e-9 >= nextCellClockS) nextCellClockS += cellParams.clockS;
    }
    for (const id of model.due(timeS, dueRecords)) {
      advanceRecord(id, timeS, true);
      if (rerouter.takeDue(id)) reconsiderAt(id, model.endStep[id]!);
      const route = vehicles.route[id]!;
      const end = model.endStep[id]!;
      const road = route.roads[end]!;
      model.wait(id, road, route.roads[end + 1]!);
    }
    model.stepExits(dtS, (id) =>
      leaveCell(id, vehicles.route[id]!.roads[model.endStep[id]!]!, timeS),
    );
  }

  /** Traffic cells: a car off the lanes whose reroute check fell due while it was a record of its
   * cell or queued (`rerouter.takeDue`, as the cars on lanes: one update in `rerouteShare`) takes
   * it where its route can change: a record due out of its cell, a queued car at its road's end.
   * Its road `end` and the movement off it stay; the rest of its route may change (with the
   * rerouter's hysteresis and the router's own weighing, from the next road's first lane that
   * movement reaches). */
  function reconsiderAt(id: number, end: number) {
    const route = vehicles.route[id]!;
    if (end + 2 >= route.roads.length) return;
    const lane = compiled.movements[route.movements[end]!]!.toLane;
    const request = vehicleRouteRequest(vehicles, params, id, lane, 0);
    const boundS =
      (1 - params.rerouteHysteresis) *
      (provider.remainingCost ?? remainingRouteCost)(compiled, costs, request, route, end + 1);
    const result = provider.route(compiled, costs, request, boundS);
    if (!result.ok || result.route.costS >= boundS) return;
    const next = result.route;
    if (
      next.roads.length === route.roads.length - end - 1 &&
      next.roads.every((road, i) => road === route.roads[end + 1 + i])
    )
      return;
    vehicles.route[id] = {
      roads: [route.roads[end]!, ...next.roads],
      movements: [route.movements[end]!, ...next.movements],
      targetLanes: [route.targetLanes[end]!, ...next.targetLanes],
      costS: next.costS,
    };
    vehicles.routeStep[id] = 0;
    if (cells!.cell[id] !== -1) cells!.renumber(id, 0);
    routeReasons[id] = 'congestion';
    rerouter.replanned(id);
    cellReroutes++;
  }

  /** A record at the front of its exit's FIFO goes on to its next road while that road has room:
   * another cell below its storage, a queue as `queueRoom` has it, or the lanes with room behind
   * the last car at the start of a lane the route goes on from (its movement's own first: the
   * junction it crosses is the cell's, so any lane of the next road may take it). Waiting longer than the gridlock time it
   * goes on into a cell or a queue anyway (as a queue's head does); the lanes it joins only with
   * room. */
  function leaveCell(id: number, road: number, timeS: number) {
    const model = cells!;
    const route = vehicles.route[id]!;
    const step = model.endStep[id]! + 1;
    const next = route.roads[step]!;
    const movement = compiled.movements[route.movements[step - 1]!]!;
    const forced = timeS - model.dueS[id]! >= params.gridlock.respawnS;
    const leave = () => {
      exitWaitS[model.cell[id]!]! += timeS - model.dueS[id]!;
      dueTimeS[model.cell[id]!]! += model.dueS[id]! - model.enteredS[id]!;
      observedCosts.record(road, timeS - roadEnteredS[id]!, compiled.roads[road]!.lengthM);
      const cell = model.cell[id]!;
      cellEvent(
        step === route.roads.length - 1 && model.tiers.cellOfRoad[next] === cell ? ARRIVED : EXITED,
        cell,
        timeS,
      );
      model.leave(id);
      vehicles.routeStep[id] = step;
      (visited[id] ??= new Set()).add(next);
      onRoad(id, next);
      roadEnteredS[id] = timeS;
      roadEnteredM[id] = 0;
    };
    if (drivesCell(id, next, step)) {
      if (!forced && !model.accepts(model.tiers.cellOfRoad[next]!, model.tiers.cellOfRoad[road]!)) {
        cellBlocked[0]!++;
        return false;
      }
      leave();
      enterCell(id, timeS);
      return true;
    }
    if (drivesQueued(id, next, step)) {
      const room = queueRoom(id, next, step);
      if (!forced && !room) {
        cellBlocked[1]!++;
        return false;
      }
      leave();
      cellHandovers++;
      joiningForced = !room;
      enterQueue(id, movement.toLane, 0, timeS);
      joiningForced = false;
      return true;
    }
    const positionM = profile(id).lengthM;
    const targets = route.targetLanes[step]!;
    let lane = -1;
    for (const candidate of [movement.toLane, ...targets]) {
      if (candidate !== movement.toLane && !targets.includes(candidate)) continue;
      const last = vehicles.last(candidate);
      if (
        (last === -1 ||
          vehicles.position[last]! - profile(last).lengthM - idm.minGapM >= positionM) &&
        !landingBlocked(candidate, 0, positionM)
      ) {
        lane = candidate;
        break;
      }
    }
    if (lane === -1) {
      cellBlocked[2]!++;
      return false;
    }
    const tail = vehicles.last(lane);
    leave();
    cellHandovers++;
    const entry = compiled.lanes[lane]!;
    let speed = Math.max(
      0.1,
      Math.min(entry.speedLimitMps * vehicles.speedFactor[id]!, profile(id).maxSpeedMps),
    );
    if (tail !== -1 && vehicles.position[tail]! - positionM < 50)
      speed = Math.min(speed, vehicles.speed[tail]!);
    // On the route's last road, short of its destination's connector when that is nearer.
    const target = compiled.connectors[vehicles.destination[id]!];
    const destination =
      step === route.roads.length - 1 && target?.lane === lane ? target : undefined;
    const at = Math.min(positionM, destination?.positionM ?? Infinity);
    planLane(id, lane, at);
    vehicles.insert(id, lane, at);
    vehicles.speed[id] = speed;
    vehicles.stopped[id] = 0;
    vehicles.junctionWaiting[id] = 0;
    if (destination && at >= destination.positionM) reachDestination(id, destination, timeS);
    return true;
  }

  /** Traffic cells, phase 3: the tiers for `latestFocus` and the focuses of the last `dwellS`
   * (none while `coarse`), applied when they differ from those in force. */
  function applyFocus(timeS: number) {
    for (let i = recentFocus.length - 1; i >= 0; i--)
      if (recentFocus[i]!.untilS <= timeS + 1e-9) recentFocus.splice(i, 1);
    const union = new Set<number>();
    if (!coarse && latestFocus) {
      for (const key of latestFocus.cells) union.add(key);
      for (const { cells: keys } of recentFocus) for (const key of keys) union.add(key);
    }
    const keys = [...union].sort((a, b) => a - b);
    if (keys.length === appliedCells.length && keys.every((key, i) => key === appliedCells[i]))
      return;
    appliedCells = keys;
    focus = { cellM: latestFocus!.cellM, cells: keys };
    retier(focus, timeS);
  }

  /** Traffic cells, phase 3: the camera's focus moves to `area`; the one it leaves counts towards
   * the tiers for `dwellS` more. */
  /** Traffic cells, phase 3b: the focus moved on by `CellParams.lookahead` times the camera's
   * last move, from `previous` to `bounds`, when that move is a pan (no longer than the focus is
   * wide); undefined otherwise. */
  function lookaheadArea(previous: Bounds | null, bounds: Bounds | null, cellM?: number) {
    const k = cellParams.lookahead;
    if (!k || !previous || !bounds) return undefined;
    const dx = (bounds.minX + bounds.maxX - previous.minX - previous.maxX) / 2;
    const dy = (bounds.minY + bounds.maxY - previous.minY - previous.maxY) / 2;
    const width = Math.min(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
    if (Math.hypot(dx, dy) === 0 || Math.hypot(dx, dy) > width) return undefined;
    return focusArea(
      {
        minX: bounds.minX + k * dx,
        minY: bounds.minY + k * dy,
        maxX: bounds.maxX + k * dx,
        maxY: bounds.maxY + k * dy,
      },
      cellM,
    );
  }

  function refocusCells(area: DetailArea, timeS: number, ahead?: DetailArea) {
    const before = latestFocus;
    if (
      before &&
      (before.cells.length !== area.cells.length ||
        before.cells.some((key, i) => key !== area.cells[i]))
    )
      recentFocus.push({ cells: before.cells, untilS: timeS + cellParams.dwellS });
    if (ahead) recentFocus.push({ cells: ahead.cells, untilS: timeS + cellParams.dwellS });
    latestFocus = area;
    applyFocus(timeS);
  }

  /** Traffic cells, phase 3: the tiers for `area`, in place. Cars move to their new tier as they
   * go: a car in the lanes or a queue on a road that changed keeps it to its end and takes the
   * next road's tier there (as the far field's refocus); a record of a cell no longer at the cell
   * tier goes back to its road now, at its route step (`handBack`). */
  function retier(area: DetailArea, timeS: number) {
    const model = cells!;
    const next = cellTiers(compiled, area, cellParams, layout!);
    model.tiers.cellTier.set(next.cellTier);
    model.tiers.tier.set(next.tier);
    const far = farField!.far;
    for (let road = 0; road < far.length; road++) far[road] = Number(next.tier[road] === QUEUE);
    tierChanges++;
    for (const id of model.records)
      if (model.tiers.cellTier[model.cell[id]!] !== CELL) handBackPending.add(id);
    handBackRecords(timeS);
  }

  /** Hands back the pending records in id order; those with no room yet wait for the next step
   * (still records of their cell, which lets them out at its exits meanwhile). */
  function handBackRecords(timeS: number) {
    const model = cells!;
    // Those standing at their exit road's end first, in the order their FIFOs hold them (the
    // order they fell due), so each road's queue comes back front first; then the rest.
    const order = [...handBackPending].sort((a, b) => {
      const standingA = standsAtExit(a, timeS);
      const standingB = standsAtExit(b, timeS);
      if (standingA !== standingB) return standingA ? -1 : 1;
      return (standingA ? model.dueS[a]! - model.dueS[b]! : 0) || a - b;
    });
    for (const id of order) {
      const c = model.cell[id]!;
      if (c === -1 || model.tiers.cellTier[c] === CELL || handBack(id, timeS))
        handBackPending.delete(id);
    }
  }

  /** A record in its exit's FIFO, or past its due time: it stands at its exit road's end. */
  function standsAtExit(id: number, timeS: number) {
    const model = cells!;
    return model.cell[id] !== -1 && (model.waiting[id] === 1 || model.dueS[id]! <= timeS + 1e-9);
  }

  /** A record leaves its cell for its road now: as far along it as the free-flow time it has gone
   * there; one standing at its exit (`standsAtExit`) stands at its exit road's end, behind those
   * handed back before it (in FIFO order). Into the road's queue when the car drives it queued,
   * else onto a lane of it with room (`laneSlot`; false: none has, it stays a record for now). */
  function handBack(id: number, timeS: number, force = false) {
    const model = cells!;
    const standing = standsAtExit(id, timeS);
    if (!model.waiting[id]) advanceRecord(id, timeS, standing);
    const route = vehicles.route[id]!;
    const step = vehicles.routeStep[id]!;
    const road = route.roads[step]!;
    const share = standing
      ? 1
      : Math.min(
          1,
          Math.max(
            0,
            (model.gone(id, timeS) - model.passedS[id]!) / Math.max(roadFreeFlowS[road]!, 1e-9),
          ),
        );
    // The lane a movement led it onto; a record rerouted at its exit (`reconsiderAtExit`) stands
    // on its new route's first road, at that road's end: the lane it leaves from.
    const entry =
      step > 0
        ? compiled.movements[route.movements[step - 1]!]!.toLane
        : compiled.movements[route.movements[step]!]!.fromLane;
    if (drivesQueued(id, road, step)) {
      const room = queueRoom(id, road, step);
      model.leave(id);
      handedBack++;
      joiningForced = !room;
      enterQueue(id, entry, share * compiled.lanes[entry]!.lengthM, timeS);
      joiningForced = false;
      return true;
    }
    const slot = laneSlot(id, road, step, share) ?? (force ? forcedSlot(id, entry, share) : null);
    if (!slot) return false;
    model.leave(id);
    handedBack++;
    const { lane, positionM, ahead } = slot;
    const at = compiled.lanes[lane]!;
    // No faster than it drives, than it can stop by the lane's end, or than a car just ahead.
    let speed = standing
      ? 0
      : Math.min(
          at.speedLimitMps * vehicles.speedFactor[id]!,
          profile(id).maxSpeedMps,
          Math.sqrt(2 * profile(id).idm.bMps2 * Math.max(0, at.lengthM - positionM)),
        );
    if (ahead !== -1 && vehicles.position[ahead]! - positionM < 50)
      speed = Math.min(speed, vehicles.speed[ahead]!);
    planLane(id, lane, positionM);
    vehicles.insert(id, lane, positionM);
    vehicles.speed[id] = speed;
    vehicles.stopped[id] = 0;
    vehicles.junctionWaiting[id] = 0;
    return true;
  }

  /** Traffic cells, phase 5: an edit takes a record back to its road at once (`patch`); with no gap
   * on any lane it stands on the lane its movement led it onto, where its share of the road puts
   * it, between the cars there. */
  function forcedSlot(id: number, lane: number, share: number) {
    const laneM = compiled.lanes[lane]!.lengthM;
    const positionM = Math.min(
      laneM,
      Math.max(Math.min(profile(id).lengthM, laneM), share * laneM),
    );
    let ahead = -1;
    for (
      let other = vehicles.first(lane);
      other !== -1 && vehicles.position[other]! > positionM;
      other = vehicles.next[other]!
    )
      ahead = other;
    editForced++;
    return { lane, positionM, ahead };
  }

  /** Traffic cells, phase 5: whether an edit (`changes`, to `next`) changes record `id`'s way
   * ahead as `patch` judges a car on a lane affected: a road it has yet to drive removed or
   * changed (its lanes, its access, a junction at either end), a movement or target lane removed,
   * or its destination moved. */
  function editedWay(id: number, changes: PatchChanges, next: CompiledCity) {
    const route = vehicles.route[id]!;
    for (let i = vehicles.routeStep[id]!; i < route.roads.length; i++) {
      const road = route.roads[i]!;
      if (
        changes.roads[road] === -1 ||
        changes.changedRoads.has(road) ||
        changes.accessChangedRoads.has(road)
      )
        return true;
      const movement = route.movements[i] ?? -1;
      if (movement !== -1 && changes.movements[movement] === -1) return true;
      if (route.targetLanes[i]?.some((lane) => changes.lanes[lane] === -1)) return true;
    }
    const destination = compiled.connectors[vehicles.destination[id]!];
    const mapped = destination ? (changes.connectors[destination.idx] ?? -1) : -1;
    const after = next.connectors[mapped];
    return (
      !destination ||
      !after ||
      after.direction === 'out' ||
      after.lane !== changes.lanes[destination.lane] ||
      after.positionM !== destination.positionM
    );
  }

  /** Traffic cells, phase 5: the cells' side of an edit, once `compiled` is `next`. The cells stay
   * those of the opening (`extendLayout`: a road the edit adds joins its downstream node's cell)
   * and the overlay router takes them, so it partitions nothing again and the cell model's
   * calibration still holds; the tiers are worked out again for the focus on them, and the cell
   * model's roads move to their new indices. */
  function patchCells(
    before: CompiledCity,
    next: CompiledCity,
    changes: PatchChanges,
    sameBasis: boolean,
  ) {
    const model = cells!;
    if (!sameBasis) {
      layout = extendLayout(layout!, before, next, cellParams);
      provider.adoptCells?.(next, layout.cellOfRoad, layout.cellCount);
    }
    roadFreeFlowS = freeFlowLinkCosts(next).roadTravelTimeS;
    const tiers = cellTiers(next, focus!, cellParams, layout!);
    model.patch(next, changes.roads, tiers);
  }

  /** Where on road `road` (its route step `step`) a car handed back may stand, nearest `share` of
   * the way along: in a gap between the lane's cars with the least gap to each, clear of the space
   * the junction reserves at the lane's start, a walker's or a lot car's span and a level crossing. The lane its movement leaves from first, then the lanes its
   * route targets there, then any lane it may use. */
  function laneSlot(id: number, road: number, step: number, share: number) {
    const route = vehicles.route[id]!;
    const permitted = allowedLanes[vehicles.vclass[id]!]!;
    const exit = compiled.movements[route.movements[step]!]!.fromLane;
    const targets = route.targetLanes[step] ?? [];
    const lengthM = profile(id).lengthM;
    const gap = idm.minGapM;
    let best: { lane: number; positionM: number; ahead: number } | null = null;
    let bestCost = Infinity;
    const tried = new Set<number>();
    for (const lane of [exit, ...targets, ...compiled.roads[road]!.lanes]) {
      if (tried.has(lane) || !permitted[lane]) continue;
      tried.add(lane);
      const penalty = lane === exit ? 0 : targets.includes(lane) ? 25 : 200;
      if (penalty >= bestCost) continue;
      const laneM = compiled.lanes[lane]!.lengthM;
      const want = share * laneM;
      const reserved = intersections.reservedSpace[lane]!;
      const floor = Math.max(lengthM, reserved > 0 ? reserved + lengthM + gap : 0);
      let high = laneM;
      let ahead = -1;
      for (let other = vehicles.first(lane); ; other = vehicles.next[other]!) {
        const low =
          other === -1 ? floor : Math.max(floor, vehicles.position[other]! + lengthM + gap);
        if (low <= high) {
          const positionM = Math.min(high, Math.max(low, want));
          const cost = Math.abs(positionM - want) + penalty;
          if (
            cost < bestCost &&
            !landingBlocked(lane, positionM - lengthM - gap, positionM + gap) &&
            (!railCrossings || railCrossings.canSpawn(lane, positionM, lengthM))
          ) {
            best = { lane, positionM, ahead };
            bestCost = cost;
          }
        }
        if (other === -1) break;
        high = vehicles.position[other]! - profile(other).lengthM - gap;
        ahead = other;
      }
    }
    return best;
  }

  function enterLane(id: number, lane: number, position: number, timeS: number) {
    const road = compiled.lanes[lane]!.road;
    const from = vehicles.lane[id]!;
    (visited[id] ??= new Set()).add(road);
    onRoad(id, road);
    for (const movement of unresolvedHeads[id] ?? []) {
      if (compiled.lanes[compiled.movements[movement]!.toLane]!.road === road)
        unresolvedHeads[id]!.delete(movement);
    }
    const cleared = intersections.groupPaths[id];
    intersections.leaveGroup(id, lane);
    roadEnteredS[id] = timeS;
    roadEnteredM[id] = 0;
    intersections.exit(id, -from - 1);
    if (intersections.grants[id] !== -1) intersections.release(id);
    vehicles.remove(id);
    if (parkingEdit[id]) {
      if (!chooseParkingRoute(id, lane, 0, timeS)) {
        vehicles.lane[id] = lane;
        vehicles.position[id] = 0;
        accounting.fail(id, 'no_parking');
        return;
      }
    } else if (fallback[id]) {
      const result =
        cleared?.step === -1
          ? { ok: true as const, route: cleared.route }
          : rerouteFrom(id, lane, compiled.lanes[compiled.movements[-from - 1]!.fromLane]!.road);
      if (!result.ok) {
        vehicles.lane[id] = lane;
        vehicles.position[id] = 0;
        vehicles.speed[id] = 0;
        vehicles.route[id] = null;
        accounting.fail(id, 'stranded');
        return;
      }
      vehicles.route[id] = result.route;
      vehicles.routeStep[id] = 0;
    } else {
      vehicles.routeStep[id] = vehicles.routeStep[id]! + 1;
    }
    if (drivesCell(id, road, vehicles.routeStep[id]!)) {
      enterCell(id, timeS);
      return;
    }
    if (drivesQueued(id, road, vehicles.routeStep[id]!)) {
      enterQueue(id, lane, position, timeS);
      return;
    }
    planLane(id, lane, 0);
    const destination = arrival[id] === -1 ? undefined : compiled.connectors[arrival[id]!];
    vehicles.insert(
      id,
      lane,
      Math.min(position, compiled.lanes[lane]!.lengthM, destination?.positionM ?? Infinity),
    );
    vehicles.stopped[id] = 0;
    vehicles.junctionWaiting[id] = 0;
    if (destination && position >= destination.positionM) reachDestination(id, destination, timeS);
  }

  function commit(timeS: number) {
    for (let i = 0; i < orderCount; i++) {
      const id = order[i]!;
      if (parking.moving[id]) continue;
      const destination = arrival[id] === -1 ? undefined : compiled.connectors[arrival[id]!];
      if (vehicles.state[id] === QUEUED_DESTINATION) {
        reachDestination(id, destination!, timeS);
        continue;
      }
      const field = vehicles.lane[id]!;
      const dt = stepDt[id]!;
      const previousPosition = vehicles.position[id]!;
      const previousSpeed = vehicles.speed[id]!;
      let speed = Math.max(0, previousSpeed + acceleration[id]! * dt);
      if (field >= 0 && laneChanges.creeping[id]) {
        speed = Math.min(speed, params.intersection.creepSpeedMps);
      }
      let position = Math.min(previousPosition + speed * dt, limit[id]!);
      if (field < 0) {
        const path = compiled.movements[-field - 1]!;
        // A competing movement may have entered this lane earlier in the same commit.
        const exitTail = vehicles.last(path.toLane);
        if (exitTail !== -1)
          position = Math.max(
            previousPosition,
            Math.min(
              position,
              path.lengthM + vehicles.position[exitTail]! - profile(exitTail).lengthM - idm.minGapM,
            ),
          );
        // Earlier commits may have entered a zone that was empty during proposals.
        const zoneStart = intersections.zoneStop(path, previousPosition);
        if (position > zoneStart) {
          position = Math.max(previousPosition, zoneStart);
          accounting.zoneStop();
        }
        // TASK-523 (sim speed): a far road's full queue holds the car at the movement's end.
        if (position >= path.lengthM && queueFull(id, path.idx))
          position = Math.max(previousPosition, path.lengthM - 1e-3);
        vehicles.speed[id] = (position - previousPosition) / dt;
        if (position >= path.lengthM && !railCrossings?.blocksExit(id, path.lengthM))
          enterLane(id, path.toLane, position - path.lengthM, timeS);
        else vehicles.position[id] = position;
        continue;
      }
      const lane = compiled.lanes[field]!;
      const remaining = Math.min(lane.stopM, keepClearStop[id]! + idm.minGapM) - previousPosition;
      const movement = vehicles.movement[id]!;
      let granted = intersections.continuations[movement] ? movement : intersections.grants[id]!;
      if (
        granted !== -1 &&
        position >= lane.lengthM &&
        !intersections.continuations[granted] &&
        compiled.roads[lane.road]!.group === undefined &&
        (intersections.blockedExit(id, compiled.movements[granted]!) || queueFull(id, granted))
      ) {
        intersections.release(id);
        granted = -1;
      }
      if ((movement !== -1 && granted === -1) || laneChanges.holding[id] || waitingForLane[id]) {
        // TASK-169: or where it moved up to clear a keep-clear zone behind the line.
        const movedUp = keepClearStop[id] === Infinity ? -Infinity : keepClearStop[id]!;
        position = Math.min(
          position,
          Math.max(previousPosition, lane.stopM - idm.minGapM, movedUp),
        );
        if (remaining <= params.intersection.decisionDistanceM) {
          vehicles.junctionWaiting[id] = vehicles.junctionWaiting[id]! + dt;
        }
        // IDM approaches a standstill asymptotically. Settle before accumulating time at the stop line.
        if (remaining <= idm.minGapM + 0.1 && speed <= 0.1) position = previousPosition;
      }
      if (granted !== -1 && position >= lane.lengthM) {
        const path = compiled.movements[granted]!;
        const exitTail = vehicles.last(path.toLane);
        if (exitTail !== -1)
          position = Math.max(
            previousPosition,
            Math.min(
              position,
              lane.lengthM +
                path.lengthM +
                vehicles.position[exitTail]! -
                profile(exitTail).lengthM -
                idm.minGapM,
            ),
          );
      }
      speed = (position - previousPosition) / dt;
      vehicles.position[id] = position;
      vehicles.speed[id] = speed;
      vehicles.stopped[id] =
        previousSpeed === 0 && speed === 0 && remaining <= idm.minGapM + 0.1
          ? vehicles.stopped[id]! + dt
          : 0;
      if (speed === 0) vehicles.waiting[id] = vehicles.waiting[id]! + dt;

      if (
        destination &&
        (position >= destination.positionM ||
          (speed <= 0.1 &&
            position >= destination.positionM - 0.01 &&
            limit[id]! >= destination.positionM))
      ) {
        reachDestination(id, destination, timeS);
      } else if (position >= lane.lengthM && !railCrossings?.blocksExit(id, lane.lengthM)) {
        if (granted !== -1) {
          if (fallback[id]) {
            if (fallback[id] === 2) {
              if (pendingHead[id] !== -1) (unresolvedHeads[id] ??= new Set()).add(pendingHead[id]!);
              headDestination[id] = vehicles.destination[id]!;
              headDetourObserver?.(id, lane.idx, granted);
            }
            vehicles.missedTurn[id] = 1;
            routeReasons[id] = 'missed_turn';
            (vehicles.attemptedFallbacks[id] ??= new Set()).add(granted);
          }
          const zoneStart = intersections.zoneStop(compiled.movements[granted]!, 0);
          // The overflow into the movement, computed once (B40): re-deriving it from
          // `lane.lengthM + zoneStart` can round past `zoneStart`, and a car held a hair past
          // a zone's start is no longer held by it on the next step.
          let entry = position - lane.lengthM;
          if (entry > zoneStart) {
            entry = Math.max(0, zoneStart);
            position = lane.lengthM + entry;
            vehicles.speed[id] = (position - previousPosition) / dt;
            accounting.zoneStop();
          }
          leaveRoad(id, timeS, lane.lengthM);
          intersections.enterGroup(id, compiled.movements[granted]!);
          vehicles.remove(id);
          laneChanges.leaveLane(id);
          vehicles.insert(id, -granted - 1, Math.min(entry, compiled.movements[granted]!.lengthM));
          // A through node's movement has no length (TASK-061): carry the overflow into the
          // next lane in the same step, so a split road drives like one road.
          if (compiled.movements[granted]!.lengthM === 0)
            enterLane(id, compiled.movements[granted]!.toLane, entry, timeS);
        } else if (movement === -1) {
          vehicles.remove(id);
          vehicles.position[id] = lane.lengthM;
          vehicles.speed[id] = 0;
          accounting.fail(id, 'stranded');
        }
      }
    }
  }

  /** TASK-452: whether the queue a standing car heads, or stands in, is one behind a bus at a stop in
   * its lane: from each standing vehicle on to the one ahead that leaves no room for a body. */
  function behindBus(id: number) {
    for (let hops = vehicles.count; hops > 0; hops--) {
      if (vehicles.speed[id]! >= 0.1) return false;
      const field = vehicles.lane[id]!;
      const movement = compiled.movements[vehicles.movement[id]!];
      let [ahead, gapM] = debugLeader(id);
      if (ahead === -1 && field >= 0 && movement) {
        // The exit of a junction's inner roads.
        const exit = intersections.exitLane(id, movement);
        ahead = exit === -1 ? -1 : vehicles.last(exit);
        gapM = 0;
      }
      if (ahead === -1) return false;
      if (buses!.standing(ahead)) return true;
      const roomM = profile(id).lengthM + 2 * idm.minGapM;
      if (gapM > roomM + (vehicles.previous[id] === -1 ? (movement?.lengthM ?? 0) : 0))
        return false;
      id = ahead;
    }
    return false;
  }

  /** The same for a car waiting in a lot for a gap at its exit. */
  function mouthBehindBus(connector: number) {
    const { lane, positionM } = compiled.connectors[connector]!;
    const reachM = maxVehicleLength + Math.max(spawnMinGapM, idm.minGapM);
    for (let id = vehicles.first(lane); id !== -1; id = vehicles.next[id]!)
      if (
        Math.abs(vehicles.position[id]! - positionM) <= reachM &&
        (buses!.standing(id) || behindBus(id))
      )
        return true;
    return false;
  }

  /**
   * TASK-077: jam heads (on a movement, or first on their lane) standing still for `respawnS`
   * leave the road in id order; the trip starts again. A red for the car's own movement neither
   * starts nor stops the timer: a car arriving at red waits without one, a head that stood
   * through green with its exit full keeps counting through the red after it.
   *
   * TASK-442: so do cars standing at one place at their destination, not admitted, or in a lot,
   * for the way ahead or for a gap at the exit (`parking.waiting`). A car in a parking manoeuvre,
   * or a bus at a stop, is not waiting. TASK-452: nor does it count behind a bus at a stop.
   * TASK-448: nor does a car its place's events or capacity hold: that wait ends by rule.
   */
  function recoverGridlock(timeS: number) {
    const { respawnS, maxRespawns } = params.gridlock;
    respawning.length = 0;
    const atStops = !!buses?.anyStanding;
    for (let i = 0; i < orderCount; i++) {
      const id = order[i]!;
      if (vehicles.state[id] === QUEUED_DESTINATION && id < firstBus) {
        vehicles.jamS[id] =
          parking.moving[id] || connectors.placeHolds(id, timeS)
            ? 0
            : vehicles.jamS[id]! + stepDt[id]!;
        if (vehicles.jamS[id]! >= respawnS - 1e-9) respawning.push(id);
        continue;
      }
      if (vehicles.state[id] !== DRIVING) continue;
      const field = vehicles.lane[id]!;
      if (railCrossings?.held(id) || parking.moving[id]) {
        vehicles.jamS[id] = 0;
        continue;
      }
      if ((field >= 0 && vehicles.first(field) !== id) || vehicles.speed[id]! >= 0.1) {
        vehicles.jamS[id] = 0;
        continue;
      }
      if (field >= 0 && vehicles.jamS[id] === 0 && intersections.red(vehicles.movement[id]!))
        continue;
      if (atStops && id < firstBus && behindBus(id)) {
        vehicles.jamS[id] = 0;
        continue;
      }
      vehicles.jamS[id] = vehicles.jamS[id]! + stepDt[id]!;
      if (vehicles.jamS[id]! >= respawnS - 1e-9 && !buses?.spare(id, timeS)) respawning.push(id);
    }
    for (const [id, motion] of parking.motions) {
      if (vehicles.state[id] !== IN_LOT) continue;
      vehicles.jamS[id] =
        parking.waiting(motion) && !(atStops && mouthBehindBus(motion.connector))
          ? vehicles.jamS[id]! + dtS
          : 0;
      if (vehicles.jamS[id]! >= respawnS - 1e-9) respawning.push(id);
    }
    respawning.sort((a, b) => a - b);
    for (const id of respawning) {
      const inLot = parking.motion(id);
      if (intersections.grants[id] !== -1) intersections.release(id);
      intersections.leaveGroup(id);
      unresolvedHeads[id] = undefined;
      pendingHead[id] = -1;
      intersections.exitedFrom[id] = -1;
      if (inLot) {
        // An arrival left its road when the lot admitted it, and its place let it in then.
        if (inLot.phase === 'drive_in') connectors.cancelArrival(id);
        parking.abandon(id);
      } else if (vehicles.lane[id]! >= 0) leaveRoad(id, timeS, vehicles.position[id]!);
      if (vehicles.lane[id] !== OFF_LANE) vehicles.remove(id);
      else {
        const { lane, positionM } = compiled.connectors[inLot!.connector]!;
        vehicles.lane[id] = lane;
        vehicles.position[id] = positionM;
      }
      laneChanges.leaveLane(id);
      laneChanges.holding[id] = 0;
      vehicles.speed[id] = 0;
      vehicles.jamS[id] = 0;
      vehicles.headDetourS[id] = 0;
      sharedFollower[id] = -1;
      vehicles.stopped[id] = 0;
      vehicles.junctionWaiting[id] = 0;
      if (vehicles.respawns[id]! >= maxRespawns) {
        accounting.fail(id, 'gridlocked');
        continue;
      }
      vehicles.lane[id] = -1;
      vehicles.position[id] = 0;
      vehicles.route[id] = null;
      vehicles.attemptedFallbacks[id] = undefined;
      visited[id] = undefined;
      accounting.respawn(id);
      connectors.requeue(id, timeS);
    }
  }

  /** TASK-174: riders on platforms are drawn and picked like walkers. */
  function withRiders(snapshot: WalkerSnapshot): WalkerSnapshot {
    const riders = transit?.snapshot(time());
    if (!riders?.count) return snapshot;
    const join = <T extends Uint32Array | Float32Array | Uint8Array | Int8Array>(a: T, b: T): T => {
      const out = new (a.constructor as new (n: number) => T)(a.length + b.length);
      out.set(a);
      out.set(b, a.length);
      return out;
    };
    return {
      count: snapshot.count + riders.count,
      id: join(snapshot.id, riders.id),
      x: join(snapshot.x, riders.x),
      y: join(snapshot.y, riders.y),
      heading: join(snapshot.heading, riders.heading),
      state: join(snapshot.state, riders.state),
      layer: join(snapshot.layer, riders.layer),
      tripLeg: join(snapshot.tripLeg, new Uint8Array(riders.count).fill(3)),
    };
  }

  /** TASK-400: the physical leader `prepareTravel` follows and the gap to its rear, read again
   * without side effects (a copy of its search, so the travel step is untouched). */
  function debugLeader(id: number): [leader: number, gapM: number] {
    const field = vehicles.lane[id]!;
    const lane = field >= 0 ? compiled.lanes[field] : undefined;
    const path = lane ? null : compiled.movements[-field - 1]!;
    const movement =
      vehicles.movement[id] === -1 ? undefined : compiled.movements[vehicles.movement[id]!];
    const leader = leaderOf(id, vehicles.previous[id]!, lane, path, movement);
    if (leader === -1) return [-1, NaN];
    return [
      leader,
      leaderOffsetM + vehicles.position[leader]! - profile(leader).lengthM - vehicles.position[id]!,
    ];
  }

  /** Traffic cells, debug overlay: the free-flow time of its trip a car has covered by `timeS`:
   * the roads behind it and its share of the road it is on. */
  function ffCoveredS(id: number, timeS: number) {
    if (cells && cells.cell[id] !== -1)
      return ffBehindS[id]! - cells.passedS[id]! + cells.gone(id, timeS);
    const road = ffRoad[id]!;
    if (road < 0) return ffBehindS[id]!;
    const field = vehicles.lane[id]!;
    const lengthM = compiled.roads[road]?.lengthM ?? 0;
    const share =
      field < 0 && field !== OFF_LANE
        ? 1
        : lengthM > 0
          ? Math.min(1, Math.max(0, vehicles.position[id]! / lengthM))
          : 1;
    return ffBehindS[id]! + (roadFreeFlowS[road] ?? 0) * share;
  }
  /** Its delay against its schedule: how much later it is than had it left at its trip's
   * scheduled departure and driven every road behind it at free flow (NaN for a bus or a car not
   * on the road). */
  function scheduleDelayS(id: number, timeS: number) {
    const trip = trips[id];
    const state = vehicles.state[id];
    if (!trip || id >= firstBus || (state !== DRIVING && state !== QUEUED_DESTINATION)) return NaN;
    return timeS - trip.departS - ffCoveredS(id, timeS);
  }

  /** Traffic cells, debug overlay: each layout's id (a hash of its roads' and nodes' cells, so
   * the same layout from another run has the same id), and each cell's exit roads (roads of the
   * cell with a movement onto a road of another cell or the corridor). */
  const layoutIds = new WeakMap<CellLayout, number>();
  function layoutId(of: CellLayout) {
    let id = layoutIds.get(of);
    if (id !== undefined) return id;
    let h = 0x811c9dc5;
    for (const array of [of.cellOfRoad, of.cellOfNode]) {
      h = Math.imul(h ^ array.length, 0x01000193);
      for (const v of array) h = Math.imul(h ^ (v + 1), 0x01000193);
    }
    layoutIds.set(of, (id = h >>> 0));
    return id;
  }
  let exitRoadsOf: { city: CompiledCity; layout: CellLayout; roads: number[][] } | null = null;
  function cellExitRoads() {
    if (exitRoadsOf?.city === compiled && exitRoadsOf.layout === layout) return exitRoadsOf.roads;
    const { cellOfRoad, cellCount } = layout!;
    const sets = Array.from({ length: cellCount }, () => new Set<number>());
    for (const m of compiled.movements) {
      const from = compiled.lanes[m.fromLane]!.road;
      const to = compiled.lanes[m.toLane]!.road;
      const c = cellOfRoad[from]!;
      if (c >= 0 && cellOfRoad[to] !== c) sets[c]!.add(from);
    }
    const roads = sets.map((set) => [...set].sort((a, b) => a - b));
    exitRoadsOf = { city: compiled, layout: layout!, roads };
    return roads;
  }

  /** Traffic cells, debug overlay: the cells' state for the snapshot's vehicles `ids`. Reads
   * only. */
  function cellsDebug(request: DebugRequest, ids: Uint32Array): CellsDebug | undefined {
    const model = cells;
    if (!model || !layout) return undefined;
    const timeS = time();
    const id = layoutId(layout);
    const { cellCount, cellTier } = model.tiers;
    const minute = Math.floor(timeS / 60);
    const windowS = Math.max(1, timeS - Math.max(scenario.startS, (minute - RATE_MINUTES) * 60));
    const counted = (kind: number, c: number) => {
      if (rateCounts.length !== RATE_SLOTS * 4 * cellCount) return 0;
      let n = 0;
      for (let slot = 0; slot < RATE_SLOTS; slot++) {
        const at = rateMinute[slot]!;
        if (at >= minute - RATE_MINUTES && at <= minute)
          n += rateCounts[(slot * 4 + kind) * cellCount + c]!;
      }
      return (n * 3600) / windowS;
    };
    const freeFlow = new Float64Array(cellCount);
    const waiting = new Int32Array(cellCount);
    const byRoad = new Map<number, number>();
    for (const r of model.records) {
      const c = model.cell[r]!;
      freeFlow[c]! += model.freeFlowS[r]!;
      if (model.waiting[r]) {
        waiting[c]!++;
        const road = model.waitRoad[r]!;
        byRoad.set(road, (byRoad.get(road) ?? 0) + 1);
      }
    }
    const exits = cellExitRoads();
    const cellList = Array.from({ length: cellCount }, (_, c) => {
      const n = model.count[c]!;
      const g = model.g(c, n);
      const supply = model.supplyRate(c);
      return {
        tier: cellTier[c]!,
        records: n,
        waiting: waiting[c]!,
        storage: model.storage[c]!,
        g,
        entriesPerH: counted(ENTERED, c),
        departuresPerH: counted(DEPARTED, c),
        exitsPerH: counted(EXITED, c),
        arrivalsPerH: counted(ARRIVED, c),
        expectedExitPerH: n && freeFlow[c]! > 0 ? (n * 3600) / (g * (freeFlow[c]! / n)) : 0,
        exitCapacityPerH: exits[c]!.reduce((sum, road) => sum + 3600 / model.exitS(road), 0),
        supplyPerH: supply === null ? null : supply * 3600,
      };
    });
    const carTier = new Uint8Array(ids.length);
    const delayS = new Float32Array(ids.length);
    ids.forEach((publicId, i) => {
      const car = publicId - 1;
      carTier[i] =
        model.cell[car] !== -1
          ? 2
          : farField && farField.queues.road[car] !== -1
            ? 1
            : vehicles.state[car] === IN_LOT
              ? 3
              : 0;
      delayS[i] = scheduleDelayS(car, timeS);
    });
    // Every car on the road (driving, or queued at its destination): its tier and its delay
    // against schedule, by band and in 5 s bins up to 4 h for the median and 90th percentile.
    const summary: CellsSummary = {
      onRoad: 0,
      detailed: 0,
      queued: 0,
      records: 0,
      bands: [0, 0, 0, 0, 0],
      medianDelayS: null,
      p90DelayS: null,
    };
    const bins = new Int32Array(DELAY_BINS + 1);
    let scheduled = 0;
    for (let car = 0; car < vehicles.count; car++) {
      const state = vehicles.state[car];
      if (state !== DRIVING && state !== QUEUED_DESTINATION) continue;
      summary.onRoad++;
      if (model.cell[car] !== -1) summary.records++;
      else if (farField && farField.queues.road[car] !== -1) summary.queued++;
      else summary.detailed++;
      const delay = scheduleDelayS(car, timeS);
      summary.bands[punctualityBand(delay)]!++;
      if (Number.isNaN(delay)) continue;
      scheduled++;
      bins[Math.min(DELAY_BINS, Math.max(0, Math.floor(delay / DELAY_BIN_S)))]!++;
    }
    const quantile = (q: number) => {
      const wanted = Math.ceil(q * scheduled);
      let seen = 0;
      for (let b = 0; b <= DELAY_BINS; b++) {
        seen += bins[b]!;
        if (seen >= wanted) return (b + 0.5) * DELAY_BIN_S;
      }
      return null;
    };
    if (scheduled) [summary.medianDelayS, summary.p90DelayS] = [quantile(0.5), quantile(0.9)];
    return {
      layout: id,
      ...(request.cellsLayout !== id && {
        cellOfRoad: Int32Array.from(layout.cellOfRoad),
        cellOfNode: Int32Array.from(layout.cellOfNode),
        neighbours: layout.neighbours.map((list) => [...list]),
      }),
      cells: cellList,
      summary,
      ...(request.puppetCells && { puppets: cellPuppets(request.puppetCells, timeS) }),
      fifos: [...byRoad].sort((a, b) => a[0] - b[0]).map(([road, waiting]) => ({ road, waiting })),
      carTier,
      delayS,
    };
  }

  /** TASK-400: the debug views' sim state, only when a snapshot asks for it. */
  function debugSnapshot(request: DebugRequest, ids: Uint32Array): DebugSnapshot {
    const debug: DebugSnapshot = {};
    if (request.cells) {
      const cellState = cellsDebug(request, ids);
      if (cellState) debug.cells = cellState;
    }
    if (request.aircraft || request.gridlock) {
      const aircraft = fleet?.debugSnapshot();
      if (request.aircraft) debug.aircraft = aircraft?.aircraft ?? [];
      if (request.gridlock) debug.aircraftWaits = aircraft?.waits ?? [];
    }
    if (!request.vehicles && !request.gridlock) return debug;
    if (request.vehicles) debug.vehicles = [];
    const waits: WaitLink[] = [];
    const near = idm.minGapM + 0.5;
    const stopped = (car: number) => vehicles.speed[car]! < 0.1;
    for (const publicId of ids) {
      const id = publicId - 1;
      const state = vehicles.state[id]!;
      const onRoad = state === DRIVING && !parking.moving[id];
      const field = vehicles.lane[id]!;
      const lane = onRoad && field >= 0 ? compiled.lanes[field] : undefined;
      const path = onRoad && field < 0 ? compiled.movements[-field - 1] : undefined;
      const movement =
        vehicles.movement[id] === -1 ? undefined : compiled.movements[vehicles.movement[id]!];
      const [leader, gapM] = onRoad ? debugLeader(id) : [-1, NaN];
      const head =
        !!lane && !!movement && vehicles.previous[id] === -1 && intersections.grants[id] === -1;
      if (debug.vehicles) {
        const route = vehicles.route[id];
        const step = vehicles.routeStep[id]!;
        const ahead =
          onRoad && route && !route.movements.includes(-1)
            ? route.movements.slice(step, step + 8)
            : [];
        let wantsLane = -1;
        const targets = route?.targetLanes[step];
        if (lane && waitingForLane[id] && targets?.length) {
          const toward = compiled.lanes[targets[0]!]!.lane - lane.lane;
          wantsLane = toward < 0 ? lane.left : toward > 0 ? lane.right : -1;
        }
        debug.vehicles.push({
          id: publicId,
          leader: leader + 1,
          gapM,
          wait:
            state === IN_LOT || parking.moving[id]
              ? 4
              : state === QUEUED_DESTINATION
                ? 5
                : !stopped(id)
                  ? 0
                  : vehicles.jamS[id]! > 0
                    ? 3
                    : head
                      ? 2
                      : 1,
          route: ahead,
          wantsLane,
        });
      }
      if (!request.gridlock || !onRoad || !stopped(id)) continue;
      const blockers = new Set<number>();
      if (leader !== -1 && gapM <= near && stopped(leader)) blockers.add(leader);
      // A head held at its junction (not by a red) waits for the cars on the movements that
      // conflict with its own, and for the tail of its exit lane when that has no room.
      const crossing = head && lane!.stopM - vehicles.position[id]! <= near ? movement : path;
      if (crossing && !intersections.red(crossing.idx)) {
        for (const idx of crossing.conflicts)
          for (let car = vehicles.first(-idx - 1); car !== -1; car = vehicles.next[car]!)
            if (stopped(car)) blockers.add(car);
        const tail = vehicles.last(crossing.toLane);
        if (
          tail !== -1 &&
          stopped(tail) &&
          vehicles.position[tail]! - profile(tail).lengthM < profile(id).lengthM + near
        )
          blockers.add(tail);
      }
      const requester = lane ? laneChanges.yieldingTo[id]! : -1;
      if (requester !== -1 && stopped(requester)) blockers.add(requester);
      const bus = busYield ? busYield.busOf[id]! : -1;
      if (bus !== -1) blockers.add(bus);
      blockers.delete(id);
      for (const car of blockers) waits.push({ from: publicId, to: car + 1, ring: false });
    }
    if (request.gridlock) debug.vehicleWaits = markRings(waits);
    return debug;
  }

  // TASK-523 (sim speed): whether the city has signals, once per compiled city.
  let signalsOf: CompiledCity | undefined;
  let hasSignals = false;
  /** A car's pose along its lane or movement (`snapshot`), reused from car to car. */
  const pose = { x: 0, y: 0, heading: 0 };
  function snapshot(debug?: DebugRequest, options: SnapshotOptions = {}): VehicleSnapshot {
    const { respawnS, fadeS } = params.gridlock;
    // Traffic cells, Track 3: the cell tier's records in the caller's view, drawn along their
    // routes (`coarseCars`), after the cars on lanes.
    const coarse = options.coarseView && cells ? coarseCars(options.coarseView) : [];
    const count =
      accounting.trips.driving +
      accounting.trips.queuedDestination +
      (buses?.onRoad ?? 0) -
      (cells?.records.length ?? 0) +
      coarse.length;
    if (signalsOf !== compiled) {
      signalsOf = compiled;
      hasSignals = compiled.nodes.some((node) => node.signal);
    }
    const vehiclesOnly = !!options.vehiclesOnly;
    const parkedChanged =
      options.parkedRevision === undefined || options.parkedRevision !== parking.revision;
    const snapshot: VehicleSnapshot = {
      timeS: time(),
      count,
      id: new Uint32Array(count),
      x: new Float32Array(count),
      y: new Float32Array(count),
      heading: new Float32Array(count),
      speed: new Float32Array(count),
      lateralM: new Float32Array(count),
      lane: new Int32Array(count),
      state: new Uint8Array(count),
      vclass: new Uint8Array(count),
      fade: new Float32Array(count),
      poseLane: new Int32Array(count).fill(-1),
      ...(!vehiclesOnly && {
        parkingOccupancy: parking.snapshot(),
        parkingClaims: parking.claimSnapshot(),
        ...(parkedChanged && { parkedCars: parking.stockSnapshot() }),
        ...(walkers && { walkers: withRiders(walkers.snapshot()) }),
        ...(hasSignals && { signals: signalControl.snapshot(time()) }),
        ...(railCrossings && { rail: railCrossings.snapshot() }),
        ...(transit && { transit: { vehicles: transit.snapshot(time()).vehicles } }),
        ...(fleet && { aircraft: fleet.snapshot(), airfield: fleet.airfield() }),
        ...(ground?.network && { groundVehicles: ground.snapshot() }),
      }),
    };
    let i = 0;
    for (let id = 0; id < vehicles.count; id++) {
      const state = vehicles.state[id]!;
      if (state !== DRIVING && state !== QUEUED_DESTINATION && state !== IN_LOT) continue;
      // Traffic cells: a record has no place on a road (phase 2 draws none).
      if (cells && cells.cell[id] !== -1) continue;
      // TASK-523 (sim speed): a queued car is drawn on its exit lane (`queuedPose`), at its
      // queue's spaced position (`stepQueues`).
      const queued = farField && farField.queues.road[id] !== -1 ? queuedPose(id) : null;
      const field = queued?.lane ?? vehicles.lane[id]!;
      const motion = parking.motion(id) ?? buses?.pose(id);
      const segment = motion
        ? null
        : field < 0
          ? compiled.movements[-field - 1]!
          : compiled.lanes[field]!;
      const position = queued?.positionM ?? vehicles.position[id]!;
      const point =
        motion?.pose ?? poseAtDistance(segment!.polyline, segment!.cumulative, position, pose);
      snapshot.id[i] = id + 1;
      snapshot.x[i] = point.x;
      snapshot.y[i] = point.y;
      snapshot.heading[i] = point.heading;
      snapshot.speed[i] = motion?.speed ?? vehicles.speed[id]!;
      snapshot.lateralM[i] = motion
        ? 0
        : (queued?.lateralM ?? laneChanges.lateralM(id, tick)) + (buses?.lateralM(id, time()) ?? 0);
      snapshot.poseLane![i] = motion?.lane ?? -1;
      snapshot.lane[i] = field;
      snapshot.state[i] = state;
      snapshot.vclass[i] = vehicles.vclass[id]!;
      snapshot.fade[i] =
        fadeS > 0 && id < firstBus ? Math.min(1, (respawnS - vehicles.jamS[id]!) / fadeS) : 1;
      i++;
    }
    for (const car of coarse) {
      snapshot.id[i] = car.id + 1;
      snapshot.x[i] = car.x;
      snapshot.y[i] = car.y;
      snapshot.heading[i] = car.heading;
      snapshot.speed[i] = car.speed;
      snapshot.lane[i] = car.segment;
      snapshot.state[i] = DRIVING;
      snapshot.vclass[i] = vehicles.vclass[car.id]!;
      snapshot.fade[i] = 1;
      i++;
    }
    if (debug && (debug.vehicles || debug.aircraft || debug.gridlock || debug.cells))
      snapshot.debug = debugSnapshot(debug, snapshot.id);
    return snapshot;
  }

  /** TASK-523: `inspect(vehicleId)?.waitingS`, without building the detail (its route's copies
   * among it). The showcase gate reads it for every vehicle every simulated second. */
  function waitingS(vehicleId: number): number | null {
    const id = vehicleId - 1;
    const state = vehicles.state[id];
    if (!(trips[id] || buses?.detail(id)) || state === undefined || state === PENDING) return null;
    return state === QUEUED_ORIGIN
      ? Math.max(0, time() - connectors.queuedSince(id))
      : vehicles.waiting[id]!;
  }

  function inspect(vehicleId: number): VehicleDetail | null {
    const id = vehicleId - 1;
    const trip: TripRequest | undefined = trips[id];
    const bus = buses?.detail(id);
    const state = vehicles.state[id];
    if (!(trip || bus) || state === undefined || state === PENDING) return null;
    const route = vehicles.route[id];
    return {
      ...(bus
        ? { bus, parkingFacility: null, walkingDistanceM: 0, parkingSearchTimeS: 0 }
        : parking.detail(id, time())),
      id: vehicleId,
      tripId: trip?.id ?? buses!.blockOf(id)!,
      personId: trip ? persons.occupant(id) : null,
      vehicleClass: vehicleClasses[vehicles.vclass[id]!]!,
      purpose: vehiclePurposes[vehicles.purpose[id]!]!,
      originPlace: trip?.originPlaceId ?? '',
      destinationPlace: trip?.destinationPlaceId ?? '',
      state: detailStates[state]!,
      ...(farField && farField.queues.road[id] !== -1
        ? (({ lane, positionM }) => ({ lane, positionM }))(queuedPose(id))
        : { lane: vehicles.lane[id]!, positionM: vehicles.position[id]! }),
      speedMps: parking.motion(id)?.speed ?? vehicles.speed[id]!,
      // A deferred edit check can retain a broken internal plan until it is due. Do not
      // publish its removed indices as a drawable route.
      route:
        route && !route.roads.includes(-1) && !route.movements.includes(-1)
          ? {
              ...route,
              roads: route.roads.slice(),
              movements: route.movements.slice(),
              targetLanes: route.targetLanes.map((lanes) => lanes.slice()),
            }
          : null,
      routeReason: routeReasons[id]!,
      waitingS:
        state === QUEUED_ORIGIN
          ? Math.max(0, time() - connectors.queuedSince(id))
          : vehicles.waiting[id]!,
      departedS: Number.isNaN(vehicles.departed[id]) ? null : vehicles.departed[id]!,
      arrivedS: Number.isNaN(vehicles.arrived[id]) ? null : vehicles.arrived[id]!,
      failReason: vehicles.failReason[id]!,
      respawns: vehicles.respawns[id]!,
      ...(cells && !bus && { cells: cellDetail(id) }),
    };
  }

  /** Traffic cells, debug overlay: a car's tier and cell, its time in the cell if it is a record,
   * and its trip against its schedule (`VehicleCellDetail`). Reads only. */
  function cellDetail(id: number): VehicleCellDetail {
    const model = cells!;
    const timeS = time();
    const route = vehicles.route[id];
    const trip = trips[id];
    const record = model.cell[id]! !== -1;
    const queued = !!farField && farField.queues.road[id] !== -1;
    const road = route?.roads[vehicles.routeStep[id]!] ?? ffRoad[id]!;
    const cell = record ? model.cell[id]! : road >= 0 ? (model.tiers.cellOfRoad[road] ?? -1) : -1;
    let inCell: VehicleCellDetail['record'] = null;
    if (record) {
      const c = model.cell[id]!;
      const gone = model.gone(id, timeS);
      const g = model.g(c, model.count[c]!);
      const dueS = Number.isFinite(model.dueS[id]!)
        ? model.dueS[id]!
        : timeS + (model.freeFlowS[id]! - gone) * g;
      inCell = {
        enteredS: model.enteredS[id]!,
        freeFlowS: model.freeFlowS[id]!,
        goneS: gone,
        dueS,
        due: Number.isFinite(model.dueS[id]!),
        waiting: !!model.waiting[id],
        delayS: timeS - model.enteredS[id]! - gone,
      };
    }
    let schedule: VehicleCellDetail['schedule'] = null;
    if (trip && route && !Number.isNaN(vehicles.departed[id])) {
      const covered = ffCoveredS(id, timeS);
      // Ahead: the rest of the road it is on and the route's roads after it.
      const step = record ? model.endStep[id]! : vehicles.routeStep[id]!;
      let aheadS = record
        ? model.freeFlowS[id]! - model.gone(id, timeS)
        : (roadFreeFlowS[route.roads[step]!] ?? 0) - (covered - ffBehindS[id]!);
      for (let k = step + 1; k < route.roads.length; k++)
        aheadS += roadFreeFlowS[route.roads[k]!] ?? 0;
      const endS = Number.isNaN(vehicles.arrived[id]) ? timeS : vehicles.arrived[id]!;
      const freeFlowS = covered + Math.max(0, aheadS);
      schedule = {
        scheduledS: trip.departS,
        departedS: vehicles.departed[id]!,
        elapsedS: endS - vehicles.departed[id]!,
        freeFlowS,
        delayS: Number.isNaN(vehicles.arrived[id])
          ? scheduleDelayS(id, timeS)
          : endS - trip.departS - freeFlowS,
      };
    }
    return { tier: record ? 2 : queued ? 1 : 0, cell, record: inCell, schedule };
  }

  function editChecked(id: number, failed: boolean) {
    if (intersections.grants[id] !== -1) intersections.release(id);
    routeReasons[id] = 'edit';
    if (failed) {
      vehicles.remove(id);
      vehicles.speed[id] = 0;
      vehicles.route[id] = null;
      accounting.fail(id, 'destination_unreachable');
      return;
    }
    planLane(id, vehicles.lane[id]!, vehicles.position[id]!);
    vehicles.stopped[id] = 0;
    vehicles.junctionWaiting[id] = 0;
  }

  function patch(next: CompiledCity): PatchResult {
    if (
      next.places.length !== compiled.places.length ||
      compiled.places.some((place) => !next.index.place.has(place.id))
    )
      throw new Error('Place additions and removals require a restart');
    if (buses?.needsRestart(next, time()))
      throw new Error('A plan that needs more buses requires a restart');
    const planOnly = disruptionsOnly(given, next);
    // TASK-523: a moved walk detail keeps the roads, and the road work with them (`keepRoads`);
    // the buses' stops as well, worked out from the same roads, lanes and transit.
    const keptRoads = !planOnly && keepRoads(next, given) && compiled.transit === next.transit;
    given = next;
    buses?.operations.replan(next, time());
    // TASK-489: an edit of the plan's disruptions alone leaves the roads and everything on them as
    // they are; the buses and trains take the disruptions from now on.
    if (planOnly) {
      compiled = { ...compiled, version: next.version, transit: next.transit };
      buses?.operations.disrupt(compiled);
      railCrossings?.trains?.disrupt(next.transit);
      return { version: next.version, relocated: 0, stranded: 0, rerouted: 0 };
    }
    if (buses)
      next = keptRoads
        ? { ...next, connectors: compiled.connectors, lanes: compiled.lanes, index: compiled.index }
        : withBusPoints(next, params.vehicleClasses.bus.lengthM);
    const sameBasis = keptRoads && keepRoads(next, compiled);
    if (sameBasis) loadedCity = roadBasis(loadedCity);
    const changes = patchChanges(compiled, next, sameBasis);
    // Traffic cells, phase 5: a record whose way ahead the edit changes goes back to its road's
    // lanes first, so the patch below maps, relocates or reroutes it as it does the cars there.
    if (cells)
      for (const id of cells.records.slice())
        if (editedWay(id, changes, next)) {
          handBack(id, time(), true);
          handBackPending.delete(id);
          editHandBacks++;
        }
    // TASK-523 (sim speed): queued cars join their lanes where they are drawn, and the patch
    // maps them as any other; the far field is worked out again for the patched city.
    if (farField)
      for (const road of farField.queues.active.slice())
        for (const id of farField.queues.cars(road).slice()) leaveQueue(id);
    const before = compiled;
    headRoutes.clear();
    parking.patch(next);
    vehicles.headDetourS.fill(0);
    sharedFollower.fill(-1);
    unresolvedHeads.fill(undefined);
    visited.fill(undefined);
    pendingHead.fill(-1);
    const project = createProjector(next);
    const oldGrants = intersections.grants.slice();
    const oldRedGrants = intersections.redGrants.slice();
    const oldExits = intersections.exitedFrom.slice();
    const oldEarlier = intersections.earlier;
    const result = { version: next.version, relocated: 0, stranded: 0, rerouted: 0 };
    observedCosts.patch(next);
    if (costs !== observedCosts.costs) {
      const times = observedCosts.costs.roadTravelTimeS.slice();
      for (const road of before.roads) {
        const mapped = changes.roads[road.idx]!;
        if (mapped !== -1) times[mapped] = costs.roadTravelTimeS[road.idx]!;
      }
      costs.roadTravelTimeS = times;
      costs.version++;
    }
    connectors.patch(next);
    accounting.patch(next);
    compiled = next;
    originCourtesy.patch(next);
    rerouter.patch(next);
    if (cells) patchCells(before, next, changes, sameBasis);
    vehicles.resetSegments(next.lanes.length, next.movements.length);
    merges = createMerges(next, vehicles, params, (id, ramp, movement) =>
      intersections.blocksEntry(id, ramp, movement),
    );
    const signalled = patchSignals(before, next, time(), signalEpochs);
    signalControl = createSignalControl(
      signalled,
      timed(signalled),
      vehicles,
      params,
      time(),
      () => walkers?.walkCalls(),
      signalControl.states(),
      (id, stopM) => railCrossings?.holdRed(id, stopM) ?? -1,
      () => railCrossings?.redHolds() ?? [],
    );
    persons.patch(signalled);
    walkers?.patch(signalled, time());
    intersections = createIntersections(signalled, vehicles, params, merges.canEnter, {
      onDecision: intersectionObserver,
      acceleration: (id) => reservationAcceleration[id]!,
      groupRoute,
      routeVersion: () => costs.version,
      signalColors: (timeS, colors) => signalControl.update(timeS, colors),
      checkGranted: debugSkips,
    });
    laneChanges = createLaneChanges(next, vehicles, params, hasGrant, landingBlocked, debugSkips);
    keepClear = keepClearZones(next, true);
    coarseSegments = coarseFor(next);
    connectorLanes = Int32Array.from(next.connectors, (c) => c.lane);
    allowedLanes = vehicleClasses.map((name) =>
      next.lanes.map((lane) => lane.allowed.includes(name)),
    );

    busYield?.patch(next);
    buses?.patch(next, (lane) => changes.lanes[lane] ?? -1);
    for (let id = 0; id < vehicles.count; id++) {
      const bus = id >= firstBus;
      intersections.exitedFrom[id] = changes.movements[oldExits[id]!] ?? -1;
      intersections.earlier[id] = oldEarlier[id]!.map((i) => changes.movements[i] ?? -1);
      const oldDestination = before.connectors[vehicles.destination[id]!];
      const mappedDestination = oldDestination ? changes.connectors[oldDestination.idx] : undefined;
      const lostParking =
        !bus &&
        parking.required(id) &&
        (parkingEdit[id] !== 0 ||
          (oldDestination?.parking !== undefined &&
            (mappedDestination === undefined || mappedDestination === -1)));
      if (bus) vehicles.destination[id] = buses!.destination(id, mappedDestination ?? -1);
      else if (
        mappedDestination !== undefined &&
        mappedDestination !== -1 &&
        next.connectors[mappedDestination]!.direction !== 'out'
      ) {
        vehicles.destination[id] = mappedDestination;
      } else {
        const destinationPlace = next.places[next.index.place.get(trips[id]!.destinationPlaceId)!]!;
        vehicles.destination[id] =
          destinationPlace.connectorsIn[id % destinationPlace.connectorsIn.length] ?? -1;
      }
      const route = vehicles.route[id];
      const step = vehicles.routeStep[id]!;
      if (route) vehicles.route[id] = remapRoute(route, changes);
      vehicles.movement[id] = changes.movements[vehicles.movement[id]!] ?? -1;
      vehicles.attemptedFallbacks[id] =
        vehicles.attemptedFallbacks[id] &&
        new Set(
          [...vehicles.attemptedFallbacks[id]!]
            .map((i) => changes.movements[i]!)
            .filter((i) => i !== -1),
        );
      // Traffic cells: a record the edit left on its way keeps it (its route mapped above).
      if (cells && cells.cell[id] !== -1) continue;
      const motion = parking.motion(id);
      if (motion) {
        if (lostParking) {
          parkingEdit[id] = 1;
          parking.beginSearch(id, time());
        }
        if (motion.laneHeld) vehicles.insert(id, motion.lane, vehicles.position[id]!);
        else vehicles.lane[id] = OFF_LANE;
        continue;
      }
      if (vehicles.state[id] !== DRIVING && vehicles.state[id] !== QUEUED_DESTINATION) continue;
      const field = vehicles.lane[id]!;
      const source = field >= 0 ? before.lanes[field]! : before.movements[-field - 1]!;
      const mapped = field >= 0 ? changes.lanes[field]! : changes.movements[-field - 1]!;
      const segment = field >= 0 ? next.lanes[mapped] : next.movements[mapped];
      let relocated = false;
      let newField = field >= 0 ? mapped : -mapped - 1;
      let position = vehicles.position[id]!;
      if (!segment || position > segment.lengthM + 1e-9) {
        const projection = project(source, position, vehicleClasses[vehicles.vclass[id]!]!);
        if (projection) {
          newField = projection.field;
          position = projection.positionM;
          relocated = true;
          result.relocated++;
        } else if (!segment) {
          vehicles.speed[id] = 0;
          vehicles.lane[id] = -1;
          vehicles.route[id] = null;
          accounting.fail(id, 'stranded');
          result.stranded++;
          continue;
        } else position = segment.lengthM;
      }
      vehicles.insert(id, newField, position);
      if (lostParking) {
        parking.beginSearch(id, time());
        if (newField < 0) parkingEdit[id] = 1;
        else if (!chooseParkingRoute(id, newField, position, time())) {
          vehicles.remove(id);
          vehicles.speed[id] = 0;
          accounting.fail(id, 'no_parking');
          continue;
        }
      }
      if (vehicles.destination[id] === -1 && !bus) {
        vehicles.remove(id);
        vehicles.speed[id] = 0;
        vehicles.route[id] = null;
        accounting.fail(id, 'destination_unreachable');
        continue;
      }
      if (relocated) {
        intersections.exitedFrom[id] = -1;
        ffRoad[id] = -1;
        roadEnteredS[id] = time();
        roadEnteredM[id] = newField >= 0 ? position : 0;
        vehicles.stopped[id] = 0;
        vehicles.junctionWaiting[id] = 0;
        if (vehicles.state[id] === QUEUED_DESTINATION && !bus) accounting.transition(id, DRIVING);
      }
      // TASK-480: a bus that dwells in its first stop's lane has no way yet; it looks one up as it
      // leaves.
      if (bus && !route) {
        arrival[id] = changes.connectors[arrival[id]!] ?? -1;
        buses!.placed(id, { lane: newField, positionM: position }, relocated);
        continue;
      }
      const mappedRoute = vehicles.route[id]!;
      const permitted = allowedLanes[vehicles.vclass[id]!]!;
      const forbiddenMovement = (idx: number) =>
        idx !== -1 && !permitted[next.movements[idx]!.toLane];
      const accessChanged = route!.roads.slice(step).some((i) => changes.accessChangedRoads.has(i));
      const invalid =
        relocated ||
        accessChanged ||
        mappedRoute.roads.slice(step).includes(-1) ||
        mappedRoute.movements
          .slice(step)
          .some((i) => i === -1 || next.movements[i]!.neverGreen || forbiddenMovement(i)) ||
        mappedRoute.targetLanes.slice(step).some((lanes) => lanes.every((i) => !permitted[i])) ||
        route!.targetLanes.slice(step).some((lanes) => lanes.some((i) => changes.lanes[i] === -1));
      const destination = next.connectors[vehicles.destination[id]!];
      const destinationChanged =
        !oldDestination ||
        !destination ||
        mappedDestination !== destination.idx ||
        changes.lanes[oldDestination.lane] !== destination.lane ||
        oldDestination.positionM !== destination.positionM;
      const affected =
        invalid ||
        destinationChanged ||
        route!.roads.slice(step).some((i) => changes.changedRoads.has(i));
      if (destinationChanged && vehicles.state[id] === QUEUED_DESTINATION && !bus)
        accounting.transition(id, DRIVING);
      if (affected) {
        const immediate =
          accessChanged ||
          relocated ||
          mappedRoute.roads[step] === -1 ||
          mappedRoute.movements[step] === -1 ||
          next.movements[mappedRoute.movements[step] ?? -1]?.neverGreen ||
          forbiddenMovement(mappedRoute.movements[step] ?? -1) ||
          mappedRoute.targetLanes[step]?.length === 0 ||
          destinationChanged;
        if (!bus) rerouter.scheduleEdit(id, time(), invalid || destinationChanged, immediate);
        result.rerouted++;
      }
      arrival[id] = changes.connectors[arrival[id]!] ?? -1;
      if (bus) {
        const lost = vehicles.movement[id] === -1 && arrival[id] === -1;
        buses!.placed(id, { lane: newField, positionM: position }, affected || lost);
        if (newField < 0) vehicles.movement[id] = -newField - 1;
        if (newField < 0 && relocated) fallback[id] = 1;
      } else if (newField >= 0) {
        if (relocated || destinationChanged || (vehicles.movement[id] === -1 && arrival[id] === -1))
          planLane(id, newField, position);
        if (vehicles.state[id] === QUEUED_DESTINATION && arrival[id] === -1)
          accounting.transition(id, DRIVING);
      } else {
        vehicles.movement[id] = -newField - 1;
        if (relocated) fallback[id] = 1;
      }
      const grant = newField < 0 ? -newField - 1 : (changes.movements[oldGrants[id]!] ?? -1);
      if (
        grant !== -1 &&
        (newField < 0 || (!relocated && !changes.changedNodes.has(next.movements[grant]!.node)))
      ) {
        intersections.grants[id] = grant;
        intersections.redGrants[id] = oldRedGrants[id]!;
        intersections.occupancy[grant] = intersections.occupancy[grant]! + 1;
      }
    }
    rerouter.updateEdits(time(), editChecked);
    // The crossings' holds name movements of the city before the edit: the signals must not read
    // them (TASK-442).
    const crossings = railCrossings;
    railCrossings = undefined;
    intersections.signals(time());
    railCrossings = createRailCrossings(
      compiled,
      vehicles,
      params,
      time(),
      (m) => intersections.red(m),
      crossings?.clocks(),
      crossings?.roadState(changes),
      debugSkips,
      crossings?.trains,
    );
    giveWay = airsideGiveWay(next);
    buses?.patched((road) => changes.roads[road] ?? -1, time());
    if (cells) {
      farField = createFarField(
        next,
        vehicles.count,
        focus,
        farFieldCapacity,
        Uint8Array.from(cells.tiers.tier, (t) => Number(t === QUEUE)),
        cellParams.queueDischarge ? cells.dischargeVph : undefined,
      );
      // A cell whose tier the edit changed (its neighbours did) hands its records back.
      for (const id of cells.records)
        if (cells.tiers.cellTier[cells.cell[id]!] !== CELL) handBackPending.add(id);
      handBackRecords(time());
      return result;
    }
    if (!focus && compiled.detail)
      focus = !focusSet
        ? (farFieldFocus ?? compiled.detail)
        : focusBounds
          ? focusArea(focusBounds, compiled.detail.cellM)
          : undefined;
    farField = createFar();
    return result;
  }

  return {
    patch,
    time,
    releaseCaches: () => parking.releaseCaches(),
    /** TASK-523 (plan Task 8): the roads lane by lane are those on the walk detail's cells under
     * `bounds` and one road beyond; null: all of them. The roads are marked again in place: a
     * queued car on a road now near finishes its road as a queue and joins the lanes at its end, a
     * car in the lanes on a road now far drives it out and queues from its next one. Only a place
     * with a walk detail has a focus; one set before the detail comes waits for it (`patch`).
     * Traffic cells (phase 3): with `CellParams.followCamera` the tiers follow the focus
     * (`refocusCells`; null puts every cell in it); without (the default) the focus changes
     * nothing. */
    setFocus(bounds: Bounds | null) {
      if (cellsOn) {
        // Track 3: the camera never changes traffic unless the tiers follow it; with the demo
        // camera (`allCoarse`) never.
        if (!cellParams.followCamera || cellParams.allCoarse) return;
        const previous = focusBounds;
        focusSet = true;
        focusBounds = bounds;
        const cellM = focus?.cellM ?? compiled.detail?.cellM;
        let area: DetailArea;
        if (bounds) area = focusArea(bounds, cellM);
        else {
          const xs = compiled.nodes.map((node) => node.pos.x);
          const ys = compiled.nodes.map((node) => node.pos.y);
          area = focusArea(
            {
              minX: Math.min(...xs),
              minY: Math.min(...ys),
              maxX: Math.max(...xs),
              maxY: Math.max(...ys),
            },
            cellM,
          );
        }
        if (cells) refocusCells(area, time(), lookaheadArea(previous, bounds, cellM));
        else {
          focus = area;
          farField = createFar();
        }
        return;
      }
      if (params.farField !== 'meso') return;
      focusSet = true;
      focusBounds = bounds;
      if (!compiled.detail) return;
      focus = bounds ? focusArea(bounds, compiled.detail.cellM) : undefined;
      if (farField) farField.refocus(focus);
      else farField = createFar();
    },
    /** Traffic cells, phase 3: while `on` no cell is micro (a warm-up, `warmUp`); off, the
     * tiers are the focus's again. */
    holdCoarse(on: boolean) {
      if (!cells) return;
      coarse = on;
      recentFocus.length = 0;
      applyFocus(time());
    },
    /** Traffic cells (phase 2): the cell tier's records and changes (null without it). */
    cellCounts: () =>
      cells
        ? {
            records: cells.records.length,
            /** Phase 3: the tier changes so far, the records handed back to their roads, those
             * waiting for room there, and the detail cells the tiers stand on. */
            tierChanges,
            handedBack,
            pendingHandBack: handBackPending.size,
            /** Phase 5: the records edits took back to the lanes, those with no gap there. */
            editHandBacks,
            editForced,
            focusCells: appliedCells.length,
            /** Track 3: the records the snapshots' views have looked at (`coarseCars`). */
            coarseScanned,
            waiting: cells.records.reduce((n, id) => n + cells!.waiting[id]!, 0),
            entries: cellEntries,
            handovers: cellHandovers,
            blocked: cellBlocked.slice(),
            reroutes: cellReroutes,
            exitWaitS: Array.from(exitWaitS.subarray(0, cells.tiers.cellCount), Math.round),
            dueTimeS: Array.from(dueTimeS.subarray(0, cells.tiers.cellCount), Math.round),
            cellTier: Array.from(cells.tiers.cellTier),
            cells: cells.tiers.cellCount,
            tiers: [0, 1, 2].map((t) => cells!.tiers.cellTier.reduce((n, x) => n + +(x === t), 0)),
            roads: [0, 1, 2].map((t) => cells!.tiers.tier.reduce((n, x) => n + +(x === t), 0)),
          }
        : null,
    farFieldCounts: () =>
      farField
        ? {
            queued: farField.queues.active.reduce((n, road) => n + farField!.queues.count(road), 0),
            handovers,
            farRoads: farField.far.reduce((n, f) => n + f, 0),
            focusCells: focus?.cells.length ?? null,
            ...(({ overlaps, tooClose }) => ({ drawnOverlaps: overlaps, drawnTooClose: tooClose }))(
              drawnQueueGaps(),
            ),
            fullLanes: fullQueueLanes(),
            joinedFull: { ...joinedFull },
            busiest: busiestQueue(),
          }
        : null,
    /** Traffic cells (phase 2): the vehicles' state for a bench's observer (read only; a car on
     * a road of its route is at `route.roads[routeStep]`, whatever its tier). */
    probe: () => ({
      count: vehicles.count,
      firstBus,
      state: vehicles.state as Readonly<Uint8Array>,
      lane: vehicles.lane as Readonly<Int32Array>,
      position: vehicles.position as Readonly<Float64Array>,
      speed: vehicles.speed as Readonly<Float64Array>,
      route: vehicles.route as readonly (Route | null)[],
      routeStep: vehicles.routeStep as Readonly<Uint32Array>,
      destination: vehicles.destination as Readonly<Int32Array>,
      /** Traffic cells, phase 3 (the conservation checks): each car's queue road and record cell
       * (-1: none), and how many lane or movement lists hold it. */
      queueRoad: (farField?.queues.road ?? null) as Readonly<Int32Array> | null,
      recordCell: (cells?.cell ?? null) as Readonly<Int32Array> | null,
      /** Traffic cells, step 2: whether each record waits at its cell's exit, and on which road. */
      recordWaiting: (cells?.waiting ?? null) as Readonly<Uint8Array> | null,
      recordWaitRoad: (cells?.waitRoad ?? null) as Readonly<Int32Array> | null,
      listed() {
        const count = new Uint8Array(vehicles.count);
        for (const segment of vehicles.occupied)
          for (let id = vehicles.head[segment]!; id !== -1; id = vehicles.next[id]!) count[id]!++;
        return count;
      },
    }),
    flightBoard: () => operations?.board?.(time()) ?? null,
    /** TASK-300: the airport's wind, from the UI's wind control. */
    setAirportWind(wind: AirportWind) {
      if (!operations?.setWind) throw new Error('This city has no airport');
      operations.setWind(wind);
    },
    snapshot,
    inspect,
    waitingS,
    metrics: () => {
      // Assign rather than spread: `tripOutcomes` stays a lazy getter.
      const metrics = accounting.metrics(time());
      if (walkers) metrics.walkers = walkers.metrics();
      if (persons.enabled) metrics.persons = persons.metrics();
      if (transit) metrics.transit = transit.metrics();
      if (fleet) metrics.aircraft = fleet.metrics();
      if (operations?.metrics) metrics.flights = operations.metrics();
      if (ground?.network) metrics.groundVehicles = ground.metrics();
      const trains = railCrossings?.status();
      if (trains) metrics.trainsStanding = longStanding(trains, time());
      if (buses) metrics.buses = buses.metrics();
      return metrics;
    },
    inspectWalker: (id: number): WalkerDetail | null => {
      if (id < TRANSIT_RIDER_ID) return walkers?.inspect(id) ?? null;
      const rider = transit?.inspect(id);
      if (!rider) return null;
      const trip = trips.find((t) => t.id === rider.tripId);
      return {
        id,
        fromPlace: trip?.originPlaceId ?? '',
        toPlace: trip?.destinationPlaceId ?? '',
        personId: rider.personId,
        tripId: rider.tripId,
        tripLeg: 'walk',
        state: rider.phase === 'waiting' ? 'waiting' : 'walking',
        spawnedS: rider.sinceS,
        arrivedS: null,
        waitingS: rider.phase === 'waiting' ? time() - rider.sinceS : 0,
        currentWaitS: rider.phase === 'waiting' ? time() - rider.sinceS : 0,
        crossings: 0,
        crossing: null,
        route: null,
        link: -1,
        positionM: 0,
      };
    },
    signalTiming: () => signalControl.timing(),
    inspectPerson: (id: string) => persons.inspect(id),
    buses: () => buses?.records() ?? [],
    busRuns: () => buses?.operations.ledger.records() ?? [],
    stateHash() {
      const hash = stateHash(
        time(),
        vehicles,
        accounting.trips,
        parking.stateHash(),
        walkers ?? undefined,
        persons,
        fleet ?? undefined,
        railCrossings?.trainsHash(),
      );
      const queued = farField ? farField.queues.hash(hash) : hash;
      const recorded = cells ? cells.hash(queued) : queued;
      return buses ? buses.hash(recorded) : recorded;
    },
    step(n: number) {
      // A bench's phase timers (`STEP_PHASES`): its clock and a slot of milliseconds a phase. They
      // only read the bench's clock, so the run is the same.
      const timers = (globalThis as { __stepTimers?: StepTimers }).__stepTimers;
      let lapAt = timers ? timers.now() : 0;
      const lap = timers
        ? (phase: number) => {
            const now = timers.now();
            timers.ms[phase]! += now - lapAt;
            lapAt = now;
          }
        : undefined;
      for (let i = 0; i < n; i++) {
        const timeS = time();
        intersections.signals(timeS);
        lap?.(0);
        railCrossings?.step(timeS);
        operations?.step(timeS);
        fleet?.step(timeS);
        ground?.step(timeS);
        giveWay?.update();
        lap?.(1);
        persons.step(timeS, cellParams.departuresPerStep || Infinity);
        lap?.(2);
        walkers?.step(timeS);
        lap?.(3);
        buses?.enter(timeS);
        lap?.(4);
        connectors.spawn(timeS, spawnGap, releaseTrip, cellParams.departuresPerStep || Infinity);
        originCourtesy.refresh(timeS);
        lap?.(5);
        rerouter.updateEdits(timeS, editChecked);
        rerouter.update(timeS, (id) => {
          if (intersections.grants[id] !== -1) intersections.release(id);
          routeReasons[id] = 'congestion';
          planLane(id, vehicles.lane[id]!, vehicles.position[id]!);
          vehicles.stopped[id] = 0;
          vehicles.junctionWaiting[id] = 0;
        });
        lap?.(6);
        proposeLaneChanges();
        resolve(timeS);
        detourHeads();
        tick++;
        commit(time());
        if (coarseSegments)
          for (let i = 0; i < orderCount; i++) stepPos[order[i]!] = vehicles.position[order[i]!]!;
        lap?.(7);
        if (farField) stepQueues(time());
        lap?.(8);
        if (cells) stepCells(time());
        lap?.(9);
        buses?.step(time());
        lap?.(4);
        parking.advance(time(), {
          clearLane,
          occupy(id, lane, positionM, speed) {
            if (vehicles.lane[id] !== OFF_LANE && vehicles.lane[id] !== lane) {
              vehicles.remove(id);
              vehicles.lane[id] = OFF_LANE;
            }
            if (lane === -1) return;
            if (vehicles.lane[id] === lane) vehicles.position[id] = positionM;
            else vehicles.insert(id, lane, positionM);
            vehicles.speed[id] = speed;
          },
          park(id, connector) {
            const c = compiled.connectors[connector]!;
            vehicles.lane[id] = c.lane;
            vehicles.position[id] = c.positionM;
            vehicles.speed[id] = 0;
            accounting.complete(id, time());
          },
          exit(id, connector, joinM, crossings) {
            // TASK-150: granted from the hold, with the gap checked where the merge joins the
            // lane. The car stands there at speed 0, a lane occupant, while its body merges. Its
            // route starts at the connector, and a destination between the two (its own lot,
            // entered again) is where it joins instead: it has no way back from past it.
            // TASK-157: each lane the merge crosses first needs the same gap around the span
            // the body covers there, which then stands as an obstacle for that lane's traffic.
            const c = compiled.connectors[connector]!;
            if (
              !hasSpawnGap({ ...c, positionM: joinM }, id) ||
              crossings.some(
                (x) => !hasSpawnGap({ lane: x.lane, positionM: x.toM }, id, x.toM - x.fromM),
              ) ||
              !connectors.releaseLot(c, time())
            )
              return false;
            if (!resumeParkingRoute(id, c, time())) {
              vehicles.lane[id] = c.lane;
              vehicles.position[id] = c.positionM;
              accounting.fail(id, 'no_parking');
              return true;
            }
            const destination = compiled.connectors[vehicles.destination[id]!];
            const positionM =
              destination?.lane === c.lane &&
              destination.positionM >= c.positionM &&
              destination.positionM < joinM
                ? destination.positionM
                : joinM;
            vehicles.insert(id, c.lane, positionM);
            vehicles.speed[id] = 0;
            zipAtMouth(id, c.lane, positionM);
            vehicles.jamS[id] = 0;
            accounting.transition(id, DRIVING);
            onRoad(id, compiled.lanes[c.lane]!.road);
            roadEnteredS[id] = time();
            roadEnteredM[id] = positionM;
            planLane(id, c.lane, positionM);
            return true;
          },
          resume(id, connector) {
            const c = compiled.connectors[connector]!;
            if (resumeParkingRoute(id, c, time())) planLane(id, c.lane, c.positionM);
            else {
              vehicles.remove(id);
              vehicles.speed[id] = 0;
              accounting.fail(id, 'no_parking');
            }
          },
        });
        lap?.(10);
        recoverGridlock(time());
        if (debugParkingClaims) parking.assertClaims();
        if (debugLaneOrder) vehicles.assertOrdered();
        lap?.(11);
        observedCosts.update(time());
        if (cells && costs.version !== customizedVersion) {
          customizedVersion = costs.version;
          provider.customize?.(compiled, costs);
        }
        lap?.(12);
      }
    },
  };
}

/** A bench's timers of the engine step (`globalThis.__stepTimers`): its clock (ms) and the
 * milliseconds of each of `STEP_PHASES`, added to by every step. */
export interface StepTimers {
  now: () => number;
  ms: Float64Array;
}

/** The engine step's phases for a bench's timers, in `ms`' order. */
export const STEP_PHASES = [
  'signals',
  'airside and rail',
  'persons',
  'walkers',
  'buses',
  'spawn',
  'reroute',
  'lanes (lane changes, resolve, commit)',
  'queue tier',
  'cells',
  'parking',
  'gridlock and checks',
  'link costs',
] as const;

export function createEngine() {
  let run: ReturnType<typeof createRun> | undefined;
  function loaded() {
    if (!run) throw new Error('Load a scenario before using the traffic engine');
    return run;
  }
  return {
    load(input: LoadInput) {
      const busPlan = input.busService ? busBlocks(input.compiled) : null;
      run = createRun(busPlan ? { ...input, busPlan } : input);
    },
    patch: (compiled) => loaded().patch(compiled),
    /** TASK-523: drops caches the engine fills again as asked (the state stays as it is). */
    releaseCaches() {
      run?.releaseCaches();
    },
    /** TASK-523 (plan Task 8): the camera's focus (`sim/focus.ts`); null: all microscopic. */
    setFocus: (bounds: Bounds | null) => loaded().setFocus(bounds),
    /** Traffic cells, phase 3: runs to `untilS` (opening at a later time) with no cell micro, then
     * turns the focus's cells micro; without cells, simply runs. `progress` hears the time every
     * simulated minute. */
    warmUp(untilS: number, progress?: (timeS: number) => void) {
      const run = loaded();
      run.holdCoarse(true);
      let nextS = run.time() + 60;
      while (run.time() + 1e-8 < untilS) {
        run.step(1);
        if (progress && run.time() + 1e-8 >= nextS) {
          progress(run.time());
          nextS += 60;
        }
      }
      run.holdCoarse(false);
    },
    /** TASK-523 (plan Task 8): the far field's queued cars, and the changes between lanes and
     * queues so far (null without a far field). */
    farFieldCounts: () => loaded().farFieldCounts(),
    cellCounts: () => loaded().cellCounts(),
    probe: () => loaded().probe(),
    get timeS() {
      return loaded().time();
    },
    step(n = 1) {
      loaded().step(n);
    },
    snapshot: (debug?: DebugRequest, options?: SnapshotOptions) =>
      loaded().snapshot(debug, options),
    metrics: () => loaded().metrics(),
    flightBoard: () => loaded().flightBoard(),
    setAirportWind: (wind: AirportWind) => loaded().setAirportWind(wind),
    inspect: (id) => loaded().inspect(id),
    waitingS: (id) => loaded().waitingS(id),
    inspectWalker: (id) => loaded().inspectWalker(id),
    inspectPerson: (id) => loaded().inspectPerson(id),
    signalTiming: () => loaded().signalTiming(),
    stateHash: () => loaded().stateHash(),
    buses: () => loaded().buses(),
    busRuns: () => loaded().busRuns(),
  } satisfies TrafficEngine & {
    buses(): BusRecord[];
    busRuns(): RunRecord[];
    flightBoard(): FlightBoard | null;
    setAirportWind(wind: AirportWind): void;
    releaseCaches(): void;
    setFocus(bounds: Bounds | null): void;
    warmUp(untilS: number, progress?: (timeS: number) => void): void;
    probe(): ReturnType<ReturnType<typeof createRun>['probe']>;
    cellCounts(): ReturnType<ReturnType<typeof createRun>['cellCounts']>;
    farFieldCounts(): {
      queued: number;
      handovers: number;
      farRoads: number;
      focusCells: number | null;
      drawnOverlaps: number;
      drawnTooClose: number;
      fullLanes: number;
      joinedFull: { forced: number; late: number };
      busiest: { x: number; y: number; queued: number } | null;
    } | null;
  };
}
