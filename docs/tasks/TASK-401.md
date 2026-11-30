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

A value gives a verdict only after its page has been read. On 2026-11-29 the owner allowed downloads from `fhwa.dot.gov`
and asked to be told what is behind an access barrier and can be fetched through Cornell; that replaces the earlier
"skip this". Rows marked **read** were read in the document; the others stay **provisional** (measured flow, value and
ratio, no verdict, not usable to choose a fix). The values read are US, and follow HCM 1994 or 2000 and the FHWA guides,
not the current HCM 7; a later edition may move them.

| Case | Published value | Source | State |
|---|---|---|---|
| S1 | 1,900 pc/h/lane base saturation flow; 1,500 to 2,000 commonly observed; 1,800 as a working figure; start-up loss about 2 s | FHWA HPMS Field Manual 2002 [Appendix N](https://www.fhwa.dot.gov/ohim/hpmsmanl/pdf/appn.pdf) (HCM 2000); FHWA [Signal Timing Manual](https://ops.fhwa.dot.gov/publications/fhwahop08024/fhwa_hop_08_024.pdf) 2008, 3.3.2 | read |
| S1 | 2,000 (HBS 2015); 2,080 (RR67, non-nearside lane); 1,655 (Louisiana); 1,750 under 250,000 people (HCM) | [TRID](https://trid.trb.org/View/2573179), [SWOV](https://swov.nl/en/publicatie/prediction-saturation-flows-single-road-junctions-controlled-traffic-signals), [LTRC](https://ltrc.lsu.edu/pdf/2025/FR_715.pdf) | provisional |
| S2 | 0.95 of S1: 1,805 pc/h | HPMS Appendix N, Table 10 case 1 | read |
| S3 | 1,900 x (1,400 - v) / ((1,400 - v) + 235 + 0.435 v) for opposing v up to 1,220 | HPMS Appendix N, eq. 25 (HCM 1994) with all cars turning; the manual uses it at 10% turning, so this extends it | read, approximate |
| L100 | 1,700 + 10 FFS, FFS in mi/h up to 70: 2,321 pc/h/lane at 62.1 mi/h | HPMS Appendix N, eq. 2 (HCM 2000 Exhibit 23-3) | read |
| L50 | none for a 50 km/h street; 3,200 pc/h two-way rural two-lane highway and 1,000 + 20 FFS (multilane, FFS 45 to 60 mi/h) are bounds only | HPMS Appendix N | read, no verdict |
| L30, M3 | none found | | no verdict |
| M1, M2 | 1,800 (FHWA simulation study, per lane) to 2,321 (the basic lane); the flow drop after breakdown is about 3% to 5% at two sites | [FHWA-HRT-20-008](https://www.fhwa.dot.gov/publications/research/operations/20008/20008.pdf) p. 130, 131; [Traffic Flow Theory](https://www.fhwa.dot.gov/publications/research/operations/tft/chap2.pdf) ch. 2 | read; the low end is a simulation, so a low verdict also needs the basic-lane ratio |
| G1s, G2s, G3s | potential capacity with critical gap 6.2 / 7.1 / 6.5 s and follow-up 3.3 / 3.5 / 4.0 s for right, left and crossing: v e^(-v tc/3600) / (1 - e^(-v tf/3600)) | HPMS Appendix N, eq. 30, Table 11 (HCM 2000 eq. 17-3) | read |
| G1 to G3, give way | none read; the stop-sign values are shown beside them | HBS 2015 | gated |
| G4 | critical headway 4.1 s, follow-up 2.2 s | HCM 2000 Ch. 17, quoted in search results | provisional, gated |
| R1 | 1,212 - 0.5447 v entering at circulating flow v (British regression), limited by 1,800 downstream; 1,130 e^(-0.001 v) (HCM 2010, quoted in TASK-389) | [FHWA-RD-00-067](https://www.fhwa.dot.gov/publications/research/safety/00067/00067.pdf) Appendix A.1.3, p. 87 | read; the second provisional |
| R2 | at most 1,218 - 0.74 v (German urban compact) | FHWA-RD-00-067 p. 87 and A-10 | read as an upper bound, no low verdict |

Behind a barrier (no direct read): HCM 7th edition, chapters 12, 14, 19, 20, 22 and 31; HBS 2015, the chapters on
junctions with and without signals and on roundabouts; TRL SR582 and RR67; TRB Circular E-C018 p. 397, TRR 1457-013,
TRR 1320-012, TRR 2395-15.

## Verdict rule (approved 2026-11-29, before any measurement)

For each case the sources give a range, lowest to highest. Measured flow under 90% of the lowest is **low**, over 110%
of the highest is **high**, otherwise **in range**. Cases with no read source, or marked no verdict, get none. The report then says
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
