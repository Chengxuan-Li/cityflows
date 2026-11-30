# TASK-399 — Helicopters: duplicate pads, separation from each other, sequencing with runway traffic

Status: Phase 1 merged 2026-11-30 (575ad124). Phase 2 count recorded 2026-11-30; owner "Yes, build it"
(2026-11-30), rule passed on the task branch (default on, not merged).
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

## Phase 2 rule (owner, 2026-11-30: "Yes, build it")

One switch, `T399X=1` (off while built): the timed crossing gap of the count's recommendation.

- Where a helicopter's path crosses a fixed-wing arrival or departure line below 300 m for the helicopter and the
  estimated passage heights are within 300 m, the helicopter is delayed if its expected crossing is within 30 s either
  side of a fixed-wing passage (accepted arrivals, granted or rolling departures). It is checked before the helicopter
  starts (off-map arrival, or on its pad) and again on an arrival at a hold point upstream of the first crossing, clear
  of every crossed line.
- The helicopter takes no runway slot, sets no `runwayOccupant`, and no fixed-wing aircraft waits for it or is admitted
  later because of it.
- The hold has a stated end: report the worst wait, and a test shows a helicopter is not starved when gaps exist.
- At most one variant if it fails: predicted simultaneous proximity (300 m horizontal and vertical) along the two local
  segments in place of the point and the 30 s.

Gate: the ladder of "Gates", plus close passes (the count's 300 m / 300 m events, by the count's script) at Zurich below
6 over seeds 1 to 3, every scheduled helicopter completed, and Heathrow identical (its paths cross no line). Measured on
Zurich days first, then the rest. If all gates pass, turn it on by default (`T399X=0` off), re-run what that changes, and
record the tiers; the lead merges. A live run of the events is the evidence, not the offline replay.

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

## Result - Phase 2 count

**Count only.** No change to a simulator, a benchmark, the schedules, or either project archive.
The approval decision on sequencing remains with the lead.

### What was counted

The benchmark used the Phase 1 commands and order: Heathrow peaks (06:00–08:00,
plus the usual drain), Zurich days at `--daily 730`, then Heathrow days for more
helicopter movements, all on seeds 1–3 with `--checks`. A local preload read the
fleet at the benchmark's existing 1 Hz sample. It recorded air legs, runway claims,
accepted arrival windows and helicopter requests, separately from the normal JSON.

An encounter is one uninterrupted series of one-second samples for the same
helicopter and fixed-wing aircraft at a given threshold. Helicopter departures
and arrivals count while active below 300 m, including vertical flight and
approach hover. Parked helicopters do not count. Fixed-wing aircraft can be
airborne or physically on a runway, including rollout, ground crossings and
go-arounds. The geometry screen is finite simulated routes that cross, pass
within 1 km, or run nearly parallel (within 15° of either direction) within 3 NM.
That last band includes Heathrow's north strip without treating it as a close
pair. Heights and distances use the simulator's local datum. Closing is the
signed change in plan-view distance in m/s, positive when the pair is closing.

