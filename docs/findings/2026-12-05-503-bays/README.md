# TASK-503 — Bays and manoeuvres where car bodies touch (geometry sprint batch 4, P7): findings

Branch `task/503-bays-manoeuvres` from main `533cb198`. No task file (the brief is the sprint package). The stalls
compile at load (`src/network/stalls.ts`); the import uses them only to infer lot capacities, so a fresh archive
differs from the committed one in those; the archives are rebuilt on TASK-497's (see "Archives"). Defects from
the 12-05/12-06 audits and the TASK-496 overlap bench: 8a "parked car in a lane" (9 pairs, from TASK-432's
corner bays: Philadelphia `n:3026`) and 8b "manoeuvres through another car" (3,091 pairs).

## Rules and reasons

1. **A lot bay stands clear of the body that drives the bends beside it** (`bendBodies`, `src/network/stalls.ts`).
   A van (5.5 m by 2.0 m, the largest body that parks in a bay) is posed along each lane and movement near a lot, front
   on the path and rear a body length back along it, every 0.25 m; where the path bends the body cuts the chord. A bay
   whose parked van would overlap such a body by more than 2 cm is not placed. *Reason:* TASK-447's rule H (bays clear
   of driven lanes) runs only in `compileStrip`, for street strips; TASK-432's lot stalls only keep off road surfaces
   and node outlines. A lot-interior junction with 1.5 m kerbs lets the first bay of each aisle reach the corner, where
   a turning vehicle's body cuts across it (Philadelphia `n:3026`). A bay in the swept path of the circulation is a
   defect bay: EAR 05 and the IStructE guide keep bays out of the swept path of the aisles and turns. This is why 432's
   bays escaped H: H never looked at lot stalls, and the stall clearance looked at road outlines, not at bodies on the
   bend.
