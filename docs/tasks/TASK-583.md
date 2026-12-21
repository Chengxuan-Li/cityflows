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

## Results

Done 2026-12-21 on `task/583-lidar-roofs`. A footprint is now split into parts by straight cuts across its box
wherever the parts fit better than one roof by more than a cost per part, and each part gets its own fitted roof.
Held-out building points within 0.5 m of the drawn roof rise from 65 to 74% (19% on the Arts Quad) to 82 to 93%
in every area. The blind audit finds fewer wrong roofs in every area but the Arts Quad, where 2 of its 4 LiDAR
roofs stay wrong. Belle Sherman was scored once, at the end: 82% of points within 0.5 m, and 2 wrong of 12 in
its sample (7 before).

| What | Downtown | Cascadilla | Arts Quad | Fall Creek | Belle Sherman (held out) | Target |
| --- | --- | --- | --- | --- | --- | --- |
| Points within 0.5 m (Phase 0 → now) | 69.9 → 93.0% | 65.2 → 87.6% | 18.8 → 82.5% | 73.6 → 86.4% | 68.6 → 82.1% | 75%, Arts Quad 50%: met |
| Per-building median, median (m) | 0.25 → 0.14 | 0.31 → 0.14 | 1.63 → 0.15 | 0.25 → 0.17 | 0.29 → 0.17 | ≤ Phase 0 + 0.02: met |
| Per-building median, P90 (m) | 0.72 → 0.37 | 0.78 → 0.32 | 1.72 → 0.60 | 0.64 → 0.43 | 0.80 → 0.58 | report |
| Audit sample, wrong of 12 (Phase 0 → now) | 5 → 1 | 2 → 0 | 2 → 2 (of 4) | 4 → 0 | 7 → 2 | ≤ 20% and fewer: met but the Arts Quad |
| Audit, split buildings, wrong of 8 | 5 → 1 | 4 → 4 | (none beyond the sample) | 4 → 1 | 6 → 2 | report |
| Buildings split; parts | 48; 112 | 35; 77 | 3; 9 | 72; 151 | 36; 81 | report |
| Unmapped building clusters ≥ 20 m²: count, m² | 22, 970 | 4, 114 | 1, 115 | 30, 1,136 | 14, 451 | report (not added) |

