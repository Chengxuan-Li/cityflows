# TASK-403 — Heathrow: what fills the gap between landings on 27L

Status: started 2026-11-30 (Codex, gpt-6.2-sol, high). Part of the owner's 12-hour run. Airside; merges on the gates.

## Finding (lead, 2026-11-30, from recorded runs)

- Heathrow's 06:00–08:00 peaks on main land 22 / 18 / 21.5 aircraft an hour on 27L (seeds 1 to 3), with a median gap of
  137 / 185 / 156 s; days land 18 to 19 an hour with 140 to 152 s. Arrivals still queue at the end (62 / 53 / 36 at the
  peaks, 98 / 98 / 95 over the days), and 887 / 875 / 861 of about 1,306 scheduled movements are completed.
- TASK-343 gave 96 s as the median gap that wake spacing alone needs. Real Heathrow lands well above 30 an hour on one
  runway; no source was read for this, so state one before using a number as a target.
- TASK-343, 344, 360, 363, 366, 367, 376, 380 and 382 attributed parts of it on older trees. TASK-382 and 383 changed
  the picture since; no attribution has been made on current main.

## Work

1. **Attribution, no behaviour change.** On Heathrow peaks seeds 1 to 3 (then one day), account for every second between
   successive touchdowns on 27L: wake spacing (by pair), runway still occupied (rollout, exit, vacating, who blocks the
   exit), crossings held or granted, departures in line or on the runway, final spacing added beyond wake and why,
   sequencing refusals by cause (stand, way in, tow, ground queue, admission rank), no arrival near enough in the queue
   (admission distance, off-map delay), go-arounds and their cost. The parts must add up to the measured gap. Say which
   causes set the gap (binding) and which only coincide.
2. **What each would give.** For the binding causes, an upper bound by measurement (for example a run where that one
   constraint is lifted, marked as not realistic), not by estimate.
3. **Rules.** At most two switched rules, aimed at the largest binding cause that has a sourced operational rule, off by
   default. Do not rebuild a dropped setting (TASK-366 `p`/`a`, TASK-376 `h`/`ah`, TASK-380 `pn`) or the six kept
   switched-off settings, and do not change runway direction mid-day (owner, 2026-11-23). Peaks first; a rule that does
   not raise peak landings stops there.

## Scope

`src/sim/aircraft.ts`, `src/sim/flight-operations.ts`, `src/sim/aircraft-motion.ts`, `bench/airside-delay.ts`, tests,
`docs/architecture.md`. Out of scope: city traffic, schema, importer, archives, helicopter rules (TASK-399 runs in
parallel in `aircraft.ts`, so keep edits local), gate floors, runway direction.

## Gates (for a rule)

- Cities byte-identical; with the switch off, every airport identical to main.
- Heathrow peaks seeds 1 to 3 (main 435 completed / 194 landings / 10 go-arounds), days seeds 1 to 3 (2,623 / 1,330 /
  68), Zurich days (`--daily 730`), Boston days, London City day, all with `--checks`: completed and landings up or
  equal, go-arounds not worse, zero overlaps and real runway conflicts, no new gridlock or stalled queue.
- A test per rule that fails without it; `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`, bundled
  airport startup pins.

A rule that fails stays off on a parked branch. The attribution is the deliverable even when no rule passes.

## Result (2026-11-30)

**The attribution passed. The crossing rule failed the peak gate and stays off.** `T403=cross` gained six 27L touchdowns in 06:00–08:00
across three seeds. It lost eight completions, added five go-arounds and introduced tail stops in two seeds.
The new rule is not enabled by default. There are no changes to the benchmark, architecture, runway direction,
gate floors, routing rules, airport data or previous switches.

### Measured gaps

Base `624db7db` has the same simulation and benchmark source as `575ad124`, which supplied TASK-399's
recorded main outputs. The trace loader lives outside the repo. The three traced peaks match `R/t399/final-p1..3`
field-for-field except `wallS`. The trace accounts for each 0.1 s tick in the complete gaps between consecutive
27L touchdowns inside the window. Peaks end at 08:00 for this accounting even though the bench checks through
09:00. Helo touchdowns and partial gaps at window boundaries are not part of the table.

