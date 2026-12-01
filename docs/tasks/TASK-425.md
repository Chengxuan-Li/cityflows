# TASK-425 — Generated cities: requirements (written proposal, no code)

Status: approved by the owner 2026-11-30, all choices as recommended. Comes after stage 3's transit packages.

## Goal

A seed and a few choices give a whole city: streets, blocks, places, people, parking, signals and a transit plan, in a size from a
neighbourhood to a district (about 5 to 15 km²), opened and simulated like any imported city. Synthetic, and labelled so.

## The way it is made

The generator writes **OSM XML** and the existing importer reads it (a lead proposal in the direction document). That gives one path for
markings, junctions, parking, walk network and diagnostics, and a generated city is also a test of the importer. The cost: importer faults show in generated cities too,
which is wanted, and any shape the importer cannot draw is not generated.

| Piece | Generates | Reads |
|---|---|---|
| GC-1 street plan | arterial grid or radial or organic skeleton, collectors, local blocks, one-ways, roundabouts, bridges over a river or rail line; widths, lanes, speed, names; signals at arterials | seed, options |
| GC-2 land use and places | blocks to residential, work, retail, school, park; building footprints with levels; places with population and jobs from density, parking from the importer's rules | GC-1 |
| GC-3 transit | bus lines over arterials, a tram or rail spine where the density supports it, stops at 300 to 500 m, headways by hour | GC-1, S3-3 |
| GC-4 dialog | size, pattern, density, water, transit on or off, seed, preview, save as a project | GC-1 |
| GC-5 gates | below | all |
| GC-6 airport | one runway, terminal, stands, access road, on the synthetic airport builder (`src/fixtures/synthetic-airport.ts`) | GC-1 |

## Requirements

1. Same options and seed give the same OSM XML byte for byte, and the same `City`, on every machine.
2. A city of 1,000 roads generates in under 2 s and imports in under 15 s; a size ladder is measured (200, 1,000, 4,000 roads).
3. The importer reports no errors and no `road_too_short` or disconnected-road warnings beyond a stated small number.
4. A full morning at demand 0.15 drains: no gridlock, no unroutable trip, failures under 2% of local arrivals, worst visit under 900 s, over five seeds.
5. The geometry audit's lane and junction measures are at or below the worst bundled German city's; the fork class of TASK-431 is zero.
6. Every place is reachable by car and, where the walk network says so, on foot; every stop is on a routable lane.
7. Nothing copies a real city's layout, names or data; names come from a small generated word list.
8. A generated city can be edited, saved and reopened; regenerating never overwrites an edited project.

## Open choices, each with a recommendation

| # | Choice | Recommendation |
|---|---|---|
| 1 | Write OSM XML or build `City` directly | OSM XML, as above |
| 2 | First pattern | Organic grid with arterials, radial second |
| 3 | Terrain | Flat first; a river and bridges from the start |
| 4 | Country look | `de` marking theme first, the theme selectable |
| 5 | Population | From density by block; the existing household generator, no new demand model |
| 6 | Size limit | What the importer's 50 km² limit and compile time allow; stated after the ladder |
| 7 | Airports | After GC-5 (owner, 2026-11-30) |

## Out of scope

Copying or fetching real cities, 3D building styles beyond today's, demand calibration, airports before GC-5.
