# Lübeck Region at Full Detail (TASK-523) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (one agent works through it autonomously) or superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax for tracking. At the start of each phase, refine that phase's tasks into exact files, signatures and test names from the code as it is (this plan fixes the decisions, interfaces and gates; you know the code), commit the refinement into this file, then implement test-first.

**Goal:** A new preloaded place, "Lübeck and surroundings" (`luebeck-region`), covering a 22 km × 22 km square at full OSM detail, including Lübeck-Blankensee airport (EDHL) with a working airside simulation, that loads, renders and simulates as fast as we can make it, by level-of-detail (LOD) control driven by the camera.

**Architecture:** The place is imported in tiles and stored as a sharded archive (a core with the network, demand and airport, plus per-tile context shards). The 3D and 2D views build and draw spatial chunks at a level of detail chosen by distance from the camera, within a per-frame build budget and a memory cap. The simulation keeps every trip but runs microscopic vehicles only in a focus region around the camera, with a mesoscopic (queue-based) model elsewhere and a lossless hand-over between them.

**Tech Stack:** TypeScript, Vite, three.js 0.187, web workers, Vitest, Playwright, the project's own OSM importer and Overpass query.

**Spec:** the "Spec" section below (the owner's words and the decisions taken so far), with the interim findings in `docs/findings/2026-12-11-523-luebeck-region/README.md`.

## Spec

The owner's words, 2026-12-11, verbatim:

1. "build a larger area around leubeck (including its surroundings), cut at a square, with extensive plain beyond the sqaure extent. … this should not replace existing leubeck"
2. "make leubeck region square parallel" (axis-aligned square).
3. "accept data downloads and extracts"
4. "do not accept old town only; we should have full detail for the entire area, and we should manage runtime framerate and simulation speed via lod control for cameras (e.g. showing less detailed visuals for things far away)"
5. "we need airport (it is a small one) with functional airport sims (we were ok in doing that)"
6. "the whole point is performance optimization in large scale territories. for this scale/task, previous benchs and thresholds and limits are suggestions not hard contraints; we will find ways to make it as fast as we can."

Settled already (interim report, 2026-12-11):

- The square: west 10.532417, south 53.769186, east 10.867583, north 53.966814; exactly 22,000 m × 22,000 m in the app's frame; edges north–south and east–west.
- The full extract is 124.6 MB raw (about 115,000 buildings, 12,600 road ways), fetched in 16 tiles with the app's own query.
- A 30 km² full-detail tile imports in 219–282 s at 3.3 GB peak, giving a 42 MB city JSON (parking 16.6 MB, roads 7.8, walk 6.1, context 5.7). Scaled up, the whole square is roughly 20+ min, 15+ GB and a ~200 MB city file. GitHub refuses files over 100 MB.
- The plain beyond the square (display-only property of the place) works in 2D and 3D; keep it.
- The coarse build (core-only demand, 24.9 MB archive, commits 409461c9, c17336e2) stays committed as a possible far-LOD source; it is not the product.
- Machine: Intel Core Ultra 9 275HX, 24 cores, 31.4 GB RAM, RTX 5070 Laptop GPU; other agents share it.

## Global Constraints

- Branch `claude/luebeck-region` in `C:\github\cityflows\.claude\worktrees\luebeck-region`. Commit locally; do not push, do not open PRs, do not merge into other branches (another agent merges features to main). Never `git stash`.
- The existing `luebeck` ("Lübeck Altstadt") and every other bundled place stay as they are: same imports, same archives, same gates; their default views pixel-identical (LOD must not change what a small place shows at its default views).
- OSM reading rules: improve the app's reading of OSM, never edit OSM, no per-id curation. Overpass usage within policy (generic client name, no personal details, polite pacing, mirrors allowed).
- No single committed file over 95 MB (GitHub's limit is 100 MB); prefer shards of 25 MB or less.
- Benchmarks, thresholds and limits from earlier tasks are targets, not hard constraints, for this place. Record each measurement; aim as fast as we can.
- Only one benchmark at a time on the machine; others may bench too (wait and retry). Use ports 5199/5189 only; never 5181, 5190, 5194, 5198.
- US English in docs and UI text. Screenshots to `C:\Users\liche\AppData\Local\Temp\claude\e28aaad926a8f208\35a89e9f-7b52-4fad-9be2-4b5fe0b5d930\scratchpad\shots\luebeck-region\`, never committed. Never commit the owner's reference picture.
- `npm run check` passes at every milestone commit.
- Milestone reports: at the end of each phase, end your turn with a report under 400 words (what landed, numbers against the baseline, what's next, any owner decision). The lead resumes you with "continue".

## Review Focus

1. **Flying fast across the region** (high zoom-out, then a quick pan to the far corner): chunks must not thrash, the frame must not stall over ~50 ms, memory must stay under the cap, and nothing may stay missing after the camera stops. Test owned by Task 5.
2. **Time acceleration with the focus moving** (sim at ×10 or more while the camera pans): no vehicle lost or duplicated at the micro/meso boundary, trip counts and arrivals conserved. Test owned by Task 8.
3. **Editing far from the camera** (delete or add a road 8 km away): only the affected chunks rebuild, routing updates, no full rebuild of the city. Test owned by Task 5.
4. **Save, reopen and export** of the sharded place (project save, open, share/export): round-trips to an equal city; other places' save format unchanged. Test owned by Task 2.
5. **2D at full zoom-out** with all buildings and parking: the 2D view needs LOD too (aggregate far detail), or it will be the slowest view. Test owned by Task 6.

---

## Phase A: Baseline and measurement harness

### Task 1: Region benchmark harness

**Files:**
- Create: `bench/region-perf.ts` (follow `bench/model-city-fx.ts` and `bench/load-time.ts` patterns)
- Modify: `docs/findings/2026-12-11-523-luebeck-region/README.md` (baseline table)

**Interfaces:**
- Produces: `node --experimental-strip-types --import ./bench/register.ts bench/region-perf.ts <out-dir> --place <id> [--rounds N]`, writing `<out-dir>/region-perf.json` with, per place: `importS`, `importPeakGB`, `archiveMB` (sum of shards), `loadToFirstFrameS` (2D), `loadToReadyS`, `firstFrame3dS`, `heapMB`, `gpuMB` (if readable), and per camera path (`overview`, `mid`, `street-oldtown`, `airport`, `flyover`): `frameMsMedian`, `frameMsP95`, `gpuMsMedian`, `longestFrameMs`; and `simSpeed` (sim seconds per wall second at max speed, at 07:00–09:00) and `simStepMsMedian`.

- [x] **Step 1:** Write the harness with the five camera paths defined in `luebeck-region` coordinates (overview: whole square from high; mid: 3 km view over the city; street-oldtown: 150 m over the Altstadt; airport: 400 m over EDHL's apron; flyover: a 20 s scripted pan corner to corner at 1.5 km).
- [x] **Step 2:** Run it on `luebeck` (Altstadt) and on the coarse `luebeck-region` build; record both as the baseline in the findings doc.
- [x] **Step 3:** Commit (`bench: region performance harness and baseline`).

## Phase B: Full-detail import that fits

### Task 2: Sharded place archive

**Files:**
- Modify: `src/project/manifest.ts`, `open.ts`, `save.ts`, `zip.ts`, `types.ts`; `src/ui/bundled-projects.ts`
- Test: `tests/project/T523-sharded-archive.test.ts`

**Interfaces:**
- Produces: a manifest field `shards: { core: string; tiles: Array<{ id: string; bounds: [number, number, number, number]; file: string; bytes: number }> }` (absent for every other place); `openProject` accepts it and returns the same in-memory `City` shape as today, with context loadable per tile through `loadTileContext(tileId: string): Promise<TileContext>`; save/export writes a sharded archive back (or a single file when under the limit).
- Decision: core = network (roads, junctions, lanes, signals, transit, rail, walk graph topology), demand, scenarios, airport; tiles = 2 km × 2 km (121 tiles) of context (buildings, parking geometry, trees, furniture, land use, water and green geometry, labels). Parking that the simulation needs (capacities, access links) stays in core; its drawn geometry goes to tiles.

**Refinement (2026-12-11, at the start of Phase B):**
- `src/project/manifest.ts`: optional `shards: { tileM: number; tiles: TileShard[] }`, `TileShard = { id: string ('<col>-<row>'); bounds: [minX, minY, maxX, maxY] (the 2 km cell, local m); extent: [..] (its features' union box); file: string ('tiles/<id>.json'); sha256: string (of the tile JSON); features: number }`. Absent for every other place, so their manifests and hashes are unchanged.
- `src/project/shards.ts` (new): `shardProject(project, metadata, tileM = 2000): Promise<{ core: string; tiles: Record<string, string> }>`: every `city.context.features` element goes to the one cell holding its box's centre; a tile document is `{ indices: number[]; features: ContextFeature[] }` (indices into the original list, so opening restores the order exactly); the core is `saveProjectJson`'s document with the features taken out and `manifest.shards` set (`files['city.json']` hashes the core city). Compression is the caller's: committed shards are gzip (`.gz`), level 9, deterministic.
- `src/project/open.ts`: `openProject(input, { tile?: (file: string) => Promise<string> })`; with `manifest.shards` it reads every tile through `tile`, checks its SHA-256, and puts the features back in their order (eager; Phase C adds lazy per-tile loading for the chunked view). Without `tile` a sharded core fails with `Missing tile loader`.
- `save.ts`/`zip.ts`: unchanged; saving or exporting an opened sharded place writes today's single archive of the merged city (zip compresses it); round-trip holds.
- Parking geometry stays in the core for now (measured in Task 3; moved to tiles only if the core's gzip exceeds 25 MB).
- Bundled: `fixtures/projects/<id>/core.cityflows.json.gz` and `fixtures/projects/<id>/tiles/<id>.json.gz`, served as Vite asset URLs (`import.meta.glob(..., { query: '?url' })`), fetched and gunzipped with `DecompressionStream`; the core first, then the tiles in parallel. `bench/bundled-cities.ts`: `readArchive(id)` (core text and tile reader, from disk) used by `openBundled`, the builder writes the sharded form for places with `shard: true`; the T450/T451/staleness tests read through `readArchive`.
- Tests (`tests/project/T523-sharded-archive.test.ts`): `round-trips a sharded place to an equal city` (a small generated city and luebeck, both sharded at 500 m), `opens every other bundled place exactly as before` (archive hash and opened-city hash of `luebeck`, `freiburg`, `munich`, `london-city-airport` against `openProject` of the same text with and without a tile loader), `no shard over 95 MB and tiles cover the square without overlap`.

**As built (Task 3):** the core's gzip was 46.7 MB with the parking geometry in it (92 MB of strip exclusions, 26 MB of outlines, uncompressed), so a facility's `shape` and `exclusions` go to the tile of their box's centre (`TileDocument.parking`, `null` in the core, put back in place by `joinParking`); the core is 25.3 MB (24.1 MiB) gzipped, the 121 tiles 26 MB together, the largest 1.9 MB. The grid tolerates 20 cm (the square is 22,000.05 m wide in the local frame).

- [x] **Step 1: Write the failing tests:** `round-trips a sharded place to an equal city`; `opens every other bundled place exactly as before` (hash of the opened city unchanged for `luebeck`, `freiburg`, `munich`, `london-city-airport`); `no shard over 95 MB and tiles cover the square without overlap`.
- [x] **Step 2:** Run; expect FAIL.
- [x] **Step 3:** Implement the manifest, open, save and bundled loading (Vite assets per shard, fetched lazily; the core first).
- [x] **Step 4:** Run; expect PASS. Run `npm run check`.
- [x] **Step 5:** Commit.

### Task 3: Fast tiled import at full detail

**Files:**
- Modify: `src/importers/osm/parking.ts`, `lots.ts`, `lot-junctions.ts`, `strips.ts`, `walk.ts`, `buildings.ts`, `index.ts`, `project.ts`; `src/importers/worker.ts`
- Create: `src/importers/osm/spatial-index.ts` (one grid/R-tree index used by all the parking, garage and walk searches)
- Create: the region's committed extract as gzipped tiles under `fixtures/osm/luebeck-region/` (16 tiles, each ≤ 25 MB) and its build script
- Test: `tests/importers/T523-import-speed.test.ts`, existing importer tests

**Interfaces:**
- Consumes: the 16 raw tiles already fetched.
- Produces: `importPlaceTiled(extractTiles: string[], square: Bounds, options): Promise<ShardedProject>` running tiles in parallel workers (at most `min(8, cores/3)`), stitching roads, walk and waterways across tile seams so the network is one connected graph.
- Index the five hot spots first (each must give byte-identical output on the existing places): `addOsmGarages` building-overlap (`touches`, 33 s), `addLots`/`restoreJoins`/`joinLotAisles` (37 s), `compileWalk` (41 s), `generateStalls`/`bendBodies` (29 s), `addStrips` (40 s); then the point-in-polygon test (34 s self).

**As built (2026-12-11):** one merged import, not tiled workers (findings, decision 1): profiling the whole square showed passes that scanned every road, place, lot, lane or facility per item; each became a map, a Flatbush box index (hits sorted to keep the scan's order) or a grid, and a per-zone strongly-connected-components pass in parking egress became a delta from the base network (`src/network/zone-delta.ts`, property-tested against the full pass, and `CITYFLOWS_EGRESS_CHECK=1` computes both). Each change kept the 7.5 km² Altstadt sample's city and diagnostics hashes and the nine other places' archives (their staleness tests); no seam-stitching test is needed without tiles. `CITYFLOWS_IMPORT_TRACE=1` prints each stage's time and heap. The import-speed target is benched (`bench/region-perf.ts --import`, the builder's own time and peak), not a unit test: a timed test on a shared machine would be flaky. One robustness rule came with it: a lot-aisle join that leaves the network invalid is dropped and retried, not fatal (`parking_join_invalid`).

- [x] **Step 1: Write the failing tests:** `the existing places import byte-identically after indexing` (city JSON hash for `luebeck`, `freiburg`, `munich`); `the 30 km² sample tile imports in under 60 s` (a target: record the number if missed and carry on); `a road crossing a tile seam is one connected way after stitching`.
- [x] **Step 2:** Run; expect FAIL on time and seams.
- [x] **Step 3:** Index the hot spots one by one, re-profiling after each; then the tiled, parallel import with seam stitching.
- [x] **Step 4:** Import the whole square at full detail. Targets: under 10 min, under 12 GB peak. Record actuals. **Actual (traced, profiler on, shared machine): import 474 s; whole build 783 s at an 11.4 GB peak.**
- [ ] **Step 5:** Run tests and `npm run check`; commit (one commit per hot spot, one for tiling).

### Task 4: Blankensee airport (EDHL) with a working airside simulation

**Files:**
- Modify: `src/importers/osm/airport.ts`, `src/sim/flight-operations.ts` (`airportSchedules`, `airportRunwayConcepts`), the airside compile
- Test: `tests/city/T523-edhl-airside.test.ts`

**Interfaces:**
- Decision (general reading rule, not per id): when a place holds several aerodromes or stray aeroways, `city.airport` is built from the aerodrome polygon that contains runway(s); aeroways outside it (helipads, other strips) are left out of the airside and reported.
- Produces: a `smallAirportSchedule` profile picked for EDHL by its ICAO code (a regional airport: a few to a few dozen movements a day, narrow-body jets plus turboprops, business jets and general aviation, generic operators); a schedule builder that never throws: it falls back to the largest aircraft type that fits the stands, and reports.
- Check the 150 m stand-to-taxiway rule against EDHL's apron; widen it only as a general rule with a test, if needed.

**Refinement (2026-12-11):**
- The full extract holds one aerodrome (way 4361246, `icao=EDHL`, runway 07/25 way 4683510, aprons 1 to 4, a terminal, and two model-aircraft strips "Harry West/Ost" tagged `aeroway=runway`). `importAirport` already takes the largest aerodrome area for its name and code; the rule added: graph ways, stands and areas outside every aerodrome polygon are left out when the extract has an aerodrome polygon (reported as `osm_airport_outside`); a runway shorter than 300 m without `ref` or with `model`/`ultralight` use is not a fixed-wing runway (reported). Both are general rules with tests on synthetic data; the bundled airports' airside hashes must not change.
- EDHL maps no stands (no `aeroway=parking_position` at all; 5 aprons, 20 taxiways, 8 holding positions, a terminal). A general rule: an apron that holds no mapped stand and touches the taxi graph gets inferred stands (`provenance.inferred: ['stand']`), nose-in rows along its edge facing the terminal or else along the taxiway it touches, spaced by the code of the largest type the apron's area admits (ICAO Annex 14 3.13.6 clearances: 4.5 m code C, 3 m A/B), each with a lead-in to the nearest taxi edge; a general-aviation apron (`apron=general_aviation`, or no terminal within 300 m) gets code A/B stands. Places with mapped stands keep exactly their stands (an apron with any mapped stand gets none).
- `src/demand/flight-schedule.ts`: `regionalAirportSchedule` (EDHL: narrow-body A20N/B738, regional E190/E175/CRJ9, turboprops AT76/DH8D/SF34, business jets C25C/PC24, a few movements an hour, curfew 22:00 to 06:00 as the airport's operating hours), in `airportSchedules` by `EDHL`. `scheduleTurns` no longer throws without a compatible type: it reports and schedules none (`noCompatibleAircraft`), and a type that fits no stand falls back to the largest type that does.
- Tests: `tests/city/T523-edhl-airside.city.test.ts` on a sharded or plain import of the EDHL area of the full extract: `EDHL compiles an airside with its runway 07/25, taxiways and stands`, `a day's schedule at EDHL uses only aircraft that fit its stands`; `tests/demand/T523-schedules.test.ts`: `no compatible aircraft gives an empty schedule, not an error`; the other airports' airside and schedule hashes (`london-city-airport`, `heathrow`, `boston-logan`, `zurich-airport`) through their existing city tests.

**As built (2026-12-11):** the aerodrome rule covers the facilities that can stand apart (runway and taxiway ways, helipads, windsocks): Heathrow maps two stands and a gate just past its outline, so stands, holds and gates are read wherever mapped. The strip rule is under 400 m, no `ref`, and continuing no other runway way (a displaced threshold piece is kept), or `model`/`ultralight`/`microlight` in its tags or name. Stands are inferred only when the airport maps none at all, along the layer-0 taxi edges on or beside each apron, nose-in with the tail at the taxilane object clearance, the largest of codes C, B, A that places any; EDHL gets 7 (5 code C, 2 code B). Tests: `tests/importers/T523-airport-rules.test.ts` (synthetic), `tests/demand/T523-schedules.test.ts`, `tests/city/T523-edhl-airside.city.test.ts` (EDHL area of the full extract; 06:00 to 11:00 through the engine with the standard runway-conflict and overlap gates).

- [x] **Step 1: Write the failing tests:** `EDHL compiles an airside with its runway 07/25, taxiways and stands`; `a day's schedule at EDHL uses only aircraft that fit its stands`; `the other bundled airports are unchanged` (London City, Heathrow, Boston Logan airside and schedule hashes).
- [x] **Step 2:** Run; expect FAIL.
- [x] **Step 3:** Implement.
- [x] **Step 4:** Run the airside gates the other airports use (no gridlock, the day drains) on `luebeck-region`; PASS. (No overlap, no runway conflict, none stuck over 05:00 to 23:00; 28 of 30 movements: the last B738 turn is held, a known gap. A backtracking line-up fix came out of it.)
- [x] **Step 5:** Commit.

**Milestone B report.**

## Phase C: Rendering by level of detail

### Task 5a: The region opens in a stock browser tab (owner report, 2026-12-11; first item of Phase C)

The full-detail region does not open: Chromium's renderer runs out of memory before the first 2D
frame, in the owner's Chrome and in the harness. A page cannot raise the tab's heap ceiling (about
4 GB), so the target is a peak JS heap under 2.5 GB with stock flags.

**Measured (2026-12-11, dev server, headless Chromium, CDP `Runtime.getHeapUsage` and sampling heap profiles):**
- The main thread holds about 35 MB of heap per MB of archive JSON: Lübeck Altstadt 9.4 MB, 373 MB
  at ready; a 5 km window round the Altstadt (64 MB, 36,774 persons) ready in 62 s, 2.24 GB at
  ready, 2.8 GB peak; an 8 km window (124 MB) passes 3.4 GB and the tab dies; the region (287 MB)
  dies sooner. Of the 5 km window's heap, Pixi's retained Graphics geometry (built at the first 2D
  render, `src/render/scene.ts` frame) is 1.0 to 1.3 GB; the migrated city about 100 MB, the main
  thread's compile about 250 MB, the walk drawing about 200 MB.
- In node the region opens to 758 MB and its compile adds about 700 MB, taking 97 s.
- The 3D view adds little JS heap (its geometry is in ArrayBuffers): the Altstadt 373 to 407 MB.

**Decisions:**
- D1 Focus windows. The region's full detail is served as overlapping square windows, each built
  by the same importer from the same extract (correct gateways at its edge by construction). The
  app opens the window that holds the focus; the window's city, compile, 2D, 3D and simulation
  are bounded by it. A window houses its own people; persons outside it are not held (their count
  per window is the compact form until Phase D's meso layer); its edge gateways carry through
  traffic. The 22 km sharded archive stays the master build for the node-side tests.
- D2 Window size from the heap budget: first 4 km windows, 6 x 6 (38 MB at the densest): the one
  at the Altstadt opened (first 2D frame 10 s, ready 30 s, first 3D frame 4 s) but the tab's heap
  (`performance.memory`, main thread and workers: they share one pointer cage of about 4 GB)
  reached 2.2 GB at ready and 3.6 GB after 3D. So 3 km windows, 8 x 8, until D3 and removing the
  duplicated compile (main thread and engine worker each compile the city) make room for larger ones.
- D3 2D draws only what is on screen: per-2 km tile containers, culled; a tile's Graphics are built
  when it comes into view at a legible zoom and destroyed when out of range; overview zoom draws
  the far layer (Task 6, pulled forward).
- D4 Far layer: one region-wide asset of simplified land use, water, woods and main roads, drawn
  outside the window in 2D and 3D (L3).
- D5 Switching: dropped (coordinator, for the owner, after Milestone B). Restarting the simulation
  when the camera moves cannot give one continuous region with the airport and the Altstadt in the
  same running world. The windows stay as a stopgap opening and as test fixtures; Phase C makes
  the whole square fit a stock tab instead (D7 to D9).
- D7 Compile once: the engine worker owns the compiled network and the simulation; the main thread
  keeps what it draws plus what selection and inspection need, fetched from the worker on demand.
- D8 A lean main thread: the parsed city document is dropped once built; geometry is held in typed
  arrays rather than per-feature objects; the archive is parsed per tile, never as one string.
- D9 Far demand is compact: the whole region's network runs in the worker; persons away from the
  camera are held as counts and schedules until the meso layer (Task 8), not as full persons.
- D6 Gate: the region reaches its first 2D frame and its first 3D frame in stock-flag Chromium
  without a crash; the harness records first 2D frame, ready, first 3D frame and peak JS heap
  (CDP), and runs its browser without any heap flag.

- [x] **Step 1:** Window builds (`bench/bundled-cities.ts`: `luebeckRegionWindows`, each a sharded-dir
  place `luebeck-region/w<col>-<row>`); the app's `?city=luebeck-region` opens the window holding the
  view's focus (default the Altstadt's); test: each window's archive is a fresh build; the
  T523 window index covers the square with the stated overlap.
- [x] **Step 2:** Harness: peak heap via CDP, the window opened, no heap flag; gate test (e2e) for
  first 2D and 3D frames; record numbers.
- [x] **Step 3:** D3 2D by tile: `src/render/slim-graphics.ts` (Pixi keeps only a large
  context's GPU buffers), `src/render/tiled-graphics.ts` (static layers recorded per 500 m tile as
  32-bit floats, built near the view on maps over 3 km, destroyed far from it; subpaths routed by
  tile, phases keep draw order); the 3 km window's main thread 966 to 351 MB after load.
- [ ] **Step 4:** D7, first part done: the worker gets the simulation view (`src/host/sim-view.ts`,
  no map-only geometry; the engine's state hashes match, `tests/city/T523-sim-view.city.test.ts`):
  the region's worker copy 2,031 to 1,091 MB. Still open: one compile (the worker compiles; the main
  thread keeps a drawing view and fetches the rest).
- [ ] **Step 5:** D8, first part done: heat shapes built when shown, a large map's walk shapes
  dropped once drawn (3 km window 304 MB). Still open: the city document per tile, geometry as
  typed arrays.
- [ ] **Step 6:** D4 far layer, 3D by chunk (Task 5) and D9 compact far demand. Milestone C: the full
  square opens with the camera anywhere, peak JS heap under about 2.5 GB in a stock tab; if not,
  report the numbers and the next lever (for example far tiles network-only), never window switching.

### Task 5: Chunked 3D world with distance LOD

**Files:**
- Create: `src/render3d/chunks.ts` (chunk grid, LOD choice, build queue with a per-frame budget, LRU disposal under a memory cap), `src/render3d/lod.ts` (per-element LOD builders)
- Modify: `src/render3d/scene.ts` (`setCity` builds the chunk grid instead of whole-city meshes for chunked places), `context.ts`, the vegetation, roads, markings, buildings, parking, furniture and water builders to build per chunk
- Test: `src/render3d/chunks.test.ts`, `tests/render/V523-lod.test.ts`, `tests/e2e/V523-region.spec.ts`

**Interfaces:**
- Produces: `class ChunkGrid { constructor(bounds: Bounds, chunkM: number); update(camera: Camera, budgetMs: number): void; invalidate(region: Bounds): void; dispose(): void }`; `type Lod = 0 | 1 | 2 | 3`; `lodFor(distanceM: number, screenSizePx: number): Lod`.
- Decisions: chunk 500 m; L0 full detail (as today) near the camera; L1 simplified (buildings as merged plain extrusions with roof color, roads as ribbons without markings, no furniture, parked cars or street lamps, trees as blobs); L2 far (one merged mesh per 2 km tile: footprint blocks, land use, water, main roads, from the tile shard or the coarse build); L3 beyond: land use and the plain. Distances from screen-space error, not fixed meters, so a small place at its default views stays at L0 (pixel-identical).
- Per-chunk frustum culling on; builds within the existing per-frame budget pattern (`snow-banks.ts`, `roof-snow.ts`): about 4 ms, nearest and in-view first; LRU cap configurable (start at 1.5 GB of GPU geometry).
- Edits invalidate only the chunks they touch (Review Focus 3).

- [ ] **Step 1: Write the failing tests:** `lodFor picks L0 near and coarser far, monotone in distance`; `the chunk queue builds in-view chunks nearest first within the budget`; `an edit 8 km away rebuilds only its chunks`; `memory stays under the cap during the flyover`; `every other place is pixel-identical at its default views`; e2e: `after a fast pan the view settles with no missing chunks and no frame over 50 ms` (Review Focus 1).
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3:** Implement chunks first with L0 only (correctness, culling, budget), then L1, L2, L3, measuring with Task 1's harness after each.
- [ ] **Step 4:** Run tests, the harness and `npm run check`; commit per level.

### Task 6: 2D LOD

**Files:**
- Modify: `src/render/scene.ts`, `src/render/basemap.ts` and the 2D layer builders
- Test: `tests/render/V523-2d-lod.test.ts`

**Interfaces:**
- Produces: the 2D view draws per tile with the same `Lod` levels (far: aggregated land use and main roads; buildings and parking only past a zoom), tiles cached as bitmaps or GPU buffers.

- [ ] **Step 1: Write the failing tests:** `at full zoom-out the 2D frame draws no individual buildings or stalls`; `zooming in shows them`; `other places' 2D frames are pixel-identical at their default views`.
- [ ] **Step 2–4:** Implement, run, measure (2D overview frame and pan), commit.

**Milestone C report** (with screenshots of the five camera paths).

## Phase D: Simulation by level of detail

### Task 7: Full regional demand

**Files:**
- Modify: the demand import option added for the coarse build (housing from buildings everywhere, as other places do), `src/demand/*`
- Test: `tests/city/T523-region-demand.test.ts`

**Interfaces:**
- Produces: population housed by buildings across the whole square, plus edge gateways for traffic from beyond it; record the count (estimate 200,000–260,000 persons).

- [ ] **Step 1:** Measure the all-microscopic sim at that demand (Task 1's `simSpeed`, `simStepMsMedian`, memory) before any sim LOD; record it.
- [ ] **Step 2:** If it runs at ×1 or better with headroom, note it and still do Task 8 for speed at higher time scales; commit.

### Task 8: Micro/meso simulation with a camera focus

**Files:**
- Create: `src/sim/meso.ts` (link queue model: travel time from free-flow speed and a flow-density relation, capacity-limited queues, the same routes and departure times), `src/sim/focus.ts` (focus region from the camera, hysteresis)
- Modify: `src/sim/engine.ts`, `src/host/worker.ts` (camera focus messages), `src/ui/store.ts`
- Test: `src/sim/meso.test.ts`, `tests/sim/T523-handover.test.ts`

**Interfaces:**
- Produces: `setFocus(region: Bounds | null)` on the engine (null = all microscopic, the default for every other place); vehicles inside the focus (camera view plus a margin, at least 2 km) are microscopic as today; outside they are meso agents on links; hand-over at link boundaries, conserving vehicle, trip, route and time.
- Decision: off by default for all existing places (their gates and results stay identical); on for `luebeck-region`.

- [ ] **Step 1: Write the failing tests:** `no vehicle is lost or duplicated across 10,000 hand-overs` (Review Focus 2); `trip counts and arrivals match the all-micro run on luebeck within 2%`; `with focus null every other place's showcase gate result is identical`; `the airport's airside stays microscopic while flights are active`.
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3:** Implement meso links, then hand-over, then focus from the camera with hysteresis.
- [ ] **Step 4:** Run tests, the harness (`simSpeed` at ×1, ×10, max) and the region's showcase gate; commit.

**Milestone D report.**

## Phase E: Optimize, finish and document

### Task 9: Optimization loop

- [ ] **Step 1:** Profile each camera path and the sim with the harness; take the top cost; fix it (geometry merging, instancing, culling, shader cost, worker transfer, GC churn); re-measure; commit each fix with its before/after numbers. Repeat until gains flatten. Targets to aim for (not hard limits): 60 fps at street level, 30+ fps overview and flyover, ready in under 20 s, 3D first frame under 10 s, sim at ×1 with full demand and ×10 with the meso model.
- [ ] **Step 2:** Changes that help every place go in their own commits with a note; check other places stay pixel-identical and gate-identical.

### Task 10: City test, gates, docs

**Files:**
- Create/modify: `tests/city/T523-luebeck-region.city.test.ts`; the T451/T453 expected tables; `docs/plan.md` (TASK-523 row); `docs/findings/2026-12-11-523-luebeck-region/README.md`

- [ ] **Step 1:** City test: loads, network connected, extent is the square, EDHL airside present, `luebeck` unchanged.
- [ ] **Step 2:** Showcase and airside gates pass on `luebeck-region`; e2e passes.
- [ ] **Step 3:** Findings: the square, sizes, import timings, LOD design and distances, sim LOD design and conservation results, the harness table baseline → final, gaps.
- [ ] **Step 4:** `npm run check`; final screenshots; commit. **Final report.**
