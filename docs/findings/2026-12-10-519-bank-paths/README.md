# TASK-519: bank paths under low decks

Branch `task/519-bank-paths`, from main `1698a5a9`.

A footway or path at grade that runs along a river and passes under a footbridge or a raised road with too
little headroom now gets its own 3D profile: it dips toward the water under the deck, as a riverside path
runs down under a town bridge. Where it cannot dip far enough (the water, or a pin such as stairs or a road
crossing at grade), the dip stops there and the shortfall is reported. Render only.

Result:

- **Freiburg's four paths dip, none to its full headroom.** wl:9179 under wl:3313: 0.12 to 1.02 m; wl:9181 under
  wl:3329: 0.21 to 1.11 m (both held by the water); wl:9190 under wl:8809: -0.05 to 0.70 m (held by the
  stairs beside it); wl:9170 under wl:10004: 0.49 to 0.61 m (held by a road crossing at grade). The Dreisam is
  drawn 1.51 m below its banks, so a path can go 0.91 m down at most (0.6 m freeboard); TASK-518's footbridge
  decks lie only 0.36 to 1.4 m above the bank, so 2.3 m is out of reach (open question 1).
- **Full headroom where the water allows it:** Luebeck wl:4497 and wl:5441 (1.80 and 1.94 to 2.50 m) and
  wl:6435 (2.44 to 2.50 m); nearly so for Luebeck wl:7798 (0.87 to 2.27 m) and London City wl:3938 (0.62 to
  2.02 m).
- **No place worse.** Links short of headroom stay or fall (Luebeck 14 to 11); no dipped sample lies in the
  drawn water; the lowest floor is 0.60 m above the water everywhere.
- **Render only.** `laneHeightAt`, walk costs, archives and traffic are untouched; airside identical; the 2D view
  does not read the changed modules.

## Diagnosis (main 1698a5a9)

Every walk link (footway or path, layer 0) whose centre line crosses a footbridge's or a raised road's deck
with less headroom than the rule below, from the path's paving to the deck's underside. Headroom on main,
whether the path lies in the corridor, the headroom on the branch, and what holds it there (`end`: a dead end
or a node joined to nothing else; `junction`: a walk link outside the corridor; `road`: a crossing or a road
at grade; `stairs`; `corridor`: not in it, so only reported; `water`: the water bound). Negative headroom
means the deck's underside is below the path: the path meets a ramp foot, not a span.

