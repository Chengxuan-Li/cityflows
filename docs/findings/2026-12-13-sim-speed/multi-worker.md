# TASK-523 (Phase E): a multi-worker engine, design note

Status: design only, no code. Written 2026-12-15 after the browser baseline (M2). The meso rerun (M2b) is
still queued, so the numbers below are micro numbers unless marked.

## Why

Target: ×10 at the 08:00 rush, in the browser, on the Lübeck region with the far field on. That is at most
100 ms of simulation CPU per simulated second.

M2 measured the page at 08:00 with micro only. The worker is saturated (2% idle) and spends about 550 ms of
CPU per simulated second when the ×10 setting is played:

| part of the worker's time at ×10 (inclusive) | share |
|---|---|
| engine step | 79% |
| of which: car following (`prepareTravel`) | 32% |
| of which: routing (route searches) | 20% |
| of which: origins | 9% |
| of which: lane changes | about 8% |
| of which: parking, intersections | 6% each |
| snapshot for the page | 12% |
| play loop and other | 7% |

Stacking the levers we have still falls short:
- the far field: ×1.45 in node at 08:00;
- lever 2, routing off the step: up to ×1.25;
- lever 3, a slimmer snapshot: up to ×1.14;
- lever 1, a 0.2 s step (opt-in): about ×1.3.

Together that is about ×2.7, which puts 08:00 at roughly ×4.5 to ×5 played. ×10 needs the step itself on
more than one core.

## 1. Partition

Option A: by region window. The region is built from windows (w1-2, w3-3 and so on), so each worker takes
whole windows.
- For: the windows exist already and have tests and hash places of their own.
- Against: the windows are not load-balanced. The city core carries most of the 08:00 cars, so one worker
  would hold the peak. Window seams also run through junctions, which the engine resolves as a whole.

Option B: by area cells, on the 1 km grid the walk detail already uses (`DetailArea`).
- For: fine enough to balance.
- For: the far field and the camera focus already speak in these cells.

**Proposal: B, with three rules.**
1. **A junction belongs to the cell its node is in.** A road belongs to its downstream junction's cell, so
   every approach lane, movement and stop line of a junction lives in one worker. `intersections.resolve`,
   lane changes (always within a road), bus bays, parking on the road and origin connectors all stay local.
2. **Cells go to workers once, at load.** The assignment uses a weighted k-way split over the cell
   adjacency, weighted by the cars each cell carries at the place's busiest hour. That is known from the
   demand before the run, so the assignment is deterministic. There is no live rebalancing: it would make
   the run depend on wall time.
3. **One worker per airport.** Aircraft, airside and ground vehicles stay whole in one worker, as do rail
   crossings on a line's segment.

## 2. Boundary handover and determinism

The step already reads start-of-step state for every decision.
- `resolve` runs `prepareTravel` "while positions and speeds are still from the start of the step".
- Grants come before `commit`, and `commit` moves everything.

One thing to check before building: whether `commit`'s clamp reads a leader's position as already moved
in this step. Within a lane that stays local. Across a seam it would need the neighbor's committed tail,
which means one more exchange, or a clamp against the start-of-step position plus that car's
`limit`.

So a worker needs only these from its neighbors, all as they stood at the start of the step:

| what | why |
|---|---|
| the last cars on the neighbor's lanes that its exit lanes feed: position, speed, length | leaders across the seam |
| those lanes' occupancy and queue state | `blockedExit`, `queueFull`, `hasSpawnGap` |
| the signal state of the neighbor's next junction | the red lookahead of `driver.anticipation` |

The step becomes the current step plus one exchange:
1. Each worker steps its own cells.
2. At `commit`, a car that leaves for a neighbor's lane is written to an outbox: id, lane, position,
   speed, route state.
3. A barrier.
4. Each worker inserts its inbox cars, then publishes the halo (the rows above) for the next step.
5. A second, cheap barrier, so no worker reads a halo before it is written.

The barrier could merge into one per step: halos are double-buffered and each worker reads the other half.

