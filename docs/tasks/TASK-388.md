# TASK-388 — Zurich: queues behind the restored right turn at `n:2365`

Status: merged 2026-11-28 (V2): marked lanes kept at shallow forks (`n:2990` through lane, `n:1122` `left|right` ramp split); Zurich showcase 151.3 to 122.8 s, worst visit 385 to 220 s, 17 more completed; Munich, Freiburg and full demand identical; only Zurich rebuilt; airside identical. Base: main `d7b77976`. Owner chose this follow-up
("Zurich queues first"); city work merges under the traffic merge rule.

## Finding (TASK-387)

TASK-387's F2 restored a mapped right turn at `n:2365` (Flughafenstrasse, OSM lanes `through|slight_right`) that main
never let traffic use. The new chain `r:3040#1 → r:3950#1 → r:3013#1 → r:3014#1 → r:2992#0` carries 493 vehicles. The
Zurich showcase morning (seed 1, demand 0.15, choice on, 07:00–10:00) went from 112.2 to 150.2 s mean delay and from
4,278 to 4,196 completed, still passing (worst visit 263 s). Matched inputs give 173.1 s, so the slowdown is the turn,
not the rebuilt inputs.

The added delay is queueing upstream of the turn, not at it (`n:2365` adds only 2,222 stopped vehicle-seconds):
- `n:2995` is an uncontrolled seam with 15,790 stopped vehicle-seconds on `r:2996#0 → r:3040#1`: spillback.
- `n:3041` (signal) adds 13,325 on `r:3040#1 → r:3950#1`, denied both by red and by a full exit.
- On the Tor 101 ramp, `n:1122` adds 6,264: both branches of the fork (`r:3080`, `r:2364`) wait for exit space.
  `r:3080` leads back to the signal at `n:3041`, and `r:2364` now shares the group green at `n:2365`.
- Both chains end in the same exit lane `r:2992#0` at `n:2990`.
- Werftstrasse (`n:4372`, `r:4956#0 → r:4965#0`) and `n:4` also grow on unchanged movements.

Traces, archives and scripts: `D:/cityflows-wt/330-pilot/R/t387/zurich` (read only).

## Goal

Find which model rule makes this corridor lose capacity when the mapped turn is used, and fix that rule if it is wrong.
Candidates to check, not conclusions:
- Merging two approaches into the one exit lane `r:2992#0` (is the merge modelled as in the mapped lanes, or does the
  group or a lane mapping drop a lane the map has?).
- The group green at `n:2365` serialising `r:2364` and `r:3013#1` where the movements do not conflict.
- "Full exit" denial at `n:3041` and `n:1122` (keep-clear / exit space) holding vehicles longer than the exit needs.
- Why a queue forms at the uncontrolled seam `n:2995`.

If a rule is wrong, fix it by rule for every city. If every rule checks out and the corridor is really at capacity,
say so with the evidence and change nothing: that is a valid result.

## Scope

`src/network/**`, `src/sim/**`, `src/importers/**` as the fix needs; tests; bundled-city rebuilds
(`bench/bundled-cities.ts`, all of them) and re-pins if archives change; `docs/architecture.md` if a documented rule
changes.

Out of scope: OSM edits, per-id curation, hand-edited signal programs, gate floors, `bench/traffic-baseline.json`,
reverting F2.

## Gates

- A test that fails without the fix.
- Zurich showcase morning against main: mean delay, completed, gridlocks, worst visit; the corridor's road and node
  table as in TASK-387, before and after.
- Traffic merge rule against main: Munich within 3% (seeds 1–12, actuated and fixed, choice on and off), full demand
  within 2% on the mean of seeds 1–5, Freiburg within 5 s, drain criterion, every showcase passes.
