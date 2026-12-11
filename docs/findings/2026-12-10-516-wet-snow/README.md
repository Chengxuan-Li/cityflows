# TASK-516: wet and snowy surfaces (2026-12-10)

Owner item of 2026-12-10, on `claude/model-city-style`: "water and snow may accumulate on surfaces
(for water, reflectiveness applies as river, and use noise to control rain water accumulation)
during precipitation". Built on `claude/wet-snow`, cut from 71268317.

**Result.** While rain falls, the paving darkens, and water gathers where it would drain to: in
long puddles along the kerbs and in the inside corners of the carriageway, at the foot of walls and
along the edges of flat roofs, with the odd large puddle in the open. Puddles are dark water showing
the sky, never a white sheet. Wet paving without standing water has no mirror sheen: its grains
break the sun's, the sky's and the street lamps' light into specks. After dark the lamps streak
through the puddles. While snow falls, it covers roofs, ground, grass, tree crowns and parked cars
evenly. It has volume: roofs rise under it, with a lip of snow at the top of the walls under a
flat roof, and low banks lie along the cleared walks and roads. Roads, walks and bridge decks are
cleared, wet and dark, with grey slush along the kerb. Both build up after the weather turns and
fade after it clears. It works in Standard, Model city, diorama, low poly and cartoon. Line stays
ink on paper. It is on from Balanced up and off at Low. See "Measured" for the frame costs.

