# TASK-587: LiDAR ground under the margins' roofs and crowns

Lead 2026-12-21, after TASK-586. Read TASK-581's, TASK-583's, TASK-584's and TASK-586's Results first.

## Why

TASK-586 fits roofs and places crowns out to 90 m past each 300 m area box (`fitPadM` in `bench/lidar/run.ts`),
but kept TASK-581's ground insets to the box (its decision 3). The renderer stands every building on
`buildingBase(rings, drawnTerrain)` (`src/render3d/footing.ts`), the rule the fit applies to the LiDAR ground
(`footingGround` in `src/importers/lidar/roofs.ts`), and every crown on the drawn ground at its trunk. Inside the
box the drawn terrain is the LiDAR ground, and the drawn roofs lie 0.09 to 0.19 m (median) from the held-out roof
returns (`place.json` `roofs.next`). In the margins the drawn terrain is the app's own, 0.2 to 1.9 m off the LiDAR
ground (TASK-586's `ground.today` median: downtown 0.22, Cascadilla 1.87, Arts Quad 0.52, Fall Creek 0.21, Belle
Sherman 0.87 m), so margin roofs and crowns are drawn that far off, mostly too low. TASK-586's margin score
measured the roofs on the fit's own ground (`drawnDistances` subtracts `fit.ground`), which hid it.

Also unexplained since TASK-581: the Arts Quad box's roofs on the drawn base have a P90 of 2.52 m
(`roofs.next`, 4 buildings) against a median of 0.19 m.

## Decisions before code

1. **Each area's ground inset covers the grown box.** The inset's LiDAR ground reaches the box grown by `fitPadM`
   (the ring the roofs, crowns and `surveyedTrees` use), and its 30 m band (TASK-581) eases into today's terrain
   outside that. The band's outer 10 m or so lies past the fetched survey (110 m), where the ground grid is
   filled from the survey's edge; its weight there is under a quarter, and the seam measures say whether that
   holds.
2. **Settings frozen.** The ground grid, the band and the roof and crown settings are TASK-581's to TASK-586's;
   nothing is tuned on the margins.
3. **`place.ts` scores the margins.** Margin fits with their held-out roof returns and margin crowns are passed to
   it, and the held-out ground covers the grown box. Box and margin are reported apart; the box's numbers are
   reported as before.
4. **The Arts Quad's P90 is traced** to its building. Fixed here if the cause is in the ground or base handling;
   reported otherwise (the renderer is not changed).
5. **No contract change.** `src/schema` and `docs/architecture.md` are untouched; insets are TASK-581's.

## Setup

Branch `task/587-lidar-margin-ground`, cut from `task/586-lidar-extent`. Push to it only; do not merge it, and open
no pull request. Never commit anything from `lidar-data/`, and no image of Ithaca.

## Build

1. `bench/lidar/run.ts`: the inset and its ground grid over the grown box; held-out ground over the grown box;
   margin fits and margin crowns into `PlaceInput`.
2. `bench/lidar/place.ts`: ground, roofs and trees for the box and the margin apart; the seam at the new inset's
   edge.
3. The development areas, then one full write with `--with-held-out`; the city saved as
   `lidar-data/ithaca/ithaca-lidar-587.cityflows.json`, the outputs as `lidar-data/out-587/`.

## Evaluation, fixed before any code runs

TASK-586's numbers are `lidar-data/out-586/` and its city `lidar-data/ithaca/ithaca-lidar-586.cityflows.json`.

| What | Measure | Target |
| --- | --- | --- |
| Margin roofs on the drawn base | Held-out roof returns against the roof as drawn on `buildingBase` of the drawn terrain, margin buildings, median and P90 over buildings, per area | median ≤ 0.20 m and P90 ≤ 0.60 m in every area |
| Box roofs on the drawn base | The same, box buildings (`place.json` `roofs.next`) | each area's median within ±0.02 m of TASK-586's; the Arts Quad's P90 cause found (fixed, or reported with why) |
| Margin ground and crowns | Drawn ground against held-out ground returns in the margin; drawn ground at margin crowns against the LiDAR ground | median ≤ 0.05 m in every area |
| Seam | TASK-581's seam measures at the new inset's edge | `steeperThanBothBy5pts` and `excessMax` no worse than TASK-586's per area by more than 1 point / 0.05 m; `edgeStepM` 0 |
| Fits unchanged | `run.ts` `roofSurface.within05`, box and margin | TASK-586's ±0.5 point |
| Network, cost | `compile(city)` hashes (`network.identical`); frame time; project size | identical; within +10%; reported |

## Tests

None new in `tests/`: the change is which ring the bench passes to TASK-581's `terrainInset`, and what
`place.ts` scores.

## Not in this task

- Fetching more survey; a wider or tuned band; the renderer; roof fitting.

## Results

