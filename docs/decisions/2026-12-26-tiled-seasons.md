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
  broadleaves carry, 1 - winter's weight), `cfSnow`, `cfWet` (S10). Each material is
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
  other colours left: spring fresher and yellower, autumn as summer (a lawn stays green), winter a
  little duller (a winter lawn in the Rhine-Main is still green, and the winter build's lawns are).
  The tiles' greens are season-free (summer's). In Standard the albedo is remapped; in a drawn style
  the tail (`fragmentTail` in style-looks.ts) calls `cfSeasonGround(colour, up, world xz)` where the
  material defines `CF_SEASON` (an additive hook: no city material defines it). On the ground
  layers, the raster ground, the water's banks, the tufts and the coarse levels.
- S8a (follow-up, lead 2026-12-26: autumn turned the whole region one ochre, spring looked like
  summer). The coarse pictures (`CF_SEASON_COARSE`) treat woods and fields apart, the rest as the
  detailed ground:
  - woods are the pictures' dark greens (luminance under 0.21; the grass, gardens and meadows are
    0.27 and over, measured on the pictures as uploaded). They were fitted to the far clumps of the
    winter build (`FOREST_GAIN`), so they take a ratio over winter (`woodRatios`): spring's
    yellower and lighter than summer's deeper green; in autumn each stand's broadleaves turned to
    yellow or orange or still green by `cfStand` (a noise of patches some 500 m across, two
    thirds turned), and its conifers green. The picture does not carry a wood's conifer share:
    OSM's needleleaved woods are drawn a little darker, so the darkest woods count as up to half
    conifers. A build that kept the far clumps' conifer share in the coarse pictures would replace
    that guess;
  - fields (light, warm) green with young crops in spring, field by field (a noise of 180 m), and
    in autumn and winter ploughed earth or green winter crops;
  - the near trees and the far clumps read the same `cfStand`: a stand still green in autumn keeps
    its summer tone at every distance.
- S9. The far clumps' instance colour is now (conifer share, shade, hash); the shader mixes the
  season's tones (the four seasons' by their weights, set each frame), its broadleaves between their
  yellower and redder halves by the hash and its stand, and in autumn a stand still green keeps
  summer's broadleaf tone; its conifer share is the tiles' own.
- S10. The weather's hook: `seasonUniforms.cfSnow.value` (snow cover) and `cfWet.value` (wetness),
  0 to 1, default 0, read by every seasonal shader: snow whitens what faces up (trees' and shrubs'
  vertex colours by their normals; the ground by its normal in Standard, `sw.y` in a drawn style),
  wetness darkens by up to 30 % (ground) or 25 % (vegetation). The weather sets them each frame as
  its own state eases (no fade of their own). The near ground's TASK-524 surface weather
  (`CF_WEATHER`, wet-snow.ts) is separate: whichever the weather uses for the ground, it should not
  turn both on for the same material.
- S11. Crops round the camera are grown in the season faded to (`seasons.season`), in steps as when
  the camera moves; they swap when built rather than fade.

- S12 (lead, 2026-12-26: a page opened at the Taunus edge above Oberursel showed bare ground over a
  block of the woods). The far clumps' tiles (`vegetation-far`) were wanted only as the far 3D tiles
  are, where the near tiles do not cover them; but the near trees are wanted only in the near
  tier's inner part (`NEAR_LAYER_SHARE`, 1.5 times the threshold) and show once their tiles are in.
  Between the two (a far square refined to the near tier but under 1.5 times), nothing drew trees.
  Entering from the city, the near tier's hysteresis left those squares unrefined. The clumps' tiles
  are now wanted over every far square in reach (view3d.ts `clumpKeys`), and give way only where
  the near trees are drawn (their mask). At 0.3 px a metre: 16 clump tiles instead of 11, +0.3 M
  triangles at the Taunus edge, +1.6 M at the Feldberg, +1.9 M over the Stadtwald (where the base
  showed bare ground too).

## What a rebuild would need

The winter build lacks what only another season has: the park flower beds (greenery.ts, none in
winter) and the leafy shapes of the shrubs baked as twigs (two thirds of them; the twin draws them as
one `cluster` shape). A season-free build would keep every bed with its colour index (its palette
picked in the page), and each shrub's leafy shape with a deciduous bit (the page drawing twigs in
winter); the vegetation builders would stop taking `SEASON` and the layers' format would grow by
those two fields. Not done here: no pack is rebuilt.

## Results (1600 x 900, RTX A5000 shared, ANGLE D3D11, the Model style, 2026-12-26)

Frame times (rAF to rAF, ms: median / p95 / max) at rest, then through Autumn, Winter, Spring and
Summer chosen in the Look page 3 s apart; the base (98c283d0, its season fixed: winter) and this
branch back to back, the same poses and the same clicks:

| pose | base rest | base run | new rest (summer) | new run |
| --- | --- | --- | --- | --- |
| Palmengarten, 3 px/m, pitch 60 | 14.2 / 30.6 | 14.2 / 31.3 / 33.4 | 14.7 / 31.9 | 15.0 / 32.3 / 34.5 |
| Taunus edge above Oberursel, 0.3 px/m | 11.2 / 16.1 | 10.9 / 15.6 / 32.2 | 11.0 / 14.9 | 11.8 / 17.8 / 46.6 |
| Region, 0.02 px/m | 16.0 / 32.8 | 15.7 / 32.5 / 36.1 | 16.0 / 33.3 | 16.3 / 32.8 / 41.6 |

No frame over 50 ms in any run (five more at the Palmengarten from summer and from winter: none,
no shader compiled during a change). Starting in winter the new page's rest is the base's (13.7 to
16.6 against 14.3 to 15.1, run to run). Summer draws the leafed crowns: 42 M triangles at the
Palmengarten against winter's 15 M, about 0.5 ms here. After merging TASK-577 (efea9e99): 13.3,
10.6, 14.4 at rest; 14.3 / 32.3 / 34.2, 10.7 / 15.1 / 33.1, 14.3 / 31.3 / 39.5 through the run.
