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
