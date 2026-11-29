# TASK-391 — Boston Logan landside: mean delay ten times other cities; into the showcase

Status: merged 2026-11-29 (Codex, V1): inferred building demand stays off roads more than 1 km away, mapped
terminals and hangars are not floor area; Boston morning 1,758.5 to 476.6 s, gridlocks 47 to 0, joins New city.
Munich, Freiburg, full demand identical; airside identical; London City road 162 to 238 s, Zurich 123 to 134 s (pass).

## Finding (TASK-374, TASK-379, TASK-381, TASK-390)

Boston's landside morning probe (seed 1, demand 0.15, choice on, 07:00–10:00) is out of the showcase. On main it has
1,758.5 s mean delay and 47 gridlocks, against 151 s for Philadelphia and 85–160 s for the other showcase cities.
TASK-379 classified 54 gridlocks (40 spillback with usable room before a crossing, 13 other spillback, 1 cycle); its two
pocket-staging variants did not help. TASK-381 V2 cut gridlocks to 39 at the time; later rebuilds give 47. Worst
visits sit on `r:458` (3,216–3,841 s).

A mean delay that large is not a few local gridlocks. It points at a capacity or demand mismatch at the scale of the
map.

## Goal

Find where Boston's delay comes from at map scale before any local rule:
- delay by road class and area (airport terminal loops and curbs, tunnels and their portals, gateways, local streets);
- demand against gateway and portal capacity (trips per gateway per hour against the lanes the map gives them);
- whether the airport's landside demand (passengers, staff, ground vehicles) is sized against the terminal roads;
- the `r:458` queue and the 47 gridlocks by cause, as TASK-379 did.

Then fix the rule that is wrong, for every city, by app rule. If the map's capacity really is short for the demand the
app generates, say which demand rule is oversized and fix that rule (a general rule, not a Boston constant). If every
rule checks out, report the evidence and change nothing.

Boston joins the showcase when its morning passes the showcase drain criterion; say how far it is.

## Scope

`src/sim/**`, `src/network/**`, `src/importers/**`, demand generation, tests, bundled-city rebuilds and re-pins if
archives change. Out of scope: OSM edits, per-id curation, signal programs, gate floors, `bench/traffic-baseline.json`,
showcase thresholds.

## Gates

- A test per rule changed that fails without it.
- Boston morning table against main: completed, mean delay, worst visit, gridlocks, stalled heads, and the delay
  breakdown by area.
- Traffic merge rule against main (Munich within 3% on seeds 1–12 × 4 configurations, full demand within 2% on the mean
  of seeds 1–5, Freiburg within 5 s, drain, every showcase passes).
