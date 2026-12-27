# Frankfurt's day with no seam at 03:00 (TASK-591)

Status: test version on `task/591-fra-night-seam`, A2 round 5. Nothing pushed or merged. Follows
`2026-12-26-day-traffic.md` (TASK-587, T11: the aircraft's seam at 03:00) and
`2026-12-26-fra-aircraft.md`, `-fra-capacity.md`, `-fra-jet-bridges.md`.

## Decisions

- N1. **The day is cyclic: an overnight carry-out is its carry-in a day later.** The schedule
  (`generateFlightSchedule`) draws each overnight turn once and lists it twice, a day apart: the
  carry-in (in last evening, out this morning) and the carry-out (in this evening, out tomorrow
  morning), same type. The run placed the carry-ins at the first free stands at the start and
  gave each carry-out its own registration and its own night stand, so the evening could not
  meet the morning. With `createFlightOperations(..., { cyclic: {} })`:
  - each carry-out is paired with its carry-in (the same turn a day earlier; where a day's pacing
    moved the times, as London City's, the carry-in of its type nearest in time);
  - it lands with the carry-in's registration (`requestArrival`'s new `registration`);
  - its night stand is the stand the carry-in stood on at the start. Its tow away after landing
    (`towAway`, overnight) goes there first, and leaves the other pairs' night stands to them while
    another stand is free; a carry-out of a remote stand kind lands for it first;
  - in the curfew, a carry-out parked anywhere else is towed there once the stand is free, planned
    on the tow's notice so a tug comes (`positionForNight`). Carry-outs that each stand on the next
    one's night stand, round to the first, would wait for each other for ever: the first of them is
    towed to a free stand that is no one's night stand, and the others then go in turn.
  So at the run's 27:00 every overnight aircraft stands where it stood at 00:00 (and 03:00), with
  the same registration, type and pose (the same lead-in's end): the day replays with no seam.
- N2. **The day's delayed movements still go in the curfew.** Five of the live day's departures
  had not gone at 23:00 and waited for the runways to open at 05:00; at the run's 27:00 they still
  stood, and at 03:00 they vanished. Three were delayed; two were stuck since the morning (N3).
  With `cyclic`, a closing concept (Frankfurt's curfew from 23:00) waits while an arrival of the
  day is still to come or land, or a departure of the day is still on the ground, up to 3 hours
  (`lateUntilS`); the runways close once the last has gone. Frankfurt does let some delayed
  movements in after 23:00; this is the model's simplification of it, said in the figures.
- N3. **A start-order deadlock at Terminal 2 is broken** (`createAircraftFleet(..., {
  yieldUnstarted: true })`). Two widebodies stood ready for pushback from 05:32 and 06:35 to the
  end of the live day (the fleet's `inspect`): EAOU (A359), towed off its arrival stand, waited
  at its stand for WIHG (A333), parked across its push, to be gone; WIHG's departure was refused
  by the start order (`order`), because EAOU, admitted and with its body already where its push
  starts, "could no longer wait" and would end its tow across WIHG's way. Neither ever moved, and
  EAOU stood on a carry-in's night stand. With the option, one not started that waits at its
  stand for this one to leave can wait there for this one's movement too, so this one goes first
  and the other waits until it has passed. It applies only where the other already waits for
  this one to be gone, so only to such deadlocks. WIHG now pushes at 06:40 and EAOU, towed,
  departs after 07:10.
- N4. **The night is calm** (`createGroundVehicles(..., { startTugs: false, stuckLeaveS: 600 })`):
  - TASK-356 placed a tug at the nose of each carry-in whose first push is a pushback, from the
    start of the run: two tugs stood there from 00:00 to their pushes after 05:00, and at 03:00
    they appeared from nowhere. They now come as any other tug, before the push.
  - Vehicles froze in a jam on the service lanes west of Terminal 1's apron, one after another
    from 05:45 (19 by 15:30), and stood there for the rest of the day and the night: holds at
    junctions and merges that the queue-cycle breaker (`breakQueueCycles`, which follows
    `blockedBy` between moving vehicles) does not see. A vehicle standing still away from its
    position for 10 minutes now leaves the simulation, as one held off by another already does
    after 15 s (496 times on the live day). The jam itself is left open.
- N5. **The jet bridges of a cyclic day** (`bench/fra-jet-bridges.ts`): its tracks are joined in
  the run's time (the hours before the wrap a day later) and docked over two of its days, each
  overnight aircraft one stay from its arrival to its departure (the carry-out's track joined to
  its carry-in's at the wrap); the second day's transitions are kept by the clock, with each
  bridge's state at 00:00 and at 03:00 a transition of its own. Other days dock as before (the
  live day's file comes out the same, byte for byte).
- N6. **Probes read the drawn poses**: `window.cityflowsTiled.airportPoses()` gives the
  registration, type, position, heading and state of each aircraft, and each vehicle, as the
  airport layer last gave them to the drawing classes.
- N7. **All three options are off unless asked for.** The app and the other airports' runs
  (London City, Zurich, the fixtures) are unchanged; `bench/fra-flight-day.ts --cyclic` turns
  them on (it needs `--wrap`). The manifest's `run` gains `cyclic` and `seam`, and the ground
  vehicles' figures `stuckLeft` (additive).

## Measured

The day (lab server, shared): `--seed 2 --daily 850 --rederive-codes --wrap 3 --cyclic`, 62 min
(3,720 s, of which 675 s opening and compiling); the bridges 86 s. Out:
`E:/cl_github/cityflows-scratch/a2/r2/591/day-c2/airport` (26 files, 3.25 MB; the live day
3.01 MB), in the test root `a2/r2/591/tiles/a2-lite` as `airport/26f2ccac70939e41/`
(release `releases/2d7e3743127361f6.json`: the live one with `join.airport` replaced).

The seam (the manifest's `run.seam`, the run at 03:00 against 27:00): 51 aircraft each side, 51
of the same registration, type and state, 0.000 m and 0.0000 rad apart; 0 ground vehicles each
side. The last movement at 23:36:49. The hour files (a2/r2/591/scripts/seam.ts): at 03:00 and
00:00 the same 51 aircraft within 0.00 m, no vehicle; the jet bridges all at rest either side of
both. At every other hour boundary only movement (at most 10.5 m in 0.1 s, an aircraft rolling).

On the page (a2/r2/591/probes/seam-probe.mjs, `window.cityflowsTiled.airportPoses()` every
frame, the clock at x1):

| | live day | new day |
| --- | --- | --- |
| 02:59:59.9 to 03:00, aircraft | 56 to 51, 0 the same | 51 to 51, 51 the same, 0 m |
| 02:59:59.9 to 03:00, vehicles | 19 to 2 (18 vanish, one 264 m jump) | 0 to 0 |
| 23:59:59.9 to 00:00 | 56 to 56, 19 to 19 vehicles | 51 to 51, 0 vehicles |
| frames sampled (03:00, 00:00) | 2,921, 2,837 | 2,921, 2,837 |
| apron pixels changed at 03:00 (> 40 of 255) | 1,479 | 0 |

The day against the live one (a2/r2/591/scripts/compare-days.ts):

| | live day | new day |
| --- | --- | --- |
| movements done of 850 | 845 | 850 |
| mean delay, worst | 709 s, 8,781 s | 821 s, 6,805 s |
| held, diverted, go-arounds | 2, 0, 21 | 1, 0, 31 |
| tows | 194 | 211 |
| most aircraft on the ground | 71 at 06:34 | 71 at 06:34 |
| parked places used | 200 | 209 |
| registrations | 476 | 425 (51 fly in again) |
| most vehicles out | 63 at 17:01 | 53 at 07:51 |
| vehicle-minutes standing 10 min or more | 21,812 | 2,127 |
| vehicles stuck at the end | 19 | 0 (140 left after 10 min) |
| visits served | 413 | 486 |
| bridges: dockings, bridges used, most docked | 170, 16, 10 | 148, 17, 11 |

The aircraft are the live day's, track for track, to 06:00, where N3 lets WIHG go.

London City (`tests/traffic/T591-cyclic-flight-day.test.ts`, seeds 1 and 2): the apron at 27:00
is the apron at 03:00 (9 aircraft, within 0.01 m), no vehicle at either.

## Left open

- The service-lane jam west of Terminal 1 (N3): its cause is not found; stuck vehicles leave
  after 10 minutes instead.
- The curfew's exceptions are modelled as "the day's delayed movements go" (N2), not as
  Frankfurt's rules.
