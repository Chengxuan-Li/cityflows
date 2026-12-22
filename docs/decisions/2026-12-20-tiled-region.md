# Tiled region: a test version of the Lübeck region that loads by tile

Status: test version done (phases A, B, C1, C2), local branch `claude/tiled-region` (from
`claude/traffic-cells-demo` at 138be2db). Nothing pushed or merged; nothing in the app changes
unless the page is opened with `?tiled`. Feasible: see the next section.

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

## Feasibility: what the test shows (2026-12-20)

Feasible. Measured headless (bench/tiled-load.mjs, the whole browser's process tree), against
today's app on the same machine; the lead repeated the tiled runs at the end:

| | Today's app | Tiled page |
|---|---|---|
| Traffic moving (2D, demo camera, from 7:50) | 125.5 s | 1.0 to 1.1 s |
| First 2D frame | 34.9 s | 0.15 to 0.25 s |
| First 3D frame | 44.8 s | 0.41 to 0.44 s |
| Peak memory, 2D | 7.7 GB | 447 to 457 MB |
| Peak memory, 3D | 7.6 GB | 682 to 748 MB at opening; about 1.0 GB after 100 s of touring (geometry capped at 150 MB) |
| Page JS heap | 1.9 GB (2D), 3.3 GB (3D) | 10 to 13 MB (the traffic worker's heap is not read this way; its runner peaks near 42 MB in node) |
| Download to start moving | 24.7 MB core + project tiles | 2.7 MB core + about 0.2 MB of map tiles; 3D adds about 10 MB near the camera |
| Traffic | the engine, every mode | the cells only: trips done +2.5 % by 09:00, mean travel 1,049 s against 1,123 s, records per cell correlate 0.996 |
| Same traffic whatever loads or is viewed | | yes: hash 2963367943 at 08:05 in pages with different cameras, load orders and 2D or 3D, equal to a node run |

The whole region on the host: core 2.7 MB, 135 map tiles 1.0 MB, 129 cell packages 4.4 MB, 1,354
near 3D tiles 81 MB, 139 far tiles 14 MB (gzipped; about 103 MB in all). A session loads what its
views reach: 10 to 35 MB in the runs above. The six hash places are unchanged.

Per part:

- Traffic from a small core: go. The core runner is the cell model alone, about 450 times cheaper
  than the engine for the same run. Its gaps are the test's own choices (D5 to D11): routes and
  departures are taken from one run of today's engine (so building the core still needs the whole
  city once, offline, about 5 minutes and 4 GB); no rerouting; a trip's first and last road, the
  corridor and the airside at free flow; trips only to 10:00; no walkers, parking, rail, buses or
  aircraft.
- 2D map and detail by tile: go. Map tiles by view and cell packages by activation, cached; the
  demo camera, its activation and the puppets work as in the app's cells map.
- 3D by tile: go for roads, markings and buildings (near) and the far layer; the rest of the app's
  3D (ground and land cover, water, trees, furniture, walks, rail and stations, labels, signs,
  piers, terrain, night) is not in the tiles yet. Frame times were measured under software
  rendering only (67 to 417 ms); a real GPU was not measured.
- Static host: go. A plain folder behind a small static server (loopback only), files named by
  place and tile, cached; a CDN would serve the same files.

Open, for the owner (not done; each needs a decision):

1. Whether to take this further into the app: merging, and which parts (the core runner beside or
   instead of the engine's far field).
2. Editing over tiles (a contract change in `src/schema` and `docs/architecture.md`).
3. Routing at run time (reroutes, edits) against routes built offline.
4. The other modes (walkers, parking, rail, buses, aircraft) by tile.
5. The 3D kinds still missing, and terrain.
6. Hosting in public: the OSM ODbL terms for tiles built from OpenStreetMap, and publishing the
   region work that has never been pushed.
7. The 2D map's freeze near 0.22 px/m in the app (traffic cells note, section 20), still not found.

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
- D12. The page's switch is in `src/site/entry.ts`, not `src/main.tsx`: the entry already picks the
  front page or the app by a dynamic import, so `?tiled` imports `src/tiled/page.tsx` there and the
  app's bundle is never fetched (main.tsx's static imports would load it all). Without `tiled` the
  line that imports `../main` is as it was.
- D13. The cells' hulls (the convex hull of each cell's nodes, `convexHull`, Float32) are in the
  core, format version 2, so activation needs no tile; the tiles were rebuilt (the same 41,682
  trips; the core 2.69 MB gz). The runner's records also give each record's next road (no rebuild).
