import type { CellsCalibration } from './cells';
import type { TrainStatus } from '../network/trains';
import type { CompiledCity } from '../network';
import type { DetailArea } from '../network/detail';
import type { Bounds } from './focus';
import type { DebugRequest, DebugSnapshot } from './debug-snapshot';
import type { Route } from '../routing';
import type {
  PlaceId,
  Person,
  Scenario,
  SimParams,
  TripMode,
  TripRequest,
  VehicleClass,
  VehiclePurpose,
} from '../schema';
import type { WalkerDetail, WalkerMetrics, WalkerSnapshot } from './walkers';
import type { PersonDetail, PersonMetrics } from './persons';
import type { RailSnapshot } from './rail-crossings';
import type { TransitMetrics, TransitSnapshot } from './transit';
import type { AircraftMetrics, AircraftPoseSnapshot, AirfieldSnapshot } from './aircraft';
import type { FlightOperationsMetrics } from './flight-operations';
import type { GroundVehicleMetrics, GroundVehiclePose } from './ground-vehicles';
import type { LedgerTotals } from '../transit/ledger';
export type {
  AircraftMetrics,
  AircraftPoseSnapshot,
  AircraftState,
  AirfieldSnapshot,
} from './aircraft';
export type { TransitMetrics, TransitSnapshot } from './transit';
export type { RailSnapshot } from './rail-crossings';
export { CROSSING_OPEN, CROSSING_WARNING, CROSSING_CLOSED } from './rail-crossings';
export type { PersonDetail, PersonMetrics, PersonLegDetail, PersonTripDetail } from './persons';

export type { WalkerDetail, WalkerMetrics, WalkerSnapshot } from './walkers';

export type VehicleState =
  'queued_origin' | 'driving' | 'queued_destination' | 'completed' | 'failed' | 'in_lot';
export type FailReason =
  | 'no_route'
  | 'no_walk_route'
  | 'unsupported_mode'
  | 'destination_unreachable'
  | 'stranded'
  | 'no_origin_connector'
  | 'no_destination_connector'
  | 'gridlocked'
  | 'no_parking';

export interface TrafficEngine {
  load(input: {
    compiled: CompiledCity;
    trips: TripRequest[];
    scenario: Scenario;
    params?: Partial<SimParams>;
    population?: Person[];
    /** TASK-452: drive the bus lines of the city's operations plan. Off by default. */
    busService?: boolean;
    /** TASK-523 (sim speed): with `farField: 'meso'`, the area the far field is measured from,
     * kept through patches; by default the city's walk detail, which follows the camera. A
     * headless run keeps the place's opening detail, so its results do not depend on the view. */
    farFieldFocus?: DetailArea;
    /** TASK-523 (plan Task 8): with `farField: 'meso'`, a far road's own discharge, vehicles a
     * second per lane, by road id (its busiest sustained flow in a micro run); a road's exit then
     * discharges at this or its movement class's rate, whichever is higher. */
    farFieldCapacity?: Record<string, number>;
    /** Traffic cells (phase 2): with `farField: 'cells'`, the place's fit of each cell's
     * travel-time factor (`cells.ts`); the generic curve without it. */
    cellsCalibration?: CellsCalibration;
  }): void;
  patch(compiled: CompiledCity): PatchResult;
  step(n?: number): void;
  readonly timeS: number;
  /** `debug` (TASK-400): add the debug views' sim state; it changes nothing in the run. */
  snapshot(debug?: DebugRequest, options?: SnapshotOptions): VehicleSnapshot;
  metrics(): Metrics;
  inspect(vehicleId: number): VehicleDetail | null;
  /** TASK-523: `inspect(vehicleId)?.waitingS ?? null`, without building the detail. */
  waitingS(vehicleId: number): number | null;
  /** TASK-111: a test pedestrian, by its snapshot id. */
  inspectWalker(walkerId: number): WalkerDetail | null;
  inspectPerson(personId: string): PersonDetail | null;
  /** TASK-170: the phase greens of each demand-split signal program as the run times it, by
   * junction group or node id. */
  signalTiming(): Record<string, number[]>;
  stateHash(): number;
}

/** TASK-523 (sim speed): what a snapshot may leave out. */
export interface SnapshotOptions {
  /** Only the road vehicles' arrays (the export recorder's view). */
  vehiclesOnly?: boolean;
  /** The parked cars' revision the caller already holds: they are left out while unchanged. */
  parkedRevision?: number;
  /** Traffic cells, Track 3: the view whose cell-tier records are drawn too, each at its progress
   * along its route (read only; none without it). */
  coarseView?: Bounds;
}

