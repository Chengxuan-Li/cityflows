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

Two step rates (`multiRate: 'core'`, section 7, off by default) step the far roads every second
step: 17 to 21 % less CPU from 07:30 to 08:05 (x4.07 to x4.34 at 08:00 against x3.30 to x3.39),
within the far field's accuracy gates. The region's showcase gate runs as the app opens it, in a
fast tier to 07:45 and the whole morning nightly (section 6).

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

## 5. Further exact changes (2026-12-14)

From the 08:00 profile on 3726b7d1 (x3.5 at 08:00): routing self time 33.3 % of the CPU, of it
planLane's reachability checks 10.3 %, the parking choice's routes 8.0 %, reroutes 5.2 %, the mode
choice's car routes 4.3 %; the landmark bound 9.4 %; prepareTravel's own time 12.3 %.

| commit | what | evidence |
|---|---|---|
| 9bddd474 | planLane keeps its fallback candidates and checks reachability only when it takes the fallback (the alternate won 124,849 times to 08:03, the fallback 11,671) | planLane's reachability 10.3 % -> 0.9 % of the CPU |
| 401093b0 | the landmark distances in one array a direction, laid out by road (`r * count + i`), so a bound reads two short runs instead of 16 arrays | routing micro-bench (1,000 region car requests, 5 rounds interleaved, warm-up excluded): median per request 2,160.6 -> 1,943.0 us (-10.1 %), every round's candidate below every round's base; the landmark bound 9.4 % -> 4.0 % of the CPU |

