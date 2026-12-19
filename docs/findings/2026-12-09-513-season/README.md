# TASK-513: the season in the 3D view

Branch `task/513-season`, from `task/511-weather` (8eaa04e5). Owner item 4: "season (trees, sun position)". Run rules
2026-12-09: effects are visual-panel settings, on by default only at Balanced and above within 10% frame cost; Low keeps
today's look.

Result: two new switches in the Visual quality panel, **Seasonal trees** (Vegetation) and **Snow cover** (Weather), both
on from Balanced and off at Low. With seasonal trees the 'Auto' foliage season follows the place's phenology by latitude,
deciduous broadleaves are bare in winter, turn yellow, orange and red per tree in autumn and blossom in spring; conifers
and palms stay green. The snow preset's cover lies on the ground, roofs up to 60° and the tree crowns, roads darker. The
sun already followed the date and the place (TASK-341); this task verified it and found no gap.

## What existed and what was built

| Item | Before (TASK-341, TASK-511) | TASK-513 |
| --- | --- | --- |
| Sun by date and place | `solarPosition` (NOAA/Meeus) drives the 3D sun and the shadow camera in the Clock and Fixed light modes; Day, Evening and Night keep their fixed suns | verified (V513 tests, pictures); no change |
| Auto foliage season | calendar months in the place's hemisphere; tropics and dry belts evergreen | phenology by latitude (below), with seasonal trees |
| Trees by season | Natural colours by kit and season, each tree's tone by its index; Map colours change only in winter (twig-coloured full crowns); the crown shape never changes | bare branch silhouettes in winter, per-tree autumn colours and spring blossom by a position hash, in every colour style including Map |
| OSM tags | the importer keeps `leaf_type` (as the point's `sub`), drops `leaf_cycle`, `genus`, `species` | `leaf_type` still picks broadleaf or conifer kits; deciduous or evergreen by kit (below) |
| Snow | `Weather.snowCover` (the snow preset sets 1), drawn by nothing | a shader term in the ground, roof, paving and tree materials |

## Rules and their reasons

**Phenology** (`src/render/lighting.ts`, `phenologySeason`):

- Season starts at 51°N from the German Weather Service's phenological clock for Germany, 1991–2020 (its stations'
  mean latitude), each with the DWD's lead phase: spring with forsythia flowering, 25 March; summer with black elder
  flowering, 27 May; autumn with the pedunculate oak's leaf colouring, 17 October; winter with the oak's leaf fall,
  5 November.
- Hopkins' bioclimatic law (1918): spring 4 days later, autumn 4 days earlier, per degree poleward; the latitude is kept
  within 12° of 51° (a mid-latitude rule). Southern hemisphere: half a year on.
- Eastern North America (25 to 60°N, 100 to 50°W) follows the clock 10° further north: the law holds within a climate
  region, and the continental east coast is colder than maritime Europe at the same latitude. Calibration: half the plants
  at the Arnold Arboretum (Boston) had turned or dropped their leaves by 19 and 20 October (2012, 2013; Gallinat, Primack
  et al. 2015), a stage Germany's oaks reach about 27 October, 7 days later.
