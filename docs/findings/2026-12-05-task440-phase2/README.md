# TASK-440 phase 2 — lane gains taper on the road before (geometry sprint 3a, class 7)

Branch `task/440-phase2` from main `f3aa8567`. Compiler only: `src/network/lanes.ts` (`gainWidenings`, `shiftTaperM`,
`layoutRoad`) and its call in `src/network/compile.ts`. No archive, importer, `continuity.ts` or `transitionShifts`
change; no id lists.

## The rule

At a continuation node of exactly two roads, where the second one-way road **gains lanes on its outside** (the
continuation's `tapers` at its start) and the first road ends there with as many lanes as the second keeps:

1. **The first road's surface widens to the second road's own block over a length set by speed**
   (`shiftTaperM`: L = W·V²/155 for V under 70 km/h, else W·V/1.6, with W the move of each edge in metres and V the
   limit in km/h; the shifting taper is L/2; at least the TASK-080 taper of the road). Its edges run from its own
   places to the second road's edges at the node, across the node's heading there (so the two surfaces meet on one
   line) and along its own normals upstream (`widenFromOwn`).
2. **The second road's surface is its full block from the node** (`opened`); its added lanes still part from the lane
   that feeds them, so the cars' lanes, lengths and movements stay. The paint reads the node as a transition
   (`road-paint.ts` `transitionAt`, unchanged) and draws the added lanes from the node, as at a mapped
   `placement=transition` (TASK-264), which only gets rule 2.
3. **Where the two roads' lanes meet out of line** (the continuation's `offsetM`), the first road's lanes take the
   whole move, eased over the same widening; the second road's lanes run straight on. The second road's block is
   painted from its lanes (`paintedCity`), so a move left there would make the block jog with them.

It is not made, and the gain stays as on main, when:
- the widening, shortened to stay off every other road's surface (any level; 0.25 m of touch allowed where two roads
  meet), at least 1.5 m from a mapped footway running beside the road (within 30 degrees), and inside the first road
  between its cuts and past its own start's gain or move, is not longer than the second road's own taper;
- the first road belongs to a street group or corridor (a direction of a two-way street or a carriageway of a divided
  road would widen across its other direction or median);
- the first road is itself an opened gain (its surface is painted from its lanes), or its own start adds two lanes
  side by side;
- either road's windows fill it while its lanes move (a crowded road never reaches its own places), or a lane splits
  (`splitM`), or the second road's kept lanes would not fit its own block where they meet.

Lane drops are untouched (a drop's taper is the merging taper on the road that loses the lane).

**Reason.** A lane is added by widening the carriageway ahead of it over a taper whose length grows with speed and
offset, and the added lane is then marked from where the full width is reached, not fanned from a point: MUTCD 2009
section 3B.09 and table 6C-4 (L = WS²/60 under 45 mph, else WS; a shifting taper at least L/2; the metric forms above),
the AASHTO Green Book's lane-addition tapers, RASt 06 section 6.4 (*Aufweitungen* and *Verziehungen*, lengths by
design speed) and VSS SN 640 262 for Swiss lane additions. **All section and table numbers are cited from memory; none
was re-read for this task.** Geometrically: a gain's taper on the gaining road alone is at most half that road
(TASK-080), so on the short ways OSM puts at such nodes one lane opened into four within 6 m (Sindelfingen `n:594`,
12.7 m `r:1058`) and three into five within 16 m (Philadelphia `n:1214`); the road before is usually longer, and its
edges can take the widening at the speed's length.

## Group G and fan, main against the branch at the same frames

| Place | Group | Result | What |
| --- | --- | --- | --- |
| Sindelfingen `n:364` (Tor 5) | fan | fixed | `r:595` widens over 24 m; the four lanes start at full width, arrows straight (`sindelfingen-n364.png`, `-n453.png`, `-g594.png`) |
| Freiburg `n:1146` | fan | unchanged | the waved kerb and broken dashes are `trunkJogs` of the 2 to 5 lane split (`continuity.ts`) |
| Freiburg `n:1313` | fan | unchanged | `r:1316` is itself a 2 to 3 gain whose two moves fill its 28.7 m (crowded): no room to widen |
| Zurich Z43 (`n:1183`) | fan | unchanged | an unbalanced 3 to 3 + 2 split inside a junction; continuity rejects it (`defaultSlice`) |
| Munich `n:670` | G | unchanged | a one-way ramp meeting a two-way street needs a 3.5 m jog; TASK-348's widening (`continuity.ts`) refuses the short ramp |
| Freiburg `n:717` | G | unchanged | split transitions carried from `n:390` (`continuity.ts`) |
| Freiburg `n:1232` | G | unchanged | the junction box step; the gain at `n:1483` has 8.4 m of road before it |
| Heathrow 38 (`n:4087`), 39 (`n:4096`) | G | unchanged | a divided pair meets a 7 m two-way street: the median closing is `convergingShifts` (`continuity.ts`) |
| Lübeck L28 (`n:1382`) | G | unchanged | tapered by phase 1; the two overlapping crossing bands are crossings, not tapers |

