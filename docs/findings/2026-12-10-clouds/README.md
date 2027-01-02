# Volumetric clouds with form

Branch `claude/mc-clouds`, from `claude/model-city-style` (269a65d7). Owner, after the rain and partly cloudy views
where the sky read as a flat gray sheet or faint haze: "also volumetric clouds." TASK-511's cloud layer
(`docs/findings/2026-12-09-511-weather/`) is redrawn so the clouds show their form from the app's usual cameras: lit
tops and gray bases, self-shadowing, a silver lining toward the sun, cauliflower edges on cumulus, and a lumpy deck
with darker bases and lighter breaks under overcast and rain. The weather presets, the layers' heights and the
switches are TASK-511's, unchanged; the clouds stay off in every preset.

Round 2 (below, "A layer the camera can rise above and enter"), after the owner's "cloud should be volumetric and
height can be lower than camera (fixed, realistic height). when camera goes into cloud, it attenuates that cloud.":
the layer stays at its genus's height from every camera, is seen from above over the city, and clears round a camera
inside it.

Round 4 (below, "Layers aloft and their motion"), branch `claude/cloud-layers`: several layers at once, at their
genera's heights, each moving in its own wind, with cells that grow and decay. Round 5 ("A field that does not repeat,
and towers"), after the owner's "fix the regularly repetitive patterns of the cloud layer and add height (tallness of
the top to the bottom of the bottom cloud layer) … use noise based generation … match the volumetric variety of the
ref pic" (a flight over a field of cumulus under a shelf of cloud): procedural placement and growth, and cumulus that
range from humilis to congestus.

Most of it is in `src/render3d/clouds.ts`. `scene.ts` passes the renderer to `Clouds.update`, the style's sky to
`Clouds.setStyle` and the clouds' opacity to the style pass, marches the clouds inside the timed draw, and stops the
rain above its cloud (`fallsAt`, `weather.ts`); `style-pass.ts` exposes its sky colors (`skyColors`, which replaces
the `horizon` getter) and keeps its outlines and air off a cloud in front of the city (`setClouds`).

## Design

**Two passes**, each a triangle over the whole screen; each pixel's ray is clipped to the layer's slab (round 1 drew
the slab's two planes as rings round the camera).

1. The march runs at half the drawing buffer's width and height into a half-float target, with no depth test, and
   writes four numbers a pixel: the sunlight and the skylight the cloud sends toward the eye (each per unit of the
   color it will take), the share of it the haze leaves, and the opacity, premultiplied.
2. The composite draws into the scene at the depth where the ray enters the slab (just ahead of the camera inside
   it), so buildings in front of the layer hide it and the layer hides the city beyond it. It reads the target over
   2 x 2 of its pixels (which smooths the step jitter), turns the numbers into the style's colors, and leaves the
   frame's alpha (a drawn style's element ids) as it was.

A quarter of the pixels pays for the light march. The view in a drawn style, Standard with the focal blur, and
Standard drawn straight to the screen all read the same target at `gl_FragCoord / drawing buffer`.

**Noise.** One 64³ RG8 texture with mipmaps, made on the layer's first draw, as TASK-511's was (about 0.25 s once,
measured in Node): value noise (red) and inverted Worley noise (green), three octaves each, both tileable. The coverage
field reads a slice of the red channel over a 12 km tile; the shape reads both channels over 3.2 km (cells 200 to
800 m); the billows read the Worley channel over 1.8 km (cells 110 to 450 m). Each fetch takes the mip level of the
pixel's footprint at its distance. The coverage field is read 5 km off its own origin (4 km along x, 3 km along
z): its deepest trough lay under the world's origin, the middle of the cities' first views, so no cloud was over the
city.

**Shape.**

- Cumulus: the coverage field is thresholded at its (1 − cover) quantile, so the layer covers its oktas, and
  stretched to 0 to 1 up to its 99.5% quantile. The shape noise survives where the field times a height allowance
  passes it: the allowance rounds off toward the layer's top and in over the lowest seventh, so each cloud is a dome
  on a flat base, taller where the field is deeper, its crown broken into turrets by the noise. The Worley billows
  eat the edges (the thin parts most): billowy above, wispy at the base. They fade out where the steps grow longer
  than their cells (100 to 180 m: 5 to 9 km away along the layer), where they would shimmer.
