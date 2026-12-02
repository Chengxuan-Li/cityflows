# TASK-466 phases 2 to 4: generated airports as OSM map data

`src/citygen/airport.ts` writes an airport as OSM tags; the unchanged importer derives its codes.
`GeneratedCityOptions.airport` puts one south of an organic city. Commands:

```
node --experimental-strip-types --import ./bench/register.ts bench/airport-round-trip.ts OUT --generated
node --experimental-strip-types --import ./bench/register.ts bench/airport-round-trip.ts OUT --project OUT/city.json
node --experimental-strip-types --import ./bench/register.ts bench/airside-delay.ts OUT/city.json 1 OUT/day.json --checks
npm run gc-gates -- OUT --source organic+airport@7,organic+airport2000x8@7,organic+airport1200x4@7 --seeds 1-3 --repeat --morning off --geometry off
```

`generated.json` holds the round trip of the nine sizes (diagnostics, counts, holds, gates,
differences).

## Phase 2: the generator (pass)

Runways of 1,200, 2,000 and 2,800 m with 4, 8 and 12 stands, seed 1, imported with
`generatedImportOptions()`: no `airport_*` diagnostic (only `osm_clipped` for the access road at
the bounds and `inferred_attributes`), the same XML a second time, runway length within 0.1 m, four
runway holds, a gate a stand, no road crossing. Every code as intended in all nine:

| Element | Width tag | Intended | Imported |
|---|---|---|---|
| Runway 09/27 | 45 m | F (accepted: 45 m says D, E or F) | F |
| Taxiways A, A1 to A4, B, C | 23 m | E | E |
| Taxilane T | 15 m | C | C |
| Stands west of B (a third, at least one; noses 11.5 m from the terminal, 80 m apart) | none | E | E, contact |
| Stands east of B (the rest, 50 m apart) | none | C | C, contact |
| Remote stands R1, R2 west of the E stands (one for 4 to 8 contact stands, two for 9 to 12; 80 m apart, on a `Remote apron`, no gate) | none | E | E, remote |

Remote E stands were added after the airside lead's review of `46022e68`; the pictures below
predate them (the 3D apron picture shows the contact stands only).

![The airport alone, 2,800 m, 12 stands](airport-2d.png)
![Its apron: E stands west of the connector, C stands east; the forecourt loop behind the terminal](airport-apron-2d.png)
![Stands with the jet bridges the importer adds](airport-stands-2d.png)

## Phase 3: the airport in the city (pass)

Organic, 7 blocks, density 150, seeds 1 to 3, each with 2,800 m and 12 stands, 2,000 m and 8,
1,200 m and 4 (nine rows): TASK-465 rules 1, 2 (City and XML hashes repeated in a second process)
and 5 pass on every row, rule 6 too (generate 0.04 s, import 2.5 s). No road point inside the
aerodrome boundary and no road segment across it; no road crossing on the airside; one street (the
access road) south of the street square. Codes as in the table above. Also read once: 4 and 15
blocks with the largest airport. 28 blocks, seed 5 gives no plan with or without an airport (as on
main).

![A city of 7 blocks with the largest airport, 2D](city-2d.png)
![The same in 3D](city-3d.png)
![The apron in 3D, 08:00: a widebody on an E stand, narrowbodies on C stands](city-3d-apron.png)

## Phase 4: a day of flights (pass on the gated seed)

The project of the 7-block city with 2,800 m, 12 contact and 2 remote E stands (14 stands), airside
alone, the default large schedule, sampled every second (`--checks`). An hour (07:00 to 08:00) took
1 s of wall time, so the day ran.

| Flight seed | Wall | Scheduled | Completed | Diverted | Cancelled | Mean delay | Worst delay | Go-arounds | Overlaps | Runway conflicts | Peak stuck (5 min still) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 (gate) | 5 s | 112 | 111 (99.1%) | 0 | 0 | 151 s | 1,205 s | 5 | 0 | 0 | 0 (1) |
| 2 | 5 s | 112 | 112 (100%) | 0 | 0 | 111 s | 578 s | 1 | 0 | 0 | 0 (1) |
| 3 | 5 s | 112 | 112 (100%) | 0 | 0 | 149 s | 814 s | 4 | 0 | 0 | 0 (1) |

