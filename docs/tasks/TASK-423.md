# TASK-423 — A stateful train prototype (S3-4a)

Status: built 2026-11-30 on `task/423-trains`, not merged. Owner: Claude subagent. Stage plan extension, S3-4a. Not wired:
nothing in the app imports it. Results: `docs/findings/2026-11-30-trains/README.md`.

Today a train's position is a function of the clock (`network/trains.ts`, `trams.ts`). Here each train has state and holds
signal blocks, so a delay has consequences. The old timetable stays as it is and is the yardstick.

## Contract

`src/sim/trains/` imports `network`, `geo` and `schema` only; fixed step 0.1 s, seeded, no clock, no DOM.

- `layout.ts`: the block system of a rail graph for a timetable's routes. A block is one compiled rail track (the old
  reservation section). A conflict zone is where two used tracks come together without being one path (branches of a switch,
  diamonds). Each is held by one train from nose to tail. Trains stand 5 m before one they do not hold, or at a platform stop
  that lies closer.
- `motion.ts`: the timetable's phases as a speed limit over distance (their acceleration, braking and tagged limits), and the
  exact motion under that limit and a movement authority.
- `engine.ts`: `createTrains(rail, table, options)`. Runs start from the timetable's departures (`timeS`) or requested times,
  wait outside the map while the line ahead is not free, dwell, turn back at terminals, and claim blocks no earlier than braking
  needs. Order: first to ask, then lowest run number. A claim is refused if the trains in the map could then not all finish
  (deadlock avoidance; the idea of TASK-321's loop-capacity rule, for trains that cannot reroute). Recovery is the running
  margin only (`marginShare`; 0 is the old timetable). Disruptions: extra dwell, a closed track. `crossingClosed(facility, warningS)`
  is a predicate on the real position.

Mover boundary of TASK-420: the mover gives position, speed, next stop and whether it may enter; operations give `holdUntil`.

## Acceptance

1. No delay: every rail city's trains against the old table over two hours; every train off by more than 1 s or 5 m explained.
2. 120 s extra dwell, and a track closed for 300 s: queue at signals, no shared block, no overlap, recovery; propagation and
   time to recover reported.
3. Tests: block exclusivity, bodies apart, determinism, no deadlock (double track, single track with a passing loop, branching
   terminal, a real city), old timetable unchanged.
4. `bench/train-prototype.ts` prints the tables and writes time-distance diagrams to `docs/findings/2026-11-30-trains/`.

Out of scope: `trains.ts`, `trams.ts`, `rail-crossings.ts`, `engine.ts`, renderers, routing, schema, archives. No e2e, no city
or traffic tier.