Credit radar and the recorded wake pair's additional minimum first. Convert the threshold rule to touchdown
using the two observed offsets. For each tick above that nominal floor, look back by the actual next lander's
final duration and use the first release veto observed for that aircraft. A veto counts to the next retry unless
its numeric timing constraint is already known to have expired. This attributes the observed aircraft order.
It does not assume that another aircraft could not have landed first. In particular, queue-head seconds,
physical occupancy during minimum separation, and missed approach slots are not extra additive tax.
The full per-gap ledger, exact pair rows, named blockers and reproduction commands are in `R/t403`.

| Seconds between first and last 27L touchdown | Peak 1 | Peak 2 | Peak 3 | Day 1 |
| --- | ---: | ---: | ---: | ---: |
| Radar minimum | 2762.3 | 2267.2 | 2699.2 | 28858.3 |
| Wake above radar | 1206.8 | 890.9 | 1192.9 | 10094.1 |
| Additional final spacing | 2.2 | 1.1 | 2.1 | 21.0 |
| Predicted rollout and vacating window | 451.7 | 383.3 | 500.1 | 5506.9 |
| Actual runway occupied by lander | 0.0 | 0.0 | 0.0 | 0.0 |
| Other runway booking | 0.0 | 0.0 | 0.0 | 0.0 |
| Crossing at hold, gap reserved | 1032.4 | 1210.4 | 1523.4 | 10888.9 |
| Crossing granted or physically on runway | 0.0 | 0.0 | 0.0 | 0.0 |
| Departure line-up or roll (not crossings) | 0.0 | 0.0 | 0.0 | 0.0 |
| Exit blocked by crossing hold | 0.0 | 0.0 | 628.8 | 3776.4 |
| Exit blocked by tow or by its queue | 180.0 | 0.0 | 30.0 | 70.0 |
| Exit blocked by other ground queue | 591.8 | 390.0 | 135.0 | 4896.5 |
| Stand or pushback | 135.2 | 202.7 | 140.1 | 299.1 |
| Parked across way in | 0.0 | 0.0 | 0.0 | 5.0 |
| Earlier admission rank, behind | 118.7 | 0.0 | 0.0 | 116.7 |
| Other queued or unordered arrivals | 121.9 | 441.9 | 0.0 | 1057.4 |
| Other release order, including unstarted ground | 78.2 | 375.0 | 25.0 | 800.0 |
| No next flight due, no queued arrivals | 0.0 | 367.9 | 0.0 | 2123.6 |
| No next arrival in fleet, off-map stand delay | 0.0 | 0.0 | 0.0 | 0.0 |
| Next flight not due, other arrivals queued | 0.0 | 0.0 | 0.0 | 61.0 |
| Go-around, failed approach or recovery | 70.0 | 270.5 | 0.0 | 1128.1 |
| Retry cadence | 162.8 | 131.9 | 130.5 | 1697.0 |
| **Total** | 6914.0 | 6932.8 | 7007.1 | 71400.0 |
| Gaps | 43 | 35 | 42 | 447 |

Wake-pair rows show number of gaps / radar seconds / additional wake seconds. The distances are the baseline 2.5 NM radar minimum and 4–8 NM legacy minima where present. Actual aircraft type, speed and both offsets are in every ledger row.

