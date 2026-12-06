# TASK-447 — Parking (geometry sprint batch 3e): findings

Branch `task/447-parking` from main `07797932`. Four rules, each its own commit; no task file (the brief is the
sprint package). The bundled archives are rebuilt for rule 4 (entrances) and rule H (Zurich's archive, whose lot
connector moves into room a dropped bay leaves). Airside graphs, startup states and flight boards: see "Airside".
Batch 3a (TASK-440 phase 2) merges first; the archives and the pins that follow them are then rebuilt and re-derived
on top of it.

## Merged on main `76de5daa`

Main `76de5daa` (batch 3b, TASK-488 water) merged in, not rebased; the archives are a fresh `bench/bundled-cities.ts`
build on the merged code. Boston, Freiburg, London City, Lübeck, Sindelfingen, York and Zurich change; Munich,
Philadelphia and Heathrow build byte-identical to main. Car parks and spaces are as in "Car parks" below. Bays: main
23,439, branch 23,180 (259 dropped): Heathrow keeps two more than before the merge (`pk:29161` +1, `pk:29164` −1,
`pk:29347` +2, on main's moved strips) and Zurich's `pk:20272` has main's extra bay. Airside: London City d1, Zurich
d1, Heathrow p1 and Boston d1 identical to the `984ebfb8` references; the four compiled airside graphs hash as on main.
Freiburg's gate: 1,528 completed on both, mean delay 61.0 s on main, 60.9 s on the branch. Places: the 507 places of
the seven changed cities shot on main and branch: 453 identical, 54 differ, all of them among the places that differed
before the merge (48 by the same pixels, six by fewer: the bays and entrances of the later commits). None is new or
worse. Tests at the merge: `npm run check` (unit 2,871 passed, 5 skipped), `npm run test:city` (94 of 103 files
pass; the other nine held Munich and walk-height pins, re-pinned and passing on their own),
`tests/traffic/bundled-airport-load.test.ts` in full (4 passed), `npm run test:traffic:light` (5 passed, T29 expected
fail, T53 above its 0.92 floor) and `npm run test:e2e:light` (80 passed).

## Rules and reasons

4. **A car-park entrance never joins a motorway, trunk, ramp, tunnel or bridge** (`rejoinCarParks`,
   `src/importers/osm/places.ts`). A garage's snapped entrance, or a lot's inferred driveway, on a road a car may not
   turn into from a car park moves to the nearest road it may join, measured from the car park's outline (or its
   point), keeping its id: first within the 30 m snap limit, then within a reach that grows with its size, half its
   footprint's diagonal more than 30 m, at most 150 m (`carParkReachM`). Only a car park with no such road keeps no way
   in and out and is left out at compile; the import warning gives its capacity and the place it serves. A lot joins
   only roads at its own OSM layer. The pass runs after the airport import, so no airside id moves. No id lists in
   code; Boston `pk:5077`, `pk:5085` and `pk:5297` are test cases (`tests/importers/parking.test.ts`). *Reason:*
   controlled-access roads take no driveway (AASHTO Green Book access control; UK special roads; German Autobahn and
   Kraftfahrstrasse); a driveway meets the road at its own grade, not a tunnel below or a bridge above; a large car
   park has its entrance on whichever side a street passes.
   - Zurich `pk:7329` to `pk:7331` leave the `r:848` bridge; Freiburg's three garages leave the B31 ramps (`pk:2677`
     no longer opens onto ramp `r:244`); London City, Lübeck, Sindelfingen (`pk:1497`, `pk:1498` to the service roads
     `r:1146`, `r:1147` instead of the tunnel `r:480`, `r:483`) and York (Station Short Stay: an in and an out on
     Leeman Road instead of its tunnel) leave tunnels and bridges for the street at grade. Terminal E's pick-up lot in
     Boston joins its own level.
   - See "Car parks" for the ones left without a way in and out.
