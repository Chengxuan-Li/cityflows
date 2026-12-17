import type { City, Node, NodeId, Road, RoadId } from '../schema';
import {
  compileNetwork,
  compileOrder,
  finishCompile,
  type CompiledNetwork,
  type CompileOptions,
} from './compile';
import { junctionCorners, nodeExtras } from './junctions';
import type {
  CLane,
  CMovement,
  CNode,
  CompiledCity,
  CompileResult,
  CRoad,
  Diagnostic,
} from './types';

// Traffic cells, phase 4 (docs/decisions/2026-12-17-traffic-cells.md, 4.7): the lane network
// compiled a cell at a time. A cell owns its nodes (their junction shapes, movements and conflicts)
// and the roads that end at them (their lanes), as the partition gives a road the cell of its
// downstream node (`./cells`). Its compile is `compileNetwork` on the city cut down to the cell and
// a halo of whole junction units round it, read only; the cell keeps its own and numbers them as
// the whole city's compile does (`CellPlan`). Joined, the cells' networks are the whole compile's,
// and `finishCompile` adds what reads the city as a whole. How many rings of halo each cell needs
// is found once, against the whole compile (`fitHalos`).

/** What a cell's compile needs besides the city: the partition and the whole city's numbering. */
export interface CellPlan {
  /** Cells. */
  count: number;
  /** Each node's cell, by compiled node index. */
  cell: Int32Array;
  /** Each node's junction unit (`CellPartition.unit`): a halo takes units whole. */
  unit: Int32Array;
  /** Each road's first lane index; one more entry than roads, so a road's lanes are
   * `laneStart[r]` up to `laneStart[r + 1]`. */
  laneStart: Int32Array;
  /** Each node's first movement index, the same way. */
  movementStart: Int32Array;
  /** Each cell's rings of halo (`fitHalos`). */
  halo: Int32Array;
}

/** A cell's own nodes, roads, lanes and movements with the whole city's indices. */
export interface CellNetwork {
  cell: number;
  nodes: CNode[];
  roads: CRoad[];
  lanes: CLane[];
  movements: CMovement[];
  /** The notes and warnings about its own roads. */
  diagnostics: Diagnostic[];
}

/** The numbering of a compiled city's lanes and movements, for `CellPlan`. */
export function planNumbering(compiled: Pick<CompiledCity, 'nodes' | 'roads'>) {
  const laneStart = new Int32Array(compiled.roads.length + 1);
  compiled.roads.forEach((road, r) => (laneStart[r + 1] = laneStart[r]! + road.lanes.length));
  const movementStart = new Int32Array(compiled.nodes.length + 1);
  compiled.nodes.forEach(
    (node, n) => (movementStart[n + 1] = movementStart[n]! + node.movements.length),
  );
  return { laneStart, movementStart };
}

/** The city in compiled order, with what a cell's compile looks up, worked out once. */
export interface CellContext {
  city: City;
  plan: CellPlan;
  options: CompileOptions;
  nodes: Node[];
  roads: Road[];
  nodeIndex: Map<NodeId, number>;
  roadIndex: Map<RoadId, number>;
  /** Each node's roads, in and out (road indices). */
  incident: number[][];
  /** Each unit's nodes. */
  units: Map<number, number[]>;
  /** Each cell's nodes, in order. */
  cellNodes: number[][];
  /** The walk links' lines and boxes, which lane layout reads (`gainWidenings`). */
  walkBoxes: { id: string; minX: number; minY: number; maxX: number; maxY: number }[];
}

export function cellContext(city: City, plan: CellPlan, options: CompileOptions = {}): CellContext {
  const { nodes, roads } = compileOrder(city);
  const nodeIndex = new Map(nodes.map((node, i) => [node.id, i]));
  const roadIndex = new Map(roads.map((road, i) => [road.id, i]));
  const incident: number[][] = nodes.map(() => []);
  roads.forEach((road, r) => {
    incident[nodeIndex.get(road.from)!]!.push(r);
    incident[nodeIndex.get(road.to)!]!.push(r);
  });
  const units = new Map<number, number[]>();
  plan.unit.forEach((u, n) => {
    const list = units.get(u);
    if (list) list.push(n);
    else units.set(u, [n]);
  });
  const cellNodes: number[][] = Array.from({ length: plan.count }, () => []);
  plan.cell.forEach((c, n) => cellNodes[c]!.push(n));
  const walkBoxes = Object.values(city.walk?.links ?? {}).map(({ id, line }) => {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of line) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    return { id, minX, minY, maxX, maxY };
  });
  return {
    city,
    plan,
    options,
    nodes,
    roads,
    nodeIndex,
    roadIndex,
    incident,
    units,
    cellNodes,
    walkBoxes,
  };
}

