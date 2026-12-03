# TASK-488 — Water: the sea, small rivers, and banks in 3D

Status: phase 1 accepted by the lead 2026-12-02. The owner approved every recommended default
(decisions 1 to 14) on 2026-12-03 ("Approve defaults"). Phases 2 to 4 done on branch
`task/488-water` (results below), not merged. Owner, 2026-12-02: "Water surfaces. For rivers etc
they may be there (although for smaller rivers maybe not) but for seas: they are not there. They
are empty plain land.
Also water 3D — we need embankment or at least height difference between land and water, either an
embankment or a gradual slope like a beach etc." Out of scope throughout: `src/sim`,
`src/importers/osm/airport.ts`, `src/network/airside*` (the airside lead's).

## Result (phases 3 and 4: the sea, widths, piers and beaches; one archive rebuild)

Built with the owner's defaults (2026-12-03):

- `importers/osm/coastline.ts` (new): the sea from `natural=coastline`, as phase 3 below describes;
  a coastline ending inside the bounds leaves the sea out with one `osm_coastline_open` warning.
  The sea is a `water` area with `sub: 'sea'`.
- `importers/osm/context.ts`: a water area's `sub` is its `water=*` value where tagged; waterway
  lines keep their class as `sub` (schema: optional `sub` on line features, additive); a waterway
  in any tunnel is left out; `man_made=pier` areas, and pier lines as decks of their `width` (else
  2 m), are `landuse` `sub: 'pier'`; `natural=beach|sand|shingle` is `landuse` `sub: 'beach'`.
- `importers/overpass.ts`: query version 14 asks for coastlines, beaches, sand, shingle and piers.
- Drawing: waterway lines `widthM` wide, else river 6, canal 8, stream 2 m (2D, 3D, tree
  clearance); piers and beaches over the water in both views (pier deck and sand tokens in both
  appearances); in 3D they are cut out of the lowered water, a pier's sides are walls and a beach
  slopes in sand.
- Extracts: Boston gained its 17 missing coastline ways, 92 piers, 12 beach and 5 sand ways and 5
  beach and sand relations with their 2,329 nodes; Lübeck 75 piers, a beach and a sand area (177
  nodes); London City 16 piers (101 nodes): appended unchanged from Overpass snapshots of
  2026-12-03 (`fixtures/osm/ATTRIBUTION.txt`). No appended element carries a tag the importer reads
  outside context water, piers and beaches.
- All ten archives rebuilt once (`bench/bundled-cities.ts`).

**The gate.** Each rebuilt `city.json` against main's with context water, waterway, pier and beach
features (and the manifest's `city.json` hash) masked: identical in all ten. What moved, features
before / after:

| City | Water areas | Waterway lines | Piers / beaches | Notes |
| --- | --- | --- | --- | --- |
| Boston | 2 / 5 | 1 / 1 (river) | 0 / 93, 0 / 23 | the sea: 3 areas, 8.543 km² (the census's 8.54) |
| Freiburg | 15 / 15 | 81 / 68 | | 13 tunnelled streams out; `sub` river 8, pond, fountain, reflecting pool |
| Lübeck | 18 / 18 | 27 / 24 | 0 / 66, 0 / 2 | harbour 3, river 11, canal 2 |
| London City | 9 / 9 | 10 / 10 | 0 / 16 | basin 6, lock, river |
| York | 7 / 7 | 8 / 8 | | river 4, lock |
| Heathrow | 17 / 17 | 25 / 24 | | the covered river out; 15 river lines now 6 m |
| Zurich | 72 / 72 | 175 / 111 | | 64 tunnelled streams out (61 culverts, 3 `tunnel=yes`) |
| Munich, Philadelphia | 1 / 1, 5 / 5 | | | Philadelphia's basin |
| Sindelfingen | 0 / 0 | | | its extract has no water (decision 2: no fresh extract) |

**Pins moved**, each by the rebuild's water only: the four archive byte pins in
`tests/city/bundled-cities.city.test.ts` (London City, Zurich, Boston, Heathrow); the query
version in `src/importers/overpass.test.ts` (13 to 14); Freiburg's `city.json` hash in its gate
(`tests/city/freiburg.city.test.ts`; the gate's state hash and bars hold). Not moved:
compiled-graph, transit, state and flight-board pins (`tests/traffic/bundled-airport-load.test.ts`),
T465's generated pins (no river), the unit, city and traffic tiers' state hashes. A generated city
with a river changes its `City` (the river's `sub` is now `river`), not its XML; no pin holds one.

**Boston's sea**, `tests/city/T488-water.city.test.ts`: 8 to 9 km²; no road at grade lies in it
off a pier but four service roads that end 19 to 24 m past a wharf's mapped shore (r:2938,
r:2939, r:2941, r:2942, 86 m in all); the Ted Williams Tunnel (layer -3) passes under it.

Tests: `tests/importers/T488-coastline.test.ts` (the sea on a coastline's right; ways joined; a bay
closed along the boundary; an island a hole; a lagoon; a polygon import's ring; no crossing: sea
or land by the nearest coastline; an open coastline gives no sea),
`tests/importers/T488-waterways.test.ts` (classes kept; tunnels out; `water=*`; piers, pier decks
and beaches; the sea and its warning), `tests/render/T488-water.test.ts` (widths by class in 2D; a
pier cut out and walled, a beach in sand; an island's hole in a lake: fixing phase 2, which lost
holes in the footprint because a hole was matched to its lake against an open ring).

Pictures, `docs/findings/2026-12-02-water/phase3-before-*.png` (the phase 2 branch) and
`phase3-after-*.png`: Boston (`boston-2d`, `boston-3d`, `boston-3d-edge`; a beach in
Winthrop `boston-beach-2d`, `-3d`; the South Boston piers `boston-piers-2d`, `-3d`), Lübeck's
piers on the canal by Kanalstraße (`luebeck-piers-2d`, `-3d`), Zurich's culverts gone (`zurich-culverts-2d`,
`-3d`), Heathrow's rivers at 6 m (`heathrow-2d`, `-3d`).

## Result (phase 2: banks in 3D, render only)

Built (`render3d/water.ts`, `render3d/scene.ts`, `render3d/basemap.ts`, `render/style.ts`):

- The prototype's rule with decisions 6, 7, 10 and 11: a quay wall where a road centreline or a
  building outline is within 14 m of a piece of the edge, or where the water area's `sub` is
  `canal`, `harbour`, `dock`, `lock` or `basin` (today only `landuse=basin` gives one; `water=*`
  comes in phase 3), else a grass slope; the drop inside the polygon's edge; surface 0.1 W below
  the land (0.3 to 2 m), foot 0.6 m lower, slope 0.3 W (0.8 to 8 m); nothing in 2D.
- A slope's foot is halved (up to three times, then the edge itself) until the line from the edge
  to it crosses no shore: a slope never reaches across a narrow neck or bend (Lübeck: 25 feet).
- Colours as map tokens in both appearances (`waterWall`, `waterBank`; the surface is `water`),
  rebuilt on an appearance switch.
- The water follows the Surroundings switch (the ground is whole again when it is off), is
  translucent below ground as the ground is, and basemap tiles skip its footprint as the ground does.
- **Terrain: left flat, as today (decision 9's fallback).** One level a water ring cannot follow a
  river's fall: on the committed Freiburg terrain grid the Dreisam's ring spans 262.5 to 284.1 m
  (SRTM, 30 m data), so a surface at its lowest ground would stand behind walls up to 22 m high
  upstream. No bundled city ships terrain. A surface that follows the banks' ground is another
  design, listed.

Tests: `tests/render/T488-water.test.ts` (a river below the ground, walled by a road and sloped
elsewhere, every vertex inside its polygon; touching areas share no bank; a waterway inside an
area makes no bank whichever way either winds; a basin walled and a pond sloped, in the dark
palette; a slope never reaches across a 3 m neck, which fails without the shortening);
`tests/e2e/T488-water.spec.ts` (a generated river in 3D: banks, the Surroundings switch, below
ground; it is 3D, so it runs in the full suite, not the light set, and passed on its own).

Pictures (`docs/findings/2026-12-02-water/phase2-before-*.png` main, `phase2-after-*.png` the
branch): Lübeck, York, London City, Freiburg and the generated river at street zoom (`*-3d-street`,
London City `london-city-3d`) and from above (`*-3d-above`), Lübeck in the dark appearance
(`luebeck-3d-street-dark`), Boston (`boston-3d`, `boston-3d-edge`).

Frame time, main against the branch on the same machine (another agent's benches running), headless
Chromium on the GPU with the display cap off (`bench/water-shots.ts --gpu --uncapped`, canvas 1148
by 922), six interleaved rounds of main and branch, two samples of 240 frames a view a round
(`phase2-timing.json`):

| View | Samples | Median frame ms, main / branch | Mean frame ms | CPU render ms | Draw calls | Triangles drawn |
| --- | --- | --- | --- | --- | --- | --- |
| Lübeck, Puppenbrücke | 12 | 1.00 / 1.10 | 1.25 / 1.17 | 0.73 / 0.73 | 82 / 84 | 1,495,413 / 1,501,425 |
| Lübeck, from above | 12 | 1.00 / 1.00 | 1.03 / 1.10 | 0.62 / 0.67 | 80 / 82 | 1,516,201 / 1,522,213 |
| Boston, overview | 12 | 1.40 / 1.40 | 1.51 / 1.49 | 1.03 / 1.00 | 104 / 106 | 2,628,963 / 2,629,351 |
| Boston, edge | 12 | 1.10 / 1.20 | 1.19 / 1.22 | 0.74 / 0.77 | 78 / 80 | 2,572,163 / 2,572,551 |

Per city over both views (24 samples each): Lübeck 1.140 to 1.133 ms (-0.5%), Boston 1.349 to
1.355 ms (+0.5%), within the 5% gate. A single view's difference (-6% to +7%) is inside the noise
(standard deviation 0.17 to 0.23 ms a sample), and medians move in Chromium's 0.1 ms timer steps.

Identical: no data changes (no archive, importer or schema file touched); the unit, city and light
e2e tiers pass with every pin as on main.

## Finding (read at `5c90de55`)

1. **Water areas** are `natural=water`, `waterway=riverbank`, `landuse=reservoir|basin`
   (`importers/osm/context.ts:24-30`), class `water`, `sub` the first of `landuse`, `natural`,
   `leisure`, `waterway` (`:369`): every `natural=water` is `sub: 'water'`, so `water=river|canal|
   harbour|pond` is lost. **Lines** `waterway=river|stream|canal` are class `waterway` (`:72`) with
   `widthM` only when tagged; the class (river, stream) is not kept. A waterway is left out only when
   `tunnel=yes` and `layer < 0` (`:69`): culverts (`tunnel=culvert`) and covered rivers are drawn as
   open water.
2. **The sea is not read.** `natural=coastline` is in neither `areaClass` nor the Overpass query
   (`importers/overpass.ts:35-36`, query version 13). OSM coastlines are ways with land on the left
   and sea on the right; the sea is not a polygon in OSM and must be assembled from them and closed
   against the import bounds.
3. **2D** (`render/layers/context.ts`): areas filled in rank order (water 2, over land use 0 and green
   1, under parking 3 and buildings 4); lines stroked `widthM ?? 2` m wide (`:105-111`).
4. **3D** (`render3d/context.ts:479-512`): water areas and waterway ribbons (`widthM ?? 2`) are flat
   shapes at -0.025 m (-0.018 on an aerodrome) in the one context ground mesh, over the ground plane at
   -0.04 m (`render3d/scene.ts:644-660`); on terrain a water area sits flat at its `lowestGround`.
   No height step, no bank.
5. **Generated cities** write their river as one closed `natural=water` + `water=river` way, 40 m
   wide (`citygen/water.ts:13`, `citygen/streets.ts:816-829`); it is imported like any water area.
6. **Who reads water.** Render only: 2D and 3D context, tree placement (`render/vegetation.ts:81`),
   street furniture (`render/street.ts:387`), terrain cuts (`render3d/terrain.ts:72`). Compile,
   routing, demand and the simulation never read context (architecture section 3, "Context is never
   edited … ignored by compile, routing, demand and simulation"); the two context readers in
   `network` take buildings only (`network/strips.ts:84`, `network/airside-codes.ts:404`). Generated
   places keep clear of the plan's river from the generator, not from context. So no simulation,
   compiled-network or route hash can move with water; archive bytes (`city.json`) do.

### Census: the ten bundled cities and a generated river

Sources: each archive (`fixtures/projects/<id>.cityflows.json`), its committed extract
(`fixtures/osm/*.osm`), and an Overpass fetch of 2026-12-02 of each archive's bbox for what the
extracts lack (`natural=coastline`, `waterway=drain|ditch|dock`, `natural=beach|sand|shingle`,
`man_made=pier|quay`, `embankment`, `barrier=retaining_wall`, and the water the query already asks
for, to compare; Zurich's fetch failed three times on Overpass errors, and Switzerland has no
coastline). Areas by a 10 m grid inside the import bounds; sea by the side of the nearest
coastline segment (land left, sea right). Numbers in `docs/findings/2026-12-02-water/census.json`.

| City | Bounds | Water drawn | In the extract (ways, rel = relations) | Missing or wrong | Pictures |
| --- | --- | --- | --- | --- | --- |
| Boston Logan | 19.34 km² | 0.001 km² | `natural=water` 2, `waterway=river` 1, **coastline 5** (not read) | **Sea 8.54 km² (44% of the bounds) drawn as plain land**; 21 coastline ways cross the bbox, 17 not in the extract; 12 beaches, 5 sand, 92 piers in OSM, not in the extract | `boston-2d`, `boston-3d`, `boston-3d-edge` |
| Freiburg | 1.62 km² | 0.029 km² | Dreisam (`water=river` 7 + rel 1), ponds; 81 lines, 4.1 km (stream 53, river 19) | 1.87 km of Gewerbebach lines outside any area, 2 m wide (1.2 to 2 m where tagged: right); the Bächle are `waterway=drain` (138 ways, 31 with `width`), not fetched; Dreisam flat in 3D | `freiburg-2d`, `freiburg-3d-street` |
| Munich | 2.16 km² | 67 m² | one pond | Nothing of note (a basin and a pond not in the extract) | none |
| Sindelfingen | 1.97 km² | 0 | **no water at all**: the extract has no `natural` or `waterway` tag (a road and rail supplement) | The Schwippe (river), Murkenbach (stream), Langer See (mostly outside), 19 basins of the plant in OSM | `sindelfingen-2d` |
| Philadelphia | 1.66 km² | 0.002 km² | 5 fountains and basins | Nothing | none |
| Lübeck | 2.71 km² | 0.422 km² | Trave, canal, harbour (`water=river` 10 + rel, `canal` 2, `harbour` 2 + rel); 27 lines, 7.9 km | 161 m of line outside areas; 75 piers, 3 quays, a beach and sand in OSM, not in the extract; **flat in 3D** | `luebeck-3d-street`, `luebeck-3d-above` |
| York | 1.85 km² | 0.098 km² | Ouse, Foss (`water=river` 3 + rel, `lock` 1) | All lines inside areas; **flat in 3D** | `york-3d-street` |
| London City | 2.70 km² | 0.569 km² | Royal docks (`water=basin` 6, `lock` 1), the Thames (rel `water=river`); 10 canal lines | No coastline in the bbox (the Thames here is a river relation, drawn); 16 piers not in the extract; **docks flat in 3D** | `london-city-3d` |
| Heathrow | 16.99 km² | 0.243 km² | reservoirs, lakes, ponds; 25 lines, 16.7 km | **16.6 km of river lines with no area and no width, drawn 2 m** (Duke of Northumberland's River, Longford River: 4 to 8 m on the ground) | `heathrow-2d`, `heathrow-3d` |
| Zurich | 19.84 km² | 0.091 km² | 72 areas (ponds, basins, wastewater); 175 lines, 24.9 km; the Glatt `width=15` | 21.0 km of stream lines with no width, 2 m; **61 culverts drawn as open water**; 158 m of service road at grade inside water areas (r:1321, r:1322 53 m each; r:5774/5, r:5920/1) | `zurich-2d`, `zurich-3d` |
| Generated (organic, seed 1, 6 blocks, river) | 1.1 km² | 0.042 km² | one `natural=water` `water=river`, 40 m wide, two bridges | Flat in 3D | `generated-3d-street`, `generated-3d-above` |

Pictures in `docs/findings/2026-12-02-water/`: `before-<name>.png` is main, `after-<name>.png`
the prototype below (3D only; the prototype changes no 2D drawing and no data). 2D pictures are
`before-*-2d.png` only.

What surprised: Boston's extract already holds 5 coastline ways that nothing reads; Sindelfingen's
extract has no water at all; Zurich draws its culverts as open streams across fields and aprons;
London City has no coastline (the Thames is a river polygon there), so Boston is the only bundled
city with a sea.

### The prototype (render only, phase 1)

`src/render3d/water.ts` (new, about 240 lines, with `water.test.ts`) and 20 lines in `render3d/scene.ts`
(including a stencil buffer on the canvas), flat ground only:

- The water areas and the waterway ribbons are united (`unionD`), so touching areas share no bank.
  Rings are wound before the union (outers and ribbons one way, holes the other): the first run
  left a ribbon wound against London City's Royal Albert Dock as a 2 m strip of land with two
  banks down the middle of the dock; `water.test.ts` pins it.
- The union's footprint writes the stencil before the ground plane draws (render order 1); the
  ground plane and the flat context ground skip marked pixels (`stencilFunc` not-equal), so the
  lowered water and its banks show through. Nothing outside the water polygons changes: roads,
  bridges, buildings, land use and paths keep their geometry, and a bridge deck over the water is
  drawn as before.
- Each edge, cut into pieces of at most 8 m, is a **quay wall** where a road centreline or a
  building outline is within 14 m of the piece, else a **grass slope** reaching into the water; a
  slope meets a wall at a shared vertex, so the bank has no gap. The drop is **inside the water
  polygon's edge**: the bank's top is the polygon edge at the ground plane, its foot lies inside.
- Depth by the water's mean width W (2 × area / perimeter): surface 0.1 W below the land, 0.3 to 2 m;
  bank foot 0.6 m below the surface; slope 0.3 W wide, 0.8 to 8 m. A 2 m stream drops 0.3 m, the
  Trave and the generated river 2 m.
- One extra mesh (banks and surface, vertex colours, Lambert) and one stencil mask: two draw calls.

Before (main's `scene.ts`) and after (the branch), the same cameras, headless Chromium with the GPU
(`bench/water-shots.ts --gpu`, 1700 by 1000, the canvas 1148 by 922), on a machine also running
another agent's benches (`docs/findings/2026-12-02-water/shots.json`):

| View | Frame ms | CPU render ms | Draw calls | Triangles drawn | Water triangles | Water build ms | Wall / slope m |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Boston, overview | 16.5 / 16.5 | 1.36 / 1.47 | 104 / 106 | 2,628,963 / 2,629,351 | 343 | 20.7 | 26 / 916 |
| Freiburg, Dreisam | 16.6 / 16.6 | 1.29 / 2.23 | 94 / 96 | 1,339,545 / 1,343,597 | 3,516 | 27.2 | 5,661 / 2,970 |
| Lübeck, Puppenbrücke | 16.6 / 16.5 | 0.94 / 1.03 | 82 / 84 | 1,495,413 / 1,501,425 | 5,365 | 19.1 | 4,922 / 11,400 |
| Lübeck, from above | 16.6 / 16.5 | 0.79 / 1.04 | 80 / 82 | 1,516,201 / 1,522,213 | 5,365 | 19.1 | 4,922 / 11,400 |
| York, Ouse | 16.5 / 16.6 | 1.17 / 1.08 | 78 / 80 | 1,655,367 / 1,658,127 | 2,407 | 14.7 | 4,798 / 1,964 |
| London City, dock | 16.6 / 16.6 | 1.63 / 1.62 | 102 / 104 | 1,744,312 / 1,747,706 | 3,226 | 9.0 | 4,943 / 6,464 |
| Heathrow, rivers | 16.6 / 16.5 | 1.93 / 2.20 | 130 / 132 | 8,288,601 / 8,304,847 | 14,344 | 54.6 | 7,476 / 31,282 |
| Zurich, streams | 16.6 / 16.6 | 1.44 / 1.36 | 91 / 93 | 6,121,837 / 6,152,587 | 26,097 | 69.0 | 9,954 / 47,764 |
| Generated, bridge | 16.5 / 16.5 | 0.79 / 0.91 | 56 / 58 | 348,197 / 348,791 | 576 | 3.5 | 115 / 2,052 |

Every frame stays at the 60 Hz display rate (16.5 to 16.6 ms) before and after; the CPU's part of a
frame moves by -0.1 to +0.3 ms except one Freiburg sample (+0.9 ms, within the noise of the loaded
machine: Lübeck's two views of the same scene differ by 0.25 ms); two draw calls; triangles drawn
+0.02 to +0.5% (each pass, shadows included); the build adds 3.5 to 69 ms to a 3D rebuild of 0.3
to 7.6 s. GPU time is not measured separately: the frames are capped by the display rate.

What the pictures show: walls along York's and Lübeck's quays and London City's dock front, grass
slopes along Lübeck's parks, the Museum Gardens in York and along the generated river; bridges
and their abutments untouched. Heathrow's and Zurich's 2 m ribbons keep only a hairline of water
between their slopes: a 2 m default is too narrow to read (decision 4).

Not in the prototype: terrain (the water keeps today's drawing on terrain), the dark palette and a
palette switch (colours are taken at build), the Surroundings switch (the water stays when it is
off), below-ground mode and basemap tiles over the water, beaches (no beach data is imported),
piers, the sea (no data), 2D.

## Goal

The sea is drawn where OSM's coastline puts it; a river or stream with no area is drawn at its
width; in 3D every water surface lies below the land behind a bank (a quay wall in town, a slope or
a beach elsewhere). Simulation, compiled networks, routes and demand stay identical.

## Scope

In: `src/importers/osm/context.ts` (water `sub`, waterway `sub`, the tunnel rule, the call below),
`src/importers/osm/coastline.ts` (new: chains, clip, close), `src/importers/overpass.ts` (query 14:
`way[natural=coastline]`, phase 4 piers and beaches), `src/schema/city.ts` and `city.schema.ts`
(additive: `sub` on line features), `docs/architecture.md` section 3 (context), `src/render3d/water.ts`,
`src/render3d/scene.ts`, `src/render3d/context.ts` (water left out of the flat ground where banks
are drawn), `src/render/layers/context.ts` and `src/render3d/context.ts` (line widths by class),
`src/render/style.ts` (bank and beach colours, light and dark), `fixtures/osm/boston-logan.osm` (the
coastline ways appended, phase 3), `fixtures/osm/ATTRIBUTION.txt`, the ten archives (rebuilt, phase
3), `bench/water-shots.ts`, tests. Out: `src/sim`, `src/network`, `src/routing`, `src/demand`,
`src/citygen` (the generated river is drawn by the same render; its XML is unchanged, its `City`
only by decision 8), the
airside lead's files, per-id curation, OSM edits.

## Phases

1. **Census, contract, prototype** (this). *Gate:* the owner reads the table and the pictures and
   takes the decisions below.
2. **Banks in 3D (render only).** The prototype made whole: colours as tokens in both appearances
   and a palette switch; below-ground mode and basemap tiles skip the water too; water on terrain
   lowered from its `lowestGround` by the same rule, or left flat (decision 9); bank type by the
   rule of decision 6, with the water `sub` once phase 3 has it. *Gate:* tests below; pictures of
   Lübeck, York, London City, Freiburg and a generated river before and after, street zoom and from
   above; the 3D frame time on Lübeck and Boston within 5% of main on the same machine (GPU flag);
   no archive or hash moves.
3. **The sea and line widths (importer).** `coastline.ts`: join `natural=coastline` ways into
   chains by end nodes; clip each chain to the bounds (bbox or the polygon import's ring); close the
   sea by walking the bounds clockwise (north up) from each exit to the next entry, so the sea is on
   the right; a closed counter-clockwise ring inside is an island (a hole), a closed clockwise ring
   is sea; with no chain crossing the bounds, the bounds are sea when their centre is on the sea side
   of the nearest coastline, else land; a chain ending inside the bounds (broken data) gives no sea
   and a warning diagnostic (decision 3). Output: `water` areas with `sub: 'sea'`, clipped and
   rounded like every context area. Water `sub` from `water=*` where tagged; waterway lines keep
   their class as `sub`; lines in any tunnel left out (decision 5); the query asks for coastlines
   (version 14); Boston's extract gets its 17 missing coastline ways appended from a dated fetch,
   nothing else changes in it (decision 2). The ten archives rebuilt. *Gate:* a diff of each
   rebuilt `city.json` against main's with context water and waterway features masked is empty (if
   anything else moves, it is a separate finding and phase 3 stops); Boston's sea 8 to 9 km² and no
   road at grade in it outside bridges and piers; T488 tests; `tests/city/bundled-cities` green.
4. **Piers and beaches.** `man_made=pier` areas imported (class `landuse`, `sub: 'pier'`, ranked over
   water in 2D, cut from the water footprint in 3D with walls along them), `natural=beach|sand|shingle`
   as `landuse` `sub: 'beach'` with a sand colour, and a bank touching a beach drawn as a beach slope.
   Query and extracts for Boston (92 piers, 17 beach and sand), Lübeck (75 piers, 2), London City (16
   piers) by the same append. *Gate:* as phase 3.

## Tests that fail without it

- `tests/importers/T488-coastline.test.ts`: "a coastline crossing the bbox gives a sea area on its
  right"; "an island ring is a hole in the sea"; "a closed clockwise ring is sea"; "the polygon
  import's ring clips the sea"; "with no crossing chain the bounds are sea or land by the nearest
  coastline's side"; "an open coastline gives no sea and a warning".
- `tests/importers/T488-waterways.test.ts`: "a river line keeps its class"; "`natural=water` with
  `water=canal` is `sub: 'canal'`"; "a culvert is left out".
- `tests/render/T488-water.test.ts`: 2D "a river line without width is drawn at the river default";
  3D (`buildWater`) "the surface lies below the ground plane"; "every bank vertex lies inside or on
  the water polygon" (the drop is inside); "an edge beside a road is a wall, a free edge a slope";
  "two touching water areas have no bank between them".
- `tests/city/T488-water.city.test.ts`: "Boston's sea is 8 to 9 km² and no road at grade lies in it
  outside bridges"; "every archive's non-water context and network are main's".
- `tests/e2e/T488-water.spec.ts` (light tier): "Lübeck in 3D draws water below the land with walls
  and slopes" (`data-water` counts, a pixel below the quay is water-coloured).

## Identical

Compiled networks, routes, simulation state hashes, demand (places, persons, trips) in every city:
no module outside the importer's context and the renderers reads water (finding 6). Every generated
plan's XML, and T465's pinned `City` hashes (their plans have no river). Phase 2 changes no data at
all. Not identical: the archives' `city.json` (context water and waterway features only, phase 3 and
4), the query version, Boston's extract (coastline ways appended), a generated `City` with a river
(its water area's `sub` becomes `river`, decision 8), tree and furniture placement where the sea now
lies (render only).

## Risks

- **Coastline orientation.** A reversed chain turns land into sea; the Boston city test (no road at
  grade in the sea) catches it. OSM's coastline is checked worldwide, so errors are rare but real.
- **Roads mapped inside water.** Zurich has 158 m of service road at grade inside water areas
  (over basins); with the water lowered they cross a hole on their own surface, like a deck. Listed,
  not curated (owner's OSM rule, 2026-11-20).
- **Narrow water at sharp bends.** A mitred slope foot can cross the far bank where the water is
  narrower than twice the slope; it lies below the surface except for streams under 3 m. Phase 2's
  test "every bank vertex inside" bounds it.
- **Frame time.** Banks add about one triangle pair per 8 m of shore (Boston's coastline in the bounds:
  26 km, about 6,500 bank triangles) and two draw calls; the stencil needs a stencil buffer on the canvas.
- **Pictures not data.** The bank type is a rule of distance to roads and buildings, not the mapped
  `embankment` or `retaining_wall` (Freiburg 32 and 178, York 8 and 68 in OSM, most not in the
  extracts); decision 6.
- **Pier and beach data are not in the extracts**; until phase 4 Boston's piers are under the sea.

## Owner decisions

The owner approved every recommended default below on 2026-12-03 ("Approve defaults").

| Question | Recommended | Reason |
| --- | --- | --- |
| 1. Where the sea comes from | Assembled from `natural=coastline` in the importer, closed against the bounds | The extract carries it; no new data source (prepared land and water polygons are a separate world-wide dataset) |
| 2. How the extracts get coastlines | Append the missing coastline ways (dated fetch) to the committed extract; Boston only | A fresh extract moves every road and pin; Boston is the only bundled city with coastline in its bbox |
| 3. Broken coastline (a chain ends inside the bounds) | No sea, one warning diagnostic | A guessed closure can flood the city; failing visibly is the boundary rule |
| 4. Width of a river or stream with no area and no `width` | River 6 m, canal 8 m, stream 2 m (today's 2 m) | OSM's own definitions: a stream can be jumped across, a river cannot; Heathrow's rivers are 4 to 8 m |
| 5. Waterways in tunnels | Leave out every `tunnel` other than `no` (culverts, covered) | Zurich draws 61 culverts as open water across fields and aprons |
| 6. Bank type | Quay wall where a road or building is within 14 m of the edge or the water is a canal, harbour, dock, lock or basin; beach slope where a beach or sand area touches (phase 4); grass slope otherwise | Reads as the owner described (embankment in town, slope or beach elsewhere) with data every city has; mapped `embankment` and `retaining_wall` are too sparse in the extracts |
| 7. Where the drop is | Inside the water polygon's edge | Roads, buildings, land use, paths and bridges are untouched; the surface is narrower than the polygon by the slope |
| 8. Water `sub` and line `sub` (schema) | Additive: `sub` on line features (the waterway class); water areas' `sub` from `water=*` where tagged | Needed for widths (4) and walls (6); additive and optional as TASK-096 and 106 were; no version bump. Generated rivers become `sub: 'river'`, so their `City` changes in the river cases only |
| 9. Terrain | Lowered from the ring's `lowestGround` by the same rule in phase 2; if the terrain cut leaves seams, left flat on terrain and listed | No bundled city ships terrain (all ten are flat), so the gain is in imports with terrain only |
| 10. Depth and slope | Surface 0.1 × mean width below the land (0.3 to 2 m), foot 0.6 m lower, slope 0.3 × width (0.8 to 8 m) | Visible at street zoom without wells in small streams; 2 m is a typical town quay |
| 11. 2D | Sea and widths only; no bank drawn in 2D | 2D is the plan view; the step is a 3D matter |
| 12. Piers and beaches | Phase 4, after the sea | Boston's sea without its 92 piers hides them; they need query and extract work of their own |
| 13. Freiburg's Bächle (`waterway=drain`) | Not here; a later task if wanted | 0.3 to 0.5 m gutters, 138 ways; they need the query, an extract append and a drain width |
| 14. Order | Phase 2 first (render only, nothing moves), then 3 and 4 as one archive round | One rebuild of the archives |

Parallel with: anything not touching the importer's context, the archives or `render3d/scene.ts`.
