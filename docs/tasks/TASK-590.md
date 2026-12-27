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
  from 05:00 to 10:00 (07:00 to 08:00 a quarter of them), so the day pack has 12,449 cars on the
  road at 07:50 where the morning pack (everyone leaving 08:00 ± 30 minutes) had 28,837.
- **Three times the demand on a shared machine.** The 5 % build took 117 minutes with a peak of
  91 GB; the state cache (`--state-cache`) could not be written for the whole region (the V8
  serializer ran out of memory at a 42 GB heap), so every build opened and compiled for 28 minutes.

## Change

- **The car commute's morning** (`src/demand/day.ts`): see the decision note.
- **The build** (`bench/region-traffic.ts`): see the decision note.
- **The page**: see the decision note.

## Build

(the command, its time and peak memory: the decision note)

## Tests

`tests/tiled/T590-day-demand.test.ts` (see the decision note).
