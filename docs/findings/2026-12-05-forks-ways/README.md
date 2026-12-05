# Forks and parallel ways (TASK-449, TASK-439)

2026-12-05, base `e31cf7b9`, branch `task/449-439-ways`. Package 2b of the geometry sprint. It covers the places of
TASK-492's re-audit (`docs/findings/2026-12-05-geometry-audit/`) in group A (fork and merge arms off the mapped line), E
(parallel ways drawn on each other) and J (two directions of one street drawn on each other), plus Heathrow `w03`.
There are four rules, A to D, each with its reason below. There are no OSM edits and no lists of ids. The ten bundled archives
were rebuilt once, at the end, with `bench/bundled-cities.ts`.

Results:
- **Group places (33):** 4 fixed, 9 better, 20 unchanged, none worse.
- **Whole audit list (737 places, all ten cities):** 87 change; Freiburg and Munich (archive identical to main) none.
- **Worse places:** none in the list; one outside it, Sindelfingen `n:139`.
- **Airside:** identical to the main references in all four airports.

## Rules

**A. TASK-449 rule 2: a street that runs on past a side branch keeps its line (`sideBySide`).**
- **Where it applies:** a split or merge outside the continuation rule. The side-by-side block follows the branch that:
  - has the trunk's street name, or among unnamed roads (a motorway and its slip) the trunk's class;
  - has the median-side edge;
  - has more lanes than the others.

  It applies only where the branches have room to part and ease over the speed taper.
- **Reason:** a side branch (turn lane, slip road) is added beside the through carriageway, which runs on in its own
  line: RASt 06 for turning lanes; RAA 2008 Ausfädelungs- and Einfädelungsstreifen; DMRB CD 122 diverges and merges.
  The mean line of the branches moved the through street off its lanes and back.
- **Where it fires:**
  - named roads: Heathrow `n:2533`, `n:3635`, `n:4323`, `n:5103`, `n:5653`; Philadelphia `n:473`; Boston `n:1814`;
  - by class: Heathrow `n:3615`, `n:3790`; Zurich `n:1117`, `n:2592`, `n:2957`.
- **The class wording:** this is what was added to `b143a332`. The test is T33.8: an unnamed motorway with an unnamed
  service road.

**B. A fork that splits one direction off a two-way street follows that direction's own line (`bendForks`).**
- **Where it applies:** a fork where exactly one branch is a direction of a two-way street.
- **Reason:** a two-way street is one carriageway, and its two directions share one centre line (RASt 06 cross-sections).
  Before, the fork's line, held on the ray or on the branches' mean line, took the street's direction away from its
  other direction:
  - Zurich `n:1098`: up to 6.6 m;
  - Heathrow `n:3918`.

  So the fork parted the street's two directions instead of parting the side road from the street.
- **Where it fires:** 21 nodes:
  - Boston `n:1897`, `n:1927`, `n:2343`, `n:2831`, `n:840`;
  - Heathrow `n:1278`, `n:2099`, `n:2287`, `n:2294`, `n:3859`, `n:3918`, `n:3925`, `n:5501`, `n:8648`;
  - Lübeck `n:1108`;
  - Sindelfingen `n:673`;
  - York `n:1211`;
  - Zurich `n:1098`, `n:47`, `n:885`, `n:924`.
- **Test:** T33.9. The street's direction stays on its own line: 0.26 m against 4.72 m without the rule.

**C. A slip lane is the lane that ends; the through lanes run straight on (`laneGains`, importer).**
- **Where it applies:** an untagged one-way trunk that carries its through road's lanes and a slip lane together, at a
  node with three one-way ends. The trunk is placed so that:
  - the through lanes run straight on;
  - the gained or dropped lane is on the slip's side.

  The placement runs on along plain two-end nodes of equal width, and the existing seam checks drop it where the seams
  do not meet. Below ground the trunk stays centred.
