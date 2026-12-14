# TASK-540 — Car motion: turns about the rear axle, smooth stops, no false stops at crossings

Status: built 2026-12-14 on `task/540-car-motion` from main `de1a8313` (Claude subagent for the lead); not merged
(the lead reviews).

**Owner report (2026-12-14).** "cars turn animation looks weird (turn center is now front of car) car stopping is
abrupt, and some forced stopping is happening at crossings (even at green light)".

Road behaviour is judged on whether it is right, not on delay: the delays below are reported, not gated.

## 1. Turns pivot on the front bumper (render)

**Cause.** A snapshot places a vehicle by its front bumper on the lane or movement it drives, with the path's
heading at that point (`engine.snapshot()`), and both the 2D particles (anchor at the front) and the 3D instances
(unit box from x = −1 to 0) were drawn from that pose. The body therefore pointed along the path's tangent at its
nose: in a turn it swung about its front bumper and its rear swept out of the turn, a bus by about 2 m at a city
corner. The convention is older than TASK-533; the near models with wheels made it visible.

**Fix (`src/render/vehicle-pose.ts`, `src/render/style.ts`).** The body points from its rear axle to its front: the
front stays on the path, the rear axle is the point a class's `rearAxleM` back along the path the vehicle drove (car
3.6 m, van 4.5 m, truck 7.8 m to the middle of its tandem, bus 8.65 m, as the TASK-533 bodies place their wheels),
and the heading is the chord between them. The rear wheels thus track inside the front ones, as with a real
vehicle's low-speed off-tracking. `VehiclePoses` keeps, per vehicle id, the segments it drove before its current one
(up to three, enough for a bus's reach over a short lane; dropped after a lane change or a jump the city's links do
not explain); a movement with no history reaches back over its own approach lane; behind the first known segment
the path continues straight back. The same pose feeds 2D and 3D (and the 3D detail levels), so all classes and both
views turn alike. A pose on a parking stall or stand (`poseLane`) is unchanged, as is the sim.

Evidence: `D:/cityflows-wt/540-shots/turn-strip-before-after.png` (frames `strip-base-0..7.png`,
`strip-after-0..7.png`): grid5x5 car 9 turning right at (118, 0), 07:02:59.9 to 07:03:01.3, every 0.2 s, the same
3D camera and the same sim steps on both trees (`strip.mjs`). On main the body swings about its nose and its rear
crosses into the opposite lane; on this branch the rear follows the approach lane into the turn. The 2D view,
checked in the preview at the same car, turns the same way. `src/render/vehicle-pose.test.ts`: the heading lags
the path's in a turn, a bus's more than a car's, and the reach back over the approach lane.

## 2. Abrupt stops (sim)

Measured in the sim, not the renderer: the 3D and 2D views draw each snapshot at constant speed for at most one step,
so a stop in one step in the sim is a stop in one frame on screen. Harness `D:/cityflows-wt/540-shots/stops.ts`
(temporary hooks in `engine.ts`, removed) records every stop from over 0.5 m/s, its braking profile and the rule that
held it, at scale 0.15 over 07:45 to 07:55 (Freiburg) and 08:00 to 08:10 (Munich).

Per-stop peak deceleration (m/s²), and 0.1 s steps braking over 4.5 and over 9 m/s² among moving cars:

| City | Tree | Stops | ≤2 | 2–3 | 3–4.5 | 4.5–9 | >9 | Median peak | Steps >4.5 | Steps >9 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Freiburg | main | 497 | 78 | 10 | 9 | 16 | 384 | 53.02 | 3061 | 2456 |
| Freiburg | this branch | 218 | 103 | 16 | 11 | 8 | 80 | 2.37 | 516 | 220 |
| Munich | main | 876 | 294 | 44 | 20 | 33 | 485 | 34.53 | 2394 | 1505 |
| Munich | this branch | 494 | 278 | 39 | 28 | 15 | 134 | 1.87 | 581 | 242 |

Stops whose last step braked at over 9 m/s² (a stand from speed within one step): Freiburg 290 to 45, Munich 371
to 86. There are fewer stops at all, mostly for the walk light (2.2). Most of what is left is a follower of a car
released at its line (parked below): in Munich 52 of the 86.

