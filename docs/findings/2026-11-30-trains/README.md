# Stateful trains against the old timetable (TASK-423, prototype)

2026-11-30, `171aeb40`, Node 24. Nothing in the app imports `src/sim/trains/`. Tables and pictures:
`node --experimental-strip-types --import ./bench/register.ts bench/train-prototype.ts docs/findings/2026-11-30-trains`.
Synthetic service throughout, not observed operation.

**Where the old table is physically possible the two agree exactly (under 0.01 m). Where they differ, the old table runs
trains closer than they can brake, or through each other at switches and crossings.**

## Agreement, no delay, two hours (00:00 to 02:00 after a warm-up)

All ten rail archives; `grid5x5` and `town` have no rail. "Differs" is more than 5 m or 1 s at any second.

| City | Routes | Trains | Same | Differ | Why | Worst |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| Boston Logan | 2 | 62 | 62 | 0 | | |
| Freiburg | 13 | 320 | 211 | 109 | fouling 21, braking distance 41, behind a late train 47 | 1,321 m, 232 s |
| Heathrow | 1 | 16 | 5 | 11 | braking distance | 301 m, 15 s |
| London City | 6 | 166 | 166 | 0 | | |
| Lübeck | 3 | 62 | 62 | 0 | 2.6 m, 0.1 s at most | |
| Munich | 24 | 508 | 468 | 40 | braking distance 20, the same and fouling 20 | 473 m, 17 s |
| Philadelphia | 8 | 238 | 238 | 0 | | |
| Sindelfingen | 2 | 41 | 41 | 0 | terminal services included | |
| York | 4 | 82 | 82 | 0 | | |
| Zurich | 7 | 184 | 184 | 0 | | |

- **Braking distance.** The old table lets a train enter a section 0.02 s after the one before has left it. A train at 100 km/h
  needs 480 m to stop, so it must see the section free that far ahead; it brakes or waits outside instead. With blocks alone (no
  zones) 72 trains in Freiburg (5.5 s at worst), 40 in Munich (17 s) and 11 at Heathrow (15 s) still differ. All 11 at Heathrow brake
  for `rt:29709`, one 3,750 m block without a signal whose far end is a platform.
- **Fouling.** The old table reserves tracks, not the point where two tracks meet. By a check that knows nothing of blocks
  (centre lines of two bodies under 2 m on one level) the old table has bodies in each other for 38 s of every 720 s in
  Freiburg (trams at one node by Bertoldsbrunnen, at 0 m, and two trains on the Höllentalbahn) and 12 s in Munich. The new one: none, anywhere.
- **Behind a late train (Freiburg Hauptbahnhof).** Two opposite routes share one platform track at a train every 120 s. The table
  interleaves them to 0.02 s; with the fouling zones at both ends one full turn takes longer than the headway, so lateness grows over
  a few turns until a train loses its slot and the pattern resets. That service is more than the line can carry under these rules.
- Every differing train has a first wait on record; none is unexplained.

Requested times instead of the table's (seconds outside the map, mean and worst): Freiburg 9.6, 73 old against 15.7, 204 new;
Heathrow 15.5, 31 against 0, 0; Munich 2.8, 39 against 0, 0; the others 0 in both. At Heathrow and Munich the old table
holds a train outside for a section it meets later; a train that can wait at a signal comes in.

## Incidents from minute 30

Against the same run without the incident; a train is hit when it is 5 s or more later. Standing counts trains at a signal
or the map edge at once, in brackets without the incident. No overlap and no shared block in any run.

