# Freiburg tram branches and short platforms (TASK-457)

2026-12-05. Base `898189df`, Node 24. The service is synthetic, not observed traffic. The
bundled paths, run counts per route, stops, crossing bands, and assumed speeds stay as they
were. On the stateful mover, each facing split assigns alternate runs to two branches of one
line. Two feeder routes shift phase. A late run keeps its slot at each trailing switch, and
followers leave room for it to approach. The default timetable and bus setting are unchanged.

![Freiburg tram branches and requested departure slots](freiburg-branching.png)

## Two-hour gate

Freiburg, warm-started with the stateful mover and crossing warnings, no road vehicles. Bodies
checked once per simulated second. The largest normal hold remained 18.2 s. With branching,
no train due more than 600 s before the end was still on the map or waiting to enter.

| Schedule | Compared runs | Overlapping pair-seconds | Shared block-seconds | Off its own schedule (>1 s or >5 m) |
| --- | ---: | ---: | ---: | ---: |
| Base | 320 | 0 | 0 | 62 |
| Branch slots | 320 | 0 | 0 | 42 |

Planned gaps in seconds, rounded, at the shared block of each switch. Actual trains can wait
for a block or crossing. The three-way Schwabentor merge still has one longer gap because two
of its routes are already spaced 180 s apart on the trunk above it.

| Switch | Base gaps over 720 s | New gaps over 720 s |
| --- | --- | --- |
| Stadttheater split | 239 / 121 / 239 / 121 | 180 / 180 / 180 / 180 |
| Europaplatz split | 42 / 318 / 42 / 318 | 180 / 180 / 180 / 180 |
| Schwabentorschleife split | 47 / 386 / 43 / 244 | 182 / 178 / 182 / 178 |
| Stadttheater merge | 153 / 207 / 224 / 136 | 180 / 180 / 180 / 180 |
| Europaplatz merge | 86 / 274 / 86 / 274 | 180 / 180 / 180 / 180 |
| Schwabentor merge | 76 / 136 / 153 / 68 / 139 / 148 | 94 / 86 / 180 / 94 / 86 / 180 |

## TASK-423 incident rerun

`node --experimental-strip-types --import ./bench/register.ts bench/train-prototype.ts`
(base) and the same command with `--branches`. Incidents start near 00:30 in the two-hour
train-only run. A train is hit at 5 s behind its own undisturbed run. The harness selected the
same incidents in both runs. All 36 rows, including both margins, matched exactly. The two
Freiburg rows selected by the harness were on routes unaffected by the tram branching.
The table includes explicit tram closures of the original TASK-423 trunk and an approach to
the three-way merge (`--city freiburg --track rt:12592` and `--city freiburg --track rt:13045`).
All runs recorded zero overlaps and zero shared blocks.

| Freiburg incident | Margin | Hit, base → branch | Total delay (s) | Worst (s) | Standing, incident (control) | Recovery after incident (s) |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| Dwell +120 s | 0% | 1 → 1 | 120 → 120 | 120 → 120 | 1 (1) → 1 (1) | 40 → 40 |
| Dwell +120 s | 5% | 1 → 1 | 120 → 120 | 120 → 120 | 1 (1) → 1 (1) | 43 → 43 |
| `rt:12534` closed 300 s | 0% | 3 → 3 | 400 → 400 | 199 → 199 | 3 (1) → 3 (1) | 222 → 222 |
| `rt:12534` closed 300 s | 5% | 3 → 3 | 394 → 394 | 195 → 195 | 3 (1) → 3 (1) | 222 → 222 |
| `rt:12592` closed 300 s (tram trunk) | 0% | 5 → 4 | 518 → 371 | 173 → 145 | 3 (1) → 3 (1) | 386 → 312 |
| `rt:12592` closed 300 s (tram trunk) | 5% | 5 → 3 | 474 → 342 | 160 → 133 | 3 (1) → 3 (1) | 386 → 237 |
| `rt:13045` closed 300 s (merge approach) | 0% | 2 → 5 | 264 → 497 | 200 → 173 | 2 (1) → 3 (1) | 190 → 414 |
| `rt:13045` closed 300 s (merge approach) | 5% | 2 → 5 | 246 → 463 | 189 → 162 | 2 (1) → 3 (1) | 190 → 415 |

Holding the merge order makes the approach closure affect more runs, even though the worst
individual delay is lower.

## State hashes

Ten minutes from 07:00, no road demand. A single value means the base and branch hashes match.
T454 separately pins the legacy timetable and the rail snapshots its mover produces.

| City | Default timetable | Stateful |
| --- | ---: | ---: |
| Boston Logan | 14867273 | 2324534720 |
| Freiburg | 3402942874 | 2736728832 → 1157514381 |
| Heathrow | 2865945583 | 519052439 |
| London City | 4103696974 | 2649453092 |
| Lübeck | 2505980938 | 1051009196 |
| Munich | 2744352696 | 1655919339 |
| Philadelphia | 2405885766 | 2138753258 |
| Sindelfingen | 1981833353 | 575886041 |
| York | 3137830013 | 3645536490 |
| Zurich | 3878592280 | 4237870482 |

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

No inferred Munich branching, runtime platform choice, splitting or joining, or branch editing.