- Airside: Heathrow peak and London City day identical, else the airport gate (not worse).
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`.

If the first version fails a gate, at most one variant, with both tables.

## Result

**V1 brings Boston Logan into New city.** The major mismatch was imported demand on the
wrong streets, not a shortage of tunnel lanes. Two general importer rules now keep disconnected
crop demand off other districts' streets and stop mapped terminals and hangars supplying generic
floor-area occupancy. No simulator or signal rule changed.

### Map-scale diagnosis

Baseline is the pinned `e5163847` Boston archive, not a fresh import of the current
extract. Both were read locally from `fixtures/projects/boston-logan.cityflows.json` and
`fixtures/osm/boston-logan.osm` (attributed snapshot 2026-11-22). The morning is seed 1,
0.15, choice on, 07:00–10:00. Requests due before 07:00 enter the 07:00 bucket.

**Demand attached across the crop.** The polygon removes roads that the crop leaves apart from
the main network, not the mapped buildings on them. Of the occupied places, 60 had a saved
place point or footprint centroid more than 1 km from their connected road centerline. They
accounted for 30,305 of 79,980 inferred residents and 8,412 of 14,470 jobs. Car requests included
3,525 departures from one of them and 5,341 arrivals at one of them. The union is
**7,137 of 9,854 car requests (72%)**, representing 6.43 million of 9.36 million completed-trip
delay seconds. There were 2,035 car requests still in the origin queue at 10:00 from far
places, of 2,112 in all. Time before first road release is not in the mean delay.

| Source in pinned project | Surface access it used | Requested cars at 07 / 08 / 09 | Served in those hours |
| --- | --- | --- | --- |
| Winthrop homes `p:4869`, 18,690 residents, 1,894 footprints | One Wordsworth Street lane `r:1193`, 2.18 km away | 1,138 / 1,067 / 47 out | 330 / 173 / 306 released |
| Winthrop homes `p:4881`, 3,818 residents | One Coleridge Street lane `r:779`, 1.98 km away | 254 / 221 / 8 out | 65 / 21 / 32 released |
| Seaport jobs `p:5101`, 4,428 jobs | Private airport service lane `r:3669`, 1.54 km away | 1,403 / 1,356 / 65 in | 434 / 484 / 520 arrived |
| Seaport jobs `p:5125`, 1,021 jobs | Same lane, 1.38 km away | 349 / 325 / 13 in | 112 / 145 / 109 arrived |

Pauline Street is 16 m from the Winthrop anchor in the extract, and Black Falcon Avenue
is 33 m from the Seaport anchor. Neither street survives in the compiled archive. The longest
wait before release at Wordsworth was 8,397.9 s. The fresh uncorrected import still gives the same places
and occupancy. It can move the snap onto **closed** airport-perimeter service roads,
for example `r:1698` or `r:900` with `access=no`, because a physical lane counts as a
candidate even when a private car is forbidden on the road. A fresh import alone is
not a solution.

**Airport demand.** Airport places have zero population, jobs and events. Flight schedules
have no link to personal road demand, so there are no separate generated passenger or staff
trips to size against curb lanes. The generic land/building rule did infer 1,503 jobs at
places inside the airport outline, but also 18,242 residents, 9,256 of them at explicitly
mapped terminal places. Terminal E (`63530`), C (`29518154`, `1065712442`) and two
smaller terminal areas have `building=yes` and `aeroway=terminal`. E and C supply
5,388 and 3,770 fake residents. Terminal-origin places alone request 1,180 car trips,
none an airport-passenger leg. Four hangar-tagged contributions also enter the generic
occupancy rule. Ground vehicles are separate airside actors. The combined baseline
and result each record 99 turnarounds, 360 ground visits, 126 served and 189 dropped,
with complete ground metrics identical. The road-only baseline matched every road
outcome, entry and closed visit in the combined baseline.

**Capacity at the map edge.** These are scheduled trips by hour, not counts from detector
loops. Each column shows 07:00–08:00 / 08:00–09:00 / 09:00–10:00. The importer gives an
entry connector a token ceiling of 30/min per mapped lane, not a promise of downstream
junction capacity. The values are retained lane counts, not necessarily distinct open
trajectories from the selected connector.

| Gateway | Entry / exit lanes | Requests from gateway | Requests to gateway | Reached exit |
| --- | ---: | ---: | ---: | ---: |
| `p:4410` Maverick | 0 / 1 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| `p:4412` McClellan/Chaucer | 4 / 3 | 89 / 89 / 2 | 387 / 358 / 19 | 166 / 64 / 70 |
| `p:4417` Condor | 1 / 1 | 4 / 11 / 3 | 56 / 57 / 4 | 15 / 23 / 28 |
| `p:4420` McClellan/Porter/Visconti | 4 / 5 | 57 / 62 / 1 | 366 / 372 / 16 | 166 / 173 / 159 |
| `p:4427` I-90/Ted Williams | 3 / 2 | 52 / 66 / 2 | 281 / 282 / 10 | 128 / 171 / 99 |
| `p:4431` Sumner Street | 2 / 0 | 16 / 19 / 1 | 0 / 0 / 0 | 0 / 0 / 0 |
| `p:4433` Chelsea | 1 / 1 | 7 / 10 / 1 | 59 / 72 / 4 | 26 / 21 / 35 |
| `p:4436` Chelsea | 1 / 1 | 8 / 10 / 0 | 49 / 57 / 3 | 19 / 21 / 19 |
| `p:4439` Bennington | 2 / 2 | 18 / 16 / 2 | 125 / 139 / 7 | 50 / 46 / 49 |
| `p:4442` Bennington | 1 / 1 | 7 / 11 / 0 | 64 / 53 / 7 | 28 / 22 / 29 |
| `p:4445` Saratoga | 1 / 1 | 6 / 12 / 0 | 63 / 50 / 2 | 26 / 19 / 16 |
| `p:4448` Bremen | 1 / 1 | 11 / 7 / 0 | 50 / 63 / 0 | 27 / 19 / 22 |

All 600 trips from gateways released. The three largest sources' maximum waits before
release were 8.2 s, 4.6 s and 3.6 s (McClellan/Chaucer, Porter/Visconti, I-90).
The main two-lane Ted Williams exit originally appeared on 263 / 208 / 8 first route
plans, by scheduled trip hour, and took 132 / 174 / 99 actual entries. It did not
hold the city up. Sumner is signed on Route 1A ramps, but the extract and archive
do not provide separate Sumner or Callahan tunnel carriageways.

| Boston link | Mapped lanes | Baseline entries 07 / 08 / 09 | V1 entries 07 / 08 / 09 |
| --- | ---: | ---: | ---: |
| I-90 inbound tunnel cut `r:2146` | 2 | 35 / 53 / 3 | 35 / 54 / 0 |
| I-90 outbound tunnel cut `r:2149` | 2 | 132 / 174 / 99 | 204 / 296 / 45 |
| Route 1A exit approach `r:1284` | 3 | 116 / 19 / 16 | 162 / 258 / 105 |
| Route 1A surface `r:1946` | 4 | 771 / 646 / 851 | 764 / 935 / 127 |
| Arrivals level `r:1242` | 3 | 39 / 124 / 49 | 34 / 56 / 1 |
| Departures level `r:2398` | 3 | 25 / 142 / 345 | 23 / 61 / 8 |
| Harborside Drive `r:611` | 2 | 850 / 741 / 800 | 184 / 238 / 33 |

For map attribution, every closed road visit supplies elapsed seconds minus travelled
metres / posted speed. This road measure includes retries and excludes visits still open
at cutoff, movements and off-road queues. It is not the engine's completed-trip delay.
Terminal precinct means named Airport/Terminal Road links and non-motorway/ramp links
inside the airport boundary within 125 m of a terminal outline. The signed curb decks
are a subset with `Airport Road - … Level` names. The I-90 portal approaches share an
endpoint with a mapped layer −3 tunnel road. Other airport roads are inside the outline.
The remaining surface network includes the motorway distribution links north of the airport.

| Area | Baseline closed visits, vehicle-s | V1 closed visits, vehicle-s |
| --- | ---: | ---: |
| Local surface network outside airport | 11,783,215 | 1,694,003 |
| Other airport landside | 4,693,636 | 150,400 |
| Terminal precinct, including curbs | 2,960,375 | 27,490 |
| ↳ Signed curb decks, included above | 199,479 | 4,275 |
| Route 1A and signed tunnel approaches | 19,370 | 22,499 |
| Other map-edge gateway roads | 7,861 | 5,690 |
| Ted Williams/I-90 tunnel and underground ramps | 4,539 | 7,059 |
| I-90 tunnel portal approaches | 378 | 309 |
| **Total** | **19,469,373** | **1,907,450** |

| Road class | Baseline vehicle-s | V1 vehicle-s |
| --- | ---: | ---: |
| Secondary | 8,001,993 | 888,016 |
| Residential | 6,439,658 | 517,825 |
| Ramp | 2,002,890 | 211,444 |
| Tertiary | 1,335,319 | 42,465 |
| Service | 723,446 | 5,296 |
| Motorway | 668,871 | 237,803 |
| Primary | 297,197 | 4,603 |

### Lexington Street and recoveries

`r:458` is a one-lane, 196.82 m Lexington Street link to uncontrolled `n:457`. It takes
a left to Lexington Square `r:2504` or straight to `r:461`. The baseline peaks at
28 cars and has repeated full minute samples from shortly after 08:00 onward. The
3,834.5 s stopped-wait record (car 4999) is mainly a follower's wait. Its visit lasted
4,159.1 s, including movement, before it reached the end. Another head, car 1859,
fails at 08:57:27.7. There is just 4.25 m of predicted rear clearance at `r:2504#0`
for its 7.50 m body and gap, with **no** crossing reserve in that refusal; it leads to
a conflict on `r:1333#0>r:617#0`. The 10-second head samples mostly show box or exit-full
refusals. Cars also enter from origin connectors on this street, but the leading bind is
downstream. V1 peaks at 12 cars here and its longest closed Lexington visit is 541.6 s
elapsed. Closed-visit excess on Lexington falls from 152,366 to 7,054 vehicle-s.
The worst stopped visit anywhere moves to Putnam Street.

