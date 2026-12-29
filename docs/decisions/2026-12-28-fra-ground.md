# Frankfurt's ground vehicles flow, and late flights in the curfew (TASK-715)

Status: test version on `task/715-fra-ground`, A2 round 6b. Nothing pushed or merged. Follows
`2026-12-27-fra-night-seam.md` (TASK-591, N2 and N4 and its "Left open").

## Decisions

- G1. **The jam's cause: vehicles queued behind aircraft held where they stand.** The vehicles
  stuck west of Terminal 1 were not locked by each other (no ring of waits between vehicles, no
  two-way single-lane lock: every stuck queue ended at a vehicle holding for an aircraft, with
  `blockedBy` -1, so the queue-cycle breaker had nothing to break). At the head of each queue a
  vehicle held short of an aircraft that stood still for ten minutes and more:
  - an aircraft ready for pushback or a tow whose start the fleet's start order refused (it
    waited for others to pass: `startWhy` "firstLegWait"), whose push space counts as due and soon
    from the moment it is ready (`movementBoxes`), and which closes every zone within half its size
    and 30 m (`zoneClosed`: any aircraft not `parked`);
  - an aircraft standing in a taxi queue, which closes every zone its route runs through from up
    to 250 m away, and whose way ahead (150 m) is swept space.
  The departure queues of the 850-movement day are long (mean delay 821 s), so these waits last.
