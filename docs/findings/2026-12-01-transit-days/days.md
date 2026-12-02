Code 4a96db1b, 40 runs. Synthetic traffic and service, not observed.

## Rules

- pass: a city without a line is the same on as off. 2 runs
- pass: 2. no bus respawned or failed. 18 runs
- FAIL: 2. no bus or train standing over 1,800 s. 20 runs
  - philadelphia seed 2 buses: ln:10768/0 at r:1187#2, not listed, from 07:32 for 59242 s
  - philadelphia seed 2 buses: ln:10774/1 at r:1187#2, not listed, from 07:33 for 59209 s
  - philadelphia seed 2 buses: ln:10771/1 at r:844#0, listed as blocked, from 07:34 for 59148 s
  - philadelphia seed 2 buses: ln:10768/1 at r:844#0, not listed, from 07:41 for 58683 s
  - philadelphia seed 2 buses: ln:10774/0 at r:1644#2, listed as blocked, from 07:48 for 58279 s
- FAIL: 2. no bus past the end of its lane at the end. 20 runs
  - philadelphia seed 2 buses: ln:10771/0 at r:1187#2, 999167 m
- pass: 2. no bus waiting over 1,800 s to leave a stop. 20 runs
- pass: 2. every run done, cancelled or open with a reason; calls and trains add up. 20 runs
- pass: 3. boarded = alighted + aboard, for buses and trains. 18 runs
- pass: 3. nobody waiting over 1,800 s at the end, or boarded after it. 18 runs

## Cities

Runs, spared jams and riders are sums over the seeds, the rest means.

| City | Bus runs done of due | Cancelled | Open at the end | Detours | Spared jams | Late: mean, worst (s) | Headway off plan (s) | Longest bus stand (s) | Worst wait to leave a stop (s) | Boarded a bus | Denied | Gave up | Car delay off, on (s) | Respawns off, on | Gridlocked off, on | Cars completed off, on | Step time, on over off |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| freiburg | 236 of 236 | 0 | 0 | 0 | 0 | 46, 358 | 13 | 183 | 6 | 4 | 0 | 0 | 55.5, 56.6 | 0.0, 0.5 | 0.0, 0.0 | 3031, 3031 | 1.09 |
| munich | 236 of 236 | 0 | 0 | 0 | 0 | 56, 418 | 15 | 87 | 5 | 137 | 0 | 0 | 72.6, 75.5 | 2.5, 3.5 | 0.0, 0.0 | 5106, 5066 | 1.11 |
| sindelfingen | no line | - | - | - | - | - | - | - | - | - | 0 | 0 | 17.4, 17.4 | 0.0, 0.0 | 0.0, 0.0 | 888, 888 | 0.90 |
| philadelphia | 374 of 708 | blocked 278 | late 1, not started 55 | missed_turn 3 | 545 | 80, 1038 | 28 | 59242 | 230 | 176 | 0 | 39 | 117.8, 142.0 | 10.5, 190.5 | 0.0, 30.0 | 9181, 8976 | 2.61 |
| luebeck | 944 of 944 | 0 | 0 | missed_turn 1 | 0 | 54, 254 | 7 | 47 | 18 | 530 | 0 | 0 | 108.0, 109.3 | 0.0, 0.0 | 0.0, 0.0 | 5067, 5021 | 1.09 |
| york | 1180 of 1180 | 0 | 0 | 0 | 0 | 53, 257 | 5 | 94 | 7 | 101 | 0 | 0 | 75.9, 79.3 | 1.0, 0.5 | 0.0, 0.0 | 3398, 3361 | 1.19 |
| london-city-airport | 404 of 404 | 0 | 0 | 0 | 2 | 111, 1144 | 32 | 452 | 6 | 107 | 0 | 0 | 177.2, 114.8 | 48.5, 14.0 | 0.5, 0.0 | 3639, 3602 | 1.28 |
| heathrow | 364 of 364 | 0 | 0 | 0 | 0 | 98, 399 | 15 | 47 | 9 | 548 | 2295 | 649 | 130.1, 136.4 | 1.5, 1.0 | 0.0, 0.0 | 4841, 4442 | 1.01 |
| zurich-airport | 308 of 308 | 0 | 0 | 0 | 1 | 112, 1222 | 52 | 287 | 135 | 210 | 24 | 2 | 137.0, 161.1 | 1.0, 10.0 | 0.0, 0.0 | 4231, 4131 | 1.01 |
| boston-logan | 425 of 448 | blocked 23 | 0 | 0 | 25 | 258, 2421 | 194 | 1153 | 33 | 94 | 0 | 1 | 447.9, 452.5 | 141.0, 134.5 | 0.0, 0.0 | 4333, 4297 | 1.03 |


