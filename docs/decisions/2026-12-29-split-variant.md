# Buildings made in the browser from their facts: the split variant tried on one unit

Date: 2026-12-29. TASK-714, branch `task/714-split-variant` (from `claude/a2-round2` `a6855f16`).
A test for the owner's gate G3 (the globe's ask 4 and its question 5); nothing rolls out. No
contract or format changes: the generation request is an app kind of the container
(`tile-protocol.ts` `tiled`), and the page option is off by default. Numbers, tools and pictures:
`a2/r2/714` (outside the repository).

## What was built

1. **The generator** (`src/tiled/gen-buildings.ts`). A near block (z15) is made from the facts and
   footprints of its four z16 tiles and the twelve round them (TASK-712's files, unchanged) and
   the heights tiles under its focus. The facts become the City's building features again (values,
   sources and others as stored, rings from the footprints, parts under their outline), and the
   bake's own steps run on them: `buildContextSteps` with the block's ownership (a building is the
   block's whose first ring's box has its middle in the block, as the bake and the facts files
   own it), facade normals smoothed, `guessedRoofs` and `rooftopProps` as the roofs layer runs
   them, seeds from the refs. Rule-filled values (a height from levels, a roof shape guessed) are
   computed there, as in the bake. The output is encoded and decoded as the shipped tiles are
   (`detailedBuildings` with its ref table, the roofs layer's tile), so the view takes it as it
   takes theirs.
2. **In decode workers** (`src/tiled/gen-worker.ts`, `gen-view.ts`). The core's decode worker may
   not import the generator (render3d; `core-imports.test.ts`), so a Frankfurt worker runs the
   core's handler for every request and answers one more: a `tiled` request whose file is a
   generation request. The page makes a pool of these with the core's pool (`createTileDecoder`
   with `makeWorker`: its queue, priorities and cancels), beside the page's own decode pool so that
   a block's ~0.3-1 s of work never holds a tile's decode.
3. **The page option** `&gen=buildings` (`&gen-unit=<x>-<y>`, default `1073-693`, the
   Kaiserstrasse unit). For each near tile of the unit the view loads (so: near the camera only),
   the block is made while its tile is fetched; the tile is shown with the generated
   `detailedBuildings` in place of its own, and the roofs layer's tile of that block is not
   fetched but taken from the same result. Far tiles, other units and the default page are as
   shipped. `stats().view3d.gen` counts blocks, worker ms by stage, bytes and waits.

## What was measured (unit z11-1073-693: 250 blocks, 111,261 building refs)

Offline, every block of the unit through the same function the worker runs (`a2/r2/714/tools/
compare.ts`, node, one thread), and eight blocks again with the unit's project opened as the bake
opens it, to tell the causes apart (`attribute.ts`). In the page, four runs alternating shipped and
generated at three poses (street on the Kaiserstrasse, district over the banks, overview), a unit
edge, and a 20 s flight from the overview down to the street (`gen-probe.mjs`), on the lab desktop
with its GPU shared by other agents.

1. **Bytes.** Shipped for the unit's buildings: the near tiles' building mesh and ref table 46.5 MB
   gzipped (29.8 % of the 155.8 MB of near tiles) and the roofs layer 40.6 MB: 87.1 MB. The facts
   and footprints of the same buildings: 2.4 + 4.3 = 6.7 MB, 13 times less (a block: median 301 kB
   shipped against 25 kB). The heights tiles are shipped already (1.2 MB for the unit). In the page
   the roofs tiles of generated blocks are not fetched: a session through all poses read 9.2 MB
   less of the unit's pack and 2.0-2.1 MB of facts (the near tiles still carry their buildings in
   this test; a street pack without them would save the other 46.5 MB). The facts come as two
   files a z16 tile: 657 extra requests of about 3 kB in that session.
2. **Worker ms a block.** Node, one block at a time: median 244, p95 668, max 892 ms (context 86,
   roofs 53, reading the facts 25, encoding 37); 68.5 s for the whole unit. In the page's four
   workers, all busy while the view loads: median 566-602, p95 1,243-1,369, max 1,412-1,536 ms; from
   a block's first ask to its result, median 1.4 s, p95 4.3-4.6 s. A street pose made 17 blocks; the
   overview none (no near tiles there: far tiles show the far buildings as shipped).
