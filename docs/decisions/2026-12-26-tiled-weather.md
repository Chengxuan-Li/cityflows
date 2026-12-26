# The tiled view's weather: rain, snow, wet and snowy surfaces, fog (TASK-581, 2026-12-26)

Round 2 of the Frankfurt A2 tiled view. Decisions taken alone (owner away; the safer, reversible
option, recorded). The state is `src/tiled/weather.ts`; `look.ts` creates it and calls it in a few
lines.

## Decisions

- W1. **Rain and snow round the camera are the city's** (render3d/precipitation.ts `Precipitation`),
  one instance a kind, its vertex shader patched to fade a particle where the clouds' field
  (`look.clouds.field`, TASK-582's `cloudCoverAt`) is under 0.12 to 0.4 of its cover while a layer is
  drawn. More and lighter rain than the city's (20,000 streaks at 0.6 opacity, 0.8 of the sky's
  horizon; the city's 12,000 at 0.45 and a half hardly showed over the tiled view's grey rainy
  light); the snow as the city's. Their colour follows the light drawn, with a sixth of the street
  lamps' colour at their level after dark. A switch grows or shrinks each kind's particle count over
  the light's ease (the particles are seeded by their instance number, so a count is a density).
- W2. **From high up, shafts instead of particles** (`nearFall`): the particles fade out from 1.5 to
  3 times the cloud base over the subject's ground, and camera-facing curtains fade in: one a 3 km
  cell of a 33-cell grid round the camera, from under the ground to the cloud base, where the field
  covers, about half the cells at their own strength, streaked for rain and a soft veil for snow (0.25 and
  0.22 opacity), faded within 1.5 to 5 km of the camera and
  beyond 55 to 80 km. One instanced draw. Under a deck seen from above (the region view) the deck's
  veil hides most of them; they show from the side and below the deck.
- W3. **Surfaces on the day clock** (`stepCover`, `coverTimes`): rain wets paving fully in 8
  minutes of the clock and it dries in an hour; snow covers in 90 minutes and melts in 6 hours (2
  under rain). A page that opens in rain or snow shows them settled; a clock set back moves nothing;
  a clock set forward lays what that time would have (at most 12 hours), shown over a 0.3 s lag of
  wall time. Paused, nothing builds up. The amounts drive the seasons' `cfSnow` and `cfWet` (the
  ground, vegetation, banks, tufts and coarse levels, TASK-580 S10) and the hook below; the Look's
  "Wet and snowy surfaces" switch sets both to 0. The city mode's TASK-524 surface weather
  (`CF_WEATHER`) is not turned on in the tiled view.
- W4. **Contract addition `StylePass.surfaceCover`** (style-pass.ts, additive, null in the city
  mode): GLSL, uniforms and each element's code (`Part.surfaceCover` in style-looks.ts, run on
  `base` after the season and before the style's light, and on `col` after the glow), program key
  suffix `-cw`. Set before any variant is made, so every lit variant of an element that takes it
  compiles it once: a weather change sets two uniforms (`cfxSnow`, `cfxWet`). Elements: roads,
  airside and markings cleared of snow (wet and dark, a little grey slush); walks and decks half
  cleared; roofs (near, far, the far roofs) holding snow from about 50° of pitch down; the plain,
  the coarse boxes (`other`), rail, props and the remaining ground snowed where they face up; water,
  vehicles, trees and aircraft none; a material defining `CF_SEASON` none (the seasons' ground draws
  the same snow). Snow lies patchy as it begins (4 m and 40 m noise giving way to its mean where a
  pixel spans it) and whole by two thirds of its amount; at night it takes the city's sodium glow
  rather than the moon's blue. Wet paving darkens (roads to 0.42 of their albedo, walks 0.5, roofs
  0.6), shows the style's sky at a grazing view (Schlick, at most 0.3) and the sun's glint, both
  fading as a pixel spans 0.5 to 6 m.
- W4b. **Snow on the seasons' ground keeps some of what lies under it** (season.ts `groundGlsl` and
  its twin `seasonGround`, the one change to TASK-580's code): open water (blue over red and green)
  takes none, built land's grey (low chroma) keeps 0.3 of its colour, and the coarse levels' woods
  half. At full snow the coarse levels were one white from the region (the rivers and woods gone);
  from the air a snowy landscape shows its rivers dark, its woods grey and its fields white. The far
  clumps' tones lerp 0.45 of the way to a shaded snow (clumps/view.ts, set each frame, no program
  change).
