# TASK-486 — Live edits in a headless session (S2-5)

Status: draft for the owner, 2026-12-02. Not approved. Size M. Phase 1 needs 484 phase 1; phase 2 needs 485 phase 2.

## Finding (read at `337bca10`)

- **The engine takes live edits.** `engine.patch(compiled)` (`sim/engine.ts:2091`) swaps the compiled city, remaps vehicles
  and reroutes those touched (architecture decision 13). It throws for added or removed places (`:2092-2096`) and, with
  buses, for a plan that needs more buses (`:2097-2099`). `tests/sim/T19-live-edit.test.ts:108` "patches at identical steps
  are deterministic and differ only after the edit".
- **The rule for when a run must restart lives in the UI.** `ui/store.ts:300-306`: a run goes stale when the demand key
  (`:48`), the schedule key (`:62`) or the airport (`:58`) changes, or the edit is `setTransit`; otherwise the store patches
  and then calls `patchSignals` (`sim/signals.ts:15`). A headless caller cannot import `ui`.
- **The headless runner runs start to end.** `runHeadless` (`host/headless.ts:13`) has no pause, no step to a time, no edit.
  The worker protocol has `patch`, `step`, `metrics`, `hash` (`host/protocol.ts:46-85`) but needs a browser `Worker`.
- **State hash:** `engine.stateHash()` (`sim/engine.ts:2410`); `day-run` records one per simulated hour.
- **Determinism is promised on one V8 version.** The `City` from an import repeats exactly on one V8 version only
  (`importers/generated.ts:38-44`); engine hashes are untested across engines (direction, facts to keep).
- **Saved state is the snapshot.** History is optional and replaying a log on load is rejected (architecture decision 11);
  a session log is a record, not a save format.

## Goal

A session an agent drives in Node: load a project, step to a time, apply an edit to the running simulation (patched live, or
committed with "restart required" and the reason), read metrics and the state hash, restart. A session log of
`{ atS, command }` replays to the same state hash on the same Node version.

## Scope

In: `src/host/session.ts` (new: load, `stepTo`, `edit`, `restart`, `metrics`, `hash`, the log), `src/host/live-edit.ts`
(new: the restart rule and the patch call, moved from `ui/store.ts:48-66` and `:300-306`), `ui/store.ts` (calls it; behaviour
identical), `src/cli/mcp.ts` (phase 2: session tools), `AGENTS.md` (layer table: `host` now also imports `editor` and `project`;
lint already allows it, the table lists `sim, demand, routing`), tests. Out: the engine's patch rules (what needs a restart stays as it
is), the worker protocol, the project format (the log is not saved in the project).

## Phases

1. **Session in Node.** `createSession(project, scenarioOverrides)`; `edit` goes through 484's facade, then the moved rule:
   patch live, or commit, mark stale and say why (`demand_changed`, `schedule_changed`, `airport_changed`, `new_lines`,
   `places_added_or_removed`, `more_buses_needed`). The log records each edit with its simulated time and result.
   *Deliverable:* the session and a replay function. *Gate:* replaying a log of three edits on `town` gives the same hash at
   every hour as the live session; the store's decisions equal the moved rule's on the existing live-edit e2e tests
   (`gate1-edit.spec.ts`, `gate4-signals.spec.ts`, `T47-road-access.spec.ts`) and `T19`.
2. **Session tools.** MCP tools `session_start`, `session_step` (to a time, with progress and the 485 limits),
   `session_metrics`, `session_restart`, `save_session_log` (under the root); `apply` and `undo` go live while a session runs. *Gate:* an MCP client edits a
   running `town` session, steps on, reads metrics; the replayed log gives the same hash.

## Tests that fail without it

- `tests/host/T486-session.test.ts` (`town`): "step to 07:30, ban a turn live, step to 08:00: the clock, trips and vehicle ids
  survive"; "adding a place says `places_added_or_removed` and commits the edit"; "replay of the log gives the same hourly
  hashes"; "undo during a session patches the inverse live".
- `tests/host/T486-rule.test.ts`: "the moved rule decides as the store did" over the edits of the live-edit e2e specs and T19.
- `tests/cli/T486-mcp-session.test.ts`: "edit a running session through MCP and read metrics".

## Identical

The app's behaviour on every edit (stale or patched, the same messages); every archive and hash; `runHeadless`.

## Risks

- **Moving the rule touches the store,** the busiest UI file: the e2e specs named above must pass unchanged.
- **Undo during a run** patches the inverse; if the inverse adds a place back, the run must restart, as in the app.
- **Buses.** With bus service on (TASK-452, off by default) a line edit can need more buses; that restart is the engine's.
- **Long sessions** hold a whole engine in memory; Heathrow's compiled city alone was 394 MiB (direction, facts to keep).

## Owner decisions

| Question | Recommended | Why |
| --- | --- | --- |
| 1. An edit the run cannot take | Commit it, mark the run stale with a reason; the agent calls `restart` | The app does the same; refusing would make agents work round the rule |
| 2. Where the rule lives | `src/host/live-edit.ts`, used by the store and the session | One rule for people and agents; `host` already holds the engine's other callers |
| 3. The log | `{ atS, command, result }` in memory, written by `save_session_log` under the root; not in the project | Decision 11: the snapshot is the saved state |
| 4. Determinism promise | Same project, scenario, log and Node version: same hashes; nothing across engines | What is tested; the cross-engine hash test belongs before the arena |
| 5. Edits while stepping | Refused with `busy`; edits land between steps only | The engine patches between steps; one call at a time (485) |

Not known: patch cost on large cities in Node (the app measures `cityflows.patch` in the worker only); whether a run that
restarts should keep its population when only the schedule changed (the app regenerates only for demand changes).

Transit and generated cities: line edits during a run follow 452's bus rule (`more_buses_needed`) and the store's
`setTransit` rule; stateful trains (454) are patched as the engine patches them today. Generated cities need nothing of
their own.

Parallel with: 485 phase 1. Feeds 487 (tasks that edit a running city).
