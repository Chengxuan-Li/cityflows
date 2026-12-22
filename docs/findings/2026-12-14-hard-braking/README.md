# TASK-523: hard braking on the Lübeck region

Branch `claude/brake-lookahead` (off `claude/sim-speed`). The region's boundary checks for two step
rates (docs/findings/2026-12-13-sim-speed, section 7) found the micro engine itself braking at up
to -400 m/s²: from 07:55 to 08:05, 55,000 speed changes harder than -9 m/s². No car overlaps,
because a clamp holds it behind what it found; but it stops dead within a step. Goal: find what
produces them, and have cars plan those stops without overlapping.

## Where it stands

Behind `simParams.driver.anticipation` (on by default since 2026-12-15; off, the engine hashes as
before), on a 3 km window of the region (w3-3), 07:00 to 07:30:

| | off | on |
|---|---|---|
| speed changes harder than -9 m/s² | 14,419 | 2,413 (-83 %) |
| cars leaving r:47 (Geniner Straße, 13 m) | 409 | 436 (+6.6 %) |
| cars leaving r:6170 (Geniner Straße, 21 m) | 407 | 435 (+6.9 %) |
| trips completed | 899 | 941 (+4.7 %) |
| overlapping pairs, worst acceleration | 0, 1.5 m/s² | 0, 1.5 m/s² |

CPU against base: on the region from 07:00 to 07:30, two interleaved pairs (off, on, on, off), CPU
ms a simulated second over 07:15 to 07:30 is 104.7 and 106.4 off, 91.6 and 106.3 on (-12.5 % and
-0.1 % a pair, machine load 13 to 15 % in every run): no added cost, within noise. With the flag on,
3,402 cars drive at 07:30 against 3,517, and 2,994 trips complete against 2,869 (+4.4 %); the
two runs of each setting hash alike. Flag-off hashes at the six places: identical to the reference.

## 1. What brakes hard

A local probe tagged every speed change harder than -9 m/s² with what bound the car's acceleration
and position (its obstacle, any override, any clamp in the commit), the gap to its obstacle now and
a step before, whether it had lost a grant, and its lane's length and junction controls. Five 3 km
windows (w3-3, w1-4, w2-5, w0-2, w2-2), 07:00 to 07:09, flag off, 4,145 events:

| cause | share | worse than -50 m/s² | worst |
|---|---|---|---|
| a car comes off a movement onto a short lane and first sees the next junction's ungranted line | 84.0 % | 1,200 | -251 |
| a granted car at the line finds its exit blocked: the grant goes and it is held at the line | 6.6 % | 85 | -151 |
| a lower limit: IDM's free term after entering a slower lane or movement | 3.9 % | 17 | -107 |
| a new leader (a cut-in, a merge) | 3.3 % | 11 | -71 |
| others (keep clear, a portal, the creep cap, conflict zones) | 2.2 % | 33 | -162 |

The first: a car asks for its junction only from a lane, so on the movement before it neither asks
nor sees the next line. 71 % of all events are on lanes shorter than the car's comfortable stopping
distance, 66 % on lanes under 15 m: junction groups' inner roads and short plain links between OSM
nodes. Two roads of w3-3, r:47 and r:6170, carry 187 of its 3,058. And 88 to 90 % of these cars
were granted in the same step: `prepareTravel` sets the acceleration against the ungranted line
before `intersections.resolve()` grants it (resolve itself judges the car by its motion without
the line, `reservationAcceleration`), so the car brakes for a line its junction has just cleared.

## 2. What anticipation does

