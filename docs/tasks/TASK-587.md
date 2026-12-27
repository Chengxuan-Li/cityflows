# TASK-587: A whole day of car traffic in the tiled view of Frankfurt Rhine-Main

Round 4 of the A2 tiled pilot (lead, 2026-12-26). Decision note:
`docs/decisions/2026-12-26-day-traffic.md`.

Owner: "Could you run the simulation for a 24-hour period, not starting with 0 hours, but sometimes
it's like 7 AM or something that we had previously, for both traffic simulations and also railway
timetables and aircraft movements at FRA".

## Problem

- **Cars ran from 07:00 to 10:00 only.** The A2 pack was the morning peak: its trips departed
  before 10:00 and the page's worker ran them live from 07:00. Outside that window the roads were
  empty and the corner said "Car traffic runs 07:00–10:00 only". Trains and FRA's aircraft already
  replay a whole day on the day clock (TASK-577 to TASK-579).
- **Going to a time was slow.** A seek re-ran the morning from 07:00 at about 7 s a simulated
  hour, so a whole day could not be reached that way.
- **The first load was one file.** The core (35.7 MB) held every trip's route; a day's routes in
  one file would be three times that.

## Change

- **The demand of a weekday** (`src/demand/day.ts`): the morning pack's persons (the same 5 % of
  the residents, the same zones and work places) get their whole day: work with a full- or
  part-time day and the way home, a school escort on the way, a stop to shop or for an errand on
  the way home, a trip out from work, an evening out, and home-based tours (shopping, errands,
  leisure, escort) for those not at work. Departures follow hourly profiles tuned so the day's
  trips have the shape of the MiD 2017 weekday curve (`WEEKDAY_PROFILE`).
- **The run** (`bench/region-traffic.ts --day`): from 00:00, the trips leaving before 03:00 twice
  (once to warm the network up, once a day later as the shown night), to 07:00 the next day. The
  congestion passes weigh each cell and exit by the clock's hour. The last run keeps each trip's
  progress as keyframes (`dayPaths`, `src/tiled/day.ts`).
- **The day's files** (format change, additive; the note): the pack's `core.bin.gz` is the day's
  network (kind `cityflows-tiled-day`) and `day/<k>.bin.gz` holds the cars of the k-th quarter
  hour of the clock. A release's traffic reads `day/` like `map/` and `cells/`.
- **The page replays the day** (`worker.ts`, `day.ts` `sliceRecords`): the worker asks the page
  for the slice of its time and the next, and places the cars from them. Any time opens with its
  slice; the clock wraps at midnight with the same cars going on. The morning's live run is kept
  for packs of a window (the Lübeck region, the fixtures).
- **The day clock** (`day-clock.ts`): a window of the whole day is the car run's at every time,
  wrapping with it. The "Car traffic runs … only" notice cannot show for such a pack; a seek says
  "Loading the car traffic at HH:MM…" while its slice comes.
- **Trains** already wrap (checked). **Aircraft** did not: `bench/fra-flight-day.ts --wrap 3` runs
  FRA's day 3 hours past 24:00 and writes the clock's hours 00 to 02 from that run, so the evening's
  aircraft go on past midnight; their one seam is at 03:00, in the curfew (the note, T11).

## Build

```
node --max-old-space-size=110000 --experimental-strip-types --import ./bench/register.ts   bench/region-traffic.ts --place a2-joined --project-dir <scratch>/a2/projects   --zones E:/cityflows-data/osm/a2-boundary-parts-261215.geojson   --real-population 4000000 --share 0.05   --calibration-from <main checkout>/dist-tiles/luebeck-region/core.bin.gz   --day --passes 4 --workers 36 --parallel-compile 8 --out <dir> --name a2-day
node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts   bench/fra-flight-day.ts --project <scratch>/a2/projects/z11-1072-694 --out <day dir>   --seed 2 --daily 850 --rederive-codes --wrap 3
node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts   bench/fra-jet-bridges.ts --project <scratch>/a2/projects/z11-1072-694   --airport <day dir>/airport --rederive-codes
```

`--batch 250` would keep the 36 routing workers busy in the passes (by the hour, a bin's trips
make few batches of 1,000).

## Tests

`tests/tiled/T587-day-traffic.test.ts`:

- The weekday profile and the generated day (a plain region of 20,000 persons) are low at night,
  peak in the morning and more in the late afternoon, hold a plateau over the middle of the day,
  and correlate above 0.95; every purpose occurs; a person's day is the same alone as among
  others; every trip leaves where the one before arrived.
- The slice of a clock time: 07:50 is slice 31, 17:30 slice 70, the last tenth before midnight 95,
  midnight 0, wrapped either way.
- On the town: a day's core run, its keyframes and slices; the replay at ten clock times has the
  same cars as the runner at that run time and the one a day later, each within the tolerance
  (0.25 s of free-flow time, plus the tenths kept). At midnight and at the seam (03:00) the same
  cars go on, each a little further; there are cars at midnight.
- The day clock over a whole-day window follows a car run across midnight with no seek and the
  cars shown throughout; set to 17:30 it seeks there once and follows the answer.
