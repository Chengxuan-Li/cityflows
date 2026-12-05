import type { Vec2 } from '../geo/vec2';
import type {
  Connector,
  Node,
  NodeId,
  Road,
  RoadId,
  Place,
  PlaceId,
  TurnRule,
  Lane,
  RoadClass,
  Control,
  SignalProgram,
  City,
  ParkingFacility,
  ParkingId,
  ParkingAccess,
  ParkingLayout,
  JunctionGroup,
  JunctionGroupId,
} from './city';
import type { AircraftCode } from './aircraft';
import type {
  Depot,
  DepotId,
  Disruption,
  Line,
  LineId,
  OperationsPlan,
  Pattern,
  PatternId,
  Service,
  TransitStopId,
  TransitStopSpec,
  VehicleType,
  VehicleTypeId,
} from './transit';
import type {
  AirsideEdge,
  AirsideNode,
  HoldingPosition,
  RoadCrossing,
  Runway,
  RunwayOperations,
  Stand,
  StandKind,
} from './airport';

type RoundaboutTarget =
  { nodeId: NodeId; ringRoadId?: undefined } | { nodeId?: undefined; ringRoadId: RoadId };

/** TASK-305: a taxiway vertex: an airside node, a point on an edge (split there), or free. */
export type AirsideVertex = { node: string } | { edge: string; atM: number } | { pos: Vec2 };

/** An element as a command gives it: the editor allocates its id, and what a person makes is
 * authored. */
type Given<T> = Omit<T, 'id' | 'provenance'>;

export type Command =
  | { kind: 'setMarkingTheme'; theme: NonNullable<City['markingTheme']> }
  | { kind: 'restoreCity'; city: City }
  | {
      kind: 'setParkingAttributes';
      parkingId: ParkingId;
      capacity?: number;
      access?: ParkingAccess;
      source?: ParkingFacility;
    }
  | { kind: 'setRoadLanes'; roadId: RoadId; lanes: Lane[] }
  | {
      kind: 'setRoadParking';
      roadId: RoadId;
      side: 'left' | 'right';
      layout: ParkingLayout | null;
      access?: ParkingAccess;
    }
  | { kind: 'setRoadAccess'; roadId: RoadId; access: Road['access'] | null }
  | {
      kind: 'setRoadAttributes';
      roadId: RoadId;
      speedLimitMps?: number;
      roadClass?: RoadClass;
      name?: string | null;
    }
  | { kind: 'setStreetDirection'; streetGroupId: string; direction: 'both' | RoadId } // RoadId = keep only this direction
  | { kind: 'reverseRoad'; roadId: RoadId }
  | { kind: 'setCrossing'; roadId: RoadId; end: 'start' | 'end'; crossing: boolean | null } // null = default
  | { kind: 'setTurnRule'; nodeId: NodeId; rule: TurnRule } // replaces an equal-key rule
  | { kind: 'clearTurnRule'; nodeId: NodeId; rule: Omit<TurnRule, 'allowed' | 'provenance'> }
  | {
      kind: 'setControl';
      nodeId: NodeId;
      control: Control;
      signal?: SignalProgram;
      minorRoads?: RoadId[];
    }
  | { kind: 'setSignal'; nodeId: NodeId; signal: SignalProgram }
  // TASK-131: the owner's case-by-case tools for junction groups.
  | { kind: 'joinJunctions'; nodeIds: [NodeId, NodeId] }
  | { kind: 'leaveJunctionGroup'; nodeId: NodeId }
  | { kind: 'addRoad'; road: Omit<Road, 'id'>; newNodes: Omit<Node, 'id'>[] } // Gate 2
  | { kind: 'deleteRoad'; roadId: RoadId } // Gate 2
  | { kind: 'splitRoad'; roadId: RoadId; atM: number } // Gate 2
  | { kind: 'mergeRoads'; roadId: RoadId; otherRoadId: RoadId }
  | { kind: 'addRamp'; from: { roadId: RoadId; atM: number }; to: { roadId: RoadId; atM: number } }
  | { kind: 'removeRamp'; roadId: RoadId }
  | { kind: 'addRoundabout'; nodeId: NodeId; radiusM: number }
  // TASK-389: a roundabout by its center, or by a road of its ring: an imported ring is adopted
  // (given a center node) by its first edit. Each field given changes the roundabout; `arm.roadId`
  // is one of the arm's legs.
  | ({ kind: 'removeRoundabout' } & RoundaboutTarget)
  // TASK-395: a mini-roundabout at a junction (the node flag of TASK-269), or in place of a ring.
  // `removeRoundabout` on a mini-roundabout's node takes it out; `addRoundabout` there converts
  // it to a ring.
  | ({ kind: 'addMiniRoundabout' } & RoundaboutTarget)
  | ({
      kind: 'editRoundabout';
      radiusM?: number;
      pos?: Vec2;
      ringLanes?: number;
      arm?: { roadId: RoadId; entryLanes?: number; exitLanes?: number; crossing?: boolean };
    } & RoundaboutTarget)
  | { kind: 'moveNode'; nodeId: NodeId; pos: Vec2 } // Gate 2
  | { kind: 'addPlace'; place: Omit<Place, 'id'> }
  | { kind: 'updatePlace'; placeId: PlaceId; patch: Partial<Omit<Place, 'id' | 'connectors'>> }
  | { kind: 'setConnectors'; placeId: PlaceId; connectors: Connector[] }
  | { kind: 'deletePlace'; placeId: PlaceId }
  // TASK-305: the airside. `maxCode` 'rule' (or absent on an add) derives the code by TASK-295's
  // import rules; a code or null sets it.
  | {
      kind: 'addStand';
      pos: Vec2;
      standKind: StandKind;
      ref?: string;
      maxCode?: AircraftCode | null | 'rule';
    }
  | { kind: 'moveStand'; standId: string; pos: Vec2 }
  | {
      kind: 'setStand';
      standId: string;
      standKind?: StandKind;
      ref?: string | null;
      maxCode?: AircraftCode | null | 'rule';
    }
  | { kind: 'deleteStand'; standId: string }
  | {
      kind: 'addTaxiway';
      edgeKind: 'taxiway' | 'taxilane';
      vertices: AirsideVertex[];
      ref?: string;
      widthM?: number;
      maxCode?: AircraftCode | null | 'rule';
    }
  | { kind: 'splitTaxiway'; edgeId: string; atM: number }
  | {
      kind: 'setTaxiway';
      edgeId: string;
      edgeKind?: 'taxiway' | 'taxilane';
      ref?: string | null;
      widthM?: number | null; // null = the code's width
      maxCode?: AircraftCode | null | 'rule';
    }
  | { kind: 'deleteTaxiway'; edgeId: string }
  | { kind: 'addHold'; edgeId: string; atM: number; runway?: string | null; ref?: string }
  | { kind: 'moveHold'; holdId: string; edgeId: string; atM: number }
  | { kind: 'setHold'; holdId: string; runway?: string | null; ref?: string | null }
  | { kind: 'deleteHold'; holdId: string }
  | { kind: 'setRunwayOperations'; operations: RunwayOperations | null }
  // TASK-456: the operations plan. `null` clears an optional field; a command without the id of
  // its depot, vehicle type, pattern or disruption adds one.
  | { kind: 'addStop'; stop: Given<TransitStopSpec> }
  | { kind: 'moveStop'; stopId: TransitStopId; at: TransitStopSpec['at'] }
  | {
      kind: 'setStop';
      stopId: TransitStopId;
      name?: string;
      bay?: TransitStopSpec['bay'];
      capacity?: number | null;
      places?: PlaceId[] | null;
      shelter?: boolean | null;
    }
  | { kind: 'deleteStop'; stopId: TransitStopId }
  | { kind: 'addLine'; line: Given<Omit<Line, 'patterns'>> & { patterns: Omit<Pattern, 'id'>[] } }
  | {
      kind: 'setLine';
      lineId: LineId;
      name?: string;
      mode?: Line['mode'];
      color?: string | null;
      vehicleType?: VehicleTypeId;
      depot?: DepotId | null;
    }
  | {
      kind: 'setPattern';
      lineId: LineId;
      patternId?: PatternId;
      pattern: Omit<Pattern, 'id'> | null; // null removes it
    }
  | { kind: 'setService'; lineId: LineId; patternId: PatternId; service: Service }
  | { kind: 'deleteLine'; lineId: LineId }
  | { kind: 'setDepot'; depotId?: DepotId; depot: Given<Depot> }
  | { kind: 'deleteDepot'; depotId: DepotId }
  | { kind: 'setVehicleType'; vehicleTypeId?: VehicleTypeId; vehicleType: Given<VehicleType> }
  | { kind: 'setDisruption'; index?: number; disruption: Disruption | null } // null removes it
  // TASK-453: what a generator made of this city (`transit/generate.ts`).
  | { kind: 'setTransit'; transit: TransitPatch; nextId: number }
  | { kind: 'batch'; label: string; commands: Command[] }; // Gate 2

