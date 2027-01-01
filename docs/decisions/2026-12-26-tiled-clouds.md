# Tiled view: clouds and their shadows (TASK-582)

Decisions taken alone (owner away, the standing plan's rule: the safer, reversible option, recorded).

- D1. **One march after the drawn scene, not the city's layer.** The city's `Clouds` draws its
  composite inside the scene and marches without the scene's depth, 30 km at most, at one level of
  detail. The tiled clouds march after the scene from the frame's depth (as the plumes), so the
  march stops at the ground and behind buildings, and the frame pass composites them with its own
  height fog at their distance: they meet the haze and the sky as the ground does, from the street
  to 200 km out. The near volumetric march (the city's body, billows and light) and the cheaper far
  layer are one shader that cross-fades by distance (5 to 8 km), rather than two passes, so there is
  no seam to hide; the far part costs a few long steps a ray. The whole march is skipped when no
  ray of the view can meet the layer (a camera under it looking below the horizon).
- D2. **The field is baked once on the GPU** (2048², half float, 100 m a texel, mipmapped, about
  11 MB) from integer-hashed gradient noise that a TypeScript twin reproduces, read twice (as it is,
  and turned and stretched as an envelope) so it does not repeat within the camera's reach. The
  TypeScript twin gives the thresholds for each cover (the quantiles of 4,096 samples) and the tests.
- D3. **Contract additions** (additive, off unless set): `StylePass.cloudShade` (GLSL defining
  `cfCloudShade(world)` and its uniforms; every lit drawn-style variant then multiplies its sunlight
  `shade` by it, program key suffix `-cs`), `StylePass.skyClouds` (a march hook like `plumes`; the
  frame pass's program gets `CF_SKY_CLOUDS`), `Part.cloudShade` (style-looks.ts), and
  render3d/clouds.ts `cloudBodyGlsl` (the body's GLSL as an exported string; the city's march text
  is unchanged). Neither hook is set in the city mode, whose shaders compile as before.
- D4. **Layers by weather** (`tiledLayer`): weather.ts's layers, plus a clear day's fair-weather
  cumulus (a tenth of the sky, base 1,300 m, 400 m deep) and a low stratus deck over fog (100 to
  400 m, breaks over 15% of the field); stratocumulus breaks over 12%, nimbostratus never. The wind
  aloft is twice the weather's surface wind, from its direction, in simulated time (eased between
  the traffic's snapshots). The Look's "clouds" setting turns the layer and its shadows off.
- D5. **Shadows for cumulus only**, with a gain on the sunlit ground where the weather's light already
  counts the clouds (all presets but clear): the mean of the shadows taken back, at most 2, so the
  mean light is the light model's and sunlit patches are near a clear day's. Under a deck the
  weather's light has no sun to take away. Shadows fade out as the sun nears the horizon.
- D6. **Colours**: the city's `cloudColors`, with the style's warm daylight kept a quarter (the
  plumes keep a fifth) and the shade a cool grey, so a cloud reads white by day; the low sun's
  colour is kept whole, so evening clouds take it. The light is read from the look each time it
  changes; the light model is not touched. In the model city's high dynamic range (a filmic curve)
  the clouds take its weights (sun 2.8 over 1.12), and their sunlight is 1.3 times the city's, so a
  cloud's top is brighter than any roof. At night (`nightDepth`) the sun's place is the moon's:
  the clouds take it in the model city's cool blue at six times the physical level (the model's
  night is lit far above the physical; at the physical level a cloud was a dark hole over the
  moonlit land), and the city's glow lights the bases with a tenth of the city march's floor, so a
  top seen from above is not sodium-brown.
- D9. **What the camera sees through** (`viewClearing`): in the layer the clouds clear within 1.2
  times the distance to the subject (400 m to 15 km; the city's 0.8 left a tiled camera in a deck
  seeing only white), shrinking by three times the camera's height over or under the layer, so the
  cumulus under a camera above them stay. Seen from above, a deck's opacity falls to a veil 4 km over
  its top (nimbostratus 0.3, a deck with breaks 0.55, the fog's deck 0: the haze is the fog seen from
  there): a rainy region view shows the land under a
  white veil rather than a white sheet. Not physical; the honest alternative hides the region.
- D10. **The march's details**: the far steps refine (back a step, then fifths) where they meet
  cloud, so an edge is not dithered over a kilometre; the field is read as a cubic B-spline where
  its texels span pixels; the composite takes the filtered march where it all lies in front of
  the pixel's surface and the plumes' depth-tested taps only where it does not (a building's edge):
  depth-testing every pixel drew the region's cumulus in blocks along the screen's axes.
- D7. **For the weather task**: `look.clouds.field` gives the field's texture and uniforms
  (`cloudField`, `cloudDrift`, `cloudRange`), the GLSL `cloudCoverAt(xz, lod)` (0 clear to 1 the
  thickest), the layer and the wind aloft (m/s, x east, z south), so rain and snow can fall under the
  clouds.
- D8. Not done: the Standard look (`&look=standard`) draws no clouds (it has no frame pass); the
  water's reflection does not show them; the camera's controls stop 10° above the horizon, so the
  street sees clouds from about 12° up, not overhead.

## Follow-up (lead's review, 2026-12-26)

- D11. **Cumulus shape** (`cumulusAt`, the tiled march only; the city's `bodyAt` is unchanged): a
  flat base at the layer's condensation level (it ramps over its lowest 7%), a top that rises with
  the field's depth and breaks into turrets by the shape noise, an outline the shape noise splits
  into clusters of clouds of many sizes. Up close the billows bulge the top and sides (cauliflower)
  and the value noise frays the base into wisps. Far off (5 to 24 km) the base and top soften, so
  long steps do not band. A cumulus shades itself more (a third more extinction toward the sun, less
  of the light scattered many times, less sky light under its top): grey undersides, bright tops.
- D12. **Cloud streets**: the field's envelope is stretched five times along the wind and 1.8 times
  across it, for the presets' prevailing wind (250 degrees in every preset), so cumulus gather in
  rows along the wind. Its weight is 0.45 (was 0.35).
- D13. **Decks**: a deck's top shades in relief (its troughs see 0.7 of the sky, its crests 1.08),
  takes a blue-grey tint, and seen from above keeps its opacity on its crests while its troughs
  thin to the veil, so an overcast or rainy region shows a lumpy top over the land rather than a
  flat sheet. In a deck's breaks the sun comes back (`deckBreakGain`: half a clear day's direct
  light, at most 15 times the light model's), so the ground there is sunlit and the rest lies in
  the deck's shadow; an unbroken deck leaves the light model as it is.
- D14. **Looking up from the street**: the camera may tip to 88 degrees from the vertical within
  150 m of its target (80 as before from 600 m out, eased between; `polarLimit` in view3d.ts), so
  a street view sees about 20 degrees above the horizon. The orbit stays round a target on the
  ground, so it cannot look straight up.

## The city's cloud layers in the tiled view (TASK-744, 2027-01-01)

The city's clouds gained layers aloft, winds by height, cells that grow and decay, a procedural
field that does not repeat, and cumulus that tower (docs/findings/2026-12-10-clouds, rounds 4
and 5). The tiled view takes them as follows.

- D15. **The field stays baked, four fields in its four channels** (2048², half float, RGBA, about
  43 MB with its mips; 11 MB before). The city's new field is procedural and has no period, so it
  cannot fill a repeating texture, and its weather map round the camera (512², 78 m to 630 m a
  texel out to 60 km) is too coarse for the tiled view's reach (200 km, three times the subject's
  distance). The tiled field already does not repeat within that reach (D2), so it is kept, and
  each channel is an independent field with its own seeds (channel 0 is D2's).
- D16. **Cells grow and decay** by mixing the four fields with weights that turn over the genus's
  lifetime (render3d `genera`): two pairs, each turned through its plane, the second 1.37 times as
  fast, so the mix never comes back, at unit length, so its spread and the layer's thresholds hold
  (the thresholds are quantiles over eight moments; every layer covers its oktas within half an
  okta at any moment). A minute later the field is nearly the same; a lifetime later unrelated.
  The envelope turns through channels 0 and 1 three times slower; the tallness, through 2 and 3.
- D17. **Layers aloft**: the weather's `aloft` (altocumulus, cirrus), each reading the field turned
  by its own angle and at its genus's cells, drifting with the city's `layerDrift` (the wind at its
  middle, stronger and veered with height; the low layer too, instead of twice the surface wind),
  marched after the low layer or before it as the ray meets them, each shading those below from
  the sun (the city's `shadeAbove`) and taking its own veil. Their march is the city's: altocumulus
  heaped at a grain of 0.3 (its body, billows and three light samples), cirrus its filaments
  (`cloudFibresGlsl`, exported from render3d/clouds.ts for this). None over the clear day's
  cumulus or the fog's deck. The opacity over a weather switch (TASK-581) now multiplies the whole
  march, the deck's crests included.
- D18. **Towers**: the low layer's tallness is read from the envelope's texel (cells 6 to 16 km,
  along the wind, so towers gather in its streets), over the city's quantiles (45% stay humilis,
  the 97% quantile reaches the top, to the 1.5th power). A cumulus column fills the share of the
  layer a humilis reaches (700 m, D11's layer) at the least tallness and the whole layer at the
  most, its top rising to the field's depth with steep sides and a narrowing head; the clear day's
  400 m layer has no towers and looks as before. The updraft lifts the shape noise (1.5 m/s in
  cumulus), a fourth light sample (800 m) lets a tower shade its neighbours, and the sky's light
  under a tall column is dimmer, so its base is dark. A deck's top rises with the tallness (the
  city's `deckTop`). A tower's shadow reaches on from its foot's (a second reading of the field
  where the sun's ray crosses its middle).
- D19. Not done: the shadows, the rain and snow and the puddles' mirror read the low layer only
  (the layers aloft cast no shadow on the ground: the weather's light already counts them); the
  composite colours every layer alike (in an overcast the altocumulus takes the deck's blue-grey).
  A camera inside the low layer (now 1 to 3.5 km on a partly cloudy day) sees the far horizon
  through it in long far steps, as before: a band of broken streaks near the horizon, over more
  of the view than with the 700 m layer; reading the cover as coarse as a third of a far step did
  not remove it.
