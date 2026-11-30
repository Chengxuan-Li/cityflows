# Munich's full-day jam (TASK-435, diagnosis only)

2026-11-30, `dc52024e`, Node 24.21.0. Bundled Munich, `defaultScenario('grid5x5', seed)`, 0.15 persons per resident, mode
choice on, 07:00 to 24:00, as `probeMorning`. Nothing under `src/` or `fixtures/` changed and no rule was built. Probes:
`bench/day-jam.ts` (run and wait-for graph), `bench/day-jam-map.ts` (pictures). A day takes 3 to 5 minutes.

**The jam is not a ring of junctions. Two places each hold one car for ever, and everything else queues behind them.**
Neither is started by volume. The first needs one car on an empty network, the second two trips at one parking lot.

![Munich, 19:30](munich-seed1-1930.png)

## Reproduced

| Seed | Completed | Respawns | Gridlocked | Driving / queued at 24:00 | Mean delay | Hash |
| ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | 5,018 | 198 | 11 | 56 / 63 | 125.2 s | 2909921703 |
| 2 | 5,046 | 59 | 10 | 0 / 0 | 94.6 s | 3554902032 |
| 3 | 5,108 | 44 | 0 | 0 / 0 | 104.1 s | 173182046 |

Seed 1 is the direction document's finding exactly (unfinished: 5,150 released less 5,018, 11 and 1 no parking = 120).
At 10:00 every seed has no car driving and no car queued, so the jam does not depend on the morning; no shorter day was run.

## Timeline (first stall, then first respawn)

| Seed | Root A, `r:978`, Landsberger Straße | Root B, `pk:2048`, Gollierstraße |
| ---: | --- | --- |
| 1 | 13:55:44, 14:01 (2 cars driving in the city) | 16:35:21 for ever; respawns from 16:47 |
| 2 | 09:14:30, 09:19; then 13:27:42, 13:31 | none |
| 3 | 14:06:20, 14:13 | none |

Of seed 1's 209 respawn events (198 respawns, 11 failures): root A 54 (`r:978`, `r:1308`), root B 155 (`r:26`, `r:319`, and
`r:870`, `r:627` further back). Seeds 2 and 3 (69 and 44 events): all root A but one, see C. Later demand does not move the place:
it lengthens root A's queue (up to 25 standing cars on `r:978`, spilling onto `r:1308` from 16:17), and the tree behind root B, which reaches
Kiliansplatz and stays, with the same heads respawning every 3 minutes and 63 trips held at their origins.
Respawned cars also rejoin the same queue (6163 and 6282 return three and four times).

## Root A: an actuated signal nobody calls

![Root A](munich-root-a-1613.png)

A car on `r:978#2` is granted `n:726` and wants `r:728#0`, a 26.7 m lane with a tram crossing from 10 m to its stop line at
`n:474` (group `jg:10798`, actuated). The crossing needs its clear zone, which reaches past that stop line, so
`rail-crossings.ts` `hold` stops the car at the crossing's marking at 113.5 of 113.8 m until the line is green. That is
42.0 m of driving from the line. The signal's detector (`DETECT_M`, 40 m, `signals.ts` `feed`) ends 1.8 m inside the
movement `r:978#2>r:728#0`, 2.0 m short of the car. Nothing calls `r:728`'s phase, the signal rests, the car waits. The
trace at 13:55 to 14:09: `calls` 0, phase 0 since 12:42, then phase 2 since 13:56:33, the car held for `r:728#0>r:476#1`. No
other car is in its way. `r:978#1` (40.5 m) misses by 0.5 m, `r:978#0` (16.0 m movement) is seen.

- Over seed 1's day cars stood held for a red line of `jg:10798` for 177,153 car-seconds (followers included), 84,576 of
  them with no call at all at the controller. In the morning other traffic called often enough (388 and 632 s held at the
  head); after 10:00 nothing did. TASK-222's `holdRed` only extends greens for cars the detector already sees.
- The 180 s gridlock timer runs while it stands (the crossing is open, so `railCrossings.held` is false).
- Root A is none of the junction refusals (`exit-full`, `box`, `gap`, `signal`): the car makes no request, `n:726` is no bar to it.
- Only bundled Munich has the gap, among the nine bundled cities walked (grid, town and Heathrow were not): a static walk (stop marking to an
  actuated stop line inside the clear zone, over 40 m) finds these six movements, and 4 looser hits (Munich `n:328` at 218 m;
  Freiburg `n:907` at 116 and 119 m) that the walk over-approximates and no run showed.

## Root B: a car that parks in the lot it leaves

![Root B](munich-root-b-1655.png)

Lot `pk:2048` has one connector at 56 m of `r:112#0`, entry and exit. Van 8548 (delivery, `p:1726` to `p:1722`, 128 m) leaves
the lot at 16:34:39 and its chosen place is the same lot. At 16:35:06, while 8548 is still driving out, van 8570 starts to
leave. `arrivalBlocksDeparture` (`parking.ts`) looks for arrivals on the lanes only, so 8548 is not seen. 8548 merges at
its own destination (the engine stops a merge short at a destination) and stands at the portal in
`QUEUED_DESTINATION`. `admission` refuses it because 8570 stands on its way in (0.0 m). 8570 is in `exit` at the mouth
and gets no gap because 8548 stands there. **A two-car cycle: 8548 waits for 8570, 8570 waits for 8548.** The gridlock
timer skips `QUEUED_DESTINATION` and cars in a lot, so nothing ends it: 8548 stands 26,679 s, to the end of the day.