- Tropical and arid zones keep their leaves (TASK-341's rule).

Dates per bundled place:

| Place | Clock latitude | Spring | Summer | Autumn | Winter | 21 March (default date) |
| --- | ---: | --- | --- | --- | --- | --- |
| Zurich | 47.5 | 11 Mar | 13 May | 31 Oct | 19 Nov | spring |
| Freiburg | 48.0 | 13 Mar | 15 May | 29 Oct | 17 Nov | spring |
| Munich | 48.1 | 14 Mar | 16 May | 28 Oct | 16 Nov | spring |
| Sindelfingen | 48.7 | 16 Mar | 18 May | 26 Oct | 14 Nov | spring |
| Philadelphia | 50.0 | 21 Mar | 23 May | 21 Oct | 9 Nov | spring |
| London City, Heathrow | 51.5 | 27 Mar | 29 May | 15 Oct | 3 Nov | winter |
| Boston | 52.4 | 30 Mar | 1 Jun | 12 Oct | 31 Oct | winter |
| Lübeck | 53.9 | 5 Apr | 7 Jun | 6 Oct | 25 Oct | winter |
| York | 54.0 | 6 Apr | 8 Jun | 5 Oct | 24 Oct | winter |

Munich and Boston on the same date differ: 20 March (Munich spring, Boston winter), 20 October (summer, autumn),
5 November (autumn, winter).

**Trees** (`src/render3d/vegetation.ts`):

- Deciduous or evergreen by kit: the importer keeps no `leaf_cycle`, so every broadleaf kit (round, spreading,
  columnar) is deciduous, as the temperate cities' street and park broadleaves are; conifer kits and palms are
  evergreen. OSM's `leaf_type` keeps choosing the kit's leaf type. No OSM edits, no per-id lists.
- Winter: a bare tree is the trunk, a leader and five limbs forking into ten twigs out to the leafed crown's envelope, so
  the tree keeps its outline as a silhouette (three-sided open rods, 112 triangles against the leafed round kit's 52), in
  bark tones a step darker than TASK-341's twigs so it reads on the light canvas. Far trees (blobs, beyond 1.2 km) take
  the bark tones.
- Autumn: each tree's tone is a hash of its position over four tones (Map: yellow, orange, red and a late yellow-green;
  Natural: the kit's three autumn tones), so neighbours differ and a tree keeps its tone across rebuilds.
- Spring: 12% of round and spreading broadleaves blossom white or pale pink: the cherries, apples and other
  early-flowering fruit and ornamental trees of streets and parks, which flower with or before their leaves. Columnar
  kits (poplars, hornbeams) flower inconspicuously, and so do the woods' and scrub's broadleaves (beech, oak, hornbeam,
  ash): only planted trees (mapped, rows, parks, streets) blossom. The first attempt let woods blossom too (a pink-dotted
  forest at Zurich); the places run caught it.
- Without seasonal trees (Low) the trees are TASK-341's, by index and by calendar season.

**Snow cover** (`src/render3d/snow.ts`), one term in each snowy material's shader, compiled in only while snow shows:

- Pitch: the roof shape coefficient μ1 of EN 1991-1-3 (Eurocode 1, snow loads) is 0.8 up to 30°, falls linearly to 0 at
  60° and is 0 beyond, as snow slides off steep roofs. The cover is μ1 / 0.8 on the surface's world normal: whole on
  flat ground and roofs up to 30°, none on walls. Tree crowns hold snow on foliage and twigs, not a smooth face: their
  cover ends at 85°, so a conifer's steep crown (about 70° in the map's kit) is half white.
- Share by surface: open ground, land use, places and roofs 1; carriageways and their paint 0.2 (winter service ploughs
  and grits the roads first and traffic melts the rest, so roads stay darker); footways 0.5 (cleared along a narrow
  path); car parks 0.6; airside paving 0.2 (cleared under the airport's snow plan, ICAO Annex 14); tree crowns 0.7.
- No snow on water (after the merge with TASK-512): open water does not hold snow, and rivers, canals and docks stay
  open in an ordinary winter. TASK-512's water (flat or reflective) has its own materials, never snowy; the context
  ground's water and waterway areas (on flat ground and on terrain, where TASK-488's lowered water is not drawn) carry
  a surface index of their own, and the snow term multiplies by `step(vSurfaceIndex, 4.5)` there (`CF_SNOW_HERE`).
- Colour: fresh snow's albedo of about 0.8 to 0.9, a white with a faint blue (0xf4f6f8); on the dark map palette the
  lightest ground tone (0x6b7178), as TASK-166 keeps that canvas dark.
- Tied to the weather: the cover is `Weather.snowCover`, 1 in the snow preset and 0 in the others. The other map styles keep their
  own look (no snow; the switch is disabled).

## Frame cost

`bench/visual-fx.ts --season` (new flag), 1920 x 1080, 3D, light palette, Chromium on the GPU (ANGLE D3D11, RTX 4070
SUPER), GPU timer (`EXT_disjoint_timer_query`), median of 7 rounds of 600 frames, variants interleaved in each round, as
in TASK-510 and TASK-511. Views: "timed", the first 3D framing (trees drawn as blobs, the camera 1.5 to 2 km out), and
"park", a close view where the trees draw as kits (Munich: the street and green at (-480, 420), zoom 7, pitch 40). Each
effect against the same day without it: winter (15 January) and autumn (1 November) with and without seasonal trees;
the snow preset with and without the snow cover, the fall off in both.

| Effect | LCY timed | LCY park | Munich timed | Munich park | From Balanced |
| --- | ---: | ---: | ---: | ---: | --- |
| Seasonal trees, winter (bare) | +0.5% | +2.1% | -1.2% | +1.0% | on |
| Seasonal trees, autumn | +0.2% | +1.8% | -1.1% | -0.2% | on |
| Snow cover | +0.6% | +0.3% | +2.0% | +0.8% | on |
| New Balanced at the default date, against 511's Balanced | -0.8% | -0.3% | -2.0% | -2.9% | - |

Base GPU time a frame: 0.38 and 0.51 ms at London City, 0.62 and 0.41 ms at Munich. All within the 10% rule at the first
attempt; values under about 2% are within the rounds' scatter (the machine ran other agents' captures, and London City's
base rounds ranged 0.36 to 0.41 ms). Frame intervals (CPU and GPU) moved by -4% to +7%, also scatter: the effects add no
CPU work beyond a tree rebuild when the season changes. Source: `frames-season.json`.

## Places

`bench/geometry-shots.ts --list` with `CITYFLOWS_SHOTS_3D=1`, trees on, over TASK-511's list (both `places.json`
lists merged, 787 shots in ten places), on the 511 base (8eaa04e5, a scratch worktree) and on this branch.

**Low**: 787 of 787 shots byte-identical PNGs, and the manifests identical.

