# TASK-581: LiDAR ground grid in Ithaca: the app's terrain from the survey's ground

Owner 2026-12-21, after TASK-580's results: "it looks satisfactory, and I think we may proceed to the next step".
This is the next step that TASK-580 names ("The LiDAR ground grid, the next task, informed by the numbers in step
4") and item 2 of `docs/decisions/2026-12-21-data-sources.md` (ground from LiDAR, and the surface-model
correction). Read the decision note and TASK-580's Results first.

## Why

The app's terrain in Ithaca is AWS Terrain Tiles: 10 m cells, heights in decimetres (`City['terrain']`). TASK-580
measured the LiDAR ground against it (median, P90):

| downtown | cascadilla | artsquad | fallcreek |
| --- | --- | --- | --- |
| 0.22, 0.73 m | 1.59, 7.09 m | 0.24, 1.60 m | −0.16, 0.61 m |

TASK-580 stores building and tree heights above the LiDAR's ground, and the app stands them on its own terrain.
So where the two grounds disagree, the drawn roofs and crowns are off by the same amount: by metres in the
Cascadilla gorge. This task gives the surveyed areas the survey's ground.

## Decisions before code

1. **Contract** (open; the owner decides after Phase 0): every renderer module samples the one
   `City['terrain']` grid (`src/render3d/terrain.ts` `terrainHeights`).
   - **A, no contract change, the default:** write the LiDAR ground into that grid's cells inside the surveyed
     areas, at the grid's own spacing (10 m in Ithaca).
   - **B, a contract change:** finer grids over the surveyed areas, such as
     `terrain.patches?: { source, originM, cellM, cols, rows, baseM, heights }[]`, sampled before the city grid.
     Four 300 m areas at 2 m are about 45 KB each. B needs the owner's and the lead's approval and the
     `docs/architecture.md` text. Build it only if Phase 0 shows that A misses the ground target and B meets it.
2. **Areas:** the four TASK-580 areas are now development areas. The held-out area is Belle Sherman, UTM 18N box
   `[378080, 4699490, 378380, 4699790]`: 108 buildings, 32 m of relief, median slope 8% in today's terrain. Add it
   to `bench/lidar/areas.json` as `bellesherman` with role `held-out`, set Fall Creek's role to `development`, and
   fetch it with
   `uv run bench/lidar/fetch_ept.py bellesherman`, before any code runs.

## Setup

As TASK-580's "Setup on a new machine", on branch `task/581-lidar-ground`, which is cut from
`task/580-lidar-spike` and holds its code. Push to `task/581-lidar-ground` only. Do not merge it, and open no
pull request unless the owner asks. `lidar-data/` stays out of git; ask before committing any image of Ithaca.

## Build

1. **Ground grid** (`src/importers/lidar/ground.ts`, no Node or DOM APIs): from the classified points
   (`classify()`), a 2 m grid of ground heights over each area:
   - the survey's class 2 where it has it, else ours;
   - never bridge decks (17) or water (9);
   - filled under buildings and other gaps from the ground around them, as `classify()` fills its terrain;
   - each area's box plus a 30 m margin, which the fetch's 110 m margin covers.
2. **Phase 0, measure:** withhold 20% of the ground points (`hash01`, as TASK-580). Score against them:
   - the 2 m grid;
   - the same ground averaged to the city grid's 10 m cells (option A);
   - today's terrain.

   Report per area. Stop and report to the owner, who picks A or B.
3. **Write the ground into the city** (`src/importers/lidar/apply.ts`, `bench/lidar/run.ts`):
   - inside each area's ring, the LiDAR ground;
   - over a 30 m band outside the ring, a blend from the LiDAR ground to today's terrain, so the edge has no step;
   - `terrain.source` gains the survey's name after the tiles', and `City.sources` keeps the survey's entry.
4. **What stands on the ground:** check each in the app on the new terrain, and report what moves:
   - buildings (`render3d/footing.ts`);
   - trees;
   - roads, kerbs and paving (`render3d/heights.ts`, `geometry.ts`);
   - rail;
   - bridges and their spans;
   - water levels;
   - the wooded banks.

   Fix only what the new ground breaks, within the files that draw it, and list them.
5. **Surface-model correction, measured only:** in all five areas, today's terrain against the LiDAR ground, by
   land cover (under buildings, woods, open ground, paving) and by slope (under 5%, 5 to 15%, over 15%). This
   is the input for a correction where a city has only global models (GLO-30 is a surface model). Build no
   correction in this task.

