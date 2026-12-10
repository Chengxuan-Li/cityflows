# TASK-511: weather in the 3D view

Branch `task/511-weather`, from `task/510-visual-fx` (ec0da23a). Owner item 3b: "volumetric clouds that disappear close
to the camera, and weather". Run rules 2026-12-09: effects are visual-panel settings, on by default only at Balanced and
above within 10% frame cost; Low keeps today's look.

Result: six weather presets in a new Weather group of the Visual quality panel (3D only), with a Clouds switch and a
Rain and snow switch. Visual only: nothing reaches the simulation, the traffic or the airside. The default stays Clear,
510's look. The rain and snow are on from Balanced (at most +6.3% GPU); the cloud layer costs up to +14% (rain at London City)
after two attempts, so it is off in every preset, a switch away. Low draws as 510: 787 places pixel-identical. Balanced in the default weather differs
by at most 1 level (a 510 haze-colour fix, below).

## Presets and their reasons

All of it is in `src/render3d/weather.ts`; the cloud layer in `clouds.ts`, the rain and snow in `precipitation.ts`.

| Preset | CIE sky | Visibility | kt | Sun kept | Light | Layer | Fall | Wind |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- | ---: |
| Clear | 12 | 8 km | 0.75 | 100% | 100% | none | none | 3 m/s |
| Partly cloudy | 10 | 15 km | 0.55 | 55% | 90% | cumulus 1,000 m, 700 m deep, 3.5/8 | none | 5 m/s |
| Overcast | 3 | 6 km | 0.25 | 3% | 69% | stratocumulus 700 m, 400 m deep, 8/8 | none | 4 m/s |
| Rain | 1 | 5 km | 0.15 | 2% | 59% | nimbostratus 600 m, 2 km deep, 8/8 | rain 9 m/s | 8 m/s |
| Snow | 1 | 1.5 km | 0.20 | 2% | 64% | nimbostratus 500 m, 1.5 km deep, 8/8 | snow 1 m/s | 3 m/s |
| Fog | 5 | 600 m | 0.30 | 6% | 74% | none (the haze) | none | 1 m/s |

- **Sky type**: the CIE standard general sky (ISO 15469:2004, table 1). Type 12 stays 510's clear sky. Partly cloudy is
  type 10 (a brighter circumsolar region); overcast is type 3 (moderate gradation); rain and snow under nimbostratus
  are type 1 (steep gradation, the CIE standard overcast sky); fog is type 5 (uniform: the sky through fog is an even
  glow). Under a cloud deck the sky's Rayleigh blue goes (`Weather.blue`, a new `skyBlue` uniform in 510's
  `skyGlsl`), so the dome is grey with the clouds off too.
- **Visibility**: the WMO international visibility code's bands. Clear keeps 510's 8 km ("moderate", 4 to 10 km).
  Partly cloudy 15 km ("good", 10 to 20: cumulus grow in a mixed layer that lifts the haze). Overcast 6 km and rain
  5 km ("moderate"). Snow 1.5 km (1 to 2 km: flakes scatter far more than drops). Fog 600 m (fog is under 1 km).
- **Light**: each preset has a clearness index kt (global horizontal over extraterrestrial irradiance). Erbs, Klein and
  Duffie (1982) give the diffuse share kd(kt). The sun keeps (1 − kd(kt)) / (1 − kd(0.75)) of its light; the rest goes
  to the sky's diffuse light. The whole light falls as (kt / 0.75)^(1/3): a camera's meter, like the eye, makes up most
  of the fall in daylight, and a third of it (in log terms) is left so a rainy day reads darker than a clear one while
  the map stays readable. A shadow takes away only the direct light, so it weakens with it; below a tenth of the clear
  day's direct light the shadow map is dropped (overcast, rain, snow and fog), which also saves its pass. The sky's
  colours grey under cloud. Clear returns the light object unchanged.
