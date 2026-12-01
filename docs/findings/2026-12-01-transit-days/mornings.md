Code 4a96db1b, 70 runs. Synthetic traffic and service, not observed.

## Rules

- pass: 1. off equals main, hash at each hour. 72 hours
- pass: repeated runs have the same hash at each hour. 18 hours
- pass: a city without a line is the same on as off. 3 runs
- pass: 2. no bus respawned or failed. 36 runs
- FAIL: 2. no bus or train standing over 1,800 s. 40 runs
  - philadelphia seed 2 buses: ln:10768/0 at r:1187#2, not listed, from 07:32 for 8842 s
  - philadelphia seed 2 buses: ln:10774/1 at r:1187#2, not listed, from 07:33 for 8809 s
  - philadelphia seed 2 buses: ln:10771/1 at r:844#0, listed as blocked, from 07:34 for 8748 s
  - philadelphia seed 2 buses: ln:10768/1 at r:844#0, not listed, from 07:41 for 8283 s
  - philadelphia seed 2 buses: ln:10774/0 at r:1644#2, listed as blocked, from 07:48 for 7879 s
- pass: 2. no bus past the end of its lane at the end. 40 runs
- pass: 2. no bus waiting over 1,800 s to leave a stop. 40 runs
- pass: 2. every run done, cancelled or open with a reason; calls and trains add up. 40 runs
- pass: 3. boarded = alighted + aboard, for buses and trains. 36 runs
- pass: 3. nobody waiting over 1,800 s at the end, or boarded after it. 36 runs

## Cities

Runs, spared jams and riders are sums over the seeds, the rest means.

| City | Bus runs done of due | Cancelled | Open at the end | Detours | Spared jams | Late: mean, worst (s) | Headway off plan (s) | Longest bus stand (s) | Worst wait to leave a stop (s) | Boarded a bus | Denied | Gave up | Car delay off, on (s) | Respawns off, on | Gridlocked off, on | Cars completed off, on | Step time, on over off |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| freiburg | 90 of 90 | 0 | 0 | 0 | 0 | 53, 358 | 17 | 183 | 4 | 2 | 0 | 0 | 60.3, 62.0 | 0.0, 0.3 | 0.0, 0.0 | 1519, 1519 | 0.60 |
| munich | 90 of 90 | 0 | 0 | 0 | 0 | 73, 418 | 31 | 173 | 1 | 121 | 0 | 0 | 86.7, 89.6 | 4.0, 3.3 | 0.0, 0.0 | 2549, 2530 | 0.59 |
| sindelfingen | no line | - | - | - | - | - | - | - | - | - | 0 | 0 | 17.1, 17.1 | 0.0, 0.0 | 0.0, 0.0 | 444, 444 | 0.58 |
| philadelphia | 200 of 270 | blocked 58 | late 1, not started 11 | missed_turn 4 | 77 | 111, 1038 | 56 | 8842 | 230 | 197 | 0 | 32 | 153.4, 176.0 | 8.3, 44.7 | 0.0, 2.7 | 4657, 4599 | 0.97 |
| luebeck | 360 of 360 | 0 | 0 | missed_turn 1 | 0 | 61, 254 | 11 | 47 | 16 | 380 | 0 | 0 | 130.0, 130.9 | 0.0, 0.0 | 0.0, 0.0 | 2528, 2510 | 0.86 |
| york | 450 of 450 | 0 | 0 | 0 | 0 | 57, 257 | 10 | 94 | 10 | 70 | 0 | 0 | 82.4, 87.0 | 0.3, 0.0 | 0.0, 0.0 | 1802, 1786 | 0.85 |
| london-city-airport | 145 of 150 | blocked 5 | 0 | 0 | 9 | 340, 1791 | 166 | 998 | 4 | 97 | 0 | 0 | 265.1, 240.2 | 42.0, 37.3 | 0.3, 0.0 | 1930, 1911 | 1.03 |
| heathrow | 390 of 390 | 0 | 0 | 0 | 3 | 108, 964 | 24 | 581 | 9 | 813 | 3525 | 1007 | 135.0, 140.9 | 1.0, 4.3 | 0.0, 0.0 | 4215, 4148 | 1.16 |
| zurich-airport | 330 of 330 | 0 | 0 | 0 | 2 | 125, 1222 | 63 | 287 | 135 | 309 | 38 | 2 | 144.6, 166.0 | 1.0, 9.7 | 0.0, 0.0 | 4249, 4148 | 1.09 |
| boston-logan | 461 of 480 | blocked 19 | 0 | 0 | 35 | 357, 2473 | 239 | 1153 | 33 | 139 | 0 | 3 | 427.7, 437.7 | 134.0, 133.3 | 0.0, 0.0 | 4329, 4297 | 1.17 |


