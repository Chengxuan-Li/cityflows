# TASK-393 — Parked Heathrow stand rules (TASK-380, TASK-376) re-measured on current main

Status: running 2026-11-29 (Codex, gpt-6.2-sol high). Base: main `e2f11551`. Parked-task sweep in the owner's 9-hour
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