- **Cloud layers**: the genus's usual base and depth (WMO International Cloud Atlas). Fair-weather cumulus at 1,000 m
  (the lifting condensation level, about 125 m per kelvin of dew-point spread: 8 K), 700 m deep, 3.5 oktas
  (scattered). Overcast stratocumulus at 700 m, 400 m deep, 8 oktas. Nimbostratus for rain at 600 m and for snow at
  500 m, drawn 2 km and 1.5 km deep (it is several kilometres deep; that much already leaves its base dark). Fog has
  no layer: it is cloud on the ground, drawn by the haze.
- **Rain and snow**: rain falls at 9 m/s (the terminal speed of a 2 mm drop, Gunn and Kinzer 1949), snow at 1 m/s
  (Langleben 1954).
- **Wind**: the Beaufort force such a day has, from 250 degrees (the mid-latitude westerlies): 3, 5, 4, 8, 3 and 1 m/s.
  It carries the clouds (with the simulation's clock) and slants the rain. TASK-512's water can read it.

## Clouds

A cloud layer is raymarched through tileable value noise (64³, three octaves, made once on the first use) between its
base and its top, 16 steps a pixel with an interleaved-gradient jitter.

- Only the layer's boundary planes are drawn, as rings round the camera: the plane the camera's rays enter by (the base
  from below, the top from above, both from inside). The scene's own depth test hides the layer behind buildings, with
  no depth texture.
- **Fade near the camera.** Looking down, where a cloud would hide the ground, the layer is drawn only beyond the
  camera's distance to the orbit target, fading in over the next half of it: a cloud between the camera and the
  subject is never drawn, and the far ground may lie under it. Looking up, where the clouds are the sky, it fades in
  from 180 to 300 m: a camera that enters a cloud sees clear air round it, a low camera sees the layer's base overhead.
  The ring's hole leaves out the faded air, so it costs nothing.
- Coverage: a low-frequency field over the ground (cells of 1 to 3 km), thresholded at the noise's (1 − cover)
  quantile, so the share of sky covered is the layer's oktas. Cumulus rise in lumpy domes from flat bases, as high as
  the field is deep; stratiform layers fill their depth, thinner in patches.
- Light: the map's light is mostly the sky's (soft shadows), and a cloud lit so would be flat. A cloud takes the light
  a white surface facing up receives: the clear day's sun above the layer, taken away by the cloud above each sample
  (Beer-Lambert over the depth to the top, along the sun, at a quarter of the extinction for light scattered many
  times), with a Henyey-Greenstein lobe (g = 0.6); and the weather's diffuse light from the sky, through the cloud above
  when seen from below (thick bases grey), scattered back up when seen from above or inside. So tops are white in the
  sun, nimbostratus bases dark, and the layer follows the time of day.
- Far clouds take the distance haze (Koschmieder, as 510's) and stop where it leaves 1% of their contrast.
- The wind carries the layer with the simulation's clock, so a paused view holds still and captures repeat.

## Rain and snow

Particles on the GPU in a box round the camera, placed from their instance number (a seeded PCG hash), falling at the
fall speed plus the wind and wrapped into the box, so they keep their place in the world and need no buffer updates.
Drawn after the scene's transparent surfaces and the clouds, with the depth test, before the labels.

- Rain: 12,000 streaks of 4 mm, each the drop's path over 0.1 s (the eye's integration time, Bloch's law), so 0.9 m;
  half the sky's horizon colour, since a drop shows the bright sky above and the darker ground below it.
- Snow: 12,000 soft discs of 1.5 cm swaying as they fall, drawn at the display's white (lit like the white ground they
  would vanish on the light palette).
- The camera's near plane is a tenth of its distance to the target, tens of metres in the map's views, so the whole
  fall (box, sizes, speeds) is scaled about the camera by near / 0.5 m: perspective draws it exactly as the true fall
  round an eye whose nearest drop is 0.5 m away.
- A particle under a pixel wide fades in proportion, and the box's far edge fades, so nothing shimmers and the wrap
  does not show.
- It moves with the wall clock and stops under the system's reduced-motion setting. While it is on, the 3D view
  redraws every frame (it otherwise draws on demand).

## Wet look

Not built. A cheap wet look darkens and glosses the ground; the map's materials are matte Lambert surfaces in a light
palette, and darkening them under rain fights the palette's legibility and TASK-513's season. Left for a later task.

## Panel

Visual quality, a Weather group after Effects (3D only): the preset select, Clouds and Rain and snow. In the drawn
styles (Diorama and the others) the sky and the effects are the style's own: the light changes, the switches are
disabled and a note says so. Weather is a viewer's view preference, not part of the quality preset: picking a quality
preset keeps it. Low turns the clouds and the rain and snow off (its look is main's); Balanced and above turn the
rain and snow on and leave the clouds off (their cost, above).

## Frame cost

`bench/visual-fx.ts --weather` (new flag), 1920 x 1080, 3D, light palette, GPU timer (`EXT_disjoint_timer_query`),
median of 7 rounds of 600 frames, variants interleaved within each round. Views: "timed", the place as the 3D view
first frames it (pitch 55; camera 2,063 m up at London City, 1,469 m at Munich), and "far", half the distance at pitch
12 toward the horizon. Base: Balanced, clear (510's look), 0.35 to 0.43 ms GPU a frame.

Each effect against the same preset without it (GPU, final code):

| Effect | Preset | LCY timed | LCY far | Munich timed | Munich far |
| --- | --- | ---: | ---: | ---: | ---: |
| Clouds | Partly cloudy | 0% | +8.6% | 0% | +8.6% |
| Clouds | Overcast | 0% | +5.4% | 0% | +5.6% |
| Clouds | Rain | **+14.0%** | +8.2% | +2.6% | +5.6% |
| Clouds | Snow | 0% | +9.5% | +9.1% | +6.4% |
| Rain and snow | Rain | +3.1% | +4.0% | +1.8% | +6.3% |
| Rain and snow | Snow | +0.3% | +0.3% | -0.6% | 0% |

(Rain and snow: the preset with both, less the preset with its clouds alone. 0% where the layer is off screen: a
timed camera above a deck sees it only beyond the haze's reach, and nothing is drawn.)

Each preset against Balanced's clear day, as Balanced draws it (clouds off); rain and snow with their clouds on too,
so an upper bound:

| Preset | LCY timed | LCY far | Munich timed | Munich far |
| --- | ---: | ---: | ---: | ---: |
| Partly cloudy | 0% | +2.3% | +1.8% | +4.5% |
| Overcast | -20% | -20% | -21% | -26% |
| Rain | -7% | -10% | -18% | -14% |
| Snow | -20% | -12% | -15% | -8% |
| Fog | -20% | -20% | -21% | -19% |

The overcast, rain, snow and fog presets are cheaper than the clear day: their direct light is below a tenth of the
clear day's, so the shadow pass is dropped. Partly cloudy keeps the shadows and adds only its light.

Attempts (the cloud layer, with rain, London City timed, where it is worst):

1. As designed (16 steps, fading out between 0.6 and 1 times the camera's distance to the target in every
   direction): the clouds and the rain together +112%. The camera is inside the 2 km nimbostratus and the layer below
   it filled the screen.
2. Looking down, the layer drawn only beyond the subject's distance (the ring's hole leaves the rest out): +23%
   together, the clouds alone not split.
3. Stratiform layers marched in 10 steps instead of 16 (they fill their depth evenly): the clouds alone +14%. Failed:
   **the cloud layer is off in every preset** (Medium cost hint, as the focal blur's), a switch away. The rain and snow
   pass (at most +6.3%) and are on from Balanced. Neither draws in the default clear weather, so Balanced's default
   frame is unchanged.

Lead's reading (2026-12-09): clouds on from Balanced if every preset with its clouds stays within 10% of Balanced's
clear frame. Measured with clouds (and rain or snow) on, against Balanced clear, GPU:

| Preset | LCY timed | LCY far | Munich timed | Munich far |
| --- | ---: | ---: | ---: | ---: |
| Partly cloudy | +0.1% | **+10.9%** | +1.1% | **+12.8%** |
| Overcast | -20.3% | -15.4% | -21.4% | -22.2% |
| Rain | -6.6% | -9.8% | -18.1% | -13.7% |
| Snow | -19.9% | -11.8% | -14.8% | -8.2% |

Partly cloudy keeps the sun's shadow pass (55% of the clear day's direct light), so it gains nothing back and its far
views exceed the bar: the clouds stay off under that reading too.

Frame times (CPU and GPU together) varied by more than the GPU's differences between rounds (the machine ran other
captures); the GPU timer is the measure, as in 510.

## Places

Both lists re-shot in 3D, deduplicated to 787 places (`docs/findings/2026-12-05-geometry-audit/places.json` recheck and
screen, `docs/findings/2026-12-06-geometry-audit/places.json` recheck, screen and new), with 510's method:
`bench/geometry-shots.ts --list`, `CITYFLOWS_SHOTS_3D=1`, `CITYFLOWS_SHOTS_QUALITY=<preset>`. 510 (`ec0da23a`) was shot
in a scratch worktree.

- **Low: all 787 pixel-identical** to 510.
- **Balanced, default weather:** 43 identical; 744 differ by at most 1 level, on at most 1.9% of the pixels
  (Sindelfingen `s62`; median 0.02%). Label counts (`data-labels`) are the same in all 787. The cause is a fix to
  510's haze: three hands `Fog`'s colour to the shaders in the output colour space (sRGB on the canvas) while 510 set
  it in linear light, so far things faded to a lighter grey than the sky behind them (231 against 211 at the
  horizon). `hazeFog` now sets the colour in the space it is drawn in; far things fade into the sky (209 against
  211). Close-ups barely show haze, hence 1 level.
- Visual only: the simulation's state hash is the same before and after every weather change (V511's e2e spec), and
  nothing outside `src/render3d`, `src/render/lighting.ts` and the panel changed.

## Pictures

1280 x 720 JPEG from `bench/visual-fx.ts --weather`, light palette, clouds and rain or snow on.

- Far views, each preset: `munich-far-<preset>.jpg`, `lcy-far-<preset>.jpg` (clear, partlyCloudy, overcast, rain,
  snow, fog).
- Low camera under the cumulus: `munich-low-partlyCloudy.jpg`, `lcy-low-partlyCloudy.jpg`.
- Clouds fading near the camera: `munich-inside-partlyCloudy.jpg`, `lcy-inside-partlyCloudy.jpg`, the camera at the
  cumulus layer's height: no cloud between it and the city, the layer beyond.
- Rain: `munich-low-rain.jpg`, `lcy-close-rain.jpg`, `lcy-timed-rain.jpg` (the first 3D framing; the streaks are the
  scaled fall round the camera). Snow: `munich-low-snow.jpg`, `munich-timed-snow.jpg`.

## Hooks and limits

- `Weather.snowCover` (0 to 1; snow sets 1) is TASK-513's: nothing draws it yet. `Weather.windMs` and `windFromDeg`
  are there for TASK-512's water. `Scene3D.weather` stays the single source of the current weather.
- The rain and snow redraw the 3D view every frame while they show (the view otherwise draws on demand); reduced motion
  stops them and the redraw.
- On the dark palette the sky is dark (510: its horizon is the palette's background): the rain streaks barely show
  and the cloud layer is a light shape on a dark sky.
- Near-horizontal rays through a far cumulus layer (low pitch, 15 km visibility) take 16 steps over many kilometres:
  the jitter shows as fine dithering at the clouds' far edges.
- The camera may sit inside a deep layer (the first framing at London City is inside the rain's nimbostratus); the
  layer is then drawn only beyond the subject and above 180 m.
- The fall is scaled with the camera's near plane, so a building nearer than the scaled box hides part of it.
- No wet look (above).
