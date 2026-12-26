# TASK-585: Frankfurt beyond 800 movements a day, without the deadlock

Round 3 of the Frankfurt Rhine-Main tiled view (lead, 2026-12-26). Follow-up of TASK-579.

## Problem

- **A first-day deadlock.** TASK-579's EDDF day stalls on some seeds at every volume from 800: a
  B747-8 arrival taxis up to an A330 parked across its way and stops inside the A330's push; the
  A330's tow, ordered after the B747, waits for it to pass, and the B747 cannot pass before the
  A330 has left. The ring breaker never lets one started give way to one not started, and the
  stopped B747 could not give way anyway (it stands in the push).
- **The day is capped at 800 movements** (`frankfurtSchedule.dailyMovements`), against Frankfurt's
  1,100 to 1,300; above it the days stall or queue arrivals.

## Change

- **The deadlock class** (`src/sim/aircraft.ts`, generic for every airport; switches `T585`, all
  on by default, `T585=` off):
  - `a`: an arrival does not appear while an arrival ahead of it, still on approach, is to park
    with its body across its way in (TASK-340 already held it for one on the ground). It waits in
    the queue, and the flight operations' stand changes apply as for one stepped out (TASK-363).
  - `h`: a wait on an aircraft parked across the way holds a sample short of where that aircraft
    pushes back (`parkedHold`: its admitted push, else every push its stand offers its type), not
    only short of its body.
  - `r`: a ring of waits through such a wait may be opened by the started aircraft giving way to
    the parked one's movement (it cannot pass before that one has left).
- **Behaviour-neutral diagnostics** for the benches: `fleet.holds()` (what each aircraft standing
  still waits for, and at a runway gate who holds the runway) and `fleet.inspect(id)`.

## Tests

- `tests/sim/T585-push-hold.test.ts`: the deadlock, small. An E190 lands for K and a B777 behind
  it for J; parked, the E190 is towed to C2 (west, back along the B777's way) and departs from
  there. Before (`T585=`) the B777 never parks; now it parks once the E190 has left, with no
  deadlock. Towed east (to R), the B777 is not held.
- `tests/sim/aircraft-start-rule.test.ts`, the wake-spacing pair: the heavy parks at L2. At E1 its
  tail stood over the taxiway, and the medium, landed behind it, waited at E1 for good (the test
  only measured the touchdowns); it now waits in the air queue, so the pair cannot show the 5 NM.
