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

### 12.1 Phase 2b: the drain (2026-12-18)

On dcaea493 (phase 4 merged) the six hash places were identical to phase 2's baseline, `npm run check` failed
only T523 grid5x5 and town, and `npm run build` passed; nothing needed fixing. Commit d6c88de7 holds the change
below; updates stay every 60 s. On it the six hash places are again identical, `npm run check` fails only the
same two tests (3,389 passed) and the build passes.

**Where the drain was.** Not in g. Through crossings of the cell tier took the same time over free flow as the
reference's in every quarter hour (G at 130 %, seed 1, by quarter hour of entry: 2.01, 2.05 and 1.88 from 08:00
to 08:45 against 1.86 to 2.10), and a loading-against-unloading test found no hysteresis in the reference: crossings after 08:30, against
a g fitted per cell on crossings before 08:15, took 0.96 to 1.02 times that g's time at 130 % and 0.99 to 1.08 at
100 %, so a g with memory was not built. What differed was the work coming in: from 08:15 to 08:45 G's corridor (the
queue tier outside the focus) carried 41,000 and 41,800 vehicle-km a quarter hour against the reference's 32,200
to 34,700, and the cell tier 33,600 and 24,400 against 39,800 to 41,500 and 33,300 to 34,100 in the last two. The far field's queues let
a road out at its movement class's 0.5 vehicles a second a lane, or its busiest flow if higher, so the corridor
never filled and the router moved the peak onto it, where it drained fast.

**The fit.** `bench/cells-fit.ts` reads each road's 5-minute flows and its stopped cars near the end
(`queuesBy5Min`, the trace's) in the six references. A road with at least 4 bins of 1 or more stopped cars a lane
gets the most it let out in any bin, veh/h for the road: 2,344 roads (212 of the 1,270 cut roads). A quiet cut
road (its flow was its demand) takes a generic rate a lane by the control at its end, the 75th percentile of the
queued cut roads' (530 veh/h a lane at a signal, 687 otherwise), or its own busiest flow if higher. The
calibration's `discharge` holds 2,489 roads; the file is 38.1 KB (14.0 before), g unchanged.

**The model.** The cell model's exits are one FIFO per exit road at its fitted rate, shared by its ways; a way
without room holds only its own records. An exit banks up to 60 s of its time while nobody waits there
(`exitBurstS`), since g already holds the reference's junction delays; it changed little (attempt 7). The queue tier's roads discharge at their fitted rate, each car taking
the road's time (a far road's queue is one FIFO): corridor roads as fitted, a cell's roads at 0.8 of it
(`queueDischarge`). The router's junction penalty on queue roads is gone (`queuePenalties` 0): with fitted
discharge it only added to the low-load delay (attempts 3 and 5). In the gate's runs at 130 % the queue cells'
crossings take 1.32 to 1.35 times free flow before 07:30 (the reference 1.23 to 1.26), 1.57 to 1.84 from 07:45 to
08:15 (1.63 to 2.32) and 2.20 to 2.36 after (2.24 to 2.69).

**Attempts** (130 %, seed 1, 07:00 to 09:00 unless noted; limits: completions at most 41,160, travel time 1,340.2
to 1,360.5 s, vehicle-hours 24,714 to 25,597):

| | change | share | completions | travel s | veh-h |
|---|---|---|---|---|---|
| G | phase 2's gate | 60.9 % | 43,171 | 1,325 | 23,599 |
| 1 | exits per road at the mean flow of their queued bins, to 08:15 | | 19,306 on the road at 08:15 against 17,225 | | |
| 2 | exits at the most a queued road let out, to 08:15 | | 17,169 on the road against 17,225 | | |
| 3 | 2, and the queue tier at its fitted rate split by lanes, half penalty | 61.0 % | 40,134 | 1,420 | 25,778 |
| 4 | 3 at 1.25 of the fit | 61.8 % | 41,165 | 1,387 | 24,898 |
| 5 | 3 without the penalty | 61.7 % | 40,260 | 1,405 | 25,558 |
| 6 | 5, each car at the road's rate (not its lanes' share) | 61.3 % | 41,905 | 1,370 | 24,480 |
| 7 | 5 with the 60-s bank at the exits | 61.2 % | 40,039 | 1,411 | 25,681 |
| 8 | 7 at 100 % (limits 35,404 to 36,097; 1,181.1 to 1,232.6 s; 15,619 to 16,339) | 61.6 % | 35,276 | 1,268 | 16,658 |
| 9 | 6 with the bank, every queue road at 0.8 of the fit | 61.4 % | 41,112 | 1,370 | 24,858 |
| 10 | 9 at 100 % | 61.2 % | 35,546 | 1,255 | 16,444 |
| B | 9 with the corridor as fitted (the gate) | see below | | | |

Splitting a road's rate by its ways' lanes (3 to 5, 7) slowed the queue tier at low load (1.31 against 1.23) and
starved the corridor (24,300 vehicle-km against 28,000 at 07:45); each car at the road's rate (6) gave the
corridor the reference's flows but let the ring of queue cells run fast at the peak (1.47 and 1.67 against 1.81
and 2.22). At 0.8 for the cells' roads with the corridor as fitted (B) both lie close to the reference.

**Gate** (configuration B, the defaults now, d6c88de7; speed with the trace on, the lock held, nothing else of
this phase running; other agents' jobs outside the lock may have run):

| demand | seed | share (floor) | completions | travel s | veh-h | result | x at 07:30 / 08:00 / 08:15 |
|---|---|---|---|---|---|---|---|
| 100 % | 1 | 61.9 % (43.9) | 35,683 | 1,233.3 FAIL | 16,177 | FAIL | 25.5 / 11.9 / 9.5 |
| 100 % | 2 | 60.8 % | 35,427 | 1,238.9 FAIL | 16,367 FAIL | FAIL | 15.5 / 10.7 / 8.6 |
| 100 % | 3 | 61.6 % | 35,931 | 1,225.3 | 16,080 | PASS | 23.5 / 10.8 / 9.8 |
| 130 % | 1 | 61.3 % (44.4) | 41,301 FAIL | 1,362.6 FAIL | 24,763 | FAIL | 20.6 / 8.3 / 6.5 |
| 130 % | 2 | 60.8 % | 41,141 | 1,347.9 | 24,564 FAIL | FAIL | 15.2 / 7.7 / 6.4 |
| 130 % | 3 | 61.3 % | 41,496 FAIL | 1,381.4 FAIL | 24,598 FAIL | FAIL | 18.7 / 6.9 / 6.5 |

The gate fails: one seed of six passes. Against G every total moved into or next to its limit. At 100 %
completions now pass in every seed (G: none) and the misses are travel time by 0.7 and 6.3 s and vehicle-hours by
29 in one seed; at 130 % completions miss by 141 and 336 trips (G: 1,600 to 2,300), vehicle-hours by 116 to 150
(G: 1,100), travel time by 2 and 21 s in two seeds. Trips on the road at 09:00: 7,207 to 7,581 against the
reference's 7,319 to 7,517 at 100 % (G 6,600), 14,093 to 14,367 against 15,328 to 16,151 at 130 % (G 12,400).
Oscillation of the cut roads' flows: 0.74 to 0.77 of the reference's at 100 %, 0.57 to 0.64 at 130 %. Heap 1.8
to 2.6 GB, rss 4.0 to 8.1 GB at 08:00 (phase 2's gate: 1.5 to 2.1 and 4.2).

Speed at 08:00: x10.7 to x11.9 at 100 % (the reference x4.0 to x4.4), x6.9 to x8.3 at 130 % (x2.3 to x2.9).
After 08:00 the dip is as in phase 2 (x8.6 to x9.8 at 08:15 at 100 %, x6.4 to x6.5 at 130 %), the micro cells'
cost; attempt 4's profile at 07:45 (130 %) splits the step as before (`resolve` 23 %, `stepQueues` 7 %).

**What still fails.** The cell tier still empties too fast after its peak: its cars between their first and last
road fill earlier (7,200 to 7,300 at 08:15 against 6,300 to 6,700 at 130 %) and fall to 4,250 to 4,350 at 09:00
against 5,750 to 5,880 (G 3,700); the trips on the road are made up on the corridor and the queue ring. Its
crossings are slower than the reference's from 08:00 to 08:30 (2.15 to 2.37 times free flow against 1.80 to
2.11) but the free-flow time coming in after 08:30 is 20 % short (653 to 668 vehicle-hours against 812 to 835). Trip
times are a little long for departures before 08:00 and completions a little high after 08:15: the reference's
trips are faster in the bulk with a slower tail than the cells give. Candidates for the next round: where the
cell tier's late work goes (the routes into it after the peak), and the share for the queue cells' roads (0.8 is
one value tried, not fitted).

**Contract changes (2b).** `CellParams` gains `queueDischarge` (0.8) and `exitBurstS` (60); `queuePenalties`
defaults to 0; `exitShare` now scales the fitted exit rate. `CellsCalibration` gains `discharge` (generic rate a
lane by control; roads; veh/h). `createFarField` takes an optional per-road discharge (veh/h). The cell model's
`wait(id, road, next, dischargeS?)` keys a FIFO by exit road; it adds `exitS(road)` and `dischargeVph`.

### 12.2 Phase 2c: the routes after the peak (2026-12-18)

On 6263d598 (phase 3 merged). Commit 3caf82c7 holds the change below; the calibration is unchanged.

**What the 20 % is.** Not a shift of routes away from the cell tier. Departures are the reference's in
every quarter hour; arrivals from 08:15 are not: at 130 % (B, seed 1) 7,023, 7,291 and 6,843 a quarter
hour against the reference's 6,425 to 6,690, 6,284 to 6,547 and 6,446 to 6,696, so by 09:00 1,000 to
2,000 fewer trips are on the road (14,093 to 14,367 in the gate against 15,328 to 16,151) and less work
is left for every tier: in the last quarter hour the micro cells carry 10 % fewer vehicle-km than the
reference, the queue ring 15 %, the cell tier 22 % (15 % from 08:30 to 08:45), the corridor 6 %. Against the reference of the
same seed the run completes 1,828 trips it does not and misses 1,236 it completes; the surplus ends in
cell-tier cells (+592) and the queue ring (+193). At 09:00 the reference has 1,104 of those 1,828 in
another cell-tier cell, a median of 16 minutes into it (quartiles 7 and 32 minutes): a few cells stay
jammed in the reference to the end and drain in the run. From 08:45 to 09:00 cells 47, 18, 48, 9 and 50
hold 448, 276, 196, 192 and 155 cars on average over the three references at 130 % (seed 1 alone, the
first figures here, differed), and 75, 121, 70, 103 and 62 in the gate's runs, which empty them from 08:15. Cell 47 lets out 1,300 to 1,700 vehicles an hour in its jam in the reference (325 to 427 a
quarter hour) and 1,900 to 2,000 in the run (466 to 511), so it costs less, takes more (from cell 48
after 08:00 the reference sends 451 cars on to 47, 367 to 85 and 194 to 46; the run 1,094, 122 and 26),
and still drains. The corridor takes up some of the difference: 3,800 cars on it at 09:00 against 2,800.

**What the router sees.** The link costs' smoothing is the reference's own: alpha 0.3 every 60 s
(`linkCostAlpha`, `linkCostIntervalS`), and a cost no car reports decays towards free flow in both, so
the cell tier's costs are not staler than the lanes'. Per trip, the trips both runs complete take the
same time but a 2 to 4 % shorter route from departures at 07:30 (free-flow time 599 against 614 s, 591
against 602, 515 against 532), where two reference seeds differ by -2 to +2 %. Inside a jammed cell the
reference's cars go round: the free-flow time of a through crossing grows with the jam (cell 47 from 104
to 140 s, 18 from 71 to 105, 9 from 48 to 87, 50 from 49 to 72) while the run's stays flat, since every
road of a cell takes the same share of the cell's delay. Spreading that delay over a cell's roads by their
load ((flow / exit capacity)^4 or ^2 over the previous update, the cell's mean kept) changed neither the
crossings' free-flow time nor the totals (attempts 3 and 4) and was dropped.

**Reroutes.** The reference checks every car every 120 s (at most 3 switches, 15 % hysteresis). With cells
the cars on lanes took the check at one update in 15 % (once in 400 s on average), a record only at an exit
in 15 % (its own hash, outside the rerouter's schedule), and a queued car never; the record's bound weighed
its route as the search router does, not as the overlay weighs its own. Now the rerouter keeps a due check of
a car off the lanes (`takeDue`) and the engine takes it where the route can change: a record due out of its
cell, a queued car at its road's end, with the lanes' replan cap (`replanned`) and the overlay's weighing.
Switches off the lanes by 09:00 (130 %, seed 1): 981 before, 6,744 after. The totals did not move (attempt
1), nor with the reference's rate for every car (share 0.5, attempt 2; the oscillation rose from 0.63 to
0.73 of the reference's).

**Discharge.** The exits let out the most a queued road let out in any 5-minute bin of the six references;
cell 47's jam lets out less for an hour. Held at the 75th percentile of their queued bins (the 212 queued exit
roads; attempt 6), completions and vehicle-hours fall into the band but the loading slows (07:45 to 08:15
completions 5,463 and 6,358 against at least 5,663 and 6,460) and the travel time mean rises 33 s; with the
generic rate also at that percentile (attempt 5) it is worse (1,418 s, 25,820 vehicle-hours). The reference
has both a faster bulk and a slower tail than the cells give, so one rate per exit moves one at the other's
cost. `queueDischarge`: the queued roads' mean flow over their busiest is 0.47 (cell roads, other control)
to 0.57 (signals) and 0.54 on the corridor (medians over 2,344 roads; the median flow gives the same), but
those bins include the times a road was held from downstream, which the queues model apart, so that share is
not the discharge. Raised to 1.0 (130 %, seed 1, attempt 7: 41,974 completions, 1,365.6 s, 24,469 vehicle-hours; 13,736
trips on the road at 09:00 against 14,237), completions rise by 607 and vehicle-hours fall by 228 with the
travel time unchanged: the totals care, about 300 completions for each 0.1, and a lower share would help
completions. 0.8 stays; no value below it was run, and attempts 5 and 6 show what slower exits cost in
travel time.

**Attempts** (130 %, seed 1, 07:00 to 09:00; limits: completions at most 41,160, travel time 1,340.2 to
1,360.5 s, vehicle-hours 24,714 to 25,597):

| | change | share | completions | travel s | veh-h | arrivals 08:15 / 08:30 / 08:45 |
|---|---|---|---|---|---|---|
| B | phase 2b's gate | 61.3 % | 41,301 | 1,362.6 | 24,763 | 7,023 / 7,291 / 6,843 |
| 1 | reroutes off the lanes | 61.5 % | 41,367 | 1,366.6 | 24,697 | 7,128 / 7,310 / 6,821 |
| 2 | 1 at share 0.5 | 61.2 % | 41,335 | 1,371.6 | 24,785 | 7,159 / 7,183 / 6,885 |
| 3 | 1, a cell's delay by road load^4 | 61.2 % | 41,418 | 1,387.2 | 24,828 | 7,159 / 7,209 / 6,902 |
| 4 | 3 with ^2 | 61.5 % | 41,481 | 1,378.5 | 24,656 | 7,135 / 7,249 / 6,901 |
| 5 | 1, exits and generic at the 75th percentile | 60.7 % | 39,719 | 1,418.0 | 25,820 | 6,858 / 6,977 / 6,499 |
| 6 | 1, queued exits at the 75th percentile | 61.4 % | 40,758 | 1,399.4 | 25,230 | 7,000 / 7,079 / 6,905 |
| 7 | 1, `queueDischarge` 1.0 | 61.7 % | 41,974 | 1,365.6 | 24,469 | 7,300 / 7,408 / 7,042 |

(The reference's arrivals: 6,425 to 6,690, 6,284 to 6,547, 6,446 to 6,696.)

**Gate** (3caf82c7, the defaults and the committed calibration; seed 1 at 130 % is attempt 1; speed with
the trace on and the lock held; other agents' jobs outside the lock may have run):

| demand | seed | share (floor) | completions | travel s | veh-h | result | x at 07:30 / 08:00 / 08:15 |
|---|---|---|---|---|---|---|---|
| 100 % | 1 | 62.1 % (43.9) | 36,025 | 1,240.9 FAIL | 16,096 | FAIL | 20.5 / 9.6 / 7.9 |
| 100 % | 2 | 61.1 % | 35,499 | 1,231.4 | 16,299 | PASS | 12.1 / 9.6 / 7.5 |
| 100 % | 3 | 61.7 % | 35,214 FAIL | 1,207.4 | 16,234 | FAIL | 23.0 / 6.6 / 7.0 |
| 130 % | 1 | 61.5 % (44.4) | 41,367 FAIL | 1,366.6 FAIL | 24,697 FAIL | FAIL | 20.1 / 7.9 / 5.9 |
| 130 % | 2 | 61.0 % | 41,324 FAIL | 1,375.3 FAIL | 24,656 FAIL | FAIL | 12.7 / 6.8 / 5.6 |
| 130 % | 3 | 62.0 % | 41,458 FAIL | 1,390.1 FAIL | 24,746 | FAIL | 14.7 / 5.9 / 5.5 |

The gate fails: one seed of six passes, as in 2b (a different one). At 100 % the misses are travel time by 8.3 s
in one seed and completions by 190 in another; at 130 % completions miss by 164 to 298 trips (2b: 141 and 336),
travel time by 6 to 30 s (2b: 2 and 21) and vehicle-hours by 17 and 58 in two seeds. The arrivals after 08:15
are as in 2b (130 %: 7,081 to 7,166, 7,097 to 7,310, 6,821 to 6,958), the trips on the road at 09:00 the same
(7,025 to 7,772 at 100 %, 14,194 to 14,244 at 130 %), and the free-flow time entering the cell tier after 08:30
is still 18 to 20 % short (660 to 680 vehicle-hours against 812 to 835). Oscillation of the cut roads' flows:
0.72 to 0.81 of the reference's at 100 %, 0.63 to 0.67 at 130 % (2b: 0.74 to 0.77, 0.57 to 0.64). Heap 1.7 to
2.2 GB and rss 3.9 to 7.6 GB at 08:00, at most 8.0 GB (seed 2, 130 %).

Speed is lower than 2b's: x6.6 to x9.6 at 08:00 at 100 % (2b: x10.7 to x11.9), x5.9 to x7.9 at 130 % (x6.9 to
x8.3); the median step at 08:00 is 7.9 to 12.6 ms against 6.3 to 11.1. Seed 1 lost 5 % at 130 % and 20 % at 100 %; the extra
due checks' route searches are the likely cost, not profiled, and the rest of the spread may be other jobs.

**What still fails.** The change gives the cars off the lanes the reference's reroutes, and the totals did not
move: the routes are not why the cell tier drains. Its jammed cells let out too much: a cell's exits run at the
most their roads let out in the references and its roads share the cell's delay evenly, while the reference's
worst cells hold their jam for an hour at less and send their cars round inside. Slower exits bring the late
arrivals down and cost the early travel time (attempts 5 and 6). The next round needs a rate that falls
as the cell fills (the jammed cell's own outflow curve, from the references' cells 47, 48, 50, 18 and 9) rather
than one rate per exit.

**Memory.** The rss of 7.5 to 8.1 GB is seed 2's, at both demands, and the reference's too (7.5 and 7.8 GB at
100 and 130 % without cells): the heap jumps from 1.7 to 3.9 to 4.6 GB at about 07:40 and is back at 1.5
to 2.0 GB five minutes later; the process keeps the pages. Not the cells, not a leak (after it the heap
grows as in the other seeds), not the trace (a run without it, seed 2 at 100 % to 07:45, jumps the same:
heap 1.5 to 4.3 GB, rss 4.7 to 7.5 GB). Sampled from 07:39 for 90 s, the jump is a burst of parking
choices: over 60 GB allocated, 17.2 GB in `noRoadPath` and 14.1 GB in `route`
(src/routing/index.ts), 8.1 GB `shuffled` and 7.7 GB `hasFreeSpace` (src/sim/parking.ts), 5.8 GB in the
re-choice's route callback (src/sim/engine.ts) and 5.7 GB `choose`.

**Contract changes (2c).** The rerouter's `takeDue(id)` and `replanned(id)` (its off-lane marks exist only
with the sample cells pass); `cellCounts().reroutes` now counts queued cars' switches with the records'.
`bench/cells-fit.ts` takes `--exit-peak` (default 1, as before) and logs the queue share.

### 12.3 Step 2 of the owner's plan: the roads' rates (2026-12-19)

On 6656935d (phases 3b and 5 merged), branch claude/traffic-cells-s2. The owner's rule replaced the rate
of every road in the calibration (cell exits and the queue tier alike); g is refitted. Everything here
is fitted on reference seeds 1 and 2 (100 and 130 %) and checked on seed 3. Three seeds can show large
errors, not small ones.

**The rule** (`bench/cells-fit.ts`). (1) A road's fitted rate is the cars it let out over the time of
its saturated 5-minute bins, if it has three or more. Saturated: without a signal, a car waited at the
road's end throughout the bin; with one, cars were still waiting at the end of every green; and in both
the roads it leads to had room (under one stopped car a lane near their own end). The trace logs only
each road's mean number of cars under 0.5 m/s within 50 m of its end, not signal phases or any car's
wait, so the test is: that mean at one or more a lane in the bin and in the bins either side
(necessary, not sufficient), and at a signal above the queue of an approach that just clears at each
green, q R / 2 a lane (q its flow, R its red from the compiled program), capped at 5 (the 50 m hold
about 6.7 stopped cars). (2) With fewer saturated bins: the rate of an isolated junction of its kind,
flooded in the micro engine (`bench/cells-junctions.ts`), at the flow the references put on the roads
it conflicts with there (07:30 to 08:30). (3) Never below the most it carried in any 15 minutes in the
references or in phase 5's micro propagation runs (those log only the roads entered from another
cell; such a road's floor also floors its one road in, where it has one). `queueDischarge` is 1.

**The isolated junctions** (one lane each way, 50 km/h, the flooded approach 70 % straight on and 15 %
to each side arm, three seeds; cars/h by the flow on the other arms):

| kind | 0 | 200 | 400 | 600 | 800 |
|---|---|---|---|---|---|
| none (one road in) and major street | 1,717 | | | | |
| uncontrolled, four arms | 1,717 | 1,469 | 1,263 | 1,053 | 917 |
| yield | 1,716 | 1,319 | 1,005 | 805 | 660 |
| stop | 572 | 504 | 423 | 371 | 312 |
| signal, four arms (300 / 900) | | | 1,107 at 300 | | 834 at 900 |
| signal, three arms (300 / 900) | | | 1,154 at 300 | | 837 at 900 |

The signals run the program the import gives a signal without one. With every car straight on no rate
differs by more than 1 %: these turns add no conflict the queue waits for. Stop at 400 misses the
doubled-feed test by 3 %. One rate a type
is not enough: the rate halves or worse over the cross traffic the references show (median conflicting
flow 0 at uncontrolled exits, 230 at major streets, 300 at yield, 280 at stop, 560 round a four-arm
signal). The major street is not flooded (the minor legs' cars cannot cross it, so the harness finds the
case starved); it takes the plain node's rate.

**What the rule gives.** Of 36,736 roads 36,432 take the junction rate, 300 the floor and 4 their
saturated rate. Every road with three saturated bins but four let out less in them than in its busiest
15 minutes: its saturated rate is 0.06 to 0.31 of its junction's flooded rate (medians by kind;
stop 0.72), and over the six references it falls as the queue it needs grows (one stopped car a lane:
about 265 cars/h a lane at the median, five: 112 to 138). Those bins are roads held by what is past them, not roads discharging, so
the floor decides them. The seed-3 check of the saturated rates, for the record (roads saturated in
both): at 130 %, 148 roads, fitted over checked -1 at 5, 25, 50, 75 and 95 %: -42, -14, -1, +11, +83 %
(the median error 12 %); at 100 %, 65 roads, -20, -8, 0, +8, +53 % (8 %). Seed 3's own 15-minute flows
exceed the floors fitted on seeds 1 and 2 on 83 roads (by up to 60 %).

