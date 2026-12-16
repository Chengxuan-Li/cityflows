# TASK-554 — A storey of wall under every roof

Status: built 2026-12-16 on `task/554-min-floor` from `main` at `e596b247` (Claude subagent for the lead).

**Goal.** Owner request 2026-12-16: "also apply min height for buildings / min 1 floor", with a screenshot of
Model city bungalows whose roofs sat on the ground. Every building with walls has at least one storey of wall
under its roof, in every style.

## In scope

- `src/render3d/roofs.ts`: the heights a piece is built to (`roofPlan`, `buildingHeights`, `tagTopM`, `storeyM`).
- `src/render3d/context.ts`: the block, walls and roof source to those heights; a facade with `building:levels=0`
  has one storey.
- The other readers of a building's height, so they agree with the walls: `labels.ts` (occluders),
  `footbridges.ts` (building tops), `guessed-roofs.ts`, `rooftops.ts`, `roof-finish.ts`, `dev/specimen/labels.ts`.
- `tests/render/V554-min-floor.test.ts` (new); `tests/render/V109-roofs.test.ts` (the levels case).

## Out of scope

- The importer and `src/schema`: heights stay as mapped; only the 3D view reads them.
- Guessed roofs on a mapped `height` (they sit on it, as before); elevator shafts and terminal glazing.

## Findings

1. **Cause.** `buildRoof` took the building's total as `height`, else `building:levels` × 3 m, else 10 m, and put
   the roof inside it: `roof = min(total - min_height, roof:height or roof:levels × 3 or its natural pitch)`, the
   walls the rest. With `building:levels=1` and `roof:levels=1` the total was 3 m, the roof 3 m and the walls none;
   `levels=2` with `roof:levels=2` the same. OSM counts `building:levels` without the roof's levels, so the roof
   belongs on them; and a `roof:height` larger than a low `height` left no wall either.
2. **Counts** (bundled projects, pieces with walls; wall under 3 m above min_height, before → after): Freiburg 78 →
   0 (roof:levels 61, other pitch 9, roof:height 3, low height 3, levels 0 2), Lübeck 296 → 0 (low height 144,
   roof:levels 82, roof:height 68, other 2), York 28 → 0, Zurich 21 → 0, Munich 7 → 0, Philadelphia 5 → 0, Boston
   3 → 0, Heathrow 1 → 0, London City 1 → 0, Sindelfingen 0. Tops that change: Freiburg 829, Lübeck 549, Munich
   217, London City 72, Zurich 56, York 50, Philadelphia 18, Boston 5, Heathrow 2; 1,604 of them are pitched roofs
   on levels now set on the levels' walls. 20 pitched roofs under a low `height` (Lübeck) become flat.

## The rule

- `height` mapped (or neither tag: 10 m): the building's top; the roof fits under it, leaving the walls a storey
  (3 m) above `min_height`; a roof with nothing left is a flat top. A height under a storey is raised to one.
- `building:levels` alone: the walls are the levels' storeys (at least one above `min_height`), the roof
  (`roof:height`, `roof:levels` × 3 m or its natural pitch) on them.
- Canopies (`building=roof`), carports and `canopy`: unchanged, no storey asked. Parts keep their `min_height`
  base. Every style (the walls and roofs are shared); no city data, hash or schema change.

## Acceptance

1. Levels 1 and roof levels 1: 3 m of wall, the roof's eaves at 3 m, its ridge at 6 m.
2. `height` 6 with `roof:height` 5: the top stays 6 m, the walls 3 m. `height` 2: a 3 m storey, flat.
3. Canopies and carports keep their heights; a part on `min_height` 6 m keeps its base and has a storey of wall.
4. Walls, roof, block, label occluders, guessed roofs and flat-roof kits read the same tops.
5. `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light` green.
