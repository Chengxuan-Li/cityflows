# Buses driving and stopping (TASK-424, prototype)

2026-11-30, on `46ed6f26`, Node 24. Nothing in the app loads a bus. Tables 1 and 2 and the pictures
(the bench is in that commit; TASK-452 replaced the prototype it drives):
`node --experimental-strip-types --import ./bench/register.ts bench/bus-prototype.ts docs/findings/2026-11-30-buses`.
Synthetic line, timetable and traffic throughout, not observed service.

**A bus is a vehicle whose destination is its next stop; that is enough for it to drive, stop, dwell, hold a timetable and leave
on the existing lane engine. In every run below all buses made all calls; none respawned or failed.** No overlap along a lane or movement and no
conflict zone held twice, sampled every step in the three runs of the table and in the tests; not in the runs of five seeds.

## Runs

One hour from 7:30, five buses 480 s apart, 20 s dwells (30 s at timing points, marked T), seed 1. `town`: a clockwise loop on the
two-lane arterials, 10 stops, 0.6 of its people. `grid5x5`: 8 stops on the two-lane middle row and the one-lane south side, all its
people. Third run: no timing points, dwell 8 s plus 1 s per 20 s since the bus before, bus 2 loses 240 s at stop 3.

| Run | Calls | Spared jams | Respawned | Held at T (s, all buses) | Worst wait for a gap in a bay (s) | Late at stops: mean over buses, worst (s) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `town` | 50 of 50 | 0 | 0 | 46 | 0.0 | 18, 96 |
| `grid5x5` | 40 of 40 | 0 | 0 | 0 | 0.0 | 39, 134 |
| `town`, bunching | 50 of 50 | 0 | 0 | 0 | 4.6 | 109, 443 |

Headway adherence, rms deviation from 480 s over 480 s, first to last stop: `town` 0.03 to 0.10, `grid5x5` 0.00 to 0.09 (the signal before its last
stop), bunching 0.04 to 0.63, where bus 3 catches bus 2 and, at the last bay, dwells in the lane and goes first.

- `town.png`, `grid.png`, `town-bunching.png` (and `.svg`): distance over time, timetable dashed, dwell and holding as bars.
- Dwell is exact: departure less arrival equals the dwell to the step (0.1 s); the front stands at the stop's position. The last
  0.4 m/s go in the step the bus reaches it. From 37 km/h it brakes at 1.5 m/s² at most.
- Braking above 8 m/s² in a step: 1, 1 and 3 bus steps in the three runs, 236 to 1,132 steps of cars in the same runs. All five are on
  a junction's approach or movement, none at a stop or a bay. Causes not traced; two are 12 to 15 m past the stop line of a signal, as in TASK-433.

## Cars

Cars' mean travel time in the hour and their respawns, without and with the five buses, seeds 1 to 5.

| Fixture | Without (s) | With (s) | Respawns without | Respawns with |
| --- | --- | --- | --- | --- |
| `town` 0.6 | 168.3, 156.8, 167.5, 166.9, 168.4 | 169.5, 156.8, 167.5, 167.1, 166.7 | 2, 0, 1, 0, 6 | 4, 0, 1, 0, 4 |
| `town` 1 | 228.1, 192.6, 215.7, 204.9, 221.6 | 208.2, 200.5, 211.1, 212.1, 216.3 | 35, 4, 23, 6, 21 | 12, 15, 14, 6, 10 |
| `grid5x5` 1 | 144.8, 142.1, 154.4, 170.6, 129.6 | 151.0, 142.6, 151.6, 169.6, 128.9 | 0 | 0 |

Five buses change little; at full demand `town` gridlocks by itself and the differences are noise. Over these 15 runs (700 calls) no jam was spared, and three calls (all `town` 1) were reached by a detour.


## A bay against a one-lane stream

1,500 m, one lane, random arrivals, ten buses 300 s apart, 20 s dwell at 800 m. Not in the bench.

| Cars an hour | Wait in the bay: mean, worst (s) | Cars' mean travel time, bay / lane (s) |
| ---: | --- | --- |
| 300 | 1.0, 3.9 | 112.5 / 115.3 |
| 600 | 3.7, 13.6 | 114.5 / 117.1 |
| 900 | 16.4, 133.8 | 116.5 / 117.7 |

From 1,200 an hour the fixture's origin is full and no bus finds the spawn gap at all: a bus has no right over a queue at its start.

## Identity with it off

Twelve fixtures (`grid5x5`, `town`, `station`, `signalApproach`, `bypass`, `ramp`, `dividedHighway`, `shortTurnLane`, `disconnected`, `junctions`,
`operatingCrossing`, `syntheticAirport`), 50 simulated minutes each, hash at every 10 s: the same before and after. The T46 pins are unchanged.

## What S3-0 needs to decide

1. **Leaving a bay.** With the spawn gap alone a bus can wait minutes at 900 cars an hour. The road rule in Germany is that cars let a signalling bus out
   (StVO §20(5)); the engine's cooperative yield or origin courtesy could carry it.
2. **The bay's length.** One bus here. `layby.lengthM` should give a number of places, and a later bus must not be boxed in.
3. **The line's way.** Legs are free-flow shortest routes here. If `Pattern.path` binds, the mover needs given movements, and a rule for missed turns and head detours.
4. **A bus that cannot go on.** It is never respawned and its jam is counted. Operations needs the count, and a rule (hold, skip the
   stop, take it out). A car behind a dwell of over 180 s at a lane's head would still respawn.
5. **Stopping in traffic.** Should a bus stop short when another stands at the stop (two places), or wait behind as here?
6. **Holding.** At a timing point only, in the lane too. A hold in a one-lane street blocks it.
7. **Entering the road.** Start and depot need a place to wait off the lane, and priority over an origin's queue.
8. **The mover's answers.** Arrival and departure times come from the engine (`engine.buses()`); dwell by boarding needs the function's arguments to be rides, not only the arrival time.
