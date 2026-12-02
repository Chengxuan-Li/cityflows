# Import gates of generated cities (TASK-465 phase 2)

2026-12-02, base `c0d13be6`, branch `task/465-import-gates`. Rules 1, 2, 3 and 5 on the cities the generator on main
makes, as the app generates them (streets and TASK-462's land use at density 150; buses off, their stops read for rule 5 only).
Nothing in `src/` changed. No traffic was run (phase 3).

```
npm run gc-gates -- <dir> --patterns organic --blocks 7 --seeds 1-20 --morning off --repeat
npm run gc-gates -- <dir> --patterns organic --blocks 15 --seeds 1-3 --morning off --repeat
```

## Patterns and sizes

- **Patterns.** Main offers one street pattern, `organic` (the bent grid; `planStreets` rejects any other name). There is no
  separate plain grid. TASK-461 phase 3's `radial` is on `task/461-radial`; `--patterns organic,radial` runs it with no code
  change, and adding it to `PATTERNS` in `bench/gc-gates.ts` makes it a default (its pin then goes into
  `tests/city/T465-same.city.test.ts`).
- **Sizes are blocks a side**, not the dialog's road fit: since TASK-462 the lots' service roads add about 10%, so
  `blocksForRoads` (`src/ui/new-city/options.ts`, TASK-464) now picks 8 blocks (297 to 301 roads) for "240" and 16 blocks
  (1,120 to 1,125) for "1,000". The gates use 7 blocks (236 to 244 roads) and 15 blocks (997 to 1,010).
- **`blocksForRoads` now gives about 300 roads for "240"** since TASK-462's lot service roads; the helper is TASK-464's and is
  not fixed here.

## Gate table

| Pattern, size | Seeds | Rule 1 import | Rule 2 repeat | Rule 3 geometry | Rule 5 reach |
|---|---|---|---|---|---|
| organic, 7 blocks (about 240 roads) | 1 to 20, read together | pass | pass, pinned | pass; `widthRoadsOver5cm` 439 per 1,000 roads against 410, reported, accepted over bar; every other measure within its bar; forks 0 | pass |
| organic, 15 blocks (about 1,000 roads) | 1 to 3, each | pass | pass | pass; `widthRoadsOver5cm` 508, 512, 492 against 410, reported, accepted over bar; every other within; forks 0 | pass |

- **Rule 1:** on every row 0 errors, 0 `road_too_short`, 1 lane component, 0 disconnected roads, 0 unsupported-tag warnings.
- **Rule 2:** XML and exact `City` hash the same in a second Node process on all 23 rows. Pin (seed 1, 7 blocks): XML
  `e940215c…`, `City` rounded to 0.1 mm (`roundedCityJson`, TASK-461's cross-engine reading) `3dd34f1a…`.
- **Rule 3**, worst values against the worst German city (7 blocks pooled / 15 blocks worst seed / bar): width maximum 0.85 /
  0.74 / 10.5 m; width P95 0.018 / 0.016 / 0.115 m; through-node deviation over 10 cm 3.3 / 34 / 119 per 1,000 junctions;
  through far 0.53 / 0.59 / 5.9 m; bulge 0 / 0.86 / 391 m² per 1,000 junctions; square noses 0.67 / 0 / 103; gaps, folds,
  overlaps, lane overlaps, voids, sharp corners, degree-two junctions 0. `fork-lanes` "outside": 0 roads everywhere (the
  owner's goal of 0 met, so the Freiburg fallback of 9.8 per 1,000 is not used).
- **Rule 5:** every place reached and left by car (59 to 63 places at 7 blocks, 233 to 239 at 15); none outside the walk
  core or off the walk graph; every planned bus stop (24 to 28 and 100 to 108) read onto a bus lane that a gateway's
  departures reach and that reaches its arrivals.

## Lane width: reported, accepted over bar (importer)

`widthRoadsOver5cm` counts roads with a lane centre more than 5 cm off its nominal offset. It is the measure the owner accepted
over the German bar in TASK-461 phase 2 (2026-12-02 defaults, item 1). Seed 1, 7 blocks: 111 of 241 roads, worst `r:16`
0.62 m, `r:18` 0.61, `r:353` 0.60, `r:352`, `r:355`, `r:22`, `r:12`; 15 blocks: 513 of 1,009, worst `r:16` 0.74 m, `r:18`,
`r:12`, `r:22`, `r:1089`. All street classes are affected, service roads none. The P95 error is 1.6 to 1.8 cm, so most are
just over 5 cm near the junction tapers. **Package: importer** (the known width weakness); not fixed here. The column is reported, accepted over bar (owner 2026-12-02,
default 1): `acceptedOverBar` in `bench/gc-gates.ts` leaves it out of rule 3's verdict and the table prints its value with that
label; every other rule 3 measure stays gated.

## Rule 6 (not this phase's gate), read on the same runs

Generate 0.04 to 0.06 s at 7 blocks, 0.13 s at 15. Import 2.5 to 3.4 s at 7 blocks; 14.2 s at 15 blocks, 1.07 of Freiburg's
13.3 s cold import on that run. Freiburg ran alone and the rows three at a time, so the ratio is not yet the phase 4 reading.

## Run time per row

| Size | Generate | Import | Compile | Audit | Row (with reach) | Repeat | Whole command, 3 processes |
|---|---|---|---|---|---|---|---|
| 7 blocks | 0.05 s | 2.5 to 3.4 s | 0.6 to 0.8 s | 1.6 to 2.1 s | 5.1 to 6.1 s | about 5 s (process start included) | 86 s for 20 seeds (Freiburg 15 s included) |
| 15 blocks | 0.13 s | 14.2 s | 2.8 to 3.0 s | 8.2 to 8.5 s | 26.1 to 26.2 s | about 17 s | 57 s for 3 seeds (Freiburg 13 s included) |

## Readings applied (owner, 2026-12-02)

- "Count columns reported, not gated" read as the inventory columns of phase 1 (`gapPairs`, `throughNodes`, `noses`,
  `mappedMedianM2`, `lineOutsideM`, `markingOutsideM`), which count what exists. Read either way, rule 3
  passes: the one measure over its bar is a count, and accepted.
- Tiny cities (below the default 15 blocks) are read over their seeds together: counts and sums added over the 20 cities, then
  per 1,000 roads or junctions; maxima the largest. The 15-block cities are read per seed.
- A junction is a drawn junction of three or more road ends.

## City tier

`tests/city/T465-import.city.test.ts` (rules 1 and 5 on seed 1 at 7 blocks; the plan's signals, gateways, places and stops come
back) and `tests/city/T465-same.city.test.ts` (the pins; seed, size and density each change the XML hash).
