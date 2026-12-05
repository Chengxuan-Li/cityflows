# TASK-439 — Ways drawn on each other, and the lane fan

Status: Phase 1 done 2026-11-30 (Claude subagent); candidate on `task/439-parallel-ways`, not gated. Findings:
`docs/findings/2026-11-30-parallel/README.md`. 2026-12-05 (geometry sprint package 2b, with TASK-449): phase 2 with a width per
way and airport service roads closed to cars left to the airside model, and phase 3 (two directions of one street drawn
apart at a fork, TASK-449's `bendForks`), on `task/449-439-ways` for the lead's review. Findings:
`docs/findings/2026-12-05-forks-ways/README.md`.

**Finding (TASK-402, class 5).** Parallel ways drawn on each other (Sindelfingen `n:1028` `r:1029`/`r:1178`, `n:926` `r:927`/`r:997`; Munich
`r:259`/`r:694`) and a fan of one lane into four in 8 m (Sindelfingen `n:967` to `n:364`).

**Phase 1, diagnosis.** In the ten cities, list same-level roads whose drawn surfaces overlap for 20 m or more while running parallel and
that are not a fork of one node (TASK-431): tags, layers, what OSM maps, and the stage that makes the overlap (OSM lines with the importer's
widths, imported lines, compiled surfaces). Measured by `bench/parallel-ways.ts`.
**Phase 2, fix.** `fitGuessedWidths` (`src/importers/osm/corridors.ts`): a width nobody mapped gives way to the spacing that is
mapped. Needs the archives and pins of the changed cities (Sindelfingen, Philadelphia, London City, Heathrow, Zurich, Boston) and the gates below.
Lead review 2026-12-05 (third and last attempt): the first fit let a two-way street become one shared lane (Philadelphia's
Commerce Street `s27`/`s34`, Sindelfingen `r:140`/`r:1228`) and made Sindelfingen `n:139` worse. Now a fit keeps every lane
at the narrowest width a tag may give its class (`taggedLaneBounds`, 2.5 m; RAA's 3 m on motorways, trunks and ramps),
the lane count, the direction split and the centre line; where the spacing cannot hold that, the guesses stay as on
main. Sindelfingen, Philadelphia and London City are then as on main; Heathrow (12 service roads), Zurich (4) and
Boston (2) keep a fit. T42.1, T38.4 and the import warning baseline are main's.

**Phase 3, two directions drawn on each other (TASK-492 group J).** Built in `bendForks` (TASK-449): a fork whose one branch is a
direction of a two-way street follows that direction's own line.

In scope: `src/importers/osm/corridors.ts`, `index.ts`, tests, `bench/parallel-ways.ts`, `docs/findings/2026-11-30-parallel/`. Out of scope:
`src/network/continuity.ts` (TASK-431), `lot-junctions.ts` and mouth code (TASK-432), markings, sim, airside; OSM edits and per-id curation.

**Rules and gates:** as TASK-431.
