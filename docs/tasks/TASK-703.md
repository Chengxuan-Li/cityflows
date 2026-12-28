# TASK-703: The tiled core on main, part 2: the formats, the release and the stream

Round 6, batch B1 (lead, 2026-12-27). Spec: `docs/decisions/2026-12-28-shared-basis.md` ("The
tiled core", "The cuts" 1 and 3 to 6, "Formats and versions", "The release"). Source:
`claude/a2-round2` at `2fcfa04f`. On TASK-702 (grid, frames, fetching).

## Problem

- The tile formats and the release reader live on `claude/a2-round2` only, tied to Frankfurt:
  `coarse.ts` imports the build side's ground painter (127 files with it), the formats import
  three, the layer contract mixes the tile, build and view halves, `stream3d.ts` holds the car
  placement, and the release reader names Frankfurt's traffic, trains and airport.
- No format has a byte test: the live A2 release (42 GB) is the only reference.

## Change

- `src/tiled/format.ts` (the container, `CFT1` version 2, and `COARSE_LAYER`: cut 3),
  `geometry3d.ts`, `layers/format.ts`, `layers/tile.ts`, `coarse.ts`, `far-roofs.ts`,
  `place-names.ts`, `layers/terrain/heights.ts`, `layers/terrain/view.ts`, `stream3d.ts`,
  `release.ts`, `three-adapter.ts`, with their tests, at the paths Frankfurt uses. Nothing on main
  imports them yet.
- **Cut 1**: `coarse.ts` holds `GROUND_TEX`, the sRGB tables, `shrinkGround`, `ROOF_SEEN` and
  `ROAD_GAIN`; painting the ground picture stays with the build.
- **Cut 4**: `stream3d.ts` keeps which tiles are wanted, in what order, and covering; the car
  placement and `pointOnLine` stay with Frankfurt's traffic display.
- **Cut 5**: `layers/tile.ts` is the tile contract (grids, a tile's content, a decoded tile); the
  build and view contracts stay per app.
- **Cut 6**: the formats check a geometry by its fields; `three-adapter.ts` holds
  `toBufferGeometry` and `cutFarLayer`, the only core file that imports three.
- `place-names.ts` and the terrain heights take their outside types by shape (no `render` or
  `schema` import).
- **The release** is generic: packs, groups, opening bundles, wanted tiles, synthesised
  manifests, retries, the coarse join and the derived layers. An app registers what else it ships
  (`TileSource.register({ name, mount, isPath, priorityClass, keepBytes, credits })`), read from
  the release's `join.ext`, or, for release version 2, from its typed `join.<name>` (so the live
  A2 release reads as before). The layers that open with the coarse levels come from the layer
  entries' `group` or `openSource`'s `everyLevel`. A release's or pack's frame names its kind; a
  version 2 frame (a `GeoReference`) is the local frame; a frame of another kind is refused.
  Tile reads pass the queue's `AbortSignal` to their fetch.
- **Versions**: the container (2) and the release (2) keep their numbers; each reader lists the
  versions it reads.

## Tests

- `tests/tiled/T703-golden.test.ts`: golden vectors: a fixed small input for the container, the
  near and far 3D tiles, a layer tile, a coarse tile, the place names and a release file, its
  encoded bytes pinned by sha256 and decoded back. The same inputs encoded by `claude/a2-round2`
  at `2fcfa04f` give the same hashes (checked outside the repository, below).
- The a2 tests of these files: `coarse.test.ts` (less the ground painter), `far-roofs.test.ts`,
  `place-names.test.ts`, `release.test.ts`, `stream3d.test.ts` (less the cars), the layer tile
  round trip, `T584-fetch-once.test.ts` through registered extensions; plus the release's
  extension point, frames and cancel, and `three-adapter.test.ts`.
- `src/tiled/core-imports.test.ts` (TASK-702) with three allowed in `three-adapter.ts` only.

## Checked outside the repository

Scripts and their output in `E:/cl_github/cityflows-scratch/a2/r2/702` (no A2 data in git):

- `golden-compare.mjs`: the 17 golden cases encoded by this copy and by `claude/a2-round2` at
  `2fcfa04f` (its `coarse-ground.ts` for `shrinkGround`): all 17 byte-identical, the hashes those
  the test pins.
- `live-decode.mjs`: the live release (`a2/online/tiles/a2-lite`, release `84476f91d5113708`,
  read only): every hosted archive of the packs round the A2 origin (`11/1073/693`) and FRA
  (`11/1072/694`), and the join's coarse levels, far tiles with their roofs, tree clumps and place
  names. 347 checks, all the same: each archive's header, metadata and tiles read by both readers;
  each tile decoded by both (container, near and far 3D tiles, every layer, coarse tiles, terrain
  heights sampled at 200 points, the opening bundles, 3,924 place names and their candidates); 65
  tiles of 31 kinds (near 3D, far 3D with and without roofs, every layer) encoded again by this copy
  from what it decoded, giving the stored bytes; and the release read through each copy's source
  (Frankfurt's traffic, trains and airport registered on this one): its frame, nine tiles and side
  files, the traffic manifest, credits, coarse levels and tiles, place names and the 479 near
  entries of the 3D manifest both had opened.