- Airside: Heathrow peak and London City day identical, or the airport gate (not worse).
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`.

If the first version fails a gate, at most one variant, with both tables.

## Result

**Pass on V2. V1 rejected on the Zurich and Heathrow showcases.**

Measured against the assignment's main revision `43dc6bd5` (the task-opening commit,
whose product code matches `d7b77976`). F2 stays. No OSM extract, per-ID rule, hand-edited
signal program, gate floor or traffic baseline changed.

### Diagnosis

There was no missing second lane on Butzenbüelstrasse. The importer instead made the existing
through lane inaccessible, and lost the lane split on the Tor 101 approach.

| Site | Committed OSM evidence | Main model and finding |
| --- | --- | --- |
| `n:2995` | Flughafenstrasse way 257163063 (one lane) feeds 257163085 (two, `through\|through`). | Both receiving lanes are available from `r:2996#0`. This is an uncontrolled lane gain. Stopped traffic on the seam has a queued tail ahead in `r:3040#1`, not a control delay. |
| `n:3041`, `n:3012` | Ways 257163085 and 596984999 are both two lanes with `through\|through`. Way 257163072 is two lanes with `through\|slight_right`. One-lane ramp 257163119 is banned from turning right onto 596984999 by relation 8376681; its mapped exit is via two-lane 596985000. | The through lanes keep their indices on `r:3040 → r:3950 → r:3013`. The ramp reaches `r:3951`, not `r:3950`. The compiler keeps a default loopback `r:3040#0 → r:3951#0` when the forward arrows defer to the only non-reversing group exit. The measured morning did not use it. The first through path has no usable exit farther on in main. |
| `n:1122` | Way 26831361 is two lanes marked `left\|right`. It forks into one-lane ways 257163119 (`r:3080`, left) and 107420006 (`r:2364`, right). Their initial bearings relative to the approach are +2.0° and +18.4°. | A sign-of-angle check read both as right. It deferred the left arrow and main's traffic took both branches from `r:1123#1`: 541 left and 92 right, zero from lane 0. |
| `n:2365`, `n:2990` | Two-lane way 257163072 retains `through\|slight_right` over the inner road. The named continuation is single-lane secondary link 257163066 (`r:3002`). The right branch is single-lane 257163061 (`r:2992`), the same way as the single-lane road after `n:38`. The local deflections are −13.9° and +26.5°, respectively. | F2 already preserves `#1 → #1 → r:2992#0`. A raw-angle ramp rule overrode the same-name through match of `r:3002`, even though the other exit takes the right arrow. Main banned both lanes onto `r:3002` and barred `r:3013#0` from the inner link. |

The right-turn approach and the right-going Tor 101 approach really share `r:3014#1` and
`r:2992#0`. The alternative ramp path into the other inner lane crosses the right-lane
approach's path. This is not a pair of independent right turns. The source carries signals on
the Tor 101 ramp and on Butzenbüelstrasse beyond the split, not a surveyed phase program.
The model's generated group keeps two approach phases. The through exit gets a path in the
appropriate phase automatically.

The baseline recorded 488 Flughafenstrasse and 92 ramp crossings of the shared exit, with
no stopped time on `r:2992` at `n:38`. Its 10.27 m compiled lane holds one car reservation, not two.
Most congestion was upstream. The right-lane
movement at `n:3041` had 2,159 signal and 1,297 exit-full request-step seconds. Its next
group entry lane `r:3013#1` has only 4.99 m of compiled storage. A car requires 6.5 m for
body plus minimum gap, and existing reservations count. At `n:1122` the left and right
branches both had measured tail clearance below the body-plus-gap requirement. At
`n:2995` the downstream right lane reached nine vehicles in the 10 s samples while the
approach reached 27. No crossing reserve inflated clearance on those observed exits.
We did not change the simulator's exit-space or group-phase rules.

### Fix and first attempt

V1 shared a final exit classification between arrow deferral and lane assignment at all
forks. It restored both corridor mappings, but also changed unrelated arrows at
`n:1124`, `n:3025` and `n:3515` in Zurich. York and Heathrow archives changed too.
Zurich failed the parking gate (186 failures in 2,859 local arrivals) and Heathrow's
landside showcase failed with one gridlock and a 971.9 s worst road visit.