## Every run

| City | Seed | Transit | Until | Cars completed | Failed | Open | Respawns | Gridlocked | Car delay (s) | Bus runs done | Cancelled | Open | Bus stands of 300 s | Riders boarded, aboard, gave up | Rules 2 and 3 | Wall (s a simulated hour) | State hash |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| freiburg | 1 | off | 24:00 | 3050 | 4 | 0 | 0 | 0 | 55.7 | - | - | - | - | 96, 0, 0 | - | 3.1 | 2300835987 |
| freiburg | 2 | off | 24:00 | 3011 | 5 | 0 | 0 | 0 | 55.2 | - | - | - | - | 122, 0, 0 | - | 3.1 | 1939780196 |
| freiburg | 1 | buses | 24:00 | 3054 | 4 | 0 | 0 | 0 | 56.3 | 118 of 118 | 0 | 0 | 0 | 96, 0, 0 | passes | 3.5 | 803979127 |
| freiburg | 2 | buses | 24:00 | 3007 | 5 | 0 | 1 | 0 | 56.9 | 118 of 118 | 0 | 0 | 0 | 122, 0, 0 | passes | 3.3 | 2120856809 |
| munich | 1 | off | 24:00 | 5145 | 1 | 0 | 4 | 0 | 77.6 | - | - | - | - | 56, 0, 0 | - | 2.8 | 957775582 |
| munich | 2 | off | 24:00 | 5066 | 0 | 0 | 1 | 0 | 67.5 | - | - | - | - | 86, 0, 0 | - | 2.8 | 2193181300 |
| munich | 1 | buses | 24:00 | 5107 | 1 | 0 | 5 | 0 | 81.5 | 118 of 118 | 0 | 0 | 0 | 117, 0, 0 | passes | 3.1 | 2373024493 |
| munich | 2 | buses | 24:00 | 5024 | 0 | 0 | 2 | 0 | 69.4 | 118 of 118 | 0 | 0 | 0 | 164, 0, 0 | passes | 3.0 | 1645897729 |
| sindelfingen | 1 | off | 24:00 | 888 | 0 | 0 | 0 | 0 | 17.3 | - | - | - | - | - | - | 0.2 | 400955571 |
| sindelfingen | 2 | off | 24:00 | 888 | 0 | 0 | 0 | 0 | 17.5 | - | - | - | - | - | - | 0.1 | 2771200881 |
| sindelfingen | 1 | buses | 24:00 | 888 | 0 | 0 | 0 | 0 | 17.3 | - | - | - | - | - | passes | 0.2 | 400955571 |
| sindelfingen | 2 | buses | 24:00 | 888 | 0 | 0 | 0 | 0 | 17.5 | - | - | - | - | - | passes | 0.1 | 2771200881 |
| philadelphia | 1 | off | 24:00 | 9299 | 11 | 0 | 8 | 0 | 115.7 | - | - | - | - | 110, 0, 0 | - | 7.0 | 2785495550 |
| philadelphia | 2 | off | 24:00 | 9063 | 9 | 0 | 13 | 0 | 119.9 | - | - | - | - | 116, 0, 0 | - | 7.9 | 1996148271 |
| philadelphia | 1 | buses | 24:00 | 9217 | 11 | 0 | 7 | 0 | 117.6 | 354 of 354 | 0 | 0 | 2 | 256, 0, 0 | passes | 8.8 | 785302760 |
| philadelphia | 2 | buses | 24:00 | 8734 | 79 | 47 | 374 | 60 | 166.5 | 20 of 354 | blocked 278 | late 1, not started 55 | 5 | 139, 2, 39 | fails 2. no bus or train standing over 1,800 s; 2. no bus past the end of its lane at the end | 30.0 | 902815736 |
| luebeck | 1 | off | 24:00 | 5004 | 18 | 0 | 0 | 0 | 103.9 | - | - | - | - | - | - | 4.7 | 2324327089 |
| luebeck | 2 | off | 24:00 | 5130 | 20 | 0 | 0 | 0 | 112.0 | - | - | - | - | - | - | 4.7 | 989038391 |
| luebeck | 1 | buses | 24:00 | 4984 | 18 | 0 | 0 | 0 | 106.4 | 472 of 472 | 0 | 0 | 0 | 246, 0, 0 | passes | 5.7 | 3936664844 |
| luebeck | 2 | buses | 24:00 | 5057 | 21 | 0 | 0 | 0 | 112.1 | 472 of 472 | 0 | 0 | 0 | 284, 0, 0 | passes | 4.5 | 3844012237 |
| york | 1 | off | 24:00 | 3400 | 236 | 0 | 1 | 0 | 77.2 | - | - | - | - | - | - | 5.1 | 233679357 |
| york | 2 | off | 24:00 | 3396 | 242 | 0 | 1 | 0 | 74.7 | - | - | - | - | - | - | 5.6 | 870628328 |
| york | 1 | buses | 24:00 | 3377 | 235 | 0 | 0 | 0 | 81.6 | 590 of 590 | 0 | 0 | 0 | 41, 0, 0 | passes | 6.0 | 1710923796 |
| york | 2 | buses | 24:00 | 3344 | 242 | 0 | 1 | 0 | 77.1 | 590 of 590 | 0 | 0 | 0 | 60, 0, 0 | passes | 6.6 | 2225754215 |
| london-city-airport | 1 | off | 24:00 | 3632 | 184 | 0 | 7 | 0 | 86.5 | - | - | - | - | 14, 0, 0 | - | 7.4 | 155439417 |
| london-city-airport | 2 | off | 24:00 | 3645 | 185 | 0 | 90 | 1 | 267.9 | - | - | - | - | 31, 0, 0 | - | 8.7 | 1568461260 |
| london-city-airport | 1 | buses | 24:00 | 3586 | 186 | 0 | 14 | 0 | 107.9 | 202 of 202 | 0 | 0 | 0 | 71, 0, 0 | passes | 12.0 | 3045414233 |
| london-city-airport | 2 | buses | 24:00 | 3617 | 185 | 0 | 14 | 0 | 121.8 | 202 of 202 | 0 | 0 | 1 | 77, 0, 0 | passes | 8.6 | 2630190696 |
| heathrow | 1 | off | 12:00 | 4842 | 36 | 0 | 1 | 0 | 127.6 | - | - | - | - | 0, 0, 0 | - | 412.7 | 2067712276 |
| heathrow | 2 | off | 12:00 | 4840 | 31 | 0 | 2 | 0 | 132.6 | - | - | - | - | 0, 0, 0 | - | 330.9 | 4077167253 |
| heathrow | 1 | buses | 12:00 | 4461 | 36 | 0 | 0 | 0 | 134.0 | 182 of 182 | 0 | 0 | 0 | 282, 0, 316 | passes | 414.3 | 2901926136 |
| heathrow | 2 | buses | 12:00 | 4423 | 31 | 0 | 2 | 0 | 138.7 | 182 of 182 | 0 | 0 | 0 | 266, 0, 333 | passes | 340.0 | 2320414590 |
| zurich-airport | 1 | off | 12:00 | 4228 | 11 | 0 | 2 | 0 | 134.3 | - | - | - | - | 25, 0, 0 | - | 227.6 | 2408083064 |
| zurich-airport | 2 | off | 12:00 | 4234 | 6 | 0 | 0 | 0 | 139.7 | - | - | - | - | 19, 0, 0 | - | 221.6 | 1659289498 |
| zurich-airport | 1 | buses | 12:00 | 4125 | 11 | 0 | 9 | 0 | 159.1 | 154 of 154 | 0 | 0 | 0 | 124, 0, 2 | passes | 227.9 | 1143837920 |
| zurich-airport | 2 | buses | 12:00 | 4136 | 6 | 0 | 11 | 0 | 163.2 | 154 of 154 | 0 | 0 | 0 | 115, 0, 0 | passes | 224.1 | 751311297 |
| boston-logan | 1 | off | 12:00 | 4345 | 0 | 0 | 170 | 0 | 507.4 | - | - | - | - | 0, 0, 0 | - | 76.5 | 2803924844 |
| boston-logan | 2 | off | 12:00 | 4320 | 0 | 0 | 112 | 0 | 388.3 | - | - | - | - | 0, 0, 0 | - | 63.8 | 2618705517 |
| boston-logan | 1 | buses | 12:00 | 4322 | 0 | 0 | 122 | 0 | 445.6 | 210 of 224 | blocked 14 | 0 | 2 | 46, 0, 0 | passes | 76.9 | 1312764573 |
| boston-logan | 2 | buses | 12:00 | 4272 | 0 | 0 | 147 | 0 | 459.4 | 215 of 224 | blocked 9 | 0 | 4 | 48, 0, 1 | passes | 67.0 | 2382865566 |


