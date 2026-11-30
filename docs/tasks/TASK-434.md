# TASK-434 — One stream starves the other at a saturated merge and roundabout

Status: started 2026-11-30 (owner: go, all defaults). Owner: Claude subagent.

**Finding (TASK-401).** Saturated merges M1 (ramp takes the lane, 47 respawns) and M2 (mainline takes it, 28) and the one-lane roundabout (entry 1,330 an hour, circulating
32 to 46, refused `exit-full` and `box`; 78 to 85 respawns). The ramps join at a point; the editor's `addRamp` has a 60 m taper, not measured.

**Phase 1, diagnosis.** Add the taper ramp and the ring to the capacity cases (`bench/capacity/`, new files only). Trace why the priority stream stands: which rule
refuses it, and whether it is the same rule in both. Check the real cities for it (heads refused `exit-full` on a ring or a priority approach for over 60 s). Say what the give-way and zipper rules of the
road say.
**Phase 2, fix.** The smallest rule that keeps the priority stream moving, with a ring and a merge test that fails without it.

Files: `bench/capacity/*` (new files), `src/sim/merge.ts`, `intersection.ts` (after TASK-433), tests, `docs/findings/2026-11-30-starvation/`.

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