V2 keeps the existing rules elsewhere. At a shallow two-branch fork, a same-name link
keeps the through arrow when the other, non-link exit matches the marked turn. A two-lane
ramp marked left and right feeds two one-lane ramp branches in their geometric left-to-right
order. Both regression cases fail on main and pass on V1 and V2. All ten bundled cities
were rebuilt for both candidates. Only Zurich changes on V2: the archived node turn rules at
`n:1122`, `n:2365`, `n:2990`, the deferred-arrow marker on `r:1123`, the generated
program at `jg:20874`, and the import diagnostic count. Roads, places, walk and rail graphs,
population and scheduled trips are otherwise unchanged on V2.

### Zurich showcase and corridor

Seed 1, 0.15 demand, choice on, 07:00–10:00. The three runs scheduled the same 10,110 requests.

| Metric | main | v1 | v2 |
| --- | --- | --- | --- |
| Mean delay (s) | 151.33 | 173.84 | 122.77 |
| Completed | 4187 | 3098 | 4204 |
| Gridlocked | 0 | 0 | 0 |
| Worst stopped time added on a road visit (s) | 384.8 | 375.3 | 219.8 |
| No parking / local arrivals | 11 / 3773 | 186 / 2859 | 11 / 3790 |
| No walk route | 0 | 813 | 0 |
| State hash | 89471787 | 93942263 | 3361945294 |
| Showcase | pass | fail | pass |

Road cells give visits ended by 10:00 / summed seconds above speed-limit time for distance driven.

| Road | main | v1 | v2 |
| --- | --- | --- | --- |
| `r:2996` Flughafenstrasse, at n:2995 | 497 / 65,092.0 | 544 / 64,669.6 | 503 / 48,331.6 |
| `r:3040` Flughafenstrasse, at n:3041 | 497 / 21,307.9 | 544 / 21,190.6 | 503 / 17,513.4 |
| `r:3950` inner link, n:3041 → n:3012 | 488 / 518.5 | 535 / 589.2 | 494 / 544.8 |
| `r:3013` Flughafenstrasse, at n:2365 | 488 / 1,095.2 | 535 / 1,395.1 | 494 / 1,071.2 |
| `r:3014` inner link, n:2365 → n:2990 | 580 / 880.7 | 699 / 1,070.3 | 615 / 942.2 |
| `r:2992` Butzenbüelstrasse right exit, at n:38 | 580 / 685.9 | 672 / 793.3 | 588 / 693.9 |
| `r:3002` Flughafenstrasse through exit, at n:36 | 0 / 0.0 | 27 / 26.8 | 27 / 27.0 |
| `r:2364` Tor 101 right branch | 92 / 1,118.7 | 164 / 5,574.2 | 121 / 3,251.5 |
| `r:3080` Tor 101 left branch | 541 / 3,337.0 | 492 / 6,672.3 | 546 / 6,566.1 |
| `r:1123` Tor 101 approach, at n:1122 | 633 / 8,622.6 | 656 / 10,317.3 | 667 / 4,247.1 |
| `r:4041` Tor 101 approach, at n:1121 | 633 / 7,661.7 | 656 / 9,020.6 | 667 / 1,601.2 |
| `r:1061` Tor 101 approach, at n:1060 | 633 / 11,232.9 | 656 / 13,828.5 | 667 / 751.8 |
| `r:4956` Werftstrasse, at n:4372 | 397 / 19,129.7 | 416 / 13,249.2 | 492 / 7,875.9 |

Node cells are stopped vehicle-seconds with a planned movement, a subset of the road delays.

| Node | main | v1 | v2 |
| --- | --- | --- | --- |
| `n:2995` | 19,077.5 | 16,824.7 | 11,232.4 |
| `n:3041` | 13,787.1 | 15,509.2 | 12,784.4 |
| `n:3012` | 14.0 | 8.1 | 6.7 |
| `n:1122` | 4,572.8 | 3,832.6 | 1,236.6 |
| `n:2365` | 1,312.4 | 3,825.0 | 2,205.7 |
| `n:2990` | 58.0 | 69.5 | 61.1 |
| `n:38` | 0.0 | 0.0 | 0.0 |
| `n:36` | 0.0 | 0.0 | 0.0 |
| `n:4372` | 12,164.2 | 8,599.5 | 3,947.1 |
| `n:4` | 7,914.7 | 7,020.6 | 4,810.9 |

