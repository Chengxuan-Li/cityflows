# TASK-560 — Parking in generated towns

Status: built 2026-12-17 on `task/560-genparking` (Claude subagent for the lead), on TASK-556's
Generation lab; amounts set from TASK-562's references ("reference-first", owner-approved).

**Goal.** TASK-556's pipeline has a parking stage. This task fills it: the car parking a morphology
asks for, in the forms real places use, written as OSM the app's importer accepts as it would a real
map (bays, aisles, entries, garages, entrances), with amounts measured from the references.

## In scope

- `src/citygen/morphology/parking.ts` (the stage), `parking-lot.ts` (aisle lots), `parking-site.ts`
  (free rectangles, drives off streets), `parking-kerb.ts` (on-street bands), `parking-osm.ts` (the
  OSM writer), `parking-presets.ts` (forms and amounts per morphology), all but the first new.
- `types.ts` (additive: `ParkingForm`, `ParkingRules`, `ParkingArea` fields, `Layout.parking`,
  `BlockUse` 'parking'), a two-line hook in `generate.ts` (street tags, writer), one line in each built
  morphology (`...PARKING_PRESETS.<id>`).
- `tests/citygen/T560-*`, `tests/citygen/parking-fixture.ts`; `T556-import` counts car-park buildings.

## Forms

| Form | Laid out | OSM |
| --- | --- | --- |
| `surface-lot` | free rectangles of shop plots (behind or beside the building) and parking sites; rows of 2.5 × 5 m bays on 6 m two-way aisles, cross aisles at the ends, a single row on shallow ground; one drive square to a quiet street, clear of junctions; tree islands every `treeEvery` bays | `amenity=parking` `parking=surface`, aisles `service=parking_aisle` `lanes=2`, drive `highway=service`, `natural=tree` |
| `on-street` | bands along a street's kerbs where its role leaves room (`onStreet`), stepped down perpendicular → angled → parallel; cut at junctions and drives | `parking:both=lane` + `:orientation`, or `parking:both=no` |
| `driveway` | a pad before a house's garage, or (share `driveways`) a 3 m pad beside the house, 5.5 m deep or more, off the street | `amenity=parking` `parking=driveway` `access=private` |
| `garage` | a garage court: one or two rows of 3 × 6 m lock-ups facing a 7 m forecourt | `building=garages` rows, `landuse=garages` ground |
| `multistorey` | a car park of one or two 17 m modules, up to 80 m long, `storeys` levels, gate off its front or side | `building=parking` `amenity=parking` `parking=multi-storey`, `amenity=parking_entrance` |
| `underground` | under apartment or mall buildings of 300 m² or more (share `underground`), a ramp gate on a 12 m facade | `amenity=parking` `parking=underground` `layer=-1`, entrance node |
| `coin` | a small pay lot on a vacant plot | as `surface-lot`, `fee=yes` |

Sites are plots without buildings: blocks a morphology zones `use: 'parking'`, or a `vacant` share of
vacant perimeter, commercial and open-block plots; `sites` weights the forms tried there.

## Checks

- `T560-parking.test.ts`: every preset over seeds 1-6 and every form on sites: rings simple and inside
  their plots, bays and aisles inside, structures inside, drives start on their street, entrances on
  the outline, nothing over buildings or other car parks; output identical per seed.
- `T560-import.city.test.ts`: generated towns through the importer: no parking dropped, skipped or
  unreachable, every lot found with at least 85 % of its designed bays (90 % in total), garages for
  every structure and basement with connectors, every entrance linked; and each built morphology's
  `parking.areaShare` within its TASK-562 target.

## Parked

- Medieval measures 0 parking share: its zoner leaves no vacant plots and no parking blocks, and its
  roles (street, lane, alley) have no kerb room. The preset (lots, coin lots on vacant plots) works
  once the zoner leaves sites (`T560-parking` runs it on patched sites).
