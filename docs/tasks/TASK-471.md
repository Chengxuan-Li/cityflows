# TASK-471 — A stop line where a standing car is clear (TASK-447's candidate A)

Status: approved by the owner 2026-12-01 (second version, after an independent review): phase 1 only, then the owner decides. The owner accepted that A comes first, as its
own contract, and asked for a recount on today's code before anything is built. Nothing is built.

## Recount (main `6bc7c51e`, `docs/findings/2026-12-01-car-overlaps/recount.md`)

Ten cities, 0.15, seed 1, 07:00 to 10:00, Heathrow one hour; main now has TASK-460 (a car follows the way ahead) and 470.

| Pairs, TASK-447 / now | Boston | Freiburg | Heathrow | London City | Lübeck | Munich | Philadelphia | Sindelfingen | York | Zurich | all |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 3b two roads alongside | 683 / 843 | 0 / 1 | 12 / 14 | 8 / 4 | 0 / 0 | 1 / 0 | 0 / 0 | 0 / 0 | 1 / 0 | 74 / 70 | 779 / 932 |
| 7b crossing, no pair, one node | 86 / 69 | 10 / 11 | 14 / 20 | 44 / 47 | 64 / 76 | 7 / 6 | 7 / 2 | 0 / 0 | 16 / 17 | 33 / 46 | 281 / 294 |
| 7c crossing, no pair, two nodes | 20 / 17 | 4 / 6 | 4 / 2 | 3 / 5 | 1 / 0 | 3 / 3 | 11 / 5 | 0 / 0 | 1 / 1 | 3 / 3 | 50 / 42 |

