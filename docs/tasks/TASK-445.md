# TASK-445 — Driver option: a waiting head keeps its claim

Status: built 2026-12-01 (Claude subagent), for the lead's review. TASK-434's candidate C (`docs/findings/2026-11-30-starvation/README.md` on
`task/434-starvation`) as a simulation setting, off by default (owner, 2026-11-30): drivers who wait in turn are not what the simulation assumes.

**Setting.** `SimParams.driver.waitingHeadKeepsClaim: false` (architecture section 8), without an interface control. In `intersection.ts` only, at
junctions without a signal, outside groups and not for a head whose movement is a merge:

1. A car does not go before one that outranks it and was refused in this step or the last for its stream: for its cars, or for the exit lane both want.
2. In a jam the streams take turns: a standing car lets in a head, waiting for the same exit, that its stream has already gone before.

The rule is the candidate's (`f857cc13`) unchanged, with no parameter. What it remembers (a car's last refusal, whether it was passed) is not in
the hash, and a live edit resets it, like the head histories. A car keeps "passed" until it takes a movement, through a respawn too: it can
then skip the rule once, at its next junction.

**Off is the branch point** (`62c41234`, TASK-444) to the bit. Equal hashes: the grid, the town and the grid with stop signs to 08:00, R1@0, R1@400,
R2@400, R3, J1, J2, G4@400 and G1s@400 (300 + 300 s); the mornings of Munich, Freiburg, London City and Boston have TASK-444's numbers. Pinned in
`tests/sim/T443-driver-options.test.ts` and `tests/sim/priority-heads.test.ts`.

**On.** `priority-heads` (the candidate's four tests, now also without overlap and with a repeat) passes; the live edit test keeps every trip of the
town, with no respawn, and repeats its hash. All of `tests/sim` passes with the default switched on, except the pins of the two off cases
that it moves (grid, town), T01, T02, T19, T21, T22 and T30 included.

**Overlaps, on.** Bodies with the rear on the driven path, 0.1 m less a side, all pairs, every 0.1 s step of 600 + 1,800 s, seeds 1 to 5: R3 0, R1@400 0,
R1@1000 0, J1 0, with no respawn or failure. The measure finds 4 pairs in R3 (seeds 3 and 4) with TASK-444's rule disabled. Every capacity row
has 0 overlaps and the same hash on a repeat. In the four mornings no conflict zone holds two cars, on or off. Bodies that touch at a
junction, at least one of the two on a movement (pairs, off / on): Munich 32 / 36, Freiburg 19 / 17, London City 45 / 64, Boston 524 / 562. `main` has them
(Boston n:541 411 / 448, Munich n:650 24 / 26). Those at a junction where the rule acts and only with the option on: London City n:634 (a lane of 1.7 m,
2 pairs), Boston n:524 (two opposite left turns that are not a conflict, 2 pairs), n:1814 (a diverge from neighbour lanes, 7 pairs). The rule
only refuses, so I take the changed arrivals to be the cause; none was traced.

**Capacity check**, seeds 1 to 5, 600 + 1,800 s, option off / on, cars an hour (`bench/capacity/jam.ts` is TASK-434's; `--waiting-head` turns it on).
Starved means a respawn (count over five seeds).

| Row | Off | On |
| --- | --- | --- |
| R1@0 | 1,358 | 1,358 |
| R1@200, 400, 600, 800, 1,000 | starved (77, 79, 80, 82, 78 respawns), circulating 28 to 46 | 1,113, 838, 595, 579, 579 valid, circulating 194, 396, 569, 579, 580; 0 respawns |
| R3 | starved, 279 respawns, least arm 54 | 2,219 over the four arms, least arm 517, 0 respawns (invalid: doubling the feed moves it -4.3%) |
| G4@0, 400 | 1,715, 921 | 1,715, 920 |
| G4@200, 600, 800, 1,000 | starved (1, 2, 4, 5 respawns) | 1,237, 710, 529, 378 valid; 0 respawns |
| J1 | starved, 45 respawns; major 594, minor 66 | 660 valid; major 600, minor 60; 0 respawns |
| J2 | starved, 45 respawns; major 598, minor 62 | 660 valid; major 600, minor 60; 0 respawns |
| G1@0 to 1,000 | 1,715, 1,244, 924, 716, 537, 382 | 1,715, 1,242, 923, 713, 530, 380 (800 and 1,000 invalid: doubling the feed moves them 2.8% and -2.3%) |

**Mornings**, 0.15, seed 1, mode choice on, off / on (one seed; London City and Boston are noisy). No gridlocked trip, stalled head or
unroutable trip in any.

| City | Completed | Mean delay (s) | Respawns | Worst visit (s) |
| --- | --- | --- | --- | --- |
| Munich | 2,573 / 2,575 | 98.2 / 98.0 | 2 / 2 | 302 / 373 |
| Freiburg | 1,528 / 1,528 | 60.8 / 60.7 | 0 / 0 | 144 / 144 |
| London City | 1,938 / 1,936 | 118.4 / 244.9 | 5 / 21 | 268 / 608 |
| Boston | 4,354 / 4,328 | 421.7 / 600.7 | 121 / 118 | 1,057 / 1,167 |

**Checks**, option off, after main `e6dccfed` (TASK-454) was merged, no pin moved: `npm run check`, `test:city` (355 passed, 1 skipped), `test:traffic:light`
(5 passed, 1 expected fail). Everything above was measured before that merge.

**Not run.** Other seeds of the cities, Heathrow and the other cities with the option on, full demand, the full e2e, the gate tool.
