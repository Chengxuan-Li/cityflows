# TASK-502 — Lanes of one road part, or fold with a stated yield (batch 4, P6): findings

Branch `task/502-lanes-part` from main `520aa1e1`. `src/network/movements.ts` (`partPaths`),
`src/network/conflicts.ts` (the fold pair and its yield), the call in `src/network/compile.ts`, and
one line in the importer's signal lane assignment (`src/importers/osm/controls.ts`: a fold pair
shares its green). No renderer, simulation or airside file is touched; outlines, lanes, paint and
the bundled archives are unchanged. Airside is identical on all four days.

## Merged with 497 and 503

`origin/task/503-bays-manoeuvres` (`c4a7f7cb`, on main `b0a972d4`: TASK-505, 497, 496) merged in at
`494d56f6`. Code merged cleanly; only pinned hashes conflicted. The archives stay 503's: the bundled
cities' fresh build and T451 pass on them (the `controls.ts` line leaves every import equal to its
archive). Re-pinned at `0462b1ad` for 502 on 497's side room and 503's bays: Munich and Sindelfingen
in T44, T49, T50, T55, T61, T62, T75, V106-V108, V117; Freiburg's gate state; the bundled airports'
graphs, bus lines (London City, Boston, Heathrow) and first ten minutes (London City, Heathrow).
Loaded states and boards unchanged; airside days identical to the 984ebfb8 references.

Overlap bench (seed 1, as below), 503 head `c4a7f7cb` against the merge, all ten cities:

| Cause | 503 | merge |
|---|---|---|
| 3a | 78 (63 `beside-in-junction`, 15 `adjacent-lanes`) | 25 (all `adjacent-lanes`: Boston n:1948 16, Munich n:201 3, Freiburg n:1531 2, Philadelphia n:162 2, Zurich n:1121 2) |
| 3b | 619 | 709 (Boston 524 to 611) |
| 7b | 152 | 123 |

Tiers on the merge: `npm run check` 399 files passed, 1 skipped (2,888 tests passed, 5 skipped),
build ok; `test:city` 105 files, 500 passed, 8 skipped; `test:traffic:light` 5 passed, 1 expected
fail; `test:e2e:light` 80 passed, 1 skipped; bundled-airport-load 4 passed.

## Rules

1. **Paths of neighbouring lanes of one road keep a body and a margin apart** (`partPaths`). Where
   two movements from different lanes of one road neither cross nor end in one lane and their
   centre lines come nearer than `PART_M` = 2.1 m (the design car's 1.8 m and 0.3 m), both move
   apart across their own headings, each by half of what is missing, over the stretch where they
   are near, on rounded ramps no steeper than 1:4 back to their lane ends, which stay with their
   headings. A path moves at most 1 m, crosses nothing at the node it did not cross, comes within a
   body of no other road's path it was clear of, and keeps its surface (half its narrower lane
   either side) inside the junction outline the unparted paths drew: parting uses the paved surface
   there is and paves none. Where an end of one already lies nearer the other path than 2.1 m (the
   lanes there are that close), they part only as far as that end.
   *Reason:* two paths nearer than a body cannot be driven side by side at once; where the room is
   there, lanes keep their width through a junction as their markings do (RASt 06; MUTCD 2009
   section 3B.09, a lane keeps its width up to its taper).
2. **Where the geometry forces them together, they fold: a conflict pair with a stated priority**
   (`populateConflicts`, `foldYield`). Two movements of one road whose centre lines stay nearer than
   2.0 m (`PART_M` less 0.1 m) conflict over the stretch where the bodies meet. Where their ranks
   differ (a through above a turn, 5.3) the rank orders them. Of two of one rank, the one whose
   path moves farther across towards the other (its end against its start, across its lane's end
   heading) folds; of two that move as far, the one that turns more. The folding movement takes
   half a rank less: it yields to the movement that keeps its line and to nothing it did not yield
   to before. On a mini-roundabout the pair is made but no movement ranks above another (TASK-269
   D4). *Reason:* the lane that continues has priority and the ending lane merges into it in turn,
   the zip merge: StVO §7(4) (traffic on the continuing lane lets the ending lane's vehicles in,
   one at a time, at the start of the narrowing); Highway Code rule 134 (merge in turn where a lane
   closes); MUTCD 2009 section 3B.09 (lane-reduction transition: the dropped lane's traffic merges
   into the through lane). Geometrically, the movement that keeps its line has nowhere to go; only
   the one that moves across can wait.

