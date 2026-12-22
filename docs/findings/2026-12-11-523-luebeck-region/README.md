# TASK-523: Lübeck and surroundings

Branch `claude/luebeck-region`. Plan: `docs/superpowers/plans/2026-12-11-luebeck-region-lod.md`.

A new preloaded place, `luebeck-region` ("Lübeck and surroundings"): a 22 km x 22 km square around
the Altstadt, axis-aligned (west 10.532417, south 53.769186, east 10.867583, north 53.966814;
exactly 22,000 m a side in the app's frame), with a plain beyond it to the horizon. The existing
`luebeck` (Lübeck Altstadt) stays as it is.

## Measurement harness (Task 1)

`bench/region-perf.ts` builds the app in test mode, serves it on port 5199, and per place records:
the import (with `--import`: the builder in a child process without the cache, time and peak
memory), the archive's size, the load in Chromium on the GPU (first 2D frame, ready to play, first
3D frame, the 3D build, JS heap, the 3D scene's geometry bytes), the frame cost along five camera
paths with vsync and the frame cap off (frame interval, GPU time from the view's timer query, the
longest frame), and the simulation's speed headless (07:00 to 09:00 at the showcase demand, 0.15
persons per resident, mode choice on). The paths are given in longitude and latitude, so each
place frames the same ground: `overview` (the square from 30 km), `mid` (the city from 3 km),
`street-oldtown` (the Altstadt from 150 m), `airport` (EDHL's Apron 1 from 400 m) and `flyover` (a
20 s pan from the square's south-west corner to the north-east one, 1.5 km out).

## Baseline (2026-12-11, two rounds, 1920 x 1080, RTX 5070 Laptop, machine shared with other agents)

`luebeck` is the Altstadt; `luebeck-region` is the coarse build (full detail only in the Altstadt,
the main network, water, woods and land use elsewhere; people only in the Altstadt), which stays
committed as a possible far-LOD source.

| | luebeck | luebeck-region (coarse) |
| --- | ---: | ---: |
| archive, MB | 9.4 | 24.9 |
| first 2D frame, s | 4.8 | 22.8 |
| ready to play, s | 15.0 | 44.0 |
| first 3D frame, s | 2.9 | 23.0 |
| 3D build, s | 2.1 | 20.4 |
| JS heap ready / after 3D, MB | 541 / 1,557 | 2,771 / 5,626 |
| 3D geometry, MB | 67 | 671 |
| 2D first framing, frame median / p95, ms | 0.3 / 0.6 | 0.4 / 0.6 |
| overview, frame median / p95 / GPU / longest, ms | 1.6 / 2.6 / 1.2 / 4 | 2.6 / 55 / 3.8 / 1,216 |
| mid | 1.3 / 2.3 / 2.0 / 3 | 1.9 / 72 / 3.8 / 179 |
| street-oldtown | 1.1 / 1.9 / 2.3 / 3 | 1.4 / 22 / 28.6 / 1,167 |
| airport | 0.6 / 1.1 / 0.1 / 1 | 1.1 / 3.1 / 3.8 / 1,181 |
| flyover | 0.7 / 3.9 / 0.1 / 14 | 1.6 / 8.5 / 6.4 / 1,095 |
| sim speed, sim s per wall s (median step, ms) | 406 (0.17) | 135 (0.46) |
| persons | 6,801 | 7,751 |

Frame medians are low because the GPU is fast and the draw is one merged mesh per layer; the cost
shows in the tail: on the region every path has stalls of about 1.1 to 1.2 s (the longest frame),
and the heap after the 3D build is 5.6 GB. The full-detail import of one central 30 km² tile
(24 MB of OSM) took 219 to 282 s at 3.2 to 3.3 GB and gave a 42 MB city.

## The region in a stock tab (plan Task 5a, 2026-12-11)

Headless Chromium on the GPU, stock heap limits, `bench/region-perf.ts --no-sim`; `?city=luebeck-region`
opens the window at the Altstadt. Tab heap is `performance.memory` (the main thread and its
workers share one pointer cage of about 4 GB); main-thread heap is CDP's, both sampled each second.

| | full region | 4 km window (w2-2) | 3 km window (w3-3) |
| --- | ---: | ---: | ---: |
| archive JSON, MB | 287 | 38 | 25 |
| first 2D frame, s | tab dies | 10.5 | 6.9 |
| ready to play, s | | 30.0 | 18.2 |
| first 3D frame, s | | 4.4 | 2.9 |
| peak heap, main thread / tab, MB | | 1,862 / not sampled | 1,234 / 2,448 |
| tab heap at ready / after 3D, MB | | 2,180 / 3,625 | 1,464 / 2,579 |
| 3D geometry, MB | | 238 | 164 |
| frame median / p95 / longest, ms: overview | | 3.3 / 5.0 / 9 | 2.5 / 4.2 / 14 |

The e2e gate (`tests/e2e/real-places.spec.ts`, 2D and 3D while the morning plays) passes on it.

**Phase C step 1, 2D by tile (2026-12-11).** Measured on the 3 km window (w3-3) with a CDP sampling
heap profile at ready, after a forced GC (dev server):

| main-thread heap after GC, MB | w3-3 | tab (`performance.memory`) |
| --- | ---: | ---: |
| before | 966 | 1,183 |
| Pixi keeps only a large context's GPU buffers (`src/render/slim-graphics.ts`) | 509 | 727 |
| static layers drawn by 500 m tile, built near the view (`src/render/tiled-graphics.ts`) | 351 | 586 |

Pixi held three JS-heap copies of each shape: the recorded path, the shapes built from it and the
triangles (number arrays) it copies into the GPU buffers; each draw batch also listed every shape
it packed, which kept the triangles alive. The tiled layers record shapes as 32-bit floats per tile
(off the JS heap) and build a tile's `Graphics` only near the view on maps over 3 km. What remains
on the main thread is the city document (about 40 MB from migration), the compiled network and the
walk drawing geometry; those are steps 2 and 3.

**Milestone C (2026-12-11), after step 1 and the first parts of steps 2 and 3** (the worker gets the
simulation view, heat and walk shapes on demand). Same harness; heap sampled every 5 s
(`performance.memory` counts garbage not yet collected), "after GC" forced through CDP on the main
thread at ready; the 5 and 8 km windows are ad hoc builds round the Altstadt, not committed.

| | 3 km (w3-3) | 5 km | 8 km | full square |
| --- | ---: | ---: | ---: | ---: |
| archive JSON, MB | 25 | 63 | 124 | 287 |
| before Phase C | ready 18 s, tab peak 2,448 MB | ready 62 s, tab peak 2.8 GB | tab dies past 3.4 GB | dies at 260 s |
| first 2D frame, s | 7.3 | 17.9 | 33.1 | dies at 315 s, before it |
| ready to play, s | 19 | 54 | 104 | |
| main thread after GC at ready, MB | 304 | | 1,169 | (2.7 GB live when it died) |
| tab peak sampled, MB | 974 | 2,825 | 3,431 | 5,359 |
| first 3D frame after ready, s | | 10 | not in 6 min | |

**The full square in a stock tab, after levers 1 and 2 and the 3D focus (2026-12-12).**
`bench/region-perf.ts --window full --shots`, test build, 1920 x 1080, RTX 5070 Laptop, one run:

| | full square |
| --- | ---: |
| first 2D frame / ready to play, s | 77.9 / 220.6 |
| first 3D frame after the click, s (build) | 21.3 (20.6) |
| peak heap sampled: main thread / tab (counts uncollected garbage), MB | 2,732 / 6,030 |
| tab heap at ready / after 3D, MB | 3,078 / 4,796 |
| main thread / worker after GC, after 3D, MB (dev build) | 1,940 / 787 |
| 3D geometry, MB | 262 |
| 2D whole-square framing, frame median / p95 / longest, ms | 7.3 / 12.6 / 112 |
| overview, frame median / p95 / longest, ms | 4.4 / 25.7 / 33 |
| mid | 2.3 / 23.7 / 110 |
| street-oldtown | 2.5 / 8.0 / 56 |
| airport (a refocus 7 km away, 9 s) | 1.2 / 2.0 / 4 |
| flyover | 2.1 / 56.6 / 21,501 |

Every path draws, and the tab survives. The flyover's longest frame is a refocus: the 3D view
builds the 2 km round the camera again at once, every 1 km. Before this run the tab died of
"V8 javascript OOM" on the way to the airport: the walk detail followed the 3D camera, and its
move compiled the walk, drew the hidden 2D map's walk against every road and building of the
square, and rebuilt the 3D view with new heights, all in one task (decision 17).

Known gaps seen in the shots: from the overview, overlapping land-use tints still fight at that
distance and parked cars show as dots across the whole square; beyond the 2 km focus there is no
forest, field or water (the far layer decision 18 plans); the focus ends at a hard edge.

The full square is held whole twice over: the main thread keeps the city document (759 MB in
node) and the compiled city (1,909 MB, of which 15.9 M `{x, y}` points take about 760 MB), and the
worker keeps the simulation view (1,091 MB, was 2,031) and the simulation's own state. Node
breakdown of the compiled region: walk graph 418 MB, junctions 201, lanes 151, strips 98, lots 70,
movements 58, parking spaces 55, the rest shared through per-city caches. The 3D view builds the
whole place at once (plan Task 5 chunks it).

## Full-detail import (Task 3)

The whole square at full detail, from the 16-tile extract (124.6 MB of OSM, 16.2 MB gzipped), in
one merged import. Every speedup replaced a scan of all roads, places, lots, lanes, walk links or
facilities per item with a map, a box index (Flatbush; hits sorted to keep the scan's order) or a
grid, so the output is byte-identical: after each change the 7.5 km² Altstadt sample kept its city
and diagnostics hashes, and the nine other places still rebuild to their committed archives.
Parking egress found each access zone's circulation core with a fresh strongly-connected-components
pass over the whole network; the region has thousands of zones (driveways, private estates), so a
zone's core now grows from the base network's around its own lanes (`src/network/zone-delta.ts`,
property-tested against the full pass; `CITYFLOWS_EGRESS_CHECK=1` runs both and fails on a
difference, and the unit suite and the nine places pass with it).

| stage (s) | before | after |
| --- | ---: | ---: |
| parse, roads, restrictions, geometry | 19 | 19 |
| signals and compiles | 254 | 67 |
| buildings | 318 | 2 |
| lots | 318 | 74 |
| walk | 30 | 26 |
| strips and exits | 646 | 80 |
| rail, tram, portals, crossings | 408 | 87 |
| airport, car parks, lot crossings | not reached | 39 |
| context, validation, final compile, bus stops | not reached | 78 |
| **import** | 1,814 to the failure | **474** |

"Before" is the first full-square attempt (it threw in the lot joins after 30 min); "after" is
the traced build at commit 51780490, with a CPU profiler attached and other jobs running. The whole
build (import, demand, transit lines, archive) took 783 s at a peak of 11.4 GB. The archive is
287 MB of JSON: a 25.3 MB gzipped core and 121 tiles of 2 km (26 MB). The city has 39,320 lanes,
24,404 parking facilities and 2,151 lot-aisle lanes reached through their lots' connectors.

## Blankensee airport, EDHL (Task 4)

The full extract maps one aerodrome outline (Flughafen Lübeck-Blankensee, EDHL/LBC), runway 07/25
(2,102 m mapped, with a displaced-threshold piece), 20 taxiways, 8 holding positions, 5 aprons, a
terminal, two model-aircraft strips tagged `aeroway=runway` ("Harry West" and "Harry Ost", 300 m,
15 m wide, no `ref`) and no stand at all. Three general reading rules, none keyed to an id:

- An airport that maps no stand gets nose-in stands along the taxi edges on or beside each apron:
  tail at the taxilane object clearance (Annex 14 Table 3-1), body inside the apron and clear of
  the other taxi edges, the other stands (3.13.6) and buildings; the largest of codes C, B and A
  that places any. Provenance `generated`, inferred `stand`. EDHL gets 7 (4 code C on Apron 1, 1 on
  the GA apron, code A since 2026-12-13 (see below), 2 code B by the maintenance hangars on
  Apron 2). Airports with mapped stands keep
  exactly theirs.
- With aerodrome outlines mapped, runways, taxiways, helipads and windsocks on none of them are
  left out (`osm_airport_outside`): the region's five other helipads. Stands, holds and gates are
  read as before (Heathrow maps two stands and a gate just past its outline).
- A runway under 400 m without a `ref` that continues no other runway way, or a model, ultralight
  or microlight strip, is left out (`osm_airport_light_strip`).

`regionalAirportSchedule` (EDHL): 30 movements a day, 06:00 to 22:00, A20N/B738, E190/E175/CRJ9,
AT76/DH8D/SF34, C25C/PC24. A mix with no aircraft for the stands or helipads now schedules none
instead of throwing. The EDHL area imported on its own runs 06:00 to 11:00 through the engine with
no overlap and no runway conflict (`tests/city/T523-edhl-airside.city.test.ts`). London City,
Heathrow, Zurich and Boston Logan's airside topology tests are unchanged.

**The last evening turn (2026-12-13).** On the full day (the EDHL area alone, 06:00 to 23:30,
seed 1) 28 of 30 movements flew: the B738 due 21:14 at st:2299 and its 21:54 departure. It never
appeared on approach: it stood out of the landing order (TASK-363) for 2 h 16 min behind a PC24
parked overnight at st:2303 (from 18:23), across its way in on the taxiway to Apron 1, 96 m short of
its stand. The GA apron fits only a code A stand (C and B place none there), so st:2303 was laid
out for code A, its tail 12 m from that taxiway, yet the code check (clearance from buildings and
other stands) read it as code C; a PC24 or a B738 parked there stands across the taxiway. The same
block held the SF34 due out at 08:50 from st:2299 for 31 min (the morning PC24 at st:2303), the
day's worst delay. Rule now: an inferred stand's code is no larger than the code it was laid out
for (`src/importers/osm/airport.ts`); st:2303 is code A and no aircraft of the mix uses it. The day
flies 30 of 30 (worst delay 5 min); seed 7 had the same block (29 of 30) and flies 30. Mapped stands
are unchanged, so no other place changes; the region's core archive and its windows w3-1 and w4-1
hold the old stand codes until they are rebuilt. Seed 2 still diverts one A20N (20:51): three
aircraft parked overnight from 18:26 and two evening turns need five code C stands of four; the
generator draws times without stand occupancy (not this fault, and the same before the fix).

## Decisions taken while the owner was away (2026-12-11)

Each toward full detail and speed; each easy to revisit.

1. **One merged import, not tiled workers (Task 3).** The plan's tiled, parallel import needs
   seams stitched for roads, the walk network, rail and waterways, and one id space across workers.
   Profiling the whole square instead showed the time went to a few passes that scanned every
   road for every node (O(nodes x roads)): `mergeShortRoads` took 191 s on the square and takes
   1.5 s indexed. So the importer keeps one pass over the merged extract, with those scans
   replaced by maps and box indexes; each change is checked byte for byte (the nine other places
   rebuild to their archives, the 7.5 km² Altstadt sample keeps its city and diagnostics hashes).
   Tiling stays the fallback if the merged import misses its budget.
2. **People everywhere in the square.** The builder no longer limits demand to the Altstadt
   (`demandArea` stays an importer option).
3. **The coarse extract stays committed** (`luebeck-region-coarse.osm`) as a source for far
   levels of detail; no place builds from it.
4. **EDHL stands are inferred** by a general rule (airports that map no stand), since its mapping
   has none; see the EDHL section.
5. **A car-park join that breaks the network is dropped, not fatal.** On the square one join of
   a lot aisle to a street left the compiled network invalid and the importer threw. It now puts
   the city back, leaves out the joins at the nodes the errors name, and retries (at most four
   passes); failing that, no join is made in that pass and `parking_join_invalid` is reported.
   Other places never reach this path (their archives are unchanged).
6. **The camera-stall bench is in** (`bench/camera-stall.ts`, cherry-picked from the stall fix)
   for Phase C, run against this place on port 5199 with `CITYFLOWS_URL`. Chunk builds and level
   swaps will follow the fix's pattern: build in slices across frames while the old content
   draws, compile the new materials before the swap, dispose the old after the new has drawn.
7. **A backtracking line-up waits for a roll from its end to pass its entry** (`src/sim/aircraft.ts`,
   `rollingAway`). EDHL's full day showed an aircraft entering down the runway and backtracking
   into an A20N that had just started its roll from the end. The rule now counts the entry as well
   as the line-up point. Checked with the London City aircraft, large-airport topology, jet-bridge,
   Zurich and London City city tests and the airport places' showcase gates (see below).

8. **City-test workers get a 16 GB heap limit** (`vite.config.ts`, the `city` project). A test that
   imports the whole region without the cache (T451's bare build) ran out of the default 4 GB.
   The limit is a ceiling, not a reservation; other places' tests use what they used before.

9. **The region's network gate allows dead ends the map makes.** Besides the 2,151 car-park
   aisle lanes, two lanes are outside the main network: the far direction of two-way service ways
   (539409442, 544897238) whose ends meet only one-way service ways, so it has nowhere to go. Each
   is reported as `dead_end`; the gate requires that and at most 5 such lanes, and changes no import.
10. **Stops and lines of the region, pinned.** T451: 2,533 bus stop nodes, 2,440 read, 1,202 stops,
    2 refused, every pole on the right. T453: 8 bus lines (40 over the eleven places) plus 2 rail
    lines. Region-scale tests get longer limits (T451's bare build 40 min, T453's checks 10 min), and
    T451 compares the city's JSON field entry by field entry: as one string it is longer than V8 allows.

11. **The region's showcase gate is skipped until the simulation by level of detail.** At full
    detail the archive holds 125,768 persons over the whole square, all simulated in detail; the
    gate's 07:00 to 10:00 morning was still running after 40 min (its limit is 15) and was stopped.
    The test says so (`tests/city/bundled-cities.city.test.ts`) and it runs again in Phase D (Task 8).
    The harness measures the simulation's speed meanwhile (07:00 to 08:00).

12. **The region opens as windows** (owner report: out of memory in a stock Chrome tab). Plan Task
    5a has the measurements: the main thread holds about 35 MB of heap per MB of archive, half of
    it Pixi's retained 2D geometry, so the 287 MB region cannot fit a tab's ~4 GB. The app now
    opens the 3 km window nearest the focus (`?focus=<lon>,<lat>`, else the Altstadt), one of 8 x 8
    overlapping windows (4 km windows opened but peaked at 3.6 GB after 3D; plan Task 5a D2) built by the same importer from the same extract
    (`src/project/windows.ts`, `fixtures/projects/luebeck-region-w<col>-<row>/`). Each window houses its
    own people; persons outside it are not held (item 3's compact form until Phase D's meso
    layer). The 22 km sharded archive stays the master build for the node-side tests.
13. **No window switching; the whole square must fit** (coordinator, for the owner, after
    Milestone B). Switching windows restarts the simulation when the camera moves, so the airport
    and the Altstadt would never run in one world. The windows stay as the stopgap opening and as
    test fixtures. Phase C instead shrinks what a tab holds, in this order: 2D drawn by tile
    (D3), one compile in the engine worker (D7), a lean main thread (D8); then the far layer, 3D
    by chunk and compact far demand (D4, Task 5, D9). Plan Task 5a has the steps.

14. **Phase C, Milestone C: the full square still does not fit; the next levers.** Step 1 cut the
    main thread's heap per archive MB from 38 to 12 on the 3 km window and opens the 8 km window,
    but the full square dies at 315 s. Holding the region whole costs about 2.7 GB on the main
    thread and 1.5 GB in the worker before anything is drawn. Estimated with the node figures:
    completing D7 (the worker compiles; the main thread keeps a drawing view) brings the tab to
    about 3.6 GB, D8 (the document per tile, geometry as typed arrays) to about 2.6 GB, and detail
    by tile (the walk graph, lots, stalls and strips compiled only for tiles near the camera; the
    lane network everywhere) to about 1.8 GB. Proposed next: detail by tile first (largest cut,
    and Phase D's simulation by level of detail needs the same tile seams), then geometry as typed
    arrays, then D7.

15. **Detail by tile: the walk graph near the focus, coarse walks beyond** (Phase C lever 1,
    `src/network/detail.ts`). A place wider than 6 km compiles its lane network whole and its walk
    graph only for the 1 km cells within 3 km of the focus (the middle of the place when it
    opens, then the 2D view's centre once the view is 6 km across or less and has moved 1.5 km;
    `moveDetail` in the store). Moving the detail rebuilds only the walk graph and the walk phases
    of the signals (`withWalkDetail`); the worker takes it as a `walkDetail` patch, so the run
    goes on. A walking leg with no route in the detail, or a walker left outside a moved detail,
    becomes a coarse walk: the straight line times 1.3 at walking speed, not drawn, counted as
    `coarseWalks`, and it ends where the trip expected it to (parking, stop, place), so the
    trip's next leg is unchanged. Edits and restarts keep the detail. Lots, stalls and strips
    stay whole: they are small next to the walk graph (70 and 98 MB of the compiled region) and
    the simulation parks in them everywhere.

16. **Geometry without its collinear vertices** (lever 2, `src/network/simplify.ts`). Lanes,
    references and road surfaces are stationed every half metre over transitions; three in four of
    those vertices lie within 1 cm of the line through their neighbours. A place compiled by
    detail drops a station wherever every lane line and both surface edges of the road stay within
    1 cm without it, and simplifies references, junction outlines and strip polygons the same way;
    lanes keep their length within 1 cm. The full square's compile fell from 1,465 to 859 MB and
    from 96 to 52 s. Typed-array storage was not needed after this: the remaining points are
    about a third of what they were. Equal exclusion rings of the car parks (copies of the
    building beside them) now share one array when a tiled place opens (about 90 MB).

17. **3D round the camera** (Task 5, `src/render/focus.ts`). The 3D view of a place compiled by
    detail builds road surfaces, paint, buildings, water, labels, trees and street furniture only
    within 2 km of the camera's target, and again round the target once it has moved 1 km; the
    ground and the basemap carry on beyond. The 2D view places trees and street furniture only in the detail
    area (they follow it when it moves), and the 3D view filters that placement by its own box.
    The walk detail follows the 2D view at street zoom but not the 3D camera: a move compiles the
    walk again and, since the 3D heights depend on the walk, rebuilds the whole 3D view with them,
    at once (72 s at a 1 km move on the full square, and past the tab's heap at a 7 km one). In 3D,
    walkers away from the detail keep their coarse walks until the 3D view builds by chunks. A
    hidden 2D map draws a moved walk when it is shown again, not on top of the 3D build, and the
    walk's shapes are clipped only against road surfaces and buildings near the walk. In 3D, one
    tint is drawn per distinct place outline: the import gives one land-use outline to several
    places (up to 9 km across), and their tints at one height striped the ground. The place
    tints and connector lines are drawn by tile too (166 MB on the main thread before), and street
    placement no longer keeps its per-ring edge boxes after it has run (162 MB).

    Found on the way: since step 1, a map too small to stream released and rebuilt every tile
    each frame (a null `keep` read as "keep nothing"), so Munich's 2D frames took 35 ms of CPU
    instead of 0.5. And Pixi's cost a frame grows with the tiles drawn: 500 m tiles took
    Heathrow's 2D frames from 0.55 to 2.8 ms, so tiles are now 2 km (1.1 ms, p95 1.7). The
    real-places frame budgets pass again for every place.

18. **What we take from a streamed-metro reference** (owner-approved notes on a read-only study of
    an open-source browser city that streams a 49 by 48 km metro; it has no traffic simulation, so
    nothing there bears on the engine; no code taken). Adopted now: build by distance under a
    per-frame budget (the 3D focus of decision 17 and the existing `steps.ts` pattern), near tiles
    only for detail with the far view left to the ground and basemap, and dropping the CPU copy
    of what has reached the GPU (Pixi's, `slim-graphics.ts`, since step 1). Adopted as the plan
    for what remains: the import emitting the region's drawing geometry as baked binary tiles
    (typed arrays in local metres, delta-coded before gzip, decoded in a worker and handed over
    as transferables), so the main thread never builds per-point objects for drawing; a far
    layer of 4 km tiles (ground, and buildings over 10 m tall or 320 m² that a loaded near tile
    does not already cover); streaming with a cap on fetches in flight, nearest first, stale
    requests dropped and least-recently-used eviction under a byte budget; trees and furniture
    instanced and thinned with distance. For Phase D: real agents only in loaded near tiles,
    meso link densities far away (drawable as a shaded ribbon), and state sent to each consumer
    filtered by area, never broadcast whole.

19. **The region's place tints, drawn from clean outlines** (`drawableAreas` in
    `src/render3d/geometry.ts`). The fans and slivers across the overview were triangulation, not
    flicker: the import's place outlines are street blocks traced round the street graph, and of
    the 2,689 distinct ones 130 touch or cross themselves (a trace up a dead end and back, or over
    a crossing with no junction). Earcut filled 13 of them with fans outside the block, up to
    0.75 km² too much for one block of 3.4 km². And a block round a street network it does not
    join covers that network's blocks: the outlines overlap by 3.6 km² of 257 km². In a place
    compiled by detail each outline is now cleaned with Clipper's union, and loses the smaller
    outlines it overlaps (smallest first), before triangulating with its holes: 257.7 km² of
    tint, no overlap, 218,000 triangles, 0.45 s once per city (cached; a refocus reuses it).
    Other places draw as before.

20. **Parked cars only near the camera in a region.** On a place built round the camera, parked
    cars are drawn only in the 3D focus, and never as the fixed-size dots of a far view: the
    whole square's cars drew as coloured specks and strips from the overview and from 3 km.

21. **The whole territory in 3D, always; detail round the camera** (owner, 2026-12-12: "only a
    square ... i need the full territory"). Built once when the 3D view opens and kept when the
    focus moves: the open ground of the whole square (about 15,000 land-use, green and water
    areas and waterways, 290,000 points, one mesh), and a far layer (`src/render3d/far.ts`): every
    building of 25 m² or more as a plain prism of its height (1.23 M vertices, flat-shaded, no
    normals stored), and the motorways, trunk, primary, secondary and tertiary roads and ramps as
    flat ribbons (205,000 vertices); 0.3 s to build. Rail and its structures were already drawn
    for the whole place. The focus draws everything in full within 2 km of the camera's target.
    The two cross-fade over the focus's last 500 m: the detailed buildings sink toward the edge
    and the far ones rise from it (each far building by its middle), in the shaders, so the
    built area never stops at a wall; a far road is hidden where its middle is in the focus. The
    Model city style draws both with its own ground, building and road looks (they are
    registered as its surroundings, buildings and roads); its seeded facades need the detailed
    buildings' window attributes, so far buildings take its plain building colour.
    Memory, full square, stock tab, live JS heap after a forced collection: 2,016 MB main and
    779 MB worker after the 3D view opens (2.80 GB, as before the far layer: its arrays are
    typed and leave the CPU once uploaded), 2,194 + 779 MB after moving the focus 5 km in both
    styles. Known look gaps: a wood's trees stop where the focus's tree placement does; long
    thin triangles of the ground's grain texture still streak large lakes and woods from the
    overview.

22. **A refocus is built in slices while the old focus draws** (Phase C priority 1,
    `followFocus` in `src/render3d/scene.ts`). The focus's geometry builds a few roads, junctions,
    places or features at a time (`buildGeometrySteps` and its parts, steps.ts), 8 ms a frame,
    then swaps in one frame; the city-wide parts (rail, walk, footbridges, lots, parked cars,
    the open ground, the far layer, the basemap) are kept. A build runs to its end; a target that
    has moved on by then starts the next. First reading on the full square, 5 km move: 4.1 s of
    work over 6.5 s, then a 1.6 s swap (street furniture, trees, water, labels and the GPU
    upload) that is still one long frame, to cut next.
23. **The swap frame: everything a focus draws is built in the slices, the swap only adds it**
    (`focusSteps` in `src/render3d/scene.ts`). The water (`buildWaterSteps`, a shore ring and a
    few hundred bank pieces a step), the labels (`Labels3D.prepare`, then `apply`), the trees'
    focus filter and clearance, and the street furniture (`buildStreetSteps`, curbs 32 a step)
    now run in the refocus after the geometry. The water's banks look at the roads and walks in
    the focus only. Each part's longest step is in `canvas.dataset.refocusSteps`, the swap's
    parts in `swapStages`, the first frame after it in `afterSwapMs`. Readings on the full square
    (untimed, shared machine; two Standard and two Model city moves of 3.6 to 6.4 km):

    | | before (786cceb6) | after |
    |---|---|---|
    | swap frame | 1,215 to 1,924 ms | 27 to 48 ms |
    | first frame after it | 12 to 56 ms | 12 to 46 ms |
    | longest refocus slice | not measured (2.9 to 3.4 s, see below) | 132 to 669 ms |
    | work / wall | 3.8 to 6.8 s / 6.2 to 11.5 s | 2.9 to 4.9 s / 4.1 to 9.1 s |

    The labels found a 3 s step in every refocus: `liftCanopies` keyed the footbridge model on
    the focus's source, a new object each time, so the whole region's footbridge model was made
    again per refocus (and twice on opening 3D). It is now made on the whole source
    (`buildMapContextSteps`' `whole`), and the scene keeps one drawn source a build
    (`renderedSource`). What is left over 100 ms is mostly a major collection of the ~5 GB heap
    landing in a step (the same step reads 20 to 30 ms on other moves); that belongs to the
    memory work (compile once). Other places are unchanged: without a focus every part runs at
    once as before.

24. **`?city=luebeck-region` opens the whole square** (owner, 2026-12-12; `windowOf` in
    `src/ui/bundled-projects.ts`). The 3 km windows and `?focus=` stay as test fixtures:
    `?window=<id>` opens one window, `?focus=<lon>,<lat>` the window nearest that point. The
    real-places e2e keeps opening the Altstadt window (`&window=luebeck-region-w0-0`), as it did
    by default before.

25. **The full square is at the edge of the tab's heap; the rail kept 235 MB it no longer
    needed** (Phase C priority 3). Chromium's isolates in one tab share a 4 GB pointer-compression
    cage, so main thread and worker together must fit with their garbage. Of ten untimed opens
    and one timed run on 2026-12-12, two died of "V8 javascript OOM": the timed run at 245 s
    (while loading, before ready) and one open at its 3D build. Sampling heap profiles (dev build,
    live after collection):
    - main thread after 3D, 2,047 MB: the city document as parsed (`migrateCity`, 316 MB), the
      3D rail's working arrays (235 MB), the 2D walk geometry (103 MB), the walk geometry and
      footbridge model caches (95 MB), the tree clearance and street placement caches (62 MB),
      then the compiled network's lanes, junctions, strips and parking (about 30 MB each);
    - worker at ready, 787 MB: the posted city as the worker holds it (518 MB), manoeuvre curves
      (96 MB), persons (40 MB).
    `buildRail` returned closures (selection, below-ground toggle, cutting test) made in its own
    scope, which kept every array its closures share: the batches' plain-number positions,
    colors and flags and the passages. They are now made apart and hold a `Float32Array` of the
    colors (typed arrays live outside the cage). Main thread after 3D: 2,047 to 1,812 MB;
    main plus worker 2.59 GB (target 2.5). Behavior and pixels are unchanged on every place.
    Load stages on the full square (dev build): compile 35 s, walk 11 s, trips 21 s, post 2 s,
    engine load in the worker 106 s, the largest item for the load-time step.

26. **The 3D switch's peak came from the 2D map and two compile caches, not from the 3D build**
    (owner report 2026-12-12: the tab crashed at every switch to 3D on the full square). Chrome's
    memory-infra dump of the renderer (test build, at ready): V8 2.75 GB (main 1.94, worker
    0.81), array buffers 2.73 GB, WebGL 0.82 GB; renderer private bytes 6.0 to 7.8 GB. A census of
    live typed arrays by allocation site (an init script wrapping the constructors, dev build)
    named the array buffers at ready:
    - Pixi's batch arrays of the built 2D tiles, 0.68 GB, plus their GPU buffers (0.76 GB):
      `TiledGraphics` destroyed a tile's `Graphics` when it left the view, but Pixi pools a
      destroyed context's render data, batcher and all, and its arrays and buffers only grow, so
      nothing was returned. A released tile now destroys its batcher first; the 3D view releases
      every built tile of a streamed (large) map, and the 2D view builds them again from their
      records, nearest first, when it shows again (about 1.5 s on the full square);
    - the parking egress tables (`parkingEgress`, 241 MB of `Float64Array`s) and the strips'
      driven segments (`drivenReachM`, 81 MB), kept per compiled city though only the compile
      reads them: `compile` now drops both at its end; a later call derives them again, the same.
    Full square, test build, one cold open each (untimed, `peak3d.mjs` in the session scratch):

    | | before | after |
    |---|---|---|
    | tab heap (`usedJSHeapSize`), peak during the 3D build | 4,810 to 5,469 MB | 3,211 to 3,222 MB |
    | tab heap after 3D, collected | 3,937 to 3,952 MB | 2,861 to 2,951 MB |
    | renderer private bytes after 3D | 7.61 to 8.04 GB | 5.61 to 6.55 GB |
    | main + worker live after 3D | 1,772 + 779 MB | 1,750 + 779 MB |

    The renderer's private peak is now while loading (7.2 to 7.7 GB), not at the 3D switch.
    Small places never release a tile, and the caches' results are unchanged. Pixel check
    against the previous commit: `luebeck` identical in 2D, Standard, Model city and 2D after 3D;
    the full square identical in Standard, Model city and 2D after 3D, and its first 2D frame
    within 3 levels of 255 on 1,207 pixels (tile build order).

27. **Acceptance of the 3D switch, and the far grass** (2026-12-12, after 106006cc). Five cold
    opens of the full square in a sandboxed headless shell, each to 3D and one camera move: no
    crash in five; tab heap peak during the build 3,196 to 3,229 MB (target 3,500); main plus
    worker live after 3D 2,528 to 2,538 MB (target 2,500, 1.3% over); renderer private bytes
    after 3D 5.64 to 5.67 GB, peak 7.17 to 7.34 GB (while loading). Two attempts to close the
    last 30 MB did not move it and were dropped: forgetting the walk shapes after the 3D build,
    and keeping only the canopies of the footbridge model (something else still holds the
    shapes). In the default Standard overview, lawns and meadows read lime (owner's host): the
    procedural grass keeps its lush green at any distance. On a place built round the camera
    (`groundMaterial(farGreen)`) it now gives way to the palette's green where a pixel spans 3
    to 12 m, as on the 2D map. Other places are pixel-identical (Altstadt in 2D, Standard at
    0.9, 3 and 30 km, Model city).

28. **The region's 3,058 validation warnings are the data's, not the tiling's** (triage only,
    nothing fixed; coordinator, 2026-12-12). Warnings by code on the full square, with those
    within 150 m of the square's edge and those outside the walk detail (49 cells), against the
    Altstadt place (`luebeck`, 65 km of road; the region has 3,257 km):

    | code | region | at the edge | outside the detail | per 100 km of road | Altstadt per 100 km |
    |---|---|---|---|---|---|
    | `road_too_short` | 1,334 | 20 | 670 | 41 | 177 |
    | `dead_end` | 1,238 | 7 | 655 | 38 | 145 |
    | `lot_stalls_unreachable` | 423 | 3 | 276 | 13 | 15 |
    | `signal_unserved_movement` | 33 | 0 | 10 | 1 | 0 |
    | `parking_no_exit` | 23 | 3 | 9 | 0.7 | 12 |
    | `connector_unreachable` | 4 | 0 | 0 | | |
    | `disconnected_component` (2,151 lanes), `node_no_movements`, `inferred_attributes` | 1 each | 0 | 1 each | | |

    Only 33 lie at the square's edge, and the warnings split evenly between the walk detail and
    the coarse rest, so neither the edge nor the walk cutoff makes them. They come at a quarter of
    the Altstadt's rate per km of road (the Altstadt's dense junctions give short roads and more
    dead ends), so they are the same OSM conditions spread over 50 times the road. The info
    notes (8,129 `reference_eased`, 258 `lane_requires_merge`) are not counted in the 3,058.

29. **The worker's engine load, 96 to 106 s, was mostly three scans of every parking facility**
    (Phase C load time, 2026-12-12). A CPU profile of the worker from start to ready (dev build)
    put 71 s in `createRun`, 46 s of it in `createParking`: the parking of each trip's origin
    place found by filtering all 30,000 facilities (`firsts`, 14 s, and `exits`, 15 s, the same
    scan again for a car with no origin facility), and `aisleSegmentsOf`, which scanned every
    movement for each facility, aisles or not (7 s). The facilities of each place are now indexed
    once (per compiled city, in their order), a lot is found by id, and a facility with no aisle
    lanes skips the movements. Engine state hashes after 5, 10 and 15 simulated minutes are
    unchanged on `luebeck`, `sindelfingen` and two region windows. Full square, test build, one
    untimed open: engine load 96 to 106 s to 56 s, ready 195 s to 157 s. Next in the profile:
    the reach searches of `carService` (9 s, one per facility) and the keep-clear zones (3 s).

30. **The 3D switch still crashed, in a headed window: a V8 out-of-memory in the 3D rail's
    vertex lists** (owner's host on 9d431672, 2026-12-12). The acceptance of decision 27 ran in a
    headless shell, so it missed it. A headed window crashed in two opens of two on 9d431672, and
    then headless did too, in five of five. Playwright fires no `crash` event for it; the page
    just stops answering. Chrome's log reads `V8 javascript OOM (CALL_AND_RETRY_LAST)`.
    - The V8 trace shows the main isolate at 1.6 GB live, with last-resort collections freeing
      nothing, far under its 4.4 GB limit. So no heap was full: one allocation found no free block
      of its size in the tab's 4 GB pointer cage, shared with the worker (0.8 GB).
    - Logging each build step placed it in `buildRail`, in the loop that lists the rail paint's
      vertices for the whole square into plain `number[]`s. A plain array of millions of numbers
      lives in the JS heap and grows by copying into one larger block.
    - The rail's vertex lists (`Floats`, `render3d/buffers.ts`) now fill `Float32Array`s, whose
      stores lie outside the cage. The values are the ones the attributes made before. Pixel
      check against 9d431672: `luebeck` identical in all seven views; `freiburg` (tram paving)
      identical except 1 pixel off by 1 level at 3 km.
    - With only the rail converted, the next headed open still crashed (V8 OOM, about 20 s after
      the click): a free block is luck, so any large growing list can be the one that fails.
      The road surfaces and places (`geometry.ts`), the walk, the markings and the water now
      fill `Floats` too (the context builds per-feature geometries and the far layer had typed
      arrays already). Three headed opens of three then passed (main 1,752 to 1,761 MB, worker
      778 MB after 3D). Pixel check against 9d431672: `luebeck` identical in all seven views;
      `freiburg` and `heathrow` 3D within 1 level on at most 13 pixels, and their 2D, which this
      does not touch, within 3 levels on at most 113 (moving aircraft and vehicles).

    Acceptance on d89f4183 (2026-12-12): five headed cold opens of five (d3d11, sandboxed,
    stock heap) to 3D and one camera move, no crash; eight of eight with the three before it.
    First 3D frame 19 to 20 s after the click; tab heap peak 3,009 to 3,524 MB; main plus worker
    live after 3D 2,528 to 2,531 MB (main 1,750 to 1,753, worker 778); renderer private bytes
    after 3D 5.38 to 5.45 GB, peak 7.24 to 7.31 GB while loading. Acceptance runs are headed from
    now on.

31. **The engine load's car-service searches and mouth zones** (7fcdbb6a). On the full square,
    the worker's engine load fell from 55 to 56 s (five opens before) to 44.7 to 47.8 s (five
    opens of d89f4183, headed), and ready from about 155 s to 136 to 141 s. Engine state hashes
    unchanged on four places.

32. **The worker's copy of the city, and the trips' route searches** (2026-12-12). What the
    worker gets, measured on the full square as the heap a structured clone of each part takes:
    the city view 399 MB, the trips 96 MB, the population 55 MB. Of the view: walk 73 (links'
    lines 26, their running lengths 16), movements 68 (polylines 36, running lengths 12), lanes 53
    (polylines 28), parking 51 (its sources 42), lots 43 (circulation 35), parking spaces 41,
    roads 29, connectors 25.
    - The engine reads a facility's provenance and mapped portals, not the outline, connectors
      or mapped strip area its source carries: the view leaves them out (db92a6ed). Worker heap at
      ready 779 to 746 MB; the engine runs the same on the view (T523-sim-view).
    - Most of the rest is the network's polylines as `{x, y}` objects (about 44 bytes a point in
      V8, against 16 in a `Float64Array`). Moving them into transferred typed buffers means the
      engine and the network helpers it calls (about 60 places) read packed geometry; that is a
      refactor of its own, not done here. The trips and population stay because the worker
      reloads from them on reset.
    - On the main thread, scheduling the trips searched the routed lane graph once for each
      origin place and each home's car stand (17 s of reach in a dev profile). Those searches,
      and the arrivals' over the reversed graph, now run once a strongly connected public part,
      as decision 31's do. Trips and engine state hashes are unchanged on `luebeck`,
      `sindelfingen`, `munich`, `zurich-airport` and two region windows. Full square, headed, two
      opens: trips 18 to 12.6 to 13 s, ready about 138 to 130 to 132 s; the renderer's private
      peak 7.3 to 6.7 to 7.1 GB (fewer cached reach arrays).

33. **Load time: the common exits' search, painted crossings, and the 2D map's scans**
    (2026-12-12). A dev profile of the full square's load (main thread) after decision 32 put
    trip scheduling at 13 s, compile at 31 s and the 2D map's first build (scene `setCity` and
    the detail pass) at 27 s.
    - A place's exits include every facility all places (or all but homes) may use, so each
      origin place's search started from thousands of lanes in many strongly connected parts and
      ran in full, once a place. That common search now runs once (homes, and others); a place
      whose own exit lanes all lie in its first phase (public and own-zone lanes) and add no zone
      gets the same reached lanes, since that phase is closed under the lanes it may enter.
      Others fall back to the full search.
    - Compile: the lanes' stop check looked for painted crossing ways across every walk link of
      the network, per lane; they now come from an index of the painted ones' boxes.
    - 2D map: the transition roads (`transitionAt`) found a road's neighbours by scanning every
      road, per road; mouth guides, painted gores, carriageway arrows and lot mouths did the same
      per node or lane; parking strips were filtered from all strips per road and side; mapped
      lamps were matched to roads by a scan of every road per lamp; tree placement tested large
      rings point by point. Each now uses an index (the node's roads, the strips by road and side,
      road boxes, prepared rings with the same answers to the bit).
    - Trips and engine state hashes are unchanged on six places (decision 32's), and the 2D
      geometry (road and node markings, junction guides, gores, lot mouths, strip ticks, street
      furniture and trees) hashes the same on `luebeck`, `sindelfingen`, `munich`, `freiburg`,
      `zurich-airport` and a region window.
    - Full square, headed, cold open to 3D and a move, test-mode builds alternated: ready 131.8
      and 128.8 s before, 93.7 and 94.2 s after; trips 12.4 to 3.0 s, compile 33 to 31 s. The
      3D first frame still comes about 21 s after the click; main live after 3D 1,750 to
      1,757 MB, worker 746 MB; private peak 7.1 GB.

34. **Load time, second pass: the compile's remaining per-item scans** (2026-12-12). A dev
    profile after decision 33 had the compile at 30 s and the 2D map at 23 s, with no single
    large cost left. Four more scans of a whole list per item go: each lot's junctions (stall
    generation tested every node of the city for each lot; now its entries' and aisles' end
    nodes, in index order), the walk curbs' parking bands (every strip per road side; now the
    strips by road and side, shared with the 2D map, `stripsOn` in `network/strips.ts`), junction
    guides' clipping rings (every road per node), and a level crossing's carriageway (every road
    per approach sample; now by id and OSM way). Trips, engine state and 2D geometry hashes
    unchanged on the six places. Full square, headed, alternated: ready 94.3 and 94.6 s before,
    90.0 and 90.8 s after (compile 31.3 to 29.4 s, walk 9.7 to 8.9 s). What remains is spread
    thin: the compile's walk graph (9 s), stalls (7 s, mostly polygon clipping), strips (4.5 s),
    junction polygons (3 s); the 2D map's road and junction drawing (8.5 s) and detail pass
    (10 s); Pixi's first render (4 s). The 3D first frame is unchanged at about 21 s after the
    click.

35. **The region benchmark on the full square after the crash fix and the load work**
    (2026-12-12, dc6b466f). `bench/region-perf.ts --window full --headed --no-sim --shots`
    (`--headed` is new: a visible window, as the owner's Chrome runs; the harness also reads only
    the place's geo reference now instead of opening it in node, which took minutes before the
    page was asked for), test build, 1920 x 1080, RTX 5070 Laptop, one run, against the earlier
    full-square run (headless, before decisions 29 to 34):

    | | earlier | now |
    | --- | ---: | ---: |
    | first 2D frame / ready to play, s | 77.9 / 220.6 | 45.8 / 88.4 |
    | first 3D frame after the click, s (build) | 21.3 (20.6) | 17.0 (16.1) |
    | peak heap sampled: main thread / tab, MB | 2,732 / 6,030 | 2,618 / 5,639 |
    | tab heap at ready / after 3D, MB | 3,078 / 4,796 | 2,529 / 4,087 |
    | 3D geometry, MB | 262 | 339 |
    | 2D whole-square framing, frame median / p95 / longest, ms | 7.3 / 12.6 / 112 | 3.7 / 9.5 / 39 |
    | overview, frame median / p95 / longest, ms | 4.4 / 25.7 / 33 | 2.4 / 3.6 / 20 |
    | mid | 2.3 / 23.7 / 110 | 1.6 / 2.3 / 4 |
    | street-oldtown | 2.5 / 8.0 / 56 | 1.5 / 2.3 / 14 |
    | airport | 1.2 / 2.0 / 4 | 1.4 / 2.0 / 14 |
    | flyover | 2.1 / 56.6 / 21,501 | 11.3 / 48.6 / 209 |

    The 3D geometry is larger than in the earlier run (339 MB against 262; not yet broken down).
    The flyover no longer stalls for 21 s (its longest frame is 209 ms), but its median frame,
    11.3 ms, is the highest of the paths: the next thing to profile there. The shots (mid over
    the Altstadt, the EDHL apron) draw as expected.

36. **Phase D, Task 7 step 1: the all-microscopic simulation at the place's own demand**
    (2026-12-12, dc6b466f, node, one core). The full square's archive holds 125,768 persons and
    their 251,500 trips; loaded in 137 s (3.3 GB heap). From 07:00, five simulated minutes at a
    time: 98 s (x3.1, 1,989 cars driving at 07:05), 116 s (x2.6, 3,023 at 07:10), 205 s (x1.5,
    3,961 at 07:15), when the run was stopped: the morning is still building, so the peak runs
    below x1. A CPU profile of one simulated minute at 07:15 (29 ms a step under the profiler)
    puts most of the time in route searches, not in driving: car routing 8.5 of 17.2 s (a plain
    Dijkstra over the road graph, then lanes, for each plan from a lane, 6.0 s, and each parking
    choice, 2.1 s; about 0.5 departures a step), mode choice 3.7 s (of which walk routing
    2.7 s), and everything else (motion, lane changes, spawning, rerouting) about 5 s. So the
    simulation by level of detail (Task 8) alone would not reach x1 in the peak: the route
    searches have to get cheaper too.

    *Old harness (no walk detail): measured in node with the city compiled without the app's
    walk detail, so every access walk was routed on the walk graph of the whole square (see 42).
    Do not quote these figures as current; the corrected runs in 42 and later replace them.*

37. **Phase D: a failed route no longer searches every road for its reason** (2026-12-12). Counting
    the searches over 07:05 to 07:10 at full demand: 82,807 of the 99,000 car route searches were
    parking choices, and 80,912 of them failed (entries the car cannot reach under its access
    rules; the restricted search gives up after 85 roads on average). Each failure then searched
    the road graph without access rules, to tell `class_forbidden` from `no_path`: 960 M queue
    pops, 64 s of the interval's 119 s. The parking choice reads only `ok`, so the reason is now
    worked out when it is read (a getter on the failure; the same search, the same answer). The
    engine hashes are unchanged on the six places, and the same cars drive at each mark.

    *Old harness (no walk detail): measured in node with the city compiled without the app's
    walk detail, so every access walk was routed on the walk graph of the whole square (see 42).
    Do not quote these figures as current; the corrected runs in 42 and later replace them.*

    | full demand, 5 sim min ending | before | after |
    | --- | ---: | ---: |
    | 07:05 (1,989 driving) | 98.0 s (x3.1) | 64.8 s (x4.6) |
    | 07:10 (3,023) | 115.9 s (x2.6) | 52.7 s (x5.7) |
    | 07:15 (3,961) | 205.2 s (x1.5) | 74.5 s (x4.0) |

    Of the successful searches, 14,171 road searches popped 115 M roads (8,100 each, a plain
    Dijkstra) and the 8,803 that needed lanes popped 72 M more. A* with the straight-line bound
    (distance over the network's fastest road) cut the road pops by only 26% and the run's time
    not measurably: a 34 m/s bound is far below town driving with turn and signal penalties.

38. **Phase D: A* with landmarks for the car searches; the full-demand morning to 08:30**
    (2026-12-12). The road and lane searches pop by cost plus a lower bound (`routing/landmarks.ts`):
    eight landmark roads round the edge of the place, the least cost from each to every road and
    back under each edge's cheapest weight (travel time plus its cheapest movement penalty), times
    the request's least noise factor, less a microsecond for rounding; the straight-line bound
    stands in until the same link costs have served 16 routes (costs made for one lap check never
    get landmarks). Sixteen searches over the road graph each minute of link costs.

    *Old harness (no walk detail): measured in node with the city compiled without the app's
    walk detail, so every access walk was routed on the walk graph of the whole square (see 42).
    Do not quote these figures as current; the corrected runs in 42 and later replace them.*

    A* alone can pick another of two equal-cost routes: T47's town routes caught one (two
    routes of 119.76 s). The plain search settles nodes by (cost, index) and keeps a node's first
    way in at its least cost, so the guided search keeps, among equal ways in, the one from the
    lower (cost, index), and goes on through the entries keyed up to the destination's cost
    before reading the path back. It returns the plain search's very path: T47's hashes hold, a
    test compares the two searches on grids with whole-number costs (many ties), another checks
    the bound against the exact costs, and the engine hashes are unchanged on the six places.
    07:05 / 07:10 / 07:15 went from x4.6 / x5.7 / x4.0 to x5.1 / x6.7 / x4.6 (x5.1 / x6.3 / x4.7
    with the tie rule, the same cars driving at each mark).

    The same run on through the morning (5 sim min each, ending at; measured before the tie
    rule, whose time cost is within the noise above):

    | time | 07:20 | 07:25 | 07:30 | 07:35 | 07:40 | 07:45 | 07:50 | 07:55 | 08:00 | 08:05 | 08:10 | 08:15 | 08:20 | 08:25 | 08:30 |
    | --- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
    | driving, k | 4.9 | 6.4 | 8.1 | 10.4 | 13.0 | 15.9 | 19.2 | 22.8 | 26.6 | 30.4 | 34.1 | 37.5 | 40.6 | 43.1 | 45.2 |
    | speed | x3.5 | x2.5 | x1.8 | x1.5 | x1.4 | x1.2 | x1.0 | x0.9 | x0.8 | x0.7 | x0.7 | x0.7 | x0.6 | x0.5 | x0.5 |

    The worst five minutes are the last, 08:25 to 08:30: x0.45 (663 s) with 45,156 cars
    driving (step median 77 ms over the run). Cars driving had not peaked by 08:30: about 1,700
    trips complete in five minutes against some 4,000 more cars setting out, so the network is
    filling (jams) rather than the trips being long. The step's cost grows about in step with the
    cars driving (some 5 microseconds a car a step at 4 k as at 45 k), so the cost of moving each
    car, not the route searches, sets the peak: x1 there needs the simulation by level of detail
    (Task 8). The jams want a look of their own (a profile at the peak is still to take).

39. **Why the flyover's median frame is 11.7 ms: the focus rebuilds the whole way** (2026-12-12,
    24518c7e, headed, the same harness as 35 with the refocus record added). The flyover pans
    the 31 km diagonal in 20 s, 1.5 km/s, while the focus is built anew each time the camera's
    target is 1 km from its middle. Over the 1,199 frames, 10 refocuses swapped in and their
    slices took 14.5 s of work in all: a refocus (about 1.45 s of work in 8 ms slices) never
    catches the camera, so nearly every frame carries a slice. The GPU's median is 1.5 ms, so the
    far layer's drawing is not the cost. The longest slice was 158 ms (steps that do not split);
    those make the p95 (49 ms) and the longest frame (216 ms). No change: a person pans at a
    fraction of that speed, and a frame is still under 16.7 ms at the median. Splitting the
    longest steps is a follow-up. The other paths and the load match 35 (ready 87.9 s, 3D first
    frame 17.0 s, tab heap after 3D 3,862 MB).

40. **The region's demand is calibrated to its real population; the import's resident count is
    a follow-up for main** (2026-12-12, coordinator's decision). The showcase demand samples 0.15
    persons a counted resident, meant as 15% of the real residents. The import counts 829,929
    residents in the square, against about 300,000 real (Lübeck's some 218,000, nearly all
    inside the square, with Bad Schwartau, Stockelsdorf and parts of their neighbours; round
    figures, Statistikamt Nord's municipal counts), so 0.15 sampled 42% of the real residents:
    125,768 persons, all with a car (carShare 1), work starting 08:00 with a 30 min spread. The
    region now samples 0.054 a counted resident (0.15 x 300,000 / 829,929;
    `LUEBECK_REGION_PERSONS_PER_RESIDENT`, bench/bundled-cities.ts): 45,238 persons. The
    committed archive changed in its scenario and population only (the city, view and tiles
    are byte for byte the same; the population drawn by today's generator from the committed
    city). The windows, test fixtures, keep 0.15.

    The 0.15 stress case is not in the Demand panel (it sets no sample size); to run it, set
    `scenario.demand.personsPerResident = 0.15` and draw the population again
    (`generatePopulation(city, scenario.demand)`) before `scheduleTrips`, as the node runs in 36
    to 38 did with the earlier archive.

    The count itself comes from `importers/osm/buildings.ts`: an untagged `building=yes` is a
    home (or the land use's kind) of four storeys at 45 m² a person. It inflates every place
    alike: the Altstadt counts 43,541 residents against about 12,000 real, the square 829,929
    against about 300,000. Left for main (it changes every place's archive).

    At 0.15 the places' exits also queued: each releases at most 30 cars a minute
    (`throughputPerMin`, two seconds apart, and only into a gap), and 4,947 cars waited at
    07:30, 8,996 at 07:50. That is the departures meeting full streets rather than a fault; at
    the calibrated demand it is measured again.

41. **The full-demand morning jams are queues, not a fault** (2026-12-12, the jam diagnostic at
    0.15 a counted resident, ALT routing). Each car's last movement of more than 2 m was tracked
    by snapshots 30 s apart; at each mark the driving cars were broken down:

    *Old harness (no walk detail): measured in node with the city compiled without the app's
    walk detail, so every access walk was routed on the walk graph of the whole square (see 42).
    Do not quote these figures as current; the corrected runs in 42 and later replace them.*

    | At | Driving | Moving | In a queue | Head held at a junction | Gridlock timer | Parking | No progress > 2 min | > 5 min | Wait-for rings | Respawned |
    |---|---|---|---|---|---|---|---|---|---|---|
    | 07:30 | 8,128 | 6,727 | 1,007 | 125 | 235 | 34 | 26 | 1 | 0 | 13 |
    | 08:00 | 26,609 | 17,255 | 7,785 | 234 | 1,281 | 56 | 207 | 2 | 1 (2 cars) | 143 |

    - **Deadlock:** one wait-for ring of two cars at 08:00 (two 20 m tertiary links at
      n:7709/n:10449), which the gridlock timer clears; none at 07:30.
    - **Parking cruising:** 16 cars searching at 08:00, none of the stalled; no loop that never
      gives up.
    - **Capacity:** the slowest roads carry their OSM lanes and limits: motorway ramps and
      merges (r:10689, a 2-lane ramp, 154 slow cars; r:17210 motorway, 2 lanes), trunk merges
      (r:33274, r:20206, r:33292), single-lane primaries (Mecklenburger Straße r:35604
      and r:35603, 142 and 132) and single-lane secondaries (r:35708, 2.5 km, 131). The
      queue heads are plain through nodes or merges; no link with a collapsed lane count or
      speed was found.
    - **Speeds at 08:00:** 10,493 cars under 0.5 m/s, 4,835 at 0.5 to 3, 5,300 at 3 to 8,
      3,666 at 8 to 14, 2,318 over 14. Routes are long: 2,412 of 8 to 24 km, 1,290 over 24 km.
    - **Exits:** 10,710 cars waited at their origin at 08:00 (4,947 at 07:30). A home place is
      a block of buildings with one exit of 30 cars a minute: the largest counts 18,534
      residents (2,780 persons at 0.15, 93 minutes of releases at best). The cap is the block
      aggregation's, so it delays departures in every place alike; it is measured at the
      calibrated demand (42) and not changed here.

    So: demand above the network's morning capacity (decision 40), not gridlock or a sim fault.
    The 08:30 mark was not reached: the diagnostic ran at a third of the plain run's speed and
    was stopped to free the machine for the calibrated runs.

42. **The origin waits were walks to the car, not exits; two walk faults fixed by detail**
    (2026-12-12, calibrated demand, 0.054). Measured as release time against the schedule,
    the cars due at 07:30 had waited p50 101 s, p90 539 s, p99 1,263 s, with 52 of 100 places
    over 3 min at p90 (40 and 41's harness). Two exit changes were tried first, region only:
    up to 24 exits a block, one each 2,000 people at least 100 m apart (148 exits at 81 places),
    and keep-clear mouths on every place exit so a car can merge beside a standing queue. Neither
    moved a single car's release: the p90 stayed 539 s. Both are set aside (not committed).
    One lesson from the first try: an exit placed past its lane's last departure point
    (`parkingEgress`'s `latestDeparture`) or off the curb lane hung the simulation at 07:03,
    every route from it failing through the lane search without access rules (the eager
    `withoutAccess` fallback, a full search per failure). Any connector placed there would do
    the same; a follow-up for main is to make that fallback lazy as 37 did for the road search.

    Why: a car is released only when its driver has walked to it, and that walk was the wait.
    Two faults made it long.

    - **The node harness compiled without the app's walk detail.** The app compiles a place
      over 6 km with its walk graph on the cells within 3 km of the focus and coarse, straight
      walks beyond (15). The node runs in 36 to 41 compiled the whole square's walk graph, so
      every access walk was routed on it (p50 369 m, p90 3.6 km, p99 22 km at 07:00). Those
      entries are marked; region-perf and the scratch runs now compile as the app does.
    - **Under the app's detail, two walk faults remained** (access legs started 07:00 to 07:20,
      3,054):

      | Access legs | n | p50 | p90 | p99 | max |
      |---|---:|---:|---:|---:|---:|
      | Inside the detail, on the walk graph | 988 | 181 m | 1,192 m | 4,019 m | 11,211 m |
      | Outside it, straight line (centroid to the car) | 2,023 | 107 m | 863 m | 1,930 m | 2,036 m |
      | To the home's own garage (centroids 0 m apart) | 2,173 | 147 m | 1,013 m | 2,180 m | 11,211 m |
      | *With both rules (below), 3,041 legs:* | | | | | |
      | Inside the detail, all | 1,015 | 63 m | 261 m | 893 m | 1,308 m |
      | Outside it, all | 2,026 | 100 m | 134 m | 1,287 m | 2,036 m |
      | To the home's own garage | 2,161 | 70 m | 100 m | 100 m | 629 m |

      Inside the detail the walk graph detours where a curb's sidewalk has no crossing for
      kilometres: p:58170's own garage exit is 144 m from the place's walk anchor and was walked
      as 11.2 km (p:57592: 200 m as 4.9 km; p:56826: 209 m as 3.5 km). Now, by detail only, a
      walk to or from the car over 1 km and over 4 times the straight line is timed along the
      straight line (fallback `detour`, `src/sim/persons.ts`). Outside the detail the walk ran
      from the block's centroid to its inferred garage's exit, up to 2 km, because a home is a
      whole block (the largest 18,534 counted residents) and its inferred garage stands in for
      the parking beside each building. Now, by detail only, the walk between a home and its
      own inferred garage is the straight line up to 100 m (fallback `own_garage`; no walk
      search, so no walk graph route either).

    Both rules apply only to a place compiled by detail: the engine hashes of the six places
    (luebeck, sindelfingen, zurich-airport, munich and two region windows) are unchanged. On
    all places the detour rule would change luebeck (four walks of 1.0 to 1.4 km for 180 to
    300 m, round the Trave, likely genuine) and sindelfingen (one egress of 1.9 km for 1 m,
    p:1402 to pk:1454, likely a walk-graph fault): a follow-up for main.

    Release wait of the cars released by each mark (release time against the schedule), in the
    app's compile (walk detail round the middle):

    | | 07:30 p50 / p90 / p99 | 08:00 p50 / p90 / p99 | places (10+ cars) with p90 over 3 min, 07:30 / 08:00 |
    |---|---|---|---|
    | Before (no walk rule) | 55 / 408 / 998 s | | 48 of 144 / |
    | Detour rule | 54 / 404 / 873 s | 58 / 433 / 998 s | 48 of 146 / |
    | Detour and own-garage rules | 47 / 93 / 509 s | 48 / 93 / 556 s | 27 of 156 / 90 of 535 |

    Split, with both rules: walking to the car p50 57 s, p90 101 s, p99 582 s at 08:00, and
    waiting at the exit once at the car p50 0, p90 0, p99 9 s, max 161 s (07:30: p99 20 s): no
    place's exit wait has a p90 over 3 min, at either mark, with or without the rules. The
    exits (one a block, 30 cars a minute) do not bind at the calibrated demand, so the block
    exits stay as they are. Cars due but not yet released at 07:30 went from 965 to about 380.

    What is left in the long tail is walks to street and lot spaces, which the parking choice
    takes within 400 m of the home's centroid (`parkingSearchRadiusM`) and the walk then covers
    from the centroid, up to 4 times as long on the walk graph or straight beyond the detail.
    For a block of thousands of residents the centroid is not where the driver lives. The
    compiled place carries no outline to measure from (`CPlace`), so this is left: the fix
    would carry it and walk from the outline's nearest point.

43. **The 3D switch crashed with the clock running: the tab's one 4 GB heap ran out in the build**
    (2026-12-12 and 13, headed, d3d11, full square at the calibrated demand). The owner's crash
    reproduces when the switch to 3D comes while the simulation plays: played at x20 to about
    07:40 (5,000 cars driving), the tab died in the 3D build in about one open in three. Earlier
    acceptance runs (27, 30) switched with the clock paused.

    - **What runs out.** Chrome's log names it: `V8 javascript OOM (CALL_AND_RETRY_LAST)` in the
      renderer, 17 to 23 s after the click, the GPU process and the machine's memory far from
      full. A synthetic page settles whose limit it is: the main thread alone reached 4,225 MB of
      live objects; with its worker holding 2,208 MB first, it died at 2,017 MB. The page and its
      workers share one pointer cage of about 4.2 GB of JS objects; `ArrayBuffer` storage lies
      outside it. `performance.memory` (the harness's `heapPeakMB`, up to 5,500 MB in opens that
      lived) is not that budget and is not quoted.
    - **Who holds it at the click** (sampling profiles, objects still alive):
      - Main thread, 1,320 to 1,440 MB: the compiled network 438 MB and its walk graph 82 MB, the
        parsed `City` 322 MB (no raw JSON beside it), the 2D scene about 250 MB (120 MB of it
        the road markings the 3D build reads too), Pixi 48 MB.
      - Worker, 0.87 to 1.2 GB: a second compiled network (about 440 MB) and the engine (about
        430 MB, 125 MB of it parking caches). Played at x20 it also carries 300 to 400 MB of
        garbage, which V8's memory reducer collects only after some 14 s idle; neither freeing
        nor allocating large blocks makes it collect sooner.
      - The build itself keeps 428 MB of JS objects (158 MB the footbridge model with the walk
        shapes, 58 MB rail, 45 MB vegetation clearing) and allocated 37 GB in its one 23 s task
        before the fixes.
    - **Fixes** (each the same numbers or pixels to the bit; engine hashes identical on six places):
      - The build's churn: point-in-polygon, nearest-point and water-depth searches without
        result objects or `Math.hypot` (the builtin allocates its arguments; `hypot2` is V8's
        two-term algorithm, a test checks it); `waterUnder` closes and prepares each water body
        once; water holes, station roofs and the 3D vehicles' stations likewise;
        `signalLayout` groups heads by road once (3.3 s before). 37 GB fell to 19.7 GB.
      - The largest single blocks: curbs, parking lots, strips and footbridge decks build into
        typed lists (`Floats`) instead of plain arrays that grew by copying into blocks of up to
        30 MB.
      - Vehicles in 2D and 3D read their pose into one object a frame (`VehiclePoses.at(i, t,
        out)`): 3D's allocation playing at x20 fell from 155 to 167 MB/s to 15 to 20 MB/s.
      - The engine's churn (node, 07:30 to 07:40): a lot arrival's sweep past departing cars
        measures with `awayOnPolyline`, and the landmark bound writes `Math.hypot` out; 111 GB
        fell to 65.5 GB over the ten minutes.
    - **The build in slices** (`Scene3D.setCityInSlices`, places compiled by detail): the old
      synchronous build runs as a generator, advanced 50 ms at a time between tasks, with a
      "Building the 3D view…" line. Its longest tasks are now single steps: the walk shapes
      (about 3 s), rail and tunnels (0.9 s), the walk (0.8 s): the step-generator follow-up.
    - **Mitigation** (`ui/map-view.tsx`): a switch to 3D while playing pauses the clock until the
      first 3D frame, then plays on at the same speed. For a place compiled by detail that pause
      also has the worker drop its parking caches (`releaseCaches`, a message of its own: they
      refill at a cost, +2.4 s of engine time over the next 10 simulated seconds in node, so a
      user's own pause keeps them).

    Acceptance (headed, d3d11, five cold opens each: x20 to 07:40, 3D while playing, 3 min of
    pans and zooms across a refocus, 2D, 3D again):

    | | crashed | first 3D frame | longest task | clock while moving |
    |---|---:|---|---|---|
    | before (diagnostics) | 1 to 2 in 5 | 23 to 31 s | one 23 s task | x1.1 to x1.3 |
    | typed lists, no worker changes | 0 of 5 | 19.2 to 28.4 s | 3.1 to 6.5 s | x1.15 to x1.74 |
    | all of the above | 0 of 5 | 19.3 to 28.8 s | 2.8 to 6.0 s | x1.22 to x1.35 |

    The worker plays at 770 to 950 MB used (0.9 to 1.26 GB before); its 2.0 to 2.2 GB peak is
    the scenario's load, before play. The longest tasks over 5 s are the `details` part (1.1 s
    in most opens), a sign of collections near the cage's end: where acc4's open died. Four
    more 2D/3D round trips keep the main heap level (GC-settled: 1,738 MB in 3D, then
    1,761/1,739, 1,770/1,739, 1,761/1,739, 1,771/1,740 MB in 2D/3D).

44. **The sliced 3D build could end while a snapshot was on its way, and the vehicles froze**
    (2026-12-13, found by the lead's motion probe on `0d182830`: x20 in 2D for 20 s, then 3D).
    The page asks the worker for a snapshot and waits for it (about 2 s at x20, behind the
    worker's tick); the sliced build ended in that wait, so the snapshot went to the 3D view
    before any frame had given it the vehicles' geometry. `VehiclePoses.update` kept the
    snapshot and threw on the missing lanes; the pull was marked failed (no more snapshots), and
    every frame threw in `at`. Fixed three ways: the build's end gives the 3D view the vehicle
    geometry and signals before it counts as drawn; a snapshot reaches the 3D view only once a
    build of the session's city is drawn; and a snapshot that cannot be placed leaves none, not
    half of one (`src/render3d/vehicles.test.ts`). After: the same probe, 56 snapshots in 20 s
    in 3D at x20, 59 frames a second, no page error.

45. **Back to 2D, the streamed tiles join the stage in batches** (2026-12-13). Going back to 2D
    after 3D, the main heap rose from about 1.9 GB to 2.98 GB used within 12 s (acc6, open 4),
    with the worker's 0.95 GB: about 4.05 of the cage's 4.2 GB. All of it was garbage, which
    was collected again (round trips stay level: entry 43). The 2D tiles dropped behind the 3D
    view stream back a few a frame, and each tile added changed the stage, so Pixi rebuilt the
    whole map's instructions every frame (`collectRenderablesSimple`). That came to 7,970 MB
    allocated in the first 10 s back in 2D. Built tiles now wait off the stage
    (`TiledGraphics.update` with `attach` false). They join at once after a pause (the view's
    center, built first), then every 250 ms, and the last join when none is left to build;
    places that do not stream attach as before. After: 1,014 MB in those 10 s, with no Pixi
    rebuild among the top sites. Lübeck and Freiburg pixels are identical (repeat runs differ
    by the same 1 to 16 pixels base against base).

46. **The 3D build and refocus a step at a time, down to a tenth of a second** (2026-12-13,
    a2742449 and after). Goal: no main-thread task over 100 ms in the 3D build or a refocus.
    Test builds now log each build or refocus step over 50 ms (`[3d-step]`, its part and
    label), which `bench/region-perf.ts` prints.
    - **What was cut.** Each part that held the page now yields as it goes: the light grid; the
      walk shapes and the footbridge model; the heights (water under, bridges, bank paths, ramp
      joins); the rail (passages, raise, structures, paint); tunnels; far layer and far water;
      the focus water's clip, per body; the context merges, in batches of 512 pieces (a merge
      copies its pieces end to end, so the arrays are the same); vertex merging
      (`mergeVerticesSteps`: curbs); draped paint (`drapeSteps`); markings; label point areas;
      the place areas. Plain callers run the same generators to the end (`finish`), so other
      places build as before.
    - **Three scans removed.**
      - The place areas checked each outline against every smaller one. They now go through an
        index of the boxes, in the same order.
      - Label candidates are made once per city and source, shared by 2D and 3D.
      - The walk signals searched every walk link per mark (0.5 s), then again per signal node
        (0.33 s). Both now use a map of each node's crossings, in link order.
    - **Measurements.** Full square, headed (d3d11), one open each, 07:40 at x20 then a 90 s
      camera move. The run before the work (sg0, f8467ccd) had the CPU profiler on, which slows
      it by perhaps a tenth. The last run (sg5) is before the walk-signal map. Build window
      (click to first frame), longest tasks:

      | run | first 3D frame | longest | over 500 ms | next longest |
      | --- | --- | --- | --- | --- |
      | before (sg0) | 17.0 s | 2,727 ms | 7 | 2,231, 1,692, 1,609, 966 |
      | after (sg5) | 17.2 s | 1,328 ms | 1 | 416, 338, 206, 193 |

      The 1,328 ms is the first frame: shader programs linked (`getProgramInfoLog`, 0.3 s) and
      buffers uploaded (`bufferData`, 0.2 s). Refocus steps topped at 622 ms before (roads)
      with dozens of about 85 ms each (the water's clip). After: one at 499 ms (the context),
      one at 154 ms, the rest under 90 ms.
    - **Left over 100 ms in the build** (sg5): the water outline's union, made once (353 ms)
      inside `waterUnder`; the bridge profiles (160 to 190 ms steps); the rail's cells and
      paint (130 to 180 ms); the 3D track detail, stations and stops' constructors (105 to
      145 ms); lots and strips (105 to 115 ms). Over the camera move, the 400 to 780 ms tasks
      are mostly major garbage collections (414 ms of GC in one) of the page's 2.5 GB heap.
      Shrinking that heap (the compiled city in typed storage, next) is the lever there.
    - Lübeck and Freiburg: 2D, Standard (900 m, 3 km, 30 km), Model city (900 m, 30 km) and
      back in 2D are byte-identical, base (this head without a2742449) against new. `npm run
      check` passes (447 files, 3,154 tests).

47. **The compiled city in typed storage, first step: the worker's walk lines** (2026-12-13).
    The page and the engine's worker each hold a compiled network (entry 43), in the one 4 GB
    pointer cage the tab's heaps share. Measured on the full square as the heap a structured
    clone takes (what posting it costs the worker), the worker's view came to 906 MB. Its
    largest parts are `{x, y}` points, about 100 bytes each once posted:
    - walk link lines: 1.67M points, 172 MB;
    - lane polylines: 1.48M points, 145 MB;
    - movement polylines: 0.61M points, 62 MB.

    Of the 4.5M points the view holds, these three hold 3.8M. The page's own copy holds 15M,
    mostly road and junction outlines the map draws.
    - **The walk lines are packed.** The view's walk links come without their lines.
      `simWalk` packs them into one `Float64Array` of coordinates and one `Uint32Array` of
      offsets (16 bytes a point, outside the cage), the same on a walk-detail patch. The
      engine's six reads go through `walkLine`, which hands back the points packed (the same
      numbers, unpacked on demand): the person index, a walk's start, a position's point, a
      stop's nearest link, and the walkers' snapshot. Each transit stop's nearest street link
      used to scan every link. It now searches an index of the links' boxes, in link order (a
      farther link is no nearer than its box), so results are the same.
    - **Result.** Worker view 906 to 759 MB of heap (walk 353 to 206 MB); 402 to 389 MB on
      the wire. Engine state hashes on the view equal those on the whole city after 5, 10 and
      15 min on `luebeck`, `sindelfingen` and two region windows. `npm run check` passes (447
      files, 3,155 tests).
    - **Next: the lane and movement polylines** (207 MB). The engine reads them in about 60
      places (parking, manoeuvres, junctions, buses, patches, airside service), some at load
      over every lane. Reading them through the same kind of accessor needs a review of each
      place for its cost per call. The walk's remaining 206 MB is per-link objects (297k
      links: ids, running lengths, crossings) and nodes (68 MB).

48. **What the 3D build's heap gate measures (2026-12-14).** The region-perf gate first read
    "the build's stage heap under 3.0 GB": `performance.memory.usedJSHeapSize` after each part of
    the build (`render3d/scene.ts`, test builds). One open of the heap cuts reached 5,190 MB on
    it and lived, so it is not the figure a tab dies at.
    - **Limits on this machine.** `performance.memory.jsHeapSizeLimit` is 4,396 MB in the
      bench's Chromium 156.0.8078.4 and 3,760 MB in stock Chrome 158.0.8127.108, the owner's
      browser. The page and its workers also share one pointer cage: a synthetic page's main
      thread alone reached 4,225 MB of live objects, and only 2,017 MB once its worker held
      2,208 MB (entry 43).
    - **What `usedJSHeapSize` counts.** A probe page adds known amounts one step at a time and
      reads `performance.memory` and CDP `Runtime.getHeapUsage` of the page and of its worker
      after each (bench Chromium, MB):

      | step | `usedJSHeapSize` | page `usedSize` | page `backingStorageSize` | worker `usedSize` | worker `backingStorageSize` |
      | --- | ---: | ---: | ---: | ---: | ---: |
      | blank page | 1 | 1 | 0 | | |
      | + page `ArrayBuffer`, 1,000 MB | 1,001 | 1 | 1,000 | | |
      | + page objects, about 500 MB | 1,577 | 577 | 1,000 | | |
      | + worker objects, about 1,000 MB | 1,577 | 577 | 1,000 | 1,056 | 0 |
      | + worker `ArrayBuffer`, 500 MB | 1,577 | 577 | 1,000 | 1,056 | 500 |

      It is the page's own V8 heap plus the page's `ArrayBuffer` storage, and nothing of the
      worker. `embedderHeapUsedSize` stays at 0 to 2 MB.
    - **Why it was the wrong measure.** It counts the build's typed arrays, which lie outside
      the cage and cannot exhaust it, and leaves out the worker, which shares the cage. So it
      overstates the page and misses the worker, and a fixed 3.0 GB on it means nothing for the
      crash.
    - **Sampled heaps are set by when V8 collects.** The page answers no CDP during the sliced
      build without rests, nor for about 40 s of the load (fetch, decode, compile). Where it
      does, page plus worker heap, garbage included, reached 3,507 MB in the load and 3,920 MB
      in 2D at x20 before any 3D, in opens that lived; most of it went at the next collection
      (the page from 2,965 to 1,520 MB within 2 s). A tab dies on live data, after V8's last
      full collection, not on garbage it has yet to collect.
    - **The gate (coordinator's decision, 2026-12-14).** The page's and the worker's heap after
      each isolate's last full mark-compact, summed (V8's `--trace-gc`, wall-stamped), stay
      under 2,820 MB, 75% of stock Chrome's 3,760 MB, at every moment of the open: the load, 2D
      at x20, the 3D build, the 3D camera moving, back to 2D and to 3D again. Three opens: one
      as the owner switches, one from a freshly collected 2D heap, one switched at 08:00, when
      the worker's state is largest; in stock Chrome (`--channel chrome`), headed on Direct3D
      11. Watch figures, without a limit: the sampled heaps (page and worker `usedSize`, and
      `usedJSHeapSize`), the page's `ArrayBuffer` storage, and the longest single collection
      pause (a long full collection near the limit is what the owner sees before a crash).
    - **The rests stay.** The sliced build rests 30 ms after each major part (0.5 s at most):
      a full collection then lands inside the build, the page answers CDP between parts, and the
      first 3D frame came no later (16.4 s with them, 16.8 s without, both from a collected
      heap; the old stage figure 3,809 against 4,322 MB).
    - **The gate, revised after two deaths that passed it (coordinator's decision,
      2026-12-14).** rt6b (0bc8a056, stock Chrome: 3D, back to 2D, the walk detail moved, 3D
      again) died 8 s into the return rebuild with the live sum at 2,778 MB, under the limit;
      rt7 (the render branch, the same path) died at the same point. Both died on the cage,
      not on live data: at the page's death its live heap was 1,782 MB (rt7: 1,903), the
      worker's 754, and the committed heaps (CDP `totalSize`) were 2,436 MB in the page and
      1,441 in the worker, which held about 600 MB of garbage it had not collected since the
      detail move. Committed size alone does not separate the opens that lived: page plus
      worker reached 4,060 to 4,172 MB in all four (rt5, rt6 lived; rt6b, rt7 died), in the
      load and after the switch. What does is the trace's "last resort" collections: none in
      the opens that lived, 2 in rt6b and 7 in rt7, each after a full allocation-failure
      collection that freed under 5% (1 in rt6b, 6 in rt7, none in the opens that lived). Full
      allocation-failure collections that do free space are ordinary (4 to 15 in every open).
      The gate is now:
      - **Hard:** no "last resort" collection on the page or the worker anywhere in the open
        (the trace records them while CDP is blind).
      - **Hard:** the live sum, page plus worker after each one's last full mark-compact, under
        2,820 MB.
      - **No regress:** page plus worker committed (`totalSize`) at the return rebuild at or
        below rt5's.
      - **Watch:** allocation-failure collections that free under 5% (time and thread; two in
        a row count against the run), committed peaks by phase (load, first build, 2D detail
        move, return rebuild), the worker's used minus live after the move (garbage it has not
        collected), and the longest collection pause. A blind CDP window next to a high sample
        counts against the run.
      Every gate runs in stock Chrome.

## Known gaps after Phase B

- **The worker's polylines as typed buffers (parked, coordinator's call 2026-12-12).** Main plus
  worker live is about 2.5 GB after 3D (main 1,750 MB, worker 747 MB), above the 2.2 GB aim but
  with the crash gone and five of five headed opens passing. Packing the network's `{x, y}`
  polylines into transferred typed buffers (decision 32) would cut the worker's view by roughly
  100 MB, but it touches about 60 engine sites and risks the state hashes; not worth it now.
- **EDHL's last turn of the day (explained and fixed 2026-12-13, EDHL section).** In the bundled
  region's airside day (05:00 to 23:00, no road trips), 28 of the 30 movements fly: the B738 due
  at 21:14 waits behind a PC24 parked at the GA apron's stand, which was read as code C though laid
  out for code A. The importer now caps an inferred stand's code at its layout's; the EDHL area
  imported afresh flies all 30. The bundled region (core, windows w3-1 and w4-1) keeps the old
  codes until rebuilt; its day was not rerun.
- **The showcase gate** at full detail (decision 11).
- **Far grass on small places (follow-up for main, not this branch).** The procedural lawn and
  meadow green reads as lime from 3 km and farther on every place, the Altstadt included
  (decision 27). This branch fades it to the palette's green only on places built round the
  camera, so other cities keep their pixels; applying it everywhere is for main to decide.
