# Draft: traffic cells, a coarse simulation of the city outside the camera

Status: accepted direction, 2026-12-17; no code yet, and work starts only when the owner says so. Branch
`claude/traffic-cells`, local only. The owner set the direction in the discussion of 2026-12-17 (section 1) and
answered the open questions the same day (section 9).

## 1. Owner direction (2026-12-17)

- The city is divided into cells. The cut runs through existing nodes: no road is split. Cells need not be
  squares; their shape does not matter.
- A cell exchanges traffic with its neighbours only through the roads that join them.
- No replay of a recorded run. Changes must propagate: a large new source of cars ten cells away raises the
  flows cell by cell until they reach the camera's cells, where they drive as live traffic to their
  destinations. Outflow is limited by the receiving side, so the cells form a balancing dynamic system that
  costs far less than simulating every car.
- Fidelity drops with the number of adjacency steps from the camera's cells.
- Routing uses each cell's least costs between its boundary nodes, so a global least-cost route stays exact.
  Customizable Route Planning (Delling, Goldberg, Pajor, Werneck; OSRM's multi-level Dijkstra is an open
  implementation) is the reference method.
- Cars stay particles everywhere. In a distant cell a car has no position along a road: the cell logs when
  it entered and when it leaves.
- Motorways get a layer of their own, outside the cells' aggregate model.
- Route feedback is partial and smoothed.
- There is no truth, only benches: the full simulation is a reference with its own spread across seeds.

## 2. Why

- **Loading.** The full region opened to its first 3D frame in 89 s on 2026-12-17 (`claude/lr-tiles`
  7f4f5688, GPU Chromium, local server). Download 5.1 s; road compile on the page 28.1 s; the hidden 2D map
  42.5 s; walk 5.2 s; trips 2.3 s; the engine's load 11.4 s (in the worker); the 3D build 12.3 s. Everything
  waits for the compile of the whole lane network, because the simulation runs the whole region.
- **Speed.** The region (45,238 persons, 90,464 trips, dt 0.1 s) runs at about x3.8 at 08:00 in node after
  the exact changes (`docs/findings/2026-12-13-sim-speed`, on `claude/lr-release`). The far field of point
  queues adds x1.3 to x1.5. The multi-worker note concludes that x10 needs more than one core.
- **Scale.** The direction (2026-11-29) wants lane-level detail at metropolitan scale on GitHub Pages with no
  backend. Cells keep lane-level detail where the camera is and make the rest cheap enough for one tab.

## 3. What exists

- **Camera focus** (`src/sim/focus.ts`): the view plus a margin, capped near 4 km, on the walk detail's 1 km
  cells, with hysteresis.
- **Far field** (`src/sim/far-field.ts`, `meso.ts`, `simParams.farField: 'meso'`, off by default): roads away
  from the focus are point queues with free-flow time, exit capacity and spillback, and a hand-over to lanes.
  It failed its accuracy gate in three calibration rounds (mean travel time -5 %, +44 %, +29 %; GEH below 5 on
  55 to 92 % of busy roads). The lesson recorded with it: a quiet road's peak flow is its demand, not its
  capacity, so capacities fitted from observed peaks jam where micro does not.
- **Router** (`src/routing`): A* on the road graph (roads as nodes, movements as edges with turn penalties),
  landmark bounds (ALT), per-class graphs with access codes and zones, per-request noise factors per road,
  reach caches, bounded reroute searches. Routing took 20 to 67 % of the engine's CPU at the region's peak,
  much of it parking choice.
- **Bench** `bench/far-field-accuracy.ts` and `bench/sim-speed.ts --accuracy`: completions per quarter hour,
  travel times, 5-minute passes per road, GEH.
- **Windows and shards**: the region archive is a core and 121 shards of 2 km; the walk detail compiles by
  1 km cell round the focus.

## 4. Design

### 4.1 Cells

- A cell is a set of junctions; each road belongs to the cell of the junction at its downstream end. A
  junction's approaches, queues, signals and conflicts therefore lie in one cell. A two-way street between
  two cells has one direction in each.
- The cut never separates a junction group, a roundabout ring, a consolidated junction or an airside area.
  Cuts prefer plain nodes (way joins without signals or turning conflicts) and low-volume roads.
