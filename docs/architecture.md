# CityFlows architecture and contracts

Status: approved by the owner on 2026-11-03, including the adjustments recorded in section 1.
Sections 3 to 12 are the frozen contracts for Gate 1 and Gate 2 tasks. A task that needs a
contract change stops and reports to the lead; the change lands as a PR that updates this file
and the affected code together.

The product brief is `docs/20261103_browser_city_traffic_game_agent_handoff.md`. Its
requirements R1 to R8 and tests T01 to T18 are binding and referenced below by ID.

## 1. Decisions

| # | Decision | Choice | Rejected and why |
|---|---|---|---|
| 1 | Engine foundation | Original TypeScript headless core in a Web Worker, behind the interfaces in this doc. Selective reuse: TRIZHAX (MIT) is mined for IDM/MOBIL and signal logic after TASK-000's audit; CityFlow's roadnet and osm2streets are schema and geometry references. | Forking TRIZHAX: single-commit project, no undo, no project format, graph model would need retrofitting. Native backend now: doubles the stack; the brief says to do this only when a browser benchmark forces it. |
| 2 | Renderer | PixiJS 8 drawing the world in local meters, optional raster tile backdrop aligned by one affine. MapLibre only inside the import wizard for choosing a bounding box. | MapLibre + deck.gl: custom WebGL layers in Mercator space, Terra Draw for editing, heaviest dependency in the app. Canvas 2D: hits a wall around a few thousand vehicles; rewrite later. |
| 3 | Repository shape | One Vite package; modules under `src/` with the ESLint layer rule. | pnpm workspace with ten packages: config overhead with no current benefit. |
| 4 | License | GPL-2.0-or-later (relicensed from GPL-3.0-or-later, 2026-11-22). Permissive and GPL-compatible sources may be adapted with a `NOTICE` entry. PolyForm Noncommercial sources are study-only. | MIT: would forbid adapting traffic-simulation.de (GPL). |
| 5 | OSM data access | Bundled attributed fixtures, upload of `.osm` XML or GeoJSON, and small-bbox Overpass queries with an IndexedDB cache and a swappable endpoint. No PBF parsing in the browser. | Upload only: the "pick a city" step becomes a chore. Local import service: not needed for first-release map sizes. |
| 6 | Workflow | GitHub remote, branch per task, PR, GitHub Actions CI, lead review of semantic compatibility. | Local-only merging. |
| 7 | Upstream audit | Bounded, read-only, parallel to scaffolding (TASK-000). | Full Gate 0 with running every reference first: days of agent time before product code. |
| 8 | Road geometry | Every directed carriageway owns its centerline. `streetGroupId` optionally groups the two directions of a simple street for editing; `corridorId` (geometry rework, owner 2026-11-06) groups every carriageway of one street, including divided pairs and dual carriageways, for geometry. | Two directions sharing one centerline: cannot represent divided highways, medians, ramps or real OSM geometry. |
| 9 | Movements | Lane-to-lane movements are generated at compile time from connectivity and lane rules; the canonical model stores only explicit allow/ban overrides. Structural errors block commits; connectivity problems are warnings that do not. | Every movement as a canonical entity: edits to lane counts would orphan thousands of records. |
| 10 | Routing | Road-level search, then lane resolution with a feasibility check from the vehicle's current lane. Lane-level search is the fallback. A vehicle never teleports or takes an illegal movement; an infeasible plan becomes a legal movement plus a reroute with a reason code. Owner-approved exception (TASK-077): a car stuck at the head of a jam for `gridlock.respawnS` leaves the road and its trip starts again from its origin; it is never moved along the road. | Road-level only: vehicles stuck in the wrong lane at a turn. |
| 11 | Persistence | The canonical `City` snapshot is the authoritative saved state. Editor history is optional, separately versioned, and droppable. Migrations operate on snapshots. | Replaying a patch log on load: couples saved files to editor code history. |
| 12 | Intersections | Vehicles explicitly occupy movement paths; entry needs free space on the exit lane; conflicts are resolved by deterministic arbitration each step; signals are conservative (enter on green with space). Permissive turns and finer gap acceptance come later. | Implicit intersections: gridlock and phantom collisions. |
| 13 | Edits during a run | Release 1 required a paused run and a restart (T17). TASK-051: a committed edit is patched into the running engine (section 8, live edits): the compiled city is swapped, vehicles are remapped by id or by position, and only vehicles whose remaining route touches a changed element reroute, staggered over the reroute interval. Edits that change demand (place kind, population, jobs, places added or removed) or trip scheduling (a place's profile, events or attraction) still need a restart, which regenerates the population only in the first case. | Live topology edits without remapping: invalid vehicle references. |
| 14 | Demand | Persistent person-level home and work assignments with activity schedules, saved with the project. | Random origin-destination trips: no recognizable rush. |
| 15 | Not in release 1 | Desktop wrapper, transit vehicle operations, PBF import. A 3D view joined on 2026-11-07 as a viewer (TASK-098); editing stays 2D. | |

## 2. Modules and data flow

```
                UI (React, Zustand)          src/ui
                   |            \
            Editor commands      Run control, inspect
                   |                    |
            src/editor  -->  City  -->  src/network.compile  -->  CompiledCity
                                 \                                   |
                           src/project                 +-------------+-------------+
                        (save / open / ZIP)            |             |             |
                                                 src/routing    src/demand      src/sim
                                                       \             |            /
                                                        +---- src/host (Worker) --+
                                                                     |
                                                        VehicleSnapshot, Metrics
                                                                     |
                                                               src/render (Pixi)
```

`src/importers` produces a `City` from OSM or GeoJSON. `src/fixtures` produces synthetic
cities. Both go through the same compile and validation as hand edits. The layer rule in
`AGENTS.md` is enforced by ESLint.

Deployment (TASK-067, TASK-528): the app is a static site on one GitHub Pages site with two
builds. The site root is the public site, built from the newest `release-*` tag; `/preview/` is the
head of `main`, marked `noindex`. CI redeploys both after every push to `main` (docs-only pushes
excepted), so the preview follows `main` while the root changes only when the owner runs the
Release workflow, which tags a commit CI passed (`.github/workflows/pages.yml`, `release.yml`).
Each build sets `CITYFLOWS_BASE_PATH` to its path and `VITE_CITYFLOWS_CHANNEL` to `public` or
`preview`; both share one origin, and so one `localStorage` and IndexedDB. Pull requests build but
do not publish. Test hooks stay out of the production build (`MODE` is neither `development` nor
`test`). The raster tile URL and the Overpass endpoint come from build-time variables
(`VITE_TILE_URL`, `VITE_OVERPASS_URL`) defaulting to today's values, so a public deploy can
point at a provider whose usage policy fits; OpenStreetMap attribution is shown wherever
tiles or imported data are.

## 3. Coordinate frame and extent

Internal coordinates are meters in a local frame: Web Mercator scaled by `cos(lat0)` around
the project origin, x east, y south (screen orientation). `src/geo/projection.ts` implements
it. Headings are `atan2(dy, dx)`; because y points south, a positive heading change is a
clockwise turn as seen on screen, which is a right turn for the driver.

- A `City` without geography (synthetic worlds) has `geo: null` and uses origin (0, 0).
- A `City` with geography records `geo.origin`, `geo.scale`, `geo.bbox` and the import source.
  Project files carry this so coordinates are reproducible without the original OSM data.
- Scale error grows with distance from the origin latitude: roughly `d * tan(lat0) / R`. The
  frame is valid for cities up to 50 km from the origin at latitudes up to 60 degrees (error
  under 1.4 percent). The browser importer caps a bounding box at 25 km by 25 km and 50 km
  squared of area; larger areas need the bulk path, which is not in release 1. The bundled-place
  builders' `ImportOptions.bulk` (2026-12-11, Lübeck and surroundings) lifts the area cap, and
  since 2026-12-21 (Stage 1, a z10 shard of about 25 km with its import margin) raises the side
  cap to 40 km, well inside the frame's 50 km from its origin. The browser importer is unchanged.
  `ImportOptions.origin` (bulk path only, 2026-12-21) puts the frame's origin at a given point in
  place of the box's centre, so that every shard of a tiled region shares one frame (the large
  regions plan's pilot A2: lon 8.68, lat 50.11). The scale error depends on latitude alone: A2's
  49.61 to 50.51 degrees gives at most about 1 percent at its south and north edges.
- Raster tiles (Gate 2) are placed with the affine `local = (merc - merc0) * scale`.
- TASK-105 terrain uses the same local frame: `originM` is the north-west cell centre,
  rows grow south and columns east. Elevations are metres above the source datum, stored
  as little-endian Int16 decimetres relative to `baseM`; they never modify planar coordinates.

## 4. Canonical model: `City`

Lives in `src/schema`. Serialized as JSON, validated with Zod at every boundary (project open,
import, fixtures in tests). This is what the editor edits and the project file stores.

```ts
type NodeId = string;      // "n:12"
type RoadId = string;      // "r:12"
type PlaceId = string;     // "p:12"
type ConnectorId = string; // "c:12"
type LaneId = string;      // derived: `${RoadId}#${laneIndex}`
type MovementId = string;  // derived: `${LaneId}>${LaneId}`

type RoadClass = 'motorway' | 'trunk' | 'primary' | 'secondary' | 'tertiary'
  | 'residential' | 'service' | 'ramp';
type VehicleClass = 'car' | 'van' | 'truck' | 'bus';
type AccessValue = 'yes' | 'no' | 'destination' | 'delivery' | 'private';
type Control = 'uncontrolled' | 'yield' | 'stop' | 'signal';
type DrivingSide = 'right' | 'left';

interface Provenance {
  source: 'osm' | 'authored' | 'generated';
  osmIds?: number[];       // way or node ids this entity came from
  inferred?: string[];     // attribute names that were defaulted, e.g. 'lanes', 'speedLimit'
}

interface Node {
  id: NodeId;
  pos: Vec2;
  layer: number;           // grade, from OSM `layer` (TASK-175: compiled as CNode.grade); connectivity is by shared ids
  control: Control;
  minorRoads: RoadId[];    // for yield/stop: incoming roads that must yield. Empty = by class.
  turnRules: TurnRule[];
  roundabout?: Roundabout; // authored ring restoration, see section 6
  signal: SignalProgram | null;   // required when control === 'signal'
  provenance: Provenance;
}

interface Roundabout {      // TASK-059, TASK-389
  radiusM: number; ringRoads: RoadId[];
  restore?: Pick<Node, 'control' | 'signal' | 'minorRoads' | 'turnRules'>; // the junction it replaced
}

interface TurnRule {
  from: RoadId;            // incoming road (road.to === node.id)
  to: RoadId;              // outgoing road (road.from === node.id)
  fromLane?: number;       // lane index on `from`; omitted = all lanes
  toLane?: number;         // lane index on `to`; omitted = all lanes
  allowed: boolean;
  provenance: Provenance;
}

interface SignalProgram {
  turnOnRed?: boolean;     // omitted = false, curb-side turn after stopping
  demandSplit?: boolean;   // TASK-170: omitted = false; the run splits the green by demand
  actuated?: boolean;      // TASK-170: omitted = false; greens end early without demand
  offsetS: number;
  amberS: number;          // follows every phase
  allRedS: number;         // follows amber
  phases: { durationS: number; groups: { from: RoadId; to: RoadId }[];     // green groups
            walk?: { roadId: RoadId; end: 'start' | 'end' }[] }[];          // TASK-111
}

interface JunctionGroup {  // TASK-131, id "jg:<int>"
  id: JunctionGroupId;
  nodes: NodeId[];         // two or more; a node is in at most one group
  innerRoads: RoadId[];    // directed roads with both ends in the group
  signal: SignalProgram | null; // the group's one program; null = no signals
  provenance: Provenance;
}

interface Lane {
  widthM: number;
  allowed: VehicleClass[];
}

interface Road {
  id: RoadId;
  from: NodeId;
  to: NodeId;
  layer?: number;          // grade (TASK-175: CRoad.grade); omitted uses the lower endpoint grade
  centerline: Vec2[];      // >= 2 points; first equals nodes[from].pos, last equals nodes[to].pos
  lateralOffsetM: number;  // lane block center relative to centerline; positive = right of travel
  lanes: Lane[];           // index 0 = leftmost in travel direction
  roadClass: RoadClass;
  speedLimitMps: number;
  access?: { all?: AccessValue } & Partial<Record<VehicleClass, AccessValue>>;
  name: string | null;
  streetGroupId: string | null;  // groups the two directions of a simple two-way street
  corridorId?: string | null;    // carriageways of one street side by side; absent = streetGroupId
  crossings?: { start?: boolean; end?: boolean }; // TASK-091: crossing overrides; absent = default
  sidewalk?: { left?: 'yes' | 'no' | 'separate'; right?: 'yes' | 'no' | 'separate' }; // Phase 2
  provenance: Provenance;
}

type PlaceKind = 'residential' | 'work' | 'retail' | 'school' | 'station' | 'airport'
  | 'parking' | 'gateway' | 'other';

interface Connector {
  id: ConnectorId;
  roadId: RoadId;
  lane: number;
  positionM: number;       // along the lane, within [0, lane length]
  direction: 'in' | 'out' | 'both';   // 'in' = vehicles arrive here, 'out' = vehicles depart here
  throughputPerMin: number;           // max vehicles per minute through this connector
}

interface PlaceEvent {
  id: string;
  name: string;
  startS: number;          // seconds since midnight
  durationS: number;
  arrivals: number;        // persons arriving during the event window
  departures: number;      // persons leaving during the event window
}

interface Place {
  station?: { platforms: string[]; entrances: WalkNodeId[] }; // TASK-126
  id: PlaceId;
  kind: PlaceKind;
  name: string;
  shape: { kind: 'point'; pos: Vec2 } | { kind: 'polygon'; ring: Vec2[] };
  population: number;      // residents (residential, gateway = external commuters)
  jobs: number;            // workplaces (work, retail, school, station, airport, gateway)
  attraction: number;      // relative weight for non-work visits
  capacity: number | null; // vehicles that can be inside at once; null = unlimited
  connectors: Connector[];
  profile: { arrivals: number[]; departures: number[] } | null;  // 24 relative hourly weights
  events: PlaceEvent[];
  provenance: Provenance;
}

interface GeoSource {
  kind: 'osm' | 'file' | 'generated';
  snapshotDate: string | null;
  attribution: string;     // shown in UI and written to the manifest
  importerVersion: string;
  inferredCount: number;
  // TASK-461: a generated city's generator version and options; absent for other kinds.
  // `river` (optional, TASK-461 phase 4): a river polygon through the plan, crossed by bridges.
  // `country` (optional, `de` if absent): the sea point the plan lies at, so the importer gives
  // theme, driving side and country by its own rules.
  generator?: {
    version: number;
    options: {
      pattern: 'organic' | 'radial';
      seed: number;
      blocks: number;
      river?: boolean;
      country?: 'de' | 'gb' | 'us';
      density?: 80 | 150 | 250; // TASK-462: residents a hectare, 150 where absent
      airport?: { runwayM: number; stands: number }; // TASK-466: 1,200-2,800 m, 4-12 stands
    };
  };
}
// TASK-461: `generated` marks a city whose OSM XML `src/citygen` wrote. The caller
// (`importers/generated.ts`) imports the text with the unchanged importer, then replaces the
// source (attribution "Generated city", no snapshot) and the name. The manifest lists ODbL for
// `osm` only, so a generated city carries none; the 2D and 3D scenes draw no tiles for it and no
// terrain is fetched. Roads, nodes and places keep `osm` provenance and OSM-like ids: crossings,
// walk and parking read it.

interface City {
  rail?: RailNetwork;      // TASK-126: independent track network
  airport?: Airport;       // TASK-295: the airside of an airport in the area (section 4)
  transit?: OperationsPlan; // TASK-450: bus, tram and train service (end of section 4)
  schemaVersion: 3;
  version: number;         // bumps on every committed edit; caches key on it
  name: string;
  drivingSide: DrivingSide;
  country?: string;        // TASK-372: ISO 3166-1 alpha-2, lowercase
  geo: (GeoReference & {
    bbox: [number, number, number, number];
    boundary?: [number, number][]; // TASK-198: a polygon import's ring, [lon, lat], open
    surroundings?: 'plain';  // display only (2026-12-11): the ground goes on past the boundary as a plain
    source: GeoSource;
  }) | null;
  nodes: Record<NodeId, Node>;
  roads: Record<RoadId, Road>;
  places: Record<PlaceId, Place>;
  markingTheme?: 'de' | 'us' | 'uk'; // display only; absent = geography default
  context?: { features: ContextFeature[]; streetTrees?: 'mapped'; themes?: 'tagged' }; // display-only OSM surroundings, see below
  parking?: Record<ParkingId, ParkingFacility>; // Phase 2 format, see below
  walk?: { nodes: Record<WalkNodeId, WalkNode>; links: Record<WalkLinkId, WalkLink> };
  junctionGroups?: Record<JunctionGroupId, JunctionGroup>; // TASK-131, absent = none
  sources?: Record<string, DataSource>; // TASK-579: sources other than the import, see below
  terrain?: { source: string; originM: Vec2; cellM: number; cols: number; rows: number;
              baseM: number; heights: string }; // base64 Int16 LE decimetres above baseM
  nextId: number;          // single counter for all id kinds
}
```

TASK-131 adds optional junction groups without a schema-version change: an old city has none
and compiles to the same result. A group is nodes joined by short links that are controlled and
drawn as one junction; each member keeps its position, the inner roads stay real roads with
their true lengths. Drawing: the members and inner roads are one surface (one tone with road classes on;
curbs only on the group's outside, a median between member arms rounded at both ends); an inner
road draws its lane lines (dashed between lanes of one direction) but no centre, edge, stop or
yield line, crossing, arrow or signal head; turn arrows stand at entries only. B55: two
different streets (or a street and a service road) on their OSM lines within 30 degrees whose
surfaces overlap or touch get a 0.5 m edge strip midway between the lines, in 2D and as a low
curb in 3D (`render/side-by-side.ts`, once per compiled city), but not in the lanes of two one-way
arms of one fork, nor from there to the node (TASK-436). A group is signalised if and only if `signal` is not null: every member
then has `control: 'signal'` and `signal: null`, and the program's green groups name an entry
road (ending at a member, not inner) and an exit road (starting at one, not inner); walk entries
name a road end at any member's crossing. Members of a group without signals keep their own
control, minor roads and turn rules. The city schema and the compile (`junction_group_invalid`)
check that members and inner roads exist, that a node is in one group, that inner roads join
members, and the control rule; a signal node needs its own program unless it is a member of a
signalised group.

TASK-100 advances the city schema to 3. Version 2 lanes gain `van` immediately after `car`
where cars were allowed; version 1 first restores its node defaults, then follows the same
migration. Current cities retain explicit class restrictions. TASK-096 adds optional display-only surroundings without a schema-version change. Old
projects omit the field; current and TASK-042 baseline cities retain it through ZIP/JSON save
and open. Context is never edited, never increments city.version, and is ignored by compile,
routing, demand and simulation.

TASK-101 adds optional road access without a schema-version change. The effective rule is
the class entry, then `all`, then `yes`. `vehicleClasses` in `city.ts` is the single ordered
class constant used by access validation, compilation, import and the inspector. Lane
reservations remain `Lane.allowed`. `setRoadAccess` replaces or clears the road's access
object in one undo entry, using the normal version bump and live-edit path; project and
history validation preserve it.

TASK-497 adds the optional `Road.sideRoomM` the same way: per side of travel, `[station, metres]`
pairs giving how far across from the centerline the ground is free of buildings (at most
`SIDE_ROOM_CAP_M`), recorded by the OSM importer, which knows the buildings; compile keeps a lane
gain's widening and the pavement beside it within it, and a road without it compiles as before.

Phase 2 formats (lead, 2026-11-08) add optional parking facilities, a mapped walk network and
road sidewalk tags without a schema-version change; old files omit them and open unchanged.
IDs use the shared counter with prefixes `pk:`, `wn:` and `wl:`. TASK-102 to TASK-104 and
TASK-110 own their meaning and may refine these shapes in their contracts.

~~~ts
type ParkingKind = 'garage' | 'roadside' | 'lot';
type ParkingAccess = 'public' | 'private' | 'customers';
interface ParkingFacility {
  id: ParkingId; kind: ParkingKind; name: string | null;
  capacity: number;               // slots
  access: ParkingAccess;          // private and customers belong to placeId
  placeId: PlaceId | null;        // the place it serves
  connectors: Connector[];        // garage and lot entries/exits; a roadside strip has none
  mappedPortals?: { connectorId: ConnectorId; nodeId: NodeId; aisleRoadId: RoadId;
    direction: 'in' | 'out' }[];   // source-proven directed mouth followed by the local parking path
  shape: { kind: 'point'; pos: Vec2 } | { kind: 'polygon'; ring: Vec2[] } | null;
  strip?: { roadId: RoadId; side: 'left' | 'right'; fromM: number; toM: number;
            layout: 'parallel' | 'angled' | 'perpendicular'; ring?: Vec2[] }; // roadside only
  aisles?: RoadId[];              // a lot's parking_aisle service roads
  entries?: NodeId[];             // lot aisle nodes shared with permitted non-aisle roads
  exclusions?: Vec2[][];          // lot courtyards/buildings; nearby buildings for safe strip edits
  occupancyAtStart?: number;      // 0..1; absent = derived from residents
  provenance: Provenance;         // inferred marks facilities generated where OSM has none
}
type WalkKind = 'footway' | 'pedestrian' | 'path' | 'steps' | 'living_street' | 'crossing';
interface WalkNode { id: WalkNodeId; pos: Vec2; layer: number;
  entrance?: { placeId: PlaceId | null }; provenance: Provenance }
interface WalkLink { id: WalkLinkId; from: WalkNodeId; to: WalkNodeId; line: Vec2[];
  kind: WalkKind; marking?: 'zebra' | 'lines' | 'none'; covered?: boolean;
  handrail?: ('left' | 'right' | 'center')[]; widthM: number | null; layer?: number;
  provenance: Provenance }
~~~

Stall geometry, sidewalks along streets and walk links over TASK-091 crossings are derived at
compile and never saved. `sidewalk` sides are relative to the road's travel direction; absent
means the default by road class. TASK-103 materializes roadside strips during import only;
opening a file without strips does not infer any. A strip is one safe run on one directed
road side, with canonical centreline stations in metres; `angled` represents diagonal bays.
Its capacity is the whole slots at 5.5/2.8/2.5 m pitch (parallel/angled/perpendicular).
Road-inspector strip edits regenerate safe runs and are ordinary undoable parking patches.
TASK-119 optionally saves the mapped area's clipped outer `ring` on a strip. Absent rings
retain the generated-band behavior, including in older saved files. Numeric mapped capacity
is retained; compiled capacity is the number of slots that fit its run and polygon.

TASK-102 persists OSM garages and inferred private garages on the same `City.parking` format.
An implicit garage reuses its place's connectors and is marked `implicitGarage` in provenance;
compile follows the current place connectors after road edits. Capacity is the larger of jobs
and residents times the inference car share (default 1, matching default demand). A place
with an explicit facility normally needs no implicit garage. For block-aggregated places
with several source buildings, mapped slots describe only part of the block: an inferred
garage supplies the positive remainder, without changing mapped capacities or demand.
Editor entry and place creation materialize these facilities for stable saved IDs; compile
derives them on a copy for legacy files and headless callers. Gateways have no garage.

TASK-110 gives a mapped link its way's `layer` (old links use
their from-node's layer). Shared OSM walk endpoints retain explicit connectivity across grades;
an untagged bridge endpoint without a continuing deck meets ground. Interior bridge nodes stay
on the deck. Project boundaries validate walk-link references and line endpoints. An entrance's
place association may be dormant after place deletion; undo restores it, and an absent place
is treated as unmatched without changing the editor's patch/history contract. Vehicle routing,
demand and simulation ignore walk data.

TASK-105 adds optional display-only terrain without a schema-version bump. The boundary
validates positive spacing, at least two rows and columns, base64 and exactly two bytes per
sample. Old files omit terrain. Edits retain it without incrementing `city.version`, and
`compile(city)` ignores it. Geography, entity geometry, IDs and the compiled network are
identical with terrain present or absent.

~~~ts
type ContextArea = 'building' | 'water' | 'green' | 'landuse' | 'parking';
type ContextPoint = 'tree' | 'street_lamp' | 'elevator' | 'wind_turbine' | 'structure'
  | 'power_tower' | 'power_portal' | 'power_pole' | 'power_substation' | 'power_transformer'
  | 'landform';
type ContextLine = 'rail' | 'tram' | 'waterway' | 'tree_row' | 'city_wall' | 'city_gate'
  | 'power_line' | 'monorail' | 'weir' | 'dam' | 'lock_gate' | 'landform';

type RoofShape = 'flat' | 'gabled' | 'hipped' | 'pyramidal' | 'skillion' | 'mansard'
  | 'gambrel' | 'half-hipped' | 'round' | 'dome' | 'onion';
type ContextFeature =
  | { kind: 'area'; class: ContextArea; rings: Vec2[][]; sub?: string; heightM?: number; levels?: number;
      roof?: { shape: RoofShape; heightM?: number; levels?: number; colour?: string;
               material?: string; orientation?: 'along' | 'across'; directionDeg?: number };
      colour?: string; material?: string; minHeightM?: number;
      parts?: BuildingPart[];  // TASK-201, buildings only
      voltageKv?: number }  // a substation yard (`landuse`, `sub: 'substation'`)
  | { kind: 'line'; class: ContextLine; line: Vec2[]; widthM?: number; layer?: number; spacingM?: number;
      heightM?: number; walkway?: true; bridge?: true   // the last three: TASK-273, walls and gates
      sub?: string; cemt?: string; maxheightM?: number; boat?: boolean   // waterways: TASK-488, 509
      voltageKv?: number; cables?: number; circuits?: number; bundle?: number  // power lines
      name?: string }  // landforms
  | { kind: 'point'; class: ContextPoint; pos: Vec2; heightM?: number; crownM?: number; sub?: string;
      diameterM?: number; structure?: string; name?: string; eleM?: number };
// An area's own fields without kind, class and parts; `sub` is the `building:part` value.
type BuildingPart = { rings: Vec2[][]; sub?: string; heightM?: number; levels?: number; roof?: …;
  colour?: string; material?: string; minHeightM?: number };
~~~

Rings are closed, outer first then holes, in local metres rounded to 0.1 m. Optional sub is the
source tag value; tagged building height/levels and line width/layer are retained.
TASK-109 adds the optional building roof, facade colour/material and clearance fields above,
without a schema-version bump. Colours are lowercase `#rrggbb`; roof dimensions and clearance
are nonnegative metres/levels; `directionDeg` is a downhill compass bearing in [0, 360).
Old files omit these fields. They remain display-only and survive project save/open; no
network, demand or simulation module reads them.
TASK-201 adds optional `parts` on a building: the `building:part` areas (ways and multipolygons
not themselves tagged `building`) whose centre lies in its outline, the smallest outline when
several do; parts outside every outline are left out with one warning. A part reads the same
tags as a building (`height`, `min_height`, `building:levels`, `building:min_level`, roof, colour
and material). The 3D view draws a building's parts, each from its minimum height and on the
outline's base, in the outline's colour and material unless the part has its own, instead of the
outline; 2D, demand, picking and terrain cuts use the outline. No schema-version bump; old files
omit the field. TASK-272: an outline whose height is not its tallest part's is the building's
body, so 3D also draws the outline's area that no part covers (pieces under 1 m wide or 4 m² left
out) with the outline's tags, and a part with neither height nor levels takes the outline's height
or levels; an outline as tall as its tallest part only envelopes its parts, as before. Display only;
the data are unchanged.
TASK-570 adds an optional `architecture` on a building area: a design theme id from
`buildingThemes` (src/schema/city.ts: `medieval`, `haussmann`, `eixample`, `microdistrict`, `hdb`,
`condo`, `xiaoqu`, `uk-terrace`, `back-to-back`, `uk-postwar`, `us-grid`, `sprawl`, `tokyo`,
`machiya`), read from `building:architecture` only when its trimmed value is one of them. The ids
are the Generation lab's own and none is a value real OSM uses, so imported real cities never
carry one. Building parts do not carry it. `context.themes: 'tagged'` is the city's opt-in: the
Generation lab sets it on the towns it generates (as it sets `streetTrees: 'mapped'`), no import
does. Only then does the Model city style draw a building's theme (src/render3d/themes: its walls,
street storey, windows, ornament and roofs from the theme's table, and the theme's own objects:
balcony lines, chimney stacks, near the camera); Standard and the other styles never do, and
without the opt-in the field is ignored. No schema-version bump; old files omit both fields.
TASK-579 adds the sources of context values other than the import
(docs/decisions/2026-12-21-data-sources.md), without a schema-version bump:

~~~ts
type DataSource = { name: string; licence: string; attribution: string; date?: string }; // ISO date
type SourceRef = { source: string; confidence?: number }; // a key of City.sources; confidence in [0, 1]
// on an area and on each building part:
sources?: Partial<Record<'rings' | 'sub' | 'heightM' | 'levels' | 'roof' | 'minHeightM', SourceRef>>;
// on a point:
sources?: Partial<Record<'pos' | 'sub' | 'heightM' | 'crownM', SourceRef>>;
~~~

A field a feature's `sources` does not list came from the import (`geo.source`); `roof` covers the
whole roof object. Every source a feature names must be a key of `City.sources`, and the boundary
rejects a city where one is not. Each source's attribution joins the import's and the terrain's in
the project manifest. Values that rules derive when drawing (the 10 m default height, guessed roofs)
are not stored and name no source. Display-only like the rest of the context; old files omit both.

TASK-593 adds the map object a context feature was made from, and widens the source contract, again
without a schema-version bump:

~~~ts
// on an area, on each building part, on a line and on a point:
ref?: string; // '<namespace>:<type>/<id>', optionally '#<kind>/<id>' for one piece of the object
// DataSource also has:
how?: 'measured' | 'mapped' | 'observed' | 'derived' | 'estimated';
by?: string; // who made it; required when how is 'observed'
// `sources` on an area and a part can also name 'colour', 'material', 'roof.colour', 'roof.material'
// on an area, a part and a point, the values that lost, per field:
others?: Partial<Record<Field, { value: V; source: string; confidence?: number }[]>>;
~~~

The OSM importer writes `osm:node/<id>` and `osm:way/<id>`, and for every ring made from a relation
`osm:relation/<id>#node/<lowest node id of the ring>`, also when the relation gives one ring: an
extract cut short can lack a member way, and the rings that remain keep their refs. An object with no
id yet (0 or below) is `local:`, a generated town's features are `gen:`, and the namespaces are not a
closed list. The runs one way is cut into share its ref; among building outlines a ref is unique and
the boundary rejects a city where two share one. Seeds come from the ref (`featureSeed`,
src/geo/seed.ts): a building's roof guess, wall finish and rooftop items, a tree's size, a row's
spacing. A feature without a ref (an old file, a local edit) is seeded by its outline as before. In
`others`, the source key `import` means the import (`geo.source`); `City.sources` may not define it.
Nothing writes `sources` or `others` yet.

TASK-106 adds tree points (`sub` is `leaf_type`, dimensions are metres) and tree-row lines
with optional `spacingM` (minimum 2 m) from OSM `spacing` (default 8 m). This is an optional context
extension without a schema-version bump. Only imported context is saved; generated trees
are derived display geometry and never enter the project or compiled network.

TASK-273 adds city walls and gate arches as context lines, without a schema-version bump. A
`city_wall` line is a way tagged `barrier=city_wall` or the older `historic=citywalls`, but not
its stairs (`highway=steps`, which stay walk) nor a way that is also a `building` (a gatehouse or
tower over the wall, which stays a building); clipped and rounded as every context line, with
optional `heightM` from `height`, `widthM` from `width`, `layer`, `walkway` when the way is also a
`highway=footway`, `path`, `pedestrian`, `cycleway` or `bridleway` (York maps the wall walk on the
wall's own way), and `bridge` when it is tagged `bridge` (it spans an opening). A wall footway is
the wall, never a wooded path area. A gate mapped as a building stays that building (the
gatehouse); a `historic=city_gate` node that lies on a way and in no building outline is a
`city_gate` line: square to the way through the node, spanning the way's `width` (else 3 m a lane,
else 6 m for a road and 3 m for a path) and a 1.5 m pier each side, with `heightM` from the node's
`height`; a gate node on no way is left out. Drawing (display only): 3D draws a wall as a stone body
of its height (default 4 m) and width (default 2 m) in the building meshes; a `bridge` wall keeps
a 1.2 m lintel over its opening; a walkway at grade is paved between two 1 m parapets, and a walkway
on a raised `layer` meets the underside of the walk's own footbridge deck (layer x 5 m), whose paving
and handrails are the walkway. A gate arch is two piers and a lintel with haunches, 8 m high and
3 m deep by default, clear to 4.5 m. 2D draws a wall as a band of its width with edges, a gate arch
as a darker band. Walls and arches count as neither buildings nor ground. Query version 11 adds
`way[barrier=city_wall]`, `way[historic=citywalls]` and `nwr[historic=city_gate]` to the
surroundings.

TASK-107 adds `street_lamp` context points: optional `heightM` from `height` and `sub`
from `lamp_mount`, falling back to `support`. No schema-version bump; old files still open.
Imported lamps persist, while generated furniture stays renderer-only and is never saved.

TASK-274 adds `elevator` context points: `highway=elevator` nodes with optional `heightM` from
`height` and `sub` from `level`, except `indoor=yes` ones and those inside a building outline (indoors,
or TASK-263's `building=elevator` shaft), unless the outline is the lift's tower: at most 16 m², without
parts and not valued `elevator`. The 3D view draws one by TASK-263's shaft rule (landings where
mapped walkways of different layers meet it, the top 3 m above the highest unless tagged), in its
tower's outline or else as a 1.6 m square, when it serves a level above the ground: a landing above
it, and the `level` tag, when present, naming a level above 0. Underground lifts and those whose
walkways show one layer draw nothing. No schema-version bump; old files still open.
TASK-488 (water): a water area's `sub` is its `water=*` value where tagged (river, canal,
harbour, pond), else as before; the sea is a water area with `sub: 'sea'`, assembled from the
`natural=coastline` ways (land on their left) and closed against the import's bounds
(`importers/osm/coastline.ts`; a coastline ending inside the bounds leaves the sea out with one
`osm_coastline_open` warning). A waterway line gains an optional `sub`, its `waterway` value, and
is drawn `widthM` wide, else river 6, canal 8, stream 2 m; a waterway in any tunnel (culvert,
covered) is left out. `man_made=pier` areas, and pier lines as decks of their `width` (else 2 m),
are `landuse` with `sub: 'pier'`; `natural=beach|sand|shingle` is `landuse` with `sub: 'beach'`;
both are drawn over the water. In 3D (flat ground) the water lies below the land behind a bank
inside its edge: quay walls by roads, buildings, piers and built water, sand by beaches, grass
elsewhere. No schema-version bump; old files still open, and render only: no network, demand or
simulation module reads them.
TASK-509 (navigation clearance): a waterway line also keeps its UNECE class (`cemt`, the `CEMT`
tag when it names a class: 0, I to IV, Va, Vb, VIa to VIc, VII), its vessel height limit
(`maxheightM`, from `maxheight:physical`, else `maxheight`) and `boat` (true or false, when tagged).
`network/navigation.ts` turns them into the headroom a bridge leaves: the height
limit if tagged, else the class's minimum height under bridges (I to III 4 m, IV to Vb 5.25 m, VIa
and VIb 7 m, VIc and VII 9.1 m; ECMT Resolution 92/2), else 3 m on a canal or a river tagged
`boat=yes` (small craft), 2 m on one tagged `boat=no`, 1 m on a stream and (TASK-518) 0.6 m on an
untagged river (a flood freeboard: Devon County Council's bridge guidance, 600 mm over the design
flood level). TASK-518: the 3D view measures it from the water's surface (`soffitM`: the level the
water is drawn at, plus the headroom, never below the bank); the rail, which has no water level,
from the bank. `compileRail` records where bridge track crosses an
open waterway, with that clearance (`RailGraph.waterways`), for the rail heights (section 5); nothing
else in the network, demand or simulation reads it. No schema-version bump; old files still open.
Land cover (docs/findings/2026-12-12-land-cover): a `green` or `landuse` area's `sub` is its land
cover key (`importers/osm/land-cover.ts`), the OSM value or the value and its refinement:
`landuse=*` (forest by `leaf_type`, farmland by its `crop` or `produce` group, orchard, meadow,
farmyard, quarry and the rest), `natural=*` (wood by `leaf_type`, scrub, grassland, heath, wetland by
`wetland=*`, beach, sand, shingle, dune, mud, rock), `leisure=*` (park, garden, pitch, playground,
golf course, dog park, common, nature reserve), `golf=*` parts (`golf:fairway`, `golf:bunker`) and
`amenity=grave_yard` (`cemetery`); vegetated kinds are `green`, bare and hard ones `landuse`, and a
golf water hazard is water. A beach, sand or shingle area so keeps its own key instead of TASK-488's
`beach`; a pier is still `sub: 'pier'`, built land use its `landuse` value. A `barrier=hedge` way
is a `tree_row` line with `sub: 'hedge'`. The context importer draws a multipolygon's tagged inner
way as an area of its own (a pond in a wetland, a farmyard in a field); land cover that only query
version 16 asks for makes no places and no parking footprints, so an older extract builds the same
city. Query version 16 adds these values and `[golf]`, `[amenity=grave_yard]` and `[barrier=hedge]`
ways and multipolygons to the surroundings. Display only: src/render/land-cover.ts gives each key its 2D colour and
pattern, its 3D ground (a surface index from 16 up, a `coverAxis` attribute, edge bands between
areas), its weather and its vegetation; crop plants grow on fields near the 3D camera. No
schema-version bump; old files still open, their areas drawn by their keys.

Query version 17 adds map objects the earlier queries dropped, all display only, without a
schema-version bump; old files still open without them. Points: `wind_turbine`
(`power=generator` + `generator:source=wind`, a node or an outline's centre; `heightM` the hub
height and `crownM` the rotor diameter, tagged or estimated from the rated power); `structure`
(`man_made=chimney|tower|mast|water_tower|silo|storage_tank|cooling_tower|cooling|crane`, a node or
a round outline's centre, `sub` its kind, `heightM`, `diameterM`); the supports of a power line
(`power_tower`, `power_portal`, `power_pole`, `sub` the `design` or `material`, `structure`),
`power_substation` nodes and `power_transformer`; `landform` (`natural=peak|volcano|saddle|rock|stone`,
`sub` the value, `name`, `eleM` from `ele`). Lines, drawn as objects of their own and never as ground
(`groundFeature`, src/render/style.ts): `power_line` (`power=line|minor_line`, its `line` the
supports in order and unsimplified, `sub` the `power` value, `voltageKv`, `cables`, `circuits`,
`bundle`); `monorail` (`railway=monorail`, a guideway, `layer` and `bridge`); `weir`, `dam`,
`lock_gate` (`waterway=*` ways across the water); `landform` (`natural=cliff|ridge|arete`, `sub`
the value, `name`, `heightM`; a cliff's low side lies on the right of the way's direction). Areas:
ground solar on the `landuse` class (`solar` for a `power=plant` + `plant:source=solar` park,
`solar:array` for a `power=generator` + `generator:source=solar` area not on a roof, `solar:grounds`
and `solar:floating`), a substation yard (`sub: 'substation'`, `voltageKv`) and a dam area
(`sub: 'dam'`).

Invariants (checked by compile, section 5):

- Every `road.from` and `road.to` exists; roads never connect by geographic coincidence, only
  by shared node ids. A bridge over a street shares no node with it.
- A road has at least one lane; lane widths are positive; `centerline` has at least two
  points and positive length; `from !== to`.
- Connectors reference an existing road and a lane index within range, with `positionM` in
  range. When a lane-count edit removes a connector's lane, the editor command clamps the
  connector to the outermost remaining lane and reports a warning.
- A node with `control: 'signal'` has a `signal`.
- `turnRules` reference roads incident to that node.

TASK-114 adds optional display-only `City.markingTheme` without a schema-version bump.
Compile, routing and simulation ignore it. Import uses explicit OSM country tags first,
then coarse offline bounds: US/Canada → `us`, UK/Ireland → `uk`, elsewhere → `de`.
Files without the field resolve from their geographic bounding box, else `de`. TASK-268: an
OSM import without `ImportOptions.drivingSide` drives on the left where the theme it infers is
`uk`, on the right elsewhere; the import wizard proposes the same from the area.
The Layers “Marking style” choice is undoable; its history patch uses `null` to restore an
absent override. A pure marking-style edit retains the city version and compiled object.

TASK-372 adds optional `City.country` without a schema or history version bump. New OSM
imports infer `de`, `ch`, `gb` or `us` from the centre of `City.geo` using coarse offline
country boxes, not road tags, marking style or driving side. The boxes approximate borders.
Outside the boxes it is omitted. Old projects still open without it and retain the default
crossing rule. The field is saved with the city, not edited by a history command.

TASK-111 adds optional `SignalProgram.phases[].walk` without a schema-version bump: the
crossings with walk green in that phase, each named by a road end of its arm (section 5.4).
Absent means derived; an empty list means none. Road deletion drops entries naming the road,
a split renames them with its group entries; an entry that names no crossing of the node is
ignored at compile, so stale entries never fail an edit.

TASK-126 adds optional `City.rail: RailNetwork` and `Place.station?: { platforms: string[];
entrances: WalkNodeId[] }` without a version bump. Old projects omit them; current, v2 and
v1 boundary schemas retain them through JSON/ZIP save/open. Rail IDs use the shared counter,
after vehicle, parking and walk import allocation: `rn:` nodes, `rt:` tracks, `rp:` platforms.
`schema/rail.ts` defines nodes (position, layer, plain/switch/buffer_stop/stop/level_crossing,
optional OSM ID and signal flag), undirected tracks (endpoints, polyline, kind, layer, optional
bridge/tunnel/service/usage/name/maxSpeedMps/OSM ID), and platforms (polygon, line or mapped point, layer,
mode rail/tram/bus, name, served track IDs, station place ID or null). Boundary validation
checks IDs, track references/endpoints and positive lengths, platform track references and
closed platform rings. No rail data is a road lane or a car connector. Station car demand,
connectors and parking retain their imported values. Stations without mapped buildings gain
a platform-covering bounding polygon; mapped building shapes remain intact.

TASK-136 adds optional `RailNode.crossing`: `kind: 'rail' | 'tram' | 'pedestrian'`, the
original optional `crossing:barrier`, `crossing:light`, `crossing:bell` strings as `barrier`,
`lights`, `bell`, and `roadOsmIds`, all raw highway ways sharing the mapped node before
road filtering or geometry processing (including excluded driveways and footpaths).
`railway=level_crossing`, `tram_level_crossing` and pedestrian
`crossing` nodes retain their distinct kinds here; all remain `kind: 'level_crossing'` for
height pins. No version bump: older projects omit the metadata, and JSON/ZIP boundaries retain it.

TASK-127 adds optional track `preferredDirection: 'forward' | 'backward' | 'both'`, relative
to the stored polyline, from `railway:preferred_direction`. No schema-version bump: omitted
values leave direction undecided and all existing migration/boundary schemas preserve it.

TASK-135 adds optional tram-track `form: 'embedded' | 'grass' | 'paved' | 'ballast'` and
`provenance` (`{ source: 'osm', inferred: ['form'] }` when no tag decided the form). The import
sets `form` on every tram track and on no other kind. The way's tags decide first:
`embedded=yes` is embedded; `embedded=no` is an own bed of the tagged surface or ballast;
`surface=grass` or `railway:track_ballast=no` is grass, `railway:track_ballast=yes` ballast. A
track lying over half its length inside highways tagged `embedded_rails=tram` is embedded. Any
other track is inferred from the compiled geometry: inside same-grade road or junction surface
over at least 80% of its length (sampled every metre) it is embedded, otherwise an own bed,
paved under a paved `surface` (asphalt, paving_stones, concrete, sett, paved) and ballast
otherwise. No schema-version bump: older projects omit both, and a tram without a form draws as
embedded.

TASK-132 adds optional track `covered: true` for `tunnel=building_passage` and `covered=yes`
ways: the track stays at grade under its roof. Its `layer` (-1 by the road rule) and `tunnel`
flag are unchanged, so crossings, continuations and drawing order are as before. No
schema-version bump: older projects omit it and their building passages draw as tunnels.
TASK-137 adds optional `RailNetwork.tramStops`, a record of `TramStop` keyed `ts:<n>` (ids from
the shared counter, allocated after the junction groups') without a version bump; cities without
tram stops and older projects omit it. A stop is one platform island and the tram track sections
it serves: `name`, `lines` (from `route_ref`, else tram route relations in the data, else the
`Tram 18/19/N19` of the stop's or platform's description), `layer`, served `tracks`, `halts` (a
point on a served track per stop position), `platform` (`{ kind: 'mapped', platform: rp:… }`
keeps an imported polygon or line platform as it is, `{ kind: 'generated', ring }` is an island
the import laid beside the track, `null` when no room was left), the tags `shelter`, `bench`,
`covered` and `tactilePaving` as booleans where the platform or stop gives them, `osmIds` and
`provenance` (`inferred: ['platform']` on a generated island). Boundary validation checks that
the ids match, tracks and platforms exist and generated rings are closed. Tram stops are not
network: compile ignores them, and no lane, connector, route or simulation hash reads them.

TASK-134 adds optional track `contactLine: boolean` from `electrified`: true for `contact_line`
(also in a `;` list) or `yes` without `electrified:rail`; false for `no`, `rail`, `4th_rail` and
any other value; absent when untagged, which draws wired. It adds optional `RailNetwork.masts:
{ pos, osmId }[]`, the mapped `power=catenary_mast` nodes inside the bbox (omitted when there are
none); compiled `RailGraph.masts` carries them. No schema-version bump: older projects omit both
and draw every track wired with generated supports.

TASK-295 adds optional `City.airport: Airport` (`schema/airport.ts`, validated by
`airport.schema.ts`) without a version bump. Imports include it when they read aeroway features
(an aerodrome outline alone is none). TASK-296 also generates it for the two synthetic airport
layouts. Holding positions, gates, terminals, helipads, surfaces, hangars and turn pads retain their
`osmId` from OSM. The synthetic layouts omit it. The map frames a synthetic airport using its
local outline along with the landside roads and places. Airport ids use the city's shared counter:
`tm:` terminals, `gt:` gates, `rw:` runways, `st:` stands, `an:` airside nodes, `ae:` edges, `hp:`
holding positions, `hl:` helipads. Units are metres and radians in the local frame; a heading is
`atan2(dy, dx)` (x east, y south). The aircraft size scale is the ICAO aerodrome reference code
letter `A` to `F` of the aircraft catalogue (`schema/aircraft.ts`: `AircraftCode`,
`codeSpanLimitM` the wingspan each admits, exclusive: 15, 24, 36, 52, 65, 80 m; `codeAdmits`).

```ts
interface Airport {
  name: string | null; iata?: string; icao?: string;
  boundary?: Vec2[][];                       // the aerodrome outline, outer ring then holes
  nodes: Record<string, AirsideNode>;        // an:  { pos, layer, osmId?, provenance }
  edges: Record<string, AirsideEdge>;        // ae:  undirected (a `oneway` one runs along its line)
  runways: Record<string, Runway>;           // rw:
  holdingPositions: Record<string, HoldingPosition>; // hp:
  stands: Record<string, Stand>;             // st:
  gates: Record<string, Gate>;               // gt:  { ref?, pos, terminal: tm: | null, osmId? }
  terminals: Record<string, Terminal>;       // tm:  { name?, rings, group, osmId? }
  jetBridges?: { osmId: number; line: Vec2[]; stand: string | null }[]; // terminal end first
  helipads: Record<string, Helipad>;         // hl:  { pos, ring?, ref?, name?, osmId? }
  surfaces: AirsideSurface[];                // aprons, runway, taxiway, turn-pad and helipad areas
  hangars: { rings; name?; ref?; osmId? }[];
  windsocks: { pos; lit?; osmId }[];
  approachAids: { kind; pos; facing?; runway?; end?; osmId }[]; // aeroway=navigationaid
  turnPads: { pos; node?; osmId? }[];
  roadCrossings: RoadCrossing[];
  runwayOperations?: RunwayOperations;       // TASK-305: the airport's own runway table
}
interface RunwayOperations {                 // TASK-305; absent fields fall back (section 8)
  configurations?: { id; arrivalEnds: string[]; departureEnds: string[] }[]; // ends by designator
  concepts?: { startS; endS; configurationId: string | null }[];             // after midnight; may wrap
  tailwindLimitKt?: number;
}
interface AirsideEdge {
  id; from; to; line: Vec2[];                // first point at `from`, last at `to`
  kind: 'runway' | 'taxiway' | 'taxilane' | 'lead_in';
  layer: number; widthM: number;             // mapped `width`, else the code's width (inferred)
  maxCode: AircraftCode | null;              // the largest code it admits, by rule; null: none
  ref?; name?; surface?; oneway?: true;
  runway?: string; stand?: string;           // a runway edge's runway, a lead-in's stand
  provenance: Provenance;                    // `generated` for a generated lead-in
}
interface Runway {
  id; ref;                                   // '09/27'
  ends: [RunwayEnd, RunwayEnd];              // in the order of `ref`
  edges: string[];                           // from ends[0] to ends[1], each oriented that way
  lengthM; widthM; surface?; maxCode; stopways: Vec2[][]; osmIds; provenance;
}
interface RunwayEnd {
  designator: string; node: string; pos: Vec2;     // where the pavement ends (take-off start)
  threshold: { node: string; pos: Vec2 }; displacedM: number;
  heading: number;                           // taking off from this end
}
interface HoldingPosition {
  id; node; ref?; kind: 'runway' | 'intermediate';
  runway: string | null;                     // the protected runway
  side: 'left' | 'right' | null;             // of the runway, looking from ends[0] to ends[1]
  toward: string | null;                     // the edge at the hold leading to that runway
  osmId?; provenance;
}
interface Stand {
  id; ref?; kind: 'contact' | 'remote' | 'cargo' | 'general_aviation' | 'maintenance';
  pos: Vec2; heading: number;                // the stop (nose) position and the aircraft's heading
  leadIn: string[];                          // edges from the taxi network to `pos`, network first
  gate: string | null; maxCode: AircraftCode | null; osmIds; provenance;
}
interface RoadCrossing { edge; pos; roads: string[]; roadOsmIds: number[]; osmId? }
```

Boundary validation checks that record keys match ids, edges meet existing endpoints, a runway's
edges chain from `ends[0].node` to `ends[1].node`, holds, stands, gates and crossings name
existing entities, every lead-in edge names its stand, and a runway table's configurations name
existing runway ends (at least one for arrivals and one for departures). TASK-305: a code given
by rule carries `maxCode` in `provenance.inferred` (stands, taxi edges, lead-ins), a width given
by rule `widthM`; an edit re-derives the first where geometry changes and never touches a code or
width the user set, which drops the name from the list. Authored airside items have
`provenance.source: 'authored'`. The graph is undirected: a runway edge
is usable both ways, so a backtrack (taxiing along the runway to its end and turning there, as at
London City, which has no full parallel taxiway) is a route over runway edges while the runway is
held. `RoadCrossing.roads` are the directed roads at the crossing as imported; an edit can retire
them, so a reader resolves by `pos` and `roadOsmIds` as rail crossings do by OSM way. Nothing in
the section bounds aircraft to the map: runway ends, headings and thresholds define the extended
centrelines that approaches and climbs (TASK-298, TASK-301) follow some 10 km past the polygon.
Mapped jet bridges retain the imported stand association. The renderer leaves a bridge stowed
if an edit removes the stand, and resolves it again if undo restores the stand.
Compile reads it only into `CompiledCity.airside` (TASK-298, below); no lane, connector or road
route reads it. The 2D and 3D maps draw it as paving (`render/airside-geometry.ts`):
mapped aprons, then taxiways and taxilanes buffered to their widths with round ends, then each
runway along its edges and stopways with square ends, over the place tints and under the roads, at
grade 0; terminals and hangars are the buildings the context already draws.

### Operations plan (TASK-420, TASK-450)

`City.transit` (`src/schema/transit.ts`) is the canonical part of bus, tram and train service.
Absent = none, and an empty plan (no stop, line, vehicle type, depot or disruption) is the same:
it compiles to nothing, and opening and saving a project leave it out. Runs, blocks, duties and the
ledger are derived (section 8) and never saved. Tram and train service is derived from the rail
network, or is that of the plan's rail lines where they name their tracks (TASK-454); bus lines drive
where the bus service is on (TASK-452, section 8).

```ts
interface OperationsPlan {
  stops: Record<TransitStopId, TransitStopSpec>;     // 'sp:<n>' from City.nextId
  lines: Record<LineId, Line>;                       // 'ln:<n>'
  vehicleTypes: Record<VehicleTypeId, VehicleType>;  // 'vt:<n>'
  depots: Record<DepotId, Depot>;                    // 'dp:<n>'
  disruptions?: Disruption[];
  source: 'generated' | 'authored' | 'imported';     // an element's provenance decides for it
}
interface TransitStopSpec { id; name;
  at: { kind: 'road'; roadId; lane; positionM }      // where the front of a bus stands
    | { kind: 'tramStop'; id } | { kind: 'platform'; id }   // of the rail network
    | { kind: 'unused'; pos: Vec2; reason: UnusedStopReason };   // kept to be shown, never served
  bay: { kind: 'lane' } | { kind: 'layby'; lengthM; capacity? } | { kind: 'bulge' };
  capacity?: number;       // vehicles dwelling in the lane; absent = 1
  letOut?: boolean;        // TASK-452: drivers let a bus out of its bay, where the country's rule says so; absent = yes
  places?: PlaceId[]; shelter?; osmIds?; provenance? }
interface Line { id; name; mode: 'bus' | 'tram' | 'sbahn' | 'mainline'; color?;
  patterns: Pattern[]; vehicleType; depot?; provenance? }
interface Pattern { id;    // 'pt:<n>'
  stops: { stop: TransitStopId; minDwellS?; timingPoint? }[];
  path?: { kind: 'roads'; roads: RoadId[] }        // absent = routed at compile
    | { kind: 'rail'; over?: { from; tracks } };   // the rail node it starts at, its tracks in order
  service: { kind: 'headway'; windows: { fromS; toS; headwayS }[] } | { kind: 'trips'; departS: number[] };
  turn?: { kind: 'sameStop' } | { kind: 'loop'; roads?: RoadId[] } | { kind: 'gateway'; out; in };
  layoverS?: number; }
interface VehicleType { id; mode; lengthM; widthM; maxSpeedMps; accelMps2; brakeMps2; doors; seats;
  places; boardSPerPerson; alightSPerPerson; provenance? }
interface Depot { id; at: { placeId } | { roadId; lane; positionM }; capacity: number | null; provenance? }
type Disruption = { kind: 'cancelTrips'; line; fromS; toS } | { kind: 'closeStop'; stop; fromS; toS }
  | { kind: 'blockTrack'; track; fromS; toS } | { kind: 'speedLimit'; line; factor; fromS; toS }
  | { kind: 'dwell'; line; stop; extraS; fromS; toS };   // TASK-489, additive
```

- TASK-489: `blockTrack` and `dwell` act on stateful trains only (`trains: 'stateful'`, section 8);
  the timetable keeps its times. A closed track is its block closed: no train claims it in the
  window, a train that holds it runs on. `dwell`: every train of the line's rail patterns that the
  timetable has due at the stop (its platform or tram stop) within the window stands `extraS`
  (positive) longer there. Both are added without a schema-version bump; old files open as before.

- `sp:` because `ts:` is a tram stop and transit routing reads it as one; the type is
  `OperationsPlan` because `TransitPlan` is a rider's itinerary (section 7).
- A pattern's `roads` bind, from the first stop's road to the last stop's. `turn` leads from its
  last stop to the first of the line's next pattern (after the last pattern, the first): at that
  stop, over streets, or off the map at one gateway place and on again at another. Without a turn a
  vehicle's block ends there.
- TASK-454: a rail pattern with `over` runs over these tracks from a map edge to another, or to
  buffers and back, calls at the platforms and tram stops of its `stops` (none: it passes through)
  and departs every `headwayS` from `fromS`, all day: one window, `fromS` below the headway, the
  headway a divisor of the timetable's 720 s. Without `over` no train drives it. The sizes and speeds
  of rail vehicle types are not read yet.
- A lay-by without `capacity` holds one bus for every 15 m, at least one.
- A window's `headwayS` is at least 60 s (`MIN_HEADWAY_S`, TASK-480): a plan with less does not
  open, and an OSM `interval` under a minute is not read.
- `unused` reasons are those of the stop reader (`unnamed`, `outside`, `no_road`, `no_bus_access`,
  `wrong_side`, `no_room`, `cut_off`) and `junction_group`. TASK-451: an import with bus stops
  (section 13) keeps every mapped element: a stop on a road, or an unused one with its reason.
  `osmIds` are its elements and `provenance.inferred` names what was assumed (`platform`, `side`,
  `bayLength`). Bus platforms of the rail network (`mode: 'bus'`) stay as they are; a stop on a
  road does not refer to one.
- Times count from midnight to 30:00 (`SERVICE_DAY_S`), so a night service belongs to its day.
- Boundary validation checks shapes, that record keys match ids, and that a pattern id exists once.
  Whatever a later edit may break (dangling ids, a path, a window, a dwell) opens and is a warning
  of the compile (5.5), with its line off.

## 5. Compiled model: `CompiledCity`

`compile(city: City): CompileResult` lives in `src/network` and is a pure, deterministic
function. It is the only producer of lane geometry, movements and conflict tables.

```ts
type CompileResult =
  | { ok: true; compiled: CompiledCity; diagnostics: Diagnostic[] }   // warnings only
  | { ok: false; diagnostics: Diagnostic[] };                         // contains errors

interface Diagnostic {
  severity: 'error' | 'warning';
  code: string;            // see list below
  message: string;         // human readable, names the entities
  refs: string[];          // entity ids
}

interface CompiledCity {
  rail?: RailGraph;        // TASK-126: derived tracks, continuations and crossings
  version: number;
  drivingSide: DrivingSide;
  nodes: CNode[];
  roads: CRoad[];
  lanes: CLane[];
  movements: CMovement[];
  places: CPlace[];
  connectors: CConnector[];
  parking: CParking[];            // dense garage, lot and roadside facilities
  lots?: CLot[];                  // surface lots and generated stalls, TASK-104
  index: {
    node: Map<NodeId, number>; road: Map<RoadId, number>; lane: Map<LaneId, number>;
    movement: Map<MovementId, number>; place: Map<PlaceId, number>; connector: Map<ConnectorId, number>;
    parking: Map<ParkingId, number>;
    group?: Map<JunctionGroupId, number>;   // TASK-131, with `groups`
  };
  groups?: CGroup[];       // TASK-131; absent, with CNode.group and CRoad.group, without groups
  transit?: CTransit;      // TASK-450; absent without a plan or with an empty one (5.8)
  laneSpatial: Flatbush;   // lane segments, for picking and snapping
}

interface CNode { idx: number; id: NodeId; pos: Vec2; grade: number; radiusM: number; control: Control;
  movements: number[]; signal: CSignal | null; group?: number;
  miniRoundabout?: boolean; }               // TASK-269: `highway=mini_roundabout`; every entry gives way, priority 0
interface CGroup { idx: number; id: JunctionGroupId; nodes: number[]; innerRoads: number[];
  entries: number[]; exits: number[];          // road idx entering / leaving the group
  chains: { from: number; to: number; movements: number[] }[]; signalised: boolean; }
interface CRoad { idx: number; id: RoadId; from: number; to: number; lanes: number[]; grade: number;
  access: AccessValue[]; zone: Int32Array; // indexed by vehicleClasses
  roadClass: RoadClass; classRank: number; speedLimitMps: number; lengthM: number;
  streetGroupId: string | null; corridorId: string | null;   // corridorId ?? streetGroupId
  surface: Vec2[]; /* polygon for rendering */ group?: number; /* inner road's group */ }

A group's chains (TASK-131) are its lane paths: from a lane of an entry road, the member-node
movements along inner-road lanes to a lane of an exit road, no lane twice in a chain. The road
pairs with a chain are the group's turn permissions, those the merged node of TASK-049 allowed.
interface CLane { idx: number; id: LaneId; road: number; lane: number; grade: number; polyline: Vec2[];
  cumulative: Float64Array; lengthM: number; widthM: number; allowed: VehicleClass[];
  speedLimitMps: number; left: number; right: number;   // adjacent lane idx or -1
  out: number[]; in: number[];                          // movement idx
  connectors: number[]; }                               // sorted by positionM
type Turn = 'through' | 'left' | 'right' | 'uturn' | 'merge' | 'diverge';
interface CMovement { idx: number; id: MovementId; fromLane: number; toLane: number;
  node: number; turn: Turn; polyline: Vec2[]; cumulative: Float64Array; lengthM: number;
  conflicts: number[]; priority: number; neverGreen: boolean; turnOnRed?: boolean; }
interface CSignal { offsetS: number; amberS: number; allRedS: number; cycleS: number;
  demandSplit?: true; actuated?: true;                  // TASK-170, present only when true
  phases: { durationS: number; movements: number[] }[]; }
interface CConnector { idx: number; id: ConnectorId; place: number; parking?: number; lane: number;
  positionM: number; direction: 'in' | 'out' | 'both'; throughputPerMin: number; }
interface CPlace { idx: number; id: PlaceId; kind: PlaceKind; centroid: Vec2;
  connectorsIn: number[]; connectorsOut: number[]; capacity: number | null; events: PlaceEvent[]; }
```

TASK-175 (contract change, owner-approved 2026-11-13): compiled nodes, roads and lanes carry their
vertical level, `grade`. A node's is its canonical `layer` (the importer's OSM `layer`, else 1 on a
`bridge`, -1 in a `tunnel` or `covered` way, else 0, with a bridge end that has no deck continuation
on the ground); a road's is its `layer`, else the lower of its nodes' grades; a lane's is its
road's. `network/heights.ts` turns grades into surface heights above the ground, TASK-132's road
model that the 3D view draws (with terrain added there): 5 m per grade; a road's ends at its nodes'
heights and its deck at its own, a deck outside the end heights reached by cubic ramps over at most
60 m at each end, otherwise one cubic over the whole road; through continuations without a junction
surface share PCHIP tangents. `laneHeightAt(city, lane, point)` gives a lane's surface height
abreast of a point. Two surfaces 4.5 m or more apart (`levelClearanceM`: a 3.5 m truck under a
0.8 m deck, with margin, less than one grade) are at different levels; a ramp within 4.5 m of the
ground is at ground level there. 2D grade groups, picking and shadows (`render/grades.ts`) and
3D heights read these compiled grades, so the views and the simulation agree. The simulation
uses levels only in lot exits (section 8); routing, demand and conflicts are unchanged.
TASK-515, TASK-518 (render only): the 3D view gives every bridge over open water, road and
footbridge alike, its own vertical profile (`profileBridges` in `render3d/heights.ts`). A bridge is
the raised stretch of a way over the water (TASK-488's water bodies, `waterUnder`) with every
raised way it joins through continuation nodes and raised road junctions, up to where it lands or
meets a pin: a ground junction, a dead end, a bus stop, a place entrance, rail on or over it, an
overpass, a footbridge over it, a tunnel, and on a footbridge a stair landing or any walk junction
(stairs stay stairs). Inside it the surface starts from the ground and is raised to (1) clear what
lies under each point by its deck (0.8 m under a road, 0.36 m under a footbridge's paving): open
water by its navigation clearance over the water's drawn surface, a lower road or junction by 4.7 m
over its surface, track at grade by 6 m; (2) one deck: no lower, between two raised points (needs or
held decks beside it), than the lower of them (the upper envelope over a spanning tree of the
structure, cut where loops are raised); (3) ramps at 8%, 4% on a motorway (DMRB CD 109 Table 5.1),
6% (DIN 18040) on a footbridge and on a road bridge with footways beside it, onto the approaches
where it must. A pin caps a ramp at the steepest grade that still clears everything (reported as
`steepBy` in `cityHeights(...).clearance`). Past 1 in 2 (`wallGrade`) a ramp is a wall: where a road
beneath asks for it, that road's clearance is given up down to what the pins allow at 1 in 2
(`cappedBy`, `cappedM`), and the bridge keeps one profile; where the water asks for it, the bridge
keeps its grade profile (`heldBy`). Water is cleared out to the first sample past its drawn edge.
Kinks are rounded over 5 m either side without falling below what the deck clears or ramping
steeper. So a layer's 5 m deck over a river already below its
bank comes down, and a deck through a road under it goes up. The footways beside a road bridge
(within a 2.5 m pavement and their own width of the kerb, over the same water) stand at least as
high as the road abreast (`cityHeights(...).walks`, by walk link). `gradeAt` reads the new profile
where there is one, and 3D walkers on those links stand on it.
TASK-519 (render only): a footway or path at grade in a river's corridor (on the drawn water's
bank or within its mean width, 5 to 14 m, of the edge) that passes under such a deck with less
headroom than it needs (2.5 m on a path, 2.3 m on a footway) dips toward the water
(`profileBankPaths`): to the deck's underside less the headroom, never below the water + 0.6 m,
ramping at 6% and capped by pins (dead ends, other walk junctions, stairs, entrances, roads at
grade); a bank path joining the dip carries it, so paths meet at one height; a dip winning under
0.3 m of headroom is dropped (`bankMinGainM`); every such crossing is reported
(`cityHeights(...).bankPaths`). Its paving below the ground opens the ground through a stencil
between retaining walls, and walkers on it read `bankWalkAt`.
TASK-520 (render only): a walk link at grade that meets a surface TASK-518 raised (a sidewalk, road
or junction on a bridge's approach) carries its height in (`profileRampJoins`): down at 6% (DIN
18040) to the ground, steepened up to 1:12 where a pin (stairs, an entrance, a dead end, a road or
junction at grade, a deck over it) is nearer, rounded over +-5 m; what even 1:12 cannot reach is
met short and reported (`cityHeights(...).rampJoins`). Raised over the ground it stands on retaining
walls; where the drop reaches 1 m a railing runs along them down to a 0.5 m drop; walkers on it, and on 518's lifted sidewalks and crossings, read
`rampWalkAt`.
`laneHeightAt` keeps the grade profile: the simulation, archives and traffic are unchanged; only the
drawn surface, labels, picking and walkers read the bridge profile.

`CParking` carries canonical identity/kind/access/capacity, owner place index (`-1` when
unowned), centroid, entry/exit connector indices, initial occupancy fraction, resident count
and the source facility for inspection. An unowned garage connector has `place: -1` and a
parking index. Implicit entries share their place's connector indices; explicit entries
are separate. Garage entries obey ordinary road/lane/position validation and route access.

TASK-101 resolves `CRoad.access` for every class. `zone[classIndex]` is `-1` outside local
access zones. For each class, destination/private roads connected through either shared
endpoint form one zone, independent of travel direction; mixed destination/private rules
join the same zone. Zones are assigned deterministically in compiled road order. TASK-104 keeps each lot's aisle
zone separate from non-lot roads and other lots, even when the adjoining street is private.
An aisle listed by overlapping facilities belongs to the first facility in compiled id order
for zone assignment. Thus a neighbouring private-road origin cannot grant aisle access.
TASK-294 (`src/network/zones.ts`): a pocket, a component of a class's open roads (`yes`, a
lane the class may use) other than the largest that a car reaches only through zones, becomes
a zone too, numbered after the others; roads carrying a gateway's connector join no pocket.
Zones and pockets are ranked by the fewest zones a car passes from the open roads outside
pockets (a pocket counts none), and each reaches itself and what the zones and pockets it
touches on those ways in reach (`zoneReach(compiled, class)`, derived). A zone the outside
touches reaches only itself, so a lot on a public street, a private street beside a lot and a
city without pockets keep their rules; a lot or street only another zone reaches, and a pocket
behind "Anlieger frei" streets, take the zones on their way in.

TASK-104 derives `CompiledCity.lots?: CLot[]` only when lots exist. Each lot has its
facility id, entry node ids, aisle road ids, `stalls` and `stallCount`. A stall stores `position`, `heading`,
`widthM`, `lengthM`, `aisleRoad`, `positionM` along that canonical aisle, and four `corners`.
Capacity remains the canonical facility value; derived geometry is never saved. Both sides
of each physical aisle are sampled at 2.5 m pitch for perpendicular 2.5 × 5 m bays; a
one-way aisle at most 4 m wide uses 60-degree bays and the corresponding pitch. Bays are
kept wholly inside the lot and clear of road/junction surfaces, exclusions and earlier bays.
Six metres at aisle ends and around entry/junction nodes remain clear; TASK-432: at a junction of
the lot's own network inside the lot (`CNode.lotInterior`: its aisles meeting each other or its
drive, or an aisle cut at a private drive's kerb) the junction outline or the drive's surface is
the clearance, and a row starting there slides its first bay up to the corner (0.25 m steps).
Such bays must not cut a bay or an entry off (`circulationBlockers` in `lot-paths.ts`): a bay
within six metres of that junction is left out where it stands on the circulation the lot has
without those bays (an entry's approach or link, an aisle, a bridge or another bay's link) or
where no entry then reaches it; where an entry is still lost, a bay of such a row on that
entry's way in as the empty lot has it is left out too. The lot's own connectors are taken from
its source here, since its facility is compiled after its bays.
Facility, road and
bay ordering is deterministic. Building exclusions are saved with lots so disabling display
surroundings never changes compiled stalls.

TASK-103 compiles lots and roadside facilities into `CParking`. `parkingSpaces` is a dense,
deterministic array: each space has its facility, lane, lane station, centre pose, dimensions,
layout, connector and manoeuvre flag. Facilities carry space indices. Strip slots have
derived, facility-local entry/exit connectors. TASK-118 ends a lot road
route at a canonical entry or the end of a mapped aisle lane; stalls share these entries.
Lot simulation capacity equals the reachable generated stall count. A lot without mapped
aisles gets a derived grid of stalls clipped to its polygon and saved exclusions, without
inventing vehicle roads.
TASK-118 adds `CLot.circulation`: local nodes, edges and adjacency, one access
node per stall, and entry connector nodes with precomputed shortest-path distances and
predecessors. Mapped aisle lane centrelines and their existing joining curves are read-only
geometry inputs, retaining every split section. Generated row gaps and short visible bridges
between disconnected aisle ends stay inside the polygon and clear of stalls and exclusions.
Bridges join the closest disconnected pieces without crossing another path. This handles
lots whose adjacent access spine lies outside their mapped polygon. Generated rows leave end
circulation gaps; shallow layouts retain their paint but cannot admit cars without a reachable driving gap.
Entry links may cross the lot boundary from the street and never cross stalls. An entry
prefers a link clear of exclusions; only when none exists may it pass under a building
exclusion, a courtyard reached through a building passage (Munich `pk:2037`, Sindelfingen
`pk:1475`). A stall's access point joins the nearest aisle point over a clear link of up to
5 m (one stall length), so a single row beside its aisle is usable.
TASK-432: in a lot where an aisle meets the lot's drive at a junction inside the lot, that
junction joins the aisle's pieces to the rest, so a one-way aisle's dead end (nothing leads into
its start, or out of its end) takes its own shortest clear bridge to another aisle end, as the
separate piece it was before the join did.
`lot_stalls_unreachable` reports stalls without both an inbound and an outbound path.
A bay retains its physical lane/station separately from its admission connector; curb
openings and lamps continue to use physical bay access. No circulation edge enters the
vehicle router.
TASK-152: a reachable bay whose access point lies in the band of a car lane that carries one
of the bay's own exits (a mapped aisle road, or a street its generated row adjoins), so that its
drive-out would run inside the exit lane, gets an optional `departure`: an `out`
connector `c:<lot>:depart:<stall>` at its own station on that lane, when a car can legally
reach the public network from there (parking egress, access zones included). On a two-way
aisle whose near lane cannot, the opposite lane of the same physical aisle within 5 m is used;
a one-way lane is never reversed. Departure connectors are appended after every other
connector, have no walk anchor and belong to no entry list, so admission is unchanged.
TASK-156: a bay whose access point lies in the band of one of its lot's aisle lanes that carries
none of its exits (Munich pk:2050, beside the dead-end half of a two-way aisle) gets the same
departure on that lane or the same aisle's opposite lane, only where a lane car from there
passes every one of the bay's exits by legal movements on the lot's aisle lanes and the exit's
own lane. A bay with an exit no lane car reaches (pk:2056's mapped portal onto r:669) keeps its
lot drive-out.

TASK-149 adds optional `ParkingFacility.mappedPortals` for source-proven accesses on an
unsplit approach street. `entries` retains its meaning of nodes actually shared by the
vehicle graph. A mapped record names the facility's own connector, its directed aisle and
that aisle's matching start (`in`) or end (`out`) node. There is at most one record per
connector/direction; a bidirectional connector may name different inbound and outbound
aisles. Invalid, deleted or cross-facility references produce `parking_invalid`, not a
compile exception. Legacy projects omit the field and keep their existing circulation.
Road split/merge remaps aisle membership and downstream exit records; deleting an aisle or
street removes dependent portal references. Merging across an actual mapped mouth is
rejected until that access is removed, since silently removing its source node would detach it.
The street connector begins a fitted, direction-specific approach along the mapped throat;
the approach is kept separate from the internal graph, preventing a path from
borrowing an adjacent exit throat. Source aisle edges are directed for typed lots; departure
distances search their reverse graph. Generated circulation and legacy lots retain
bidirectional edges. Clear bay manoeuvres can reach either direction of the same physical
two-way aisle, without adding a reverse edge to any one-way aisle. Source aisle vehicle classes and access restrictions also
apply to route arrival, parking choice, initial stock and departure. Typed records persist
through ZIP/JSON; inference markers are not used to recover site identity.

Within a selected lot with mapped portals, arrival choice compares the existing deterministic
street-route costs of its eligible entries and uses the cheapest, retaining canonical entry
order on ties. Facility ranking, class/purpose permissions, reachable-space and departure
checks, and seeded stall choice retain their existing rules. The chosen route is reused;
legacy lots, garages and roadside strips retain their entry ordering.
An exact bay claim survives a live edit only while its current entry still permits the
vehicle and reaches that bay, and the required departure remains usable. A stable bay ordinal
alone does not retain a claim; changed access releases it through ordinary claim accounting
before the car makes its next parking choice.

A lot with one known aisle grade excludes only road/node obstacles at that grade; unknown
or mixed grades retain all obstacles. Source building exclusions remain obstacles. A mapped
lot whose aisles are entrance stubs entirely outside its polygon may infer interior rows
when those stubs provide no bays, retaining the actual throat paths. An interior mapped
aisle, a tiny lot, or a full/obstructed lot does not trigger this fallback. No public vehicle
road is invented or split by these portals.

TASK-149 shared-mouth admission: an arrival targeting a lot mouth leaves the existing spawn
clearance upstream while a departure from that same lot is committed to an overlapping
street station. A departure waits in its bay when that arrival is already too close to yield
with normal braking. Ordinary through vehicles retain their road priority; the rule changes
neither the street graph nor public junction arbitration.

`strips` carries pavement polygons and space indices outside the unchanged carriageway:
bands are 2/4.5/5 m wide. Sidewalks offset outward beside these bands. Vehicle roads, lanes,
nodes, movements, conflict geometry and existing connectors retain their original data.
TASK-119 uses a strip's mapped `ring` directly as `CStrip.polygon`. At each slot's centreline
station, the curb lane's normal intersects the ring; the widest outward interior interval
supplies the slot centre. Stations with no interior interval produce no slot. Both renderers
consume this same band and slot geometry.

TASK-126 derives optional `CompiledCity.rail` after walk compilation, in `network/rail.ts`.
Dense nodes list incident track indices; dense tracks carry canonical identity/geometry,
endpoint indices, cumulative metres and length. Directed continuation pairs connect different
tracks only at a shared node and at deflection <=30 degrees: shallow turnout branches connect
to their stem, while branch-to-branch reversals and sharp corners do not. TASK-202: two tram
tracks at a node tagged as a switch connect at deflection <=45 degrees, since a tight street
turnout's mapped chord turns further; an untagged node stays at 30 (a crossing). Buffer stops have
no continuations. Geographic crossings never create rail connectivity; explicitly shared nodes
may join grades at mapped abutments. Components report physical track connectivity, including
branches that cannot be traversed directly. Same-grade road/track intersections carry road ID,
track index, position and metre station on both polylines. They are derived from current road
geometry, so deleting a road drops only its crossing records. No car/walker control reads them.

TASK-136 additionally derives `RailGraph.facilities` from mapped road crossings. Pedestrian
nodes, unmapped geometric intersections and bridge/ordinary tunnel tracks produce no road equipment.
Covered passages remain at grade, using the shared physical `trackGrade` classification.
Ground tracks remain at grade even with `layer=-1` (TASK-132). Facilities associate only with
roads matching known `roadOsmIds`; geometry cannot override contrary OSM topology. Older
metadata without source-way IDs can associate geometrically. Adjacent track crossings group
only along a common source road, within 22 m and 2 m across its axis. Incoming directed road
arms alone get equipment; placement follows straight predecessors up to 100 m to leave a wide
junction. The full marking segment clears running tracks by 3 m; posts stand on the driving
side, at least 0.8 m outside the carriageway and 0.4 m clear of compiled road/junction surfaces.
No safe placement means no approach equipment. `compileRail(city, compiled)` uses those
surfaces; standalone `compileRail(city)` derives approaches without the surface check.

TASK-127 marks degree-one, non-buffer nodes within 0.1 m of the geographic bbox as boundary
ends (synthetic cities use their rail extent); a polygon import (TASK-198) uses its
`geo.boundary` ring instead of the bbox. `network/trains.ts` builds oriented paths through
the compiled continuations only. Preferred direction is binding; untagged parallel running
tracks within 12 m favor right-hand operation. Route search penalizes service tracks and
opposing parallel geometry, rejects paths with more than 15% against that geometry, and keeps
the longest station-serving paths first, excluding duplicated directed sections. Station rail
platforms classify S-Bahn routes; other running paths are main line. A route ends at another
boundary, never at a switch or an arbitrary dead end. Owner-approved exception (2026-11-10):
Sindelfingen has no permitted boundary-to-boundary path; there, boundary-to-buffer services
stop with their nose at the buffer, dwell 40 s, and reverse back to their boundary. They never
reverse at a switch, and preferred-direction tracks cannot carry a reversing service.

The derived timetable is cached by rail graph identity, outside `CompiledCity` and simulation
state. Defaults in one module: S-Bahn 240 s / 135 m / 80 km/h, main line 360 s / 200 m /
100 km/h; tagged track speeds override these. Route-ID hash offsets are deterministic. Motion
uses 0.8 m/s² acceleration/braking and 40 s platform dwells with the train's middle at the
projected platform middle. A periodic reservation table reserves every occupied section from
nose entry through tail exit, including adjacent cycles. Conflicts delay departure outside
the boundary. The nominal cycle is 720 s; an overloaded network lengthens that cycle until
all requests fit, reporting actual rates and boundary waits in `trainCensus`. Terminal services
reserve each section through their return, conservatively. `trainsAt(rail, timetable, timeS)`
returns whole-train occupancy and articulated car poses without frame history. Arrivals are
the timetable departure plus each route stop's `arrivalS`, repeated by `periodS`; terminal
services include station visits on both legs.

TASK-138 reuses that motion, reservation and pose representation for an independent synthetic
tram timetable (`network/trams.ts`). `RailGraph.tramStops` carries the canonical stop islands.
Only tram sections with permitted continuations between extract boundary ends (or a lawful
buffer return) receive service; disconnected fragments, depot tracks and closed loops without
boundary entry remain excluded and reported by `tramCensus`. TASK-198: trams may run over
`service=siding` and `crossover` tracks (lines joined in the street, as Freiburg's
Rotteckring), at the service-track cost; `yard` and `spur` stay depot tracks. A tram route
keeps to its own track of a pair (no wrong-way share, where trains allow 15%), and each
boundary entry takes the reachable exit that turns least off the straight at the junctions it
passes (nodes of three or more tracks, heading 15 m before to 15 m after), so a line runs on
across the centre rather than to the nearest edge. Tram routes may share directed sections; a
shorter one is dropped only when a longer route already serves all of its track, and the
reservations keep their bodies apart. TASK-202: a mapped halt that no entry's straightest line
passes still gets a route when a tram can pass it from one boundary end to another on its own
track: of the cheapest paths from each entry through the halt to each exit, the route serving
the most unserved stops, then the one turning least, then the shortest, is added (its id gains
` via <stop>` if an earlier route has the same ends), until no route adds a stop. Stop attachment projects
the mapped halt onto its named section and places the tram centre half a body length before
it along the connected route, so its nose meets the halt marking in either travel direction.
The centre may lie on a preceding section or outside the bounded extract; canonical halts stay
unchanged. Buffer returns generate a separate reverse motion leg so the new leading cab meets
each reachable halt, excluding return visits already behind that cab at turnaround. Attachment
never uses geographic track proximity or jumps between fragments. Defaults are a 36 m articulated tram (four 9 m sections), 50 km/h
ceiling (lower mapped limits apply), 1 m/s² acceleration/braking, 25 s dwell and 360 s nominal
headway. Synthetic direction labels name the final served stop toward the city edge; mapped
line labels are not presented as mapped route destinations. The existing train-only timetable
and its hash stay unchanged. `railTimetable` combines both services on their least common
period, repeating departures at each original cadence and retaining train route indices.

TASK-454: where the rail graph has `lines` (5.8), both timetables are built from them instead, trains
and trams each in the order of their ids: the same motion, reservations and route ids, the departures
asked for at each line's `fromS`. `src/transit/rail-operations.ts` writes the derived service once as
generated lines, a line a route, and that gives the derived timetable again, hash and all; the ten
bundled archives hold them. With one difference: where two train routes run on the tracks of one
platform against each other, and the rail map has another track of it that joins a route's own way at both ends, over running tracks, sidings
and crossovers no route uses and none against its direction, the route that has it on its right hand
takes it (the same calls; every other route stays), and the two ask to depart by their ids' offsets
again. Of the ten cities that is Freiburg's Hauptbahnhof alone.

TASK-457: even headways on a shared trunk are common practice on branching tram and metro lines:
the branches serve different destinations while together providing frequent, evenly spaced service.
See the [Transit Capacity and Quality of Service Manual, ch. 2](https://onlinepubs.trb.org/onlinepubs/tcrp/tcrp_rpt_165ch-02.pdf#page=39)
and [Gkiotsalitis et al. on coordinating shared rail corridors](https://research.utwente.nl/en/publications/an-exact-optimization-method-for-coordinating-the-arrival-times-o/).
The stateful timetable finds a line where served routes leave the same directed trunk at a facing
switch. It also finds trailing switches where routes with different origins or destinations
join a directed trunk.
A loop between the same ends is not a branch. Trams use the direction of the served routes, not a
new inferred route. For other rail, every movement through the turnout needs mapped direction
information. A stem used both ways is not scheduled as an ordered trunk.

For equal, regular run counts, the slot is the branch headway divided by the number of routes
sharing the trunk, aligned by planned travel time to the common block. The first requested
departure anchors a split. Feeders take free slots at merges, without moving an earlier trunk's
slots. Unmatched counts, irregular headways and incompatible slots are not retimed at that switch.
At eligible merges the planned order of noses entering the block binds, including across the
period boundary. The deadlock check must keep a late predecessor's approach clear as well as
checking the trains already on the map. In the bundled cities only Freiburg's trams qualify.
Routes, speeds, stops and crossing facilities are unchanged. Riders and boards read the same
schedule as the mover. The default timetable does not read branch slots.

`trainPoseAt(rail, table, departureIndex, cycle, ageS)` and `trainPositionAt(route, ageS)` expose
per-occurrence service-age sampling for the crossing controller without wall-clock state.

TASK-132 derives each track's height profile, `railHeights(compiled, roadGrades, nodeGrades)`
in `network/rail.ts`, cached by rail graph identity outside `CompiledCity` like the timetable.
Tags decide the grade, not `layer`: `covered` track is at grade; a tunnel's rail top lies at
-7 m (a 4.5 m train under 1 m of structure and 1.5 m of cover) and 5 m deeper per layer below
-1; a bridge deck at 5 m per layer, raised to clear every lower road it crosses by 4.7 m,
every lower non-tunnel track by 6 m (overhead line) and (TASK-509) every open waterway by its
navigation clearance, each under a 1 m deck; any other track,
whatever its `layer`, at grade. Profiles are sampled every 2 m over the whole graph. Pins hold
0 m: switches between non-structure tracks, level-crossing nodes, covered track, ground-track
samples on a road or junction surface at grade or above (one sample beyond each edge), within
4 m of a crossing with a non-tunnel track away from shared nodes, within 5 m of a served
platform's extent, and a structure's single-track end node mapped at layer 0. A structure's
level is first clamped within the 4% (trams 6%) cone from the nearest pin; then every pin and
structure sample bounds the profile above and below by its cone, and each sample takes its
track's level (0 at grade) within those bounds, or their midpoint where two structures are too
close for both (the bounds cross). So ramps lie on the ground-level side of a portal or
abutment unless a pin is too close, and then continue inside the structure; no sample-to-sample
slope exceeds the track's limit. Heights are rounded to micrometres. Portals are structure ends
at a node shared with another grade (or a pinned single-track end). Nothing here enters
routing, demand, the timetable or simulation state.

### 5.1 Lane layout

- Let `W` be the sum of a road's lane widths. Lane `i` runs parallel to the centerline at
  lateral offset `lateralOffsetM - W/2 + sum(widths before i) + widths[i]/2`, positive to the
  right of travel. The right-hand normal of heading `(dx, dy)` is `(-dy, dx)`.
- Offsetting a polyline uses per-vertex miter joins with the miter length clamped to twice the
  offset; sharper vertices get a bevel. Good enough for a cartoon look. As merged (TASK-082,
  `src/network/corridor.ts`), network geometry no longer uses it: the roads of one corridor
  that share a source centerline share one reference line, resampled by curvature (points
  under 0.2 m apart dropped, spacing at most 1 m where the radius is under 30 m and 5 m
  elsewhere, endpoints exact). Every lane centerline, lane edge, road edge and taper is an
  offset of it by arc length, so station s of each lies on the reference normal at station s.
  Where the corridor's outermost offset exceeds the radius on the inside of a bend the
  reference line is eased into a fillet that keeps the offset (bounded; a `reference_eased`
  info when it leaves the source by over 5 cm). At a continuation joint (two roads meeting
  end to end, setback 0, turning at most 45 degrees) both reference lines take the bisector
  as their tangent at the node, the node point exact, and ease back to the source over 10 m or
  what a 30 m radius needs (at most half the road), so lanes and edges meet without a step.
  `CRoad.reference` and the stations of its lane vertices are kept; `CRoad.surface` keeps its
  left-edge/right-edge layout, checked as one clean ring with `clipper2-ts`, and
  `CRoad.corridorSurface` is the clipper union of the corridor's road surfaces (for TASK-083).
  Inside TASK-071/080 transitions lanes follow the lane block's own line.
- Default `lateralOffsetM` for a two-way street made of two roads with one shared geometry:
  `+W/2` of each road under right-hand traffic, `-W/2` under left-hand traffic, so the two lane
  blocks sit side by side. One-way and divided carriageways use 0.
- At each node, `radiusM = max over incident roads of (W/2 + |lateralOffsetM|) + 1.0`. Lanes
  are trimmed by `radiusM` at each end along their road. A road shorter than `2 * radiusM + 5`
  is trimmed proportionally to keep at least 5 m and gets warning `road_too_short`.
- `CRoad.surface` is the union outline of the lane block, for rendering only.
- TASK-061 (junction geometry): the single `radiusM` becomes a per-road-end setback. At a
  node with three or more road ends, or two ends that are not sections of one street, the
  setback of a road end is the distance along its centerline from the node to the farthest
  intersection of its lane-block edges with the lane-block edges of the two road ends
  adjacent to it in angular order, plus 1.0 m, with a floor of `W/2 + 1`; where adjacent
  edges do not intersect (nearly parallel ends, as at a ramp merge) the setback is the floor,
  and a setback is never more than `max(floor, 10 m, the widest neighbouring road end's half
  extent + 1)` (`SETBACK_CAP_M` = 10): at an acute approach the lane blocks overlap beyond
  the cap and the junction surface covers them, rather than holding cars ever farther from
  the junction on a movement that blocks every conflicting one for its whole length (lead
  decision at the TASK-061 review, after the Munich morning lost 40 percent of its completed
  trips to 50 to 115 m movements). The cap stays: with conflict zones (TASK-064) and timed
  reservations (TASK-065) the uncapped Munich morning still completes a quarter fewer trips,
  because uncapped setbacks cut acute approach lanes to stubs (4.8 m where 41.5 m stood) and
  remove their queue storage. Acute approaches are to be realigned instead (B31). Where a car
  waiting at such a lane's end would stand in the other block, its stop line moves back instead
  (TASK-471, section 8's stop positions); the cut stays.
  A node with two ends of one street has setback 0: the road draws and drives through.
  Lanes are trimmed by their own road end's setback; `road_too_short` keeps its rule with the
  two setbacks in place of `2 * radiusM`. `CNode.radiusM` stays as the largest setback, for
  picking and the spatial index; `CNode.setbacks: number[]` (by incident road order) and
  `CNode.outline: Vec2[]` are added. The outline is the closed polygon of the road-end edges
  joined, between two adjacent road ends, by a curb arc: a circular arc tangent to both outer
  lane edges with radius `min(8 m, half the gap between them)`, sampled every meter.
  TASK-061 clarification approved by the owner on 2026-11-04: intersections use the
  road-end tangent edges; angles within 5 degrees of parallel use the floor. Opposing
  carriageways of a street form one angular arm. Through cuts share the offset miter at
  the seam. Fixed `0.4 * chord` movement curves can escape the curb boundary at unequal
  cuts or irregular imported nodes. Only at those nodes, extend the outline to the convex
  envelope of the curb outline and sampled movement surfaces; preserve setbacks and
  movement curves. Other junctions retain their curb arcs. T20 reports canonical imported
  road-body overlaps separately and requires zero remaining junction-end crossings;
  this task does not repair duplicate or coincident source carriageways.
- TASK-063 (junction surface, replaces the convex envelope above). Walking the road ends in
  angular order, the outline is: the trimmed end of one road end, then from its outer corner
  a curb fillet tangent to that road's outer edge and to the facing outer edge of the next
  road end, then the next trimmed end, and so on, closed. A fillet's radius is the largest
  value up to 8 m that keeps every movement surface between those two ends inside the
  outline (0.1 m tolerance); where no radius does, the join is the straight line between the
  two corners, extended outward along both edges to their intersection when a movement
  still escapes. No convex hull. An acute pair whose setback was capped (the two facing edges
  intersect beyond the trimmed ends) is a gore: between them the outline runs out along the
  first end's facing edge to the gore tip, where the facing edges meet, and back along the
  second's, so the surface covers the overlapping lane blocks and their markings. The result
  is a simple polygon whose boundary is smooth (tangent-continuous) from each road edge into
  the next except at gore tips. Once the cap is lifted a gore tip coincides with the trimmed
  corner and the rule reduces to the fillet.
- TASK-071 (lane continuity). A continuation node is an uncontrolled node whose movements are
  all through, merge or diverge, with every road end within 30 degrees of one axis: a road
  splitting into branches (5 lanes into 3 + 2), branches joining (3 + 2 into 5), a narrowing
  or a widening. Branches joining into fewer lanes than they bring (an on-ramp without a lane
  of its own) are not a continuation: the merge keeps its junction and a movement long enough
  for gap acceptance. At such a node lanes sit side by side across the node instead of each road
  being centred on the node:
  - The trunk (the one road on its side of the node) keeps its lanes. The branches on the
    other side are ordered left to right across the axis, and each takes the slice of the
    trunk's lane block that its lanes connect to through the movements; its end at the node
    gets the lateral offset that puts its lanes exactly where those trunk lanes end.
  - From that end offset the branch eases back to its own `lateralOffsetM` over
    `taperM = min(60 m, half the road)` with a smoothstep, so its lanes leave the trunk's
    line gradually. `CRoad.startOffsetM` and `CRoad.endOffsetM` carry the end offsets (0
    where nothing changes); lane polylines and `CRoad.surface` follow the varying offset.
  - Setbacks are 0 and the outline is empty at a continuation node; every movement there is
    a straight join of coincident lane ends, as at a through node, so the road reads as one
    continuous surface with no pinch.
  - A lane with no through continuation at a narrowing (a dropped lane) keeps its polyline
    and its simulation behaviour (vehicles change out before its end, section 8) but is drawn
    narrowing to zero width over the last `taperM` of its road; a lane added at a widening
    is drawn growing from zero over the first `taperM`. `CLane.taperStartM` and
    `CLane.taperEndM` (0 when none) carry the lengths.
- TASK-074 (junction shapes, refines TASK-063 for ordinary junctions). Measured first: per
  node, the area where two road surfaces of the node overlap outside the outline, outline
  self-intersections, movement surfaces escaping the outline, road-end edges off the
  outline, the largest tangent turn where a fillet meets a road edge, and corners sharper
  than 30 degrees that are not gore tips. The shape follows SUMO netconvert's node-shape
  computation: each road end's setback is where its curb lines meet the facing curb lines of
  its angular neighbours (plus the fillet's tangent length), not a single radius per node;
  with the 10 m cap kept, the part of a capped pair's overlap that the setbacks cannot
  remove is covered by the outline (the TASK-063 gore) rather than left as two road
  surfaces drawn over each other. Continuation nodes are unchanged. Acceptance and the
  measures are T27.
- TASK-078 (curbs, B32). The drawn curb is separate from the setback. For each concave corner
  between two angular neighbours at a node with an outline, a curb apron fills the corner with
  an arc tangent to the two roads' facing edges, radius by the lower-ranked road's class
  (service and residential 6 m, tertiary and secondary 9 m, primary, trunk and ramp 12 m; TASK-432:
  1.5 m where a lot aisle is the lower-ranked road or of equal rank, `LOT_CURB_RADIUS_M`),
  shrunk until its tangent points lie on those roads (within their first 40 percent) and the
  apron overlaps no other road's surface and no other apron. The apron is the region between
  the two edges and the arc outside both road surfaces; `CNode.curbs` carries the polygons
  (empty at continuation and through nodes), drawn in the junction colour with the node area.
  Setbacks, outlines, lanes, movements and the simulation are unchanged, so lane storage and
  every benchmark hash stay as they are. Gores (acute capped pairs) get no apron.
- TASK-083 (junction polygons, geometry rework stage 3; replaces the TASK-063/074 outline and
  the TASK-078 aprons at ordinary junctions, whose code is deleted; continuation and through
  nodes unchanged). Road ends in angular order form approaches: consecutive ends of one
  `corridorId` within 20 degrees approach together. Each end is cut square to its own
  reference line where its edges first meet a neighbouring approach's facing edge at a
  concave corner, plus the tangent of a 1 m radius, with the `W/2 + 1` floor and the 10 m cap
  (TASK-061's farthest crossing for acute neighbours whose edges never meet; shadowed ends as
  TASK-074). Through roads: an incoming and an outgoing end within 30 degrees of opposite and
  of the node's highest class keep their alignment; within 20 m of the node (at most half the
  road) both reference lines become one cubic across it, used only where it passes within
  2 m of the node, and their through movements follow it (5.2). `CNode.outline` is the
  `clipper2-ts` union of a fan over the cut corners, each through road's surface across the
  node, the corner pieces between neighbouring approaches (a curb arc of the lower-ranked
  road's class radius, 6, 9 or 12 m, tangent to both road edges and running along them
  beyond the cuts; a gore over a capped acute pair's overlap; a tangent arc at an outer
  corner beyond 180 degrees), S-curves tangent to both edges where two ends' edges run on into
  each other, a cap at a dead end, and every movement surface; curb circles are cut out so
  the boundary follows the arc. `CNode.curbs` is removed. The importer's realignment (13 step
  12) groups road ends by `corridorId`, so a street's carriageways are one arm there too.
- TASK-089 (split converging carriageways; owner decision: split the node geometrically,
  not the network). Where an incoming and an outgoing carriageway of one street meet a node
  within 45 degrees (60 for a crossing's arms), each gets its own end beside the node: its
  median-side edge a quarter metre off the node point, held over the junction mouth and eased
  away from the node (monotone, over the TASK-080 taper), and pushed apart no more than the pair
  actually overlaps. Lanes are laid out from the reference line plus the per-road shift profile
  `CRoad.startShift`/`endShift` (sampled every 0.5 m); cuts, curbs and the polygon follow the
  split ends; each direction's carriageways cross the node as a forced through pair; the median
  reaches the junction edge, and opposite carriageways side by side draw their touching edges as
  a solid double line. Movements, ids and routing are as imported. Divided pairs keep their
  median across a node (B43).
- TASK-092 (corners, B48, B51). Every corner between neighbouring arms gets a curb of at least
  its class radius (TASK-083's table), shrunk only where the arms leave less room and not below
  2 m without a named reason (T42.1); curbs are edge-following cubics that leave and meet the
  road edges along them (TASK-089), reaching at most half of each arm. A split pair's median
  ends in a half-circle nose at the junction edge. The audit's measure 10 (corner sharpness:
  a missing or degenerate curb, or a turn over 30 degrees between 0.5 m samples) checks it.
  TASK-131: where the edges' lines meet far behind one cut and just behind the other (an arm
  meeting a group's short inner road, n:638's members), the arc's tangent point on the far edge
  lies on that edge's line behind its cut, and the curb runs straight to it from the cut corner
  (limit `far`). A curb's cut region is closed on its far side along the corner's bisector, and a
  dead end's cap is joined to every end's cut.
- TASK-093 (one street's carriageways, B49, B45, B47). A second OSM way of a carriageway (the
  importer pairs one partner per road) joins its pair's corridor after realignment, so
  realignment and relaxation are unchanged; TASK-089's jog rule measures the lanes that
  actually join; shallowly converging pairs stay attached to the node instead of opening a
  lens. Median voids between one corridor's carriageways running between the same two nodes
  close to the 0.5 m median where they are narrower than `ATTACH_GAP_M` = 15 m (TASK-095
  salvage, B54; 3 m before), eased where the source median widens past it; a pair opening at
  more than 20 degrees from where it ran together parts there. `MEDIAN_VOID_M` = 3 m remains
  only for the junction-mouth hold of shallowly converging pairs (`continuity.ts`). Where a road's lane
  count or directions change across a two-arm or through node (a one-way continuing as a
  two-way street), the road with fewer lanes shifts so its lanes continue the matching travel
  direction's lanes (within 0.1 m at the node), eased over the TASK-080 taper; a direction of a
  two-way street is never shifted (TASK-131: also where a carriageway continues into one at a
  node of its own; that node stays a junction), and a shift steeper than 1 in 4 is not applied.
- TASK-099 (attached carriageways, B54; removed by TASK-131: nothing called it, and the
  owner's TASK-131 decision keeps OSM geometry). After `separateDual`, `attachCarriageways` pulled one
  corridor's two carriageways together until their lane blocks meet at the 0.5 m median: the
  gap is measured between the blocks' median edges along rays, the pull is smoothed so it never
  undershoots and fades over 15 m from every chain end, and at a lane-count joint it follows
  the network's lane blend. Where a TASK-083 through alignment continues one carriageway, that
  one keeps its imported line for 20 m from the node and the other takes the whole pull. It
  applies only to the corridors named in `ATTACHED` (two in Munich). `convergingShifts`
  follows the actual shortfall where source lines already run attached, and an attached pair
  whose edges cross past the cuts ends its gore in a rounded nose (`junctions.ts`).
- TASK-101 retains access boundaries during import, which can split these chains differently.
  The two named attached corridors keep that treatment before dual separation is considered.
  Dual separation tests crowding against the shared arm axis. Converging shifts measure the
  width and offset of the chain segment reached, blending the narrow side of a lane-count
  joint over its existing taper. When both ends converge, each junction caps its demand at
  the gap minimum and retains that residual; the far junction supplies the remaining shift.
- TASK-080 (short transitions, B37). Every taper of TASK-071 (a branch easing to its own
  offset, a dropped lane narrowing, an added lane growing) takes
  `taperM = min(half the road, clamp(0.4 * speed limit in km/h, 15 m, 40 m))`: 20 m at
  50 km/h, 40 m at 100 km/h. B36: splits and merges outside the continuation rule (an angle
  over 30 degrees between a branch and the trunk axis while the lanes still run side by side,
  or an absorbing merge, which keeps its junction and movements) draw as lanes continuing side
  by side with dividers to the point where the branches separate, and an absorbing merge's
  outer edge as one smooth taper over `taperM`; a change to which nodes are continuation
  nodes is allowed only where every movement stays as compiled.
- TASK-431 (refines TASK-080). Branches have parted once their own lane blocks stay clear of each
  other for the taper's length (plus the cuts, side by side); where they meet again farther out is
  not that fork. Where a branch leaves the node's straight ray by more than a lane width (3.5 m)
  while it is held, the continuation's branches follow the ray bent onto the mean of their own lines
  instead; a fork that shares a trunk lane does so only where that lane's split, over the whole
  speed taper, is over by the parting and all its branches are one-way.
  TASK-449: where the branches have all the trunk's lanes between them and one has most, it is bent
  onto that branch's own line (the road the others leave or join), as TASK-221's carried windows are.
  Outside the continuation rule (TASK-080's side-by-side blocks) the block follows the line of the one
  branch that has the trunk's street name (of unnamed roads, the trunk's class), its whole lane block
  at the median-side edge and more lanes than the others, where the branches have room to part and
  ease over the whole speed taper. A fork where one branch is a direction of a two-way street follows
  that direction's own line, so it parts the other branch from the street, not the street's two
  directions from each other. TASK-498: not where that line holds the other branch more than a lane
  width farther off its own place than at the node (an S); a side-by-side block holds only the
  branches whose own blocks overlap past the cuts (one that holds not the median-side branch lies on
  its branches' mean line), and its ease, along the street's line or else the mean line, must bend
  the lanes no tighter than a 6 m kerb beyond the lines it blends, else no block. At the import, a
  one-way trunk whose lanes are a through road's and a slip lane's together, untagged and unplaced,
  is placed so the through lanes run straight on and
  the gained or dropped lane is the one that ends, above ground only (TASK-449), and a guessed width
  of two ways mapped beside each other narrows toward the mapped spacing while every lane keeps the
  narrowest width a tag may give its class (`taggedLaneBounds`), so lane counts, the direction split
  and a two-way street's centre line stay; where the spacing cannot hold that, the guess stays.
  Airport service roads closed to cars are excepted (TASK-439).
- TASK-348 (lane geometry under junction groups and signalised crossings; owner decisions
  2026-11-25/26). (1) Deferred (lead, 2026-11-26): an inner road of a junction group keeping
  0.5 m of lane under its cuts instead of 5 m, so that where it is shorter than its members' cuts
  it carries no lane block of its own, gridlocked Freiburg's gate; it is off (`INNER_LANE_M` =
  `MIN_LANE_M`) until a follow-up diagnoses that. A road whose cut moves after the first layout
  (a continuation node's cut dropped) is laid out again at that end. (2) A signalised node whose roads lead to two other nodes
  (a signalised crossing between junctions; a junction group's member keeps its junction layout)
  keeps its control but is laid out as TASK-255's stop position is: a through node (setback 0, no
  outline) where its two arms run on within 30 degrees with the same lanes, whatever the ways'
  names and classes, else a continuation by TASK-071's rule; its crossing stays where the
  junction's floor put it (half the road plus 1 m from the node, over the mapped walkway), the
  stop line before it, so the approach's storage is unchanged.
  (3) TASK-364: an uncontrolled node outside a junction group where a one-way road continues
  exactly one direction of a two-way street straight on (within 10 degrees), with all its lanes
  connected one-to-one in order, can be a continuation. The other direction starts or ends at the
  node without a movement. If TASK-093 already lines up the lanes, keep its cuts and curbside
  stations. TASK-347 draws that seam as a strip. Otherwise the one-way road jogs onto the direction
  it continues, since a direction of a two-way street never moves. Its surface takes on the other
  direction's width over the full TASK-080 speed-scaled taper (`ContinuationEnd.widenOverM`).
  That taper must fit within half the
  one-way road after the far cut. Otherwise it stays a junction, as do group members whose
  crossing length and inner-link storage are part of group admission. Corners over 30 degrees
  stay drawing-only (TASK-347) and the 30 m smoothing exclusion around plain degree-two nodes is kept.
- TASK-440 (width steps). At a continuation node of two one-way, one-lane roads where nothing
  shifts, the cuts are 0 and the blocks differ by 0.5 m or more on each side, the wider road's
  surface narrows to the other's width at 1 in 10, over at most half the road (`narrowingEnd`, a
  negative `widenM`). The lanes, their widths and lengths stay; the painted edges follow (`CLane.narrow`).
- TASK-440 phase 2 (lane gains). At a continuation node of two roads where the second, one-way, gains lanes on its
  outside, the first road's surface widens from its own edges to the second's block over the shifting taper for its
  speed (`shiftTaperM`), and the second's surface is its full block from the node (`gainWidenings`, `opened`); where
  their lanes meet out of line the first road's lanes take the move over the same length. Not where the widening, kept
  off other roads' surfaces and mapped footways beside it, would be no longer than the second road's own taper, nor for
  roads of a street group or corridor. The lanes' widths and connections stay.

### 5.2 Movement generation

For every node, incoming roads are those with `road.to === node`, outgoing those with
`road.from === node`. For each (incoming `i`, outgoing `o`) pair:

1. Classify the turn from the signed heading change `d` between the end of `i` and the start
   of `o`, normalized to (-pi, pi]: `|d| < 30 degrees` through; `30 to 150 degrees` right if
   `d > 0`, left if `d < 0` (y-south frame); `> 150 degrees` uturn. The two directions of one
   `streetGroupId` always classify as uturn. For each pair, count non-U-turn outgoing
   continuations from the incoming road and non-U-turn incoming approaches to the outgoing
   road. Exactly one outgoing continuation and two or more small-angle incoming approaches
   gives `merge`; one incoming approach and several small-angle outgoing continuations gives
   `diverge`. Reverse carriageways at a split two-way street therefore do not suppress ramp
   classification (TASK-032, approved).
2. Pairs classified uturn are excluded unless a turn rule allows them (U-turns and hairpins
   off by default).
3. Default lane assignment, before rules. Lane 0 is the leftmost lane under either driving
   side, so left turns leave from lane 0 into lane 0 of `o` and right turns leave from the
   last lane into the last lane of `o` under both driving sides. The driving side decides
   only which lane is at the curb (the last lane under right-hand traffic, lane 0 under
   left-hand traffic) and which at the median. Through: lanes pair by index counted from the
   median side, clamped to the last lane of `o`; when `o` has more lanes, the curb-side lane
   of `i` also feeds the extra curb-side lanes. A single-lane approach feeds every lane of
   each legal non-U-turn outgoing direction, including merges and diverges (TASK-048
   contract amendment). Explicit turn rules still take precedence. For multi-lane approaches,
   merge and diverge: lanes pair one-to-one by
   index counted from the curb side, with no clamping and no fan-out. U-turns, when allowed, leave from the median-side
   lane into the median-side lane. A single-lane road may do everything. Fallback: a lane that
   ends up with no movement while another lane of the same road has one inherits the
   non-U-turn movements of the nearest such lane (lower index wins ties), with the to-lane
   shifted by the index difference and clamped, unless a rule bans the pair; a two-lane road
   at a T-junction with a single exit therefore gets a dual turn.
4. Apply `node.turnRules`: the most specific matching rule wins (both lanes given, then one
   lane, then road pair). `allowed: false` removes movements; `allowed: true` adds the lane
   pair (or, at road level, restores the defaults for that pair).
5. Vehicle classes: a movement exists only if `toLane.allowed` intersects `fromLane.allowed`.

Movement ids are deterministic, so signal programs and tests can name them. Curves: a cubic
Bezier from the end of the from-lane (tangent along it) to the start of the to-lane, control
distance `0.4 * chord`, sampled about every meter with at least four points; a through
movement between nearly collinear lanes (under 5 degrees) is a straight segment.
TASK-083: a through movement on a through road (5.1) follows the road's joined reference
line across the node, offset by the lanes' positions, instead of a Bezier.
TASK-061: a movement's curve runs from the trimmed end of the from-lane to the trimmed start
of the to-lane, so it spans both setbacks, with the lanes' tangents and control distance
`0.4 * chord`; a through movement whose ends are within 5 degrees and 0.5 m of lateral
offset is a straight segment. Stop lines and give-way markings sit at the trimmed lane end.
A merge is not a point join: `addRamp` lays a taper, a split of the receiving road `taperM =
60 m` past the join whose first section carries one extra curb-side lane that the ramp alone
feeds and that drops at the split (the lane-drop rules of section 8 then apply); `removeRamp`
removes the taper. The compiler invents no lanes: an imported merge gets a taper only where
the OSM `lanes` tags carry one.
TASK-397, mini-roundabouts: movements pass the island on the driving side's circulating side
(clockwise under left-hand traffic, anticlockwise under right-hand). `miniRoundaboutCircle`
(`network/junctions.ts`) gives the circle, the same under every marking theme: TASK-395's island
(ending 1.5 m short of the nearest lane end at the node) or, where none fits, TASK-269's disc, and
the circulating radius `pathM`, midway across the carriageway round it, at least 1 m (half a car
and 0.1 m) off it and 0.5 m inside the nearest lane end. After the junction polygons (which keep
the straight paths' shape), a path that keeps 1 m off the island and sweeps round it in the
circulating sense stays (a near-side turn at the corner); every other one, and every U-turn, runs
from its lane end on the lane's tangent onto that circle an eighth of a turn round (half the sweep
on a shorter one), along it, and off it an eighth of a turn before its exit lane, joining that
lane on its tangent; points still within 1 m of the island are pushed out to it. Lane ends stay.
One path serves every class: trucks and buses follow it and may overrun the traversable island.
The node's conflicts and zones (5.3) are then computed again on the new paths.
TASK-502, lanes of one road part: after the junction polygon, where two movements from different
lanes of one road neither cross nor end in one lane and their centre lines come nearer than
`PART_M` (the design car's 1.8 m and 0.3 m), both move apart across their own headings, each by
half of what is missing, over the stretch where they are near, on ramps no steeper than 1:4 back
to their lane ends (which, with their headings, stay). The target is less where an end of one
already lies nearer the other path (the lanes there are that close). A path moves at most 1 m,
crosses no path at the node it did not cross, comes within a body of no other road's path it
was clear of, and keeps its surface (half its narrower lane either side) inside the outline the
unparted paths drew, where it was inside (parting uses the paved surface there is and paves none). A pair that cannot part within these
bounds keeps its shape, and one that stays nearer than `PART_M` less 0.1 m folds (5.3). Not at
mini-roundabouts, whose paths are drawn round the island afterwards.

### 5.3 Conflicts and priority

- Two movements at the same node conflict if their sampled polylines cross, or they end in the
  same lane. Movements from the same lane never conflict with each other. TASK-447 C: they also
  conflict where the bodies of two cars following them meet, their centre lines nearer than the
  design car's width (1.8 m); such a pair shares a signal green and is ordered at its zone.
- TASK-502, a fold: two movements from lanes of one road whose centre lines still come nearer than
  a body and its margin (`PART_M` less 0.1 m, 2.0 m) after the paths part (5.2) conflict too. Where their ranks differ the rank orders them; of two of one rank, the
  one whose path moves farther across towards the other (its end against its start, across its
  lane's end heading; of two that move as far, the one that turns more) takes half a rank less:
  it yields to the movement that keeps its line, the zip merge at a lane reduction (StVO §7(4),
  Highway Code rule 134, MUTCD 3B.09), and to nothing it did not yield to before.
- `classRank`: motorway 8, trunk 7, primary 6, secondary 5, tertiary 4, residential 3,
  service 2, ramp uses the rank of the road it joins minus one (minimum 1).
- `priority = majorRank * 10 + turnRank` where `majorRank` is the incoming road's classRank,
  except that roads listed in `node.minorRoads` (yield/stop) get rank 0, and `turnRank` is 2
  for through and the near-side turn, 1 for the turn across the oncoming flow, merge and diverge,
  0 for uturn. The near-side turn is right under right-hand traffic and left under left-hand, the
  turn across the flow the other one (TASK-282). Ties are broken in the
  simulation by the right-before-left rule (none under left-hand traffic, TASK-268: the UK gives
  way by the road hierarchy, which the rank holds), then by waiting time, then by vehicle id.
- Default `minorRoads` when empty at a yield or stop node: incoming roads whose class rank is
  below the maximum rank among the node's incoming roads.

- TASK-064 (conflict zones). Each conflict carries where it happens:
  `CMovement.conflictZones: [startM, endM][]`, parallel to `conflicts`, in meters along this
  movement. The zone is the stretch of this movement whose centerline is closer than
  `(own lane width + other lane width) / 2` to the other movement's centerline; for two
  movements ending in the same lane it runs from the first such point to `lengthM`. Zones are
  computed from the sampled polylines (about one meter apart) and rounded outward to the
  sample spacing, so they never under-cover a contact.

### 5.4 Signals

- Optional `SignalProgram.turnOnRed` defaults to false. When enabled, the compiler marks
  right turns under right-hand driving and left turns under left-hand driving with
  `CMovement.turnOnRed`. These remain routable even if no phase serves them.
- While red, marked turns stop at the line for one second before requesting entry, then
  yield to all conflicting approaches with a gap below `gapS`, existing grants/occupants,
  and blocked exits. Green candidates resolve first. A granted red turn may finish leaving
  the stop line; a green grant that turns red must stop again. Amber rules are unchanged.
- OSM imports set the flag only if explicit country tags are present: United States true,
  all other or mixed countries false; absent country leaves the flag omitted.

- TASK-131: a signalised junction group's program runs at every member in lockstep. Each member
  compiles a derived program: the group's timing, and in each phase the road pairs at that member
  of the chains of the phase's green groups (entry to exit), so one green clears a car from the
  entry to the exit. Its walk entries are those at the member; derived walk green stays per
  crossing. A green group that does not name an entry and an exit is `signal_phase_invalid`.
  Until Phase 3 there is no box rule: a car can stop on an inner road at the next member.
- TASK-161: a generated group program (import, grouping in the editor, the signal editor's
  Generate default program) keeps every green group's whole path clear. Its green groups are the
  entry-to-exit pairs of the chains. Two share a phase only if no movement on one's chains or
  switched road pairs conflicts with one on the other's, movements from inner roads included (two lanes merging into one inner lane
  excepted), so a stream released into an inner road stops whenever a green group it crosses is
  green. A chain that passes a member twice (circling the group beside a direct way) counts only
  for a pair with no direct chain. The phases are the fewest that separate every crossing pair
  (an exact colouring, from a first-fit bound, kept after 100,000 search steps); each green group
  then also joins every other phase it fits. With no demand known, every entry lane is taken to
  carry the same flow, so the phases share the green evenly (Webster's split with equal flow
  ratios): 30 s a phase, at most a 120 s cycle (`GROUP_CYCLE_MAX_S`), amber 3 s, all-red 1 s.
  Every green group is green for at least an even split of the green time. Single-node programs
  are unchanged.
- TASK-170 (demand split and actuation). Both flags are per-program choices in the signal
  editor. Generated programs (import, grouping, Generate default program; `GENERATED_TIMING`)
  leave the demand split off: on Munich seeds 1 to 6 every split tried lengthened single visits
  to the Landsberger loop's roads past TASK-154's 900 s on some seed. TASK-180: generated
  programs were actuated until mouth joins zipped (section 8, keep clear); since then actuation
  lengthens a seed-6 loop visit to 1,042 s and completes fewer trips at full demand. TASK-188:
  that visit came from a jam ring through jg:10802 and back to n:263 that fixed-time runs also
  form (a 933 s visit on seed 7); actuation passed the drain criterion on seeds 1 to 6 but still
  completed fewer trips at full demand, so generated programs stayed fixed-time. TASK-194: with
  movements that stay green into the next phase kept green through amber and all-red (below),
  actuation completes as many trips at full demand and passes every gate, so generated programs
  are actuated. Hand-written and saved programs without the flags run as before. A controller is
  a signalised junction group (its members in lockstep) or a single signal node.
  - Demand split. At load the engine routes every car trip of the scenario from the connector it
    was queued at to its destination connector on free-flow costs (no noise; one route per
    connector pair, class and purpose) and counts the trips on each movement, by movement id so
    that the counts survive live edits (`signalDemand`). For a controller with `demandSplit`, a
    green group is a road pair at a member that is not from an inner road; its load is its
    movements' trips per approach lane, and it is served by the phases whose movements include
    it. `demandSplit` (Webster's rule, equal degrees of saturation, for phases that share green
    groups) starts every phase at its minimum green, but at least `SPLIT_FLOOR_SHARE` (half) of
    its own green, since free-flow routes miss the traffic congestion moves onto other
    approaches, and hands out the rest of the program's green
    time a second at a time to the green group with the least green per unit of load, in its
    phase with the least green; a green group green in every phase is left out. The cycle and the
    phases' movements and walk green are unchanged, so TASK-161's conflict separation holds; the
    phases' `durationS` are the split's total and the fallback (no load at all, or minimums over
    the green time). Every member of a group gets the same split. The result is the run's view of
    the compiled signals (`timedSignals`), never written back to the city; `signalTiming` reports
    it per group or node id for the signal editor.
  - Minimum green: `MIN_GREEN_S` (5 s), and in a phase with walk green the time to cross its
    longest arm (the summed lengths of the arm's crossing links in the phase) at `walkSpeedMps`
    plus `walkClearanceS`, rounded up; never more than the phase's own green.
  - Actuation. An actuated controller keeps its own phase and stage instead of
    `(t + offsetS) mod cycleS`; at load it starts green in the phase the program shows then. A
    vehicle within `DETECT_M` (40 m) of the stop line whose planned movement the green phase
    serves extends the green to `PASSAGE_S` (3 s) from now. The range is measured along the
    route: where an approach lane is shorter, it runs back over the movements and lanes feeding
    it, through other junctions, signalised or not, and a car there counts by the movement its
    route takes at the controller (TASK-199: a car held at the junction behind a short approach
    lane, such as Freiburg's 6 m Wallstraße into n:68, otherwise never called); a walker waiting at a
    walk-green crossing of the phase whose run's green is short extends it by the time the run
    needs (TASK-111's step-out rule). TASK-247: a vehicle behind one on its approach lane that
    plans a movement of another phase does not extend the green (it cannot reach the stop line;
    an upstream car counts at its movement's approach lane), so a lane that carries movements of
    two phases no longer holds each green to its timed end for a car stuck behind the head
    (Freiburg's r:1479 at n:1132). A vehicle in that range planning a movement of another
    phase, or a walker waiting at a crossing that is red, calls the phases that serve it. With a
    call the green ends once its minimum has passed and no extension holds it, or at the phase's
    timed green (the split's), and amber and all-red lead to the first later phase with a call;
    unused phases are skipped. Without a call the green rests. Walkers see an actuated green's
    walk green only to its current end. In amber and all-red a crossing walk-green in both the
    ending phase and the next one stays green to the end of the next phase's minimum green, as a
    fixed program's walk window runs on into the next phase (TASK-188); other crossings show
    red, and the walk lights draw the same state. TASK-252: a signal crossing no phase serves,
    which walkers cross in a gap (TASK-245), has a dark walk light (`signals.walk` 2). Likewise
    a vehicle movement the next phase serves stays green through them (TASK-194). TASK-222: a
    vehicle that would extend the green but is held short of a rail crossing because another
    controller's stop line inside its clearance is
    red (section 8: a road red inside that clearance holds entry) needs both greens together. When
    the controller also has a call from a car the crossing holds for its own red (a mutual wait) and
    the other controller is changing to a phase serving the first car's movement, the green is kept,
    to `PASSAGE_S` after the last such step, past its timed green if need be. Controllers advance in
    a fixed order, so of two that a crossing joins and that would change together, the second sees
    the first changing and keeps its green; before, both could swap in step for ever, each extended
    by a car the other held (Freiburg's n:18 and group 2). TASK-442: a vehicle standing at such a
    hold (speed below 0.1 m/s, at the place the crossing holds it) calls the phases that serve its
    red movement wherever it stands, in the detector's range or not, and counts as that mutual wait.
    A crossing can hold it farther from the line than `DETECT_M` (Munich's r:728 into n:474, 42 m),
    where nothing called and the signal rested on another phase for as long as no one else did. A
    vehicle still driving towards the hold does not call this way. After a live edit a controller
    with the same id and enough phases keeps its state.
  - The engine owns the signal state (`createSignalControl`): intersections, walkers and rail
    crossings read it, and each snapshot carries it (`VehicleSnapshot.signals`) for the 2D and 3D
    lights, walk lights and the signal preview.
- Each phase's `groups` expand to every movement between the named road pair. A movement may
  appear in several phases. `cycleS = sum(durationS + amberS + allRedS)`.
- State at simulation time `t` (a fixed controller): `((t + offsetS) mod cycleS)` locates the
  phase and whether it is in green, amber or all-red. Amber means vehicles that can stop before the stop line do.
  TASK-194: a movement the next phase also serves stays green through the amber and all-red
  between them (fixed and actuated controllers alike; the next phase of a fixed program is the
  following one, of an actuated controller the one its amber leads to); the lights, the signal
  preview and `VehicleSnapshot.signals.next` show it.
- Error `signal_conflict`: two conflicting movements in the same phase (T13). TASK-131: two
  movements into one lane of a group's inner road are not a conflict for the signal; they merge
  inside the junction as at a lane drop, ordered by the grant rule (Munich r:480's two lanes into
  the one-lane crossing r:713).
- Warning `signal_unserved_movement`: a movement at a signalized node that is in no phase. It
  is compiled with `neverGreen: true` and routing excludes it.

TASK-111 (walk groups and crossing spans). Every crossing walk link (section 5.6) carries
`crossing.node` and `crossing.arm` (the `crossingArms` index; -1 for a midblock zebra) and
`crossing.spans`: for each lane it crosses, `atM` along the lane where the link meets its
centreline, `halfM` half the 2.5 m stripes' extent along the lane (divided by the sine of the
crossing angle, at least 0.3), and `linkM`/`linkHalfM`, the same along the link for the lane's
width. A generated crossing crosses the lanes of its arm's roads (both directions of a street,
any carriageway of the arm); a mapped one the same-grade lanes its line meets, or, in a
junction mouth, the straight 12 m extension of a lane of its arm, the span then sitting at that
lane end. Crossings near a signal (generated at a signalized node, mapped within 40 m) are
`signal` crossings; all others are zebras, except (TASK-279) `unmarked` ones: a generated
crossing whose arm draws no paint (every end with a crossing has `crossingStyle` 'none': an
imported road where OSM maps no crossing, or one whose mapped crossings say `marking: 'none'`),
and a mapped crossing way OSM marks `none`. A crossing drawn as a zebra or with a signal's lines
stays a zebra; so does a mapped way without a marking (it draws as one). Spans are derived, never
saved, and change no lane, movement or stop position.

TASK-373 derives unsignalised walker priority separately from a crossing's paint and
control kind. `us` gives walkers zebra-like priority at unmarked junction crossings
(the generated junction crossing or a mapped crossing anchored there, with at least three
arms excluding lot aisles), but not at midblock unmarked crossings (Uniform Vehicle Code
§§11-502 and 11-503, 75 Pa.C.S. §3542, Massachusetts General Laws ch. 89 §11).
`gb`, `ch`, and absent or unsupported codes use the same default rule as `de`. Drivers
turning out of a crossed arm do not yield just because of the turn. Marked and signal
crossings do not change.

`CSignal.phases[].walk` lists the node's signal crossing links with walk green, compiled after
the walk graph (`compileSignalWalk`). Explicit entries select the arms whose road end they
name. Absent entries are derived, concurrent operation as in Germany: an arm's crossing is
green in every phase in which no movement from the arm is green; movements into the arm may be
green at the same time and their drivers yield. A phase without vehicle groups derives none:
an exclusive pedestrian phase (walk groups, no vehicle groups) is always explicit. Walk green
follows the green of the phases that list the link and runs on through the amber and all-red
between two such phases (`walkWindows`, `walkGreenS`); amber and all-red stay vehicle rules.

### 5.5 Diagnostic codes

Errors (compile fails, editor rejects the commit):
`dangling_ref`, `road_degenerate`, `lane_invalid`, `connector_invalid`, `turnrule_invalid`,
`signal_missing`, `signal_phase_invalid`, `signal_conflict`, `place_invalid`,
`junction_group_invalid` (TASK-131).

TASK-069: a third severity, `info`, for facts that need no action. `Diagnostic.severity`
is `'error' | 'warning' | 'info'`. The validation badge counts errors and warnings only; the
panel lists infos last, under "Notes". `lane_requires_merge` is an info: an ordinary lane
drop, such as a two-lane street narrowing to one, is how roads are built. So is
`realign_limited` (13 step 12): it reports what the importer did, nothing to act on. So is
`reference_eased` (TASK-082, 5.1): a reference line eased more than 5 cm from its source.

Warnings (compile succeeds, shown in the validation panel; `connector_moved` comes from opening a
project, section 12):
`disconnected_component` (lanes outside the largest weakly connected component, where
movements and adjacent lanes of one road count as links regardless of direction; directional
reachability is covered by `dead_end` and `connector_unreachable`),
`dead_end` (a lane with no outgoing movement whose road has no `in` connector on any lane),
`node_no_movements` (a node joined by an incoming and an outgoing road that are not the two
directions of one street, yet with no movement), `road_too_short`,
`signal_unserved_movement`, `place_no_connector`, `connector_unreachable` (an `in` connector
not reachable from any `out` connector, or an `out` connector that reaches no `in` connector,
following movements and lane changes),
`lane_requires_merge` (a lane whose only continuation into a narrower road is the clamped
fallback movement; the router does not use it, so a car there must merge upstream),
`inferred_attributes` (count of imported defaults, from provenance).

TASK-124 adds `place_no_exit` and `parking_no_exit`: no departure connector of a place,
or of a garage or lot, can reach its car circulation core. Each warning names the owner,
the trapped connectors and their lanes (or reports that no departure connector exists).
The check uses TASK-122's largest movement SCC per origin access zone, excluding
`neverGreen` and lane-drop fallback movements; adjacent-lane changes need 30 m each,
measured from the connector's actual station. Car access is `yes`, or `private`/`destination`
in a zone the origin's zone reaches (TASK-294). Tied largest SCCs all seed the check. Strips retain their mapped
roads and are counted separately by the import probe. Warnings do not move saved connectors
or prevent compilation; re-import repairs the source portals.

TASK-450 adds a warning per rule of the operations plan (5.8). Each names the line that is off for
it, or the stop with the lines that call there; the commit or compile is never refused:
`transit_no_bus_lane` (a bus line's stop is not on a lane buses may use),
`transit_stop_off_lane` (before its lane's start or past its stop line),
`transit_stop_inner_road` (on the inner road of a junction group),
`transit_path_broken` (a path, way or turn that does not connect, or does not lead along its stops),
`transit_few_stops` (fewer than two stops, or a line without a pattern; not of a rail pattern that
names its tracks),
`transit_rail_service` (TASK-454: such a pattern's service is not as section 4 says),
`transit_dwell_negative`,
`transit_window_outside_day` (a window or departure outside 0 to 30 h, or out of order),
`transit_depot_unreachable` (a bus cannot drive from the depot to a pattern's first stop, or back
from its last), and
`transit_missing_ref` (an id that is gone; a place a stop serves or a disruption is only left out).

Project compilation also reports `rail_platform_short` per scheduled call where the drawn platform
projects to less than the running train's length along its track. A point or missing drawing
cannot establish a length. This is a warning only, not a change to the call or train.

### 5.6 Pedestrian graph (TASK-110)

`CompiledCity.walk: WalkGraph` is derived after the unchanged vehicle compile. Dense nodes
carry position, layer, incident link indices and mapped source IDs. Dense bidirectional links
carry a polyline, cumulative metres, length, width, grade, kind and `generated`. Sidewalk links
name their compiled road and travel-relative side; corners name their node. Crossings name
their road, `start`/`end` (or `midblock` for mapped crossings) and `zebra`/`signal`/`unmarked`
control (section 5.4, TASK-279).
`places`, `parking`, `connectors` and `sourceNodes` maps expose walk-node access indices.
TASK-198: `compile(city, deferWalk)` hands this step (and the signals' walk phases) to the
caller instead of running it; the graph is empty until the caller runs it, then filled in place.
The rail compiles before it and never reads it. The app opens a city this way, drawing the first
frame before the walk graph.

Default 2 m sidewalks follow the compiled outer curb, their centre 1 m beyond it, on
residential, tertiary, secondary and primary streets. Motorways, trunks, ramps and service
roads get none by default. Explicit `no` suppresses generation; `yes` enables it. For
`separate`, a parallel same-grade mapped path on that side within 12 m supplies the curb.
Four-metre coverage samples use the road tangent and follow continuous mapped ways through
their vertices, without extending coverage past a true path end beyond the 4 m snap range.
Generated infill remains only where it connects distinct existing walk components, supplies
otherwise missing anchor access, or forms a standalone walk network (TASK-123 round 2).
An inward side of paired carriageways is always suppressed, including divided corridors.
Corners follow the existing curb returns on the outside; through seams join the same curb.
TASK-123 fills disconnected same-grade curb ends within 12 m along the junction's outer
boundary (at most 40 m), including service-driveway mouths and dead-end caps. These joins
cannot cross an ordinary road reference. Local endpoint joins also run from generated
sidewalk ends to mapped through paths within 4 m; additions join disconnected sets only.
An inferred `separate` curb can hand off to its parallel mapped path within the 12 m coverage
range, on the same layer and without crossing an ordinary road. Existing main-network access
takes precedence over an inferred curb. Infill cannot conceal a gap between existing curbs
when their joins are compiled, and unused branches into one existing component are discarded.
TASK-091/094 crossing placement and road-end overrides supply cross-street walk links,
including separately mapped curbs. Generated walk crossings exclude motorway, trunk and
ramp arms. The vehicle network, crossing placement and stop positions are unchanged.
New mapped-curb corners and crossings are added only where the existing network has a gap.

TASK-140 (B59): the stripes' centreline is a crossing's one position (`crossingCentreM`,
`crossingLine` in `src/network/crossings.ts`). A crossing link runs across each road end it
crosses at the centre of the stripes that end draws, through every lane's edges, so it meets each
lane there; at a served signal approach that draws none, at TASK-072's crossing 1.5 m from the cut
(in front of its `lengthM - 3` stop line); the ends of one arm are joined in order across, over a
median or a jog. A generated crossing follows this line, extended 100 m each way, between its
outermost curb hits; its other ends without stripes use 1.5 m. A mapped crossing at a junction
(`end` start or end, or a signal's) does the same: its links at that node, joined through nodes
no other walk link uses (the node where OSM splits a crossing way on a road's centreline), become
one link that keeps the first link's id and crossing data and reaches 1 m beyond the outer road
edges; two straight kerb links (`<id>:kerb:0|1`, kind `crossing`, generated, no crossing data:
not drawn, no wait, never a join target) tie it to the chain's mapped end nodes, so mapped
connectivity is unchanged; the dissolved nodes stay as nodes without links. An unmarked road end
(no stripes, no served signal) keeps the mapped crossing's own position. A mapped crossing stays
as mapped if it crosses no lane, crosses a lane of a road that does not end at its node, crosses
no marked end, or lies more than 12 m from the stripes (another crossing along the street, Munich
`n:16`). The walk lights stand at the link's ends (`walkSignalMarks`), so at the stripes' ends.

Same-grade mapped intersections split links. Mapped endpoints snap within 4 m (curb width
and imported alignment), with no inferred shortcut across an ordinary street; explicit OSM
shared endpoints can join grades at abutments. Generated sidewalks on mapped bridge/tunnel
roads also retain the shared road node's grade
at an explicit approach to a road on that grade (TASK-123, owner-approved endpoint rule).
Their interiors retain the deck/tunnel grade; coincident but unshared roads do not join.
Entrances attach their places; otherwise
access uses the nearest part of the place shape. Short access links prefer the main walk
component within 150 m, retaining local paths when no main-component access fits. Access
links may cross service driveways,
but never an ordinary road centreline. A door with no viable attachment falls back to the
place shape. Parking shapes, roadside strips and car connectors use the same access rule. Equidistant
connector curb candidates prefer the owning place or facility's chosen access curb on that
same road (TASK-123). A parallel mapped path also identifies that curb within 12 m of the
road edge, on the same grade and without an intervening ordinary road. A remote entrance
does not change the stable nearest-curb order. This prevents both long local detours and
remote entrances flipping an already usable car access to the opposite curb.
No access is invented beyond the distance limit or across an incompatible grade. Access is a
straight connection, not obstacle-avoiding navigation through a block. Building clipping is
presentation-only; display context still cannot change compiled connectivity.

TASK-126 associates public-transport station entrances with canonical walk nodes, preserving
existing walk IDs. Entrance association uses a matching name when present, then the nearest
station within 250 m, excluding foot/access=no. The existing 150 m, same-grade, no-road-crossing
access attachment above supplies streets; stations without doors use the platform/building shape.

### 5.7 Airside graph (TASK-298)

Where the city has an airport section, `compile` adds `CompiledCity.airside`
(`network/airside.ts`): the section in dense indices, sorted by id. Nodes carry their incident
edges and the runways whose edges meet there; edges their line, cumulative stations, kind, width,
code as an index into `aircraftCodes` (-1 admits none), runway and stand; runways their edges and
nodes in order from `ends[0]` with stations, centreline, and each end's node, threshold and
stations; holds their node, protected runway and `toward` edge; stands their lead-in edges, root
(network end) and stop node, and (TASK-320) where apron service roads (`service` roads closed to
cars, TASK-316's reading) cross the stand's line, as merged bands of distance back from the stop,
and the paved room ahead of the stop (to the edge of the non-runway airside surfaces or a terminal
or hangar wall, at most 30 m); hangars their centroid and the nearest node a taxi edge reaches;
`maxSpanM`, the span limit of the largest stand code. Each road crossing gets the lanes of its
recorded roads whose drawn line passes within a lane width of it, with a stop `clearance` short of
it: the larger of half the edge's width and half its code's span, plus 7.5 m; a stop before a
lane's start falls on the lanes leading in. Cities without the section compile unchanged.
TASK-305: the graph also carries the airport's `runwayOperations`. Nothing else in the compiled
city reads the section, so a commit whose patch edits the airport alone recompiles only
`airside` (and the version) on the previous compiled city; the result equals a full compile's.

### 5.8 Operations plan (TASK-450)

`network/transit.ts` compiles a plan that is not empty into `CompiledCity.transit`: plain data in
dense indices, every list in id order. A stop on a road has its lane, position, heading and the
point of its lane's kerb edge (left of travel in left-hand traffic), its places in the lane and
the bay, and whether drivers let a bus out of the bay (`letOut`: the country's rule, a table by
`geographicMarkingTheme(city.geo)`, not by the markings drawn: `de` yes, `uk` yes, `us` no; and the
stop's flag). A line has the reasons it is off (`off`, empty when on; `linesOff` counts them); only lines
that are on have compiled patterns. A bus pattern has a leg between any two stops (roads, length,
free-flow seconds), along its binding roads or, without them, by the fastest way over movements a
bus may use, without U-turns, restricted roads as in routing (section 7). A loop has one leg and a
gateway turn two; they may turn round in the street. Rail patterns have no legs: their mover knows
the tracks. TASK-454: `RailGraph.lines` (`network/rail-lines.ts`) holds the patterns that name their
tracks and can run; it is absent where none names any. It runs after everything else of the compile and changes nothing else in it.

## 6. Editing

TASK-131: patches carry `junctionGroups` (set and remove), so undo restores a group. A topology
edit (`addRoad`, `deleteRoad`, `splitRoad`, `mergeRoads`, roundabouts, ramps, `reverseRoad`,
`setStreetDirection`) that touches a member node, an inner road or a road at a member dissolves
the group; each remaining member of a signalised group gets its own generated program
(`network/signal-program.ts`). `setControl` and `setSignal` on a member apply to the whole group.
The node inspector shows the group and its program read-only.

TASK-102 adds `setParkingAttributes` (capacity and access) and parking collections to patches
and inverse patches. Inferred facilities become canonical when editing begins or a place is
added; undo removes newly inferred facilities with their place. Garage connectors follow
road topology and lane edits. The live engine rejects reducing capacity below occupied slots;
the inspector uses current occupancy as the minimum. Restart can apply a lower capacity.

TASK-305 adds airport edits (`editor/commands/airport.ts`). Patches carry `airport: { set,
remove }` of the section's `nodes`, `edges`, `runways`, `holdingPositions` and `stands`, and the
whole `roadCrossings` or `runwayOperations` (null removes it) when they change; inverse patches
and `diffCity` (restore, batches) cover them, and the editor validates the edited section with
`airportSchema` before it commits (`airport_invalid` otherwise). Commands:

```ts
  | { kind: 'addStand'; pos: Vec2; standKind: StandKind; ref?: string; maxCode?: AircraftCode | null | 'rule' }
  | { kind: 'moveStand'; standId: string; pos: Vec2 }
  | { kind: 'setStand'; standId: string; standKind?: StandKind; ref?: string | null; maxCode?: AircraftCode | null | 'rule' }
  | { kind: 'deleteStand'; standId: string }
  | { kind: 'addTaxiway'; edgeKind: 'taxiway' | 'taxilane'; vertices: AirsideVertex[]; ref?: string; widthM?: number; maxCode?: AircraftCode | null | 'rule' }
  | { kind: 'splitTaxiway'; edgeId: string; atM: number }
  | { kind: 'setTaxiway'; edgeId: string; edgeKind?: 'taxiway' | 'taxilane'; ref?: string | null; widthM?: number | null; maxCode?: AircraftCode | null | 'rule' }
  | { kind: 'deleteTaxiway'; edgeId: string }
  | { kind: 'addHold'; edgeId: string; atM: number; runway?: string | null; ref?: string }
  | { kind: 'moveHold'; holdId: string; edgeId: string; atM: number }
  | { kind: 'setHold'; holdId: string; runway?: string | null; ref?: string | null }
  | { kind: 'deleteHold'; holdId: string }
  | { kind: 'setRunwayOperations'; operations: RunwayOperations | null }
type AirsideVertex = { node: string } | { edge: string; atM: number } | { pos: Vec2 };
```

- A new or moved stand joins the network as the import joins a stand node: a straight lead-in
  (`generated` rule, `authored` source) from the nearest point of a taxiway or taxilane within
  150 m whose line to the stop crosses no building but one the stand stands in, splitting that
  edge there; the heading is the lead-in's. A moved stand's old lead-in goes with the nodes it
  leaves without edges. `maxCode` 'rule' (or none on an add) derives the code; a code or null
  sets it, and a lead-in takes its stand's code.
- `addTaxiway` resolves each vertex: a node joins there, a point on a taxiway, taxilane or runway
  edge splits it (the farthest along first, so the others keep their place), a free point is a
  shape point, or a new node at either end. Each section between joins is one edge, at least 1 m.
  A width given is mapped; without one the width is the code's.
- Splitting an edge keeps its id on the piece at `from` and copies the attributes; a runway's
  edge list takes the new piece in order, a hold looking along it from the far end looks along
  the far piece, and road crossings go to the nearer piece. Splits re-derive nothing. Deleting a
  taxiway removes the end nodes it leaves without edges (not runway ends), the holds on them and
  its road crossings; holds looking along it look again by rule.
- A hold added on a taxiway protects the runway the graph reaches first within 1 km (the import's
  rule for a runway hold), else none (intermediate); `runway` sets it, null makes it
  intermediate. `side` and `toward` follow the runway (`toward` is null on the runway or out of
  reach). A moved hold keeps its runway on its new node; the old node stays.
- Codes by rule again (`network/airside-codes.ts`, TASK-295's rules, shared with the importer):
  after an edit that changes geometry, every stand within 175 m of a placed or removed stand (the
  reach of two code F stands with their clearance) and every taxi edge within 211 m of a drawn,
  deleted or re-kinded line (the code F separation plus the 120 m junction detour), whose code is
  inferred, gets the code the rules give it in the edited airport. Obstacles are the city's
  context buildings, terminals and hangars; London City re-derives every one of its imported codes
  unchanged from the bundled city. A width given by rule follows its code.
- Restart policy: the run's flight day (stands, routes, schedule, runway table) is built from the
  airside at load, so an airport edit marks the run stale and offers a restart, as a scheduling
  change does. Until then the map draws the edited airside and maps the loaded run's aircraft
  routes and cleared stop bars onto it by id; the aircraft inspector reads the loaded graph.

TASK-456 adds edits of the operations plan (`editor/commands/transit.ts`). Patches carry
`transit: { set, remove }` of the plan's stops, lines, vehicle types and depots, the whole
`disruptions` (null = none) and `source`; on a city without a plan the patch makes one, and
`transit: null` takes it away (an empty plan is none). Inverse patches and `diffCity` (batches,
restore and the saved baseline) cover it. Undo gives the plan's bytes back: its records keep their
ids ascending. The editor checks the edited plan with `operationsPlanSchema` (`transit_invalid`).
`historyVersion` stays 1. Commands:

```ts
  | { kind: 'addStop'; stop: Given<TransitStopSpec> }       // Given: without id and provenance
  | { kind: 'moveStop'; stopId: TransitStopId; at: TransitStopSpec['at'] }
  | { kind: 'setStop'; stopId: TransitStopId; name?; bay?; capacity?; places?; shelter? }   // null clears
  | { kind: 'deleteStop'; stopId: TransitStopId }
  | { kind: 'addLine'; line: Given<Omit<Line, 'patterns'>> & { patterns: Omit<Pattern, 'id'>[] } }
  | { kind: 'setLine'; lineId: LineId; name?; mode?; color?; vehicleType?; depot? }         // null clears
  | { kind: 'setPattern'; lineId: LineId; patternId?: PatternId; pattern: Omit<Pattern, 'id'> | null }
  | { kind: 'setService'; lineId: LineId; patternId: PatternId; service: Service }
  | { kind: 'deleteLine'; lineId: LineId }
  | { kind: 'setDepot'; depotId?: DepotId; depot: Given<Depot> }
  | { kind: 'deleteDepot'; depotId: DepotId }
  | { kind: 'setVehicleType'; vehicleTypeId?: VehicleTypeId; vehicleType: Given<VehicleType> }
  | { kind: 'setDisruption'; index?: number; disruption: Disruption | null }
  | { kind: 'setTransit'; transit: TransitPatch; nextId: number }   // TASK-453
```

- Without the id of its pattern, depot, vehicle type or disruption a command adds one; `null` in
  its place removes the pattern or disruption. Unknown ids throw.
- An element a command addresses has `provenance.source` `'authored'` from then on (its `osmIds`
  stay), so a second generation keeps it. What only follows keeps its source: a line whose stop or
  depot is deleted, anything a road edit carries.
- `setTransit` applies what a generator made of the city (`transit/generate.ts`, section 8) and
  touches generated elements only: a set or removed element of another source throws, and so does
  an added id that is not a next one (the city has gone on since).
- `deleteStop` takes the stop out of the patterns that call there and its closures and dwells out
  of the disruptions; `deleteLine` its disruptions; `deleteDepot` leaves its lines without one. After
  `deleteStop` and `moveStop` a binding path that no longer leads along its stops is repaired as
  below.
- Road edits carry the plan. A stop or a depot on a road stays where it stood, on the road that is
  there now (the half of a split, the merged road), at most at the stop line; `transit_stop_moved`
  past 1 cm. A stop in the outermost lane on the kerb side a bus may use (lane 0 in left-hand
  traffic) is in that lane after the edit too; a stop in another lane stays in it while it takes
  buses, else it goes to the kerb lane. With no lane for buses it keeps the outermost and its line
  is off by the compile. A stop whose road runs the other way becomes `unused` (`wrong_side`), one
  whose road comes inside a junction group `unused` (`junction_group`), with `transit_stop_off`;
  nothing turns it on again but undo or `moveStop`. A stop or depot whose road is gone goes
  (`transit_stop_removed`, `transit_depot_removed`), its lines go on without it.
- A bus line's binding roads follow section by section, stop to stop: a section whose streets are
  still there keeps them under their new ids, another gets the compile's fastest way
  (`createWays`, `network/transit.ts`) with `transit_path_rerouted`, which also names a line
  without a binding path whose way changed. Where there is no way the binding is dropped: the line
  is off (`transit_path_broken`) until there is one, never deleted. Where a stop is off, the line
  is off and its binding stays. A line off before the edit only has its roads renamed. Covered:
  `addRoad`, `deleteRoad`, `splitRoad`, `mergeRoads`, `moveNode`, ramps, roundabouts (the sections
  through the junction are routed again), `reverseRoad`, `setStreetDirection`, `setRoadLanes`,
  `setRoadAccess`, `setCrossing`, `joinJunctions`, `leaveJunctionGroup`. Not covered, the compile
  warns and the line is off: turn rules, controls and signals, deleted places. Cities without a
  plan compile and patch as before.

Lives in `src/editor`. The editor owns one `City` and exposes:

```ts
type Command =
  | { kind: 'restoreCity'; city: City }
  | { kind: 'setRoadLanes'; roadId: RoadId; lanes: Lane[] }
  | { kind: 'setRoadAttributes'; roadId: RoadId; speedLimitMps?: number; roadClass?: RoadClass; name?: string | null }
  | { kind: 'setStreetDirection'; streetGroupId: string; direction: 'both' | RoadId }  // RoadId = keep only this direction
  | { kind: 'reverseRoad'; roadId: RoadId }
  | { kind: 'setCrossing'; roadId: RoadId; end: 'start' | 'end'; crossing: boolean | null } // TASK-091; null = default
  | { kind: 'setTurnRule'; nodeId: NodeId; rule: TurnRule }        // replaces an equal-key rule
  | { kind: 'clearTurnRule'; nodeId: NodeId; rule: Omit<TurnRule, 'allowed' | 'provenance'> }
  | { kind: 'setControl'; nodeId: NodeId; control: Control; signal?: SignalProgram; minorRoads?: RoadId[] }
  | { kind: 'setSignal'; nodeId: NodeId; signal: SignalProgram }
  | { kind: 'addRoad'; road: Omit<Road, 'id'>; newNodes: Omit<Node, 'id'>[] }   // Gate 2
  | { kind: 'deleteRoad'; roadId: RoadId }                                        // Gate 2
  | { kind: 'splitRoad'; roadId: RoadId; atM: number }                           // Gate 2
  | { kind: 'mergeRoads'; roadId: RoadId; otherRoadId: RoadId }                  // Gate 2
  | { kind: 'addRamp'; from: { roadId: RoadId; atM: number }; to: { roadId: RoadId; atM: number } }
  | { kind: 'removeRamp'; roadId: RoadId }
  | { kind: 'addRoundabout'; nodeId: NodeId; radiusM: number }
  | ({ kind: 'removeRoundabout' } & RoundaboutTarget)
  | ({ kind: 'editRoundabout'; radiusM?: number; pos?: Vec2; ringLanes?: number;
      arm?: { roadId: RoadId; entryLanes?: number; exitLanes?: number; crossing?: boolean } }
      & RoundaboutTarget)                           // TASK-389; RoundaboutTarget = { nodeId } | { ringRoadId }
  | { kind: 'moveNode'; nodeId: NodeId; pos: Vec2 }                               // Gate 2
  | { kind: 'addPlace'; place: Omit<Place, 'id'> }
  | { kind: 'updatePlace'; placeId: PlaceId; patch: Partial<Omit<Place, 'id' | 'connectors'>> }
  | { kind: 'setConnectors'; placeId: PlaceId; connectors: Connector[] }
  | { kind: 'deletePlace'; placeId: PlaceId }
  | { kind: 'setParkingAttributes'; parkingId: ParkingId; capacity?: number; access?: ParkingAccess; source?: ParkingFacility }
  | { kind: 'batch'; label: string; commands: Command[] };                      // Gate 2

interface Patch {
  metadata?: Pick<City, 'name' | 'drivingSide' | 'geo'>;
  set: { nodes?: Record<NodeId, Node>; roads?: Record<RoadId, Road>; places?: Record<PlaceId, Place>; parking?: Record<ParkingId, ParkingFacility> };
  remove: { nodes?: NodeId[]; roads?: RoadId[]; places?: PlaceId[]; parking?: ParkingId[] };
  transit?: TransitPatch | null;     // TASK-456
  nextId?: number;
}

interface HistoryEntry { label: string; patch: Patch; inverse: Patch; version: number }

type CommitResult =
  | { ok: true; city: City; compiled: CompiledCity; diagnostics: Diagnostic[] }
  | { ok: false; diagnostics: Diagnostic[] };

interface Editor {
  readonly city: City;
  readonly compiled: CompiledCity;
  apply(command: Command): CommitResult;
  undo(): CommitResult | null;
  redo(): CommitResult | null;
  // Traffic cells, Track 4: the same, the patch and the compile made by `work`.
  applyWith(command: Command, work: EditorWork): Promise<CommitResult>;
  undoWith(work: EditorWork): Promise<CommitResult | null>;
  redoWith(work: EditorWork): Promise<CommitResult | null>;
  onChange(listener: (patch: Patch, version: number) => void): () => void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly history: readonly HistoryEntry[];
}

interface EditorWork {
  patch(command: Command): Promise<CommandPatch>; // dispatch(city, command)
  compile(patch: Patch, candidate: City, options: CompileOptions): Promise<CompileResult>;
}
```

Semantics:

- A command handler is a pure function `(city, command) => Patch`. The editor records the
  inverse by snapshotting the entities the patch touches, applies the patch to a structurally
  shared copy, compiles, and commits only when compile has no errors. On rejection the city,
  compiled network and history are unchanged.
- A commit bumps `city.version`. Undo and redo re-apply stored patches and recompile.
- TASK-042 adds the approved `restoreCity` command. It diffs a saved city into an ordinary
  reversible patch, restoring entity IDs, topology, `nextId` and city metadata. Optional
  `Patch.metadata` carries `{ name, drivingSide, geo }`; older history entries remain valid.
  The current editor version advances normally rather than reverting to the snapshot version.
- `addRamp` splits two distinct roads at interior centerline distances, then adds a one-lane
  ramp with a sampled cubic curve tangent to both carriageways and the target road's speed
  limit. Paired streets split together. `removeRamp` removes the ramp and merges each
  endpoint's split pair; incompatible intervening edits reject the command atomically.
  Undo restores the exact pre-edit entities and `nextId`, except for the version bump.
- `addRoundabout` replaces a junction with a one-way ring, counterclockwise in the
  y-south frame for right-hand driving and clockwise for left-hand driving. Radius is at
  least 20 m; each approach must have more than `2 * radiusM + 15` m available. Existing
  streets split at twice the radius, with separate entry/exit legs meeting the ring.
  The ring has one 3.5 m lane, 30 km/h, and the class of the incoming approach with most
  lanes (class rank then ID break ties). Entry legs yield; every approach lane connects
  to the ring, and every exit lane is served. Driving around the ring permits U-turns.
- The original center remains selectable with optional `Node.roundabout` containing
  `radiusM`, `ringRoads`, and `restore` with the original junction control, signal, minor
  roads and turn rules. `removeRoundabout` rebuilds the junction at the current ring's
  centroid, reconnects the approaches using their current outer road attributes, and
  projects connectors onto surviving lanes. A broken ring blocks removal. Removal
  preserves the allocator, and undo/redo restores exact entities and `nextId`.
- TASK-389: a roundabout is edited after creation. Its record stays `{ radiusM, ringRoads,
  restore? }`: the ring's lanes (1 or 2) are the ring roads', each arm's entry and exit lanes (1
  or 2, never more than the approach beyond the seam has) are its legs', and the arm's walk
  crossing is the legs' `crossings` override at the ring (`addRoundabout` writes it, on).
  `editRoundabout` changes the fields it is given as one undoable patch: lanes and crossings edit
  the ring roads and legs in place; a new `radiusM` or `pos` rebuilds the ring (removal, the
  junction moved, a new ring), each new arm taking the settings of the old arm nearest its
  bearing, so ring road and entry leg ids change while the center keeps its id. `roundaboutLayout`
  (editor) reads the radius, ring lanes and arms for the inspector. Legs keep the approach's lane
  offset, side by side from the seam (a plain continuation, no junction outline there); compiled
  ring roads carry `CRoad.roundaboutRing`. A leg's crossing starts `RING_SETBACK_M` (6.5 m, a car
  and its gap) from its cut at the ring and needs only its own band of lane; the seam has no
  default crossing. Lane pairs at the ring nodes: on one lane every pair; on two, as on a
  spiral-marked roundabout, a one-lane entry feeds both ring lanes and two entry lanes feed the
  outer and inner lanes in order, every exit leaves from the outer lane (which ends there), and the
  inner lane continues and moves out at the last ring node before an exit. Routing thereby puts a
  car for the first exit in the outer lane and one for a later exit in the inner lane until its
  next exit; entries keep yielding to the ring. `restore` is optional: where none is stored
  (an imported ring adopted in TASK-389's phase 2) removal gives priority to the incoming roads of
  the highest class, then most lanes, with yield on the others. History patches parse a node as
  the legacy (TASK-059 snapshot) record first, since the current schema would also accept it with
  `restore` absent; old files load unchanged and need no migration of the record.
- TASK-389 phase 2, imported rings. `importedRings` (editor) recognises an OSM ring by shape,
  since roads keep no tags: a closed cycle of three or more one-way roads (none paired with an
  opposite road), each continuing into the next within 30 degrees, whose nodes lie between r and
  2r from their centroid with r at most 100 m, and not already on a record. Commands address it by
  a ring road (`ringRoadId`); the first edit adopts it in the same patch: a new center node at the
  ring's area centroid, joined to no road, with `{ radiusM: mean centreline radius (0.1 m),
  ringRoads }` and no `restore`. Shipped cities stay byte-identical and compile unchanged until a
  user edits a ring; reading one (inspector, handles) changes nothing. An imported arm's legs are
  the roads at the ring; where they end at a junction (not a street continuing through a seam)
  they are the approach, so their lanes cannot grow. Crossing edits leave the ring's mapped turn
  rules; lane edits rewrite the ring's lane pairs. Refused with the reason: two ring lanes under
  10 m radius (the lanes fold); a rebuild (radius or move) under 20 m, without the approach
  length the builder needs (naming the road), or whose carriageway and a 1.5 m kerb would reach a
  context building (any built ring; naming distance and side); a crossing on a motorway, trunk or
  ramp arm. A rebuilt imported ring keeps its class, speed, access and name. Removal without
  `restore` gives priority to the bigger road, or a generated signal program where a ring node was
  signalised. Mini-roundabouts (TASK-269) are nodes, not rings: the tool builds a ring over one only
  where it fits; TASK-395 edits them (below). The renderer cuts land-use and green
  areas away under an editable roundabout's ring and island (`render/islands.ts`, 2D and 3D).
- TASK-389 phase 3, adding at real junctions (`editor/commands/roundabout-fit.ts`). `roundaboutFit`
  gives a junction's least radius (11.25 m centreline, a compact ring 13 m to its outer edge, where
  no arm is a motorway or trunk road; else 20 m) and the largest that fits, in 0.5 m steps, with
  what stops a larger one; `addRoundabout` and rebuilds refuse a radius outside it with that
  reason and the largest that fits. A ring of radius r splits each approach at 2r (a compact
  ring's legs are 10 m: at r + 10) and needs 15 m (compact: 10 m) of it beyond. It fits where:
  every approach is that long, or is a stub to a dead end reaching 8 m past the ring (kept whole as
  a leg), or ends at a simple junction (at most two other arms, not signalised, grouped or a
  ring) standing 5 m inside the seams whose own roads are long enough: that junction is absorbed
  (the road to it goes, its roads run on to the centre and become arms; its control goes); no
  building comes within the carriageway plus a 1.5 m kerb, nor beside a leg corridor (the street's
  width plus the kerb, from the ring to the seam); no rail or tram track at the junction's grade
  comes within that reach; no two roads in one direction share a bearing; and neighbouring arms
  leave 8 m of ring between their legs, each leg leaning off its own arm's bearing by 0.22 rad or
  less (and keeping 8 m to its arm's other leg on a compact ring). The Roundabout tool shows the
  limit while dragging (`EditOverlay.alerts`: the dragged ring red over the largest that fits; the
  sidebar names the limit) and builds the largest ring that fits when released past it. A compact
  ring has one lane (`editRoundabout` refuses a second) and a mountable apron, drawn as a band of
  setts inside the carriageway (`render/islands.ts`, a synthetic land-use area). Ring roads of an
  editable roundabout never take a crossing by the default rule; a mapped crossing over one is
  crossed unmarked and not painted; place tints stop at the ring. Roadside strips on a removed
  road, a leg or an absorbed junction's road go with a warning. `relocateConnectors` compiles only
  the lanes (no rail, airside or walk graph), and the builder relocates connectors only where one
  stands on a road it changed.
- TASK-395, mini-roundabouts. An edited mini-roundabout is TASK-269's node flag, no schema change:
  `MINI_ROUNDABOUT` in `Provenance.inferred` on a `yield` node (`network/junctions.ts`
  `isMiniRoundabout`; a ring's center keeping the flag is not one). `addMiniRoundabout` (by node, or
  by a ring's center or ring road) sets the flag, `yield` with every entry minor and no signal,
  turn rules kept; on a ring it first removes the ring (stored junction or the priority rule), in
  the same patch. `removeRoundabout` on a mini-roundabout's node drops the flag and gives the
  priority rule above; `addRoundabout` there builds a ring whose stored junction is the mini, so
  removing the ring gives the mini back. `miniFit` (`roundabout-fit.ts`): three or four arms, none
  a motorway, trunk or ramp, at most two lanes a direction, every arm at most 50 km/h (30 mph
  under the `uk` theme), no rail or tram track within 10 m at its grade, not in a junction group
  or on a ring; no building or arm length limits it, since nothing is built. The Roundabout tool
  offers "Mini-roundabout instead" after a refused ring, and a click on a mini-roundabout's centre
  removes it. Drawn by marking theme (`render/marking-geometry.ts` `miniRoundaboutStyle`): `uk`
  keeps TASK-269's white disc and arrows; elsewhere a traversable island (light kerb, setts) in the
  largest circle round the node on the junction's carriageway, at most 22 m: the circle less 4.5 m
  each side, or 35% of it under 13 m; under 8 m the disc. The sim rule is TASK-269's (one
  priority, the circulating side first); the movements go round the island (TASK-397, 5.2).
- OSM `junction=roundabout` roads retain their imported geometry and direction. At their
  joining nodes non-ring incoming roads are marked as minor yield approaches, preserving
  explicit signals. Imported rings do not carry authored restoration records.
- `addRoad` allocates `newNodes` in array order, then the road, using `nextId`; its endpoint
  references use those allocated ids or existing nodes. Drawing resolves explicit node/road
  snaps and adds both directions in one batch. Unsnapped crossings do not create junctions.
- `splitRoad` keeps the original id on the upstream half and remaps downstream turn rules,
  minor-road references and signal groups. A paired street with a shared centerline splits in
  both directions, with a distinct street group for each section. Connectors are projected
  from their old lane positions onto the new lanes; displacement produces a warning.
- `mergeRoads` joins a continuous pair with equal road attributes at an uncontrolled degree-two
  junction without explicit rules, retaining the upstream id. Paired reverse directions merge
  together. `moveNode` updates incident endpoints; `deleteRoad` removes dependent junction
  references, connectors and newly orphaned endpoints. All are undoable patches; history's
  Zod schema validates patches, not a command-kind enum (including merge history).
- Commands addressed to a `streetGroupId` act on both roads. `setStreetDirection` with a
  `RoadId` deletes the other road, removes rules referencing it, and sets
  `lateralOffsetM = 0` on the survivor; `'both'` recreates the opposite road with mirrored
  centerline and default offset.
- `setRoadLanes` keeps lane-level turn rules whose indices still exist and drops the rest;
  connectors are clamped to the outermost remaining lane with a warning.
- The run loaded in the engine is tied to a `city.version`. After a commit the UI sends the
  new compiled city to the engine as a patch (section 8, live edits; section 10, `patch`)
  and the run goes on. It marks the run stale and offers restart only when the commit changed
  demand (place kind, population, jobs, places added or removed), trip scheduling (a place's
  profile, events or attraction; restart reschedules the same population) or the patch was
  refused (T17 as amended by TASK-051).
- Command handlers add their own warnings to the commit's diagnostics:
  `junction_references_removed` (turn rules, minor-road entries or signal groups that named a
  deleted or reversed road), `connector_lane_clamped`, `connector_removed`,
  `connector_repositioned`, `orphan_node_removed`.
- `reverseRoad` on one road of a street group dissolves the group (the two roads now run the
  same way). `createEditor` requires a city that compiles without errors; importers and
  fixtures guarantee that.

## 7. Routing

Lives in `src/routing`.

```ts
interface RouteRequest {
  fromLane: number; fromPosM: number;       // compiled lane idx and position
  toConnector: number;                      // compiled connector idx, direction 'in' or 'both'
  vehicleClass: VehicleClass;
  purpose?: 'private' | 'delivery' | 'service' | 'taxi' | 'through';
  desiredSpeedFactor: number;               // per-driver, from the sim RNG
  noise: number;                            // 0..1, per-vehicle cost perturbation amplitude
  seed: number;                             // for the perturbation
}

interface Route {
  roads: number[];                          // compiled road idx, first = road of fromLane
  movements: number[];                      // movements[i] connects roads[i] -> roads[i+1]
  targetLanes: number[][];                  // lane idx on roads[i] from which movements[i] departs
  costS: number;
}

type RouteFailure = 'no_path' | 'destination_unreachable' | 'lane_infeasible' | 'class_forbidden';
type RouteResult =
  | { ok: true; route: Route }
  | { ok: false; reason: RouteFailure }
  | { ok: false; reason: 'above_bound' };    // only with boundS (TASK-251)

interface RouteProvider {
  route(compiled: CompiledCity, costs: LinkCosts, req: RouteRequest, boundS?: number): RouteResult;
}

interface LinkCosts {                        // owned by the sim; free-flow in Gate 1
  roadTravelTimeS: Float64Array;            // per compiled road
  version: number;                          // increments when costs are updated
}
```

Algorithm:

1. Road-level graph: a node per compiled road; an edge road `a` to road `b` for every pair
   joined by at least one movement that is not `neverGreen` and allowed for the vehicle class.
   Edge cost = `roadTravelTimeS[b]` + turn penalty of the cheapest such movement. Turn
   penalties: through 2 s, right 4 s, left 8 s, uturn 15 s, merge 3 s, diverge 2 s; plus 10 s
   for every approach at a signalized node, and 4 s at a stop node or 2 s at a yield node for
   minor approaches only (recognized by a compiled priority below 10). Each cost
   is multiplied by `1 + noise * u` with `u` drawn in [-1, 1] from a generator seeded by
   `req.seed` and the road idx, so vehicles spread over near-equal alternatives. Dijkstra with
   a binary heap; the origin cost counts only the remaining length of the origin road.
2. Lane resolution, backward. A lane change counts `laneChangeDistanceM` of travel; `k`
   changes starting at position `s` are possible only if `s + k * laneChangeDistanceM` stays
   within the budget below and within the length of every lane crossed. `feasible[last]` =
   lanes on the last road from which the connector lane is reachable with budget
   `c.positionM`; the last road has no separate enterable set, since the connector is the
   cutoff. For `i < last`: `enterable[i]` = lanes on road `i` from which some lane in
   `feasible[i]` is reachable with budget `roads[i].lengthM - 10`; `feasible[i-1]` = lanes on
   road `i-1` that have a movement into `enterable[i]`, and the chosen movement per lane is
   the one with the lowest penalty. If any set is empty the road-level route is
   lane-infeasible.
   TASK-076 (replaces the choice per lane): among a lane's movements into `enterable[i]`, the
   chosen one is the movement whose landing lane needs the fewest lane changes to reach
   `feasible[i]` (on the last road, the connector lane), then the lowest penalty, then the
   lowest movement idx. In the forward pass, the reachable lanes of the entry lane are tried
   in order of fewest changes, then left before right, so a route never plans a change it can
   avoid (a lane that feeds two lanes of a short ramp lands in the one that serves the next
   road).
3. Origin check: the vehicle's lane must reach `feasible[0]` starting at `fromPosM` with
   budget `lengthM` of its lane.
4. Fallback when 2 or 3 fail: Dijkstra over lanes, edges = movements (same costs) plus lane
   changes to adjacent lanes costing 3 s each; `k` successive changes on one lane need
   `k * laneChangeDistanceM` of that lane (from the current position on the origin lane). The
   result keeps its selected roads, movements and cost, then resolves feasible target sets
   on that road chain. If that fails too:
   `lane_infeasible`.
5. `targetLanes[i]` is `feasible[i]`, with the selected movement's departure lane first;
   the destination road always targets only the connector lane. Mandatory changes are needed
   only outside the set; MOBIL may use any feasible lane without adding a required change.
   TASK-116 generalises TASK-101's restricted-route fix: both routing searches return the
   sets directly, preserving the chosen roads, movements, cost and failures. The engine no
   longer widens targets in a class-dependent wrapper. Reroutes and live patches carry the
   ordered sets, including through lane-index remapping; dropped-lane recovery stays exact.
   `desiredSpeedFactor` is carried in the request for congestion-aware costs (Gate 3) and
   unused in Gate 1. A `toConnector` with direction `out` yields `destination_unreachable`.

`boundS` (TASK-251, optional) is a cost the caller's route must stay below to be of use. The
road search's cost is a lower bound for every route the request can return (each lane-search edge
pays its road's cheapest movement or a dearer one, plus lane changes, with the same weights);
when it is at or above `boundS`, the provider returns `above_bound` without lane resolution or
the lane search. Without `boundS`, or below it, the result is the unbounded one. The engine's
congestion check passes `(1 - rerouteHysteresis)` times the incumbent's remaining cost, the
cost a switch must beat; under `debugSkips` it routes each stopped check without the bound and
throws if that route would have switched, and the provider throws if a lane search ever costs
less than its road search.

`laneChangeDistanceM` is a simulation parameter (default 30 m) shared with the sim through
`SimParams`. Congestion-aware costs (Gate 3) replace `roadTravelTimeS` with EWMA observed
travel times and add bounded, hysteretic rerouting; the provider contract does not change.

TASK-101 removes `no` roads from the class graph, including its origin and destination
checks. Each request filters road-search and lane-search edges: destination/private roads
are allowed only in a zone the origin road's or destination connector road's zone reaches
(itself, and since TASK-294 the zones on its way in, section 5); delivery roads
require `purpose: 'delivery'`. The same checks apply to endpoints. A topologically possible
route that requires violating access returns `class_forbidden`, including when lane
feasibility forces a restricted detour. No successful fallback relaxes access. A vehicle
already in a local zone can route out of it through that origin zone.
Live patches compare effective access and zone arrays, and the zones that reach each zone. A remaining route crossing an
access-changed road is checked immediately as invalid, bypassing congestion hysteresis;
otherwise an edit could retain a faster but forbidden route.
Missed-turn fallback candidates use that same access filter with the vehicle's actual
current lane and destination before entry; testing recovery from the candidate road alone
would incorrectly grant origin-zone permission before the car entered it.

There is no route-result cache. Graphs are cached by compiled identity/version and class;
lane edges by graph identity and the provider's lane-change distance. Those caches contain
only request-independent edges. Origin/destination zones and purpose are evaluated on each
request after cache lookup, so local and delivery permissions cannot leak between requests.

TASK-110 adds `createWalkRouter(graph: WalkGraph)` independently of `RouteProvider`. Its
`route({ from, to, speedMps?, stepsFactor? })` accepts a place ID, dense walk-node index, or
`{ link, positionM }`. A deterministic heap Dijkstra minimizes walking time, default speed
1.4 m/s and steps factor 0.6. Partial first/last links and same-link shortcuts are included.
The result contains directed legs `{ link, fromM, toM }`, link indices, metres and seconds;
failures are `position_unreachable` or `no_path`. Scratch arrays are reused per router; no
request-dependent route is cached. The simulation consumes these routes for test and person walkers.
TASK-111's test walkers use it once per source (place to place, `walkSpeedMps`,
`walkStepsFactor`), sharing the route among the source's walkers; live edits route again.

TASK-174 adds `transitNetwork(compiled, walkSpeedMps, stepsFactor)` (`routing/transit.ts`, cached
by compiled city and speed). Stops are the platforms `railTimetable` calls at: TASK-138's tram
stops and the S-Bahn platforms of station places; lines are its routes with stops (main-line
trains have none). A tram stop is reached from the nearest non-crossing walk link within 60 m on
its grade, an S-Bahn platform from its station's walk anchors; the last metres to the platform's
middle are a straight line x 1.3 (`PLATFORM_DETOUR`). One one-to-all walk search per stop gives
walking seconds from every walk node (`placeAccess(placeId)` takes the place's anchors); stops
within a 10 min walk of each other are transfers. The graph is time-expanded over two days of
runs: per run and stop an arrival, a departure on board and a departure from the platform. Arcs:
ride, dwell (on board), wait (a stop's platform departures in time order), and alighting to board
again at the same stop after 60 s or at a transfer stop after the walk; boarding the same run
again is excluded. Every arc goes forward in time, so `route({ departS, accessS, egressS },
weights)` scans the events in time order once (within two hours of the departure, walks at most
15 min) for the least generalized cost: walking and waiting seconds, riding seconds times
`weights.ride`, `weights.transferS` per transfer. The plan lists its rides (route, run id, stops,
times), transfer walks, access and egress stops, and walking, waiting and riding seconds. A run's id
(TASK-455) is the train's (`trainRunId`), whether it keeps its time or not.

TASK-455: where the buses run, `transitNetwork` also takes the plan as loaded and its runs (`BusNetwork`;
not cached). A stop's kind is that of what it is (bus, tram, S-Bahn), not of its id. A bus stop is the
8 m of kerb behind where a bus's front stands, 0.8 m off the lane (assumed), reached from the nearest
walk link within 60 m on its grade and on its own side of the kerb, whatever side traffic drives on.
A pattern is a line, its `route` after the trains'; its runs of the day are there once, at their
planned times, with the same arcs, so changes go between all kinds. `serves` in a query leaves out the
calls that will not be made. After a live edit the numbers stay; a stop the edit took away keeps its
place, without runs. Not modelled: a rider does not plan with a late bus's real time.

TASK-298 routes aircraft on the airside graph (`routing/airside.ts`). An arc is an edge in one
direction (`2e` along its line, `2e + 1` against; a oneway edge only along). Dijkstra over arcs
from an arc (continuing from its end) or a node, to the first arc a goal accepts; cost is length,
four times on runway edges, times a caller's factor. The sim further penalizes runway transit
and increases the cost of edges locked in the opposite direction. An arc is admitted when its edge's code admits the aircraft's
and, for a lead-in, when it is the goal stand's. A turn from arc a into b (never b's reverse) is
taken when its deflection, measured over a turning radius on each side, is under 165 degrees and
needs a tangent `R tan(θ/2)` no longer than the shorter of the two edges or 1.5 R, whichever is
more.

## 8. Simulation

TASK-306 prepares aircraft motion profiles over a metric polyline with cumulative stations.
`src/sim/aircraft-motion.ts` samples position, heading, height above runway or pad, horizontal
speed, and phase at elapsed simulation time, clamped to the profile's duration. Taxi, pushback,
and tow brake for curvature and stop at a requested station. The caller supplies legal turns
using the catalogue's minimum radius and supplies extended runway centrelines for roll, climb,
approach, and flare. Approach samples reach zero height at the aiming station and end at the
requested exit speed. Helicopter profiles use vertical pad motion, forward transition, and
hover taxi. The profiles use nominal catalogue figures and have no engine dependency.
TASK-298 adds `taxiEntrySpeedMps` (the fastest a path can be entered and still keep its limits
and stop) and lets a replanned ground profile start up to 1e-6 m/s above its envelope (rounding).

TASK-298 moves aircraft (`sim/aircraft.ts`, `createAircraftFleet(graph, seed)`), created by the
engine only where `CompiledCity.airside` exists; its state enters `stateHash` only then. Aircraft
carry no persons and generate no road trips.
- **Legs.** A ground leg is a run of arcs (and runway stretches) as one polyline, its corners
  rounded with the type's turning radius where the segments leave room (tangent at most 45% of
  either); the aircraft's centre follows it from its tail at the start to its centre at the end.
  Motion is TASK-306's taxi, pushback or tow profile from the current station and speed to the
  current stop, replanned when the stop moves forward; air legs are its approach, take-off,
  climb and helicopter profiles.
- **Claims.** A moving aircraft claims the stretch of its leg from its tail less a margin to its
  nose plus braking distance plus the margin (extended 80 m ahead before it binds), as edge
  intervals and the nodes inside (runway edges and nodes excluded); no two aircraft's claims share
  an edge interval or a node, and an aircraft's stop is its claim's end less the margin. The
  margin is half `maxSpanM` plus 12 m. A parked aircraft, and one standing at a hold, claims only
  its body (and 10 m ahead), so it closes no junction another aircraft's leg crosses.
- **Order** (TASK-312, in place of whole-route direction locks and whole-route sweep admission).
  A movement is ordered when it is admitted: a departure or tow at its request (after TASK-319's
  ready-for-pushback hold), an arrival when it first tries to appear (its stand free, its landing
  and exit chosen). Its legs' swept bodies (sampled every 6 m, `SAMPLE_M`) are compared with every
  other aircraft's remaining legs (from where it is; an approach's taxi leg; an admitted movement's
  legs). Where bodies would touch, the one earlier in the order passes first: the later stops one
  sample short of the conflict until the earlier is one sample past it; on a stretch both follow
  each other on (same arcs, same direction) the later enters once the earlier is in ahead of it,
  and the claims keep them apart from there. The order is the order of admission (tows included:
  putting tows last starved them at Zurich); a re-routed departure (runway change) is ordered anew.
  TASK-329: an aircraft that has started (left its stand, appeared on approach) never waits for one
  that has not. Starting, it goes before the departures and tows ordered before it that are still
  at their stands (they wait for it instead, unless their parked body is in its way); it does not
  start while it would still wait for a queued arrival or an aircraft parked in its way (it waits at
  its stand or in the air). Started aircraft are thus in the order they started and
  the others follow in the order of admission. Rings of waits can still close through aircraft
  parked in the way (a stand's or a helipad's); one that lasts 60 s is broken where an aircraft can
  give way (one not started first, else the latest admitted; a started one only to another that
  has started). An aircraft waited for
  ignores the margins (claims, push-sweep check) of those waiting for it, which stand clear of its
  path. An arrival appears only when every conflict before its tail is off its runway is passed. A
  stand does not take a type whose parked body would stand in the way of one like it taxiing past
  on a taxiway or taxilane (Zurich's H11 to H14, 26 to 29 m from taxiway P); routes avoid edges
  where a parked aircraft stands in the way of the mover (factor 50), and an aircraft whose way an
  aircraft parks across waits short of it until it leaves its stand. Edges an aircraft will use are
  still marked with its direction; routes taxiing against such a mark cost 3 times as much.
- **Progressive order** (TASK-330). Admission orders only the conflicts within 300 m
  (`ORDER_HORIZON_M`) of either aircraft along its route; aircraft parked in the way are still
  taken over the whole route. Every 5 s each ground aircraft orders the conflicts that have come
  within 300 m: a pair already ordered keeps its direction; otherwise the one that can no longer
  stop short goes first, else a started one before one not started, else the one that gets there
  first (ties by admission). A direction that would close a ring of waits is not taken (the other
  is, or the pair stays open while both can still stop). A departure or tow at its stand does not
  wait for a queued arrival that cannot reach where they meet before it is past (90 s per arrival
  queued before it on its end, the 10 km final, its taxi; against the starter's push, tug and taxi
  plus 120 s); that arrival is ordered after it. An arrival behind another on the same way off the
  runway waits only until the leader's tail is a margin past the nose of one standing at its safe
  point (tail off the runway). TASK-342: a ground aircraft's body where it stands is tested against
  the other's sweep too, so a wait is short of a holder's wing in an adjacent lane.
- **Parked in the way** (TASK-339). A tow at its rest point counts as parked (route cost, waits).
  Of a pair, the one whose movement ends (stand, rest point, return) with its body in the other's
  remaining way goes second where it can still stop short. A departure or tow not started does not
  push back while it would wait, beyond its pushback, for an aircraft parked or at rest with no
  movement planned (a new admission is refused; an admitted one is dropped and planned again), nor
  while an aircraft still moving is to come to rest across its way. A taxiing departure ordered to
  wait for such an aircraft re-routes around it while a turn short of it is ahead; a parked
  aircraft that others stand waiting for plans its route off their bodies.
- **Runways.** A grant covers the runway a movement uses and each intersection area its path
  reaches (TASK-327). An intersection area is the overlap of two runway strips at their shared
  node, widened by the aircraft protection margin. The aircraft releases each area when its tail
  clears it. A ground leg stops at the mapped hold within 300 m before the runway node it enters
  (else 75 m short of it) until granted. It asks when first in line and gets the grant when each
  resource is free and the estimated clear time plus 20 s fits before its next booking. A crossing
  releases the runway when its tail passes the next hold beyond (else 75 m past the runway). An
  arrival appears about 10 km out (`FINAL_M`) on the extended centreline when its windows are free
  of bookings and holders and it keeps its spacing on final (TASK-330: 2.5 NM threshold to
  threshold, or the ICAO wake pair if longer, at the follower's approach speed; A388 super,
  double-deckers and widebodies heavy, private light, the rest medium; super to heavy, medium,
  light 6, 7, 8 NM, heavy to the same 4, 5, 6, medium to light 5), so several can be on final
  to one runway. At handoff to taxi, the runway retains the arrival's threshold time and wake
  category for the same spacing check on later releases (TASK-404). It books each resource from
  35 s before the threshold to 5 s after estimated
  clearance, then takes them 30 s before the threshold. If a holder remains, it goes around
  straight ahead at approach speed and its climb gradient, then queues again. TASK-330, on a
  runway that crosses no other (no intersection area): the booking starts 10 s before the
  threshold (5 s, `CLEAR_BEFORE_S`, plus the 5 s pad); at the decision a holder predicted off
  the runway by 5 s before the threshold does not force a go-around: the arrival commits and
  claims the runway once the holder is off, and goes around if it is still held 5 s before the
  threshold. It releases
  its runway when its tail passes the first hold beyond its exit (else 75 m past it). A departure
  releases its runway passing the far end. A ground aircraft that has waited 30 s for a runway
  window gets a gap on the resources it needs. A new arrival that needs one of those resources
  appears only when its window starts the waiting aircraft's occupancy plus twice 20 s after the
  last window on that resource (TASK-312).
- **Landing flow** (TASK-330). An arrival does not appear while an aircraft stands in its way off
  the runway that could not give way there. At the decision (30 s before the threshold) its way
  off is ordered: an arrival ahead on the same way off counts as clear if its exit speed profile
  has its tail past in time and no ungranted runway hold stops it before; a ground aircraft that
  can still stop short (and holds no runway grant covering its stop) gives way; ground aircraft
  not yet ordered with it are ordered then; anything else and it goes around. Its claim runs to
  its safe point only. No order gives a landing aircraft a wait short of its safe point. A
  crossing is granted behind a landing aircraft whose tail is 60 m past the crossing, rolling
  away (the runway is shared). A stop short of a runway moves back, 2 m at a time and at most
  150 m, until the waiting body is clear of the widest type the runway takes rolling on its
  centreline. A tow does not start while an arrival on final, or the next to appear on an end,
  would meet its route before that arrival's tail is off the runway, unless that arrival is
  already ordered to wait for the tow. Tows run at towbarless-tractor speeds (7 m/s, 6 m/s for
  double-deckers). An arrival leaving the runway whose claim would stop it short of its tail clear,
  behind an ordered arrival standing on the same piece of the exit, finishes vacating to its safe
  point inside the claim it already holds, the leader's rear margin still separating them
  (TASK-383, ICAO Doc 4444 7.10; `T383=0` turns it off).
- **Tows and the way off** (TASK-382, ICAO Doc 4444 7.6 and 7.10, Doc 9476). A tow's route keeps
  off the taxiways arrivals have left the runway by, up to their tail clear, with the
  parked-aircraft route cost. A tow does not start while its way meets the way off of any arrival
  ordered to land, queued or on approach, unless that arrival waits for the tow; it waits at its
  stand and plans again on a later try. `T382=0` turns both off.
- **Hold at release (`T366=h`).** Ground traffic holds short if it cannot clear the arrival's way off in time.
  Off when unset or `0`. Heathrow peaks were 439/197/8 completed/landed/go-arounds against 435/194/10, with a
  19 s seed-1 tail stop. Day 2 stalled at 513 completions behind a parked tow, undetected by the gridlock indicator.
- **Exit swap (`T366=s`).** At commitment, try another way off without adding runway crossings. Off when unset or
  `0`; can combine with `h`. No swaps in the Heathrow peaks. Day 1 gridlocked around 18:30 behind a departure at a runway gate.
- **Crossing order (`T367=c`).** Order an aircraft behind a lander if its crossing would keep it in the lander's
  way off. Off when unset or `0`. Heathrow peaks were 433/192/11. Days not measured.
- **Stand reassignment (`T369=1`).** After 300 s blocked by a parked aircraft, try the nearest free compatible stand
  of the booked kind with a clear way in. Off when unset or `0`. Heathrow peaks were 429/192/11. Days not measured.
- **Stand access (`T376=a`).** Try to book an arrival stand with a clear way in before falling back to the original
  choice. Off when unset or `0`. Heathrow peaks were 429/192/11. Days not measured.
- **Stand pairing (`T380=p`).** Prefer stands whose ways in and parked bodies do not block one another, for arrivals
  and tows, with the original choice as fallback. Off when unset or `0`. Heathrow peaks were 432/193/12. Days not measured.
- **Departure flow** (TASK-330), on a runway that crosses no other: a departure is granted its
  line-up behind a departure that has started its roll from the same end (its tail well clear of
  its line-up point, which is not behind the new line-up: TASK-346, never ahead of a roll), and
  takes off once no other departure on the runway still holds it and the wake time
  behind the last roll has run (super before a lighter class 180 s, a heavier class before a
  lighter 120 s, else 75 s, `DEP_SEP_S`).
- **Approach and landing.** Glide path 3 degrees, or the published steep approach by aerodrome
  (EGLC 5.5 degrees); aiming point 300 m past the threshold or a fifth of the landing distance;
  roll-out ends 40 m before the exit node at the speed the taxi leg can take. The exit is the
  first runway node past touchdown plus the type's landing roll whose turn-off has a route to the
  stand and whose predicted exit is free when the arrival books it. The exit is checked again
  before landing clearance. A reversing loop at the far end permits a backtrack when needed.
- **Line-up and take-off.** (TASK-312) Options in order: full-length entries; backtracks of up to
  1,000 m along the runway; intersection departures with a quarter of the take-off run to spare;
  longer backtracks. A way to the line-up that taxis along a runway is taken only when no later
  option reaches the runway by taxiways. A departure lines up at the first runway node from its end up to the
  threshold (or within 60 m of the end, half the runway at most: a full-length line-up past a
  threshold at the end itself, Zurich 32's entry 11 m in; TASK-302) that a route turns onto in the
  take-off direction (centre half its length or its
  turning radius past it, plus 5 m); otherwise it backtracks: onto the runway toward the end at
  the nearest node far enough out, along it, and round a reversing loop (right 60, left 300, right
  60 degrees at its turning radius, reaching (1 + sqrt 3) R) back to the centreline. It pauses 5 s,
  rolls, rotates and climbs 10 km past the far end, then leaves.
- **Pushback and tow.** From a stand whose stop is a dead end, the tug pushes it back along the
  lead-in and onto the straightest admissible arc at the root until the nose is 10 m past the
  root; a departure then waits 20 s (tug off, engines on) and taxis; a tow continues as a tow (no
  engines) to a stand or a node (`requestTow(id, { stand } | { node } | { hangar })`). A stand
  admits a type only up to its code and only with a way out (a push arc and a turn on from it).
- **Parked pose** (TASK-320). A leg that ends at a stand's stop (an arrival, a tow, an aircraft
  placed on its stand) ends on the stand's line: its last half length plus 1 m runs straight on
  the stand heading, so the parked aircraft stands on that heading with its nose at the stop. The
  corner before is rounded with the turning radius where the lead-in leaves room for the
  straight, tighter where it does not (London City's stands turn back 130 degrees 25 m short of
  their stops). Where the lead-in's last straight is shorter than that or off the stand heading,
  an alignment segment replaces the leg's end: from the route a turning radius before, to a
  point a half length, 1 m and a turning radius back from the stop on the stand's line, then on
  to the stop. A pushback starts from the same pose by the same rule. The stop moves along the
  stand heading so that the parked body keeps 1 m clear of the apron service roads across the
  stand's line: the least move, within the paved room ahead or 20 m back, that clears every road
  there and stands in no taxiway's way; where none does the stop stays (the report of TASK-320
  lists those stands). The drawn pose settles into the simulation's pose at the stop over the
  last two wheelbases (no longer into the mapped stand pose), so a parked aircraft is drawn where
  it stands.
- **Helicopters** land vertically on a helipad from a stated heading, leave climbing vertically
  then forward, and hover-taxi between helipads. The flight operations give the heading of the
  helicopter runway's end with the most headwind where the airport has one (a runway with no
  fixed-wing code, Zurich's H01/H19; TASK-302), else the fixed-wing flow's; helicopter runways
  are not in the fixed-wing configurations. TASK-358: a helicopter on a pad, or below 20 m on
  its way onto or off one (the low part of its landing or departure, a hover-taxi's whole way:
  its footprint), is in the fixed-wing order as an aircraft parked in the way: they wait short
  of its footprint until it has climbed clear. A helicopter does not start a departure or
  hover-taxi, and on a landing hovers at the point where it would come below 20 m, while a
  fixed-wing body stands in its footprint or one moving there cannot stop short of it (those
  that can are ordered to wait for it). TASK-405: an existing wait for the pad is not clearance
  for a longer sweep. If a fixed-wing aircraft already waiting cannot clear the departure sweep,
  the helicopter first climbs vertically to 20 m in its parked heading, provided that footprint
  is clear. A hover-taxi in the same situation is refused rather than waiting on both sides.
  An arrival at its hover point has not yet ordered aircraft to wait for it.
  TASK-399 also keeps unrelated helicopters out of that low footprint. A parked helicopter
  obstructs only with its body, not its next requested path. If its usual departure sweep
  would touch another parked helicopter, it climbs straight to 20 m before turning or moving
  forward, provided the vertical footprint is clear. Hover-taxi requests through occupied low
  footprints are refused, not left waiting on each other. An arrival waits off-map if its low final is
  obstructed by a parked helicopter, so it cannot reserve the way the blocker needs to depart.
  A helicopter commits only if its path stays at least 61 m from the remaining plan-view path
  of any helicopter already flying (including one that is hovering at its hold point). The
  61 m rounds up the 200 ft between simultaneous operation points in
  [FAA JO 7110.65 §3-11-5](https://www.faa.gov/air_traffic/publications/atpubs/atc_html/chap3_section_11.html).
  Applying it to the entire remaining path and using 20 m as the boundary of the low sweep
  are simulator assumptions, not local minima for the modeled airports.
  TASK-399 Phase 2 tests literal crossings of the finite fixed-wing arrival and departure paths
  by default (`T399X=0` turns it off). It holds a helicopter before dispatch or lift-off if its estimated crossing
  below 300 m is within 300 m vertically and 30 s either side of a fixed-wing passage. An
  arrival checks again upstream of the first affected crossing, aiming for 300 m laterally from
  all affected lines. It hovers there only until the current forecasts leave a gap. Forecasts
  use accepted approaches, granted line-ups and active take-off profiles, including recent flown
  passages. The helicopter takes no runway booking or claim and the fixed-wing admission rules
  do not read its crossing hold. This is a simulator rule for known movements, not a guarantee
  about future grants, a parallel-route rule, or a wake or visual-separation model.
- **Operations API** (TASK-299): `spawnParked`, `requestArrival({ typeId, runwayEnd, stand })`,
  `requestDeparture(id, end)`, `requestTow`, the helicopter requests, `drainEvents()` (landed,
  parked, off-block, departed, towed, go-around), `parked()`, `standFree`, `standAdmits`, `metrics()`.
  `engine.load({ airsideOperations })` can supply a scripted driver. The default driver
  (`sim/flight-operations.ts`) runs the airport's seeded flight schedule for the scenario's
  starting day on the runway configuration in use (below). Ground movements can run
  concurrently on separate paths and on shared directed taxiways with following-distance
  claims. Crossing and converging body sweeps take turns in the order above (TASK-312).
  Helicopters use separate pad slots and a shorter schedule.
- **Airside clearance.** Gates come from runway intervals and crossing nodes on the actual
  ground trajectory, including intermediate runway taxi and backtracks. A runway clearance
  checks that the path through the runway and its exit can be claimed. Approaches book a runway
  window at appearance and check the runway and swept ground route at the decision point 30 s
  before the threshold. An aircraft unable to secure both goes around. Runway use is sequenced
  so that this is rare (TASK-300; TASK-312: by the order above, an arrival appears only when the
  conflicts before its tail is off the runway are passed, and at the decision it needs its exit
  claimable through its length and the margin past the vacating point).
  Pushback reserves its
  swept aircraft body against neighbouring occupied stands and conflicting lead-ins until the
  push ends. Sweeps follow the rounded trajectories and use fuselage, wing and tail rectangles.
  TASK-319: a fixed-wing departure or tow enters `ready-for-pushback` once requested. The
  aircraft holds its stand and stays stationary with engines off while its tug prepares to
  move it. The minimum durations are 10 s for double-deckers, 8 s for widebodies, 6 s for
  narrowbodies and regional jets, and 5 s for turboprops and private aircraft. Off-block is
  recorded when the departure has clearance and starts moving. Helicopters depart as before.
- **Stands and service.** Stand selection checks that the type can land, reach the stand,
  push back and depart on the chosen ends. Passenger flights prefer contact stands. Private
  and cargo flights prefer their designated stands where available. Within each kind the
  allocator prefers the smallest suitable code, then the shorter combined surface route. It
  checks both stands' parked bodies and pushback sweeps before pairing neighbours. Arrivals with no
  stand wait off-map at the entry to the final approach for up to 30 minutes. A diversion
  cancels the paired departure. Turnaround starts when the aircraft parks. Long turns can
  move to a remote stand, maintenance uses a maintenance or nearest hangar-apron stand, and
  overnight aircraft use remote parking where available, with a return tow due 20 minutes
  before departure when they need to return to a contact or general-aviation stand. A scenario
  opened partway through the schedule places aircraft whose
  turns are already in progress on compatible stands. The bundled airports' browser showcases
  run to midnight from the stored start time. The archives remain unchanged.
- **Flight board.** The worker exposes the day's schedule, movement states, delays and stand
  occupancy separately from the per-frame pose snapshot. Counts cover movements scheduled
  at or after the scenario start. London City's timetable spreads the seeded movements across
  operating hours, retaining morning and evening demand, and allows three minutes of taxi-in
  before turnaround. Arrival delay is actual touchdown minus scheduled touchdown, and departure
  delay is actual off-block minus scheduled off-block, each floored at zero. Departure completion
  still requires the aircraft to reach the end of climb. The status bar shows the movement count,
  and the inspector shows the board and the code, kind and occupancy of a picked stand.
- **Snapshot.** `VehicleSnapshot.aircraft`: id, registration-like id (by ICAO prefix), type,
  position, height, heading, speed, state (approach, flare, landing-roll, go-around, taxi,
  holding, line-up, takeoff-roll, rotation, climb, parked, ready-for-pushback, pushback, tow and the helicopter
  phases), engines running, on runway, airborne, gear down (on the ground, below 600 m on
  approach, below 150 m climbing), stand, runway end and the airside edges ahead.
  In `ready-for-pushback`, `pushbackReadySinceS` gives the simulation time when retraction
  began. Bridges stow within 4 s and use the timestamp when snapshots skip part of that interval.
  `VehicleSnapshot.airfield` (TASK-301, `fleet.airfield()`): per runway the end arrivals and the
  end departures use (-1: none), the holding positions whose stop bar is off (an aircraft granted
  past it whose tail has not passed the hold node) and the glide slope. The ends in use are the
  latest requested, or those `fleet.setActiveEnds({ arrivalEnds, departureEnds })` names; once a
  runway configuration is set they are its ends from the moment it opens. Its `runways` field
  (TASK-300, additive, present once a configuration is set) gives the open configuration, the
  ends open for arrivals and departures and, during a change, the configuration it changes to,
  since when, the closed ends still in use and the departures re-routed so far. Not in the state
  hash.
- **Runway configurations** (TASK-300). The flight operations build TASK-308's chooser over the
  airport's runway ends, with the configurations and time-of-day concepts of the airport's own
  `runwayOperations` (TASK-305, set in the flight board), else of `airportRunwayConcepts` by ICAO
  code, field by field. London City derives configurations by wind alone. Boston uses its
  southwest and northeast flows on non-crossing parallels. Under TASK-328, Zurich lands on 14
  and departs on 16 and 28 from 06:00 to the 23:30 night closure, with east and south as wind
  alternatives. Heathrow keeps landings on 27L and take-offs on 27R all day in westerly wind, with
  09L arrivals and 09R departures in easterly wind. The chooser applies the airport's tailwind
  limit or 5 kt and the strictest maximum demonstrated crosswind of the types in
  the airport's mix (`demonstratedCrosswindKt`, stated approximations of the manufacturers'
  figures). The wind starts at 240 degrees, 8 kt and is set by `engine.setAirportWind`
  (protocol `setWind`; the flight board's wind control). The configuration is chosen at the
  start and again only at a concept's time boundary or when a wind change takes an end it uses
  past a limit (or while closed); it can be null, a closure. `fleet.setRunwayConfiguration`
  runs the change: the ends the new configuration drops close at once (no approach appears and no
  departure is granted its line-up there; ends kept in the same role stay open); approaches
  already on final land, aircraft lined up, rolling, climbing out or going around from a closed
  end and runway grants for it complete. Queued arrivals and departures not yet started take the
  first new end that reaches their stand. Departures from a stand with multiple eligible ends
  weigh the taxi distance against the departures queued for each end. A taxiing departure bound
  for a closed end is re-routed (tried each second). While moving, it keeps its leg up to the
  first node far enough ahead to brake and turn (and at least half its last edge ahead), then
  continues toward the new line-up. Passed runway gates stay passed and new edges are locked
  after checking the swept path. At a closed hold, the new leg must preserve the stopped pose
  and any required clearance. The aircraft keeps its admission order and taxis back to a
  compatible stand if it cannot reach an open end. A departure holding a runway grant keeps its route.
  The new ends open when no aircraft uses a closed end any more. Each change records its
  start, opening and the departures re-routed (`fleet.runwayTransitions()`, `metrics().aircraft
  .reconfigurations` and `.rerouted`). Stands are chosen for the configuration in use; with
  several ends, each turn takes the arrival and departure end pair that serves its stand at least
  cost. Taxiways within 15 degrees and 400 m of a runway in use prefer the flow toward the
  departure threshold: the other direction costs three times its length in routing (the factor of
  an edge locked the other way), so taxiing against the flow is avoided where an alternative
  exists. Mapped one-way taxiways keep their direction.
- **Taxi-flow preferences** (TASK-323). `sim/taxi-flow-preferences.ts` derives a direction for
  each taxi edge from the open runway ends. It iteratively routes between stand roots, arrival
  exits and departure line-ups, charging up to three times the distance against assigned flows.
  It keeps majority directions where the resulting routes agree and leaves shared access and
  unused edges neutral. The resulting threefold routing cost is a soft preference. Results are
  cached per compiled graph and set of ends in each role for TASK-322's block clearance.
- **Road crossings** (`sim/airside-give-way.ts`): a crossing is closed while an aircraft below
  100 m is within the larger of 150 m and 25 s of it on its path, until its tail is 10 m past. A
  road vehicle meeting a closure decides once per closure: it stops at the crossing's stop if it
  can at its comfortable deceleration, else clears. Aircraft never stop for road vehicles.
- **Airside ground vehicles** (TASK-316, `network/airside-service.ts`, `sim/ground-vehicles.ts`).
  The service network is read from the compiled city alone: the lanes of mapped `service` roads
  closed to cars (`access=no` or `private`) within 150 m of the taxi network and outside every
  runway strip (half the runway width plus 45 m), joined by their compiled movements and by a turn
  at each end of a two-way road; its largest strongly connected part is kept. A zone is a stretch
  of a vehicle's way within an airside edge's aircraft corridor (half the span its code admits,
  capped at the largest stand's, plus 4 m). Each stand's access point is the lane point nearest
  its aircraft's middle and at most 25 m ahead of its nose; bases (where vehicles join and leave
  the simulation) are the lane points nearest each group of stands and each hangar. The flight
  operations emit `drainTurnarounds()`: `on-block` (stand, type, ready-to-push time, whether it
  landed) when an aircraft stands where it departs from with no tow to come, `tow-planned`
  (stand, type, time) and `off-block`. A tow back is planned when the tow away is (at least 5
  minutes ahead), and a departure after a tow is ready no sooner than 5 minutes after it, so a tug
  can come; a tow away as the aircraft parks and the first departures of a run keep the fleet's
  timing and go without a vehicle tug (`metrics.unannounced`).
  `turnaroundVisits` gives the set and timeline: baggage trains (two on widebodies, one to three
  carts), a hydrant dispenser at contact stands for narrow- and widebodies or a fuel truck,
  catering for jets, apron buses off and on at remote stands, and a tug for each push from a
  dead-end stop or tow; service vehicles leave 5 minutes before the ready time, the tug comes 4
  minutes before the push or tow. Positions lie on lines parallel to the parked aircraft as the
  fleet draws it (catering, aft and forward baggage, fuel outwards on the starboard side, the bus
  to port), clear of its fuselage and tailplane in plan (wings and engines stand above apron
  vehicles) and of other parked hulls; vehicles drive in along their line from the end facing the
  access point and out forward, returning on nested outer lines, and reach the line ends from the
  lane round the aircraft (the shortest way over a ring of corners outside all positions, clear of
  every parked hull); ways out join the lane where it is 6 m clear of the hull. The tug backs onto the nose,
  where TASK-314's tug is drawn; from TASK-319's `ready-for-pushback` through the push it is
  `attachedTo` the aircraft and hidden; it stays on through a tow and leaves forward and aside
  where a push ends, or round the aircraft to the new stand's lane after a tow (as from a push). Vehicles read the fleet snapshot
  once a second; aircraft never see them (the fleet's hash is the same with or without them).
  `fleet.movementSpace()` (read only, additive) gives the space aircraft movements may sweep, as
  TASK-299's bodies: each parked aircraft's planned pushback (its stand envelope), a push under way,
  an arrival's lead-in into its bound stand, and each moving aircraft's next 150 m. Vehicles hold
  clear of that space (but their own aircraft's, which their timeline keeps them out of) and leave
  a position it covers: a parked aircraft's push from 5 minutes before it is ready or due to be
  towed, the rest at once. They give way to aircraft by entering a zone only when no moving aircraft is within its radius plus 30 m
  or routed through it within the larger of 250 m and 40 s, and only when their way beyond it,
  the junctions in it and its merges are clear; to each other by following on lanes, one at a time
  through each junction (from 6 m before it), merging only into a clear lane, one mover per stand
  (released after 20 s held up), holding short of standing vehicles and parked hulls (past a
  hull that reaches over the way they edge 1 to 4 m to the far side where that clears every
  parked hull, else detour round its end), and a last guard that refuses any step onto
  another body. Two vehicles that still hold each other off for 15 s, or one held up within 45 m
  of its base, leave the simulation (`metrics.withdrawn`); as the last resort, so does one in the
  next 3 s (at least 15 m) of an aircraft's movement, under a parked hull or on another vehicle
  after a step (`metrics.cleared`). `metrics.droppedBy` counts dropped visits by cause. Snapshot `groundVehicles` (poses,
  carts, `attachedTo`, stand); `metrics.groundVehicles`. Not in the state hash.

TASK-136 operates only mapped, at-grade road facilities with a scheduled service. Compilation
adds per-lane painted stops, lane/movement conflict spans and rail-coordinate road spans to
each facility; movement segments use `-movementIndex-1`. The controller advances on fixed
simulation ticks, independently of drawing. Its snapshot `rail` contains facility-ordered
`crossings` (0 open, 1 warning, 2 closed), `railReady` (1 only while closed and clear of road
traffic), and authoritative articulated `trains`, including trams. Warning lasts three seconds
before closure and begins at least twelve seconds before nose entry, increased for the fastest
approach's braking time. A driver already beyond the marking, or unable to stop within its
class's comfortable braking distance at warning onset, clears; the service waits before its
nose enters the road band until the whole road vehicle, including a rear on the preceding
lane or movement, clears. Road entry also requires downstream storage for the full vehicle
past every conflicting track and any intervening junction movement. An open, isolated single
lane may admit a moving platoon when its exclusive downstream prefix fits every intervening
vehicle's full length plus gap, without moving any stopped or queued body. That prefix ends
before road or pedestrian stops, access points, another served crossing, and the lane end
(with a maximum-body rear guard). Lateral lanes, parking manoeuvres and clearance across a
junction retain strict admission. A road red inside that
clearance holds entry; release removes only the crossing obstacle and never grants a road
signal. Unserved, pedestrian and grade-separated crossings impose no road restriction.
TASK-202: a driver obeys, and is committed by passing, only a facility's stop marking for the
encounter it guards on the driver's path: one of the facility's spans reached from the marking
through movements, lanes whose movements all lead to one road, and lanes with that facility's
own marking or span. A marking for a turn the driver does not take, with the same facility met
again from another approach further on, neither holds nor commits it.
An admitted vehicle that stops wholly upstream of the physical conflict yields to rail and
holds there before resuming. Gridlock recovery is exempt only while a protected rail stop is
the binding obstacle at the stopped vehicle's nose; an open crossing's downstream queue
remains subject to ordinary recovery.

At a junction beside a served crossing, a competing turn must have room for its full
vehicle and gap beyond the last shared conflict zone. Storage accounts for cars already
entering or granted that exit. A car whose body is on the tracks can receive the first
legal grant to clear them. Signal, yield-gap, stop, occupied-zone and merge checks still
apply, and turns on red wait for green candidates.

Each scheduled occurrence has its own progress clock. Exceptional road blockage pauses that
service before the crossing; occupied rail sections and same-tick reservations hold following
or opposing services, while unrelated routes keep advancing. Delayed services also retain
admission priority over new occurrences of their own route, over those that run a shared track
in the opposite direction, and over those that, on the delayed clock, would be on a shared track
while the delayed service still holds it (a standing one holds every shared track still ahead of
it; TASK-228). Protection remains until the last carriage clears the entire road band plus one
second; overlapping warnings and services combine by the most restrictive state. That final
second uses simulation time from the actual tail clearance, so a later service hold at another
crossing or rail section cannot extend it.
Live edits retain that timestamp only for the same facility and motion interval.
Pausing freezes these clocks; restart reconstructs
them from the timetable. Live edits remap progress by route identity, requested departure and
cycle, discard removed services, rebuild road spans, and hold a service upstream if the edit
places a road vehicle in its crossing.

TASK-454: the trains of a run stand behind `RailMover` (`sim/trains/mover.ts`): runs by departure
and cycle (the run id of `trainRunId`), poses, calls not left yet, delay, the crossings road
vehicles hold against them and the states they give the crossings. The clocks above are its first
implementation (`sim/trains/timetable.ts`). Without a run readers ask `plannedTrains`, the same
view of the timetable. `SimParams.trains: 'stateful'` runs TASK-423's trains instead
(`sim/trains/engine.ts`: blocks, fouling zones, braking, dwell, delay; 0.1 s steps), warm-started
from the longest route's duration before `startS`. Their state joins the state hash, and a live edit
of the roads keeps it and links the crossings again (other tracks or another timetable start anew).
TASK-489: they take the plan's `blockTrack` and `dwell` disruptions (`trainDisruptions`,
`sim/trains/stateful.ts`) at load and after every live edit, kept trains included; a train already
dwelling keeps its departure.

A crossing is a block to such a train. It claims it before it would have to brake for it, and only
once the road is closed, empty of committed and standing vehicles, and warned in full before its
nose could be there; refused, it brakes and stands 5 m short. It claims with it every track until
its tail is off, and every crossing it would otherwise stand on, so that it stands on a crossing only
at a stop. The road warns by the train's real position at its fastest, as long before as on the
clocks (sooner only where the train must claim before that, by its braking or the crossings before
it), and opens one second after the tail. It opens again ahead of a train that has stood 10 s for
another train, or at once behind a crossing cars hold; where cars hold one of several claimed
together, the empty ones open after 10 s, since those cars may wait there. A train at the map edge
waits outside for the same warning.

`RailSnapshot.runs` then gives each train under way or waiting outside: delay, what holds it, its
calls. Station displays and the train inspector read it (minutes late, planned times); where nothing
runs they show the plan and say so. `Metrics.trainsStanding` names the trains that have stood
1,800 s with their cause; they are not moved. Riders board when the train stands (TASK-455), the
transit router keeps planned times, and nothing in the app turns the switch on.

Snapshot poses are allocated only on request, and road
occupancy scans only occupied influenced segments. Crossing-held road vehicles do not enter
gridlock recovery. No rail field enters canonical project data.

A service positively held before one facility by road occupancy may release its own warning
at a separate, not-yet-entered downstream facility to let that road discharge. Other services'
protection, occupied rail bands and tail guards still apply. Once the upstream hold clears,
the downstream facility starts a full fresh braking-aware warning; the service may approach
but waits before nose entry until that warning completes. These per-occurrence warning
clocks pause with simulation time and survive live edits only for the same facility interval.

TASK-102 keeps garage stock and person car chains in `sim/parking.ts`, separate from place
event admission. Initial residential stock uses residents times scenario car share, bounded
by slots and distributed across facilities; explicit `occupancyAtStart` wins. Otherwise work
and school garages start 70% occupied from 09:00 to 17:00, retail 35% from 09:00 to 20:00,
and other non-residential garages start empty. Initial trips reserve distinct parked cars;
an exhausted origin is a counted `no_parking` failure. A successful departure decrements
stock once, including across gridlock respawns (recovery queues sit outside garage stock).
Arrivals increment atomically, never beyond
capacity, and keep the car's facility for its next trip. These states participate in hashes.

TASK-125 claims parking when the room-required choice pass accepts a reachable entry. A car
holds at most one claim: an exact roadside space, or one capacity unit in a hard garage or lot.
Claimed roadside spaces are unavailable to other cars; hard facilities drop out when occupied
plus claimed reaches capacity. Entry checks exclude the asking car's own claim. The full-facility
departure forecast makes no claim. TASK-153: a car choosing as it leaves counts its own parked
car and space as free, so it can claim a place in the facility it is leaving. Soft inferred
garages remain unlimited and are not counted.
Choosing again, entry rejection, parking, failure and gridlock respawn release through the same
parking release operation; trip accounting covers every terminal path. Claims never move origin
stock. Live edits remap claims by facility/entry id and space ordinal, releasing removed targets.
Claims and their start times participate in parking hashes and the engine's claim snapshot;
parking detail reports a claimed strip space before its manoeuvre. A debug engine flag checks
claim ownership and counts after each step. Metrics record entry rejection locations and the
empty time of released and still-active strip claims (including the pull-in).

TASK-103 gives visible spaces exclusive stock and arrival reservations. TASK-118 replaces
its stationary holds with front-bumper trajectories. A strip arrival stops at its slot,
then drives forward and reverses along an S-curve for parallel parking, or takes a forward
arc for angled/perpendicular parking. The pull-in lasts `parkManoeuvreS` (8/4/4 s); the lane
is held until the entire body clears it. A departure removes the parked sprite, follows the
reverse path over `leaveManoeuvreS` (4 s), holds its accepted lane gap and joins at speed 0.
Both admission directions require room ahead for the full swept body, including the forward
setup of a parallel manoeuvre. Local reversing departures also allow for traffic that can
reach their access point during the leave duration.
Curve progress is eased, and snapshots carry the moving body throughout the handover.

A lot arrival obeys connector admission, reserves a free reachable stall, releases its lane
and becomes `in_lot` (counted among driving trips). TASK-164: from a street it holds the lane,
as a kerbside arrival does, until its body has left the lane's band (lane ends respected).
TASK-156: it keeps `minGapM` clear of lane cars ahead on its lot's aisle lanes and their joining
movements, other than cars bound for the lot (their admission orders them). On a public aisle, which
through traffic drives, it is a lane's occupant while its body is inside that lane's band, at the
farthest station its body reaches there, so lane cars follow it and departures' gap checks see
it; it enters such a band only with the following gap ahead and the braking distance of the car
behind, and an entry on such a lane keeps it in the lane. A private aisle's lane cars are
departures from its bays; TASK-164: such a departure keeps its reversing room (its swept lane
stations and `minGapM`) from every arriving lot car whose body is in its lane's band without
being the lane's occupant, now or anywhere along its path at `lotSpeedMps` during
`leaveManoeuvreS`. It follows its local shortest path at
`lotSpeedMps` (2.5 m/s), keeps `minGapM` behind a leader and gives a merge to a car already
across it; tied approaches use distance, then id. Narrow local paths admit one entry cohort of
arrivals at a time to prevent opposing cars deadlocking. TASK-153: departures, including one
holding for a street gap, refuse an arrival only where its path to its bay and its pull-in come
within body clearance (half of each width plus 0.3 m) of a departing body, now or along the
rest of its leave manoeuvre, drive-out to the hold and merge. A bay blocked so gives way to the
next free bay in choice order whose way is clear, and a claim moves with it. A departure still
waits while any arrival is in the lot. TASK-442: it also waits while a car still leaving the lot is
bound for it again (a trip between two places the lot serves), and a car whose choice at departure
is the lot it leaves waits in its bay, holding no claim, while others leave; otherwise the one
stands at the entry in the other's gap, and the other in its way (Munich pk:2048). Reversing departures take an aisle
gap, leave their stall and follow the local path toward an outbound entry. TASK-150: they hold
at the path's farthest pose whose whole body is clear of the exit lane (a path with no clear
pose holds where it starts), keeping their claim; lot followers queue behind them. From the
hold they wait for the existing spawn/insertion gap and connector budget, the gap checked at
the join station: past the hold's nearest lane station by its distance from the lane centre,
capped at the stop line or the connector, whichever is later. Their route starts at the
connector; a destination between the two (their own lot, chosen again) is where they join
instead. The grant inserts the car there at speed 0, so following traffic treats it as a lane
occupant before its body crosses the lane edge; the body then merges (`merge` phase) along a
front-bumper curve at `lotSpeedMps` and drives on. A lot aisle mapped on a road is such a
lane: the car joins it where its path first meets it. TASK-157: the hold is also clear of every
other lane the body would stand in (TASK-175: any lane within a body length and width of the
drive-out, not the lot's own aisles, kept only where its surface abreast of the body's middle is
within 4.5 m of the exit lane's surface at its connector, section 5; so a bridge overhead never
holds the car, while a road at grade that is not part of the exit's street, or a ramp still near
the ground, does): such a lane joins the set until a pose is clear of all, or the car keeps the
exit-only hold if none is. The lanes the merge curve then crosses before the exit lane (at the
lot's level, by the same rule) each need the same spawn gap, with followers' braking, around the
station span the body covers there, checked with the join gap at the grant. From the grant until its body has left a crossed lane, that span is a
standing obstacle for the lane's traffic (and for traffic about to enter it), clamped like a stop
line, and no spawn or lane change lands in it. A car turning into the same mouth on the
exit lane (TASK-149's yield) stops the departure's length and spawn gap short of the connector or
the join station, whichever is earlier (TASK-153), so it never stands in the gap the grant
checks; one turning in from a crossed lane stops the spawn gap short of its span. TASK-289: a car
bound for a lot entry where its body would stand over a crosswalk (keep clear, section 8) stops
0.5 m short of it while the lot would not admit it at once, unless the lot is full and turns it
away there; no departure of the lot starts while such a car can no longer stop short of it. Held
on the crosswalk it held the walkers, whose wait held the crossing's span of the exit lane, where
the departure in its way waited for its landing (York pk:4462). TASK-152: a bay with a `departure` leaves as a kerbside space does: it takes the
departure's spawn gap (with the reversing room ahead) while parked, is inserted there at speed 0,
reverses out over `leaveManoeuvreS` and drives the aisle as a lane vehicle; it never starts in the
lot. A lot exit whose drive-out has no pose clear of its lane is offered only when no other exit
is. TASK-164: nor is one whose hold stands, lane ends respected, in the stretch of a lot aisle lane
a lane car can stand in (from where one enters it, by a movement or else its first spawning
connector, to its end if it leads on, else its last connector) or in a drivable movement joining
the aisle lanes (TASK-175: an aisle lane at another level than the exit lane does not count). A bay on an aisle lane that carries none of its exits gets a departure when that
lane passes at least one of them; the bay keeps every exit its departure does not pass
(`departureMisses`) as a lot exit where that exit's hold is clear, and the departure carries the
draw share of the exits it passes, so each exit keeps its share. Gridlock recovery
applies in a lot to a car standing for the way ahead or at its exit hold (TASK-442, section 8),
never to a parking manoeuvre or a parked car. Trucks and buses use garages only; garage admission and stock
rules are unchanged.

Occupancy changes atomically, and a dependent trip keeps the preceding trip's exact space.
An edit that removes an occupied visible space, or changes an active lot's circulation topology
(including bridges and portal directions) or a strip trajectory,
requires a restart before mutating the run. Unaffected edits remap stock, reservations and
moving cars by facility/connector id and local space ordinal. Motion phase and progress
participate in the deterministic hash. Active parking trajectories advance after the lane
commit and before gridlock recovery. Off-lane trajectory exports use `parking:<facilityId>`
as their segment id and do not contribute to road speed or queue statistics. Parking metrics
add mean entry-to-park, local drive and departure times, strip manoeuvres per simulated hour
and mean chosen stall rank.

Lives in `src/sim`. Fixed step `dtS = 0.1`. All randomness from the seeded generator in
`src/geo/random.ts` (mulberry32 or xoshiro128**, with uniform and normal sampling; shared by
sim, demand and routing); all iteration in index order.

```ts
interface SimParams {
  dtS: 0.1;
  vehicleClasses: Record<VehicleClass, {
    lengthM: number; widthM: number; maxSpeedMps: number; accelFactor: number; decelFactor: number
  }>;
  idm: { aMps2: 1.5; bMps2: 2.0; headwayS: 1.2; minGapM: 2.0; desiredSpeedSd: 0.08 };
  driver: { stopLineBraking: true; signalLineBraking: true;     // TASK-443, below
            waitingHeadKeepsClaim: false;                       // TASK-445, below
            letWaitingHeadIn: true };                           // TASK-490, below
  mobil: { politeness: 0.3; thresholdMps2: 0.2; safeDecelMps2: 3.0 };
  laneChangeDistanceM: 30;
  laneChangeDurationS: 2;
  mandatoryUrgencyM: 10;         // extra margin before a required change becomes forced
  cooperativeYieldS: 3;          // TASK-076: held this long, a car gets a gap from behind
  missedTurnAfterS: 30;          // TASK-076: held this long, it gives the change up
  headDetourS: 45;               // TASK-121: a stopped head tries another exit
  intersection: { decisionDistanceM: 15; gapS: 4; creepSpeedMps: 1.0;
                  zoneMarginS: 1.0; boxWaitS: 10 };   // TASK-065, B27 and B28
  spawnMinGapM: 8;
  gridlock: { respawnS: 180; fadeS: 5; maxRespawns: 3 };   // TASK-077
  linkCostAlpha: 0.3;
  linkCostIntervalS: 60;
  rerouteIntervalS: 120;
  rerouteHysteresis: 0.15;
  maxReplans: 3;
  routeNoise: 0.1;
  trains: 'timetable' | 'stateful';   // TASK-454, default 'timetable'
}

type VehicleState = 'queued_origin' | 'driving' | 'queued_destination' | 'in_lot' | 'completed' | 'failed';
type FailReason = 'no_route' | 'no_walk_route' | 'unsupported_mode' | 'destination_unreachable' | 'stranded'
  | 'no_origin_connector' | 'no_destination_connector'
  | 'gridlocked';                                     // TASK-077, after maxRespawns

interface TrafficEngine {
  load(input: { compiled: CompiledCity; trips: TripRequest[]; scenario: Scenario; population?: Person[]; busService?: boolean; params?: Partial<SimParams> }): void;
  patch(compiled: CompiledCity): PatchResult;   // TASK-051, live edits below
  step(n?: number): void;
  readonly timeS: number;        // seconds since midnight of the scenario day
  snapshot(): VehicleSnapshot;
  metrics(): Metrics;
  inspect(vehicleId: number): VehicleDetail | null;
  inspectWalker(walkerId: number): WalkerDetail | null;
  inspectPerson(personId: string): PersonDetail | null;
  signalTiming(): Record<string, number[]>; // TASK-170: demand-split greens by group or node id
  stateHash(): number;           // 32-bit FNV-1a, see below
}

interface VehicleSnapshot {
  timeS: number; count: number;
  id: Uint32Array; x: Float32Array; y: Float32Array; heading: Float32Array;
  speed: Float32Array; lateralM: Float32Array;       // lateral offset while changing lanes
  lane: Int32Array;                                   // lane idx, -(movement idx + 1) on a movement, or -2147483648 off-lane
  poseLane?: Int32Array;                             // >=0: authoritative parking pose, reference lane for layer/height
  state: Uint8Array;                                  // 1 driving, 2 queued_destination, 6 in_lot
  vclass: Uint8Array;                                 // car 0, van 1, truck 2, bus 3
  fade: Float32Array;                                 // TASK-077: 1, or falling to 0 before a respawn
  signals?: { phase: Int16Array; state: Uint8Array; next: Int16Array; walk: Uint8Array }; // TASK-170: per node
                     // phase (-1 no signal), stage (0 green, 1 amber, 2 all-red) and the phase amber and
                     // all-red lead to (TASK-194); per walk link 1 = walk green
}

interface PatchResult {
  version: number;        // compiled.version now loaded
  relocated: number;      // vehicles moved by projection (see live edits)
  stranded: number;       // vehicles that failed because their segment disappeared
  rerouted: number;       // vehicles scheduled for an `edit` route check
}

interface Metrics {
  timeS: number;
  trips: { pending: number; queuedOrigin: number; driving: number; queuedDestination: number;
           completed: number; failed: number };       // vehicle trips; whole walks counted separately
  failedByReason: Record<FailReason, number>;
  completedByClass: Record<VehicleClass, number>;
  meanTravelTimeS: number; meanDelayS: number;        // delay = travel - free-flow estimate
  roadSpeedRatio: Float32Array;                       // mean speed / limit per compiled road, for heat
  stepsPerSecond: number;                             // measured by the host, 0 headless
  respawns: number;                                   // TASK-077, over all trips
}

interface VehicleDetail {
  id: number; tripId: string; personId: string | null;
  vehicleClass: VehicleClass; purpose: VehiclePurpose;
  originPlace: PlaceId; destinationPlace: PlaceId; state: VehicleState;
  lane: number; positionM: number; speedMps: number;
  route: Route | null;
  routeReason: 'initial' | 'missed_turn' | 'congestion' | 'edit' | 'respawn';   // TASK-077
  waitingS: number; departedS: number | null; arrivedS: number | null;
  failReason: FailReason | null;
  respawns: number;                                   // TASK-077
}
```

TASK-100 stores class and purpose as dense `Uint8Array` indices. Class profiles default to:

| Class | Length m | Width m | Maximum km/h | Acceleration factor | Deceleration factor |
| --- | --- | --- | --- | --- | --- |
| car | 4.5 | 1.8 | unlimited | 1 | 1 |
| van | 5.5 | 2 | 120 | 0.85 | 0.95 |
| truck | 12 | 2.5 | 80 | 0.5 | 0.8 |
| bus | 12 | 2.55 | 80 | 0.6 | 0.8 |

Factors multiply IDM acceleration and comfortable deceleration. Desired speed is the road
limit times the trip's existing speed factor, capped by its class maximum. Following gaps
subtract the leader's length; rear clearance and follower space use the occupying vehicle's
own length. Spawn, MOBIL, merges, junction boxes, zone forecasts and committed exit clamps
use these same profiles. Lane permissions and patch projection use the trip's class;
rerouting also carries its purpose for TASK-101. Respawn preserves both indices. Old saved
`vehicleLengthM` is ignored. An unlimited maximum is `Infinity` internally and `null` in JSON;
the boundary schema restores it. T46 pins grid/town cars-only outcomes, travel times and
state hashes, and compares explicit all-car trips with legacy trips on the same tree.
TASK-116 re-pins these outcomes because feasible target sets let cars pass queues.

Step sequence, in this order every step:

1. Signals: compute each signalized node's phase state at `timeS` (TASK-170: advance actuated
   controllers on the previous step's vehicles and waiting walkers).
2. Spawn: for each `out` or `both` connector in index order, release queued trips whose
   departure time has passed while the lane has a free gap of `spawnMinGapM` at the connector
   and the connector's per-minute budget allows. TASK-460: the gap counts a vehicle whose front has
   left the lane, wherever it is, and one changing lanes, which holds the lane it leaves for
   `laneChangeDurationS`. A released trip gets a route request from the
   connector lane; `no_route` fails the trip without spawning. A trip that needs parking fails
   as `no_parking` only when a car from its departure lanes could reach one of its facilities
   (movements and lane changes on legal car lanes, `src/network/car-service.ts`); reaching none
   is `no_route` (TASK-155). A car leaving a parked space keeps `no_parking`. TASK-112 holds person car trips
   until their access walk arrives. Local walk trips use the walker path; bus, rail and walks
   with a gateway end fail with `unsupported_mode` (T15).
3. Proposals, for every driving vehicle in (lane idx, position descending) order, from the
   state at the start of the step:
   - Leader: the next vehicle ahead on the same lane or movement, else the one whose rear is the
     nearest on the way ahead: at the lane's end any vehicle that has left it, until its rear is past
     the end and its front off the movement it took (TASK-460: wherever that front is, along the
     movements it came by), and then the lane its own movement ends in. TASK-460: the way goes on, along
     the planned route, past lanes after the next junction until the longest body and `minGapM` are
     covered from the start of the first; a vehicle that arrives on its lane looks to that lane's end.
     `leaderOf`, `engine.ts`. TASK-444: the first car on a lane or movement also follows the
     car farther along (by the rears) that took another movement from the same lane, while that
     car's tail is short of its movement's end, wherever its front is, and only from the point on its own path where their
     bodies (0.1 m wider a side, each with its rear on its own path) would meet; `tailInMouth`,
     `intersection.ts`. A red or ungranted movement is a standing obstacle at
     the lane end (TASK-072: at the lane's `stopM`, see below). With `driver.signalLineBraking`
     (TASK-443, on by default) a car whose signal does not let it enter (red, or an amber it can
     stop for at `bMps2`) also brakes for that line behind a leader still short of it, not only for
     the nearer of the two; off, it follows that leader until the line is the nearer one. An arrival
     connector is a standing obstacle at its position when the place cannot accept the vehicle.
   - TASK-169, keep clear. `keepClearZones(city, true)` (`src/network/keep-clear.ts`) gives each lane's
     queue zones: crossing spans with a static queue reserve (below) and the mouths of lots and
     garages with spaces (implicit garages included) on public lanes, 8 m before to 6.5 m past
     each exit connector on its lane and 7 m either side of it on each lane of its street between the
     facility and that lane. A car whose front would stand (behind its leader, projected by the
     leader's braking distance but no farther than behind the leader's own stand, or at a stop)
     with its body on a zone stands 0.5 m short of the zone instead, and short of any zone that
     stand covers: from 1.5 times its comfortable braking distance short of that stand (at
     least `decisionDistanceM`), if it can stop there at `bMps2`, until it stands there. A zone
     its body covers at its destination connector does not count, nor does one that would put
     its rear on the movement it came by. A head at its stop line first moves up, as far as
     0.5 m short of the line, when its body then clears the zone (a zebra within a car length
     of the line); one held short counts that stand as its stop line (stop signs, turn on red,
     entry requests). A spawn or lot exit whose body joins inside a mouth zone needs only
     `minGapM` to cars standing beside it; moving traffic keeps the spawn gap and the
     follower's insertion check. TASK-180: they zip in one at a time. A standing car that such a
     join came in front of within the spawn gap has let one in at that mouth; until it has
     passed, the next join there in front of it needs the spawn gap (without this a lot or
     garage emptied into the queue while the through car behind its mouth waited).
   - Acceleration from IDM. With `driver.stopLineBraking` (TASK-443, on by default) the head at a
     stop sign instead brakes at `bMps2`, harder only when that no longer suffices, to the stand it
     waits at (`minGapM` short of its line, or keep clear's stand), without the headway IDM keeps to
     a standing leader (`stopAcceleration`, `idm.ts`), and follows only the car ahead past the line.
     Both options off are the simulation before TASK-443 to the bit; neither has an interface control.
   - Lane change proposal: mandatory toward `targetLanes` when the distance to the lane end is
     below `changesNeeded * laneChangeDistanceM + mandatoryUrgencyM` (accepts gaps down to
     `minGapM` and may slow to `creepSpeedMps`), otherwise discretionary by MOBIL. A proposal
     names the target lane and the position.
   - Intersection entry request when no grant exists yet, the vehicle ahead on the lane (if
     any) already holds its grant, and the distance to the lane end is within
     `max(decisionDistanceM, v^2 / (2 * bMps2) + minGapM)`, so a car asks before the ungranted
     stop line would make it brake and a platoon flows through a green.
4. Resolution:
   - Lane changes are accepted in proposal order when the target gap is still free given
     already accepted changes this step.
   - Per node, entry candidates are sorted by (priority desc, right-before-left under right-hand
     traffic, waiting time desc, id asc). A candidate is granted when its movement is green or
     uncontrolled-allowed, no vehicle holds a grant on or drives on a conflicting movement (TASK-064: no vehicle
     holds a grant on a conflicting movement while still on its approach lane, or drives on
     it with its rear not yet past the end of that movement's conflict zone with the
     candidate's movement, `position < endM + occupant.lengthM`; a vehicle that has cleared the
     zone no longer blocks), the last vehicle on the
     exit lane is at least `candidate.lengthM + minGapM` along it (downstream blocking), and for
     yield and stop nodes every vehicle approaching on a conflicting higher-priority movement
     is at least `gapS` away (TASK-064: measured to the start of its conflict zone with the
     candidate, the rest of its lane plus `startM`, not to its stop line). Stop nodes require a minor-approach vehicle to stand at the
     stop line continuously for at least one second before requesting entry. Waiting behind
     another car away from the line does not count. Several vehicles may hold grants on the same movement (movements
     from one lane never conflict); car-following keeps their spacing. A grant persists until
     the vehicle leaves the movement, except that a signal change revokes grants of vehicles
     still on the approach whose movement can no longer be entered.
   - TASK-065, zone reservations by time (B27). A vehicle holding a grant, on its approach
     or on its movement and before a zone's end, no longer blocks a candidate outright. Both
     occupancy windows are forecast from current speed with the car's current IDM
     acceleration, the approach and the movement each at their own speed limit: the holder's
     from reaching `startM` to its rear passing `endM`, the candidate's likewise for its own
     zone. The candidate is refused when the two windows, each widened by `zoneMarginS`,
     overlap; it may go before a distant holder or after one that will have cleared. A
     vehicle whose rear is past the zone end never blocks, as before. (As merged: expected
     arrival rather than the earliest possible one, which the backstop below makes safe;
     T21 sampling found no overlap.) Safety backstop: a vehicle on a movement
     treats the start of a conflict zone as a standing obstacle while another vehicle is
     inside that zone (front past `startM`, rear not past `endM`), and the commit clamps it
     there like an ungranted stop line; the run counts such hard zone stops in `Metrics`
     (`zoneStops`), which T22 expects to be rare, not zero.
   - TASK-445, a waiting head keeps its claim (`driver.waitingHeadKeepsClaim`, off by default, no
     interface control). Give way protects a car that moves; one that stands is passed by a lower
     stream for as long as that stream rolls. On, at junctions without a signal, outside groups
     and not for a head whose movement is a merge: a car is refused (`gap`) while the head of a
     conflicting approach that outranks it was refused in this step or the last for the car's
     stream, or for room on the exit lane both want. In a jam the streams take turns: a head whose
     exit lane a car it does not outrank has entered before it is let in by the next standing car
     for that lane. No parameter. The state it reads is not in the hash; a live edit resets it. Off
     is the simulation before it to the bit.
   - TASK-490, a long-waiting head is let in (`driver.letWaitingHeadIn`, on by default since
     2026-12-03 (owner), no interface control). On, at junctions without a signal and outside
     groups: a driver who can still stop before its line at `bMps2` (or stands) is refused (`let-in`) while the head of a
     conflicting movement has stood at its line for 60 s, longer than the driver, and was refused
     in this step or the last for another movement's traffic or for room on the exit lane both
     want. And a vehicle that gives a mandatory lane change up after `missedTurnAfterS` with no
     fallback keeps its hold time at `cooperativeYieldS`, so its yielder keeps the gap. The state
     it reads is not in the hash; a live edit resets it. Off is the simulation before it to the bit.
   - TASK-065, keep the box clear (B28). A candidate whose exit lane does not have room for
     its whole length past the movement (the rear of the exit lane's last vehicle, projected
     forward by that vehicle's speed over the candidate's time to cross, at least
     `candidate.lengthM + minGapM` along the lane) is not granted, so it waits at the stop line
     rather than in the junction. TASK-131 Phase 3 / B56 bounds that forecast by leaders,
     destination connectors and red stop lines, and by `boxWaitS`. Cars already crossing toward
     the exit also consume its space. After `boxWaitS` standing, admission needs actual rear
     clearance; waiting never replaces it with front clearance. Controlled movements recheck
     this storage when the front actually enters, since an approach grant can become stale.
     TASK-165/TASK-381: exit storage starts at the far edge of a crossing with a static queue
     reserve at the node the lane leaves, or at the lane cut if there is no such reserve.
     The reserve also governs queued stopping positions. Marked and signal crossings retain
     it, as do unmarked spans on junction-group inner roads and on conflicting approaches
     anchored to the crossing node. On other unmarked exits with conflicting movements, the
     reserve applies only if the near edge is less than 5 m past the lane cut (a 4.5 m design
     car plus 0.5 m clearance). The ordinary body-plus-gap storage check, walker priority
     and active holds, parking-mouth reserves, and the parking-arrival interlock are unchanged.
   - TASK-131 Phase 3: group entries check the entire routed path through inner roads and the
     final exit again when the front crosses the entry, including cars already admitted whose
     exit space is reserved. Forecasts stop at a leader, destination connector or red stop line,
     and never extend beyond `boxWaitS`; waiting never relaxes this group rear-clearance rule.
     Conflicting group paths wait outside until the admitted car's rear clears the relevant
     member movements; already-cleared members do not reserve the rest of a long group.
     TASK-154: a member the admitted car has not reached yet holds the entry only while that
     car, from its current speed at full acceleration up to its maximum speed, could reach the
     conflict zone before the entering car's rear clears it plus `zoneMarginS` (canGrant's timing).
     Before this, a stream admitted at another entry of a large group (Munich group 10 at
     Donnersbergerbrücke) held a merge for its whole traversal and starved the signalled entry.
     The chosen movements persist through inner roads, whose member stop, yield and signal
     controls do not stop a cleared car. Physical following, conflict-zone backstops and walker
     holds remain active. Required safe lane changes and destinations on inner roads remain
     reachable; discretionary lane changes and congestion/parking reroutes wait until group exit.
     A fallback or proposed head diversion uses the suffix from its actual landing lane, even
     when it enters the incumbent route's next road; replanning invalidates cached entry paths.
     Outstanding exit slots cannot exceed the lane's finite storage, including when a moving
     occupant's projected rear would lie beyond the lane end.
     A required inner lane change targets the reserved movement's source lane, even when the
     road route also accepts the current lane through a different downstream lane-change plan.
     Exit, gridlock recovery and live edits release the derived group reservations.
     A short external exit that cannot store the vehicle carries its clearance through any
     conflict-free uncontrolled continuations to downstream storage. A mainline merge keeps
     its rear-gap, insertion-deceleration and approaching-follower safety checks; only an
     ungranted outside ramp waiting on this car's existing reservation loses its priority claim.
5. Commit: `v = max(0, v + a * dt)`, `x += v * dt`. A vehicle that passes its lane end enters
   its granted movement, then the to-lane. A vehicle that reaches an arrival connector completes
   if the place accepts it (capacity and throughput), otherwise becomes `queued_destination` at
   the connector position and blocks the lane behind it (T08). A vehicle at the end of a lane
   without any usable movement toward its route takes the legal movement with the lowest turn
   penalty whose landing lane can route to its destination (TASK-048, owner-approved simulation
   exception) and gets a reroute with reason `missed_turn`. If no fallback reaches the
   destination but the route needs another lane on this road, it stops before the junction
   and waits for a safe mandatory lane change. Otherwise it fails as `stranded`.
   Nothing is ever moved to a lane it did not drive to.
6. Accounting, metrics, hash.

Implementation notes (TASK-003 as merged): the commit clamps a vehicle's new position to the
start-of-step leader rear minus `minGapM` and to an ungranted stop line, and derives the
committed speed from the clamped displacement, so the integrator never overlaps a leader. A
vehicle that takes a fallback movement remembers it and will not retry it from the same lane;
when every exit has been tried it waits for a required lane change or fails as `stranded`
as above. Vehicle ids in snapshots, `inspect`
and the hash are the trip index plus one; `inspect` returns null for a pending trip. Trips
naming a place that does not exist are an invariant violation and throw at load.

Congestion routing (TASK-031): requests use `routeNoise` and the stable `routeSeed` drawn at
load. Road exits (including completed arrivals at connectors) record elapsed travel time;
partial traversals are normalized by distance to a full-road estimate. Accounting updates
the road EWMA every `linkCostIntervalS`, using the interval's mean observation or free flow
when unobserved. A queue contributes no sample until a vehicle leaves. Only cost arrays are
refreshed on a `LinkCosts.version` change; the topology cache is unchanged. Before proposals,
driving vehicles check routes at `rerouteIntervalS`, with an id-based initial phase after
departure. Checks skip movements and the final `decisionDistanceM` of a lane. A different
route must beat the remaining incumbent's cost, repriced with current costs and the same
noise, by `rerouteHysteresis`; at most `maxReplans` congestion switches occur per trip.
Switches release approach grants, reset the route cursor and lane plan, and set
`routeReason: 'congestion'`.

Queue-head detours (TASK-121). A driving car first on its lane, within `decisionDistanceM`
of `stopM`, accumulates `headDetourS` while below 0.1 m/s and its planned exit is refused
for `exit-full` or `box`. A red signal pauses the timer; movement, becoming a follower,
changing the lane plan or a live patch resets it. This also checks an approach grant or
an automatic continuation whose exit has filled since admission. After 45 s by default,
it tries other movements from its current lane, excluding `neverGreen`, class/access bans
and movements in its trip's `attemptedFallbacks`. TASK-131's shared-lane trial permits one
search before that delay when the head and its immediate follower are stopped at normal
queue spacing, the head's outlet is full, and the follower has a distinct green outlet with
storage. Outlets are the actual exits beyond a junction group. An early candidate must also
be green. The pair is tried once while eligible; an unsuccessful search leaves the ordinary
timer running. A changed lane plan, live patch or recovery resets the pair. A candidate needs
room on its exit now and a route from that exit to the current destination connector. The lowest remaining
route cost wins, with movement index breaking ties. It releases any approach grant and
requests the chosen movement through ordinary signal, gap and conflict arbitration.
Taking it uses the existing `missed_turn` fallback and reroutes on the next lane, without
spending a congestion replan. After the delay it remains eligible as room opens; an
unsuccessful search does not restart the delay. Without an alternative it keeps waiting;
TASK-131 Phase 3 / B56 rejects a head alternative whose suffix repeats the current blocked
movement or an earlier unresolved blockage in that vehicle's executed head diversions. Two
individually nonreturning head choices therefore cannot send the vehicle back to an earlier
blocked movement. A record is made only when the diversion actually executes and is released
when the vehicle reaches the blocked movement's target road; another usable entry lane remains
available. Recovery, edits and a changed parking destination reset this history. This constrains
the engine's head choices without changing route search or its request/result contract.
TASK-077 remains the last resort. Snapshots and the hash keep their existing per-vehicle fields (which do
not contain the other per-vehicle timers).

TASK-208: a head alternative into another lane of the blocked movement's own next road is not
taken when its route needs at least two more lane changes after that road than the route from the
blocked movement's landing lane. Such a lane gets round a car standing on the next road, but not
round a queue beyond it: its route runs beside the queue and has to change back into it. In Munich
the heads on `r:53` and `r:1306`, refused into `r:700` lane 1 by the jughandle's queue, took lane
0, whose route needs two changes into that queue on `r:698` and `r:654`; most missed the turn.
TASK-223: an alternative needing one more change is still taken. Refusing those too (TASK-208's
first form) held heads at many other Munich stop lines and raised fixed-time delay by 6.7%; the
two-change threshold keeps almost all of the `r:654` reduction.

Detour reroutes (TASK-193). The reroute after a head detour, and after every missed turn taken
by a lane fallback (including the chain chosen through a junction group), avoids coming back
over roads the trip has already driven, the road it is leaving among them. When the plain route
returns over any of them, the search is repeated with a large constant added to each such
road's cost, and that route is taken if it returns over fewer; otherwise the plain route stands.
Respawn and live patches clear a vehicle's driven roads; like the head history, they are not in
snapshots or the hash. In Munich, cars that missed jg:10802's
right turn onto r:680, or the lanes to r:715 at r:654, had been sent round a 2.5 km lap through
r:663, the single-lane r:679 and r:735, jg:10784, n:263 and the Landsberger loop back to the
same approach, a jam ring that spilled back into the loop.

TASK-143 reuses each waiting head's landing-lane suffix results, including failures, within
the current link-cost epoch. The engine drops these results on a lane-plan change or live
patch, clears the epoch on a cost-version change, and replaces a head's entries when its
destination, class, purpose, desired speed, noise or route seed changes. Every step still
checks candidate permissions, attempted fallbacks, exit occupancy and intersection blocking;
only the identical suffix search is reused. `RouteProvider` retains no route-result cache.

Roadside origin courtesy (TASK-131 trial). A roadside departure continuously checked as the
eligible FIFO candidate for `gridlock.respawnS` may request one bounded gap. Access walking
and intervals without head eligibility do not age that request. A safely stoppable road
follower, fully on an external lane and without a movement grant, group clearance or parking
motion, may hold outside both the full swept body envelope and the normal spawn spacing.
The leader must already move and project clear within `boxWaitS`; the pre-clear hold lasts
at most that window, with one request per owner/leader pair and one active hold per lane.
Ordinary spawn, departure-room and insertion IDM checks alone authorize departure; the
existing parking manoeuvre then proceeds normally. Loss of eligibility, a follower commitment
or lane change, and live edits cancel the hold. A slowed leader cannot extend it indefinitely.

Stop positions (TASK-072, TASK-094). `CLane.stopM` is where an ungranted vehicle stops. On a
signalized approach with a served movement and a crossing, `stopM` is the crossing's far edge
minus 0.5 m (`crossingSpan` in `src/network/crossings.ts`, shared with the renderer), so a
waiting car's front stays 0.5 m short of the stripes; where that would fall in the lane's
first half, or the crossing is turned off, the end draws no crossing and `stopM` is
`lengthM - 3.0` (TASK-072's 2.5 m crossing and 0.5 m clearance). Elsewhere `stopM` is
`lengthM`, except where a design car (4.5 by 1.8 m) waiting `minGapM` (2 m) short of it reaches
into a 1.8 m band of a lane or movement of another road at the end node or its junction group
(TASK-471, `populateStops`): then `stopM` moves back in 0.1 m steps to the first place where it
reaches into none, nor into a crossing its own road draws or an at-grade track it was clear of
at the end, at most 14 m and with 6.5 m (a car and its gap) left on the lane, and the lane is
marked `stopMoved`. Without such a place the line stays at the end. Signal lanes (their
detection, clearance and minimum green count from `stopM`) and inner roads are left out; nothing
rechecks a granted car's exit at the moved line. A live edit recompiles every line, so a road
drawn beside another can move a line on a road the patch does not call changed. A lane shorter
than 10 m gets no crossing. TASK-091's decorative crossings at other
junctions do not change `stopM`. A car that passed the stop line on a grant and loses it at
red stands where it is (the grant-release rule is unchanged). With `driver.signalLineBraking`
(TASK-443) a queue that meets amber brakes for the line behind its leader, so it no longer speeds up
past it and stands in one step; off, it can. Every rule that treats the lane end as the stop line for an ungranted vehicle uses
`stopM` instead: the standing obstacle, the commit clamp, the stop sign's one second at the
line, the entry request distance and junction waiting time; the distance a yield or stop gap is
measured over is the rest of the lane (TASK-471, as TASK-064 states it). A granted vehicle drives on to `lengthM` and onto its movement as
before; conflict zones, grants and movements are unchanged.

Lane changes (TASK-004 as merged): proposals are generated before the car-following pass and
applied before it, so following distances and entry requests use the resolved lanes; a vehicle
that changes lane gives up any intersection grant and asks again from its new lane.
Discretionary (MOBIL) changes are not proposed while a vehicle holds a grant, within
`decisionDistanceM` of the lane end, or away from the destination lane on the final road, so
a queue at an arrival connector keeps blocking its lane. A forced change that is blocked by a
close leader or a faster follower caps the vehicle's speed at `creepSpeedMps` until it fits.
When a vehicle cannot reach its planned movement, it prefers a movement from its current lane
into the next road of its route whose landing lane can still reach the route's target lanes,
and only otherwise takes the cheapest legal movement with a feasible destination route and
reroutes with `missed_turn`. This prevents a fallback from choosing an unrelated boundary exit.

Lane changes are discrete in the model (the vehicle switches lane and keeps its position along
the road); `lateralM` animates the switch over `laneChangeDurationS` for the renderer only.

Ramps and lane drops (TASK-032): merge grants additionally require a target-lane bumper gap
of at least `minGapM` and an IDM insertion acceleration no lower than `-safeDecelMps2`.
A ramp waits for competing movement occupants/grants and for approaching mainline followers
that cannot stop within that bound, including one step of reaction travel. An ungranted
mainline follower that can stop yields to a requesting ramp; its merge stop-line acceleration
is bounded by `safeDecelMps2`. Ordinary leader-following safety still takes precedence.
Existing movement occupancy remains exclusive across conflicts, including the merge path.
For a narrower small-angle continuation, lanes beyond the compiler's unclamped ordinal
mapping (median-side for through, curb-side for merge/diverge) must change before the drop.
They target surviving route-compatible lanes with the same urgency threshold as route-required
changes and wait before the lane end if the safe gap is unavailable, rather than using the
compiler's clamped/fallback movement from the dropped lane.
Required diverge changes also wait before the junction and retry at the stop-line margin;
holding releases an approach grant so it cannot block the lane the vehicle needs to join.
The existing missed-turn fallback remains for ordinary turns.

Mandatory changes (TASK-076). A car that needs a mandatory change and has stood (speed below
0.1 m/s) at its stop position, or crept there, for `cooperativeYieldS` becomes a requester.
In proposal order, each requester picks one yielder: the nearest driving vehicle behind its
position on the target lane, within `laneChangeDistanceM`, that holds no grant and is not
itself a requester or a yielder, and that can stop behind the requester's projected rear
(its position on the target lane) at no more than `bMps2`. The yielder treats that projected
rear as its leader (a virtual leader, `minGapM` behind it) until the requester changes lane,
gives up, or the yielder would have to brake harder than `bMps2`; the ordinary safe-gap
check then accepts the change. A requester that has been held for `missedTurnAfterS` gives
the change up: it takes the TASK-048 fallback from its current lane (the cheapest legal
movement whose landing lane routes to its destination), which now also applies when the
route still needs another lane on this road and to a required diverge, and reroutes with
`missed_turn`. With no such movement it keeps waiting, and gridlock recovery below applies.
Phase 3 additionally checks the near downstream route before a discretionary change. Over
one `missedTurnAfterS` window of posted-speed travel, it compares how many mandatory changes
remain from each lane, including legal alternatives through the intervening junctions.
A move that increases that count is suppressed. The usual MOBIL and gap checks apply to
moves with equal or lower counts.

TASK-076, second round (lead, after the first round's Munich trace): a discretionary (MOBIL)
change is never proposed to a lane from which the car needs more changes to reach its route's
target lanes than from its current lane, on any road of the route, not only the last (on
Munich `r:639` cars landed on the one lane that serves their next road and then changed off
it by MOBIL). A lane is dropped before a narrower next road (`isLaneDrop` in the compiler,
`laneSurvives` in the simulation, one shared rule) only by its ordinal among the lanes of its
road that have a through, merge or diverge movement into that next road, counted from the
side the section 8 ramp rule names, against the next road's lane count; lanes that only turn
elsewhere do not count (on `r:968` a through lane beside two turn lanes was treated as
dropped and its cars held for a change they did not need).

TASK-204: a car prepares for a turn on the roads before it. Off its planned lane (the route's
first target lane on this road, the connector's lane on the last road), a discretionary
change to a lane from which Phase 3's corridor count is lower is proposed whenever its gap is
safe, without MOBIL's incentive; creeping, holding, yielding and giving up stay with mandatory
changes. A car entering a junction group takes the chain its route planned when that chain is
one of the group's usable chains, and the first usable chain otherwise. On Munich's jughandle
the first usable chain through jg:10778 landed cars on `r:697` lane 1, from where `r:654`
needed one more change inside the turning queue; most missed it and were sent round the ring.

Gridlock recovery (TASK-077, owner-approved exception to section 1 row 10). A driving
vehicle is a jam head while it is on a movement, or first on its lane, and not standing at a
red signal for its own movement. Its jam time grows by `dtS` each step it is a jam head with
speed below 0.1 m/s and resets to 0 when it moves or stops being a jam head. TASK-077 as
merged (lead, after the agent's Munich measurements): a red for its own movement neither
starts nor stops the timer. A car that arrives at red waits without a timer; a head that
stood through green with its exit full keeps counting through the red that follows, so a
ring of queues through signals (Munich `n:262`, `n:963`, `n:967`) unlocks like any other. From
`respawnS - fadeS` its snapshot `fade` falls linearly from 1 to 0 (1 again if it moves). At
`respawnS` the commit removes it, in id order: its grants and zone occupancy are released, it
leaves its lane or movement, and its trip returns to `queued_origin` at its origin connector,
ahead of trips with later departure times, keeping its first `departedS` so travel time and
delay include the stall. At release it gets a fresh route with `routeReason: 'respawn'`.
`VehicleDetail.respawns` and `Metrics.respawns` count respawns; the respawn after
`maxRespawns` fails the trip as `gridlocked` instead. Respawns are deterministic (T02) and
keep T01's sums.
TASK-442 (owner, 2026-11-30): the same rule, with the same numbers and fade, takes a car that stands
still at one place in two more states. (1) `queued_destination` on its lane: it stands at its
destination, not admitted, first on its lane or not, whatever keeps it out (the connector's rate,
another car in its way) but the place itself. TASK-448 (owner, 2026-12-01): while the place is at its
`capacity`, or its events have admitted all they allow so far (`placeHolds`, the same test as
admission's), the time stays 0, at a lot entrance too; when only something else keeps it out, it counts
from there. (2) `in_lot`, driving in, driving out or
at the exit hold (`drive_in`, `drive_out`, `exit`) with a speed below 0.1 m/s. Each counts from when
it stops and starts over when it moves, so a queue that moves up is untouched. Never counted: a car
in a timed manoeuvre (`park`, `leave`, `merge`, kerbside or in a lot; this also ends what a driving
car's manoeuvre counted), a parked car, a bus at a stop, and, as before, a car behind another on a
lane. A car taken also releases its parking claim, the bay it had reserved, its place in the lot's
cohort (its motion) and the lane it held, and an admitted arrival no longer counts as inside its
place nor towards its event's arrivals. Its stock stays as on the road: a departure has left its
bay, and its trip starts again at an exit connector. The exemption of a protected rail stop is for
driving cars only: a car at its destination does not wait for the train.

State hash: FNV-1a over the sequence `[round(timeS * 10)]` followed, for every vehicle that
has departed (driving, queued at its destination, completed or failed after departing) in id
order, by `[id, lane field, round(positionM * 100), round(speedMps * 100)]`, then the six
trip counts. Two runs with the same city version, scenario seed and trips produce equal hashes
at every step (T02).

Pedestrians (TASK-111, `sim/walkers.ts`). `Scenario.walkers?: { fromPlaceId, toPlaceId,
perHour }[]` is a test source: a Poisson stream per source over the scenario, from
`createRandom(seed).derive('walkers').derive(source)`, walker ids in spawn order. A source
without a walk route counts its walkers as spawned and dropped. TASK-112 reserves all test
source ids first, then allocates person walker ids monotonically after them without reuse;
adding person walkers leaves the test sources' ids and seeded departures unchanged. Without
test sources or person demand the engine creates no walker state. Walkers advance in the fixed
step at `walkSpeedMps` (1.4 m/s; `walkStepsFactor` 0.6
on steps), right after the signals in each step, and never collide with each other. A crossing run
is the consecutive crossing legs of one crossing (one node and arm, or one road's midblock
zebra); a walker waits at its kerb (state waiting) and steps out (state crossing) once

- at a signal, every signal leg of the run has walk green for at least the run's length at
  walking speed plus `walkClearanceS` (2 s), and
- every vehicle that reaches a crossed lane up to its span (on the lane, on a movement into it,
  or on that movement's approach planning it, two levels upstream within 100 m) has passed the
  span (rear beyond it), or stands, or can stop before it at its class `bMps2` with `minGapM`
  to spare; a vehicle over the span, or that turned off the lane with its rear still over a span
  at the lane end, keeps the walker waiting.

TASK-279: at an `unmarked` crossing a walker has no priority (StVO §25(3)) but over drivers
turning into the arm (§9(3): a left, right or U-turn movement at the crossing's node into a
crossed lane, or a vehicle on that lane that entered by one, read from its route). Of the
vehicles the second rule reads, every turning driver must meet that rule; every other one must
have passed the span, stand, crawl below `walkSpeedMps` able to stop before the span at its
`bMps2` (v2, as in a jam's creeping queue), or reach the span at its current speed no sooner than
the walker reaches the span's far edge plus `walkClearanceS` (a gap). While waiting it holds the
crossed lanes for traffic crawling below `walkSpeedMps` (v2: a creeping queue otherwise came to
stand on the crossing), and in such a gap also for turning drivers; on the crossing it holds them
as on a zebra.

TASK-373: on `us` unmarked junction crossings there is no gap check. All traffic yields
with the same braking and occupancy checks as a zebra. The crossing still draws and
reports as unmarked.

A waiting walker that would step out but for the traffic (any zebra walker; a signal walker
with enough walk green), and a crossing walker for each span it has not passed by
`crossingClearM` (1 m), hold those lanes: the span's near edge is a standing obstacle for every
vehicle whose front is still short of it and that can stop before it at `bMps2` (its own lane,
its planned movement's exit lane and the next route lane, within 100 m), and the commit clamps
such a vehicle like an ungranted stop line (`edge - minGapM`, or where it stands). A vehicle too
close to stop passes. A walker already inside a lane's band holds even a vehicle that cannot
stop comfortably (counted in `hardStops`); a crossing walker does not enter a lane's band while
a vehicle is over its span or will not stop for it. TASK-165: neither a lane change nor a spawn
(a departure from a connector or a parking exit joining the lane) lands a body, with its gaps, on
a span a walker holds this step. The walker's checks read the vehicles already on the crossed
lanes, so before this a car released behind a walker could change into the lane the walker was
then crossing (Munich `r:922` at n:251), and a departure could appear on it. These give the zebra
rule, the turning
yield at signals (movements into an arm with walk green) and gate 4's invariant: no vehicle body
overlaps a span while a walker is inside it on that lane. TASK-140 (B59): a crossing link meets
every lane of a road end that draws stripes at the stripes' centre (section 5.6), so each span
covers the stripes, the stop line (`farM - 0.5`) stays behind it, and a walker waits at the
stripes' end, where the kerb link from a mapped kerb node meets the crossing (kerb links are not
crossing legs).

Once a walker has spawned, the hash appends, per spawned walker in id order, `[id, state, leg,
round(position along leg or run * 100)]`, with the trip-leg code for person walkers. `Metrics.walkers` reports
spawned, completed, dropped and active walkers, mean walk time, mean wait and crossings by
crossing kind (zebra, signal, unmarked), vehicles that came to a stop for a walker and the time they lost against desired
speed while yielding (zebra; signal), hard stops and peak active walkers. Snapshots carry
`walkers` (id, position 0.35 m right of the walking direction, heading, state, grade,
`tripLeg`: 0 test, 1 access, 2 egress, 3 whole walk); `inspectWalker(id)` returns route,
state, waits, `personId`, `tripId` and the named trip leg. A live edit keeps walkers by link id and walk green by the patched
signal epochs; a walker whose remaining route lost a link reroutes from where it stands, and is
dropped when its own link is gone or no route remains.

TASK-112 keeps person journeys in `sim/persons.ts`, leaving parking choice and stock in
`sim/parking.ts`. A local private car trip starts with an access walk from the origin's walk
anchor to its parked car. Strip slots and lot stalls project to a walk link within 30 m,
otherwise use their facility anchor; garages use their connector anchor. The queued car
becomes ready only when the walker arrives. Parking completes the drive leg and starts an
egress walk to the destination; the person trip completes at the building. A dependent trip
waits for this arrival. Gateway ends have no walk leg. Vans, trucks, buses and through trips
have no occupant or person legs. A local walk-mode trip is one whole-walk leg; a missing route
fails as `no_walk_route`.

The walker spawn API accepts a routed path, departure time, places, person/trip owner and leg,
and reports arrival or a dropped walker through its callback. Person routes cache by their
place/parking anchors. A missing access or egress route advances the person invisibly in a
straight line at walking speed; it counts a fallback with leg, place, facility and reason,
and the drive continues. A failed drive ends the person journey without an egress walk.
Live edits reroute active walkers through the same TASK-111 patch path.

Vehicle accounting retains drive completion. Whole-walk requests are excluded from vehicle
trip counters; their outcomes and `no_walk_route` failure reasons remain available.
`Metrics.persons` adds door-to-door `started`, `completed`, `failed`, `walkTripsCompleted`,
`walkTripsFailed`, access/egress `{ count, meanTimeS, meanDistanceM }`, `walkFallbacks` and
grouped `fallbacks`. Person state and leg progress participate in the deterministic hash.

TASK-129: `sim/parking.ts` chains a car's trips by `carId` (by `personId` for trips without
one), so a second household driver leaves from where the first parked, and TASK-122's exit
mask follows the car's next trip, whoever drives it. In `sim/persons.ts` a trip whose car
another member drove before waits until that drive completes (the car is parked), then starts
its access walk; if that drive failed, the trip fails as stranded. A trip never takes another
car. `Metrics.persons.carWaits` reports the waits (count, median, maximum). The person detail
adds the household and its members, today's car (or none) and, for a borrowed car, its owner.

TASK-030 admission windows: compiled places retain a copy of their events. Each event opens
`arrivals` admission slots uniformly over its window (floor of the elapsed fraction times
the count). Quotas add across events, are shared by all arrival connectors, and unused slots
remain available after the window so road delays do not strand late visitors. Before the
first window there are no event admissions. Physical `capacity` and connector throughput
still apply; places without events keep the existing behavior. Event counts describe car
visits in this gate, rather than rail passengers or transit legs.

At parking and event places, a person's next departure waits for their preceding inbound
trip to complete; a failed inbound causes its dependent departure to fail as stranded.
Waiting inbound cars do not block ready parked departures. Occupancy starts at zero and
decreases only when a paired car successfully departs, so an unpaired departure cannot
free another visitor's slot. At capacity-limited places a ready departure may retry another
configured outbound connector in compiled index order when its seeded connector is blocked.
It must have a free spawn gap and budget, and cannot spawn behind traffic arriving at the
same place on that lane. Route planning starts at the actual outlet; its throughput is charged
and occupancy decreases only after successful release. Unpaired outbound event visitors
represent cars already outside the modeled parking stock. No per-space circulation or inferred overnight parking is modeled.

Live edits (TASK-051). `patch(compiled)` replaces the engine's compiled city between two
steps without touching the clock, the trip list, the seed or the random state, and returns
`PatchResult` for the UI. Everything the engine indexes by compiled index is remapped by id:
lanes by lane id, movements by movement id, roads (link costs, EWMA state, route cursors) by
road id, connectors by connector id, signals by node id. Order of the patch:

1. Costs: a surviving road keeps its EWMA travel time; a new road starts at free flow; the
   cost version bumps so the routing caches rebuild for the new city.
2. Vehicles, in id order. A vehicle whose lane or movement id survives keeps its position
   (clamped to the new length) and speed. A vehicle whose segment id is gone is projected
   from its world point onto the new city's lanes and movements (`laneSpatial`, nearest
   polyline with a heading within 30 degrees, within 4 m): the lane that now occupies the
   place where the car physically stands is the one it drove to, which is how a split, a
   merge, a moved node or a lane count change keeps the car. The projection counts as an
   instantaneous lane change: followers brake for it as for a cut-in. A vehicle with no
   lane or movement within tolerance (its road was deleted) fails as `stranded`.
3. Grants: every intersection grant at a node whose movement set changed is released; a
   vehicle already on a surviving movement keeps it. A patched signal restarts its program
   from the current time, so a phase edit shows at once.
4. Routes: a route is remapped by ids. A vehicle whose remaining route (from its cursor) has
   a missing road, movement or target lane, or that was relocated, reroutes with reason
   `edit`: at once when the break is on its current road or its next movement, otherwise at
   its next due check, which the patch spreads over `rerouteIntervalS` by id. A vehicle whose
   remaining route touches a changed road (a surviving road whose lanes, speed limit or
   movements at either end changed) gets the same staggered check with the normal
   hysteresis; `edit` checks do not count against `maxReplans`. A vehicle whose route touches
   nothing that changed is not checked.
5. Queued and pending trips keep their place ids; connectors are resolved at release as
   before, so a place that lost its connectors fails its trips at release with the existing
   reasons.

TASK-489: an edit of the plan's disruptions alone is patched without the steps above. The editor
recompiles only `CTransit.disruptions` for it and keeps every other part of the compiled city, and
the engine, finding every part but `version` and `transit.disruptions` the same object as the city
it was given (`disruptionsOnly`, `sim/patch.ts`), leaves the roads, signals, routes and vehicles as
they are: the buses replan and take the disruptions (`replan`, `disrupt`), the stateful trains take
theirs, and nothing else changes. An edit that acts on nothing in the run leaves every state hash as
it was. The host sends such an edit as `disrupt` (section 10).

TASK-174 transit (`sim/transit.ts`). Where `transitNetwork` has stops and walkers exist, the
engine follows the runs the simulation runs: the crossing controller's service ages
(`createRailCrossings().services()`), or the timetable's where it serves no crossing. Capacity per
vehicle at full population, scaled by `personsPerResident` (at least 1): tram 210 (a 36 m
four-section car), S-Bahn 1 088 (two ET 423 units). A rider walks from the walk network to a spot
drawn on the platform and waits; a run of one of the rider's routes (those that reach the planned
stop from this one) standing at the stop takes waiting riders in order of arrival while it has
room, and a full one leaves them for the next (`deniedBoardings`, once per rider and run). A
boarding rider walks to the nearest point of the body, done before the run leaves. When the run
reaches the rider's stop they get off at a door drawn along the body and walk off the platform to
the planned access. After 30 min of waiting a rider walks on from the stop. `persons.ts` runs a
transit trip (mode `rail`) as legs `walk` (to the stop), then per vehicle `wait` and `ride`,
a transfer `walk` or a wait at the same stop, and `walk` on; a missing walk route fails it as
`no_walk_route`. Riders on platforms join the walker snapshot (ids from `TRANSIT_RIDER_ID`,
states walking and waiting) and are inspected through `inspectWalker`; `snapshot.transit.vehicles`
lists each run's riders by train pose id; `Metrics.transit` counts boardings and alightings per
line and stop, TASK-128's riders apart, the most aboard per line, waits, denied boardings and riders
who gave up. The transit state enters the state hash only once a rider of the mode choice has come.

TASK-455 riders on real times. On stateful trains (`trains: 'stateful'`) riders get on and off while
the train stands at their stop, until it leaves (`trainServices`); a train due and waiting outside the
map already carries TASK-128's riders, whose walk out starts when they have got off and reached their
entrance, or by its plan where the train had come before the run was loaded; on the platform they
give up after 30 min as others do. On the timetable nothing of this differs from before.

With the bus service on, riders of the mode choice take buses too (`transit/boarding.ts` is the
boundary to `bus-operations.ts`). At a call those who get off do, then those who wait get on while there
is room and the run still reaches their stop, until it goes; the ledger's call has who got on, off and
was left. Capacity is the vehicle type's `places`, or where it names none or only assumes them
(`provenance.inferred`, as generated types do) a 12 m bus's 83: 32 seated and 51 standing (CaetanoBus e.City Gold 12 m, data sheet,
https://caetanobus.pt/wp-content/uploads/2025/06/e.City-Gold-12m_EN.pdf; its 85 count the driver and a
wheelchair). A late bus is waited for: no new plan, the next run that reaches the stop. Where the
planned run is cancelled or the stop is closed or gone, the rider plans once more from there; without a
plan they wait on (30 min), or walk on from a stop that is gone. A bus that calls no more at their
stop, or whose run is over, sets them down at its next call, or else counts them off at its last
(`setDown`), and they plan once more or walk on. Riders of a bus that stands blocked stay aboard, counted.
A trip keeps its mode `rail`, and `Metrics.transit.lines[].kind` tells bus from rail.

Dwell by persons, for buses and stateful trains: persons pass the doors one after the other, first off,
then on, each taking a time that stands for all doors together; those who come while they are open do
too, and the vehicle goes when the last is through, not before its planned dwell (`minDwellS` of a bus's
call, `serviceDwellS` of a train) and its departure. A bus's seconds are its vehicle type's
(`boardSPerPerson`, `alightSPerPerson`), a train's `trainBoarding`: tram 0.5 s on and off, S-Bahn 0.1 s.
All are assumed, not sourced. A person counts as one at any `personsPerResident`. `BusCallRecord.readyS`
does not see those who come while the doors are open, the departure does.

TASK-450: service derived from the operations plan is `src/transit`, pure and outside the engine;
buses run on it where the bus service is on (TASK-452, below).
`planOperations(transit, times)` (`blocks.ts`) makes a run of every departure (id
`<pattern>@<departure>`: planned legs, then the least dwell at each stop) and links the runs of a
line to blocks, the trips one vehicle makes: in order of departure, a run takes the vehicle that was
ready first at its first stop (arrived by its pattern's turn, plus `layoverS` or 180 s, an
assumption), else a new one. The movers give the planned times (`RunTimes`; `busTimes` is free flow
over the compiled legs); patterns no mover times are listed, not dropped. `createLedger(runs)`
(`ledger.ts`) keeps planned against actual per run and call: arrived, departed, delay, load, denied,
skips and cancellations with a reason; boarded equals alighted plus aboard, and every call is served,
skipped or open. `mover.ts` is the boundary as types: a `Mover` says where a block's vehicle is, its
speed, the stop it stands at and whether it can enter a road, stop or track; operations command
leave depot, drive to a stop, dwell and hold until, skip, cancel, finish. Randomness in either is
seeded by run id.

TASK-453: `generate(city, seed)` (`transit/generate.ts`, lines by `lines.ts`) makes synthetic bus
lines over the plan's stops a bus can serve and gives the `TransitPatch` and `nextId` of `setTransit`,
the same bytes for the same city and seed. The bundled archives hold the lines of seed 1; in the app
the Bus lines panel makes them anew (`generateLines`, section 10, then `setTransit`). A line has two patterns
with binding roads, a turn (a loop with its roads, the same stop, or gateways), headway windows and
180 s of layover, on the plan's first bus type or a generated 12 m one, whose `provenance.inferred`
names the assumed figures (seats, places, doors, rates). It replaces generated bus
lines only, by the element's provenance, with their disruptions; one that comes out the same keeps
its ids. Bus lines a person made stay, what they serve counts as served and they count towards the
number of lines. Each hub has the names of its lines or a reason; without a line there is a reason.
A U-turn inside a junction group is no way round at an end.

TASK-452 bus service (`sim/bus.ts` the mover, `transit/bus-operations.ts` the operations). Off
unless the load input says `busService` and the plan has bus runs; off, and without a plan, nothing
differs in any hash, snapshot or metric. The switch is not saved.
- **Vehicles.** One of class `bus` for each block, with ids after the trips'. It has no trip: it is in
  no trip count, outcome or class count (`accounting`), only in the roads' speeds, the snapshot and,
  with operations, the state hash. `Metrics.buses` has the ledger's totals, cancelled runs, skipped
  calls and detours by reason and the buses the gridlock rule named; `VehicleDetail.bus` the line,
  run, next stop and delay. The engine's city has a connector without a place for each road stop,
  depot entry and gateway entry (`withBusPoints`); they follow the others, in order.
- **Way.** The compiled legs bind: the lanes are resolved along their roads. Off them only where a
  road is closed, the lanes do not lead along them or the bus missed its turn, with roads off the
  way at ten times their time; the call records why (`closed_road`, `lanes`, `missed_turn`). No
  congestion reroute and no head detour. A run that makes none of its calls is cancelled, with the
  last one's reason. From and to a depot it finds its own way.
- **Stops.** The front stands at the stop, or farther on where the body would else reach over the
  lane's start or a rail crossing. A lane stop holds `capacity` buses one behind the other, a lay-by
  its own number; a bus that finds the lay-by full dwells in the lane. A lay-by needs the kerb lane
  (right, or left in left-hand traffic). Out of it a bus waits for a spawn gap.
- **Let out of a bay** (phase 5, `sim/bus-yield.ts`; a lay-by or a layover bay, where the stop's
  compiled `letOut` says so). A bus refused a gap for `cooperativeYieldS` asks, each step, the drivers
  behind it on its lane; of those the first that can stop behind its rear (`minGapM`) at no more than
  `bMps2`, holds no grant and would stand clear of the junction behind and of a rail crossing lets it
  out: the bus's rear is its virtual leader, as in TASK-076. Where none does, so do the cars on each way
  into the lane, from where they see it: the lane before the junction (its group) and, over
  continuations, as far back as a car at the limit needs to stop. One that has room behind the bus stops
  there; without room the first that is not granted and can stop at the line before the junction does
  and asks for no grant (not at signals, where the green decides; over a continuation it stops behind
  the bus). Let out, a bus needs only `minGapM` to standing cars, not the spawn gap; the insertion bound
  stays. A driver who has stood for it for `missedTurnAfterS` with room to drive on goes on.
- **Timetable.** Dwell is the least dwell of the call, or as long as persons are in the doors
  (TASK-455, above). A bus waits for its departure at timing points
  and at the first stop of a run; before a first stop's doors must open it waits beside the lane (a
  layover bay without a limit, assumed; not off the kerb lane). Over 3,600 s between two runs it
  leaves the road meanwhile (assumed).
- **Start and end.** A block comes over the gateway its line turns at, else out of its depot (due at
  the stop 60 s early, assumed), else at its first stop (10 s early); it ends at the same kind of
  place. A bus without a way round to its block's next run ends there too, and that run starts as a
  block's first does, when it is due. It has the gap before the cars of an origin's queue. A depot's
  `capacity` is its number of blocks, the rest cancelled (`no_vehicle`); runs before the load time are
  (`before_start`).
- **Disruptions.** `cancelTrips` takes the departures in its window (a block's bus goes home and comes
  back, unless the turn leads to its next run anyway), `closeStop` is driven past, `speedLimit`
  scales a line's speed. `blockTrack` and `dwell` are not for buses.
- **Gridlock.** No bus is respawned or fades. Where the rule would take one it is listed
  (`Metrics.buses.blocked`); one standing 900 s on its way gives the rest of its block up
  (`blocked`), stays, and goes off the road when it can. One that waits 900 s for a gap out of its bay
  is listed too, and keeps its block. A car's time does not count while the queue
  it heads, or its lot exit, is held by a bus standing at a stop in its lane.
- **Live edits.** A bus keeps its lane, place and block. A stop gone from the city or its pattern is
  skipped (`removed`), one without a way too (`unreachable`), a moved one served where it is; a line
  that the edit turned off finishes its day on what is left of its way; a deleted line's runs not
  begun are cancelled (`line_removed`). A bus whose road is gone under it is taken out with its block
  (`stranded`), as a car.
- **Windows** (TASK-456, `transit/live-plan.ts`). Where an edit gives a line other departures, its runs
  that no bus has begun follow the new plan. A bus keeps the run it is on, or drives to the first stop
  of, or waits for there; after it, it takes the new runs as a block would (`chainRuns`), and a bus off
  the road takes them from where a block starts. Runs in the plan no more are cancelled (`replanned`),
  a departure no bus can be ready for too (`no_vehicle`), which is so until they have come round. What
  an undo brings back, or the end of a `cancelTrips`, is planned again. Runs keep their numbers; new
  ones follow, at the times of their pattern as loaded. A plan is refused as a place addition is, and
  the run is stale, where a line whose departures change has more blocks than it has buses, runs on a
  pattern that had none, or is new, and where a pattern has a stop it had not.
- **Not yet.** The vehicle type's length, speed and
  acceleration (the class `bus` drives), an earlier turn of a late bus, service of the day before.

A patch is deterministic: the same patches at the same steps give the same state hash (T19).
The engine never applies a patch mid-step; the host handles the request between loop ticks
and pauses nothing. `restart` after a patch reloads the latest patched compiled city with the
original trips and seed.

Traffic cells (docs/decisions/2026-12-17-traffic-cells.md; `SimParams.farField: 'cells'`, off by
default, `SimParams.cells?: Partial<CellParams>` in code only; the load input's optional
`cellsCalibration`). Phase 2 put the roads round the focus in tiers: micro (lanes), queue (point
queues) and cell (records of a cell, `src/sim/cells.ts`). Phase 3 lets the tiers follow the focus:
- `setFocus(bounds)` re-runs the tiers (`cellTiers` on the run's `cellLayout`) for the union of the
  new focus and the focuses set in the last `CellParams.dwellS` (default 60 simulated seconds), so a
  cell the focus leaves keeps its finer tier that long; null puts every cell in the focus. A record
  of a cell leaving the cell tier goes back to its road at once, at its route step and as far along
  as the free-flow time it has gone there (at the road's end, standing, when in its exit's FIFO or
  past its due time, those in FIFO order): into the road's queue where the car drives it queued,
  else onto a lane of it with room (none: it stays a record and is tried again each step). A car on
  the lanes or in a queue keeps its road and takes the next road's tier at its end. With
  `CellParams.lookahead` k > 0 (default 0) a move no longer than the focus is wide (a pan) also
  puts the focus moved on by k times that move in the union for `dwellS`. No car, trip,
  person or parking space changes across a change of tier.
- `warmUp(untilS, progress?)` runs to `untilS` with no cell micro (the corridor as queues, every
  cell at the cell tier, a trip's first and last roads in the lanes), then turns the focus's cells
  micro: opening at a later time. Without cells it simply runs. The page opens a place so with
  `?cells` (cells on, with the place's calibration file) and `?at=H:MM`. The host takes it as `{ type:
  'warmUp'; untilS }` (its play loop starts again from the time reached) and reports
  `{ type: 'warmProgress'; timeS }` events every simulated minute.
- `probe()` (benches and tests, read only) also gives each car's queue road and record cell and how
  many lane or movement lists hold it; `cellCounts()` the tier changes and hand-backs.
- Phase 5: `patch` works with cells. The run's cells carry over: a node keeps its cell by id, a new
  node takes the cell of the nearest kept node (`extendLayout`; `CellLayout.cellOfNode`), roads
  take their downstream node's cell as at load, the corridor is worked out again; the overlay router
  takes that partition for the new city (`RouteProvider.adoptCells`; its tables are built once for
  it); the tiers are worked out again for the focus; the cell model keeps its records, exits,
  FIFOs and fitted discharges by road id (`CellModel.patch`), a new road's exit starting generic.
  A record whose way ahead the edit touches (a road removed, changed or its access changed, a
  movement or its target lane removed, its destination connector removed or moved) goes back to
  its road at once, onto a lane with room or, with none, at its place on the lane regardless
  (`cellCounts().editHandBacks`, `editForced`), and then reroutes or is stranded as a car on
  the lanes is; a record of a cell that leaves the cell tier goes back as on a focus change. Cars,
  trips, persons and parking are conserved across a patch as across a change of tier. Edits
  that add or remove places still need a restart. `createCellRecompiler(city, plan, options)`
  (`src/network/cell-compile.ts`, benches and tests) compiles an edit by recompiling only the cells
  whose halo holds a changed node and joining them with the kept ones (deep-equal to the whole
  compile), or whole where the edit adds or removes nodes or roads or changes what every cell reads;
  the editor still compiles whole.
  `CellParams.parkingGuard` (default false) puts the cells' guard on a car re-choosing parking en
  route (it gives up after 8 facilities without a route and keeps its target) on without cells too.
- Track 3 (the camera rule): `CellParams.followCamera` (default false). Off, `setFocus` changes
  nothing with cells: the tiers stand on the run's fixed focus (the load input's `farFieldFocus`,
  else the place's opening walk detail, else none) and `CellParams.pinned`, so two camera paths give
  the same run. On, the tiers follow the focus as above. `snapshot(debug, { coarseView })`
  (`SnapshotOptions.coarseView?: Bounds`) also draws, after the cars on lanes, the records of the
  cell-tier cells whose box meets the view, each at its progress along its stored route (the
  free-flow time its cell's clock has taken it, over its roads' free-flow times; a road with its
  movement on, the exit road without), on the lane it turns from, and on a lane in order of arrival
  at least `MESO_SPACING_M` apart, so an exit's FIFO stands back along its road. It is read only and
  apart from the hand-overs; a car is drawn at the same place whatever the view, only those whose
  point lies in it are sent, and a change of `g` changes a car's speed, not its place. The host's
  `{ type: 'snapshot'; view?: Bounds }` passes the view; the page sends its view on the ground
  widened by `vehicleCullMarginM`. `cellCounts().coarseScanned` counts the records looked at (none
  while no coarse cell with records is in view).
- The debug overlay (developer tools, `?debug`: Sim state, Cells; drawn only while cells are on).
  `DebugRequest.cells` asks a snapshot for `DebugSnapshot.cells: CellsDebug`
  (`src/sim/debug-snapshot.ts`): each cell's tier, records, records waiting at its exits, storage,
  `g`, and rates an hour over the last 5 simulated minutes and the current one (records in from
  another cell or the corridor, those whose trip began on the cell's road before, records out by an
  exit road, those onto their trip's last road in the cell), the model's exit rate (records / (g x
  their mean free-flow time in the cell)), its exit roads' rates summed and with spillback its
  supply; the exit roads with records waiting; and, by the snapshot's cars, the tier each drives in
  and its delay against its schedule. `layout` is a hash of the layout's cells; `cellOfRoad` and
  `cellOfNode` come only when the request's `cellsLayout` names another. With cells on and a car
  not a bus, `VehicleDetail.cells: VehicleCellDetail` gives its tier and cell, as a record when it
  came in, its free-flow time there and how much it has gone, when it is due out and its delay in
  the cell, and its trip's scheduled and actual departure, time since, free-flow time and delay.
  A car's schedule is its trip's `departS` with every road at free flow
  (`freeFlowLinkCosts`): its delay is the time since `departS` less the free-flow time of the
  roads behind it and its share of the one it is on. The counters and the roads' free-flow time
  behind each car are written as cars move and read only by the debug snapshot and `inspect`: not
  in `stateHash`, read by no decision. The page draws each cell's convex hull of its nodes, its
  entry roads (roads of the cell a movement reaches from a road of another cell or the
  corridor, or whose upstream node is not the cell's; an arrow from the road's start, inward), the exits'
  FIFOs, a label at each cell's centre from 0.08 px/m (rates from 0.5), the cars by delay (at most
  2,500 marks, records first; the outlines and entries are built again only when a cell changes
  tier or load band) and the five cells with most records in the stats readout.
- The cells map (developer tools, Sim state, Cells map, or `?debug=cellsmap`; 2D only, a city
  opened so starts in 2D and turning it on leaves 3D): the scene hidden (`setDebugScene(false)`)
  and in its place every road as a line in its cell's colour (greedy colouring of
  `CellsDebug.neighbours`, sent with the layout, so neighbouring cells differ), with every car of
  the snapshot as a dot by punctuality (`punctualityBand`: under 1, 3, 10 min, over, none) and a
  summary from `CellsDebug.summary: CellsSummary`: every car on the road (driving or queued at its
  destination) by tier, which sum to `onRoad`, by punctuality band, and the median and 90th
  percentile delay; read only, as the rest of `CellsDebug`. The cells simulated in detail (the
  micro tier) stand out: their roads on a sand band, each such cell outlined dashed; labels name
  each cell's tier (detail, queue, coarse) and the summary counts the cells by tier.
- The demo camera (`?cells&debug=cellsmap&demo=camera`, or Sim state, Demo camera; over the cells
  map, 2D only). `CellParams.allCoarse` (default off; `?demo=camera` with `?cells` sets it): no cell
  is micro from the load on, whatever the run's fixed focus or the place's walk detail, and
  `setFocus` changes nothing. A virtual camera on the page (`src/render/demo-camera.ts`: ground
  point, heading, height, pitch; a scripted tour, or a pose set by hand with its handles) activates
  the cells whose hull meets its near zone (its footprint up to `DEMO_NEAR_M` ahead) while under
  `DEMO_CUTOFF_M`, each held `DEMO_HOLD_MS` after it leaves. The snapshots' view (`coarseView`) is
  the camera's footprint, and `DebugRequest.puppetCells` its activated cells, whose records come
  as `CellsDebug.puppets: CellPuppets` (`src/sim/puppets.ts`, at most `PUPPET_CAP`): each on the
  lane its next movement leaves from, at its free-flow place by the cell clock, packed a car length
  and 2 m apart, an exit FIFO's records queued back from the stop line, the lead held at a stop
  line whose signal is not green. Read only, as the rest of `CellsDebug`. While it runs the owner's
  view reaches nothing of the run: not the snapshots' view, not the walk detail, not the focus.

## 9. Demand

Lives in `src/demand`. Population is persistent and saved with the project; trips are
regenerated deterministically from it.

TASK-308 provides airport operations with two pure decision modules over summaries. The seeded
`generateFlightSchedule` in `src/demand/flight-schedule.ts` accepts fixed-wing movements directly
or assumes four turns per usable stand per day, bounded by 40 movements per runway per operating
hour. It weights both legs by the hourly profile, applies the curfew to both movement times,
and uses the synthetic turnaround minutes in the aircraft catalogue. Times are seconds from
midnight: an overnight carry-in arrives before 0 and a carry-out departs at or after 86400. An
odd count adds a carry-in. Helicopter movements are additional and require helipads. The flight
operations take the profile of `airportSchedules` by ICAO code (London City, Zurich; TASK-302),
else the large-airport default.
`src/sim/runway-configuration.ts` derives single ends and co-directional pairs within three
degrees when no configurations are supplied. Explicit configurations can name ends on crossing
runways. The chooser honours concept closures, prefers a concept within the wind limits, then
prefers more usable ends and stronger mean headwind. It checks all active ends against the
tailwind limit (default 5 kt) and the tightest supplied type crosswind limit. The timeline uses
wind samples held until the next sample, starting at midnight, and also checks concept boundaries.

```ts
interface Activity { kind: 'home' | 'work' | 'school' | 'shop' | 'leisure' | 'other';
  placeId: PlaceId; startS: number; durationS: number }
interface Person { id: string; homePlaceId: PlaceId; householdId: string;   // TASK-129
  workPlaceId: PlaceId | null; hasCar: boolean; agenda: Activity[] }
type TripMode = 'car' | 'walk' | 'bus' | 'rail';
interface Leg { mode: TripMode; fromPlaceId: PlaceId; toPlaceId: PlaceId }
interface TripRequest { id: string; personId: string | null; originPlaceId: PlaceId;
  destinationPlaceId: PlaceId; departS: number; mode: TripMode; legs: Leg[];
  carId?: string;                                // TASK-129: the household car of a car trip
  vehicleClass: VehicleClass; purpose: VehiclePurpose }
type VehiclePurpose = 'private' | 'delivery' | 'service' | 'taxi' | 'through';

interface DemandConfig {
  seed: number;
  personsPerResident: number;     // sampling, 1 = everyone, 0.2 = one in five
  carShare: number;               // 0..1
  workStart: { meanS: number; sdS: number };       // default 08:00, 30 min
  workDuration: { meanS: number; sdS: number };    // default 9 h, 1 h
  gravityScaleM: number;          // home-work distance decay, default 5000
  throughTripsPerHour: number[];  // 24 values, gateway to gateway (Gate 3)
  classShares?: { local: Record<VehicleClass, number>; through: Record<VehicleClass, number> };
  chains?: { schoolShare?: number; shopShare?: number; leisureShare?: number }; // 0..1, omitted = 0
  modeChoice?: Partial<ModeChoiceConfig>;          // TASK-113, omitted fields = DEFAULT_MODE_CHOICE
}
interface ModeChoiceConfig { enabled: boolean;    // default true; false = every driver drives
  walkPreferenceMin: number;  // default 12: mean minutes a person would rather walk than drive
  valueOfTimePerH: number;    // default 12: median euros per hour
  carCostPerKm: number;       // default 0.30 euros
  sensitivityPerMin: number } // default 0.3: logit scale per generalized minute

interface Scenario { id: string; name: string; seed: number; startS: number; endS: number;
  demand: DemandConfig; simParams: Partial<SimParams> }   // SimParams type lives in src/schema/sim.ts; defaults in src/sim/params.ts

function generatePopulation(city: City, config: DemandConfig): Person[];
function scheduleTrips(city: City, persons: Person[], scenario: Scenario,
  compiled?: CompiledCity): TripRequest[];  // sorted by departS; `compiled` is `city` compiled (TASK-155)
```

TASK-100 assigns class after mode choice, using a separate demand-seeded stream keyed by
trip id, leaving every existing agenda, mode and timing draw unchanged. Omitted shares resolve
to local car 0.92 / van 0.08 and through car 0.80 / van 0.08 / truck 0.12; buses default to
zero. Local vans split delivery/service equally by a seeded draw; other local trips are
private and through trips retain purpose through. Walk-mode trips keep car/private metadata
but travel on foot; bus, rail and gateway-ended walks fail as unsupported. Saved trips missing labels parse as car/private, or through
for established `through:` trip IDs. Summary counts include each class; the demand panel also
shows completed trips per class. These buses have no stops or lines; those of the operations plan
are no trips (section 8).

TASK-042 comparison saves a baseline `{ city, scenario, population? }`. The variant references
the current editor `cityVersion`. Both runs use the baseline scenario, seed and the same trip
list generated once from its saved population (or generated from its demand when absent).
Road, turn, connector and signal changes therefore compare against fixed demand. Removing a
trip's origin or destination place requires restoring that place or saving a new baseline;
comparison reports this before running. New or changed population is not resampled for the
variant. Saving a baseline captures current editor state, including unapplied live-run edits.

- Persons are created per residential place (and gateway places, which stand in for external
  commuters) in proportion to `population * personsPerResident`. Work places are drawn by
  gravity: probability proportional to `jobs * exp(-distance / gravityScaleM)` over places with
  jobs, using straight-line distance between centroids. TASK-288: a person drawn to a work place
  that the TASK-155 rule below does not serve both ways (from home by their own car, and back)
  draws again, by the same weights, among the work places it serves; with none, the first draw
  stands. A person keeps the same home, work and
  car access until the population is regenerated on purpose.
- Gate 1 agendas: home, work (start from `workStart`, duration from `workDuration`), home.
  Gate 3 adds shop, school, leisure legs, gateway through traffic and place events.
- TASK-030 chains are opt-in: `schoolShare` replaces the work activity with a six-hour school
  visit, `shopShare` adds a 30-minute stop before returning home, and `leisureShare` adds an
  evening home-leisure-home outing (departure at 18:00–19:00 or later, two-hour stay).
  School and retail choices use positive `attraction`; leisure uses retail and other places.
  Home and the assigned workplace are excluded from these optional destinations. Without a
  workplace the single-home rule below still applies. Shares omitted or zero preserve the
  original commute draws; existing town and grid scenarios do not opt in.
- For each transition, positive origin `profile.departures` weights override the default
  departure time; otherwise positive destination `profile.arrivals` weights apply. Sample
  uniformly within the chosen hour, conditioned on time at or after the current activity's
  start (18:00 for evening outings). If no weighted time remains, use the next day. All-zero
  profiles use the default timing. Activity starts denote scheduled transitions, not predicted
  road arrivals; travel time is not subtracted. A profile overrides the default dwell duration.
- Through demand draws origins by gateway population and distinct destinations by gateway
  jobs. Gateways without a feasible positive-weight counterpart are excluded; without any
  eligible pair there are no through trips.
- TASK-155: demand generates no car trip with a gateway end that no car can serve. A gateway
  serves a place when its departure lanes reach one of the place's arrival connectors or
  facilities it could park at (own, public, or an unowned lot, without the distance limit),
  and a place serves a gateway when one of its departure connectors or such facilities reaches
  the gateway's arrival lanes; between gateways, departure lanes must reach arrival lanes.
  TASK-283: a leg from the person's home is judged by their own car instead: every facility the
  home owns with an exit (its own connectors when it owns none) must reach the gateway's arrival
  lanes, since the car may stand in any of them.
  Reach follows movements (not `neverGreen` or lane-drop fallbacks) and adjacent-lane changes
  on car-legal lanes: public roads and the trip end's own private/destination zone, entering
  another zone only to end in it; lane-change distances and stations are ignored, so only
  trips no route can serve are removed. Population is unchanged apart from TASK-288's work
  draw above: a person whose next leg is unserved stays at the activity before it for the
  rest of the day, and that leg and the rest of the agenda generate no trips. Through destinations are drawn among
  the gateways the origin serves. Event visitors are drawn among gateways that serve their
  inbound and outbound legs, falling back to residential places when none does. Served trips
  are unchanged: the Sindelfingen 0.15 morning keeps exactly its 155 departures.
  `scheduleTrips` takes the caller's compiled city as an optional last argument (lead,
  TASK-155 review); without it, it compiles the city itself when the city has a gateway. The
  app's load, restart, regeneration and comparison and the import probe pass theirs; trip
  lists are identical either way. Integer hourly rates are exact; fractional rates
  use seeded stochastic rounding. Times are uniform in each hour of the scenario day.
- Each place event creates `max(arrivals, departures)` nonresident visitor identities on
  separate streams keyed by place, event and visitor index. The first `min` visitors have
  paired inbound/outbound trips with their two uniform window draws sorted chronologically;
  excess visitors travel one way. Endpoints are other gateways weighted by population plus
  jobs, or residential places by population when there are no other gateways. An event with
  visitors but no positive-weight endpoint fails clearly. Counts are absolute, independent of
  resident sampling and car share; visitors and through trips use road vehicles drawn from their
  respective class shares. No transit is simulated.
- Restart keeps the saved population unless a place was added or removed or a place's kind,
  population or jobs changed since it was generated; then the population is regenerated from
  the scenario demand so new places attract trips. TASK-034 adds explicit regeneration with a
  chosen seed. Connector, road and signal edits never touch the population.
- `scheduleTrips` rebuilds each person's `agenda` in place from the persistent assignments
  (persons without a workplace get a single home activity), then emits one `TripRequest` per
  agenda transition, mode `car` for persons with a car and `walk` for those without one.
  TASK-112 simulates local walks and derives access/drive/egress legs from parking at runtime;
  `TripRequest.legs` retains the single planned leg. Population
  draws use `DemandConfig.seed`; scheduling draws use `Scenario.seed`; both derive a
  sub-stream per person id, so adding a place does not reshuffle existing persons.
- Trips are not clipped to the scenario window. The sim releases a trip whose `departS` is
  before `startS` at `startS`; a trip after `endS` stays pending in the counts.
- TASK-102 local car trips choose the destination's own admissible garage first, then public
  garages by straight-line walking distance, within `parkingSearchRadiusM` (default 400 m)
  before those beyond it. Each candidate must have room and a class/purpose-feasible route.
  Choice happens at departure and capacity is checked again at the entry; a full entry sends
  the car cruising to the next reachable candidate. Exhaustion fails as `no_parking`. Room at
  departure is a forecast: when every admissible candidate is full, the car heads for the
  first one with any slots, and the entry check decides (lead, TASK-102 merge: a morning
  where every home garage is full until its residents leave failed every trip). An inferred
  garage whose capacity is still inferred compiles with at least its place's current
  population and jobs as slots, so its nameplate always holds the initial stock, and it never
  turns a car away: not every owner parks there, and mode choice will thin car demand
  (owner, 2026-11-08, after a 1 200-slot inferred office garage failed 800 of demo A's 2 000
  commuters). Mapped capacities and capacities set in the inspector are hard limits.
  Search time starts on entering the search radius for a fallback, or when an entry is
  rejected, and ends on parking; parking choice still uses straight-line walking distance.
  TASK-112 records the actual walk time and distance separately. A person's next car trip
  waits for the preceding person journey's arrival and leaves from the parked facility,
  not the activity place. Gateway trips never park at their gateway end. Places with no
  facilities retain legacy connector admission, including zero-demand event portals.
- Validation summary (Gate 3 UI): trips by place and hour, total trips, mean length, queued
  unspawned, completed, failed by reason.

TASK-128 station riders (`demand/stations.ts`, constants in `demand/rider-profile.ts`). After
through and event trips, `scheduleTrips` appends S-Bahn riders: walk-only persons outside the
population, with no household, car or parking. Every S-Bahn stop over the day (TASK-127's
timetable, `stationArrivals` in `network/trains.ts`) at a platform listed by a station place
brings riders who get off: commuters by the train's arrival hour (05:00 10, 06:00 30, 07:00 50,
08:00 50, 09:00 30, 10:00 15 per stop), visitors 10 per stop from 11:00 to 21:59, none from
22:00 to 04:59; at full population, scaled by `personsPerResident`, fractional counts rounded by a
seeded draw per stop (`riders` stream keyed by the stop). Main-line trains have no stops and
bring none. A rider is `rider:<station>:<platform>@<arrival second>:<i>`. The walk out, station to
destination, departs at the arrival plus the platform-to-door delay: straight line from the
rider's point along the standing train (a seeded uniform draw over its length, so a stop's riders
leave over a minute or two; the stop reports the delay from the train's middle) to the nearest
entrance x 1.3 at the scenario's walking speed (default 1.4 m/s); the walk itself leaves from the
station's walk anchors (its entrances) by the cheapest route. The
destination is a place within 1 500 m straight line of the station, never a gateway, parking
place or the station, by `jobs x exp(-d / 600 m)` for commuters and `attraction x exp(-d / 600 m)`
for visitors; a stop with no eligible place or no entrance brings nobody. The walk back departs at
the walk out's departure + the straight-line walk (x 1.3) + the stay (commuters the scenario's
work duration, visitors a uniform 1 to 3 h) and ends at the station, where the rider boards and
is done. A rider whose walk out would leave before the scenario starts is at the destination
already: only the walk back is emitted. Riders run through TASK-112's person walks unchanged; the
person inspector reads a rider's day from the id and the trips.

TASK-103 extends parking choice: work and school keep own garages first; a seeded person
share `streetParkingShare` (default 0.3) seeks visible parking before their home garage.
Other visits rank admissible strips/lots within the walking radius first, then the own
garage, public garages within the radius, then farther facilities by distance. Public
spaces admit anyone; private/customers spaces admit their destination's visitors. The same
share of initial residential garage stock moves to nearby visible facilities, nearest first
up to capacity; eligible spaces within each facility are shuffled with the scenario seed;
explicit starting occupancy wins. Imported inferred garages retain their existing unlimited
admission rule. Owned lots and garages share one initial resident-stock
budget. TASK-118 also chooses each initial person's exact space by a seeded draw rather
than compiled order. At a lot entry, free/unreserved stalls are scored by local path length
plus straight-line walking distance to the destination. Stalls within `stallChoiceSlackM`
(default 25 m) of the best score are equally likely, on a per-vehicle scenario-seeded stream;
reservation is immediate. The inspector records the space, score, best score and rank.
Destination-only road access retains spaces for local parking trips. No fee,
time-limit or conditional-tag rules are modeled.

TASK-122 derives departure reachability once per compiled city, vehicle class, delivery
purpose and origin access zone. It reuses routing's legal movement graph and selects its
largest strongly connected components (including equal-size ties, so small one-way fixtures
do not depend on an arbitrary component). Private/destination roads are legal only in the
origin zone, and delivery roads only for delivery trips. Reverse propagation includes the
distance needed for each lane change, so a late strip slot cannot borrow an upstream exit.
A lot stall also needs a local circulation path to a usable outbound connector.

TASK-351: when the public network splits inside the map (Zurich: Kloten and the airport landside
meet only on private and no-access airport roads), every other strongly connected part that a map
entry (a gateway's out connector) feeds and a map exit (its in connector) drains, by movements and
lane changes, joins the largest in the core: the roads go on beyond the map. The importer's repair
of a trapped place entrance moves it at most 1 km from the place's outline or point, and never onto
a lot's aisle. A car trip between two places is served only if the origin's car (at home: each
facility the home owns) reaches the destination or a facility it could park at; a first trip's car
starts only in a facility that reaches its destination, and, bound for a gateway, from which the
router finds a route. A gateway trip leaves the map by one of the gateway's connectors its car can
reach (Zurich's `p:6241` has connectors in Kloten and on the landside).

Residential street-stock transfers and first-trip origin allocation skip unusable spaces;
virtual garages need a usable exit too. Assigned cars stay in their garages or use the next
eligible space in the existing choice order. Explicit background occupancy is retained.
Arrival choice prefers an available, reachable space within the search radius with a usable
departure when the person's linked next car trip starts at that activity place, including
trips beyond the run window. If none is available, it retains the existing parking choice
instead of cruising for an occupied safe space or extending the search. The chosen fallback
also applies during space admission and manoeuvres. Reachability is tested from the car's
current lane and position, not the originally chosen garage's arrival road. While searching,
the engine checks once per simulated second for a filled safe target or newly available
alternatives to a fallback. A temporarily rejected facility may qualify again once it has a
free safe space. Keeping the same target preserves the installed route. Terminal visits retain their
existing choices. Owner exception (TASK-122): arrivals from gateways retain their existing
parking choices while gateway routing is deferred. The preference still applies to local
arrivals whose next trip is gateway-bound. The next trip's class and purpose determine
the departure requirement; ranking, walking distance, search radius and stall-choice draws
are unchanged. `Metrics.parking.parkedWithoutExit` counts actual arrivals with a later car trip
whose admitted space (or virtual garage) has no usable departure, including gateway visitors.
Forecasts, rejected choices, terminal visits and starting stock do not increment it. Arrival
uses the current compiled reachability, so a live edit that opens an exit before parking
avoids the count. Reachability is not saved and is rebuilt after live edits; existing parked cars keep their spaces and
their existing departure behavior.
The owner accepts empty default blocked strips to preserve the residential street-share
budget; explicit background occupancy remains unchanged.

Lead follow-up (2026-11-08). Starting stock holds the cars of the persons demand
generation makes: `ceil(round(residents × personsPerResident) × carShare)` per home, not the
full population, so every visible parked car belongs to someone; a resident whose moved
street car a neighbour took starts from the home's inferred garage while the home has cars
left. TASK-129 replaces this with household cars for trip lists scheduled from a population
(below); hand-built trip lists without `carId` keep this formula and first come, first served. A lot whose own place has no demand (an OSM lot imports as its own `parking` place)
serves the places within 200 m as their car park: a customers lot the visitors of
non-residential places, a private lot also their workers and residents (and their share of
starting stock). It ranks first for those destinations, and a lot whose free stalls are all
spoken for by cars on their way drops out of the choice.

TASK-129 households and cars (`src/demand/households.ts`). Each home's persons form
households in person order, with sizes drawn from Germany's 2023 microcensus (1 person 41%,
2 34%, 3 12%, 4 9%, 5 or more 4%; constants, no settings) on a sub-stream of the demand seed
per home; the last household takes the persons left over. Households group the sampled
persons, so at `personsPerResident` 0.15 a home with 7 sampled persons has two or three
households, and the shares describe the sampled population. A gateway person is a household of
one. `householdId` is `hh:<homePlaceId>:<k>`. The population stays the persisted source: a
saved population without `householdId` opens with the households the same grouping gives
(a pure function of the persons, the places' kinds and the demand seed), so it equals a
regenerated one. A household owns car `car:<householdId>:<k>` for its k-th member with
`hasCar` (person index order), so the fleet is the car owners and no draw moves.
`scheduleTrips` decides drivers per day from the planned agendas: a member's day away runs
from the first departure to the planned return home plus 30 minutes; owners drive their own
car on any day away; then the other members, by first departure, each take the first car
free for their whole day away; everyone else walks all day (no mode choice, TASK-113). A
car trip carries its `carId`; walk, rider, through and event trips have none. A car no one
drives stays parked at home all day.

The household cars are the starting stock: per home, the number of cars whose day begins
there (from the trips' `carId`), under the TASK-103 rules (home garage, the
`streetParkingShare` moved to strips and lots within the radius, the inferred home garage as
the fallback). A car takes a space of its own home's stock only, in an order seeded per car,
never another home's moved car. A car trip that ends at its household's home chooses within
`SimParams.homeParkingRadiusM` (default 400 m) first, the home's inferred garage counting as
within: it heads for a full facility there and searches on from it, as at departure, and looks
beyond the radius only once nothing within admits it (none exists, every one is full or
claimed or has refused it, or a free space is unreachable). `Metrics.parking.home` lists every
car parked beyond the radius with its reason, and the distances from home of the others.
Other destinations keep their choice.

TASK-113 mode choice (`src/demand/mode-choice.ts`, run by `createPersons` in `src/sim/persons.ts` at
each tour's departure, TASK-173). Each home-based tour of a person who has today's household car (a
trip list's `carId`, TASK-129) chooses walk or car at its first departure; the car is at home then.
Afterwards the car stays with its driver until it is back home, so every trip of the tour takes the
tour's mode: a person who walked out walks home and never drives a car still parked at home, and one
who drove out drives home. Persons without a free household car walk, as TASK-129 left them. A tour
is in the choice only if each of its trips is a private car trip with no gateway end; tours with a
van trip (TASK-100 classes), gateway commuters, through and event traffic keep their vehicles, and
TASK-128's station riders stay walk-only, outside the choice and the mode shares. The choice is a
multinomial logit over generalized minutes: walk is the walk-graph time minus the person's walk
preference; car is the walk to the parked car, the drive on the run's current link costs, the
expected parking search and the walk from the space, plus the running cost (`carCostPerKm` times the
drive's length) over the person's value of time. The walk to the car starts at the car's actual
space (or facility). Parking at the destination is the nearest facility of the place itself with
room at that moment (no search), else the nearest public facility within `parkingSearchRadiusM` with
room (a 120 s search), else, when all of those are full, the nearest of them with a 240 s search,
else the place's connector; walks to and from parking are straight lines times 1.3. Room is
TASK-125's: occupied plus claimed below capacity (inferred soft garages always have room). Each
person draws a walk preference (normal, sd 6 min) and a value of time (log-normal, sigma 0.5) from
their own stream of the demand seed; each tour draws its choice from its first trip's stream of the
scenario seed (`mode-choice`). The draws are standard and the configuration only rescales them, so a
slider moves no draw, and raising the walk preference only turns car tours into walk tours.
TASK-174 fills the third alternative, transit (below).

TASK-173: the choice runs when the tour's first trip starts, that is when the person leaves home
(after their previous trip and, for a shared car, after the car is back), so "current link costs"
are that minute's costs and parking room is that moment's. The car is offered only if it is there:
no trip of the tour has failed, the car's previous trip did not fail, and the stock found it a
starting place. Parking builds its chains and starting stock from the trip list as scheduled, so
every household car of a driver's day is parked at home from the start, whether its tours later
drive or walk; with the choice off this is TASK-129's stock exactly. A tour that walks turns each of
its trips into a walk without a `carId` in the engine's trip list: the accounting moves each from
its vehicle state to the excluded walks, the connectors drop it from their origin queues, and
parking splices it out of the car's chain, linking the car's trips before and after the tour (both
meet at home); when the tour began the car's day, its starting space passes to the car's next trip.
A car arriving with a later trip of an undecided tour keeps TASK-122's exit preference, since that
tour may still drive. Claims (TASK-125, TASK-153) are made only by cars on their way, so a car whose
tour walks never claims and never frees a space; the departure forecast is unchanged. The draws are
TASK-113's: a person's preferences from the demand seed, a tour's draw from its first trip's stream.
The walk routes the choice computes are the walkers' later routes. A trip whose places have no walk
route cannot walk, so a city without a walk network runs exactly as without the choice.
`TripOutcome.mode` (and the trips CSV's `mode` column) gives each trip's mode after the choice (the
scheduled mode until its tour departs), and `PersonMetrics.modes` counts person trips by mode when
they start, in total and by hour of departure, and those completed: a car trip is `drive` when it
parked at its destination's own facility (or the destination is a gateway), `driveWalk` when it
parked elsewhere and walked on. Where the car parks stays the parking choice's decision, so drive
and drive-and-walk are outcomes of one car alternative, not separate choices. A household car whose
every tour walks stays parked at home all day.
The default scenario and the app run with mode choice on. The Munich traffic gate (the gate, T63,
T21, T29), T53 on Munich, the full-demand morning and `traffic:quick` measure car traffic with it
off (owner, 2026-11-13); `tests/traffic/munich-mode-share.test.ts` (full traffic tier, not the
light one) guards the choice on: the local walk share, its fall with distance, and the car trips'
gridlock and stalled heads.

TASK-174 transit as a mode. At a tour's first departure the choice asks the transit router
(section 7) for a plan from that moment (`transitWeights`: ride x 1.1, wait x 1, 5 min per
transfer). Transit is on offer when a plan exists and walks less (access, transfers and egress,
platforms included) than walking the whole way. Its generalized minutes are walk + wait + 1.1 x
ride + 5 per transfer + 60 x fare / value of time, with a flat expected fare of 0.5 EUR
(`TRANSIT_CHOICE` in `demand/mode-choice.ts`: about a 2 EUR short-trip ticket for one trip in
four, nothing for pass holders; constants, no settings). The tour's own draw picks by cumulative
probability in the order walk, car, transit, so a choice without transit on offer is TASK-113's
exactly. With transit on offer, tours of persons who walk all day (no free household car) also
choose, between walk and transit; car tours choose among all three. A tour that takes transit
turns its trips into mode `rail` without a `carId` (`transitTrip`), and a car tour's car stays
parked as for a walked tour. Its first trip rides the plan the choice saw; each later trip plans
as it leaves and walks when no plan exists. In Munich every S-Bahn route calls at one stop inside
the extract, so residents' transit there is the tram. `PersonMetrics.modes` counts `transit`
started, by hour and completed, and the census in `bench/import-probe.ts` gives transit shares by
distance band and riders per line. Choice off: no tours, no plans, main's run.

TASK-128's station riders stay background demand, outside the choice and the mode shares, with
their trips and walks unchanged; they also ride the S-Bahn (`sim/transit.ts`): each comes in
aboard the run that stops at their platform at their arrival second, gets off at their own point
along the train (the one their walk out was timed from), steps onto the platform, walks along it to
its edge nearest the entrance their walk out leaves from and on to that entrance, reaching it as
the walk departs, and after the walk back walks onto the station's other platform (the way back)
and leaves on the next S-Bahn with room.

## 10. Engine host

Lives in `src/host`. The worker owns the engine, the route provider and link costs. The main
thread owns the editor and the compiled city for rendering and picking; it sends the compiled
city (structured clone) to the worker on load.

```ts
type HostRequest =
  | { id: number; type: 'load'; compiled: CompiledCity; trips: TripRequest[]; scenario: Scenario; population?: Person[] }
  | { id: number; type: 'play' } | { id: number; type: 'pause' }
  | { id: number; type: 'setSpeed'; multiplier: number }       // 1, 2, 5, 10, 20
  | { id: number; type: 'step'; steps: number }
  | { id: number; type: 'restart' }                              // same inputs, same seed
  | { id: number; type: 'patch'; compiled: CompiledCity }        // TASK-051: live edit, replies PatchResult
  | { id: number; type: 'editPort'; port: MessagePort }         // Track 4: an edit worker's channel
  | { id: number; type: 'patchFrom'; key: number }              // Track 4: 'patch' with the city sent on it
  | { id: number; type: 'disrupt'; from: number; version: number; disruptions: Disruption[] } // TASK-489
  | { id: number; type: 'generateLines'; city: City; compiled: CompiledCity; seed: number; demand: Scenario['demand'] } // TASK-453
  | { id: number; type: 'snapshot' } | { id: number; type: 'metrics' }
  | { id: number; type: 'metricsSeries' }
  | { id: number; type: 'runHeadless' }
  | { id: number; type: 'tripRecords' } | { id: number; type: 'roadStats' }
  | { id: number; type: 'trajectories'; enabled?: boolean }
  | { id: number; type: 'trajectoryStatus' }
  | { id: number; type: 'inspect'; vehicleId: number }
  | { id: number; type: 'inspectWalker'; walkerId: number }
  | { id: number; type: 'inspectPerson'; personId: string }
  | { id: number; type: 'signalTiming' }                         // TASK-170
  | { id: number; type: 'hash' };
type HostReply = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };
type HostEvent =
  | { type: 'headlessProgress'; timeS: number }
  | { type: 'tick'; timeS: number; achievedMultiplier: number; counts: Metrics['trips'] }
  | { type: 'finished'; timeS: number } | { type: 'error'; message: string };
```

- The play loop runs in the worker on a timer: each wall tick advances enough fixed steps to
  track `wallElapsed * multiplier`, capped per tick, and reports the achieved multiplier. The
  UI shows the achieved speed, so throttling is visible rather than silent.
- Snapshots are pulled: the main thread requests one per animation frame with at most one in
  flight; the worker replies with transferable buffers. `tick` events are pushed at 10 Hz.
- TASK-489: the client sends a patch whose city differs from the last one sent only in the plan's
  disruptions as `disrupt`; the worker applies them to its copy of version `from` (else it refuses),
  so the engine takes its plan-only patch. Replies `PatchResult` as `patch` does.
- TASK-453: `generateLines` replies with the `GeneratedLines` of `transit/generate.ts`. It needs no run
  and touches none; the interface asks a worker of its own, so a running simulation goes on
  meanwhile. Applying them (`setTransit`), its undo and its redo mark the run stale instead of
  patching it.
- TASK-112 includes saved population in interactive, restarted and comparison loads. Walker
  buffers, including `tripLeg`, transfer with the existing snapshot. `inspectPerson` returns
  id, home/work, agenda, journey state, current leg, current car facility/space and trip history.
  Each trip has places, scheduled departure, state, failure reason and legs; each leg has kind,
  state, start/arrival times, distance and walker id. Metrics and headless results retain the
  person metrics alongside vehicle, parking and crossing metrics.
- TASK-102 adds `parkingOccupancy`, a separate count array in compiled facility order,
  transferred with heat at most once per 500 ms; load/restart/patch resets the throttle.
  Minute metrics history also records occupancy keyed by facility ID. Parking metrics expose
  current stock, successful parking arrivals, mean search time and counted failures.
  Inspect/trip outcomes and CSV include facility ID, walking distance and parking search time.
- TASK-100: the class-index `vclass` buffer transfers with every vehicle snapshot. Inspector
  replies carry class and purpose, headless metrics preserve `completedByClass`, and trip CSV
  records include `class` and `purpose` columns after destination.
- TASK-103 adds a separate changed-only `parkedCars` set: bit-packed occupancy in
  `parkingSpaces` order, plus class, trip vehicle ID (0 for initial stock) and colour arrays
  indexed by space. A revision changes on stock changes and patches; load/restart resets
  delivery. Both views retain the set between deliveries and remap by facility/local space
  when displayed geometry is ahead of a restart-required run. Garages have no visible spaces.
- TASK-041: snapshot replies additionally include optional `roadSpeedRatio`, transferred with
  the matching vehicle arrays at most once per 500 ms of wall time. The renderer updates heat
  and lane-end queues only with these replies. Load/restart resets the throttle.
- `metricsSeries` returns the worker's history of `{ timeS, driving, queued, completed,
  meanDelayS }`. Queued means origin plus destination queues; delay is the engine's cumulative
  mean for completed trips. The loop samples on load and every 60 simulated seconds from the
  scenario start, splitting manual step batches at sample boundaries. Load/restart clears the
  history. The chart pulls on open or explicit Refresh; there is no main-thread polling timer.
- `runHeadless` creates a fresh engine from the worker's loaded inputs and advances fixed
  steps to `endS`. It returns minute metrics `series`, final `metrics`, completed-trip
  `travelTime` (raw `travelTimesS` and `delaysS`, `meanS`, `meanDelayS`, nearest-rank
  `p90DelayS`) and `roadVehicleCounts` keyed by canonical road ID. Counts are distinct
  vehicles actually observed on each road, including unfinished trips, not planned routes.
  Delay uses the initial route's physical free-flow time, matching simulation accounting;
  the host decorates the injected route provider's result and captures it at departure.
  Empty distributions return zero; the comparison table displays unavailable time values as
  a dash. No snapshots or tick/finished events are emitted; progress is reported every 600
  steps and at the endpoints. Interactive engine state and metrics history are unchanged.
  The UI uses a second worker for baseline then variant sequentially, terminating it on
  completion, cancellation, edits or project replacement. The interactive worker continues
  independently. Results are invalidated by edits and new baselines.
- TASK-043: `tripRecords` returns one row per loaded trip, including pending and failed trips.
  The additive, lazily materialized `Metrics.tripOutcomes` exposes departure, arrival,
  initial-route free-flow time and failure reason in input order. Unavailable times are null;
  exported completed-trip delay is `max(0, arrival - departure - freeFlow)`.
- `roadStats` returns observations taken every tenth fixed step (one simulated second):
  speed ratios averaged over vehicle observations on each road (1 when unobserved), observed
  road exits into movements or completed trips (a road traversed within one second may be
  missed), and the maximum simultaneous queue across the road's lanes (speed below 0.5 m/s
  within 50 m of a lane end). Lane changes on the same road do not count as passes.
- `trajectories` with `enabled` switches recording and returns `{ enabled, count }`; without
  it, returns samples. `trajectoryStatus` reads that status without copying samples. The
  first sample is 10 simulated seconds after enabling, then every 10 s, at the first fixed
  step at or after each deadline. Lane values are canonical lane IDs or movement IDs at
  junctions. Turning off retains samples; load/restart resets recording, samples and road
  statistics. The loop's optional `afterStep` hook observes every step even in manual batches.
- The worker entry uses `postMessage(data, { transfer })`, which type-checks against the DOM
  lib and works in a worker; no WebWorker lib is added to the TypeScript config.
- Wire form of `load`: a Flatbush index cannot be structured-cloned, so the client sends the
  compiled city with `laneSpatial` reduced to its `data` buffer and `byteOffset`, and the
  worker rebuilds the index with `Flatbush.from` (`HostWireRequest` in `src/host/protocol.ts`).
- Play loop as merged: a 100 ms timer; at most 25 steps per tick (25x at `dtS = 0.1`); whole
  steps the worker cannot keep up with are dropped rather than caught up later, and the
  fractional remainder is kept. `setSpeed` may be called before `load`. Concurrent `snapshot`
  calls share the one in flight and resolve to the same frame.
- TASK-051: `patch` carries the compiled city in the same wire form as `load`. The worker
  applies it between ticks whether playing or paused, stores it as the input `restart`
  reloads, resets the heat throttle and the recorder's road statistics mapping, and replies
  with the engine's `PatchResult`. A comparison worker in flight is terminated by the UI as
  for any edit. `metricsSeries` continues across a patch.
  The host reply additionally carries `timeS`, the simulation time at which the patch was
  applied. The UI uses that exact epoch for patched signal previews; restart restores the
  canonical program offsets. The engine's `PatchResult` remains unchanged.

## 11. Rendering and UI

TASK-335 draws six generic road vehicle models in 3D. Cars hash their vehicle IDs to a sedan,
hatchback or SUV. Vans, trucks and buses use one model each. Parking uses the same geometry and
hash, falling back to the space index for anonymous occupancy. The models fit the existing class
dimensions and retain the presentation colour. One instanced batch per visible model draws the
body and four wheels, with dark glass and TASK-163 lamps painted in the shader. Models are used at
6 px/m of camera depth at street zoom. The existing boxes draw farther away and parked cars still
become dots below the detail zoom. The moving boxes remain the pick and selection volumes, carry
the existing headlight beam transforms, and alone cast vehicle shadows. Parked stock stays unlit
and casts no shadow.

TASK-298: aircraft are drawn from the snapshot with TASK-307's outlines in 2D (over the map,
under the evening tint; one off the ground casts a shadow displaced by its height; drawn only
within the map's node extent) and its meshes in 3D (heights above the first runway's middle,
gear by the snapshot, a plain pitch by state; the far plane reaches 15 km where an airport
exists). Both pick an aircraft; the inspector shows its registration, type, status, stand,
runway, speed, height and route by taxiway names.

TASK-316: ground vehicles are drawn from `groundVehicles`, interpolated one snapshot behind like
the aircraft (`render/ground-vehicles.ts`): in 2D as bodies with a cab, tank or box accent and a
tractor's carts, under the aircraft (`render/layers/ground-vehicles.ts`); in 3D as one instanced
mesh per kind and one for carts (seven draw calls) with amber roof beacons as halos
(`render3d/ground-vehicles.ts`). A tug attached to an aircraft ready for pushback or pushing is
left to the aircraft layers' tug; one towing is drawn from its snapshot pose.

TASK-301: airfield and aircraft lighting by rule (`render/airfield-lights.ts`, shared by both
views; ICAO Annex 14 in simplified form). `placeAirfieldLights` places every light once: runway
edge lights at most 60 m apart 1.5 m outside the edge, centreline lights every 30 m, threshold
(every 3 m) and end lights (every 6 m, at least six) across each end, approach lights 900 m out
(420 m on a runway under 1,800 m) with a crossbar at 300 m, four PAPI units (a mapped PAPI's
distance and side, else 300 m past the threshold on the left), taxiway centreline lights every
30 m (taxiways and taxilanes, off runway pavement), taxiway edge lights every 60 m (taxiways, off
any airside pavement), a stop bar across the taxiway every 3 m at each runway holding position,
three yellow lights at an intermediate one, and a floodlight per stand. `airfieldLightColors`
colours them from `VehicleSnapshot.airfield`: a runway with no end in use is dark; edge lights
amber over the last 600 m (or third) and centreline lights red and white from 900 m and red over
the last 300 m in the landing direction (else the take-off one); green threshold, approach and
PAPI at a landing end; red end lights at the far end of each run in use; stop bars off while
cleared. Each PAPI unit is white when the nearest aircraft on approach to its end, short of the
units, is above its setting (the glide slope plus 30', 10', -10', -30', next to the runway first),
else red; with none, the on-slope two and two. `aircraftLights` reads an aircraft's state:
navigation lights always, beacon while engines run or it moves, strobes on the runway or airborne,
landing lights on approach to the landing roll, on the take-off roll and climbing until the gear
comes up, taxi lights while taxiing (not holding). In 3D (`render3d/airfield-lights.ts`,
`render3d/aircraft.ts`) the lights are additive camera-facing glows never under a pixel radius,
shown with the scene's artificial light (aircraft lights also by day, dimmer), with beacon and
strobe flashes, ground beams for taxi and near-ground landing lights and floodlight pools.
Aircraft carry a per-registration livery, a one-pixel dark outline, propellers and rotors
that spin up with the engines, and, off the ground, a shadow straight below with a drop line;
positions run on between snapshots at the last two snapshots' velocity, and animation stands still
while the run is paused. The camera follows the selected aircraft (`Scene3D.follow`; inspector
switch "Follow with camera"), and a distant aircraft picks within 12 px. In 2D the night layer
shows the same lights steadily (`render/layers/airfield-lights.ts`).

TASK-318: real aircraft models in 3D. `bench/aircraft-models.ts` prepares Flightradar24's
GPL-2.0 glTF set (FlightGear FGMEMBERS models; NOTICE) offline into `fixtures/aircraft`: per
mapped catalogue type two glTF 2.0 files, LOD0 (at most 15,000 triangles) and LOD1 (at most
2,000), with flat part colours (`hull`, `tail`, `engine` and `wing` parts are painted as below; `glass`
and `c<rrggbb>` parts keep theirs), spinning parts as `mount-<kind>-<n>` nodes turning
about their local +y, and `models.json` (files, triangles, bytes, scale, a fuselage profile every
2.5% of the length, light mounts on the model). Each model is turned to +x forward, +y up, +z
starboard, scaled to the catalogue length and span (the wings outside the fuselage stretched to
the span, the fuselage section scaled no more than the length), and set with its belly on the
procedural body's so that TASK-307's procedural landing gear, drawn with every level, reaches it.
`render3d/aircraft-models.ts` fetches a file the first time an aircraft of its type needs that
level and shares each level's geometry, merged, between aircraft of the type in any livery.
`Aircraft3D.setDetail` picks the level by the aircraft's on-screen size across its length and
span (`lodPixels`: LOD0 from 260 px down to 210, LOD1 from 8 px down to 6, else TASK-315's
procedural mesh, which also stands in while a file loads and for types without a model). The
real levels use the model's light mounts, the model's own skids on a helicopter, and
`boardingDoor` docks jet bridges at the real fuselage side (`modelSection`).

Aircraft liveries are data (`AircraftLivery`, `render/livery-schemes.ts`) painted per pixel from
the aircraft's own coordinates (`render3d/aircraft-paint.ts`), so no edge follows a mesh's
triangles. `paintAt` states the rule and the fragment shader mirrors it with edges one pixel wide.
A vertex carries only its part (`paintPart`); on a real model the place decides among fuselage,
bare wing, fin, nacelle and winglet by the type's `PaintPlan` (measured on the near level: crown
under the fin, winglet feet, nacelles), and doors are painted too, so the files' `band-*` strips
and door panels are not drawn. Schemes and plans are rows of one float texture (`PaintTable`); an
instance carries two row numbers (`paintRows`), so a type and level is one draw in any number of
liveries (TASK-359). The procedural mesh marks its own parts and takes the same paint.

TASK-331: an airliner's cabin windows are placed by the preparation, not taken from the source:
the source's cabin glass and black window decals between the first and last door become skin,
and one row of panes per deck (A380 both decks, 747-8 upper deck on the hump) is cast onto the
skin at the real size and frame pitch (`cabinWindows`), straight along the cabin and clear of the
doors (LOD1: one band per row and side); a business jet keeps its source's glass. The landing
gear of a type with a real model is `buildAircraftGear` (`render3d/aircraft-mesh.ts`): a table
of real tracks, bogies and tyres (`gearTable`) at the sim's stations (`fixedWingGearStations`:
per type, the main and body gear after the real wheelbase, moved where a model has no wing or
nacelle there; the nose gear by its distance from the nose, which towbars pivot on), legs
reaching the level's own underside (`modelGear` casts up from the ground), near (oleos, links,
braces, bogies, tyres with hubs, doors, within 4,000 triangles) and middle (struts and wheel
blocks) versions built once per type and level and drawn in the aircraft's existing gear
batches (`Aircraft3D` swaps their geometry with the level). That gear retracts by folding in its
own material (`gearFoldMaterial`: per-vertex pivot and turn, the sim's extension as a uniform);
TASK-307's gear, at the far level and for types without a model, slides up; nothing is scaled.

TASK-126 draws rail from shared `render/rail-geometry.ts` triangles in both views: muted main
line beds, thinner sidings, cool station-serving/light-rail/subway beds, twin street-running tram rails,
switch discs, platforms and small station discs. Same-grade asphalt clips non-tram paint;
each 2D grade caches rail beds below roads and a separate tram-rail batch above road and junction surfaces, below crossing paint. 3D uses one vertex-colour batch with mapped grades
and existing terrain/height interpolation; tunnels follow grade visibility. The default-on
Rail layer is independent of Surroundings. Imported network rails replace context rail/tram
lines permanently, so turning Rail off cannot restore the old lines. Tracks/platforms and
station markers are pickable in both views; inspectors expose track kind/name/service/length,
platform served tracks and station platform/entrance counts. Tracks have no editing tools.

TASK-135 gives trams their own look from `style.tram`, railways unchanged. An embedded track is
two dark grooved rails at the 1 435 mm gauge, flush with the road, in the tram-rail batch above
road and junction surfaces and below crossing paint. An own bed is a 3.2 m bed (green grass,
warm grey paving, stone grey ballast) clipped by same-grade asphalt like railway beds, drawn
below roads; its rails lie on the bed, and where the bed gives way to asphalt they continue as
grooved street rails. Ballast beds show sleepers every 0.9 m with the detail rails (from
3 px/m); grass and paved beds show none. 3D raises each part: the bed to 0.12 m with darker
sides (below the 0.14 m kerbs, so median islands cover it as in 2D), sleepers 0.13 m, rails
0.17 m on the bed and 0.06 m in the street; grass beds take a per-vertex procedural tone in the
same vertex-colour batch. The track inspector names a tram's form and whether it was inferred.

TASK-132 draws rail at its grade (section 5). 2D: tunnel and covered track keep their faded bed
in their grade and add a dashed outline (0.3 m outside the bed, 3 m dashes) in the tram-rail
batch of the ground grade, above road surfaces and ground-level beds, so a tunnel under a track
field or a road shows; tunnel portals get a bar across the track with its ends turned out to the
ground; bridges get a deck 1 m beyond their beds, one union per grade, outlined in the deck-edge
colour, below their beds. Trains hide on tunnel and covered track only, so ground track at a
negative `layer` shows its trains. 3D: beds follow the profiles above the terrain; tunnel track
is a separate batch inside a translucent tube (walls 1 m beyond the bed, roof 6.3 m over the
rail), both shown only with See below ground, which also reveals the trains in it (they hide on
tunnel track otherwise; covered track stays visible at grade). Portals are two jambs and a
lintel at the tunnel's end, up to a headwall 0.9 m above the ground; ground track below grade
runs in a cutting whose floor reaches 1.5 m beyond the beds; bridges have a 1 m slab with parapets
on piers every 20 m; ground track raised toward a bridge stands on an embankment. TASK-509: each
side of a cutting or an embankment, per 2 m edge, is a grassed 1:1.5 slope where the slope's
footprint covers no building, road or junction surface, water, track at grade or land of another
use, and stays inside the railway land the track lies in; else a vertical retaining wall (a
cutting's ending in a 0.9 m parapet), with no slope or wall run shorter than 10 m (a short wall
grows into the slopes beside it, then a short slope is walled) and a wing where the two meet. On
flat ground the ground plane and its cover leave a cutting's floor and slopes open (the water's
stencil, TASK-488), and no tree stands in them. Tunnel
tracks are not pickable in 3D unless See below ground is on.

TASK-127 draws articulated red/white S-Bahn and blue/grey main-line cars in grade-local 2D
layers and two instanced 3D batches. Train poses use snapshot/simulation time only; paused
trains request no frames. Bridges occlude lower trains; tunnels hide train bodies (3D reveals
them with See below ground). Rail hides tracks and trains together. Picking exposes train
kind, route ends, station stops and next stop/exit. Trains and trams have separate service
counts. Their passage affects road traffic through the crossing controller in section 8.

TASK-138 adds narrower teal articulated tram bodies to the same 2D layers and 3D batches,
with identical picking, occlusion and Rail-layer visibility. Both scenes use authoritative
`snapshot.rail.trains` when supplied; the pure combined timetable is the standalone fallback.
The inspector reads that same authoritative snapshot, identifies synthetic tram service,
names its direction, served stops, next stop and stopped/running status. It does not replace
a held controller pose with a raw timetable sample.

TASK-332 draws 3D trains as models (drawing only: the sim, timetable and car poses are
unchanged; 2D keeps TASK-127's bodies). `render3d/train-variants.ts` holds one record per kind of
rolling stock (profile, width, height, floor, nose, windows, doors, bogie and pantograph designs,
car types with their bogie, pantograph, roof-housing and door positions and livery, and the
formation) and `trainVariantFor(route, rail, drivingSide)`: `tram` routes take the low-floor tram;
otherwise the rail kind covering most of the route's length decides (`light_rail` the DLR-style
metro, `subway` the London tube train in a left-hand-traffic city and the New York subway train
elsewhere). TASK-333 draws the remaining routes in left-hand-traffic cities as Elizabeth-line
EMUs, including through-running `mainline` routes. In right-hand-traffic cities, `mainline`
takes the DB Intercity and `sbahn` takes the ET 423-like S-Bahn.
`render3d/train-kit.ts` builds every record into three instanced geometries per variant, shared
by all its cars and created only for variants a route uses: the body (the profile extruded, both
cab noses lofted from it, end walls, inset bellows, couplers and optional buffers), the gear (three bogie, two pantograph and two
roof-housing slots) and the far box. Body vertices carry an anchor (rear end, middle, front end)
and a part, so the vertex shader draws a car at its own length without stretching its noses and
hides the parts a car does not show; gear slots move to each car's positions. Windows, doors,
livery bands, windscreens, lamps and destination displays are painted by the body shader in the
car's metres, with TASK-163's night glow (cabins, head lamps at the train's front, tail lamps at
its rear, the lead cab's display). Formations count from the route's forward end, so a make-up
keeps its order when a terminal train reverses; a unit's last car is turned round, so its cab
faces out, and a car's front faces the direction of travel or away from it accordingly. Cars
coupled without bellows show a coupler reaching the middle of the sim's gap (limited to 0.6 m by
default), and a coupled cab reaches up to 0.2 m into the gap. Each car
is drawn near (the model) from 60 px along its length and far (the box) below 48 px, chosen per
car every rendered frame; a car behind the camera is far. Picking raycasts an undrawn box per
shown car, the same at both levels; the tunnel rule and selection colour are TASK-132's and
TASK-127's.

TASK-333 adds the DLR's coupled two-section units with shared joint bogies and collector shoes,
the Elizabeth-line EMU with two pantographs and gangways between its cars, and the DB push-pull
Intercity with a 19 m locomotive, 24.8 m coach bodies on the 25 m pose pitch, and a control car
at the opposite end. The locomotive sits towards its coach end, so the buffers meet across a
1 m body gap. A plain Intercity coach end without bellows shows a closed gangway door. Fixed-length
bodies shorten with poses clipped at the extract edge, and pick boxes follow the drawn bodies.
The models use operator colours without logos or names.

The London tube train draws 2.6 m wide cars with an elliptical roof, two single and two double
red doors per side, a white and blue body, flat red cab ends and current-rail shoes. The New York
subway train uses the 75 ft (22.9 m) R46/R68 as a reference, with four double doors per side,
a fluted stainless-steel skirt, a muted upper band and flat ends with storm doors. Both fill
the existing car spans (21.8 m at a 22.5 m pitch), leaving the pose's 0.7 m between bodies for
the couplers and dark gangway or storm doors. Door spacing and window pitch are fixed in metres.

TASK-136 draws crossing equipment from shared `render/level-crossings.ts` positions and
dimensions. Every railway road approach has a striped gate, St Andrew's cross, warning
lights and stop marking. Explicit bell tags add a bell housing. Both views read the
simulation snapshot in compiled facility order. Gates stand upright when open and during
advance warning. Lamps alternate on simulation time during protection, and gates lie
across the road while closed. Pausing freezes the displayed state.

At a tram crossing the road approach indicates when drivers must stop. The white signal
facing the track is horizontal while the tram must wait. Its vertical aspect requires
the simulation to have closed the road and cleared the crossing for rail. Rail block
reservations still govern the individual service. The Rail layer controls equipment
visibility in both views. The 2D detail threshold is 2 px/m. Mapped railway crossings
expose twin railheads over the road, 0.085 m above grade in 3D, with the bed clipped
below the road.

TASK-134 hangs overhead lines over wired track (section 4), computed once per rail graph by
`catenary(compiled, roadGrades, nodeGrades)` in `network/catenary.ts` (cached like the heights;
display only: no simulation, timetable, routing or height change). Wired sections are chained
through their continuations per grade (open, tunnel, covered), layer and system (railway or
tram); open chains are walked longest first and, wherever a chain's supports lie further apart
than its spacing (60 m straight, 50 m on curves under 1 500 m radius, 40 m under 500 m; the
tightest of the tracks a support would span; a quarter more between supports already placed by
tracks alongside), the chain first hangs from an existing support whose cross member crosses it
there (a portal's mast moving out past it if it may), else gets a new support. A support's
cross line runs square to the mean direction of the tracks it spans: every wired open track of
its system within 30 degrees and 2.5 m of rail level that crosses it, chained outward while each
next track lies within 25 m of the last. Three or more tracks take a portal with a mast on each
side (up to 15 m beyond the 3 m offset) and masts in its widest clear gaps every 60 m; one or two
take one mast with an arm (trams: a 2.2 m side pole, a centre pole between two tracks, or a pole
up to 12 m out beyond the road); bridge masts stand on the deck 2.3 m off the track. Masts keep
2.2 m from railway and 1.4 m from tram centrelines at their level, 6 m from level-crossing nodes,
5 m from frogs (where two branches leaving a switch within 30 degrees are 1.5 m apart), 2 m from
platforms, and off road and junction surfaces at or above them; a support moves up to 10 m along
its track to find such spots, first also keeping its drops off frogs, crossings and roads, or is
skipped. Tracks it spans get a drop unless one of theirs lies within 40% of the spacing. Mapped
masts are placed first as they stand (the nearest wired open track within 8 m; a second mapped
mast across the same tracks makes a portal) or listed with a reason. Tunnel and covered chains
carry the wire on fixings every 50 m, without masts. The contact wire hangs 5.5 m above the rail
and the messenger 1.2 m above it, straight between drops (track-following every 10 m where a
chord leaves the track by over 0.3 m), the messenger sagging 0.8 m over a 60 m span in 3D. 2D draws masts as 0.7 m squares and portals and arms as thin lines from 1.5 px/m and the
contact wire as a 1 px hairline from 3 px/m, per grade above the trains, never tunnel wire. 3D
draws masts and the beams and arms as two instanced box meshes, and both wires and the hangers
at each drop as line segments, open and tunnel (shown only with See below ground) apart: four
draw calls; supports show from 1.5 px/m and wires from 3 px/m at the camera's target, as in 2D. The
Overhead lines layer, under Rail and disabled while Rail is off, hides them in both views.

TASK-133 dresses stations (places with `station`, their rail platforms and entrances) in both
views from one pure placement, `render/station-furniture.ts`. It is display-only: no schema,
simulation, routing, demand, walk or timetable change, and the Rail layer hides it with the
tracks. A polygon platform gets a centreline and half widths from slices across its principal
axis (a mapped platform edge is the 2 m strip the rail layer draws, too narrow for anything).
Every item is an oriented box whose centre, corners and side midpoints lie inside the polygon
and at least 0.6 m from its edge, or it is dropped. Name boards (station name, 4.4 m) stand on
the centreline at both ends and every 40 m or so. Shelters are canopy bays of at most 12 m where
a mapped `building=roof` or `train_station` overlaps the centreline for 3 m or more (the 3D
view already draws that roof, so it adds only posts); without one a 10 m shelter stands near the
middle. A platform's `covered`, `shelter`, `bench` and `bin` tags are not in `City`, so they are
not read. Benches and bins come every 25 m, jittered and put on a side by a generator seeded
from the platform id. One display per platform stands near its middle, clear of boards and
canopies. It shows the next three departures from `platformDepartures` (a read-only helper in
`network/trains.ts`) at the simulation time: line kind, compass direction of travel (the
timetable names no destinations) and minutes, "now" while the train stands. An entrance sign
(a train seen from the front, no operator mark, with the station name) stands at
each entrance node, facing away from the station. 2D draws symbols from 1.5 px/m, benches and bins from 4,
and text from 6 to 12 px/m, only for the at most 24 labels nearest the view centre. 3D batches
posts, roofs, benches and bins as instanced meshes, boards and entrance signs as one instanced
mesh per station name with a cached canvas texture, and each display as a mesh whose canvas
repaints, when it is in view, at most once per 30 simulated seconds.

TASK-137 draws tram stops (`City.rail.tramStops`) in both views from one pure placement,
`render/tram-stops.ts`, display-only like station furniture and hidden with the Rail layer. The
island is the mapped platform's shape (a line draws 2 m wide, as the rail layer does) or the
generated ring, with a curb edge and a tactile strip 0.4 m wide, ribbed every 0.6 m, along the
kerb facing the track. Items are oriented boxes at least 0.25 m inside the island: a shelter of 8 m
(12 m where `covered=yes`; none where `shelter=no`) at the island's middle on its back side, away
from the track, narrowed to leave 0.9 m to walk; a name board at both ends; and one display of
1.2 m near the shelter showing the name and the lines. A thin box across the track at each halt
marks where trams stop. 2D draws the island from 1.5 px/m, the marking from 3, the strip and
furniture from 4, and the name above the lines on the island's clear back half from 12, at most
12 labels. 3D raises the island 0.25 m (kerb sides a shade darker), lays the strip and marking
(0.145 m on a bed, 0.075 m in the street) in the same vertex-coloured mesh, and instances posts,
canopies, a translucent back wall, and one panel mesh per board name or display text with cached
canvas textures. Mapped islands are the rail layer's platforms and pickable as such, and the
platform inspector names the stop, its lines and tagged amenities; generated islands are not
pickable.


TASK-451 draws the bus stops of the operations plan in both views from one pure placement,
`render/bus-stops.ts`, in the default-on Bus stops layer (listed where a city has a plan). A sign
stands 0.6 m outside the road at the kerb where a bus's front stands, on the left where traffic
drives on the left, beyond a lay-by or a kerb parking strip. A shelter (`shelter: true` only) of
3.4 by 1.4 m stands 3.2 m behind it. A lay-by is an outline beside the road, 2.75 m deep over its
length from 1.5 m ahead of the sign, with 4 m of taper at each end. 2D shows signs from 1 px/m, 13
px wide or 1 m, and shelters and bays from 2 px/m; 3D instances posts, plates across the traffic and
shelters, with the bays in one vertex-coloured mesh. A click on a sign (8 px in 2D, 10 px in 3D), a
shelter or a bay selects the stop, and the inspector shows its name, direction, street, bay, room,
shelter and lines. Unused stops are drawn, and picked, only in the Places and access debug view
and the Transit tool (TASK-456); the inspector gives the reason. A city without a plan draws as before.

TASK-453 draws the ways of the bus lines that are on in 2D (`render/bus-lines.ts`, the default-off Bus
lines layer, turned on by a generation): each direction from its first to its last stop along the
kerb lane, 3 px wide or 1.2 m, over the map, under the labels. Lines on one street lie side by side
towards the kerb, in the order of the plan. The Bus lines panel has the seed, the lines with their
ends, length, stops and headways, the bus's assumed figures and, after a generation, the hubs without
a line and the ways dropped by reason. 3D has no lines yet, and lines are generated in 2D, as edits
are made.

TASK-111/112: the default-on Pedestrians layer (shown for person demand or test pedestrians) draws
walkers as dots at least 2.4 px across in their grade's group above vehicles in 2D (warmer
while waiting at a kerb), and as instanced upright capsules in 3D at ground plus 5 m per grade
and the 0.14 m curb. Both kerb ends of each signalised crossing get a small walk light, green
while `walkGreenS` is positive: rounded squares among the signal heads in 2D (the Signals
toggle and zoom fade apply), heads on 2.4 m posts in 3D. Walkers are pickable in both views; the
walker inspector shows places, state, waits and route length, and 2D draws the selected
walker's route. Walker frames follow the snapshot rule of TASK-115: each new snapshot while
playing requests a frame. The demand sheet lists the test pedestrians (from, to, per hour) with
add, remove and rate edits; they are scenario inputs, so the run waits for a restart, and
Undo/Redo step through them and city edits in one order. The signal inspector lists each
phase's walk groups (derived or set by hand, with Derive to clear), toggles them from checkboxes
or the schematic's crossing lines, and adds an exclusive pedestrian phase.
`window.cityflows.setWalkers` sets the source and restarts (test mode). TASK-170: the signal
inspector switches a program's demand split and actuation. While the draft splits by demand and
has the loaded program's phases, the timeline, the cycle and the phase green fields show the
loaded run's split (`signalTiming`); editing a green (drag, arrow keys or the field) overrides it:
the phases keep the greens shown and the split turns off. Walk lights follow `walk` in the
snapshot while a run reports signals, and `walkGreenS` before.

TASK-112 opens a person's view when their walker is selected or their occupant line is clicked
in the vehicle inspector. It shows home/work, agenda times, current leg/state, parked car and
each started trip's leg times and distances. Vehicles without persons show no occupant.
The demand sheet adds door-to-door and whole-walk counts, mean access/egress walks, grouped
fallbacks and the existing crossing/vehicle-delay counts. Person walkers use the same 2D dots
and 3D capsules as test walkers, with the same picking and snapshot update path.

TASK-103 adds a default-on “Parked cars” layer in both views, independent of stall paint and
facility occupancy labels. TASK-118 draws in-lot travel and strip manoeuvres in the existing
moving-vehicle layer. A nonnegative snapshot `poseLane` identifies a parking pose: both views
use its supplied position/heading without projecting or extrapolating it along a road.
`lane` is the off-lane sentinel while a car is inside a lot or has cleared a strip lane;
`poseLane` supplies only the grade/layer reference. Parked sprites leave when departure starts
and appear only after the pull-in ends. Snapshot changes invalidate frames under TASK-115.
Parked class shapes are instanced at compiled space poses,
slightly dimmed, destination-tinted, and pickable (including initial stock without a trip).
Bands draw beside carriageways, with bay ticks only on mapped strips. Derived curbs and
generated lamp positions move to the band's outside edge. The road inspector exposes each
physical side's layout, capacity, access and mapped/inferred origin with undo.

TASK-110 adds independent default-on Sidewalks and Footways layers. Both renderers consume
`render/walk-geometry.ts`: pale paving outside the curb, thinner mapped paths, clipped against
same-grade asphalt and building footprints, with steps hatched. Boolean fragments below
0.005 m² are discarded before triangulation. Existing crossing markings remain unchanged.
Access links and shared living-street links are graph-only. The 2D geometry shares each grade's
static texture cache. In 3D paving follows terrain folds at 0.14 m curb height; steps and bridge
paths interpolate their endpoint grades. Visibility toggles do not rebuild geometry or alter
the city, and roads retain the strongest tone.

`src/render` draws a `CompiledCity` and the latest `VehicleSnapshot` with PixiJS 8:

- TASK-107: `render/street.ts` derives lamps, access-entry signs and broken curb paths once per
  city for both views. Imported lamps retain source positions and tagged heights/mounts.
  Generated lamps use 30 m residential/service or 40 m arterial spacing, 0.5 m outside the
  outer edge. Wide roads share a reference-station grid across both verges, with a half-spacing
  offset even on paired directed roads. No generation on motorway,
  trunk, ramp or negative-grade roads; none within 25 m of an imported lamp, 8 m of a placed tree,
  near junctions/crossings/connectors, or inside road surfaces, buildings or water. Tree input
  excludes lamp points without changing TASK-106's placement. One curb-side access sign marks
  each entering road with changed class access/zone, deduplicated across lanes/classes;
  internal zone roads and open exits have none. Shapes and label textures are drawn in code.
  2D furniture appears above its road grade at street zoom (1.5 px/m), hidden at overview.
  Imported lamp points within 2.5 m of an edge inherit that road height; other points stand on terrain. 3D lamps and signs are
  instanced, with generated lamp bases and signs following their road height; ground-level outer curbs are 0.2 m wide and 0.12 m high, broken at crossings,
  6 m driveway openings and same-grade junction surfaces, following road/terrain heights.
  Overpasses do not cut ground curbs below them. The 3D strips
  simplify both final edge profiles within 1 cm in plan and 1 mm vertically, retaining every gap endpoint. No sidewalks.
  Bus-only lanes receive vector `BUS` glyphs at the start and every 50 m from shared
  `marking-geometry.ts`; the 3D adapter retains 0.025 m paint clearance. Street lights, Signs
  and 3D Curbs default on; BUS uses the Lane markings switch. Counts and placement timings
  are exposed on the map canvas in test mode. Neither canonical network nor compile changes.

- TASK-163: scene lighting is view-only state. `render/lighting.ts` turns `{ mode, exposure, season }`
  (`day`, `evening`, `night` or `clock`; exposure 0.5 to 1.5; `summer`, `equinox` or `winter`, TASK-184)
  and the simulation clock into one
  `SceneLight` for both views: sun direction, colour and intensity, whether it casts shadows,
  hemisphere sky and ground colours, background, an `ambient` factor (light on a flat surface
  relative to Day, per linear channel), the artificial-light level and the share of windows
  lit. Day reproduces TASK-162's lights exactly (ambient 1, no artificial light). "Follow
  clock" puts the sun where it is over Munich (48.14° N) at the chosen season's solstice or
  equinox (sunrise and sunset about 05:25 and 21:30 in Summer, 06:40 and 18:50 in Spring/autumn,
  08:00 and 16:20 in Winter; the sun 65°, 43° and 19° high at noon), blends Day, Evening and
  Night by sun elevation and moves once per simulated minute. The UI keeps the setting in its
  own store (`ui/lighting-store.ts`), per viewer in `localStorage` (`cityflows.lighting`,
  parsed and clamped on read, Day and Spring/autumn when missing, broken or blocked; a value
  stored before seasons loads with Spring/autumn), never in the project; it
  cannot change simulation, project or render-geometry hashes. The Shadows layer also turns
  the 3D sun's shadows on and off. Colours are never changed, only lit: 3D lit materials take
  the lights; unlit materials (rail paint, wires, sign faces, pedestrians) are multiplied by
  `ambient`; light sources (signal lamps, illuminated station boards and screens, overlays)
  are flagged `userData.lit` and keep their colour. After dark 3D adds instanced additive
  decals and sprites, no real lights: a pool on the road and a halo at each lamp head (lamp
  heads emissive), pools along railway platforms (about every 12 m) and at tram shelters,
  halos on signal heads, level-crossing lamps brighter. Facade windows light up in the
  building shader by cell, from a 24-bit seed hashed from the building's outer ring
  (`windowLit`; context buildings have no id), blending to their average glow far off.
  Vehicles paint head- and tail-lamps in their shader and draw headlight beams as a second
  instanced mesh sharing the bodies' instance matrices; train cars light their side windows.
  Each effect is a shader define, so Day runs the unchanged programs. 2D draws a night layer
  over the map and under overlays: the map is tinted by `ambient` (TASK-186: as the map
  container's tint and the clear colour, the same result as a multiply pass, without the pass;
  an additive lift above exposure 1), additive lamp and platform glows, vehicle light sprites
  (grades under a deck in their own masked container, the rest sharing one) and bright copies
  of the signal heads. Both canvases publish the resolved mode as `data-lighting`.

- TASK-166: the appearance is view-only state as well. `ui/appearance-store.ts` keeps
  `{ appearance, matchLighting }` (`system`, `light` or `dark`; System by default, following the
  OS's `prefers-color-scheme` live) per viewer in `localStorage` (`cityflows.appearance`, parsed
  on read, the default when missing, broken or blocked), never in the project. `resolveAppearance`
  gives two answers: whether the window is dark (the chosen appearance, or Match lighting while the
  street lamps are on, i.e. Evening, Night or the clock after dusk) and whether the map takes its
  dark variant (the chosen appearance only, so a lighting change never rebuilds the map). The
  window sets `data-appearance` on the root element and every colour it draws is a token in
  `ui/app.css` with a dark set under `:root[data-appearance='dark']`. The map's dark variant is a
  second palette in `render/style.ts` (2D, labels included) and `render3d` (3D): a near-black
  canvas, dark land use and place tints mixed from the dark ground, shaded sidewalks; roads,
  markings, rail, vehicles and street furniture keep their real colours, and the lighting presets
  light or darken whichever palette is active. It cannot change simulation, project or
  render-geometry hashes; switching it in 3D rebuilds the scene.

- TASK-108: `render/marking-geometry.ts` owns world-metre paint shapes (role-coloured
  polylines with widths and dash metadata, and filled polygons). Road clipping, dash phase,
  approach controls and arrows, continuation seams/tapers, junction guides and crossing
  polygons moved out of the 2D layers; 2D and 3D consume the same shapes. Dash footprints
  are expanded before either renderer draws them. `render/style.ts` holds a `de`/`us`/`uk` theme table, selected per project through
  `City.markingTheme` (or its geography default). The `de` theme remains unchanged: warm white in every role, 0.12 m urban and 0.15 m motorway/trunk lane
  lines, 0.30 m broad edge/channel lines, 3/6 m and 6/12 m lane dash/gap patterns, and
  1.5/1.5 m junction guides. Theme polygons supply straight, left, right, combined and
  diagonal lane-ending arrows; approach glyphs are 5 m long, 7.5 m at 70 km/h and above.
  Existing lane/turn eligibility and stop-relative placement rules remain. Longer glyphs
  clamp behind crossings; their tails clip at the start of a very short approach.
  Ramp gores use existing corner pieces and actual facing lane edges, excluding full
  lane and movement footprints. Owner-authorized renderer-only pavement fills the neutral
  gap at continuation splits/merges that have no compiled junction surface; both views
  share it, and it changes no compiled surface, lane or movement. Raised-nose
  fillets are excluded. Channel borders and 0.5 m chevron bands (2 m urban, 4 m highway
  spacing) are clipped as filled footprints, with apexes against traffic. Taper paint is
  limited to the taper's station range and excludes centrelines, replacing TASK-071's
  two taper chevrons; lanes tapering at both ends retain both painted tapers. The 3D adapter triangulates
  paint with per-role vertex colours. Added gore pavement and paint interpolate the two
  branch-edge heights together on one tessellated surface; paint is clipped to those
  triangles and uses their interpolation, retaining its 0.025 m clearance on ramps.
  Flat paint strips need no height subdivision. Movement paths remain beneath junction
  fills in both views; approach arrows remain above.
  The adapter samples road/node elevations only through
  `render3d/heights.ts`; no compiled geometry or network behaviour changes.
- TASK-114: both views receive the selected theme through shared paint geometry. US paint
  has double solid yellow opposing centre lines (passing permission is not inferred), 3/9 m
  white lane dashes, white outer edges and yellow left edges on divided roads and ramps.
  UK paint has white centre lines (6/3 m warning lines on primary/secondary/trunk, 3/6 m
  otherwise), 2/4 m white lane dashes and double dashed give-way bars.
  Each theme supplies arrow polygons, guide widths/dashes and gore stripe dimensions;
  UK approach arrows are elongated to 6 m (9 m on fast roads). Edge strokes follow compiled
  tapered lane boundaries; close opposing carriageways share centre paint rather than kerb
  lines. Crossings retain their layout.
  Style switches redraw both views even when compiled identity/version stays unchanged;
  the animation loop and simulation remain unchanged.
- TASK-169: each mouth zone (section 8, keep clear) of 3 m or more draws a keep-clear marking
  on its lane, in the shared paint shapes (`keepClearMarkings`, hatch role): the `de` theme a
  box with a 0.12 m border and 0.3 m diagonal stripes every 1.5 m, the `us` and `uk` themes
  KEEP CLEAR in stencil letters across the lane, KEEP nearer the driver. Crosswalk zones draw
  nothing of their own: their stripes are the marking. TASK-432: none on a lot's own drive (both
  ends `lotInterior`); a facility's mouth on both carriageways of one street (within 10 m) paints
  its `us`/`uk` legend once, on the carriageway nearer the facility; the `de` box keeps both.
- TASK-432: no access sign on a road leaving a `lotInterior` node that only service roads reach
  (the lot's aisles and drive): the lot is signed where it meets the street.
- TASK-117: access signs resolve in compiled road order, merging entries with the same street
  group, effective class access and entry rules when they stand within 15 m of each other (the
  far end of a long restricted street keeps its own sign). A later sign advances in 0.5 m steps along its
  own kerb, from the existing 4 m station to at most 12 m (or the edge end). Conservative
  world-metre disc and label rectangles cover all three themes, keeping posts fixed on theme
  switches; posts also keep 1.5 m separation. Unresolved pairs stay at the limit and are counted
  with road indices alongside before/after overlaps, moved and merged counts. Lamps and curbs
  retain their placement. German signs retain their drawing; US uses R5-1 DO NOT ENTER or white
  LOCAL TRAFFIC ONLY / DELIVERIES ONLY / PRIVATE ROAD plates. UK uses diagram 616 or diagram
  619 with Except for access / Except for loading / Private road plates. Both views redraw
  signs through the existing marking-style invalidation path. UK edge colour is chosen by
  road and side: yellow only on the nearside of urban residential/tertiary/secondary/primary
  streets (imported unclassified/living streets use residential); offside/median edges and
  motorway/trunk/ramp edges are white. `edgeLineColor` is the shared TASK-103 merge hook for
  omitting no-waiting paint beside parking strips. German and US paint retain their bytes.
- TASK-100: one generated texture atlas contains class shapes: rounded car, short-bonnet van,
  cab-and-box truck and long rounded bus. Street zoom uses each class's length and width;
  overview uses compact dots. Optional Layers setting "Colour vehicles by class" defaults
  off; it uses a muted four-colour palette in both views and leaves destination colouring
  as the default. 3D instances use class footprints and heights 1.5/2.2/3.5/3.2 m in class
  index order. Class-sized selection and existing picking work for all four. The inspector
  shows class and purpose under the vehicle heading. Presentation changes never alter physics.

- TASK-096: optional Surroundings draws above tiles and below every grade group. Muted
  land use, water, green, parking and building fills (courtyard holes, hairline building edges)
  and rail/tram/waterway lines are static and never pickable. Rail cross ties appear at detail
  zoom. Surroundings sits first in the lowest grade's terrain, under every road surface.
  Overview shares that terrain's power-of-two texture cache and 2048 px cap, avoiding an
  extra map-sized textured quad. Geometry builds once per setCity; visibility toggles refresh
  the shared texture without rebuilding geometry. LayerVisibility.context
  defaults true; the Layers control appears only for cities with context. Tiles and context
  can both be visible. The canvas contextFeatures dataset reports the visible feature count.
- Layers, bottom to top: tile backdrop (Gate 2, optional), surroundings, road surfaces, lane markings and
  movement arrows (legal movements only), node areas, places and connectors, signal heads
  colored by current state, vehicles (ParticleContainer, rounded rectangles colored by state,
  dots below a zoom threshold), selection and route overlays, road heat coloring.
- Camera: pan and zoom at the pointer, world units meters, y-south so no flip is needed.
- Picking: `laneSpatial` for roads and lanes, nearest snapshot vehicle within a pixel radius,
  place polygons by point-in-polygon.
- Static geometry is rebuilt when `compiled.version` or the selected marking style changes.
- TASK-061: node areas draw `CNode.outline` (road-end edges and curb arcs) instead of the
  polygon through the lane-edge corners plus a disc; through nodes (setback 0) draw nothing,
  the road runs through. Movement surfaces, stop lines, give-way triangles, arrows and
  crossings follow the compiled geometry, so they move with the setbacks.
- TASK-063: the order along an approach is stop line at the trimmed lane end (where an
  ungranted car stops, `minGapM` behind it), then the pedestrian crossing, then the junction.
  The crossing is drawn in the junction mouth: 0.5 to 3.0 m past the trimmed end across the
  road end's full width, inside the outline, or omitted where the setback leaves less than
  3.5 m. Node areas draw above lane markings, so markings inside a gore are covered.
- TASK-072 (replaces the crossing placement above): the crossing is on the road, not in the
  junction. The stop line is at `stopM`; the crossing spans `stopM + 0.25` to `lengthM - 0.25`
  across the road's full width; the junction surface begins at the lane end. The crossing on
  the exit side of a signalized junction lies on the exit road's first 0.25 to 2.75 m. Same
  serving rule as before (a signalized approach with a served movement).
- TASK-091 (B50, B52; replaces the serving rule above). Crossings are decorative: no simulation
  effect, `stopM` keeps TASK-072's rule. Arms: a node's road ends, where ends within 20 degrees of
  each other that share a corridor or run in opposite directions form one arm. Default: a road end at a node of three or more arms, or at a
  signalized node, has a crossing unless the road is a motorway or a ramp (the importer's
  `_link` class, which also covers slip lanes), every arm of the node is one (a motorway merge or
  diverge), or the road belongs to a roundabout ring (a closed chain of one-way roads, each
  continuing into the next within 30 degrees). TASK-104: a lot's `parking_aisle` road has no
  default crossing and an arm of aisles alone does not count, so a lot entry adds none to its
  street. `Road.crossings` overrides the default per road
  end; only explicit edits are stored, a value equal to the default clears the entry, and old
  files load unchanged. Place (TASK-094 for signalized approaches): the near edge lies 1 m beyond
  the farthest point where a curb return of the node meets a road edge of the arm, measured
  along each road, and no stripe comes within 1 m of a curb return. At a signalized approach
  that can get green the crossing stays there (no move-out), keeping the stop line close to the
  junction; signal heads are drawn just behind the stop line. Elsewhere TASK-089's move-out (up to
  6 m, all stripes together) clears the node's and the road's far node's outline; lanes shorter
  than the near edge plus 9.75 m carry no stripes. Dividers and centre lines end, and turn
  arrows stay, 0.5 m behind a crossing (on a signalized approach the stop position, before the
  crossing, still ends them).
  The node inspector lists the arms with a "Crossing" checkbox each (disabled, with the reason,
  where no stripe fits).
- TASK-386 (TASK-215's M3 and M5): a trunk road end has no default crossing unless a mapped
  crossing way leads its arm (within 12 m of the cut, as TASK-217's paint reads it); generated
  walk links already left trunk arms out. Where the crossings of one arm step by more than
  0.25 m along it (across an end's lanes or between its ends), the arm's crossings are redrawn as
  one band square to the arm's axis (the mean outward direction of its ends), its near edge 0.25 m
  beyond the farthest lane cut and 1 m beyond the farthest curb return along the axis, unless that
  leaves an end fewer stripes; an arm centred on a mapped crossing node (TASK-265) or at a node
  without an outline (TASK-348) keeps its placement. Each lane then has its own span (the stop
  position, the walk link's line through `crossingCentres` and the street strips follow it).
  TASK-215's doubled-crossing rule is not taken (owner, 2026-11-28).
- TASK-437: at a signalized node, arms that only enter it, each crossed, all within 30 degrees of
  each other and their lane blocks overlapping, take one band, square to the mean of their
  directions, at the place TASK-386's rule gives for all their ends together and running across
  that overlap (the outline's gore); their stop lines follow it. Defaults, paint and walk links
  stay per arm.
- TASK-257 (owner-approved field): a crossing walk link's optional `marking` is its paint as OSM
  maps it, read by the importer (`crossingMarking`) from the way's tags, else from its nearest
  crossing node along the way that has them (per link, so a way over a divided road can be
  unmarked on one carriageway and a zebra on the other), and for TASK-239's node crossings from
  the node: `crossing:markings` first (`no` none; `lines`, `dashes`, `dots` lines; `yes`,
  `zebra`, `ladder` zebra), then `crossing_ref=zebra` or `crossing=zebra|marked|uncontrolled`
  zebra, `crossing=unmarked|no|informal` none, `crossing=traffic_signals` lines (a signalised
  crossing's two lines). Absent (no tag says, and every older file) paints as before. Paint
  only: an unmarked link paints nothing where it crosses a road, and a road end whose arm only
  unmarked mapped crossings lead paints nothing unless an edit turned it on; a lines link and an
  end whose painted mapped crossings are all lines draw the two broken lines; a road end at a
  signalized node keeps them whatever OSM marks (its walk lights stand there); otherwise
  TASK-217's rule (broken lines near a signal, a zebra elsewhere). The walk graph, crossing
  controls, spans, stop lines and the simulation do not read it.
- TASK-275 (owner-approved fields): a walk link's optional `covered` and `handrail`, read by the
  importer from its way (`walkCovered`, `walkHandrail`). `covered`: `covered=yes|roof|canopy|
  arcade|colonnade` or `bridge=covered`, stored only when true. `handrail`: the sides with a
  handrail, left and right in the link's direction: `handrail=yes|both` left and right,
  `left|right|center` that one, `no` none, then `handrail:left|right|center=yes|no` adds or
  removes its side; once any of these says something, an unnamed side has none (`[]`). Absent
  (no tag says, and every older file) draws as before. 3D only (`render3d/footbridges.ts`): on a
  footbridge (TASK-262) a side the tag does not name has no railing; a named side keeps the
  open-edge rule, and on stairs runs the whole flight (also beside a wall); ends keep the rule; a
  stair flight at grade carries its named handrails; `center` draws a rail along the line. A
  covered way, raised or at grade (layer 0, both nodes at grade), gets a light canopy 3 m over its
  paving (pieces of at most 2 m) on posts along its sides wherever nothing stands over it: no
  footbridge roof (TASK-262's canopy), no building taller than the paving, no road, junction,
  walk or platform surface more than 1 m above it, no track on a bridge within 2.2 m; at grade the
  paving under buildings and roofs is not drawn. The walk graph and the simulation do not read
  them.
- TASK-091 (B46): a centre line (a two-way street's, or the solid median edge of TASK-089) ends
  at the junction mouth: it is clipped out of both its nodes' outlines, also where an outline
  reaches back over the approach (TASK-079's stretch drawn above the junction now applies to
  dividers only); a piece shorter than a dash (2.7 m) is not drawn.
- TASK-071: at a continuation node no stop line, crossing or junction surface is drawn; lane
  dividers continue through it, the dividers beside a tapering lane converge or diverge with
  it, and a dropped lane carries two merge chevrons inside its taper.
- TASK-074: a road's lane markings stop where its surface enters another road's surface or
  its node's outline, so no divider is drawn on a neighbouring road.
- TASK-075 (junction guide markings). At a node that is not signalized, has an outline, and
  has a major road (two opposing groups of through movements whose priority is higher than
  every other movement's, or one through group on a one-way major road), dashed guide lines
  cross the junction along the major road, drawn above node areas: the dividers between
  adjacent through movements of one direction (midway between their paths), the centre line
  between the two directions (midway between the innermost through movements, where they are
  within 30 degrees of each other), and the edge line across a side road's mouth (along the
  outer edge of the outermost through movement). Short dashes (1.5 m, gap 1.5 m), the
  divider width. A node without a major road (all-way stop, equal-priority crossing) and a
  signalized node get none; turns get none.
- TASK-077: a car's sprite alpha is the snapshot's `fade`.
- TASK-079 (markings at the junction, B33 to B35). Dividers and centre lines run up to the
  lane's `stopM` on every approach (the TASK-074 clip removes only what lies inside another
  road's surface beyond the stop line, never a stretch of the road's own approach). Turn
  arrows are drawn once per lane, centred 6 to 9 m before `stopM`, only on approaches where
  the lanes of the road differ in the turns they allow, never at a node whose only other
  movements are u-turns or service-road turns, and never on a lane shorter than 12 m. Every
  marking keeps its offset through curves: a marking is built from the road centerline at
  its offset with arc-length resampling (at most 1 m spacing, joins by angle bisector), so
  its distance to the lane polyline stays within 0.05 m except at tapers.
  As merged: markings use `parallelOffset` (`src/geo/polyline.ts`) with mitred joins on both
  sides, so the two directions' centre lines coincide, rather than 1 m resampling; the stretch
  of an approach under its own node outline (82 Munich lanes, where the outline reaches back
  over the lane) is drawn above the junction surface with its arrows and stop line; and no
  arrow is drawn where it would lie on a road running the other way (coincident one-way
  carriageways from the importer, such as Marsstraße `r:368`/`r:480`, the owner's X marks).
  The TASK-074 marking-length measure counts dividers and centre lines only (`lineOutsideM`),
  since arrows are now drawn on far fewer lanes.
- TASK-063: roads and junction surfaces share one asphalt colour by default. A Layers entry
  "Road classes" (off by default) turns on the per-class tones of `roadStyle`; then a
  junction takes the tone of its incident road with the highest `classRank`. Presentation
  only, like every Layers entry.
- `Scene.setCity(compiled, city)` also takes the canonical `City`, because place shapes are not
  in the compiled model. Grade groups draw from lowest to highest, by the compiled grades
  (TASK-175), with roads in compiled index order inside each grade.
  TASK-097 (owner revision): the default-on "Shadows" layer affects non-ground streets only.
  Raised grades use 5 m per grade and cast a south-east shadow at 0.6 m per metre above the
  next lower grade. Three unioned fills (16%, 7%, 4%, the latter two offset another 0.75 m
  and 1.5 m) soften the edge without a blur filter or dark seams between surfaces. At a
  ground endpoint the whole offset, including the penumbra, tapers to zero over the
  final 20 m from the road's surface cut. Raised shadow graphics sit first in their terrain;
  0.35 m parapets sit above it, clipped away from junction mouths and same-grade surfaces.
  Negative-grade terrain uses 55% opacity and 3 m dashed edges with 3 m gaps. Static effects
  share the terrain's overview cache. Lower streets receive an inset shadow on their own
  north-west edge: their surface minus its south-east-shifted copy, using 5 m depth per
  negative grade and the same penumbra and portal taper. These shadows draw above the
  lower surfaces, clipped inside them. Ground streets cast no shadows. A spatial index
  limits 35% signal ghosts to covered heads above all decks. Heads share original graphics
  contexts and live tints; vehicle ghosts share
  whole animated particle arrays unmasked to avoid per-car coverage work. The Signals toggle
  also hides signal ghosts. Disabling Shadows removes the added graphics and ghosts and
  restores tunnel opacity, preserving the original rendering and picking.
  `Scene.setRouteOverlay({ lanes, movements } | null)` takes compiled indices; the UI maps a
  `Route` to it (the lanes of `targetLanes` and the route's movements).
- The renderer owns a structural copy of the `VehicleSnapshot` layout in `src/render/types.ts`
  so it does not depend on `src/sim`; the sim's type must stay assignable to it.
- Layer visibility is presentation-only. Heat uses cached road shapes and a single teal ramp;
  queue dots count cars below 0.5 m/s within 50 m of a lane end, appearing for two or more cars.
  Disconnected lane highlights use `disconnected_component` diagnostic refs.
- Comparison road usage is one additional Layers entry. A sibling of the heat layer draws
  variant-minus-baseline unique vehicle counts in warm brown (up) and teal (down), below
  vehicles. It includes baseline geometry for removed roads; unchanged roads have no tint.

The optional viewer-only **3D view** (`src/render3d`, TASK-098) dynamically loads
three.js and MapControls into a separate chunk. It reads the same compiled city and running
snapshot as 2D; editing remains in 2D. Shared grade resolution and vehicle poses live in
`src/render/grades.ts` and `vehicle-pose.ts`. Grade g is 5g metres above the flat ground;
`heightAt` interpolates the full compiled surface's station span with a monotone cubic
Hermite profile, retaining smoothstep easing where the endpoint slopes are zero.
Node heights remain fixed; at a simple, uncontrolled one-to-one road
continuation, a PCHIP weighted harmonic tangent matches the adjoining slopes. Junctions,
branches, flats and reversals retain level endpoints. A road grade above or below both end
heights retains its level bridge/tunnel core and end transitions capped at 60 m. For
approaches, this inferred geometry replaces the original 60 m/half-road easing and its
premature flat plateaus; no surveyed elevations are claimed.
Surfaces, marking strips, signal poles and pitched instances share this
height rule; movements use their node's height and retain the through slope where applicable.
Raised decks have 0.8 m slabs and piers every 30 m. The 3D camera starts at the 2D centre and
hands its ground target and scale back on
return; the hidden 2D scene stops drawing while 3D is active. Vehicle raycasting opens the existing
inspector, with the same eight-pixel picking tolerance as 2D; playback stays live and a
ground-opacity toggle reveals tunnels. TASK-175: after vehicles, walkers, parking and rail, a
click picks a lane: each centreline is projected at its compiled surface height (every 5 m on a
ramp) and hit within half its projected width (at least 3 px), the highest grade winning where
lanes overlap on screen, as in 2D; lanes below ground only with See below ground. Pedestrian stripes reuse the 2D crossing polygons.
Signal heads face the approaching lane and hang at 5.5 m from 6 m curbside cantilevers.
A ground-mesh adapter reuses the 2D tile loader, projection, cache, retry and URL settings;
the Basemap layer also works in 3D and follows the ground-opacity toggle. Surface normals
are shared across ramp triangles for smooth lighting. Phase B reads `City.context`:
flat-roof buildings use `heightM`, else `levels * 3 m`, else 10 m, with courtyard holes
and inner walls. Extrusions share one coloured mesh; ground areas and rail/tram/waterway
strips share another, using the 2D palette and line widths. Ground context sits at -0.025 m,
above tiles and below places/roads; overlapping areas draw in the 2D category order without
writing depth against one another. Flat context stays in the transparent render queue even at
full opacity so it draws after basemap tiles. The existing Surroundings layer controls both meshes;
Buildings (default on, in 3D) independently hides extrusions. Toggles do not rebuild geometry.
Flat context follows the below-ground opacity, while buildings retain their shadows.
TASK-109: Building details defaults on, appears in Layers while Buildings is shown in 3D,
and switches between two prebuilt batches. Off uses the original boxes and colours. Detailed
walls use tagged colour, then a material palette, then the existing tone varied by a stable
footprint hash. Tagged colours mix 28% into the neutral palette so roads stay prominent.
Roofs use tagged colour/material, then muted tile or flat grey. Facade window
bands use wall-distance and height attributes in the shared Lambert shader: one band per
tagged level, otherwise approximately 3 m levels. They fade between 150 and 600 m from the
camera and do not appear on roofs, canopies, garages, sheds, or tall unlevelled industrial walls.
`render3d/roofs.ts` clips planar roof patches to the exact footprint. Gabled, hipped,
half-hipped, pyramidal, skillion, mansard and gambrel roofs require a footprint/minimum
oriented rectangle area ratio of at least 0.85. The ridge follows its long side unless
orientation is across or a downhill direction is supplied. Roof height uses tagged metres,
then roof levels times 3 m, otherwise 35-degree pitch capped at 8 m and half the total height;
explicit values cap at total height minus minimum clearance. Walls end at total height minus roof height, with
boundary infill up to the roof. Untagged roofs stay flat; courtyard, irregular and curved
roof fallbacks stay flat and report their reasons. Courtyard holes remain open. Canopies
have a 0.2 m roof slab above their tagged clearance (3 m default), reserving its thickness
below the eaves, with no facade or gable-end infill.
The scene exposes context build time, plain/detailed building triangles and roof/fallback
counts alongside the existing frame measures for the geometry-shot harness.
The shadow normal offset scales with one world-space shadow texel (minimum 0.05 m) to keep
broad roofs free of self-shadow stripes.
TASK-106: `src/render/vegetation.ts` is the shared pure placement module. Seeded per-source
streams produce OSM node/row trees, street trees and Poisson-disc woodland/scrub/park fills.
Tree rows use 8 m or tagged spacing. Eligible residential/tertiary/secondary/primary road
edges get trees 2.5 m outside the compiled surface, every 12 m with ±2 m station jitter;
inward sides of a corridor pair are omitted. Full canopy circles exclude road surfaces,
junction outlines and 15 m node buffers, crossing stripes, connector buffers (carriageway
width + 4 m), buildings, water areas/lines, rail/tram strips, parking, pitches and playgrounds.
Street trees additionally keep 8 m from imported node/row trees. Forest/wood, scrub and park
sampling targets one tree per 40, 60 and 300 m², respectively, with minimum separation
0.7 times the square root of that area per tree. Holes and canopy margins are preserved;
obstacles can reduce achieved density in small/narrow polygons. Grass/meadow/grassland
remain open. OSM dimensions win; defaults are 8–14 m tall, 3–4.5 m street crowns or 4–6 m
woodland crowns; scrub is 3–6 m tall with 3–4 m crowns. Explicit OSM nodes are uncapped;
all derived row, street and area trees share a 60,000 limit, with counts/cap status exposed.

2D draws three soft green canopy tones above surroundings and below roads, in the same
base overview texture. 3D batches each trunk and round/conical crown into one coloured instance (four near-tree draw calls); beyond 1200 m
camera distance these become low-detail crown blobs. Trees use Lambert lighting without casting or sampling shadow maps.
Every instance reads its base through the `groundAt` callback in `render3d/vegetation.ts`
(default `groundHeight`, 0 m); the 3D scene passes TASK-105's `groundAt`, rebuilt when Terrain
toggles.
Trees and Street trees are independent default-on Layers switches, shown only when placement
produces their content. Neither changes saved data or rebuilds geometry when toggled.
Procedural 64×64 repeatable, faint grain textures tint grass, meadow, forest floor, pavement
and asphalt with the existing palette. 2D context uses repeating world-space fills; 3D ground
uses one five-slot grain atlas in one ordered mesh, and roads receive world-space asphalt UVs.
Test-mode scene attributes expose counts, cap, placement and 2D rebuild milliseconds;
`cityflows:render` and `cityflows:render3d` measures support the on/off frame comparisons.

TASK-105 terrain is presentation-only. `createTerrain` decodes once and exposes edge-clamped
bilinear `groundAt(x, y)`. Ground roads add sampled terrain to the existing grade profile;
decks and tunnels add the linear baseline between their surface ends, with ramps blending
from sampled ground as the existing grade profile reaches the deck. Ground-road surfaces,
crossings, markings (TASK-108's shapes, draped over the grid on ground roads and junctions;
gore paint keeps its pavement heights), signals and vehicle positions share the elevation/crossfall rule.
The mesh starts with one fixed diagonal per 10 m grid cell. Coplanar ground cells merge after
checking every corner against the grid's exact quantized plane. Folds and shared edge vertices
remain split to avoid cracks. Flat asphalt is unioned inside each triangle, avoiding redundant
strip seams. Ground surroundings split this same mesh at class
boundaries, with vertex colours, courtyard holes and line widths; buildings remain geometry.
Ground-level paint is split at grid triangles rather than at redundant half-metre stations;
straight level decks and level junctions retain only segment endpoints. Ramps retain their
finer grade-profile sampling.
The opaque backdrop replaces the fallback ground when basemap is off, and a second mesh
omits background regions to reveal tiles when basemap is on. Both meshes are disposed with the city. Basemap
tiles drape with matching UVs. Buildings retain their original extrusion height and stand
at the lowest sampled ground under
their footprint. Displayed ground is cut to that foundation inside the footprint, preserving
courtyards, so elevation samples affected by roofs cannot protrude through the extrusion.
Water stays level at its outline's lowest elevation, with the ground and
overlapping ground fills cut away beneath it, preserving islands. TASK-109 closes each
excavated footprint in the ground itself: its floor plus vertical banks along every outer
and inner ring. Bank tops split at terrain cell boundaries and fixed diagonals to meet the
exact rendered surface. Banks survive the coloured-ground overlay, basemap and
Buildings/Building details/Surroundings visibility switches. Raised/tunnel junctions
retain level deck heights; ground junctions follow the terrain. Basemap meshes collapse
the edge-clamped exterior into broad strips rather than tessellating outside the grid.
Only asphalt above ground enters the terrain view's shadow pass. The draped backdrop uses
one opaque pass, or one transparent pass with basemap/below-ground visibility. With no
vehicles, an unchanged camera and layer visibility reuse the
static shadow map; camera changes, layer changes and vehicles refresh it. The visible scene renders on demand (TASK-115).
Camera targets follow
the ground. Terrain off rebuilds the original flat geometry and removes the 2D hillshade;
cities without terrain follow the same path as before. `LayerVisibility.terrain` defaults
on and its control appears only when the city has terrain. The 2D hillshade uses north-west
light at 45 degrees, low opacity, below surroundings in the shared overview texture cache.
3D editing remains out of scope.

TASK-115: each view coalesces visible changes with one scene-owned invalidation flag,
consumed at most once per animation frame. Zoom-dependent marking/sign opacity is applied
before drawing, including after geometry rebuilds; render hooks never leave opacity for a
following frame. Pixi's automatic ticker rendering is disabled;
its scene explicitly renders after camera/resize, city, selection, overlay, layer or snapshot
changes. Vehicles redraw on every playing frame or while their extrapolation age changes,
then settle when paused. The UI does not reapply heat/queues for an unchanged simulation snapshot. The 3D
scene follows the same rule, with MapControls change events keeping damping live, and
setters invalidating layer, signal, selection, terrain and shadow changes. Hidden 2D draws
nothing; returning to it invalidates once. Tile reconciliation runs after view changes,
loads/retries and during fades, and stops after settling. Vegetation detail and caches
refresh in the same frame as their triggering camera/layer changes.

In test mode only, `window.cityflowsRenderContinuously = true` overrides the idle guard
in both views so `cityflows:render` / `cityflows:render3d` keep measuring actual frame cost.
T16, T44, V106 and geometry shots opt in while measuring. The switch is ignored in production.
Test canvases expose `data-frames` (actual draws) and 2D `data-active` (visible view);
V115 proves paused Munich draws zero frames over two seconds in either view.

`src/ui` is the React app with one Zustand store. Layout follows the brief:

```
| Scenario name   Undo Redo   Open Save Export   Play Pause Step Speed   [synthetic traffic] |
| Toolbox | Map                                              | Inspector (selection-driven) |
| Select  |                                                   | Street: lanes, direction,    |
| Road    |                                                   |   speed, turn toggles        |
| Place   |                                                   | Node: control, signal phases |
|         |                                                   | Place: profile, connectors   |
|         |                                                   | Vehicle: route, reason       |
| 07:45  x5 (achieved x4.8)   driving 312  queued 18  done 1 204  failed 0   validation (2) |
```

Gate 1 edit flows through the inspector: lane count, speed limit, street direction, turn
allow/ban toggles at a node, signal phase durations. Every committed change shows the
"restart to apply" state on the run bar.

TASK-104 draws each lot surface once, independently of display surroundings. The shared
compiled bay corners draw three thin warm-white edges, open toward the aisle. The 2D
paint fades at overview zoom; 3D paint is split and draped over the terrain triangles like
other ground paint. The default-on “Parking stalls” layer controls paint in both views,
leaving the lot surface visible. No parked vehicles or parking simulation are introduced.
TASK-432 draws an aisle that ends at a mapped portal, on a street it is not joined to, up to that
street's drawn kerb (`render/lot-mouths.ts`, part of the `paintedCity` view 2D and 3D share): its
pavement and lines stop there and a flush strip replaces the dead end's cap. Compiled geometry,
picking of lanes and vehicle poses are unchanged.

TASK-174: riders on platforms are drawn and picked with the walkers (waiting in the walkers'
waiting colour); picking one opens the person inspector, whose current leg names the stop waited
at or ridden to. The train inspector shows a run's riders against its places and
lists them as links to the person inspector, whose journey shows wait legs at their stop and ride
legs with the line and the stop where the rider gets off. The Chart section's mode shares add
transit (system purple) to the caption, the counts and the hourly bars, the mean wait, riders left
by a full vehicle, those who gave up, with buses those set down short of their stop, and a table of
riders per line (residents boarded, TASK-128's riders off and on,
the most aboard of the places).

TASK-305: where the city has an airport, the toolbox adds the Airside tool (key 6), whose
sidebar options choose what a click adds: a stand of the chosen kind (ref one above the largest
numeric ref), a taxiway or taxilane drawn point by point (snapping to airside nodes within 12 px
and to taxiway, taxilane and runway centrelines within their half width or 10 px; Enter or a
double click ends), or a holding position on a taxiway. In 2D the Select tool picks a holding
position (8 px) and a taxiway or taxilane under the pointer, before a place's tint; a selected
stand or hold shows a handle that drags it (a hold snaps along the taxiways), a selected taxiway
its line. The stand inspector sets the stand's ref, kind and code limit ("By rule (C)", a code,
or none) and deletes it; the taxiway inspector its name, kind, width (blank: the code's) and code
limit, splits it at the clicked point and deletes it; the holding position inspector its name and
the runway it protects. Delete removes the selected stand, taxiway or hold. The flight board's
Runways section adds a "Runway table": the tailwind limit, each configuration's arrival and
departure ends, the time-of-day periods preferring a configuration or closing the runways, and a
reset to the default table.

TASK-456: the Transit tool (key 7) edits the operations plan; `ui/tools/transit-plan.ts` is its pure
part. Its Line mode draws a bus line by clicking stops, with the way between them as the compile
routes it (red where there is none, and then the line is refused); Enter or a double click adds it,
there and back over the facing stops if asked, with the plan's first bus type or an assumed one. The
sidebar lists the same stops, so a line is drawn by keyboard too. Its Stop mode adds a stop at the
kerb lane under the pointer, clear of the road's ends and crossings (refused with the reason
otherwise), moves one that is dragged and crosses out unused ones; its Depot mode takes a place
first, then a road. The line inspector sets the name, colour, vehicle type (and its figures), depot
and stops, shows the line's ways on the map, the buses it needs and the compile's warnings, and edits
the windows on a day chart of 00:00 to 30:00 whose edges drag or move by arrow key in quarters of an
hour; trips are shown only. A changed direction keeps its binding way between the stops that stay. The stop
inspector sets name, bay, room and shelter. The Bus lines section (TASK-453) lists the
lines, which open their inspector, and the unused stops with their reason. A generated line says that it is one until it is
edited. The application does not turn the bus service on.

## 12. Project format and migrations

Lives in `src/project`. A project is a ZIP with extension `.cityflows` (fflate), or a single
JSON document for small worlds and tests.

```
manifest.json     { format: 'cityflows', schemaVersion: 1, appVersion, projectId, name, savedAt,
                    files: { 'city.json': sha256, ... }, licenses: string[], attribution: string | null }
city.json         City                      authoritative canonical snapshot
population.json   Person[]                  optional; absent = regenerate from the scenario config
scenarios.json    Scenario[]                at least one
history.json      { historyVersion: 1, entries: HistoryEntry[] }   optional, droppable
view.json         { camera, layers, selection }                    optional
baseline.json     { city: City, scenario: Scenario, population?: Person[] } optional
```

- TASK-129: `Person.householdId` is optional in saved files. `openProject` gives a population
  (and a baseline population) saved without it the households a regenerated population would
  have, from the first scenario's (or the baseline's) demand seed. Schema version remains 1.
- Single JSON: `{ manifest, city, population?, scenarios, history?, view?, baseline? }`. Each member's
  hash is computed over its compact JSON serialization, which is embedded verbatim, so the
  same manifest verifies both forms. `manifest.schemaVersion` is the city's schema version at
  save time; `openProject` passes `city.json` to `migrateCity` and ignores archive members
  outside the layout.
- TASK-105 terrain is embedded in `city.json`, including baseline cities, and shares its
  integrity hash. The manifest attribution combines the map and terrain sources. ZIP and
  JSON preserve the grid verbatim; no terrain file or migration is required.
- TASK-450: the operations plan is part of `city.json`; `schemaVersion` stays 3, as for rail and
  airport. Projects without one open without one, and versions 1 and 2 pass it through. A build
  older than TASK-450 strips the plan when it opens a project, so a project saved there has lost
  it; the release note says so.
- TASK-042 adds optional `baseline` to single JSON and optional `baseline.json` to the ZIP
  manifest's hashed members. Both validate the saved city, scenario and optional population;
  omitting them preserves existing project behavior. Schema version remains 1. Baseline is
  separate from current `city.json`; restore history uses the normal history format with
  optional patch metadata described in section 6.
- `openProject(bytes)` verifies hashes, validates every file with Zod, runs
  `migrateCity(json)` keyed on `schemaVersion`, and returns a structured error naming the file
  and the first validation path on failure. Adding a schema version requires a fixture saved in
  the old version and a migration test.
- TASK-431: a project whose city the compiler rejects only for its connectors (`connector_invalid`,
  `parking_invalid`: lanes laid out shorter than when it was saved) loads with those past a lane's
  end moved to the end, and a lot's mapped portal to the station beside its mouth, each with a
  `connector_moved` warning (`src/project/fit-connectors.ts`, at the session's first compile). Other
  errors still refuse the project. A saved baseline is fitted on its own, when restored or compared.
- Traffic cells, phase 4 (docs/decisions/2026-12-17-traffic-cells.md): a bundled sharded place
  may carry a cell plan beside its core and tiles, `cells/index.json.gz` (`src/network/cell-archive.ts`,
  written by `bench/bundled-cities.ts --cells <id>`). It is not a project member and not in the
  manifest: it names the `city.json` hash it was made for (`openProject`'s `manifest` option reports
  it), and the app uses it only where that matches. It holds the plan (phase 0's cell per node at 25
  lane-km, the junction units, each road's first lane and each node's first movement in the whole
  compile, each cell's rings of halo), each cell's box and the road-level graph
  (`routing/graph.ts` `roadLevelGraph`: ends, length, free-flow time, lanes, saturation flow, road
  edges with their cheapest movement penalty). JSON with -0, infinities and NaN as `{ $n }`,
  `Float64Array` and `Int32Array` as `{ $f64 }` and `{ $i32 }`, maps as `{ $map }`; `format` is 2.
  With it the page compiles the city a cell at a time in workers (`src/ui/cell-worker.ts`: a
  cell's nodes and a halo of road rings, whole junction units, compiled as a city of their own, its
  own nodes, roads, lanes and movements renumbered to the whole city's), the cells round the view
  first, and joins them (`joinCells`, then the global steps). Each worker takes a run of cells by
  number and only the part of the city they read (`cellShare`: their halos' nodes, the roads
  between them, the walk links near each halo, the junction groups and lots; `cellContext`'s `at`
  places it in the whole), as `encodeJson` writes it (read back by `JSON.parse` where nothing was
  tagged), and posts each cell's network by structured clone with its nodes' `nodeExtras`. The writer refuses a plan unless the cells joined
  deep-equal the whole compile. `compile` is `compileNetwork` (the lane network: local but for the
  halo) then `finishCompile` (zones, corridor surfaces, parking, places, transit, rail, airside,
  walk: global). `finishCompile` is `startFinish` (zones, places, groups, signals, stop lines and
  the rail, which read none of the parking steps; the stop lines read the lots' aisles alone,
  `lotAisles`) then `endFinish` (parking, airside, transit, walk); its `parked` argument takes
  parking worked out apart in place of its own (`ParkedWork`: lots' bays by id, `placeStalls` on
  whole `lotGroups`; roadside layouts by id, `stripLayout`; lots' circulations, `compileLotPaths`'
  `GivenCirculation`). After the cells the page's workers work out that parking
  (`src/network/cell-parking.ts`): each the facilities round its cells, on its cells and those it
  takes from the others over a channel between the two, joined by the whole city's numbering with
  gaps (a read in a gap throws, and the facility is left to the page), with the grade profiles the
  page packs for them; the page runs `startFinish` meanwhile. The result equals the whole compile.
- Traffic cells, phase 4: a sharded place's `manifest.shards.base` (optional; archives written
  before it have none) names one more member, `tiles/base.json`, a tile document (`indices`,
  `features`, `parking`) with what the compile reads of the tiles' content: the waterway lines (a
  rail bridge's clearance) and every car park's shape and lot's exclusions; the 2 km tiles keep the
  other context features and the roadside facilities' exclusions. `city.json` and its hash do not
  change. `openProject`'s `later` option opens such a place with the core and the base alone (the
  features the base holds, in their order; a roadside facility without its exclusions) and hands
  over the reading of the tiles, which puts their content in the opened city in place, as the
  schema reads it (`joinLater`): the city is then the one opened with every member at once. The
  app reads the tiles while the roads compile, in a worker that fetches and unzips them
  (`src/ui/tile-reader.ts`). Opening in 2D, it waits for them before the roads
  stage ends; a large place opening in 3D goes on to its walk graph, trips and engine without them
  (none of these reads what they bring), its `preview` marked `tilesPending` until they are in,
  neither view built of it before, and its session set once they are in.
- Traffic cells, Track 4: a place opened with a walk detail compiles its walk graph in a worker
  (`src/ui/walk-worker.ts`, started as the open starts so its script is in when the roads are
  compiled). `src/network/walk-wire.ts` `walkInput` posts what `compileWalk` reads, from the source
  city the compile's deferred step reads (`deferredWalkSource`): of the compiled city its nodes,
  roads, lanes, places, connectors, groups and detail with fields the walk does not read left out,
  the movements as whether each is ever green, the lots' aisles and entries, the strips without
  polygons, the index maps of nodes, roads, places, connectors and parking, the lane index's buffer
  and the nodes' `nodeExtras`; of the source city its nodes, walk, airport and country whole and
  named fields of its roads, places and parking (no context, rail or transit). The lines with most
  points travel packed in one transferred buffer, each line once. The crossing placements and
  styles the compile worked out before it simplified the junction outlines go with it
  (`crossings.ts` `crossingCacheOf`, `adoptCrossingCache`): the walk graph reads them. The worker
  posts the graph with its links' lines packed; the page fills the compiled city's empty graph with
  it and the signals' walk phases (`compile.ts` `adoptWalk`). The graph equals the page's
  (`tests/network/walk-wire.test.ts`; the region checked in node, note section 18). Meanwhile the
  page schedules the trips and, its `preview` marked `walkPending`, the map places the trees and
  street furniture (`placeDetails`, which reads no walk graph; the 3D build takes them from its
  cache). A place without a walk detail compiles its walk graph on the page as before.
- Traffic cells, Track 4: an edit runs in a worker where the page's heap has room for it. The editor's
  `apply`, `undo` and `redo` are step generators; `applyWith`, `undoWith` and `redoWith` hand
  the command's patch (`dispatch`) and the compile to an `EditorWork`, and `onChange` reports each
  new city as the patch it took. The session's edit worker (`src/ui/edit-worker.ts`,
  `edit-wire.ts`, page side `edit-client.ts`) holds a copy of the editor's city, sent in pieces
  (`chunks.ts`: arrays and records cut into runs of 1000, the page yielding every 30 ms) and then
  followed patch by patch. It answers `patch` with `dispatch` on the copy; for `compile` it applies
  the patch to the copy and compiles. The compiled city goes back in pieces, with the nodes'
  `nodeExtras`, the lane index's buffer, the signal programs (`signalProgramsOf`) and the crossing
  cache (`crossingCacheOf`), which the page restores for its own candidate city. Each facility's
  `source` is the page's own object. The engine's view of the city (`simView`) goes straight from
  the edit worker to the engine worker over a `MessageChannel` (`editPort`). The page then asks
  for the patch by key (`patchFrom`); the engine worker answers requests after it in order, once
  that city is in, and keeps only the latest city it was sent. While the edit runs the store is busy
  (`editInWorker`): the map keeps drawing and pulling snapshots, and a walk detail move under way
  is dropped. The 2D map is then drawn again a slice a frame. The result equals the page's
  (`src/ui/edit-wire.test.ts`, `src/ui/store.test.ts`). In Chrome a page and its workers share one
  JS heap (`jsHeapSizeLimit`, 3,760 MB), and a renderer that runs out dies whole; the session starts
  its edit worker only while the page uses under half of it (`edit-client.ts` `editWorkerFits`), and
  only where the heap can be read. Otherwise, the region included (3.3 to 3.7 GB), edits run on the
  page as before.
- Round-trip test (T14): save, open in a fresh process, compare city and scenario hashes, run
  N steps on both and compare `stateHash()`.
- Exports (Gate 4): GeoJSON of roads and places (lossy, documented), CSV trip list, CSV of
  per-road metrics. All exports carry seed, engine version, schema version and the synthetic
  traffic notice.
- TASK-043 CSVs (trips, road metrics, trajectories) begin with a `#` provenance comment,
  followed by their header row; provenance also includes the fixed time step. Times are
  simulation seconds, distances meters, speeds m/s. The export menu adds provenance to
  the existing GeoJSON output and names files with the project name and scenario ID.

## 13. OSM import

TASK-461 (GC-1): generated cities go through this importer unchanged. `src/citygen` (imports
`geo` only) turns options `{ pattern, seed, blocks }` into OSM XML; `importers/generated.ts`
`importGenerated(options)` imports it with `generatedImportOptions()` (the plan's own bounds,
no terrain) and relabels the result (section 4, `GeoSource.kind` `generated`). The generator
uses exact or correctly rounded operations only (`+ - * /`, `sqrt`, rounding, bit operations;
ESLint rule on `src/citygen`), turns no angle (directions are unit vectors normalised by `sqrt`)
and writes coordinates as integers of 1e-7 degrees with the importer's metres per degree at
54.5 N 6.5 E written out, so the same options give the same bytes on every engine. Ids are
sequential (lattice junctions first); names are a word of a 60-word invented list (plain a to z)
and a class part. The exact `City` repeats within one V8 version (Node processes, Chromium in
any locale); across V8 versions (Node 24 against Chromium 156 to 159) the projection's and
fillets' `log`, `tan`, `sin`, `cos` and `atan2` differ in the last bits, so the `City` agrees at
0.1 mm (`roundedCityJson`) and not bit for bit.

The organic grid (first pattern): a lattice of 150 m blocks displaced by a smooth field (a sum of
polynomial bumps `(1 - r²/R²)²`, 40 to 80 m each) and a jitter of up to 8 m per junction, each
link drawn through its points at a third and two thirds. Every fourth lattice line is an
arterial (`secondary`, 2+2 lanes, 50 km/h) that runs 250 m past the plan, across the bounds (60
m outside the outermost junctions), so the importer makes its gateways; the line between two
arterials is a collector (`tertiary`, 1+1, 50 km/h); the rest are local streets
(`residential`, 1+1, 30 km/h). TASK-462 (owner, 2026-12-01): collectors run past the plan too,
and the outermost lattice lines are a closed rim street where the local streets end. A quarter of the eligible interior local links are left out (T
junctions); the two local streets beside one collector are one-way in opposite directions, in
each direction; one collector crossing is a roundabout (`junction=roundabout`, radius 20 m,
counter-clockwise). Crossings of two collectors or arterials carry `highway=traffic_signals`;
their approaches have two lanes with `turn:lanes` `left|through;right` (a collector widens to
2+1 on the link before the signal). Every two-lane approach elsewhere has `turn:lanes` from the
junction's arms. A street ending at or crossing a higher one gives way (`highway=give_way`), or
stops before an arterial on half the junctions (`highway=stop`), the sign 12 m before the
junction on the link. Every way states `lanes`, `lanes:forward`/`backward` or `oneway`,
`maxspeed` and `sidewalk=both`, so nothing is inferred. Limits checked on the plan: no street
between junctions under 45 m, no two arms of a junction under 60 degrees apart, every street
inside the bounds and every arterial across them; a draw that misses one is redrawn (up to eight
attempts). Blocks range from 4 to 28 a side (each lattice line has its own name).

TASK-463 (GC-3): bus stops (`src/citygen/transit.ts`, generator version 2). Arterials only (the
plan's only streets with two lanes a side; a stop on one lane would block it): a pair of
`highway=bus_stop` poles (`public_transport=platform`, `bus=yes`, the name of the cross street at
the link's higher-class end) 9 m either side of the middle of a link's straight piece between its
bend points, on links of at least 90 m (45 m or more from either junction), at least 300 m along
the arterial after the previous pair (300 to 500 m on 150 m blocks). The poles are free nodes; the
importer's reader (`ImportOptions.busStops`) puts one on each direction's kerb lane whichever side
the city drives on, and makes one stop place of each pair. `generatedImportOptions()` does not set
`busStops`; the generated city carries the poles in its XML until a caller turns the reader on.
Phase 2: where a city is made (the New-city worker, `bench/gc-gates.ts`, `bench/gc-probe.ts`),
`ui/new-city/city.ts` `makeGeneratedCity` imports with `busStops: true`, labels, and applies
`transit/generate.ts` `generate(city, seed)` unchanged, seeded from the city seed (`src/transit`
reads the importer, so `importGenerated` cannot call it). An info diagnostic `no_bus_lines` gives
`generate`'s reason when there is no line. The plan's lines only: buses run with the engine's
`busService`, off in the app. At 6 blocks a side or fewer (about 1 km²) every line is `too_short`.

TASK-462 (GC-2, generator version 3): land use, written into the same XML (`generateStreets` writes `planCity`:
`citygen/land-use.ts`, `buildings.ts`), so that people, jobs and parking come out of the unchanged
importer. Options gain `density` (80, 150 or 250 residents a hectare of the area inside the rim
street; 150 where absent); jobs are 0.5 a resident. Blocks are the bounded faces of the plan's
streets (the roundabout's island and faces under 3,000 m² excepted). The lot line lies inside
each centreline by half the carriageway, the parking bay, the sidewalk and a margin: 12 m
arterial, 10.5 collector, 8 local, 9.5 ring; outlines stand 1 m further in. Each block takes one
zone: offices nearest the centre (15, 17 or 21% of the blocks by density), shops on arterials next
out (8%), industry on arterials farthest out (7%), schools (3%) and parks (5%) drawn among blocks
with a simple lot line, homes the rest. Outlines (rectangles, an L at each convex corner, gaps by
zone; a second row behind a 14 m yard at 250) are laid along the lot line and each is checked
against its block's street segments at their clearance and 1.5 m from every outline placed, so a
courtyard stays open. Every outline writes `building` (`apartments`, `office`, `retail`,
`industrial`, `school`), `building:levels` and `roof:shape=flat`. Shops and industry have one
level, schools three; residential levels are solved so that footprint times levels over 45 m²
equals the target, office levels so that the jobs (35 m² each, after shops at 45 and industry at
80) equal half of it: integers by error diffusion with a draw of up to one level, at most 25.
A shop block has one `amenity=parking` lot (`parking=surface`, `access=customers`) on the middle
third of a local street or collector, never an arterial: a `highway=service` road from a node put
on the street (the importer splits the street there) to the lot's edge, and one `parking_aisle`
on to its far side. Parks are `leisure=park`, schools `amenity=school` areas on the lot line; they
make no trip, as in every imported city. No `landuse` area is written (the place tints show the
zones; a 3D landuse area over a place tint z-fights). Local streets get the importer's inferred
kerb bays, arterials and collectors none. The importer's one place a block and use, entrances,
hidden garages, walk network, crossings at signals and gateways are unchanged; `bench/gc-probe.ts
--places` reads them against the target (`placesReading`, `outlineClearance`). Outlines stand at
least 4 m behind TASK-463's bus stop poles (13 m against 9 m from an arterial's centreline).

TASK-466 (GC-6): generated airports, written as OSM tags (`src/citygen/airport.ts`), so that the
unchanged airport importer derives their codes as it does for real airports. The generator states
each code through what the importer reads: `width` on the runway (45 m; read as code F) and every
taxi way (23 m for E, 15 m for C), E stand noses 11.5 m from the terminal and E stands 80 m apart,
C stands 50 m apart (at least two), and one or two remote E stands 80 m on, no gate. One runway, a parallel taxiway 180 m off with four exits and
a runway hold on each 100 m from the centreline, a connector, an apron taxiway (E stands) and a
taxilane (C stands), lead-ins (`parking_position`), gates, apron, terminal, aerodrome, and a one-way
forecourt loop. The option `airport: { runwayM, stands }` (organic pattern only) puts it south of
the street square: the aerodrome boundary 200 m south of every street point, its access point
straight south of the arterial nearest the middle, whose southern run past the plan becomes the
access road (1+1, `tertiary`) to the forecourt; no other street runs south past the plan; the
bounds grow to hold the airport, and runs past the plan east and west go on due east or west past
the wider bounds. Airport ways have plan class `airport`, outside the street checks and blocks. A
city without `airport` gives the same XML as before (generator version unchanged).

TASK-126's queryVersion 8 requests active rail/light_rail/subway/narrow_gauge/tram ways,
railway/public-transport platforms (including multipolygons), station and entrance nodes and
stop areas independently of display surroundings. Rail import runs after existing ID allocation,
clips to the metric bbox, breaks at missing nodes, and splits at shared/tagged railway nodes.
Platform polygons reuse the existing multipolygon assembler. Platforms serve same-grade,
mode-compatible tracks within 5 m of their boundary. A mapped stop area's explicit station
membership wins; otherwise rail platforms match the same normalized station name within 500 m.
Bus/tram platforms do not inherit a rail station by proximity/name alone. Tram tracks then take
their form (section 4) from their tags and the import's compiled road surfaces.

TASK-137 groups tram stops last, after the junction groups have their ids (`osm/tram-stops.ts`).
Stop positions are `railway=tram_stop`, or `public_transport=stop_position` / `railway=stop` with
`tram=yes`; a `public_transport=station` node names a stop and is no halting position, even on the
line. A mapped platform is any rail platform with `tram=yes` (read from the tags, since the rail
layer's `mode` lets `bus=yes` win), or a `railway=platform` that no railway claimed beside a tram
track. It serves the tram tracks within 2.5 m of its edge and takes the stop positions of its name
that lie on those tracks, the nearest platform first; a platform with no stop position is a stop
too. Stop positions left without a platform join the nearest same-name stop within 80 m (a marker
or station node), or make a stop of their own: an island 2.5 m wide and 30 m long is laid beside
the track from 1.4 m off its axis, on the side of a platform node or marker if one is near, else
the side with more room. Two such stop positions of one name on tracks 4.8 to 12 m apart share a
centre island between them. An island is clipped clear of every same-grade road surface and
junction outline and of other tram beds; under 8 m² is no island (`osm_tram_stop_no_island`, an
info). Stop positions outside the area, or over 25 m from a tram track, are left out and listed in
`osm_tram_stop_skipped` infos by node. The Overpass query is unchanged: it fetches the stop
positions on the ways and the platforms, but no route relations, so `lines` come from
`route_ref` or descriptions unless the data carries tram route relations.
 The bundled extracts
their form (section 4) from their tags and the import's compiled road surfaces. TASK-134's
queryVersion 9 also requests `power=catenary_mast` nodes (section 4). The bundled extracts
append only missing IDs at each original historical snapshot; ATTRIBUTION.txt records queries
and original-file hashes. T62 proves original bytes and lane/movement hashes remain unchanged.


TASK-451 reads bus stops last of all, on the compiled lanes of the finished city
(`osm/bus-stops.ts`, TASK-421), so that no other id moves. `ImportOptions.busStops` turns it on; it
is off but in the builds of the ten bundled cities (`bench/bundled-cities.ts`), whose archives hold
the stops, the bus lines of seed 1 (TASK-453) and the rail lines (TASK-454, section 5.8). Bus poles and platforms
(`highway=bus_stop`, or a platform for buses), by name, stand on the outermost bus lane at the
kerb (lane 0 where traffic drives on the left) of the nearest road within 15 m that takes buses,
has the element on its kerb side and is on the main network; stop positions join the platforms of
their name or stand for both directions of their way. A stop on an inner road of a junction group,
or with the tail of a 12 m bus in one, is kept unused (`junction_group`). A bay is mapped by
`bus_bay` on the way the stop stands at: `left`, `right` and `both` in the way's direction, so on
a two-way street driven on the left `right` belongs to the traffic against the way, and `yes` on a
one-way street; its length is assumed to be 15 m. No diagnostic is added: the plan lists what is
unused. The Overpass query does not ask for bus stops yet.

TASK-103 maps `parking:left|right|both` lane/street_side/on_kerb/half_on_kerb/shoulder
and orientation tags, plus legacy `parking:lane:<side>` layouts. Explicit no/no_parking/
no_stopping/separate suppress inference. Sides follow source-way direction, mirrored onto
each directed carriageway's outside curb. Private access/restriction stays private;
other entries are public. Untagged residential/unclassified streets infer parallel parking
on both physical curbs of two-way streets and the right curb of one-way streets, excluding
ramps, bridges and tunnels. Runs clear junction cuts by 5 m, crossings and their approaches,
connectors by 3 m, and restricted/bus-only curb lanes. Bands intersecting buildings shorten
their runs; nearby footprint exclusions are saved so context-disabled layout edits stay safe.
Inference is saved with provenance.

TASK-119 imports `amenity=parking` way/multipolygon areas tagged `parking=street_side|lane|
layby|on_kerb|half_on_kerb` as mapped roadside strips. It chooses the nearest car-permitted
outside curb within 15 m, with its projected run at least 90% of its depth (allowing near-square
or slightly skewed bays). Subdividing the long boundary does not affect matching. Both travel
directions are considered;
side follows travel direction. The area's centreline projection supplies the clipped run.
`orientation` or `parking:orientation` supplies parallel/diagonal/perpendicular, otherwise
depth up to 3/5.5 m selects parallel/angled, then perpendicular. Numeric capacity wins,
otherwise the existing pitches apply. Private/customers access is retained, otherwise public.
Restricted strips infer one existing non-parking owner within 200 m, preferring an identical
name, then a containing footprint, then the nearest centroid with an ID tie-break. Customers
exclude residential owners. This uses canonical `placeId` and existing simulation admission;
without a nearby eligible place the facility remains unowned. Public strips remain unowned.
The mapped polygon supplies the band and slots; its obsolete parking place is removed while
retaining the legacy ID allocation sequence for unrelated entities. Generated road-tag and
inferred strips lose only intervals covered by mapped strips on the same directed curb.
`separate` still suppresses generation. Unmatched areas reuse the surface-lot importer and
inferred driveway, without adding aisle roads. Incomplete or out-of-bounds areas are diagnosed.
This happens only on import; opening an existing project materializes nothing new.

TASK-102 imports `amenity=parking` with `parking=underground|multi-storey`, and buildings
tagged `parking|garage|garages`, from nodes, ways and multipolygons. Numeric capacity wins;
otherwise footprint area times levels / 25 m² estimates slots (levels capped at 20, inferred
capacity capped at 10000). Guessed/capped values are marked inferred. Amenity parking without
access is public; yes/permissive/designated are public, customers stays customers and other
restricted or unlabelled building garages are private. A garage touching an original place
building footprint serves that place. Garage entrance nodes supply entries; otherwise the
nearest car-permitted lane is snapped with the shared connector logic. Disconnected garages
remain mapped and route feasibility excludes them from a particular trip's choices. Implicit
garages are added after building-demand aggregation. Surface lot and aisle import is deferred.

TASK-124 repairs trapped place, garage and lot portals after the original parking layout is
materialized, preserving the vehicle graph, strip bands, slots and their IDs. The importer
and compile diagnostics share the per-zone departure check in `src/network/parking-egress.ts`.
Replacement arrival/departure portals also have a forward path from that core; out-only
portals need only the departure check. All replacements keep 3 m clear of existing
roadside bay centres. Mapped parking replacements are at most 30 m from the footprint
(including its interior), or from a point facility; no connection is invented beyond that
limit and the original portal remains diagnosed. Inferred place portals use the nearest
compatible lane to the place's point or polygon centre. Private and destination portals
remain when their departure check passes. Mapped aisle roads and junctions never move.

When an existing portal fails departure but is reachable by car from its core, it remains
at the same station as `in` and a separate `out` portal supplies the car exit. Only an
unreachable arrival moves. Implicit garages share their place's split portals. The exit
warnings examine only departure portals; a split pair retains ordinary connector reachability.
Saving generated lot entries records `materializedAisleEntries` in provenance. Their unchanged
endpoints and car-only split exits retain the lot's existing pedestrian door, avoiding new walk
shortcuts solely from saving the entries. Moved arrivals can attach to their new curb.

TASK-110 imports footway, pedestrian, path, steps and living_street ways into `City.walk`,
using `footway=crossing` for the crossing kind, positive metre widths, and the existing OSM
bridge/tunnel/layer rules. Present consecutive vertices become links; missing references break
a run, and geometry clips to the bbox. `foot=no` and `access=no` are omitted. Closed pedestrian
ways retain their boundary links; the graph does not add plaza-interior navigation. A
`footway=crossing` way is kept even when its highway tag describes a shared cycleway.
Entrance nodes are retained, matched first by building provenance, then by touching place
footprint; unmatched doors retain `placeId: null`. Walk IDs are allocated after all vehicle
entities, preserving their IDs. Sidewalk tags (`sidewalk`, `sidewalk:both`, per-side overrides)
are reversed for backward directed roads. The Overpass query (version 6 with
TASK-102's garages and TASK-104's lots) adds a separate pedestrian
ways/entrance clause even with surroundings disabled; its drivable selector is unchanged.

TASK-101 reads access tags per directed road. Precedence for `all` is `access`, `vehicle`,
`motor_vehicle`, `motorcar`; per-class tags override that (`goods` for van when present in
`vehicleClasses`, `hgv` for truck, `psv` then `bus` for bus). A tag's direction suffix
overrides its unsuffixed value. `yes`, `permissive`, `designated` map to `yes`; `no`,
`destination`, `delivery`, `private` retain their meaning; `customers` maps to `private`.
Unknown values map to `yes` and their tag names enter `provenance.inferred`. Private
service roads stay imported. Numeric `maxweight` below 3.5 t closes truck/bus; `maxheight`
below 3 m also closes van when that class is available. Tonnes/metres are default; kg/lbs
and ft are converted. Unparsed limits are inferred, with no fabricated size restriction.

Bus reservations use `bus:lanes` then `psv:lanes` exact directional patterns (`designated`
and `exclusive` reserve a lane, `yes` keeps mixed traffic, `no` excludes buses); unsuffixed
patterns apply only to one-way ways. Unrecognized per-lane values are inferred.
Otherwise `lanes:bus`/`lanes:psv` counts and `busway=lane` reserve curb lanes. Directional
counts win; a total on a two-way way splits ceil/floor forward/backward unless a busway
side locates it. `busway:forward`/`:backward` and physical `:left`/`:right` locate lanes;
unsuffixed `busway=lane` applies in both directions. Counts respect driving side; exact
patterns remain left-to-right in travel direction. Invalid patterns/counts are inferred.
Junction consolidation preserves a short restricted segment whenever its effective access
or lane reservations differ from the roads outside the proposed cluster. A closure or bus
lane between open roads cannot disappear; uniform access zones still simplify normally.
Signal controls are enabled before compiling the geometry used to generate their phases;
after phase generation, a fresh compile supplies the usable graph for connector placement.
Time-conditional rules are outside TASK-101; TASK-107 renders its access signs and bus-lane text.

TASK-104 appends surface lots after the original public-road and place import. Closed
`amenity=parking` polygons with `parking=surface`, or absent parking and absent/no building,
become `lot` facilities. Multipolygon inner rings and intersecting building footprints become
stall exclusions. Numeric capacity wins; otherwise capacity is the generated count. Access
maps absent/yes to public, customers to customers, private to private. One touching place
footprint or matching name supplies `placeId`; ambiguous matches remain null. TASK-119 gives
the parking place with the identical OSM source priority over footprint matches for both lots
and garages, so a mapped car park remains a usable destination. Only clipped
parking-aisle sections inside or touching a lot become service roads, at 10 km/h; driveways
and aisles outside lots remain dropped. Original access restrictions and directional/class
overrides are retained; otherwise-public aisle access is inferred as destination-only under
TASK-101, preventing through shortcuts without changing routing or simulation.
Entries reuse mapped public nodes (including consolidated-node provenance). TASK-103 gives
a lot with no reachable aisle one inferred driveway connector on the nearest permitted car
lane within 30 m of its polygon; no vehicle road is fabricated. A lot without a road that
close is reported (`parking_unreachable`) and left out with the aisles only it owns; its place
stays (TASK-281).
A mapped mouth that would consume an existing place connector remains disconnected with
`parking_entry_unreachable`, preserving the original place and demand. TASK-144 also restores
a real shared OSM node omitted from, or merged out of, the public graph when it remains an
exact canonical vertex on a public, single-lane service road. Its public lane must permit cars;
every incident imported aisle arm must share its grade. Controlled/grouped endpoints, private
spines and smoothed-away vertices remain diagnosed rather than guessed. Road splitting keeps
original public/aisle/place IDs, direction, access and geometry, and preserves downstream turn
rules and crossing overrides at their original ends. The repair runs after walk, rail and
tram-stop import, retaining every pre-existing ID and the complete rail timetable. Affected
connector world positions are projected onto the corresponding split lane (TASK-432: so is a connector
left past the end of a lane whose cut a join moved); the existing lot
entry and car-egress inference refreshes only affected facilities and retains prior portals.
TASK-432: a late join (after the airport import) is also the lot's way out for each aisle
arriving there: such an aisle lane gets an `out` connector at its end, where its portal stood.
Only newly allocated public halves carry the `lotJunction` inference marker. Compilation
keeps ordinary ID order for unmarked roads, then appends marked halves in ID order. Thus
original road/lane dense indices and their seeded road-noise streams survive the repair and
save/open. Legacy cities without marked halves retain their existing compilation order.
T49 contracts these scoped public sections before removing appended aisles, nodes and
facilities and normalizing allocator/provenance counts; unrelated public geometry and legal
endpoint restrictions retain their previous values. Overpass query version 4 appends a separate
parking/aisle clause in both road-only and surroundings queries.

Lives in `src/importers/osm`, runs inside an import worker.

TASK-105: after the unchanged road import, the worker fetches terrain unless
`ImportOptions.terrain` is false (the wizard's "Include terrain", default on).
AWS Terrain Tiles Terrarium PNGs at zoom 15 decode with `fast-png` in workers and Node,
without canvas: `R * 256 + G + B / 256 - 32768` metres. Up to six requests run at once,
with a 20-second timeout per tile. Tiles are cached by z/x/y in the import IndexedDB store.
The bbox plus 100 m is sampled bilinearly to a 10 m local grid, including across tile seams;
stored elevations round to decimetres. Any fetch/decode/cache failure retains the road city
and adds one `terrain_unavailable` warning to the diagnostics step. The Node city-tier entry
attaches committed grids for the two reference extracts without network requests.
`bench/terrain-fetch.ts` produces those grids in `fixtures/terrain/` and prints sizes,
height ranges and fetch times; its tile cache lives in this worktree's `node_modules/.cache`.

1. Parse `.osm` XML with `fast-xml-parser` into nodes, ways, relations.
2. Keep drivable highways: motorway, trunk, primary, secondary, tertiary, unclassified,
   residential, living_street, service (only when `service` is not `parking_aisle` or
   `driveway`), and their `_link` variants as `ramp`.
3. Junction nodes: nodes shared by two or more kept ways, way ends, nodes tagged
   `traffic_signals`, `stop` or `give_way`, and `via` nodes of restriction relations. Split
   ways there.
4. Project with a `GeoReference` at the bbox center. One `Node` per junction node, with its
   tagged layer if present or the grade of the way it serves. At mixed grades, prefer a
   through way, then a continuation across way boundaries, then ground in a tie. Bridge
   endpoints without a deck continuation use ground. Connectivity starts from shared OSM
   node ids. TASK-048 adds inferred
   crossings from a feeder to the opposing, same-name/class surface carriageway on the same
   layer, within half the combined road width plus 12 m (capped at 30 m). Motorways, ramps
   and restriction-via nodes are excluded from this proximity inference.
   Equal-attribute sections shorter than 30 m join at uncontrolled degree-two nodes,
   retaining their geometry and source way ids. With owner approval (TASK-048), connected
   sub-30 m junction sections consolidate in clusters of at most 60 m diameter; bridges,
   motorway junctions, stop/yield controls, cycleway attribute boundaries and restriction-via
   nodes stay separate.
   External road-pair reachability through each cluster becomes explicit turn rules, and
   signals move to its representative. Canonical lane assignment then applies at the combined
   junction. TASK-131 replaces this merge with junction groups. First the controls on
   non-junction nodes move to the nearest junction and degree-two artefacts (a signal's stop
   position) join (`prepareJunctions`); corridors are assigned; then close nodes form groups:
   (a) a median crossing of at most 30 m between the two carriageways of one corridor, (b) a
   complex, two signalised crossings joined by opposite one-way carriageway links of at most
   60 m, (c) any other link of at most `junctionGroupMaxM` (default 30 m) and at most 1.5 times
   the widest road block at its ends; (a) and (c) span at most 60 m. A candidate needs an entry,
   an exit and three street arms; restriction via nodes may join, their restrictions staying at
   the member. Every node keeps its OSM position and its turn rules, and the inner roads stay.
   One signal anywhere in a group makes the group signalised, with one program over its
   entry-to-exit chains. Group ids are allocated last, so they move no other id. Residential/service cul-de-sacs get an inferred turnaround. All inferences appear
   in provenance; disconnected roads and remaining short-road/dead-end warnings stay visible.
5. Roads: an integer `layer` tag takes precedence. With the tag absent, a bridge other
   than `bridge=no` uses +1, a tunnel other than `tunnel=no` or `covered=yes` uses −1,
   and other roads use 0.
   `oneway=yes` (or `-1`, or implied by motorway and roundabout) gives one road;
   otherwise two roads with mirrored centerlines sharing a `streetGroupId` per split section
   (`osm:way/<id>` for the first section, `osm:way/<id>/<n>` after), since one group per way
   would make the compiler treat continuing along the way as a U-turn. Lane counts from
   `lanes:forward` and `lanes:backward`, else `lanes` (split ceil/floor between the two
   directions and marked inferred), else class defaults (motorway and trunk 2 per direction,
   others 1) marked `inferred: ['lanes']`. Speed from `maxspeed` (km/h or mph) otherwise class
   defaults (motorway 100, trunk 80, primary 60, secondary 50, tertiary 40, residential 30,
   service 20, ramp 40 km/h) marked `inferred`. Widths 3.5 m, 3.0 m for residential and
   service. Only guessed attributes appear in `inferred`.
6. Turn rules: `turn:lanes` (or `turn:lanes:forward` and `:backward` on two-way ways) becomes
   lane-level `TurnRule`s: a marked lane is allowed into exactly one target lane per turn it
   lists (aligned by index, curb-side for merges and diverges, outermost for right turns) and
   banned from the others; unmarked lanes keep the compiler defaults. Restriction relations
   (`no_*`, `only_*` with from, via node, to; `only_*_u_turn` becomes an allow) become
   road-level rules; unsupported or non-incident relations produce `osm_unsupported_tag`.
   TASK-048 single-lane arrows permit every receiving lane of their direction. Through arrows
   align within the through/unmarked lane group, excluding dedicated turn lanes from the
   receiving-lane index. Arrows are
   deferred at intermediate way boundaries; a same-name continuation bending less than 90
   degrees counts as through. At a shallow two-branch fork with through and turn arrows, a
   same-name link keeps the through arrow when the other branch fits the turn arrow. A
   two-lane ramp marked `left|right` that forks shallowly into two one-lane ramps matches
   the arrows by the branches' left-to-right order even when both bend to the same side.
   An arrow with no matching exit is recorded as `turnLanesDeferred` instead of prohibiting
   every exit at an earlier junction. Relation bans still take priority.
   TASK-131: at a junction group's member, an entry's arrows are matched against the group's
   exits, reached along the inner roads (no member twice, no road-level ban), with the angle
   between the roads' chords over 20 m from the junction, as at the node the merge made; a
   marked lane may enter an inner road if an exit beyond it takes one of its arrows, in lane
   order. Two one-way carriageways of one name meeting at more than 90 degrees are a U-turn.
7. Control: `highway=traffic_signals` on the node gives `signal` with a generated program:
   two 30 s phases for the two opposing approach axes with amber 3 s and all-red 1 s; a
   road-pair group that conflicts with its phase, or a far-side turn (left, right under
   left-hand traffic, TASK-268) or U-turn at a node with four or more approaches, gets an extra
   15 s (far-side turn) or 30 s phase. TASK-048 resolves conflicting lanes
   within a road-pair group before generating the program: keep the first nonconflicting
   movement in deterministic compiler order, explicitly ban conflicting pairs and record
   `signalLaneAssignment`. Drivers must merge on the approach; unresolved groups still get
   `osm_signal_group_conflict`. A signalised junction group's one program follows section 5.4
   (TASK-161). `highway=stop` gives `stop`;
   `highway=give_way` gives `yield`; else `uncontrolled`.
8. Clip to the bbox: a road crossing the edge is cut there; the cut end becomes a node and a
   `gateway` place with an `out` connector (5 m into entering roads) or an `in` connector (5 m
   before the end of leaving roads). TASK-048 pairs same-name/class carriageways on the same
   bbox edge within 150 m, then complementary one-way streets within 300 m. Nearby clipped
   ramps share a parent arterial gateway and add no extra demand. Per-direction population
   and jobs use the maximum class demand times lane count: motorway 400, trunk 300, primary
   200, secondary 120, tertiary 80, residential 40, service 20, ramp 80 per lane. An entry-only
   gateway has no jobs; an exit-only gateway has no residents. All values remain editable.
   Portal lanes prefer paths to or from the main strongly connected lane component;
   lane changes count only on sections long enough to traverse the lane block at 30 m per
   change plus 10 m clearance. A corridor without a multi-road cycle retains its directional
   portals. Every clipped motorway, trunk, primary and secondary end retains a portal even
   when disconnected, with diagnostics exposing its lack of access. Isolated minor-road
   fragments retain their roads and diagnostics but generate no gateway demand. TASK-155: the
   import reports an info `gateway_unserved` for a gateway that reaches no local place or
   parking, or that none reaches, naming the gateways it still serves (or that it generates
   no trips); compile diagnostics are unchanged.
   Local two-way residential/service boundary ends have inferred turnarounds, allowing
   a driver who misses a turn to return instead of stranding at the crop boundary.
   TASK-198, polygon boundaries: `ImportOptions.polygon`, a ring of `[lon, lat]` in degrees,
   replaces the bbox. `geo.bbox` and the local frame come from the ring's bounding box, and
   `geo.boundary` keeps the ring (open, as given) so the views can draw the natural edge (on
   terrain, TASK-201, the 3D ground is the terrain cut to the ring; the 2D hillshade keeps its
   grid rectangle); a bbox import has no `boundary` and is unchanged. Roads, rail, walk links, aisles and
   platforms are cut where they cross the ring (several pieces where a concave ring leaves and
   re-enters; a cut sliver under 1 m is dropped); areas (buildings, land use, water, lots,
   street-side strips) keep their largest piece inside the ring (`clipper2-ts`); points
   (places, trees, lamps, masts, stops, entrances) inside it are kept. A cut road is kept only
   as an entry: tertiary class or above, or a link. A minor road the ring cuts is removed back
   to the junction it leaves (a node it joined to one other street goes with it), and what the
   cut leaves apart from the largest connected road network is dropped (info
   `osm_polygon_pruned`). A lot aisle the ring cuts is not kept. Where the cut removed a road
   at a junction, an `only_*` restriction onto a removed way, or bans that leave an approach no
   exit, are ignored with `osm_unsupported_tag`. Every entry-class road end at the ring
   carries a gateway connector. A ring has no box sides, so gateways pair without the
   same-edge test: named carriageways within 150 m, then each link end joins the nearest
   non-link entry within 80 m (its own interchange), then complementary one-way ends within
   150 m.
9. Preserve `amenity=parking` polygons, `railway=station`, `aeroway=aerodrome`, `amenity=school`
   and `shop=mall`. TASK-048 also imports residential, office/commercial, retail and industrial
   building footprints and land use, including multipolygon courtyards and bbox clipping.
   Known building use wins; `building=yes` uses containing land use, otherwise residential.
   Garages, sheds, roofs and other non-occupancy building types do not generate residents.
   An explicit airport terminal or hangar does not supply home or job capacity through this
   floor-area rule, even with `building=yes` (TASK-391). Its airside and display data remain.
   Positive `building:levels` up to 200 wins; defaults are four floors for apartments,
   unspecified residential and commercial buildings, two for houses/detached/terraces, one
   for retail/industrial. Gross floor area per person/job is 45 m² residential, 35 commercial,
   45 retail and 80 industrial. A land-use polygon with no usable building footprints uses
   35% footprint coverage and the same floor/occupancy defaults; it adds no extra floor area
   when footprints already supply its demand. These are editable synthetic estimates.
   Aggregate by bounded surface-street block and use (service accesses do not divide blocks).
   At open map edges, use the containing land-use polygon or nearby footprints within 100 m
   without crossing a street. Round only the aggregated counts. Parking and schools retain
   their existing demand. All local places connect to the nearest car lane in the main
   movement-connected component, inset at most 10 m from lane ends; this avoids snapping
   to isolated accesses or relying on an immediate lane change after spawning. In a polygon
   crop, inferred building demand also needs a car-permitted non-underground lane within the
   same distance used for repairs to place entrances (1 km), and that lane cannot be on a motorway
   or an OSM `motorway_link` ramp (TASK-392). The crop can remove a district's
   roads without removing its buildings, which remain display context rather than generating
   trips on another district's streets (TASK-391). Inferences, source ids and block aggregation
   are recorded in provenance.
   TASK-096 separately imports display-only context after place generation (default on;
   ImportOptions.context=false omits it). Areas: building=* except no; natural=water,
   waterway=riverbank and landuse=reservoir|basin as water; leisure=park|garden|pitch|playground,
   landuse=grass|meadow|forest|recreation_ground|village_green|allotments|cemetery and
   natural=wood|scrub|grassland as green; landuse=residential|commercial|retail|industrial|
   railway|construction as landuse; amenity=parking as parking. Lines: railway=rail|light_rail|
   subway|narrow_gauge as rail, railway=tram as tram, waterway=river|stream|canal as waterway.
   Abandoned/disused rail and tunnel=yes lines at negative layer are omitted. Multipolygons
   share the building ring assembler and bbox clipper. Geometry is clipped, simplified at
   0.3 m, rounded to 0.1 m inside the bbox; areas below 4 m² and lines below 2 m are dropped.
   TASK-106 also imports `natural=tree` nodes inside the bounds as points (height from `height`,
   crown diameter from `diameter_crown`, leaf type from `leaf_type`) and clips `natural=tree_row`
   ways as lines, retaining positive tagged `spacing` in metres. Footway/path/cycleway/
   pedestrian/steps/track ways intersecting wood/forest/scrub/park areas become clipped display-only `landuse` areas with `sub: path`,
   using tagged width or 2 m (pedestrian: 3 m). They supply pavement and vegetation exclusions,
   draw above green areas, and never become canonical roads or affect connectivity. Invalid optional dimensions
   are omitted. Raw imported node/row counts and visible counts by placement source are
   reported by V106 for each bundled city; the older bundled extracts contain neither tree
   nodes nor rows. The dedicated importer case exercises these tags and ZIP/JSON persistence.
   Building height (metres or feet) and building:levels, line width and integer layer are
   retained when valid. Place generation and every network byte stay unchanged.
   TASK-109 also reads `roof:shape`, `roof:height`, `roof:levels`, `roof:colour`,
   `roof:material`, `roof:orientation`, `roof:direction`, `building:colour`,
   `building:material`, `min_height` and `building:min_level` on building ways and
   multipolygons. Metres/feet use the existing dimension parser; clearance prefers
   `min_height`, then minimum levels times 3 m, then 3 m for `building=roof`. Materials
   trim and lowercase. Common colour names and three/six-digit hex normalize; unknown
   colours drop. `quadruple_saltbox` maps to hipped, `saltbox` to gabled, other unknown
   shapes to flat, with grouped mapping counts in `osm_unsupported_tag` diagnostics.
   Roof metadata without a shape retains flat. Direction accepts degrees or compass
   points and normalizes to [0, 360). Building parts remain excluded.
   TASK-570 reads `building:architecture` on building ways and multipolygons into
   `architecture` when its trimmed value is a theme id (`buildingThemes`); any other value
   (`gothic`, `baroque`, ...) is dropped without a diagnostic.
10. Diagnostics (T18): everything in section 5.5 plus `osm_unsupported_tag`, `osm_clipped`,
    `osm_coastline_open` (TASK-488: the sea left out),
    counts of inferred lanes and speeds. The wizard shows them before the city is accepted.
    `osm_incomplete_way` (TASK-070): a drivable way that references nodes missing from the
    file, as extracts clipped by osmium or osmconvert do, keeps its longest run of present
    nodes; a way left with fewer than two is dropped. One warning lists both; the import
    fails only when no drivable way remains.
11. Smooth centerlines (TASK-066, B29). After topology, consolidation and splitting, every
    interior vertex of an imported road's centerline becomes a circular-arc fillet tangent to
    its two segments, and so does a degree-two node that joins two sections of one street
    (the node moves onto the arc so both sections stay tangent at it). Junction nodes (three
    or more road ends, any control, restriction via nodes, layer changes, gateways) never move
    and are never filleted. The radius is the class radius (motorway 400 m, trunk 250,
    primary 120, secondary 80, tertiary 50, ramp 60, residential 25, service 12), reduced so
    the tangent length fits in half of each adjacent segment and the fillet strays at most
    2 m from the original vertex; arcs are sampled at most 2 m or 5 degrees apart. Roundabout
    rings and hand-drawn or GeoJSON roads are unchanged; provenance records
    `smoothed:<count>` per road. TASK-131: smoothing moves no node (a degree-two node stays on
    its OSM position and only interior vertices are filleted), and no fillet lies within 30 m of
    a road's end nodes (`SMOOTH_CLEAR_M`). Relaxation (`relaxRoads`) defaults to 0 m: the owner
    asked for no collision model, so roads keep their OSM lines; `separateDual` only pushes a
    corridor's carriageways apart where their lane blocks overlap. Opposite carriageways of one
    road that share no node (one corridor, one name, or one class and `ref` with at most one
    named: Sindelfingen's A 81) are pushed apart the same way only where their blocks overlap or
    leave less than the 0.5 m median, each by its share, eased to nothing over the taper toward
    each end, so no node moves (`pushOverlapping`); such a pair is also a dual-carriageway
    corridor candidate by its `ref`. A median crossing (`joinDividedFeeders`) takes half its
    feeder's lane block as its offset.
12. Realign acute approaches (TASK-068, B31; removed by TASK-131, which keeps OSM geometry:
    `realignRoads` is deleted and acute approaches keep their lines). After smoothing, at every junction node (three
    or more road ends, or two that are not sections of one street), take each pair of
    angularly adjacent arms whose headings at the node differ by less than 45 degrees. Leave
    the pair alone when it is a merge or diverge by design: either arm is a motorway, trunk
    or ramp, or both arms carry traffic the same way relative to the node (both only
    incoming or both only outgoing). Otherwise the minor arm (lower class rank; on a tie the
    one whose realignment needs the smaller shift) is realigned: its last `L` meters toward
    the node, `L` between 15 and 25 m and at most half the road, are replaced by a smooth
    curve tangent to the unchanged centerline at `L` that meets the node at 60 degrees or
    more from the neighbour, bending away from it, with a lateral shift of at most 8 m from
    the original line. Both directions of a two-way street change identically. The node,
    the neighbour and every other road stay where they are. Where the bounds stop short of
    60 degrees the arm gets as far as they allow and a `realign_limited` info names it.
    Provenance records `realigned:<degrees>`. Roundabout rings, layer changes and controlled
    nodes whose control would change meaning are left alone.

TASK-295 reads the airside last (`osm/airport.ts`), after every other id is allocated. Query
version 13 adds `nwr[aeroway]` and `nwr[building~"^(terminal|hangar)$"]` to both queries. A feature
with a node inside the area is kept whole (the airside is not clipped, so a runway keeps both
ends). The rules, with ICAO Annex 14 Vol. I (8th edition, 2018) figures by code letter
(`airsideRules`; the stand and taxi edge code rules live in `network/airside-codes.ts`, which the
editor re-runs, TASK-305):

- **Graph.** Edges are the centrelines of `aeroway=runway|taxiway|taxilane` ways (an `area=yes`
  way or a multipolygon is a surface, not an edge), split at every node two such ways share, at
  holding positions, thresholds, turn pads and stand nodes, at nodes shared with drivable roads,
  and at the nodes `parking_position` ways touch; a closed way also at its middle. A crossing of
  distinct runway centrelines on the same layer gets a shared node even when OSM maps none.
  Otherwise centrelines intersect at shared nodes. Before stands are attached, an isolated taxi
  component can join the runway network at its shortest gap from a dangling end to a taxi edge.
  The gap must be at most 5 m, on the same layer, and clear of buildings. A way with nodes missing
  from the extract is broken there (`airport_incomplete_way`).
- **Runways.** Runway ways joined end to end within 15 degrees of a straight line, with at most
  one `ref` between them, are one runway; a `runway=displaced_threshold` way is part of the runway
  it continues. Its edges run from end to end; ways that do not form one line stay taxiable edges
  with no runway (`airport_runway_unordered`). `ref` gives the designators (else they are derived
  from the true bearing, `inferred: ['ref']`); designator n is the end where a heading of n x 10
  degrees starts. A threshold is a mapped `aeroway=threshold` node in the half nearer the end (its
  `ref` first), else the inner end of the entire displaced-threshold stretch, else the pavement
  end. Width is the mapped `width`, else 45, 30, 23 or 18 m for a runway of at least 1,800, 1,200,
  800 or 0 m. Its code is the largest whose runway width (A 18, B 23, C 30, D to F 45 m) the width
  meets. Paired helicopter designators such as `H01/H19` are retained and take `maxCode: null`
  because the fixed-wing codes do not apply. Stopways are `aeroway=stopway` ways starting at an end.
- **Holding positions.** On the graph, or snapped onto the nearest taxiway or taxilane edge within
  20 m by a generated node (`inferred: ['node']`); farther ones are left out (`airport_unjoined`).
  A runway hold protects the runway the graph reaches first from it within 1 km of travel; `toward`
  is the first edge of that path and `side` the side of that runway's centreline it lies on.
  `holding_position:type=intermediate` protects none; an untyped hold is a runway hold when that
  runway is within 300 m of travel (`inferred: ['kind']`).
- **Stands.** A `parking_position` way is a lead-in that ends at the stop position: it runs from
  the last graph node before a free end to that end, the aircraft's heading being its last
  segment's (a way with both ends on the graph is a drive-through stand stopping at its middle). A
  `parking_position` node is the stop of a lead-in way of its `ref` (or of none) ending within
  30 m or passing through it (TASK-302: Zurich's 700s, whose node is the way's end on the
  taxiway), else a stand of its own. A stand or lead-in that shares no node with the graph joins the
  nearest taxiway or taxilane edge within 150 m by a straight generated lead-in that crosses no
  building (`provenance.source: 'generated'`); farther ones are left out (`airport_unjoined`).
  The gate is the `aeroway=gate` of the stand's `ref` within 250 m. Kind: cargo or general aviation
  by the stand's or its containing apron's tags (`cargo=yes`, `apron=*`) or name (cargo, freight;
  GA, general aviation, business aviation, executive, FBO); else contact with a gate; else
  maintenance by tags or name (maintenance, hangar) or within 60 m of a hangar; else remote.
- **Jet bridges.** Complete linear `aeroway=jet_bridge` ways retain their projected geometry.
  The aeroway tag excludes the way from road and pedestrian import and from ground path drawing.
  The terminal end is the endpoint shared with a gate node, or the one nearest a terminal
  footprint, with distance from the stands breaking ties. The apron end selects the nearest stop
  position among stands serving that mapped gate, or among all stands if the gate has none.
  At airports with mapped bridges the 2D and 3D maps follow the mapped
  fixed links and dock the tunnels to the occupied stands' closest reachable port-side boarding
  doors. Where no bridges are mapped, placement follows TASK-315's terminal and stand rule.
- **Stand codes.** The largest code whose aircraft keeps the stand clearance (A, B 3 m; C 4.5 m; D
  to F 7.5 m) from the same code's aircraft on every other stand and from every building but one
  it stands in; the nose's first 12 m (its centre line) need only stay out of the buildings, as
  Annex 14 3.13.7 lets a nose-in stand come closer to the terminal and its fixed bridges (TASK-579:
  Frankfurt's Terminal 1 gates had read as code B or none). The aircraft is a fuselage as long as the code's span (a capsule of radius 5.5% of
  the span) from the nose back along the heading, a wing of the full span across it 45% of the
  length back and a tailplane of 35% of the span at the tail: nose-in stands side by side then
  need the span plus the clearance between them, and angled stands (London City's) fit as their
  wings stagger. Stands so close that two code C aircraft could not stand on them together are
  alternatives (TASK-302: the positions of a multiple-aircraft ramp, Zurich's E32 and E34;
  TASK-579: a MARS stand's overlapping positions, Frankfurt's D5 and D5A 16 m apart, which had held
  each other to code B): neither limits the other's code, and aircraft keep apart by their parked
  bodies and push sweeps (`standPairSafe`, section 8). A lead-in edge takes its stand's code.
- **Taxi edge codes.** Start at the code whose taxiway width (A 7.5, B 10.5, C 15, D 18, E 23,
  F 25 m) a mapped width meets. Without a mapped width, start at the largest fixed-wing runway
  code in the airport (F when no fixed-wing runway code is known). Limit that code by the
  separations at 5 m intervals from parallel taxi edges and runways (taxiway centre line to taxiway centre line, A 21.5,
  B 31.5, C 44, D 63, E 76, F 91 m; two taxilanes A 19.5, B 28.5, C 40.5, D 59.5, E 72.5, F 87.5
  m), and from buildings (taxiway to object A 15.5, B 20, C 26, D 37, E 43.5, F 51 m; taxilane to
  object A 12, B 16.5, C 22.5, D 33.5, E 40, F 47.5 m), but a building the edge enters. Alternative
  centre lines of one taxiway, mapped refs with the same first word (TASK-579: Frankfurt's apron
  taxiway N and its colour-coded lines `N BLUE` and `N ORANGE` 30 m beside it), do not limit each
  other; aircraft on them keep apart by their swept bodies (section 8). Where
  every segment of a taxiway edge lies within 20 degrees of the chord, remove the allowance for
  lateral tracking error from its fixed-object distance (A 1.5, B 2.25, C 3, D–F 4 m, per ICAO
  Doc 9157 Part 2, Table 1-4). The simulation follows the centreline and keeps the full allowance
  on bends for wingtip sweep. A parallel neighbour is another edge on the same layer within
  20 degrees of the edge's direction that the
  graph does not join to the sample within their distance plus 120 m of travel. At junctions
  aircraft use the same pavement in turn. Two taxi edges running side by side for 20 m, separated
  by at least the code A minimum, still impose clearance limits when connected by a short link.
  A runway counts as a parallel taxiway (wingtip clearance), except to the taxi edges that meet
  it (TASK-302): an exit or entry, a rapid exit included, runs close to its runway by design
  (Zurich's H1 and H2 read null before). The runway-strip separations of
  Table 3-1 are operating restrictions, left to the operations tasks. An unmapped width is the
  width of the edge's code.
- **Terminals, gates, hangars.** Terminals are `aeroway=terminal` or `building=terminal` outlines;
  terminals within 30 m of each other share a `group`, so a detached terminal is a group alone. A
  gate belongs to the terminal containing it or nearest within 100 m. Hangars are
  `aeroway=hangar` or `building=hangar` outlines. Aprons are `aeroway=apron` areas.
- **Aids, windsocks, helipads, turn pads.** `aeroway=navigationaid` nodes keep their
  `navigationaid` kind and `direction` (as `facing`), and take the runway end whose threshold is
  nearest within 1.5 km. `aeroway=helipad` nodes, closed outlines and multipolygons are helipads.
  TASK-399 keeps only the largest outline and its centre as the pad in each connected group of
  overlapping outlines. Edge contact and multipolygon holes do not count as overlap. The paving
  and all allocated IDs outside the deduplicated pad list are unchanged.
- **Road crossings.** A road crosses an airside edge where its OSM way shares a node with a
  runway, taxiway or taxilane edge (the directed roads of that way passing within 5 m of it), or
  where its centreline crosses the edge's line on the same layer, at least 5 m from a crossing
  already found on that edge and 1 m from one on another (the node two edges share); the directed
  roads within 15 m of the first such point are one crossing.
- **Disconnected.** Edges outside the component holding the most runway length are reported
  (`airport_disconnected`) with their OSM ways and why: the closest gap, or a crossing with no
  shared node.

Overpass provider: query drivable highways and restriction relations in a bbox capped at
50 km squared, one request at a time, results cached in IndexedDB by bbox and query version,
endpoint configurable, OSM attribution recorded. TASK-096 adds the context tag selectors
(ways and multipolygon relations) inside the same bbox while retaining the road selector.
TASK-106 adds `node[natural=tree]` and `way[natural=tree_row]` to surroundings only.
TASK-102 adds a separate garage and entrance clause to both queries, TASK-104 the lot
clause, TASK-110 the walk clause and TASK-107 a separate `node[highway=street_lamp]`
surroundings clause (lamps clipped to the bounds with metric height and mounting
retained). Query version 7 invalidates cached extracts missing any of them; the road
selector and restriction closure stay
unchanged. Imports with surroundings disabled fetch roads and garages and bypass the
full-context cache, so they cannot poison it. Nominatim, when used, is limited to one
request per second and triggered only by an explicit search action.

## 14. Testing

Headless tests run in Vitest from fixtures in `src/fixtures` (generated) and `fixtures/`
(data). Playwright drives the built app for the handoff demos. Mapping of handoff tests:

| Test | Module | Fixture | Task |
|---|---|---|---|
| T01 vehicle conservation | sim | grid-5x5 | TASK-003 |
| T02 determinism | sim | grid-5x5 | TASK-003 |
| T03 multi-lane queue | sim | two-lane approach with signal | TASK-003, TASK-004 |
| T04 turn restriction | routing, editor | grid-5x5 with a banned turn | TASK-002, TASK-007 |
| T05 expressway preference | routing | bypass fixture | TASK-002 |
| T06 congestion reroute | routing, sim | bypass fixture | TASK-031 |
| T07 lane-aware ramp | sim | ramp fixture | TASK-004, TASK-032 |
| T08 place connectors | sim | grid-5x5 with capacity-limited place | TASK-003 |
| T09 daily activity | demand | grid-5x5 | TASK-011, TASK-030 |
| T10 station surge | demand, sim | station fixture | TASK-030 |
| T11 real-map import | importers | fixtures/osm | TASK-020 |
| T12 graph edit | editor | grid-5x5 | TASK-007, TASK-022 |
| T13 signal safety | network | four-way signal | TASK-001 |
| T14 round-trip | project | grid-5x5 edited | TASK-008 |
| T15 multimodal contract | demand, sim | grid-5x5 | TASK-011 |
| T16 UI performance | e2e | grid-5x5, neighborhood | TASK-044 |
| T17 edit live-state policy | ui, editor | grid-5x5 | TASK-010, TASK-051 |
| T18 import diagnostics | importers, network | broken fixtures | TASK-001, TASK-020 |
| T19 live edit: conservation, determinism, bounded reroute | sim, host, e2e | grid-5x5, bypass | TASK-051 |
| T20 junction geometry: no overlap, setback markings, taper | network, render | irregular junction fixture, Munich | TASK-061, TASK-063 |
| T21 conflict zones: no two vehicles inside contacting zones at once; cleared zones free | network, sim | four-way signal, junction fixture, Munich | TASK-064, TASK-065 |
| T22 zone timing and box: a far grant lets a crossing car through; no waiting in the box | sim | four-way signal, grid, Munich | TASK-065 |
| T23 smooth imports: tangent continuity, bounded deviation, fixed junctions | importers | Munich, Sindelfingen, downtown | TASK-066 |
| T24 acute approaches (retired by TASK-131: realignment removed) | importers, network | Munich, Sindelfingen, an acute-Y OSM fixture | TASK-068 |
| T25 lane continuity: no pinch at splits and merges, tapers at drops | network, render | grid, a split-merge fixture, Munich | TASK-071 |
| T26 stop positions: cars stop before the crossing, crossings on the road | network, sim, render | four-way signal, grid, Munich | TASK-072 |
| T27 junction shapes: no overlap outside outlines, smooth curbs, markings clipped | network, render | grid, town, Sindelfingen, Munich | TASK-074 |
| T28 junction guide markings: lanes continue dashed through junctions without signals | render | T-junction, four-way, grid, Munich | TASK-075 |
| T29 mandatory changes: avoidable changes not planned, cooperative gaps, give-up | routing, sim | ramp fixture, platoon, Munich | TASK-076 |
| T30 gridlock recovery: a stuck jam head fades and its trip starts again | sim, render | square deadlock, grid, Munich | TASK-077 |
| T31 curbs (removed by TASK-083; its curb and fingerprint checks moved to T38) | network, render | grid, town, Sindelfingen, Munich | TASK-078 |
| T32 markings at the junction: to the stop line, arrows once, offsets kept on curves | render | grid, curve fixture, Munich | TASK-079 |
| T33 transitions: short tapers, side-by-side lanes at the remaining splits and merges | network, render | split-merge fixture, Munich | TASK-080 |
| T34 geometry audit: each of the eight measures detects its planted defect | bench | synthetic defects, the four cities | TASK-081 |
| T35 corridors: constant offsets, centre lines together, no folds, smooth joints | network | grid, town, Sindelfingen, Munich | TASK-082 |
| T36 importer corridors, separated pairs, relaxation | importers | OSM fixtures, Munich, Sindelfingen | TASK-084 |
| T37 through movements at multi-lane splits and merges | network | Munich, Sindelfingen | TASK-085 |
| T38 junction polygons: through roads keep their line, simple polygons, curbs, storage | network, render | grid, town, Sindelfingen, Munich | TASK-083 |

Tiers (TASK-090). `npm test`, which `npm run check` runs, imports and simulates no Munich;
`npm run test:city` runs Munich's import and geometry; `npm run test:traffic` runs the Munich
mornings. Real-city imports are cached on disk (`bench/city-cache.ts`). A test file that imports
`tests/tier.ts` runs in both the unit and the city tier, each with its own cities.

| Tier | Test families |
|---|---|
| unit (`npm test`) | T01 to T19, T22, T26, T30, T34; the synthetic and Sindelfingen cases of T20, T21, T23 to T25, T27 to T29, T32, T33, T35 to T40 and the routing throughput sample; the import warning baselines; the route audit of the grid, the town and Sindelfingen |
| city (`test:city`) | the Munich cases of T20, T23 to T25, T27, T28, T32, T33, T35 to T40 and the routing throughput sample; the Munich import (topology, demand, every connector pair routed and audited); the import cache |
| traffic (`test:traffic`) | the Munich morning at 0.15, run once for the traffic gate, T21, T29, T36.4 and T38.5; the Munich morning at full demand |
| e2e (`test:e2e`) | Playwright: T16, T17, T19, the demos, the gate and QA scenarios; about ten tagged `@smoke` (`test:e2e:smoke`) |

Day runs (`npm run day-run`, TASK-441, TASK-458) run the bundled cities over hours or a day, one
process and one file a run, into one table. `--transit on` drives the bus lines of the city's plan,
`--trains stateful` with it the trains on states of their own; both are off by default, and the table
is then the cars' alone. With `--transit off,on` the report adds the cars' difference on against off and
the buses, trains and riders (`bench/day-transit.ts`), each with a cell that says whether its sums
close: runs due = done + cancelled + open, calls = served + skipped + lost + to come, trains entered =
left + in the map, boarded = alighted + aboard.

Generated cities (TASK-465) have no archive: they come from options and a seed. The city tier
imports one city of about 240 roads a pattern (7 blocks, seed 1) and checks rule 1 (no error, no
`road_too_short`, one component, no unsupported tag) and reach (`T465-import`), and rule 2, the
pinned XML and `City` hashes (`T465-same`); `T465-gates` checks the harness on a fixture. The rest
is `npm run gc-gates` (`bench/gc-gates.ts`, judged by `bench/gc-table.ts`): rules 1 to 6 for a list
of patterns, sizes and seeds, one process a row, the morning at 0.15 with the worst visit over every
road, the geometry audit read per road or junction against the four German cities
(`bench/gc-bars.json`). `bench/gc-ladder.ts` reads the sizes (text, generate, import, compile,
population, step time, peak memory) and rule 6's import against Freiburg's. Neither runs in CI; the
lead runs `gc-gates` on a change to `src/citygen`, `src/importers` or `src/network`.

Synthetic fixtures (all generated by code with a seed, in `src/fixtures`):

- `grid5x5`: 5 by 5 streets, 120 m blocks, mix of one-lane two-way, two-lane two-way and one
  one-way pair, one signalized intersection at the center, a residential place in one corner
  and a work place in the opposite corner, each with two connectors.
- `signalApproach`: one four-way node, two lanes per approach, signal.
- `bypass`: an origin and destination joined by a slow local street (40 km/h, 1.2 km) and a
  longer expressway (100 km/h, about 2.0 km) with a ramp at each end. The expressway's first
  and last segments continue the ramps' headings, so the joins compile as through movements
  and the ramp ends as diverge and merge; with free-flow costs and the section 7 penalties the
  expressway wins by about 20 s and loses once its speed limit drops below about 75 km/h.
- `ramp`: a two-lane motorway with an on-ramp merge and an exit diverge.
- `dividedHighway`: two carriageways 20 m apart crossed by a bridge road on `layer 1` with no
  shared node, and an at-grade crossing 300 m further with shared nodes.
- `shortTurnLane`: a two-lane road with a left turn whose lane-feasible distance is below
  `laneChangeDistanceM` from an upstream merge.
- `disconnected`: two components and a dead-end lane.
- `station`: a station place with an event, a pickup loop, and a capacity-limited parking
  place (Gate 3).

## 15. Performance targets

Initial acceptance targets to be measured, not claims (brief section 10.2):

| Scenario | Target |
|---|---|
| grid5x5, 100 to 300 vehicles | 60 FPS, deterministic, no crashes |
| Neighborhood, 1 000 to 3 000 active vehicles | 30 FPS UI and 1x simulation speed |
| 10x speed on grid5x5 | achieved; larger maps throttle visibly |
| Imported neighborhood | import progress, diagnostics, no UI freeze |
| 24 h run | stable memory, no lost trips |

Benchmark the sim step, worker transfer, and render time separately (TASK-044).

## 16. Deferred, explicitly

Transit vehicles (TASK-452 on; the plan they run by is section 4), fares, crew and GTFS, PBF import and bulk extracts, permissive and actuated signals,
adaptive routing beyond EWMA, editing in 3D, desktop packaging, bicycles, mode choice and
car sharing between households (TASK-129 shares a car only within a household). R7's multimodal readiness is covered by `TripRequest.legs` and
`TripMode` in section 9; nothing in the sim assumes a person equals a car.
