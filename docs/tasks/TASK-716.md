# TASK-716: Snow banks and puddles that mirror the street in the tiled view of Frankfurt

Round 6b, wave 2, of the A2 tiled pilot (2026-12-29). Decision note:
`docs/decisions/2026-12-29-snow-puddles.md`. Builds on TASK-595 (after rain, after snow, puddles,
the lamps in the wet).

## Problem

Two known gaps of the tiled page's weather (TASK-595's "Not done"):

- **No snow banks.** Under Snow and After snow the ground, roofs and trees whiten and the roads are
  ploughed to wet asphalt with grey slush, but nothing lies along the kerbs: the ploughed and
  shovelled snow has gone nowhere. After snow the slush on the roads is a blotchy camouflage over
  the whole carriageway, not a cleared road.
- **Puddles mirror only the sky.** In Rain and After rain the puddles and wet asphalt mirror the
  style's sky, the clouds' layer and, low down in a built-up street, a flat fake of the facades;
  never the buildings, lamps, lit windows or vehicle lights that stand beside them. At night only
  TASK-595's lamp map shows in the wet.

## Change

All in the page, from data it already has: no baked layer changes, no rebuild.

- **Kerb banks** (`src/tiled/snow-banks.ts`): the street layer's kerbs (its `curbs` mesh) give each
  street tile the kerb lines; when snow lies, low lumpy banks of snow are laid along them (instanced
  mounds over the gutter and the walk's edge, jittered, broken where the kerb is: at crossings and
  entrances), built tile by tile round the camera's target within a few milliseconds a frame. None
  on rail, water or roofs (no kerbs there); roofs keep their snow as now. They rise with the snow
  lying and, after snow, thin out over the day. A uniform scales them; their program is compiled
  with the first street tile, so the weather still compiles nothing.
- **Cleared roads after snow**: under After snow the ploughed carriageway is wet asphalt with only
  a trace of slush; while snow falls the slush stays as before.
- **Puddles and wet paving mirror the street** (`src/tiled/street-reflections.ts`): the drawn
  style's previous frame (its colour and depth, at half resolution, mipmapped) is the scene the wet
  surfaces look their mirror ray up in: marched in world space and tested against that frame's
  depth through that frame's camera, a hit takes the frame's colour there, sharp in a puddle and
  blurred and drawn out toward the viewer on wet asphalt; a miss keeps TASK-595's mirror (sky,
  clouds, the facades' fake). So buildings, lit windows, lamps' heads and vehicle lights show in
  the wet, and at night their streaks. TASK-595's lamp map stays as it is.
- **The switch**: the street's reflections follow Look > Quality's "Reflected scene" (on from
  Balanced, off in Low), which already says whether reflective water shows the scene; the banks
  follow "Wet and snowy surfaces". In clear weather neither draws nor costs anything.

## Tests

`tests/tiled/T716-snow-puddles.test.ts`:

- Kerb lines from a kerb mesh as the street layer builds it (`buildStreet`'s kerb strips): one row
  of mounds along each kerb, broken where the kerb is, none where there is no kerb.
- The banks' amount: none without snow; rising with the snow lying; after snow thinning from the
  morning to the afternoon; off with the surfaces switch.
- Banks are built near the target only, within a frame budget, and let go with their tile.
- The cover code: after snow the ploughed roads' slush is a trace; the street's reflection is in
  every wet element's code and only there; Standard takes the same code with no history.
- The reflections' history: drawn only while something is wet and the switch is on; the previous
  frame's camera is the one the wet surfaces reproject through.
- Every weather still changes uniforms only (TASK-595's check, with the banks' and the reflections'
  uniforms).
