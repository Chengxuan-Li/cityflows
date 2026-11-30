# Decision: direction and stage order (2026-11-29)

From the owner's strategy discussion of 2026-11-27 to 2026-11-29. No code was written. This document
separates what the owner decided from what the lead proposed, and records the evidence behind stage 1.
It replaces the product brief of 2026-11-03 as the statement of direction.

Tasks marked parked, queued or running in `docs/plan.md` belong to another agent working in parallel. They are
not part of this plan: do not pick them up here, and check `docs/plan.md` before working on code they
touch.

## Owner decisions

1. The 2026-11-03 brief is outdated completely. Its rules, and other project rules, can be overridden
   when justified.
2. The product should be unique and useful for simulation, model training, agentic models of urban
   mobility, and what-if analysis. Its use cases need not share one tool or engine; they are planned as
   modules.
3. Agents are the first audience. The arena (below) comes later: problems in the current simulation and
   the existing geometry problems are fixed first.
4. Modules wanted: OSM lane export with topology and visual adaptation; traveler decisions, and detailed
   day plans perhaps separately; editing on the fly for people and agents (MCP); generated cities;
   airports, with generated airports; railway (network, timetable, routing, signals, vehicle dynamics,
   splitting, branching, cargo); buses (stops, depots, routes, timetable); cyclists. Cyclists come after
   rail.
5. TypeScript first for every functional feature. Rust is accepted for a later native engine and is
   parked until the functional stages are done.
6. GitHub Pages stays, with no backend. A full-capability build (threads, HPC, GPU) should exist beside
   it eventually. At metropolitan scale every vehicle is lane-level.
7. The Python package moves to the arena stage.
8. The new name is **Citywright**. The rename is not done.
9. Development starts on a separate machine from this document; the strategy thread does no development.

## Stage order

The owner accepted the parts listed above. The rest of this order was proposed by the lead and not
objected to.

| Stage | Work |
| --- | --- |
| 1 | Simulation and geometry fixes, with a Node command line for full-day and higher-demand runs |
| 2 | Editing on the fly and an MCP server, both over the existing engine in Node |
| 3 | Transit: a shared operations layer, buses, rail |
| 4 | Cyclists |
| 5 | Arena and the Python package |
| 6 | Traveler decisions, day plans, generated cities and airports, airport decisions for agents |
| 7 | Rust engine, threads, GPU, clusters, metropolitan scale, calibration on a real city |

The OSM export module (a reader package with SUMO, OpenDRIVE and Lanelet2 output) is independent of the
others and has no stage yet. It should not be released before its networks load without hand fixes.

## Stage 1: simulation and geometry

Only item 1 is ready to start. It decides items 2 and 5, so the later items are an order, not contracts.

1. **Capacity check.** Measure the flow the engine passes through a single lane, a signal approach, a
   merge and a give-way junction, and compare with sourced published values (for example the Highway
   Capacity Manual). A measurement and a report only: no behaviour change, all state hashes identical.
   Low capacity points at the driving and junction rules; right capacity points at demand, and then
   changing the driving rules would make the simulation worse.
2. **Jams and respawns.** Fix the causes found. Report every respawn in the gates: a respawn takes a
   stuck car off the road and restarts its trip (`gridlock.respawnS`), so it hides a jam.
3. **Failed trips.** No parking, no route and stranded cars, York and London City first.
4. **Gates.** Full days and demand above 15% for the bundled cities, beside the existing Munich morning
   and full-demand tests.
5. **Demand and modes.** Rail share, trips beyond the map edge, the level of car demand.
6. **Airport run time**, measured on an idle machine first.

Geometry runs as its own track beside these: a fresh audit of every bundled city, the owner's list of
places that look wrong (not yet given), then fixes worst first. Parked geometry tasks stay out.

### Evidence

Run on 2026-11-29 on `origin/main` `b37441ed`, Node 24.14.1, from a scratch copy; the scripts were not
committed. Each run opens the bundled project, takes `defaultScenario('grid5x5', 1)` with
`personsPerResident` set to the demand, starts at 07:00, leaves mode choice on, and steps the engine
with the generated population and trips, as `probeMorning` does. One seed, and no cause was diagnosed.
Freiburg's morning mean delay (60 s) agrees with the recorded 60.26 s.

Mornings at 15% (07:00 to 10:00): no respawns and no failures in Freiburg, Munich, Sindelfingen and
Lübeck. Respawns: Philadelphia 12, London City 50, Boston 155. York: 25 cars found no parking.

Full days at 15% (07:00 to 24:00):

| City | Car trips | Failed | Unfinished | Respawns | Causes of failure |
| --- | --- | --- | --- | --- | --- |
| Freiburg | 3,056 | 4 | 0 | 0 | no parking 3, no route 1 |
| Lübeck | 5,012 | 18 | 0 | 0 | no parking 18 |
| Philadelphia | 9,274 | 10 | 0 | 12 | no parking 10 |
| Munich | 5,150 | 12 | 120 | 198 | gridlocked 11, no parking 1 |
| London City | 3,812 | 186 | 0 | 50 | no parking 155, no route 31 |
| York | 3,636 | 235 | 0 | 1 | no parking 144, no route 66, stranded 25 |

