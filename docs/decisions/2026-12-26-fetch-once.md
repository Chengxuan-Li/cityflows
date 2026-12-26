# Each tile host file once a session, and what the first settle waits on (TASK-584)

Round 3 of the A2 tiled view (lead, 2026-12-26). The round-2 probes found files fetched two and
three times in one page session, and a first settle at the default pose of 21 to 25 s against 8.2 s
before round 2. This note records where the duplicates came from, the format and contract changes,
what the settle waits on, and the measurements. TASK-584 holds the problem, the change and the tests.

## Where the duplicates came from

| Duplicate | Source |
| --- | --- |
| `current.json`, `releases/<hash>.json` (3 times) | The page's source, the traffic worker's own `openSource` (it read only `core.bin.gz` from it), and the airport view's own `fetch`es of both to find `join.airport`. |
| The join's 16 KiB first bytes and metadata ranges (`coarse`, `vegetation-far`, `far`; twice) | The worker's source: a release source opens the join's archives as it is made. |
| Airport hour files (3 times) | `aircraft/view.ts` let every hour but the current and next go, and read it again when the clock came back to it (once a pose visit in the probe). |
| Trains geometry tiles (twice) | `trains/view.ts` drops a tile past 10 km and reads it again inside 7 km. |

None came from the tile source and `LayerViewContext.files` both reading a pack's header: `files` is
the source's own `bytes`, in the same queue. The packs' and the join's archives are opened once a
source, and their tiles are read by the loaders, one request a key at a time.

## Decisions