The tree behind it: `r:112` (6 cars, then the mouth keep-clear at 42.5 m), `n:23` (`r:26`, `r:319`: refused `box`, the exit's
tail clear of the crossing but short of a body, or `exit-full`), Gollierplatz and Kiliansplatz. No ring of streets in any
minute of seed 1; the only `ring` rows are two cars at `n:775` at 07:59 (C).

Same-lot trips are rare: 2, 1 and 3 reached a lot in the three days (of 135, 124 and 149 that left one and arrived at one),
all at `pk:2048` and `pk:2055`. One of seed 1's was enough. When the trip is delayed, another pair does it at
17:03:31 (car 9568 and 9494, `p:1726` to `p:1798`, the same lot).

## C: a lot portal at a lane's start (small)

`pk:2052`'s entries stand at 0.0 m of `r:2104` and `r:2103`, so an arrival waiting for the lot's one entry cohort stands with
its body in `n:775`. It waits 125 to 534 s there in the morning peak in all three seeds; in seed 3 a car on
`r:10827#0>r:777#0` stood at 0 m (stopped by a zone of the junction, 07:56) and respawned once. It ends by itself.

## The two roots are the whole jam (inputs only, no code)

Same engine; the jg:10798 program fixed instead of actuated, and one van trip delayed to the last minute.

| Seed | Input change | Respawns | Gridlocked | Driving / queued | Delay |
| ---: | --- | ---: | ---: | ---: | ---: |
| 1 | none (check) | 198 | 11 | 56 / 63 | 125.2 s |
| 1 | signal fixed | 140 | 8 | 58 / 62 | 96.0 s |
| 1 | van 8548 delayed | 156 | 23 | 25 / 40 | 112.5 s |
| 1 | both | **0** | **0** | 1 / 0 | 96.6 s |
| 2 | signal fixed | **0** | 0 | 0 / 0 | 81.6 s |
| 3 | signal fixed | 131 | 19 | 33 / 19 | 88.6 s |

With both changes 5,134 trips complete and the last car driving is the delayed van. Seed 3's 131 sit on `r:26`,
`r:319` and `r:870`, root B's tree (its own pair was not traced; the fixed signal moves traffic). So B needs its own fix.

## Freiburg 50% is a different thing

07:00 to 10:00, seed 1: 1,169 respawns (the recorded number), 29 gridlocked, 1,259 driving or queued. Respawns on 167 roads by
what the head last heard: `exit-full` 393, `box` 299, no request 298 (the head of a lane behind a full one, a keep-clear or a
crossing), `signal` 152, `movement` 20, on a movement 28. First heads 07:35 `r:1648#0` at `n:335` (a minor stream, refused
`exit-full` and `movement`), 07:37 `r:1548` at `n:1531`, 07:41 `r:343#0` at `n:342`. Standing cars 19 at 07:45, 194 at 08:00,
628 at 08:30; the roots at 08:30 are 51 and are red lights, full exits and slow give-way heads. Closed rings of 2 or 3 cars
appear at 08:10 and 08:17 to 08:19 only. No car stood 120 s at a lot portal, and the crossing holds with a resting signal
are 1,293 of 56,174 car-seconds (longest single car 76 s). Spillback from demand above capacity, not A or B.

## Candidates (none built)

| | Rule | For | Against |
| --- | --- | --- | --- |
| A1 | A car that `holdRed` names waits for a red movement calls that movement's phase, wherever it stands | `holdRed` already names the red movement; no distance; every city; only cars that would wait | Reads every held car each step (cheap, the list is small); re-pins hashes wherever trams and actuated signals meet |
| A2 | Run the detector back to the crossing's marking (plus a car) on lanes whose stop line lies in the clear zone | Static, in `feed` | Calls for cars that are not held; needs the marking geometry in the signal control |
| A3 | Raise `DETECT_M` | One number | A global parameter; not general (the next gap differs); changes every signal |
| A4 | A resting actuated signal rotates after a limit | Also covers unknown detector gaps | Changes every quiet signal; costs delay |
| B1 | A departure does not start while a car still leaving the same lot has that lot as its destination (`canStartLot`), nor does such a car start while others leave | Small, where the check already is; rare trips | Other departures wait up to about 50 s; the starting rule of two kinds of car |
| B2 | A car that reaches a mouth it may not enter, with a departure waiting on it, looks for another place (`parking.reject`) after a limit | Ends any portal embrace, whatever starts it | A timer, and a car driven on for no reason in ordinary waits |
| B3 | Do not drive a trip whose place and origin are the same facility | Removes the cause | A demand and mode change; outside this task's rules |
| B4 | Let the gridlock timer run for `QUEUED_DESTINATION` | One line | Hides it, and respawns a car that waits for a long but moving lot queue |
| C1 | A lot portal within a car's length of a lane's start waits its arrival on the previous lane | Keeps junctions clear | Geometry rule, not needed for the day |

Suggested order: A1, then B1. A1 alone clears seed 2; seeds 1 and 3 need B1 too.

## Limits

- The wait-for graph is read from outside (positions, routes, decisions). It includes only cars already standing 30 s, and
  several blockers count together; a junction path through a group is the route's, not the engine's chosen chain. The
  mechanisms above were confirmed with instrumented scratch copies of the engine for seed 1 (A, B) and seed 3 (C).
- Stall times are the samples' standing times, good to about 2 s; respawn times to a minute where given as hh:mm.
- Not run: mode choice off, other demands, other seeds than 1 to 3, full days in other cities, actuation off everywhere,
  any candidate. Freiburg was one seed, morning only.
- The machine was shared (about 67% busy at the start, 100% later); times are not timings, hashes repeated.
