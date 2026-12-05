# TASK-447: car bodies that overlap, by cause

Read-only diagnosis (owner, 2026-12-01) on main `f6228282`: nothing under `src/` or `fixtures/` changed, no fix built. Mornings 07:00 to 10:00 at
0.15, seed 1, mode choice on, no buses, all driver options off; Heathrow 07:00 to 08:00. Completed trips and delays are TASK-444's and 445's.

## Measure

`bench/car-overlaps.ts` (`--city`, `--report`, `--shots`; the header has the usage), after every 0.1 s step.

- **Body:** a straight box, front bumper where the snapshot has it, rear one length back along the path driven (a car that has just appeared: back
  along its lane). In a lane change it is shifted across as drawn. In a lot, a bay or a manoeuvre it is the pose's box.
- **Contact** ("pair"): two boxes overlap with each 0.1 m smaller a side, until 5 s without. Depth is the least shift that clears the full boxes.
- **In:** cars, vans, trucks, parked cars against the others. **Out:** parked against parked (bays that overlap: London City 37 pairs of bays, Munich
  19, York 15, Lübeck 6, Freiburg 4), walkers, trains, aircraft, ground vehicles. Buses are off in these runs.
- **Levels:** bodies whose road surfaces are 4.5 m (`levelClearanceM`) or more apart are left out. Nearer decks on different `layer`s without a
  common node are cause 10, not driving: the height profiles are lower than the layers where the roads cross.
- **Groups:** a junction group's inner lanes and movements are like any other; "one node" and "two nodes" below are network nodes.
- **Cause:** what the two bodies stand on where they first meet (`classify`), or earlier reasons (parked, manoeuvre, just appeared, lane change).

Checked by eye on about 100 pictures. They found one error of mine, fixed before the numbers here: `parkedCars.occupied` is a bit mask. The row
"front on a movement" is TASK-445's measure: Freiburg 19 (445: 19), Munich 34 (32), London City 49 (45), Boston 541 (524).

## Causes

| Cause | Boston | Freiburg | Heathrow 1 h | London City | Lübeck | Munich | Philadelphia | Sindelfingen | York | Zurich | all | pair-steps | standing | deepest (m) | over 1 m |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 fork mouth | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 1 | 2 | 0 | 0.56 | 0 |
| 2 short lane, the leader is past its end | 4 | 0 | 1 | 2 | 2 | 0 | 0 | 0 | 1 | 0 | 10 | 1,903 | 4 | 1.36 | 1 |
| 3a lanes of one road side by side | 31 | 8 | 2 | 0 | 8 | 26 | 4 | 0 | 3 | 1 | 83 | 509 | 0 | 3.45 | 11 |
| 3b lanes of two roads alongside at a node | 683 | 0 | 12 | 8 | 0 | 1 | 0 | 0 | 1 | 74 | 779 | 13,260 | 32 | 2.65 | 562 |
| 4 leaving a place, lot or bay | 0 | 0 | 0 | 2 | 8 | 0 | 0 | 0 | 0 | 0 | 10 | 136 | 0 | 2.51 | 9 |
| 5 lane change | 4 | 0 | 2 | 0 | 0 | 5 | 7 | 0 | 0 | 1 | 19 | 95 | 0 | 2.09 | 10 |
| 6 behind on one path, leader seen | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 1 | 156 | 1 | 1.93 | 1 |
| 7a crossing, conflict pair | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 1 | 0 | 0.42 | 0 |
| 7b crossing, no pair, one node | 86 | 10 | 14 | 44 | 64 | 7 | 7 | 0 | 16 | 33 | 281 | 2,670 | 1 | 3.34 | 157 |
| 7c crossing, no pair, two nodes | 20 | 4 | 4 | 3 | 1 | 3 | 11 | 0 | 1 | 3 | 50 | 1,499 | 3 | 3.32 | 36 |
| 8a a parked car reaches into a lane | 2 | 596 | 185 | 545 | 316 | 307 | 0 | 0 | 125 | 665 | 2,741 | 22,659 | 7 | 2.63 | 815 |
| 8b manoeuvre through a parked car | 1,027 | 216 | 414 | 535 | 719 | 657 | 794 | 7 | 648 | 1,433 | 6,450 | 70,118 | 0 | 3.33 | 4,159 |
| 8c manoeuvre and a driving car, or two | 10 | 0 | 11 | 2 | 9 | 42 | 3 | 0 | 6 | 28 | 111 | 1,261 | 0 | 3.26 | 57 |
| 9 gateway spawn (no respawn) | 0 | 3 | 1 | 0 | 0 | 0 | 1 | 0 | 1 | 0 | 6 | 37 | 0 | 1.80 | 5 |
| 10 two levels | 458 | 3 | 41 | 190 | 7 | 6 | 10 | 1 | 6 | 202 | 924 | 4,213 | 0 | 3.46 | 726 |
| front on a movement, two cars | 541 | 19 | 32 | 49 | 71 | 34 | 24 | 0 | 21 | 104 | | | | | |
| car-hours | 800 | 100 | 260 | 202 | 225 | 179 | 345 | 12 | 107 | 422 | | | | | |

