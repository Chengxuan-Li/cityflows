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

## Results

Done 2026-12-21 on `task/584-lidar-stripes`. Each candidate roof now pays 0.005 (mean Huber loss) for every
crease `buildRoof` draws beyond those of the same shape on the outline's oriented box, as a prior on the drawn roof
(charged in full for each part, like TASK-583's shape costs, and left out of the roof confidence's gap). Fans of
hips on notched outlines (four or more extra creases) fall from 32 to 2 over the five areas, and the blind judge
finds one fan or stripe left of six. Two fixed targets are missed: downtown's extra creases fall by 69% (target
75%), and the judge finds one more wrong roof than TASK-583 in downtown and in Cascadilla; Belle Sherman's points
within 0.5 m fall 2.4 points (target at most 1).

| What | Downtown | Cascadilla | Arts Quad | Fall Creek | Belle Sherman (held out) | Target |
| --- | --- | --- | --- | --- | --- | --- |
| Extra creases (TASK-583 → now) | 71 → 22 (−69%) | 66 → 10 (−85%) | 35 → 2 (−94%) | 132 → 32 (−76%) | 163 → 29 (−82%) | −75%: missed downtown |
| Roofs with extra creases; fans (≥ 4) | 25 → 14; 5 → 1 | 17 → 7; 5 → 0 | 2 → 1; 1 → 0 | 46 → 20; 10 → 0 | 36 → 16; 11 → 1 | report |
| Points within 0.5 m | 93.0 → 93.5% | 87.6 → 89.6% | 82.5 → 86.8% | 86.4 → 86.4% | 82.1 → 79.7% | ≥ TASK-583 − 1: missed Belle Sherman |
| Per-building median (m) | 0.14 → 0.14 | 0.14 → 0.12 | 0.15 → 0.15 | 0.17 → 0.17 | 0.17 → 0.17 | report |
| Audit sample, wrong of 12 | 2 → 3 | 3 → 4 | 2 → 2 (of 4) | 2 → 2 | 2 → 2 | ≤ TASK-583: missed downtown, Cascadilla |
| Audit, split buildings, wrong of 8 | 1 → 1 | 1 → 1 | (none) | 1 → 2 | 3 → 1 | report |
| Fans or stripes judged wrong | 0 → 0 | 1 → 0 | 1 → 1 | 0 → 0 | 3 → 0 | none after: missed (Arts Quad) |
| Buildings split; parts | 49; 114 | 37; 83 | 3; 12 | 80; 173 | 43; 100 | report |

"TASK-583" is that task's final city and settings throughout; the audit was judged by one fresh blind judge
for both, so the two columns share its leanings (TASK-583's own judges found 1, 0, 2, 0 and 2 wrong in the same
samples). Eight buildings changed verdict: four better (Belle Sherman's fanned gable 6700 now a gable and a flat
part, 3748, 6682; Cascadilla 7071) and four worse (downtown 1585, Cascadilla 7070, Fall Creek 1644, Belle Sherman
4626), all four by a flat strip or a skillion cut from a pitched roof where a part's gable on a slightly L-shaped
piece now pays for its valleys.

**Tried and rejected:** a cost of 0.003 (extra creases −56 to −94%, Fall Creek and downtown short); 0.006 and above
(downtown −74.6%, but the Arts Quad's largest building loses its roof: 69% of points within 0.5 m); leaving the first
three extra creases free so L-valleys cost nothing (the Arts Quad falls to 73%, fewer creases removed).

**Network** identical. **Cost:** frame time 16.67 to 16.95 ms in every view against 16.67 to 16.95 before
(+0.5% at most); the project grows by 24 KB; opening 20.0 to 22.3 s (20.1 to 20.8 s before). Roof fitting takes 13 to
37 s per area (7 to 24 s in TASK-583), as each candidate is also drawn on its box.

**Checks:** `npm run check`, 499 files passed, 1 skipped; 3,748 tests passed, 5 skipped; build OK.
`test:city` 589 passed, 9 skipped; `test:traffic:light` 5 passed, 1 expected fail; `test:e2e:light` 88 passed, 1
skipped, 1 failed: `gate1-save`, which also fails alone on TASK-582's commit (4 of 5 runs), before any roof work. `tests/importers/T584-creases.test.ts` (3 tests): a box roof has no extra creases and a hipped
box more creases than a gable; a gable on a notched outline (body, porch and bay, 80% of its box) has extra
creases; the fitted notched house is drawn with none and keeps its 9 m ridge (as two slopes meeting at it).
TASK-583's L-shaped test still passes.

**What still fails, and why.**
- *Flat strips on pitched roofs:* a part that is a slightly irregular piece pays for its valleys whatever their
  cause; a cost that tells a fan from an L would need the creases' layout, not their number.
- *The Arts Quad's largest building* (466) keeps parallel stripes on one wing: its outline is a set of wings and
  bays at several levels that six box cuts cannot reduce to boxes.
- *Belle Sherman* loses 2.4 points within 0.5 m: its 11 fanned roofs fitted the points better than the parts
  that replaced them, though they looked wrong.

Images and judgments stay in `lidar-data/roof-audit/` (`s584-*`, `judged-s584.txt`), not committed.
