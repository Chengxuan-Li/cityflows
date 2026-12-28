import type { GeoReference } from '../geo/projection';
import type { Vec2 } from '../geo/vec2';
import type { Airport } from './airport';
import type { RailNetwork } from './rail';
import type { OperationsPlan } from './transit';

export type NodeId = string; // "n:12"
export type RoadId = string; // "r:12"
export type PlaceId = string; // "p:12"
export type ConnectorId = string; // "c:12"
export type LaneId = string; // derived: `${RoadId}#${laneIndex}`
export type MovementId = string; // derived: `${LaneId}>${LaneId}`
export type ParkingId = string; // "pk:12"
export type WalkNodeId = string; // "wn:12"
export type WalkLinkId = string; // "wl:12"
export type JunctionGroupId = string; // "jg:12"

export type RoadClass =
  'motorway' | 'trunk' | 'primary' | 'secondary' | 'tertiary' | 'residential' | 'service' | 'ramp';
export const vehicleClasses = ['car', 'van', 'truck', 'bus'] as const;

/** TASK-497: `Road.sideRoomM` records room up to this far from the centerline; this much means no
 * building that near on that side. */
export const SIDE_ROOM_CAP_M = 15;
export type VehicleClass = (typeof vehicleClasses)[number];
export type AccessValue = 'yes' | 'no' | 'destination' | 'delivery' | 'private';
export type Control = 'uncontrolled' | 'yield' | 'stop' | 'signal';
export type DrivingSide = 'right' | 'left';

export interface Provenance {
  source: 'osm' | 'authored' | 'generated';
  osmIds?: number[]; // way or node ids this entity came from
  inferred?: string[]; // attribute names that were defaulted, e.g. 'lanes', 'speedLimit'
}

export interface Node {
  id: NodeId;
  pos: Vec2;
  layer: number; // grade, from OSM `layer` (compiled as CNode.grade); connectivity is by shared ids
  control: Control;
  minorRoads: RoadId[]; // for yield/stop: incoming roads that must yield. Empty = by class.
  turnRules: TurnRule[];
  roundabout?: Roundabout;
  signal: SignalProgram | null; // required when control === 'signal'
  provenance: Provenance;
}

/**
 * TASK-131: nodes joined by short links (`ImportOptions.junctionGroupMaxM`) that are controlled
 * and drawn as one junction. Members keep their positions; inner roads stay real roads. A group
 * is signalised if and only if `signal` is not null: then every member has `control: 'signal'`
 * and `signal: null`, and the group's program runs at all members in lockstep. Members of a
 * group without signals keep their own control, minor roads and turn rules.
 */
export interface JunctionGroup {
  id: JunctionGroupId;
  nodes: NodeId[]; // two or more; a node is in at most one group
  innerRoads: RoadId[]; // directed roads with both ends in the group
  /** Green groups name an entry road (ending in the group, not inner) and an exit road
   * (starting in it, not inner); walk entries name a road end at any member's crossing. */
  signal: SignalProgram | null;
  provenance: Provenance;
}

export interface TurnRule {
  from: RoadId; // incoming road (road.to === node.id)
  to: RoadId; // outgoing road (road.from === node.id)
  fromLane?: number; // lane index on `from`; omitted = all lanes
  toLane?: number; // lane index on `to`; omitted = all lanes
  allowed: boolean;
  provenance: Provenance;
}

export interface SignalProgram {
  turnOnRed?: boolean; // curb-side turn after a full stop; omitted = false
  /** TASK-170: the run splits the phases' green time by the scenario's demand (architecture
   * section 5.4); the phases' `durationS` are then the split's total and the fallback. Omitted =
   * false: the phases run their own `durationS`. */
  demandSplit?: boolean;
  /** TASK-170: a phase ends early, after its minimum green, when no vehicle or walker waits or
   * arrives for it, and the controller skips to the next phase with demand. Omitted = false. */
  actuated?: boolean;
  offsetS: number;
  amberS: number; // follows every phase
  allRedS: number; // follows amber
  phases: {
    durationS: number;
    groups: { from: RoadId; to: RoadId }[]; // green groups
    /** TASK-111: the crossings with walk green, each named by a road end of its arm. Absent =
     * derived: an arm's crossing is green where no movement from the arm is (none in a phase
     * without vehicle groups). Walk groups without vehicle groups: an exclusive pedestrian phase. */
    walk?: { roadId: RoadId; end: 'start' | 'end' }[];
  }[];
}

