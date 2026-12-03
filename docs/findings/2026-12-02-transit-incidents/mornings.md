Code ad25d9a4, 70 runs. Synthetic traffic and service, not observed.

## Rules

- pass: a city without a line is the same on as off. 3 runs
- pass: 2. no bus respawned or failed. 36 runs
- FAIL: 2. no bus or train standing over 1,800 s. 40 runs
  - london-city-airport seed 3 buses: ln:10624/1 at r:181#0, listed as blocked, from 08:13 for 1911 s
- pass: 2. no bus past the end of its lane at the end. 40 runs
- pass: 2. no bus waiting over 1,800 s to leave a stop. 40 runs
- pass: 2. every run done, cancelled or open with a reason; calls and trains add up. 40 runs
- pass: 3. boarded = alighted + aboard, for buses and trains. 36 runs
- pass: 3. nobody waiting over 1,800 s at the end, or boarded after it. 36 runs

## Cities

Runs, spared jams and riders are sums over the seeds, the rest means.

| City | Bus runs done of due | Cancelled | Open at the end | Detours | Spared jams | Late: mean, worst (s) | Headway off plan (s) | Longest bus stand (s) | Worst wait to leave a stop (s) | Boarded a bus | Denied | Gave up | Car delay off, on (s) | Respawns off, on | Gridlocked off, on | Cars completed off, on | Step time, on over off |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| freiburg | 90 of 90 | 0 | 0 | 0 | 0 | 53, 358 | 17 | 183 | 4 | 2 | 0 | 0 | 60.2, 61.9 | 0.0, 0.3 | 0.0, 0.0 | 1519, 1519 | 1.10 |
| munich | 90 of 90 | 0 | 0 | 0 | 0 | 73, 418 | 31 | 173 | 1 | 121 | 0 | 0 | 86.7, 89.6 | 4.0, 3.3 | 0.0, 0.0 | 2549, 2530 | 1.08 |
| sindelfingen | no line | - | - | - | - | - | - | - | - | - | 0 | 0 | 17.1, 17.1 | 0.0, 0.0 | 0.0, 0.0 | 444, 444 | 1.03 |
| philadelphia | 270 of 270 | 0 | 0 | missed_turn 5 | 2 | 114, 929 | 55 | 414 | 25 | 278 | 0 | 0 | 151.8, 157.2 | 9.0, 7.3 | 0.0, 0.0 | 4659, 4629 | 1.12 |
| luebeck | 360 of 360 | 0 | 0 | missed_turn 1 | 0 | 61, 254 | 11 | 47 | 16 | 380 | 0 | 0 | 130.0, 130.9 | 0.0, 0.0 | 0.0, 0.0 | 2528, 2510 | 1.16 |
| york | 450 of 450 | 0 | 0 | 0 | 0 | 57, 257 | 10 | 94 | 10 | 70 | 0 | 0 | 82.4, 87.0 | 0.3, 0.0 | 0.0, 0.0 | 1802, 1786 | 1.08 |
| london-city-airport | 145 of 150 | blocked 5 | 0 | 0 | 18 | 385, 2609 | 194 | 1911 | 4 | 94 | 0 | 1 | 263.8, 242.7 | 45.3, 41.0 | 0.0, 0.0 | 1931, 1912 | 1.14 |
| heathrow | 390 of 390 | 0 | 0 | 0 | 0 | 105, 759 | 20 | 172 | 9 | 811 | 3535 | 1008 | 135.3, 141.8 | 2.0, 3.7 | 0.0, 0.0 | 4216, 4149 | 1.13 |
| zurich-airport | 330 of 330 | 0 | 0 | 0 | 3 | 126, 1230 | 66 | 287 | 237 | 308 | 36 | 2 | 149.6, 162.5 | 1.7, 9.3 | 0.0, 0.0 | 4247, 4149 | 0.97 |
| boston-logan | 463 of 480 | blocked 17 | 0 | 0 | 42 | 412, 2847 | 231 | 1105 | 220 | 139 | 0 | 5 | 479.6, 490.2 | 146.3, 164.7 | 0.3, 0.0 | 4311, 4293 | 1.02 |


## Trains

