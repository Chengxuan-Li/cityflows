# TASK-466 — Generated airports (GC-6)

Status: draft contract 2026-12-01, waits for the owner. Size L. After 465 (owner, 2026-11-30). Phase 1 may run
earlier. Airside is the airside lead's area: this package writes no file of `sim/` and asks before touching
`airport.ts`.

## Finding (read from code at `f3f65573`)

- **The builder is a fixture, not a generator.** `syntheticAirport(seed, layout)`
  (`src/fixtures/synthetic-airport.ts:15`): fixed coordinates, one 2,800 by 45 m runway 09/27, nine stands, one
  hangar, a helipad, "parallel" and "backtrack" layouts; the seed is not used for anything but the city (`buildCity`).
  Ten test files read its exact counts (`tests/fixtures/synthetic-airport.test.ts` and nine more), so it must not
  move.
- **It is not an OSM file and not in a city.** It sets `city.airport` and `city.parking` itself, with `geo` null. Its
  access road is a closed 4-road loop joined to nothing (`:18-24`). It lies west to east from x -100 to 2,900; a 2,800
  m runway, with its boundary about 3,000 by 780 m (`:56`), is longer than the side of a 5 km² square (2.2 km).
  Airports need the city to be at least 3.2 km long or the runway outside the streets.
- **The importer can read an airport from tags** (`importers/osm/airport.ts:145-1250`): `runway`, `taxiway`,
  `taxilane`, `parking_position` ways, `gate`, `holding_position` (`holding_position:type`), `threshold`, `turn_pad`
  nodes, `apron`, `terminal`, `hangar`, `helipad` areas, `jet_bridge`, `aerodrome` with `name`, `icao`. It derives
  what the builder states: **codes** (`airside-codes.ts`) from widths, gaps and lead-ins; runway width by tag, then by
  length; stand kinds by apron name; holds by distance to the runway (`:1030`). The builder writes codes by hand
  (`maxCode` 'C' or 'E'). Whether the importer gives the same is not known; TASK-425 wants the OSM way and the builder
  at once.
- **The airside is not clipped:** a feature with one node inside is kept whole (`airport.ts:155`), so a runway may
  cross the bounds.
- **Flights need no ICAO code.** Without a schedule of its own an airport takes the large default
  (`demand/flight-schedule.ts`, by `airportSchedules[icao]`); size is turns per stand. Nine stands give few. The
  synthetic airport is run by the TASK-299 tests; a day of it inside a city was not looked for.
- **Landside demand is nil:** an airport place has 0 people and 0 jobs (`places.ts:171`, as a school). Airport
  passengers do not ride cars by rule; staff come only from buildings the generator puts there. Bus lines count
  terminals as hubs (`lines.ts:276`), and passengers only for an airport with a schedule (`lines.ts:235`), so none for
  a generated one.
- **At grade crossings:** a road over a taxiway becomes a crossing (`airport.ts:225,1237`). The generator must keep
  streets off the airside or the importer makes crossings of them.

## Goal

A generated city may have one airport: runway, parallel taxiway, terminal with stands, hangar, access road into the
street plan, flights that land and leave, and landside parking; made from a seed within its own limits.

## Scope

In: `src/citygen/airport.ts` (new: layout by seed, OSM tags), a layout description taken out of `synthetic-airport.ts`
only if the fixture's output stays the same bytes, `src/citygen/streets.ts` (a reserved area), `bench/gc-gates.ts`
(airport rows), tests, `docs/architecture.md` 13. Out: `src/importers/osm/airport.ts` and `network/airside*.ts` (a
wrong code is reported to the airside lead), `src/sim/aircraft*`, `flight-operations.ts`, `ground-vehicles.ts`,
`demand/flight-schedule.ts`, schedules of real airports, two runways, terminals with several piers.

## Phases

1. **A round trip** (parallel with 461 to 465). The builder's layout written as OSM and imported. *Deliverable:* a
   table of what differs: nodes, edges, codes, stands, holds, gates. *Gate:* the owner reads it and picks between OSM
   and a built `Airport` put into the imported city (see decisions). No code in the generator yet.
2. **Parametric layout.** Runway 1,200 to 2,800 m with exits, parallel taxiway or turn pads, 4 to 12 stands by code,
   terminal, hangar, helipad optional, all distances from the code rules; seed picks and mirrors. *Gate:* 20 seeds:
   one airside component, every stand reaches both runway ends, codes as meant, no hold or stand unjoined.
3. **In the city.** Area reserved at the rim outside the blocks, streets kept off, one access road from an arterial to
   the terminal front, a car park, terminal and hangar buildings. *Gate:* the 465 rules on a city with an airport; the
   airport place has a car exit; no road-taxiway crossing.
4. **A day.** Flights 06:00 to 23:00, seeds 1 to 3. *Gate:* 98% of movements complete, no overlap, no go-around loop
   (as TASK-299's tests for the fixture); car morning rules of 465 unchanged.

## Tests that fail without it

- `src/citygen/airport.test.ts`: "same seed, same tags"; "distances are at least the code rule"; "runway fits the
  area".
- `tests/importers/T466-airport.test.ts`: "20 seeds: codes, stands, gates as generated"; "no street crosses a
  taxiway"; "every stand reaches both ends".
- `tests/importers/T466-fixture.test.ts`: "the builder's layout as OSM gives the fixture's counts" (phase 1, or the
  listed difference).
- `tests/sim/T466-flights.test.ts`: "a generated airport's morning: all movements done, none overlap".
- `tests/traffic/T466-day.test.ts` (full tier): "a generated city with an airport drains its morning".

## Identical

`synthetic-airport.ts` output byte for byte; all ten cities and their airports; the importer.

## Risks

- **The importer may read the layout differently** (joins, inferred codes), and it is the airside lead's file. If
  codes are off, the layout changes; the importer does not.
- **Run time:** Heathrow takes 418 to 665 s a simulated hour (TASK-441; not split into air and land). Nine stands are
  small, yet a whole day in a 1,000-road city was never measured.
- **Runways** are longer than small cities; the size option grows or the airport box is off.
- **No landside passengers:** a terminal without car trips looks empty. Passengers are demand work, out of scope.

## Owner decisions

| Question | Recommended | Why |
|---|---|---|
| OSM tags or a built `Airport` in the imported city | OSM tags, if phase 1 shows at most small differences | One path; the second skips the code inference that the ten cities use |
| When | After 465; phase 1 any time | Owner, 2026-11-30 |
| Runways | One, 1,200 to 2,800 m | TASK-425 |
| City size with an airport | 4 km² and up, longer than wide | 2,800 m runway |
| Passengers and staff | Staff buildings only | Airport passengers have no trips in any city |
| Who owns it | This lane writes, the airside lead reviews the layout | Their files stay out |
| Flights | The large-airport default, turns per stand | No schedule by ICAO |

Not known: what the importer makes of the builder's layout (phase 1 is the answer); whether stand codes C and E come
out right from widths and gaps; a day's run time; whether a 1,200 m runway gives any type of the mix a place to land.

Parallel with (phase 1): all of 461 to 465. Last on the critical path.
