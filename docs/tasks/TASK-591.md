# TASK-591: Frankfurt's aircraft and ground vehicles go on through 03:00

Round 5 of the A2 tiled pilot (lead, 2026-12-27). Decision note:
`docs/decisions/2026-12-27-fra-night-seam.md`.

Owner: "fix FRA 0300 jump".

## Problem

- **At 03:00 the apron changed at once.** FRA's day (`bench/fra-flight-day.ts --wrap 3`,
  TASK-587) runs 3 hours past 24:00 and writes the clock's hours 00 to 02 from that run, so the
  evening goes on past midnight. Its one seam is at 03:00, in the curfew: there the evening's 56
  parked aircraft gave way to the schedule's 51 carry-ins (no registration in common, 20 places in
  common) and the 27 ground vehicles to 2.
- **The schedule's overnight pairs were two aircraft.** The schedule draws each overnight turn
  once and lists it twice, a day apart: the carry-in (in last evening, out this morning) and the
  carry-out (in this evening, out tomorrow). The run parked the carry-in at the first free stand
  at the start and gave the carry-out its own registration and its own night stand.
- **Five of the day's departures were still on the ground at 03:00**: delayed past 23:00, they
  waited for the runways to open at 05:00, which the run never reached.
- **Vehicles got stuck and stayed.** From 05:45 vehicles froze one by one in a jam on the
  service lanes west of the central apron (19 by 15:30, all still there at 03:00); two tugs stood
  at noses from the start of the run.

## Change

- **The cyclic day** (`createFlightOperations` option `cyclic`, `bench/fra-flight-day.ts
  --cyclic`): each overnight carry-out is its pair's carry-in, a day later: it lands with the
  carry-in's registration and spends the night on the stand the carry-in stood on at the start
  (its tow away after landing goes there first; in the curfew, one that is elsewhere is towed
  there with a tug). The day's delayed movements may still go after the curfew starts (the
  runways close once the last has gone, by 02:00 at the latest), so at 03:00 the apron holds the
  overnight aircraft only, each where it stood at the start.
- **The calm night** (`createGroundVehicles` option): no tug is placed at a nose at the start of
  the run (the first pushes' tugs come as any other's), and a vehicle standing still away from
  its position for 10 minutes leaves the simulation, as one held off by another does after 15 s.
- The day's run figures say what the seam holds (`seam` in the manifest's `run`).
- The other airports and the app run as before: both options are off unless asked for.

## Build

```
node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts \
  bench/fra-flight-day.ts --project <scratch>/a2/projects/z11-1072-694 --out <day dir> \
  --seed 2 --daily 850 --rederive-codes --wrap 3 --cyclic
node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts \
  bench/fra-jet-bridges.ts --project <scratch>/a2/projects/z11-1072-694 \
  --airport <day dir>/airport --rederive-codes
```

## Tests

`tests/tiled/T591-fra-night-seam.test.ts`: see the decision note.