Munich's jam starts after 10:00, so a morning run cannot show it.

Higher demand (07:00 to 10:00):

| City, demand | Car trips completed | Driving or queued at 10:00 | Mean delay | Respawns |
| --- | --- | --- | --- | --- |
| Freiburg 15% | 1,528 | 0 | 60 s | 0 |
| Freiburg 50% | 3,563 | 1,259 | 1,258 s | 1,169 |
| Freiburg 100% | 2,885 | 6,213 | 1,168 s | 3,542 |
| Munich 100% | 4,163 | 9,130 | 1,590 s | 4,309 |
| Lübeck 100% | 3,246 | 10,464 | 1,360 s | 5,812 |

Munich's full-demand delay was already known (`tests/traffic/munich-full-demand.test.ts`); the Freiburg
and Lübeck results and the full days are new.

Modes, full days at 15%: rail carries 1.2% of trips in Freiburg and 0.4% in Munich, walking about 60% in
both. The small map areas explain some of this, since trips to the rest of the city are missing.
Sindelfingen has 2 walking trips among 890.

Zurich and Heathrow mornings, and 90 simulated minutes of Zurich, did not finish within about 9.5
minutes. Up to eleven runs shared the machine, so no timing here is clean.

## Lead proposals, not decided

- **Operations layer.** Lines, timetables, fleets, duties, depots, boarding and disruptions, shared by
  buses, rail and airports. Movement stays separate: buses drive in traffic, trains hold signal blocks,
  aircraft taxi.
- **Rail.** Trains follow a precomputed timetable today and cannot run late, so signals, branching and
  recovery need stateful trains. The level-crossing controller samples today's positions and must change
  with them. Model a train as a set of units from the start; cargo last.
- **Cyclists.** Separate lanes and simple mixed traffic first; they touch the core driving model.
- **Agent editing.** Expose the validated editor commands as MCP tools, let an agent find elements by
  street name, place or OSM id, and return short summaries instead of snapshots.
- **Traveler decisions.** Language models never run inside the step. They answer at fixed decision
  points and the answers go into a log that replays read, or replays stop being reproducible.
- **Arena.** Street design tasks on real places with a budget. Score: the percentage of all people's
  door-to-door travel time saved against the unchanged city, for the same residents and plans, on private
  seeds, with a fixed penalty for failed trips. Going over budget, breaking a rule, adding failed trips
  or making drivers, walkers or riders over 3% worse disqualifies. Scored by a GitHub Actions job on
  data-only submissions, seeds released each season. It does not measure safety, noise or cost. The first
  task family is junction and corridor redesign; street-space reallocation is the flagship once cyclists
  exist.
- **Submissions** carry the edited city and the engine version. The architecture rejects rebuilding saved
  state from an edit log (decision 11), so the log only shows how the design came about.
- **Generated cities and airports** should be written as OSM XML, so that they pass through the importer.
- **Python package.** It runs the TypeScript engine in a local Node process; the simulation is not
  rewritten. Pages is unaffected.
- **Habits that keep a later port cheap.** Typed arrays for moving things; new movement code reads the
  old state and writes the new one; tests name outcomes such as discharge and delay, not only hashes;
  code outside the engine uses only its protocol.
- **Rust trial** (stage 7) before any commitment, on cars, lanes, routes and signals.

## Facts to keep

- **Hashes across engines are untested.** The browser tests use Chromium only, and the engine uses `sin`,
  `cos`, `exp` and `atan2`, which may differ between JavaScript engines. A cross-browser hash test comes
  before any claim that a result can be verified by anyone.
- **Compile also limits scale.** Heathrow (6,718 roads) compiled in 13.1 s into 394 MiB on an older tree;
  the importer stops at 50 km². GitHub Pages cannot set the headers shared-memory threads need.
- **Native speed.** On a bare car-following loop a native thread beat Node by 6% to 15%; threads and the
  GPU gave the gains, from 100,000 vehicles up. A line-by-line port would gain little.
- **Licence.** `src/network/junctions.ts` is adapted from SUMO (`NOTICE`), so a permissively licensed
  reader needs that file resolved and a licence check. The GPL predates the aircraft models.
- **Competition**, searched once on 2026-11-27, so absence is not proof. SUMO is the standard for signal
  control research and MOSS the GPU simulator. CityBench, SimSkill and ChatSUMO-Agent are the nearest to
  an agent design benchmark; none found scores lane-level edits of real streets by simulation before and
  after. Road Mesh and Junctiona are browser simulators on OSM. A/B Street no longer develops its
  simulator.
- **Name.** CityFlow is an existing traffic simulator and CityFlows other mobility products. For
  Citywright, npm, PyPI, `.org` and `.dev` were free on 2026-11-29; `.com` is a plumbing contractor and
  the GitHub username is taken. Trademarks were not checked.

## Open for the owner

- The problems noticed in the simulation, and the places where geometry looks wrong.
- The stage order and the proposals above.
- When to rename. The rename changes the Pages address, labels and documentation together, and saved
  `.cityflows` files must still open.
- A trademark search and domain registration.