3. **Main thread.** The generated meshes take the shipped path (same arrays, same GPU objects).
   Frame times and long tasks moved by less than the run-to-run noise: flying in, frame median 42.6
   / 43.3 ms generated against 47.5 / 43.5 shipped, p95 128 / 109 against 137 / 108, long tasks
   626 / 703 against 963 / 590; settled medians within 5 ms at every pose, both ways. The GPU is
   shared, so this says only that no cost stands out of the noise.
4. **Time until the buildings are shown.** A fresh page sent to a pose, until every near tile
   wanted is shown and no block is waiting (three runs each, the first shipped run left out: it
   compiles the shaders): street 10.2 / 10.7 s shipped, 10.6 / 11.2 / 11.3 s generated (22 blocks);
   district 6.2 / 6.6 s shipped, 7.3 / 7.4 / 7.6 s generated (18 blocks, the slowest block in
   4.3-4.9 s). A block is made while its near tile is fetched and decoded, so the generation shows
   only where it outlasts them: about +0.5 s at the street, +1 s at the district.
5. **Geometry.** Every shipped ref is generated in the same block, and no other: the ownership
   rule is the same (`missing` 0 at every block, unit edges included). Triangles: 3,344,371
   against 3,333,224 (+0.3 %), 30.0 a building either way. Per building, the vertex positions
   match exactly for 11.8 % only (13,180 of 111,261); of the rest, 10.4 % move by under 5 cm, 35.6 %
   by 5-25 cm, 19.5 % by 25 cm-1 m, 2.6 % more, and 21.0 % have another number of triangles
   (plinth walls follow the ground). **The cause is the ground alone.** On eight blocks (5,197
   buildings) with the project opened: the bake's own build equals the shipped tiles (100 %); the
   facts' buildings on the bake's ground (the survey grid graded for the roads, `cityHeights`)
   equal them in every vertex position (100 %), and in every attribute but the walls' style for
   2.0 % (their shop fronts on commercial land, which the facts do not carry; with the project's
   land use, structure points and weirs added, 100 %); the bake's own features on the survey grid
   (what the heights tiles hold) give the same 9 % as the page. Under the eight blocks the graded
   ground differs from the survey grid by p50 0.01-0.04 m, p95 0.25-1.3 m, max 1.3-9.1 m, on a
   quarter of the grid's points by over 10 cm. Neither welding nor tile ownership plays a part.
   The roofs layer: guessed roofs equal in all eight blocks on the bake's ground; props equal but
   for 3 of 4,987 in one block.
6. **Pictures.** Mean absolute difference, share of pixels over 8 (of 255), against two runs of
   the shipped page: street 1.71-2.07 and 6.7-7.2 % (noise 0.36-0.41 and 0.50-0.57 %), district
   0.88-0.93 and 3.3-3.4 % (noise 0.04-0.10 and 0.03-0.08 %), overview 0.02 and 0.002 % (noise
   0.03 and 0.006 %: nothing generated there). The difference is window rows and eaves a few
   pixels up or down and the Hauptbahnhof's halls about a metre lower (the rail yard's graded
   ground), not missing or extra buildings.
7. **Seams at the unit's edge.** At the unit's east edge in Offenbach (generated west, unit
   1074-693 shipped east) the difference picture stops at the edge, with no building missing or
   drawn twice there (mean 0.61-0.69, 2.6-2.7 % of pixels over 8, against 0.06-0.08 and 0.09-0.13 %
   between shipped runs; at the west edge, mostly park, 0.12-0.14 and 0.40-0.46 %). The ownership
   is the bake's, so the blocks on both sides draw each building once. Heights at the edge: a
   block reads only its own unit's heights tiles, so a building of an edge block reaching over the
   edge stands on the last heights the unit has: 3 and 1 buildings of two edge blocks differ for
   that (on the survey grid both ways, the rest equal).