A typical case, Freiburg car 1111 at 07:45:00 on main: 10.5 m/s, 10.5, 10.6, then 0 in one step on r:2160 (a 4.6 m
lane into the signal n:1780, green). On this branch it drives through there and stops once, later,
at a red on r:1340, from 7.4 m/s over 4.4 s: 11.7 m/s² in the first step (IDM's response to a line it sees inside
its time headway, parked below), then 7, 5, 4 and under 3 m/s².

**Causes and fixes.**

1. **One-step grant latency** (bug; most of the snaps). A car asks for its movement within the decision distance;
   its grant came out of `intersections.resolve()` after the step's accelerations were set, so in that step it
   still braked for its line as if refused. On a lane shorter than a step's braking distance (a junction group's
   inner road, as Freiburg r:1558 into n:1247 at 2 m, or a link between two close nodes, as r:2160) the line was
   already within reach and the commit clamp stood the car at it from full speed, granted a step later. Fix
   (`engine.ts`): a car whose own ungranted line was its binding obstacle when it asked keeps, beside the line
   stop, the acceleration it has without that line (every other stop still applies), and takes it if granted in
   that step's resolve.
2. **Walk light flicker** (bug). At an actuated signal a waiting walker's call was placed only when its walk
   green was too short to cross; once the call extended the green, the next step saw enough and dropped it, so
   the green ran one step short every other step and the walker held the crossing (and the cars) every other step
   (Freiburg walker 1271, car 1428 on r:1568 at 07:54). Fix (`walkers.ts`): a walker waiting at a signal crossing
   keeps its call while its light is green.
3. **A later entrant's claim inside a junction group** (bug). The entry recheck at the line (TASK-131) released a
   granted car at full speed when a car granted after it had claimed a conflicting inner movement of the group
   (Freiburg car 1104 on r:1514 into the n:1349 group, car 1148). Fix (`intersection.ts`): a group keeps the cars
   granted into it (`groupClaims`); `blockedExit` reports the box to a requester that can still stop at its
   comfortable deceleration when its way through the group conflicts with a claimed car's, so it is refused while
   it can stop, not at the line.
4. **Red past the line** (bug). When the light turned red, every granted car still on its lane lost its grant,
   also one whose front was already over its stop line; it stood there, on the crosswalk, from full speed (T26's
   case). Fix (`intersection.ts`): a car over its line keeps its grant and clears the junction.
5. **A grant behind a car without one** (bug, found through T452). A car asks for its movement only behind a car
   on its lane that may go on, but it kept a grant once that car lost its own (its exit filled at the line): the
   grant held the movement occupied, nothing could use it, and a bus in its bay beyond the junction waited until
   a driver's patience ran out (T452 with a 14 m last lane: 46 s). Fix (`engine.ts`): it keeps its grant only
   behind a car that may go on, as it asks for one.
6. **Overspeed onto a slower road.** IDM's free-road term brakes at a(1 − (v/v0)⁴), up to 10 m/s² for a car entering
   a movement or road with a lower limit. Fix (`idm.ts`): above its desired speed a driver slows at no more than b,
   the free-road term of Treiber and Kesting's improved IDM; below it IDM is unchanged.

**Parked (two attempts each, reported).**

- *Exit-full at the line.* The entry recheck also releases a granted car whose exit filled since its grant, at the
  line, at full speed (Freiburg car 1440 on r:1478 into n:1477, group 10). Attempt 1 rechecked the exit from the
  decision distance on, while the car can still stop; attempt 2 let a car that can no longer stop at twice its
  comfortable deceleration keep its grant. Both cut the remaining snaps by about 40 in Freiburg but broke T53 (a
  car must not stand on the exit crosswalk), T471, T66 (box cycle) and exit-room; a car that cannot stop and may
  not enter needs a rule for where it then stands, which is a box-rule redesign. They make most of the remaining
  "leader" snaps in the table (followers of a car released at its line).
- *IDM's approach to a line seen late* (a line the car learns of inside its time headway): IDM brakes up to twice
  the constant deceleration that stops it there. Capping it at that deceleration changed T58's head-detour case (a
  head then stood on a movement for the rest of the run) and keep-clear stands; dropped.