| Leader / follower | Peak 1 | Peak 2 | Peak 3 | Day 1 |
| --- | ---: | ---: | ---: | ---: |
| heavy>heavy | 7 / 426.3 / 256.1 | 5 / 312.6 / 187.2 | 6 / 362.3 / 217.6 | 57 / 3513.7 / 2108.8 |
| heavy>medium | 8 / 534.3 / 531.5 | 4 / 266.8 / 265.6 | 13 / 864.3 / 860.3 | 90 / 6004.0 / 5974.2 |
| heavy>super | 2 / 130.9 / 0.0 | 2 / 130.9 / 0.0 | 0 / 0.0 / 0.0 | 8 / 523.9 / 0.0 |
| medium>heavy | 8 / 488.4 / 0.0 | 5 / 303.2 / 0.0 | 12 / 738.9 / 0.0 | 93 / 5668.8 / 0.0 |
| medium>medium | 12 / 791.5 / 0.0 | 12 / 801.7 / 0.0 | 9 / 601.3 / 0.0 | 168 / 11133.3 / 0.0 |
| medium>super | 2 / 129.9 / 0.0 | 3 / 195.5 / 0.0 | 1 / 65.2 / 0.0 | 11 / 716.8 / 0.0 |
| super>heavy | 2 / 126.6 / 177.6 | 1 / 59.8 / 84.2 | 0 / 0.0 / 0.0 | 5 / 312.1 / 438.2 |
| super>medium | 2 / 134.4 / 241.6 | 3 / 196.7 / 353.9 | 1 / 67.2 / 115.0 | 14 / 920.5 / 1572.9 |
| super>super | 0 / 0.0 / 0.0 | 0 / 0.0 / 0.0 | 0 / 0.0 / 0.0 | 1 / 65.2 / 0.0 |

Across the three peaks the measured 120 gaps total 20,853.9 s. The radar plus legacy wake floor is 11,019.3 s
(52.8%). The biggest above-floor item is 3,766.2 s of runway windows left for a waiting crosser. It is not
time spent crossing. A further 628.8 s is an exit physically blocked by a crosser at its hold, and 1,335.1 s is
a previous lander's predicted booking through vacating. The latter matters especially for pairs with no extra
wake. Additional final-spacing comparisons outside the pair floor account for only 5.4 s. Time measured on the
runway is mostly concurrent. Rollout averaged 28.7 / 28.9 / 28.8 s, followed by 42.6 / 43.5 / 43.5 s until the
tail cleared the exit. All 123 actual clearances beat the padded prediction by about 5.3 s on average.
There were 52 / 71 / 58 crossing grants and 43 / 59 / 50 hold episodes, but no line-ups or departure rolls
on 27L and no additive late release
veto by a crosser already on the runway. Some `gap:departure-*` entries are aircraft en route to 27R that
have to cross 27L.

On peak 3, B748 G-MEMU and its crossing hold accounted for 368.8 s of the selected followers' exit
vetoes. In peak 1, arrivals G-ERSA and G-HXBA were on the exit, with departure G-UZAB and tow G-TXFW at the
next links in their wait chains. G-NNCU, in turn, blocked a follower while waiting for another tow. No extra gap
seconds went to the parked stand-access hold in peak 1 because other arrivals got past it. The simulator did fall
short of its nominal wake floor once in peak 3. A388 G-PIXW handed off to taxi before A20N G-ILJN was
released, so the final check no longer saw the A388. Their touchdown gap was 182.2 s versus a nominal 188.0 s.
This pre-existing case is not a body overlap or runway conflict, and the checker does not validate wake separation.

**Full-day replay (seed 1).** 448 27L touchdowns, 447 complete gaps and 71,400.0 s.
That is 18.7 touchdowns per hour over 24 hours with a 148.6 s median gap.
The checked replay matched `R/t399/lhr-d1.json` except for wall time. It completed 887 movements,
landed 451 fleet arrivals including helicopters, had 20 go-arounds and ended with 98
queued. No overlap, real runway conflict or gridlock. The largest non-floor rows were crossing: reserved gap at hold (10,888.9 s), runway landing: predicted rollout/vacating window (5,506.9 s), exit: other ground queue (4,896.5 s).
There were 403 crossing grants, 321 hold episodes and 0 line-ups on the runway.
Measured rollout and exit-to-tail-clear means were 28.8 s and
41.9 s among the 448 observed vacatings. None cleared after the
padded booking ended. The largest traced exit refusals named other ground queue G-BFQU (635.0 s), other ground queue G-MUEN (425.7 s), other ground queue G-ZTIL (276.8 s), blocked at crossing hold G-SHTM (272.6 s).
There were also 14 super-to-medium gaps below the nominal floor in the baseline day.
The day trace saw 168 fixed-wing arrivals get a fleet slot after a hold and
103 divert after one. These are aircraft delays, not additional runway seconds. Periods in which
others were already queued are separated in the table. The 116.7 s attributed to aircraft queued further back but
ordered first traced to 66.7 s of spacing and 50.0 s of an approach booking at the predecessor's own release attempt.