8. **What breaks first**, from what was seen:
   - *Heights.* The pack's `terrain-heights` is the survey grid; the bake stood the buildings on
     the grid graded for the roads. 88 % of the buildings move, 2.6 % by over a metre, the halls
     visibly. Shipping the graded grid in the same format (Int16 decimetres) would leave 85 % of
     the buildings within 5 cm and 0.2 % beyond (14.6 % another plinth); in millimetres, 99.6 %
     within 1 mm. Only the full-precision graded heights give the same bytes. TASK-721's "one
     terrain a pack" holds, but it must be the ground the streets were graded to.
   - *Context the facts lack.* Round outlines that the structures layer draws as tanks and silos
     (the structure point is not in the facts): 100 buildings drawn twice in the unit. Commercial
     land: 2 % of the walls styled otherwise. Weirs, elevator nodes and the walk graph: nothing
     seen in these blocks, but the same kind of gap.
   - *Ids.* Buildings and parts without a ref are not in the facts: none in this unit (TASK-712's
     refs cover all), but a source without refs would lose them.
   - *Requests and frames.* Two small files a z16 tile and sixteen tiles a block (shared with the
     neighbours, kept on the page): hundreds of requests a session; a bundle by z14 tile or a
     PMTiles archive of facts would cut them. The worker bundle is 0.87 MB (three and the
     generator), once.
   - *Data dates.* Here the facts and the pack are the same OSM snapshot (2026-12-15) and the same
     ownership, so nothing broke; with Overture's buildings over our streets they would not be
     (answer.md 5).

## Vegetation and decor

The facts carry buildings only. In this unit the trees and shrubs (`vegetation-lite`) are 5.3 MB
(322,335 trees at 7 bytes each gzipped, the forests as 38.6 million compact instances in 0.7 MB),
the ground cover 10.4 MB (tufts and bushes), and the street furniture (lamps 24,472, signals,
stops, signs) 1.4 MB beside 40.5 MB of kerbs, which belong to the streets. To make them in the
browser it would need the mapped tree points and rows (as facts points: about 100 bytes each in
JSON, more than the drawn instance), the planted and wooded areas, and for clearance and street
trees, lamps and signals the road surfaces, kerb lines and junctions: the network summary the
globe's note names, not measured. The drawn output is already smaller than its inputs would be, so
generating vegetation and decor saves no bytes and costs the network summary; not built.

## The recommendation

**A mix, after two changes to the bake: generate the buildings near the camera from the facts, and
keep shipping the far buildings; until those changes, keep baking.** For the owner to decide (G3).

- What generating buys: the unit's buildings are 87.1 MB shipped against 6.7 MB of facts and
  footprints (13 times less; about 80 MB of the unit's some 730 MB read set). What it costs: a
  block 0.25 s in node and 0.6 s median (p95 1.3 s) in a page worker, four workers, overlapped
  with the streets' fetch: the buildings arrive 0.5-1 s later than shipped ones, and the main
  thread shows no cost above the noise. The globe's note puts the time and the bytes in streets
  and ground, not in buildings; here too the gain is bytes, not build time.
- What it does not buy yet: with the pack's heights tiles (the survey grid) 88 % of the buildings
  stand a few centimetres to a metre off the baked ones, visibly in pictures (street 6.7 % of
  pixels, Hauptbahnhof halls a metre low). The generator itself is exact: on the bake's ground the
  same facts give the same vertex positions for every building (5,197 of 5,197), and the same
  attributes with the land use added.
- The two changes: (1) the pack ships the ground the streets were graded to (the `terrain-heights`
  layer written from the graded grid; in its Int16 decimetres 85 % of buildings stay within 5 cm,
  in millimetres 99.6 % within 1 mm, exact only at full precision); (2) the facts carry the context
  the generator reads besides buildings: commercial and retail land, structure points (else round
  tanks and silos are drawn twice: 100 in this unit), weirs, elevators. And, for the page, the
  facts bundled by z14 tile (one request for the 32 small files a block reads now).
- Far: keep the baked far buildings and coarse levels (the overview pose generated nothing, and
  making the far layer in the browser would need every building of a z14 tile). Vegetation and
  decor: keep shipping (they are smaller drawn than their inputs).
