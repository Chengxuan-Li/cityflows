# Frankfurt takes the shared schema basis: the merge's resolutions (TASK-706)

Date: 2026-12-28. Branch `task/706-a2-takes-refs`, from `claude/a2-round2` (`2fcfa04f`), merging
`claude/basis-base` (`94f70173`: main `d64f124f` plus the globe line's TASK-579 and TASK-593). Spec:
`docs/decisions/2026-12-28-shared-basis.md` (branch `task/700-shared-basis`). This branch is not
headed to main as a whole; it is the Frankfurt line on the basis.

## The conflicts

1. **Trees placed by tile** (`src/render/vegetation.ts`). Frankfurt's tile builds (TASK-523's
   close-up placement, `NearPlacement`) placed a tile's features with the random sequence of their
   index in the whole place's list, in list order, so that a tile's placement matched the whole
   place's where they meet. TASK-593 seeds each feature from its own `ref` (`featureSeed`: its ring's
   hash without one) and visits the features in seed order. Kept: the basis's seeds and order; the
   whole place's index (`near.index`) only breaks ties between equal seeds, where the basis used the
   list index. A tile's features are the place's own objects (`focusSource` filters, it does not
   cut), so a feature has the same seed in every tile and in the whole place, and two tiles visit
   the features they share in the same order. Street trees: the tile's roads near it (`roadsNear`)
   as before, sorted by the basis's street seed (the way and its first node). Planted areas: from
   the middle out, then by seed, then by place index. The hedge spacing stays the place's
   (`near.hedgeStep`). A test builds two neighbouring tiles' placements and finds the same trees in
   the 160 m strip along their shared edge, with refs and with the refs stripped.
2. **Buildings' seeds and wall tint** (`render/lighting.ts`, `render3d/context.ts`,
   `render3d/far.ts`). `buildingSeed(ring)` became `buildingSeed(feature)` and `buildingRingHash` is
   gone. `outlineFacts` keeps Frankfurt's commercial-land grid and takes `buildingSeed(feature)`.
   `buildingColour` stays exported (far.ts and the coarse build use it) with the basis's third
   parameter, the outline feature. The far tier seeds a piece as the near walls do
   (`buildingSeed(piece)`, which reads the piece's `ref`, `<ref>#rest/<i>` for a body piece) and
   tints it by its outline (`buildingColour(piece, palette, feature)`). No caller in `src/tiled`
   used either function.
3. **Greenery** (`render3d/greenery.ts`): the basis's per-area `sequence(childSeed(featureSeed(f),
   'greenery'))` inside Frankfurt's `greenerySteps` (whose `yield` before each area was there
   already).
4. **Ground cover** (`render3d/ground-cover.ts`). Frankfurt exported its sine `hash2` for the tiled
   tufts (`tiled/layers/vegetation/tufts.ts`: the bake's masks and the view's tufts). It is now the
   basis's `latticeUnit`, still exported, so the bake and the view change together. The switch
   showed a defect the sine had hidden: `latticeUnit` hashes a float's bits, and the lattice's
   corners were reached by a running sum (`gx += step`) in the app and by a product (`k * step`) in
   the tiled view, a rounding apart: the masks found 38 tufts of thousands. The lattice points are
   now hashed by their cells' indices (`latticePoint(k, m, step)`), in the app's three grids and in
   the tiles. The same defect moved every crop plant when the crops were grown round a moved target
   (`render3d/crops.ts`, 0 of 11,215 kept their place); a row's plants are now placed by a product of
   their index. Both are fixes to the basis itself, to be taken to main.
5. **Scene and Look panel** (`render3d/scene.ts`, `ui/visual-quality.tsx`): conflicts from main's
   later commits (the GPU hint, labels during drags, `gpuName`), all already on Frankfurt's side;
   Frankfurt's side kept.
6. **Two TASK-579s**: `docs/tasks/TASK-579.md` is the basis's (sources beyond OSM); Frankfurt's FRA
   aircraft note moves to `docs/tasks/TASK-579-fra-aircraft.md`. The decision notes keep their names.
7. **The airports' fixtures** (heathrow, zurich-airport): both lines rebuilt them (refs; the
   nose-in and MARS stand rules). Rebuilt once on the merge with `bench/bundled-cities.ts`; with the
   refs stripped each equals Frankfurt's, and its refs equal the basis's, in order. Heathrow
   `af9999b5…` (Frankfurt `e9e1726a…`, basis `21795537…`), Zurich `7f057638…` (Frankfurt
   `5fa98557…`, basis `797f78ec…`).

## The sine hashes T593-hash finds

- **Clumps** (`tiled/layers/clumps`): the bake already drew its jitter with `mix32`. The view's
  shade and tone of a clump are `latticeUnit` of where it stands; the clumps test picks its
  conifers the same way. A clump belongs to one tile, so no seam depends on it.
- **The season mirror** (`tiled/season.ts` `standNoise`): a JS copy of the GLSL `cfStandHash`
  noise, for the tests, which must equal its shader. TASK-593 left every GLSL noise on sine
  (changing one changes the look on the GPU: here which woods turn in autumn and how). It keeps the
  shader's hash, and T593-hash lets a line through that is marked `// GLSL mirror: <function>` when
  that GLSL function stands in the same file. Moving the shader and its mirror to an integer hash is
  a look change, for later with the other GLSL noises.

## Consequences

- Every seeded verdict in Frankfurt's bake changes (the spec's list), with or without refs in the
  unit projects; the tuft and crop patterns change as above.
- **This page cannot draw the live packs' `vegetation-lite` tiles, nor the live page new ones.** The
  view regrows each grove from its cell with `groveDensity`, whose value noise now hashes with
  `latticeUnit`: against a tile baked with the sine hash the regrown grove's shrubs no longer match
  the tile's flags and the view throws (`L:vegetation-lite:<tile>: TypeError ... 'pos'`, the
  tile's trees missing). The tuft tiles and clumps also follow the new hashes in the view. So the
  page from this branch and a release rebuilt with it go live together, under a root of their own
  (the rebuild plan), never one without the other.
- The trial of one unit and the plan for the whole rebuild are outside the repository (TASK-706's
  output folder).
