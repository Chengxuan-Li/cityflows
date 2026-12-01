# TASK-443 — Driver options: braking for a stop sign's and a signal's line

Status: built 2026-11-30 (Claude subagent), for the lead's review. The owner approved both as simulation settings, on by default,
without an interface switch. Analysis: TASK-433, `docs/findings/2026-11-30-stops/README.md` on `task/433-stops`. Judged by what
drivers do; nothing was tuned and no other parameter changed.

**Settings.** `SimParams.driver` (architecture section 8). Each option off is the simulation before this task to the bit.

- `stopLineBraking` (A): the head at a stop sign brakes at `bMps2` to the stand it waits at and follows only the car ahead past the line,
  without the headway IDM keeps to a standing leader.
- `signalLineBraking` (B): a car whose signal does not let it enter (red, or an amber it can stop for) also brakes for the line behind a
  leader still short of it. It saw only the nearer of the two, sped up through the amber and stood in one step at red.

The settings do not enter the state hash: an off run has main's hash.

**Bars.** T21, T22, conservation, determinism and live edits pass; Munich at 0.15 has no contacting-zone overlap at any morning step; every
capacity row has 0 overlaps and the same hash on a repeat; no gridlocked trip and no stalled head in any bundled city.

**Bundled mornings**, seed 1, 0.15, mode choice on, off and on (single seeds: London City's and Boston's are known to be noisy):

| City | Completed | Mean delay (s) | Respawns | Worst visit (s) |
| --- | --- | --- | --- | --- |
| Munich | 2,567 / 2,580 | 100.3 / 89.3 | 4 / 1 | 263 / 235 |
| Sindelfingen | 444 / 444 | 17.1 / 17.1 (same hash) | 0 / 0 | 90 / 90 |
| Philadelphia | 4,685 / 4,704 | 155.6 / 149.1 | 12 / 2 | 567 / 331 |
| Lübeck | 2,506 / 2,507 | 128.6 / 125.6 | 0 / 0 | 111 / 179 |
| York | 1,806 / 1,806 | 87.7 / 87.4 | 0 / 0 | 142 / 142 |
| Freiburg | 1,528 / 1,528 | 60.3 / 60.3 | 0 / 0 | 144 / 143 |
| London City | 1,936 / 1,933 | 238.3 / 371.6 | 50 / 90 | 644 / 939 |
| Boston | 4,344 / 4,336 | 476.6 / 599.3 | 155 / 172 | 848 / 1,425 |
| Zurich | 4,217 / 4,222 | 144.8 / 139.3 | 9 / 2 | 383 / 317 |

London City and Boston stay within the owner's limits of 2026-11-30 (1,800 s, 3 gridlocked), not within the earlier 900 s.
The town's first two hours: 3,586 / 3,588 completed, 57.0 / 62.5 s (B alone; it has no stop sign).

**Capacity check**, cars an hour, off and on (`*` invalid: doubling the feed moved it 2% or more):

| Case | 0 | 200 | 400 | 600 | 800 | 1,000 |
| --- | --- | --- | --- | --- | --- | --- |
| G1s | 445 / 563 | 392 / 476 | 332 / 395 | 285 / 331* | 230 / 256 | 170* / 182 |
| G2s | 445 / 563 | 396 / 490 | 351 / 417 | 305* / 349* | 257 / 294 | 218 / 244 |
| G3s | 445 / 563 | 397 / 490 | 352 / 417 | 304 / 349* | 259 / 295* | 217* / 242* |

S1 and S2: saturation 1,635 / 1,642, cars a cycle 12.35 / 12.00, greens with a car past its stopping point 19.2 / 0. M1 (starved, queue
emptied, 47 respawns) and R1 (0: 1,358; from 200 on starved) have the same flows, statuses and respawns.

**Tests.** T05 "a stop-sign queue moves up and stops without creeping" and T26 "a queue that meets amber brakes for its stop line behind
its leader" fail without A and B (8.1 s against under 7 s; a stop from 9.4 m/s in a step). `tests/sim/T443-driver-options.test.ts`: off equals main
(`01a49dda`) on the grid, the town and a grid with stop signs.

**Pins moved** (443: A/B on by default): `tests/city/freiburg.city.test.ts` (morning hash), `tests/traffic/bundled-airport-load.test.ts`
(Boston's and Heathrow's first minute). No unit pin moved, T46 included. `tests/city/bundled-cities.city.test.ts` has the owner's city limits, as on
`task/442-land-431-432`.

**Not run.** Full demand, the other Munich mornings, the full e2e, the gate tool, other seeds.