No per-id list. Section and rule numbers are cited from memory, not re-read for this task.

### Attempts

- Attempt 1 (`aec1cec0`, `972918c4`): parting before the junction polygon, folds below a body
  (then below a body and its margin, after Munich n:614's 1.81 m pair touched once). The outline
  followed the moved paths: a tooth on the island nose at Freiburg n:18 and a kink in Munich n:650's
  kerb, and T38.2 (the outline holds every movement surface) was not yet run.
- Attempt 2 (`c4089f0f`, `b6ff0706`): the outline first, from the unparted paths; a parted path
  keeps its lane surface inside it (T38.2). No outline changes; 131 parted paths become 105, the
  rest fold. `92e9ee3d` wires the fold into the importer's signal lane assignment (a fold pair
  shares its group's green, as TASK-447 C's body pairs do), which kept York's import, and so its
  archive, unchanged.

## What changes in the ten cities

| City | Nodes changed | Paths parted | Nodes whose pairs changed | Movements half a rank lower | Largest shift (m) |
|---|---|---|---|---|---|
| boston-logan | 5 | 4 | 5 | 3 | 0.37 |
| freiburg | 20 | 16 | 14 | 5 | 0.69 |
| heathrow | 26 | 30 | 12 | 6 | 0.24 |
| london-city-airport | 9 | 10 | 5 | 5 | 0.27 |
| luebeck | 13 | 7 | 10 | 7 | 0.58 |
| munich | 8 | 8 | 4 | 3 | 0.60 |
| philadelphia | 16 | 20 | 7 | 3 | 0.28 |
| sindelfingen | 4 | 4 | 2 | 0 | 0.15 |
| york | 9 | 4 | 7 | 6 | 0.16 |
| zurich-airport | 11 | 2 | 10 | 0 | 0.36 |
| all | 121 | 105 | 76 | 38 | 0.69 |

"Nodes whose pairs changed" counts nodes where a movement's conflict list changed (a new fold pair,
or a crossing relation of a moved path). Outlines changed: none.

## Overlaps (447 bench, seed 1, 07:00-10:00, Heathrow 07:00-08:00), main against branch

| Cause | boston-logan | freiburg | heathrow | london-city-airport | luebeck | munich | philadelphia | sindelfingen | york | zurich-airport | all |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 3a | 46→15 | 9→1 | 1→0 | 0 | 8→1 | 33→1 | 1→2 | 0 | 3→0 | 2 | 103→22 |
| 3b | 535→662 | 1→0 | 6 | 9 | 0 | 0 | 0→1 | 0 | 4→5 | 61 | 616→744 |
| 4 | 1→0 | 0 | 0 | 0 | 4 | 1 | 0 | 0 | 0 | 0 | 6→5 |
| 5 | 3 | 0 | 0 | 1 | 0 | 4→8 | 1→2 | 0 | 0 | 0 | 9→14 |
| 7a | 0→1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0→1 |
| 7b | 10→17 | 0 | 6→7 | 53 | 53→64 | 2→4 | 6→4 | 0 | 1→0 | 12 | 143→161 |
| 7c | 14→21 | 1→0 | 3→1 | 1→0 | 1 | 3 | 2 | 0 | 0 | 3 | 28→31 |
| 8a | 0 | 0 | 0 | 2 | 0 | 1→0 | 6 | 0 | 0 | 0 | 9→8 |
| 8b | 451→448 | 81 | 299→302 | 425 | 370→365 | 326→343 | 439→447 | 6 | 300→299 | 394 | 3091→3110 |
| 8c | 12→15 | 0 | 13→14 | 8→9 | 7→10 | 43→41 | 2 | 0 | 4→5 | 33 | 122→129 |
| 10 | 439→483 | 5→3 | 39→40 | 193 | 3→5 | 3→6 | 10→21 | 1→0 | 5→4 | 241 | 939→996 |

