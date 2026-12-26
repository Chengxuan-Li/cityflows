# TASK-580: Seasons in the tiled view, switched smoothly

Owner request (2026-12-26, Frankfurt A2 round 2): make season switching smooth in the tiled view
(`?city=a2&tiled`).

## Problem

- **The season selector does nothing in the tiled view.** The season is a build-time constant there
  (`SEASON` in `src/tiled/layers/vegetation/look.ts`: winter, D43): the shrubs' colours are baked
  into the tiles, the tufts' colour is fixed, the trees are built bare, the far clumps' colour and
  the coarse levels' ground pictures are fixed.
- **The city mode's switch is abrupt and slow.** A season change there rebuilds every tree
  (render3d/scene.ts), which the tiled view must not copy.

## Change

- **A runtime season** (`src/tiled/season.ts`), driven by the Look settings' season (`foliageSeason`
  of the visual settings at the release's origin: the chosen season, or the date's), crossfading
  over 2 s through shared uniforms. No tile is rebuilt, no tree is rebuilt and no program changes:
  every seasonal material's program key is the same in every season.
- **Trees.** Each tree's instance colour packs its tone in all four seasons (the app's `treeTones`,
  6 bits a channel); the shader blends them. Broadleaves are built leafed in every season, with
  their bare trees beside them (sharing their instances, hidden until needed): in a change to or
  from winter the crowns shrink away tree by tree over the bare branches, or grow back. Conifers
  and palms keep their crowns and take their seasons' tones. The near branched trees and the far
  blobs follow. The trees stay out of the instance pools (shown and hidden by season, they made
  the pools again), and a tile's leafed and bare trees are both drawn in its first frames (the
  shaders fold the ones out of season), so their first draw is not at a change of season.
- **Shrubs.** Their baked winter colour is kept for winter; the other seasons take the app's model
  shrub colours by a hash of where each stands. Winter twigs get a leafy shrub beside them that
  grows in outside winter; the twigs fold away while no shrub is bare (both stay shown, in their
  pools).
- **Flowers.** None in winter. The release was built in winter and carries none, so the page grows
  wildflowers from the tuft cells it already has (the ground cover's density and patches), coloured
  by season. The park flower beds need a rebuild (see the decision note).
- **Grass, fields and the ground,** near, far and coarse: a remap of green by season in the
  ground's, banks', tufts' and coarse pictures' shaders (`CF_SEASON`, a hook in the drawn styles'
  tail). The coarse woods, fitted to the winter clumps, take the clumps' measured ratio over winter.
- **The far clumps** take their mix's mean tone in each season, blended in the shader, their
  broadleaves between their yellower and redder halves.
- **Follow-up (lead, 2026-12-26):** autumn at region scale follows each wood: its stand turned
  yellow, orange or still green, its conifers green (near trees, clumps and coarse woods alike);
  lawns and meadows stay green, fields go ploughed brown or green winter crops; spring is a
  fresher yellow-green than summer's deeper green from far.
- **Crops** round the camera are grown in the current season (built in steps as the camera moves).
- **A hook for the weather**: `seasonUniforms.cfSnow` and `cfWet` (0 by default), read by the same
  shaders.

## Tests

`tests/tiled/T580-season.test.ts`: the blend over time (2 s, eased, a change mid-way starts from
where it is); the tone packing round-trips and the packed shader decode picks each season; the
ground remap leaves summer and non-greens alone and turns greens by season, the coarse woods by
the clumps' ratio; a tile's trees and shrubs show by season (both sets mid-fade and in a tile's
first frame), the trees out of the pools; the program keys and shaders of the seasonal materials
are the same in every season.

Decisions and the rebuild a season-free build would need: `docs/decisions/2026-12-26-tiled-seasons.md`.
