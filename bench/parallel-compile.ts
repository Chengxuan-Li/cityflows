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
  cellExtent,
  guardList,
  parkedWork,
  planParking,
  workParking,
  type ParkingJob,
  type ParkingResult,
} from '../src/network/cell-parking';
import {
  compileNetwork,
  compileOrder,
  endFinish,
  startFinish,
  type CompileOptions,
} from '../src/network/compile';
import { givenProfiles, packedProfiles } from '../src/network/heights';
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
  CompiledCity,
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
// `compile` runs it, with its parking (the lots' bays and circulation, the roadside strips:
// src/network/cell-parking.ts, as the page's cell compile works them out) placed by the same pool
// while this thread runs the half of the finish that reads none of it (`startFinish`): the
// facilities by the cell their reach meets first, those cells' facilities in batches, the most
// bays first, each batch with the cells its facilities' reach meets; the workers take the next
// batch off a shared counter. The network deep-equals `compileNetwork`'s
// (bench/parallel-compile-check.ts), but its notes come in cell order.

/** A lane as (road index, lane number) and a movement as (node index, place in the node's list),
 * packed in one number each. */
const LANES = 64,
  MOVES = 4096;
export const laneKey = (road: number, lane: number) => road * LANES + lane;
export const moveKey = (node: number, k: number) => node * MOVES + k;