Standing: neither car moves for a second or more. A pair-step is two car-steps. "Merge" (3c in the script) is 0. Kinds behind the rows: 7b
124 at the end of a lane under another movement, 110 two movements, 28 a movement and a lane just entered, 19 at a lane's start; 7c 43 lane on lane.
Almost all are passing contacts of 0.2 to 2 s. Standing ones: Boston n:541 (3b), Philadelphia n:807 and n:1230 (7b, 7c; 37 s and 71 s), 2 and 6.

Worst places (pairs): **2** Boston n:1814 3 and n:1128 1 (70 s), London City n:281 2 (28 s), Lübeck n:576 2, Heathrow n:1430 1, York n:625 1.
**3a** Munich n:650 24, Boston n:1865 18 and n:2309 13, Lübeck n:1588 5, Philadelphia n:800 4. **3b** Boston n:541 642, Zurich n:6188 61, Boston
n:1927 18, Zurich n:50 13, Boston n:1903 12. **4** Lübeck n:899 2, n:127 2, r:900 1, London City n:86 1, n:2153 1. **5** Munich n:27 3, Boston
n:975 2, Philadelphia n:996 2, n:403 2, Munich n:686 2. **7b** Lübeck n:1594 44, Boston n:2307 42, London City n:2558 20, Boston n:1988 19, London City n:48 11.
**7c** Boston n:1848 20, Philadelphia n:807 11, Freiburg n:1780 3, Zurich n:823 3, Munich n:1353 2. **8a** Zurich r:4150 517, London City n:86 267, Munich n:286
256, Freiburg n:219 198 and n:1862 173. **8b** Zurich r:7355 109, Boston r:3372 106, Munich r:112 94, London City r:3407 91, Boston r:3367 87. **8c** Munich n:775 22,
Zurich n:5168 14, Munich n:2109 13. **9** Freiburg n:1280 2, n:262, York n:3120, Philadelphia n:670, Heathrow n:5165. **10** London City n:1456 128, Boston n:2841 110.

## Against the run's baseline

`6576a966` with its own archives, the same script. Two cars on the road (causes 1 to 7 and 9), pairs, baseline / now: Munich 64 / 42, London City 96 / 60,
York 43 / 24, Freiburg 27 / 25. **Better.** The fork mouths are TASK-444's: 40 / 1 in these four, and following (6) 14 / 0. The other
causes are the same within a seed's noise. Parked cars (8a, 8b) are the same: 3,642 / 3,629. Boston's baseline was not run.

## Traced

![lane ends](lane-ends.png)

Boston n:541 (twice), Boston n:1903, Philadelphia n:807. ![crossings](crossings.png) London City n:2558, Lübeck n:1594, Freiburg n:1625, Boston n:1848.

