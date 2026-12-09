# TASK-507: runway crossings together where the crossed spans are disjoint (2026-12-09)

Owner item 8: "multiple aircrafts can cross the same runway together provided that the entry/exit segments are
disjoint". Built on TASK-506 (`task/506-taxi-turns`). One change in `src/sim/aircraft.ts`; no importer change, no
archive rebuild, no OSM edit and no id list.

## The rule

Until now a crossing held its whole runway: `runwayOccupant` took one aircraft, and a second crossing at another
taxiway waited for the first to be past its far hold. Now a crossing (a runway gate that is not a take-off's
line-up nor a landing's own runway) reserves only the stretch of runway it covers, its **span**, and may share the
runway with other crossings whose spans are apart:

- **Span** (`crossSpans`): the crossing's centre from its holding position to its release point (the station where
  its tail passes the far hold, plus half its length), sampled every 4 m and projected on the runway's centreline;
  each pose widened by its body's extent along the runway, half the length times |cos| plus half the span times
  |sin| of its heading against the runway's. A square crossing covers its wingspan; one that enters at one
  taxiway and leaves at another covers the whole stretch between, as the owner's "entry/exit segments" ask. The
  hold-to-hold stretch is the one the crossing holds the runway for, so the span is valid for the whole grant.
- **Apart** (`spansApart`, `JOINT_GAP_M` = 15 m): the gap between two spans on the same runway. No source sets a
  distance between crossings; 15 m is our choice, above the wingtip clearance Annex 14 builds into its
  taxiway-to-taxiway separations (Table 3-1: about 11 m beyond the span for codes C to F).
- **Only crossings together** (`bookingFits`): a crossing is granted while the runway is held only if every aircraft
  holding it is a crossing whose span is apart from its own, or a landing it may go behind (TASK-330's
  `landedPast`, unchanged). A take-off (line-up to lift-off and past the crossing: the departure's grant holds the
  runway to the far end), a landing (its booking from 30 s before the threshold, or 5 s on a runway crossing no
  other, to its tail off the runway) and every arrival booking still exclude crossings as before; departures and
  landings still need the runway free of crossings. Intersection areas (`intersectionAreas`, Boston and Zurich)
  stay exclusive: a crossing whose path reaches the other runway's area still claims that area, and two crossings
  never share one.

Reasons: ICAO Doc 4444 7.6 and 7.10 (runway crossing clearances; no crossing while a landing or take-off uses the
runway) and Doc 9870 (Manual on the Prevention of Runway Incursions) keep every crossing off a runway in use; FAA JO
7110.65 3-7-2 allows more than one crossing clearance at different taxiways while no arrival or departure is using
the runway (3-9 for the departures). Every existing protection is kept: wake, line-up (TASK-360), the arrival
booking, the TASK-367 hold behind an arrival, and the claims that keep bodies apart. The bench's runway check
(`tests/sim/aircraft-checks.ts`) already approved two crossing aircraft on one runway (TASK-345, owner 2026-11-24).

Counters (`orderCounters`, `order` in the bench output): `crossings`, the crossing grants; `jointCrossings`, those
granted while another crossing held the same runway.

**Attempts.** Attempt 1 (above) is the branch. Attempt 2 bounded a joint crossing to the first crossing's gap (it had
to clear the runway within `RUNWAY_BUFFER_S` of the first crossing on it): joints barely changed (Zurich 19 to 16),
Zurich's seed-1 delay stayed above the gate (+4.5%) and its three-seed mean rose (+4.6% against attempt 1's +1.9%),
and Heathrow p1 gained a vehicle-aircraft overlap; it is reverted (`a671a14e`, reverted by `5f8dc0bd`).

## Airside reference days

`bench/airside-delay.ts --checks --vehicles` as in `330-pilot/R/roads1204m/run.sh`, seed 1. Baseline: TASK-506
`fdc05023` (`D:/cityflows-wt/506-out/br2`); branch `af44329a` (`D:/cityflows-wt/507-out/br1`; later commits change
only tests, bench and docs).

| Day | Completed 506 / 507 | Mean delay s 506 / 507 | Taxi-in / out min 506 / 507 | Stuck 5 min peak, end | Drains | Joint crossings (of crossings) | Reverse exits | Zig-zags |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| LCY d1 | 150 / 150 of 150 | 13.2 / 13.2 (0%) | 1.4, 4.5 / 1.4, 4.5 | 0, 0 / 0, 0 | yes / yes | 0 (1) | 0 / 0 | 0 / 0 |
| ZRH d1 (730) | 726 / 731 of 750 | 368.0 / 404.3 (+9.9%) | 3.8, 6.7 / 3.9, 6.7 | 1, 0 / 1, 0 | yes / yes | 19 (252) | 0 / 0 | 0 / 0 |
| LHR p1 06-08 | 161 / 165 of 188 | 1689.3 / 1546.9 (-8.4%) | 5.8, 17.0 / 5.1, 19.4 | 11, 0 / 11, 0 | no / no (56 / 52 queued at 09:00) | 21 (79) | 0 / 0 | 0 / 0 |
| BOS d1 | 992 / 993 of 1000 | 433.5 / 414.7 (-4.3%) | 5.6, 9.8 / 5.5, 9.3 | 3, 0 / 2, 0 | yes / yes | 40 (1492) | 0 / 0 | 0 / 0 |

