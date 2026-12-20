# Model city: a sixth map style

Date: 2026-12-09. Branch `claude/model-city-style`, local only: the owner asked that it is not pushed. It builds on the
drawn map styles (`2026-12-08-map-styles.md`).

## Owner brief

The owner shared six reference renders of a Dutch brick city:
- golden-hour aerials, far and near;
- an autumn canal close-up;
- a night aerial;
- a night quay.

The references stay private: they are not in git and not published.

The owner's decisions (2026-12-09):
- **Where:** a new entry in the Style menu, not a change to Standard. Since 2026-12-12 it is the style a viewer with
  no stored settings starts in (TASK-525); its light stays out of the 2D map.
- **Cost:** High and Ultra may cost more than the 10% frame rule; Balanced keeps the rule.
- **Textures:** procedural, in shaders. No image assets and no downloads.
- **Scope:** facades and roofs, trees, night lighting, labels and ground. Cycle lanes are out.
- **Parallel work:** another agent builds TASK-510 (tone mapping, sky, haze, focal blur), 511 (weather), 512 (water)
  and 513 (season). This branch takes their work when it lands on main and does not redo it.

## What the references show

The look is a model city: solid, warm, readable from a few kilometres up, and still detailed at street level.

1. **Buildings.**
   - Walls are mostly red-brown brick in several shades, with buff brick, white render and grey concrete mixed in.
   - Each building is one finish. Neighbours differ.
   - Close up, the brick bond is visible. From far off it averages to a tone.
   - Windows sit in floor-by-floor grids: white frames and dark glass that catches the sky.
   - Shopfronts are larger panes on the ground floor of street buildings.
   - Roofs:
     - Pitched roofs are terracotta or dark slate tiles, with rows across the slope and a lighter ridge.
     - Flat roofs are grey gravel or bitumen, with plant boxes and small rooftop structures (the diorama's props).
2. **Light.**
   - A warm low sun with long soft shadows.
   - Shade is cool and lit by a blue sky and green bounce, never black.
   - Contact darkening (ambient occlusion) where walls meet the ground, between houses and under trees gives the
     model its weight.
   - Highlights bloom slightly.
   - The grade is warm, with lifted shadows and slightly raised saturation.
   - Distance haze and a sky gradient: TASK-510.
   - A shallow tilt-shift focus on the subject: TASK-510's focal blur.
3. **Trees.**
   - Crowns are soft, lumpy blobs, a few lobes each. The top is lighter than the underside, light wraps round the
     crown, and each tree is a slightly different green.
   - Slim dark cypress cones are mixed in.
   - In autumn the crowns turn yellow, ochre and orange. In winter broadleaves are bare branches: TASK-513.
4. **Night.**
   - From above, the city is a carpet of warm points: lit windows on every block and street lamps along every street.
   - Each lamp has a bright head and a soft pool of light on the ground.
   - Windows vary: most warm, some cool white, many dark.
   - Highlights bloom.
   - Reflections in the water: TASK-512.
5. **Ground and labels.**
   - Grass varies slightly in tone. Sand and gravel plazas are pale. Sports fields have their lines.
   - Place names use a serif face, italic for water, light with a dark halo.

## What the app has today

- **The drawn-style framework (`style-pass.ts`, `style-looks.ts`):**
  - A variant of each material per style, with its own colour code per element.
  - A frame pass with outlines, haze, night glow and a print grade.
  - Background compilation, so switching never stalls a run.
- **The diorama style already has:**
  - A seeded building finish.
  - Window grids from the facade's `windowInfo` attribute: metres along the facade, metres up, floor pitch.
  - Smooth facade normals, rooftop props and shrub greenery.
- **Night:**
  - Lit windows: `LIT_WINDOWS` in the building material, seeded per building.
  - Additive lamp pools and camera-facing halos (`lights.ts`).
  - Vehicle lights.
- **Trees:** instanced kits (`vegetation.ts`) with low-poly spheres and cones, coloured by the foliage settings.
- **Labels (`render3d/labels.ts`):** one glyph atlas in Arimo, with halos in the red channel.

## Approaches

1. **A drawn style in the existing framework, with scene extras (chosen).**
   - Add `model` to `looks`, with its own building, roof, ground and tree code.
   - Add two frame features, ambient occlusion and bloom.
   - Add one scene extra: puffy tree crowns.
   - It reuses the variant swap, background compile and the frame pass. Every new piece is shared code that the
     next style can use.
2. **A richer Standard.** Rejected by the owner: the reference look is a new menu entry.
3. **A separate renderer (deferred shading, real lights).** Thousands of real lights would read best at night, but
   it doubles the render path and leaves 510–513 behind. Additive decals already give the night look cheaply.

## Design

### The style

- Id `model`, label "Model city", added in `MapStyle`, `mapStyles`, `looks` and the panel's labels.
- It is seeded (each building takes its seed) and uses smooth facades, like the diorama.

### Shading (the variant's colour code)

- **Light model:**
  - The sun is warm. Its share comes from three's shadowed direct light, as in the other drawn styles.
  - The fill is a hemisphere: sky blue from above, green-grey bounce from below.
  - Facing the sun lifts saturation slightly.
  - Shade is cool and never below a fixed floor.
- **Soft light (owner request of 9 Dec, after a reference frame with blurred tree shadows on facades):**
  - The shadow filter's soft edge is kept as it is. The other drawn styles still draw it as a line
    (`smoothstep(0.4, 0.6)`), which had made the Edge width slider all but invisible in the model style.
  - **Contact-hardening shadows** (`contactShadowChunk`, style-pass.ts): three's PCF lookup, extended with a
    search over a disk four times the filter radius. It tests the shadow map at the surface's depth and 1.5 m and
    6 m nearer the sun, estimates how far the blockers are, and widens the filter from 0.45× to 4× with that
    distance. A wall's shadow stays sharp at its foot; a crown's shadow on a facade blurs out. Twelve taps more
    than three's five, skipped where no blocker is in reach. Only the model style asks for it.
  - **Fill:** cool sky from above, warm bounce from the sunlit ground below and to the side. Shade keeps about
    40% of the sunlit level before the tone curve, about half after it. At golden hour the sky fill turns bluer
    and the bounce warmer.
  - **Tilt-shift:** a mild focal blur (strength 0.45) whenever the tone curve is on (above Low), with the focal
    blur setting off. Turning the setting on uses its own strength.
  - **Ambient occlusion** now starts at Balanced: it measured about 2% of the model style's GPU frame. Bloom stays
    at High.
  - Outlines are lighter: 0.06 of full ink, down from 0.15.
- **Light from the scene (owner request of 9 Dec, with four more reference frames):**
  - The style lights by the scene's sun and sky (`styleSunColour`, `styleSkyFill`: colour times intensity,
    relative to the Day light). The sun's own colour warms as it lowers; the panel's sun, sky fill, colour and
    exposure now change the model style, which they did not before.
  - **Fill:** the sky dome, a little bluer overhead, lights what faces up, so a shaded roof reads blue-grey. A wall
    sees half the dome and half the street and the sunlit walls across it, a warm bounce (sunlight times a pale
    brick albedo, more at a low sun), so a shaded brick wall stays brick. The fill is 0.95 of the dome and the sun
    1.12, for the references' high key: shade keeps about half the sunlit level after the tone curve.
  - Flat roofs are lighter (warm grey, 0xa9a6a0 to 0xc8c4bc), as the references' are.
  - Tone mapping, sky and haze controls in Effects are enabled for the model style, which takes TASK-510's.
