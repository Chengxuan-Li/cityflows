# TASK-566 — Generation lab round 2: medieval and US sprawl read like their references

Status: built 2026-12-17 on `task/566-medieval-sprawl` from `main` at `6e328b1e` (Claude subagent for the
lead, Generation lab round 2; shared rules in `D:/cityflows-wt/round2-common.md`).

**Goal.** Medieval reads like Regensburg Altstadt and Siena centro, US sprawl like the Plano subdivision and
Plano West, with the gate kept (seeds 1 and 2: 85 % of the measures and every core one in range). General rules
from the references, no per-id curation.

## In scope

- `src/citygen/morphology/medieval.ts`, `sprawl.ts`, `parcels.ts`, `footprints.ts` (566's own files).
- Edits outside 566's files, each kept small and listed:
  - `src/citygen/morphology/types.ts`: `PerimeterRule.minDepth` and `DetachedRule.slide`, both opt-in (sprawl).
  - `src/citygen/morphology/generate.ts` (565's): `partyWalls`, the party-wall node healing for morphologies
    with `sharedNodes` (medieval only).
  - `src/importers/osm/places.ts`: the snap tie (below), with `tests/citygen/T566-import.city.test.ts`.

## Out of scope

- Greenery (`greenery*.ts`, 565's): medieval's trees came into range without it (below); not edited.
- Other morphologies: their XML is unchanged (hash of every morphology and preset, seeds 1 and 2, against main).

## Rules

**Plots that meet across a block (both morphologies, `capCorners` only).** A block's strips of plots used to
leave a plot out where it overlapped another; the corners of a block stayed open, so street walls stopped short
of the corner and blocks were rarely closed (2 % courtyard blocks against Regensburg's 55 %). Now:

- Two plots that overlap are cut on the bisector of their front lines (a straight-skeleton cut: the ground goes
  to the nearer street), every pair of front segments tried, the cut that keeps the most area kept; the trim is
  transactional (a plot that cannot be kept changes nothing).
- A plot that crosses its lot is cut on the lot side it crosses, or made shallower, parallel to its front, 1 m
  short of the lot corner it would contain.
- A plot dropped all the same goes to its neighbour along the street (joined plots, at most twice the widest
  frontage); a run too short for a plot is one plot.
- A block corner plot takes at most half of either side.
- Footprints: a trimmed corner's L is clipped to its plot; wings on plots of several pieces.
- Party walls: where one building's corner lies on another's wall the XML shares the node, so the walls close
  (the fingerprint unions the buildings and counts yards of 20 m² and more).

**Medieval.** Rules from Regensburg and Siena as TASK-562 measured them (block area p50 1,600 to 5,600 m²,
compactness 0.54 to 0.75, courtyard blocks 0.5 to 65 %) and the judge's measures of Regensburg:

- Blocks less stretched (elongation 2.4 to 2) and of varied size: `variety` 0.3 takes away a share of the inner
  lanes between two blocks (never two neighbouring ones, never a square's or the boundary's), merging their
  blocks; so blocks range from lane-cut slivers to blocks about as wide as deep.
- Houses 13 to 19 m deep (was 15 to 22) on frontages of 14 to 36 m (was 12 to 26), a quarter of neighbours
  joined (was a tenth): Regensburg's footprints average about 300 m² with an upper quartile near 530 m² (judge,
  2 runs, twice), against 200 and 320 here before; ground coverage stays 0.55 (Regensburg 0.53 to 0.55). The
  shallower houses leave yards behind them.
- Trees: TASK-561's yard trees now find yards (the closed blocks), 128 and 147 a km² on seeds 1 and 2 against
  the references' 56 to 264; greenery itself unchanged.

**Sprawl.** Rules from the Plano subdivision and Plano West (map2d and figure-ground of TASK-562's series):

- A lot a house and its yards do not fit goes to the lot it meets, as yard (`minDepth` 24 m: 7.5 m front yard,
  12 m house, 3 m behind, rounded up), and a wedge lot narrowing to a point on the inside of a bend too (its back
  under a quarter of its front). Where the house does not fit behind the setback (a pie lot on the outside of a
  curve), it moves 4 to 24 m deeper or a fifth of the lot aside (`slide`). Empty lots on seed 1 fell from 181 on
  main (about 20 %, the brief's count) to 63 of 577 (11 %, mostly corner slivers at junctions).
- The loop's corners are rounded (45 m), as the references' loops curve round their corners.
- Courts: half the loop's streets (`courtShare` 0.5, a new slider) lose, between each pair of junctions at least
  2 lot depths plus 80 m apart, a stretch of two lot depths: its ends become two cul-de-sacs (6 to 12 houses each,
  Plano's courts) whose bulb lots meet back to back. Not where a bulb would come within a lot depth of the loop.
  This also brought the street length (14.7 and 14.6 km a km² against at most 14.7), dead ends (0.20 and 0.28
  against at least 0.07) and four-way share (0.42 against at most 0.45) into range.
- A street running in from the frame is clipped to the loop on its longest stretch inside (a waved street could
  leave the rounded loop and come back).

## Gate (`dev/reference/gate.ts`, seeds 1 and 2)

| Run | Before (main 6e328b1e) | After |
| --- | --- | --- |
| medieval s1 | 20/21, core 6/6 (trees 22 a km² out) | 21/21, core 6/6 |
| medieval s2 | 20/21, core 6/6 (trees out) | 21/21, core 6/6 |
| sprawl s1 | 17/19, core 6/6 (street length 15.0, dead ends 0.05 out) | 19/19, core 6/6 |
| sprawl s2 | 17/19, core 6/6 (street length 15.5, four-way 0.47 out) | 19/19, core 6/6 |

Medieval after: courtyard blocks 0.60 / 0.53 (was 0.02), block area p50 4,787 / 4,296 m², footprint p50 243 /
242 m² (was 205 / 196), ground coverage 0.55 / 0.55. Seeds 3 to 6: medieval 19 to 21 of 21 (courtyard share 0.66
to 0.83 on three seeds, above Siena's 0.65), sprawl 17 to 19 of 19 (seed 6: plot area p50 1,594 against at most 1,581;
street length 14.8 against 14.7 on seeds 3, 4 and 6). Every core measure passes on every seed but sprawl seed 6's
plot area. Files: `D:/cityflows-wt/566-gate-before.txt`, `566-gate-after.txt` / `.json`. After merging main with TASK-565
(`ab0af029`) and the finer loop corners: medieval 21/21 and 21/21, sprawl 19/19 and 19/19, core 6/6 on all
(`566-gate-after-merge.txt`).

## Judge (`npm run judge`, one run per pair, seed 1)

| Pair | Before (TASK-564's runs) | After |
| --- | --- | --- |
| Regensburg / medieval s1 | 3.22 | 3.33 |
| Siena / medieval s1 | 2.89 | 3.00 |
| Plano subdivision / sprawl s1 | 3.00 | 3.11 |
| Plano West / sprawl s1 | 2.56 | 2.44 |

The judge picked the reference in every run. Before is TASK-564's (`D:/cityflows-wt/564-judge`, round 2 for
medieval, round 1 for sprawl, mean of 3 runs); after is `D:/cityflows-wt/566-judge/after` (medieval, after the first house-size change) and
`after-a` (sprawl; and medieval before any house-size change: Regensburg 3.33, Siena 2.89). The second
house-size change (frontages to 36 m, joined share 0.25) came after the last judge run: gate only. The current
capture's `meta.json` writes `source` as an object and `kind` as reference/generated, while the judge reads
`source`; the judge ran on a copy with `source` set from `kind` (`D:/cityflows-wt/566-series-j`).

Findings reported by two runs:

- Medieval, grain (footprints about 200 m² against Regensburg's 300, 2 runs; again 234 against 301 after the
  first change, 2 runs): two changes, frontages and depths, then wider frontages and more joined houses
  (footprint p50 243 / 242). Not judged after the second; parked there if it is still reported.
- Medieval, coverage spread (2 runs: Regensburg mixes nearly full blocks with almost empty ones, block coverage
  19 to 76 % against 54 to 64 %): parked. Open blocks are squares, churchyards and gardens, greenery's and
  zoning's; the medieval zoning has squares only.
- Sprawl, grain and parking (large civic and retail footprints, 3 % of the window in extensive car parks):
  parked. Schools, churches and big-box retail with their car parks need a land use and parcel the sprawl kit
  does not have (the mall is a strip); parking presets are TASK-567's.
- Sprawl, heights (three window rows against one or two): parked. Storeys are 1 to 2; the references' OSM has no
  levels to set a share from.

## Parked, and what was tried

- Sprawl: the strip of lots between the loop and a waved street that follows a curving collector closely stays
  partly empty (a block whose lot line the network module cannot draw). Dropping such streets removed nearly all
  streets (the waves come within a lot depth of the loop near their ends everywhere); reverted.
- Sprawl: courts' bulb lots are large pies (plot area p50 near the top of its range).
- Sprawl: courts that end inside a park block (parks are chosen after the streets).
- Medieval: yards are star-shaped where wings meet, not Regensburg's rectangular yards; street orientation
  order 0.34 against Regensburg's 0.55 (one run).

## Greenery mismatch (fixed by TASK-565)

`T561-greenery-import` failed for medieval seed 1: a square tree 6.6 m from a lane's centreline was dropped by
the renderer, because `kerbM` took half a lane for one-lane streets while the importer draws a lane's width each
way. TASK-565 (PR 179, merged into this branch) sets it to a whole lane, as the lead asked. After the merge sprawl
seed 1 (800 m) failed the same test: a street tree on a rounded loop corner, 0.25 m off the kerb in the plan but
over it in the importer's drawing, whose curve strayed up to 0.4 m from the 7-point corners. The corners are now
sampled with at least 6 chords of about 4 m (within 0.1 m of the curve); the test passes. Sprawl is
fragile here: a first try (4 m steps) left sprawl seed 2's large empty block (the inside of a loop with no
street round it, already in the parked empty-lots defect) with one empty plot, the importer made a "Homes"
place of its bare `landuse=residential`, which TASK-565's `importerAccess` does not predict, and
`T565-access` failed on the count (73 against 74). The chosen sampling passes it, but the empty block and
that prediction gap remain for the later sprawl round.

## Importer crash (fixed)

Opening some sprawl towns threw in the importer (`places.ts`, `layoutSnap`: `snap(point)` returned nothing, so
`.connector` of undefined; main seed 1 at the study square, TASK-565). The geometry: a driveway's parking place
exactly square to an exactly horizontal lane segment (a sprawl cross street, y constant), 9.654 m away. The
importer takes the nearest distance from its 8 nearest boxes as `reach` and searches the box `point ± reach`;
rounding put `point.y - reach` a hair above the segment's y, the segment fell outside the box, nothing was
found. Any generator with axis-aligned streets can meet it, so it is fixed in the importer, at the lead's word:
`reach += 1e-6;` after the `reach` loop (only an exact tie at the box's edge can change which lane is chosen).
`tests/citygen/T566-import.city.test.ts` opens sprawl seeds 2 and 10 at 1000 m, which threw before. `test:city`
passed every real-city hash with it: no re-pins.

## Yards

A block's yard (the ring the strips leave inside it, for greenery) is now kept only where no kept plot reaches
into it: trimmed or joined plots need not follow the strips' back lines. On this branch sprawl draws no yards
(its blocks front an arterial or drop a plot), medieval one on seed 1 overlapped by 0.4 m² (now none). TASK-565's
capped-corner yard fix in `parcels.ts` (`back[i] = x`) and its zero-plot rule are merged in beside it.

## Evidence

`D:/cityflows-wt/566-shots`: `<morphology>-s<seed>-figure-ground.png` and `-oblique-a.png` (reference, before,
after, seeds 1 and 2); `defect-medieval-courtyards-s1.png`, `defect-sprawl-empty-lots-s1.png` and `-s2.png`
(before and after crops); `sprawl-s1-plan-empty-lots-red.png` (plan, empty plots in red);
`lab-sprawl-seed1.jpg` (the Generation lab on port 5566). Series `D:/cityflows-wt/566-series`.