| Dominant wait on final recovery, TASK-379 method | Trips |
| --- | ---: |
| Physical spillback / no usable crossing pocket | 39 |
| Spillback with usable space before a crossing | 6 |
| Closed dependency cycle | 1 |
| Other junction hold | 1 |
| **Total, four attempts each** | **47** |

The west service/parking-aisle area accounts for 23 final heads. One cycle there was
`r:5621 → r:5637 → r:5646 → r:5621` with less than a car length of room and no crossing
reservation. The Lexington/East Eagle loop also appears in transient cycles. Across all 188
failed-trip recovery attempts, 161 direct holds were physical storage, 11 counted a crossing
reserve, and 16 were other causes. TASK-381 already changed which crossing reserves count.
This trace does not justify changing them again. Scratch has the raw frames and the per-trip
and per-attempt CSVs.

### Corrections and Boston result

- An explicit mapped terminal or hangar is an airside/display feature, not generic
  residential/commercial floor area. The rule uses the feature tags, not a Boston ID or a
  change to OSM.
- When a polygon crop leaves an inferred building group's nearest eligible lane more than
  1 km from its weighted anchor, don't infer commuters on it. Use the existing car-exit
  repair distance, excluding roads closed to the car or underground from the candidate
  snaps. Mapped places, garages, portals, signals and the simulation itself are unchanged
  by the rule. This is not a general rework of the importer’s reachability graph.
