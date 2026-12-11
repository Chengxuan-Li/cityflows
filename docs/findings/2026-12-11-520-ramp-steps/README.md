# TASK-520: ramp steps where walk links meet TASK-518's raised surfaces

Branch `task/520-ramp-steps`, from `task/519-bank-paths` 54ef1285 (PR 132, since merged; main 8c2cc981 differs
from it only by a plan entry). Render only.

TASK-518 lifts the approaches of bridges over lowered water, and the sidewalks, crossings and junction
outlines on them rise with the road. Walk links at grade that join those surfaces stayed on the ground, so
they met them with a height step. Now a walk link at grade carries the height in: it climbs at 6% from the
ground to the surface, steeper (up to 1:12) where a pin is too near for 6%, and where even 1:12 cannot reach,
it meets the surface short and the shortfall is reported. Decks and ramps are as TASK-518 left them.

Result:

- **Drawn steps at TASK-518 surfaces: 19 → 8 nodes** (Freiburg 3 → 1, York 9 → 5, Lübeck 5 → 2, Zurich 2 → 0).
  Three of the eight remaining are smaller (York 6299 0.70 → 0.11 m, 7325 1.69 → 0.86 m, Freiburg 4596
  0.19 → 0.12 m), two are shorter but stairs hold them (York 4800, Lübeck 6702), and three are outside the
  rule (two TASK-518 surfaces against each other at York 4772; a layer-1 footway at York 6057; stairs landing
  on the sidewalk at Lübeck 6000). Each is listed below.
- **Walkers now stand on 518's lifted sidewalks and crossings.** Main drew them on the lifted road, but walkers
  on layer 0 stood on the ground beneath: walker samples off the drawn surface on lifted or carried links
  fall to 0 in every place (Freiburg 55, York 213, Lübeck 222, Heathrow 109, Zurich 76 on main).
- **No 518 or 519 count changes.** Clearance and bank-path reports hash the same as on 519 in all six bridge
  places; bank dips, footbridge piers, canopies, railings and walls are unchanged; no carried sample rises
  under a deck.
- **Walls and railings.** A carried link raised over the ground stands on a retaining wall (519's cut-wall
  look: the deck colour, 0.25 m pieces). Where the drop reaches 1 m, TASK-262's railing runs along the wall
  both ways down to a 0.5 m drop, one continuous rail with a post at each end (review fix): walls
  58 / 93 / 71 / 14 / 11 m, railings 19 m in 3 runs / 25 m in 8 runs / 0 / 0 / 0 (Freiburg, York, Lübeck,
  Heathrow, Zurich).

## Diagnosis (main 1698a5a9 and task/519-bank-paths 54ef1285: identical)