- Stratocumulus and nimbostratus: the deck's thickness is the field's cells mixed with the shape's lumps. Its base
  rises up to 120 m over the shape's troughs; its top falls by up to half its depth where it is thin, so the deck
  thins (and lets more light through) but never breaks. The density ramps over 60 m from the base (a firm
  underside) and over a third of the depth (80 to 300 m) from the top, which the billows break into lumps.

**Steps.** Up to 48 a pixel (16 before, at full resolution), growing with the distance as a pixel's footprint does
(40 m, or 2% of the distance; 30 m in a deck) but at least 16 through the slab (a camera high above looks straight
through it), 1.6 times longer through clear air between cumulus, stopping once the cloud is 98% opaque. An interleaved-gradient jitter starts each pixel at its own fraction of a step.

**Light, per sample.**

- Sun: three samples of the field and its lumps along the sun (50, 150 and 350 m; no billows), so the turrets shade
  one another, Beer-Lambert at a third of the
  extinction for the light scattered many times, plus a second, weaker octave at a fifth of that again (Wrenninge's
  octaves), with a Henyey-Greenstein lobe (g = 0.7, over a flat part) for the silver lining toward the sun, and,
  seen away from the sun, darker thin edges (Schneider's "powder"). The sun's color and level are the clear day's
  sun above the layer, as TASK-511 had it.
- Sky: cumulus take the sky's light less the cloud above (tops bright, bases about a third), plus a little bounce
  from the ground at their base. A deck's base takes the two-stream diffuse transmittance 1 / (1 + 0.75 (1 − g) τ)
  (g = 0.85) through the cloud above it, relative to the deck's mean and squared and a half (2.5) for contrast, so on
  average the base is as bright as the sky below it (the light that came through it) and its thick lumps darker,
  its thin ones lighter. Within 300 m of its top the deck takes the clear sky's light over it instead (half the
  overcast's below), as the sun's, scattered, takes over: seen from above the deck is white without glaring.
- Haze: TASK-511's Koschmieder haze, but over the haze's mean density along the path, which thins upward with a
  scale height of 1,200 m (a city's mixed layer). A deck at 600 to 700 m now keeps its lumps near the horizon; with
  uniform haze they faded to the horizon's gray within a few kilometers. The layer stops where the haze leaves 1% of
  the contrast along a path to its base.

**Time of day.** The colors follow the scene's light: golden-hour tops take the low sun's color, bases the sky's,
and at night the sun's light is gone. In the model city the city's light falls on the bases at night (warm,
proportional to the artificial light and to the cover), so an overcast night over a lit city has a warm, lit deck.

## Per style

| Style | Clouds |
| --- | --- |
| Standard | Physical: the sun's and the sky's light as above, tone-mapped with the scene; far clouds fade into the horizon. |
| Model city | Physical, under the style's own tone curve and warm grade, which carry them into its warm palette; the city's glow on the bases at night; far clouds fade into the style's horizon (it takes TASK-510's CIE sky). |
| Diorama | Soft gray: a quarter of the sun's light moved into the sky's (less contrast between the lit and shaded sides) and most of the color taken out. |
| Low poly | Soft: as the diorama, with less of the color taken out. |
| Cartoon | Toon: three flat tones by how lit the cloud is (the shade bluer, as the style's), and a crisp edge without an outline. |
| Line | Ink: the cloud is paper (the style's sky) with an ink outline where its opacity crosses a half; no shading. |

In the drawn styles without the CIE sky (all but the model city), the haze fades the clouds into the style's own sky
behind them, from its horizon at the screen's lower third to its zenith at the top, as `style-pass.ts` draws it; the
farthest clouds also thin out, as TASK-511 had it, so they meet that sky without an edge.

## A layer the camera can rise above and enter (round 2)

**The camera's range.** The orbit runs from 10 m to 40 km from the subject (`MapControls`, `scene.ts`), at 10 to 85
degrees of pitch: a camera can stand some 40 km above the city, far above every layer. The layers keep TASK-511's
heights by genus, independent of the camera: cumulus 1,000 to 1,700 m (partly cloudy), stratocumulus 700 to 1,100 m
(overcast), nimbostratus 600 to 2,600 m (rain) and 500 to 2,000 m (snow), typical of each genus (WMO International
Cloud Atlas).

**From above.** Round 1 drew the layer looking down only beyond the camera's distance to the subject (TASK-511's
rule), so a camera above it saw few clouds or none. Now each pixel's ray is clipped to the slab wherever the camera
is, and the composite takes the slab's depth: from above, the clouds lie over the city, lit on top, with the ground
through the gaps; from below, buildings stand in front of them. The march takes at least 16 steps through the slab,
so the layer keeps its form seen from straight above, and the billows fade by the step's length instead of the
distance, so a camera 8 km up still sees cauliflower tops.

**Inside.** In the layer the cloud clears round the camera: the density fades from nothing a third of the clear
radius out to full at the radius, 0.8 of the camera's distance to the subject (400 m to 4 km). The subject shows
through the cloud the camera is in, and the rest of the layer stays. Outside, the clear sphere shrinks by the camera's
height above the layer (or below it): it reaches into the layer less and less and is gone at half its radius off, so
nothing pops as the camera crosses the base or the top (`clearRadius`, tested continuous). An altitude sweep across
the partly cloudy and the overcast layers (Lübeck, 900 to 2,300 m and 600 to 1,500 m, 45 degrees) shows the layer
coming back smoothly on either side.

**The drawn styles** draw their outlines, occlusion, haze and night air in a pass over the finished frame, from its
depth and element ids: over a cloud in front of the city they drew the city's outlines on the cloud. That pass now
restores, where a cloud lies in front of the surface (the slab's entry nearer than the surface), the color the
cloud was drawn in, by the cloud's opacity (`StylePass.setClouds`; off with the clouds off). The grade and tone curve
still take the cloud.

**Rain and snow** fall below the top of their cloud only (`fallsAt`): a camera above the deck no longer sees streaks
round it.

## Cost (round 1)

`bench/model-city-fx.ts` (3D, canvas 1920 x 1080, Chromium on the GPU without vsync, RTX 5070 Laptop), Balanced,
the six variants this branch adds: Standard and the model city under partly cloudy with the cloud layer off and on,
and under rain with it on. Each run takes the median of 4 rounds; before (269a65d7) and after alternate, three
before runs and two or three after (two after runs of the first framing and the Lübeck oblique view failed the
bench's own check, one render short of 240 frames, and were dropped). Milliseconds a frame, means of the runs.

The march now runs inside the view's GPU timer (`Clouds.draw`, called in the timed draw): it renders to its own
target before the scene, and outside the timer it would not have been counted.

GPU time:

| View | Runs before / after | Standard partly cloudy: layer on − off | Model partly cloudy: layer on − off | Standard rain with clouds | Model rain with clouds |
| --- | --- | --- | --- | --- | --- |
| Lübeck first framing (zoom 0.46, pitch 55) | 3 / 2 | −0.04 → −0.07 | +0.15 → +0.13 | 0.64 → 0.58 | 2.54 → 2.63 |
| Munich first framing (zoom 0.7, pitch 55) | 3 / 2 | −0.01 → +0.02 | +0.56 → +0.30 | 0.71 → 0.59 | 2.84 → 2.35 |
| Lübeck oblique (zoom 1, pitch 15) | 3 / 2 | +0.05 → −0.01 | +0.18 → +0.15 | 0.80 → 0.70 | 3.09 → 2.72 |
| Munich oblique (zoom 1, pitch 15) | 3 / 3 | −0.02 → +0.01 | +0.39 → +0.19 | 0.61 → 0.61 | 2.54 → 2.20 |
| Lübeck low (zoom 2.5, pitch 10) | 3 / 3 | −0.17 → −0.13 | +0.14 → +0.23 | 0.67 → 0.65 | 3.79 → 3.32 |

Frame time (CPU and GPU, as the page sees it):

| View | Standard partly cloudy: layer on − off | Model partly cloudy: layer on − off | Standard rain with clouds | Model rain with clouds |
| --- | --- | --- | --- | --- |
| Lübeck first framing | −0.00 → +0.05 | +1.42 → +0.84 | 0.60 → 0.70 | 0.75 → 0.83 |
| Munich first framing | +0.01 → +0.05 | +1.31 → +1.12 | 0.78 → 0.74 | 1.78 → 1.41 |
| Lübeck oblique | +0.01 → +0.11 | +2.10 → +1.29 | 0.62 → 0.69 | 0.85 → 0.83 |
| Munich oblique | +0.04 → +0.04 | +1.20 → +0.37 | 0.74 → 0.83 | 1.13 → 0.98 |
| Lübeck low | −0.02 → +0.03 | +2.43 → +1.67 | 0.58 → 0.65 | 0.93 → 0.81 |

The layer costs about what TASK-511's did, or less: the full-resolution march of 16 steps becomes a quarter of the
pixels at up to 48 steps with three light samples each, and the composite is four texture reads. In Standard the
difference is within the runs' spread (about ±0.1 ms GPU between runs of the same variant); in the model city the
layer's GPU cost fell from 0.14 to 0.56 ms to 0.13 to 0.30 ms. Variants without the layer did not move, as
expected. The cloud layer stays off in every preset, as before; Balanced's cost is unchanged.

The noise texture is made on the layer's first draw, as before, now at 64³ with two channels: about 0.25 s once
(measured in Node), the first time a viewer turns the clouds on.

## Cost (round 2)

The same benchmark and variants against round 1 (0a704ffd), alternating, three runs before and two after, with two
views added: Lübeck with the camera in the cumulus (zoom 0.5, pitch 30: 1.3 km up) and above the layers (zoom 0.3,
pitch 55: 3.6 km up). At 1920 x 1080 Lübeck's first framing stands 2.3 km up (above the cumulus, in the
nimbostratus) and Munich's 1.5 km (in both). GPU ms a frame, means of the runs:

| View | Standard partly cloudy: layer on − off | Model partly cloudy: layer on − off | Standard rain with clouds | Model rain with clouds |
| --- | --- | --- | --- | --- |
| Lübeck first framing (zoom 0.46, pitch 55) | −0.04 → +0.02 | +0.11 → +0.25 | 0.59 → 1.25 | 2.43 → 2.76 |
| Munich first framing (zoom 0.7, pitch 55) | −0.04 → +0.02 | +0.40 → +0.29 | 0.51 → 1.01 | 2.49 → 2.73 |
| Lübeck oblique (zoom 1, pitch 15) | −0.07 → −0.02 | +0.24 → +0.40 | 0.76 → 0.75 | 3.15 → 3.14 |
| Munich oblique (zoom 1, pitch 15) | −0.02 → +0.04 | +0.32 → +0.22 | 0.61 → 0.58 | 2.42 → 2.39 |
| Lübeck in the cumulus (zoom 0.5, pitch 30) | −0.08 → +0.00 | +0.22 → +0.05 | 0.60 → 0.92 | 2.52 → 2.48 |
| Lübeck above the layers (zoom 0.3, pitch 55) | −0.02 → +0.07 | +0.14 → +0.05 | 0.49 → 0.97 | 2.25 → 2.36 |

The cumulus layer costs what it did, within the runs' spread (±0.1 ms in Standard, ±0.2 ms in the model city), from
below, in and above it. A camera in or above the rain's deck now draws the deck it was skipping (round 1 drew nothing
nearer than the subject looking down): Standard's frame takes 0.3 to 0.7 ms more GPU there, the model city's 0.1 to
0.3 ms, at 1920 x 1080. A first version cost 1.1 ms in the deck; deep in a deck (more than 400 m under its top) the
sun's samples now take the deck's density instead of three fetches, which halved that with no visible change (at
most 7 levels in 2 pixels of 12 pictures). The frame times did not move beyond the runs' spread. The layer stays off
in every preset.

## Frame time (round 3)

On the merged branch (e3d58f54) the benchmark showed the model city's whole-city frame about 1 ms longer with the
layer on (Lübeck partly cloudy 1.28 → 2.32 ms, rain 0.86 → 1.59 ms) while its GPU time rose only 0.3 to 0.4 ms. The
layer does not take that millisecond: the benchmark timed the variant without it at the wrong moment.

- **The frames ran ahead of the GPU.** After a change that stalls the view (a new style's programs and extras), the
  GPU's queue is empty, and for about half a second the main thread's draws fill the command buffer at its own pace
  (about 1.1 ms a frame in Lübeck). Then the GPU's pace holds them back: the main thread waits on the buffer
  (`CommandBufferHelper::WaitForAvailableEntries` and `WaitForGetOffset`, 50 to 60% of its time in a trace), the GPU
  process is busy 95% of the time, and the frame settles at the GPU's time (about 3 ms). Watched after a switch from
  Standard, with the model city already shown and the same draws: 1.1, 1.6, then 3.0 to 3.7 ms a frame within 0.75 s.
- **The variant without the layer came first after the Standard base.** The benchmark sets each variant, waits 10
  frames and times 40 + 240, so the first model city variant of each round was timed in that half second, and the
  ones after it were not. With the layer on and off in turn after one switch, the variants timed in that half second
  were fast (0.9 to 1.2 ms, on or off) and the later ones slow (2.9 to 4.4 ms, on or off). With a plain model city variant timed first
  (`--only model,modelCloudy,modelCloudyClouds`), the layer's off and on frames matched (2.10 and 2.07 ms, 3.11 and
  2.59). A frame shorter than its GPU time (1.20 ms against 3.06) was the sign.
- **Fix: the benchmark draws every frame for 1.5 s after setting a variant** (`bench/model-city-fx.ts`, `hold`), so
  each is timed at its own pace. The frame times then match the GPU times in every variant. Munich, five rounds:
  partly cloudy 2.91 → 2.84 ms with the layer, rain 2.87 → 3.03. Lübeck varied by round between about 3 and 6 to 7 ms
  for every variant (another program on the GPU); in the quiet rounds partly cloudy went 3.33 → 3.28 and
  3.19 → 3.01 ms.
- **What the layer costs in the frame.** Each part of the layer turned off in turn, after the same 1.5 s, Lübeck,
  medians of four rounds: off 3.15 ms, on 3.21, without the march 3.09, without the composite 3.22, without either
  3.13, without the drawn style's cloud test 3.28. All lie within the runs' spread (about ±0.1 ms); the layer's cost
  is its GPU time, 0.3 to 0.4 ms at most. Its main-thread time is too small to see (the frame's draw takes 1.1 ms on
  or off), and it reads nothing back from the GPU.
- **One clear less.** The march cleared its target, and the renderer cleared it again in the render (three.js clears
  when `autoClear` is on); it now clears once.

## Layers aloft and their motion (round 4)

**Layers.** `Weather.clouds` stays the low layer (the one rain falls from, plumes rise to and the haze's cover
reads); `Weather.aloft` adds the middle and high layers above it, lowest first (`cloudLayers` lists both). Each genus
lies in its étage of the WMO International Cloud Atlas (low below 2 km, middle 2 to 7 km, high 5 to 13 km, under a
mid-latitude tropopause near 11 km):

| Preset | Low | Aloft |
| --- | --- | --- |
| Clear (2027-01-01) | cumulus 1,250 to 2,050 m, 2 oktas | none |
| Partly cloudy | cumulus 1,000 to 3,500 m (round 5), 3.5 oktas | altocumulus 5,000 to 5,300 m, 2 oktas; cirrus 8,500 to 9,700 m, 2 oktas |
| Overcast | stratocumulus 700 to 1,500 m (round 5) | altocumulus 3,200 to 3,700 m, 5 oktas (seen from above the deck) |
| Rain | nimbostratus 600 to 2,600 m | the front's cirrostratus 7,000 to 8,500 m, 7 oktas |
| Snow | nimbostratus 500 to 2,000 m | cirrostratus 6,500 to 7,700 m, 6 oktas (winter's lower tropopause) |

Fog has none. The scene's light, the haze's cover, the plumes' lid and the rain's top read the low layer
as before; to the first three Clear's few clouds count as none (`cloudyLayer`).

**One march, every layer.** The march loops over up to three slabs in the order the ray meets them (a ray up: lowest
first; down: highest first; the ones on the camera's other side it misses), with one transmittance through all of
them, so a cumulus hides the altocumulus behind it. Each layer has its own steps (48 for cumulus and decks, 24 for
altocumulus, 12 for cirrus), clearing round the camera and far limit; a high layer reaches twelve times its top
(some 115 km for cirrus), so it comes within about 4 degrees of the horizon instead of stopping at 30 km. The
composite takes the depth of the nearest slab the ray enters; the style pass, the lowest base and highest top.

- Altocumulus: the cumulus's heaped shape at a grain of 0.3 (the shape's and the billows' tiles 960 m and 540 m),
  over a 9 km coverage field, so the field makes patches and the noise breaks them into cloudlets 60 to 250 m
  across. Far along the layer its steps grow longer than the cloudlets: the shape noise is read as coarse as half a
  step there, so it blurs instead of banding. With a 2.4 km field the patches repeated as a visible lattice.
- Cirrus: optically thin ice (extinction 0.0015 per m, an optical depth of about 1 through the layer), filaments of
  noise stretched some ten times along the wind's heading aloft, from two readings whose tiles across the wind
  (2.3 km and 830 m) do not divide (one 750 m tile made a regular comb). No march toward the sun: the sun's light
  scattered once with an ice crystal's forward lobe (g = 0.8), and the sky's from all round.
- Each layer reads the noise turned by its own angle and from its own place along the third axis, so the layers'
  tiles do not line up and they are not copies of one another.
- Mip levels: the coverage field is read at the level of the pixel's footprint (it was always level 0, which
  aliased into streaks at a fine tile).

**Shade from above.** At each sample the sun's light is taken through every layer above: its coverage where the
sun's ray crosses its middle, through its depth at a third of its extinction, as the march toward the sun does
within a layer. An altocumulus patch darkens the stratocumulus deck below it; the cirrus shield greys the low layer a
little.

**City glow.** The model city's light on the bases at night falls off with the square of a layer's height over the
low layer's.

**Motion** (`windAt`, `layerDrift`, `coverageZ`; driven by the simulation's clock, as before):

- Wind with height: from the roof wind (taken at 10 m), by the power law with Hellmann's exponent 1/7 to 1 km (about
  1.9 times the surface wind), veering 25 degrees clockwise across that boundary layer (the Ekman turn of the
  northern hemisphere), then 3 m/s more per km (the mid-latitudes' thermal wind). Partly cloudy's breeze of 5 m/s
  carries the cumulus at about 9.6 m/s, the altocumulus at 18 and the cirrus at 34, each toward its own heading, so
  the layers slide past one another. Each layer drifts with the wind at its middle.
- Growth and decay: each coverage field moves through the noise's third axis by a quarter of the tile (the coarsest
  octave's cell) a lifetime: cumulus 20 minutes, altocumulus 30, decks and cirrus an hour (fair-weather cumulus live
  some 10 to 30 minutes). Cells swell (a deeper field makes a taller dome), then shrink and vanish where they stand,
  while new ones form. The threshold for a layer's oktas is now the quantile over the whole volume, so the cover
  holds over time: over the field's life it is the layer's oktas; at any moment within an okta and a half, as the
  cells come and go. The fields are tileable along that axis, so a layer's growth repeats after four lifetimes (its
  drift does not).
- Updraft: the shape noise rises through a heaped cloud at 1.5 m/s in cumulus (0.3 m/s in altocumulus and decks), the
  billows twice as fast, so the turrets boil and the edges churn.

At ×1 the clouds drift visibly and change shape over a few minutes; at the fast speeds a cumulus field renews within
seconds.

**Cost.** GPU ms a frame by the view's timer (`data-gpu-time`, 200 frames after 1.5 s of continuous drawing), Lübeck,
canvas 1920 x 1150, main (48d2a1d7) and this branch alternating, three runs each, means. `bench/model-city-fx.ts`
failed its own check (one render per captured frame: 145 of 240) on both builds alike on this machine, so the timer
was read directly. The GPU was shared with other work: the model city's frames varied by 2 to 5 ms between runs of
the same variant and are not reported, nor the first framing (no timed frames with the clouds off).

| View (zoom, pitch) | Standard partly cloudy: clouds on − off | Standard rain, clouds on |
| --- | --- | --- |
| Street (2.5, 10) | +0.05 → +0.28 | 0.58 → 0.87 |
| Between the cumulus and the altocumulus, 2.3 km up (0.14, 12) | +0.53 → +0.83 | 1.49 → 2.01 |
| 26 km up (0.035, 50) | +0.59 → +1.08 | 0.94 → 1.54 |

The layers aloft cost some 0.3 to 0.5 ms more than the single layer did: the march goes through two more slabs
(altocumulus 24 steps, cirrus 12) and every sample below an upper layer reads its coverage for the shade. The spread
between runs of one variant was about ±0.3 ms, so these are rough.

**Checks** (`clouds.test.ts`): each preset's layers lie in their étages, lowest first, without overlap, below 11 km;
the wind is the roof's at 10 m, about twice it at 1 km and veered 25 degrees, rising steadily above; the layers'
drifts grow with height toward the veered heading; every layer's cover holds within an okta and a half over four
lifetimes; the field a minute later is nearly the same (correlation above 0.9) and a lifetime later unrelated (below
0.3), and two layers' fields are unrelated. Pictures (local, not committed): Lübeck in Standard and the model city,
partly cloudy, overcast and rain, from the street, 1.1 km, 2.3 km (between the cumulus and the altocumulus), 6.9 km
and 26 km up, and the same street view at 07:00, 07:02:33 and 07:05:04.

## A field that does not repeat, and towers (round 5)

**What repeated.** Every layer's placement came from one 64³ texture read over a tile (12 km for cumulus, 9 km for
altocumulus), and its growth from moving through the texture's third axis, which wraps: from above, or looking along a
layer, the same clouds came back at the tile's spacing, and a layer's life repeated after four lifetimes.

**A weather map from procedural noise** (`cloud-field.ts`). Gradient noise whose lattice gradients come from a hash of
the lattice point (pcg3d, Jarzynski and Olano 2020), so it has no period: octaves 2.03 times finer each (not 2, so no
two octaves' lattices line up), over the plane and time together (a finer octave also changes faster, as small
features come and go faster), on a plane warped by a broader noise, so cells take irregular, merging forms. Evaluating
it at every sample of the march would cost tens of noise lookups a sample, so a pass makes it into a 512² half-float
map round the camera whenever the time changes or the camera moves 20 m: a texel per point of the plane mapped onto a
disc, d / (|d| + 20 km), 78 m a texel near the camera, 160 m at 20 km, 630 m at 60 km, as a pixel's footprint grows.
Its channels: each layer's coverage, in that layer's own drifted frame, and the low layer's tallness. The same field is
written in TypeScript for the thresholds (the (1 − cover) quantile of its values over a wide stretch of plane and
time) and the tests. The layers have their own seeds; at most three layers now (the map's fourth channel is the
tallness).

The 3D texture stays for the shape and the billows, but the shape is read twice, the second reading turned 34 degrees
and 1.41 times finer, so its tiles never line up; within a cloud the noise no longer shows a period.

**Height.** The cumulus layer runs from its base at the lifting condensation level, 1,000 m, to 3,500 m, and each
column rises through a share of it set by the tallness field: a fifth (450 m, humilis) for the lower 45% of its values,
the whole layer (congestus some 2.5 km deep) at its 97% quantile, by the 1.5th power between, so most clouds stay low
and few tower (`clouds.test.ts`: 45% or more under 700 m, 5 to 20% over 1.5 km). The tallness field's cells are 4 to 8
km, wider than a cloud: a stretch of sky shares its height (a field of humilis here, a cluster of congestus there) and
a tower's top is level. With cells the size of a cloud (2 km, a first try) each top followed the field like a hill and
the towers came out as cones. Within a column the density's allowance holds through its lower two thirds and rounds
off over the top third (1 − y³ of the column's height y), so a tower has steep sides and a rounded head for the noise
to break into turrets; the column falls only near the cell's edge. Stratocumulus is 800 m deep (700 to 1,500 m) and a
deck's top rises with the tallness by up to a quarter of its depth, so its turrets vary. The altocumulus moved above
the tallest cumulus, to 5,000 m.

**Volumetric variety** (the reference: a field of cumulus at many heights under a shelf, lit tops, dark flanks and
crevices). A finer billow (Worley cells of 40 to 170 m) joins the coarse one within 2 to 3 km, the cauliflower within
the cauliflower; the sun's light in a cumulus takes a fourth sample, 800 m along the sun, so a tower shades the cloud
beside and below it; the sky's light under a column falls with the column above (a tower's base is dark, a humilis's
bright). Rays through the deep layer take at least 32 steps through it (16 before), and where a step is long the
density rises from the surface more softly and the shape noise is read as coarse as a third of the step: a first try
cut the towers' sides into terraces, seen from above.

**Cost.** GPU ms a frame by the view's timer, Lübeck, Standard, partly cloudy at 13:00 on 20 June, canvas 1920 x 1150,
round 4 (5d5b944f) and this round alternating, three runs each, means; the street view, timed first after the page
loaded, gave meaningless numbers on both and is left out:

| View (zoom, pitch) | Round 4: clouds on − off | Round 5: clouds on − off |
| --- | --- | --- |
| Among the cumulus, some 3 km up (0.07, 10) | +0.18 | +0.32 |
| 6.9 km up (0.06, 25) | +0.18 | +0.38 |
| 26 km up (0.035, 50) | +0.26 | +0.47 |

About 0.15 to 0.2 ms more: the weather map's pass (512² texels, a few hundred thousand noise lookups) and the march's
second shape reading, fourth light sample and longer path through the deeper layer.

**Checks** (`clouds.test.ts`): every layer covers its oktas within an okta and a half at any moment and within a
quarter over four lifetimes; no shift of the field up to 300 cells (780 km for cumulus) correlates with it above 0.6 (a
tiled field comes back whole at its tile); a minute later the field is nearly the same (above 0.9) and a lifetime later
unrelated (below 0.3), and two layers' fields are unrelated; the tallness spreads the tops as above, and toward a cell's
edge a column falls to nothing. Pictures (local): partly cloudy from the street, 1.1, 3, 6.9 and 26 km up and straight
down, at 13:00 and 20:15 in June; overcast and rain from above the deck; the model city.

**Limits.** From the street the towers' heads show only near the top of the view (the pitch stops at 10 degrees). The
cumulus seen from close inside the clearing round the camera are soft. A congestus is 2.5 km deep at most: no
cumulonimbus, no anvils.

## Checks

- `npm run check` (types, lint, format, 2,989 unit tests, build) passes, after round 2 as after round 1. `src/render3d/clouds.test.ts` (new): both
  noises tile; a cumulus layer covers its oktas and a deck the field's middle 80%; the haze's mean density along a
  path; each style's colors (Standard's sun outshines its sky and has no glow; the model city's night glow is warm
  and off by day; the diorama is grayer and softer than Standard; cartoon is toon, line is ink).
