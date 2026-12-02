# Gates of generated cities, phase 1 (TASK-465)

2026-12-02, base `96a35003`. Phase 1 only: the test design and the harness, with no generator. Phase 2 onward waits for
TASK-461. Nothing in `src/` changed; no existing gate, pin or archive moved.

## What is built

- `bench/gc-gates.ts`: a source makes a city from a seed. `GenerateStreets = (options, seed) => OSM XML` is the hook TASK-461
  fills (`generators`, empty today; a pattern registers `generate` and its `importOptions`); the importer reads the XML
  afresh. `town` and `grid5x5` are sources built past the importer. One process a row (city seed, demand seed equal), at
  most 3 at once: import, hashes, the geometry audit read per road or junction, `fork-lanes`, the morning at 0.15 with the
  worst visit over every road (the observer of `bundled-cities.city.test.ts`, as `visitWatch`), reach, time. `--repeat`
  makes each seed again in a second process (rule 2). `--bars` writes `bench/gc-bars.json` from the four German cities as
  bundled, in 20 s.
- `bench/gc-table.ts`: rules 1 to 6 judged on each row and on each source, and the table (`<out>/table.md`).
- `npm run gc-gates -- <out dir> [--source town,grid5x5 | <pattern>@<roads>] [--seeds 1-5] [--repeat] [--jobs 3]`.
- `tests/city/T465-gates.city.test.ts` (city tier, about 20 s here): "the table adds up and repeats" (grid5x5: the row equals
  `probeMorning` and the audit's totals, twice the same; verdicts and table); "a plan in two pieces on purpose fails rule 1"
  (a stub generator in TASK-461's shape writes two 3 by 3 grids of 150 m blocks at 54.5 N 6.5 E: one piece passes rule 1,
  two fail it with 2 components and half the roads disconnected); "a bundled city's audit read per road equals its totals
  divided" (Freiburg, about 10 s).

## The rules as built

| Rule | Bar | Each run or mean | How it is read |
|---|---|---|---|
| 1 Import | no error, no `road_too_short`, one lane component, no disconnected road, no `osm_unsupported_tag` | each | importer and compile diagnostics; components of lanes joined by movements and lane changes (as `disconnected_component`); a road is disconnected with any lane outside the largest |
| 2 Repeat | XML and `City` hash equal in a second process | each | sha256 of the XML and of `JSON.stringify(city)`; the pins (one a pattern, smallest size) come in phase 2 |
| 3 Geometry | each gated column at or below the worst German city per 1,000 roads or junctions; maxima at or below the worst maximum; forks **0** | each | table below; inventories reported, not gated |
| 4 Morning | gridlocked 0, no route 0, worst visit under 900 s; failed under 2% of local arrivals | each; failed share on the mean of a source's runs | `probeMorning` at 0.15, 07:00 to 10:00, mode choice on, demand seed = city seed |
| 5 Reach | every place by car; every place on the walk graph in its core; every bus stop on a lane that allows buses, reached and leaving | each | `carService.served` both ways against one two-way gateway (the engine's `no_route` rule); `probeWalk` places outside the core; lane reach from that gateway |
| 6 Time | generate under 2 s; at the default size (1,000 roads) import at most **1.0** of Freiburg's cold import (R) | each | Freiburg's polygon import (`freiburgOptions`, no cache) in its own process at the start of the run, alone |

Seeds: city seeds 1 to 5, demand seed equal. Sizes: the default (1,000 roads) and the largest offered, as `<pattern>@<roads>`.

## The German bars (rule 3), per road or junction

The four cities as bundled (`openBundled`, the city's own marking theme, as `geometry-audit --bundled`). A road is a compiled
road; a junction is a node or junction group the audit draws where three or more road ends meet. The `fork-lanes` counts
are TASK-465's (10 of 1,017, 8 of 886, 4 of 926, 3 of 1,513).

| Measure | Read | Freiburg | Munich | Sindelfingen | Lübeck | Bar |
|---|---|---|---|---|---|---|
| roads, junctions | | 1017, 253 | 886, 236 | 926, 284 | 1513, 473 | |
| fork-lanes outside 2 m (roads) | per 1,000 roads | 9.83 (10) | 9.03 (8) | 4.32 (4) | 1.98 (3) | **0** (worst 9.83) |
| widthMaxM | max | 10.5 | 4.98 | 6.28 | 8.57 | **10.5** |
| widthP95M | max | 0.101 | 0.033 | 0.055 | 0.115 | **0.115** |
| widthRoadsOver5cm | per 1,000 roads | 365 | 316 | 392 | 410 | **410** |
| widthExcludedM | per 1,000 roads | 1586 | 1206 | 576 | 357 | **1586** |
| gapMaxM | max | 0.015 | 0.062 | 0.37 | 1.54 | **1.54** |
| gapPairs | inventory, not gated | 219 | 340 | 372 | 585 | - |
| gapPairsOver2cm | per 1,000 roads | 0 | 4.51 | 2.16 | 1.98 | **4.51** |
| foldBackSteps | per 1,000 roads | 1.97 | 0 | 0 | 0.661 | **1.97** |
| foldBackStepM | per 1,000 roads | 1.44 | 0 | 0 | 0.007 | **1.44** |
| foldCrossings | per 1,000 roads | 0 | 0 | 0 | 0.661 | **0.661** |
| foldCusps | per 1,000 roads | 1.97 | 0 | 1.08 | 2.64 | **2.64** |
| throughFarM | max | 1.78 | 4.12 | 3.06 | 5.93 | **5.93** |
| throughNearM | max | 1.50 | 3.65 | 0.697 | 1.29 | **3.65** |
| throughLaneM | max | 1.74 | 4.06 | 7.48 | 4.70 | **7.48** |
| throughNodes | inventory, not gated | 178 | 169 | 147 | 282 | - |
| throughNodesOver10cm | per 1,000 junctions | 119 | 67.8 | 77.5 | 101 | **119** |
| overlapM2 | per 1,000 roads | 12.0 | 156 | 242 | 159 | **242** |
| overlapPairs | per 1,000 roads | 7.87 | 22.6 | 46.4 | 31.7 | **46.4** |
| junctionSelfX | per 1,000 junctions | 0 | 0 | 0 | 0 | **0** |
| bulgeM2 | per 1,000 junctions | 38.1 | 72.0 | 391 | 52.9 | **391** |
| outlineBulgeM2 | per 1,000 junctions | 38.1 | 72.0 | 391 | 52.9 | **391** |
| bulgeNodes | per 1,000 junctions | 39.5 | 29.7 | 66.9 | 31.7 | **66.9** |
| joinGapMaxM | max | 1.70 | 0.315 | 3.00 | 0.719 | **3.00** |
| joinsOver5cm | per 1,000 junctions | 285 | 38.1 | 49.3 | 57.1 | **285** |
| markingMaxM | max | 0.224 | 0.011 | 0.009 | 0.01 | **0.224** |
| markingLinesOver5cm | per 1,000 roads | 1.97 | 0 | 0 | 0 | **1.97** |
| laneOverlapM2 | per 1,000 roads | 87.8 | 192 | 624 | 200 | **624** |
| laneOverlapPairs | per 1,000 roads | 23.6 | 26.0 | 64.8 | 41.6 | **64.8** |
| laneOverlapCorridorM2 | per 1,000 roads | 0 | 80.6 | 0 | 0.707 | **80.6** |
| laneOverlapCorridorPairs | per 1,000 roads | 0 | 2.26 | 0 | 1.32 | **2.26** |
| endOverlapM2 | per 1,000 junctions | 100 | 88.6 | 816 | 92.9 | **816** |
| endOverlapPairs | per 1,000 junctions | 11.9 | 8.47 | 63.4 | 8.46 | **63.4** |
| voidM2 | per 1,000 roads | 3105 | 17583 | 1367 | 587 | **17583** |
| voidPairs | per 1,000 roads | 10.8 | 41.8 | 6.48 | 3.30 | **41.8** |
| mappedMedianM2 | inventory, not gated | 0 | 0 | 808 | 0 | - |
| cornersSharp | per 1,000 junctions | 233 | 63.6 | 88.0 | 131 | **233** |
| cornersUnder2m | per 1,000 junctions | 482 | 229 | 278 | 311 | **482** |
| nosesSquare | per 1,000 junctions | 103 | 8.47 | 31.7 | 25.4 | **103** |
| noses | inventory, not gated | 54 | 63 | 25 | 29 | - |
| degreeTwoJunctions | per 1,000 junctions | 15.8 | 46.6 | 28.2 | 27.5 | **46.6** |
| degreeTwoTwoArmJunctions | per 1,000 junctions | 7.91 | 0 | 0 | 2.11 | **7.91** |
| lineOutsideM | inventory, not gated | 14197 | 34695 | 43687 | 36582 | - |
| markingOutsideM | inventory, not gated | 14706 | 34939 | 43708 | 36985 | - |

No one city is the worst: of the 37 gated columns Freiburg sets 13, Sindelfingen 12, Munich 8, Lübeck 7 (ties counted for each).

## Town and grid5x5, seeds 1 to 5

`npm run gc-gates -- <dir> --source town,grid5x5 --seeds 1-5 --repeat`: 45 s with 3 processes.

| Source | Roads | Junctions | Rule 1 | Rule 2 | Rule 3 | Rule 4 | Rule 5 | Rule 6 | Failed share (mean) |
|---|---|---|---|---|---|---|---|---|---|
| town | 1,137 | 324 | pass | pass | pass | pass | pass | - (no generator) | 0.00% |
| grid5x5 | 78 | 25 | pass | pass | **fails**: through nodes over 10 cm, 280 per 1,000 junctions (7 of 25) against 119 | pass | pass | - | 0.00% |

| Source | Seed | Persons | Completed | Failed | Local arrivals | Mean delay s | Worst visit s (road) | State hash | Row s (compile, audit, morning) |
|---|---|---|---|---|---|---|---|---|---|
| town | 1 | 1,043 | 569 | 0 | 424 | 45.8 | 28 (r:880) | 2433087110 | 19.3 (2.6, 8.1, 8.6) |
| town | 2 | 1,039 | 599 | 0 | 446 | 46.1 | 28 (r:841) | 3040497970 | 19.4 (2.6, 8.1, 8.8) |
| town | 3 | 1,006 | 542 | 0 | 383 | 48.2 | 28 (r:898) | 107681974 | 19.7 (2.6, 8.3, 8.9) |
| town | 4 | 983 | 566 | 0 | 412 | 46.7 | 30 (r:1069) | 3726726003 | 19.8 (2.3, 8.2, 9.2) |
| town | 5 | 1,032 | 553 | 0 | 401 | 47.7 | 28 (r:873) | 3406321171 | 20.1 (2.3, 8.5, 9.3) |
| grid5x5 | 1 | 163 | 71 | 0 | 71 | 27.2 | 6 (r:26) | 157649035 | 1.7 (0.3, 0.5, 1.0) |
| grid5x5 | 2 | 168 | 77 | 0 | 77 | 27.1 | 3 (r:26) | 3321385527 | 1.3 (0.2, 0.4, 0.7) |
| grid5x5 | 3 | 167 | 91 | 0 | 91 | 27.2 | 0 | 1395442100 | 1.3 (0.2, 0.4, 0.6) |
| grid5x5 | 4 | 177 | 81 | 0 | 81 | 27.2 | 5 (r:26) | 2676941848 | 1.3 (0.2, 0.4, 0.7) |
| grid5x5 | 5 | 166 | 70 | 0 | 70 | 27.4 | 0 | 3904256131 | 1.5 (0.4, 0.4, 0.7) |

None gridlocked, no route, stalled or failed; every place by car and in the walk core; no stops. The numbers are
`probeMorning`'s and the audit's own (the first test compares them), and the City hashes were the same in a second process.

Run time per row: the audit takes about 8 s at 1,000 roads (town; 6 to 8 s for the German cities), a morning at 0.15 about
9 s for town's 1,000 persons. A generated city adds its import, and its morning has more persons than town's; that time is
measured in phase 3, not guessed here.

Freiburg's cold import on this machine, alone but beside other agents' runs: 17.4 s and 20.4 s on two runs (the owner's probe
read 6.5 s for 992 generated roads elsewhere). Rule 6 reads the ratio on the same run for this reason.

## For the owner

1. **Inventories are not gated.** `gapPairs`, `throughNodes`, `noses`, `mappedMedianM2`, `lineOutsideM` and `markingOutsideM`
   count what exists (pairs, through nodes, noses, paint on roads outside junction outlines), not what is wrong: a grid has
   more through nodes per junction than an old town without any fault. A first run gated the two paint lengths and failed
   town on them.
2. **Small cities quantise.** At 240 roads (about 60 junctions) one fold crossing is 4.2 per 1,000 roads against a bar of
   0.66, and one through node over 10 cm is 17 per 1,000 junctions: in phase 2's 240-road cities several bars are in effect
   zero. That is the contract as written; say if the 240-road gates should read the bars on the sum over the 20 seeds instead.
3. **Sums of length or area** (`widthExcludedM`, `voidM2`, the overlap areas) are per road, as the contract says; they grow
   with road length, and 150 m blocks make longer roads than an old town. Not changed.
4. **The bars are a committed file**, `bench/gc-bars.json`, which every gate run reads; `npm run gc-gates -- --bars` rewrites
   it (20 s). A geometry change to the German cities does not move it by itself.
5. **grid5x5 fails rule 3** on through deviation (7 of its 25 nodes over 10 cm). It is a fixture, not a generated city, and
   is reported, not fixed; it shows the geometry rule can fail. Fixtures model each street as two one-way roads, so their
   per-road readings do not compare with imports; generated cities come through the importer and do.

Not done (phases 2 to 5): `T465-import` and `T465-same` (they need 461's `importGenerated` and patterns), the pinned hashes,
the traffic runs, the ladder, the city-tier wiring, `docs/architecture.md` 14.