Probe: every walk node of every place with bridges (Freiburg, York, Lübeck, Heathrow, Zurich, London City)
and four others (Munich, Sindelfingen, Boston Logan, Philadelphia); at each node, the drawn height of every
link that meets it (all kinds except access, crossing and living street, which are not drawn); a node with
a spread over 2 cm (the DIN 18040 threshold for a step-free kerb, as 519's step check) has a step. Its cause
is "518 lift" when one of the links lies on, or ends on, a surface TASK-518 lifted.

All drawn steps per place, main = 519: Freiburg 4, York 10, Lübeck 5, Heathrow 1, Zurich 2, London City 1,
Munich 0, Sindelfingen 1, Boston 0, Philadelphia 6. The 19 with a 518 cause:

| Place | Node | Links meeting | Heights (m, over ground) | Step (m) | Cause |
|---|---|---|---|---|---|
| Freiburg | 4593 | footway wl:11022 / sidewalk of r:1028 | 0 / 0.27 | 0.265 | footway at grade joins a lifted sidewalk |
| Freiburg | 4596 | footway wl:11057 / sidewalk of r:1029 | 0 / 0.19 | 0.185 | same |
| Freiburg | 5831 | footway wl:4055 / sidewalk of r:269 | 0 / 1.12 | 1.12 | same |
| York | 4772 | sidewalk of r:1249 / sidewalk of r:125 | 0.05 / 0 | 0.053 | 518 ramp foot: lifted and ground sidewalks |
| York | 4800 | footway wl:7169 / sidewalk of r:1262 | 0 / 3.69 | 3.69 | footway at grade joins a lifted sidewalk |
| York | 5993 | corner of n:209 / sidewalk of r:210 | 0 / 0.52 | 0.521 | corner at grade joins a lifted sidewalk |
| York | 6008 | corner of n:209 / sidewalk of r:2141 | 0 / 0.10 | 0.097 | same |
| York | 6057 | layer-1 footway wl:11354 / sidewalk of r:225 | 5.0 / 2.91 | 2.09 | 518 lowered r:225; the footway keeps layer 1 |
| York | 6299 | corner of n:2479 / sidewalk of r:2481 | 0 / 0.70 | 0.698 | corner at grade joins a lifted sidewalk |
| York | 6546 | seam of n:86 / sidewalk of r:2875 | 0 / 0.03 | 0.034 | seam at grade joins a lifted sidewalk |
| York | 7321 | footway wl:4887 / sidewalk of r:3505 | 0 / 1.38 | 1.38 | footway at grade joins a lifted sidewalk |
| York | 7325 | footway wl:4885 / sidewalk of r:3508 | 0 / 1.69 | 1.69 | same |
| Lübeck | 4707 | footway wl:4611 / sidewalk of r:1012 | 0 / 0.30 | 0.295 | same (one of 519's four) |
| Lübeck | 6000 | steps wl:7820 / sidewalk of r:1630 | 0 / 1.49 | 1.49 | stairs at grade land on a lifted sidewalk |
| Lübeck | 6344 | footway wl:4631 / sidewalk of r:2016 | 0 / 0.43 | 0.427 | footway at grade joins a lifted sidewalk (519) |
| Lübeck | 6702 | footway wl:7880 / sidewalk of r:229 | 0 / 2.89 | 2.89 | same (519) |
| Lübeck | 7966 | footway wl:4633 / sidewalk of r:650 | 0 / 0.51 | 0.514 | same (519) |
| Zurich | 8669 | footway wl:19616 / sidewalk of r:4156 | 0 / 0.15 | 0.145 | same (519's Zurich node) |
| Zurich | 9603 | corner of n:613 / sidewalk of r:5021 | 0 / 0.30 | 0.304 | corner at grade joins a lifted sidewalk |

Heathrow has no drawn 518 step; its six (6473, 6475, 8607, 8612, 8615, 8618) and York's crossings at n:209 and
n:2479 are on crossings, which are not drawn: walkers on them stood on the ground (fixed below). The other
drawn steps (Freiburg 5817, York 4691, Heathrow 15123, London City 4025, Sindelfingen 1, Philadelphia 6) are
TASK-175/111 grade-profile mismatches between layered links, with no 518 or 519 surface involved; they are
unchanged and out of this task's scope.

Heights in the probe are of the walk paving (0.14 m) above the ground; the table gives them less the paving.

## The rule (`profileRampJoins` in `src/render3d/heights.ts`)

1. **Carriers.** A walk link drawn at grade (layer 0, both ends at level 0): footways, paths, cycleways,
   pedestrian ways, and corners and seams of junctions at grade. Not sidewalks (they ride their road), not
   steps, crossings, access links, living streets or footbridges.
2. **What it meets.** At its walk nodes, the highest raised non-carrier link there (a lifted sidewalk, a corner
   on a raised junction, a crossing over a lifted road, a profiled footbridge end); at a node or a sample
   (every 1 m) lying on a raised road or junction at grade (a footway mapped onto the carriageway, as OSM joins
   a crossing's approach to the road's centre line), that surface's height.
3. **Pins keep their height:** a dead end, stairs, a mapped entrance, a junction with a sidewalk, corner or
   crossing at grade, any other junction with links that are not carriers, a road at grade, and a deck over
   the paving (a raised road's surface over it, or a footbridge within its width; a sample whose paving
   reaches under a deck is pinned unless it lies on a raised surface).
4. **Up to 6% down.** From each raised surface, the height falls at 6% (DIN 18040-1, 4.3.8: the longest permitted
   grade of a ramp; the same 6% TASK-518 and 519 use) along carriers, to the ground or a pin.
5. **Up to 1:12 near a pin.** From each pin, the height may rise at no more than 1:12 (ADA 2010 405.2; UK
   Inclusive Mobility 2021 and BS 8300-1 allow 1:12 over short ramps): a pin too near for 6% steepens the ramp,
   up to that. A raised surface keeps its height: where 1:12 cannot reach it, the carrier ends short there,
   with a step, and the join is reported (`rampJoins`: link, surface, node, height, reached, `cappedBy`).
6. **Rounded.** Each carried profile is the mean over ±5 m (518's crest rounding), never below the ramp nor
   above the 1:12 cap; ends and anchored samples keep their heights.
7. **Render only.** The profile goes into `cityHeights(...).walks` (by walk link), which the walk mesh reads;
   `laneHeightAt`, walk costs, archives and traffic are unchanged.
8. **Walkers** on layer 0 read `rampWalkAt`: a carried link's profile, and a sidewalk or crossing of a road
   518 lifted (main left them on the ground there). The lookups take the nearest link within reach, and a
   crossing reads the carriageway it spans under the walker. Footbridges and canopies (TASK-262, 275) keep
   reading `bridgeWalkAt`, which no longer counts carried links.
9. **Side treatment.** A carried link raised more than 2 cm over the ground stands on a retaining wall down to
   it, in 519's cut-wall look, unless other paving lies beside it at its height. The wall's pieces are chained
   into runs; where a run's drop reaches 1 m, a railing as TASK-262 draws on footbridges runs along it both
   ways down to a 0.5 m drop, as one rail with a post at each end and posts between at most 1.5 m apart,
   however short the run (never a lone post). No published 0.5 m threshold was found; the nearest is the
   600 mm level difference at which the Scottish Building Standards Technical Handbook (2022, 4.4) asks for a
   pedestrian protective barrier (UK Approved Document K uses 600 mm too), so 0.5 m errs on the safe side.

## Counts (drawn steps over 2 cm, all causes)

| Place | main | 519 | branch | 518-class main → branch |
|---|---|---|---|---|
| Freiburg | 4 | 4 | 2 | 3 → 1 |
| York | 10 | 10 | 6 | 9 → 5 |
| Lübeck | 5 | 5 | 2 | 5 → 2 |
| Heathrow | 1 | 1 | 1 | 0 → 0 |
| Zurich | 2 | 2 | 0 | 2 → 0 |
| London City | 1 | 1 | 1 | 0 → 0 |
| Munich | 0 | 0 | 0 | 0 → 0 |
| Sindelfingen | 1 | 1 | 1 | 0 → 0 |
| Boston Logan | 0 | 0 | 0 | 0 → 0 |
| Philadelphia | 6 | 6 | 6 | 0 → 0 |

The eight remaining 518-class steps:

| Place | Node | Step main → branch (m) | Why it remains |
|---|---|---|---|
| Freiburg | 4596 | 0.19 → 0.12 | wl:11057 lies on r:1029 and on junction n:1027's outline, which 518 left at grade 0.8 m away: 518's ramp ends against its own junction, so the footway is pinned between them |
| York | 4772 | 0.05 → 0.05 | two sidewalks, lifted r:1249 against r:125 at grade: 518's ramp foot, no walk link at grade involved |
| York | 4800 | 3.69 → 3.39 | stairs wl:7165 land 3.6 m from the 3.69 m sidewalk; 1:12 reaches 0.30 m |
| York | 6057 | 2.09 → 2.09 | footway wl:11354 is mapped on layer 1 next to r:225, which 518 lowered; not a link at grade |
| York | 6299 | 0.70 → 0.11 | corner of n:2479 between two sidewalks, pinned by a road at grade 6.5 m away; 1:12 reaches 0.59 of 0.70 m |
| York | 7325 | 1.69 → 0.86 | wl:4885 meets r:3505 and r:3508, whose surfaces 518 left 0.7 m apart within 1 m; it lies on the lower |
| Lübeck | 6000 | 1.49 → 1.49 | stairs wl:7820 land on the lifted sidewalk; stairs keep their height |
| Lübeck | 6702 | 2.89 → 2.58 | stairs wl:7884 land 3.8 m from the 2.89 m sidewalk; 1:12 reaches 0.32 m |

Fixed: Freiburg 4593, 5831; York 5993, 6008, 6546, 7321; Lübeck 4707, 6344, 7966; Zurich 8669, 9603.

Short joins reported (`rampJoins` with `cappedBy`): Freiburg 2 (wl:11057, road), York 4 (wl:4885 surface,
wl:7169 stairs, corner of n:2479 road), Lübeck 1 (wl:7880, stairs), Heathrow 1 (wl:28895/2 on r:5065, held
0.4 m under its surface by the flyover r:2110 beside it), Zurich 0.

Links carried: Freiburg 6, York 14, Lübeck 12, Heathrow 8 (all under 0.08 m but wl:28895/2), Zurich 4,
London City 0.

## Gates

- **518 and 519 counts.** `clearance` and `bankPaths` hash the same on 519 and the branch in all six bridge
  places (clearance also the same as main); bank dips, piers, canopies, light canopies, footbridge railings and
  cut walls unchanged; new counts only (`rampLinks`, `rampWallM`, `rampRailM`).
- **Headroom.** No carried sample between a link's ends lies strictly under a deck (a raised road's surface or
  a footbridge's width) above the ground: 0 in every place.
- **Walkers.** Samples every 1 m on carried links and on sidewalks and crossings of lifted roads, walker
  height against the drawn surface: off by more than 2 cm main → branch Freiburg 55 → 0, York 213 → 0,
  Lübeck 222 → 0, Heathrow 109 → 0, Zurich 76 → 0.
- **`cityHeights` time** (ms, first call / median of six warm calls, separate processes, 519 → branch):
Freiburg 70 / 42 → 86 / 50, York 80 / 50 → 96 / 63, Lübeck 115 / 80 → 134 / 100, Heathrow 170 / 124 →
  228 / 162, Zurich 112 / 70 → 134 / 82, London City 64 / 36 → 74 / 41: at most +58 ms (Heathrow, first call),
  within +0.1 s.
- **Tests.** `tests/render/T520-ramp-joins.test.ts`, one test per rule, each failing with its rule off
  (checked by switching each off in the source): the carry (all four fail), 1:12 near a pin (test 2), a node
  on a raised carriageway (test 3), the deck pin (test 4); the railing's run down to a 0.5 m drop (test 1: 19 m of railing with it off, over 40 m with it). Freiburg's walk hash re-pinned (6 carried links,
  58 m of wall, 19 m of railing); no other pin moved.

## Pictures

Low views (pitch 12°, zoom 31), main 1698a5a9 left, branch right, the same camera:

Remaining steps (one per place with a 518 step left on the branch):

- `freiburg-4596.jpg`: wl:11057 climbs onto r:1029's sidewalk but stops 0.12 m short, held by junction n:1027
  at grade 0.8 m away.
- `york-4800.jpg`: wl:7169 under the footbridge rises only 0.30 m before the stairs wl:7165; the sidewalk is
  3.69 m up. Where the carried link's end stands 3.7 m over the ground for less than a metre, its wall is a
  narrow sliver and its railing a short rail with two posts (open question 7).
- `york-7325.jpg`, `york-6299.jpg`: shorter steps (0.86 m, 0.11 m).
- `luebeck-6702.jpg`: wl:7880 by the stairs wl:7884; `luebeck-6000.jpg`: stairs wl:7820 on the lifted sidewalk
  (unchanged, a pin).

Fixed:

- `freiburg-5831.jpg`: wl:4055 now climbs 1.12 m onto r:269's sidewalk at 6%, on a retaining wall, with a
  continuous railing on both sides from the 0.5 m drop up to the sidewalk.
- `york-5993.jpg`: the corner of n:209 meets r:210's sidewalk.
- `luebeck-4707.jpg`: wl:4611 climbs 0.30 m to r:1012's sidewalk, its wall visible beneath.
- `zurich-9603.jpg`, `zurich-8669.jpg`: the corner of n:613 and wl:19616 meet their sidewalks.

## Open questions

1. **Stairs at grade beside raised approaches** (York wl:7165 by wl:7169, Lübeck wl:7884 by wl:7880, Lübeck
   wl:7820 onto r:1630's sidewalk). OSM maps the stairs at grade; on the ground they likely climb to the raised
   approach. Treating a stair's top as the raised surface would need its direction and a rule for which end
   is up.
2. **York 6057:** a footway mapped on layer 1 beside r:225, which 518 lowered under its layer. Either the
   footway follows the road down, or 518 keeps footways on a lowered road's side; both are 518 questions.
3. **518 ramps against their own junctions** (Freiburg n:1027) and **neighbouring surfaces 0.7 m apart**
   (York r:3505 / r:3508): 518 leaves a junction or a parallel carriageway at grade right beside a lifted
   approach; the walk cannot meet both.
4. **Heathrow wl:28895/2** lies on r:5065 beside the flyover r:2110 and is held 0.4 m under the lifted road's
   surface by the deck pin; does a walk link on a carriageway at a flyover's edge go under it or along it?
5. **Grade-profile steps** (the "other" nodes: Freiburg 5817, York 4691, Heathrow 15123, London City 4025,
   Sindelfingen, Philadelphia 6) predate 518 and remain.
6. **Corners of raised junctions on layer 0** now give walkers the junction's height (`rampWalkAt`); none
   occurs in the six bridge places, so this is untested on a real place.
7. **Short wall runs.** (Review fix: railings now extend to a 0.5 m drop and are never a lone post.) Where a
   carried link stands high for under a metre, beside surfaces that suppress the rest of its wall (York 4800's
   end on the lifted carriageway, 3.7 m up), the wall is a narrow sliver and the railing a short two-post rail.
   A minimum wall run, or a wall that follows the raised surface's own edge there, is a styling call.