/** A cell's own network with lanes and movements as keys (`laneKey`, `moveKey`). */
export interface CellPart {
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

/** Parking batches, shared: each batch's facilities and cells (`cells`, each cell's `CellPart` as
 * its worker v8-serialised it, numbered on arrival by `laneStart` and `movementStart`), taken in
 * turn off `next`. */
interface ParkRequest {
  type: 'park';
  cells: (Uint8Array | null)[];
  batches: Uint8Array;
  next: Int32Array;
  profiles: Float64Array;
  laneStart: Int32Array;
  movementStart: Int32Array;
}

type ToWorker = { type: 'batch'; cells: number[] } | ParkRequest;
type FromWorker =
  | { type: 'ready' }
  | { type: 'parts'; cells: number[]; parts: Uint8Array[]; seconds: number[] }
  | { type: 'parked'; result: ParkingResult; batches: number; seconds: number }
  | { type: 'error'; message: string };

const toShared = (bytes: Uint8Array) => {
  const out = new Uint8Array(new SharedArrayBuffer(bytes.length));
  out.set(bytes);
  return out;
};

/** The joined network of `cells` as `workParking` reads a part of a city (`parkingView`): by the
 * whole's indices with gaps whose reads throw `OutsideView`, and the whole's grade profiles. The
 * worker's city holds every node and road, so its source needs no guard. */
function parkView(
  context: CellContext,
  request: ParkRequest,
  cells: readonly number[],
): { city: City; compiled: CompiledCity } {
  const nodes = new Array<CNode>(context.nodes.length);
  const roads = new Array<CRoad>(context.roads.length);
  const lanes = new Array<CLane>(request.laneStart[context.roads.length]!);
  const movements = new Array<CMovement>(request.movementStart[context.nodes.length]!);
  for (const c of cells) {
    const part = numberPart(
      deserialize(request.cells[c]!) as CellPart,
      request.laneStart,
      request.movementStart,
    );
    for (const node of part.nodes) nodes[node.idx] = node;
    for (const road of part.roads) roads[road.idx] = road;
    for (const lane of part.lanes) lanes[lane.idx] = lane;
    for (const movement of part.movements) movements[movement.idx] = movement;
  }
  const compiled = {
    nodes: guardList(nodes, 'node'),
    roads: guardList(roads, 'road'),
    lanes: guardList(lanes, 'lane'),
    movements: guardList(movements, 'movement'),
    parking: [],
    connectors: [],
    index: { node: context.nodeIndex, road: context.roadIndex, parking: new Map() },
  } as unknown as CompiledCity;
  givenProfiles(compiled, request.profiles, context.nodes.length);
  return { city: { ...context.city }, compiled };
}

/** A worker's parking: batches off the shared counter until none is left. */
function park(context: CellContext, request: ParkRequest): FromWorker {
  const started = performance.now();
  const batches = deserialize(request.batches) as { job: ParkingJob; cells: number[] }[];
  const result: ParkingResult = { lots: [], circulations: [], strips: [], outside: [] };
  let taken = 0;
  for (
    let b = Atomics.add(request.next, 0, 1);
    b < batches.length;
    b = Atomics.add(request.next, 0, 1)
  ) {
    const { job, cells } = batches[b]!;
    const view = parkView(context, request, cells);
    const done = workParking(view.city, view.compiled, job);
    for (const lot of done.lots) result.lots.push(lot);
    for (const entry of done.circulations) result.circulations.push(entry);
    for (const entry of done.strips) result.strips.push(entry);
    for (const id of done.outside) result.outside.push(id);
    taken++;
  }
  return { type: 'parked', result, batches: taken, seconds: (performance.now() - started) / 1000 };
}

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
  return out.map(toShared);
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

/** A cell's part numbered as the whole compile numbers it (each road's lanes in road order from
 * `laneStart`, each node's movements in node order from `movementStart`), in place, with its
 * nodes' extras restored: the main thread's join and the parking workers' views read it so. */
export function numberPart(
  part: CellPart,
  laneStart: ArrayLike<number>,
  movementStart: ArrayLike<number>,
): CellNetwork {
  const lane = (key: number) => laneStart[Math.floor(key / LANES)]! + (key % LANES);
  const move = (key: number) => movementStart[Math.floor(key / MOVES)]! + (key % MOVES);
  // In place: each list is the part's own (`compilePart` makes each afresh), and a parking worker
  // numbers every part it reads, so new lists would only feed its collector.
  const each = (list: number[], key: (k: number) => number) => {
    for (let i = 0; i < list.length; i++) list[i] = key(list[i]!);
  };
  part.nodes.forEach((node, i) => {
    restoreNodeExtras(node, part.extras[i]!);
    each(node.movements, move);
  });
  for (const m of part.movements) {
    m.idx = move(m.idx);
    m.fromLane = lane(m.fromLane);
    m.toLane = lane(m.toLane);
    each(m.conflicts, move);
  }
  for (const l of part.lanes) {
    l.idx = lane(l.idx);
    if (l.left >= 0) l.left = lane(l.left);
    if (l.right >= 0) l.right = lane(l.right);
    each(l.in, move);
    each(l.out, move);
  }
  for (const r of part.roads) each(r.lanes, lane);
  return {
    cell: part.cell,
    nodes: part.nodes,
    roads: part.roads,
    lanes: part.lanes,
    movements: part.movements,
    diagnostics: part.diagnostics,
  };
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
        if (m.type === 'park') parentPort!.postMessage(park(context, m) satisfies FromWorker);
        else {
          // Serialised here, not by the main thread: it keeps the bytes for the parking workers.
          const seconds: number[] = [];
          const parts = m.cells.map((c) => {
            const started = performance.now();
            const part = toShared(serialize(compilePart(context, c)));
            seconds.push((performance.now() - started) / 1000);
            return part;
          });
          parentPort!.postMessage({
            type: 'parts',
            cells: m.cells,
            parts,
            seconds,
          } satisfies FromWorker);
        }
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
  /** Parking batches a worker, about (a cell's facilities stay in one); 0: the parking stays in
   * `finishCompile`. */
  parkBatches?: number;
  /** Told as each step ends. */
  lap?: (what: string) => void;
}

/** The city's lane network compiled by cells on a pool of worker threads, joined, then finished
 * as `compile` finishes it, its parking placed by the pool meanwhile. */
export async function compileParallel(
  city: City,
  deferWalk?: (finish: () => void) => void,
  options: CompileOptions = {},
  {
    workers = Math.max(1, Math.min(24, availableParallelism() - 2)),
    batch = 4,
    cellM = 2000,
    rings = 4,
    parkBatches = 8,
    lap = () => {},
  }: ParallelOptions = {},
): Promise<CompileResult> {
  const plan = squarePlan(city, cellM, rings);
  const context = cellContext(city, plan, options);
  const chunked = chunks(context.source);
  lap(`plan: ${plan.count} cells; city in ${chunked.length} chunks`);
  // Largest first, then by index: the long cells start early, the pool's tail is short.
  const order = Array.from({ length: plan.count }, (_, c) => c).sort(
    (a, b) => context.cellNodes[b]!.length - context.cellNodes[a]!.length || a - b,
  );
  const parts: CellPart[] = [];
  // Each cell's part as its worker serialised it, which the parking workers read (`parkView`).
  const partBytes = new Array<Uint8Array | null>(plan.count).fill(null);
  const pool: Worker[] = [];
  // Each step's handler of the workers' replies; any worker's error fails the whole.
  let reply: (worker: Worker, m: FromWorker) => void = () => {};
  let fail: (error: Error) => void = () => {};
  const failed = new Promise<never>((_, reject) => (fail = reject));
  failed.catch(() => {});
  try {
    for (let w = 0; w < Math.min(workers, plan.count); w++) {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { kind: 'parallel-compile', shared: chunked, plan, options },
      });
      pool.push(worker);
      worker.on('error', fail);
      worker.on('message', (m: FromWorker) =>
        m.type === 'error' ? fail(new Error(m.message)) : reply(worker, m),
      );
    }
    // Each worker holds the chunks (its `workerData` is copied as it starts); they go with the
    // pool.
    chunked.length = 0;
    let slowest = { cell: -1, seconds: 0 };
    await Promise.race([
      failed,
      new Promise<void>((resolve) => {
        let next = 0,
          busy = 0,
          ready = 0;
        reply = (worker, m) => {
          if (m.type === 'ready' && ++ready === pool.length) lap('cells: every worker ready');
          if (m.type === 'parts') {
            busy--;
            m.parts.forEach((bytes, i) => {
              parts.push(deserialize(bytes) as CellPart);
              partBytes[m.cells[i]!] = bytes;
            });
            m.seconds.forEach((s, i) => {
              if (s > slowest.seconds) slowest = { cell: m.cells[i]!, seconds: s };
            });
          }
          if (next >= order.length) {
            if (busy === 0) resolve();
            return;
          }
          const cells = order.slice(next, next + batch);
          next += cells.length;
          busy++;
          worker.postMessage({ type: 'batch', cells } satisfies ToWorker);
        };
      }),
    ]);
    lap(
      `cells: ${parts.length} compiled on ${pool.length} workers; the slowest, cell ${slowest.cell} (${context.cellNodes[slowest.cell]?.length ?? 0} nodes), ${slowest.seconds.toFixed(1)} s`,
    );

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
    const networks: CellNetwork[] = parts.map((part) =>
      numberPart(part, plan.laneStart, plan.movementStart),
    );
    parts.length = 0;
    const network = joinCells(context, networks);
    lap('join');