- D14. The worker takes from the page the tile host and the opening time (once), then only play,
  pause, the speed, a time to pause at and hash requests. It steps whole core steps owed by speed
  times wall time, so the state at a simulated time does not depend on the speed or on when the
  snapshots are read (`records()` is read only; phase A's test).
- D15. A puppet's lane: of the package's movements from its road onto its next road (by from-lane
  index), the one at its id modulo their count; with none, a lane of its road the same way. Its
  free place is its share of the road times that lane and movement's length; a record waiting at
  its exit stands at its lane's end; the stop line holds it while its movement's signal (the
  package's fixed program, D10) is not green or while it waits. Every puppet is 4.5 m long (the core
  has no vehicle profiles). Display only, as the app's.
- D16. The 2D view is a Canvas 2D: the network is drawn into an offscreen canvas twice the view's
  size, again when the view has stood still 150 ms or a tile came or went, or when the view leaves
  the cached area or its scale changes 1.5 times; a moving view (a glide, a drag) draws that canvas
  moved and scaled, one `drawImage` a frame. Roads as the cells map draws them (cell colour 2.5 px,
  corridor grey 1 px); records as dots by punctuality band, rimmed in a cell; puppets as diamonds
  (oriented bodies from 3 px/m), a red rim when held; activated cells' lanes 0.75 px.
- D17. Map tiles: the view's own and 400 m round it, nearest first, four in flight, at most 48 kept
  (the view's own always kept, so a view over the whole region keeps all 135). Cell packages: the
  activated cells', three in flight, at most 24 kept.
- D18. The demo camera's control on the tiled page is `src/tiled/demo.ts`, a copy of
  `src/ui/demo-camera-control.ts` with the core's hulls in place of the compiled city's (that file
  reads the compiled city and the cells map's held layout); the pure parts (`demo-camera.ts`) and
  the follow glide's rule (0.35 px/m floor, 0.6 s, the middle half and 1.6 times) are the same. The
  app's files are not changed.
- D19. The tile host (`bench/tiles-serve.mjs`) serves the `.gz` files as `application/gzip` without
  `Content-Encoding` (the page gunzips them, as a CDN serving files as they are), the manifest
  `no-cache` and the tiles an hour's `max-age`, CORS for any origin; on 127.0.0.1 only, 400 for a
  path that does not decode, 403 for one that leaves its folder (the lead, after a security review).
- D20. Marks: `cityflows:first-frame` on the first frame that draws a loaded map tile,
  `cityflows:opened` at the first snapshot later than the first (the traffic moving).
- D21. C1: The 3D tiles are the app's own tile build (`buildGeometrySteps` with `tileFocus`, a
  tile's build, the light palette, no context ground), on a grid of 500 m laid from the 2 km multiple
  below the lowest x and z of the region's road surfaces, nodes and context features ((-12000,
  -12000), 47 by 46 tiles). A thing is the tile's whose box's middle lies in it (`ownsBox`); the grid
  covers every thing, so no rim pieces are needed. The heights are made once (`cityHeights` on the
  painted city). The region has no terrain: the ground is flat at 0.
- D22. C1: The facades' smoothed normals (`smoothFacadeNormals`) are made per tile, without the
  seams across tiles that the scene's `FacadeSeams` adds: on the old town fixture 0.8 % of the
  building triangles (691 of 84,838) differ in `smoothNormal` from one whole build. Only the
  diorama style reads them.
- D23. C1: Positions in Float32 from the tile's corner (`meta.origin`; the mesh is placed there),
  normals and smoothed normals Int8 normalised, colours Uint8 normalised (linear, as the far
  layer's buildings already are), the rest as built. The buildings' `uv` is left out: zeros on the
  walls, read by no building material (no map). Equal vertices are welded through an index (Uint16
  under 65,536 vertices), stored in byte planes so that gzip finds its slowly rising numbers.
- D24. C1: The plain building set (`buildings`, drawn only when the view's building details are
  off) is left out unless `--plain-buildings`: it was 31 % of an old town tile's gz bytes. With
  D23 the four old town tiles went from 2.82 to 1.43 MB gz.
- D25. C1: The far layer (`buildFarLayerSteps` on the whole region, as the scene builds it) is cut
  into 2 km tiles on the same origin (four by four near tiles a far tile), each prism or ribbon to
  the tile of its middle (`farCentre`, which each of its vertices carries), its triangles in order.
  `farCentre` stays in world metres (the far shaders compare it with the focus's world box and the
  tile mask); the positions are from the tile's corner.
- D26. C1: Files `3d/<i>_<j>.bin.gz` (kind `cityflows-tiled-3d`) and `far/<c>-<r>.bin.gz`
  (`cityflows-tiled-far`) in the tiled format, a mesh's arrays named `<mesh>:<attribute>` and
  `<mesh>:index`, the piers as Float32 (x, z, height, base). Empty tiles are not written.
  `3d-manifest.json` gives the grid and, for each tile written, its gz and raw bytes, build time,
  vertices and triangles by mesh, and its box (world, y up), with the height range of all.
- D27. C2: The 3D view is a small three scene of its own (`src/tiled/view3d.ts`), not `Scene3D`
  (which builds from a compiled city). It takes from `src/render3d` (read only, nothing there
  changed) each kind's material: the road surfaces' asphalt grain (`surfaceTexture`), the paint's
  vertex colours and `thinPaint`, the crossings' stop colour and the slabs' grey as `addPaint`,
  `buildingMaterial`, `farBuildingMaterial` and `farRoadMaterial`; the flat order and the ground
  tiers; and `setView`'s maths, the camera (45 degrees, near plane a tenth of the distance) and the
  `MapControls` settings of scene.ts. The light is the Day preset's (sky 2, sun 0.95) without
  shadows, tone mapping, sky dome or haze; a flat ground at -40 mm in the map's background colour
  (the region has no terrain); a plain fog from 6 to 14 km beyond the target hides where the far
  tiles end.
- D28. C2: What is wanted: the near tiles whose square is within 2 km of the target while the
  camera is within 5 km of it (further off the far layer alone shows: from the overview the 68
  near tiles under the target drew 0.8 M triangles that cover a few pixels); the far tiles out to
  12 km (or 1.5 times the camera's distance) but those whose every existing near tile is shown
  (`farCovered`). Order: near tiles in the view (the camera's frustum against the tile's box from
  the manifest), far tiles in the view, the other near tiles, the other far ones, each nearest
  first (`tilesByPriority`). One loader for both, four requests in flight; least recently used
  first past 150 MB of geometry (the loader's new `capBytes`); a wanted tile is never dropped. A
  kept tile that is not wanted is hidden, so the far layer shows where a near tile is hidden.
- D29. C2: The far layer gives way under the near tiles shown through the scene's own means: the
  focus's box is the whole grid with a fade of a metre (`setFarFocus`), and the tile mask
  (`setFocusTiles`) has a texel a near tile, set where that tile is shown; a far building whose
  middle is in a shown tile sinks, a far road is cut away over one. The `FarLayer` the far
  materials take is made with empty geometries, for its uniforms.
- D30. C2: Decoding stays on the main thread. Measured on an idle page of the same origin
  (`bench/tiled-3d-poses.mjs`): the gunzip (`DecompressionStream`) of a near tile 0.2 to 1.4 ms
  for most, 5.0 ms for the largest (484 kB gz; the longest gap a 1 ms heartbeat saw 3.9 ms), 6 to
  8 ms for the three largest far tiles; the decode and the meshes after it 0.2 ms a tile on the
  mean, 4 ms at most. The frames measured (software GL, 67 to 480 ms) show none of it. On a real
  GPU at 60 frames a second the largest far tile is half a frame: a decode worker is the next
  step if it shows there.
- D31. C2: A loaded tile's meshes join the scene at most 6 MB of geometry a frame (three uploads
  them as it first draws them). Each attribute's array is let go once uploaded (`onUpload`, as the
  scene does for its far layer), so the budget counts what the GPU holds and the page's heap
  stays near 11 MB; the meshes' bounds come from the manifest's box (no pass over the positions).
  Piers are not drawn.
- D32. C2: The coarse cars are one `InstancedMesh` of 4.5 by 1.5 by 1.8 m boxes, their floor at
  0.12 m, each centred where the 2D view puts its dot (its share of its road's middle lane line,
  from the loaded map tiles) and along that line, in its punctuality band's colour lightened 30 %
  toward white; the puppets a second one of 5 by 1.8 by 2.1 m boxes in the full colour, a
  puppet's place its front. In 3D the map tiles wanted are those within twice the camera's
  distance (at least 2 km) of the target, and 400 m more, by the 2D view's loader and cap.
- D33. C2: The demo camera's control (`demo.ts`) is unchanged: in 3D it is given the 3D view's
  screen and ground (the plane y = 0) in place of the 2D view's, so its icon and heading handle
  sit on the ground under it and drag there, and its tour and activation are the same code on
  the same clock. Drawn: a four-sided cone at its height along its axis (scaled with the owner's
  distance), its footprint, its near zone filled, the rays to the footprint's corners and the
  activated cells' hulls filled, 0.6 m up. Following: the owner's camera looks at where the demo
  camera's axis meets the ground (at most 500 m ahead), from behind its heading, 38 degrees down,
  at twice its height plus 150 m (250 m to 9 km), eased each frame toward that (a 450 ms time
  constant: no jumps, no throttle needed). The owner's pointer or wheel on the 3D view ends the
  following; "My view follows" and "Resume tour" bring it back.
- D34. C2: `&view=3d` opens in 3D; the 2D and 3D buttons switch and keep the address in step. The
  3D view (its WebGL context and tiles) is made on first use and kept, undrawn, in 2D; switching
  hands the view's centre and scale (px a metre) to the other unless it follows the demo camera.
  The 2D view's `cityflows:first-frame` is marked only by a 2D frame; `cityflows:first-frame-3d`
  by the first 3D frame drawn with a near tile shown.
- D35. D: The owner asked (2026-12-20) to test "the model like view and render" in tiled mode,
  with everything the app draws, autonomously on this branch. Read as the app's Model style
  (style-looks.ts `looks.model`: brick, tile, soft trees, a warm low sun, all its extras) over every
  kind the 3D view draws for the region; the standard style stays possible but is not the aim.
- D36. D: Each other kind is a layer (`src/tiled/layers`): a builder run offline
  (`bench/tiles-build-layers.ts`, the place opened, compiled and its heights made once) writes
  `layers/<name>/<key>.bin.gz` and `layers/<name>/manifest.json`; the page's view of it makes its
  objects from a decoded tile. Grids on the 3D grid's corner: `near` (500 m, wanted and shown as
  the near tiles), `far` (2 km, as the far layer's tiles), `ground` (2 km, every one in reach,
  under the near tiles too). Meshes are kept as the 3D tiles' (D23), instances and a JSON value as
  the layer gives them. A layer without a manifest is off, so a layer can be built and tried alone.
- D37. D: The kinds are split by group, each in a folder of its own (`ground`, `water`,
  `vegetation`, `street`, `transit`, `roofs`, `labels`), built in parallel; the light, shadows, sky,
  haze and the Model style's pass are `src/tiled/look.ts` with the 3D view's frame. Moving things
  but the cars (walkers, trains, aircraft, parked cars) stay out: the tiled core runs cars alone
  (D5). Weather other than a clear day, night and the seasons stay out (the Day preset).
- D38. D: Whole-region builds take the bench lock (one region open is 8 to 16 GB); a group's
  work is tried on Lübeck's old town (`--around oldtown`), its unit tests on the old town fixture.
- D39. D (look): The Model pass recolours everything from what the tiles carry, so the near 3D
  tiles are not built again. The look is the app's `firstVisual` (a new viewer's: the Model
  style, clear day), the light, sky, shadow map fitted to the target, drawn pass and grade the
  app's own (`look.ts`); `&look=standard` draws the Standard look. A tile joins the scene once its
  programs for the drawn style are compiled; `cityflows:first-frame-3d` waits for the drawn look.
  The far buildings cast shadows through `farDepthMaterial`. Night's light grid is left out.