At first contact, over the three causes (1,268 pairs; the first draft's 1,110 in brackets):

| What the bodies do | pairs | where |
| --- | --- | --- |
| one waits at its line, the lane has room | 334 (178) | Boston n:541 310, Zurich n:43 17, Boston n:1903 7 |
| one stands past its waiting place, still on the lane | 310 (320) | Boston n:541 305, 5 at three other nodes |
| one stands in the queue behind | 185 (158) | Boston 169, Zurich 16 |
| one waits on a lane too short for body and gap | 85 (79) | Lübeck 57 (n:1594), London City 12 |
| both move faster than 1 m/s | 344 (360) | every city; B or C |
| other | 10 (15) | |

Standing pairs: 50, 49 in Boston (36 before). The split's thresholds are stated in the findings page; the first draft's scratch
script did not keep its own, so the two are close, not equal.

**What A is worth.** The sure part is 334 of 1,268 pairs (26%), 310 at one node, Boston n:541, a six-arm node whose setbacks are all
the 10 m cap. With the recheck of point 5 at most 644 (51%), 615 at n:541. Outside Boston and Zurich no pair has a car waiting at its
line. Against that, the rule moves the stop line on about 71 lanes in nine cities (point 7), and with it nearly every city's pin.

## Finding (read at `68405c0b`, cited lines checked at `6bc7c51e`)

1. **Where a car waits.** `populateStops` (`network/stops.ts:22-32`, called at `compile.ts:717`) sets `stopM` to the lane's end, or
   behind the crossing at a served signal. It looks at no other lane. An ungranted car stands `minGapM` (2 m) short of it
   (`engine.ts:1629`).
2. **Why the end is inside another lane.** A road end's setback is capped at 10 m (`junctions.ts:39`, `:791`); at an acute
   approach the blocks overlap beyond it (architecture 5.1).
3. **Why no zone helps.** A conflict zone starts at the movement's start or later (`conflicts.ts:47-71`) and only pairs whose
   centre lines cross, or that end in one lane, have one (`:90`).
4. **The second place to change.** A granted car whose exit has filled gives its grant back only when its front would pass the
   lane's end (`engine.ts:1614-1623`) and then stands where it is, 0 to 0.6 m short of the end at n:541. A line moved back alone
   leaves these cars there (the 310 pairs).
5. **Gaps measured from the wrong end.** `intersection.ts:712` takes `stopM` as the lane's length for the gap to a higher stream.
6. **How many lanes** (TASK-447's static probe, not re-run: a 4.5 by 1.8 m car at the waiting place against 1.8 m bands of the
   lanes and movements of other roads **at the node only**, not its group): 71 lanes move, 405 m of storage, 253 m of it at
   Heathrow; 45 at capped nodes, 7 at signals, 11 by more than 10 m. Grid and town: none. The rule below also covers the group
   (7c is partly "other node of the group"), so these are a lower bound until phase 1 re-measures with the group.
7. **What reads `stopM`, and moves with it.**
   - Import: `importers/osm/bus-stops.ts:251` places a bus stop at most at `stopM` less 2 m. A rebuild could move a stop on a
     moved lane, and `tests/city/bundled-cities.city.test.ts` fails on an archive that is not a fresh build: **archives may
     change** wherever a mapped stop lies within 2 m of a moved line. Phase 1 lists them.
   - Compile: `network/transit.ts:216` turns a plan stop past `stopM` into `transit_stop_off_lane`, and `:341` makes a depot point
     past it unusable; `network/level-crossings.ts:455` takes `min(stopM, span)`.
   - Simulation: `engine.ts` (waiting, keep-clear, grants: `:895`, `:1047`, `:1306`, `:1611`, `:1629`), `intersection.ts:297`,
     `:439`, `:513`, `:559`, `:712`, `merge.ts:18`, `signals.ts:312-401` (detection from `stopM`, `DETECT_M` 40 m, crossing red),
     `rail-crossings.ts:440`, `:455`, `bus.ts:120`, `:809`, `bus-yield.ts:157`, `:175`, `lane-change.ts:470`, `manoeuvre.ts:288`.
   - Drawing: stop and give-way lines and arrows (`render/marking-geometry.ts`, `road-paint.ts:123`, `lot-mouths.ts:190`), signal
     heads in 2D (`render/layers/signals.ts:44`) and 3D (`render3d/signals.ts:18-29`), the vehicle inspector
     (`ui/inspector/vehicle.tsx:13`).
   - Live edits: `editor/commands/transit.ts:361-367` and `ui/tools/transit-plan.ts:348-353` clamp a stop to `stopM`;
     `editor/patch.ts` compares polylines and nodes, not `stopM`, so a road drawn beside another moves lines on roads the patch
     does not call changed.
8. **Heathrow's ground vehicles** follow road lanes by their polylines (`sim/ground-vehicles.ts:993`, `:1034`, `:1214`) and do not
   read `stopM`; they meet cars where they merge onto a road lane. Whether a moved lane carries a service route is not known;
   phase 1 lists it.

## Goal

A car that waits at a junction, and has room to, stands outside every other lane and movement there. Cuts, lanes, movements,
conflict pairs and zones stay.

## Scope

In: `network/stops.ts` (the rule), `compile.ts` (its call), `network/types.ts` (a moved flag, additive), `sim/engine.ts` (the
recheck), `sim/intersection.ts` (the gap), the drawing files only if their test fails, `bench/car-overlaps.ts` (the split as
columns), `docs/architecture.md` 5.1 and 8, tests, pins, and the archives that phase 1 lists. Out: `junctions.ts`, `lanes.ts`,
`movements.ts`, `conflicts.ts`, signal programs, importer rules, `src/transit/`, parking, per-id curation, and the airside lead's
files (`sim/aircraft*`, `sim/ground-vehicles.ts`, `sim/flight-operations.ts`, `importers/osm/airport.ts`, `network/airside*`).

**The rule.** For each lane with movements, not on an inner road and not at a signal (decision 4): go back from today's `stopM` in
0.1 m steps until a car's body with its front at `stopM - minGapM` is clear of (a) the lanes and movements of other roads at the
node and its group and (b) the crossings and tracks on its own lane that were clear today. Within decisions 2 and 3; else today's
value and a place in the list.

## Phases

1. **Count, no change.** The split as columns in the bench; the lane probe as a test helper, with the group; the list of moved lanes
   with the mapped bus stops, depots, service routes and level crossings each touches; r:1912#1 and r:542#0 traced. *Gate:* the
   owner reads the list and decides whether to go on.
2. **The gap and the recheck.** Point 5: the rest of the lane. Point 4 by decision 5. *Gate:* each changed hash named.
3. **The rule.** Per city the lanes moved, metres and places lost, lanes left alone with the reason; pictures of n:541, Zurich n:43
   and n:50, London City n:94. *Gate:* the tests below, the light tiers, the route audit zero.
4. **Judgement.** Below, on ten cities; pins and archives moved once, each named; the airside references re-run (Heathrow peaks 1
   to 3, Zurich day 1) if a moved lane carries a service route.

## How it is judged

Road behaviour is conceptual (owner, 2026-11-30): whether a driver waits where its car is clear, not what the network gains. Delay,
completed trips and respawns are reported with no bar. The recount's settings; Boston, Zurich and London City also with four
shifted demand draws (TASK-460's noise).

1. On a moved lane, no contact in which a head that waits at its line is touched, counted by lane.
2. 3b, 7b and 7c per city before and after, with the split; a rise beyond the noise is traced.
3. Standing pairs (50) fall; none new.
4. The city tests stay strict: nothing lost, same seed same result, worst visit 1,800 s, 3 gridlocked trips.
5. Queue storage per moved lane: places before and after, share of time full, whether the junction behind is blocked longer.

## Tests that fail without it

- `tests/network/T471-stop-lines.test.ts`: "at a capped node of six arms every standing car is clear"; "mirrored for left-hand
  traffic, the same stops"; "a lane without room keeps its stop and is listed"; "no body on a crossing or a track"; guards: "a
  right-angled node keeps its stops", "grid and town compile as before".
- `tests/sim/T471-stop-lines.test.ts`: "cars pass a waiting head without touching it"; "a car whose exit fills after its grant
  stands at its line"; "the gap to a car behind a moved line is measured to the zone"; "a green lets a platoon over a moved line";
  "an edit that moves a line keeps every car, and a repeat has the same hash".
- `tests/render/T471-stop-lines.test.ts`: "stop lines are drawn where cars wait"; "no arrow or crossing under a moved line".
- `tests/city/T471-overlaps.city.test.ts`: "Boston n:541, the first hour: no waiting head is touched".

## Identical

Grid and town. Lane, movement, conflict and zone arrays and routes in every city. Not identical: nearly every city's state hash,
turn-on-red cases after phase 2, and the archives phase 1 lists.

## Risks

- **Jams.** n:541 is a jam (Boston's mean delay 507 s, 170 respawns in the recount); fewer cars through each other means less flow
  there. Reported, short of rule 4.
- **Two roads waiting for each other.** A head farther from its zone waits longer; the 180 s rule takes a starved one.
- **Crossings.** A zebra between a moved line and the lane's end is passed by granted cars only; level crossings take
  `min(stopM, span)` and must not leave a tail on tracks.
- **Lanes of one road end at different places**; a car past its neighbour's line cannot change into it (`lane-change.ts:470`).
- **Wrong geometry** (lanes 2 m apart, n:1927) is hidden by the rule; phase 1's list says where.

## Owner decisions

| Question | Recommended | Reason |
| --- | --- | --- |
| 1. Build it now | No: phase 1 only (count and list, nothing moves), then decide | The sure gain is 334 pairs, 310 at one node; the rule moves about 71 lanes and nearly every pin, and may move archives |
| 2. Design body | Car, 4.5 by 1.8 m, front at the waiting place | A 12 m body moves 405 lanes; the front at the line 3,572, nearly all by 0.9 m |
| 3. How far back | 14 m, one car left on the lane | Covers n:541 (10.9 m); 8 lanes of 17 to 32 m stay |
| 4. Signals | Signal lanes left out first, listed (7 lanes) | Detection, clearance and minimum green count from `stopM`; including them means amber and all-red must clear up to 14 m more. Lübeck n:1594 (a head at red under a green movement) stays until then |
| 5. The recheck at the line | On all lanes | A driver whose exit fills stops at its line whether or not the line moved; on moved lanes only would be a rule by geometry, not by driving. Most pins move with the rule anyway |
| 6. Lanes with no clear place, short lanes | Left as they are, listed | 85 pairs; the line would be on the road before, another rule |
| 7. The queue behind the head | Not here | 185 pairs; keep-clear (TASK-169) is the tool |
| 8. Lanes of one road | Each its own line | The farthest for all costs r:1912#0 another 9 m |
| 9. Default | On, no setting; one branch, reverted whole if refused | Where the line is, not a driver's choice |
| 10. Order | After the standing PRs, before B, C and a new pin round | All hashes move; one round |

## Out of scope, and where it would go

B (zones before the movement and past it: the 344 moving pairs), C (swept bodies), F (lot joins), G (manoeuvre paths), H (bays
reaching a driven strip), I (hard braking into groups): as in TASK-447's candidates.

Parallel with: nothing that moves car hashes.

## Changes from the first draft

- Evidence rewritten on a recount at `6bc7c51e` (after 460 and 470): 1,268 pairs, 334 at a waiting line (310 at n:541), not 178.
- The expected gain is stated against moving nearly every pin; recommended: phase 1 only, then decide (decision 1).
- The rule covers node and group; the lane probe covered the node only and is re-run with the group in phase 1.
- Every reader of `stopM` listed; archives may change through `bus-stops.ts:251`; plan stops and depots past a moved line are
  switched off at compile.
- Signals: left out first (decision 4).
- Heathrow's ground vehicles and the airside references named.
- The recheck on all lanes, not moved lanes only (decision 5).
- "The airside lead's files (TASK-450)" corrected: TASK-450 is the transit schema; the airside files are listed.
- Line references updated to `6bc7c51e`.
