# TASK-387 — Freiburg warnings F1 and F2: U-turns at dead-end lot aisles; lanes into a group's inner road

Status: merged 2026-11-28 (`28c02c00`): F1 adds 21 U-turns where the swept design car fits at a mapped two-way aisle end (20 fewer dead-end warnings); F2 keeps lane indices into straight inner roads (`r:1148#4` correct; Zurich's mapped right turn at `n:2365` restored, 493 vehicles). Munich identical, Freiburg 59.2 s unchanged, tram departures unchanged; Zurich showcase 112 to 151 s (queues downstream of the restored turn, traced), still passing; Heathrow airside identical.

## Finding (TASK-207)

TASK-207 held two importer changes for the owner (its branch is gone; rebuild them from the description):
- **F1.** A car at the end of a dead-end lot aisle has no way back. Letting it turn there cut dead ends by 20 in
  Freiburg, 17 in Munich, 45 in Sindelfingen. It moved 13 Munich and 13 Sindelfingen pins and two TASK-164 lot-exit
  tests.
- **F2.** Lane mapping into a junction group's inner road is wrong at `r:1148#4`. The fix shifted later road ids by 2,
  which then halved Freiburg's trams because departure offsets came from a hash of the id. TASK-214 since salts the
  offsets (`src/network/trains.ts` `buildTimetable`), so an id change alone should no longer thin the service.

## Goal

The owner accepted both (2026-11-28). Implement F1 and F2 by rule, rebuild the bundled cities and re-pin.
- F1 follows the lot's aisle geometry (a turn where the aisle end has room for the design car, else the existing
  behaviour); no per-id curation.
- F2: check first that the tram service count and headways do not depend on road ids (a test that renumbers roads and
  compares the timetable apart from offsets); then fix the mapping.

## Scope

`src/importers/**` (lots, lane mapping), `src/network/**` as needed, `src/sim/parking*` if the turn needs it, tests,
bundled-city rebuilds and re-pins. Out of scope: OSM edits, per-id curation, gate floors, `bench/traffic-baseline.json`.

## Gates

- Warning codes before and after for every bundled city (`dead_end`, `parking_no_exit`, `lot_stalls_unreachable`).
- Freiburg tram departures per route unchanged in count; `r:1148#4` lanes correct.
- Traffic merge rule against main (Munich within 3%, full demand within 2% on the mean of seeds 1–5, Freiburg within
  5 s, drain, every showcase passes).
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`.

## Result

**Pass on the first measured candidate.**

Measured against origin/main `23a76314`, which marks TASK-381 merged. The branch includes that
merge. The original assignment base `9eaadc85` is not the traffic reference. No OSM data, per-ID
curation, gate floors, or `bench/traffic-baseline.json` changed.

**F1.** Infer a turn only at a mapped, uncontrolled one-in/one-out end of a two-way lot aisle
shared by no other road, with one car lane each way and no portal or explicit control. Keep the
existing no-turn behaviour for one-way aisles, turns blocked by the lot boundary, exclusions or
existing bays, and ends with a mapped turn restriction. Use the two lane endpoints to build a
forward, tangent semicircle or a three-arc bulb at a minimum radius of 3.5 m. Check the swept
front-bumper body (4.5 × 1.8 m plus the sampling margin) inside the owning lot. The importer
persists an inferred allow rule and the compiler supplies the ordinary U-turn movement, so it
is available to lane routing and existing lot circulation without a separate parking sim path.
If the lot is dropped, its inferred turn is dropped too. The body dimensions come from
`src/sim/params.ts` and the front-bumper convention from Architecture §8, Parking manoeuvres.

**F2.** Group exit directions still determine which arrows may enter an inner road. If multiple
directions share a straight inner link with the same lane count, keep the lane index at entry
instead of packing the marked lanes left over deferred/unmarked lanes. No new IDs are needed
for the rule itself. TASK-207's old Freiburg case mapped `r:1148#4` to `r:1149#2`; the signal lane
pass then suppressed the crossed movement. The synthetic test recreates that case. In the current
archive the same error appears at `n:766`, where `r:1362#3` now enters `r:767#3` instead of
`r:767#2`. TASK-234
had already moved the two seams out of the Hauptbahnhof group, so the current bundled chain is
`r:1148#4 → r:1149#4 → r:2153#0` before and after. A city test protects that chain. Before changing
the lane mapping, the Freiburg tram test shifted roads and rail nodes by 2 to model allocation
after two extra roads. The phase offsets changed, but the same eight routes ran twice per 720 s,
each with a 360 s headway. No timetable code changed.