The runs must be reproducible: the same hash for 1, 2 or 8 workers. Three places depend on order today and
need fixing in the single-worker engine first, with one re-pin.
- **Inserts into one lane in the same step from different segments.** `vehicles.insert` breaks ties by
  insert order. Make it break ties by vehicle id, then apply inboxes in ascending id.
- **Global accounting** (trips completed, failed, the hash). Reduce in id order at the barrier. These are
  sums and the hash runs over typed arrays by id, so the order is the only thing to fix.
- **Randomness.** Every draw must come from the vehicle's own or the trip's own seeded stream, never a
  shared one, and the code must be checked for this.

With those fixed, a partitioned run equals the one-worker run bit for bit. The test is the six hash places
run with 1 and with 4 workers.

Global state that changes rarely is synchronized at its own epoch, not every step.
- Link costs for rerouting (`costs.version`): each worker records observed travel times for its roads, and
  the epoch reduces them.
- Reroute decisions use the costs of the epoch they were made in.

## 3. SharedArrayBuffer or messages

**SharedArrayBuffer and Atomics.**
- Outboxes, halos and the pose buffer for the page are views into shared buffers.
- The barrier is `Atomics.wait` and `Atomics.notify`, which workers may use. The main thread never waits.
- A barrier costs microseconds. At ×10 with a 0.1 s step there are 100 steps per wall second, so 100 to 200
  barriers a second cost well under 1%.

**Messages.** Each worker posts its outbox and halo as transferred ArrayBuffers through a coordinator. A
round trip is about 0.2 to 0.5 ms; this needs a measurement on our machines. Two hops a step at 100 steps a
second costs 4 to 10% of a second. That is workable but caps the gain, and it adds a copy per step.

SharedArrayBuffer needs cross-origin isolation:
- `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` (or
  `credentialless`) on the document. `crossOriginIsolated` must then be true.

What that means for us:
- **Hosting.** GitHub Pages, where `ci.yml` deploys, cannot set response headers. Two ways out:
  - a service worker that adds the headers on reload (the known "COI service worker" pattern), which costs
    one reload on the first visit;
  - a host that sets headers (a `_headers` file on Netlify or Cloudflare Pages).

  **Decided (owner, 2026-12-15): the service worker.** A COI shim on GitHub Pages; we stay on the
  current host. No shim code until the split itself starts. The first step (the route worker pool,
  section 6) still works without isolation.
- **Cross-origin resources.** Under COEP every cross-origin subresource must allow being embedded, or be
  fetched with CORS:
  - map tiles and glyphs, if any come from another origin;
  - Overpass imports;
  - fonts.

  `credentialless` relaxes this to "no cookies sent", but browser support differs (Safari has to be
  checked). Each external fetch needs an audit before we turn it on.
- **Test servers.**
  - Vite `server.headers` and `preview.headers` need both headers. Playwright's `webServer` uses
    `preview`, so the e2e runs get them from there.
  - `bench/region-perf.ts` serves the same build.
  - Node tests and benches need nothing: Node has SharedArrayBuffer without isolation.

**Proposal.** Build the exchange over typed arrays either way. Use SharedArrayBuffer and Atomics when
`crossOriginIsolated` is true. Otherwise fall back to one worker, rather than to messages: a fallback that
is slower than today's engine helps nobody. Measure the message path once; if it holds ×1.5 or more at
08:00 with 4 workers, keep it as the fallback instead.

## 4. Far field and micro across workers

The far field (`farField: 'meso'`) is point queues on roads outside the focus. It is cheap per car, spans
the whole region, and hands cars to the lanes at the focus seam.
- Micro workers split the focus (the walk detail and one road beyond) by cells, as in section 1.
- One more worker, the far worker, holds every far road's queue and the origins and destinations on them.
  The queues' `readyS` timing already puts a car into a lane no earlier than its time, so a handover one
  step late at the barrier changes nothing a queue can see.
- Camera focus changes (`setFocus`) are applied at a step boundary in every worker at once, as a message
  with the step it takes effect.