| City | Seed | Entered | Left | In the map | Outside | Over 5 s late | Summed delay (s) | Longest stand (s) | Longest outside (s) | Closures, timetable and stateful | Boarded a train, timetable and stateful | Car delay (s), timetable and stateful | Respawns, timetable and stateful | Bus runs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| freiburg | 1 | 474 | 465 | 9 | 0 | 62 | 974 | 40 | 3 | 1141, 1143 | 48, 48 | 60.9, 61.1 | 0, 0 | 30 of 30 |
| munich | 1 | 758 | 750 | 8 | 0 | 60 | 989 | 39 (stop) | 17 | 273, 273 | 25, 26 | 98.9, 93.2 | 5, 2 | 30 of 30 |
| sindelfingen | 1 | 61 | 60 | 1 | 0 | 0 | 0 | 40 | 0 | 120, 120 | - | 17.1, 17.1 | 0, 0 | - |
| philadelphia | 1 | 353 | 345 | 8 | 0 | 0 | 0 | 80 (stop) | 0 | 0, 0 | 34, 34 | 153.8, 153.8 | 8, 8 | 90 of 90 |
| luebeck | 1 | 92 | 90 | 2 | 0 | 0 | 3 | 0 | 0 | 0, 0 | 0, 0 | 125.3, 125.3 | 0, 0 | 120 of 120 |
| york | 1 | 122 | 120 | 2 | 0 | 0 | 0 | 0 | 0 | 0, 0 | 0, 0 | 92.3, 92.3 | 0, 0 | 150 of 150 |
| london-city-airport | 1 | 246 | 240 | 6 | 0 | 0 | 0 | 40 (stop) | 0 | 0, 0 | 9, 9 | 149.0, 149.0 | 14, 14 | 50 of 50 |
| heathrow | 1 | 24 | 23 | 1 | 0 | 16 | 172 | 40 (stop) | 0 | 0, 0 | 0, 0 | 136.6, 136.6 | 1, 1 | 130 of 130 |
| zurich-airport | 1 | 274 | 270 | 4 | 0 | 0 | 5 | 39 (stop) | 0 | 360, 360 | 17, 17 | 159.2, 155.6 | 9, 6 | 110 of 110 |
| boston-logan | 1 | 92 | 90 | 2 | 0 | 0 | 0 | 40 (stop) | 0 | 0, 0 | 0, 0 | 594.0, 594.0 | 201, 201 | 160 of 160 |


## Every run

