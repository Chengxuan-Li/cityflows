# TASK-718: The A2 day's car departures by the hour of MiD's weekday car profile

Round 6b of the A2 tiled pilot, wave 2 (lead, 2026-12-29). Decision note:
`docs/decisions/2026-12-29-morning-peak.md`.

Owner (2026-12-28, plan round 6b, decision 4: approved): the morning car peak is sharper than the
travel survey says. Shape the car demand's departure times to the hourly share of car trips in
Mobilität in Deutschland (MiD), a weekday, the region type that fits Rhine-Main. This changes the
car counts on purpose: the 84,116 cars on the road at 07:50 move.

## Problem

- **The commute is bunched around 07:24.** TASK-590's day (`DEFAULT_DAY`) sends 75 % of the
  workers from home on a normal around 07:24 (sd 33 minutes): the hour from 07:00 to 08:00 holds
  15.2 % of the day's car trips, 08:00 to 10:00 8.1 %, where the survey's curve of all trips has
  8.1 % and 12.2 %. The afternoon's hour 16:00 to 17:00 has 10.4 %.
- **The curve it was tuned to is all modes.** `WEEKDAY_PROFILE` is hand-shaped to MiD 2017's
  curve of all trips by all modes; the persons of the A2 day are car drivers.

## Change

- **MiD's weekday car profile** (`src/demand/day.ts`, `MID_CAR_WEEKDAY`, by hour and quarter
  hour): the departures of car trips on a weekday that give MiD 2023's private cars on the road
  by hour (Ergebnisbericht, Abbildung 29, Monday to Friday, read from the figure's vector paths)
  and the start-time bands of car drivers' trips (Tabellenband, Tabelle A W7 "MIV (Fahrer)",
  moved to the weekday by Tabelle B W7). Derivation and sources in the note.
- **The day fitted to it** (`MID_DAY`, now `DEFAULT_DAY`): the same persons, purposes, chains and
  trip counts; only the hours drawn (the work departures by quarter hour, the tours' and the trips
  out from work by hour) and the working day's spread, fitted so the generated day's departures
  follow the profile. TASK-590's day stays as `PEAK_DAY`.
- **The traffic join rebuilt** from the state cache with the new day (`bench/region-traffic.ts`,
  `--lean`: the compiled city's parts the passes do not read dropped after the schedule, so the
  build stays under 60 GB; the pack the same bytes either way). A test root under
  `a2/r2/718/tiles/` with only `join.traffic` replaced.

## Build

```
node --max-old-space-size=100000 --experimental-strip-types --import ./bench/register.ts \
  bench/region-traffic.ts --place a2-joined --project-dir <scratch>/a2/projects \
  --zones E:/cityflows-data/osm/a2-boundary-parts-261215.geojson \
  --real-population 4000000 --share 0.15 \
  --calibration-from <main checkout>/dist-tiles/luebeck-region/core.bin.gz \
  --day --passes 4 --workers 24 --batch 250 --lean \
  --state-cache <scratch>/demand-work/590/a2-joined.state --out <dir> --name a2-day-mid
```

## Tests

`tests/tiled/T718-morning-peak.test.ts`:

- The profile's hours and quarter hours sum to 1, the quarters to their hours, and its start-time
  bands are within 1.5 points of MiD's (W7).
- On a plain region the generated day's hourly shares follow the profile (each hour within 1.5
  points, correlation above 0.97); the busiest morning hour is 07:00 to 08:00 under 10 %; the
  afternoon's peak beats the morning's; the night stays low; the trip count is `PEAK_DAY`'s within
  1 %; a person's day is still the person's alone.
- `--lean` drops nothing a pass or the writer reads (checked on the build of a small place in the
  note, byte for byte).