Roofs drawn (a split building's parts each count), Phase 0 → now:

| Area | Phase 0 | Now |
| --- | --- | --- |
| Downtown | gabled 26, flat 23, skillion 18, hipped 6, gambrel 4, pyramidal 2, half-hipped 1 | gabled 58, flat 51, skillion 29, hipped 6 |
| Cascadilla | gabled 22, skillion 9, hipped 8, flat 7, gambrel 6, half-hipped 1, pyramidal 1 | gabled 40, skillion 37, hipped 10, flat 7, gambrel 1, pyramidal 1 |
| Arts Quad | hipped 2, skillion 1, gabled 1 | gabled 4, flat 4, hipped 2 |
| Fall Creek | gabled 87, skillion 33, flat 28, hipped 20, gambrel 7, pyramidal 4, half-hipped 1 | gabled 141, skillion 68, flat 31, hipped 16, pyramidal 2, gambrel 1 |
| Belle Sherman | gabled 46, flat 16, skillion 13, hipped 8, gambrel 4, mansard 3, pyramidal 1, round 1 | gabled 76, skillion 41, flat 11, hipped 7, pyramidal 2 |

Most of the new skillions are pairs meeting at a cut along a ridge: a gable whose ridge is off the middle of
its outline, or whose two eaves differ, which the renderer's gable (ridge in the middle, eaves level) cannot draw.
A single skillion over a gabled or hipped house, the commonest wrong roof in Phase 0, is left in one sampled
building (a lower hipped wing, downtown).

**Network** identical (`compile(city)` hashes). **Cost:** the project grows by 202 KB (36.50 → 36.70 MB); frame
time 16.67 to 16.99 ms in every view against 16.67 to 16.86 before (+1.4% at most); opening 19.0 s either way.
Roof fitting takes 7 to 24 s per area, up from about 2 s, since cuts are tried every metre. 446 parts on 200
buildings; `buildRoof` draws every one without a fallback, and 3 parts with a 3 m top draw flat where the fit
says pitched.

**The audit** (`bench/lidar/roof-audit.ts`): per area, 12 buildings with a LiDAR roof chosen by hash, plus up to 8
the change splits; each drawn before and after on the State's orthophoto, leaned per area by a shift and a lean
per metre of height fitted to the roof lines' gradient, and on a hillshade of the LiDAR's first surface. Eaves
are white, ridges, hips and valleys yellow, part boundaries cyan. Tiles are shuffled under four-letter codes. Each
round was judged by a fresh subagent that saw only the sheets and a written rule, not the key, the code or
earlier judgments. Two judges disagreed on the same Phase 0 tiles by one or two buildings an area (downtown 6
and 5, Cascadilla 3 and 2, Fall Creek 3 and 4), which is the audit's noise. Most "unsure" are roofs under trees.

**Rounds** on the development areas (Belle Sherman untouched until the end):
1. Cuts at the outline's corners and at steps in strip heights: Fall Creek improves (8 → 1 wrong of 20) but
   Cascadilla and downtown are mixed, and the commonest wrong roof, before and after, is a skillion on a gabled
   or hipped house. The candidate losses showed why: where no shape fits a house well, a skillion (a free tilted
   plane) wins by under 0.01.
2. A cost per shape (skillion 0.01; gambrel, half-hipped, mansard 0.005; round 0.01), parts limited to flat,
   skillion, gabled and hipped, and cuts tried every metre as well: points within 0.5 m reach 88 to 94%.
3. The shape cost charged in full for each part, not scaled by its share of the points (small skillion parts were
   almost free and chopped gables into strips). These are the final settings.

**What still fails, and why.**
- *Skeleton stripes:* a gabled or hipped roof on a complex outline is drawn by the renderer's straight skeleton
  as fans of hips and parallel ridges that no real roof has (the Arts Quad's two wrong roofs, Belle Sherman's two,
  Cascadilla's split ones). The fit picks the shape; the drawing on that outline is the renderer's. Splitting
  such outlines further, or a cost on drawn faces, would be the next step.
- *Long hipped hall split wrongly* (Arts Quad): a cut gives a gabled part with its ridge across a hall hipped
  along its length.
- *Off-centre gables as two skillions:* geometrically right (the judges took them as right where the cut is on
  the ridge), but one house becomes two parts, and the Model city style picks a roof finish by shape, so the two
  halves of one roof, or a skillion beside a gable, can get different finishes (Cascadilla's close view). Making a
  building's pitched parts share one finish is a renderer change, for every building with parts, not done here.
- *Flat parts on pitched roofs* remain in a few houses (downtown 2325, Fall Creek 1644): a strip whose pitched
  candidates fail the 8° least pitch.

**Checks:** `npm run check`, 498 files passed, 1 skipped; 3,745 tests passed, 5 skipped; build OK. `test:city` 589 passed, 9 skipped;
`test:traffic:light` 5 passed, 1 expected fail; `test:e2e:light` 88 passed, 1 skipped, 1 failed:
`gate1-save` (an edited signal phase read back after save and reopen), which then passed 2 of 3 runs alone and
touches nothing this task changes (not run on the base branch).
`tests/importers/T583-parts.test.ts` (8 tests): an L-shaped house splits into two gabled parts with their ridges
along their wings; a 2/5-storey flat block splits into two parts at 6 and 15 m; a plain gabled house is not split;
the parts are written with LiDAR sources and the outline keeps the tallest part's height; `buildRoof` draws every
part without fallback; parts survive save and open (both formats); `compile` hashes are unchanged.

**Deviations from the brief.**
- Cuts are tried every metre across the box as well as at corners and height steps (the brief named the
  latter): without them a cross gable on a rectangular footprint is never found.
- Shape costs were changed (step 4 allowed it if the audit showed overuse, which it did); the roof confidence's
  gap between the best two shapes is now taken on the data's loss alone, so the costs choose among near ties
  without making the fit look surer than the data.
- The judging was done by blind subagents from round 2 on (round 1 by the lead), and the Phase 0 tiles were
  judged again in each round rather than once.
- `bench/lidar/look.ts` tells projects apart by their split buildings too; `bench/lidar/run.ts` reports parts,
  shapes per part and unmapped clusters; `bench/lidar/canopy.ts` exports its browser page for the audit.

Images (sheets, 3D views) and the judgments stay in `lidar-data/` (`roof-audit/`, `look-583/`), not committed.
