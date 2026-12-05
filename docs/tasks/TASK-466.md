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

## Phases 2 to 4 (approved 2026-12-02 as map data)

Owner decision 2026-12-02 (default 3): generated airports are written as OSM tags (the phase 1
recommendation), run last, reviewed by the airside lead. Out of scope throughout: `src/sim`,
`src/importers` (all of it), `src/network/airside*`, `src/fixtures/synthetic-airport.ts`, the ten
archives, `src/ui` (the New-city dialog is not wired here). Where the importer or the sim refuses
what the generator writes correctly, the item is recorded with ids and stops. One fix attempt
before a failed phase is parked.

**Phase 2, the generator.** `src/citygen/airport.ts` (exact operations only: the citygen lint
rule) writes an airport as OSM tags from `{ runwayM, stands }`: one runway 1,200 to 2,800 m
(`width=45`; the importer reads code F, accepted), a parallel taxiway 180 m off with an exit at
each end and two angled exits, holds 100 m off the runway on every exit, a connector to the apron,
4 to 12 contact stands on an apron taxiway (code E stands, `width=23`) and a taxilane (code C,
`width=15`), `width` on every runway and taxi way, gates, apron, terminal, aerodrome boundary, and
one landside access road ending in a one-way forecourt loop. Codes are stated through what the
importer reads: E stand noses 11.5 m from the terminal (E needs 11.075, F 11.9), E stands 80 m
apart (72.5 or more), C stands 50 m apart (40.5 to 59.5), at least two C stands. A third of the
stands (at least one) are E. Airside lead review of `46022e68`: remote code E stands on top, one for
4 to 8 contact stands and two for 9 to 12, 80 m on west of the E stands on a `Remote apron`. *Gate:* the airport alone, imported as generated cities are
(`generatedImportOptions()`), has no `airport_*` diagnostic; every code as intended (the round-trip
bench gains a generated mode comparing intended codes); the same options give the same XML.

**Phase 3, the airport in the city.** `GeneratedCityOptions.airport?: { runwayM, stands }`
(schema change: `schema/city.ts`, `city.schema.ts`, `docs/architecture.md` section 4; organic
pattern only). The airport lies south of the street square, outside it, centred on the arterial
nearest the middle: that arterial's southern run past the plan becomes the access road (1+1) to the
forecourt, every other southern run past the plan is left out, the bounds grow to hold the airport
and runs past the plan east and west lengthen to cross them. A city without `airport` gives the
same bytes as before. *Gate:* TASK-465 rules 1, 2 and 5 on organic cities with an airport, 3 seeds;
no street crosses the aerodrome boundary and the airport has no road crossing.

**Phase 4, a day of flights.** The airside of a generated city with an airport, run as
`bench/airside-delay.ts` runs a project (`--checks`): one seed for one hour first to measure the
wall time, then the day if that is under about 15 min. Judged as TASK-299 judged its day:
completed of scheduled (floor 98%), mean and worst delay, no body overlap, no runway conflict, no
stuck aircraft. Local only, not in CI.

Pictures and the code table: `docs/findings/2026-12-02-generated-airport/`.
