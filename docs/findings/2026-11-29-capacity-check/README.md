# Capacity check: measured flow against published flow (TASK-401)

2026-11-29. A measurement: nothing under `src/` or `fixtures/` changed and no pin was edited. `npm run capacity-check` on
`task/401-capacity-check` (`c58d07dc`), Node 24.21.0, 28 cores, machine 28% busy, about 65 rows. Seeds 1 to 5, 600 s warm-up,
1,800 s window, default `SimParams`, cars only. [Full output](rows.txt). Every row repeated its hash. The packages' own rows and this
run agree on every flow. Every published value is US and follows HCM 1994 or 2000 and FHWA guides; HCM 7 and HBS 2015 were not read (parked).

![Entry flow](entries.svg)

## Result by the approved rule

Low is under 90% of the lowest read source, high over 110% of the highest.

| Case | Measured | Published, read | Ratio | Verdict |
|---|---:|---|---:|---|
| Signal, through (S1) | 1,635 | 1,500 to 2,000; 1,900 base; 1,800 working figure | 0.82 to 1.09 | in range (0.86 against the base value alone) |
| Signal, protected left (S2) | 1,635 | 1,805 | 0.91 | in range |
| Lane 100 km/h, standing queue | 2,078 | 2,321 | 0.895 | low by a hair (the table has no reference on this row; same source as below) |
| Lane 100 km/h, fed | 1,862 | 2,321 | 0.80 | low, but cars enter at rest inside the stream |
| Stop sign, right (G1s) | 445 to 230, flow 0 to 812 | 1,091 to 382 | 0.41 to 0.60 | low |
| Stop sign, left (G2s) | 445 to 257, flow 0 to 826 | 1,029 to 293 | 0.43 to 0.88 | low; in range at 1,004 (218 against 222, 0.98) |
| Stop sign, crossing (G3s) | 445 to 259, flow 0 to 826 | 900 to 309 | 0.49 to 0.84 | low |
| One-lane roundabout, no circulating flow (R1) | 1,358 | 1,212 | 1.12 | high |
| One-lane roundabout, 200 to 1,000 | starved: entry 1,326 to 1,334, circulating 32 to 46 | 1,187 to 1,194 | | no capacity, 78 to 85 respawns |
| Ramp merge, one into one (M1) | starved: 1,802 past the merge, ramp share 1.00 | 1,800 to 2,321 a lane | | no capacity, 47 respawns |
| Ramp merge, two into two (M2) | starved: 3,280, ramp share 0.05 | as above | | no capacity, 28 respawns |
| Mini-roundabout (R2) | 1,335 to 481, flow 194 to 985 | upper bound 1,075 to 489 | 1.24 to 0.98 | above the bound at 400 and under; no low verdict |

No verdict: lanes at 30 and 50 km/h (1,409 and 1,729 from a standing queue), the two-to-one street (1,381), give-way
turns G1 to G3 (1,244 to 382 at 200 to 1,000; only stop-sign values were read, 1.3 to 2.2 times lower), G4 (provisional, and
starved at 200, 600, 800, 1,000). Permitted left turns (S3) cannot be measured: the compiler refuses a phase that serves a left
and the opposing through, and the architecture lists permissive signals as deferred. Invalid, because doubling the
feed moved them 2% to 5%: G1s@1000, G2s@600, G3@1000, G3s@1000.

## Which way it points: mixed

- **Stop signs** are low in nearly every row, and the refusal is almost all the one-second stop (`stop` 1,349 of about
  1,780 vehicle-seconds at G1s@400; 1,778 at flow 0). At no conflicting flow the engine passes 445, the published rule 900 to 1,091.
- **Merges and the one-lane roundabout** do not hold both streams: one stands until its head respawns. At M1 the ramp takes the
  lane, at M2 the mainline does. In the roundabout entering cars pass about 1,330 while circulating cars are
  refused `exit-full` (2,857 vehicle-seconds at R1@200) behind them. This is a junction-rule question, not a lane-capacity one.
- **Signals and the ordinary lane** are in or near range, so they do not point at the driving rules.
- So the table supports neither "the rules are wrong" nor "only the demand is".

## Limits

- Isolated, saturated elements: it diagnoses no city's jam. Respawns hide a jam, which is why starved rows carry none.
- The ramps join at a point, as in `src/fixtures/ramp.ts`; the editor's ramp has a 60 m taper, which was not measured.
- Entry effects: a saturated entry gives about 1,860 to 1,875 cars an hour a lane at 100 km/h, which caps M1 and M2.
- The reference for S1 and S2 is wide, and 1,900 is an ideal, not a field value.
- At signals 19 of 30 greens start with a car beyond its usual stopping point, and one traced case went from 9.6 to 0 m/s in a
  step (reported by 401b; not checked by the lead).
- The published formulas' term definitions (HCM Exhibit 17-4) were written from memory for the zero terms.

## Checks

`npm run check` (2,326 passed), `npm run test:city` (300 passed), `npm run test:traffic:light` (5 passed, 1 expected fail, as on
`main`): all exit 0, pins unchanged. `git diff origin/main -- src fixtures` is empty. Three rows were rerun by the lead beforehand
and matched.
