# Large regions: plan and the Frankfurt Rhine-Main pilot (2026-12-20)

Status: plan; Stage 0 merged locally, Stage 1's foundations built (below). It follows the tiled Lübeck test
(`2026-12-20-tiled-region.md`, phases A to D) and the owner's discussion of 2026-12-20.

## Decisions by the owner

- The goal is the whole country (Germany), so the infrastructure is laid out for it now.
- Geometry is a quad-tree of levels, each a cheap stand-in for the level below.
- Traffic in large regions is precomputed offline and played back (option A), or driven by fixed
  boundary flows (option B), whichever costs less upfront. Demand is hierarchical: flows between
  regions first, then within each region.
- Large regions are view-only: no editing.
- One simulated day (one scenario) is enough.
- Whatever can combine without a rerun is built as modular units that combine and ship as they
  are. Whatever must be rerun on combining is recomputed, and that recompute must be cheap.
- The pilot is area A2 below, Frankfurt Rhine-Main.
- Elevation comes from the states' bare-ground models (DGM1, 1 m; Hesse under dl-de/zero-2.0,
  Rhineland-Palatinate under dl-de/by-2.0), resampled for the tiles; Copernicus GLO-30 is the
  fallback where no open bare-ground model exists (2026-12-21, replacing GLO-30 as the main
  source). Every terrain source fills the same terrain output (`City['terrain']`), so further
  sources can be added without changing what the builders read.