| Place | Link (rule) | Deck | Headroom on main (m) | In corridor | Branch (m) | Held by |
|---|---|---|---|---|---|---|
| freiburg | wl:10446/2 (footway, 2.3 m) | wl:5766 | 2.16 | no | 2.16 | corridor |
| freiburg | wl:11022 (footway, 2.3 m) | r:1029 | -0.74 | no | -0.74 | corridor |
| freiburg | wl:11022 (footway, 2.3 m) | r:1028 | -0.67 | no | -0.67 | corridor |
| freiburg | wl:11057/2 (footway, 2.3 m) | r:1029 | -0.74 | no | -0.74 | corridor |
| freiburg | wl:11057/2 (footway, 2.3 m) | r:1028 | -0.67 | no | -0.67 | corridor |
| freiburg | wl:4055 (path, 2.5 m) | r:2188, r:2189 | 0.28 | yes | 0.28 | end |
| freiburg | wl:4055 (path, 2.5 m) | r:269 | 0.22 | yes | 0.22 | water |
| freiburg | wl:4055 (path, 2.5 m) | r:268 | 0.26 | yes | 0.26 | water |
| freiburg | wl:5315 (footway, 2.3 m) | r:253 | -0.28 | yes | 0.63 | water |
| freiburg | wl:9154 (path, 2.5 m) | wl:9341 | 1.07 | no | 1.07 | corridor |
| freiburg | wl:9154/2 (path, 2.5 m) | wl:10625 | 0.86 | no | 0.86 | corridor |
| freiburg | wl:9170/2 (footway, 2.3 m) | wl:10004 | 0.49 | yes | 0.61 | road |
| freiburg | wl:9176/2 (footway, 2.3 m) | r:435 | 1.10 | yes | 1.97 | junction |
| freiburg | wl:9179 (footway, 2.3 m) | wl:3313 | 0.12 | yes | 1.02 | water |
| freiburg | wl:9181 (footway, 2.3 m) | wl:3329 | 0.21 | yes | 1.11 | water |
| freiburg | wl:9187 (footway, 2.3 m) | wl:6157 | 0.03 | yes | 0.94 | water |
| freiburg | wl:9187 (footway, 2.3 m) | r:1348 | 1.21 | yes | 2.12 | water |
| freiburg | wl:9187 (footway, 2.3 m) | r:1345 | 1.31 | yes | 2.21 | water |
| freiburg | wl:9190 (footway, 2.3 m) | wl:8809 | -0.05 | yes | 0.70 | stairs |
| freiburg | wl:9192 (footway, 2.3 m) | r:1861 | -0.46 | yes | 0.45 | water |
| freiburg | wl:9192 (footway, 2.3 m) | wl:8796 | -0.25 | yes | -0.11 | end |
| freiburg | wl:9192 (footway, 2.3 m) | r:1571 | -0.41 | yes | 0.00 | end |
| freiburg | wl:9291 (footway, 2.3 m) | wl:10832 | 0.63 | no | 0.63 | corridor |

Other places (York, Luebeck, Heathrow, Zurich, London City; Munich, Sindelfingen, Boston Logan and
Philadelphia have no walk link under a low deck over water):

