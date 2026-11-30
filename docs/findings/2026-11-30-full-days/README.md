# Full days and higher demand: a baseline of the ten cities (TASK-441)

2026-11-30, `origin/main` `43736699` (last commit in `src` and `fixtures/projects`: `27e8f847`), Node 24.21.0. Nothing under `src/` or
`fixtures/` changed, and no cause was looked for. `main` moved to `f5dd4a93` during the runs: `src/render` only, so the simulation is the same.
Runner: `bench/day-run.ts`, each run as `probeMorning` (bundled archive with its own signals, `defaultScenario('grid5x5', seed)`, mode choice on).

```
npm run day-run -- <dir> --city <the other eight> --seed 1-3 --jobs 5 --resume
npm run day-run -- <dir> --city heathrow,zurich-airport --seed 1-3 --limit 45 --jobs 2 --resume
npm run day-run -- <dir> --city freiburg,munich,luebeck --scale 0.5,1 --to 10 --jobs 2 --resume
```

![Respawns and failed car trips](full-days.png)

## Result

1. **The direction document's numbers repeat exactly**, all twelve rows that can be compared. One seed hid the spread of respawns:
   London City has 50, **244** and 6 on seeds 1 to 3, Munich 198, 59 and 44.
2. **Boston has the most respawns** (281, 365, 251) with a mean delay of 442 to 498 s; its day was not in the document. Seed 2 also has
   35 gridlocked trips, and 48 trips open from 22:00 to 24:00, the same count each hour.
3. **York, London City and Zurich lose trips**: York 235 to 263 (6.5 to 7.3% of requested), London City 169 to 186 (4.5 to 4.9%),
   Zurich 164 (1.9%, one finished day). Every other finished run is at or under 0.5%.
4. **Unfinished: Heathrow on all three seeds, Zurich on two**, at 45 minutes of wall time. Zurich seed 2 needed 42 minutes of stepping, Boston 26
   to 34, every other city under 4.
5. At 0.5 and 1.0 no city has cleared by 10:00: 1,259 to 10,464 trips are open, with 1,169 to 5,812 respawns.

## Days, 07:00 to 24:00, demand 0.15

Requested: car trips due by the end, released or held back (their person or car is not there); requested = held + completed + failed +
unfinished. Drains: no released trip due over 15 minutes before the end is open, none was given up as gridlocked, and no head has stood
300 s at the end (a respawn comes at 180 s, so read the respawns as well). A cut row shows the counters at its last full simulated hour.