- Conditions that Lübeck never had are tested on small samples before the large geometry build.
- Unseen conditions are tested before the merge (2026-12-21). The gallery runs on today's
  builders, so the order is Stage 2 (the gallery), Stage 0 (the merge into main, an extra mode
  beside today's), Stage 1 (foundations), then the pilot. Airports and distant stand-ins are
  decided after the merge.

## Stage 0: the streamed mode in main

Pre-made cities keep today's mode. A city that names a tile host opens as a streamed region in
the same shell (header, clock, speed, 2D and 3D, camera, Look and Show), with the tiled views in
place of today's map and scene, and the editing tools, flight board and inspector off with a
reason shown.

1. A local integration branch from `origin/main`.
2. The region work (77 files conflict in a trial merge, 28 of them in `src/render3d`), checked
   against the six hash places and the region's look.
3. The traffic cells, off by default and unchanged when off. Their `src/schema` change needs the
   owner's approval.
4. The tiled code and layers, mostly new files.
5. The streamed mode in the original UI.
6. The owner tests it locally. Nothing is pushed before the owner says so.
7. Pull requests, once hosting is decided.

## The grid, the packs and the join

**Grid.** Web Mercator z/x/y everywhere. The levels sit two zooms apart: L0 = z16 (about 360 to
410 m in Germany), L1 = z14, L2 = z12, L3 = z10, L4 = z8. A **shard** is one z10 tile (about
25 km across, 640 km²), the unit of building. A shard too dense to build in memory splits into
its four z11 children, which stay on the grid.

**Shard packs** hold the geometry of one shard: the L0 tiles and the coarser levels of its area,
terrain, and the road-network piece with its edge nodes listed by OSM ID. Each tile is a pure
function of its clipped input (with a margin) and the builder version, so a tile never changes
because a neighbour was built. A pack may be partial: it records which of its tiles exist, and a
later build fills in the rest.

**Region packs** hold the traffic of one region, a set of whole municipalities: its zones' share of
the national demand (stable trip IDs and seeds), routes for trips that stay inside it, and its
index for a partition-based router. Trips that leave end at boundary zones, loaded from the
national county-to-county flows.

**The join** recomputes only what ties packs together: parent tiles over a seam, the router's top
level, routes of trips between regions (plus trips inside a region whose time worsened past a
threshold), the coarse simulation over everything, and the traffic tiles. Budgets, enforced by a
test: a Germany join under 2 hours on one machine, adding one region under 30 minutes.

**Rules the pilot is built to:**

1. One global grid and fixed shard keys.
2. Each tile has one owning shard and is built from its own clipped input.
3. One pinned OSM snapshot: the Germany extract at a fixed date, every region clipped from it.
4. The national demand top level (about 400 counties) is computed first; regions fill in only
   their own zones.
5. A build cache addressed by content: each artefact is stored under a hash of its inputs and the
   builder version, and a build skips what exists.
6. PMTiles archives per shard block and level; adding a region adds archives and repacks none.
7. A partition-based router (MLD or CRP style) whose cells align with the shards.
8. One builder version for the geometry of a release.

**Shipping.** A pack is a folder of PMTiles archives and a `pack.json` (content hash, OSM snapshot
date, builder version, shard keys, interfaces). A release is a `release.json` listing packs by
hash plus the join outputs; `current.json` points to the live release. The join refuses packs
whose snapshot, builder version or edge nodes disagree, and names the shards to rebuild.

## Stage 1: foundations

The grid, packs, cache, release files, PMTiles packing and a byte-range reader in the loader.
Lübeck is rebuilt on the global grid (about an hour) as the regression check against phase D.

### Built (2026-12-21, lab server, branch `claude/stage1-foundations`)

Choices where the plan left one open, each the simplest that serves A2 and then Germany:

- **The grid in a frame** (`src/tiled/grid.ts`, the one module the shard import and the builders
  share). A place's local frame is Web Mercator scaled by cos(lat0), so a Mercator tile is a
  square in it. The grid is laid on a lattice of 1/1024 m: the z16 side is the true one rounded to
  it (360.57 m at Lübeck, 392.2 m at Frankfurt), anchored at the corner of the z16 tile that holds
  the frame's origin. Every tile corner is then exact in Float64, the same whatever part of the
  place a build covers, and on the lattice the layers snap to, so a seam point is the same Float32
  in both tiles. The grid drifts from true Mercator by under 1/2048 m a tile from the anchor (2 cm
  across Lübeck's region, under 10 cm across A2).
- **One frame a release.** Tiles are in the release's frame; a pack records it and the release
  refuses packs in another. A2's shards are imported in one frame, origin 8.68 E, 50.11 N (the
  import track's choice): its scale is about 1 % off at A2's north and south edges, fine for the
  pilot. **Open for Germany** (47 to 55 N, about 8 % at the ends): several frames (one a region,
  the view placing each) or a correction; to be decided before Germany.
- **Levels used now:** the near content (3D near and every near layer) is built and shipped in
  blocks of two by two L0 tiles, z15 tiles (721 m at Lübeck, 784 m at Frankfurt): with one z16
  tile a request and a set of draw calls the page was slower than phase D's 500 m tiles (frames 39
  to 56 ms against 37, settling up to 82 s against 34, draw calls up to 45 % more). The far layer
  and the ground-grid layers are on L1 (z14, two by two blocks). L0 (z16) stays the grid's unit
  for ranges and shards.
- **Coarse levels** (`src/tiled/coarse.ts`): L2 (z12), L3 (z10) and L4 (z8) stand-ins for views
  from high up. A coarse tile holds the ground as a 64 by 64 raster (corner heights and each
  cell's land cover colour, water included), the buildings as boxes along their footprints' long
  axes, and the major roads as lines (L2: motorway to secondary; L3: to primary; L4: motorway and
  trunk; buildings of at least 150, 2,500 and 25,000 m² or 20, 40 and 80 m tall). L2 tiles are
  built from the place and shipped in the packs; the join makes each L3 tile from its sixteen L2
  tiles and each L4 tile from its L3 tiles (the raster taken down four times, the rest thinned),
  one archive in the release. The page picks the level by a quad tree from the camera: a tile
  splits while the camera is within 2.5 times its side of it, and an L2 tile so near gives way to
  the detailed levels, whose far and ground tiles then show only there.
- **Shards:** z10 tiles; one whose things (roads, nodes and context features, each counted in the
  shard of its middle) pass 1.5 million splits into its four z11 children (`--split-over`; the
  pilot measures Frankfurt's centre against it). A tile belongs to the shard that holds it; a
  thing to the tile that holds its box's middle, as before.
- **The build cache** (`bench/tiles-pool.ts`): each tile under the hash of the builder version, the
  place's input, the layer and its key; an empty tile is recorded too. The builder version is the
  git trees of `src` and `bench` and the lock file with any uncommitted change; the input is the
  place's project files (for A2, each shard import is its own input). A build skips what the cache
  holds; a pack lists what it lacks.
- **Packs:** one a shard, a folder `packs/<z>-<x>-<y>.<hash>/` named by the hash of its `pack.json`
  (frame, grid, builder version, input, OSM snapshot, complete or not, and the shard import's
  record of edge nodes when there is one), with one PMTiles archive a layer (`<layer>.pmtiles`).
  "PMTiles per shard block and level": each layer has one level, so a shard's archive of a layer
  is its block at that level; the coarser levels' blocks (L3 over split shards, L4) are the
  join's. Each tile's manifest entry (bytes, box, triangles; no build times) is in its archive's
  metadata, so a manifest is content too.
- **The release:** `releases/<hash>.json` lists the packs by shard and hash, the layers, the
  views' grid and the join's files; `current.json` names it. The join (`bench/tiles-pack.ts`)
  refuses packs that disagree on frame, builder version, OSM snapshot or tile format, or that
  overlap, and names the shards to rebuild. The traffic (core, map tiles, cells) is copied into
  the release as it is built: its map tiles stay on the place's own 2 km grid until the pilot's
  region packs.
- **The loader** (`src/tiled/release.ts`): a host with `current.json` is a release, else a place's
  folder as before. The page opens the packs within the far reach of the camera (12 km or 1.5
  times its distance, plus 2 km), two at a time, each archive by its first 16 KiB (header, root
  directory, metadata), and reads a tile by one byte range; the views see the same manifests and
  keys as before, filled in as packs open.
- **Serving** (`bench/tiles-serve.mjs`): byte ranges, the `Range` header allowed and
  `Content-Range`, `Content-Length` and `ETag` exposed, packs, traffic and releases cached a year
  as immutable, `current.json` not: what R2 is to be set up with.
- **Build times** leave the manifests for `times/<layer>.json` beside the build.
- **The terrain ground by shard:** the ground layer builds the terrain ground of a shard's square
  grown by 100 m (to even grid lines) rather than the whole place's, its triangles in an order of
  their own, so a tile is the same bytes either way (`tests/tiled/tiled-terrain.test.ts`).
- **Pools** (continuous batching, one queue, each worker opening the place once): the 3D tiles and
  the far layer, the layers, and the traffic build's cell packages; at most the workers asked,
  fewer while the machine has under 24 GB free past 6 GB a worker (`--worker-gb`; a worker with
  Lübeck's region open holds about 3 GB). Not pooled: the region import (A2 imports by unit, in
  parallel, on its own track).
- **Traffic map tiles:** `bench/tiles-build.ts --global` lays them on the global grid's z14
  tiles, keyed by their global x and y, so regions built apart line up; the page reads either
  layout from the traffic's manifest. The release's traffic is copied as built.
- **A region imported by unit** (A2: 55 units, 12 z10 shards split into z11 children and 7 whole,
  each its square and a 1 km margin in the one frame): each unit is its own place and input,
  built for its own shard alone (`--project <unit> --global --shards <its key>`; a z11 key splits
  its parent whatever the unit's density) and packed as that shard. `bench/tiles-units.ts` runs
  the units, one process a unit and step, several units at once while memory allows; the join
  (`bench/tiles-pack.ts --release-only`) then makes the coarse L3 and L4 and the release with the
  traffic. A unit built so gives the same tiles as the whole place's build (a Lübeck shard).

**Lübeck on the global grid** (results in `2026-12-20-tiled-region.md`, "Large regions, Stage
1"): 4 shards, 62 archives, 377 MB of tiles against the place grid's 362 MB (+4 %); the 3D tiles
in 400 s on 10 workers (1,350 s in one process), every layer in 1,188 s on 11; pooled and serial
tiles, and tiles of split and unsplit shards, the same bytes; the traffic's hash the same in both
pages and in node; the page on the release draws the same scene as phase D at five fixed poses.

The features main added in PR #202 that a tile cannot draw from its own square are tiled before
the pilot: ground blending, rail cuttings, plumes, weirs and the monorail are recorded in
`2026-12-20-tiled-region.md` ("Step 3, ground and edges"); power, structures, landforms,
turbines and water bodies as shared meshes on their own branch.

## Stage 2: the condition gallery (the gate before the pilot's geometry build)

Simplified on 2026-12-21: seven small samples (about 2 km squares, about 30 km² in all), OSM
pinned to 2026-12-15, terrain from Hesse's DGM1, built on the laptop with today's builders:

| Sample | Tests |
|---|---|
| Frankfurt centre (Hbf to the banking district) | high-rises, big station, trams, S-Bahn underground, Main bridges |
| FRA and the Frankfurter Kreuz | hub airport, multi-level interchange |
| Höchst and the Griesheim barrage | large industry, weir and lock, two water levels |
| Eltville | vineyards on a slope, wide Rhine with islands |
| Niedernhausen | town on a slope, forest slopes, high-speed viaduct and tunnels |
| Großer Feldberg | ridge, summit rock, steep forest |
| A Wetterau square chosen by the census | fields, wind turbines, solar park, orchard meadows |

A census of OSM tags across the whole pilot lists every value by count and whether the builders
draw it, so unseen land types are found beyond the samples. Each sample is checked automatically
(seams between tiles, objects on the ground, bridges and tunnels, flat water, budgets, identical
bytes when built twice, coarse levels against detailed ones), pictured at fixed views (street
level, about 300 m, 2 to 3 km) beside the full app where the app is a valid reference, and
inspected by the owner, who marks each pass, fail or accepted with a known issue. Distance views of
ridges and the skyline move to the pilot. Shard seams built apart (identical bytes) need Stage 1's
per-shard build and are checked there; the gallery checks seams between tiles.

### Round 1 (2026-12-21)

Six samples imported and built (the Wetterau square waits on the census); pictures of the tiled
build and the app's Model view of the same project at the same poses (three fixed views and one at
each named place, 40 in all) are on a local review page for the owner's marks. Pictures and the
page stay out of git.

- **Terrain was the one real failure.** The tiled path had been ported from the app's flat wide
  region: the camera target, the 2 km ground and the far water sat at 0 m (on the Feldberg 700 m
  under the hill). Fixed in 3bba1480: a `terrain-heights` layer (2 km tiles, the terrain grid's
  own cells) gives the view its ground height; on terrain the `ground` layer is the app's terrain
  ground with the land cover on it, cut into tiles; no flat water. Flat places build byte-identical
  tiles (Lübeck old town, 347 files). The terrain ground is still built for the whole place at
  once and needs the per-shard split in Stage 1.
- **After the fix the tiled build matches the app** at street and 600 m views in all six samples.
  The one systematic difference: the tiled build places each tile's trees as a close-up, while the
  app thins them far from where it opened, so far views and distant places have more forest in the
  tiled build (OSM has forest there).
- **Built twice:** every tile file identical in all six samples; the manifests differ only in their
  per-tile build times (`ms`), which move out of the manifests in Stage 1 so a manifest can be
  content-addressed too.
- **Seams** (bench/gallery-checks.ts): the cut meshes (lots, strips, stalls) and the terrain ground
  meet with no step on every shared tile edge. Roads, sidewalks and footways go whole to one tile.
- **Budgets:** 1.3 MB/km² (Feldberg forest), 3.5 to 5.8 (towns, airport, industry), 8.5
  (Frankfurt centre), against the Lübeck region's 0.6 average. The Germany estimate (260 GB) is to
  be recalibrated from the land-use mix with these figures; it will be higher. The airport's
  footbridge canopies (205,000 triangles in one 500 m tile) are heavy, in the app too.
- **Build time:** 1 to 20 s of 3D tiles and 20 to 100 s of layers per sample on the laptop.
- **Owner's review (2026-12-21):** all good except the ground of built-up areas, one beige
  between the buildings. Cause: on terrain this branch's terrain ground carries no surface index,
  so residential land never gets the model city's lawn-where-open rule. Main fixed it on
  2026-12-18 (be236f9a, lawns, wooded banks and yard trees on terrain); it arrives with the Stage
  0 merge, and the samples are re-pictured after it as the check.
- **Stale OSM servers:** some public Overpass instances answer a dated query from a database
  months old (May to July 2026) without an error. Three samples (Feldberg, Niedernhausen,
  Frankfurt centre) first came from one; bench/gallery.ts now rejects a reply whose database is
  older than the pinned date, and those three were re-imported and rebuilt. The census is
  provisional (4 of 52 pieces from a current database) and is rerun when the servers recover.
  The pilot's extract should come from a dated planet or Geofabrik file, not public Overpass.
- **Wetterau** (east of Nidda, chosen by the census): tiled matches the app, but its wind turbines
  and ground solar arrays are not drawn at all (every `power=generator` is dropped), and its
  fields are plain beige on this branch's terrain ground (main colours them by land cover).
- **Census, provisional:** 1,257 values, 167 drawn. Dropped and worth a decision before the pilot:
  wind turbines (467), ground solar (most of 17,880 solar generators are roofs), chimneys (311),
  weirs (272), lock gates (94), dams (51), power lines and towers, cliffs (769), the airport's
  people mover (monorail), and the 116 m Feldberg mast (a point).
- **The samples themselves:** Eltville's box ends at the Rhine, so its islands are outside
  (extend it south and west in round 2); Höchst's centre falls on the Schwanheim dunes, its
  conditions are in the place views.

### Round 2 (2026-12-21 and 22, on the lab server, self-judged)

The owner asked the agent to judge round 2 against round 1's standard and record the verdicts here
for a later look. Built on `claude/stage1-terrain-gallery` (the stage-0 merge plus this work);
pictures, projects and tiles are under `E:\cl_github\cityflows-scratch\` (`pictures\gallery-r2\`,
`gallery\`), out of git.

**Inputs.**

- **OSM from the pinned Germany file**, not Overpass. `bench/gallery.ts clip` cuts each box
  plus 1.5 km from `germany-261215.osm.pbf` (Geofabrik, replication time 2026-12-15T21:21Z) with
  osmium in one pass (58 to 115 s); `bench/gallery-osm.ts` keeps what the app's query returns for
  the box: its tag statements inside the box, the turn restrictions and driveways it follows, all
  recursed down. Against Overpass at 2026-12-15T00:00Z the Wetterau and Feldberg samples come out
  element for element the same (3,568 and 7,333 elements; one tag differs only in how an
  apostrophe is escaped).
- **Terrain from the downloaded DGM1**, `--terrain dgm1-local` (src/importers/terrain-local.ts,
  bench/terrain-files.ts): Hesse's municipality zips read in place, Rhineland-Palatinate's 1 km
  tiles, GLO-30 in the gaps, each 1 m cell from the state it lies in (the states' outlines, OSM
  relations 62650 and 62341). On the Feldberg square it gives the Hesse WCS source's grid exactly
  (49,283 points, none differing; one kilometre the same cell for cell). Where both states deliver
  a kilometre (79 so far) they differ by 0.08 m median, 2.0 m at p99; the step where the mosaic
  passes from one state's kilometre to the other's is 0.12 m median against 0.06 m between
  neighbouring cells inside one (51 edges); in places the surveys differ by metres (a pit flooded
  in Hesse's, dry in the other's, at 427_5583, 9 to 20 m), and there each side keeps its own.
  Every sample but Eltville is wholly Hessian DGM1. Eltville's south bank is Rhineland-Palatinate:
  at first its tiles were still downloading and 11 % of its grid was GLO-30; on 2026-12-22 its
  16 RLP kilometres were in (the state's whole download not yet), and the sample was imported and
  built again: Hesse and RLP DGM1 only, no GLO-30.
- **The delivered files' quirks** (bench/terrain-quirks.ts, 2026-12-22, every tile downloaded:
  9,604 Hesse, 5,830 RLP, 1,253 Bavarian): every tile sits where its name says. Hesse's tiles
  without GeoKeys (3,844) or without a NoData tag (5,084) read the same way (placement from the
  file's tiepoint and scale, EPSG:25832 by the source, -9999 as no data); across an edge with a
  tile that has the tags the step is the ground's own (median 0.03 to 0.16 m against the same
  between the next cells in). Rhineland-Palatinate's nine 1001 × 1001 tiles on whole metres
  (NoData -1e10) are taken onto the half-metre cells as means of four; their edge steps match
  the slope and their lowest heights are 106 to 188 m (no -1e10 through).
- **Bavaria** joins `dgm1-local` (its tiles `<e>_<n>.tif`, CC BY 4.0, "Bayerische
  Vermessungsverwaltung – www.geodaten.bayern.de" as its terms ask, with "Daten bearbeitet"),
  each cell by the states' outlines (Bayern, relation 2145268, added): Kahl and Alzenau on A2's
  east margin now come from Hesse's and Bavaria's DGM1 with no GLO-30.
- **Eltville's box** now reaches south over the river to the other bank and west to 8.085 E: the
  Königsklinger Aue and the Mariannenaue's east end are in (12.7 km²).
- **Wetterau** stays the square round 1 took from the census (east of Nidda: 4 turbines, 2 ground
  solar arrays, fields, orchards).
- A first import read only lower-case zip entries at a zip's root and so took Frankfurt's,
  Offenbach's and Nidda's ground from GLO-30; caught by the source names in the projects and
  fixed before any picture (af7a6d5e).

**Built twice, pooled** (`tiles-build.ts --until 8`, `tiles-build-3d.ts`, `tiles-build-layers.ts
--workers 6`; core, map and cells included so the tiled page runs): every tile file identical in
all seven samples (106 to 597 files a sample); the manifests differ only in their build times.

**Automatic checks** (bench/gallery-checks.ts, logs under `gallery\checks\`):

| Sample | km² | MB/km² | Seams (cut meshes, terrain ground) | Things off the ground (over 3 m off their set's height) |
|---|---|---|---|---|
| Frankfurt centre | 4.4 | 10.2 | no step | lamps 0.4 %; one stop's shelter 11 m under the ground at Willy-Brandt-Platz (probably at the U-Bahn platform's level, out of sight); footbridge posts on decks |
| FRA and the Kreuz | 12.9 | 3.6 | no step | lamps and signs 4 to 9 % (on the interchange's bridges, up to 25 m); signals 5 m down (underpasses) |
| Höchst and Griesheim | 11.8 | 6.0 | no step | lamps 0.6 % (a bridge, 11 m) |
| Eltville | 12.7 | 4.0 | no step | lamps 0.5 %; trees 0 % over 3 m (598,000) |
| Niedernhausen | 6.1 | 4.2 | no step | lamps 0.9 % (the A 3 and the viaduct) |
| Großer Feldberg | 4.0 | 1.4 | no step | trees 0.3 % (rock and steep cuts) |
| Wetterau | 4.0 | 0.6 | no step | none |

The on-the-ground check measures each instanced thing's base against the terrain grid under it,
ungraded; things on bridges, decks and graded road beds stand off it by design, so the share is a
pointer for the pictures, not a failure. Bridges, tunnels and flat water have no automatic check
yet; they are judged in the pictures. The budgets are near round 1's (1.3 to 8.5), Frankfurt
at 10.2 against 8.5 (this round counts every file on the host, the core, map and cell files
too). The `places` layer (place tints, never drawn
in 3D: D41) is still built and is up to 22 % of a sample's bytes (Höchst 15.4 of 70.8 MB,
Frankfurt 7.6 of 44.8): worth dropping from the pilot's build unless the owner wants the tints.

**Pictures** (bench/gallery-shots.ts, GPU, 1600 × 900; `pictures\gallery-r2\<sample>\`
`<view>-tiled.png` and `<view>-app.png`, views `street`, `300m`, `3km` round the sample's subject
and `anchor1` to `anchor5` at its named places: 49 tiled, 49 app). The tiled page waits at each
pose until its wanted tiles are in and shown; the app until its canvas is complete. At first the
app gave no Höchst pictures: after the switch to 3D its page stayed busy past 8 minutes, twice.
The cause (found on `claude/stage1-tile-ground`, be8224cb, picked here): the app's terrain water
cut the Main's outline to grid cells, leaving edges that double back along a cell's side, on
which the polygon clipper never returns; the ring is now cleaned of repeated and collinear points
first. With it the app's Model view opens Höchst and gave its 7 pictures in 162 s, the weir, both
water levels and the lock channels drawn.

**Attribution on the tiled page.** The page lists the data's notices together in its lower right
corner, each a link to its licence: the OSM notice, then each terrain model the place's grid was
made from. The texts are the licences' own: Hesse's dl-de/zero-2-0 asks for none, so its line
names HVBG and the licence; Rhineland-Palatinate's terms ask for "©GeoBasis-DE /
LVermGeoRP<year of retrieval>, dl-de/by-2-0, www.lvermgeo.rlp.de [Daten bearbeitet]" (2026, and
"bearbeitet" since the grid is resampled); the Copernicus WorldDEM-30 licence (art. 6 b) asks
adapted data for its "produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus
Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all
rights reserved". The traffic manifest, each pack and the release carry them (`credits`);
Eltville's pictures show OSM, Hesse and RLP.

**Key check: lawns where open on terrain.** Confirmed. Between the houses of Eltville,
Niedernhausen and Frankfurt the terrain ground is lawn green with yard trees, not round 1's one
beige, in the tiled build as in the app (main's be236f9a through the stage-0 merge).

**One defect, every river sample: no water on terrain in the tiled build.** Round 1's rule was
that on terrain the app draws no water bodies and the ground colours and lowers them, so the tiled
build wrote no water tiles there and its ground skips the water footprints (as the app's does
under its water). Main now draws the water on terrain (the Rhine and the Main with their
reflections in the app pictures), so in the tiled build the Rhine, the Main and the lock channel
are holes showing the sky colour, with the riverside buildings' mirror images showing through
(the "town in the river" in Eltville's pictures). Not fixed here: `claude/stage1-tile-ground`
(87447a86, "the water on terrain, near and far, cut from the app's whole water") does exactly this,
and its merge brings it; the river samples are re-pictured after that merge.

**Not yet tiled, arriving with the other step-3 branches** (drawn in the app pictures, absent in
the tiled ones; no verdict on them here): wind turbines and ground solar (Wetterau), power lines
and pylons (FRA, Höchst, Wetterau), structures (the Feldberg's 116 m mast, cranes, chimneys),
weirs and lock gates (Höchst), plumes, the monorail (FRA), rail cuttings' opened ground.

**Verdicts** (against round 1: the tiled build matches the app at street and 300 m views, the
terrain right, no seams, identical bytes):

| Sample | Verdict | Why |
|---|---|---|
| Frankfurt centre | fail until the water merge | towers, station hall, Taunusanlage, lawns and the 3 km view match the app; the Main is a hole |
| FRA and the Kreuz | pass | terminals, aprons, the interchange's ramps and the forest match; power lines come with their branch |
| Höchst and Griesheim | fail until the water merge | the industrial park with its tanks, Griesheim, the footbridge and the barrage's piers match the app; the Main and the lock channel are holes, so the two water levels (drawn in the app) cannot be judged in the tiled build; the app's allotments have sheds the tiled ground lacks |
| Eltville | fail until the water merge | the town on its slope, vineyards, lawns and both islands (forest) match; the Rhine is a hole; the terrain is now all DGM1 (Hesse and Rhineland-Palatinate) |
| Niedernhausen | pass | the town on its slope with lawns, the Theißtalbrücke over the valley, the A 3 and the tunnel portals match; the app's forest thins away from where it opened (round 1's known difference) |
| Großer Feldberg | pass | summit, towers, buildings, rock and forest match; the 116 m mast comes with the structures branch |
| Wetterau | pass | fields in their colours, tree rows, woods and the farm match; turbines and solar come with their branch |

**For the owner's later look:** the three river samples after the water merge (the main session
re-pictures them); whether the pilot keeps the `places` layer; the street views, where the tiled build matches the app but for the app's
parked cars and new objects.

## Wind turbines and ground solar (planned 2026-12-21, before the pilot)

The owner asked for both before the pilot. Neither is drawn today: the app's query fetches no
`power` tags (census: every `power=generator` and `power=plant` is dropped). In the pilot box:
467 turbines (456 mapped as points), 101 solar parks (`power=plant` + `plant:source=solar`, 94
outlines), about 6,100 solar generator outlines, most of them on roofs.

**Where it is built.** It is an app feature for every place, not a tiled one: a task branch from
main, reviewed by the owner like any other. The tiled build picks it up through the Stage 0 merge
and draws it through its existing layers (one addition for turbines, below). It does not wait on
the merge, and building it does not merge anything.

**The import** (src/importers/osm, the query's `queryVersion` bumped):

- Turbines: `power=generator` + `generator:source=wind`, as points (a way's centre where mapped
  as an outline). Hub height from `height` (OSM's hub height for turbines), rotor from
  `rotor:diameter`; where untagged, both from `generator:output:electricity` by a small table
  (0.6 MW about 65 m hub and 45 m rotor; 3 MW about 120 m and 115 m), else 120 and 115 m.
- Ground solar: `power=plant` + `plant:source=solar` areas, and `power=generator` +
  `generator:source=solar` areas that are not on a roof: not tagged `location=roof` or
  `generator:place=roof`, and not inside a building outline (the census found a warehouse roof
  array tagged as neither). Single solar points (house roofs) stay dropped; roof panels are a
  later question.

**The schema.** Ground solar needs no change: a land cover kind, `solar` on the `landuse` class
(the `sub` key is already free, src/importers/osm/land-cover.ts). Turbines need one: a new
`ContextPoint` value `wind_turbine` with its hub height and rotor diameter (`heightM` exists;
`rotorM` is new), and the land cover contract in docs/architecture.md gains `solar`. A schema
change needs the owner's approval before it is made (CLAUDE.md).

**Drawing** (src/render3d, every style):

- Turbines: instanced, a tapered tower, nacelle, hub and three blades, white in every style
  except the model's own palette; the rotor faces the scene's wind and turns slowly with its
  speed. They are 100 to 200 m tall and seen from 20 km, so they are not near-only: the tiled
  build carries them on the 2 km ground grid (a few hundred instances in the pilot, a few kB),
  and far views draw the tower and a still rotor.
- Ground solar: from any distance a land cover pattern of dark blue-grey rows along the area's
  long axis (as vineyards take theirs); near the camera, 3D panel tables (tilted about 25°,
  south-facing, on legs, in rows) placed as the crop plants are, and kept out of roads, paths and
  buildings.

**Checks.** Importer tests on the tagging (a ground park, a roof array tagged and untagged, a
turbine with and without heights); the Wetterau sample (4 turbines, 2 small arrays) plus two new
small samples chosen from the census: a wind farm cluster and a large solar park (10 ha or more);
pictures in the app and tiled, as in round 1, for the owner to mark.

**Effort.** About two days of agent work, the turbine model and the panel tables most of it.

## Lab step 3, first half: power lines, structures, landforms and turbines by tile (2026-12-21)

The cost census put A2 at about 18M triangles at near detail, 16M of them power lines: every
lattice tower drawn at its near model (about 2,600 triangles) and every wire (32). Four layers on
the 2 km ground grid (loaded out to 12 km, or 1.5 times the camera's distance), each built from
the app's render3d code with each object in the one tile that owns it
(`src/tiled/layers/{power,structures,landforms,turbines}`, tests `tests/tiled/tiled-objects.test.ts`):

- **power**: the place's `powerLayout` and `yardLayout` made once; supports by their foot, one
  instance set a model (the model's key and parameters in the tile, as the app draws a key with
  its first support's model), wires by their middle (the app's instance attributes), yard boxes
  by their yard. The view keeps one geometry a model at each level for every tile: the app's near
  model within 1.2 km of the camera, its far model to 3 km, beyond that a new distant model
  (`distantSupportGeometry`: a square frustum body and one bar an arm, 40 to 60 triangles; a pole
  none). Wires fade out over 2.4 to 3 km (a `reachM` uniform, 1e9 in the app: unchanged), and a
  tile wholly beyond 3 km draws none.
- **structures**: the place's `structureInstances` made once (masts stand on the whole place's
  roofs), each tile building its own with `buildStructures`; one geometry a shape for every tile,
  the app's within 1.5 km and a far shape beyond (`farShapeGeometry`: the round shapes in 6 to 10
  sides without rings, collars and flues, a tenth of the triangles or less; plain shapes as they
  are). Guys and braces as the app's 1 px lines.
- **landforms**: a cliff whole to the tile of its middle vertex, rocks by their point, each tile
  building its own with `buildLandforms`; boulders as instances of the three shared rock shapes.
- **turbines**: the sites by their tower; each tile a `Turbines3D` of its sites, the parts and
  material shared by every tile (`turbineParts`).

The host leaves a geometry marked `userData.shared` undisposed when a tile goes, and does not
count it in the tile's bytes. An empty level is hidden, so its shape reaches the GPU only when a
tile needs it.

**Measured** (node, the views' own instance counts per pass, no shadow passes), on a 24 by 23 km
objects-only box round Hanau and Staudinger (742 supports, 10,464 wires, 283 structures, 58
rocks, 9 turbines; flat; `osmium` from the pinned extract):

| | Triangles | Geometry MB on the GPU |
|---|---|---|
| App, everything at near detail | 2.03 M | 6.5 |
| App with its own far switch, camera over Staudinger | 0.65 to 0.75 M | 2.3 to 4.1 |
| Tiled, 400 m over Staudinger | 0.26 M | 3.1 |
| Tiled, 1.5 km | 0.19 M | 2.5 |
| Tiled, 6 km | 0.07 M | 0.8 |
| Tiled, 12 km over the box's middle | 0.08 M | 1.0 |

The four layers' tiles are 0.27 MB gz for the box (instances, not meshes). On the GPU at the
Staudinger sample (3.6 by 3.1 km, full build, headless Chromium, renderer counts with shadow
passes) the layers add 194 k triangles and 57 draw calls at 500 m, 26 k and 58 at 7 km.

**On the global grid** (after Stage 1): the four layers take their tile square from the build
context (z14, about 1,442 m at Lübeck, 1,569 m at Frankfurt) and the power view its tile's side
from the manifest. Power and structures prepare each shard from the features near it alone
(`prepareArea`): power lines whose box comes within 1 km of the shard's square, whole (a support
or wire the shard owns depends on the lines through the supports at its spans' ends, each within
half a span; spans rarely reach 2 km), structures and buildings within 200 m (a mast stands on the
roof that holds it). A test builds by shard on z14-sized tiles with a shard edge through the
Karben substation and gets the whole place's bytes; with no margin it fails. The 24 km Hanau box
on 4 shards gives exactly the app's 742 supports, 10,464 wires, 7,570 yard boxes, 283 structures,
58 boulders and 9 turbines; 8 workers and one process write the same bytes (1,300 cache files).
Landforms and turbines need no shard work (each object is its own).

Not done here: water bodies, whose tiles are cut geometry of their own with no shape to share.

## Stage 3: the pilot's geometry

**Area A2**: 5,909 km², about 4.0 million people, from OSM administrative boundaries.

Counties and county-level cities (admin level 6, OSM relation in brackets): Frankfurt am Main
(62400), Offenbach am Main (62695), Wiesbaden (62496), Darmstadt (62581), Mainz (62630), Hanau
(535895), Main-Taunus-Kreis (62382), Hochtaunuskreis (62566), Landkreis Offenbach (62715), Kreis
Groß-Gerau (62656), Landkreis Darmstadt-Dieburg (62704), Wetteraukreis (62519),
Rheingau-Taunus-Kreis (62746), Landkreis Mainz-Bingen (62632).

Main-Kinzig municipalities (admin level 8): Maintal (535888), Niederdorfelden (535889), Schöneck
(535890), Nidderau (535891), Bruchköbel (535894), Hammersbach (535892), Großkrotzenburg (535940),
Neuberg (535893), Erlensee (535896), Rodenbach (535899), Langenselbold (535898), Ronneburg
(535897), Hasselroth (535901), Gründau (535927), Freigericht (535900), Gelnhausen (535928),
Linsengericht (535929).

**Shards touched** (z10 x/y, 19, three fully inside): 533/346, 533/347, 534/346, 534/347,
534/348, 535/345, 535/346, 535/347, 535/348, 536/345, 536/346, 536/347, 536/348, 537/345,
537/346, 537/347, 537/348, 538/345, 538/346. Only the L0 tiles touching the area plus a 2 km
margin are built, about 7,000 km². The densest shard, 536/346 (Frankfurt, Offenbach, Bad
Homburg), may need 30 to 60 GB and is measured first.

**Build.** One command, about 70 independent jobs (one shard and one group of layers each), run in
parallel as far as memory allows. Estimate on a 64-core, 256 GB machine: about an hour, 17 to
25 CPU-hours in all; on the laptop, about a day.

### The import (2026-12-21, `claude/stage1-a2-import`)

`bench/a2-import.ts` turns the pinned extract into one project per shard, laid out as the Lübeck
region's (core and 2 km tiles, gzipped: what `tiles-build-3d.ts` and `tiles-build-layers.ts` open
with `--project`), under `cityflows-scratch/a2/projects/<unit>/` on the lab server.

- **Input.** `a2-shards-261215.osm.pbf` (the 19 shards cut from `germany-261215.osm.pbf`),
  filtered once by osmium to the app's query of version 17 (`bench/osm-pbf.ts`; where the query
  ANDs two tags the filter keeps the wider set and the importer's own tests decide), each unit cut
  from that with osmium's smart strategy (whole ways and multipolygons) over its slippy-tile
  square grown by 1 km, written as OSM XML without metadata. Never public Overpass.
- **One frame.** Every unit is imported with the local frame's origin at lon 8.68, lat 50.11
  (`ImportOptions.origin`, bulk path only), so all units' coordinates are one frame and a tile
  square of `src/tiled/grid.ts` is the same numbers in every unit. The scale error depends on
  latitude alone: at most about 1 % at A2's south and north edges (49.61 and 50.51 degrees). The
  bulk path's side cap is 40 km (a z10 shard with its margin is about 27 km).
- **The import** is the app's (`importOsm`, bus stops on, flat roads) over the unit's square plus
  margin, with `demandArea` = the unit's square (the margin's buildings are drawn but house
  nobody) and `keepPieces` (the road network's pieces apart from the largest stay: z11 1071/695's
  Ried east of the Rhine has no bridge inside the unit and lost every road without it). Terrain:
  `dgm1-local` (agent C's reader: Hesse's and Rhineland-Palatinate's DGM1 by the states' outlines,
  GLO-30 in the gaps) on the frame's 10 m lattice over the import box, so neighbours' grids share
  their cells. Then the showcase project as the Lübeck region's (population at 0.054 a counted
  resident, generated bus and rail lines), sharded into 2 km tiles.
- **Ownership** (one rule in every unit, so neighbours agree): a road belongs to the unit whose
  square holds the middle of its centre line, a place, car park or context feature to the one
  holding its centre. `shard.json` beside each project lists what the unit owns, its **edge
  nodes** (where an owned road meets a neighbour's, by OSM ID, with the neighbour's key) and the
  roads and places within 400 m of its edges for the seam check (`a2-import.ts seams`).
- **The pool**: units in child processes, largest extract first, the next started as one ends
  while the machine keeps 24 GB free and the run's estimate (0.1 GB a MB of extract) stays under
  its cap; two pools can share a list from both ends by claiming units.

**The densest shard measured first** (z10 536/346, Frankfurt, Offenbach, Bad Homburg; 381 MB of
query extract with its margin, 25.1 km square, 734 km² imported; the bench lock held, the server
shared): the import alone took 9,579 s (2.7 h) at 18.6 GB of heap; it had grown to 55 GB resident
in the showcase step (the bus lines' compile with the walk graph) when it was stopped to keep this
work under its 100 GB. By stage: parse 77 s, geometry 692 s, signals and compiles 1,113 s, lots
1,374 s, walk 374 s, strips and exits 1,613 s, rail, tram and portals 1,702 s, airport and car
parks 835 s, final compile 1,479 s. Several stages grow faster than the area: geometry took 5.1 s
on a z12 piece of it (69 km² imported) and 692 s on the z10 (10.6 times the area, 135 times the
time); restrictions 0.5 s against 65 s. Its four z11 children together: 7,298 s, each at 5.4 to
14.5 GB (below).

**The split decision** (the plan's rule, from the measurement): a shard whose query extract with
its margin is over 120 MB is split into its four z11 children; the others stay whole. Twelve split
(536/346, 537/346, 535/347, 536/347, 537/347, 536/348, 535/346, 534/347, 535/348, 538/346,
537/345, 536/345), seven whole (534/348, 537/348, 533/346, 538/345, 534/346, 535/345, 533/347):
55 units. A whole z10 of 61 to 107 MB takes 9 to 18 minutes at 6 to 8 GB; a z10 of 381 MB would take
some 4 to 6 hours at 55 GB or more and is beyond V8's 512 MiB string for the denser shards of
Germany (the extract is read as one string).

**All 55 units** (the server shared with other agents; 9.7 CPU-hours of import in all, the
terrain pass about a minute a unit more; peak resident 14.5 GB, central Frankfurt's z11 1073/693):

| | Units | Extract a unit | Time a unit | Peak a unit | Archive (with margins) |
|---|---|---|---|---|---|
| Whole z10 | 7 | 61 to 107 MB | 545 to 1,059 s (median 788) | 6.3 to 8.1 GB | 380 MB, 4,415 km² owned |
| z11 | 48 | 20 to 191 MB | 78 to 3,739 s (median 454) | 1.8 to 14.5 GB | 1,123 MB, 7,574 km² owned |
| All | 55 | | 34,768 s | 14.5 GB | 1,503 MB, 11,989 km² owned |

536/346's four children took 7,298 s together (5.4 to 14.5 GB each) against the whole shard's 9,579
s for the import step alone. Owned in all: 836,297 roads, 2,063,293 buildings, 88,981 places,
16.9 million residents as the import counts them (untagged buildings as homes of four storeys:
about three times the real figure, as in Lübeck), 3.6 million jobs.

**The archive's MB per km² by land type** (project format, gzipped; each 2 km cell a unit owns
classed by its ground: buildings' share of its area, else the land cover under a 50 m lattice of
points; a cell carries its tile, its share of the core by the JSON of the roads, nodes, places and
car parks in it, and the population by its residents; terrain and the core's other members are
not counted here, so the sum, about 1,100 MB, is below the archives' 1,503 MB, which also carry
the margins):

| Land type | Cells | km² | MB/km² |
|---|---|---|---|
| City centre (buildings 20 % or more) | 24 | 96 | 0.51 |
| Urban (8 to 20 %) | 258 | 1,036 | 0.30 |
| Suburb or village (2 to 8 %) | 871 | 3,496 | 0.13 |
| Farmland | 727 | 2,924 | 0.039 |
| Forest | 1,120 | 4,484 | 0.031 |
| Open | 123 | 490 | 0.051 |

These are the import's archives (what the tile builders read), not the tiles: the gallery's tile
budgets were 1.3 to 8.5 MB/km².

**Seams** (`a2-import.ts seams`, 102 neighbouring pairs, roads and places within 400 m of each
shared edge): 85,592 roads seen by both sides, 85,519 byte-identical, 4 more than 1 m apart (at
most 2 m); 348 roads one unit sees as its neighbour's and the neighbour lacks (a street split for
a car park's entrance in one import and not the other, or a minor way pruned at the other's margin
cut); no place owned by both units, no resident or job in a margin. 4,580 of 4,889 edge nodes
match pairwise (between a z10 and a z11 unit the pairing is approximate); in the joined place
4,595 of 4,607 have roads of both units.

**The joined place** (`a2-import.ts join`, for the traffic build only; the geometry builds read the
units): every unit's owned entities with global ids (unit index x 10^7 plus its own), references to
a neighbour's entities pointed at the neighbour's copy by OSM key and position, a node the owner
lacks kept from the referring unit, road ends moved onto a neighbour's node where its copy sat a
fraction of a millimetre off (6), invalid references dropped (2 turn rules, 3 place and 4 car park
connectors, 2 car parks, a connector beyond a neighbour's compiled lane). 389,061 nodes, 847,696
roads, 89,525 places, 611,137 car parks, 13,634 junction groups, 2.9 million context features;
no walk graph, rail, transit or airside (they stay in the units). Its records are too large for
one core string (V8's 512 MiB), so `manifest.shards.parts` holds them in members of 50,000 entries,
read back by `openProject` before the tiles. Its compile (no walk graph) takes about 50 minutes on
one thread.

**Fixes found on the way** (each with unchanged results elsewhere): `compileWalkSteps` and the
polygon prune spread a region's links and roads into one call (a call-stack overflow on central
Frankfurt); the import's node pass looked each node up in a new array of all nodes (quadratic).

**Open:**

- OSM way 1339878632 (a closed `highway=service` + `area=yes` outline, a school bus loop south of
  Darmstadt) crashes the compile: a 15 m piece imported as a looped road is left one lane station
  and `headingAtDistance` reads past it. Left out of the pilot's extract (`DROPPED_WAYS`); a
  skipped test reproduces it (`tests/importers/bus-loop-area.test.ts`). Leaving `area=yes`
  highways out would change Freiburg's, Munich's and Wulfsdorf's bundled imports (7 such ways),
  so it is the owner's call.
- The import is not purely local: a car park's entrance can split a street in one unit's import
  and not in its neighbour's (the seam check counts such roads as lost; the join keeps the
  owner's road and drops the reference).
- Gateways (the import's places at the margin's cut) are not owned by any unit and leave the
  joined place but at its outer edge.

### Lighter trees: `vegetation-lite` (2026-12-22, `claude/a2-trees-lite`)

The `vegetation` layer was 3.09 GB over the 55 units (16 to 196 MB a pack), nearly all of it tree
records of about 18 bytes each after gzip (169 million trees: Float32 positions and sizes hardly
compress). `vegetation-lite` is an optional layer built alongside it (`LayerBuilder.optional`:
built only when `--layers` names it, packed only where built) with the same plants:

- Trees as compact records (`pack.ts` `packTreesLite`): x and z as Uint16 steps of 1.6 cm from
  the tile's corner, each in the decimetre the app's kit and tone hashes read (no tree changes kit
  or tone), height in centimetres (Uint16), crown as a byte on a 2.5% log scale, source and leaf
  as before, and the ground as an Int8 over the `terrain-heights` sample the page already has
  (decimetres to 6.4 m, then 40 cm steps to 31.6 m: over all 55 units no tree is more than 22 cm
  off its ground, 23,000 of 169 million more than 10 cm). The ground cannot simply be dropped:
  6.7% of the trees (80% of the street trees) stand on the ground graded for the roads, up to
  10 m off the terrain grid. Over all 55 units this alone (`bench/vegetation-lite.ts` transcodes a
  pack's archive) takes the layer from 3,089 MB to 1,154 MB.
- Where an area's land cover placed the trees (woods, scrub, parks, orchards, vineyards: 93% of
  the Feldberg unit's trees, 66% of central Frankfurt's), a tile carries a 2 m raster of its square
  instead (`forest.ts`): each cell the area that grows there (two where scrub overlaps a wood),
  cleared where the placement keeps plants off (roads, buildings, water, track beds, earlier
  trees' spacing, a mean crown's radius in from the edge), the areas' covers and each one's share
  of its cover's blue-noise pattern, set so that the tile has the app's count (within 2 to 3%).
  `forestTrees` places them in the builder and the page alike (a test checks the page's trees
  against the builder's to the bit, another that a wood is the same across tiles).
- The model city's groves as the cells of their 6 m grid that hold them (`groveTrees`), grown by
  the groves' own per-cell draws, now shared (render3d/groves.ts `groveCell`, `growGrove`).
- The shrubs' and flower beds' heights as Int16 centimetres over the terrain's.

| Unit | `vegetation` | compact records alone | `vegetation-lite` |
|---|---|---|---|
| Großer Feldberg, 11/1072/692 | 44.5 MB | 17.3 MB | 3.7 MB |
| Central Frankfurt, 11/1073/693 | 27.5 MB | 11.6 MB | 5.3 MB |

The first view at `&look` (50 Mbit/s, 40 ms, 60 s) took 6.0 MB of trees of 44.0 MB at the
Feldberg (1.2 MB of 39.1 MB with these two units lite: 0.9 MB of it a neighbour unit's old layer)
and 1.0 MB of 112.9 MB in Frankfurt (0.4 MB of 112.3 MB). Placing a tile's trees from it costs the
page (node's V8, after the patterns are made once a session, about 8 ms each) 5.0 and 4.6 ms a tile
on average (p95 7.7 and 9.2 ms, worst 13 and 21 ms), against 0.9 and 0.7 ms to unpack the old
records; drawing them (`buildVegetation`, unchanged) takes 8 to 9 ms. It runs on the main thread
as the old unpacking did (the traffic worker takes no tiles). The page's retained heap is the same
(197 and 253 MB against 197 and 260 MB).

The page reads `vegetation-lite` instead of `vegetation` tile by tile where a release has it
(`LayerViewModule.replaces`); `&trees=full` reads the old layer. The `vegetation` layer and its
builder are unchanged (rebuilt tiles are byte for byte the release's). The forests' trees are new
positions and sizes from the app's rules, not its own trees: the woods look the same in density,
mix and edges but no tree stands where it stood (the records do).

To build it for a release, a unit at a time: `bench/tiles-build-layers.ts --project <unit> --place
a2 --global --shards <z/x/y> --layers vegetation-lite --builder <the release's builder>` into the
release's build cache, then `bench/tiles-pack.ts --pack-only` for the unit with the same
`--builder` (the pack keeps `vegetation` too, for `&trees=full`) and `--release-only` once.

## Stage 4: the pilot's traffic

- National county-to-county flows first, then zones and trips inside the pilot; trips to the rest
  of Germany leave through boundary zones.
- Two region packs along county lines: **west** (Wiesbaden, Mainz, Mainz-Bingen,
  Rheingau-Taunus; 1,713 km²) and **east** (the rest; 4,196 km²). Their seam crosses the A3, A60
  and A66 commuter flows on purpose.
- About 4.5 million car trips on a weekday; routing with 4 congestion passes, 0.5 to 5 CPU-hours
  with a fast router; the coarse simulation about 1.5 minutes a pass; about 0.5 GB per simulated
  day.

### The A2 morning: demand and the offline traffic build (2026-12-21, `claude/stage1-a2-traffic`)

Owner, 2026-12-21: the morning peak only (07:00 to 10:00), as the Lübeck test version; any coarse
or synthetic demand will do, and no Bundesagentur für Arbeit data (its terms are unclear): a
gravity model from the population and jobs the importer derives from OSM floor area. Built on the
Lübeck region and on two clips of the A2 extract while the shards are imported.

**The demand** (`src/demand/regional.ts`, unit tests on synthetic towns and the town fixture).

1. Zones: the 31 units listed under Stage 3 (14 counties and county-level cities, 17 Main-Kinzig
   municipalities), from `a2-boundary-parts-261215.geojson` (`--zones`). A place takes the first
   zone whose boundary holds its centroid; a gateway is the outside, one zone more; any other
   place outside every zone (the 2 km margin) has no residents or jobs.
2. Zone to zone: a doubly constrained gravity model. A zone sends its persons (a home's
   population times `personsPerResident`, as `generatePopulation` counts them) and attracts by
   its jobs, scaled to the persons. The deterrence between two zones is `exp(-d / 10 km)`
   averaged over their homes and jobs gathered in 1 km squares, so a zone's pull on itself follows
   how its own homes and jobs lie (no made-up inner distance). 60 Furness iterations.
3. Places: each person draws a destination zone from its home zone's row, then a work place: in
   its own zone by the app's place gravity (jobs times `exp(-d / gravityScaleM)`), in another by
   jobs alone; a work place no car from the home can serve is drawn again among those it can
   (TASK-288's rule). Every draw is on the person's own stream (`person:<home>:<i>`, the app's
   ids), so the persons, trip ids and seeds are a pure function of the places, zones and seed,
   whatever batch (zone, shard) they are made in; `regionalPersons` takes a list of homes for that.
   Households and trips as the app makes them (`withHouseholds`, `scheduleTrips`); the car trips
   departing before 10:00 are kept.
4. The pack's manifest keeps the summary: by zone the persons, jobs, trips from and to it and
   those staying, the zone-to-zone car trips, the share staying in their zone, the mean straight
   distance, and the trips by origin and destination shard (z10 keys of `src/tiled/grid.ts`).

**Demand level.** The Lübeck region's rule: 15 % of the real residents (0.054 a resident the
import counts there, which counts 2.8 times the real figure). For A2 the bench takes
`--real-population 4000000 --share 0.15`: 600,000 persons, `personsPerResident` = 600,000 over
the residents the joined import counts. The 312 km² clip (most of Frankfurt, Offenbach) counts
1.73 million, about twice its real residents, so A2 should land near 0.05 to 0.075.

**Routes without the engine** (`src/tiled/assign.ts`, `bench/region-traffic.ts`). The Lübeck pack
took its routes from a run of today's engine (phase A, D6); at A2 that run would need the whole
lane network in one engine (13 times the Lübeck region's roads). The offline build instead:

- Ends: a connector of the origin's that lets cars out and one of the destination's that lets
  them in, picked by the trip's id among the place's own, its parking facilities' and the public
  facilities (no garages) within 400 m, as `sim/parking.ts` starts a home's cars (with the
  place's own connectors alone, a block's cars all left by one road and jammed its cell).
- Least-time trees, one per origin road to all its trips' destination roads (stopped when all are
  settled), on the car graph with the movements' penalties; a zone's road (`destination`,
  `private`) costs 120 s more to enter from outside it.
- Congestion passes (4): the core runner (`core-run.ts`, the page's) runs the morning; each cell's
  time against free flow and each exit road's FIFO wait, measured as records leave
  (`CoreObserver`, absent on the page), move the road weights by successive averages
  (1/(k+1)), and a share 1/(k+1) of the trips, picked by a hash of trip and pass, is routed
  again.
- The cells' calibration (`g` tables and exit discharge) is transferred from a place with a fit,
  by kind rather than by cell (`transferCalibration`): every fitted table's points pooled by
  accumulation as a share of the cell's storage, 8 groups, then the source's generic curve past
  them; discharge the median veh/h a lane by road class and signal at the road's end. Source:
  the core of the Lübeck region's engine-built pack (`--calibration-from
  dist-tiles/luebeck-region/core.bin.gz`; local data, as the region is). Without a calibration
  the generic curves jam: the Lübeck pack's own engine routes finish 30,828 of 41,682 trips by
  10:00 (mean 2,231 s) without its fit, all but 13 with it.
- No engine runs, so no lane is driven: no parking search, mode choice (every car trip stays a car
  trip), route noise or rerouting en route.

**Checked on the Lübeck region** (07:00 to 10:00, the core runner on each pack):

| | Engine pack (phase A) | Offline, its fit | Offline, transferred | Offline, transferred, zones of 5 km |
|---|---|---|---|---|
| Car trips | 41,682 | 44,228 | 44,228 | 44,156 |
| Done by 08:00 / 09:00 / 10:00 | 11,936 / 37,639 / 41,669 | 13,325 / 40,562 / 44,218 | 13,754 / 40,388 / 44,215 | 12,605 / 38,756 / 44,137 |
| Travel time mean, p90 | 1,067 s, 1,862 s | 1,016 s, 1,746 s | 979 s, 1,704 s | 1,224 s, 2,182 s |
| Route free-flow time, mean | 716 s | 699 s | 714 s | 810 s |
| Core gz | 2.69 MB | 2.86 MB | 2.85 MB | 3.04 MB |
| Build | 305 s (laptop; the engine's run 257 s) | 180 s | 180 s | 228 s |

The offline routes give the engine pack's travel times within 5 to 8 %, with the transferred
calibration as with the fitted one. 6 % more car trips than the engine's, which walks some by mode
choice. The hierarchical demand (5 km squares here, no county boundaries offline) sends trips
further (7.0 km straight on the mean, against 5.6 km) than the app's place gravity at 5 km. With
the trees on 8 worker threads, routes are identical to one thread's (checked each run:
`--check-serial`), 6.2 (the Lübeck region) and 7.4 (the 312 km² clip) times faster.

A fault found on the way: a record taken into a cell at the first step, before the cell clock's
first tick, started at NaN and stopped its cell's records from ever coming due (4,300 trips stuck
in one cell). The runner now ticks the clock once at the start; the Lübeck pack runs to the same
hashes at every quarter hour.

**Brake anticipation: on**, as the Lübeck region's pack was built (`bench/tiles-build.ts` asks for
it there). The offline build drives no lanes, so it changes nothing in the A2 pack; the scenario
the build records carries it on (`source.anticipation`), so a later engine-built A2 pack would
match.

**Parallel.** The run is sequential in time, so the core runner's passes run one after another.
In parallel: the route trees (8 worker threads over the road graph in shared memory, continuous
batches of about 1,000 trips cut at origin roads; identical to serial), the tiles' gzip (the same
pool). The persons can be made per zone or shard (a pure function per home), not needed so far
(40 s for the 312 km² clip). Independent sub-areas with boundary flows (the west and east packs)
are not built.

**Measured** (the shared server, 64 cores, loaded by other agents; the bench lock was held by the
A2 import, so these timings are indicative; 8 workers):

| | Lübeck region | A2 clip s1 (48 km², Offenbach) | A2 clip s2 (312 km², Frankfurt to Maintal) | A2, projected |
|---|---|---|---|---|
| Roads / cells | 36,736 / 129 | 12,130 / 40 | 59,713 / 177 | about 425,000 / 1,300 |
| Persons, car trips routed | 45,238, 44,228 | 22,015, 21,635 | 94,296, 92,607 | 600,000 at 15 % |
| Compile (no walk graph) | 100 to 118 s | 21 s | 154 s, 5.5 GB | 18 to 25 min, about 40 GB, one thread |
| Persons and trips | 13 s | 2 s | 43 s | 5 to 10 min |
| Routes, first pass | 45,231 in 5.9 s | 21,992 in 2.2 s | 94,156 in 17.2 s (serial 127 s) | about 13 min; 4 passes about 27 min |
| Core runner a pass | 3 to 6 s | 4 s | 21 to 27 s (jammed) | 3 to 5 min |
| Pack written | 6 s | 1 s | 13 s | about 2 min |
| Whole build | 180 s, 3.8 GB peak | 53 s, 1.8 GB | 526 s, 5.5 GB | about 75 to 90 min, about 45 GB |
| Core gz, a trip | 2.85 MB, 64 B | 0.91 MB, 42 B | 10.1 MB, 109 B | about 70 MB, 120 B |

The projection scales the s2 clip by A2's road ways (247,329 car-road ways against 34,745 in s2:
7.1 times) and trips (6.4 times); the trees grow with both. The clips were imported without parking
(roads, buildings, land use and turn restrictions only), so their ends gather on the blocks'
connectors and their cells jam more than A2 will with the shards' parking.

**What the A2 pack needs, and what is open.**

- Input: the A2 network joined from the shard projects (`cityflows-scratch/a2/projects/z10-X-Y`,
  the shared frame at 8.68, 50.11) as one place in the project format (`core.cityflows.json.gz`
  and its tiles), read by `--project-dir <dir> --place <name>`; the zones as above. One command:
  `bench/region-traffic.ts --project-dir <dir> --place a2 --zones a2-boundary-parts-261215.geojson
  --real-population 4000000 --share 0.15 --calibration-from dist-tiles/luebeck-region/core.bin.gz`.
- The compile was the build's longest single-threaded step; it now runs by cells on a worker pool
  (`--parallel-compile`, next section).
- **The core is too large for the page at 15 %:** about 600,000 trips of some 140 roads, 70 MB gz
  and 400 MB of route arrays once decoded. Before the A2 pack is served, one of: a lower share
  (5 % gives about 25 MB), routes coded as the index of the movement taken at each junction
  (a format change; about a third of the bytes), or the core split by region pack and half hour.
  The owner's call; the build takes the share as an option.
- The corridor (motorways, trunk roads, ramps) runs at free flow in the core runner, as in the
  Lübeck pack: the A3, A5, A66 and A661 never queue.
- Not built: trips to and from the rest of Germany beyond the gateways' (the plan's boundary
  zones), the west and east packs and their join, a fit of A2's own cells (it needs engine
  reference runs).

### The A2 compile in parallel (2026-12-22, `claude/parallel-compile`)

The joined A2 place (848,000 roads, 611,000 car parks, about 90,000 places, 13,600 junction
groups) took the first traffic runs 1 to 2.5 hours to compile on one thread, against the 18 to
25 minutes projected above. Owner, 2026-12-22: if the compile has to run again, make it parallel
and continuously batched.

**Three steps that grew with the region squared** (output identical, in the same order):

1. `addImplicitGarages` (`src/network/parking.ts`, in `compileParking`) filtered all car parks
   once per place (5.5 × 10¹⁰ tests on A2). The car parks are now indexed by place once, each
   place's in their original order.
2. `compileGroups` (`src/network/groups.ts`) scanned every road for each junction group's
   entries and exits (1.2 × 10¹⁰ on A2). The roads into and out of each node are now listed
   once; a group's entries and exits are its nodes' roads not inside it, by index.
3. `compileLevelCrossings` (`src/network/level-crossings.ts`, in the rail compile) tested every
   half-metre sample of every crossing approach (stop marking, post, gate) against every
   at-grade track's whole line. The tracks' segments are now indexed by box; a sample tests only
   the tracks with a segment within 4 m (the clearances are 3 m). On z11-1073-693 (central
   Frankfurt, dense rail) it was 88 % of `startFinish`; the whole compile went from 353 s to
   147 s, its fingerprint unchanged. The joined A2 place carries no rail, so this helps the units
   and a later Germany build, not the A2 traffic.

**`compileParallel`** (`bench/parallel-compile.ts`; `bench/region-traffic.ts --parallel-compile
[workers]`) gives `compile(city)`'s result:

- Cells without a whole compile first (phase 4's plan needs one): squares of 2 km by the
  position of each unit's first node, junction groups whole (a unit), 4 rings of halo.
- The city goes to each worker once, as v8-serialised chunks of 50,000 entries in
  SharedArrayBuffers (A2's road graph passes V8's longest string and one message's size); each
  worker builds its `cellContext` once.
- Cells in continuous batches of 4, the cells with the most nodes first; a worker asks for the
  next batch when it returns one. A cell gives its lanes as (road, lane) and its movements as
  (node, place in the node's list); once all cells are back the main thread numbers them as the
  whole compile does, then `joinCells`.
- The parking (lots' bays and circulation, roadside strips: `src/network/cell-parking.ts`, as the
  page's cell compile works it out) goes to the same pool while the main thread runs
  `startFinish`. Facilities by the cell their reach meets first (`planParking`, a run per cell);
  batches of whole cells, the most bays first, about 8 a worker; each batch reads the joined
  network of the cells its reach meets, sent once as v8-serialised SharedArrayBuffers; workers
  take batches off a shared `Atomics` counter. A read outside a batch's cells leaves that
  facility to `endFinish`, as on the page. Then `endFinish` with the workers' `ParkedWork`.

**Checked** (deep-equal of the compiled city, every node's corners and the notes as a sorted
multiset: `bench/parallel-compile-check.ts` in one process, or `bench/compile-fingerprint.ts`,
hashes per array element, for places too large for two compiles in one process):

| Unit | Parallel (8 workers) | One thread | Equal |
|---|---|---|---|
| z11-1072-690 | 11.2 s | 13.8 s | yes |
| z11-1072-694 | 45.4 s | 73.4 s | yes |
| z10-534-348 | 42.2 s | 73.0 s | yes |
| z11-1073-693 | 450.6 s (its rail, before fix 3) | 541.3 s | yes |
| z11-1073-693, after fix 3 | 101.2 s | 146.6 s | (fix 3 against the old code: yes) |

On z11-1073-693 after fix 3 the main thread's time went to `startFinish` (58 %), within it
`buildLaneSpatial` (27 %, one Flatbush over every lane segment, mostly its sort), the stops
(17 %) and the rail (10 %); the parking's serialised cells 6 %. These are the next single-threaded
steps to split if the finish dominates.

The joined A2 place: not yet checked; it needs the one-thread compile's fingerprint, whose stall
placement alone ran over 80 minutes and to 130 GB.

**Measured on the joined A2 place** (64 cores shared with other runs):

| Run | Workers | Open | Plan | Cells | Finish | Peak |
|---|---|---|---|---|---|---|
| traffic3 (no parked stalls) | 24 | 398 s | 53 s, 3,018 cells, 28 chunks | 421 s | 81 s, stopped by 2 parking errors before the stalls | 147 GB |
| traffic4 (no parked stalls) | 16 | 354 s | 54 s | 415 s | over 80 min of stall placement on one thread, then stopped | 130 GB |
| fingerprint run | 6 | 338 s | 47 s | 389 s | not reached | 69 GB |
| traffic5 (parked stalls) | 8 | 396 s | 51 s | 436 s | | |

- traffic5 stalled after the join: with a run per cell, `planParking` allocated an array of
  every cell's count for each of A2's 423,000 lot groups and strips, and on the 78 GB heap the
  collector took 69 % of the main thread for over 20 minutes. One array is now reused
  (`src/network/cell-parking.ts`, same picks); the plan on the joined place takes 11 s (lot groups
  1.8 s, `planParking` 9.4 s; 21,202 lot groups, 401,743 strips). Serialising cells into shared
  buffers on that heap ran at about 27 MB/s with no collections.
- The 2 parking errors: a joined place's car park kept mapped portals whose connector the join
  dropped (`--drop-refs`). `dropDanglingPortals` (`bench/joined-place.ts`) now drops them on open.
- Memory: a worker holds the city, about 5 GB on A2; the main thread about 26 GB of city plus the
  network. 8 workers suffice: the cell stage took as long on 6 workers as on 24, so it is bound
  by something other than the pool (not yet known; the largest cells or the main thread's
  receiving of parts).

**The hand-off and the finish made fast** (2026-12-22, `claude/a2-compile-par`). Of traffic7's
83.5-minute compile, two steps ran on the main thread alone: the hand-off of the cells to the
parking workers (12.5 min) and the finish after the parking (`endFinish`, 55 min). Profiled on a
9-unit joined place of central Frankfurt (`a2-sub`, 226,882 roads, 244,685 lanes, 24,244 places,
421 cells), 8 workers:

- The hand-off was v8-serialising every cell's joined network on the main thread, 70 % of it in
  the collector on the large heap. A cell worker now serialises its part (lanes and movements as
  keys) into a SharedArrayBuffer itself; the main thread deserialises it for the join, as it
  received the structured clone before, and keeps the bytes; a parking worker numbers the parts
  it reads with the shared lane and movement starts (`numberPart`, the join's own numbering).
  What is left of the hand-off is `planParking`, the cells' extents and the profiles.
- The finish was the parking egress (`src/network/parking-egress.ts`), in `compileBayDepartures`
  and `warnAboutConnectivity`: for each access zone a bay or connector stands in,
  `zoneThresholds.latest` built a Float64Array of every lane (and `zoneCoreDelta.delta` four more
  arrays of every lane), and the compile kept the first. Work and memory went as zones × lanes,
  and three quarters of the time was the collector. A zone's stations are now the base's with a
  map of the lanes its spread changed (`LaneStations`), grown on one reused array and put back;
  the delta's arrays are reused from zone to zone (each call puts back the last). On A2 (886,096
  lanes, 7 MB a zone) these arrays were most likely the 150 GB of traffic7's 194 GB that was not
  heap: on the test bed the main thread's array buffers grew from 0.9 to 10.7 GB during the
  finish (about 5,000 arrays of 2 MB). The same function serves the serial compile and the
  engine's egress (`src/sim`).
- `startFinish`, which runs beside the parking, spent two thirds of its time in
  `populateStops`' `bandTouches`, testing every segment of every field line against the waiting
  car's box; a segment beyond the band's half width from the box's bounds is now skipped.
- A parking worker numbers the parts in place; the pool is let go once the parking is back,
  before `endFinish`.

Before: five runs of the code as it stood; after: three runs (the machine shared, so a few
seconds either way):

| Test bed, 8 workers | Before | After |
|---|---|---|
| Cells (workers ready to joined) | 72 to 85 s | 66 to 72 s |
| Hand-off (join to parking sent) | 100 to 115 s | 3.7 to 3.9 s |
| `startFinish` (beside the parking) | 120 to 136 s | 45 to 49 s |
| Parking (sent to back) | 132 to 148 s (its end seen after `startFinish`) | 92 to 99 s |
| Finish (parked to finish) | 370 to 437 s | 17 to 19 s |
| Compile in all | 779 to 849 s | 247 to 265 s |
| Peak RSS of the compile (process) | 33.9 to 34.9 GB | 36.0 GB, 36.1 GB |
| Array buffers when the finish ends | 10.7 GB | 0.9 GB |
| RSS when it returns | 31.7 to 33.0 GB | 28.9 to 29.4 GB |

The peak is now in the parking (main thread and 8 workers, each with the city), about 1 to 2 GB
over before: the parts' bytes exist from the cells on, and the workers start the parking straight
from the cells with the heaps those left. Before, the test bed's peak was the parking too, but
the finish grew by the zones' arrays (10 GB here, as zones × lanes); on A2 that growth was most
of the peak, so the A2 peak should fall to about the parking's (not measured here).

The serial `compile` of the test bed now takes 739 s (peak 14.5 GB: no workers' cities).
Checked by `bench/compile-fingerprint.ts` (which now hashes a field past V8's longest string a
piece at a time, and prints each lap's memory): every parallel compile after equals the parallel
compile before, field by field and in the notes, and equals the serial `compile` after. Unit
tests: `numberPart` (in place and after a v8 round trip), every Sindelfingen zone's stations
against a fresh pass (the module's `CITYFLOWS_EGRESS_CHECK`), `bandTouches` against the full
search.

Left on one thread: opening the place (6 min on A2), the plan (48 s), and the main thread's
receiving of the cells' parts, which bounds the cell stage (the main thread spends it
deserialising, 65 %, and collecting, 35 %, and the workers wait on it for their next batch about
40 % of the stage, so more workers do not help; the parking cannot start before the join, as it
needs the whole network's grade profiles); `startFinish` and the
parking now run side by side, the parking (8 workers) the longer; `endFinish`'s remaining
17 s (`compileBayDepartures`' nearest lanes, `compileVisibleParking`) is linear.

**On the joined A2 place** (2026-12-23, `bench/compile-fingerprint.ts --parallel 8`, started
with 207 GB free; other runs took up to about 90 GB during it): the compile took 16.6 minutes
against traffic7's 83.5, its result `ok` with the same parking (62 batches of 2,411 cells'
facilities; 27,791 lots, 401,743 strips), and peaked at 123.6 GB against 194 GB, in the parking
(main thread and 8 workers), 94.5 GB when it returned (traffic7: 194 GB).

| A2, 8 workers | traffic7 | After |
|---|---|---|
| Plan | 48 s | 48 s |
| Workers ready | 39 s | 43 s |
| Cells | 350 s | 345 s |
| Hand-off | 752 s | 31 s |
| `startFinish` (beside the parking) | 468 s | 267 s |
| Parking (sent to back; slowest worker) | 534 s (427 s) | 446 s (403 s) |
| Finish | 3,283 s | 80 s |
| Compile in all | 5,010 s | 996 s |

Of the 16.6 minutes, the main thread alone has the plan, the workers' start, the cells'
receiving, the hand-off and the finish (about 9 minutes); the parking on 8 workers is the longest
stretch (7.4 minutes) and would shorten with more workers. Its result is not checked against an earlier A2 compile (none was
fingerprinted; the serial compile needs more memory than the machine had spare); the test bed's
checks above stand for it.

### A2 results (2026-12-22, lab server)

What the pilot measured, end to end, on the 64-core, 256 GB lab server. All runs local; the release
was uploaded to R2 by the owner.

**Geometry.** 55 units (7 z10 shards, 48 z11), builder `5d71c3761742c9fa`, `bench/tiles-units.ts`
8 units at once, each unit's layers on a pool. 49 units in 6.5 h; 4 units failed their compile
(`connector_invalid`) and were rebuilt after dropping those connectors (3.6 h, alongside); the two
central Frankfurt units hung 5 h in clipper on terrain ground and were rebuilt in about 20 min
after the fix (`cleanRing` in `cropRings`). Wall time about 7 h (02:15 to 09:03).

**Release.** 55 packs, 28 layers, 28.4 GB; 21.0 GB hosted (the place tints, hidden by default,
left out). The units' squares cover about 12,000 km² (7 × 634 + 48 × 158), so 1.75 MB/km²
hosted. By layer: ground 7.0 GB, vegetation 3.1, buildings (3d) 2.9, water and far water 2.8,
ground-near 1.1, street 1.05, ground cover 1.0, roofs 0.7, the rest under 0.4 each. The ground
(terrain meshes painted by land use) is a third of what is hosted and of a first view.

**Join.** One place, `a2-joined` (852 MB project, `join --skip-compile --no-features
--drop-refs`): 847,696 roads, 886,096 lanes, 89,525 places, 2,860 traffic cells.

**Traffic** (morning 07:00 to 10:00, 5 % of 4.0 million residents, `bench/region-traffic.ts`,
run 7): 128,773 car trips, 99.7 % done by 10:00, mean trip 26 min; 160 MB gzipped in 5,877 files
(core 35.7 MB). 3 h 20 min in all:

| Step | Time | Threads |
|---|---|---|
| Open the joined place | 6 min | 1 |
| Compile: cells | 7 min | 8 |
| Compile: hand the cells' facilities to the parking workers | 12.5 min | 1 |
| Compile: parking | 9 min | 8 |
| Compile: finish | 55 min | 1 |
| Cells layout | 5 min | 1 |
| Population (zones, matrix, persons) | 48 min | 1 |
| Schedule | 23 min | 1 |
| Routing, 4 congestion passes | 17 min | 8 |
| Assign to cells | 20 min | 1 |
| Encode | 15 min | 1 |

Peak memory 194 GB, in the compile. On one z10 unit with more persons per km² than A2 (11,611),
population takes 0.5 s and schedule 0.9 s, so their A2 time grows with the place (89,525 places,
many zones), not the persons: not yet profiled at A2 size (that needs the 194 GB compile first).

**Bugs the pilot found and fixed** (all on `claude/a2-integration`): the release refused packs whose
frames differ only in their boxes; clipper hung on box-cropped terrain rings that double back;
joined-place writes overflowed V8's string limit (parking geometry kept in parts, features
dropped from the join); compile errors were hidden (only the first three diagnostics printed);
mapped parking portals outlived their dropped connectors; two quadratic finishing steps
(`addImplicitGarages`, `compileGroups`) and the rail level crossings' search; the parking plan's
collector stall; routing workers refused `--max-semi-space-size`.

**Serving.** On r2.dev the page lost layers to the host's refusals (429, rate limited) because a
failed read was never asked again; reads are now asked again (in fetch and in the loader, with a
growing pause), and the panel counts the host's answers. `--open-bundles` packs each pack's
archive openings into one file a group: the Feldberg view's requests fell from about 700 to 383
for the same 45 MB. Near buildings draw with a quick program while the full one compiles (9 s
under ANGLE). The owner still saw missing terrain on r2.dev on several devices after the retry
fix (open; `check.html` in the staged site reports what a host and device do).

**What it says about Germany** (357,600 km², about 30 times A2's built area):

- Hosted: about 630 GB at A2's 1.75 MB/km², against the 260 GB estimated. A lighter ground and
  vegetation format (prototyped next) is the main lever.
- Geometry: about 7 h wall for A2 on this server, so about 9 days for Germany at the same rate,
  less once the failures above are gone; it parallelises by unit across machines.
- Traffic: one joined place for Germany is out of reach as built (A2's compile alone peaked at
  194 GB). Germany needs traffic per region with the combine rule (Stage 5), and the single-thread
  steps above (compile hand-off and finish, population, schedule, assign, encode: 2.9 h of A2's
  3.3 h) parallelised or made linear first.

**The single-thread traffic steps made linear** (2026-12-22, `claude/a2-demand-par`). Profiled on
a quarter of A2 (nine central Frankfurt units joined: 226,882 roads, 244,685 lanes, 24,244 places,
657 cells, 51,469 persons, 51,331 car trips, one pass), each step was dominated by work that grew
with the place squared, not with the persons:

- Population: the car-service check of each drawn work place (`carService`, TASK-155/283)
  searched all the region's lanes once a home (its car's stand off the public lanes, in a private
  garage or pocket) and once a work place (its exits with every public car park's): 305 of 310 s.
  `reachAcross` now takes the search of each large strongly connected part of the public lanes,
  and the common exits' search, whole, and searches only the few lanes beyond them; gateways'
  departures and arrivals and seeds in small parts go the same way.
- Schedule: `eventTrips` filtered all places twice for every place, events or not (50 of 56 s).
  The agenda's school, shop and leisure draws, which filtered every place a person, now draw by
  bisection when the weights are integers (none here: no chains in this scenario).
- Encode: each cell's detail package filtered all lanes, movements and nodes (84 of 91 s).
- Assign: no superlinear step; its time is the routing (8 workers) and the core runs.

The same place, the same compiled state (`region-traffic.ts --state-cache`), old and new code one
after the other: population 338.5 s to 4.8 s, schedule 27.6 to 1.0 s, encode 33.3 to 9.7 s,
assign 96.3 to 91.9 s (routing 76.8 and 74.4 s of it). The packs are the same, all 1,081 files
(1,080 tiles and the core by their bytes, the manifest but for its timings and the order its files
are listed in, which is the pool's finishing order), from the cache and from a full run (open and
compile included: 948 s in all). Peak memory is the compile's (32 GB); the demand steps hold
16 GB. For A2, with the work now linear in the place: population and schedule under a minute,
encode about half a minute, assign about 19 min (routing 17 min on 8 workers, the four core runs
70 s); the four steps about 20 min instead of 106. Still single-threaded: the cells' layout
(`partitionCells`: 5 min on A2, 18 s here, so growing faster than the place; not profiled at A2
size: it bisects by max flow, and a corridor unit no road joins to a cell searches all nodes),
the open and the compile's finish; and the core runs, a simulation in step order.

**The cells' layout made linear** (2026-12-23, `claude/a2-cells-par`). `partitionCells` on the
same quarter of A2, profiled on its compiled state alone (`bench/cells-time.ts`, which times the
partition, `cellLayout` and `roadNet` and hashes each): 6 of its 9.6 s were the minimum cuts, and
it grew as the place to the power 1.4 (2.8, 5.0 and 10.4 s on boxes of 96k, 149k and 245k
lanes). Each bisection ran Dinic's method four times on the whole set, the sources and sinks (the
outer 70 % of the set's lane-km) joined to the super source and sink by infinite arcs, so every
phase's search crossed them; and the phases grew with the set's width. Now:

- The flow runs on the band between them only, each band unit joined to the source by the sum of
  its edges to sources and to the sink likewise (no minimum cut separates a source from the super
  source, so both extreme minimum cuts are unchanged); a phase's search stops at the sink's level,
  and a path goes on from its first filled arc. The capacities are whole numbers, so the cut's
  value is exact whatever the order of the augmentations, and both extreme cuts are the same for
  every maximum flow.
- The order along each direction is worked out once for every unit (by projection, then index);
  a set's order is a sort of whole numbers instead of a sort with a comparison function.
- A bisection's scratch is allocated once for the whole partition, not per call (with the
  compiled state loaded, 14 GB of heap, the old partition took 14.5 s against 9.6 s without it).
- A corridor node no road joins to a cell takes its nearest ordinary node from a grid (the same
  node: the nearest by `Math.hypot`, the first in node order on a tie) instead of a scan of every
  node. On the places measured here it is rare (1 node on the quarter, 38 on a box of it that cuts
  motorways, none on two single units); on A2, whose edge is long and rural, it was not measured.

The result is the same: the partition's levels, corridor and units and the layout hash alike before
and after on the quarter, on three boxes of it and on two single units (z10-538-345,
z11-1073-693), and a unit test checks the new cut against the old Dinic on random graphs. The
quarter's traffic pack (`region-traffic.ts --state-cache`, one pass) is the same with the old and
the new partition, all 1,081 files (the manifest but for its timings); its "cells" lap (the
layout and `roadNet`, with the collector's first full pass over the loaded state in it) went from
18.3 to 10.1 s. The
partition on the quarter: 9.4 to 10.4 s to 2.8 s (slim state), 14.5 to 3.8 s (old and new in one
process on the full state); boxes of 96k, 149k and 245k lanes 1.1, 1.6 and 2.8 s, now linear;
z10-538-345 (21k lanes) 0.45 to 0.18 s and z11-1073-693 (59k lanes) 2.1 to 0.65 s (`cellLayout`,
warm). Of the 2.8 s, the cuts take 1.2 s, the bisection's own work 0.5 s, the rest is building the
unit graph and the roundabout rings. `roadNet` is 1.4 s and linear. For A2 (3.6 times the lanes)
about 10 s for the partition and 5 s for `roadNet`, the "cells" lap about 15 to 20 s instead of
286 s; the old code's growth alone predicted about 60 s for the partition, so the rest of A2's
286 s was probably the collector on its 43 GB heap or the straight-line scans, which are both gone.
Not parallelised: at that size it is under 1 % of the traffic build, and a pool would need the unit
graph sent to workers for a saving of seconds.

**The lite release (2026-12-23).** Both lighter layers built for all 55 units (`ground-raster`
45 min, 4 units at once; `vegetation-lite` about 1.5 h, 4 at once) and packed beside the others
(release `4a697d6a` online, 30 layers, the same traffic). The page reads `vegetation-lite` where a
pack has it (`&trees=full` for the old trees) and the raster ground only when asked
(`&ground=raster`, or `&ground=hybrid` for the mesh within 1 km). First view, 60 s at 50 Mbit/s,
the same `look`: Feldberg 47.3 MB (old release) → 42.3 (lite trees) → 31.6 (hybrid) → 27.1 MB
(raster); Frankfurt centre 116.7 → 116.5 → 101.9 → 92.0 MB, where the buildings dominate. Hybrid's
JS heap at Frankfurt was about 630 MB against 350 MB. Packing units in parallel lost packs from
`latest.json` (14 of 55 listed); fixed by updating it under a lock.

**A2 traffic after the night's fixes (2026-12-23, `claude/a2-integration` a878be1d, run 8).** The same
command and settings as run 7: 45 min in all instead of 3 h 20 min, peak RSS 96 GB instead of 194
GB, and every file of the pack byte-identical to run 7's (5,877 files hashed; the manifest holds
timings). Open 5 min; compile 15 min (was 83.5); cells 37 s (was 5 min); population 40 s (was
48 min); schedule 3 s (was 23 min); routing, 4 passes on 8 workers, 19 min; assign in all 22 min;
encode 71 s (was 15 min). What is left is routing (more workers: `--workers`, now up to the
machine's cores) and the open.

Routing on more workers gives the same pack: on the quarter of A2 (cached state, 2 passes) 8 and
24 workers wrote identical files (1,080 hashed), pass 0 in 76 s against 35 s and assign in 155 s
against 90 s. On A2, `--workers 24` should bring routing from 19 to about 9 min and the build to
about 35 min.

**Frame time (2026-12-23, `claude/a2-frame`).** What a frame of the tiled 3D view costs, and what
was cut. Lab server (RTX A5000 shared with another agent, headless Chromium on ANGLE Direct3D 11,
1600 by 900, pixel ratio 1, vsync and the frame rate limit off), `bench/tiled-frame.mjs`: the time
between frames, the main thread's time in the frame's callbacks, the GPU's time by pass (timer
queries), and a frame's draws and triangles, over 6 s from 60 s after opening, medians of page
loads. Views: Frankfurt centre (`look=8.68,50.11`: 0.6 px/m, pitch 55°, 1.8 km from its target),
Großer Feldberg (8.457, 50.232), Eltville (8.12, 50.03), and Frankfurt across the city (the same
target at 0.37 px/m and pitch 20°: 1 km up, looking north).

Before, at Frankfurt centre: 38 ms a frame, 36 ms of it on the main thread, 22 ms on the GPU (the
scene 16, the shadow map 4.7, the drawn style's frame passes together under 1 ms); 1,872 draws and
18.5 M triangles, 4.9 M of them the shadow map's. The frame was bound by the main thread, and that
by the draws: three's work a draw (some 10 µs: the program, its uniforms, the vertex state) and as
much again in the GPU process. Half the resolution changed neither the GPU's time nor the frame.
Each part turned off in turn: the shadow map 12 ms (426 draws); the layers' instanced meshes
(street furniture, shrubs, roof props, the rail's fittings: a mesh a kind a tile) 10 ms; the street
layer 427 draws, 5 ms; rail-near 444 draws (528 level crossing parts, a mesh each), 4.5 ms of the
GPU's; vegetation 311 draws, 4 ms; the ground mesh's 3.9 M triangles 4 ms of the GPU's, in few
draws. On the main thread outside three: placing the cars 5 ms (on terrain each car's ground height,
most of them outside the heights tiles held and so a search of every tile held) and working out the
tiles wanted 3 ms, both every frame. Both passes also looked a program up again some 170 times a
frame: three's one depth material for plain and instanced casters alike, and the sign faces,
transparent and double-sided, drawn twice each.

The changes, all on by default:

1. Less work a draw and a frame: instanced casters draw into the shadow map with their own depth
   material (with and without colours); the sign faces in one pass (`render3d/street.ts`, the main
   app's too: planes, so the same picture); a transit tile's opaque parts alike merged into one
   mesh; the tiles wanted worked out at most every 100 ms while the camera moves and every 250 ms
   while it stands; the ground's height from the last tile asked.
2. While the camera stands and nothing joins, the shadow map drawn again every n frames, n one for
   each 600 m from the camera to its target, at most 4 (every frame below 600 m): from 1.8 km a
   car's shadow lags it by a pixel or so (the map's texels are 1.6 m there).
3. An instanced mesh whose largest piece would be under a pixel across at its nearest not drawn,
   nor its shadow (some 150 draws at Frankfurt's first view).
4. The tiles' instanced meshes of one kind (material, shape, shadows, order, layers) drawn as one
   instanced mesh across the tiles (`tiled/instance-pool.ts`), made again from its members'
   instances as it holds them when they come and go; the style pass leaves the meshes no camera
   draws (`render3d/style-pass.ts`); the cars out of the view (50 m round it, for their shadows)
   not placed.

A frame's median (and 95th percentile), the main thread's and the GPU's median, ms; a frame's draws
and triangles with the shadow map drawn; three page loads each (two for step 1):

| View | Before | After step 1 | After all |
|---|---|---|---|
| Frankfurt centre | 37.9 (51) / 35.6 / 21.6; 1,872, 18.5 M | 26.3 (40) / 25.6 / 15.1; 1,655 | 24.1 (32) / 22.6 / 12.2; 901, 18.6 M |
| Großer Feldberg | 19.8 (34) / 18.9 / 11.5; 718, 13.6 M | 12.7 (18) / 12.4 / 9.8; 711 | 10.3 (15) / 9.8 / 9.6; 419, 13.7 M |
| Eltville | 24.3 (35) / 22.9 / 14.9; 974, 21.3 M | 15.8 (34) / 15.2 / 13.9; 958 | 12.0 (17) / 11.6 / 11.3; 530, 22.2 M |
| Frankfurt across the city | 49.1 (66) / 48.7 / 29.7; 2,978, 22.3 M | 44.9 (53) / 42.1 / 24.4; 2,493 | 27.9 (44) / 27.6 / 15.4; 1,507, 20.6 M |

Run to run on the shared GPU the same build varied by 2 to 6 ms (Frankfurt centre before: 34.0,
37.9, 39.5). The GPU's median after all is a frame without the shadow map (it is drawn every third
frame there); its time a frame with it is about 3 ms more. The GPU's geometry is the same (430.6 MB
at Frankfurt centre, as the loader counts it); the pools hold a copy of their instances' matrices
besides, some 14 MB there (some 210,000 instances). The triangles grow by up to 0.9 M where a pool,
whose bounds are its members', is no longer culled tile by tile, in the shadow pass most.
Turning (6° a second about Frankfurt centre's target, two loads each) the frame gains less: 54.6
(p95 103) ms before, 43.0 (p95 95) after, the main thread 45.6 to 34.9 ms, 2,226 draws to 1,266.
While the camera moves the shadow map and the water's reflection are drawn every frame, tiles
come in and the pools are made again; the frames over 90 ms are those. With the main thread four
times slower (CDP's CPU throttling, `--cpu-throttle 4`, a laptop's CPU's stand-in; one load each),
Frankfurt centre went from 288 to 157 ms a frame.

Pictures at the same poses before and after (`E:\cl_github\cityflows-scratch\pictures\proto-frame\`:
`<view>-base.png`, `-v3.png` with steps 1 to 3, `-v4.png` with all, `-diff-*.png` maps of what
changed, `crop-*.png` side by side): the share of pixels off by more than 16 of 255 is 0.04 to
0.15 %, against 0.04 to 0.06 % between two loads of the same build (the cars move; the panel's
numbers), at Frankfurt centre, across the city, at 1.2 and 3 px/m, at Feldberg and at Eltville;
what differs is the cars and specks of a pixel.

Opt-in, `&scale=0.5` to `1`: the frame at that share of the device's pixels; `&scale=auto` lowers
it, to half at the least, while the GPU's time a frame (timer queries where the browser has them)
is over 25 ms, raises it under 12 ms and undoes a step that did not help. Softer
(`fra-scale75-v4.png`, `crop-fra-scale75.png`: 26 % of the pixels off by more than 16), so not the
default; on this GPU it changes nothing (25 ms a frame at 0.75 as at 1: the frame is not bound by
its pixels), on a laptop's integrated GPU it is the lever for the fragment shading (the Model
style's building program and the frame target's 4x multisampling at half float).

Next, by what is left: the draws are still most of the frame. The layers' plain meshes, a mesh a
material a tile (ground-near nine a tile, water four, the curbs, footbridges), are some 3 ms at
Frankfurt; fewer materials a tile in the build (colours in the vertices) would join them. While the
camera moves the shadow map and the water's reflection are drawn every frame: a shadow map of the
still casters kept and only the cars drawn over it, and the reflection at a lower rate or size,
are the next cuts for a moving view. For a laptop's GPU the triangles count more than here: the
ground mesh's 3.9 M at Frankfurt (the raster ground, `&ground=hybrid`, for the tiles beyond the
first kilometre), and the shrubs and roof props by size classes in the build, dropped by distance.
three's uniforms a program (the drawn style's dozens, uploaded at each program change) could go in
uniform buffers, in the shared code. And a measurement on a real laptop: this server's GPU cannot
stand in for an integrated one, and SwiftShader is not one either.

**The lite release, format 2 (2026-12-23, 08:20).** The raster ground rebuilt in format 2 for all 55 units
(the build cache now keys a layer by its tiles' format) and the lite release packed again; online
`tiles/a2-lite`, release `d2887011`, 21 GB, beside the release as built (`tiles/a2`). With the
night's page (frame-time work merged), first 60 s at 50 Mbit/s: Feldberg 48.5 MB (as built) →
34.8 (`&ground=hybrid`) → 29.1 MB (`&ground=raster`); Frankfurt centre 117.9 → 104.3 → 93.0 MB.
Frankfurt in hybrid: 18.7 ms a frame (median), 11.7 M triangles.

## Stage 5: proving the combine rule

1. Rebuild the west shards alone; their tiles must match the full build byte for byte.
2. Run the traffic as one pack and as west plus east joined; measure the join against its budget
   and how many routes the fixed-inside-a-pack compromise gets wrong.

## Estimates

| | Pilot A2 | Germany, one day |
|---|---|---|
| Geometry build | 17 to 25 CPU-hours | 400 to 800 CPU-hours |
| Routing and simulation | 1 to 6 CPU-hours | 12 to 120 CPU-hours |
| Hosted | about 5 to 8 GB | about 260 GB |
| Wall time | about 2 hours on a 64-core machine | 2 to 3 days |

Measured on A2 (2026-12-22, "A2 results" above): geometry about 7 h wall on the lab server; the
traffic 3 h 20 min; hosted 21.0 GB (1.75 MB/km² over 12,000 km² of units), so about 630 GB for
Germany at that rate.

These extrapolate from Lübeck and may be off by a factor of 2 either way; the gallery and the
pilot replace them.

## Decided on 2026-12-21

1. Hosting: public Cloudflare R2 under the ODbL when a release is made (attribution shown, the
   derived data offered under the ODbL); nothing is uploaded until the owner says so. The
   gallery and the owner's tests run locally.
2. Build machine: the owner's lab server, for a one-time build (no monthly rebuilds for now).
   The gallery builds on the laptop.
3. Router: our own, in TypeScript, partition-based (CRP or customizable contraction
   hierarchies) on our own network, with cells aligned to the shards.
4. Stage 0 scope: all the code goes to main; the Lübeck region data stays out of git (a script
   fetches and builds it, and tests that need it skip without it); the traffic cells' schema
   change is approved; Lübeck's full load stays as a developer option; the streamed mode keeps
   clock, speed, 2D and 3D, camera, Look, Show and a Develop panel, and turns editing, the flight
   board, the inspector and the data panels off with the reason shown.

## After the merge, for the owner to decide

- Airports: one always-on airport tile for aircraft, ground vehicles on the usual traffic tiling.
- Cheap stand-ins for details that disappear at distance.
- The main app's building shader compiles slowly (open, found on the A2 page, 2026-12-22): the
  Model style's near building program (context.ts `buildingMaterial` with the style's window grid
  and facade styles, style-looks.ts) takes 8.6 to 9 s to compile under ANGLE's Direct3D 11 on the
  lab server, measured alone; with its window grid held constant 1.2 s, with the window grid, wall
  style and facade all constant 0.2 s (its far variant 0.2 to 0.3 s). The tiled page works round it
  (its near buildings and guessed roofs draw without the window grid until the full program is
  ready, `claude/a2-quick-buildings`); the main app still waits for it. Slimming that code (or
  splitting it into variants by facade kind) would fix it for both.
- Rhine-Ruhr as the scale and congestion test, then Germany.

## The raster ground, a prototype (2026-12-22, `claude/a2-ground-lite`)

The `ground` layer on terrain is the terrain's mesh cut by every land use edge: on A2 6.97 GB of
the release (70 to 315 MB a unit, 1 to 13 MB a z14 tile), 16 to 36 MB of a first view, and in
the city the largest share of the view's GPU memory (10 tiles, 142 MB, 3.9 M triangles at
`look=8.68,50.11`). The prototype draws the same ground from two rasters a tile, off by default:

- Layer `ground-raster` (`src/tiled/layers/ground/raster*.ts`), built beside the others on the
  `ground` grid: the graded ground's heights at the 10 m terrain grid's nodes round the tile
  (`cityHeights`'s, as the mesh has them, not the bare `terrain-heights`: the roads lie on the
  graded ground), centimetres as residuals of a planar predictor (Int16); a 1 m class raster of
  the terrain ground's areas (`terrainGroundAreas`, painted in their draw order at each pixel's
  middle, Uint8 or Uint16), with a small table (colour, `surfaceIndex`, `coverAxis`, how ragged
  its edges are); class 0 for the terrain's holes (water, the rail's cuttings, past the ground);
  the rail's earthwork slopes as the mesh layer has them. 2.7 to 6.4 MB a z11 unit, 13.5 to
  14.9 MB a z10 one; 272 MB for all 55 units against 6.97 GB (26 times less).
- The view (`raster-view.ts`) draws each tile with one shared grid shape a size (every node
  within 1.2 km of the camera, every second to 2.5 km, fourth to 5 km, eighth beyond), lifted in
  the vertex shader from a height texture and kept to the tile's square, and coloured in the
  fragment shader by the ground material's own code (`groundMaterial`, so the land cover, grass,
  grain, weather and drawn styles are the mesh's): the class with the largest bilinear share of
  the four pixels round a point, an edge roughened by a noise where both sides are soft land
  cover, the four colours blended further off, the holes dropped where half the four pixels
  are holes, steep open ground tinted to wooded bank by the normal.
- Built for all 55 units (`bench/tiles-build-layers.ts --global --layers ground-raster`, one
  process a unit, 1.5 to 20 minutes each, most of it opening the unit and laying out its rail
  and allotments, as the mesh ground's build does too).
- The page asks for it with `&ground=raster` (raster everywhere) or `&ground=hybrid[:m]` (the
  mesh ground for the tiles within m of the target, 1,000 m by default, the raster beyond). A
  release without the layer, or a pack without its tile, draws the mesh. Without the flag
  nothing changes.

Not drawn as the mesh: the land cover's soft bands (8 m fades between fields; the noise stands
in), the excavation banks and level floors round buildings on a slope (the buildings stand on the
terrain), thin features close by (a 1 m pixel; a forest track scallops at street height). The
shapes of land use edges are otherwise the same at every distance tested.

Measured (lab server, RTX A5000, headless Chromium, 1600 by 900; the full release with the layer
in every pack; first view `look=<lon>,<lat>`, 50 Mbit/s and 40 ms emulated, 60 s):

| First view | all bytes, mesh / raster / hybrid | ground layer, mesh / raster / hybrid |
|---|---|---|
| Großer Feldberg 8.457, 50.232 | 44.4 / 30.5 / 35.0 MB | 16.5 / 1.3 / 4.8 + 1.3 MB |
| Frankfurt centre 8.68, 50.11 | 113.4 / 87.6 / 98.9 MB | 35.5 / 1.0 / 11.6 + 1.0 MB |
| Eltville 8.12, 50.03 | 61.2 / 40.6 / 53.8 MB | 21.6 / 1.1 / 13.4 + 1.1 MB |

At the same views (after 40 s; vsync off; three poses: the first view at 0.6 px/m, 2.5 px/m and
10 px/m), the ground layer's GPU bytes (its geometry and, for the raster, its textures) and the
triangles its shown tiles draw:

| First view | ground GPU MB, mesh / raster | ground triangles, mesh / raster | frame median, mesh / raster / hybrid |
|---|---|---|---|
| Großer Feldberg | 59.6 / 38.5 | 1.81 M / 0.13 M | 14.9 / 16.6 / 16.9 ms |
| Frankfurt centre | 142 / 28.1 | 3.93 M / 0.07 M | 30.4 / 35.6 / 33.9 ms |
| Eltville | 83.6 / 40.6 | 2.50 M / 0.12 M | 20.3 / 20.7 / 21.6 ms |

The whole view's GPU geometry falls by 20 to 90 MB (Frankfurt 431 to 340 MB) and its drawn
triangles by 1 to 3 M (18.4 to 15.2 M). The frame time does not follow: on the shared GPU the same
view varies by 3 to 10 ms from run to run, and three alternating runs at Frankfurt gave the mesh
34 to 47 ms and the raster 36 to 46 ms (a variant without the hole test 39 to 46 ms; one with a
single class fetch, or none, no faster). The raster costs about what it saves: its fragment work
(the class lookups, the hole test, which also costs a tile with water its early depth test)
against the mesh's triangles. Not a frame-time win, then, but not a loss beyond the noise.

Recommendation: the raster ground for the far tiles now (`&ground=hybrid` made the default, the
mesh within 1 km of the target): the near view stays exactly as it is, the far ground's bytes and
GPU memory fall by 95 %, and a first view saves 7 to 15 MB. Raster everywhere saves 14 to 26 MB a
first view and would let a release drop `ground.pmtiles` (6.7 GB of A2's hosting), but first: the
land cover's soft bands (a fade, not only a ragged edge), the scalloped tracks close by, and a
check of the forest-floor shading on steep slopes in the Taunus, where the raster looked faceted
inside the long tower shadows of the Feldberg (geometry and normals match the mesh's to 5 mm and
0.4 degrees; not resolved). Neither mode makes frames faster.

**The raster ground, second pass (2026-12-23, `claude/a2-ground2`).** The five things the first pass
left worse than the mesh, and the hybrid mode's heap. Pictures under
`cityflows-scratch/pictures/proto-ground2/` (mesh, the raster as it was, and as it is now, at the
same pose). Format 2 of the layer (`extra.version`), built for 15 units round Frankfurt, the
Feldberg and Eltville:

- `classes.d`: each pixel's distance from its middle to the nearest edge of an area (or hole, or
  the ground's bounds), 0 to 1.5 pixels in 15 steps, kept only where a neighbour has another class
  (raster.ts `edgeDistances`). The view packs it with the class in one 16-bit texel (12 bits of
  class: A2's tiles have at most 1,295) and takes the edge where the four pixels' distances,
  signed by class, cross zero: a straight edge comes out straight between the pixels.
- `bands.b`: the land cover's soft bands, rasterised from the very band pieces the mesh's cut
  uses (cover-edges.ts `terrainBands`, a `pieces` visitor added), every second pixel: the band's
  area (12 bits) and its `coverEdge` (4 bits), the area's own texels next to its band at 1; mown
  edges and bands under 2 m wide are left to the classes' edges (raster.ts `bandRaster`). The view
  blends the band's area over the point's by `cfCoverFade`, as the mesh's band draws over the
  ground under it, by running the ground material's colour code twice (and, in a drawn style, the
  style's base colour code twice: style-looks.ts `rasterBandBase`; the model city recolours the
  ground from `vSurfaceIndex`, so a blend of the material's colour alone did not show there).
- A page that knows only format 1 draws a format 2 tile as before (it reads neither array); this
  page draws format 1 as before, and refuses a later format (its earthworks only, one warning).

What it fixed:

1. Soft bands: fixed. The fields, meadows and woods fade into each other as the mesh's do, the
   same noise and widths (`feld3/cmp-summit.png`, `feld3/cmp-meadow.png`).
2. Tracks at street height: fixed. A forest track at 12 px/m is straight-edged, as the mesh's
   (`feld2/cmp-track1.png`; `feld1/cmp-edges-fields.png` at 2.5 px/m).
3. Buildings on slopes: nothing to fix that shows. The mesh's top surface and the raster's differ
   by more than 20 cm on 12.8 % of a Königstein tile, all of it inside building footprints (the
   excavation floors; `hdiff-koenig-crop.png`; 0.2 % at the Feldberg); the buildings stand on their
   lowest ground and hide it. Low side views of Königstein's slope look the same (`feld3/cmp-side.png`).
4. The Feldberg's facets: fixed. The shared grid had no `normal` attribute, so three made the Lambert
   material flat-shaded (WebGLPrograms `flatShading`): each 10 m triangle lit by its face normal,
   which the low morning sun shows as facets, darker in the shadows where only the sky's light by
   the normal is left. A normal attribute (the vertex shader makes the real one) is the fix
   (`feld1/cmp4-summit.png`, `feld1/cmp4-koenig.png`, where the facets looked like shadows).
5. The textures in the budget: they were counted already (`userData.gpuBytes` in the loader's bytes);
   now from each texture's bytes as made, the bands' included.

The hybrid's heap (`performance.memory.usedJSHeapSize` after a collection, Frankfurt `look`):
mesh 281.5 MB, hybrid 344.5 MB, all of the difference ArrayBuffer stores (V8's own heap 86 MB in
each). Two causes: the raster tiles kept their pixels in JS after upload, and those under the
mesh ground, never drawn, were never uploaded at all: now a tile's textures go to the GPU ahead
of drawing (8 MB a frame) and let go of their pixels (those under the mesh now take GPU memory
instead of heap); and the ground grid's budget (160 MB of
tiles by their manifests' bytes), which the mesh ground filled, now has room for other
ground-grid layers' farther tiles (rail 3 tiles to 10, built-density 3 to 11, road heights 1 to
7, water-far 4 to 8): drawn, not wasted, and left as they are. Format 2 at the same view: 336.4 MB
in hybrid, 323.1 MB raster everywhere, with tiles twice the size.

Measured (as before, the release with the 15 units rebuilt; frame medians from two alternating
rounds of 8 s each, mesh, hybrid and raster in turn, the GPU shared):

| Frankfurt `look` | mesh | hybrid, format 1 | hybrid, format 2 | raster, format 2 |
|---|---|---|---|---|
| JS heap after GC | 281.5 MB | 344.5 MB | 336.4 MB | 323.1 MB |
| ground GPU MB (mesh + raster) | 142 | 44.8 + 28.1 | 44.8 + 50.2 | 50.2 |
| raster tiles' bytes (8) | | 0.68 MB | 1.71 MB | 1.71 MB |
| frame median | 40.7, 40.7 ms | | 42.4, 42.7 ms | 42.6, 42.1 ms |

| Feldberg `look` | mesh | hybrid, format 2 | raster, format 2 |
|---|---|---|---|
| JS heap after GC | 221.0 MB | 217.1 MB | 216.9 MB |
| ground GPU MB (mesh + raster) | 59.6 | 16.5 + 93.9 | 93.9 |
| frame median | 19.2, 19.1 ms | 20.4, 19.6 ms | 20.6, 16.8 ms |

The cost of format 2 is bytes: the 15 units' raster grew from 66.0 to 199.5 MB (3.0 times; the
edges' distances are 55 % of it), so all of A2 would be some 820 MB against the mesh's 6.97 GB; a
tile on the GPU is 6.3 MB (4.9 MB of classes and edges, 1.2 MB of bands) against 2.5 to 4.9 MB
before, which in the Taunus is more than the mesh's 4.3 MB a tile (in the city 14 MB). So a tile
farther than 2 km from the camera now draws from every second pixel's class alone (its bands
kept, no edges' distances: a raster pixel is half a screen pixel or less there), 1.8 to 2.5 MB on
the GPU, and nearer than 1.5 km makes its full textures anew from its file's bytes, which the
page keeps for the raster tiles only (0.2 to 0.3 MB each; `LayerTile.gz`). The pictures do not
change (`coarse2/cmp-v3-v4.png`); the raster ground's GPU memory at the Feldberg (format 2 with
the coarse level, `group.userData.gpuBytesNow` summed): 58.8 MB at the `look` (93.9 without it;
the mesh 59.6), 54.9 MB at 2.5 px/m, 49.5 MB for 25 tiles at 0.35 px/m (156.5 without), and in
hybrid 16.5 + 58.8 MB; at Frankfurt's `look` 37.2 MB (50.2 without), with the JS heap at 338.3 MB
in hybrid and 324.9 MB raster everywhere (the kept bytes add 2 MB). The loader's budget still
counts a tile at its full size.
Rebuilt with `bench/tiles-build-layers.ts --global --shards <z/x/y> --layers ground-raster` and
packed with `tiles-pack.ts --pack-only`, as before (a unit in 1.5 to 15 minutes, as format 1).
At 2.5 px/m the frames are the same within a millisecond (Frankfurt 24 to 25 ms, the Feldberg 13
to 14.5 ms in every mode); at Frankfurt's overview the raster is 1.5 to 2 ms slower. The pictures
at Frankfurt (2.5 and 10 px/m) and in Eltville's fields (`elt/cmp-vines.png`) show no difference
from the mesh.

Recommendation: build format 2 for all 55 units and make `&ground=hybrid` the default; the
raster beyond 1 km now draws what the mesh draws (bands, edges, shading), the first view keeps
most of its saving (the raster's bytes are some 1 to 3 MB of it), its GPU memory is the mesh's or
less, and the JS heap is the mesh's but for the farther tiles of the other ground-grid layers the
freed budget lets in. Raster everywhere looks as good at every pose tried and would let a release
drop `ground.pmtiles` (6.7 GB); before it becomes the default, a look at street level for the
ground's thinnest lines (the 0.45 and 0.7 m tram and path ribbons, narrower than a raster pixel,
which the mesh near the target still draws in hybrid). Neither mode is faster.

## Zoomed out: pictures for the coarse levels, the region's names (2026-12-24, `claude/a2-zoomed-out`)

The owner, on the tiled view: the full data shows at the nearest level, but the levels above it
look below grade, and the place names are gone once the camera is a little way out. Pictures
under `cityflows-scratch/pictures/zoom/`: `before/` and `after2/` at the same poses
(`<place>-z<px a metre>-p<pitch>.png`, the view's stats in `*-stats.json`; `b85-`, `b10-`, `a10-`
the straight-down and 10° poses), `zoomout/` a zoom out from 2 to 0.02 px/m in eleven steps a
second and a half apart, `app/` the app's own Freiburg, `cal/` the colour fits.

**The survey** (the A2 lite release, 1600 by 900; Frankfurt's centre, the Großer Feldberg,
Eltville and the region's middle; px a metre at the target, pitch 55° unless said; 85° and 10°
too):

| px/m | what draws | what was wrong |
|---|---|---|
| 20, 6 | near tiles (3 to 6 blocks), far tiles round them, no coarse tile | nothing new: street names, the place-labels layer's names where large enough |
| 2 | near tiles (5 to 8), far tiles beyond 2 km | street names few; no place names (a demand place's name is 8 m on the ground: under 10 px below 1.25 px/m) |
| 0.6 | near tiles (18 to 25) within 2 km, far tiles to 12 km, the detailed ground (10 mesh tiles, the budget's) | no names at all: the street names are too small on the ground, the places' too |
| 0.2 | far tiles only (the camera over 5 km up), the detailed ground as far as the ground grid's budget reaches, the L2 tiles' ground filling the rest | the fill was 98 m cells of one colour each, blended at the corners: blurred green and beige blobs under the far buildings, paler and bluer than the detailed ground beside them; the Main at Frankfurt and the Rhine at Eltville holes showing the beige plain (their `water-far` tiles fell out of the budget); no names |
| 0.06 | 29 to 30 L2 tiles whole, 3 to 7 refined near the camera (detailed there) | the whole view the 98 m raster: blocky, flat, beige speckles in the woods (cells whose middle hit no area), the cities beige blots, the roads mostly under the coarse ground (their heights the real ground's, the mesh the 98 m cells'), the rivers light grey; a hard seam where the detailed strip begins; no names |
| 0.02, 0.012 | 90 to 110 L2 tiles and 2 to 19 L3 | the same raster, coarser; no names |
| 0.2 to 20 at 10° | far tiles to 12 km on the L2 fill, L2 and L3 beyond | the blobs under the far buildings to the horizon |

The app's Freiburg (`app/`): one city, its whole detail at every zoom (its far layer is the whole
city), the stations as chips and the stops as icons at every zoom; nothing beyond its square. The
tiled view draws no station chips and, before this, no names of the region's places at all: its
place names are the demand places' (shops, schools, squares) and the landforms' from the
place-labels layer, sized for street level.

**What changed** (no unit is built again: the packs are as they were; the join makes all of it):

1. **A picture of the ground in every coarse tile** (`src/tiled/coarse-ground.ts`). The join
   (`bench/tiles-pack.ts --release-only`, `joinCoarse`) paints each L2 tile's ground, 256 by 256
   texels (24.5 m), from its own pack's tiles, a pack a worker thread (8 at once): the
   `ground-raster` classes (each texel the mean of 16 points, each point the mean of the 1 m pixels
   in its square, so a path a metre wide is a faint line, not a dotted one), over them the
   `water-far` surfaces, then the `far` layer's roads in their vertex colours and its buildings'
   roofs in the style's flat and pitched roof colours. A texel no point covers (a rail cutting)
   takes its neighbours' colour, then its cell's. The classes' colours are turned by two gains in
   linear light, the land cover's (0.39, 0.44, 0.14) and the other ground's (0.45, 0.42, 0.34):
   fitted, three rounds, on pictures of the same straight-down views (0.25 px/m) drawn with the
   detailed levels and with `&coarse=only` (new: the L2 tiles never give way, to compare), outside
   the near tiles' trees (`cal/`; after the fit the mean colours are within 2 to 10 of 255 of the
   detailed ground's, the Feldberg's woods 127, 125, 62 against 123, 125, 64). The alpha is the
   texel's share of water. L3 and L4 take their children's pictures down four times (in linear
   light). The bytes are kept to multiples of 4 (6 bits a channel: a third less to gzip). The L2
   tiles with their pictures go into the join's archive too, and the page reads them there
   (`release.ts`). The view (`coarse-view.ts`) draws the picture as a mipmapped texture on the
   coarse ground's mesh, a material a tile; the water by its share, as albedo, from #4b5a6a seen
   from above to #8d94a1 as the view lowers (the water layer's surface from 0.2 px/m: 82, 92, 100
   from above, 155, 151, 151 low), so it matches the near water whatever the style's light; the
   roads' ribbons and the buildings' boxes lie on that mesh's own height (they were on the real
   ground's, which the 98 m to 1.6 km cells cut through). A coarse tile lets go of its file and its
   picture's pixels once on the GPU.
2. **The region's names** (`src/tiled/place-names.ts`). The settlements (`place=city` to
   `hamlet`), the summits of 250 m and more, and the railway stations (`railway=station` or
   `halt`, not the underground's) of the pinned snapshot, cut from it with osmium and written by
   the join into `join/place-names.<hash>.json.gz` (`--place-names <osm>`; A2: 3,924 names, 63 kB:
   6 cities, 127 towns, 231 suburbs, 1,395 villages, 83 quarters, 280 hamlets, 220
   neighbourhoods, 1,142 summits, 440 stations). The labels' hub (`layers/labels/view.ts`) adds
   them to every set it places, before every other label. They lie on the ground as the others do
   but take their size on screen from their kind (`emPx`, a new optional candidate field: 24 px a
   city, 19 a town, 16 a suburb, 15 a village, 14 a quarter or summit, 13 a hamlet, neighbourhood
   or station) and show over a band of map scales at their own depth (`minZoom` to `maxZoom`,
   fading in and out over 30 %): a city from 0.003 to 0.4 px/m, a town 0.01 to 0.8, a village
   0.025 to 1.2, a suburb 0.04 to 1.2, a quarter 0.12 to 1.6, a hamlet 0.12 to 2.5, a
   neighbourhood 0.3 to 2.5, a summit of 800 m from 0.012 and each 100 m lower from twice as near
   (up to 0.8, where the place-labels layer's own summit names take over), a main station (its
   name says Hauptbahnhof) from 0.015 and the others from 0.15, both to 8. Within a kind, by
   population (a summit by height). A tilted view so shows the larger places on its far ground and
   the smaller ones near, as a map's names do. They are not hidden by the buildings in front, nor
   placed where they lie at under 12° to the view (a smear towards the horizon of a low view), and
   their boxes are a third of their height at least, so the far ones do not stack. The labels now
   always draw in the look's overlay (they waited for a street labels' tile before).
3. **The far water and the built density with their ground** (`view3d.ts`): a ground tile kept
   keeps its `water-far` and `built-density` tiles past the ground grid's budget (the ground has
   a hole where the water is: the Main and the Rhine showed the plain from 0.2 px/m; without the
   density the model city's lawns spread over the built-up land), and both are asked for in the
   ground's class (`release.ts layerClass`).
4. **The built density of several units** (`layers/decks/view.ts`): the view replaced its texture
   with each unit's grid as their tiles came in, so a view over several units had the density of
   one (the others lawns). With a second grid it now keeps a window of 2,048 texels round the
   target at the first grid's cell (about 27 km for A2's units), filled from every block in and
   laid again as the target leaves its middle half; one grid (a place's folder) as before.

**Costs** (lab server, headless Chromium on the shared RTX A5000, 1600 by 900, a fresh page a
pose: its tiles' bytes over 45 s, the GPU geometry the view counts, frame medians still and
moving, vsync off; `zoom-tools/measure.mjs`; before is the a2-lite release and its page, after
this release and page; the Feldberg's before from the first round, its second failed):

| pose | tile bytes, before / after (coarse; far water) | GPU geometry, all (coarse) | frame, still / moving |
|---|---|---|---|
| Frankfurt 0.6 | 110.4 / 111.0 MB (2.47 / 2.81; 0.76 / 1.70) | 416 / 418 MB (9.4 / 12.2) | 25.6 / 25.4, 49.9 / 48.9 ms |
| Frankfurt 0.06 | 142.0 / 144.0 MB (9.18 / 11.08; 3.12 / 5.08) | 133 / 135 MB (38.0 / 54.7) | 45.8 / 44.9, 60.5 / 64.4 ms |
| Feldberg 0.06 | 22.6 / 22.4 MB (5.82 / 7.48; none) | (26.8 / 42.7) | 25.8 / 27.6, 28.8 / 31.8 ms |
| Eltville 0.2 | 87.2 / 99.2 MB (2.24 / 2.79; 0 / 11.12) | 168 / 186 MB (9.6 / 14.3) | 7.3 / 7.9, 7.5 / 8.4 ms |
| region 0.012 | 14.2 / 15.8 MB (1.16 / 2.83; none) | (10.8 / 19.5) | 73.1 / 73.2, 99.8 / 99.2 ms |

- The pictures: some 1.5 to 2 MB more a far view, 0.35 MB of GPU memory a coarse tile (256 by
  256 RGBA and its mipmaps; 34 tiles at 0.06 px/m, 17 MB). The far water kept with its ground:
  up to 11 MB and 18 MB of GPU memory more at Eltville from 0.2 px/m, where the Rhine was a hole.
- Frames: within the shared GPU's noise (3 to 10 ms between runs of the same view).
- The names' placement, when the camera settles: 79.5 ms at Frankfurt's 0.6 px/m with them
  (15,852 candidates) against 84.2 ms with the same page on the old release (11,928): no cost
  that shows; 10.6 to 14 ms at the far views, where there was nothing to place before; making the
  set (`apply`) 0.3 to 1.2 ms. The JS heap after a collection showed no change that the runs
  agree on (one pose ranged 148 to 444 MB over the three pages).
- Hosting: the join's coarse archive is 60.0 MB (was 1.3 MB): 42.5 MB of it the packs' L2 tiles
  copied, some 16 MB the pictures (6 bits a channel; 22 MB at 8); the names 63 kB. The join paints
  the 304 L2 tiles in 68 s on 8 worker threads (234 s on one), the same bytes.

**To make a release with all of it** (every A2 pack as it is; the join alone, some 4 minutes):

```
osmium tags-filter E:/cityflows-data/osm/a2-shards-261215.osm.pbf \
  n/place=city,town,village,suburb,quarter,neighbourhood,hamlet n/natural=peak n/railway=station,halt \
  -o <root>/place-names-261215.osm
node --experimental-transform-types --import ./bench/register.ts bench/tiles-pack.ts --release-only \
  --root <root> --traffic E:/cl_github/cityflows-scratch/a2/traffic/a2-morning --open-bundles \
  --place-names <root>/place-names-261215.osm
```

The prototype is `cityflows-scratch/a2/proto-zoom/tiles/a2-zoom` (a2-lite's 55 latest packs and
its traffic hard-linked, the new join and release).

**Left:**

- No station chips or stop icons in the tiled view (the app's callouts): the stations are names
  only. No road numbers or river names from far (the app labels neither).
- The L2 picture is 24.5 m a texel: in the fill between 5 and 15 km from the camera (0.1 to 0.3
  px/m) a texel is 2.5 to 7 px, soft beside the detailed ground. 512 texels would be four times
  the bytes and the GPU memory.
- Far water: the water layer's surface lightens with distance more than the angle accounts for;
  where a detailed tile of the Rhine meets the coarse one at Eltville (0.06 px/m) it is still
  lighter (155 of 255 against 105 beside it).
- While zooming out, a detailed ground tile shows the model city's lawns until its built density
  arrives (now asked for with the ground: request class 1, as the far water).
- The region's names lie at the ground's height where it is known, else at the middle of the 3D
  tiles' heights: on terrain a far name may lie tens of metres off its ground (a few pixels).
- The hand-over itself is as before: an L2 tile gives way to the detailed levels within 2.5 times
  its side of the camera, whole; with the pictures the seam is nearly gone
  (`after2/a-ffm-z0.06-p55`), but the far buildings and the coarse boxes still swap at once.
- Between some 0.08 and 0.15 px/m the detailed ground near the target draws greener than at 0.2
  (its lawns, as before this: `zoomout/before-step06`), so there the coarse ground round it, fitted
  at 0.25, is beiger than it (`check/c2-ffm-z0.126-p55`); not found why in the time.
- The page keeps a tile's L2 from the pack if it asks before the join's archive is open (it opens
  first, so not seen).
- `npm run check` stops at `tests/sim/T523-anticipation` (2 tests: brake anticipation is off by
  default since e7c08181, which the test does not know); `test:city` fails T450-identity's
  luebeck-region (this tree has no `fixtures/projects/luebeck-region.cityflows.json`),
  `test:e2e:light` six 2D editing specs (airport demo B, gate 2 batch, gate 3 paint, two
  roundabout specs), the same on a second run: none touches what this branch changes (sim,
  editor, network and UI are untouched).

## The coarse levels at every zoom, thinned by their error (2026-12-25, `claude/a2-coarse-levels`)

For the coordinator's screen-space-error selection (a tile refined while its geometric error,
projected, is over 2 px; parents kept until the children load), which needs levels two apart in
size, not four, and each level's error. Owner's direction: simplify from the built and drawn
geometry, never by building the 55 units again. Everything here is the join's
(`bench/tiles-pack.ts --release-only`, `joinCoarse`); the packs are as they were.

**The levels** (A2's grid, `tileM` 392.16 m; a picture is 256 texels a side at every level; the
cells 64):

| zoom | tile | texel | cell | error | boxes kept (long side or height at least) | roads | made from |
|---|---|---|---|---|---|---|---|
| 13 | 3.14 km | 12.3 m | 49 m | 12.26 m | 12.26 m | motorway to secondary, as z12's | a quarter of its z12 tile, painted |
| 12 | 6.27 km | 24.5 m | 98 m | 24.51 m | 24.51 m | motorway to secondary, 8 m | the unit's, thinned; picture from its z13 |
| 11 | 12.5 km | 49 m | 196 m | 49.02 m | 49.02 m | motorway to secondary, 20 m, 1.4 wide | two by two z12 |
| 10 | 25.1 km | 98 m | 392 m | 98.04 m | 98.04 m | motorway to primary, 40 m, 2 wide | four by four z12 |
| 9 | 50.2 km | 196 m | 784 m | 196.08 m | 196.08 m | motorway, trunk, 80 m, 2.8 wide | two by two z10 |
| 8 | 100 km | 392 m | 1.57 km | 392.16 m | 392.16 m | motorway, trunk, 150 m, 4 wide | four by four z10 |

- **The error** (`coarse.ts coarseErrorM`): the picture's texel, `size / 256`. It is the finest
  thing a level draws (its cells are four texels; the boxes it leaves out are smaller than it,
  below). The raster's heights were measured against the terrain every 49 m (the z13 corners):
  p95 / p99 of the vertical difference 3.6 / 8.3 m at z12, 9.5 / 18.8 at z11, 20.6 / 36.9 at z10,
  37.9 / 63.5 at z9, 59.8 / 97.6 at z8, a quarter to a third of the texel at p99, so the texel
  bounds it (the largest, 63 m at z12 to 239 m at z8, on the Taunus' and the Rhine's steepest
  slopes).
- **The thinning** (`keepsBox`): a level shows from `errorM * focalPx / 2` out (2 px of error);
  a box of side `s` there spans `2 s / errorM` px. A box is kept where its footprint's long side
  or its height is at least the error: 2 px where the level shows nearest, 1 px where its parent
  takes over. The rest are left to the picture, which carries their roofs' colours. A z12 tile
  from a unit kept every box of 60 m² or 20 m tall (1.43 million in A2: long sides 13.8 m median,
  heights 10 m, the default storeys'); z12 now keeps 142,874 (10 %), z13 942,336 (66 %: a 10 m
  tall house reaches z13's 12.3 m only when longer), z11 28,643, z10 4,137, z9 463, z8 28. The
  boxes have no bottom face (10 triangles, not 12). Clusters of small buildings were not merged
  into block boxes: at the levels' distances the thinned tiles look as the full ones did
  (pictures below), so there is nothing for block boxes to restore.
- **z13** (`splitCoarse`): a z12 tile's quarter, its cells each of the z12 tile's two by two, the
  boxes whose middle lies in it and the roads whose middle point does (whole, as a z12 tile owns
  its roads), its corner heights from the pack's `terrain-heights` tiles (what the page's
  detailed ground stands on; 85 % of the corners it shares with its z12 tile are the same to the
  centimetre, the rest p99 3.1 m and at most 17 m apart: the unit's terrain when it built z12),
  and its own picture painted from the pack's z14 `ground-raster`, `water-far` and `far` tiles as
  z12's was (coarse-ground.ts `paintGround`), 1,024 points a side (3 m). The z12 picture is now
  its four quarters' taken down two times, in linear light (`shrinkGround`, any factor).
  **256 texels, not 512**: 12.3 m continues the ladder (each level half the texel of the one
  above, the far tier's ground at its 1 m classes below); at 512 (6.1 m) z13's error would halve,
  so it would show from 3 km out instead of 6, keep nearly every house (99.7 % reach 6 m by their
  height) and so give back the triangles thinning takes away, for four times the bytes (some 340
  MB instead of 84) and the GPU memory a tile (1.4 MB instead of 0.35); seen at its own distances
  a texel is 1 to 2 px either way.
- **z11 and z9** (`mergeCoarse`, any factor of 2 or 4): from two by two z12 and z10 tiles: every
  second corner height, a cell the mean of its four that have ground, the pictures taken down two
  times. z10 and z8 are made as before, four by four from z12 and z10, with the new thinning.

**The colours, against the raster ground** (the coordinator's far tier now draws the
`ground-raster` layer; the seam with the coarse levels is where z13 sits, at some 0.12 px/m; the
gains before were fitted against the mesh ground at 0.25 px/m, and the z12 picture was visibly
paler and beiger than the raster ground beside it). The model city (the page's look) draws
residential land as lawns and gardens, the land cover in its own colours and patterns, and the far
buildings' roofs darker than the map palette's roof colours the painter used. Fitted by least
squares, per channel, on straight-down pictures (pitch 89.5°, 0.12 px/m, `&ground=raster`) of
four views drawn both ways, detailed and z13 forced: Frankfurt, the Main-Taunus suburbs (8.55,
50.10), the Wetterau's fields (8.76, 50.30) and Niederrad and the Stadtwald (8.60, 50.065), the
middle 760 by 730 px where the raster ground shows, in 8 px blocks (30,600). Each z13 texel is
painted again, split by what its points came from (the land cover by kind group: woods, fields,
grassy kinds, the rest; residential land; the other ground; the far roads; flat and pitched
roofs; water), the shots are taken to the ground (screen to texel, checked by the correlation of
the coarse shot with its own picture: 0.95 at the best offset), the coarse shot gives the light
(a gain and an offset per channel, on blocks without boxes or water), and the detailed shot,
through the light, the albedo of each group. Six rounds (each: paint, picture, fit), since the
light seen depends on the colours. The painter (`coarse-ground.ts`) now has a gain per land cover
group, one for residential land, one for the other ground and one for the far roads, and the
roofs' colours (`ROOF_SEEN`; the far layer has few pitched faces, so the pitched colour keeps the
map palette's ratio to the flat one); the view draws the boxes in the flat roofs' colour (seen
from above a box is its roof) and the water from above a little bluer (#526679, the far water
there 115, 119, 111). The blocks' error against the detailed ground, sRGB, in the first three views: 27.9 before, 9.6
after (9.1 in all four); their mean 165, 156, 104 detailed against 172, 155, 116 before and 168,
157, 106 after; the water 115, 119, 111 against 114, 118, 111.
The seam at 0.12 px/m, pitch 55 (`cal/seam-*`), is hard to find in Frankfurt and the Wetterau.
Left: the detailed fields are more contrasted (the model city's own field colours), which one
gain a kind group cannot give (a full colour matrix lowered the error by 1 of 255 only); the
woods' tree texture.

**The metadata.** The release's `join.coarse` has `levels`, each level's error by zoom
(`coarse.ts coarseLevels`, to the centimetre), optional (a release before it has none):

```json
"coarse": { "path": "join/coarse.9e773af07b162219.pmtiles", "sha256": "…", "tiles": 1628,
  "levels": { "8": { "errorM": 392.16 }, "9": { "errorM": 196.08 }, "10": { "errorM": 98.04 },
              "11": { "errorM": 49.02 }, "12": { "errorM": 24.51 }, "13": { "errorM": 12.26 } } }
```

`ReleaseFile` (`src/tiled/release.ts`) carries the field; the archive holds every level's tiles,
keyed `z/x/y` in its metadata as before, so `coarseKeys()` lists z8 to z13. Suggested for the
detailed tiers (not written into the release, which is the coordinator's selection's):

- **far tier (z14): 5 m.** It draws every footprint of 25 m² and more (a 5 m side) as its
  outline's prism, the main roads, and the ground in 1 m classes: what it leaves out is under 5 m.
  (The ladder's value would be 6.1 m, z14's 1,569 m over 256; 5 m keeps the near tier within the
  2.5 km it reaches at most today.)
- **near tier (z15): 1 m.** It is the finest level and draws everything (building parts and
  roofs, every road and path, trees and street furniture, the 1 m ground classes); it never
  refines, so its error only needs to stay under the far tier's.

**The join** paints the 304 z12 tiles' 1,216 quarters on 32 worker threads (a queue: each thread
takes the next z12 tile as it finishes one, and keeps its pack's archives open while the queue
hands out that pack's tiles), each thread also splitting, encoding and gzipping its z13 tiles; the
main thread then makes z8 to z11 and writes the archive. On the shared lab server, busy at 60 to
99 % CPU: 62 to 85 s to paint, 16.5 s for the rest, the release-only join 1 min 47 s in all (it was
some 4 min with the 8 threads painting z12 only). The archive is 119.47 MB (it was 60.0 MB): z13
82.16 MB, z12 24.82, z11 8.75, z10 2.66, z9 0.77, z8 0.29; 59.5 MB added.

**The view** (`src/tiled/coarse-view.ts`, the coordinator rewriting its traversal): a tile of
any zoom draws; road widths and classes are its level's (`COARSE_LEVELS`), its boxes as the join
thinned them. A tile drawn whole draws its ground as one mesh (one draw call, not 16); its z14
pieces (`chunksOf`: 4 a side at z12, 2 at z13, none coarser) are meshes over the same buffers,
each a range of the same index, shown only when the tile fills the detailed levels' gaps.
`&coarse=only&coarse-z=<zoom>` (temporary) draws that zoom's tiles everywhere, for pictures.

**Pictures and costs** (`cityflows-scratch/pictures/coarse/`: `before/` the a2-lite release and
its page, `after/` this release and page with the traversal as it was, which still steps z8, z10,
z12, so z9, z11 and z13 show only in `forced/`; `forced/f<zoom>-<place>-z<px/m>-p55` each level
forced at the scale where it shows, `bonly-` and `aonly-` `&coarse=only` before and after; 1600 by
900, pitch 55 and 20):

| pose | triangles before | after | draw calls before | after |
|---|---|---|---|---|
| Frankfurt 0.06, 55° | 9.19 M | 6.05 M | 479 | 255 |
| Frankfurt 0.02, 55° | 9.96 M | 2.04 M | 1,637 | 304 |
| Frankfurt 0.008, 55° | 0.56 M | 0.53 M | 356 | 71 |
| Frankfurt 0.06, 20° | 14.40 M | 7.81 M | 1,712 | 607 |
| Frankfurt 0.02, 20° | 11.05 M | 2.70 M | 1,825 | 353 |
| Frankfurt 0.008, 20° | 0.64 M | 0.61 M | 355 | 71 |
| Feldberg 0.06, 55° | 3.13 M | 1.42 M | 401 | 110 |
| Feldberg 0.02, 55° | 9.41 M | 2.99 M | 1,633 | 317 |
| Feldberg 0.06, 20° | 9.76 M | 7.94 M | 1,095 | 541 |
| Feldberg 0.02, 20° | 9.76 M | 2.21 M | 1,777 | 345 |
| region 0.06, 55° | 8.59 M | 5.90 M | 523 | 289 |
| region 0.02, 55° | 10.09 M | 2.10 M | 1,712 | 317 |
| region 0.06, 20° | 12.38 M | 8.07 M | 1,597 | 634 |
| region 0.02, 20° | 10.96 M | 2.43 M | 1,882 | 358 |

At 0.06 px/m what is left is mostly the far tier's (24 to 108 far tiles); at 0.008 the z10 tiles
were already thin. Forced, at the scale each level shows: z13 at 0.12 px/m 1.2 to 1.4 M triangles
(24 to 32 tiles), z12 at 0.06 1.2 to 1.4 M (4.2 M before thinning), z11 at 0.03 1.1 to 1.5 M, z10
at 0.015 0.8 to 1.4 M, z9 at 0.008 0.5 to 1.2 M, z8 at 0.004 0.3 to 1.2 M (the rest of those the
labels' and the page's own); the normal view at 0.12 px/m (`normal-`: 81 to 85 far tiles) draws 6.7
to 7.0 M, so z13, once the traversal shows it there, is the larger saving. The thinned tiles look as the full ones did at those distances
(`cmp-z12-ffm-0.06-before-top-after-bottom.png`, `crop-*`).

**To make it in another release root** (every A2 pack as it is: `packs/` and `traffic/` of the
a2-lite release copied or hard-linked into `<root>`, file by file):

```
node --experimental-transform-types --import ./bench/register.ts bench/tiles-pack.ts --release-only \
  --root <root> --traffic E:/cl_github/cityflows-scratch/a2/traffic/a2-morning --open-bundles \
  --place-names E:/cl_github/cityflows-scratch/a2/proto-zoom/tiles/a2-zoom/place-names-261215.osm
```

The prototype is `cityflows-scratch/a2/proto-coarse/tiles/a2-coarse` (a2-lite's packs and traffic
hard-linked).

**Left:**

- The traversal on this branch still splits z to z + 2, so the normal view never shows z9, z11
  or z13; the coordinator's generic traversal (the next finer zoom present) replaces it.
- A road belongs to the tile holding its middle point, whole, at z13 as at z12: where a tile and
  a neighbour of another level meet, a road may draw past the tile's edge or stop short of it.
- Where a z12 and a z13 tile meet, their shared corners may differ by up to 17 m (p99 3 m): the
  unit's terrain against the pack's terrain-heights.
- The page reads a z12 tile from its pack (unthinned) if it asks before the join's archive is
  open (as before, not seen).

## Levels of detail by screen-space error (2026-12-25, `claude/a2-lod`)

The owner's aim: fill the screen with an acceptable level of detail, the finest close to the
camera, and move between levels smoothly and quickly as the view zooms; at least one, ideally
three to five, levels between the region's map and the finest; the coarser levels simplified
from what is already drawn (flat tops coloured like the roofs, tree clumps instead of trees,
buildings too small to see left to the ground picture), not from units rebuilt from simplified
inputs.

**Before.** The view chose by distance from the camera's *target* with fixed radii: near tiles
within 2 km while the camera was within 5 km, far tiles to 12 km, a coarse tile split within
2.5 of its sides of the camera. Zoomed out over Frankfurt about 100 L2 tiles drew some 10
million triangles (as many as the street view); zoomed in, the near tiles stopped at a ring; the
coarse levels were 4x apart (z8, z10, z12) and L2 jumped straight to the far tier.

**The rule (src/tiled/lod.ts).** Each level has a geometric error, metres: the coarse levels'
picture texel (`release.join.coarse.levels`, z13 12.3 m to z8 392 m on the A2 grid, doubling
with each zoom out), the far tier's 5 m (it draws every footprint of 25 m2 or more, but no trees
and no roofs' shapes). A tile's error on screen is `errorM * focalPx / distance` from the camera
to its square; while that is over `LOD_TAU_PX` (2 px) the tile gives way to its finer tiles, and
it comes back only under 70 % of it (hysteresis). Zooming out every error shrinks on screen and
the coarser levels take over by themselves; the finest stays where the camera is close, whatever
it looks at.

**No holes.** A coarse tile stays (and its finer tiles are fetched) until its finer tiles in view
are in; the finest coarse tile stays whole until the far and ground tiles under it are in
(`detailReady`; a failed load does not hold it), then fills only where the detailed ground is not
shown. The near tier coexists with the far tier tile by tile through the far layer's focus mask.

**Under the budgets.** Where a class of tiles would want more bytes than its budget, the threshold
grows (coarser levels everywhere, the far parts first since their error on screen is smallest)
instead of the farthest tiles being dropped; it eases back as the load falls. Two thresholds: one
for the coarse levels giving way to the far and ground tiles (their budgets), one for the far tier
giving way to the near tier (the near budget).

**The ground by the levels** (`&ground=lod`, the new default where a release has the raster
ground): the mesh ground (some 13 MB a tile decoded) where the near tier shows, the raster ground
(some 7 MB) in the rest of the far tier, the coarse pictures beyond. `&ground=mesh` gives the old.
The ground budget is 300 MB (was 160). Fine layers keep their own share of the threshold: the
walks and parking (`ground-near`) only at twice it, the railway's ground-grid track (some 5 MB a
tile) only over half of it.

**Cars.** A car under half a pixel long is not placed: zoomed out, placing every loaded car on the
terrain took some 40 ms of a 60 ms frame (0.015 px/m over Frankfurt: frames from 78 to 12 ms).

**The levels between** (with `claude/a2-coarse-levels` and `claude/a2-far-clumps`, merged here):
from the finest down, the near tier (z15 blocks: everything, trees one by one only in its inner
part, where the far tier's error is over 1.5 times the threshold); the far tier (z14: plain
buildings with the near roofs' colours, the trees as clumps, the raster ground); the coarse
pictures z13 (12.3 m texels, boxes for the buildings that stay 1 px or more) and z12, z11, z10,
z9, z8, each twice the last. Six levels between the region's map and the street, each a factor
two in error from the next except the far tier against z13: the map's flat woods and roofs
against the far tier's buildings, roof colours and clumps are the largest step, so the finest
coarse level's error counts twice there (`DETAIL_GAP`) and the far tier reaches twice as far.

**Ghosts.** With six coarse zooms a chain of six coarse loads came before the first detailed tile
was asked for (the near tier reached 1.9 km at 20 px/m instead of 4). Under a coarse tile that
shows while its finer tiles come, the quad tree goes on without showing anything (ghost visits),
asking for the detailed levels where they will be wanted, so they load with the coarse levels.

**Measured** (lab server, RTX A5000, 1600x900, frame cap off; the integration page at a94b1571
on the a2-lite release against this branch on release dd3cffafdf51f177; zoom-tools/ladder.mjs, a
fresh page per place, each pose settled; triangles in millions, frame ms median):

| Pose | Triangles | Draw calls | Frame |
|---|---|---|---|
| Frankfurt 1 px/m, 55 deg | 15.5 -> 13.4 | 643 -> 609 | 23.1 -> 17.4 |
| Frankfurt 0.25, 25 deg | 15.3 -> 9.5 | 1574 -> 546 | 42.1 -> 20.4 |
| Frankfurt 0.06, 25 deg | 11.9 -> 3.1 | 1555 -> 347 | 66.7 -> 21.6 |
| Frankfurt 0.03, 55 deg | 8.5 -> 1.0 | 1280 -> 141 | 91.2 -> 10.7 |
| Frankfurt 0.015, 25 deg | 6.9 -> 0.8 | 1306 -> 136 | 132.6 -> 11.0 |
| Feldberg 1, 25 deg | 36.8 -> 26.9 | 764 -> 585 | 21.9 -> 15.0 |
| Feldberg 0.015, 25 deg | 10.9 -> 0.7 | 1894 -> 119 | 117.5 -> 15.9 |

A continuous zoom from 6 to 0.01 px/m and back over 8 s each way: Frankfurt out 36.6 -> 15.6 ms
median (p95 152 -> 62), in 48.6 -> 13.7 (123 -> 66); Feldberg out 23.5 -> 17.6 (116 -> 52), in
31.1 -> 18.7 (155 -> 80). Still heavy: the low views over Frankfurt at 0.5 to 2 px/m (21 M
triangles, about 1,000 draw calls, 26-28 ms); a far tier error of 3.5 m instead of 5 took 3-6 M
triangles off without changing their frame time, which goes to the drawing's per-object cost
(matrix updates, render lists, the style pass) rather than triangles: merging a tile's draw
calls is the next step there.

**The request loop.** The fetch queue drops a request whose priority reads as no longer wanted;
the loader asked for the key again at once, and a key still in its list looped in promise
callbacks that never let the page run (a release with the coarse levels at every zoom froze its
page within seconds). A dropped key now waits for the next `want`.

## The far tier: tree clumps and roof colours (2026-12-25, `claude/a2-far-clumps`)

The far tier (z14, out to the horizon) looked much poorer than the near tier (z15 blocks within
2 km of the target, the camera within 5 km), so the swap between them was a visible jump. The
pictures (`cityflows-scratch/pictures/far/before/` and `after/`, the Großer Feldberg, Frankfurt
and Eltville at 0.6, 0.25, 0.2 and 0.1 px a metre, pitch 55° and 20°) showed two things:

- **No trees at the far tier.** The near tier draws every tree (beyond 1.2 km each a flattened
  sphere, render3d/vegetation.ts's blobs): at the swap a wood is a dark olive speckle, about
  (96, 92, 38) on the screen over the Taunus at 0.25 px/m. The far tier drew the ground's wood
  colour, (115, 118, 54): the Taunus turned a lighter, flat green at the swap, and Frankfurt's
  yards and street trees went.
- **The far buildings' tops were not the near roofs' colour.** Their footprints and heights are
  the near buildings' (the same pieces, `buildingHeightM`, a ridge to the full height where the
  outline is near a box), but their tops took one of the style's two roof colours by slope, and the
  model city's shader drew them as plain concrete or tiles by the building's seed. The near tier
  draws each roof in its own colour and finish (roof-finish.ts) and puts guessed gables, mostly
  terracotta, on the small untagged houses (the `roofs` layer). Frankfurt's Nordend at 0.2 px/m
  was pale beige where at 0.25 it was red and slate: the mean colour of a window over it went
  from (127, 119, 86) near to (136, 132, 93) far.

The owner's direction: simplify from the built, drawn geometry, never from the units' inputs; no
single trees or roof shapes at the coarser levels; flat extrusions topped in the roof's colour;
bunches of trees as volumetric proxies. Both changes are derived in the join from the release's
built tiles (no unit is built again) and drawn by the tiled view only; the app is unchanged.

**Tree clumps** (layer `vegetation-far`, far grid; src/tiled/layers/clumps, bench/tiles-far-derive.ts):
- Source: a far tile's four near `vegetation-lite` tiles, their trees as the near view grows them
  (`tileTrees`: the records, the forests' rasters, the groves), each with its ground over the
  terrain's heights. Plants under 2.5 m (vines, heath) are left out: their near blobs are under a
  pixel at the swap and the ground's pattern draws them.
- Geometry: the trees gathered to the nearest point of a jittered 28 m lattice (a hash of the
  place: no grid shows); each group one clump, a flattened sphere (the near blob's shape: 24
  triangles within 6 km of the camera, 10 beyond), its middle the crowns' middle, its outline the
  ellipse of their spread (a row of street trees a long clump along the street, a wood's cell a
  round one), shrunk where they stand apart to the ground their blobs hide seen from the side (5
  times their crowns' area), its top their mean height a quarter of the way to the tallest, its
  depth the near blobs' (0.64 of the top), its ground theirs.
- Colour: the near trees' mean tone in the view's style and season (`treeTones` over the kits the
  look's weights pick: bare broadleaves in winter), by the clump's conifer share, a shade off by a
  hash, times (0.42, 0.56, 0.22) linear: the near blobs at a pixel or two are a speckle with the
  shaded forest floor between, a clump of a few pixels is lit as one. Matched to the mean colour of
  the Taunus woods on both sides of the swap: (96, 92, 38) near, (101, 99, 32) far.
- Storage: 11 bytes a clump; A2's 167 million trees are 8.5 million clumps in 4,860 far tiles,
  one join archive of 78 MB (`join/vegetation-far.<hash>.pmtiles`).
- Drawing: a far tile's clumps one instanced mesh in one material, on the terrain (the host waits
  for `terrain-heights` before a tile is made). A clump gives way where the near trees are drawn
  (a mask texture of near blocks whose vegetation tile is in the scene and shown, read by the
  vertex shader at the clump's middle) and where the page asks (`hideClumpBlocks`, for the
  coordinator's level selection). On in the tiled view; `&clumps=off` leaves the layer unread.

**Roof colours** (src/tiled/far-roofs.ts): each far building's vertices carry the finish and
colour of the highest near roof face under its middle (the 3D tile's detailed buildings' up-facing
faces, and the `roofs` layer's guessed gables over them): `farRoof` (finish, sRGB colour) for the
model city's shader, which then draws the roof's finish as the near tier does, and `farRoofColour`
(the vertex colour, and whether one was found) for the Standard look. The far building shader
takes them on every face that is not a wall under `CF_FAR_ROOFS`, which only the tiled view sets
(`farBuildingMaterial(..., roofs)`); a far tile without them draws as before. 1.78 of A2's 1.81
million far buildings found a roof (the rest have their middle off their outline). The 4,491 far
tiles with buildings are written again with the two attributes into one join archive
(`join/far.<hash>.pmtiles`, 317 MB, the packs' far archives being 310 MB), which the page reads in
place of a pack's far tile wherever it has one (release.ts); the packs' far tiles stay for the
coarse pictures and for a release without it. Storing only the two attributes (some 10 MB) would
cost the page a second request a far tile and a merge in view3d.ts. Geometry is unchanged: the ridges stay
(the far tiles already have them; making them flat would need the far layer built again). Over
Nordend the far mean is now (126, 118, 78) against (126, 117, 83) near.

**The step** (`bench/tiles-pack.ts --release-only --far-derive [clumps,roofs]`, both by default):
in the release, from the packs' archives, into the join. The packs stay byte for byte as they were
(their folders are named by their contents and already hosted: a layer added to them would rename
all 55 and send 21 GB again), and so do the coarse join (painted from the packs' far tiles) and the
opening bundles; the release lists the archives in `join.layers` and `vegetation-far` in its
`layers`. The page opens each join archive at once; a layer only there (the clumps) joins its
manifest a pack at a time, as that pack's far-grid archives open, as if it were the pack's. An
archive derived by this version from the same source archives (its metadata's `derived`) is
taken again without deriving. Worker threads (`--threads`, default a quarter of the cores up to
32) take batches of six far tiles from one queue, each worker keeping the archives of the pack it
is on. A2, 24 threads: both in 69 s, then the join's coarse pictures (75 s) as before. A release
gains 395 MB.

**Cost** (1600 by 900, the lab server's GPU under ANGLE's Direct3D 11, vsync off, `zoom-tools/measure.mjs`
under the bench lock, before = the A2 lite release and this tree's parent, after = both derived
layers; frame median and 95th percentile in ms, still then moving):

| pose | before | after | clump triangles, tiles |
|---|---|---|---|
| Feldberg 0.2 px/m, 20° | 13.4/30.4, 15.6/34.9 | 14.6/31.4, 20.4/38.2 | 2.8 M, 101 |
| Feldberg 0.25, 55° (the swap) | 12.5/27.9, 28.3/163 | 13.0/29.5, 29.1/163 | 1.4 M, 25 |
| Frankfurt 0.2, 55° | 10.2/12.7, 11.0/27.6 | 10.1/13.3, 10.8/28.6 | 1.2 M, 35 |
| Eltville 0.2, 20° | 16.3/34.3, 24.5/48.7 | 16.8/34.9, 28.0/52.3 | 3.0 M, 113 |
| Feldberg 0.1, 20° | 21.0/34.1, 29.5/51.8 | 22.0/34.6, 31.6/59.7 | 2.7 M, 96 |

The clumps are 0.3 to 3.1 million instanced triangles over the survey's poses, one draw call a far
tile; still frames cost under 1.2 ms more, moving ones 0.7 to 4.8 ms (the tiles made as they
come: a matrix a clump on the main thread). Bytes: the clumps 1 to 4 MB a pose, and 1 to 5 MB more
of `terrain-heights`, which the clump tiles wait for out to the far tier's reach.

**Open**: the clumps hide the forest tracks the near tier shows (a clump spans the track between
its trees); the clump colour's factor is matched in the Model style's winter only (the Standard
look's not checked by eye); the far ridges stay as built (the owner's flat tops would need the far
layer built again); a far building whose middle lies off its outline keeps the style's roof
colours; the moving frames' cost could fall with the clump matrices made off the main thread.
