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

## Results

(To be filled in as the work goes.)