## Trains

| City | Seed | Entered | Left | In the map | Outside | Over 5 s late | Summed delay (s) | Longest stand (s) | Longest outside (s) | Closures, timetable and stateful | Boarded a train, timetable and stateful | Car delay (s), timetable and stateful | Respawns, timetable and stateful | Bus runs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| freiburg | 1 | 474 | 465 | 9 | 1 | 136 | 10045 | 124 (crossing) | 232 | 1141, 1144 | 48, 48 | 60.9, 62.2 | 0, 2 | 30 of 30 |
| munich | 1 | 758 | 750 | 8 | 0 | 60 | 989 | 39 (stop) | 17 | 273, 273 | 25, 26 | 98.9, 93.2 | 5, 2 | 30 of 30 |
| sindelfingen | 1 | 61 | 60 | 1 | 0 | 0 | 0 | 40 | 0 | 120, 120 | - | 17.1, 17.1 | 0, 0 | - |
| philadelphia | 1 | 353 | 345 | 8 | 0 | 0 | 0 | 80 (stop) | 0 | 0, 0 | 34, 34 | 156.1, 156.1 | 7, 7 | 90 of 90 |
| luebeck | 1 | 92 | 90 | 2 | 0 | 0 | 3 | 0 | 0 | 0, 0 | 0, 0 | 125.3, 125.3 | 0, 0 | 120 of 120 |
| york | 1 | 122 | 120 | 2 | 0 | 0 | 0 | 0 | 0 | 0, 0 | 0, 0 | 92.3, 92.3 | 0, 0 | 150 of 150 |
| london-city-airport | 1 | 246 | 240 | 6 | 0 | 0 | 0 | 40 (stop) | 0 | 0, 0 | 9, 9 | 155.1, 155.1 | 13, 13 | 50 of 50 |
| heathrow | 1 | 24 | 23 | 1 | 0 | 16 | 172 | 40 (stop) | 0 | 0, 0 | 0, 0 | 136.3, 136.3 | 0, 0 | 130 of 130 |
| zurich-airport | 1 | 274 | 270 | 4 | 0 | 0 | 5 | 39 (stop) | 0 | 360, 360 | 17, 17 | 159.2, 159.2 | 9, 9 | 110 of 110 |
| boston-logan | 1 | 92 | 90 | 2 | 0 | 0 | 0 | 40 (stop) | 0 | 0, 0 | 0, 0 | 445.6, 445.6 | 122, 122 | 152 of 160 |


## Every run

