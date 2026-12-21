# TASK-580: LiDAR spike in Ithaca: our classification, roof shapes fitted to the points, and trees

Owner request 2026-12-21: "ok to all. build the plan, and hand this over to another agent on a powerful machine".
Second step of `docs/decisions/2026-12-21-data-sources.md`, after TASK-579 (the source contract and
`bench/withhold.ts`). Read the decision note first, then this file.

## Owner decisions (2026-12-21)

1. **Fetching:** the LiDAR is fetched by a Python step outside the app (`bench/lidar/fetch_ept.py`, run with `uv`).
   It decodes LAZ and writes plain LAS. The app's code reads LAS only. The JavaScript LAZ decoder (laz-perf) is
   Apache-2.0, which GPL-2.0 code cannot include, so add no LAZ dependency.
2. **Porting Gheospatial:** the owner grants porting the lab's Gheospatial code
   (https://github.com/EnvironmentalSystemsLab/Gheospatial, C#, no licence file) into CityFlows. Add a `NOTICE`
   entry naming the repository, its commit, "the owner's grant of 2026-12-21" as the licence, and the
   destination files.
3. **Schema:** a marked area in which LiDAR trees replace generated trees is approved (contract below).
4. **Areas:** three development areas and one held-out area, in `bench/lidar/areas.json`.

## Setup on a new machine

Nothing here depends on files outside git, except the two public downloads the scripts make.

- **Software:**
  - Node 22 or later, npm
  - `uv` (it installs Python 3.11 or later and the pinned packages itself)
  - git
  - optionally the .NET 8 SDK, for the Gheospatial comparison
- **Machine:** 16 GB of memory or more, and 10 GB of free disk.
- **The CityFlows branch:**

  ```
  git clone https://github.com/Chengxuan-Li/cityflows.git && cd cityflows
  git switch task/580-lidar-spike && npm ci
  ```

  It is cut from main (`71d25073`) and holds TASK-579 and this brief. Work on it and push to it. Do not merge
  it, do not merge main's later work into it unless you need it, and open no pull request unless the owner asks.
- **Gheospatial,** next to the CityFlows checkout:
  - Clone it with `git clone https://github.com/EnvironmentalSystemsLab/Gheospatial.git`, then
    `git -C Gheospatial checkout 4a3eeb8`.
  - Its organisation may need the owner to grant you access.
  - Read `Reconstruction/README.md` and the `Reconstruction/Core/*.cs` files first:
    - `LidarClassifier.cs`: ground and building classes
    - `Canopy.cs`: trees
    - `Roofs.cs` and `Reconstructor.cs`: plane fitting and the fallbacks
    - `Research/README.md`: when a roof can be trusted
  - `Examples/IthacaFootprintData.geojson` holds the reference heights (`BldgHeight_M_ESL`). Use it for scoring
    only. Do not copy it or its values per building into CityFlows; its redistribution terms are unreviewed.
- **The Ithaca city,** about 3 minutes. Ithaca is not a bundled city, and its fixture branch stays private.

  ```
  node --experimental-strip-types --import ./bench/register.ts bench/lidar/ithaca.ts
  ```

  This writes `lidar-data/ithaca/ithaca.cityflows.json`: 8,102 buildings, with terrain. The whole of
  `lidar-data/` is ignored by git; never commit anything from it. Open the project in the app with Open in the
  toolbar (`npm run dev`).
- **The LiDAR,** a few minutes and under 1 GB of cache:

  ```
  uv run bench/lidar/fetch_ept.py
  ```

  This writes `lidar-data/<area>.las` for each area plus `lidar-data/index.json`. Downtown measured on
  2026-12-21:
  - 880,899 points with the 110 m margin
  - flown on 2020-05-13
  - survey classes: 1 (unclassified, 48%), 2 (ground, 51%), 7 (noise), 17 (bridge decks), 18
  - no building or vegetation classes
- **Check the baseline:**

  ```
  node --experimental-strip-types --import ./bench/register.ts bench/withhold.ts \
    lidar-data/ithaca/ithaca.cityflows.json ../Gheospatial/Examples/IthacaFootprintData.geojson BldgHeight_M_ESL
  ```

  It must print "drawn today" at 3.70 m median error and "drawn with measured fallbacks" at 1.20 m.

## Build

A TypeScript pipeline from LAS to a copy of the Ithaca project with LiDAR heights, roofs and trees, and an
evaluation run. The algorithms go in plain modules under `src/importers/lidar/`, with no Node or DOM APIs, so
Vitest can test them and a later task can run them in a worker. File work goes in `bench/lidar/`.

1. **Read LAS** (`las.ts`): LAS 1.2 to 1.4, point formats 0 to 10. Read x, y, z, intensity, return number, number
   of returns, classification and GPS time into typed arrays. Points within one area fit in memory; process
   larger extents in 320 m tiles with a 108 m margin, as Gheospatial does.
2. **Change frames** (`utm.ts`): UTM 18N (WGS 84) to longitude and latitude to the city's local frame
   (`src/geo/projection.ts`). Write the transverse Mercator inverse yourself (a few dozen lines, Snyder's series)
   and add no projection library. Test it against fixed points to the millimetre.
   - Check how well the LiDAR lines up with OSM. Measure the shift of building edges, which is also input to
     step 5.
   - NAD83(2011) and WGS 84 differ by about a metre here. The per-building shift search absorbs that; do not
     add a datum shift.
3. **Classify** (`classify.ts`). Output the LAS classes 2, 6, 3, 4, 5, 9, 17, 7, plus 1 for unresolved.
   - Keep the survey's ground (2), noise (7, 18) and bridge decks (17).
   - Where the survey has no ground, use Gheospatial's ground method: low points in 2 m cells, openings of
     radius 1, 4 and 12 cells, filling within 24 cells, a 0.32 m band.
   - **Buildings (6):** Gheospatial's plane-support rule, with OSM footprints lowering the support needed, as
     there.
   - **Vegetation (3, 4, 5),** which Gheospatial lacks: points more than 0.5 m above ground and not
     building, from:
     - multiple returns;
     - local scatter, using the eigenvalues of the 1 m neighbourhood (low planarity);
     - height above ground: low under 2 m, medium 2 to 5 m, high above 5 m.
   - **OSM masks:** bridges (road and rail ways tagged `bridge`, by their width) are never building or ground.
     Water areas are 9 and never ground. Power lines are never building.

     The city keeps no road or rail tags, so read the masks from the extract `lidar-data/ithaca/ithaca-city.osm`
     with the importer's parser.
4. **Ground grid:** none in this task. Heights are stored above ground, and the app sets buildings and trees on
   its own terrain. Report how far the LiDAR ground lies from the app's terrain in each area (median and P90), as
   input to the terrain task.
5. **Buildings** (`roofs.ts`), for each OSM building in an area:
   - **Registration:** find the shift within ±2 m, in 0.25 m steps, that maximises the building points inside
     the footprint. Use one shift per area if per-building shifts scatter. Record the shift.
   - **Points:** building points inside the footprint shrunk by 0.5 m (to skip eave overhangs), heights above the
     ground at the footprint.
   - **No support:** under 30% of the footprint covered by building points means no LiDAR value. Record whether
     the cause is canopy (vegetation above) or that the building is missing from the survey.
   - **Shapes:** fit only the shapes `buildRoof()` (`src/render3d/roofs.ts`) draws on that footprint. Check first
     how it draws each shape on L-shaped and other non-rectangular outlines, and leave out shapes it cannot draw.
     For each shape:
     - ridge along or across the footprint's main axis, and for skillion the downhill side;
     - eave and ridge heights by least squares, or a grid search with 0.1 m steps;
     - build the candidate with the same roof code the renderer uses, so what is fitted is what is drawn.
   - **Scoring:** a robust residual (Huber, 0.15 m) over the points, plus a complexity penalty (BIC, or a fixed
     cost per extra plane) tuned on the development areas only.
   - **Output:**
     - `heightM` is the ridge;
     - `roof: { shape, heightM: ridge - eave, directionDeg or orientation }`;
     - `sources` for `heightM` and `roof`, naming `usgs-3dep-ny-fingerlakes-2020`;
     - a confidence from coverage, the residual, and the gap to the second-best shape where the roof is hidden.

     Do not add the confidence where it means nothing.
   - **Stepped buildings** (a residual that stays high with clusters of planes at different heights) are flagged,
     not split into parts. Splitting is a later task.
   - **OSM tags win:** where a building has OSM `roof:shape`, keep the shape and fit its heights and direction.
     OSM `height` (2 buildings in Ithaca) is kept.
6. **Trees** (`trees.ts`):
   - Port `Canopy.cs`:
     - 1 m canopy grid from vegetation points, smoothed;
     - highest first, with spacing that scales with height;
     - minimum height 3 m;
     - at least 8 crown hits over at least 3 cells;
     - crown radius at most 0.45 times the height.
   - **Output:** position, `heightM`, `crownM` (the crown's diameter, as OSM's `diameter_crown`).
   - **Matching OSM trees:** a LiDAR crown within its radius of an OSM tree point updates that point (`heightM`,
     `crownM` and their `sources`; position and species tags stay OSM's). Other crowns become new tree points
     whose `pos`, `heightM` and `crownM` name the LiDAR source.
   - **Leaf type:** the survey was flown on 2020-05-13, around leaf-out in Ithaca. Leave `sub` unset unless the
     crowns' return structure separates evergreen from deciduous on the OSM trees that carry `leaf_type`. Report
     either way.
7. **Apply** (`apply.ts` and `bench/lidar/run.ts`):
   - Read `ithaca.cityflows.json` and the areas' LAS.
   - Write `lidar-data/ithaca/ithaca-lidar.cityflows.json` with:
     - `City.sources['usgs-3dep-ny-fingerlakes-2020']`: name, licence "public domain (US government work)",
       attribution "USGS 3D Elevation Program", date 2020-05-13;
     - the changed buildings and trees;
     - `context.surveyedTrees` set to the areas' boxes.
   - It must open in the app and pass `citySchema`.
8. **Schema and renderer:**
   - **Contract,** approved by the owner and the lead: add `surveyedTrees?: Vec2[][]` to `City['context']`. It
     holds closed rings in local metres, in which the trees are the mapped tree points only: the renderer adds
     no generated tree (land cover, yard, street or allotment trees) whose position is inside a ring. Mapped tree
     points draw as before.
   - Update `src/schema/city.ts`, `city.schema.ts` and `docs/architecture.md` beside TASK-579's text. No schema
     version bump.
   - **Roofs:** a building with a fitted roof must get no guessed roof. `mappedRoofShape` in
     `src/render3d/facade-style.ts` gates them; confirm it with a test, including a fitted flat roof.
   - **Map credits:** the map's corner (`MapCorners` in `src/ui/run-bar.tsx`) lists the `City.sources`
     attributions after the import's.
9. **Comparison:** run Gheospatial on the same areas, if .NET 8 is available:

   ```
   dotnet run -c Release --project Reconstruction/Cli -- <lidar-data folder with the .las> \
     Examples/IthacaFootprintData.geojson <out> --bounds <box> --epsg 32618 --classify
   ```

   Report its numbers beside ours.

## Evaluation, fixed before any code runs

Tune on the development areas (downtown, cascadilla, artsquad). Score the held-out area (fallcreek) once, at the
end, with the settings frozen, and report it separately. Report every number, including the ones that miss.

| What | Measure | Target |
| --- | --- | --- |
| Ground | Our ground against the survey's class 2, where the survey has it | recall 98% or more, precision 93% or more |
| Buildings classified | Share of each footprint's 1 m cells with a class 6 point; footprints of 50 m² or more with a reference height of 3 m or more | median 80% or more |
| Vegetation classified | OSM tree points with high vegetation within 3 m | 80% or more |
| Height | The fitted ridge against the reference heights (`bench/withhold.ts` logic; the reference's definition, ridge or mean, is unknown, so report the bias too) | median error 1.0 m or less, P90 3.0 m or less |
| Roof surface | Withhold 20% of class 6 points before fitting, then measure the vertical distance to the drawn roof, per building, median over buildings | median 0.25 m or less, P90 1.5 m or less; Gheospatial's numbers beside |
| Roof shape | Agreement with OSM `roof:shape` in the areas | report (few tags) |
| Coverage | Buildings with a LiDAR value; with high confidence; flagged stepped; with no support (canopy or missing) | report |
| Trees | OSM trees matched by a crown within 3 m; crowns per hectare against Gheospatial's | 70% or more; report |
| Registration | The shift found per area and its scatter | report |
| Cost | Pipeline time and peak memory per area; 3D frame time with an area's LiDAR trees against without (Model city style, High) | frame time within +10% |
| Look | Before and after screenshots of each area in 3D, and an aerial check of tree positions (`bench/aerial-overlay.ts`) | owner's review |

Screenshots of Ithaca stay in `lidar-data/`. Ask the owner before committing any image of Ithaca.

## Tests

`tests/importers/T580-*.test.ts` and `src/importers/lidar/*.test.ts`:

- LAS read of a small synthetic file written by the test, in formats 1, 6 and 7.
- UTM conversion at fixed points.
- Classification of a synthetic scene: a gabled house, a tree, ground, a bridge deck under an OSM bridge.
- Roof fitting recovers shape, direction and heights of synthetic gabled, hipped, skillion and flat roofs with
  noise, and of a gabled roof with one side hidden.
- The tree finder finds two separate crowns and merges no crown with a roof.
- `surveyedTrees` survives save and open and removes generated trees inside it.
- A fitted roof gets no guessed roof.

`npm run check` and `npm run test:city` must pass.

## Report

When done, fill these in:
- `## Results` in this file: the table above with numbers, then what failed and why.
- The TASK-580 row in `docs/plan.md`.

Commit with Conventional Commits and push to `task/580-lidar-spike`.

## Not in this task

- The LiDAR ground grid (the next task, informed by the numbers in step 4).
- Splitting buildings into parts.
- Overture.
- City-wide runs: four areas only.
- Leaf type beyond the check in step 6.
- Shipping measured fallbacks.
- Any change to bundled cities.