| City | Demand | Seed | Requested | Held | Completed | Failed | Unfinished | Respawns | Gridlocked | Mean delay (s) | Worst delay (s) | Drains | Peak driving | Step wall / CPU (s per simulated h) | State hash |
| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| freiburg | 0.15 | 1 | 3056 | 0 | 3052 | 4 (no_parking 3, no_route 1) | 0 | 0 | 0 | 55.7 | 319 | yes | 98 | 4.5 / 4.6 | 4140254199 |
| freiburg | 0.15 | 2 | 3014 | 0 | 3009 | 5 (no_parking 4, no_route 1) | 0 | 0 | 0 | 55.4 | 235 | yes | 101 | 6.1 / 5.3 | 3694723938 |
| freiburg | 0.15 | 3 | 3042 | 0 | 3038 | 4 (no_parking 4) | 0 | 1 | 0 | 58.2 | 272 | yes | 90 | 6.2 / 5.5 | 2285042588 |
| munich | 0.15 | 1 | 5150 | 0 | 5018 | 12 (gridlocked 11, no_parking 1) | 120 | 198 | 11 | 125.2 | 3865 | no | 162 | 7.1 / 7.3 | 2909921703 |
| munich | 0.15 | 2 | 5056 | 0 | 5046 | 10 (gridlocked 10) | 0 | 59 | 10 | 94.6 | 3850 | no | 150 | 4.2 / 4.4 | 3554902032 |
| munich | 0.15 | 3 | 5108 | 0 | 5108 | 0 | 0 | 44 | 0 | 104.1 | 4173 | yes | 150 | 4.2 / 4.5 | 173182046 |
| sindelfingen | 0.15 | 1 | 888 | 0 | 888 | 0 | 0 | 0 | 0 | 17.3 | 151 | yes | 15 | 0.3 / 0.5 | 1901234430 |
| sindelfingen | 0.15 | 2 | 888 | 0 | 888 | 0 | 0 | 0 | 0 | 17.5 | 113 | yes | 15 | 0.3 / 0.5 | 3969361830 |
| sindelfingen | 0.15 | 3 | 890 | 0 | 890 | 0 | 0 | 0 | 0 | 17.7 | 126 | yes | 16 | 0.3 / 0.5 | 3438221146 |
| philadelphia | 0.15 | 1 | 9274 | 0 | 9264 | 10 (no_parking 10) | 0 | 12 | 0 | 117.9 | 1414 | yes | 312 | 11.4 / 11.7 | 3721571716 |
| philadelphia | 0.15 | 2 | 9088 | 0 | 9078 | 10 (no_parking 10) | 0 | 3 | 0 | 118.0 | 1126 | yes | 373 | 11.1 / 11.6 | 2924581698 |
| philadelphia | 0.15 | 3 | 9278 | 0 | 9265 | 13 (no_parking 13) | 0 | 2 | 0 | 114.8 | 804 | yes | 350 | 9.5 / 10.0 | 2352225639 |
| luebeck | 0.15 | 1 | 5012 | 0 | 4994 | 18 (no_parking 18) | 0 | 0 | 0 | 107.4 | 645 | yes | 211 | 3.9 / 4.1 | 2115096202 |
| luebeck | 0.15 | 2 | 5144 | 0 | 5124 | 20 (no_parking 19, stranded 1) | 0 | 1 | 0 | 114.2 | 636 | yes | 205 | 3.8 / 4.0 | 832734700 |
| luebeck | 0.15 | 3 | 5012 | 0 | 4992 | 20 (no_parking 20) | 0 | 0 | 0 | 107.9 | 586 | yes | 204 | 4.1 / 4.4 | 3684744932 |
| york | 0.15 | 1 | 3636 | 0 | 3401 | 235 (no_parking 144, no_route 66, stranded 25) | 0 | 1 | 0 | 78.4 | 1459 | yes | 110 | 8.2 / 7.2 | 2521986607 |
| york | 0.15 | 2 | 3640 | 0 | 3399 | 241 (no_parking 164, no_route 54, stranded 23) | 0 | 0 | 0 | 74.9 | 1146 | yes | 100 | 8.1 / 7.2 | 4097968616 |
| york | 0.15 | 3 | 3594 | 0 | 3331 | 263 (no_parking 165, no_route 72, stranded 26) | 0 | 0 | 0 | 72.7 | 869 | yes | 91 | 6.6 / 6.4 | 2470239797 |
| london-city-airport | 0.15 | 1 | 3812 | 0 | 3626 | 186 (no_parking 155, no_route 31) | 0 | 50 | 0 | 151.7 | 2568 | yes | 274 | 10.4 / 10.1 | 752247551 |
| london-city-airport | 0.15 | 2 | 3816 | 0 | 3631 | 185 (gridlocked 1, no_parking 157, no_route 26, stranded 1) | 0 | 244 | 1 | 472.1 | 6119 | no | 450 | 11.3 / 11.7 | 3470662947 |
| london-city-airport | 0.15 | 3 | 3756 | 0 | 3587 | 169 (no_parking 131, no_route 38) | 0 | 6 | 0 | 96.1 | 1583 | yes | 195 | 9.3 / 9.6 | 1503796427 |
| heathrow | 0.15 | 1 | - | - | 4844 | 36 (0 gridlocked) | 0 open | 1 | 0 | - | - | cut at 45 min wall, 13:00 reached | - | 418.2 / 426.4 | 1361751112 |
| heathrow | 0.15 | 2 | - | - | 4840 | 31 (0 gridlocked) | 0 open | 4 | 0 | - | - | cut at 45 min wall, 12:00 reached | - | 520.5 / 522.9 | 3243818146 |
| heathrow | 0.15 | 3 | - | - | 4749 | 39 (0 gridlocked) | 126 open | 1 | 0 | - | - | cut at 45 min wall, 11:00 reached | - | 665.4 / 671.1 | 1226849453 |
| zurich-airport | 0.15 | 1 | - | - | 7169 | 178 (0 gridlocked) | 272 open | 9 | 0 | - | - | cut at 45 min wall, 18:00 reached | - | 231.4 / 229.2 | 2369021154 |
| zurich-airport | 0.15 | 2 | 8438 | 0 | 8274 | 164 (no_parking 155, no_route 3, stranded 6) | 0 | 4 | 0 | 109.3 | 1535 | yes | 369 | 147.3 / 146.3 | 804866318 |
| zurich-airport | 0.15 | 3 | - | - | 5972 | 96 (1 gridlocked) | 337 open | 6 | 1 | - | - | cut at 45 min wall, 17:00 reached | - | 258.6 / 256.5 | 3092861118 |
| boston-logan | 0.15 | 1 | 8652 | 0 | 8647 | 5 (no_parking 5) | 0 | 281 | 0 | 497.7 | 6659 | yes | 727 | 91.5 / 85.7 | 147804725 |
| boston-logan | 0.15 | 2 | 8518 | 0 | 8430 | 40 (gridlocked 35, no_parking 4, stranded 1) | 48 | 365 | 35 | 442.4 | 5537 | no | 791 | 113.0 / 106.5 | 3415625143 |
| boston-logan | 0.15 | 3 | 8576 | 0 | 8571 | 5 (no_parking 5) | 0 | 251 | 0 | 485.4 | 6688 | yes | 753 | 119.6 / 113.4 | 2938265052 |