| City | Seed | Transit | Until | Cars completed | Failed | Open | Respawns | Gridlocked | Car delay (s) | Bus runs done | Cancelled | Open | Bus stands of 300 s | Riders boarded, aboard, gave up | Rules 2 and 3 | Wall (s a simulated hour) | State hash |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| freiburg | 1 | off | 10:00 | 1527 | 0 | 0 | 0 | 0 | 60.3 | - | - | - | - | 48, 0, 0 | - | 5.8 | 2363580996 |
| freiburg | 2 | off | 10:00 | 1508 | 0 | 0 | 0 | 0 | 58.6 | - | - | - | - | 61, 0, 0 | - | 6.5 | 1503552276 |
| freiburg | 3 | off | 10:00 | 1522 | 0 | 0 | 0 | 0 | 62.0 | - | - | - | - | 46, 0, 0 | - | 6.6 | 4009665188 |
| freiburg | 1 | buses | 10:00 | 1529 | 0 | 0 | 0 | 0 | 60.9 | 30 of 30 | 0 | 0 | 0 | 48, 0, 0 | passes | 3.6 | 4011294499 |
| freiburg | 2 | buses | 10:00 | 1506 | 0 | 0 | 1 | 0 | 61.4 | 30 of 30 | 0 | 0 | 0 | 61, 0, 0 | passes | 3.9 | 1895169097 |
| freiburg | 3 | buses | 10:00 | 1523 | 0 | 0 | 0 | 0 | 63.6 | 30 of 30 | 0 | 0 | 0 | 46, 0, 0 | passes | 3.9 | 2503888230 |
| freiburg | 1 | buses-trains | 10:00 | 1527 | 0 | 0 | 2 | 0 | 62.2 | 30 of 30 | 0 | 0 | 0 | 48, 0, 0 | passes | 6.9 | 1647903467 |
| munich | 1 | off | 10:00 | 2572 | 0 | 0 | 4 | 0 | 92.6 | - | - | - | - | 28, 0, 0 | - | 8.0 | 2947826122 |
| munich | 2 | off | 10:00 | 2533 | 0 | 0 | 1 | 0 | 73.7 | - | - | - | - | 43, 0, 0 | - | 7.5 | 2589680056 |
| munich | 3 | off | 10:00 | 2542 | 0 | 0 | 7 | 0 | 93.8 | - | - | - | - | 19, 0, 0 | - | 7.1 | 2177804968 |
| munich | 1 | buses | 10:00 | 2553 | 0 | 0 | 5 | 0 | 98.9 | 30 of 30 | 0 | 0 | 0 | 59, 0, 0 | passes | 4.6 | 584580902 |
| munich | 2 | buses | 10:00 | 2512 | 0 | 0 | 2 | 0 | 77.0 | 30 of 30 | 0 | 0 | 0 | 82, 0, 0 | passes | 4.3 | 1548777398 |
| munich | 3 | buses | 10:00 | 2525 | 0 | 1 | 3 | 0 | 92.8 | 30 of 30 | 0 | 0 | 0 | 55, 0, 0 | passes | 4.3 | 3773762075 |
| munich | 1 | buses-trains | 10:00 | 2552 | 0 | 0 | 2 | 0 | 93.2 | 30 of 30 | 0 | 0 | 0 | 60, 0, 0 | passes | 9.0 | 350000299 |
| sindelfingen | 1 | off | 10:00 | 444 | 0 | 0 | 0 | 0 | 17.1 | - | - | - | - | - | - | 0.4 | 2596661384 |
| sindelfingen | 2 | off | 10:00 | 444 | 0 | 0 | 0 | 0 | 17.3 | - | - | - | - | - | - | 0.4 | 3855561185 |
| sindelfingen | 3 | off | 10:00 | 445 | 0 | 0 | 0 | 0 | 16.8 | - | - | - | - | - | - | 0.4 | 1595801493 |
| sindelfingen | 1 | buses | 10:00 | 444 | 0 | 0 | 0 | 0 | 17.1 | - | - | - | - | - | passes | 0.2 | 2596661384 |
| sindelfingen | 2 | buses | 10:00 | 444 | 0 | 0 | 0 | 0 | 17.3 | - | - | - | - | - | passes | 0.2 | 3855561185 |
| sindelfingen | 3 | buses | 10:00 | 445 | 0 | 0 | 0 | 0 | 16.8 | - | - | - | - | - | passes | 0.2 | 1595801493 |
| sindelfingen | 1 | buses-trains | 10:00 | 444 | 0 | 0 | 0 | 0 | 17.1 | - | - | - | - | - | passes | 0.5 | 4007174080 |
| philadelphia | 1 | off | 10:00 | 4703 | 0 | 0 | 8 | 0 | 153.1 | - | - | - | - | 55, 0, 0 | - | 16.4 | 3955227422 |
| philadelphia | 2 | off | 10:00 | 4584 | 0 | 0 | 13 | 0 | 160.6 | - | - | - | - | 58, 0, 0 | - | 15.9 | 1704889263 |
| philadelphia | 3 | off | 10:00 | 4683 | 0 | 0 | 4 | 0 | 146.6 | - | - | - | - | 57, 0, 0 | - | 15.8 | 1046692188 |
| philadelphia | 1 | buses | 10:00 | 4662 | 0 | 0 | 7 | 0 | 156.1 | 90 of 90 | 0 | 0 | 2 | 128, 0, 0 | passes | 12.8 | 591822849 |
| philadelphia | 2 | buses | 10:00 | 4451 | 8 | 19 | 120 | 8 | 223.7 | 20 of 90 | blocked 58 | late 1, not started 11 | 5 | 67, 2, 32 | fails 2. no bus or train standing over 1,800 s | 19.9 | 3386383675 |
| philadelphia | 3 | buses | 10:00 | 4683 | 0 | 0 | 7 | 0 | 148.0 | 90 of 90 | 0 | 0 | 0 | 118, 0, 0 | passes | 13.7 | 3934008726 |
| philadelphia | 1 | buses-trains | 10:00 | 4662 | 0 | 0 | 7 | 0 | 156.1 | 90 of 90 | 0 | 0 | 2 | 128, 0, 0 | passes | 21.6 | 1782880676 |
| luebeck | 1 | off | 10:00 | 2511 | 0 | 0 | 0 | 0 | 122.4 | - | - | - | - | - | - | 7.3 | 3227825111 |
| luebeck | 2 | off | 10:00 | 2573 | 1 | 1 | 0 | 0 | 135.2 | - | - | - | - | - | - | 8.0 | 935702319 |
| luebeck | 3 | off | 10:00 | 2501 | 0 | 0 | 0 | 0 | 132.2 | - | - | - | - | - | - | 7.6 | 2659926032 |
| luebeck | 1 | buses | 10:00 | 2501 | 0 | 0 | 0 | 0 | 125.3 | 120 of 120 | 0 | 0 | 0 | 123, 0, 0 | passes | 6.7 | 1773118854 |
| luebeck | 2 | buses | 10:00 | 2537 | 1 | 1 | 0 | 0 | 134.2 | 120 of 120 | 0 | 0 | 0 | 142, 0, 0 | passes | 6.6 | 3736457810 |
| luebeck | 3 | buses | 10:00 | 2491 | 0 | 0 | 0 | 0 | 133.4 | 120 of 120 | 0 | 0 | 0 | 115, 0, 0 | passes | 6.4 | 3415930794 |
| luebeck | 1 | buses-trains | 10:00 | 2501 | 0 | 0 | 0 | 0 | 125.3 | 120 of 120 | 0 | 0 | 0 | 123, 0, 0 | passes | 10.2 | 2867086433 |
| york | 1 | off | 10:00 | 1806 | 25 | 2 | 0 | 0 | 85.7 | - | - | - | - | - | - | 14.1 | 1500955665 |
| york | 2 | off | 10:00 | 1811 | 23 | 0 | 1 | 0 | 82.2 | - | - | - | - | - | - | 13.5 | 2895118940 |
| york | 3 | off | 10:00 | 1788 | 26 | 0 | 0 | 0 | 79.4 | - | - | - | - | - | - | 10.0 | 3154094569 |
| york | 1 | buses | 10:00 | 1794 | 25 | 2 | 0 | 0 | 92.3 | 150 of 150 | 0 | 0 | 0 | 20, 0, 0 | passes | 11.3 | 2903729454 |
| york | 2 | buses | 10:00 | 1785 | 23 | 0 | 0 | 0 | 84.6 | 150 of 150 | 0 | 0 | 0 | 30, 0, 0 | passes | 11.3 | 2957587882 |
| york | 3 | buses | 10:00 | 1780 | 26 | 0 | 0 | 0 | 84.2 | 150 of 150 | 0 | 0 | 0 | 20, 0, 0 | passes | 9.5 | 561189179 |
| york | 1 | buses-trains | 10:00 | 1794 | 25 | 2 | 0 | 0 | 92.3 | 150 of 150 | 0 | 0 | 0 | 20, 0, 0 | passes | 16.8 | 1572717245 |
| london-city-airport | 1 | off | 10:00 | 1938 | 0 | 0 | 7 | 0 | 116.2 | - | - | - | - | 7, 0, 0 | - | 5.6 | 1250909915 |
| london-city-airport | 2 | off | 10:00 | 1944 | 1 | 0 | 89 | 1 | 456.6 | - | - | - | - | 16, 0, 0 | - | 6.9 | 523245696 |
| london-city-airport | 3 | off | 10:00 | 1907 | 0 | 1 | 30 | 0 | 222.4 | - | - | - | - | 16, 0, 0 | - | 5.2 | 1907115232 |
| london-city-airport | 1 | buses | 10:00 | 1916 | 0 | 0 | 13 | 0 | 155.1 | 50 of 50 | 0 | 0 | 0 | 43, 0, 0 | passes | 5.9 | 252652336 |
| london-city-airport | 2 | buses | 10:00 | 1931 | 0 | 0 | 13 | 0 | 181.6 | 50 of 50 | 0 | 0 | 1 | 46, 0, 0 | passes | 5.5 | 1372521198 |
| london-city-airport | 3 | buses | 10:00 | 1887 | 0 | 1 | 86 | 0 | 383.7 | 45 of 50 | blocked 5 | 0 | 2 | 49, 0, 0 | passes | 6.9 | 2116161993 |
| london-city-airport | 1 | buses-trains | 10:00 | 1916 | 0 | 0 | 13 | 0 | 155.1 | 50 of 50 | 0 | 0 | 0 | 43, 0, 0 | passes | 9.3 | 1322876488 |
| heathrow | 1 | off | 10:00 | 4200 | 36 | 642 | 1 | 0 | 132.0 | - | - | - | - | 0, 0, 0 | - | 249.6 | 3589962908 |
| heathrow | 2 | off | 10:00 | 4218 | 31 | 622 | 2 | 0 | 137.9 | - | - | - | - | 0, 0, 0 | - | 205.0 | 1201173038 |
| heathrow | 3 | off | 10:00 | 4228 | 39 | 647 | 0 | 0 | 135.0 | - | - | - | - | 0, 0, 0 | - | 267.4 | 3096489467 |
| heathrow | 1 | buses | 10:00 | 4135 | 36 | 326 | 0 | 0 | 136.3 | 130 of 130 | 0 | 0 | 0 | 282, 1, 316 | passes | 283.3 | 2359301342 |
| heathrow | 2 | buses | 10:00 | 4141 | 31 | 282 | 2 | 0 | 140.8 | 130 of 130 | 0 | 0 | 0 | 266, 0, 333 | passes | 243.8 | 2370026693 |
| heathrow | 3 | buses | 10:00 | 4167 | 39 | 281 | 11 | 0 | 145.8 | 130 of 130 | 0 | 0 | 1 | 265, 0, 358 | passes | 311.6 | 3720531091 |
| heathrow | 1 | buses-trains | 10:00 | 4135 | 36 | 326 | 0 | 0 | 136.3 | 130 of 130 | 0 | 0 | 0 | 282, 1, 316 | passes | 348.2 | 1107042086 |
| zurich-airport | 1 | off | 10:00 | 4223 | 11 | 4 | 2 | 0 | 134.4 | - | - | - | - | 25, 0, 0 | - | 300.9 | 2907405564 |
| zurich-airport | 2 | off | 10:00 | 4232 | 6 | 2 | 0 | 0 | 139.7 | - | - | - | - | 19, 0, 0 | - | 272.4 | 95981018 |
| zurich-airport | 3 | off | 10:00 | 4292 | 5 | 1 | 1 | 0 | 159.8 | - | - | - | - | 16, 0, 0 | - | 270.2 | 3704070285 |
| zurich-airport | 1 | buses | 10:00 | 4120 | 11 | 4 | 9 | 0 | 159.2 | 110 of 110 | 0 | 0 | 0 | 124, 0, 2 | passes | 315.2 | 2774597601 |
| zurich-airport | 2 | buses | 10:00 | 4134 | 6 | 2 | 11 | 0 | 163.2 | 110 of 110 | 0 | 0 | 0 | 115, 0, 0 | passes | 300.4 | 1942158657 |
| zurich-airport | 3 | buses | 10:00 | 4189 | 5 | 1 | 9 | 0 | 175.6 | 110 of 110 | 0 | 0 | 0 | 110, 0, 0 | passes | 303.1 | 1497253324 |
| zurich-airport | 1 | buses-trains | 10:00 | 4120 | 11 | 4 | 9 | 0 | 159.2 | 110 of 110 | 0 | 0 | 0 | 124, 0, 2 | passes | 363.5 | 1698149924 |
| boston-logan | 1 | off | 10:00 | 4345 | 0 | 0 | 170 | 0 | 507.4 | - | - | - | - | 0, 0, 0 | - | 55.6 | 351629032 |
| boston-logan | 2 | off | 10:00 | 4320 | 0 | 0 | 112 | 0 | 388.3 | - | - | - | - | 0, 0, 0 | - | 45.5 | 2424043724 |
| boston-logan | 3 | off | 10:00 | 4323 | 0 | 0 | 120 | 0 | 387.5 | - | - | - | - | 0, 0, 0 | - | 53.5 | 4238865778 |
| boston-logan | 1 | buses | 10:00 | 4322 | 0 | 0 | 122 | 0 | 445.6 | 152 of 160 | blocked 8 | 0 | 2 | 46, 0, 0 | passes | 62.1 | 262465390 |
| boston-logan | 2 | buses | 10:00 | 4272 | 0 | 0 | 147 | 0 | 459.4 | 155 of 160 | blocked 5 | 0 | 4 | 48, 0, 1 | passes | 55.1 | 1505215310 |
| boston-logan | 3 | buses | 10:00 | 4296 | 0 | 0 | 131 | 0 | 408.2 | 154 of 160 | blocked 6 | 0 | 4 | 45, 0, 2 | passes | 64.0 | 2151663804 |
| boston-logan | 1 | buses-trains | 10:00 | 4322 | 0 | 0 | 122 | 0 | 445.6 | 152 of 160 | blocked 8 | 0 | 2 | 46, 0, 0 | passes | 95.1 | 1318693647 |


