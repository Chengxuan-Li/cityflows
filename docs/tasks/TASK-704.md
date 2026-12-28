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

`E:/cl_github/cityflows-scratch/a2/r2/704`: a page decoding a batch of tiles of the live A2
release (`a2/online/tiles/a2-lite`, read only) on the main thread and through the pool, in
Chromium (Playwright, GPU flags): main-thread busy time a tile, the longest main-thread task, the
total time.
