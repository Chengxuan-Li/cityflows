# TASK-449 — Fork follow-ups from TASK-431's landing

Status: rule 1 accepted by the owner 2026-12-01 with its audit exceptions and landed with TASK-454 phase 5. **Rule 2 is not
accepted**; it stays on `task/449-fork-follow-ups` (`b143a332`). Owner: Claude subagent.

**Goal.** The follow-ups PR 38 recorded, each with its own cause and the smallest rule: Heathrow `n:2327`, `n:8424`, `n:2711`;
the Zurich trunks at a lane gain or drop and the void `r:2982`/`r:3044`; the Zurich overlap `r:2091`/`r:2093`.

**Method.** Diagnose each by a controlled experiment (which rule, which measure, how many roads in the ten cities). Where one
conceptually right rule is clear, build it as one commit; where it is not, or it hurts others, report and build nothing.

**Scope.** `src/network/continuity.ts`, its tests, `docs/architecture.md` (the two sentences of the rules), `bench/aerial-places.ts`
(three trunk places), `docs/findings/2026-12-01-fork-follow-ups/`. Out of scope: `src/sim`, importers, airside, OSM edits,
per-id cases, parameters, archives and pins.

**Gates.** Audit tolerance in all ten cities against main (under 1 cm, under 1 m², at most one non-sharp corner) and the named
places clearly better; the city tests of TASK-080, 214, 221, 235, 364; `npm run check`.

**Result.** `docs/findings/2026-12-01-fork-follow-ups/README.md`.

- Rule 1 (`src/network/continuity.ts`, `bendForks`): a bent fork follows the branch the others leave or join.
- Rule 2 (`sideBySide`): a street that runs on past a side branch keeps its line. Not accepted, not in `main`.
- Not built: `n:8424`, `n:2711`, the trunks' placement (importer), the void.