A missed slot was timed from its planned touchdown to the next successful one, unioned inside the gap. It is exposure and not extra time to add to the ledger. Personal delay is measured from a failed slot to the actual touchdown, including re-entry in the queue. The strict-window peak counts below omit the 08:00–09:00 drain.

| Window | Go-arounds in window | Climb-to-requeue total (s) | Missed-slot exposure (s) | Personal touchdown delay among re-landed (s) | Attempts whose flight did not land before run end |
| --- | ---: | ---: | ---: | ---: | ---: |
| Peak 1 | 2 | 279.8 | 535.3 | 3,297.9–3,606.9 | 0 |
| Peak 2 | 5 | 692.8 | 799.6 | 3,521.9–6,650.8 | 1 |
| Peak 3 | 0 | 0.0 | 0.0 | — | 0 |
| Day 1 | 20 | 2,735.2 | 2,849.3 | 2,291.9–35,766.0 | 5 |

### Unrealistic single-constraint bounds

These are measured reruns with one named change to the model in the scratch loader. They are not safe clearance
rules or mathematical throughput ceilings. Dropping a veto changes who reaches the exit, the departure queue
and the next booking. The landing counts and median gaps are always 06:00–08:00. The two rows marked with drain
count go-arounds through 09:00. Other rows used `--drain 0` and compare go-arounds through 08:00.

| Constraint lifted | Seed | 27L touchdowns | Median gap (s) | Go-arounds | Overlap / real runway conflict / gridlock |
| --- | ---: | ---: | ---: | ---: | --- |
| Ignore gaps reserved for crossing waits (with drain) | 1 | 44 → 44 | 136.5 → 106.3 | 4 → 11 | 0 / 0 / none |
| Ignore gaps reserved for crossing waits | 3 | 43 → 40 | 155.9 → 130.9 | 0 → 4 | 0 / 0 / none |
| No radar or wake release comparison (with drain) | 1 | 44 → 45 | 136.5 → 146.7 | 4 → 5 | 0 / 0 / none |
| Keep radar, remove additional wake minimum | 1 | 44 → 45 | 136.5 → 146.7 | 2 → 2 | 0 / 0 / none |
| Skip runway booking veto at release | 3 | 43 → 37 | 155.9 → 178 | 0 → 13 | 0 / 0 / none |
| Skip exit blocker veto at release | 3 | 43 → 37 | 155.9 → 177.9 | 0 → 5 | 0 / 0 / none |
| Ignore unstarted queued-arrival predecessors at release | 2 | 36 → 10 | 184.9 → 208.8 | 5 → 57 | 0 / 0 / none |
| Force exit commitment if runway permits | 2 | 36 → 36 | 184.9 → 179.3 | 5 → 0 | 0 / 0 / none |
| Feed the queue 180 s earlier | 2 | 36 → 44 | 184.9 → 163 | 5 → 2 | 0 / 0 / none |
| Ignore stand pushback veto at release | 2 | 36 → 41 | 184.9 → 163.3 | 5 → 3 | 0 / 0 / none |

