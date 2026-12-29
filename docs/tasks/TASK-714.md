# TASK-714: Frankfurt's buildings made in the browser from their facts (a test)

Round 6b of the A2 tiled pilot, batch B3, wave 2 (lead, 2026-12-29; the globe's ask 4 and its
question 5). A test that ends in a recommendation for the owner (gate G3); nothing rolls out.
Decision note: `docs/decisions/2026-12-29-split-variant.md`. Builds on TASK-712 (the ref table and
the `facts` extension) and TASK-721 (heights: one terrain a pack).

## Problem

- **Is a split worth it?** The globe asks whether a hosted pack should hold the streets, rail,
  bridges and ground, and the browser build the buildings (and the trees and decor) from facts.
  Frankfurt bakes everything; nobody has measured what the browser would pay to make our buildings
  from TASK-712's facts and footprints, what it saves on the wire, or where the two disagree.

## Change

- **The generator in a worker** (`src/tiled/gen-buildings.ts`, `src/tiled/gen-worker.ts`): a near
  block's buildings made from the facts and footprints of its z16 tiles and those round it, with
  the shared generator as the bake runs it (`buildContextSteps` with the block's ownership,
  `guessedRoofs`, `rooftopProps`, facade normals smoothed, seeds from the refs), on the pack's
  own terrain (`terrain-heights`), and written as the near 3D tile's `detailedBuildings` (with its
  ref table) and the `roofs` layer's tile would be. The request and its answer are an app kind of
  the container (`tile-protocol.ts` `tiled`), run in a pool of the core's decode workers (the
  core's handler for every other kind) beside the page's own.
- **The page option** (`&gen=buildings`; `src/tiled/gen-view.ts`, small hunks in `view3d.ts`):
  for each near tile of the generating unit (`&gen-unit=11-1073-693`, the default) that the view
  loads, the facts and heights are read, the block generated, and the shipped `detailedBuildings`
  and `roofs` tile replaced by the generated ones (the roofs tile is then not fetched). Far tiles
  and every other unit stay as shipped. `window.cityflowsTiled.stats().gen` counts blocks, ms and
  bytes. The default page is unchanged.
- **Measured** (outside the repository, `a2/r2/714`): bytes, worker ms a block, frame cost, time
  until the buildings are shown, geometry (triangles and a vertex hash per building), pixels at
  three poses against the shipped page, seams at the unit's edge; the note's recommendation.

## In scope

- `src/tiled/gen-buildings.ts`, `src/tiled/gen-worker.ts`, `src/tiled/gen-view.ts` (new)
- small hunks in `src/tiled/view3d.ts` (the near tile and roofs layer loads, the stats)
- `tests/tiled/T714-gen-buildings.test.ts` (new)
- `docs/tasks/TASK-714.md`, `docs/decisions/2026-12-29-split-variant.md`

## Out of scope

- `src/tiled/geometry3d.ts`, the bake (`bench/tiles-build-3d.ts`, the layer builders), the
  render3d building material (TASK-722); the core files (`src/tiled/core-imports.test.ts`);
  `src/schema` and the facts format.
- Vegetation and decor: measured and costed in the note, not built.
- Any rebuild or upload.

## Tests

- `tests/tiled/T714-gen-buildings.test.ts`: Lübeck's old town on the global grid: a block's
  buildings made from its facts and footprints (and its neighbours') on the bake's ground are the
  bake's: the same refs, and every triangle of each the same positions; every attribute too with
  the land use and points the facts lack, only some walls' style without them; the roofs tile's
  guessed roofs and props likewise; the heights mosaic of a grid's blocks samples as the whole grid
  does; the request round-trips through its container and the worker's function.
- The probe (`a2/r2/714/probes`): the page at three poses and flying in, `&gen=buildings` against
  the shipped page; cars 84,116 / 38,882 / 1,541 on the default page; only the known 404.
