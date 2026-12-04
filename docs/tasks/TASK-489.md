# TASK-489 — Rail incidents in a day run, and an edit of the disruptions that leaves the run alone

Status: built on branch `task/489-rail-hooks` from main `036b43b1`, not merged. Source: TASK-458's repair list, items 8, 9
and 10 (`docs/findings/2026-12-02-transit-incidents/README.md`). One schema addition (below), additive, without a
schema-version bump as TASK-454 phase 5's `path.over`; it needs the lead's acceptance as a contract change.

## Result

- **8, a closed track.** `createRailCrossings` hands the compiled plan to `createStatefulMover`, which turns its
  `blockTrack` disruptions into the train engine's `closeTrack` on the track's block (`trainDisruptions`,
  `sim/trains/stateful.ts`) for new trains, and gives them to kept trains after a live edit (`Trains.disrupt`).
- **9, an extra dwell.** The plan's `Disruption` has a `dwell` kind: `{ line, stop, extraS, fromS, toS }`, every train of the
  line's rail patterns that the timetable has due at the stop within the window stands `extraS` longer there. It reaches
  the mover as the train engine's new `dwellDue` (by route, route stop and the planned arrival), at load and on a patch.
  Compile checks its line and stop (`compileDisruptions`), `setDisruption` requires both, `deleteStop` takes it out.
- **10, a plan-only patch.** For a patch of the disruptions alone the editor recompiles only `CTransit.disruptions` and
  keeps every other part of the compiled city; `engine.patch` finds every part but `version` and `transit.disruptions`
  the same object (`disruptionsOnly`, `sim/patch.ts`) and leaves the roads as they are: the buses replan and take the
  disruptions (`replan`, then `disrupt`: the runs cancelled, a block off the road whose next run that was prepares the one
  after), the stateful trains take theirs, nothing else is rebuilt. The host sends such a patch as `disrupt` (the
  disruptions and the version they apply to), so the worker's copy keeps its parts too. Safe because nothing but the bus
  operations and the trains reads the disruptions (traced: `CTransit.disruptions` is read by `transit/bus-operations.ts`,
  `transit/live-plan.ts` through `replan`, and now the trains; compile reads them nowhere else).

What moved the state in TASK-458's control was the whole patch: in the transit town at demand 1 the same edit (a stop
closed after the run's end) through the whole patch changes the hash from the edit's hour on, through the plan-only patch it
does not (`tests/sim/T489-rail-hooks.test.ts`). Which rebuilt part moves it was not traced further; none of them runs now.
Note also that TASK-458's control edit (`cancelTrips` after the run's end) cancels the evening's runs at once, and the bus
ledger's cancelled count is in the state hash, so that control differs from no edit even on the plan-only patch; the rail
control here closes a track after the run's end, which acts on nothing.

The rail incidents of TASK-458 phase 4, in a day run: `docs/findings/2026-12-03-rail-incidents/README.md`.

## Finding

TASK-458 phase 4 (read at `ad25d9a4`, checked at `036b43b1`):

1. `createStatefulMover` called `createTrains(rail, table, { fromS, warningsS })` with no `disruptions`, and kept the same
   trains across `engine.patch`; the plan's `blockTrack` reached no mover.
2. `TrainDisruption`'s `dwell` existed only as a `createTrains` option, by departure, cycle and path stop; the plan had no
   dwell.
3. `engine.patch` rebuilt junctions, merges, signal control, lane changes and the rerouter's state, and cleared the head
   caches, for any edit; the control edit (a disruption acting after the run's end) changed the state hash from the next hour.

## Goal

A closed track and an extra dwell made in the plan, at load or by a live edit, hold the stateful trains of a day run; an edit
of the disruptions alone leaves everything else as it was.

## Scope

In: `src/sim/trains/stateful.ts`, `src/sim/trains/engine.ts`, `src/sim/rail-crossings.ts` (the hand-over),
`src/schema/transit.ts` and `transit.schema.ts` (the `dwell` kind), `src/network/transit.ts` (its check), `src/sim/engine.ts`
and `src/sim/patch.ts` (the plan-only patch), `src/editor/editor.ts` and `commands/transit.ts`, `src/transit/bus-operations.ts`
(`disrupt`), `src/host/protocol.ts`, `client.ts`, `worker.ts` (the `disrupt` request), `bench/day-incidents.ts` (the rail
cases), `docs/architecture.md` sections 4 (operations plan), 6 (`deleteStop`), 8 (live edits, buses, stateful trains), 10
(host), tests. Out: the
timetable mover (it keeps its times), a dwell or closed track for buses, the UI for disruptions, the airside lead's files.

## Tests that fail without it

- `tests/sim/T489-rail-hooks.test.ts`: "a closed track and an extra dwell hold the stateful trains of a day run" (the transit
  town's tram line on its tracks, `runDay` 07:00 to 08:00: a track closed 07:18 to 07:23 holds trains for it, an extra 120 s
  dwell stands 140 to 160 s, each in the plan at load and set by a live edit at 07:12, the two runs equal hour by hour); "an
  edit of the disruptions alone leaves the run as it was" (demand 1, 07:00 to 09:00, an edit at 07:30 of a stop closure, a
  track closure and a dwell after the run's end: every hour's hash and the transit counts equal to the run without it, the
  compiled roads the same object; the same edit through the whole patch differs).
- `tests/host/T489-disrupt.test.ts`: "the worker takes an edit of the disruptions alone without the roads" (`disrupt` on the
  wire, the worker's hash equal to an engine that took no edit; a road edit still goes whole).

## Identical

With no disruption and no live edit nothing changes: the trains get an empty list as before, `withBusPoints` runs in
`createRun` on the same input, the timetable mover is untouched. Every state hash, compiled pin, transit pin and archive is
unchanged. Trains and buses stay off by default. On `52057c75` (src as `280e67f8`), on the shared machine with one test
worker: `npm run check` 387 files passed, 1 skipped, 2,818 tests passed, 5 skipped, build done; `npm run test:city` 100 files,
478 passed, 8 skipped; `npm run test:traffic:light` 2 files, 5 passed, 1 expected fail; `npm run test:e2e:light` 80 passed,
1 skipped. No pin moved.

## Risks

- A live edit through the plan-only patch keeps whatever the full patch would have reset; only disruptions change, and they
  are read live by the buses and trains.
- A dwell added while its train already stands at the stop does not lengthen that stand (the departure is set on arrival);
  a closure does not move a train that holds the block.
- The worker refuses a `disrupt` for another version than its own (a load or patch that failed in between) with an error,
  rather than apply it to the wrong city.