export interface Lane {
  widthM: number;
  allowed: VehicleClass[];
}

export interface Road {
  id: RoadId;
  from: NodeId;
  to: NodeId;
  /** Grade, independent of endpoint grades; omitted = the lower endpoint grade. Compiled as
   * CRoad.grade, the level of its deck (TASK-175, architecture section 5). */
  layer?: number;
  centerline: Vec2[]; // >= 2 points; first equals nodes[from].pos, last equals nodes[to].pos
  lateralOffsetM: number; // lane block center relative to centerline; positive = right of travel
  lanes: Lane[]; // index 0 = leftmost in travel direction
  roadClass: RoadClass;
  speedLimitMps: number;
  access?: { all?: AccessValue } & Partial<Record<VehicleClass, AccessValue>>;
  name: string | null;
  streetGroupId: string | null; // groups the two directions of a simple two-way street
  /** The carriageways of one street, side by side: the two directions of a two-way street,
   * a divided pair, a dual carriageway (geometry rework). Absent means `streetGroupId`. */
  corridorId?: string | null;
  /** Pedestrian crossing overrides at the road's start and end node (TASK-091): only explicit
   * edits; an absent entry takes the default rule (architecture section 11). Decorative. */
  crossings?: { start?: boolean; end?: boolean };
  /** Sidewalks on each side of the travel direction, from OSM `sidewalk=*` (Phase 2 format,
   * TASK-110): `separate` means a mapped footway runs alongside. Absent = by road class. */
  sidewalk?: { left?: SidewalkValue; right?: SidewalkValue };
  /** TASK-497: on each side of the travel direction, how far across from the centerline the
   * ground is free of buildings: `[station, metres]` pairs, the station measured along the
   * centerline from `from`, read linearly between them; at least `SIDE_ROOM_CAP_M` where the
   * side has no building that near. Recorded by the importer, which knows the buildings; compile
   * keeps a lane gain's widening and the pavement beside it within it. Absent (or for a side) =
   * no limit, as before. */
  sideRoomM?: { left?: [number, number][]; right?: [number, number][] };
  provenance: Provenance;
}

export type SidewalkValue = 'yes' | 'no' | 'separate';

export type PlaceKind =
  | 'residential'
  | 'work'
  | 'retail'
  | 'school'
  | 'station'
  | 'airport'
  | 'parking'
  | 'gateway'
  | 'other';

export interface Connector {
  id: ConnectorId;
  roadId: RoadId;
  lane: number;
  positionM: number; // along the lane, within [0, lane length]
  direction: 'in' | 'out' | 'both'; // 'in' = vehicles arrive here, 'out' = vehicles depart here
  throughputPerMin: number; // max vehicles per minute through this connector
}

export interface PlaceEvent {
  id: string;
  name: string;
  startS: number; // seconds since midnight
  durationS: number;
  arrivals: number; // persons arriving during the event window
  departures: number; // persons leaving during the event window
}

export interface Place {
  station?: { platforms: string[]; entrances: WalkNodeId[] };
  id: PlaceId;
  kind: PlaceKind;
  name: string;
  shape: { kind: 'point'; pos: Vec2 } | { kind: 'polygon'; ring: Vec2[] };
  population: number; // residents (residential, gateway = external commuters)
  jobs: number; // workplaces (work, retail, school, station, airport, gateway)
  attraction: number; // relative weight for non-work visits
  capacity: number | null; // vehicles that can be inside at once; null = unlimited
  connectors: Connector[];
  profile: { arrivals: number[]; departures: number[] } | null; // 24 relative hourly weights
  events: PlaceEvent[];
  provenance: Provenance;
}

/** Phase 2 format (lead, 2026-11-08), used by TASK-102 to TASK-104 and TASK-112. A facility
 * where cars park: a garage in a building (cars vanish inside), a strip along one side of a
 * road, or a surface lot with aisles. Stall geometry is derived at compile, never saved. */
export type ParkingKind = 'garage' | 'roadside' | 'lot';
export type ParkingAccess = 'public' | 'private' | 'customers';
export type ParkingLayout = 'parallel' | 'angled' | 'perpendicular';

