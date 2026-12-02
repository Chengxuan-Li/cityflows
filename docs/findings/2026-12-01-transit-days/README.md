# Transit mornings and days on the ten cities (TASK-458 phases 2 and 3)

2026-12-01, code `4a96db1b` (main `9127650a`, nothing in `src/` or `fixtures/` changed), Node 24.21.0, demand 0.15, mode choice on.
Transit on = the bus lines of the city's plan (`--transit on`); trains on states of their own (`--trains stateful`) in a separate pass,
seed 1. Synthetic traffic, lines, timetable and riders throughout, not observed. Nothing is turned on by default; no `src/` change.

```
npm run day-run -- <runs> --seed 1-3 --from 7 --to 10 --transit off,on --jobs 4 --limit 60 --resume
npm run day-run -- <runs> --seed 1 --from 7 --to 10 --transit on --trains stateful --jobs 4 --limit 60 --resume
node --experimental-strip-types --import ./bench/register.ts bench/day-gates.ts <out> <runs> [--name mornings] [--main <runs of main>] [--repeat <runs again>]
```

`bench/day-gates.ts` is new: it applies rules 1 to 3 to a directory of runs and writes `mornings.md` (rules, city table, trains,
every run, every bus stand of 300 s, every run late or not started), `mornings-counts.md` (`dayReport`, a row a run) and the two
pictures. `bench/day-transit.ts` now also lists bus and train stands of 300 s with their lane, the engine's blocked buses, the runs
open late, and buses past the end of their lane.

## Phase 2: mornings, 07:00 to 10:00, seeds 1 to 3

60 runs off and on, all finished (Heathrow needs 205 to 312 s a simulated hour, so its whole morning fits in 60 min and was not cut
at 08:00), plus 10 runs with stateful trains. Four processes at once on a shared machine.

![Cars, off against on](mornings-cars.png)

![Buses and riders](mornings-buses.png)

| City | Bus runs done of due | Cancelled | Longest bus stand (s) | Late: mean, worst (s) | Boarded a bus | Denied, gave up | Car delay off, on (s) | Respawns off, on | Fit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| freiburg | 90 of 90 | 0 | 183 | 53, 358 | 2 | 0, 0 | 60.3, 62.0 | 0, 0.3 | fit |
| munich | 90 of 90 | 0 | 173 | 73, 418 | 121 | 0, 0 | 86.7, 89.6 | 4.0, 3.3 | fit |
| sindelfingen | no line | - | - | - | - | - | 17.1, 17.1 | 0, 0 | no line; on equals off by hash |
| philadelphia | 200 of 270 | 58 blocked, 12 open | 8,842 | 111, 1,038 | 197 | 0, 32 | 153.4, 176.0 | 8.3, 44.7 | **unfit**: a bus drives off its lane (seed 2) |
| luebeck | 360 of 360 | 0 | 47 | 61, 254 | 380 | 0, 0 | 130.0, 130.9 | 0, 0 | fit |
| york | 450 of 450 | 0 | 94 | 57, 257 | 70 | 0, 0 | 82.4, 87.0 | 0.3, 0 | fit |
| london-city-airport | 145 of 150 | 5 blocked | 998 | 340, 1,791 | 97 | 0, 0 | 265.1, 240.2 | 42.0, 37.3 | **unfit**: n:145 (rank) |
| heathrow | 390 of 390 | 0 | 581 | 108, 964 | 813 | 3,525, 1,007 | 135.0, 140.9 | 1.0, 4.3 | buses fit; **riders unfit**: line 1 full |
| zurich-airport | 330 of 330 | 0 | 287 | 125, 1,222 | 309 | 38, 2 | 144.6, 166.0 | 1.0, 9.7 | fit |
| boston-logan | 461 of 480 | 19 blocked | 1,153 | 357, 2,473 | 139 | 0, 3 | 427.7, 437.7 | 134.0, 133.3 | **unfit**: four junctions |

Runs, riders and denied are sums over the three seeds, delays and respawns means. Every column, a seed a row: `mornings.md`.

### Gates

