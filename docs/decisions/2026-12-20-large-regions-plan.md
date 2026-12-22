# Large regions: plan and the Frankfurt Rhine-Main pilot (2026-12-20)

Status: plan. Nothing here is built. It follows the tiled Lübeck test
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
