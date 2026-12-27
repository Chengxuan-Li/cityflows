# TASK-590: The A2 day's car demand at a 15 % share, with its morning peak back

Round 5 of the A2 tiled pilot (lead, 2026-12-27). Decision note:
`docs/decisions/2026-12-27-day-demand.md`.

Owner (2026-12-27, through the lead): raise the A2 car demand from 5 % to a 15 % share of the
real residents (the Lübeck region's share), and bring the morning back up: the morning pack had
28,837 cars on the road at 07:50 at 5 %, the day pack (TASK-587) 12,449, because its synthetic
weekday spreads the morning. Told to the owner: about 1.2 million trips a day, about 85,000 cars
at 07:50, a pack of about 600 MB, several hours to build, a heavier page checked to stay smooth.

## Problem

- **The day's demand is a 5 % share.** The A2 day pack (`--share 0.05`) has 129,126 persons and
  413,784 car trips; the Lübeck region's pack is built at 15 %.
- **Its morning is flat.** The work departures of `src/demand/day.ts` are hourly weights spread
  from 05:00 to 10:00 (07:00 to 08:00 a quarter of them): three times the persons would give
  some 37,000 cars at 07:50, not 85,000.
- **Three times the demand on a shared machine.** The 5 % build took 117 minutes with a peak of
  91 GB; the state cache (`--state-cache`) could not be written for the whole region (the V8
  serializer ran out of memory at a 42 GB heap), so every build opened and compiled.
- **A heavier page.** Three times the cars, seven times at the morning's peak: the slices and
  the worker's decoding grow with them, and the 3D view placed every car on its road's line
  each frame.

## Change

- **The car commute's peak** (`src/demand/day.ts`): 75 % of the workers leave home around 07:24
  (sd 33 minutes, quarter-hour weights, `commuteOut`), the rest as before; a full-time day's sd
  36 minutes. TASK-587's day is `SPREAD_DAY`. The morning's hour holds 15.2 % of the day's trips
  (the survey's curve 8.1 %): recorded with the hourly table in the note.
- **The build fits** (`bench/region-traffic.ts`, `bench/state-cache.ts`, `src/tiled/core.ts`): the
  state cache in parts (written once, then each build reads it, peak 67 GB against the compile's
  127 GB); routing in batches of 250 on 24 workers; the core's route varints in a growing buffer
  (a plain array overflowed at 1.25 million trips); each phase's peak and the cars on the road
  and waiting by quarter hour in the log and the manifest.
- **The slices name a route's roads by turns** (`src/tiled/day.ts`; format change, additive):
  the day's network carries each road's successors, a slice each entry's first road and the
  index of each turn. A slice is a third of the bytes; packs without successors decode as before.
- **The page** (`src/tiled/stream3d.ts`, `view3d.ts`, `worker.ts`, `day.ts`): a snapshot's car
  places kept from frame to frame and looked at by tile; cars placed only in tiles that may show;
  the puppets placed again only with a new snapshot or cells; the slice read ahead decoded 12 ms
  at a time between the worker's ticks; slices decoded in single precision.
- `tests/tiled/T587-day-traffic.test.ts` passes `SPREAD_DAY` to the shape test of TASK-587's day.

## Build

```
node --max-old-space-size=140000 --experimental-strip-types --import ./bench/register.ts \
  bench/region-traffic.ts --place a2-joined --project-dir <scratch>/a2/projects \
  --zones E:/cityflows-data/osm/a2-boundary-parts-261215.geojson \
  --real-population 4000000 --share 0.15 \
  --calibration-from <main checkout>/dist-tiles/luebeck-region/core.bin.gz \
  --day --passes 4 --workers 24 --batch 250 \
  --state-cache <scratch>/demand-work/590/a2-joined.state --out <dir> --name a2-day-15b
```

9,325 s (2 h 35 min, 44 min of it reading the state), peak 67.2 GB. The state cache was written
once by the same command with `--passes 0 --no-write --parallel-compile 8` (43 minutes, peak
127 GB, the compile's).

## Tests

`tests/tiled/T590-day-demand.test.ts`:

- The commute's quarter-hour weights sum to 1 and peak at 07:15 to 07:30; with no core they are
  TASK-587's hourly weights; `DEFAULT_DAY` is `SPREAD_DAY` but for them and the full-time day. On
  a plain region the day's busiest hour is 07:00 to 08:00 (over 12 %), the afternoon's beats the
  middle of the day, the night stays low, the trips correlate above 0.8 with the survey's curve,
  and a person's day is still the person's alone.
- The state cache brings back long arrays, maps, records, typed arrays and nested objects whole.
- A slice in turns decodes to the roads listed in full (with escapes), is smaller, and needs a
  network with successors.
- The 3D cars kept by snapshot and tile are those placed afresh, frame after frame, as the view
  changes.
