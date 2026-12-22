import { availableParallelism } from 'node:os';
import { deserialize, serialize } from 'node:v8';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import {
  cellCity,
  cellContext,
  haloNodes,
  joinCells,
  type CellContext,
  type CellNetwork,
  type CellPlan,
} from '../src/network/cell-compile';
import {
  compileNetwork,
  compileOrder,
  finishCompile,
  type CompileOptions,
} from '../src/network/compile';
import {
  junctionCorners,
  nodeExtras,
  restoreNodeExtras,
  type NodeExtras,
} from '../src/network/junctions';
import type {
  CLane,
  CMovement,
  CNode,
  CompileResult,
  CRoad,
  Diagnostic,
} from '../src/network/types';
import type { City } from '../src/schema';

// Large regions: `compile(city, deferWalk, options)` with its lane network compiled by cells on a
// pool of worker threads (traffic cells' cell compile, src/network/cell-compile.ts), the cells in
// continuous batches, largest first. Unlike the page's cell compile no whole compile comes first:
// the cells are squares of `cellM` (junction groups whole) with `rings` rings of halo, and a cell
// gives its lanes as (road, lane) and its movements as (node, place in the node's list), numbered
// once every cell has told how many each of its roads and nodes has, as the whole compile numbers
// them. The city reaches each worker once, as shared v8-serialised chunks (A2's road graph passes
// V8's longest string and one message's size). Then `finishCompile` on the joined network, as
// `compile` runs it. The network deep-equals `compileNetwork`'s (bench/parallel-compile-check.ts),
// but its notes come in cell order.

/** A lane as (road index, lane number) and a movement as (node index, place in the node's list),
 * packed in one number each. */
const LANES = 64,
  MOVES = 4096;
const laneKey = (road: number, lane: number) => road * LANES + lane;
const moveKey = (node: number, k: number) => node * MOVES + k;

/** A cell's own network with lanes and movements as keys (`laneKey`, `moveKey`). */
interface CellPart {
  cell: number;
  nodes: CNode[];
  extras: NodeExtras[];
  /** Each own node's movements, in its list's order. */
  movementCounts: number[];
  roads: CRoad[];
  /** Each own road's lanes. */
  laneCounts: number[];
  lanes: CLane[];
  movements: CMovement[];
  diagnostics: Diagnostic[];
  errors: Diagnostic[];
}

type ToWorker = { type: 'batch'; cells: number[] };
type FromWorker =
  { type: 'ready' } | { type: 'parts'; parts: CellPart[] } | { type: 'error'; message: string };

/** The parts of a city its cell compiles read (`cellSource`), in chunks of entries. */
function chunks(city: City, size = 50_000): Uint8Array[] {
  const out: Uint8Array[] = [];
  const lots = Object.fromEntries(
    Object.entries(city.parking ?? {}).filter(([, facility]) => facility.kind === 'lot'),
  );
  const { nodes, roads, junctionGroups, walk, ...meta } = city;
  out.push(
    serialize({
      part: 'meta',
      value: {
        ...meta,
        places: {},
        parking: undefined,
        context: undefined,
        rail: undefined,
        airport: undefined,
        transit: undefined,
      },
    }),
  );
  for (const [part, record] of [
    ['nodes', nodes],
    ['roads', roads],
    ['lots', lots],
    ['groups', junctionGroups ?? {}],
    ['walkLinks', walk?.links ?? {}],
  ] as const) {
    const entries = Object.entries(record);
    for (let i = 0; i < entries.length; i += size)
      out.push(serialize({ part, entries: entries.slice(i, i + size) }));
  }
  return out.map((bytes) => {
    const shared = new Uint8Array(new SharedArrayBuffer(bytes.length));
    shared.set(bytes);
    return shared;
  });
}

