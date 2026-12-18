import { createRandom } from '../geo/random';
import type { CompiledCity } from '../network';
import { partitionCells } from '../network/cells';
import { roadBasis } from '../network/road-basis';
import type { CellNoise, routeCosts } from './costs';
import { ACCESS_DELIVERY, ACCESS_YES, ACCESS_ZONE, type RoadGraph } from './graph';
import { MinHeap } from './heap';
import type { LinkCosts, RouteRequest } from './index';

// Traffic cells, phase 1 (docs/decisions/2026-12-17-traffic-cells.md, section 4.4): Customizable
// Route Planning (Delling, Goldberg, Pajor and Werneck, 2011; OSRM's multi-level Dijkstra) on the
// road graph, one level. The cells are phase 0's (`partitionCells`); a road belongs to the cell of
// its downstream junction, so every movement into a road of another cell crosses the cut. Per
// class graph and set of link costs, each cell keeps the least cost from each of its entries (a
// road with a movement in from another cell) to each of its exits (a road with a movement out to
// another cell) over its own through roads, the tree of each entry's search to unpack them, and the
// least cost from each of its roads to each exit.
//
// A query searches in full the cells of its origin and destination roads and every cell holding a
// restricted road (access `destination` or `private`) of a zone the trip may use; elsewhere it
// takes an exit's table column, then an entry's movements into the cell. Restricted roads are left
// out of the tables (and delivery roads, but from the tables of delivery trips), so a zone's roads
// are reached only from the searched cells, as `roadAccessFilter` allows them.
//
// The query runs backward, from the destination road until it settles the origin road (Dijkstra on
// the overlay). Besides the route it gives the lane search (lane-search.ts, which most requests need:
// a chain that changes lanes may cost more than another) its bound: a road's least cost to the
// destination, exact where the search settled it, through the cell's road-to-exit costs and the
// exits' settled costs inside a cell, and at least the origin's cost anywhere else. Landmarks bound
// the lane search far less tightly, and it took more time than the road search.
//
// The corridor layer (motorways, trunk roads and their ramps, `corridorRoads`) belongs to no cell:
// its roads are searched in full by every query. That keeps a cell's tables to its own streets (the
// cell model of phase 2 leaves the corridor out of its aggregate too, section 4.2), and keeps the
// query exact without a second kind of cell: a corridor road is a searched road like those of the
// origin's cell, and a movement between it and a cell is a cut like any other.
//
// Noise (section 4.4): a searched road keeps its own factor per request (`routeCosts`); every road
// of a cell the query does not search takes that cell's factor, one per cell and request, drawn
// from the request's seed. That is a cost per road for the whole request, so the table rows (least
// costs at factor 1) scale by the cell's factor exactly, and the lane search that may follow uses
// the same weights. Without noise every factor is 1 and the route costs what the plain search's
// does.

export interface OverlayOptions {
  /** The cells' size in lane-km (`partitionCells`); 25 from phase 0's report. */
  targetLaneKm?: number;
}

/** Requests a set of link costs answers by the plain search before its tables are worked out (as
 * the landmarks wait, landmarks.ts): costs made for one route each (the lap check's) never get
 * tables. */
const USES_BEFORE_TABLES = 16;

/** A class graph's cells, entries and exits; for delivery trips or the others. */
export interface CellLayout {
  cellCount: number;
  /** Each road's cell; -1 for a corridor road, searched by every query. */
  cell: Int32Array;
  /** Roads the tables may cross: in a cell, access `yes` (or `delivery`, for delivery trips). */
  through: Uint8Array;
  /** Per cell in compressed rows: its through roads, entries and exits, by road index; each road's
   * index in its cell's row (-1 for none). */
  roadStart: Int32Array;
  roads: Int32Array;
  local: Int32Array;
  entryStart: Int32Array;
  entries: Int32Array;
  entryIndex: Int32Array;
  exitStart: Int32Array;
  exits: Int32Array;
  exitIndex: Int32Array;
  /** Where each cell's table (entries x exits), trees (entries x roads) and road-to-exit costs
   * (roads x exits) start. */
  tableStart: Int32Array;
  treeStart: Int32Array;
  toExitStart: Int32Array;
  /** The graph's edges into each road in compressed rows, with the roads they leave and their
   * cheapest penalties. */
  inStart: Int32Array;
  inFrom: Int32Array;
  inPenalty: Float64Array;
  /** The cells holding restricted roads, by zone. */
  zoneCells: Map<number, number[]>;
  /** The tables by link costs, once worked out; before that, the version asked and how often. */
  tables: WeakMap<LinkCosts, Tables>;
  asks: WeakMap<LinkCosts, { version: number; uses: number }>;
}

