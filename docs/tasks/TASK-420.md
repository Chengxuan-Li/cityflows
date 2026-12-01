# TASK-420 — Operations layer: the shared transit schema (written proposal, no code)

Status: approved by the owner 2026-11-30, all choices as recommended. Stage 3, package S3-0; TASK-450 builds it.

## Why

Buses, trains and trams need the same things (lines, stops, patterns, timetables, vehicles, duties, depots, boarding, disruptions)
and different movement: a bus drives in traffic, a train holds signal blocks. Today trains and trams are derived routes with a
periodic timetable (`network/trains.ts`, `trams.ts`), riders board them (`sim/transit.ts`), and buses do not exist as a service.

## Shape

One optional field, `City.transit?: TransitPlan`. Cities without it compile, simulate and hash exactly as today; it needs no
migration, and an empty plan is the same as none. `TransitPlan` is canonical data only; the generated part is marked.

```ts
interface TransitPlan {
  stops: Record<TransitStopId, TransitStopSpec>;    // 'ts:<n>' from City.nextId
  lines: Record<LineId, Line>;                       // 'ln:<n>'
  vehicleTypes: Record<VehicleTypeId, VehicleType>;  // 'vt:<n>'
  depots: Record<DepotId, Depot>;                    // 'dp:<n>'
  disruptions?: Disruption[];
  source: 'generated' | 'authored' | 'imported';     // provenance per element as today, too
}

interface TransitStopSpec {
  id; name;
  at: { kind: 'road'; roadId: RoadId; lane: number; positionM: number }   // bus
    | { kind: 'tramStop'; id: string }                                     // existing TramStop
    | { kind: 'platform'; id: string };                                    // existing RailPlatform
  bay: { kind: 'lane' } | { kind: 'layby'; lengthM: number } | { kind: 'bulge' };
  places?: PlaceId[];           // places it serves by walking; absent = by distance, as riders do today
  shelter?: boolean; osmIds?: number[]; provenance?: Provenance;
}

interface Line {
  id; name; mode: 'bus' | 'tram' | 'sbahn' | 'mainline'; color?: string;
  patterns: Pattern[];          // one per direction or variant
  vehicleType: VehicleTypeId; depot?: DepotId;
}
interface Pattern {
  id;
  stops: { stop: TransitStopId; minDwellS?: number; timingPoint?: boolean }[];
  path: { kind: 'roads'; roads: RoadId[] }      // bus, absent = routed at compile
      | { kind: 'rail' };                       // tram, train: sections are derived as today
  service: Service;
}
type Service =
  | { kind: 'headway'; windows: { fromS; toS; headwayS }[] }   // synthetic default
  | { kind: 'trips'; departS: number[] };                      // explicit, also a GTFS import later

interface VehicleType { id; mode; lengthM; widthM; maxSpeedMps; accelMps2; brakeMps2;
  doors: number; seats: number; places: number; boardSPerPerson: number; alightSPerPerson: number }
interface Depot { id; at: { placeId: PlaceId } | { roadId: RoadId; lane; positionM } ; capacity: number | null }
type Disruption =
  | { kind: 'cancelTrips'; line: LineId; fromS; toS }
  | { kind: 'closeStop'; stop: TransitStopId; fromS; toS }
  | { kind: 'blockTrack'; track: string; fromS; toS }
  | { kind: 'speedLimit'; line: LineId; factor; fromS; toS };
```

**Derived, never saved:** runs, blocks (the trips one vehicle makes, from the depot), duties, and the compiled indices. Generators
fill `lines` and `stops`; blocks come from headways, run times and layover rules so a missed connection is the engine's, not the plan's.

## Boundary between operations and movement

A shared `src/transit/` module owns the plan, blocks, dwell and boarding, disruptions and the ledger (planned against actual per run:
departed, arrived, delay, load, denied boardings). It asks a *mover* for motion, and only for this:

| Mover offers | Operations gives |
|---|---|
| where the vehicle is, speed, when it reaches a stop | which stop next, dwell end time, hold until |
| can it enter the road, stop or track | leave depot, finish block, cancel, skip stop |

- **Bus mover:** a `Vehicles` car of class `bus` with a stop list in place of a destination; dwell blocks the lane unless `bay` is not `lane`.
- **Rail mover:** the stateful trains of S3-4 (signal blocks); today's timetable poses are its adapter while the switch is off.
- **Airports are not in it.** Flights keep their own operations; an adapter for shuttle buses can come with S3-2. The owner's shared-layer sentence included airports; folding them in now would touch the airside lead's files.

Riders use the plan through `TransitNetwork`, extended with `kind: 'bus'`. A rider's plan today names `route`, `departure`, `cycle`; a
bus run that leaves late is a *run id*, so rides carry a run id and the vehicle's current time of arrival, not a timetable slot.

