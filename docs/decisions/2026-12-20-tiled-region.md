# Tiled region: a test version of the Lübeck region that loads by tile

Status: test version, local branch `claude/tiled-region` (from `claude/traffic-cells-demo` at
138be2db). Nothing pushed or merged; nothing in the app changes unless the page is opened with
`?tiled`.

## Why

The owner (2026-12-20): can the 3D geometry and the traffic be loaded by tile, so that nothing is
loaded up front, with the tiles on a host? Build a test version for the Lübeck region to see
whether it is feasible, working without the owner (no decisions or review on the way).

Owner's answers before the start:

- Prove the traffic first (a small core, cell detail on demand), then 3D by tile.
- Host: a local static folder, served as a CDN would serve it. Nothing public.
- View only: editing stays on the app's own path.
- Feasibility is judged by: traffic moving in under 15 s from opening; the first 3D frame sooner
  (no hard limit); a lower peak memory; the tiled traffic *similar* to today's (it need not be
  identical to the run that loads everything), but *identical* within the tiled version whatever
  tiles load and whatever the camera does; the six hash places unchanged.

## Today (measured 2026-12-20, see Results)

The region opens from `fixtures/projects/luebeck-region/`: a 24.7 MB gzipped core (124.5 MB of
JSON), 121 context tiles of 2 km (27 MB) and a cell index (1 MB). The page parses the core,
compiles it (lanes, junctions, walk graph: about 1.9 GB in node), generates the population and
schedules trips, then posts the compiled city to the sim worker. The engine allocates for every
lane and movement and runs signals, walkers, parking, rail and aircraft over the whole region.
The 2D map draws by 2 km tile, the 3D view by 500 m tile near the camera, but both from the
whole compiled city in memory.

## The design

The traffic of the demo camera (`?cells&demo=camera`, `CellParams.allCoarse`) is already a cell
model over roads: it needs no lanes. The camera never changes it, and puppets only read it. So
the cut is:

1. **Core package** (loaded first, small): per road its from and to node, length, free-flow time,
   lane count, class and cell; per node its control; the cells' tiers, storage and calibration (g,
   discharge); the trips (departure time and route as road ids). Built offline from the region
   project with the app's own compile, demand and router.
2. **Map tiles** (2 km, by camera): road centrelines, for the 2D network map.
3. **Cell detail packages** (one per cell, on activation): lanes (polyline, length, stop line,
   road), the movements between them, and the signal plans of the cell's nodes. Only for display:
   the puppets of an activated cell.
4. **3D tiles** (500 m, nearest the camera first): geometry for the 3D view (second phase).

A new **core runner** runs the cell model (`createCellModel`, unchanged) from the core alone, in a
worker: departures into the cell of a trip's first road, records through cells by route, exit
FIFOs, arrivals. It never reads a tile, so the traffic is identical whatever loads (a test runs
it with different load orders and camera paths). It is not today's engine: a trip's first and last
road, the corridor roads and the airside are inside the cell model or at free flow here, not in
lanes; walkers, parking, rail, buses and aircraft are out of the test version. Its traffic is
compared with today's all-coarse run (trips done, travel times, records per cell), not matched.

A new **tiled page** (`?city=luebeck-region&tiled`) opens without the project: it loads the core,
starts the runner, draws the network from map tiles coloured by cell, the coarse cars as dots,
the demo camera (its activation and puppets reused) and, for activated cells, puppets placed on
the lanes of their detail packages.

The tiles are built by a bench script into `dist-tiles/luebeck-region/` (ignored by git, like the
builds) and served by a static server on their own port: a CDN in miniature.

## Decisions taken alone (the standing plan's rule: the safer, reversible option, recorded)

- D1. A separate page and runner, not a change to the app's loader or engine: nothing in the app
  changes unless `?tiled` is given, and today's results stay bit-identical.
- D2. The trips and their routes are worked out offline (once, with today's router) and shipped in
  the core. No rerouting in the test version.
- D3. Generated tile data is not committed (it is large and built from the region project); the
  build script is.
- D4. The tiled traffic need only be similar to today's (owner's answer); the gaps listed above
  (first and last roads, corridors, airside, other modes) are recorded, not closed.
- D5. The builder compiles the region whole in node (`compileOpened`, as the benches do), not by
  cell plan as the page does: the compile by cell deep-equals the whole compile (note 2026-12-17,
  section 13). Everything else is the page's path for `?cells&demo=camera`: `withAirportDay`, the
  opening walk detail, `createEditor`, the population and trips from the opening scenario, the
  scenario on `farField: 'cells'` with `allCoarse`, the place's `cells-calibration.json`, the
  engine on `simView`.