H. **No bay whose body reaches the driven strip of a lane at its level** (`src/network/strips.ts`). A bay whose van
   body (else the design car's) reaches the driven strip of a lane or movement at its level, its own lane included,
   moves away from its lane by that reach, at most its own depth; only a bay that a body still reaches from every
   such place is dropped. A bay of a mapped parking area moves only within that area (its middle stays inside the
   mapped ring), else it is dropped. Another level (a deck 4.5 m or more above or below, or another grade without a shared node)
   does not count. *Reason:* a roadside bay is a place to stand outside the travelled way (RASt 06 and EAR 05: parking
   stands lie beside the carriageway; DMRB/TSRGD bays are marked outside the running lane; AASHTO: a parking lane is
   not part of the travelled way).
G. **Bay manoeuvres clear the neighbouring bays** (`manoeuvrePath`, `src/sim/manoeuvre.ts`). A parallel pull-in drives
   a car length past its bay (6.5 m, not 5.5 m), reverses in an S (long first bend, short last) to half the bay's spare
   length short of its place, and pulls forward; leaving is the same path backwards. A perpendicular or angled one
   turns in the lane and drives its last body length straight in, so it leaves straight out before it turns. Merges
   onto a lane keep their single curve. *Reason:* how the manoeuvres are taught and drawn: RASt 06 and EAR 05 bay
   dimensions assume a straight entry into a stall and a reverse S into a parallel bay; the same in DMRB/TSRGD and
   AASHTO. On a straight kerb a car between two parked cars now clears them in all three layouts (before 1.35 m
   parallel, 0.66 m perpendicular, 1.02 m angled into the neighbour; T54).
   **Vans in a 5.5 m bay:** a van is 5.5 m long, so a 5.5 m parallel bay leaves it no spare length; its S still
   reaches 0.8 to 1.5 m into a parked neighbour (0.84 to 0.95 m beside a car, 1.34 to 1.46 m beside a van). A van
   cannot park there between two cars; it would need a longer bay (6.5 m or more) or a free neighbour. Left as is.
F. **The joining car holds the stretch its body sweeps** (`exitSweep`, `src/sim/manoeuvre.ts`; `driveOut`,
   `sharedMouthStop`). A lot departure stands on the exit lane where its front will be while its body merges; its rear
   swings over the lane behind that place (Lübeck `n:899`). That stretch is now a crossing span like those of the lanes
   it crosses: the grant needs the gap behind it, the lane's traffic stops short of it until the body has left, and an
   arrival into the same mouth stops short of it too. *Reason:* who enters the road from a property must not endanger
   anyone (StVO § 10; UK Highway Code rule 201; MUTCD/AASHTO driveway sight and gap): the road behind is clear of what
   the turning car sweeps, not only of where it ends up.

## Car parks (rule 4)

Garages and lots with a way in and a way out after compile, and their spaces, in the seven rebuilt cities (strip bays
are in the next table). The reach that grows with a car park's size changes no archive: every car park rule 4 leaves
without a way has no road it may join within its reach in the imported city.

| City | car parks main | car parks branch | spaces main | spaces branch |
| --- | ---: | ---: | ---: | ---: |
| Boston | 259 | 256 | 52,039 | 50,239 |
| Freiburg | 168 | 165 | 43,651 | 43,645 |
| London City | 123 | 123 | 21,699 | 21,699 |
| Lübeck | 271 | 271 | 56,540 | 56,540 |
| Sindelfingen | 48 | 47 | 29,073 | 29,064 |
| York | 256 | 256 | 34,861 | 34,861 |
| Zurich | 274 | 274 | 74,383 | 74,383 |

Left without a way in and out (reach from the outline, or 30 m from a point; the nearest road a car park may join in
the imported city):

| Car park | kind | spaces | serves | reach | nearest road it may join |
| --- | --- | ---: | --- | ---: | --- |
| Boston `pk:5077` (12 Dry Dock Avenue) | garage | 1,611 | `p:4485` | 127 m | `r:5724`, a private aisle, 176 m |
| Boston `pk:5297` | lot | 188 | `p:4547` | 109 m | its own aisles (`r:5728`, 3 m), cut off from the network |
| Boston `pk:5085` ABM Marine Park Garage | garage (point) | 1 | - | 30 m | `r:5724`, 359 m |
| Freiburg `pk:2643` | garage | 3 | - | 37 m | `r:2893`, 220 m |
| Freiburg `pk:2677` SPORT Bohny | garage (point) | 2 | - | 30 m | `r:2893`, 175 m |
| Freiburg `pk:2679` | garage (point) | 1 | - | 30 m | `r:2893`, 234 m |
| Zurich `pk:7331` | lot | 2 | `p:6493` | 43 m | keeps its way out on `r:5607`; no way in |

- Boston's two are in the Seaport: Northern Avenue and Seafood Way pass 13 m from `pk:5077`, Drydock Avenue 15 m. They
  are in the extract, but Boston's crop polygon cuts them off from the main network, so the import removes them
  (`osm_polygon_pruned`, "pieces apart from the main network"). On main the garage and the lot were reached only
  through the Massachusetts Turnpike tunnel (`r:2147`), 166 m from the garage and three levels below. Keeping them
  needs the Seaport streets in Boston's crop, not a longer reach.
- The places they serve (`p:4485`, `p:4547`, `p:6493`) are each car park's own place of kind `parking`, with no
  population and no jobs; `p:4485`'s and `p:4547`'s car exits are on `r:1142`, 1.2 to 1.4 km away, on main and branch.
- Sindelfingen `pk:1497` (9 spaces, `p:1376`) is not dropped by rule 4: it joins the service road `r:1146` at its
  level, but the lot is a 70 m by 5 m strip, the new driveway is 14 m off its end, and the lot's path builder finds no
  straight entry into it, so its 9 stalls compile unreachable (`lot_stalls_unreachable`). Left open.
- Zurich keeps its count: `pk:7260` (2 spaces, none usable on main) is usable on the branch; its way out moves into
  the room of two bays rule H drops (`pk:19949` on `r:2571`).

## Bays (rule H)

"Contact" bays are those in main's 8a contacts (07–10 at 0.15, seed 1; Heathrow 07–08).

| City | bays main | bays branch | moved | dropped | shift median / max (m) | contact bays | moved | dropped | unchanged |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| Boston | 2,778 | 2,769 | 107 | 9 | 0.1 / 1.3 | 2 | 1 | 1 | 0 |
| Freiburg | 654 | 654 | 134 | 0 | 0.3 / 1.2 | 19 | 19 | 0 | 0 |
| Heathrow | 4,019 | 3,952 | 452 | 67 | 0.2 / 1.9 | 16 | 8 | 8 | 0 |
| London City | 1,761 | 1,736 | 387 | 25 | 0.5 / 1.9 | 18 | 9 | 5 | 4 |
| Lübeck | 2,168 | 2,156 | 241 | 12 | 0.2 / 1.9 | 3 | 3 | 0 | 0 |
| Munich | 2,369 | 2,364 | 243 | 5 | 0.2 / 1.8 | 8 | 5 | 3 | 0 |
| Philadelphia | 864 | 858 | 7 | 6 | 0.2 / 0.6 | 0 | 0 | 0 | 0 |
| Sindelfingen | 1,086 | 1,086 | 158 | 0 | 0.3 / 1.5 | 0 | 0 | 0 | 0 |
| York | 1,096 | 1,084 | 124 | 12 | 0.1 / 1.9 | 14 | 10 | 4 | 0 |
| Zurich | 6,643 | 6,518 | 755 | 125 | 0.2 / 1.9 | 50 | 28 | 21 | 1 |
| all | 23,438 | 23,177 | 2,608 | 261 | | 130 | 83 | 42 | 5 |

Dropped bays lie in gores between carriageways, across side-street mouths and junctions, or over another road. The
five unchanged contact bays are clear of the lane; the contacts left there are driving cars cutting a tight bend
(London City `n:1761`, `n:592`).

## Car overlaps (main vs branch)

`bench/car-overlaps.ts`, 07–10 at 0.15, seed 1 (Heathrow 07–08). Contacts per cause.

| Cause | main | branch |
| --- | ---: | ---: |
| 3a lanes beside each other | 115 | 125 |
| 3b two roads alongside | 757 | 678 |
| 3c merge | 1 | 0 |
| 4 leaving a place or bay | 12 | 7 |
| 5 lane change | 14 | 13 |
| 7b crossing, no pair, one node | 271 | 287 |
| 7c crossing, no pair, two nodes | 59 | 54 |
| 8a parked car beside a lane | 2,752 | 2 |
| 8b manoeuvre past a parked car | 6,408 | 2,652 |
| 8c manoeuvre, a driving car or another | 112 | 143 |
| 10 two levels, or apart | 980 | 995 |

Per city, main → branch:

| City | 8a | 8b | 4 | completed | mean delay (s) | respawns |
| --- | --- | --- | --- | --- | --- | --- |
| Boston | 2 → 0 | 997 → 391 | 1 → 0 | 4,309 → 4,309 | 645.2 → 623.3 | 126 → 92 |
| Freiburg | 600 → 0 | 216 → 77 | 0 → 0 | 1,528 → 1,528 | 59.8 → 59.6 | 0 → 0 |
| Heathrow | 176 → 0 | 412 → 279 | 0 → 0 | 1,358 → 1,356 | 121.5 → 120.6 | 0 → 0 |
| London City | 546 → 2 | 538 → 292 | 1 → 0 | 1,938 → 1,937 | 120.0 → 206.2 | 0 → 10 |
| Lübeck | 316 → 0 | 720 → 285 | 9 → 6 | 2,511 → 2,512 | 120.3 → 121.3 | 0 → 0 |
| Munich | 324 → 0 | 653 → 301 | 1 → 1 | 2,570 → 2,572 | 95.2 → 93.0 | 5 → 2 |
| Philadelphia | 0 → 0 | 793 → 390 | 0 → 0 | 4,682 → 4,689 | 154.7 → 149.4 | 10 → 1 |
| Sindelfingen | 0 → 0 | 7 → 6 | 0 → 0 | 444 → 444 | 17.1 → 16.8 | 0 → 0 |
| York | 125 → 0 | 645 → 298 | 0 → 0 | 1,808 → 1,807 | 85.2 → 85.8 | 0 → 0 |
| Zurich | 663 → 0 | 1,427 → 333 | 0 → 0 | 4,222 → 4,232 | 138.6 → 126.5 | 0 → 0 |

- 8a: the two left are London City's tight-bend contacts above.
- 4: Lübeck `n:899` (a lot join, 2 pairs, 72 pair-steps) is gone. Left: three lot cars waiting at their hold at
  `n:127`, touched by traffic on lane 1558 (the hold's place, not the join's sweep), and three strip-bay leaves
  (`r:1941`, `n:1940`, `r:41`). Munich `n:731` (0.30 m, 11 steps) is a van just out of its bay beside a van in the
  next narrow lane, the 3a case, not the bay.
- 8b: what is left is mostly vans in 5.5 m parallel bays (see rule G) and lot aisles.

London City's seed-1 delay (120.0 to 206.2 s, 0 to 10 respawns) comes from rule H alone (the bench at each rule's
commit: rule 4 120.0 s, H 206.2 s, G and F the same as H). It is the seed: over seeds 1 to 3 (the day run below) main
gives 120.0, 565.2 and 258.0 s with seed 2 gridlocked and not draining, the branch 206.2, 540.9 and 280.3 s with no
gridlock and every seed draining. London City's morning is near saturation, and a few bays moving or going change
which car stands where. The branch gridlocks nowhere, so the respawn jams were not traced to a place.

