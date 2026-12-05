# TASK-482 — Node command line (S2-1)

Status: draft for the owner, 2026-12-02. Not approved. Size M. Needs nothing. First package of stage S2 (editing and MCP),
which the stage plan of 2026-11-30 puts after generated cities. Agents are the first audience (direction, decision 3).

## Finding (read at `337bca10`)

- **What an agent can do today with no UI.** Write a TypeScript file and run it with
  `node --experimental-strip-types --import ./bench/register.ts` (`bench/register.ts:6` resolves the extensionless imports):
  `openProject` (`project/open.ts:26`) reads any `.cityflows` or `.cityflows.json`; `createEditor` (`editor/editor.ts:37`) and
  `apply` / `undo` / `redo` (`:129`, `:144`, `:154`) edit; `saveProjectJson` (`project/save.ts:38`) writes; `runHeadless`
  (`host/headless.ts:13`) or the engine directly runs. 46 files under `src` and `tests` call `createEditor` this way. Nothing
  stops such a script from writing anywhere.
- **Command lines that exist are bench scripts.** `bench/day-run.ts` (TASK-441: `parseArgs` at `:361`, one process a run,
  JSON a run and `table.md`, `--resume`, `--limit`), `bench/project-step.ts` (any project file, state hash to `--until`),
  `bench/import-probe.ts` (`probeMorning`, `:353`, the gates' morning). Their run uses
  `defaultScenario('grid5x5', seed)` with `personsPerResident` set (`import-probe.ts:394`), not the project's own scenario;
  the app runs `project.scenarios[0]` and `project.population` (`ui/store.ts:411-435`). `bench/` is outside
  `tsconfig.app.json`'s `include` (`src`, `tests`, `dev`): it is type-checked only where a test imports it.
- **No `bin`** in `package.json`; `engines.node` is `>=22`, where type stripping still needs its flag. Node 24.21 here.
- **Timings, one run each on this machine, Node 24.21:** open Freiburg 0.22 s, editor 2.0 s (one compile), one
  `setRoadAttributes` 2.3 s, its undo 2.5 s; Munich apply 5.7 s; `grid5x5` 0.13 s. Every commit compiles the whole city.
- **Network.** Only the Overpass importer fetches (`importers/overpass.ts:81`); a command line has no reason to.

## Goal

`npm run cityflows -- <verb>`: open a project, describe it, import an OSM file or a generated city, run it headless, apply a
JSON file of commands, save, print hashes. Every verb prints one JSON object on stdout and nothing else; errors are JSON on
stdout with a non-zero exit code. Same arguments, same output (apart from a `timing` field).

## Scope

In: `src/cli/` (new: `main.ts` verbs, `workspace.ts` the path rule, `run.ts`); `package.json` (one script and `bin`, no
dependency); `eslint.config.js` (only `src/cli` may import `node:*` outside tests; core modules may not import `src/cli`);
`AGENTS.md` (layer table line); tests. Out: `bench/` (the gates keep `probeMorning` and `day-run` exactly), `src/ui`, the
engine, the importer, the project format.

Verbs (phase 1 and 2):

| Verb | Does |
| --- | --- |
| `info <project>` | name, kind (osm, file, generated), counts, scenario, diagnostics by code, city version, hashes |
| `import <file.osm> --out <project>` | `importOsm` with the wizard's options, saved; no Overpass |
| `generate --seed --blocks --out` | `importGenerated` (`importers/generated.ts:58`), saved |
| `run <project> [--from --to --scale --seed --choice]` | the project's scenario with overrides; metrics per hour and state hash per hour |
| `edit <project> <commands.json> --out <project>` | applies through 484's facade; `--dry-run` writes nothing |
| `hash <project>` | file hashes from the manifest, `City` hash, state hash at a time |

## Phases

1. **Read and run.** `info`, `import`, `generate`, `run`, `hash`; the workspace rule (below). *Deliverable:* the verbs and a
   run on Freiburg to 10:00. *Gate:* the same JSON (without `timing`) in two processes; `run`'s state hash equals the app's
   load path for the same project and scenario (same `generatePopulation`, `scheduleTrips`, `engine.load` as
   `ui/store.ts:411-435`); every bench number unchanged.
2. **Edit.** `edit` with `--dry-run`, after 484 phase 1. *Gate:* a command file applied, saved, reopened gives the same
   `City`; a rejected command leaves no file.

## The workspace rule

The command line starts with a root (`--root`, default the current directory). It reads project files and OSM files under
the root and the bundled projects read-only by id (`freiburg`, `town`); it writes only under the root, after resolving `..`
and symbolic links, to a path that does not exist unless `--overwrite` is given, and never to the file it opened unless
`--overwrite` names it. No network, no shell, no environment variable read but `CITYFLOWS_*`.

## Tests that fail without it

- `tests/cli/T482-verbs.test.ts`: "info on grid5x5 lists counts and no error"; "run grid5x5 07:00 to 07:30 twice: the same
  JSON without timing"; "generate seed 1 then info: kind generated, no ODbL".
- `tests/cli/T482-workspace.test.ts`: "`--out ../x` is refused"; "a symbolic link out of the root is refused"; "an existing
  file is not overwritten without `--overwrite`"; "the opened file is never the output by default".
- `tests/cli/T482-same-run.city.test.ts`: "Freiburg to 08:00: the command line's state hash equals the app's load path".

## Identical

The app, every archive and state hash, every bench script and its numbers.

## Risks

- **Two run definitions.** `run` uses the project's scenario; the gates use `probeMorning`'s. The output says which scenario
  ran. Merging them would move the gate references.
- **Compile per edit:** an edit file of 50 commands on Munich is about five minutes unless it is one `batch`.
- Type stripping needs Node 22.6 or later and its flag below Node 23.6.

## Owner decisions

| Question | Recommended | Why |
| --- | --- | --- |
| 1. Where the code lives | `src/cli/`, type-checked and linted, the only module with file access | `bench/` is not type-checked; one place holds the path rule that 485 reuses |
| 2. Which scenario `run` uses | The project's `scenarios[0]` and population, with `--scale` and `--seed` overrides | It is what the app runs and what an agent saves; gate numbers stay in `bench/` |
| 3. Output | One JSON object on stdout, errors too, exit code 0, 1 (refused or invalid) or 2 (internal) | A model reads one shape; logs go to stderr |
| 4. Writes | Under `--root` only, new paths only unless `--overwrite` | An agent must not write outside the project or lose the original |
| 5. Pull into stage 1 | No: `day-run` already covers full-day runs (TASK-441) | The stage plan allowed it as a bench script; that exists |
| 6. Name of the binary | `cityflows` now, renamed with the project | The rename to Citywright is not done |

Not known: timings on an idle machine; whether Windows symbolic-link refusal needs its own test (junctions behave unlike
links).

Transit and generated cities: `generate` needs only TASK-461's `importGenerated` (merged); places and lines of generated
cities (462, 463) come with it when they merge. `run` leaves buses and stateful trains off, as the app does (452, 454).

Parallel with: 483, 484 (484 phase 1 before phase 2 here). Feeds 485 (the workspace rule and the run) and 486.