export interface ParkingFacility {
  id: ParkingId;
  kind: ParkingKind;
  name: string | null;
  capacity: number; // slots
  access: ParkingAccess; // private and customers belong to `placeId`
  placeId: PlaceId | null; // the place it serves (a building's garage, a shop's lot)
  /** Entries and exits on the road network (garage, lot). A roadside strip has none: cars
   * park from the curb lane of `strip.roadId`. */
  connectors: Connector[];
  shape: { kind: 'point'; pos: Vec2 } | { kind: 'polygon'; ring: Vec2[] } | null;
  strip?: {
    roadId: RoadId;
    side: 'left' | 'right'; // relative to the road's travel direction
    fromM: number; // along the road's centreline
    toM: number;
    layout: ParkingLayout;
    ring?: Vec2[]; // mapped street-side area; absent uses a generated band
  };
  aisles?: RoadId[]; // a lot's `parking_aisle` service roads
  entries?: NodeId[]; // lot nodes shared with a non-aisle road
  /** Source-proven street portals whose local path follows a particular directed aisle. */
  mappedPortals?: {
    connectorId: ConnectorId;
    nodeId: NodeId;
    aisleRoadId: RoadId;
    direction: 'in' | 'out';
  }[];
  exclusions?: Vec2[][]; // courtyards and building footprints beside bands/stalls, including with context off
  occupancyAtStart?: number; // share 0..1 of slots taken at the start of the day; absent = derived
  provenance: Provenance; // `inferred` marks facilities generated where OSM has none
}

/** Phase 2 format (lead, 2026-11-08), used by TASK-110 to TASK-112. Mapped pedestrian ways
 * only; sidewalks along streets and walk links over crossings are derived at compile. */
export type WalkKind = 'footway' | 'pedestrian' | 'path' | 'steps' | 'living_street' | 'crossing';
export type CrossingMarking = 'zebra' | 'lines' | 'none';
export type HandrailSide = 'left' | 'right' | 'center';

export interface WalkNode {
  id: WalkNodeId;
  pos: Vec2;
  layer: number;
  entrance?: { placeId: PlaceId | null }; // OSM `entrance=*`; null = not yet matched to a place
  provenance: Provenance;
}

export interface WalkLink {
  layer?: number; // way grade; endpoints may meet a different grade at an abutment
  id: WalkLinkId;
  from: WalkNodeId;
  to: WalkNodeId;
  line: Vec2[]; // >= 2 points; first and last equal the nodes' positions
  kind: WalkKind;
  /** TASK-257: a crossing's paint as OSM maps it (`crossingMarking` in the importer): zebra
   * stripes, two lines along its edges, or none. Absent = not stated: painted as before (zebra,
   * or a signalised crossing's lines near a signal). */
  marking?: CrossingMarking;
  /** TASK-275: a roof over the way as OSM maps it (`covered`, `bridge=covered`). Absent = not
   * stated: drawn open as before. */
  covered?: boolean;
  /** TASK-275: the handrails OSM maps on the way, left and right in the link's direction
   * (`handrail`, `handrail:left|right|center`); empty = none. Absent = not stated: railings as
   * before. */
  handrail?: HandrailSide[];
  widthM: number | null;
  provenance: Provenance;
}

export interface GeoSource {
  /** `generated` (TASK-461): OSM XML written by `src/citygen` and imported; no ODbL, no tiles. */
  kind: 'osm' | 'file' | 'generated';
  snapshotDate: string | null;
  attribution: string; // shown in UI and written to the manifest
  importerVersion: string;
  inferredCount: number;
  /** TASK-461: a generated city's generator version and options; absent for other kinds. */
  generator?: { version: number; options: GeneratedCityOptions };
}

/** TASK-461: what `src/citygen` makes a street plan from; the same options give the same plan. */
export interface GeneratedCityOptions {
  pattern: 'organic' | 'radial';
  seed: number;
  /** Blocks of about 150 m along each side of the square plan, or across the round one. */
  blocks: number;
  /** A river through the plan, crossed by bridges. */
  river?: boolean;
  /** Where the plan lies, giving theme, driving side and country by the importer's rules; `de`
   * if absent. */
  country?: 'de' | 'gb' | 'us';
  /** TASK-462: residents a hectare inside the rim street; 150 where absent. */
  density?: 80 | 150 | 250;
  /** TASK-466: an airport south of the street square (organic pattern only): runway length,
   * 1,200 to 2,800 m, and contact stands, 4 to 12. */
  airport?: { runwayM: number; stands: number };
}

