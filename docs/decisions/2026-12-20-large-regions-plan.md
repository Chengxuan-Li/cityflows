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
- **Levels used now:** the near tiles (3D near and every near layer) on L0 (z16); the far layer and
  the ground-grid layers on L1 (z14, four by four L0 tiles, as the 2 km tiles were four by four
  500 m tiles). L2 to L4 are defined but nothing is built there yet: coarser stand-ins and the
  join's parent tiles over seams come with the pilot.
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
  fewer while the machine has under 24 GB free past 12 GB a worker. Not pooled: the region
  import (A2 imports by shard, in parallel, on its own track).

**Lübeck on the global grid** (results in `2026-12-20-tiled-region.md`, "Large regions, Stage
1"): 4 shards, 62 archives, 377 MB of tiles against the place grid's 362 MB (+4 %); the 3D tiles
in 400 s on 10 workers (1,350 s in one process), every layer in 1,188 s on 11; pooled and serial
tiles, and tiles of split and unsplit shards, the same bytes; the traffic's hash the same in both
pages and in node; the page on the release draws the same scene as phase D at five fixed poses.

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

## Stage 4: the pilot's traffic

- National county-to-county flows first, then zones and trips inside the pilot; trips to the rest
  of Germany leave through boundary zones.
- Two region packs along county lines: **west** (Wiesbaden, Mainz, Mainz-Bingen,
  Rheingau-Taunus; 1,713 km²) and **east** (the rest; 4,196 km²). Their seam crosses the A3, A60
  and A66 commuter flows on purpose.
- About 4.5 million car trips on a weekday; routing with 4 congestion passes, 0.5 to 5 CPU-hours
  with a fast router; the coarse simulation about 1.5 minutes a pass; about 0.5 GB per simulated
  day.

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
- Rhine-Ruhr as the scale and congestion test, then Germany.
