# TASK-523: simulation speed on the Lübeck region

Branch `claude/sim-speed` (off `claude/luebeck-region`). Goal: the full region (`?city=luebeck-region`:
the core and 121 tiles of 2 km, 45,238 persons, 90,464 trips, dt 0.1 s) keeps up with x5 from the
start of the scenario through the 08:00 peak, worker alone and with the page in 2D. The scenario
starts at 07:00 (`startS` 25200), so there is no 05:30 mark.

## Where it stands

| | 07:30 | 07:45 | 08:00 | 08:15 |
|---|---|---|---|---|
| 0d182830 (start) | x4.9 | x1.8 | x2.1 | x1.4 |
| 02130af3 (exact changes) | x10.3 | x5.6 | x3.9 | x3.1 |

Node, the engine with the worker's per-step work, flat out. The exact changes hold x5 to about
07:47 and end the multi-second stalls. Past that the step is the cars themselves (section 4).

The far field (point queues off camera, `farField: 'meso'`, section 4) adds x1.3 to x1.5 but does
not yet match micro closely enough at the 08:00 peak (three calibration rounds), so it stays off
by default; the camera focus, the hand-over and the airside rule are in, behind the switch. In the
page, the play loop's dropped steps capped x5 near x4 (fixed by the lead, 572dd29e); saturated, the
page reaches 85 % of node's speed.

## Harness

