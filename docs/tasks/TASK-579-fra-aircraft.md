# TASK-579: Aircraft at Frankfurt airport in the tiled view, the whole day

The basis has its own TASK-579 (sources beyond OSM); this note moved here in TASK-706.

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
  automated reads), so the day is synthetic. Nothing downloaded.
- **An EDDF profile** (`frankfurtSchedule`, `src/demand/flight-schedule.ts`): the night curfew
  23:00-05:00, a hub's banks, a Lufthansa-hub type mix (A320 family, 737, CityLine's Embraers and
  CRJs, A350, 787, A330, 747-8, 777, A380, freighters on remote stands, business jets); 800
  movements, what the airside model completes on the mapped airport (the decision note's
  "Does FRA saturate").
- **EDDF's runway use** (`airportRunwayConcepts.EDDF`, `src/sim/runway-configuration.ts`):
  westerly from 05:00 to 23:00 (arrivals 25R, 25C, 25L; departures 25C, 25L, 18), easterly as the
  wind's alternative (arrivals 07L, 07C, 07R; departures 07C, 07R, 18), closed in the curfew.
- **An offline flight day** (`bench/fra-flight-day.ts`): the unit that holds the airport (A2 unit
  z11-1072-694) opened and compiled, the aircraft fleet, the flight operations and the ground
  vehicles run from 00:00 to 24:00 at 0.1 s (seed 1); keyframes for aircraft, ground vehicles and
  baggage carts; each approach and climb-out drawn on from the sim's 10 km to 20 km.
- **The airport's files** (`src/tiled/layers/aircraft/format.ts`): `airport/manifest.json` and an
  hour file a hour, listed in a release as `join.airport` (decision note
  `docs/decisions/2026-12-26-fra-aircraft.md`).
- **A test release root** under the round's scratch folder: the A2 lite stand-in release by
  junctions, plus the airport's day.
- **The page** (`src/tiled/layers/aircraft/view.ts`, registered in `layers/views.ts`): the
  aircraft by the app's `Aircraft3D` (glTF models near, the procedural mesh far, gear, lights,
  shadows near), a dot where an aircraft is too small to read, the ground vehicles by
  `GroundVehicles3D`, at the layer frame's `dayTimeS` (TASK-577's day clock), lights after dark
  at the look's level. A layer view may tag what it adds to the scene itself
  (`LayerViewContext.tag`, one line in `view3d.ts`).

## Tests

`tests/tiled/T579-schedule.test.ts`: the EDDF profile's volume, none of its movements in the
curfew, the banks, a hub's mix; its runway use westerly, easterly in an east wind (18 still for
departures), closed in the curfew.

`tests/tiled/T579-airport-tracks.test.ts`: keyframes from samples (a straight run kept as its ends,
a turn within tolerance, the samples either side of a change of state, a parked aircraft at least
every 10 minutes); an hour file's tracks and the keyframe either side; its round trip within the
quantisation; the pose between keyframes (position, gear, speed, the heading the short way round)
and none before the first or after the last keyframe.
