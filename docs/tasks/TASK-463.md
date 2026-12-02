# TASK-463 — Bus stops and lines in generated cities (GC-3, buses)

Status: approved by the owner 2026-12-01 (second version, after an independent review), recommended values as written. Size S. Needs 461 phase 3
(streets) for phase 1 and 462 phase 2 (people) for phase 2. Trams are a later contract (below).

## Finding (read at `f3f65573`, cited lines checked at `6bc7c51e`)

- **Bus stops need no new reader.** `importBusStops` runs with `ImportOptions.busStops` (`importers/osm/index.ts:570`), off in
  the app's import. A stop is a `highway=bus_stop` node (or platform, or stop position).
- **A stop is used only if** it lies within 15 m of the kerb of the driving side (`bus-stops.ts:27`), on a road of at least 8 m
  with 12 m clear after its start and 2 m before the stop line (`:251`), buses allowed, not in or 12 m after a junction group
  (`:459`). Same name within 150 m, or facing within 60 m, is one stop place (`:41-43`).
- **Lines: `generate(city, seed, options)`** (`src/transit/generate.ts:86`) writes lines and headways into the plan; the worker
  already runs it. It covers people within 400 m (`lines.ts:46`) with at least 3 stops and 700 m a line.
- **The limit is one line per four stop places, 2 to 8** (`lines.ts:526`). `BusLineOptions.maxLines` exists (`lines.ts:26`) and
  `generateBusLines` takes `input.options` (`:525`), but `generate` passes none (`generate.ts:102`). A 5.8 km² city with stops
  every 400 m on its arterials has some 40 stop places, so 8 lines; whether that reaches the people is not measured.
- **Headways** are 10, 15 or 20 min at the peak by people in reach (`lines.ts:299`). Cost: 0.1 to 1 s a city, Heathrow 6 s with
  103 stops (TASK-453).
- **The bus service is off in the app.** The worker runs buses only with `busService` (`host/protocol.ts:54`), which no UI
  code sets. "Buses on" when generating therefore means: the plan's lines are generated; whether buses run follows the app's
  default, off.
- **Rail lines live in the plan** since 454 phase 5 (PR 66): the ten archives carry them. A generated tram would be a line of
  the plan too; that is the later contract.

## Goal

A generated city can have bus stops on its arterials and generated bus lines over them, made by the parts the ten cities use.

## Scope

In: `src/citygen/transit.ts` (stops in the XML), the call of `generate` after `importGenerated` (461) where 464 and 465 make a
city (`src/transit` reads the importer, so `importGenerated` cannot call it), tests,
`bench/gc-probe.ts`, `docs/architecture.md` 13. Out: `importers/`, `sim/`, `routing/`, `src/transit/` (no new option),
ridership, depots, timetables, trams and trains.

## Phases

1. **Bus stops.** Pairs on both sides every 300 to 500 m, far from junctions and bends, named after the cross street.
   *Gate:* every generated stop read, none refused, in both driving sides, 10 seeds.
2. **Lines.** `generate` on the imported city, seeded from the city seed, as it is. *Gate:* same plan bytes twice; no U-turn in a
   group; an empty result gives its reason; headways listed. *Table:* per size, stop places, lines and the share of people
   within 400 m of a served stop (Munich 65%, Philadelphia 92%). The coverage bar is set by the owner after this table.

## Tests that fail without it

- `src/citygen/transit.test.ts` (unit, no import): "stops on both sides, not at a junction"; "same seed, same stops".
- `tests/importers/T463-stops.city.test.ts`: "every generated stop is read, left- and right-hand"; "none unused".
- `tests/transit/T463-lines.city.test.ts`: "same seed, same plan bytes"; "no usable stop: a reason, no line".

## Identical

The ten cities' lines; `generate` and `lines.ts` untouched.

## Risks

- **Eight lines may not reach enough people** in the largest size. If the table shows it, the owner chooses between accepting
  it and passing `BusLineInput.options` through `generate` (a change to `src/transit`, its own merge).
- **Stops block the lane** (TASK-425 default): arterials with one lane a side queue behind buses; lines run on two-lane arterials.

## Owner decisions

| Question | Recommended | Why |
|---|---|---|
| Transit when generating | Bus plan on; the service follows the app default (off) | 453 is merged and measured; the service switch is not the generator's |
| Coverage bar | Set after phase 2's table; 70% proposed | Munich has 65%, Philadelphia 92%; the reach of 8 lines is not measured |
| Lines over 8 | Not in this contract | `maxLines` exists but is not reachable through `generate` |
| Bus on one-lane arterials | No stops on them | A stop blocks the lane |
| Headways | `generate`'s, unchanged | Synthetic, TASK-453 |
| Trams | A later contract, after 465 | Needs a crossing study beside signals and the stateful mover |

Not known: the share of people the 8 lines reach; how many stops the reader refuses on generated streets; `generate`'s time at
5.8 km².

**Later contract (trams), for reference only:** double track on a reserved strip beside one arterial, edge to edge (a service
starts only at a track end on the bounds, `network/rail.ts:79`), stops at 400 m, level crossings at side streets; left-hand
cities tag `railway:preferred_direction` (`trains.ts:77`); judged on the stateful mover, as TASK-454.

Parallel with: 464, 465 phase 1. Not on the critical path.

## Changes from the first draft

- Only phases 1 and 2 (buses); the tram spine and its plan line are a later contract. Size M to S.
- "Buses on" defined: the plan is generated; the service follows the app's default, off.
- `GenerateOptions.maxLines` dropped: `BusLineOptions.maxLines` exists (`lines.ts:26`); `src/transit` is not touched.
- The 70% coverage bar is the owner's, set after measurement.
- 454 phase 5 is merged (PR 66): rail lines are in the plan.
- Tests that import renamed `*.city.test.ts`.