Selected actual crossings.

| Movement | main | v1 | v2 |
| --- | --- | --- | --- |
| `r:2996#0 → r:3040#0` | 11 | 36 | 32 |
| `r:2996#0 → r:3040#1` | 486 | 508 | 471 |
| `r:3040#0 → r:3950#0` | 0 | 27 | 27 |
| `r:3040#1 → r:3950#1` | 488 | 508 | 467 |
| `r:1123#0 → r:3080#0` | 0 | 492 | 546 |
| `r:1123#1 → r:3080#0` | 541 | 0 | 0 |
| `r:1123#1 → r:2364#0` | 92 | 164 | 121 |
| `r:2364#0 → r:3014#0` | 0 | 0 | 0 |
| `r:2364#0 → r:3014#1` | 92 | 164 | 121 |
| `r:3013#0 → r:3014#0` | 0 | 27 | 27 |
| `r:3013#1 → r:3014#1` | 488 | 508 | 467 |
| `r:3014#0 → r:3002#0` | 0 | 27 | 27 |
| `r:3014#1 → r:2992#0` | 580 | 672 | 588 |
| `r:2992#0 → r:2994#0` | 580 | 672 | 588 |

V2's opened through chain carried 27 cars. The Tor 101 left branch carried 546, now
all from its own lane. The stop time at the fork fell 73%, and the three Tor 101 approach
roads ended 34 more visits each with substantially less excess time. This did not remove
the downstream storage limit. Head requests on the Flughafenstrasse right at `n:3041` still
spent 1,273 s denied by full exits, and stopped time specifically on `r:3080` and `r:2364`
rose. The shared right exit carried eight more cars without a stop at `n:38`. The two
approaches no longer queue for the same ramp lane before they fork, and the main
Flughafenstrasse can also use its mapped through lane.

### Showcase mornings

Mean delay (s) / completed / gridlocks / worst stopped time added on one road visit (s) / gate.

| City | main | v1 | v2 |
| --- | --- | --- | --- |
| freiburg | 59.22 / 1530 / 0 / 143.7 / pass | 59.22 / 1530 / 0 / 143.7 / pass | 59.22 / 1530 / 0 / 143.7 / pass |
| munich | 92.36 / 2574 / 0 / 277.0 / pass | 92.36 / 2574 / 0 / 277.0 / pass | 92.36 / 2574 / 0 / 277.0 / pass |
| sindelfingen | 17.15 / 444 / 0 / 90.3 / pass | 17.15 / 444 / 0 / 90.3 / pass | 17.15 / 444 / 0 / 90.3 / pass |
| philadelphia | 155.62 / 4685 / 0 / 566.7 / pass | 155.62 / 4685 / 0 / 566.7 / pass | 155.62 / 4685 / 0 / 566.7 / pass |
| luebeck | 125.25 / 2486 / 0 / 85.9 / pass | 125.25 / 2486 / 0 / 85.9 / pass | 125.25 / 2486 / 0 / 85.9 / pass |
| york | 85.58 / 1804 / 0 / 140.3 / pass | 84.11 / 1780 / 0 / 100.2 / pass | 85.58 / 1804 / 0 / 140.3 / pass |
| london-city-airport | 162.22 / 1998 / 0 / 827.0 / pass | 162.22 / 1998 / 0 / 827.0 / pass | 162.22 / 1998 / 0 / 827.0 / pass |
| heathrow | 217.93 / 4036 / 0 / 674.4 / pass | 228.35 / 4053 / 1 / 971.9 / fail | 217.93 / 4036 / 0 / 674.4 / pass |
| zurich-airport | 151.33 / 4187 / 0 / 384.8 / pass | 173.84 / 3098 / 0 / 375.3 / fail | 122.77 / 4204 / 0 / 219.8 / pass |

### Traffic merge rule

