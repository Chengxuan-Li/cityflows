# Freiburg tram branches and short platforms (TASK-457)

2026-12-05. Base `898189df`, Node 24. The service is synthetic, not observed traffic. The
bundled paths, run counts per route, stops, crossing bands, and assumed speeds stay as they
were. The stateful mover now finds branches from the served paths, without city names, IDs,
or preset offsets. Each facing split assigns alternate runs to two branches of one line.
Two feeder routes take free slots at their trailing switches. A late run keeps its place at
a merge, and followers leave room for it to approach. The timetable mover and the bus setting
are unchanged.

![Freiburg tram branches and planned split timings](freiburg-branching.png)

## Two-hour gate

Freiburg, warm-started with the stateful mover and crossing warnings, no road vehicles. Bodies
checked once per simulated second. The largest normal hold was 18.2 s before and 22.1 s after.
With branching, no train due more than 600 s before the end was still on the map or waiting
to enter. The number compared can differ at the window boundaries because offsets changed.

| Schedule | Compared runs | Overlapping pair-seconds | Shared block-seconds | Off its own schedule (>1 s or >5 m) |
| --- | ---: | ---: | ---: | ---: |
| Base | 320 | 0 | 0 | 62 |
| Derived branch slots | 321 | 0 | 0 | 62 |

The detector found the same six switches as phase 1. Planned gaps below are in seconds,
rounded, at each shared block. Actual trains can wait for a block or crossing. The three-way
Schwabentor merge cannot use 120 s slots while two of its routes are already spaced 180 s apart
upstream. The detector leaves those phases in place at that merge.

| Switch | Base gaps over 720 s | New gaps over 720 s |
| --- | --- | --- |
| Stadttheater split | 239 / 121 / 239 / 121 | 180 / 180 / 180 / 180 |
| Europaplatz split | 42 / 318 / 42 / 318 | 180 / 180 / 180 / 180 |
| Schwabentorschleife split | 47 / 386 / 43 / 244 | 180 / 180 / 180 / 180 |
| Stadttheater merge | 153 / 207 / 224 / 136 | 180 / 180 / 180 / 180 |
| Europaplatz merge | 86 / 274 / 86 / 274 | 180 / 180 / 180 / 180 |
| Schwabentor merge | 76 / 136 / 153 / 68 / 139 / 148 | 32 / 180 / 148 / 32 / 180 / 148 |

## TASK-423 incident rerun

`node --experimental-strip-types --import ./bench/register.ts bench/train-prototype.ts`
(base) and the same command with `--branches`. Incidents start near 00:30 in the two-hour
train-only run. A train is hit at 5 s behind its own undisturbed run. The harness selected the
same incidents in both runs. All 32 rows outside Freiburg matched exactly. In Freiburg's
four standard rows, only the count standing, including the control, changed.
The table includes explicit tram closures of the original TASK-423 trunk and an approach to
the three-way merge (`--city freiburg --track rt:12592` and `--city freiburg --track rt:13045`).
All runs recorded zero overlaps and zero shared blocks.

| Freiburg incident | Margin | Hit, base → branch | Total delay (s) | Worst (s) | Standing, incident (control) | Recovery after incident (s) |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| Dwell +120 s | 0% | 1 → 1 | 120 → 120 | 120 → 120 | 1 (1) → 2 (2) | 40 → 40 |
| Dwell +120 s | 5% | 1 → 1 | 120 → 120 | 120 → 120 | 1 (1) → 2 (2) | 43 → 43 |
| `rt:12534` closed 300 s | 0% | 3 → 3 | 400 → 400 | 199 → 199 | 3 (1) → 4 (2) | 222 → 222 |
| `rt:12534` closed 300 s | 5% | 3 → 3 | 394 → 394 | 195 → 195 | 3 (1) → 4 (2) | 222 → 222 |
| `rt:12592` closed 300 s (tram trunk) | 0% | 5 → 5 | 518 → 540 | 173 → 173 | 3 (1) → 3 (2) | 386 → 386 |
| `rt:12592` closed 300 s (tram trunk) | 5% | 5 → 5 | 474 → 498 | 160 → 170 | 3 (1) → 3 (2) | 386 → 386 |
| `rt:13045` closed 300 s (merge approach) | 0% | 2 → 2 | 264 → 191 | 200 → 126 | 2 (1) → 2 (2) | 190 → 190 |
| `rt:13045` closed 300 s (merge approach) | 5% | 2 → 2 | 246 → 180 | 189 → 124 | 2 (1) → 2 (2) | 190 → 190 |

With the derived slots, the approach closure incurred less delay, and the trunk closure incurred
more. The same number of trains were hit and recovery took the same time in both closures.

## Detected switches and state hashes

Ten minutes from 07:00, no road demand. A single value means the base and branch hashes match.
T454 separately pins the legacy timetable and the rail snapshots its mover produces.

| City | Facing / trailing | Default timetable | Stateful |
| --- | ---: | ---: | ---: |
| Boston Logan | 0 / 0 | 14867273 | 2324534720 |
| Freiburg | 3 / 3 | 3402942874 | 2736728832 → 1732268626 |
| Heathrow | 0 / 0 | 2865945583 | 519052439 |
| London City | 0 / 0 | 4103696974 | 2649453092 |
| Lübeck | 0 / 0 | 2505980938 | 1051009196 |
| Munich | 0 / 0 | 2744352696 | 1655919339 |
| Philadelphia | 0 / 0 | 2405885766 | 2138753258 |
| Sindelfingen | 0 / 0 | 1981833353 | 575886041 |
| York | 0 / 0 | 3137830013 | 3645536490 |
| Zurich | 0 / 0 | 3878592280 | 4237870482 |

Munich has zero branches in the served timetable. Its potential S-Bahn fork at
Donnersbergerbrücke is not a pair of served routes on a directed trunk, and phase 1 found
294–299 m against an inferred direction. For non-tram rail, the rule requires mapped
directions on the turnout movements. Zurich's Fracht routes have the same ends and take
different tracks through the platform loop, so they are not a branch.

Renumbering all 612 Freiburg rail nodes and 660 tracks in memory, reversing their
index order on recompile, still found 3 facing and 3 trailing switches. The same 321
runs had no overlaps or shared blocks. The bundled archive was not changed.

## Short drawn platforms

Per route call, not per unique station. Project compilation estimates the usable length
by projecting the drawn outline beside the call onto the running track. The warning does not
change a stop, route, or train. A missing drawing or a point is not a measured short platform.
York's trains pass platforms but do not call at them. Of Freiburg's 42 tram calls, one has no
measurable drawn length.

| City | Train warnings / calls (135 m) | Tram warnings / calls (36 m) |
| --- | ---: | ---: |
| Boston Logan | 3 / 3 | — |
| Freiburg | 1 / 6 | 23 / 42 |
| Heathrow | 3 / 3 | — |
| London City | 11 / 11 | — |
| Lübeck | — | — |
| Munich | 0 / 2 | 2 / 14 |
| Philadelphia | 10 / 14 | 7 / 7 |
| Sindelfingen | — | — |
| York | — | — |
| Zurich | 0 / 4 | 8 / 16 |
| Total | 28 / 43 | 40 / 79 |

## Munich traffic control

`T29 Munich at 0.15: no car off its target lanes stands still for long` is the expected
failure. The one-file run on detached `origin/main` (`e31cf7b9`) and the branch's
light traffic suite both measured 151 s for the longest off-target stand, including on
the watched roads, against a 40 s limit. The main run reported three passes and one
expected failure. The branch's extra pedestrian file passed both cases.

No inferred Munich branching, runtime platform choice, splitting or joining, or branch editing.
