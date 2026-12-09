# TASK-514: terrain in 3D, made cheaper; no bundled place turned on

Branch `task/514-terrain`, from main `2d9c910d`, merged up to `2a83dc9e` (PR 116, drawn map styles). The owner's rule (2026-12-09 run rules): terrain turns on in a bundled
place only if its 3D load stays within 1.5x the flat load; otherwise it stays off and the report says why.

Result: terrain's 3D load is 1.9x (Freiburg), 1.5x (Munich) and 3.1x (Sindelfingen) faster than on main, with the
same look. It still costs 2.5x to 3.4x the flat load, so **every bundled place stays flat** and no archive changes.
Along the way the speed work found and fixed a terrain defect on main: ground spikes hundreds of metres tall along
excavation banks.

## Places and relief

Only three bundled places have a terrain grid in the repository (`fixtures/terrain/`). There is no tile cache, and
the brief did not approve downloading tiles, so the others (York, Lübeck, Philadelphia, the four airports) were not
measured. Relief inside the playable area, from the grids:

| Place | Height range (area) | Height range (on roads) | Relief over 10 m |
|---|---|---|---|
| Freiburg | 261.2 to 320.1 m (58.9 m) | 40.4 m | yes |
| Sindelfingen | 414.2 to 447.4 m (33.2 m) | 29.7 m | yes |
| Munich (Donnersberger) | 516.5 to 534.8 m (18.3 m) | 14.4 m | yes |

All three qualify by relief. None meets the 1.5x load bar (below), so `bench/bundled-cities.ts` still builds them
flat. An unmeasured place would not pass the bar either: the cost grows with the grid's cells and the overlays
draped on them, not with the relief.

## Load times

Production builds (`vite build`), Playwright Chromium with the GPU, 1440x900. Each run opens `?city=<id>`, waits for
the first 2D frame, then clicks 3D. *Load* is the time from that click to the `cityflows:first-frame-3d` mark.
*Build* is the 3D scene build (`canvas.dataset.buildMs`).

Runs alternate main and branch: three rounds of all six variants. The figures are medians of 3. The `-terrain`
variants are each committed archive plus its fixture grid. They were written to scratch, never committed, and
removed afterwards.

On main `2a83dc9e` (after PR 116) and the merged branch, on a lightly loaded machine:

| Place | | Flat load | Terrain load | Ratio | Flat build | Terrain build |
|---|---|---|---|---|---|---|
| Freiburg | main | 1,725 ms | 8,373 ms | 4.9x | 1,282 ms | 7,872 ms |
| | branch | 1,731 ms | 4,364 ms | **2.5x** | 1,286 ms | 3,855 ms |
| Munich | main | 1,676 ms | 5,510 ms | 3.3x | 1,257 ms | 5,015 ms |
| | branch | 1,437 ms | 3,578 ms | **2.5x** | 1,031 ms | 3,129 ms |
| Sindelfingen | main | 720 ms | 7,336 ms | 10.2x | 453 ms | 7,035 ms |
| | branch | 706 ms | 2,378 ms | **3.4x** | 439 ms | 2,059 ms |

Before the merge, on main `2d9c910d` with the machine heavily loaded (about 90% CPU), the ratios were the same:

| Place | main | branch |
|---|---|---|
| Freiburg | 4.9x (2,717 to 13,435 ms) | 2.6x (2,960 to 7,655 ms) |
| Munich | 3.1x (2,892 to 9,054 ms) | 2.5x (2,309 to 5,667 ms) |
| Sindelfingen | 9.5x (1,151 to 10,987 ms) | 3.1x (1,143 to 3,596 ms) |

Flat rendering is identical on main and the branch. Scene signatures match for all ten bundled cities: triangle
counts, area, height moments and colour sums of every layer. Flat load times match, with one exception: Munich's
flat load is 14% faster. The gore-height cache (below) causes it, because Munich's ramps make some roads non-level
even without terrain.

### Why 1.5x is out of reach this way

To pass, the terrain load must stay within half the flat load: about 0.9 s in Freiburg, 0.7 s in Munich and 0.35 s in
Sindelfingen. The branch spends 2.6 s, 2.1 s and 1.7 s. What remains on the branch is spread across many steps, each a few hundred milliseconds in Freiburg:

- the land-use colouring of the ground (`buildTerrainGround`)
- cutting building and water footprints out of the ground (`cutGround`)
- the coplanar merge (`mergeGroundPlanes`)
- draping walkways, places and paint over the grid triangles
- the flat asphalt (`terrainAreas`)

Each step does exact clipping that the look depends on. Even moving the ground steps (mesh, cut, colouring) to a
worker in parallel would leave about 1.8x in Freiburg. A coarser grid or a level of detail would change the look, so
it is a separate decision. Parked here with this finding (two attempts per approach; the exact-look approach took
several rounds).

## Profile on main and what changed