The 3 NM reference is a terminal radar minimum in
[FAA JO 7110.65 §5-5-4](https://www.faa.gov/air_traffic/publications/atpubs/atc_html/chap5_section_5.html).
The 2 NM reference is conditional departure/arrival spacing with distance
increasing to 3 NM, not a blanket minimum.
[FAA JO 7110.65 §5-8-4](https://www.faa.gov/air_traffic/publications/atpubs/atc_html/chap5_section_8.html#5-8-4)
The 760 m band (about 2,500 ft) borrows a parallel-runway wake criterion, not a
pairwise clearance. [CAP 493 §1 Ch. 3 §§9E, 9F and 9H](https://www.caa.co.uk/publication/download/20755#page=79)
The horizontal 1,000 m and 300 m bands and the helicopter altitude cut are model
assumptions. The vertical 300 m cut rounds the 1,000 ft IFR reference (304.8 m).
[FAA JO 7110.65 §4-5-1](https://www.faa.gov/air_traffic/publications/atpubs/atc_html/chap4_section_5.html#4-5-1)

Visual separation is a normal tool for helicopter traffic in a control zone
when the visibility, clearance and procedure permit it. It is not a blanket
exception for IFR/SVFR traffic or for wake. CityFlows models neither a controller's
nor a pilot's visual acquisition, and the bands above do not count real-world
separation infringements. [FAA visual separation §7-2-1](https://www.faa.gov/air_traffic/publications/atpubs/atc_html/chap7_section_2.html),
[CAP 493 §1 Ch. 2 §8C and §1 Ch. 3 §9B](https://www.caa.co.uk/publication/download/20755#page=58),
[Heathrow CTR review, CAP 1864 pp. 228–230](https://skybrary.aero/sites/default/files/bookshelf/32493.pdf#page=229)

### Geometry

The profiles are finite. The geometry uses the compiled thresholds and actual
rollout exits, line-ups and climb-outs selected in the runs. For an unflown
end/role the detailed table marks a nominal final to the far end of the strip or
departure profiles from the extreme valid line-up options as fallback, not as
observed traffic. Displacements, flare, rotation and climb come from the sim's
motion profiles. Vertical curvature is meshed at no more than 10 m in flare and
rotation. Helicopter heights use the two nominal type profiles. A departure
that uses Phase 1's straight climb to 20 m adds 5 m on the sloped part compared
with the nominal 15 m profile. Observed encounters use the actual heights.

The tables below summarize the principal pairs. The full `geometry-compact.csv`
has every qualifying pad × helicopter heading and role × fixed-wing end and
role, including the points and both heights for each nearest pass or crossing,
and the full and below-300 m minima. `geometry.csv` expands the type and line-up
variants. All coordinates are local metres, x east and y south. The 3D
minimum between two paths need not be at the same point as the plan-view
minimum, and is not a simultaneous encounter.

Heathrow `hl:34862` crosses neither strip. Courses are within 0.03° of
parallel or reciprocal. The two minima in each cell are for the south
and north strips, respectively. The measured heading pair was 27L for
helicopter arrivals and 27R for departures.

| Heathrow heading | Arrival beside 09R/27L / 09L/27R (plan/3D m) | Departure beside 09R/27L / 09L/27R (plan/3D m) |
| ---------------- | -------------------------------------------: | ---------------------------------------------: |
| 09R (89.696°)    |                  288.0/288.2 · 1700.4/1705.1 |                    288.0/288.0 · 1705.2/1705.2 |
| 09L (89.671°)    |                  288.3/288.4 · 1704.7/1705.2 |                    283.7/287.2 · 1704.7/1704.7 |
| 27L (269.696°)   |                  288.0/288.0 · 1705.2/1705.2 |                    288.0/288.2 · 1700.4/1705.1 |
| 27R (269.671°)   |                  283.7/287.2 · 1704.7/1704.7 |                    288.3/288.4 · 1704.7/1705.2 |

At Zurich, the same north ray is used by H19 arrivals (197.655° travel bearing)
and H01 departures (17.655°), and the south ray by H01 arrivals and H19
departures. Only H19 was flown in these runs. A and D mark the fixed-wing role.
For each of the three flown Zurich end/role combinations, the cells give
`(heli x, heli y) heli height/fixed height, minimum plan/3D` in metres. The
north path of pads H1–H10 crosses 16D, 28D and 14A at approximately 42.6°, 78.3°
and 60.3° to the H19 arrival, respectively. For the opposite travel direction
the angles are supplementary. The 14A intersections on those pads have the
helicopter well above the 300 m sample cut. The south ray of H1–H10 does not
cross those flown lines.

| Zurich pad      | North ray vs 16D               | North ray vs 28D                 | North ray vs 14A            | South ray, closest flown line (plan/3D m) |
| --------------- | ------------------------------ | -------------------------------- | --------------------------- | ----------------------------------------- |
| H1 (hl:24520)   | (-404, 748) 198–213/0–90, 0/93 | (-306, 439) 288–310/0–108, 0/170 | (34, -630) 600–647/0, 0/572 | 16D 447/447                               |
| H2 (hl:24521)   | (-404, 748) 191–205/0–90, 0/86 | (-306, 439) 281–302/0–108, 0/163 | (35, -630) 592–638/0, 0/564 | 16D 428/428                               |
| H3 (hl:24522)   | (-404, 749) 183–196/0–90, 0/80 | (-306, 439) 273–293/0–108, 0/156 | (35, -630) 585–630/0, 0/557 | 16D 409/409                               |
| H4 (hl:24523)   | (-404, 749) 175–188/0–90, 0/73 | (-306, 439) 265–285/0–108, 0/148 | (35, -630) 577–622/0, 0/549 | 16D 390/390                               |
| H5 (hl:24524)   | (-404, 749) 167–179/0–90, 0/66 | (-305, 439) 257–277/0–108, 0/141 | (35, -630) 569–613/0, 0/542 | 16D 371/371                               |
| H6 (hl:24525)   | (-404, 749) 159–171/0–90, 0/59 | (-305, 439) 249–268/0–108, 0/134 | (35, -629) 561–605/0, 0/534 | 16D 352/352                               |
| H7 (hl:24526)   | (-404, 749) 152–162/0–90, 0/53 | (-305, 439) 242–260/0–108, 0/127 | (35, -629) 553–596/0, 0/527 | 16D 333/333                               |
| H8 (hl:24527)   | (-404, 749) 144–154/0–90, 0/46 | (-305, 439) 234–251/0–108, 0/119 | (35, -629) 545–588/0, 0/520 | 16D 314/314                               |
| H9 (hl:24528)   | (-404, 750) 136–145/0–90, 0/39 | (-305, 440) 226–243/0–108, 0/112 | (35, -629) 538–579/0, 0/512 | 16D 295/295                               |
| H10 (hl:24529)  | (-403, 750) 128–137/0–90, 0/32 | (-305, 440) 218–235/0–108, 0/104 | (35, -629) 530–571/0, 0/505 | 16D 276/276                               |
| REGA (hl:24530) | —                              | (1235, 418) 0/0, 214/214         | (1316, 162) 90/0, 819/824   | 16D 0/257                                 |

REGA was not used in the runs. Its south ray meets the alternate 28A at
(1179, 595), 67–71/14 m and 78.3°, and the alternate 32A at (1175, 606),
70–74/50 m and 119.6°. Their geometric minima are 0/50 and 0/19 m.
It instead passes 75 m horizontally from the flown 28D profiles, which
begin beyond the crossing. The south ray crosses the flown 16D farther
out at (507, 2705), 682–735/157–414 m and 42.6°, above the helicopter altitude
cut. This is why the finite profiles matter more here than extending every
runway axis to infinity. The H01/H19 FATO remains the more faithful model for
the west stands, with transfer treated separately as in the Phase 1 note.
This audit did not model that transfer or use the FATO as a substitute for
REGA.

### Encounters

Each cell is the number of events with any vertical gap / with <300 m vertical
gap / with ≥300 m vertical gap. The vertical subsets may split an uninterrupted
horizontal event and therefore need not sum to the first count. The last two
numbers are pair-seconds and the longest event for the <300 m horizontal and
vertical cut.

| Run    | Helis |     3 NM |    2 NM | 1,000 m | 760 m | 300 m | 300 m pair-s / max |
| ------ | ----: | -------: | ------: | ------: | ----: | ----: | -----------------: |
| lhr-p1 |     1 |    3/3/0 |   3/3/0 |   1/1/0 | 1/1/0 | 1/1/0 |                5/5 |
| lhr-p2 |     0 |    0/0/0 |   0/0/0 |   0/0/0 | 0/0/0 | 0/0/0 |                0/0 |
| lhr-p3 |     2 |    9/9/1 |   8/8/0 |   3/3/0 | 2/2/0 | 2/2/0 |               15/9 |
| zrh-d1 |    20 | 46/45/13 | 42/42/8 | 11/11/0 | 5/5/0 | 2/2/0 |              19/12 |
| zrh-d2 |    20 | 47/44/13 | 43/40/8 |   9/9/0 | 6/6/0 | 1/1/0 |              11/11 |
| zrh-d3 |    20 | 43/40/11 | 38/37/5 | 10/10/0 | 7/7/0 | 3/3/0 |              24/11 |
| lhr-d1 |     6 |  17/17/1 | 15/15/0 |   5/5/0 | 4/4/0 | 4/4/0 |              20/10 |
| lhr-d2 |     6 |  14/14/1 | 12/12/0 |   6/6/0 | 6/6/0 | 4/4/0 |               10/4 |
| lhr-d3 |     6 |  15/15/1 | 13/13/0 |   6/6/0 | 5/5/0 | 3/3/0 |              28/14 |

Closest by simultaneous 3D centre distance. A negative closure indicates
opening. Event seconds use the tight horizontal and vertical cut.

| Run    | Time     | Pad      | Helicopter                       | Fixed wing                   |       H / V / 3D (m) | H closure (m/s) | Event s |
| ------ | -------- | -------- | -------------------------------- | ---------------------------- | -------------------: | --------------: | ------: |
| lhr-p1 | 07:56:02 | hl:34862 | A139 G-VMKV helicopter-approach  | B77W G-GWAL landing-roll 27L | 288.7 / 75.0 / 298.3 |            -0.0 |       5 |
| lhr-p2 | —        | —        | —                                | —                            |                    — |               — |       — |
| lhr-p3 | 07:32:24 | hl:34862 | A139 G-OSDY helicopter-climb     | B789 G-KCSJ landing-roll 27L | 288.4 / 24.5 / 289.5 |            +1.0 |       6 |
| zrh-d1 | 16:56:40 | hl:24520 | EC45 HB-AHBU helicopter-approach | PC24 HB-ZTAL climb 16        | 49.7 / 114.7 / 125.0 |           -14.3 |      12 |
| zrh-d2 | 11:52:40 | hl:24520 | EC45 HB-UEPO helicopter-approach | BCS3 HB-NEGS rotation 16     | 48.7 / 212.0 / 217.5 |            +2.7 |      11 |
| zrh-d3 | 10:30:04 | hl:24521 | A139 HB-XDIN helicopter-approach | BCS3 HB-YXAI rotation 16     | 51.4 / 183.7 / 190.8 |           -25.2 |      11 |
| lhr-d1 | 17:47:46 | hl:34862 | EC45 G-MVTU helicopter-climb     | A20N G-GYPC landing-roll 27L | 288.7 / 16.9 / 289.2 |            +3.8 |       5 |
| lhr-d2 | 16:19:03 | hl:34862 | A139 G-TGJU vertical-climb       | B77W G-YLDY landing-roll 27L |  298.4 / 0.0 / 298.4 |            -9.4 |       1 |
| lhr-d3 | 07:32:17 | hl:34862 | A139 G-QYFA vertical-climb       | A20N G-FHJF landing-roll 27L | 288.5 / 12.0 / 288.7 |            +3.6 |       4 |

The plan-only minima, when they occurred at a different instant, were 288.7 m (lhr-p1, 07:56:01, 81.0 m vertical), 35.4 m (zrh-d1, 16:56:39, 129.0 m vertical), 26.2 m (zrh-d3, 10:30:03, 193.7 m vertical), 279.2 m (lhr-d1, 08:21:33, 116.0 m vertical), 288.1 m (lhr-d2, 15:58:15, 243.0 m vertical).

All six tight Zurich events involve a helicopter arrival and a fixed-wing
departure. Four were on 16 and two on 28. Zurich's three closest 3D pairs were
on 16. The pair and event CSVs give every observation, phase change, runway,
time, closing state, height gap and duration.

**Crossing order (zrh-d).** Within ±180 s of a common point below 300 m for the helicopter, 53 paired passages had a fixed-wing track that actually reached the point. The helicopter went later in 26 cases (18 airborne fixed-wing leaders). It was at or below the airborne leader's passage height in 0 cases. There were 0 Heavy/Super leaders. Passage times interpolate adjacent pose samples. Wake transport and persistence were not modeled.

At Zurich those matches were all on departure courses 16 or 28, none on an arrival. The shortest lag behind an airborne departure was 2.2 s, with the helicopter 108 m above the fixed-wing passage height. No literal Heathrow crossing was sampled, which does not measure wake drifting off a parallel runway.

### Booking cost

This is a counterfactual replay of existing claims and accepted windows, not
a new reservation. For each request, shift the helicopter's desired slot to
the time its profile would reach the nearest part of a runway's line while
below 300 m. Use a nominal 30 s window centred there for any line within 760 m,
with the current runway booking's 20 s forward buffer. Count the common book
gap across all affected resources. Zurich's 10/28 and 16/34 intersection
resource is included when either strip is tested. The wide case covers the
whole below-300 m portion within 760 m of the runway line, and the cross-only
case uses the 30 s window only for literal crossings of the centreline or its
extension. The window sizes are estimates and neither case verifies visual
or wake separation.

`Fit now` refers to the requested time (dispatch for arrivals, ready/request
for departures). Added waits instead start at the observed Phase 1 start, so
they do not double count a Phase 1 hold. Wait summaries use recorded future
bookings to find the first fit. A row marked proxy replays the same 60 Zurich
requests at a pad the scheduler never used, with no other schedule change.
`Slot owner` counts requests whose immediate local slot intersects at least
one recorded fixed-wing holder or booking. Per-request gaps and their times
are in `gaps.json` and the nine `*-gaps.csv` files.

| Pad / subset     | Requests | Local fit now | Local added mean/max s | At least one slot owner | Wide mean/max s | Cross-only mean/max s |
| ---------------- | -------: | ------------: | ---------------------: | ----------------------: | --------------: | --------------------: |
| hl:34862 peak    |        3 |           0/3 |              471.3/683 |                       3 |     2391.7/4429 |                 0.0/0 |
| hl:34862 day     |       18 |          0/18 |              412.1/937 |                      18 |     2485.1/7308 |                 0.0/0 |
| hl:24520         |       42 |         12/42 |             361.1/3981 |                      30 |      379.5/3965 |            119.0/1741 |
| hl:24521         |       16 |          4/16 |             399.2/2769 |                      12 |      391.7/2753 |            225.3/1877 |
| hl:24522         |        2 |           2/2 |                  0.0/0 |                       0 |           0.0/0 |                 0.0/0 |
| hl:24523 (proxy) |       60 |         18/60 |             357.8/3979 |                      42 |      370.1/3965 |            253.0/3979 |
| hl:24524 (proxy) |       60 |         18/60 |             357.1/3977 |                      42 |      371.5/3965 |            252.3/3977 |
| hl:24525 (proxy) |       60 |         18/60 |             356.6/3976 |                      42 |      373.9/3965 |            251.8/3976 |
| hl:24526 (proxy) |       60 |         18/60 |             355.9/3974 |                      42 |      396.6/3965 |            251.1/3974 |
| hl:24527 (proxy) |       60 |         18/60 |             355.5/3973 |                      42 |      396.6/3965 |            250.8/3973 |
| hl:24528 (proxy) |       60 |         12/60 |             522.2/3972 |                      48 |      531.1/3965 |            250.1/3972 |
| hl:24529 (proxy) |       60 |         12/60 |             523.0/3970 |                      48 |      532.0/3965 |            249.6/3970 |
| hl:24530 (proxy) |       60 |          5/60 |             766.9/4341 |                      55 |     1211.2/7172 |            354.8/3418 |

**Heathrow peaks.** 1/3 local attempts were visibly blocked in the book at request time, versus 3/3 in the realized calendar. 3/3 would have intersected a recorded slot owner if forced, touching 3 distinct flight IDs across the three runs. Local waits from the wanted time were 471.3 s mean, 683 s worst.

**Zurich days.** 13/60 local attempts were visibly blocked in the book at request time, versus 42/60 in the realized calendar. 42/60 would have intersected a recorded slot owner if forced, touching 61 distinct flight IDs across the three runs. Local waits from the wanted time were 355.4 s mean, 3,981 s worst.

**Heathrow days.** 9/18 local attempts were visibly blocked in the book at request time, versus 18/18 in the realized calendar. 18/18 would have intersected a recorded slot owner if forced, touching 32 distinct flight IDs across the three runs. Local waits from the wanted time were 382.7 s mean, 937 s worst.

A fitting gap takes no recorded fixed-wing slot if the helicopter waits for it.
Giving the helicopter a guaranteed slot at the wanted time instead would have
touched the owners listed above. This is contention, not a measured count
of flights lost. In particular Heathrow is saturated during the day, so
adding an unconditional booking would consume usable fixed-wing capacity.
For Zurich's cross-only case all 23 later conflicts were invisible in the
book at the helicopter's request. For an arrival the low crossing can be
minutes after dispatch. A check at dispatch cannot promise the later gap.

### Recommendation for the lead

Try one off-by-default switch, `T399X=1`, for a **timed crossing gap**, not a
runway booking for the helicopter. Apply it only where the finite paths
intersect below 300 m for the helicopter and the estimated passage heights
are within 300 m of each other. Delay the helicopter if its expected
crossing is within 30 s either side of a fixed-wing passage. Fixed-wing
aircraft keep their existing bookings and grants. At Heathrow the flown
routes run beside each other, so the switch would not affect its 3 peak
or 11 day tight events.

In `src/sim/aircraft.ts`, use the existing helicopter departure commit in
`helicopterStep` and a hold in `stepAir` upstream of the first affected
crossing on arrival. Recheck as the helicopter approaches the crossing.
Use the accepted arrival's passage profile and the granted departure's
line-up and estimated roll time (`departRollS`) or active departure
profile. Do not claim `runwayOccupant`, block future fixed-wing admissions
or let the helicopter take a runway slot. A 30 s passage buffer is a model
assumption.

With the measured fixed-wing passage times frozen, the offline replay
reduced Zurich's tight events from 6 to 1. It delayed
8/60 requests. Across all requests,
the added wait was 6.1 s mean, 96 s worst. The cross-only strip-window
replay suppressed all six at the cost of 143.3 s mean, 1,877 s worst.
The point replay preserves fixed-wing scores by construction and is the
better first candidate. Zero fixed-wing slot cost is expected in a real
implementation, but exact scores, the residual event and helicopter waits
must be checked in a running simulation. The remaining case was the seed 3
arrival to H1 versus an A20N rolling on 28. It had 267 m horizontal and 231 m
vertical spacing at the closest plan sample, but the helicopter was at 310 m
at the exact crossing point. A held helicopter can still
change a pad's availability or an apron footprint.

If the switched rule misses a close crossing or creates avoidable waits,
try one variant. Use predicted simultaneous 300 m horizontal and vertical
proximity along the two local trajectory segments, instead of the fixed
±30 s at the single point. Apply the altitude cut to the compared poses, not
to the height at the exact point. Keep the crossed-path scope and fixed-wing
priority.

### Verification and limits

All nine checked benchmark reports match the Phase 1 JSONs after removing
only the root wall-clock duration. There is no bench diff. The independent
raw samples, all tables, the measurement code and reproduction commands
are in `D:/cityflows-wt/330-pilot/R/t399/p2/` (start with `audit.md`).
The archived Phase 1 runs stay read-only.

No controlled live run of either proposed rule was made. No alternate-wind
schedule, REGA or H4–H10 traffic, real visual manoeuvre, wake plume, building
or terrain clearance, hold feasibility, helicopter body-to-body clearance
aloft, sub-second simultaneous nadir, or new ground/road behavior was
measured. The unused pads have geometry and replays only. The reference
bands should not be read as local operating minima.

## Result — Phase 2 rule (2026-11-30)

**Pass.** Default on. `T399X=0` restores Phase 1 behavior. All opt-in gates
passed before enabling the default, and all gates were replayed on the final
source. No work was pushed or merged.

Opt-in implementation `273aa9bbf3a08dbf88b922cfce99e074c3c87254`,
source written at 07:26:33.895 UTC. Final tested implementation
`787966e1fe543a6f23d77e59093f1e621bcb27f3`, committed at 12:20:55 UTC,
with `aircraft.ts` source written at 12:20:47.888 UTC. Main comparison uses
the Phase 1 benchmark JSONs and the Phase 2 count traces.

**Rule.** [src/sim/aircraft.ts](../../src/sim/aircraft.ts) checks literal intersections
of the helicopter path and the actual finite fixed-wing approach or departure profile.
It checks for a helicopter crossing below 300 m, less than 300 m vertical difference,
and at most 30 s between the two predicted passages. An arrival waits off-map and a
departure waits on its pad if that test blocks its start. An arrival checks again
upstream of the first affected crossing, clear of the affected lines, aiming for
300 m lateral clearance. It stays at that point only while current forecasts show
a conflict. A newly accepted or granted movement after the check is not predicted.

The inputs are accepted arrival bookings, granted line-ups and their estimated
`departRollS`, active take-off profiles, and recent fixed-wing passages. A missed
approach contributes only the part of its accepted final actually flown. A crossing
hold books no runway slot or intersection, never sets `runwayOccupant`, and is not
read by fixed-wing admission, landing or take-off. The Phase 1 pad-footprint rules
still apply. No schedule, aircraft counts or types, OSM, archives, dependencies,
bench source, or road rules changed. No variant was needed.

**Ladder.** Score is completed / landed / go-arounds. Single figures in the last
three columns apply to both builds. Every checked run had zero body overlaps,
zero helicopter–helicopter overlaps, zero real runway conflicts, and no new
gridlock or stalled queue. Heathrow, London City and Boston reports matched
main after removing only wall time. The nine measured default-on Zurich and
Heathrow traces also matched their opt-in counterparts byte for byte.

| Case | Main score | Rule score | Helicopters completed | End queue | Peak/end stalled ≥5 min |
| --- | ---: | ---: | ---: | ---: | ---: |
| Zurich day 1 | 729 / 364 / 7 | 729 / 364 / 7 | 20 | 0 | 1 / 0 |
| Zurich day 2 | 727 / 364 / 7 | 727 / 364 / 7 | 20 | 0 | 3 / 0 |
| Zurich day 3 | 746 / 374 / 8 | 746 / 374 / 8 | 20 | 0 | 1 / 0 |
| Heathrow peak 1 | 155 / 66 / 4 | 155 / 66 / 4 | 1 | 62 | 9 / 0 |
| Heathrow peak 2 | 137 / 62 / 6 | 137 / 62 / 6 | 0 | 53 | 4 / 0 |
| Heathrow peak 3 | 143 / 66 / 0 | 143 / 66 / 0 | 2 | 36 | 7 / 1 |
| Heathrow day 1 | 887 / 451 / 20 | 887 / 451 / 20 | 6 | 98 | 9 / 0 |
| Heathrow day 2 | 875 / 444 / 25 | 875 / 444 / 25 | 6 | 98 | 7 / 1 |
| Heathrow day 3 | 861 / 435 / 23 | 861 / 435 / 23 | 6 | 95 | 6 / 0 |
| London City day 1 | 150 / 75 / 0 | 150 / 75 / 0 | 0 | 0 | 0 / 0 |
| Boston day 1 | 992 / 497 / 17 | 992 / 497 / 17 | 0 | 0 | 3 / 0 |

**Waits.** Values are mean / worst seconds, main → rule where different. Total wait
uses the benchmark definition and excludes mandatory turnaround and flight time.
Ready-to-start is scheduled dispatch to start for arrivals (including Phase 1
pad or corridor waits), and ready request to lift-off for departures. It uses the
live profile's start and the instrumented requests. En-route waits use the
count's one-second pose samples. The rule itself held seven Zurich arrivals en route
(3 / 2 / 2 per seed). The precise waits from 0.1 s simulation steps, averaged over
all arrivals, were 10.07 / 7.59 / 6.82 s, with worst waits of 57.2 / 48.6 / 36.7 s.
No dispatch or lift-off was directly held by this rule in the Zurich runs.
A longer earlier wait can move between movements when an arrival lands later.
Heathrow's routes do not cross, so no Heathrow movement had a crossing hold.

| Case | Total wait | Ready to start (all) | Arrival dispatch wait | Departure ready wait | En route (arrivals) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Zurich day 1 | 36.8 / 470.0 → 43.3 / 498.0 | 36.8 / 469.7 → 38.1 / 497.5 | 47.0 / 469.7 → 49.8 / 497.5 | 26.5 / 250.0 | 0.0 / 0.0 → 10.1 / 57.0 |
| Zurich day 2 | 38.0 / 405.0 → 41.8 / 405.0 | 37.9 / 405.0 | 32.9 / 328.5 | 43.0 / 405.0 | 0.0 / 0.0 → 7.6 / 49.0 |
| Zurich day 3 | 48.8 / 565.0 → 52.0 / 565.0 | 48.8 / 565.0 → 48.5 / 565.0 | 0.0 / 0.0 | 97.5 / 565.0 → 97.0 / 565.0 | 0.0 / 0.0 → 6.9 / 37.0 |
| Heathrow peak 1 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | — | 0.0 / 0.0 |
| Heathrow peak 2 | — | — | — | — | — |
| Heathrow peak 3 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 |
| Heathrow day 1 | 47.5 / 285.0 | 47.5 / 285.0 | 0.0 / 0.0 | 95.0 / 285.0 | 0.0 / 0.0 |
| Heathrow day 2 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 |
| Heathrow day 3 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 |

**Closest passes.** Tight events use the count's under-300 m horizontal and
vertical cut, with the helicopter below 300 m, as observed live at 1 Hz.
The closest sample in each run is selected by simultaneous 3D centre distance,
even if no tight event remains. Only Zurich seed 3 still has a tight event.
A139 HB-KVDE and A20N HB-JDRC on 28 were close from 14:25:05 to 14:25:08.
The helicopter is at 310 m at the exact path crossing. Its lower pose nearer
the pad can meet the count's tight-proximity cut without meeting the new rule's
point-crossing altitude cut. The rule does not model wake, visual manoeuvres,
terrain or building clearance, an H01/H19 transfer, or guaranteed clearance of
future traffic. The west-stand FATO and transfer interpretation from Phase 1
remains the more faithful model and was not built.

| Zurich case | Build | Tight events / pair-s | Time | Helicopter | Fixed-wing aircraft | H / V / 3D, m |
| --- | --- | ---: | --- | --- | --- | ---: |
| Zurich day 1 | Main | 2 / 19 | 16:56:40 | EC45 HB-AHBU (hl:24520) | PC24 HB-ZTAL climb 16 | 49.7 / 114.7 / 125.0 |
| Zurich day 1 | Rule | 0 / 0 | 08:23:35 | A139 HB-OYFS (hl:24520) | A20N HB-UGPD taxi 10/28 | 408.6 / 183.0 / 447.7 |
| Zurich day 2 | Main | 1 / 11 | 11:52:40 | EC45 HB-UEPO (hl:24520) | BCS3 HB-NEGS rotation 16 | 48.7 / 212.0 / 217.5 |
| Zurich day 2 | Rule | 0 / 0 | 17:39:21 | EC45 HB-WEDA (hl:24521) | E190 HB-ANOI climb 16 | 389.0 / 4.2 / 389.1 |
| Zurich day 3 | Main | 3 / 24 | 10:30:04 | A139 HB-XDIN (hl:24521) | BCS3 HB-YXAI rotation 16 | 51.4 / 183.7 / 190.8 |
| Zurich day 3 | Rule | 1 / 4 | 14:25:07 | A139 HB-KVDE (hl:24520) | A20N HB-JDRC takeoff-roll 28 | 267.3 / 231.0 / 353.3 |

**Priority and liveness.** Zurich had 408, 409 and 419 tracked fixed-wing
aircraft respectively. All fixed-wing movement rows, one-second tracks and
runway-booking timelines match main. The scheduled Zurich helicopters all
finished (20 per seed). Focused tests exercise a pad wait for an accepted
arrival, a wait for a granted departure before it rolls, and an arrival hold
when a fixed-wing arrival is accepted later. They verify that the helicopter
takes a gap and completes, the fixed-wing track is unchanged, a parallel route
does not wait, and the actual crossing after release is more than 30 s behind
the fixed-wing passage when it waits. No fixed-wing aircraft lost priority.

**Verification.** Full commands, exit statuses, JSON and live trace files are in
`D:/cityflows-wt/330-pilot/R/t399/p2r/` (start with `ladder-gated.log`,
`tiers-gated.log` and `replay-final.log`). In the commands below, `$results` is that
directory. The checked airside runs use:

```sh
node --experimental-strip-types --import ./bench/register.ts bench/airside-delay.ts fixtures/projects/<id>.cityflows.json SEED OUT.json --checks
```

The Zurich and Heathrow runs also add the count observer
`--import file:///D:/cityflows-wt/330-pilot/R/t399/p2r/preload.mjs` before the
bench file. It samples live poses and bookings, not an offline replay.

| Gate or command | Final-source output |
| --- | --- |
| Zurich day seeds 1–3, `zurich-airport`, with `--daily 730` | All exit 0. Scores 729 / 364 / 7, 727 / 364 / 7, 746 / 374 / 8. Close events 0, 0, 1. |
| Heathrow peak seeds 1–3, `heathrow`, with `--from 6 --to 8` | All exit 0. Full normalized reports match main. |
| Heathrow day seeds 1–3, `heathrow` | All exit 0. Full normalized reports match main. |
| London City and Boston day seed 1, `london-city-airport`, `boston-logan` | Both exit 0. Full normalized reports match main. |
| `python -X utf8 "$results/validate-ladder.py" final-` | `Ladder PASS. Zurich tight events: 1`. |
| Zurich day seeds 1–3 with `T399X=0` and `--daily 730`, then `python -X utf8 "$results/validate-ladder.py" off- off` | All exit 0. Normalized JSON and complete count traces match main (excluding the observer's added wait counter). `Ladder PASS. Zurich tight events: 6`. |
| `./node_modules/.bin/vitest.cmd run --project unit tests/sim/aircraft-helicopter-crossings.test.ts tests/sim/aircraft-helipads.test.ts tests/sim/flight-operations.test.ts` | `Test Files  3 passed (3)` · `Tests  29 passed (29)` · `Duration  3.89s (tests 64%, import 19%, transform 17%)`. Exit 0. |
| `npm run check` | `Test Files  320 passed \| 1 skipped (321)` · `Tests  2333 passed \| 2 skipped (2335)` · `Duration  778.50s (tests 88%, import 11%, transform 1%)` · `✓ built in 1.65s`. Exit 0. |
| `npm run test:city` | `Test Files  77 passed (77)` · `Tests  300 passed \| 1 skipped (301)` · `Duration  1615.96s (tests 99%, import 1%)`. Exit 0. |
| `npm run test:traffic:light` | `Test Files  2 passed (2)` · `Tests  5 passed \| 1 expected fail (6)` · `Duration  427.58s (tests 100%)`. Exit 0. |
| `npm run test:e2e:light -- --output "$results/final-e2e-output"` with `CITYFLOWS_TEST_PORT=5393` | `66 passed (5.7m)`. Exit 0. |
| `./node_modules/.bin/vitest.cmd run --project traffic tests/traffic/bundled-airport-load.test.ts` | `Test Files  1 passed (1)` · `Tests  4 passed (4)` · `Duration  109.29s (tests 100%)`. Exit 0. |
| `node --experimental-strip-types --import ./bench/register.ts "$results/city-identity.mjs"` and comparison with main | Eight archive, compiled graph and diagnostics triplets match. Freiburg state 984432786 with 1,528 completed and Munich state 942848764 with 2,574 completed. Exit 0. |

The first red run failed the two new crossing assertions, as intended. A later
red regression reproduced release at 29.922 s and now passes. The grant test was
moved to the lined-up pause once the initial diagnostic showed that the earlier
ground forecast was still outside the window. An initial PowerShell launcher
started no jobs because of its reserved parameter name. The corrected launcher
ran all three Zurich jobs, but the first waiter misread a nullable exit code.
The corrected waiter records process exits. Superseded preliminary peaks were
stopped before the reviewed source was rerun in order. A scratch report formatter
also needed to detect the UTF-16 focused log. No unexpected final gate failure
remained. The known Munich T29 expected failure and the existing build warnings
remain. The checkpoint-only full traffic, full Playwright and benchmark
performance suites were not run.
