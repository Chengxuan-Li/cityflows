# TASK-453 — Bus lines generated and saved (S3-3)

Status: approved by the owner 2026-11-30, choices as recommended.

## Finding (TASK-421, `docs/findings/2026-11-30-bus-lines/README.md`, `src/transit/lines.ts`)

- 30 lines, seed 1: Heathrow 6; Lübeck, York, Zurich, Boston 4; Philadelphia 3; Freiburg, London City 2; Munich 1;
  **Sindelfingen 0** (five of its six stops are works stops). 198 of 388 stops are on a line. Every leg is a legal bus
  route and none has a U-turn.
- People within 400 m of a line: Philadelphia 92%, York 91, Lübeck 88, Boston 85, Freiburg 81, London City 77, Munich
  65, Zurich 55, Heathrow 40, Sindelfingen 0. The distance is a straight line; by the walk network it is unknown.
- Poor lines: overlap with earlier lines to 70% (Lübeck), 2.32 times the straight line (Philadelphia), 42 and 43% of
  places called both ways (Boston, York), 0.8 km lines (Zurich).
- **Hubs on no line** (question 17): Freiburg ZOB (a bus cannot leave it for another stop on the map), Heathrow
  Central (most ways 6 to 13 km, the limit is 12), Boston Airport station.
- Airport passengers do not count as people; a station's fixed 8% weight is all that pulls a line to a terminal.
- Headways are 10 to 30 min by people in reach, so a three-stop line in a dense core gets 10. No load is known before
  455.
- The input is the in-memory `BusStopReading` with compiled indices; lines carry compiled movements. A plan can hold
  neither.
- Time: 0.1 to 1 s a city, Heathrow 6 s, so not on the main thread unnoticed.

## Goal

"Generate bus lines" fills a city's plan from its saved stops: the same bytes for the same seed, every line drivable
by 452, marked generated, replaced without touching what a person made.

## Scope

In: `src/transit/lines.ts`, `src/transit/generate.ts` (new), the `setTransit` command
(`src/editor/commands/transit.ts`, new, this one command), `ui/panels/transit.tsx` (new: button, seed, line list,
dropped reasons), `host/` for running it in the worker, `bench/bus-lines.ts`, `bench/bundled-cities.ts` and the
archives (phase 2, with 451 P3), `docs/findings/`, tests. Out: `src/sim/`, routing rules, the reader, schema beyond
450, demand, the airside lead's files.

## Phases

1. **From saved stops.** Input from `City.transit` and the compile; seeds as today. *Deliverable:* lines diffed
   against `bench/bus-lines.ts` at the branch point. *Gate:* the same 30 lines, seed 1.
2. **Saved.** `generate(city, seed)` gives a plan patch: paths, turns, windows, vehicle type, start and layover. A
   second call replaces generated elements only. One archive rebuild with 451. *Gate:* round trip; pins moved once;
   state hashes equal with the service off.
3. **Hub floor and terminals.** Each hub gets a line or a reason; an option counts terminal passengers (their number:
   from the flight schedule or a place's figures, not decided, measured first). OSM route relations read where a file
   has them (none of the ten). *Gate:* the table before and after; Freiburg ZOB, Heathrow Central and Boston Airport
   each have a line or a named reason.
4. **Headways by load,** only after 455 P4: a report of boardings and denied riders per departure, no rule changed
   without the owner.

## Tests that fail without it

- `src/transit/generate.test.ts`: "same seed, same plan bytes"; "an authored line survives a second generation";
  "every generated pattern compiles without a warning"; "no usable stops: an empty plan and a reason"; "a hub has a
  line or a reason".
- `tests/city/T453-lines.city.test.ts`: "the ten cities give 30 lines, none in Sindelfingen"; "every leg is a legal
  bus route without a U-turn"; "York, London City and Heathrow stops are on the left kerb of their path".
- `tests/sim/T453-drive.test.ts`: "each Freiburg line is driven once over its path without a detour" (with 452 P2).
- `tests/e2e/T453-lines.spec.ts` (light set): "generate, save, reopen: the same lines".

## Identical

Every city nobody generated lines for: archives, hashes, history. Generating moves no road, stop, place, person or
parking. Phase 2: the ten cities' state hashes with the service off.

## Risks

- **Live edits:** generating during a run replaces running lines; it marks the run stale instead of swapping.
- **Junction groups:** a turn that needs a U-turn inside a group is refused; how many lines lose an end is unknown,
  reported.
- **Left-hand traffic:** the generator was run on three left-hand cities, but legs were checked for legality, not for
  the stop's side.
- **Crossings:** paths over rail crossings are counted; their delay shows in 452 P4.
- **Respawn:** a path through a gateway turn leaves the map; the bus must come back as the same block, never as a
  respawn.
- **Binding paths** outlive an edit that closes a road: the line is off with a warning until 456.
- An authored edit must never be lost: element provenance decides, not the plan's `source`.
- Trains waiting for ever: not touched; tram and train lines are not generated here (454 P5).

## Owner decisions

| Question | Recommended |
|---|---|
| Lines from stops, OSM relations optional (default 3, accepted) | Kept |
| Lines saved in the ten bundled archives | Yes, with the service off until 458 is green |
| 15: where lines end | `turn` on the pattern: loop, same stop, gateway |
| 17: hub floor | Yes, a line or a stated reason; the 12 km limit stays |
| Sindelfingen without a line | Leave it, say so; no exception for works roads |
| Timetables (default 4, accepted) | Synthetic headways; tuned only on 455 P4's numbers |

Parallel with: 452 P1-3, 454, 456 P1-2. Phase 1 after 451 P1; phase 2 with 451 P3.