### Bundled diagnostics

Counts are `dead_end` / `parking_no_exit` / `lot_stalls_unreachable`. Boston was rebuilt through
the builder’s pinned-archive path and remains held out of the showcase panel.

| City | main | TASK-387 | F1 turns |
| --- | --- | --- | --- |
| Freiburg | 14 / 8 / 12 | 14 / 8 / 12 | 0 |
| Munich | 28 / 3 / 8 | 28 / 3 / 8 | 0 |
| Sindelfingen | 61 / 3 / 8 | 61 / 3 / 8 | 0 |
| Philadelphia | 50 / 4 / 12 | 50 / 4 / 12 | 0 |
| Lübeck | 107 / 8 / 10 | 106 / 8 / 10 | 1 |
| York | 40 / 2 / 16 | 39 / 2 / 16 | 1 |
| London City Airport | 28 / 2 / 18 | 27 / 2 / 18 | 1 |
| Heathrow | 244 / 2 / 41 | 229 / 2 / 42 | 15 |
| Zurich Airport | 112 / 15 / 36 | 110 / 9 / 36 | 3 |
| Boston Logan | 57 / 5 / 20 | 57 / 5 / 20 | 0 |

All 21 inferred movements compile. Their swept bodies stay inside retained owning lots and clear
of generated bays. Heathrow has one newly reported lot, N 4 Staff Parking (`pk:11444`).
Its capacity stays at 24 bays, and six now lack an entry or exit path.

### Freiburg tram departures

Numbers in seconds from the start of the timetable period. The IDs are unchanged in the rebuilt project.

| Route | main | TASK-387 |
| --- | --- | --- |
| `tram:rn:12238>rn:12221` | 2 (99.00, 459.00) | 2 (99.00, 459.00) |
| `tram:rn:12879>rn:12221` | 2 (205.83, 565.83) | 2 (205.83, 565.83) |
| `tram:rn:12223>rn:12556` | 2 (320.00, 680.00) | 2 (320.00, 680.00) |
| `tram:rn:12512>rn:12572` | 2 (201.00, 561.00) | 2 (201.00, 561.00) |
| `tram:rn:12044>rn:12510` | 2 (201.00, 561.00) | 2 (201.00, 561.00) |
| `tram:rn:12512>rn:12877` | 2 (241.00, 601.00) | 2 (241.00, 601.00) |
| `tram:rn:12879>rn:12510` | 2 (313.00, 673.00) | 2 (313.00, 673.00) |
| `tram:rn:12223>rn:12221` | 2 (151.00, 511.00) | 2 (151.00, 511.00) |

The period stays at 720 s and the timetable hash stays `773256d9`.

### Rebuilds and re-pins

Ran the full `bench/bundled-cities.ts` builder. Six archives changed. Munich, Sindelfingen,
Philadelphia and pinned Boston were byte-identical. The two TASK-164 lot-exit tests keep their
original expectations.

| City | `city.json` SHA-256 prefix before → after | Change |
| --- | --- | --- |
| Freiburg | `2196f2e5` → `8b98f2d1` | F2 at n:766. The 10:00 state hash stays `3430388558`. |
| Heathrow | `7a6f50fd` → `b79cfc6e` | 15 F1 turns and one F2 lane assignment. |
| London City Airport | `33e25c09` → `3a878621` | One F1 turn. |
| Lübeck | `b5a917ca` → `7c419d7b` | One F1 turn. |
| York | `dec72c7b` → `e092f255` | One F1 turn. F2 changes access at an inner link and three late road/portal allocations shift later IDs. |
| Zurich Airport | `e912974f` → `2ef6e0d9` | Three F1 turns. F2 changes connected access and later allocations by 17 IDs, including one more place. |

