# Land cover: kinds, colours, textures and vegetation (2026-12-12)

Built on `claude/land-cover` (on the Lübeck region branch) and ported to main on 2026-12-19
without the region's parts (its tiles, land cover supplement, far ground and focus build). The
owner asked for the rural land around Lübeck (fields, orchards, meadows, heath, scrub, woods,
wetland, golf, hedgerows) to read as such: each kind with its colour, a procedural texture and its
vegetation, on the 2D map and in 3D, tested on a small place first. The measurements below were
taken on the branch; those of the region alone came with the tiled mode's merge (2026-12-21) and
are in the last section.

## 1. Inventory

`bench/land-cover-inventory.ts <place id | file.osm> <west> <south> <east> <north>` lists every
land cover tag in a box (areas, hectares, the refinements they carry), the kinds the importer
makes of them and the hedge and tree-row lengths. Areas are the importer's (multipolygons
assembled), clipped to nothing: an area counts whole if it touches the box.

**Extracts fetched before land cover lack the countryside.** The Lübeck region's 22 km square,
fetched with the app's query of version 14, held 11 ha of farmland; fetched again for land cover
only, 18,060 ha (37 % of the square), with 610 ha of wetland, 136 ha of heath, 107 ha of golf and
432 km of hedges where it held none. The bundled places keep their committed extracts, so they
gain their fields and hedges only when re-fetched. Refinements are rare there: 128 forests and woods
carry `leaf_type`; 2 fields of 1,111 carry `crop` or `produce`; wetland mostly carries `wetland=*`.

**The test place**, Wulfsdorf and Beidendorf south of Lübeck (2.7 km square, 720 ha): farmland
294 ha (41 %), meadow 172, scrub 42 (65 thickets), grass 16, forest and wood 17, allotments 5.5,
wetland 4.4 (one reedbed), a plant nursery, a meadow orchard; 16 km of hedges (Knicks) in 83
ways, 1.3 km of tree rows.

The test place's tables are at the end (section 9).

## 2. Sources

- **OSM only.** Every kind comes from OSM tags. An open raster to fill untagged land (ESA
  WorldCover 10 m, CC BY 4.0; CORINE Land Cover 100 m, free with attribution under the Copernicus
  data policy) was looked at but not used. With land cover fetched, its kinds tag about 37,700 ha
  of the Lübeck square's 48,400 and built land use (residential, commercial, industrial, rail,
  construction) 7,830 ha, overlaps counted twice; the rest is mostly water, roads and rail. A 10 to
  100 m raster would add little here but blocky edges against OSM's fields. It stays an option for
  places with poorer tagging, as a separate, optional context source with its own licence entry.
