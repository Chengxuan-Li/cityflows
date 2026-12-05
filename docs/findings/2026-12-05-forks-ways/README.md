# Forks and parallel ways (TASK-449, TASK-439)

2026-12-05, base `e31cf7b9`, branch `task/449-439-ways`, merged with main `f3aa8567` (TASK-437 phase 3, TASK-457,
TASK-493, TASK-492's audit, TASK-494 paint); re-shot on that main. Package 2b of the geometry sprint. It covers the places of
TASK-492's re-audit (`docs/findings/2026-12-05-geometry-audit/`) in group A (fork and merge arms off the mapped line), E
(parallel ways drawn on each other) and J (two directions of one street drawn on each other), plus Heathrow `w03`.
There are four rules, A to D, each with its reason below. There are no OSM edits and no lists of ids. The ten bundled archives
were rebuilt once, at the end, with `bench/bundled-cities.ts`.

Results (after the lead's review, rule D's third attempt):
- **Group places (33):** 4 fixed, 7 better, 22 unchanged, none worse.
- **Whole audit list (737 places, all ten cities):** 71 change; Munich, Freiburg and London City none. None loses a lane,
  a centre line or other markings.
- **Worse places:** none; Sindelfingen `n:139` is identical to main again.
- **Airside:** identical to the main references in all four airports.

**Lead review (rule D).** The first fit let a two-way street become one shared lane: Philadelphia's Commerce Street
(`s27`, `s34`) and Sindelfingen's `r:140`/`r:1228` (`s11`, `s25`, `s34`, `n910`) lost their centre lines, and `n:139` got
worse (pinned by an exception in T42.1, with T38.4's budget and the import warning baseline loosened). Now a fit keeps
every lane at the narrowest width a tag may give its class, so those streets keep their guesses as on main; the
exception and both baselines are main's again.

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
- **The rule (TASK-439's candidate):** two ways mapped beside each other, with a width nobody mapped, narrow toward the
  mapped spacing.
- **The floor (third attempt, after the lead's review):** a fit changes widths only, never below the narrowest lane a tag
  may give the road's class (`taggedLaneBounds`: 2.5 m; RAA's 3 m on motorways, trunk roads and ramps). It is the code's
  one lane-width minimum and is not split by country; 2.5 m sits under RASt 06's narrowest lanes, AASHTO's 9 ft (2.7 m) for low-speed local
  streets and DMRB's single-carriageway lanes, so the fit can only remove width the guess added. Every lane, the
  direction split and a two-way street's centre line stay; no shared lane is made. Where the spacing cannot hold the
  lanes at that width, the guesses stay and the ways sit as on main.
- **Where it fits now:** Heathrow 12 two-way service roads (lanes 2.82 m and 2.65 m), Zurich `r:4129` to `r:4132` (2.5 m),
  Boston `r:3907`, `r:3910` (one-way). Nowhere in Munich, Freiburg, Sindelfingen, Philadelphia, London City, York, Lübeck.
- **Two additions:**
  - a fitted width belongs to its way, so the pieces a node splits it into keep one width (no step past the
    beside-run, Sindelfingen `n:1028`);
  - in an extract that maps aeroways, a service road closed to cars keeps its width. Such a road may be the
    ground-vehicle network (TASK-316), which the airside model owns. Without this exception Zurich's d1 ground
    vehicles served 713 instead of 715.
- **Reason:** two carriageways cannot lie on each other. Where both widths are guesses, the mapped distance between
  their lines bounds them.
- **Tests:** `tests/importers/fit-widths.test.ts`, including "a two-way street keeps both lanes and its centre line"
  (fails on the first attempt) and "airside roads are left to the airside model" (fails without the exception).

## Group places (re-shot at the same frame, main against branch)

| Place | Group | Result | Note |
|---|---|---|---|
| Zurich Z42 `n:1098` | J | **fixed** | the two directions of Flughofstrasse no longer part around the fork (B) |
| Boston B06 `n:840` | A | **fixed** | the fork is a clean split (B) |
| Zurich Z50 `n:1117` | A | **fixed** | the motorway runs straight, the slip peels off (A and C) |
| Heathrow 53 `r:10134` | J | **fixed** | Western Perimeter Road and Wallis Road one surface, no overlap (B) |
| Philadelphia P01 `r:1631` | A | better | East Penn Square straight, the crossing one band; the sharp corner at `n:625` stays |
| Zurich Z19 `n:2356` | E | better | the trunk's lanes run straight, the branch parts at a gore (C) |
| Heathrow 52 `r:3916` | J | better | the fork's tip narrower |
| Heathrow 54 `r:4896` | J | better | the side road's lanes join without the jog |
| Lübeck L05 `n:1105` | A | better | Marienstraße's hump at the fork gone |
| Zurich Z40 `n:924` | A | better | the branch aligned; the 0.25 m gore stub stays |
| Zurich Z05 `r:2093` | A | better | the diverge lane is clean |
| London City 42 `r:1131` | E | unchanged | Barge House Road: the spacing cannot hold two 2.5 m lanes each (was better with a shared lane) |
| Sindelfingen r1029-r1178 `n:1028` | E | unchanged | the same: the overlap stays as on main rather than a lane lost |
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

## The whole list (re-shot on main `f3aa8567` and the merged branch)

| City | Places | Changed | Worse |
|---|---|---|---|
| Munich | 62 | 0 | |
| Freiburg | 91 | 0 | |
| Sindelfingen | 78 | 3 | |
| York | 63 | 2 | |
| London City | 62 | 0 | |
| Heathrow | 100 | 26 | |
| Philadelphia | 68 | 3 | |
| Lübeck | 59 | 5 | |
| Boston | 81 | 10 | |
| Zurich | 73 | 22 | |

All 71 are the rules A to C at work, or moved markings and trees beside the geometry they follow; each branch change is
the one judged in the first round. No place loses a lane, a centre line or other markings. Against the reviewed round, 16
places are now as on main, all where the first fit went under two 2.5 m lanes: London City `42`, `s33`; Philadelphia
`s27`, `s34`; Sindelfingen `n910`, `r1029-r1178`, `r435`, `s11`, `s17`, `s25`, `s34`, `s39`, `s58`, `s62`; Zurich `Z07`,
`s07`.

Cases to note:
- **Heathrow 26 and `s22` (mixed).** At `n:3615`, A keeps the lanes straight, but the right kerb has a notch.
- **Sindelfingen `n:139` (not in the list).** Identical to main (`sindelfingen-n139.png`: main, first attempt, now).
- **Philadelphia `s27`.** Commerce Street keeps its yellow centre line (`philadelphia-s27.png`: main, first attempt, now).

## Pins moved (each with its reason in the tests)

- **Sindelfingen compile and paint hashes:** T44, T47, T50, T55, T61, T62, T75, V106, V107, V108, V114, V117 and
  walk-height. All come from B's fork `n:673` alone; the import-level pins of T44, T49 and T75 are main's.
- **T39.2:** `r:873`/`r:874` 0.13 m² at `n:673`. B holds Benzstraße's two directions together at the fork.
- **Archive bytes:** Zurich, Boston and Heathrow (`bundled-cities`); London City's is main's.
- **Lübeck rail:** T454's timetable and trains digest, T457's rail state hashes (ids).
- **Back to main:** T42.1 (no exception), T38.4's storage budget (19) and the Sindelfingen import warning baseline (78).

## Archives

All ten archives were rebuilt with `bench/bundled-cities.ts` on the merged branch. Munich, Freiburg, Sindelfingen,
Philadelphia and London City are byte-identical to main. Boston, Heathrow, Lübeck, York and Zurich change.

**Unchanged in every rebuilt archive:**
- water and buildings (`context`);
- scenarios and population;
- rail tracks, except where ids moved (Lübeck).

**Changed:**
- the roads the rules move;
- connectors and stop positions along compiled lanes;
- the import's `inferredCount` (the fitted roads' provenance).

In Lübeck one id more is allocated (a parking connector), so later ids shift and the generated trains' offsets with
them (T454's and T457's Lübeck pins).

## Airside (`bench/airside-delay.ts --checks --vehicles` on the merged branch, against main `984ebfb8`)

| Run | Result |
|---|---|
| LCY d1 | identical |
| ZRH d1 `--daily 730` | identical (without the airport exception: ground vehicles 715 → 713) |
| LHR p1 `--from 6 --to 8` | identical |
| BOS d1 | identical |

## Traffic (mornings 07:00 to 10:00, 0.15, seeds 1 to 3, main against branch; reported, not gated)

Re-run after the lead's review on main `1d6420fe` (TASK-494 is paint only) and the branch with rule D's floor, for the
cities whose archives or compiled roads rule D touched:

| City | Completed (s1/s2/s3) main | branch | Mean delay s main | branch | Gridlocked main | branch | Drains main | branch |
|---|---|---|---|---|---|---|---|---|
| boston-logan | 4321 / 4290 / 4296 | 4309 / 4287 / 4329 | 486.2 / 543.0 / 509.3 | 645.2 / 546.9 / 445.1 | 0 / 0 / 0 | 0 / 0 / 0 | yes / yes / yes | yes / yes / yes |
| heathrow | 4201 / 4218 / 4228 | 4200 / 4217 / 4228 | 131.4 / 136.5 / 134.8 | 131.6 / 135.9 / 134.4 | 0 / 0 / 0 | 0 / 0 / 0 | no / no / no | no / no / no |
| london-city-airport | 1938 / 1946 / 1908 | 1938 / 1946 / 1908 | 120.0 / 565.2 / 258.0 | 120.0 / 565.2 / 258.0 | 0 / 1 / 0 | 0 / 1 / 0 | yes / no / yes | yes / no / yes |
| philadelphia | 4693 / 4561 / 4695 | 4682 / 4578 / 4670 | 153.8 / 169.0 / 144.6 | 154.7 / 157.5 / 153.6 | 0 / 0 / 0 | 0 / 0 / 0 | yes / yes / yes | yes / yes / yes |
| sindelfingen | 444 / 444 / 445 | 444 / 444 / 445 | 17.1 / 17.3 / 16.8 | 17.1 / 17.3 / 16.7 | 0 / 0 / 0 | 0 / 0 / 0 | yes / yes / yes | yes / yes / yes |
| zurich-airport | 4221 / 4232 / 4294 | 4222 / 4225 / 4295 | 138.5 / 142.9 / 161.2 | 138.6 / 157.3 / 156.1 | 0 / 0 / 0 | 0 / 0 / 0 | no / no / yes | no / no / yes |

Lübeck, York and Munich were not re-run: their archives are byte-identical to the reviewed round's (Munich's to main's).
Their reviewed readings (completed, mean delay s; main → branch): Lübeck 2511/2573/2502 → 2511/2570/2502,
122.4/135.2/131.6 → 120.3/140.7/132.9; York 1806/1811/1788 → 1808/1810/1791, 85.7/82.2/79.4 → 85.2/82.6/80.9; Munich
identical. None gridlocked; all drain.

`npm run day-run -- <out> --city <c> --seed 1-3 --from 7 --to 10 --jobs 2 --limit 60`, Freiburg left out (archive
unchanged).

**Gridlock.** London City seed 2 gridlocks at Hartmann Road `n:1106` (main's `r:1105`, one car) on main and branch alike:
its archive is main's and its runs are identical to main's. (In the first round the branch gridlocked there with two
cars, traced with `bench/day-jam.ts`; that difference went with the first fit.) No other gridlock.

**Delay.** Seeds move both ways: Boston seed 1 +159 s, seed 3 −64 s; Philadelphia seed 2 −11.5 s, seed 3 +9.0 s; Zurich
seed 2 +14.4 s, seed 3 −5.1 s. Heathrow and Sindelfingen within 1 s.
