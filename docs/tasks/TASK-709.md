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
  - one `createTileDecoder()` a page, shared by the views: near, far and layer tiles
    (`view3d.ts`), the coarse levels (`coarse-view.ts`), the rasters (`raster-view.ts`) and the
    terrain heights decoded through it with the loader's `AbortSignal`; the 3D geometries made by
    `toBufferGeometry(plain, { bounds, release: true })` (released arrays empty, their count kept);
    the decode stats split the worker's ms from the main thread's.
- Nothing the page draws changes; the core files' behaviour does not change.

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
