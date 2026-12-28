# The A2 day's car demand at a 15 % share, its morning peak, and a page that carries it (TASK-590)

Status: test version on `task/590-day-demand`, A2 round 5. Nothing pushed or merged. The test
root `a2\r2\590\tiles\a2-lite` is the live release with only `join.traffic` replaced.

## What the owner asked

Through the lead (2026-12-27): raise the A2 car demand from 5 % to a 15 % share of the real
residents (the Lübeck region's share) and bring the morning back up. The morning pack had 28,837
cars on the road at 07:50 at 5 %, the day pack (TASK-587) 12,449. The owner was told: about 1.2
million trips a day, about 85,000 cars at 07:50, a pack of about 600 MB, several hours to build,
and a heavier page, checked to stay smooth.

## Decisions

- D1. **The share.** `--real-population 4000000 --share 0.15`: 0.0355 persons a counted resident,
  388,408 persons (129,126 at 5 %), 1,248,319 car trips in the day (413,784), 1,233,436 shown (408,923).
- D2. **A peak for the car commute** (`src/demand/day.ts`). At three times the persons, TASK-587's
  weekday gives some 37,000 cars at 07:50 (its 12,449 times three), not 85,000: its work
  departures are hourly weights spread from 05:00 to 10:00 (a quarter of them from 07:00 to
  08:00), as flat as the survey's curve of all trips by all modes. The persons are car drivers,
  and car commuters leave home in a narrower band than the day's trips as a whole (shift and
  part-time work aside). `DEFAULT_DAY` now draws 75 % of the workers' departures from a normal
  around 07:24 with a standard deviation of 33 minutes (`commuteOut(0.75, 7.4, 0.55)`:
  quarter-hour weights; `drawTime` takes bins of any length), the other 25 % from TASK-587's
  hourly weights (`SPREAD_WORK_OUT`). A full-time day keeps its 9 hours, with a standard
  deviation of 36 minutes (54 before), so the way home has its peak too, the day's second.
  Everything else is TASK-587's day (`SPREAD_DAY`, which T587 keeps testing).
  - The price, recorded: the hour from 07:00 to 08:00 holds 15.2 % of the day's trips where the
    survey's curve has 8.1 %; 08:00 to 10:00 has 8.1 % (12.2 %); 16:00 to 17:00 10.4 % (8.1 %);
    the day's trips correlate 0.88 with the curve (0.98 before). The table is below. A sharper
    commute than the survey's all-trip curve was the owner's call (the morning pack's peak, at
    the share's scale); the rest of the day keeps the survey's shape.
  - How it was chosen: an estimate from the demand alone (each trip on the road from its
    departure for 120 s plus its straight distance at 12.3 m/s; for TASK-587's day at 5 % it
    gives 13,241 cars at 07:50, 6,204 at 12:00 and 10,567 at 17:30, measured 12,449, 6,278 and
    10,366), then builds. Three were made:

    | Commute (share, peak, sd) | Estimate at 07:50 | First pass, 07:45 | Last pass, 07:45 |
    |---|---|---|---|
    | 80 %, 07:24, 33 min | 83,194 | 96,844 | (stopped) |
    | 70 %, 07:24, 36 min | 73,673 | 82,777 | 76,992 (75,617 at 07:50) |
    | **75 %, 07:24, 33 min** | 80,450 | 92,729 | **85,875 (84,116 at 07:50)** |

    The congestion of a first pass (free-flow routes) adds 13 to 15 % to the estimate; the
    passes take back about half of it.
- D3. **The build fits** (`bench/region-traffic.ts`, `bench/state-cache.ts`, `src/tiled/core.ts`):
  see "The build".
- D4. **The slices name a route's roads by turns** (format change, additive): see "The files".
- D5. **The page** (`src/tiled/stream3d.ts`, `view3d.ts`, `view.ts`, `worker.ts`, `day.ts`): see
  "The page".

## The build

- The state cache (`--state-cache`) is written in parts (`bench/state-cache.ts`): plain objects
  and arrays walked to depth 6, arrays, maps and records of more than 20,000 entries cut into
  chunks, each V8-serialized behind its length. The whole state could not be serialized at once
  (TASK-587: the serializer ran out of memory at a 42 GB heap). A2's state is 15.99 GB on disk,
  written in 873 s. A pack built from it is byte for byte the one built without (fra-kreuz,
  109 files); the 5 % day from it has TASK-587's demand and first pass exactly (413,784 trips,
  travel 1,161 s mean, 2,269 s at the 90th percentile).
