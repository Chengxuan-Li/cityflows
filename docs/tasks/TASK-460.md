# TASK-460 — A car follows the way ahead

Status: built 2026-12-01 (Claude subagent), for the lead's review. TASK-447's candidates D and E (`docs/findings/2026-12-01-car-overlaps/`): its causes 1, 2, 9, the
spawns of 4 and of 5. A to C and F to I are not in scope. Branch `task/460-follow-ahead`. No parameter, no id.

**D, following** (`leaderOf`, `engine.ts`; architecture section 8, step 3). A car looked at its own lane or movement and the lane after it.

- The way goes on, along the planned route, past lanes after the next junction until the longest body (12 m) and the minimum gap are covered from the first lane's start.
- At a lane's end the leader is the nearest rear: of the cars on the movements out of it (as before) and of those farther on whose rear is still on the lane. Before, a
  car on another branch hid a nearer one on the lane the own movement ends in.
- A car that arrives on its lane sees a tail that is still on that lane with its front past the end.
- `tailInMouth` and `hasSpawnGap` find such a tail too, and the bodies in the mouth are drawn on the lanes driven, not cut off at a short one. The panel's leader is the same code.
- Whose tail it is: the movements a car came by, as far back as its body reaches (`earlier`, beside `exitedFrom`); a live edit carries them.

**E** (own commit). `hasSpawnGap` counts a car changing lanes on the lane it leaves until its body is across (`laneChangeDurationS`). Not for followers.

**Tests.** `tests/sim/follow-ahead.test.ts`: all nine fail on main, and the edit case fails without carrying `earlier`.

**Overlaps**, `bench/car-overlaps.ts`, 0.15, seed 1, pairs, main `f70f08dd` / D / D and E (Zurich: D alone not run). Causes 1, 2 and 9, and the spawns of 5, are gone in every
city. Of 4 the one traced spawn is gone; what is left is lot joins (F) and one spawn in Lübeck (n:1794) whose body reaches back into the junction, which D does not look at.

| Cause | Boston | Freiburg | Heathrow 1 h | London City | Lübeck | Munich | Philadelphia | Sindelfingen | York | Zurich |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 0/0/0 | 0/0/0 | 0/0/0 | 0/0/0 | 0/0/0 | 0/0/0 | 0/0/0 | 0/0/0 | 1/0/0 | 0/-/0 |
| 2 | 4/0/0 | 0/0/0 | 1/0/0 | 2/0/0 | 2/0/0 | 0/0/0 | 0/0/0 | 0/0/0 | 1/0/0 | 0/-/0 |
| 3a | 31/43/42 | 8/9/9 | 2/1/1 | 0/0/0 | 8/13/13 | 26/25/32 | 4/3/4 | 0/0/0 | 3/1/1 | 1/-/1 |
| 3b | 683/821/843 | 0/1/1 | 12/17/14 | 8/4/4 | 0/0/0 | 1/0/0 | 0/2/0 | 0/0/0 | 1/0/0 | 74/-/68 |
| 4 | 0/1/1 | 0/0/0 | 0/0/0 | 2/1/1 | 8/11/11 | 0/0/0 | 0/0/1 | 0/0/0 | 0/0/0 | 0/-/0 |
| 5 | 4/8/3 | 0/0/0 | 2/1/0 | 0/0/0 | 0/0/0 | 5/3/4 | 7/7/3 | 0/0/0 | 0/0/0 | 1/-/1 |
| 6 | 0/0/0 | 0/0/0 | 0/0/0 | 0/0/0 | 0/0/0 | 0/0/0 | 1/0/0 | 0/0/0 | 0/0/0 | 0/-/0 |
| 7a | 0/0/0 | 0/0/0 | 0/0/0 | 1/0/0 | 0/0/0 | 0/0/0 | 0/0/0 | 0/0/0 | 0/0/0 | 0/-/0 |
| 7b | 86/66/69 | 10/11/11 | 14/20/20 | 44/47/47 | 64/76/76 | 7/8/6 | 7/10/8 | 0/0/0 | 16/17/17 | 33/-/37 |
| 7c | 20/18/17 | 4/6/6 | 4/3/2 | 3/5/5 | 1/0/0 | 3/2/4 | 11/10/2 | 0/0/0 | 1/1/1 | 3/-/8 |
| 8a | 2/2/2 | 596/598/598 | 185/185/185 | 545/549/549 | 316/319/319 | 307/328/307 | 0/0/0 | 0/0/0 | 125/125/125 | 665/-/665 |
| 8b | 1,027/1,031/1,036 | 216/216/216 | 414/409/414 | 535/537/537 | 719/721/721 | 657/660/657 | 794/795/796 | 7/7/7 | 648/648/648 | 1,433/-/1,416 |
| 8c | 10/15/17 | 0/0/0 | 11/9/14 | 2/3/3 | 9/6/6 | 42/38/53 | 3/3/1 | 0/0/0 | 6/6/6 | 28/-/25 |
| 9 | 0/0/0 | 3/0/0 | 1/0/0 | 0/0/0 | 0/0/0 | 0/0/0 | 1/0/0 | 0/0/0 | 1/0/0 | 0/-/0 |
| 10 | 458/482/478 | 3/4/4 | 41/40/39 | 190/189/189 | 7/5/5 | 6/4/4 | 10/12/10 | 1/1/1 | 6/7/7 | 202/-/187 |

