# TASK-582: LiDAR canopy in Ithaca: crowns that are trees, judged on the aerial photographs

Owner 2026-12-21, after TASK-581: "the real challenge is canopy detection and roof / building shape", and, with no
benchmark city to score against, "can you judge by visual reasoning instead and work on ithaca data?" This task is
the canopy half; roof parts are the next. Read TASK-580's Results (trees, crowns on roof edges) first.

## Why

TASK-580's crown finder (`src/importers/lidar/trees.ts`, a port of Gheospatial's Canopy) gives each tree a point,
a height and a crown diameter. Its aerial check found false crowns: 486 of the 2,574 new tree points (19%) stand
within 1.5 m of a building outline, and 325 (12.6%) have the finder's least crown (3 m across, median height
5.4 m). They sit in rows along the eaves and parapets of large buildings, and a few on poles and lamps: at an eave
the pulse returns from the roof edge and then the ground, and the multiple-return rule takes the roof-edge points
for vegetation. Ithaca maps 75 trees, none in the areas, so no tree list can score the crowns.

## Decisions before code

1. **No contract change.** A tree stays a point with `heightM` and `crownM` (`City.context` tree features). The
   finder's watershed cells are each crown's outline; they are used for scoring and for `crownM`, not stored.
2. **The reference is the aerial photograph.** The National Map's NAIP Plus service
   (`imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer`, USDA NAIP, public domain) has four
   bands, near-infrared included, at 0.6 m over Ithaca, flown 2019-09-18: leaf-on, eight months before the LiDAR
   (2020-05-13). Its vegetation index (NDVI) is a measurement independent of the LiDAR. The photographs and
   anything drawn on them stay in `lidar-data/`, never committed.
3. **Areas:** as TASK-581. Develop on downtown, cascadilla, artsquad and fallcreek; score Belle Sherman once, at the
   end, with the settings frozen.
4. **Visual judging is blind.** For the audit below, the before and after images of a tile are named by a hash, not
   by which they are, and judged before the names are read.

## Setup

On branch `task/582-lidar-canopy`, cut from `task/581-lidar-ground`, which holds TASK-580 and TASK-581. Push to it
only; do not merge it, and open no pull request. Never commit anything from `lidar-data/`, and ask before
committing any image of Ithaca.

## Build

1. **Vegetation from the photograph** (`bench/lidar/canopy.ts`, new): fetch each area's box plus 30 m from NAIP
   Plus (`exportImage`, the four bands, 0.6 m) and its RGB, and read them in the browser Playwright already ships
   (no image library). NDVI = (NIR − red) / (NIR + red). Vegetation is NDVI ≥ 0.30. Find the shift between the
   photograph and the LiDAR (the offset that best overlays vegetation on cells with LiDAR returns 3 m or more
   above the ground) and apply it.
2. **Phase 0:** score TASK-580's crowns (the measures below) on the development areas, and draw the audit tiles.
3. **Crowns off buildings and poles** (`trees.ts`, `classify.ts` as needed): leave out of the canopy the
   multiple-return points beside a footprint at its roof's height, or the cells next to roof cells, or both;
   require a crown's support to be a crown's width, not a pole's. Tune on the development areas.
4. **Crowns as trees:** check merged crowns (one over two trees) and split ones (two on one tree) in the audit
   tiles; tune the watershed's peak spacing if they are common. `crownM` from the crown's cells, as now, or from
   its outline's extent if that matches the photograph better.
5. **Canopy over roofs:** measure how much vegetation in the photograph stands over footprints, where the finder
   takes no part (cells holding a building point). Fix only if it is common.
6. **Write and check:** the city as TASK-581 writes it; the crowns in 3D beside the photograph.

## Evaluation, fixed before any code runs

| What | Measure | Target |
| --- | --- | --- |
| Crowns on vegetation | Share of crowns whose core (a disk of a quarter of `crownM` about the point) is 50% or more NDVI vegetation, per area | 95% or more; TASK-580's beside |
| Eave crowns | Crowns within 1.5 m of a building outline and not on vegetation, share of all crowns | 1% or less |
| Canopy found | Share of tall vegetation (NDVI vegetation on 1 m cells with LiDAR returns 3 m or more above the ground) inside a crown's disk (half of `crownM`) | no more than 2 points below TASK-580's |
| Canopy drawn on vegetation | Share of crown disk area that is NDVI vegetation | report |
| Visual audit | Two 80 m tiles per area, fixed now: UTM `[x0+40, y0+40, x0+120, y0+120]` and `[x0+180, y0+180, x0+260, y0+260]` of each box. Each crown judged a tree or false (roof edge, roof, pole or wire, other); trees seen with no crown (missed); crowns over two trees (merged); trees with two crowns (split) | false crowns 5% or less; report the rest |
| Heights | Crown top against the highest held-out vegetation return in its core | report |
| Network | `compile(city)` hashes | identical |
| Cost | Project size; frame time, `bench/lidar/look.ts` | frame time within +10% |
| Look | Each area's crowns on the photograph, and in 3D | owner's review |

## Tests

`tests/importers/T582-*.test.ts` and `src/importers/lidar/*.test.ts`:
- A synthetic eave (a flat roof whose edge returns are multiple, ground beyond) makes no crown; a tree beside the
  same building still does.
- A pole (a narrow column of returns) makes no crown.
- Two trees 8 m apart make two crowns; one tree makes one.
- `compile(city)` hashes are unchanged.

`npm run check`, `npm run test:city`, `test:traffic:light` and `test:e2e:light` must pass.

## Report

When done, fill in `## Results` in this file (the table with numbers, Phase 0 beside, then what failed and why) and
the TASK-582 row in `docs/plan.md`. Commit with Conventional Commits and push to `task/582-lidar-canopy`.

## Not in this task

- Roof parts and building shape (the next task).
- Storing crown outlines, or leaf type.
- Any change to bundled cities.
