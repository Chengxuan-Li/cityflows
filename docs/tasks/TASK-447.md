# TASK-447 — Car bodies that overlap: candidates A and C

Status: diagnosis on `origin/task/447-overlap-diagnosis` (`docs/findings/2026-12-01-car-overlaps/`, 2026-12-01).
A's first part is TASK-471 (merged 2026-12-02). Geometry sprint 2026-12-05 (batch 3b, owner's rules in the sprint
rules, no review): A at signals and C built on branch `task/471-447a`, results below, not merged.
Commits: A `2776f37c`; C `24e7f1a4`; C's renderer reading `417ede95` (take with C).

## Contract A: a stop line where a standing car is clear (signals)

- `populateStops` (`network/stops.ts`) treats the lanes of a served signal as TASK-471 treats the other lanes: where the
  design car (4.5 by 1.8 m, `minGapM` short of its line) waiting at the signal's line stands in another road's lane or
  movement at the node or its group, the line moves back from the signal's place in 0.1 m steps to the first clear place,
  at most 14 m, with 6.5 m left on the lane, off every crossing, clear of the start node; else it stays. The approach's
  lanes keep one line: each moves back by the largest move (`oneLine`), so a line set by the crossing stays parallel to it.
- Inner roads of a junction group keep their ends; their 5 m lanes have no room and are candidate B's.
- Reason: a vehicle standing at a stop line is clear of crossing traffic (RASt 06 and RiLSA place the stop line so;
  MUTCD 3B.16 places it where a stopped vehicle leaves the intersection clear; TSRGD diagrams 1001 and 1002.1).
- The cuts and the cap (`setbacks`) stay. `stopMoved` is set as for TASK-471.
- Test that fails without it: `tests/network/T471-stop-lines.test.ts`, "a signalised arm moves back from its signal stop".

## Contract C: a conflict where two bodies meet

- `populateConflicts` (`network/conflicts.ts`) also pairs two movements from different roads whose centre lines come
  nearer than a body's width (`BODY_M`, 1.8 m, the design car), though they neither cross nor share a target lane. The
  zone is where they come within 1.8 m. Two lanes of one road are left out: there one lane would wait for the other; their
  paths (`movements.ts`) should part instead, a later task.
- Reason: a conflict is where vehicle envelopes meet, not where centre lines meet.
- Signals: such a pair may share a green (`sharesGreen`, `signals.ts`, read by `signal-program.ts` and `compileSignal`);
  the grant rule orders the two cars at the zone, as for TASK-131's merges into an inner lane. RiLSA calls such streams
  conditionally compatible. Every stored and derived program stays as it is.
- Test that fails without it: `tests/network/T447-body-conflicts.test.ts`.

## Result A (branch `task/471-447a`, commit `2776f37c`)

A signal road's lanes start from the signal's line and move back as one line (`oneLine`): every lane by the
largest move, or, if one lane has no place there, none (Philadelphia r:1226 at n:642 drew a dog-leg when one lane of
five moved). 16 lanes on 6 approaches move 0.3 to 3.3 m: Heathrow r:4326 and r:10053 at n:4327, Munich r:728,
Philadelphia r:624 and r:781, Zurich r:3366 and r:3385. Amber, all-red and detection read `stopM` as before; the
programs are unchanged.

Left for B (signal lanes on short links with no clear place, 33): Freiburg r:1054#0, r:1055#0, r:1135#0, r:1337#0,
r:19#0, r:2111#0, r:2160#0, r:2161#0, r:2201#0, r:2248#0; Heathrow r:10581#0, r:3923#0, r:6893#0, r:8947#0,
r:9467#0; London City r:2562#0; Lübeck r:2323#0, r:2331#0; Philadelphia r:1233#0, r:1721#0, r:1841#0 to #3,
r:513#0, r:674#1; York r:1752#1, r:1907#0, r:2307#0, r:3283#1, r:3495#0, r:3496#0; Zurich r:5701#0. Inner roads of
junction groups (5 m lanes) keep their ends.

## Result C (same branch, commits `24e7f1a4` and `417ede95`)

