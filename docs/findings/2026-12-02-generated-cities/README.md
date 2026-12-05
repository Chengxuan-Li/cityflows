# Import gates of generated cities (TASK-465 phase 2)

2026-12-02, branch `task/465-import-gates`: organic on base `c0d13be6`; radial and the river on `31dcf0ff` (TASK-461 phase 3
merged), where organic was run again with the same hashes and the same verdicts. Rules 1, 2, 3 and 5 on the cities the generator
makes, as the app generates them (streets and TASK-462's land use at density 150; buses off, their stops read for rule 5 only).
Nothing in `src/` changed. No traffic was run (phase 3).

```
npm run gc-gates -- <dir> --patterns organic,radial --blocks 7 --seeds 1-20 --morning off --repeat
npm run gc-gates -- <dir> --patterns organic,radial --blocks 15 --seeds 1-3 --morning off --repeat
npm run gc-gates -- <dir> --patterns organic+river,radial+river --blocks 7 --seeds 1-5 --morning off --repeat
```

## Patterns and sizes

- **Patterns.** `PATTERNS` in `bench/gc-gates.ts` is `organic` (the bent grid) and `radial` (TASK-461 phase 3); there is no
  plain grid. `<pattern>+river` adds the river. A new pattern runs with `--patterns` before it is listed; listed, it needs its
  pin in `tests/city/T465-same.city.test.ts`. The country option (`gb` left-hand) is not gated here.
- **Sizes are blocks a side**, not the dialog's road fit: since TASK-462 the lots' service roads add about 10%, so
  `blocksForRoads` (`src/ui/new-city/options.ts`, TASK-464) now picks 8 blocks (297 to 301 roads) for "240" and 16 blocks
  (1,120 to 1,125) for "1,000". The gates use 7 blocks (organic 236 to 244 roads, radial 232 to 238) and 15 blocks (997 to
  1,010; radial 928 to 934).
- **`blocksForRoads` now gives about 300 roads for "240"** since TASK-462's lot service roads; the helper is TASK-464's and is
  not fixed here.

## Gate table

| Pattern, size | Seeds | Rule 1 import | Rule 2 repeat | Rule 3 geometry | Rule 5 reach |
|---|---|---|---|---|---|
| organic, 7 blocks (about 240 roads) | 1 to 20, read together | pass | pass, pinned | pass; `widthRoadsOver5cm` 439 per 1,000 roads against 410, reported, accepted over bar; every other measure within its bar; forks 0 | pass |
| organic, 15 blocks (about 1,000 roads) | 1 to 3, each | pass | pass | pass; `widthRoadsOver5cm` 508, 512, 492 against 410, reported, accepted over bar; every other within; forks 0 | pass |
| radial, 7 blocks | 1 to 20, read together | pass | pass, pinned | pass; `widthP95M` 0.091 m over the 20 seeds' stations pooled (bar 0.115; seed 19 alone 0.116); `widthRoadsOver5cm` 586, accepted; every other within; forks 0 | pass |
| radial, 15 blocks | 1 to 3, each | pass | pass | pass; width P95 at most 0.038 m; `widthRoadsOver5cm` at most 410, accepted; forks 0 | pass |
| organic + river, 7 blocks | 1 to 5, read together | pass | pass | pass; `widthRoadsOver5cm` 465, accepted; forks 0 | pass |
| radial + river, 7 blocks | 1 to 5, read together | pass | pass | pass; width P95 0.075 m pooled; `widthRoadsOver5cm` 544, accepted; forks 0 | pass |

- **Rule 1:** on every row 0 errors, 0 `road_too_short`, 1 lane component, 0 disconnected roads, 0 unsupported-tag warnings.
- **Rule 2:** XML and exact `City` hash the same in a second Node process on every row (56 on `31dcf0ff`). Pins (seed 1, 7
  blocks), XML and `City` rounded to 0.1 mm (`roundedCityJson`, TASK-461's cross-engine reading): organic `e940215c…` /
  `7abb34cf…`, radial `8bc5c29d…` / `1b4ef7d9…` (the `City` pins as TASK-463 phase 2, PR 80, moved them with the bus stops
  and lines; `3dd34f1a…` and `f8f6a87d…` before).
- **Radial geometry** against the bars, beside width: width maximum 1.48 m (bar 10.5), through far 2.2 m (5.9), through near
  0.82 m (3.65), through lane 1.95 m (7.48), through nodes over 10 cm 7.2 to 7.6 per 1,000 junctions (119); square noses 3.4
  with the river (103); the rest 0.
- **Rule 3**, worst values against the worst German city (7 blocks pooled / 15 blocks worst seed / bar): width maximum 0.85 /
  0.74 / 10.5 m; width P95 0.013 (pooled) / 0.016 / 0.115 m; through-node deviation over 10 cm 3.3 / 34 / 119 per 1,000 junctions;
  through far 0.53 / 0.59 / 5.9 m; bulge 0 / 0.86 / 391 m² per 1,000 junctions; square noses 0.67 / 0 / 103; gaps, folds,
  overlaps, lane overlaps, voids, sharp corners, degree-two junctions 0. `fork-lanes` "outside": 0 roads everywhere (the
  owner's goal of 0 met, so the Freiburg fallback of 9.8 per 1,000 is not used).
- **Rule 5:** every place reached and left by car (organic 59 to 63 places at 7 blocks, 233 to 239 at 15; radial 47 to 49
  and 196 to 198; with the river 54 to 55 and 35 to 37); none outside the walk core or off the walk graph; every planned bus
  stop (organic 24 to 28 and 100 to 108; radial 8 and 20 to 22) read onto a bus lane that a gateway's
  departures reach and that reaches its arrivals.

## Lane width: reported, accepted over bar (importer)

`widthRoadsOver5cm` counts roads with a lane centre more than 5 cm off its nominal offset. It is the measure the owner accepted
over the German bar in TASK-461 phase 2 (2026-12-02 defaults, item 1). Seed 1, 7 blocks: 111 of 241 roads, worst `r:16`
0.62 m, `r:18` 0.61, `r:353` 0.60, `r:352`, `r:355`, `r:22`, `r:12`; 15 blocks: 513 of 1,009, worst `r:16` 0.74 m, `r:18`,
`r:12`, `r:22`, `r:1089`. All street classes are affected, service roads none. The P95 error is 1.6 to 1.8 cm, so most are
just over 5 cm near the junction tapers. **Package: importer** (the known width weakness); not fixed here. The column is reported, accepted over bar (owner 2026-12-02,
default 1): `acceptedOverBar` in `bench/gc-gates.ts` leaves it out of rule 3's verdict and the table prints its value with that
label; every other rule 3 measure stays gated.

## Radial width P95, read pooled (importer)

`widthP95M` is the 95th percentile of the lane-centre offset error over a city's stations (every 0.5 m);
the bar is Lübeck's 0.115 m. Radial seed 19 at 7 blocks reads 0.116 m: 4,980 of 89,462 stations are over 10 cm, almost all on
single-lane roads of the radial plan, worst `r:37`, `r:38`, `r:30`, `r:29` (tertiary, up to 1.0 m) and `r:399`, `r:423`,
`r:400`, `r:424` (residential). It is the same width weakness as `widthRoadsOver5cm` (**package: importer**, not fixed here).
Read as owner default 4 asks for a tiny city, the 95th percentile over every station of the 20 radial cities together is
0.091 m, within the bar, so rule 3 passes. The harness keeps each row's width errors in 0.1 mm bins (`widthErrorBins`) and a
pooled size takes the quantile over all of them; maxima stay the largest of the seeds, counts and sums per 1,000 pooled roads
or junctions. A first reading took the worst seed's quantile (0.116 m) and failed.

## Rule 6 (not this phase's gate), read on the same runs

Generate 0.04 to 0.06 s at 7 blocks, 0.13 s at 15. Import 2.5 to 3.4 s at 7 blocks; 14.2 s at 15 blocks, 1.07 of Freiburg's
13.3 s cold import on that run. Freiburg ran alone and the rows three at a time, so the ratio is not yet the phase 4 reading.

## Run time per row

| Size | Generate | Import | Compile | Audit | Row (with reach) | Repeat | Whole command, 3 processes |
|---|---|---|---|---|---|---|---|
| 7 blocks | 0.05 s | 2.5 to 3.4 s | 0.6 to 0.8 s | 1.6 to 2.1 s | 5.1 to 6.1 s | about 5 s (process start included) | 86 s for 20 seeds (Freiburg 15 s included) |
| 15 blocks | 0.13 s | 14.2 s | 2.8 to 3.0 s | 8.2 to 8.5 s | 26.1 to 26.2 s | about 17 s | 57 s for 3 seeds (Freiburg 13 s included) |

On `31dcf0ff`, a lighter machine, rows with reach: organic 4.3 to 4.9 s (7 blocks) and 22.0 to 22.5 s (15); radial 3.4 to
4.8 s and 17.9 to 18.2 s (import 2.0 to 2.8 s and 10.2 s, audit 1.0 to 1.5 s and 4.8 to 5.2 s); organic + river 5.2 to
5.4 s; radial + river 3.0 to 4.1 s. Commands with 3 processes and repeats: 127 s (both patterns, 20 seeds, 7 blocks), 80 s
(both, 3 seeds, 15 blocks), 46 s (both with the river, 5 seeds).

## Readings applied (owner, 2026-12-02)

- "Count columns reported, not gated" read as the inventory columns of phase 1 (`gapPairs`, `throughNodes`, `noses`,
  `mappedMedianM2`, `lineOutsideM`, `markingOutsideM`), which count what exists. Read either way, organic's
  rule 3 is the same (its one measure over the bar is a count, and accepted); so is radial's, with the width P95 read pooled.
- Tiny cities (below the default 15 blocks) are read over their seeds together: counts and sums added over the 20 cities, then
  per 1,000 roads or junctions; the width P95 over every station of the 20; maxima the largest. The 15-block cities are read per seed.
- A junction is a drawn junction of three or more road ends.

## City tier

`tests/city/T465-import.city.test.ts` (rules 1 and 5 on seed 1 at 7 blocks, each pattern; the plan's signals, gateways, places and stops come
back) and `tests/city/T465-same.city.test.ts` (the pins; seed, size and density each change the XML hash).

# Traffic gate of generated cities (TASK-465 phase 3, rule 4)

2026-12-02, branch `task/465-traffic` on `8c804112`. The morning at 0.15, 07:00 to 10:00, city seeds 1 to 5, demand seed equal,
through `probeMorning` and the worst visit over every road (`visitWatch`), one process at a time (`--jobs 1`). Nothing in `src/`
changed; no fix was needed.

```
npm run gc-gates -- <dir> --source organic@15,radial@15,organic+river@15 --seeds 1-5 --geometry off --jobs 1
npm run gc-gates -- <dir> --source organic@19 --seeds 1-5 --geometry off --jobs 1
npm run gc-gates -- <dir> --source organic+gb@15 --seeds 1-5 --geometry off --jobs 1
npm run gc-gates -- <dir> --source organic@15,radial@15 --seeds 1 --geometry off --scale 1 --jobs 1
```

## The bus plan changes nothing while buses are off

`makeGeneratedCity` reads the plan's stops and lays its lines into `city.transit`; `probeMorning` loads the engine with
`busService: false` (the app's default), and the engine builds a bus network only with `busService` (`src/sim/engine.ts`, `load`).
Without it the mode choice has no transit on offer (a generated city has no rail), no bus runs and no stop holds a lane. Read on
organic seed 1 at 15 blocks: with the plan and without it (`organic+noplan@15`: no stops read, no lines) the `City` hashes differ
(`994007ab…` / `dfc77c64…`) and the morning is the same to the state hash (3759917651; 6,664 completed, worst visit 221 s on
`r:1445`). So every row ran once, with the plan, as the app makes the city.

## Rule 4 table

| Row | Seeds | Roads | Gridlocked | No route | Worst visit (road, seed, time) | Failed, mean of runs | Completed | Mean delay (reported) | Morning / row run time |
|---|---|---|---|---|---|---|---|---|---|
| organic, 15 blocks | 1 to 5 | 997 to 1,015 | 0 | 0 | 243 s (`r:1356`, seed 4, 08:07) | 0.00% (0 of 5,179 to 5,421) | 6,437 to 6,697 | 92 to 105 s | 69 to 119 s / 87 to 142 s |
| radial, 15 blocks | 1 to 5 | 916 to 934 | 0 | 0 | 179 s (`r:248`, seed 2, 08:17) | 0.00% (0 of 3,058 to 3,288) | 3,403 to 3,625 | 58 to 63 s | 36 to 43 s / 54 to 61 s |
| organic + river, 15 blocks | 1 to 5 | 987 to 1,006 | 0 | 0 | 222 s (`r:1274`, seed 5, 08:10) | 0.00% (0 of 5,048 to 5,427) | 6,282 to 6,705 | 101 to 111 s | 83 to 88 s / 103 to 108 s |
| organic, 19 blocks (largest offered) | 1 to 5 | 1,566 to 1,597 | 0 | 0 | 471 s (`r:612`, seed 5, 08:31) | 0.00% (0 of 9,614 to 10,062) | 11,207 to 11,606 | 164 to 183 s | 183 to 220 s / 213 to 258 s |
| organic, gb (left-hand), 15 blocks | 1 to 5 | 997 to 1,015 | 0 | 0 | 177 s (`r:564`, seed 1, 08:14) | 0.00% (0 of 5,191 to 5,418) | 6,415 to 6,687 | 92 to 105 s | 79 to 88 s / 96 to 109 s |

Every row passes rule 4: no gridlocked and no no-route trip on any run, every worst visit under 900 s (the largest 471 s), no
failed trip at all, no stalled head. The gb plan imports left-hand (`drivingSide` left, country `gb`); its streets and population
are organic's, so persons match organic's seed for seed. Rule 6 is phase 4's: with the rows run one at a time the 15-block
imports read 0.78 to 1.31 of Freiburg's cold import, which `gc-table` prints as a rule 6 failure; it is not this phase's gate.

## Full demand (scale 1), reported, no bar

| Row | Persons | Completed by 10:00 | Failed | Gridlocked | No route | Worst visit (road, time) | Mean delay | Run time |
|---|---|---|---|---|---|---|---|---|
| organic, 15 blocks, seed 1 | 81,561 | 19,027 | 1 (0.01%) | 1 | 0 | 5,064 s (`r:1214`, 09:44) | 2,158 s | 2,524 s morning, 2,542 s row |
| radial, 15 blocks, seed 1 | 53,712 | 15,259 | 0 | 0 | 0 | 1,851 s (`r:513`, 09:42) | 1,745 s | 699 s morning, 714 s row |

At full demand both plans are far over capacity: about seven times the 0.15 population on the same roads,
a mean delay of 29 to 36 minutes, and the worst visits late in the morning. That is a demand reading, not a rule 4 result (no bar). The river variant was stopped unrun: one
full-demand morning at 15 blocks takes 12 to 42 minutes on this machine with the other agents' runs, and the two rows above
already show the saturation.

## In the app

`organic-15-seed1-0830.jpg`: the app's "Generate a city" at 15 blocks, seed 1 (Ravoltburg), run to 08:30 with the app's defaults
(263 driving, 5,272 trips completed). At this zoom no queue is visible at any junction.

## Harness

`bench/gc-gates.ts`: `<pattern>+gb` (country `gb`, left-hand) and `+noplan` (the city without the bus plan) beside `+river`;
`--scale` (default 0.15; full demand with `--scale 1`, reported, rule 4 not judged); the worst visit also records when it was last
seen growing. `bench/gc-table.ts` judges rule 4 at 0.15 only and prints the scale and the worst visit's time.

Fixes after an independent review (2026-12-02), none of which changes a verdict above (every row was at 0 on each):

- **Rule 5 by car** could not fail for a place that is not a gateway: `carService` serves a place through public kerb parking
  nearby. A place now also needs its own connectors in and out, and the compiler's `place_no_connector` and `place_no_exit` fail
  it. `T465-import` "places without connectors fail rule 5" strips the connectors of organic seed 1's non-gateway places and
  expects the failure (it passed before).
- **Forks** are gated on 0 "outside" roads, as the contract recommends; Freiburg's 9.8 per 1,000 is printed beside it.
- **`npm run gc-gates` exits 1** on any FAIL verdict (and so does `bench/gc-table.ts` rewriting a table). Phase 3's runs printed
  rule 6 failures for imports read under load; under this rule those commands would have exited 1.
- **`T465-gates`** now also sets a bar below a measured value and expects rule 3 to fail on that column, and one fork-class road to
  fail it; before, its bars came from the row under test and could not fail.

# Ladder and rule 6 (TASK-465 phase 4)

2026-12-02, branch `task/465-traffic` after merging `54fd8090`. Organic, seed 1, density 150; each size alone in its own process,
one after the other, Freiburg's cold import first and the 1,000-road city right after it. 2,600 roads is 25 blocks, above
`LARGEST_BLOCKS` (19) and within the generator's `MAX_BLOCKS` (28).

```
node --experimental-strip-types --import ./bench/register.ts bench/gc-ladder.ts <dir> --blocks 15,7,19,25
```

| Blocks | Roads | XML | Generate | Import | Of Freiburg | Bus lines | Compile | Persons, full / 0.15 | Step at 08:00, 0.15 | Peak RSS | Peak JS heap |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 7 | 241 | 0.3 MiB | 0.04 s | 1.9 s | 0.19 | 0.3 s | 0.3 s | 18,862 / 2,831 | 0.7 ms per sim s | 0.51 GiB | 0.32 GiB |
| 15 | 1,009 | 1.3 MiB | 0.11 s | 8.4 s | 0.85 | 2.0 s | 1.6 s | 81,561 / 12,235 | 7.7 ms | 0.92 GiB | 0.57 GiB |
| 19 | 1,577 | 2.1 MiB | 0.16 s | 14.3 s | 1.44 | 3.3 s | 2.8 s | 129,532 / 19,440 | 19.2 ms | 1.61 GiB | 0.98 GiB |
| 25 | 2,679 | 3.7 MiB | 0.27 s | 27.7 s | 2.80 | 6.6 s | 4.8 s | 221,117 / 33,161 | 67.4 ms | 2.31 GiB | 1.46 GiB |

- **Rule 6 passes:** the 1,000-road city's cold import 8.4 s against Freiburg's 9.9 s on the same run, ratio 0.85 (bar 1); generate
  0.11 s (bar 2 s), 0.27 s at 25 blocks. Larger sizes are reported, not gated.
- **Step time** is the wall time per simulated second over 08:00 to 08:05 of the morning at 0.15 (Node, this machine shared with
  other agents). It grows faster than the roads: 3.5 times from 19 to 25 blocks for 1.7 times the roads and persons.
- **Peak RSS and heap** are the Node process's over generate, import, compile and the morning to 08:05.

## Browser heap (Chromium, Vite dev build)

Read through a CDP session (`Runtime.getHeapUsage` every 250 ms on the page and each worker, as the T464 heap reading does), while
`window.cityflows.openGenerated` makes and opens the city and then while the engine runs 30 simulated minutes under the app's default
scenario. The form refuses sizes above `LARGEST_BLOCKS`, so the T464 e2e reading itself cannot reach 25 blocks; `openGenerated`
generates on the page's thread where the form uses its generator worker, so the page's peak stands for that worker's.

| Blocks | Open | Page peak (generate and import) | Engine worker peak, opened / after 30 min | Sum of peaks |
|---|---|---|---|---|
| 19 | 36 s | 0.90 GiB | 0.40 / 0.85 GiB | 1.75 GiB |
| 25 | 69 s | 1.70 GiB | 0.73 / 1.27 GiB | 2.97 GiB |

The T464 e2e reading itself (`CITYFLOWS_T464_HEAP=1`, the test build, the form at the largest size offered, 19 blocks, "about
1,560 roads"): peak worker JS heap 0.43 GiB over 307 readings, generate and open 39.5 s.

## Rule 4 at 25 blocks

`npm run gc-gates -- <dir> --source organic@25 --seeds 1-5 --geometry off --jobs 1`: 2,679 to 2,715 roads, 32,698 to 33,198
persons at 0.15. No gridlocked, no no-route and no failed trip on any run; worst visits 867 s (`r:3295`, seed 1, 08:57), 660
(`r:4411`), 806 (`r:1878`), 819 (`r:3668`), 701 s (`r:1910`), all under 900 s; completed 20,594 to 21,192. Mean delay 562 to 706 s
(reported; 164 to 183 s at 19 blocks). Morning 387 to 526 s, row 426 to 567 s.

## The largest size to offer (TASK-464, owner decision 4)

The rule asks for the largest size that drains a morning (rule 4), passes rule 6 and fits a 4 GiB tab. 25 blocks (about 2,700
roads) meets all three as measured: rule 4 on five seeds, rule 6 at the default size (larger sizes are reported), and peaks summing
to 2.97 GiB in Chromium. Recommended: raise `LARGEST_BLOCKS` from 19 to 25, not changed here. Two cautions for the owner:

- **The margin is thin.** The worst visit is 867 s against 900 s on seed 1, and the mean delay is about four times that at 19
  blocks: the morning drains, but the plan is near its capacity at 0.15. A size between 19 and 25 was not measured.
- **Time.** Opening takes 69 s in the dev build (36 s at 19 blocks), and a simulated second costs 67 ms at 0.15 in Node, against 19
  ms at 19 blocks.

# Wiring (TASK-465 phase 5)

- **City tier:** `T465-import` (one city a pattern at 7 blocks, about 240 roads: rule 1, reach, the plan's counts), `T465-same`
  (rule 2, the pinned XML and `City` hashes) and `T465-gates` (the harness). Present since phase 2; nothing was missing.
- **`npm run gc-gates`:** in `package.json` since phase 1. The ladder runs as `bench/gc-ladder.ts` without a script of its own.
- **`docs/architecture.md` 14** now describes the generated-city gates, the ladder, and that neither runs in CI.