export interface PatchResult {
  version: number;
  relocated: number;
  stranded: number;
  rerouted: number;
}

export interface ParkedCarsSnapshot {
  revision?: number;
  occupied: Uint8Array;
  vclass: Uint8Array;
  id: Uint32Array;
  hues: Uint32Array;
}

export interface ParkingClaimsSnapshot {
  /** Dense trip order, -1 for no claim. Soft garages do not need claims. */
  facility: Int32Array;
  space: Int32Array;
  sinceS: Float64Array;
}

export interface VehicleSnapshot {
  /** TASK-400: present only when the snapshot request asked for it. */
  debug?: DebugSnapshot;
  rail?: RailSnapshot;
  /** TASK-174: vehicles in service with the person ids aboard, by train pose id. */
  transit?: { vehicles: TransitSnapshot['vehicles'] };
  /** TASK-298: aircraft on the airside and on approach or climb-out, where the city has one. */
  aircraft?: AircraftPoseSnapshot[];
  /** TASK-301: the runway ends in use and the stop bars switched off, for the airfield lights. */
  airfield?: AirfieldSnapshot;
  /** TASK-316: airside ground vehicles, where the airport has service lanes. */
  groundVehicles?: GroundVehiclePose[];
  /** >=0: authoritative parking pose; value is its reference lane for height/layer. */
  poseLane?: Int32Array;
  parkedCars?: ParkedCarsSnapshot;
  parkingOccupancy?: Uint32Array;
  parkingClaims?: ParkingClaimsSnapshot;
  timeS: number;
  count: number;
  id: Uint32Array;
  x: Float32Array;
  y: Float32Array;
  heading: Float32Array;
  speed: Float32Array;
  lateralM: Float32Array;
  lane: Int32Array;
  state: Uint8Array;
  vclass: Uint8Array;
  /** TASK-077: 1, or falling to 0 over the last `gridlock.fadeS` before a respawn. */
  fade: Float32Array;
  /** TASK-111: walkers on the way, present when the scenario has test pedestrians. */
  walkers?: WalkerSnapshot;
  /** TASK-170: the signals as the run drives them, present when the city has signals: each
   * node's phase (-1 without a signal) and stage (0 green, 1 amber, 2 all-red), the phase its
   * amber and all-red lead to (TASK-194: movements of both phases stay green through them), and
   * each walk link's walk light (0 red, 1 green, 2 dark: TASK-252, a crossing no phase serves). */
  signals?: SignalSnapshot;
}

export interface SignalSnapshot {
  phase: Int16Array;
  state: Uint8Array;
  next: Int16Array;
  walk: Uint8Array;
}

