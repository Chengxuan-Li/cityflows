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

## Results

Done 2026-12-21 on `task/586-lidar-extent`. Each area now fits roofs and places crowns out to 90 m past its box,
with TASK-584's settings and the box's registration shift. The written city carries LiDAR roofs on 1,074
buildings (410 before) and 6,538 crowns (2,503), and its surveyed-tree rings are the grown boxes. Inside the
boxes nothing changed. In the margins the roofs fit the held-out points nearly as well as in the boxes, except
on the Arts Quad's campus buildings; the blind judge finds the fitted margin roofs wrong in 19 of 60 against 49
of 60 for OSM's defaults they replace. Three fixed targets are missed: Cascadilla's and the Arts Quad's margin
points within 0.5 m, and the margin audit in the Arts Quad and Belle Sherman.

| What | Downtown | Cascadilla | Arts Quad | Fall Creek | Belle Sherman (held out) | Target |
| --- | --- | --- | --- | --- | --- | --- |
| Box, points within 0.5 m (TASK-584 → now) | 93.5 → 93.5% | 89.6 → 89.6% | 86.8 → 86.8% | 86.4 → 86.4% | 79.7 → 79.7% | ±0.5 point: met |
| Margin, points within 0.5 m | 88.5% | 84.3% | 70.1% | 88.3% | 84.6% | ≥ box − 5: missed Cascadilla (−5.3), Arts Quad (−16.7) |
| Margin, per-building median; P90 (m) | 0.15; 0.35 | 0.19; 0.39 | 0.22; 0.61 | 0.17; 0.37 | 0.14; 0.45 | report |
| Margin buildings: fitted; under canopy; no points | 133: 129; 3; 1 | 136: 124; 10; 2 | 18: 15; 2; 1 | 237: 232; 5; 0 | 184: 164; 18; 2 | report |
| Margin, split; fans (≥ 4 extra creases) | 63; 0 | 76; 1 | 12; 0 | 115; 4 | 97; 6 | report |
| Margin audit, wrong of 12 (OSM defaults → fitted) | 8 → 3 | 10 → 3 | 9 → 6 | 11 → 2 | 11 → 5 | ≤ 3: missed Arts Quad, Belle Sherman |
| Crowns a hectare, box; margin | 32.3; 41.7 | 78.2; 66.7 | 34.2; 43.5 | 60.7; 65.4 | 72.7; 70.0 | margin ½ to 2× box: met |

The margin's unfitted buildings are those TASK-583 also leaves: under canopy (fewer than half their cells hold
roof returns, most of them in Belle Sherman and Cascadilla's wooded lots) or with no building points.

**Network** identical. **Cost:** frame time 16.67 to 16.99 ms in every view against 16.67 to 17.36 before (+1.9%
at most); the project grows by 1.58 MB (36.7 to 38.3 MB); opening 22.7 to 22.9 s (19.0 to 22.9 s before); roof
fitting 52 to 131 s per area (13 to 37 s), for three times the buildings.

**Audit:** `bench/lidar/roof-audit.ts --margin 90` samples 12 margin buildings an area that the fit roofs, drawn
before (TASK-584's city: OSM's defaults) and after, judged blind by a fresh judge (R 40, W 68, U 12 of 120 tiles).
The fitted roofs judged wrong are, as in the boxes, mostly a pitched wing or slope drawn flat (13 of 19); the
rest a ridge across, a gable as one slope, a hip as a gable or the reverse. No fan or stripe was judged wrong.

**LiDAR view** (TASK-585, autumn): across Belle Sherman's old box edge the buildings past it were drawn several
metres above the survey's roof returns; after, the returns lie on them, and the margin's trees have crowns. A tall
tree inside the box near house 6700 still has none (a TASK-582 canopy miss, not this task's).

**Checks:** `npm run check`, 499 files passed, 1 skipped; 3,748 tests passed, 5 skipped; build OK. `test:city`
589 passed, 9 skipped; `test:traffic:light` 5 passed, 1 expected fail; `test:e2e:light` 88 passed, 1 skipped, 1
failed: `gate1-save`, the flake that also fails on TASK-582's commit (TASK-584's Results).

**What still fails, and why.**
- *The Arts Quad's margin* holds 18 large campus buildings with wings at several levels, the outlines TASK-583
  and TASK-584 already found hardest; six cuts and box shapes leave pitched wings flat.
- *Flat wings on pitched houses* are the main error in both boxes and margins: a part cut on a slope fits it as
  flat when its points are few.

Images and judgments stay in `lidar-data/` (`roof-audit/m586-*`, `judged-m586.txt`, `look-586/`), not committed.