Done 2026-12-21 on `task/587-lidar-margin-ground`. Each area's ground inset now covers the box grown by 90 m,
and the margin's buildings and crowns stand on the LiDAR ground they were fitted on: margin roofs on the drawn
base are 0.06 to 0.10 m from the held-out returns at the median (0.28 to 1.17 m before), crowns 0.02 to 0.05 m
from the LiDAR ground (0.23 to 1.42 m). Inside the boxes the scores are unchanged, but for Belle Sherman's houses
on the box's edge, now better. The seam misses its target in four of five areas: at the grown box's edge today's
terrain lies further from the survey's ground than at the box's, and the fixed 30 m band turns that difference
into slope. The Arts Quad's 2.52 m was the scorer's, which drew a split
building as one roof; drawn as the app draws it, that building's low wings remain 1.3 m too high, held at the
fit's storey floor above a base set on a 4.2 m drop.

Medians and P90s in metres; "before" is TASK-586's city: in the margins its drawn terrain was today's
(`place.json` `margin.*.today`); in the boxes, `lidar-data/out-586/place.json`.

| What | Downtown | Cascadilla | Arts Quad | Fall Creek | Belle Sherman (held out) | Target |
| --- | --- | --- | --- | --- | --- | --- |
| Margin roofs on the drawn base, before → now | 0.43, 0.94 → **0.07, 0.25** | 0.96, 2.86 → **0.10, 0.38** | 0.83, 1.81 → **0.06, 0.60** | 0.28, 1.11 → **0.08, 0.24** | 1.17, 2.14 → **0.08, 0.32** | ≤ 0.20, ≤ 0.60: met |
| Margin buildings scored | 129 | 123 | 15 | 232 | 159 | |
| Box roofs, TASK-581's reading (`nextWholeRoof`), before → now | 0.09, 0.26 → 0.09, 0.26 | 0.15, 0.42 → 0.15, 0.42 | 0.19, 2.52 → 0.19, 2.52 | 0.11, 0.39 → 0.11, 0.39 | 0.13, 0.61 → 0.13, 0.52 | median ±0.02: met |
| Box roofs drawn in their parts (`roofs.next`, now) | 0.06, 0.20 | 0.10, 0.33 | 0.23, 0.58 | 0.08, 0.37 | 0.11, 0.61 | report |
| Margin ground, before → now | 0.31 → **0.03** | 1.36 → **0.05** | 0.76 → **0.03** | 0.42 → **0.03** | 1.03 → **0.04** | ≤ 0.05: met |
| Margin crowns, drawn ground against LiDAR ground, before → now | 0.23 → **0.03** | 1.42 → **0.05** | 0.86 → **0.03** | 0.40 → **0.02** | 1.08 → **0.04** | ≤ 0.05: met |
| Box ground; box crowns (now; TASK-586's the same but Belle Sherman's ground P90 0.14) | 0.03, 0.09; 0.02 | 0.06, 0.26; 0.07 | 0.02, 0.06; 0.02 | 0.03, 0.08; 0.02 | 0.04, 0.13; 0.03 | |
| Seam, band samples steeper than both sources by over 5 points, before → now | 0.9 → **4.1%** | 7.2 → 1.1% | 4.0 → **8.7%** | 1.6 → **5.3%** | 5.0 → **11.9%** | ≤ +1 point: missed in 4 |
| Seam, most excess slope, before → now | 0.08 → **0.14** | 0.42 → 0.37 | 0.16 → **0.25** | 0.10 → 0.14 | 0.15 → **0.35** | ≤ +0.05: missed in 3 |
| Seam, step at the inset's edge | 0 | 0 | 0 | 0 | 0 | 0: met |
| `roofSurface.within05`, box; margin (TASK-586 → now) | 93.5; 88.5 → same | 89.6; 84.3 → same | 86.8; 70.1 → same | 86.4; 88.3 → same | 79.7; 84.6 → same | ±0.5 point: met |
| Margin roads, before → now | 0.26, 0.67 → 0.03, 0.14 | 0.87, 3.07 → 0.13, 0.49 | 0.68, 1.57 → 0.09, 0.46 | 0.49, 1.03 → 0.03, 0.12 | 0.64, 1.39 → 0.08, 0.25 | report |

Held-out ground returns in the margins: 48,328, 40,978, 113,651, 82,664 and 57,276; margin crowns 586, 937, 611,
918 and 983.

**Network** identical (`network.identical`). **Cost:** the project grows by 0.57 MB (38.30 to 38.87 MB, +1.5%);
frame time (`look.ts`, two rounds, RTX 4070 SUPER, autumn) 16.67 to 17.36 ms in every view against 16.67 to 16.90
ms before, +3.8% at most (Cascadilla's close view; the display's 60 Hz holds both), within the target. The GPU's
render time per frame is 1.0 to 2.9 ms either way and swings by tens of percent from view to view between rounds,
as in TASK-586's run. Opening takes 19.4 and 20.7 s against 20.0 and 20.9 s.