1 of 10 fixed, 9 unchanged, none worse. The other nine need changes in `continuity.ts` (out of scope here) or are not
tapers.

## The rest of the change

Measured on the merge of main `07797932` (PR 102) against that main. The rule changes 108 roads (the two roads of
about 54 gains) in 8 of the 10 cities; Munich and Lübeck compile identically. Each site where two changed roads meet was
shot at 70 m, main and branch (53 sites), and the whole places.json list of the 8 cities (137 places, recheck and
visible screen entries):

- **Sites:** all 53 pairs read better or the same: a fan or a kerb step became a taper (Zurich `n:380`, `n:2953`,
  `n:1060`, `n:3877`, `n:5847`; Heathrow `n:5607`, `n:4105`, `n:3281`, `n:1675`; Philadelphia `n:1461`, `n:574`,
  `n:1193`; Freiburg `n:294`, `n:1278`, `n:887`; London City `n:1032`; York `n:3057`). Boston `n:690`'s Turnpike ramp
  deck now widens over its length instead of fanning at the end.
- **places.json:** 126 of 137 pixel-identical; 11 differ, none worse (Sindelfingen `n:364`, `n:453` fixed;
  Philadelphia P35 and Heathrow 45 better; Freiburg `r:2910`, `n:1234`, `n:1132`, `r:1563`, `r:1364-r433`,
  Philadelphia P23 and London City 43 barely change).
- **`bench/width-steps.ts`** (painted surfaces, plain nodes): 156 steps to 140, jumps of 0.5 m or more 34 to 24; no
  step new or larger. 16 steps are gone, among them Boston `n:1338` 2.85 m, Philadelphia `n:1461` 2.7 m, Zurich
  `n:380` 2.65 m, Freiburg `n:1477` 2.45 m, Heathrow `n:1675` 2.05 m, `n:9823` 0.8 m and `n:9636` 0.7 m, Freiburg
  `n:1358` 0.75 m and Philadelphia `n:1109` 0.7 m; Freiburg `n:600` goes from 0.75 to 0.4 m.