## Evaluation, fixed before any code runs

Tune on the development areas (downtown, cascadilla, artsquad, fallcreek). Score Belle Sherman once, at the end,
with the settings frozen, and report it separately. Report every number, including the ones that miss.

| What | Measure | Target |
| --- | --- | --- |
| Ground | The drawn terrain against the held-out 20% of LiDAR ground points, inside the areas: median and P90 of the absolute error, per area; today's beside | median 0.10 m or less, P90 0.30 m or less |
| Seam | Over the blend band: the steepest cell-to-cell slope against the steeper of the two sources there; the screenshots | no slope over the steeper source's; no step visible |
| Roofs in place | The drawn roof surface, absolute height, against the held-out class 6 points, per building, median over buildings; with today's terrain beside | median 0.30 m or less, P90 1.5 m or less |
| Trees in place | Drawn crown top against the LiDAR crown top, absolute | report |
| Roads | Drawn road surface at centreline samples every 10 m (no bridges, tunnels or ramps) against the LiDAR ground | median 0.30 m or less; report P90 and today's |
| Network | `compile(city)` with the new terrain against without (terrain is display only, TASK-105) | hashes identical |
| Correction input | Today's terrain error by land cover and slope, five areas | report |
| Cost | Added project size; open time; 3D frame time (Model city style, High), `bench/lidar/look.ts` | frame time within +10% |
| Look | Before and after screenshots of each area in 3D, the Cascadilla gorge above all | owner's review |

## Tests

`tests/importers/T581-*.test.ts` and `src/importers/lidar/*.test.ts`:
- The ground grid of a synthetic scene: a sloping plane with noise, a house (filled under it), a bridge deck (not
  ground) and a pond (not ground).
- Averaging to a coarser grid keeps the mean height of each cell.
- The blend has no step at either edge of its band.
- With option B only: patches survive save and open, are rejected at the boundary when malformed, and the 3D view
  samples a patch before the city grid.
- `compile(city)` hashes are unchanged by the new terrain.

`npm run check`, `npm run test:city`, `test:traffic:light` and `test:e2e:light` must pass.

## Report

When done, fill these in:
- `## Results` in this file: the table above with numbers, then what failed and why.
- The TASK-581 row in `docs/plan.md`.

Commit with Conventional Commits and push to `task/581-lidar-ground`.

## Not in this task

- Crowns on roof edges (TASK-580's finding): a task of its own, with a re-score of the tree numbers.
- A ground grid for the whole city or other cities.
- A correction for surface models, beyond the measurement above.
- Buildings' parts, Overture, measured fallbacks.
- The large-regions terrain plan (`2026-12-20-large-regions-plan.md` on `claude/tiled-region`, not on any branch
  this one sees): if option B is chosen, its patches must agree with that plan; ask the lead for it first.

## Phase 0 (2026-12-21): the ground on the city grid, a 5 m grid and 2 m patches

`bench/lidar/ground.ts`, on the four development areas; Belle Sherman is not scored (the script refuses it without
`--score-held-out`). 20% of the ground points are withheld (`hash01 < 0.2`, as TASK-580). The ground grid is built
from the rest over each area's box and a 30 m margin. Each surface is drawn as the app draws terrain (two
triangles per cell, `render3d/terrain.ts` `surfaceAt`, which a test checks `nodeSurfaceAt` against) and stored as
the app stores it (int16 decimetres; B also in centimetres):

- **today:** the AWS Terrain Tiles grid as it is (10 m).
- **A averaged / A fitted:** the LiDAR ground on today's 10 m nodes, the mean over each node's cell, then the node
  heights whose triangles come closest to the 2 m ground (least squares), the best that A can draw.
- **C:** the same fit on a 5 m grid for the whole city.
- **B:** node grids of the LiDAR ground at 2 m and, for scale, 1 m.

Absolute error at the withheld ground points inside the area, median and P90, metres (target: 0.10 and 0.30):