- D6. The routes are taken from a run of today's engine (that demo camera run), each as its trip
  departs: the route the engine's router gave it then, with the run's costs and the car's own
  noise, before any reroute. Routing afresh offline would need what only the run has (the origin
  connector and lot, the parking choice, each car's seed and speed factor). The run goes from the
  scenario's start to `--until` (10:00 by default): a trip that departs later is not in the core,
  so the tiled traffic thins out after 10:00. Trips that walk, fail or never leave are not in it
  either. A trip is looked at every simulated second from its scheduled departure.
- D7. In the runner a trip departs when it left in that run (its outcome's `departedS`), not at its
  scheduled time: the waits at the origin (connector throughput, lots, spawn gaps) are the
  engine's, not the cells'. The schedule delay (note 2026-12-17, section 19) still counts from the
  scheduled departure, which the core keeps too.
- D8. A trip's first and last road, the corridor's roads and the roads by an airside (the engine's
  lanes and queues in an all-coarse run) go at free flow in the runner, the first from where the
  car started on it and the last to its destination connector (shares kept to 1/255). Keeping
  them out of the cell model keeps the cells' counts, and so their `g`, comparable with the
  engine's records (which count only between a trip's first and last road). A trip coming off a
  free-flow road into a cell waits at that road's end while the cell has no room (`accepts`), at
  most the gridlock time, as a queue's head does in the engine; a record leaving onto a free-flow
  road is never held. Junction groups' paths (lanes in the engine) are not singled out.
- D9. Map tiles carry each road's middle lane's polyline (the lane block's centre for an odd lane
  count, half a lane off for an even one), simplified to 1.5 m, in Float32; the cells' lanes and
  movements are simplified to 0.1 m. A tile's name is `<col>-<row>` from the grid's origin (the
  2 km multiple below the region's lowest x and y), in the manifest.
- D10. A cell's signal programs are those the run times: the compiled program, with a demand-split
  controller's greens as the engine split them (`signalTiming`). An actuated signal is flagged and
  stored with its fixed program as the fallback.
- D11. Times in the core are kept to the engine's step (0.1 s, Uint32), shares along a road to
  1/255, lengths in Float32; free-flow times, cell lane metres and the calibration in Float64, so
  the cell model runs on exactly the engine's numbers.

## Results

### Phase A: the core, the tiles and the core runner (2026-12-20)

What is there: `src/tiled/format.ts` (the file format), `src/tiled/core.ts` (the core package),
`src/tiled/build.ts` (the route capture, the core's input, the map tiles, the cells' detail),
`src/tiled/core-run.ts` (the core runner), `bench/tiles-build.ts`, `bench/tiled-compare.ts`,
`tests/tiled/tiled-core.test.ts` (the town). Nothing in `src/` outside `src/tiled/` changed.

**Format.** A magic word, a JSON header (format version 1, the file's kind and meta, each array's
name, type and length), then the arrays, little-endian, each at a multiple of 8 bytes, so the
reader takes them as views. Gzip level 9 on disk; the reader gunzips with
`DecompressionStream('gzip')`, in node and the browser alike.

**The build** (`bench/tiles-build.ts --until 10`, under the bench lock): 305 s in all: opening and
compiling the region 46 s, the engine's run from 07:00 to 10:00 257 s (x42), writing 1.5 s.
41,682 car trips taken (of 90,464 scheduled over the day: those after 10:00 are not run, D6), with
3,957,095 route roads (95 a trip).

| Kind | Files | gz MB | raw MB | Largest gz MB |
|---|---|---|---|---|
| core | 1 | 2.68 | 9.92 | 2.68 |
| map (2 km) | 135 | 0.99 | 1.34 | 0.05 |
| cells | 129 | 4.43 | 6.63 | 0.09 |
| total | 265 | 8.10 | 17.90 | |

The core is 64 gz bytes a trip, most of it the routes. The region's 551 signals are all actuated:
their cell packages carry the fixed program as the fallback (D10); none is demand-split.

**The comparison** (`bench/tiled-compare.ts`, 07:00 to 09:00, the core's trips, under the lock):

| | Engine (all coarse) | Core runner |
|---|---|---|
| Trips done 07:00-07:15 | 796 | 846 |
| 07:15-07:30 | 2,207 | 2,248 |
| 07:30-07:45 | 3,606 | 3,685 |
| 07:45-08:00 | 4,978 | 5,158 |
| 08:00-08:15 | 6,000 | 6,185 |
| 08:15-08:30 | 6,612 | 7,155 |
| 08:30-08:45 | 6,744 | 6,973 |
| 08:45-09:00 | 5,781 | 5,389 |
| Done by 09:00 | 36,724 | 37,639 (+2.5 %) |
| Travel time, mean | 1,123 s | 1,049 s (-6.6 %) |
| Travel time, p90 | 1,970 s | 1,827 s (-7.3 %) |
| Records in cells at 08:00 | 6,869 | 6,935 |

Trip by trip (36,704 done in both), the runner is 85.8 s faster on the mean (mean absolute
difference 92.4 s): nearly every trip a little faster, as the corridor's queues, the first and last
roads in the lanes and the junction groups cost the engine time the runner does not have (D8).
Records per cell at 08:00: correlation 0.996, mean absolute difference 3.2 records (53.2 a cell on
the mean).

**The runner.** Decoding core.bin.gz (gunzip by `DecompressionStream` and the route varints): 95 ms,
25 MB of heap after; constructing the runner 8 ms. Running: 0.066 ms a simulated second (x15,229:
two hours in 0.5 s), peak heap 42 MB, peak RSS of its process 190 MB. The engine on the same run:
30.0 ms a simulated second (x33), heap 2,924 MB, peak RSS 4,288 MB. The runner's hashes at every
quarter hour are the same from run to run; on the town, decoding map and cell tiles in two orders
between steps, and reading the records, changes no hash (the test).

**Checks.** The six hash places as before, all 18 hashes (luebeck 3268268084 3127079114 2520027330,
112 completed ... munich 1147492675 1268507508 4002456265, 133). Typecheck and lint pass; the format
check passes but for `bench/tiled-load.mjs`, uncommitted and not this phase's; the unit tests pass
but for the two known failures in `tests/sim/T523-anticipation.test.ts` (grid5x5 and town); the
production build (`vite build --outDir dist-production/tiled-a`) passes.

**Left open.** Trips departing after the build's `--until` are not in the core (D6; the build's run
went at x42 to 10:00, and a run to midnight was not tried). The
runner's corridor has no capacity, the part of its 7 % lead that the engine's queues would take.
The core's routes are fixed: no reroute.