    const parked =
      parkBatches > 0 && Object.keys(city.parking ?? {}).length > 0
        ? startParking(
            city,
            context,
            network,
            networks,
            partBytes,
            pool,
            parkBatches,
            lap,
            (handler) => {
              reply = handler;
            },
          )
        : undefined;
    if (!parked) {
      partBytes.fill(null);
      await Promise.all(pool.splice(0).map((worker) => worker.terminate()));
    }
    const begun = startFinish(city, network, options);
    lap('finish ahead');
    if ('ok' in begun) return begun;
    const work = parked && parkedWork(await Promise.race([failed, parked]));
    // The workers' cities and the cells' shared bytes go before the rest of the finish.
    await Promise.all(pool.splice(0).map((worker) => worker.terminate()));
    if (work)
      lap(
        `parked: ${work.lots.size} lots, ${work.strips.size} strips, ${work.circulations.size} circulations`,
      );
    const result = endFinish(begun, deferWalk, work);
    lap('finish');
    return result;
  } finally {
    await Promise.all(pool.map((worker) => worker.terminate()));
  }
}

/** The parking (`./cell-parking`) handed to the pool in batches: each cell's facilities
 * (`planParking`, a run a cell: those whose reach meets it first) with the other cells their reach
 * meets, in about `parkBatches` batches a worker, the most bays first. Resolves with each
 * worker's results once every batch is taken and done. */
