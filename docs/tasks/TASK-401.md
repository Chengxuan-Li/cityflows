# TASK-401 — Capacity check: measured flow against published flow

Status: approved 2026-11-29 (owner; cases, verdict rule and number), with roundabouts added. Direction stage 1, item 1.
Nothing has been measured yet. Base: `origin/main` `19b38490` plus the direction commit `4e021e26`.

## Goal

Measure the flow the engine passes through a single lane, a signal approach, a merge and a give-way junction, on
small synthetic networks with demand above capacity, and compare it with sourced published values. A measurement and a
report only: no file under `src/` changes and every state hash stays identical.

## Known before the run (from the code, not measured)

- **A spawn is not free demand.** Cars enter a lane at rest, need an 8 m spawn gap (`spawnMinGapM`), and a fixture
  connector passes at most 30 cars a minute (1,800 an hour). A single entry would measure the entry, not the road.
- **A starved head respawns** after 180 s (`gridlock.respawnS`), which hides a low capacity. Head detours start at 45 s.
- **The model's own bound.** With the default parameters (headway 1.2 s, gap 2 m, acceleration 1.5 m/s², 4.5 m cars)
  the IDM's equilibrium flow peaks at 1,417 cars an hour at 30 km/h, 1,742 at 50, 2,018 at 80, 2,137 at 100. This is
  arithmetic on `params.ts` with one speed for all; the engine adds speed spread, stop lines and merging.

## Cases

Cars only, default `SimParams`, flat and straight, one route per movement (no detours possible), no walkers, no rail.

| Id | Element | Network |
|---|---|---|
| L30, L50, L100 | Single lane | 3 km, one lane, 30 / 50 / 100 km/h; discharge of a standing queue, and fed flow |
| S1 | Signal, through | one 50 km/h lane, fixed 60 s cycle, 27 s green, 3 s amber, stop line as compiled |
| S2 | Signal, protected left | as S1, turning |
| S3 | Signal, permitted left | against opposing through flow of 0 to 1,000 an hour, steps of 200 |
| M1 | Ramp merge, 1 + 1 to 1 | 100 km/h mainline, 60 km/h ramp, both queued |
| M2 | Ramp merge, 2 + 1 to 2 | as M1 |
| M3 | Lane drop, 2 to 1 | 50 km/h street |
| G1 to G3 | Give way: right turn, left turn, crossing from the minor road | major flow 0 to 1,000 an hour, steps of 200 |
| G4 | Left turn off the major road | opposing flow as above |
| G1s to G3s | The same with a stop sign | as above |
| R1, R2 | Roundabout entry: one-lane ring built by the editor's roundabout command; mini-roundabout | circulating flow 0 to 1,000 an hour, steps of 200 |

G1 to G4, R1, R2 and S3 use random (Poisson) major arrivals, because the published formulas assume them, and compare at the
major flow actually achieved at the junction. The feed for all cases is several entries far upstream of the measured
point, with connector limits lifted on the test network only.

Not included: multi-lane roundabouts, right-before-left, trucks, crosswalks, parking friction, actuated signals.

## Method

- Seeds 1 to 5; 10 simulated minutes of warm-up, then 30 measured. Report the mean and the range over seeds.
- Flow is counted by detectors at and downstream of the bottleneck and checked against completed trips.
- Signals use the HCM method: headways at the stop line, saturation from the 5th queued car to the last queued car,
  start-up lost time from the first four. Report flow per cycle too.
- Merges report total flow and the ramp's share; junctions report the refusal reasons from `intersectionObserver`
  (`gap`, `approach`, `movement`, `box`, `exit-full`, `merge`), so a low value can be placed.
- Each row reports respawns, failures, `zoneStops`, head detours and collisions (`overlaps`, if any), beside flow.

A row is valid only if:
1. the upstream queue never empties during the window, and the road downstream runs free;
2. doubling the feed changes the flow by less than 2%;
3. no respawn or failure falls in the window. A row that breaks this is reported as "starved", with its count and no
   capacity, and that is itself a result;