export interface Tables {
  /** The link costs' version the tables hold, and the times they were worked out from. */
  version: number;
  times: Float64Array | null;
  /** Least costs entry to exit at factor 1 (Infinity: none inside the cell). */
  table: Float64Array;
  /** Per entry, each road's predecessor on its least-cost way from the entry (local indices). */
  tree: Uint16Array | Int32Array;
  /** Least costs from each road of a cell to each of its exits at factor 1. */
  toExit: Float64Array;
}

type Weights = ReturnType<typeof routeCosts>;

function buildLayout(
  graph: RoadGraph,
  cell: Int32Array,
  cellCount: number,
  delivery: boolean,
): CellLayout {
  const { edgeStart, edgeTo, edgePenalty, access, zone } = graph;
  const count = edgeStart.length - 1;
  const edges = edgeStart[count]!;
  const inStart = new Int32Array(count + 1);
  for (let e = 0; e < edges; e++) inStart[edgeTo[e]! + 1]!++;
  for (let r = 0; r < count; r++) inStart[r + 1]! += inStart[r]!;
  const inFrom = new Int32Array(edges);
  const inPenalty = new Float64Array(edges);
  const at = inStart.slice(0, count);
  for (let q = 0; q < count; q++)
    for (let e = edgeStart[q]!, end = edgeStart[q + 1]!; e < end; e++) {
      const i = at[edgeTo[e]!]!++;
      inFrom[i] = q;
      inPenalty[i] = edgePenalty[e]!;
    }
  const through = new Uint8Array(count);
  for (let r = 0; r < count; r++)
    through[r] = +(
      cell[r]! >= 0 &&
      (access[r] === ACCESS_YES || (delivery && access[r] === ACCESS_DELIVERY))
    );
  const isEntry = new Uint8Array(count);
  const isExit = new Uint8Array(count);
  for (let q = 0; q < count; q++)
    for (let e = edgeStart[q]!, end = edgeStart[q + 1]!; e < end; e++) {
      const r = edgeTo[e]!;
      if (cell[r] === cell[q]) continue;
      if (through[r]) isEntry[r] = 1;
      if (through[q]) isExit[q] = 1;
    }
  const rows = (member: Uint8Array) => {
    const start = new Int32Array(cellCount + 1);
    for (let r = 0; r < count; r++) if (member[r]) start[cell[r]! + 1]!++;
    for (let c = 0; c < cellCount; c++) start[c + 1]! += start[c]!;
    const list = new Int32Array(start[cellCount]!);
    const index = new Int32Array(count).fill(-1);
    const fill = start.slice(0, cellCount);
    for (let r = 0; r < count; r++)
      if (member[r]) {
        const at = fill[cell[r]!]!++;
        list[at] = r;
        index[r] = at - start[cell[r]!]!;
      }
    return { start, list, index };
  };
  const roads = rows(through);
  const entries = rows(isEntry);
  const exits = rows(isExit);
  const tableStart = new Int32Array(cellCount + 1);
  const treeStart = new Int32Array(cellCount + 1);
  const toExitStart = new Int32Array(cellCount + 1);
  for (let c = 0; c < cellCount; c++) {
    const n = entries.start[c + 1]! - entries.start[c]!;
    const x = exits.start[c + 1]! - exits.start[c]!;
    const size = roads.start[c + 1]! - roads.start[c]!;
    tableStart[c + 1] = tableStart[c]! + n * x;
    treeStart[c + 1] = treeStart[c]! + n * size;
    toExitStart[c + 1] = toExitStart[c]! + size * x;
  }
  const zoneCells = new Map<number, number[]>();
  for (let r = 0; r < count; r++) {
    if (access[r] !== ACCESS_ZONE || cell[r]! < 0) continue;
    const list = zoneCells.get(zone[r]!) ?? [];
    if (!list.includes(cell[r]!)) list.push(cell[r]!);
    zoneCells.set(zone[r]!, list);
  }
  return {
    cellCount,
    cell,
    through,
    roadStart: roads.start,
    roads: roads.list,
    local: roads.index,
    entryStart: entries.start,
    entries: entries.list,
    entryIndex: entries.index,
    exitStart: exits.start,
    exits: exits.list,
    exitIndex: exits.index,
    tableStart,
    treeStart,
    toExitStart,
    inStart,
    inFrom,
    inPenalty,
    zoneCells,
    tables: new WeakMap(),
    asks: new WeakMap(),
  };
}