function assemble(parts: Uint8Array[]): City {
  let city = {} as City;
  const records: Record<string, Record<string, unknown>> = {
    nodes: {},
    roads: {},
    lots: {},
    groups: {},
    walkLinks: {},
  };
  for (const bytes of parts) {
    const chunk = deserialize(bytes) as
      { part: 'meta'; value: City } | { part: string; entries: [string, unknown][] };
    if (chunk.part === 'meta') city = (chunk as { value: City }).value;
    else
      for (const [id, value] of (chunk as { entries: [string, unknown][] }).entries)
        records[chunk.part]![id] = value;
  }
  return {
    ...city,
    nodes: records.nodes as City['nodes'],
    roads: records.roads as City['roads'],
    parking: records.lots as City['parking'],
    junctionGroups: records.groups as City['junctionGroups'],
    ...(Object.keys(records.walkLinks!).length && {
      walk: { nodes: {}, links: records.walkLinks as NonNullable<City['walk']>['links'] },
    }),
  };
}

/** The partition: junction groups whole (a unit), each unit in the `cellM` square of its first
 * node, cells numbered by their first node. No compile is needed. */
export function squarePlan(city: City, cellM: number, rings: number): CellPlan {
  const { nodes, roads } = compileOrder(city);
  const index = new Map(nodes.map((node, n) => [node.id, n]));
  const unit = Int32Array.from(nodes, (_, n) => n);
  const find = (n: number): number => (unit[n] === n ? n : (unit[n] = find(unit[n]!)));
  for (const group of Object.values(city.junctionGroups ?? {})) {
    const members = group.nodes.map((id) => index.get(id)).filter((n) => n !== undefined);
    for (const n of members.slice(1)) {
      const a = find(members[0]!),
        b = find(n);
      if (a !== b) unit[Math.max(a, b)] = Math.min(a, b);
    }
  }
  for (let n = 0; n < nodes.length; n++) unit[n] = find(n);
  const cellOfKey = new Map<string, number>();
  const cell = new Int32Array(nodes.length);
  for (let n = 0; n < nodes.length; n++) {
    const { x, y } = nodes[unit[n]!]!.pos;
    const key = `${Math.floor(x / cellM)},${Math.floor(y / cellM)}`;
    let c = cellOfKey.get(key);
    if (c === undefined) cellOfKey.set(key, (c = cellOfKey.size));
    cell[n] = c;
  }
  return {
    count: cellOfKey.size,
    cell,
    unit,
    // Numbered once the cells have compiled (`compileParallel`).
    laneStart: new Int32Array(roads.length + 1),
    movementStart: new Int32Array(nodes.length + 1),
    halo: new Int32Array(cellOfKey.size).fill(rings),
  };
}

