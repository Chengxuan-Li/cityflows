# TASK-709: Frankfurt's tiled app on the shared tiled core

Round 6, batch B2 part 3 of the A2 tiled pilot (lead, 2026-12-28). Spec:
`docs/decisions/2026-12-28-shared-basis.md`. On TASK-706 (`task/706-a2-takes-refs`: Frankfurt with
the schema basis). Takes TASK-702, TASK-703 and TASK-704 (`task/704-decode-worker`, the tiled core
that goes to main).

## Problem

- Frankfurt's `src/tiled` holds its own copies of the files the basis puts on main: the grid, the
  levels, the fetch queue, PMTiles, the file cache, pack openings, the tile formats, the coarse
  levels, far roofs, place names, the terrain heights, the stream order and the release reader.
  The basis copies were cut from them (TASK-703, "The cuts") and changed their interfaces: the
  release is generic with an extension point, the grid takes a frame, the formats leave three, the
  layer contract is split, the airfield is no longer named by the core.
- The basis adds a decode worker (TASK-704) and a cancel for requests in flight (TASK-702) that
  Frankfurt's page does not use: it gunzips and decodes every tile on the main thread.

## Change

- Merge `task/704-decode-worker` (with 700, 702 and 703); the core files take the basis versions
  as they are.
- Frankfurt's other files adapt (the "what Frankfurt must change" lists of TASK-703 and TASK-704):
  - its traffic, trains and airport registered on the release's source
    (`source.register({ name, mount, isPath, priorityClass, keepBytes, credits })`) and read as
    `source.joined(name)`; `source.frame` is a `Frame` (`source.frame.fromLonLat(...)`);
  - `everyLevel: ['airfield']` passed to `openSource` and to the packer's `archiveGroup`
    (T589's call too);
  - `layers/types` takes the tile contract from `layers/tile`; `GROUND_TEX` and `shrinkGround`
    from `coarse`; `MAP_KIND`, `CELL_KIND`, the car placement (`carMatrix`, `placeCars`,
    `pointOnLine`) and `SIDE_FILE_BYTES` move into Frankfurt's own files;
  - one `createTileDecoder()` a page (`view.ts`), shared by the views: near, far and layer tiles
    (`view3d.ts`), the coarse levels (`coarse-view.ts`) and the raster ground's full classes
    (`raster-view.ts`, through `LayerViewContext.decoder`) decoded through it with the loader's
    `AbortSignal` and the tile's priority; the 3D geometries made by
    `toBufferGeometry(plain, { bounds, release: true })` (released arrays empty, their count kept);
    the decode stats split the workers' gunzip and decode from the main thread's build.
- Nothing the page draws changes; the core files' behaviour does not change.

## What went where

- `extensions.ts` (new): the three extensions (the traffic at the folder's root, its manifest's
  notices; the trains in class 4 and the airport in class 2, 4 MB kept each: the 8 MB
  `SIDE_FILE_BYTES` as before), `EVERY_LEVEL` (`airfield`) and `openA2Source`. The packer imports
  `EVERY_LEVEL_GROUP` from it and reads the frames it writes through `localOf`.
- `cars.ts` (new): the car placement from `stream3d.ts`, with its tests (`cars.test.ts`);
  `pointOnLine` was already in `detail.ts`. `MAP_KIND` and `CELL_KIND` live in `detail.ts`.
- `coarse-ground.ts` keeps the painting (`paintGround`, the gains, `WATER_SEEN`) and its test
  (`coarse-ground.test.ts`); the tables and `shrinkGround` are the core's `coarse.ts`.
- `core-imports.test.ts` (a core test) names the core's files: on Frankfurt's line its own files
  sit beside them in `src/tiled`. It still holds on main, where every file there is the core's.
- **The terrain heights** (after TASK-704's follow-up, merged): the core's `createGround` takes an
  optional decoder; the 3D view hands it the page's, so the heights tiles decode in the workers
  too, with their priority and cancel. The decode stats count them apart (`decode.heights`).
  Checked on TASK-706's trial root (`a2/r2/709/site-b`, `probe/heights-b.mjs`, `check-b/`): a
  street pose on the Kaiserstrasse in unit `z11-1073-693` decoded 15 heights tiles, all in the
  four workers (`inline` 0; 1.8 ms gunzip and 0.2 ms decode a tile there), the pool without
  errors; the page's one known 404 and no other error.

## Checked outside the repository

`E:/cl_github/cityflows-scratch/a2/r2/709` (no A2 data in git):

- **Repack** (`repack/run.sh`, `repack/cmp.txt`): TASK-706's trial unit packed again from its
  build cache (read only) with this branch and with `task/706-a2-takes-refs`, the pack and then
  the release with the opening bundles: 40 files, all byte-identical (the coarse bundle holds the
  airfield as before); with `--far-derive` too, 42 of 42. The pack is also TASK-706's own trial
  pack, byte for byte.
- **Pictures** (`probe/shots.mjs`, `probe/diff.mjs`, `shots/`): the two builds on TASK-706's trial
  root, five poses at 07:50, 12:30, 17:30 and 22:30, the run paused a minute on; this branch
  twice. Of 20 pictures, 10 are identical pixel for pixel between the builds and the rest differ
  by a mean of at most 0.21 (0-255) and 0.28 % of the pixels; two runs of this branch differ by up
  to 2.56 and 3.3 % (at street level by day one run drew the Hauptwache's place label, metres
  high, and placed the street labels otherwise: the labels' timing, not the build). Every count is
  the same:
  tiles in the scene by kind, each layer's triangles, cars, puppets, trains running and posed,
  aircraft; only the renderer's last-frame triangle count moves, by a few, as it does between two
  runs of one build. No page error but one 404 in both (and FRA's banner from the live packs'
  `vegetation-lite`, TASK-706's known throw, in both).
- **Load and panning** (`probe/load-pan.mjs`): four cold loads each, alternating, then 30 s of
  panning at 1.5 px a metre: the same requests and bytes; the longest main-thread task the same
  (about 285-300 ms, a frame of the view, not the decode); more frames during a fast pan.

## Tests

- The core's tests as the basis has them; Frankfurt's tests moved to the new interfaces.
- One unit's pack (TASK-706's trial unit `z11-1073-693`) packed again from its build cache with
  this branch and with `task/706-a2-takes-refs`: byte-identical pack files.
- The page built from this branch and from `task/706-a2-takes-refs`, on TASK-706's trial root:
  the same poses (street, Hbf, mid zoom in the trial unit; the region overview; FRA's apron) by
  day and by night give the same pictures (pixel diff within the noise of two runs of one build),
  the same stats (tiles, triangles, cars at 07:50 and 17:30, trains, aircraft) and no new page
  errors; the cold load and the longest main-thread task while panning, both builds.
- `npx tsc -b`, `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`, with the
  known failures of the base only.
