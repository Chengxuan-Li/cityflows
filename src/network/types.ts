import type { DetailArea } from './detail';
import type Flatbush from 'flatbush';
import type { WalkGraph } from './walk';
import type { PackedNormals } from './walk-lines';
import type { RailGraph } from './rail';
import type { AirsideGraph } from './airside';
import type { Vec2 } from '../geo/vec2';
import type {
  Control,
  DrivingSide,
  NodeId,
  RoadId,
  LaneId,
  MovementId,
  PlaceId,
  ConnectorId,
  RoadClass,
  VehicleClass,
  AccessValue,
  PlaceKind,
  PlaceEvent,
  ParkingFacility,
  ParkingLayout,
  JunctionGroupId,
  Disruption,
  LineTurn,
  Service,
  TransitMode,
  TransitStopSpec,
  VehicleType,
} from '../schema';

export type CompileResult =
  | { ok: true; compiled: CompiledCity; diagnostics: Diagnostic[] } // warnings and notes
  | { ok: false; diagnostics: Diagnostic[] }; // contains errors

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  code: string; // architecture section 5.5
  message: string; // human readable, names the entities
  refs: string[]; // entity ids
}

export interface CompiledCity {
  rail?: RailGraph;
  /** TASK-298: the compiled airside, where the city has an airport section. */
  airside?: AirsideGraph;
  /** TASK-450: the compiled operations plan; absent without one, or with an empty one. */
  transit?: CTransit;
  walk: WalkGraph;
  version: number;
  drivingSide: DrivingSide;
  nodes: CNode[];
  roads: CRoad[];
  lanes: CLane[];
  movements: CMovement[];
  places: CPlace[];
  connectors: CConnector[];
  parking: CParking[];
  lots?: CLot[]; // TASK-104: surface lots and their generated stalls, when any
  parkingSpaces?: CParkingSpace[];
  strips?: CStrip[];
  /** TASK-131: the junction groups; absent (with `index.group`, `CNode.group` and `CRoad.group`)
   * in a city without groups, whose compiled result is unchanged. */
  groups?: CGroup[];
  index: {
    node: Map<NodeId, number>;
    road: Map<RoadId, number>;
    lane: Map<LaneId, number>;
    movement: Map<MovementId, number>;
    place: Map<PlaceId, number>;
    connector: Map<ConnectorId, number>;
    parking: Map<string, number>;
    group?: Map<JunctionGroupId, number>;
  };
  laneSpatial: Flatbush; // lane segments, for picking and snapping
  /** TASK-523: the cells the walk graph covers, in a place compiled by detail; absent (all of
   * it) otherwise. Trips beyond it walk by a coarse stand-in. */
  detail?: DetailArea;
  /** TASK-523: in a place compiled by detail, the lanes' normals, packed (`laneNormals`): their
   * own `normals` are left empty. */
  packedNormals?: PackedNormals;
}

export interface CParkingSpace {
  lotStall?: number;
  idx: number;
  parking: number;
  lane: number;
  positionM: number;
  position: Vec2;
  heading: number;
  widthM: number;
  lengthM: number;
  layout: ParkingLayout;
  connector: number;
  manoeuvre: boolean;
  /** TASK-152: a lot bay beside a vehicle-graph lane leaves into it here, like a kerbside space. */
  departure?: number;
}

export interface CStrip {
  id: string;
  road: number;
  side: 'left' | 'right';
  fromM: number;
  toM: number;
  widthM: number;
  layout: ParkingLayout;
  polygon: Vec2[];
  slots: number[];
}

export interface CStall {
  layout?: ParkingLayout;
  access?: Vec2;
  position: Vec2;
  heading: number;
  widthM: number;
  lengthM: number;
  aisleRoad: RoadId;
  positionM: number;
  corners: Vec2[];
}

export interface CLot {
  aislePaths?: Vec2[][];
  circulation?: LotCirculation;
  id: string;
  entries: NodeId[];
  aisles: RoadId[]; // the lot's `parking_aisle` roads (no default crossings)
  stalls: CStall[];
  stallCount: number;
}

/** Facility-local paths; mapped source aisles may be directed, inferred circulation is not.
 * These are never edges of the vehicle routing graph. */
export interface LotCirculation {
  nodes: Vec2[];
  edges: { from: number; to: number; lengthM: number; directed?: boolean }[];
  adjacency: number[][];
  stallNodes: number[];
  entries: {
    connector: number;
    direction?: 'in' | 'out';
    approach?: number[];
    node: number;
    distances: Float64Array;
    previous: Int32Array;
  }[];
  unreachable: number[];
}