- **High dynamic range under a filmic curve** (owner, 9 Dec, after a read of living-boston's renderer, MIT,
  github.com/RealMithrandir/living-boston): with AgX, ACES or Neutral tone mapping (`styleHdr`), the sun is 2.8
  and the fill 0.42, about five to one on a sunlit roof, as outdoors and as living-boston lights (its sun about six
  times its sky). With Highlights or Off the old 1.12 and 0.95 hold. The boost fades with the sun at the horizon,
  where nothing casts a shadow and a strong sun would light everything evenly.
  - After the curve, the look of Blender's AgX Punchy, as living-boston grades (`filmicLook` in `effects.ts`): a
    power of 1.5 (1.25 at night), saturation ×1.08 (×1.3 at night), a warm cast; before it a light vignette, and
    after the colour space a grain under one 8-bit step against banding. It runs in whichever pass tone maps: the
    frame pass, or the focal blur's when the tilt-shift is on. The warm grade's curve is not used then.
  - The model look chooses AgX. Highlights is still a choice, and looks as before.
- **Wall foot** (model style, walls with the window grid): the sky light on a wall falls to half at the ground and
  is full by about 9 m (three storeys), as the street hides the sky from a wall's foot. Sunlight is not touched.
- **Ambient occlusion strength** (`occlusionStrength`, 0–1, default 0.45, the viewer's): a slider under the
  checkbox. The old fixed strength was 1.
- **Style looks** (`styleLooks` in `lighting.ts`, owner request of 9 Dec): choosing a style sets its look, which
  the viewer can change afterwards; choosing a style again sets it again. Values the same change sets win.
  - Model city: exposure 1.05, sun 1.1 at 4500 K, sky 0.9, shadows on with soft edges at 1.6, occlusion at 0.4,
    no bloom or focal blur, AgX tone curve with sky and haze, natural foliage at 0.35 variation, building
    saturation 0.75. The 4500 K sun replaces the clock's own colour, so a low sun is less orange until the Colour
    control goes back to Preset.
  - The other styles put the light back to neutral (exposure, sun, sky, colour, softness, occlusion strength, foliage
    variation, blur strength, building colours) and leave quality alone.
  - The time of day, date, mode and place stay the viewer's in every style.
- **Building colours** (`buildingSaturation` 0–2, `buildingHue` ±30°, the viewer's, in the model style's panel): a
  saturation factor and a hue turn about the grey axis (YIQ), at the same luminance, on walls and roofs. The model
  look sets saturation 0.75: the references' brick and tiles are muted beside the palette's (owner, 9 Dec).
- **Urban ground** (`built-density.ts`): building footprints are filled into a 4 m grid and averaged over about
  28 m, giving the share built up around each point.
  - The model style's bare ground, and residential land use, draw as lawn where under about half the
    neighbourhood is built and paved where over about three fifths is, with a ragged edge from noise.
  - Commercial, retail, industrial, railway and construction land use stays paved whatever the density.
  - Standard draws all of it as before.
- **Buildings, by the building's seed:**
  - Finishes, by share: red brick (several shades, about 55%), dark brown brick, buff brick, white render, grey
    concrete, and dark glass for tall buildings.
  - Brick: courses 7.5 cm tall and bricks 22 cm long in a running bond. The mortar is lighter and each brick is a
    shade off its neighbours.
  - The bond is drawn only while a brick is wider than about 1.5 px. Past that it fades to its average, so it
    never shimmers.
  - Windows: the diorama's grid, with a white frame round dark glass. The glass takes a little of the sky colour
    on upper floors.
  - Shopfronts: on buildings with more than two storeys, about half get a taller pane on the ground floor and a
    dark fascia band above it.
- **Facade kinds** (owner request of 10 Dec): offices and churches get facades of their own; houses and flats keep
  the finishes above.
  - The kind is chosen when the buildings are built (`facadeKind` in `context.ts`), from what the city data
    already holds, so no archive changes:
    - churches: `building=church|cathedral|basilica|chapel`; a chapel by its tag or under 180 m²;
    - offices: `building=office|commercial|retail|supermarket|government|bank`, and untagged buildings 30 m or
      taller, 1,500 m² and 14 m or more, or 600 m² and 12 m or more on `landuse=commercial|retail`.
    - `amenity=place_of_worship`, `building:use`, `office=*` and `shop=*` are not in the city data; carrying them
      would change the schema and every bundled archive. In Lübeck, Freiburg and Munich only a few small
      churches are tagged `building=yes`.
    - Among the office kinds the building's seed decides: 28 m and taller mostly curtain wall, 8 m and lower
      ribbon windows or stone, the rest about two fifths ribbon, a fifth curtain wall, two fifths stone.
  - It reaches the shader as one more attribute, `facade`: the kind plus 0.9 × the building's variant, the wall's
    height, and where each wall segment starts along the facade and how long it is. Bays are fitted to each
    segment, a whole number of them, so a pier or mullion stands at every corner. Roofs and gables carry the kind
    alone. The other styles ignore it.
  - **Ribbon windows:** a band of blue-grey glass in every storey (about 55% of it), between tan, sandstone,
    concrete or white spandrels a shade apart floor by floor, with a shadow under each sill and under each band's
    head; mullions every 1.35 m; the street storey glazed nearly full height. About a seventh of the panes lit at
    night.
  - **Curtain wall:** a transom at each slab and one over the darker spandrel glass, mullions every 1.5 m, dark or
    silver frames. Each pane a slightly different tone, about one in seven catching the sky, and a broad sheen.
    At night about two fifths of the panes lit, warm and cool, scattered pane by pane rather than floor by
    floor; none by day, where a lit pane read as a beige panel. Its flat roof is darker.
  - **Stone office:** large punched windows in limestone, concrete or sandstone, every 2.7 m, the head and a jamb
    of each opening in shadow and a light sill under it; stone courses 0.6 m; a darker ground storey with taller
    openings.
  - **Church:** medieval brick (29 cm by 9.5 cm) in three shades. Bays of about 5.6 m between piers, which are
    darker and shade the wall beside them. Each bay has a tall pointed window of dark glass with diamond leading
    and saddle bars, and a shadowed reveal; windows over 1.3 m wide get a mullion, two pointed lights and a ring
    in the head, in light stone. Walls taller than about 20 m get a tier of windows every 15 m or so. A stone
    plinth with a weathering course, and a light band under the eaves. Pitched roofs are green copper or slate.
    At night the windows stay dark, with a faint warm glow in some churches.
  - **Chapel:** bays of 3.6 m, smaller round-headed windows, a lower plinth and band.
  - Every fine pattern (mullions, leading, stone courses) fades to its average where it would be finer than a
    pixel or two, and lit panes to their share, as the windows above do.
- **Roofs:**
  - Pitched faces, with tiles in rows across the slope (along the horizontal direction of the face):
    - terracotta where the map's roof colour is warm, else dark slate;
    - each tile is a shade off, and every row is offset by half a tile;
    - faded with distance the same way as the brick.
  - Flat roofs: grey gravel with a fine noise, and lighter edges.
- **Ground:**
  - Grass varies in tone over about 30 m.
  - Sand and gravel areas are pale and warm.
  - Water: see Water below.

### Frame pass

- **Ambient occlusion:**
  - Screen space, from the frame target's depth.
  - 12 samples in a hemisphere whose world radius grows with the camera's distance from its target: 2.5 m plus
    0.8% of the distance, at most 48 m (living-boston: 10 m plus 0.35%, at most 90 m). Close up it finds a wall's
    foot; from the air, whole street canyons and courtyards.
  - The radius shrinks in pixels with distance, and the effect fades past 1.5 km or four times the camera's
    distance, whichever is further.
  - The result is blurred over four bilinear taps and multiplied into the colour before the grade, a little cool
    (the blue channel least occluded), as an occluded corner still sees the sky.
  - At High and Ultra.
- **Bloom:**
  - Pixels brighter than a threshold are taken at half resolution and spread by a small chain of downsamples and
    upsamples (a dual-filter blur).
  - The threshold is lower at night.
  - At High and Ultra.
- **Grade:**
  - Warm highlights, lifted shadows and saturation ×1.08.
  - Since TASK-510 merged, the model style takes 510's CIE sky pattern and sun glow, fed with the style's own
    horizon colour (510's horizon is the theme's background, dark in the dark theme). The haze keeps the style's
    distances and takes the sky's colour at the horizon behind each pixel. The Sky and Haze settings turn them
    off; 510's tone curve applies to the frame, and the focal blur works as in the other styles.
- **Height fog** (owner request of 10 Dec), in place of the haze above, while Haze is on:
  - Standard's haze law (`effects.ts`): the air past 0.9 of the camera's distance to its target, Koschmieder's
    2% threshold at the visibility V, squared, so the subject stays clear: `T = exp(−3.912 x²)`.
  - The air's density falls with height, `exp(−h / H)` over the target's ground (none below it). `x` is the ray's
    length past the start times the density's mean along it, over V. For a straight ray from height a to b (in units
    of H) the mean is `(e^−a − e^−b) / (b − a)`, exact, so it costs one pass over nothing but depth.
  - V is the weather's visibility (TASK-511: clear 8 km, fog 600 m) times the viewer's Fog distance; H is the Fog
    height. Low H keeps the fog in the streets: towers, spires and hills stand out of it, and from the air a low fog
    hardly shows. High H is even haze.
  - The fogged colour is the sky's at the horizon behind the pixel, as before, so the far ground and the sky still
    meet. The diorama keeps the old capped haze.