| Surface | downtown | cascadilla | artsquad | fallcreek |
| --- | --- | --- | --- | --- |
| today | 0.22, 0.66 | 1.65, 7.06 | 0.52, 1.40 | 0.21, 0.63 |
| A averaged, dm | 0.05, 0.13 | 0.22, 0.96 | 0.09, 0.27 | 0.06, 0.15 |
| A fitted, dm | 0.04, 0.12 | **0.18, 0.71** | 0.04, 0.15 | 0.05, 0.14 |
| C 5 m fitted, dm | 0.03, 0.09 | 0.09, **0.34** | 0.03, 0.08 | 0.04, 0.10 |
| B 2 m, dm | 0.03, 0.07 | 0.05, 0.19 | 0.02, 0.06 | 0.03, 0.07 |
| B 2 m, cm | 0.02, 0.06 | 0.04, 0.19 | 0.02, 0.05 | 0.02, 0.06 |
| B 1 m, cm | 0.02, 0.05 | 0.03, 0.14 | 0.01, 0.04 | 0.02, 0.05 |

Withheld points: 25,798, 25,996, 77,292 and 49,928. On slopes over 15% (13,893 points in Cascadilla, 20,832 in the
Arts Quad, under 200 elsewhere), P90: A fitted 0.94 and 0.20 m, C 0.46 and 0.10 m, B 2 m 0.27 and 0.07 m. Bias
is under 1 cm for every LiDAR surface; today's is +1.52 m in Cascadilla.

- **A** meets the target in three areas and misses it in Cascadilla, where 10 m triangles cannot follow the gorge.
- **C** misses Cascadilla's P90 too (0.34 m), and stores the whole city at 5 m: about 3.0 MB of heights against
  0.74 MB today, four times the size for detail that only the surveyed areas have.
- **B at 2 m** meets the target in all four areas. Decimetres cost 0.01 m of median at most; centimetres need no
  more bytes (int16 centimetres reach ±327 m about `baseM`). A patch of an area and its margin is 90 KB of
  base64 at 2 m, 360 KB at 1 m; the brief's 45 KB was for the box without the margin.
- **The grid itself:** each node is the median of the ground points within a cell of it (77 to 86% of the nodes at
  2 m); the rest, under buildings and bridges, are filled as a membrane through the measured nodes, which keeps a
  slope a slope. A plane through the points instead of their median removes a bias beside walls on a slope (a
  synthetic deck's end: 0.10 m) but did no better on the withheld points (Cascadilla P90 0.197 m against 0.187 m
  with a plane only where the points lie to one side; 0.215 m with one at every node), so it is off
  (`groundSettings.planeFit`) until Phase 3 shows whether footings need it.

**Decision for the owner:** A, B or C. Phase 0 shows A misses the ground target and B meets it, so by the brief B
is the one to build, with its contract change (`src/schema/city*.ts`, `src/render3d/terrain.ts`,
`docs/architecture.md`) and the lead's check against the large-regions plan. If B: the field cannot be called
`patches`, which `render3d/terrain.ts` already uses for building and water floors.

## Results (2026-12-21): option B, 2 m insets

The owner chose B. The field is `terrain.insets` (`patches` is taken). Each surveyed area's inset is its box plus
a 30 m band, snapped outward to the city grid's lines: 186 to 191 nodes a side at 2 m, 92 to 97 KB of base64. Inside
the area, an inset is the LiDAR ground grid (`ground.ts` `groundGrid`, built from the ground points not held out).
Over the band it eases into today's terrain (smoothstep on the distance from the area), and its outermost nodes are
drawn at the city grid's surface. `bench/lidar/run.ts` builds the insets and `applyLidar` writes them. The new
`bench/lidar/place.ts` scores what stands on the drawn ground: the city that `run.ts` writes, graded for roads as
the 3D view draws it, against today's terrain under the same buildings, trees and roads, on the held-out 20%.

Development areas, after one change (road grading on insets, below), median and P90 in metres:

| What | Target | downtown | cascadilla | artsquad | fallcreek |
| --- | --- | --- | --- | --- | --- |
| Ground, drawn | 0.10, 0.30 | 0.03, 0.09 | 0.06, 0.26 | 0.02, 0.06 | 0.03, 0.08 |
| Ground, today | | 0.22, 0.66 | 1.87, 6.39 | 0.52, 1.43 | 0.21, 0.62 |
| Roofs in place, drawn | 0.30, 1.5 | 0.07, 0.24 | 0.13, 0.39 | 0.23, **2.52** | 0.10, 0.38 |
| Roofs in place, today | | 0.40, 0.88 | 2.19, 4.71 | 1.17, 1.72 | 0.20, 0.70 |
| Trees in place, drawn | report | 0.03, 0.09 | 0.07, 0.37 | 0.02, 0.09 | 0.03, 0.08 |
| Trees in place, today | | 0.18, 0.54 | 2.27, 6.55 | 0.71, 1.95 | 0.19, 0.68 |
| Roads, drawn | 0.30 median | 0.03, 0.11 | 0.12, 0.46 | 0.13, 0.34 | 0.02, 0.08 |
| Roads, today | | 0.16, 0.55 | 1.02, 4.74 | 0.73, 1.32 | 0.17, 0.48 |
| Seam: band samples steeper than both sources by over 5 points | none | 0.9% | **7.2%** | **4.0%** | **1.6%** |
| Seam: most excess slope; step at the inset's edge | none | 0.08; 0 m | **0.42**; 0 m | **0.16**; 0 m | **0.10**; 0 m |

Held-out points: ground 25,798, 25,997, 77,292 and 49,928; roofs (buildings with 5 or more held-out roof returns)
80, 54, 4 and 179; crowns 422, 882, 452 and 820; road samples 162, 181, 54 and 275. `compile(city)` hashes are
identical with and without the insets (`network.identical` in `lidar-data/out/place.json`, and the T581 test).

- **Ground.** All four areas meet the target. Without road grading the insets alone score 0.02 to 0.05 median and
  0.06 to 0.19 P90. Grading moves the ground by more than 5 cm at 2 to 16% of the held-out points (under carriageways); there the error
  is 0.07 to 0.16 median and 0.15 to 0.47 P90.
- **Road grading on insets (the one change).** The first run graded inset nodes as it grades the 10 m grid: every
  node to a sidewalk and a grid cell beyond the carriageway took the road's plane, then a 15 m shoulder eased back.
  Cascadilla's drawn ground was 0.21 and 1.44 (the insets alone, 0.05 and 0.19). The grid's zone flattens
  sidewalks, kerbs and banks that the survey measured. On an inset only the nodes under the carriageway now take
  the road's plane, with no shoulder (`grading.insetFullM`, `insetShoulderM`; Cascadilla with a 3 m shoulder
  0.10 and 0.65, with none 0.09 and 0.50, with no zone beyond the carriageway 0.06 and 0.26).
- **Roofs in place.** Each building's held-out roof returns against the roof drawn for the held-out fit, standing
  on `buildingBase` over the drawn terrain. The drawn base now lies within 0.05 to 0.08 m of the fit's own ground at
  the median (today 0.16 to 2.30 m). The Arts Quad's P90 misses on 4 buildings, and it is the fit's, not the
  ground's: on the fit's own ground the same buildings score 0.07 and 2.51.
- **Trees in place.** The crown's height is measured above the LiDAR ground, so the drawn crown top is off by the
  drawn ground at its trunk against the LiDAR ground there.
- **Roads.** At-grade centrelines every 10 m, no bridges, tunnels or ramps, against the median of the held-out
  ground returns within 1.5 m. All meet the median; Cascadilla's P90 is the grade profile's smoothing on the
  gorge's roads.
