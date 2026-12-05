# TASK-484 — Command facade for agents (S2-3)

Status: draft for the owner, 2026-12-02. Not approved. Size M. Needs nothing; 483 for the `describe` summaries in replies.
Parallel with 482 and 483.

## Finding (read at `337bca10`)

- **The command layer is complete and validated.** 59 command kinds in one TypeScript union (`schema/history.ts:60-208`),
  dispatched by `dispatch` (`editor/commands/index.ts:16`) over 13 command files; every commit compiles and is refused on a
  compile error (`editor/editor.ts:55-105`); airport and operations-plan edits are checked against their schemas
  (`:63`, `:77`); undo and redo keep patch and inverse (`HistoryEntry`, `schema/history.ts:271`); history is saved
  (`project/save.ts:14`). Transit commands from TASK-456 are part of it (`addStop` to `setTransit`).
- **No schema for commands.** Zod covers patches and history (`history.schema.ts:56`), not `Command`. A command from outside
  TypeScript is unchecked until it fails.
- **Bad input throws plain errors.** 63 `throw new Error` in `src/editor`; `requireEntity` (`commands/types.ts:8`) gives
  `Unknown entity: r:99999999`; `splitRoad` past the end gives `Split point must be inside the road` (`topology.ts:245`).
  `editor.apply` does not catch them (`editor.ts:129`).
- **Replies are too large for a model.** A successful edit returns the whole city's diagnostics, not the change's: one
  `setRoadAttributes` on Freiburg returned 249 info and 156 warnings, 78 KB. A refusal returns the compile errors, which do
  name the ids.
- **Some commands need what only the UI builds.** `addRoad` takes a full `Road` (centerline, lateral offset, lanes); the UI
  builds it with `drawRoadCommand(city, vertices, options)` (`commands/topology.ts:26`). `restoreCity` takes a whole `City`
  (5.3 MB for Freiburg). `setTransit` carries a generator's output.
- **No dry run.** `apply` then `undo` costs two compiles and empties the redo stack.
- **Cost:** one commit on Freiburg 2.3 s, Munich 5.7 s, `grid5x5` 0.13 s (one run each, Node 24.21); a `batch` compiles once.
- **The rule for a running engine lives in the UI.** Which edits need a restart is decided in `ui/store.ts:48-66` and
  `:300-306`; 486 moves it.

## Goal

A stable, versioned set of agent commands with a Zod schema each (and JSON Schema from it), examples, and replies fit for a
model: `apply`, `preview` (dry run, nothing kept), `undo`, `redo`, `history`. Every failure is a structured reply, never a
throw past the facade.

## Scope

In: `src/editor/facade.ts` (new: schemas, translation to `Command`, replies), `src/editor/facade-schema.ts` (new),
`src/editor/editor.ts` (a `preview(command)` that runs dispatch and commit's checks without keeping the result; nothing
else changes), `src/editor/types.ts`, tests. Out: the 13 command files' behaviour, `schema/history.ts` (the `Command` union is
unchanged), the UI, the engine.

Agent commands, version 1: 38, each mapped to one existing command kind (nothing new is computed); the other 21 kinds are
left out below.

| Group | Commands |
| --- | --- |
| Roads | `setRoad` (speed, class, name), `setLanes` (count per direction, allowed classes; built into `Lane[]`), `setAccess`, `reverseRoad`, `setStreetDirection`, `setCrossing`, `setRoadParking` |
| Topology | `drawStreet` (vertices as points, node ids or road ids; `drawRoadCommand`), `deleteRoad`, `splitRoad`, `mergeRoads`, `moveNode` |
| Junctions | `setControl`, `setSignal`, `setTurnRule`, `clearTurnRule`, `addRoundabout`, `addMiniRoundabout`, `editRoundabout`, `removeRoundabout`, `addRamp`, `removeRamp` |
| Places, parking | `addPlace`, `updatePlace`, `deletePlace`, `setParking` |
| Transit (TASK-456) | `addStop`, `moveStop`, `setStop`, `deleteStop`, `addLine`, `setLine`, `setPattern`, `setService`, `deleteLine`, `setDepot`, `deleteDepot` |
| Any | `batch` of the above: one compile, one history entry, all or nothing |

