# TASK-581: Weather in the tiled view: rain, snow and fog, switched smoothly

Owner request (2026-12-26, Frankfurt A2 round 2, `?city=a2&tiled`): "currently, no snow/rain etc.
effects are enabled". Enable the weather's effects and make a weather switch as smooth as the time
and season switches.

## Problem

- **No rain or snow falls.** The tiled view draws the weather's light and clouds (TASK-582) but not
  the city mode's rain and snow round the camera (render3d/precipitation.ts).
- **No surface lies wet or white.** The seasons' shaders read a snow and a wetness level
  (`seasonUniforms.cfSnow`, `cfWet`, TASK-580), but nothing sets them, and the roads, roofs, far
  and coarse buildings and the plain have no hook at all. The city mode's surface weather (TASK-524)
  compiles its code in when the weather turns on, which in the tiled view would compile every
  program at the switch.
- **Fog from far is a dome.** The frame's height fog starts at the camera's subject, so with the
  fog's 600 m visibility the region view shows a curved edge where the haze begins.
- **A switch jumps.** The light eases (TASK-577), but the sky's pattern, the fog's visibility and
  the cloud layer change in one frame.

## Change

- **`src/tiled/weather.ts`**, the tiled view's weather state, driven by the Look settings' weather
  and the day clock:
  - Rain streaks and snow flakes round the camera, the city's `Precipitation` patched to fall only
    under the clouds' cover (`look.clouds.field`), faded in and out over a switch, lit by the light
    drawn (the lamps after dark), none once the camera is far over the cloud base.
  - From high up, rain shafts and snow veils under the deck: camera-facing curtains on a world grid
    where the clouds cover, cheap, faded in as the particles fade out.
  - Wetness and snow cover that build up and go over the day clock's time (rain wets in minutes and
    dries in an hour; snow covers in about an hour and a half and melts in hours, faster under rain).
    A page that opens in rain or snow shows them settled. They drive the seasons' `cfSnow` and
    `cfWet`, and a hook of the drawn styles' (below) for everything else. Snow on the seasons'
    ground keeps water open and part of the woods' and towns' colour, and the far clumps take some,
    so the region under snow is not one white.
  - The weather's sky, visibility, fog height, cover and cloud layer eased over the light's ease
    (light-ease.ts `EASE_MS`): numbers mixed, the cloud layer faded out and in.
- **Surface cover in the drawn styles** (`StylePass.surfaceCover`, additive): every lit variant but
  water, vehicles, trees and the seasonal ground gets, compiled in from the start, the snow on what
  faces up (roofs, far and coarse buildings, the plain, rail, props) and wet paving (darker, with a
  sky sheen and the sun's glint); the roads and markings are cleared of snow (wet and dark, slush at
  their edges). Uniforms only: a weather change compiles nothing.
- **Fog without a dome** (`StylePass.fogNear`, additive): in the tiled view the height fog starts
  at the eye, with a scale height by weather (fog 120 m, snow 220 m, rain 350 m, else the viewer's),
  so fog lies low over the plain and the valleys and the hills and towers stand out of it.

## Tests

`tests/tiled/T581-weather.test.ts`: the surface amounts over time (rain wets then dries, snow builds
up over the day clock and melts, faster under rain; a page opening in snow is settled; a clock set
back does not move them); the ease of the weather's values (from where it stands, done at
`EASE_MS`); each preset's particle density; the drawn styles' program keys and shaders the same in
every weather.

Decisions: `docs/decisions/2026-12-26-tiled-weather.md`.
