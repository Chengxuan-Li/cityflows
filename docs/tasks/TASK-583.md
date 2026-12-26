# TASK-583: The tiled view's light follows the day clock, and its labels read at night

Round 3 of the Frankfurt A2 tiled view (lead, 2026-12-26). The day clock (TASK-577) runs the trains
and aircraft all day, but the light stays the viewer's Day unless they pick Clock, so 22:30 still
shows daylight. The labels keep their day inks under the night light.

## Problem

- **Day by default.** The Look page's Time of day starts at Day (`defaultVisual.mode`), in the city
  and the tiled view alike. A tiled region's clock runs the whole day, but its light does not follow
  it until the viewer picks Clock. A stored `mode: 'day'` cannot tell a viewer who chose Day from one
  who never chose.
- **Day labels at night.** The tiled labels (`Labels3D`, a dark fill in a white 1.25 px halo) stay
  daytime white at night: bright outlines over the dark city, the dark fill lost in it.

## Change

- **Clock by default in a tiled region.** `VisualSettings.modeChosen` (new, additive) records that the
  viewer picked the time of day themselves (Day, Evening, Night, Clock, or the Fixed time switch).
  Until they do, a tiled region lights its view by the Clock (`clockByDefault`), so the light follows
  the day clock at the region's place and the settings' date: night at 22:30, dawn at 06:30, dusk at
  18:30 in Frankfurt on 21 March. The Look page shows Clock as picked. An explicit choice wins and is
  stored as before. Settings stored before this read a mode other than Day as chosen. The city's
  mode reads `mode` alone, so its default (Day) and behaviour are unchanged.
- **The top bar's moon button** stays the interface's light and dark (TASK-166: never the city's
  light). With Advanced › Interface "Follow the city's light", the interface follows the tiled view's
  light as it is drawn, the Clock by default.
- **Night inks for the labels.** `Labels3D.setNight(depth)` turns each ink and the halo toward
  night inks in the shader by uniforms (no program is compiled again): warm white names in a dark
  halo at 0.7 opacity. The turn takes a short band of the night's depth (0.1 to 0.35) with the halo
  all but gone halfway, as a mix in step with the depth read grey on grey for half of dusk. At 0 the
  shader draws exactly the day inks. The tiled labels layer sets it each frame from the light drawn
  (`nightDepth`), so the labels ease with the light (1.6 s) and follow the clock. Street, place and
  station names (the region's place names) all take it. The city's 3D labels never set it.
- **No program compiled at dusk or dawn.** The night glow's program is compiled at the start with
  the kinds' (it compiled at the first dusk), and the shadow map is drawn in the frames tiles join
  at night as well, so their depth programs compile as they join rather than all at sunrise.
- `window.cityflowsTiled.setSpeed(speed)` (additive) sets the run's speed beyond the menu's x20, for
  the probes.

## Tests

- `tests/tiled/T583-night-clock.test.ts`: a tiled region's light is the Clock until the viewer picks
  a mode, and the pick wins; settings stored before read Evening, Night, Clock and Fixed as chosen
  and Day as not; the Clock at Frankfurt is night at 22:30, dusk at 18:30, dawn at 06:30 and day at
  12:00; the labels' night level is 0 by Day and Evening, 1 at Night, and rises through dusk; the
  label materials keep their programs (no define or source change) as the level changes, and level 0
  leaves the day inks, and across the band the inks turn monotonely with the halo dipped.
