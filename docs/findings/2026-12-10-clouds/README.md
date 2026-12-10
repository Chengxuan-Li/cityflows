# Volumetric clouds with form

Branch `claude/mc-clouds`, from `claude/model-city-style` (269a65d7). Owner, after the rain and partly cloudy views
where the sky read as a flat gray sheet or faint haze: "also volumetric clouds." TASK-511's cloud layer
(`docs/findings/2026-12-09-511-weather/`) is redrawn so the clouds show their form from the app's usual cameras: lit
tops and gray bases, self-shadowing, a silver lining toward the sun, cauliflower edges on cumulus, and a lumpy deck
with darker bases and lighter breaks under overcast and rain. The weather presets, the layers' heights and the
switches are TASK-511's, unchanged; the clouds stay off in every preset.

All of it is in `src/render3d/clouds.ts`. `scene.ts` passes the renderer to `Clouds.update` and the style's sky
to `Clouds.setStyle`; `style-pass.ts` exposes its sky colors (`skyColors`, which replaces the `horizon` getter).

## Design

**Two passes.** The layer is still raymarched from its two boundary planes, drawn as rings round the camera (the
base from below, the top from above, both from inside), with TASK-511's fades near the camera.

1. The march draws the rings at half the drawing buffer's width and height into a half-float target, with no depth
   test, and writes four numbers a pixel: the sunlight and the skylight the cloud sends toward the eye (each per
   unit of the color it will take), the share of it the haze leaves, and the opacity, premultiplied.
2. The composite draws the same rings into the scene with its depth test (so buildings hide the layer), reads the
   target over 2 x 2 of its pixels (which smooths the step jitter), and turns the numbers into the style's colors.

A quarter of the pixels pays for the light march. The view in a drawn style, Standard with the focal blur, and
Standard drawn straight to the screen all read the same target at `gl_FragCoord / drawing buffer`.

**Noise.** One 64³ RG8 texture with mipmaps, made on the layer's first draw, as TASK-511's was (about 0.25 s once,
measured in Node): value noise (red) and inverted Worley noise (green), three octaves each, both tileable. The coverage
field reads a slice of the red channel over a 12 km tile; the shape reads both channels over 3.2 km (cells 200 to
800 m); the billows read the Worley channel over 1.8 km (cells 110 to 450 m). Each fetch takes the mip level of the
pixel's footprint at its distance.

**Shape.**

- Cumulus: the coverage field is thresholded at its (1 − cover) quantile, so the layer covers its oktas, and
  stretched to 0 to 1 up to its 99.5% quantile. The shape noise survives where the field times a height allowance
  passes it: the allowance rounds off toward the layer's top and in over the lowest seventh, so each cloud is a dome
  on a flat base, taller where the field is deeper, its crown broken into turrets by the noise. The Worley billows
  eat the edges (the thin parts most): billowy above, wispy at the base. They fade out between 5 and 9 km, where they
  would shimmer.
- Stratocumulus and nimbostratus: the deck's thickness is the field's cells mixed with the shape's lumps. Its base
  rises up to 120 m over the shape's troughs; its top falls by up to half its depth where it is thin, so the deck
  thins (and lets more light through) but never breaks; the density ramps over 60 m from either face.

**Steps.** Up to 48 a pixel (16 before, at full resolution), growing with the distance as a pixel's footprint does
(40 m, or 2% of the distance; 30 m in a deck), 1.6 times longer through clear air between cumulus, stopping once
the cloud is 98% opaque. An interleaved-gradient jitter starts each pixel at its own fraction of a step.

**Light, per sample.**

- Sun: three samples of the field along the sun (50, 150 and 350 m; no billows), Beer-Lambert at a third of the
  extinction for the light scattered many times, plus a second, weaker octave at a fifth of that again (Wrenninge's
  octaves), with a Henyey-Greenstein lobe (g = 0.7, over a flat part) for the silver lining toward the sun, and,
  seen away from the sun, darker thin edges (Schneider's "powder"). The sun's color and level are the clear day's
  sun above the layer, as TASK-511 had it.
- Sky: cumulus take the sky's light less the cloud above (tops bright, bases about a third), plus a little bounce
  from the ground at their base. A deck's base takes the two-stream diffuse transmittance 1 / (1 + 0.75 (1 − g) τ)
  (g = 0.85) through the cloud above it, relative to the deck's mean and squared and a half (2.5) for contrast, so on
  average the base is as bright as the sky below it (the light that came through it) and its thick lumps darker,
  its thin ones lighter.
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

## Cost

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

## Checks

- `npm run check` (types, lint, format, 2,980 unit tests, build) passes. `src/render3d/clouds.test.ts` (new): both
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

## Pictures

Not committed (comparison renders stay local). Before and after, 1280 x 800, Lübeck and Munich: partly cloudy at noon
and golden hour, a low aerial toward the horizon, overcast, rain, a street-level view up, an overcast night, and the
drawn styles.

## Limits

- The camera's pitch stops at 10 degrees, so a street-level view sees the sky only to 12.5 degrees above the
  horizon; the clouds overhead never show. The decks' form reads best in the low aerial views.
- A camera inside or above the cumulus layer looking down sees clouds only beyond its distance to the subject
  (TASK-511's rule): a high first framing shows few or none.
- No cloud shadows on the ground.
- Standard's night has no city glow on the bases (the model city's only); its night clouds are dark on a dark sky.
- In the model city's overcast and rain the deck is low in contrast against the style's beige sky.
- The billows fade out beyond 5 to 9 km and the far clouds take larger steps: near the horizon they are smoother
  and their edges a little dithered.
- The march runs whenever the view draws with the layer shown; the rain's continuous redraw keeps it running.