- W5. **Contract addition `StylePass.fogNear`** (additive, null in the city mode): where the height
  fog starts, m from the eye. The tiled view sets 0: the fog no longer starts at the subject's
  distance, which drew a dome where it began (seen from far in fog and snow). With a clear sky the
  change is under 2 % of the haze anywhere (8 km visibility).
- W6. **The fog's scale height by weather** (`fogHeightOf`): fog 120 m, snow 220 m, rain 350 m,
  else the viewer's (600 m by default), each times the viewer's own height over 600 m. A radiation
  fog lies over the plain and the valleys: from the region the Taunus and the towers stand out of it
  and the clouds' low stratus deck over fog (TASK-582) lies on it; at the street it closes in at a
  few hundred metres.
- W7. **The air eased** (`createAirEase`, over light-ease.ts `EASE_MS`, smoothstep, from where it
  stands): the sky's CIE pattern and blue, the visibility and the fog's height (in their logarithms),
  the cover. Set on the frame pass's fog every frame, and the sky while it eases. The light itself
  already eased (TASK-577).
- W8. **The cloud layer over a switch** (`cloudFade`): the old layer fades out over the first half
  of the ease and the new one in over the second (`TiledClouds.opacity`, a factor on the march's
  opacity and the shadows' strength, a few lines in clouds.ts). A deck to a deck dips to 0.3 only,
  so the sky stays grey.
- W9. `View3dStats.weather` (additive): the preset, the snow and wet amounts, the particles drawn,
  the shafts' strength and the clouds' opacity, for the probes.

## Not done

- The Standard look (`&look=standard`) has no drawn variants: the seasons' snow on the ground and
  vegetation and the falling rain and snow show, but not the roofs' snow or the wet roads.
- No puddles, ripples, roof snow volume or snow banks (TASK-524's): they need the city's drainage
  map and meshes per building; no lamp reflections on wet roads.
- The clouds' layer under a switch fades rather than morphs between genera.

## Results (1600 x 900, RTX A5000 shared, ANGLE D3D11, the Model style by day, 2026-12-26)

Frame times (rAF to rAF, ms: median / p95 / max, 200 frames after the loads settle), the base
(9de57c5f) and this branch back to back at each pose and weather:

| pose | weather | base | new |
| --- | --- | --- | --- |
| Hauptwache, 8 px/m, pitch 70 | clear / rain / snow / fog | 13.9 / 13.6 / 13.2 / 13.4 (max 34.2) | 13.4 / 13.3 / 13.7 / 13.6 (max 33.8) |
| city, 1 px/m, pitch 55 | clear / rain / snow / fog | 23.4 / 22.7 / 21.8 / 21.9 (max 34.5) | 23.3 / 22.1 / 22.0 / 22.9 (max 46.9) |
| region, 0.02 px/m, pitch 50 | clear / rain / snow / fog | 14.5 / 14.5 / 16.9 / 14.3 (max 37.1) | 14.4 / 16.6 / 17.9 / 14.3 (max 34.5) |

The largest median step is the region in rain, +2.1 ms (its GPU time 5.1 to 5.7 ms: the shafts).
A repeat of the clear city over 600 frames: 25.7 and 25.3 base, 25.4 new (p95 33.3, 32.0 and 32.7).

Weather switches in the Look page (rain, snow, fog, overcast, clear, 4 s apart; every frame
recorded): no shader compiled in any; city 23.0 / 30.7 / 46.2 (base 21.7 / 30.1 / 45.9), the street
at pitch 70 12.5 / 27.8 / 33.9 (base 12.2 / 17.1 / 33.3), the region 12.7 / 15.9 / 33.1, none over
50 ms. At the street looking along it (pitch 15), a heavy pose in both builds, 21 frames of 606 over
50 ms against the base's 11 of 615, spread over the run rather than at the switches.

Snow building up at x20 from 07:51 at the city pose: 0.01 at once, 0.46 after 2 minutes (08:31),
whole after 10 (11:11).