- Rebuild Boston's landside from the same extract and polygon with the current importer,
  preserving its pinned TASK-303 airport payload and checking the roads it crosses. The
  other current landside import changes are part of this rebuild. No per-feature exception.
  The before/after test comparison below is of the released bundles, not a single-rule
  counterfactual holding every historical road and parking member fixed.

| Boston, seed 1, combined road and air | Main | V1 |
| --- | ---: | ---: |
| Synthetic people | 12,003 | 5,735 |
| Car trips due | 9,854 | 4,344 |
| Completed vehicle trips | 5,320 | 4,344 |
| Road mean delay | 1,758.5 s | 476.6 s |
| Worst added road visit | 3,834.5 s (`r:458`) | 848.0 s (`r:510`) |
| Gridlocks | 47 | 0 |
| Stalled heads | 1 (`r:1912`) | 0 |
| Queued origin / still driving at 10:00 | 2,112 / 2,375 | 0 / 0 |
| No-route / no-parking | 0 / 0 | 0 / 0 |
| Combined state hash | `2143161588` | `1318406947` |

Mean delay falls 72.9%. Boston was 2,934.5 s over the visit cutoff and now has
**52.0 s of margin** on the strict under-900 s limit, with every other drain condition
met. The after-map’s largest remaining measured source is the `r:1815` surface
motorway queue. The still-unmodeled airline passenger and employee trip generation
and the remaining legal departure checks for small geographically near block snaps
are separate work. There were nine inferred block connectors with no legal departure
in the rebuilt Boston census (80 inferred residents, no jobs). The morning reports
no unroutable trips and does not need a blanket connector or access-graph rewrite.

### Merge-rule comparison

The baseline is pinned `e5163847`. Both Munich recipes (TASK-172's light matrix import
and the full-demand import) were compiled with the exact source from TASK-390's
`e1168505`, this task's base and V1. Each recipe's source-city JSON is identical across
the three versions, and the compiled graph is identical even across the two recipes
(SHA-256 `76d43e10206b1abb2a12878eea89394a9c12770f976b72aaead007f935245974`).
There are no editable roundabout records in those inputs, so TASK-389's editor rule
does not change the compiled graph. The simulation, routing, demand and benchmark
drivers are unchanged. This proves the earlier 48 light and 10 full deterministic
runs carry forward. Fresh V1 spot runs (seed 1 in the four light configurations and
full fixed seed 4) match their measured reference hashes. The entire matrix was not
rerun. All 48 light drains pass, with no sustained ring, no inner-link wait over box
wait, no stalled head and all watched visits below 900 s.