- **Outlines:** none, apart from a faint crease darkening at weight 0.15.
- **Sun's shadow map** (every drawn style): fitted to what the lens sees, as before, then moved away from the camera
  by up to 0.3 of its half-width (more the lower the camera looks), where most of a tilted view's ground is, so the
  far half keeps its shadows. Its centre snaps to whole texels in the light's view and its size to twelfths of an
  octave, so shadow edges do not crawl as the camera moves, as living-boston fits its map.

### Guessed roofs (a scene extra)

- Most small buildings in the map carry no roof shape, so an old town drew as grey slabs where the references show
  tiled gables.
- Within 1.5 km of the camera target, the model style puts a gabled roof (hipped for about a fifth) on 85% of the
  untagged buildings that are one outline, 30–450 m² and 4–20 m tall, leaving halls, sheds, churches, offices and
  apartment blocks flat. The pick is by the outline's hash, so it holds across rebuilds.
- The pitch is roughly 40° over the short side, 2–6 m tall, built by the app's own roof code on top of the flat
  roof and drawn with the building material. Roof props skip the roofed buildings.
- Display only: the city data and the other styles are untouched.

### Pitches (a scene extra)

- Sports pitches (green areas tagged `pitch`) within 1.5 km get mown stripes about 6 m wide and white lines, fitted
  to the pitch's smallest bounding rectangle a metre inside the outline.
