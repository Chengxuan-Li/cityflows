# TASK-454 — Stateful trains wired behind a switch (S3-4)

Status: approved by the owner 2026-11-30, phases 1 to 4 first. Freiburg's platform: not a real timetable but a made-up train every
4 min on each of two opposite routes put on one track, so it is not thinned; see phase 5. Phase 5 accepted
2026-12-01, landed with the rebuilt archives.

## Finding (TASK-423, `docs/findings/2026-11-30-trains/README.md`, `src/sim/trains/`)

- Two hours without delay: seven cities equal (under 0.01 m; Lübeck 2.6 m, 0.1 s). **Not equal:** Freiburg 109 of 320
  trains (worst 1,321 m, 232 s), Munich 40 of 508 (473 m, 17 s), Heathrow 11 of 16 (301 m, 15 s). Causes: braking
  distance, fouling at switches, a late train ahead.
- The old table has bodies in each other 38 s of every 720 s in Freiburg and 12 s in Munich; the new one never.
- Freiburg Hauptbahnhof is asked for more than its platform track carries: a 120 s dwell there hits 28 trains and has
  not recovered in two hours; elsewhere one to six trains are hit and recover in 42 to 905 s.
- Sweep of 90 cases (1 to 3 times the service, jitter, a closed track): all emptied, no overlap; up to 9,353 s waiting
  outside.
- **Data:** signals are flags, speeds tagged on 8 to 66% of service length, no platform length, no switch speed
  (question 18).
- **The old table has more readers than the stage plan lists.** `sim/intersection.ts` (crossing bands),
  `sim/rail-crossings.ts`, `routing/transit.ts`, `sim/transit.ts` (poses and runs), `sim/persons.ts` and
  `demand/stations.ts` (rider timing), `render/scene.ts` and `render3d/scene.ts` (poses and departure boards),
  `ui/inspector/rail.tsx`.
- The crossing controller keeps its own service clocks (`clocks()` by route, requested time and cycle; the same key as
  a train run's id) and seven `T75-*` files pin it. Today road occupancy already delays a service: two controllers
  would disagree.
- `createTrains` starts empty; the old table places every train at any second. A 07:00 start needs a warm start.
- A train that waited at the map edge enters without warning for a crossing beside it (TASK-423, limits).

## Goal

Switch on: trains hold blocks, run late, recover, and crossings follow their real position. Switch off: as today to
the bit.

## Scope

In: `src/sim/trains/`, `sim/rail-crossings.ts`, rail hooks in `sim/engine.ts` and `sim/hash.ts`, the two
`railTimetable` lines of `sim/intersection.ts`, `network/trains.ts`, `trams.ts` (an interface only),
`render/scene.ts`, `render3d/scene.ts` (poses, boards), `ui/inspector/rail.tsx`, `host/`, `SimParams`,
`src/transit/rail-operations.ts` (new, phase 5), `bench/train-*`, `docs/architecture.md` 8, tests. Out:
`sim/transit.ts`, `sim/persons.ts`, `demand/stations.ts`, `routing/transit.ts` (455), `sim/bus.ts`, importer,
`schema/rail.ts`, the airside lead's files.

## Phases

1. **One interface.** `RailMover` (pose, run id, calls, delay, crossing state) with the old table as first adapter;
   readers in scope go through it. *Gate:* all rail tests and pins unchanged; ten cities' hashes.
2. **Engine in the run.** `SimParams.trains: 'timetable' | 'stateful'`, default `timetable`; warm start before
   `startS` by the longest route's duration. *Gate:* TASK-423's table again; step time in Freiburg and Munich
   (unknown, measured).
3. **Crossings as blocks** (question 20). A committed or standing car holds the crossing against the train; the train
   closes the road from its real position with the same warning; entry from the map edge included. *Gate:* every T75
   file on both movers.
4. **Readers.** Boards, inspector, 2D and 3D poses show late trains; a paused city without a run shows the plan,
   labelled. *Gate:* screenshots of Freiburg and Munich; `test:e2e:light` once.
5. **Service as lines** (question 3, needs 450): today's routes written once as generated tram and train lines.
   *Gate:* the table built from the lines equals the derived table's hash in all ten cities; then archives in the next
   shared rebuild.
   **Schema addition (accepted by the owner 2026-12-01):** `path.over` (`from`, `tracks`) of a rail pattern, optional; the
   warning `transit_rail_service`; `transit_few_stops` not of a pattern that names its tracks (it may call nowhere).
   **Landed:** nine cities' tables equal, Freiburg's as the owner ruled (`bf158e53/427b4cee` to `7c8aa200/427b4cee`): route 1
   over `rt:12460`, routes 1 and 2 at their own offsets. `bench/freiburg.ts` writes the rail lines after the bus lines, in every
   archive that has a plan.

## Tests that fail without it

- `tests/sim/T454-rail-mover.test.ts`: "the timetable adapter gives the same poses to the bit"; "a 07:00 start holds
  the trains under way".
- `tests/sim/T454-crossings.test.ts`: "a late train closes its crossing when it comes, not when due"; "a car on the
  band holds the train"; "a train from the map edge gives the full warning"; "train and car never wait for each
  other".
- `tests/sim/T454-live-edit.test.ts`: "a road edit keeps every train's state"; "a moved crossing is linked again".
- `tests/city/T454-trains.city.test.ts`: "on: no overlap, no shared block, two hours, ten cities"; "off: hashes as
  before"; "seven cities equal".
- `tests/network/T454-rail-lines.city.test.ts`: "lines written from routes give the same timetable hash".

## Identical

Off: state hashes, timetable hashes (Munich `0d505d0f`), crossings, boards, archives. On and on time: seven cities'
positions to 0.01 m (Lübeck 2.6 m).

## Risks

- **Trains waiting for ever:** a car stuck on a crossing, or the claim check (sufficient, not necessary). A train
  standing over 1,800 s is reported by name and cause, never moved or removed.
- **Live edits** rebuild the crossing controller; train state must carry over by run id, and new routes warm-start.
- **Junction groups:** `railBands` follows the tracks in service; a different set would move road traffic with the
  switch off.
- **Riders** keep the table's times (TASK-128 walks out by the planned second): the switch stays off in the app until
  455 P1.
- **Left-hand traffic:** direction is tagged in London City, inferred in York and Heathrow.
- **Respawn:** cars held at a longer-closed crossing stay exempt (`held`); trains never respawn.
- Cars do not block street trams away from crossings today; unchanged.

## Owner decisions

| Question | Recommended |
|---|---|
| 19: switch per city | Yes; the seven equal cities first, then Heathrow, Munich; Freiburg last |
| Freiburg Hauptbahnhof's service | Phase 5: a separate track for each direction if the rail map has a usable one; only if not, a lower made-up frequency |
| 18: blocks by length | Derived, said in the interface |
| 20: crossings as blocks | Yes, phase 3 |

Parallel with: 451, 452, 453, 456 P1-2. 455 P1 starts on phase 2; phases 3 and 4 do not block it.