- **Seam: misses.** The step at an inset's edge is 0, by construction (the edge nodes are the grid's surface).
  The slope over the band is not bounded by the two sources' slopes: blending surfaces that differ by d over a
  band of width b adds up to 1.5 d / b of slope (smoothstep's steepest). In Cascadilla today's terrain is metres
  off beside the gorge, so 7.2% of the band is more than 5 points steeper than either source, at most 42 points
  steeper. A wider band where the two differ most would lower it in proportion; the band is fixed at 30 m by the
  brief, so it is reported, not tuned. The screenshots show whether it is visible.

**Belle Sherman (held out), scored once with the settings above frozen** (`run.ts --with-held-out`): ground 0.04 and
0.14 (today 0.87 and 2.03; the insets alone 0.03 and 0.10), roofs in place 0.12 and 0.56 over 90 buildings (today 1.08
and 2.27; on the fit's own ground 0.08 and 0.48), trees 0.04 and 0.14 over 857 crowns (today 0.93 and 2.18), roads
0.10 and 0.34 over 177 samples (today 0.64 and 1.36). Seam: 5.0% of the band more than 5 points steeper than either
source, at most 15 points; no step at the edge. Every target is met but the seam's. Its TASK-580 scores, for the
record: ground recall 98.6%, precision 92.7%; heights scored on 87 buildings, median 1.1 m (today 3.4 m); held-out
roof surface 0.29 and 0.80 over 90 buildings.

**Correction input** (today's 10 m surface minus the LiDAR ground on measured 2 m nodes, five areas; by OSM land
cover and today's slope, since a correction made for places without a survey can know only those; bias, median
absolute, P90 absolute, metres):

| Cover | Slope under 5% | 5 to 15% | 15 to 30% | 30% and over |
| --- | --- | --- | --- | --- |
| open (no mapped cover) | -0.18, 0.23, 0.85 (17,143) | -0.90, 0.93, 1.97 (18,130) | -0.93, 0.96, 2.66 (1,853) | |
| building | -0.17, 0.31, 1.55 (2,218) | -1.10, 1.15, 2.47 (1,011) | -1.72, 1.92, 3.79 (302) | -4.53, 4.53, 6.96 (100) |
| green | -0.43, 0.43, 0.69 (989) | -0.45, 0.51, 1.26 (1,030) | -1.92, 1.92, 2.29 (20) | |
| water (the creeks) | +0.10, 0.25, 0.94 (24,281) | -0.31, 0.62, 2.25 (12,961) | -0.50, 1.00, 3.14 (9,038) | -5.31, 5.42, 10.67 (4,905) |

Today's terrain lies below the ground, and further below the steeper it is: about 0.2 m on the flat, 0.9 m at 5 to
15%, 1 to 2 m at 15 to 30%, 4.5 to 5.3 m on the gorge walls (no mapped wood in these areas, so no canopy reading).
A correction by slope alone would take most of it; the gorge walls need the survey. Measured only, as the brief
says; nothing is corrected.

**Cost** (`look.ts --before` the same city without its insets `--after` with them; two rounds, RTX 4070 SUPER, Model
city, High): the project grows by 377 KB (36.02 to 36.40 MB, +1.0%; the four development insets plus Belle Sherman's
in the city written last). Opening it takes 23.3 s against 22.8 s (+2%). Frame time is 16.72 ms against 16.71 ms
(the display's 60 Hz holds both); the GPU's render time per frame is 2.73 ms against 3.23 ms over the ten views
(lower with the insets; why was not looked into). Within the target.

**Look** (`lidar-data/look-581/`, local, not committed; sent to the owner). Cascadilla: the vertical walls that the
10 m terrain made the creek cut (several metres high) are mostly gone, and the gorge's sides and the slope above
it are the survey's. Houses and trees stand as before. Two things show at 2 m that did not at 10 m:
- Narrow draped strips (paths along the gorge, the margin of Cascadilla Park Road) show a saw-tooth of light and
  dark triangles: they lie on 2 m facets of uneven ground, each flat-shaded.
- Beside a road on a hillside the ground now folds at the carriageway's edge, since only the carriageway takes the
  road's plane (the change above).
No step is visible where an inset meets the grid. Owner, 2026-12-21: the strips are acceptable. Later, paths
may be flattened, or drawn as an entity with a flat top a little above the terrain; not in this task.

**What failed and why.**
- Seam: the band is steeper than both sources in 0.9 to 7.2% of its samples (5.0% in Belle Sherman), by up to 42
  points in Cascadilla. A 30 m blend between surfaces metres apart cannot meet "no slope over the steeper
  source's"; a band widened where they differ most would.
- Roofs in place, Arts Quad P90 (2.52 m over 4 buildings): the roof fit's, not the ground's.
- Not done: the lead's check against the large-regions plan (`2026-12-20-large-regions-plan.md` is in no checkout
  here).

**Deviations and changes beyond the brief's files.**
- `terrain.source` is unchanged: the survey is credited through `City.sources`, which the manifest already lists, and
  each inset names it by key, so appending the name would print it twice.
- `render3d/terrain.ts`: `triangulate` tested a hole against an open ring (clipper's), so a hole whose first corner
  lay past the missing closing edge was dropped and filled. It now closes the ring. This touches every city's
  ground mesh; unit, city and e2e tiers pass with it.
- `render3d/heights.ts` (grading on insets), `render3d/footing.ts` (footings on the inset's lattice),
  `importers/lidar/apply.ts`, `bench/lidar/look.ts` (`--before`, `--after`, `--out`, open times).
- `bench/lidar/run.ts` runs the development areas by default and the held-out one only with `--with-held-out`, and
  needs `--experimental-transform-types` now that it scores the drawn city.
