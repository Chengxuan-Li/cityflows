# Draft: the 14-hour run and the stages after it

Status: accepted by the owner 2026-11-30 (go, all defaults). The stage order below is the
owner's of 2026-11-30: "move stage 2 back; after stage 1 we should do stage 3, and then generated cities, then the rest;
still synthetic first, validation parked". It replaces the order in `2026-11-29-direction.md`. Items that document calls
lead proposals stay proposals unless asked and answered below. Sizes: S one subagent sitting, M two or three, L a chain.

**Order:** 1 fixes, then transit, then generated cities, then editing and MCP, cyclists, arena and Python, traveler
decisions and day plans, then scale. The ids below keep the old stage numbers (S2 editing, S3 transit, S4 cyclists) to match the
direction document; generated cities are GC.

**Synthetic first, validation parked** (read as): bus lines, timetables, ridership and generated cities use made-up data;
comparing them with observed service, GTFS or ridership waits, as do the HBS 2015, HCM 7, TRL and TRB sources. Internal
checks (the capacity table, gates, invariants) stay on.

## Part 1. The 14-hour run (started 2026-11-30 02:55 EST; tasks may finish past 14 hours, completion first)

Background subagents in this conversation, own worktree and branch each, at most five at once, one heavy traffic run at a time.

**Test policy (owner).** No waiting on GitHub, no polling of PRs or CI, no repeated e2e. A package runs its focused tests and
`npm run check`. The city and traffic tiers run once per fix on the merged tree. `test:e2e:light` runs at most once, at the end, for
drawing or UI changes. The full e2e suite is not run. Merges rest on local gates; CI is read once at a break and fixed if red.

### Stage 1 (hours 0 to about 8)

| Wave | Id | Package | Owns or reads | Needs |
|---|---|---|---|---|
| 0 | 401, 402 | `main` merged in, light recheck, PRs, merge by the agreed rule | branches | none |
| 1 | 431 | Fork and merge geometry: cause, with the 120 m ramp as first case | reads `network/continuity.ts` | none |
| 1 | 432 | Car-park aisles drawn into streets: cause | reads `importers/osm/lot-junctions.ts` | none |
| 1 | 433 | Stop sign at 8.1 s a car; the car stopping past its line | reads `sim/intersection.ts`, `engine.ts` | none |
| 1 | 434 | Roundabout and merge starvation, with the editor's taper ramp measured | `bench/capacity/` (new file); reads `sim/merge.ts` | none |
| 1 | 435 | Munich full-day jam after 10:00: cause only | bench | none |
| 2 | 431, 432 fixes | one branch each, one shared archive rebuild | `network/`, `importers/osm/` | wave 1 |
| 2 | 433, then 434 fix | same file, so in sequence | `sim/intersection.ts`, `merge.ts` | wave 1 |
| 3 | 436 to 439 | gates, screenshots, merges by rule, then the next worst geometry class | | wave 2 |

A fix merges only if it passes the gates agreed on 2026-11-30: Munich 0.15 at most 3% worse, full demand (mean of seeds 1 to
5) at most 2% worse, Freiburg at most 5 s worse, drains, respawns and failures not worse, audit tolerance, capacity table
before and after. Otherwise it is parked with its numbers. No demand, mode or parking change; no global driving parameter is tuned.
A fix that does not pass is parked, with the code kept on its branch.

### Extension into stage 3 (from hour 3, as lanes free up; firmly from hour 8)

These are chosen so that nothing decided by the owner later is undone, and each can merge on identity alone:

| Id | Package | Merges when | Can start |
|---|---|---|---|
| 420 | S3-0, written: the operations schema and architecture text, with examples and open choices. No code | never by itself: the owner reads it first | wave 0 |
| 421 | S3-3a: bus line generator, pure functions from bus stops on a city, with tests and a picture per city. New `src/transit/`; no schema, no sim, not wired | `src` unused by the app, hashes identical | hour 2 |
| 422 | S3-1a: bus stops and bays read by the importer behind a switch, drawn as a debug layer only. Archives unchanged until S3-0 is approved | off by default, archives identical | after 432 (both read the importer) |
| 423 | S3-4a: stateful train prototype in a new module, with its own tests; the old timetable untouched. Compares positions with the timetable while nothing is late, on every rail city | off by default, hashes identical | hour 2 |
| 424 | S3-2a: bus driving and stopping prototype on synthetic streets only (grid, town), behind a switch | off by default, hashes identical | after 433, 434 fixes (same files) |
| 425 | GC-0, written: generated-city requirements and package list. No code | none | any lane |

The schema, the riders, the routing and the app are not touched by the extension. S3-2 and S3-5 proper wait for the owner's yes
on 420. If stage 1 fixes are parked early, the lanes move to 421 to 424 sooner; if they run late, the extension shrinks to 420, 421 and 425.

**Reporting.** A short note and screenshots as each lane lands (trains and lines as pictures, fix before and after), one wave summary each
few hours, a final report. No new work after hour 13; work in flight may finish past 14 hours.

## Part 2. Stages after stage 1

### What the code gives today (read 2026-11-30)

- **Buses.** `VehicleClass` has `bus`, bus lanes are imported, `TripMode` has `bus` and `rail`, 3D bus models exist. Buses do not run as a service.
  Extracts hold bus stops (11 in Sindelfingen to 149 at Heathrow), but **no bus route relation in any of the ten**, so lines are generated first.