export interface Metrics {
  parking: {
    facilities: { id: string; occupied: number; capacity: number }[];
    parked: number;
    arrivals: number;
    /** Arrivals with a later car trip that parked without a usable departure. */
    parkedWithoutExit: number;
    meanSearchTimeS: number;
    failed: number;
    claims?: {
      active: number;
      entryRejections: number;
      simultaneousStripChoices: number;
      rejectedEntries: { facility: string; kind: string; space: number | null; count: number }[];
      stripHeld: {
        count: number;
        totalS: number;
        meanS: number;
        p50S: number;
        p90S: number;
        p95S: number;
        p99S: number;
        maxS: number;
        longest: { vehicleId: number; facility: string; space: number; heldS: number }[];
      };
    };
    motion?: {
      meanEntryToParkS: number;
      meanLotDriveS: number;
      meanLotLeaveS: number;
      stripManoeuvresPerHour: number;
      meanStallChoiceRank: number;
    };
    /** TASK-129: household cars parking at their home, how far from it, and every car that
     * parked beyond `homeParkingRadiusM` with its reason. */
    home?: {
      arrivals: number;
      medianM: number;
      p90M: number;
      maxM: number;
      beyondRadius: { tripId: string; facility: string; distanceM: number; reason: string }[];
    };
  };
  completedByClass: Record<VehicleClass, number>;
  timeS: number;
  trips: {
    pending: number;
    queuedOrigin: number;
    driving: number;
    queuedDestination: number;
    completed: number;
    failed: number;
  };
  failedByReason: Record<FailReason, number>;
  meanTravelTimeS: number;
  meanDelayS: number;
  roadSpeedRatio: Float32Array;
  stepsPerSecond: number;
  /** TASK-523 (sim speed): the far field's queued cars and hand-overs (the worker's metrics
   * only); null without one. */
  farField?: {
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
  /** Committed displacements clamped at occupied conflict-zone starts. */
  zoneStops: number;
  /** TASK-454: the stateful trains that have stood 1,800 s or more, outside the map included. */
  trainsStanding?: TrainStatus[];
  /** TASK-077: respawns over all trips. */
  respawns: number;
  /** TASK-111: present when the scenario has test pedestrians. */
  walkers?: WalkerMetrics;
  persons?: PersonMetrics;
  /** TASK-174: boardings and loads per line, waits, denied boardings; where stops are served. */
  transit?: TransitMetrics;
  /** TASK-298: where the city has an airport section. */
  aircraft?: AircraftMetrics;
  flights?: FlightOperationsMetrics;
  groundVehicles?: GroundVehicleMetrics;
  /** TASK-452: where the bus service is on. Buses are in no other count but the roads' speeds. */
  buses?: BusMetrics;
  /** Per loaded trip, in input order; materialized only when requested. */
  readonly tripOutcomes?: TripOutcome[];
}

export interface TripOutcome {
  parkingFacility: string | null;
  walkingDistanceM: number;
  parkingSearchTimeS: number;
  departedS: number | null;
  arrivedS: number | null;
  freeFlowS: number | null;
  failReason: FailReason | null;
  respawns: number;
  /** TASK-113: the mode the trip travelled in, after the mode choice. */
  mode: TripMode;
}

/** TASK-452: the buses of the operations plan, and its runs. */
export interface BusMetrics {
  buses: number; // blocks
  onRoad: number;
  ledger: LedgerTotals;
  cancelled: Record<string, number>; // runs by reason
  skipped: Record<string, number>; // calls by reason
  detours: Record<string, number>; // calls by reason
  /** Where and when the gridlock rule would have taken a bus (none is respawned), or one had waited
   * 900 s for a gap out of its bay. */
  blocked: { vehicle: number; block: string; timeS: number; segment: string }[];
}

/** TASK-452: what a bus does, by the plan's ids; null between its runs. */
export interface BusDetail {
  line: string;
  lineName: string;
  run: string | null;
  nextStop: string | null;
  delayS: number | null;
}

export interface VehicleDetail {
  bus?: BusDetail;
  parkingPhase?: 'drive_in' | 'park' | 'leave' | 'drive_out' | 'exit' | 'merge' | null;
  parkingSpace?: number | null;
  stallChoice?: { rank: number; scoreM: number; bestScoreM: number } | null;
  parkingFacility: string | null;
  walkingDistanceM: number;
  parkingSearchTimeS: number;
  vehicleClass: VehicleClass;
  purpose: VehiclePurpose;
  id: number;
  tripId: string;
  personId: string | null;
  originPlace: PlaceId;
  destinationPlace: PlaceId;
  state: VehicleState;
  lane: number;
  positionM: number;
  speedMps: number;
  route: Route | null;
  routeReason: 'initial' | 'missed_turn' | 'congestion' | 'edit' | 'respawn' | 'parking';
  waitingS: number;
  departedS: number | null;
  arrivedS: number | null;
  failReason: FailReason | null;
  respawns: number;
  /** Traffic cells (the debug overlay): its tier and cell and its trip against its schedule;
   * only with cells on, not for a bus. */
  cells?: VehicleCellDetail;
}

/** Traffic cells, debug overlay: what the Details panel shows of a car with cells on. Times are
 * simulated seconds. */
export interface VehicleCellDetail {
  /** 0 the lanes, 1 a queue, 2 a record of its cell. */
  tier: number;
  /** The cell it is in (its road's; -1 the corridor or none). */
  cell: number;
  /** As a record: when it came into the cell, its roads' free-flow time there and how much of it
   * it has gone, when it is due out (`due`: set by the cell's clock; else estimated at the cell's
   * g now), whether it waits at its exit, and its delay in the cell so far (time in it less the
   * free-flow time gone). */
  record: {
    enteredS: number;
    freeFlowS: number;
    goneS: number;
    dueS: number;
    due: boolean;
    waiting: boolean;
    delayS: number;
  } | null;
  /** Its trip: the scheduled departure and the actual one, the time since (to its arrival), the
   * free-flow time of its trip (the roads behind it and its route ahead) and its delay against
   * its schedule (the time since the scheduled departure less the free-flow time of the roads
   * behind it). Null before it departs. */
  schedule: {
    scheduledS: number;
    departedS: number;
    elapsedS: number;
    freeFlowS: number;
    delayS: number;
  } | null;
}