- Routing runs in a pool of route workers (section 6). Route requests are posted with the step they are
  needed at, and the engine waits only if an answer is late. Answers are applied at that fixed step,
  whatever the wall clock, so the result does not depend on timing.

## 5. Memory and the 4 GiB cage

All isolates in the renderer process share one pointer-compression cage of 4 GiB: the page and every
worker. The crash work is already fighting this. The tab heap reads 1.66 GB at 08:00 at ×10 and 1.9 GB at
×20 in M2, and the worker's own heap comes on top.

ArrayBuffer and SharedArrayBuffer backing stores are allocated outside the cage, so data held in typed
arrays doesn't count against it. The design follows from that: no worker gets its own copy of anything
large in JS objects.

| data | today | multi-worker |
|---|---|---|
| compiled city (lanes, movements, nodes, polylines, conflict zones) | JS objects, a full copy in the worker | one read-only copy in SharedArrayBuffers: flat `Float64Array` polylines with offsets, typed lane, movement and zone tables. Each worker builds small JS indices only for its own cells |
| vehicles (position, speed, lane, links) | typed arrays already (`createVehicles`) | the same arrays in SharedArrayBuffers, sized for all ids. A worker writes only the rows it owns |
| routes | JS arrays per vehicle, route caches in Maps | an Int32 route pool in a shared buffer (offset and length per vehicle). Caches stay per worker and are bounded |
| trips, persons, plans | JS objects | only in the coordinator (today's worker). Micro workers get per-vehicle typed fields |
| far-field queues | typed arrays plus JS lists | the far worker only |
| `occupied` and the lane lists | JS array plus typed links | per worker, its own segments |
| poses for the page | built per frame in the worker (`snapshot`, 12%) | each worker writes its cars into a shared pose buffer; the page reads that one buffer. This removes lever 3's copy too |

Each micro worker then holds, in the cage, the code, its cell indices and its route caches: tens of MB, not
a copy of the city. The first step must measure the worker heaps (`performance.measureUserAgentSpecificMemory`
under isolation, or the CDP heap of each worker target in the bench) before and after.

## 6. Expected speed-up at 08:00, and the first step

Estimates, from M2's micro profile and node's meso factor. M2b will replace the first row.

| step | CPU per simulated second at 08:00 | played speed |
|---|---|---|
| today (micro) | about 550 ms | ×1.8 |
| plus the far field | about 380 ms | ×2.6 |
| plus levers 2 and 3 (exact) | about 280 ms | ×3.6 |
| plus 4 micro workers (85% of the step parallel, 70% efficiency) | about 125 ms | ×8 |
| plus 6 micro workers | about 100 ms | ×10 |

×10 at 08:00 therefore needs about six cores for the step, plus the far worker, the route pool and the
page.
- On the 24-thread bench machine that fits.
- On an 8-core laptop expect about ×7.
- The partition's efficiency is the main unknown: load imbalance between cells at the peak, and the
  barrier wait of the slowest worker.

**First step that pays on its own: a route worker pool.** It is lever 2 moved off the thread.
- Departure routes are known ahead: origin, destination, departure time and the cost epoch. A pool
  computes them ahead, so the step only looks them up. That part is exact: the same routes, the same
  hashes.
- Reroutes get a fixed latency of k steps (k = 1 to start), the same with one or many workers. That needs
  one re-pin and the accuracy check. Alternatively keep reroutes on the step at first; M2b's profile will
  show how routing's 20% splits between departures and reroutes.
- It does not depend on hosting. The route worker gets the compiled tables (section 7) as typed arrays:
  transferred, or copied once, and outside the cage either way. When `crossOriginIsolated` is true the
  same tables are SharedArrayBuffers instead, with no copy. Requests and answers are messages carrying
  small typed arrays (trip ids in; route pool slices out), with no barrier, so the step never waits on
  a round trip except when an answer is late.
- It builds the parts the partition needs anyway: the compiled tables, a typed route pool, and the
  request and answer protocol.
- Gain: up to ×1.25 on the step thread at 08:00, with no change to car behavior if reroutes stay on the
  step.

The partitioned step then comes in two moves:
1. The far worker alone, with micro on one worker: tests the seam and handover machinery with a cheap
   partner, and frees the queues' share.
2. The cell partition.

Each move is checked against the hash at the six places with 1 and with N workers.

## 7. Compiled-city tables (engine side)

One format for the page, the engine worker and any route or step workers. The traffic agent's audit of
the city held twice (page and worker) proposes the page side. This is the engine side: what the step reads.

**Rules.**
1. One ArrayBuffer per table set, with a header: schema version, row counts, and each column's byte
   offset and type. One buffer can be transferred, copied or shared as a whole, and a SharedArrayBuffer
   is the same layout.
2. Structure of arrays with dense `idx` rows: one typed column per field.
3. Variable-length lists as CSR: an `Int32Array` of offsets (rows + 1) and one data column. This covers
   polylines, lane lists and conflicts.
4. Geometry the engine reads stays `Float64`, so the hashes stay bit-identical. Float32 is for the page's
   drawing only.
5. Enums are `Uint8` codes with one shared code table. Optional numbers use a sentinel (`-1` for
   indices, `NaN` for measures). Optional `true` flags are bits in one `Uint8` flags column.
6. String ids (`NodeId`, `RoadId` and so on) sit in a string table (UTF-8 bytes and offsets), indexed
   by row. The step never reads them; the id-to-index Maps are built on demand by whoever needs them
   (page, export, patch).
7. Hot tables (the step's) are separate from draw tables, so a worker gets only the hot set. The draw
   tables are node outlines, road surfaces, corridor surfaces and references, and lane normals: what
   `simView` strips today.

**Hot tables, first set** (enough for the step, routing and the far field):

| table | columns |
|---|---|
| nodes | posX, posY (F64); grade (F64); radiusM (F64); control (U8); signal (I32, row in signals or -1); group (I32); flags (miniRoundabout, lotInterior); movements (CSR I32) |
| signals | per node with a signal: phases (CSR), each phase's timing columns and its movements (CSR I32); walk phases (CSR) |
| roads | from, to (I32); lanes (CSR I32); grade, speedLimitMps, lengthM, startOffsetM, endOffsetM (F64); roadClass, classRank (U8); streetGroup, corridor (I32 into the string table); stations, startShift, endShift (CSR F64); group (I32); flags (roundaboutRing, lotAisle); access (U8, roads x classes); zone (I32, roads x classes) |
| lanes | road, lane (I32); grade, lengthM, stopM, widthM, taperStartM, taperEndM, taperHoldM, speedLimitMps (F64); narrow start and end byM, overM; opensAt holdM, overM (F64, NaN if absent); allowed (U16 class bit mask); left, right (I32); polyline (CSR F64, x and y interleaved); cumulative (CSR F64, the polyline's offsets); out, in, connectors (CSR I32); flags (stopMoved) |
| movements | fromLane, toLane, node (I32); turn (U8); polyline, cumulative (CSR F64); lengthM (F64); priority (I32); conflicts (CSR I32) with conflictZones (CSR F64, start and end pairs parallel to conflicts); flags (neverGreen, turnOnRed) |
| connectors | place, lane, parking (I32); positionM, throughputPerMin (F64); direction (U8) |
| detail | cellM (F64); cells (I32 keys) |

Later sets, in the same format: places, parking, lots, spaces, strips and groups (parking stock and
egress), the walk graph, transit, rail and airside. `laneSpatial` is already a Flatbush ArrayBuffer and
stays as it is.

**Ownership (lead, 2026-12-15).** The traffic agent does migration step 1 (lanes' and movements'
geometry) with these accessors, hashes identical. The route worker (lever 2) reads the graph through
one adapter over today's `CompiledCity` until the tables land, then over the tables.

**Engine-side migration.** The engine reads through small accessors (`lane.lengthM` becomes
`lanes.lengthM[i]`). It moves one table at a time behind them, and each move is checked against the six
hash places, which must stay identical: the same Float64 values in the same order.

## 8. COEP audit (for the service-worker shim)

Checked 2026-12-15 on `claude/sim-speed-e` (base `fea68566`). Headers were read with one request per
host, sending an `Origin` header.

**Every cross-origin load the app makes**

| load | where | how it is requested | headers today | under `require-corp` |
| --- | --- | --- | --- | --- |
| Raster map tiles (`tile.openstreetmap.org`, or `VITE_TILE_URL` in CI) | `src/render/layers/tiles.ts` | `Image` with `crossOrigin = 'anonymous'` (CORS) | `Access-Control-Allow-Origin: *`, no CORP | loads |
| Area-picker tiles (same host) | `src/ui/import/area-picker.tsx` (MapLibre raster source) | MapLibre's own fetch, CORS | as above | loads |
| Overpass (`overpass-api.de`, or `VITE_OVERPASS_URL`) | `src/importers/overpass.ts` | `fetch` POST with a form body: CORS, a simple request with no preflight | `Access-Control-Allow-Origin: *`, no CORP (the server answered 502 at the time, still with the header) | loads |
| Elevation tiles (`s3.amazonaws.com/elevation-tiles-prod`) | `src/importers/terrain.ts` | `fetch` GET, CORS | `Access-Control-Allow-Origin: *` on GET, no CORP | loads |

Everything else is same-origin:
- the aircraft `.glb` files (`import.meta.glob` URLs);
- the bundled cities;
- all module workers (`host/worker.ts`, the importer and generator workers).

There are no external fonts and no glyph server: labels are drawn by the app itself. No `<img>`,
`<script>`, `<link>`, `<iframe>`, media tag or CSS `url()` loads anything from another origin.

**What follows**
- Every cross-origin load is already a CORS request, and CORS already has to pass today: a tile
  without CORS fails to load as an anonymous image, and a `fetch` without it cannot be read.
- Under COEP a CORS response needs no CORP header. So `require-corp` breaks nothing we load, and we do
  not need `credentialless`.
- Use `require-corp`. Safari supports it but not `credentialless`, so it is also the only choice that
  works there.
- **Risk: a new tile host.** A host set through `VITE_TILE_URL` without CORS already fails today, so
  COEP adds no new way to break.
- **Risk: a future no-cors embed** (a plain `<img>` from another host, or a third-party script). It
  needs a CORP header from its host, or `crossorigin` on the tag. This belongs in the review checklist
  once the shim is in.
- `COOP: same-origin` cuts the opener link of popups to other origins. The app opens none; links such
  as the OSM copyright notice are plain navigations.

**How the shim behaves** (the "COI service worker" pattern: a service worker that adds COOP and COEP
to the responses it serves). Still to confirm against the version we adopt, before any shim code:
- **First visit:** the page registers the worker, then reloads once. Only the reloaded page is
  isolated. A hard reload (Shift+Reload) bypasses service workers, so that load runs without
  isolation.
- **Firefox private windows:** service workers have long been unavailable there. Check the current
  release. Without them `crossOriginIsolated` stays false.
- **Safari:** service workers and `require-corp` work. Check isolation on the current Safari, on macOS
  and iOS.
- **Each case without isolation:** the engine runs as today, in one worker. `crossOriginIsolated` is
  read once at load; no SharedArrayBuffer is made without it; the route worker pool (section 6)
  copies or transfers typed arrays. Nothing is shown to the user except, at most, the speed.
- **Tests:** Vite `server.headers` and `preview.headers` set both headers directly, so e2e runs and
  `bench/region-perf.ts` get isolation without the shim. One e2e case should run without the headers,
  to cover the one-thread fallback.

## Open questions

- M2b: the far field's real share at 08:00 in the page, and the split of routing between departures and
  reroutes.
- Hosting is decided (service worker, section 3), and the COEP audit is in section 8. Still open: the
  shim's behavior on current Firefox private windows and Safari, checked in the browsers when the
  split starts.
- The heap per worker today, measured, before we decide how much moves into shared buffers.