- The same-step grant. `prepareTravel` marks a car whose only binding stop is its ungranted line
  (no other override lowered its acceleration) and keeps its acceleration without the line: the
  same obstacles less the line. After `intersections.resolve()`, a marked car now granted (or on
  a continuation) takes that acceleration. No path is walked; only marked cars are revisited.
  The other stops it keeps include the virtual rears a car brakes for at its line: a yielded-to
  car's, a leaving bus's and an origin's courtesy gap. Without them a car granted in the step
  drove into the space it had just left a bus (T452's let-out, 45.9 s against at most 20 s).
- A red light ahead. On a movement, or granted towards one, a car whose route takes a movement
  from the next lane that shows red (`intersections.red`) brakes for that lane's line with
  `stopAcceleration` (TASK-443), from within its comfortable braking distance plus the decision
  distance, and only while a stop at 1.5 times its comfortable deceleration still suffices, so
  planning never brakes harder than the car would at the line.

Remaining on w3-3 with both (07:00 to 07:09, 543 against 3,511): short links ending at a yield or
without a signal (about 120 of the 199 stop-line events left), signals the route's next movement
does not predict, exits found blocked at the line (63), and limit drops (45).

## 3. Tried and left out

- A blocked exit planned ahead: the granted car checks its exit (`blockedExit`, `queueFull`) from
  its braking distance and gives the grant up there rather than at the line. Alone it is harmless
  in the town test; with the same-step grant the town gridlocked (7 respawns to 0). The lead kept
  the class as it is: the box rule exists against gridlock.
- A lower limit ahead: slow to the next segment's limit at half the comfortable deceleration. Alone
  it braked hard slightly more often in the town (823 against 801); with the other two parts the
  town gridlocked (4 respawns). Whether those respawns are the parts' doing or the run's chaos was
  not separated.
- Asking the next junction from the movement before it (the first plan's part 2) was not built:
  the same-step grant does what it was for without changing the intersection's grant and
  occupancy invariants.

Follow-ups: the short links ending at a yield or without a signal, which need the next junction's
gap acceptance read ahead; the blocked exits, which need a box rule that sees the exit filling
before the line; and the limit drops with a test that separates chaos from cause.

## 4. Checks

- tests/sim/T523-anticipation.test.ts: the grid and the town, an hour each, off and on: no more
  overlap, no more speed changes harder than -9 m/s², at least 95 % of the completed trips, no more
  failed trips or respawns; off equals the default.
- T443's defaults test names the new option.
- T22's zone clamp, also with anticipation: with the same-step grant the turning car enters its
  movement a step earlier, so the through car departs a step earlier (100 s, not 104 s) to meet
  it there; the clamp holds it at the zone (one zone stop), both trips complete, and the zones are
  sampled for 20 steps. The flag-off case is as it was.
- `npm run check`: exit 0 (453 test files passed, 1 skipped; 3,179 tests passed, 5 skipped).

## 5. A let-out held up by grants that cannot be used (flag off too)

With anticipation as the default, T452's let-out at a junction whose last 14 m are a lane of their
own failed: the bus stood 45.9 s in its bay (at most 20 s). It is not anticipation's doing. Asked
1 s after the bus signals instead of 3 s (`cooperativeYieldS`), the flag-off engine fails the same
way (38.4 s); with anticipation the traffic only stops leaving the bus a natural gap within 3 s, so
it has to ask, which flag off it never did in that test.

The bus stays in its bay on the spawn check that no movement into its lane is occupied. The
occupant is a car standing 6 m behind the line with a grant: the car ahead of it, at the line,
lost its grant when commit found its exit blocked (the bus's lane) and yields to the bus, while
the cars behind it keep theirs. A grant held by a car that cannot reach the movement before the car
ahead of it keeps every let-out on that lane waiting until the yielder's patience
(`missedTurnAfterS`) runs out, then the next one does the same.

Fix (`movementOccupied`): a grant holder standing behind an ungranted car on the movement's own
approach lane does not count as the movement's occupancy in the spawn check, for every let-out
that uses it (buses, origins, parking exits). Grants themselves are untouched. Dropping the
followers' grants with the leader's (tried first) also fixed T452, but put T12's one-lane
roundabout at low demand behind the signal (mean delay 38.4 s against 25.5 s): commit drops grants
for a full queue often at a ring's entries.
`T452 a bus that asks early is let out past grants standing behind the yielder` reproduces the
failure (38.4 s) without the fix.

Checks: the six hash places hash as before the fix, flag off (the reference) and flag on, with no
failed or gridlocked trip and no overlap; type checks, lint and format clean; the unit suite: 3,181
tests passed, 5 skipped; the build.

## 6. On by default

At the six hash places (15 sim minutes each), anticipation off -> on, with the let-out fix and the
virtual rears in:

| place | completed | speed changes harder than -6 m/s² | hardest (m/s²) |
|---|---|---|---|
| luebeck | 109 -> 111 | 1,587 -> 265 | -162 -> -151 |
| luebeck-region-w1-2 | 91 -> 91 | 448 -> 303 | -183 -> -88 |
| luebeck-region-w3-3 | 359 -> 387 | 8,755 -> 2,373 | -161 -> -155 |
| munich | 133 -> 133 | 928 -> 336 | -174 -> -167 |
| sindelfingen | 26 -> 26 | 43 -> 7 | -76 -> -13 |
| zurich-airport | 162 -> 166 | 2,358 -> 1,017 | -309 -> -248 |

No failed or gridlocked trip, no respawn and no overlap anywhere, either way. Off hashes as the
reference; the new default's hashes are in the commit that made it.

When this branch meets others, the pins (T46, T67, the six places) are recomputed on the merged tree,
not taken from either side. The traffic agent's simView heights fix (509ab89e, ramps and bridges)
may move the engine hashes in luebeck, w3-3, munich and sindelfingen on its own.

T12's claim that a second ring lane carries more when saturated held at 240 trips a pair only
because 240 saturated the one-lane ring. With anticipation it flows there, and ties the two-lane
ring. Mean delay (s) on T12's grid, off -> on:

| per pair | signal | one-lane ring | two-lane ring |
|---|---|---|---|
| 40 | 32.3 -> 32.3 | 15.2 -> 14.0 | 15.5 -> 14.0 |
| 240 | 50.2 -> 50.6 | 60.9 -> 25.2 | 27.8 -> 25.4 |
| 320 | 52.0 -> 55.0 | 283.8 -> 124.6 | 29.8 -> 25.1 |
| 400 | 52.1 -> 48.9 | 118.6 -> 157.8 | 48.8 -> 27.9 |

T12 now checks the saturated claim at 320 a pair, for both settings. The signal at 320 (52.0 ->
55.0) and the one-lane ring at 400 (118.6 -> 157.8) are single runs; the saturated one-lane ring
swings widely flag off as well (283.8 at 320, 118.6 at 400), and both read as within noise unless
repeats say otherwise. No trip failed or gridlocked in any of them.

Re-pinned for the default: T46's town (207 trips; mean travel time 138.36 -> 137.86 s), T67's
hashes. priority-heads' "option off equals the run before it" turns anticipation off with the other
options it predates.
