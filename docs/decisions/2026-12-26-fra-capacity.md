# Frankfurt beyond 800 movements a day, without the deadlock (TASK-585)

Status: test version on `task/585-fra-capacity`, A2 round 3. Nothing pushed or merged.
Decisions taken alone (owner away), each behind a switch of the airside model (`T585`, all on
by default, `T585=` turns them off) so the day before them can be run again.

## What was wrong

TASK-579's EDDF day stalled on some seeds at every volume from 800 (decision note
`2026-12-26-fra-aircraft.md`, "Does FRA saturate"). Traced on seed 2 at 800 (`fleet.inspect`, a
new behaviour-neutral probe, with `fleet.holds`):

1. An A330 lands for B27 and a B747-8 behind it, both on approach at once. The A330 parks with
   its body across the B747's way along taxiway N. TASK-340 kept an arrival from appearing while
   one on the ground was to park across its way, not one still in the air.
2. Parked, the A330 is to be towed away; its tow (and before it, the B747 on the ground) is
   ordered after the B747, which taxis up to the A330 and stops short of its body: inside its push.
3. The tow waits for the B747 to pass; the B747 cannot pass before the A330 has left. The ring
   breaker does not let one started give way to one not started, and the B747 could not give
   way anyway (it stands where the A330 pushes).

The same small case is `tests/sim/T585-push-hold.test.ts` (an E190 for K, a B777 behind it for J,
the E190 towed west to C2): before, the B777 never parks.

## Decisions

- C1. **An arrival does not appear while one ahead on approach is to park across its way** (`a`),
  as TASK-340 already held it for one on the ground. It waits in the queue; the flight
  operations' stand change for an arrival stepped out behind a parked aircraft (TASK-363, 369)
  applies once the other has parked. The other way round, an arrival does not appear while it is
  to park across the way of an arrival on approach behind it (at B27 an A330 landed after an A380
  and parked across its way along N first), and a tow does not start while it is to come to rest
  across the way in of an arrival on approach (not of one still queued: that one may be waiting
  for the tow to leave).
- C2. **A wait on an aircraft parked across the way holds short of its push** (`h`,
  `parkedHold`): a sample short of where the parked aircraft's push sweeps (its admitted push,
  else every push its stand's lead-in root offers its type), where the waiting one can still stop
  there; else short of the body as before. Standing in the push, it kept the other at its stand.
- C3. **The ring breaker lets one started give way to one parked across its way** (`r`): where it
  waits for that one's parked body anyway, it cannot pass before that one has left.
- C4. **Claims count in a ring** (`c`): one standing still for 60 s, held by another's claims and
  by no wait, is taken as waiting for that one when rings are looked for, so a ring through it is
  broken where one of its waits can be turned round.
- C5. **An arrival goes before arrivals for another runway that would hold it** (`e`, `q`): where
  one for another runway (queued or on approach) meets its way off before its tail is off, that one
  waits for it instead, where it can wait beyond its own tail-off point (`e`); a queued arrival for
  another runway that cannot be where their ways meet until well after it is past (TASK-330's
  `beyondHorizon` test for a starter, `aheadOfQueued`) no longer holds it in the air (`q`). Else it
  stays queued rather than appear and go around at its landing commitment.
- C6. **Nor behind one to its runway not sure to be off its way out** (`l`): an arrival that
  would wait, before its tail is off, for an arrival ahead to its runway that its landing
  commitment would not count as past in time (`leaderPastS`), stays queued.
- C7. **A push goes before one standing still in its way** (`s`): a departure or tow whose push
  waits for an aircraft on the ground that has stood still for 30 s short of where they meet (held
  by others, it may stand for long) pushes first, and that one waits for it where it stands. Of the
  start refusals on a 1,000 day, waiting for a moving aircraft to pass the push came to some
  60 aircraft-hours (seed 3), most of the departures' delay.
- C8. **The progressive order's ring test sees claims and those standing on the way** (`c` in
  `waitsOn`, `f`): a direction of a new pair (`extendOrder`) that would close a ring through one
  held by another's claims, or through one standing on the way of the one to go first, is not
  taken (the other is, or the chain is opened, as for a ring of waits).