Freiburg on main, terrain: the 3D build took 12.7 s against 2.1 s flat. The CPU profile (CDP in the browser, and
`--cpu-prof` on a Node harness that repeats `Scene3D.setCity`'s geometry steps) showed:

1. **Land-use colouring sent most ground triangles through clipper.** It tested bounding boxes against area edges,
   so 23,000 triangles went through two boolean operations each, against whole land-use outlines of thousands of
   vertices. Now `prepareAreas` (`src/render3d/terrain.ts`) does an exact triangle-edge touch test (a Flatbush of
   edges and separating axes) and a prepared point-in-polygon test (`preparePolygon`). Only triangles an edge touches
   are clipped, and `cropRings` cuts long rings to the triangle's box (plus 1 m) first. The same test now serves
   `cutGround`, the draped patch fill and `clipGround`.
2. **Footprint cuts clipped against every nearby patch.** Now only the patches that cross a triangle cut it. A
   triangle inside a patch is dropped, and one outside all patches is kept as it is.
3. **Flat asphalt (`terrainAreas`) unioned whole road outlines.** It took 5.2 s in Sindelfingen. Now each grid cell
   cuts its nearby road areas to the cell (Sutherland-Hodgman) before the union, and clips the union to the cell's
   two triangles.
4. **The ground mesh draped its own grid cells.** When the bounds lie on grid lines, the cells are already the grid
   triangles. Drape is now skipped there; a basemap tile's partial cells still drape.
5. **Smaller costs:**
   - Heights are decoded once into a `Float64Array`. `groundAt` and `surfaceAt` give the same values.
   - `mergeGroundPlanes` uses numeric keys instead of joined strings.
   - A level road at grade reads the ground surface directly (`src/render3d/heights.ts`). Before, it searched for its
     station, which gave the same height.
   - Gore heights are computed once per distinct point (`src/render3d/markings.ts`).
   - Bank edges visit only the grid lines in their range.
   - `ringBounds` is a loop.

Mesh comparison with main, top-down sampling at 1.37 m and 0.31 m:

- Road surfaces, places, sidewalks and footways: identical in cover and height in all three places.
- Ground: identical in cover. Heights differ at 113, 4 and 23 of 0.9 to 2.1 million samples, inside two small
  buildings, where main's hole triangulation was already wrong at one spot.

Pixel diffs of the five 3D views, main against branch:

| Picture | Pixels that differ |
|---|---|
| Sindelfingen, Munich | 0.000% |
| Freiburg overview, east | about 0.02% |
| Freiburg Dreisam | 0.45% (the bank fix below) |

## Geometry on terrain

**Spikes (fixed).** Main drew 42 triangles in Freiburg's coloured ground with heights far outside the terrain, the
tallest 940 m. Munich had 2.

- *Cause:* an excavation bank a few hundredths of a millimetre off the vertical (after vertex snapping) was clipped
  by a land-use edge. Its near-singular plane turned clipper's 0.01 mm rounding into metres.
- *Fix:* ground triangles within about 3 degrees of the vertical are now banks (`steep`), kept whole as exactly
  vertical ones already were. No spike is left in any of the three places.
- *Test:* `tests/render/V105-terrain.test.ts`, "TASK-514 an excavation bank off the vertical keeps its heights when
  coloured". It fails on main with a height of 11.76 m on a 10 m bank.

**Dreisam banks.** Main drew the north bank in Freiburg as a saw of half quads. The branch draws it whole (pictures
below).

**Water.** TASK-488's level water stays flat at the lowest bank level, so its banks run up to 14 m tall along the
Dreisam. This is unchanged.

**Floating, buried, roads through hills.** The road, sidewalk, place and paint heights are identical to main's, so
nothing floats or sinks more than on main. The overview pictures show roads following the ground.

Places lists: no city changes, and flat rendering is identical in all ten cities (signatures above). So no place of
the 12-05 or 12-06 `places.json` lists changes, and there were none to re-shoot.

| | |
|---|---|
| ![Freiburg Dreisam, main](freiburg-dreisam-main.png) | ![Freiburg Dreisam, branch](freiburg-dreisam-branch.png) |
| Freiburg, Dreisam, main: half-quad bank, a spike line (bottom right) | branch: bank whole, no spike |
| ![Freiburg overview](freiburg-overview-branch.png) | ![Freiburg east](freiburg-east-branch.png) |
| Freiburg overview on terrain (branch) | Freiburg towards the Schlossberg (branch) |
| ![Sindelfingen](sindelfingen-overview-branch.png) | ![Munich](munich-overview-branch.png) |
| Sindelfingen on terrain (branch, identical to main) | Munich on terrain (branch, identical to main) |

## Map styles (PR 116)

The style pass draws outlines from depth and normals and gives Low poly flat facets, so the terrain was checked in
every style of the Visual quality panel: Standard, Diorama, Linework, Low poly and Cartoon. Each style was shot in
the three Freiburg views on main `2a83dc9e` and the branch, and in the Sindelfingen and Munich overviews on the
branch. Every style draws the terrain without errors. No style outlines the grid's folds, and Low poly shows no
facets on the gentle slopes.

Main and the branch differ only where the branch fixes main:

| Style | Freiburg Dreisam view | Overview and east views |
|---|---|---|
| Standard | 0.45% | 0.02% |
| Diorama | 0.50% | 0.02 to 0.04% |
| Linework | 0.91% | 0.04 to 0.06% |
| Low poly | 0.55% | 0.02 to 0.04% |
| Cartoon | 1.0% | 0.04 to 0.09% |

The outline styles make main's spikes plainer. In Cartoon, main shows a green spike rising off the picture (top
centre), a thin one over the blocks and the half-quad bank; the branch shows none of them.

| | |
|---|---|
| ![Cartoon, main](freiburg-dreisam-cartoon-main.png) | ![Cartoon, branch](freiburg-dreisam-cartoon-branch.png) |
| Freiburg, Dreisam, Cartoon, main `2a83dc9e` | Cartoon, branch |

## Gates

- Traffic: terrain does not touch the network or the simulation (`src/network/heights.ts` has no terrain), and no
  archive changes, so the mornings were not run.
- Airside identical: `bench/airside-delay.ts --checks --vehicles` for LCY d1, ZRH d1 (`--daily 730`), LHR p1 (06-08)
  and BOS d1 match the `984ebfb8` references in every field but `wallS`.
- Archives: none rebuilt, so none changed.