/** TASK-305: an airport edit: its records set and removed, and the whole of the smaller parts. */
export interface AirportPatch {
  set: {
    nodes?: Record<string, AirsideNode>;
    edges?: Record<string, AirsideEdge>;
    runways?: Record<string, Runway>;
    holdingPositions?: Record<string, HoldingPosition>;
    stands?: Record<string, Stand>;
  };
  remove: {
    nodes?: string[];
    edges?: string[];
    runways?: string[];
    holdingPositions?: string[];
    stands?: string[];
  };
  roadCrossings?: RoadCrossing[];
  runwayOperations?: RunwayOperations | null; // null = none
}

/** TASK-456: an edit of the operations plan: its records set and removed, and the whole of the
 * smaller parts. On a city without a plan it makes one. */
export interface TransitPatch {
  set: {
    stops?: Record<TransitStopId, TransitStopSpec>;
    lines?: Record<LineId, Line>;
    vehicleTypes?: Record<VehicleTypeId, VehicleType>;
    depots?: Record<DepotId, Depot>;
  };
  remove: {
    stops?: TransitStopId[];
    lines?: LineId[];
    vehicleTypes?: VehicleTypeId[];
    depots?: DepotId[];
  };
  disruptions?: Disruption[] | null; // null = none
  source?: OperationsPlan['source'];
}

export interface Patch {
  markingTheme?: City['markingTheme'] | null;
  metadata?: Pick<City, 'name' | 'drivingSide' | 'geo'>;
  set: {
    nodes?: Record<NodeId, Node>;
    roads?: Record<RoadId, Road>;
    places?: Record<PlaceId, Place>;
    parking?: Record<ParkingId, ParkingFacility>;
    junctionGroups?: Record<JunctionGroupId, JunctionGroup>;
  };
  remove: {
    nodes?: NodeId[];
    roads?: RoadId[];
    places?: PlaceId[];
    parking?: ParkingId[];
    junctionGroups?: JunctionGroupId[];
  };
  airport?: AirportPatch;
  transit?: TransitPatch | null; // TASK-456; null = the city has no plan
  nextId?: number;
}

export interface HistoryEntry {
  label: string;
  patch: Patch;
  inverse: Patch;
  version: number;
}
