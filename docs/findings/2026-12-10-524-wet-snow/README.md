# TASK-524: wet and snowy surfaces (2026-12-10)

Owner item of 2026-12-10, on `claude/model-city-style`: "water and snow may accumulate on surfaces
(for water, reflectiveness applies as river, and use noise to control rain water accumulation)
during precipitation". Built on `claude/wet-snow`, cut from 71268317.

Built as TASK-516 and renumbered TASK-524 when `claude/model-city-style` merged into main
(2026-12-11): main's TASK-516 is the default effect settings. That merge also removed TASK-513's
snow cover (`snow.ts`), which this replaces; TASK-513's seasonal trees stay.

**Result.** While rain falls, the paving darkens, and water gathers where it would drain to: in
long puddles along the kerbs and in the inside corners of the carriageway, at the foot of walls and
along the edges of flat roofs, with the odd large puddle in the open. Puddles are dark water showing
the sky, never a white sheet. Wet paving without standing water has no mirror sheen: its grains
break the sun's, the sky's and the street lamps' light into specks. After dark the lamps streak
through the puddles. While snow falls, it covers roofs, ground, grass, tree crowns and parked cars
evenly. It has volume: it lies on the roofs as a layer with depth that follows each roof's shape and
rounds over the eaves (round 6), and the snow cleared off the walks and roads lies piled on the
ground beside them. Roads, walks and bridge decks are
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

