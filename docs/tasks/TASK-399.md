# TASK-399 — Helicopters: duplicate pads, separation from each other, sequencing with runway traffic

Status: Phase 1 merged 2026-11-30 (575ad124). Phase 2 count (no behaviour change) started 2026-11-30.
Owner said "Yes, start it". Owner: Codex (gpt-6.2-sol, high). Airside; each phase merges on the gates.

## Finding (lead, 2026-11-29, from the code and archives; no run)

- **Where they fly.** Only Heathrow (one pad, `hl:34862`, 6 scheduled movements a day) and Zurich (12 mapped pads, 20 a
  day) have helicopters. London City and Boston have no pads.
- **Duplicate pad.** Zurich's `hl:24530` (way 735443253, 176 m²) and `hl:24531` (way 766771259, 44 m²) are two outlines
  of "Helipad REGA", their centres 16 cm apart. The importer makes a pad of each, and two helicopters can be given both.
- **Separation between helicopters.** A pad takes one helicopter, but `heliClear` skips every other helicopter
  (`src/sim/aircraft.ts`), and approaches and departures are not spaced. Zurich's H1 to H10 lie in a line about 28 m
  apart, 28 to 29 m beside H01/H19 and parallel to it, so paths to one pad run along the others.
- **Runway traffic.** A helicopter's flight has no runway and no crossings (`runway: -1`, `crossings: []`), so it is not
  sequenced with approaches and departures. Heathrow's pad is 288 m from 09R/27L and paths run parallel to the flow;
  Zurich's REGA pad is 171 m from the line of 14/32 and 182 m from 10/28.

## Phase 1: duplicate pads and separation between helicopters

- One pad per place: an importer rule that merges helipads whose outlines overlap into one (keep the larger outline, the
  centre of which is the pad). No OSM edit, no per-id curation. Rebuild the archives it changes; only their `helipads`
  entries may differ.
- A helicopter does not start, or come below its hover point, while another helicopter's body or low path is in its
  footprint, and successive helicopters on one approach or departure line are spaced. Give the spacing and its source
  (for example ICAO Doc 4444, Annex 14 Volume II, CAP 493); mark it as an assumption where no source gives a number.
- No two helicopters may wait for each other for ever: a test for it.

## Phase 2: sequencing with runway traffic

First report, without behaviour changes, how often a helicopter below 300 m is within a stated distance of an approach
or departure on a runway whose line it crosses or runs beside, at Heathrow and Zurich (light runs). Then one rule: such
a helicopter waits (on its pad, or holds before its final) for a gap in the runway's bookings, or is booked as a
movement of its own, whichever the evidence supports. Fixed-wing traffic keeps its priority; a helicopter's added wait
is reported. The rule has a switch. At most one variant if the first fails.

## Scope

`src/importers/osm/airport.ts`, `src/sim/aircraft.ts`, `src/sim/aircraft-motion.ts`, `src/sim/flight-operations.ts`,
`bench/airside-delay.ts`, tests, archive rebuilds and re-pins, `docs/architecture.md`. Out of scope: city traffic,
schema, gate floors, approach paths against buildings, landing on H01/H19 with a hover-taxi to the pad (report whether
it would be the better model; do not build it), helicopter counts and types.

## Gates (per phase)

- Cities byte-identical; London City and Boston airside identical (no pads).
- Heathrow peaks seeds 1 to 3, then Heathrow days seeds 1 to 3 and Zurich days seeds 1 to 3 (`--daily 730`), all with
  `--checks`: completed and landings up or equal, go-arounds not worse, zero overlaps and real runway conflicts, no new
  gridlock or stalled queue. Every scheduled helicopter that main completes is still completed; a helicopter's mean and
  worst wait are reported.