export interface CNode {
  idx: number;
  id: NodeId;
  pos: Vec2;
  grade: number; // TASK-175: vertical level, the canonical `layer` (architecture section 5)
  radiusM: number;
  setbacks: number[]; // incident roads in compiled index order
  /** Closed junction polygon (TASK-083): the region between the road ends' cuts, the curb arcs
   * and every movement surface; empty at through and continuation nodes. */
  outline: Vec2[];
  control: Control;
  movements: number[];
  /** A member of a signalised group runs its derived program in lockstep with the others. */
  signal: CSignal | null;
  group?: number; // TASK-131: its junction group's idx, when a member
  /** TASK-269 (D4): a mini-roundabout (`MINI_ROUNDABOUT` on a `yield` node): every movement has
   * one priority, and of cars arriving together each gives way to the one on the side the
   * circulating traffic comes from (left in right-hand traffic, right in left-hand). */
  miniRoundabout?: true;
  /** TASK-432: a junction of a surface lot's own network, inside the lot (its aisles meeting each
   * other or its drive): no access sign or keep-clear legend, bays up to its corners. */
  lotInterior?: true;
}
/** TASK-131: one lane path through a junction group, entry road to exit road. */
export interface CChain {
  from: number; // entry road idx
  to: number; // exit road idx
  movements: number[]; // member-node movement idx in travel order
}
export interface CGroup {
  idx: number;
  id: JunctionGroupId;
  nodes: number[];
  innerRoads: number[];
  entries: number[]; // road idx ending at a member, not inner
  exits: number[]; // road idx starting at a member, not inner
  chains: CChain[];
  signalised: boolean;
}
export interface CRoad {
  access: AccessValue[]; // indexed by vehicleClasses
  zone: Int32Array; // per class; -1 outside destination/private zones
  idx: number;
  id: RoadId;
  from: number;
  to: number;
  lanes: number[];
  /** TASK-175: the road's vertical level (its deck), the canonical `layer`, else the lower of
   * its end nodes' grades; its ends meet their nodes' grades (`network/heights.ts`). */
  grade: number;
  roadClass: RoadClass;
  classRank: number;
  speedLimitMps: number;
  lengthM: number;
  streetGroupId: string | null;
  corridorId: string | null; // canonical corridorId, else streetGroupId
  surface: Vec2[]; /* polygon for rendering: left edge, then right edge reversed, in travel direction */
  /** TASK-082: the union of the surfaces of the road's corridor (its own when it has none),
   * cleaned by clipper2-ts; outer rings and holes. */
  corridorSurface: Vec2[][];
  /** TASK-082: the reference line the lanes are offset from, in travel direction, untrimmed;
   * shared (reversed) by the roads of a corridor drawn on one centerline. */
  reference: Vec2[];
  /** Station on `reference` of each vertex of the road's lane polylines and surface edges. */
  stations: Float64Array;
  startOffsetM: number; // change from canonical lateralOffsetM at a continuation
  endOffsetM: number;
  /** TASK-089: the lane block's shift to the right of travel from `lateralOffsetM`, by distance
   * along `reference` from the start (end) node every `SHIFT_STEP_M`, where the road converges
   * there with its other carriageway or continues one that does (`convergingShifts`); zero
   * beyond the last value, empty when none. */
  startShift: Float64Array;
  endShift: Float64Array;
  group?: number; // TASK-131: the group it is an inner road of, if any
  /** TASK-389: a ring road of an editable roundabout (`Node.roundabout.ringRoads`). */
  roundaboutRing?: true;
  /** TASK-432: a surface lot's aisle (`ParkingFacility.aisles`): its corners take
   * `LOT_CURB_RADIUS_M`. */
  lotAisle?: true;
}
export interface CLane {
  idx: number;
  id: LaneId;
  road: number;
  lane: number;
  grade: number; // TASK-175: its road's grade
  polyline: Vec2[];
  /** The road's reference normal at each polyline vertex: the lanes and edges of a road are
   * offsets along it (TASK-082), also where a converging shift curves them (TASK-089). */
  normals: Vec2[];
  cumulative: Float64Array;
  lengthM: number;
  stopM: number; // ungranted stop line; granted travel continues to lengthM
  /** TASK-471: `stopM` moved back from the lane's end, where a waiting car stood in another
   * road's lane or movement, to where it is clear (`populateStops`). */
  stopMoved?: true;
  widthM: number;
  taperStartM: number;
  taperEndM: number;
  /** TASK-440: how much narrower each side of a one-lane road is drawn at an end where the next
   * road is narrower (`narrowingEnd`), eased off over `overM`. */
  narrow?: { start?: { byM: number; overM: number }; end?: { byM: number; overM: number } };
  /** TASK-497: an added lane whose road's surface opens to it only `holdM` from the start, over
   * `overM` (`ContinuationEnd.late`): the paint parts it there from the lane beside it. The cars'
   * lane still parts from the start (`taperStartM`). */
  opensAt?: { holdM: number; overM: number };
  /** TASK-497: in the paint's view, the start of `taperStartM` over which the lane has no width. */
  taperHoldM?: number;
  allowed: VehicleClass[];
  speedLimitMps: number;
  left: number; // adjacent lane idx or -1
  right: number;
  out: number[]; // movement idx
  in: number[];
  connectors: number[]; // connector idx, sorted by positionM
}
export type Turn = 'through' | 'left' | 'right' | 'uturn' | 'merge' | 'diverge';
export interface CMovement {
  idx: number;
  id: MovementId;
  fromLane: number;
  toLane: number;
  node: number;
  turn: Turn;
  polyline: Vec2[];
  cumulative: Float64Array;
  lengthM: number;
  conflicts: number[];
  conflictZones: [startM: number, endM: number][]; // parallel to conflicts, along this movement
  priority: number;
  neverGreen: boolean;
  turnOnRed?: boolean;
}
export interface CSignal {
  /** TASK-170: `SignalProgram.demandSplit` and `actuated`, present only when true. */
  demandSplit?: true;
  actuated?: true;
  offsetS: number;
  amberS: number;
  allRedS: number;
  cycleS: number;
  /** `walk`: TASK-111, the signal crossing links (`CompiledCity.walk`) with walk green. */
  phases: { durationS: number; movements: number[]; walk: number[] }[];
}
export interface CConnector {
  parking?: number;
  idx: number;
  id: ConnectorId;
  place: number;
  lane: number;
  positionM: number;
  direction: 'in' | 'out' | 'both';
  throughputPerMin: number;
}
export interface CParking {
  spaces?: number[];
  idx: number;
  id: string;
  kind: ParkingFacility['kind'];
  name: string | null;
  capacity: number;
  access: ParkingFacility['access'];
  place: number;
  centroid: Vec2;
  connectorsIn: number[];
  connectorsOut: number[];
  occupancyAtStart: number | null;
  residents: number;
  source: ParkingFacility;
}
export interface CPlace {
  idx: number;
  id: PlaceId;
  kind: PlaceKind;
  centroid: Vec2;
  connectorsIn: number[];
  connectorsOut: number[];
  capacity: number | null;
  events: PlaceEvent[];
}

