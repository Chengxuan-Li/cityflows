# TASK-466 — Generated airports (GC-6), phase 1: the round trip

Status: approved by the owner 2026-12-01 (second version, after an independent review), recommended values as written. Size S. Only phase 1 is
contracted now; it may run before 465. The layout, the airport in the city and the day are a later contract, written after the
owner's choice below. Airside is the airside lead's area: no file of `sim/`, `importers/osm/airport.ts` or `network/airside*`.

## Finding (read at `f3f65573`, cited lines checked at `6bc7c51e`)

- **The builder is a fixture.** `syntheticAirport(seed, layout)` (`src/fixtures/synthetic-airport.ts:15`): fixed coordinates,
  one 2,800 by 45 m runway, nine stands, a hangar, a helipad, "parallel" and "backtrack" layouts; `geo` null; codes written by
  hand. 11 files under `src` and `tests` name it, and ten tests read its exact counts, so it stays as it is.
- **The importer reads airports from tags** (`importers/osm/airport.ts:145-1250`) and derives what the builder states: codes from
  widths, gaps and lead-ins (`airside-codes.ts`), holds by distance to the runway (`:1030`), stand kinds by apron name. Whether
  it gives the builder's airport back is not known.
- **The airside is not clipped** (`airport.ts:155`); a road over a taxiway becomes a crossing (`:225`, `:1237`).
- **Flights:** an airport without its own profile takes the large default at `sim/flight-operations.ts:199`
  (`airportSchedules[icao] ?? largeAirportSchedule`); size is turns per stand.
- **Run time:** Heathrow takes 418 to 665 s of wall time a simulated hour (TASK-441). A generated airport's day was never run.
- **Size:** a 2,800 m runway with its boundary (about 3,000 by 780 m) is longer than the side of a 5.8 km² square (2.4 km).

## Goal

Know what the importer makes of the builder's airport written as OSM, so the owner can choose how generated airports are made.

## Scope

In: `bench/airport-round-trip.ts` (new: reads `syntheticAirport`'s output, writes it as OSM tags, imports it, compares),
`docs/findings/<date>-airport-round-trip/`. Out: `synthetic-airport.ts` (unchanged), `src/citygen`, every airside file, tests.

## Phase 1

The builder's two layouts written as OSM and imported. *Deliverable:* a table of what differs: nodes, edges, codes, stands,
holds, gates, runway width, crossings; and a picture of each. *Gate:* none; the owner reads it.

## Identical

Everything: a bench script and a findings page.

## Owner decisions

| Question | Recommended | Why |
|---|---|---|
| OSM tags or a built `Airport` put into the imported city | Decided after phase 1 | Phase 1 is the evidence; OSM is one path if the differences are small |
| When the rest | After 465 | Owner, 2026-11-30 |
| City size with an airport | Over 5.8 km², longer than wide, or the runway outside the streets | A 2,800 m runway does not fit the first size |
| Who reviews | The airside lead reviews the table | Their files |

**For the later contract, for reference only:** a parametric layout (runway 1,200 to 2,800 m, 4 to 12 stands, distances from
the code rules) in `src/citygen/airport.ts`; an area at the rim kept free of streets with one access road; a day of flights
judged as TASK-299's tests judge the fixture. Its run time is measured before a day gate is set, and the day runs locally, not
in CI.

Not known: what the importer makes of the layout; whether codes C and E come out from widths and gaps; a day's run time.

Parallel with: all of 461 to 465. The rest is last on the critical path.

## Changes from the first draft

- Phase 1 only (the round trip); the choice between OSM tags and a built `Airport` stays the owner's after it.
- `synthetic-airport.ts` left alone; no layout description is taken out of it (11 files name it).
- The day gate's run time is measured first, and runs outside CI.
- The default schedule is chosen at `sim/flight-operations.ts:199`.
- Size S; tests and generator files move to the later contract.