/** TASK-570: the Model city's design themes for generated towns, one per morphology or preset
 * (docs/tasks/TASK-570.md), carried in OSM `building:architecture`. Ids that are not real OSM
 * values, so that no mapped building reads as one. */
export const buildingThemes = [
  'medieval',
  'haussmann',
  'eixample',
  'microdistrict',
  'hdb',
  'condo',
  'xiaoqu',
  'uk-terrace',
  'back-to-back',
  'uk-postwar',
  'us-grid',
  'sprawl',
  'tokyo',
  'machiya',
] as const;
export type BuildingTheme = (typeof buildingThemes)[number];

export type ContextArea = 'building' | 'water' | 'green' | 'landuse' | 'parking';
/** TASK-274: `elevator` is a `highway=elevator` node outside every building outline. Map
 * objects (2026-12-21, query version 17): `wind_turbine` (`power=generator` +
 * `generator:source=wind`); `structure` (a chimney, tower, mast, water tower, silo, tank, cooling
 * tower or crane, `sub` its kind); the supports of a power line (`power_tower`, `power_portal`,
 * `power_pole`), a substation mapped as a node (`power_substation`) and a transformer
 * (`power_transformer`); `landform` (`natural=peak|volcano|saddle|rock|stone`, `sub` the value). */
export type ContextPoint =
  | 'tree'
  | 'street_lamp'
  | 'elevator'
  | 'wind_turbine'
  | 'structure'
  | 'power_tower'
  | 'power_portal'
  | 'power_pole'
  | 'power_substation'
  | 'power_transformer'
  | 'landform';
/** Lines drawn as objects of their own rather than as ground (`groundLine`, render/style.ts):
 * `power_line` (its `line` is its supports in order, unsimplified), `monorail` (a guideway),
 * `weir`, `dam`, `lock_gate` (across the water), `landform` (`natural=cliff|ridge|arete`, a cliff
 * with its low side on the right of the way's direction). */
export type ContextLine =
  | 'rail'
  | 'tram'
  | 'waterway'
  | 'tree_row'
  | 'city_wall'
  | 'city_gate'
  | 'power_line'
  | 'monorail'
  | 'weir'
  | 'dam'
  | 'lock_gate'
  | 'landform';
export type RoofShape =
  | 'flat'
  | 'gabled'
  | 'hipped'
  | 'pyramidal'
  | 'skillion'
  | 'mansard'
  | 'gambrel'
  | 'half-hipped'
  | 'round'
  | 'dome'
  | 'onion';
/** TASK-579: a source of data other than the city's import (`geo.source`), as LiDAR, Overture or
 * an official building model (docs/decisions/2026-12-21-data-sources.md). */
export interface DataSource {
  name: string;
  licence: string;
  attribution: string;
  /** ISO date of the survey or release. */
  date?: string;
  /** TASK-593: how the source knows its values: `measured` (an instrument or survey), `mapped` (a
   * map or register says so), `observed` (a person or model read it from an image or a visit),
   * `estimated` (a rule computed it), `generated` (chosen so the object looks complete). */
  how?: SourceHow;
  /** TASK-593: the person, model or rule that produced the values; required where `how` is
   * `observed`. */
  by?: string;
}
export type SourceHow = 'measured' | 'mapped' | 'observed' | 'estimated' | 'generated';
/** TASK-579: the source of one field: a key of `City.sources`, and the confidence the source
 * gives, in [0, 1], where it gives one. */
export interface SourceRef {
  source: string;
  confidence?: number;
}
/** The fields of an area (or building part) and of a point that may come from another source.
 * TASK-593: `colour`, `material`, `roof.colour` and `roof.material`; `roof` then stands for the
 * roof's other fields (shape, height, levels, orientation, direction). */
export type AreaSourced =
  | 'rings'
  | 'sub'
  | 'heightM'
  | 'levels'
  | 'roof'
  | 'minHeightM'
  | 'colour'
  | 'material'
  | 'roof.colour'
  | 'roof.material';
