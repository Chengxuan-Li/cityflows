# A whole day of car traffic in the tiled view, and the day wrapping at midnight (TASK-587)

Status: test version on `task/587-day-traffic`, A2 round 4. Nothing pushed or merged. The tiled
page shows a day's traffic from a release whose traffic pack is a day's (the test root
`a2\r2\587\tiles\a2-lite`); a pack of a window (the morning, the Lübeck region) plays as before.

## What the owner asked

"Could you run the simulation for a 24-hour period, not starting with 0 hours, but sometimes it's
like 7 AM or something that we had previously, for both traffic simulations and also railway
timetables and aircraft movements at FRA". Read with the lead: cars at every time of the day, the
day wrapping past 24:00 without a seam for cars, trains and aircraft, the page still opening at
07:50, any time reachable in seconds, and the page fetching only the hours it needs.

## Decisions

- T1. **A replay, not a live run.** The core runner (`core-run.ts`, the cell model) runs the day
  offline and the page replays it. A live run cannot reach an hour in seconds: the morning ran at
  about 7 s a simulated hour in the worker, and a seek back started again from 07:00. Saving the
  runner's state at times (the cell model's heaps, FIFOs and banks) would have meant a state
  format for `src/sim/cells.ts`; keyframes need none, and replaying them costs the worker little.
  Trains and aircraft are replays already (TASK-578, TASK-579). As before, the traffic does not
  depend on what the page loads or shows.
- T2. **A synthetic weekday** (`src/demand/day.ts`): the morning pack's persons (the regional
  demand: 5 % of the residents, the zones of `a2-boundary-parts-261215.geojson`, the same work
  places) get their whole day by purpose:
  - Work, for 80 % of the persons. They leave home at an hour of the work profile (peak 07:00 to
    08:00), work a full-time day (72 %, 9 h ± 0.9 h, leaving home to leaving work) or a part-time
    day (5 h ± 1 h), and go home.
  - On the way, a school escort (10 % of the workers). On the way home, a stop to shop or for an
    errand (25 %). From work, a trip out and back in the day: business, lunch or an errand (30 %).
    In the evening, a leisure tour from home (20 %).
  - The others (20 %, and anyone without a work place) make one home-based tour (92 %) and a
    second one (55 % of those): shopping 38 %, errands 27 %, leisure 25 %, escort 10 %. Each
    leaves at an hour of its purpose's profile while they are at home.
  - Places are drawn among their kinds (school, retail, retail and other, other and retail) by
    attraction times `exp(-d / scale)` within four scales (2.5 to 6 km) of home, or of work for
    the trips out from work. A leg no car can serve (`servedTrips`) drops the tour, or the stop.
  - Every trip is a car trip, as in the morning (99.7 % of its persons drove). A trip past 24:00
    is a trip of the same day's night.
- T3. **The shape of the day** is that of the weekday curve of the German national travel survey:
  Mobilität in Deutschland 2017 (infas, DLR, IVT and infas 360 for the Federal Ministry of
  Transport, Ergebnisbericht, 2018/2019), the trips by the hour they start over a weekday. Low
  at night, a morning peak at 7 to 8, a plateau over the middle of the day, and the day's peak at
  16 to 18, falling through the evening. `WEEKDAY_PROFILE` is hand-shaped to that curve, not its
  published values, and the purposes' profiles are tuned so the day's trips follow it. On the test
  region the trips correlate 0.98 with it; on A2 0.98 (the table below).
- T4. **The run wraps.** The run starts at 00:00 and drives the trips leaving before 03:00
  (`--seam 3`) twice, then and a day later. The first copies only warm the network up. The day
  shown is every other trip, and those copies, run on to 07:00 the next day (`--tail 4`) until
  they arrive. A trip's place at clock time `t` is its place at run time `t` or `t + 24 h`, so
  every time of the day, midnight included, shows the cars on the road then. A trip over midnight
  or over 03:00 goes on with its own keyframes. The congestion before 03:00 comes from the
  warm-up rather than from the previous evening; at that hour the roads are nearly empty.
- T5. **Congestion by the hour.** The routes' congestion passes (method of successive averages,
  four passes, `assign.ts`) weigh each cell and each exit by the clock's hour (24 bins) of the time
  a record asked to enter. A trip is routed on the weights of its departure's hour. A day-long
  average would give the night's trips the peak's detours.
