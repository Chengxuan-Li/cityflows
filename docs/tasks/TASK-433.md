# TASK-433 — Stop signs and the car that halts past its line

Status: started 2026-11-30 (owner: go, all defaults). Owner: Claude subagent.

**Finding (TASK-401).** At a stop sign an entry passes 445 cars an hour with no conflicting flow (8.1 s a car), published 900 to 1,091; almost all refusal is
`stop` (1 s standing still at the line). Separately, at signals 19 of 30 greens start with a car beyond its usual stop, and one trace goes from 9.6 to 0 m/s in a 0.1 s step
(grant withdrawn at red while short of the lane end; not checked by the lead).

**Phase 1, diagnosis.** Where the 8.1 s goes (approach, stop, accelerate, follower's wait), by trace; whether the 1 s stop is applied to each car or to each queue position; what
the German, UK and US rule for stop signs is. The signal oddity: reproduce it, find the line, say whether it costs capacity or safety.
**Phase 2, fix.** The smallest change towards 0.9 to 1.1 of the published value read, with conflict-zone safety tests (T21, T22) and no hard stop. No new global parameter.

Files: `src/sim/intersection.ts`, `src/sim/engine.ts`, `src/sim/signals.ts` if needed, tests, `docs/findings/2026-11-30-stops/`. Runs before TASK-434's fix (same file).

## Rules

Stage 1 of `docs/decisions/2026-11-30-stage-plan.md`. Numbers 431 to 439 and 420 to 425 are this lead's; the airside lead uses
403 and up and owns `src/sim/aircraft*`, `flight-operations.ts`, `ground-vehicles.ts`, Heathrow and Zurich airside pins. OSM
mismatches are fixed by rules, never by OSM edits or per-id curation. No demand, mode, parking or global driving parameter
changes. No Markdown beyond this task file and a findings folder when named.

**Tests.** Focused tests and `npm run check` per package. City and traffic tiers once, on the merged tree. No e2e except `test:e2e:light` once
at the end for drawing or UI changes. Nothing waits on GitHub.

**Gates for a fix** (a diagnosis changes nothing): Munich 0.15 at most 3% worse, full demand (mean of seeds 1 to 5) at most 2% worse, Freiburg at most 5 s
worse, drains, respawns and failures not worse, audit tolerance, `npm run capacity-check` before and after, focused tests that fail without the fix.
A fix that does not pass stays on its branch, parked, with its numbers.