| Rule | Result |
| --- | --- |
| 1. Off equals main, hash at each hour | **pass**, 72 of 72 hours: seven cities seeds 1 to 3, Boston, Zurich and Heathrow seed 1, against a copy of `origin/main` run without the bench's looks (`probeMorning` alone) |
| Three cities repeated, same hash | **pass**, 18 of 18 hours: Freiburg, York (left-hand) and London City, seed 1, off and on |
| Sindelfingen (no line) on equals off | pass, 3 of 3 |
| 2. No bus respawned or failed | **pass**, 36 runs with buses: every cancellation is `blocked` (the 900 s rule of TASK-452), none lost |
| 2. No bus or train standing over 1,800 s | **fail in one run**, Philadelphia seed 2: five buses from 07:32 to the end (7,879 to 8,842 s), below. Every other stand is under 1,800 s (longest 1,153 s, Boston), and every block that stood 900 s is on the engine's blocked list but Philadelphia seed 2's three. Stands of 300 s: 25, in `mornings.md` |
| 2. Every run done, cancelled or open with a reason | pass, every sum closes (runs, calls, trains) in 40 runs; open runs: Philadelphia seed 2 only (1 late, 11 not started, the block of the bus below) |
| 2. No bus past the end of its lane | pass where counted (the three large cities, the rail pass, the repeats); the column came after the seven fast cities ran, where Philadelphia seed 2 has one (traced) |
| 3. Boarded = alighted + aboard | **pass**, 36 runs, buses and trains |
| 3. Nobody waits past 30 min uncounted | **pass**: longest wait 1,799 s, every longer one a give-up (1,044 in all, 1,007 of them at Heathrow) |
| 4. Cars, on against off (reported) | Munich +3.3 % mean delay (proposed bar 3 %), Freiburg +1.7 s (bar 5 s). Respawns as the mean of three seeds: worse in Philadelphia (8.3 to 44.7, seed 2), Heathrow (1.0 to 4.3), Zurich (1.0 to 9.7); gridlocked trips only in Philadelphia seed 2 (8) |
| 5. Denied, occupancy, step time (reported) | Denied: Heathrow 3,525, Zurich 38, none elsewhere (a denial a rider a departure). Fullest departure 12 of 12 at Heathrow (line 1) and Zurich (line 3); mean load 0.1 to 1.3 a departure. Step time on over off 0.6 to 1.2 (the fast cities' off runs shared the machine with Heathrow's) |

### Unfit cities and why

1. **Philadelphia, seed 2: a bus drives past the end of its lane for ever.** Block `ln:10771/0` (line 2) comes onto `r:1187` at
   07:32 on a route that passes the stop `sp:10741` (`r:1187#2`, 38.9 m) once before it loops round to it (`r:745` ... `r:1644`),
   and changes onto `#2` before the stop. `planLane` (`src/sim/engine.ts`) sets the stop's connector as its arrival because it is
   on that lane ahead of it, whatever the route's step; `stopAhead` (`src/sim/bus.ts`) gives no stop because the step is not the
   route's last; `commit` then takes the arrival branch every step, `atStop` returns true without standing the bus (it is past the
   stop), and the lane-end branch (grant, or stranded) is never reached. The bus goes on at 16.9 m/s, at 8,000 m "on" a 73 m lane by
   10:00. Buses `ln:10768/0` and `ln:10774/1` and the cars behind them stand at the lane's end for ever, behind a leader 24 km ahead;
   the queue reaches `r:844` and `r:1644` (two buses blocked there). 58 runs cancelled, 11 never start, 32 riders give up, 120 car
   respawns against 13 off. Seeds 1 and 3 are fine. Not a respawn and not a stand, so no list had it; the new `pastEnd` column has it.
2. **London City, n:145 (rank).** Line `ln:10624` turns right into `r:843` from `r:181` while the through street keeps it full: 998 s
   (seed 3), 5 runs blocked, 86 respawns against 30. TASK-470's "rank, not touched", TASK-445's option. Off is near gridlock itself
   (89 respawns seed 2).
3. **Boston: four junctions, all on the engine's blocked list.** `r:1815#0` 1,153 s (a lane change beside a full lane, the bus-cities
   point 4), `r:1912#1` 357 to 1,017 s (n:541, the right of way to the right), `r:521` and `r:523` 307 to 986 s (n:518, the stop sign);
   19 runs blocked, worst lateness 2,473 s. Car respawns not worse (134.0 off, 133.3 on).
4. **Heathrow: the buses run, the riders do not fit.** All 390 runs done and no stand over 581 s (06:00 to 10:00 before TASK-470: 142 of 176
   runs, about 780 respawns), but `Bus 1 to Wheatsheaf` leaves full (12 places at 0.15): 1,098 to 1,230 denials and 316 to 358 give-ups a morning, about
   half of those who wait for it (265 to 282 board). A generated line's frequency and size against airport staff demand, not a code defect.

Zurich: 38 denied and 2 give-ups on line 3 (full at 12), the worst wait out of a bay 135 s (phase 5 of TASK-452 helps: 1,796 s before).

### Trains on their own states (seed 1, with buses)

Freiburg is the only city where they differ from the timetable: 136 of 474 trains over 5 s late, 10,045 s of summed delay, one waiting
outside the map, at most 232 s, longest stand in the map 124 s at a crossing; crossing closures 1,144 against 1,141. Munich 60 late,
989 s. Everywhere else 0 to 16 late, car delay and respawns equal to the timetable's to the tenth. No train stands over 124 s.