## Places

All 737 places of `fixtures/places.json` in the ten cities shot on main and branch: 646 identical, 91 differ. Every
difference is a parked car standing clear of a lane (rule H), vehicles of the start state, or Boston's `s-s48` entrance on
the I-90 tunnel gone (rule 4). No road geometry changed; no place is new or worse. After the last commit (a mapped
area's bays stay in it) the six places near a bay it changes were shot again (Munich `s-s12`, `s-s24`, `s-s43`,
`s-s44`, Freiburg `s-s26`, Lübeck `s-s41`): bays stand in their mapped area, clear of the lane; Lübeck's bay lines
across the kerb at `s-s41` are gone. None is worse than main.

## Pictures

Before (main `07797932`) and after (branch) pairs in this folder:

- Entrances (rule 4): `boston-logan-entrance-pk5077`, `-pk5085`, `-pk5297`, `freiburg-entrance-pk2677`,
  `york-entrance-pk4496`, `zurich-airport-entrance-pk7331`, `sindelfingen-entrance-pk1497`, `luebeck-entrance-pk3402`.
- Bays near bends and lot mouths (rule H): `london-city-airport-bay-dropped-1850`, `-2057`, `freiburg-bay-moved-38`,
  `zurich-airport-bay-moved-23`, `heathrow-bay-moved-20454`.