/** The nodes a cell's compile reads: its own and `rings` rings of neighbours, units whole. */
export function haloNodes(context: CellContext, cell: number, rings: number): Set<number> {
  const { incident, roads, nodeIndex, units, plan } = context;
  const inside = new Set<number>();
  let frontier: number[] = [];
  const add = (n: number) => {
    for (const m of units.get(plan.unit[n]!)!)
      if (!inside.has(m)) {
        inside.add(m);
        frontier.push(m);
      }
  };
  for (const n of context.cellNodes[cell]!) add(n);
  for (let ring = 0; ring < rings; ring++) {
    const last = frontier;
    frontier = [];
    for (const n of last)
      for (const r of incident[n]!) {
        const road = roads[r]!;
        add(nodeIndex.get(road.from)!);
        add(nodeIndex.get(road.to)!);
      }
  }
  return inside;
}

/** How far beyond the halo's box a walk link is still read (`gainWidenings`' widenings stop short
 * of the footways beside them). */
const WALK_MARGIN_M = 200;

/** The city cut down to `inside` (node indices): its roads between those nodes, the junction
 * groups wholly inside, the walk links near, and no places, rail, airside, transit or context. */
export function cellCity(context: CellContext, inside: Set<number>): City {
  const { city, nodes: order, roads: roadOrder, incident } = context;
  const roadIds = new Set<RoadId>();
  for (const n of inside)
    for (const r of incident[n]!) {
      const road = roadOrder[r]!;
      if (
        inside.has(context.nodeIndex.get(road.from)!) &&
        inside.has(context.nodeIndex.get(road.to)!)
      )
        roadIds.add(road.id);
    }
  const nodes: City['nodes'] = {};
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const n of [...inside].sort((a, b) => a - b)) {
    const node = order[n]!;
    minX = Math.min(minX, node.pos.x);
    minY = Math.min(minY, node.pos.y);
    maxX = Math.max(maxX, node.pos.x);
    maxY = Math.max(maxY, node.pos.y);
    // A node on the halo's edge keeps the rules of its roads inside alone.
    const kept = (id: RoadId) => roadIds.has(id);
    nodes[node.id] =
      node.minorRoads.every(kept) && node.turnRules.every((r) => kept(r.from) && kept(r.to))
        ? node
        : {
            ...node,
            minorRoads: node.minorRoads.filter(kept),
            turnRules: node.turnRules.filter((r) => kept(r.from) && kept(r.to)),
          };
  }
  const roads: City['roads'] = {};
  for (const id of [...roadIds].sort()) roads[id] = city.roads[id]!;
  const groups = Object.entries(city.junctionGroups ?? {}).filter(
    ([, group]) =>
      group.nodes.every((id) => nodes[id]) && group.innerRoads.every((id) => roads[id]),
  );
  const links = city.walk?.links ?? {};
  const near = context.walkBoxes.filter(
    (box) =>
      box.maxX >= minX - WALK_MARGIN_M &&
      box.minX <= maxX + WALK_MARGIN_M &&
      box.maxY >= minY - WALK_MARGIN_M &&
      box.minY <= maxY + WALK_MARGIN_M,
  );
  return {
    ...city,
    nodes,
    roads,
    places: {},
    ...(city.junctionGroups && { junctionGroups: Object.fromEntries(groups) }),
    ...(city.walk && {
      walk: { nodes: {}, links: Object.fromEntries(near.map(({ id }) => [id, links[id]!])) },
    }),
    rail: undefined,
    airport: undefined,
    transit: undefined,
    context: undefined,
  };
}

