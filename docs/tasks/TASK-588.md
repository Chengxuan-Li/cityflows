# TASK-588: the LiDAR debug view loads fast

Owner 2026-12-21, after TASK-585: the LiDAR view must load fast.

## Why

TASK-585 draws a survey's points over the 3D city, but only once the city's 3D build has finished: the scene
builds the points (`Scene3D.setLidar`) from the drawn terrain, for the height colour and the ground check. Measured
headless on the dev server (High, D3D11 GPU) with the TASK-586 Ithaca city and all five surveys (7,088,099 points,
237 MB): files chosen after the 3D build are read, placed and tiled in 3.1 s and drawn at 3.1 s, with one 708 ms
main-thread task; files chosen right after the project opens, as a user does, are read in 3.8 s but drawn at 70.6 s,
because they wait for the city's 3D build (about 68 s; 61 s without any LiDAR, so the build's own cost). During
that wait the main thread had 25 long tasks totalling 60.9 s, the longest 28.1 s, a single step of the build,
which is meant to run a few milliseconds a frame (`render3d/steps.ts`).

A first probe of the build's steps (each `next()` of `Scene3D.buildCity` over 200 ms, with a CPU profile of its
window) places the 28 s step in the part "the ground": the terrain's ground mesh (`groundMesh`, 19 s, of which
`cutGround`, the excavation of water and building footprints out of each grid triangle, 16 s), the water
(3 s) and the terrain ground's land-use areas (`buildTerrainGround`, 3 s), with no yield between them. The 8 s
step is the place tints draped on the terrain (`buildPlaces`, whose `drape` cuts them the same way) inside
`buildGeometryParts`.

## Decisions before code

1. **The points do not wait for the build.** They are drawn as soon as the worker has tiled them, at the
   survey's own elevations (absolute, the terrain's vertical frame, TASK-581). While a session's first 3D build
   runs, the 3D canvas (shown, but empty until the build ends) draws the points alone over the scene's
   background, from the camera the build has aimed; nothing of the city is asked of the view between its steps
   but the points' own scene.
2. **What needs the drawn terrain comes after it.** Until the build has finished, the height colour is the
   height above **the survey's own ground**: the lowest ground return in each 4 m cell, empty cells taking the
   nearest cell's, computed in the worker. Once the build has finished, the heights are set against the drawn
   ground (`surfaceAt`) in slices of a frame each and the colour is replaced; the offset and the ground check
   (survey ground against the drawn ground) are read out then, "waiting for the city's 3D build" until then; the
   points are tested against the finished frame's depth as in TASK-585. On a city without terrain the offset
   that brings the survey's ground to 0 applies from then on.
3. **The load's phases are shown** in the LiDAR group: reading file n of m, tiling, uploading, then, while the
   build runs, "heights over the survey's own ground; waiting for the city's 3D build", then fitting to the drawn
   ground.
4. **The view's main-thread work stays under 1 s a task:** the placement and the first colour in the worker; the
   drawn-ground colour in slices; the buffers uploaded in slices if one upload is too long.
5. **The build's long steps are split only where the output is identical**: the same work with yields between
   pieces (generator versions of `cutGround`, `drape` and `groundMesh`, the plain functions running them to the
   end), so the buffers and every hash are unchanged. What cannot be split that way is reported with a proposal
   for a separate task.

## Targets, fixed before code

| What | Measure | Target |
| --- | --- | --- |
| Load, early | Files chosen right after the project opens: time to the first frame drawing the points | ≤ 6 s (today 70.6 s) |
| Load, settled | Files chosen after the 3D build: time to the first frame drawing them | ≤ 3.5 s (today 3.1 s) |
| Main thread, view | Longest main-thread task caused by the view (settled run) | ≤ 1 s (today 0.71 s) |
| Build freeze | Longest single main-thread task of the Ithaca 3D build | cause found; split if output identical, else reported with a proposal |
| Correctness | Height colour and ground readout after the terrain arrives; hashes (simulation, city SHA-256) | as TASK-585's; identical |
| Frame time | TASK-585's ten views at the default budget | within +10% |

Measured with the probe (Playwright on the dev server, High, D3D11, the TASK-586 Ithaca city, the five surveys),
early and settled, before (`task/585-lidar-view`) and after, twice each, before and after runs close together.

## Setup

Branch `task/588-lidar-load` from `task/585-lidar-view`. Push to it only; no merge, no pull request. Nothing from
`lidar-data/` and no image of Ithaca is committed.

## Tests

`tests/render3d/T588-*`: points are drawn before the terrain exists, coloured over the survey's own ground, and
re-coloured against the drawn ground after it; the split ground mesh, cut and drape equal the plain ones
buffer for buffer. The light e2e (`T585-lidar-view.spec.ts`) as needed.

## Results

Measured with the probe on the dev server (High, D3D11, the TASK-586 Ithaca city, the five surveys, 7,088,099
points), before (`task/585-lidar-view`) and after alternated: after, before, after, before, each early then
settled, between 17:21 and 17:34 on one machine. Times are from the files chosen. The frame times are TASK-585's
`bench/lidar/view.ts look`, run after, before, after, before.