export type PointSourced = 'pos' | 'sub' | 'heightM' | 'crownM';
/** TASK-593: a value another source gave for a field and that lost to the value the feature
 * carries. `source` is a key of `City.sources`, or `import` for the import's own value that a
 * source replaced. */
export interface OtherValue<V> {
  value: V;
  source: string;
  confidence?: number;
}
/** TASK-593: the losing values of an area (or building part), by field. A losing footprint is not
 * kept (`rings` has no entry): it would double the geometry. */
export interface AreaOthers {
  sub?: OtherValue<string>[];
  heightM?: OtherValue<number>[];
  levels?: OtherValue<number>[];
  roof?: OtherValue<NonNullable<ContextAreaFeature['roof']>>[];
  minHeightM?: OtherValue<number>[];
  colour?: OtherValue<string>[];
  material?: OtherValue<string>[];
  'roof.colour'?: OtherValue<string>[];
  'roof.material'?: OtherValue<string>[];
}
/** TASK-593: the losing values of a point; no entry for `pos`. */
export interface PointOthers {
  sub?: OtherValue<string>[];
  heightM?: OtherValue<number>[];
  crownM?: OtherValue<number>[];
}
export interface ContextAreaFeature {
  kind: 'area';
  class: ContextArea;
  rings: Vec2[][];
  /** The building, parking or water kind; for green and land use, the land cover's key
   * (src/importers/osm/land-cover.ts: `farmland`, `forest:needleleaved`, `golf:fairway`). */
  sub?: string;
  heightM?: number;
  levels?: number;
  roof?: {
    shape: RoofShape;
    heightM?: number;
    levels?: number;
    colour?: string;
    material?: string;
    orientation?: 'along' | 'across';
    directionDeg?: number;
  };
  colour?: string;
  material?: string;
  minHeightM?: number;
  /** TASK-579: the fields that came from another source; a field not listed is the import's. */
  sources?: Partial<Record<AreaSourced, SourceRef>>;
  /** TASK-593: the values that lost, by field. */
  others?: AreaOthers;
  /** TASK-593: the map object the feature was made from, as `<namespace>:<type>/<id>`
   * (`osm:way/288924186`; `osmRef`, src/importers/osm/ref.ts). Namespaces so far: `osm`, `gen` (a
   * generated town), `local` (an object without an uploaded id); the list is open. Its date is the
   * import's `geo.source.snapshotDate`. Absent on a feature made from no single object (the sea)
   * and in a file from before the field; no two building outlines of a city share one. An
   * object's seed is derived from it (`featureSeed`, src/geo/seed.ts). */
  ref?: string;
  /** TASK-201: a building's `building:part` areas (`sub` is the part's value). 3D draws these,
   * and (TASK-272) the outline's area no part covers when the outline is a body of its own rather
   * than a wrapper as tall as its tallest part; 2D draws the outline. Absent for a building without
   * parts. */
  parts?: BuildingPart[];
  /** TASK-570: a building's design theme, from `building:architecture` when its value is one of
   * `buildingThemes`; drawn only where the city's `context.themes` is `tagged`. */
  architecture?: BuildingTheme;
  /** A substation yard's highest voltage, kV (`class: 'landuse'`, `sub: 'substation'`). */
  voltageKv?: number;
}
export type BuildingPart = Omit<ContextAreaFeature, 'kind' | 'class' | 'parts' | 'architecture'>;
export type ContextFeature =
  | ContextAreaFeature
  | {
      kind: 'line';
      class: ContextLine;
      line: Vec2[];
      /** TASK-593: as on areas; the parts a boundary or a missing node cuts one way into share
       * it. */
      ref?: string;
      /** TASK-488, waterways: the `waterway` value (river, stream, canal); `hedge` for a tree row
       * that is a `barrier=hedge`. */
      sub?: string;
      /** TASK-509, waterways: the UNECE class (`CEMT`), the vessel height limit
       * (`maxheight:physical`, else `maxheight`) and `boat`, when tagged. */
      cemt?: string;
      maxheightM?: number;
      boat?: boolean;
      widthM?: number;
      layer?: number;
      spacingM?: number;
      /** TASK-273, walls and gate arches: the tagged `height`. */
      heightM?: number;
      /** TASK-273: a wall that carries a mapped footway on its top. */
      walkway?: true;
      /** TASK-273: a wall tagged `bridge`, spanning an opening (a road, a river) below its top;
       * a monorail tagged `bridge`. */
      bridge?: true;
      /** Power lines: the highest voltage (kV), conductors (`cables`, summed over a list),
       * `circuits`, and conductors to a bundle (`wires`: single 1 to sextuple 6). */
      voltageKv?: number;
      cables?: number;
      circuits?: number;
      bundle?: number;
      /** Landforms: the tagged `name` (a cliff, ridge or arete). */
      name?: string;
    }
  | {
      kind: 'point';
      class: ContextPoint;
      pos: Vec2;
      /** A tree's height; a wind turbine's hub height; a structure's or support's height; a
       * rock's or stone's height. */
      heightM?: number;
      /** A tree's crown diameter; a wind turbine's rotor diameter; a mapped outcrop's width. */
      crownM?: number;
      sub?: string;
      /** Structures: the base diameter (tag `diameter`, else the outline's), metres. */
      diameterM?: number;
      /** Power supports: `structure` (lattice, tubular, solid). */
      structure?: string;
      /** Landforms: the tagged `name`, and `ele` (metres above sea level) of a peak, volcano or
       * saddle. */
      name?: string;
      eleM?: number;
      /** TASK-579: as on areas. */
      sources?: Partial<Record<PointSourced, SourceRef>>;
      /** TASK-593: as on areas. */
      others?: PointOthers;
      ref?: string;
    };

