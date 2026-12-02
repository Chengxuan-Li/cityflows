# Buses on the ten cities (TASK-452 phase 4)

2026-12-01, code `c8525631` (main `e739e6b6` with the first two fixes below), Node 24, 06:00 to 10:00, demand 0.15, seeds 1 to 3,
bus service off and on: 60 runs, none cut. Synthetic traffic, lines and timetable throughout, not observed. Again:

```
node --experimental-strip-types --import ./bench/register.ts bench/bus-day.ts <runs> --jobs 4        # goes on where it stopped
node --experimental-strip-types --import ./bench/register.ts bench/bus-day-report.ts <runs> <out> [<runs of main>]
```

**Off equals main in every run compared. On, no bus respawned or failed and every stand of 900 s has a name, so the contract's
gates pass; but the service cannot be turned on at Heathrow, Boston and London City as it is.** Six cities run every bus. Three defects
outside TASK-452's code lose runs and jam the roads around.

| City | Lines | Runs done of due | Cancelled | Detours | Spared jams | Late: median, 90 %, worst (s) | Headway deviation | Worst wait out of a bay (s) | Car delay off, on (s) | Respawns off, on | Stands of 900 s off, on | Step time off, on (s) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| freiburg | 1 | 108 of 108 | 0 | 0 | 0 | 41, 115, 200 | 0.03 | 5 | 60.5, 62.8 | 0.0, 0.3 | 0, 0 | 6.4, 7.3 |
| munich | 1 | 108 of 108 | 0 | 0 | 0 | 62, 140, 543 | 0.08 | 3 | 87.5, 93.4 | 3.3, 2.0 | 0, 0 | 7.1, 7.8 |
| sindelfingen | 0 | 0 of 0 | 0 | 0 | 0 | -, -, - | - | - | 17.0, 17.0 | 0.0, 0.0 | 0, 0 | 0.4, 0.4 |
| philadelphia | 3 | 324 of 324 | 0 | 5 | 2 | 84, 235, 826 | 0.11 | 113 | 150.8, 154.9 | 5.0, 9.0 | 0, 0 | 18.0, 26.7 |
| luebeck | 3 | 324 of 324 | 0 | 1 | 0 | 59, 133, 239 | 0.02 | 26 | 130.2, 134.0 | 1.3, 1.0 | 0, 0 | 8.8, 11.0 |
| york | 4 | 432 of 432 | 0 | 0 | 0 | 48, 117, 250 | 0.02 | 6 | 83.2, 85.3 | 0.0, 0.0 | 0, 0 | 15.1, 17.3 |
| london-city-airport | 2 | 175 of 180 | 5 | 0 | 21 | 107, 1617, 2833 | 0.47 | 4 | 196.3, 273.6 | 31.7, 47.7 | 0, 4 | 11.7, 13.5 |
| heathrow | 7 | 426 of 528 | 102 | 0 | 668 | 66, 185, 374 | 0.02 | 10 | 134.9, 176.9 | 2.0, 782.3 | 0, 63 | 478.3, 455.4 |
| zurich-airport | 4 | 396 of 396 | 0 | 0 | 1 | 63, 309, 1875 | 0.20 | 1796 | 144.5, 161.5 | 2.3, 8.3 | 0, 5 | 371.1, 340.5 |
| boston-logan | 4 | 339 of 396 | 57 | 0 | 160 | 97, 1079, 2561 | 0.44 | 200 | 407.8, 451.7 | 114.3, 169.7 | 0, 74 | 125.0, 133.0 |

Runs, detours and stands are sums over the three seeds, the rest means (lateness pooled). All detours are missed turns; no call was
skipped. Sindelfingen has no line. Heathrow's line 7 (`ln:35008`) uses private airside roads, a known generator defect; it is
in the numbers and made all its 60 runs. `tables.md` has all tables, a value a seed, and every stand; `buses.png` and `cars.png` (and
`.svg`) the pictures. Car delay is reported, not a gate. With the service on persons may ride
(1,489 boarded, all runs), so some car trips are gone, not late.

## Gates

| Gate | Result |
| --- | --- |
| Off equals main, hash at each hour | 24 of 24 runs compared (seven cities seeds 1 to 3; Boston and Zurich seed 1; Heathrow seed 1 to 08:00). Not compared: Heathrow, Zurich and Boston seeds 2 and 3, the first from 08:00 |
| On: no bus respawned or failed | pass: no bus cancelled as lost, none respawned; 164 of 2,796 runs cancelled, all `blocked` |
| On: nothing standing over 900 s unnamed | pass: 0 unnamed. 146 stands, off 0: 21 by buses on their way, 5 by buses in a bay waiting for a gap (Zurich), 120 by cars behind those buses. The five were not listed by the engine; now they are (below) |
| Car delay, respawns | reported above, no bar |