2. **A manoeuvre into a perpendicular or angled lot bay is planned around the bays beside it** (`bayApproach`,
   `src/sim/manoeuvre.ts`). Of TASK-447's turn from the stall's node and two turns that start on the approach line
   before the mouth (arms of 1 and 1.5 times the mouth's offset), the first whose body meets none of the design-car
   bodies (4.5 m by 1.8 m) in the bays around is taken, else the one meeting fewest. A lot arrival's drive ends where
   that turn starts, on the straight run of its aisle; no plan backs along the aisle (a leave backs out of the bay,
   then drives on). The room a bay's departure checks is its leave's own reach. Street bays keep 447's paths exactly
   (a parallel bay its reverse S, a perpendicular or angled one its turn; checked path by path, car and van, in all
   2,156 of Lübeck's street bays: the same). *Reason:* a driver swings wide on the aisle and enters square to the
   bay, so the body does not cut the corner
   of the neighbouring bays (the IStructE guide's aisle widths assume this entry; an angled bay is entered at its own
   angle). On a street the turn starts from the lane, which 447 already planned.
3. **A vehicle takes a bay only where its manoeuvres clear the bodies around it, and theirs clear it**
   (`bayConflicts`, `bayFits`, `src/sim/parking.ts`). Before an arrival takes a bay (and when a start car is placed)
   its pull-in and leave, from and to each pose it can use, are swept against the parked, reserved or claimed bodies of
   the bays within 14 m at its level, and theirs against it. Car beside car is not checked (rule 2 plans for it). With
   no fitting start bay, a van starts in one whose neighbours it meets hold only start stock with no trip's car; that
   stock is not placed. *Reason:* bays are sized for the design car (EAR 05: 2.5 m by 5.0 m, 5.5 to 6.0 m parallel;
   RASt 06: 5.2 to 5.75 m parallel; US practice 8.5 to 9 ft by 18 ft); a 5.5 m van needs the next bay's room, which is
   why larger-vehicle bays are drawn longer (EAR 05 and the IStructE guide: 6.0 to 6.5 m and more for vans). A van
   therefore uses a bay with a free neighbour, which is what van drivers do.
4. **Parked: a lot drive's body trailing its front.** Attempt 1 rounded the lot path's corners; attempt 2
   (`trailingPath`, kept in scratch `D:/cityflows-wt/503-out/trailingPath-parked.ts`) laid the body on the chord from
   the path a body length back to its front. Attempt 2 cut 8b further (six cities; Boston 143 to 72, Heathrow 97 to
   69, Philadelphia 211 to 52, Zurich 204 to 141 against the branch as committed), but the chord cuts into the
   opposite lane of a two-way aisle, and 8c rose in that run (Boston 12 to 23, Heathrow 13 to 19 against main). Two
   attempts, then parked. Read against the final run (8c Boston 16, Heathrow 19 without it), that rise is not clearly
   the chord's, so the variant may deserve a third look; the body still swings about its front at aisle corners, which
   is most of the 8b left (see "Overlap bench").
5. **A lot drive stops short of a body turning into or backing out of a bay across its path.** Lot following used
   only the other car's front on one's own line; a body standing across the aisle off that line was not seen.
   *Reason:* the rule-2 turns occupy more of the aisle while they last, and a driver waits for them.

TASK-432's circulation rules and 447's (3e) rules are kept: lot paths, aisle bands, lane holds and the street
manoeuvres are unchanged; their tests pass (see "Tests").

## Tests that fail on main

- `tests/sim/T503-van-bays.test.ts`: a car and a van choose bays in a two-bay 5.5 m parallel strip, in both orders;
  each one's pull-in and leave must clear the other's parked body. Main: "van in bay 0 meets the car in bay 1: 0.028".
- `tests/network/T503-lot-corner-bay.test.ts`: a lot on a two-way service T junction (lanes 2.5, 3 and 3.5 m); no
  stall's parked van may overlap the turning van's body by more than 5 cm. Main: the stalls at (5.7, 5) and (-5.7, 5)
  are struck.

## Bays

Lot bays and lot bays reachable from an entrance (`lotPath` in and out), main `533cb198` against the branch. Street
bays are unchanged (23,181); rule 1 looks at lot stalls only, as H already covers the street strips.

| City | Lot bays | Reachable |
| --- | --- | --- |
| Munich | 509 → 504 | 454 → 449 |
| Sindelfingen | 582 → 561 | 550 → 529 |
| Philadelphia | 1,244 → 1,217 | 1,083 → 1,056 |
| Lübeck | 1,142 → 1,108 | 1,067 → 1,034 |
| York | 937 → 915 | 827 → 805 |
| London City | 1,791 → 1,767 | 1,649 → 1,625 |
| Heathrow | 20,542 → 20,417 | 17,576 → 17,452 |
| Zurich | 4,463 → 4,388 | 3,995 → 3,920 |
| Boston | 3,502 → 3,486 | 3,015 → 3,000 |
| Freiburg | 177 → 175 | 103 → 101 |
| All | 34,889 → 34,538 (−351, 1.0%) | 30,319 → 29,971 (−348) |

Every dropped bay is one whose parked van a turning van's body overlaps by more than 2 cm (the rule's own test), so
each is a defect bay; the ones at Philadelphia `n:3026` (the corner bays of two aisles at a lot-interior junction)
are the 8a pairs of the bench there (6 to 0).

## Overlap bench

`bench/car-overlaps.ts`, mornings 07:00-10:00 at 0.15, seed 1 (Heathrow 07:00-08:00), all ten cities, main against the
branch (main: TASK-496's run on `533cb198`'s source, `D:/cityflows-wt/496-out/overlaps-report.md`). Pairs by cause:

| Cause (main → branch) | Boston | Freiburg | Heathrow | London City | Lübeck | Munich | Philadelphia | Sindelfingen | York | Zurich | all |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 3a lanes beside each other | 46 → 32 | 9 → 9 | 1 → 0 | 0 → 0 | 8 → 6 | 33 → 28 | 1 → 0 | 0 → 0 | 3 → 2 | 2 → 2 | 103 → 79 |
| 3b two roads alongside | 535 → 524 | 1 → 2 | 6 → 11 | 9 → 9 | 0 → 0 | 0 → 2 | 0 → 0 | 0 → 0 | 4 → 1 | 61 → 69 | 616 → 618 |
| 4 leaving a place or bay | 1 → 0 | 0 → 0 | 0 → 0 | 0 → 0 | 4 → 11 | 1 → 0 | 0 → 0 | 0 → 0 | 0 → 0 | 0 → 0 | 6 → 11 |
| 5 lane change | 3 → 7 | 0 → 0 | 0 → 1 | 1 → 0 | 0 → 1 | 4 → 2 | 1 → 0 | 0 → 0 | 0 → 0 | 0 → 3 | 9 → 14 |
| 7b crossing, no pair, one node | 10 → 22 | 0 → 0 | 6 → 5 | 53 → 56 | 53 → 42 | 2 → 9 | 6 → 2 | 0 → 0 | 1 → 0 | 12 → 13 | 143 → 149 |
| 7c crossing, no pair, two nodes | 14 → 14 | 1 → 1 | 3 → 4 | 1 → 4 | 1 → 0 | 3 → 0 | 2 → 6 | 0 → 0 | 0 → 0 | 3 → 1 | 28 → 30 |
| 8a parked car beside a lane | 0 → 0 | 0 → 0 | 0 → 0 | 2 → 1 | 0 → 0 | 1 → 0 | 6 → 0 | 0 → 0 | 0 → 0 | 0 → 0 | 9 → 1 |
| 8b manoeuvre past a parked car | 451 → 143 | 81 → 52 | 299 → 97 | 425 → 148 | 370 → 135 | 326 → 204 | 439 → 211 | 6 → 5 | 300 → 122 | 394 → 204 | 3091 → 1321 |
| 8c manoeuvre, a driving car or another | 12 → 16 | 0 → 0 | 13 → 19 | 8 → 8 | 7 → 9 | 43 → 26 | 2 → 4 | 0 → 0 | 4 → 7 | 33 → 35 | 122 → 124 |
| 10 two levels, or apart | 439 → 506 | 5 → 4 | 39 → 38 | 193 → 214 | 3 → 8 | 3 → 6 | 10 → 11 | 1 → 1 | 5 → 8 | 241 → 195 | 939 → 991 |
| completed | 4337 → 4324 | 1529 → 1528 | 1354 → 1349 | 1938 → 1937 | 2506 → 2507 | 2563 → 2570 | 4651 → 4652 | 444 → 444 | 1806 → 1806 | 4219 → 4225 | |
| mean delay (s) | 497.4 → 619.1 | 60.7 → 62.9 | 123.5 → 123.0 | 124.0 → 220.3 | 130.8 → 127.5 | 106.3 → 102.3 | 159.3 → 171.1 | 16.8 → 17.0 | 86.7 → 84.9 | 153.8 → 139.2 | |
| respawns | 80 → 108 | 0 → 2 | 1 → 0 | 0 → 14 | 0 → 0 | 6 → 2 | 1 → 29 | 0 → 0 | 0 → 0 | 2 → 0 | |

Parking rows:

- **8a parked car beside a lane: 9 → 1.** Philadelphia's six (`n:3026`) and Munich's one are gone; the one left is
  London City's.
- **8b manoeuvre past a parked car: 3,091 → 1,321 (−57%)**, every city down. By the bay struck and the mover's
  phase (scratch `D:/cityflows-wt/503-out/parking-contacts.ts`): turning into or backing out of a lot bay 1,166 →
  150 (rules 2 and 3); pulling into or out of a parallel street bay 942 → 309 (rule 3: a van takes a 5.5 m bay
  only beside a free one); a lot drive along the circulation path past parked cars 972 → 838 (its body pivots
  about its front at aisle corners: rule 4, parked); perpendicular and angled street bays 11 → 24 (their paths
  are 447's, unchanged; which car uses which bay moved).
- **8c manoeuvre and a driving car: 122 → 124.** By the phases of the two cars (the same script): a bay
  manoeuvre (park or leave) against another car 28 → 18; two lot drives 7 → 8; a car on its lot path against a car
  on the road at the lot's mouth 87 → 98. The last are the lot connections (TASK-432's circulation where it meets or
  runs along the road: Heathrow `pk:11555`'s aisle runs on lane 1418 against its direction, Boston's `r:3547`, Munich's
  `n:775`); they are the same places on main, and their count follows which cars choose those lots.
- **4 leaving a place or bay: 6 → 11**, all of it Lübeck (4 → 11; seed 2: main 8, branch 4). Street paths are
  unchanged (above), so this follows which car leaves which bay when. With seed 2, Lübeck's parking rows read: 4
  8 → 4, 8b 386 → 115, 8c 17 → 7.

The other rows move with the traffic (Boston's 7b 10 → 22, Zurich's 10 241 → 195); TASK-496 owns them.

## Places

Both places lists (12-05 `docs/findings/2026-12-05-geometry-audit/places.json` and 12-06
`docs/findings/2026-12-06-geometry-audit/places.json`: 147 re-check, 590 screen and 51 new places, 788 frames) shot on
main and on the branch, all ten cities, with `bench/geometry-shots.ts` against scratch Vite servers. 659 are
pixel-identical; 129 differ, and in every one only bays and the cars parked in them differ: the compiled networks
are the same apart from parking (lanes, nodes, roads, junctions and paint identical; only the connector indices that
follow the dropped bays move), and the differing frames show start cars standing in other bays, and corner bays gone
at lot junctions (Philadelphia `s13`, `P24`; Lübeck `s14`; York `s15`). **None new, none worse.** No listed place is a
bay in a lane or a manoeuvre, so none is fixed by this package; the visible change is at the lot junctions. Two
one-bay lots lose their bay (York `pk:4502`, Zurich `pk:7250`).
The one listed place where a parked body stands differently in kind: Freiburg `s31` (12-06: minor, "a parked car body
no longer overhangs the asphalt"), where a start van, not a car, now stands in a bay on the curve (its
neighbour is free, rule 3); its body reaches the lane's edge (clear by 0.00 m; a car's by 0.15 m), as 447's H allows.
Judged unchanged (minor).

