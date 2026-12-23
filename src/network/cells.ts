import { MinHeap } from '../geo/heap';
import type { Vec2 } from '../geo/vec2';
import { vehicleClasses } from '../schema';
import type { CompiledCity } from './types';

// Traffic cells, phase 0 (docs/decisions/2026-12-17-traffic-cells.md, sections 4.1 and 4.2): a
// partition of the junctions into cells, nested in levels, for the overlay router and the cell
// model. Pure and deterministic: dense indices, fixed iteration order, no randomness.
//
// Method: recursive bisection by inertial flow (Schild and Sommer, "On Balanced Separators in Road
// Networks", 2015). The junction units (below) are projected on four directions; the first and the
// last stretch by lane-km become source and sink, and a minimum cut between them (Dinic) on the
// unit graph, whose edges are the roads weighted by `cutCost`, splits the set. The direction with
// the cheapest cut wins. A set is split until it holds about `targetLaneKm`; it is split in two
// shares of whole cells, so the leaves come out near the target.

export interface CellOptions {
  /** The lane-km (lanes x length of the roads outside the corridor layer) a cell aims at. */
  targetLaneKm: number;
  /** At most this many cells form a group of the next level, and this many groups one above. */
  fanout?: number;
  /** Levels: cells, groups of cells, groups of those (2 or 3). */
  levels?: number;
  /** How far the cut may move from the balanced split: the source and the sink stop short of it by
   * this share of the smaller side's lane-km. */
  slack?: number;
}

export interface CellLevel {
  count: number;
  /** The cell of each compiled node. */
  node: Int32Array;
  /** The cell of each road: its downstream node's (`road.to`). */
  road: Int32Array;
  /** Each cell's cell at the next level; empty at the top level. */
  parent: Int32Array;
}

export interface CellPartition {
  /** Finest first. Cell ids follow the bisection depth first, so a group's cells are consecutive. */
  levels: CellLevel[];
  /** 1 for a road of the corridor layer (`corridorRoads`): in a cell, but not in its aggregate. */
  corridor: Uint8Array;
  /** Each node's junction unit (`junctionUnits`), as a dense index. */
  unit: Int32Array;
}

const highway = (roadClass: string) => roadClass === 'motorway' || roadClass === 'trunk';

/** Section 4.2: motorways, trunk roads, and the ramps that join them, through other ramps too (a
 * `primary_link` between two ordinary roads stays out). */
export function corridorRoads(compiled: CompiledCity): Uint8Array {
  const corridor = new Uint8Array(compiled.roads.length);
  const ramps: number[][] = compiled.nodes.map(() => []);
  const onHighway = new Uint8Array(compiled.nodes.length);
  for (const road of compiled.roads) {
    if (highway(road.roadClass)) {
      corridor[road.idx] = 1;
      onHighway[road.from] = onHighway[road.to] = 1;
    } else if (road.roadClass === 'ramp') {
      ramps[road.from]!.push(road.idx);
      ramps[road.to]!.push(road.idx);
    }
  }
  const queue: number[] = [];
  for (const road of compiled.roads)
    if (road.roadClass === 'ramp' && (onHighway[road.from] || onHighway[road.to])) {
      corridor[road.idx] = 1;
      queue.push(road.idx);
    }
  while (queue.length) {
    const road = compiled.roads[queue.pop()!]!;
    for (const end of [road.from, road.to])
      for (const next of ramps[end]!)
        if (!corridor[next]) {
          corridor[next] = 1;
          queue.push(next);
        }
  }
  return corridor;
}

/** A roundabout ring is a cycle of one-way roads at most this long... */
const RING_MAX_M = 400;
/** ...and round: its farthest point from the centre at most this many times its nearest. */
const RING_ROUNDNESS = 1.35;

/**
 * The nodes the cut never separates, as each node's unit: the smallest node index in it. A unit
 * joins the members of a junction group (which replaced the importer's consolidated junctions,
 * TASK-131), the nodes of a roundabout ring (an editable roundabout's ring roads, or a short round
 * cycle of one-way roads, as an OSM `junction=roundabout` ring compiles), and the ends of the roads
 * whose traffic stops at one airside crossing (an airside area; areas sharing a node join).
 */
