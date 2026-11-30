# TASK-398 — Parked Heathrow rules kept on main, switched off

Status: merged 2026-11-29 (`e654ad71`; owner: "keep 366 h s 367 c 369 376 a 380 p"). Owner: Codex (gpt-6.2-sol,
high). Airside; merged on the identity gate below.

## Finding

TASK-393 and TASK-396 re-measured five parked Heathrow rules on current main and none passed the Heathrow ladder. The
owner keeps six of their settings for conditions not yet measured (other airports, other demand).

| Kept | Port | Dropped |
|---|---|---|
| `T366=h` (ground traffic holds short at arrival release), `T366=s` (exit swap at commitment) | `88ae7a9d` | `T366=p`, `T366=a` |
| `T367=c` (an aircraft whose crossing would keep it in a lander's way off is ordered behind it) | `88ae7a9d` | |
| `T369=1` (another stand after a 300 s parked block) | `88ae7a9d` | |
| `T376=a` (arrival stand with a clear way in, original choice as fallback) | `5e21a185` | `T376=h`, `T376=ah` |
| `T380=p` (two-way stand pairing for arrivals and tows, with fallback) | `5e21a185` | `T380=pn` |

## Goal

Bring the kept settings onto main behind their existing switches, all off when unset or `0`. Remove the code that only
the dropped settings use. Switches that share code combine as they do on the branches; resolve conflicts between the
two ports without changing behaviour with the switches off. Keep `T363`, `T377`, `T382` and `T383` as they are.

Document each switch in `docs/architecture.md` (airside section) in two or three lines: what it does, that it is off,
and its known limit on Heathrow (from the Results of TASK-393 and TASK-396):
- `h`: peaks 439/197/8 vs 435/194/10, one 19 s tail stop in peak seed 1; day 2 stalls at 513 completed behind a parked
  tow, which the gridlock indicator does not report;
- `s`: no swap in the peaks; day 1 gridlocks around 18:30 behind a departure standing at a runway gate;
- `c`, `T369=1`, `a`, `p`: peaks 433/192/11, 429/192/11, 429/192/11, 432/193/12; days not measured.

## Scope

`src/sim/aircraft.ts`, `src/sim/flight-operations.ts`, `src/sim/ground-vehicles.ts`, `bench/airside-delay.ts`, tests,
`docs/architecture.md`. Out of scope: city traffic, schema, gate floors, `tests/sim/aircraft-checks.ts`, turning any
switch on, helicopter rules.

## Gates

- Switches unset: Heathrow peaks seeds 1 to 3 equal main apart from wall time and added diagnostics; every airport and
  city pin unchanged.
- Each kept setting alone reproduces its recorded Heathrow peak seed 1. No other measurement: no days, no ladder.
- A focused test per kept setting that fails without it, and one that it does nothing when off.
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`, bundled airport startup pins.

## Result (2026-11-29)

**Pass.** All identity, focused and light gates passed on the task branch.

Kept `T366=h/s`, `T367=c`, `T369=1`, `T376=a` and `T380=p`, all off when unset or `0`.
`h` and `s` can run together. When `a` and `p` are set, the two-way pairing supplies the clear-way check
for arrivals and also applies to tows. Dropped the precommit hold and preceding-arrival hold (`T366=p/a`),
the helicopter hold and its route-cost changes (`T376=h/ah`), and the 500 m pairing limit (`T380=pn`).
The existing `T363`, `T377`, `T382` and `T383` rules, gate floors and safety checker were not changed.

Ported the simulation code from `88ae7a9d` and `6f4d6ce4` (the stand-rule code in the `5e21a185` history).
The stand reservation can change without changing the queued arrival's runway or sequence rank. The board
updates and an approaching tug visit is canceled and replanned if still needed. Both ports' parked-blocker
diagnostics are retained.
Diff against `62f00715`: simulation +655/−89 lines, bench +30/−2, tests and test fixtures +242/−3.

**Heathrow switches-off identity, 06:00–08:00, with checks.** Values are completed / landed / go-arounds.
Each normalized JSON matches TASK-393's fresh main and TASK-396's switches-off replay. The only excluded
fields are wall time and diagnostics absent from the reference (`order`, `standReassignments`,
`arrivalCauses.steppedOutByBlocker` and/or `stepOuts`).

| Seed | Main | TASK-398, unset | Identity |
| --- | ---: | ---: | --- |
| 1 | 155 / 66 / 4 | 155 / 66 / 4 | Match |
| 2 | 137 / 62 / 6 | 137 / 62 / 6 | Match |
| 3 | 143 / 66 / 0 | 143 / 66 / 0 | Match |

**Heathrow peak seed 1 per kept setting.** The normalized JSON also matches the corresponding TASK-393
or TASK-396 run for each setting. All nine runs had zero overlaps, zero real runway conflicts and no gridlock.

| Setting | Recorded | TASK-398 | Rule effect or diagnostic |
| --- | ---: | ---: | --- |
| `T366=h` | 155 / 66 / 5 | 155 / 66 / 5 | 19 release holds, one 19 s tail stop |
| `T366=s` | 155 / 66 / 4 | 155 / 66 / 4 | No exit swaps |
| `T367=c` | 153 / 64 / 5 | 153 / 64 / 5 | One crossing reorder |
| `T369=1` | 149 / 64 / 5 | 149 / 64 / 5 | G-OOQV moved from `st:31169` to 594 after 300 s |
| `T376=a` | 149 / 64 / 5 | 149 / 64 / 5 | 5 s stepped out |
| `T380=p` | 152 / 65 / 6 | 152 / 65 / 6 | 0 s stepped out |

All peaks used `node --experimental-strip-types --import ./bench/register.ts bench/airside-delay.ts fixtures/projects/heathrow.cityflows.json SEED OUT.json --from 6 --to 8 --checks`.

**City and airport identity.** Compared the port with its current base `62f00715` using the same process for
each side. All eight bundled non-airport archives, serialized compiled graphs and diagnostics matched byte
for byte. The morning at showcase demand (07:00–10:00, 0.15, mode choice on) matched for Freiburg
(state hash `984432786`, 1,528 completed) and Munich (`942848764`, 2,574 completed). This compares Freiburg
with current main, which includes the mini-roundabout changes made after the earlier ports.
All four airport compiled graph, startup state and flight board pins passed unchanged.

**Verification.** New switches unset for the shared gates. The focused tests compare the enabled rule
with unset and `0`, and exercise stand fallback. Windows PowerShell's stderr wrapper initially made the
bench runner report an error after the first two unset runs. Both Node processes exited 0 and their JSON
matched, so the corrected runner resumed without repeating them. An initial focused test left an eligible
remote fallback stand in the fixture. The fixture was corrected and all focused tests passed on rerun.
In the command table, `$results` is `D:/cityflows-wt/330-pilot/R/t398`.

| Command | Final lines |
| --- | --- |
| Heathrow benchmark command above, nine runs + `node "$results/compare-peaks.cjs" --complete` | All nine exit 0 and match their references after normalization. |
| `node --experimental-strip-types --import ./bench/register.ts "$results/city-identity.mjs"` on the base, then `& "$results/verify-cities.ps1"` on the port | Eight archive/graph/diagnostics triplets and two morning states match. Log SHA-256 `ccebced545d20718b5372ffa2a958f313f7e430fccd02f79dead7514c9762206`. |
| `.\node_modules\.bin\vitest.cmd run --project unit tests/sim/aircraft-arrival-sequence.test.ts tests/sim/aircraft-crossing-order.test.ts tests/sim/flight-operations.test.ts` | 3 files passed, 29 tests passed (3.25 s). |
| `npm run check` | 319 files passed, 1 skipped. 2,322 tests passed, 2 skipped (608.72 s). Built in 2.61 s. |
| `npm run test:city` | 77 files passed. 300 tests passed, 1 skipped (1,611.33 s). |
| `npm run test:traffic:light` | 2 files passed. 5 tests passed, 1 expected fail (157.50 s). |
| `npm run test:e2e:light -- --output "$results/e2e-output"`, port 5393 | 66 passed (3.8 min). |
| `.\node_modules\.bin\vitest.cmd run --project traffic tests/traffic/bundled-airport-load.test.ts` | 1 file passed, 4 tests passed (55.02 s). |

The benches were limited to the three unset runs and the six isolated seed-1 runs. No days, ladder, other-airport
benches, or full traffic/e2e tiers were run. The raw JSON and gate logs are in `D:/cityflows-wt/330-pilot/R/t398/`.
