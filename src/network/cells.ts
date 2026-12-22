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
  for (const node of nodes) {
    const u = unit[node.idx]!;
    if (ordinary[u]) continue;
    if (nearest[u]! >= 0) {
      nodeCell[node.idx] = reached[nearest[u]!]!;
      continue;
    }
    let cell = 0;
    let best = Infinity;
    for (const other of nodes) {
      const d = Math.hypot(other.pos.x - node.pos.x, other.pos.y - node.pos.y);
      if (ordinary[unit[other.idx]!] && d < best) {
        best = d;
        cell = nodeCell[other.idx]!;
      }
    }
    nodeCell[node.idx] = cell;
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

/** Inertial-flow bisection of a set of units into shares `f` and `1 - f` of its lane-km; null when
 * no cut separates it (all its lane-km on one side). */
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
  const directions = [
    [1, 0],
    [0, 1],
    [Math.SQRT1_2, Math.SQRT1_2],
    [Math.SQRT1_2, -Math.SQRT1_2],
  ] as const;
  return (members: Int32Array, f: number): [Int32Array, Int32Array] | null => {
    const m = members.length;
    for (let i = 0; i < m; i++) local[members[i]!] = i;
    let total = 0;
    for (const u of members) total += weight[u]!;
    // Components of the set's own graph: one without a source or a sink goes by its position.
    const component = new Int32Array(m).fill(-1);
    let components = 0;
    const stack: number[] = [];
    for (let i = 0; i < m; i++) {
      if (component[i]! >= 0) continue;
      component[i] = components;
      stack.push(i);
      while (stack.length) {
        const u = members[stack.pop()!]!;
        for (let e = adjStart[u]!; e < adjStart[u + 1]!; e++) {
          const j = local[adjTo[e]!]!;
          if (j >= 0 && component[j]! < 0) {
            component[j] = components;
            stack.push(j);
          }
        }
      }
      components++;
    }
    const delta = slack * Math.min(f, 1 - f) * total;
    let best: { cut: number; off: number; side: Uint8Array } | null = null;
    for (const [dx, dy] of directions) {
      const projection = Float64Array.from(
        members,
        (u) => centre[2 * u]! * dx + centre[2 * u + 1]! * dy,
      );
      const order = Int32Array.from({ length: m }, (_, i) => i).sort(
        (a, b) => projection[a]! - projection[b]! || members[a]! - members[b]!,
      );
      // 1 source, 2 sink, by the middle of each unit's stretch of lane-km along the direction.
      const role = new Uint8Array(m);
      let before = 0;
      let splitAt = projection[order[0]!]!;
      for (const i of order) {
        const w = weight[members[i]!]!;
        const mid = before + w / 2;
        if (mid < f * total - delta) role[i] = 1;
        else if (mid > f * total + delta) role[i] = 2;
        if (before <= f * total) splitAt = projection[i]!;
        before += w;
      }
      role[order[0]!] = 1;
      role[order[m - 1]!] = 2;
      const { cut, side } = minCut(
        members,
        local,
        adjStart,
        adjTo,
        adjCost,
        role,
        weight,
        f * total,
      );
      // Components with neither a source nor a sink: by their mean position.
      const touches = new Uint8Array(components);
      for (let i = 0; i < m; i++) if (role[i]) touches[component[i]!] = 1;
      const sum = new Float64Array(components);
      const count = new Float64Array(components);
      for (let i = 0; i < m; i++) {
        sum[component[i]!]! += projection[i]!;
        count[component[i]!]!++;
      }
      for (let i = 0; i < m; i++)
        if (!touches[component[i]!])
          side[i] = sum[component[i]!]! / count[component[i]!]! <= splitAt ? 0 : 1;
      let a = 0;
      for (let i = 0; i < m; i++) if (!side[i]) a += weight[members[i]!]!;
      const off = Math.abs(a - f * total);
      if (!best || cut < best.cut || (cut === best.cut && off < best.off))
        best = { cut, off, side };
    }
    for (const u of members) local[u] = -1;
    const side = best!.side;
    const left = members.filter((_, i) => !side[i]);
    const right = members.filter((_, i) => side[i]);
    let leftWeight = 0;
    for (const u of left) leftWeight += weight[u]!;
    if (!left.length || !right.length || leftWeight === 0 || leftWeight === total) return null;
    return [left, right];
  };
}

