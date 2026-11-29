# TASK-396 — Parked Heathrow go-around and stand rules (TASK-366, 367, 369) re-measured on current main

Status: running 2026-11-29 (Codex, gpt-6.2-sol high). Base: main `f78d375c`. Parked-task sweep in the owner's 9-hour
run of 2026-11-29; airside merges on gates (cities byte-identical, airports not worse).

## Finding

Three Heathrow rules were parked against an older main (peaks 676–689). Main has since gained TASK-377 (tail on
runway), TASK-382 `rs` (A380 tows out of the 27L way off) and TASK-383 `T383=1`. TASK-393 measured current main's
Heathrow peaks at 435 completed / 194 landings / 10 go-arounds over seeds 1–3 (06:00–08:00).
- **TASK-366** (`task/366-commit-goarounds`, `e78c618b`, `T366=h/p/a/s` off): holds at release or landing commitment;
  cut go-arounds but lost landings.
- **TASK-367** (`task/367-admission-order`, `587a9aa0`, `T367=c` off): ground aircraft ordered behind arrivals whose way
  off holds their crossing; lost about a landing per crossing gap. Its branch also widens a checker test
  (TASK-384 has since landed that widening on main: do not bring it twice).
- **TASK-369** (`task/369-stand-reassign`, `10fcf248`, Codex): an A380 blocked from its stand takes another; lost
  peaks through a helicopter wait at stand 412.

## Goal

Bring each rule onto current main behind its switch and measure the owner's ladder against main: Heathrow peaks
(seeds 1–3), Heathrow days (seeds 1–3) only for a variant whose peaks are not worse, then London City, Zurich and
Boston days not worse. A variant that passes becomes the default (switch kept to turn it off). Otherwise park with the
tables.

## Scope

`src/sim/aircraft.ts`, `src/sim/flight-operations.ts`, tests, `docs/architecture.md` if a default changes. Out of
scope: city traffic, schema, gate floors, `tests/sim/aircraft-checks.ts` widening (already on main).

## Gates

- Cities byte-identical (compiled graphs and state pins unchanged).
- Airports not worse than main: completed and landings up or equal, go-arounds not worse, zero overlaps and real runway
  conflicts, no new gridlock.
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`.