| City | Seed | Transit | Until | Cars completed | Failed | Open | Respawns | Gridlocked | Car delay (s) | Bus runs done | Cancelled | Open | Bus stands of 300 s | Riders boarded, aboard, gave up | Rules 2 and 3 | Wall (s a simulated hour) | State hash |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| freiburg | 1 | off | 10:00 | 1527 | 0 | 0 | 0 | 0 | 60.3 | - | - | - | - | 48, 0, 0 | - | 3.6 | 4133998151 |
| freiburg | 2 | off | 10:00 | 1508 | 0 | 0 | 0 | 0 | 59.0 | - | - | - | - | 61, 0, 0 | - | 3.6 | 2336246848 |
| freiburg | 3 | off | 10:00 | 1522 | 0 | 0 | 0 | 0 | 61.3 | - | - | - | - | 46, 0, 0 | - | 3.7 | 2104982395 |
| freiburg | 1 | buses | 10:00 | 1529 | 0 | 0 | 0 | 0 | 60.9 | 30 of 30 | 0 | 0 | 0 | 48, 0, 0 | passes | 3.9 | 1874125751 |
| freiburg | 2 | buses | 10:00 | 1506 | 0 | 0 | 1 | 0 | 61.3 | 30 of 30 | 0 | 0 | 0 | 61, 0, 0 | passes | 4.0 | 4006205944 |
| freiburg | 3 | buses | 10:00 | 1523 | 0 | 0 | 0 | 0 | 63.6 | 30 of 30 | 0 | 0 | 0 | 46, 0, 0 | passes | 4.1 | 2796946997 |
| freiburg | 1 | buses-trains | 10:00 | 1526 | 0 | 0 | 0 | 0 | 61.1 | 30 of 30 | 0 | 0 | 0 | 48, 0, 0 | passes | 4.5 | 2770525810 |
| munich | 1 | off | 10:00 | 2572 | 0 | 0 | 4 | 0 | 92.6 | - | - | - | - | 28, 0, 0 | - | 4.1 | 2947826122 |
| munich | 2 | off | 10:00 | 2533 | 0 | 0 | 1 | 0 | 73.7 | - | - | - | - | 43, 0, 0 | - | 4.0 | 2589680056 |
| munich | 3 | off | 10:00 | 2542 | 0 | 0 | 7 | 0 | 93.8 | - | - | - | - | 19, 0, 0 | - | 4.2 | 2177804968 |
| munich | 1 | buses | 10:00 | 2553 | 0 | 0 | 5 | 0 | 98.9 | 30 of 30 | 0 | 0 | 0 | 59, 0, 0 | passes | 4.8 | 584580902 |
| munich | 2 | buses | 10:00 | 2512 | 0 | 0 | 2 | 0 | 77.0 | 30 of 30 | 0 | 0 | 0 | 82, 0, 0 | passes | 4.1 | 1548777398 |
| munich | 3 | buses | 10:00 | 2525 | 0 | 1 | 3 | 0 | 92.8 | 30 of 30 | 0 | 0 | 0 | 55, 0, 0 | passes | 4.4 | 3773762075 |
| munich | 1 | buses-trains | 10:00 | 2552 | 0 | 0 | 2 | 0 | 93.2 | 30 of 30 | 0 | 0 | 0 | 60, 0, 0 | passes | 5.7 | 31333665 |
| sindelfingen | 1 | off | 10:00 | 444 | 0 | 0 | 0 | 0 | 17.1 | - | - | - | - | - | - | 0.3 | 3646933162 |
| sindelfingen | 2 | off | 10:00 | 444 | 0 | 0 | 0 | 0 | 17.3 | - | - | - | - | - | - | 0.2 | 2776216132 |
| sindelfingen | 3 | off | 10:00 | 445 | 0 | 0 | 0 | 0 | 16.8 | - | - | - | - | - | - | 0.2 | 3931783780 |
| sindelfingen | 1 | buses | 10:00 | 444 | 0 | 0 | 0 | 0 | 17.1 | - | - | - | - | - | passes | 0.2 | 3646933162 |
| sindelfingen | 2 | buses | 10:00 | 444 | 0 | 0 | 0 | 0 | 17.3 | - | - | - | - | - | passes | 0.3 | 2776216132 |
| sindelfingen | 3 | buses | 10:00 | 445 | 0 | 0 | 0 | 0 | 16.8 | - | - | - | - | - | passes | 0.2 | 3931783780 |
| sindelfingen | 1 | buses-trains | 10:00 | 444 | 0 | 0 | 0 | 0 | 17.1 | - | - | - | - | - | passes | 0.3 | 1671681932 |
| philadelphia | 1 | off | 10:00 | 4696 | 0 | 0 | 10 | 0 | 149.4 | - | - | - | - | 53, 0, 0 | - | 11.3 | 3143948106 |
| philadelphia | 2 | off | 10:00 | 4589 | 0 | 0 | 13 | 0 | 159.3 | - | - | - | - | 60, 0, 0 | - | 11.3 | 2640449611 |
| philadelphia | 3 | off | 10:00 | 4691 | 0 | 0 | 4 | 0 | 146.7 | - | - | - | - | 58, 0, 0 | - | 11.8 | 1770149306 |
| philadelphia | 1 | buses | 10:00 | 4668 | 0 | 0 | 8 | 0 | 153.8 | 90 of 90 | 0 | 0 | 0 | 127, 0, 0 | passes | 12.4 | 3278504361 |
| philadelphia | 2 | buses | 10:00 | 4554 | 0 | 0 | 7 | 0 | 163.9 | 90 of 90 | 0 | 0 | 0 | 131, 0, 0 | passes | 13.2 | 2535405116 |
| philadelphia | 3 | buses | 10:00 | 4665 | 0 | 0 | 7 | 0 | 153.9 | 90 of 90 | 0 | 0 | 1 | 118, 0, 0 | passes | 13.1 | 3929593691 |
| philadelphia | 1 | buses-trains | 10:00 | 4668 | 0 | 0 | 8 | 0 | 153.8 | 90 of 90 | 0 | 0 | 0 | 127, 0, 0 | passes | 13.5 | 4213720932 |
| luebeck | 1 | off | 10:00 | 2511 | 0 | 0 | 0 | 0 | 122.4 | - | - | - | - | - | - | 5.0 | 3227825111 |
| luebeck | 2 | off | 10:00 | 2573 | 1 | 1 | 0 | 0 | 135.2 | - | - | - | - | - | - | 5.0 | 935702319 |
| luebeck | 3 | off | 10:00 | 2501 | 0 | 0 | 0 | 0 | 132.2 | - | - | - | - | - | - | 4.7 | 2659926032 |
| luebeck | 1 | buses | 10:00 | 2501 | 0 | 0 | 0 | 0 | 125.3 | 120 of 120 | 0 | 0 | 0 | 123, 0, 0 | passes | 5.6 | 1773118854 |
| luebeck | 2 | buses | 10:00 | 2537 | 1 | 1 | 0 | 0 | 134.2 | 120 of 120 | 0 | 0 | 0 | 142, 0, 0 | passes | 5.7 | 3736457810 |
| luebeck | 3 | buses | 10:00 | 2491 | 0 | 0 | 0 | 0 | 133.4 | 120 of 120 | 0 | 0 | 0 | 115, 0, 0 | passes | 5.7 | 3415930794 |
| luebeck | 1 | buses-trains | 10:00 | 2501 | 0 | 0 | 0 | 0 | 125.3 | 120 of 120 | 0 | 0 | 0 | 123, 0, 0 | passes | 9.1 | 3725281548 |
| york | 1 | off | 10:00 | 1806 | 25 | 2 | 0 | 0 | 85.7 | - | - | - | - | - | - | 10.7 | 1500955665 |
| york | 2 | off | 10:00 | 1811 | 23 | 0 | 1 | 0 | 82.2 | - | - | - | - | - | - | 11.0 | 2895118940 |
| york | 3 | off | 10:00 | 1788 | 26 | 0 | 0 | 0 | 79.4 | - | - | - | - | - | - | 9.1 | 3154094569 |
| york | 1 | buses | 10:00 | 1794 | 25 | 2 | 0 | 0 | 92.3 | 150 of 150 | 0 | 0 | 0 | 20, 0, 0 | passes | 11.9 | 2903729454 |
| york | 2 | buses | 10:00 | 1785 | 23 | 0 | 0 | 0 | 84.6 | 150 of 150 | 0 | 0 | 0 | 30, 0, 0 | passes | 11.5 | 2957587882 |
| york | 3 | buses | 10:00 | 1780 | 26 | 0 | 0 | 0 | 84.2 | 150 of 150 | 0 | 0 | 0 | 20, 0, 0 | passes | 9.8 | 561189179 |
| york | 1 | buses-trains | 10:00 | 1794 | 25 | 2 | 0 | 0 | 92.3 | 150 of 150 | 0 | 0 | 0 | 20, 0, 0 | passes | 12.3 | 2181279464 |
| london-city-airport | 1 | off | 10:00 | 1938 | 0 | 0 | 4 | 0 | 116.1 | - | - | - | - | 7, 0, 0 | - | 5.5 | 3286878865 |
| london-city-airport | 2 | off | 10:00 | 1949 | 0 | 0 | 102 | 0 | 452.9 | - | - | - | - | 14, 0, 0 | - | 8.4 | 3662393622 |
| london-city-airport | 3 | off | 10:00 | 1907 | 0 | 1 | 30 | 0 | 222.4 | - | - | - | - | 16, 0, 0 | - | 6.2 | 2064423586 |
| london-city-airport | 1 | buses | 10:00 | 1916 | 0 | 0 | 14 | 0 | 149.0 | 50 of 50 | 0 | 0 | 1 | 43, 0, 0 | passes | 6.9 | 4094562999 |
| london-city-airport | 2 | buses | 10:00 | 1932 | 0 | 0 | 18 | 0 | 192.3 | 50 of 50 | 0 | 0 | 0 | 45, 0, 0 | passes | 7.1 | 72762190 |
| london-city-airport | 3 | buses | 10:00 | 1889 | 0 | 1 | 91 | 0 | 387.0 | 45 of 50 | blocked 5 | 0 | 2 | 46, 0, 1 | fails 2. no bus or train standing over 1,800 s | 8.8 | 2970642393 |
| london-city-airport | 1 | buses-trains | 10:00 | 1916 | 0 | 0 | 14 | 0 | 149.0 | 50 of 50 | 0 | 0 | 1 | 43, 0, 0 | passes | 6.0 | 1554969780 |
| heathrow | 1 | off | 10:00 | 4201 | 36 | 642 | 1 | 0 | 131.2 | - | - | - | - | 0, 0, 0 | - | 301.3 | 3165559541 |
| heathrow | 2 | off | 10:00 | 4218 | 31 | 620 | 3 | 0 | 139.0 | - | - | - | - | 0, 0, 0 | - | 245.2 | 977270395 |
| heathrow | 3 | off | 10:00 | 4228 | 39 | 647 | 2 | 0 | 135.6 | - | - | - | - | 0, 0, 0 | - | 361.3 | 810668628 |
| heathrow | 1 | buses | 10:00 | 4135 | 36 | 326 | 1 | 0 | 136.6 | 130 of 130 | 0 | 0 | 0 | 282, 1, 316 | passes | 327.1 | 4202779634 |
| heathrow | 2 | buses | 10:00 | 4144 | 31 | 278 | 1 | 0 | 143.1 | 130 of 130 | 0 | 0 | 0 | 264, 0, 336 | passes | 299.5 | 3247227963 |
| heathrow | 3 | buses | 10:00 | 4167 | 39 | 282 | 9 | 0 | 145.7 | 130 of 130 | 0 | 0 | 0 | 265, 0, 356 | passes | 395.4 | 388660868 |
| heathrow | 1 | buses-trains | 10:00 | 4135 | 36 | 326 | 1 | 0 | 136.6 | 130 of 130 | 0 | 0 | 0 | 282, 1, 316 | passes | 287.4 | 1921963012 |
| zurich-airport | 1 | off | 10:00 | 4222 | 11 | 4 | 3 | 0 | 139.9 | - | - | - | - | 25, 0, 0 | - | 383.8 | 4140985761 |
| zurich-airport | 2 | off | 10:00 | 4227 | 6 | 2 | 1 | 0 | 149.4 | - | - | - | - | 21, 0, 0 | - | 360.7 | 2812607954 |
| zurich-airport | 3 | off | 10:00 | 4293 | 5 | 1 | 1 | 0 | 159.6 | - | - | - | - | 15, 0, 0 | - | 332.3 | 4002348122 |
| zurich-airport | 1 | buses | 10:00 | 4120 | 11 | 4 | 9 | 0 | 159.2 | 110 of 110 | 0 | 0 | 0 | 124, 0, 2 | passes | 380.4 | 1914876077 |
| zurich-airport | 2 | buses | 10:00 | 4133 | 6 | 2 | 11 | 0 | 161.7 | 110 of 110 | 0 | 0 | 0 | 115, 0, 0 | passes | 332.6 | 1446277915 |
| zurich-airport | 3 | buses | 10:00 | 4195 | 5 | 1 | 8 | 0 | 166.6 | 110 of 110 | 0 | 0 | 0 | 110, 0, 0 | passes | 334.2 | 2629741423 |
| zurich-airport | 1 | buses-trains | 10:00 | 4120 | 11 | 4 | 6 | 0 | 155.6 | 110 of 110 | 0 | 0 | 0 | 129, 0, 0 | passes | 309.3 | 975492663 |
| boston-logan | 1 | off | 10:00 | 4327 | 0 | 0 | 155 | 0 | 516.6 | - | - | - | - | 0, 0, 0 | - | 61.0 | 1567582103 |
| boston-logan | 2 | off | 10:00 | 4298 | 0 | 0 | 130 | 0 | 425.4 | - | - | - | - | 0, 0, 0 | - | 57.3 | 1418995053 |
| boston-logan | 3 | off | 10:00 | 4309 | 1 | 0 | 154 | 1 | 496.7 | - | - | - | - | 0, 0, 0 | - | 61.2 | 3513209345 |
| boston-logan | 1 | buses | 10:00 | 4308 | 0 | 0 | 201 | 0 | 594.0 | 160 of 160 | 0 | 0 | 4 | 48, 0, 0 | passes | 69.2 | 3696345486 |
| boston-logan | 2 | buses | 10:00 | 4285 | 0 | 0 | 136 | 0 | 435.8 | 160 of 160 | 0 | 0 | 3 | 49, 0, 1 | passes | 52.7 | 2186067387 |
| boston-logan | 3 | buses | 10:00 | 4285 | 0 | 0 | 157 | 0 | 440.8 | 143 of 160 | blocked 17 | 0 | 7 | 42, 0, 4 | passes | 62.1 | 3674768993 |
| boston-logan | 1 | buses-trains | 10:00 | 4308 | 0 | 0 | 201 | 0 | 594.0 | 160 of 160 | 0 | 0 | 4 | 48, 0, 0 | passes | 66.1 | 3254406030 |