## Phase 3: days, seeds 1 and 2

07:00 to 24:00 for the seven fast cities, 07:00 to 12:00 for Boston, Zurich and Heathrow (wall limit 60 min, none reached): 40 runs, all
finished. `days.md` and `days-counts.md` have every table, `days-cars.png` and `days-buses.png` the pictures.

| City | Bus runs done of due | Cancelled | Longest bus stand (s) | Late: mean, worst (s) | Boarded a bus | Denied, gave up | Car delay off, on (s) | Respawns off, on | Cars completed off, on |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| freiburg | 236 of 236 | 0 | 183 | 46, 358 | 4 | 0, 0 | 55.5, 56.6 | 0, 0.5 | 3031, 3031 |
| munich | 236 of 236 | 0 | 87 | 56, 418 | 137 | 0, 0 | 72.6, 75.5 | 2.5, 3.5 | 5106, 5066 |
| sindelfingen | no line | - | - | - | - | - | 17.4, 17.4 | 0, 0 | 888, 888 |
| philadelphia | 374 of 708 | 278 blocked, 56 open | 59,242 | 80, 1,038 | 176 | 0, 39 | 117.8, 142.0 | 10.5, 190.5 | 9181, 8976 |
| luebeck | 944 of 944 | 0 | 47 | 54, 254 | 530 | 0, 0 | 108.0, 109.3 | 0, 0 | 5067, 5021 |
| york | 1180 of 1180 | 0 | 94 | 53, 257 | 101 | 0, 0 | 75.9, 79.3 | 1.0, 0.5 | 3398, 3361 |
| london-city-airport | 404 of 404 | 0 | 452 | 111, 1,144 | 107 | 0, 0 | 177.2, 114.8 | 48.5, 14.0 | 3639, 3602 |
| heathrow, to 12:00 | 364 of 364 | 0 | 47 | 98, 399 | 548 | 2,295, 649 | 130.1, 136.4 | 1.5, 1.0 | 4841, 4442 |
| zurich-airport, to 12:00 | 308 of 308 | 0 | 287 | 112, 1,222 | 210 | 24, 2 | 137.0, 161.1 | 1.0, 10.0 | 4231, 4131 |
| boston-logan, to 12:00 | 425 of 448 | 23 blocked | 1,153 | 258, 2,421 | 94 | 0, 1 | 447.9, 452.5 | 141.0, 134.5 | 4333, 4297 |

Gates: rules 2 and 3 as for the mornings, 20 runs with transit. **One run fails rule 2, Philadelphia seed 2**: the runaway bus
of the mornings is 999 km past the end of `r:1187#2` at 24:00 (`pastEnd` catches it). Its lane stands from 07:32 to the end
(59,242 s), 278 runs are cancelled and 55 never start, 60 car trips are given up as gridlocked and 374 respawned (13 off), and stepping
the day takes 2.6 times as long. Every other run passes: no bus lost, no stand over 1,153 s, every sum closes, nobody waits past
30 min uncounted. Rule 1 was not run for days (no runs of main for them; the code is main's). Sindelfingen on equals off by hash.

Over a day the mornings' picture holds: Philadelphia seed 2 and Boston lose runs (London City lost them on seed 3 only, which the days do
not run), and nothing new appears after 10:00. Heathrow's give-ups are those of the morning (316 and 333 by
10:00, the same by 12:00); with the service on, 400 fewer car trips are completed by 12:00. London City's car delay on is lower than off (seed 2 off is
the near-gridlock of 90 respawns, as in TASK-441). Car delay on against off (rule 4, reported): Munich +4.0 %, Freiburg +1.1 s.

## Every run

`mornings.md` and `days.md`, "Every run": city, seed, transit (off, buses, buses-trains), the cars' end counters, bus runs, cancellations and
open runs, bus stands of 300 s, riders, the verdict of rules 2 and 3, step time and the state hash.

## Counters still missing

- The cause of a stand: the day runner names its lane and whether the engine listed it as blocked, not what it waits for. The
  chains above were traced by hand (`trace.ts` style, outside the repo).
- `pastEnd` for the fast cities' mornings with buses (added after they ran).
- Car stands over 1,800 s: rule 2 is for buses and trains; cars have respawns and gridlocked trips.
- TASK-128's station riders at 30 min: none walks back to a station before 10:00, so their side of rule 3 is not tried.
- Denials count a rider at each departure that refuses them, not persons.

## Not done

Phases 4 (incidents) and 5 (higher demand); the gate tool, e2e and the full tier; full demand.