export function junctionUnits(compiled: CompiledCity): Int32Array {
  const { nodes, roads } = compiled;
  const parent = Int32Array.from(nodes, (_, i) => i);
  const find = (i: number) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra < rb) parent[rb] = ra;
    else if (rb < ra) parent[ra] = rb;
  };
  for (const group of compiled.groups ?? []) for (const n of group.nodes) union(group.nodes[0]!, n);
  for (const road of roads) if (road.roundaboutRing) union(road.from, road.to);
  for (const ring of roundaboutRings(compiled))
    for (const r of ring) union(roads[r]!.from, roads[r]!.to);
  for (const crossing of compiled.airside?.crossings ?? []) {
    const ends = crossing.stops.flatMap(({ lane }) => {
      const road = roads[compiled.lanes[lane]!.road]!;
      return [road.from, road.to];
    });
    for (const n of ends) union(ends[0]!, n);
  }
  return Int32Array.from(nodes, (_, i) => find(i));
}

/** The short round cycles of one-way roads (`RING_MAX_M`, `RING_ROUNDNESS`), as road lists. */
function roundaboutRings(compiled: CompiledCity): number[][] {
  const { nodes, roads } = compiled;
  const out: number[][] = nodes.map(() => []);
  for (const road of roads)
    if (road.streetGroupId === null && road.from !== road.to) out[road.from]!.push(road.idx);
  const dist = new Float64Array(nodes.length).fill(Infinity);
  const via = new Int32Array(nodes.length).fill(-1);
  const touched: number[] = [];
  const heap = new MinHeap();
  const inRing = new Uint8Array(roads.length);
  const rings: number[][] = [];
  for (const first of roads) {
    if (first.streetGroupId !== null || inRing[first.idx] || first.lengthM > RING_MAX_M) continue;
    for (const n of touched) {
      dist[n] = Infinity;
      via[n] = -1;
    }
    touched.length = 0;
    heap.clear();
    dist[first.to] = 0;
    touched.push(first.to);
    heap.push(first.to, 0);
    const budget = RING_MAX_M - first.lengthM;
    let node: number | undefined;
    while ((node = heap.pop()) !== undefined) {
      if (heap.cost > dist[node]!) continue;
      if (node === first.from) break;
      for (const r of out[node]!) {
        const next = roads[r]!.to;
        const d = heap.cost + roads[r]!.lengthM;
        if (d > budget || d >= dist[next]!) continue;
        if (dist[next] === Infinity) touched.push(next);
        dist[next] = d;
        via[next] = r;
        heap.push(next, d);
      }
    }
    if (dist[first.from] === Infinity) continue;
    const ring = [first.idx];
    for (let n = first.from; n !== first.to; n = roads[via[n]!]!.from) ring.push(via[n]!);
    if (!round(ring.flatMap((r) => samples(roads[r]!.reference)))) continue;
    for (const r of ring) inRing[r] = 1;
    rings.push(ring);
  }
  return rings;
}

/** A polyline's vertices and the midpoints of its segments. */
function samples(line: Vec2[]): Vec2[] {
  return line.flatMap((p, i) =>
    i ? [{ x: (p.x + line[i - 1]!.x) / 2, y: (p.y + line[i - 1]!.y) / 2 }, p] : [p],
  );
}

function round(points: Vec2[]): boolean {
  let x = 0;
  let y = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
  }
  x /= points.length;
  y /= points.length;
  let near = Infinity;
  let far = 0;
  for (const p of points) {
    const r = Math.hypot(p.x - x, p.y - y);
    near = Math.min(near, r);
    far = Math.max(far, r);
  }
  return far <= near * RING_ROUNDNESS;
}

/** Where a cut road starts (`nodeKinds`): a plain node of degree two (a way join), another plain
 * node (no signal, no group, no movement with a conflict), any other junction. */
export const PLAIN_JOIN = 0;
export const PLAIN = 1;
export const JUNCTION = 2;

export function nodeKinds(compiled: CompiledCity): Uint8Array {
  const neighbours = compiled.nodes.map(() => new Set<number>());
  for (const road of compiled.roads) {
    neighbours[road.from]!.add(road.to);
    neighbours[road.to]!.add(road.from);
  }
  return Uint8Array.from(compiled.nodes, (node) => {
    const plain =
      node.control !== 'signal' &&
      node.group === undefined &&
      !node.miniRoundabout &&
      node.movements.every((m) => compiled.movements[m]!.conflicts.length === 0);
    return !plain ? JUNCTION : neighbours[node.idx]!.size <= 2 ? PLAIN_JOIN : PLAIN;
  });
}