- G2. **`passHeld`: vehicles pass aircraft held where they stand** (`createGroundVehicles`
  option, bench `--pass-held`; off by default, so the app and the other airports run as before).
  - A push the start order refuses is not taken to be a minute off: its space is crossed, as a
    parked aircraft's push still a minute or more off (TASK-350's rule), and the aircraft closes
    no zone. The fleet's snapshot says so (`startRefused`, new, optional, read only; the fleet
    does not use it). A push that starts with a vehicle in its space sends it off (`clearOut`), as
    before.
  - An aircraft on the ground standing still for 30 s closes a zone only within its reach (half
    its size and 30 m), not by its route from afar, and holds vehicles short of the near part of
    its way ahead only (the imminent part, at least 15 m). Once it moves again, every rule is as
    before.
  - These two alone took the day's removals at 11:15 from 59 to 40: aircraft that creep in a
    queue, and towed aircraft held for long, still held vehicles. So, as a driver does, a vehicle
    held by an aircraft for 90 s on a two-way lane, or queued behind a vehicle so held, turns onto
    the road's other lane (a short loop, waiting for that lane) and takes the shortest way that
    keeps off the lanes 60 m ahead of it (`serviceRoute`'s new optional `avoid`): on to its
    stand's access and its way in, or back to a base; at most four tries a way, 90 s apart.
  - A vehicle is not sent from a base whose first 25 m an aircraft holds (another base within
    TASK-316's 540 m is taken, or it waits); one held 90 s before it is off its base stays there
    and its visit is sent again (`stayedIn`); one still at the position it is to leave (an
    aircraft held across its way out) waits there and is not counted as stuck: TASK-591's
    10-minute rule is for vehicles away from their position.
- G3. **Late flights in the curfew by the schedule's own rule** (`ScheduleProfile.curfewLate`,
  Frankfurt's: `{ untilS: 3600, arrivals: 4, departures: 1 }`). Frankfurt's night curfew runs
  from 23:00 to 05:00; flights planned before 23:00 that run late may land until 24:00, and a late
  departure goes only by exemption (stated approximations of the rule). Each day four of the
  overnight arrivals planned in the hour before the curfew land late, at a time drawn from 23:05
  to 23:50 (and at least 15 minutes late), and one turn departing in that hour is ready only once
  the curfew has started (23:00 to 23:30). Overnight arrivals because their aircraft stay: the
  cyclic day's carry-out lands with its carry-in's registration and is towed to its night stand
  (TASK-591 N1), so 03:00 and 00:00 do not change. The planned times stay; the flights carry
  their lateness (`arrivalLateS`, `departureLateS`), drawn by a random of their own
  (`derive('curfew-late')`), so every other flight of the day is the same with or without the
  rule.
- G4. **The operations run them.** A late arrival is released as late as it comes; a late
  departure is ready no earlier than its late time; a closing concept waits for the permitted late
  movements on any run (up to their window), as the cyclic day's closing waits for the day's
  delayed ones (TASK-591 N2).
- G5. **Figures.** The ground vehicles' `inspect()` (behaviour-neutral: each vehicle on its way,
  what holds it, the aircraft holding it) for the benches; the manifest's `run.curfewMovements`
  (each landing and off-block in the curfew, planned and actual) and `run.passHeld`.

## Measured

The day, `--seed 2 --daily 850 --rederive-codes --wrap 3 --cyclic`, before (round 6's live day,
`airport/26f2ccac70939e41`; the base code run again gives the same figures) and after
(`--pass-held`, out `a2/r2/715/day/d5/airport`, in the test root `a2/r2/715/tiles/a2-715` as
`airport/7666b92a050f8e4e/`). Queues sampled every 10 s (`run.vehicleQueue`; before, from the
same sampling in `a2/r2/715/scripts/diag2.ts`).

| | before | after |
| --- | --- | --- |
| vehicles taken out after standing 10 min (`stuckLeft`) | 140 | 48 |
| most vehicles standing 60 s or more at once | 26 (08:01) | 16 (08:01) |
| longest line of vehicles each held by the next | 15 (15:32) | 9 (07:05) |
| vehicles turned round | 0 | 367 |
| visits served of planned | 486 of 1,121 | 562 of 1,119 |
| visits dropped | 580 | 506 |
| withdrawn in all (15 s or 90 s held by a vehicle, a cycle, cleared, stuck) | 554 | 571 |
| movements done of 850; mean, worst delay | 850; 821 s, 6,805 s | 850; 833 s, 6,805 s |
| the seam at 03:00 (run): aircraft each side, the same, max move; vehicles | 51, 51, 0 m; 0, 0 | 51, 51, 0 m; 0, 0 |

Steps on the way, removals by 09:00 (full day where run): base 52; G2's first two rules alone 16
at 08:00 and 40 by 11:15 (base 59); with turning round twice 16 (37 by 20:00, base 118). A
variant that refused a turn into another hold left more standing (20 by 09:00) and was reverted.

The late flights (`run.curfewMovements`, `scheduledLateS` the schedule's lateness): landings
OE-LKV A21N planned 22:23, landed 23:30:43; D-ACNG CRJ9 22:28, 23:12:55; D-AIXG A359 22:47,
23:34:01; D-AIFI A20N 22:59, 23:14:59; the permitted late departure JA572A B77W planned 22:41,
off-block 23:23:11. Five more departures went off-block after 23:00 from the day's own delays
(23:00 to 23:28; the evening's queue, as before), the last runway movement at 23:35:36
(`lastMovementS` 84,936; before 85,009).

The aircraft run as before until the first late arrival is held back from its planned time: the
fleet's hourly figures (aircraft out, movements done, mean delay, landed, departed, towed,
go-arounds) are those of round 6's day at every hour to 22:00. The hour files' keys differ from
round 6's in some tracks from 05:00 on, and a run of the base code (`ed542895`, without this
task) differs the same way: that is the base's recording and registrations (TASK-711's flight
identity, which round 6's day predates), not this change. The 07:50 apron has the same aircraft
and its vehicles, fewer of them in queues.

The build: 3,415 s wall on the shared server, peak working set 3.6 GB; the bridges 93 s.

## Why 48 and not 0

The vehicles still taken out stood behind an aircraft held where no turn helped: on one-way
lanes or where every other way runs through the lanes ahead (`turnFail` "one-way", "no-way"),
off the lanes on their own way into or out of a stand, or, having turned, on the turning loop
itself, which an aircraft's sweep also reached. They wait less than before (a quarter of the
standing at the peak) but still the full 10 minutes. A three-point turn instead of the loop, or
a vehicle that gives up its visit when no way is left (tried: it dropped more visits at London
City and Boston than it saved, and was not kept), are left open.

## Left open

- The airfield layer's lights follow the sim's timeline at the prevailing wind (TASK-589), not
  the replayed day: a late arrival after 23:00 lands on a runway drawn dark.
