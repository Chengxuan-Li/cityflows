import type { Vec2 } from '../geo/vec2';
import type { PlaceId, Provenance, RoadId } from './city';

// TASK-420, TASK-450: the operations plan, the canonical part of bus, tram and train service.
// Runs, blocks and the ledger are derived from it (`src/transit`) and never saved.

export type TransitStopId = string; // "sp:12"; "ts:12" is a tram stop of the rail network
export type LineId = string; // "ln:12"
export type PatternId = string; // "pt:12"
export type VehicleTypeId = string; // "vt:12"
export type DepotId = string; // "dp:12"

export const transitModes = ['bus', 'tram', 'sbahn', 'mainline'] as const;
export type TransitMode = (typeof transitModes)[number];

/** Times of service count from midnight and run past it: half past one in the night is 25.5 h. */
export const SERVICE_DAY_S = 30 * 3600;

/** The least headway of a window: a minute, the least the inspector sets (in whole minutes), and
 * below what a stop can serve. A day at it is 1,800 departures; a smaller one ran out of memory
 * listing them (TASK-480). */
export const MIN_HEADWAY_S = 60;

/** Why a bus stop of the source cannot be used: the reasons of the stop reader
 * (`importers/osm/bus-stops.ts`), and a road inside a junction group. */
export const unusedStopReasons = [
  'unnamed',
  'outside',
  'no_road',
  'no_bus_access',
  'wrong_side',
  'no_room',
  'cut_off',
  'junction_group',
] as const;
export type UnusedStopReason = (typeof unusedStopReasons)[number];

export interface TransitStopSpec {
  id: TransitStopId;
  name: string;
  at:
    | { kind: 'road'; roadId: RoadId; lane: number; positionM: number } // where a bus's front stands
    | { kind: 'tramStop'; id: string } // `rail.tramStops`
    | { kind: 'platform'; id: string } // `rail.platforms`
    | { kind: 'unused'; pos: Vec2; reason: UnusedStopReason }; // shown, never served
  /** A bus dwells in its lane unless there is a lay-by. `capacity` of a lay-by: the buses it
   * holds; absent = one for every 15 m, at least one. */
  bay: { kind: 'lane' } | { kind: 'layby'; lengthM: number; capacity?: number } | { kind: 'bulge' };
  /** Vehicles that may dwell in the lane, one behind the other; absent = one. */
  capacity?: number;
  /** Drivers let a bus out of its bay here (a lay-by or a layover bay), where the country's rule
   * says so; absent = yes. */
  letOut?: boolean;
  places?: PlaceId[]; // the places it serves by walking; absent = by distance
  shelter?: boolean;
  osmIds?: number[];
  provenance?: Provenance;
}

export interface ServiceWindow {
  fromS: number;
  toS: number; // exclusive
  headwayS: number;
}
export type Service =
  | { kind: 'headway'; windows: ServiceWindow[] } // ascending, without overlap
  | { kind: 'trips'; departS: number[] }; // ascending

/** How a vehicle gets from the last stop of a pattern to the first stop of the line's next one
 * (after the last pattern, the first). A pattern without one ends the vehicle's block. */
export type LineTurn =
  | { kind: 'sameStop' }
  | { kind: 'loop'; roads?: RoadId[] } // over streets; `roads` binds as `Pattern.path` does
  | { kind: 'gateway'; out: PlaceId; in: PlaceId }; // off the map and back on

export interface Pattern {
  id: PatternId;
  stops: { stop: TransitStopId; minDwellS?: number; timingPoint?: boolean }[];
  /** `roads`: binding, from the first stop's road to the last stop's. Absent: a bus line's way is
   * routed at compile. TASK-454: a rail line runs over `tracks` from the rail node `from`, a map
   * edge, to another or to buffers and back; without them no train drives it. */
  path?:
    | { kind: 'roads'; roads: RoadId[] }
    | { kind: 'rail'; over?: { from: string; tracks: string[] } };
  service: Service;
  turn?: LineTurn;
  /** The least wait after the last stop and the turn; absent = `blockDefaults.layoverS`. */
  layoverS?: number;
}

export interface Line {
  id: LineId;
  name: string;
  mode: TransitMode;
  color?: string;
  patterns: Pattern[]; // one per direction or variant
  vehicleType: VehicleTypeId;
  depot?: DepotId;
  provenance?: Provenance;
}

export interface VehicleType {
  id: VehicleTypeId;
  mode: TransitMode;
  lengthM: number;
  widthM: number;
  maxSpeedMps: number;
  accelMps2: number;
  brakeMps2: number;
  doors: number;
  seats: number;
  places: number; // seated and standing riders
  boardSPerPerson: number;
  alightSPerPerson: number;
  provenance?: Provenance;
}

export interface Depot {
  id: DepotId;
  at: { placeId: PlaceId } | { roadId: RoadId; lane: number; positionM: number };
  capacity: number | null; // vehicles; null = unlimited
  provenance?: Provenance;
}

export type Disruption =
  | { kind: 'cancelTrips'; line: LineId; fromS: number; toS: number }
  | { kind: 'closeStop'; stop: TransitStopId; fromS: number; toS: number }
  | { kind: 'blockTrack'; track: string; fromS: number; toS: number }
  | { kind: 'speedLimit'; line: LineId; factor: number; fromS: number; toS: number }
  /** TASK-489: the trains of a rail line due at the stop within the window stand `extraS` longer
   * there (stateful trains only). */
  | {
      kind: 'dwell';
      line: LineId;
      stop: TransitStopId;
      extraS: number;
      fromS: number;
      toS: number;
    };

export interface OperationsPlan {
  stops: Record<TransitStopId, TransitStopSpec>;
  lines: Record<LineId, Line>;
  vehicleTypes: Record<VehicleTypeId, VehicleType>;
  depots: Record<DepotId, Depot>;
  disruptions?: Disruption[];
  /** Where the plan as a whole came from; an element's `provenance` decides for the element. */
  source: 'generated' | 'authored' | 'imported';
}

export function isEmptyPlan(plan: OperationsPlan): boolean {
  return (
    ![plan.stops, plan.lines, plan.vehicleTypes, plan.depots].some(
      (record) => Object.keys(record).length > 0,
    ) && !plan.disruptions?.length
  );
}

/** The city without its plan if that is empty: an empty plan is the same as none. */
export function withoutEmptyPlan<T extends { transit?: OperationsPlan }>(city: T): T {
  if (!city.transit || !isEmptyPlan(city.transit)) return city;
  const next = { ...city };
  delete next.transit;
  return next;
}