- Places: `boston-logan-r-B06`, `london-city-airport-s-s07`, `munich-s-s45`, `munich-s-s12`, `luebeck-s-s41`.

## Traffic (reported, not gated)

`npm run day-run -- <out> --city <c> --seed 1-3 --from 7 --to 10 --jobs 2 --limit 60`, seeds 1 / 2 / 3. Main is
`07797932`. The branch is `8ab984ee` for Freiburg, London City, Lübeck, Munich and Zurich, and `df24fefc` for the five
cities whose bays the last commit does not change (their compiled networks are the same at both).

| City | completed main | completed branch | mean delay main (s) | mean delay branch (s) | gridlocked main | gridlocked branch | drains main | drains branch |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| boston-logan | 4,309 / 4,287 / 4,329 | 4,309 / 4,284 / 4,308 | 645.2 / 546.9 / 445.1 | 623.3 / 479.9 / 456.8 | 0 / 0 / 0 | 0 / 0 / 0 | yes / yes / yes | yes / yes / yes |
| freiburg | 1,528 / 1,508 / 1,522 | 1,528 / 1,507 / 1,522 | 59.8 / 57.8 / 61.2 | 59.6 / 58.1 / 61.4 | 0 / 0 / 0 | 0 / 0 / 0 | yes / yes / yes | yes / yes / yes |
| heathrow | 4,200 / 4,217 / 4,228 | 4,195 / 4,203 / 4,221 | 131.6 / 135.9 / 134.4 | 131.1 / 137.0 / 135.6 | 0 / 0 / 0 | 0 / 0 / 0 | no / no / no | no / no / no |
| london-city-airport | 1,938 / 1,946 / 1,908 | 1,937 / 1,944 / 1,904 | 120.0 / 565.2 / 258.0 | 206.2 / 540.9 / 280.3 | 0 / 1 / 0 | 0 / 0 / 0 | yes / no / yes | yes / yes / yes |
| luebeck | 2,511 / 2,570 / 2,502 | 2,512 / 2,574 / 2,499 | 120.3 / 140.7 / 132.9 | 121.3 / 130.2 / 136.5 | 0 / 0 / 0 | 0 / 0 / 0 | yes / yes / yes | yes / yes / yes |
| munich | 2,570 / 2,528 / 2,549 | 2,572 / 2,522 / 2,549 | 95.2 / 77.1 / 92.2 | 93.0 / 79.9 / 87.3 | 0 / 0 / 0 | 0 / 0 / 0 | yes / yes / yes | yes / yes / yes |
| philadelphia | 4,682 / 4,578 / 4,670 | 4,689 / 4,590 / 4,690 | 154.7 / 157.5 / 153.6 | 149.4 / 160.6 / 150.3 | 0 / 0 / 0 | 0 / 0 / 0 | yes / yes / yes | yes / yes / yes |
| sindelfingen | 444 / 444 / 445 | 444 / 444 / 445 | 17.1 / 17.3 / 16.7 | 16.8 / 16.9 / 16.5 | 0 / 0 / 0 | 0 / 0 / 0 | yes / yes / yes | yes / yes / yes |
| york | 1,808 / 1,810 / 1,791 | 1,807 / 1,811 / 1,788 | 85.2 / 82.6 / 80.9 | 85.8 / 83.2 / 80.5 | 0 / 0 / 0 | 0 / 0 / 0 | yes / yes / yes | yes / yes / yes |
| zurich-airport | 4,222 / 4,225 / 4,295 | 4,232 / 4,225 / 4,293 | 138.6 / 157.3 / 156.1 | 126.5 / 154.7 / 160.6 | 0 / 0 / 0 | 0 / 0 / 0 | no / no / yes | no / no / yes |