## What broke in TASK-452's code, fixed with a failing test

1. **A block that starts at a stop on a lane shorter than a bus** (Lübeck, `r:2212#0`, 8.4 m) stood past the end of the lane, found no
   way, and skipped its stops. `enter` in `src/sim/bus.ts`; T452-bus-operation.
2. **And every later run of the day with them, at once:** a bus without a way round to its next run skipped all of that run's
   calls, then the next run's, so one bus lost its day at 06:00 (587 calls `unreachable`, runs `done` without a call). Now it leaves the road and the next run
   starts as a block's first does, when it is due; a run that makes none of its calls is `cancelled`. `src/transit/bus-operations.ts`;
   T452-live-edit (two tests).
3. **The map threw on the first bus that slides into a bay at the kerb** (no lane beside it). `src/render/vehicle-pose.ts`; T452-sides.
   Nobody saw it: nothing loads a bus in the app.
4. **A bus that waits for ever for a gap out of its bay was in no list.** At 900 s it now is (`Metrics.buses.blocked`), and keeps its block.
   T452-gridlock.
5. A bus's inspector detail copied the whole ledger; it no longer does.

3 to 5 are later than the runs; they change no hash.

## What breaks elsewhere, reported

Points 1 to 4 come from a body of 12 m. Trucks are as long, but a truck is respawned after 180 s; a bus never is.

1. **Heathrow, all seeds, line 1 from 06:01: `src/sim/intersection.ts`, `entryChain`.** A chain whose exit lane is shorter than the body
   and its gap (`r:9104`, 13.7 m against 14) is lengthened by the *first* continuation to the next road, whatever lane the route needs
   there: the bus is driven into `r:9614#0` and needs `#1`. A lane change wants the whole body on its lane (`src/sim/lane-change.ts`, `positionM <
   lengthM`), and that lane is 9 m, so it stands for ever. The line's other three buses queue up behind; 34 of 36 runs a seed are lost, 747 to 823
   respawns against 0 to 6, 698 to 778 fewer car trips completed. The chain should take the continuation to a lane the route
   can use. Read in the code and seen in the run; no fix was tried, as it moves trucks and so the hashes with the service off.
2. **Boston, seed 1, `n:451` from 08:04: `src/sim/walkers.ts`, `holdLanes` and `canStepOut`.** A zebra lies 4 m behind the stop line.
   One bus stands at the mouth of the junction with its body over the zebra, so walkers wait; walkers who wait hold the other lane
   of the zebra too; a second bus leaving the junction stops for them with its tail still in the junction; and the first waits for
   that tail. For ever: six walkers and two buses, then the streets around: 57 runs lost, 74 stands, 49 car trips unfinished. Walkers who
   cannot step out because a standing body covers their way should not hold the other lanes.
3. **A 12 m body needs 14 m of room to enter a full exit; a car needs 6.5.** London City, seed 3, `n:145`: a bus turning right into
   `r:843` stood 1,467 s at the head of its lane while cars of the through street filled every gap; 528 and 202 s there in the other seeds, and
   up to 551 s at Boston `n:541`. `src/sim/intersection.ts`, `blockedExit`; `driver.waitingHeadKeepsClaim` (TASK-445, off) is the rule meant for it, not tried.
4. **A bus at the end of its lane that needs the next one waits for a gap of its own length beside a full lane:** Boston `r:1815#0`
   1,050 s, Philadelphia 219 and 342 s. It takes another turn where there is one (6 `missed_turn`); at `r:1815#0` none leads back.
5. **Out of a bay into a one-lane street:** Zurich `sp:24553`, 1,796, 903, 691, 614 and 555 s between 08:15 and 08:45; Boston
   `sp:24149` 164 and 200 s; elsewhere under 115 s, 0.0 to 2 s in the mean. This is a layover bay (a block turns there), not a mapped lay-by. Phase 5 would carry it.
6. **The layover bay is drawn over what is beside the kerb:** parked cars (Lübeck 41 contacts), the road alongside (Munich 38, up to 4.1 m),
   and on the 8.4 m lane of Lübeck two buses of two stops in one place for 294 s. Off the lane, so it stops nobody.
7. **The generated lines (TASK-453) name no dwell**, so a bus nobody boards stands for a step, and planned times are free flow: the
   40 to 60 s of median lateness are mostly that.