**Roofs on the drawn base.** In the margins the drawn base now lies 0.04 to 0.10 m from the fit's ground at the
median (as in the boxes), so the roofs land where the fit put them; the last few centimetres are the fit's
(on the fit's own ground the same buildings score 0.02 to 0.04 m). The Arts Quad's margin P90 meets the target
on its edge: 0.60 m over 15 buildings, where the drawn base also differs most from the fit's ground (P90 0.54 m
against 0.13 to 0.33 m elsewhere; not traced further). In Belle Sherman's box the P90 fell from 0.61 to 0.52 m
with TASK-581's reading: houses on the box's edge stood partly on TASK-586's band, and now stand on the survey's
ground.

**The Arts Quad's 2.52 m.** It was one building of four: the P90 of four is their maximum. Two causes:
- *The scorer's* (fixed). `place.ts` drew each fit's single roof over the whole outline, even where the fit split
  the building into parts (TASK-583), which is what apply.ts writes and the 3D view draws. That building is an
  82 by 58 m outline split into four parts; its whole-outline roof is a skillion. Drawn in its parts, its
  median is 0.57 m, and the area's box P90 0.58 m. `roofs.next` now draws the parts; `nextWholeRoof` keeps
  TASK-581's reading so the box can be compared with TASK-586's.
- *The base rule with the fit's storey floor* (reported, not fixed). Three of its parts are low flat wings (1,885
  of its 3,729 held-out returns), drawn 1.27 to 1.35 m above their returns. Their roofs are about 4 m above their
  own ground (245.0 m) but only 1.7 m above the building's base. The building's outline runs from 244.3 to
  248.5 m of ground, a 4.2 m drop, so the footing rule (`render3d/footing.ts`, and `footingGround` in the fit)
  sets one base for the whole building a storey above its lowest ground (247.3 m), and the fit holds every eave
  at least `storeyM` (3 m) above that base. The ground and the base agree (fit ground 247.29 m, drawn base
  247.30 m): the ground handling is right. A fix would let a part's eave floor follow its own outline's lowest
  ground (a roof-fit change), or give parts their own base (a renderer change); neither is this task's.

**Seam: misses.** The step at the inset's edge is 0, as before. Over the band, the slope added by blending two
surfaces d apart over 30 m is up to 1.5 d / 30 (TASK-581's Results). At the grown box's edge today's terrain is
further from the survey's ground than at the box's in four areas (margin today 0.31, 0.76, 0.42 and 1.03 m at the
median against 0.22, 0.52, 0.21 and 0.87 m in the boxes). In Cascadilla it is the other way (1.36 m against
1.87 m), and its seam is better. By distance past the grown box (downtown, Arts Quad, Fall Creek, development
run): 0 to 10 m, 3.4 to 6.8% of samples steeper by over 5 points; 10 to 20 m, 8.7 to 13.7%; 20 to 30 m, 2.2 to
11.8%; beyond 30 m (the inset snapped out to the city grid's lines), 0 to 1.5%. Most lie 10 to 20 m out, where
smoothstep is steepest and the survey still measures the ground (it reaches 20 m past the grown box); past the
survey they are no more frequent, so the ground grid filled there is not the cause. The band is fixed at 30 m by
this brief (decision 2), so the seam is reported, not tuned. A band widened where the two surfaces differ most,
with the difference (not the height) carried past the survey, would lower it in proportion; a task of its own,
after the lead's look at the screenshots.

**Two defects found in the scorers.**
- `place.ts`, found and fixed in the final run: the inset was looked up by three of its four bounds, so with the
  wider insets Belle Sherman's seam was first measured on the Arts Quad's inset (305,784 samples, 23.3%, 3.81 m);
  it now matches the inset's origin. `Math.max(...samples)` over 75,000 band samples overflowed the stack in the
  first full run, after every area had run and before `place.json` and the city were written. So the full run
  with Belle Sherman ran three times, with the same frozen settings and nothing tuned between: the second and
  third wrote the same city, byte for byte, and the same per-area outputs; only the seam's numbers changed.
- `run.ts` `drawnDistances` (TASK-583 on, not fixed): over a split building it takes the highest part as
  `if (!(v <= h)) h = v`, which lets a part that is not over the point (NaN) replace the height, so only the
  held-out points under the last part are scored. In the Arts Quad's box 930 of its 6,840 held-out roof
  returns were scored. Every `roofSurface` number of TASK-583 to TASK-587 on split buildings carries it. It is
  left as it is so that the fits can be compared with TASK-586's (the target above); `place.ts`'s `drawnRoofs`
  takes the highest part correctly.

**Checks:** `npm run check`, 499 files passed, 1 skipped; 3,748 tests passed, 5 skipped; build OK. `test:city`
589 passed, 9 skipped; `test:traffic:light` 5 passed, 1 expected fail; `test:e2e:light` 88 passed, 1 skipped, 1
failed: `gate1-save`, the flake that also fails on TASK-582's commit.

Outputs stay in `lidar-data/` (`out-587/`, `out-587dev/`, `ithaca/ithaca-lidar-587.cityflows.json`,
`look-587/`), not committed.
