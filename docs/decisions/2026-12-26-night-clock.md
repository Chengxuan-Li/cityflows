# The tiled view's light on the day clock, and night labels (TASK-583, 2026-12-26)

Round 3 of the Frankfurt A2 tiled view. TASK-577 gave the tiled view a day clock and a light that
eases; this note makes that light follow the clock unless the viewer chose otherwise, and gives the
labels night inks.

## The Clock by default (contract: `VisualSettings.modeChosen`, additive)

- `VisualSettings.modeChosen: boolean` says the viewer picked the time of day themselves: one of
  Day, Evening, Night or Clock in Look › Time of day, or the Fixed time switch under More. Those two
  controls set it with the mode; nothing else does (the quality presets and styles never touch the
  light). It is stored with the settings (`cityflows.visual`), so a choice persists as the mode
  always has.
- `clockByDefault(visual)` (render/lighting.ts) is the settings a tiled region lights by: the
  Clock while `modeChosen` is false, else the settings as they are. `pageLight` (lighting-store.ts)
  applies it on a tiled page only (`features.tiledRegion`); the tiled app passes it to the view,
  and the Look page shows it, so a new viewer sees Clock picked. The light then follows the day clock
  at the region's origin and the settings' date (21 March by default): in Frankfurt the lamps come
  on from about 18:20, night (the Night preset's light) from 20:00 to 05:10, and day again by 07:00.
  The slider and `setDayTime` move the light as before (a jump of more than 120 s eases over 1.6 s,
  smaller steps follow the clock directly).
- **Settings stored before** have no `modeChosen`. A stored mode other than Day (the default) was a
  choice, so it reads as chosen; a stored Day reads as not chosen, as most of those viewers never
  picked it. A viewer who had picked Day on purpose sees the Clock once and picks Day again.
- **The city** reads `mode` alone. Its default stays Day and nothing it draws changes; a choice made
  on either page is the same stored mode, as before.

## The top bar's moon button

It stays the interface's light and dark switch (TASK-166, the owner's rule that the interface never
changes the city's light; it is shared with the front page and the docs). It does not pick the
city's light: that is Look › Time of day. What changes is consistency with the clock: with Advanced
› Interface "Follow the city's light instead" on, the tiled page's interface follows the light the
view is drawn in (`pageLight`, the Clock by default), where it used to read the stored Day and never
went dark. The other choice, the button toggling the city between Clock and Night, would have made
one control mean two things on two pages, and given the city a second time-of-day control.

## Night labels (render3d/labels.ts)

- `Labels3D` has night inks beside the day ones: street names `#e6dccb`, place names `#f2e9da`
  (warm whites), stations `#a9cdf2` (a pale blue), in a halo `#0b0d12` drawn at 0.7 of its
  opacity. Two uniforms carry the night: `night` (0 to 1) mixes each fill's ink and the halo's
  colour, `haloOpacity` scales the halo's alpha. `setNight(depth)` only sets them: the programs,
  their defines and sources stay as they are, so no program is compiled on a change. At depth 0
  `mix(day, night, 0)` is the day value exactly and the opacity factor is exactly 1: the day labels
  draw as they did, pixel for pixel (measured below).
- **A short turn.** Mixed in step with the depth, the labels went dark-on-light to light-on-dark
  through grey on grey, and read as smudges for half of dusk (19:10 to 19:40 in Frankfurt; the
  pictures are in the report). They now turn over a band of depth, 0.1 to 0.35
  (`NIGHT_BAND`, smoothstep): by 0.1 the city is past the evening's light, by 0.35 near its night.
  Halfway the halo is all but gone (opacity factor 0.15 of its mix), so the grey names stand on
  the city rather than on a grey blot. On the clock that is about 18:50 to 19:10, and 05:45 to
  06:05; in a preset's 1.6 s ease, about 0.15 s near its end, where the drawn sky passes the
  evening's (colours mix in linear light).
- The tiled labels layer calls `setNight(nightDepth(look.light))` each frame: 0 by Day and under
  the Evening light, 1 under the Night light, between as the drawn sky darkens from the Evening's
  to the Night's. It reads the light as drawn, so it eases with a preset change and follows the
  clock. Street labels, place names and stations are drawn by the layer's one `Labels3D`, so all
  follow. The city's 3D view never calls it.

## No program compiled at dusk or dawn

Measured with every `linkProgram` logged against the day clock (x60, Hauptwache at 3 px/m):

- **Dusk.** The night glow over the light grid (night-glow.ts `createGlowOverlay`) is hidden by
  day and was compiled the first time it showed, at about 18:18 (a 36-60 ms frame). It is now
  compiled at the start with each kind's programs (view3d.ts `warmUp`).
- **Dawn.** The shadow map is not drawn while the shadow is faded out (TASK-577), so the depth
  programs of everything that joined at night were compiled all at once when the sun rose, at
  about 06:26 (three to five programs, a 70-100 ms frame after a night on the clock). The shadow map
  is now drawn in the frames tiles join, at night too, so their depth programs compile as they
  join, as by day. The night's median frame did not move (below).
- Other long frames on the clock are the day's content, the same with the Day light picked and in
  the base build: at 18:21 an aircraft's gear built (`buildAircraftGear`, 70-110 ms), at 18:23 a
  render-bound frame of 250-340 ms, at 00:00 a 200-230 ms frame (the new day's timetables), at 07:00
  the cars' first program (170-200 ms). They are not the light's.

## Measured

RTX A5000 shared with three other agents, ANGLE D3D11, 1600×900, vsync off, rAF intervals;
Hauptwache at 3 px/m, pitch 60. The GPU is shared, so medians move by 2-3 ms between runs of the
same build.

A whole day on the clock at x60, from 10:00 to 10:00 (the cars' window 07:00-10:00 included):

| Span | Before the fixes: median / worst | This build: median / worst | Programs linked |
|---|---|---|---|
| Dusk 17:30-20:00 | 19.0 / 80 ms (19:31) | 16.8 / 63 ms (19:46) | 18:18 before, none now |
| Dawn 05:00-07:00 | 19.9 / 64 ms (05:50) | 21.6 / 92 ms (05:55) | one at 04:57 (an 18 ms frame) |
| Day 10:00-17:30 | 19.5 / 275 ms (10:43) | 18.3 / 238 ms (10:43) | none |
| Night 20:00-05:00 | 19.2, 17.5 / 201 ms (00:00) | 20.1, 18.5 / 202 ms (00:00) | none |

Dusk and dawn started fresh (base build with Clock picked, then this build):

| Run | Base: worst at the crossing, programs | This build |
|---|---|---|
| 18:00-20:30 | glow program at 18:18 (36 ms frame); 274 ms at 18:23 | no program; 266 ms at 18:23 |
| 04:30-06:54 | 3 depth programs at 06:26 (70 ms frame) | no program; 76 ms at 06:34 |

The 18:23 frame is the same with the Day light picked (249 ms), so it is the day's content, not
the light. Dawn from 05:20, twice with the Clock and once with Night picked: the worst frames are
47 and 49 ms at 05:55 under the Clock, 43 ms under Night; no frame over 50 ms in those runs, and
no program linked. The 92 ms frame at 05:55 in the whole-day run was not seen again.

Night medians, back to back from 23:00 for two hours, this build and the base with Clock picked,
twice: 14.6 / 15.7 ms and 15.9 / 18.1 ms (20:00-24:00), so drawing the shadow map in the frames
tiles join at night costs nothing measurable.

The day labels: the city pose (1 px/m) at 12:00, 06:30 and 18:30, the base build with Clock
picked against this one, differs in 0.1 % of pixels by at most 15 of 255 (12 pixels over 8: the
GPU's noise), so the day inks draw as before. The street pose (8 px/m) differs only where
the station name "Hauptwache" is placed in one picture and not the other: 8 px/m is the
top of its band, and placement there varies run to run in either build.
