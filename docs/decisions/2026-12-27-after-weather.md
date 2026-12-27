# After rain and after snow in the tiled view (TASK-595, 2026-12-27)

Round 5 of the Frankfurt A2 tiled view. Decisions taken alone (owner away; the safer, reversible
option, recorded). Builds on TASK-581 (`docs/decisions/2026-12-26-tiled-weather.md`).

## Why the owner saw nothing

Seen from the app's own interface as a new viewer has it (the Model style, Balanced, Clock at x1
from 07:50, the weather picked in the Look panel):

- TASK-581 laid the surfaces on the day clock only (paving wet in 8 clock minutes, snow in 90). At
  x1 those are real minutes: 90 s of Rain left the paving 0.19 wet, a minute of Snow 0.018 of a
  cover; back to Clear, that little dried. Snow lying read well, but only for a page opened in
  snow (it settles at once).
- There was no "after" weather; the only way to wet ground under a clearing sky was to open the
  page in rain and switch to Clear.
- Fully wet paving in the Model style came out a little lighter, not darker (a flat sheen of the
  sky's horizon over a darker albedo), with no puddles and nothing at night.
- Every cloudy night in the tiled view was lit brighter and bluer than a clear one (below, A8):
  under it, nothing wet could look dark.
- Standard drew no wet roads or roof snow.

Pictures: `a2/r2/595/shots/before/` (the base, e983fe7a) against `a2/r2/595/shots/after/`.

## Decisions

- A1. **Two weather states, `afterRain` and `afterSnow`** (render/lighting.ts `WeatherPreset`,
  additive; render3d/weather.ts `weatherOf`). After rain: post-frontal cumulus (4 oktas, base
  800 m, 1.1 km deep), CIE sky type 10, clearness 0.55 (the sun out, shadows drawn), blue 0.95,
  visibility 25 km (rain washes the air: the WMO "very good" band), Beaufort 4 from 280°.
  After snow: a few cumulus (2 oktas), the clear CIE sky, clearness 0.7, visibility 15 km, light
  air. Listed after Rain and Snow in the Look panel ("After rain", "After snow").
- A2. **`Weather.wetCover`** (render3d/effects.ts, optional, additive): water lying on the paving
  with nothing falling (1 after rain). The city mode's surfaces (wet-snow.ts `surfaceTarget`) take
  it as rain's wet and puddles; with no rain falling there are no rings, and only falling rain
  melts snow faster (it used the wet target, which after rain would melt snow at rain's rate).
  The city mode's crops hide under any snow lying (after snow too), not only while it snows.
- A3. **`&weather=` in the address** (ui/lighting-store.ts `weatherFromUrl`): a preset's name in any
  case, hyphens allowed (`after-rain`); for the visit, stored with the viewer's next change. Both
  modes read it.
- A4. **Surfaces rise in wall time too** (tiled/weather.ts `stepCover`, `coverWallTimes`): toward
  the weather's amount at the faster of TASK-581's clock rates and a wall-clock rate: rain wets in
  20 s and fills the puddles in 45 s, snow lies in 60 s; an after state (something lying, nothing
  falling: the viewer picked how the ground looks) settles over the light's ease (1.6 s). They fall
  on the clock only (dry in an hour, puddles drain in two, snow melts in six or two under rain): a
  switch from Rain to Clear at x1 keeps the paving wet for most of an hour; paused, nothing dries.
  An after state holds its ground while it is picked. A reload settles at the weather's amount, as
  before.
- A5. **Puddles** (`Cover.puddles`, uniform `cfxPuddle`): standing water where a broad (11 m) and a
  finer (3 m) value noise lie over a water line that falls as the puddles fill (each element's
  `pool`: about a sixth of flat roads, less on walks and decks, on flat roofs a smaller relief at
  0.4 of the scale); none on grass, ground, rail or props, none on what is not flat (normal over
  0.96), none far off (the noise gives way to its mean where a pixel spans it). The tiled view has
  no drainage map (TASK-524's gutters and kerbs), so they do not follow the kerbs. A puddle darkens
  the paving under it to 0.45 more and mirrors (`cfxMirror`) at water's Fresnel times 1.5 (0.08 to
  0.8): the style's sky by height, the clouds' layer where the mirror ray meets its base (the
  clouds' field, `cloudCoverAt`; strength `cfxCloud`, none after dark) and, low down where the
  built density is high, the street's facades lit as the paving is (dark at night). The sun's glint
  on a puddle is sharp (exponent 900), on wet paving broad (48). While rain falls, TASK-524's rings
  move on the puddles near the camera.
- A6. **The street lamps in the wet after dark** (tiled/wet-lamps.ts): the street layer's tiles
  hand their lamps (the same points its far lamps light) to a map round the camera's target:
  1024 texels a side, 1.5 m a texel, each lamp a one-texel Gaussian at its foot, mipmapped; drawn
  again when the lamps change or the target moves 250 m, at most once a second, only while
  something is wet after dark. A wet pixel looks the map up where its mirror ray reaches 8 m (a
  lamp's head), blurred across by a roughness angle times the distance and along by that over the
  ray's height (the streak a glossy reflection draws toward the viewer), in four taps along it:
  puddles sharp (0.012 rad), wet paving a glossy streak (0.045). Seen
  from above the streaks are short (foreshortened); from the street they run toward the viewer and
  merge along a lit street. The ploughed roads under snow mirror them too.
- A7. **Standard** (tiled/weather-standard.ts): the layers' Lambert materials take the same code
  (`surfaceCoverCode` with Standard's names), patched in once as they are tagged (look.ts `tag`),
  compiled in from the start, out of a drawn style's variant (`CF_DRAWN`) and the seasons' ground
  (`CF_SEASON`). Its night, sky (the sky dome's horizon) and sun come from uniforms of their own;
  no built density or clouds (a puddle mirrors the sky only). Roof snow, wet roads, puddles and the
  lamps show in Standard.
- A8. **A cloud hides the moon** (tiled/weather.ts `tiledWeatherLight`, used by look.ts): the city's
  `weatherLight` moves a share of the direct light into the sky's; after dark that light is the
  moon's, three times the night sky's, and every cloudy night in the tiled view came out brighter
  and bluer than a clear one (partly cloudy, overcast, rain alike). The tiled view takes the
  moved share back by the artificial light's share (0 by day, 1 at night, easing through dusk).
  A behaviour change to TASK-581's cloudy nights in the tiled view; the city mode is unchanged.
- A9. Stats: `View3dStats.weather` gains `puddles` and `lampsMirrored` (the lamps in the map while
  they shine in the wet).

## Not done

- No snow banks along cleared roads, no roof snow volume (TASK-524's meshes need the city's
  drainage map and per-building geometry); slush on ploughed roads is noise, not along the kerbs.
- Puddles mirror the sky, the clouds' layer and a fake of the facades, not the scene (a planar or
  screen-space reflection was out of the frame budget).
- Seen from high above, lamp reflections are short blurs: physically so (foreshortening), but less
  striking than at street level.

## Results

1600 x 900, RTX A5000 shared with other agents, ANGLE D3D11, the Model style; frame times rAF to
rAF over 200 frames after the loads settle (median ms; GPU time a frame in brackets), the base
(e983fe7a) and this branch alternated page by page at the same pose, repeated 3 to 4 times (the
spread between repeats of the same build was up to 10 ms in the first runs, while the GPU was
busiest; the last runs, quieter, are these). Poses: `kstreet` Kurt-Schumacher-Strasse at 10 px/m,
pitch 12; `city` Hauptwache at 1 px/m, pitch 55; `region` 0.02 px/m, pitch 50.

| weather (base / new) | pose | base | new |
| --- | --- | --- | --- |
| clear / clear | city | 26.3, 26.9, 27.6, 26.7 (12.6 to 13.1) | 28.1, 26.8, 26.5, 27.1 (12.4 to 13.0) |
| clear / clear | kstreet | 38.8, 37.5, 38.6, 37.5 | 38.4, 38.4, 37.7, 37.3 |
| clear / clear | region | 10.4, 10.3, 9.9, 10.9 | 9.9, 9.7, 10.2, 9.7 |
| rain / rain | city | 35.0, 29.7, 32.1 (16.2, 27.2, 14.8) | 30.0, 29.2, 31.6 (14.1, 13.9, 14.8) |
| rain / rain | kstreet | 50.8, 42.1, 46.2 | 41.4, 44.1, 42.2 |
| clear / after rain, day | city | 28.5, 30.0 (13.3) | 29.1, 30.8 (13.5) |
| clear / after rain, night | kstreet | 36.4, 37.5, 37.1 (15.4 to 16.3) | 38.3, 36.7, 40.6 (16.0 to 17.1) |
| clear / after rain, night | city | 29.8, 28.2, 28.1 | 29.3, 28.6, 31.5 |
| snow / snow | city | 26.2, 28.5 | 26.3, 27.1 |

(The base has no after states: it draws them as clear.) The largest median step is after rain at
night in the street, puddles and the lamps' map included: +1.2 ms (median of the repeats), the GPU
+0.6 ms. A first version cost +2.7 ms of GPU in rain at the city pose; the snow's noise now runs
only while snow lies and the mirror only where it shows, which made rain cheaper than the base's.
The highest single frame was 64.8 ms (once, after rain at night in the street; the base's 56.6 at
the same pose). Drawing the lamps' map takes 1.5 ms of the main thread (8,000 lamps), at most
once a second while something is wet after dark and the lamps or the target move. A weather
switch, after states included, compiles nothing (T595 checks the programs and tails).

In the app's own interface (a fresh viewer, x1): Rain wets the paving fully in 20 s (0.49 after
10 s) and the puddles fill in 45 s; switched to Clear, the paving was still 0.99 wet a minute
later; After snow laid its snow within 10 s; `&weather=after-rain` opened after rain.
