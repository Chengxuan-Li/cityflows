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

- **The airside model** (`src/sim/aircraft.ts`, generic for every airport; switches `T585`, all
  on by default, `T585=` off; decision note `docs/decisions/2026-12-26-fra-capacity.md`):
  - `a`: an arrival does not appear while an arrival ahead of it on approach is to park across
    its way in, nor while it is itself to park across the way of an arrival on approach behind it
    (TASK-340 held both for one on the ground); a tow does not start to rest across the way of an
    arrival on approach.
  - `h`: a wait on an aircraft parked across the way holds a sample short of where that aircraft
    pushes back (`parkedHold`), not only short of its body.
  - `r`: a ring of waits through such a wait may be opened by the started aircraft giving way to
    the parked one's movement.
  - `c`: one held by another's claims for a minute counts as waiting for it in the ring breaker.
  - `e`, `q`: an arrival goes before arrivals for another runway that would hold it (where they
    meet its way off before its tail is off, or still queued and too far to be there first).
  - `l`: an arrival does not appear while it would wait, before its tail is off, for an arrival
    ahead to its runway not sure to be off its way out by its own exit (it would go around).
  - `s`: a push goes before an aircraft standing still for 30 s where they meet.
  - `c` also in the progressive order's ring test, and `f`: a new pair's direction that would
    close a ring through one held by claims or standing on the way of the one to go first is not
    taken.
- **Flight operations** (`src/sim/flight-operations.ts`): an arrival cleared to an end costs
  900 m in the arrival-end spread (its slot on final; 750 m before, a departure's slot). Only
  configurations with several arrival ends see it.
- **The EDDF profile** (`frankfurtSchedule`): 850 movements (800 before), the A380 at weight 1
  (1.5). 850 is the highest volume whose three seeds' days completed with no stall and no
  diversion (mean delays 488 to 668 s); 1,000 completes on seed 1 only (973 of 1,000, 800 s). The
  locks left are two-way traffic over 25L's crossings and the south apron's taxilanes (decision
  note, "Why not more").
- **Behaviour-neutral diagnostics** for the benches: `fleet.holds()` (what each aircraft standing
  still waits for, who holds a runway gate or a claim) and `fleet.inspect(id)`.
- **The replayed day** at 850 movements, seed 2, with the ground vehicles, in the round's
  scratch test root (`a2\r2\585\tiles\a2-lite`). The bench's airport, with its apron service
  roads, gives other days than the airside alone: 726, 845 and 823 of 850 for seeds 1 to 3; seed 2
  is replayed.

## Tests

- `tests/sim/T585-push-hold.test.ts`: the deadlock, small. An E190 lands for K and a B777 behind
  it for J; parked, the E190 is towed to C2 (west, back along the B777's way) and departs from
  there. Before (`T585=`) the B777 never parks; now it parks once the E190 has left, with no
  deadlock. Towed east (to R), the B777 is not held.
- `tests/sim/aircraft-start-rule.test.ts`, the wake-spacing pair: the heavy parks at L2. At E1 its
  tail stood over the taxiway, and the medium, landed behind it, waited at E1 for good (the test
  only measured the touchdowns); it now waits in the air queue, so the pair cannot show the 5 NM.
- `tests/tiled/T579-schedule.test.ts` reads the profile's volume; unchanged.