Removing both radar and wake checks did no more for the measured peak than leaving radar in place and removing
the excess wake minimum. Neither beat the rest of the system by more than one touchdown on seed 1. No crossing
gap at all shortened the median but did not raise 27L throughput in either measured seed and added a 19 s tail
stop in seed 1. Skipping the runway booking mostly converts a future veto into a go-around at commitment
(12 of 13 behind an occupied arrival).
Ignoring queued-aircraft predecessors leads to 56 go-arounds waiting on a queued aircraft. Feeding seed 2 earlier
gave eight more touchdowns but four aircraft stuck five minutes or longer at cutoff. It changes demand timing,
not Heathrow's runway capacity. Ignoring the release-time stand pushback veto gave seed 2 five more touchdowns
with commitment checks still on. That is a separate, smaller bottleneck and not an operational rule. The scratch
runs are not merged or stacked with the candidate.

### Rule attempted

`T403=cross` allows a single eligible waiting crosser on an independent runway to use a predicted slot behind
the prior lander after it has passed the crossing. Otherwise the existing gap reservation stands. It accounts
for earlier bookings, uses the existing clearance buffers, and leaves the live crossing, landing booking,
and commitment checks in place. This is a simulator adaptation of UK CAP 493, Section 2, Chapter 1, §11A.5:
a conditional crossing behind a landing aircraft does not release the stop bar until that aircraft has passed
the point of entry. It does not assert a Heathrow-specific clearance or change the runway's wake threshold.
[CAA CAP 493, edition 12](https://www.caa.co.uk/publication/download/20755)

Read ICAO Doc 4444 §§6.5.6.1, 6.5.6.2.2, 7.6.3.1.2 and 7.10.3.4 in the
[public ANSP copy](https://amc.namem.gov.mn/wp-content/uploads/ICAO1/doc%204444_cons_en_2024.pdf?_t=1638837866).
[EUROCONTROL RECAT-EU](https://www.eurocontrol.int/sites/default/files/2024-12/eurocontrol-recat-eu-edition-2-0.pdf)
Tables 2–3 and [NATS's Heathrow Pairwise write-up](https://www.nats.aero/news/elevate/may-26/a-real-game-changer-how-heathrow-transformed-performance-with-pairwise-separation/)
were read for context, but neither RECAT nor TBS was tried. Heathrow's 2018 report shows that all-runway utilisation
was normally 31–46 arrivals/hour. Its early-morning policy allows an arrival to use the departures runway when needed,
so those are not verified single-27L rates or a simulator target.
[Heathrow utilisation](https://www.heathrow.com/content/dam/heathrow/web/common/documents/company/local-community/noise/reports-and-statistics/reports/joining-point-analysis/Joining_Point_Analysis_2018.pdf)
[Heathrow runway-use policy](https://www.heathrow.com/content/dam/heathrow/web/common/documents/company/local-community/noise/future-airspace/independent-parallel-approaches/Engagement%20Material.pdf).
The local Heathrow MATS Part 2 instructions and current runway-specific pairwise time/occupancy minima were not verified.

| Heathrow peak | Main completed / landed / go-arounds | `cross` completed / landed / go-arounds | 27L touchdowns, main → rule | 27L median gap, main → rule | New tail stop |
| --- | ---: | ---: | ---: | ---: | ---: |
| Seed 1 | 155 / 66 / 4 | 154 / 68 / 8 | 44 → 41 | 136.5 → 143.0 s | 0 |
| Seed 2 | 137 / 62 / 6 | 131 / 60 / 5 | 36 → 39 | 184.9 → 145.7 s | 126 s |
| Seed 3 | 143 / 66 / 0 | 142 / 71 / 2 | 43 → 49 | 155.9 → 139.5 s | 95 s |
| **Total** | **435 / 194 / 10** | **427 / 199 / 15** | **123 → 129** | — | **221 s** |

Every candidate peak checked zero overlaps and real runway conflicts. No gridlock was detected, and the end queues
went 62 / 53 / 36 → 61 / 55 / 30. Fleet departures declined from 260 to 251. The seed-1 queue-head crossing
counter fell from 885 s to 440 s, but five go-arounds now came from a stationary
arrival's claim on the way off (none on main). The live clearance checks are doing work the timetable predictor
cannot replace. No candidate day runs or second switched rule after the peak failure.

| Day rung | Recorded main completed / landed / go-arounds | `cross` |
| --- | --- | --- |
| Heathrow 1–3 | 887 / 451 / 20, 875 / 444 / 25, 861 / 435 / 23 | Not run |
| Zurich 1–3, `--daily 730` | 729 / 364 / 7, 727 / 364 / 7, 746 / 374 / 8 | Not run |
| Boston 1 | 992 / 497 / 17 | Not run |
| London City 1 | 150 / 75 / 0 | Not run |


### Verification

The simulation and focused test source is `f3704145` (02:34:19 local time). The candidate peaks began
at 02:34:23, 02:41:05 and 02:48:29. The base trace peaks ran around 02:25–02:31 and the full-day base trace
ran 02:30:20–06:02:02 on `624db7db`. Airport replays and the light gates use the parked final source with
`T403` unset. `$scratch` is `D:/cityflows-wt/330-pilot/R/t403`. The run clocks, refs, source stamps,
outputs and script versions are in scratch. None required a dependency, gate-floor, fixture archive or pin change.

For the fixture, `.\node_modules\.bin\vitest.cmd run --project unit tests/sim/aircraft-crossing-order.test.ts`
reported 1 file and 7 tests passed (1.81 s). With the activation disabled the new case failed at the expected
assertion (0 seconds saved versus at least 20). With it, the follower landed 30 s earlier and the tow still crossed
behind the first lander and cleared before the second. That fixture does not substitute for the failed Heathrow rung.

| Command | Started on Nov 30 (local) | Final lines |
| --- | --- | --- |
| `npm run check` | 02:50:06 | 319 files passed, 1 skipped. 2,331 tests passed, 2 skipped (1,518.01 s). Built in 4.34 s. |
| `npm run test:city` | 03:17:07 | Test Files  77 passed (77). Tests  300 passed, 1 skipped (301). Duration  4908.35s (tests 98%, import 2%). |
| `npm run test:traffic:light` | 03:50:47 | 2 files passed. 5 tests passed, 1 expected fail (691.21 s). |
| `npm run test:e2e:light -- --output "$scratch/e2e-output"` on port 5394 | 04:02:40 | 66 passed (9.6 min). |
| `.\node_modules\.bin\vitest.cmd run --project traffic tests/traffic/bundled-airport-load.test.ts` | 04:12:21 | 1 file passed, 4 tests passed (228.57 s). |
| `node --experimental-strip-types --import ./bench/register.ts "$scratch/city-identity.mjs"` | 04:16:28 | 8 archives, compiled graphs and diagnostics plus 2 morning-state rows match TASK-399. |

**Identity.** Eight city archives, compiled graphs and diagnostics are byte-identical. Freiburg's morning stayed
`984432786` (1,528 completed) and Munich's `942848764` (2,574). 8 final-source switch-off airport
reports matched the TASK-399 references apart from `wallS`. See `airport-identity.log` for the exact cases.
The attribution day was the only fresh full Heathrow day, on the base source. The other Heathrow day references
were read, not rerun. Candidate days at Heathrow, Zurich, Boston and London City, and checkpoint-only full
traffic/e2e/bench tiers did not run.

**Commands.** The replay command was `node --experimental-strip-types --import ./bench/register.ts bench/airside-delay.ts fixtures/projects/<id>.cityflows.json SEED OUT.json --checks`.
Peaks add `--from 6 --to 8` and Zurich days add `--daily 730`. Measurements load `observe.mjs` with a second
`--import` pointing at its scratch file URL, then use `node "$scratch/attribute.mjs" PREFIX 21600 28800` or
`... PREFIX 0 86400`. Full per-gap ledgers, observed refusal details, type pairs, and executable scripts live
in scratch, not in the repository. The first smoke tried a Windows path without a file URL and the first
diagnostic pass observed the wrong runway-end field. Both were corrected and all measured peaks rerun.
