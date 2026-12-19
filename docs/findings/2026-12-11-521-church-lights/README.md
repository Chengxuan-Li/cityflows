# TASK-521: church facade lighting (2026-12-11)

Owner item of 2026-12-11, on `claude/model-city-style`: "add 1 task: church facade lighting; fix in
parallel, do not disturb current tasks." Nothing more was said, so the first step was to look at
churches after dark. Built on `claude/church-lights`, cut from `be6505f0`.

**Result.** After dark, churches are floodlit as European towns light them. Warm white
projectors stand on the ground at the foot of the walls, aimed up, and graze the stone: each throws
a bright cone at the base that widens and fades up the wall. Narrower beams carry the tower and the
spire softly to the top, so the tower no longer vanishes into the night sky. Cathedrals and landmark
churches are lit fully, parish churches less, chapels dimly. The windows are tall lancets glowing
softly and warmly from inside, in place of an office's grid of lit rooms. The lights come on at dusk
with the street lamps and are off by day. Every style has its own version, and Line stays ink. It is
on from Balanced up and off at Low ("Floodlit churches" in Visual quality, Light by source). It costs
nothing by day and very little at night (see "Measured").

## What was wrong

Seen at 21:30 and at dusk on 15 January, in Standard, Model city and the drawn styles, at
Freiburg's Münster and at Lübeck's Marienkirche, Dom and Petrikirche:

- **Standard lit churches like office blocks.** A church's walls carry the same window grid as
  every building (`buildingMaterial`: 3 m storeys from the facade's pitch, 2.8 m columns). After
  dark, cells of it lit at random from the building's seed, some cool white, up to the top of the
  Münster's 116 m tower. A nave read as a five-storey office.
- **The facades were dark.** Nothing lit a church but the sky and, in Model city, the light grid's
  street lamps, which reach 3 to 14 m up a wall. Both cities floodlight these churches. On the
  map they were dark masses.
- **The towers vanished.** Spires and the upper towers are lit by nothing at all, so the Münster's
  spire and the Marienkirche's twin spires disappeared into the night sky. In Model city even the
  Münster's whole bulk was a silhouette.
- **Model city's lancets** were dark at night, with a faint glow in some.
- **Low poly, cartoon and Line** took Standard's office grid of lit windows through their glow, as
  Standard does. The diorama drew its own grid on churches, as on every building.

Munich's bundled place is the Donnersbergerbrücke extent, which holds no Frauenkirche. Its seven
churches carry no heights, so they stand 10 m tall and have no towers. They are lit and pictured,
but the Frauenkirche itself could not be checked (Gaps).

## Design

Code: `src/render3d/church-lights.ts` holds the rules and the GLSL, wired into the building
material (`context.ts` `buildingMaterial`, `setBuildingLights`) and into the drawn styles' tails
(`style-looks.ts`, a `flood` code per look). The setting is `VisualSettings.churchLights`.

- **Which buildings.** A building whose OSM `building` value is church, cathedral, basilica or
  chapel (context.ts's facade kinds 4 and 5). Its level (`floodLevel`): 1 for a cathedral or a
  basilica, and for a church with a tower of 40 m or 1,200 m² of nave (the Münster, every big
  Lübeck church); 0.65 for any other church; 0.3 for a chapel, or a church under 180 m² (as
  `facadeKind` reads one). Each piece of the building (its `building:part`s too) takes the same
  level, so a tower lit from 52 m up is part of its church.
- **What the shader knows.** The walls' and roofs' `uv` attribute was unused (the buildings have no
  texture). A church piece's `uv` now carries the ground's height under the building and its level
  (`floodlit`). The shader reads it only where the facade kind is a church's, so other buildings
  are untouched. From it, each fragment knows its height above the church's ground, whatever piece
  it is on. The wall's place along the facade (`windowInfo.x`) places the projectors.
- **The floodlight** (`cfFlood`, and `floodFalloff`, its JavaScript twin), relative to the foot of
  a wall in front of a projector:

  E(h) = c(h, d) / (1 + (h/10)²) + T · (1 − 1/(1 + (h/10)²))

  The first term is the ground projectors. A beam grazing a wall from a fixture a few metres out
  gives an illuminance that falls off steeply with height, here flattened by the beams' aim so
  that it halves at 10 m. The cone c = 0.55 + 0.45 exp(−d²/w²), with w = 0.8 + 0.45 h, is each
  projector's scallop: projectors stand every 6 m (about one to a bay), and d is the distance
  along the wall to the nearest one. Where the 6 m spacing is under a few pixels the cone gives way
  to its mean, so it never shimmers. The second term is the tower's narrow beams, which take over
  as the ground's light falls off. T is 0.3 on walls and 0.45 on roofs and spires, which beams from
  the tower's galleries pick out. E falls monotonically from 1 at the foot to T at the top. Faces
  turned up catch less: from 1 on a wall to 0.15 on a roof above about 45° from vertical, so a
  nave's roof stays a dark mass over a lit wall and a steep spire is lit.
- **Colour.** 3000 K, the warm white of the LED retrofits that replaced sodium floodlights, at the
  top of the 2700 to 3000 K range that towns choose for stone. Drawn over a night photograph's white
  of 4000 K (von Kries, channel by channel: `floodColour`), it reads as warm stone, not an orange
  glare. Drawn raw, it turned red brick a pure red.
- **On and off.** The term is compiled in only under `CHURCH_LIGHTS`. `setBuildingLights` sets it
  while the street lamps or the lit windows are on and the switch is on, and clears it otherwise,
  as `LIT_WINDOWS` already was. By day the program is the one before, line for line once the
  preprocessor drops the blocks (a unit test checks the text). The level is the street lamps'
  (`SceneLight.lamps`: dusk to dawn, their intensity, and the lamps' "Lamps on" choice), so the
  churches light up with them. Without lamps ("Lamps on: Off") the windows still glow.
- **The windows** (pick: glow softly and warmly). Most town churches are lit inside in the evening,
  and a floodlit church whose windows are black reads as a cut-out. Under `CHURCH_LIGHTS`, a church
  wall drops the office grid. Standard and the styles that take its glow draw tall lancets instead,
  as Model city's facade draws them: bays of 5.6 m (3.6 m in a chapel) fitted to the wall's
  segment, a tier every 15 m, pointed in a church and round-headed in a chapel (`cfChurchWindow`).
  The glass is dark, which the floodlight hardly lights, and glows warm at 0.22 of a lit room's
  colour, each bay a shade apart. Model city's own lancets glow at 0.2 to 0.3 of its lit-window
  colour, leading dark across them, in every window.
- **Cost.** One flat varying test per building fragment and, on church fragments only, a few
  multiplies, an `exp` and the window's distance field. No lights, shadow maps, passes or textures.
  The only new data is the church pieces' `uv` values: the attribute was already there.

## Per style

| Style | Floodlight | Windows |
| --- | --- | --- |
| Standard | on the albedo, as emissive light (0.5 at the foot) | lancets, dark glass glowing warm |
| Model city | after the night, on its brick eased a third toward grey, with a little sheen on roofs and spires so a slate spire still shows (0.35) | its own lancets, all glowing softly, leading dark |
| Diorama | a warm wash (0.35), not on the glass: its dusk is light | its grid, glowing softly warm on churches |
| Low poly | smooth, without the projectors' cones (0.4): the faces stay plain | Standard's lancets through its glow |
| Cartoon | in three hard steps, cones and all (0.45) | Standard's lancets through its glow |
| Line | none: ink on paper | Standard's lancets through its glow, as its lit windows |

Model city's bloom (High) takes the brightest foot of a wall and the windows. The night's light
grid and the lamps' pools are unchanged.

## Measured

`bench/model-city-fx.ts`, 1920x1080, RTX 5070 Laptop (ANGLE D3D11), 240 frames after 40 warm-up
frames, the variants in alternating order each round. Each "on" variant is timed against the same
night with the switch off (`…ChurchOff`), whose program is the base's: with `CHURCH_LIGHTS` unset
the preprocessor drops every church block. Night: 20 June 22:30, lamps automatic. Medians over the
rounds, and the median of the per-round ratio (the GPU's clock states move whole rounds by up to
2x, so the paired ratio is the steadier reading).

| Variant (on vs off) | Place, view | GPU on / off (ms) | GPU paired | Frame on / off (ms) | Frame paired |
| --- | --- | --- | --- | --- | --- |
| Model city, Balanced | Lübeck, first view | 4.94 / 4.98 | +1.2% | 5.00 / 5.05 | +2.8% |
| Model city, High | Lübeck, first view | 5.24 / 5.00 | +5.0% | 5.30 / 5.11 | +6.1% |
| Model city, Balanced | Munich, first view | 2.77 / 2.65 | +3.0% | 2.87 / 2.68 | +3.8% |
| Model city, High | Munich, first view | 2.76 / 2.66 | +3.6% | 2.82 / 2.68 | +3.8% |
| Standard, Balanced (own run, 10 rounds) | Lübeck, first view | 0.698 / 0.665 | +5.4% | 0.705 / 0.705 | +0.1% |
| Standard, Balanced (own run) | Munich, first view | 0.521 / 0.501 | +5.0% | 0.907 / 0.882 | +8.7% |
| Standard, Balanced | Lübeck, Marienkirche close | 0.735 / 0.724 | +1.6% | 0.777 / 0.799 | −1.6% |
| Model city, Balanced | Lübeck, Marienkirche close | 3.48 / 3.39 | +3.0% | 3.54 / 3.45 | +2.5% |

All within the 10% rule, in absolute terms at most +0.24 ms GPU (Model city High, Lübeck) and
+0.03 to +0.04 ms in Standard. Standard's night frame is under 1 ms, so its frame times swing by
tens of percent from round to round; a first 6-round run of Standard in Lübeck read +19% frame
(+7.6% GPU) and the 10-round rerun +0.1% (+5.4% GPU). By day nothing is compiled in or drawn.

## Checks

- **Unit tests** (`tests/render/V521-church-lights.test.ts`, 8 tests):
  - the floodlight falls monotonically up the wall, from about 1 at the foot to under 0.6 at 20 m,
    and stays over 0.3 at 100 m; a spire is lit more than a wall at the same height; between two
    projectors the wall is darker than in front of one; a roof catches little;
  - the levels run chapel < parish church < cathedral or landmark (1), and are 0 for any other
    building;
  - the colour is a warm white (red over green over blue, blue still over 0.1);
  - `buildContext` gives a church's pieces and a chapel's their ground height and level in `uv`;
  - `setBuildingLights` sets and clears `LIT_WINDOWS` and `CHURCH_LIGHTS` alone, keeping the
    weather's `CF_WEATHER`;
  - without `CHURCH_LIGHTS` the building shader holds no church code once preprocessed and keeps
    the office grid's test unchanged;
  - Low has the churches off and Balanced and up on; settings stored before TASK-521 take their
    preset's value, so Low stays Low.
- **`npm run check`** passes (typecheck, lint, format, 3,005 unit tests, build).
- **Day and Low against the base.** 14 frames (Freiburg's Münster and Lübeck's Marienkirche, in
  Standard, Model city and low poly, by day at 12:00 and 15:00 and at night at Low), rendered by
  the base build (`be6505f0`) and this one, without labels. The buildings and every facade are
  pixel-identical. What differs is under 70 pixels a frame, by at most 7 levels in 255, on rail,
  platform edges and signal heads, nowhere near a church; two renders of this build alone match
  each other there in Freiburg. With labels on, the label placer also chose a different set of labels in some
  frames. Neither touches the building shader: by day and at Low it compiles to the base's
  program (unit test above).
- **Places.** The floodlight lives in the building material only. Places, the surroundings
  (legacy blocks) and every other mesh are untouched.
- **Pictures**, before and after at night (21:30) and at dusk on 15 January, Standard and Model
  city, at Freiburg's Münster, Lübeck's Marienkirche and Munich's largest church, plus each drawn
  style at the Münster. Kept out of git.

## Gaps

- **Munich's Frauenkirche** is outside the bundled Munich place (Donnersbergerbrücke), whose
  churches have no heights. Checked on its largest church instead.
- **No occlusion or shadows.** Every church wall is lit as if a projector stood in front of it,
  inner courtyard walls and the walls between a tower and its nave included. Real schemes leave
  some walls dark.
- **Which churches** comes only from the OSM `building` tag. A church tagged `building=yes` with
  `amenity=place_of_worship` is not lit, and a church tagged `church` that its town does not light
  is.
- **Chapels at 0.3** and parish churches at 0.65 are guesses at a town's priorities; no
  municipal scheme was read.
- **Legacy blocks** (Building details off, or beyond the detailed area) are not floodlit.
- **Line** stays ink by design; its glowing lancets come from Standard's glow.
- **The diorama** shows only a subtle wash: its dusk is already light.