`bench/sim-speed.ts` opens the bundled archive as the app does (the walk detail round the middle),
loads the place's scenario and population, and steps one step at a time as the worker's play loop
does: the export recorder observes after each step, and `metrics()` runs every 5th step (the
loop's tick at x5). Each 5 simulated minutes it reports the step's p50 and p95 (engine alone, and
with the worker's per-step work), the cars driving and how many are inside the walk detail, a
timed `snapshot()` (the worker's options, median of nine) and simulated seconds per wall second.
It logs every step over `--outlier-ms` with the phase that took it (when the engine carries the
phase timers: `engine-phase-timers.patch` here, applied locally and never committed, fills
`globalThis.__phaseMs`) and any GC that overlapped it, takes
CPU and allocation profiles (`--profile`, `--alloc`), state hashes every 15 simulated minutes and a
hash of the recorder's road statistics. All timings below ran under the bench lock, one region run
at a time, on the shared 24-core machine (about 5.3 GB resident per run).

## 1. The stalls (step-time outliers)

In the browser at x1 the worker went silent for 1.5 to 2.5 s every 10 to 15 s. In node, from
07:00 to 08:15, after the first step, 2,019 steps took over 150 ms, 128 over 300 ms and 3 over
1 s (the longest 1,472 ms). None overlapped a GC (the 100 to 500 ms GC entries are incremental
marking spread over steps). They were parking choices:

| phase | what | size | how often |
|---|---|---|---|
| spawn | a departure's parking choice | 0.3 to 1.5 s | every 5 to 60 sim s |
| resolve | the once-a-second re-check (`prepareTravel`) of a car whose target filled | 0.33 to 0.53 s | each second for 40 s and more |
| first step | the 07:00 release of every trip before the start (persons 2.9 s, spawn 1.9 s) | 4.8 s | once |

`parking.choose` asks a route to one candidate entry after another; most are entries the car
cannot reach, and a failed search found no bound to stop it, running over the whole network (10 to
40 ms each, 10 to 30 candidates a choice).

## 2. Baseline profile (0d182830)

Share of the engine's CPU in 60 simulated seconds:

| | 07:30 | 07:45 | 08:00 |
|---|---:|---:|---:|
| routing (all) | 36 % | 67 % | 51 % |
| of it: parking choice | | 51 % | 20 % |
| of it: planLane's movement checks | | | 19 % |
| of it: reroutes | | | 7 % |

Top self time at 08:00: the landmark bound (21 %), the guided search (17 %), `prepareTravel`
(8 %), `findTail` (4 %). The page's snapshot took 4 to 11 ms (the signals' scan of every walk link
2 ms, the parked-car stock rebuilt each call 0.5 ms, walkers 1 ms, the vehicles 2.4 ms);
`metrics()` 2.5 to 2.9 ms (the road speed ratio over every lane, the strip claims' held times
sorted each call).

## 3. Exact changes

Each gives the same state to the bit: engine state hashes on the six hash places, and on the
region at 07:15, 07:30, 07:45, 08:00 and 08:15 with the recorder's road statistics.

| commit | what | where it acts |
|---|---|---|
| 00c8e76e | unreachable road pairs kept per graph (by destination road, delivery or not) | parking choice, reroutes |
| 99ebdebf | `RouteProvider.reachable`: whether a route exists from a lane's start, kept per graph | planLane's movement checks |
| 2d03465b | the landmark bound computed once per node per search | every guided search |
| b146df77 | a search stops at the reroute's bound (`above_bound`) | reroutes |
| 02130af3 | snapshot: the signals' crossings precomputed, the parked stock only when it changed, only the vehicles for the recorder; metrics: held times and home distances kept sorted, the speed ratio over occupied lanes only | the worker's per-step and per-tick work |

Why they are exact. Every link cost is finite and positive, so whether a route exists depends
only on the class graph and the access filter, and the filter only on the two roads' zones and
whether the trip delivers. A graph is built per compiled city and version (an edit, a walk-detail
move or a disruptions patch makes a new one), so a cache kept by graph cannot outlive what it
describes; there are no time-dependent closures or turn bans (`neverGreen` is fixed at compile).
The test `tests/routing/reach-cache.test.ts` closes every road but a route's ends, reopens them,
closes them again and copies the city, and compares each answer with a fresh provider's. A* with
the landmark bound is exact; stopping a search at a bound only drops paths at or above it, which
the caller never takes.

Steps, full region in node, 07:00 to 08:15 (step p50 / p95 in ms, sim seconds per wall second):

| sim time | driving | 0d182830 | 00c8e76e | 99ebdebf | 2d03465b | b146df77 |
|---|---:|---|---|---|---|---|
| 07:15 | 1,942 | 6.3 / 27.0 x9.7 | 5.4 / 16.2 x12.4 | 5.2 / 16.1 x12.8 | 4.7 / 14.6 x14.0 | 4.3 / 14.1 x14.5 |
| 07:30 | 3,517 | 15.7 / 37.6 x4.9 | 10.1 / 22.2 x7.7 | 8.6 / 20.9 x8.7 | 7.8 / 19.0 x9.6 | 7.2 / 17.9 x10.1 |
| 07:45 | 6,305 | 24.6 / 183.8 x1.8 | 20.8 / 37.0 x4.2 | 17.5 / 32.9 x4.8 | 16.4 / 31.0 x5.1 | 14.9 / 29.1 x5.5 |
| 08:00 | 9,656 | 33.8 / 98.3 x2.1 | 31.4 / 48.3 x2.9 | 25.5 / 41.0 x3.5 | 24.5 / 38.7 x3.6 | 22.8 / 37.2 x3.8 |
| 08:15 | 12,236 | 43.4 / 192.8 x1.4 | 41.2 / 59.9 x2.2 | 32.4 / 48.1 x2.8 | 31.2 / 46.1 x2.9 | 29.2 / 43.7 x3.1 |

Engine steps after the first, to 08:15 (the commit messages count from the logs, which also
include the worker's observe and metrics, so they differ by one or two):

| | 0d182830 | 00c8e76e | 99ebdebf | 2d03465b | b146df77 | 02130af3 |
|---|---:|---:|---:|---:|---:|---:|
| over 150 ms | 2,019 | 26 | 21 | 20 | 25 | 20 |
| over 300 ms | 128 | 8 | 5 | 4 | 5 | 4 |
| over 1 s | 3 | 0 | 0 | 0 | 0 | 0 |
| longest | 1,472 ms | 603 ms | 569 ms | 601 ms | 564 ms | 613 ms |

The first step (07:00) takes 4.3 to 4.8 s in every run: the release of all trips due before
the start (persons 2.6 s, spawn 1.8 s). An earlier 2d03465b run, while another agent ran tests
outside the lock, was 10 to 30 % slower throughout and is not used.

02130af3 leaves the step alone and cuts the worker's work around it (ms, b146df77 -> 02130af3):

| sim time | worker step p95 | recorder observe, mean | `metrics()` | `snapshot()` |
|---|---|---|---|---|
| 07:15 | 16.3 -> 14.7 | 0.55 -> 0.23 | 1.90 -> 1.54 | 4.6 -> 1.5 |
| 07:30 | 20.8 -> 19.2 | 0.69 -> 0.36 | 2.13 -> 1.75 | 4.9 -> 2.6 |
| 07:45 | 32.4 -> 30.6 | 0.96 -> 0.53 | 2.41 -> 1.97 | 6.4 -> 2.9 |
| 08:00 | 42.4 -> 38.9 | 1.26 -> 0.75 | 2.76 -> 2.18 | 7.5 -> 4.8 |
| 08:15 | 52.1 -> 48.5 | 1.51 -> 0.92 | 3.03 -> 2.39 | 9.0 -> 10.0 |

The remaining spikes (0.3 to 0.6 s, one every few sim minutes) are single departures' parking
choices. Searching a mapped lot's later portals only below the best portal's cost (exact) did not
change them (longest 597 ms, 6 over 300 ms), so it was not kept; they are a hitch at x1, not a
limit on the speed.

In the page (`bench/region-perf.ts --browser-sim 7.5 --browser-sim-speeds 5,20 --headed`,
Chromium on ANGLE/D3D11, 2D, the sidebars hidden), at 99ebdebf: stepped flat out x11.9, x15.1,
x11.9, x11.4, x9.9 and x8.3 for each 5 minutes from 07:00 to 07:30; played at x5 from 07:30 it
kept x4.8 (to 07:37); at x20 it reached x3.8 (07:37 to 07:43), about three quarters of node's
flat-out speed at that time. The tab's heap held 2.4 to 2.7 GB.

Where the page's time goes (`--worker-profile`: the worker's CPU profile over CDP, sampled every
500 us for 91 s a speed), on claude/luebeck-region at 87f71589 with its 40 ms tick budget:

| played | sim time | reached | worker idle | step | of it routing | snapshot replies | GC |
|---|---|---|---|---|---|---|---|
| x5 | 07:30 to 07:36 | x3.8 | 34.9 % | 55 % | 22 % | 6.3 % | 0.8 % |
| x20 | 07:36 to 07:43 | x4.7 | 3.0 % | 85 % | 33 % | 7.4 % | 1.3 % |

At x5 the worker was idle a third of the time and still fell short: the play loop dropped the
step a tick owed when its 40 ms budget cut the tick short (about one in five at x5), capping it
near x4 (fixed in 572dd29e, the lead's). At x20 the worker is saturated and the page reaches 85 %
of node's speed; the rest is the snapshot replies, the metrics and timers, and the browser's JIT
and GC. There is no back-pressure from the page: `postMessage` does not wait for it.

## 4. The far field

The exact changes leave the step at 23 ms p50 at 08:00 with 9,700 cars driving, about 2.4 us a
car, spread over car following, lane changes, junction grants and routing. x5 needs 20 ms at the
p95, so the peak needs fewer cars simulated in full. About 60 % of the driving cars are outside
the walk detail, where the camera does not look closely.

`simParams.farField: 'micro' | 'meso'` (default `'micro'`). With `'meso'`, on a place compiled
with a walk detail (`compiled.detail`), a car drives each far road of its route as a point queue
(`src/sim/meso.ts`, `src/sim/far-field.ts`). Every other place, and every run with `'micro'`, is
unchanged to the bit.

- Far roads: no lane in the detail's cells, not joined at a junction to a road that has one (one
  road of margin), not part of a junction group, and not crossed by a group's path before its
  exit (a car holds a group path until its exit lane). A place without a detail has none.
- A car's first and last roads stay micro (departure, parking and arrival are unchanged); a far
  road in between is a FIFO queue: free-flow time at the car's own speed (limit x speed factor,
  capped by the vehicle), then a capacity of 0.5 veh/s a lane (half at a signalled end), storage
  of a lane length per 7.5 m a lane.
- Spillback both ways: a micro car waits at its line (or the end of its movement) while the next
  far road's queue is full; a queue's head waits for room behind the last car on its exit lane.
  A head blocked longer than `gridlock.respawnS` goes on anyway, as a micro car does, so nothing
  waits for ever. Tests: a full queue holds its micro feeder, and heavy demand drains with the
  detail at either corner of the grid (`tests/sim/meso-queues.test.ts`,
  `tests/sim/far-field.test.ts`).
- Drawing: a queued car is drawn on its exit lane (the lane its next movement leaves from), at a
  position that moves on smoothly towards its place in the queue, never back, and short of the
  lane's last car; the lane-change offset blends it across from the lane it came in by, so it
  keeps the polyline's heading and lane offset (not the road's centre line). It hands back to the
  lanes 60 m before the road's end (half a shorter road) where it is drawn: the handover test
  checks every handover within 1 m. A hop from one far queue to the next is not drawn across
  the junction (10 to 30 m, away from the camera).