- The partition is computed at import, written to the archive, and nested in two or three levels for
  routing (section 4.4) and for the fidelity tiers (section 4.3). Method: inertial flow or a METIS-style
  multilevel partition, balanced by lane-km, minimising the cut. The size is chosen by bench in phase 0 from
  three candidates (about 10, 25 and 60 lane-km a cell).
- Render tiles (500 m squares on `claude/lr-tiles`) stay as they are. The view asks which cells its tiles
  touch; the two grids need not match.

### 4.2 Corridors

- Motorways, trunk roads and their ramps form a corridor layer. Outside the camera's cells their roads drive
  as point queues (the existing `meso.ts`), never in a cell's aggregate.
- A ramp's end at an ordinary road is a boundary between the corridor and that road's cell.
- Whether primary arterials join the corridor layer is decided by bench in phase 2 (default: no).

### 4.3 Tiers

| Tier | Where | Cars |
|---|---|---|
| Micro | cells the camera focus touches | lane by lane, as today |
| Queue | one ring of cells round the micro cells, and corridors outside micro | point queue per road (`meso.ts`) |
| Cell | all other cells | particles logged in and out of the cell (4.5) |

The queue ring exists so arrivals into micro cells keep the platoons that upstream signals create; a cell's
smooth outflow alone would lose them. The ring's depth is a parameter (default 1).

### 4.4 Routing

- **Overlay.** Customizable Route Planning on the existing road graph. Each cell keeps, per class, the least
  costs between its boundary roads (entry to exit, turn penalties included); a query searches its start and
  end cells in full and the overlay between. With fixed costs and no noise it returns routes of the same
  least cost as today's A*.
- **Customization.** When a cell's costs change (congestion, an edit), only its tables are recomputed.
  Costs come from the tier: measured travel times in micro and queue cells (`link-costs.ts`), the cell
  model's times in cell tiers. Every 5 simulated minutes (default) each cell's costs move a share `alpha`
  toward the new value (default 0.3).
- **Partial feedback.** At each update only a share of the cars en route may reconsider, through the existing
  bounded reroute check (default 15 %). Both shares are tuned by bench against oscillation (4.8).
- **Noise.** Today each request draws a noise factor per road. In the start and end cells this stays as is;
  on the overlay each request draws one factor per cell crossed. Phase 1 measures the route diversity this
  gives against today's (distinct routes per origin-destination pair and road volumes).
- **Access.** Destination-only and private roads are left out of the overlay's through tables; they are
  reached only from the start or end cell's full search, which keeps today's rule.

### 4.5 The cell model

A car in a cell tier is a record: car, trip, cell, entry road, exit (a boundary road or its destination),
entry time, due time.
- **Due time** = entry time + the free-flow time of its overlay path across the cell x `g(cell, n)`, where `n`
  is the cell's accumulation (cars inside) and `g` its travel-time factor.