Re-pinned Freiburg's `city.json` assertion in `freiburg.city.test.ts`, and the archive,
compiled graph and changed startup state assertions for the three airports. No flight-board
hash changed. Zurich's remote tug test now selects the same mapped stand by its reference
`I02` instead of its former generated ID `st:21356`. The rebuild moved it to `st:21373`
without moving the stand itself. The route assertion and thresholds are unchanged.

| Airport | Archive SHA-256 prefix before → after | Graph SHA-256 prefix before → after | Loaded state before → after | First minute before → after |
| --- | --- | --- | --- | --- |
| Heathrow | `7ef57ec8` → `82630ca3` | `01d51ca2` → `f90593de` | `3553834081` unchanged | `2497667952` → `3561608716` |
| London City Airport | `2c0b4f9c` → `df327f24` | `b1e9997f` → `043adeae` | `193940800` unchanged | `483806754` → `3171710865` |
| Zurich Airport | `95a573d6` → `49604755` | `51e86d3f` → `e6d57501` | `1233058347` → `214537548` | `2685203968` → `304110201` |

### Test tiers

| Command | Final lines |
| --- | --- |
| `npm run check` | 309 files passed, one skipped. 2,253 tests passed, two skipped. Vite built in 1.55 s. |
| `npm run test:city` | 77 files passed. 294 tests passed, one skipped (1,511.54 s). |
| `npm run test:traffic:light` | Two files passed. Five tests passed, one expected fail (227.00 s). |
| `npm run test:e2e:light` | 63 passed (4.1 m), on port 5393. |
| Airport startup and board pins | Four passed (60.02 s). |

The first city tier had one stale selector for Zurich's stand I02. The focused test and the
full city tier both passed after switching the selector to the stand's reference. No model
variant or gate change was needed for the re-pin.

### Traffic verification

Main and the branch were run independently on all 48 Munich 0.15 combinations and all ten
full-demand combinations. The imported city and compiled network fingerprints match. All
paired runs match on state hash, delay, completions, and gridlocks. The 0.15 drain criterion
holds on both trees for all 48 runs. The full-demand rows report gridlocks and stalled heads
but are judged on their five-seed mean delay. The Freiburg seed-1 gate and both extra seeds
have unchanged state hashes.

All nine showcases pass. Zurich is the one sizeable trade-off, with 38.04 s more mean delay and
82 fewer completions, with zero gridlocks and a worst single visit of 263 s. York improves its
worst visit from 175 s to 96 s and completes four more trips.

### Showcase mornings

Seed 1, 0.15, choice on and bundled controls. Cells are mean delay (s) / completed / gridlocked / worst wait added on a single road visit (s) / gate.

| City | main | TASK-387 |
| --- | --- | --- |
| Freiburg | 59.63 / 1528 / 0 / 140 / pass | 59.63 / 1528 / 0 / 140 / pass |
| Munich | 97.60 / 2573 / 0 / 370 / pass | 97.60 / 2573 / 0 / 370 / pass |
| Sindelfingen | 17.15 / 444 / 0 / 90 / pass | 17.15 / 444 / 0 / 90 / pass |
| Philadelphia | 149.31 / 4695 / 0 / 375 / pass | 149.31 / 4695 / 0 / 375 / pass |
| Lübeck | 125.47 / 2487 / 0 / 180 / pass | 125.47 / 2487 / 0 / 180 / pass |
| York | 85.35 / 1799 / 0 / 175 / pass | 85.06 / 1803 / 0 / 96 / pass |
| London City Airport | 209.72 / 1998 / 0 / 712 / pass | 209.72 / 1998 / 0 / 712 / pass |
| Heathrow | 213.69 / 4048 / 0 / 861 / pass | 213.69 / 4048 / 0 / 861 / pass |
| Zurich Airport | 112.16 / 4278 / 0 / 247 / pass | 150.20 / 4196 / 0 / 263 / pass |

### Zurich trace

F2 alone reproduced the regression. The isolated archives were built with
`bench/bundled-cities.ts` in a scratch worktree, with the import cache disabled. With both rules
disabled, the archive was byte-identical to main `23a76314`. The traced runs use seed 1, 0.15,
choice on and bundled controls, from 07:00 to 10:00.