## Bus stands of 300 s or longer

| City | Seed | Transit | Block | At | From | Seconds | In the engine |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| philadelphia | 1 | buses | ln:10771/0 | r:1223#3 | 08:00 | 676 | listed as blocked |
| philadelphia | 1 | buses | ln:10771/0 | r:1223#3 | 08:25 | 448 | listed as blocked |
| philadelphia | 2 | buses | ln:10768/0 | r:1187#2 | 07:32 | 8842 | - |
| philadelphia | 2 | buses | ln:10774/1 | r:1187#2 | 07:33 | 8809 | - |
| philadelphia | 2 | buses | ln:10771/1 | r:844#0 | 07:34 | 8748 | listed as blocked |
| philadelphia | 2 | buses | ln:10768/1 | r:844#0 | 07:41 | 8283 | - |
| philadelphia | 2 | buses | ln:10774/0 | r:1644#2 | 07:48 | 7879 | listed as blocked |
| philadelphia | 1 | buses-trains | ln:10771/0 | r:1223#3 | 08:00 | 676 | listed as blocked |
| philadelphia | 1 | buses-trains | ln:10771/0 | r:1223#3 | 08:25 | 448 | listed as blocked |
| london-city-airport | 2 | buses | ln:10624/1 | r:181#0 | 08:11 | 452 | listed as blocked |
| london-city-airport | 3 | buses | ln:10624/1 | r:181#0 | 08:12 | 998 | listed as blocked |
| london-city-airport | 3 | buses | ln:10621/0 | r:2259#0 | 08:34 | 308 | listed as blocked |
| heathrow | 3 | buses | ln:34993/1 | r:5060#0 | 08:21 | 581 | listed as blocked |
| boston-logan | 1 | buses | ln:24931/1 | r:4388#0 | 08:04 | 376 | - |
| boston-logan | 1 | buses | ln:24925/0 | r:521#0 | 08:16 | 986 | listed as blocked |
| boston-logan | 2 | buses | ln:24922/1 | r:1912#1 | 07:56 | 574 | listed as blocked |
| boston-logan | 2 | buses | ln:24928/0 | r:1912#1 | 08:27 | 483 | listed as blocked |
| boston-logan | 2 | buses | ln:24925/1 | r:523#0 | 08:33 | 461 | listed as blocked |
| boston-logan | 2 | buses | ln:24928/0 | r:1815#0 | 08:47 | 1153 | listed as blocked |
| boston-logan | 3 | buses | ln:24928/0 | r:1912#1 | 08:04 | 1017 | listed as blocked |
| boston-logan | 3 | buses | ln:24925/1 | r:521#0 | 08:10 | 307 | listed as blocked |
| boston-logan | 3 | buses | ln:24925/0 | r:523#0 | 08:22 | 313 | listed as blocked |
| boston-logan | 3 | buses | ln:24922/1 | r:1912#1 | 08:26 | 357 | listed as blocked |
| boston-logan | 1 | buses-trains | ln:24931/1 | r:4388#0 | 08:04 | 376 | - |
| boston-logan | 1 | buses-trains | ln:24925/0 | r:521#0 | 08:16 | 986 | listed as blocked |


## Runs late or not started at the end

| City | Seed | Transit | Run | State | Planned from | Delay (s) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| philadelphia | 2 | buses | pt:10772@27000 | running | 07:30 | 0 |
| philadelphia | 2 | buses | pt:10773@27600 | waiting | 07:40 | - |
| philadelphia | 2 | buses | pt:10772@28200 | waiting | 07:50 | - |
| philadelphia | 2 | buses | pt:10773@28800 | waiting | 08:00 | - |
| philadelphia | 2 | buses | pt:10772@29400 | waiting | 08:10 | - |
| philadelphia | 2 | buses | pt:10773@30000 | waiting | 08:20 | - |
| philadelphia | 2 | buses | pt:10772@30600 | waiting | 08:30 | - |
| philadelphia | 2 | buses | pt:10773@31200 | waiting | 08:40 | - |
| philadelphia | 2 | buses | pt:10772@31800 | waiting | 08:50 | - |
| philadelphia | 2 | buses | pt:10773@32400 | waiting | 09:00 | - |
| philadelphia | 2 | buses | pt:10772@33600 | waiting | 09:20 | - |
| philadelphia | 2 | buses | pt:10773@34800 | waiting | 09:40 | - |