| Place | Link (rule) | Deck | Headroom on main (m) | In corridor | Branch (m) | Held by |
|---|---|---|---|---|---|---|
| york | wl:12290/2 (footway, 2.3 m) | wl:7194 | 0.97 | no | 0.97 | corridor |
| york | wl:4885 (footway, 2.3 m) | r:3507, r:3508, r:204, r:203 | 0.30 | yes | 0.30 | end |
| york | wl:4887 (footway, 2.3 m) | r:3505 | -0.04 | yes | -0.04 | road |
| york | wl:7534 (footway, 2.3 m) | r:457, r:456 | -0.73 | yes | -0.61 | road |
| luebeck | wl:10191/2 (footway, 2.3 m) | wl:10159 | -0.44 | no | -0.44 | corridor |
| luebeck | wl:11466/2 (footway, 2.3 m) | r:565, r:564 | -0.75 | yes | 0.65 | water |
| luebeck | wl:11466/2 (footway, 2.3 m) | wl:8579 | -0.32 | yes | 1.08 | water |
| luebeck | wl:11466/2 (footway, 2.3 m) | wl:8680 | -0.26 | yes | 1.14 | water |
| luebeck | wl:12179 (footway, 2.3 m) | wl:8114 | 1.87 | no | 1.87 | corridor |
| luebeck | wl:3992 (path, 2.5 m) | r:2401, r:2400 | -0.40 | yes | -0.16 | road |
| luebeck | wl:3992 (path, 2.5 m) | r:649, r:650 | -0.41 | yes | -0.16 | road |
| luebeck | wl:4497 (path, 2.5 m) | wl:4159 | 1.80 | yes | 2.50 | — |
| luebeck | wl:4611 (footway, 2.3 m) | r:1011, r:1012, r:2190, r:2189 | -0.64 | yes | -0.64 | end |
| luebeck | wl:4631/2 (footway, 2.3 m) | r:2016, r:2015 | -0.48 | yes | -0.42 | end |
| luebeck | wl:4631/2 (footway, 2.3 m) | r:2021, r:2022 | -0.42 | yes | -0.42 | end |
| luebeck | wl:4633 (path, 2.5 m) | r:2401, r:2400 | -0.40 | yes | -0.31 | road |
| luebeck | wl:4633 (path, 2.5 m) | r:649, r:650 | -0.42 | yes | -0.32 | road |
| luebeck | wl:5441 (path, 2.5 m) | wl:4159 | 1.94 | yes | 2.50 | — |
| luebeck | wl:6435 (path, 2.5 m) | wl:11617 | 2.44 | yes | 2.50 | — |
| luebeck | wl:6456 (path, 2.5 m) | r:565, r:564 | -0.69 | yes | 0.71 | water |
| luebeck | wl:6456 (path, 2.5 m) | wl:8579 | -0.22 | yes | 1.18 | water |
| luebeck | wl:6456 (path, 2.5 m) | wl:8680 | -0.28 | yes | 1.12 | water |
| luebeck | wl:7798 (footway, 2.3 m) | wl:11617 | 0.87 | yes | 2.27 | water |
| luebeck | wl:7880/2 (footway, 2.3 m) | r:229 | 1.96 | yes | 1.96 | end |
| luebeck | wl:7880/2 (footway, 2.3 m) | r:233 | 1.88 | yes | 1.88 | road |
| luebeck | wl:7907 (footway, 2.3 m) | r:1630, r:1629, r:561, r:560 | 0.94 | yes | 0.94 | end |
| heathrow | wl:20275/3 (footway, 2.3 m) | wl:15323 | 1.39 | no | 1.39 | corridor |
| heathrow | wl:20279/3 (footway, 2.3 m) | wl:15408 | 0.87 | no | 0.87 | corridor |
| heathrow | wl:20365 (footway, 2.3 m) | wl:15401 | 1.36 | no | 1.36 | corridor |
| heathrow | wl:20394 (footway, 2.3 m) | wl:15452 | 1.34 | no | 1.34 | corridor |
| heathrow | wl:20808/2 (footway, 2.3 m) | wl:15330 | 1.58 | no | 1.58 | corridor |
| heathrow | wl:20812/2 (footway, 2.3 m) | wl:15343 | 1.72 | no | 1.72 | corridor |
| heathrow | wl:20844/2 (footway, 2.3 m) | wl:15361 | 2.02 | no | 2.02 | corridor |
| heathrow | wl:20849/2 (footway, 2.3 m) | wl:15381 | 2.00 | no | 2.00 | corridor |
| heathrow | wl:20922/2 (footway, 2.3 m) | wl:15330 | 2.07 | no | 2.07 | corridor |
| heathrow | wl:20972 (footway, 2.3 m) | wl:15374 | 1.94 | no | 1.94 | corridor |
| heathrow | wl:21159 (footway, 2.3 m) | wl:15568 | 0.34 | no | 0.34 | corridor |
| heathrow | wl:23286 (footway, 2.3 m) | wl:26296 | 0.84 | no | 0.84 | corridor |
| heathrow | wl:23352/5 (footway, 2.3 m) | wl:26292/2 | -0.29 | no | -0.29 | corridor |
| heathrow | wl:23365/4 (footway, 2.3 m) | wl:26294 | 0.76 | no | 0.76 | corridor |
| heathrow | wl:28895/2 (footway, 2.3 m) | r:5065, r:5064 | -0.38 | yes | -0.38 | water |
| heathrow | wl:28895/2 (footway, 2.3 m) | r:2109, r:2110 | -0.37 | yes | -0.37 | water |
| heathrow | wl:28905 (path, 2.5 m) | r:5065, r:5064, r:2109, r:2110 | -0.37 | yes | -0.37 | water |
| zurich-airport | wl:10535/2 (footway, 2.3 m) | wl:8323 | 2.25 | no | 2.25 | corridor |
| zurich-airport | wl:10595 (footway, 2.3 m) | r:4861 | 1.51 | no | 1.51 | corridor |
| zurich-airport | wl:11675 (path, 2.5 m) | r:491, r:492 | 0.05 | no | 0.05 | corridor |
| zurich-airport | wl:12723 (path, 2.5 m) | r:3507 | 0.23 | no | 0.23 | corridor |
| zurich-airport | wl:12725 (path, 2.5 m) | r:850 | 0.21 | no | 0.21 | corridor |
| zurich-airport | wl:14785 (path, 2.5 m) | r:4040 | 2.07 | no | 2.07 | corridor |
| zurich-airport | wl:14785 (path, 2.5 m) | r:4041 | 0.74 | no | 0.74 | corridor |
| zurich-airport | wl:14785 (path, 2.5 m) | r:853 | 0.96 | no | 0.96 | corridor |
| zurich-airport | wl:16061 (path, 2.5 m) | r:5867 | -0.65 | no | -0.65 | corridor |
| zurich-airport | wl:16061/2 (path, 2.5 m) | r:5869 | 0.49 | no | 0.49 | corridor |
| zurich-airport | wl:16413 (footway, 2.3 m) | r:1182 | 0.11 | no | 0.11 | corridor |
| zurich-airport | wl:18064/4 (footway, 2.3 m) | wl:15536 | 0.74 | no | 0.74 | corridor |
| zurich-airport | wl:18126/2 (footway, 2.3 m) | wl:15536 | 2.22 | no | 2.22 | corridor |
| zurich-airport | wl:18843/4 (footway, 2.3 m) | wl:15527 | 2.21 | no | 2.21 | corridor |
| zurich-airport | wl:19616/2 (path, 2.5 m) | r:4155, r:4156 | -0.74 | yes | -0.70 | end |
| zurich-airport | wl:19616/2 (path, 2.5 m) | r:4318, r:4319 | -0.70 | yes | -0.70 | end |
| zurich-airport | wl:8262 (path, 2.5 m) | r:1935 | 0.10 | no | 0.10 | corridor |
| zurich-airport | wl:8262 (path, 2.5 m) | r:486 | 2.08 | no | 2.08 | corridor |
| zurich-airport | wl:8352 (footway, 2.3 m) | r:4317, r:4316, r:755, r:756 | -0.20 | yes | -0.20 | end |
| zurich-airport | wl:8408 (path, 2.5 m) | r:532 | 0.41 | no | 0.41 | corridor |
| zurich-airport | wl:8597 (path, 2.5 m) | r:4321, r:4320 | -0.53 | yes | 0.36 | water |
| zurich-airport | wl:8817 (path, 2.5 m) | r:4321, r:4320 | -0.20 | yes | 0.69 | water |
| zurich-airport | wl:9060 (path, 2.5 m) | r:491, r:492 | 0.58 | no | 0.58 | corridor |
| london-city-airport | wl:3938 (footway, 2.3 m) | r:224 | 0.69 | yes | 2.09 | water |
| london-city-airport | wl:3938 (footway, 2.3 m) | r:223 | 0.62 | yes | 2.02 | water |