- **Reason:** RAA 2008 Einfädelungs- and Ausfädelungsstreifen. DMRB CD 122 (lane gain, lane drop) and AASHTO
  auxiliary lanes say the same: the auxiliary lane lies beside the through lanes. The Zurich trunks on SWISSIMAGE show
  this (TASK-449's earlier finding: the mapped line on the main lanes' divider).
- **Below ground (second attempt):** the first attempt also moved Munich's Trappentreutunnel `r:1030`. That separated
  its two directions (T39.2's `r:1030`/`r:687` overlap went), but it made the tunnel the nearest lane to the surface
  lot `pk:2048` (Gewerbehof Westend). The lot's connector then opened into the tunnel's lane 2, with no exit (T61).
  The roof also covered a sign at the ramp (`s16`, `s32`, `s33`).

  So a trunk below ground stays centred: no aerial shows a tunnel's lanes to check a placement against.

  The connector's cause is older: `layoutSnap` (`places.ts`) lets a lot snap to any car lane, tunnels and motorways
  included. On main, Boston's `pk:5077`, `pk:5085` and `pk:5297` already open onto the I-90 tunnel `r:2147`. The
  entrance rule's "no motorway, trunk or ramp" would fix both. That is a parking change, left to the lead.
- **Where it moves roads:**
  - Zurich: 11 motorway trunks (+1.75 m) and two service roads;
  - York: `r:3348`;
  - Heathrow: `r:7529`, `r:9638`;
  - Boston: `r:2840`, `r:4300`.
- **Test:** `tests/importers/lane-gains.test.ts`.

**D. Guessed widths fit the mapped spacing (TASK-439, `fitGuessedWidths`), per way, airport service roads excepted.**
- **The rule (TASK-439's candidate):** two ways mapped beside each other, with a width nobody mapped, give way to the
  mapped spacing.
- **Two additions:**
  - a fitted width belongs to its way, so the pieces a node splits it into keep one width (no step past the
    beside-run, Sindelfingen `n:1028`);
  - in an extract that maps aeroways, a service road closed to cars keeps its width. Such a road may be the
    ground-vehicle network (TASK-316), which the airside model owns. Without this exception Zurich's d1 ground
    vehicles served 713 instead of 715.
- **Reason:** two carriageways cannot lie on each other. Where both widths are guesses, the mapped distance between
  their lines bounds them.
- **Tests:** `tests/importers/fit-widths.test.ts`, including "airside roads are left to the airside model" (fails
  without the exception).

## Group places (re-shot at the same frame, main against branch)

| Place | Group | Result | Note |
|---|---|---|---|
| Zurich Z42 `n:1098` | J | **fixed** | the two directions of Flughofstrasse no longer part around the fork (B) |
| Boston B06 `n:840` | A | **fixed** | the fork is a clean split (B) |
| Zurich Z50 `n:1117` | A | **fixed** | the motorway runs straight, the slip peels off (A and C) |
| Heathrow 53 `r:10134` | J | **fixed** | Western Perimeter Road and Wallis Road one surface, no overlap (B) |
| Philadelphia P01 `r:1631` | A | better | East Penn Square straight, the crossing one band; the sharp corner at `n:625` stays |
| Zurich Z19 `n:2356` | E | better | the trunk's lanes run straight, the branch parts at a gore (C) |
| London City 42 `r:1131` | E | better | Barge House Road no longer drawn on its neighbour (D) |
| Heathrow 52 `r:3916` | J | better | the fork's tip narrower |
| Heathrow 54 `r:4896` | J | better | the side road's lanes join without the jog |
| Lübeck L05 `n:1105` | A | better | Marienstraße's hump at the fork gone |
| Zurich Z40 `n:924` | A | better | the branch aligned; the 0.25 m gore stub stays |
| Zurich Z05 `r:2093` | A | better | the diverge lane is clean |
| Sindelfingen r1029-r1178 `n:1028` | E | better | the two ways abut instead of overlapping; 5.9 m² overlap left at `n:1028` |
| Heathrow 31 `r:2928` | E | unchanged | airside service road, left to the airside model |
| Heathrow 49 `r:10410`, 50 `r:10288` | E | unchanged | the same |
| Heathrow w10 `r:5145` | E | unchanged | a `level` tag; not a width guess |
| Heathrow 32 `r:7931` | E | unchanged | Wagtail: tagged lanes, mapped data |
| Heathrow 33 `r:10563` | E | unchanged | not reached by the rules |
| Heathrow 51 `n:3619` | J | unchanged | a dual carriageway ending with lane changes (`convergingShifts`), not a fork |
| Heathrow w03 `r:8095` | K | unchanged | a road end; no rule here |
| Heathrow w23 `n:4697` | A | unchanged | |
| Sindelfingen r927-r997 `n:926` | E | unchanged | not reached by the rules |
| Philadelphia P13 `n:162` | E | unchanged | not reached by the rules |
| Munich r1189-r735 `n:734`, n305 `n:305` | A | unchanged | bridge arms: junction outline (package 2a) |
| Freiburg sc13 `n:1172` | A | unchanged | |
| York w01 `n:61` | A | unchanged | |
| London City 44 `n:1185`, 43 `n:838`, w04 `n:1015` | A | unchanged | roundabout arms (junction outline) |
| Zurich Z11 `n:3404`, Z35 `n:2979` | A | unchanged | |

## The whole list

| City | Places | Changed | Worse |
|---|---|---|---|
| Munich | 62 | 0 | |
| Freiburg | 91 | 0 | |
| Sindelfingen | 78 | 13 | |
| York | 63 | 2 | |
| London City | 62 | 2 | |
| Heathrow | 100 | 26 | |
| Philadelphia | 68 | 5 | |
| Lübeck | 59 | 5 | |
| Boston | 81 | 10 | |
| Zurich | 73 | 24 | |

Most changes are the rules above at work. The others:
- moved markings;
- parked-car colours that follow one id more (Lübeck).

Cases to note:
- **Heathrow 26 and `s22` (mixed).** At `n:3615`, A keeps the lanes straight, but the right kerb has a notch.
- **Philadelphia `s27` and `s34`.** Commerce Street is fitted to its neighbour: one shared lane, without its yellow
  centre line.
- **Sindelfingen `s11`, `s25`, `s34`, `n910`.** The same happens on `r:140` and `r:1228`.
- **Sindelfingen `n:139` (not in the list, worse).** Pinned by T42.1. At this corner the fitted `r:140` leaves a
  tapering void where it parts from `r:1228`, and a corner without radius toward `r:476`.

## Pins moved (each with its reason in the tests)

- Sindelfingen compile and import hashes: T44, T47, T49, T50, T55, T61, T62, T75, V106, V107, V108, V114, V117.
- **T38.4 storage:** budget 19 → 21. `r:1178#0` and `r:1179#0` are cut at `n:655` to where the fitted ways part
  (7.4 m).
- **T39.2:** `r:873`/`r:874` 0.13 m² at `n:673`. B holds Benzstraße's two directions together at the fork.
- **T42.1:** `n:139 r:476>r:140`.
- **Import warning baseline:** 78 → 80. `r:1031` and `r:1032` (12 m) are shorter than their cut at `n:655`.
- **Archive bytes:** London City, Zurich, Boston and Heathrow (`bundled-cities`).
- **Lübeck rail:** T454's timetable and trains digest (ids).

## Archives

All ten archives were rebuilt; Freiburg's and Munich's are byte-identical to main.

**Unchanged in every rebuilt archive:**
- water and buildings (`context`);
- scenarios and population;
- rail tracks, except where ids moved.

**Changed:**
- the roads the rules move;
- connectors and stop positions along compiled lanes. Their content is unchanged once ids are masked.

In Lübeck one id more is allocated (a parking connector), so later ids shift and the generated trains' offsets with
them (T454's Lübeck pins).

## Airside (`bench/airside-delay.ts --checks --vehicles`, against main `984ebfb8`)

| Run | Result |
|---|---|
| LCY d1 | identical |
| ZRH d1 `--daily 730` | identical (without the airport exception: ground vehicles 715 → 713) |
| LHR p1 `--from 6 --to 8` | identical |
| BOS d1 | identical |

## Traffic (mornings 07:00 to 10:00, 0.15, seeds 1 to 3, main against branch; reported, not gated)

| City | Completed (s1/s2/s3) main | branch | Mean delay s main | branch | Gridlocked main | branch | Drains main | branch |
|---|---|---|---|---|---|---|---|---|
| boston-logan | 4321 / 4290 / 4296 | 4309 / 4287 / 4329 | 486.2 / 543.0 / 509.3 | 645.2 / 546.9 / 445.1 | 0 / 0 / 0 | 0 / 0 / 0 | yes / yes / yes | yes / yes / yes |
| heathrow | 4201 / 4218 / 4228 | 4200 / 4217 / 4228 | 131.4 / 136.5 / 134.8 | 131.6 / 135.9 / 134.4 | 0 / 0 / 0 | 0 / 0 / 0 | no / no / no | no / no / no |
| london-city-airport | 1938 / 1946 / 1908 | 1938 / 1940 / 1908 | 120.0 / 565.2 / 258.0 | 119.2 / 731.7 / 255.9 | 0 / 1 / 0 | 0 / 2 / 0 | yes / no / yes | yes / no / yes |
| luebeck | 2511 / 2573 / 2502 | 2511 / 2570 / 2502 | 122.4 / 135.2 / 131.6 | 120.3 / 140.7 / 132.9 | 0 / 0 / 0 | 0 / 0 / 0 | yes / yes / yes | yes / yes / yes |
| munich | 2570 / 2528 / 2549 | 2570 / 2528 / 2549 | 95.2 / 77.1 / 92.2 | 95.2 / 77.1 / 92.2 | 0 / 0 / 0 | 0 / 0 / 0 | yes / yes / yes | yes / yes / yes |
| philadelphia | 4693 / 4561 / 4695 | 4679 / 4557 / 4700 | 153.8 / 169.0 / 144.6 | 161.0 / 176.2 / 143.7 | 0 / 0 / 0 | 0 / 0 / 0 | yes / yes / yes | yes / yes / yes |
| sindelfingen | 444 / 444 / 445 | 444 / 444 / 445 | 17.1 / 17.3 / 16.8 | 17.1 / 17.3 / 16.7 | 0 / 0 / 0 | 0 / 0 / 0 | yes / yes / yes | yes / yes / yes |
| york | 1806 / 1811 / 1788 | 1808 / 1810 / 1791 | 85.7 / 82.2 / 79.4 | 85.2 / 82.6 / 80.9 | 0 / 0 / 0 | 0 / 0 / 0 | yes / yes / yes | yes / yes / yes |
| zurich-airport | 4221 / 4232 / 4294 | 4222 / 4225 / 4295 | 138.5 / 142.9 / 161.2 | 138.6 / 157.3 / 156.1 | 0 / 0 / 0 | 0 / 0 / 0 | no / no / yes | no / no / yes |

`npm run day-run -- <out> --city <c> --seed 1-3 --from 7 --to 10 --jobs 2 --limit 60`, Freiburg left out (archive
unchanged); Munich's archive is identical to main and so are its runs.

**Gridlock.** London City seed 2 gridlocks at Hartmann Road `n:1106` both ways: main at `r:1105` (one car), the branch
at `r:2313` (two cars), traced with `bench/day-jam.ts`. Neither road is changed; the nearest road the rules change is
`r:855`, 175 m south. It is the same jam spot, which this seed's timing reaches once more; no geometry defect.

**Delay.** The other seeds move both ways by seed: Boston seed 1 +159 s, seed 3 −64 s; Zurich seed 2 +14 s,
seed 3 −5 s.
