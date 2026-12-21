# TASK-585: LiDAR points as a 3D debug view, to compare roofs and canopy against the survey

Owner 2026-12-21: "add lidar view (manage lod, weight, render speed) as debug overlay in the render; so that one
can compare roof and canopy against lidar."

## Why

TASK-580 to 584 fit roofs, crowns and ground to the USGS 3DEP survey of Ithaca and judge them on orthophotos and
hillshades outside the app. Nobody can yet see, in the app's own 3D view, where a drawn roof or tree sits against
the points it was fitted to.

## Decisions before code

1. **A debug view, not project data.** It sits with the other developer debug views (TASK-400,
   `src/render/debug-settings.ts`, `src/ui/debug-section.tsx`), is a per-viewer preference, and never reaches the
   project, the simulation or their hashes. The points are not saved.
2. **The points come from local LAS files** the developer opens from the debug section ("Open LiDAR (.las)",
   several files at once), read with the importer's own reader (`src/importers/lidar/las.ts`) and placed with
   its projection (`src/importers/lidar/utm.ts`, `src/geo/projection.ts`): UTM zone from the city's longitude,
   points outside the city's frame dropped. No new dependency, no LAZ, nothing fetched. Ithaca's files are
   `lidar-data/<area>.las` (35 to 52 MB, about 1 to 1.5 million points each); they stay out of git.
3. **Heights:** the points are drawn at their elevation in the same vertical frame as the scene's terrain
   (TASK-581 set LiDAR ground into it), so ground points lie on the drawn ground; the offset used is stated in
   the view.
4. **Level of detail by tiles and a point budget.** Points are binned into square tiles; within a tile they are
   stored in a shuffled order, so any prefix is an even sample. Each frame (or when the camera moves) a tile
   draws a prefix whose length falls with its distance to the camera, all tiles together within the point
   budget; tiles outside the view draw nothing. The developer sets the budget (render speed) and the point size
   (weight); the view shows the points drawn and the frame time.
5. **Colour** by the survey's class (ground, vegetation, building, water, other), by height above the drawn
   ground, or by return (single, first of several, last); a class filter hides classes (all but buildings to
   check roofs, all but vegetation to check crowns).

## Setup

Branch `task/585-lidar-view`, cut from `task/583-lidar-roofs`. Push to it only; do not merge it, and open no pull
request. Never commit anything from `lidar-data/`, and ask before committing any image of Ithaca.

## Build

1. `src/render3d/lidar-points.ts` (new): LAS bytes to tiled, shuffled point buffers in the city's frame; the
   per-frame level of detail within a budget; a `THREE.Points` group with a size and colour mode.
2. `debug-settings.ts`: the view's settings (shown, budget, size, colour, classes), stored with the others.
3. `debug-section.tsx`: open files, the controls, points loaded and drawn, frame time.
4. `scene.ts`: the group in the 3D scene while the view is on, its level of detail updated with the camera.

## Evaluation, fixed before any code runs

| What | Measure | Target |
| --- | --- | --- |
| Placement | Median height of the survey's ground points above the drawn terrain in each Ithaca area, and the horizontal offset of building points from their footprints | median within ±0.3 m; building points inside their footprints as in TASK-580's registration |
| Render speed | Frame time with all five Ithaca areas loaded at the default budget, overview and close views (`bench/lidar/look.ts` cameras) | 16.7 ms frames (60 fps) on the bench GPU at the default budget; budget halves at least halve points drawn |
| Level of detail | Points drawn near the camera against far, at the default budget | near tiles drawn whole before far ones are thinned |
| Loading | Time to open the five files | reported |
| Hashes | Project, simulation and `compile` hashes with the view on and off | identical |
| Look | Screenshots of a roof and a canopy against the points | owner's review |

## Tests

`tests/render3d/T585-*.test.ts`: tiling keeps every point; a tile's prefix is an even sample (its mean within a
tile's tenth of the whole); the level of detail draws no more than the budget and nearer tiles fuller; points
outside the city are dropped; a synthetic LAS in a known UTM spot lands at the expected local point. An e2e (light
tier) opens a small synthetic LAS in the debug section and sees points drawn.

## Not in this task

- Our own classification in the view (it needs the importer's classifier per area); streaming EPT tiles from the
  network; any project or simulation change.

## Results

Done 2026-12-21 on `task/585-lidar-view`, not merged. The Debug section's new LiDAR group (3D only) opens
local `.las` files, reads, places and tiles them in a worker, and draws them over the finished 3D frame, tested
against the frame's own depth so the city hides the points behind it. The group sets the budget (250k to 8M,
2M by default), the point size (1 to 6 px, 2 by default), the colour (class, height above the drawn ground on a
0 to 20 m ramp, or return) and the classes shown, and reads out the points loaded, outside the city and drawn,
the frame time, the vertical offset and the survey ground's median against the drawn ground. Measured with
`bench/lidar/view.ts` (`place` in Node, `look` in the app on the GPU) on the TASK-583 Ithaca project and the
five survey areas, 7,088,099 points in all.

