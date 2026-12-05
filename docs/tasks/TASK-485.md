# TASK-485 — MCP server over stdio (S2-4)

Status: draft for the owner, 2026-12-02. Not approved. Size M. Needs 482 phase 1 (workspace rule, run), 483, 484 phase 1.
Adds one dependency: the official MCP TypeScript SDK, as the owner answered on 2026-11-30 (stage plan, question 9: "yes,
when S2 comes"). The version is chosen at the start of this package; it is not known here.

## Finding (read at `337bca10`)

- **No MCP code** exists (stage plan, part 2). Nothing in `src` speaks a protocol to a model.
- **What the server wraps** exists or is contracted: open and save (`project/open.ts:26`, `save.ts:38`), the generated city
  (`importers/generated.ts:58`), the headless run (`host/headless.ts:13`) and the baseline comparison: the same trips over
  the baseline and the edited city, both through `runHeadless` (`ui/store.ts:570-640`; `comparisonTrips` at
  `project/scenarios.ts:48` is the reusable half). Finding (483), commands and dry run (484), the workspace rule (482).
- **Sizes a reply must avoid:** Freiburg's `City` 5.3 MB, whole-city diagnostics 78 KB an edit (484).
- **Time a call can take:** an edit 0.1 to 5.7 s; a morning at 0.15 not timed here (Munich's to 10:00 is most of
  `test:traffic:light`'s 5 minutes); full days and airports much longer (TASK-441: Heathrow 418 to 665 s of wall time a simulated hour).
- **Dependencies today:** 14 runtime packages, zod 4.6 among them. The SDK's own requirements (its zod version above all)
  are not known.

## Goal

`npm run cityflows -- mcp --root <dir>` starts a Model Context Protocol server on stdio: an agent opens a project, finds
elements, previews and applies edits with undo, runs and compares, and saves inside the root. One project a process.

## Scope

In: `src/cli/mcp.ts` (new: server, tools, resources, prompts), `package.json` (the SDK in `dependencies`, chosen version
pinned exactly), `src/host/compare.ts` (new: the comparison's inputs and its summary of the two `HeadlessResult`s, moved out of
`ui/store.ts:570-640`, plus an in-process `compareRuns` for Node; `host` because `project` may not import it; the layer table gains `host -> project`), `ui/store.ts`
(calls the summary, still runs both runs in its worker; behaviour identical), `NOTICE` only if code is copied, tests. Out: HTTP or any
network transport, authentication, the app, the engine, the schema.

**Transport:** stdio only. stdout carries the protocol and nothing else; logs go to stderr.

**Tools** (inputs are 484's and 483's Zod schemas as JSON Schema; every reply under 16 KB, with counts when cut):

| Tool | Does |
| --- | --- |
| `open_project` | a project file under the root, or a bundled id (read-only); replaces the open one if it is saved or `discard: true` |
| `new_generated_city` | `importGenerated(options)` (TASK-461); synthetic, no ODbL |
| `summary` | name, kind, counts, scenario, open diagnostics by code, version, unsaved edits |
| `find`, `describe` | 483 |
| `preview`, `apply` | 484: one agent command or a `batch` |
| `undo`, `redo`, `history` | 484 |
| `diagnostics` | errors and warnings by code, 20 a page |
| `run` | headless, the project's scenario with `from`, `to`, `scale`, `seed`; hourly metrics and the state hash; progress notifications; cancellable |
| `set_baseline`, `compare` | the comparison of the app's Compare panel: delay, travel time, failed trips, per-road change top 20 |
| `save_project` | under the root only, a new path unless `overwrite: true`; the opened file only with `overwrite: true` |

**Resources:** `cityflows://commands` (version-1 schema with an example each), `cityflows://summary`,
`cityflows://diagnostics`, `cityflows://history`, templates `cityflows://road/{id}`, `cityflows://node/{id}`,
`cityflows://place/{id}` (483's summaries). **Prompts:** `redesign-junction` (find, preview, apply, compare, report),
`fix-diagnostics` (list, preview each fix, apply, check). Two prompts only; more after 487 shows a need.

**Safety:** the workspace rule of 482; no tool reads or writes a path outside the root or a bundled project; no network (the
Overpass importer is not exposed); no shell; `run` limited by `--max-sim-hours` (default 4) and `--max-wall-s` (default
600), cut runs reported as cut; one call at a time (a call while a run is going is refused with `busy`).

## Phases

1. **Server and editing tools.** SDK added, `open_project` to `save_project` without `run` and `compare`. *Deliverable:* a
   configuration line for a stdio MCP client and a recorded session on `town`. *Gate:* an SDK client in a child process lists
   the tools and resources; open, find, apply, undo, save round trip; every refusal of the workspace rule.
2. **Run and compare.** `run`, `set_baseline`, `compare`, progress and cancel; the comparison moved to `host/compare.ts`.
   *Gate:* `compare` on `grid5x5` equals the store's comparison for the same edit (same numbers); the Compare panel's e2e test
   (`gate4-compare.spec.ts`) unchanged; a cancelled run leaves the session usable.

## Tests that fail without it

- `tests/cli/T485-mcp.test.ts` (spawns the server, SDK client, `town`): "lists every tool with an input schema"; "find, apply,
  undo, history round trip"; "save outside the root is refused, the project unchanged"; "an unknown id is a tool error with
  `unknown_id`, not a crash"; "nothing but protocol messages on stdout".
- `tests/host/T485-compare.test.ts` (`grid5x5`): "compare equals the store's comparison for a speed change".
- `tests/cli/T485-run.test.ts`: "run 07:00 to 07:30 twice: the same hash"; "cancel stops the run and the next call works";
  "a run over `--max-sim-hours` is refused".
- Existing `tests/e2e/gate4-compare.spec.ts`: unchanged results.

## Identical

The app, the Compare panel's numbers, every archive and hash. The Pages build: the SDK is imported only by `src/cli`, which
the app does not import (a test reads the build's module list).

## Risks

- **The SDK's dependencies.** If it brings a second zod major or other packages, that is more than "one dependency": stop
  and ask the owner before adding it.
- **Tool count.** 15 tools (20 with 486's); some clients handle many tools or large `oneOf` inputs poorly. 487 measures it.
- **Long calls.** A morning run takes minutes; clients may time out before progress notifications help.
- **One session a process:** two agents need two servers.

## Owner decisions

| Question | Recommended | Why |
| --- | --- | --- |
| 1. Edit tools | One `apply` and one `preview` taking any version-1 command, not one tool per command | One schema to keep; 38 tools would crowd the client; 487 can test the other shape |
| 2. Where | `src/cli/mcp.ts`, a verb of 482's command line | One module with file access and one path rule |
| 3. SDK placement | `dependencies`, exact version, chosen at start | It runs in production for agents; not in the Pages bundle |
| 4. Transport | stdio only | The owner's scope; no listening socket to secure |
| 5. Run limits | 4 simulated hours, 600 s wall time a call by default, flags to raise them | Keeps an agent from blocking for an hour; full days stay on `day-run` |
| 6. Unsaved work | `open_project` refuses while edits are unsaved unless `discard: true` | The app's own rule is undecided (TASK-464 decision 5); refusing loses nothing |
| 7. Comparison code | Moved to `host/compare.ts`, called by the store and the server | One definition of "better" for people and agents |
| 8. Prompts | Two (`redesign-junction`, `fix-diagnostics`) | More after the trials show where agents stall |

Not known: the SDK version and its dependencies; whether the clients the owner uses accept 16 KB replies and progress
notifications; a Freiburg morning's run time on an idle machine.

Transit and generated cities: `run` and `compare` keep bus service off, as the app does by default (452's `busService`
load flag, `host/protocol.ts:54`), with a `buses` option to turn it on;
`new_generated_city` gives streets only until 462 adds places, so a run on it has no demand before then.

Parallel with: 486 phase 1 (different files). Feeds 486 phase 2 (session tools) and 487.