Main and each candidate were run independently on all 48 Munich light combinations
(choice off and on, actuated and fixed, seeds 1–12) and all ten full-demand combinations
(choice off, both control modes, seeds 1–5). Each pair matches on state hash, delay,
completions and gridlocks. The light-demand rows also match every drain measure. The
owner's limits are +3% in any light configuration, +2% on either five-seed full-demand
mean and +5 s in Freiburg.

| Configuration | main | v1 | v2 |
| --- | --- | --- | --- |
| 0.15 actuated, choice off | 640.72 s | 640.72 s / +0.00% / pass / state-identical | 640.72 s / +0.00% / pass / state-identical |
| 0.15 actuated, choice on | 85.60 s | 85.60 s / +0.00% / pass / state-identical | 85.60 s / +0.00% / pass / state-identical |
| 0.15 fixed, choice off | 824.98 s | 824.98 s / +0.00% / pass / state-identical | 824.98 s / +0.00% / pass / state-identical |
| 0.15 fixed, choice on | 124.48 s | 124.48 s / +0.00% / pass / state-identical | 124.48 s / +0.00% / pass / state-identical |
| Full actuated | 1827.99 s | 1827.99 s / +0.00% / pass / state-identical | 1827.99 s / +0.00% / pass / state-identical |
| Full fixed | 1937.76 s | 1937.76 s / +0.00% / pass / state-identical | 1937.76 s / +0.00% / pass / state-identical |
| Freiburg | 59.22 s | 59.22 s / +0.00 s / pass | 59.22 s / +0.00 s / pass |

**0.15 actuated, choice off**

Delay (s) / completed / gridlocked / drain (1 = pass).

| Seed | main | v1 | v2 |
| --- | --- | --- | --- |
| 1 | 643.90 / 5312 / 0 / 1 | 643.90 / 5312 / 0 / 1 | 643.90 / 5312 / 0 / 1 |
| 2 | 601.18 / 5311 / 0 / 1 | 601.18 / 5311 / 0 / 1 | 601.18 / 5311 / 0 / 1 |
| 3 | 720.72 / 5312 / 0 / 1 | 720.72 / 5312 / 0 / 1 | 720.72 / 5312 / 0 / 1 |
| 4 | 595.32 / 5313 / 0 / 1 | 595.32 / 5313 / 0 / 1 | 595.32 / 5313 / 0 / 1 |
| 5 | 651.26 / 5313 / 0 / 1 | 651.26 / 5313 / 0 / 1 | 651.26 / 5313 / 0 / 1 |
| 6 | 703.65 / 5313 / 0 / 1 | 703.65 / 5313 / 0 / 1 | 703.65 / 5313 / 0 / 1 |
| 7 | 582.29 / 5313 / 0 / 1 | 582.29 / 5313 / 0 / 1 | 582.29 / 5313 / 0 / 1 |
| 8 | 664.76 / 5311 / 1 / 1 | 664.76 / 5311 / 1 / 1 | 664.76 / 5311 / 1 / 1 |
| 9 | 625.48 / 5313 / 0 / 1 | 625.48 / 5313 / 0 / 1 | 625.48 / 5313 / 0 / 1 |
| 10 | 629.43 / 5312 / 0 / 1 | 629.43 / 5312 / 0 / 1 | 629.43 / 5312 / 0 / 1 |
| 11 | 609.53 / 5313 / 0 / 1 | 609.53 / 5313 / 0 / 1 | 609.53 / 5313 / 0 / 1 |
| 12 | 661.07 / 5313 / 0 / 1 | 661.07 / 5313 / 0 / 1 | 661.07 / 5313 / 0 / 1 |

- main: drain 12/12, longest ring 0.0 s, worst loop visit 340.0 s, inner over box / stalled heads 0 / 0.
- v1: drain 12/12, longest ring 0.0 s, worst loop visit 340.0 s, inner over box / stalled heads 0 / 0.
- v2: drain 12/12, longest ring 0.0 s, worst loop visit 340.0 s, inner over box / stalled heads 0 / 0.

**0.15 actuated, choice on**

Delay (s) / completed / gridlocked / drain (1 = pass).

