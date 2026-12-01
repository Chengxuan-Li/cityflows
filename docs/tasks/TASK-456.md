# TASK-456 — Editing lines, timetables and depots (S3-6)

Status: approved by the owner 2026-11-30, choices as recommended.

## Finding

- `Patch.set` covers nodes, roads, places, parking and junction groups; the airport has its own `AirportPatch`
  (`schema/history.ts`, `editor/patch.ts`). Transit has none.
- `restoreCity` and the saved baseline go through `diffCity`, which compares those collections only: a plan is neither
  restored nor removed.
- Road edits carry place and garage connectors along (`mapConnectors`) and drop turn rules. Stops hold a road, lane
  and position, and bus paths hold road ids: a split, delete, reversal or lane change leaves them dangling. After 450
  such a line is off.
- `engine.patch` refuses added or removed places and the interface then marks the run stale; vehicles are fixed at
  load, so a line that needs more buses is the same case. TASK-424 refuses any live edit with buses; 452 P3 removes
  that.
- Generated lines need correcting: 2.32 times the straight line in Philadelphia, 70% overlap in Lübeck, none at
  Freiburg's ZOB (TASK-421).
- Mapped depots: four objects in three of ten cities (TASK-451); most lines need a depot made by hand or a gateway.

## Goal

A person adds, moves and deletes stops, draws or corrects a line by clicking stops, sets headways by time of day,
places depots and bays, with undo, saved; a running simulation goes on or says it must restart.

## Scope

In: `src/schema/history.ts`, `history.schema.ts`, `src/editor/patch.ts`, `editor/commands/transit.ts` (453's file,
extended), `index.ts`, `topology.ts`, `road.ts`, `groups.ts` (carrying stops and paths only), `ui/tools/transit.tsx`
(new), `ui/panels/transit.tsx`, `ui/inspector/bus-stop.tsx`, `line.tsx` (new), `docs/architecture.md` 6, 11, tests,
`tests/e2e/T456-transit.spec.ts`. Out: `src/sim/` (452 and 454 own the patch side; defects go to them), routing and
generator rules, importer, rail tracks, airport commands, the airside lead's files.

## Phases

1. **Patch and commands.** `addStop`, `moveStop`, `setStop`, `deleteStop`, `addLine`, `setLine`, `setPattern`,
   `setService`, `deleteLine`, `setDepot`, `deleteDepot`, `setVehicleType`, `setDisruption`; `diffCity` and the
   baseline cover the plan; an edited generated element becomes authored. *Gate:* apply, undo, redo: equal bytes.
2. **Road edits carry the plan.** Split: the stop stays on its half. Delete: its stops go, its lines get the next path
   by `routing` or are off. Reversal: the stop is off with a warning. Lanes: the stop goes to the kerb lane a bus may
   use. *Gate:* a case per command, both hands.
3. **Live edits** (after 452 P3, 454 P4): a deleted stop ends its calls, new windows apply to blocks not started, a
   need for more buses marks the run stale. *Gate:* T19 determinism with transit patches; persons and runs conserved.
4. **Interface.** Click stop to stop with the path shown as it is routed; windows on a small day chart; depot, bay and
   vehicle type in the inspector; a synthetic notice on generated lines; unused stops with their reason. *Gate:*
   screenshots, keyboard, contrast, light e2e once.

## Tests that fail without it

- `tests/editor/T456-transit-commands.test.ts`: "each command undoes to the same bytes"; "restoreCity brings the plan
  back"; "an edited generated line is authored".
- `tests/editor/T456-road-edits.test.ts`: "a split keeps the stop where it stood"; "a deleted road re-routes its lines
  or turns them off with a warning"; "joining a junction group turns a stop on its inner road off"; "a left-hand kerb
  stop follows the kerb".
- `tests/editor/T456-no-plan.test.ts`: "without a plan every command gives the patch it gave".
- `tests/sim/T456-live-edit.test.ts`: "a headway change keeps running buses and their riders"; "more buses than loaded
  marks the run stale".
- `tests/e2e/T456-transit.spec.ts`: "draw a line, set ten minutes, save, reopen, run: a bus calls".

## Identical

Every command, patch, history entry and hash of cities without a plan. Old histories open; `historyVersion` stays 1,
the new patch field is optional.

## Risks

- **Live edits** are the hard part: the ledger must count across an edit and riders must not be lost (455's test runs
  here).
- **Junction groups:** joining or leaving one may turn stops off; the commit says which.
- **Left-hand traffic:** the kerb is the last lane on either side; every lane rule is tested for both.
- **Crossings:** the tool refuses a stand over a crossing (451 P4's check).
- **Respawn of buses:** an edit must not remove a bus from the road; it goes on to the next stop it can reach, then to
  its depot.
- **Trains waiting for ever:** editing rail windows may ask for more than a line carries (Freiburg); the compile
  warns, phase 4 shows it.
- **History size** with a restored baseline: unknown, measured on Heathrow (103 stops, 6 lines).

## Owner decisions

| Question | Recommended |
|---|---|
| Live edit of a running line, or restart | Live for stops, windows and disruptions; restart only for more buses |
| A line whose street goes | Re-routed with a warning; off if no way; never deleted |
| Depots as places or on a road | Both, as TASK-420; the tool offers a place first |
| Timetable editing | Headway windows; explicit trips shown, edited later |
| Tram and train lines | Windows and disruptions only; their tracks and paths are derived |

Parallel with: phases 1 and 2 with 451 to 454; phase 3 after 452 P3 and 454 P4; phase 4 beside 455.
