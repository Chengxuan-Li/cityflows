# The A2 day's car departures by MiD's weekday car profile (TASK-718)

Status: test version on `task/718-morning-peak`, A2 round 6b. Nothing pushed or merged. The test
root `a2\r2\718\tiles\a2-718` is the round-6 release (`a2-r6`) with only `join.traffic` replaced.

## What the owner asked

Plan round 6b, TASK-718 (decision 4, approved 2026-12-28): the morning car peak is sharper than
the travel survey says, the commute bunched around 07:24 (TASK-590, D2). Shape the car demand's
departure times so the hourly (and, where MiD gives it, quarter-hourly) share of car trips follows
Mobilität in Deutschland's daily profile for car trips on a weekday, the region type that fits
Rhine-Main; keep the day's car trips and the 15 % share, and the evening peak and the night as
MiD has them too. The 84,116 cars at 07:50 move, on purpose.

## Decisions

- M1. **MiD's car profile: MiD 2023, national, weekday.** The open MiD documents publish no table
  of car trips by the hour. What they give:
  - the start-time bands of trips (5-8, 8-10, 10-13, 13-16, 16-19, 19-22 and 22-5 o'clock) by
    main mode, by region type and by weekday, each alone (Tabellenband, Tabelle A W7 and B W7,
    "Basis: Ohne regelmäßige berufliche Wege"; MiD 2017 and MiD 2023); the regional reports for
    Hessen (2017, 2023) the same bands for all modes only;
  - the share of private households' cars on the road at each of the week's 168 hours, 2017 and
    2023, national (MiD 2023 Ergebnisbericht, Abbildung 29, "Autos unterwegs im Wochenverlauf
    2017 und 2023", p. 91). MiD 2017's Ergebnisbericht has the same curve for metropolises and
    rural areas (Abbildung 45), and says the two "ähneln sich stark" (the rural afternoon peaks a
    little higher); its chart is not stored as vector paths, so it could not be read exactly.
  MiD 2023 is the survey in force and the one with the home-office week of today (its text: the
  peak hours 2023 carry "fast ein Viertel" fewer cars than 2017). Rhine-Main is a metropolis and
  its urban region (RegioStaR "Stadtregion - Metropole" and "Mittelstädte, städtischer Raum"): in
  W7 their bands are the national ones within a point (2023: 9/12/19/23/24/9/3 and
  11/12/19/23/23/8/2 against 12/12/19/23/23/8/2), as are Hessen's (10/12/19/23/23/8/2). So the
  national weekday curve stands for the region; no regional car curve by the hour is published.
- M2. **From cars on the road to departures** (`a2/r2/718/scripts/abb29.py`,
  `mid-departures.py`). Abbildung 29's series were read from the PDF's vector paths (169 points a
  series, Monday 00:00 to the next Monday 00:00; the axis 0 to 25 % over 173.122 points) and
  averaged over Monday to Friday by hour. A departure density over the day (piecewise linear by
  half hours, non-negative) is fitted so that its cars on the road, with car trips of MiD's mean
  driving time (Tabelle 21: 42 minutes in 1.6 trips a car and day, 26 minutes a trip; gamma of
  shape 2), give the figure's curve, and its start-time bands those of car drivers' trips on a
  weekday: W7 "MIV (Fahrer)" (all days, 13/12/19/22/22/8/2) times the weekday's ratio of all
  trips (B W7, Monday to Friday against all days), 15.4/12.2/17.3/22.4/22.4/8.1/2.0.
  - A figure point is the hour before it (cars on the road from 07:00 to 08:00 at "8"): read as
    instants, the fit's bands are 11.6/11.4/18.5/21.0/25.9/9.1/2.5, far from W7's early morning
    (15.4); read as the hour before, 15.4/10.3/18.9/22.5/23.9/7.2/1.9.
  - The joint fit holds the figure's curve (correlation 0.999) and the bands within 1.4 points:
    15.3/10.8/18.5/22.5/23.5/7.4/1.9. Its quarter hours are the fitted curve's: MiD publishes none.
  - `MID_CAR_WEEKDAY_QUARTERS` (`src/demand/day.ts`) holds them, `MID_CAR_WEEKDAY` the hours.
- M3. **The day fitted to it** (`MID_DAY`, now `DEFAULT_DAY`; `a2/r2/718/scripts/fit-day.ts`).
  The demand's persons, purposes, chains and shares stay `PEAK_DAY`'s (TASK-590's, kept under that
  name; `SPREAD_DAY` is TASK-587's): only the times drawn change. Iterative proportional fitting on
  the A2 persons at 15 % (TASK-590's dump of the regional demand, every fourth person, 25 rounds):
  each round generates the day, and every weight of a drawn time (the work departures by quarter
  hour, the trips out from work and the four tour purposes by hour) is multiplied by the ratio of
  MiD's share to the day's in its bin, smoothed over the neighbouring bins. The way home is not
  drawn: it follows the morning by the working day (9 hours, sd 54 minutes for full time, TASK-587's
  spread, which fits the afternoon better than TASK-590's 36 minutes: hourly rms 0.30 against 0.42
  points), so the fit reaches it only through the morning.
  - Two limits keep the night MiD's: no work departure from 14:00 on (a late shift's way home fell
    between 23:00 and 03:00) and no leisure tour from 21:00 on (back after midnight). Without them
    the day had 2.1 % of its trips from 23:00 to 04:00, MiD 0.3 %.
  - On the A2 persons (all 388,408): every hour within 0.85 points of MiD's (rms 0.26), every
    quarter hour from 05:00 to 10:00 within 0.06 points; 07:00 to 08:00 7.5 % (MiD 7.7 %, TASK-590
    15.2 %). The rest: the evening from 18:00 to 21:00 0.5 to 0.9 points over MiD (the ways home of
    the afternoon's tours), 21:00 to 23:00 0.3 to 0.4 under (few evening tours are left).
  - 1,245,784 trips against 1,251,710 (-0.5 %): a tour whose purpose has no hour left in the
    person's free time is not made (most of them workers' evening outings). The share (15 %) and
    the persons are unchanged.
- M4. **The build under 60 GB** (`bench/region-traffic.ts --lean`). TASK-590's build peaked at
  67.2 GB. After the schedule and the trips' ends the passes, the runs and the writing read only
  the compiled roads, nodes, lanes and movements: the compiled parking, parking spaces, lots,
  strips, connectors, places and spatial index and the project's roads, parking, places and nodes
  (7.6 of the state cache's 16 GB) are dropped. The fra-kreuz day pack is byte for byte the same
  with and without (109 files, hash `d799b58d…`; only the manifest's timings differ).

## The build

```
node --max-old-space-size=100000 --experimental-strip-types --import ./bench/register.ts \
  bench/region-traffic.ts --place a2-joined --project-dir <scratch>/a2/projects \
  --zones E:/cityflows-data/osm/a2-boundary-parts-261215.geojson \
  --real-population 4000000 --share 0.15 \
  --calibration-from <main checkout>/dist-tiles/luebeck-region/core.bin.gz \
  --day --passes 4 --workers 24 --batch 250 --lean \
  --state-cache <scratch>/demand-work/590/a2-joined.state --out <dir> --name a2-day-mid
```

10,750 s (2 h 59 min; the state read 3,267 s on a loaded machine, TASK-590's 2,634), peak 55.6 GB
by the run's own samples (51.95 GB peak working set from outside, every 20 s); TASK-590's build
67.2 GB. The pack, `a2\r2\718\traffic\a2-day-mid`: 212.1 MB (215.1), 5,973 files, the network
4.72 MB; 1,242,399 car trips in the day (1,248,319, -0.5 %), 1,227,570 shown (1,233,436), every
one arriving; 13.9 million keyframes (14.8). The passes: travel mean 1,300, 1,177, 1,177 and
1,176 s (TASK-590: 1,462 to 1,207 s), p90 2,305 s; the most cars waiting at once 161 in the first
pass, none in the last three (TASK-590: 445 in the last).

## Results

Departures of the shown trips (the slices' first keyframes), per cent of the day's, against
`MID_CAR_WEEKDAY`: every hour within 0.84 points, every quarter hour from 05:00 to 10:00 within
0.06 points.

| Hour | Before (TASK-590) | After | MiD |
|---|---|---|---|
| 00 | 0.21 | 0.04 | 0.03 |
| 01 | 0.10 | 0.04 | 0.04 |
| 02 | 0.03 | 0.06 | 0.06 |
| 03 | 0.02 | 0.09 | 0.09 |
| 04 | 0.07 | 0.44 | 0.46 |
| 05 | 0.53 | 1.90 | 1.92 |
| 06 | 5.71 | 5.59 | 5.67 |
| 07 | 15.21 | 7.52 | 7.73 |
| 08 | 5.30 | 5.20 | 5.35 |
| 09 | 2.75 | 5.31 | 5.47 |
| 10 | 4.07 | 5.99 | 6.11 |
| 11 | 5.59 | 6.07 | 6.17 |
| 12 | 6.42 | 6.18 | 6.17 |
| 13 | 5.82 | 6.20 | 6.25 |
| 14 | 5.11 | 7.30 | 7.46 |
| 15 | 7.61 | 8.85 | 8.82 |
| 16 | 10.45 | 9.47 | 9.63 |
| 17 | 7.94 | 8.20 | 8.30 |
| 18 | 5.38 | 6.08 | 5.56 |
| 19 | 4.25 | 4.03 | 3.52 |
| 20 | 3.34 | 2.98 | 2.14 |
| 21 | 2.32 | 1.39 | 1.79 |
| 22 | 1.20 | 0.89 | 1.15 |
| 23 | 0.59 | 0.19 | 0.13 |

| Quarter | Before | After | MiD |
|---|---|---|---|
| 05:00 | 0.10 | 0.29 | 0.29 |
| 05:15 | 0.11 | 0.35 | 0.39 |
| 05:30 | 0.13 | 0.54 | 0.53 |
| 05:45 | 0.19 | 0.72 | 0.71 |
| 06:00 | 0.55 | 0.94 | 0.96 |
| 06:15 | 0.94 | 1.24 | 1.27 |
| 06:30 | 1.64 | 1.59 | 1.57 |
| 06:45 | 2.58 | 1.82 | 1.86 |
| 07:00 | 3.72 | 1.96 | 2.02 |
| 07:15 | 4.25 | 1.99 | 2.04 |
| 07:30 | 4.03 | 1.89 | 1.94 |
| 07:45 | 3.21 | 1.67 | 1.73 |
| 08:00 | 2.23 | 1.50 | 1.54 |
| 08:15 | 1.42 | 1.31 | 1.35 |
| 08:30 | 0.92 | 1.21 | 1.25 |
| 08:45 | 0.72 | 1.18 | 1.21 |
| 09:00 | 0.63 | 1.22 | 1.24 |
| 09:15 | 0.65 | 1.27 | 1.32 |
| 09:30 | 0.69 | 1.37 | 1.41 |
| 09:45 | 0.78 | 1.46 | 1.50 |

The cars at clock times as the page's replay places them (`sliceRecords`): on the road; waiting (a
flat stretch of keyframes); more than 5 minutes late; the mean delay. TASK-590's pack in brackets.

| Time | On the road | Waiting | Over 5 min late | Mean delay |
|---|---|---|---|---|
| 07:00 | 32,896 (40,721) | 0 (0) | 782, 2.4 % (587, 1.4 %) | 81 s (74) |
| 07:50 | 36,836 (84,116) | 0 (300) | 1,917, 5.2 % (15,591, 18.5 %) | 102 s (173) |
| 08:30 | 27,211 (44,563) | 0 (41) | 1,207, 4.4 % (10,667, 23.9 %) | 94 s (246) |
| 12:00 | 21,609 (20,109) | 0 (0) | 302, 1.4 % (185, 0.9 %) | 66 s (60) |
| 17:30 | 31,339 (38,882) | 0 (0) | 866, 2.8 % (2,293, 5.9 %) | 77 s (98) |
| 00:10 | 271 (1,541) | 0 (0) | 15, 5.5 % (28, 1.8 %) | 92 s (81) |

- **The morning.** The cars on the road peak about 07:15 (38,538 in the last pass) and again
  about 16:45 (38,109), as MiD's two peaks of cars on the road (Abbildung 29). 07:50 has 36,836 cars where it had
  84,116: MiD's car commute is spread from 05:00 to 09:00 (07:00 to 08:00 7.7 % of the day's car
  trips), not bunched at 07:24. The 85,000 cars of TASK-590 were set to the morning pack's peak at
  the share's scale, not to the survey.
- **No gridlock, less congestion.** No car waits at 07:50 (300 before), 5 % of the cars are more
  than 5 minutes late (18.5 %), the mean delay 102 s (173 s). The middle of the day carries a
  little more (12:00: 21,609 against 20,109).
- **The night** is MiD's quiet night: 271 cars at 00:10 (1,541), 0.26 % of the day's trips from
  23:00 to 02:00 (0.90 %).
- **The seam at midnight** (`a2/r2/718/scripts/pack-times.ts`): 354 cars at 23:59:59 and 355 at
  00:00:01, all 354 the same; the one more is a trip departing in those two seconds (TASK-590's
  pack: 1,834 and 1,835, 3 gone all arrived, 4 come all departed). The replay's own, no seam.
- **The page** (the round-6 page on the test root, `a2/r2/718/probes/day-probe.mjs`, the city
  pose): opens at 07:50 with its cars in 96 ms after the clock is set (150 ms before), the two
  slices 3.40 MB (7.68 MB), 62.9 MB decoded in the worker (129.2 MB); the cars at 07:00, 07:50,
  08:30, 17:30 and 00:10 those of the table. FRA's seams at 03:00 and midnight unchanged (51 of 51
  aircraft within 1 m, max move 0); only the known 404. Pictures (not in git):
  `E:\cl_github\cityflows-scratch\a2\r2\718\shots\` (`before-city-*`, `after-city-*`,
  `seam\after-*`).

## Left open

- MiD publishes no regional car curve by the hour: the profile is national (M1). MiD 2017's
  metropolis curve (Abbildung 45) would be the region's, if its chart can be read some other way.
- The figure's points are read as the hour before them (M2), on the evidence of W7's bands.
- The evening from 18:00 to 21:00 is 0.5 to 0.9 points over MiD and 21:00 to 23:00 0.3 to 0.4
  under: the ways home follow the drawn departures, which the fit reaches only indirectly (M3).
- The trip count is 0.5 % lower, mostly workers' evening outings with no hour left.
- The R7 rebuild takes this pack (or rebuilds it with `--lean`) as `join.traffic`.
