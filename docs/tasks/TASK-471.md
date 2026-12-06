# TASK-471 — A stop line where a standing car is clear (TASK-447's candidate A)

Status: approved by the owner 2026-12-01 (second version, after an independent review): phase 1 only, then the owner decides. The owner accepted that A comes first, as its
own contract, and asked for a recount on today's code before anything is built. Phase 1 is in
`docs/findings/2026-12-02-stop-lines/`. 2026-12-02 the owner chose phase 2 as the narrower rule
(the line moved and point 5's gap, no recheck at the line, signal lanes left out); built on branch
`task/471-stop-lines`, result below, merged 2026-12-02 (PR 85, pins PR 87). Leftovers built 2026-12-05 (geometry
sprint, batch 3b) on `task/471-447a`, commit `4967aa74`, not merged: see "Leftovers".

## Result (phase 2, the narrower rule)

Built: `populateStops` (`network/stops.ts`) moves the line of a lane with movements, not on an inner
road and not at a served signal, back in 0.1 m steps from the lane's end until the design car
(4.5 by 1.8 m, front `minGapM` short of the line) is clear of the 1.8 m bands of other roads' lanes
and movements at the node and its group, and of the crossings its own road draws and the at-grade
tracks it was clear of at the end; at most 14 m, 6.5 m left on the lane; else the end stays. The
lane is marked `stopMoved` (additive). The yield and stop gap is measured over the rest of the lane
(`intersection.ts`, point 5). No recheck at the line (decision 5 not taken). Compile-time readers
(bus stops, plan stops, depots, level crossings) read the moved line. The one change from phase 1's
scratch probe: crossings are the ones the road draws (`crossingSpan`, both ends) rather than walk
link spans, which compile later; it keeps Sindelfingen r:1169#0 (16.5 m) whose move would put the
car on the drawn crossing at its start; the other 60 lanes and their lines equal phase 1's to 0.01 m.

Lanes (`docs/findings/2026-12-02-stop-lines/phase2-lanes.csv`, moved and kept with the reason):

| | Boston | Freiburg | Heathrow | London City | Lübeck | Munich | Philadelphia | Sindelfingen | York | Zurich | all |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| moved | 14 | 1 | 18 | 5 | 0 | 0 | 2 | 6 | 1 | 13 | 60 |
| metres, places of 6.5 m lost | 54.1, 10 | 0.7, 0 | 72.8, 9 | 21.8, 3 | 0 | 0 | 1.3, 0 | 10.2, 0 | 2.6, 0 | 24.3, 2 | 187.8, 24 |
| kept, no clear place | 9 | 12 | 43 | 12 | 16 | 5 | 3 | 14 | 31 | 20 | 165 |

Car overlaps (`bench/car-overlaps.ts`, the recount's settings: 0.15, seed 1, 07:00 to 10:00,
Heathrow 07:00 to 08:00; pairs of 3b, 7b and 7c at first contact; before is main `82277086`, whose
`src/sim` and `src/network` are phase 1's):

| | Boston | Freiburg | Heathrow | London City | Lübeck | Munich | Philadelphia | Sindelfingen | York | Zurich | all |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| pairs before | 929 | 18 | 36 | 56 | 76 | 9 | 7 | 0 | 18 | 119 | 1,268 |
| pairs after | 541 | 19 | 39 | 64 | 76 | 9 | 20 | 0 | 18 | 119 | 905 |
| waits at its line / past it / queue / no room, after | 0 / 296 / 50 / 7 | 0 | 0 | 0 / 0 / 0 / 10 | 0 / 0 / 0 / 57 | 0 | 0 / 0 / 0 / 14 | 0 | 0 / 0 / 0 / 1 | 17 / 0 / 15 / 6 | 17 / 296 / 65 / 95 |
| standing pairs, before / after | 49 / 23 | 0 | 0 | 0 | 0 | 0 | 1 / 6 | 0 | 0 | 0 | 50 / 29 |
| mean delay (s), after | 517 | 60 | 121 | 116 | 122 | 93 | 149 | 17 | 86 | 140 | |
| respawns, before / after | 170 / 155 | 0 / 0 | 0 / 1 | 7 / 4 | 0 / 0 | 4 / 4 | 8 / 10 | 0 | 0 | 3 / 3 | |

The after row equals phase 1's rule run in every count. No pair has a car waiting at a moved line;
Zurich n:43's 17 are r:6189#0 (7.6 m), which has no clear place. Boston n:541's 288 left stand past
their line (phase 1's mechanism 2: granted on a predicted exit, they keep the grant past the line;
a recheck there was not taken).

Rises, traced (runs of main and of main with the gap alone, same settings):
- **Philadelphia 7 to 20**: the gap alone gives the same 20 pairs and the same run (4,696 trips,
  149 s, 10 respawns), so the two moved lanes (1.3 m) change nothing there. With the gap measured
  to the zone, right turns on red accept gaps they refused (the higher lane's line is 3 to 4.6 m
  short of its end at a signal), more of them enter r:1721#0, a 5 m stub between two signal nodes of
  one junction (n:807, n:1230), and stand there with no room for body and gap (decision 6's class:
  short 5 to 14). Contact 458 (08:06:48): car 7068 stands on r:1721#0 at 3.0 m for 13.5 s while
  car 7381 on r:1229#0>r:1233#0 passes over the stub's end. Contact 296 (07:49:07): car 4218 stands
  at 3.0 m on the 5 m stub r:1233#0 (n:1230 to n:1232) and r:1721#0's cars cross its body, seven
  contacts with the same standing car.
- **London City 56 to 64**: the gap alone changes nothing; the pairs added are both moving (42 to
  53). At n:94, r:93#0's line moved 6.9 m; a car that gave way there starts from 6.9 m farther back
  and is moving when it crosses the stretch whose block lies over r:218#1's (the overlap past the
  setback cap is still there; the rule only keeps waiting cars out of it). Contact 611 (07:51:01):
  car 853 on r:93#0 at 49.7 m, 4.0 m/s, beside car 787 on r:218#1 at 11.6 m/s; contact 872
  (08:04:54): car 1212 at 52.3 m, 14.3 m/s, beside car 879 at 12.1 m/s.
- **Heathrow 36 to 39** and **Freiburg 18 to 19**: every added pair is two cars faster than 3 m/s
  (the gap alone changes nothing at Heathrow): r:9605#1 (moved 4.4 m) against r:9606#2 at 07:34:48,
  r:5289#0 (moved 1.9 m) against r:5299#0 at 07:56:28; Freiburg one pair at 09:01:35 elsewhere,
  its run otherwise the same. Candidates B and C.

No new body overlap class: every after pair is in a class of the recount, and the rises are in
"both move" (B, C) and "no room" (decision 6).

Airside: 8 moved lanes carry service routes (`serviceNetwork`), for the airside lead: Boston
r:2456#0 (n:2448, 10.9 m) and r:2458#0 (n:2448, 7.1 m); Heathrow r:10525#0 (n:4027, 3.2 m); Zurich
r:2756#0 (n:2755, 1.9 m), r:2763#0 (n:2758, 1.9 m), r:3460#0 (n:1565, 2.3 m), r:3920#0 (n:3919,
0.3 m), r:4490#0 (n:4489, 3.5 m). Ground vehicles follow lane polylines and read no `stopM`. One
hour (07:00 to 08:00, 0.15) before and after: Heathrow 26 ground-vehicle seconds on r:10525#0 both,
Zurich 238 / 4 / 1 / 4 on r:4490#0 / r:2756#0 / r:2763#0 / r:3460#0 both, no second in which a
ground vehicle overlaps a car there in either; Zurich's hour is the same run (1,615 trips, 99.7 s,
2 respawns), Heathrow's 1,357 to 1,356 trips, 0 to 1 respawn. Airside references not re-run.