**Round 2 (owner's review, 2026-12-10).** The first version was too reflective at grazing angles
(wet roads read almost white), its puddles were noise splats that ignored the streets, and its
snow used the rain's mask. This round replaced:

- the noise-only puddles with a drainage map (below), so water follows the streets;
- the wet paving's general sheen with granular specks, and capped and toned the puddles'
  reflection, so wet ground reads darker than dry from every angle;
- the reflections' fade: they give way where a pixel spans more than 0.2 to 0.7 m of ground;
- the snow's drift splats with an even cover, cleared walks and roads, roofs that rise under the
  snow and banks along the cleared paving.

**Round 3 (owner's review, 2026-12-10).** In Model city in snow at dusk near Freiburg's
Stadttheater stop, snow seemed to lie only on the banks beside the walks: the lawns stayed green
with pale blotches, the shrubs and the roofs' props bare. The wet grain's specks were too coarse.
The causes:

- **Meshes the weather never reached.** Snow is given to a material by its drawn element
  (`surfaceKinds`). The Model city's greenery shrubs and its roofs' props (`greenery()` and
  `rooftopProps()`, the drawn styles' extras) are not among the scene's element roots, so they fell
  to "other" and took no snow; nor did street furniture, bus stops or a tram's grass bed. They now
  weather as a tree, a prop and the ground (`weatherKind`), and a drawn style's variant takes its
  source material's kind. A probe of every visible Lambert mesh in that view found nothing else
  that faces up and stays bare, but moving vehicles (by design), level-crossing gear and the
  tunnels' mouths.
- **A slow, blotchy build-up beside banks that are white at once.** The cover grew over 60 s, and
  a 6 m noise thinned it until the cover was nearly complete. At 20 s the lawns were still green with
  pale blotches and the roofs patchy: the owner's picture. The banks are white from the start and
  only grow. The cover is now whole from a third on, the noise breaking only the first tenth, and
  settles in 30 s.
- **Dusk tinted snow green.** Model city's night darkens grass, ground and trees through a green
  tint. Snow on them now takes the stone's cool tint instead.
- **Low poly crowns** held snow only on faces within about 30 degrees of level, so their cones
  stayed green. Crowns and shrubs now hold it whole to about 63 degrees, props to about 45.
- New ground cover and style extras built while it snows take the weather at the next frame, not
  the next 2 s scan.

The grain is now round specks in 4 mm and 1 cm cells, edged by the pixel's size and fading to
their mean where cells shrink under two pixels (below).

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
- **Rules per kind** (`surfaceRules`): where water drains to, the water line when the puddles are
  full (lower holds more; see "Where water stands"), the wet albedo over dry, and whether snow is
  cleared or covers:

  | Kind | Drains to | Water line | Wet albedo | Snow |
  | --- | --- | --- | --- | --- |
  | road | gutters and corners | 0.36 | 0.55 | cleared, slush at the kerb |
  | marking | gutters and corners | 0.36 | 0.85 | cleared |
  | walk | foot of walls | 0.40 | 0.65 | cleared, slush at its margins |
  | bridge deck | foot of walls | 0.42 | 0.70 | cleared |
  | ground, place | nowhere | no puddles | 0.80, 0.85 | covers |
  | surroundings (paved only) | foot of walls | 0.40 | 0.70 | covers, a third trodden grey |
  | building (flat roofs) | a roof's edges | 0.38 | 0.75 | covers; the roof rises |
  | tree, vehicle | nowhere | no puddles | dry | covers |

  A wet porous surface is darker because light caught in the water film scatters back into it
  (Lekner and Dorf 1988). Asphalt, with its dark binder, darkens most. Cleared paving under snow is
  wet and darker again (0.7).
- **The drainage map** (`drain-map.ts`). The map has no kerb heights, camber or drains, but it does
  have the carriageway, the walks and the buildings as meshes. The map draws them from straight above
  on the GPU, the carriageway in red, the buildings in green and the walks in blue, into a 1024²
  texture of 512 m square (0.5 m a texel) round the view. It then blurs each channel with its own
  Gaussian: 1.6 m for the carriageway, 1.5 m for the buildings, 0.5 m for the walks. One minus the
  carriageway's blurred cover is a hollow: a half at a kerb, about three quarters in an inside
  corner, and nothing a few metres into the open. The buildings' cover is a half at the foot of a
  wall, and one minus it is a half at a roof's edge. The square's corner sits on a 64 m grid and is
  redrawn only when the view's focus leaves its middle 192 m, so a still view draws it once.
  It is drawn only while rain or snow lies. Outside the square nothing drains anywhere: only the
  odd puddle in the open is left, and that distance hides it anyway.
  Screen-space ambient occlusion was the alternative, and it was rejected: it would pool water at
  the foot of every parked car and tree and shift as the view moves, where the map is the city's own
  and still.
- **Where water stands.** Water stands where the hollow, plus a broad noise (9 m, weight 0.82),
  plus the paving's micro-relief (three value-noise octaves of 3.5, 1.3 and 0.45 m; weight 0.07 per
  standard deviation) lies above the water line. The line falls from 1.6 to the kind's own as the
  puddles fill, after Lagarde (2013). For the road (`standing`, measured on its JavaScript twin):
  about 2.5% of the open carriageway, 73% of the kerb line, 98% of an inside corner, and a third
  of the line a metre from the kerb. So the gutters hold long puddles, broken where the broad noise
  is low, from a few decimetres to about 1.5 m wide, with ragged edges from the relief. The open road
  keeps the odd large puddle where the broad noise is high. Puddles need flat ground (fully within 8
  degrees of level, none past 16), and wetting needs ground facing up, so walls stay dry. Paving wets
  from the relief's hollows up and dries back into them.
- **Reflection.** A puddle reflects by Schlick's Fresnel for water (F0 0.0201), as the river does,
  held between 4% and a half. At a grazing view it is dark water showing the sky. From above it is
  the darker, wetter ground, because water over asphalt takes its albedo to 0.3. The reflected colour
  is TASK-510's `skyColour` at 0.85 in Standard and each style's own sky in the drawn styles. The
  diorama greys and softens its reflections, as it does its water. Cartoon puddles have a hard edge.
  Rain's rings roughen puddles; they are drawn close up only and fade out where a pixel spans more
  than a few centimeters. The sun's glint is a GGX highlight with Smith visibility, in Standard's
  `RE_Direct`, so shadows apply: alpha 0.05 on still water, 0.1 in rain, 0.25 on wet paving.
- **Wet paving has grains, not a mirror.** Round 1 gave wet paving 0.6 of Fresnel's share of the
  sky, and at a grazing view under an overcast sky that read almost white. Now wet paving reflects at
  most a fifth of Fresnel's share at a third, a third of it in specks, and the lights' glints only in
  specks. The specks are round, in cells of 4 mm and 1 cm (round 3; they were 3 and 9 cm squares),
  a fifth of the cells lit at random strengths, with a mean of 1, so the paving's average stays as
  dark as its wet albedo. Each speck's edge is as soft as a pixel is wide, and a layer gives way to
  its mean as its cells shrink under two pixels, so far paving darkens smoothly and neither sparkles
  nor aliases. The cells are hashed without a sine, on world positions wrapped every 4,096 cells, so
  millimeters stay exact far from the origin.
- **Distance.** Reflections and glints give way where a pixel's footprint spans more than 0.2 to
  0.7 m of ground (`cfwFade`): far streets, or any street at a grazing view from high, keep only
  their wet albedo and never turn into a pale sheet. A pixel-footprint fade rather than a distance
  fade works the same for a close, telephoto-like view and a wide one.
- **Sky only, not the reflected scene.** TASK-512's planar reflection mirrors one plane at the
  water's level, cropped to the water on screen, but puddles lie at every height of the city. A
  second planar draw cost +12% at London City while moving (TASK-512), so puddles reflect the sky
  alone. The lamps are the exception (below).
- **Lamps in the wet.** After dark each street lamp's pool quad (an instanced, additive decal)
  reaches out up to three times its radius while the ground is wet. The lamp head acts as a point
  light with a GGX highlight that falls off as the inverse square of the distance. In standing
  water it is a narrow streak that a grazing view draws out toward the viewer; on wet paving it is
  scattered into the grains' specks, as on a wet street at night. The pools are transparent and
  keep their own shader in every style, so this works in Standard and in the drawn styles alike.
  Lamps 300 to 800 m from the camera keep their plain pool, because their reflections would be a
  few pixels.
- **Snow is not rain.** It covers whatever faces up evenly (fully from about 30 degrees off level,
  none past about 60 degrees; crowns and shrubs fully to about 63 degrees, props to about 45) by
  `Weather.snowCover`. It is whole from a third of the cover on, a noise (6 m) breaking only the first
  tenth (round 3), and another (1.9 m) shades it by ±5%. Fresh snow's albedo is 0.83 to 0.9; paved squares take it a
  third trodden grey. Roads, walks and bridge decks are cleared: wet and dark, with grey, mottled
  slush along the kerb (the carriageway's hollow) and at a walk's margins (the walks' blurred
  cover). TASK-513's `snowCover` hook is the input, so a partial cover (for example 0.4) draws a
  partial snowfall.
- **Snow's volume: roofs.** A building's vertices carry `snowLip` (context.ts). It is -1 for a
  roof, its gables and a canopy, and for the top of the walls under a pitched roof. For a wall under a
  flat roof it is 1000 plus the wall's top height. While snow lies, the building's vertex code raises
  the -1 vertices, and the top of the walls under a flat roof, by 0.32 m × the snow. So the whole
  roof sits on the snow's depth. The walls' raised top shows as a band of snow, the lip, with a
  ragged lower edge, under a flat roof. Under a pitched roof the raised walls keep their colour, so
  a gable shows no stripe. The guessed roofs of the drawn styles rise with their buildings. Shadows
  are cast from the roofs as they were: 0.32 m is not worth a second shadow program.
- **Snow's volume: banks** (`snow-banks.ts`). Ploughs and shovels throw the snow off what they
  clear, so it lies in low banks along the edges. A bank is a mound 1.2 m wide, up to 0.45 m high
  and 0.15 m beyond the edge, its height 0.45 to 1 of that by the relief noise. Banks lie on every
  outer edge of the walks' and the carriageway's meshes. An edge is outer when the point 0.6 m
  beyond it is not the same paving. A walk's edge on the carriageway is the kerb's bank; the
  carriageway's own edge there is not banked twice. Edges shared by overlapping walk pieces are
  skipped. The banks are built in JavaScript once snow first lies (Munich: 64,688 pieces in 0.5 s;
  Lübeck: 118,389 in 1.1 s). They are drawn instanced in 128 m tiles that the frustum culls, and
  tiles over 450 m away are hidden: there a bank is under two pixels. Each piece has 8 corners and
  10 triangles. Banks rise and sink with the snow and cast no shadow. In the drawn styles they are an
  "other" element, keeping their snow colour.
- **Clock.** Values move linearly in real time toward the weather's target (`surfaceTimes`). Wet
  takes 20 s and dries in 90 s. Puddles take 45 s to fill and 150 s to drain, so the paving dries
  before the puddles. Snow takes 30 s to settle (60 s before round 3) and 120 s to melt, three times faster while rain
  falls. The times are compressed so a viewer sees it happen. A view that opens in rain or snow
  shows it settled. So does a viewer who prefers reduced motion, and so do tests that do not draw
  continuously; rain's rings also hold still then. While values move, the view redraws at 10 Hz at
  most.
- **Clear weather and Low draw the same programs as before.** The code, the building's vertex code
  included, compiles in only while a material's `CF_WEATHER` define is set. The scene sets it while
  anything lies and clears it after. The drawn styles' variants copy their source's defines. The
  drawn styles' code is included only under `CF_DRAWN`, which `StylePass` defines in its variants,
  so Standard's weather code stays out of them. Low turns the switch off. The drainage map and the
  banks are made only once rain or snow lies with the switch on; the banks are hidden when the snow
  is gone. The buildings' `snowLip` attribute is always there, but a program without `CF_WEATHER`
  never reads it.
- **Cheap where it can be.** The noise reads a 64 × 64 lattice texture made in code (one filtered
  fetch per octave; no image files). Paving that is soaked (wet above 0.9) skips the relief unless
  puddles may stand on it. Relief octaves finer than about two pixels give way to their mean, and so
  do the grains. The drainage map is one fetch, and only where puddles may stand or snow is
  cleared. The glint stops where the light lies more than about 66 degrees off the mirror direction.
  Standard's wet specks take the horizon's colour, and only puddles evaluate the whole sky.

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
and as a share of the same weather with the surfaces off. Round 1:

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

How round 1 got there (Standard, rain, GPU against rain with the surfaces off; noisy, 4 rounds each):

| Step | London City | Munich |
| --- | --- | --- |
| First version (sine-hashed value noise, whole sky on all wet paving) | +20% | +36% |
| Noise from a lattice texture; sheen takes the horizon's colour | +7% | +31% |
| Soaked paving skips the relief; glint stops off its lobe | +8% | +38% |
| Fine octaves fade by pixel size; far lamps keep plain pools (6 rounds) | +12% | +14% |

The second and third rows in Munich were taken with other agents' work on the GPU. Rounds swung
from −14% to +53%.

**Round 2** (drainage map, grains, snow cover, roof lift, banks; same bench, 6 rounds; Standard's
three pairs in one run and Model city's four in another, both places in each):

| Variant | LCY GPU | LCY frame | Munich GPU | Munich frame |
| --- | --- | --- | --- | --- |
| Standard, rain | +0.032 ms: 2.6% of base, 6.4% of off | +4.6% | +0.042 ms: 4.0%, 9.7% | +3.3% |
| Standard, snow | +0.027 ms: 2.2%, 5.5% | −3.5% | +0.039 ms: 3.8%, 9.2% | +0.6% |
| Standard, rain at night | +0.054 ms: 4.5%, 10.5% | +1.1% | +0.066 ms: 6.4%, 14.7% | +2.2% |
| Model city, rain | +0.047 ms: 3.9%, 2.1% | +1.9% | +0.042 ms: 4.1%, 2.0% | +4.0% |
| Model city, snow | −0.07 ms (noise): 0% | +3.9% | −0.12 ms: 0% | +6.0% |
| Model city, rain at night | +0.016 ms: 1.3%, 0.7% | +5.1% | −0.04 ms: 0% | −1.5% |
| Model city at High, rain | +0.16 ms: 13.2%, 6.6% | +2.9% | −0.02 ms: 0% | +5.3% |

"Base" is Balanced's clear-day Standard frame from the Model city run: 1.21 ms of GPU at London City
and 1.04 ms in Munich, as in round 1. The Standard run timed its own base at half that (0.6 and
0.55 ms). The GPU had clocked down between the light Standard frames, so that run's base is not used.
Every Balanced variant stays within 6.4% of the base in GPU and within 6% in frame time.
**Decision unchanged: on from Balanced.**

**Round 3** (snow on shrubs, props and grass beds, even cover, finer grain; same bench, 6 rounds,
Standard's three pairs in their own run):

| Variant | LCY GPU | LCY frame | Munich GPU | Munich frame |
| --- | --- | --- | --- | --- |
| Standard, rain | +0.032 ms: 5.1% of base, 6.2% of off | +3.3% | +0.039 ms: 7.1%, 9.0% | +7.6% |
| Standard, snow | +0.020 ms: 3.2%, 3.8% | +2.6% | +0.038 ms: 6.9%, 8.9% | +4.1% |
| Standard, rain at night | +0.044 ms: 7.0%, 8.2% | +5.9% | +0.050 ms: 9.0%, 11.0% | +6.0% |

The Standard run's base is again its own clocked-down 0.63 and 0.56 ms, so the shares of base
above are the high side; against round 2's 1.2 and 1.0 ms base they are under 5%. Model city was
run three times, as its first two runs disagreed (GPU on − off, ms; frame on over off):

| Model city | LCY GPU | Munich GPU | Munich frame |
| --- | --- | --- | --- |
| rain | +0.013, +0.028, +0.005 | +0.130, +0.124, +0.110 | +5.0%, +10.4%, +3.6% |
| snow | −0.08, −0.11, −0.10 | +0.021, +0.170, +0.054 | +9.4%, +53%, +28% |
| rain at night | +0.21, +0.03, +0.02 | +0.18, +0.28, +0.03 | +1.7%, +3.0%, +6.8% |

The third run is after props were kept dry in rain (they take snow only). Munich's snow frame
swung by rounds from −23% to +73%. To settle whether round 3 costs anything, the same bench was
pointed at two running servers, round 3 and its base cf15be57, alternating base, round 3, base,
round 3 (4 rounds each, Munich, Model city). Medians:

| Munich, Model city | GPU, base | GPU, round 3 | frame, base | frame, round 3 |
| --- | --- | --- | --- | --- |
| rain | 2.108, 2.124 ms | 2.152, 2.137 ms | 1.06, 1.04 ms | 0.96, 0.98 ms |
| rain, surfaces off | 2.112, 2.116 ms | 2.147, 2.109 ms | 0.94, 0.99 ms | 0.95, 1.00 ms |
| snow | 2.040, 2.076 ms | 2.044, 2.018 ms | 0.99, 1.00 ms | 1.02, 1.00 ms |
| snow, surfaces off | 2.130, 2.123 ms | 2.140, 2.104 ms | 0.94, 0.97 ms | 0.96, 0.94 ms |

Round 3 draws as its base does, within the runs' spread, in GPU and in frame time. So the full
runs' larger single readings (Munich at night +0.28 ms, the snow frame's +53%) are the machine's
drift between paired variants, not this round's change; round 2's costs stand. **Decision
unchanged: on from Balanced.**
The finer grain costs nothing in these views: its layers return their mean before any hashing where
a pixel spans more than 2 cm, which is nearly every pixel of a whole-city view. Props in rain are
kept dry because a sheen on a bollard is a few pixels and would cost the sky's lookup.

The drainage map costs nothing while the view is still: it is drawn once (the carriageway, walks
and buildings from above, then two blur passes over 1024² texels), and again only when the view's
focus leaves its middle 192 m; a pixel reads one texel of it. The banks are not drawn in the
bench's whole-city view: every tile is over 320 m from the camera. In a street view the tiles of
256 m within 320 m are at most about 20 instanced draws, of 8 corners and 10 triangles a piece.

Two traps in timing this, found while measuring round 2:

- The bench draws every variant once a round, so Standard's rain followed the previous round's
  Model city variants. For the first 100 to 200 frames after a switch from Model city to Standard
  with wet surfaces on, the GPU takes about 2.1 ms a frame. It then settles at about 0.55 ms
  (0.45 ms off). The round-1 base commit does the same, so this is not round 2's change. In the
  full run it showed as Standard rain +86 to +93% over its twin, so Standard is timed in its own run.
- Single short samples swing by a factor of two, as the GPU clocks between about 0.5 and 1.1 ms on
  the same frame. Only paired, repeated rounds are reported.

## Checks

- **Unit tests** (`tests/render/V516-wet-snow.test.ts`, 18 tests):
  - build-up and fade order, with clear weather staying exactly dry;
  - snow following `snowCover` and rain melting it;
  - where water stands (`standing`, the shader's JavaScript twin): about 2.5% of the open
    carriageway, 60 to 90% of a kerb line, over 90% of an inside corner, about a third a metre
    from the kerb; nothing before the rain fills the puddles or on kinds that hold none;
  - the drainage map's square, kept while the focus stays in its middle and moved on the 64 m grid;
  - snow cleared off roads, markings, walks and decks, and covering everything else;
  - in Model city, the ground, grass, squares, roofs and crowns weathering as themselves and
    covered, the greenery's shrubs as trees, a tram's grass bed as the ground, roof props and
    street furniture as props, rail and water not at all (round 3: fails if any of these takes no
    snow);
  - banks along the outer edges of a road and the walk beside it (kerb, back of the walk, far
    edge, ends), none where two pieces of walk overlap, at the walk's height;
  - a building's `snowLip`: -1 on its roof, 1000 plus its height on the walls under a flat roof;
  - settings: on from Balanced, off at Low, and settings stored before this task keeping their
    preset;
  - a weathered material's program equals the old one once `CF_WEATHER` is resolved away (the
    building's vertex code included), and a clear sky leaves a material untouched;
  - one program per kind;
  - the lamp pools;
  - the drawn styles' tails, with line and water left out.
- **e2e** `tests/e2e/V516-wet-snow.spec.ts`: Low leaves rain's ground as it was. At Balanced,
  clear is the same with the switch on or off. Rain and snow change the picture in Standard and
  Model city, the drainage map is drawn round the view in both, the banks are built in snow, and
  clearing gives the clear picture back in each style. The simulation's hash is unchanged.
- **Existing e2e:** `T488-water` passes. `V510-visual-fx`, `V511-weather` and `V512-water` fail here,
  and they fail the same way on the base commit 71268317. Their stored Low predates ambient
  occlusion moving to Balanced on `claude/model-city-style`, so it now reads as Custom. That is not
  this task's change. V516 stores ambient occlusion off with its Low.
- **Pixel identity against 71268317.** Method: a scratch worktree, both trees in `vite --mode test`,
  Chromium on the GPU at 1200 × 800 with reduced motion, Lübeck and Munich, two views each. 72
  frames were shot:
  - every style at Balanced on a clear day;
  - Standard and Model city on a clear night;
  - Low in clear, rain and snow in Standard, Model city and diorama;
  - Low in rain at night.

  54 frames are identical. 9 differ by at most 11 pixels of one level, and 1 (a Lübeck Model city
  view) by 187 pixels. The same noise shows when a tree is compared with itself. The other 8 are
  Model city in Munich, where a few trees differ (up to 3,900 pixels). This predates the change: on
  the base commit, too, the first Model city picture differs from the same view after a style round
  trip. Each state is identical between the trees.
- **Pixel identity, round 2, against 269a65d7** (round 1's last commit), by the same method and the
  same 72 frames. 48 are identical. 22 differ by one level on at most 36 pixels, and 2 are Model
  city in Munich with its few trees (up to 3,778 pixels). Comparing 269a65d7 with itself gives the
  same: 49 identical, one-level noise on up to 24 pixels, the same Model city trees in Munich (up to
  3,900 pixels) and the Lübeck one (187). The buildings' new `snowLip` attribute and the code under
  `CF_WEATHER` leave clear weather and Low as they were.
- **Pixel identity, round 3, against cf15be57**, the same 72 frames: 59 identical; 10 differ by one
  level on at most 8 pixels; Model city at night in Lübeck by 105 pixels and in daylight in Munich
  by up to 3,778, its few trees. cf15be57 against itself: 51 identical, the same Lübeck 105 pixels,
  and Model city in Munich up to 3,900 pixels, at Low too. Clear weather and Low are unchanged.
- **Visual only:** no file under `src/sim`, `src/network`, `src/routing`, `src/importers` or
  `src/schema` changed.
- `npm run check` (typecheck, lint, format, unit tests, build) passes.

Round 3's pictures (local only) recreate the owner's view (Freiburg by the Stadttheater, Model city,
snow at 16:00 in January, 15, 30 and 60 s after the snow starts, and settled), show roofs in snow
in Model city and Standard from above and close, and wet asphalt at eye height in Munich by day and
night in Model city and Standard, each before (cf15be57) and after.

Pictures (local only, not committed) are in the session's scratch folder. Lübeck and Munich, in
Standard and Model city: rain from low over a street and from above, rain at night, snow on roofs,
and snow over a street with cleared walks. Each has a before shot of round 1 (269a65d7), the version
the owner reviewed. There are also rain and snow shots in diorama, low poly, cartoon and line.

## Gaps

- Puddles reflect the sky, not the scene (see above). Only the lamps' light reaches them.
- Where water drains comes from the map's own shapes, not survey data: no kerb heights, camber,
  drains or slopes. Outside the drainage map's 512 m square round the view, puddles lie only where
  the broad noise is high, which is far enough off to be a few pixels.
- Lit windows do not reflect in puddles. Only the sky, the sun and the street lamps do.
- Snow does not lie on walls' ledges, window sills or balconies: they are not in the meshes. Pitched
  roofs rise as a whole and show no lip; only flat roofs have one.
- Banks follow the walks' and the carriageway's outer edges, so they also lie where a walk meets a
  square or a car park's paving.
- Roofs cast their shadows from where they were before they rose. 0.32 m is not worth a second
  shadow program.
- Moving vehicles, aircraft and the apron get no snow. Only parked cars do.
- Meshes that appear after the weather turns are found by a scan every 2 s, so parked car models
  can be dry for up to 2 s; the drawn styles' ground cover and extras are taken at once (round 3).
- Level-crossing gear, tunnel mouths and moving trains, trams and buses take no snow.
- The rings on puddles move only while the view draws continuously, as the river's waves do.
- Line style is excluded by design.