const classCost: Record<string, number> = {
  service: 1,
  residential: 1,
  ramp: 2,
  tertiary: 2,
  secondary: 3,
  primary: 4,
};
const kindCost = [1, 2, 3];

export const laneKm = (compiled: CompiledCity, road: number) =>
  (compiled.roads[road]!.lanes.length * compiled.roads[road]!.lengthM) / 1000;

/** Section 4.1: the cells of a compiled city, in `levels` nested levels. */
export function partitionCells(compiled: CompiledCity, options: CellOptions): CellPartition {
  const { targetLaneKm, fanout = 8, levels = 3, slack = 0.3 } = options;
  const { nodes, roads } = compiled;
  const corridor = corridorRoads(compiled);
  const kinds = nodeKinds(compiled);
  const rep = junctionUnits(compiled);
  const unit = new Int32Array(nodes.length);
  const dense = new Int32Array(nodes.length).fill(-1);
  let unitCount = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (dense[rep[i]!]! < 0) dense[rep[i]!] = unitCount++;
    unit[i] = dense[rep[i]!]!;
  }
  const weight = new Float64Array(unitCount);
  const ordinary = new Uint8Array(unitCount);
  const centre = new Float64Array(unitCount * 2);
  const size = new Int32Array(unitCount);
  for (const node of nodes) {
    const u = unit[node.idx]!;
    centre[2 * u]! += node.pos.x;
    centre[2 * u + 1]! += node.pos.y;
    size[u]!++;
  }
  for (let u = 0; u < unitCount; u++) {
    centre[2 * u]! /= size[u]!;
    centre[2 * u + 1]! /= size[u]!;
  }
  // The unit graph: one undirected edge per pair of units joined by roads outside the corridor
  // that cars may use (a bus-only street joins no cell's pieces for the cars), costing the sum of
  // those roads' `classCost x kindCost` of the node the road leaves (where the cut runs when the
  // road is cut). Every road outside the corridor counts to its downstream unit's lane-km.
  const car = vehicleClasses.indexOf('car');
  const carRoad = (r: number) =>
    roads[r]!.access[car] !== 'no' &&
    roads[r]!.lanes.some((lane) => compiled.lanes[lane]!.allowed.includes('car'));
  const pairs = new Map<number, number>();
  for (const road of roads) {
    if (corridor[road.idx]) continue;
    const a = unit[road.from]!;
    const b = unit[road.to]!;
    ordinary[a] = ordinary[b] = 1;
    weight[b]! += laneKm(compiled, road.idx);
    if (a === b || !carRoad(road.idx)) continue;
    const key = Math.min(a, b) * unitCount + Math.max(a, b);
    const cost = classCost[road.roadClass]! * kindCost[kinds[road.from]!]!;
    pairs.set(key, (pairs.get(key) ?? 0) + cost);
  }
  const adjStart = new Int32Array(unitCount + 1);
  for (const key of pairs.keys()) {
    adjStart[Math.floor(key / unitCount) + 1]!++;
    adjStart[(key % unitCount) + 1]!++;
  }
  for (let u = 0; u < unitCount; u++) adjStart[u + 1]! += adjStart[u]!;
  const adjTo = new Int32Array(adjStart[unitCount]!);
  const adjCost = new Float64Array(adjStart[unitCount]!);
  const fill = adjStart.slice(0, unitCount);
  for (const [key, cost] of pairs) {
    const a = Math.floor(key / unitCount);
    const b = key % unitCount;
    adjTo[fill[a]!] = b;
    adjCost[fill[a]!++] = cost;
    adjTo[fill[b]!] = a;
    adjCost[fill[b]!++] = cost;
  }

  const cellOfUnit = new Int32Array(unitCount).fill(-1);
  const counts = new Array<number>(levels).fill(0);
  const parents: number[][] = Array.from({ length: levels }, () => []);
  const bisect = createBisection(unitCount, adjStart, adjTo, adjCost, centre, weight, slack);
  // `open[l - 1]` is the group at level l the current subtree lies in, -1 above it.
  const split = (members: Int32Array, open: number[]) => {
    let total = 0;
    for (const u of members) total += weight[u]!;
    const k = Math.max(1, Math.round(total / targetLaneKm));
    const sides = k > 1 && members.length > 1 ? bisect(members, Math.floor(k / 2) / k) : null;
    // A group opens where its subtree holds at most fanout^level cells, or at a leaf.
    open = open.slice();
    for (let l = levels - 1; l >= 1; l--)
      if (open[l - 1]! < 0 && (k <= fanout ** l || !sides)) {
        open[l - 1] = counts[l]!++;
        if (l < levels - 1) parents[l]![open[l - 1]!] = open[l]!;
      }
    if (!sides) {
      const cell = counts[0]!++;
      parents[0]![cell] = open[0] ?? -1;
      for (const u of members) cellOfUnit[u] = cell;
      return;
    }
    split(sides[0], open);
    split(sides[1], open);
  };
  const members: number[] = [];
  for (let u = 0; u < unitCount; u++) if (ordinary[u]) members.push(u);
  split(Int32Array.from(members), new Array<number>(levels - 1).fill(-1));

  // A bisection can leave a cell in pieces its own roads do not join (a side of the minimum cut
  // need not be connected). Each piece but the cell's largest moves to the neighbouring cell
  // whose largest piece it joins most strongly (by cut cost), until no piece can move.
  for (let round = 0; round < 10; round++) {
    const piece = new Int32Array(unitCount).fill(-1);
    const pieceUnits: number[][] = [];
    const pieceWeight: number[] = [];
    for (const start of members) {
      if (piece[start]! >= 0) continue;
      const id = pieceUnits.length;
      const list = [start];
      piece[start] = id;
      let total = 0;
      for (let i = 0; i < list.length; i++) {
        const u = list[i]!;
        total += weight[u]!;
        for (let e = adjStart[u]!; e < adjStart[u + 1]!; e++) {
          const v = adjTo[e]!;
          if (piece[v]! < 0 && cellOfUnit[v] === cellOfUnit[u]) {
            piece[v] = id;
            list.push(v);
          }
        }
      }
      pieceUnits.push(list);
      pieceWeight.push(total);
    }
    const largest = new Int32Array(counts[0]!).fill(-1);
    pieceUnits.forEach((list, id) => {
      const cell = cellOfUnit[list[0]!]!;
      if (largest[cell]! < 0 || pieceWeight[id]! > pieceWeight[largest[cell]!]!) largest[cell] = id;
    });
    let moved = false;
    pieceUnits.forEach((list, id) => {
      const cell = cellOfUnit[list[0]!]!;
      if (largest[cell] === id) return;
      const pull = new Map<number, number>();
      for (const u of list)
        for (let e = adjStart[u]!; e < adjStart[u + 1]!; e++) {
          const other = cellOfUnit[adjTo[e]!]!;
          if (other !== cell && piece[adjTo[e]!] === largest[other])
            pull.set(other, (pull.get(other) ?? 0) + adjCost[e]!);
        }
      let target = -1;
      for (const [other, cost] of pull)
        if (target < 0 || cost > pull.get(target)! || (cost === pull.get(target) && other < target))
          target = other;
      if (target < 0) return;
      for (const u of list) cellOfUnit[u] = target;
      moved = true;
    });
    if (!moved) break;
  }

  // Units on corridor roads only take the cell of the nearest ordinary node along the roads, or
  // in a straight line where no road leads to one.
  const nodeCell = Int32Array.from(nodes, (node) => cellOfUnit[unit[node.idx]!]!);
  const reached = nodeCell.slice();
  const dist = new Float64Array(nodes.length).fill(Infinity);
  const heap = new MinHeap();
  const incident: number[][] = nodes.map(() => []);
  for (const road of roads) {
    incident[road.from]!.push(road.idx);
    incident[road.to]!.push(road.idx);
  }
  for (const node of nodes)
    if (nodeCell[node.idx]! >= 0) {
      dist[node.idx] = 0;
      heap.push(node.idx, 0);
    }
  let at: number | undefined;
  while ((at = heap.pop()) !== undefined) {
    if (heap.cost > dist[at]!) continue;
    for (const r of incident[at]!) {
      const road = roads[r]!;
      const next = road.from === at ? road.to : road.from;
      const d = heap.cost + road.lengthM;
      if (nodeCell[next]! < 0 && d < dist[next]!) {
        dist[next] = d;
        reached[next] = reached[at]!;
        heap.push(next, d);
      }
    }
  }
  const nearest = new Int32Array(unitCount).fill(-1);
  for (const node of nodes) {
    const u = unit[node.idx]!;
    if (ordinary[u] || reached[node.idx]! < 0) continue;
    if (nearest[u]! < 0 || dist[node.idx]! < dist[nearest[u]!]!) nearest[u] = node.idx;
  }
  // The straight line: the nearest ordinary node (the first in node order of those as near), found
  // on a grid of them rather than by a scan of every node for each such node (which grew with the
  // place times its corridor pieces cut off at its edge).
  let nearestOrdinary: ((x: number, y: number) => number) | null = null;
  for (const node of nodes) {
    const u = unit[node.idx]!;
    if (ordinary[u]) continue;
    if (nearest[u]! >= 0) {
      nodeCell[node.idx] = reached[nearest[u]!]!;
      continue;
    }
    nearestOrdinary ??= nearestPoint(
      nodes.filter((other) => ordinary[unit[other.idx]!]).map((other) => other.idx),
      nodes.map((other) => other.pos),
    );
    const other = nearestOrdinary(node.pos.x, node.pos.y);
    nodeCell[node.idx] = other < 0 ? 0 : nodeCell[other]!;
  }

  const result: CellLevel[] = [];
  let cells = nodeCell;
  for (let l = 0; l < levels; l++) {
    const parent = l < levels - 1 ? Int32Array.from(parents[l]!) : new Int32Array(0);
    const at = cells;
    result.push({
      count: counts[l]!,
      node: at,
      road: Int32Array.from(roads, (r) => at[r.to]!),
      parent,
    });
    cells = Int32Array.from(at, (cell) => parent[cell]!);
  }
  return { levels: result, corridor, unit };
}

