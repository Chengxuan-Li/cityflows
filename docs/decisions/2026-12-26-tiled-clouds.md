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
  cumulus (a tenth of the sky, base 1,300 m, 400 m deep) and a low stratus deck over fog (120 to
  350 m, breaks over 15% of the field); stratocumulus breaks over 12%, nimbostratus never. The wind
  aloft is twice the weather's surface wind, from its direction, in simulated time (eased between
  the traffic's snapshots). The Look's "clouds" setting turns the layer and its shadows off.
- D5. **Shadows for cumulus only**, with a gain on the sunlit ground where the weather's light already
  counts the clouds (all presets but clear): the mean of the shadows taken back, at most 2, so the
  mean light is the light model's and sunlit patches are near a clear day's. Under a deck the
  weather's light has no sun to take away. Shadows fade out as the sun nears the horizon.
- D6. **Colours**: the city's `cloudColors`, with the style's warm daylight kept a quarter (the
  plumes keep a fifth) and the shade a cool grey, so a cloud reads white by day; the low sun's
  colour is kept whole, so evening clouds take it. The light is read from the look each time it
  changes; the light model is not touched.
- D7. **For the weather task**: `look.clouds.field` gives the field's texture and uniforms
  (`cloudField`, `cloudDrift`, `cloudRange`), the GLSL `cloudCoverAt(xz, lod)` (0 clear to 1 the
  thickest), the layer and the wind aloft (m/s, x east, z south), so rain and snow can fall under the
  clouds.
- D8. Not done: the Standard look (`&look=standard`) draws no clouds (it has no frame pass); the
  water's reflection does not show them; the camera's controls stop 10° above the horizon, so the
  street sees clouds from about 12° up, not overhead.