- **`g`** is fitted per cell from reference runs at several demand levels: mean ratio of travel time to
  free-flow time against accumulation. Cells without enough data use a generic curve from lane-km and
  capacity. Capacities come from the compile (saturation flow, lanes, green share), never from observed peak
  flows (the far field's lesson).
- **Leaving.** At its due time the car joins its exit road's FIFO. The exit discharges at the road's capacity
  and only while the receiving side has room: a cell below its storage (lane-m / 7.5 x a jam share), a queue
  with tail room, a micro lane end with tail room (the far field's hand-over rule). Otherwise it waits:
  spillback moves upstream one cell at a time.
- **Departures and arrivals.** A trip starting in a cell tier becomes a record at its origin. Parking choice
  in a cell tier skips the route search: the nearest facility with room, by straight distance, and its
  occupancy is kept so the cell matches when it turns micro.
- **Step.** Cells update on a coarse clock (default 5 s); records are events in a heap by due time.

### 4.6 Changing tier, and joining mid-run

- **Cell to queue or micro.** Each record's overlay path is unpacked to its roads; the car is placed at the
  share of its due time elapsed along that path, or in its exit queue if due. The count and each car's trip
  carry over exactly.
- **Micro or queue to cell.** Cars on the cell's roads become records with the remaining free-flow time of
  their path x `g`.
- **Opening at a later time.** The cell tier runs from the scenario's start to the requested time (target: the
  region's morning in a few seconds), then the camera's cells turn micro. No snapshots are stored.
- A bench measures how long micro statistics need to settle after a change of tier (4.8).

### 4.7 Loading

- The import writes, per cell: its compiled lane network (junctions, lanes, signals, groups), as a shard.
  Globally: the road-level graph (roads, free-flow times, capacities, movements and penalties), the
  partition, the overlay tables, places and their roads, and the population.
- Opening a place: the global part and the population download; the cell tier starts in the worker; the
  camera's cells and their ring download and compile; micro starts there; the view draws them. No page-side
  compile of the whole lane network.
- Walkers stay where they are today: lane-level in the walk detail, coarse elsewhere. Rail and airside are
  global and unchanged; airside roads stay micro (the far field's rule).
- This changes the archive format, the compiled city's shape and the engine's load input: contract changes in
  `src/schema` and `docs/architecture.md`, which need the owner's yes (section 9).

### 4.8 Edits

An edit recompiles the cells it touches, customizes their overlay tables, and the cell model and the cost
updates carry its effect outward. Phase 5 benches the owner's example: a large new source of cars ten cells
from a cell with high demand.

## 5. Benches and the pass rule

- **Reference.** Every cell micro (today's engine), seeds 1 to 5, demand at 50, 100 and 130 %. Region 07:00 to
  09:00, and the full day once phase 3 lands. Munich is the second place (it jams at full demand).
- **Measures.**
  - completions per quarter hour;
  - travel time mean, p50 and p90 by free-flow band;
  - 5-minute flows per road, on busy roads;
  - flows across each cut road per quarter hour;
  - queue lengths on the roads into the micro cells;
  - total vehicle-hours;
  - the time and place where congestion starts.
- **Pass rule.** A proxy measure passes when it lies inside the reference's spread across seeds (min to max of
  five, widened by 10 % of the range). A run passes when at least 90 % of the measures pass and none of the
  totals fails. This replaces the far field's fixed gates of 10 % and GEH 5.
  - **Revised by the lead after phase 1 (2026-12-17).** As first written, the rule failed the reference
    against itself: each default-router seed passed only 59.5 to 60.9 % of measures against the other three,
    and two of four failed every total. A candidate is now judged as one more seed of the reference:
    1. Each reference seed is scored against the band of the other seeds (leave one out).
    2. The floor is the lowest share of measures those seeds pass.
    3. Each total gets a tolerance: the largest distance outside the band that any reference seed shows for it.
    4. A candidate passes when its share of measures inside the full band is at least the floor, and every
       total lies inside the band or within its tolerance.

    The reference has five seeds at 100 % demand and three at 50 and 130 %.
- **Propagation.** The owner's example as a scenario: the arrival curve at the demand cell and the flows
  along the way, cells against full micro with the same edit.
- **Settling.** After a change of tier, the minutes until the micro cells' measures re-enter the band.
- **Oscillation.** The variance of the flows across cut roads over time, against the reference's.
- **Cost.** Steps per wall second at 07:30, 08:00 and 08:15; memory; time to the first 3D frame with moving
  cars.
- The reference runs take hours of CPU: one heavy run at a time under the bench lock, recorded once per
  engine version and reused.
- **Reduced plan for phases 2 to 5 (owner, 2026-12-17).** The pass rule and the speed target stay as they are;
  the amount of running is cut until a final check.
  - **Phase 2:** seeds 1 to 3 at 100 % and at 130 % demand. While the model is being adjusted, short runs
    (07:00 to 08:15, or the w3-3 window); one full 07:00 to 09:00 gate per demand level at the end. Report the
    speed dip after 08:00 without chasing it.
  - **Phase 3:** the region at 100 %, seeds 1 to 3, plus the exact conservation checks.
  - **Phase 4:** no statistical bench. A per-cell compile must give the same engine state as the whole-region
    compile, so its gate is bit-identical hashes.
  - **Phase 5:** the propagation scenario at 100 %, seeds 1 to 3.
  - **Final check before phase 6:**
    - seeds 1 to 5 at 50, 100 and 130 % on the region, and Munich;
    - one longer day;
    - the x10 target across the whole peak, not only at 08:00.

## 6. Phases

Every phase sits behind a switch, off by default, with the six hash places identical when it is off. Each phase
ends with a report to the owner (numbers, pictures, what failed); the next phase starts after the owner's review.

| Phase | What | Size | Passes when |
|---|---|---|---|
| 0 | Partition at import, its report and picture | S | no junction group cut; sizes balanced; cut size reported for three cell sizes |
| 1 | Overlay router as a second route provider | M | same least cost as A* on 10,000 random pairs without noise; faster per query; route diversity inside the band with noise |
| 2 | Cell model, corridor layer, tiers, in the engine, headless | L | the pass rule on the region 07:00 to 09:00 at three demand levels; at least x10 at 08:00 in node |
| 3 | Tier changes and opening at a later time | M | counts and trips conserved exactly; settling within 5 simulated minutes |
| 4 | Per-cell compile, archive, the load path | L | per-cell compile gives bit-identical engine hashes to the whole compile; the region opens to a 3D frame with moving cars in 15 s or less on the local server (moving cars once phases 2 and 3 are merged in) |
| 5 | Edits propagate | M | the propagation scenario passes |
| 6 | Cells on by default | – | the owner's decision |

Phases 0 and 1 change no contract and help today: phase 1's router may also speed up today's parking choice
and reroutes.

## 7. Risks

- **Calibration.** The far field failed its gate on calibration, not on design. `g` fitted per cell over
  several demand levels, and capacities from the compile, are the answer proposed; phase 2 can still fail, and
  then the cell tier stays off with its numbers recorded.
- **Heterogeneous cells.** An aggregate travel-time curve holds only for cells whose congestion is spread
  evenly. Corridors are taken out for this reason; phase 0's sizes are judged by it too.
- **Rerouting feedback.** Oscillation between routes; damped by `alpha` and the partial share, measured.
- **Boundary platoons.** Mitigated by the queue ring; measured on the roads into micro cells.
- **Contracts.** Phase 4 changes the archive and the engine's load input; every place's archive is rebuilt.
- **Overlap.** `claude/lr-tiles` (render tiles), the far field and the multi-worker note touch the same
  engine and load path; the multi-worker engine could later split by cell.

## 8. Not in scope

Cyclists, the arena, Rust, GPU simulation, and the 2D map's own loading (the cut of the hidden 2D build is a
separate change).

## 9. Owner decisions on the open questions (2026-12-17)

- **Order.** Traffic cells run next. Open decision A (car motion off the main thread, distant cars, ultrawide
  GPU) stays open and waits until cells reach phase 2's result.
- **Authority.** Contract changes (`src/schema`, `docs/architecture.md`, the archive format) are allowed on
  local branches. Nothing is pushed and no PR is opened. Later the same day the owner said "start 0 and work
  until 6": phases 0 to 5 run one after another without waiting for review, each reported as it lands, and the
  work stops before phase 6. The branch is based on `claude/lr-tiles` (7f4f5688), where the region's engine,
  far field and benches live; `main` has none of them.
- **Modes.** Cars and buses. A bus in a cell tier is a particle like a car, and its time across the cell adds
  the dwell at its stops in that cell (stop count x the stop's dwell, from the bus model). Its riders board and
  alight at those stops at the times the record implies. Walkers keep their own coarse mode; rail and airside
  stay global.
- **Default.** Benched on the Lübeck region (`luebeck-region`, the full square), as phases 2 to 5 already plan;
  Munich is the second place. Turning cells on by default stays the owner's decision (phase 6).

Defaults that hold unless the owner changes them:
- cell sizes chosen by bench;
- seeds 1 to 5 and the pass rule above;
- `alpha` 0.3, a 15 % reroute share and a 5-minute update;
- arterials stay in the cells;
- the region and Munich as test places;
- 15 s to a moving 3D frame.

## 10. Phase 0 result (2026-12-17)

`src/network/cells.ts` (`partitionCells`, unused by the app) and `bench/cells-partition.ts`. Recursive
bisection by inertial flow on junction units, three nested levels (groups of at most 8 cells). The
consolidated junctions of TASK-048 are junction groups since TASK-131; roundabout rings are an editable
roundabout's ring roads or a short round cycle of one-way roads; an airside area is the roads that stop
at one airside crossing (the far field's 300 m box took almost all of Zurich airport). The units are
never split. The Lübeck region (3,557 lane-km, 400 of them corridor), one core:

| target | cells (levels) | lane-km p5 / p50 / p95 / max | cut roads | at plain nodes | detached lane-km | boundary roads p50 / p95 / max | ms |
|---|---|---|---|---|---|---|---|
| 10 | 320 / 56 / 7 | 6.4 / 9.8 / 14.1 / 18.6 | 1,567 (4.4 %) | 49 % | 1.3 % | 9 / 21 / 32 | 440 |
| 25 | 129 / 21 / 2 | 15.9 / 23.5 / 35.7 / 38.7 | 819 (2.3 %) | 61 % | 0.6 % | 12 / 30 / 44 | 370 |
| 60 | 54 / 9 / 1 | 35.9 / 57.7 / 80.6 / 96 | 440 (1.2 %) | 67 % | 0.5 % | 18 / 43 / 44 | 350 |

Detached: a cell's roads that neither reach nor are reached from its largest strongly connected part
without leaving the cell. Most cells are not strictly strongly connected only because of the stubs of
cut streets. The bundled Munich has 71 lane-km: 6, 2 and 1 cells. Proposal for phase 2: 25 lane-km.

## 11. Phase 1 result (2026-12-17)

`src/routing/overlay.ts`: Customizable Route Planning, one level, on phase 0's cells at 25 lane-km, behind
`simParams.router` (`'search'`, the default, or `'overlay'`; `createOverlayRouteProvider` in code). A road
belongs to the cell of its downstream node. Corridor roads belong to no cell and every query searches them:
the tables stay within streets, as phase 2's cell model does, and the query stays exact with no corridor
tables. Each class graph (and the vans' delivery rule) has its own layout; a cell's tables hold the least cost
from each entry to each exit (turn penalties included), the entries' trees for unpacking, and each road's
cost to each exit. Destination-only and private roads are not in them. A query searches in full its start
and end cells and the cells of the destination-only zones the trip may use (`tripZones`), and the overlay
between: backward from the destination, as an A* towards the origin on the landmarks' bounds from it
(`landmarks.ts`, now also reverse). The settled costs bound the lane search. Noise: per road in the searched
cells, one factor per other cell crossed per request (from the request's seed); with no noise the cost is
A*'s. A set of link costs gets tables after 16 requests (as landmarks); `provider.customize(compiled, costs)`
recomputes only the cells whose roads' times changed. A second level was left out: the lane search's bound
needs the exits of the level-0 cells on the way settled, which level-1 shortcuts skip.

Lübeck region, one core (36,736 roads; 129 cells, 797 corridor roads, 763 entries and 1,000 exits for cars):

| | |
|---|---|
| exactness, no noise | 10,000 random pairs: 9,999 equal, 1 within 1e-9; the six hash places, 1,000 each: all equal or within 1e-9 |
| query, plain A* / overlay | p50 1.00 / 0.46 ms, p95 3.97 / 1.25 ms; pairs within 500 m: 0.028 / 0.026 ms |
| preprocessing | partition 0.75 s, car layout 0.37 s |
| customization | cars 22 ms (129 cells), one cell p50 0.17 ms, p95 0.49 ms; all five layouts 96 ms (645 cells) |
| tables | cars 2.5 MB, all five layouts 12.5 MB |
| diversity, 300 pairs x 20 seeds | distinct routes per pair mean 1.88 / 1.88, p90 3 / 4; one route 153 / 151; road volumes differ 2.0 % |

Engine on the region, 07:00 to 08:00, seeds 1 to 3 each (search / overlay), sim seconds per wall second
(steps of 0.1 s): 07:30 9.5 to 10.6 / 9.8 to 13.4; 08:00 3.4 to 4.4 / 4.9 to 5.2, except overlay seed 1
(1.2): seven steps at 07:57 of 27 s each. There 7 to 14 cars re-choosing parking (`prepareTravel`, once a
second when the target filled) asked 180,643 routes a step, 178,439 of them `lane_infeasible` (a road path,
no lane path from the lane the car is on), each with a second lane search without access rules for the
reason. The overlay answered them in 37 s, the plain search took 157 s for the same requests; the default
router's own runs never met that state. An engine matter, not the router's: a car could stop asking once
its lane has no way out.

`bench/cells-pass.ts` (the pass rule, on `bench/sim-speed.ts --accuracy` files): against search seeds 1 to 3
the overlay's seeds pass 77 to 78 % of the measures and fail one total each (vehicle-hours by under 0.1 %,
travel time mean by 0.3 %); against seeds 1 to 4, 83 to 84 %, and every total passes. The default router's
own seeds, each against the other three, pass 59.5 to 60.9 %, and two of the four fail all three totals (an
overlay seed shares its trips with the search seed of the same number, so it sits closer to the band than a
new seed). So the rule as written does not pass today's engine against itself: three or four seeds give too
narrow a band for 76,000 five-minute flows on busy roads. Phase 2 needs five seeds or more, or the flows'
pass share set against the reference's own leave-one-out share.

## 12. Phase 2 result (2026-12-17)

Behind `simParams.farField: 'cells'`; with the default `'micro'` the six hash places are bit-identical
(`bench/hash-places.ts`, before the first engine change and at the end). Commits on `claude/traffic-cells`:
289089ac (the cell tier), 7b5fa442 (the pass rule as revised, the trace's cut roads), b7447ccc (exits by way,
records reconsider at their exit, the parking guard), 3229555f (the region's calibration, the queue tier's
junction penalty as a share), 074a4146 (updates every minute), 6e0dfe00 (the exits' capacity as a share).

**Tiers** (`cellTiers` in `src/sim/cells.ts`), from a fixed focus: the camera's as the page gives it zoomed
out over the walk detail's middle (sim-speed's `--capped-focus`, 4 by 4 km over the old town; the opening's
6 by 6 km walk detail is `--cells-focus detail`). Micro: the cells with a lane in the focus. Queue: one ring of
cells round them (adjacency by movements) and the corridor layer outside the focus, as the far field's point
queues (`meso.ts`) where the far field's rules make a road far, else in the lanes. Cell: every other cell (roads
by an airside area stay in the lanes). The region: 24 / 22 / 83 cells, 9,353 / 7,864 / 19,519 roads. A car
drives a cell-tier road as a record from the second road of its route to the one before its last (its first and
last roads, where it leaves and parks, are in the lanes); buses always drive in the lanes. Hand-overs both ways:
lanes or queue into a cell (`enterLane`, `stepQueues`), cell into a further cell, a queue (its room, or forced
after the gridlock time) or the lanes (room behind the last car at the start of a lane the route goes on from).

**Cell model** (`createCellModel`). A record holds its cell, the route step of its exit (the last road of its
route in the cell), when it came in, its free-flow time over those roads and when it is due out. As first
written the due time was fixed at entry (entry + free-flow x g(cell, n at entry)); on the w3-3 window that let a
filling cell keep its early records fast and its late ones slow, and the congested cells ran away from the
reference (g 7.4 against 3.4). Now every record of a cell goes on at the cell's rate 1 / g(cell, n), set every
5 s from the cell's records then (a bathtub model); due records sit in a heap. Due, a record joins its exit's
FIFO (one per road and the road it leads to, so the ways off a road discharge side by side); the FIFO lets it
on at the far field's discharge for its movement (from the compile's capacities) while the next road has room:
another cell below its storage (lane metres / 7.5 x 0.3), a queue's room, or the lanes' room. An exit nobody
waits at lets its first car straight on (the junction's delay is in g). On the 5-s clock a record's route step
moves along its roads by the free-flow time it has gone, and each road passed records the model's time as its
observed cost. Parking for a trip bound for a cell-tier road: the first facility with room in the parking's
own order (rank, then straight distance), with one route search. Not built: bus records (buses stay in the
lanes; the region's benches run without buses, as the app does).

**g.** `bench/cells-fit.ts` fits it per cell on the reference's crossings (`bench/sim-speed.ts --trace`): a car
that came in from another cell and left to another, with 5 s or more of free-flow time there, against the cell's
cars between their first and last road averaged over the crossing's stay. Each cell's crossings fall in up to 8
bins by that accumulation; a bin's g is its time over its free-flow time, made non-decreasing. Cells with fewer
than 400 crossings take the generic curve g0 x (1 + a x (n / (lane-m / 7.5))^b), fitted on all crossings
pooled. `fixtures/projects/luebeck-region/cells-calibration.json`, 14.0 KB: from the reference at 100 % (seeds 1
to 3) and 130 % (seeds 1 to 3), 1,056,746 crossings, 124 of 129 cells with their own table, the generic curve
g0 1.153, a 58.0, b 1.25. sim-speed loads it with `--far-field cells`; the engine takes it as the load input
`cellsCalibration`.

**Routing.** With cells the engine routes with the overlay and updates the link costs every `updateS` (alpha
0.3), customizing the overlay's tables then: micro and queue roads from their measured times, cell-tier roads
from the cell model's. At each update 15 % of the cars on lanes take the bounded reroute check (a hash of car
and update), and a record due out of its cell takes it at one exit in 15 % from the road after its exit.
Corridors only: motorway, trunk and their ramps (arterials were not tried).

**Guard (cells only).** Phase 1's stall at 07:57 (cars re-choosing parking once a second, 180,000 routes a
step): with cells an en-route re-choice gives up after 8 facilities without a route and keeps its target. No
cells run met the stall.

**Reference** (the default engine, 07:00 to 09:00, the reduced plan of section 5): at 100 % seeds 1 to 3
complete 35,636 to 35,865 trips, travel time mean 1,198 to 1,216 s, 15,823 to 16,134 vehicle-hours; at 130 %
seeds 1 to 3 complete 39,517 to 40,474, 1,346 to 1,355 s. Each seed against the other two passes 43.9 to 44.9 %
of the measures (the floor: 43.9 % at 100 %, 44.3 % at 130 %); the tolerances at 100 % are completions 209,
travel time 14.9 s, vehicle-hours 204; at 130 % 591, 4.4 s, 260. Seeds 4 at 100 % was also run (kept for the
final check).

**Attempts** (seed 1 at 100 %, against seeds 1 to 3; speed at 08:00 with the trace on):

| | change | share | completions | travel s | veh-h | x at 08:00 |
|---|---|---|---|---|---|---|
| 1 | first cut: 5-min updates, queue tier with the far field's penalties, g from seed 1 | 57.8 % | 35,731 | 1,270 FAIL | 16,675 FAIL | 10.6 |
| 2 | corridor outside the focus in the lanes | stopped | | | | 2.3 to 4.4 at 08:25 |
| 3 | 1 with updates every minute | 61.0 % | 36,283 FAIL | 1,223 | 15,995 | 10.9 |
| 4 | 3 without the queue tier's junction penalty | 61.5 % | 36,931 FAIL | 1,180 FAIL | 15,282 FAIL | 10.3 |
| 5 | 3 with g from five references | 60.7 % | 36,265 FAIL | 1,242 FAIL | 16,132 | 10.4 |
| 6 | 4 with g from all six | 61.3 % | 36,716 FAIL | 1,173 FAIL | 15,401 FAIL | 9.7 |
| 7 | 6 with storage at 0.12 of jam | 61.6 % | 36,763 FAIL | 1,185 | 15,481 FAIL | |
| G | half the penalty, g from all six (the gate) | see below | | | | |

What the attempts showed. The 5-minute update left routes stale: trips 4.5 % slow, most of it in the micro cells
and on the corridor. The queue tier is the far field's queues, which add the router's junction penalty (10 s at a
signal, plus the turn's) to each road: at low load the queue tier's crossings took 1.60 x free flow against the
reference's 1.28 (07:00 to 07:30), the cell tier's 1.24 against 1.24; without the penalty the queue tier ran at
1.21 at low load but 1.43 to 1.51 at the peak against 1.95 to 2.02. Half the penalty sits between. The cell
tier's storage never bound at 0.3 of jam density (the reference's busiest cells peak at 0.12 to 0.18); at 0.12
it binds, and changes little.

**Gate** (configuration G, the defaults now: updates every minute, half the queue penalty, the calibration
file):

| demand | seed | share (floor) | completions | travel s | veh-h | result | x at 07:30 / 08:00 / 08:15 |
|---|---|---|---|---|---|---|---|
| 100 % | 1 | 62.2 % (43.9) | 36,565 FAIL | 1,198 | 15,740 | FAIL | 15.6 / 9.3 / 7.6 |
| 100 % | 2 | 61.6 % | 36,559 FAIL | 1,193 | 15,578 FAIL | FAIL | 14.6 / 10.4 / 7.7 |
| 100 % | 3 | 62.1 % | 36,808 FAIL | 1,209 | 15,662 | FAIL | 11.3 / 7.3 / 7.4 |
| 130 % | 1 | 60.9 % (44.4) | 43,171 FAIL | 1,325 FAIL | 23,599 FAIL | FAIL | 15.6 / 7.6 / 5.8 |
| 130 % | 2 | 60.8 % | 42,782 FAIL | 1,313 FAIL | 23,578 FAIL | FAIL | (machine shared) |
| 130 % | 3 | 61.2 % | 43,466 FAIL | 1,351 | 23,639 FAIL | FAIL | (machine shared) |

At 100 % the share of measures and the travel time pass in every seed; completions fail in every seed, vehicle-
hours in one. At 130 % every seed fails all totals but one travel time: the reference completes 39,517 to 40,474
trips with 24,974 to 25,337 vehicle-hours, the cells 42,782 to 43,466 with 23,578 to 23,639. Oscillation of
the cut roads' flows: 0.72 to 0.78 of the reference's at 100 %, 0.63 to 0.65 at 130 % (the cells smooth them).
The gate fails.

One attempt after the gate, on the drain: G with the exits' capacity at 0.4 of the far field's discharge
(`exitShare`), 130 %, seed 1: 61.5 % of the measures, completions 41,976 (G 43,171; the limit 41,160),
travel time 1,363 s (G 1,325; the limit 1,360.5), vehicle-hours 24,320 (G 23,599; the limit 24,714). It moves
all three totals towards the reference and overshoots the travel time: the exits are where the peak is held,
but a uniform share is too coarse.

The speeds of the gate runs were taken while other agents' jobs ran on the machine (07:30 at x11 to x16
against x21 to x23 in the attempts' runs, taken alone); the attempts' x10.3 to x10.9 at 08:00 are the cleaner
measure, against the reference's x4.0 to x4.4 (seeds 1 to 3, 100 %) and x2.3 to x2.9 at 130 %. After 08:00 the
cells dip below x10 (x7.9 to x8.7 at 08:15 alone); the cost is the micro cells (24 cells, about 3,700 to 5,300
cars in the focus at 08:00 to 08:30); the cell model's own step is under 1 % of a step (`stepCells`, profile at
08:00), the queue tier's about 8 %. Memory: heap 1.5 to 2.1 GB, rss 4.2 GB, as the reference's.

**What fails.** Completions, in every attempt: the cells finish 2 to 3 % more trips by 09:00 than the reference
at 100 % and 6 to 10 % more at 130 %, early quarters slightly low and 08:15 to 09:00 high. The cell tier drains
its peak faster: at 100 % its cars between their first and last road average 4,224 at 08:30 and 1,886 at 09:00
against 4,550 to 4,560 and 2,849 to 2,912 in the reference (6,600 trips on the road at 09:00 against 7,300 to
7,500); at 130 % 6,920 and 3,814 against 7,757 to 7,822 and 5,897 to 5,898 (12,400 trips on the road against
15,300 to 16,200). A g of the accumulation now cannot hold a cell's queue as it drains; a g that also reads the cell's exits' queues or the accumulation's
trend, or exit capacities below the far field's 0.5 vehicles a second a lane, are the next candidates. The five-
minute update of the design fails the travel time; the gate uses one minute.

**Contract changes.** `SimParams.farField` gains `'cells'` (schema and zod); `SimParams.cells?:
Partial<CellParams>` (code only: laneKm, ring, updateS, alpha, rerouteShare, jamShare, clockS, arterials,
corridorQueues, queuePenalties, exitShare); the engine's load input `cellsCalibration?: CellsCalibration`; the engine's
`probe()` (read-only views of the vehicle arrays, for the benches) and `cellCounts()`; `createFarField`'s optional
far-road mask; the rerouter's optional `sample`; `MinHeap.length` and `peekCost()`. With cells, `patch` throws
(edits are phase 3).

**For phase 3.** `cellTiers(compiled, focus, params)` gives each cell's and road's tier; `createCellModel` holds
the records (`enter`, `leave`, `due`, `wait`, `stepExits`, `tick`, `room`, `gone`, `renumber`, `hash`); the
engine's `drivesCell`, `enterCell`, `leaveCell` and `stepCells` are the hand-overs. A tier change mid-run would
re-run `cellTiers` for the new focus, hand each record of a cell turning micro or queue back to the lanes or a
queue at its current route step (`advanceRecord` gives it), and let cars on roads turning cell-tier become
records at their next road.