/** The overlay's state for one route request at a time: the cells it searches, their noise. */
export interface OverlayRequest extends CellNoise {
  layout: CellLayout;
  /** The tables for the request's link costs, or null while they wait (`USES_BEFORE_TABLES`). */
  tables: Tables | null;
}

export function createOverlay({ targetLaneKm = 25 }: OverlayOptions = {}) {
  const partitions = new WeakMap<
    CompiledCity,
    { version: number; cell: Int32Array; count: number }
  >();
  const layouts = new WeakMap<RoadGraph, (CellLayout | undefined)[]>();
  /** Per basis, the layouts made for it (`customize` reworks them all). */
  const made = new WeakMap<CompiledCity, { version: number; layouts: CellLayout[] }>();
  const graphOf = new WeakMap<CellLayout, RoadGraph>();
  const heap = new MinHeap();
  let dist = new Float64Array(0);
  // The request's searched cells (by stamp) and cell factors (by stamp).
  let searchedStamps = new Uint32Array(0);
  let factorStamps = new Uint32Array(0);
  let factors = new Float64Array(0);
  let stamp = 0;
  // The backward search: each road's cost to the destination and the next road towards it, valid
  // for this search's stamp (reached), final once settled; and its bound from the origin (the
  // A* potential), valid for the stamp (bounded).
  let toGo = new Float64Array(0);
  let nextRoad = new Int32Array(0);
  let reached = new Uint32Array(0);
  let settled = new Uint32Array(0);
  let fromOrigin = new Float64Array(0);
  let bounded = new Uint32Array(0);
  let searchStamp = 0;

  function cellsOf(compiled: CompiledCity) {
    const basis = roadBasis(compiled);
    let entry = partitions.get(basis);
    if (entry?.version !== basis.version) {
      const partition = partitionCells(basis, { targetLaneKm });
      const level = partition.levels[0]!;
      entry = {
        version: basis.version,
        cell: Int32Array.from(level.road, (c, r) => (partition.corridor[r] ? -1 : c)),
        count: level.count,
      };
      partitions.set(basis, entry);
    }
    return entry;
  }

  function layoutFor(compiled: CompiledCity, graph: RoadGraph, delivery: boolean) {
    let pair = layouts.get(graph);
    if (!pair) layouts.set(graph, (pair = []));
    const slot = delivery ? 1 : 0;
    let layout = pair[slot];
    if (!layout) {
      const { cell, count } = cellsOf(compiled);
      layout = pair[slot] = buildLayout(graph, cell, count, delivery);
      const basis = roadBasis(compiled);
      let list = made.get(basis);
      if (list?.version !== basis.version)
        made.set(basis, (list = { version: basis.version, layouts: [] }));
      list.layouts.push(layout);
      graphOf.set(layout, graph);
    }
    return layout;
  }

  /** One cell's tables, trees and road-to-exit costs under `times`: a search from each entry over
   * the cell's through roads and one from each exit over the edges into them, each movement costing
   * its road's time plus its cheapest penalty (the road search's weight at factor 1). */
  function customizeCell(
    layout: CellLayout,
    graph: RoadGraph,
    times: Float64Array,
    tables: Tables,
    c: number,
  ) {
    const { cell, through, roadStart, roads, local, entryStart, entries, exitStart, exits } =
      layout;
    const { edgeStart, edgeTo, edgePenalty } = graph;
    const r0 = roadStart[c]!;
    const size = roadStart[c + 1]! - r0;
    const x0 = exitStart[c]!;
    const exitCount = exitStart[c + 1]! - x0;
    if (dist.length < size) dist = new Float64Array(size);
    const { table, tree } = tables;
    for (let i = 0, n = entryStart[c + 1]! - entryStart[c]!; i < n; i++) {
      const tree0 = layout.treeStart[c]! + i * size;
      dist.fill(Infinity, 0, size);
      const start = local[entries[entryStart[c]! + i]!]!;
      dist[start] = 0;
      heap.clear();
      heap.push(start, 0);
      for (let u = heap.pop(); u !== undefined; u = heap.pop()) {
        const at = heap.cost;
        if (at > dist[u]!) continue;
        const road = roads[r0 + u]!;
        for (let e = edgeStart[road]!, end = edgeStart[road + 1]!; e < end; e++) {
          const next = edgeTo[e]!;
          if (cell[next] !== c || !through[next]) continue;
          const v = local[next]!;
          const total = at + (times[next]! + edgePenalty[e]!);
          if (total < dist[v]!) {
            dist[v] = total;
            tree[tree0 + v] = u;
            heap.push(v, total);
          }
        }
      }
      const row = layout.tableStart[c]! + i * exitCount;
      for (let j = 0; j < exitCount; j++) table[row + j] = dist[local[exits[x0 + j]!]!]!;
    }
    // Each road's least cost to each exit: a search from the exit over the edges into the roads.
    const { inStart, inFrom, inPenalty } = layout;
    const { toExit } = tables;
    const base = layout.toExitStart[c]!;
    for (let j = 0; j < exitCount; j++) {
      dist.fill(Infinity, 0, size);
      const start = local[exits[x0 + j]!]!;
      dist[start] = 0;
      heap.clear();
      heap.push(start, 0);
      for (let u = heap.pop(); u !== undefined; u = heap.pop()) {
        const at = heap.cost;
        if (at > dist[u]!) continue;
        const road = roads[r0 + u]!;
        for (let i = inStart[road]!, end = inStart[road + 1]!; i < end; i++) {
          const before = inFrom[i]!;
          if (cell[before] !== c || !through[before]) continue;
          const v = local[before]!;
          const total = at + (times[road]! + inPenalty[i]!);
          if (total < dist[v]!) {
            dist[v] = total;
            heap.push(v, total);
          }
        }
      }
      for (let v = 0; v < size; v++) toExit[base + v * exitCount + j] = dist[v]!;
    }
  }

  function tablesOf(layout: CellLayout, costs: LinkCosts) {
    let tables = layout.tables.get(costs);
    if (!tables) {
      let largest = 0;
      for (let c = 0; c < layout.cellCount; c++)
        largest = Math.max(largest, layout.roadStart[c + 1]! - layout.roadStart[c]!);
      const treeSize = layout.treeStart[layout.cellCount]!;
      tables = {
        version: -1,
        times: null,
        table: new Float64Array(layout.tableStart[layout.cellCount]!),
        tree: largest < 0xffff ? new Uint16Array(treeSize) : new Int32Array(treeSize),
        toExit: new Float64Array(layout.toExitStart[layout.cellCount]!),
      };
      layout.tables.set(costs, tables);
    }
    return tables;
  }

  /** Works out the tables of the cells whose roads' times differ from those the tables hold (all
   * of them the first time); returns how many. */
  function refresh(layout: CellLayout, costs: LinkCosts, times: Float64Array) {
    const graph = graphOf.get(layout)!;
    const tables = tablesOf(layout, costs);
    if (tables.version === costs.version && tables.times) return 0;
    const changed = new Uint8Array(layout.cellCount);
    const before = tables.times;
    const { cell, through } = layout;
    for (let r = 0; r < times.length; r++)
      if (through[r] && (!before || before[r] !== times[r])) changed[cell[r]!] = 1;
    let count = 0;
    for (let c = 0; c < layout.cellCount; c++)
      if (changed[c]) {
        customizeCell(layout, graph, times, tables, c);
        count++;
      }
    tables.version = costs.version;
    tables.times = times;
    return count;
  }

  return {
    layoutFor,
    /** Traffic cells, phase 5: `compiled`'s cells are `cell` (each road's, -1 on the corridor), for
     * the layouts made for it from now on. */
    adoptCells(compiled: CompiledCity, cell: Int32Array, count: number) {
      const basis = roadBasis(compiled);
      partitions.set(basis, { version: basis.version, cell, count });
    },
    /**
     * Phase 2's customization: brings the tables of every class graph's cells worked out so far
     * for `costs` (`times`: their travel times, a copy the caller does not change while the version
     * stands) to its version, recomputing only the cells whose roads' times changed. Returns the
     * cells recomputed.
     */
    customize(compiled: CompiledCity, costs: LinkCosts, times: Float64Array) {
      const basis = roadBasis(compiled);
      const list = made.get(basis);
      if (list?.version !== basis.version) return 0;
      let count = 0;
      for (const layout of list.layouts) count += refresh(layout, costs, times);
      return count;
    },
    /** The request's searched cells and cell factors, and its tables when they are worked out. */
    begin(
      compiled: CompiledCity,
      graph: RoadGraph,
      request: RouteRequest,
      from: number,
      to: number,
      near: number[],
      costs: LinkCosts,
      times: Float64Array,
    ): OverlayRequest {
      const layout = layoutFor(compiled, graph, request.purpose === 'delivery');
      const { cell, cellCount } = layout;
      if (searchedStamps.length < cellCount) {
        searchedStamps = new Uint32Array(cellCount);
        factorStamps = new Uint32Array(cellCount);
        factors = new Float64Array(cellCount);
        stamp = 0;
      }
      if (stamp === 0xffffffff) {
        searchedStamps.fill(0);
        factorStamps.fill(0);
        stamp = 0;
      }
      const current = ++stamp;
      const search = (c: number) => {
        if (c >= 0) searchedStamps[c] = current;
      };
      search(cell[from]!);
      search(cell[to]!);
      for (const zone of near) for (const c of layout.zoneCells.get(zone) ?? []) search(c);
      let tables = layout.tables.get(costs) ?? null;
      if (tables?.version !== costs.version) {
        let ask = layout.asks.get(costs);
        if (!ask) layout.asks.set(costs, (ask = { version: costs.version, uses: 0 }));
        if (ask.version !== costs.version) {
          ask.version = costs.version;
          ask.uses = 0;
        }
        if (++ask.uses >= USES_BEFORE_TABLES) {
          refresh(layout, costs, times);
          tables = layout.tables.get(costs)!;
        } else tables = null;
      }
      const { noise, seed } = request;
      return {
        layout,
        tables,
        cell,
        searched: (c) => searchedStamps[c] === current,
        factor: (c) => {
          if (noise === 0) return 1;
          if (factorStamps[c] !== current) {
            factorStamps[c] = current;
            factors[c] = 1 + noise * createRandom(seed).derive(`cell:${c}`).uniform(-1, 1);
          }
          return factors[c]!;
        },
      };
    },
    /**
     * The road search over the overlay, backward from `to` until it settles `from`: searched
     * roads by the edges into them, other cells by their tables' columns, then unpacked to roads.
     * `bounds.from` bounds the cost from `from` to each road (consistent, as the landmarks'):
     * the search is then an A* towards `from`; `bounds.to`, from each road to `to`, adds to
     * the lane search's.
     * The path's cost is the road chain's under `weights`, summed in the plain search's order;
     * `aboveBound` when every path costs at least `boundS`; `estimate` bounds each road's
     * cost to `to` for the lane search.
     */
    search(
      at: OverlayRequest,
      graph: RoadGraph,
      from: number,
      to: number,
      weights: Weights,
      permits: (road: number) => boolean,
      boundS: number | undefined,
      bounds: {
        from: ((road: number) => number) | undefined;
        to: ((road: number) => number) | undefined;
      },
    ): {
      path: { nodes: number[]; costS: number } | null;
      aboveBound: boolean;
      estimate: (road: number) => number;
    } {
      const { layout, searched, factor } = at;
      const { table, tree, toExit } = at.tables!;
      const { cell, local, entryIndex, exitIndex, entryStart, entries, exitStart, exits } = layout;
      const { tableStart, inStart, inFrom, inPenalty } = layout;
      const { transition } = weights;
      const count = cell.length;
      if (toGo.length < count) {
        toGo = new Float64Array(count);
        nextRoad = new Int32Array(count);
        reached = new Uint32Array(count);
        settled = new Uint32Array(count);
        fromOrigin = new Float64Array(count);
        bounded = new Uint32Array(count);
        searchStamp = 0;
      }
      if (searchStamp === 0xffffffff) {
        reached.fill(0);
        settled.fill(0);
        bounded.fill(0);
        searchStamp = 0;
      }
      const current = ++searchStamp;
      const potential = (r: number) => {
        if (bounded[r] !== current) {
          bounded[r] = current;
          fromOrigin[r] = bounds.from ? bounds.from(r) : 0;
        }
        return fromOrigin[r]!;
      };
      const limit = boundS === undefined ? Infinity : boundS - weights.originCost;
      let cost = 0;
      let road = to;
      const relax = (before: number, step: number) => {
        const total = cost + step;
        if (reached[before] === current && total >= toGo[before]!) return;
        // A road the origin cannot reach is not on its way.
        const bound = potential(before);
        if (bound === Infinity) return;
        reached[before] = current;
        toGo[before] = total;
        nextRoad[before] = road;
        heap.push(before, total + bound);
      };
      heap.clear();
      reached[to] = current;
      toGo[to] = 0;
      nextRoad[to] = -1;
      // `to` out of the origin's reach: no path.
      if (potential(to) !== Infinity) heap.push(to, fromOrigin[to]!);
      let found = false;
      let aboveBound = false;
      // The least cost from `from` through a road not settled when `from` is: at least this.
      let least = 0;
      for (let r = heap.pop(); r !== undefined; r = heap.pop()) {
        if (settled[r] === current || heap.cost > toGo[r]! + fromOrigin[r]!) continue;
        settled[r] = current;
        cost = toGo[r]!;
        road = r;
        least = heap.cost;
        if (r === from) {
          found = true;
          break;
        }
        if (least >= limit) {
          aboveBound = true;
          break;
        }
        const c = cell[r]!;
        if (c < 0 || searched(c)) {
          for (let i = inStart[r]!, end = inStart[r + 1]!; i < end; i++) {
            const before = inFrom[i]!;
            if (permits(before)) relax(before, transition(r, inPenalty[i]!));
          }
          continue;
        }
        const exit = exitIndex[r]!;
        if (exit >= 0) {
          const x0 = exitStart[c]!;
          const exitCount = exitStart[c + 1]! - x0;
          const e0 = entryStart[c]!;
          const column = tableStart[c]! + exit;
          const f = factor(c);
          for (let i = 0, n = entryStart[c + 1]! - e0; i < n; i++) {
            const t = table[column + i * exitCount]!;
            const entry = entries[e0 + i]!;
            if (t !== Infinity && entry !== r) relax(entry, t * f);
          }
        }
        if (entryIndex[r]! >= 0)
          for (let i = inStart[r]!, end = inStart[r + 1]!; i < end; i++) {
            const before = inFrom[i]!;
            if (cell[before] !== c && permits(before)) relax(before, transition(r, inPenalty[i]!));
          }
      }
      // Every road not settled costs at least the origin's cost to the destination less its bound
      // from the origin (A*'s order; the bound is consistent, so is this).
      const floor = (r: number) => least - potential(r);
      // The larger of two consistent bounds is one.
      const toward = bounds.to;
      const atLeast = (r: number, value: number) => {
        if (!toward) return value;
        const bound = toward(r);
        return bound > value ? bound : value;
      };
      // A road's bound a little under its cost: the lane search sums the same weights in another
      // order (the landmarks keep the same margins).
      const under = (value: number) => Math.max(0, value * (1 - 1e-9) - 1e-6);
      const estimate = (r: number) => {
        const c = cell[r]!;
        if (c < 0 || searched(c))
          return settled[r] === current ? under(toGo[r]!) : atLeast(r, under(floor(r)));
        const v = local[r]!;
        if (v < 0) return atLeast(r, under(floor(r)));
        const x0 = exitStart[c]!;
        const exitCount = exitStart[c + 1]! - x0;
        const row = layout.toExitStart[c]! + v * exitCount;
        const f = factor(c);
        let best = Infinity;
        for (let j = 0; j < exitCount; j++) {
          const t = toExit[row + j]!;
          if (t === Infinity) continue;
          const x = exits[x0 + j]!;
          const total = t * f + (settled[x] === current ? toGo[x]! : floor(x));
          if (total < best) best = total;
        }
        return best === Infinity ? Infinity : atLeast(r, under(best));
      };
      if (!found) return { path: null, aboveBound, estimate };
      const { roadStart, roads, treeStart } = layout;
      const { edgeStart, edgeTo, edgePenalty } = graph;
      const nodes = [from];
      const stretch: number[] = [];
      for (let a = from; a !== to;) {
        const b = nextRoad[a]!;
        const c = cell[a]!;
        if (c >= 0 && c === cell[b] && !searched(c)) {
          const r0 = roadStart[c]!;
          const tree0 = treeStart[c]! + entryIndex[a]! * (roadStart[c + 1]! - r0);
          const start = local[a]!;
          stretch.length = 0;
          for (let v = local[b]!; v !== start; v = tree[tree0 + v]!) stretch.push(roads[r0 + v]!);
          for (let k = stretch.length - 1; k >= 0; k--) nodes.push(stretch[k]!);
        } else nodes.push(b);
        a = b;
      }
      let costS = weights.originCost;
      for (let i = 1; i < nodes.length; i++) {
        const a = nodes[i - 1]!;
        const b = nodes[i]!;
        let penaltyS = Infinity;
        for (let e = edgeStart[a]!, end = edgeStart[a + 1]!; e < end; e++)
          if (edgeTo[e] === b) penaltyS = edgePenalty[e]!;
        costS += transition(b, penaltyS);
      }
      return { path: { nodes, costS }, aboveBound, estimate };
    },
    /** For benches: the layout's sizes and the tables' memory for `costs`. */
    stats(compiled: CompiledCity, graph: RoadGraph, delivery: boolean, costs?: LinkCosts) {
      const layout = layoutFor(compiled, graph, delivery);
      const tables = costs && layout.tables.get(costs);
      const cellRoads = Array.from(
        { length: layout.cellCount },
        (_, c) => layout.roadStart[c + 1]! - layout.roadStart[c]!,
      );
      return {
        cells: layout.cellCount,
        corridorRoads: layout.cell.reduce((n, c) => n + +(c < 0), 0),
        throughRoads: layout.roads.length,
        entries: layout.entries.length,
        exits: layout.exits.length,
        largestCell: Math.max(0, ...cellRoads),
        tableBytes: tables
          ? tables.table.byteLength + tables.tree.byteLength + tables.toExit.byteLength
          : 0,
      };
    },
  };
}

export type Overlay = ReturnType<typeof createOverlay>;
