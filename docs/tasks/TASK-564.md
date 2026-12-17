# TASK-564 — Calibrate grid, medieval and sprawl on their references; the lab's Reference mode

Status: built 2026-12-17 on `task/564-calibrate` from `main` at `18a4e0cc` (with `task/562-references`), main
merged in at `ab3baed9` (Claude subagent for the lead).

**Goal.** The Generation lab's phase 1 morphologies (TASK-556: grid, medieval, US sprawl) learned from the
reference areas of TASK-562 and checked against them: general rules, no copied footprints, no per-id
curation. Then a lab mode that opens a reference area in the same view and shows the town's fingerprint against
the references, live.

## In scope

- `src/citygen/morphology/grid.ts`, `medieval.ts`, `sprawl.ts`; the shared `parcels.ts`, `footprints.ts`,
  `network.ts`, `geometry.ts`, `style.ts`, `generate.ts`, `types.ts` (exports kept, additions opt-in per
  morphology).
- `src/ui/genlab/*`: `gate.ts` (the gate rule), `measure.ts` and `measure-worker.ts` (a town's fingerprint),
  `reference.ts` (the reference areas in the lab), `settings.ts` (`reference`), `genlab.tsx`, `genlab.css`.
- `dev/reference/gate.ts` (new): the calibration gate over seeds and morphologies.
- `src/importers/reference/targets.ts`, `dev/reference/measure.ts`, `fixtures/reference/targets.json`: measures
  marked unreliable per morphology (lead's decision), shown but not checked.
- Tests: `tests/citygen/T564-calibration.test.ts`, `tests/e2e/T564-genlab-reference.spec.ts` (in the light
  tier, `playwright.config.ts`), `tests/citygen/T556-morphology.test.ts` (street clearance read through
  `clearanceOf`).

## Out of scope

- Other morphologies' files (557 to 561: superblock, gated, Haussmann, UK terrace, UK postwar, Japanese,
  parking, greenery) and the older generated cities (`src/citygen` outside `morphology`): unchanged.
- OSM edits or per-id curation (owner rule).

## The gate

The lead's rule, `src/ui/genlab/gate.ts`: a run passes when at least 85 % of the checked measures of
`fixtures/reference/targets.json` are in range and every core one is (block area, junctions a km², plot area,
footprint area, ground coverage, attached share). `dev/reference/gate.ts` generates each morphology at its
first reference's side (600 m; sprawl 1000 m), measures it over that square with TASK-562's fingerprint and
prints the table; `--out` writes the comparisons.

| Run | Before (seed 1 / 2) | After (seed 1 / 2) |
| --- | --- | --- |
| medieval | 7/21, core 2/6 / 7/21, core 2/6 | 20/21, core 6/6 / 20/21, core 6/6 |
| grid | 16/21, core 4/6 / 16/21, core 4/6 | 21/21, core 6/6 / 21/21, core 6/6 |
| sprawl | 11/20, core 2/6 / 10/20, core 2/6 | 17/19, core 6/6 / 17/19, core 6/6 (trees not checked) |
| grid, Eixample preset | 16/21, core 4/6 (both) | unchanged (compared loosely, below) |

After TASK-561 (greenery) merged, with the lead's decisions: sprawl keeps TASK-561's yard trees and its
tree density is not checked (`UNRELIABLE_METRICS` in `src/importers/reference/targets.ts`, written into
`targets.json` as `unreliable` with the reason "references do not map garden trees"; the gate prints it with
`-`, the lab shows n/a with the reason); grid and sprawl take TASK-561's street tree spacing (10 and 14 m);
medieval keeps its own greenery forms (TASK-561's give the same 22 trees a km²). Sprawl seeds 3 and 4 also pass
(17/19, core 6/6). Out of range after: medieval, mapped trees (22 a km² against 56 to 264); sprawl, street length
(15.0 to 15.5 km a km² against at most 14.7) and dead ends (0.05 against 0.07) or four-way share (0.47 against
0.45). Sprawl's curvature went from 0.6 to 0.7 so that seed 2's orientation order (0.87) came into range once
the tree measure no longer counted (16/19 is under 85 %).

## Rules changed, and the reference evidence

**Medieval** (Regensburg Altstadt, Siena centro). Before: an oval walled town with large regular blocks in open
country (block area, junctions, plot area, footprint, coverage and attachment out of range).

- A core town filling the square (new `core` toggle, on): Voronoi cells of a stretched hexagonal lattice
  (`elongation` 2.4; computed in the unstretched frame so cells stay hexagonal, not diamonds), each subdivided
  every 25 m and warped smoothly (`bend`). References: blocks 4,450 and 1,990 m², compactness 0.65,
  280 to 470 junctions a km², few four-way junctions (0.10).
- Blind lanes (`deadEnds` 0.15: a share of inner lanes cut at 55 %), references 0.15 and 0.18.
- Streets of two widths (`streetWidth` 10, `laneWidth` 5) with a per-street clearance (`NetworkStreet.clearance`,
  `clearanceOf`); street distance 3.1 and 1.9 m in the references.
- A market square of two cells round the middle and one or more smaller squares (`squares`); the church with a
  square tower outside one short end (role `tower`, 14 to 18 levels, pyramid roof).
- Narrow deep plots (frontage 12 to 26, depth 26) with houses 15 to 22 deep and rear wings (`wingShare` 0.7,
  `attachedWing`), a share of joined plots drawn as halls (`joinedShare` 0.1) and detached rear houses in deep
  plots; references: plot frontage 19 and 38 m, footprints 205 and 282 m², short side 12 and 15 m, ground
  coverage 0.55 and 0.53, attached 0.97.
- The street wall steps (after the judge): three houses in ten stand 0.5 to 2 m back from their plot's front
  (references: street distances 2.1 to 5.2 m between quartiles); its own random stream, so the rest of the
  town is drawn as before.
- Parcels: acute corners get a short kite (`capCorners`), a block keeps the depth step that covers most of it
  (`fullest`), party walls share nodes in the written OSM (`sharedNodes`).

**Grid** (Portland Pearl, Manhattan Upper West Side, Philadelphia Point Breeze). Before: block area 17,700 m²,
ground coverage 0.26, deep plots, a tree every few metres.

- Blocks 140 by 70 m (faces 6,100 to 11,600 m² in the references), frontage 6 to 12 m, plot depth 24 m,
  attached rows on four blocks in five, building depth 18 m with rear wings (`wingShare` 0.6), street trees
  every 10 m (`treeSpacing`, TASK-561's spacing). The Eixample preset keeps its own values (no wings, trees every 9 m).
- No alleys by default (after the judge): none of the three references maps one, and without one a block is
  built round its ends too, so most blocks close round a yard (courtyards 0.77 to 0.87 against Manhattan's
  0.82; Portland and Point Breeze 0.05 and 0.03). The Alleys switch brings them back (Chicago).

**US sprawl** (Plano subdivision, Plano West). Before: few junctions, no four-way junctions, small detached
houses and garages beside them, large empty interiors.

- Each superblock of the frame is filled as the Plano subdivisions are: a loop street two lot rows in from a
  collector (one row from an arterial, which no lot fronts), streets across it one double row apart (lots 48 m
  deep: references 41 and 45 m), all waving alike in half-waves of about 120 m (`curvature` 0.7; orientation order
  0.43 to 0.77 in the references, 0.83 to 0.86 here), cross streets about 220 m apart running on to the frame as the entrances (blocks of 8,600
  and 22,000 m²), cul-de-sacs (`culShare` 0.8) whose stubs shorter than a block are cut back.
- Houses 18 to 24 by 16 to 22 m with the two-car garage in one outline (`joinGarage`): beside the house, or in
  front of one side where the lot is narrow; set back from the lot's longest front (`longestFront`, corner
  lots). References: footprints 306 and 341 m², short side 17.8 and 17.3 m, attached 0, ground 0.19 and 0.23.
- Lot frontage 21 to 29 m (references 26 and 27), side setback 1.5 m, street trees every 14 m and yard trees
  (TASK-561; the references' tree density is not checked), the second collector only in areas of 1.2 km or more.
- Parcels: an end fold of a run's back line moves every neighbour behind it at once (two ends could trade a
  reversal until the guard gave up), and neighbours in line close a reversed piece at its middle; corner kites
  and the fullest depth step as medieval.

Shared changes reach other morphologies only where they were failing: `clearLot` raises a street's whole run of
face edges and finds a street drawn in pieces (it returned no lot there), and the two `untangle` fixes act only with `capCorners` (medieval
and sprawl; TASK-558's terrace plots changed without that). Everything else is opt-in.

**Eixample preset, loosely against Barcelona** (Sant Antoni, Poblenou; TASK-557's superblock references, not
the grid's targets): its faces of 17,400 m² match Sant Antoni's full blocks (p75 17,450 m²; the median 13,900 m²
counts the split ones), attached 1.0 against 0.99 and 0.96, courtyards in every block against 0.38 and 0.77;
its plots (1,030 to 1,110 m², 46 m deep) and footprints (450 to 460 m²) are two to three times Barcelona's
(335 to 430 m², 27 to 33 m deep; 183 to 272 m²), ground coverage 0.35 against 0.48 and 0.57, junctions 58
against 128 and 158 a km². Left as it was: a question for the owner.

## Judge

TASK-563's blind judge (Codex), 3 runs of each reference against seeds 1 and 2, on the after series. It told
the reference from the town in every run (100 %, as for every morphology so far); similarity (1 to 5, mean over
runs):

| Pair | Round 1 | Round 2 (after the judge's fixes) |
| --- | --- | --- |
| Regensburg / medieval s1, s2 | 3.11, 3.22 | 3.22, 3.22 |
| Siena / medieval s1, s2 | 2.78, 3.00 | 2.89, 3.00 |
| Manhattan UWS / grid s1, s2 | 3.11, 3.22 | 3.22, 3.00 |
| Point Breeze / grid s1, s2 | 3.11, 3.11 | 3.11, 3.00 |
| Pearl / grid s1, s2 | 2.56, 2.56 | 2.56, 2.56 |
| Plano subdivision / sprawl s1, s2 | 3.00, 3.11 | not rerun (sprawl unchanged) |
| Plano West / sprawl s1, s2 | 2.56, 2.67 | not rerun |

Round 1 is `D:/cityflows-wt/564-judge/round1`, round 2 `round2` (series `D:/cityflows-wt/564-series2`, sprawl and
the references copied from round 1). Medieval moved from 3.03 to 3.08, grid from 2.95 to 2.91: within the runs'
spread (up to 0.23).

Fixed (geometry rules reported by two runs or more):

- Grid, alleys (13 of 18 runs: an alley between every pair of rows, none in the references) and open block
  ends (8 runs): no alleys by default, blocks built round their ends. Round 2 no longer reports either; it now
  reports the courtyards (87 % of blocks against Portland's and Point Breeze's 3 to 5 %; Manhattan's 82 % fits).
- Grid, coverage (8 runs, 36 % against 44 %): buildings 18 m deep; ground coverage 0.36 to 0.39 (judge's own
  count 36 %; still reported, 4 runs).
- Medieval, one street line (8 runs): the stepped street wall above. Round 2 still reports the spread (6 runs:
  mean 3 m against 6 m, the references' upper quartile from rear buildings and wide places).
- Medieval, block coverage (5 runs, 57 % against 72 %): houses 15 to 22 m deep (plot coverage 0.58 to 0.59).

Parked, with the reason:

- Medieval courtyards (10 runs; the gate's measure, 0 to 0.02 against 0.005 to 0.65): blocks are two rows of
  plots back to back with unplotted wedges at obtuse corners, so the built ring never closes. Tried wider and
  less elongated blocks (elongation 1.6 and 1.8, block size 80): still 0. Needs a corner rule in `parcels.ts`
  that carries a run's plots round an obtuse corner; a task of its own.
- Medieval grain (11 runs: mean footprint 213 m² against 301 to 541, the upper tail): OSM maps neighbouring
  houses as one building; more joined halls (share 0.2, 0.3) did not move the gate's median and the judge's mean
  is not a gate measure.
- Conflicting references: junction density (grid 114 against Point Breeze 206 and Portland 78; medieval 303
  against Siena 471), block size (grid 9,600 against Portland 5,900, Manhattan's 140 by 80 m faces match),
  orientation order (medieval 0.34 against Regensburg 0.55 and Siena 0.04).
- Not geometry, or another task's file: storeys and roofs (style tables), sidewalks and lane markings (the
  renderer), parking lots (TASK-560), trees and green share (TASK-561), water (none generated), the
  references' wide corridors and diagonals (one-off features of the place, not the morphology).
- Sprawl, all parked: the large civic and retail footprints (12 runs: schools and big boxes the kit has no
  parcel for; the mall is a strip), storeys (8 runs, style), dead ends (8 runs, 4 against 12 a km²: cul-de-sac
  share 1 and cross streets every 300 m tried, the first still short, the second breaks block area and
  junctions), short side and coverage (7 and 5 runs: houses 18 to 24 deep and a wave fading towards the loop
  tried; 20 % of lots stay empty where the loop's ends meet the street rows and at the outer corners, coverage
  stayed 0.15 to 0.16 and the fading wave lowered orientation variety, so both reverted). The empty lots are the
  first thing to fix next: a rule that gives a lot too shallow for a house to its neighbour.

## Lab: Reference mode

The Generation lab's left panel has a Reference group: Show offers the generated town or one of the
morphology's reference areas (`fixtures/reference/manifest.json`). A reference is fetched (its gzipped extract
is an asset of its own, loaded only when shown), read by the app's importer in the lab's worker and opened in
the same 3D view, framed on its square, with the attribution on the map. The right panel shows the town's
fingerprint against the morphology's target ranges: each measure, the town's value, the range, the shown
reference's own value and a tick or a cross, core measures starred, and the gate's verdict. The town is
regenerated and measured in a worker (`measure-worker.ts`) 400 ms after the settings rest; a reference stays
in the view while the parameters change, so the numbers move beside the real place.

## Evidence

In `D:/cityflows-wt/564-shots`: `gate-before.txt`/`.json`, `gate-after.txt`/`.json`; side by side,
`side-<morphology>-figure-ground.png` and `side-<morphology>-oblique-a.png` (references and seeds 1 and 2);
`series-<morphology>-before-after.png` (the matched series, TASK-562's capture before, this branch after);
lab screenshots `lab-<morphology>-generated.png`, `lab-<morphology>-reference-<id>.png`. The after series
is `D:/cityflows-wt/564-series2` (`564-series` before the judge's fixes).
