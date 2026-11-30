# TASK-431 — Forks and merges drawn off the map

Status: started 2026-11-30 (owner: go, all defaults). Owner: Claude subagent.

**Finding (TASK-402).** At a fork both arms are held on a straight ray from the node until their lane blocks part
(`src/network/continuity.ts`, `holdM`, `reference: ray(...)`), read but not tested. On a curve the road leaves its mapped line: Boston
`r:4212` 120 m and `r:4210` 30 m, Heathrow `r:1968`/`r:1973` (80 m too long), Zurich `n:1063` 11 m. Lanes more than 2 m outside
their block: Boston 45, Zurich 28, Philadelphia 13, Lübeck 3 roads. Cars drive these lanes.

**Phase 1, diagnosis.** Confirm or refute the cause by a controlled experiment, count every affected road in the ten cities (lane length minus
centreline length, distance outside its own block), and find what else contributes. Propose the smallest rule.
**Phase 2, fix.** The rule, keeping TASK-080, 214 and 364's cases. Rebuild the archives it changes. Report before and after pictures of the ten worst places.

Files: `src/network/continuity.ts`, `lanes.ts` if needed, tests, archives and pins after the gates, `docs/findings/2026-11-30-forks/`.
Out of scope: junction polygons, markings, importer, airside.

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