Main is TASK-496's run of `520aa1e1` (`D:/cityflows-wt/496-out`), classified with main's compile;
the branch is classified with its own. **3a falls from 103 to 22: `beside-in-junction` (two
movements of one road through each other) from 64 to 0**; the 22 left are all `adjacent-lanes`, on
the lanes before the junction (Boston r:2311's taper at n:1948 15, Philadelphia r:163 2, Freiburg
n:1531, Luebeck n:551, Munich 1, outside this package: lanes.ts, TASK-497).

Rises are not at a changed pair. They are at places of other causes that were there on main, whose
counts move with the traffic, one seed each:
- Boston 3b at n:541 (410 to 498) and n:485 (68 to 133), the Logan cluster of roads alongside, and
  7b/7c at n:563 and n:2628 (lanes r:2629 and r:3495 crossing without a node). These follow the
  longer queues of the Logan morning (Traffic below).
- Luebeck 7b at n:1594 (43 to 53): lane r:2331's end lies under movement r:1595#1>r:1597#1 (447
  B, a lane with no room).
- Munich 5 at n:647 (1 to 6): lane changes on r:958 beside r:29's lane (two roads alongside).
- 8b/8c/10 (manoeuvres past parked cars, lots, two levels): counts of manoeuvres and of cars,
  not of junction paths.
- One 7a (paired, Boston r:1932/r:1905 at n:1933, a 447 C crossing pair; not a fold).

## Traffic, mornings 07:00-10:00 at 0.15, seeds 1-3

| City | Seed | Completed | Mean delay (s) | Respawns | Gridlocked | Drains |
|---|---|---|---|---|---|---|
| heathrow | 1 | 4196 → 4195 | 143.5 → 143.0 | 1 → 0 | 0 → 0 | false → false |
| heathrow | 2 | 4202 → 4202 | 165.2 → 163.3 | 2 → 1 | 0 → 0 | false → false |
| heathrow | 3 | 4221 → 4222 | 170.4 → 159.2 | 2 → 0 | 0 → 0 | false → false |
| heathrow | mean | 4206 → 4206 | 159.7 → 155.2 | 1.7 → 0.3 | | |
| boston-logan | 1 | 4337 → 4323 | 497.4 → 504.9 | 80 → 74 | 0 → 0 | true → true |
| boston-logan | 2 | 4289 → 4285 | 410.3 → 584.3 | 47 → 122 | 0 → 0 | true → true |
| boston-logan | 3 | 4300 → 4286 | 533.9 → 525.2 | 72 → 85 | 0 → 0 | true → true |
| boston-logan | mean | 4309 → 4298 | 480.5 → 538.1 | 66.3 → 93.7 | | |
| munich | 1 | 2563 → 2574 | 106.3 → 97.2 | 6 → 4 | 0 → 0 | true → true |
| munich | 2 | 2536 → 2531 | 75.3 → 74.4 | 0 → 1 | 0 → 0 | true → true |
| munich | 3 | 2547 → 2548 | 89.8 → 99.1 | 4 → 2 | 0 → 0 | true → true |
| munich | mean | 2549 → 2551 | 90.5 → 90.2 | 3.3 → 2.3 | | |

