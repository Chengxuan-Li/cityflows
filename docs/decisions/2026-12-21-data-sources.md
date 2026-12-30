# Data sources beyond OSM: an order per attribute, with fallbacks

Date: 2026-12-21. Branch `task/579-data-sources`. Owner discussion of 2026-12-21: LiDAR (DSM, DTM, point clouds) for
building heights, roofs, trees and terrain; Overture and other open data as a complement to OSM; Ithaca as the first
city, with rules that carry to regions that lack some of the data. The terrain rule for large regions
(`2026-12-20-large-regions-plan.md` on `claude/tiled-region`: states' DGM1, GLO-30 as fallback, every source filling
`City['terrain']`) is one case of the rules below.

## Owner decisions

- OSM stays the base. Roads, lanes, turn rules, signals, rail, land cover detail and airports come from OSM only;
  Overture's transportation layer simplifies those tags and is not used.
- Overture complements OSM: buildings that OSM lacks (Microsoft, Google and Esri footprints), places (shops, offices)
  and addresses. Mixing it in changes no publication duty: its buildings and base layer are ODbL, places are
  CDLA-Permissive 2.0.
- LiDAR comes as point clouds (USGS 3DEP on AWS, states' surveys): a surface with uneven classes (ground mostly
  labelled, buildings often not). Ground, buildings and vegetation are classified by our own pipeline; a published
  bare-ground model (USGS 1 m, states' DGM1) is an optional input.
- Rules are generic: chosen by the data a region has, never by the city's name. Ithaca is the first case.
- Start with this contract and a withholding test (2026-12-21: "Yes, start there").

## Rules

1. **An order per attribute.** Each attribute has an ordered list of sources (below). A city takes the best one it
   has for each feature and falls back down the list.
2. **Every value says where it came from.** A value from a source other than the city's import names that source
   and, where the source gives one, a confidence (TASK-579 contract below). A value with no source is the import's
   (OSM). Rule-based fallbacks (a storey height, a default by building type) are computed when drawn, as today's
   10 m default is, and are not stored.
3. **Fallbacks are measured, not set by hand.** Where the best data exists (Ithaca's LiDAR, Bavaria's LoD2
   models), we measure what the fallbacks should be for that kind of place: metres per storey, heights by building
   type, the share of roof shapes by building type and footprint. Places without the data use the measured values.
4. **Each fallback is tested by withholding.** Build a city with its best source withheld and score each fallback
   against it. A fallback ships with its measured error; a fallback that misses the bar stays out.
5. **Dates.** A source has a survey or release date. An OSM building newer than a LiDAR survey (`start_date`) is not
   flagged as missing from the survey.
6. **Licences.** Each source records its licence and attribution; the project manifest lists every attribution.
   Sources that may not be redistributed (Gheospatial's Ithaca footprints, county building layers) and
   non-commercial ones (FABDEM) serve only as references for tests, run from the owner's disk, never committed or
   shipped.

## Orders

| Attribute | Order, best first | Fallback |
| --- | --- | --- |
| Ground height | ground from classified LiDAR; official bare-ground models (USGS 1 m or 1/3", states' DGM1 to DGM10); global models (GLO-30, Terrarium) with buildings and woods removed where they are surface models | flat |
| Footprints | OSM; Overture's non-OSM buildings where they overlap no OSM building; outlines traced from LiDAR building points | none |
| Building height | official LoD2 models; our LiDAR fit; OSM `height`; OSM levels times the measured storey height; Overture height (estimated) | measured height by building type and region, then 10 m and 3 m |
| Roof | OSM `roof:shape` (shape only); LoD2 mapped to our shapes; our LiDAR fit (shape, direction, eave and ridge heights) | measured shares by building type, footprint and region, then flat |
| Trees | open city tree inventories; OSM trees; LiDAR crowns matched to both | global canopy height (Meta/WRI 1 m) steering generated trees, then today's land-cover trees |
| Leaf type | species or `leaf_type` tags; LiDAR crown structure (leaf-off surveys); Sentinel-2 winter and summer greenness | regional default |
| Land cover | OSM | ESA WorldCover 10 m |
| Building use | OSM `building`; Overture class; open municipal zoning | land use, then residential |
| Destinations | OSM; Overture places matched by name and distance | land-use densities |
| Population | census blocks (US), Zensus 100 m grid (DE), spread over residential floor area | GHSL, then today's floor area per person |

Floor area is footprint times storeys, so better heights also move homes and jobs in demand.

## Work, in order

1. **TASK-579:** this note, the source contract, and the withholding test for building heights.
2. Ground from LiDAR and the surface-model correction for cities with only global models.
3. The LiDAR pipeline: points to ground, building and vegetation classes (Gheospatial's classifier as the start,
   OSM bridges, water, rail and power lines as masks), offline, in TypeScript.
4. Buildings: footprint registration and mismatch flags, Overture fill, and fitting our own roof shapes with the
   renderer's roof code; measured fallbacks from Ithaca and Bavaria.
5. Trees: inventories, OSM and LiDAR crowns merged, leaf type, the canopy fallback.
6. Demand inputs: Overture places, zoning, population over floor area.

Gheospatial (`C:\github\Gheospatial`, the lab's C# engine) is the reference: its classifier, roof fitter and canopy
detector are the starting algorithms, and its Ithaca run is a comparison. Its roof study found that on roofs half
hidden by trees, free plane partitions failed most (68% of failures at 40% hidden) and mirrored gable and hip
templates least, which favours fitting our fixed roof shapes. Its repository has no licence file; porting code
needs the owner's grant and a `NOTICE` entry.

## First measurement (TASK-579)

`bench/withhold.ts` scores today's height fallbacks. Results are in `docs/tasks/TASK-579.md`.