- D40. D (look): Cars and puppets take their height from the raised roads' profiles (a
  `road-heights` ground-grid layer, kept once loaded): the height at the car's share along the
  road; they are not tilted on ramps. The built density the Model pass reads is a
  `built-density` ground-grid layer. Bridge piers come from the near 3D tiles.
- D41. D (ground): The surroundings (land cover, greens, water areas) and the place tints are
  built once for the place and cut by clipping each triangle to the 2 km squares, in order, so
  the depthless ground neither gaps nor doubles; positions snapped to 1/1024 m. Walks, lots,
  stalls, strips and pitch markings are a near layer (`ground-near`). The place tints are hidden
  in the app by default, so their layer (`places`) is left out of the region's tiles. The base
  plain and the surroundings skip the ground's stencil marks (water, cuttings, bank cuts).
- D42. D (water): Near water per 500 m tile (`buildWaterSteps` on the outline cut to the tile,
  banks, footprint, surface, wet line, pier feet, a 2 m shore grid as bytes); far water from
  `buildFarWaterSteps` once, clipped to 2 km squares on the ground grid (lakes away from roads
  have no far 3D tile). The far water gives way through a mask of the near water tiles shown.
  The reflection is the app's `WaterReflection`, drawn from the surface's `onBeforeRender`, so
  the near tiles carry only the reflective look.
- D43. D (vegetation): The season is the app's default for Lübeck in December, winter (bare
  broadleaves), as the reference pictures show. Trees are placed per near tile with the app's
  placement and kept in their own square; groves, greenery and ground cover the same. Tufts are
  stored as a bit a cell and grown round the target as the app does (24,000 within 450 m);
  crops are stored as field outlines and grown within 90 m of a camera within 140 m.