- *Cars refused at speed on a short lane* (red, box or conflict at a node 2 to 10 m after the previous one, as
  Freiburg r:821 into n:798, r:445 into n:360; Munich r:984 into n:1353): they need to ask across the short link
  before entering it, and a car holds one movement's grant at a time; a look-ahead request is a sim redesign.

## 3. Forced stops at crossings at a green light

Cases found (Freiburg, scale 0.15, 07:45 to 08:00), with their cause:

| Case | Rule that stopped it | Verdict | Fix |
| --- | --- | --- | --- |
| car 1111, r:2160 into signal n:1780, green, 07:45:00 | line, one step before its grant | bug | same-step grant (2.1) |
| car 1428, r:1558 into the n:1247 group, 07:53:16 | line on a 2 m inner road, one step before its grant | bug | same-step grant (2.1) |
| car 1428, r:1568, walker 1271, 07:54:04 | walk green one step short every other step | bug | held walk call (2.2) |
| car 1104, r:1514 into the n:1349 group | group conflict with a later entrant, at the line | bug | group claims (2.3) |
| car 1440, r:1478 into n:1477 (group 10) | exit full at the line | bug | parked (see above) |
| T26: amber, front over the line at red | grant withdrawn past the line | bug | red past the line (2.4) |
| cars giving way to a walker on the crossing, to an opposing stream in a permissive turn, to a full exit decided from the decision distance | walker hold, conflict, box | legitimate | none |

The sim worker gets the compiled city by structured clone from the page; the node side tables a clone drops
(junction corners and signalised-crossing marks, TASK-537) are read only by the compile and the page's drawing, not
by the engine (`src/sim` does not import them), so the worker's run is the compile's.

## Delays (reported, not gated)

Mornings 07:00 to 10:00 at scale 0.15, demand seed 1 (`D:/cityflows-wt/540-shots/delay.ts`):

| City | main mean delay | TASK-540 | completed (main → TASK-540) |
| --- | ---: | ---: | ---: |
| Freiburg | 61.9 s | 35.9 s | 1,528 → 1,535 |
| Munich | 93.6 s | 76.0 s | 2,572 → 2,592 |

Most of it is the walk-light flicker (cars held every other step at actuated crossings) and the one-step stops.

## Re-pinned

State hashes that pin the whole run move with any sim change; none of them pins these rules' subject:
`tests/sim/T443-driver-options.test.ts` (T443 and T445 pins), `tests/sim/priority-heads.test.ts` (R1@400, R3, J1,
J2), `tests/sim/T46-vehicle-classes.test.ts` (cars-only town: 0.56 s less delay per trip, same 207 trips),
`tests/sim/T67-car-ownership.test.ts`. `tests/sim/T22-zone-timing.test.ts`: the movement-entry case departs the
turning car a step later (granted in a step, it now moves in it), and the shared-exit case runs with a firm b so
both cars slow to the patched limit on their paths (improved IDM no longer brakes at 10 m/s² for it).

## Gates (2026-12-14, Windows)

- `npm run check`: typecheck, lint, format, `Test Files  425 passed | 1 skipped (426)`, `Tests  3066 passed | 5
  skipped (3071)`, `✓ built in 1.37s`, exit 0.
- `npm run test:city`: 104 of 105 files passed on the first run; Freiburg's showcase morning hash moved (re-pinned
  above, 1,535 completed, no gridlock, no stalled heads); `tests/city/freiburg.city.test.ts` then 6 passed.
- `npm run test:traffic:light`: `Test Files  2 passed (2)`, `Tests  5 passed | 1 expected fail (6)`.
- `npm run test:e2e:light`: 85 passed, 1 skipped, 1 failed: gate1-save, the known flake (fails on main about two
  runs in five); it passed on its rerun.
- 3D vehicle specs: V524-wet-snow, V525-first-look, V536-near-vehicles, vehicle-classes (V100) and
  T54-parking-motion: 6 passed (with gate1-save).
- Preview: grid5x5 on this branch in 2D and 3D, the turning car stepped through its turn and played at ×1; no new
  console errors (403s for remote resources only).

Files: `src/sim/engine.ts`, `src/sim/intersection.ts`, `src/sim/walkers.ts`, `src/sim/idm.ts`,
`src/render/vehicle-pose.ts`, `src/render/style.ts` (`rearAxleM`), `src/render/vehicle-pose.test.ts`; tests above.
