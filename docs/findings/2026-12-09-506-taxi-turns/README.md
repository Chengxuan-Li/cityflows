# TASK-506: taxi turns: rapid exits only in their own direction, no zig-zag over fillet triangles (2026-12-09)

Owner items 7 and 9, one change because both live in the airside turn check and route choice
(`src/routing/airside.ts`, `src/sim/aircraft.ts`). Geometry rules only: no OSM edits, no id lists. The importer
and the compiled graph are unchanged, so no archive rebuild is needed.

## The rules

**Rule 1 (item 7): a landing turns off at most 110 degrees from its direction** (`MAX_TURN_OFF_RAD`,
`AirsideRouteQuery.maxTurnOffRad`, `landings`). A landing's exit routes start on the runway with the first arc off
it; that first turn may now deflect at most 110 degrees (measured over the turning radius, as the turn check
does). Where no exit within 110 degrees leads to the stand anywhere past the landing roll, the reverse turn-offs
are tried next, before the backtrack, and are run at taxi-turn speed (the exit speed is capped at the type's
`taxiTurnMps`, 4 to 5 m/s, in place of the straight taxi speed). Reason: ICAO Doc 9157 Part 2 (chapter 1, exit
taxiways) sets a rapid exit's turn-off at 25 to 45 degrees, 30 preferred, and a right-angle exit at 90 for lower
speeds; FAA AC 150/5300-13B 4.8.5 designs high-speed exits for one landing direction. A turn-off sharper than a
right angle (110 leaves 20 degrees for exits drawn off square; the bundled right-angle exits measure 90 to 104,
the reverse legs 116 and up) runs back against the landing: it is the leg of a two-way rapid exit built for
landings the other way. Main took such a leg whenever its runway node was the first one past the landing roll,
at the speed the rounded corner allowed (9.9 m/s for a 150-degree turn-off in the test fixture).

**Rule 2 (item 9): never two sides of a taxi triangle in a row** (`turnAllowed`, `triangleSides`). The turn from
a taxi arc X-Y into a taxi arc Y-Z is refused where a taxi edge X-Z exists, open that way and admitting the
aircraft's code. Reason: a triangle of taxi edges is a junction's fillet structure or the two legs of a branch
meeting a taxiway at a T; its legs are there to turn between the branch and the taxiway (ICAO Doc 9157 Part 2 and
FAA AC 150/5300-13B widen a junction by fillets for that turn), and the third side is the way along. Run in a row,
two sides swing off the way and back through a sharp middle turn (75 to 120 degrees at Heathrow and Boston): a
zig-zag no taxi clearance asks for. Main took it because the third side cost more (the flow factor 3 against the
configuration's flow, or an opposite lock), not because the third side was closed. The turn check otherwise is
unchanged; the prepared-turn cache of `createAirsideRouteFinder` is now keyed by radius and code.

Attempts. Rule 1 held at its first attempt. Rule 2's first attempt refused the middle turn only where it needed
the turn check's 1.5 R allowance (its tangent longer than the triangle's sides): it removed one zig-zag of 69
(Zurich, a 4 m side). Every other zig-zag in the reference days fits the aircraft's radius and is taken for the
third side's cost, so attempt 2 (above) refuses the pair outright.

## Counter

`bench/taxi-turns.ts`, wired into `bench/airside-delay.ts` (`taxiTurns` in the output): each aircraft's driven
edges are rebuilt from the head of its route each second. A reverse exit is a landing whose first taxiway edge
leaves the runway node more than 110 degrees off the landing direction (30 m window); a zig-zag is two driven taxi
edges X-Y, Y-Z of a triangle whose third side admits the aircraft, all sides under 120 m. Main's counts come from
main's code with the counter added (every other field identical to main's runs). `--wind FROM/KT` (new) runs the
other runway configuration.

## Airside reference days

`bench/airside-delay.ts --checks --vehicles` as in `330-pilot/R/roads1204m/run.sh`: main `2d9c910d`, branch
`fdc05023` (later commits change comments, docs and bench only). Outputs in `D:/cityflows-wt/506-out/{main,base,br2}`.

| Day | Completed main / branch | Mean delay s main / branch | Taxi-in / out min main / branch | Stuck 5 min peak, end | Drains | Reverse exits | Zig-zags |
| --- | --- | --- | --- | --- | --- | --- | --- |
| LCY d1 | 150 / 150 of 150 | 13.2 / 13.2 (0%) | 1.4, 4.5 / 1.4, 4.5 | 0, 0 / 0, 0 | yes / yes | 0 / 0 | 0 / 0 |
| ZRH d1 (730) | 726 / 726 of 750 | 373.8 / 368.0 (-1.6%) | 3.9, 6.6 / 3.8, 6.7 | 1, 0 / 1, 0 | yes / yes | 0 / 0 | 26 / 0 |
| LHR p1 06-08 | 160 / 161 of 188 | 1662.2 / 1689.3 (+1.6%) | 4.9, 20.0 / 5.8, 17.0 | 10, 0 / 11, 0 | no / no (54 / 56 queued at 09:00) | 0 / 0 | 23 / 0 |
| BOS d1 | 993 / 992 of 1000 | 555.9 / 433.5 (-22.0%) | 5.4, 10.0 / 5.6, 9.8 | 5, 0 / 3, 0 | yes / yes | 169 / 0 | 20 / 0 |

