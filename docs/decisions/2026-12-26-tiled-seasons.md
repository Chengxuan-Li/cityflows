# The tiled view's seasons at run time (TASK-580, 2026-12-26)

The tiled region was built in one season (D43 of `2026-12-20-tiled-region.md`: winter, bare
broadleaves; `SEASON` in `src/tiled/layers/vegetation/look.ts`). The Look settings' season now draws
instead, faded over 2 s, with no tile rebuilt, no tree rebuilt and no program compiled for it.
`SEASON` stays the season the tiles were built in.

## Decisions

- S1. The season is the Look settings' `foliageSeason` at the release's origin (8.68 E 50.11 N for
  Frankfurt): the chosen one, or the date's by the place's phenology (`foliageSeason` in
  `render/lighting.ts`). The page's first settings apply at once; a change fades over `FADE_MS`
  (2 s, smoothstep), from the weights it stands at (a change mid-fade does not jump). The state is
  `seasons` in `src/tiled/season.ts`; `look.ts` calls `seasons.setVisual` with the settings and
  `seasons.tick` each frame (two lines).
- S2. Every seasonal shader reads shared uniforms (`seasonUniforms`): `cfSeasonW` (the four
  seasons' weights), `cfLeafW` (the same among spring, summer and autumn), `cfLeaf` (the leaves the
  broadleaves carry, 1 - winter's weight), `cfWoods` (S8), `cfSnow`, `cfWet` (S10). Each material is
  patched once by `onBeforeCompile` and its program key extended by a constant (`-cf-season-<kind>`),
  so its program is the same in every season (tested).
- S3. Trees (format of the page's instance colours, not of the tiles): a tree's instance colour
  packs its tone in all four seasons, from the app's `treeTones` with the season set: each channel
  holds that channel's four sRGB values at 6 bits (spring in the top bits), 24 bits, exact in a
  float32 (`packTones`; the shader's `cfChannels`). Kit trees, puffy twins, branched trees and far
  blobs unpack it: a deciduous kit's leafed meshes by `cfLeafW`, evergreens and blobs by
  `cfSeasonW`, bare trees as winter.
- S4. Broadleaves are built leafed in every season (`buildVegetation`'s `bareTwins`), each
  deciduous kit's bare trees beside it as `bare-<kit>` sharing its instance matrices and colours, and
  `crownTwins(…, seasonal)` adds a bare branched tree beside the leafed one near the camera;
  `CrownTwins.setLeaves(leafed, bare)` says which show. While the leaves go, each leafed crown
  shrinks to its middle in the vertex shader (its grey vertices: the crown; bark-coloured ones: the
  trunk), each tree a little before or after the next by a hash of where it stands. Outside a fade
  only one set is drawn, so a summer view costs what a summer build would (the puffy crowns:
  42 M triangles at the Palmengarten against winter's 15 M) and a winter view what the base does.
- S5. The trees stay out of the instance pools (`userData.unpooled`, instance-pool.ts): each tree
  mesh has a material of its own, so each was a pool of one, and showing or hiding them by season
  made the pools again (a frame of 130 ms). A tile's leafed and bare trees are both drawn in its
  first two frames near the camera (the shaders fold the ones out of season away), because ANGLE's
  Direct3D 11 back end makes a program's executable for the vertex layout at its first draw, not at
  its compile: without it the first change to or from winter waited 130 to 340 ms.
- S6. Shrubs: the baked colour is the build season's (winter's evergreens and twigs). A leafy
  shrub takes the model city's shrub colours (`modelShrub`, a table of 16 a season) by a hash of
  where it stands, its baked colour in winter. Winter's twigs get a leafy shrub beside them (the
  `cluster` shape, on their instances) that grows from the ground with the leaves; the twigs fold
  away while no shrub is bare. Both stay shown (they are pooled across tiles; their shaders fold
  them), so the pools do not change with the season.
- S7. Flowers: the release carries none (built in winter). The page grows wildflowers from the tuft
  cells it already holds (`bloomMesh`, tufts.ts): the ground cover's patches (its noise over 0.62, a
  tenth of a lawn's points, a third of a meadow's), one flower to a cell kept, as many to the square
  metre as the ground cover's four to a point; each patch's colour of the season (`wildflowers`), all
  in spring and summer, half in autumn, none in winter (folded in the shader). A build's own flowers
  (none in winter's) show only while flowers bloom.
- S8. Grass, fields and the ground, near to coarse (`seasonalGround`): greens remapped by season,
  other colours left: spring fresher and yellower, autumn a little toward olive, winter a little
  duller (a winter lawn in the Rhine-Main is still green, and the winter build's lawns are). The
  tiles' greens are season-free (summer's). In Standard the albedo is remapped; in a drawn style the
  tail (`fragmentTail` in style-looks.ts) calls `cfSeasonGround` on the style's colour where the
  material defines `CF_SEASON` (an additive hook: no city material defines it). On the ground
  layers, the raster ground, the water's banks, the tufts and the coarse levels. The coarse levels'
  woods were fitted to the far clumps of the winter build (`FOREST_GAIN`), so they take the clumps'
  measured ratio over winter instead (`woodRatios`, `CF_SEASON_WOODS`: green with little blue).
- S9. The far clumps' instance colour is now (conifer share, shade, hash); the shader mixes the
  season's tones (the four seasons' by their weights, set each frame), its broadleaves between their
  yellower and redder halves by the hash, so an autumn wood is not one orange.
- S10. The weather's hook: `seasonUniforms.cfSnow.value` (snow cover) and `cfWet.value` (wetness),
  0 to 1, default 0, read by every seasonal shader: snow whitens what faces up (trees' and shrubs'
  vertex colours by their normals; the ground by its normal in Standard, `sw.y` in a drawn style),
  wetness darkens by up to 30 % (ground) or 25 % (vegetation). The weather sets them each frame as
  its own state eases (no fade of their own). The near ground's TASK-524 surface weather
  (`CF_WEATHER`, wet-snow.ts) is separate: whichever the weather uses for the ground, it should not
  turn both on for the same material.
- S11. Crops round the camera are grown in the season faded to (`seasons.season`), in steps as when
  the camera moves; they swap when built rather than fade.

## What a rebuild would need

The winter build lacks what only another season has: the park flower beds (greenery.ts, none in
winter) and the leafy shapes of the shrubs baked as twigs (two thirds of them; the twin draws them as
one `cluster` shape). A season-free build would keep every bed with its colour index (its palette
picked in the page), and each shrub's leafy shape with a deciduous bit (the page drawing twigs in
winter); the vegetation builders would stop taking `SEASON` and the layers' format would grow by
those two fields. Not done here: no pack is rebuilt.

## Results (1600 x 900, RTX A5000 shared, ANGLE D3D11, the Model style)

See TASK-580's report: frame times through Summer, Autumn, Winter, Spring and back at the
Palmengarten (3 px/m), the Taunus edge above Oberursel (0.3 px/m) and the region (0.02 px/m), old
and new back to back.
