# TASK-471 recount on today's main

2026-12-01, main `6bc7c51e` (TASK-460 and 470 merged since TASK-447's `f6228282`). `bench/car-overlaps.ts`, the same settings as
the README: 07:00 to 10:00 at 0.15, seed 1, mode choice on, no buses, driver options as on main; Heathrow 07:00 to 08:00. Four
processes at a time on an otherwise idle machine; Zurich took 1,232 s, Boston 693 s. One seed: Boston's 3b ran 556 to 932 on one
commit (TASK-460).

## The three causes A is for, pairs (TASK-447 / now)

| Cause | Boston | Freiburg | Heathrow 1 h | London City | Lübeck | Munich | Philadelphia | Sindelfingen | York | Zurich | all |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 3b two roads alongside | 683 / 843 | 0 / 1 | 12 / 14 | 8 / 4 | 0 / 0 | 1 / 0 | 0 / 0 | 0 / 0 | 1 / 0 | 74 / 70 | 779 / 932 |
| 7b crossing, no pair, one node | 86 / 69 | 10 / 11 | 14 / 20 | 44 / 47 | 64 / 76 | 7 / 6 | 7 / 2 | 0 / 0 | 16 / 17 | 33 / 46 | 281 / 294 |
| 7c crossing, no pair, two nodes | 20 / 17 | 4 / 6 | 4 / 2 | 3 / 5 | 1 / 0 | 3 / 3 | 11 / 5 | 0 / 0 | 1 / 1 | 3 / 3 | 50 / 42 |
| car-hours now | 901 | 100 | 260 | 200 | 222 | 174 | 345 | 12 | 106 | 420 | |

Boston n:541 has 808 of the 932 pairs of 3b (642 of 779 before). Standing pairs (both still a second or more) in the three causes:
50, 49 of them in Boston (36 before). Causes 1, 2 and 9 are 0 in every city (TASK-460).

## What the bodies do at first contact (3b, 7b and 7c together)

A car "waits" on a lane below 1 m/s. The rows are taken in this order for either car of the pair: at its waiting place (`stopM`
less the 2 m gap, within 0.3 m) on a lane with room for its body and gap; past that place, still on the lane; behind it in the
queue; on a lane too short for body and gap. Then both above 1 m/s; else other. The first draft's split came from a scratch script
whose exact thresholds were not kept, so its rows are close to these, not the same measure.

| | Boston | Freiburg | Heathrow | London City | Lübeck | Munich | Philadelphia | York | Zurich | all | TASK-447 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| waits at its line, room | 317 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 17 | 334 | 178 |
| stands past that place | 308 | 0 | 0 | 2 | 0 | 0 | 0 | 0 | 0 | 310 | 320 |
| in the queue behind | 169 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 16 | 185 | 158 |
| no room for body and gap | 4 | 0 | 0 | 12 | 57 | 0 | 5 | 1 | 6 | 85 | 79 |
| both move | 121 | 18 | 36 | 42 | 19 | 9 | 2 | 17 | 80 | 344 | 360 |
| other | 10 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 10 | 15 |

Where the first two rows are: Boston n:541 310 and 305, Zurich n:43 17, Boston n:1903 7, five more pairs at three nodes (the node at the waiting lane's end).
Sindelfingen has none. So the part a stop line reaches for sure is 334 of 1,268 pairs (26%), 310 of them at one node; with the
recheck of TASK-471's point 5 at most 644 (51%), 615 at n:541.