| Variant | Mean delay (s) | Completed | Gridlocked | Worst road visit (s) | State hash | Gate |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Main `23a76314` | 112.16 | 4278 | 0 | 246.9 | `78803309` | Pass |
| F1 only | 112.16 | 4278 | 0 | 246.9 | `78803309` | Pass |
| F2 only | 150.20 | 4196 | 0 | 262.9 | `71951946` | Pass |
| F1 + F2 (bundled rerun) | 150.20 | 4196 | 0 | 262.9 | `71951946` | Pass |

No vehicle used any of the three F1-only U-turns in this morning. F1-only matched main's
road and node traces, and F1 + F2 matched F2-only. Total delay over completed trips rose
from 479,833 to 630,223 vehicle-seconds (+150,390).

**The recovered movement is legal.** At `n:2365`, OSM way 257163072 is a two-lane section of
Flughafenstrasse marked `through|slight_right`, continuing along the same way over the 2.2 m
inner road. Main compacted the marked right lane `r:3013#1` into `r:3014#0`, which has no
movement to Butzenbüelstrasse and no room for a lane change. The compiler marked the
entry movement never-green. F2 preserves the right lane
(`r:3013#1 → r:3014#1`), which already feeds `r:2992#0` at `n:2990`. The group adds a
green for this chain, which carried 493 vehicles against zero on main. The existing Tor 101
ramp chain `r:2364#0 → r:3014#1 → r:2992#0` stays legal and carried 138 → 146 vehicles into
the group. Both chains use the same exit lane. The separate `r:3002` ramp was unused in both
runs. No lot aisle or road access tag was involved in the restored movement.

**The queue backs up along both approaches.** The run logged elapsed road-visit time less
the speed-limit time for the distance driven, counting visits that ended by 10:00.
The five largest increases account for 77% of the additional measured road-visit excess.
The roads, turns and controls at these sites were unchanged.

| Road and downstream node | Visits, main → F2 | Main (vehicle-s) | F2 (vehicle-s) | Added (vehicle-s) |
| --- | ---: | ---: | ---: | ---: |
| `r:2996` Flughafenstrasse, `n:2995` | 9 → 502 | 23.4 | 54,454.3 | 54,430.9 |
| `r:1061` Tor 101 ramp, `n:1060` | 611 → 614 | 331.6 | 23,637.1 | 23,305.5 |
| `r:3040` Flughafenstrasse, `n:3041` | 9 → 502 | 43.9 | 20,768.0 | 20,724.1 |
| `r:4041` Tor 101 ramp, `n:1121` | 611 → 614 | 375.9 | 11,302.6 | 10,926.7 |
| `r:1123` Tor 101 ramp, `n:1122` | 611 → 614 | 1,172.4 | 11,078.9 | 9,906.5 |
| `r:4956` Werftstrasse, `n:4372` | 484 → 454 | 2,636.4 | 12,167.8 | 9,531.5 |

The top five nodes below rank actual stopped time on approaches with a planned movement.
This is a subset of delay on the roads, not a second quantity to add to the road table.

| Node | Main → F2 (stopped vehicle-s) | Added (vehicle-s) | Movements contributing most |
| --- | ---: | ---: | --- |
| `n:2995` | 0 → 15,790 | 15,790 | `r:2996#0 → r:3040#1` |
| `n:3041` | 108 → 13,433 | 13,325 | `r:3040#1 → r:3950#1` |
| `n:1122` | 57 → 6,322 | 6,264 | `r:1123#1 → r:3080#0` and `r:1123#1 → r:2364#0` |
| `n:4372` | 290 → 6,458 | 6,167 | `r:4956#0 → r:4965#0` |
| `n:4` | 159 → 6,153 | 5,994 | `r:4965#0 → r:7#0` |

