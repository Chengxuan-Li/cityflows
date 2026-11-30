# TASK-435 — Munich's full-day jam after 10:00: cause only

Status: started 2026-11-30 (owner: go, all defaults). Owner: Claude subagent.

**Finding (direction document).** A full day at 15% (07:00 to 24:00, mode choice on, seed 1) in Munich: 198 respawns, 120 unfinished trips, 11 gridlocked; a morning run does not show it.
Reproduce on current `main` first; the evidence is one seed of an older tree and was measured on a loaded machine.

**Diagnosis only, no `src` change.** When and where the jam starts, the cycle of waiting heads (from `debug-snapshot`, the intersection observer and the loop census), whether it is one place or several, which rule
refuses each head (`exit-full`, `box`, `gap`, `signal`, keep-clear, parking), whether Freiburg 50% (1,169 respawns) shows the same mechanism. Seeds 1 to 3 if time allows.
Report the mechanism and the smallest candidates; build none.

Files: `bench/` (new probe only), `docs/findings/2026-11-30-munich-day/`. A long run; one heavy job at a time.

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
