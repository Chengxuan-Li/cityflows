# TASK-440 — Abrupt width steps

Status: Phase 1 done 2026-11-30 (Claude subagent); candidate on `task/440-width-steps`, not gated. Findings:
`docs/findings/2026-11-30-width-steps/README.md`.

**Finding (TASK-402, class 7).** Square shoulders where a road's width changes at a plain node (Lübeck `n:1382`/`n:1577`, `n:2098`/`n:2100`).

**Phase 1, diagnosis.** In the ten cities, list the two-arm nodes where the drawn edge steps by 0.5 m or more a side, with tags, whether a `width`
was read or refused and why, and the cause. Measured by `bench/width-steps.ts`.
**Phase 2, fix.** `narrowingEnd` (`src/network/lanes.ts`): the wider of two one-way, one-lane roads tapers to the narrower one it meets. No archive
moves; the walk geometry beside the changed roads does, so the pins of Lübeck and Freiburg that read it and the gates below.

In scope: `src/network/lanes.ts`, `compile.ts`, `types.ts` (`CLane.narrow`), `src/importers/osm/roads.ts` (exports for the bench), architecture 5.1, tests,
`bench/width-steps.ts`, `bench/geometry-audit.ts`, `docs/findings/2026-11-30-width-steps/`. Out of scope: `continuity.ts` (TASK-431), lot code, paint rules (TASK-436), sim;
OSM edits and per-id curation.

**Rules and gates:** as TASK-431.
