# TASK-396 — Parked Heathrow go-around and stand rules (TASK-366, 367, 369) re-measured on current main

Status: parked 2026-11-29. No variant passed the Heathrow day gate. Base: main `f78d375c`. Parked-task sweep in the
owner's 9-hour run of 2026-11-29; airside merges on gates (cities byte-identical, airports not worse).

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

## Result (2026-11-29)

**Parked.** None of the six individual variants passed the full ladder. `T366`, `T367` and `T369` remain
off when unset or `0`. No default or architecture change.

The port is on `73e5abb5` (`origin/main` at kickoff). TASK-363's sequence, TASK-377's exit margin and the
TASK-382/383 defaults stay on. The TASK-384 checker and its regression test are unchanged.

- TASK-366 (`dcc330e5`): `T366=h` holds ground traffic short at arrival release, `p` does so before commitment,
  `a` holds the next arrival until its predecessor can clear the shared exit, and `s` tries a different exit
  at commitment without increasing the number of runway crossings. The tail-stop counter was already on main.
- TASK-367 (`693a6e3d`): `T367=c` orders an aircraft behind a lander if its runway crossing would keep it in the
  way off at commitment. Its fixture and order counter are included, without the older checker widening.
- TASK-369 (`10fcf248`): `T369=1` selects the nearest free compatible stand of the booked kind after a 300 s
  parked block. The fleet transfers the reservation and updates the board and the approaching tug's assignment.
  The parked commit had no switch. Its event also needs `src/sim/ground-vehicles.ts`. `bench/airside-delay.ts`
  adds the order counters, stand reassignments and parked-blocker breakdown.

**Heathrow 06:00–08:00, seeds 1–3, `--checks`.** Cells are completed / landed / go-arounds. The throughput
and go-around gates apply to the three-seed totals, as on the parked ladders. Safety is checked in every run.
Every peak had zero overlaps, zero real runway conflicts and no gridlock.

| Rule | Seed 1 | Seed 2 | Seed 3 | Total | Peak gate |
| --- | ---: | ---: | ---: | ---: | --- |
| Main | 155 / 66 / 4 | 137 / 62 / 6 | 143 / 66 / 0 | 435 / 194 / 10 | Reference |
| `T366=h` | 155 / 66 / 5 | 141 / 65 / 3 | 143 / 66 / 0 | 439 / 197 / 8 | Pass |
| `T366=p` | 155 / 66 / 5 | 137 / 62 / 6 | 134 / 62 / 3 | 426 / 190 / 14 | Fail |
| `T366=a` | 154 / 65 / 0 | 130 / 57 / 1 | 134 / 59 / 2 | 418 / 181 / 3 | Fail |
| `T366=s` | 155 / 66 / 4 | 137 / 62 / 6 | 143 / 66 / 0 | 435 / 194 / 10 | Pass, no swaps |
| `T367=c` | 153 / 64 / 5 | 137 / 62 / 6 | 143 / 66 / 0 | 433 / 192 / 11 | Fail |
| `T369=1` | 149 / 64 / 5 | 137 / 62 / 6 | 143 / 66 / 0 | 429 / 192 / 11 | Fail |

The release hold trades one extra seed-1 go-around for three fewer on seed 2. Both ground holds (`h`, `p`)
also add a 19 s tail stop for one lander on seed 1. The crossing rule fired once, on seed 1. Reassignment
moved G-OOQV from `st:31169` to 594 after 300 s in seed 1. Stepped-out time fell from 1,785 to 970 s, but
the run lost six completions and two landings and added a go-around. The `p`, `a`, `c` and `T369=1` rules did
not enter the day rung.

**Heathrow full days, `--checks`.** Cells are completed / landed / go-arounds. The main reference is
TASK-382's combined `rs` + TASK-383 run, using `c2-lhr-d2` with the current checker for seed 2.

| Rule | Seed 1 | Seed 2 | Seed 3 | Total | Day gate |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Main | 887 / 451 / 20 | 875 / 444 / 25 | 861 / 435 / 23 | 2,623 / 1,330 / 68 | Reference |
| `T366=h` | 900 / 453 / 18 | 513 / 252 / 7 | 888 / 459 / 8 | 2,301 / 1,164 / 33 | Fail |
| `T366=s` | 514 / 268 / 15 | 890 / 455 / 10 | 879 / 448 / 7 | 2,283 / 1,171 / 32 | Fail |

The release hold improved days 1 and 3. On day 2, completions had stopped at 513 by 18:00 and
152 arrivals remained queued at midnight. Main completed 875. The 27L head was refused for 32,145 s
while waiting for a parked tow (`unstarted:parked-tow`). The checker reported zero overlaps, zero real
runway conflicts, zero tail stops and no gridlock on all three `h` days. That gridlock indicator requires
stopped aircraft on the ground and does not capture the seed-2 queue stall.

Exit swap fired 7 / 11 / 12 times. It improved days 2 and 3 but introduced gridlock around 18:30 on
day 1, with six aircraft still stuck at midnight. The 27L head was refused for 29,640 s by a departure
standing at a runway gate (`exit:departure-still<gate`). All three `s` days had zero overlaps, real
runway conflicts and tail stops. The London City, Zurich and Boston candidate days were not reached.

**Main references.** All three switch-off Heathrow peaks reproduce TASK-393's fresh main result, apart
from wall time and the added order counters, stand reassignments and parked-blocker breakdown. The
Heathrow, London City and Boston no-road airside graphs are unchanged from the combined TASK-382/383
reference. Zurich is the only compiled benchmark input that changed since then. The three Zurich
`--daily 730 --checks` main days were re-run from archived `73e5abb5` source. They match TASK-393 apart
from wall time, at 729 / 364 / 7, 727 / 364 / 7 and 746 / 374 / 8, with no safety events.

**Cities.** SHA-256 matched for the archives, serialized compiled graphs and diagnostics of all eight
bundled non-airport projects. At 0.15 demand (07:00–10:00), Munich matched hash `942848764` with 2,574
completions and Freiburg matched `2977102306` with 1,530. No fixtures or pins changed.

**Verification with the new switches off.** All commands exited 0.

| Command | Final lines |
| --- | --- |
| `npm run check` | 318 files passed, 1 skipped. 2,314 tests passed, 2 skipped. Built in 2.48 s. |
| `npm run test:city` | 77 files passed. 300 tests passed, 1 skipped (1,248.03 s). |
| `npm run test:traffic:light` | 2 files passed. 5 tests passed, 1 expected fail (155.57 s). |
| `npm run test:e2e:light` | 65 passed (4.1 min), port 5393. |
| Bundled airport startup pins | 1 file passed. 4 tests passed (57.63 s). |

Raw runs, SHA-256 comparisons and verification logs are in `D:\cityflows-wt\330-pilot\R\t396`.
