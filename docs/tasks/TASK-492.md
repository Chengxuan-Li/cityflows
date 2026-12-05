# TASK-492 — Geometry audit re-run on today's main (report only)

Status: done 2026-12-05 on `task/492-audit-rerun`, from main `898189df` (Claude subagent). Batch 1 of the owner's geometry
sprint ("we concern more about geometry cleanness and reason"). Report only: no `src/`, archive, fixture, schema,
measure or threshold change; `git diff origin/main -- src fixtures` is empty.

## Goal

The worklist for batches 2 to 4 and the bar for the end of the sprint. Measure how many of the 143 visible places of
TASK-402 (2026-11-29) are left after the merges since: TASK-431/432, 436, 437, 438, 440, 449 rule 1, 454 phase 5, 471,
488 and 490. Find any new places, and map what is left to the planned packages.

## Work

1. `bench/geometry-audit.ts --bundled all` on the ten cities at `898189df`, with its run time. Measures and thresholds
   unchanged.
2. Re-shoot every 11-29 visible and known, parked place with `bench/geometry-shots.ts` at one frame in the 11-29 tree and
   today's. Judge each: fixed, still visible, better, worse, or gone.
3. Screen each measure's five largest entries per city, as 402c did, and judge each place. Measure 8 and the `OutsideM`
   totals are not used in York, London City, Heathrow, Philadelphia and Boston.
4. Group what is left by cause, map each group to the sprint's packages and the fixing layer, and propose packages for
   the classes no package takes.
5. A recommended order, with the visible places each step can remove, and a sprint-end bar.

Deliverables: `docs/findings/2026-12-05-geometry-audit/README.md`; before/after pairs, at most ten a city, the rest in
`D:/cityflows-wt/492-audit-shots`; `places.json`, every place with its frame and verdict, for re-runs.

## Result

- **Audit.** The ten-city run took 177.3 s at `898189df`. Against a run at `402448c1` (11-29 archives, today's measures),
  only Boston, Heathrow, Zurich, Freiburg, Philadelphia and Lübeck move. Boston's worst lane outside its block falls from
  119.6 m to 8.4 m, Heathrow's from 71.9 m to 38.6 m.
- **Visible places: 110, from 143.** 37 are fixed, 14 better but still visible, 92 unchanged, none worse. Four places not
  on the 11-29 list are visible; each looked the same on 11-29.
  - By city: Heathrow 25, Freiburg 23, Zurich 12, Boston 8, Philadelphia 8, Sindelfingen 8, London City 8, Munich 7,
    York 7, Lübeck 4.
  - The screen judged 590 places, of which 80 were not on the 11-29 list.
- **Causes.**
  - Planned packages:
    - acute and lobed junctions: 31 (2a, TASK-437);
    - stub inner roads: 2 (2a, TASK-371);
    - fork arms still off the line: 16 (2b, TASK-449);
    - parallel ways: 11 (2b, TASK-439);
    - a crossing after a moved stop line: 1 (3a, TASK-471).
  - In no planned package:
    - two directions of one street on each other: 5;
    - leftover marks: 12;
    - edge lines across lanes: 7;
    - width steps: 6;
    - lane fans: 4;
    - lot roads without a junction: 4;
    - levels and railings: 5;
    - road ends and caps: 5;
    - B43: 1.
  - Batches 3b and 4 are traffic work and remove no visible place.
- **Proposed.**
  - A renderer package for paint over overlapping roads (class 2 and the renderer half of class 6), in 2b.
  - The inner-link marks (the compiler half of class 6) with the 471 leftovers, in 3a.
  - A TASK-440 phase 2, tapers on two-way roads and lane fans (class 7), in 3a.
  - Group J as a TASK-439 phase 3.
  - TASK-432's importer fix revived in 3b.
- **Bar.**
  - Visible places ≤ 30 across the ten cities.
  - ≤ 5 in Freiburg and Munich together (from 30).
  - No new or worse place at a re-run of `places.json`.
  - The lead's 20 needs the three proposed packages and fixes that work at about 90 %. The planned packages alone leave
    at least 49.

## Gates

`git diff origin/main -- src fixtures` empty; `npm run check`; `npm run test:city`.