`--checks` clean on both: no body overlap, no real runway conflict, no wake shortfall, no vehicle overlap. No
gridlock. LHR p1 does not drain within its hour of drain on main either. Boston's gain is rule 1: its 169 reverse
exits were 22L landings turning 159 degrees back into H (the rapid exit for 4R) at their first node past the roll;
they now take the forward exits further on and leave the runway sooner, so go-arounds fall from 25 to 3 and the
worst delay from 13,505 to 6,256 s (diverted 2 to 3, cancelled 0 to 1). Heathrow's arrivals wait longer at the
bar where they used to swing through the fillet legs round an opposite lock (surface wait 19.8 to 44.4 s, hold
19.7 to 41.8 s), its departures less (surface wait 392.9 to 300.2 s).

Zig-zags on main, by place: Heathrow Link 32 / A (12), Link 11 / A (3), K / A (3), S4E / S (3), V / S, A / Link 25
(1 each); Boston Q / A (11), Z / B (7), A / F, F / B (1 each); Zurich C2 / C3 beside J (25, a nearly flat
triangle, the middle turn 26 degrees), E5 (1).

East wind (`--wind 60/10`, the other configuration; outputs `mainE`, `br2E`): the reference days run the westerly configuration, in which London City, Zurich and Heathrow have no
reverse exit to take; with the wind from 060 they land the other way.

| Day, wind 060/10 | Completed main / branch | Mean delay s main / branch | Stuck 5 min peak, end | Queued at end | Reverse exits | Zig-zags |
| --- | --- | --- | --- | --- | --- | --- |
| LCY d1 | 150 / 150 | 17.8 / 17.8 | 0, 0 / 0, 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| ZRH d1 (730) | 728 / 727 | 561.9 / 554.8 (-1.3%) | 2, 0 / 2, 0 | 0 / 0 | 1 / 1 | 2 / 0 |
| LHR p1 06-08 | 98 / 143 of 188 | 1958.5 / 2151.3 (+9.8%) | 15, 0 / 15, 4 | 92 / 51 | 0 / 0 | 11 / 0 |
| BOS d1 | 987 / 992 | 698.5 / 711.6 (+1.9%) | 3, 0 / 6, 0 | 0 / 0 | 0 / 0 | 54 / 0 |

Checks clean on all. The Zurich reverse exit left on the branch is an A388 (code F) on 16/34 at `an:21542`: no exit
within 110 degrees past its roll leads to its stand for code F, so rule 1's fallback takes the reverse leg, now at
4 m/s. Heathrow's easterly morning is saturated on both: the branch completes 45 more movements in the window
(its mean delay is over more and later movements), and 4 aircraft are still at 09:00. Run on to 11:00 (`--drain 3`, outputs `506-out/drain`), the two differ in where the
backlog waits: main has landed 97 and holds 109 arrivals in the air with 4 aircraft still on the ground 5 minutes
or more; the branch has landed 133, holds 73 in the air and has 23 still on the ground (no gridlock by the bench's
rule: completions go on). Main's easterly morning stalls its landings (airside-only probe `506-out/scripts/stuck506.ts`: 11 landed by
07:50 on main and on attempt 1, rule 1 with the weak rule 2, against 20 by 07:20 on the branch), so the extra
landings come from rule 2. The 23 on the branch
are a line of 8 departures on B (y = -880) waiting for the runway, a jam of 6 round W / Link 42 to 44 and of 5 round
S / T / V south of the central area, 2 holding at runway holds (N3, S7) and 2 tows; the longest have waited since
10:00. Whether that is the ground's capacity at the higher landing rate or a jam rule 2 causes at the small
junction triangles there (Link 43 / 44 have three with 15 m sides, `an:32118`, `an:32119`, `an:32124`) is not
settled: this probe is outside the reference days, and both rules are at their attempt limit. Recommended before a
merge: the lead's look at this probe, or a follow-up that runs it with rule 2 limited to triangles whose third side
the turn into and out of can take.

## Pictures

`bench/taxi-turn-shots.ts`: the airside alone over the same windows (no roads or ground vehicles), every pose
each 0.5 s inside the frame; pavement at the edges' widths, centrelines, blue arrivals, red departures and tows,
arrows every 60 m the way driven, the triangle outlined dashed. Main is `-before`, the branch `-after`, same frame.

- `bos-H-exit-before.png`, `-after.png`: Boston 22L landings turning back into H (4R's rapid exit); after, none.
- `lhr-link32-triangle-before.png`, `-after.png`: Heathrow A swinging up through Link 32's two legs; after, along A.
- `lhr-K-triangle-before.png`, `-after.png`: the same at K / A.
- `bos-Q-triangle-before.png`, `-after.png`: Boston Q / A.
- `zrh-c2c3-triangle-before.png`, `-after.png`: Zurich C2 / C3 beside J, the dogleg; after, along J. The sharp
  corner south-west of it (J into the diagonal) is one turn at a node, neither rule's case; it is unchanged.

After, paths still run on a triangle's legs where they turn between the branch and the bar (one leg each), as the
legs are for; none runs two in a row.

## Tests

`tests/sim/aircraft-taxi-turns.test.ts` (fixture option `vee`: a two-way rapid exit): a landing does not take the
reverse leg (main: x = 69, the 150-degree leg); where nothing else leads to the stand it does, at taxi-turn speed
(main: 9.9 m/s at handover); a route along a T's bar takes the bar, not two fillet sides (main took P-R-Q). All
three fail on main.

On the branch (`fdc05023`, comments since): `npm run check` passes (typecheck, lint, format, unit tier 400 files,
2891 tests passed, 5 skipped; build); `npm run test:city` 105 files, 500 passed, 8 skipped (no pin moved: the
importer and every road network are unchanged, and the airport city tests hold); `npm run test:traffic:light` 2
files, 5 passed, 1 expected fail; `npm run test:e2e:light` 80 passed, 1 skipped.