- Reading it back is single-threaded and slow (2,634 to 2,974 s, the V8 deserializer at some
  6 MB/s), slower than opening and compiling (459 + 1,261 s on 8 workers), but a run's peak
  stays at 57 to 67 GB where the compile alone peaks at 127 GB (measured from outside the process;
  the run's own samples said 103 GB). With other agents' jobs on the machine the build was run
  from the cache.
- Routing in batches of 250 (`--batch 250`, as TASK-587's note suggested) on 24 workers (not 36):
  the first pass routed 413,784 trips in 606 s (1,151 s in TASK-587 on 36 workers) and
  1,248,319 in 1,235 s.
- `encodeCore` wrote the routes' varints into a plain array, which at 1.25 million trips passed
  the longest array V8 allows (the first 15 % build stopped there); it now writes into a buffer
  that grows, the same bytes.
- The build logs each phase's peak and, for each pass, the cars on the road at their most, at
  07:45 and 17:30, and the most waiting at once; the manifest keeps them by quarter hour
  (`onRoadByQuarter`, `waitingByQuarter`).

### The 15 % build

```
node --max-old-space-size=140000 --experimental-strip-types --import ./bench/register.ts \
  bench/region-traffic.ts --place a2-joined --project-dir <scratch>/a2/projects \
  --zones E:/cityflows-data/osm/a2-boundary-parts-261215.geojson \
  --real-population 4000000 --share 0.15 \
  --calibration-from <main checkout>/dist-tiles/luebeck-region/core.bin.gz \
  --day --passes 4 --workers 24 --batch 250 \
  --state-cache <scratch>/demand-work/590/a2-joined.state --out <dir> --name a2-day-15b
```

(The state cache was written once by the same command with `--passes 0 --no-write
--parallel-compile 8`: open 459 s, compile 1,261 s, write 873 s; its peak was the compile's,
127 GB.) The build: the state read 2,634 s, cells, persons and schedule 187 s, the routes and
passes 6,281 s (the passes routed 1,248,319, 624,197, 415,574 and 312,305 trips in 1,235, 743,
540 and 479 s; the runs took 235, 208, 215 s and, with the keyframes, 2,282 s), encode 193 s,
gzip 28 s: 9,325 s (2 h 35 min), peak 67.2 GB (the run's samples; 65.6 GB working set from
outside, every 20 s). TASK-587's build at 5 % took 117 minutes with a peak of 91 GB (its
compile's).

| Pass | Travel, mean / p90 (s) | On the road at 07:45 | At 17:30 | Waiting at most |
|---|---|---|---|---|
| 0 | 1,462 / 2,786 | 92,729 | 46,126 | 1,518 |
| 1 | 1,234 / 2,439 | 87,618 | 39,219 | 566 |
| 2 | 1,211 / 2,407 | 86,476 | 38,971 | 550 |
| 3 | 1,207 / 2,392 | 85,875 | 38,885 | 445 |

At 5 % the passes moved nothing (travel 1,161 s throughout, no car waiting).

The pack, `a2\r2\590\traffic\a2-day-15b`: 215.1 MB in all (TASK-587's 205.4 MB): the network
4.72 MB (2.41), the slices 86.2 MB (78.8; the largest, 07:30, 4.24 MB, against 1.67 MB at
07:45), `map/` and `cells/` as before. The owner was told about 600 MB: the turns (D4) keep it
near TASK-587's size. Every shown trip arrives (none stuck at the run's end); 14.8 million
keyframes; 4,162 trips warm the run up.

| Hour | Departures, TASK-587 (5 %) | This pack (15 %) | Survey's curve | Slices, MB gz (TASK-587) |
|---|---|---|---|---|
| 00 | 0.5 % | 0.2 % | 0.4 % | 0.22 (0.50) |
| 03 | 0.1 % | 0.0 % | 0.1 % | 0.02 (0.09) |
| 05 | 1.7 % | 0.5 % | 1.2 % | 0.34 (1.19) |
| 06 | 5.1 % | 5.7 % | 3.9 % | 3.40 (3.69) |
| 07 | 7.8 % | 15.2 % | 8.1 % | 14.79 (6.05) |
| 08 | 6.9 % | 5.3 % | 6.7 % | 8.95 (6.02) |
| 09 | 5.1 % | 2.8 % | 5.5 % | 2.36 (4.52) |
| 10 | 4.7 % | 4.1 % | 5.7 % | 2.65 (3.73) |
| 12 | 6.0 % | 6.4 % | 6.7 % | 4.81 (4.36) |
| 14 | 6.4 % | 5.1 % | 6.3 % | 3.66 (4.72) |
| 15 | 7.1 % | 7.6 % | 7.1 % | 5.55 (5.29) |
| 16 | 7.6 % | 10.4 % | 8.1 % | 9.59 (5.95) |
| 17 | 7.5 % | 7.9 % | 8.3 % | 8.08 (6.01) |
| 18 | 6.4 % | 5.4 % | 6.9 % | 4.44 (5.24) |
| 20 | 4.0 % | 3.3 % | 3.0 % | 2.44 (3.23) |
| 22 | 1.7 % | 1.2 % | 1.2 % | 1.00 (1.54) |
| 23 | 1.1 % | 0.6 % | 0.6 % | 0.52 (0.96) |

### Congestion and gridlock

The cars at clock times as the page's replay places them (`sliceRecords`), this pack against
TASK-587's: on the road; waiting (a flat stretch of keyframes: at a cell's exit, or to enter a
cell); more than 5 minutes late; the mean delay (the time a car is behind its free-flow
schedule, by which the page colours it). TASK-587's in brackets.

| Time | On the road | Waiting | Over 5 min late | Mean delay |
|---|---|---|---|---|
| 07:00 | 40,721 (8,541) | 0 (0) | 587 (122) | 74 s (76) |
| 07:30 | 78,632 (11,767) | 11 (0) | 6,453 (147) | 117 s (72) |
| 07:45 | 85,877 (12,407) | 12 (0) | 13,424 (182) | 155 s (75) |
| 07:50 | 84,116 (12,449) | 300 (0) | 15,591 (204) | 173 s (76) |
| 08:00 | 80,357 (12,519) | 18 (0) | 17,893 (207) | 199 s (76) |
| 08:15 | 64,169 (11,800) | 51 (0) | 16,221 (209) | 235 s (80) |
| 09:00 | 18,894 (10,863) | 0 (0) | 2,545 (197) | 196 s (77) |
| 12:00 | 20,109 (6,278) | 0 (0) | 185 (60) | 61 s (60) |
| 17:00 | 48,169 (10,348) | 0 (0) | 2,962 (126) | 99 s (65) |
| 17:30 | 38,882 (10,366) | 0 (0) | 2,293 (148) | 98 s (65) |
| 00:10 | 1,541 (1,000) | 0 (0) | 28 (14) | 81 s (77) |

No gridlock: at most 0.36 % of the cars wait at once (300 at 07:50), and the run's own count is
at most 445 waiting at an exit or to enter a cell in the last pass (TASK-587: none). The morning
is congested instead of jammed: the cells run slower (a fifth of the cars at 07:50 are more than
5 minutes late; the mean delay rises from 75 s to 173 s), and it clears by 09:00.

## The files

- The day's network (`core.bin.gz`, kind `cityflows-tiled-day`) carries each road's successors,
  the routes' graph (`RoadNet`'s edges): `successorCount` (Uint8, by road) and `successors`
  (zigzag varints from the road's own index).
- A slice (`day/<k>.bin.gz`) made with them has `meta.turns` and, in place of `roads`, `firsts`
  (each entry's first road, a zigzag varint from the entry before's first), `turns` (Uint8: each
  road after the first as its index among the road before's successors; 255 an escape) and
  `escapes` (varints, the roads an escape names; none in a routed trip). On TASK-587's 07:45
  slice the roads take 0.20 MB in place of 1.30 MB (the slice 0.56 MB in place of 1.67 MB); the
  successors add 2.3 MB to the network.
- A pack without successors (TASK-587's) decodes as before; a slice in turns needs a network
  with them.
- The worker decodes a slice's times and covered times into single precision (they are under a
  few hours, kept to tenths): half the memory.

## The page

At 85,000 cars every car was placed on its road's line each frame, in record order, and culled
after: some 10 ms a frame over the region (the main thread's profile at a mid zoom, 30 % of it).
Now (`placeCars`, `CarLines`):

- a snapshot's places are kept from frame to frame (a snapshot comes ten times a second); a
  record is placed again only when its road's line is another tile's;
- the snapshot's records are grouped by tile on its first frame, and each later frame looks only
  at the tiles whose box may show (the distance and frustum tests of `carShows`, on the box); a
  tile loaded since the snapshot's first frame has its cars with the next snapshot;
- the puppets are placed again only when the snapshot or the cells loaded change, not every frame
  (the cells come as a new map each frame, compared by entry).

In 2D, the region's dots: the canvas's size was read from the layout for each dot (`toScreen`),
now once a frame; and past 4,000 dots the frame before, the dots are squares (a path of 11,000
arcs took some 30 ms a frame to fill). The worker decodes the slice it reads ahead 12 ms at a
time, 15 ms apart, between its ticks (a slice of the 15 % morning, 115,000 trips and 7 million
roads, took 0.3 to 0.4 s to decode in one go, the snapshots stopped meanwhile); the time's own
slice at once.

### Measured

Headless Chromium on the shared RTX A5000 (ANGLE D3D11, 1600×900, frame cap off, the clock
paused), the base page (e983fe7a) on the live release (TASK-587's pack) against this branch on
the test root, back to back at the same poses: `city` (Hauptwache, 1.2 px/m) and `mid` (over
Frankfurt and its motorway ring, 0.12 px/m), 299 frames each; three rounds at 07:50 and 17:30
(`a2\r2\590\shots\peak`), two at 12:00 and 00:10 (`shots\final`, before the last two page
commits, which only take work away).

| | TASK-587's pack, base | This pack, this branch |
|---|---|---|
| Cars on the road at 07:50 / 12:00 / 17:30 / 00:10 | 12,449 / 6,278 / 10,366 / 1,000 | 84,116 / 20,109 / 38,882 / 1,541 |
| Download to open at 07:50 | 2.41 MB network + 3.28 MB (two slices) | 4.72 MB + 7.68 MB |
| Network read and decoded | 275 to 280 + 36 to 38 ms | 321 to 341 + 86 to 96 ms |
| Cars shown after the page opens | 4.0 to 5.4 s | 4.6 to 6.0 s |
| Going to 07:50 from 12:00 (slices fetched / cached) | 485 / 328 ms | 866 / 489 ms |
| Going to 07:52 (in the slice) | 63 to 69 ms | 82 to 94 ms |
| Going to 17:30 / 00:10 | 264 / 579 ms | 334 / 509 ms |
| Decoded in the worker at 07:50 / 12:00 / 17:30 | 34.2 / 19.5 / 28.3 MB | 129.2 / 42.5 / 61.8 MB |
| The renderer's memory (the worker in it), 07:50 | 1,074 to 1,317 MB | 1,296 to 1,761 MB |

The slices by the quarter hour: 0.90 MB on the mean (0.82 MB), 4.24 MB at most (07:30; 1.67 MB at
07:45): two and a half times at the morning's peak for seven times its cars; in all 86.2 MB for
the day (78.8 MB).

Frame times, median / p95 / worst (ms), each round:

| Pose and time | Base | This branch |
|---|---|---|
| city, 07:50 | 25.2/33.0/49.8, 20.9/31.8/43.1, 21.5/30.1/33.2 | 21.4/32.0/39.4, 23.5/31.6/42.4, 22.7/29.7/60.8 |
| mid, 07:50 | 24.7/38.7/49.3, 21.8/27.8/32.9, 22.1/28.0/34.1 | 21.8/33.3/43.1, 22.1/31.9/42.2, 22.5/31.5/49.8 |
| city, 17:30 | 20.3/33.3/43.4, 21.9/31.3/36.1, 20.6/31.5/45.8 | 21.9/29.9/34.5, 22.0/29.6/46.1, 22.0/31.7/47.9 |
| mid, 17:30 | 19.0/32.7/33.5, 18.6/32.2/33.4, 19.7/32.2/33.9 | 19.2/32.4/34.6, 19.4/32.1/41.9, 19.2/32.3/33.6 |
| city, 12:00 | 24.4/32.4/42.8, 24.1/33.1/42.4 | 26.3/32.7/45.5, 25.8/32.9/46.2 |
| mid, 12:00 | 23.0/32.0/51.5, 22.2/29.6/33.6 | 21.2/31.2/32.8, 21.5/32.1/55.5 |
| city, 00:10 | 24.3/33.3/41.4, 23.8/32.7/46.0 | 23.6/33.1/46.0, 24.2/32.6/49.8 |
| mid, 00:10 | 21.5/31.7/33.8, 21.4/31.7/39.8 | 21.3/31.3/40.5, 21.5/32.1/46.3 |

The median of the rounds' medians is within 1.8 ms of the base's at every pose and time (city
07:50 22.7 against 21.5, mid 07:50 22.1 against 22.1, city 17:30 22.0 against 20.6, city 12:00
26.1 against 24.3); round by round at most 2.6 ms slower. Of the 5,980 frames of each side, three
of this branch's passed 50 ms (60.8 at city 07:50, 55.5 twice at mid 12:00) and two of the
base's (50.4, 51.5 at mid 12:00). Playing at ×20 across 07:45 (the read-ahead slice decoding):
23.4 / 32.3 / 42.7 against the base's 20.9 / 32.7 / 33.8, none past 50 ms. The 2D view of the region (0.045
px/m) after the dots' change: 8.1 ms at 12:00 (6,115 dots), 14.2 at 17:30 (11,160), 35.3 at 07:50
(26,138), against the base's 8.5, 12.5 and 15.1 (2,004, 2,946, 3,758 dots); before the change
25.6 and 43.6 ms at 12:00 and 17:30.

The page measured on a stress pack first (TASK-587's every trip seven times,
`a2\r2\590\test\stress7`, 87,143 cars at 07:50): before the page's changes the mid pose ran 31.1 ms against the base's
25.3, after them 21.9.

Pictures (not in git), `E:\cl_github\cityflows-scratch\a2\r2\590\shots\`: `peak\` and `final\`
(`old*` and `new*` at `city` and `mid` for 0750, 1730, 1200, 0010; `old-2d-2d-*` and `new-2d-2d-*`,
the region in 2D, where the morning's congestion shows best), `packa2\crop-*` (the city pose
enlarged).

## Left open

- The commute is sharper than the survey's curve (D2): the hour from 07:00 to 08:00 has 15.2 % of
  the day's trips (8.1 %), 09:00 to 10:00 2.8 % (5.5 %). The 85,000 cars were the owner's figure;
  a flatter morning means fewer.
- Going to the morning's peak takes 0.5 to 0.9 s (0.3 to 0.5 s before): its two slices are 7.7 MB
  and take a third of a second to decode. Decoding only the trips on the road at the time would
  take a part of that back.
- The state cache reads at some 6 MB/s on one thread (44 to 50 minutes for A2's 16 GB, longer
  than opening and compiling, 29 minutes on 8 workers); it is kept for its memory (a build's peak
  67 GB against the compile's 127 GB). A faster form (JSON for the parts that allow it parses some
  three times faster here) is left.
- The day is synthetic and every person drives; no observed counts were fitted (as TASK-587).
- The airport's seam at 03:00 and the warm-up before it are TASK-587's.
