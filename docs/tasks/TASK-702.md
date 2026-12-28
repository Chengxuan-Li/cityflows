# TASK-702: The tiled core on main, part 1: the grid, its frames and the fetching

Round 6, batch B1 (lead, 2026-12-27). Spec: `docs/decisions/2026-12-28-shared-basis.md` ("The
tiled core", "The cuts" 2, "The frame", "The request queue"). Source: `claude/a2-round2` at
`2fcfa04f`. TASK-703 (the formats and the release) builds on this branch.

## Problem

- Main has no `src/tiled`. Frankfurt's grid, levels and fetching live on `claude/a2-round2` only;
  the globe (`prototype/globe`) has its own request loop without a cap, priority or cancel.
- The grid assumes one frame: a place's local Web Mercator frame on a 1/1024 m lattice. The globe
  works in world z14 integer units, one frame a z14 tile.
- `pack-open.ts` names Frankfurt's airfield layer.
- The fetch queue drops a request no longer wanted only before it starts; one in flight runs on.

## Change

- `src/tiled/grid.ts`, `lod.ts`, `tiles.ts`, `pmtiles.ts`, `file-cache.ts`, `pack-open.ts` at the
  paths Frankfurt uses, with their tests. Nothing on main imports them yet.
- **The frame** (`grid.ts`): `Frame` carries the grid (tile squares, `tileAt`, `sizeAt` in its
  coordinates), the snap quantum, whether stored positions are from a tile's corner or middle,
  lon/lat conversion, the placement of a tile into a scene, and a serialisable `FrameId`;
  `frameOf(id)` refuses a kind it does not know. `localFrame(geo)` is Frankfurt's frame, its grid
  `globalGrid(geo)` unchanged; `worldFrame()` is the globe's (4,096 units a z14 tile, 2^26 round
  the world, a tile placed into the session's scene by a translate and a scale).
- **Cut 2** (`pack-open.ts`): `archiveGroup(layer, grid, everyLevel)` takes the layers that open
  with the coarse levels as a parameter; it imports only `pmtiles.ts`.
- **Cancel** (`tiles.ts`): a queued task gets an `AbortSignal`, aborted when its priority reads as
  no longer wanted (Infinity) at a pump while it runs; the loader's `load` gets one, aborted when a
  `want` no longer names its key. A cancelled request ends as `Skipped`. The queue's order, its cap
  (a slot frees when the task settles) and the loader's cache rules are unchanged.
- The core imports nothing outside `src/tiled` but `geo/projection` (types).

## Tests

- `src/tiled/grid.test.ts`: a2's tests; Frankfurt's frame pinned bit for bit against a2's
  `grid.ts` (tile side, lattice anchor, corners and `tileAt` round the A2 origin 8.68 E 50.11 N);
  the local frame's lon/lat equal to `geo/projection`'s; the world frame's squares, `tileAt`,
  nesting, exact seams in units and placement into a session as the globe places its tiles;
  `frameOf` round trips and refuses unknown kinds.
- `src/tiled/tiles.test.ts`: a2's tests, plus cancel: a running task whose priority goes to
  Infinity is aborted and ends `Skipped`, its slot held until it settles; a loader aborts an
  unwanted load, does not cache it and asks again once wanted.
- `src/tiled/lod.test.ts`, `pmtiles.test.ts`: a2's.
- `src/tiled/core-imports.test.ts`: fails if a core file imports outside the allowed set.
