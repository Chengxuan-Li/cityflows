# TASK-595: After rain and after snow in the tiled view of Frankfurt Rhine-Main

Round 5 of the A2 tiled pilot (2026-12-27). Decision note:
`docs/decisions/2026-12-27-after-weather.md`.

Owner: "still not seeing after-rain or after-snow effects" (the live page, `?city=a2&tiled`).

## Problem

Seen as the owner sees it (a new viewer: the Model style, Balanced, the Clock at x1 from 07:50, the
weather picked in the Look panel's Weather list):

- **Nothing builds up in the time a viewer watches.** TASK-581 lays the surfaces on the day clock
  only: paving wets fully in 8 minutes of the clock and snow covers in 90. At the default x1 those
  are minutes of real time: after 90 s of Rain the paving was 0.19 wet, and a minute of Snow lays
  about 1 % of a cover. Switched back to Clear, that little then dries.
- **There is no "after" to pick.** The Weather list has Clear, Partly cloudy, Overcast, Rain, Snow
  and Fog. The only way to a wet or snowy ground under a clearing sky was to open the page in rain
  or snow (it shows them settled) and switch to Clear, which no viewer would guess; a reload in
  Clear is dry again.
- **Wet paving does not read as wet in the Model style.** Even fully wet (opened in rain, then
  Clear) the roads came out a little lighter, not darker: a flat sheen of the sky's horizon over a
  darker albedo, with no puddles and nothing that varies along the street. From the street at a
  normal pitch the difference to dry was hard to find; at night it was none (no lamp reflections).
  Snow, once it lies, reads well.
- **The Standard look draws no wet roads or roof snow** (TASK-581's "Not done").

## Change

- **Weather states "After rain" and "After snow"** (`WeatherPreset` `afterRain`, `afterSnow`,
  additive): a broken, clearing sky with washed air and wet paving with puddles; a clear cold day
  with snow lying on roofs, ground, trees, with the roads ploughed wet and slushy. In the Look
  panel's Weather list after Rain and Snow, and in the address as `&weather=` (any preset, for the
  visit). `Weather.wetCover` (additive) carries the water an "after" state keeps lying. The city
  mode draws them with TASK-524's surfaces (wet paving and puddles without ripples; snow lying).
- **Surfaces a viewer sees happen**: rising toward the weather's amount at the faster of the day
  clock's rate (TASK-581's) and a wall-clock rate (rain wets in about 20 s, puddles fill in 45 s,
  snow lies in 60 s); an "after" state settles over the light's ease. Drying and melting stay on
  the day clock (an hour, six hours), so a switch from Rain or Snow to Clear keeps the ground wet
  or white for a plausible while and dries with the clock.
- **Wet paving that reads as wet** in the drawn styles (`surfaceCover`): darker albedo, puddles in
  the paving's low places on roads, walks, squares and flat roofs that mirror the sky (Fresnel for
  water, the town's facades taking the place of the sky low down where it is built up), the sun's
  glint, rain's rings on the puddles while it rains.
- **Street lamps reflected in wet paving at night**: a map of the lamps round the camera
  (`wet-lamps.ts`) that the wet surfaces look up along their mirror direction, so each lamp draws a
  streak toward the viewer on wet roads and a sharp image in puddles.
- **Standard** (`weather-standard.ts`): the layers' Lambert materials take the same code, patched in
  as they are tagged, compiled in from the start: roof snow, wet roads, puddles, the lamps.
- **Cloudy nights no longer brighter than clear ones** in the tiled view (`tiledWeatherLight`): a
  cloud hides the moon instead of spreading its light over the sky's.

## Tests

`tests/tiled/T595-after-weather.test.ts`:

- The presets: their order, an after state's sky (cumulus, the sun's shadows by day), what lies
  and that nothing falls; the washed air sees furthest; stored settings keep them.
- `&weather=` names a preset in any case, hyphens allowed; an unknown one is ignored.
- The city mode's surfaces take them (wet paving and puddles, snow lying); only falling rain melts
  snow faster.
- Rain wets in seconds of wall time, snow lies in a minute, a fast clock still lays them at its
  rate; paused, nothing dries; an hour of the clock dries the paving, the puddles take longer. An
  after state settles over the light ease and holds. At x1 a switch from Rain to Clear keeps the
  paving wet a minute later and dry an hour on.
- The lamps' map: a lamp lands as a Gaussian spot at its texel, the map is drawn again when the
  lamps change (not within a second) or the target moves on.
- The code: puddles on roads and roofs, not on grass; Standard's patch takes the same code behind
  `CF_DRAWN` and `CF_SEASON` guards; a material is patched once.
- A cloud hides the moon at night and leaves the day's light as the city's.
- Every weather, after states included, changes uniforms only; the lamps shine in the wet after
  dark only; rain rings the puddles while it falls.

Also changed to fit the additive contract: `tests/render/V511-weather.test.ts` (after snow keeps
snow lying), `tests/tiled/T581-weather.test.ts` (the cover's `puddles`), `tests/tiled/T582-clouds.test.ts`
(its own preset list typed as such).