/** A cell's own lane network, compiled on the city cut down to it and its halo. */
export function compileCell(
  context: CellContext,
  cell: number,
  rings = context.plan.halo[cell]!,
): CellNetwork {
  const { plan, nodeIndex, roadIndex } = context;
  const inside = haloNodes(context, cell, rings);
  const network = compileNetwork(cellCity(context, inside), context.options);
  if (!network.ok)
    throw new Error(
      `Cell ${cell}: ${network.diagnostics.map(({ message }) => message).join('; ')}`,
    );
  const local = network;
  const nodeOf = (n: number) => nodeIndex.get(local.nodes[n]!.id)!;
  const roadOf = (r: number) => roadIndex.get(local.roads[r]!.id)!;
  const laneOf = (l: number) => {
    const lane = local.lanes[l]!;
    return plan.laneStart[roadOf(lane.road)]! + lane.lane;
  };
  // A movement's place in its node's list, for its whole-city index.
  const position = new Int32Array(local.movements.length);
  for (const node of local.nodes) node.movements.forEach((m, k) => (position[m] = k));
  const movementOf = (m: number) =>
    plan.movementStart[nodeOf(local.movements[m]!.node)]! + position[m]!;
  const own = (n: number) => plan.cell[n] === cell;
  const result: CellNetwork = {
    cell,
    nodes: [],
    roads: [],
    lanes: [],
    movements: [],
    diagnostics: [],
  };
  for (const node of local.nodes) {
    const n = nodeOf(node.idx);
    if (!own(n)) continue;
    if (node.movements.length !== plan.movementStart[n + 1]! - plan.movementStart[n]!)
      throw new Error(`Cell ${cell}: ${node.id} has ${node.movements.length} movements`);
    for (const m of node.movements) {
      const movement = local.movements[m]!;
      result.movements.push({
        ...movement,
        idx: movementOf(m),
        fromLane: laneOf(movement.fromLane),
        toLane: laneOf(movement.toLane),
        node: n,
        conflicts: movement.conflicts.map(movementOf),
      });
    }
    // The node itself, not a copy: compile keeps its corners beside it (`nodeExtras`), whose
    // roads are renumbered in place.
    node.idx = n;
    node.movements = node.movements.map(movementOf);
    for (const corner of junctionCorners(node))
      corner.roads = [roadOf(corner.roads[0]), roadOf(corner.roads[1])];
    result.nodes.push(node);
  }
  const ownRoads = new Set<string>();
  for (const road of local.roads) {
    const r = roadOf(road.idx);
    if (!own(nodeIndex.get(context.roads[r]!.to)!)) continue;
    ownRoads.add(road.id);
    if (road.lanes.length !== plan.laneStart[r + 1]! - plan.laneStart[r]!)
      throw new Error(`Cell ${cell}: ${road.id} has ${road.lanes.length} lanes`);
    for (const l of road.lanes) {
      const lane = local.lanes[l]!;
      result.lanes.push({
        ...lane,
        idx: laneOf(l),
        road: r,
        left: lane.left < 0 ? -1 : laneOf(lane.left),
        right: lane.right < 0 ? -1 : laneOf(lane.right),
        in: lane.in.map(movementOf),
        out: lane.out.map(movementOf),
      });
    }
    result.roads.push({
      ...road,
      idx: r,
      from: nodeOf(road.from),
      to: nodeOf(road.to),
      lanes: road.lanes.map(laneOf),
    });
  }
  result.diagnostics = local.diagnostics.filter(({ refs }) => ownRoads.has(refs[0]!));
  return result;
}

/** The cells' networks joined: the whole city's lane network, as `compileNetwork` gives it (its
 * notes in cell order). */
export function joinCells(context: CellContext, cells: readonly CellNetwork[]): CompiledNetwork {
  const { plan, city } = context;
  const nodes = new Array<CNode>(context.nodes.length);
  const roads = new Array<CRoad>(context.roads.length);
  const lanes = new Array<CLane>(plan.laneStart[context.roads.length]!);
  const movements = new Array<CMovement>(plan.movementStart[context.nodes.length]!);
  const diagnostics: Diagnostic[] = [];
  for (const part of [...cells].sort((a, b) => a.cell - b.cell)) {
    for (const node of part.nodes) nodes[node.idx] = node;
    for (const road of part.roads) roads[road.idx] = road;
    for (const lane of part.lanes) lanes[lane.idx] = lane;
    for (const movement of part.movements) movements[movement.idx] = movement;
    diagnostics.push(...part.diagnostics);
  }
  for (const [name, list] of Object.entries({ nodes, roads, lanes, movements }))
    for (let i = 0; i < list.length; i++)
      if (!list[i]) throw new Error(`The cells leave ${name} ${i} out`);
  return {
    ok: true,
    diagnostics,
    sourceNodes: context.nodes,
    sourceRoads: context.roads,
    sourcePlaces: Object.keys(city.places)
      .sort()
      .map((id) => city.places[id]!),
    nodes,
    roads,
    lanes,
    movements,
  };
}

