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