Hashes re-pinned, each because six Sindelfingen lines move (r:1160#0 0.8 m, r:1179#0 3.1,
r:1198#0 1.5, r:1577#0 2.1, r:1578#0 1.2, r:69#0 1.5) in compiled bytes or the paint that follows
them: T44 and V106 (compiled hash), T49, T50, T55, T61, T62, T75 (compiled), V107 and V117 (network
bytes), V108 (compile and arrow placement), V114 (German paint), V117 (de and us paint). T26's
gap test now measures over the rest of the lane (point 5), and its Sindelfingen stop census allows a
moved line. Freiburg's showcase gate state hash (`tests/city/freiburg.city.test.ts`): r:818#0 at
n:413 moves 0.7 m; the gate's other bars hold (no gridlock, no stalled head, worst visit under
900 s). Grid and town compile as before (no lane moves).

Archives: a fresh build of the ten bundled archives gives their committed bytes (no bus stop, plan
stop, depot or level crossing lies past a moved line). Determinism, conservation and the city
limits: the unit tier (2,772 tests), the city tier (88 files, the Freiburg pin above its one
failure) and `test:traffic:light` (Munich, no lane moved) pass.

Tests: `tests/network/T471-stop-lines.test.ts` (six arms at the cap: every waiting car clear,
mirrored for left-hand traffic the same, a lane without room keeps its end, no body on a drawn
crossing or a track, a right-angled node and grid and town keep their stops),
`tests/sim/T471-stop-lines.test.ts` (cars pass a waiting head without touching it, against 2,202
touching steps with the line at the end; the gap behind a moved line measured to the zone; an edit
that moves a line on a road the patch does not change keeps every car and repeats its hash),
`tests/render/T471-stop-lines.test.ts` (give-way marks at the moved line, arrows behind it, no mark
on the crossing), `tests/city/T471-overlaps.city.test.ts` (Boston n:541's lines, static: the
morning's counts are the table above). Not built: "a car whose exit fills after its grant stands at
its line" and "a green lets a platoon over a moved line" (no recheck, no signal lane moves).

Phase 4 readings (main `c0d13be6` against the branch):
- **Airside references** (`bench/airside-delay.ts --checks --vehicles`, the stored reference
  settings: Heathrow peaks 1 to 3 `--from 6 --to 8`, Zurich day 1 `--daily 730`, Boston and London
  City day 1; `phase4-airside.csv`): every branch run equals main's output to the byte, wall time
  aside, and main's equals the `96a35003` references (Heathrow p1 160 / 2 go-arounds, Zurich
  726 / 11, Boston 993 / 25, London City 150 / 0; no aircraft overlaps, no real runway conflicts, no
  vehicle overlaps). The tool runs no road cars and ground vehicles read no `stopM`, so the moved
  service lanes change nothing there, ground-vehicle counts included.
