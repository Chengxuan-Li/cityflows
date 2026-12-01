# TASK-462 — Blocks, places, people, jobs and parking of generated cities (GC-2)

Status: draft contract 2026-12-01, waits for the owner. Size M. Needs 461 phase 2.

## Finding (read from code at `f3f65573`)

- **People come from buildings only.** `addBuildings` (`src/importers/osm/buildings.ts:201`): footprint times
  `building:levels` (4 if untagged, 2 for houses) over 45 m² a resident, 35 office, 45 shop, 80 industry
  (`buildings.ts:12-22`). `building=apartments|house|terrace|...`, `office`, `retail`, `industrial`; `yes` takes the
  land use around it. Untagged land gets 0.35 coverage (`buildings.ts:279`), so a land-use area without a footprint
  still counts. Written levels and kinds therefore set population and jobs; there is no other lever.
- **One place per block and use.** Blocks are the faces of the street graph (`streetBlocks`, `buildings.ts:81`):
  motorway, trunk, ramp and service roads are left out, as are roads with a node off layer 0. Faces under 1,000 m² are
  dropped. An arterial must be primary or lower, or two blocks merge. A building outside every face joins neighbours
  within 100 m (`buildings.ts:297`), so the rim of the map needs a closed street.
- **One entrance per place** (`buildings.ts:325`, `places.ts:450`): the nearest lane to the weighted centre of the
  block's buildings, one connector, 30 cars a minute. 200 flats on one block leave by one kerb.
- **Names are fixed:** "Homes", "Workplaces", "Shops", "Industry" (`buildings.ts:338`). Only schools, stations and
  malls keep `name` (`places.ts:851`).
- **A school makes no trip.** `placeKind` gives kind `school`, `addPlace` gives it 0 people and 0 jobs
  (`places.ts:171`), and pupils need `chains.schoolShare`, which no code in the app sets (`agenda.ts:48`). In the ten
  cities all 12 schools have 0 jobs. `building` with `amenity=school` is not counted as a workplace
  (`buildings.ts:229`). A `shop=mall` is a place with 0 jobs too; the jobs come from the building around it. **A park
  has no place kind:** it is drawn (`context.ts:30`) and nothing else. So "school and park" in TASK-425 are scenery.
- **Parking.** Every place with people or jobs gets a hidden private garage for all of them (`network/parking.ts:54`,
  `carShare` 1), so a generated city cannot run out of parking by itself. Residential and unclassified streets get
  kerb bays on both sides unless tagged otherwise (`strips.ts:285-320`); other classes none. Visible lots need
  `amenity=parking` areas with service aisles (`lots.ts`, `osm/parking.ts`).
- **Compare densities:** Freiburg 147 people a hectare, Munich 145, Lübeck 161, Philadelphia 475; jobs a resident
  0.70, 0.83, 0.22, 0.80. The probe of 461 (one apartment or office building a block, three levels) gave about 130 a
  hectare.
- **Gateway people are extra,** 120 a lane on secondary roads, 200 on primary (`places.ts:23,325`): a map with 16 cut
  secondary roads of two lanes adds 3,840 "people" (the probe city has about 29,000 residents).
- **Work choice is by distance and jobs only** (`demand/population.ts:36`, 5 km gravity). In a 2 km city distance
  hardly matters.
- **Cost:** the search for each place's lane is linear over all lane segments (`places.ts:446`), and each building is
  matched with every block and group (`buildings.ts:262,292`). Four buildings a block instead of one made no clear
  difference at 992 roads (461, P: both 10 to 13 s).

## Goal

A generated city has blocks of homes, offices, shops, a few schools, parks and industry with building outlines, sizes
and levels, so that its people, jobs and parking come out of the importer at the densities asked for.

## Scope

In: `src/citygen/land-use.ts`, `buildings.ts`, `names.ts` (new), their part of the XML writer, `bench/gc-probe.ts`
(people, jobs, parking by kind), tests, `docs/architecture.md` 13 (the generator's options). Out: `src/importers/`,
`src/demand/`, `src/network/parking.ts`, transit, the dialog.

## Phases

1. **Blocks.** Offset of each street face to a lot line, land-use zones by distance from the centre and arterials, one
   footprint grid per block with courtyards and gaps, clear of the kerb. *Gate:* no outline overlaps a road, another
   outline or water, 20 seeds; `streetBlocks` finds the faces the generator meant (count equal).
2. **People and jobs.** Levels and kinds solved so that the city's residents and jobs are within 5% of the asked
   density and the job ratio within 5%. *Gate:* the importer's `population` and `jobs` sums against the target on four
   sizes; a table against Freiburg, Munich and Lübeck.
3. **Parking and walking.** Parking tags on arterials (none) and on one lot per retail block with aisles; sidewalks on
   all streets; crossings where arterials have signals. *Gate:* every place has a car exit (`carExitCensus`) and,
   where the walk graph reaches it, a walk route; at most 1% of places without one.
4. **Morning.** One seed, 0.15 and 1, mode choice on. *Gate:* the numbers of requirement 4 at 0.15 for the smallest
   size; 1.0 is reported only.

## Tests that fail without it

- `src/citygen/land-use.test.ts`: "same seed, same outlines"; "no outline crosses a road or the river"; "zones cover
  every block once"; "levels are positive and at most 25".
- `tests/importers/T462-places.test.ts`: "residents and jobs within 5% of the target"; "every place has an entrance on
  a routable lane"; "a block has at most one place of each use"; "a park makes no trip, a school makes no work trip".
- `tests/importers/T462-parking.test.ts`: "every place's parking holds its residents and jobs"; "arterials have no
  kerb bays, side streets do".
- `tests/demand/T462-population.test.ts`: "the same options give the same population and agendas".
- `tests/bench/T462-drain.test.ts` (full tier): "a morning at 0.15 fails under 2%".

## Identical

All cities; no importer or demand file changes.

## Risks

- **One entrance a block** may queue at large blocks; the fix is smaller blocks, not more connectors.
- **Outlines at exact distances** tie (461). Jitter of the block grid is part of the design, not decoration.
- **School, park and mall** carry no people. If the owner wants trips to them, that is importer or demand work.
- Hidden private parking for everyone hides shortages. York fails 144 trips a day and London City 155 for parking
  (TASK-441); a generated city will look better than they do.

## Owner decisions

| Question | Recommended | Why |
|---|---|---|
| Schools and parks without trips | Accept; say so in the dialog | As in all ten cities; the alternative is importer or demand work |
| Density choices | Three: 80, 150, 250 residents a hectare | Middle equals Freiburg and Munich |
| Jobs per resident | 0.5 fixed first | Between Lübeck 0.22 and Munich 0.83 |
| Mapped parking lots | One lot a retail block, no more | Otherwise the hidden garages show no visible car |
| Gateway demand | Importer's numbers, unchanged | TASK-425: no demand calibration |
| Building shapes | Rectangles and L, flat roofs, three levels by default | 3D styles are out of scope |

Not known: what share of trips at 0.15 comes over gateways once blocks have people; whether one entrance a block
delays the morning at 250 a hectare; import time with many outlines at 2,000 roads.

Critical path: 461 P2, then 462 P1 to 4, then 465 P2. Parallel with: 463 phase 1 (stops need streets only), 464.