export type MarkingThemeId = 'de' | 'us' | 'uk';

export interface City {
  rail?: RailNetwork;
  /** TASK-295: the airside of an imported or generated airport. */
  airport?: Airport;
  /** TASK-450: bus, tram and train service. Absent = none, and an empty plan is the same. */
  transit?: OperationsPlan;
  schemaVersion: 3;
  version: number; // bumps on every committed edit; caches key on it
  name: string;
  drivingSide: DrivingSide;
  country?: string; // ISO 3166-1 alpha-2, lowercase
  geo:
    | (GeoReference & {
        bbox: [number, number, number, number];
        /** TASK-198: a polygon import's boundary ring, [longitude, latitude] pairs, open (the
         * last point is not repeated). Absent for a bbox import. */
        boundary?: [number, number][];
        /** Display only (owner, 2026-12-11): the ground goes on past the boundary as a plain to
         * the horizon, with nothing on it. Absent: the ground ends at the boundary (or the bbox). */
        surroundings?: 'plain';
        source: GeoSource;
      })
    | null;
  nodes: Record<NodeId, Node>;
  roads: Record<RoadId, Road>;
  places: Record<PlaceId, Place>;
  markingTheme?: MarkingThemeId; // display only; absent = geography default
  /** `streetTrees: 'mapped'` (TASK-565): every street tree is in `features`, as in a generated
   * town; the renderer adds none of its own along the streets. `themes: 'tagged'` (TASK-570): the
   * Model city draws each building's `architecture` theme; a city without it draws none, whatever
   * its buildings carry. The Generation lab sets it on the towns it generates; no import does. */
  context?: { features: ContextFeature[]; streetTrees?: 'mapped'; themes?: 'tagged' };
  parking?: Record<ParkingId, ParkingFacility>; // Phase 2; absent = none
  walk?: { nodes: Record<WalkNodeId, WalkNode>; links: Record<WalkLinkId, WalkLink> };
  junctionGroups?: Record<JunctionGroupId, JunctionGroup>; // TASK-131; absent = none
  /** TASK-579: the sources other than the import that values in this city came from, by key;
   * every key a context feature's `sources` names. Absent = none. */
  sources?: Record<string, DataSource>;
  terrain?: {
    source: string;
    originM: Vec2;
    cellM: number;
    cols: number;
    rows: number;
    baseM: number;
    heights: string;
  };
  nextId: number; // single counter for all id kinds
}

/** An editable roundabout on its center node (TASK-049, TASK-059, TASK-389). The ring's lanes, the
 * entry and exit lanes of each arm and its crossing are those of the ring roads and legs. */
export interface Roundabout {
  radiusM: number;
  ringRoads: RoadId[];
  /** The junction it replaced; absent where none was stored, and removal gives priority to the
   * bigger road (class, then lanes) with yield on the minor arms. */
  restore?: Pick<Node, 'control' | 'signal' | 'minorRoads' | 'turnRules'>;
}