/** TASK-450: why a line of the operations plan is off; also the warning's code (section 5.5). */
export type TransitProblem =
  | 'transit_no_bus_lane'
  | 'transit_stop_off_lane'
  | 'transit_stop_inner_road'
  | 'transit_path_broken'
  | 'transit_few_stops'
  | 'transit_dwell_negative'
  | 'transit_window_outside_day'
  | 'transit_rail_service'
  | 'transit_depot_unreachable'
  | 'transit_missing_ref';

/** The compiled operations plan: plain data, every list in id order. */
export interface CTransit {
  stops: CTransitStop[];
  lines: CTransitLine[];
  /** The patterns of the lines that are on. */
  patterns: CPattern[];
  vehicleTypes: (VehicleType & { idx: number })[];
  depots: CDepot[];
  disruptions: Disruption[]; // those that name something of the city
  linesOff: number;
  index: {
    stop: Map<string, number>;
    line: Map<string, number>;
    pattern: Map<string, number>;
    vehicleType: Map<string, number>;
    depot: Map<string, number>;
  };
}
export interface CTransitStop {
  idx: number;
  id: string;
  name: string;
  kind: TransitStopSpec['at']['kind'];
  /** A road stop's lane, where a bus's front stands on it, the lane's edge at the kerb, and the
   * heading of travel; -1 and absent on any other stop, or where the plan's point is no good. */
  lane: number;
  positionM: number;
  pos?: Vec2;
  kerb?: Vec2;
  heading?: number;
  ref?: string; // a rail stop's tram stop or platform
  capacity: number; // vehicles dwelling in the lane
  bay: TransitStopSpec['bay']['kind'];
  bayCapacity: number; // vehicles in a lay-by; 0 without one
  letOut: boolean; // drivers let a bus out of its bay here
  places: number[];
}
export interface CTransitLine {
  idx: number;
  id: string;
  name: string;
  mode: TransitMode;
  vehicleType: number; // -1 if missing
  depot: number; // -1 without one
  patterns: number[]; // empty when off
  off: TransitProblem[]; // empty when the line is on
}
/** A bus's way between two stops, in free flow, its first and last road those of the stops. */
export interface CLeg {
  roads: number[];
  lengthM: number;
  driveS: number;
}
export interface CPattern {
  idx: number;
  id: string;
  line: number;
  stops: { stop: number; minDwellS: number; timingPoint: boolean }[];
  legs: CLeg[]; // a bus line's, between its stops; empty on rail, whose mover knows its tracks
  service: Service;
  /** To the first stop of the line's next pattern: no leg at the same stop or on rail, one around,
   * two over gateways (off the map and back on). */
  turn?: { kind: LineTurn['kind']; out?: number; in?: number; legs: CLeg[] };
  layoverS?: number;
}
export interface CDepot {
  idx: number;
  id: string;
  capacity: number | null;
  out: { lane: number; positionM: number }[]; // where vehicles leave it
  in: { lane: number; positionM: number }[]; // and come back
}
