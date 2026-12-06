# TASK-496: the older traffic findings, re-measured on main `520aa1e1`

2026-12-06, batch 4's first step of the geometry sprint. Measurement only: no source, archive or pin changed. Owner's rule:
"we are not too concerned about traffic throughput. we concern more about geometry cleanness and reason." Delay, completed
trips and respawns are reported. A jam counts only when it shows a defect: bodies through each other, a car standing past its
line, or a deadlock the geometry or a rule makes.

**Runs** (all on `520aa1e1`, at most two processes at a time; raw output in `D:/cityflows-wt/496-out`):

- `bench/car-overlaps.ts`, ten cities, 0.15, seed 1, 07:00 to 10:00 (Heathrow to 08:00).
- `npm run day-run -- <out> --city boston-logan,london-city-airport,munich --seed 1-3 --from 7 --to 10 --jobs 2 --limit 60`,
  once as main and once with `--driver waitingHeadKeepsClaim`.
- `bench/day-jam.ts` (who waits for whom, the respawns and their reasons): Boston seed 1, London City seed 3, Munich seed 1,
  and with the waiting-head setting London City seed 2 and Boston seed 3.
- `npm run capacity-check -- [--waiting-head] --case <c>` for M1, M2, M3, R1@400, R1@1000, R3, J1, J2, G1s@0 and S1.
- A scratch probe outside the repository (`D:/cityflows-wt/496-out/probe-braking.ts`): one-step speed drops over 3 m/s in
  0.1 s, entries to junction-group inner lanes, inner-lane stands over `boxWaitS`, and cars standing past a signal or stop
  line (sampled once a second). Munich, Freiburg and Boston, seed 1, 07:00 to 10:00.

## Traffic on main (reported, not gated)

Seeds 1 / 2 / 3, 07:00 to 10:00 at 0.15, mode choice on.

| City | Completed | Mean delay (s) | Respawns | Gridlocked | Drains |
| --- | --- | --- | --- | --- | --- |
| Munich | 2,563 / 2,536 / 2,547 | 106.3 / 75.3 / 89.8 | 6 / 0 / 4 | 0 / 0 / 0 | yes / yes / yes |
| London City | 1,938 / 1,953 / 1,896 | 124.0 / 192.3 / 784.5 | 0 / 0 / 120 | 0 / 0 / 0 | yes / yes / yes |
| Boston Logan | 4,337 / 4,289 / 4,300 | 497.4 / 410.3 / 533.9 | 80 / 47 / 72 | 0 / 0 / 0 | yes / yes / yes |

Step wall time, Munich: 4.3 / 3.6 / 3.5 s per simulated hour (Boston 41 to 49 s).

## TASK-433: stop signs, and the car that halts past its line

**Verdict: the stop-sign half is throughput only; the amber half is gone; a third case of "past its line" is still a defect.**

- **Stop-sign flow.** `capacity-check` G1s@0: 563 cars an hour (0.52 of the 1,091 read value), the same with and without the
  waiting-head setting. TASK-443's `stopLineBraking` is on by default; what is left is the 1 s full stop and the kinematics
  (TASK-433's own bound: about 735 an hour with a 1 s stand). No law gives a time, only a full stop (StVO Zeichen 206, Highway
  Code rule 171, MUTCD 2B.05). Throughput only: close it under the sprint rule.
