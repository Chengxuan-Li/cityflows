# TASK-450 — Transit schema, migration and compile checks (S3-0 code)

Status: approved by the owner 2026-11-30, choices as recommended.

## Order of the stage (TASK-450 to 458)

```
                       owner approves TASK-420
                                  |
                           450 schema (M-L)
       +---------------+----------+------+------------------+
  A    |          B    |            C    |             D    |
  451 P1-2 stops  452 P1-3 buses   454 P1-2 trains     456 P1-2 commands,
       |          on fixtures      454 P3 crossings        road edits
  453 P1 lines         |           454 P4 readers           |
       |               |           454 P5 rail lines        |
  453 P2 + 451 P3      |                 |                  |
  one archive rebuild  |                 |                  |
       +------>+<------+                 |                  |
          452 P4 ten cities              |                  |
               +-----------+-------------+                  |
               |           +--------> 456 P3-4 live, UI <---+
          455 P1-3 fixtures (from 452 P1 or 454 P2), P4 cities
               +---------------+---------------+
                               v
                        458 day gates (M) ---> 457 branch, split, join (L)
```

- **Critical path:** 420 approval > 450 > 451 P1 > 453 P1-2 > 452 P4 > 455 > 458. With S one sitting, M two or three
  and L four to six, about 16 to 20 sittings: an estimate, not measured. If buses slip, 450 > 454 > 455 is as long.
- **Lanes once 450 merges:** A 451 then 453. B 452 P1-3. C 454. D 456 P1-2. The fifth agent is free for defects. One
  heavy traffic run at a time.
- **Files two lanes want:** `sim/engine.ts`, `sim/hash.ts` (452, 454, 455); `ui/inspector/` (451, 456);
  `src/transit/lines.ts` (453 only); `sim/rail-crossings.ts` (454 only); `sim/persons.ts`, `sim/transit.ts` (455
  only); importers (451 only). The later branch merges main in.
- **Before approval** only 454 P1-2 rests on no schema; an early start needs the owner's word. 457 needs only 454,
  455.
- **Rules for all nine.** Off or absent means identical. No file of the airside lead: `src/sim/aircraft*`,
  `flight-operations.ts`, `airside-give-way.ts`, `runway-configuration.ts`, `taxi-flow-preferences.ts`,
  `ground-vehicles.ts`. Focused tests and `npm run check` per package; city and traffic tiers once on the merged tree;
  `test:e2e:light` once for UI; no full e2e. "Identical" is against the branch point. Service and riders are labelled
  synthetic. Observed data, GTFS, HBS, HCM, TRL and TRB stay parked. A named test that compares with main ("as before",
  "equal") is a guard and passes before the change too; every other named test must fail without it.

## Finding

TASK-420 proposes `City.transit?: TransitPlan`. Against the code and the prototypes:

1. **Prefix clash.** `ts` is the tram stops' id prefix (`schema/ids.ts`) and `routing/transit.ts` reads any `ts:` id
   as a tram stop.
2. **Name clash.** `TransitPlan` is already a rider's itinerary (`routing/transit.ts`, imported by `sim/persons.ts`).
3. **An older build drops the plan silently.** `citySchema` is a plain `z.object`, so unknown keys are stripped on
   open, as with `rail` and `airport`.
4. **Missing fields:** the way round at a line's end (`LineTurn`, `src/transit/lines.ts`; question 15), the reason a
   stop is unused (question 16; Boston 42 of 91 elements, Zurich 62 of 151), places per stop and bay (questions 10,
   13; `src/sim/bus.ts` holds one bus).
5. All ten archives hold bus platforms as `RailPlatform` with `mode: 'bus'`, without a road. They stay as they are.
6. 388 stops and 30 lines is the size to expect over ten cities, at most 103 and 6 in one (Heathrow).

## Goal

The approved plan saves, opens, compiles with named warnings, and derives blocks and a ledger. Nothing drives.

## Scope

In: `src/schema/transit.ts`, `transit.schema.ts` (new), `city.ts`, `city.schema.ts`, `ids.ts`;
`src/network/transit.ts` (new), `compile.ts`, `types.ts`; `src/transit/blocks.ts`, `ledger.ts`, `mover.ts` (new);
`src/fixtures/transit-plan.ts` (two bus lines, one tram line); `docs/architecture.md` 4, 5, 5.5, 8, 12, 16. Out:
importers, `src/sim/`, routing, editor, UI, render, archives, `src/transit/lines.ts`, `bus-stops.ts`.

## Phases

1. **Schema and migration.** TASK-420's types with the fields of finding 4. Migration is what opening means: old
   projects open without a plan, versions 1 and 2 pass it through. *Deliverable:* architecture text. *Gate:* round
   trip; ten archives re-save to the same bytes.
2. **Compile.** `CompiledCity.transit?` and a warning per rule: no bus lane, off its lane, inner road of a junction
   group, path not connected, fewer than two stops, negative dwell, window outside the service day, unreachable depot,
   missing id. A bad line is off and counted. *Gate:* a test per code; ten cities' compile time before and after (no
   baseline known, measure with `bench/load-time.ts`).
3. **Operations, pure.** Runs and blocks from windows, run times and layover; the ledger (departed, arrived, delay,
   load, denied); TASK-420's mover boundary as types. *Gate:* a fake mover; seeded, index order.

"A live edit that keeps riders" (TASK-420's acceptance) needs riders on a plan and moves to TASK-455.

## Tests that fail without it

- `tests/schema/T450-transit-plan.test.ts`: "a plan survives JSON and ZIP"; "an empty plan equals none"; "a stop id is
  not a tram stop".
- `tests/network/T450-transit-compile.test.ts`: "each bad plan gives its warning and turns only its line off"; "a kerb
  stop compiles on the left in a left-hand city"; "a stop on a junction group's inner road is refused".
- `src/transit/blocks.test.ts`: "same plan, same blocks"; "a block's trips and layovers sum".
  `src/transit/ledger.test.ts`: "a run ledger sums".
- `tests/city/T450-identity.city.test.ts`: "ten archives without a plan compile and serialize as before".

## Identical

State hash, archive bytes, compiled arrays and diagnostics of every fixture and city. A plan joins the state hash from
452 on.

## Risks

Road edits leave dangling ids until 456: a warning and a line off, never a refused commit. A service day past midnight
must be representable (windows to 30:00). `CompiledCity` crosses to the worker: plain data only. No live edit, respawn
or train rule here.

## Owner decisions

| Question | Recommended |
|---|---|
| The shape of TASK-420 as a whole | Yes, with the two renames |
| Stop prefix, type name | `sp:` and `OperationsPlan`; the field stays `City.transit` |
| `schemaVersion` | Stays 3, as for rail and airport; the loss in older builds is in the release note |
| Questions 1, 2, 5: derived blocks, headways and trips, no crew | Yes |
| Question 3: existing rail service | Derived until 454 P5 |

Parallel with: nothing; it is the gate for the rest.
