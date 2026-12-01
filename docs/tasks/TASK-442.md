# TASK-442 — Munich's full-day jam: the calls, the lot and the standing car

Status: built 2026-11-30 (Claude subagent), for the lead's review. Diagnosis: TASK-435, `docs/findings/2026-11-30-munich-day/README.md`. The owner
approved all three; road behaviour is judged by whether it is conceptually right, and nothing was tuned.

**Rules.** (Architecture: signals, parking, gridlock recovery.)

1. A1. A car standing where a rail crossing holds it for a red line beyond the tracks (`holdRed`, speed below 0.1 m/s, at its hold)
   calls the phases that serve that movement, wherever it stands, and counts as TASK-222's mutual wait. A car still driving towards
   the hold does not: `holdRed` names it up to 300 m ahead. `DETECT_M` is unchanged. A live edit no longer lets the signals read
   the old city's holds.
2. B1. A departure does not start while a car still leaving its lot is bound for that lot (`canStartLot`). A car whose choice at
   departure is the lot it leaves waits in its bay, without a claim, while others leave (`waitsForLeaving`; the choice comes after
   `canStartLot`, so the release answers `wait`).
3. The standing car. `recoverGridlock`'s 180 s, fade and 3 respawns also take a car standing at its destination, not admitted, and a lot
   car in `drive_in`, `drive_out` or `exit` below 0.1 m/s. Timed manoeuvres (`park`, `leave`, `merge`), parked cars, buses and cars
   behind another on a lane never count; moving starts the time over. It releases its claim, reserved bay, motion, held lane and,
   for an admitted arrival, its count inside the place.

**Left out of rule 3.** A car behind another on a lane (not a head, as before); trips still queued at their origin (no car stands);
buses. The rail exemption is for driving cars only: one at its destination does not wait for the train. Two consequences: a car waiting
at a full place, or early at an event's gate, also leaves after 180 s (no longer: TASK-448); and a car in a lot queue counts by itself, so one behind a
long stand can leave before its head moves.

**Munich**, bundled, 0.15, mode choice on, 07:00 to 24:00 (`bench/day-jam.ts`), before and after:

| Seed | Completed | Respawns | Gridlocked | Driving / queued at 24:00 | Mean delay | Hash |
| ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | 5,018 → 5,135 | 198 → 4 | 11 → 0 | 56 / 64 → 0 / 0 | 125.2 → 81.5 s | 2909921703 → 3956370150 |
| 2 | 5,046 → 5,058 | 59 → 2 | 10 → 0 | 0 / 0 → 0 / 0 | 94.6 → 70.0 s | 3554902032 → 160621475 |
| 3 | 5,108 → 5,092 | 44 → 4 | 0 → 0 | 0 / 0 → 0 / 0 | 104.1 → 75.5 s | 173182046 → 314023310 |

Queued is origins and destinations. Seed 3 completes 16 trips fewer with nothing failed or left over: the mode choice, which reads
the streets' costs, presumably sends them another way (not traced). Of the 10 respawns after, 9 are rule 3 at `pk:2052`'s entries (`r:2104`, `r:2103`, the findings'
C: one entry cohort at a time, waits of 125 to 534 s in the peak) and 1 (seed 1, 07:54) is a
head on `r:1308` held 180 s by the walkers' crossing at `n:645` with the road beyond it empty: not this task's rules, not diagnosed. Pictures, seed 1 at
19:30: `munich-442-before-1930.png`, `munich-442-after-1930.png` beside the findings.

**Tests.** `tests/sim/T442-red-hold-call.test.ts`, `T442-same-lot-trip.test.ts`, `T442-standing-cars.test.ts`; each rule's fail
without it. `T30-gridlock` keeps its point with a blocker at a closed place that now leaves as well.