On Flughafenstrasse, the formerly unused `r:3040#1 → r:3950#1 → r:3013#1` approach
now feeds all 493 crossings of the repaired chain. At `n:3041` the trace records both red
and full-exit denials on that approach. `n:2995` is an uncontrolled seam, so the queue
there is spillback. The unchanged Tor 101 ramp has almost the same throughput along
`r:1061#0 → r:4041#1 → r:1123#1`, but both branches of its fork wait for exit space.
Its `r:3080` branch leads back to the signal at `n:3041`, and `r:2364` now shares the
green schedule at `n:2365`. The repaired node itself adds 2,222 stopped vehicle-seconds,
much less than the spillback on its approaches. The Werftstrasse queue also grows on
existing movements despite fewer visits to `r:4956`, with head-denial time for full exits
on `r:4956#0 → r:4965#0` increasing from 246 to 1,325 s.

The public reachability change also adds four map-entry connectors on existing roads
(`r:847`, Birchstrasse, `r:4704`, Breitistrasse, `r:2602`, Schaffhauserstrasse, and the
`r:3071` A51 ramp). From their connector positions, the real lane-change reachability
check goes from false to true for each road, with public access unchanged. They issued
108 departures, 76 of which used the recovered chain. The other 417 users came from
existing origins. Gateway pairing adds 108 synthetic residents
(4,966 → 5,074 total) and shifts the IDs of 331 existing places. The demand generator
keys per-person draws to home IDs. Matching a residential home by geography and resident
ordinal, 4,099 of 4,564 get a different workplace, so the two primary runs have the same
seed but not the same trip list. Of the 82 fewer completions, 77 are explained by fewer
released vehicle trips (4,288 → 4,211) and five by additional parking failures (6 → 11).
Both runs have four vehicle trips still in the system at 10:00.

**Matched-input replay.** Applying only the corrected lane and its green to main's city
in memory, with main's gateways, parking, population and all 9,894 scheduled requests
held fixed (trip-input SHA-256 `e6830b96…`), produced **173.13 s / 4,071 completed /
zero gridlocks**. The recovered chain carried 414 vehicles. The same Flughafenstrasse
approach and Tor 101 ramp were the three largest road increases, and choice shifted
208 person starts from car to walking or transit. The rebuilt inputs are not needed for
the slowdown. In this seed they lessen it relative to the matched-input replay.

**Decision.** Keep F2. Allowing the mapped turn exposes a real capacity trade-off in the
simulation, not a wrong lane or access result. No product code, bundles, thresholds or
pins changed in this follow-up, so the full city tier was not rerun. The raw archives,
traces and comparison logs are in `D:/cityflows-wt/330-pilot/R/t387/zurich`.

Freiburg's rerun passes at 59.63 s / 1,528 completed / zero gridlocks, with state hash
`3430388558`. Fresh Munich imports in each worktree match in both input configurations
(city SHA-256 prefixes `eb4fad63` at 0.15 and `8dd06c81` for full demand, compiled
`73ec053c` in both). The bundled Munich archive also matches (`bee3a718`).
`npm run check` passed with 309 test files and 2,253 tests passing (one file and two
tests skipped), and Vite built in 1.39 s. All four existing airport startup and flight
board pins passed in 55.08 s.

### Merge-rule summary

| Configuration | main (s) | TASK-387 (s) | TASK-387 Δ | TASK-387 gate |
| --- | --- | --- | --- | --- |
| 0.15, actuated, choice off | 633.06 | 633.06 | +0.00% | pass |
| 0.15, actuated, choice on | 88.22 | 88.22 | +0.00% | pass |
| 0.15, fixed, choice off | 812.98 | 812.98 | +0.00% | pass |
| 0.15, fixed, choice on | 125.35 | 125.35 | +0.00% | pass |
| Full demand, actuated | 1849.54 | 1849.54 | +0.00% | pass |
| Full demand, fixed | 1931.14 | 1931.14 | +0.00% | pass |
| Freiburg showcase | 59.63 | 59.63 | +0.00 s | pass |

Munich 0.15 cells below are delay (s) / completed / gridlocked / drain (1 pass, 0 fail).

**Actuated, choice off.**