Reading it:

- Freiburg's four paths lie outside the drawn water ring, 1.6 to 11.6 m from its edge, on the berm. So the
  corridor must reach past the drawn edge (rule 2).
- Heathrow's crossings in a corridor are over small streams: drawn 0.3 to 0.6 m down, their bound
  (level + 0.6 m) is at or above the bank, so nothing dips.
- Zurich's and Heathrow's other short links are not beside drawn water: reported only.

## The rules (render, `profileBankPaths` in `src/render3d/heights.ts`)

1. **Headroom** (`pathHeadroomM`). A shared path (`highway=path`, usually `bicycle=designated` beside a German
   river) needs 2.50 m: ERA 2010's clear space for cycle traffic, 2.25 m of traffic space and 0.25 m of
   safety space (checked through the Bavarian cycle-route guide that quotes it, not the ERA text itself). A
   footway needs 2.30 m: the 2.25 m pedestrian traffic space of the German guides rounded up, the value usually
   quoted for DMRB CD 143's pedestrian headroom. **CD 143's clause could not be read from the source** (open
   question 4). Measured from the path's paving to the deck's underside (footbridge deck 0.5 m, road deck
   0.8 m, as TASK-518 draws them).
2. **Which paths may dip** (`bankBandM`). Only a path in the river's corridor: on the drawn water body's bank or
   within one water width W (TASK-488's 2 x area / perimeter) of its drawn edge, at least 5 m (the riparian
   strip of WHG section 38 (3)) and at most 14 m (the distance within which TASK-488 counts a road or building as
   standing on the bank). A path under a low deck elsewhere is reported (`cappedBy: 'corridor'`), not lowered.