**What went up and down** (against the committed calibration, weighted by the roads' flow 07:30 to
08:30): of 1,203 exit roads 1,170 went up (96 % of their flow) and 33 down; the flow-weighted geometric
mean of new over old is 1.99 (junction rates 2.06, floors 0.83). By kind: uncontrolled 2.04, plain
nodes 2.24, major streets 2.02, three-arm signals 1.87, four-arm signals 1.62, yield 1.23, stop 0.72
(all six down). The queue tier's fitted roads (their rate before x 0.8 on a cell's road): 2,384 cell
roads, 95 % of their flow up, x 2.34; 105 corridor roads x 1.71. The known roads: r:20899 (cell 45's
exit, 1 lane) 687 to 1,717 cars/h; the references carried at most 324 in 15 minutes and never stopped a
car there, the propagation runs 948 (79 every 5 minutes, read on r:20901, whose only road in it is; they
logged no queues, so that flow, equal to the demand, is only a lower limit). r:48168 and r:2585 (cell 91,
1 lane): 452 and 446 (362 and 357 in the queue tier) to 1,717; the references carried at most 396 and
364 in 15 minutes (the propagation runs did not log either road). No new rate is below what full detail
passed there.

**g.** A through crossing now leaves out its share of the time cars stood at its cell's exit roads (the
cell model holds that time in its exit FIFOs): 2.44 % of the through crossings' time (1,012 of 41,476
vehicle-hours), their time over free flow 2.252 to 2.197; by cell 0, 0.6 and 2.7 % at the quartiles, at
most 12.5 % (cell 17) and 10.5 % (37). The generic g0 falls from 1.154 to 1.102.