- The live run's far field follows the walk detail as the view moves it (a walk-detail patch
  rebuilds it). **Headless runs keep the place's opening walk detail as a fixed focus**
  (`farFieldFocus`), so their results do not depend on where the view went; the benches
  (`bench/sim-speed.ts`) and the hash checks use the opening detail too. A run recorded while
  the view moved is reproducible only with the same moves.

Speed (node, flat out, with the worker's per-step work; the junction penalty in):

| sim time | micro (02130af3) | meso |
|---|---|---|
| 07:30 | x10.3 | x12.8 |
| 07:45 | x5.6 | x7.5 |
| 08:00 | x3.9 | x5.5 |
| 08:15 | x3.1 | x4.8 |
| 08:30 | x3.3 | x4.6 |
| 08:45 | x3.5 | x5.7 |

Accuracy, 07:00 to 09:00, the same 90,464 trips (`bench/sim-speed.ts --accuracy`, compared by
`bench/far-field-accuracy.ts`; the micro reference is cached by commit in
`node_modules/.cache/sim-speed-accuracy/`). Acceptance (lead): mean travel time within 10 %,
GEH < 5 on at least 85 % of the roads with 50 or more vehicles an hour.

| | 07:00 to 08:00 | 08:00 to 09:00 |
|---|---|---|
| roads with 50+ veh/h | 6,654 | 9,084 |
| GEH < 5 | 92.1 % | **70.0 %** |
| GEH < 10 | 99.2 % | 88.8 % |
| flow R² | 0.927 | 0.767 |

| free-flow time | completed, micro -> meso | mean travel time error | p90 micro -> meso |
|---|---|---|---|
| all | 34,547 -> 36,357 (+5.2 %) | -5.2 % | 2,397 -> 2,135 s |
| under 5 min | +0.3 % | -0.5 % | 2,228 -> 2,197 s |
| 5 to 10 min | +3.3 % | -4.6 % | 1,546 -> 1,315 s |
| 10 to 20 min | +9.0 % | -7.3 % | 2,585 -> 2,106 s |
| over 20 min | +6.7 % | -3.5 % | 3,275 -> 2,873 s |

The medians agree within 1 to 3 % in every band: free flow is right. Meso misses the congested
tail of the 08:00 peak, most for the longer trips that cross the most far roads: a point queue
discharging at 0.5 veh/s a lane at an unsignalled end flows faster than a minor approach or a turn
against traffic does in micro, so queues rarely spill back where micro jams. The mean travel time
passes; GEH in the second hour does not, so `farField` stays `'micro'` by default.

### Calibration

Each car takes its own time of a far road's exit: one lane's discharge for its movement's class
(signal per green second at a green share of 0.5, minor approach, turn against traffic, straight,
right) over the lanes that lead its way, or the road's own rate where that is higher (round 2).

The class rates were measured in micro (scratch counters, not committed): departures from lanes
with three or more cars within 25 m of the line, per second of such a queue, 07:00 to 08:30.

| class, veh/s a lane | counted always | only while the exit lane has 10 m free | the same, stricter departure rule (round 1's run) |
|---|---|---|---|
| signal (per green s) | 0.22 | 0.27 | 0.19 |
| minor approach | 0.07 | 0.11 | 0.08 |
| turn against traffic | 0.08 | 0.13 | 0.07 |
| straight | 0.06 | 0.12 | 0.12 |
| right | 0.08 | 0.17 | 0.12 |

They are far below a priority road's saturation flow (about 0.5 veh/s a lane): a queue of three
at the line in micro is a queue held by gaps and conflicts, not one discharging, and micro carries
more than 430 veh/h (0.12 veh/s on one lane) on 2,590 busy roads in the 08:00 hour.

| round | exit rates | mean travel time | GEH < 5, 07-08 | GEH < 5, 08-09 | arrivals by 09:00 (micro 34,547) | speed at 08:15 |
|---|---|---|---|---|---|---|
| 0 | 0.5 a lane, halved at signals | -5.2 % | 92.1 % | 70.0 % | 36,357 | x4.8 |
| 1 | the measured class rates | +44.1 % | 73.5 % | 54.9 % | 26,563 | x2.8 |
| 2 | each road's busiest 5 minutes in micro, at least the class rate (round 1's stricter rates) | +29.2 % | 84.0 % | 62.6 % | 29,686 | - |

Round 0 is too free and rounds 1 and 2 too tight; none meets the acceptance (mean travel time
within 10 %, GEH < 5 on 85 % of busy roads in both hours), so `farField` stays `'micro'` by
default and the region opens with it off. Speeds in rounds 1 and 2 are not comparable with round
0's: the machine was shared more by then (the micro rerun ran at x2.6 at 08:00 against x3.9
earlier).