| Seed | main | v1 | v2 |
| --- | --- | --- | --- |
| 1 | 92.36 / 2574 / 0 / 1 | 92.36 / 2574 / 0 / 1 | 92.36 / 2574 / 0 / 1 |
| 2 | 78.27 / 2528 / 0 / 1 | 78.27 / 2528 / 0 / 1 | 78.27 / 2528 / 0 / 1 |
| 3 | 78.87 / 2554 / 0 / 1 | 78.87 / 2554 / 0 / 1 | 78.87 / 2554 / 0 / 1 |
| 4 | 81.53 / 2554 / 0 / 1 | 81.53 / 2554 / 0 / 1 | 81.53 / 2554 / 0 / 1 |
| 5 | 79.44 / 2552 / 0 / 1 | 79.44 / 2552 / 0 / 1 | 79.44 / 2552 / 0 / 1 |
| 6 | 89.17 / 2609 / 0 / 1 | 89.17 / 2609 / 0 / 1 | 89.17 / 2609 / 0 / 1 |
| 7 | 79.27 / 2554 / 0 / 1 | 79.27 / 2554 / 0 / 1 | 79.27 / 2554 / 0 / 1 |
| 8 | 89.12 / 2545 / 0 / 1 | 89.12 / 2545 / 0 / 1 | 89.12 / 2545 / 0 / 1 |
| 9 | 93.95 / 2483 / 0 / 1 | 93.95 / 2483 / 0 / 1 | 93.95 / 2483 / 0 / 1 |
| 10 | 81.79 / 2516 / 0 / 1 | 81.79 / 2516 / 0 / 1 | 81.79 / 2516 / 0 / 1 |
| 11 | 84.89 / 2606 / 0 / 1 | 84.89 / 2606 / 0 / 1 | 84.89 / 2606 / 0 / 1 |
| 12 | 98.58 / 2547 / 0 / 1 | 98.58 / 2547 / 0 / 1 | 98.58 / 2547 / 0 / 1 |

- main: drain 12/12, longest ring 0.0 s, worst loop visit 251.8 s, inner over box / stalled heads 0 / 0.
- v1: drain 12/12, longest ring 0.0 s, worst loop visit 251.8 s, inner over box / stalled heads 0 / 0.
- v2: drain 12/12, longest ring 0.0 s, worst loop visit 251.8 s, inner over box / stalled heads 0 / 0.

**0.15 fixed, choice off**

Delay (s) / completed / gridlocked / drain (1 = pass).

| Seed | main | v1 | v2 |
| --- | --- | --- | --- |
| 1 | 837.04 / 5298 / 1 / 1 | 837.04 / 5298 / 1 / 1 | 837.04 / 5298 / 1 / 1 |
| 2 | 813.18 / 5303 / 0 / 1 | 813.18 / 5303 / 0 / 1 | 813.18 / 5303 / 0 / 1 |
| 3 | 807.58 / 5304 / 0 / 1 | 807.58 / 5304 / 0 / 1 | 807.58 / 5304 / 0 / 1 |
| 4 | 820.86 / 5311 / 2 / 1 | 820.86 / 5311 / 2 / 1 | 820.86 / 5311 / 2 / 1 |
| 5 | 824.36 / 5308 / 0 / 1 | 824.36 / 5308 / 0 / 1 | 824.36 / 5308 / 0 / 1 |
| 6 | 863.91 / 5299 / 0 / 1 | 863.91 / 5299 / 0 / 1 | 863.91 / 5299 / 0 / 1 |
| 7 | 782.68 / 5309 / 0 / 1 | 782.68 / 5309 / 0 / 1 | 782.68 / 5309 / 0 / 1 |
| 8 | 788.33 / 5306 / 1 / 1 | 788.33 / 5306 / 1 / 1 | 788.33 / 5306 / 1 / 1 |
| 9 | 963.19 / 5295 / 1 / 1 | 963.19 / 5295 / 1 / 1 | 963.19 / 5295 / 1 / 1 |
| 10 | 844.65 / 5304 / 1 / 1 | 844.65 / 5304 / 1 / 1 | 844.65 / 5304 / 1 / 1 |
| 11 | 764.63 / 5301 / 2 / 1 | 764.63 / 5301 / 2 / 1 | 764.63 / 5301 / 2 / 1 |
| 12 | 789.30 / 5305 / 0 / 1 | 789.30 / 5305 / 0 / 1 | 789.30 / 5305 / 0 / 1 |

