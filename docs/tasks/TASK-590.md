# TASK-590: LiDAR point classes in Ithaca beyond the ASPRS set

Owner 2026-12-21: the LiDAR's classes should be more sophisticated than ASPRS's, so that the view can colour
roofs, walls, chimneys, crowns, hedges, poles, wires, cars and fences apart. Read TASK-580's classifier and
Results, TASK-582's NDVI and blind audit, TASK-583's blind audit and TASK-587's Results first.

## Why

`classify()` (`src/importers/lidar/classify.ts`, TASK-580) gives every point one of ten ASPRS classes: ground,
three vegetation heights, building, water, bridge deck, noise and unresolved. The Ithaca surveys class only
ground, noise and bridge decks. Building is every roof return on a supported plane; walls, chimneys and rooftop
plant fall to vegetation or unresolved; poles, wires, cars and fences are vegetation by their multiple returns or
their scatter. Two of TASK-580's targets were missed and are still missed on TASK-587's branch
(`lidar-data/out-587`): our ground's precision against the survey's class 2 (Fall Creek 79.7%; downtown 92.1,
Arts Quad 92.3 and Belle Sherman 92.7 just under 93; Cascadilla's recall 90.8%), and the share of footprints'
1 m cells holding a building point (Cascadilla 63.4%; downtown 78.5, Belle Sherman 72.5).

## Decisions before code

1. **`classify()` and its output stay as they are.** Its ASPRS classes are what the roof fits, the crown finder,
   the ground grid and the canopy scores read, so those are unchanged by construction. The new classes are a
   second step over its result, in a new module `src/importers/lidar/classes.ts` (no Node or DOM APIs): the class
   table, the point features and `refineClasses()`, which returns a code per point and a crown id per point.
   Each code has a parent ASPRS code from TASK-580's set, so a reader that knows only those can fall back. A
   point's parent code may differ from `classify()`'s class for it (a wall point it took for vegetation); the
   fits keep reading `classify()`'s array.
2. **Point features**, computed for points off the ground only (the ground is 35 to 65% of each survey):
   - neighbourhoods of 1, 2 and 3 m, not 0.5 m: the surveys hold 3 to 8 points a square metre, so 0.5 m holds one
     to three; one pass gathers the 3 m neighbours and splits them by distance;
   - height above `classify()`'s terrain; the eigenvalues' linearity, planarity and scatter, verticality and the
     normal; the return number and count; intensity divided by the survey's median intensity of its single
     returns on the ground; NDVI from NAIP (TASK-582's images, shift, lean and per-area threshold) where it covers
     (each box plus 30 m), none beyond;
   - OSM masks from the extract: footprints, carriageways (road ways by their width) and car parks, rail, water,
     bridges.
3. **OSM's power lines, poles, street lamps and barriers are for checking only.** They are fetched once from
   Overpass into `lidar-data/` (the extract carries none) and never reach the classifier, so the OSM checks are
   independent of it. Poles, wires and fences are found from the points alone.
4. **Our ground.** Where the survey labels ground, the output's ground is the survey's, as `classify()`'s. Our own
   ground (TASK-580's method, `ourGround`), used where a survey has none, is refined with the point features
   (return number and count, local roughness) in `classes.ts`, and that is what the ground measure scores against
   the survey's class 2, as TASK-580 did.
5. **Crown ids** come from TASK-582's crowns (`findCrowns`, its settings): a crown point takes the id of the crown
   whose disk holds it (the nearest centre where disks overlap); vegetation points in no crown's disk get none
   (−1).
6. **The bench** is a new `bench/lidar/classes.ts`: per area, `classify()`, the crowns and `refineClasses()`,
   their time, the scores below, the audit tiles and the images. `bench/lidar/run.ts` is run once, unchanged
   unless the fits need it, to show the fits identical to TASK-587's.
7. **Areas** as TASK-581 to 587: develop on downtown, cascadilla, artsquad and fallcreek; score Belle Sherman
   once, at the end, with the sources' hashes frozen.
8. **Judging is blind.** Audit samples are clusters of one class (a 2 m patch for surface classes), drawn by hash
   per class per area. A tile shows the State's leaf-off orthophoto and NAIP's leaf-on photograph around the
   sample, and the LiDAR from above and from the side, with the sample's points in one plain colour among grey
   neighbours; no class is written. Tiles are named by a hash and shuffled onto sheets; the key stays in
   `lidar-data/`. Fresh subagents that see only the sheets and a written list of classes name each sample's
   class (or "cannot tell"). A sample is right when the judge names our class; "cannot tell" counts as wrong and
   is reported apart.

## Class table

| Code | Key | Name | Parent | Colour |
| --- | --- | --- | --- | --- |
| 1 | unresolved | Unresolved | 1 | `#9e9e9e` |
| 2 | ground | Ground | 2 | `#a1887f` |
| 3 | lowVegetation | Low vegetation | 3 | `#c5e1a5` |
| 4 | shrub | Shrub or hedge | 4 | `#7cb342` |
| 5 | crown | Tree crown | 5 | `#2e7d32` |
| 7 | noise | Noise | 7 | `#e040fb` |
| 9 | water | Water | 9 | `#1e88e5` |
| 10 | rail | Rail | 2 | `#6d4c41` |
| 11 | road | Road surface | 2 | `#616161` |
| 14 | wire | Wire | 1 | `#ffd600` |
| 15 | tower | Transmission tower | 1 | `#ff6f00` |
| 17 | bridge | Bridge deck | 17 | `#8d6e63` |
| 18 | highNoise | High noise | 7 | `#aa00ff` |
| 64 | roof | Building roof | 6 | `#e53935` |
| 65 | wall | Building wall | 6 | `#ffab91` |
| 66 | roofFurniture | Roof furniture (chimneys, rooftop plant) | 6 | `#880e4f` |
| 67 | pole | Pole (street lights, utility poles) | 1 | `#00e5ff` |
| 68 | vehicle | Vehicle | 1 | `#3949ab` |
| 69 | fence | Fence or wall (barrier) | 1 | `#ff8f00` |

ASPRS 1.4 codes are used where they exist; 64 and up are user codes. Rail and road surfaces are ground under
TASK-580's set; wires, poles, vehicles and fences were unresolved or vegetation there.

## Build

1. `src/importers/lidar/classes.ts`: the table (`lidarClasses`), `pointFeatures()`, `refineClasses()`, tested by
   `tests/importers/T590-classes.test.ts` on a synthetic scene (a gabled house with a chimney and walls, a tree, a
   pole with a wire, a car on a road, a fence, a hedge).
2. `bench/lidar/load.ts`: intensity in the cloud; the masks above from the extract.
3. `bench/lidar/classes.ts`: the scores, the time, the OSM checks, the audit sheets, the images.
4. Tune on the development areas; freeze (`lidar-data/classes-590/frozen-sources.sha256`); run Belle Sherman once.
5. Images: two or three a area, oblique renders of the points coloured by class, with a legend, in
   `lidar-data/classes-590/`, not committed.

## Evaluation, fixed before any code runs

TASK-587's numbers are `lidar-data/out-587/`.

| What | Measure | Target |
| --- | --- | --- |
| Ground | Our ground's recall / precision against the survey's class 2, per area | ≥ 98 / ≥ 93 in every area (today: downtown 99.7 / 92.1, Cascadilla 90.8 / 93.3, Arts Quad 98.9 / 92.3, Fall Creek 99.8 / 79.7, Belle Sherman 98.6 / 92.7) |
| Buildings | Footprints' 1 m cells with a roof or wall point, median per area (TASK-580's measure, footprints of 50 m² or more with a reference height of 3 m or more) | ≥ 80 in every area (today: 78.5, 63.4, 84.9, 88.1, 72.5) |
| Class precision | Blind audit: share of sampled clusters judged right, per class over all areas (≥ 20 samples per class, fewer where the class is rare: say how many) | ≥ 85% for roof, wall, crown, ground, road; ≥ 70% for the others |
| OSM checks | OSM power poles and street lamps with a pole point within 2 m; OSM power lines with wire points along ≥ 50% of their length | ≥ 70% / ≥ 70% where OSM has them; report counts |
| Fits unchanged | Roofs, crowns, `place.json`, compile hashes | identical to TASK-587's (`lidar-data/out-587`) |
| Speed | Classification time per area (`classify()` plus `refineClasses()`) | report; ≤ 2× TASK-580's |

## Setup

Branch `task/590-lidar-classes`, cut from `task/587-lidar-margin-ground`. Push to it only; do not merge it, and open
no pull request. Never commit anything from `lidar-data/`, and no image of Ithaca. No new dependency and no
projection library; no change to `src/schema` or `docs/architecture.md`. IthacaFootprintData's values are read
for scoring only, as before.

## Not in this task

- Drawing the classes in the LiDAR view (TASK-585's view colours by them later).
- Changing the roof or crown fits, or the ground grid.
- Any change to bundled cities.