## Mornings, 07:00 to 10:00, higher demand

| City | Demand | Seed | Requested | Held | Completed | Failed | Unfinished | Respawns | Gridlocked | Mean delay (s) | Worst delay (s) | Drains | Peak driving | Step wall / CPU (s per simulated h) | State hash |
| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| freiburg | 0.5 | 1 | 4853 | 0 | 3563 | 31 (gridlocked 29, no_parking 2) | 1259 | 1169 | 29 | 1258.1 | 7814 | no | 1361 | 145.1 / 138.8 | 3957995052 |
| freiburg | 1 | 1 | 9250 | 0 | 2885 | 152 (gridlocked 148, no_parking 4) | 6213 | 3542 | 148 | 1168.2 | 9024 | no | 2570 | 277.7 / 274.3 | 2330177446 |
| munich | 0.5 | 1 | 7065 | 0 | 5263 | 17 (gridlocked 17) | 1785 | 1598 | 17 | 1442.5 | 8451 | no | 2387 | 200.1 / 191.1 | 2943746571 |
| munich | 1 | 1 | 13399 | 0 | 4163 | 106 (gridlocked 106) | 9130 | 4309 | 106 | 1590.0 | 9257 | no | 4055 | 423.1 / 416.5 | 2551859557 |
| luebeck | 0.5 | 1 | 7339 | 0 | 4883 | 85 (gridlocked 83, no_parking 2) | 2371 | 2515 | 83 | 1158.0 | 8687 | no | 2387 | 224.7 / 220.5 | 449854336 |
| luebeck | 1 | 1 | 14005 | 0 | 3246 | 295 (gridlocked 295) | 10464 | 5812 | 295 | 1359.8 | 8860 | no | 3798 | 353.8 / 349.6 | 1619043955 |

## Against the direction document (`b37441ed`, seed 1)