**Munich 0.15, main and result.** The limit is +3% in any configuration.

| Controls | Choice | Mean delay (s) | Difference | Completed | Gridlocks | Drain | Max watched visit (s) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Actuated | off | 640.72 | 0.00% | 63,749 | 1 | 12/12 | 340.0 |
| Actuated | on | 85.60 | 0.00% | 30,622 | 0 | 12/12 | 251.8 |
| Fixed | off | 824.98 | 0.00% | 63,643 | 8 | 12/12 | 270.1 |
| Fixed | on | 124.48 | 0.00% | 30,348 | 0 | 12/12 | 150.3 |

Mean delay in seconds by seed (main and result).

| Seed | Actuated, choice off | Actuated, choice on | Fixed, choice off | Fixed, choice on |
| --- | --- | --- | --- | --- |
| 1 | 643.90 | 92.36 | 837.04 | 126.66 |
| 2 | 601.18 | 78.27 | 813.18 | 117.84 |
| 3 | 720.72 | 78.87 | 807.58 | 128.24 |
| 4 | 595.32 | 81.53 | 820.86 | 117.19 |
| 5 | 651.26 | 79.44 | 824.36 | 130.74 |
| 6 | 703.65 | 89.17 | 863.91 | 118.97 |
| 7 | 582.29 | 79.27 | 782.68 | 120.78 |
| 8 | 664.76 | 89.12 | 788.33 | 131.04 |
| 9 | 625.48 | 93.95 | 963.19 | 132.95 |
| 10 | 629.43 | 81.79 | 844.65 | 127.96 |
| 11 | 609.53 | 84.89 | 764.63 | 113.48 |
| 12 | 661.07 | 98.58 | 789.30 | 127.93 |

**Full Munich, seeds 1–5, choice off.** Cells give completed / mean delay (s) /
worst citywide visit (s) / gridlocks / stalled heads. The limit is +2% per control mode.

| Seed | Fixed | Actuated |
| --- | --- | --- |
| 1 | 3,356 / 1,824.3 / 9,746.8 / 146 / 6 | 3,679 / 1,778.8 / 9,539.7 / 168 / 3 |
| 2 | 3,161 / 1,902.9 / 10,186.3 / 152 / 1 | 3,885 / 1,708.3 / 10,227.6 / 142 / 3 |
| 3 | 3,119 / 2,033.7 / 10,422.7 / 159 / 4 | 3,380 / 1,956.3 / 10,046.7 / 167 / 1 |
| 4 | 3,021 / 1,931.0 / 10,562.1 / 158 / 2 | 3,413 / 1,879.0 / 10,375.9 / 161 / 1 |
| 5 | 3,187 / 1,996.9 / 10,023.3 / 184 / 5 | 3,558 / 1,817.6 / 10,322.6 / 163 / 2 |
| Mean delay (s) | 1,937.76 (0.00%) | 1,827.99 (0.00%) |

**Showcase mornings.** Cells give completed / mean delay (s) / worst visit (s) /
gridlocks / stalled heads. Boston’s row is the road-only replay, which matches the
combined run’s road metrics. All of the showcases pass.