**Balanced**, default date (21 March) and weather (clear): only trees change; no snow (clear weather). A pixel counts as
changed when a channel moves by more than 8 levels.

| Place | Shots | Unchanged | Median changed | Max changed | What changed |
| --- | ---: | ---: | ---: | ---: | --- |
| Zurich | 85 | 32 | 0.47% | 40.0% | spring: crown tones re-picked per tree by the position hash (s41, a wood beside a road), a few planted trees in blossom |
| Freiburg | 94 | 32 | 0.39% | 7.1% | spring, as Zurich |
| Munich | 63 | 19 | 0.48% | 2.6% | spring, as Zurich |
| Sindelfingen | 80 | 18 | 0.99% | 4.9% | spring, as Zurich |
| Philadelphia | 72 | 29 | 0.38% | 7.5% | spring, as Zurich |
| Heathrow | 110 | 39 | 0.84% | 21.2% | winter: bare broadleaves, conifers green (s09, a wood) |
| London City | 65 | 17 | 0.76% | 12.3% | winter, as Heathrow |
| Boston | 85 | 16 | 1.45% | 14.5% | winter, as Heathrow |
| Lübeck | 66 | 9 | 1.56% | 9.3% | winter, as Heathrow |
| York | 67 | 20 | 0.68% | 9.0% | winter, as Heathrow |

Unchanged shots have no trees in frame. The spring places were shot again after the blossom fix (woods do not blossom);
the table has those numbers.

## Pictures

Shot by `bench/visual-fx.ts --season` (3D, 1920 x 1080, Balanced, light palette, JPEG at quality 82). Munich from one
camera, the "park" view (the street and green at (-480, 420), pitch 40, bearing 20), light mode Day so only the trees
change. Dates: spring 20 April, summer 15 July, autumn 1 November, winter 15 January.

| Picture | What it shows |
| --- | --- |
| `munich-spring.jpg` | spring: light green crowns, a few planted broadleaves blossoming white or pink |
| `munich-summer.jpg` | summer: TASK-341's map canopy |
| `munich-autumn.jpg` | autumn close-up: each broadleaf yellow, orange, red or late yellow-green, neighbours differing; conifers green |
| `munich-winter.jpg` | winter: bare broadleaves (trunk, limbs, twigs) in bark tones; conifers green |
| `munich-autumn-before.jpg`, `munich-winter-before.jpg` | the same dates without seasonal trees (511's look: full crowns; twig-coloured in winter) |
| `munich-winter-snow.jpg` | the snow preset on 15 January: ground, flat and pitched roofs white, roads and footways darker, bare trees, falling snow |
| `munich-winter-snow-ground.jpg` | the same with the falling snow off, to see the cover |
| `munich-wide-autumn.jpg`, `munich-wide-snow.jpg` | the wider "close" view of TASK-510: autumn and snow cover over several blocks (trees far off draw as blobs) |
| `lcy-snow.jpg` | London City in the snow preset: grass white, runway, taxiways and apron grey (airside 0.2) |
| `york-ouse-snow.jpg`, `york-ouse-snow-falling.jpg` | after the merge with TASK-512: York, the Ouse at Ouse Bridge, 15 January in the snow preset (falling snow off, then on), Balanced with reflective water: the river stays open and mirrors the snow sky, its quay walls dark; roofs and ground white, roads darker, broadleaves bare, conifers green |
| `munich-noon-winter.jpg`, `munich-noon-summer.jpg` | light mode Clock at solar noon, 21 December (12:20 CET) and 21 June (13:20 CEST), seasonal trees: the sun at 18.4 and 65.3 degrees, so the winter shadows run three to four storeys across the courtyards and the summer ones barely leave the walls |

## Open risks

- The default date (21 March) is near spring's start at 51°N, so at Balanced the places north of it draw bare
  broadleaves by default (London City, Heathrow, York, Lübeck, Boston) and the southern ones a light spring green with
  blossom (Munich, Freiburg, Sindelfingen, Zurich, Philadelphia). It is the phenology's honest answer; a later default
  date would give everyone leaves.
- The phenology has one continental offset (eastern North America) and no altitude term (Hopkins: about 4 days per
  100 m); Zurich at 430 m and Munich at 520 m come out a few days early. Autumn's window is short at 51°N (19 days,
  colouring to leaf fall), so it is easy to miss on a calendar.
- Deciduous by kit: evergreen broadleaves (holly, holm oak, cherry laurel) and larches (deciduous conifers) are
  drawn wrong in winter, as OSM's `leaf_cycle` does not reach the tree points.
- Snow: rail grass beds, parked and moving vehicles, aircraft, street furniture and bridges get none; frozen still
  water (lake ice) stays dark too. The other map styles (Diorama, Line, Low poly, Cartoon) have no snow.
- The frame costs above are against 511 before its last commits and without TASK-512's water; the merge with 512 added
  only the water mask (one `step` in the context ground's shader while snow shows).