4. an identical seed gives an identical state hash twice.

## Published values

A value gives a verdict only after its page has been read and its table or equation number noted. Reading the manuals
(HCM 7, HBS 2015) is put off (owner, 2026-11-29: "skip this and remind me later"), so this run compares with the values
below as **provisional**: measured flow, value and ratio, and the word provisional instead of a verdict. The lead
reminds the owner when the table is delivered. Provisional ratios may not be used to choose a fix. A case with no value below is reported as
measured only.

| Case | Published value | Source to confirm | State on 2026-11-29 |
|---|---|---|---|
| S1 | 1,900 pc/h/lane; 1,750 under 250,000 people | HCM 7 Ch. 19; [McTrans](https://mctrans.ce.ufl.edu/calibrating-driver-behavior-at-signalized-intersections/) | seen in a search result, page not read |
| S1 | 1,655 pc/h/lane, Louisiana field mean | [LTRC FR 715](https://ltrc.lsu.edu/pdf/2025/FR_715.pdf) | seen in a search result, page not read |
| S1 | 2,080 pcu/h, non-nearside lane 3.2 m | Kimber et al., TRRL RR67; [SWOV](https://swov.nl/en/publicatie/prediction-saturation-flows-single-road-junctions-controlled-traffic-signals) | seen in a search result, page not read |
| S1 | 2,000 cars/h | HBS 2015; [TRID](https://trid.trb.org/View/2573179) | seen in a search result, page not read |
| S2 | not yet collected | HCM 7 Ch. 19 turn factors; RR67 turning formula | to find |
| S3 | gap acceptance with the opposing flow | HCM 7 Ch. 31 (permitted left) | to find |
| L100 | min(2,200 + 10 (FFS − 50), 2,400) pc/h/lane, FFS in mi/h, 55 to 75 | HCM Ch. 12 | seen in a search result, page not read |
| L50 | 1,700 pc/h per direction, two-lane highway (rural, so only a bound) | HCM 2000 | seen in a search result, page not read |
| L30, M3 | not yet collected | street capacity sources | to find; reported without a verdict otherwise |
| M1, M2 | merge capacity is that of the downstream segment; ramp 2,200 pc/h above 50 mi/h | HCM Ch. 14 | seen in a search result, page not read |
| G1 to G4, stop | potential capacity; critical headway 6.2 / 7.1 / 6.5 s and follow-up 3.3 / 3.5 / 4.0 s for right, left and crossing | HCM Ch. 20; FHWA HPMS Appendix N | seen in a search result, page not read |
| G4 | critical headway and follow-up for the major left turn | HCM Ch. 20 | not found |
| G1 to G4, give way | critical and follow-up gaps for give-way | HBS 2015 | not found |
| R1 | 1,130 e^(−0.001 v) entering vehicles an hour at circulating flow v | HCM 2010, as quoted in TASK-389 | quoted in the repo, manual not read |
| R2 | not yet collected | HCM Ch. 22; HBS 2015 | to find |

On 2026-11-29 direct reads failed for the FHWA, SWOV-linked RR67 scan, TRID and HCM course pages (server errors, 404s,
a scanned PDF, and the app's site permissions for fhwa.dot.gov), so these figures come from search summaries.

## Verdict rule (approved 2026-11-29, before any measurement)

For each case the sources give a range, lowest to highest. Measured flow under 90% of the lowest is **low**, over 110%
of the highest is **high**, otherwise **in range**. Cases with no read source get no verdict. The report then says
which way the table points:
- mostly low: the driving and junction rules, named by case and by refusal reason;
- mostly in range: demand, and changing the driving rules would make the simulation worse;
- mixed or high: said as such, per case.

It also says what the check cannot show: it measures isolated elements, so it does not diagnose any city's jam.

## Scope

In: `bench/capacity-check.ts` (command: runs all case files, prints the table), `bench/capacity/` (one file per package),
`tests/bench/capacity-check.test.ts` (determinism and counting), one `capacity-check` line in `package.json`, and
`docs/findings/2026-11-29-capacity-check/README.md` (the report). Out: everything under `src/`, schema, fixtures,
architecture, demand, jams, failed trips, every parked, queued or running task.

## Packages

| Package | Files | Starts | Owns |
|---|---|---|---|
| 401a | `bench/capacity/harness.ts`, `lane.ts`, `bench/capacity-check.ts`, `package.json`, the test | now | feed, detectors, validity checks, seeds, table; L30, L50, L100 |
| 401b | `bench/capacity/signal.ts` | after 401a | S1 to S3 |
| 401c | `bench/capacity/merge.ts` | after 401a | M1 to M3 |
| 401d | `bench/capacity/give-way.ts`, `roundabout.ts` | after 401a | G1 to G4, G1s to G3s, R1, R2 |
| 401e | the report | after 401b to 401d | full table, gates on one merged base (lead) |

401b to 401d run in parallel. Each case file exports `cases: CapacityCase[]`, with `CapacityCase` and the runner in
`harness.ts`; `bench/capacity-check.ts` already lists the five case files (a stub for each that 401a adds), so no package edits
another's file. A package that needs a harness change reports it to the lead instead of editing. Branches are
`task/401a-...` to `task/401d-...`; the lead merges them into `task/401-capacity-check`, which becomes one PR. Each
package runs `npm run check`; the traffic and city tiers run once, in 401e, so that the packages do not load the machine
together.

## Gates

- `git diff origin/main -- src` is empty. No pin or stored hash is edited.
- `npm run check`, `npm run test:city`, `npm run test:traffic:light` pass with unchanged pins, on the merged base (401e).
- The report's table reproduces from one command, with commit, Node version and machine load noted.

## Report

A table (case, measured flow, range over seeds, published range and source, ratio, verdict, respawns), how it was run,
and the direction it points. Then stop: the owner chooses the next item.

## Context from the log (not acted on)

Simulation problems the log leaves open, for the owner's choice after the report. Items 2 to 5 of stage 1 start only
when the owner says so. Read from the log on 2026-11-29, not re-run; older ids are unverified.

- **Munich.** Full day at 15%: 198 respawns, 120 unfinished, jam after 10:00, cause unknown. Full demand: 4,309 respawns.
  Queues at Landsberger `r:1358`/`r:1366`, `r:925`, Arnulf `r:950` at `n:417`, Erika-Mann `r:1047`, `r:840`/`r:1253`,
  `r:772` (TASK-390, "Where the delay went": red heads, mandatory lane changes, lot mouths, spillback); missed turns at
  `r:639` from jughandle spillback; `n:635` has an empty signal phase (state unclear).
- **Freiburg.** 50%: 1,169 respawns; 100%: 3,542. 3 no-parking and 1 no-route failure.
- **Lübeck.** 100%: 5,812 respawns. **Philadelphia:** 12 respawns, worst visit 567 s.
- **London City.** 50 respawns, 155 no-parking, 31 no-route; queues east of the terminal on `r:6`. **Boston:** 155
  respawns; `r:510` worst visit 848 s, 52 s under the gate.
- **York.** 144 no-parking, 66 no-route, 25 stranded; `n:503` signal serves no movement (unclear).
- **Zurich.** `n:3041` right turn: 1,273 s denied by full exits (TASK-388).
- **One-lane ring.** TASK-389: 112.8 s mean delay against 44.6 s signal at 160 trips a pair. An entry with no circulating
  flow passed 1,536 an hour, limited by the origins, against a 1,200 to 1,400 reference.
- **Already known, owner accepted:** lot-mouth keep-clear lowers Munich full-demand completions (3,579 to 3,015 in its
  own comparison). **Known, parked:** TASK-372, 378, 379.