- **`bench/geometry-audit.ts`**, all ten cities against main:
  - unchanged: Munich, Lübeck;
  - better: Sindelfingen joins over 5 cm 14 to 13 (`n:594` gone); London City sharp corners 56 to 55 (`n:1035`);
    Zurich overlap 946.4 to 945.8 m², lane overlap pairs 142 to 141, end overlap pairs 36 to 35; Boston width p95
    0.046 to 0.045 m and roads over 5 cm 645 to 644; Freiburg sharp corners 59 to 58 (`n:710` and the `r:323>r:1478`
    cluster), square noses 26 to 25, corners under 2 m 122 to 121; Philadelphia through nodes over 10 cm 20 to 19;
  - worse, kept: Freiburg joins 72 to 73, Heathrow joins 218 to 219, Philadelphia sharp corners 20 to 21; corners
    under 2 m +1 in Philadelphia and Heathrow; Sindelfingen lane overlap +0.16 m²; roads over 5 cm of width error +2
    Freiburg, +1 Philadelphia, +2 Heathrow, +3 Zurich, and width p95 up 1 mm in Freiburg, Sindelfingen, York and Zurich. Measure 1 counts every intended widening
    as width error, so these roads are the tapers themselves. The others:
    - Philadelphia `n:1119` (`r:1602` to `r:1122`): `r:1602` now widens 2.5 m into the node, so its corner with the
      road beside it is sharper than the 120 degree bound; the kerb is the drawn taper, not a step.
    - Freiburg `n:1367` (`r:1368>r:1906`, 0.103 m; `n:294` moves from 0.127 to 0.053 m): `r:1906`'s lanes carry the
      continuation's move and its widening over a road shorter than both windows, which leaves a kink. Two fixes
      (lanes on their own line inside the widening; the widening held 2 m off the road's start) each made joins
      elsewhere worse (`n:294` 0.58 m), and were reverted.
    - Heathrow `n:2537` (`r:2538#1>r:9506#2`, 0.052 m): a lane eased over the widening meets the next road 2 mm over
      the 5 cm bound.
  - inventory: painted lane and centre lines outside junctions grow by 9 to 257 m a city (added lanes are now painted
    from the node, not from the taper's end).

## Attempts

- **First:** the road before widened by the added lanes' widths from where the lanes meet, and the gaining road's
  surface was its kept lanes pushed out. Lübeck's Puppenbrücke deck covered the footway on it (footway clearance
  added); Zurich `n:2965` gained a 3.5 m step where a road both received and fed a widening (gains decided in order:
  the road before is decided first); Freiburg `n:895` squeezed onto a 6 m road (must be longer than the gaining
  road's own taper); Boston's deck `r:700` widened over `r:675` below (all levels checked).
- **Second:** Munich `n:202` made a belly: the road before widened 3.5 m on the right, then the gaining road's block
  moved 1.75 m back left where its lanes eased onto their own line; a 1-to-4 chain bellied 3.5 m the same way. Now
  the edges run from own places to the gaining road's own block (rule 1), and the lanes' move is on the road before
  (rule 3); `tests/network/gain-tapers.test.ts` checks that both edges never turn back.

## Tests

`tests/network/gain-tapers.test.ts`: a 1-to-4 gain on a 20 m road opens at full width with the road before tapering at
the speed's length (fails on main: the gaining road is 3.5 m wide at the node); a road before too short is left; the
edges of 3-to-4 and 1-to-4 gains move out monotonically (fails on main: 5.25 to 3.5 to 7 m).

`tests/network/carry-tapers.city.test.ts`: Freiburg `r:2171` now widens on its right into `r:1548`'s added lane, which
measure 1 counts as width error (2.9 m), so the test holds its lane to its own line (under 0.3 m) instead.

Pins moved with this change, all by the widened roads: Sindelfingen's compile, paint, walk and furniture hashes (T44,
T49, T50, T55, T61, T62, T75, V106, V107, V108, V114, V117, walk-height), Munich Donnersberger's (T49), Freiburg's rail
and walk geometry and its showcase gate's state hash (gate otherwise unchanged: no gridlock, no stalled heads, no
unrouted trip), Heathrow's T457 state hashes, and the four airports' graphs in `bundled-airport-load` (with Zurich's and
Heathrow's bus routes, Zurich's first ten minutes and Heathrow's loaded trips; flight boards unchanged).

## Archives (not rebuilt)

The importer places lot and place entries with compiled geometry, so three committed archives are no longer fresh
builds of their extracts, and `bundled-cities` (Philadelphia, Heathrow), `freiburg.city` (curated build) and `T451`
(Freiburg, Philadelphia, Heathrow) fail in the city tier. A fresh build differs by:

- Freiburg: `pk:2832` gains a second entry on `r:2237` beside `r:2238` (one more id, so later ids shift by one);
  `p:2439`'s entry on `r:2156` moves 2 cm;
- Philadelphia: `p:2270`/`pk:2676`'s entry moves from `r:390` to `r:1215` (the widened gain road);
- Heathrow: `pk:11453`'s capacity goes from 2 to 1.

The task said not to rebuild archives, so they are left for the lead's decision.

## Traffic (reported, not gated)

`npm run day-run -- <out> --city <c> --seed 1-3 --from 7 --to 10 --jobs 2 --limit 60`, main `07797932` against the
branch, means of the three seeds:

| City | Completed | Mean delay, s | Gridlocked | Drains |
| --- | --- | --- | --- | --- |
| Freiburg | 1,519 / 1,519 | 59.6 / 60.3 | 0 / 0 | 3 of 3 / 3 of 3 |
| Sindelfingen | 444 / 444 | 17.1 / 17.1 | 0 / 0 | 3 / 3 |
| York | 1,803 / 1,801 | 82.9 / 83.2 | 0 / 0 | 3 / 3 |
| London City | 1,931 / 1,931 | 314.4 / 314.4 | 1 / 1 (seed 2) | 2 / 2 |
| Heathrow | 4,215 / 4,215 | 134.0 / 134.0 | 0 / 0 | 0 / 0 |
| Philadelphia | 4,643 / 4,654 | 155.3 / 157.3 | 0 / 0 | 3 / 3 |
| Boston | 4,308 / 4,308 | 545.7 / 545.8 | 0 / 0 | 3 / 3 |
| Zurich | 4,247 / 4,243 | 150.7 / 152.9 | 0 / 0 | 1 / 1 |

Main / branch. No new gridlock and no drain lost; London City's seed 2 gridlock and the airports' undrained mornings are
on main too. Philadelphia's seeds spread from -6 % to +12 % in delay, Zurich's from -5 % to +6 %.

## Airside

`bench/airside-delay.ts --checks --vehicles` for LCY d1, ZRH d1 (`--daily 730`), LHR p1 (`--from 6 --to 8`) and BOS d1:
the branch equals main `07797932` in every field but wall-clock, and main `07797932` equals the `984ebfb8` references.