The branch gridlocks nowhere; London City's seed 2 gridlocks and does not drain on main, and drains on the branch.
Heathrow does not drain within the hour's limit on main either.

## Airside

`bench/airside-delay.ts` as `D:/cityflows-wt/330-pilot/R/roads1204m/run.sh` runs it, compared with that run's main
references with the wall-clock field left out: London City d1, Zurich d1 (`--daily 730`), Heathrow p1 (`--from 6
--to 8`) and Boston d1 identical at `df24fefc`; London City and Zurich again identical at `8ab984ee` (Heathrow's and
Boston's bays do not change in that commit). `tests/traffic/bundled-airport-load.test.ts` passes in full: airside
graphs and flight boards unchanged; the four graphs and the landside startup states move with the car parks and bays.

## Tests (at `8ab984ee`)

- `npm run check`: typecheck, lint, format and build pass; unit 2,855 passed, 5 skipped, with two 60 s timeouts under
  load (T12 York, route-audit Sindelfingen) that pass alone (10 of 10).
- `npm run test:city`: 101 files, 490 passed, 8 skipped.
- `npm run test:traffic:light`: 5 passed, 1 expected fail (T29).
- `tests/traffic/bundled-airport-load.test.ts` in full: 4 passed.
- `npm run test:e2e:light`: 80 passed.

## Left open

- Driving cars cut tight bends (offtracking) past bays that are clear of the lane (London City `n:1761`, `n:592`).
- On sharp bends neighbouring bays of one strip overlap each other (Heathrow 20454, Zurich 1840); rule H moves bays
  off lanes, not off each other.
- Vans in 5.5 m parallel bays (rule G).
- Lot cars waiting at their hold are touched by traffic (Lübeck `n:127`); strip-bay leaves (Lübeck `r:1941`, `n:1940`,
  `r:41`).