- **Shifted draws** (the first 300 trips leave 1 to 4 s later, TASK-460's noise;
  `phase4-shifts.csv`), pairs of 3b, 7b and 7c, unshifted / shifts 1 to 4:
  Boston main 929 / 938 / 795 / 662 / 770 (mean 819), branch 541 / 799 / 826 / 691 / 753 (722);
  London City main 56 / 53 / 53 / 55 / 54 (54.2), branch 64 / 62 / 54 / 62 / 54 (59.2);
  Philadelphia main 7 / 13 / 17 / 16 / 14 (13.4), branch 20 / 13 / 21 / 15 / 15 (16.8);
  Zurich the same on both in every draw (119 / 108 / 116 / 103 / 122).
  Seed 1's Boston fall (929 to 541) is the low end: over five draws the mean falls 12%. In every
  draw no Boston pair has a car waiting at its line (main 158 to 340), and pairs of a car standing
  past its line rise (main 182 to 308, branch 296 to 610): with the line moved back, more cars pass
  it on a predicted exit and stand past it, in the other lane (phase 1's mechanism 2, the recheck
  not taken). Standing pairs mean 39 to 30. London City's rise is above main's range in three of
  five draws (both cars moving, n:94); Philadelphia's is within main's range.

Pictures (before | after): `docs/findings/2026-12-02-stop-lines/phase2-boston-logan-n541.png`,
`phase2-london-city-airport-n94.png`, `phase2-heathrow-n3947.png`.

## Leftovers (geometry sprint 2026-12-05, batch 3b, branch `task/471-447a`)

Built in `populateStops` (`network/stops.ts`), a second pass over every road outside a junction group:
- **Crossings** (PLAUSIBLE): a moved line keeps the waiting car off every crossing on its road, at both ends, not only the
  ones it was clear of at the end; strict first (body and gap), then the body alone.
- **The node behind**: the moved car also stands clear of other roads' lanes and movements at the road's start node
  and its group (`startFields`), as it is at the end.