- **Query version 16** (`src/importers/overpass.ts`) asks for all of these (on the branch it was
  version 15; main's version 15 added `leisure=nature_reserve`, which version 16 keeps). Bundled
  places keep their committed extracts until re-fetched; they then gain their fields and hedges.
- **Multipolygons' inner ways.** A relation's member ways were all its own, never shapes of their
  own. Many fields, wetlands and woods are multipolygons whose inner ways carry their own tags (a
  pond in a wetland, scrub or a farmyard in a field: 266 in the region's land cover). The context
  importer now draws such an inner way as a feature of its own (`polygonSources`'s `ownInners`);
  outer ways stay the relation's (old-style tagging put the area's tags on them).
- **Land cover since version 16 makes no places.** The places importer and the parking importer's
  lookup of a place's footprint pass over land cover only version 16 asks for
  (`landCoverSinceV16`: farmland, farmyard, orchard, vineyard, nurseries, greenhouses, flowerbed,
  greenfield, brownfield, quarry, landfill, spoil area, animal keeping, heath, wetland, fell, moor,
  dune, bare rock, scree, mud, golf, dog parks, commons, grave yards). As shapes, their
  multipolygons took a place's way as their member: an industrial plot inside a field
  (way 286459830 in relation 1602413) lost its place, and the ten garages beside it their owner.
  Everything fetched before (woods, meadows, grass, nature reserves, built land use) is a shape as
  before, so an older extract builds the same places; a first, narrower rule (only built land use as
  places' shapes) moved a building inside a grass relation in Freiburg and was dropped.

## 3. Kinds

The importer (`src/importers/osm/land-cover.ts`) turns tags into a kind, stored as the context
area's `sub` (schema unchanged): the OSM value, or value:refinement.

- Golf parts first (`golf=fairway|green|tee|rough|bunker`; `driving_range` is a fairway; water
  hazards are water), as a fairway is often `landuse=grass` too.
- `landuse`: forest by `leaf_type`; meadow (`meadow=meadow_orchard` is an orchard); farmland by
  crop group from `crop` or `produce` (cereal, maize, rapeseed, vegetables, grass, flowers; a list
  of crops stays plain farmland); orchard (a meadow orchard by `orchard` or `meadow`); grass,
  recreation ground, village green, allotments, cemetery, vineyard, plant nursery, flowerbed,
  greenfield, animal keeping; bare: farmyard, greenhouse horticulture, brownfield (and spoil
  area), quarry, landfill.
- `natural`: wood by `leaf_type` (kept as `wood:*`, read as forest), scrub, grassland (and fell),
  heath (and moor), wetland by kind (marsh with fen and saltmarsh, reedbed, swamp with mangrove,
  bog with string bog, wet meadow; a tidal flat is mud), beach, sand, shingle, dune, mud, rock
  (bare rock and scree).
- `leisure`: park, garden, pitch, playground, golf course; dog park and common are grass; a
  nature reserve keeps its key and reads as a forest (main plants it as a wood, b3ae9313);
  `amenity=grave_yard` is a cemetery.
- Hedges (`barrier=hedge`) are tree rows (`tree_row` lines) with `sub: 'hedge'`.

Untagged farmland (nearly all of it) takes one of six looks by a hash of its outline: cereal 4,
young crop 3, ploughed 2, maize 2, ley grass 1, rapeseed 1 in 13, so neighbouring fields differ
and a field keeps its look from load to load.

The type table (`src/render/land-cover.ts`, `landCoverTypes`) gives each of 56 kinds:

- map colours, light and dark (the dark derived: the hue at a fifth of the lightness);
- the model city's colour, and the Standard 3D ground's (`ground`, halfway from the map's pale
  colour to the model city's);
- a pattern with its period and strength, and an accent colour: plain, lawn, meadow, mottle,
  furrows, rows, stripes, heather, wet, grain or litter; grassy kinds take the place's grass
  shading under it, mown or long;
- its vegetation (section 5).

The table is in section 8.

## 4. Drawing

**2D.** Each kind its colour, and for patterned kinds a 64 x 64 texel repeating pattern
(`patternPixels`) scaled to its period and turned to the area's long axis (`coverAxis`, the
length-weighted direction of its sides), mipmapped so it fades to its mean far out. Land cover
draws over built land use, details (pitches, flowerbeds, golf parts) over the broad cover, larger
areas under smaller ones (`contextDrawOrder`).

**3D.** The context ground (`buildContext`, one merged mesh and one draw) gives a land cover
area `surfaceIndex` = 16 + its kind's place in `landCoverKeys`, and a `coverAxis` attribute. The
grain surfaces keep their indices (1 to 4 in `GRAIN_SURFACES`, the grains' texture
array), and so do the model city's land use (5, 6) and open water
(7); everything at 16 and over draws the grain array's plain layer and then its procedural cover,
so no new grain layer was needed and the other surfaces draw as before. A 3 x 56 float table
(`src/render3d/land-cover.ts`, read with `texelFetch`) holds each kind's accent and pattern, its
model city colour and strength, its period, grass and tramline spacing. `cfCover` draws:

- every area a shade of its own (from its axis) and broad patches across it, so no two fields
  match;
- the pattern along and across the long axis: furrows (a dark line a period), planted rows with
  soil between, mown stripes, mottle (two noise octaves), heather clumps in broader patches, wet
  pools with a sheen at their edge, grain, forest litter;
- on furrowed and rowed fields, a 6 m drilling band, and on sown fields tramlines (two 0.4 m wheel
  tracks every 21 m), which keep a field's direction readable where its rows are finer than a
  pixel.

Every pattern fades by `fwidth` of the ground position: a detail fades to its mean as a pixel
grows from a fifth to three fifths of its period (fine detail from 0.07 to 0.2), lines are
smoothed over a pixel, the bands fade out between 1.2 and 3.6 m a pixel and the tracks between 1
and 4 m; as grass.ts's grass does, so none of it shimmers.

**Grass in its kind's colour.** The place's procedural grass (grass.ts, by climate zone and
season) was scaled to the ground colour's brightness and kept its own lush hue, which read as
lime, the more so on the many meadows of the countryside. `grassTinted(own, p, meadow)` now takes
the kind's colour and lays the grass's shading over it: its brightness change from a temperate
summer's lush green at four fifths, its hue change (dry patches yellower, a winter's olive) at a
third, bounded. Lawns (parks, gardens, grass, pitches, cemeteries, fairways and greens), and long
grass (meadows, grassland, meadow orchards, wet meadows, rough) are thus told apart by colour:

| Kind | Standard 3D ground | Model city |
| --- | --- | --- |
| mown lawn | #a7cb8c | #7fae52 |
| pasture (meadow) | #b5c78e | #93a75c |
| ley grass (farmland:grass) | #aeca8b | #88ab56 |
| grassland | #bec492 | #a0a464 |

The Standard 3D ground colour of a kind (`ground`) is halfway from its pale map colour to its
model city colour, so fields and grass hold their colour under the 3D light rather than washing
out.

**Model city.** Its surroundings take the kind's model colour, over the grass for a grassy kind,
with the same pattern; snow lies on it as on lawns (a land cover surface is not open water: the
snow's `cfwOpenWater` is now 7 only, not 7 and over).

Terrain places (a ground draped over elevations, `buildTerrainGround`) take the same surface
index and axis as the flat ground, as main draws its lawns and grains there, and the same edge
bands (below).

**Weather.** Each kind has a category (rural, woodland, managed, built, bare) and a weather in the
table (`weather`, the cover shader's fourth row). The weather sets how much darker the kind is when
wet, its sheen, whether puddles stand in its lows, and how fully snow covers it:

| Weather | Kinds | Wet | Sheen | Puddles | Snow |
| --- | --- | --- | --- | --- | --- |
| rural | meadow, grassland, pasture | 0.82 | 0 | none | full |
| managed | lawns, parks, pitches, golf | 0.86 | 0 | none | full |
| woodland | forests | 0.8 | 0 | none | 0.55, broken |
| sown | fields with drilling | 0.6 | 0.15 | in the tramlines and furrows | 0.86, ridges darker |
| ploughed | ploughed land | 0.55 | 0.2 | in the furrows | 0.82, ridges darker |
| clumps | heath, scrub, reedbeds | 0.8 | 0 | none | 0.5, the clumps showing |
| wet | wet meadows, marsh, bog | 0.74 | 0.6 | in the pools | 0.6, the pools last |
| built, bare | farmyards, quarries, sand | 0.7 to 0.74 | 0.15 to 0.3 | some | full |

Soil gets richer as it darkens and grass hardly does. The shots are in
`shots-weather/cmp-wulf-*.png` and `cmp-sampler-*.png` (scratch, not in git).

On the branch two more Model city fixes went with this: ponds that turned white under an
overcast sky, and a rainy day as dark as night. Main has since treated grey days its own way
(`styleOvercast`, 66136efb), so they are not ported. One is:

- *Pond banks staying bright in rain.* Grass of no kind (a lawn's surface, a bank) now darkens when
  wet as a lawn does.

**Edges.** Where two areas meet, the edge depends on their natures (`edgeBand` in
src/render3d/cover-edges.ts, 2026-12-21): greenery (rural, woodland, managed green, an allotment's
dirt tracks), bare ground, built land and water. Areas of one nature blend; of different natures
they meet crisply; built land and water are crisp even against their own kind. An area's nature is
what its ground is drawn as, not its land use class (owner, 2026-12-21): residential land is drawn
as the open ground between areas is, a lawn where it is not built up, and counts as that ground;
commercial, retail, industrial, railway and construction land are drawn as hard ground, and parking
and paths as paving, and stay built.

| Edge | Look |
| --- | --- |
| rural with rural, or with the open ground or residential land | soft, 8 m |
| woodland with rural, woodland, the open ground or residential land | soft, 6 m; the forest's edge shrubs stay |
| plain grass (`landuse=grass`, a verge) with rural or woodland | as rural or woodland |
| managed green (and plain grass) with managed green, the open ground or residential land | a mown edge: crisp, 0.4 m out, antialiased |
| an allotment's dirt track with greenery | soft, 0.6 m |
| bare ground with bare ground (rock, scree, sand, shingle, mud, a quarry) | soft, 3 m |
| greenery with bare ground; anything with built land or water | crisp |

Defaults the owner may change: ploughed and bare-soil fields are crop land (greenery); wetland is
greenery, a tidal flat (mud) bare; farmyards, brownfield, landfill and greenhouses are built; the
open ground takes a band from greenery but not from bare ground; a beach or sand beside a meadow is
crisp. A soft band is at most 40 % of the local width of the area it lies over and of its own
(a strip of meadow), measured across the edge's middle (owner, 2026-12-21: wider, and a gradient).

The upper area (the later in draw order) draws a band outward over its neighbour along each edge,
in its own colour and pattern. Bands are built in typed arrays: an edge is cut into pieces of at
most 25 m, and like pieces of one edge become one quad. Each band point has a `coverEdge` value,
and its offset is mitred, at the narrower band's width, so a band tapers out where its neighbour
turns crisp (over that end's piece only: an edge whose two ends met crisp land had no band).

*Terrain.* The terrain ground is one mesh of the terrain's triangles cut by the areas
(`buildTerrainGround`), not areas drawn over each other. The same bands, as quads, are cut into it
(`terrainBands`): each ground part a band of an area drawn after its own covers is cut by the
band's sides (convex clipping, no polygon operations) and emitted twice, the same points both
times, as the ground and then as the band with its `coverEdge`. The band so lies on the ground's
own planes and passes the depth test on the ground's depth, on any slope; no two bands overlap.
The terrain material blends with NormalBlending's factors when opaque too (`blendBands`), where
the ground's own alpha of 1 draws as unblended; the transparent ground over the tiles is the
covered triangles' index into the same vertices. On the gallery's terrain places the bands add
8 to 16 % to the terrain ground's build and 25 to 50 % to its vertices; sharing the vertices
between the two grounds more than pays for it (build 0.69 s against main's 0.79 s at Feldberg,
2.1 s against 2.3 s at Höchst-Griesheim; memory 11.8 MB against 13.3 MB and 49 MB against 61 MB).

The neighbour is found through a grid of every ground area's outline segments (`src/geo/box-grid.ts`): the
nearest other outline within 1.5 m of the piece's middle. Failing that, it is the smallest area
holding this one. The band follows the area's draw order, so it is depth-safe at the ground's tier.

The bands are drawn differently in the two styles:

- *Standard* fades the band's alpha along a ragged line. The 1.6 m and 5 m noise each gives way to
  the plain line before its cells would be under a few pixels.
- *Model city* writes the element to alpha, so its ground blends by a constant alpha instead
  (style-pass.ts `coverBlend`): the colour by the band's coverage, the alpha by the element, so a
  band keeps the element of the ground under it. The same gradient as Standard, no stipple
  (owner, 2026-12-21; it was a 0.35 m stipple).

The fade is exactly 1 at the area's edge and 0 at the band's outer edge, so neither edge shows as a
line. An earlier version left a line there, which flickered.

**Cost.** On the branch, the bands added at most 4 MB to the ground of a 4 km square (held once in
JavaScript and once on the GPU): Wulfsdorf's ground has fewer than 15,000 triangles without them.
For terrain see above.

**Flicker**, measured on the branch with the TASK-523 metric (a scratch script): the bearing turns 0.05°
a frame over six frames, and a pixel flickers if it changes and changes back. Wulfsdorf,
1920 x 1080, flip pixels:

| View | Standard before | after | Model city before | after |
| --- | ---: | ---: | ---: | ---: |
| oblique, 700 m | 5,500 | 4,016 | 18,226 | 18,246 |
| village edge, 180 m | 1,152 | 1,204 | 23,650 | 23,735 |
| field edge, 60 m, crops off | 2,230 | 2,126 | 9,710 | 9,701 |
| field edge, 60 m, crops on | 2,230 | 4,911 | 9,710 | 10,092 |

The bands and the stipple add no flicker. The crops add some near the camera (section 5).

## 5. Vegetation

`placeTrees` (src/render/vegetation.ts) plants each kind's cover inside its area, seeded by the
area, so the same place grows the same plants:

- **scatter**: rejection in the bounding box at a density (forest 1 tree per 40 m², a park's
  trees 1 per 300 m², a meadow's solitary trees 1 per 6,000 m², a cemetery's 1 per 120 m²);
- **noise clusters**: the same, kept where a two-octave value noise is high, so scrub stands in
  thickets with open ground between (scrub 1 per 60 m² in patches about 22 m across; heath, bog,
  swamp, dunes, a golf course's copses thinner);
- **rows**: a lattice along the area's long axis, jittered, with gaps where a seeded draw or the
  noise says (orchards 6 x 4.5 m, meadow orchards 11 x 11 m with 2.5 m jitter and a fifth
  missing, vineyards 2.2 x 1.2 m, nurseries 1.8 x 1.5 m), at most 6,000 plants an area;
- **edges**: shrubs along a forest's margin, 1.2 to 2.5 m in;
- **hedges**: shrubs 2.5 to 4 m high along the line, an oak 12 to 18 m high every 25 to 50 m, the
  shrub step widened so a place's hedges stay under 20,000 shrubs.

Pitches, playgrounds, greens, tees, fairways and bunkers stay open (no tree on or over them). The
generated trees keep main's cap (60,000) and order (from the city's middle out), and the cover
yields every 500 tries as the woods did (TASK-529).

**The model city's extras.** Model city adds its own vegetation on green areas: groves (groves.ts),
tufts and flowers (ground-cover.ts), shrubs and flower beds (greenery.ts). It put groves and
shrubs on every green area but pitches, woods, scrub and sand, so on top of the table's cover a
lawn or a meadow read as a grove. `modelGroveShare` and `modelExtra` (src/render/land-cover.ts)
now set them by kind:

| Kind | Groves | Shrubs | Beds | Tufts |
| --- | --- | --- | --- | --- |
| park, garden, cemetery, allotments | full | yes | yes | yes |
| meadow, grassland (under 2 ha) | a fifth: sparse clumps | no | no | yes |
| meadow, grassland (2 ha and more) | none | no | no | yes |
| grass, village green, recreation ground | a twenty-fifth: an occasional tree | no | yes | yes |
| playground, scrub, flowerbed, forest | none | yes | yes | some |

A park keeps its groves, shrubs and beds exactly (its random draws are unchanged), and a lawn in a
park still lies under the park's groves. Two of Lübeck's parks by the Altstadt, before and
after: `shots-open/luebeck-model-park1-base-vs-new.png`, `-park2-` (scratch, not in git).


**Crops** (src/render3d/crops.ts) grow in both styles. They are small instanced plants on the
fields round the camera's target, in rows along the field's drilling, on the rows its texture
draws:

- each crop has its own shape and season (`crops`), with jitter along and across the row;
- noise thins the rows and leaves gaps;
- the tramlines' wheel tracks stay bare.

| Crop | Plant | Rows | Spring | Summer | Autumn | Winter |
| --- | --- | --- | --- | --- | --- | --- |
| cereal (and untagged farmland's cereal look) | tufts | every row, 0.3 m apart | green, 0.45 m | gold, 0.8 m | stubble | sprouts |
| maize | stalks with arching leaves | every 0.75 m row, 0.4 m apart | sprouts | 2.2 m | dry, 2.1 m | none |
| rapeseed | bushes | every other row | 1.2 m, yellow tops | 1.3 m, pods | low | low |
| vegetables | rounded heads | beds of three rows and a path | small | 0.3 m | 0.3 m | none |
| young crop | sprouts | every other row | 0.14 m | 0.18 m | 0.1 m | 0.08 m |
| grass, flowers, ploughed land | none | | | | | |

Each field's rows are cut by its outline as scan lines, so no plant needs its own test, and the
results go into typed arrays. The budget goes to the nearest plants. The plants shrink into the
field's texture toward the edge of their circle, and each one shrinks to its root between 30 and
50 m from the camera. Farther away, their blades would be finer than a pixel and would flicker as
the camera moves.

Two more steps keep that flicker down for blades and stalks: every normal points up, so a plant
is lit as the ground it stands on, and plants take part of the field's colour in the style (15% in
Standard, 30% in Model city), so the rows read without a speckle of strong contrasts. Bushes and
heads keep their own colour and shading.

Rapeseed in bloom is the most vivid yellow in the landscape, and it has to stay so in Model city.
That style's warm sun, lit at about five times the shade in high dynamic range, and its AgX curve
wash a plain yellow out to beige on the lit side and olive in the shade. The flowers are the same
colour in every style (`stand.tops`), and Model city makes up for its light in the shader
(`CROP_BLOOM` in `style-looks.ts`): a tint toward green against the warm sun, saturation past the
display's gamut (as its trees take, which the curve brings back), a lower value, and light that
wraps half way round them. All its crop plants let some sun through the field's own shadow, which
otherwise shades a dense crop almost black. The focal blur now averages with signed square roots,
so a colour past the gamut no longer turns black there. The field's own ground under the bloom is
yellow-green in Model city (#bcc83a, accent #a6c24c) instead of beige. In the sampler, the brightest
third of the yellow pixels near the camera measure hue 53°, saturation 0.73 in Standard and hue
52°, saturation 0.93 in Model city (before: 43°, 0.58). The flicker of the moving 60 m field edge in Model city is
9,785 flip pixels (10,092 before). The diorama style draws yellow paint red; crop plants now keep
their colour there.

A full Balanced set (30,000 plants) holds about 2.3 MB of instance matrices and colours.

The preset sets the reach and the budget (`cropReach`):

| Preset | Reach | Budget |
| --- | --- | --- |
| Low | none | 0 |
| Balanced and custom | 90 m | 30,000 |
| High | 140 m | 60,000 |
| Ultra and Cinematic | 200 m | 100,000 |

The plants are rebuilt a little at a time (a few milliseconds a frame, `src/render3d/steps.ts`), once
the target has moved a third of the reach. Under snow there are none: the scene hides them. None
are built while the camera is farther from its target than the reach and the fade: a flyover that
moves the target 25 m a frame restarted the build nearly every frame, for plants it could not show,
and its frame median rose from 12.4 to 15.2 ms on the branch until this was fixed.

## 6. Cost

**Wulfsdorf's frame** (a scratch bench on the branch: the Balanced preset, three rounds of 240
frames turning slowly, GPU medians against the base without land cover; "no bands" and "no
textures" are the final code with the edge bands or the cover textures switched off):

| View | Standard final | no bands | no textures | Model city final | no bands | no textures |
| --- | --- | --- | --- | --- | --- | --- |
| top | 0.68 ms (+4 %) | +14 % | +14 % | 2.21 ms (−14 %) | −12 % | −16 % |
| oblique, 700 m | 0.70 ms (+15 %) | +14 % | +25 % | 4.18 ms (+9 %) | +21 % | +6 % |
| close | 0.62 ms (+13 %) | +11 % | +16 % | 3.30 ms (+3 %) | +17 % | −1 % |
| field edge, 60 m, crops | 0.83 ms (+59 %) | +61 % | +67 % | 4.08 ms (+15 %) | +29 % | +16 % |

(Base: Standard 0.65, 0.61, 0.55, 0.53 ms; Model city 2.58, 3.83, 3.20, 3.56 ms.) Before the
fix, the oblique view drew the crops too (the camera far, the target in a field): head took 0.90
ms there, without crops 0.70 ms. Now Standard is 0.07 to 0.09 ms above the base in the oblique
and close views, and neither ablation removes it, so it is neither the bands nor the textures
alone but the land cover ground itself (its areas, drawn where Standard drew nothing). The field
edge view's 0.30 ms (Standard) and 0.52 ms (Model city) are the crop plants, which is the feature;
the Balanced budget (30,000 plants within 90 m) is where to trim it if that is too much.

**Allocations.** The cover edges and the crops build without churn: a box grid and a point-in-ring
test that allocate nothing (`src/geo/box-grid.ts`), query state in typed arrays, the ground's
surface, axis and band edge set once on the merged ground, a field grid kept per feature list and
the plants in typed arrays. In a build round the camera on the branch, the cover edges went from
52–103 MB to 14–37 MB, the crops' first build from 42–118 MB to 14–42 MB, and a crop rebuild 30 m
on from 52–125 MB to 6–18 MB, with the same plants and bands.

**The bundled places**, rebuilt on main from their committed extracts and each compared with its
committed archive key by key: Freiburg, Munich, Sindelfingen, Lübeck, York, London City, Boston
Logan, Heathrow and Zurich change in their context features only (refined kinds such as
`forest:broadleaved` or `wood:mixed`, kinds such as `farmland`, `heath` or `brownfield` where an
extract happens to hold them, and up to 13 tagged inner ways a place). Their city, places, ids,
population and scenarios are unchanged; the four airports' pinned hashes
(tests/city/bundled-cities.city.test.ts) are updated. The test place's archive is new.

## 7. Coverage

**Handled** (a kind of its own, with colour, pattern and vegetation): every landuse, natural,
leisure and golf value the Lübeck region and the test place carry as land cover (sections 1 and 9), and
`amenity=grave_yard`; refinements `leaf_type`, `crop` and `produce` (in six groups),
`orchard=meadow_orchard`, `meadow=meadow_orchard`, `wetland=*`; hedges (`barrier=hedge`).
Elsewhere: vineyard, flowerbed, greenfield, animal keeping, dune, beach, shingle, mud, rock.

**Approximated:**

- untagged farmland (1,109 of 1,111 fields in the square) takes a seeded crop look, not its crop;
- `leaf_cycle` is ignored (`leaf_type` decides); `natural=fell` reads as grassland, `moor` as
  heath, fen and saltmarsh as marsh, mangrove as swamp, string bog as bog, scree as rock,
  `landuse=spoil_area` as brownfield, `crop=market_gardening` as vegetables;
- `meadow=agricultural|transitional` and other meadow refinements read as meadow;
- a pitch's `surface` (clay 51, tartan 20, artificial turf 37, sand 35 in the Lübeck region) is
  drawn as a lawn pitch;
- `leisure=dog_park` and `leisure=common` read as grass, `leisure=nature_reserve` as forest;

**Not handled:** `leisure=schoolyard` (0.3 ha in the square), `landuse=salt_pond`, `aquaculture`,
`natural=glacier` and other kinds absent here; land cover from rasters (section 2).

## 8. The type table

`src/render/land-cover.ts`; colours as hex sRGB.

| Kind | Map | 3D ground | Model city | Pattern (period m, strength) | Grass | Vegetation |
| --- | --- | --- | --- | --- | --- | --- |
| park | #cfe7c5 | #a7cb8c | #7fae52 | lawn (4, 0.5) | lawn | scatter, 1 per 300 m² (park) |
| garden | #cfe7c5 | #a7cb8c | #7fae52 | lawn (4, 0.5) | lawn | scatter, 1 per 250 m² (orchard) |
| grass | #cfe7c5 | #a7cb8c | #7fae52 | lawn (4, 0.5) | lawn |  |
| village_green | #cfe7c5 | #a7cb8c | #7fae52 | lawn (4, 0.5) | lawn |  |
| recreation_ground | #cfe7c5 | #a7cb8c | #7fae52 | lawn (4, 0.5) | lawn |  |
| pitch | #cfe7c5 | #a7cb8c | #7fae52 | lawn (4, 0.5) | lawn | kept open |
| playground | #cfe7c5 | #a7cb8c | #7fae52 | lawn (4, 0.5) | lawn | kept open |
| flowerbed | #e6d8d2 | #c1a99f | #9b7a6c | heather (0.6, 0.8) |  |  |
| greenfield | #dfe6c9 | #bcc394 | #98a05e | mottle (5, 0.5) | meadow |  |
| animal_keeping | #d8e3c0 | #b3c08c | #8e9c58 | mottle (3, 0.5) | lawn |  |
| meadow | #d6e6c0 | #b5c78e | #93a75c | meadow (4, 0.5) | meadow | scatter, 1 per 6000 m² (wood) |
| grassland | #dce4bf | #bec492 | #a0a464 | mottle (7, 0.5) | meadow |  |
| farmland | #eee5c6 | #d8c997 | #c2ad68 | furrows (0.75, 0.6), tramlines 21 m |  |  |
| farmland:cereal | #f0e3bd | #ddcc94 | #c9b46a | furrows (0.75, 0.6), tramlines 21 m |  |  |
| farmland:maize | #d3e2b8 | #a1be7d | #6f9a42 | rows (0.75, 0.6), tramlines 21 m |  |  |
| farmland:rapeseed | #f1eaa8 | #d7d971 | #bcc83a | furrows (0.5, 0.6), tramlines 21 m |  |  |
| farmland:vegetables | #dcdcc0 | #b4b38b | #8c8a55 | rows (0.9, 0.6), tramlines 21 m |  |  |
| farmland:grass | #d3e8c0 | #aeca8b | #88ab56 | stripes (6, 0.3) | lawn |  |
| farmland:flowers | #efdcdc | #d3bbbe | #b79aa0 | rows (0.8, 0.6), tramlines 21 m |  |  |
| farmland:ploughed | #e4d6c2 | #baa68d | #8f7558 | furrows (0.6, 0.7) |  |  |
| farmland:young | #dbe6c0 | #b7ca8c | #93ad58 | furrows (0.15, 0.5), tramlines 21 m |  |  |
| orchard | #d4e6bd | #aec687 | #88a551 | rows (6, 0.35) | lawn | rows 6 x 4.5 m, jitter 0.3 m, 6 % gaps (orchard) |
| orchard:meadow | #d6e6c0 | #b5c78e | #93a75c | meadow (4, 0.5) | meadow | rows 11 x 11 m, jitter 2.5 m, 20 % gaps (orchard) |
| vineyard | #dfe2c0 | #bdb891 | #9a8e62 | rows (2.2, 0.6) |  | rows 2.2 x 1.2 m, jitter 0.05 m, 4 % gaps (orchard) |
| plant_nursery | #d5e5c4 | #aac08b | #7f9a52 | rows (1.8, 0.5) |  | rows 1.8 x 1.5 m, jitter 0.1 m, 15 % gaps (orchard) |
| allotments | #dbe8c8 | #b3c191 | #8b9a5a | rows (1.2, 0.45) | lawn | scatter, 1 per 150 m² (orchard) |
| cemetery | #d2e3cb | #a7bf90 | #7c9a55 | lawn (4, 0.5) | lawn | scatter, 1 per 120 m² (park) |
| forest | #b9dcae | #8cab75 | #5f7a3c | litter (6, 0.5) |  | scatter, 1 per 40 m² (wood); edge shrubs every 7 m |
| forest:broadleaved | #bcdeae | #8faf76 | #627f3e | litter (6, 0.5) |  | scatter, 1 per 40 m² (wood); edge shrubs every 7 m |
| forest:needleleaved | #b0d4ab | #83a273 | #56703a | litter (6, 0.5) |  | scatter, 1 per 40 m² (wood); edge shrubs every 7 m |
| forest:mixed | #b6d9ad | #89a875 | #5b763c | litter (6, 0.5) |  | scatter, 1 per 40 m² (wood); edge shrubs every 7 m |
| scrub | #c8e0b6 | #9cb67e | #6f8c45 | mottle (4, 0.5) |  | clusters, 1 per 60 m², patches ~22 m (scrub) |
| heath | #dcd3cc | #b3a49a | #8a7468 | heather (0.8, 0.7) |  | clusters, 1 per 400 m², patches ~30 m (shrub) |
| wetland | #c8e2d4 | #9ab69c | #6c8a63 | wet (9, 0.5) |  |  |
| wetland:marsh | #cae3cf | #a2ba98 | #7a9060 | wet (8, 0.5) |  |  |
| wetland:reedbed | #d6dfb6 | #bdbd8d | #a39a64 | mottle (2, 0.7) |  |  |
| wetland:swamp | #b5d7c0 | #89a685 | #5d7449 | wet (6, 0.5) |  | clusters, 1 per 80 m², patches ~25 m (wood) |
| wetland:bog | #d6d6bf | #aea88c | #857a58 | heather (1.5, 0.5) |  | clusters, 1 per 600 m², patches ~35 m (wood) |
| wetland:wet_meadow | #cfe7cc | #a5c493 | #7aa05a | wet (10, 0.35) | meadow |  |
| golf_course | #cfe6bf | #a6c386 | #7da04c | mottle (6, 0.5) | lawn | clusters, 1 per 500 m², patches ~40 m (wood) |
| golf:rough | #cfe5bc | #a9c385 | #82a04e | mottle (3, 0.5) | meadow |  |
| golf:fairway | #bfe3b0 | #9bca7d | #77b04a | stripes (8, 0.35) | lawn | kept open |
| golf:tee | #b8e0a9 | #95c97a | #72b24a | stripes (2, 0.3) | lawn | kept open |
| golf:green | #aedca0 | #8dca74 | #6cb848 | stripes (1.5, 0.25) | lawn | kept open |
| golf:bunker | #f1e8c8 | #e5d8b1 | #d8c89a | grain (1, 0.5) |  | kept open |
| farmyard | #e9e5dc | #c6c1b6 | #a39d90 | mottle (3, 0.3) |  |  |
| greenhouse_horticulture | #e4ebe8 | #d6deda | #c8d0cc | stripes (3.2, 0.25) |  |  |
| brownfield | #e5e0d4 | #c4bdae | #a39a88 | mottle (5, 0.5) |  |  |
| quarry | #e0dcd6 | #c8c3b9 | #b0aa9c | grain (6, 0.7) |  |  |
| landfill | #e2ddd2 | #c0b9ab | #9d9584 | mottle (4, 0.5) |  |  |
| beach | #efe3c0 | #e4d6b0 | #d9c9a0 | grain (2, 0.5) |  |  |
| sand | #efe3c0 | #e4d6b0 | #d9c9a0 | grain (2, 0.5) |  |  |
| shingle | #e1ded6 | #cdc8be | #b8b2a6 | grain (0.3, 0.5) |  |  |
| dune | #ebe2c4 | #dfd4af | #d2c59a | grain (3, 0.5) |  | clusters, 1 per 300 m², patches ~18 m (shrub) |
| mud | #d9d2c4 | #b2a896 | #8a7d68 | wet (5, 0.5) |  |  |
| rock | #dddbd6 | #c3c0b9 | #a8a49c | grain (1.5, 0.7) |  |  |

## 9. Inventory tables

### Wulfsdorf and Beidendorf (the test place)

| Tag | Areas | Hectares | Share of box | Refinements (count) |
| --- | ---: | ---: | ---: | --- |
| landuse=farmland | 21 | 294.4 | 40.9% |  |
| landuse=meadow | 41 | 172.4 | 24.0% |  |
| landuse=residential | 13 | 104.3 | 14.5% |  |
| natural=scrub | 64 | 42.4 | 5.9% |  |
| landuse=grass | 17 | 16.2 | 2.3% |  |
| landuse=forest | 8 | 14.1 | 2.0% | leaf_type=broadleaved (1) |
| landuse=industrial | 4 | 11.6 | 1.6% | surface=asphalt (1) |
| landuse=commercial | 2 | 10.9 | 1.5% |  |
| leisure=park | 4 | 7.5 | 1.0% |  |
| landuse=farmyard | 4 | 6.5 | 0.9% |  |
| landuse=allotments | 5 | 5.5 | 0.8% |  |
| natural=wetland | 4 | 4.4 | 0.6% | wetland=reedbed (1) |
| natural=wood | 7 | 2.4 | 0.3% | leaf_type=mixed (3), leaf_type=broadleaved (2) |
| landuse=railway | 2 | 2.2 | 0.3% |  |
| natural=grassland | 4 | 2.2 | 0.3% |  |
| landuse=plant_nursery | 1 | 1.5 | 0.2% |  |
| leisure=pitch | 15 | 1.2 | 0.2% | surface=artificial_turf (8), surface=tartan (3), surface=dirt (1), surface=sand (1), surface=fine_gravel (1) |
| leisure=playground | 14 | 0.8 | 0.1% | surface=sand (2), surface=fine_gravel (1) |
| landuse=orchard | 1 | 0.4 | 0.1% | orchard=meadow_orchard (1) |
| landuse=construction | 1 | 0.2 | 0.0% |  |
| leisure=garden | 3 | 0.1 | 0.0% |  |
| landuse=landfill | 4 | 0.0 | 0.0% | surface=stone (4) |

| Land cover key | Areas | Hectares |
| --- | ---: | ---: |
| farmland | 21 | 294.4 |
| meadow | 41 | 172.4 |
| (none) | 21 | 129.1 |
| scrub | 65 | 42.4 |
| grass | 17 | 16.2 |
| forest | 9 | 14.9 |
| park | 4 | 7.5 |
| farmyard | 4 | 6.5 |
| allotments | 5 | 5.5 |
| wetland | 3 | 3.2 |
| grassland | 4 | 2.2 |
| plant_nursery | 1 | 1.5 |
| wetland:reedbed | 1 | 1.3 |
| pitch | 15 | 1.2 |
| forest:mixed | 3 | 0.9 |
| playground | 14 | 0.8 |
| forest:broadleaved | 3 | 0.7 |
| orchard:meadow | 1 | 0.4 |
| garden | 3 | 0.1 |
| landfill | 4 | 0.0 |

| Line | Ways | Kilometres |
| --- | ---: | ---: |
| barrier=hedge | 83 | 16.2 |
| natural=tree_row | 37 | 1.3 |

## Owner, 20 Dec: allotment plots

Owner, with a picture of the Kleingärtnerverein Mühlentor in Lübeck: allotments should read as
allotments, not as a park. OSM maps a site's outline and seldom more: in the bundled places and the
test place no plot is tagged, and a site holds at most a few footways and 0 to 4 buildings. So the
renderer lays the plots out by one rule (`src/render/allotments.ts`):

- **Pieces and orientation.** The site is cut along the mapped paths, roads and water that cross it
  (owner: the plots follow the network inside the site). Each piece takes the direction of the paths
  beside it, or its own long axis where less than 20 m of path runs beside it.
- **Blocks and plots.** Blocks of two rows back to back, with a 3 m path between blocks and a
  2.5 m cross path every seven plots. Plots are 11 to 15 m wide and 21 to 26 m deep, about 300 m².
  Sixteen offsets of the grid are tried and the fullest is kept, then rows of the others, and of
  shallower plots, where they fit in what it leaves.
- **A plot.**
  - A hedge along its path with a gate, on three plots in four.
  - A shed of at most 20 m² (the Bundeskleingartengesetz's 24 m² with its porch), under a gable
    roof, with a covered porch on about half. Felt greys are the commonest roofs, then red tile,
    green, pale and a blue tarp.
  - Now and then a greenhouse.
  - Vegetable beds on 10 to 38 % of the plot, across it or on one side.
  - One to five fruit trees and some berry bushes.
- **Mapped buildings.** A plot a mapped path, road or water crosses is left out. A mapped building
  under 40 m² in a plot is its shed. A larger one (a club house) takes its plots' place.
- **How it is drawn.**
  - The plots and beds are land cover areas of their own over the site (`allotments:plot`,
    `allotments:bed`). The 2D map and the 3D ground draw them with their textures, weather and the
    drawn styles.
  - Beds grow vegetable heads near the camera, as the fields grow crops.
  - Sheds and hedges are instanced meshes in 3D, and the sheds are footprints on the 2D map.
  - The trees go through the vegetation generator.

- **Rows fitted to each strip.** A fixed grid left bands of lawn along the paths wherever its
  spacing did not match the strip between two paths. Each piece now takes as many rows as fit its
  width across the paths, in pairs back to back, each between 12 and 32 m deep and as near 23.5 m
  as it can. A plot the site's edge cuts is cut with it and kept if 110 m² and a third of it are
  left; its shed, hedge, beds and trees keep inside what is left.

- **Fences and houses** (the owner's second pass, with aerials of a Lübeck colony and photos of
  English allotments).
  - The site's boundary has a green mesh fence and a shrubby hedge inside it, in pieces of
    different heights with shrubs and now and then a tree. Both are open where a mapped path, road
    or stream comes in, and no plot is laid in the 1.9 m band they stand in.
  - Between plots back to back there is a wooden board fence on seven pairs in ten. Neighbours
    along a path have a low wire fence between them on three in ten. A fence is kept only where
    there is a plot on both sides of it, so none runs along a path that a piece wraps round.
  - Along a plot's path there is a hedge on six plots in ten, a low picket fence on a quarter, and
    nothing on the rest.
  - About four plots in ten have a garden house (a Laube): 4 to 6 m wide, at most 24 m² with its
    terrace, under a gable, lean-to or felt roof. The rest have a tool shed of at most 15 m².
  - Every shed has a door on its front. Windows: one beside the door on half the tool sheds, one or
    two wide ones on a garden house, and more in its sides and back. A porch's roof stands on two
    posts. Walls are stained brown, sage, Swedish red, pine, blue-grey, weathered grey or white.
  - A third of the plots have raised beds: strips 1.2 m wide in wooden frames with paths between.

- **Paths, plants and things** (the owner's third and fourth passes).
  - The ground between the plots is a dirt track along each row's front and round each block. It
    is yellowish dirt (`allotments:path`), with a half-metre grass verge between it and the plots
    that it fades into over half a metre. The first try filled the whole strip with a mottle of
    dirt and grass, which read as blotches.
  - Plot hedges and the site's hedge are runs of leafy clumps, lumpy and darker underneath as the
    trees' crowns are, each run its own height and shade.
  - Beds grow vegetables, potatoes, beans up canes or flowers, each with its own plants near the
    camera. Only one plot in eight is all lawn.
  - Most garden houses have a paved terrace. Plots have compost bins, water butts, benches, and a
    table on the terrace. Now and then there is a trampoline, a polytunnel or a cold frame.
  - Each plot has two to eight berry bushes and up to three flowering shrubs.

Across the test place's five sites there are 179 plots and 156 sheds, garden houses and
greenhouses. The first, fixed grid had 89 plots, and fitting the rows to each strip made 190;
the perimeter band takes the difference. Heathrow's three sites had 298 plots and Zürich airport's
four 108 before the band. Laying a place out takes about 0.1 s.

## The Lübeck region (from the tiled branch, merged 2026-12-21)

The region's parts that the port to main left out, as measured on the branch: the extract's
inventory, the land cover supplement, the region's rebuild and budget, the flyover fix and the
region's inventory table. The region's files stay local (`fixtures/osm/luebeck-region*`).

**The region's extract lacked the countryside.** Its 16 tiles were fetched with the app's query
of version 14, which asked for no farmland, orchards, heath, wetland, golf or hedges:

| In the 22 km square | Tiles (query 14) | With the supplement |
| --- | ---: | ---: |
| farmland, ha | 11 | 18,060 (37 % of the square) |
| meadow, ha | 5,644 | 5,643 |
| scrub, ha | 1,977 | 1,944 |
| wetland, ha | 0 | 610 (reedbed 117, bog 168, marsh 46, swamp 13, wet meadow 17) |
| heath, ha | 0.1 | 136 |
| farmyard, ha | 0 | 255 |
| orchards, ha | 0 | 24 (4 meadow orchards) |
| golf course and parts, ha | 3 | 107 (25 fairways, 39 greens, 41 tees, 96 bunkers) |
| plant nurseries, landfill, quarries, ha | 0 | 55, 107, 12 |
| hedges (barrier=hedge), km | 11 ways | 432 |
| tree rows, km | 74 | 74 |

(Meadow and scrub dip a little because with their multipolygon relations present a member way
is no longer counted as an area of its own.) Refinements are rare: 128 forests and woods carry

- **The supplement** (`fixtures/osm/luebeck-region-landcover.osm.gz`, 2.7 MB): the square's 16
  tiles again, land cover only (landuse, natural, leisure, golf, `amenity=grave_yard` ways and
  multipolygons, `barrier=hedge` ways), fetched one at a time at least 12 s apart with a generic
  client name, refusals (502, 504) retried on a mirror. `bench/bundled-cities.ts`'s `extractOf`
  merges it after the tiles (`readOsmTiles`); the tiles' element wins where both hold one (a node
  a field shares with a road keeps the tiles' version). Fetch details and hashes:
  `fixtures/osm/ATTRIBUTION.txt`.

### The region's rebuild and budget

The region was rebuilt locally only (`bench/bundled-cities.ts luebeck-region`'s build, about
14 min, 10.5 GB peak); its archive is not committed on this branch. Two builds of the final code,
without the supplement (`CF_NO_SUPPLEMENT`, a local switch, not committed) and with it, each
against the committed archive, the document compared key by key outside the context features:

| | Without supplement | With supplement |
| --- | --- | --- |
| `city.*` (nodes, roads, places, parking, walk, rail, airport, transit, junction groups, geo, `nextId`) | byte-identical | byte-identical |
| population, scenarios, view | identical | identical |
| context features other than land cover and hedges | +349 water, +38 buildings | +349 water, +38 buildings |
| land cover areas (green + landuse) | 13,555 → 13,968 | 13,555 → 15,835 |
| hedges | 0 → 11 | 0 → 2,949 |
| context kinds (`sub`) | 146 → 165 | 146 → 179 |

So the city, its roads, places and ids are byte-identical to the committed archive, with and
without the supplement; the supplement adds land cover and hedges only (with and without it, the
non-land-cover context is the same feature for feature). The water areas and buildings added are
the tagged inner ways of multipolygons (section 2), ponds and sheds within woods, wetlands and
fields that were not drawn before. The first rebuild was not identical: before the two importer
rules of section 2, the supplement lost 68 water areas, a work place and a parking facility and
shifted ids from there on.

**The other bundled places** were rebuilt from their committed version-14 extracts, and each
compared the same way against its committed archive: Freiburg, Munich, Sindelfingen, Lübeck, York,
London City, Boston Logan, Heathrow, Zurich and the test place change in context features only
(refined kinds such as `forest:broadleaved`, kinds such as `farmland` or `heath` where a v14
extract happens to hold them, and tagged inner ways). Their city, places and ids are unchanged;
the four airports' pinned hashes (tests/city/bundled-cities.city.test.ts) are updated.

The local archive with the supplement: 52.11 MB against 51.73 MB committed (+0.38 MB, +0.7 %).

The budget (`bench/region-perf.ts --place luebeck-region --no-sim --headed`, Chromium on ANGLE
Direct3D 11, under the bench lock, before = `7e0f58ad` with the committed archive, after = this
branch with the local archive):

| | Before, run 1 | After, run 1 | Before, run 2 | After, run 2 |
| --- | --- | --- | --- | --- |
| load to first frame | 57 s | 57 s | 55 s | 55 s |
| load to ready | 118 s | 107 s | 106 s | 104 s |
| 3D build | 20.2 s | 20.4 s | 19.0 s | 18.9 s |
| JS heap at ready | 2,521 MB | 2,545 MB | 2,521 MB | 2,545 MB |
| peak JS heap (sampled) | 2,764 MB | 2,848 MB | 2,869 MB | 2,654 MB |
| GPU geometry | 344.5 MB | 358.0 MB | 344.5 MB | 358.0 MB |
| flyover: frame median, refocus work | 12.2 ms, 15.8 s | 16.6 ms, 16.0 s | 12.5 ms, 14.9 s | 14.8 ms, 15.2 s |
| street (old town): frame, GPU median | 2.5, 2.9 ms | 1.8, 3.0 ms | 1.8, 2.6 ms | 2.0, 2.2 ms |
| errors | 0 | 0 | 0 | 0 |

The land cover adds 13.5 MB of geometry (+3.9 %: the supplement's land cover areas and hedges,
and the focus ground's edge bands) and 24 MB of JS heap at ready (+1 %). The heap read just after the 3D build is noisy (2.9 and 3.0 GB
before, 4.2 and 5.1 GB after) and the sampled peak is not higher, so the difference there is
uncollected garbage from the focus build, not held memory; the next section checks it with a
forced collection. The flyover's frame median is 2 to 4 ms higher, its refocus work about the same;
the next section finds the cause and fixes it.

### The fix: the flyover, the build's garbage

**The flyover's cause** was the crops. The flyover path moves the camera's target about 25 m a
frame, 1.5 km out; each move past a third of the crop reach restarted the crop build, nearly every
frame, for plants that show only within 50 m of the camera. The crop layer now builds nothing
while the camera is farther from its target than the reach plus the fade (`scene.ts`,
`updateCrops`).

**Flyover ablation, before the fix** (`bench/region-perf.ts --place luebeck-region --no-sim
--headed`, under the bench lock, two rounds; base = `7e0f58ad`; head = `90ef6a4e`, with crops,
edge bands or the land cover ground textures switched off in a scratch build; frame and GPU
medians, the longest refocus slice):

| Build | Frame median | Frame p95 | GPU median | Refocus work | Longest slice |
| --- | --- | --- | --- | --- | --- |
| base | 12.4, 12.6 ms | 50, 48 ms | 1.62, 1.65 ms | 14.5, 15.2 s | 205, 225 ms |
| head | 15.2, 14.2 ms | 79, 82 ms | 1.73, 1.72 ms | 14.3, 14.9 s | 121, 206 ms |
| head, no crops | 12.2, 12.9 ms | 46, 48 ms | 1.68, 1.52 ms | 14.9, 14.8 s | 392, 560 ms |
| head, no edge bands | 14.8, 14.7 ms | 75, 81 ms | 1.73, 1.72 ms | 14.6, 15.4 s | 283, 506 ms |
| head, no cover textures | 14.6, 14.4 ms | 81, 82 ms | 1.68, 1.69 ms | 14.6, 14.7 s | 279, 263 ms |

Only switching the crops off brings the frame back to the base; the bands and textures cost the
flyover nothing measurable.

**After the fix** (the same bench, final = `57d50b9f`, and the final code with edge bands or cover
textures switched off; all four builds made in one sitting; the heap read again after a forced
collection, `HeapProfiler.collectGarbage`, just after the 3D build):

| Build | Frame median | Frame p95 | GPU median | Refocus work | Longest slice | Heap after 3D, collected | Geometry |
| --- | --- | --- | --- | --- | --- | --- | --- |
| base | 12.2, 12.6 ms | 51, 53 ms | 1.59, 1.65 ms | 15.1, 15.0 s | 201, 203 ms | 1,765, 1,764 MB | 348.9, 344.6 MB |
| final | 12.6, 12.6 ms | 49, 55 ms | 1.68, 1.72 ms | 15.5, 15.0 s | 405, 234 ms | 1,784, 1,773 MB | 358.2, 362.8 MB |
| final, no edge bands | 12.3, 12.6 ms | 48, 48 ms | 1.67, 1.71 ms | 15.3, 15.0 s | 213, 366 ms | 1,772, 1,770 MB | 355.1, 351.5 MB |
| final, no cover textures | 12.4, 12.5 ms | 51, 49 ms | 1.66, 1.67 ms | 15.3, 15.4 s | 134, 183 ms | 1,771, 1,772 MB | 356.9, 355.6 MB |

The flyover's frame median is now the base's (+0 to 3 %), its p95 too. The heap after the 3D build
read without a collection was 4.1 and 3.1 GB for the base itself in these runs (3.9 and 3.3 GB
final): garbage waiting for the collector. Collected, the final build holds 1.8 GB against the
base's 1.8 GB (+1 %). The longest refocus slice varies between runs of the same build (134 to
405 ms across the ablations, which share all refocus code but the bands), so its 405 ms in one
final round is not read as a change; the refocus work in all is 15.0 to 15.5 s.

**Allocations** (scratch harness: Node's sampling heap profiler, collected objects included,
around the context build of the supplemented region document; MB allocated per build; base =
`7e0f58ad`, head = `90ef6a4e`, final = `57d50b9f`):

| Build | Base | Head | Final |
| --- | --- | --- | --- |
| whole region (the 2D context) | 31,002 MB, 21.7 s | 32,096 MB, 21.7 s | 11,544 MB, 9.9 s |
| focus, old town | 1,362 | 1,395 | 1,253 |
| focus, airport | 639 | 714 | 645 |
| focus, Wulfsdorf | 958 | 1,059 | 900 |
| focus, west | 857 | 932 | 748 |
| focus, south | 622 | 672 | 583 |

The whole region's facade kinds took 19.8 GB of it before (`pointInPolygon` against every
commercial area for each building, 18.4 GB) and 38 MB now (a box grid of the commercial areas and
an allocation-free point-in-ring test, `src/geo/box-grid.ts`). In a focus build, the cover edges
went from 52–103 MB to 14–37 MB, the crops' first build from 42–118 MB to 14–42 MB, and a crop
rebuild 30 m on from 52–125 MB to 6–18 MB. The outputs are the same: buildings and facade
attributes identical at three centres, crop matrices and colours identical (27,228 plants), and
the ground's edge bands differ in 12 of 15,494 areas, all of them ties between coincident outlines
of two areas (now given to the upper area).


### Lübeck and surroundings, the 22 km square, with the supplement

| Tag | Areas | Hectares | Share of box | Refinements (count) |
| --- | ---: | ---: | ---: | --- |
| landuse=farmland | 1111 | 18060.1 | 37.3% | crop=market_gardening (1), produce=flowers (1) |
| landuse=forest | 650 | 6878.8 | 14.2% | leaf_type=broadleaved (57), leaf_type=mixed (18), leaf_cycle=deciduous (13), leaf_type=needleleaved (4) |
| landuse=residential | 623 | 5962.1 | 12.3% |  |
| landuse=meadow | 1749 | 5642.7 | 11.7% | meadow=agricultural (8), wetland=marsh (1), meadow=transitional (1), meadow=meadow_orchard (1) |
| natural=scrub | 2053 | 1944.4 | 4.0% | leaf_type=broadleaved (5), leaf_type=mixed (3), wetland=reedbed (1), leaf_type=needleleaved (1), leaf_cycle=evergreen (1), surface=cobblestone (1) |
| natural=wood | 237 | 1391.7 | 2.9% | leaf_type=broadleaved (63), leaf_cycle=semi_deciduous (31), leaf_type=mixed (24), leaf_cycle=deciduous (15), leaf_type=needleleaved (5), leaf_cycle=semi_evergreen (2) |
| natural=grassland | 548 | 961.9 | 2.0% |  |
| landuse=industrial | 101 | 836.0 | 1.7% | surface=asphalt (1) |
| landuse=commercial | 150 | 702.4 | 1.5% |  |
| natural=wetland | 229 | 610.4 | 1.3% | wetland=reedbed (90), wetland=bog (14), wetland=swamp (14), wetland=marsh (13), wetland=wet_meadow (12) |
| landuse=allotments | 157 | 436.2 | 0.9% |  |
| landuse=grass | 647 | 383.1 | 0.8% | surface=grass (1), surface=sand (1), surface=tartan (1) |
| landuse=farmyard | 152 | 254.8 | 0.5% |  |
| leisure=park | 147 | 228.4 | 0.5% | surface=grass (1) |
| natural=heath | 18 | 136.1 | 0.3% | surface=sand (3) |
| landuse=retail | 47 | 121.5 | 0.3% |  |
| landuse=railway | 58 | 112.5 | 0.2% |  |
| landuse=cemetery | 22 | 112.1 | 0.2% |  |
| leisure=pitch | 472 | 109.3 | 0.2% | surface=grass (88), surface=clay (51), surface=artificial_turf (37), surface=sand (35), surface=tartan (20), surface=tennis_force_ii_belag (6) |
| leisure=golf_course | 2 | 106.9 | 0.2% |  |
| landuse=landfill | 8 | 106.9 | 0.2% | surface=stone (4) |
| landuse=construction | 71 | 90.7 | 0.2% |  |
| landuse=plant_nursery | 21 | 54.8 | 0.1% |  |
| leisure=garden | 150 | 43.7 | 0.1% | surface=gravel (2), surface=ground (1) |
| leisure=playground | 364 | 35.6 | 0.1% | surface=sand (12), surface=grass (8), surface=fine_gravel (1), surface=paved (1), surface=ground (1), surface=paving_stones (1) |
| golf=fairway | 25 | 25.8 | 0.1% |  |
| landuse=orchard | 21 | 21.0 | 0.0% | orchard=meadow_orchard (3), trees=apple_trees (2), produce=cherry (1), produce=apple (1) |
| landuse=recreation_ground | 17 | 18.2 | 0.0% |  |
| landuse=brownfield | 9 | 17.5 | 0.0% |  |
| landuse=spoil_area | 1 | 17.4 | 0.0% | wetland=reedbed (1) |
| landuse=quarry | 2 | 12.2 | 0.0% |  |
| leisure=dog_park | 10 | 10.5 | 0.0% | surface=scrub (1) |
| leisure=common | 12 | 7.3 | 0.0% |  |
| landuse=animal_keeping | 35 | 5.0 | 0.0% |  |
| landuse=greenfield | 5 | 4.3 | 0.0% |  |
| natural=sand | 37 | 4.2 | 0.0% |  |
| landuse=village_green | 18 | 3.6 | 0.0% |  |
| golf=driving_range | 1 | 3.0 | 0.0% |  |
| landuse=greenhouse_horticulture | 3 | 2.8 | 0.0% |  |
| landuse=basin | 32 | 2.1 | 0.0% |  |
| natural=shingle | 6 | 1.7 | 0.0% |  |
| golf=green | 39 | 1.7 | 0.0% |  |
| landuse=reservoir | 15 | 1.4 | 0.0% |  |
| natural=beach | 10 | 1.4 | 0.0% | surface=sand (4) |
| amenity=grave_yard | 5 | 1.3 | 0.0% |  |
| golf=bunker | 96 | 1.1 | 0.0% |  |
| golf=water_hazard | 7 | 0.8 | 0.0% |  |
| natural=scree | 4 | 0.4 | 0.0% | surface=sand (1) |
| leisure=schoolyard | 2 | 0.3 | 0.0% |  |
| golf=tee | 41 | 0.3 | 0.0% |  |
| landuse=flowerbed | 4 | 0.1 | 0.0% |  |
| golf=lateral_water_hazard | 1 | 0.1 | 0.0% |  |
| natural=bare_rock | 4 | 0.0 | 0.0% |  |

| Land cover key | Areas | Hectares |
| --- | ---: | ---: |
| farmland | 1110 | 18059.3 |
| (none) | 1105 | 7829.7 |
| forest | 571 | 6048.6 |
| meadow | 1748 | 5640.0 |
| scrub | 2054 | 1944.5 |
| wood | 145 | 1261.6 |
| grassland | 548 | 961.9 |
| forest:needleleaved | 4 | 625.9 |
| allotments | 157 | 436.2 |
| grass | 669 | 400.8 |
| wetland | 86 | 266.5 |
| farmyard | 152 | 254.8 |
| park | 148 | 228.5 |
| forest:broadleaved | 57 | 194.6 |
| wetland:bog | 14 | 168.1 |
| heath | 18 | 136.1 |
| wetland:reedbed | 91 | 117.2 |
| cemetery | 27 | 113.4 |
| pitch | 472 | 109.3 |
| golf_course | 2 | 106.9 |
| landfill | 8 | 106.9 |
| wood:mixed | 24 | 81.0 |
| plant_nursery | 21 | 54.8 |
| wetland:marsh | 13 | 46.2 |
| garden | 150 | 43.7 |
| wood:broadleaved | 63 | 42.1 |
| playground | 364 | 35.6 |
| golf:fairway | 26 | 28.8 |
| orchard | 18 | 19.3 |
| recreation_ground | 17 | 18.2 |
| brownfield | 9 | 17.5 |
| wetland:wet_meadow | 12 | 16.6 |
| wetland:swamp | 14 | 13.3 |
| quarry | 2 | 12.2 |
| forest:mixed | 18 | 9.8 |
| wood:needleleaved | 5 | 6.9 |
| animal_keeping | 35 | 5.0 |
| orchard:meadow | 4 | 4.4 |
| greenfield | 5 | 4.3 |
| sand | 37 | 4.2 |
| village_green | 18 | 3.6 |
| greenhouse_horticulture | 3 | 2.8 |
| shingle | 6 | 1.7 |
| golf:green | 39 | 1.7 |
| beach | 10 | 1.4 |
| golf:bunker | 96 | 1.1 |
| farmland:flowers | 1 | 0.9 |
| rock | 8 | 0.5 |
| golf:tee | 41 | 0.3 |
| flowerbed | 4 | 0.1 |

| Line | Ways | Kilometres |
| --- | ---: | ---: |
| barrier=hedge | 2943 | 432.0 |
| natural=tree_row | 377 | 74.4 |
