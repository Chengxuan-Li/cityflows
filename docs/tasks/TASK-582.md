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

## Results

Done 2026-12-21 on `task/582-lidar-canopy`. Crowns now stay off roofs, eaves and the roofs the classes missed:
eave crowns fall from 8 to 20% of crowns to 0 to 0.3%, crowns on vegetation rise from 73 to 86% to 90 to 97%, and
the blind audit finds 4 false crowns in 432 (0.9%; 14, 3.2%, counting the uncertain ones). Canopy found stays within
2 points of TASK-580's except Fall Creek (2.3 below), and the written city has 2,503 crowns where TASK-581's had
3,433. The network compiles identically.

### What changed

`src/importers/lidar/trees.ts`, all in `treeSettings`:
- **Eave returns.** A vegetation return in a cell next to a roof cell (8 neighbours), from 1.5 m below that cell's
  lowest building return to 1 m above its highest, is the roof's edge and joins no crown (`eaveBelowM`,
  `eaveAboveM`, `eaveCells`).
- **Crowns at outlines.** `findCrowns` takes an optional distance to the nearest footprint (the bench passes
  OSM's, `bench/lidar/run.ts`). A crown centred inside an outline or within 1.5 m of one is kept only if it rises
  more than 2 m above the highest building return within 4 cells of its peak (with none there: above 10 m inside,
  any height outside) and holds 2 or more multiple-return vegetation returns a cell. Trees over houses hold 2.6
  to 11 at Ithaca; the Cascadilla house whose roof the classes took for vegetation holds 1 or fewer
  (`footprintAboveM`, `footprintCells`, `footprintBareM`, `nearFootprintM`, `footprintVotes`).
- **Peak spacing.** A new peak is suppressed within 0.3 of its height of a higher one (was 0.23; 2 to 6 m), which
  joins the split crowns of large trees (`peakRadiusPerM`).

`bench/lidar/canopy.ts` (new) scores the crowns on NAIP and draws the audit tiles and contact sheets;
`bench/lidar/run.ts` calls it per area (`--audit <name>`, `--no-place`; `CITYFLOWS_CANOPY_BEFORE=<dir>` sheets the
crowns a change lost). Tests: `tests/importers/T582-canopy.test.ts` (6).

### Development areas and Belle Sherman

TASK-580's crowns (Phase 0) beside the final ones. Belle Sherman was scored once, with the settings frozen; its
Phase 0 column ran after, with TASK-580's settings.

| Measure (target) | downtown | cascadilla | artsquad | fallcreek | bellesherman |
| --- | --- | --- | --- | --- | --- |
| Crowns | 422 → 290 | 879 → 702 | 452 → 307 | 817 → 545 | 853 → 652 |
| Crowns on vegetation (95% or more) | 76.5 → **95.2** | 86.1 → 93.4 | 83.4 → **97.4** | 73.4 → 90.5 | 81.2 → 92.8 |
| Eave crowns (1% or less) | 19.2 → **0** | 7.7 → **0.1** | 15.3 → **0.3** | 19.7 → **0** | 12.4 → **0.2** |
| Canopy found (no more than 2 points below) | 67.0 → **65.6** | 76.4 → **75.9** | 71.8 → **70.4** | 73.9 → 71.6 | 74.3 → **73.5** |
| Canopy drawn on vegetation | 90.1 → 96.2 | 90.5 → 92.6 | 92.1 → 98.3 | 85.9 → 90.3 | 88.1 → 91.2 |
| Heights, median / P90 m | 0.27 / 1.58 → 0.27 / 1.35 | 0.39 / 1.74 → 0.42 / 1.68 | 0.27 / 1.07 → 0.28 / 0.95 | 0.26 / 1.38 → 0.25 / 1.04 | 0.36 / 1.50 → 0.37 / 1.37 |
| Vegetation over footprints | 24.6 | 14.1 | 8.8 | 19.1 | 18.7 |
| NDVI threshold (equal error) | −0.11 (22%) | 0.23 (15%) | −0.06 (12%) | 0.20 (21%) | 0.21 (17%) |

Heights: crown top against the highest held-out vegetation return in its core; bias −0.06 to 0. Network: `compile`
hashes identical (bench `place.json`, and the T582 test).

**Visual audit, blind** (the tiles named by a hash, judged before `key.json` was read; judgments kept in
`lidar-data/audit/judged-final.md`):

| Area | Crowns in tiles | False | Uncertain |
| --- | --- | --- | --- |
| downtown | 69 | 1 (corner of a small building) | 1 (by a shed) |
| cascadilla | 135 | 1 (house corner) | 3 (house corner and edges) |
| artsquad | 35 | 0 | 0 |
| fallcreek | 91 | 2 (roof corners) | 5 (small, at house edges and a shed) |
| bellesherman | 102 | 0 | 1 (shed corner) |
| all | 432 | 4 (0.9%) | 10 (2.3%) |

False crowns are 5% or less in every area; counting every uncertain crown false, Fall Creek is 7.7% and the rest 3%
or less. No tree was seen without a crown, and no crown over two trees. Split crowns remain in dense clumps of small
trees (Art Quad's southeast clump has 6 crowns, downtown's north clump 11): NAIP's 0.6 m pixels cannot say how many
trees they are, and no peak spacing tried (0.23, 0.3, 0.38) changed them. At Phase 0 downtown's two tiles had rows
of crowns on eaves (10 of 39 crowns in the first); with the eave rules alone, 8 crowns still stood on one Cascadilla
roof the classes had taken for vegetation, which the vote rule removed.

**Cost and look** (`bench/lidar/look.ts`, TASK-580's crowns against these, same city otherwise, RTX 4070 SUPER):
the project is 238 KB smaller (36.50 MB, was 36.74); opening takes 19.0 s either way; frame time stays at the
16.67 ms vsync in nine of ten views and is 17.13 ms (+2.8%) in downtown's overview; render time changes by −6.6% to
+10.9% from view to view, both ways, within the runs' noise. In 3D the conifers on eaves and the row of trees along
the long downtown building are gone; trees in parks and gardens are cut differently where peaks were joined. The
screenshots are in `lidar-data/look-582/` (local). Owner's review pending.

### What failed and why

- **Crowns on vegetation is 90.5 to 93.4%** in Fall Creek, Cascadilla and Belle Sherman, against 95%. The remaining
  crowns off vegetation are not at outlines (eave crowns are 0 to 0.2% there); on the contact sheets they are
  mostly crowns in the shadows of taller trees (the photograph was taken in the morning, shadows fall northwest
  and are dark in both bands) and small crowns over lawn edges. Where NDVI tells canopy from roofs worst (Fall
  Creek, 21% equal error), crowns on vegetation is lowest. Read as the reference's limit, not a finder's.
- **Canopy found in Fall Creek is 2.3 points below** TASK-580's, against 2. The contact sheet of the 77 crowns
  that were on vegetation and are gone shows roof-edge returns beside houses (3 to 7 m, several over lawn, which
  NDVI also counts as vegetation), two large trees now cut into different crowns that still cover them, and one or
  two small trees by houses. The measure counts canopy a false crown's disk happened to cover.
- **Vegetation over footprints** is 9 to 25% of footprint area, of the order of NDVI's error between roofs and
  canopy (12 to 22%), so it was not taken as common; trees over houses are kept (above).

### Checks

`npm run check`: 497 files passed, 1 skipped; 3,737 tests passed, 5 skipped; build OK. `test:city`: 589 passed,
9 skipped. `test:traffic:light`: 5 passed, 1 expected fail. `test:e2e:light`: 89 passed, 1 skipped.

### Deviations from the brief

- **The NDVI threshold is set per area**, not 0.30: NAIP Plus serves raw counts, and at 0.30 half the LiDAR's
  canopy downtown fell below it. The threshold is where LiDAR canopy cells and roof cells are told apart with equal
  error (table). A per-area fit of a shift and a lean per metre of height lays the crowns' tops on the photograph.
- **A footprint test in the finder**, beyond the brief's eave rules: crowns inside outlines were the larger share
  of false crowns (a roof the classes missed, edges inside the outline).
- **No pole rule.** No crown on a pole or a lamp was seen in the audit or on the contact sheets; the synthetic pole
  makes none with the existing support test (`minCrownCells`, the five-cell watershed).
