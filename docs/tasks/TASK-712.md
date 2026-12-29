# TASK-712: What a building is, by a click in Frankfurt's 3D view

Round 6b of the A2 tiled pilot, batch B3 (lead, 2026-12-28; the globe's ask 2). Spec:
`docs/decisions/2026-12-28-shared-basis.md` ("The facts format"), TASK-705 (the format,
`src/tiled/facts.ts`). Decision note: `docs/decisions/2026-12-28-ids-facts.md`. The owner approved
two contract changes for it (2026-12-28): a ref table in the near 3D tile format and a `facts`
release extension.

## Problem

- **A drawn building cannot say what it is.** The near 3D tiles hold merged meshes: a triangle of
  `detailedBuildings` belongs to no object the page can name. The facts format (TASK-705) can say
  a building's values and where each came from, keyed by `ref`, but nothing writes it and nothing
  joins a triangle to a ref.
- **The page has no building picker.** A click on the 3D view picks vehicles only (TASK-710).

## Change

- **Core, the near 3D format** (`src/tiled/geometry3d.ts`; additive, no version bump): a tile may
  carry a table ref -> triangle ranges, per mesh kind (`encodeTile3d`'s `ids`): the refs in
  `meta.ids.refs`, and per mesh `<mesh>:ids`, Uint32 triples (ref index, first triangle, count) in
  triangle order. `decodeTile3d` returns it as `ids` (absent for a tile without one, so old tiles
  read as before) and `refAt` finds a triangle's ref. The decode worker hands it over with the
  meshes. A golden vector pins a tile with a table; the old vectors are unchanged.
- **The bake** (`render3d/context.ts`, `bench/tiles-build-3d.ts`): the context build keeps, per
  mesh, which triangles each building piece drew (a part's ref, else its outline's; an elevator
  shaft its point's), the near build writes the table, and for each z16 tile of the block the facts
  and footprints of the buildings it owns (`factsOf`, the block's own ownership rule), as side
  files of the block's cache entry (`bench/tiles-pool.ts`). The packer's release step joins them as
  the extension `facts` (`facts/<hash>/<x>-<y>.facts.json.gz`, `.footprints.json.gz`, z16 keys,
  and `index.json`).
- **The page** (`src/tiled/extensions.ts`, `src/tiled/building-pick.ts`, `view3d.ts`, `view.ts`,
  `app.tsx`): `facts` registered (fetched on demand, never in an opening bundle). A click (not a
  drag) on the 3D view that finds no vehicle casts a ray at the near tiles' building meshes (their
  files read again and decoded in the workers: the view keeps no arrays), maps the triangle to its
  ref (a guessed roof, roof prop, structure or far building by the footprint under the hit),
  reads the facts of the z16 tile that owns it, outlines the building lightly and shows a
  panel of its values and each value's source (`City.sources`, or the import, with `how`). Esc or
  a click on empty ground closes it. `window.cityflowsTiled.pickBuilding(x, y)` gives
  `{ ref, tile, values, sources }` or null.

## In scope

- `src/tiled/geometry3d.ts`, `src/tiled/geometry3d.test.ts`, `tests/tiled/golden.ts` (a new case
  beside the others), `tests/tiled/T703-golden.test.ts` (its pin), `src/tiled/tile-protocol.ts`
  only if the worker needs it
- `src/render3d/context.ts` (the ranges, not the colours), `bench/tiles-build-3d.ts`,
  `bench/tiles-pool.ts`, `bench/tiles-pack.ts`
- `src/tiled/extensions.ts`, `src/tiled/building-pick.ts` (new), small hunks in `src/tiled/view3d.ts`
  and `src/tiled/view.ts`, `src/tiled/app.tsx`, `src/ui/app.css` (the panel)
- `src/render3d/building-ids.ts` (new), `bench/tiles-units.ts` (`--facts-out` passed on)
- `tests/tiled/T712-table.test.ts`, `T712-ids-facts.test.ts`, `T712-building-pick.test.ts` (new),
  `tests/e2e/T712-building-facts.spec.ts` (new)
- `docs/tasks/TASK-712.md`, `docs/decisions/2026-12-28-ids-facts.md`

## Out of scope

- `src/schema`, the facts format (TASK-705) and its version; the render3d building material and
  colour (TASK-713); the airport sim (TASK-715); vehicle labels and place names (TASK-719).
- The importer's values filled in by rule (listed in the note, not fixed).
- The full near-3D rebuild (R7).

## Tests

- `src/tiled/geometry3d.test.ts`: a tile with a table reads back its ranges, `refAt` finds each
  triangle's ref (and none between ranges), a tile without one has no `ids`.
- `tests/tiled/T703-golden.test.ts`: the old pins unchanged; `near3dIds` pinned.
- `tests/tiled/T712-table.test.ts`: the worker handler decodes the table and hands its runs over;
  the main-thread fallback gives the same.
- `tests/tiled/T712-ids-facts.test.ts`: Lübeck's old town on the global grid, four blocks: the
  facts files check (and their footprints against them), each a z16 tile of its block, and hold
  every ref the block's table names; a ref's triangles lie in its own box and over 95 % of the
  building triangles have a ref; the table adds under 5 % to a tile and changes none of its meshes.
- `tests/tiled/T712-building-pick.test.ts`: the picker on a tile of two boxes: the nearer box, its
  values and their sources (a named source with how and confidence, the import), its highlight;
  nothing in the sky or behind a hill; the ref alone without facts; a guessed roof over the box
  resolved by the footprint under it, and one over no building met but not resolved.
- `tests/e2e/T712-building-facts.spec.ts`: on a tiles root on disk (`CITYFLOWS_TILED_ROOT`; the A2
  tiles are not in the repository, so it is skipped without one): a click on a building shows its
  ref and values with their sources, Escape closes it, a drag picks nothing, a click on the ground
  closes it, a click on a guessed roof opens its building, `pickBuilding` agrees.
- Trial (outside the repository, `a2/r2/712`): units `z11-1073-693` and `z11-1072-694` rebuilt
  near-3D with the table and facts into a root of their own; clicks resolved at 3 poses; bytes
  added; pictures, triangles, load and the car and seam probes against the a2-r6 root.
