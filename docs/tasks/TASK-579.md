# TASK-579: Aircraft at Frankfurt airport in the tiled view, the whole day

Round 2 of the Frankfurt Rhine-Main tiled view (`?city=a2&tiled`; lead, 2026-12-26).

## Problem

- **The tiled view runs no aircraft.** The airport layer is static (`src/tiled/layers/transit`:
  paving, apron, lights; jet bridges parked). The tiled core runs cars alone, 07:00 to 10:00.
- **Frankfurt has no schedule of its own.** EDDF takes the large-airport default
  (`largeAirportSchedule`: every type of the catalogue, no curfew, the turns-per-stand rule) and
  the derived runway configurations (every end alone and the parallel pairs, by wind).
- The owner asks for aircraft at FRA (taxiing, arrivals, departures, ground handling) running the
  whole day, from real schedule data where it can be had openly, else synthetic.

## Change

- **Schedule data.** OpenSky Network's anonymous REST API refuses historical flights
  (`/flights/arrival`: HTTP 403, "You cannot access historical flights"; its terms page refuses
  automated reads), so the day is synthetic. No download.
- **An EDDF profile** (`frankfurtSchedule` in `src/demand/flight-schedule.ts`): the day's
  movements, the night curfew 23:00-05:00, a hub's banks, a Lufthansa-hub type mix (A320 family,
  737, A350, 787, 747-8, A380, 777, regional jets, freighters on the cargo stands). The movements
  are what the airside model completes (see the decision note).
- **EDDF's runway use** (`airportRunwayConcepts.EDDF`, `src/sim/runway-configuration.ts`):
  westerly (07L/25R... see below) most of the day: arrivals 25R, 25L and 25C, departures 25C, 25L
  and 18; easterly the reverse ends with 18 still the departure runway; closed in the curfew.
- **An offline flight day** (`bench/fra-flight-day.ts`): the unit's city (A2 unit z11-1072-694)
  compiled, the aircraft fleet, the flight operations and the ground vehicles run from 00:00 to
  24:00 at 0.1 s, deterministic (seed 1). It records keyframes (aircraft, ground vehicles, the
  jet bridges' poses) and extends each approach and climb-out from the sim's 10 km to 20 km in
  the air. Written as an always-on airport layer, `aircraft`, one file a hour
  (`src/tiled/layers/aircraft/format.ts`; decision note `docs/decisions/2026-12-26-fra-aircraft.md`).
- **A test release root** under the r2 dir: hard links to the A2 lite release, plus the layer.
- **The page** (`src/tiled/layers/aircraft/view.ts`, registered in `layers/views.ts`): replays the
  aircraft with the app's `Aircraft3D` (the glTF models near, the procedural mesh far, gear, lights,
  shadows), the ground vehicles with `GroundVehicles3D`, at the layer frame's `dayTimeS`.

## Tests

`tests/tiled/T579-*.test.ts`:

- The EDDF profile: movements, the curfew closed, the type mix's share of widebodies.
- Track encode and decode round trip within the format's quantisation.
- A pose at a time between keyframes is interpolated (position, heading the short way round,
  gear), and none before a track's first or after its last keyframe.
- In the curfew no aircraft moves.