| Seed | main | TASK-387 |
| --- | --- | --- |
| 1 | 590.15 / 5311 / 1 / 1 | 590.15 / 5311 / 1 / 1 |
| 2 | 706.36 / 5311 / 0 / 1 | 706.36 / 5311 / 0 / 1 |
| 3 | 652.56 / 5312 / 0 / 1 | 652.56 / 5312 / 0 / 1 |
| 4 | 564.76 / 5313 / 0 / 1 | 564.76 / 5313 / 0 / 1 |
| 5 | 634.76 / 5312 / 1 / 1 | 634.76 / 5312 / 1 / 1 |
| 6 | 613.85 / 5312 / 1 / 1 | 613.85 / 5312 / 1 / 1 |
| 7 | 684.94 / 5313 / 0 / 1 | 684.94 / 5313 / 0 / 1 |
| 8 | 670.73 / 5312 / 0 / 1 | 670.73 / 5312 / 0 / 1 |
| 9 | 668.00 / 5313 / 0 / 1 | 668.00 / 5313 / 0 / 1 |
| 10 | 634.92 / 5312 / 0 / 1 | 634.92 / 5312 / 0 / 1 |
| 11 | 586.36 / 5313 / 0 / 1 | 586.36 / 5313 / 0 / 1 |
| 12 | 589.38 / 5313 / 0 / 1 | 589.38 / 5313 / 0 / 1 |

- main: drain 12/12, max ring 0 s, max loop visit 355 s, inner over box or stalled heads 0.
- TASK-387: drain 12/12, max ring 0 s, max loop visit 355 s, inner over box or stalled heads 0.

**Actuated, choice on.**

| Seed | main | TASK-387 |
| --- | --- | --- |
| 1 | 97.60 / 2573 / 0 / 1 | 97.60 / 2573 / 0 / 1 |
| 2 | 77.74 / 2530 / 0 / 1 | 77.74 / 2530 / 0 / 1 |
| 3 | 92.54 / 2550 / 0 / 1 | 92.54 / 2550 / 0 / 1 |
| 4 | 78.96 / 2556 / 0 / 1 | 78.96 / 2556 / 0 / 1 |
| 5 | 87.54 / 2544 / 0 / 1 | 87.54 / 2544 / 0 / 1 |
| 6 | 83.97 / 2616 / 0 / 1 | 83.97 / 2616 / 0 / 1 |
| 7 | 78.39 / 2558 / 0 / 1 | 78.39 / 2558 / 0 / 1 |
| 8 | 96.64 / 2544 / 0 / 1 | 96.64 / 2544 / 0 / 1 |
| 9 | 90.99 / 2486 / 0 / 1 | 90.99 / 2486 / 0 / 1 |
| 10 | 93.15 / 2515 / 0 / 1 | 93.15 / 2515 / 0 / 1 |
| 11 | 86.48 / 2601 / 0 / 1 | 86.48 / 2601 / 0 / 1 |
| 12 | 94.61 / 2561 / 0 / 1 | 94.61 / 2561 / 0 / 1 |

- main: drain 12/12, max ring 0 s, max loop visit 210 s, inner over box or stalled heads 0.
- TASK-387: drain 12/12, max ring 0 s, max loop visit 210 s, inner over box or stalled heads 0.

**Fixed, choice off.**

| Seed | main | TASK-387 |
| --- | --- | --- |
| 1 | 674.60 / 5302 / 3 / 1 | 674.60 / 5302 / 3 / 1 |
| 2 | 799.43 / 5309 / 2 / 1 | 799.43 / 5309 / 2 / 1 |
| 3 | 747.13 / 5306 / 0 / 1 | 747.13 / 5306 / 0 / 1 |
| 4 | 805.71 / 5313 / 0 / 1 | 805.71 / 5313 / 0 / 1 |
| 5 | 800.04 / 5311 / 0 / 1 | 800.04 / 5311 / 0 / 1 |
| 6 | 1012.06 / 5286 / 2 / 1 | 1012.06 / 5286 / 2 / 1 |
| 7 | 843.12 / 5301 / 0 / 1 | 843.12 / 5301 / 0 / 1 |
| 8 | 820.14 / 5300 / 1 / 1 | 820.14 / 5300 / 1 / 1 |
| 9 | 789.32 / 5300 / 0 / 1 | 789.32 / 5300 / 0 / 1 |
| 10 | 858.44 / 5296 / 0 / 1 | 858.44 / 5296 / 0 / 1 |
| 11 | 829.34 / 5296 / 2 / 1 | 829.34 / 5296 / 2 / 1 |
| 12 | 776.48 / 5306 / 0 / 1 | 776.48 / 5306 / 0 / 1 |

