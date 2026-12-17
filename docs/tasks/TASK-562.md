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

REFERENCE_TABLE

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

TARGET_TABLE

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

EVIDENCE

## Parked

PARKED

## Acceptance

1. Two or more reference areas per morphology, saved with manifest, attribution and quality notes; the city test
   checks each file's hash, its fingerprint and quality against the stored ones, and the targets.
2. The fingerprint's measures pass their synthetic known-answer tests and are deterministic (unit tier).
3. The capture writes the layout above for every reference (and for generated towns where the generator exists);
   a contact sheet of the references' figure-grounds.
4. `npm run check`; `test:city`; `test:traffic:light`; `test:e2e:light`.
