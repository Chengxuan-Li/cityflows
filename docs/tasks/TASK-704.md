# TASK-704: The tiled core on main, part 3: the tile decode worker

Round 6, batch B1 (lead, 2026-12-28). Spec: `docs/decisions/2026-12-28-shared-basis.md` ("The
decode worker"). On TASK-703 (the formats). Starting point for the transfer: the globe's
generation worker (`prototype/globe`, `dev/globe/pack.ts`, `unpack.ts`).

## Problem

- A tiled view gunzips and decodes each tile on the main thread: Frankfurt's near, far and layer
  tiles (`view3d.ts`), its coarse levels (`coarse-view.ts`) and its terrain heights
  (`layers/terrain/view.ts`). A burst of tiles (a jump, a zoom out) is a run of main-thread tasks
  between frames.
- The globe makes its tiles in a worker and hands plain buffers over, but with its own protocol,
  without a cap, priority or cancel.

## Change

- **The protocol** (`src/tiled/tile-protocol.ts`, pure): a request `decode { id, kind, bytes }`
  (the gzipped file, handed over) or `cancel { id }`; an answer `done { id, kind, value, ms, gz? }`,
  `error { id, name, message }` or `dropped { id }` (cancelled), and `ready` once a worker runs.
  The kinds are the formats TASK-703 reads: `layer` (a `LayerTile`), `near3d` and `far3d` (the 3D
  tiles, each checking its file's kind), `coarse` (a `CoarseTile`), `heights` (a terrain heights
  block) and `tiled` (the container, for an app's own kinds). A value is plain objects and typed
  arrays, no three; its buffers are handed back (`transferables`). The handler is a function
  (`createTileHandler(post)`): gunzip, check for a cancel, decode, check again, answer; it never
  throws across.
- **The worker** (`src/tiled/tile-worker.ts`): the handler on a worker's messages.
- **The client** (`src/tiled/tile-decoder.ts`): `createTileDecoder({ workers, makeWorker })`, a
  pool of N workers (default one fewer than `hardwareConcurrency`, at most 4), made as needed, one
  request each at a time; waiting requests go lowest priority first, in order of asking among
  equals (a priority may be a function, read when a worker frees). `decode(kind, bytes, { priority,
  signal, keepGz, copy })`: an aborted signal drops a waiting request, or cancels one in flight
  (the worker drops it, its result is never delivered, its worker frees when it answers); either
  ends as `Skipped` (tiles.ts), as the queue's cancelled tasks do. Errors come back as rejections.
  Bytes are handed over when they own their buffer, else copied (a view on a bigger buffer, or
  `copy`).
- **The fallback**: without `Worker` (tests, old browsers), or when a worker fails before it runs,
  the same handler runs on the main thread through the same queue, with the same results.
- **The adapter** (`three-adapter.ts`): `toBufferGeometry(mesh, { bounds, release })` sets the
  bounds from a tile's box and lets the arrays go once uploaded (`releaseAfterUpload`).
- Nothing on main imports these. The globe's shader-text trick stays with the globe.

## Tests

- `tests/tiled/T704-decode-worker.test.ts`: each kind from TASK-703's golden inputs through the
  handler, its answer passed through a structured clone with its buffers transferred (as
  `postMessage`), equal byte for byte to the main-thread decode; the pool through workers that
  clone and transfer, and through the fallback, giving the same; cancel (waiting, in flight, the
  worker dropping between gunzip and decode, aborted before asking); errors (not gzip, the wrong
  kind, a worker failing to start: the fallback takes over); the pool's order by priority, FIFO
  among equals, and its size; the adapter's bounds and release.
- `src/tiled/core-imports.test.ts`: unchanged; the new files import only the core.
- No e2e: main's suite runs against the built app, which does not include the worker. Measured
  instead in Chromium outside the repository (below).

## Measured outside the repository

`E:/cl_github/cityflows-scratch/a2/r2/704` (`bench/main.ts`, `bench.mjs`, `logs/bench.txt`): a page
built from this branch's `src/tiled` reads 274 tiles of the live A2 release round the origin
(`a2/online/tiles/a2-lite`, release `84476f91d5113708`, read only; 100 MB gzipped: 40 near 3D, 16
far 3D, 186 layer tiles, up to 8 of each other layer, 24 coarse, 8 terrain heights), then decodes them on the main
thread (gunzip, decode, `toBufferGeometry`) and through the pool (4 workers; the decode in the
worker, `toBufferGeometry` on the main thread), 16 at a time, kind by kind and all together, five
runs each, alternating, after a warm-up of each. Chromium 1600x900 with the GPU flags, traced: the
main thread's busy time and longest task from the trace's top-level tasks. Medians:

| batch     | tiles | main busy, main / pool (a tile) | longest task, main / pool (not GC) | total, main / pool |
| --------- | ----: | ------------------------------- | ---------------------------------- | ------------------ |
| all       |   274 | 1,941 / 205 ms (7.09 / 0.75)    | 32.4 / 41.9 (5.1) ms               | 1,963 / 793 ms     |
| near 3D   |    40 | 633 / 58 ms (15.8 / 1.46)       | 22.5 / 34.5 (5.9) ms               | 638 / 254 ms       |
| layer     |   186 | 1,092 / 104 ms (5.87 / 0.56)    | 32.9 / 23.5 (2.2) ms               | 1,105 / 460 ms     |
| far 3D    |    16 | 111 / 5.0 ms (6.95 / 0.31)      | 14.9 / 0.6 ms                      | 112 / 43 ms        |
| coarse    |    24 | 37 / 3.1 ms (1.54 / 0.13)       | 9.4 / 0.5 ms                       | 38 / 18 ms         |
| heights   |     8 | 6.3 / 1.2 ms (0.79 / 0.15)      | 3.9 / 0.5 ms                       | 6.5 / 4.4 ms       |

On the main thread the longest tasks are the gunzip and the decode of the near tiles (some 1 MB
gzipped each): `DecompressionStream` inflating in one task, 30 to 48 ms of it in the mixed batch. With the pool the main thread keeps the
messages (`HandlePostMessage`, the clone's deserialising) and the geometries; its longest tasks
are the heap's sweeps of the arrays the bench drops at once (93 ms of the 205 in the mixed batch),
which a view holding its tiles meets when it lets them go; the longest other task is 5.1 ms.

## Follow-up (round 6, after TASK-709)

TASK-709 put Frankfurt's page on these files and found two things for the core.

- **The terrain heights through the decoder.** `layers/terrain/view.ts` `createGround` takes an
  optional `decoder` (`GroundOptions`; a `GroundDecoder` is anything with
  `decode('heights', bytes, { priority, signal })`, as `TileDecoder` has). With one, a heights
  tile's file goes to the workers with the tile's priority and the loader's `AbortSignal`: a tile no
  longer wanted is cancelled there, and asked for again once wanted. The bytes a read gives are
  handed over (a source gives each read its own, as a fetch does). Without one it decodes on the
  main thread as before. The heights are the same either way: the protocol's `heights` kind decodes
  the same block with the same checks.
- **The import check names the core's files.** `core-imports.test.ts` lists the core's files
  (`CORE`, every file of `src/tiled` on this branch; each must exist): a core file may import only
  files on that list, `geo/projection` for its types, and `three` only in `three-adapter.ts`. On
  Frankfurt's line its own files sit beside the core's in `src/tiled`, and the old rule ("imports
  only `src/tiled`") let a core file import one of them. A new core file joins the list.
- Tests (`src/tiled/layers/terrain/view.test.ts`): the same heights tiles, byte for byte on their
  arrays, and the same samples without a decoder, through the decoder's fallback and through two
  workers that clone and transfer as `postMessage` does; the priority and signal handed to the
  decoder (a tile a drawn square waits for first); a tile cancelled in the worker while it decodes
  (the worker answers `dropped`, no error, the ground keeps its stand-in) and read again once
  wanted; a file that does not decode reported as the ground's error, as without a decoder.