- **3b, Boston n:541** (07:03:43). Car 137 on r:1912#1 asks and is refused (`approach`: 75 has the grant, a conflict pair), and stops rightly 2 m short of its
  line. The line is inside the other lane: r:1912#1 lies within 1.9 m of r:542#0 for its last 3.8 m and of the oncoming r:543#0 for 13.5 m. Every
  setback at n:541 is the cap, 10.0 m (`SETBACK_CAP_M`, `junctions.ts:39`, `:846`; architecture 5.1 says the blocks overlap beyond it). The zones
  cannot cover it: they begin at the movement's start (`conflicts.ts:65`; both here are [0, 18.8]).
- **7c, Philadelphia n:807/n:1230** (07:58:23). The same: the inner lanes r:1721#0 and r:1233#0, cut at 10.0 m, share their last 4 and 5 m, with cars standing on both 37 s.
- **7b, London City n:2558** (07:42:16). 466 stands granted at the end of r:2562#0 (5 m) and 581 drives r:2559#1>r:2563#1 through it. Those movements end in
  different lanes and their lines cross before r:2562's end, so they are no pair (`conflicts.ts:89`); neither step sees a leader, a zone or a refusal.
- **7b, Lübeck n:1594** (07:19:10). 535 waits at a red 2 m short of r:2331#0's end; the green movement r:1595#1>r:1597#1 sweeps over its front, 44 times.
  Again the setbacks (6.5, 8.3 m) leave the stop inside the other movement.

![beside](beside.png)

Munich n:650, Freiburg n:218, London City n:94, Munich n:52. **3a, Munich n:650** (07:02:20): r:651#1>r:660#1 and r:651#2>r:715#0, from neighbour
lanes, pass 1 m apart before they part; no pair, no contact rule (`conflicts.ts:89`), 24 times.

![leaders](leaders.png)

York n:625, London City n:281, Boston n:1128, Freiburg n:1280.

- **2, York n:625** (07:35:11). 488 comes at 12.7 m/s; 589's front is on the movement after r:3237 (0.6 m). A car looks at its own segment and the next
  lane, not past it (`engine.ts:930` to `:950`): leader none, gap infinite until 488 is on r:3237 itself, 1.36 m inside 589.
- **2, London City n:281, Boston n:1814/n:1128**: a car on a movement into a lane of 5.1 m; the one ahead stands just past that lane's end, its tail on it. It
  then stands overlapped 27 to 70 s. Not a lane shorter than a car: shorter than a car and its gap. York's last fork (1) is this too: `tailInMouth` looks
  only for a car still on the branch lane (`intersection.ts:745`).
- **9, Freiburg n:1280** (07:00:01), **York n:3120, London City n:2153** (4): a car appears on a lane whose last car has its front past the end and its
  tail still on it: `hasSpawnGap` looks at the movements out of the lane, not the next lane (`engine.ts:735`; York's and Freiburg's movements have no length). Rear gap -3.3 m in the next step.

![changes](changes.png)

Philadelphia n:996, Munich n:27, Lübeck n:899, Philadelphia n:162.

- **5**: a changing car is in its new lane at once and its body crosses for 2 s (`lane-change.ts:546`). 11 of the 19 are cars that appear beside it on the lane it still covers.
- **4, Lübeck n:899**: a car joining from a lot is an occupant only where it will join (`engine.ts:2404`, `parking.ts:1621`); its body comes from behind that, through the car that stands there.
- **6, Philadelphia r:163#2** is geometry: the lane's line turns back on itself at 18.0 m, so a 3.2 m gap along it is an overlap.

![parking](parking.png)

Munich (parallel bay), Munich (lot exit through a strip), Munich n:286, London City n:86.

- **8b** is the path: `manoeuvrePath` (`manoeuvre.ts:92`) knows no neighbours. On a straight lane with ideal bays (recomputed outside the run) the
  parallel path goes 1.35 m into the bay ahead (a van 1.75, two vans 2.26), the angled one 1.01, the perpendicular 0.65. 1.35 is also the median of the 3,347 parallel
  contacts. The rest are lots (perpendicular 0.54 to 0.93, angled 1.15) and lot drives across strips.
