# TASK-586: LiDAR roofs and crowns over each survey's whole extent

Owner 2026-12-21, after TASK-585: "widen the fit". Read TASK-583's and TASK-584's Results first.

## Why

Each area's survey is fetched as its 300 m box plus 110 m on every side (`fetch_ept.py --pad 110`), for
classification context. The roofs (TASK-583, TASK-584) and crowns (TASK-582) are fitted only inside the box, so
in TASK-585's LiDAR view the box's edge shows: past it, buildings keep OSM's defaulted heights and roofs (in Belle
Sherman several metres taller than the survey), and trees the survey shows have no crown. Two thirds of the
surveyed ground (520 m squares against 300 m boxes) is not used.

## Decisions before code

1. **The fit reaches the survey's extent less a context margin.** Buildings whose centre lies within the box
   grown by `fitPadM` (90 m, leaving 20 m of survey for classification context beyond the farthest fitted
   centre) are fitted, and crowns whose peak lies there are placed. The settings are TASK-584's, frozen: the
   margins are scored as new data, not tuned on.
2. **Each area's registration shift stays the box's.** The shift is estimated from the box's buildings, as
   before, and applied to the margin's; the box's own fits are then unchanged.
3. **The ground insets (TASK-581) stay the box's.** Ground beyond the box keeps the app's terrain; widening the
   insets is a separate change to the terrain seams.
4. **Scores are reported for the box and the margin apart.** Belle Sherman, held out, is run once at the end;
   its margin is held out with it.

## Setup

Branch `task/586-lidar-extent`, cut from `task/584-lidar-stripes`. Push to it only; do not merge it, and open no
pull request. Never commit anything from `lidar-data/`, and ask before committing any image of Ithaca.

## Build

1. `bench/lidar/run.ts`: a `fitPadM` setting; the buildings and crowns fitted are those of the grown box (a
   building owned by one area only); the box's registration shift for all; scores and counts for the box and the
   margin apart (`roofSurface`, `coverage`, `crowns`).
2. `bench/lidar/roof-audit.ts`: a margin sample (12 a area by hash, buildings whose centre is outside the box),
   judged blind by a fresh judge with TASK-584's sample beside it.
3. Screenshots with TASK-585's LiDAR view across a box edge, before and after, autumn foliage.

## Evaluation, fixed before any code runs

| What | Measure | Target |
| --- | --- | --- |
| Box unchanged | Held-out building points within 0.5 m in each box | TASK-584's value ±0.5 point |
| Margin roofs, per point | Held-out building points within 0.5 m in each margin | no more than 5 points below the same area's box |
| Margin roofs, coverage | Margin buildings fitted, of those with LiDAR building points | reported, with why the rest are not |
| Visual audit | Margin sample, 12 a area, judged blind | no more than 3 wrong in any area |
| Crowns | Crowns per hectare, box and margin | reported; the margin within half to twice the box's |
| Network, cost | `compile(city)` hashes; frame time; project size; fit time | identical; within +10%; reported; reported |

## Tests

None new in `tests/`: the change is in the bench's choice of buildings; the fit and apply code is TASK-583's and
TASK-584's, tested there.

## Not in this task

- Ground insets beyond the box; fetching more survey; tuning on the margins.