- Clear weather, and Low under rain and partly cloudy (clouds off), are unchanged: Lübeck and Munich in Standard, the
  model city and the diorama, 1280 x 800, before and after rendered twice each. The second renders of base and
  branch match exactly; every other pair differs by at most 1 level in a few dozen pixels (11 levels in 14 pixels
  of one picture), as much as two renders of the same build differ from each other.
- `tests/e2e/V511-weather.spec.ts` fails at its first check on this branch and on its base alike (a saved Low reads
  as Custom). With Low chosen in the panel first (a local copy, not committed), it passes through Balanced and every
  preset with the clouds on, and stops where it expects the Clouds switch disabled in the diorama: the branch's base
  turned the weather on in every style (24de1fa0), and the spec predates it.
- The benchmark's own check (one render per captured frame) failed in two of the branch's twelve runs, one render
  short of 240; the march is a render to its own target inside the frame's one, and the other ten passed.
- Round 2's tests (`clouds.test.ts`): in the layer the clearing is 0.8 of the distance to the subject, 400 m to
  4 km; it has no step at the base or the top, shrinks steadily above the layer and is gone half its radius off;
  the rain falls below the top of its deck, not above it.
- Round 2, clear weather and Low (rain and partly cloudy) against round 1, the same ten pictures rendered twice
  each: equal, or at most 1 level in 10 pixels, as between two renders of either build.