3. **How deep.** The floor is min(ground, deck underside - headroom - paving), never below the drawn water
   surface beside it + 0.6 m (`freeboardM`, TASK-518's untagged river: the floating debris a soffit clears also
   stays off the path).
4. **The profile.** The dip holds its depth `roundM` (5 m) past the deck and ramps up at 6%
   (`footwayRampGrade`, DIN 18040), rounded by the mean over +-5 m as TASK-518's crests are, never deeper than
   the deck asks carried up at the grade. Pins keep the ground's height: a dead end, a junction with a walk
   link outside the corridor, stairs, a mapped entrance, a crossing or sidewalk link, a road or junction surface
   at grade it crosses, and the corridor's edge. A pin within reach caps the dip at what the grade allows from
   it; the shortfall is reported with the pin's kind.
5. **Render only.** The profiles go to `heights.walks`, which the walk meshes, TASK-275's canopies and TASK-262's
   railings read through `walkHeight`. 3D walkers on layer 0 read `bankWalkAt` (labels and picking follow the
   walker's position), as TASK-518's `bridgeWalkAt` serves layer > 0. A dipped path drops at most 0.6 m + the
   paving to the water, below TASK-262's 1 m railing rule, so no railing is added.
6. **Ground: a cut with retaining edges** (`buildFootbridges`). Where a dipped path lies more than 0.12 m below
   the ground, its paving's triangles (split to 2 m) go into a ground stencil (TASK-509's rail-cut pattern,
   `groundFootprint`), which opens the ground plane, the context ground and the basemap; a retaining wall
   stands on each open edge from the path's floor to 0.1 m above the ground (a coping), except where another
   walk surface continues at the same height. No ground mesh changes. A walk surface at grade beside a dipped
   path does not count as covering it (TASK-275's canopy rule).

Attempts: rule 4 took two (the dip's reach first stopped at the rounding span and left a 7% kink; the reach
now adds one rounding span, and targets are clamped to the water bound so the flat bottom ends at the deck).
Rule 6 took two (the stencil first took the paving's triangles as drawn: long ones whose corners lie where
the path is at grade, so nothing opened; they are split to 2 m now).

## Counts, main to branch

| Place | Walk links short of headroom | Links dipped | Crossings (in corridor) | Dips capped by pins | Capped by the water | Lowest floor above water | `cityHeights` main / branch, first and warm median (ms) |
|---|---|---|---|---|---|---|---|
| Freiburg | 15 to 15 | 0 to 34 | 24 (16) | 7 | 9 | 0.60 m | 89 / 101, 53 / 82 |
| York | 4 to 4 | 0 to 10 | 8 (7) | 7 | 0 | 1.64 m | 155 / 154, 79 / 97 |
| Luebeck | 14 to 11 | 0 to 34 | 36 (34) | 22 | 9 | 0.60 m | 159 / 246, 127 / 196 |
| Heathrow | 16 to 16 | 0 to 0 | 22 (8) | 0 | 8 | none dipped | 243 / 301, 199 / 237 |
| Zurich | 19 to 19 | 0 to 12 | 32 (12) | 8 | 4 | 0.60 m | 159 / 192, 109 / 125 |
| London City | 1 to 1 | 0 to 10 | 2 (2) | 0 | 2 | 0.60 m | 102 / 126, 61 / 80 |

- Crossings count a link and deck once. A crossing is dipped when its headroom grows; capped crossings include
  those that grow a little and stop at the pin.
- Dipped samples inside the drawn water: 0 everywhere (Freiburg 358, York 24, Luebeck 439, Zurich 134, London
  City 84 samples below the ground; deepest 1.40 m at Luebeck and London City).
- `cityHeights` timed in separate processes, main then branch per place, while other users' processes loaded
  the machine: +12 to +87 ms (Luebeck's first call the most), within the 0.1 s allowance.
- Airside identical: no simulation, network or airside module changed. 2D: no `src/render` or 2D module reads
  `heights.ts`, `footbridges.ts` or `walkers.ts`; `water.ts` only adds a field (`widthM`) to `waterLevels`.

## Pinned tests

- `walk-height.city.test.ts` Freiburg hash re-pinned: 34 walk links change, all of them this task's dips (no
  other link's profile moves, none had a TASK-518 lift).
- `V275-covered-handrail.city.test.ts`: light canopies 89 to 88, 483 to 444 m2. The covered bank paths wl:5315,
  5899, 9190 and 9192 dip under the decks over them, which then cover more of them.
- `V262-footbridges.city.test.ts`: unchanged (railings 1075, piers 61).

## Pictures

Each JPG is main 1698a5a9 (left) and this branch (right), the same camera, a low view along the river
(`bench/water-shots.ts`, 3D, light palette).

- `freiburg-9179.jpg`: wl:9179 under footbridge wl:3313. The path runs down 0.91 m
  into a cut between retaining walls under the deck and back up at 6%; held by the water, 1.02 m headroom.
- `freiburg-9181.jpg`: wl:9181 under wl:3329. The same 0.91 m dip, held by the water (1.11 m); its TASK-275
  canopies follow the path down.
- `freiburg-9187.jpg`: wl:9187 under wl:6157 (0.03 to 0.94 m): the path in its cut under the deck.
- `freiburg-9190.jpg`: wl:9190 under wl:8809 (-0.05 to 0.70 m): held by the stairs beside the deck.
- `freiburg-9170.jpg`: wl:9170 under wl:10004 (0.49 to 0.61 m): a road surface at grade near the deck caps the dip
  at 0.23 m, a shallow cut.
- `luebeck-4497.jpg`: wl:4497 under footbridge wl:4159 (1.80 to 2.50 m): full headroom, a long shallow cut.
- `luebeck-7798.jpg`: wl:7798 under wl:11617 (0.87 to 2.27 m, held by the water).
- `london-city-3938.jpg`: wl:3938 under the road bridge r:223/224 (0.62 to 2.02 m), 1.40 m down beside the dock
  wall.
- `zurich-8597.jpg`: wl:8597 under r:4320/4321 over the Glatt (-0.53 to 0.36 m, held by the water); the path
  beyond the bridge (wl:8817) dips too.

## Open questions

1. **Freiburg's decks are too low for a path to pass under at 2.3 m.** TASK-518 put the Dreisam footbridges
   0.36 to 1.4 m above the bank from the water's surface; the path can drop 0.91 m. Raising a deck over a path in
   the corridor (to path floor + headroom) would change TASK-518's profiles, so it is left to the lead.
2. **Short dips held at a dead end or a road.** Many crossings gain 0.1 to 0.3 m before a pin holds them (York
   wl:7534, Luebeck wl:3992 and 4633). They read as a shallow cut; they could be dropped below a minimum gain.
3. **Negative headroom on main** marks a path running into a ramp foot or a deck's end (Freiburg wl:9192 under
   wl:8796 and r:1571, Zurich wl:19616). No dip helps there; it belongs to the ramp's footprint, not this rule.
4. **CD 143's 2.3 m clause** is not checked against the standard's text; the ERA 2010 value is checked only
   through a secondary source.
