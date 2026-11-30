# TASK-424 — A bus driving and stopping prototype (S3-2a)

Status: built 2026-11-30 on `task/424-bus-prototype`, not merged. Owner: Claude subagent. Stage plan extension, S3-2a. Off by
default: nothing in the app loads a bus. Results: `docs/findings/2026-11-30-buses/README.md`.

## Contract

`engine.load({ ..., buses })`, an optional input no caller in the app passes. A `BusRun` has a departure time, a start, stops
(`laneId`, `positionM`, `dwellS` as a number or a function of the arrival time, `bay: 'lane' | 'layby'`, `departS`, `timingPoint`)
and an exit. No schema, importer, rider, routing, UI or archive change. Without `buses` nothing else runs and every hash is as it was.

A bus is an ordinary vehicle of class `bus` whose destination is its next stop, so spawning, IDM, lane changes, junctions and
conflict zones are the engine's. `src/sim/bus.ts` adds:

- `withBuses`: each run's gateway place, connectors and trip appended to the load input; no earlier index changes. A stop that does
  not fit (lane closed to buses, rear off its lane, bay off the kerb lane, no way to the next point) throws at load.
- At a stop: stands at `positionM`, dwells, waits for `departS` if a timing point, then takes the next leg. In the lane it is
  the standing leader of the cars behind. In a bay it slides off (3 s, lane held), frees the lane, and joins again with the spawn gap
  and the follower's insertion check. A bay holds one bus; the next dwells in the lane.
- The approach: the stop counts as a standing obstacle from the lane before its road; on the road but off the stop's lane the bus
  goes no farther than the stop and asks for no junction until it has changed over.
- Legs keep to free-flow routes without noise and congestion rerouting; missed turns and head detours stay. No bus respawns: when the
  180 s rule would take one, it stays and the jam is counted.

Mover boundary of TASK-420: the engine answers where a bus is; the run's stops, dwell function, `departS` and `timingPoint` stand for
what operations give. Not here: skipping stops, cancelling, depots, riders, boarding.

## Scope

In: `src/sim/bus.ts`, hooks in `src/sim/engine.ts`, `tests/sim/T424-buses.test.ts`, `tests/sim/bus-fixtures.ts`,
`bench/bus-prototype.ts`, `docs/findings/2026-11-30-buses/`. Out: every other file under `src/`.

## Acceptance

- Twelve fixtures and the T46 pins unchanged. One bus dwells exactly; bunching buses, a car behind a lane stop (waits, or passes by
  a second lane), a merge out of a bay, and five buses for an hour among cars on `town` and `grid5x5`: no overlap, no respawned
  bus, the same hash twice. `npm run check`.
