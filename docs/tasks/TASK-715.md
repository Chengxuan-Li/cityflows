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

(Filled in as the work lands.)

## Tests

(Filled in as the work lands.)