/** A cell compiled on the city cut down to its halo, its lanes and movements as keys. */
function compilePart(context: CellContext, cell: number): CellPart {
  const { plan, nodeIndex, roadIndex } = context;
  const inside = haloNodes(context, cell, plan.halo[cell]!);
  const local = cellCity(context, inside);
  // Only the lots with an aisle here: `compileNetwork` reads a lot by its aisles' ends.
  if (local.parking)
    local.parking = Object.fromEntries(
      Object.entries(local.parking).filter(([, lot]) =>
        (lot.aisles ?? []).some((id) => local.roads[id]),
      ),
    );
  const network = compileNetwork(local, context.options);
  const part: CellPart = {
    cell,
    nodes: [],
    extras: [],
    movementCounts: [],
    roads: [],
    laneCounts: [],
    lanes: [],
    movements: [],
    diagnostics: [],
    errors: [],
  };
  const own = (n: number) => plan.cell[n] === cell;
  if (!network.ok) {
    // Its errors about its own roads and nodes (a halo's edge may err where the whole does not).
    const ownIds = new Set<string>();
    for (const n of inside)
      if (own(n)) {
        const node = context.nodes[n]!;
        ownIds.add(node.id);
        for (const r of context.incident[n]!)
          if (nodeIndex.get(context.roads[r]!.to) === n) ownIds.add(context.roads[r]!.id);
      }
    part.errors = network.diagnostics.filter(
      (d) => d.severity === 'error' && d.refs.some((ref) => ownIds.has(ref.split('#')[0]!)),
    );
    return part;
  }
  const nodeOf = (n: number) => nodeIndex.get(network.nodes[n]!.id)!;
  const roadOf = (r: number) => roadIndex.get(network.roads[r]!.id)!;
  const laneOf = (l: number) => {
    const lane = network.lanes[l]!;
    if (lane.lane >= LANES) throw new Error(`Cell ${cell}: road with over ${LANES} lanes`);
    return laneKey(roadOf(lane.road), lane.lane);
  };
  const position = new Int32Array(network.movements.length);
  for (const node of network.nodes) node.movements.forEach((m, k) => (position[m] = k));
  const movementOf = (m: number) => moveKey(nodeOf(network.movements[m]!.node), position[m]!);
  for (const node of network.nodes) {
    const n = nodeOf(node.idx);
    if (!own(n)) continue;
    if (node.movements.length >= MOVES) throw new Error(`Cell ${cell}: node over ${MOVES} moves`);
    for (const m of node.movements) {
      const movement = network.movements[m]!;
      part.movements.push({
        ...movement,
        idx: movementOf(m),
        fromLane: laneOf(movement.fromLane),
        toLane: laneOf(movement.toLane),
        node: n,
        conflicts: movement.conflicts.map(movementOf),
      });
    }
    part.movementCounts.push(node.movements.length);
    node.idx = n;
    node.movements = node.movements.map(movementOf);
    for (const corner of junctionCorners(node))
      corner.roads = [roadOf(corner.roads[0]), roadOf(corner.roads[1])];
    part.nodes.push(node);
    part.extras.push(nodeExtras(node));
  }
  const ownRoads = new Set<string>();
  for (const road of network.roads) {
    const r = roadOf(road.idx);
    if (!own(nodeIndex.get(context.roads[r]!.to)!)) continue;
    ownRoads.add(road.id);
    for (const l of road.lanes) {
      const lane = network.lanes[l]!;
      part.lanes.push({
        ...lane,
        idx: laneOf(l),
        road: r,
        left: lane.left < 0 ? -1 : laneOf(lane.left),
        right: lane.right < 0 ? -1 : laneOf(lane.right),
        in: lane.in.map(movementOf),
        out: lane.out.map(movementOf),
      });
    }
    part.laneCounts.push(road.lanes.length);
    part.roads.push({
      ...road,
      idx: r,
      from: nodeOf(road.from),
      to: nodeOf(road.to),
      lanes: road.lanes.map(laneOf),
    });
  }
  part.diagnostics = network.diagnostics.filter(({ refs }) => ownRoads.has(refs[0]!));
  return part;
}

if (!isMainThread && (workerData as { kind?: string } | null)?.kind === 'parallel-compile') {
  const { shared, plan, options } = workerData as {
    shared: Uint8Array[];
    plan: CellPlan;
    options: CompileOptions;
  };
  try {
    const context = cellContext(assemble(shared), plan, options);
    parentPort!.on('message', (m: ToWorker) => {
      try {
        const parts = m.cells.map((c) => compilePart(context, c));
        parentPort!.postMessage({ type: 'parts', parts } satisfies FromWorker);
      } catch (error) {
        parentPort!.postMessage({
          type: 'error',
          message: error instanceof Error ? (error.stack ?? error.message) : String(error),
        } satisfies FromWorker);
      }
    });
    parentPort!.postMessage({ type: 'ready' } satisfies FromWorker);
  } catch (error) {
    parentPort!.postMessage({
      type: 'error',
      message: error instanceof Error ? (error.stack ?? error.message) : String(error),
    } satisfies FromWorker);
  }
}

export interface ParallelOptions {
  workers?: number;
  /** Cells a batch. */
  batch?: number;
  /** The cells' side, metres. */
  cellM?: number;
  /** Rings of halo round each cell. */
  rings?: number;
  /** Told as each step ends. */
  lap?: (what: string) => void;
}

/** The city's lane network compiled by cells on a pool of worker threads, joined, then finished
 * as `compile` finishes it. */
