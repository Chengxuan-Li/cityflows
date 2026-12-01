# TASK-471 — A stop line where a standing car is clear (TASK-447's candidate A)

Status: draft for the owner, 2026-12-01. The owner accepted that A comes first, as its own contract; nothing is built.

## Finding

From the code at `68405c0b`; sizes from TASK-447's run files (seed 1, `f6228282`) and a static scratch probe, neither a trial of the rule.

1. **Where a car waits.** `populateStops` (`src/network/stops.ts:22` to `:32`, called at `compile.ts:717`) sets `stopM` to the lane's end, or behind
   the crossing at a served signal. It looks at no other lane. An ungranted car stands `minGapM` (2 m) short of it (`engine.ts:1041`, `:1623`).
2. **Why the end is inside another lane.** A road end's setback is capped at 10 m (`junctions.ts:39`, `:846`); at an acute approach the lane blocks
   overlap beyond it (architecture 5.1). Boston n:541 has six ends, all 10.0 m.
3. **Why no zone helps.** A conflict zone starts at the movement's start or later (`conflicts.ts:49`, `:71`) and only pairs whose centre lines
   cross, or that end in one lane, have one (`:89`, `:90`). What stands on the lane is outside every zone.
4. **What A reaches is less than 965.** TASK-447's 3b, 7b and 7c are 1,110 pairs. At their first contact:

   | What the bodies do | 3b | 7b | 7c | all | |
   | --- | --- | --- | --- | --- | --- |
   | one waits at its line, the lane has room | 178 | 0 | 0 | 178 | the stop line reaches these |
   | one stands past that place, within 1.5 m of the line | 296 | 23 | 1 | 320 | 11 cars make 283 of them, see 5 |
   | one stands in the queue behind the line | 119 | 38 | 1 | 158 | the head's place alone does not clear them |
   | one waits on a lane with no room for body and gap (5 m) | 5 | 59 | 15 | 79 | no room: Lübeck n:1594, Philadelphia n:1230 |
   | both move faster than 1 m/s | 177 | 150 | 33 | 360 | B or C |
   | other (on a movement, far back) | 4 | 11 | 0 | 15 | |

   So 178 pairs by the line, up to 498 with point 5, mostly in one jam (n:541 and its approaches, 642 of 779 in 3b). Of the 36 pairs that
   both stand, 32 are in the first two rows, 3 wait on short lanes, one is at a movement's start.
5. **A second place to change.** A granted car whose exit has filled gives its grant back only when its front would pass the lane's _end_
   (`engine.ts:1608` to `:1617`) and then stands where it is. At r:1912#1 and r:542#0 such cars stand 0.0 to 0.6 m short of the end while 9 to 45 cars
   drive through each of 11 of them. A line moved back 11 m alone would leave them there. Read from the code and the positions; not traced.
6. **Gaps are measured from the wrong end.** `intersection.ts:712` takes `stopM` as the lane's length for the gap to a higher stream, so a line moved back 11 m
   makes that car seem 11 m nearer. Architecture section 8 says both (the rest of the lane; and "over `stopM`"). Today only turn on red sees it.
7. **How many lanes** (probe: a car of 4.5 by 1.8 m at the waiting place against 1.8 m bands along the lanes and movements of other roads at the node, 0.1 m
   tolerance, same grade; the node's own lanes and movements, not its group's):

   | | Boston | Freiburg | Heathrow | London City | Lübeck | Munich | Philadelphia | Sindelfingen | York | Zurich | all |
   | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
   | Lanes that move | 13 | 3 | 26 | 5 | 0 | 1 | 4 | 7 | 1 | 11 | 71 |
   | Metres of storage | 59 | 6 | 253 | 21 | 0 | 2 | 8 | 34 | 2 | 20 | 405 |
   | Largest (m) | 10.9 | 4.3 | 32.2 | 6.7 | - | 2.0 | 2.9 | 19.2 | 2.1 | 5.7 | |
   | Touched, shorter than body and gap (inner) | 10 (4) | 38 (27) | 69 (36) | 19 (9) | 31 (14) | 12 (7) | 24 (15) | 13 (3) | 70 (38) | 30 (13) | 316 (166) |

   45 of the 71 are at capped nodes, 7 at signals, 11 move more than 10 m (8 at Heathrow). 7 more lanes have no clear place at all. Grid and town: none. A 12 m
   body moves about 405 lanes and 2,340 m. Measured with the front at the line instead of 2 m behind it, 3,572 lanes move, nearly all by 0.9 m.
   43 lanes meet another lane again farther back, moved or not (778 m more to keep a whole queue clear).

## Goal

A car that waits at a junction, and has room to, stands outside every other lane and movement there. Cuts, lanes, movements, conflict pairs and zones stay.

