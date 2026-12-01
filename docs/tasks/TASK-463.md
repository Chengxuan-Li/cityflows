# TASK-463 — Bus and tram lines in generated cities (GC-3)

Status: draft contract 2026-12-01, waits for the owner. Size M: bus S, tram M. Needs 461 phase 2, 462 phase 2
(people), 453 (merged), 454 phase 5 (tram lines in the plan; on `task/454-rail-lines`, not merged at `f3f65573`).

## Finding (read from code at `f3f65573`)

- **Bus stops need no new reader.** `importBusStops` runs only with `ImportOptions.busStops`, off by default and off
  in the app's import (`index.ts:570`, `ui/import/wizard.tsx`). A stop is a `highway=bus_stop` node (or platform, or
  stop position).
- **A stop is used only if** it lies within 15 m of the kerb of the right side (`bus-stops.ts:27`), on a road of at
  least 8 m with 12 m clear after its start and 2 m before the stop line, buses allowed, on the main network, not in a
  junction group and not within 12 m after one (`bus-stops.ts:459`). Left-hand streets: the kerb side follows the
  city. Same name within 150 m, or facing within 60 m, is one stop place (`bus-stops.ts:41-43`).
- **The generator is `generate(city, seed, options)`** (`src/transit/generate.ts:86`): lines, headways by hour and the
  turn, saved by `setTransit`. The worker already runs it (`host/worker.ts:74`). It takes people within 400 m
  (`lines.ts:46`), stations as hubs (`lines.ts:1172`), at least 3 stops and 700 m (`lines.ts:47-49`).
- **It stops at 8 lines** (`lines.ts:526`, places over 4, at least 2, at most 8), plus hub lines. `GenerateOptions`
  has no `maxLines`. A 4 km² city with stops every 400 m on four arterials has 40 stop places, so 8 lines, as in the
  ten cities, or 2 to 8 in the smallest; whether that covers it is not measured.
- **Headway by people in reach:** 10, 15 or 20 min in the peak (`lines.ts:299`). No timetable is needed.
- **Cost:** 0.1 to 1 s a city, Heathrow 6 s with 103 stops (TASK-453). Grows with hubs times stop places.
- **Trams and trains need track that reaches the edge of the map twice.** A service starts only at a track end lying
  on the bounds within 0.1 m (`network/rail.ts:79`) and runs to another such end or a buffer stop
  (`network/trains.ts:331`). Two tracks are the left or right one of a pair by geometry, right-hand only
  (`trains.ts:77`), so a left-hand city must tag `railway:preferred_direction`. A tram uses its own track of a pair
  always; a train may run wrong up to 15% of its way (`trains.ts:399`).
- **Platforms** join tracks within 5 m (`rail.ts:262`); tram stops are `railway=tram_stop` nodes on the track
  (`tram-stops.ts:56`). Crossings are nodes shared by track and road, tagged `tram_level_crossing` or `level_crossing`
  (`rail.ts:111`). Whether a tram lies in the road is inferred by share of length (`rail.ts` `assignTramForms`) or
  tagged `embedded`.
- **Trams and cars:** cars do not block street trams away from crossings (TASK-454, risks), and a crossing next to a
  signalised junction is the T75 files' case. How a car queue stands on a tram crossing 10 m from a signal in a
  generated street is not known.
- **Services are off by default:** `SimParams.trains` is `timetable` (`sim/params.ts:40`), the bus service a load
  option. With trams on the timetable, a generated tram is a drawing that ignores cars.

## Goal

A generated city can have bus stops and lines over its arterials, and, where the density supports it, a tram spine
from edge to edge, made by the parts the ten cities use.

## Scope

In: `src/citygen/transit.ts` (stops, spine, platforms, crossings in the XML), `GenerateOptions.maxLines`
(`src/transit/generate.ts`, passed through to `BusLineInput`), tests, `bench/gc-probe.ts`, `docs/architecture.md`.
Out: `importers/`, `sim/`, `routing/`, `src/transit/lines.ts` but the pass-through, ridership, depots, real
timetables, trains other than trams.

## Phases

1. **Bus stops.** Pairs on both sides every 300 to 500 m, far from junctions and bends, named after the cross street.
   *Gate:* every stop used, none refused, in both driving sides, 10 seeds. (Streets only; no people.)
2. **Lines.** `generate` on the imported city, seed from the city seed; `maxLines` by stop places, limited. *Gate:*
   same bytes twice; people within 400 m of a line at least 70% (Munich has 65, Philadelphia 92); no U-turn in a
   group; an empty result gives a reason. Headways listed. *Table* per size.
3. **Tram spine.** Double track on a reserved strip beside one arterial, edge to edge, stops at 400 m, level crossings
   at side streets; only in cities with over 120 people a hectare. *Gate:* `railTimetable` gives a service each way
   with a call at every stop; the stateful mover (`trains: 'stateful'`) runs two hours with no overlap and no shared
   block; cars cross and nobody waits over 1,800 s.
4. **With 454 phase 5:** the tram line in the plan as a generated line, as the cities. *Gate:* plan and table equal.

## Tests that fail without it

- `src/citygen/transit.test.ts`: "stops are on both sides and not at a junction"; "same seed, same stops".
- `tests/importers/T463-stops.test.ts`: "every generated stop is read, left and right"; "no stop is unused".
- `tests/transit/T463-lines.test.ts`: "same seed, same plan bytes"; "70% of people within reach"; "more than 8 lines
  only where asked"; "no usable stop: a reason, no line".
- `tests/importers/T463-tram.test.ts`: "the spine gives one route each way and calls at every stop"; "a left-hand city
  keeps left"; "a level crossing joins road and track".
- `tests/sim/T463-tram.test.ts`: "trams and cars for two hours: no overlap, no car over 1,800 s at a crossing".

## Identical

The ten cities' 30 lines and `generate` with the old limit. No rail, sim or importer file.

## Risks

- **More lines than eight** is a change of `generate`'s reach; each call is for one city, so the ten do not move.
- **Trams on the timetable** do not brake for cars; the test runs on the stateful mover. Off in the app until 455 P1,
  as TASK-454 says.
- **Level crossings beside signals** can hold a junction. If they do, the spine goes on its own street without cars.
- Bus stops in the lane block it (default 5); arterials with one lane a side will queue behind buses. Two lanes are
  the minimum for a line.

## Owner decisions

| Question | Recommended | Why |
|---|---|---|
| Transit on or off when generating | On, buses only; tram a box to tick | 453 is merged and measured; the tram is not |
| Order | Bus first, tram as a second merge | The tram needs 454 P5 and a crossing study |
| Lines over 8 | `maxLines` = stop places over 5, at most 20 | 8 is a limit made for 2 to 20 km² maps of 100 stops |
| Tram street | Reserved strip beside the arterial, not in the lane | Cars do not block street trams today |
| Bus on one-lane arterials | No line on them | Stops block the lane |
| Headways | `generate`'s, unchanged | Synthetic, TASK-453 |

Not known: how many lines a city needs to reach 70%; the share of stops the reader refuses on generated streets; how
long `generate` takes at 2,000 roads (6 s at Heathrow's 103 stops); what a tram crossing does to a signal 10 m away.

Parallel with: 464, 465 phase 1. Not on the critical path.
