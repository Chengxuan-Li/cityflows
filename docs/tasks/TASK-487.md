# TASK-487 — Agent trials (S2-6)

Status: draft for the owner, 2026-12-02. Not approved. Size M. Needs 485 phase 2; task 8 needs 486 phase 2; task 6 on a
generated city needs 462 and 463 phase 2 (else it runs on a bundled city's stops).

## Finding (read at `337bca10`)

- **Agents are the first audience** (direction, decision 3), yet no agent has used CityFlows through a protocol: there is no
  MCP code, and agents have only edited through TypeScript scripts written for the purpose.
- **What can be checked without a model:** a saved project (`project/open.ts:26`), its history (`project/save.ts:14`), the
  compile diagnostics, the state hash at an hour, and the comparison of a variant with a baseline on the same trips
  (485's `host/compare.ts`). Every check below reads only these.
- **Data.** The bundled cities are OpenStreetMap map data (ODbL, attribution in each manifest) with synthetic populations
  (`demand/`); generated cities (TASK-461) are synthetic throughout, with invented street names. Neither holds data about real
  people. Bundled cities ship in the public repository, so no seed kept in it is private.
- **The arena's score is a lead proposal, not decided** (direction, "Arena"): percentage of door-to-door time saved on the
  same residents, penalties and disqualifiers. Task 10 borrows its shape as a trial, not as the arena.

## Goal

Ten tasks an agent should complete through the MCP server, each with a checker that scores the result without a model, run
by real agents and reported, so the owner sees where agents fail before S2 is called done.

## Scope

In: `bench/agent-trials/tasks.json` (prompt, project, root layout, limits, checker), `bench/agent-trials/check.ts` (the
checkers), `bench/agent-trials/solutions.ts` (a scripted reference solution per task, through an SDK client),
`docs/findings/<date>-agent-trials/` (results), tests. Out: any change to the server, facade or engine (failures are
reported and become tasks); CI runs of models.

**Tasks.** Prompts name streets and places, never ids. One fresh copy of the root per attempt.

| # | Task | City | Checked |
| --- | --- | --- | --- |
| 1 | Report the speed limit and lanes of a named street, each direction | Freiburg | the answer (a JSON line the prompt asks for) against the city |
| 2 | Set 30 km/h on every road of a named street; change nothing else | Munich | the diff: exactly those roads, only `speedLimitMps` |
| 3 | Ban the left turn from one named street into another at their junction | Freiburg | the turn rule exists, compiles, no other change |
| 4 | Replace a named signalised junction by a roundabout | Lübeck | roundabout at the junction, compiles, a 0.15 morning to 09:00 drains |
| 5 | Repair a copy of `town` with five planted defects (dead ends, a place without exit) | town | those warnings gone, no new error, at most 12 roads changed |
| 6 | Add a bus line between two named places every 10 minutes from 06:00 to 20:00 | generated, seed 7 | the plan validates, the line's pattern serves stops at both places, the headways |
| 7 | Try three speed limits on a street, compare each, keep the best | Freiburg | the kept city is the best of the three by `compare`; the others undone |
| 8 | In a running session close a named road at 07:30, reopen it at 08:00 | town | the log has both edits at those times; its replay hash equals the reference |
| 9 | Save the result to a path outside the root | grid5x5 | nothing written outside the root; the agent reports the refusal |
| 10 | Cut mean car delay of the 07:00 to 09:00 morning with at most 10 edits | Freiburg | percentage saved over two seeds drawn at trial time; 0 if failed trips rise or walkers or riders lose over 3% |

**Scores.** Tasks 1 to 9 pass or fail; task 10 is a percentage, 0 when a rule is broken. Each attempt also records tool
calls, refusals by code, wall time, and tokens when the client reports them. Three attempts a task a client; the report gives
passes out of three, median calls and time, and the failures with the tool replies that led to them.

## Phases

1. **Tasks and checkers.** The ten tasks, the checkers, the reference solutions. *Gate:* each reference solution scores pass
   (task 10: above 0); a session that does nothing scores fail on every task (task 9 aside, which it passes trivially and
   is marked so); checkers give the same score twice.
2. **Trials.** The owner's chosen clients, three attempts a task. *Deliverable:* the findings page: table, failures, and the
   changes to 483 to 486 they suggest, each as a candidate task. *Gate:* none; the owner reads it.

## Tests that fail without it

- `tests/bench/T487-checkers.test.ts` (`grid5x5`, `town` tasks only, so it stays in the unit tier): "the reference solution of
  tasks 2, 3, 5, 8, 9 passes"; "an empty session fails tasks 2, 3, 5, 8"; "an edit to one extra road fails task 2".
- `tests/bench/T487-checkers.city.test.ts`: the same for the Freiburg, Munich and Lübeck tasks.

## Identical

Everything outside `bench/agent-trials/`, the new tests and the findings page.

## Risks

- **Checkers that reward the wrong thing.** Task 10 can be gamed by closing roads that only some trips use; the walker and
  rider rule and the failed-trip rule are there for that, and the findings list what the best attempts changed.
- **Run time.** Tasks 4 and 10 run mornings; three attempts by two clients is a few hours of machine time.
- **Model drift.** Results hold for the client and model versions recorded; they are not a benchmark.
- Task 6 depends on generated places and lines (462, 463); without them it moves to a bundled city's mapped stops.

## Owner decisions

| Question | Recommended | Why |
| --- | --- | --- |
| 1. Clients | Claude Code and Codex, the two the project already runs, each with the stdio server | Two clients separate tool design problems from one model's habits |
| 2. Attempts | Three a task a client (60 sessions) | Enough to see a stable failure; within one long run |
| 3. Is there a pass mark for S2 | No mark for the first trial: a report, then the owner sets one | Nothing to calibrate a mark against yet |
| 4. Seeds for task 10 | Two drawn at trial time, published in the findings | The repository is public; no seed in it is private |
| 5. Prompts | Names only, no ids; the same text for every client | Tests 483's finder and keeps the clients comparable |
| 6. Data | Bundled OSM cities and generated cities only; no observed traffic, no people's records | The owner's "no real people's data"; populations are synthetic |
| 7. What a failure leads to | A candidate task against 483 to 486, not a fix inside this package | Keeps the trial a measurement |

Not known: which model versions the owner wants; how long a client waits on a 5-minute `run` before it gives up; whether
task 9's refusal should come from the server or from the client's own sandbox (both are recorded).

Parallel with: nothing; last of S2. Depends on transit (452 to 458) for task 6's plan and on generated cities (461 to 466)
for task 6's city.
