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
  `3dd34f1a…`, radial `8bc5c29d…` / `f8f6a87d…`.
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
