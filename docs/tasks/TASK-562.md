# TASK-562 — Reference areas, morphology fingerprints and matched capture series

Status: built 2026-12-17 on `task/562-references` from `main` at `72b21ad2` (Claude subagent for the lead).

**Goal.** Owner-approved 2026-12-17: the Generation lab's rules (TASK-556) are learned from real places and
validated against them. Reference areas per morphology with their real OSM data saved; the same measures taken
from a reference and from a generated town; target ranges per morphology from the references; and a capture
harness that writes a matched series of images of either, for the blind judge (TASK-563).

## In scope

- `fixtures/reference/` (new): the reference extracts (`<id>.osm.gz`), `manifest.json`, `fingerprints.json`,
  `targets.json`, `ATTRIBUTION.txt`.
- `src/importers/reference/` (new): `fingerprint.ts` (the measures), `tessellation.ts` (plots),
  `targets.ts` (target ranges and the check), `fingerprint.test.ts`.
- `dev/reference/` (new): `fetch.mjs` (Overpass), `measure.ts` (fingerprints, targets, quality, attribution),
  `capture.ts` (the series and the contact sheet).
- Wiring for the capture, dev and test builds only: `src/main.tsx` (`window.cityflows.openOsm`,
  `setModelStyle`), `src/ui/map-view.tsx` (`setView2D`, `lookFrom3D`), `src/ui/store.ts` (their types).
- `tests/importers/T562-references.city.test.ts`.

## Out of scope

- `src/citygen/morphology/*` and `src/ui/genlab/*` (TASK-556). The lab's side-by-side Reference mode comes after
  556 merges; this task gives it the data, fingerprints and capture.
- Open cadastre (Paris, UK INSPIRE, NYC MapPLUTO): a later improvement for plots, not fetched.
- Edits to OSM data or per-id curation (owner rule): mismatches are measured by rules, the same for every area.

## Reference library

Twenty areas in `fixtures/reference` (`manifest.json`, `<id>.osm.gz`, `ATTRIBUTION.txt`), fetched 2026-12-17
(OSM snapshots 15:28 to 15:58 UTC). Squares of 500 m (fine fabric: terraces, Japanese lanes), 600 m (medieval,
grid, Haussmann), 700 m (UK postwar estates), 800 m (superblocks, gated estates) and 1000 m (sprawl), so that
each holds several of its blocks. 2.94 MB gzipped in all (25.1 MB unzipped); with the fingerprints, targets and
manifest the folder adds 3.09 MB to the repository.