Main is `bdc7f7eb` (TASK-496's run, the same network code as `520aa1e1`); the branch is `92e9ee3d`
(`a02c1519` moves only test pins). `npm run day-run -- <out> --city <c> --seed 1-3 --from 7 --to 10
--limit 60`. No city gridlocks on either side; Munich and Boston drain, Heathrow drains on neither
(its morning ends with the airport's own queues, as on main).

Boston seed 2 is the one row that moves: 47 respawns become 122 and the mean delay 410 s becomes
584 s. Traced (`jam-boston-main-s2.jsonl` against the branch's): on main too, n:1947's signal
holds r:2531#0>r:1949#0 at red for about 175 s at a time and four cars respawn there. On the branch
the queue behind it reaches n:1865, where two movements of r:1866 now fold (`paths-boston-n1865.png`);
the folding one waits its turn and the exit-full followers on r:1866#1>r:2531#0 respawn. No bodies
pass through each other and nothing is held by a cycle of waits: it is the n:1947 starvation's queue,
one seed, not a deadlock the geometry makes. Seeds 1 and 3 move within their noise (74 against 80,
85 against 72).

## Pictures

Re-shot with `bench/geometry-shots.ts` against main (`520aa1e1`) and the branch (`92e9ee3d`,
Vite in test mode), at the same frames: every place of the 12-05 list (main) and the 12-06 list
(`origin/task/495-audit-batch3`) whose frame holds a node this change touches, 93 places in the ten
cities (the frames of Boston, Munich, Philadelphia, Sindelfingen and Zurich show no drawn
difference). Per place:
`places.csv`.

- 71 identical to the pixel.
- 22 differ, all in the junction guide dashes, which follow the movement paths: Freiburg 10,
  Heathrow 7 (three frames of one junction, n:3615), London City 3, Luebeck 1, York 1. Outlines,
  kerbs, islands and paint are unchanged. At Heathrow s21 one guide line is a dash shorter where its two
  paths now fold.
- No place is new or worse in either list; no place was a listed defect this change fixes (the
  audits list surfaces, not paths).

Pairs (main left, branch right, change boxed): `shot-freiburg-n18.png`, `shot-freiburg-s23.png`,
`shot-freiburg-s60.png`, `shot-freiburg-r1177-r1078.png`, `shot-heathrow-26.png`,
`shot-heathrow-s21.png`, `shot-london-city-airport-s29.png`, `shot-luebeck-s27.png`,
`shot-york-s46.png`. Path plots (lanes grey, movements coloured, a fold pair dashed):
`paths-munich-n650.png` (two left-lane paths of one arm parted, 3a's largest place, 33 to 1) and
`paths-boston-n1865.png` (two paths of r:1866 parted as far as the paved surface allows, still
nearer than 2.0 m where they leave, so they also fold: the one that moves across yields).

## Airside

`bench/airside-delay.ts --checks --vehicles` at `a02c1519`, as `330-pilot/R/roads1204m/run.sh`,
against the main references there (wall-clock fields left out): London City d1, Zurich d1
(`--daily 730`), Heathrow p1 (06:00-08:00) and Boston d1 are each identical. The bundled-airport
load test's flight boards and loaded states are unchanged; its graphs, bus lines (their routes run
over parted paths) and London City's and Heathrow's first ten minutes are re-pinned.

## Tests

- `tests/network/T447-body-conflicts.test.ts`: two of one road part with the paved room there is
  (and not past the outline: with the node's own outline the test's paths stay put); two that keep
  a body but not its margin apart fold, the one that moves across half a rank lower. Both fail on
  main.
- Re-pinned with the change: Munich's and Sindelfingen's render and graph hashes (T44, T49, T50,
  T55, T61, T62, T75, V106-V108, V117), Freiburg's gate state hash, and the bundled-airport-load
  pins above. The archives are not rebuilt: the York import, the one the signal grouping touched,
  is equal to its archive.

Tiers at `a02c1519` (src as `92e9ee3d`) with the airport re-pin:
- `npm run check`: 396 files passed, 1 skipped; 2,877 tests passed, 5 skipped; build ok.
- `npm run test:city`: 103 files passed; 495 tests passed, 8 skipped.
- `npm run test:traffic:light`: 2 files passed; 5 passed, 1 expected fail.
- `npm run test:e2e:light` (own port): 80 passed, 1 skipped.
- `tests/traffic/bundled-airport-load.test.ts`: 4 passed.

## Not covered by this package

- `adjacent-lanes` contacts (3a, 22 left): two lanes of one road whose own centre lines lie
  nearer than a body before the junction (Boston r:2311's taper at n:1948, Philadelphia r:163 at
  n:162, Luebeck n:551, Freiburg n:1531). Lane geometry, `src/network/lanes.ts` (TASK-497).
- A lane end under another movement where the junction leaves no room (7b, Luebeck n:1594, 447 B).
- Roads alongside each other without a node (3b, Boston's Logan cluster n:541/n:485), and lanes
  crossing without a node (7c, Boston n:563, n:2628): the importer's road joining, not this rule.
- Boston n:1947's signal starves r:2531#0>r:1949#0 (a car waits about 175 s at red, on main too);
  the exit-full respawns behind it at n:1865 are its queue, not a deadlock of bodies.
- Folds are ordered by rank at the conflict zone; a fold through a signal shares its group's green
  (the importer no longer splits a fold pair into two groups). Neither is a lane-drop marking: the
  paint is unchanged (TASK-499).