- T6. **Keyframes** (`day.ts` `createKeyframes`, `dayPaths`). Each shown trip's covered free-flow
  time along its route (as the runner places it, `CoreRunner.sample`) is sampled every second. A
  keyframe is kept where a straight line from the last would miss a sample by more than 0.25 s of
  free-flow time (`--tolerance`): some 3 to 9 m at 50 km/h to 130 km/h. A wait (at a cell's exit,
  or before a cell it is to enter) is a flat stretch between two exact keyframes. The first
  keyframe is the departure, with the start of its first road driven; the last is the arrival.
- T7. **The files** (format change, additive):
  - The pack's `core.bin.gz` is the day's network, kind `cityflows-tiled-day` (tiled format 2):
    each road's free-flow time (Float32) and the cell it drives in as a record (-1 on the corridor,
    by an airside), the cells' neighbours and hulls, and in its meta the car window (0 to 24 h),
    the slice length, the seam, the sampling, the trips and the trips departed and arrived since
    midnight before each slice.
  - `day/<k>.bin.gz`, kind `cityflows-tiled-day-slice`, one per quarter hour of the clock
    (`--slice 900`, 96 files): each trip on the road in the slice, by id. It holds the part of the
    route the trip drives then (from the road it is on at the slice's start to the one after the
    road it is on at its end, delta and zigzag varints), its keyframes in the slice and one either
    side (tenths of a second from the slice's start and of covered time from the sub-route's
    start, varints), its flags (the route's first road, its last, departs, arrives here) and its
    lag (departure less the slice's start plus the covered time at its sub-route's start, for the
    delay).
  - `manifest.json` adds `day` (slices, seam, tail, sampling, the trips, the warm-up, the
    keyframes, the demand by purpose, the hourly shares against the profile) and `run.seamS`.
    `map/` and `cells/` are as before (the same bytes as the morning pack's: all 5,876 files).
  - A release lists the pack as before (`join.traffic`); `release.ts` reads `day/` from it like
    `map/` and `cells/`, and `bench/tiles-pack.ts` copies `day/` into a release.
  - Quarter hours, not hours: at the peak an hour of the day is 6 MB, and the first
    load would wait for all of it.
- T8. **The worker replays** (`worker.ts`). It tells a day's network from a core by its kind. It
  asks the page for the slice of its time and the next (`want`); the page reads them from its one
  source and hands them over (`slice`), as it does the core (TASK-584 F1). It keeps those two
  decoded and lets the rest go. The time runs over the whole day and wraps at midnight. A seek
  takes the time at once and its snapshot goes out when its slice is in. While the next slice is
  not in, the time waits at the edge of the slice it has. The snapshots carry the same records
  as before (each car's road, share along it, next road, cell, waiting, delay), placed by
  `sliceRecords`; puppets and the 3D cars draw them unchanged.
- T9. **The day clock** (`day-clock.ts`): a window of the whole day is the car run's at every
  time, and the clock follows it across midnight, where both wrap; a seek is needed only when the
  clock is set. The corner's "Car traffic runs HH:MM–HH:MM only" cannot show for a day's pack.
  While a seek reads its slice it says "Loading the car traffic at HH:MM…".
- T10. **Trains wrap already.** The trains' model shows a trip at clock time `t` or `t + 24 h`
  (TASK-578). Checked on the live release's day: of the 156 trains at 23:59:59.9, all 156 go on at
  00:00 (160 then) and none moves more than 10 m; at 03:00 13 of 13, at 12:00 320 of 320.
- T11. **The aircraft did not wrap; now they do at midnight, and their seam is at 03:00.** The
  airport's day (TASK-579, seed 2, 850 movements) ran from 00:00 to 24:00. At 23:59:59.9 it had 56
  aircraft and 27 ground vehicles; at 00:00, 51 other aircraft (the schedule's carry-ins, placed at
  stands at the start: none of the same registration, 20 at the same place) and 2 vehicles.
  `bench/fra-flight-day.ts --wrap 3` runs the day 3 hours past 24:00 and writes the clock's hours
  00 to 02 from the run's hours 24 to 26, their keys a day earlier. Run again on the same command
  (`--seed 2 --daily 850 --rederive-codes --wrap 3`, 83 min):
  - hours 03 to 22 are the live day's files byte for byte; hour 23 differs only in that its
    tracks now go on past 24:00;
  - at midnight the same 56 aircraft (same registration, same place) and 27 vehicles go on;
  - at 03:00, inside the curfew (23:00 to 05:00) and at the cars' seam, the evening's 56 parked
    aircraft give way to the 51 carry-ins (20 places in common) and the 27 vehicles to 2 (19 of
    them are the day's stuck vehicles, `ground.stuck`).

  Taking the 03:00 seam out needs the sim to park each overnight pair's two halves as one
  aircraft (its carry-in at the stand where its carry-out ended, with its registration), and the
  ground vehicles to go home in the night: changes to the flight operations and the ground
  vehicles, another feature's, left to the lead. The jet bridges were docked again on the new day
  (`bench/fra-jet-bridges.ts`: 170 dockings by 16 bridges, at most 10 docked at once; 2.97 kB).
- T12. **The view's cars first** (TASK-734, format change, additive). Since TASK-726 the traffic
  waits for the view's geometry, and the network (4.7 MB) and two slices (3.4 MB) followed whole
  before the first car. A day's join now also holds `parts/` (`day.ts`, the format in its
  comment), by blocks of 4 by 4 map tiles (8 km): a head (the network's meta, the cells'
  hulls and neighbours, which blocks each slice has; 0.23 MB), each block's roads, each slice's
  counts (departures and arrivals by tenth of a second) and each slice's pieces of trips by
  block. A piece is a run of a sub-route's roads in the block with one road before and two
  after, the keyframes while it can be on them, and the covered time at its start as the whole
  slice sums it (a double), so it places a car exactly as the whole slice while the car is on
  its own roads, and none else.
  - The page sends the head and the blocks of the map tiles it wants (`view`); the worker asks
    for those blocks' roads, the slice's counts and its parts, shows the cars once they are in
    (the counts the whole slice's), then the whole network and slices as before; the parts go
    when the whole slice is in. A hash waits for the whole slice; the time does not run into a
    slice before it is in whole. A join without `parts/` is read as before, and a page before
    this one reads the new join (its other files are unchanged).
  - `bench/day-parts.ts` adds the parts to a built join (A2's: 16,624 files, 200 MB); `--day`
    builds write them; `bench/tiles-pack.ts` copies them. The manifest counts them
    (`day.parts`) without listing them: it is read before the view.
  - Measured on the home line (50 Mbit/s, 40 ms; `a2/r2/726/tools/load-probe2.mjs`, two runs
    each, A2's join of TASK-718): from the view complete to the first cars 3.8 to 4.0 s before,
    1.1 to 1.2 s after at the opening view, 2.2 s (from 3.9 to 4.0) at the Hauptwache, 1.6 s
    (from 3.7 to 3.8) at mid zoom; the traffic's bytes before the first cars (map tiles too,
    the manifest aside) from 8.8 to 9.2 MB to 1.8 to 2.0 MB, 4.0 MB at mid zoom (8 blocks). The
    rest of the gap is the main thread (a shader's link of about a second). The parts of all
    96 slices, against the whole slices at 94,750 times (a step through each slice, its ends,
    keyframes' times and just about them), give the same cars (every field), those of every
    third block alone (read with only their own roads) the same cars on their roads, and the
    same counts.

## Measured

The build (lab server, 64 cores, shared with two other agents), with the command in the task
note: open 510 s, compile 1,197 s, the demand 79 s, the routes and passes 4,994 s (36 routing
workers; the passes routed 413,784, 206,916, 137,425 and 103,112 trips), the last run with the
keyframes 576 s, the slices 150 s, gzip 28 s: 117 minutes, peak RSS 91 GB.

The day: 129,126 persons make 413,784 car trips (work 133,405, home 158,691, errand 50,191,
leisure 29,203, shopping 29,100, escort 13,194); 4,861 have no route; 408,923 are shown, and
3,497 more warm the run up. Every shown trip arrives before 07:00 the next day; travel 1,161 s on
the mean, 2,268 s at the 90th percentile. The congestion passes moved neither: the day's
peak (07:00 to 08:00, 7.8 % of the trips, 20,600 on the road in its busiest quarter hour) is
gentler than the morning pack's (127,212 commuters leaving 08:00 ± 30 minutes, 28,837 on the road
at 07:50), so the cells stay at the low end of their curves.

| Hour | Slice files, MB gz | Departures, share | Profile |
|---|---|---|---|
| 00 | 0.50 | 0.5 % | 0.4 % |
| 03 | 0.09 | 0.1 % | 0.1 % |
| 07 | 6.05 | 7.8 % | 8.1 % |
| 08 | 6.02 | 6.9 % | 6.7 % |
| 12 | 4.36 | 6.0 % | 6.7 % |
| 17 | 6.01 | 7.5 % | 8.3 % |
| 20 | 3.23 | 4.0 % | 3.0 % |
| 23 | 0.96 | 1.1 % | 0.6 % |

The pack: 205.4 MB in all: the network 2.41 MB, the slices 78.8 MB (the largest, 07:45, 1.67 MB),
`map/` 22.3 MB and `cells/` 101.9 MB as before. The morning pack was 159.9 MB (its core 35.7 MB).

The page (headless Chromium on the shared RTX A5000, ANGLE D3D11, 1600×900, frame cap off; the
base build ecce8c7e on the live release and this branch on the test root, back to back, the same
poses, 299 frames each, the clock paused):

| | Morning pack, base | Day pack, this branch |
|---|---|---|
| Download to open at 07:50 | 35.7 MB core | 2.41 MB network + 3.28 MB (two slices) |
| Decoded in the worker at 07:50 | 117 MB (the core's arrays, before the runner's) | 34.2 MB (two slices) |
| Core read and decoded | 851 + 808 ms | 244 + 31 ms |
| Traffic ready after the core | 2,826 ms (warmed up from 07:00) | 443 ms (the first slice) |
| Cars at 07:50 / 12:00 / 17:30 / 23:30 / 00:10 | 28,837 / none / none / none / none | 12,449 / 6,278 / 10,366 / 1,365 / 1,000 |
| Going to 12:00 / 17:30 / 23:30 / 00:10 (cars shown) | not possible | 324 / 369 / 513 / 151 ms, 2.1 / 3.0 / 0.4 / 0.3 MB |
| Going to 07:44 (inside the morning) | 3,858 ms (run from 07:00) | 77 ms |

Frame times, median / p95 / worst (ms):

| Pose and time | Base | This branch |
|---|---|---|
| Opening pose (8.68 E 50.11 N, 1 px/m), 07:50 | 26.5 / 39.0 / 48.7 | 23.0 / 31.5 / 41.6 |
| Opening pose, 17:30 | 27.5 / 43.6 / 49.4 (no cars) | 27.1 / 42.9 / 50.0 |
| Central Frankfurt (1.2 px/m), 07:50 | 27.1 / 42.2 / 50.0 | 23.6 / 32.3 / 45.4 |
| Central Frankfurt, 17:30 | 26.0 / 32.5 / 44.8 (no cars) | 25.6 / 33.3 / 46.7 |
| Frankfurter Kreuz (0.8 px/m), 07:50 | 23.9 / 29.6 / 47.8 | 22.0 / 32.0 / 38.8 |
| Frankfurter Kreuz, 17:30 | 19.8 / 31.9 / 33.6 (no cars) | 20.5 / 32.7 / 38.0 |

Every pose at 12:00, 23:30 and 00:10 is within 1.4 ms of the base's median; no frame of this
branch's at those 15 measures passed 50 ms (one of the base's did, 66 ms). Playing at ×20 across
slice edges (8 s each, central Frankfurt): over 07:45, 24.0 / 31.4 / 36.0; over midnight 20.2 /
32.4 / 38.1 (the base: 151 ms at midnight, the airport's new hour); over 03:00 one frame of 172 ms,
the airport's seam (T11), which the base has at midnight.

Pictures (not in git), `E:\cl_github\cityflows-scratch\a2\r2\587\shots\`: `before-*` and
`after-*` at `city`, `kreuz` and `open` for 0750, 1200, 1730, 2330 and 0010; the region in 2D,
`before-2d-*` and `after-2d-*`, where the dots show the day best (3,757 cars drawn at 07:50, 2,005
at 12:00, 2,946 at 17:30, 355 at 23:30, 289 at 00:10); `crop-*` enlarge the 3D poses.


## Left open

- The aircraft's seam at 03:00 (T11).
- The warm-up before 03:00 stands in for the previous evening's congestion (T4).
- The day is synthetic and every person drives; no observed counts were fitted.