- **Amber.** S1: 720 cars an hour, 0.00 greens with a car beyond its stopping point, 0 of the first four over the stop line
  (443's `signalLineBraking`, on by default). Gone.
- **Still a defect: a granted car stands past its line.** A car granted on a predicted exit keeps its grant past the line. It
  gives the grant back only when its front reaches the lane's end (`src/sim/engine.ts`, `commit`: the `blockedExit` release
  at `position >= lane.lengthM`). There it stands, on the crossing or in the other road's lane. TASK-471 named this and did
  not build it.
  - At signals, cars standing past their line, sampled once a second: Boston 932 cars and 28,061 car-seconds (r:2311 at
    n:1948 alone 6,160); Munich 138 cars and 1,036 car-seconds (group 10's entries r:269 and r:964); Freiburg 181 and 908.
    Most are group entries whose line stands 3 to 9 m before the lane's end, so the car stands on the crossing.
  - At stop signs: 0 in Munich and Freiburg, 5 cars in Boston.
  - Boston n:541 (uncontrolled; TASK-471 moved its lines back about 11 m): 400 of the 559 Boston pairs of causes 3b, 7b and 7c
    have a car standing past the line itself, inside the next road's lane (picture `boston-n541-past-its-line.png`).
  - Four of Boston seed 1's signal respawns are heads standing 8 to 12 m past their line (r:2311, r:3331, r:1074).
- **Reason for the fix.** A driver who sees the way ahead fill stops at the line while braking at a comfortable rate still
  stops them there. The driver does not roll on to the edge of the crossing road: StVO §11(1) (do not enter a junction you
  would have to stop in), §37(2) (stop at the stop line), Highway Code rules 174 and 176, MUTCD 3B.16 (the stop line is where a
  stopped vehicle leaves the intersection clear).
- **Next step:** package P1 below.

## TASK-434: one stream starves the other

**Verdict: a rule defect at rings and priority approaches, and a deadlock rule at merges. It is not only saturation.**

| Case (cars an hour, five seeds) | Main | With `waitingHeadKeepsClaim` |
| --- | --- | --- |
| R1@400 (one-lane roundabout, circulating demand 400) | entering 1,247, circulating 51 | entering 809, circulating 395 |
| R1@1000 | entering 1,247, circulating 50 | 568, 568 |
| R3 (four saturated arms) | starved, 193 respawns, least arm 32 | 378 a arm, least 363, 2 respawns |
| J1 (give way into a jammed road) | major 330, minor 330 | major 600, minor 60 |
| M1 (ramp into one lane) | ramp share 1.00, main road starved, 47 respawns | the same (the setting skips merges) |
| M2 (ramp into two lanes) | ramp share 0.04, ramp starved, 41 respawns; the harness's straight-box count gives 120 overlap samples (not traced) | the same |
| M3, G1s@0, S1 | 1,384; 563; 720 | the same |

- **Rings (R1, R3).** On main the circulating stream, which has priority, gets 51 of 400 cars an hour. The cars that should give
  way take the gap the circulating head waits for: a standing head has no claim (434's finding, unchanged). That breaks StVO
  §8(1a) with Zeichen 215 and 205, Highway Code rule 185, and the US rule that entering traffic yields (MUTCD R1-2 at
  roundabout entries). It is a rule defect, not saturation. The fix exists as TASK-445's setting, off by default by the owner's
  call of 2026-11-30.
- **J1 on main** splits 330 / 330 into a jammed road (TASK-490's let-in on). The main road letting one in at a time in a jam is
  StVO §11(3) courtesy. It is acceptable conceptually, and so is the setting's 600 / 60.
- **Merges.** In `src/sim/merge.ts`, `canEnter`, a main-road car that can stop yields to a waiting ramp car, and a standing car
  can always stop. So a standing main-road head yields to every ramp car (M1). That is backwards: StVO §18(3), Highway Code
  rule 259 and the US ramp YIELD give the through road priority, and in a slow queue drivers merge in turn (StVO §7(4), Highway
  Code rule 134). M2's starved ramp is consistent with priority (saturation).
- **The cities.** Boston n:4384 (Saratoga Street r:4385, a street, meeting the ramp r:4387 at a point) has 14 of seed 1's 80
  respawns and 12 of seed 3's with the setting. Each is a **mutual-yield deadlock**:
  - the street head is refused `merge`, because it yields to the waiting ramp car (`merge.ts`, `waitingRamp`);
  - the ramp head is refused `let-in`, because it lets in the street head that has waited long (TASK-490, `intersection.ts`);
  - neither moves until the street head respawns after 174 to 176 s (picture `boston-n4384-merge-mutual-yield.png`).
  Boston n:518 (a seven-arm stop junction, 7 respawns) shows let-in courtesy passed around heads that each wait for a car
  standing on a conflicting movement in the box.
- **Cities with the setting on** (day-run, seeds 1 / 2 / 3):

  | City | Completed | Mean delay (s) | Respawns | Gridlocked | Drains |
  | --- | --- | --- | --- | --- | --- |
  | Munich | 2,566 / 2,533 / 2,547 | 101.3 / 78.0 / 89.8 | 2 / 4 / 4 | 0 / 0 / 0 | yes / yes / yes |
  | London City | 1,938 / 1,941 / 1,906 | 124.9 / 644.4 / 149.4 | 0 / 130 / 0 | 0 / 5 / 0 | yes / no / yes |
  | Boston | 4,342 / 4,298 / 4,297 | 516.1 / 398.8 / 443.4 | 91 / 56 / 90 | 0 / 0 / 1 | yes / yes / no |

  Traced, London City seed 2 and Boston seed 3 jam at the same places as main's jammed seeds: London City groups 3 and 10 (see
  TASK-378) and Boston n:4384 and n:518. Main's own London City jam is seed 3. The setting moves which seed jams but makes no
  new jam place.
- **Next steps:** P3 (the merge and let-in rule) and P4 (the waiting-head setting on by default, an owner decision because the
  owner set it off).

## TASK-378: London City mean road delay

**Verdict: throughput only, except seed 3's jam, which is a deadlock the geometry makes (447 B's class).**

- TASK-378's own rule (no queue reserve at ordinary unmarked crossings) was superseded by TASK-381 V2, merged 2026-11-28. Mean
  delay is now 124.0 / 192.3 s in seeds 1 and 2 (378 started at 385.7 s).
- **Seed 3: 784.5 s and 120 respawns.** The jam, traced with `day-jam.ts`:
  - It is centred on junction groups 3 (n:281, n:1143) and 10 (n:810, n:1106), joined by the 5 m links r:2312 and r:2313.
  - Respawns: n:281 25 and n:810 14, both `signal`; n:282 12 `exit-full`; n:1143 9.
  - A car admitted onto a 5 m link by one group's green must wait there for the other group's. It stands between two junctions
    with its tail in the first. The heads around both groups wait on each other, with four minutes of closed rings.
  - Picture: `lcy-seed3-groups-3-10-jam.png`.
  - The same place jams seed 2 with the waiting-head setting (130 respawns, 5 gridlocked).
- **Merge state.** `task/378-lcy-delay` (`8920c953`, 727 commits behind) conflicts with main in `src/network/keep-clear.ts`
  (4 hunks), `src/sim/intersection.ts` (2) and three test pins. Close it: superseded by 381.
- **Next step:** P2 below.

## TASK-379: Boston Logan landside gridlocks

**Verdict: the 54 gridlocks are gone (0 in seeds 1 to 3). They have become 47 to 80 respawns a morning, in four clusters, two
of them defects.**

TASK-381 V2 took the crossing reserve that 40 of 379's 54 came from. Seed 1's 80 respawns by place and reason (`day-jam.ts`):

| Cluster | Respawns | Class |
| --- | ---: | --- |
| Merge and let-in mutual yield, n:4384 | 14 | defect (rule): `merge.ts` × TASK-490's let-in, P3 |
| Signals at short links, mainly group 17 (n:1947, n:1948 with the 5 m r:2531 and r:1949) and n:830 (5.2 m r:831) | about 10 | defect (geometry): 447 B's class, P2 |
| Signal heads standing past their line (r:2311, r:3331, r:1074) | 4 | defect (rule): P1 |
| `exit-full` and `box` spillback (n:1028, n:3703, n:579, n:2314, n:2516, n:2289, n:3507 and others) | 30 | saturation; Boston at 0.15 runs at 410 to 534 s mean delay |
| Seven-arm stop junction n:518 (`movement`, let-in passed around) | 7 | rule interaction, P3 |
| `no-request` heads (n:2749, n:1897, n:1814 and others) and cars on movements | 14 | not traced |
| Closed rings | three minutes | 379's Shelby Street loop (n:457, n:460, n:616) and its service-aisle loop (r:2751, r:3565); no gridlock |

`task/379-boston-gridlocks` (`7be89357`, diagnosis only) merges cleanly (`git merge-tree`). It carries only its task file and
nothing to land. Close it.

## Boston leftovers (from the 379 and 447 diagnoses)

| Item | Now | Class and next step |
| --- | --- | --- |
| 3b n:541 | 478 pairs, 400 of them a car past the line itself | P1 |
| 3b n:485 | 68 pairs | not traced; re-count after P1 |
| 3a n:2309 (29), n:1865 (17) | lanes of one road side by side | P6 |
| 7c n:1848 | 13 pairs (20 at 447) | lanes crosswise at two nodes of group 37; re-count after P2 |
| 2 n:1814, n:1128 (short lane, leader past its end) | 0 (TASK-460) | gone |
| 8b r:3547, r:3372, r:3367 | 78, 73, 67 pairs | P7 (rule G's remainder) |
| 10 n:2841 (two levels) | 85 pairs | height profiles, not driving; not a sprint traffic item |
| Seaport garage and lot without a road to join (447 parking) | unchanged | data: the crop's network; not a traffic rule |
| Shelby Street ring (379) | three ring minutes, one respawn | throughput; watch after P1 and P3 |

## Parked only on delay

### TASK-348 rule 3 (one-way to two-way continuations)

**Would not merge, and there is nothing to merge.**
- `task/348-junction-lanes` (`3579f934`) is fully in main. Rule 3 landed as TASK-364's narrow V2: straight, unstepped
  uncontrolled seams with room for the full taper; group entries and stepped seams keep their layout.
- The parked remainder failed only on delay (+5.3% Munich full demand, from group 23's entry n:452 predicting less room).
  Under the sprint rule that is throughput, but the remainder has no geometric gain:
  - TASK-347 already draws those seams as strips;
  - at n:670 it would lay a taper inside a 16.9 m one-way road, shorter than the 24 m taper its speed needs (TASK-080 / RASt 06
    taper by speed).
- Close it.

### TASK-368 (inner roads without stub lane blocks)

**Would not merge.**
- **The reason is half sound.** No stub lanes was the goal. But the app has drawn no stub since TASK-371/375; the stubs lived
  only in the audit's measure, which the owner changed instead.
- **The parked V2 fails on geometry.** Through-alignment worst deviation goes from 1.8 to 10.5 m in Freiburg and from 4.1 to
  10.5 m in Munich, new sharp corners appear at Sindelfingen, and 22 unit tests fail (T38, T42).
- **The Freiburg gridlock was a defect, but not this rule's.** It came from a stop line shared by two actuated controls and a
  tram crossing at n:18 / n:39, fixed by TASK-362. What remained was throughput: +13 to +20 s with 0 gridlocks.
- **Merge state.** `task/368-inner-floor` (`60dcd7d3`, 768 behind) conflicts in `src/network/compile.ts`, `lanes.ts` and seven
  archives.
- Close it. Its traffic intent, that no car waits on a 5 m inner lane, is candidate I (P5).

### TASK-372 (UK turning-out yield, Highway Code H2)

**The reason is sound. It would merge under the sprint rule if a re-measure shows its gridlock is not its own.**
- **Reason.** Highway Code rule 170 and H2 (2022): give way to people crossing or waiting to cross a road into which or *from
  which* you are turning.
- **The old failure.** One gridlocked London City trip, plus a worst visit over the old 900 s limit. The worst visit is no
  longer a gate. The gridlock was not traced, and London City now jams in one seed of three at groups 3 and 10 without H2
  (TASK-378 above).
- **Merge state.** `ec1ebd5d` is already in main's history. TASK-373 (`8a6ef0d2`) then removed the UK part. Reverting that
  removal applies to `src/network/walk.ts`, but one hunk of `src/sim/walkers.ts` (around line 279) conflicts with TASK-470/480.
- **Next step:** after P2, revert 8a6ef0d2's UK part on a branch. Then run London City, York and Heathrow mornings, seeds 1 to 3,
  and trace any gridlock.

## 447 B and I, and the overlap recount

### The recount (pairs at first contact, seed 1)

| Cause | Boston | Freiburg | Heathrow | London City | Lübeck | Munich | Philadelphia | Sindelfingen | York | Zurich | all | after 3b / 3e | standing | deepest (m) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 3a lanes beside each other | 46 | 9 | 1 | 0 | 8 | 33 | 1 | 0 | 3 | 2 | 103 | 93 / 125 | 1 | 2.02 |
| 3b two roads alongside | 535 | 1 | 6 | 9 | 0 | 0 | 0 | 0 | 4 | 61 | 616 | 638 / 678 | 29 | 2.60 |
| 4 leaving a place or bay | 1 | 0 | 0 | 0 | 4 | 1 | 0 | 0 | 0 | 0 | 6 | - / 7 | 0 | 1.18 |
| 5 lane change | 3 | 0 | 0 | 1 | 0 | 4 | 1 | 0 | 0 | 0 | 9 | - / 13 | 0 | 2.52 |
| 7b crossing, no pair, one node | 10 | 0 | 6 | 53 | 53 | 2 | 6 | 0 | 1 | 12 | 143 | 167 / 287 | 1 | 3.08 |
| 7c crossing, no pair, two nodes | 14 | 1 | 3 | 1 | 1 | 3 | 2 | 0 | 0 | 3 | 28 | 31 / 54 | 3 | 2.74 |
| 8a parked car beside a lane | 0 | 0 | 0 | 2 | 0 | 1 | 6 | 0 | 0 | 0 | 9 | - / 2 | 0 | 0.88 |
| 8b manoeuvre past a parked car | 451 | 81 | 299 | 425 | 370 | 326 | 439 | 6 | 300 | 394 | 3,091 | - / 2,652 | 0 | 3.22 |
| 8c manoeuvre and a driving car | 12 | 0 | 13 | 8 | 7 | 43 | 2 | 0 | 4 | 33 | 122 | - / 143 | 0 | 3.72 |
| 10 two levels | 439 | 5 | 39 | 193 | 3 | 3 | 10 | 1 | 5 | 241 | 939 | - / 995 | 0 | 3.41 |
| completed | 4,337 | 1,529 | 1,354 | 1,938 | 2,506 | 2,563 | 4,651 | 444 | 1,806 | 4,219 | | | | |
| mean delay (s) | 497.4 | 60.7 | 123.5 | 124.0 | 130.8 | 106.3 | 159.3 | 16.8 | 86.7 | 153.8 | | | | |

Causes 1, 2, 3c, 6, 7a and 9 are 0 everywhere. "After 3b" is 447 A/C's branch; "after 3e" is the parking branch, measured on
the older base `07797932`.
- **8b** rose by 439, mostly London City (292 to 425), Philadelphia (390 to 439), Lübeck and Zurich. These are the cities whose
  lots TASK-432 rebuilt (+3,089 bays). Not traced per place.
- **8a** rose from 2 to 9: Philadelphia n:3026 has 5 pairs (0.27 m deep), a bay that TASK-432 put to the corner of a lot
  junction, inside the turning car's sweep (picture `philadelphia-n3026-lot-corner-bay.png`).

**Ranked, by pairs of two driving cars:**
1. **3b, 616 pairs.**
   - Boston n:541 has 478 of them: a car standing past the line, P1.
   - Zurich n:823 and n:43 have 56: two moving cars where two roads come alongside before the node. This is 447's original
     candidate B (zones that begin before the movement starts), `src/network/conflicts.ts`; small, after P1.
2. **7b, 143 pairs.** 94 of them (and 2 of 7c) on 447 B's short signal lanes (London City r:2562#0 at n:2558, 44; Lübeck r:2331#0 at
   n:1594, 44; Philadelphia r:1721#0 and r:1233#0, 6 7b and 2 7c). Their waiting place, 3 m into a 5 m lane, lies under the
   crossing movement (pictures `lcy-n2558-short-signal-lane.png`, `luebeck-n1594-short-signal-lane.png`). P2.
3. **3a, 103 pairs.** Lanes of one road side by side whose paths do not part (Munich n:650 30, Boston n:2309 29 and n:1865 17),
   left out of 447 C on purpose (`src/network/movements.ts`). P6. Picture `munich-n650-lanes-beside.png`.
4. **7c, 28 pairs.** Boston n:1848 13, at two nodes of one group. Re-count after P2.
5. **Parking:** 8b 3,091 (vans in 5.5 m bays and lot aisles, rule G's remainder, P7), 8c 122 (Munich n:775 27, cars entering a
   bay across a queue), 8a 9.
6. **10, 939 pairs:** height profiles under bridges, a measure of levels, not driving.

### 447 B: the short signal lanes

- **Of 447 A's 33 lanes left for B, three carry contacts:** London City r:2562#0, Lübeck r:2331#0 and Philadelphia
  r:1721#0 / r:1233#0. All are 5.0 m lanes whose line is at their end, with 94 7b and 2 7c pairs (96). The other 30 (Freiburg 10,
  Heathrow 5, York 6, Philadelphia's r:1841 at 2.6 m, Zurich r:5701#0) had none this morning.
- **The defect is wider than 447 A's list.** A census of lanes shorter than a car and its gap (6.5 m), not inner, from one
  signal controller into another, finds 57: Boston 7, Freiburg 19, Heathrow 3, London City 5, Philadelphia 10, York 8, Zurich 5.
  These are junction complexes split into two groups, or a group and a single node, by the 60 m span rule. They include
  London City's r:2312 and r:2313 (the seed-3 deadlock) and Boston's r:2531, r:1949 and r:831 (signal respawns).
- **What it needs.** A lane with no clear waiting place is not a waiting place: a car is admitted onto it only when it can
  also be admitted off it (green and room on the far side), as TASK-131 admits a car into a group. Reason:
  - RiLSA: where there is no storage between two signals they are coordinated so that no cleared vehicle stops between them;
  - StVO §11(1), Highway Code rule 174 and MUTCD 3B.16 (a stopped vehicle leaves the intersection clear).
- The other way, grouping these nodes at import (`src/importers/osm/split.ts`), rebuilds every archive. Not recommended in
  this batch.

### 447 I: hard braking on inner lanes

**Still a defect.** A car cleared through a junction group gets no grant for the next member's movement until its front is on
the inner lane, so it brakes for the 5 m lane's end. One-step drops over 3 m/s in 0.1 s (over 30 m/s²):

| City | Inner-lane entries | of them a drop over 3 m/s | of them stopping on the inner lane | stands over 10 s | drops on inner lanes / elsewhere |
| --- | ---: | ---: | ---: | ---: | --- |
| Munich | 8,731 | 4,421 (51%) | 1,648 | 15 (9 on r:248, a B56 loop road) | 4,714 / 2,381 |
| Freiburg | 9,939 | 4,818 (48%) | 1,031 | 5 | 5,513 / 4,313 |
| Boston | 5,761 | 3,004 (52%) | 1,656 | 15 | 3,175 / 9,900 |

No driver brakes at 3 g. A car cleared to the group's exit drives through: RiLSA's clearance times assume it, and TASK-131's
own rule is that a car is cleared through to its exit. The fix is 447's candidate I: in `src/sim/engine.ts`, `prepareTravel`, a
cleared car's member movements count as granted. That is P5. The drops elsewhere (Boston 5,323 at plain nodes, n:530 and n:1954;
Munich n:124 400) were not traced. They are P1's car that reaches its lane end and stops in one step, or the same look-ahead;
re-count after P1.

## TASK-130 and TASK-131 phase 3

**TASK-130 (break the Landsberger loop): done; close it.**
- TASK-154 landed TASK-131 phase 3 (`4ab4d71` is in main) and TASK-161 the group programs.
- On main Munich drains in seeds 1 to 3, with 0 gridlocked and 0 / 0 / 0 stalled heads. No closed ring forms in seed 1. The
  longest stand on the six loop roads (r:961, r:364, r:248, r:703, r:273, r:997) is 78 s on r:961, sampled each minute (the old
  gate was 15 minutes).
- `task/130-landsberger-loop` (`215afac`) is 2,183 commits behind and conflicts in `engine.ts`, `intersection.ts`,
  `lane-change.ts` and five tests.
- Its old gates become reported numbers:
  - step time "within 5% of main": now 3.5 to 4.3 s wall per simulated hour;
  - "no loop wait over 15 minutes": 78 s;
  - T53's walker cost: not re-run.

**TASK-131 phase 3: items 1 and 3 are on main; item 2 is not fully met.**
- On main: the box rule into a group (T66, T68) and routing over inner links.
- Item 2, inner links never hold a queue: Munich has 15 stands over `boxWaitS` (10 s) in the morning, 9 of them on r:248;
  Freiburg 5, Boston 15. Behind them sit the two open defects:
  - **I:** half of all inner entries brake hard for the inner lane's end;
  - **B:** 57 short links between two signal controllers are not inner links at all, so cars may wait on them.
- Its gates become reported:
  - "no car on an inner link longer than `boxWaitS` at 10:00": 0 at 10:00, 15 during the morning;
  - step time within 10%: reported above;
  - import and compile time: not re-run.

## Batch 4 packages, ranked

None touches the airside files (`src/sim/aircraft*`, `flight-operations*`, `ground-vehicles*`,
`src/importers/osm/airport.ts`, `src/network/airside*`). Every simulation package still needs sprint rule 5's airside
comparison, because Boston, Heathrow, London City and Zurich run the changed landside.

| Rank | Package | Covers | Files | Rebuilds archives | Test that fails without it |
| --- | --- | --- | --- | --- | --- |
| 1 | **P1 Recheck at the line**: a granted car whose way ahead fills, and which can still stop at its line at `bMps2`, gives back its grant and stops there | 433's remaining case; Boston n:541 (400 pairs); 932 cars past a signal line in Boston; 4 Boston respawns | `src/sim/engine.ts` (`commit`, `prepareTravel`) | no | new `tests/sim/T496-recheck-at-line.test.ts`: a car granted on a predicted exit that fills stands at its line, not at the lane's end (it stands at the end on main); tighten `tests/city/T471-overlaps.city.test.ts` (n:541) |
| 2 | **P2 No waiting on a link without room**: a lane shorter than a car and its gap between two controls is entered only when the car can also leave it | 447 B (96 pairs); London City's seed-3 deadlock (120 respawns); Boston group 17 and n:830 | `src/network/stops.ts` (a flag on such lanes), `src/network/types.ts`, `src/sim/intersection.ts` (admission) | no | new `tests/sim/T496-short-link.test.ts`: two signals 5 m apart, no car stands on the link and the pair drains (a car waits on the link on main) |
| 3 | **P3 Merge and let-in**: at a point merge a standing main-road head and the ramp take turns; a ramp car that lets a head in is not waited for | 434 M1; Boston n:4384 (14 respawns), n:518 | `src/sim/merge.ts` (`canEnter`, `waitingRamp`), `src/sim/intersection.ts` (let-in) | no | new `tests/sim/T496-merge-let-in.test.ts`: street and ramp at a point merge, neither waits for the other over 30 s (both wait until a respawn on main); capacity M1 main-road share above 0 |
| 4 | **P4 Waiting head keeps its claim, on by default** (owner decision) | 434 rings and priority approaches (R1 circulating 51 to 395 an hour; R3 starved to 378 a arm) | `src/sim/params.ts`, the pins that move | no | `tests/sim/priority-heads.test.ts` with the default (fails with it off) |
| 5 | **P5 Cleared through a group**: a cleared car's member movements count as granted | 447 I (about half of 24,431 inner entries brake over 3 m/s in a step); 131 item 2 | `src/sim/engine.ts` (`prepareTravel`), `src/sim/intersection.ts` | no | new `tests/sim/T496-group-through.test.ts`: a car cleared through a two-node group never decelerates more than `bMps2` on its inner lane |
| 6 | **P6 Lanes of one road part** | 3a (103 pairs: Munich n:650, Boston n:2309, n:1865) | `src/network/movements.ts` | no (compiled only; render pins move) | `tests/network/T447-body-conflicts.test.ts`, a case where two movements from neighbour lanes stay a body's width apart |
| 7 | **P7 Bays and manoeuvres** | 8b 3,091 (vans in 5.5 m bays, lot aisles); 8a Philadelphia n:3026 (432's corner bay) | `src/sim/manoeuvre.ts`; `src/network/strips.ts` or `src/importers/osm/places.ts` for the corner bay | yes, if a bay moves | `tests/sim` manoeuvre case: a van leaving a 5.5 m parallel bay clears the next bay |

**Parallel.**
- P1 (`engine.ts`), P2 (`network/stops.ts`, `types.ts`, `intersection.ts`), P6 (`network/movements.ts`) and P7 share no source
  file and can run at once.
- P3 and P5 share `intersection.ts` with P2, and P5 shares `engine.ts` with P1. Run them after P2 and P1 land, P3 then P5.
- P4 is a one-line default plus pins; run it alone, last. Its pins and every simulation package's pins move together
  (`tests/city/freiburg.city.test.ts`, `tests/traffic/bundled-airport-load.test.ts`).
- Pins and hashes conflict between any two simulation packages; the lead re-pins at merge.

**Close under the sprint rule:** TASK-433's stop-sign flow (throughput), TASK-378 (superseded by 381), TASK-379 (diagnosis,
superseded; clusters above), TASK-348 rule 3 (in main as 364 V2; the rest has no geometric gain), TASK-368 (fails the audit;
its intent is P5), TASK-130 (done by 154 and 161). **Re-measure after P2:** TASK-372's H2.

## Pictures

- `boston-n541-past-its-line.png`: 3b, the red car stands past its moved line, inside the blue car's lane.
- `lcy-n2558-short-signal-lane.png`, `luebeck-n1594-short-signal-lane.png`: 7b, the car waiting 3 m into a 5 m signal lane
  stands in the crossing movement (447 B).
- `lcy-seed3-groups-3-10-jam.png`: London City seed 3 at 08:10, the heads around groups 3 and 10 and the 5 m links r:2312,
  r:2313.
- `boston-n4384-merge-mutual-yield.png`: both heads stand, each yielding to the other.
- `munich-n650-lanes-beside.png`: 3a, neighbour lanes' paths that do not part.
- `philadelphia-n3026-lot-corner-bay.png`: 8a, a corner bay in the turning car's sweep.
