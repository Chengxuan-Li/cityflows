# TASK-722: Frankfurt takes the building colour lookup

Round 6b of the A2 tiled pilot, wave 2 (lead, 2026-12-29). Port of TASK-713
(`task/713-colour-lookup`, 8e30d230; `docs/decisions/2026-12-28-colour-lookup.md`, "Frankfurt's
near 3D tiles") to `claude/a2-round2` (a6855f16, with TASK-712's ref table and facts). Decision
note: `docs/decisions/2026-12-29-colour-lookup-a2.md`. The owner approved the colour index and
palette in the render3d building material (2026-12-28); Frankfurt adopting it in its tiles is in
the approved plan (PLAN-r6b, 3b: "Frankfurt adopts it in the same rebuild as 3a").

## Problem

- **The tiles bake each building's colour into its vertices.** A near 3D tile's `buildings` and
  `detailedBuildings` carry `color` (three Uint8 a vertex). With TASK-713 on main the context build
  gives a colour index a vertex and a palette instead, which Frankfurt's bake and tile format cannot
  carry: `geometry3d.ts` refuses the index's Uint16 array.
- **A picked building is outlined by a second mesh.** TASK-712's facts panel draws the picked
  building's triangles again as a pale overlay; with a palette, writing its entries would do.

## Change

- **Merge** `task/713-colour-lookup` into the branch; `render3d/context.ts` keeps both TASK-712's
  ref runs and TASK-713's owner runs in the stepped build, `scene.ts` both sides' changes.
- **Core, the near 3D format** (`src/tiled/geometry3d.ts`; additive, no version bump): a tile may
  carry a palette, `Tile3dMeta.palette` and the arrays `palette` (Uint8 RGBA an entry, entry 0
  none) and `palette:owners` (each owner's ref, as an index into TASK-712's ref table, its first
  entry and count). Its building meshes then carry `colourIndex` (Uint8 under 256 entries, else
  Uint16; stored as zigzagged steps in byte planes) in place of `color`. The encoder keeps only
  the entries the written meshes use. `decodeTile3d` returns it as
  `palette`; a tile without one reads as before, with its vertex colours. A golden vector pins a
  tile with a palette; the old pins are unchanged.
- **The bake** (`bench/tiles-build-3d.ts`): the near build passes the context build's palette and
  owners (by their outline's ref) to the encoder. The far layer keeps its vertex colours (its own
  builder, far.ts, which TASK-713 does not change; no refs).
- **The view** (`src/tiled/view3d.ts`, small hunks; `src/tiled/tile-palette.ts`, new;
  `render3d/context.ts`'s `buildingMaterial` takes a shared uniform): the near tiles' palettes go
  in one RGBA8 atlas texture the building material reads, each tile's index moved to its place
  there as the tile is made.
- **The highlight** (`src/tiled/building-pick.ts`): the facts panel's building is lightened by
  writing its owner's entries in the atlas (no geometry), restored when the panel closes or
  another building is picked; tiles without a palette keep TASK-712's overlay.

## In scope

- `src/tiled/geometry3d.ts`, `src/tiled/geometry3d.test.ts`, `tests/tiled/golden.ts` (a new case),
  `tests/tiled/T703-golden.test.ts` (its pin)
- `bench/tiles-build-3d.ts`, `src/render3d/context.ts`, `src/render3d/scene.ts` (the merge),
  `src/render3d/building-palette.ts` (TASK-713's, as merged)
- `src/tiled/view3d.ts` (small hunks), `src/tiled/building-pick.ts`, `src/tiled/tile-palette.ts`
  (new)
- `src/tiled/layers/roofs/build.ts` (one line: its tiles keep no colour index),
  `tests/tiled/tiled-3d.test.ts` (the bake's tiles carry the index)
- `tests/tiled/T722-palette.test.ts` (new), tests TASK-712 and TASK-713 added where the merge
  needs them
- `docs/tasks/TASK-722.md`, `docs/decisions/2026-12-29-colour-lookup-a2.md`

## Out of scope

- `src/schema`, `docs/architecture.md`, any other format; the far layer's format and colours.
- The decode worker's new path (TASK-714), the weather look files (TASK-716), the traffic day and
  `src/demand` (TASK-718).
- The full near-3D rebuild (R7).

## Tests

- `src/tiled/geometry3d.test.ts`: a tile with a palette reads back its entries, owners and refs;
  the index takes the colour's place; unused entries are dropped and the index renumbered; a tile
  without one has no `palette`.
- `tests/tiled/T703-golden.test.ts`: the old pins unchanged; `near3dPalette` pinned.
- `tests/tiled/T722-palette.test.ts`: a near tile of Lübeck's old town built by the bake: every
  vertex's colour through the palette equals the colour the base's tile stored (Uint8), the
  triangles are the same; the picker's highlight writes the owner's texels and restores them.
- Light tiers and the TASK-712 and TASK-713 tests; on the trial root, the look against TASK-712's
  root at three poses by day and night, the near bytes per unit, the clicks, cars and the seam.