Seen without trouble: left-hand traffic (York 432 of 432 runs, no stand over 66 s), signals (253 on the lines' ways), one-lane
stops (147 of 194 used stops), 8 mini-roundabouts and 193 junction groups (roundabouts among them): of the stands traced only
point 1's is at one. Not traced: stands of
300 to 611 s at Boston `r:487`, `r:521`, `r:523` and London City `r:2410`, all in the queues of 08:00 to 09:00.

## With a dwell of 20 s at every call

Seed 1, on, the timetable with the dwells in it: Freiburg, Munich, Lübeck, York, Philadelphia and London City make all 492 runs. Late at departure 41, 54, 74, 47, 111
and 76 s in the median, at worst 149, 253, 395, 254, 891 and 297 s; headway deviation 0.02 to 0.19. London City is better than with none
(no spared jam): its street is near gridlock, and small changes decide which car comes first.

## Bodies that overlap

TASK-447's watch with the service on (a copy of the bench, 07:00 to 09:00, seed 1, 0.1 m margin), contacts with a bus of all: York 24 of 801,
Freiburg 23 of 832, Munich 56 of 1,107, Philadelphia 78 of 887, Lübeck 101 of 1,221, London City 77 of 1,394. Beside the
layover bays they are parked cars at the kerb (up to 1.2 m deep) and tails at junctions, the kinds TASK-447 names for cars.

## Step time

The batch ran three or four at once on a machine others used; its wall times differ by a third for the same run, and the runs at Heathrow
and Zurich are faster on than off, as fewer cars get through. Measured apart, one pair with the profiler (Philadelphia, 07:00 to 08:00, six buses): 0.9 s of the 18 s
of engine time is the service's (`stopAhead` 0.5, `step` 0.4), 5 %. Lübeck: 1.5 of 19 s.

## Phase 5: drivers let a bus out of its bay

Code `e7339b98`, rule and limits in `docs/architecture.md` section 8. Germany (and Switzerland, in its region) and the United Kingdom have
the rule, the United States has not. `bench/bus-day.ts --let-out off` sets every stop's flag off, and gives the totals of phase 4 above again (Zurich, three seeds). With the service off six cities' hashes (07:00 to 09:00, seed 1) equal the branch point's.

A bay against one lane (1,500 m, random arrivals, ten buses, 20 s dwell at 800 m, seeds 1 to 5; the engine asks 3 s before any car
reacts; the start of a block is a layover bay too, 100 m after the origin of the cars):

| Cars an hour | Wait in the bay: mean, worst (s), before | after | Worst wait at the block's start, before | after | Cars' travel time (s), before | after | in the lane instead |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: |
| 300 | 1.9, 8.7 | 1.6, 7.5 | 30 | 10 | 114.7 | 115.0 | 118.3 |
| 600 | 5.5, 21.8 | 3.9, 8.4 | 162 | 14 | 117.0 | 117.4 | 120.8 |
| 900 | 23.3, 89.1 | 4.9, 10.5 | 3,248 | 11 | 121.3 | 120.3 | 123.9 |

No car braked harder near the bay (2.7 m/s² at most, 2.6 before); no respawn.

06:00 to 10:00 at 0.15, service on, seeds 1 to 3, before and after. Boston and London City are equal to the bit in every total: the first
has no rule, the second no bay wait over 4.4 s.

| Zurich, seed | Wait out of a bay: mean, worst two (s), before | after | Over 60 s | Late: 90 %, worst (s), before | after | Car delay (s), before, after | Respawns | Runs done |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 10.3: 691, 614 | 1.2: 141, 5 | 2, 1 | 313, 1,145 | 297, 1,245 | 152.8, 152.4 | 9, 7 | 132, 132 |
| 2 | 5.7: 555, 188 | 1.7: 182, 19 | 2, 1 | 222, 859 | 253, 1,197 | 143.2, 146.5 | 1, 3 | 132, 132 |
| 3 | 21.3: 1,796, 903 | 2.4: 169, 106 | 2, 2 | 410, 1,875 | 355, 1,232 | 188.5, 179.8 | 15, 7 | 132, 132 |

Boston's bay of `sp:24149` still waits 164 and 200 s. What is left at Zurich `sp:24553` is a street that stands: the bay is 12 m
past a junction, so no car fits behind the bus; the two ways in are held there, but cars already admitted, and a driver who has waited 30 s with room ahead,
go in, and the street past the bay is full up to its yield sign.
