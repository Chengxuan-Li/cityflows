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
jammed in the reference to the end and drain in the run. Cells 47, 48, 50, 18 and 9 hold 200 to 410 cars
each at 09:00 in the reference (near their most from 08:30) and 40 to 85 in the run (attempt 1 below),
which empties them from 08:15. Cell 47 lets out 1,300 to 1,700 vehicles an hour in its jam in the reference (325 to 427 a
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