- main: drain 12/12, longest ring 0.0 s, worst loop visit 270.1 s, inner over box / stalled heads 0 / 0.
- v1: drain 12/12, longest ring 0.0 s, worst loop visit 270.1 s, inner over box / stalled heads 0 / 0.
- v2: drain 12/12, longest ring 0.0 s, worst loop visit 270.1 s, inner over box / stalled heads 0 / 0.

**0.15 fixed, choice on**

Delay (s) / completed / gridlocked / drain (1 = pass).

| Seed | main | v1 | v2 |
| --- | --- | --- | --- |
| 1 | 126.66 / 2547 / 0 / 1 | 126.66 / 2547 / 0 / 1 | 126.66 / 2547 / 0 / 1 |
| 2 | 117.84 / 2497 / 0 / 1 | 117.84 / 2497 / 0 / 1 | 117.84 / 2497 / 0 / 1 |
| 3 | 128.24 / 2526 / 0 / 1 | 128.24 / 2526 / 0 / 1 | 128.24 / 2526 / 0 / 1 |
| 4 | 117.19 / 2538 / 0 / 1 | 117.19 / 2538 / 0 / 1 | 117.19 / 2538 / 0 / 1 |
| 5 | 130.74 / 2533 / 0 / 1 | 130.74 / 2533 / 0 / 1 | 130.74 / 2533 / 0 / 1 |
| 6 | 118.97 / 2590 / 0 / 1 | 118.97 / 2590 / 0 / 1 | 118.97 / 2590 / 0 / 1 |
| 7 | 120.78 / 2523 / 0 / 1 | 120.78 / 2523 / 0 / 1 | 120.78 / 2523 / 0 / 1 |
| 8 | 131.04 / 2521 / 0 / 1 | 131.04 / 2521 / 0 / 1 | 131.04 / 2521 / 0 / 1 |
| 9 | 132.95 / 2468 / 0 / 1 | 132.95 / 2468 / 0 / 1 | 132.95 / 2468 / 0 / 1 |
| 10 | 127.96 / 2494 / 0 / 1 | 127.96 / 2494 / 0 / 1 | 127.96 / 2494 / 0 / 1 |
| 11 | 113.48 / 2575 / 0 / 1 | 113.48 / 2575 / 0 / 1 | 113.48 / 2575 / 0 / 1 |
| 12 | 127.93 / 2536 / 0 / 1 | 127.93 / 2536 / 0 / 1 | 127.93 / 2536 / 0 / 1 |

- main: drain 12/12, longest ring 0.0 s, worst loop visit 150.3 s, inner over box / stalled heads 0 / 0.
- v1: drain 12/12, longest ring 0.0 s, worst loop visit 150.3 s, inner over box / stalled heads 0 / 0.
- v2: drain 12/12, longest ring 0.0 s, worst loop visit 150.3 s, inner over box / stalled heads 0 / 0.

**Full actuated**

Delay (s) / completed / gridlocked / stalled heads.

| Seed | main | v1 | v2 |
| --- | --- | --- | --- |
| 1 | 1778.81 / 3679 / 168 / 3 | 1778.81 / 3679 / 168 / 3 | 1778.81 / 3679 / 168 / 3 |
| 2 | 1708.26 / 3885 / 142 / 3 | 1708.26 / 3885 / 142 / 3 | 1708.26 / 3885 / 142 / 3 |
| 3 | 1956.34 / 3380 / 167 / 1 | 1956.34 / 3380 / 167 / 1 | 1956.34 / 3380 / 167 / 1 |
| 4 | 1878.97 / 3413 / 161 / 1 | 1878.97 / 3413 / 161 / 1 | 1878.97 / 3413 / 161 / 1 |
| 5 | 1817.58 / 3558 / 163 / 2 | 1817.58 / 3558 / 163 / 2 | 1817.58 / 3558 / 163 / 2 |