export async function compileParallel(
  city: City,
  deferWalk?: (finish: () => void) => void,
  options: CompileOptions = {},
  {
    workers = Math.max(1, Math.min(24, availableParallelism() - 2)),
    batch = 4,
    cellM = 2000,
    rings = 4,
    lap = () => {},
  }: ParallelOptions = {},
): Promise<CompileResult> {
  const plan = squarePlan(city, cellM, rings);
  const context = cellContext(city, plan, options);
  const shared = chunks(context.source);
  lap(`plan: ${plan.count} cells; city in ${shared.length} chunks`);
  // Largest first, then by index: the long cells start early, the pool's tail is short.
  const order = Array.from({ length: plan.count }, (_, c) => c).sort(
    (a, b) => context.cellNodes[b]!.length - context.cellNodes[a]!.length || a - b,
  );
  const parts: CellPart[] = [];
  const pool: Worker[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      let next = 0,
        busy = 0;
      const give = (worker: Worker) => {
        if (next >= order.length) {
          if (busy === 0) resolve();
          return;
        }
        const cells = order.slice(next, next + batch);
        next += cells.length;
        busy++;
        worker.postMessage({ type: 'batch', cells } satisfies ToWorker);
      };
      for (let w = 0; w < Math.min(workers, plan.count); w++) {
        const worker = new Worker(new URL(import.meta.url), {
          workerData: { kind: 'parallel-compile', shared, plan, options },
        });
        pool.push(worker);
        worker.on('error', reject);
        worker.on('message', (m: FromWorker) => {
          if (m.type === 'error') return reject(new Error(m.message));
          if (m.type === 'parts') {
            busy--;
            parts.push(...m.parts);
          }
          give(worker);
        });
      }
    });
  } finally {
    await Promise.all(pool.map((worker) => worker.terminate()));
  }
  lap(`cells: ${parts.length} compiled on ${pool.length} workers`);

  const errors = parts.flatMap((part) => part.errors);
  if (errors.length) return { ok: false, diagnostics: errors };
  // The numbering, as the whole compile's: each road's lanes in road order, each node's
  // movements in node order.
  const laneCount = new Int32Array(context.roads.length);
  const moveCount = new Int32Array(context.nodes.length);
  for (const part of parts) {
    part.roads.forEach((road, k) => (laneCount[road.idx] = part.laneCounts[k]!));
    part.nodes.forEach((node, k) => (moveCount[node.idx] = part.movementCounts[k]!));
  }
  for (let r = 0; r < laneCount.length; r++)
    plan.laneStart[r + 1] = plan.laneStart[r]! + laneCount[r]!;
  for (let n = 0; n < moveCount.length; n++)
    plan.movementStart[n + 1] = plan.movementStart[n]! + moveCount[n]!;
  const lane = (key: number) => plan.laneStart[Math.floor(key / LANES)]! + (key % LANES);
  const move = (key: number) => plan.movementStart[Math.floor(key / MOVES)]! + (key % MOVES);
  const networks: CellNetwork[] = parts.map((part) => {
    part.nodes.forEach((node, i) => {
      restoreNodeExtras(node, part.extras[i]!);
      node.movements = node.movements.map(move);
    });
    for (const m of part.movements) {
      m.idx = move(m.idx);
      m.fromLane = lane(m.fromLane);
      m.toLane = lane(m.toLane);
      m.conflicts = m.conflicts.map(move);
    }
    for (const l of part.lanes) {
      l.idx = lane(l.idx);
      if (l.left >= 0) l.left = lane(l.left);
      if (l.right >= 0) l.right = lane(l.right);
      l.in = l.in.map(move);
      l.out = l.out.map(move);
    }
    for (const r of part.roads) r.lanes = r.lanes.map(lane);
    return {
      cell: part.cell,
      nodes: part.nodes,
      roads: part.roads,
      lanes: part.lanes,
      movements: part.movements,
      diagnostics: part.diagnostics,
    };
  });
  const network = joinCells(context, networks);
  lap('join');
  const result = finishCompile(city, network, deferWalk, options);
  lap('finish');
  return result;
}
