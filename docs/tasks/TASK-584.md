# TASK-584: LiDAR roofs without skeleton stripes on notched outlines

Owner 2026-12-21, after TASK-583: "fix skeleton stripes". Read TASK-583's Results first.

## Why

TASK-583's blind audit left one kind of wrong roof in every area: a gabled or hipped roof on an outline the
renderer cannot draw as a box shape (less than 85% of its oriented box and not convex) is drawn from the
outline's straight skeleton (`src/render3d/roofs.ts`, TASK-227). On an L or a T that is the right roof. On
Ithaca's OSM outlines, notched by porches, bays and stair towers, it is a fan of hips and parallel ridges that no
real roof has: the Arts Quad's two wrong roofs, both of Belle Sherman's, and Cascadilla's split ones. The fit
chooses the shape on the data's loss alone, so it cannot see that the drawn roof has twenty facets where the
LiDAR shows two.

## Decisions before code

1. **The renderer is not changed.** The skeleton draws L, T and courtyard roofs from OSM tags in every city; the
   fix is in what the LiDAR import asks it to draw.
2. **A drawn roof pays for its creases.** Each candidate shape is drawn by `buildRoof` already; its creases
   (edges between faces whose normals differ by more than 10°) are counted. A crease beyond the shape's box form
   (gabled 1, hipped 5, pyramidal 4, ...) costs a fixed amount in the score, tuned on the development areas
   only. A notched house then scores better split into box-shaped parts (TASK-583's cuts) or as a box shape over
   its main part than as a skeleton fan; an L keeps its few creases if the data supports them.
3. **Areas, held-out points and blind judging as TASK-583**; Belle Sherman scored once at the end.

## Setup

Branch `task/584-lidar-stripes`, cut from `task/583-lidar-roofs`. Push to it only; do not merge it, and open no
pull request. Never commit anything from `lidar-data/`, and ask before committing any image of Ithaca.

## Build

1. `roofs.ts`: count each candidate's creases from its drawn triangles; add `creaseCost` per crease beyond the
   box form to the score (whole buildings and parts alike).
2. `bench/lidar/run.ts`: report pitched roofs drawn with more creases than their box form, and those extra
   creases, per area.
3. Re-run the audit (`bench/lidar/roof-audit.ts`), judged blind by a fresh judge, TASK-583's roofs as "before".

## Evaluation, fixed before any code runs

| What | Measure | Target |
| --- | --- | --- |
| Stripes | Pitched LiDAR roofs drawn with more creases than their box form, and their extra creases, per area | extra creases down by 75% or more in every area |
| Roof surface, per point | Held-out building points within 0.5 m | no area more than 1 point below TASK-583 |
| Visual audit | TASK-583's sample (12 a area by hash, up to 8 split), before = TASK-583 | no stripe or fan judged wrong after; wrong no more than TASK-583's in any area |
| Network, cost | `compile(city)` hashes; frame time | identical; within +10% |

## Tests

`tests/importers/T584-*.test.ts`: a gabled house whose outline has a 1.5 by 2 m porch notch is not drawn with
more creases than a gable (split, or a gable over its main body); an L-shaped house of two gabled wings keeps its
L roof (TASK-583's test still passes).

## Not in this task

- Changes to the renderer's skeleton or box shapes; one finish per house across its parts.