**The run** (130 %, seed 3, every cell coarse: a focus box outside the region, no micro cell and no ring;
404 roads by the airside stay in the lanes, the corridor as queues; x 11.7 at 08:00). Against reference
seed 3: 47,696 completions against 40,139 (+7,557, +18.8 %; the latest focus run, cand-c, +1,319),
travel time 1,321.5 s against 1,345.6, 21,373 vehicle-hours against 25,043, and 8,555 cars on the road
at 09:00 against 15,714. Cars held in the ten jammed cells by quarter hour from 07:00, reference / run:
237/231, 407/390, 862/790, 1,526/1,518, 2,025/2,367, 2,807/3,146, 3,056/3,024, 3,078/2,451. Cells 47,
18, 39, 126, 48, 9 and 50 drain from 08:15 as before (47 at 09:00: 84 against 397); 90, 17 and 37 hold
more than the reference (90: 678 against 540, 17: 680 against 383, 37: 584 against 230), behind exit
queues of 188 (r:3124), 528 (r:42658) and 364 (r:26153) records at 09:00 whose way on has no room
(r:42658 lets out 604 cars/h of its 917). Delay at the three roads: none at r:20899 and at r:23327
(cell 91's exit) in either run; r:48168 and r:2585 lie inside cell 91, where the cell tier has no
road's delay (it is in the cell's g); the reference stops cars 8 to 22 s on r:48168 and 18 s on r:2585
from 08:00 to 08:30. Higher rates let the coarse region empty faster; under the owner's rule that is not
corrected here (holding the jams is step 3's).

A first all-coarse run under the first version of this step (seed 1, rates fitted on all six
references, straight-on junctions, no floors, `queueDischarge` 0.8) gave +6,126 completions (+15.1 %)
and 10.7 % fewer vehicle-hours than reference seed 1; it is superseded.

**Contract changes (step 2).** `DEFAULT_CELL_PARAMS.queueDischarge` 0.8 to 1. The calibration has a rate
for every road (397 KB; generic a lane 971 at a signal, 1,717 otherwise, for roads it does not know).
`engine.probe()` has `recordWaiting` and `recordWaitRoad` (the cell model's `waitRoad`); the trace logs
`exitQueuesBy5Min` (records waiting at each exit road). `bench/cells-fit.ts` drops `--exit-queue`,
`--exit-bins`, `--exit-quantile`, `--exit-peak` and `--generic-quantile` and takes `--sustain-queue`,
`--sustain-room`, `--sustain-bins`, `--signal-cap`, `--junctions`, `--junction-turns`, `--floor-runs`,
`--exit-wait`, `--check`, `--compare` and `--show`. New: `bench/cells-junctions.ts` and its cases in
`bench/capacity/cells-junctions.ts`.

### 12.4 Step 3: the ten jammed cells micro (2026-12-19)

One run on 26ef3c1d with 12.3's rates and g: 130 %, seed 3, 07:00 to 09:00; cells 90, 47, 17, 18, 37,
39, 126, 48, 9 and 50 micro from 07:00 (`CellParams.pinned`), no ring round them (`ring` 0; the code
does not need one), every other cell coarse (a focus box outside the region), the corridor as queues:
10 micro cells of 129, 3,857 roads in the lanes, 779 queue roads. The bench lock was held for the run;
jobs of other agents outside the lock cannot be ruled out.

**Against reference seed 3:** 45,316 completions against 40,139 (+5,177, +12.9 %), travel time 1,358.0
s against 1,345.6, 22,678 vehicle-hours against 25,043, 10,928 cars on the road at 09:00 against
15,714. The latest earlier run of seed 3 (cand-c, phase 2c's focus run) completed 1,319 more than the
reference, so the step's mark (under 660) is missed by far; 12.3's all-coarse run completed 7,557 more.
The surplus ends outside the ten: arrivals there 32,660 against 27,666 (most in cells 69, +900, and 82,
+669); in the ten 8,179 against 7,914.

**The ten cells hold their jam as a group.** Cars held by quarter hour from 07:00, reference / run:
237/235, 407/405, 862/849, 1,526/1,524, 2,025/2,184, 2,807/2,674, 3,056/3,001, 3,078/3,132. Cell by
cell at 08:45 to 09:00: 90 541 (reference 540), 47 270 (397), 17 361 (383), 18 417 (304), 37 395 (230),
39 450 (272), 126 391 (424), 48 88 (167), 9 159 (209), 50 60 (151). Their share of all cars on the
road: 12 % at 08:00 (reference 11 %), 29 % at 08:45 (20 %), as the rest of the region empties faster.
Cars entering the ten from other cells by quarter hour, reference / run: 1,630/1,619, 2,699/2,686,
4,443/4,367, 5,609/5,692, 5,966/6,149, 5,711/5,913, 5,414/5,329, 3,062/2,626 (crossings still open at
09:00 are not written, so the last quarter undercounts in both). Cell 90 takes 182, 258 and 162 more
from 08:00 to 08:45, cell 126 196 and 273 fewer from 08:15, cell 47 127 more at 08:00 and 141 fewer
at 08:30.

**Speed:** x 16.8 at 07:30, x 8.1 at 08:00, x 3.8 at 08:30 (the median step 21.5 ms), x 11.0 at 09:00.
The target of x 10 is missed in every 5 minutes from 07:50 to 08:55 (x 3.5 at the slowest, 08:25).

**Contract change (step 3).** `CellParams.pinned` (default none): cells micro whatever the focus.

### 12.5 The saved-data check after step 3 (2026-12-19)

The owner held step 4 back: 12.3's rates stay on this branch and are not the default, and no region
run is made until he approves one. This check reads the saved runs only: the references of 130 %
(seeds 1 to 3), 12.4's run (pinned-a-d130-s3) and 12.3's all-coarse run (coarse-b-d130-s3). Scripts:
`bench/cells-missing.ts` (part 1), `bench/cells-replay.ts` (parts 2 and 3), and `--timers` in
`bench/sim-speed.ts` (part 4). Where the owner's numbers differ from the logs, the logs are quoted.

**1. The missing cars.** At 09:00 the reference has 15,714 cars on the road and 12.4's run 10,927
(4,787 fewer; the owner's "about 4,800" holds). On the cells' and the corridor's roads in the last 5
minutes: 16,344 against 11,748. By tier of the run: the coarse cells 11,009 against 7,086 (3,924
short), the ten micro cells 2,933 against 3,015 (82 over), the corridor's queue roads 2,401 against
1,646 (755 short). The largest gaps by cell: the corridor 755, cells 79 528, 72 425, 78 422, 60 381,
81 311, 75 285, 91 280, 67 271, 82 231, 77 229, 71 214: the cells on the way to 82 (15.4's path runs
86, 91, 70, 72, 80, 79, 78, 82). 1,583 trips end in cells 69 and 82 in the run and have not ended by
09:00 in the reference. Where the reference has them then (the cell after the last one it finished,
on the run's path; the trace writes a crossing only when it ends): 105 not departed (at their origin);
768 in coarse cells of the run, 202 of them in their destination cell (82 141, 69 61), the rest on
the way (78 94, 70 93, 67 57, 81 44, 72 38, 60 38, 91 26, ...); 141 in the ten micro cells (cell 90
132); 14 in the corridor; 10 in their first cell. 544 (34 %) cannot be placed: the cell the reference
last finished is not on the run's path (79 83, 81 48, 91 47, 72 35, 71 32, 92 28, 68 22, 80 22, ...),
so the cell after it is not known. Parking again for 69 and 82: in the reference a crossing that ends
a trip in 69 takes 1.18 to 1.91 times free flow by quarter of entry, a through crossing 1.53 to 2.53;
in 82 2.91 to 4.55 against 2.87 to 5.65 from 07:30. The cars ending there are no slower than those
passing, so nothing points to a parking search holding them; the 202 in their destination cell have
been there 2, 7 and 15 minutes (quartiles). The run lets more into 82 (crossings ending a trip there
by quarter of entry, 07:45 to 08:45: 216, 233, 278, 271 against 153, 168, 107, 109) and passes them at
2.2 to 2.5 times free flow (the reference 3.5 to 4.6). The search time itself is not in the trace.

**2. How each cell behaves.** Per cell and 5 minutes of each reference: cars held (the trace's
accumulation), outflow (crossings ending in the bin: cars leaving plus trips ending), slowdown (the
bin's car-seconds of finished crossings over the free-flow time they covered in it, pro rata of their
time). The finished crossings cover all of a typical cell's car-seconds to 08:55; in the jammed cells
the worst covers 0.87 to 0.90 at 08:30, 0.61 to 0.71 at 08:45, 0.29 to 0.33 at 08:55 and 0.11 to 0.13
at 09:00. The slowdown counts only bins covered 90 %; the slowdown the outflow implies (car-seconds
over the free-flow time of the crossings ending in the bin, which needs no open crossing) is 0.92 to
1.30 times it (deciles 1 and 9) where both are known, but it is biased upwards while a cell fills (the
outflow lags), and g fitted on it runs away in every replay, so it is shown, not used. The plot
(outflow against cars held, filling and emptying apart, every chosen cell, the current g and the
refitted one) is `replay-b/outflow.html` in the scratch outputs.

The owner's claim holds: the generic curve (g0 1.1527, a 57.98, b 1.25) gives n / g(n) of 68.1 at 390
cars of a 25 lane-km cell (its peak, 393), 64.8 at 780 (-4.8 %) and 58.2 at 1,500. The references
fall further, but not far: the jammed cells' outflow (15 minutes smoothed, to 08:45) at their most
cars held is 1 to 24 % under their peak (cell 90 -15, -16 and -24 % on seeds 1 to 3, 82 -13 to -22 %,
50 -8 to -22 %, 37 -1 to -6 %, 9 -1 to -5 %), at 6 to 17 % of their storage. The slowdown refitted
on seeds 1 to 2 pooled over every cell is g0 1.07, a 61.8, b 1.25: the generic curve's shape again.
Filling and emptying do not differ clearly: in the jammed cells the slowdown over the refitted curve
is 0.97 filling and 1.01 emptying (held-weighted geometric mean), and the current curves give 1.10
and 0.98 of the outflow at the cars held (B's 1.03 and 0.98): the emptying cells let out slightly
more, not less, than the curve, so there is no slower recovery to model. Version D is not justified.

**3. One cell at a time.** `bench/cells-replay.ts` runs one coarse cell alone on seed 3's saved
crossings into it (entry time, free-flow time, whether the trip ends there, the cell it goes on to);
the crossings open at 09:00 are estimated from the change in cars held and drawn like the ones before
08:00 by free-flow time. The model as in `src/sim/cells.ts`: records go on at 1 / g(n), n set every
5 s, a due record ends its trip or joins its way on's FIFO (that way's exit roads' rates summed, 60 s
banked), cars enter only while the cell has room (0.3 of its storage), the way on always has room.
Fitted on seeds 1 to 2, tested on seed 3. Cells: the ten jammed, 69 and 82, and ten ordinary ones,
two from each fifth by lane metres, the least and most loaded at their peak: 30 (17.8 lane-km, peak
0.5 % of storage), 19 (16.3, 14.1 %), 128 (20.4, 0.9 %), 67 (21.6, 19.3 %), 7 (22.9, 0.8 %), 70 (22.7,
13.4 %), 109 (28.0, 0.6 %), 79 (28.0, 18.6 %), 113 (29.4, 0.2 %), 78 (30.3, 15.5 %).

Cars held, mean absolute error by quarter over the mean held / the last quarter's held over the
reference's -1 (mean, range) / outflow's absolute error to 08:45:

| | ten jammed | 69 and 82 | ten ordinary |
| --- | --- | --- | --- |
| A, current model | 32 % / -31 % (-79 to 15) / 11 % | 23 % / 21 % (1 to 41) / 13 % | 21 % / -26 % (-61 to 7) / 7 % |
| B, g refitted, b 1 or 1.25 | 27 % / -26 % (-68 to 5) / 9 % | 17 % / 7 % (-5 to 18) / 12 % | 25 % / -9 % (-49 to 100) / 6 % |
| B, b up to 4 | 44 % / 44 % (-68 to 334) / 11 % | 17 % / 7 % / 12 % | 25 % / -9 % / 6 % |
| C, B + congested rate a way | 37 % / -4 % (-54 to 101) / 10 % | 52 % / 66 % (18 to 115) / 13 % | 28 % / -1 % (-49 to 168) / 7 % |
| D, C + slow recovery (900 s) | 39 % / 20 % (-17 to 102) / 9 % | 55 % / 72 % (26 to 118) / 12 % | 28 % / 11 % (-32 to 176) / 7 % |

A steeper curve (b 2 to 2.5 in cells 39, 50 and 69 when allowed) runs away in 39 and 50 once the
cell holds more than its fit saw (39: 1,055 held at 09:00 against 272, outflow down to 100 a quarter): with the saved
arrivals fixed, a falling outflow fills the cell without end, where the reference's spill back and
slow the cells before it. C's rate (the exit roads' cars out in the bins with a car a lane stopped at
their ends) carries the jam beyond the cell, and it brings it back to a cell whose way on has room:
82 holds 760 at 08:45 to 09:00 against 354. Cell by cell, B against the reference at 08:45 to 09:00 (A's in
brackets): 90 172 / 540 (598), 47 359 / 397 (302), 17 404 / 383 (80), 18 182 / 304 (187), 37 212 /
230 (115), 39 249 / 272 (223), 126 338 / 424 (284), 48 77 / 167 (82), 9 170 / 209 (241), 50 92 / 151
(94), 69 128 / 108 (153), 82 336 / 354 (357); ordinary 19 216 / 282 (132), 67 302 / 515 (288), 70 643
/ 321 (126), 78 260 / 507 (219), 79 317 / 603 (358), the five quiet cells within a few cars. B slows
two ordinary cells (70: 324 held at 07:30 against 157; 67 twice the reference to 07:30, its own g0
3.2). Every version empties the jammed cells too fast in the last half hour (their
outflow 08:30 to 09:00 above the reference's in 90, 18, 67, 78 and 79): the reference's late jam
is held by the cells after it, which a single cell with free ways on cannot show.

**Recommendation: B with b 1 or 1.25.** It is the simplest that keeps the most: better than A on the
jammed cells (held error 27 against 32 %, the last quarter -26 against -31 %) and on 69 and 82 (17
against 23 %, +7 against +21 %), the ordinary cells' outflow as A's (6 against 7 %), at the cost of
cells 70 and 67 early. It does not keep the late jams; nothing tested here does without running away
elsewhere. Its calibration (A's exit rates, B's g as a table on the records up to each cell's
storage, the pooled curve as the generic one) is written by `--calibration-out`
(`s2/b125.calibration.json`).

**4. The all-coarse speed.** 12.3's all-coarse run at 08:00: x 11.73, the median step 5.47 ms, 12,572
cars driving of which 9,731 records (103 waiting), so about 2,840 in the lanes, the queue tier or in
lots; the reference 38.6 ms with 12,991, 12.4's run 9.23 ms with 4,453 not records. No profile of an
all-coarse run exists: the saved ones (phase 2, `prof-r2` 08:00 and `prof-x4` 07:45) are focus runs
with 24 micro cells, where the step went to `resolve` 23 to 26 %, `spawn` 7.5 to 8.8 % (and, as self
time, `prepareTravel` 8 to 10 %, the walk routes 4 to 5 %), the airside give-way 8 to 9 %, the queue tier 7 to 8 %, signals 4 %, parking 2 to 2.5 %, walkers 2.4 %, rerouting 1 %, the cells
under 1 %, the profiler itself about 20 %. `--timers` now logs each 5 minutes the step's phases in ms a
simulated second (`STEP_PHASES` in `src/sim/engine.ts`: signals, airside and rail, persons, walkers,
buses, spawn, reroute, lanes, queue tier, cells, parking, gridlock and checks, link costs) and a census
of the vehicles: records, queue tier, buses, in lots, and the lane cars by their cell's tier and
whether they are on their route's first road, last road or between. The timers only read the clock:
a 10-minute run of the region (130 %, seed 3, focus) gives the same three hashes with and without
them (1352247683, 2784758804, 3544689008). In that run, 07:05 and 07:10: spawn 48.5 and 8.0 ms a
simulated second, persons 11.7 and 3.9, lanes 6.5 and 6.4, signals 4.0 and 2.8, queue tier 1.2 and
2.0, parking 1.4 and 1.0, link costs 0.9, cells 0.7 and 1.1, reroute 0.3, buses 0. Departures (each
car's route and its first road in the lanes) are the likely cost at 08:00, the peak of departures; the
next run will say.

**Proposed region run (waits for the owner's approval):** all coarse, 130 %, seed 3, 07:00 to 09:00,
B's calibration (`s2/b125.calibration.json`), `queueDischarge` 0.8 as on the default branch, with
`--timers`, the trace and accuracy (`s2/coarse3.sh c <calibration> 3 '{"queueDischarge":0.8}'`).

**Contract changes:** none. `STEP_PHASES` and `StepTimers` are new exports of `src/sim/engine.ts`, and
the engine reads `globalThis.__stepTimers` (a bench's clock and its phases' slots) once a step call.

### 12.6 The approved run, the car counts, and spillback (2026-12-19)

**The run.** All coarse, 130 %, seed 3, 07:00 to 09:00, with `--timers`, the bench lock held
throughout, on 9495814c (coarse-d-d130-s3, 9.8 minutes of wall). Its calibration,
`fixtures/projects/luebeck-region/cells-calibration-b125.json`, is the branch's calibration
(12.3's discharge: every road rated by the owner's rule, generic 971 / 1,717 veh/h a lane) with g and
the generic curve replaced by 12.5's B (77 cells' own tables, the pooled curve g0 1.0725, a 61.83,
b 1.25 for the others); `queueDischarge` 1. Against reference seed 3 and 12.3's all-coarse run
(coarse-b, the same rates, 12.3's g), trips arrived by 09:00 (the count of 12.3 and 12.4): reference
40,139, coarse-b 47,696 (+7,557), this run 45,108 (+4,969). The run log's `completed 41059` is the
engine's own count, not this one. Trips departed: 55,853, 56,250 and 56,070. On the road at 09:00:
15,714, 8,555 and 10,962; mean travel time 1,345.6, 1,321.5 and 1,389.0 s; vehicle-hours to 09:00
25,043, 21,373 and 23,208. The extra trips fall by 2,588 against coarse-b, more than the 1,000 that
would mark the slowdown curve as not the main lever. The curve is a lever, though most of the surplus
stays. The ten jammed cells hold 2,990 in the last quarter (reference 3,078, coarse-b 2,451), but
not cell by cell: 90 holds 1,057 (reference 540), 17 666 (383), 47 106 (397), 18 108 (304). This run
is a baseline for spillback, and nothing was tuned after it.

**Its timers** (ms of the step a simulated second; `cpu` the process's). At 08:00 (x 14.4, cpu
65.4): spawn 16.8 and persons 13.0 (the departures), lanes 7.0, queue tier 7.1, cells 4.7, signals
4.3, parking 3.0, walkers 2.7, link costs 0.9, airside and rail 0.6, reroute 0.2. Census at 08:00:
10,078 records (101 waiting at exits), 2,556 in the queue tier, in the lanes 192 on their first road
in a coarse cell, 107 on their last, 92 between, 25 on corridor roads, 28 in lots. The slowest 5
minutes, 08:25 to 08:30 (x 7.75, cpu 118.4): spawn 17.5, persons 13.8, queue tier 29.5, lanes
15.2, walkers 10.0, signals 9.6, cells 9.1, parking 4.9; 13,652 records (577 waiting) and 3,885 in
the queue tier. Every phase but spawn is about twice its 08:00 cost there (signals too, whose work
does not change), so part of that slowness was likely the machine; the queue tier, four times, grew
with its cars. The departures' worst: 07:45 to 07:55 (x 10.3 and 10.7), spawn 46.0 and 38.8, with
single steps of 1.9 and 4.9 s all in spawn (07:51, 07:53; 16 steps over 300 ms in the run, 14 of
them spawn). The timers cost nothing to the hashes (12.5).

**The car counts by place.** No car is counted twice: the trace puts each car on one road, and each
road is in one cell or the corridor (no road is in two). The rows of 12.5 add up to more than the
cars on the road because they are the last 5-minute bin's mean (08:57:30) while the roads empty
fast (the reference's sum falls 17,510 to 16,344 from one bin to the next, the trips' arrivals 2,132
against 604 departures in the last bin). The count at 09:00, the last mean plus half the change from
the bin before, matches the trips departed and not arrived to within 50:

| At 09:00 | reference | pinned-a (12.4) | coarse-b (12.3) | coarse-d (this run) |
| --- | --- | --- | --- | --- |
| trips on the road | 15,714 | 10,927 | 8,554 | 10,962 |
| sum of the rows | 15,760 | 10,950 | 8,570 | 10,992 |
| coarse cells | 10,683 (all: 13,528) | 6,613 | 7,172 | 8,650 |
| the ten micro cells | 2,844 | 2,920 | coarse | coarse |
| corridor queue roads | 2,233 | 1,418 | 1,398 | 2,341 |

(The reference's rows by 12.4's tiers; against an all-coarse run its coarse cells are all 129.
coarse-b's 8,554 against 8,555 above: a trip that arrives at 09:00 exactly.)
Parked cars are not on the roads, and a car searching for a space is on one road like any other.

**Spillback: the proposal.** The jams 12.5 could not keep are held, in the reference, by the cells
after them: a cell whose roads fill takes fewer cars in, and the cars it cannot take wait in the
cell before, which then fills in turn. The cells model has only room at 30 % of storage
(`jamShare`), which the jammed cells never reach (they sit at 6 to 17 %). Proposed:

- Each cell has a supply, the cars it takes in a 5 minutes: sigma(n) = A max(floor, 1 - n / (xj
  storage)), n its cars. A is the most it took in 5 minutes in the references; xj, the share of its
  storage at which it would take none, is fitted per cell on the bins in which cars waited to enter
  it (the stopped cars near the ends of its entry roads at least twice their 07:00 to 07:30 mean and
  at least 10), where the entries are the supply and not the demand. Entries need no open crossing:
  the change in cars held plus the crossings ended, less the trips that began there. Cells with
  fewer than 6 such bins take the median xj.
- A record due out of its cell takes its way's FIFO as now; its head leaves at the way's rate (12.3's
  rates) only while the next cell's supply has a car in hand (banked like the exits', 60 s). One that
  cannot go waits there and counts in its cell. Records for other ways pass it, as now.
- A departure enters its cell as now (its first road is in the lanes); a car from the queue tier or a
  micro cell into a coarse cell waits for the supply on its road as at a full lane.
- The floor (0.05 of A) keeps a full cell taking a car now and then: without it a loop of full cells
  whose cars all wait for the next would stand for ever.
- g stays B's; version C's congested rates are not used (they hold the downstream jam already).

**The chain test** (`bench/cells-chain.ts`; no city to compile, the cells index and the traces only).
The chain is cell 82 and the cells the data show leading into it: 81 and 78 into 82, 79 and 77 into
those, 80, 72 and 67 behind them (flows of 300 to 1,800 crossings each in seed 3). 60, 75 and 91,
also among the largest gaps, are not on this chain. Every car comes into the chain when seed 3 has
it come in, and goes on along its finished crossings, then for a trip still on the road at 09:00
along the rest of its path in coarse-b, coarse-d or pinned-a (8,086 trips), or else a walk on the
reference's own crossings out of its last cell (7,348; 259 cannot be placed). Fitted on seeds 1 to
2: xj for 19 cells (quartiles 0.31, 0.39, 0.42; the others 0.39), so the supply at 6 % of storage is
0.85 A and at 17 % 0.56 A. In the chain, xj 0.26 to 0.59 (77 takes the median).

Cars held in the chain in the last quarter, against seed 3's 3,134: B (any cell takes every car)
2,312 (-26 %), the mean absolute error by quarter 29 %; with the supply 2,499 (-20 %), 19 %. By cell
with the supply, the last quarter against the reference: 82 359 / 354, 81 317 / 339, 79 659 / 603,
78 464 / 507, 80 260 / 152, 72 122 / 403, 67 169 / 515, 77 148 / 262. The four cells nearest 82 hold
within 10 %; the cells at the chain's upstream end (72, 67, 77) still empty, their ways out to cells
outside the chain (70, 71, 76) being free. **The pass mark (within 15 % for the chain) is missed
(-20 %).** The ordinary cells run alone with their own supply are no worse than with B: the mean
error by quarter is the same or lower in nine of ten (67: 32 % against 30 %), and cell 70, which B
overfills (826 held against 321 at 09:00), holds 317 with the supply (738 cars waiting to enter).
As a sensitivity only, not a fit: xj halved puts the chain at +4 % but keeps 1,372 cars waiting
outside it and empties cell 70 to -35 %.

**Gridlock.** Three cells in a loop, each holding the cars at which its supply is nothing (450, 15 %
of 3,000), all due and waiting for the next cell, each with one or two cells of the loop left before
its way out: without the floor no car moves in two hours (450/450/450 every quarter). With the floor
0.05 each takes a car about every 40 s, those due out leave by their own way, the cells fall below
full and take more: 440, 429, 416, 395, 361, 308, 218 and 0 by quarter, all 1,350 out in two hours.

**Proposed next step (not run):** the supply in `src/sim/cells.ts` behind a `CellParams` option
(default off, the hashes unchanged), with xj and A in the calibration, then the same all-coarse run
as this one for comparison. That is a contract change in `src/schema` (one optional field), to be
approved first.

### 12.7 Spillback in the engine (standing plan, Track 1, 2026-12-19)

The standing plan (`docs/decisions/2026-12-19-traffic-cells-standing-plan.md`) approves the change.
Two `CellParams`: `spillback` (default off) and `spillbackFloor` (0.05). The cells' calibration may
carry `supply: { peak, xj }` by cell; with `spillback` on and no supply the engine stops with an error.
The values are 12.6's, fitted on seeds 1 and 2 at 130 % (not the halved xj, nothing from seed 3):
`fixtures/projects/luebeck-region/cells-calibration-spill.json` is `cells-calibration-b125.json` (B's g,
step 2's rates) with the supply added; 110 cells take the median xj, 0.388.

- Each cell banks its supply, A max(floor, 1 - n / (xj storage)) cars a 5 minutes, set at each tick of
  its clock (5 s) as g is, up to 60 s of supply and at least one car; the bank starts empty.
- A car comes into a coarse cell from a road of another cell or of the corridor, whether it is a
  record at its exit, at the head of a queue or on the lanes at its line, only while the cell has room
  (as before) and a car in its bank; it takes one. A car from its own cell's road (a departure's first
  road) takes none, as in the fit. One that cannot go waits where it is, a record counting in its cell.
- Off, no bank exists and every check is the room check as before; the hash places are unchanged.

`tests/sim/cells-spillback.test.ts`: the loop of 12.6 in the cell model itself. Without the floor all
1,350 cars stay for 3 h; with 0.05 the cells hold 1,287, 924 and 0 at 30, 60 and 90 minutes, and every
car leaves by its own way.

### 12.8 Track 1, step 3: all coarse, 130 %, seed 3, with spillback (2026-12-19)

Run 2 of the plan's ledger: `coarse-spill-d130-s3`, at 525cf612, `{"spillback":true}`,
`cells-calibration-spill.json`, timers on, otherwise as `coarse-d-d130-s3` (12.6). Against
`ref-d130-s3`, with coarse-d (B, no spillback) for comparison:

| | reference | coarse-d | spillback |
|---|---|---|---|
| completed by 09:00 | 40,139 | 45,108 (+12.4 %) | 43,056 (+2,917, +7.3 %) |
| travel time, mean | 1,345.6 s | 1,389.0 s | 1,409.2 s |
| vehicle-hours to 09:00 | 25,043 | 23,208 | 24,064 (-3.9 %) |
| ten jammed cells, held, last quarter | 3,078 | 2,990 | 2,755 |
| of them within 30 % | | 0 of 10 | 3 of 10 |

By cell, last quarter, run / reference: 90 714 / 540 (+32 %), 47 287 / 397 (-28 %), 17 519 / 383
(+36 %), 18 231 / 304 (-24 %), 37 412 / 230 (+79 %), 39 299 / 272 (+10 %), 126 70 / 424 (-83 %), 48
86 / 167 (-49 %), 9 85 / 209 (-59 %), 50 51 / 151 (-66 %). Spillback moves cell 90 from twice the
reference to a third over and fills 47 and 18 to within 30 %; 126, 48, 9 and 50 stay nearly empty
and 37 and 17 too full. **Both targets missed: +7.3 % (target within 5 %), 3 of 10 cells (target 7).**

No lasting lock-up: records waiting at their exits peak at 1,801 and are 1,444 at 09:00
while the records fall from 14,446 (08:30) to 9,969; 7 cars were respawned as gridlocked (coarse-d
none). Speed: x10.95 at the slowest 5 minutes (07:45 to 07:50), x13.9 at 08:00; phases at 09:00 in
ms per simulated second: queue tier 5.95, cells 4.14, lanes 3.24, signals 3.1, persons 2.66, spawn 2.55.

Where the extra trips are (`bench/cells-missing.ts`): they end in cells 69 and 82, which take in
more than the reference (trips ending in 69, 371 to 429 a quarter after 07:45 against about 300; in
82, 223 to 244 against 107 to 168). The coarse cells hold 3,397 fewer at 09:00 than the reference
(the corridor 410 more), the largest gaps 60 566, 79 476, 72 456, 126 405, 78 395, 91 315, 67 298, 81 285:
the cells upstream of 82 and 69, most with free ways out. The supply cannot hold those: their cars
leave as fast as their slowdown lets them. One correction fitted on seeds 1 and 2 alone was checked
and not run: the engine's fill is its records, the through cars, and the fit's the cars held, but
the through share is 0.976 at the median (0.90 at the 10th percentile), a change in xj of about 3 %.
No correction was made (decision log); the spillback version stays for steps 4 and 5.

### 12.9 Track 1, step 4: all coarse, 100 %, seed 3, with spillback (2026-12-19)

Run 3: `coarse-spill-d100-s3`, at 9ea8815e, as 12.8 at 100 %. Against `ref-d100-s3`: completed by 09:00
37,751 against 35,655 (+2,096, **+5.9 %, target within 3 % missed**); travel time 1,239.2 s against
1,213.1; vehicle-hours to 09:00 15,420 against 16,059 (-4.0 %). The extra arrivals come after 07:45
(+151 to +796 a quarter) and the trips on the road at 09:00 are 1,949 fewer, as at 130 %. The ten
jammed cells (those of 130 %) in the last quarter, run / reference: 90 359 / 297 (+21 %), 47 86 / 279
(-69 %), 17 332 / 304 (+9 %), 18 79 / 76 (+4 %), 37 205 / 209 (-2 %), 39 109 / 91 (+20 %), 126 44 / 74
(-41 %), 48 49 / 50 (-2 %), 9 22 / 61 (-64 %), 50 32 / 38 (-16 %): **7 of 10 within 30 % (target
met)**; all ten held 1,317 against 1,479. No lock-up: records waiting peak at 738 and fall after 08:30, none
respawned. Speed x15.8 at the slowest 5 minutes (07:50 to 07:55), x18.9 at 08:00.

### 12.10 Track 1, step 5: the final check, all coarse, 130 %, seed 4 (2026-12-19)

Run 1 of the ledger made the reference, `ref-d130-s4` (the engine, options and trace of seeds 1 to 3,
not looked at before this run): 39,920 trips completed by 09:00 (seed 3: 40,139). Run 4,
`coarse-spill-d130-s4` at 347fa34d, the version of 12.8 unchanged, once. Reported as it is:

- completed by 09:00 42,939 against 39,920: **+3,019, +7.6 % (target within 5 % missed)**; travel
  time 1,405.9 s against 1,344.9; vehicle-hours to 09:00 24,082 against 25,079 (-4.0 %); trips on the
  road at 09:00 12,969 against 15,835.
- the ten jammed cells in the last quarter, run / reference: 90 709 / 555 (+28 %), 47 194 / 344
  (-44 %), 17 516 / 368 (+40 %), 18 183 / 270 (-32 %), 37 528 / 271 (+95 %), 39 303 / 290 (+4 %), 126
  74 / 150 (-51 %), 48 61 / 72 (-15 %), 9 70 / 205 (-66 %), 50 69 / 107 (-36 %): **3 of 10 within 30 %
  (target 7 missed)**, all ten 2,706 against 2,632. The same cells miss as on seed 3: 37 and 17 too
  full, 47, 9 and 126 too empty.
- no lasting lock-up: records waiting peak at 1,678, 1,451 at 09:00; 9 cars respawned as gridlocked.
  Speed x11.6 at the slowest 5 minutes (08:15 to 08:20), x15.4 at 08:00.

The seed 3 and seed 4 results agree (+7.3 % and +7.6 %), so the error is the model's, not the seed's.

**For the product's label (all coarse, spillback on, 07:00 to 09:00, Lübeck region):** trips completed
by 09:00 are 6 to 8 % too many (+5.9 % at 100 % demand, +7.3 % and +7.6 % at 130 %), with the jam
built too little in the cells upstream of the busiest destinations; vehicle-hours about 4 % too few;
of the ten most jammed cells about a third hold within 30 % of full detail at 130 % (7 of 10 at
100 %), so a single cell's queue is indicative only.

## 13. Phase 4 result (2026-12-17)

**Compile split.** `compile` is now `compileNetwork` (validation to the lane network: nodes, roads,
lanes, movements, junction corners; local but for a halo) then `finishCompile` (zones, corridor
surfaces, parking, places, transit, rail, airside, walk; global). The zones and the corridor surfaces
moved to the second part: a restricted road's zone and a corridor's surface span more than a cell.
`src/network/cell-compile.ts` compiles a cell as a city of its own: its nodes, a halo of road rings
(whole junction units), the roads with both ends inside; it keeps its own nodes, the roads that end at
them, their lanes and the nodes' movements, renumbered to the whole compile's (the plan: each road's
first lane, each node's first movement). Joined, then `finishCompile`, the cells deep-equal the whole
compile (`firstDifference`: numbers by `Object.is`, typed arrays, maps, the corners kept beside the
nodes) on the region and the six hash places, at 25 and 5 lane-km; diagnostics equal as sets. Halos:
2 to 4 rings on the hash places, 2 to 3 on the region's 129 cells. The six hash places' engine hashes
are unchanged (`bench/hash-places.ts` before and after).

**Archive.** First written as the compiled city by cell (an index with everything but the lane
network, and a document per cell): for the region 642.6 MB of JSON, 138.4 MB gzipped, against the
archive's 51.6 MB (core 24.7, tiles 26). No halo is stored twice (a cell keeps only its own); the bytes
are the geometry. The index was 57.2 MB gzipped: parking 137 MB of JSON, lots 63, parking spaces 55,
connectors 31, strips 13. The cells were 81 MB gzipped: road surfaces, corridor surfaces and
references, lane normals and polylines, movement polylines, junction outlines. What the loader could
rebuild cheaply is little: the lanes' and movements' `cumulative` (about 5 %, bit-identical from the
polylines) and the corridor surfaces (about 11 %, rebuilt by `finishCompile`). So the archive keeps a
cell plan only, `cells/index.json.gz` (format 2): the plan, each cell's box and the road-level graph
(ends, length, free-flow time, lanes, saturation flow, road edges with their cheapest movement
penalty): 3.1 MB, 1.0 MB gzipped. `bench/bundled-cities.ts --cells luebeck-region` writes it from the
committed archive in 116 s (whole compile 31 s, halos 37 s, the cells and the check 42 s) and refuses a
plan whose cells differ from the whole compile. Not committed here: the lead decides.

**Load path.** The page compiles the region a cell at a time by the plan (first in turns on the page), the
cells round the walk detail's middle first, a task each, then the global steps; a city whose plan was
made for another `city.json` compiles whole, as before. A large place (one with a walk detail) opening
in 3D draws no 2D map: the map is built a slice a frame when 2D is first asked for (about 27 s on the
region, the 3D view hidden meanwhile). Its 3D view is built once the walk graph is in, beside the trips
and the engine's load, and the session takes it as built. Production build, headless Chromium on the
RTX 5070 (ANGLE D3D11), `?city=luebeck-region`, seconds:

| | first 3D frame | loading screen gone | clock running | download | compile | 2D map | walk | trips | post | engine (beside) | 3D build |
|---|---|---|---|---|---|---|---|---|---|---|---|
| before (lead) | 89 | | | 5.1 | 28.1 | 42.5 | 5.2 | 2.3 | | 11.4 | 12.3 |
| stored cells, read (1 run) | 40.0 | 39.2 | 43.6 | 5.8 | 8.2 (read) | 0 | 4.8 | 2.2 | 1.6 | 10.0 | 16.2 |
| plan, compiled by cell (2 runs) | 58.6, 59.1 | 57.9, 58.4 | 62.3, 62.8 | 4.1 | 28.8, 29.6 | 0 | 4.7 | 2.0 | 1.6 | 9.8 | 16.3, 15.9 |

The download for opening is still the whole archive (51.6 MB) plus the 1.0 MB plan: the core and every
tile are read before the city opens (`openProject`). Opening below it needs the tiles (context
features, 26 MB) read by view after the city opens, or the core split (its 124.5 MB of JSON: roads 47.8,
walk 27.5, places 27.1, parking 9.2, population 5.9). The compile by cell is the time the stored cells
saved (20 s); the cells are independent, so compiling them in workers would win most of it back
without the bytes.

**Compile in workers.** The page now compiles the cells in workers (`src/ui/cell-worker.ts`), as many
as the computer has cores but one, at most 12; each takes a run of cells by number (about as many
nodes as the others; the partition's numbers run through the city, so a run is a compact area) and
compiles it nearest the view first. A worker is sent only the part of the city its cells read
(`cellShare`: their halos' nodes, the roads between them, the walk links near each halo, the lots and
junction groups), 8.5 to 11.6 MB of JSON each, 115 MB for 12; the page cuts and writes them in 1.1 s,
a worker reads its share in about 45 ms. Each cell comes back by structured clone (187 MB in all for
the region, about 2 s to write in the workers and 2 s to read on the page, spread over the run), its
nodes' junction corners beside it. The whole reduced city (71.6 MB of JSON) in each of 16 workers
stalled the region's open in Chromium (no error; the tab's heap at 2.2 GB, probably the renderer's
shared heap limit); 6 workers with the whole city opened, which is why each now gets its share. The
cells take 4.2 to 5.4 s of wall time against 14.7 s summed on one core; the global steps
(`finishCompile`) stay on the page at 14.4 to 17.2 s, and are now the compile. Their profile on the
region (17.4 s): stall generation 6.8 s (lots placed in turn on a shared grid of occupied cells, and
`compileStrip` 3.1 s), visible parking 3.4 s, lot circulation 3 s, rail 1.5 s, stops 1.25 s, GC 2 s.
A compile well under 10 s needs those parking steps split by facility or by cell; not done here.

**Tiles after opening.** A sharded place's manifest may name one more member, `tiles/base.json`, with
what the compile reads of the tiles' content: the waterway lines (a rail bridge's clearance), every
car park's shape and the lots' exclusions (8.5 MB gzipped). The 2 km tiles keep the buildings and
other context features, and the roadside facilities' exclusions (91.5 MB of the 118 MB of parking
geometry JSON). `city.json` and its hash do not change. The page opens the place with the core and the
base, reads the 121 tiles while the roads compile (4.8 s), puts their content in place, and waits for
them before the roads stage ends (0 s on the local preview). Opened with the base only, the compile
deep-equals the whole compile of the city opened with every member, and the city after the join equals
it (`firstDifference` null, same hash); `bench/bundled-cities.ts --reshard <id>` rewrote the region's
archive so, and refuses to if `city.json`'s hash would change. The 3D view does not add the tiles as
they arrive, nearest the camera first: with the wait at 0 s it gains nothing here, but on a slow
network the roads stage would wait for them.

**Loading screen.** The opening's stage list is decided as it starts (a large place opening in 3D has
no 2D map stage), so it counts 1 to 5 throughout, not "2 / 6" then "3 / 5". The 2D map built on the
switch to 2D shows its box from the frame of the switch, and the box counts on through the details
(trees, street furniture, walk network) drawn after it. Until then the view showed 3D, hidden, so the
screen was blank for seconds after the box went.

Production build, headless Chromium on the RTX 5070 (ANGLE D3D11), `?city=luebeck-region`, seconds;
"download to open" is what the page fetched before the roads stage began:

| | first 3D frame | loading screen gone | clock running | download to open (MB) | download | roads | cells | finish | walk | trips | engine (beside) | 3D build |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| plan, compiled by cell (above) | 58.6, 59.1 | 57.9, 58.4 | 62.3, 62.8 | 52.6 | 4.1 | 28.8, 29.6 | | | 4.7 | | 9.8 | 16.3, 15.9 |
| cells in 12 workers | 55.0, 56.9 | 54.1, 55.9 | 59.5, 61.3 | 50.8 | 4.5, 4.4 | 21.3, 22.1 | 4.2, 4.3 | 16.5, 17.2 | 5.4, 5.6 | 16.6, 16.8 | 12.2, 12.3 | 18.5, 19.3 |
| and the tiles after opening | 51.1, 48.9 | 50.2, 48.1 | 55.3, 52.5 | 34.2 | 3.0, 2.8 | 21.3, 20.4 | 5.4, 5.2 | 14.9, 14.4 | 4.8, 4.6 | 14.7, 14.2 | 10.8, 10.6 | 17.1, 16.7 |

The download to open is now the core (24.7 MB), the base (8.5 MB) and the plan (1.0 MB); the tiles
follow (49.3 to 49.9 MB in all). The open is still about 50 s: the global steps (15 s), the walk (5 s),
the trips and the engine's load (14 s, the 3D build beside it, 17 s) run one after another on the page.

**First 3D frame before the whole compile.** Not done; it is not contained. The 3D build reads the
whole compiled city as it starts: heights and grade profiles across the network, the stalls and
parking, the signals and their groups, the walk graph, the far layers. Drawing the camera's cells
first would need a compiled city that grows by cell, `finishCompile` split by cell (the lots' stall
placement depends on the order of the lots, through a shared grid), and a 3D focus built from part of
the cells, then extended as the rest arrive.

**Parking in the workers.** The workers that compiled the cells now place the parking
(`src/network/cell-parking.ts`). The lots' bays are placed in turn on a shared grid of 8 m cells, but
two lots interact only where their boxes (with 1 m round them) share a cell, so the lots fall into
groups that never test each other's bays (`lotGroups`: 930 groups of the region's 1,265 lots), each
placed in its order. Each worker takes the lot groups and roadside facilities round its cells (the
one that compiled most of the cells within 50 m of a lot, 60 m of a strip's road), the cells of other
workers they read (sent over a channel between the two workers: 7 to 23 cells each on the region),
and the whole city's grade profiles, packed by the page. It places the bays (`placeStalls`, one
obstacle index per worker), works out the lots' circulation (`lotCirculation`, its entries numbered
in the order the page makes the lot's connectors), the roadside layouts (`stripLayout`) and, for a
place compiled by detail, the simplified references and junction outlines of its own cells. Its
part of the city is joined by the whole city's numbering with gaps; a read in a gap throws, and that
facility is left to the page (none on the region and the six places). The circulation of the 5 lots
whose aisles meet a signal is worked out on the page: it reads the turns the signals' compile finds
never green. `finishCompile` is now `startFinish` (zones, places, groups, signals, stop lines, rail:
none reads the parking, and the stop lines read the lots' aisles alone) and `endFinish` (the
parking, transit, airside, simplification, walk); the page runs `startFinish` while the workers
place the parking. The compile by cell deep-equals the whole compile on the region (12 workers
simulated in one process, `firstDifference` null, diagnostics equal), on the six places of the city
test and on the unit fixtures (the town also by a walk detail); the six hash places' 18 hashes are
unchanged. A worker places its share in 0.6 to 2.3 s (node); on the page in Chromium the parking
takes 4.7 to 5.1 s from posting to the last result, `startFinish` 4.1 to 4.5 s beside it, then a
wait of 0.4 to 0.5 s and `endFinish` 1.0 s. From the cells to the compiled city: 14.4 to 14.9 s
before, 5.8 to 6.1 s now.

**Tiles once the workers run.** On a slow network the 121 tiles' requests went out as the core was
read, and the workers' scripts queued behind them: at 10 Mbit/s the cells took 17.5 s instead of 5.
The page now reads the tiles once every cell worker has started (a `ready` reply). Throttled by
Chromium's network emulation (CDP `Network.emulateNetworkConditions`, 20 ms latency), the cells
take 4.2 to 5.0 s at 50 and 10 Mbit/s. The roads stage then waits for the tiles at 10 Mbit/s (9.3
s; the tiles take 21.5 s from the workers' start) and about 1 s at 50 Mbit/s (the tiles are read on
the page, which the compile keeps busy). Adding them to the 3D view as they arrive, nearest the
camera first, would remove that wait; not done.

Production build, headless Chromium on the RTX 5070 (ANGLE D3D11), `?city=luebeck-region`, seconds
(two runs each but at 10 Mbit/s, one); "finish" is the global steps from the cells to the compiled
city (now `startFinish` beside the workers' parking, the wait for it, then `endFinish`):

| | first 3D frame | loading screen gone | clock running | download | roads | cells | finish | tiles (wait) | walk | trips | post | engine (beside) | 3D build |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| tiles after opening (above) | 51.1, 48.9 | 50.2, 48.1 | 55.3, 52.5 | 3.0, 2.8 | 21.3, 20.4 | 5.4, 5.2 | 14.9, 14.4 | 4.9, 4.8 (0) | 4.8, 4.6 | 2.0, 1.9 | 1.7, 1.6 | 10.8, 10.6 | 17.1, 16.7 |
| parking in the workers | 39.2, 38.6 | 38.4, 37.7 | 42.4, 41.8 | 2.7, 2.7 | 11.7, 11.5 | 4.8, 4.7 | 6.0, 5.9 | 4.6, 4.4 (0) | 4.5, 4.3 | 1.8, 1.8 | 1.6, 1.6 | 9.4, 9.4 | 15.9, 15.6 |
| and the tiles once the workers run | 39.5, 39.4 | 38.8, 38.6 | 42.9, 42.7 | 2.7, 2.7 | 11.9, 12.1 | 5.1, 5.1 | 5.9, 6.1 | 3.9, 3.9 (0) | 4.3, 4.3 | 1.8, 1.8 | 1.7, 1.6 | 9.6, 9.4 | 16.1, 15.8 |
| 50 Mbit/s: tiles after opening | 55.0, 54.5 | 54.1, 53.7 | 58.4, 58.2 | 8.5, 8.4 | 21.7, 21.3 | 6.8, 6.3 | 14.1, 14.1 | 4.9, 4.9 (0) | 4.4, 4.4 | 1.8, 1.8 | 1.5, 1.5 | 9.9, 10.0 | 15.8, 15.9 |
| 50 Mbit/s: parking in the workers | 45.9, 46.3 | 45.2, 45.5 | 49.2, 49.5 | 8.4, 8.4 | 13.0, 13.4 | 6.1, 6.8 | 6.0, 5.8 | 4.9, 4.9 (0) | 4.4, 4.4 | 1.8, 1.8 | 1.6, 1.6 | 9.5, 9.5 | 15.5, 15.5 |
| 50 Mbit/s: and the tiles once the workers run | 44.9, 44.9 | 44.1, 44.1 | 48.4, 48.2 | 8.4, 8.4 | 11.6, 11.7 | 4.4, 4.2 | 5.8, 5.9 | 10.5, 10.7 (0.9, 1.1) | 4.5, 4.4 | 1.8, 1.8 | 1.6, 1.6 | 9.5, 9.4 | 15.8, 15.7 |
| 10 Mbit/s: parking in the workers | 80.2 | 79.4 | 83.8 | 31.1 | 24.5 | 17.5 | 6.0 | 17.0 (0) | 4.4 | 1.8 | 1.6 | 9.8 | 15.2 |
| 10 Mbit/s: and the tiles once the workers run | 86.2 | 85.4 | 91.6 | 31.5 | 22.8 | 5.0 | 7.8 | 21.5 (9.3) | 6.3 | 2.6 | 2.1 | 13.0 | 19.3 |

At 10 Mbit/s the roads stage now ends 1.4 s sooner (55.1 s against 56.5 s), but in that one run every
stage after it was about 35 % slower than in the run before (walk 6.3 s against 4.4 s, 3D build 19.3
s against 15.2 s), which no change here explains; a second run each would settle it.

**What is left on the critical path.** A CPU profile of the page through the open (local preview)
shows it busy 93 to 100 % of every stage: the download and the cells (reading and writing the cells'
shares, receiving the cells, reading the tiles), the finish, the walk, the trips, the post and the 3D
build. The open is now the page's own work, one stage after another: about 12 s to the compiled city
(5 of them the cells), 4.4 s walk, 1.8 s trips, 1.6 s post, then the 3D build (16 s, the engine's
load of 9.4 s in its worker beside it). The 3D build starts only once the walk graph, the trips and
the post are done; it reads the walk graph (heights, footbridges), so it cannot start before the
walk. The trips do not read the walk graph but read the compiled parking (`carService`) and write
the persons' agendas on the page. Overlapping more needs page work moved to workers: `startFinish`'s
stop lines (1.5 s) and rail (1.5 s) read the junction groups and signals the page compiles just
before; the walk (4.4 s) reads the whole compiled city; the trips (1.8 s) could run where the engine
loads if it were sent the parts of the city they read. None of these was done here.

**A first 3D frame before the walk graph.** Not done: no part of the 3D build that draws anything
can start before the walk graph without drawing something else. Every part stands on the heights
(`cityHeightsSteps`), and the heights read the walk graph: a structure's decks are profiled with the
walk links on it, roads and footways on one deck graph (`profileBridgesSteps`). Profiled with an
empty walk graph, 33 of Lübeck's 1,533 roads and 12 of its 820 junctions take other heights (51 of
4,171 and 18 of 2,024 on the region's cell w3-3; none in Sindelfingen). The buildings and land cover
read it too (an elevator's landings, `elevatorPoints`), as do the rail build (the paving beside the
platforms) and the tunnels (the sidewalks' widths). The largest part of the build reads none of it:
the trees' and street furniture's placement (`placeDetailsSteps`, cached by city and source; 6.8 s
of the build's 20.2 s of samples in the profiled open, whose 3D build took 23.9 s against 16 s
unprofiled). With an empty walk graph it places the same trees and furniture (Lübeck, Sindelfingen
and the region's cell w3-3, compared as JSON). Running it before the walk would only move it: the
page is busy from the compiled city to the end of the 3D build, so the walk, trips and post would
end later by as much and the build would end when it does now (the engine's load, 9.4 s in its
worker, ends 6.5 s before the build, so it would not end later either). Nor is anything drawn before
the session: the 3D view is drawn once the session is set, and nothing may be asked of the view
between the parts of its build. A first frame before the walk graph would need the heights in two
passes (the roads' structures first, then those with walk links on them and the tiles they touch
built again), the elevators, the platforms' paving and the tunnels' sidewalks added after the walk,
the scene drawable between parts of its build, and the view drawn before the session. Moving the
walk graph to a worker instead would post it the compiled city (the engine's post of it takes 1.6 s
on the page) and bring the graph back.

**Tiles beside the walk graph.** The walk graph, the trips and the engine read nothing the tiles
bring: the base member holds every car park's shape and the lots' exclusions, and the tiles hold the
features the views draw and the roadside facilities' exclusions, which their edits read and
`simView` drops. A large place opening in 3D now goes on from the compiled city to its walk graph,
trips and post without waiting for its tiles. Its `preview` is marked `tilesPending` until they are
in, and neither view is built of it before then; its session is set once they are in, after the
engine's load (`load-tiles-wait` is measured there now). Opening in 2D still waits for them before
the map. At 10 Mbit/s the roads stage then ended at 47.0 and 45.4 s (55.1 s before), but the tiles
took 31.5 and 29.6 s (21.5 s before) and the 3D build waited for them 7.9 and 8.0 s after the post:
read on the page, a tile's bytes are taken in only when the page has a turn, so the download stalls
while the walk graph, the trips and the post run. The tiles are now read in a worker of their own
(`src/ui/tile-reader.ts`, which fetches and unzips them; the page checks their hashes and parses
them as before). Measured against the branch's head before it, in turn on the same machine (table
below): at 10 Mbit/s the roads stage ends at 42.9 and 42.7 s instead of 54.4 and 53.1 s, the tiles
take 18.6 s from the workers' start (20.0 to 21.3 s on the page), the 3D build starts 1.0 s after
the post, and the first 3D frame comes at 68.2 s instead of 77.5 to 79.2 s, the clock at 71.7 s
instead of 80.9 to 82.8 s. At 50 Mbit/s nothing changes (45.0 and 45.3 s against 44.7 and 45.2 s):
the tiles are in before the compiled city, and the page parses them during the parking's wait (0.7
to 0.8 s longer) instead of after it. Feeding the 3D view tile by tile, nearest the camera first,
was not done: the tiles are joined at once (`joinLater` puts every feature at its index), a tile
holds the features whose box centre lies in it (a feature from a tile further off can reach into the
near ones), and the far layer, the wide ground and the labels read every feature, so a scene begun
on the near tiles would be another scene until they are all in. With the tiles read in a worker, the
3D build waits 1.0 s for them at 10 Mbit/s and none at 50.

Production build, headless Chromium as above, `?city=luebeck-region`, seconds, two runs each; the
head before (4c) and this build were opened in turn. The tiles' wait is now measured before the
session; the 3D build's own wait for them is the time from the post's end to its start (1.0 s at 10
Mbit/s, 0 at 50). The runs read on the page shared the machine with a game and another worktree's
city tests (the first of them most), so their stage times are not comparable:

| | first 3D frame | loading screen gone | clock running | download | roads | cells | finish | tiles (wait) | walk | trips | post | engine (beside) | 3D build |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 50 Mbit/s: before (4c) | 45.2, 44.7 | 44.3, 43.9 | 48.4, 48.0 | 8.4, 8.5 | 11.7, 11.7 | 4.3, 4.3 | 5.9, 5.9 | 10.7, 10.6 (1.0, 1.0) | 4.4, 4.4 | 1.9, 1.8 | 1.7, 1.6 | 9.4, 9.4 | 15.8, 15.6 |
| 50 Mbit/s: tiles beside the walk graph, read in a worker | 45.0, 45.3 | 44.2, 44.5 | 48.3, 48.8 | 8.4, 8.4 | 11.7, 11.8 | 4.4, 4.3 | 6.5, 6.7 | 8.6, 8.6 (0.0, 0.0) | 4.5, 4.5 | 1.8, 1.8 | 1.7, 1.6 | 9.4, 9.5 | 15.7, 15.8 |
| 10 Mbit/s: before (4c) | 79.2, 77.5 | 78.5, 76.7 | 82.8, 80.9 | 31.1, 31.1 | 22.4, 21.1 | 4.0, 4.0 | 6.1, 5.8 | 21.3, 20.0 (11.6, 10.8) | 4.8, 4.5 | 1.9, 1.8 | 1.7, 1.6 | 9.8, 9.8 | 15.8, 15.7 |
| 10 Mbit/s: tiles beside the walk graph, read on the page | 86.6, 79.6 | 85.7, 78.9 | 92.9, 83.4 | 31.7, 31.7 | 14.4, 12.8 | 5.2, 4.9 | 8.4, 7.2 | 31.4, 29.6 (0.0, 0.0) | 6.0, 5.6 | 2.5, 2.4 | 2.0, 2.1 | 14.7, 10.4 | 20.3, 15.4 |
| 10 Mbit/s: tiles beside the walk graph, read in a worker | 68.2, 68.3 | 67.4, 67.5 | 71.7, 71.8 | 31.2, 31.1 | 10.8, 10.7 | 4.0, 4.1 | 6.1, 6.0 | 18.7, 18.6 (0.0, 0.0) | 4.5, 4.5 | 1.8, 1.9 | 1.6, 1.5 | 9.8, 10.0 | 15.6, 15.8 |

**Seam for phase 2.** The engine still loads the whole compiled city. The plan gives every road, lane
and movement its whole-city index before any cell is compiled (`laneStart`, `movementStart`), and the
index holds the road-level graph, so an engine that starts with the global part and the micro cells
can take the other cells' lanes as they are compiled, at their final indices, with the queue and cell
tiers running on the road-level graph until then.

## 14. Phase 3 result (2026-12-18)

Behind `simParams.farField: 'cells'` as phase 2; with the default `'micro'` the six hash places are
bit-identical (`bench/hash-places.ts`, before the first engine change and at the end: all 18 hashes and the completions equal).
Commits on `claude/traffic-cells-p3` (from dcaea493): 96720306 (the tiers follow the focus, the dwell,
the warm-up), 90af57fb (the region benches), f14dd3f2 (the host and the page), 1d007269 (a record
rerouted at its exit handed back), and this note.

**Tier changes.** `setFocus(bounds)` now moves the tiers with cells on (phase 2 kept the opening's).
The partition, the cells' neighbours by movements, their lane metres and the roads by an airside are
worked out once a run (`cellLayout`); a change re-runs `cellTiers` on it for the new focus and writes
the tiers in place, the queue tier's roads into the far field's mask (57 ms median, 421 ms at most on the
region, the hand-backs included). Who moves:
- A record of a cell that leaves the cell tier goes back to its road at once (`handBack`). Its route
  step moves on by the free-flow time it has gone (`advanceRecord`), and it stands as far along the
  road as that time on the road is of the road's free-flow time (at the end, standing, when due at its
  exit). Where the car drives the road queued (a queue-tier road the far field's rules make far) it
  joins the road's queue there (past a full queue, as the gridlock rule forces, so no car is held
  outside every tier); else it goes onto a lane of the road (`laneSlot`): the lane its next movement
  leaves from, then the lanes its route targets there, then any lane its class may use; in the gap
  between the lane's cars nearest that point that leaves each its length and IDM's minimum gap, clear
  of the space the junction reserves at the lane's start, a walker's or a lot car's span and a level
  crossing; at the road's speed for it, no faster than it can stop by the lane's end or than a car
  within 50 m ahead. A record with no gap on any lane stays a record of its cell (its cell lets it out
  at its exits meanwhile) and is tried again every step: on the region at most 52 wait after a
  scripted change, 235 after a random one.
- A car in the lanes or in a queue keeps its road and takes the next road's tier at its end, as the
  far field's refocus does (into a cell: `enterLane`, `stepQueues`; off a queue onto a micro road: the
  lanes).
- Parking, persons and trips do not move: a facility's occupancy and claims are the same in every
  tier; a car bound for a cell-tier road keeps the facility phase 2's rule chose.

**Hysteresis.** The tiers stand on the union of the latest focus and every focus set in the last
`CellParams.dwellS` (60 simulated seconds, new): a cell the focus reaches turns finer at once, one it
leaves keeps its finer tier until the dwell has passed, so a camera moving back and forth hands
nothing over and back. The page sends a new focus only when the view leaves the one it has
(`nextFocus`), at most once a second; the store passes a changed one to `engine.setFocus`.

**Opening at a later time.** `engine.warmUp(untilS, progress)` (worker request `warmUp`, events
`warmProgress`) runs to `untilS` on the tiers of an empty focus (every cell at the cell tier, the
corridor as queues; a trip's first and last roads and the roads by an airside in the lanes), then
turns the focus's cells micro by the same hand-back. For tests the page has two URL switches:
`?cells` runs a place with a walk detail on the cells with its calibration file, `?at=H:MM` opens it
warmed up to that time (the loading screen's last stage counts the minutes).

**Benches.** `bench/cells-refocus.ts` runs the region as sim-speed does with the focus on a script
(`--path 7.5=S,7.8333=O`), at random (`--random-moves 45`: a view of 4 km a side within 10 km of the
old town every 45 simulated seconds, 3 % of them null) or after a warm-up (`--warm 8`). O is the
camera's focus over the walk detail's middle (as phase 2), S the same view 4 km west and 4 km south:
a suburb with 20 micro cells against O's 24, one shared, 467 lane-km and 6,577 trips from or to it
before 08:15, chosen from ten offsets for the least overlap with O's micro and queue cells and the
most trips. `--check` takes a census before and after each change (each car's state, route,
destination and the tiers holding it; the trip counts; every facility's occupancy, the parked cars
and the active claims; every person's state by `inspectPerson`), and every simulated minute checks
that no car is held by two of lanes, queue and cell, and none but a car on the road (in a queue or a
cell: driving; on a lane: driving, waiting for its destination's connector or in a lot's aisle).
`bench/cells-settle.ts` judges the settling.

**Conservation.** Exact everywhere: no census differed, no car was held twice, no trip was lost.

| run | focus changes | hand-backs | most records waiting for room | census differences | cars held twice | trips failed |
|---|---|---|---|---|---|---|
| town, unit test 1 (07:36, there and back; more than 10 records at the change) | 2 | | | 0 | 0 | 0 |
| town, unit test 2 (a new view every 15 s to 10:30; trip states summed every step) | more than 100 | more than 50 | | | 0 | 0 |
| region, path O, S, O, seed 1 | 2 | 2,713 | 52 | 0 | 0 | 0 |
| region, path, seed 2 | 2 | 2,603 | 28 | 0 | 0 | 0 |
| region, path, seed 3 | 2 | 2,704 | 46 | 0 | 0 | 0 |
| region, a random view every 45 s, seed 1, 07:00 to 08:15 (before and after the fix below: the same run) | 99 (191 tier changes) | 50,086 | 235 | 0 | 0 | 0 |
| region, warm-up to 08:00 then O, seed 1 | 1 (the warm-up's end) | 3,457 | 127 | (minute checks) | 0 | 0 |

A second random run (with a hand-back placement since dropped, below) found a fault the scripted ones
had not reached: a record due at its exit that took the reroute check stands on its new route's first
road, and handing it back read the movement before step 0 and threw (fixed in 1d007269; the town
fixture never reroutes a record, so no unit test reaches it).

**Settling.** After a change the cells it turns micro (S's 19 not micro in O; O's 23 not micro in S)
are judged minute by minute against three reference runs with the target focus all along (seeds 1 to
3, 07:00 to 08:15). Per cell and simulated minute: passes on its roads, its cars (all tiers), its cars
on lanes, its queued cars (slower than 0.5 m/s within 50 m of their lane's end) and their mean speed.
A minute passes as section 5's rule has a run pass: its share of the cells' measures inside the
references' band (min to max, widened each way by 10 % of the range) is at least the lowest share any
reference seed has against the other two that minute, and each total (the five summed over the cells,
the speed weighted by the cars on lanes) lies in the band or within the farthest any reference seed
lies outside the others' band over the window. The settling time is the first minute from which every
minute to the window's end passes. The gate: 5 minutes.

| change | seed 1 | seed 2 | seed 3 | minutes from the 6th passing |
|---|---|---|---|---|
| O to S at 07:30 (the suburb, light traffic) | 1 min | 1 min | 1 min | 15/15, 15/15, 15/15 |
| S to O at 07:50 (the old town, jammed) | 23 min | 18 min | not in 25 min | 12/20, 17/20, 11/20 |
| warm-up to 08:00, then O | not in 15 min | | | 0/10 |

The suburb passes at once. The old town does not. Its cells held about the right number of cars when
the camera came back (1,790 against 1,946 in the reference of seed 1, 1,664 against 1,696 for seed 2,
1,721 against 1,766 for seed 3) but not the jam: in the first minute 191 to 215 of them queue against
331 to 482, and 21 to 29 % more cars pass, so the old town drains (at 08:00 2,264 cars against 2,661,
-15 %) and fills again over the next 20 minutes. After an hour on the cell tier (the warm-up) it is
further off (2,444 against 2,946 at 08:06, -17 %): the cell tier's old town falls behind the micro one
as it fills. A placement as a point queue would have it (a record longer on its road than the road's
free-flow time standing at the road's end, the rest moving at free speed) was tried and dropped: no
better (not in 25 min, 20 min, not in 25 min) and 1 and 4 trips failed on seeds 1 and 3.

**Later opening** (seed 1, 100 %; the region opened as sim-speed does, its 70 s load not counted):

| to 08:00 | wall |
|---|---|
| warm-up on the cells (no cell micro), then O micro | 158.6 s |
| the cells with O micro from 07:00 | 301 s |
| all micro | 699.7 s |

The warm-up is 4.4 times as fast as micro and 1.9 times as fast as the cells with the focus; the load
before it took 70 s in the first run and 121 to 123 s in the other two, so the machine was busier
for those and the ratios are rough. The hand-back at 08:00 (3,341 records at once) is inside the
158.6 s.

**Browser.** The test-mode production build (`vite build --mode test`, served by `vite preview` on
port 5320), headless Chromium, `?city=luebeck-region&cells`, the camera moved by `setView3D` at a
2.5 km distance; the page plays at 1x. `npm run build` passes on its own (check stops at the two
known T523-anticipation failures before it).
- From 07:00: opened in 43 s; the page's opening focus put 58 cells micro, 24 queue, 47 cell. The
  focus followed each move (tier changes 1 to 5: the union while the dwell ran, then the new focus
  alone), and the clock ran on through them (07:00:11 to 07:01:10 in 62 s). At 07:00 few cars drive
  (140 to 590), so the counts say little.
- `&at=7:45`: the warm-up took 91 and 115 s on the page (two runs), the whole opening 133 and 167 s,
  3,640 records handed back as the focus turned micro, the last 10 within 15 s. Then (the
  second run): on the old town past the dwell the tiers shrank from the opening's 58 micro cells to
  the camera's 17 (drawn cars 5,122 to 3,316; within 1.5 km of the old town 348 to 332); a move 4 km
  west and 4 km south (a rural area: 5 micro cells of its own) turned 4 more micro, and 60 s later
  the old town fell to the cell tier (within 1.5 km of it 343 drawn cars to 141); back on the old
  town the next sample, 5 s later, drew 355 there again (1,266 records handed back, all at once).
  The clock ran 07:45:05 to 07:48:03 in 183 s.
- One console error in every run, `THREE.Object3D.add: object not an instance of THREE.Object3D`;
  an earlier look at the region without these changes logged the same.

**Contract changes** (recorded in docs/architecture.md):
- `CellParams.dwellS` (src/schema/sim.ts), default 60.
- `setFocus(bounds)` with cells moves the tiers (null: every cell micro); the engine's
  `warmUp(untilS, progress?)`, the run's `holdCoarse(on)` under it.
- `probe()` adds `queueRoad`, `recordCell` and `listed()`; `cellCounts()` adds `tierChanges`,
  `handedBack`, `pendingHandBack` and `focusCells`.
- The host protocol: request `{ type: 'warmUp'; untilS }`, event `{ type: 'warmProgress'; timeS }`,
  the load's optional `cellsCalibration`; the metrics reply's `cells`.
- `src/sim/cells.ts`: `cellLayout` (exported) and `cellTiers`'s optional fourth parameter.

**Left.**
- The old town's settling: the cell tier keeps the count but not where the cars stand, so a jammed
  cell handed back drains. Ways on, for the lead and the owner: (a) hold the 5-minute gate for cells
  that are not jammed and accept about 20 minutes where they are; (b) give the cell model where its
  delay is (queues per exit or road that it hands back as standing cars); (c) turn the cells round
  the camera micro before it gets there (a wider ring, as the queue ring now), so the jam is built
  when it arrives; (d) phase 2b's calibration work, which may shrink the warm-up's -17 %.
- Edits with cells (`patch` throws): phase 5. Bus records: buses stay in the lanes.

### 14.1 Phase 3b: after the drain (2026-12-18)

On 6263d598 (phase 3 merged with phase 2b's fitted exits and queue discharge) the six hash places are
identical to the baseline above, and `npm run check` fails only T523 grid5x5 and town (3,393 passed).
Commits on `claude/traffic-cells-p3`: c941a621 (option (b)), cef5afc1 (option (c), off by default),
and this note. The runs below use a copy of the tree frozen at each commit (the merge for the first
table), so edits in the worktree could not reach a run under way. The machine was quieter than for
section 14, so walls are lower.

**Conservation** (the merge, (b) and (c)): still exact.

| run | focus changes | hand-backs | most records waiting for room | census differences | cars held twice | trips failed |
|---|---|---|---|---|---|---|
| region, path O, S, O, seeds 1, 2, 3 | 2 each | 2,653, 2,579, 2,623 | 40, 50, 22 | 0 | 0 | 0 |
| region, a random view every 45 s, seed 1 | 99 (191 tier changes) | 50,581 | 211 | 0 | 0 | 0 |
| region, warm-up to 08:00 then O, seed 1 | 1 | 3,250 | 62 | (minute checks) | 0 | 0 |
| (b): region, path, seeds 1, 2, 3 | 2 each | 2,654, 2,580, 2,623 | 39, 50, 22 | 0 | 0 | 0 |
| (b): region, warm-up to 08:00 then O, seed 1 | 1 | 3,312 | 62 | (minute checks) | 0 | 0 |
| (c): region, pan S to O, lookahead 0, seeds 1, 2, 3 | 10 each (8 tier changes) | 2,983, 3,107, 3,011 | 11, 19, 10 | 0 | 0 | 0 |
| (c): region, pan S to O, lookahead 1, seeds 1, 2, 3 | 10 each (8 tier changes) | 3,119, 3,171, 3,125 | 27, 19, 25 | 0 | 0 | 0 |

**Settling** (references again with the drain, seeds 1 to 3, 07:00 to 08:15; the rule as in section
14):

| change | seed 1 | seed 2 | seed 3 | minutes from the 6th passing |
|---|---|---|---|---|
| O to S at 07:30 | 1 min | 1 min | 1 min | 15/15 each |
| S to O at 07:50 | not in 25 min | not in 25 min | not in 25 min | 0/20 each |
| warm-up to 08:00, then O | not in 15 min | | | 0/10 |
| (b): S to O at 07:50 | not in 25 min | not in 25 min | not in 25 min | 0/20 each |
| (b): warm-up to 08:00, then O | not in 15 min | | | 0/10 |
| (c): pan S to O 07:55 to 08:00, lookahead 0 | not in 15 min | not in 15 min | not in 15 min | 0/10 each |
| (c): the same, lookahead 1 | not in 15 min | not in 15 min | not in 15 min | 0/10 each |

The suburb still passes at once; the old town now fails every minute (in section 14 it passed 11 to 17
of 20). The drain narrowed the references' spread (the band) and the old town still comes back short:
at the change its cells hold 1,769, 1,678 and 1,643 cars against 1,906, 1,813 and 1,733 in the
references (-7, -7, -5 %), in the first minute 193 to 213 queue against 312 to 449 and 14 to 25 % more
cars pass, and from then on fewer pass than in the references, so the gap grows (2,127 against 2,714
at 08:00, -22 %, seed 1) and is -21 % at 08:06. After the warm-up it is -23 % (2,443 against
3,178 at 08:06).

**Option (b)** (c941a621): a record in its exit's FIFO or past its due time comes back standing at its
exit road's end, these first and in FIFO order, so each road's queue keeps its front; the rest as
before. It changes nothing measurable: when the camera comes back only 25 to 44 records wait at exits
in the whole region (14 to 26 when it leaves), against 300 to 450 cars queued in the old town's
cells in the micro reference. The cell model's delay is in g (the records go on
slowly), not in its exits' FIFOs, so there is no queue to hand back; its old town also holds 5 to 7 %
too few cars. Kept: it costs nothing and puts the few standing records where they stand.

**Option (c)** (cef5afc1): `CellParams.lookahead` k (default 0). When the focus moves by no more than
it is wide (a pan, not a jump), the focus moved on by k times that move joins the dwell union for
`dwellS`, so the cells the camera is heading for turn micro before it arrives. A jump (as the path
above) gets nothing; measured on a pan instead: the focus at S from 07:00, then from 07:55 a new
focus every 30 s along the line to O (10 steps of 566 m), O at 08:00, judged from 08:00 against the O
references.

| | lookahead 0 | lookahead 1 |
|---|---|---|
| settling from 08:00 (seeds 1, 2, 3) | none in 15 min | none in 15 min |
| the old town's cars on lanes at 08:00 (seed 1, 2, 3; reference 2,581, 2,522, 2,474) | 937, 895, 883 | 1,538, 1,500, 1,479 |
| its cars in all tiers at 08:00 (reference 2,714, 2,660, 2,612) | 2,194, 2,245, 2,163 | 2,178, 2,225, 2,142 |
| most micro cells during the pan | 39 | 41 |
| x over 07:55 to 08:00 (seeds 1, 2, 3) | 9.4, 8.8, 9.2 | 9.1, 8.7, 8.6 |
| x over 08:00 to 08:05 | 8.9, 9.3, 8.8 | 9.6, 9.3, 9.1 |

The lookahead turns more of the old town micro before the camera arrives (1,500 cars on its lanes
at 08:00 against 900) at about 4 % of x over the pan (8.8 against 9.1 on average; two runs shared the machine,
so a few per cent is within the noise), but the old town is just as short (-16 to -20 % at 08:00
either way) and does not settle: it starts micro from the same short cell tier, only sooner. Kept off by
default.

**Left.** Neither (b) nor (c) brings the old town within 5 minutes. What decides it is the cell
tier's own old town: 5 to 7 % short when the camera arrives, with its delay spread over its records
instead of standing in queues, so the micro old town handed back drains and then fills more slowly
than one that was micro all along. Ways on: the cell model's g for jammed cells (phase 2c's fit), a
per-road share of the cell's delay that the hand-back turns into standing queues, or judging
settling on cells that are not jammed and accepting a longer settling where they are.

## 15. Phase 5 result (2026-12-18)

Branch `claude/traffic-cells-p5` (from cce79ffd), local only. With the default `farField: 'micro'` the
six hash places are bit-identical (`bench/hash-places.ts` before the first engine change and at the end).

### 15.1 The propagation scenario and its pass rule (written before the runs)

**Scenario** (`bench/cells-propagation.ts`). The region at 100 % demand, 07:00 to 10:00, seeds 1 to 3;
the cells with phase 2's fixed focus O (the camera zoomed out over the old town) and the region's
calibration file, the reference all micro.
- The demand cell: of O's micro cells, the one where the most car trips of the demand end between
  07:00 and 09:00 (a place of the cell: its first in-connector's road there).
- The source cell: a cell-tier cell 10 cells from the demand cell (adjacency by movements), the one
  holding the residential place with the most residents; that place is the new development.
- The edit, at 07:30: a new two-way residential street (one lane each way, 30 km/h) from the node at
  the end of the place's first out-connector's road to the nearest node of the cell 80 m or more away
  that no road joins to it (not signalled, in no junction group), as the editor draws it. From 07:30
  2,500 car trips leave the place, uniformly to 08:30, for the demand cell's places (by jobs). The
  engine cannot add places or trips mid-run in any tier (vehicles are allocated at load, and a patch
  that adds a place throws), so these trips are in the load's list with departures from the patch on;
  the run without the edit has neither the street nor the trips. Both tiers get the same trips at a
  seed.
- Recorded every 5 simulated minutes: the arrivals at the demand cell (trips completed at its
  places: all, and the new ones), and the passes of each cut road (a road entered from a road of
  another cell or of the corridor; all cars, and the new ones), by road id.

**Pass rule** (`bench/cells-propagation-pass.ts`), in the spirit of section 5's revised rule, on the
edit's change: for each tier and seed, the edit run minus the run without it.
- Measures, 07:30 to 10:00 by 5 minutes (30 bins): the change in arrivals at the demand cell, and the
  change in passes on each road of the way. The way: the cut roads the new trips crossed in the micro
  edit runs, at least 5 % of the new trips summed over the three seeds (375 passes).
- Band: the micro changes' min to max, widened each way by 10 % of the range. Floor: the lowest share of
  measures any micro seed has inside the band of the other two.
- Totals: the change in arrivals at the demand cell 07:30 to 09:00; the new trips completed by 10:00;
  and the lag, the minutes after 07:30 at which the change in arrivals at the demand cell reaches half
  its 10:00 value (linear within a bin). Each total's tolerance: the farthest any micro seed lies
  outside the other two's band.
- A cells seed passes when its share of measures inside the band is at least the floor and every
  total lies inside its band or within its tolerance. The scenario passes when all three cells seeds
  pass.

The rule first ran the region to 09:00. After the first pair of runs (cells, seed 1, with and without
the edit) and before any micro run, the end moved to 10:00: by 09:00 only 64 of the 2,500 new trips
had arrived (the place lets about 830 cars an hour onto the street, and the first arrive 40 minutes
after they leave), so the arrival curve would have held almost nothing of the edit. Nothing else
changed.

The micro reference runs with `CellParams.parkingGuard` on (15.2, 15.4), decided after the first micro
edit run stalled at 08:09 and before any micro run with the edit had finished; the rule is unchanged.

### 15.2 What changed

Commits on `claude/traffic-cells-p5`: 5dbf7c0e (patch with cells), f8846722 (compile by cell on an
edit), 0b5794f8 (typecheck; the pan test's `tsc -b` error was there at cce79ffd already), 1e073377,
030c46a1, 093cc808, 5d1d96d7 (the benches), 37cd4f3c (the end at 10:00), 809e3b72 (the parking guard
in micro), 4ccaf9ba (architecture), and this note.

- **`patch` with cells** (`src/sim/engine.ts`, `src/sim/cells.ts`). It no longer throws. The run's
  cells carry over: a node keeps its cell by id, a new node takes the cell of the nearest kept node
  (`extendLayout`, `CellLayout.cellOfNode`), a road its downstream node's cell; the corridor is
  worked out again. The overlay router takes that partition for the new city
  (`RouteProvider.adoptCells`); its tables are built once for the new city, not carried over cell by
  cell (phase 1: 22 ms for the cars, 96 ms for all five layouts on the region). The tiers are worked
  out again for the focus. The cell model moves its exits' FIFOs, credits, banks and fitted
  discharges to the new road numbers by id (`CellModel.patch`); a new road's exit starts generic.
  A record whose way ahead the edit touches (a road on it removed, changed or its access changed, a
  movement or target lane removed, its destination connector removed or moved) goes back to its road
  at once: onto a lane with room or, with none, at its place on the lane regardless
  (`cellCounts().editHandBacks`, `editForced`; no run needed the second). Then it reroutes, or is
  stranded, as a car on the lanes is. A record of a cell that leaves the cell tier goes back as on a
  focus change. The far field's queues are built again on the new city with the new tiers.
- **Compile by cell on an edit** (`createCellRecompiler`, `src/network/cell-compile.ts`). It keeps
  each cell's compiled network and, on an edit, recompiles the cells whose halo holds a changed node
  (a node object changed, both ends of a changed road, the nodes of a changed junction group), joins
  them with the kept ones and runs the global steps. It equals the whole compile (deep-equal on the
  town in the test; `firstDifference` none on the region, 15.5). An edit that adds or removes nodes
  or roads (every index after it moves), or changes the walk links, the lots, the junction groups'
  keys or the driving side, compiles whole, as does a cell that fails or whose counts change.
  Benches and tests only: the editor still compiles whole (15.8).
- **`CellParams.parkingGuard`** (default false): the cells' guard on re-choosing parking en route
  (8 facilities without a route, then the car keeps its target) without cells too. The default
  engine (`farField: 'micro'`) is unchanged.
- Tests: `tests/sim/traffic-cells-edit.test.ts` (the town with cells on: a road deleted under a
  record that other records have ahead, and a road closed ahead of a record; the records go back,
  routes move off the road, cars and trips are conserved, then 12,000 and 6,000 steps on) and
  `tests/network/traffic-cells-recompile.test.ts` (a closure recompiles 4 of the town's 25 cells and
  equals the whole compile; a deleted road compiles whole).

### 15.3 Conservation

A census across every patch (each car's state before and after, the trip counts, each car held by
one tier at most and none held off the road), then each car held once every simulated minute to the
end:

| run | records before / after | records sent back | forced | cars otherwise changed | stranded | trips before = after | held twice; minute checks failed |
|---|---|---|---|---|---|---|---|
| cells, street, seed 1 | 1,417 / 1,407 | 10 | 0 | 0 | 0 | 92,106 = 92,106 | 0; 0 |
| cells, street, seed 2 | 1,387 / 1,380 | 7 | 0 | 0 | 0 | 92,006 = 92,006 | 0; 0 |
| cells, street, seed 3 | 1,462 / 1,450 | 12 | 0 | 0 | 0 | 91,948 = 91,948 | 0; 0 |
| micro, street, seeds 1 to 3 | | | | 0 | 0 | 92,122, 92,020, 91,972 (each =) | 0; 0 |
| cells, close r:34791 | 2,456 / 2,304 | 152 | 0 | 0 | 14 | 88,614 = 88,614 | 0; 0 |
| cells, close r:231 | 2,456 / 2,341 | 115 | 0 | 0 | 173 | 88,614 = 88,614 | 0; 0 |
| micro, close r:34791 | | | | 0 | 9 | 88,656 = 88,656 | 0; 0 |
| micro, close r:231 | | | | 0 | 108 | 88,656 = 88,656 | 0; 0 |

The stranded cars fail `destination_unreachable` at the patch, in both tiers: cars with no legal way
to their destination once the road is closed (the default engine's rule, `road-access-patch.test.ts`).
No car is lost and none is held twice.

### 15.4 The propagation scenario

**Pick** (`--pick`): demand cell 82, a micro cell of O where 1,807 car trips end 07:00 to 09:00 (the
next has 1,263), 7 places with 9,024 jobs. Source cell 44, a cell-tier cell 10 cells away (5
candidates), the place p:57176 (3,519 residents). The street runs from n:22699 to n:47261, 527 m.
Between them the cells 44 87 85 86 91 70 72 80 79 78 82: four in the cell tier, one queue, then
micro.

**The micro reference stalls without the guard.** The first micro run with the edit (seed 1, the
default engine) slowed at 08:09 to a simulated minute in 12 minutes of wall. A profile: all of it in
`prepareTravel`'s re-choice of parking en route, a route to every facility, nearly all failing:
phase 1's 07:57 stall, here where the demand cell's parking fills. With cells the guard is always
on, so the reference runs with `parkingGuard`. Without the edit the guard changes nothing (seed 1
completes 41,252 trips with it and without).

**The new trips.** The place lets about 800 cars an hour onto its street in both tiers (1,977 to 2,030
of the 2,500 have left by 10:00); the rest wait at the origin.

| | seed | first arrival | 50th | 200th | arrived by 10:00 | change in arrivals at the demand cell 07:30 to 10:00 | lag (min after 07:30) |
|---|---|---|---|---|---|---|---|
| micro | 1 | 08:05 | 08:40 | 09:20 | 498 | 355 | 106.5 |
| micro | 2 | 08:00 | 08:35 | 09:20 | 437 | 191 | 139.1 |
| micro | 3 | 08:10 | 08:40 | 09:25 | 458 | 310 | 128.8 |
| cells | 1 | 08:10 | 08:50 | 09:35 | 420 | 224 | 141.3 |
| cells | 2 | 08:15 | 08:55 | 09:25 | 496 | 250 | 118.3 |
| cells | 3 | 08:15 | 08:55 | 09:35 | 444 | 236 | 141.2 |

**The pass rule** (`bench/cells-propagation-pass.ts`; 63 roads on the way, 1,920 measures):

| | seed 1 | seed 2 | seed 3 |
|---|---|---|---|
| micro, share of measures inside the other two's band | 45.7 % | 48.8 % | 48.3 % |
| cells, share inside the micro band (floor 45.7 %) | 63.0 % | 63.0 % | 62.9 % |
| cells, arrivals change (band 174.6 to 371.4, tolerance 114.5) | 224 | 250 | 236 |
| cells, new trips arrived (band 430.9 to 504.1, tolerance 37.9) | 420 | 496 | 444 |
| cells, lag (band 103.2 to 142.3, tolerance 21.3) | 141.3 | 118.3 | 141.2 |
| result | pass | pass | pass |

**The scenario passes.** The rule is weak here: the reference seeds agree on fewer than half of the
measures (the floor is 45.7 %), and the change in arrivals at the demand cell, about 450 new arrivals
against some 1,700 arrivals of the demand there, moves by 190 to 355 from seed to seed. Two things the
rule does not catch, in all three seeds:

- **The new cars come late with cells.** Their first arrival is 5 to 15 minutes later, the 50th 15
  minutes later (08:50 to 08:55 against 08:35 to 08:40), the 200th 5 to 15 minutes later.
- **The wave on the way is late, then too strong.** The edit's change in passes summed over the 63
  roads, by hour from 07:30:

  | | 07:30 to 08:30 | 08:30 to 09:30 | 09:30 to 10:00 | in all |
  |---|---|---|---|---|
  | micro, seeds 1 to 3 | 3,635, 3,921, 3,621 | 8,717, 10,618, 9,915 | 6,753, 6,116, 6,547 | 19,105, 20,655, 20,083 |
  | cells, seeds 1 to 3 | 2,430, 2,670, 2,567 | 13,355, 11,789, 12,708 | 6,005, 5,361, 5,532 | 21,790, 19,820, 20,807 |

  About as many pass in all, a third fewer in the first hour and a quarter more in the second. The
  likely cause, not traced here: the cell tier holds the new cars in the source cell and the three
  cell-tier cells after it longer at first (its delay `g` and its exits' discharge under a load
  they were not fitted for), then lets them go together.

### 15.5 Closures (cells on, 07:45, to 08:15)

At 07:45 (`--close cell`) the cell-tier road the most records have ahead, r:34791 (secondary, cell 39),
and (`--close corridor`) the corridor road the most cars have ahead, r:231 (motorway), are closed to all
traffic; the micro reference closes the same roads (`--road`).

| run | compile whole / by cell (cells recompiled) | equal to whole | cars with it ahead: before, at the patch, a minute on | rerouted | records sent back | stranded | patch |
|---|---|---|---|---|---|---|---|
| cells, r:34791 | 44.3 / 39.4 s (39, 40) | yes | 187 (150 records), 1, 0 | 188 | 152 | 14 | 17.6 s |
| micro, r:34791 | 50.7 / 44.1 s (39, 40) | yes | 219, 9, 0 | 221 | | 9 | 17.1 s |
| cells, r:231 | 44.8 / 39.2 s (18) | yes | 519 (115 records), 2, 0 | 524 | 115 | 173 | 18.1 s |
| micro, r:231 | 50.3 / 44.1 s (18) | yes | 398, 13, 0 | 404 | | 108 | 19.0 s |

No route has the closed road ahead from a minute after the patch to the end, in either tier. The
recompiler's first build (every cell compiled and kept) takes 15 to 19 s; a recompile of one or two
cells 39 to 44 s against 44 to 51 s for the whole compile: the global steps (zones, parking, walk,
rail) are most of it, as phase 4 found. It pays only once the parking steps are split by facility or
cell.

### 15.6 Wall times

- The patch: with cells 7.5 to 8.2 s (the street), 17.6 to 18.1 s (the closures); without, 7.3 to
  9.5 s and 17.1 to 19.0 s.
- The street's edit cost 334 to 457 s in the benches, before the run: building its patch about 270 s
  (a profile: transit's `compileWays`, under the topology command's `relocateConnectors`, compiles
  the whole city twice), the compile of the result the rest (a probe: the whole region compiles in
  43 to 51 s, opened, with the street or with a closure). A closure costs the compile alone.
- Runs to 10:00: cells 603 to 685 s without the edit, 766 to 844 s with it; micro with the guard 3,551
  to 4,045 s and 4,714 to 5,723 s. Two runs at once each time.

### 15.7 Checks

- The six hash places, before the first engine change and at 4ccaf9ba: identical (luebeck 3268268084
  3127079114 2520027330, zurich-airport 3825956182 574121798 101610826, luebeck-region-w3-3 3039093619
  3730198594 1577676703, luebeck-region-w1-2 1875853240 1728746860 3580040305, sindelfingen 2544125182
  3719994331 4201239095, munich 1147492675 1268507508 4002456265).
- `npm run check` at 4ccaf9ba: typecheck, lint and format pass; tests 3,397 passed, 2 failed (T523
  grid5x5 and town, the known two), 5 skipped; `npm run build` passes.
- The page (test-mode build on port 5330, headless Chromium; the region opened with `?cells` at
  07:00 in 43 s, playing; then a residential road 4 km out closed through `window.cityflows.commit`):
  the commit did not come back within 10 to 15 minutes in four of five tries, two with `?cells` and
  two without. The page's main thread answered no call for minutes at a time (without cells the
  city's version had moved to 1 about 100 s after the commit, then the thread blocked again) and the
  engine answered nothing. In the fifth try (with cells) the commit came back in 115 s, then the
  engine answered no call for 2.5 minutes before the try was stopped. No page error, no crash. The page's edit path on
  the region (the editor's whole compile on the main thread and what follows it) blocks the same
  way with the cells off, so the pass could not show the clock running after an edit; the engine
  side of the same kind of edit runs in the benches (15.3 to 15.5).

### 15.8 For the lead and the owner

1. **The propagation result.** The cells pass the rule written in 15.1, but the rule separates
   little here (the reference seeds agree on fewer than half of the measures), and in all three seeds
   the new cars arrive 10 to 15 minutes late and the wave on the way comes late, then too strong
   (15.4). Accept, or ask for a fix first (the cell tier's delay and exits under a load they were
   not fitted for) and a rule on the new trips' own arrival curve.
2. **The parking guard in the default engine.** Without it the default engine stalls where a cell's
   parking fills (phase 1's 07:57, here 08:09 with the edit). `parkingGuard` puts it on in micro;
   making it the default changes the hash places' baseline.
3. **Edits on the page.** On the region an edit holds the page's main thread for minutes, cells on or
   off (15.7), and a topology edit's command compiles the whole city twice on its own (15.6). Edits
   with cells on cannot be shown on the page before that is moved off the main thread or cut down.
4. **The compile by cell is not wired into the editor or the page.** It needs each cell's compiled
   network kept (memory) or a compile of every cell on the first edit, and it gains little (39 to 44
   s against 44 to 51 s) until the parking steps are split by facility or by cell (phase 4).
5. **New demand mid-run.** The engine cannot add places or trips in any tier (a patch that adds a
   place throws; vehicles are allocated at load), so a new development is an edit plus a restart.
   The scenario put its trips in the load's list, leaving from the patch on. Whether a later phase
   should add demand mid-run is open.

## 16. Track 3: the display under the camera rule (2026-12-19)

Branch `claude/traffic-cells-t3`, cut from af9a2d54 (`claude/traffic-cells-s2` with the standing plan);
local only. No region run was used: the tests run on the fixture town, the browser pass on the region's
page. With cells off the six hash places' 18 hashes are those of phase 3 (`bench/hash-places.ts` on
a22be7c0: luebeck 3268268084 3127079114 2520027330 ... munich 1147492675 1268507508 4002456265).

**Step 1, the camera never changes traffic** (a1c97de8). With cells on, `setFocus` changes nothing
unless `CellParams.followCamera` (new, default false) is set. The tiers stand on the run's fixed focus
(a headless run's `farFieldFocus`, else the place's opening walk detail, else none) and `pinned`, so a
run that never moved the camera, the saved references and benches among them, is unchanged. Phases 3
and 3b's camera-driven tiers (`dwellS`, `lookahead`, the hand-back on a change of focus) stay behind
`followCamera`, on in their own tests and in `bench/cells-refocus.ts`. Test (the town, cells of 6
lane-km, 07:00 to 07:15, seed 1): a run with no camera, one panning the focus 100 m a minute along the
diagonal and one jumping each minute between the far corner and none give the same state hash every
minute, with no change of tier; with `followCamera` the two paths part.

The walk detail is the other way the camera reached the run: at street zoom the page moves it to the
view (`moveDetail`, a patch). Measured on the town compiled with a walk detail of one 1 km cell (cells
on, `followCamera` off, 15 minutes): two paths that move it at minute 3 and back or on at minute 8 and a
run that never moves it agree to minute 3; from minute 4 the cars stand elsewhere and the trips
completed differ by one (56, 55, 55 at minute 4; 71, 71, 72 at minute 7), with no walker out, so the
patch itself moves cars. Without cells the same moves change the cars too (as before; not changed
here). With cells on and `followCamera` off the page now holds the walk detail where the run opened it
(cba81041); walkers away from it keep their coarse walks, drawn as before. A store test checks that
the detail stays with cells and moves with `followCamera`. So the camera test covers the focus at every
zoom (the page sends one from any view, capped at 4 km), and street zoom by the store test.

**Step 2, coarse cars drawn along their routes** (a22be7c0). `snapshot(debug, { coarseView })` also
draws, after the cars on lanes, the records of the cell-tier cells whose box meets the view. A record
stands at its progress along its stored route: the free-flow time its cell's clock has taken it
(`gone`) laid over its roads' free-flow times, a road with its movement on (the exit road without), on
the lane it turns from. On a lane the records keep, in order of arrival (the one further on came
first, since a cell's records all go at its rate; at the end by due time), at least `MESO_SPACING_M`
(7.5 m) apart, so an exit's FIFO stands back along its road. The code reads the cell model only and is
apart from the hand-overs; a car is drawn at the same place whatever the view (a cell's records are
placed together), and only those whose point lies in the view are sent. The page sends its view on
the ground, widened by `vehicleCullMarginM` (300 m), with each snapshot request. Tests on the town
(cells of 6 lane-km, all coarse but the south-west corner): the whole town draws each record once, at
distinct places; a quarter of it the same cars at the same x and y and no others, and again after
zooming out and in; drawing every simulated second for 10 minutes leaves the state hash that of a run
that never draws; over 1,200 steps of 0.1 s in which the cells' counts (and so g) changed, no car drawn
moving in two snapshots moved further than its speed takes it (to 0.01 m; a route's lane change at a
road's start is a step aside, counted apart); a view with no coarse cell looks at no record
(`cellCounts().coarseScanned`).

**Step 3, the browser pass** (7d48ff8e; scripts and pictures in the scratch outputs, not in git). The
test-mode build on port 5320, headless Chromium, the region with `?cells&at=7:50` (opened in 121 s,
the warm-up included), in 3D. The pass looked for the 1 km square with the most coarse cars (86 of
1,407 drawn over the region at 07:50, 1,415 records) and looked at it from 1.2 km. Paused: 98 coarse
cars within 600 m of it; within 3 km 229, the 98 among them at the same x and y; the same 98 again,
and again after zooming out to 6 km and back; the 3D view drew all 98 at each of the three zooms.
Playing: the clock ran from 07:50:08.7 to 07:50:19.8 in 10 s of wall time; over 40 snapshots 0.25 s
apart, 4,285 pairs of a coarse car drawn moving in both moved at most 0.004 m further than their speed
took them. Close up (350 m), 71 coarse cars within 400 m, all drawn, queued along their roads (Kieler
Straße, Reepschlägerstraße). One console error, the pre-existing `THREE.Object3D.add` of phase 3. The
first pass found the test hook's views answered by the page's own snapshot (the client shared a
snapshot in flight by its debug views only); the key now holds the view too (7d48ff8e).

**Contract additions** (docs/architecture.md): `CellParams.followCamera` (default false);
`SnapshotOptions.coarseView`; the host's `{ type: 'snapshot'; view?: Bounds }` and
`EngineClient.snapshot(debug, view)`; `cellCounts().coarseScanned`. With cells off nothing changes.

**Left open.**
1. A route's lane change at a road's start is drawn as a step aside (a lane or two), not a glide; and
   a record going from one coarse cell into the next is drawn from its exit's stop line to the next
   road's start, the junction left to the renderer's glide between snapshots.
2. Records are placed only within a lane; a queue longer than its road piles up at the road's start.
3. Without cells a walk-detail move still changes the cars (as before Track 3).

## 17. Track 2: speed (2026-12-19)

The standing plan's Track 2, on `claude/traffic-cells-t2` (cut from e496fd6b). Target, all coarse at
100 %: at least x10 in every 5-minute stretch and no step above 100 ms.

**Step 1, departures.** Two `CellParams`, off by default:

- `departuresPerStep`: at most this many trips start a step (persons, by departure time then id) and
  at most this many cars leave their origins (spawn, the origins in compiled order from where a
  limited step stopped); the rest go on the following steps. A count, never a time. 20, from step 3's
  and step 4's timers: persons and spawn cost 2.0 to 2.5 ms a departure, at most 1.28 departures a
  step on a 5-minute mean (130 %), the other phases at most 3.8 ms a step.
- `departureFacilities`: as it departs, a car choosing its parking looks at most this many facilities
  with room (then the forecast, the first with places at all) and asks no more routes after 8
  facilities without one, as a re-choice en route already did. 20.

Profiled from 07:00 to 07:25, the steps over 100 ms were single departures, not their number: a
parking choice that sorted the region's facilities for each new destination (50 to 700 ms), cars
asking up to 101,695 routes at departure (1 to 1.6 s), and a van's bay checks in a large lot (TASK-503,
about 1 s). The first is now exact and lazy for every run (the facilities beyond the search radius
sorted only when a search reaches them, the same order); the second is what `departureFacilities`
bounds. `tests/sim/cells-departures.test.ts`: with a limit of one no step lets more than one car leave.

**Step 2, the queue tier and spawn.** At 08:12, 130 %, the queue tier cost 20 ms a simulated second
(its loop over the queued cars' drawn positions, 0.4 us a car a step) and spawn 38 ms, half of it the
van bay sweep. Exact changes only: the sweep tests a pose only when the body's circle reaches the parked
outline's, `pathPose` finds its segment by a binary search, the queue loop takes each car's exit lane
once. The six hash places and a cells window's hashes are unchanged. In run 5 the queue tier is 10 to
16 % cheaper than in step 4's run at the same times (for example 7.0 against 8.3 ms a simulated second
at 08:20).

**Step 3, the measured run** (ledger run 5, `coarse-t2-d100-s3`, bc18b9a0: all coarse, 100 %, seed 3,
spillback, both options 20, timers, the lock held):

- **x10 in every 5-minute stretch: met.** The slowest is x15.3 (07:50 to 07:55), x16.3 at 08:00.
- **No step above 100 ms: missed.** 32 steps over 100 ms: the first steps at 07:00 (973 and 756 ms:
  warm-up, persons and spawn), single departures with a van's bay checks (104 to 546 ms, at 07:24,
  07:58, 08:12 and others), and at 07:54:49 a parking re-choice en route (in the lanes phase) of 4.6 s
  followed by 17 steps of 110 to 200 ms, the same bay geometry (`nearestCore`, `pathPose`, `nearBays`).
- Trips completed by 09:00: 37,497 against 35,655, **+5.2 %** (step 4: +5.9 %); the ten jammed cells
  7 of 10 within 30 % (as step 4). Part of the change is 371 trips that **failed `no_parking`** at
  departure (step 4: none): after 8 facilities without a route the car gives up, where without the
  option it went on searching and, for these cars, found a route. The departure option changes
  results more than intended.
- Departure delay against step 4's run, trip by trip (the 42,942 that departed in both): mean -0.01 s,
  p99 1.6 s, p99.9 4.4 s, worst 96.9 s; 948 trips later, 62 earlier.
- Spawn costs more than in step 4's run at 08:00 (19.7 against 13.7 ms a simulated second), the
  forecast pass walking every facility for the cars that end up failing.

The second run was not used: no single clear fix remains. What would come next: at departure a larger
fixed count of routes before giving up (or a reachability test first), so the 371 trips do not fail;
the facility bound also for a re-choice en route; the bay geometry of TASK-503 (`nearBays`' levels,
the sweep) worked out once a lot rather than at a car's first choice; and the warm-up of the first
steps. **For the product's label:** at 100 % the all-coarse region runs at x15 or better throughout,
but single steps of up to seconds remain where a van looks for a bay in a large lot.

## 18. Track 4: loading and edits (2026-12-19)

Branch `claude/traffic-cells-t4`, cut from cc41bda3 (Track 3). Timings: production build on the local
server (`vite preview`), headless GPU Chromium (d3d11), the region opened in 3D, each under the bench
lock; scripts and timing files in the scratch outputs, not in git.

### 18.1 Step 1: the walk graph in a worker

**Target and result.** First 3D frame in 15 s: missed. Before, 38.5 and 39.3 s; after, 36.5 and
36.1 s (the loading screen gone at 35.7 and 35.4 s against 37.8 and 38.4 s, the clock running at 39.8
and 39.4 s against 41.9 and 42.4 s).

**What the profile showed.** Of the 38.5 s, the compile ended at 14.6 s (download 2.7 s, roads 11.7 s);
the walk graph took 4.4 s, the trips 1.7 s and the engine's post 1.5 s, all on the page; then the 3D
build 15.5 s, beside the engine's load in its worker (9.4 s). In the build, the trees and street
furniture (`placeDetails`) took 4.3 s and read no walk graph; the heights read it but took 1.2 s.
So the walk moved to a worker and the placement moved ahead of it, not two-pass heights (decision log).

**What changed.**
- `src/network/walk-wire.ts`, `src/ui/walk-worker.ts`: the walk graph compiled in a worker. The post
  carries what the walk compile reads (traced on Sindelfingen, Zurich's airport and the region with a
  proxy over every object), with the lines of most points packed in one transferred buffer: 207 MB in
  node's serializer and 0.8 s to write, against 374 MB and 2.9 s for the compiled and source city
  without context, rail and transit. The reply carries the graph with its lines packed (0.3 s).
- The crossings. On the region the first worker's graph differed from the page's in 131 links: the
  compile works out crossing placements before it simplifies the junction outlines of a place with a
  walk detail (`endFinish`), the page's walk reads those cached placements, and a copy of the city
  works them out again on the simplified outlines. The post now carries the cached placements and
  styles (`crossingCacheOf`, `adoptCrossingCache`), and the source city the deferred step reads
  (`deferredWalkSource`). The page's own graph is unchanged; whether it should read placements of
  simplified outlines is a question for later, not changed here.
- The worker starts as the open starts. Started at the post, its first message waited 8.2 s (the
  script's start behind the page's work); started early, 1.7 s.
- `src/ui/store.ts`: a large place posts the walk, schedules the trips, marks its `preview`
  `walkPending`; the map then places the trees and street furniture (`map-view.tsx`, measured as
  `load-place-ahead`), and the 3D build takes them from the placement's cache. Then the page adopts
  the graph (`adoptWalk`). A place without a walk detail is unchanged.

**The open after** (the first run; the second within 0.2 s):

| step | start, s | duration, s |
|---|---|---|
| walk post (page) | 14.8 | 0.9 |
| post received in the worker | 14.8 | 1.7 |
| graph compiled in the worker | 16.5 | 4.8 |
| trips (page) | 15.7 | 1.9 |
| trees and street furniture placed (page) | 17.7 | 5.1 |
| reply (waits for the placement) | 21.3 | 1.6 |
| engine post (page) | 22.9 | 1.8 |
| 3D build (page; 15.5 s before) | 24.9 | 10.8 |

**What stands between this and 15 s.** The page itself: the roads' compile ends at 14.8 s (the cells
in workers, then 5.5 s of joining and finishing on the page), and after it the page has its own work
before the 3D build (walk post 0.9 s, trips 1.9 s, placement 5.1 s: 7.9 s; the worker's 6.5 s fits inside
it), the engine's post 1.8 s and the 3D build 10.8 s (rail 2.5 s, tiled geometry 3.2 s, the heights
1.2 s of it). Each of these is on the page's thread; 15 s needs the 3D build or the compile's finish
off it, a larger change than this step.

**Checks.** The worker's graph deep-equal to the page's (`isDeepStrictEqual` of the whole graph,
post and reply by structured clone) on the region, Lübeck, Zurich's airport, Munich, Sindelfingen and
the region's windows w3-3 and w1-2, and in `tests/network/walk-wire.test.ts` (grid and town, with and
without a walk detail). The six hash places identical (15.7's values). A missing field would read as
undefined; a walk compile that comes to read one is caught by the region's deep-equal, which is not in
`npm run check` (it takes 2 minutes).

### 18.2 Step 2: an edit off the page

**Target and result.** No task on the page's thread over 200 ms while an edit runs (a long-task
observer in the test-mode build), the clock live, and the edit's result as today's. In the full region:
not met, and not reachable with a worker, because of the heap (below); the region edits on the page as
before. In a place whose heap has room, such as Lübeck or Munich, the edit's patch and compile now run
in a worker: the page stays live, but one or two tasks of 230 to 460 ms remain (below).

**The heap.** In Chrome a page and its workers, dedicated or shared, share one JS heap:
`jsHeapSizeLimit` is 3,760 MB whatever `--max-old-space-size` says, and a renderer that runs out dies
whole, page included. On a blank page a worker alone passed its test's cap; beside a page holding
1.7 GB, it died at about 60 % of that and took the page with it. The region's page uses 3.3 to 3.7 GB
after it opens, so a worker's copy of its city and a compile do not fit: the first version (a worker
for every place with a walk detail) lost the renderer 40 s into the street's edit and again in phase
5's closure. The edit worker now starts only while the page uses under half its heap, and only where
the heap can be read (`editWorkerFits`).

**The region edits on the page, and its renderer dies there too.** Phase 5's closure (r:2828 closed
to all) on the region, on the page: the renderer was lost about 100 s after the commit, with the
cells on, on cc41bda3 (before Track 4) and on this branch, just after the page came back (its clock
had moved on 90 s); with the cells off on this branch, 110 s after it. Phase 5 committed the same
closure in 115 s with the cells on, on an earlier branch. One of eight opens of the region on this
branch also lost its renderer during the open, before any edit; step 1's walk worker shares the
same heap while the page builds up to 3.3 GB, which may be why. These are the heap's limits, not new
failures of the edit path, but they mean the region cannot be edited in Chrome as it is.

**What would meet the region's target** (on the owner's list, not started): a page heap under about
1.8 GB, for instance the largest structures moved into ArrayBuffers, which do not count against the
3,760 MB; or the compile cut into steps that run a few milliseconds a frame on the page, as the walk
detail's move already does.

**The street's patch.** In node (16 GB heap), phase 5's street on the region (n:22699 to n:47261):
`dispatch` 140 s, the whole `apply` 184 s. A profile of `dispatch`: 115.5 of 131.8 s in four
whole-city `compileWays` (`relocateConnectors`, before and after, for each of the batch's two roads;
one alone 33 to 38 s), 15.9 s in the garbage collector, the rest under 1 s. Not made cheaper (decision
log): compiling the copy's "before" ahead saves one of four compiles at the cost of a whole compile after
every edit, and `createCellRecompiler` does not apply to an edit that adds roads.

**What changed.**
- `src/editor/editor.ts`: `apply`, `undo` and `redo` are step generators, driven on the page as
  before or with an `EditorWork` (`applyWith`, `undoWith`, `redoWith`) that makes the patch and the
  compile elsewhere; `onChange` reports each new city as its patch.
- `src/ui/edit-worker.ts`, `edit-wire.ts`, `edit-client.ts`, `chunks.ts`: the session's edit worker.
  The page sends its city in pieces (the region's: 4,483 pieces, 173 MB, 1.7 s of writing in all, the
  page yielding every 30 ms), then each change as its patch. The worker answers `dispatch` and compiles;
  the compiled city comes back in pieces (the region's: 961, 421 MB) with what compile keeps beside it
  (nodes' extras, signal programs, crossing cache), and its engine view goes straight to the engine's
  worker over a channel (`editPort`, `patchFrom` in the host protocol).
- `src/ui/store.ts`: an edit awaits the worker with the page free (`editInWorker`): the map draws and
  pulls snapshots, a walk detail move under way is dropped. `src/ui/map-view.tsx`: the 2D map after such
  an edit is drawn a slice a frame (`cityflows:edit-map`).
- `src/ui/store.test.ts`, `tests/sim/focus-store.test.ts`: the fake workers run the walk worker's
  (and the edit worker's) own code; step 1's walk worker had never answered them, so a test in each
  timed out.

**Edits in the browser** (test-mode build, local server, headless GPU Chromium; a residential road in
the place's far half closed to all; one run each):

| place | path | commit, s | apply, ms | map, ms | tasks over 200 ms, ms | clock |
|---|---|---|---|---|---|---|
| Lübeck | page (before) | 2.56 | 1,524 | in one task | 1,581, 1,359 | live |
| Lübeck | worker | 2.69 | 1,763 | 1,615 in slices | 462 | live |
| Munich | page (before) | 1.39 | 1,168 | in one task | 1,217, 1,097 | live |
| Munich | worker, cells off | 1.51 | 1,370 | 1,225 in slices | 244, 228 | live |
| Munich | worker, cells on | 1.50 | 1,357 | 1,219 in slices | 256, 243 | live |

The tasks left are the 2D map's, not the edit's: a profile of Lübeck's (unminified build) puts the
busy 2 s after the commit in `buildCity` (1.5 s, sliced), with single steps over 200 ms: the walk
network's shapes (`redrawWalk` calls the one-shot `walkGeometry`, 411 ms, where the 3D build uses
`walkGeometrySteps`) and the terrain (`drawTerrain`, 433 ms, mostly polygon clipping in one call).
The switch to 2D builds the same steps. Cutting them finer is the next step for this target.

**Checks.** `src/ui/edit-wire.test.ts`: on the town, plain and with a walk detail, a street drawn, a
road closed, undo, redo and undo again, with every message a structured clone. The city, the compiled
city with its lane index, nodes' extras, signal programs and crossing cache, and the history are
deep-equal to the page's after each step. Each facility's `source` is the city's own object, and the
engine's city is deep-equal to `simView` of the page's. `src/ui/store.test.ts`: an edit and its undo
in the store go through the worker and patch the engine with `patchFrom`, and the gate's
thresholds. The six hash places identical (15.7's values; the engine is untouched but for the two
requests). `npm run check`: typecheck, lint and format pass; tests 3,414 passed, 2 failed (the known
T523 grid5x5 and town), 5 skipped; `npm run build` passes.

## 19. The cells debug overlay (2026-12-19)

The owner asked for a debug view over the cells: each cell's extent with its entry points, its entry
and expected exit rates live, and per car its delay against its schedule. Branch
`claude/traffic-cells-debug`, cut from `claude/traffic-cells-all` (29f9cb89); local only.

**How to turn it on.** Developer tools (`?debug`, or the Visual quality switch), then Sim state,
Cells in the side panel's developer section; Stats readout adds the busiest cells. It draws only
while cells are on (`?cells`), in 2D and 3D alike (TASK-400's overlay canvas).

**What it draws.**

- Each cell's outline: the convex hull of its nodes. Chosen over a hull of its roads' points because
  it is one cheap polygon a cell and reads at any zoom; a cell whose nodes lie along a corridor gets
  a long thin hull that overlaps its neighbours', which the tooltips and labels sort out. Solid for
  the cell tier, green, amber or red at records / storage under 0.3, under 0.7 and above; dashed
  blue for the queue tier, dashed grey for micro.
- Entry points: every road of a cell a movement reaches from a road of another cell or of the
  corridor, or whose upstream node is not the cell's, with an arrow from the road's start inward
  (pink into a cell-tier cell, blue queue, teal micro), from 0.3 px/m.
- Exit FIFOs with records waiting: a red dot at the exit road's stop line, sized by the count, and
  the count.
- A label at each cell's centre (from 0.08 px/m): `C36 cell 115/1119 g4.22`, and from 0.5 px/m its
  rates: `in 1,631+35 out 579+296/h · exp 1,400 cap 15,453` (entries from another cell or the
  corridor + departures inside it; exits by an exit road + arrivals in it; the model's expected
  exit rate; its exit roads' capacity; with spillback its supply).
- The cars by delay against schedule: records filled, other cars hollow (from 0.5 px/m); green under
  1 min, yellow under 3, orange under 10, red beyond, grey with no schedule (the cells map's bands,
  below); at most 2,500 marks, records first. Each is pickable.
- The stats readout: the records in all cells, the exits with records waiting, the entry roads, and
  the five cells with most records with their rates.
- Details of a picked car (with cells on): its tier and cell; as a record, when it came in, its
  free-flow time in the cell and how much of it is gone, when it is due out (the cell clock's due
  time once set, else the estimate at the cell's g now) and its delay in the cell so far (time in
  the cell less the free-flow time gone); and its trip: scheduled and actual departure, time since,
  the trip's free-flow time and its delay against schedule. Coarse records were pickable already
  (Track 3 draws them in the snapshot); the overlay's marks pick too.

**"Scheduled".** The engine has a trip's planned departure (`TripRequest.departS`) and the roads'
free-flow times (`freeFlowLinkCosts`), no timetable. A car's schedule is: leave at `departS` and
drive every road at free flow. Its delay is the time since `departS` less the free-flow time of the
roads behind it and its share of the one it is on (for a record, the free-flow time its cell's clock
has taken it). So it counts the wait at the origin, the junctions, the cells' g and the exit FIFOs
alike; a respawned trip keeps its first departure, so the time lost before the respawn counts too.

**Rates.** Counted as records come in and leave, by simulated minute, over the last 5 minutes and
the current one (from the run's start while shorter). A record whose previous road (its route's
first) is in the same cell is a departure; one leaving onto its route's last road in the same cell is
an arrival. The expected exit rate is the model's own: records / (g(c, n) x the mean free-flow time
of the records' roads in the cell), an hour. The capacity is the sum of the cell's exit roads'
`3600 / exitS`.

**Read only.** The counters and each car's free-flow time behind it are written as cars move and read
only by the debug snapshot and `inspect`: not in `stateHash`, read by no decision.
`DebugRequest.cells` / `DebugSnapshot.cells` and `VehicleDetail.cells` are in the architecture's
traffic-cells paragraph. The layout (each road's and node's cell) is sent once a layout: its id is a
hash of the cells, and a request naming the id it holds gets none.

**Checks.**

- `tests/sim/traffic-cells-debug.test.ts` (the town, cells of 6 lane-km): the convex hull of a square
  with inner points; the town's hulls hold their nodes, every movement into a cell from outside it
  lands on one of its entries and every entry is reached from outside; the rates equal a count by
  hand of records changing cell over 8.5 minutes (each cell, in and out); a record's Details; and a
  run asking for the overlay every 20 s (with `inspect` on every 7th car) ends with the same state
  hash and metrics as one that never asks.
- The six hash places with cells off, all 18 as before (luebeck 3268268084 3127079114 2520027330 ...
  munich 1147492675 1268507508 4002456265).

**In the browser** (test-mode build on a local server, headless GPU Chromium, 1600 x 900,
`?city=luebeck-region&cells&debug&at=7:50`, the Cells overlay and the stats readout on; screenshots
outside the repository). The region opened in 150 to 245 s: 129 cells (50 micro, 23 queue, 56 cell),
1,412 records, 819 entry roads. The busiest cell at 07:50, C36, held 115 records of a storage of
1,119 at g 4.22 (its calibration table's), took in 1,631 cars an hour from other cells and 35
departures, let out 579 by its exits and 296 arrivals; the model expected 1,400 an hour out, under
its exits' 15,453. The coarse cars' delay against schedule: median 93 s, 90th percentile 260 s, at
most 29 min. In 3D at 12, 3 and 0.9 km, then in 2D, the outlines, labels, entries, marks and the
readout read clearly. A record picked in 3D (vehicle 15378, a record of C36) showed: entered 07:48:00,
0.6 of 1.2 free-flow minutes gone, expected out 07:52:53, 1.9 min late in the cell; departed 07:47:44
as scheduled, 2.7 min since (trip 9.5 min at free flow), 1.8 min late.

- Frame times (median, ms) with the overlay, against a run without it: 3D far 50 to 67 (50), mid 33
  (33), near 17 to 33 (17); 2D 17 (17). A first version rebuilt the outlines and entries with every
  snapshot and cost up to twice the frame time in 3D; they are now a layer of their own, built again
  only when a cell changes tier or load band, and the car marks are capped at 2,500.
- Zooming the 2D map out to the whole region froze the page for minutes in 4 of 6 runs with the
  overlay and in 1 of 2 without it: it is the 2D map's, not the overlay's (a debugger pause in a run
  that did not freeze found the 2D map building its far geometry). Left for the 2D map's own work.
- In a built page the debug inks read their CSS tokens, which the build shortens (`#ffffff` to
  `#fff`); `parseInt('fff', 16)` made the halo and every shortened ink blue, so all TASK-400 overlays
  were blue-cased in builds. The palette now reads a 3-digit colour as 6 (`src/ui/debug-frame.ts`).
- The only console error is the known `THREE.Object3D.add` one.

### The cells map (2026-12-19)

The owner then asked for a plain view of the cells without the scene: the network coloured by cell,
how many cars are simulated in detail and how many exist, and the cars as dots by punctuality.

**How to open it.** `?cells&debug=cellsmap` (with `city=` and `at=` as usual), or developer tools,
Sim state, Cells map. It is 2D only: a city opened with `?debug=cellsmap` starts in 2D, and turning
the switch on leaves 3D. `?debug=` takes any overlay's key (any case, several by commas) for the
visit. The Cells overlay steps aside while the map is on.

**What it shows.** The scene is hidden (terrain, land cover, buildings, labels, vehicle models: the
debug setting that hides it, `setDebugScene(false)`, which the Rendered switch already used) and the
plain canvas shows through. Every road is a line in its cell's colour, from a palette of nine,
assigned by greedy colouring of the cells' neighbours (most neighbours first), so neighbouring cells
differ; corridor roads are light grey. The cell tier's roads are solid and thicker, the queue tier's
dashed, micro's thin. Small arrows mark the entry roads from 0.6 px/m; each cell's number sits at its
centre, quietly. The lines are built again only with the layout or a cell's tier, and drawn into a
picture of their own that is reused while the view stays. Every car on the road in the snapshot is a
dot coloured by its delay against schedule (section 19's definition): under 1 min green, 1 to 3
yellow, 3 to 10 orange, over 10 red, no schedule grey. The tier shows by shape: a filled circle on
the lanes, a square in a queue, a circle with a dark rim for a cell record (every record in view,
Track 3's `coarseCars`). At most 8,000 dots (the snapshot's order: lanes and queues, then records).
Each picks, and Details shows the cell block above. Cars driving inside car parks are left out.

**The summary** (top left, past the inspector; with each snapshot): the clock and speed against real
time (over the last 3 s); cars simulated in detail and those in view; detailed outside the view;
in queues; in cells; on the road in total; coarse cars in view; the on-time share, median and 90th
percentile delay; and the share in each band, which is the legend. The counts are the engine's
(`CellsDebug.summary`): every car driving or queued at its destination, by tier, which sum to the
total, by band, and the median and 90th percentile to 5 s. The in-view counts are the page's, from the
snapshot. Read only, as the rest of the overlay.

**Checks.** The town test adds: the colouring of a wheel of cells and of the town's cells leaves no
two neighbours alike; the summary's tiers and bands sum to the cars on the road, its records equal
the engine's, without a view the snapshot holds every car but the records, and with the whole town
in view the page's in-view counts equal the engine's; the hash test asks alternately for the
overlay's request and the map's (cells alone, a corner of the town in view) and ends with the same
state hash and metrics. `?debug=cellsmap` parses, and the map is off in 3D.

**In the browser** (as above, `?city=luebeck-region&cells&debug=cellsmap&at=7:50`, test-mode build).
Opened in 137 to 212 s, in 2D with no scene. At 07:50 about 6,900 cars on the road: 3,581 in detail,
1,896 in queues, 1,420 in cells; 15% on time, median delay 2.6 min, 90th percentile 6.8 min (42%
1 to 3 min, 41% 3 to 10, 2% over 10, none without a schedule). The whole region (36,736 road lines,
6,897 dots) drew at 16.7 ms a frame (median), the town and street zooms likewise once the map had
settled (the first seconds after a zoom, up to 1.3 s frames, are the 2D map's own building; the
cells map redraws its lines only on a view change). The passes open on the whole region and zoom in,
so the freeze zooming out (above) was not exercised. A record picked at street zoom showed its
Details. No console errors.

- What the summary shows at once: the cars simulated in detail do not follow the camera. At the whole
  region all 3,511 are in view; zoomed to the town 443 of 3,577, at a street in cell C36 3 of 3,606,
  and still 3 after a further 20 s (60 s in another run). The page sends the focus (the 5 km box
  round the street, `focusTrace`), but with cells on the engine's `setFocus` changes nothing unless
  `CellParams.followCamera`, which is off by default (Track 3: the camera never changes traffic), so
  the tiers stay those of the opening focus. Making them follow the camera is a model decision (and
  the hash places would change with the view), not the map's; left for the owner.

## 20. The demo camera and stage-1 puppets (2026-12-20)

The owner's decision: the camera never changes the traffic, but detail should follow a camera as a
display, made up from the coarse state without changing it. A demo camera flies over the cells map;
the owner's own view only watches it. The real run is all coarse; the detail unit is a whole cell;
this stage covers the activation and rule-based puppets. Branch `claude/traffic-cells-demo`, from
f81c5481; local only.

**How to open it.** `?city=luebeck-region&cells&debug=cellsmap&demo=camera&at=7:50`, or developer
tools, Sim state, Demo camera (which turns the cells map on and leaves 3D). Only the URL makes the
run all coarse: the switch alone shows the camera over whatever tiers the run has, and the summary
says so.

**All coarse.** Track 1's all-coarse runs (note 12.3) gave the engine a focus box outside the
region; the page has no such option, so `CellParams.allCoarse` is new, off by default: with it the
run's focus is no cell from the load on, whatever its fixed focus or the place's walk detail, and
`setFocus` changes nothing. `?demo=camera` with `?cells` sets it. Off, nothing changes (the six hash
places as before). On the region every one of the 129 cells is at the cell tier; the corridor still
runs as queues, and about 290 cars stay on lanes (where, below).

**The camera.** A perspective camera on the page: a ground point, a compass heading, a height and a
pitch below the horizon, with a lens 70 degrees across and 45 up and down. On the map: a round icon
at its ground point, a heading handle, its view on the ground as a dashed trapezoid (to 30 km at
most), and its near zone shaded: the trapezoid up to 500 m ahead of the ground point. A tour of 100 s
loops, low most of the time (owner, 2026-12-20: at 120 s with 25 s at 9 km, the activated cells
read as always none): it opens over the old town at 500 m, goes down to Schwartauer Allee at 60 m,
across to Bad Schwartau and along its Lübecker Straße at 80 m, then up to 3,500 m, above the
cut-off, for about 17 s, and back. Elsewhere the same shape flies round the place's middle. The
owner can drag the icon, turn the heading handle and set the height with a slider (30 m to 12 km);
Resume tour returns it to the tour. While it tours, the owner's own 2D view follows it (framing its
footprint, at least 800 m across, never out below 0.35 px/m) until the owner pans or zooms; a
checkbox, or Resume tour, turns that back on. Display only: the owner's view still reaches nothing
of the run. The view stands still while the camera is in the middle half of the screen and the
zoom within 1.6 times of the one wanted, and otherwise glides there in 0.6 s: a view moved every
frame drew the whole cells map again each frame (100 to 170 ms frames headless at street zoom, up
to 2.8 s zoomed out), a still one draws it from its cache (17 ms). The floor of 0.35 px/m keeps
it off about 0.22 px/m, where the 2D map froze for minutes in one headless run of the earlier
eased follow, as with the fast wheel zoom above; that fault is not found yet.

**Activation.** A cell is activated when its hull (the convex hull of its nodes, as on the overlay)
meets the near zone and the camera is under 1,200 m; above, none. A cell stays activated 3 s (wall
time) after it leaves the zone; one that enters activates at once. Activated cells are tinted and
outlined bold in magenta. The summary lists them, the puppets shown, the camera's height against the
cut-off and whether the run is all coarse. The cells' hulls overlap a great deal, so the near zone
activates more cells than its 500 m suggests: three or four at street height, seven at 770 m.

**Puppets.** For every record of an activated cell (at most 3,000 a snapshot), computed in the
engine's debug snapshot (`CellsDebug.puppets`, asked for by `DebugRequest.puppetCells`), never
written back: the record's place on its route as Track 3's coarse dots put it (the cell clock's
free-flow time gone, so that it reaches its exit road's end when it falls due); on the lane its next
movement leaves from; on each lane in order, the one further on first, each at least the length of
the one ahead plus 2 m behind it; a record waiting in its exit's FIFO at its exit road's end, so the
queue packs back from the stop line (past the lane's start it goes on along the lane's line). Drawn
as diamonds with a dark rim, coloured by punctuality; the tooltip says "display, from cell record";
picking one opens the record's Details. Outside the activated cells the records stay dots. While the
demo runs the snapshots' view is the camera's footprint, not the owner's view, and the owner's view
moves neither the walk detail nor the focus.

**Signals.** They run everywhere, not only in micro cells: every step the engine advances every
signal (`intersections.signals`), timed ones by their programme and actuated ones on their detectors
(which in a coarse cell see no car). So a puppet whose next movement is not green stops at its lane's
stop line, and those behind it pack up behind. The cell model itself does not see the signals (its
exits let records out at a rate); the hold is display only: a held puppet stands while its record's
place moves on, and jumps to that place when the light turns green.

**Checks.** `tests/sim/traffic-cells-demo.test.ts`: the footprint and near zone (ahead, within reach,
behind when turned, none at the cut-off, round the ground point looking down); the hysteresis; the
tour's range; the packing (no two puppets on a lane closer than the length ahead plus 2 m, a red light
holds the lead); on the town all coarse at a trip a resident, every cell off the micro tier, puppets
for every record with none overlapping and as many queued on each exit road as its FIFO holds (77 to
121 waiting from 08:00); and the run's state hash and metrics alike with no camera and with two
camera paths across the town (one dipping above the cut-off), each asking every 10 s for the
footprint and the puppets of its activated cells.

**In the browser** (headless, the test-mode build, Lübeck region at 07:50, 129 cells at the cell
tier and none in detail). High over the region (9 km): nothing activated. Coming down past 1,200 m
the near zone activated seven cells (C60, C61, C62, C65, C66, C75, C76) and 676 puppets; at street
height on Schwartauer Allee four or five cells and 320 to 420 puppets; in Bad Schwartau at 80 m four
cells (C9, C18, C20, C21) and 200 puppets. The camera dragged and set by hand, then the owner's view
moved 6 km away: the same cells, pose and puppets. Resume tour put it back on the tour. A puppet's
tooltip reads "Vehicle 13068 · display, from cell record · C62 · 2.3 min late", and clicking it opens
the record's Details (cell tier "Cell record · cell 62"). Frames p50 16.7 ms and p95 16.7 to 33 ms
throughout, with no console errors. Two hooks for the checks: `setDemoCamera(pose | null)` and
`setView2D(centre, zoom | null)`.

**What the puppets show of the coarse state.** The activated cells run 1.4 to 2.3 times their
free-flow time while 3 to 12 % full (C65: 2.26 at 11.7 %; C60: 1.51 at 9 %). Nearly nothing waits
at an exit: at 07:51 three records in the whole region sat in exit FIFOs. So the delay shows as
every puppet in a cell creeping at its free-flow speed over g, evenly, on empty roads, not as queues
at the junctions where it would arise; the cell's slowdown has no visible cause. Placing records by
their clock also stacks them: about 8 % of the puppets (22 to 27 of 270 to 320) had to be pushed back
by the gap rule behind another on the same lane. In a run with every cell coarse about 285 cars
still drive on lanes in detail, on roads that are in no cell (the most 3 km west of Bad Schwartau
and at the airport), besides about 1,300 in the corridor's queues.

**A freeze that is not the demo's.** In headless Chromium, wheeling the owner's view from the whole
region to about 0.22 px a metre in a second left the page without a frame for minutes, with the
debugger unable to pause it (native work, not a script loop). The same zoom with the demo camera off
(`?cells&debug=cellsmap`) froze the same way; zoomed a step at a time, with the camera descending
through the same cells, frames stayed at 16.7 ms. It belongs to the cells map or the 2D map, not to
this stage.
