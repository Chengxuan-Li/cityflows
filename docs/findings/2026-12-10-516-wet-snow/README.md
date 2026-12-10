# TASK-516: wet and snowy surfaces (2026-12-10)

Owner item of 2026-12-10, on `claude/model-city-style`: "water and snow may accumulate on surfaces
(for water, reflectiveness applies as river, and use noise to control rain water accumulation)
during precipitation". Built on `claude/wet-snow`, cut from 71268317.

**Result.** While rain falls, the paving darkens and puddles gather in the hollows of a noise
relief. The puddles reflect the sky by the river's law (TASK-512) and catch the sun's glint, and
after dark the street lamps' reflections. While snow falls, it settles on roofs, ground, tree
crowns and parked cars, broken up by a drift noise. Roads and walks stay greyer, as if traffic had
cleared them. Both build up after the weather turns and fade after it clears. It works in Standard,
Model city, diorama, low poly and cartoon. Line stays ink on paper. It is on from Balanced up and
off at Low. See "Measured" for the frame costs.

## Method

Code: `src/render3d/wet-snow.ts` holds the rules, the clock and the shader. It is wired into
Standard's Lambert materials through `weatherShader`, into the drawn styles' tails in
`style-looks.ts` (`surfaceWeather`), and into the lamp pools in `lights.ts`. The scene drives it from
`scene.ts` (`updateSurfaces`, `markSurfaces`). The settings are `VisualSettings.surfaceWeather`
(Visual quality, Weather: "Wet and snowy surfaces").