Conflict pairs, main against branch: Boston 3,092 to 3,224 (+4.3%), Freiburg 1,203 to 1,399 (+16.3%), Heathrow
8,008 to 8,557 (+6.9%), London City 1,923 to 2,067 (+7.5%), Lübeck 1,769 to 1,924 (+8.8%), Munich 1,767 to 1,862
(+5.4%), Philadelphia 2,004 to 2,164 (+8.0%), Sindelfingen 1,554 to 1,653 (+6.4%), York 2,378 to 2,788 (+17.2%),
Zurich 5,906 to 6,258 (+6.0%); grid 553 to 562, town 12,347 to 12,759. Signals: no compile error, every phase the same.

Lanes side by side: two movements from lanes of one road whose bodies meet (112: Boston 5, Freiburg 18, Heathrow 24,
London City 8, Lübeck 12, Munich 9, Philadelphia 12, Sindelfingen 3, York 10, Zurich 11) are not paired; a conflict
there would hold one lane behind its neighbour. The paths should part (`movements.ts`), left for a later task.

Other readers of conflicts that change with it: 179 movements are no longer free continuations (`intersection.ts`);
keep-clear queue zones (`reservesCrossingSpace`) change in six cities; walkers' `leavesJunction` reads the new
pairs. The renderer read a conflict as a crossing (`innerCarriageway`, `noJunction` in `render/marking-geometry.ts`):
with C alone five Freiburg inner roads (r:775, r:288, r:663, r:816, r:1225, groups 20 and 24) lost the lane lines the
ground has (V217 M2 fails). A second commit, outside the package's area, makes both skip `bodiesOnly` pairs; the
lines are back and every render pin equals C's.

## Measures (branch on main `07797932`)