- **One line per approach** (Group I, London City w02's split give-way line): the lanes of a road move back by one
  shared distance, the largest of their moves, so their marks stay one line parallel to the junction.
- **Plan stops and depots** (PLAUSIBLE): a plan stop or depot point past a moved line is set at the line
  (`network/transit.ts`); Heathrow sp:34897 stands at r:9605#0's line (19.32 m, not 22.82 m).
- **Sindelfingen r:1578#0** (PLAUSIBLE): with crossings at both ends counted it has no clear place and keeps its end. It
  draws no line, so the picture does not change.

Parked, with a finding:
- **Class 6** (marks on short inner links: Freiburg n:1787, n:14, n:1132, n:303; Sindelfingen n:910): unchanged. The
  marks are on the importer's 5 m median-crossing links (r:2252/2253, r:2200/2201, r:2230/2231) and the 5 m service
  link r:1135, which have no room for a line; Sindelfingen n:910 is r:137's lane-drop marks (TASK-440). The fix is
  the importer's grouping or the renderer, not the stop line.
- **York 33** (audit group D, with s24; batch 3d traced it to stop-line placement): unchanged; the rule does not
  reach it. Fewster Way r:1716#0 gives way at n:673, and its waiting car stands in Fishergate's r:3536#0, but r:3536
  ends at n:672, a separate node 1.2 m away in no junction group; the rule checks the lanes and movements of the end
  node and its group only, and finds the place clear. The fix is n:672 and n:673 read as one junction (grouping), or
  a rule that also checks other roads' lanes within a body's reach; neither is built here.
- **York 45** (parked first, in since the merge below): the fix (a crossing band on the road's local axis,
  `network/crossings.ts`) moves `crossingSpan`, which the strips importer reads, so it needs an archive rebuild; it was
  kept on `task/471-447a-york45` (commit `ae7df6ca`).

Merged 2026-12-05 with main `4fa981f3` (after batch 3d, PR 104): York 45 is in (merge `e7d862ae`), and the eight
archives whose fresh build no longer matched are rebuilt (`cc3c573e`; each equals a fresh build, Freiburg and
Philadelphia already did). Roadside strip ends at the moved bands move by up to 1.6 m: York 9, Heathrow 14, Zurich 16,
London City 5, Sindelfingen, Boston and Lübeck 2 each; Zurich pk:20272 gains one bay; Munich sp:10885 moves 2.5 cm;
Heathrow sp:34897 (`bus-stops.ts` places a stop at most 2 m before the line) moves 22.82 to 17.32 m. Airside on the
four days equals the `984ebfb8` references.

Places after the merge (the whole list, 753 places, main `4fa981f3` against the branch): 81 differ, 51 more than
before the merge. Better 15: crossings on bending approaches drawn as one straight band, and their lines parallel to
them (York 45 in two shots, York s35, Munich s13, s14, s26, s50, s52, r-n27, Philadelphia s12, s30, s36, s54, Boston s37, s59).
Neutral 36: lane-line dash phases and arrows that start from a moved band (Heathrow r-13, s11), strip ends and parked
cars (Heathrow r-42, Zurich s49), hatching phase (Lübeck s53), Boston s16's KEEP CLEAR box, and pixel shifts under
100 px. Worse: none. Pairs `y45-*.png` in `docs/findings/2026-12-05-471-447a/` (main left, branch right).

V217's M5 measured a band's step along the arm's axis; Freiburg n:347's band across r:351/r:352 is now one straight
line (stripes within 0 cm of it, 25 cm before) at 16.6 degrees to that axis, which read as a 1.29 m step. M5 now
counts a band across both directions whose stripes lie on one line as no step; n:94's one-road skewed band still
counts. n:347 is a mini-roundabout whose arm draws no stripes, so its shot does not change.

T53 (light traffic tier) fails on seed 1 after York 45: walkers' completed trips 1,814 against 1,944 without them,
a 6.7% cost where the test allows 6% (before York 45 1,892 / 1,903, main 1,899 / 1,933). Over demand seeds 1 to 5
York 45 raises completed trips without walkers from 1,902 to 1,943 (mean) and with them moves 1,909 to 1,894; the
mean walker cost is 2.5% (seeds 6.7, 3.1, 1.3, 1.6, -0.1%), before it -0.4% (0.6, -3.4, 1.7, 0.7, -1.4%). No
gridlock in any run. The threshold is left for the lead.

Results, shots, overlaps and traffic: with TASK-447 in `docs/tasks/TASK-447.md`.

## Recount (main `6bc7c51e`, `docs/findings/2026-12-01-car-overlaps/recount.md`)

Ten cities, 0.15, seed 1, 07:00 to 10:00, Heathrow one hour; main now has TASK-460 (a car follows the way ahead) and 470.

| Pairs, TASK-447 / now | Boston | Freiburg | Heathrow | London City | Lübeck | Munich | Philadelphia | Sindelfingen | York | Zurich | all |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 3b two roads alongside | 683 / 843 | 0 / 1 | 12 / 14 | 8 / 4 | 0 / 0 | 1 / 0 | 0 / 0 | 0 / 0 | 1 / 0 | 74 / 70 | 779 / 932 |
| 7b crossing, no pair, one node | 86 / 69 | 10 / 11 | 14 / 20 | 44 / 47 | 64 / 76 | 7 / 6 | 7 / 2 | 0 / 0 | 16 / 17 | 33 / 46 | 281 / 294 |
| 7c crossing, no pair, two nodes | 20 / 17 | 4 / 6 | 4 / 2 | 3 / 5 | 1 / 0 | 3 / 3 | 11 / 5 | 0 / 0 | 1 / 1 | 3 / 3 | 50 / 42 |

At first contact, over the three causes (1,268 pairs; the first draft's 1,110 in brackets):

| What the bodies do | pairs | where |
| --- | --- | --- |
| one waits at its line, the lane has room | 334 (178) | Boston n:541 310, Zurich n:43 17, Boston n:1903 7 |
| one stands past its waiting place, still on the lane | 310 (320) | Boston n:541 305, 5 at three other nodes |
| one stands in the queue behind | 185 (158) | Boston 169, Zurich 16 |
| one waits on a lane too short for body and gap | 85 (79) | Lübeck 57 (n:1594), London City 12 |
| both move faster than 1 m/s | 344 (360) | every city; B or C |
| other | 10 (15) | |

Standing pairs: 50, 49 in Boston (36 before). The split's thresholds are stated in the findings page; the first draft's scratch
script did not keep its own, so the two are close, not equal.

**What A is worth.** The sure part is 334 of 1,268 pairs (26%), 310 at one node, Boston n:541, a six-arm node whose setbacks are all
the 10 m cap. With the recheck of point 5 at most 644 (51%), 615 at n:541. Outside Boston and Zurich no pair has a car waiting at its
line. Against that, the rule moves the stop line on about 71 lanes in nine cities (point 7), and with it nearly every city's pin.

## Finding (read at `68405c0b`, cited lines checked at `6bc7c51e`)

1. **Where a car waits.** `populateStops` (`network/stops.ts:22-32`, called at `compile.ts:717`) sets `stopM` to the lane's end, or
   behind the crossing at a served signal. It looks at no other lane. An ungranted car stands `minGapM` (2 m) short of it
   (`engine.ts:1629`).
2. **Why the end is inside another lane.** A road end's setback is capped at 10 m (`junctions.ts:39`, `:791`); at an acute
   approach the blocks overlap beyond it (architecture 5.1).
3. **Why no zone helps.** A conflict zone starts at the movement's start or later (`conflicts.ts:47-71`) and only pairs whose
   centre lines cross, or that end in one lane, have one (`:90`).
4. **The second place to change.** A granted car whose exit has filled gives its grant back only when its front would pass the
   lane's end (`engine.ts:1614-1623`) and then stands where it is, 0 to 0.6 m short of the end at n:541. A line moved back alone
   leaves these cars there (the 310 pairs).
5. **Gaps measured from the wrong end.** `intersection.ts:712` takes `stopM` as the lane's length for the gap to a higher stream.
6. **How many lanes** (TASK-447's static probe, not re-run: a 4.5 by 1.8 m car at the waiting place against 1.8 m bands of the
   lanes and movements of other roads **at the node only**, not its group): 71 lanes move, 405 m of storage, 253 m of it at
   Heathrow; 45 at capped nodes, 7 at signals, 11 by more than 10 m. Grid and town: none. The rule below also covers the group
   (7c is partly "other node of the group"), so these are a lower bound until phase 1 re-measures with the group.
7. **What reads `stopM`, and moves with it.**
   - Import: `importers/osm/bus-stops.ts:251` places a bus stop at most at `stopM` less 2 m. A rebuild could move a stop on a
     moved lane, and `tests/city/bundled-cities.city.test.ts` fails on an archive that is not a fresh build: **archives may
     change** wherever a mapped stop lies within 2 m of a moved line. Phase 1 lists them.
   - Compile: `network/transit.ts:216` turns a plan stop past `stopM` into `transit_stop_off_lane`, and `:341` makes a depot point
     past it unusable; `network/level-crossings.ts:455` takes `min(stopM, span)`.
   - Simulation: `engine.ts` (waiting, keep-clear, grants: `:895`, `:1047`, `:1306`, `:1611`, `:1629`), `intersection.ts:297`,
     `:439`, `:513`, `:559`, `:712`, `merge.ts:18`, `signals.ts:312-401` (detection from `stopM`, `DETECT_M` 40 m, crossing red),
     `rail-crossings.ts:440`, `:455`, `bus.ts:120`, `:809`, `bus-yield.ts:157`, `:175`, `lane-change.ts:470`, `manoeuvre.ts:288`.
   - Drawing: stop and give-way lines and arrows (`render/marking-geometry.ts`, `road-paint.ts:123`, `lot-mouths.ts:190`), signal
     heads in 2D (`render/layers/signals.ts:44`) and 3D (`render3d/signals.ts:18-29`), the vehicle inspector
     (`ui/inspector/vehicle.tsx:13`).
   - Live edits: `editor/commands/transit.ts:361-367` and `ui/tools/transit-plan.ts:348-353` clamp a stop to `stopM`;
     `editor/patch.ts` compares polylines and nodes, not `stopM`, so a road drawn beside another moves lines on roads the patch
     does not call changed.
8. **Heathrow's ground vehicles** follow road lanes by their polylines (`sim/ground-vehicles.ts:993`, `:1034`, `:1214`) and do not
   read `stopM`; they meet cars where they merge onto a road lane. Whether a moved lane carries a service route is not known;
   phase 1 lists it.

## Goal

A car that waits at a junction, and has room to, stands outside every other lane and movement there. Cuts, lanes, movements,
conflict pairs and zones stay.

## Scope

In: `network/stops.ts` (the rule), `compile.ts` (its call), `network/types.ts` (a moved flag, additive), `sim/engine.ts` (the
recheck), `sim/intersection.ts` (the gap), the drawing files only if their test fails, `bench/car-overlaps.ts` (the split as
columns), `docs/architecture.md` 5.1 and 8, tests, pins, and the archives that phase 1 lists. Out: `junctions.ts`, `lanes.ts`,
`movements.ts`, `conflicts.ts`, signal programs, importer rules, `src/transit/`, parking, per-id curation, and the airside lead's
files (`sim/aircraft*`, `sim/ground-vehicles.ts`, `sim/flight-operations.ts`, `importers/osm/airport.ts`, `network/airside*`).

**The rule.** For each lane with movements, not on an inner road and not at a signal (decision 4): go back from today's `stopM` in
0.1 m steps until a car's body with its front at `stopM - minGapM` is clear of (a) the lanes and movements of other roads at the
node and its group and (b) the crossings and tracks on its own lane that were clear today. Within decisions 2 and 3; else today's
value and a place in the list.

## Phases

1. **Count, no change.** The split as columns in the bench; the lane probe as a test helper, with the group; the list of moved lanes
   with the mapped bus stops, depots, service routes and level crossings each touches; r:1912#1 and r:542#0 traced. *Gate:* the
   owner reads the list and decides whether to go on.
2. **The gap and the recheck.** Point 5: the rest of the lane. Point 4 by decision 5. *Gate:* each changed hash named.
3. **The rule.** Per city the lanes moved, metres and places lost, lanes left alone with the reason; pictures of n:541, Zurich n:43
   and n:50, London City n:94. *Gate:* the tests below, the light tiers, the route audit zero.
4. **Judgement.** Below, on ten cities; pins and archives moved once, each named; the airside references re-run (Heathrow peaks 1
   to 3, Zurich day 1) if a moved lane carries a service route.

## How it is judged

Road behaviour is conceptual (owner, 2026-11-30): whether a driver waits where its car is clear, not what the network gains. Delay,
completed trips and respawns are reported with no bar. The recount's settings; Boston, Zurich and London City also with four
shifted demand draws (TASK-460's noise).

1. On a moved lane, no contact in which a head that waits at its line is touched, counted by lane.
2. 3b, 7b and 7c per city before and after, with the split; a rise beyond the noise is traced.
3. Standing pairs (50) fall; none new.
4. The city tests stay strict: nothing lost, same seed same result, worst visit 1,800 s, 3 gridlocked trips.
5. Queue storage per moved lane: places before and after, share of time full, whether the junction behind is blocked longer.

## Tests that fail without it

- `tests/network/T471-stop-lines.test.ts`: "at a capped node of six arms every standing car is clear"; "mirrored for left-hand
  traffic, the same stops"; "a lane without room keeps its stop and is listed"; "no body on a crossing or a track"; guards: "a
  right-angled node keeps its stops", "grid and town compile as before".
- `tests/sim/T471-stop-lines.test.ts`: "cars pass a waiting head without touching it"; "a car whose exit fills after its grant
  stands at its line"; "the gap to a car behind a moved line is measured to the zone"; "a green lets a platoon over a moved line";
  "an edit that moves a line keeps every car, and a repeat has the same hash".
- `tests/render/T471-stop-lines.test.ts`: "stop lines are drawn where cars wait"; "no arrow or crossing under a moved line".
- `tests/city/T471-overlaps.city.test.ts`: "Boston n:541, the first hour: no waiting head is touched".

## Identical

Grid and town. Lane, movement, conflict and zone arrays and routes in every city. Not identical: nearly every city's state hash,
turn-on-red cases after phase 2, and the archives phase 1 lists.

## Risks

- **Jams.** n:541 is a jam (Boston's mean delay 507 s, 170 respawns in the recount); fewer cars through each other means less flow
  there. Reported, short of rule 4.
- **Two roads waiting for each other.** A head farther from its zone waits longer; the 180 s rule takes a starved one.
- **Crossings.** A zebra between a moved line and the lane's end is passed by granted cars only; level crossings take
  `min(stopM, span)` and must not leave a tail on tracks.
- **Lanes of one road end at different places**; a car past its neighbour's line cannot change into it (`lane-change.ts:470`).
- **Wrong geometry** (lanes 2 m apart, n:1927) is hidden by the rule; phase 1's list says where.

## Owner decisions

| Question | Recommended | Reason |
| --- | --- | --- |
| 1. Build it now | No: phase 1 only (count and list, nothing moves), then decide | The sure gain is 334 pairs, 310 at one node; the rule moves about 71 lanes and nearly every pin, and may move archives |
| 2. Design body | Car, 4.5 by 1.8 m, front at the waiting place | A 12 m body moves 405 lanes; the front at the line 3,572, nearly all by 0.9 m |
| 3. How far back | 14 m, one car left on the lane | Covers n:541 (10.9 m); 8 lanes of 17 to 32 m stay |
| 4. Signals | Signal lanes left out first, listed (7 lanes) | Detection, clearance and minimum green count from `stopM`; including them means amber and all-red must clear up to 14 m more. Lübeck n:1594 (a head at red under a green movement) stays until then |
| 5. The recheck at the line | On all lanes | A driver whose exit fills stops at its line whether or not the line moved; on moved lanes only would be a rule by geometry, not by driving. Most pins move with the rule anyway |
| 6. Lanes with no clear place, short lanes | Left as they are, listed | 85 pairs; the line would be on the road before, another rule |
| 7. The queue behind the head | Not here | 185 pairs; keep-clear (TASK-169) is the tool |
| 8. Lanes of one road | Each its own line | The farthest for all costs r:1912#0 another 9 m |
| 9. Default | On, no setting; one branch, reverted whole if refused | Where the line is, not a driver's choice |
| 10. Order | After the standing PRs, before B, C and a new pin round | All hashes move; one round |

## Out of scope, and where it would go

B (zones before the movement and past it: the 344 moving pairs), C (swept bodies), F (lot joins), G (manoeuvre paths), H (bays
reaching a driven strip), I (hard braking into groups): as in TASK-447's candidates.

Parallel with: nothing that moves car hashes.

## Changes from the first draft

- Evidence rewritten on a recount at `6bc7c51e` (after 460 and 470): 1,268 pairs, 334 at a waiting line (310 at n:541), not 178.
- The expected gain is stated against moving nearly every pin; recommended: phase 1 only, then decide (decision 1).
- The rule covers node and group; the lane probe covered the node only and is re-run with the group in phase 1.
- Every reader of `stopM` listed; archives may change through `bus-stops.ts:251`; plan stops and depots past a moved line are
  switched off at compile.
- Signals: left out first (decision 4).
- Heathrow's ground vehicles and the airside references named.
- The recheck on all lanes, not moved lanes only (decision 5).
- "The airside lead's files (TASK-450)" corrected: TASK-450 is the transit schema; the airside files are listed.
- Line references updated to `6bc7c51e`.
