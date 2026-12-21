# TASK-583: LiDAR roofs in Ithaca: buildings in parts, each with its own fitted roof, judged on orthophotos

Owner 2026-12-21: "the real challenge is canopy detection and roof / building shape"; with no benchmark city,
"judge by visual reasoning instead and work on ithaca data"; after TASK-582: "Start roofs". Read TASK-580's
Results (roof fitting, stepped buildings) first.

## Why

TASK-580 fits one of the renderer's roof shapes to each OSM footprint (`src/importers/lidar/roofs.ts`). Per
building the drawn roof is 0.25 to 0.31 m from held-out points (median), but only 65 to 74% of the points lie
within 0.5 m of it, 19% on the Arts Quad. One shape over a whole footprint cannot follow what Ithaca's buildings
are: houses with cross-gabled wings and rear additions, terraces of different heights, university buildings with
several roof levels. 39 buildings in the five areas are flagged stepped and left whole, and skillion is fitted
on 18 to 33% of the houses in some areas, which leaf-off photographs show to be gabled in two directions more
often than single slopes.

## Decisions before code

1. **No contract change.** A building's parts are `ContextAreaFeature.parts` (`BuildingPart`, TASK-201), which
   3D draws, each from its own base, and 2D ignores (it draws the outline). LiDAR parts tile the footprint and
   each carries its own `heightM`, `roof` and `sources`; the outline keeps the tallest part's height, so 3D draws
   no leftover body (`buildingPieces`, TASK-272). A building that OSM already splits into parts is left as it is
   (none in the areas).
2. **The visual reference is the State's orthophoto.** NYS ITS Geospatial Services' statewide orthoimagery
   (`orthos.its.ny.gov/arcgis/rest/services/wms/Latest/MapServer`, 2022 to 2025, natural colour at about 0.3 m
   from 0.15 to 0.3 m sources), leaf-off, where ridges, hips, valleys and wings show. It is newer than the LiDAR
   (2020); a building changed since is judged on the LiDAR. A hillshade of the LiDAR's own building returns sits
   beside it. Both stay in `lidar-data/`, never committed.
3. **The number is still the held-out points**, as TASK-580: 20% of building points withheld from every fit.
4. **Areas** as TASK-581 and TASK-582: develop on downtown, cascadilla, artsquad and fallcreek; score Belle
   Sherman once, at the end, with the settings frozen.
5. **Visual judging is blind.** Each building's roof before and after is drawn as a separate image named by a
   hash, and all are judged before `key.json` is read.

## Setup

Branch `task/583-lidar-roofs`, cut from `task/582-lidar-canopy` (TASK-580 to 582). Push to it only; do not merge
it, and open no pull request. Never commit anything from `lidar-data/`, and ask before committing any image of
Ithaca.

## Build

1. **Roof audit** (`bench/lidar/roof-audit.ts`, new): per building, the orthophoto (the footprint plus 6 m) beside
   a hillshade of the LiDAR's building returns, with the drawn roof's lines over both: eaves, ridges, hips and
   valleys (edges between faces of `buildRoof`'s triangles whose normals differ) and the parts' outlines. The
   photograph is placed by a per-area shift fitted to the footprints, as TASK-582 did with NAIP.
2. **Phase 0:** draw TASK-580's roofs for the audit sample (below), and score them.
3. **Parts** (`roofs.ts`): split a footprint by straight cuts along its main axis or across it, at the places
   where the roof points change (a step in height, a ridge turning), recursively. Each part is fitted as a
   footprint is now (the same shapes, registration and scoring). A cut is kept when it lowers the building's
   score by more than a cost per part, tuned on the development areas only. Parts are at least 3 m wide and
   15 m², and a building has at most 6. Stepped buildings are split by the same rule, not by a special case.
4. **Shapes:** with parts, check whether skillion, gambrel and half-hipped are still chosen where the
   photographs show gables; change their costs only if the audit shows it.
5. **Write and check** (`apply.ts`): parts written with `sources` naming the LiDAR survey; the city as TASK-582
   writes it; the roofs in 3D.

## Evaluation, fixed before any code runs

| What | Measure | Target |
| --- | --- | --- |
| Roof surface, per point | Held-out building points within 0.5 m of the drawn roof, per area | 75% or more in each area but the Arts Quad, 50% or more there; Phase 0 beside |
| Roof surface, per building | Median and P90 over buildings of the per-building median distance | median no more than 0.02 m above Phase 0's; P90 report |
| Visual audit | Per area 12 buildings with a LiDAR roof, chosen by hash, plus up to 8 the change splits (hash order); each roof judged right or wrong (wrong shape, ridge the wrong way, a wing or level missing or invented) | wrong 20% or less of the sample after, and fewer wrong than Phase 0 in every area |
| Parts | Buildings split, parts per split building, by area | report |
| Shapes | Shape counts by area, Phase 0 beside | report |
| Unmapped buildings | Clusters of building returns of 20 m² or more outside every footprint: count and area | report (not added) |
| Network | `compile(city)` hashes | identical |
| Cost | Project size; frame time, `bench/lidar/look.ts` | frame time within +10% |
| Look | The roofs in 3D, before and after | owner's review |

## Tests

`tests/importers/T583-*.test.ts`:
- A synthetic L-shaped house of two gabled wings is split into two parts, each gabled with its ridge along its
  wing.
- A two-level flat building (two storeys beside five) is split into two parts at the right heights.
- A plain gabled house is not split.
- `buildRoof` draws every part with no fallback; the parts survive save and open; `compile(city)` hashes are
  unchanged.

`npm run check`, `npm run test:city`, `test:traffic:light` and `test:e2e:light` must pass.

## Report

When done, fill in `## Results` here (the table with Phase 0 beside, what failed and why) and the TASK-583 row in
`docs/plan.md`. Commit with Conventional Commits and push to `task/583-lidar-roofs`.

## Not in this task

- Adding buildings OSM lacks, or changing OSM outlines (measured only).
- Dormers, chimneys and other roof details smaller than a part.
- Any change to bundled cities.
