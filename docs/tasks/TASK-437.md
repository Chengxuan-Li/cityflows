# TASK-437 — Acute and lobed junctions

Status: Phase 1 (diagnosis) done 2026-11-30, `docs/findings/2026-11-30-junctions/`. Owner: Claude subagent. Branch `task/437-junction-shapes`.

**Finding (TASK-402, class 4).** V-shaped stop lines and broken crossings at arms under 30 degrees (with the owner's open report on the
10 m setback cap, B21, B26, B31); kerb lobes and dividers in an S in Freiburg's groups (`n:651`, `n:717`, `n:744`, `n:1152`/`n:1169`);
gyratory links bent outward (Heathrow `r:10050`, London City `r:1016`).

**Phase 1.** Which step makes each, by experiment; counts in the ten cities; the smallest rule per class. A commit only for a small one.
**Phase 2, for the lead to choose.** The candidate commit (crossings at acute arms); `side-by-side-steep.patch` after TASK-431; then a contract
question: may the network ease a road's `lateralOffsetM` onto the next road's, so that `placement` need not be dropped (90 roads in Freiburg)?

Files: `bench/junction-shapes.ts`, `src/network/crossings.ts` (candidate), `docs/architecture.md`, tests, the findings folder. Out of scope in
Phase 1: `continuity.ts`, `lot-junctions.ts`, `src/sim`, importer, archives, pins, traffic tiers, e2e.

Rules, tests and gates: as TASK-431.