- A football-sized pitch (45 m by 28 m or more, in proportion) gets the Laws of the Game layout scaled to it:
  boundary, halfway line, centre circle, penalty and goal areas. A smaller court gets a boundary and a centre line.
- The greenery extra no longer puts shrubs on pitches, in every drawn style.

### Trees (a scene extra)

- While the model style is shown, the kit trees are hidden and puffy crowns are drawn in their place.
- They come from the same tree list (position, height, crown size, kit) and the season's colours.
- **Crown:** three to five lobes, each an icosphere (detail 2) displaced by value noise. The geometry is built once
  and instanced, with four variants chosen by the tree's seed.
- **Shading:**
  - A vertical gradient: a darker underside and a lighter top.
  - Wrap lighting.
  - A hue shift per instance within the foliage colour variation.
- Cone kits stay cones, slimmer and darker (cypresses).
- Bare winter trees: until 513 lands, the existing bare kit is used as is.
- Extras are built within 1.5 km of the camera target, like the diorama's. Beyond that, the kit trees take the
  style's colours.
- **Branched trees up close** (`branched-trees.ts`, owner request of 9 Dec):
  - When the camera is within 700 m of its target, the trees within 140–320 m of the target (nearer camera, wider
    ring) are drawn with wood.
  - Broadleaves: a tapered trunk forks into five or six limbs, each with two branches, and leaf clusters at the
    branch tips and part way out, so the limbs show between them.
  - In winter: bare limbs, branches and three twigs per branch tip.
  - Conifers: a visible stem under five or six drooping whorls.
  - The instances are copied from the kit mesh into a branched mesh per kit when the target moves 25 m. The puffy
    crowns and kit trees skip those instances in their vertex and shadow shaders, by the instance's position.

### Grass and ground cover

- **Grass** (`grass.ts`, every style, Standard included): lawns and meadows are drawn by one shader instead of the
  grain texture.
  - It draws mown patches, dry patches, clover clumps, a blade grain that fades where a pixel spans more than a few
    blades, and sparse flowers in meadows.
  - Colours come from the place's climate zone (`climateZone`) and the season the trees show. A Mediterranean or
    arid summer is drier and more straw, a temperate winter dull olive, spring fresher.
  - The palette's own green sets the brightness, so the light and dark map palettes hold.
- **Ground cover** (`ground-cover.ts`, model style): grass tufts, wildflowers and low shrubs on lawns and meadows
  within 450 m of the target, rebuilt after 200 m, at most 24,000.
  - A world noise map decides where they grow: dense drifts and bare stretches, the same on every rebuild.
  - The climate sets how much grows; the season sets whether it flowers.
  - Tufts are drawn as the lawn (no outline round each), flowers as markings, shrubs as trees.

### Shrubs, groves and track beds (owner request of 10 Dec)

- **Shrub shapes** (`shrubs.ts`, every style that draws shrubs): five low-poly shapes, a lumpy mound, a
  multi-lobed cluster, an upright bush, a low spreading bush and a rounded hedge, picked by a hash of the
  shrub's position, with a random turn and a mild stretch. One instanced mesh per shape. Along a park's edge,
  hedges and mounds are more common and hedges turn along the edge.
- **Shrub colours** (`modelShrub`, model style): by the season the trees show, as bright as the trees' leaves,
  so a shrub reads as foliage at noon, golden hour and dusk rather than a dark blob.
  - Spring fresh greens, summer deeper greens.
  - Autumn oranges, russets and browns, a fifth evergreen.
  - Winter: about two thirds bare brown twigs (a `twigs` shape of thin forked stems), the rest dark evergreen.
- **Nothing grows on track** (`vegetationClearance`, `render/vegetation.ts`): in 3D the beds of rail and tram
  track at or above ground, half a metre wider each side, join the places trees keep off (roads, paths,
  buildings, water, pitches). The 3D view's trees in every style, and the drawn styles' shrubs, flower beds,
  tufts and groves, use the same test; it also keeps shrubs off footpaths. The placement itself
  (`placeTrees`), the 2D map and the street furniture placed around the trees are unchanged.
- **Tram grass beds** (model style): one even lawn green, without the bed's mottle, lit by the sun's height
  as a lawn is; the rail paint is unlit and drew pale under AgX before. They take no sun shadow.
