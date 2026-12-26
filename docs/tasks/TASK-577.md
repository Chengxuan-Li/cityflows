# TASK-577: The tiled view's whole-day clock, a smooth day and night, and a night that reads

Round 2 of the Frankfurt A2 tiled view (lead, 2026-12-26). The owner asked for day and night to switch
smoothly. Trains and aircraft (TASK-578, TASK-579) run the whole day for robustness tests while the car
traffic stays the morning peak (07:00-10:00). They run on the day clock this task adds.

## Problem

- **No day clock.** The tiled view's only time was the car run's. The run starts at 07:00, the worker
  stops it at 10:00, and the light, the signals and the plumes all stopped with it. Nothing could run
  past 10:00 or before 07:00.
- **Day and night jump.** Picking Day, Evening or Night swaps the light in one frame. In Clock mode the
  light moves once a simulated minute (`look.ts` `setVisual`). Each time the sun turns its shadow on or
  off (dusk, dawn, Night), three.js compiles every program again in that frame, and each light change
  walks the whole scene to tint the unlit materials. While the camera is still, the shadow map is not
  drawn again when the light moves.
- **Night is black.** D39 left out night's light grid. The tiled layers draw no window glow, no street
  lamps, no airfield or turbine lights. The plumes are lit by the clear day whatever the time. From far
  out the region at night is black.

## Change

- **The day clock** (`src/tiled/day-clock.ts`, run by `view.ts`). It holds seconds since local
  midnight and wraps at 24:00. Inside the car run's window (the core's `startS` to `endS`) it is the car
  run's time. Outside the window the page runs the clock itself, at the run's speed, under the same play
  and pause. When the day clock enters the window, the car run is moved to the day's time (a new worker
  message, `seek`). Outside the window the cars are hidden and the worker is paused.
  `LayerFrame.dayTimeS` is this clock. The light in Clock mode follows it, in 2D and 3D alike.
- **Setting the time.** `&day=HH:MM` sets where the day clock starts (inside the window it also sets
  the car start, as `&at` does). `window.cityflowsTiled.setDayTime(seconds)` and `getDayTime()` set and
  read it. The tiled app has a Time of day slider (00:00-24:00) in the map's corner, and outside the
  window a notice that car traffic runs 07:00-10:00 only.
- **A smooth light** (`look.ts`). A change of preset eases over 1.6 s (sun, sky, ground, ambient,
  background, the artificial lights). Clock mode moves the light every frame. The sun always casts its
  shadow: going dark fades the shadow's strength rather than switching it off, so no program is
  compiled again. The unlit materials are listed once as they join, not found by walking the scene.
  The shadow map is drawn again while the light moves.
- **Night.** The near and far buildings' windows light up after dark. Street lamps, airfield lights
  and turbine lights come on, the plumes take the current light, and on the coarse levels a glow lies
  over the settled areas.

## Tests

- `tests/tiled/T577-day-clock.test.ts`: the clock across the window's edges (entering at 07:00 holds
  for the car run, leaving at 10:00 runs on alone), under pause and speed, wrapping at 24:00 into the
  next morning's window, and a seek when it is set inside the window.
- `tests/tiled/T577-light-ease.test.ts`: the ease between presets reaches the target and is
  monotone, Clock mode moves every frame, and the sun's `castShadow` never flips across a day, a preset
  change or Night.
