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

## Results

Run 2026-12-21 by the agent on the owner's workstation (Windows 11, Node 24, .NET 10 SDK with the .NET 8
runtime). Setup checked first:
- `bench/lidar/ithaca.ts` wrote 8,102 buildings, with terrain, in 1 min 28 s.
- `fetch_ept.py` wrote the four areas in 2 min 21 s, 77 MB of cache. All four were flown on 2020-05-13 (LAS 1.4,
  format 1). Downtown is 880,899 points, classes 1: 426,860, 2: 452,289, 7: 1,116, 17: 632, 18: 2, as above.
- `bench/withhold.ts` printed 3.70 m drawn today (bias +3.60) and 1.20 m with measured fallbacks (bias 0.00), on
  3,001 scored buildings. TASK-579 scored 2,986, on an older extract.

Tuning used the development areas only:
- the ground slope term (`slopeThreshold` 1 of 0 to 8) and band (0.32 m of 0.25 to 0.4);
- the roof plane cost (0.001 of 0 to 0.004) and least pitch (8° of 3° to 12°);
- last returns inside footprints, left off: 1.5 to 2 points more classified, 0.02 to 0.05 m worse roofs.

The settings were then frozen (`lidar-data/out/frozen-sources.sha256` holds the sources' hashes) and all four
areas run once, `bench/lidar/run.ts downtown cascadilla artsquad fallcreek`, 42 s in all. Fallcreek, the
held-out area, was scored in that run only. A second run of the same frozen code added the false-ground breakdown
below and changed no number.

| What | Target | downtown | cascadilla | artsquad | **fallcreek (held out)** |
| --- | --- | --- | --- | --- | --- |
| Ground recall / precision, % | ≥ 98 / ≥ 93 | 99.7 / 92.1 | 90.8 / 93.3 | 98.9 / 92.3 | **99.8 / 79.7** |
| Buildings classified, median of footprints, % (registered) | ≥ 80 | 78.5 (80.3) | 63.4 (66.3) | 84.9 (85.1), 4 footprints | **88.1 (90.5)**, 136 footprints |
| Vegetation classified, OSM trees with high vegetation within 3 m | ≥ 80% | no OSM trees | no OSM trees | 2 of 2 | **no OSM trees** |
| Height, ridge against reference: median / P90 / bias, m | ≤ 1.0 / ≤ 3.0 | 1.2 / 2.6 / +1.1 (77) | 0.6 / 2.1 / +0.4 (54) | 2.4 / 3.0 / +2.4 (4) | **1.4 / 2.5 / +1.4** (170) |
| Height, mean roof (eave + half the rise): median / bias, m | report | 0.29 / +0.06 | 0.60 / −0.55 | 0.65 / −0.65 | **0.21 / +0.15** |
| Height drawn today: median, m | report | 3.5 | 2.5 | 7.8 | **3.8** |
| Roof surface, held-out 20% of points: per building median / P90, m | ≤ 0.25 / ≤ 1.5 | 0.25 / 0.72 (80) | 0.31 / 0.78 (54) | 1.63 / 1.72 (4) | **0.25 / 0.64** (179) |
| Roof surface, per point: median / P90, m; within 0.5 m | report | 0.20 / 1.45; 70% | 0.29 / 1.27; 65% | 2.88 / 7.76; 19% | **0.25 / 0.99; 74%** |
| Gheospatial, its own 20% hold-out per point: median / P90, m; within 0.5 m | beside | 0.058 / 1.41; 84% | 0.099 / 2.38; 72% | 0.067 / 6.29; 73% | 0.063 / 1.80; 83% |
| Gheospatial ridge against reference: median / P90 / bias, m | beside | 1.34 / 2.80 / +1.34 | 1.72 / 2.85 / +1.72 | 3.05 / 13.3 / +3.05 | 1.57 / 2.85 / +1.57 |
| Roof shape against OSM `roof:shape` | report | no tags | no tags | 1 tag (pyramidal); the free fit gave none | **no tags** |
| Coverage: buildings, with a LiDAR value, high confidence (≥ 0.8), stepped, no support (canopy, missing) | report | 83, 80, 20, 15, 2 + 1 | 59, 54, 4, 3, 4 + 1 | 5, 4, 1, 1, 1 + 0 | **189, 180, 41, 15, 9 + 0** |
| Shapes chosen | report | 26 gabled, 23 flat, 18 skillion, 6 hipped, 4 gambrel, 2 pyramidal, 1 half-hipped | 22 gabled, 9 skillion, 8 hipped, 7 flat, 6 gambrel, 1 pyramidal, 1 half-hipped | 2 hipped, 1 gabled, 1 skillion | 87 gabled, 33 skillion, 28 flat, 20 hipped, 7 gambrel, 4 pyramidal, 1 half-hipped |
| Trees: OSM trees matched by a crown within 3 m | ≥ 70% | no OSM trees | no OSM trees | 1 of 2 | **no OSM trees** |
| Crowns per hectare, ours / Gheospatial's | report | 46.9 / 41.6 | 98.0 / 93.2 | 50.2 / 39.8 | 91.1 / 85.8 |
| Registration: shift x, y (m, east, south); scatter; used | report | 0.26, 0.79; 1.00; per area | 0.56, 0.94; 0.92; per area | −0.02, −0.37; 0.14; per building | 0.25, 0.38; 0.60; per area |
| LiDAR ground against the app's terrain: median / P90, m | report | 0.22 / 0.73 | 1.59 / 7.09 | 0.24 / 1.60 | −0.16 / 0.61 |
| Time: classify, roofs, trees, s; peak memory, MB | report | 4.3, 0.44, 0.18; 723 | 6.2, 0.22, 0.28; 743 | 9.7, 0.22, 0.17; 806 | 13.0, 0.70, 0.28; 919 |

Counts in brackets are the buildings scored. The reference heights are Gheospatial's `BldgHeight_M_ESL`, read
for scoring only.

**What missed, and why:**
- **Height median, 1.4 m on fallcreek** against a 1.0 m target (1.2 m and 2.4 m on two development areas). The
  bias is the error: the fitted ridge stands 1.1 to 2.4 m above the reference, while the mean-roof height
  (eave plus half the rise) is within 0.2 m on fallcreek, with a median error of 0.21 m. The reference most
  likely measures a mean roof height, not the ridge. Gheospatial's own ridges show the same bias (+1.3 to
  +3.1 m). Its definition is unknown, as the brief says, so no number was moved to fit it. For a ridge
  reference the fits look right; for a mean one, ours are within 0.3 m in three areas of four.
