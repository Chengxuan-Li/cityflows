# TASK-471 phase 1: where cars wait at their line, and what the rule and the recheck would remove

2026-12-02, main `96a35003` (its `src/` and `bench/` are those of the recount's `6bc7c51e`). Nothing under `src/` changed.
The rule, the gap of point 5 and the recheck of point 4 were built in a scratch copy, each behind a switch, and run with
`bench/car-overlaps.ts` at the recount's settings: 07:00 to 10:00 at 0.15, seed 1, mode choice on, no buses; Heathrow
07:00 to 08:00. The scratch code is `scratch.patch` (rule, gap, recheck, probe, split, pictures) and `trace.patch` (the
trace of n:541); the lane list is `lanes.csv`. The base runs reproduce the recount: 932 / 294 / 42 pairs, the split 334 /
310 / 184 / 85 / 344 / 11 (the recount's 185 / 10: one Zurich pair falls on the other side of the queue threshold).

## The variants

- **rule**: the contract's rule on every lane with movements, not on an inner road, not at a signal (decision 4): back from
  today's `stopM` in 0.1 m steps until a 4.5 by 1.8 m body, front 2 m short of the line, is clear of the 1.8 m bands of the
  lanes and movements of other roads at the node and its group, and of the walk crossings and level-crossing spans on its own
  lane that are clear today; at most 14 m back and a body left on the lane (decisions 2, 3, 6). Applied after compile, so the
  compile-time readers keep today's line; with point 5's gap (`intersection.ts:712` reads `lengthM`).
- **recheck**: point 4 by decision 5, on all lanes: a granted car whose exit is blocked (`blockedExit`) gives the grant back
  when its front would pass its waiting place (`stopM - minGapM`), not the lane's end, unless it is already past that place.
  Run with the gap, without the rule (**gap + recheck**), and with the rule (**rule + recheck**). **strict** (Boston only)
  adds: also give it back when the exit's tail leaves less than a body and gap now, not by prediction.

## Phase 1 table

Pairs of 3b, 7b and 7c together (first contact), and the split at first contact as in the recount.

| | Boston | Freiburg | Heathrow 1 h | London City | Lübeck | Munich | Philadelphia | Sindelfingen | York | Zurich | all |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **today**, pairs | 929 | 18 | 36 | 56 | 76 | 9 | 7 | 0 | 18 | 119 | 1,268 |
| waits at its line, room | 317 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 17 | 334 |
| stands past that place | 308 | 0 | 0 | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 310 |
| in the queue behind | 169 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 15 | 184 |
| no room for body and gap | 4 | 0 | 0 | 12 | 57 | 0 | 5 | 0 | 1 | 6 | 85 |
| standing pairs | 49 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 50 |
| **rule** (with the gap), pairs | 541 | 19 | 39 | 64 | 76 | 9 | 20 | 0 | 18 | 119 | 905 |
| at the line / past / queue / no room | 0 / 296 / 50 / 7 | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 10 | 0 / 0 / 0 / 57 | 0 | 0 / 0 / 0 / 14 | 0 | 0 / 0 / 0 / 1 | 17 / 0 / 15 / 6 | 17 / 296 / 65 / 95 |
| standing pairs | 23 | 0 | 0 | 0 | 0 | 0 | 6 | 0 | 0 | 0 | 29 |
| **gap + recheck**, pairs | 1,079 | 14 | 33 | 52 | 58 | 7 | 15 | 0 | 18 | 127 | 1,403 |
| at the line / past / queue | 438 / 145 / 295 | 0 | 0 | 0 / 1 / 1 | 0 | 0 / 0 / 1 | 0 | 0 | 2 / 0 / 0 | 13 / 0 / 9 | 453 / 146 / 306 |
| standing pairs | 146 | 0 | 0 | 0 | 0 | 0 | 6 | 0 | 0 | 0 | 152 |
| **rule + recheck**, pairs | 855 | 14 | 33 | 81 | 58 | 7 | 15 | 0 | 18 | 127 | 1,208 |
| at the line / past / queue | 3 / 470 / 152 | 0 | 0 | 0 / 1 / 1 | 0 | 0 / 0 / 1 | 0 | 0 | 2 / 0 / 0 | 13 / 0 / 9 | 18 / 471 / 163 |
| standing pairs | 74 | 0 | 0 | 0 | 0 | 0 | 6 | 0 | 0 | 0 | 80 |
| mean delay (s): today / rule / gap + recheck / rule + recheck | 507 / 517 / 962 / 1,107 | 60 / 60 / 62 / 62 | 121 / 121 / 122 / 123 | 116 / 116 / 252 / 356 | 122 / 122 / 175 / 175 | 93 / 93 / 98 / 98 | 153 / 149 / 150 / 150 | 17 / 17 / 17 / 17 | 86 / 86 / 90 / 90 | 140 / 140 / 250 / 250 | |
| respawns, same order | 170 / 155 / 360 / 435 | 0 / 0 / 0 / 0 | 0 / 1 / 0 / 1 | 7 / 4 / 29 / 65 | 0 / 0 / 2 / 2 | 4 / 4 / 3 / 3 | 8 / 10 / 2 / 2 | 0 | 0 | 3 / 3 / 21 / 21 | |
| lanes the rule moves (not signal) | 14 | 1 | 18 | 5 | 0 | 0 | 2 | 7 | 1 | 13 | 61 |
| metres of storage, places of 6.5 m | 54.1, 10 | 0.7, 0 | 72.8, 9 | 21.8, 3 | 0 | 0 | 1.3, 0 | 17.3, 1 | 2.6, 0 | 24.3, 2 | 194.9, 25 |
| signal lanes that would move (left out) | 0 | 0 | 2 | 0 | 0 | 1 | 3 | 0 | 0 | 2 | 8 |
| lanes left, with a touching place | 9 | 22 | 48 | 13 | 18 | 5 | 11 | 13 | 37 | 21 | 197 |

Strict (Boston, rule + recheck + the tail now): 783 pairs, 6 / 394 / 205 at the line / past / queue, 53 standing, delay
1,380 s, 669 respawns.

In Freiburg, Lübeck, Munich, Sindelfingen, York and Zurich the rule run is identical to today's in completed trips, delay,
respawns and every count (the state hash was not computed); gap + recheck and rule + recheck are identical to each other there.

At Boston n:541, the node of 745 of today's 1,268 pairs: today 310 at the line, 305 past, 130 in the queue; rule 0 / 288 / 0
(288 pairs left of 745); gap + recheck 433 / 145 / 165; rule + recheck 3 / 470 / 0.

## Mechanisms

1. **The waiting place is inside another lane** (the 334 and most of the 184). `populateStops` sets `stopM` to the lane's
   end off signals (`network/stops.ts:22-24`); an ungranted car stands `minGapM` short of it (`sim/engine.ts:1629`). Every
   setback at n:541 is the cap (`network/junctions.ts:39`, `:791`), and past the cap the two blocks run side by side:
   r:1912#1's body at its place touches r:542#0 and the oncoming r:543#0 (the rule moves it 11.2 m, 61.9 to 50.7 m); r:542#0's
   touches r:1912#1 and r:1912#1>r:1847#1 (2.8 m). The overlap is longer than a car, so the second car of r:1912#1's queue
   touches too (125 of the queue pairs). No zone covers it (`network/conflicts.ts:47-71`, `:90`). The rule removes all of these:
   310 at the line and 130 in the queue at n:541, and n:1903's 7 (0.6 m).
2. **A car granted on a predicted exit stands at the lane's end** (the 310). The trace of n:541 with rule + recheck
   (`trace.patch`, 07:00 to 08:00, 221 samples of cars standing past their place on r:1912#1 and r:542#0): 201 stand within
   0.7 m of the end, 182 of them ungranted, their grant given back by the lane-end check (`sim/engine.ts:1614-1623`; 156 with
   the exit still `exit-full` or `box`, 26 waiting to be granted again), 19 still granted behind the exit's tail
   (`:1637-1650`); 20 granted ones stand between the moved line and the end, 19 of them with the exit blocked by now. The grant
   was given with room on the exit by prediction (`sim/intersection.ts:571-620`, `exitRear(tail, horizon)` at `:427`), the car passed its
   line, and the exit, itself queued, did not move as predicted. A recheck at the line cannot reach a car already past it, so
   with the rule these cars are still in the other lane (288; 470 when the recheck's jam is added).
3. **The recheck holds cars that today roll through.** On its own (gap + recheck) it moves n:541's past cars to the line
   (305 to 145, 310 to 433 at the line, still inside the other lane, the line not moved) and raises standing pairs 50 to 152.
   It changes the runs of every city with an exit that fills: Lübeck's delay 122 to 175 s with no lane moved, London City 116
   to 252, Zurich 140 to 250, Boston 507 to 962. Why it costs that much was not traced; the likely reason is that `blockedExit`
   answers by prediction (`box` when the exit will not clear in time), so a car moving towards its line is stopped there
   instead of rolling up as the exit clears, and then waits to be granted again. Strict is worse (1,380 s).
4. **No room for body and gap** (85, decision 6): Lübeck n:1594 r:2331#0 (5 m, a signal lane, 52 pairs), London City n:48
   r:1545#0 and n:634 r:1544#0 (1.7 m), Zurich n:823 r:824#0 (5.7 m). The rule leaves them; the line would be on the road before.
5. **Zurich n:43** (the 17 "at its line"): r:6189#0 is 7.6 m long; a body fits (6.5 m) but no clear place within the 1.1 m
   left, so the rule leaves it. The recount's "the rule's sure part" counted these; it cannot reach them.
6. **Both move** (344 today, 419 with the rule: Boston 121 to 177) is B or C; the rise is where n:541's flow changed.

## The lanes

`lanes.csv` lists the 266 lanes whose body today touches another road's lane or movement at the node or its group: 69 move
(61, plus 8 at signals that decision 4 leaves), 177 are shorter than body and gap, 9 too short for a clear place within reach,
11 need more than 14 m (Heathrow n:5525 four lanes, n:3041, n:6542, n:2294, n:3619, n:5501; London City n:853; Sindelfingen
n:1157). Against the node alone, the group adds 17 left lanes, one more move at Heathrow and one fewer at Freiburg; TASK-447's
node-only probe (71 lanes, 405 m) had no 14 m cap. Grid and town: none.

- **Largest moves**: Heathrow r:3963#0 12.7 m (7 to 5 places), Boston r:1912#1 11.2 m (9 to 7), Boston r:2456#0 10.9 m,
  Heathrow r:4801#0 10.2 m (a ramp). Lanes of one road: r:1912#0 moves 2.2 m, r:1912#1 11.2 m (decision 8: 9 m apart).
- **Signal lanes that would move**: Heathrow r:10053#3 3.0 m, r:4326#0 2.4; Munich r:728#0 2.2; Philadelphia r:1226#4 1.9,
  r:624#0 3.3, r:781#0 3.0 (a ramp); Zurich r:3366#0 0.7, r:3385#0 0.3 (a ramp).
- **Bus stops**: four mapped stops lie on moved lanes (Boston r:1912#1, r:2630#1; London City r:93#0; York r:2012#0), all
  before the new line less 2 m, so `importers/osm/bus-stops.ts:251` places none differently and no archive changes through it.
  No depot and no plan stop lies past a new line (`network/transit.ts:216`, `:341`); no level crossing is on a moved lane
  (`network/level-crossings.ts:455`); no parking connector lies past a new waiting place (`sim/manoeuvre.ts:288`).
- **Service routes**: 8 moved lanes carry airside ground vehicles (`serviceNetwork`): Boston r:2456#0, r:2458#0; Heathrow
  r:10525#0; Zurich r:2756#0, r:2763#0, r:3460#0, r:3920#0, r:4490#0. Phase 4's airside references apply.
- **Control**: of the 61, 55 end at uncontrolled nodes, 4 at yield, 2 at stop.

## How each reader of `stopM` would change

Only on the 61 moved lanes, signal lanes left out:

- **Moves back with the line, nothing else**: waiting, request and decision distances (`sim/engine.ts:895`, `:1047`,
  `:1306`, `:1350`, `:1629`, `:1941`), keep-clear's "at its line" (`:1126`), the vehicle inspector
  (`ui/inspector/vehicle.tsx:13`), stop and give-way lines and arrows (`render/marking-geometry.ts`, `road-paint.ts:123`,
  `lot-mouths.ts:190`).
- **Changes behaviour**: `sim/merge.ts:18` decides 10.2 m and 2.0 m earlier on two ramp lanes (Heathrow r:4801#0, r:5645#0);
  `sim/lane-change.ts:470` keeps a standing car past its neighbour's moved line from changing into it (n:541: 9 m between
  r:1912#0 and #1); `sim/bus-yield.ts:157-175` measures to the moved line.
- **Unchanged here**: `sim/intersection.ts:297` and `sim/signals.ts:312-401` and both signal-head drawings (signal lanes are
  left out); `sim/intersection.ts:513`, `:559` and `sim/rail-crossings.ts:440`, `:455` (no rail span on a moved lane);
  `sim/bus.ts:120`, `:809` and the compile-time readers (nothing past a new line); `sim/intersection.ts:712` once point 5
  reads `lengthM`.
- **Live edits**: the probe reads other roads' geometry, so an edit that adds or moves a road can move a line on a road the
  patch does not call changed (`editor/patch.ts` compares polylines and nodes); `editor/commands/transit.ts:361-367` and
  `ui/tools/transit-plan.ts:348-353` clamp a dragged stop to the new line.

## Pictures

Red: the body at today's waiting place; green: at the rule's; orange: the other roads' lanes and movements it touches.

![Boston n:541](boston-logan-n541.png) ![Zurich n:43](zurich-airport-n43.png) ![Lübeck n:1594](luebeck-n1594.png)

Boston n:541: three lanes move (r:1912#1 by 11.2 m), r:3479#0 keeps a touching place. Zurich n:43: r:6189#0, 7.6 m, no
clear place. Lübeck n:1594: r:2331#0, 5 m, at a signal, the body reaches back onto the road before.

## Recommendation

**Build a narrower phase 2 and 3: the rule with point 5's gap, without the recheck.** The rule alone takes 1,268 pairs to 905
(29%), every pair of a car waiting at a moved line (334 to 17, the 17 at Zurich n:43 it cannot reach) and the queue behind
it (184 to 65), and standing pairs 50 to 29, for 61 lanes, 195 m and 25 places in eight cities; its runs are identical to
today's in six cities and within one seed's noise in the other four (Boston's delay 507 to 517 s, respawns 170 to 155;
Philadelphia 7 to 20 pairs, a rise to trace with the shifted draws). The recheck as decision 5 has it should not be built:
it does not reach the cars that stand past their line (they were granted on a predicted exit and are past the line when it
fills), it moves Lübeck, London City and Zurich with no lane moved, and it doubles Boston's delay. n:541's remaining 288
pairs need a driver who passes the line only with room on the exit it can count on (keep-clear, TASK-169, or a promise of
exit space), a contract of its own.

## Uncertainty

One seed: Boston's 3b ran 556 to 932 on one commit (TASK-460), so the differences outside n:541 (Philadelphia, London City,
Heathrow, Boston's "both move") are not separated from noise; the shifted draws of "How it is judged" are not run. The rule
was applied after compile, so a built rule would also move what compile reads (none found on the moved lanes). The recheck's
cost was measured, not traced. Places are `stopM` / 6.5 m, not the queue storage of judgement 5. State hashes not computed.