| What | Before (two runs) | After (two runs) | Target |
| --- | --- | --- | --- |
| Load, early: first frame drawing the points | 64.7 s, 65.9 s | 3.47 s, 3.49 s (files read 3.36 s, 3.38 s) | ≤ 6 s: met |
| Load, settled: first frame drawing the points | 3.09 s, 2.87 s | 2.88 s, 2.43 s | ≤ 3.5 s: met |
| Main thread, view (settled): longest task | 712 ms, 648 ms | 145 ms, 135 ms | ≤ 1 s: met |
| Build freeze: longest main-thread task, early run | 25.7 s, 26.2 s | 4.44 s, 4.33 s | cause found, split where identical: met; the rest reported below |
| Correctness | readout after the terrain: survey heights +0.00 m, its ground +0.02 m from the drawn ground | the same, Belle Sherman and whole survey | as TASK-585's: met |
| Hashes | simulation 987723809, city SHA-256 5318775101e7…, 60 s stepped 2560687127, view on and off | identical | identical: met |
| Frame time, ten views, view on | frame 16.68, 16.67 ms (the display rate); GPU 7.77, 7.78 ms; render call 3.12, 3.19 ms (means) | frame 16.67, 16.67 ms; GPU 10.34, 7.78 ms; render call 2.58, 1.71 ms | within +10%: met (the first after run's GPU times jump between 7.5 and 18 ms also where nothing drawn changed, in the budget sweep; the second run equals the base view for view) |

**What the user sees.** Files chosen while the city is opening are drawn as soon as they are tiled: the 3D view
opens on the points alone, over the background, aimed where the city's 3D view will open, while the opening
panel still counts its stages ("Drawing the map 4/5" in the screenshot at 5.4 s). The readout says "Heights over
the survey's own ground; waiting for the city's 3D build"; the height colour is the height above the survey's own
ground (lowest ground return per 4 m cell, empty cells taking the nearest cell's), so trees and roofs read
correctly before the terrain exists. When the build ends, the points are set on the drawn ground 65,536 a slice
within 8 ms a frame (all 7.1 M in about 0.8 s: "Setting the points on the drawn ground…"), the colour is
uploaded once and the readout gives the offset and the ground check as TASK-585 did. Choosing the files after the
build, the points are drawn at 2.4 to 2.9 s and set on the ground by 3.3 to 3.7 s. The view's own main-thread
work is now the tiles' upload (the 135 to 145 ms tasks); placement and the first colour are in the worker.

**The build's long steps.** The 28 s step of "the ground" was the ground mesh (`groundMesh`, 19 s, of which
`cutGround` 16 s), the water (3 s) and `buildTerrainGround` (3 s) run with no yield between them; the 8 s step was
the place tints' drape (`buildPlaces`). `cutGround`, `drape` and `groundMesh` now have generator versions
(`cutGroundSteps` yields every 64 grid triangles, `drapeSteps` between patches and triangles,
`groundMeshSteps` between its stages), the plain functions run them to the end, and the scene and
`buildGeometryParts` (`buildPlaces`, the terrain buffers of the surfaces and crossings) use the generators, with
yields also between the ground mesh, its clip, the water and the terrain ground. Every buffer is unchanged: the
FNV hashes of the Ithaca surfaces, slabs, crossings, places, terrain ground, markings, ground mesh (753,004
vertices) and clipped ground are identical before and after, and T588 checks the generators against the plain
functions. The build's steps over 200 ms after the split (CPU profile per step, early run):

| Step | Part | Where | Proposal (separate task) |
| --- | --- | --- | --- |
| 4.7 s | the ground | `buildTerrainGround` (context.ts): land-use areas, `mergeVertices` 0.8 s | steps per area group, as `groundMeshSteps` |
| 3.9 s | labels | `styleExtrasParts` → `waterPlantSpots`: `inWater` tests each candidate against every water polygon (3.4 s in `pointInPolygon`) | a grid index of the water polygons; identical output |
| 2.8 s | roads | `terrainBuffer` → `terrainAreas` (2.4 s: `cellAreas`, `mergeGroundPlanes`) | a generator `terrainAreas` |
| 2.7 s | roads | `buildMarkings` (its `add` 1.5 s, `drape` 0.7 s) | `drapeSteps` inside markings, steps per road |
| 2.6 s | the ground | `buildWater` (`terrainSurfaces` 1.1 s, `gridTriangles` 0.7 s) | steps per water body |
| 1.8 s | roads | `buildPlacesSteps`'s tail: `indexTerrain` → `mergeVertices` 1.3 s | a hashed `mergeVertices` in steps |
| 1.7 s, 1.6 s | footpaths, the ground | the walk surface's drape; the ground mesh's merge and clip | as above |

These keep the frame loop from drawing for up to 4.7 s while the points are already on screen; the build itself
takes as long as before (3D built 64.6 to 66.9 s after the 3D click before, 65.7 to 80.4 s after; the round-two
pair 65.7 and 67.7 s against 64.6 and 66.9 s, round one after ran on a busier machine).

**Tests.** `tests/render3d/T588-lidar-load.test.ts` (6 tests): heights over the survey's own ground on a 10%
slope with a house's hole; points drawn at once, fitted to the drawn ground with one upload; a large survey fitted
over more than two frames; on level ground without terrain the survey lowered to it; `groundMeshSteps` and
`drapeSteps` equal to the plain functions with yields between. T585's unit tests now fit the ground the same way.

**Checks.** `npm run check` passes (500 test files, 3,760 tests passed, 5 skipped); `test:city` 115 files, 589
passed, 9 skipped; `test:traffic:light` 5 passed and 1 expected fail; `test:e2e:light` 89 passed, 1 failed:
`gate1-save`, which fails on the base too (TASK-585's checks); T585's spec passes, now waiting for the points to be
set on the drawn ground.

**Screenshots** (Model city, High, autumn foliage; not committed): `lidar-data/588-bellesherman-during-build-final.png`
(5.4 s after choosing the files, the city still opening), `lidar-data/588-bellesherman-after-build-final.png`
(the points set on the drawn ground, over the built city).