/**
 * The nearest of the points `candidates` (indices into `points`, ascending) to a position, by
 * `Math.hypot`, the first of them on a tie; -1 without any. Searched on a grid of the candidates,
 * ring by ring round the position's square, until no square farther out can hold one as near: the
 * same answer as a scan of every candidate.
 */
export function nearestPoint(
  candidates: ArrayLike<number>,
  points: readonly Vec2[],
): (x: number, y: number) => number {
  const n = candidates.length;
  if (!n) return () => -1;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (let k = 0; k < n; k++) {
    const { x, y } = points[candidates[k]!]!;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  // About two candidates a square.
  const span = Math.max(maxX - minX, maxY - minY, 1);
  const side = span / Math.ceil(Math.sqrt(n / 2));
  const columns = Math.floor((maxX - minX) / side) + 1;
  const rows = Math.floor((maxY - minY) / side) + 1;
  const column = (x: number) => Math.max(0, Math.min(columns - 1, Math.floor((x - minX) / side)));
  const row = (y: number) => Math.max(0, Math.min(rows - 1, Math.floor((y - minY) / side)));
  const start = new Int32Array(columns * rows + 1);
  for (let k = 0; k < n; k++) {
    const { x, y } = points[candidates[k]!]!;
    start[row(y) * columns + column(x) + 1]!++;
  }
  for (let c = 0; c < columns * rows; c++) start[c + 1]! += start[c]!;
  const fill = start.slice(0, columns * rows);
  // In each square, ascending (the candidates are).
  const inSquare = new Int32Array(n);
  for (let k = 0; k < n; k++) {
    const p = candidates[k]!;
    const { x, y } = points[p]!;
    inSquare[fill[row(y) * columns + column(x)]!++] = p;
  }
  return (x, y) => {
    const cx = column(x);
    const cy = row(y);
    let best = Infinity;
    let found = -1;
    const visit = (c: number, r: number) => {
      const square = r * columns + c;
      for (let k = start[square]!; k < start[square + 1]!; k++) {
        const p = inSquare[k]!;
        const d = Math.hypot(points[p]!.x - x, points[p]!.y - y);
        if (d < best || (d === best && p < found)) {
          best = d;
          found = p;
        }
      }
    };
    const rings = Math.max(cx, columns - 1 - cx, cy, rows - 1 - cy);
    for (let ring = 0; ring <= rings; ring++) {
      // A square `ring` squares out is at least `ring - 1` squares' width away (the position may
      // lie anywhere in its own square, or beyond the grid's edge, farther still).
      if ((ring - 1) * side * (1 - 1e-9) > best) break;
      const c0 = cx - ring,
        c1 = cx + ring,
        r0 = cy - ring,
        r1 = cy + ring;
      for (let c = Math.max(0, c0); c <= Math.min(columns - 1, c1); c++) {
        if (r0 >= 0) visit(c, r0);
        if (r1 < rows && ring > 0) visit(c, r1);
      }
      for (let r = Math.max(0, r0 + 1); r <= Math.min(rows - 1, r1 - 1); r++) {
        if (c0 >= 0) visit(c0, r);
        if (c1 < columns) visit(c1, r);
      }
    }
    return found;
  };
}

const directions = [
  [1, 0],
  [0, 1],
  [Math.SQRT1_2, Math.SQRT1_2],
  [Math.SQRT1_2, -Math.SQRT1_2],
] as const;

/** Inertial-flow bisection of a set of units into shares `f` and `1 - f` of its lane-km; null when
 * no cut separates it (all its lane-km on one side). A set's members are ascending. */
function createBisection(
  unitCount: number,
  adjStart: Int32Array,
  adjTo: Int32Array,
  adjCost: Float64Array,
  centre: Float64Array,
  weight: Float64Array,
  slack: number,
) {
  const local = new Int32Array(unitCount).fill(-1);
  // Each direction's projection of every unit, and the units in order along it (by projection,
  // then index), worked out once: a set's order along a direction is its members by that rank, a
  // sort of whole numbers.
  const along = directions.map(([dx, dy]) => {
    const projection = new Float64Array(unitCount);
    for (let u = 0; u < unitCount; u++)
      projection[u] = centre[2 * u]! * dx + centre[2 * u + 1]! * dy;
    const byRank = Int32Array.from({ length: unitCount }, (_, u) => u).sort(
      (a, b) => projection[a]! - projection[b]! || a - b,
    );
    const rank = new Int32Array(unitCount);
    for (let r = 0; r < unitCount; r++) rank[byRank[r]!] = r;
    return { projection, byRank, rank };
  });
  // Scratch for a set, as long as the largest (a call uses the first `m` entries): a bisection
  // allocates only its two halves, which keeps the collector quiet on a large heap.
  const component = new Int32Array(unitCount);
  const stack = new Int32Array(unitCount);
  const keys = new Int32Array(unitCount);
  const order = new Int32Array(unitCount);
  const role = new Uint8Array(unitCount);
  const touches = new Uint8Array(unitCount);
  const sum = new Float64Array(unitCount);
  const count = new Float64Array(unitCount);
  let side = new Uint8Array(unitCount);
  let bestSide = new Uint8Array(unitCount);
  const cut = createMinCut(unitCount, adjStart, adjTo, adjCost);
  return (members: Int32Array, f: number): [Int32Array, Int32Array] | null => {
    const m = members.length;
    for (let i = 0; i < m; i++) local[members[i]!] = i;
    let total = 0;
    for (const u of members) total += weight[u]!;
    // Components of the set's own graph: one without a source or a sink goes by its position.
    component.fill(-1, 0, m);
    let components = 0;
    for (let i = 0; i < m; i++) {
      if (component[i]! >= 0) continue;
      component[i] = components;
      let top = 0;
      stack[top++] = i;
      while (top) {
        const u = members[stack[--top]!]!;
        for (let e = adjStart[u]!; e < adjStart[u + 1]!; e++) {
          const j = local[adjTo[e]!]!;
          if (j >= 0 && component[j]! < 0) {
            component[j] = components;
            stack[top++] = j;
          }
        }
      }
      components++;
    }
    const delta = slack * Math.min(f, 1 - f) * total;
    let bestCut = Infinity;
    let bestOff = Infinity;
    for (const { projection, byRank, rank } of along) {
      for (let i = 0; i < m; i++) keys[i] = rank[members[i]!]!;
      keys.subarray(0, m).sort();
      for (let k = 0; k < m; k++) order[k] = local[byRank[keys[k]!]!]!;
      // 1 source, 2 sink, by the middle of each unit's stretch of lane-km along the direction.
      role.fill(0, 0, m);
      let before = 0;
      let splitAt = projection[members[order[0]!]!]!;
      for (let k = 0; k < m; k++) {
        const i = order[k]!;
        const w = weight[members[i]!]!;
        const mid = before + w / 2;
        if (mid < f * total - delta) role[i] = 1;
        else if (mid > f * total + delta) role[i] = 2;
        if (before <= f * total) splitAt = projection[members[i]!]!;
        before += w;
      }
      role[order[0]!] = 1;
      role[order[m - 1]!] = 2;
      const value = cut(members, local, role, weight, f * total, side);
      // Components with neither a source nor a sink: by their mean position.
      touches.fill(0, 0, components);
      sum.fill(0, 0, components);
      count.fill(0, 0, components);
      for (let i = 0; i < m; i++) if (role[i]) touches[component[i]!] = 1;
      for (let i = 0; i < m; i++) {
        sum[component[i]!]! += projection[members[i]!]!;
        count[component[i]!]!++;
      }
      for (let i = 0; i < m; i++)
        if (!touches[component[i]!])
          side[i] = sum[component[i]!]! / count[component[i]!]! <= splitAt ? 0 : 1;
      let a = 0;
      for (let i = 0; i < m; i++) if (!side[i]) a += weight[members[i]!]!;
      const off = Math.abs(a - f * total);
      if (value < bestCut || (value === bestCut && off < bestOff)) {
        bestCut = value;
        bestOff = off;
        [side, bestSide] = [bestSide, side];
      }
    }
    for (const u of members) local[u] = -1;
    const left = members.filter((_, i) => !bestSide[i]);
    const right = members.filter((_, i) => bestSide[i]);
    let leftWeight = 0;
    for (const u of left) leftWeight += weight[u]!;
    if (!left.length || !right.length || leftWeight === 0 || leftWeight === total) return null;
    return [left, right];
  };
}

/**
 * The minimum cut between the units of a set marked 1 (sources) and those marked 2 (sinks) on the
 * set's graph (`local`: each unit's index in the set, -1 outside it). Its value, and in `side` (0
 * with the sources) of the two extreme minimum cuts the one whose lane-km is nearer `target`.
 *
 * Every source joins the super source by an infinite arc, and every sink the super sink, so no
 * minimum cut separates them from it: the flow runs on the unmarked units alone (the band between
 * the two), each joined to the source by the sum of its edges to sources, and to the sink likewise
 * (an edge from a source to a sink is cut whatever the flow). The capacities are whole numbers (the
 * sums of `classCost x kindCost`), so the value is exact in any order of augmentations, and both
 * extreme minimum cuts are the same for every maximum flow: what the residual graph reaches from the
 * source, and what does not reach the sink. Dinic's method finds one.
 */
export function createMinCut(
  unitCount: number,
  adjStart: Int32Array,
  adjTo: Int32Array,
  adjCost: Float64Array,
) {
  const band = new Int32Array(unitCount);
  const toSource = new Float64Array(unitCount);
  const toSink = new Float64Array(unitCount);
  const inSource = new Uint8Array(unitCount);
  const reachesSink = new Uint8Array(unitCount);
  const head = new Int32Array(unitCount + 3);
  const level = new Int32Array(unitCount + 2);
  const it = new Int32Array(unitCount + 2);
  const queue = new Int32Array(unitCount + 2);
  const path = new Int32Array(unitCount + 2);
  const seen = new Uint8Array(unitCount + 2);
  let to = new Int32Array(1024);
  let cap = new Float64Array(1024);
  let rev = new Int32Array(1024);
  return (
    members: Int32Array,
    local: Int32Array,
    role: Uint8Array,
    weight: Float64Array,
    target: number,
    side: Uint8Array,
  ): number => {
    const m = members.length;
    let b = 0;
    for (let i = 0; i < m; i++) band[i] = role[i] ? -1 : b++;
    const s = b;
    const t = b + 1;
    const vertices = b + 2;
    head.fill(0, 0, vertices + 1);
    let direct = 0;
    for (let i = 0; i < m; i++) {
      const u = members[i]!;
      if (role[i]) {
        if (role[i] === 1)
          for (let e = adjStart[u]!; e < adjStart[u + 1]!; e++) {
            const j = local[adjTo[e]!]!;
            if (j >= 0 && role[j] === 2) direct += adjCost[e]!;
          }
        continue;
      }
      const v = band[i]!;
      let source = 0;
      let sink = 0;
      for (let e = adjStart[u]!; e < adjStart[u + 1]!; e++) {
        const j = local[adjTo[e]!]!;
        if (j < 0) continue;
        if (!role[j]) head[v + 1]!++;
        else if (role[j] === 1) source += adjCost[e]!;
        else sink += adjCost[e]!;
      }
      toSource[v] = source;
      toSink[v] = sink;
      if (source > 0) {
        head[v + 1]!++;
        head[s + 1]!++;
      }
      if (sink > 0) {
        head[v + 1]!++;
        head[t + 1]!++;
      }
    }
    for (let v = 0; v < vertices; v++) head[v + 1]! += head[v]!;
    const arcs = head[vertices]!;
    if (arcs > to.length) {
      const size = Math.max(arcs, 2 * to.length);
      to = new Int32Array(size);
      cap = new Float64Array(size);
      rev = new Int32Array(size);
    }
    const next = it;
    next.set(head.subarray(0, vertices));
    const add = (x: number, y: number, c: number) => {
      const a = next[x]!++;
      const z = next[y]!++;
      to[a] = y;
      cap[a] = c;
      rev[a] = z;
      to[z] = x;
      cap[z] = c;
      rev[z] = a;
    };
    for (let i = 0; i < m; i++) {
      if (role[i]) continue;
      const u = members[i]!;
      const v = band[i]!;
      for (let e = adjStart[u]!; e < adjStart[u + 1]!; e++) {
        const j = local[adjTo[e]!]!;
        if (j > i && !role[j]) add(v, band[j]!, adjCost[e]!);
      }
      if (toSource[v]! > 0) add(s, v, toSource[v]!);
      if (toSink[v]! > 0) add(v, t, toSink[v]!);
    }
    let flow = 0;
    for (;;) {
      // Levels from the source, as far as the sink's.
      level.fill(-1, 0, vertices);
      level[s] = 0;
      let qh = 0;
      let qt = 0;
      queue[qt++] = s;
      search: while (qh < qt) {
        const v = queue[qh++]!;
        for (let a = head[v]!; a < head[v + 1]!; a++) {
          const w = to[a]!;
          if (cap[a]! > 0 && level[w]! < 0) {
            level[w] = level[v]! + 1;
            if (w === t) break search;
            queue[qt++] = w;
          }
        }
      }
      if (level[t]! < 0) break;
      const last = level[t]!;
      // A blocking flow on the levels: paths from the source, each arc one level on.
      it.set(head.subarray(0, vertices));
      let depth = 0;
      let v = s;
      for (;;) {
        if (v === t) {
          let bottleneck = Infinity;
          for (let d = 0; d < depth; d++) bottleneck = Math.min(bottleneck, cap[path[d]!]!);
          for (let d = 0; d < depth; d++) {
            cap[path[d]!]! -= bottleneck;
            cap[rev[path[d]!]!]! += bottleneck;
          }
          flow += bottleneck;
          // On from the first arc it filled.
          let d = 0;
          while (cap[path[d]!]! > 0) d++;
          depth = d;
          v = d ? to[path[d - 1]!]! : s;
          continue;
        }
        let advanced = false;
        for (const end = head[v + 1]!; it[v]! < end; it[v]!++) {
          const a = it[v]!;
          const w = to[a]!;
          if (cap[a]! > 0 && level[w] === level[v]! + 1 && (w === t || level[w]! < last)) {
            path[depth++] = a;
            v = w;
            advanced = true;
            break;
          }
        }
        if (advanced) continue;
        if (v === s) break;
        level[v] = -1;
        v = to[rev[path[--depth]!]!]!;
        it[v]!++;
      }
    }
    // The sources' side: what the residual graph reaches from the source; or all but what reaches
    // the sink.
    const reach = (from: number, forward: boolean, out: Uint8Array) => {
      seen.fill(0, 0, vertices);
      seen[from] = 1;
      let qh = 0;
      let qt = 0;
      queue[qt++] = from;
      while (qh < qt) {
        const v = queue[qh++]!;
        for (let a = head[v]!; a < head[v + 1]!; a++) {
          const w = to[a]!;
          if (!seen[w] && (forward ? cap[a]! : cap[rev[a]!]!) > 0) {
            seen[w] = 1;
            queue[qt++] = w;
          }
        }
      }
      for (let i = 0; i < m; i++)
        out[i] = role[i] ? Number(role[i] === (forward ? 1 : 2)) : seen[band[i]!]!;
    };
    reach(s, true, inSource);
    reach(t, false, reachesSink);
    let near = 0;
    let far = 0;
    for (let i = 0; i < m; i++) {
      if (inSource[i]) near += weight[members[i]!]!;
      if (!reachesSink[i]) far += weight[members[i]!]!;
    }
    const useNear = Math.abs(near - target) <= Math.abs(far - target);
    for (let i = 0; i < m; i++) side[i] = useNear ? (inSource[i] ? 0 : 1) : reachesSink[i] ? 1 : 0;
    return direct + flow;
  };
}