- **F1. The worker is handed the core.** `protocol.ts` `init` is `{ core: ArrayBuffer, fetchMs, atS }` (was `{ base, atS }`). The page reads `core.bin.gz` from its one source and transfers the buffer. The worker imports nothing of `release.ts`, so one page session has one source.
- **F2. The airport through the source.** `ReleaseFile.join.airport` is declared (TASK-579's builds already wrote it). `TileSource.bytes('airport/...')` reads from it, as `trains/...` reads from `join.trains`. An hour is queued with the near tiles' class (500 m handicap) and the trains' tiles with the far layers' (3,000 m), as before. A place folder's `airport/` is read by its plain path.
- **F3. Side files kept.** `file-cache.ts` wraps the source's `bytes` for `trains/` and `airport/`: a read in flight is shared, and finished reads are kept, the least recently used let go past 8 MB (`SIDE_FILE_BYTES`). A2's day of both is 6.6 MB (24 hours 3.1 MB, 501 geometry tiles 3.4 MB), so in A2 nothing is let go. The views keep their decoded state small, as before (the current and next hour, the tiles within 10 km). They re-decode a kept file when it is wanted again, as they did the first time: an hour file (about 200 kB) gunzips in 3 to 5 ms and decodes in 30 to 50 ms (node). The tiles of the packs stay with the loaders and their byte budgets (D-budgets of the tiled region). A tile evicted for the budget and wanted again is read again, by design.
- **F4. Manifests counted.** A release's manifests carry `version`, which grows on every merge (`LayerManifest.version`, optional, additive; absent in a place folder's). A pack group's opening tells the listeners through the 30 ms coalesced `notify`, as the archives' openings already did, no longer at once. The 3D view indexes only the manifests whose version moved. Before, every opening re-indexed every layer whole: 2.2 s of the first load's main thread at the default pose (CPU profile, `indexLayer`).
- **F5. The roofs share the buildings' program.** TASK-577 compiled the near buildings with `LIT_WINDOWS` from the start. The roofs layer's own `buildingMaterial` lacked it, so the first roofs compiled a second copy of the 184 kB building shader (13 to 19 s under ANGLE's Direct3D 11 on the lab server; 0.3 to 5.8 s of it blocking the main thread when the roofs drew before it was ready). The roofs now take the define and share the program. Their glow uniform stays 0.

## What the first settle waits on

The orbit probe's settle ends at the third quiet sample in a row. The 8.2 s figure before round 2 (`a2/logs/orbit-live-motion.json`) is that run's first quiet sample, at zoom 3. By the probe's own rule that run settled at 20.4 s, and an 8 s gap between two of its samples shows the main thread blocked. The round-2 runs (25.4 s live, 21.3 s local) are at zoom 1 and count the third quiet sample. Measured alike, on this machine, back to back: the build before round 2 (811a1c7d) settled at 28.8 s at zoom 1 and 25.4 s at zoom 3. Round 2's base (557d0360) settled at 29.7 and 27.9 s.

What the time goes to (CPU profile and a WebGL probe that times each program's link, its completion and any blocking status query, `a2/r2/584/probes/shaders.mjs`):

- **Shader compiles.** About 115 programs compile in the first 25 s. The Model buildings' (184 kB of GLSL) takes 12 to 19 s from its link at 1.5 s. The raster ground's variants (`CFR_*`, 118 kB) take 7 to 12 s. An instanced Lambert of 65 kB takes about 10 s. The near tiles all arrive by 9 s, then wait "gated" for their programs.
- **Programs used before they are ready.** Each blocks the main thread until done: 9 to 12 s in all at the default pose. The largest is the raster ground's level switch (`raster-view.ts` `show`: `CFR_EDGES` on or off changes the program, and the next draw compiles it synchronously): 3.4 to 6.2 s, once a variant. Round 2 added smaller ones: the sky with clouds (`CF_SKY_CLOUDS`, 0.8 to 2.4 s on the first frames, which also delays reading `releases/<hash>.json`), the clouds' march (0.5 s) and the trains' cars (0.5 s).
- **Startup work** on the main thread: the clouds' noise texture (0.5 s), the water ripple bake (0.5 s), the instance pools.

The fetching is not what the settle waits on: locally every tile is in by 9 s. F1 to F5 take the duplicate requests, the re-indexing and the roofs' second compile out. The rest is the look's programs. Bringing the default pose back to 8 to 10 s on this machine needs the raster ground's level programs compiled ahead (or kept until the new one is ready), and the sky, clouds and trains programs prepared before their first draw. Those are not fetch work, and this task leaves them to the lead.

## The HTTP cache

The upload (`tools/upload-a2.ps1`) stores the hashed objects (packs, releases, traffic, join, trains, airport) with `Cache-Control: public, max-age=31536000, immutable`, and the pointers (`current.json`, `packs/latest.json`) with `no-cache`. The Worker (`tools/r2-worker/worker.js`, not changed) passes the stored header through and adds R2's strong ETag. Chromium keeps 206 answers as sparse cache entries, so a range read again in a later session can come from the disk cache. Within one session the duplicates above went out together and both reached the network, so the cache did not help them. Changes to the Worker that would help (not deployed):

- One R2 read a request: `env.TILES.get(key, { range: request.headers, onlyIf: request.headers })` returns the object's size and the range read, in place of the `head` then `get` pair: one R2 round trip less on every tile.
- Conditional requests: answer `If-None-Match` with 304. `current.json` is asked with `no-cache` every load; it is 45 bytes, so this saves a round trip's body only.
- The edge cache: put the immutable objects through `caches.default` (whole objects, which the Cache API answers ranges from), so a second viewer near the same colo is not answered from the bucket's region.

The local stand-in (`tools/standin-serve.mjs`) marks only `packs/`, `traffic/` and `releases/` immutable. The join's, trains' and airport's files get an hour. That makes no difference within a session.

## Measured

Base 557d0360 against this branch, built alike and run back to back on the local stand-in
(`a2\standin`, port 5462), 1600 by 900, ANGLE Direct3D 11 on the shared RTX A5000. The copied probes
and runs are in `E:\cl_github\cityflows-scratch\a2\r2\584` (`probes\`, `runs\`).

The r2-final copy (hbf, fra and city at five times each), requests and repeats:

| Phase | Base | This branch |
| --- | --- | --- |
| open | 4, 2 again | 2, 0 |
| hbf | 315, 8 | 307, 0 |
| fra | 195, 5 | 190, 0 |
| city | 119, 14 | 105, 0 |
| all | 633 (604 distinct) | 604 (604 distinct) |

The orbit copy (settled = the third quiet sample, seconds from the camera set; the first quiet
sample in brackets):

| Pose | Base | This branch |
| --- | --- | --- |
| default (8.68 E 50.11 N, zoom 1) | 32.1 s (28.0); open 4/2, settle 352/8, orbit 143/0 | 28.1 s (24.0); open 2/0, settle 344/0, orbit 149/0 |
| fra (8.5622 E 50.0475 N, zoom 1.2) | 26.3 s (20.3); settle 298/8 | 18.1 s (12.0); settle 290/0 |

Two more default-pose pairs gave 33.9 against 27.6 s, and 29.7 against 28.9 s with F5 alone. No
page errors in any run (only the stand-in's missing favicon). The settle's bytes counted on the
page rise by the core's 35.7 MB, which the worker read before (the probe sees only the page's own
requests).