- **Rail.** Routes and a periodic timetable are derived (`network/trains.ts`, `trams.ts`). Positions come from the timetable; the crossing controller can
  hold a service at a crossing (`snapshot.rail.trains`), but nothing else makes a train late. `sim/intersection.ts`, `rail-crossings.ts`,
  the scenes and `routing/transit.ts` all read `railTimetable`, so S3-4 must replace it in one place and leave the old one behind a switch.
- **Riders.** Walk, board, capacity and give-up exist for rail and tram (`sim/transit.ts`, `routing/transit.ts`).
- **Generators.** `src/fixtures/town.ts` builds one grid town (18 by 18) as a `City` directly; `grid5x5` is smaller. No streets from OSM XML.
- **Editing.** A validated command layer with undo and live patch (`src/editor`, 13 command files) and a headless runner as a library. No MCP code.

### Stage 3. Transit

| Id | Package | Size | Owns | Parallel with |
|---|---|---|---|---|
| S3-0 | Operations schema and migration: lines, stops, patterns, timetables, fleets, duties, depots, disruptions (lead proposal) | L | `src/schema`, `docs/architecture.md` | gate for the rest |
| S3-1 | Bus stops and bays imported; stop inspector and drawing | M | importer, `render` | S3-4, S3-6 |
| S3-2 | Bus operation: lane vehicles with stops, dwell, timetable, holding; a stop blocks the lane unless a bay is mapped | L | `sim/`, `src/transit/` | S3-4, after S3-0, S3-1 |
| S3-3 | Lines generated from stops, synthetic timetables; OSM relations as an optional input | M | `src/transit/lines.ts` | S3-4 |
| S3-4 | Stateful trains: block signals, delay, recovery, level crossings on real positions; old timetable behind a switch until equal | L | `sim/rail-*`, `network/trains.ts` | S3-2 |
| S3-5 | Riders over buses and rail: routing, boarding, capacity, waiting | M | `routing/transit.ts`, `sim/transit.ts` | after S3-2 or S3-4 |
| S3-6 | Editing lines, timetables and depots in the editor | M | `src/editor`, `ui` | after S3-0 |
| S3-7 | Rail branching, splitting, joining, then cargo | L | `sim/rail-*` | last |
| S3-8 | Day gates on all ten cities: buses, trains, riders, delays | M | `tests/`, bench | after S3-5 |

### Generated cities

| Id | Package | Size | Needs |
|---|---|---|---|
| GC-1 | Street plan generator written as OSM XML (seeded grid, radial, organic) and read by the importer | L | S3-0 not needed |
| GC-2 | Blocks, places, population and jobs; parking from the importer's rules | M | GC-1 |
| GC-3 | Bus and tram lines in generated cities | M | GC-1, S3-3 |
| GC-4 | New-city dialog: options, seed, preview | S | GC-1 |
| GC-5 | Gates: imports without errors, morning drains, same seed same archive, a size ladder | M | GC-2 |
| GC-6 | Generated airports | L | GC-1; order against GC-3 open (question 8) |

GC-1, GC-4 and GC-5's test design run in parallel; GC-2 and GC-3 follow.

### The rest, in this order

1. **Editing and MCP (S2):** S2-1 Node command line, S2-2 finder, S2-3 command facade (parallel), then S2-4 MCP server over stdio with the official SDK, S2-5 live edits in a headless session, S2-6 agent trials.
   S2-1 is useful earlier, for day runs; its small core may be pulled into stage 1 as a bench script only.
2. **Cyclists (S4):** S4-1 schema and import, S4-2 lane graph, S4-3 mixed traffic (core driving model, after the owner's approval), S4-4 demand, S4-5 drawing.
3. **Arena and Python package,** then **traveler decisions and day plans, airport decisions for agents,** then **scale** (Rust trial, threads, GPU, calibration).
4. **OSM export module** beside these; not released before its networks load without hand fixes. The cross-browser hash test belongs before the arena.

### Parallel lanes after stage 1

```
S3-0 ─► S3-1 ─► S3-2 ─┐
     ├► S3-3 ─────────┼─► S3-5 ─► S3-8 ─► S3-7
     ├► S3-4 ─────────┘
     └► S3-6
GC-1 beside S3 (own files) ─► GC-2, GC-3, GC-4 ─► GC-5 ─► GC-6
```

## Part 3. Questions for the owner, each with a default

| # | Question | Default |
|---|---|---|
| 1 | May the run build the extension pieces 421 to 424 behind switches, off and identical, before S3-0 is approved? | Yes; they add no schema |
| 2 | Is the shared operations layer (S3-0) approved as the basis? | The run writes it (420); code waits for your yes |
| 3 | Bus lines | Generated from stops; OSM relations optional later |
| 4 | Timetables | Synthetic headways by line and time of day; GTFS parked |
| 5 | Bus stops | Block the lane unless a bay is mapped |
| 6 | Trains | Old timetable behind a switch until equal everywhere |
| 7 | "Validation parked" read as above: observed data, GTFS and the gated sources wait, internal gates stay | Yes |
| 8 | Generated airports: in the generated-cities stage, or after editing? | After GC-5, before editing |
| 9 | MCP server: official SDK as one dependency | Yes, when S2 comes |
| 10 | Rename to Citywright | After generated cities |