- C9. **Arrivals spread over the arrival ends by their slot on final** (flight operations
  `arrivalQueueCostM`, 900 m, against 750 m for a departure's slot): only where a configuration has
  several arrival ends (Frankfurt's); London City, Zurich, Boston and Heathrow use one.
- C10. **Fewer A380s** in the EDDF mix (weight 1, was 1.5): Lufthansa flies its A380s from
  Munich; Frankfurt sees some five A380 rotations a day. At 1,000 movements the 1.5 gave eight, and
  with seven stands that take one the A380s held and diverted.
- C11. **Runway use unchanged.** Arrivals 25R, 25C, 25L and departures 25C, 25L, 18 as TASK-579
  set them. Frankfurt's own concept (arrivals 25R and 25L, departures 25C and 18), and 25L for
  arrivals only with 25C mixed, ran worse on the same rules at 1,000 (stalls by 08:00 on two
  seeds of three, mean delays up to 1,350 s by noon).

## Results

Whole days on the airside alone (the A2 unit z11-1072-694's airport compiled without its roads,
codes derived again, 0.1 s steps; the
sweep script `a2\r2\585\day.ts` in the round's scratch folder). Completed of scheduled, mean
delay, diverted, go-arounds; "stall" is a lock-up (aircraft waiting on each other, nothing
completing for half an hour), with when it began. Final rules (all switches on):

| A day of | Seed 1 | Seed 2 | Seed 3 |
|---|---|---|---|
| 800 | 782/800, 467 s, 0, 30 | stall from 08:30 (185 by 10:00) | 780/800, 467 s, 0, 23 |
| **850** | **844/850, 526 s, 0, 23** | **846/850, 668 s, 0, 29** | **845/850, 488 s, 0, 25** |
| 900 | 894/900, 577 s, 0, 31 | 865/900, 680 s, 0, 24; stall from 22:15 | stall from 10:30 (252 by 11:00) |
| 950 | 941/950, 723 s, 0, 32 | 940/950, 919 s, 0, 20 | stall from 21:30 (846 by 22:00) |
| 1,000 | 973/1000, 800 s, 1 (a 747-8 at 21:24), 30 | stall from 16:30 (566 by 16:00) | stall from 18:30 (733 by 21:00) |
| 1,100 | 990 by 22:00, 954 s, 4 diverted (without `c` in `waitsOn` and `f`) | stall from 08:00 | stall from 09:30 |

Before (TASK-579's rules, same script): 800 seed 2 stalled from 07:30 (153 by 10:00); 1,000
seed 1 stalled from 07:30 (156 by 11:00), seed 2 977/1,000 with a mean delay of 1,213 s and
82 go-arounds, seed 3 stalled from 20:00 (818 by 22:00); 1,100 seed 1 544 by 14:00 at a mean
delay of 1,653 s. With `a`, `h` and `r` alone, 800 seed 2 went to 797/800 (801 s, 68 go-arounds)
and the 1,000 days to 964 (1,342 s), 807 (a stall at 21:44) and 977. The arrival rules (`e`, `q`,
`l`) cut the go-arounds of a 1,000 day from 77 to 27 (seed 3) and the mean delay by about a
third; `s` took a further 5 to 15 % off the delays (the departures' starts).

So the day is **850 movements**: the highest volume run whose three days completed with no
stall and no diversion, at mean delays of 8 to 11 minutes. Frankfurt's real day (some 1,200 to
1,300) is not reached, and 1,000 completes on one seed of three.

Why not more. The parked-in-the-way deadlock is gone from every run above (`fleet.inspect` on
the stalled days finds none). What stops the days from 900 is another lock: aircraft ordered,
each, to wait for another that cannot pass it, where traffic runs both ways along one lane:

- **25L's crossings** (M7, M9 and R7 between 25C and 25L, x -7,200 to -7,820): aircraft cross
  25L both ways (arrivals from 25C to the south apron and cargo stands, departures and tows from
  there to 25C and 18, the evening's tows to the remote stands). One holding at the crossing is
  ordered after one coming the other way, which is ordered after one queued behind the first.
- **The south apron** (R5, S8, around x -7,100, y 8,250): three aircraft each waiting for the
  next, inside each other's ways.

The ring breaker finds these rings but none of their members can stop short of another any more
(each stands where the other must pass); `c` and `f` keep the progressive order from closing
such a ring through one standing still, but in the stalled days the ring closed between moving
aircraft before any stood (the same stalls came with and without them). Removing that class needs
the airside model to keep a single-lane stretch to one direction at a time (a direction lock over
the stretch between two junctions, or holding one at the junction before it until the other way is
empty), or a tug to back one out; both change how every airport orders its traffic, and were not
attempted here.

City mode. London City's and Boston's days, the large-airport pins, the jet bridges and the
Heathrow vacating test are unchanged. Zurich's flight day completes as before (170 of 170, no
go-arounds); its mean delay is 153.4 s against 151.3 s: rule `l` holds an arrival or two in the air
queue behind a leader that would not be off their way out in time (none of them went around
before either).

**The replay bench's airport differs.** `bench/fra-flight-day.ts` compiles the whole unit, roads
included, and the apron service roads move some stands' stops back (TASK-320, the parked body
clear of the road): the same rules and seed give another day (TASK-579 found them the same to the
second; they no longer are). On that airport, at 850 (the airside alone, `day-full.ts`, the
aircraft as the replay has them to the movement):

| 850, the bench's airport | Seed 1 | Seed 2 | Seed 3 |
|---|---|---|---|
| Completed, mean delay, diverted, go-arounds | 726/850, 512 s, 0, 21 | 845/850, 709 s, 0, 21 | 823/850, 573 s, 0, 18 |

None locks up on the ground; on seed 1 the arrivals stop being let in from 20:30 (77 queued at
the curfew, the ground nearly empty), on seed 3 27 are left at 23:00. The heads of the arrival
queues wait for a stand whose way in a parked aircraft without a movement stands across
(`behindParked`, 11,000 to 18,000 s a day: in the evening the night's aircraft park and stay, and
the stand changes of TASK-369 find no other stand), and on seed 1 also for parked departures in
their way that do not start (`unstarted:parked-departure`, 12,500 s each at 25C and 25R): such a
departure would wait for the queued arrival in turn, and by TASK-329's rule it does not start
while it would wait for one not started. Rule `u` (a departure or tow passes a queued arrival that
waits for it to leave) undoes that pair; it is in the code, off by default, as it was found after
the sweep and is not measured on whole days. Of the bench days at 850 seed 2 is the cleanest, and
it is the one replayed.

The replayed day: 850 movements, seed 2, with the ground vehicles (`bench/fra-flight-day.ts
--seed 2 --daily 850 --rederive-codes`), in the test root `a2\r2\585\tiles\a2-lite`.
