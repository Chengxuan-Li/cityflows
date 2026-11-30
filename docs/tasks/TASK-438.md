# TASK-438 — Geometry audit: see what TASK-402 found it misses

Status: lead brief 2026-11-30. Bench only: no `src/`, archive, pin or e2e change.

## Goal

TASK-402 found two blind spots (`docs/findings/2026-11-29-geometry-audit/README.md`, "What the audit does and does not
see"): measure 8 and the `lineOutsideM`/`markingOutsideM` totals draw the German theme in every city, and measure 1
misses lanes that leave their road in a transition zone. Make the audit read both.

## Work

1. With `--bundled` only, draw measure 8 and the two `OutsideM` totals in the city's own marking theme and source
   (`markingThemes[cityMarkingTheme(city)]`, the city as `source`), as the app does. Measure 8 then takes the lines of
   role `lane` and `centre` (the theme's own widths cannot tell them from edge lines in the US and UK themes). The
   default five-city run prints the same bytes as before.
2. Measure 13, `--bundled` only, apart from `auditGeometry` and `totals`: per road, the longest lane less its
   centreline, and the largest distance a drawn lane centre runs outside its road's own block (TASK-431's
   `bench/fork-lanes.ts` counting method); counts of roads over 2 m and over 3 m of each, and the worst five.
3. Existing measures, thresholds and named cases stay as they are.

## Gates

Default run diff against `origin/main` empty (run times aside); tests with planted defects for both; the ten cities run
and tabled in `docs/findings/2026-11-30-audit-measures/README.md`; `npm run check`.