function startParking(
  city: City,
  context: CellContext,
  network: ReturnType<typeof joinCells>,
  networks: readonly CellNetwork[],
  partBytes: (Uint8Array | null)[],
  pool: readonly Worker[],
  parkBatches: number,
  lap: (what: string) => void,
  listen: (handler: (worker: Worker, m: FromWorker) => void) => void,
): Promise<ParkingResult[]> {
  const { plan } = context;
  const extents = new Array<[number, number, number, number]>(plan.count).fill([0, 0, 0, 0]);
  for (const cell of networks) {
    const box = cellExtent(cell);
    if (box[0] <= box[2]) extents[cell.cell] = box;
  }
  const plans = planParking(
    context,
    Array.from({ length: plan.count }, (_, c) => [c]),
    extents,
  );
  // A lot's bays by its box, a strip's by its capacity.
  const lotBays = (id: string) => {
    const shape = city.parking![id]?.shape;
    if (shape?.kind !== 'polygon') return 1;
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of shape.ring) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    return 1 + ((maxX - minX) * (maxY - minY)) / 25;
  };
  const weight = plans.map(({ job }) => {
    let sum = 0;
    for (const group of job.lots) for (const id of group) sum += lotBays(id);
    for (const strip of job.strips) sum += 1 + strip.capacity;
    return sum;
  });
  const busy = Array.from({ length: plan.count }, (_, c) => c)
    .filter((c) => weight[c]! > 0)
    .sort((a, b) => weight[b]! - weight[a]! || a - b);
  // About `parkBatches` batches a worker: the cells with the most bays alone, the others joined to
  // about as many bays a batch. A cell's facilities stay together: a batch reads the cells their
  // reach meets, a few cells' compiled network, once.
  const target = weight.reduce((sum, w) => sum + w, 0) / (pool.length * parkBatches);
  const batches: { job: ParkingJob; cells: number[]; weight: number }[] = [];
  let job: ParkingJob = { lots: [], signalled: [], strips: [] };
  let cells = new Set<number>(),
    sum = 0;
  for (const c of busy) {
    const own = plans[c]!;
    for (const group of own.job.lots) job.lots.push(group);
    for (const id of own.job.signalled) job.signalled.push(id);
    for (const strip of own.job.strips) job.strips.push(strip);
    cells.add(c);
    for (const other of own.cells) cells.add(other);
    sum += weight[c]!;
    if (sum >= target || c === busy.at(-1)) {
      batches.push({ job, cells: [...cells].sort((a, b) => a - b), weight: sum });
      job = { lots: [], signalled: [], strips: [] };
      cells = new Set();
      sum = 0;
    }
  }
  batches.sort((a, b) => b.weight - a.weight);
  // The cells as their workers serialised them; those no batch reads are let go.
  const wanted = new Set(batches.flatMap(({ cells }) => cells));
  const cellBytes = partBytes.map((bytes, c) => (wanted.has(c) ? bytes : null));
  partBytes.fill(null);
  const shared = (from: Int32Array) => {
    const out = new Int32Array(new SharedArrayBuffer(from.byteLength));
    out.set(from);
    return out;
  };
  const packed = packedProfiles(network as unknown as CompiledCity);
  const profiles = new Float64Array(new SharedArrayBuffer(packed.byteLength));
  profiles.set(packed);
  const request: ParkRequest = {
    type: 'park',
    cells: cellBytes,
    batches: toShared(serialize(batches)),
    next: new Int32Array(new SharedArrayBuffer(4)),
    profiles,
    laneStart: shared(plan.laneStart),
    movementStart: shared(plan.movementStart),
  };
  lap(
    `parking: ${batches.length} batches of ${busy.length} cells' facilities, ${wanted.size} cells sent`,
  );
  const done = new Promise<ParkingResult[]>((resolve) => {
    const results: ParkingResult[] = [];
    let taken = 0,
      slowest = 0,
      outside = 0;
    listen((_, m) => {
      if (m.type !== 'parked') return;
      results.push(m.result);
      taken += m.batches;
      slowest = Math.max(slowest, m.seconds);
      outside += m.result.outside.length;
      if (results.length === pool.length) {
        lap(
          `parking done: ${taken} batches, the slowest worker ${slowest.toFixed(1)} s, ${outside} facilities left to this thread`,
        );
        resolve(results);
      }
    });
  });
  for (const worker of pool) worker.postMessage(request satisfies ToWorker);
  return done;
}