| Run | Document | Now |
| --- | --- | --- |
| Freiburg, Lübeck, Philadelphia days | 3,056 / 4 failed / 0 respawns; 5,012 / 18 / 0; 9,274 / 10 / **12** | equal |
| Munich day | 5,150, 12 failed, 120 unfinished, **198** respawns | equal |
| London City day | 3,812, **186** failed, **50** respawns | equal |
| York day | 3,636, **235** failed, 1 respawn | equal |
| Freiburg 50% and 100% | 3,563 completed, 1,259 open, 1,169 respawns; 2,885, 6,213, 3,542 | equal |
| Munich and Lübeck 100% | 4,163, 9,130, 4,309; 3,246, 10,464, 5,812 | equal |
| York morning | 25 no parking | equal (one extra run) |
| Boston morning | 155 respawns | 155 at 10:00 of the day |

The causes of failure and the mean delays given there are equal too. Munich's hashes equal those of `2026-11-30-munich-day` on all three seeds.

**What merged in between** (`git log b37441ed..43736699 -- src fixtures`): opt-in Heathrow rules, off (TASK-398); helicopters and merged pads,
with a rebuilt **Zurich** archive (TASK-399); bus lines, the train prototype and the bus prototype, not wired or off (TASK-421, 423, 424). Nothing
that moves cars. **No Munich archive**: that file last changed at `00246cb3`, before the document.

## Where the failures sit

Finished days, all seeds together, by the kind of the trip's destination.

| City (days) | No parking | No route | Stranded | Gridlocked |
| --- | --- | --- | --- | --- |
| York (3) | 473: homes 224, gateways 176, shops 38, work 35 | 192: gateways | 74: gateways 72, homes 2 | 0 |
| London City (3) | 443: homes 344, gateways 99 | 95: gateways | 1: home | 1: gateway |
| Zurich (1) | 155: homes 85, gateways 64, work 6 | 3: gateways | 6: homes | 0 |
| Lübeck (3) | 57: gateways | 0 | 1: home | 0 |
| Philadelphia (3) | 33: gateways | 0 | 0 | 0 |
| Freiburg (3) | 11: gateways 10, home 1 | 2: gateways | 0 | 0 |
| Munich (3) | 1: gateway | 0 | 0 | 21: homes 19, gateways 2 |
| Boston (3) | 14 | 0 | 1 | 35, all on seed 2 |
| Sindelfingen (3) | 0 | 0 | 0 | 0 |

- All 292 `no_route` failures are trips out of the map, as are 72 of the 83 stranded ones: all 72 to York's `p:3672` (24, 23, 25 a seed).
  York's `p:3689` alone has 82 `no_route` and 72 `no_parking`. London City's largest are the homes `p:3020`, `p:2948` and `p:2950`
  (no parking) and the gateways `p:2637`, `p:2643` and `p:2646` (no route).
- By time: York 23 to 26 by 10:00, then nothing until 14:00 and the rest after it. London City at most one before 14:00. Zurich seed 2: 6 by
  10:00, 155 after 14:00. Respawns: London City's all before 10:00, Philadelphia's before 09:00, Boston's before 10:00 (145 to 190) and again
  from 16:00, Munich's nearly all after 14:00.

## Limits

- The machine was shared (54 to 100% busy when read). Wall and CPU times compare loosely. Hashes do not depend on it: 18 day runs (York, London City, Philadelphia, Lübeck,
  Munich, Freiburg, three seeds) were run twice and every result but the timing was equal.
- How far a cut run got depends on the machine; a faster or idle one would finish Zurich. Heathrow's first four simulated hours took 145 to 913 s
  each. By its cut Heathrow had 1 to 4 respawns and 31 to 39 failed trips on the three seeds; Zurich's cut seeds 178 and 96.
- Two Zurich runs were stopped by me at 36 minutes by mistake and run again from the start.
- One seed at 0.5 and 1.0, three cities. Not run: mode choice off, other cities above 0.15, higher-demand full days, e2e.