**The rises** are at the places TASK-447 names: a car that waits inside another lane or movement touches each car that passes (3a, 3b, 7b, 7c, 8c, lot joins), so the
count is how many pass while it waits. The noise was measured on main and on D and E with the first 300 trips of the morning leaving 1 s or more later:

- Boston, five runs each. 3b on main 556, 658, 683, 723, 932 (mean 710), here 547, 601, 703, 843, 848 (708). 3a 27 to 59 and 34 to 42. 7b 63 to 86 and 69 to 91. 8c 9 to 12
  (mean 10.6) and 8 to 17 (13.4): more cars wait beside entries in the jam; not traced.
- Lübeck, four each. 7b 48, 51, 64, 65 and 42, 61, 76, 76 (n:1594 27 to 44 and 24 to 58); 3a 5 to 9 and 2 to 13; 4 7 to 8 and 6 to 11 (n:127: one car at its lot's exit, 0.5 m in
  the lane, and each car that passes).
- Main with the shift, one run: Munich 3a 26, 8a 321, 8c 41; London City 7b 52, 3b 4; Freiburg 7b 11, 3a 10, 7c 3; Philadelphia 7b 5, 7c 4; York 7b 14.
- Not bounded by such a run: Munich 8c 53 (n:775, n:2109: cars waiting to enter a lot, D alone 38), Freiburg 7c 6 (n:1780, n:17, n:292), Heathrow 7b 20 and 8c 14, Zurich 7b 37 and 7c 8. D and E
  hold cars back there as elsewhere; none was traced.

**Waiting.** Cars standing behind a tail past a short lane in Boston: 296 s in all, at n:1814, where they stood inside each other before. A car held heads its lane or movement, so
the 180 s rule takes it.

**Cities**, main / D and E. No stalled head, no failed trip but parking (York 25 / 25, Heathrow 16 / 16, Zurich 11 / 11); gridlocked 0 everywhere in these runs.

| City | Completed | Mean delay (s) | Respawns | Worst visit (s) |
| --- | --- | --- | --- | --- |
| Boston | 4,354 / 4,345 | 421.7 / 507.4 | 121 / 170 | 1,057 / 1,310 |
| Freiburg | 1,528 / 1,527 | 60.8 / 60.3 | 0 / 0 | 144 / 143 |
| Heathrow 1 h | 1,357 / 1,357 | 120.4 / 121.3 | 0 / 0 | 44 / 53 |
| London City | 1,938 / 1,938 | 118.4 / 116.2 | 5 / 7 | 268 / 391 |
| Lübeck | 2,503 / 2,511 | 127.8 / 122.4 | 1 / 0 | 179 / 83 |
| Munich | 2,573 / 2,571 | 98.2 / 106.2 | 2 / 4 | 302 / 445 |
| Philadelphia | 4,685 / 4,688 | 154.7 / 152.3 | 13 / 11 | 445 / 396 |
| Sindelfingen | 444 / 444 | 17.1 / 17.1 | 0 / 0 | 90 / 90 |
| York | 1,805 / 1,806 | 88.6 / 85.7 | 0 / 0 | 109 / 98 |
| Zurich | 4,219 / 4,223 | 140.8 / 134.4 | 2 / 2 | 302 / 327 |

Boston's five runs, main / here: mean delay 459 (422 to 511) / 536 (468 to 646) s; respawns 141 (121 to 169) / 188 (156 to 236); worst visit 851 to 1,662 / 909 to 1,462 s; gridlocked 0 in
all / 1 in two of five (limit 3). Its jam is probably longer with D, for what reason I did not find; the respawns are on the same roads.

**Pins moved.** Attributed with each part switched off in turn; with all of them off every test below passes as on main.

- `tests/sim/priority-heads.test.ts`, R1@400 and R3: the way past short ring lanes.
- `tests/sim/T443-driver-options.test.ts` (town, both) and T67 (three hashes): arriving cars, and E.
- `tests/traffic/bundled-airport-load.test.ts`, the first minute of the four airports (loaded states, graphs, boards the same): the way past short lanes; in London City, Zurich and Heathrow also D's spawn gap or E.
- `tests/city/freiburg.city.test.ts`, the morning: D (E leaves it).

**Run** on main `2b62e8b4` merged: `npm run check`, `test:traffic:light`, `test:city` (the eight bundled mornings and Freiburg's within their limits) and the airport load
test. After it main brought only bench, tests and docs.

**Not run.** The gate tool, e2e, other seeds than the shifts, full demand, the overlap count on main after TASK-437 (13 stop lines in Munich and Philadelphia).