- **Which surfaces.** The kind comes from the drawn styles' element of each mesh
  (`elementOf`). Kinds are road, marking, walk, deck, ground, place, surroundings, building, tree and
  vehicle. Only parked cars count as vehicles. Moving traffic, the apron, aircraft, ground vehicles
  and airfield lights are left out, so airside is unchanged. Water bodies are never weathered.
  The surroundings take water only where their surface is pavement or hard land use (context.ts's
  `surfaceIndex` 4 and 6), and take snow everywhere except on water (the palette's blue).
- **Rules per kind** (`surfaceRules`; puddle share of flat paving when full, wet albedo over dry,
  the share of snow traffic clears):

  | Kind | Puddles | Wet albedo | Snow cleared |
  | --- | --- | --- | --- |
  | road | 12% | 0.55 | 55% |
  | marking | 12% | 0.85 | 55% |
  | walk | 8% | 0.65 | 30% |
  | bridge deck | 6% | 0.70 | 40% |
  | ground, place | none | 0.80, 0.85 | none |
  | surroundings (paved only) | 8% | 0.70 | none |
  | building (flat roofs) | 6% | 0.75 | none |
  | tree, vehicle | none | dry | none |

  A wet porous surface is darker because light caught in the water film scatters back into it
  (Lekner and Dorf 1988). Asphalt, with its dark binder, darkens most.
- **Where water stands.** The noise is a micro-relief of three value-noise octaves (3.5, 1.3 and
  0.45 m; weights 0.5, 0.3, 0.2). Puddles fill its hollows, and the water level rises with the rain,
  after Lagarde (2013). The level for a kind's share comes from the relief's distribution: near
  normal, mean 0.5 and standard deviation 0.133, measured on the JavaScript twin. The quantile uses
  Abramowitz and Stegun 26.2.23, and a unit test checks the coverage. Puddles need flat ground
  (fully within 8 degrees of level, none past 16), and wetting needs ground facing up, so walls stay dry.
  Paving wets from the hollows up and dries back into them. "Low" here means this relief only: the
  map has no drainage, kerb or camber data to put water in the gutters.
- **Reflection.** A puddle reflects as the river does: Schlick's Fresnel for water (F0 0.0201),
  raised toward a mirror on still water (0.7 × exp(−σ²/0.03), the river's perceptual mirror).
  Rain's rings roughen it (σ² 0.003 + 0.05 while it rains), which holds a puddle under rain at about
  a fifth of a mirror. Without that, the overcast sky made the puddles read as snow. The reflected
  colour is TASK-510's `skyColour` in Standard and each style's own sky in the drawn styles. The
  diorama greys and softens its reflections, as it does its water. Cartoon puddles have a hard edge.
  The sun's glint is a GGX highlight with Smith visibility, in Standard's `RE_Direct`, so shadows
  apply. Wet paving keeps a rough sheen: 0.6 of Fresnel's share of the horizon's light and a broad
  glint. Rain's rings are drawn close up only and fade out where a pixel spans more than a few
  centimeters.
- **Sky only, not the reflected scene.** TASK-512's planar reflection mirrors one plane at the
  water's level, cropped to the water on screen, but puddles lie at every height of the city. A
  second planar draw cost +12% at London City while moving (TASK-512), so puddles reflect the sky
  alone. The lamps are the exception (below).
- **Lamps in the wet.** After dark each street lamp's pool quad (an instanced, additive decal)
  reaches out up to three times its radius while the ground is wet. Over the wet paving and puddles
  the lamp head acts as a point light with a GGX highlight, falling off as the inverse square of the
  distance. From a low angle the highlight stretches toward the viewer, as a lamp's reflection does
  on a wet street. The pools are transparent and keep their own shader in every style, so this works
  in Standard and in the drawn styles alike. Lamps 300 to 800 m from the camera keep their plain
  pool, because their reflections would be a few pixels.
- **Snow.** It settles on whatever faces up (fully from about 30 degrees off level, none past about
  60 degrees) by `Weather.snowCover`. A drift noise (2.1 and 0.6 m) breaks it up and fills in as it
  deepens. Fresh snow's albedo is 0.83 to 0.9. Roads and walks get grey slush instead, where traffic
  clears part of it. TASK-513's `snowCover` hook is the input, so a partial cover (for example 0.4)
  draws a partial snowfall.
- **Clock.** Values move linearly in real time toward the weather's target (`surfaceTimes`). Wet
  takes 20 s and dries in 90 s. Puddles take 45 s to fill and 150 s to drain, so the paving dries
  before the puddles. Snow takes 60 s to settle and 120 s to melt, three times faster while rain
  falls. The times are compressed so a viewer sees it happen. A view that opens in rain or snow
  shows it settled. So does a viewer who prefers reduced motion, and so do tests that do not draw
  continuously; rain's rings also hold still then. While values move, the view redraws at 10 Hz at
  most.
- **Clear weather and Low draw the same programs as before.** The code compiles in only while a
  material's `CF_WEATHER` define is set. The scene sets it while anything lies and clears it after.
  The drawn styles' variants copy their source's defines. The drawn styles' code is included only
  under `CF_DRAWN`, which `StylePass` now defines in its variants, so Standard's weather code stays
  out of them. Low turns the switch off.
- **Cheap where it can be.** The noise reads a 64 × 64 lattice texture made in code (one filtered
  fetch per octave; no image files). The sine-hashed noise it replaces cost Standard about 15% of
  its GPU frame in rain. Paving that is soaked (wet above 0.9) skips the relief unless puddles may
  stand on it. Relief octaves finer than about two pixels give way to their mean. The glint stops
  where the light lies more than about 66 degrees off the mirror direction.
  Standard's wet sheen takes the horizon's colour, and only puddles evaluate the whole sky.

## Per style

- **Standard.** Full treatment: wet albedo, puddles, sky reflection, sun glint in the light, lamp
  reflections, and snow.
- **Model city.** The same rules inside the style's own shading. The reflection takes the style's
  sky, and the glint follows the style's HDR (stronger on High).
- **Diorama.** Reflections are grey and soft, as its water's.
- **Low poly.** As Model city, with the style's flat light.
- **Cartoon.** Puddles have a hard edge (a step), in keeping with its cel bands.
- **Line.** Unchanged, by choice: snow on white paper is nothing, and a reflection would add a
  third, photographic layer, as with its water.
- **Places and airside** are unchanged: the 2D map has none of this, and the apron, aircraft and
  ground vehicles are skipped.

## Measured

`bench/model-city-fx.ts` (new variants: `standardRain`, `standardSnow`, `standardNightRain`, `modelRain`,
`modelSnow`, `modelNightRain`, `modelHighRain`, each with an `…Off` twin that has the same weather and
`surfaceWeather: false`). The setup: 3D at 1920 × 1080, Chromium on the GPU (RTX 5070 Laptop, ANGLE
D3D11), reduced motion so the surfaces sit at their full state, 6 rounds. Every round draws every
variant in turn, so each on/off pair shares the machine's drift. Other agents' dev servers were
running on the same machine. Command:

```
node --experimental-strip-types --import ./bench/register.ts bench/model-city-fx.ts <out> --rounds 6 \
  --places london-city-airport,munich --only standardRain,standardRainOff,...,modelHighRain,modelHighRainOff
```

Cost is the median over rounds of (on − off) in the same round, given in ms. It is then shown as a
share of Balanced's clear-day Standard frame (the bench's `base`, the reference TASK-510 and 511 used)
and as a share of the same weather with the surfaces off.

| Variant | LCY GPU | LCY frame | Munich GPU | Munich frame |
| --- | --- | --- | --- | --- |
| Standard, rain | +0.065 ms: 5.5% of base, 12.0% of off | +0.1% | +0.064 ms: 6.3%, 14.1% | +1.1% |
| Standard, snow | +0.018 ms: 1.5%, 3.4% | +5.7% | +0.031 ms: 3.1%, 7.1% | +4.4% |
| Standard, rain at night | +0.058 ms: 4.9%, 10.6% | −1.0% | +0.085 ms: 8.4%, 18.2% | −1.4% |
| Model city, rain | −0.08 ms (noise): 0% | −0.1% | −0.02 ms: 0% | +3.9% |
| Model city, snow | −0.01 ms: 0% | +3.8% | −0.05 ms: 0% | +1.1% |
| Model city, rain at night | +0.21 ms: 8.5% of off | +7.5% | +0.10 ms: 4.5% of off | +3.6% |
| Model city at High, rain | +0.30 ms: 11.6% of off | +2.9% | −0.03 ms: 0% | +4.7% |

Base GPU (Standard, Balanced, clear day): 1.19 ms at London City, 1.02 ms in Munich. Standard in
rain draws only about 0.45 to 0.55 ms of GPU (the overcast drops the sun's shadows). Against that
smaller frame, the surfaces' 0.06 to 0.09 ms is 11 to 18%. Frame time, the 10% rule's measure, stays
within 8% for every Balanced variant (the largest is 7.5%, Model city at night in London City).
**Decision: on from Balanced.** The 10% bar is met against the Balanced frame and in frame time.
It is exceeded only as a share of Standard's already-cheap rain frame, by under a tenth of a
millisecond.

How it got there (Standard, rain, GPU against rain with the surfaces off; noisy, 4 rounds each):

| Step | London City | Munich |
| --- | --- | --- |
| First version (sine-hashed value noise, whole sky on all wet paving) | +20% | +36% |
| Noise from a lattice texture; sheen takes the horizon's colour | +7% | +31% |
| Soaked paving skips the relief; glint stops off its lobe | +8% | +38% |
| Fine octaves fade by pixel size; far lamps keep plain pools (6 rounds) | +12% | +14% |

The second and third rows in Munich were taken with other agents' work on the GPU. Rounds swung
from −14% to +53%.

## Checks

CHECKS

## Gaps

- Puddles reflect the sky, not the scene (see above). Only the lamps' light reaches them.
- Where water stands is noise. There is no drainage, kerb, camber or gutter data.
- Moving vehicles, aircraft and the apron get no snow. Only parked cars do.
- Meshes that appear after the weather turns (parked car models, a style's extras) are found by a
  scan every 2 s, so they can be dry for up to 2 s.
- The rings on puddles move only while the view draws continuously, as the river's waves do.
- Line style is excluded by design.