- main: drain 12/12, max ring 0 s, max loop visit 271 s, inner over box or stalled heads 0.
- TASK-387: drain 12/12, max ring 0 s, max loop visit 271 s, inner over box or stalled heads 0.

**Fixed, choice on.**

| Seed | main | TASK-387 |
| --- | --- | --- |
| 1 | 129.83 / 2545 / 0 / 1 | 129.83 / 2545 / 0 / 1 |
| 2 | 115.87 / 2498 / 0 / 1 | 115.87 / 2498 / 0 / 1 |
| 3 | 125.05 / 2530 / 0 / 1 | 125.05 / 2530 / 0 / 1 |
| 4 | 119.83 / 2538 / 0 / 1 | 119.83 / 2538 / 0 / 1 |
| 5 | 131.16 / 2535 / 0 / 1 | 131.16 / 2535 / 0 / 1 |
| 6 | 129.06 / 2591 / 0 / 1 | 129.06 / 2591 / 0 / 1 |
| 7 | 121.31 / 2522 / 0 / 1 | 121.31 / 2522 / 0 / 1 |
| 8 | 131.18 / 2520 / 0 / 1 | 131.18 / 2520 / 0 / 1 |
| 9 | 139.18 / 2469 / 0 / 1 | 139.18 / 2469 / 0 / 1 |
| 10 | 121.24 / 2502 / 0 / 1 | 121.24 / 2502 / 0 / 1 |
| 11 | 112.05 / 2580 / 0 / 1 | 112.05 / 2580 / 0 / 1 |
| 12 | 128.44 / 2536 / 0 / 1 | 128.44 / 2536 / 0 / 1 |

- main: drain 12/12, max ring 0 s, max loop visit 168 s, inner over box or stalled heads 0.
- TASK-387: drain 12/12, max ring 0 s, max loop visit 168 s, inner over box or stalled heads 0.

Munich full-demand cells below are delay (s) / completed / gridlocked / stalled heads.

**Full demand, actuated, choice off.**

| Seed | main | TASK-387 |
| --- | --- | --- |
| 1 | 1704.64 / 3544 / 150 / 3 | 1704.64 / 3544 / 150 / 3 |
| 2 | 1943.15 / 3641 / 140 / 1 | 1943.15 / 3641 / 140 / 1 |
| 3 | 1998.12 / 3358 / 176 / 1 | 1998.12 / 3358 / 176 / 1 |
| 4 | 1761.59 / 3151 / 160 / 1 | 1761.59 / 3151 / 160 / 1 |
| 5 | 1840.18 / 3834 / 172 / 0 | 1840.18 / 3834 / 172 / 0 |

**Full demand, fixed, choice off.**

| Seed | main | TASK-387 |
| --- | --- | --- |
| 1 | 1763.94 / 3265 / 166 / 5 | 1763.94 / 3265 / 166 / 5 |
| 2 | 2021.09 / 3200 / 160 / 2 | 2021.09 / 3200 / 160 / 2 |
| 3 | 1968.11 / 3147 / 164 / 3 | 1968.11 / 3147 / 164 / 3 |
| 4 | 1896.21 / 3134 / 136 / 7 | 1896.21 / 3134 / 136 / 7 |
| 5 | 2006.35 / 3468 / 152 / 4 | 2006.35 / 3468 / 152 / 4 |

Freiburg cross-check, seed 1 is the showcase gate. Delay (s) / completed / gridlocked / stalled heads.

| Seed | main | TASK-387 |
| --- | --- | --- |
| 1 | 59.63 / 1528 / 0 / 0 | 59.63 / 1528 / 0 / 0 |
| 2 | 57.20 / 1504 / 0 / 0 | 57.20 / 1504 / 0 / 0 |
| 3 | 61.60 / 1527 / 0 / 0 | 61.60 / 1527 / 0 / 0 |

The result is recorded against the measured code and test revision `06b1ca63`. The raw runs,
rebuild output and tier logs are in `D:/cityflows-wt/330-pilot/R/t387`. The branch was not pushed
or merged to main.

### Re-check on main (TASK-385, 386)