| What | Measure | Result | Target |
| --- | --- | --- | --- |
| Placement, height | Survey ground minus drawn ground, median (P10 / P90) | downtown −0.005 (−0.07 / 0.05), Cascadilla −0.005 (−0.18 / 0.14), Arts Quad 0.000, Fall Creek −0.005, Belle Sherman −0.001 m; within 0.3 m: 90.3 to 100%; offset 0 (terrain), whole survey +0.022 m | ±0.3 m: met |
| Placement, plan | Building points (the importer's classifier) inside their footprints, and the registration shift | shifts identical to TASK-580's (downtown 0.26, 0.79; Cascadilla 0.56, 0.94; Arts Quad −0.02, −0.37; Fall Creek 0.25, 0.375 m; Belle Sherman 0.25, −0.25 m); inside at zero shift 66.9, 77.1, 97.5, 53.9, 60.6% | as TASK-580: met (the view draws at the survey's own position; the shift is the survey's, reported) |
| Render speed | Frame time, all five areas loaded, default budget, overview and close in each area | 16.67 ms (60 fps, vsync) in all ten views with the view on and off (one mean 16.76 ms); CPU render 1.5 to 2.9 ms on, 1.0 to 2.7 off | 16.7 ms: met |
| Budget halving | Points drawn at 8M, 4M, 2M, 1M, 500k, 250k, the whole survey in view | 3,874,438 (all in view) twice, then 1,999,832, 999,804, 499,792, 249,803 | halves at least halve: met where the budget binds |
| Level of detail | Share of the points in view drawn by distance (2M, survey view, camera 1,006 m off) | tiles drawn whole up to 905 m, thinned from 917 m, 0.305 of their points at 1,600 m; close and overview views of one area draw every point in view (408,982 and 1,559,748 at Fall Creek) | near whole before far thinned: met |
| Loading | Open the five files (195 MB) to the first frame drawing them | 3.0 s (read, placed and tiled in the worker, then the view built); Node alone 1.8 s | reported |
| Hashes | Simulation hash and the city's SHA-256 before, with the view on, off again; the simulation stepped 60 s with the view and in a page without it | 987723809 and fdd3d38e… throughout; 2560687127 both | identical: met |
| Look | Screenshots | in `lidar-data/view/` (not committed), each with the view off beside it | owner's review |

**What failed or differs.**

- **The survey classes only ground.** Ithaca's 3DEP tiles carry classes 1 (unclassified), 2 (ground), 7 and 18
  (noise) and 17 (bridge deck); no building (6) or vegetation (3 to 5). The class filter therefore cannot show
  "only buildings" or "only vegetation" as decision 5 intended. The view has a sixth group, Unclassified,
  between the brief's five, and the roof and crown screenshots show the unclassified points alone, coloured by
  height above the ground (roofs) and by return (crowns: first of several over canopy, single over roofs).
  Our own classification in the view stays out of scope, as the brief says.
- **GPU time is the only cost the frame time does not hide.** Every view holds 60 fps with vsync. The GPU's
  timer read 4.9 to 5.4 ms on against 5.1 to 5.5 ms off in a first run on a quiet machine; the final run, with
  other programs on the machine, read 7 to 17 ms either way, too noisy to state a cost beyond "within noise".
- **Loading first took 35.7 s.** Two causes: the bench opened the files while the city's 3D build was still
  running in steps (the build, not the points); and three.js computed a bounding sphere over all 7 million
  points for each draw range (one per tile and class group) in the first frame (48 s of it). Each range now takes its
  tile's sphere; the load is 3.0 s.
- **The compile hash** is not read in the app; `compile` is a pure function of the city, whose SHA-256 is
  unchanged.

**Deviations.** A worker (`lidar-worker.ts`) reads, places and tiles the files off the main thread, with a
progress line per file. The points draw in a pass of their own after the frame, against the frame's depth
(`StylePass.sceneDepth`): drawn in the scene they would pass through the style's outline and grading passes.
Near the camera a point grows to the survey's mean spacing (the median tile's area over its points), so close
views read as a surface rather than dots; the size setting is the least size. The height ramp tops out at 20 m
so a house's ridge falls mid-ramp. Extra files: `src/render3d/lidar-worker.ts`, `src/render3d/style-pass.ts`,
`src/ui/lighting-store.ts` (the view's store), `src/ui/debug-frame.ts` (wiring and readout),
`src/ui/app.css`, `playwright.config.ts` (the e2e in the light tier), `tests/render3d/las-file.ts` (a LAS
writer for the tests), `tests/e2e/T585-lidar-view.spec.ts`, `bench/lidar/view.ts`.

**Checks.** `npm run check` passes (499 test files, 3,754 tests passed, 5 skipped); `test:city` 115 files, 589
passed; `test:traffic:light` 5 passed and 1 expected fail; `test:e2e:light` 207 passed, 4 failed, T585
passed. The four fail on the branch's base (1445cc63) as well, run alone on the same machine: `qa-framing`
"Freiburg above the phone sheet in 3D" (timeout), T62 Munich rail and T64 moving-train frame budgets (388 ms
against 357 ms allowed), and `gate1-save` (flaky: 2 of 3 passed on the branch, 3 of 4 on the base).