| Id | Morphology | Place | Side | Buildings | Levels or height known | Trees | Size (gz / raw) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| regensburg-altstadt | medieval | Altstadt, Regensburg, Bavaria, Germany | 600 m | 664 | 34 % | 76 | 129 / 1018 kB |
| siena-centro | medieval | Centro storico around the Campo, Siena, Tuscany, Italy | 600 m | 369 | 5 % | 25 | 228 / 1800 kB |
| portland-pearl | grid | Pearl District and Northwest, Portland, Oregon, USA (200 ft blocks) | 600 m | 193 | 77 % | 19 | 83 / 704 kB |
| manhattan-uws | grid | Upper West Side, Manhattan, New York, USA | 600 m | 524 | 99 % | 265 | 113 / 989 kB |
| philadelphia-point-breeze | grid | Point Breeze rowhouse grid, South Philadelphia, Pennsylvania, USA | 600 m | 2,310 | 87 % | 17 | 222 / 2260 kB |
| barcelona-sant-antoni | superblock | Sant Antoni superilla, Eixample, Barcelona, Spain | 800 m | 1,021 | 29 % | 937 | 295 / 2653 kB |
| moscow-cheryomushki | superblock | Novye Cheryomushki mikrorayon (kvartal 9 and neighbours), Moscow, Russia | 800 m | 108 | 87 % | 10 | 92 / 673 kB |
| barcelona-poblenou | superblock | Poblenou superilla, Sant Martí, Barcelona, Spain | 800 m | 956 | 97 % | 1,653 | 381 / 3543 kB |
| paris-8e | haussmann | Quartier de l'Europe and Saint-Augustin, 8e, Paris, France | 600 m | 425 | 59 % | 366 | 170 / 1468 kB |
| paris-17e | haussmann | Plaine Monceau, 17e, Paris, France | 600 m | 585 | 68 % | 390 | 185 / 1526 kB |
| leeds-harehills | uk-terrace | Harehills back-to-backs, Leeds, England | 500 m | 641 | 0 % | 0 | 59 / 521 kB |
| london-walthamstow | uk-terrace | Walthamstow terraces, Waltham Forest, London, England | 500 m | 913 | 6 % | 19 | 97 / 826 kB |
| london-thamesmead | uk-postwar | Thamesmead around Southmere, Bexley and Greenwich, London, England | 700 m | 519 | 15 % | 57 | 93 / 752 kB |
| london-aylesbury | uk-postwar | Aylesbury Estate, Walworth, Southwark, London, England | 700 m | 195 | 7 % | 1,233 | 94 / 878 kB |
| plano-subdivision | sprawl | Subdivisions and an arterial strip, Plano, Texas, USA | 1000 m | 563 | 0 % | 107 | 94 / 742 kB |
| plano-west | sprawl | Subdivisions off Preston Road, west Plano, Texas, USA | 1000 m | 564 | 0 % | 0 | 78 / 644 kB |
| singapore-punggol | gated | Punggol HDB precincts and condominiums, Singapore | 800 m | 123 | 94 % | 8 | 152 / 1124 kB |
| singapore-sengkang | gated | Sengkang HDB precincts and condominiums, Singapore | 800 m | 121 | 90 % | 2 | 142 / 1081 kB |
| tokyo-suginami | japanese | Residential Asagaya, Suginami, Tokyo, Japan | 500 m | 1,314 | 2 % | 0 | 118 / 975 kB |
| kyoto-nishijin | japanese | Nishijin machiya fabric, Kamigyo, Kyoto, Japan | 500 m | 1,130 | 10 % | 41 | 117 / 952 kB |

"Levels or height known" is the larger of the shares of buildings with `building:levels` and with `height`. Each
area's notes in the manifest say what is and is not mapped.

Replaced candidates (the owner rule forbids fixing their data, so a thinly mapped area is swapped, not edited):

- Beijing Fangzhuang (superblock): 103 buildings in 800 m, most without levels, storeys median 1.
- Beijing Baiwanzhuang (superblock): 185 buildings; 138 of its 142 `building:levels` tags say 1, on five- and six-storey
  danwei slabs; 4 trees. Moscow's Novye Cheryomushki mikrorayon stands in for the planned-estate
  superblock, Barcelona Poblenou for a second superilla.
- Shanghai Gubei (gated): 79 buildings in 800 m. Seoul Jamsil (gated, tried in its place): 603 buildings but
  storeys on 22 %, a median footprint of 177 m² and buildings 3.9 m from the street, which describe the
  shops and parts along its streets rather than the estate towers; no trees. Singapore Sengkang stands in.
- Philadelphia Point Breeze is added to grid (lead note 2026-12-17: a residential grid rather than Center
  City's high-rise downtown).

Each file is the Overpass response as returned, gzipped (level 9): the app's own query (`buildQuery`,
`src/importers/overpass.ts`, query version 14: roads, buildings and parts, land use, green, water, parking,
paths, rail, trees, lamps, walls) over the area's bbox, `[timeout:180]`, client `cityflows-reference/1.0`, one
request at a time. The bundled city extracts (`fixtures/osm`) are stored unzipped; these are gzipped because
there are many and they are read only by the tests, the measure script and the capture (about 8 times smaller).
The manifest gives each area's id, morphology, place, bbox (west, south, east, north), side, fetch (endpoint,
times, OSM snapshot, bytes, SHA-256 of the unzipped response), notes and mapping quality; `ATTRIBUTION.txt` is
written from it (ODbL 1.0, © OpenStreetMap contributors).