- Round 2, `V511-weather.spec.ts` as in round 1: it fails at its first check, as on its base; the local copy that
  chooses Low first passes to the same diorama check.

## Pictures

Not committed (comparison renders stay local). Round 1, before and after, 1280 x 800, Lübeck and Munich: partly
cloudy at noon and golden hour, a low aerial toward the horizon, overcast, rain, a street-level view up, an overcast
night, and the drawn styles. Round 2, before and after: a camera below, in and above the partly cloudy, overcast and
rain layers, Standard and the model city, Lübeck and Munich, the diorama, and 8 km up; and the altitude sweeps.

## Limits

- The camera's pitch stops at 10 degrees, so a street-level view sees the sky only to 12.5 degrees above the
  horizon; the clouds overhead never show. The decks' form reads best in the low aerial views.
- No cloud shadows on the ground.
- The city is modelled to its extent only: from above, the clouds beyond it lie over the haze's plain color.
- Inside a deck the clear sphere shows the subject through the cloud below; elsewhere a deck 2 km thick is white.
- Seen from within a kilometer or so the clouds are soft: the billows' cells are 110 m and more, and the steps 40 m.
- Standard's night has no city glow on the bases (the model city's only); its night clouds are dark on a dark sky.
- In the model city's overcast and rain the deck is low in contrast against the style's beige sky.
- The billows fade out beyond 5 to 9 km and the far clouds take larger steps: near the horizon they are smoother
  and their edges a little dithered.
- The march runs whenever the view draws with the layer shown; the rain's continuous redraw keeps it running.
- Seen from the street, the cirrus are faint: the pitch stops at 10 degrees, and they show only near the top of the
  view, through the haze.
- From high above, the cirrus are faint against the clouds below them, as thin ice is.
- The shade from above samples each upper layer once, at its middle, without its lumps: an upper layer's shadow on a
  lower one is soft.
- Layers are flat slabs on a flat earth; a layer's far limit, not the earth's curve, ends it near the horizon.
- Something between two layers, seen through a gap in the nearer one (an aircraft above the cumulus), is drawn
  behind the farther layer's cloud: the composite takes the depth of the nearest slab, not the cloud's.
