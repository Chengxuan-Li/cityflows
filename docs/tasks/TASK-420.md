# TASK-420 — Operations layer: the shared transit schema (written proposal, no code)

Status: written 2026-11-30 by the lead for the owner to read. Not approved; no code rests on it. Stage 3, package S3-0.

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

## Acceptance for the code task that follows

A fixture city with two bus lines and one tram line; a saved project round-trips; ten cities with no plan are byte-identical in state hash and archive; one unit
test per compile warning; a run ledger that sums; and a live edit that keeps riders.

## Out of scope

Importing OSM route relations, GTFS, fares, airports, the editor (S3-6), stateful trains (S3-4), riders' routing (S3-5).
