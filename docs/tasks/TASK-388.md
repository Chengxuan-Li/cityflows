# TASK-388 — Zurich: queues behind the restored right turn at `n:2365`

Status: running 2026-11-28 (Codex, gpt-6.2-sol high). Base: main `d7b77976`. Owner chose this follow-up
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