Merged origin/main `66a4f0e1`, including TASK-382/383, and rebuilt all ten real bundles with
`bench/bundled-cities.ts` and the import cache disabled. The six archive conflicts (Freiburg,
Lübeck, York, London City, Heathrow and Zurich) were resolved by those builds. Munich,
Sindelfingen, Philadelphia and pinned Boston are byte-identical to main. The three test
conflicts were resolved with values from rerunning the combined Freiburg and airport pins.
No OSM data, per-ID curation, gate floors or traffic baseline changed.

Freiburg matches main at 59.22 s mean delay, 1,530 completed trips, zero gridlocks and
state `2977102306` (0.00 s difference against the 5 s allowance). Its only canonical change
from main is the lane turn at `n:766`. Munich matches main byte for byte as a bundle
(SHA-256 `a4b1d669ac83…`), and the fresh canonical import hashes match at 0.15
(`cebbe4e50c64…`) and full demand (`a8dd08a9fc4e…`). Both compiled inputs match
(`76d43e10206b…`). Zurich still maps the right lane at `n:2365` to the right lane of the
inner link.

The three airport showcase mornings pass at seed 1, 0.15 demand, choice on, with zero
gridlocks and no stalled heads. London City measured 162.22 s mean delay, 1,998 completions
and an 827.0 s worst road visit. Heathrow measured 217.93 s, 4,036 and 674.4 s. Zurich
measured 151.33 s, 4,187 and 384.8 s.

Freiburg's actual timetable still matches main's existing pin `427b4cee`. TASK-385's new
rail IDs changed departure offsets, and track reservations now delay some departures in
both trees. The renumbering test checks that changing road IDs alone leaves the actual
timetable unchanged, and that shifting the later rail IDs also preserves eight routes and
two departures per route every 720 s at the same requested 360 s headway. The latter shift
can change the actual gaps as departures wait for a free track. No timetable code changed.

Pin values below are old main `66a4f0e1`, old branch `1c10db35` and the combined build.
SHA-256 values are shown by prefix. Boston retains main's graph and startup pins, and all
four flight-board pins are unchanged.

| Pin | Old main | Old branch | Combined |
| --- | --- | --- | --- |
| Freiburg city.json | `a7371d1392cc` | `8b98f2d17ae6` | `8425ae84a767` |
| Freiburg 10:00 state | `2977102306` | `3430388558` | `2977102306` |
| Freiburg tram timetable | `427b4cee` | `773256d9` | `427b4cee` |
| London City archive | `9822ff33c7d4` | `df327f24eb28` | `72af16503857` |
| London City compiled graph | `0fb645d586d0` | `043adeae0a43` | `5f511b467a0f` |
| London City loaded / 60 s state | `193940800 / 721176118` | `193940800 / 3171710865` | `193940800 / 3086884593` |
| Zurich archive | `23f765ad47d4` | `496047556cff` | `60460336a423` |
| Zurich compiled graph | `9d1c4c5feffe` | `e6d57501b34f` | `c95478ad9260` |
| Zurich loaded / 60 s state | `3333416462 / 3010772661` | `214537548 / 304110201` | `2526024612 / 3670909037` |
| Heathrow archive | `0e7f6e28989c` | `82630ca30ea0` | `91b0a699b444` |
| Heathrow compiled graph | `a72a3d66e0f5` | `f90593de4c5d` | `56b0235292bb` |
| Heathrow loaded / 60 s state | `573402987 / 2167168041` | `3553834081 / 3561608716` | `573402987 / 407978325` |
| Boston compiled graph | `2d37c2c366d9` | `f791087703cd` | `2d37c2c366d9` |
| Boston loaded / 60 s state | `3509028583 / 4266511212` | `3509028583 / 2439037447` | `3509028583 / 4266511212` |

All requested tiers passed. `npm run check` passed 2,263 tests and built in 1.63 s. The
airport pin test passed all four cases. `test:city` passed 298 tests with one skipped
after the tram-test correction. `test:traffic:light` passed five with one expected fail,
and `test:e2e:light` passed all 63 on port 5393. Logs and full hashes are in
`D:/cityflows-wt/330-pilot/R/t387/recheck`.