| City | Incident | Hit | Sum | Worst | Standing | Recovered after | Sum at 5% margin |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Boston Logan | dwell +120 s | 2 | 149 s | 120 s | 1 (0) | 200 s | 150 s |
| | `rt:21439` closed 300 s | 1 | 197 s | 197 s | 1 (0) | 52 s | 191 s |
| Freiburg | dwell +120 s (Hauptbahnhof) | 28 | 3,228 s | 161 s | 3 (2) | not in two hours | 3,347 s |
| | `rt:12592` closed (tram trunk) | 5 | 518 s | 173 s | 3 (2) | 386 s | 474 s |
| Heathrow | dwell +120 s | 2 | 266 s | 139 s | 1 (0) | 492 s | 284 s |
| | `rt:29770` closed | 2 | 161 s | 87 s | 1 (0) | 905 s | 137 s |
| London City | dwell +120 s | 2 | 127 s | 120 s | 1 (0) | 409 s | 120 s |
| | `rt:9904` closed | 1 | 112 s | 112 s | 1 (0) | 119 s | 105 s |
| Lübeck | `rt:13457` closed (no stops) | 1 | 51 s | 51 s | 1 (0) | 46 s | 51 s |
| Munich | dwell +120 s | 1 | 120 s | 120 s | 1 (1) | 42 s | 120 s |
| | `rt:10377` closed | 2 | 301 s | 260 s | 2 (1) | 100 s | 299 s |
| Philadelphia | dwell +120 s | 1 | 120 s | 120 s | 0 (0) | 91 s | 120 s |
| | `rt:10434` closed | 6 | 594 s | 268 s | 3 (0) | 517 s | 573 s |
| Sindelfingen | dwell +120 s | 1 | 120 s | 120 s | 0 (0) | 42 s | 120 s |
| | `rt:2553` closed | 1 | 61 s | 61 s | 1 (0) | 102 s | 61 s |
| York | `rt:13552` closed (no stops) | 2 | 216 s | 204 s | 1 (0) | 86 s | 214 s |
| Zurich | dwell +120 s | 1 | 120 s | 120 s | 0 (0) | 584 s | 120 s |
| | `rt:20567` closed | 2 | 367 s | 234 s | 2 (0) | 185 s | 327 s |

"Recovered after" runs from the incident's end until no train in the map is 5 s behind its undisturbed self; with one train hit it is the
time that train takes to leave. The gaps between trains absorb a delay; the margin hardly does, since a ride in these
extracts lasts 1 to 12 minutes and 5% of it is under 40 s. Freiburg's Hauptbahnhof has no gap, so an incident there moves the whole pattern.

Freiburg, the tram trunk closed at Schwabentorbrücke (the short waits at Bertoldsbrunnen are the fouling above, every cycle):

![Freiburg closed](freiburg-closed.png)

Philadelphia, agreement before and after, trains of both directions over one switch:

![Philadelphia closed](philadelphia-closed.png)

Also [freiburg-dwell.png](freiburg-dwell.png) and [philadelphia-dwell.png](philadelphia-dwell.png); each has its SVG beside it.

## Deadlock

Every train finishes on double track, single track with a passing loop and a branching terminal, and in Freiburg at its requested
times with jitter and a closed track. A scratch sweep of all ten cities, at one, two and three times the service, seeds 1 to 3, up to 60 s
jitter per stop and a closed track, ran empty in all 90 cases without an overlap. With the claim check removed, the loop, the
terminal and Freiburg lock up; with the zones removed, bodies overlap. Beyond its capacity a line queues outside for a long time (up to 9,353 s in Freiburg at three
times the service) but empties.

## What the rail graph lacks for the real model

- **Signals.** Nodes carry `signal: true` only: no direction, kind, or the track they govern. On tracks in service: Munich 95, Freiburg 78, York 17, Lübeck
  13, Zurich 5, London City 4, none elsewhere. So blocks are the tracks between nodes (median 16 m in Freiburg, longest
  3,750 m at Heathrow), which is neither the real spacing nor a moving block.
- **Platforms per track.** A stop is a platform record, not a place on a track: two records of one station make two dwells 0 to 72 m
  apart (9 pairs in Freiburg, 3 in London City, 3 in Philadelphia, 1 in Boston), one station call of 80 s or more. There is no platform length
  and no choice of platform, so a terminal train cannot take the free one.
- **Speeds.** Tagged on 55% of the length in service in Freiburg and Munich, 66% in Zurich, 8 to 10% in Boston and Lübeck, none in
  Sindelfingen. No speed over a diverging switch, no curve or approach speed. The limit applies to the train's middle, not its length.
- **Direction.** `preferredDirection` is tagged in Boston, London City, partly Philadelphia and Munich; elsewhere it is inferred.
- **Switches and crossings.** No fouling point, no slip or diamond type; both are guessed from geometry (centre lines within 3.2 m, trams 2.7 m).
- **The map edge.** Nothing beyond it: a train waits outside at no cost and enters at line speed with its braking distance free, which is hard
  on short extracts.

## Limits

- The claim check is sufficient, not necessary: it may hold a train that could have gone.
- Trains keep their routes: no other platform, no short turn, no cancelled trip, no overtaking.
- A margin is modelled as a uniformly slower run, not coasting curves, and applies to the whole ride.
- `crossingClosed` agrees with the table on Sindelfingen's crossings (14 s warning). A train that waited at the map edge enters without
  a warning for a crossing beside it: coupling needs the crossing as a block.
- `load` is carried and not read.
