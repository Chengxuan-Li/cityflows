# TASK-707: the full Frankfurt A2 rebuild on the shared basis (release root a2-r6)

Round 6, batch B2 part 2 of the A2 tiled pilot (lead, 2026-12-28). Plan:
`a2/r2/706/rebuild-plan.md` (outside the repository, from TASK-706's one-unit trial). Code base:
`task/706-a2-takes-refs` (36ecedfd).

## Problem

- The merged code (TASK-706) seeds every generator from refs through `mix32` streams, so every
  unit's tiles change, and the merged page cannot draw the live packs' `vegetation-lite` tiles. The
  release and the page must be rebuilt and go live together, under a new root prefix.
- The 55 unit projects were imported without refs, and five of them were changed after their
  import (four with invalid connectors dropped, FRA's stand codes re-derived): a plain re-import
  would lose those changes.

## Change

- `bench/a2-graft-refs.ts`: walks a unit's re-imported project (with refs) and its current project
  together and writes a copy of the current one with each object's `ref` taken from the re-import
  where both are equal with `ref` stripped; any other difference is reported (and stops that unit,
  or is kept as the current project's where it is FRA's re-derived airport data, which carries no
  refs).
- `bench/tiles-units.ts --layers`: the layers' step takes a layer list (so the optional
  `vegetation-lite` is built with the rest and the unit packed once).
- The rebuild itself, outside the repository: import with refs, graft, the units' tiles and packs,
  the release with the joins (coarse levels, far roofs, vegetation-far, place names, opening
  bundles), the reused traffic day, trains and airport day, and the page built for
  `tiles/a2-r6/`.

## Tests

- The graft's report per unit: roads, nodes and road heights identical to the current projects
  (the reused traffic day addresses roads by id).
- The new root served with the new page: no page errors, the same cars at 07:50, 17:30 and 00:10
  as live, the FRA seam clean, trains running, tiles settle; pictures beside live.
- `npm run check` on the branch.