Left out of version 1: `restoreCity`, `setTransit`, `setMarkingTheme`, `joinJunctions`, `leaveJunctionGroup`,
`setConnectors`, `setVehicleType`, `setDisruption`, and the 13 airport commands (airside lead's area).

**Reply on success:** `{ ok: true, version, label, changed: { set: ids, removed: ids }, summaries (483) of changed elements,
diagnostics: { new: [...], resolved: [...] } }`: errors and warnings that appear or disappear, matched by code and refs; info
dropped; at most 20 each with a count. **Reply on failure:** `{ ok: false, code, message, refs, hint }` with `code` one of
`invalid_argument` (schema; the path and what was expected), `unknown_id` (the id and its kind; 483's nearest names when a
name was given), `rejected` (compile errors touching the change), `not_allowed` (a command not in version 1),
`internal` (a throw the facade did not expect; the message kept). The city is unchanged on every failure.

## Phases

1. **Schemas and replies.** All version-1 commands, `apply`, `undo`, `redo`, `history`; ids checked before dispatch so the
   expected throws never happen; anything else caught as `internal`. *Gate:* every example in the schema applies on
   `grid5x5` or `town`; each command's result equals the same edit through `editor.apply` (same `City` JSON); no reply over
   16 KB on Freiburg.
2. **Dry run.** `preview(command)` in `editor.ts`: one compile, nothing kept, history and redo untouched. *Gate:* preview then
   apply give the same reply; after a preview `city`, `history`, `canRedo` are unchanged.

## Tests that fail without it

- `src/editor/facade.test.ts` (unit, `grid5x5`): "an unknown road id is `unknown_id`, not a throw"; "a split past the end is
  `invalid_argument`"; "a compile refusal is `rejected` with refs and the city unchanged"; "a batch is one history entry and
  all or nothing"; "diagnostics in a reply are the change only"; "each example in the schema applies".
- `tests/editor/T484-same-as-editor.test.ts` (`town`): "each version-1 command gives the `City` that `editor.apply` gives".
- `tests/editor/T484-preview.test.ts`: "preview keeps city, history and redo"; "preview and apply give the same reply".
- `tests/editor/T484-schema.test.ts`: "JSON Schema for every command is generated from Zod and round-trips the examples".

## Identical

The app, every command's patch, every archive and hash. `editor.ts` gains `preview`; `apply`, `undo`, `redo` are unchanged.

## Risks

- **Two vocabularies.** Agent commands are a second surface over `Command`; a change to a command must change both. The
  same-as-editor test catches drift.
- **Compile time** bounds an agent's pace (5.7 s an edit on Munich). Incremental compile is not in this stage.
- **Restarts.** A facade reply cannot say whether a running engine can take the edit; 486 adds that.

## Owner decisions

| Question | Recommended | Why |
| --- | --- | --- |
| 1. Shape | Agent commands translated to `Command`, version 1, not `Command` itself | `addRoad` and `restoreCity` need the whole element; points and counts suit a model |
| 2. Which commands | The table above; airport, `restoreCity`, `setTransit` left out | Airside is another lead's area; whole-city commands are unbounded |
| 3. Schema source | Zod, JSON Schema by `z.toJSONSchema` (zod 4.6 is already a dependency) | No new dependency; one source for checking and for MCP tool inputs |
| 4. Throws | Caught at the facade; ids checked first; the 63 throws stay | The facade is the boundary (AGENTS.md: structured results at boundaries); invariants still throw |
| 5. Dry run | `preview` in `editor.ts`, one compile | `apply` plus `undo` costs two compiles and loses redo |
| 6. Diagnostics in replies | New and resolved errors and warnings only | 78 KB of whole-city diagnostics per Freiburg edit |
| 7. Units | Metres, seconds, km/h for speeds in and out | Agents and street signs use km/h; the schema says so per field |

Not known: whether JSON Schema from a 38-member union stays readable to clients (485 decides tool shape); whether
`drawStreet` should snap to nearby nodes the way the tool does (the UI snaps by pointer distance in screen pixels).

Transit and generated cities: the transit group wraps TASK-456's commands as they are (merged); a later change to them
changes the facade in the same PR. Generated cities need nothing of their own.

Parallel with: 482, 483. Feeds 482 phase 2, 485, 486, 487.
