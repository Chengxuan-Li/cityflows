# TASK-436 — Paint of overlapping arms and leftover marks

Status: built 2026-11-30 (Claude subagent), branch `task/436-paint`; check and light e2e pass, not merged. Findings: `docs/findings/2026-11-30-paint/README.md`.

**Finding (TASK-402, classes 2 and 6).** At forks and merges both arms are drawn at full width over each other, and each draws its edge
lines across the other's lanes (Philadelphia `n:10`, `n:746`, `n:1166`; Boston `n:4224`; York `r:1187`/`r:221`). Median bars, stop lines,
arrows, keep-clear boxes and crossings stand in lanes they do not belong to; keep-clear boxes are straight quads on bends (Munich `r:589`).

**Phase A, diagnosis.** What draws each, with counts in the ten cities (`bench/paint-overlap.ts`), and the smallest paint rule.
**Phase B, rules.** Those that are general, small and clearly right:

1. An edge line is not drawn inside the lanes of another arm of its fork or merge (`forkLanes`).
2. The side-by-side strip (B55) is not drawn in the lanes of two one-way arms of a fork or merge (`sideBySideEdges`).
3. A keep-clear box follows its lane's bends (`keepClearMarkings`).

In scope: `src/render/marking-geometry.ts`, `road-paint.ts`, `side-by-side.ts`, tests, `bench/paint-overlap.ts`,
`docs/findings/2026-11-30-paint/`. Out of scope: `src/network`, `src/sim`, importer, archives, simulation pins, traffic tiers.

**Gates:** no line that bounds a road's own traffic goes, no paint changes where no arms overlap (line lengths before and after per kind and
city, the list of changed roads); tests that fail without the rules; `npm run check`; the render city tests changed, if any.