- **Ground precision, 79.7% on fallcreek** (92.1 to 93.3% on the development areas). The points that our ground
  has and the survey's has not are all survey class 1 (unclassified). They lie a median 4 cm above the survey's
  ground in the same 2 m cell (P90 18 cm), and 1.6% of them more than 30 cm above. Fallcreek's survey leaves
  13.4% of its points unclassified, against 5.5 to 7.3% elsewhere. The miss is the survey's labelling of
  near-ground points, not ground in the wrong place. The development areas break down the same way (median 2
  to 7 cm).
- **Ground recall, 90.8% in Cascadilla** (98.9 to 99.8% elsewhere). The gorge's steep walls: the slope term
  raised it from 85.6%, and wider openings lowered it.
- **Buildings classified, 63.4% in Cascadilla** and 78.5% downtown. Roofs under canopy in Cascadilla (4 of 59
  without support for canopy), and party walls downtown, where the per-area shift moves one building's points
  into its neighbour. Fallcreek's detached houses pass at 88.1%.
- **Roof surface on the Arts Quad, 1.63 m.** Four large university buildings, of which #321 (4,360 m²) has
  several roof levels and is flagged stepped: one roof shape over a whole footprint cannot follow it. Splitting
  is a later task. The P90 target holds in every area.
- **Trees: 1 of 2 OSM trees matched** on the Arts Quad, against 70%. Ithaca maps 75 trees in all and none in the
  other three areas, so the matching rate cannot be measured here.
- **Crowns on roof edges.** 325 of the 2,574 new tree points (12.6%) have the least crown the finder makes (3 m
  across), median height 5.4 m. 486 (19%) stand within 1.5 m of a building outline. The aerial check
  (`bench/lidar/aerial.ts`) shows the cause: rows of small crowns along the eaves and parapets of the Arts Quad's
  and downtown's larger buildings, and a few on poles and lamps over pavement. At an eave the pulse returns from
  the roof and then the ground, and the multiple-returns rule takes those roof-edge points for vegetation. The
  fix belongs to the next task, after this frozen run: leave out multiple-return points within about 1 m of a
  footprint at roof height, or keep crowns off cells next to building cells. The large crowns sit on the canopy
  in the imagery in all four areas, and Fall Creek's street trees line up with it.

**Registration.** The shift is 0.3 to 0.9 m, as the NAD83/WGS 84 difference predicts. Per-building shifts scatter
by 0.6 to 1.0 m wherever buildings touch, since attached footprints make the search ill-posed. The rule used one
shift per area there, the joint plateau of all its buildings, and per building on the Arts Quad (scatter 0.14).
The per-building alternative, measured on the development areas only, gives roofs of 0.22 / 0.60 m downtown and
0.28 / 0.82 m in Cascadilla (median / P90), against 0.25 / 0.72 and 0.31 / 0.78 per area. No shift gives
0.27 / 0.71 and 0.33 / 0.72.

