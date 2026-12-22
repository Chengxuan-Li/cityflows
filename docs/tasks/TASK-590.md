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

## Results

Built on `task/590-lidar-classes`, tuned on the four development areas, sources frozen
2026-12-21 20:52 EST (hashes in `lidar-data/classes-590/frozen-sources.sha256`), then Belle
Sherman run once (`bench/lidar/classes.ts --with-held-out --images --audit final --per-class 5`).

What was built: `src/importers/lidar/classes.ts` (class table `lidarClasses`, `pointFeatures()`,
`refineClasses()`), `bench/lidar/classes.ts` (scores, OSM checks, images, blind audit sheets),
`readClassMasks()` in `bench/lidar/load.ts`, `tests/importers/T590-classes.test.ts`. classify() is
unchanged; the new codes are a second step. Features at 1, 2 and 3 m (the 3 m scale only where
the 2 m one holds 40 points or fewer), height above ground, returns, intensity per survey, NAIP
NDVI with TASK-587's shift and lean, OSM footprints, carriageways, car parks and rail. Our ground:
TASK-580's points within −0.30 / +0.05 m of the plane of the others near, the band widened on slopes,
grown in eight passes where the ground is steeper than 0.3.

| What | TASK-580 | TASK-590 | Target | Met |
| --- | --- | --- | --- | --- |
| Ground, downtown | 99.7 / 92.1 | 98.8 / 93.4 | ≥ 98 / ≥ 93 | yes |
| Ground, Cascadilla | 90.8 / 93.3 | 96.2 / 93.5 | | recall no |
| Ground, Arts Quad | 98.9 / 92.3 | 99.4 / 92.5 | | precision no (0.5 short) |
| Ground, Fall Creek | 99.8 / 79.7 | 98.7 / 82.1 | | precision no |
| Ground, Belle Sherman (held out) | 98.6 / 92.7 | 98.3 / 93.8 | | yes |
| Buildings, downtown | 78.5 | 86.5 | ≥ 80 | yes |
| Buildings, Cascadilla | 63.4 | 75.7 | | no |
| Buildings, Arts Quad | 84.9 | 89.8 | | yes |
| Buildings, Fall Creek | 88.1 | 95.9 | | yes |
| Buildings, Belle Sherman (held out) | 72.5 | 86.7 | | yes |
| Fits | | roofs, crowns, `place.json` identical to `out-587` (timings aside); compile hashes identical | identical | yes |
| Speed (s, classify + refine; TASK-580 classify) | 4.3, 6.6, 9.7, 13.9, 0.5 | 6.1, 8.5, 14.7, 19.5, 3.9 | ≤ 2× | yes except Belle Sherman |

Crowns, NDVI and the masks add under 0.7 s an area. Belle Sherman's classify() takes 0.4 s (no
water there), so the second step's 3.5 s cannot fit within 2× of it.

Blind audit: 234 tiles (5 a class an area where the class has that many), hash-named, judged by
four fresh subagents that saw only the sheets and the class list. cannotTell counts as wrong.

| Class | Samples | Right | Precision | cannotTell | Judged instead | Target |
| --- | --- | --- | --- | --- | --- | --- |
| roof | 25 | 22 | 88% | 1 | road 1, crown 1 | 85 |
| crown | 25 | 22 | 88% | 2 | vehicle 1 | 85 |
| ground | 25 | 21 | 84% | 2 | road 2 | 85 |
| wall | 25 | 20 | 80% | 4 | roof 1 | 85 |
| road | 25 | 12 | 48% | 4 | ground 6, roof 3 | 85 |
| vehicle | 19 | 15 | 79% | 3 | shrub 1 | 70 |
| fence | 3 | 2 | 67% | 0 | wall 1 | 70 |
| wire | 2 | 2 | 100% | 0 | | 70 |
| roofFurniture | 25 | 9 | 36% | 3 | roof 6, crown 4, wall 2, vehicle 1 | 70 |
| shrub | 25 | 7 | 28% | 3 | crown 10, roof 3, wall 1, vehicle 1 | 70 |
| pole | 4 | 1 | 25% | 1 | roof 1, shrub 1 | 70 |
| lowVegetation | 25 | 1 | 4% | 14 | vehicle 4, fence 2, roof 2, crown 1, shrub 1 | 70 |
| water | 5 | 0 | 0% | 2 | ground 3 | 70 |
| bridge | 1 | 0 | 0% | 1 | | 70 |

Met: roof, crown, vehicle (79), wire (2 samples). Near: ground (84), wall (80). Missed: road,
roof furniture, shrub, pole, low vegetation, water. On the held-out area alone: crown 5/5, ground
5/5, roof 4/5, wall 4/5, vehicle 3/3, road 0/5.

OSM checks: OSM has no power poles, power lines, street lamps or fences in any of the five boxes
(within the grown box: one flagpole on the Arts Quad, not found, and one 12 m fence downtown, hit).
Ithaca's 136 towers and 4 power lines all lie outside the surveyed boxes. The target cannot be
measured here.

Why the misses:
- Fall Creek ground precision (82, target 93). The survey labels ground differently by flight
  line: in cells two lines cover, the points TASK-580 calls ground and the survey does not are
  70.6% precise on line 2 against 87.5 and 88.8% on lines 0 and 1. The lines do not differ in height
  (median under 1 cm) and the false ground's residuals overlap the true ground's. Reaching 93 would
  mean copying one flight line's labelling, not finding ground better. The Arts Quad shows the same
  pattern (lines 89.0 to 93.9%).
- Cascadilla ground recall (96.2, target 98): the gorge's steep walls; the growth on slopes took it
  from 90.8, and wider bands began to cost precision in every area.
- Cascadilla buildings (75.7, target 80): of the 2,899 footprint cells still without a roof or wall
  point, 891 hold only crown points above 1.6 m (roofs under canopy, no last return reaching them)
  and 511 hold no return at all (dark or glazed roofs). The under-canopy rule (planes of last
  returns with canopy above) found what it could; looser settings stayed at 75.7 to 77.2.
- Road (48%): the judges called driveways and pavement ground, and three road samples looked to
  them like flat roofs. Road is OSM's carriageway buffered by width; where the width is a class
  default it likely spills onto sidewalks and driveways (not measured). A judging-definition question too: the brief's
  list says sidewalks and driveways are ground.
- Shrub (28%): most were judged crown. Shrub is classify()'s medium vegetation (up to 5 m) outside
  any TASK-582 crown disk, and much of it is the lower part of trees the crown finder did not
  separate. Low vegetation (4%): single returns under 1 m, mostly judged cannotTell; aerial points
  this sparse cannot show them.
- Roof furniture (36%): small solid clusters above the roof plane; many are dormer and ridge parts
  (judged roof) or overhanging branches (judged crown).
- Poles: 4 samples, 1 right; two sat beside buildings or small trees. Water (TASK-580's class 9,
  unchanged): 3 of 5 judged ground, 2 cannotTell; not looked into further.

Images for the lead (not committed): `lidar-data/classes-590/<area>-oblique.jpg`,
`<area>-close-sw.jpg`, `<area>-close-se.jpg` for the five areas. Audit sheets and key:
`lidar-data/classes-590/audit/`, judgments in `judged.json`.

## Not in this task

- Drawing the classes in the LiDAR view (TASK-585's view colours by them later).
- Changing the roof or crown fits, or the ground grid.
- Any change to bundled cities.
