# TASK-715: Frankfurt's ground vehicles flow, and late flights in the curfew

Round 6b of the A2 tiled pilot (lead, 2026-12-28). Decision note:
`docs/decisions/2026-12-28-fra-ground.md`. Follows TASK-579, TASK-585 and TASK-591.

## Problem

- **The service-lane jam west of Terminal 1.** On FRA's day (`bench/fra-flight-day.ts --cyclic`,
  TASK-591) ground vehicles stop one after another on the service lanes west of Terminal 1's
  apron from 05:45 and never move again. TASK-591 takes a vehicle that stands still for 10 minutes
  out of the simulation (`stuckLeaveS`): 140 such removals on the live day (round 6's
  `airport/26f2ccac70939e41`). That hides the jam; its cause was not found.
- **Nothing runs late into the curfew.** Frankfurt's night curfew is 23:00 to 05:00, with late
  landings of flights planned before 23:00 allowed up to 24:00 and a late departure now and then by
  exemption. The schedule plans none of its movements in the curfew and gives no flight a delay, so
  the night is empty from the last of the evening's queue on.

## Change

- **The jam's cause** (decision note, G1): every queue that stood for ten minutes ended at a
  vehicle holding short of an aircraft that stood still: one ready for pushback or a tow whose
  start the fleet's start order refused (its push space counts as due from the moment it is
  ready, and it closes every zone near it), or one standing in a taxi queue (it closes every zone
  its route runs through from up to 250 m, and its way ahead is swept). No ring of vehicles
  waiting for each other and no two-way lock: the queue-cycle breaker had nothing to break.
- **`passHeld`** (`createGroundVehicles` option, `bench/fra-flight-day.ts --pass-held`; off by
  default, so the app and the other airports run as before; G2):
  - a push the start order refuses is crossed as a push still a minute off, and closes no zone
    (the fleet's snapshot says so: `startRefused`, new, optional, read only);
  - an aircraft on the ground standing still for 30 s closes a zone only within its reach, and
    holds vehicles short of the near part of its way only;
  - a vehicle held by an aircraft for 90 s on a two-way lane, or queued behind one so held,
    turns onto the road's other lane and takes the shortest way that keeps off the lanes ahead
    (`serviceRoute`'s new optional `avoid`), at most four tries a way;
  - no vehicle leaves a base whose way out an aircraft holds; one held before it is off its
    base stays there (its visit is sent again); one still at the position it is to leave waits
    there without counting as stuck.
- **Late flights in the curfew** (`ScheduleProfile.curfewLate`, G3): four of the overnight
  arrivals planned between 22:00 and 23:00 land between 23:05 and 23:50, and one departure of
  that hour is ready between 23:00 and 23:30, drawn by a random of their own; planned times stay
  (`arrivalLateS`, `departureLateS`). The operations release a late arrival as late as it comes,
  and a closing waits for the permitted late movements (G4).
- **Figures**: the ground vehicles' `inspect()` (behaviour-neutral) and `turnedBack`,
  `stayedIn`; the manifest's `run.curfewMovements` and `run.passHeld`.
- **The day** rebuilt with `--pass-held` into `a2/r2/715/tiles/a2-715` (the airport join only;
  the rest of round 6's `a2-r6` by junctions).

## Results

Decision note, "Measured". The day before (round 6's live day) and after (`--pass-held`), seed 2,
850 movements: vehicles taken out after standing 10 minutes 140 and 48; most standing a minute or
more at once 26 and 16 (08:01); the longest line 15 and 9; visits served 486 and 562 of some
1,120; 367 turns round. All 850 movements done (mean delay 821 s and 833 s). Late flights: four
landings at 23:12:55, 23:14:59, 23:30:43 and 23:34:01 (planned 22:28, 22:59, 22:23, 22:47) and the
permitted late departure off-block at 23:23:11 (planned 22:41); five more departures go after
23:00 from the day's own delays, as before. The seam on the page (`a2/r2/591/probes/seam-probe.mjs`):
51 aircraft each side at 03:00 and at 00:00, 51 the same, 0 m, nothing appears or vanishes, no
vehicle. Cars unchanged (84,116, 38,882, 1,541 at 07:50, 17:30, 00:10). Pictures in
`a2/r2/715/shots`.

## Tests

- `tests/tiled/T715-curfew-late.test.ts`: Frankfurt's schedule on seeds 1 to 3 has four late
  overnight arrivals planned 22:00 to 23:00 that land 23:05 to 23:50, and a late departure ready
  23:00 to 23:30; every other flight is as without the rule, the same for the same seed. On the
  synthetic airport with a curfew from 22:00, a late arrival lands in it and the runway closes
  after it; a late departure goes in it; without a delay the runway closes at 22:00.
- `tests/city/T715-pass-held.city.test.ts`: London City's morning with `passHeld`: no vehicle on
  an aircraft or another vehicle, the same run twice, the aircraft as without vehicles. Boston's
  07:00 to 08:00: vehicles turn round (18), none on an aircraft or another vehicle; 60 visits
  served against 55, 1 vehicle standing 10 minutes against 9.