## Rules

- **Determinism.** Plans, blocks and duties in index order; all randomness (headway jitter, dwell variance) from the seeded generator, per run id.
- **Hashes.** Cities without `transit` are unchanged everywhere. With it, the operations ledger joins the state hash; riders' hash fields stay.
- **Compile** validates: stops on a car or bus lane, paths routable for a bus, patterns of at least two stops, dwell at least 0, windows within the day, depots reachable.
  Problems are warnings per line; a line that cannot be served is off and counted, never silently dropped.
- **Edits** follow the existing command layer (`addStop`, `editLine`, ...), S3-6; a live edit of a running line keeps vehicles on the road and re-plans their remaining stops.
- **Synthetic notice.** The interface says the service is generated; generated lines carry `source: 'generated'`.

**Names.** Two proposals above collide with the code: `ts:` is already the tram stops' id prefix and `routing/transit.ts`
reads any `ts:` id as a tram, and `TransitPlan` is already a rider's itinerary there. Recommended: `sp:` for stops and
`OperationsPlan` for the plan; the field stays `City.transit` (approved 2026-11-30). The draft contracts TASK-450 to 458 use them.

## Open choices, each with a recommendation

| # | Choice | Recommendation |
|---|---|---|
| 1 | Save blocks and duties, or derive | Derive; a saved duty goes stale on every edit |
| 2 | Timetable as headway windows or explicit departures | Both, headways by default |
| 3 | Where existing tram and train service lives | Derived as today until S3-4, then written as generated lines once |
| 4 | Dwell | Per boarding and alighting person from the vehicle type, floor of `minDwellS`; not a fixed 25 s |
| 5 | Crew and driver rest | Not modelled; blocks end on layover |
| 6 | Airports in the shared layer | Later, by adapter |
| 7 | Fares, accessibility, transfers on foot | Transfers as today; fares and accessibility not modelled |
| 8 | Bus lane priority and queue jumps | Only what the lanes and signals already allow |

## What the prototypes say (2026-11-30)

From TASK-421 (line generator, PR 17), TASK-423 (stateful trains, PR 16) and TASK-424 (bus driving, PR 21), all unwired or off. These are the
questions the schema has to answer; the recommendation is the lead's.

| # | Question | Evidence | Recommendation |
|---|---|---|---|
| 9 | Do cars yield to a bus leaving a layby? | Beside 900 cars an hour on one lane a bus waits 16 s on average, 134 s at worst | Yes, as a rule per country; a flag on the stop |
| 10 | How many buses fit in a bay | The prototype holds one; a second one dwells in the lane | `bay.capacity`, default by length |
| 11 | Is a line's path binding | Legs were free-flow routes; 3 of 700 calls came by a detour | `Pattern.path` binds; a detour is a disruption with a reason |
| 12 | A bus the 180 s gridlock rule would take | Buses were spared; none was needed in 15 runs | Report it, never respawn a bus |
| 13 | Two buses at a lane stop | Not supported; the second waits behind | Capacity per stop, default one |
| 14 | Starting from a full origin queue | Above about 1,200 cars an hour no bus could start in the one-lane test | A depot or a layover bay, not the origin queue |
| 15 | Where lines end | The generator turns a bus by streets within 1.5 km, at the stop, or out over a gateway | A `turn` on the pattern: loop, same stop, gateway |
| 16 | Stops that cannot be used | Boston: 42 of 91 unused, 37 for want of a road; Zurich: 62 of 151 unused | Kept with a reason, shown in the inspector |
| 17 | Hubs that no line serves | Freiburg ZOB, Heathrow Central, Boston Airport station | The generator's coverage rule gives hubs a floor |
| 18 | A wrong block for trains | Signals in the data are flags only; speeds tagged on 8 to 66% of service length | Derive signals by block length; say so in the interface |
| 19 | Trains equal to today's timetable | 7 of 10 cities equal, Heathrow, Munich and Freiburg not, with a reason for each | The switch is per city, and Freiburg's and Munich's bodies that pass through each other today stay a defect until it is on |
| 20 | Level crossings with late trains | The controller holds a service today; a late train needs it on the real position | Crossings as blocks in S3-4 |

## Acceptance for the code task that follows

A fixture city with two bus lines and one tram line; a saved project round-trips; ten cities with no plan are byte-identical in state hash and archive; one unit
test per compile warning; a run ledger that sums; and a live edit that keeps riders.

## Out of scope

Importing OSM route relations, GTFS, fares, airports, the editor (S3-6), stateful trains (S3-4), riders' routing (S3-5).
