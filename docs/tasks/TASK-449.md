# TASK-449 — Fork follow-ups from TASK-431's landing

Status: rule 1 accepted by the owner 2026-12-01 with its audit exceptions and landed with TASK-454 phase 5. Rule 2 was not
accepted then (`b143a332`). 2026-12-05 (geometry sprint package 2b, with TASK-439): rule 2 for unnamed roads by class, a fork off
a two-way street on that direction's own line (TASK-439 phase 3, group J) and the slip-lane placement in the importer, on
`task/449-439-ways` for the lead's review. Findings: `docs/findings/2026-12-05-forks-ways/README.md`. Owner: Claude subagent.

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

**2026-12-05 (sprint package 2b, `task/449-439-ways`).** Re-audit worklist of TASK-492, groups A, E and J.
- Rule 2 also for unnamed roads: the branch of the trunk's class (a motorway and its slip), T33.8.
- A fork with one branch a direction of a two-way street follows that direction's line (`bendForks`), T33.9.
- The trunks' placement: an untagged one-way trunk carrying a through road's lanes and a slip lane is placed so the through
  lanes run straight on (`laneGains`, `src/importers/osm/corridors.ts`), `tests/importers/lane-gains.test.ts`;
  below ground the trunk stays centred (second attempt: placed, Munich's tunnel `r:1030` drew a surface lot's connector, T61).
- After the lead's review (TASK-439's fit keeps every lane and the centre line), merged with main `f3aa8567`: 33 group places
  4 fixed, 7 better, 22 unchanged, none worse; 71 of 737 whole-list places change, none worse; airside identical;
  archives rebuilt and pins moved.