**Round 4 (owner's review, 2026-12-10).** In Model city at dusk the banks lay on the footpaths,
not beside them (by the Stadttheater in Freiburg), and along Lübeck's Schildstraße they were
separate pieces with flat, sharp ends, gaps and overlaps. The causes:

- **Banks on the paving.** A bank was centred 0.15 m beyond its edge and 1.2 m wide, so its inner
  0.45 m lay on the walk or the carriageway, and nothing checked what was under its outer side.
- **Cut ends and overlaps.** A bank was one extruded piece per mesh edge, with flat end caps. A
  path's outline is many short edges, so the pieces met at angles, overlapped on the inside of a
  bend and left gaps on the outside.

The owner's suggestion is what was built: the banks are now piles sampled along the cleared edges,
like the vegetation, each rejected where it would touch paving and sized by the free ground beside
it (below, "Snow's volume: piles").

**Round 5 (owner's review, 2026-12-11).** The piles could be higher, they cut the street lamps'
pools of light off, and they showed their seams; a little snow on the road's edge would be fine.
The causes and changes:

- **Cut-off pools.** A lamp's pool is a quad on the ground, drawn over the ground with the depth
  test, so a pile standing on it hid it. The pools' light is now worked out at each of the bank's
  points, with the pool's own falloff, colour and scale, and drawn over the bank in the same way
  as the quads are drawn over the ground (an additive layer, the pools' level), so a pool carries
  on over the snow. In the model city the night's light grid already lit the piles as it lights the
  ground.
- **Seams.** Each pile was its own mound mesh with its own normals, so where two overlapped there
  was an intersection line and a jump in shading. The piles are now only where the snow is: the
  bank is drawn as one height field over them (below), so it has no seams.
- **Higher.** The cap is 1.2 m (was 0.75), a pile is up to 1.3 m across its edge (was 1 m), and the
  cleared width counts for more, so a main road with a wide verge has a bank a little over a metre
  high. A footway's bank stays under 0.3 m.
- **Spill.** Beside the carriageway, a bank's foot reaches up to 0.3 m over the kerb, where the
  kerb runs straight on (not at a junction, a crossing or a road's end). It never reaches a walk.

**Round 6 (owner, 2026-12-11): "also make rooftop snow accumulation volumetric".** Round 2's
0.32 m lift of the whole roof is replaced by a layer of snow with its own depth on each roof, by
pitch (whole to 30 degrees, none from 60), with a rounded cornice over the eaves, drifts against
parapets and stair housings, and gaps round the plant. See "Round 6: volumetric roof snow" below.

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
- **Snow's volume: roofs** (`roof-snow.ts`, round 6; round 2's 0.32 m lift of the whole roof is
  gone). The snow lies on the roofs as a layer with depth, a mesh of its own over the roof as each
  style draws it. See "Round 6: volumetric roof snow" below.
- **Snow's volume: piles** (`snow-banks.ts`, rounds 4 and 5; round 2's extruded banks are gone).
  Ploughs and shovels throw the snow off what they clear onto the ground beside it. It is sampled
  as piles, as the vegetation is placed as plants: soft mounds (domes, height `1 - r²` over an
  ellipse; `(1 - r²)²` in round 4), many in a row along an edge, long along it (1.8 times their width, at least 1.35 m),
  so neighbours overlap. Since round 5 they are drawn as one surface (below).
  - *Where.* Candidates are the outer edges of the walks' and the carriageway's meshes (edges no
    other triangle of the same paving shares). An edge counts only where the ground 0.3 m beyond
    it is free: so a walk's edge on more walk, and the carriageway's edge at the kerb, take none;
    the walk's back edge takes the kerb side's snow. Not along a bridge deck (the edge stands over
    0.5 m above the ground).
  - *Sampled.* One pile about every 0.9 m along an edge, its place jittered by a hash of where it
    is: irregular, and the same every time.
  - *Only on free ground.* From the edge, the free ground's width is walked out in 0.3 m steps to
    3 m. Free means off the walks and the carriageway (their real triangles, junctions included)
    and clear of what the vegetation keeps off: buildings, water, parking, crossings, connectors,
    path lines, track beds, platforms, cuttings and tunnel mouths (`vegetationClearance`, here
    without its 15 m disc round a junction, since the carriageway's own shape is tested). A pile is
    then tested at its centre and 16 points round its foot and shrunk (by 0.65, four times at most) until it
    fits, or dropped. So a bank tapers where the free ground narrows, at a junction, a crossing or
    a wall, and there is none where there is no free ground (under 0.45 m).
  - *Size.* Half the free width (less an 8 cm gap from the edge) sets its radius across, at most
    1.3 m, and its height is at most 0.9 of that radius. The cleared width behind the edge (walked
    inward to 12 m) sets the snow there is: 0.1 m plus 0.085 m a metre cleared. A wide road with a
    broad verge reaches 1.0 to 1.2 m (the cap is 1.2 m); a path's edge with a narrow strip takes
    about 0.2 m. Each pile varies by −20% to +15%.
  - *Spill.* Beside the carriageway a pile is set so its foot reaches over the kerb by up to
    0.3 m (a third of its radius at most), where the kerb runs straight on: for its length and
    1.5 m beyond each end, the carriageway lies just inside the kerb with no walk on it (so no
    crossing) and free ground just outside (so no junction, where the kerb turns away). Its inner
    rim must then lie on the carriageway, never a walk. A walk's edge never spills.
  - *One surface.* A tile's piles are drawn as one height field on a 0.25 m grid: at each point
    the cube root of the sum of the piles' heights cubed, held softly under the cap
    (`h / (1 + (h / cap)⁸)^⅛`). Where a row's mounds overlap this fills into a ridge with gentle
    lumps, and where two rows meet it joins them without a crease. The normals are the field's
    slope. Only the cells with snow are meshed. Beyond the piles' feet the field goes on below the
    ground (the highest pile's dome there, down to −0.25 m), so the bank meets the ground along its
    piles' rims and at an angle: with round 4's flat-rimmed profile and the field cut to 0 outside,
    the rim met the ground along the grid's cells, in steps, and flickered against paving lying a
    few centimetres up. The field's foot is 3 cm under the ground, so its rim meets the ground's
    snow.
  - *Built* once snow lies, in 128 m tiles within 250 m of the camera, nearest first: a tile's
    edges are found and sampled a few milliseconds a frame, then meshed. Tiles left behind keep
    their banks. A bank that crosses a tile's side is two meshes there, which meet as two smooth
    ends (once in 128 m at most). The banks rise and sink with the snow (their height times the
    cover), cast no shadow, are the snow's colour and are lit as the ground's snow; in the drawn
    styles they are an "other" element, keeping their colour.
  - *Lamps.* The street lamps' pools are quads on the ground; a bank would hide the part under
    it. Each point of a bank takes the pools' light as the quads draw it there (their radial
    falloff, at the style's pool scale, in the lamp's colour), and a second, additive draw of the
    bank's mesh adds it, at the pools' level, only where a pool reaches and only while the lamps
    are on. It fades in over the bank's first 10 cm above the ground, where the ground's own pool
    (drawn a little nearer than it lies) still shows. It is worked out again when the lamps or the
    pool scale change.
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
  piles are made only once rain or snow lies with the switch on; the piles are hidden when the snow
  is gone. The roofs' snow layer is built only while snow lies and is hidden once it has melted.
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
focus leaves its middle 192 m; a pixel reads one texel of it.

**Round 4** (snow piles). The piles are not built in the bench's whole-city view: no tile is
within 250 m of the camera, so round 3's whole-city costs stand. They were timed in a street view
instead: Lübeck by Schildstraße (`--at 440,240,8,45,200`, about 13,000 piles in 21 tiles), Balanced,
6 rounds, the same bench pointed at round 4 and at its base 0a704ffd (round 3's banks) in turn.
Medians:

| Lübeck street view | GPU, base | GPU, round 4 | frame, base | frame, round 4 |
| --- | --- | --- | --- | --- |
| Standard, snow | 0.698 ms | 0.725 ms | 0.609 ms | 0.628 ms |
| Standard, snow, surfaces off | 0.479 ms | 0.501 ms | 0.560 ms | 0.577 ms |
| Model city, snow | 2.565 ms | 2.600 ms | 0.778 ms | 0.795 ms |
| Model city, snow, surfaces off | 2.576 ms | 2.643 ms | 0.738 ms | 0.764 ms |

The two servers differ by the same 0.02 to 0.07 ms with the surfaces off, where neither draws
banks or piles, so the piles cost what the banks did: nothing measurable. About 20 instanced
draws of 90 triangles a pile are under 1.5 million triangles a view, cheap next to the frame. In
this view snow costs Standard +0.22 ms of GPU over the surfaces off (8% of Balanced's clear-day
frame there, 2.69 ms) and Model city nothing; frame time +6% and +7%, inside the runs' spread
(−24% to +31% by round). **Decision unchanged: on from Balanced.**

The build, in the scene (`data-snow-banks`, Chromium on the GPU, two runs each):

| | Lübeck (Schildstraße) | Munich (Landsberger Straße) | Freiburg (Stadttheater) |
| --- | --- | --- | --- |
| first frame: clearance, tile index | 68 to 71 ms | 46 to 50 ms | 49 to 58 ms |
| longest frame's sampling | 9 to 11 ms | 12 to 13 ms | 16 ms |
| all the sampling round the view | 1.13 to 1.15 s | 0.60 s | 0.77 s |
| piles round the view (tiles) | 12,680 (21) | 15,795 (21) | 19,173 (22) |

The sampling runs within 4 ms a frame, a tile's edge piece at a time, so the view stays smooth and
the nearest tiles fill first; a frame overshoots when one tile's edges are found or its mesh is
made. The first version found every edge in the city up front (Lübeck: 1.1 s in one frame, then
up to 289 ms a tile); finding a tile's edges only when it is sampled, numeric edge keys, a
decimetre memo of free ground and measuring the cleared width once an edge brought it to the
above.

Two traps in timing this, found while measuring round 2:

- The bench draws every variant once a round, so Standard's rain followed the previous round's
  Model city variants. For the first 100 to 200 frames after a switch from Model city to Standard
  with wet surfaces on, the GPU takes about 2.1 ms a frame. It then settles at about 0.55 ms
  (0.45 ms off). The round-1 base commit does the same, so this is not round 2's change. In the
  full run it showed as Standard rain +86 to +93% over its twin, so Standard is timed in its own run.
- Single short samples swing by a factor of two, as the GPU clocks between about 0.5 and 1.1 ms on
  the same frame. Only paired, repeated rounds are reported.

**Perf follow-up (2026-12-11).** After the merge into `claude/model-city-style` (e3d58f54), two
runs of the whole-city bench (`--rounds 5 --only model,modelRain,modelRainOff,modelSnow,modelSnowOff`)
put Model city's rain at +21% (Lübeck) and +22% (Munich) of GPU over rain with the surfaces off,
and frame time +6% and +59%; snow +37% and +33% of frame time. Profiled rather than re-measured:

- *GL calls a frame* (every WebGL call counted in the page, Munich, Model city): rain with the
  surfaces on drew the same 97 draws as off, with two more program switches, 22 more texture binds
  (the weather's textures) and **51 more `uniform1fv` calls of 5 floats**: the sky's
  CIE pattern (`skyCie`, effects.ts), which every weathered program reads to reflect the sky. three
  caches a vector uniform per program and skips it when unchanged, but uploads an array uniform at
  every draw; on ANGLE (D3D11) each upload rewrites the program's constant buffer. The pattern is
  now a `vec4` and a `float` (`skyCie`, `skyCieE`), so those 51 calls are gone; the arithmetic is the
  same, and clear weather and Low draw the same pixels (Checks).
- *Programs*: about 80 are linked the first time the surfaces turn on and again when they first
  turn off, then none: no recompiling while the weather holds, and `markSurfaces`' 2 s scan changes
  nothing. The CPU profile shows no new JavaScript work over 0.2 ms a frame. The piles are not built
  in the whole-city view (no tile within 250 m), so they cost nothing there.
- *GPU work*: drawing every draw call four times (so the GPU, not the submission, sets the pace)
  and toggling the surfaces every 25 frames, the GPU's time is the same on and off: rain 9.25 vs
  9.40 ms in Munich and 9.33 vs 9.53 ms in Lübeck (medians, on vs off); snow 38.1 vs 42.4 ms and
  38.0 vs 36.4 ms. The surfaces' shading costs nothing measurable in this view.
- *The bench's order*: `model-city-fx` timed the variants in the same order every round, each
  "on" variant just before its "off" twin. Swapping the two in the list turned rain's +27% GPU in
  Lübeck into −21%: the cost was the order's, not the surfaces'. It now runs every other round
  backwards, so each pair is timed in both orders. The clouds agent found a second artifact (the
  first frames after a style change run ahead of the GPU) and fixed it in `fdb52ac4` (each variant
  drawn for 1.5 s before it is timed).

With both bench fixes and the sky fix (branch at round 5, whose banks are not built in this view),
the same whole-city bench, 6 rounds, Lübeck and Munich, nothing else timing on the machine. Cost is
the median over rounds of on ÷ off in the same round; the medians in ms are shown for scale:

| Model city | Lübeck GPU | Lübeck frame | Munich GPU | Munich frame |
| --- | --- | --- | --- | --- |
| rain, on vs off | 2.73 vs 2.56 ms: +6.6% | 2.72 vs 2.57 ms: +9.5% | 2.54 vs 2.50 ms: +6.1% | 2.56 vs 2.51 ms: +6.2% |
| snow, on vs off | 2.66 vs 2.55 ms: +4.8% | 2.69 vs 2.55 ms: +4.0% | 2.65 vs 2.47 ms: +8.5% | 2.66 vs 2.49 ms: +7.3% |

Rounds ranged from −7% to +13% in GPU; one round in each place read +37% and +43% in frame time,
pulling the means to about 10%. Every median is within Balanced's 10%, so nothing moves to High.
**Decision unchanged: on from Balanced.** With the sky fix and the alternating order but not
the clouds agent's 1.5 s hold, 6 rounds read rain +15% GPU in both places and frame +1% and +15%:
the rest of the earlier reading was the bench's.

**Round 5** (one bank surface a tile, higher, the lamps' layer). Timed where banks are built, as in
round 4: Lübeck by Schildstraße (`--at 440,240,8,45,200`), Balanced, 4 rounds, the fixed bench
pointed at round 5 and at e3d58f54 (round 4's piles) in turn. Medians:

| Lübeck street view | GPU, round 4 | GPU, round 5 | frame, round 4 | frame, round 5 |
| --- | --- | --- | --- | --- |
| Standard, snow | 0.727 ms | 0.681 ms | 0.746 ms | 0.629 ms |
| Standard, snow, surfaces off | 0.505 ms | 0.495 ms | 0.563 ms | 0.577 ms |
| Model city, snow | 3.351 ms | 3.387 ms | 3.388 ms | 3.423 ms |
| Model city, snow, surfaces off | 2.955 ms | 2.965 ms | 2.979 ms | 2.975 ms |

The banks cost what the piles did (Model city +0.04 ms, inside the runs' spread; Standard reads
cheaper). With the fixed bench, snow in this street view costs Model city
+0.4 ms over the surfaces off (13% of that frame) in round 4 and round 5 alike, where round 4's
bench read nothing: the snow's whole cost close up (cover, cleared paving, banks), not this round's
change, and above the 10% bar only in a street view. The build (`data-snow-banks` after the round's
pictures, the views visited in turn): all the sampling and meshing 1.6 to 2.0 s in Freiburg and 2.8
to 4.4 s in Lübeck (round 4 in Lübeck: 1.4 to 2.3 s), its longest frame 21 to 30 ms (round 4: 10 to
32 ms), when a tile's bank is meshed. It still runs within 4 ms a frame between tiles.

## Checks

- **Unit tests** (`tests/render/V524-wet-snow.test.ts`, 20 tests):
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
  - piles (rounds 4 and 5) beside a road with a crossing road, a walk in two overlapping pieces
    and a building: no pile's foot on the walk or the building, and on the carriageway only where
    it spills over a straight kerb with free ground behind it, by no more than its `spillM` (0.3 m
    at most), not by the junction or a road's open end; none between the kerb and the walk, rows
    behind the walk and beyond the road's far side, the road's far bank spilling along its straight
    and the walk's never, lower piles on the narrow strip by the building than in the open, every
    height above 0 and under the cap, the same piles when sampled twice; a pile's height grows with
    the free ground and the cleared width, passes 1 m beside a wide road with a 3 m verge, stays
    under 0.3 m beside a footway, and never passes the cap;
  - the bank's surface (round 5) over those piles: no point of snow (over the 3 cm sink) on the
    walk or the building, on the carriageway only within the spill of a straight kerb, none over
    the cap; along the straight banks the normals of points 0.25 m apart turn by under 9° (round 4's
    mounds over the same piles, blended by their highest as they met, turned by up to 18°);
    a lamp's pool on the bank has the pool's colour and falloff at every point;
  - settings: on from Balanced, off at Low, and settings stored before this task keeping their
    preset;
  - a weathered material's program equals the old one once `CF_WEATHER` is resolved away (the
    building's vertex code included), and a clear sky leaves a material untouched;
  - one program per kind;
  - the lamp pools;
  - the drawn styles' tails, with line and water left out.
- **e2e** `tests/e2e/V524-wet-snow.spec.ts`: Low leaves rain's ground as it was. At Balanced,
  clear is the same with the switch on or off. Rain and snow change the picture in Standard and
  Model city, the drainage map is drawn round the view in both, the piles are built in snow (8,650 in the
  generated city's close view), and
  clearing gives the clear picture back in each style. The simulation's hash is unchanged.
- **Existing e2e:** `T488-water` passes. `V510-visual-fx`, `V511-weather` and `V512-water` fail here,
  and they fail the same way on the base commit 71268317. Their stored Low predates ambient
  occlusion moving to Balanced on `claude/model-city-style`, so it now reads as Custom. That is not
  this task's change. V524 stores ambient occlusion off with its Low.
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
- **Pixel identity, perf follow-up, against e3d58f54** (the sky's pattern as vector uniforms), the
  same 72 frames, in software rendering (SwiftShader), so runs repeat exactly: 69 identical; Model
  city in Lübeck at night (126 pixels) and in daylight in Munich (up to 3,769). Again only Model
  city: e3d58f54 against itself differs in all four Munich Model city frames (up to 3,865 pixels),
  and the Lübeck night frame was identical when shot again. Clear weather and Low are unchanged.
  Round 5 changes only the banks and their lamps' layer, which exist only while snow lies with the
  surfaces on, so it leaves clear weather and Low as they are.
- **Visual only:** no file under `src/sim`, `src/network`, `src/routing`, `src/importers` or
  `src/schema` changed.
- `npm run check` (typecheck, lint, format, unit tests, build) passes.

- **Pixel identity, round 4, against 0a704ffd** (round 3's last commit), the same 72 frames: 59
  identical; Model city in Lübeck at Low by up to 145 pixels and in Munich by up to 3,890, its
  trees. 0a704ffd against itself: 65 identical, the same Lübeck 145 pixels, and Munich up to 3,190;
  Munich's Model city at Low, rerun alone, differs by the same 1,219 and 3,986 pixels base against
  branch, branch against base and base against itself. Clear weather and Low are unchanged.

Round 4's pictures (local only) recreate the owner's two views in Model city, snow at 16:00 in
January (Freiburg's footpaths among lawns by the Stadttheater, and Lübeck's Schildstraße), and add
a wide road with verges by day (Freiburg's Rempartstraße) in Model city and Standard, and the
footpaths by day in Standard and diorama, each before (0a704ffd) and after.

Round 3's pictures (local only) recreate the owner's view (Freiburg by the Stadttheater, Model city,
snow at 16:00 in January, 15, 30 and 60 s after the snow starts, and settled), show roofs in snow
in Model city and Standard from above and close, and wet asphalt at eye height in Munich by day and
night in Model city and Standard, each before (cf15be57) and after.

Pictures (local only, not committed) are in the session's scratch folder. Lübeck and Munich, in
Standard and Model city: rain from low over a street and from above, rain at night, snow on roofs,
and snow over a street with cleared walks. Each has a before shot of round 1 (269a65d7), the version
the owner reviewed. There are also rain and snow shots in diorama, low poly, cartoon and line.

## Round 6: volumetric roof snow (2026-12-11)

Owner item of 2026-12-11: "also make rooftop snow accumulation volumetric". Built on
`claude/roof-snow`, cut from e3d58f54.

Round 2's roof volume lifted each building's roof vertices by 0.32 m × the snow, so the whole roof
rose with a lip of wall color under flat roofs. It had no thickness of its own, no edge and no
sense of pitch. It is gone (`snowLip`, the building vertex code and `snowDepthM`), and the snow now
lies on the roofs as a layer: a mesh of its own, `roof-snow.ts`, over the roof as each style draws
it.

### Design

- **Depth by pitch.** Eurocode 1 (EN 1991-1-3) keeps the roof snow load whole up to 30 degrees and
  lets it fall linearly to nothing at 60 (the shape coefficient μ1). A face holds 0.3 m up to 30
  degrees, less on steeper faces and none from 60. So an onion, the steep flanks of a dome or
  barrel and a mansard's lower slopes stay bare; the roof's own whitening (round 2's shader) still
  dusts them.
- **It follows the roof.** The roof's own triangles (`buildRoof` for Standard's mapped roofs,
  `guessRoof` for the model city's guessed ones, the outline's top for plain blocks) are welded at
  the millimeter. Each corner of a snowy face is lifted straight up (snow falls vertically) by the
  mean depth of the snowy faces round it, so ridges, hips and valleys stay joined and the layer is
  closed over them.
- **Soft edges and a cornice.** Where the snow ends (eaves, verges, a flat roof's edge, the break
  onto a face too steep to hold it), its edge rounds over in a quarter round of four steps. It
  reaches 0.5 × the depth past the edge and droops 0.35 × the depth below the roof's edge, then
  closes back to the roof. An open edge is one held by a single snowy face; a T-junction test keeps
  a snowy edge that runs along another snowy face from being taken as open.
- **Parapets, drifts and gaps.** On the drawn styles' flat roofs with props (`rooftopProps`,
  parapets 0.4 m deep, plant units, stair housings, water tanks, billboard posts), the snow lies
  inside the parapet. It drifts up against the parapet and the stair housings, by up to 0.25 m more
  over 1.5 m. It keeps 0.25 m clear of the warm plant units and rounds down to the roof over 0.3 m
  there. The tank's legs and the billboard posts are too thin to shape it. The roof is tessellated
  in bands inset 0.15, 0.5 and 1.5 m from the snow's edges (clipper2, then three's
  `triangulateShape`), so the drift and the rounding have corners to lie on. Their normals come from
  the height field's slope, so long thin triangles shade as the drift does.
- **Build-up and melt.** Each corner carries its offset from the roof under it (`rise`). The
  vertex code moves it back by `rise × (1 − surfSnow)`, so the layer grows out of the roof as the
  snow settles (30 s) and sinks into it as it melts (120 s), on round 2's clock.
- **Built near the camera, nearest first.** The roofs are binned once into 128 m tiles. Tiles
  within 400 m of the camera are built nearest first, a roof at a time, within 4 ms a frame. Tiles
  beyond 400 m are hidden, and built tiles are kept. A style or building-details switch changes the
  roofs and rebuilds the tiles, keeping the old layer until each new tile is ready. Beyond 400 m
  only the roof's whitening shows, at a distance where 0.3 m is under a pixel.
- **Lit as the ground's snow.** One `MeshLambertMaterial` in the snow's color, receiving shadows
  as the roofs do, with the lamps and the scene's lights. In the drawn styles it is an "other"
  element, so it keeps its color and takes the style's shading and night tint, Model city's cool
  stone tint included. A small polygon offset keeps the cornice's underside from fighting the roof.

### Per style

- **Standard.** The mapped roofs' shapes (flat, gabled, hipped, half-hipped, mansard, pyramidal,
  skillion, gambrel, round, dome, onion) with buildings' details on; plain flat tops with them off.
  There are no parapets or props in Standard, so no drifts.
- **Model city.** Its guessed roofs within 1,500 m of the extras' center, on the same footing as
  `guessRoof`'s, and the roofs with props (parapets, drifts, gaps). Lit by the style's shading and
  night tint.
- **Diorama.** The mapped roofs, as Standard, and its roof props (parapets, drifts, gaps); it
  draws no guessed roofs.
- **Low poly, cartoon.** The mapped roofs, as Standard; they draw no roof props. The layer takes
  each style's shade (low poly's flat light, cartoon's bands and outline).
- **Line.** No layer, as no surface weather: snow on white paper is nothing.
- **Places and airside** are unchanged.

### Build

In the scene (`data-roof-snow`, Chromium on the GPU, 1600 × 1000, the views of the pictures
below, two runs). The roofs are binned into tiles once (`indexMs`). The layer is then built within
4 ms a frame, nearest tile first; a frame overshoots by the roof it is on.

| Street view | Roofs (tiles) | Triangles | Building, in all | Longest frame |
| --- | --- | --- | --- | --- |
| Lübeck old town, Standard | 745 (28) | 41,846 | 34 to 35 ms | 4 ms |
| Lübeck old town, Model city | 833 (29) | 66,899 | 108 to 113 ms | 5 ms |
| Munich, Gollierstraße, Standard | 378 (33) | 31,261 | 27 to 37 ms | 4 to 5 ms |
| Munich, Gollierstraße, Model city | 378 (33) | 69,656 | 146 to 158 ms | 10 to 11 ms |
| Freiburg by the railway, Standard | 1,483 (44) | 124,929 | 99 to 106 ms | 5 to 6 ms |
| Freiburg by the railway, Model city | 1,741 (57) | 200,468 | 331 to 394 ms | 10 to 12 ms |

Binning the roofs into tiles takes 1 to 2 ms. A Standard roof takes at most 3 ms. A Model city
flat roof with a parapet and props is the slowest, as its bands are clipped and triangulated: about
5 ms for a large roof with 30 props, at most 10 ms seen in the cities. The first version took up to
21 ms there (frames of 23 ms). Fewer bands (three, not four), mitred insets, the bands' shared rings
evaluated once, and props too far off to shape a point skipped brought it to the above.

### Measured

`bench/model-city-fx.ts`, 3D at 1920 × 1080, Chromium on the GPU (RTX 5070 Laptop, ANGLE D3D11),
reduced motion so the snow lies settled, 5 rounds, Balanced; Model city and Standard each in its own
run. Medians.

The layer is built only within 400 m of the camera. The bench's whole-city view is beyond that,
and there Model city snow costs what it did (on over off +0.2% in Lübeck and +1.8% in Munich, GPU).
The layer is timed in two street views instead: Lübeck by Schildstraße
(`--at 440,240,14,45,200`) and Munich by Gollierstraße (`--at -140,570,12,45,30`), the bench
pointed (`CITYFLOWS_SHOTS_URL`) at the base e3d58f54 and at this round in turn, both in
`vite --mode test`:

| Street view | GPU, base: on / off | GPU, round 6: on / off | Frame, base: on / off | Frame, round 6: on / off |
| --- | --- | --- | --- | --- |
| Lübeck, Standard | 0.694 / 0.494 ms | 0.781 / 0.538 ms | 0.616 / 0.585 ms | 0.659 / 0.549 ms |
| Munich, Standard | 0.733 / 0.447 ms | 0.846 / 0.527 ms | 0.710 / 0.690 ms | 0.680 / 0.595 ms |
| Lübeck, Model city | 2.934 / 2.847 ms | 2.951 / 3.023 ms | 0.882 / 0.791 ms | 0.954 / 0.768 ms |
| Munich, Model city | 2.422 / 2.497 ms | 2.541 / 2.602 ms | 0.963 / 0.894 ms | 0.828 / 0.878 ms |

"On" is snow with the surfaces on, "off" the same snowfall with them off (no layer, no lift).
Between the two servers, "off" drifts by +0.04 to +0.18 ms of GPU, with nothing of this round
drawn. With that drift taken off, the layer costs Standard about +0.03 to +0.05 ms of GPU over the
lift it replaces, and Model city nothing measurable. It is 30,000 to 125,000 Lambert triangles a
view, drawn once and into the shadow-receiving pass only.

Against the 10% rule's reference, Balanced's clear-day Standard frame in the same run (0.68 and
0.69 ms), Standard in snow takes 0.66 and 0.68 ms of frame time: no more. Its GPU time is +20% and
+42% over that clear frame (base: +10% and +26%), of a frame that is not GPU-bound. Snow over its
surfaces off is about +0.25 to +0.3 ms of GPU in these views. That is round 4's piles, the
cleared paving and the cover, plus this layer's few hundredths. A first A/B, with the bench's own
servers, gave the same: Standard's layer +0.04 to +0.10 ms, Model city lost in the noise. Its base
tree drew no labels (see the pixel identity check), so it is not tabled. **Decision unchanged: on
from Balanced.**

### Checks

- **Unit tests** (`tests/render/V524-roof-snow.test.ts`, 7 tests): the depth by pitch; a flat
  roof's layer covers its outline at the full depth, with the cornice reaching past the edge and
  drooping below it, and collapsing onto the roof with no snow; a 35-degree gable holds the depth
  for its pitch; a 70-degree gable holds none and a mansard only on its top; a courtyard stays
  open; a roof with props holds its snow inside the parapet, higher at the parapet and the stair
  housing than in the open, and clear of the plant; `buildContext`'s roof records, a hipped roof
  against plain blocks, and the tiles built near the camera, none far off, and kept through a
  rebuild. Round 2's `snowLip` test is gone with the attribute.
- **e2e** `tests/e2e/V524-wet-snow.spec.ts` now also waits for the roofs' layer (`data-roof-snow`
  triangles) in snow, in Standard and Model city.
- **Pixel identity against e3d58f54**, round 4's method and 72 frames (both trees in
  `vite --mode test`, Chromium on the GPU, 1200 × 800, reduced motion): 45 identical; 20 differ by
  one level on at most 24 pixels; Model city at Low in Lübeck by up to 146 pixels and in Munich by
  up to 3,900, its few trees, as round 4 found base against itself. Clear weather and Low are
  unchanged: the layer is built only while snow lies with the surfaces on, and the buildings'
  attributes without `snowLip` draw as before. (A first run differed by every label in Standard
  and the drawn styles: the scratch base tree's `node_modules` is a junction to the branch's, and
  its dev server refused to read the label font through it. Allowing that path made the labels
  match.)
- `npm run check` (typecheck, lint, format, unit tests, build) passes.

Pictures (local only, not committed), each before (e3d58f54) and after, in snow at noon and 16:00
on 15 January: Lübeck's old town gables, Munich's flat roofs by Gollierstraße, and Freiburg by the
railway, in Standard and Model city; close-ups of the eaves in Lübeck and Freiburg, and of a Model
city flat roof with a parapet, a stair housing and plant in Lübeck. There are also shots in
diorama, low poly, cartoon and line, and of Freiburg's domes, onions and mansards and Lübeck's
barrel roofs.

### Gaps

- No roof in any style has chimneys or vents, so there are no gaps or drifts round them. Drifts
  and gaps are only where the drawn styles put props: parapets, stair housings and plant. Standard
  has none of these, so its snow is even.
- The layer receives shadows but casts none. At 0.3 m its shadow would be a sliver at the eaves
  and not worth a second shadow pass.
- It is built within 400 m of the camera. Beyond that, only the roof's whitening shows.
- The layer's depth is the same on every roof that holds it fully. Wind does not move it, and it
  does not slide off in clumps or hang in icicles.
- Domes and barrels hold snow only on their flatter top, cut off where the pitch passes 60 degrees,
  with a cornice at that line.

## Gaps

- Puddles reflect the sky, not the scene (see above). Only the lamps' light reaches them.
- Where water drains comes from the map's own shapes, not survey data: no kerb heights, camber,
  drains or slopes. Outside the drainage map's 512 m square round the view, puddles lie only where
  the broad noise is high, which is far enough off to be a few pixels.
- Lit windows do not reflect in puddles. Only the sky, the sun and the street lamps do.
- Snow does not lie on walls' ledges, window sills or balconies: they are not in the meshes.
- Piles follow the walks' and the carriageway's edges onto free ground, so a square's or a
  courtyard's paving that is neither (and not parking) can take them. Snow is not piled on the
  carriageway's median strips or against walls by hand, and there is no drift by the wind.
- Piles are built round the view as it moves (at most 4 ms a frame), so a long jump shows the
  nearest tiles first and the rest within a second or two.
- The roofs' snow receives shadows but casts none (see round 6's gaps).
- A bank that crosses a tile's side is two meshes there (each tile meshes its own piles), which
  meet as two smooth ends, once in 128 m at most.
- Under a lamp, a faint line of the pool's light still traces a bank's rim: there the ground's pool
  quad (drawn a little nearer than it lies) and the bank's own layer, fading in over its first
  10 cm, overlap.
- Moving vehicles, aircraft and the apron get no snow. Only parked cars do.
- Meshes that appear after the weather turns are found by a scan every 2 s, so parked car models
  can be dry for up to 2 s; the drawn styles' ground cover and extras are taken at once (round 3).
- Level-crossing gear, tunnel mouths and moving trains, trams and buses take no snow.
- The rings on puddles move only while the view draws continuously, as the river's waves do.
- Line style is excluded by design.