## Fingerprint

`fingerprint(osm, bbox)` (`src/importers/reference/fingerprint.ts`) reads any OSM XML (a reference extract or
`generatedXml`) over a study rectangle, in the app's local frame (Web Mercator about the bbox centre, metres).
Pure and deterministic; about 1 to 4 s an area. Output: `scalars`, `distributions` (n, mean and the 10th, 25th,
50th, 75th and 90th percentiles) and `quality`.

Definitions used by several measures:

- **Block streets**: `highway` motorway, trunk, primary, secondary, tertiary (and links), unclassified,
  residential, living_street, pedestrian, road; not service roads, alleys or paths (an alley lies inside its
  block, as in a UK terrace's two back-to-back rows).
- **Blocks**: the study rectangle less the block streets drawn 1 m wide (Clipper), so a block is a face of the
  street graph less half a metre each side. Blocks of 400 m² or more (smaller faces are islands and slivers between carriageways; TASK-556 uses the same floor); **interior** blocks do not touch the
  rectangle's edge (a cut block's size is not its own).
- **Buildings**: ways and multipolygons tagged `building` (not `no`, `roof`, `carport`, `canopy`), at least
  10 m², whose centroid lies in the rectangle; holes are courtyards of the building itself.
- **Plots**: OSM has no parcels. Morphological tessellation (Fleischmann et al. 2020, momepy's `Tessellation`):
  each building of 30 m² or more (not a garage, shed, hut, kiosk) is shrunk by 0.4 m and sampled every 3 m; a
  sample's cell is its Voronoi cell against other buildings' samples, no farther than 100 m (momepy's usual limit), a building's plot is the union of its cells
  clipped to its block. A plot's **frontage** is its boundary within 1 m of the block's street edge (not the
  rectangle's edge); **depth** is area over frontage, for plots with 3 m of frontage or more.

| Measure | Unit | Definition | Why |
| --- | --- | --- | --- |
| `block.areaM2`, `block.perimeterM` | m², m | Interior blocks' area and outer perimeter | Grain: the first thing a figure-ground shows |
| `block.compactness` | 0-1 | 4πA/P² of interior blocks (square 0.785, 80 × 274 m 0.55) | Squares and Eixample blocks against long US and medieval ones |
| `block.interiorPerKm2` | /km² | Interior blocks a km² | Grain, with the area |
| `block.coverage` | share | Built share of each interior block | Perimeter blocks against towers in open ground |
| `block.courtyardShare`, `block.courtyardBlockShare` | share | Holes of 20 m² or more in the union of a block's buildings: their share of the block; the share of built blocks with one | Haussmann and Eixample courtyards, closed rows |
| `block.emptyShare` | share | Interior blocks with no building | Squares, parks, parking blocks |
| `street.<class>.kmPerKm2`, `.share` | km/km², share | Length in the rectangle by class: arterial (motorway, trunk, primary), collector (secondary, tertiary), local (unclassified, residential, road), shared (living street, pedestrian), service, alley (`service=alley`), path (footway, path, steps, cycleway, bridleway; not sidewalks or crossings) | Hierarchy: lanes and alleys in a terrace, arterials round a superblock |
| `street.blockLengthKmPerKm2` | km/km² | Block streets' length | Permeability |
| `street.<class>.widthM`, `street.lanes` | m, lanes | Mapped `width` (metres only) and `lanes` | Street section; read with its known share (quality) |
| `street.orientationEntropy`, `street.orientationOrder` | nats, 0-1 | Shannon entropy H of block streets' length-weighted compass bearings, both ways, in 36 bins of 10°, at the bins' turn (0-9°) giving the least H; order φ = 1 − ((H − ln 4)/(ln 36 − ln 4))² (Boeing 2019): 1 a perfect grid, 0 uniform | Grid against organic |
| `street.parkingShare` | share | Block streets with `parking:lane:*` or `parking:both/left/right` other than none | On-street parking, where mapped |
| `junction.perKm2`, `.deadEndsPerKm2` | /km² | Nodes of the block streets in the rectangle with 3 or more street ends; with 1 | Connectivity |
| `junction.deadEndShare`, `.threeWayShare`, `.fourWayShare`, `.fivePlusShare` | share | Degree mix: dead ends among ends and junctions; 3, 4, 5+ among junctions | Cul-de-sacs (sprawl), T-junctions (medieval), crossings (grid) |
| `building.footprintM2`, `building.shortSideM` | m², m | Footprint area; the short side of the smallest rectangle round it | Building type: a row house's width, a slab's or block's depth |
| `building.perKm2`, `building.groundCoverage` | /km², share | Count; the built share of the rectangle | Density |
| `building.storeys`, `building.meanStoreysByArea`, `building.floorAreaRatio` | storeys, -, - | `building:levels`, else `height`/3 m; area-weighted mean over buildings that have one; ground coverage times that mean | Height; read with `levelsKnownShare` and `heightKnownShare` |
| `building.attachedShare`, `building.partyWallShare` | share | Buildings sharing 2 m or more of wall with others (the overlap of 0.3 m bands round each, over 0.6 m); the shared length over the perimeter | Rows and perimeter blocks against detached houses |
| `building.ownCourtyardShare` | share | Buildings with an inner ring | Courtyard buildings mapped as one |
| `building.streetDistanceM`, `.within60mShare` | m, share | Least distance from a footprint to a block street's centreline, for buildings within 60 m | Setback plus half the street: 5-10 m for a street wall, 15-25 for a front garden |
| `plot.areaM2`, `plot.frontageM`, `plot.depthM`, `plot.coverage` | m², m, m, share | Tessellated plots: area, frontage, depth, the building's share of its plot | Lot pattern: burgage, 25 ft lots, suburban lots |
| `plot.perKm2`, `plot.noFrontageShare` | /km², share | Plots a km²; plots with under 3 m of frontage (back houses, estate towers) | Back-lot building, open estates |
| `parking.areaShare`, `parking.surfaceAreaShare` | share | `amenity=parking` and garage footprints (union, in the rectangle) over its area; surface lots alone | Car space |
| `parking.<form>.share` | share | Area by form: surface (`parking=surface` or none), multiStorey (`multi-storey`, `rooftop`, `building=parking`), underground, garages (`building=garage(s)`, `garage_boxes`), streetSide (`street_side`, `lane`, `layby`, kerb) | Form mix |
| `tree.perKm2`, `tree.perStreetKm`, `tree.rowKmPerKm2` | /km², /km, km/km² | `natural=tree` nodes; over block-street length; `tree_row` length | Street trees, where mapped |
| `green.areaShare` | share | Union of parks, gardens, playgrounds, grass, meadow, forest, recreation grounds, village greens, allotments, wood, scrub, grassland over the rectangle | Open green |

Quality (`quality`): buildings, `levelsKnownShare`, `heightKnownShare`, `roofShapeKnownShare`, trees,
parking areas, and on block streets the shares with `width`, `lanes`, a `sidewalk*` tag or parking tags, and
`footway=sidewalk` length per street km.

## Targets

`targetRanges` (`src/importers/reference/targets.ts`) gives each morphology a range per checked measure from its
references: shares (0 to 1) widened by 0.1 either way (clamped to 0-1), other measures by 25 % (low end divided
by 1.25, high end times 1.25). A reference with storeys on under 30 % of its buildings gives no storeys value; a
measure no reference gives has no target. `compareFingerprint(fp, targets)` checks a generated town: each measure
in its range passes; a measure the town lacks (no plots, no storeys) fails. The checked measures are the medians
of block area, block compactness, plot area, frontage, depth and coverage, footprint, footprint short side, street
distance and storeys, and the scalars street length, junctions a km², dead-end share, four-way share, orientation
order, ground coverage, attached share, courtyard block share, parking share, trees a km² and green share.
`fixtures/reference/targets.json` stores them by morphology (each target with its references' values).

Target ranges per morphology (from `targets.json`, rounded; "none" where no reference has storeys on 30 % of
its buildings):

| Measure (median or scalar) | medieval | grid | superblock | haussmann | uk-terrace | uk-postwar | sprawl | gated | japanese |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Block m² | 1,590–5,563 | 4,861–14,481 | 2,471–17,426 | 6,689–17,025 | 3,214–19,909 | 3,445–9,670 | 6,887–27,558 | 582–2,723 | 2,784–12,549 |
| Block compact. | 0.54–0.74 | 0.47–0.88 | 0.43–0.85 | 0.51–0.71 | 0.33–0.68 | 0.29–0.76 | 0.32–0.74 | 0.12–0.47 | 0.43–0.78 |
| Street km/km² | 19.4–41.8 | 14.2–40.2 | 6.59–27.7 | 15.1–25.1 | 15.9–25.7 | 10.9–22.5 | 8.77–14.7 | 10.4–18.7 | 14.0–30.3 |
| Junct./km² | 225–589 | 62.3–258 | 35.1–197 | 109–174 | 102–240 | 88.3–138 | 33.6–68.8 | 77.7–159 | 67.1–269 |
| Dead-end | 0.05–0.28 | 0.00–0.15 | 0.00–0.34 | 0.00–0.12 | 0.04–0.33 | 0.16–0.48 | 0.07–0.32 | 0.00–0.10 | 0.00–0.27 |
| 4-way | 0.00–0.27 | 0.41–0.99 | 0.21–0.62 | 0.14–0.34 | 0.00–0.37 | 0.00–0.19 | 0.11–0.45 | 0.20–0.42 | 0.03–0.58 |
| Orient. φ | 0.00–0.65 | 0.89–1.00 | 0.71–1.00 | 0.43–0.65 | 0.39–0.74 | 0.55–0.77 | 0.33–0.87 | 0.54–0.98 | 0.20–1.00 |
| Plot m² | 256–616 | 90.0–1,274 | 268–7,661 | 352–739 | 136–226 | 187–1,087 | 919–1,581 | 2,723–4,620 | 112–220 |
| Frontage m | 15.2–47.0 | 4.03–80.6 | 9.47–157 | 12.2–26.0 | 4.41–14.9 | 11.0–48.5 | 20.6–33.5 | 51.2–110 | 9.85–18.4 |
| Plot depth m | 10.1–21.9 | 15.8–48.1 | 21.5–69.6 | 21.7–34.4 | 11.3–35.6 | 18.6–32.5 | 32.8–56.7 | 40.7–75.5 | 10.5–20.8 |
| Plot cover | 0.57–0.85 | 0.40–0.64 | 0.04–0.80 | 0.44–0.68 | 0.23–0.43 | 0.14–0.36 | 0.14–0.39 | 0.13–0.36 | 0.29–0.62 |
| Footprint m² | 164–352 | 46.9–578 | 146–827 | 181–412 | 34.5–73.1 | 43.6–274 | 245–426 | 609–1,234 | 45.3–71.3 |
| Short side m | 9.63–18.9 | 3.67–19.5 | 7.87–16.7 | 11.0–20.3 | 4.04–6.53 | 5.37–11.0 | 13.9–22.2 | 21.8–43.8 | 4.37–7.91 |
| Ground cover | 0.43–0.65 | 0.28–0.54 | 0.04–0.67 | 0.38–0.62 | 0.10–0.37 | 0.02–0.24 | 0.09–0.33 | 0.10–0.33 | 0.28–0.55 |
| Attached | 0.71–1.00 | 0.69–1.00 | 0.00–1.00 | 0.87–1.00 | 0.78–1.00 | 0.40–0.97 | 0.00–0.10 | 0.16–0.41 | 0.00–0.53 |
| Courtyard blocks | 0.01–0.65 | 0.00–0.92 | 0.00–0.87 | 0.70–1.00 | 0.00–0.10 | 0.00–0.10 | 0.00–0.10 | 0.00–0.10 | 0.00–0.10 |
| To street m | 1.52–3.87 | 4.77–13.0 | 7.10–35.4 | 5.68–11.6 | 7.16–11.3 | 5.61–14.6 | 12.9–20.7 | 17.9–31.4 | 6.26–16.1 |
| Storeys | 3.20–5.00 | 2.00–7.50 | 3.20–8.75 | 4.80–8.75 | none | none | none | 12.0–20.0 | none |
| Parking | 0.00–0.11 | 0.00–0.16 | 0.00–0.13 | 0.00–0.10 | 0.00–0.17 | 0.00–0.12 | 0.00–0.13 | 0.00–0.14 | 0.00–0.16 |
| Trees/km² | 55.8–264 | 37.9–922 | 12.5–3,232 | 814–1,356 | 0.00–94.9 | 93.2–3,149 | 0.00–134 | 2.48–15.6 | 0.00–205 |
| Green | 0.00–0.12 | 0.00–0.19 | 0.00–0.26 | 0.00–0.11 | 0.00–0.34 | 0.13–0.35 | 0.00–0.20 | 0.00–0.22 | 0.00–0.11 |

Wide ranges say the two references differ: superblock joins Barcelona's superillas (closed perimeter blocks in a
grid) with Moscow's mikrorayon (slabs in open ground); grid joins Portland's small blocks with Philadelphia's
row houses and Manhattan's long blocks. The judge (TASK-563) sees the images; these ranges only bound a
generated town's numbers.

Split targets (TASK-557, lead decision 2026-12-17): a manifest area may name its own target key (`"targets":
"superblock/microdistrict"`); `targetKeyOf` groups by it. Superblock's ranges now come from the two Barcelona
areas alone (the superilla, its default), and `superblock/microdistrict` from Moscow alone (its microdistrict
preset). The table above predates the split. `capture.ts --generated m:seed[:size[:preset]]` captures a preset
(its slug, the name lower-cased with dashes) and checks it against `m/slug` where that key exists.

## Capture series

`dev/reference/capture.ts` (Playwright, a test build of the app) writes one series per reference or generated
town. TASK-563 reads exactly this layout:

```
<out>/<series-id>/figure-ground.png   buildings black on white (streets and open ground white), plan view,
                                      north up, 0.5 m a pixel, the study square (a 600 m area is 1200 px)
                  map2d.png           the app's own 2D map renderer (a scripted 2D camera,
                                      `window.cityflows.setView2D`), labels off, 1 m a pixel, the study
                                      square
                  oblique-a.png       the 3D view, Model city, pitch 60°, bearing 30°, 7 px a metre at the
                                      centre, 1600 × 1300 viewport, the panels hidden: the frame's ground
                                      lies inside the square, so it shows the town's inside, never its edge
                                      or the field round a generated town (meta `edgeInFrame` checks it)
                  oblique-b.png       the same from bearing 210°
                  street.png          the 3D view from 1.7 m: of the block streets' most common class, the
                                      point nearest the centre from which the street runs on 60 m inside
                                      the square, preferring one whose line of sight stays inside the
                                      square for 150 m; the eye 10 m in, looking level 15 m along it
                  fingerprint.json    the fingerprint over the study square: numbers only (version,
                                      areaKm2, scalars, distributions, quality), no place, bbox or seed
                  meta.json           series, kind (reference or generated), morphology, name, seed, bbox,
                                      sizeM, source (file, fetch and attribution; or the generator's
                                      options), images (scales, cameras, street eye and target, its class),
                                      check (a generated town against its morphology's targets, else null),
                                      light, viewport, app commit, capture time, page errors
<out>/contact-sheet.png               every reference's figure-ground at 1.5 m a pixel, a row a morphology
```

Series ids: a reference's id; a generated town `gen-<morphology>-s<seed>-<sizeM>`. The same renderer draws both:
each is imported by the app's importer (context on, no terrain, the study bbox, no residents) and drawn in the
Model city style under one light: Fixed, 21 June 15:00 at 48° N 10° E (Europe/Berlin), summer foliage, focal
blur off, whatever the place's own latitude. A generated town's study square is its plan's `sizeM` square
(`planLonLat`); by default it takes the first reference's side of its morphology.

```
npm run build -- --mode test && npx vite preview --mode test --port <port>
node --experimental-strip-types --import ./bench/register.ts dev/reference/capture.ts --url http://127.0.0.1:<port>/
     --out <dir> [--refs all|none|id,id] [--generated medieval:1[:600],grid:2] [--only figure-ground,map2d,oblique,street] [--sheet]
```

Generated capture needs TASK-556's generator (`src/citygen/morphology/generate.ts`, `generatedXml`;
`src/citygen/xml.ts` `planLonLat`) in the checkout; without it the harness stops with that message.

## Evidence (2026-12-17)

Series under `D:/cityflows-wt/562-series` (220 MB, not in the repository), each with the five images,
`fingerprint.json` and `meta.json`, no page errors, no square edge in any oblique frame, and a street sightline
inside the square of 150 m:

- References (20): regensburg-altstadt, siena-centro, portland-pearl, manhattan-uws, philadelphia-point-breeze,
  barcelona-sant-antoni, moscow-cheryomushki, barcelona-poblenou, paris-8e, paris-17e, leeds-harehills,
  london-walthamstow, london-thamesmead, london-aylesbury, plano-subdivision, plano-west, singapore-punggol,
  singapore-sengkang, tokyo-suginami, kyoto-nishijin.
- Generated (TASK-556 at 38e0e1c4, merged into a local scratch branch only; phase 1 builds three
  morphologies): gen-medieval-s1-600 and -s2-600 pass 7 of 21 measures, gen-grid-s1-600 and -s2-600 16 of 21,
  gen-sprawl-s1-1000 11 of 20 and -s2-1000 10 of 20. Medieval misses most on grain: footprints (median 77 m²
  against 164-352), frontage (7.6 m against 15-47), ground coverage (0.20 against 0.43-0.65) and junction
  density (142 a km² against 225-589). Grid misses block area (17,700 m² against 4,900-14,500) and trees.
  Sprawl misses footprint (123 m² against 245-426), four-way junctions (none against 0.11-0.45), attached
  share (0.29 against at most 0.10) and trees.
- Contact sheet: `D:/cityflows-wt/562-series/contact-sheet.png` (every reference's figure-ground, a row a
  morphology).

## Parked

- Storeys: Siena, both UK terrace areas, both UK postwar estates, both Plano areas and both Japanese areas map
  levels or heights on under 30 % of their buildings, so five morphologies have no storeys target. A rule for
  storeys from other tags (roof, building type) would be a fingerprint change for all areas alike.
- Trees: mapping varies by city far more than by fabric (Leeds, Tokyo and west Plano map none; Barcelona and
  Aylesbury map every street tree), so tree targets are wide and say little.
- Plots come from morphological tessellation, not cadastre. Open cadastre (Paris parcels, HM Land Registry
  INSPIRE polygons, NYC MapPLUTO) would give real plots for some references; not fetched.
- Aylesbury is under regeneration: its map mixes estate slabs and new blocks. A second estate (for example
  Park Hill, Sheffield, or Byker, Newcastle) could replace it if the judge reads it as mixed.
- Gated has two Singapore areas only: the Chinese and Korean candidates were too thinly mapped.
- TASK-556 phase 1 builds medieval, grid and sprawl only, so generated series exist for those three; the other
  six capture as soon as their `build` lands (the same command).
- A Reference mode in the Generation lab (show a reference's series and fingerprint beside the generated town)
  belongs to TASK-556's files.

## Acceptance

1. Two or more reference areas per morphology, saved with manifest, attribution and quality notes; the city test
   checks each file's hash, its fingerprint and quality against the stored ones, and the targets.
2. The fingerprint's measures pass their synthetic known-answer tests and are deterministic (unit tier).
3. The capture writes the layout above for every reference (and for generated towns where the generator exists);
   a contact sheet of the references' figure-grounds.
4. `npm run check`; `test:city`; `test:traffic:light`; `test:e2e:light`.