## Bus stands of 300 s or longer

| City | Seed | Transit | Block | At | From | Seconds | In the engine |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| philadelphia | 1 | buses | ln:10771/0 | r:1223#3 | 08:00 | 676 | listed as blocked |
| philadelphia | 1 | buses | ln:10771/0 | r:1223#3 | 08:25 | 448 | listed as blocked |
| philadelphia | 2 | buses | ln:10768/0 | r:1187#2 | 07:32 | 59242 | - |
| philadelphia | 2 | buses | ln:10774/1 | r:1187#2 | 07:33 | 59209 | - |
| philadelphia | 2 | buses | ln:10771/1 | r:844#0 | 07:34 | 59148 | listed as blocked |
| philadelphia | 2 | buses | ln:10768/1 | r:844#0 | 07:41 | 58683 | - |
| philadelphia | 2 | buses | ln:10774/0 | r:1644#2 | 07:48 | 58279 | listed as blocked |
| london-city-airport | 2 | buses | ln:10624/1 | r:181#0 | 08:11 | 452 | listed as blocked |
| boston-logan | 1 | buses | ln:24931/1 | r:4388#0 | 08:04 | 376 | - |
| boston-logan | 1 | buses | ln:24925/0 | r:521#0 | 08:16 | 986 | listed as blocked |
| boston-logan | 2 | buses | ln:24922/1 | r:1912#1 | 07:56 | 574 | listed as blocked |
| boston-logan | 2 | buses | ln:24928/0 | r:1912#1 | 08:27 | 483 | listed as blocked |
| boston-logan | 2 | buses | ln:24925/1 | r:523#0 | 08:33 | 461 | listed as blocked |
| boston-logan | 2 | buses | ln:24928/0 | r:1815#0 | 08:47 | 1153 | listed as blocked |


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
| philadelphia | 2 | buses | pt:10772@36000 | waiting | 10:00 | - |
| philadelphia | 2 | buses | pt:10773@37200 | waiting | 10:20 | - |
| philadelphia | 2 | buses | pt:10772@38400 | waiting | 10:40 | - |
| philadelphia | 2 | buses | pt:10773@39600 | waiting | 11:00 | - |
| philadelphia | 2 | buses | pt:10772@40800 | waiting | 11:20 | - |
| philadelphia | 2 | buses | pt:10773@42000 | waiting | 11:40 | - |
| philadelphia | 2 | buses | pt:10772@43200 | waiting | 12:00 | - |
| philadelphia | 2 | buses | pt:10773@44400 | waiting | 12:20 | - |
| philadelphia | 2 | buses | pt:10772@45600 | waiting | 12:40 | - |
| philadelphia | 2 | buses | pt:10773@46800 | waiting | 13:00 | - |
| philadelphia | 2 | buses | pt:10772@48000 | waiting | 13:20 | - |
| philadelphia | 2 | buses | pt:10773@49200 | waiting | 13:40 | - |
| philadelphia | 2 | buses | pt:10772@50400 | waiting | 14:00 | - |
| philadelphia | 2 | buses | pt:10773@51600 | waiting | 14:20 | - |
| philadelphia | 2 | buses | pt:10772@52800 | waiting | 14:40 | - |
| philadelphia | 2 | buses | pt:10773@54000 | waiting | 15:00 | - |
| philadelphia | 2 | buses | pt:10772@55200 | waiting | 15:20 | - |
| philadelphia | 2 | buses | pt:10773@56400 | waiting | 15:40 | - |
| philadelphia | 2 | buses | pt:10772@57600 | waiting | 16:00 | - |
| philadelphia | 2 | buses | pt:10773@58200 | waiting | 16:10 | - |
| philadelphia | 2 | buses | pt:10772@58800 | waiting | 16:20 | - |
| philadelphia | 2 | buses | pt:10773@59400 | waiting | 16:30 | - |
| philadelphia | 2 | buses | pt:10772@60000 | waiting | 16:40 | - |
| philadelphia | 2 | buses | pt:10773@60600 | waiting | 16:50 | - |
| philadelphia | 2 | buses | pt:10772@61200 | waiting | 17:00 | - |
| philadelphia | 2 | buses | pt:10773@61800 | waiting | 17:10 | - |
| philadelphia | 2 | buses | pt:10772@62400 | waiting | 17:20 | - |
| philadelphia | 2 | buses | pt:10773@63000 | waiting | 17:30 | - |
| philadelphia | 2 | buses | pt:10772@63600 | waiting | 17:40 | - |
| philadelphia | 2 | buses | pt:10773@64200 | waiting | 17:50 | - |
| philadelphia | 2 | buses | pt:10772@64800 | waiting | 18:00 | - |
| philadelphia | 2 | buses | pt:10773@66000 | waiting | 18:20 | - |
| philadelphia | 2 | buses | pt:10772@67200 | waiting | 18:40 | - |
| philadelphia | 2 | buses | pt:10773@68400 | waiting | 19:00 | - |
| philadelphia | 2 | buses | pt:10772@69600 | waiting | 19:20 | - |
| philadelphia | 2 | buses | pt:10773@70800 | waiting | 19:40 | - |
| philadelphia | 2 | buses | pt:10772@72000 | waiting | 20:00 | - |
| philadelphia | 2 | buses | pt:10773@73800 | waiting | 20:30 | - |
| philadelphia | 2 | buses | pt:10772@75600 | waiting | 21:00 | - |
| philadelphia | 2 | buses | pt:10773@77400 | waiting | 21:30 | - |
| philadelphia | 2 | buses | pt:10772@79200 | waiting | 22:00 | - |
| philadelphia | 2 | buses | pt:10773@81000 | waiting | 22:30 | - |
| philadelphia | 2 | buses | pt:10772@82800 | waiting | 23:00 | - |
| philadelphia | 2 | buses | pt:10773@84600 | waiting | 23:30 | - |