`--checks` clean on every day: no body overlap, no real runway conflict, no wake shortfall, no vehicle overlap, no
gridlock. London City is identical to the baseline but for the counters (its one crossing never meets another).
Go-arounds: Zurich 11 to 12, Heathrow 0 to 2, Boston 3 to 7 (diverted 3 to 2, cancelled 1 to 0).

**Zurich's seed-1 day is over the +3% gate.** It is the propagation of 19 joint grants, not a systematic cost:

- With joints disabled (`JOINT_GAP_M` = Infinity, everything else of the branch) the day is the baseline to the
  digit (726, 368.0 s): the other part of the change, that every aircraft holding the runway (not only the last to
  claim it) must allow the crossing, changes nothing on this day.
- Seeds 2 and 3 (`507-out/seeds`): 434.9 to 433.3 s (-0.4%) and 337.5 to 324.3 s (-3.9%), checks clean, no stuck at
  the end (the baseline's seed 2 ends with 2). Mean of seeds 1 to 3: 380.1 to 387.3 s (+1.9%).
- In seed 1 the extra delay is departures' start waits (109.6 to 138.2 s on the flights both complete;
  `firstLegWait` refusals 35,560 to 42,330 s), spread over 09:00 to 22:00, with 5 more movements completed.

Under the rules this is a park point (two attempts, the seed-1 day over the gate); the lead's reading of Zurich on
more than one seed decides.

## East-wind probe (TASK-506's open finding)

Heathrow 06-08 with `--wind 60/10 --drain 3` (to 11:00), outputs in `D:/cityflows-wt/507-out/drain`:

| Run | Completed (window) | Stuck 5 min peak, end | Queued at 11:00 | Joint crossings |
| --- | --- | --- | --- | --- |
| main (506's `mainE`) | 183 | 15, 4 | 109 | - |
| TASK-506 (`br2E`) | 179 | 27, 23 | 73 | - |
| TASK-507 (`br1E`) | 183 | 14, 4 | 86 | 29 |

Checks clean on all. TASK-507 changes it: the end of the drain is back to main's 4 aircraft stuck 5 min or more.
Rule 2 of TASK-506 at the small triangles is not the cause (`r2tinyE`, `r2tiny30E`, probes on 506 only, not for
merge): exempting from rule 2 the triangles whose sides are all under 20 m, or all under 30 m (which takes in
Link 43 / 44's three, sides of 14 to 15 m and a third of 26 to 27 m), gives output identical to 506's in every field
but the wall time. Rule 2 decides no route there, so it does not cause the 23; with joint crossings the same
morning ends with 4 (where those wait was not traced).

## Pictures

`bench/joint-crossing-shots.ts`: the airside alone (no roads or ground vehicles); without `--at` it lists the moments
two or more taxiing or towed aircraft are on one runway, with `--at` it draws the airside at that time: pavement,
each aircraft's fuselage and wings to scale, its track over the last 90 s, runway holds as red dots, aircraft
crossing a runway in red. `-before` is TASK-506 at the same time and frame, `-after` the branch.

- `bos-4L22R-0313-before.png`, `-after.png`: Boston 03:13:30, 4L/22R. Before, the SF34 stands at its hold on the
  north-east crossing while the E175 crosses 790 m south-west; after, both cross together.
- `lhr-27L-0610-before.png`, `-after.png`: Heathrow 06:10:34, 27L. A B738 has landed and turns off at the west end,
  an A20N tow crosses behind it at the east end (as on the baseline, TASK-330's crossing behind a landing); before,
  an A20N waits at the hold in the middle, after it crosses with the tow.

## Tests

`tests/sim/aircraft-joint-crossings.test.ts` (fixture option `joint`: north stands O, N and M reached across the
runway by connectors at x = -340, -300 and 300): towed B738s to O and M are on the runway together, the one to N
(span 4 m from O's) waits for O to release the runway; and with an arrival on 27 no tow is on the runway with a
landing. The first fails on the 506 branch (never two on the runway).

On `af44329a` plus the bench, docs and plan: `npm run check` passes (typecheck, lint, format, unit tier 401 files,
2895 tests passed, 5 skipped; build); `npm run test:city` 105 files, 500 passed, 8 skipped; `npm run
test:traffic:light` 2 files, 5 passed, 1 expected fail; `npm run test:e2e:light` 80 passed, 1 skipped;
`tests/traffic/bundled-airport-load.test.ts` 4 passed (no pin moved: no bundled airport's startup state or board
has two crossings at once).