## Traffic

`npm run day-run -- <dir> --city <c> --seed 1-3 --from 7 --to 10 --jobs 2 --limit 60`, mornings at 0.15, main against
the branch (main for Munich, London City and Boston: TASK-496's runs of the same source, `bdc7f7eb` in their tables).
Reported, not gated.

| City | Seed | Completed | Mean delay (s) | Respawns | Gridlocked | Failed | Drains |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Boston | 1 | 4337 → 4324 | 497.4 → 619.1 | 80 → 108 | 0 → 0 | 0 → 0 | yes → yes |
| Boston | 2 | 4289 → 4289 | 410.3 → 488.4 | 47 → 72 | 0 → 0 | 0 → 0 | yes → yes |
| Boston | 3 | 4300 → 4298 | 533.9 → 465.5 | 72 → 66 | 0 → 0 | 0 → 0 | yes → yes |
| Freiburg | 1 | 1529 → 1528 | 60.7 → 62.9 | 0 → 2 | 0 → 0 | 0 → 0 | yes → yes |
| Freiburg | 2 | 1507 → 1509 | 59.1 → 62.0 | 0 → 3 | 0 → 0 | 0 → 0 | yes → yes |
| Freiburg | 3 | 1521 → 1522 | 63.2 → 63.1 | 0 → 0 | 0 → 0 | 0 → 0 | yes → yes |
| Heathrow | 1 | 4196 → 4194 | 143.5 → 145.3 | 1 → 0 | 0 → 0 | 36 → 36 | no → no |
| Heathrow | 2 | 4202 → 4204 | 165.2 → 169.7 | 2 → 4 | 0 → 0 | 31 → 31 | no → no |
| Heathrow | 3 | 4221 → 4218 | 170.4 → 161.8 | 2 → 2 | 0 → 0 | 39 → 39 | no → no |
| London City | 1 | 1938 → 1937 | 124.0 → 220.3 | 0 → 14 | 0 → 0 | 0 → 0 | yes → yes |
| London City | 2 | 1953 → 1950 | 192.3 → 244.9 | 0 → 9 | 0 → 0 | 0 → 0 | yes → yes |
| London City | 3 | 1896 → 1905 | 784.5 → 278.7 | 120 → 8 | 0 → 0 | 0 → 0 | yes → yes |
| Lübeck | 1 | 2506 → 2507 | 130.8 → 127.5 | 0 → 0 | 0 → 0 | 0 → 0 | yes → yes |
| Lübeck | 2 | 2573 → 2565 | 134.6 → 135.7 | 0 → 0 | 0 → 0 | 1 → 1 | yes → yes |
| Lübeck | 3 | 2496 → 2502 | 140.4 → 136.9 | 0 → 0 | 0 → 0 | 0 → 0 | yes → yes |
| Munich | 1 | 2563 → 2570 | 106.3 → 102.3 | 6 → 2 | 0 → 0 | 0 → 0 | yes → yes |
| Munich | 2 | 2536 → 2540 | 75.3 → 76.8 | 0 → 0 | 0 → 0 | 0 → 0 | yes → yes |
| Munich | 3 | 2547 → 2541 | 89.8 → 96.0 | 4 → 6 | 0 → 0 | 0 → 0 | yes → yes |
| Philadelphia | 1 | 4651 → 4652 | 159.3 → 171.1 | 1 → 29 | 0 → 0 | 0 → 0 | yes → yes |
| Philadelphia | 2 | 4553 → 4568 | 171.7 → 170.4 | 17 → 10 | 0 → 0 | 0 → 0 | yes → yes |
| Philadelphia | 3 | 4675 → 4688 | 158.0 → 153.0 | 13 → 11 | 0 → 0 | 0 → 0 | yes → yes |
| Sindelfingen | 1 | 444 → 444 | 16.8 → 17.0 | 0 → 0 | 0 → 0 | 0 → 0 | yes → yes |
| Sindelfingen | 2 | 444 → 444 | 16.9 → 16.9 | 0 → 0 | 0 → 0 | 0 → 0 | yes → yes |
| Sindelfingen | 3 | 445 → 445 | 16.5 → 16.5 | 0 → 0 | 0 → 0 | 0 → 0 | yes → yes |
| York | 1 | 1806 → 1806 | 86.7 → 84.9 | 0 → 0 | 0 → 0 | 26 → 26 | yes → yes |
| York | 2 | 1808 → 1812 | 82.4 → 80.1 | 0 → 1 | 0 → 0 | 24 → 24 | yes → yes |
| York | 3 | 1786 → 1791 | 81.1 → 82.8 | 0 → 0 | 0 → 0 | 26 → 26 | yes → yes |
| Zurich | 1 | 4219 → 4225 | 153.8 → 139.2 | 2 → 0 | 0 → 0 | 11 → 11 | no → no |
| Zurich | 2 | 4223 → 4232 | 165.3 → 133.0 | 0 → 0 | 0 → 0 | 6 → 6 | no → no |
| Zurich | 3 | 4277 → 4265 | 189.8 → 180.2 | 1 → 0 | 0 → 0 | 5 → 5 | yes → yes |

- No run gridlocks; every city drains as on main. Zurich seeds 1 and 2 and Heathrow's three do not drain on main
  either, with the same failures (no parking near the work places, Zurich 11, 6, 5; Heathrow 36, 31, 39) and the same
  late trips (Heathrow about 650 on both).
- Respawns, traced with `bench/day-jam.ts`: London City's (14, 9, 8; main 0, 0, 120) are at the trunk signal group
  `n:281`, `n:810`, `n:1106`, `n:1143` and the box at `n:9`, the jam main's seed 3 shows; Philadelphia's 29 (seed 1;
  main 1, but 17 and 13 on seeds 2 and 3) at signals `n:389`, `n:807`, `n:1232` and `n:1224`; Freiburg's 2 and 3 at
  the boxes `n:1566` and `n:1531`, whose exits are 5 m links with no bays. No jam waits on a bay or a lot (of the
  waits logged each minute, Philadelphia's 1,248 name a lot or an arriving car twice, London City's 860 once). Mean
  delay moves both ways (London City 367 → 248 over the three seeds, Boston 480 → 524, Zurich 170 → 151; the
  other cities within a few seconds).
- Step time: a morning hour on both trees at once, York 07:00-09:00 29.9 s on the branch, 26.6 s on main; Munich
  07:00-08:00 22.7 s and 20.0 s. The table's step columns are not comparable (other benches shared the machine).

## Airside

`bench/airside-delay.ts --checks --vehicles` for London City d1, Zurich d1 (`--daily 730`), Heathrow p1 (`--from 6
--to 8`) and Boston d1 on the branch, as in `D:/cityflows-wt/330-pilot/R/roads1204m/run.sh`, against the main
`984ebfb8` references there, every field but wall-clock time compared (ids included): **all four identical.** No
airside file is touched.

## Tests

- `npm run check`: typecheck, lint, format, unit (2,880 passed, 5 skipped) and build pass.
- `npm run test:traffic:light`: 5 passed, 1 expected fail (T29).
- `npm run test:e2e:light` (port 4573): 80 passed, 1 skipped.
- `tests/traffic/bundled-airport-load.test.ts` in full: 4 passed after the re-pins below.
- `npm run test:city`: 477 passed, 8 skipped, 18 failed, the 18 being the archive tests below (9 cities × 2). Re-pinned, each with a TASK-503 line: T457's ten state
  hashes (off and stateful) and Freiburg's stateful-tram hash; Freiburg's gate (`freiburg.city.test.ts`, 1,529 to
  1,528 completed, 60.7 to 62.9 s); the compiled hashes of Sindelfingen and Munich in T44, T50, T62, T75, V106, V107,
  V108 and V117 (and V117's kerbs, which follow the lot bays); the airports' compiled graphs and startup states
  (boards and transit unchanged).
- The archives were not rebuilt until it was this package's turn; until then `T451-stops` "an archive differs only
  in transit and nextId" and `bundled-cities` "the bundled archive is a fresh build of its extract" failed for nine
  cities. See "Archives".
- TASK-432's tests: `lot-crossings.test.ts`'s joined case allowed the nearest bay up to 6 m from the lot junction; the
  corner bays (5.1 m) are the ones a turning van sweeps, so the nearest is now one bay on (7.2 m) and the bound is
  8 m for the joined case (6 m for the others). `T54-lot-cities`, `lot-mouths`, `lot-admission`, `lot-aisle-lanes`,
  `T54-lot-circulation`, the parking tests and 447's T54 parking motion pass unchanged.
- New: `tests/sim/T503-van-bays.test.ts`, `tests/network/T503-lot-corner-bay.test.ts` (both fail on main, see above).
  `tests/sim/T52-parking-stock.test.ts`'s class-choice test loads a fresh engine per class (a van takes a 5.5 m bay
  only beside a free one, so it no longer takes the bay beside the car the same test just parked).

## Archives

Merged with `origin/task/497-widening-guard` (`3a9c5e48`, with 498, 499 and 505), then all ten real-place archives
rebuilt with `bench/bundled-cities.ts`. Each differs from 497's only in lot capacities (the import infers them from
the bays, and the bays a turning van sweeps are left out) and its manifest's city hash:

| Archive | 497 (bytes) | Rebuilt | Lots changed | Capacity |
| --- | --- | --- | --- | --- |
| Freiburg | 5,886,874 | 5,886,874 | 0 | 0 |
| Munich | 5,265,190 | 5,265,190 | 4 | -5 |
| Sindelfingen | 1,951,708 | 1,951,708 | 5 | -21 |
| Philadelphia | 6,615,273 | 6,615,273 | 9 | -23 |
| Lübeck | 9,378,014 | 9,378,014 | 10 | -17 |
| York | 7,117,115 | 7,117,115 | 2 | -2 |
| London City | 5,195,942 | 5,195,942 | 9 | -16 |
| Heathrow | 17,346,258 | 17,346,255 | 24 | -91 |
| Zurich | 14,475,708 | 14,475,708 | 16 | -70 |
| Boston | 12,657,957 | 12,657,957 | 10 | -16 |

Three lots now store capacity 0 (York `pk:4502`, Heathrow `pk:11533`, Zurich `pk:7250`): every bay they had is one a
turning van sweeps. The compiled capacities come from the bays and do not move; the compiled lots carry the stored
capacity in `source`, so the four airports' compiled-graph pins in `bundled-airport-load` move, their startup states
(Heathrow's apart, moved by the merge) do not. Airside on the rebuilt archives (LCY d1, ZRH d1, LHR p1, BOS d1) is
identical to the `984ebfb8` references, `wallS` ignored (`D:/cityflows-wt/503-out/airside-rebuild/`).

After the merge and rebuild: `npm run check` passes (unit 2,886 passed, 5 skipped); `test:city` 500 passed, 8 skipped; `test:traffic:light` 5 passed,
1 expected fail; `test:e2e:light` 80 passed, 1 skipped; `bundled-airport-load` 4 passed.

## Pictures

- `philadelphia-n3026-corner-bays-before.png`, `-after.png`: the lot junction `n:3026` (the 8a pairs), bays with a
  parked van (dotted); the bays on the corners, which a turning van sweeps, are gone.
- `london-city-airport-angled-bay-15-before.png`, `-after.png`: an angled lot bay's pull-in (red) and leave (blue) by a
  car, the lot drive in green: main's turn from the stall's node swings through the bays opposite; the branch's turns
  in from the aisle.
- `philadelphia-s-s13-lot-before.png`, `-after.png`: the app at screen place `s13`, a lot with its corner bays left
  out.