- **Groves** (`groves.ts`, model style, a scene extra): more trees on parks, meadows and other green areas
  over 600 m², and on open residential ground (under about a third built up), within 1.5 km of the target.
  - A world noise map (`groveDensity`, about 60 m drifts broken by 19 m clumps) places them: groves where it
    is high, thinning at their edges, clearings where it is low. At most one tree per 8 m cell, none on an
    existing tree's cell, at most 6,000.
  - Drawn by the same kit and puffy-crown code as the map's trees, in the same look, branched up close.
  - A canopy (owner, 18 Dec: denser, with more volume, as the references' parks): groves start lower on the
    noise (0.34 rather than 0.42), and a park's trees grow bigger the deeper in the grove they stand, crowns 5
    to 9 m and 8 to 17 m tall, so neighbours touch. Each park tree has up to three shrubs just outside its
    crown, more at a grove's thin edge than deep inside it. Trees on residential ground keep the old sizes.
- **Painted crowns** (18 Dec, `modelLeaves`): a crown is lit as one rounded volume (its direction from an egg
  round the crown's middle), darker underneath and warm on top, with fine flakes of leaves over it, about a
  seventh of its radius, that fade where a flake is a pixel or less. Before, half-radius clumps each lit on
  their own made a crown read as a heap of lumps. Conifers are a greener band, their whorls rounder.
- **Shrubs as foliage:** the ground cover's and the greenery's shrubs take the crowns' painted leaves. The
  greenery's flower beds become low leafy mounds dotted with blossoms of the bed's colour.
- **Water plants** (`water-plants.ts`, model style, a scene extra, owner request of 18 Dec): a walk along every
  bank within 1.5 km of the target, a step every 1.3 m, places them by world noise, the same on every rebuild.
  - What grows depends on the water: still water (a pond, a lake, or an untagged body that is round enough)
    takes lily pads, reeds and willows; flowing water (river, canal, stream) reeds and willows; a fountain,
    pool, harbour, dock, marina or lock nothing.
  - **Lily pads:** notched discs 0.9 to 2 m across in drifts from about a metre off the bank, at least a metre
    from every bank, none under a pier; one in ten has a pink or white flower in summer. None in winter.
  - **Reeds:** clumps of blades about 1.5 to 3 m tall with a few seed heads, straddling the edge, only off a
    soft bank: the ground 1.5 m inland clear of roads, paths and piers, and not in town. Straw in winter.
  - **Bank trees** (`willows` in the code): a short trunk under a rounded crown of seven overlapping blobs, as
    the other trees' crowns (owner, 18 Dec: no hanging curtain), 2.5 to 5 m inland,
    at least 8 m apart, not in town, drawn with the crowns' painted leaves. Golden in winter. Only by
    water over 400 m² (reeds over 120 m²), so a garden pool takes neither.
  - **Bank shrubs:** a thicket of the season's shrubs 1 to 4 m inland along a soft bank, by its own noise.
  - Denser (18 Dec): reeds in stands of one to three clumps a step wherever their noise passes 0.36, pads
    in larger drifts, more willows.
  - All drawn as trees; willows and reeds cast shadows, and every plant shows in the water.
- **Ground cover**, changed:
  - Tufts cover lawns and meadows evenly (a jittered 1.1 m grid, sparser in a dry climate; 1.5 m before 18
    Dec), one colour with a slight shade per tuft; the nearest 60,000 to the target (24,000 before).
  - They also grow on open residential land within 260 m of the target, where the ground's shader draws
    lawn (under about two fifths built up), off roads, lots, buildings and water. Other bare ground may
    be sand or a yard and takes none. Farther off the lawn's shader grain stands for them.
  - Shrubs twice as many (18 Dec), on a 2 m grid.
  - Shrubs gather by the groves' noise map: thickets at the groves' edges, an understorey under them, a lone
    shrub now and then. Flowers grow in patches of one colour.
  - Greenery's loose shrub groups gather in the same thickets in the model style.
- **Paving** (model style): asphalt grain, patches and repaired strips on roads; small warm pavers in stretcher
  bond on walks; concrete slabs on paved squares and car parks; a stone-dust grain on bare ground. Each fades to
  its mean before it can shimmer.
- **Car parks** (10 Dec): lots and roadside bays are asphalt, as the roads are, with the stall lines as markings.
  - The drawn styles told a lot by its colour. The light palette's lot colour is the walks' (so lots drew as pavers);
    the dark palette's matched nothing, so lots kept the dark map's grey, which the model's AgX curve took to black.
  - Lots are now a part of their own (`lot` in the style parts), drawn as each look's `lots` element: road in the
    model city, walk in the other drawn styles, as the light appearance already drew them.

### Night

- **Lit windows:** the diorama's per-cell pattern, more windows lit, the glow raised.
- **Lamp pools:** the existing pools at 1.3× radius, warmer and brighter in the model style. With bloom, each lamp
  head reads as a point.
- **Halos:** brighter.
- **Ground:** the darkened ground keeps a little green and the road a little blue, as in the night references.
- In the model style the lamp pools are drawn 1.3× wider and 1.2× brighter, the halos 1.4× brighter.
- **A readable night** (owner, 10 Dec: at 22:30 everything outside the lamp pools and lit windows was black; the day's
  light times about 0.08 went to black under AgX). The style's night still dims the day's light; a night light is
  added in its place (`nightLight` in `modelShade`), all of it linear before the tone curve:
  - **Sky:** the scene's sky fill, as luminance to the 0.8th power (the eye adapts a little), tinted blue-violet
    (0.6, 0.72, 1.4), times 0.47 (18 Dec: bluer and ×3.6, below); full on what faces up, 0.3 on what faces down. It follows the scene's sky, so
    twilight dims smoothly into night: the blue hour is about four times as light as 02:00. Roofs read blue-grey
    against the sky.
  - **Moon:** the moon's level, cool (0.62, 0.72, 1.0), on what faces it, times 0.03 (18 Dec: ×0.3).
  - **City glow, warm (1, 0.6, 0.32):** from the light grid below. Lamps light walls within about 14 m of the ground
    (a quarter of that on what faces up: the pools already light the ground), lit streets lift walls and ground
    below about 20 m, and a built-up block lifts its walls a little more than its roofs, by the lit windows'
    share. Its levels are the scene's lamps and lit windows, so 02:00, with fewer windows lit, is darker.
  - **Sky colour:** a dark blue (0.008, 0.011, 0.028), lighter at the horizon, is added to the sky and the fog's air
    at night, where TASK-510's sky goes black.
  - Day is untouched: every term is multiplied by the style's night, 0 by day.
- **Dusk and a blue night** (owner, 18 Dec: early evening was oversaturated, dark and without the evening's blue;
  night lacked the sky's light and was too dark). The style's night had been the lamps' level, which is full from
  the sun 4° up and under the Evening light, so dusk was drawn as night: the day's light times about 0.08
  through a green tint, the low sun's angle flattened, and AgX's grade at ×1.3 colour.
  - **Two levels.** `styleNight` stays the lamps' and windows' level. A new `styleDark` (`nightDepth` in
    `lighting.ts`) is how dark the sky is: 0 by day and under the Evening light, 1 under the Night light, rising
    with the clock's sky from the horizon to 12° below. The day's light fades by `styleDark`, not by the lamps.
  - **Dusk** (`eve`, from the sun 15° up, or the lamps on, until the sky darkens): the low sun is peach and gold
    rather than the scene's orange; the shade lavender and lifted (×2.6 at full dusk), the warm bounce off walls
    less; a surface's own colour greys by about half; the sky's horizon turns mauve and its zenith soft blue,
    and the haze takes the horizon. The sun keeps its angle until the sky darkens.
  - **Night:** the sky's light (×3.6, bluer, 0.42 : 0.62 : 1.65) and the moon (×0.3) replace the day's;
    surfaces lose 70% of their own colour, as the eye does; crowns take a little more of it, so they read teal;
    water is a dark blue lit by the same sky. The lamps' and windows' warm light still comes with the lamps.
  - **Grade:** AgX's look takes `styleDark` (and 0.7 of dusk) as its night: a power of 1.15 instead of 1.5,
    no extra colour and no warm cast. Bloom and the glow floor follow `styleDark`, so dusk does not bloom.
  - **The dusk sky** (owner, 19 Dec: under the Evening light the sky was the day's). TASK-510's sky takes its
    zenith from the horizon through the clear air's blue, so the dusk's zenith never showed and the horizon,
    only 55% mauve, stayed the day's pale beige. Now the horizon goes 85% of the way to a warm mauve
    (0xb98f9c) and dims by a fifth, and above it the sky gives way to the dusk's blue (0x4a5c9e, 90% of the
    zenith), fully by about 17° up (`styleSkyDusk`); the water reflects the same sky. Toward the sun the glow
    stays warm and fades to lavender above.
- **Grey days and fog** (owner, 18 Dec: overcast and foggy days were oversaturated; fog at night was not
  foggy). `styleOvercast` is how grey the day is: cloud cover from a half to whole, or visibility from 3 km
  down to 800 m, by day. It lifts the shade ×2.1, takes 35% of a surface's own colour and gives AgX's look
  three quarters of its night grade, as dusk does. At night thick air (`styleFog`) takes 40% of the sky's
  and moon's light off the city, its haze is a lit grey (0x7c7884) instead of the night sky, and it
  starts at a third of the distance to the target instead of nine tenths, so the street under the camera
  is veiled too.
- **Light grid** (`light-grid.ts`), built with the built density, when the model style is chosen: one RGBA8 texture
  over the city in 4 m cells (at most 2048 a side). R: each lamp's pool (its radius times 1.3), 1 at the foot;
  G: R averaged over about 50 m, scaled so a lit street reads about 1; B: the built density averaged the same way.
- **Light in the fog** (frame pass, while Haze is on, at night): lamp light scattered toward the eye.
  - The air scatters `β = 3.912 / V + 3.912 / 4 km` a metre at the ground (Koschmieder; the second term is a
    town's haze, so a clear night still glows a little), half again in rain or snow, times the height fog's
    density `exp(−h / H)`. V and H are the fog sliders, so thicker or lower fog glows more.
  - Two short marches along the view ray, jittered per pixel: six steps through the air below 11 m, where each
    lamp stands in a column of light, its pool's profile raised to a power from 1 at the ground to 4 at 9 m, so it
    narrows to the head; four steps, closer together near the eye, through the 60 m over the ground, where every
    lit street and block has a dome of light that thins over 25 m. Steps too long to find a column (over about
    4–24 m) take the street's mean. Each step adds β × density × light × step × `exp(−β × depth to the eye)`.
  - **Sky glow:** the grid's street and block light round the camera's target (25 samples over 1.6 km) lights the
    sky at the horizon and the fog's air, warm, more under cloud (×(1 + 1.5 × cover)) and in thicker air.
  - **Mist round the lamp heads:** the halos' quad grows by `1 + 2a` and a wide soft glow of `1.2a` is added, with
    `a` the air's β over fog's; the halo itself keeps its size.
  - Ten taps of the grid a pixel, only at night with Haze on; nothing by day.

### Water (TASK-512 in the drawn styles, 10 Dec)

- **What it takes from Standard:** the reflective surface (`water-shader.ts`): its waves, roughness, sky and
  reflected scene. The drawn styles colour it in their own variant (`style-looks.ts`, the `water` element), drawn
  through their frame pass, and the reflected scene is drawn with their variants too (`StylePass.reflected`).
- **Settings:** as Standard. Flat draws exactly as before in every style (checked pixel for pixel against the
  branch's base). Reflective follows the Water setting; the reflected scene only where Reflected scene is on, which
  no preset turns on (Standard measured +12% while moving, TASK-512). Low stays flat.
- **From living-boston's water:** Fresnel's law raised toward a mirror on calm water; a body colour by the distance
  to the bank (green-grey by the quays, deeper blue-green in the middle), lit by the sky dome and a little by the
  sun; drifting ripples (a baked ripple spectrum since 19 Dec), faded where finer than a few pixels; after dark only what is
  brighter than daylight surfaces is drawn out into streaks toward the viewer, broken by noise. Done here in the
  style's own light and grade, with the app's own waves and sky; nothing copied.
- **Distance to the bank:** a grid of 2 m cells (at most 2,048 a side) over the water's rings, a chamfer distance
  up to 48 m in one byte, made once when a drawn style's reflective water first shows (`water.ts`
  `shoreDistance`).
- **Model city:**
  - Ripples by the waves' height: glassy on the Stadtgraben, more texture on the Trave, calmer within 8 m of a quay.
  - The reflection's blur is a fifth of the unresolved waves' over calm water's, plus the ripples': facades and
    trees show as soft wobbling colour, not the lake-like smear Standard's physical blur gives a canal seen far off.
    The blur never spreads past a level and a half of mips, so a night picture's lights do not wash the water.
  - The water darkens within 4 m of the quays (less sky reaches it).
  - After dark the lamps' heads and halos are drawn in the reflection too (only in the drawn styles' pass), and
    lit windows and lamps stretch into broken columns. With Reflected scene off, the sky alone: warm by day, dark at
    night.
  - The sun's glint by Standard's GGX, in the style's high dynamic range.
- **Diorama:** the dark slate of its palette, the reflection grey and soft, as a model under dusk light.
- **Low poly:** flat triangles of 6 m, each tilted its own way and turning slowly, so sky and scene break into
  facets.
- **Cartoon:** its bright flat blue, unshadowed like its flat water, the reflection in two tones, a pale band at
  grazing angles, white wave strokes drifting with the wind, a hard glint.
- **Line:** keeps the flat water. Ink on paper in two tones; a reflection would be a third, photographic layer.
- The frame pass draws no edges inside the water: its waves would otherwise outline themselves (the cartoon's far
  water went dark with them).
- Left: the reflected windows blur to colour at a distance. The diorama draws its flat water near white (as
  before), so switching it to reflective, slate, is a visible change.
- **Painted wavelets** (owner, 18 Dec: "show some wavy"; with TASK-522's smoke field merged from
  `claude/water-smoke`): from the model's usual height the ripples' reflections are too fine to read and the
  water looked glassy. Short broken crests across the wind, about 2.6 m apart, lighter on the crest (×1.3 and a
  touch of the horizon) and 6% darker between, drift downwind; fewer on a slick (×0.4), by the quays and in
  rain, and gone where a crest would span under a few pixels. The ripples' amplitude is 0.012 to 0.05 (was
  0.008 to 0.035).
- **A ripple texture** (owner, 19 Dec: the reflection is right, its texture and the waves' are not). The ripples
  were value noise, soft blobs that only wobbled the reflection, and the smoke field drew 14 m marbled patches by
  changing how much the water mirrored (×0.55 to ×1.15) and tilting the cat's-paws toward a higher sky.
  - `water-ripples.ts` bakes a tiling 256² texture once: 72 wind ripples, wave vectors whole numbers of cycles
    across the tile, wavelengths a third to a twenty-sixth of it, directions round the wind by cos² (12% across
    it), heights by k^-1.25 with Rayleigh spread and random phase; slopes in units of their rms, and the height.
  - The model city's water reads it in two layers drifting downwind: a 9 m tile (0.45 m/s) and a 23 m one turned
    22° (0.28 m/s), over the 21 m swell, now at about a third of its weight. Mipmaps average the ripples out where
    finer than a pixel, so far water stays a mirror; the reflection, its streaks and the lamps' columns break along
    the ripples as before.
  - The slicks and cat's-paws now show through the ripples (×1.6 against ×0.7 their height) and hardly through
    the mirror (×0.88 to ×1.04, the sky 0.04 higher instead of 0.14), so the marbling is gone.
  - The painted wavelets are half as strong (×0.2 crest, 3% between), under the ripples' own texture.

### Labels

- Superseded (owner, 2026-12-19): every style sets its labels alike, in Cormorant Garamond italic 500 (the
  wiki-ui-alignment serif, bundled with the site) with letter spacing (0.12 em) and the interface's text
  and accent colours (`src/render/labels.ts`, `src/render/style.ts`). In 3D they lie flat on the ground,
  sized in metres by their objects (`src/render3d/labels.ts`). The notes below record the first version.
- With the model style shown, labels use a serif stack: `Georgia, "Times New Roman", "Liberation Serif",
  "DejaVu Serif", serif`, set lighter than the sans (bold for stations, semibold for places, regular for streets).
- Italic water names are left for later: the label layer has no water label kind today.
- This is a system stack, not a bundled font: adding a font package would be a download the owner did not clear.
  The look is close on Windows and macOS. Bundling a font is the owner's call.
- The label layer builds a second glyph atlas for the serif face and lays out with its metrics, so placement is
  right for the face drawn.

### Settings

- Two new visual settings: `ambientOcclusion` (on from Balanced) and `bloom` (on from High).
- `shadowSoftness` (0.25–3, default 1): the soft-shadow edge width, shown as "Edge width" under Shadows when Soft
  is on. It scales the PCF disk radius in every style.
- They act only in the model style for now. The panel shows them in 3D when the model style is selected.
- `fogDistance` (0.1–4, default 1) times the weather's visibility, shown as the distance it gives, and `fogHeight`
  (5–5,000 m, default 600 m): the height fog's sliders, under the building colours while Haze is on. Both move in
  steps of their logarithm. The style looks put them back to 1 and 600 m. The weather's visibilities moved to
  `weatherVisibilityM` in `lighting.ts`, so the panel reads them without the 3D view's code.

## Costs and limits

- The variant and extras cost about the same as the diorama's.
- AO (12 taps plus a blur) and bloom (5 levels) are the new frame costs. They are measured at 1920×1080 in Lübeck
  and Munich and are allowed past 10% only at High and Ultra.
- The serif labels depend on fonts installed on the viewer's system.
- Not done here:
  - cycle lanes (owner);
  - weather and season;
  - sky, haze, tone and blur (510–513), taken when they merge.

### Measured

`bench/model-city-fx.ts`: 3D, canvas 1920×1080, Chromium on the GPU (RTX 5070 Laptop, ANGLE D3D11), no vsync, the
place as the 3D view first frames it. GPU time by the view's timer query, median of 5 rounds against Standard at
Balanced (1.56 ms Munich, 2.01 ms Lübeck).

| Variant | Munich GPU | Lübeck GPU | Munich frame | Lübeck frame |
| --- | --- | --- | --- | --- |
| Diorama, Balanced (reference) | +18% | +12% | +8% | +1% |
| Model city, Balanced | +13% | −1% | +4% | +19% |
| Model city, High, no AO or bloom | +13% | −1% | +8% | +2% |
| … with AO | +18% | 0% | +24% | +69% |
| … with bloom | +27% | +12% | +96% | +193% |
| Model city, High (AO and bloom) | +22% | +13% | +69% | +195% |

- At Balanced, Model city costs no more than Diorama, the drawn style already shipped. What both cost over Standard
  is the drawn styles' frame target and post pass, not Model city's own shading.
- The frame column moves by ±15% between runs: at about 0.7 ms a frame it is bound by the CPU and the compositor.
  Standard at High alone measured −6% to +15% GPU and −1% to +31% frame across two runs.
- Bloom is the dear part: about 1 ms more a frame (10 render passes, each with its own target change) and +10 to
  +15 points of GPU. AO adds about 5 points of GPU and 0.15–0.45 ms a frame. Both are on only from High up, where the
  owner allowed more than 10%.
- The high dynamic range look (AgX and its grade, the wider occlusion, the shifted shadow map), 9 Dec, 3 rounds
  with the dev server's own 3D tab open on the same GPU: the AgX variants against the same variants with
  Highlights, frame time +0.9% to −1.7% (Balanced) and +2.0% to +2.3% (High); GPU time −5% to +4%, apart from one
  Lübeck Balanced round at +21%. Within this run's noise; the absolute costs against Standard were disturbed by the
  other tab and are not used.
- The height fog, 10 Dec, 5 rounds, with four other agents' work on the same GPU: the model city at Balanced
  against itself with Haze off, in the same rounds, frame −1% (Lübeck) and −13% (Munich), GPU +7% and −27%; in low
  fog (600 m, H 40 m) GPU 0% and −7%. It adds a dozen operations and two exponentials a pixel to a pass that already
  ran: nothing measurable. Model city at Balanced against Standard measured +20% and +6% frame, the diorama +27% and
  0% in the same run, so the drawn styles' share is as before; GPU times against Standard were disturbed (the
  diorama, unchanged, at +378%) and are not used.
- Facade kinds, 10 Dec, 3 rounds each, one run before and two after, with other agents on the same GPU: Model city
  at Balanced, GPU 2.48 ms before and 2.69 to 3.01 ms after in Lübeck, 2.28 ms before and 2.23 to 2.56 ms after in
  Munich. Against the diorama in the same run (which the change does not touch), −21% to +6% in Lübeck and +2% to
  +14% in Munich. Standard alone moved from 3.1 to 6.3 ms between runs, so this is noise, not a cost. Plain
  buildings pay one comparison more; the new code runs only on the pixels of offices and churches, about 4% to 6%
  of the buildings.
- The drawn styles' water, 10 Dec, with other agents on the same GPU (rounds swing from 0.3× to 1.3×), the
  reflective water against the flat in the same rounds (`--only`, `--orbit`, `--at` in `bench/model-city-fx.ts`):
  - Model city at Balanced, the place as first framed, 7 rounds: frame −2% (Lübeck) and +1% (Munich), GPU −14%
    and −6%. A 5-round run gave frame +12% and +10%, GPU −7% and −11%: noise, either way under 10%.
  - Over the Trave (`--at -110,-430,3,14,-90`), turning 0.1° a frame, 5 rounds: Balanced frame −2%, GPU −3%; High
    frame −3%, GPU +1%; cartoon frame +3%, GPU −7%.
  - With Reflected scene on (no preset), turning: Balanced frame +26%, GPU +17%; High +27% and +9%. As in
    Standard, it stays off by default.

- The night light and the light in the fog, 10 Dec: `bench/model-city-fx.ts` with night variants (22:30 at
  midsummer, clear and fog), and a local copy of it that opens the code before and after in two pages of one
  browser and alternates them every round (5 rounds), so the other agents' load on the GPU falls on both. Model city
  at Balanced, GPU time before → after: Lübeck clear 2.28 → 2.22 ms, fog 2.34 → 2.20 ms; Munich clear 2.25 →
  2.27 ms, fog 2.16 → 2.30 ms (+7%); frame time +3% and 0% in fog. By day the same pixels; GPU 0% (Lübeck) and +10%
  (Munich, where Standard in the same pages read 1.71 and 0.53 ms: noise). A first try spread the fog's mist five
  times the halo's size and cost +13% to +19% in fog; the halo quads draw into the multisampled target, so the mist
  now spreads three times.

## Left to the builder

- Exact palette values, brick and tile sizes, AO radius and bloom threshold, tuned against the references.
- Comparison renders stay local, like the references.