- **8a** is 121 bays. 54 on the inside of a bend (1,184 pairs): a straight body on a bent lane's edge, or a car that cuts the bend; 49 on mapped rings
  whose middle is too near the lane (1,116; `strips.ts:245`); 16 on another road's lane or movement (411; London City n:86).

![levels](levels.png)

Boston n:2841, London City n:1456, York (Skeldergate Bridge), Freiburg n:534: bridges and what is under them, cause 10.

**Side finding, hard braking.** A car cleared through a junction group has no grant for the next member's movement until its front is on the inner lane; that
step it brakes for the lane's end 5 m on. Munich 07:00 to 07:30: 754 of 1,180 entries to inner lanes lose more than 3 m/s in one 0.1 s step (9.7 to 0 m/s at n:650),
and stand with the tail in the junction; another 300 such stops on other lanes (not traced). Seen in every group trace.

## Candidates (none built)

| | Covers | Smallest right fix | Files | Contract | Risk |
| --- | --- | --- | --- | --- | --- |
| A | 3b, 7c, half of 7b: about 965 pairs, 36 of 41 standing | A stop line (`CLane.stopM`, exists) goes back to where a standing body is clear of every other lane and movement at the node; cuts and cap stay | `compile.ts` (stops), `conflicts.ts` | 5.1 | Queue storage (TASK-061 lost Munich a quarter by deeper cuts; here 4 to 14 m on few lanes). Inner lanes of 5 m have no room: need B |
| B | Moving cars at the same places | Conflict zones may begin before the movement's start and end past its end | `conflicts.ts`, `intersection.ts` | 5.3 | All pins; delay at acute merges |
| C | 7b two movements, 3a: 200 pairs | A pair also where swept bodies meet, not only centre lines. Adds 4% (Boston) to 19% (Freiburg) of pairs | `conflicts.ts`, signals read it (`signal-program.ts`) | 5.3 | Changes derived phases; lanes side by side would exclude each other: there the paths (`movements.ts`) should part instead |
| D | 2, 1, 9 and 4's spawn: 18 pairs, 4 standing | Follow the way ahead until a body and a gap are covered, not one lane; the same in `hasSpawnGap` and `tailInMouth` | `engine.ts`, `intersection.ts` | clarify 8.3 | Hashes; little traffic |
| E | 5: 11 of 19 (the spawns) | A changing car still holds its old lane for a car that appears there (followers: later) | `engine.ts`, `lane-change.ts` | 8 | Low |
| F | 4, lot joins: 2 traced of 9 | The joining car holds the stretch its body sweeps | `parking.ts`, `engine.ts` | 8 | Lot throughput |
| G | 8b: 3,347 and most of the rest | Paths that clear a neighbour (parallel: farther forward and a reverse S; others: straight out, then turn) | `manoeuvre.ts` | no | Lane reach grows; hashes; vans in a 5.5 m bay never clear |
| H | 8a: all | No bay whose body reaches the driven strip of a lane at its level | `strips.ts` | parking capacity | 121 bays; three archives' strips |
| I | Hard braking | A cleared car's member movements count as granted | `engine.ts` | 8 | Traffic changes everywhere; its own gate |

D is the cleanest driver rule, A the largest number of cars inside each other. The fold (6) and cause 10's profiles are data or geometry.

## Uncertain

- One seed; Boston's count is n:541. Heathrow is one hour; Boston's and Zurich's baselines were not run.
- 8c (111 pairs: a lot arrival on or across a street), 2 Heathrow n:1430, most 7b places and the 300 stops on other lanes were not traced.
- A, C and H are sized by the contacts and by static geometry (`--shots`, scratch scripts), not by trying them. C: pairs of movements whose 1.6 m
  bodies meet but do not conflict: 94 (Sindelfingen) to 522 (Heathrow) a city, half of them in groups.
- Cause 10 takes any two layers without a common node as not touching; in 3D a car there can pass through a low deck.