**Full fixed**

Delay (s) / completed / gridlocked / stalled heads.

| Seed | main | v1 | v2 |
| --- | --- | --- | --- |
| 1 | 1824.30 / 3356 / 146 / 6 | 1824.30 / 3356 / 146 / 6 | 1824.30 / 3356 / 146 / 6 |
| 2 | 1902.93 / 3161 / 152 / 1 | 1902.93 / 3161 / 152 / 1 | 1902.93 / 3161 / 152 / 1 |
| 3 | 2033.71 / 3119 / 159 / 4 | 2033.71 / 3119 / 159 / 4 | 2033.71 / 3119 / 159 / 4 |
| 4 | 1931.02 / 3021 / 158 / 2 | 1931.02 / 3021 / 158 / 2 | 1931.02 / 3021 / 158 / 2 |
| 5 | 1996.85 / 3187 / 184 / 5 | 1996.85 / 3187 / 184 / 5 | 1996.85 / 3187 / 184 / 5 |

### Airside

Seed 1, Heathrow 06:00–08:00 with the driver’s default one-hour drain, and London City 00:00–24:00, both with `--checks`. Cells give completed / go-arounds / overlaps / real runway conflicts / gridlock.

| Run | main | v1 | v2 |
| --- | --- | --- | --- |
| heathrow | 155 / 4 / 0 / 0 / none | 155 / 4 / 0 / 0 / none | 155 / 4 / 0 / 0 / none |
| london-city-airport | 150 / 0 / 0 / 0 / none | 150 / 0 / 0 / 0 / none | 150 / 0 / 0 / 0 / none |

- heathrow: identical complete report after excluding wall time (normalized SHA-256 `a880edc6f5e4d8abd6aec1c0c886652edaf1a9e0f38170225ed506c8c7c21dd0`).
- london-city-airport: identical complete report after excluding wall time (normalized SHA-256 `6c88f016fedf34a03d9ef5314f826b02ac784f704c41c10b5249da0b78c99e52`).

### Verification and re-pins

| Command | Final lines |
| --- | --- |
| `npm run check` | 311 test files passed, one skipped. 2,266 tests passed, two skipped. Vite built in 2.51 s. |
| `npm run test:city` | 77 files passed. 298 tests passed, one skipped (1,697.21 s). |
| `npm run test:traffic:light` | Two files passed. Five tests passed, one expected failure (165.69 s). |
| `npm run test:e2e:light` | 63 passed (3.8 m), port 5393. |
| Airport startup and board pins | Four passed (59.47 s). |

The first typecheck caught an inferred union in the synthetic regression fixture.
An explicit fixture type fixed it without changing the model or archive. The final
check, traffic, city and browser tiers all ran on V2.

| Zurich pin | Main | V1 (measured only) | V2 |
| --- | --- | --- | --- |
| Archive SHA-256 prefix | `60460336a423` | `6d13e318e070` | `c33c23f481aa` |
| `city.json` SHA-256 prefix | `a2cccc593eb3` | `119a755c5cee` | `041736f82ad9` |
| Compiled graph SHA-256 prefix | `c95478ad9260` | `1d8bae7f3339` | `ebd404ab21ca` |
| Loaded / 60 s state | `2526024612 / 3670909037` | `1310333794 / 1696066305` | `2526024612 / 3432425581` |
| Flight board SHA-256 prefix | `f0b7bc5b71b5` | unchanged | unchanged |

The V1 archive prefixes for York and Heathrow were `1e2832421a0f` and `0a9f814b50ac`
(main `c8a3e4d133a5` and `91b0a699b444`). V2 rebuilt both byte-identical to
main. Only the Zurich archive, compiled graph and first-minute assertions were re-pinned.

Measured product revision: `25554d75ac`. Product scope is one importer file with two focused
regressions, the architecture note, the rebuilt Zurich archive and its two pin files.
Raw runs and the copied TASK-387 traces are in `D:/cityflows-wt/330-pilot/R/t388`.
No dependency changed. This was committed locally and was not pushed or merged.