**Gheospatial beside ours.** Its numbers come from `dotnet run -c Release --project Reconstruction/Cli -- …
--classify`, 2 to 3 s an area. Its roofs are planes fitted to the points, not one of the renderer's shapes on the
OSM outline, so it follows the points more closely: 6 to 10 cm per point against our 20 to 29 cm. Its P90 is
higher where it meets vegetation and edges. Its crowns are 5 to 21% fewer than ours. On our held-out points its
roof meshes give 0.05 to 0.06 m per building, but it saw those points, so that number flatters it. Its validation
of its own classes against the survey is empty, since the survey has no class 6.

**Shapes `buildRoof` cannot draw.** Dome and onion are not fitted. A candidate is kept only where `buildRoof`
draws the asked shape with no fallback, at the asked rise. On L-shaped and other non-rectangular outlines it
roofs by the straight skeleton, which has one way only, so along and across collapse into one candidate.

**Not available:**
- Power lines: the app's Overpass query fetches none, and the extract holds none, so that mask is empty.
- Leaf type: one OSM tree in Ithaca carries `leaf_type` (broadleaved), outside the areas, so the crowns cannot
  be checked against it. `sub` stays unset on every LiDAR tree.
- OSM `roof:shape`: 33 buildings in Ithaca carry it, one of them in an area (above).

**The city.** `lidar-data/ithaca/ithaca-lidar.cityflows.json` holds 318 buildings with LiDAR heights and roofs,
2,574 new tree points and 2 OSM trees updated, `City.sources['usgs-3dep-ny-fingerlakes-2020']` and four
`surveyedTrees` rings. It passes `citySchema`, reopens with `openProject` (hashes checked), and opens in the app
through Open.

**Cost and look.** `bench/lidar/look.ts` opens both projects through the app's Open input, in the Model city
style at High quality, on an RTX 4070 SUPER (ANGLE D3D11). It views each area from the same two cameras (whole
area at 3.4 px/m, close at 9 px/m) and samples 180 frames, before, after, before, after. A fresh page opens
each project; a second 36 MB open in one page stalled.
- **Frame time:** 16.75 ms before and 16.68 ms after, mean of the 16 views. The machine holds vsync, so the
  frame time is within the +10% target with room the vsync hides.
- **Render submit time** (`cityflows:render3d`): 2.95 ms before and 2.76 ms after. Per view the change runs from
  −31% (downtown close) to +11% and +12% (Cascadilla overview, Arts Quad close), inside the spread between the two
  rounds of one project, up to 40%. No cost shows.
- **Screenshots** (`lidar-data/look/<area>-<before|after>-<overview|close>.jpg`, 16 images of Ithaca, kept out
  of git pending the owner's word). The LiDAR's heights bring Fall Creek's guessed three- and four-storey
  blocks down to its one- and two-storey gabled houses. Its generated street and lawn trees give way to the
  survey's crowns, larger and fewer.
- **Credits:** the map's corner reads "© OpenStreetMap contributors, ODbL 1.0 (…); USGS 3D Elevation Program".
- **Aerial check:** `bench/lidar/aerial.ts` draws the crowns on The National Map's orthoimagery (USDA NAIP,
  public domain), in `lidar-data/aerial/<area>-trees.jpg`. Findings above, under crowns on roof edges.
- **In the app** (the preview pane): an L-shaped house that looked hollow at 9 px/m is roofed. It is #1410, eight
  corners, fitted gabled, which `buildRoof` draws with hipped ends by the straight skeleton. Its dark shingles
  inside the light eave trim read as an open box from afar.
- **A check of all 318 fitted roofs:** `buildRoof` draws each with no fallback and no face turned down.

**Tests:** `tests/importers/T580-lidar.test.ts` (13) and `src/importers/lidar/*.test.ts` (10).

**Checks**, 2026-12-21:
- `npm run check`: typecheck, lint, format and build pass, and 494 test files pass (3,712 tests, 5 skipped).
- `test:city`: 115 files pass (589 tests). `test:traffic:light`: 2 files pass (5 tests, 1 expected fail).
- `test:e2e:light`: 88 passed, 1 skipped, 1 failed. The failure is `gate1-save` ("Phase 1 green (s)" read 25,
  not 5, after 23.8 s under the full run's load). It passed 3 of 3 alone, 4.2 s each. This change touches neither
  signals nor save.

**Files beyond the brief's list,** each needed to wire the feature in:
- `src/render3d/roofs.ts`: exports `rectangle`.
- `src/render3d/facade-style.ts`, `guessed-roofs.ts`, `context.ts`: a measured roof is never guessed.
- `src/render3d/scene.ts`: no wooded-bank, grove or water-side trees in the rings.
- `bench/lidar/load.ts`, `run.ts`, `look.ts`, `aerial.ts`: the pipeline, the app check and the aerial check.

## Not in this task

- The LiDAR ground grid (the next task, informed by the numbers in step 4).
- Splitting buildings into parts.
- Overture.
- City-wide runs: four areas only.
- Leaf type beyond the check in step 6.
- Shipping measured fallbacks.
- Any change to bundled cities.