/** The whole city compiled a cell at a time: `compile`'s result, the notes of the lane network in
 * cell order. */
export function compileByCells(
  context: CellContext,
  deferWalk?: (finish: () => void) => void,
): CompileResult {
  const cells = Array.from({ length: context.plan.count }, (_, c) => compileCell(context, c));
  return finishCompile(context.city, joinCells(context, cells), deferWalk, context.options);
}

/** The first place two values differ, as a path, or null: numbers by `Object.is`, typed arrays
 * and arrays by element, maps by entry, objects by their own keys (an undefined one as none). */
export function firstDifference(a: unknown, b: unknown, path = '$'): string | null {
  if (Object.is(a, b)) return null;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null)
    return `${path}: ${String(a)} != ${String(b)}`;
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return `${path}: kinds differ`;
  if (a instanceof ArrayBuffer)
    return firstDifference(new Uint8Array(a), new Uint8Array(b as ArrayBuffer), path);
  if (a instanceof Map) {
    const m = b as Map<unknown, unknown>;
    if (a.size !== m.size) return `${path}: size ${a.size} != ${m.size}`;
    for (const [key, value] of a) {
      if (!m.has(key)) return `${path}: no ${String(key)}`;
      const d = firstDifference(value, m.get(key), `${path}.get(${String(key)})`);
      if (d) return d;
    }
    return null;
  }
  if (ArrayBuffer.isView(a) || Array.isArray(a)) {
    const x = a as unknown as ArrayLike<unknown>,
      y = b as unknown as ArrayLike<unknown>;
    if (x.length !== y.length) return `${path}: length ${x.length} != ${y.length}`;
    for (let i = 0; i < x.length; i++) {
      const d = firstDifference(x[i], y[i], `${path}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  // A key whose value is undefined counts as absent (as JSON keeps it).
  const defined = (o: object) =>
    Object.keys(o).filter((k) => (o as Record<string, unknown>)[k] !== undefined);
  const ka = defined(a),
    kb = defined(b);
  const keys = new Set([...ka, ...kb]);
  if (keys.size !== ka.length || keys.size !== kb.length)
    return `${path}: keys ${ka.join(',')} != ${kb.join(',')}`;
  for (const key of ka) {
    const d = firstDifference(
      (a as Record<string, unknown>)[key],
      (b as Record<string, unknown>)[key],
      `${path}.${key}`,
    );
    if (d) return d;
  }
  return null;
}

/** Where a cell's network differs from the whole compile's (its nodes' corners included), or null. */
export function cellDifference(part: CellNetwork, whole: CompiledNetwork): string | null {
  for (const node of part.nodes) {
    const d =
      firstDifference(node, whole.nodes[node.idx], `nodes[${node.idx}]`) ??
      firstDifference(nodeExtras(node), nodeExtras(whole.nodes[node.idx]!), `extras[${node.idx}]`);
    if (d) return d;
  }
  for (const [name, list, all] of [
    ['roads', part.roads, whole.roads],
    ['lanes', part.lanes, whole.lanes],
    ['movements', part.movements, whole.movements],
  ] as const)
    for (const item of list) {
      const d = firstDifference(item, all[item.idx], `${name}[${item.idx}]`);
      if (d) return d;
    }
  return null;
}

/** Each cell's rings of halo: the fewest from `from` up to `max` with which its compile gives its
 * own as the whole compile does (`whole`: `compileNetwork` on the whole city). A cell that needs
 * more than `max` throws, with the first difference. */
export function fitHalos(
  context: CellContext,
  whole: CompiledNetwork,
  { from = 1, max = 12 }: { from?: number; max?: number } = {},
): Int32Array {
  const halo = new Int32Array(context.plan.count);
  for (let cell = 0; cell < context.plan.count; cell++) {
    for (let rings = from; ; rings++) {
      let d: string | null;
      try {
        d = cellDifference(compileCell(context, cell, rings), whole);
      } catch (error) {
        d = String(error);
      }
      if (!d) {
        halo[cell] = rings;
        break;
      }
      if (rings >= max) throw new Error(`Cell ${cell} differs with ${rings} rings: ${d}`);
    }
  }
  return halo;
}