| City | Main | Result | Gate |
| --- | --- | --- | --- |
| Freiburg im Breisgau | 1,530 / 59.2 / 143.7 / 0 / 0 | 1,530 / 59.2 / 143.7 / 0 / 0 | Pass |
| Munich Donnersbergerbrücke | 2,574 / 92.4 / 277.0 / 0 / 0 | 2,574 / 92.4 / 277.0 / 0 / 0 | Pass |
| Sindelfingen A81 | 444 / 17.1 / 90.3 / 0 / 0 | 444 / 17.1 / 90.3 / 0 / 0 | Pass |
| Philadelphia Center City | 4,685 / 155.6 / 566.7 / 0 / 0 | 4,685 / 155.6 / 566.7 / 0 / 0 | Pass |
| Lübeck Altstadt | 2,486 / 125.2 / 85.9 / 0 / 0 | 2,506 / 128.6 / 111.5 / 0 / 0 | Pass |
| York city centre | 1,804 / 85.6 / 140.3 / 0 / 0 | 1,807 / 88.1 / 141.9 / 0 / 0 | Pass |
| London City Airport | 1,998 / 162.2 / 827.0 / 0 / 0 | 1,936 / 238.3 / 643.5 / 0 / 0 | Pass |
| London Heathrow Airport | 4,036 / 217.9 / 674.4 / 0 / 0 | 4,202 / 130.9 / 164.1 / 0 / 0 | Pass |
| Zurich Airport | 4,204 / 122.8 / 219.8 / 0 / 0 | 4,226 / 134.1 / 406.6 / 0 / 0 | Pass |
| Boston Logan Airport | 5,320 / 1,758.5 / 3,834.5 / 47 / 1 | 4,344 / 476.6 / 848.0 / 0 / 0 | Pass |

Freiburg is hash-identical at 59.22 s, inside the 5 s band. London City has the
largest road-delay trade-off (162.2 to 238.3 s), but its worst visit falls below its
old 827.0 s to 643.5 s and it still drains. Heathrow's 36 parking failures and 61
walk-route failures and York's 25 parking failures are unchanged. The road drain
checks use the same 2% parking budget and all their usual criteria.

### Airside, rebuilt archives and verification

Seed 1 with `bench/airside-delay.ts --checks`, Heathrow `--from 6 --to 8` with
default drain, London City full day. Exact input/result comparisons against the
`e5163847` archives give equal reports after ignoring only wall time.

| Airside run | Completed / scheduled | Mean / worst delay (s) | Go-arounds | Overlaps / real runway conflicts | Gridlock |
| --- | ---: | ---: | ---: | ---: | --- |
| Heathrow peak, both | 155 / 188 | 1,776.4 / 5,547.5 | 4 | 0 / 0 | None |
| London City day, both | 150 / 150 | 11.6 / 185.2 | 0 | 0 / 0 | None |

Ran `bench/bundled-cities.ts` for all ten cities. Boston, Heathrow, London City,
Lübeck, York and Zurich changed. Freiburg, Munich, Sindelfingen and Philadelphia
are byte-identical. Boston’s airport payload and all 62 roads it crosses match the
pin. All rebuilt node and junction-group signal programs match main when paired
by node and group membership. No edits to OSM (Boston extract SHA-256 is still
`15b11627ced268c937947f15e9b187e81e8f6e1d2b2f113009049f31bb9fe2c5`).

Updated the four airport archive, compiled graph and startup state pins. The four
flight board pins are unchanged. Boston now also has the archive staleness and
morning drain coverage exercised by the city tier. The two importer regressions
failed before the fixes and pass after them. The crop test covers a distant street,
a closed road and an underground road.

| Command | Final lines |
| --- | --- |
| `npm run check` | `Test Files 312 passed / 1 skipped (313)`, `Tests 2276 passed / 2 skipped (2278)`, `built in 1.61s` |
| `npm run test:city` | `Test Files 77 passed (77)`, `Tests 300 passed / 1 skipped (301)`, `Duration 2175.82s` |
| `npm run test:traffic:light` | `Test Files 2 passed (2)`, `Tests 5 passed / 1 expected fail (6)`, `Duration 182.80s` |
| `npm run test:e2e:light` | `64 passed (4.2m)`, port 5393 |
| Airport startup pins | `Test Files 1 passed (1)`, `Tests 4 passed (4)`, `Duration 64.41s` |
| Targeted `real-places.spec.ts` | `3 passed (10.0m)`, port 5393. Both panel sizes and URLs, Boston 2D and 3D morning. |

Wiring includes the bundle builder, New city listing, browser panel and scene tests,
and archive/startup pins. No new dependency, code copied from upstream, schema
change, signal program, gate threshold or traffic baseline edit. Scratch evidence
under `D:/cityflows-wt/330-pilot/R/t391` includes both coupled map runs, all baseline
recovery chains, compiled hashes, showcase reports and verification logs.

**Pass V1.** Boston joins New city after passing its unchanged morning drain gate.
No second variant was needed.
