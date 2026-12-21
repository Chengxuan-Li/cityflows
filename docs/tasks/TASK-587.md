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
