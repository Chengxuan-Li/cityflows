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

Pending.