Seed 1's one movement short is a 23:49 departure still climbing at midnight; R2 took one arrival.
Runway conflicts are the real ones (owner-approved pairs left out). One aircraft at a time stood
still 5 minutes or more off a stand on each seed, never three (no gridlock).

**Ground vehicles: the app's airside ground vehicles do nothing at a generated airport.** Seed 1
with `--vehicles --checks`: 0 turnarounds, 0 visits, 0 served, 0 dropped, 0 vehicle overlaps; the
flights are unchanged (111 of 112). The generated apron has no airside service roads (`highway=service` with `access=no` or `private`
within 150 m of the taxi network, `network/airside-service.ts`), so there is no service network and
no depot. Not fixed here.

Before the remote stands (12 stands, 96 movements):

| Flight seed | Wall | Scheduled | Completed | Diverted | Cancelled | Mean delay | Worst delay | Go-arounds | Overlaps | Runway conflicts | Peak stuck |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 (gate) | 4 s | 96 | 95 (99.0%) | 0 | 0 | 124 s | 606 s | 2 | 0 | 0 | 0 |
| 2 | 3 s | 96 | 91 (94.8%) | 3 | 2 | 154 s | 2,046 s | 0 | 0 | 0 | 0 |
| 3 | 3 s | 96 | 96 (100%) | 0 | 0 | 134 s | 554 s | 3 | 0 | 0 | 0 |
| 1, with roads | 4 s | 96 | 95 (99.0%) | 0 | 0 | 124 s | 606 s | 2 | 0 | 0 | 0 |

Seed 1's one movement short is a 23:49 departure still climbing at midnight. Runway conflicts are
the real ones (owner-approved pairs left out). Seed 2: four widebodies (B789, A333, A359, A333)
arrive between 21:09 and 22:36 for the four E stands; three wait the 30 minutes and divert, and two
departures go with them. Read only, not gated.

## For the airside lead

- Seed 2's evening diversions without remote stands are gone with them (112 of 112).
- The importer's runway F moves the holds back for an 80 m span (phase 1 note 1); holds are 100 m
  from the centreline and the day ran with them.
- 2D aircraft (fixed): the scene bounded the 2D aircraft layer, aircraft picking and the 2D
  ground vehicles by the box of the compiled road nodes (`mapBounds`), and every road node of a
  generated airport lies north of its terminal (road nodes to y = 296 m in the importer's frame, y
  south; stands at 407 m). `render/scene.ts` now gives those three the road box widened by the
  airside's nodes and stands (`airsideBounds`); the camera fit, frames, airfield lights and every
  other layer keep `mapBounds`; jet bridges were never bounded. The generated city at 08:00:
  `data-aircraft` 0 before, 5 after (5 active); a click on the A350 at R1 opens its inspector.

![The generated apron in 2D at 08:00: an A350 on remote stand R1 (left, no bridge), widebodies and narrowbodies at the contact stands](apron-aircraft-2d.png)

  Bundled airports, before (road box) and after (widened box), counted from one snapshot each:

  | Airport | Time | Aircraft in snapshot | 2D aircraft before | after (`data-aircraft`) | Ground vehicles before / after | Box changed |
  |---|---|---|---|---|---|---|
  | Heathrow | 07:01 | 56 | 55 | 55 | 22 / 22 | no |
  | Zurich | 07:10 | 11 | 11 | 11 | 12 / 12 | no |
  | London City | 08:00 | 9 | 9 | 9 | 2 / 2 | no |
  | Boston | 07:10 | 18 | 16 | 16 | 44 / 44 | 39 m wider east |

  Heathrow, Zurich and London City have every airside node inside their road box, so nothing can
  change there. Boston's box gains a strip 39 m wide east of its road box; no aircraft entered it in
  06:00 to 22:00 at seed 1, sampled every second (airside alone), so its drawn count is unchanged.