## Scope

In: `src/network/stops.ts` (the rule), `compile.ts` (its call), `types.ts` (a moved flag, additive); `src/sim/engine.ts` (the recheck of point 5),
`intersection.ts` (the gap of point 6); `src/render/marking-geometry.ts` and `road-paint.ts` only if the drawing test fails; `bench/car-overlaps.ts` (point
4's split as columns); `docs/architecture.md` 5.1, 8; tests below; pins. Out: `junctions.ts` (setbacks, cap), `lanes.ts`, `movements.ts`, `conflicts.ts`, signal programs,
importers and archives, `src/transit/`, parking, the airside lead's files (TASK-450), per-id curation.

**The rule.** For each lane with movements, not on an inner road: go back from today's `stopM` in 0.1 m steps until a car's body with its front at
`stopM - minGapM`, along the lane, is clear by point 7's measure of (a) the lanes and movements of other roads at the node or its group and (b) the spans of
crossings and tracks on its own lane that were clear today. Within the limits of decisions 2 and 3; else today's value and a place in the list.

## Phases

1. **Trace, no change.** Point 4's split in the bench; r:1912#1 and r:542#0 traced step by step; the probe written as a test helper.
   _Deliverable:_ the findings page. _Gate:_ the split sums to TASK-447's counts and point 5 is confirmed. If it is not, stop and report: without it A is worth 178 pairs.
2. **The gap and the recheck.** Point 6: the rest of the lane. Point 5: on a moved lane the grant is rechecked when the front would pass the
   waiting place (`stopM - minGapM`, where the body was found clear), and the car stands there. A car at speed is then stopped in one step, as at the lane's
   end today (candidate I). _Gate:_ no lane moves yet, so only turn on red can change a hash; each changed hash named.
3. **The rule.** _Deliverable:_ per city the lanes moved, metres and places lost, lanes left alone with the reason; pictures of n:541, Zurich n:50, London City
   n:94 and the largest of each city, before and after. _Gate:_ the tests below, the light tiers, the route audit zero, every kept place checked by eye.
4. **Judgement.** The table of the next section on ten cities; pins moved once, each named. _Gate:_ rules 1 to 4.

## How it is judged

Road behaviour is conceptual (owner, 2026-11-30): the question is whether a driver waits where its car is clear, not what the network gains. Delay, completed trips
and respawns are reported, with no bar. `bench/car-overlaps.ts`, ten cities, seed 1, 0.15, 07:00 to 10:00 (Heathrow to 08:00), and for Boston, Zurich and London
City four more with the first 300 trips shifted (TASK-460's noise: Boston's 3b is 556 to 932 on one commit).

1. On a moved lane, no contact in which a head that waits at its line is touched. This is the claim, counted by lane; a city's total is too noisy for it.
2. 3b, 7b and 7c per city before and after, with the split; every place that rises by more than the noise is traced. Expected: Boston falls, Freiburg, Lübeck,
   Munich, York hardly change.
3. Standing pairs (36) fall; none new.
4. The city tests stay strict: nothing lost, same seed same result, worst visit 1,800 s, 3 gridlocked trips.
5. Queue storage, reported per moved lane: places before and after, the share of the time the lane is full, and whether the junction behind is blocked longer.

## Queue storage

TASK-061 and TASK-065 lost Munich's morning 40%, then a quarter, when the cap was lifted: the cuts moved, r:961#0 fell from 41.5 to 4.8 m and movements grew to 50 to
115 m (architecture 5.1). Here no cut moves and no movement grows, and Munich has one lane that moves, by 2 m. What is lost is places behind the line: 405 m
in ten cities, about 60 cars, of them 253 m at Heathrow. Three ways:

- **Limit (recommended):** a lane gives up at most 14 m and keeps room for one car. 8 of the 71 stay as they are (7 at Heathrow, 1 at Sindelfingen); about 200 m are lost.
- **Per-node trade:** the lower-ranked road gives way, the other keeps its line. Loses half the storage, but leaves the higher stream's head in the lower one's way.
- **Capped places as they are:** loses n:541, which is the reason for the task.

## Tests that fail without it

- `tests/network/T471-stop-lines.test.ts`: "at a capped node of six arms every standing car is clear"; "the same city mirrored for left-hand traffic has the same
  stops"; "a lane without room keeps its stop and is listed"; "a stop does not put a body on a crossing or a track". Guards: "a right-angled node keeps its stops",
  "grid and town compile as before".
- `tests/sim/T471-stop-lines.test.ts`: "cars pass a waiting head without touching it"; "a car whose exit fills after its grant stands at the line"; "the gap to a
  car behind a moved line is measured to the zone"; "a green still lets a platoon over a moved line without a stop"; "an edit that moves a line keeps every car,
  also one past it, and a repeat has the same hash".
- `tests/render/T471-stop-lines.test.ts`: "stop and give-way lines are drawn where cars wait"; "no arrow or crossing lies under a moved line".
- `tests/city/T471-overlaps.city.test.ts`: "Boston n:541, the first hour: no waiting head is touched".

## Identical

A city in which no lane moves (grid, town, Lübeck by the probe) compiles to the same arrays and, after phase 2's named cases, has the same hashes. Every other
city's hash moves once a car waits at a moved line, so nearly every city pin moves, and with phase 2 possibly those of turn on red. Lane, movement, conflict and zone arrays, routes, archive bytes: unchanged in all.

## Risks

- **Jams.** n:541 is a jam; fewer cars through each other means less flow there and longer queues. Reported, not a reason to stop, short of rule 4.
- **Two roads that each wait for the other.** A higher stream far behind its line is still "approaching"; gaps and reservations grow with the distance from line
  to zone. A head then waits longer than today. The right-before-left tie can starve it; the 180 s rule takes it.
- **Signals.** 7 lanes. Clearance, minimum green and `DETECT_M` (40 m, `signals.ts:313`) count from `stopM`; a car must clear up to 14 m more in amber and all-red.
- **Crossings.** A zebra between the new line and the lane's end is passed by granted cars only, which still yield to walkers on it and may stand there for them. Level crossings take
  `min(stopM, span)` (`level-crossings.ts:455`); a line farther back must not leave a tail on tracks.
- **Left-hand traffic.** The measure has no side; London City, York and Heathrow are in the table (32 of the 71 lanes).
- **Live edits.** A road drawn beside another moves lines on roads the patch does not call changed (`patch.ts:72` compares polylines and nodes, not `stopM`). Cars
  past a new line keep their place; grants, buses in a bay (`bus.ts:795`) and plan stops past `stopM` (`network/transit.ts:215` turns the line off) must be looked at.
- **Lanes of one road** then end at different places (r:1912: 1.8 and 10.9 m): a car that stands past its neighbour's line cannot land there
  (`lane-change.ts:470`), and a painted stop line runs oblique. n:541 paints none.
- **Connectors and bays** past a moved line: none by the probe; 40 and 38 with a 12 m body.
- **Hard braking (I)** near the line is the same; a moved line only moves the place.
- **Wrong geometry.** Lanes inside each other may be a map or import fault (n:1927: lanes 2.0 m apart). The rule hides it; the list in phase 3 says where.

## Owner decisions

| Question | Recommended | Reason |
| --- | --- | --- |
| 1. Design body | Car, 4.5 by 1.8 m, front at the waiting place | A 12 m body moves 405 lanes, the front at the line 3,572 (nearly all by 0.9 m); a longer body that overlaps is counted |
| 2. How far back | 14 m, one car left on the lane | Covers n:541 (10.9 m); drops 8 lanes of 17 to 32 m, not looked at yet (phase 3 does) |
| 3. Lanes with no clear place, and 5 m lanes | Left as they are, listed | 316 lanes; the line would be on the road before, which is another rule |
| 4. The recheck at the line (point 5) | Yes, moved lanes only | Without it A does not clear the 320 pairs; on all lanes it changes every signal |
| 5. The queue behind the head | Not here | 158 pairs; 778 m of storage; keep clear (TASK-169) is the tool, a task of its own |
| 6. Lanes of one road | Each its own line | The farthest for all would cost r:1912#0 another 9 m; paint is tested |
| 7. Which roads | Every one the rule reaches, no rank, no signal exception | A rank trade leaves one of the two inside the other |
| 8. Default and switch | On, no setting | It is where the line is, not a driver's choice; one branch, reverted whole if you refuse it |
| 9. Delay | Reported only; stop for the owner if rule 4 fails | Owner, 2026-11-30 |
| 10. Order | Before B, C and a new pin round; after the standing PRs | All hashes move; one round |

## Out of scope, and where it would go

- **B** zones that begin before the movement and end past it: `conflicts.ts`, `intersection.ts`, architecture 5.3; the next contract, for the 360 pairs of moving cars.
- **C** a pair where swept bodies meet: `conflicts.ts`, `movements.ts`, derived phases; after B, with a decision on lanes side by side.
- **F** a car joining from a lot holds the stretch its body sweeps: `parking.ts`, `engine.ts`; a parking task.
- **G** manoeuvre paths that clear a neighbour: `manoeuvre.ts`; its own parking contract, the largest count.
- **H** no bay whose body reaches a driven strip: `strips.ts` and three archives; with G.
- **I** a cleared car's member movements count as granted (hard braking): `engine.ts`; its own gate, before or with B.

Parallel with: nothing that moves car hashes.