/** The minimum cut (Dinic) between the units marked 1 and those marked 2 on the set's graph; of
 * the two extreme minimum cuts, the side (0 with the sources) whose lane-km is nearer `target`. */
function minCut(
  members: Int32Array,
  local: Int32Array,
  adjStart: Int32Array,
  adjTo: Int32Array,
  adjCost: Float64Array,
  role: Uint8Array,
  weight: Float64Array,
  target: number,
): { cut: number; side: Uint8Array } {
  const m = members.length;
  const s = m;
  const t = m + 1;
  const vertices = m + 2;
  const head = new Int32Array(vertices + 1);
  for (let i = 0; i < m; i++) {
    const u = members[i]!;
    for (let e = adjStart[u]!; e < adjStart[u + 1]!; e++)
      if (local[adjTo[e]!]! >= 0) head[i + 1]!++;
    if (role[i]) {
      head[i + 1]!++;
      head[(role[i] === 1 ? s : t) + 1]!++;
    }
  }
  for (let v = 0; v < vertices; v++) head[v + 1]! += head[v]!;
  const arcs = head[vertices]!;
  const to = new Int32Array(arcs);
  const cap = new Float64Array(arcs);
  const rev = new Int32Array(arcs);
  const next = head.slice(0, vertices);
  const add = (a: number, b: number, ab: number, ba: number) => {
    const x = next[a]!++;
    const y = next[b]!++;
    to[x] = b;
    cap[x] = ab;
    rev[x] = y;
    to[y] = a;
    cap[y] = ba;
    rev[y] = x;
  };
  const INF = 1e15;
  for (let i = 0; i < m; i++) {
    const u = members[i]!;
    for (let e = adjStart[u]!; e < adjStart[u + 1]!; e++) {
      const j = local[adjTo[e]!]!;
      if (j > i) add(i, j, adjCost[e]!, adjCost[e]!);
    }
    if (role[i] === 1) add(s, i, INF, 0);
    else if (role[i] === 2) add(i, t, INF, 0);
  }
  const level = new Int32Array(vertices);
  const it = new Int32Array(vertices);
  const queue = new Int32Array(vertices);
  const path = new Int32Array(vertices);
  let flow = 0;
  for (;;) {
    level.fill(-1);
    level[s] = 0;
    let qh = 0;
    let qt = 0;
    queue[qt++] = s;
    while (qh < qt) {
      const v = queue[qh++]!;
      for (let a = head[v]!; a < head[v + 1]!; a++)
        if (cap[a]! > 0 && level[to[a]!]! < 0) {
          level[to[a]!] = level[v]! + 1;
          queue[qt++] = to[a]!;
        }
    }
    if (level[t]! < 0) break;
    it.set(head.subarray(0, vertices));
    let depth = 0;
    let v = s;
    for (;;) {
      if (v === t) {
        let bottleneck = INF;
        for (let d = 0; d < depth; d++) bottleneck = Math.min(bottleneck, cap[path[d]!]!);
        for (let d = 0; d < depth; d++) {
          cap[path[d]!]! -= bottleneck;
          cap[rev[path[d]!]!]! += bottleneck;
        }
        flow += bottleneck;
        depth = 0;
        v = s;
        continue;
      }
      let advanced = false;
      for (; it[v]! < head[v + 1]!; it[v]!++) {
        const a = it[v]!;
        if (cap[a]! > 0 && level[to[a]!] === level[v]! + 1) {
          path[depth++] = a;
          v = to[a]!;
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
  // The sources' side: reached from s in the residual graph; or everything that cannot reach t.
  const reach = (from: number, forward: boolean) => {
    const seen = new Uint8Array(vertices);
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
    return seen;
  };
  const fromS = reach(s, true);
  const toT = reach(t, false);
  let near = 0;
  let far = 0;
  for (let i = 0; i < m; i++) {
    if (fromS[i]) near += weight[members[i]!]!;
    if (!toT[i]) far += weight[members[i]!]!;
  }
  const side = new Uint8Array(m);
  const useNear = Math.abs(near - target) <= Math.abs(far - target);
  for (let i = 0; i < m; i++) side[i] = useNear ? (fromS[i] ? 0 : 1) : toT[i] ? 1 : 0;
  return { cut: flow, side };
}
