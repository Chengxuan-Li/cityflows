# TASK-592: Intercity and regional trains drawn as their timetable runs them in the A2 tiled view

Round 5 of the A2 tiled pilot (lead, 2026-12-27). Decision note:
`docs/decisions/2026-12-27-train-schedules.md`. Builds on TASK-578 (`docs/decisions/2026-12-26-trains.md`).

Owner: "check intercity and regional train schedules, ensure they are properly depicted".

## Problem

The audit (`bench/a2-trains-audit.ts`) of the live trains (`join.trains` 8e643faad444cf6e) against
the gtfs.de timetable of 2027-01-19 found:

- **Through trains missing.** A trip calling once in the region was never read: 140 of 320 ICE
  (Fulda - Frankfurt Hbf - Mannheim, the airport-only ICE 42, 43, 47, the Paris ICE and TGV), all
  7 EC and 4 of 10 night trains. At 08:00 the region had 7 long-distance trains instead of 15.
- **Wrong part of the station.** 139 RB and RE calls at Frankfurt Hbf stood in the S-Bahn station
  below the hall (not drawn); 13 ICE at the airport stood in the Regionalbahnhof, 32 RE at the
  Fernbahnhof. Only 7 of Frankfurt Hbf's 12 OSM platforms were candidates for its trains.
- **Termini.** Trains stood with their middle at the platform's middle, not at the buffer stops
  (Frankfurt Hbf 169 m median from the station's point, Wiesbaden 204 m), and stood there for one
  minute, so a terminus looked empty.
- **Speeds.** 918 RB, 427 RE and 2,463 S-Bahn legs ran faster than the train can (up to 266 km/h);
  12,187 tram and 2,415 U-Bahn legs took no time at all (drawn as jumps).
- **Doubles and clashes.** Portions running coupled were drawn twice, one on top of the other (78
  trips); 264 times a long-distance or regional train stood on a train.
- **Boards.** Frankfurt Süd listed 1 of its 228 departures, Darmstadt Hbf 187 of 215.

## Change

- `bench/a2-trains.ts gtfs`: trips calling at least once in the region's box (and twice in all);
  `place`: coupled portions drawn as one train (`uncouple`), one candidate a platform side for
  trains, longer stands at termini (`terminusStands`).
- `src/importers/gtfs/gtfs.ts`: `Fernbf`/`Regionalbf` spelled out, `otherStationPart`,
  `bareplatformName`, `GtfsTrip.dest`.
- `src/tiled/layers/trains/place.ts`: a station's parts kept apart, per-side candidates, platforms
  named by number alone, buffer stops (`bufferAhead`, head 8 m short of the buffer), leg times at
  the category's top speed (`leastTime`, `LATE_S`), coupled legs, re-placement off a taken track,
  terminus stands.
- `src/tiled/layers/trains/files.ts`: `categoryRuns.topMps`. `build.ts`: boards beside a standing
  train (`boardBesideBody`), the terminus stands in the trips' times.
- `bench/a2-trains-audit.ts`: the audit. No format change; the trains join rebuilt as
  684e8bb2b1cf0fd5 (test root `a2/r2/592/tiles/a2-lite`, release `releases/54037ba5b8effa94.json`).

## Tests

`tests/tiled/T592-schedules.test.ts`: a train turning back, ending and starting at a buffer stop;
one candidate a platform side; terminus stands while the track is free; the least time of a leg,
a too-short leg arriving at most 30 s late and never leaving early, legs of no time getting time,
dwells within 30 s; coupled portions cut (and trams, single shared legs not); station parts and
platforms named by number; the board beside a standing train. `T578-place` updated for the tight
leg (it now arrives a little late).
