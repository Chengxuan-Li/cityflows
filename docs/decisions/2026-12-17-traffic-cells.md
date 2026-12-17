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
- **Propagation.** The owner's example as a scenario: the arrival curve at the demand cell and the flows
  along the way, cells against full micro with the same edit.
- **Settling.** After a change of tier, the minutes until the micro cells' measures re-enter the band.
- **Oscillation.** The variance of the flows across cut roads over time, against the reference's.
- **Cost.** Steps per wall second at 07:30, 08:00 and 08:15; memory; time to the first 3D frame with moving
  cars.
- The reference runs take hours of CPU: one heavy run at a time under the bench lock, recorded once per
  engine version and reused.

## 6. Phases

Every phase sits behind a switch, off by default, with the six hash places identical when it is off. Each phase
ends with a report to the owner (numbers, pictures, what failed); the next phase starts after the owner's review.

| Phase | What | Size | Passes when |
|---|---|---|---|
| 0 | Partition at import, its report and picture | S | no junction group cut; sizes balanced; cut size reported for three cell sizes |
| 1 | Overlay router as a second route provider | M | same least cost as A* on 10,000 random pairs without noise; faster per query; route diversity inside the band with noise |
| 2 | Cell model, corridor layer, tiers, in the engine, headless | L | the pass rule on the region 07:00 to 09:00 at three demand levels; at least x10 at 08:00 in node |
| 3 | Tier changes and opening at a later time | M | counts and trips conserved exactly; settling within 5 simulated minutes |
| 4 | Per-cell compile, archive, the load path | L | the region opens to a 3D frame with moving cars in 15 s or less on the local server |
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
