# TASK-398 — Parked Heathrow rules kept on main, switched off

Status: started 2026-11-29 (owner: "keep 366 h s 367 c 369 376 a 380 p"). Owner: Codex (gpt-6.2-sol, high). Airside;
merges on the identity gate below.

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