Both give the same state to the bit (the six hash places, and the region's hashes to 08:05).

End to end the machine's run-to-run spread (about 10 %, and up to 20 % between lock holds) is as
large as one change's gain, so the speed runs below are base and candidate interleaved and report
the step's process CPU time per simulated second next to the wall-clock speed. At 08:00 on
401093b0: about x4.0 to x4.5 (230 to 250 ms of step CPU a simulated second); x5 needs at most
about 200 ms.

Not kept, measured or reasoned:

- The parking choice's capacity checks (item 2): 25,027 choices to 08:03 tried 3.27 M facilities,
  99 % of them failing cheaply; nothing to gain.
- Reusing planLane's lane plans across steps (item 3): no reuse is exact.
- A memo of `tailPast(lane, 0)` within a step (item 4): 0.4 % of 100.6 M calls hit.
- The tail search on flat typed arrays (option 2): two interleaved pairs, CPU per simulated second
  summed over 07:30 to 08:05, base 1,407.5 / candidate 1,502.7 and base 1,767.1 / candidate 1,707.9:
  a wash, below what the machine resolves end to end. A static walk tree per lane (option 1) adds
  nothing to it: with `rearM` 0 the search almost never goes past the first lane.

### Where the 08:00 step goes now (401093b0)

Of the CPU profile (8.3 % of it the profiler's own): prepareTravel and what it calls 34.5 % (the
tail search under `leaderOf` 6.9 %), routing 22.6 % (the parking choice at departure 7.5,
reroutes 4.9, the mode choice's car routes 4.0, walk routes 1.7, resuming a parking route 1.5),
lane changes 9.5 %, commit 6.0 %, signals 2.9 %, parking advance 2.2 %, walkers 1.8 %.

### Route prefetch on spare cores (costed, parked)

Routes for departures computed ahead in a helper worker against the link costs' version (which
changes every 60 simulated seconds), taken only if the version and the request match: exact by
construction. Results are posted, not shared, so the page needs no cross-origin isolation.

Hit rates, counted 07:00 to 08:15 (401093b0's state, hashes identical):

| routes | calls | in their departure's cost epoch | in an epoch's first second | estimated hit |
|---|---|---|---|---|
| mode choice, car (cache misses) | 25,552 | 96.5 % | 5.0 % (departures bunch on the minute) | about 90 % |
| walk (cache misses) | 28,514 | do not depend on cost | - | about 100 % |
| a release at an origin | 28,579 releases, 3.25 M route calls | 31 % (91 % leave the queue over 0.5 s late) | 1.6 % of the calls | - |

A release averages 113 route calls: 89 % take one, and a few parking choices route to very many
candidates, which ones depending on the lots' state at the release, so they cannot be prefetched
exactly; queued departures would need routing again at every cost update. Estimated gain at 08:00:
about 7 to 11 % of the step (the mode choice 3.6, walks 1.7, releases 2 to 6, less 0.5 to 1 for
the transfer).

A routing-only helper's state for the region, after a full GC (the fields routing reads, the same
1,000 routes run, results identical to the full city's):

| | V8 heap | ArrayBuffers |
|---|---|---|
| as read: the subset of the compiled city plus the class graph, landmarks and caches | 231 MB | 15 MB |
| of it the parking facilities' whole source objects (routing reads only `mappedPortals`) | 112 MB | |
| connectors (209,353) | 35 MB | |
| `index` (routing reads only `index.road`) | 26 MB | |
| roads, lanes, movements, nodes | 43 MB | |
| trimmed to what is read (estimate) | about 95 MB | 15 MB |
| on a typed-array graph posted once (estimate) | about 15 MB | 25 to 35 MB |

In the page every worker's heap counts against the tab's one pointer cage, whose margin on the
street-zoom path was close to nothing, and the gain straddles the 8 % bar: parked (lead,
2026-12-14). The way back to it is the typed-array graph (routing reading typed arrays instead of
the compiled city's objects, about ten files, bit-exact), then the mode choice's and walk routes
first (about 5 %, no queue logic), and releases only after timing how much of their routing is in
the multi-candidate choices.

## 6. The region's showcase gate (TASK-258), split in two tiers

The showcase gate runs each panel place 07:00 to 10:00 at 0.15 persons a counted resident and
asserts the drain: at most 3 gridlocked, no stalled head, no unroutable trip, no visit adds
1,800 s (seven assertions in `tests/showcase-gate.ts`). For the region that made 125,768 persons
over the whole square. The archive the app opens holds 45,238 (0.054 a resident since
2026-12-12), so the gate tested a demand 2.8 times what anyone sees, could not pass its own first
assertion, and was killed at 31.7 min, past the city tier's 15.

Decision (lead, 2026-12-14, option c): the region's gate runs the place as the app opens it.
`showcaseMorning(id, { asOpened: true })` opens the archive with the walk graph on the opening
detail, takes `project.scenarios[0]` and `project.population` (passed to `probeMorning` as its new
`demand`), so the gate follows any later change to the region's demand. Only the region uses it;
the other places keep the 0.15 rule. The observer reads `TrafficEngine.waitingS(id)`, which gives
`inspect(id)?.waitingS` without building the detail; it had been the gate's bottleneck and is now
about 0.5 % of the run.

The whole morning, timed once under the lock (`gate-time2.ts`, as opened):

| sim | wall | driving | aircraft movements |
|---|---|---|---|
| opened and compiled | 60.5 s | | |
| 07:15 | 166 s | 1,942 | 0 |
| 07:30 | 275 s | 3,517 | 0 |
| 07:45 | 468 s (7.8 min) | 6,305 | 0 |
| 08:00 | 774 s (12.9 min) | 9,656 | 0 |
| 08:30 | 1,713 s | 12,979 | 3 |
| 09:00 | 2,427 s | 8,511 | 6 |
| 09:30 | 2,695 s | 2,599 | 11 |
| 10:00 | 2,750 s (45.9 min) | 549 | 12 |

At 10:00: 45,238 persons, 40,516 completed, none failed, the seven assertions pass. Small window
runs (about 2 core-minutes) overlapped it from 20:00 to 20:11Z, so the walls may be a little high.
The timing script counted train runs from the transit list, which holds only the runs that carry
riders (and buses): the region's two lines are mainline runs with no stops, never on it, so it
read 0. The gate counts the runs on the rail network instead (`snapshot.rail.trains`; 20 runs in
six minutes on a window). The timetable runs both lines every 6 min from 00:00:38 and 00:03:41.
EDHL's generated day (seed 1) has its first movement after 07:00 at 08:01:04, an arrival, after
four departures before 07:00: so the fast window sees no aircraft by construction.

In this tree (on 401093b0), test:city's freshness tests for the region's windows fail (`luebeck-region-w0-0`
and others are stale: their rebuilt `city.json` differs). That is pre-existing, not this change's,
and fixed in 06802734 (fresh windows, only the context layer changed). The showcase test reads
the region's own archive, not the windows.

| tier | where | window | checks | wall here |
|---|---|---|---|---|
| fast | test:city (`bundled-cities.city.test.ts`) | 07:00 to 07:45 | the seven, trains run | 7.8 min |
| long | test:traffic:region (nightly Full, after test:traffic) | 07:00 to 10:00 | the seven at the drain, aircraft move | 45.9 min |

The fast window is the latest quarter hour that ran in at most 8 min here (CI's four cores are
slower, against a 10-min aim). The Full workflow's step has `timeout-minutes: 90`, at least 1.5 times the
measured whole morning (68.8 min). No bus check: the gate runs no road buses.

## 7. Two step rates: the far roads at 0.2 s (option 5b, `multiRate: 'core'`, off by default)

Behind `simParams.multiRate: 'core'` (off by default; off, the engine hashes as before), the
roads the walk detail's far set holds (`farRoads`: outside the detail and its one-road margin,
its junction groups and the airside) step every second step, 0.2 s at a time; the rest steps
every step. On a coarse segment `prepareTravel` and `proposeLaneChanges` skip the odd steps; a
car steps 0.2 s only if it last stepped exactly two steps before (`lastStep`), so a car new on a
coarse road, or back from a fine one, takes 0.1 s first: without that rule, cars arriving on a
coarse road changed speed up to 2.96 m/s² (the grid test's limit is micro's 1.5). A movement is
coarse only when both its roads are. The coarse set follows `patch` (a walk detail move).

CPU a simulated second, the region from the opening, interleaved under the lock (base: the same
tree, flag off; its hashes are the reference's):

| pair | 07:30 | 07:45 | 08:00 | 08:05 | sum 07:30-08:05 (8 marks) |
|---|---|---|---|---|---|
| 1, base then core | 89.7 / 76.0 | 171.8 / 152.7 | 289.4 / 213.3 | 293.8 / 210.1 | 1,569.6 / 1,236.9 (-21 %) |
| 2, core then base | 117.3 / 98.2 | 204.4 / 171.2 | 295.2 / 236.0 | 304.0 / 250.3 | 1,735.4 / 1,439.5 (-17 %) |

Base / core in each cell. At 08:00 that is x3.39 against x4.34 (pair 1) and x3.30 against x4.07
(pair 2). Completed to 08:05: 11,638 against 11,563 (-0.6 %). Core's hashes repeat exactly from
run to run (pair 1, pair 2 and the accuracy run agree).

Accuracy against micro (the cached 07:00-09:00 reference, `bench/far-field-accuracy.ts`), the
gates the far field failed (section 4):

| | bar | core |
|---|---|---|
| mean travel time, 32,916 trips both completed | within 10 % | +0.4 % (by free-flow band -0.1, +1.5, +0.2, -0.4 %) |
| GEH < 5, roads with 50+ veh/h, 07-08 | 85 % | 99.8 % of 6,654 (R² 0.993) |
| GEH < 5, roads with 50+ veh/h, 08-09 | 85 % | 92.8 % of 9,084 (R² 0.968) |
| completed to 09:00 | | within 0.3 %, but trips over 20 min free flow -2.2 % (2,890 against 2,954) |

The long trips' -2.2 % is the 09:00 cut-off, not slower long trips: 420 complete in micro only
and 356 in core only (net -64), nearly all departing in both runs between 07:45 and 08:30 and
arriving within 8 to 9 min of 09:00. Of the long trips both completed, those departing before
08:00 are about 2 % faster in core and those after about 2 % slower (a set biased to the quicker
ones), well inside the 10 % gate. The lead skipped a run to 09:30 to settle it.

Boundary checks. The grid test (`tests/sim/T523-multi-rate.test.ts`, the middle cell fine, the
rest coarse, 1,300 trips): trip counts conserved and snapshot ids unique every step; no overlap
(0 m both); worst acceleration 1.5 m/s² both, worst braking -97 against micro's -139 m/s²;
1,088 completed both. On the region, every step from 07:55 to 08:05 (4,799 steps; fine / coarse):

| check | micro | core |
|---|---|---|
| driving, queued and failed against the run's accounting | exact | exact |
| duplicate ids, driving cars off a lane | 0, 0 | 0, 0 |
| overlapping pairs | 0 / 0 | 0 / 0 |
| worst braking (m/s²) | -401 / -378 | -399 / -184 |
| speed changes harder than -9 m/s² | 33,083 / 22,312 | 33,826 / 18,053 |
| worst acceleration (m/s²) | 1.5 / 1.5 | 2.67 / 3.0 |
| speed changes over +2 m/s² | 0 / 0 | 3 / 513 |

Micro's hashes there equal the reference run's, so the checks do not touch the engine. The
acceleration was a defect: every one was a car put back on a coarse road from outside its own step
(out of a lot or a connector) whose last step on it, before it left, lay exactly two steps back,
so its first step took 0.2 s for time it was not there. A coarse car now takes 0.2 s only if it
stands where its own last step left it (`stepPos`). On a 3 x 3-cell window that reproduced it in
14 s, worst acceleration is 1.5 / 1.5 again with none over 2 m/s²; the region rerun from 07:55 has none over 2 m/s² either, worst 1.5 / 1.5 (fine / coarse), with counts exact, no overlap and 11,564 trips completed as before.
Braking: micro's -400 m/s² is its own (cars that first see an ungranted line on a short link, and exits found blocked at the line; the brake-lookahead branch takes it up), and
core brakes no harder.

Snapshot cost. In the timed pairs, which called `snapshot()` ten times in 5 simulated minutes,
core's vehicle loop took about twice micro's (8.65 against 3.14 ms at one mark). Called every step,
as the page calls it every frame (the boundary runs), core equals micro: at 08:00 a median of 7.49
against 7.52 ms, fastest 5.71 against 5.82, vehicle loop 4.12 against 3.70; at 08:05 the vehicle
loop 3.07 against 4.01. Profiles of 60 vehicle-only snapshots have the same shape in both (the loop
itself about 61 %, `pointAtDistance` about 20 %, `headingAtDistance` 4 to 7 %), and no per-car cache
keyed on the current step lies in the path. The pairs' doubling is most likely the JIT state of a
rarely called function, not core's work; that is not proven. The default stays off (lead) until
the snapshot is equal or better, which it is in the regime the page uses.

## 8. Phase E: the page's baseline, and a far field that did not start

M2 (region-perf, headed, region to 08:00, `--far-field meso`) measured micro, not meso: in 122 s of
the worker's profile the far field's hand-overs took 5 ms, and no queue function ran. Two ways the far
field can fail to start in the page are now covered (below), but neither was the cause. M2b applied
the change (`busyAtCall` false, `farField: 'meso'`) and still queued no car.

- **The store drops the change.** `perform` in `src/ui/store.ts` returns without a word when the
  store is `busy`. Most likely the bench's `setSimParams` came in while the page was busy and the
  scenario kept `farField: 'micro'` (M2b logs `busyAtCall` to confirm it). The bench hook now waits
  for a free store and throws unless the parameters were applied.
- **The walk detail comes later.** The engine took its far-field focus at load only; a walk detail
  patched in after a load without one left the far field off for good. A patch now gives it the focus
  when neither the load nor the camera has set one (`tests/sim/far-field.test.ts`).

`perform` dropping actions while busy is a bug beyond the bench (a separate small fix). The actions it
can drop: edits (commit, undo, redo) and test-walker changes, `generateLines`, `open`, `loadProject`,
`save`, `regenerateDemand`, `setModeChoice`, `setSimParams`, `exportData`, `control` (play, pause,
step, restart) and `setSpeed`. The controls a person uses are disabled while busy (the commands and
shortcuts check `!busy`; the toolbox, export menu and sidebar too), so a click is lost only when it
races the flag within a frame. The callers that do not check are code:

- **The 3D switch.** `map-view.tsx` pauses a running clock before the 3D build (TASK-523, the heap
  guard) and plays it after. While the store is busy the pause is dropped, but `.finally` marks the
  clock paused anyway. The build then runs beside a running simulation, which is what the guard exists
  to prevent, and the play afterwards can be dropped too, leaving the clock stopped.
- **The test and bench hooks** on `window.cityflows` (`setWalkers`, `setSimParams`, `commit`).

### The cause: the whole region in view made the whole region near

A trace in the page (region-perf, `--far-field meso`, logging `farFieldCounts`) showed:

| moment | far roads | focus cells | queued |
| --- | --- | --- | --- |
| right after the restart | 0 | 1400 | 0 |
| 2 s on | 0 | 1400 | 0 |
| 07:05 and 07:06 | 0 | 1400 | 0 |

The page sets the focus from the camera (`setSimFocus` → `nextFocus`): the view plus 2 km. The bench
opens on the whole region, so the focus covered all 1400 cells and no road was far.

**The rule now** (`src/sim/focus.ts`; per axis):
- The focus is the view plus a margin: (4 km − view side) / 2, held between 0.5 km and 2 km, then
  widened to whole 1 km cells.
- A view wider than 3 km is cut to a 4 km focus around its center.

So a street-level view keeps at least 0.5 km of lanes past each edge, and no queued car is ever on
screen. Only a zoomed-out view shows queued cars, drawn on their exit lanes. The hysteresis band (the
keep zone) is 1 km past the view, or the margin when that is smaller. Tests in
`tests/sim/focus.test.ts`:
- a whole-region view leaves far roads;
- street-level views of 300 m to 3 km keep the margin, and no far road reaches into the view.

### Queued cars keep apart

Queued cars on one exit lane used to stand on top of one another: the queue spread them by rank over
all of a road's lanes, not per exit lane. Now each car, in queue order, stays at least a car length
plus 2 m behind the car before it on the same exit lane. This is the queue's own position, not only
the drawing: a car leaves for the lanes exactly where it was drawn.

**Spillback.** A car joins a far road's queue only when two things hold: the queue has room, and its
exit lane there has room at the start, so the last queued car stands at least its own length plus 2 m
in. Otherwise the car waits where it is: at its line or the movement's end (from the lanes), or in its
previous queue (a hop from queue to queue). A full lane thus holds the cars before it, as real
spillback does, and a queued car always stands on its own exit lane.

The gridlock rule still moves a waiting queue head on after `gridlock.respawnS`, room or not, so a
ring of full queues drains. Such a forced join can put a car on another's tail. Those overlaps are
accepted: queued cars are on screen only in a zoomed-out view, where every car is a dot.

Tests (`tests/sim/far-field.test.ts`):
- a full far lane: no overlaps, no pair closer than the spacing, first in first out on each far lane,
  and cars change between queue and lanes within a metre plus a step at their speed;
- a ring of four full queues still drains;
- the existing hand-over test passes unchanged.

The far field's counts (`farFieldCounts`, logged by `bench/region-perf.ts` per bin): `drawnOverlaps`,
`drawnTooClose` (closer than the spacing), `fullLanes`, and `joinedFull` (joins without room, forced
or late).

With meso off nothing changes: the six hash places are identical to the branch base. Meso-on runs do
change, because queued cars now leave later and from other positions.

### The camera's focus in the page

Three more ways the camera's focus failed to reach the engine (M2c and M2d ran at the walk detail's
7 x 7 cells; their numbers are labeled "focus 7 x 7"):
- **Before the walk detail.** `setFocus` returned when the place had no walk detail yet. The page loads
  the region without one, so a focus sent at the load was dropped, and the engine took the walk
  detail when the patch brought it. The focus is now kept and applied when the detail comes.
- **Hysteresis over the cap.** `nextFocus` could keep a current focus wider than the cap. A focus over
  `FOCUS_MAX_M` plus the one cell the snap adds is never kept now (`tests/sim/focus.test.ts`).
- **A load in the same worker.** The bench turns the far field on, which makes the scenario stale,
  and its restart loads the engine again. The worker drops the camera's focus on a load, but the
  store still had it as sent, so every frame found it `unchanged` (M2e: frames drawn, focus 4 x 4 in
  the store, 49 cells in the engine). The store now forgets the focus it sent after that load, and
  the next frame sends it (`tests/sim/focus-store.test.ts`). An edit and restart in the app lost the
  focus the same way.

The page sends the focus from its frame loop. Chrome on Windows stops the frames of a window that
other windows cover, so a headed bench window behind others never refocuses. `bench/region-perf.ts`
now launches without that (`--disable-features=CalculateNativeWinOcclusion`), reports whether frames
are drawn, logs the store's last focus calls (`window.cityflows.focusTrace`), and stops when the focus
is over the cap. A hidden tab does not refocus either; its first frame when shown sends the focus.