- Zero helicopter-to-helicopter body overlaps, by a check added to `bench/airside-delay.ts` (report main's count too).
- A test per rule that fails without it.
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`, bundled airport startup pins.

Report after Phase 1 before starting Phase 2.

## Result — Phase 1 (2026-11-30)

**Pass.** All Phase 1 gates passed.

Implementation commit: `91565e40471f28fdd20cba7be1d00b5e4488010b` on `task/399-helicopters`.
The comparison base is the lead's post-TASK-398 `b9a4d396` with parked options unset.
Phase 2 was not started.

**Rules.** Merge connected groups of outlines with positive paving overlap, keep the largest
outline and its existing centre, and preserve the other airport entries and allocated IDs.
Edge contact and multipolygon holes do not count as overlap. In Zurich the 176 m² outline
`hl:24530` (OSM 735443253) remains and `hl:24531` (OSM 766771259) goes. The archive
has 11 rather than 12 pads. The opened project otherwise matches byte for byte after removing
the duplicate, and only the manifest's `city.json` hash changed. No OSM changes.

A helicopter cannot enter another helicopter's active corridor or low body sweep. An approach
whose low final is blocked waits off-map without reserving the route the blocker needs to
depart. A departure with a parked helicopter in its usual sweep can climb straight through
20 m in its parked heading before turning or moving forward, if that vertical footprint is clear.
A hover transfer blocked by a parked body or active sweep is refused at request time. Carry-ins
try the next free pad if the first one is blocked.

The 20 m low boundary is the existing TASK-358 model assumption. The 61 m corridor distance
rounds up the 200 ft in [FAA JO 7110.65 §3-11-5](https://www.faa.gov/air_traffic/publications/atpubs/atc_html/chap3_section_11.html)
for simultaneous operation points and nonconflicting courses. Applying that distance to the
whole remaining path is a simulator assumption, not the local rule at either airport.
Using H01/H19 as a shared final and transferring separately would be a better model for
Zurich's west stands. The [historical Skyguide Zurich helicopter chart](https://www.sensetrails.com/map_packages/trails/fix/2014%2011%2013/FULL/LS_ADINFO_0000_LSZH_APPHEL.pdf)
distinguishes the FATO from the stands and limits simultaneous operation there. This is not an
argument for routing the separate REGA pad through H01/H19. No transfers to or from H01/H19,
runway sequencing, or changes to road traffic or helicopter counts and types were built.

**Benchmark.** All measured cases used:

```sh
node --experimental-strip-types --import ./bench/register.ts bench/airside-delay.ts fixtures/projects/<id>.cityflows.json SEED OUT.json --checks
```

Heathrow peaks add `--from 6 --to 8` (with the default one-hour drain), and Zurich days add
`--daily 730`. The new helicopter check reports pair-samples every second at any altitude
with a less-than-5 m vertical gap (a simulator body-height assumption). It uses the same
plan-view body rectangles as the unchanged general low overlap check. Arrival wait is
pre-admission plus sequencing plus hover hold. Departure wait is the request-to-off-block
time, excluding mandatory turnaround and flight time.

The seeds are compared individually. Score is completed / landed / go-arounds. Wait is mean /
worst seconds among completed helicopter movements. Helicopter overlap counts are separate
from the existing overall low-overlap check.

| Case | Main score | Phase 1 score | Helicopters completed, main → Phase 1 | Main wait | Phase 1 wait | Helicopter overlaps, main → Phase 1 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Heathrow peak 1 | 155 / 66 / 4 | 155 / 66 / 4 | 1 → 1 | 0 / 0 | 0 / 0 | 0 → 0 |
| Heathrow peak 2 | 137 / 62 / 6 | 137 / 62 / 6 | 0 → 0 | — | — | 0 → 0 |
| Heathrow peak 3 | 143 / 66 / 0 | 143 / 66 / 0 | 2 → 2 | 0 / 0 | 0 / 0 | 0 → 0 |
| Heathrow day 1 | 887 / 451 / 20 | 887 / 451 / 20 | 6 → 6 | 47.5 / 285 | 47.5 / 285 | 0 → 0 |
| Heathrow day 2 | 875 / 444 / 25 | 875 / 444 / 25 | 6 → 6 | 0 / 0 | 0 / 0 | 0 → 0 |
| Heathrow day 3 | 861 / 435 / 23 | 861 / 435 / 23 | 6 → 6 | 0 / 0 | 0 / 0 | 0 → 0 |
| Zurich day 1 | 729 / 364 / 7 | 729 / 364 / 7 | 20 → 20 | 0 / 0 | 36.8 / 470 | 0 → 0 |
| Zurich day 2 | 727 / 364 / 7 | 727 / 364 / 7 | 20 → 20 | 0 / 0 | 38 / 405 | 0 → 0 |
| Zurich day 3 | 746 / 374 / 8 | 746 / 374 / 8 | 20 → 20 | 0 / 0 | 48.8 / 565 | 0 → 0 |

The Heathrow peaks match the complete normalized TASK-398 benchmark. The three original peaks
passed before the first day was started, and a replay of all three on the implementation commit
confirmed the same outcomes with the exact departure timer (zero waits). The initial timer counted
one sample in seed 3 on the very tick the aircraft went off-block. Heathrow days use the combined
TASK-382/383 references identified in TASK-396. Their normalized reports match, and their hourly
progress, end queues (98 / 98 / 95), and helicopter completions match. Main's archived
Heathrow schedules and flight profile duration bound each helicopter's active interval, and no
two intervals overlap. Zurich is the only changed benchmark input. Its three main days were rerun
on the original 12-pad archive with the new checker and reproduce TASK-396 after normalization.
The candidate retained every scheduled helicopter movement main completed. No run had an overall
low overlap, a real runway conflict, gridlock, or a new stalled queue.

**Identity.** All eight non-airport archives, serialized compiled graphs, and diagnostics match
TASK-398. The Freiburg and Munich morning runs at showcase demand also match (Freiburg
state `984432786`, 1,528 completed, and Munich state `942848764`, 2,574 completed). Heathrow,
London City and Boston no-road graphs are byte-identical. Checked no-pad day replays on seed 1
matched the full normalized main outputs for London City (150 / 75 / 0) and Boston (992 / 497 / 17).
Those replays, like Heathrow, used unchanged benchmark inputs rather than a fresh main run.

Normalization removes wall time, added diagnostics absent from older reports, and the redistribution
of helicopter wait from readiness to clearance. It does not exclude timed movement outcomes.

**Verification.** Full logs and benchmark JSON are in `D:/cityflows-wt/330-pilot/R/t399/`.

| Command | Final lines |
| --- | --- |
| Heathrow peaks and days, Zurich days, and no-pad days using the benchmark command above | All exit 0. The peak and full-day comparisons returned Pass for all nine candidate ladder runs. All three fresh Zurich main days and both no-pad replays matched their archived references. |
| `node --experimental-strip-types --import ./bench/register.ts bench/bundled-cities.ts zurich-airport` | `fixtures/projects/zurich-airport.cityflows.json: 14.24 MB`. Exit 0. |
| `node --experimental-strip-types --import ./bench/register.ts "$results/archive-identity.mjs"` | Zurich 12 → 11, only `hl:24531` removed, archive SHA-256 `c1fe48190fb1ba7b5625604b8c6d5274d15ef22e736a3211855d22c770d2511f`. Heathrow, London City and Boston archives and no-road airside graphs identical. |
| `./node_modules/.bin/vitest.cmd run --project unit tests/importers/airport.test.ts tests/sim/aircraft-helipads.test.ts tests/sim/flight-operations.test.ts` | 3 files passed, 42 tests passed (16.94 s). The initial red run and the review red run each failed four regressions as intended. |
| `npm run check` | 319 files and 2,330 tests passed, 1 file and 2 tests skipped (542.08 s). Build completed in 1.27 s, with the existing size and dynamic-import warnings. |
| `./node_modules/.bin/vitest.cmd run --project traffic tests/traffic/bundled-airport-load.test.ts` | 1 file and 4 tests passed (73.04 s). Only Zurich's graph and archive pins changed, not startup states or boards. |
| `node --experimental-strip-types --import ./bench/register.ts "$results/city-identity.mjs"` and reference comparison | Eight archive/graph/diagnostics triplets and two morning state hashes match. |
| `npm run test:city` | 77 files passed. 300 tests passed and 1 skipped (1,133.18 s). |
| `npm run test:traffic:light` | 2 files passed. 5 tests passed and 1 expected fail (the existing Munich T29 case), 380.69 s. |
| `npm run test:e2e:light -- --output "$results/e2e-output"` (port 5393) | 66 passed (4.9 min). |

The initial benchmark launcher failed before starting Node because Windows PowerShell would not
flatten nested arguments. The corrected runs passed. The initial day-3 waiter also expected a
status file before completion and was replaced. The first full city run had 2 failures,
298 passes and 1 skip. Both failures were topology assertions in `large-airports.city.test.ts` and
`zurich-airport.city.test.ts` expecting 12 pads. The targeted tests passed on the original base
(2 files, 4 tests, 8.69 s) and on Phase 1 after the 11-pad re-pins (2 files, 4 tests, 5.05 s).
No unexpected test failure remained. The checkpoint-only full traffic, full Playwright and performance suites were not run. No changes were
pushed or merged.
