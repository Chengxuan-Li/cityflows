# TASK-452 — Bus operation on real cities (S3-2)

Status: approved by the owner 2026-11-30, choices as recommended except car delay, which is not a bench here.

## Finding (TASK-424, `docs/findings/2026-11-30-buses/README.md`, `src/sim/bus.ts`)

- A bus is a vehicle whose destination is its next stop. 15 runs, 700 calls: no bus respawned, no jam spared, three
  calls by a detour. Dwell exact to the 0.1 s step.
- Leaving a bay against one lane: 16.4 s mean and 133.8 s worst at 900 cars an hour; from 1,200 no bus finds the spawn
  gap at its start.
- Cars (five buses): `town` 0.6, seed 1: 168.3 to 169.5 s, respawns 2 to 4; `town` 1 gridlocks by itself, the
  differences are noise.
- Five bus steps braked above 8 m/s², causes not traced; two lie 12 to 15 m past a signal's stop line, as in TASK-433.
- **Not usable as it stands:**
  1. `withBuses` appends a gateway place and connectors a run; `patch()` refuses buses outright, and refuses any
     changed place count.
  2. `createVehicles(trips.length)` is fixed at load: one id a run would grow with the day; a run added by an edit has
     none.
  3. Buses are appended as `mode: 'car'` trips, so they enter `Metrics.trips` and the car counts of
     `bench/day-run.ts`.
  4. Legs are free-flow routes; TASK-420 gives a pattern a path.
  5. A bay and a lane stop hold one bus each; there is no depot, layover, skip or cancel.
  6. A car behind a dwell of over 180 s at a lane's head is respawned.
- At least 385 of 388 real stops are lane stops (TASK-451). How many sit on one-lane directions is unknown (451 phase
  4).

## Goal

A plan's bus lines run on the ten cities: from a depot, layover or gateway, over their paths, with dwell, holding and
layover, recorded in the ledger, through live edits. Buses carry nobody yet (455).

## Scope

In: `src/sim/bus.ts`, `src/transit/bus-operations.ts` (new), `mover.ts`, bus hooks in `sim/engine.ts`, `sim/hash.ts`,
`sim/metrics.ts`, `sim/types.ts`, `host/` types, `ui/inspector/vehicle.tsx` (line, next stop, delay),
`bench/bus-day.ts` (new), `bench/import-probe.ts` (the switch), `docs/architecture.md` 8, tests. Out: `sim/trains/`,
`sim/rail-*`, `sim/transit.ts`, `sim/persons.ts`, `routing/transit.ts`, importers, editor, demand, the airside lead's
files; `sim/intersection.ts`, `merge.ts`, `origin-courtesy.ts` unless phase 5 is approved.

## Phases

1. **Plan-driven, fixtures.** One vehicle a block, ids after the cars', outside `accounting.trips`; no appended
   places. *Deliverable:* the 450 fixture plan drives. *Gate:* every T424 assertion but the refused live edit; hashes
   of all fixtures without a plan.
2. **Paths, capacity, lifecycle.** The path binds; a missed turn or closed road is a detour with a reason. Places by
   stop. Skip, cancel, layover, depot. The 180 s timer does not count behind a standing bus, as for
   `railCrossings.held`. *Gate:* `town`, `grid5x5`, one-lane.
3. **Live edits.** Buses keep lane and block; a removed stop is skipped and counted, an unreachable one re-plans; a
   plan that needs more buses marks the run stale, as place edits do. *Gate:* T19-style conservation and determinism.
4. **Ten cities** (after 451 P3, 453 P2): 06:00 to 10:00 at 0.15, seeds 1 to 3, service off and on. Runs by outcome,
   detours, spared jams, waits to leave a stop, lateness, headway deviation, car delay, respawns, step time. *Gate:*
   off equals main; on, no bus respawned or failed, nothing standing over 900 s unnamed. Car delay is reported, no bar.
   *Ran 2026-12-01* (`docs/findings/2026-12-01-bus-cities`, `bench/bus-day.ts`, `bench/bus-day-report.ts`): the gates pass, six
   cities run every bus. Before the service is on anywhere: `entryChain` (Heathrow line 1), walkers who wait at a zebra under
   a standing bus (Boston) and room for 12 m at a full exit (London City), all outside this task. Zurich's layover bay waits up
   to 1,796 s for a gap: the case for phase 5.
5. **Yield to a leaving bus,** only if approved: per country, flag per stop, by the cooperative yield. *Gate:*
   capacity table and the bay test before and after, reported; judged by what drivers do, not by delay.
   *Ran 2026-12-01:* `src/sim/bus-yield.ts`, the flag `TransitStopSpec.letOut`, a table by country in `network/transit.ts`
   (Germany and Switzerland, United Kingdom yes; United States no). Zurich's worst wait 1,796 s is 182 s, at 900 cars an hour the
   bay test's 23.3 s is 4.9 s; the rows of the capacity table have no bus and are equal.

## Tests that fail without it

- `tests/sim/T452-bus-operation.test.ts`: "a block drives its runs with layovers"; "a pattern's path is kept where a
  faster way exists"; "two buses dwell at a stop for two, the third waits"; "a cancelled run leaves no vehicle";
  "buses are not car trips".
- `tests/sim/T452-gridlock.test.ts`: "a car behind a 200 s dwell is not respawned"; "a blocked bus stays and is
  reported".
- `tests/sim/T452-live-edit.test.ts`: "deleting the next stop skips it"; "same edits at the same steps, same hash";
  "cars beside keep theirs".
- `tests/sim/T452-sides.test.ts`: "left hand: kerb lane, bay and pull-out mirror"; "a bus clears a junction group and
  a rail crossing before it dwells".
- `tests/city/T452-freiburg.city.test.ts`: "08:00 to 08:30: every planned run ran, was cancelled with a reason, or is
  open".

## Identical

No plan, or service off: every hash, metric, snapshot field, archive and T46 pin. The service switch is off until 458.

## Risks

- **Respawn of buses:** never. One that cannot go on blocks its lane for ever; operations cancel the rest of its block
  and the ledger names it.
- **Junction groups and roundabouts:** 12 m bodies inside group reservations were not tried; T424 ran on plain
  junctions.
- **Crossings:** a queue behind a dwelling bus may stand on a rail crossing; `blocksExit` must see the bus.
- **Left-hand traffic:** `kerbwardM` has both sides; no T424 run is left-hand.
- **Live edits:** compiled indices of stops and paths change under a moving bus.
- **Step time:** unknown, phase 4; Heathrow already needs 418 to 665 s a simulated hour.
- Trains waiting for ever: not here, but a bus on a crossing is a case 454 tests.

## Owner decisions

| Question | Recommended |
|---|---|
| 9: cars let a bus out of a bay | Yes, phase 5, after phase 4 shows waits; three mapped bays make it small |
| 11: the path binds | Yes |
| 12: a bus the 180 s rule would take | Reported, never respawned |
| 14: start from a full queue | Depot or layover; a line touching a gateway starts off the map |
| Car delay allowed with buses on | No limit: car delay is reported, not a bench (owner, 2026-11-30) |

Parallel with: 451, 453, 454 (both edit `engine.ts`), 456 P1-2. Before 455 P2 and 456 P3.