Why round 2 still jams: a road's busiest 5 minutes in micro is its demand, not its capacity, on
every road micro never saturated. Most roads are quiet (the 5-minute peak's median is 0.023
veh/s a lane, its 99th percentile 0.28, none above 0.5), so the class rate is the floor that
binds almost everywhere, and a point queue with an exit slower than the road's real saturation
flow builds queues out of the bunched arrivals micro lets through. The hourly peak times 1.25
(the estimate without the rerun) is lower still: its median is 0.47 of the 5-minute peak.

What would be next, not tried (lead: no third round): saturation flow (about 0.5 a lane, halved
at signals) on every road micro did not saturate, and the road's own peak only where micro had a
standing queue (its `maxQueue`), so the capacity binds only where micro binds.

The focus follows the camera (`src/sim/focus.ts`): the view on the ground (in 3D the canvas
corners' rays on the ground plane, at most 6 km from the target) plus 2 km, on the walk detail's
1 km cells, held while the view plus 1 km stays inside it. Moving it re-marks the roads in
place; cars change over at their road's end. Over three panning runs on the 5 x 5 grid with the
focus jumping every sim second (sometimes to none), 11,710 changes between lanes and queues lost
or doubled no car and no trip (`tests/sim/T523-handover.test.ts`). Roads within 300 m of an
airport's airside stay in the lanes.