Places (`bench/geometry-shots.ts`, the whole places list of the ten cities, 754 shots, main against the branch): 30
change, none worse; every one is a moved line (TASK-471's leftovers or A) and the marks that end at it. C with its
renderer reading changes no shot. Better: London City w02 and s35 (one give-way line, was two offset pieces), r-43,
r-44, s11 and s31 (stray edge pieces at a moved line gone), Heathrow r-26 and s22 (a stray dot gone), Heathrow n:4327,
Philadelphia n:625 and n:672, Munich n:474, Zurich n:2978 (A: the signal line back where the waiting car is clear);
the rest the same (Boston B29, s30, s38: an edge and a centre line end at the moved line). The class-6 places and York
45 do not change. Pairs (before | after): `docs/findings/2026-12-05-471-447a/`.

Airside (`bench/airside-delay.ts --checks --vehicles`, London City d1, Zurich d1 `--daily 730`, Heathrow p1 `--from 6
--to 8`, Boston d1, at `24e7f1a4`): every output equals the `984ebfb8` references, wall time aside.

Car overlaps (`bench/car-overlaps.ts`, 0.15, seed 1, 07:00 to 10:00, Heathrow to 08:00; pairs at first contact; main
`07797932` against the branch at `24e7f1a4`, sim the same as `417ede95`):

| | Boston | Freiburg | Heathrow | London City | Lübeck | Munich | Philadelphia | Sindelfingen | York | Zurich | all |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 3a lanes beside each other | 63 / 47 | 11 / 8 | 1 / 0 | 0 / 0 | 8 / 7 | 23 / 26 | 6 / 1 | 0 / 0 | 2 / 3 | 1 / 1 | 115 / 93 |
| 3b two roads alongside | 664 / 548 | 1 / 3 | 8 / 9 | 8 / 12 | 0 / 1 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 1 | 76 / 64 | 757 / 638 |
| 7b crossing, no pair, one node | 80 / 16 | 7 / 1 | 13 / 9 | 38 / 59 | 60 / 61 | 8 / 3 | 9 / 4 | 0 / 0 | 24 / 0 | 32 / 14 | 271 / 167 |
| 7c crossing, no pair, two nodes | 23 / 21 | 6 / 0 | 3 / 2 | 3 / 0 | 0 / 2 | 5 / 3 | 7 / 0 | 0 / 0 | 1 / 0 | 11 / 3 | 59 / 31 |
| two cars on the road, a front on a movement | 524 / 425 | 18 / 6 | 20 / 18 | 42 / 58 | 69 / 67 | 32 / 29 | 26 / 11 | 0 / 0 | 27 / 3 | 118 / 77 | 876 / 694 |
| completed | 4,309 / 4,320 | 1,528 / 1,528 | 1,358 / 1,357 | 1,938 / 1,938 | 2,511 / 2,512 | 2,570 / 2,575 | 4,682 / 4,687 | 444 / 444 | 1,808 / 1,808 | 4,222 / 4,228 | |
| mean delay (s) | 645.2 / 554.9 | 59.8 / 61.2 | 121.5 / 123.8 | 120.0 / 119.4 | 120.3 / 120.5 | 95.2 / 98.0 | 154.7 / 149.3 | 17.1 / 17.1 | 85.2 / 85.6 | 138.6 / 133.5 | |
| respawns | 126 / 122 | 0 / 1 | 0 / 0 | 0 / 1 | 0 / 0 | 5 / 3 | 10 / 6 | 0 / 0 | 0 / 0 | 0 / 0 | |

C carries most of it: 7b, the bodies that met where no pair stood, falls by 38% (on the earlier base, `f3aa8567`: 300 /
283 / 285 / 162 for main, the leftovers, A (re-run in the four cities whose lines it moves) and C in turn). London City's 7b rises 38 to 59 in this one draw (both cars
moving; n:94's moved line, as TASK-471 phase 2 found).

Traffic (reported, not gated; `npm run day-run -- <out> --city <c> --seed 1-3 --from 7 --to 10 --jobs 2 --limit 60`,
main `07797932` against `24e7f1a4`; completed per seed, mean delay over the three seeds):

| | completed, main | completed, branch | mean delay (s) | gridlocked | drains |
| --- | --- | --- | --- | --- | --- |
| Boston | 4,309 / 4,287 / 4,329 | 4,320 / 4,295 / 4,312 | 545.7 to 477.3 | 0 to 0 | all, both |
| Freiburg | 1,528 / 1,508 / 1,522 | 1,528 / 1,505 / 1,522 | 59.6 to 60.8 | 0 to 0 | all, both |
| Heathrow | 4,200 / 4,217 / 4,228 | 4,200 / 4,216 / 4,228 | 134.0 to 153.5 | 0 to 0 | none, both |
| London City | 1,938 / 1,946 / 1,908 | 1,938 / 1,952 / 1,907 | 314.4 to 192.0 | 1 to 0 | 2 of 3 to all |
| Lübeck | 2,511 / 2,570 / 2,502 | 2,512 / 2,566 / 2,505 | 131.3 to 130.5 | 0 to 0 | all, both |
| Munich | 2,570 / 2,528 / 2,549 | 2,575 / 2,518 / 2,542 | 88.2 to 94.0 | 0 to 0 | all, both |
| Philadelphia | 4,682 / 4,578 / 4,670 | 4,687 / 4,592 / 4,681 | 155.3 to 159.1 | 0 to 0 | all, both |
| Sindelfingen | 444 / 444 / 445 | 444 / 444 / 445 | 17.1 to 17.1 | 0 to 0 | all, both |
| York | 1,808 / 1,810 / 1,791 | 1,808 / 1,811 / 1,787 | 82.9 to 82.8 | 0 to 0 | all, both |
| Zurich | 4,222 / 4,225 / 4,295 | 4,228 / 4,225 / 4,278 | 150.7 to 152.9 | 0 to 0 | seed 3, both |

Heathrow's rise is in every seed (131.6 / 135.9 / 134.4 to 145.6 / 158.2 / 156.7 s). Traced on seed 1 (`bench/day-jam.ts`, the
same run as the day run): it is C, not A (the leftovers and A give 131.7 s against main's 131.6). In group 113, n:3782
takes two three-lane inner roads (r:5600 from the signal n:3909, and r:7281) into three lanes, and two pairs of their
paths pass 0.08 and 0.71 m apart without crossing (r:5600#2>r:5602#2 with r:7281#2>r:3784#2, r:5600#0>r:3784#0 with
r:7281#1>r:3784#1). On main their cars drove through each other there (07:00 to 10:00: 16 pairs of cars, up to 2.9 m deep).
With C they share the green and take turns at the zone, so r:5600 empties more slowly. The queue backs up through
n:3906, r:5060 and n:387 to n:5054, with cars standing up to 2 minutes, no ring (no deadlock), no gridlock and no
respawn. Without body pairs at signalised nodes (a probe, not built) the morning is 134.2 s. The other 2.6 s are
partly the 30 movements at 22 plain nodes that stop being free continuations (n:9604's opposing paths 1.2 m apart;
probe 142.7 s). The defect is the paths at n:3782, which fold six lanes into three without room; the delay is the
cost of no longer driving through it. One spill-over: n:5601's lane under a movement (7b) has 10 pairs, not 3. London City's fall is seed 2's gridlock on main gone (565.2 to
212.2 s).
