# TASK-462 — Blocks, places, people, jobs and parking of generated cities (GC-2)

Status: approved by the owner 2026-12-01 (second version, after an independent review), recommended values as written. Size M. Needs 461 phase 3.

## Finding (read at `f3f65573`, cited lines checked at `6bc7c51e`)

- **People come from buildings only.** `addBuildings` (`importers/osm/buildings.ts:201`): footprint times levels over 45 m² a
  resident, 35 office, 45 shop, 80 industry (`buildings.ts:18-23`). Untagged levels: residential and commercial 4, **retail
  and industry 1** (`:12-17`), house, detached and terrace 2 (`:249`). Untagged land gets 0.35 coverage (`:279`). Written
  levels and kinds set population and jobs; there is no other lever.
- **One place per block and use.** Blocks are faces of the street graph (`streetBlocks`, `:81`) without motorway, trunk, ramp
  and service roads or off-ground roads; faces under 1,000 m² are dropped. A building outside every face joins neighbours
  within 100 m (`:297`), so the rim of the map needs a closed street.
- **One entrance per place** (`:325`, `places.ts:450`): the lane nearest the block's weighted centre, one connector. A 150 m
  block (owner, 461) at 150 people a hectare is about 340 people by one kerb.
- **Names are fixed:** "Homes", "Workplaces", "Shops", "Industry" (`:338`).
- **Schools, malls and parks carry no trip.** A school place gets 0 people and 0 jobs (`places.ts:171`) and pupils need
  `chains.schoolShare`, which the app never sets (`agenda.ts:48`); a park has no place kind (`context.ts:30`).
- **Parking.** Every place with people or jobs gets a hidden garage for all of them (`network/parking.ts:54`); residential and
  unclassified streets get kerb bays both sides unless tagged (`strips.ts:285-320`). Visible lots need `amenity=parking`
  areas with aisles (`lots.ts`).
- **Densities to compare:** Freiburg 147 people a hectare, Munich 145, Lübeck 161, Philadelphia 475; jobs a resident 0.70,
  0.83, 0.22, 0.80.
- **Edge traffic.** Every street cut by the bounds is a gateway with 40 people a lane (residential) to 200 (primary)
  (`places.ts:23-29`). In a 240-road probe (the review's, not re-run here) gateways were 20% of residents. The share falls with
  size (edge against area) and with fewer streets crossing the edge.
- **Cost:** each place's lane search is linear over lane segments (`places.ts:446`); four buildings a block instead of one
  made no clear difference at 992 roads.

## Goal

A generated city has blocks of homes, offices, shops, industry, a few schools and parks with outlines and levels, so that
its people, jobs and parking come out of the importer at the density asked for.

## Scope

In: `src/citygen/land-use.ts`, `buildings.ts`, `names.ts` (new), their part of the XML writer, `bench/gc-probe.ts` (people,
jobs, parking, gateway share by kind), tests, `docs/architecture.md` 13. Out: `src/importers/`, `src/demand/`,
`src/network/parking.ts`, transit, the dialog. The morning is 465's gate, not this package's.

## Phases

1. **Blocks.** Each street face offset to a lot line, zones by distance from the centre and the arterials, footprints with
   courtyards and gaps, clear of the kerb; a closed rim street. *Gate:* no outline over a road, another outline or water, 20
   seeds; `streetBlocks` finds the faces the generator meant.
2. **People and jobs.** Kinds and levels written (never left to defaults) so that residents and jobs are within 5% of the
   target and the job ratio within 5%. *Gate:* the importer's sums against the target at three sizes; a table against
   Freiburg, Munich and Lübeck; gateway share per size.
3. **Parking and walking.** No kerb bays on arterials; one lot with aisles a retail block; sidewalks everywhere; crossings
   at signals. *Gate:* every place has a car exit (`carExitCensus`); at most 1% of places without a walk route where the walk
   graph reaches.

## Tests that fail without it

- `src/citygen/land-use.test.ts` (unit, no import): "same seed, same outlines"; "no outline crosses a road or the river";
  "zones cover every block once"; "levels are written, positive, at most 25".
- `tests/importers/T462-places.city.test.ts`: "residents and jobs within 5% of the target"; "every place has an entrance on a
  routable lane"; "at most one place of each use a block"; "a park makes no trip".
- `tests/importers/T462-parking.city.test.ts`: "every place's parking holds its residents and jobs"; "arterials have no kerb
  bays, side streets do".
- `tests/demand/T462-population.city.test.ts`: "the same options give the same population and agendas".

## Identical

All ten cities; no importer or demand file changes.

## Risks

- **One entrance a block** may queue; the fix is smaller blocks, not more connectors (465 measures it).
- **Outlines at exact distances** tie (461); jitter is part of the design.
- **Hidden private parking** hides shortages: a generated city will look better than York or London City (TASK-441).

## Owner decisions

| Question | Recommended | Why |
|---|---|---|
| Edge traffic | Arterials and collectors cross the bounds, local streets end at the rim street; the importer's numbers unchanged; the share reported per size in 465's table | No demand calibration (TASK-425); the rim street is needed for the outer blocks anyway; an island with no gateway is not a district |
| Schools and parks without trips | Accept; say so in the dialog | As in all ten cities; trips to them are importer or demand work |
| Density choices | 80, 150, 250 residents a hectare | Middle equals Freiburg and Munich |
| Jobs per resident | 0.5 fixed first | Between Lübeck 0.22 and Munich 0.83 |
| Levels | Always written; retail and industry 1 to 2, offices and flats 3 to 6 | Defaults differ by kind (1 or 4) and would set density by accident |
| Mapped parking lots | One a retail block | Otherwise no parked car is visible |
| Building shapes | Rectangles and L, flat roofs | 3D styles are out of scope |

Not known: the gateway share at 1,000 roads with the rim street; whether one entrance a block delays the morning at 250 a
hectare; import time with many outlines at 5.8 km².

Critical path: 461 phase 3, then phases 1 and 2 here, then 465 phases 2 and 3. Parallel with: 463 phase 1, 464.

## Changes from the first draft

- Untagged levels corrected: retail and industry 1, not 4; levels are always written.
- Edge traffic is an owner decision with a recommendation (gateways 20% of residents in a 240-road probe).
- Phase 4 (the morning) dropped: 465 is the morning gate; `tests/bench/T462-drain.test.ts` removed.
- Tests that import renamed `*.city.test.ts` (the unit tier takes every other file under `tests/`).
- Needs 461 phase 3 (the organic grid), not phase 2; 150 m blocks.