- D44. D (street): Lamps, signs and curbs are placed per near tile; beacons, signals, walk
  signals and bus stops are built once and cut by where each stands; footbridges once and cut by
  triangle. Each signal lamp carries its colour plan through its cycle (the app's `signalLight`),
  read on the simulation's clock that the layers are given (`LayerFrame.simTimeS`). Canvas faces
  (signs, bus stop plates) are drawn in the browser.
- D45. D (transit): Rail paint, structures, tunnels and the airport on the ground grid (seen from
  far); track detail (pre-built 100 m chunks), catenary, level crossings at rest and station and
  tram stop furniture (built in the browser, boards' text fixed at 07:50) on the near grid. The
  app's objects are built whole in node and cut by tile. Airfield lights are built but off by
  day, as in the app. Trains and aircraft stay out (D37).
- D46. D (roofs, labels): The Model style's guessed roofs and roof props per near tile (they sit
  on the buildings' flat roofs: the 3D tiles are unchanged), with smoothed normals. Labels: the
  street candidates per near tile, place, station and stop names per 2 km square; the app's own
  `Labels3D` places and draws them in the browser, in the look's overlay.
- D47. D: The near layers are wanted from their own tiles within the near reach, not only where
  a 3D near tile exists (a wood has trees but no roads or buildings).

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

### Phase B: the tiled page (2D) on a static tile host (2026-12-20)

What is there: `src/tiled/page.tsx` (the page and its panel), `view.ts` (the 2D view, the loaders,
the drawing), `worker.ts` and `protocol.ts` (the traffic's worker), `tiles.ts` (the tiles of a view
and the loader with its cache), `detail.ts` (map tiles, cell packages, the puppets), `demo.ts` (the
demo camera's control), `bench/tiles-serve.mjs` (the host), `bench/tiled-identity.ts`; the hulls in
the core (D13); tests in `src/tiled/tiles.test.ts` and `tests/tiled/tiled-core.test.ts` (the tile
order and cache, the hulls, the puppets' lane, red light and packing). The only change outside
`src/tiled/` and `bench/` is the entry's switch (D12).

How to open it: `node bench/tiles-serve.mjs dist-tiles 5366` (after `bench/tiles-build.ts`), then a
build of the page (`vite build --mode test --outDir dist-production/tiled-b`, `vite preview` on
5365) at `http://localhost:5365/?city=luebeck-region&tiled` (`&at=7:50` by default;
`&tiles=<url>` for another host). It never asks for `fixtures/projects/`.

**Opening** (`bench/tiled-load.mjs`, the production build headless at 1600 x 900, twice):

| | 2D cells demo today | Tiled page |
|---|---|---|
| Traffic moving (the clock changes) | 125.5 s | 1.0 s, 1.1 s |
| First 2D frame (`cityflows:first-frame`) | 34.9 s | 0.15 s, 0.17 s |
| `cityflows:opened` (the first later snapshot) | | 0.41 s, 0.45 s |
| Peak memory, the browser's whole process tree | 7.7 GB | 447 MB, 449 MB |
| JS heap of the page | 1.9 GB | 10 MB (the main thread; the worker's is not in `performance.memory`) |

What it loads to move: the manifest, the core (2.69 MB gz), the map tiles of the view (6 at the
tour's start, 0.22 MB) and the activated cells' packages (3 to 7, 0.2 to 0.4 MB); its scripts are
1.24 MB (the page and the chunks it shares with the app: React, the cells map's colours) and
0.14 MB (the worker). The whole region in view loads all 135 map tiles, 0.99 MB. The core runner
warms up from 07:00 to 07:50 in the worker in about 0.2 s (phase A: 0.066 ms a simulated second).

**Identity** (`bench/tiled-identity.ts`, the production build): two pages paused at 08:05:00, one
following the tour at x60 (9 map tiles asked, cells 62 65 66 60 59 61 56 55 activated on the way),
the other with the camera dragged to (6500, 5200) and the owner's view wandering over the region at
x30 (316 map tile requests in another order, cells 62 65 66 121): the worker's hash 2963367943 in
both, and the core runner's in node from the same core.bin.gz the same, 2963367943; 9,201 on the
road and 13,858 done in each. (The same on the dev server.)

**Screenshots** (not in git, `C:/Users/liche/AppData/Local/Temp/claude/traffic-cells/out/tiled/`):
`tiled-overview.png` (the region, all tiles), `tiled-camera-low.png` and
`tiled-camera-low-close.png` (the camera at 60 m on Schwartauer Allee: cells 56, 60, 61 activated,
their lanes and some 250 puppets on them), `tiled-owner-elsewhere.png` (the owner's view off the
tour), `app-cells-map-demo.png` (the app's cells map with the demo camera at the same moment, for
comparison: the same colours, footprint, activated hulls and puppets).

**Checks.** The six hash places as before, all 18 hashes (luebeck 3268268084 3127079114 2520027330
... munich 1147492675 1268507508 4002456265). Typecheck, lint and the format check pass; the unit
tests pass but for the two known failures in `tests/sim/T523-anticipation.test.ts`; the production
build (`vite build --mode test --outDir dist-production/tiled-b`) passes.

**Left open.** The 3D view (phase C). The puppets' lane is a stand-in for the route's movements
(the core has roads only, D15) and every puppet is 4.5 m long. The map tiles carry no road class,
so the roads are drawn by cell only (as the cells map draws them). The worker's heap is not read
(the process tree's peak holds it). The tiles' cache lifetime (an hour) suits a build that does not
change under its names; a rebuild on the same host needs a fresh browser or another folder.

### Phase C1: the region's 3D geometry by tile (2026-12-20)

What is there: `src/tiled/geometry3d.ts` (a 3D tile's file: write, read without three, a three
geometry from it, the far layer's cut), `bench/tiles-build-3d.ts`, `tests/tiled/tiled-3d.test.ts`
(Lübeck's old town fixture). Nothing outside these changed.

**The build** (`bench/tiles-build-3d.ts`, the whole region, under the bench lock): 92.6 s in all:
opening and compiling 43.0 s, the heights 1.6 s, the 2,162 near tiles 41.3 s (808 empty; 30 ms a
written tile on the mean with its encoding and gzip, the slowest 494 ms), the far layer 1.5 s and
its cut and files 6.7 s. `--around oldtown --radius 250` builds the old town's four tiles in 54 s,
most of it the compile.

| Kind | Files | gz MB | raw MB | Largest gz kB | Vertices | Triangles |
|---|---|---|---|---|---|---|
| near (500 m) | 1,354 | 81.35 | 336.33 | 484 (24_27) | 8,121,889 | 6,053,850 |
| far (2 km) | 139 | 13.89 | 65.26 | 673 (5-6) | 1,466,263 | 1,738,065 |

Near, by mesh (vertices / triangles): buildings in detail 3.12 M / 1.63 M, paint 2.88 M / 2.29 M,
road surfaces 1.67 M / 1.80 M, slabs 0.35 M / 0.29 M, crossings 0.09 M / 0.05 M; welding took the
19.9 M vertices built to 8.1 M. A near tile is 60 kB gz on the mean; the old town's four (a
kilometre square) are 1.43 MB. Far: 101,667 buildings in 1.28 M vertices (1.38 M built) and the main
roads in 0.19 M. Heights from -5.0 to 120 m near, -0.05 to 111.4 m far. In node the largest near
tile gunzips in 25 ms and decodes in 1.5 ms, the largest far tile in 15 ms and 1.4 ms.

**The tests** (the old town fixture, every tile of its grid, about 19 s): each tile read back
draws its triangles with each attribute within its quantisation, and its file written again from
what was read is the same bytes; each mesh carries what its kind's material reads, as built; the tiles
draw the triangles of one whole build, every attribute exactly but the road surfaces' normals
(within 0.001 on 3 of 160,129 triangles, at tile edges) and the smoothed facade normals (D22), and
the same piers; the far tiles draw each prism and ribbon once, in order, in the tile of its middle.

**Checks.** Typecheck, lint and the format check pass; the unit tests pass but for the two known
failures in `tests/sim/T523-anticipation.test.ts`; the production build (`vite build --outDir
dist-production/tiled-c1`) passes.

**Left out.** The tile build makes none of the context ground (land cover, water areas), the
place tints, the airside or the signals (the scene makes them once for the place); also not
built: trees and vegetation, street furniture, the walk and sidewalks, water bodies, rail and
stations, labels, signs, the far lamps, the roofs list (`context.roofs`, which the style's extras
read: guessed roofs and roof props) and the facade seams across tiles (D22).

**For the page (C2).** Place each mesh at (origin.x, 0, origin.z) and draw it with the app's
material for its kind: the road surfaces with the asphalt texture (their `uv` is the world's),
the paint with vertex colours and `thinPaint`, crossings and slabs plain, the buildings with
`buildingMaterial`, the far tiles with `farBuildingMaterial` and `farRoadMaterial` (their shaders
take the world position through the model matrix, so a placed mesh works); a far tile under
near tiles needs the focus's box and tile mask (`setFarFocus`, `setFocusTiles`) as the scene sets
them. The piers need the scene's pier mesh (`addPiers`).

### Phase C2: the 3D view, streamed by tile (2026-12-20)

What is there: `src/tiled/view3d.ts` (the 3D view: scene, camera, streaming, traffic, the demo
camera's marks, following), `src/tiled/stream3d.ts` (its pure parts: the tiles' order, a far
tile covered, the cars' matrices) with `stream3d.test.ts` (the order by distance and view, a far
tile covered, the loader's budget in bytes, a car along a line); the loader's `capBytes`
(`tiles.ts`); the 2D/3D buttons, `&view=3d` and the 3D lines of the panel (`page.tsx`); the mode
in `view.ts`; `bench/tiled-3d-poses.mjs`; `--3d` in `bench/tiled-identity.ts`; `--hold` in
`bench/tiled-load.mjs`. Nothing outside `src/tiled/`, `bench/tiled-*` and this note changed.

How to open it: the tile host as in phase B (`node bench/tiles-serve.mjs dist-tiles 5366`, the
3D tiles built by `bench/tiles-build-3d.ts`), a build of the page (`vite build --outDir
dist-production/tiled-c2`, `vite preview` on 5367), then
`http://localhost:5367/?city=luebeck-region&tiled&view=3d`, or the 3D button of the panel. It
opens following the demo camera's tour; a drag or the wheel takes the camera by hand, "My view
follows" or "Resume tour" give it back.

**Opening** (`bench/tiled-load.mjs --3d`, the production build headless at 1600 x 900, twice;
the app's 3D view today as given for this phase):

| | 3D app today | Tiled page, 3D |
|---|---|---|
| First 3D frame (`cityflows:first-frame-3d`) | 44.8 s | 0.41 s, 0.44 s |
| Traffic moving (the clock changes) | | 1.4 s, 1.4 s |
| Peak memory, the browser's whole process tree | 7.6 GB | 682 MB, 682 MB |
| JS heap of the page | 3.3 GB | 13 MB, 13 MB (the main thread; the worker's is not in it) |

At the end of a run (4 s after the marks) 32 near tiles and 4 far tiles were in, 10.6 MB gz and
48 MB of geometry, of 66 near and 127 far wanted. Held 100 s more on the tour (`--hold 100`):
peak 1,038 MB, the geometry at its budget (150 MB) with 49 tiles let go, 49 near tiles shown of
129 kept and 116 far shown; the heap still 13 MB. The app, opened for the comparison screenshot
below, drew its first 3D frame at 42.6 s, and its detail round the old town was still building
40 s later.

**Frame times and loads by pose** (`bench/tiled-3d-poses.mjs`, the production build, one page
going from pose to pose, so what is kept builds up; at each pose it waits until the wanted tiles
are in, then takes 10 s of frames). Headless Chromium draws with SwiftShader, software GL on the
CPU: these times are pessimistic, far above a GPU's, and track the triangles drawn.

| Pose | In after | Frame median / p95 | Near shown | Far shown | Geometry kept | Triangles drawn | Cars / puppets |
|---|---|---|---|---|---|---|---|
| Overview: the region's middle, 26 km off, 55 degrees | 67 s | 417 / 417 ms | 0 | 139 | 75 MB | 1.82 M | 6,901 / 0 |
| Old town, the Marienkirche, about 150 m up, 35 degrees | 14 s | 150 / 183 ms | 64 | 123 | 128 MB | 0.76 M | 2,792 / 339 |
| The airport, 1.6 km off, 45 degrees | 5.4 s | 67 / 67 ms | 50 | 91 | 136 MB | 0.22 M | 3,394 / 155 |
| Puppets: the demo camera held at 60 m on Schwartauer Allee, the camera 200 m behind | 6.9 s | 183 / 217 ms | 68 | 125 | 150 MB | 1.05 M | 3,782 / 243 |
| Following the demo tour, 60 s (394 frames) | | 117 / 333 ms | 57 | 117 | 150 MB | 1.09 M | 5,524 / 358 |

Bytes fetched: the overview 13.9 MB gz (every far tile; no near tile beyond 5 km, D28), the old
town 14.8 MB of near tiles, the airport 17.0 MB near; on the tour 409 requests and 165 tiles let
go in the 60 s. The overview took 67 s to come in because each software frame holds the main
thread 0.4 s, and the fetches' callbacks wait for it. Decoding (D30): 0.2 ms a tile on the mean
after the gunzip.

**Identity** (`bench/tiled-identity.ts --3d`, the production build): with the wandering page in
3D (`setView3D` over the region: 250 3D tile requests, 218 map tile requests) and again with the
touring page in 3D, following the tour (152 3D tile requests): the worker's hash at 08:05:00 is
2963367943 in both pages each time, and in node from the same core, as in phase B; 9,201 on the
road and 13,858 done.

**Screenshots** (not in git, `C:/Users/liche/AppData/Local/Temp/claude/traffic-cells/out/tiled/`):
`3d-overview.png`, `3d-oldtown-street.png`, `3d-airport.png` (no runways: the airside is not in the
tiles), `3d-puppets-close.png` (the demo camera's cone and footprint over the activated cells, the
puppets on their lanes), `3d-demo-follow.png` (following the tour, 323 puppets in cells 60, 62
and 65), and `app-3d-oldtown.png` (the app's 3D at the old town pose, for comparison: the app's
look with land cover, trees and labels, its detail still building at 82 s). The load runs'
last frames are `load-3d-c2-*.png`.

**Checks.** The six hash places as before, all 18 hashes (luebeck 3268268084 3127079114
2520027330, zurich-airport 3825956182 574121798 101610826, luebeck-region-w3-3 3039093619
3730198594 1577676703, luebeck-region-w1-2 1875853240 1728746860 3580040305, sindelfingen
2544125182 3719994331 4201239095, munich 1147492675 1268507508 4002456265). Typecheck, lint and
the format check pass; the unit tests pass but for the two known failures in
`tests/sim/T523-anticipation.test.ts`; the production build (`vite build --outDir
dist-production/tiled-c2`) passes.

**Left open.** Frame times on a GPU were not measured (headless only has SwiftShader), so neither
was whether the main thread's decoding (D30) shows there; the decode worker is not built. Not
drawn in 3D: what the tile build leaves out (C1: land cover, water, the airside and its runways,
signals, trees, street furniture, rail, labels) and the piers; no shadows, night or looks. The
cars stand on flat ground, so on a bridge they are under its deck. The near tiles' radius and the
5 km above which only the far layer shows are fixed, not tuned to the view. Under software GL a
pose far out (the overview, 1.8 M triangles) takes about a minute to load all of its tiles.

### Phase D: the Model style's whole scene, by tile (2026-12-20)

What is there: the layer frame (`src/tiled/layers/types.ts`, `format.ts`, `builders.ts`,
`views.ts`, `bench/tiles-build-layers.ts`), the look (`src/tiled/look.ts`) and seven groups of
layers, each in its own folder of `src/tiled/layers/`: `ground` (ground, ground-near), `water`
(water, water-far), `vegetation` (vegetation, ground-cover), `street` (street, footbridges),
`transit` (rail, rail-near, airport), `roofs` and `labels` (roofs, labels, place-labels), `decks`
(road-heights, built-density). Tests: `tests/tiled/tiled-{layers,ground,water,vegetation,street,
transit,roofs,labels,look}.test.ts`. App files changed: the `export` keyword only, on
`grain` and `sleeperBox` (render3d/track-detail.ts) and `tuftGeometry`, `growth` and `hash2`
(render3d/ground-cover.ts).

**The tiles** (whole region, each layer built under the bench lock; the place opened in about
50 s a run; street 642 s, vegetation 648 s, ground cover 414 s, the rest under 100 s each):

| Layer | Grid | Tiles | gz MB |
|---|---|---|---|
| vegetation | near | 1,944 | 55.18 |
| roofs | near | 1,083 | 38.44 |
| water | near | 1,232 | 35.93 |
| ground-cover | near | 1,842 | 25.80 |
| street | near | 1,224 | 22.74 |
| ground-near | near | 1,068 | 15.93 |
| rail-near | near | 224 | 9.39 |
| labels | near | 1,308 | 8.95 |
| rail | ground | 120 | 7.93 |
| ground | ground | 144 | 3.38 |
| place-labels | ground | 137 | 2.61 |
| water-far | ground | 143 | 2.44 |
| footbridges | near | 59 | 2.17 |
| built-density | ground | 141 | 0.56 |
| airport | ground | 3 | 0.08 |
| road-heights | ground | 79 | 0.05 |
| **layers** | | | **231.6** |

With the 3D tiles (95.2 MB) and the core and map tiles the host holds about 330 MB gz for the
region; a session loads the tiles within 2 km (near) and 12 km (far, ground): 40 to 60 MB at the
poses below.

**Opening, on the GPU** (`bench/tiled-load.mjs --3d --gpu`, headless Chromium on the laptop's
RTX 5070 through ANGLE/D3D11, 1600 by 900; the Model style is unusable on SwiftShader, D39):

| | The app, Model style (`--click-3d`) | Tiled, Model style |
|---|---|---|
| First 3D frame | 67.8 s | 1.25 s |
| Traffic moving | not within 10 min (the clock waits) | 1.8 s |
| Peak memory, browser tree | 8.85 GB | 1.92 GB |
| JS heap | 2.76 GB | 0.48 GB |

**At the reference poses** (the app's own poses and its Model style, captured from the app the same
way; tiled vsync off, 5 s of frames after the tiles settled):

| Pose | Settled | Frame median / p95 | Triangles | Draw calls | Geometry MB |
|---|---|---|---|---|---|
| Old town, street height | 29 s | 12.3 / 27.9 ms | 5.2 M | 1,053 | 290 |
| Old town | 19 s | 21.9 / 34.1 ms | 8.7 M | 2,703 | 290 |
| Harbour | 8 s | 15.0 / 32.8 ms | 5.8 M | 1,298 | 304 |
| Airport | 11 s | 10.3 / 14.8 ms | 8.0 M | 1,418 | 150 |
| Region | 7 s | 8.1 / 11.2 ms | 5.0 M | 1,074 | 150 |

Against the app's pictures at the same poses the tiled view is close to the same: the brick and
tile, the lawns and fields, the water with its reflections, trees, roofs and their props, rail,
the airport's runway and apron, the labels in serif. Errors: only the two 404s of the place tints'
layer, which is left out (D41).

**Checks.** Typecheck, lint and format pass; the unit tests pass but for the two known failures
in `tests/sim/T523-anticipation.test.ts` (3,475 passed); the production build passes; the look
group's run of `bench/tiled-identity.ts --3d` gave 2963367943 as before. The six hash places were
not run again (the app's code changed by `export` keywords only).

**Left open.** The geometry kept goes past the 150 MB budget (the layers' wanted tiles are never
dropped: 290 to 300 MB in the old town); the far rail's per-sleeper paint loads out to 12 km
(a coarser far version would save most of its 8 MB); the frame's p95 near 30 ms where the most
tiles join; walkers, trains, aircraft and parked cars, night and other weather and seasons are
out (D37); the signals run their fixed plans on the simulation's clock, not the engine's actuation.

**Later layers (2026-12-21, lab step 3).** `power`, `structures`, `landforms` and `turbines` on the
ground grid, each object in the tile that owns it, their views sharing one geometry a shape across
tiles (`userData.shared`: the host neither disposes nor counts it) and drawing levels of detail;
see `2026-12-20-large-regions-plan.md`, lab step 3, for what they hold and what they cost.

### Large regions, Stage 1: the region on the global grid, as a release (2026-12-21)

The foundations of `2026-12-20-large-regions-plan.md` (Stage 1, "Built", for the choices), tried
on this region on the lab server, branch `claude/stage1-foundations`. The page reads a release
or a place's folder by the same paths (`src/tiled/release.ts`); nothing else in the page changed.

How to build and open it:

```
node --max-old-space-size=16000 --experimental-transform-types --import ./bench/register.ts \
  bench/tiles-build-3d.ts --global --workers 10        # into dist-tiles/cache
...  bench/tiles-build-layers.ts --global --workers 12
...  bench/tiles-pack.ts --traffic dist-tiles/luebeck-region   # dist-tiles/luebeck-region-release/
node bench/tiles-serve.mjs dist-tiles 5366
http://localhost:5365/?city=luebeck-region&tiled&view=3d&tiles=http://127.0.0.1:5366/luebeck-region-release/
```

**The grid.** z16 tiles of 360.57 m (in place of 500 m) and z14 far and ground tiles of
1,442.3 m (in place of 2 km); the region is 4 z10 shards (2 by 2; none dense enough to split).

**Sizes.** 377 MB of tiles in 62 archives (4 packs) against 362 MB in the place-grid build
(+4 %: smaller tiles repeat more of what crosses their edges; labels +23 %, the rest +1 to +9 %);
the archives' own directories and metadata 0.7 MB. Tiles written: 3D near 2,106 (1,354 before),
far 237 (139); the pack of the shard with the city 358 MB, the other three 0.2 to 12.7 MB.

**Pooled against serial** (64-core server, about 3 times slower a thread than the laptop; the
place opens in 129 s): the 3D tiles and far layer in 400 s on 10 workers against 1,350 s in one
process (the tiles 271 s against 1,221 s, each worker's own opening of the place included); every
layer in 1,188 s on 11 workers, where one process took 191 s for the first five layers (as the
pool: the workers' opening outweighs them) and 3,209 s for the vegetation alone (the pool built it
in 389 s, 8.2 times faster); the one-process run was stopped there. Tiles from the pool and from
one process are the same bytes: the 3D tiles, the far layer and the six layers the one process
finished (22,673 tiles, 6,182 of them empty), and every layer on the old town. The
traffic build's cell packages on 6 workers are the same bytes as written in one process, but
slower for this region (149 s against 6 s: each worker opens the place).

**Shards split or not:** the old town built with every shard split into its z11 children gives
the same bytes in every layer and the 3D tiles.

**Identity** (`bench/tiled-identity.ts` on the release, the test build of the page): 2963367943 at
08:05 in both pages, in 2D and with the wandering page in 3D, and in node from the release's
core, as in phases B to D; 9,201 on the road and 13,858 done. The release carries the phase D
traffic files (the reference build's). Built again today (bench/tiles-build.ts, at 7431c784 and on
this branch alike, byte for byte) the core has 41,681 trips, not 41,682, and its hash at 08:05 is
1613211518: the Stage 0 merge changed the region's traffic by a trip, not Stage 1.

**Pictures** (on the GPU, headless Chromium through D3D11, 1600 by 900, the traffic paused at
07:55; not in git, `E:\cl_github\cityflows-scratch\pictures\stage1-foundations\`): five fixed poses
(the Marienkirche at street height, the old town, the harbour, the airport, the region) of phase
D's page and build (`before-*`), this branch's page on the release (`after-*`) and this branch's
page on phase D's folder (`newpage-olddata-*`). The new page on the old folder draws the same
pixels (none of the poses differs by more than 8 levels but where the water moves); the release
draws the same scene (0.2 to 4.5 % of the pixels differ: labels placed by other tiles, the demo
camera's marks, the water). With smaller tiles more of them are wanted (near 120 against 64 at the
old town, far 215 against 124): draw calls up 15 to 45 %, triangles drawn 2 to 22 % fewer (the
near tiles' 2 km reach covers less with smaller squares), frames 39 to 56 ms against 37 ms, and
the poses settle in 28 to 82 s against 14 to 34 s (more and smaller requests, four in flight).
The page on a folder host asks for `current.json` first, so its console shows that 404.

**Follow-up (2026-12-22): near blocks, coarse levels, traffic.** The z16 tiles were slower to
draw and to settle than phase D, so the near content is built and shipped in z15 blocks (two by
two z16 tiles, 721 m here); the coarse levels L2 to L4 were added for views from high up
(large-regions plan, Stage 1); the traffic was built again on today's code, its map tiles on the
global grid's z14 tiles. Measured on the GPU with vsync off (frames over 5 s after the tiles
settled), phase D's page and build against this branch's page and release:

| Pose | Phase D: settled, frame median / p95 | z15 blocks: settled, frame median / p95 |
|---|---|---|
| Marienkirche, street | 32.9 s, 37.1 / 54.6 ms | 16.7 s, 28.5 / 46.4 ms |
| Old town | 6.0 s, 48.0 / 63.6 ms | 2.7 s, 32.5 / 48.9 ms |
| Harbour | 28.9 s, 38.5 / 53.4 ms | 13.6 s, 27.9 / 42.6 ms |
| Airport | 26.4 s, 27.7 / 42.3 ms | 12.6 s, 21.4 / 35.1 ms |
| Region, 26 km | 14.2 s, 24.6 / 32.3 ms | 2.6 s, 10.1 / 12.9 ms (the L2 stand-ins) |

A repeat with the final page (`final-*`) gave 31.5, 38.2, 31.2, 24.1 and 12.3 ms, settled in 18, 3, 15, 14 and 3 s: still under phase D at every pose. Draw calls fall by 6 to 24 % at the low poses (39 near blocks against 64 tiles at the old town);
more far tiles show (230 against 123: the detailed levels now reach where the coarse quad tree
gives way, within 2.5 L2 sides of the camera), and still the frames are faster. Sizes: 356 MB of
tiles in the packs (377 MB on z16 tiles, 362 MB in phase D), 25 L2 coarse tiles 1.7 MB, the
join's L3 and L4 0.05 MB. Pictures in `...\pictures\stage1-foundations\z15\`: `phaseD-*`,
`z15b-*` (the five poses), and the coarse levels from 10, 25, 70 and 150 km (`final-coarse-high-*`)
against the detailed levels drawn everywhere (`&coarse=off`, `detailed-high-*`): at 10 km the two
are the same but beyond the L2 tiles that give way, which show the raster's land cover, the
building boxes and the major roads, a stand-in; from 25 km on, the detailed levels draw 6 M
triangles in 27 ms, the coarse 0.9 to 2.9 M in 10 to 16 ms.

The rebuilt traffic (41,681 trips) is the new reference: hash 1613211518 at 08:05, 9,204 on the
road and 13,856 done, the same in both pages of `bench/tiled-identity.ts` (2D, and 3D wandering)
and in node, with the map tiles on z14 (230 tiles).

**Left open.** The coarse ground is a 64-cell raster in flat colours shaded to meet the detailed
ground, not its textures; L3 and L4 keep few buildings. Labels grow 23 % (each tile places its
own). The Lübeck release's builder label (eb2a9f79) predates the coarse colour fix it was built
with.

### Step 3, ground and edges: the new main features by tile (2026-12-21)

Half of the large-regions plan's step 3 (the other half, power, structures, landforms, turbines
and water bodies as shared meshes, is another branch's): what PR #202 added to main that a tile
cannot draw from its own square alone. Each is built in the tiled build so that a tile reproduces
what the app draws for the whole place at its seams, tested tile against whole in `tests/tiled`.

- G1. Ground blending (`ground` layer on terrain, `terrainGroundTile`): each 2 km tile is made
  from the tile alone, no longer cut from one mesh of the whole place: the terrain's mesh
  (`groundMesh`) over the tile grown to the grid's lines and two cells more, cut to the tile, then
  `buildTerrainGround(tileGround, features)` with the ground areas whose box comes within 22 m of
  the tile (`BLEND_MARGIN_M`: a band reaches 8 m out, an edge is banded in 25 m pieces whose
  neighbour is looked for 1.5 m from the piece's middle), each area whole and in the place's order,
  with the allotments' plots and beds as the scene adds them (`withAllotmentAreas`, which the
  whole build before this left out).
- G2. A mesh's vertex normals depend on how its flat stretches are merged into triangles
  (terrain.ts `mergeGroundPlanes`), which a tile does over its own extent: two tiles' normals at a
  seam differed by up to 24 degrees beside a merged flat stretch (a light step along the seam).
  So each tile's triangles on its edges are fanned at the grid's line and fold crossings along
  the edge, and the vertices there on the terrain's surface take the terrain's own normal (the
  grid nodes' normals interpolated in the grid triangle); the two sides of a seam now agree to
  1e-6. Inside a tile the normals stay the mesh's: against the whole place's they lean under a
  degree at most points and up to 18 degrees beside the sharpest crease of the test's hill (a
  6% slope meeting a 50% one next to a flat stretch); the slope cover's tint follows them (3% of
  points). The band fades, interpolated over the triangles, differ by up to 0.3 of their width
  beside such stretches. Heights, surfaces and colours elsewhere are the whole's.
- G3. Rail cuttings: the rail is built once a run (`railOf`, transit/prepare.ts, shared with the
  transit layers) and `openGround(terrain, rail.openedGround)` applied once to a copy of the
  place's terrain (`openedTerrain`), so the ground tiles cut the holes and the layers prepared
  before or after it read the terrain as the app's builds before that point do, whatever order a
  worker prepares them in. The rail's earthwork slopes are painted per tile by the same areas
  (mesh `earthworks` in the `ground` layer, scene.ts `paintEarthworks`: opaque, both sides, drawn
  as rail).
- G4. Plumes (`plumes` layer, ground grid): the emitters are found once as scene.ts
  `addPlaceObjects` finds them and each goes to the 2 km tile holding its outlet, with its place
  in the whole list as its noise seed (`Emitter.seed`, new, optional; the app's default is
  unchanged). The view makes one `Plumes` of every plumes tile shown, again when that set changes,
  so the nearest four large enough on screen are marched across all the tiles loaded; its march
  goes to the look's drawn pass through `look.setPlumes` (`LayerViewContext.setPlumes`). Drawn in
  the Model style only, in the first visual's clear day and the trees' season; the billows move
  while the simulation's clock does.
- G5. Weirs, dams and lock gates (`waterworks` layer, near grid): each barrier, joined over the
  whole place (`barriersOf`), closed weir and flat-ground dam area belongs to the tile holding the
  middle of its box and is built whole there, even past the tile's edge, on the whole place's
  water levels (on terrain the water model's, `terrainWater`, each side of the step its own; on
  flat ground each body's) with the waterways across it. On flat ground the levels' outlines are
  the bodies' before the drawn water's rounding, so a barrier lengthened into a bank the rounding
  moved may end up to 2.5 m off the app's. render3d/waterworks.ts: the `export` keyword on the
  see-through shader and its colour.
- G6. Monorail (`monorail` layer, near grid): a tile is built by `buildMonorail` from the
  guideways within 200 m of it, and with them every line joined to them (end on line), each
  network whole: a deck's level reaches 200 m at most (6% over 12 m), but the piers are spread
  evenly over each elevated run, whose far end a ramp anywhere along the network sets. A tile's
  triangles are those whose middle lies in it; the tiles hold the whole's triangles exactly.

**Checks.** `tests/tiled/tiled-terrain-ground.test.ts` (a railway descending in a cutting into
a hill under fields, a meadow and a wood, 200 m tiles: the open cutting, every seam without a
gap and with the same normals, the earthworks' area), `tiled-monorail.test.ts`,
`tiled-waterworks.test.ts` (a weir with a 3.5 m step on a tile's edge, on terrain and flat: the
app's meshes triangle for triangle), `tiled-plumes.test.ts`; the tiled and touched render3d
tests pass; typecheck and lint clean.

- G7. Found on the way, a fix that changes the app's look on terrain (accepted by the coordinator
  as a bug fix, 2026-12-21): on terrain the monorail's clearance over a road was taken from sea
  level (a road's surface height includes the terrain's), so FRA's SkyLine ran about 118 m over
  the ground in the app too. render3d/monorail.ts now takes the road's height over the ground at
  that point (median deck 12 m over the ground, highest 18.8 m); on flat ground the profiles are
  bit-identical.
- G8. Water on terrain (`water` and `water-far` layers; given to this branch by the coordinator,
  2026-12-21): the layers had no tiles on terrain (they predate main's terrain water), so rivers
  and lakes were holes in the ground. Now the place's water is made once as the app's 3D view
  makes it there (`buildWater` on the terrain with the cuttings open, the whole place's roads,
  features and walks, no focus cut: the water model's levels falling along each river and
  stepping at each weir, its banks, surface, falls and foam, and wet line) and cut into the near
  (500 m) and far (2 km) tiles on the same points (`TriangleCut`, upright walls and falls kept,
  each piece in one tile). Each near tile keeps its pier feet and shore grid as on flat ground;
  its reflection levels are each body's part in the tile at the model's level in that part's
  middle (the mirror plane is the nearest box's: a river falls along its length). No footprint
  on terrain, near or far; the view draws the falls as markings. The body's waterworks are the
  `waterworks` layer's, and its docks are left out as on flat ground. Building the whole water is
  each worker's prepare: 5.5 s for Eltville (the Rhine and its islands), 4.5 s for
  Höchst-Griesheim (the Main and the Griesheim weir) once G9 is in.
- G9. Found on the way, a fix to the app: the whole water on terrain at Höchst-Griesheim never
  finished (over an hour, 11 GB, in the app's 3D build as in the tiled one). The grid cut of a
  flowing body (water.ts `gridTriangles`) crops the rings to each cell, which leaves runs along
  the cell's sides that double back where a ring leaves and re-enters it, and clipper2-ts's
  intersection never returned on such a run (a cell by the Griesheim weir). The cropped rings are
  now cleaned of repeated and collinear points first (`cleanRing`: the same polygons); the
  place's water builds in 2 s. Elsewhere the app's output is the same but where a cleaned cell
  triangulates otherwise.
- G10. On the global grid (Stage 1, merged 2026-12-21): every step-3 layer takes its tile size
  from the context (near z15 blocks, ground and far z14). Each tile is a function of its key and
  what the run reads near it, so a shard's build gives the whole place's tiles:
  - the terrain ground is made a tile at a time (G1), its mesh's bounds on even grid lines (the
    cells' diagonals alternate from the mesh's first line, as Stage 1's per-shard ground found);
    no `prepareArea`, and Stage 1's ground by area and its triangle sort are dropped;
  - the water on terrain is made for each shard (`prepareAreaWater`): the water networks that
    come within 1.5 km of the shard's square whole (every water area, waterway, dam, weir, lock
    gate and area over the water whose boxes touch: a body's mean width sets its depth and its
    surface's cells, a course's level runs from its source), the other features, roads and walks
    within the margin; each tile's triangles sorted into an order of their own. A network as
    large as the Rhine and Main's is made for each shard it reaches; the waterworks read the
    shard's levels;
  - the rail (cuttings, earthworks) stays built once a worker, shared with the transit layers,
    which Stage 1 left so: a shard's rail would need the compiled rail graph cut;
  - the monorail's networks, the plumes' emitters and the waterworks' barriers are found once a
    worker (cheap) and each tile built from its own.
  Checked on the gallery's Eltville, Höchst-Griesheim and FRA (every layer of step 3): the tiles
  of z10 shards, of z11 shards (`--split-over 0`, 8 shards at Eltville and FRA) pooled on 6
  workers and of z11 shards in one process are the same bytes (173, 129 and 139 cache entries).
  Releases of Eltville and FRA on z11 shards (`bench/tiles-pack.ts`, no traffic) drawn on the
  GPU: the Rhine, its banks and fields go on across Eltville's shard edge at x = -1,721, and the
  forest, the ground and a railway in a cutting across FRA's at x = 1,521; the SkyLine from the
  release as before (`shard-*` in the pictures' folder).

**Pictures** (not in git, `E:\cl_github\cityflows-scratch\pictures\stage1-tile-ground\`): the
gallery's Niedernhausen, Höchst-Griesheim and FRA projects (OSM 2026-12-15, Hesse DGM1 at 10 m),
their 3D tiles and every layer built with the pooled builder, the tiled page in the Model style
on the GPU (no core: the 3D view draws without it). Niedernhausen: the 2 km ground seams at
x = 0 and z = 0 across forest, fields and housing show no step in colour, band or light
(`nied-seam-*`); its rail cuttings open with their walls and a tunnel mouth (`nied-cutting-*`).
Höchst: the Griesheim weir across the tile edge at z = 0, built whole (`hoechst-weir-*`, taken
before G8: the river is still a hole there); the industry's chimney plumes, from three plumes tiles (`hoechst-plumes-*`). FRA: the
SkyLine continuous across the near seams at x = -1,500 and -1,000 (`fra-monorail-*`). Water on
terrain (G8, G9): the Main at Höchst with the Griesheim weir's two pools, its falls and foam
across the near seam at z = 0, and the river continuous across x = 2,000 (`hoechst-water-*`);
the Rhine and its islands at Eltville, near and from 6 km off on the far tiles alone
(`eltville-*`).

**Left open.** Main's station and stop icon chips (782d0bed) are not in the tiled labels
(deferred by the coordinator, 2026-12-21: `MapIcons` reads the compiled city, which the tiled
page does not have, so they need a layer of their own). The ground's per-tile normals inside a
tile follow the tile's merged flat stretches, not the whole's (G2). The docks on piles are in
neither water layer, flat or terrain. The far water on terrain is the near's at 2 km, with no
coarser stand-in.
