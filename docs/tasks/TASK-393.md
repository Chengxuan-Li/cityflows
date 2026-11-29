# TASK-393 — Parked Heathrow stand rules (TASK-380, TASK-376) re-measured on current main

Status: parked 2026-11-29. No variant passed the Heathrow peak gate; both switches remain off by default.
Base: main `e2f11551`. Parked-task sweep in the owner's 9-hour
run of 2026-11-29; airside merges on gates (cities byte-identical, airports not worse).

## Finding

- **TASK-380** (branch `task/380-stand-pairing`, `e6efd8ef`, `T380` off): two-way stand pairing that covers tows, with a
  fallback. It cut stepped-out waits from 1,790 to 0 s, but Heathrow peaks went 689 → 687 (`p`) and 683 (`pn`). Its
  report says seed 1 was limited by two A380 tows blocking the 27L way off.
- **TASK-382** (merged, `rs` default) since fixed A380 tows waiting in the 27L way off: peaks 689 → 724, days
  2,567 → 2,623.
- **TASK-376** (branch `task/376-stand-access`, `b00f03e3`, `T376` off): way-in allocation `a` / helicopter hold `ah`,
  peaks 678 / 683; the blocked pair moved to a tow, which TASK-380 then covered.

The reason both were parked may be gone on main.

## Goal

Bring TASK-380's rules (and TASK-376's if TASK-380 needs them) onto current main behind their switches, and measure
the owner's ladder against main: Heathrow peaks (seeds 1–3, `--from 6 --to 8`), then Heathrow days (seeds 1–3) only if
peaks are not worse, plus London City, Zurich and Boston days not worse. If a variant passes, make it the default and
merge it like TASK-382 (switch kept to turn it off). If none passes, report the tables and park again.

## Scope

`src/sim/aircraft.ts`, `src/sim/flight-operations.ts`, tests, `docs/architecture.md` if a default changes. Out of
scope: city traffic, schema, gate floors.

## Gates

- Cities byte-identical (compiled graphs and state pins unchanged).
- Airports not worse than main: completed and landings up or equal, go-arounds not worse, zero overlaps and real runway
  conflicts, no new gridlock.
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`.

## Result (2026-11-29)

**Parked.** No variant passed even on the sum of the three Heathrow peaks. Neither switch becomes a default and
the architecture is unchanged. The port (`6f4d6ce4`) cherry-picks the rules from `b00f03e3` and `e6efd8ef` onto
`2707d15b` (current main at kickoff, only task and plan docs above `e2f11551`), keeping TASK-382's tow rules and
TASK-383's vacating rule on. Both switches remain off when unset or set to `0`.

- `T376=a` first looks for an arrival stand whose way in is clear of parked aircraft. `T376=h` adds a planned-route
  check for helicopter descent and hover-taxi and includes parked helicopters in route costs. `ah` combines them.
- `T380=p` checks two-way stand pairing for arrivals and tows. `pn` limits the checks between aircraft already bound
  for stands to the final 500 m. Both retain the original stand choice as fallback if no compatible stand passes.
- The only extra source file outside the listed simulation modules and tests is `bench/airside-delay.ts`, which
  exposes TASK-376's stepped-out diagnostic alongside the existing tow log.

**Heathrow 06:00–08:00, seeds 1–3, `--checks`.** Each cell gives completed / landings / go-arounds. Every run had
zero overlaps, zero real runway conflicts and no gridlock.

| Rules | Seed 1 | Seed 2 | Seed 3 | Total | Stepped-out seconds |
| --- | ---: | ---: | ---: | ---: | ---: |
| Current main | 155 / 66 / 4 | 137 / 62 / 6 | 143 / 66 / 0 | 435 / 194 / 10 | 1,785 |
| `T380=p` | 152 / 65 / 6 | 137 / 62 / 6 | 143 / 66 / 0 | 432 / 193 / 12 | 0 |
| `T380=pn` | 147 / 63 / 9 | 137 / 62 / 6 | 143 / 66 / 0 | 427 / 191 / 15 | 1,205 |
| `T376=a` | 149 / 64 / 5 | 137 / 62 / 6 | 143 / 66 / 0 | 429 / 192 / 11 | 5 |
| `T376=ah` | 149 / 64 / 5 | 137 / 62 / 6 | 137 / 62 / 3 | 423 / 188 / 14 | 5 |
| `T380=p` + `T376=h` | 152 / 65 / 6 | 137 / 62 / 6 | 137 / 62 / 3 | 426 / 189 / 15 | 0 |
| `T380=pn` + `T376=h` | 146 / 62 / 9 | 137 / 62 / 6 | 137 / 62 / 3 | 420 / 186 / 18 | 5 |
| `T376=h` | 155 / 66 / 4 | 137 / 62 / 6 | 137 / 62 / 3 | 429 / 190 / 13 | 1,745 |

`p` removed all stepped-out waits but still lost three completions and one landing in seed 1. None of
its six seed-1 go-around causes named a tow, compared with one of four on main. The helicopter hold regressed
seed 3 identically with or without the stand rules. No candidate entered the Heathrow, London City, Zurich or
Boston day rungs.

**Main references.** Fresh Heathrow peaks matched `R/t382/merge/c-p1..3` apart from wall time. The switch-off
replays matched fresh main in all three seeds apart from wall time and the added `stepOuts` diagnostic.
`R/t383/m-*` is the older reference without the combined TASK-382 and TASK-383 defaults. The four project
archives changed since the combined reference, but Zurich was the only one whose compiled airside inputs changed
in the no-roads benchmark. Heathrow, London City and Boston had identical compiled airside inputs.

Zurich main days were refreshed at `--daily 730 --checks`. All three matched the historical output apart from
wall time and renumbered edge IDs in the tow log.

| Zurich main | Completed | Landings | Go-arounds | Overlaps | Real runway conflicts | Gridlock |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Seed 1 | 729 | 364 | 7 | 0 | 0 | None |
| Seed 2 | 727 | 364 | 7 | 0 | 0 | None |
| Seed 3 | 746 | 374 | 8 | 0 | 0 | None |

**Cities.** All eight bundled non-airport projects and their serialized compiled graphs and diagnostics matched
main. In the 07:00–10:00 showcase runs at 0.15 demand, Munich held state hash `942848764` (2,574 completed) and
Freiburg held `2977102306` (1,530 completed). No fixtures, city code or pins changed.

**Verification with both switches off.** The focused tests cover clear-way requests and their fallback,
two-way pairing for arrivals and tows, and the helicopter hold toggle.

| Command | Final lines |
| --- | --- |
| `npm run check` | 314 files passed, 1 skipped; 2,290 tests passed, 2 skipped; built in 1.57 s |
| `npm run test:city` | 77 files passed; 300 tests passed, 1 skipped (2,226.75 s) |
| `npm run test:traffic:light` | 2 files passed; 5 passed, 1 expected fail (238.06 s) |
| `npm run test:e2e:light` | 64 passed (4.4 min), port 5393 |
| Bundled airport startup pins | 1 file passed; 4 tests passed (63.27 s) |

Raw bench JSON, identity logs and tier logs are in `D:\cityflows-wt\330-pilot\R\t393`.