## Bus stands of 300 s or longer

| City | Seed | Transit | Block | At | From | Seconds | In the engine |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| philadelphia | 3 | buses | ln:10768/1 | r:1595#1 | 07:59 | 414 | listed as blocked |
| london-city-airport | 1 | buses | ln:10624/1 | r:181#0 | 08:39 | 346 | listed as blocked |
| london-city-airport | 3 | buses | ln:10624/1 | r:181#0 | 08:13 | 1911 | listed as blocked |
| london-city-airport | 3 | buses | ln:10624/1 | r:181#0 | 08:45 | 988 | listed as blocked |
| london-city-airport | 1 | buses-trains | ln:10624/1 | r:181#0 | 08:39 | 346 | listed as blocked |
| boston-logan | 1 | buses | ln:24931/0 | r:3529#0 | 08:15 | 581 | listed as blocked |
| boston-logan | 1 | buses | ln:24928/0 | r:1815#0 | 08:22 | 742 | listed as blocked |
| boston-logan | 1 | buses | ln:24922/1 | r:1912#1 | 08:23 | 504 | listed as blocked |
| boston-logan | 1 | buses | ln:24925/1 | r:517#0 | 08:38 | 441 | listed as blocked |
| boston-logan | 2 | buses | ln:24928/1 | r:1912#1 | 07:48 | 376 | listed as blocked |
| boston-logan | 2 | buses | ln:24928/1 | r:487#0 | 08:40 | 391 | listed as blocked |
| boston-logan | 2 | buses | ln:24922/1 | r:1912#1 | 08:51 | 334 | listed as blocked |
| boston-logan | 3 | buses | ln:24922/1 | r:1912#1 | 07:53 | 395 | listed as blocked |
| boston-logan | 3 | buses | ln:24925/1 | r:521#0 | 08:09 | 671 | listed as blocked |
| boston-logan | 3 | buses | ln:24925/0 | r:517#0 | 08:12 | 547 | listed as blocked |
| boston-logan | 3 | buses | ln:24922/0 | r:1912#1 | 08:17 | 1105 | listed as blocked |
| boston-logan | 3 | buses | ln:24922/1 | r:1912#1 | 08:17 | 1102 | listed as blocked |
| boston-logan | 3 | buses | ln:24925/0 | r:523#0 | 08:26 | 320 | listed as blocked |
| boston-logan | 3 | buses | ln:24928/1 | r:1815#0 | 08:48 | 556 | listed as blocked |
| boston-logan | 1 | buses-trains | ln:24931/0 | r:3529#0 | 08:15 | 581 | listed as blocked |
| boston-logan | 1 | buses-trains | ln:24928/0 | r:1815#0 | 08:22 | 742 | listed as blocked |
| boston-logan | 1 | buses-trains | ln:24922/1 | r:1912#1 | 08:23 | 504 | listed as blocked |
| boston-logan | 1 | buses-trains | ln:24925/1 | r:517#0 | 08:38 | 441 | listed as blocked |


## Runs late or not started at the end

| City | Seed | Transit | Run | State | Planned from | Delay (s) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
