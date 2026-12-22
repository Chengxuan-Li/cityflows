import Flatbush from 'flatbush';
import type { City, Node, ParkingFacility, Road } from '../schema';
import type { CellContext, CellNetwork } from './cell-compile';
import { centroid, type CompiledNetwork, type ParkedWork } from './compile';
import { MinHeap } from '../geo/heap';
import { lotCirculation, type GivenCirculation } from './lot-paths';
import { lotEntrances } from './parking';
import { givenProfiles, packedProfiles } from './heights';
import { restoreNodeExtras, type NodeExtras } from './junctions';
import { lotGroups, lotSources, placeStalls, stallGround, type StallGround } from './stalls';
import { pairedRoads, stripLayout, type StripLayout } from './strips';
import type { CLot, CompiledCity } from './types';
import type { Vec2 } from '../geo/vec2';
import { simplifyLine, SIMPLIFY_M } from './simplify';

// Traffic cells, phase 4 (docs/decisions/2026-12-17-traffic-cells.md, section 13): the parking
// steps that took most of `finishCompile` on the page (the lots' bays, `placeStalls`, and their
// circulation, `lotCirculation`; the roadside strips' bays, `stripLayout`) worked out by the
// workers that compiled the cells, each on
// the part of the city round its facilities: the cells it compiled and those others sent it,
// joined by the whole city's indices with gaps between. A facility's spatial reads stay within a
// box round it (`LOT_REACH_M`, `STRIP_REACH_M`), so a part that holds every cell whose geometry
// meets that box holds everything they find there. Every other read goes by index or id; a read
// of a node, road, lane or movement the part lacks throws `OutsideView`, and that facility is
// left to the page (`finishCompile` works out what `ParkedWork` lacks). Lots are placed in groups
// that never test each other's bays (`lotGroups`), each in its order, as the whole compile does.

/** How far round a lot's shape its bays read the network: the bodies driving the bends near it
 * reach 7.5 m, along movements (and the lanes on from them) a few tens of metres long; its aisles'
 * ends and their junctions' turns lie near it. */
const LOT_REACH_M = 50;
/** How far round a strip's road (its centreline, and its mapped area) its bays read: the curb lane
 * lies within a carriageway of it, the bays within their depth and shift of that lane, and the
 * driven bands a body tests within a few metres of the bay. */
const STRIP_REACH_M = 60;

type Box = [number, number, number, number];

/** A cell's extent: the box round its nodes and their outlines, its roads' surfaces and its lanes'
 * and movements' lines, all the geometry the parking steps search. */
export function cellExtent(network: CellNetwork): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (line: readonly { x: number; y: number }[]) => {
    for (const { x, y } of line) {
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
    }
  };
  for (const node of network.nodes) add([node.pos, ...node.outline]);
  for (const road of network.roads) add(road.surface);
  for (const lane of network.lanes) add(lane.polyline);
  for (const movement of network.movements) add(movement.polyline);
  return box;
}

/** A worker's share of the parking: groups of lots (`lotGroups`), each placed in its order, and
 * roadside facilities with their bay count and whether their road has a reverse partner. */
export interface ParkingJob {
  lots: string[][];
  /** Lots whose circulation the page works out: their aisles meet a signal, and it reads the turns
   * the signals' compile finds never green. */
  signalled: string[];
  strips: {
    id: string;
    strip: NonNullable<ParkingFacility['strip']>;
    capacity: number;
    paired: boolean;
  }[];
}

/** What a worker gets for its job: the whole city's grade profiles (`packedProfiles`, which a part
 * cannot work out) and its node and road ids in compiled order. */
export interface ParkingRequest {
  job: ParkingJob;
  profiles: Float64Array;
  nodeIds: string[];
  roadIds: string[];
}

/** By worker (each compiled `runs[w]`): its job and the cells it reads besides its own. */
export function planParking(
  context: CellContext,
  runs: readonly (readonly number[])[],
  extents: readonly Box[],
): { job: ParkingJob; cells: number[] }[] {
  const { city } = context;
  const index = new Flatbush(Math.max(1, extents.length));
  for (const [minX, minY, maxX, maxY] of extents) index.add(minX, minY, maxX, maxY);
  if (!extents.length) index.add(0, 0, 0, 0);
  index.finish();
  const owner = new Int32Array(context.plan.count);
  runs.forEach((run, w) => run.forEach((cell) => (owner[cell] = w)));
  const plans = runs.map(() => ({
    job: { lots: [], signalled: [], strips: [] } as ParkingJob,
    cells: new Set<number>(),
  }));
  const lineBox = (line: readonly { x: number; y: number }[], margin: number): Box => {
    const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const { x, y } of line) {
      box[0] = Math.min(box[0], x - margin);
      box[1] = Math.min(box[1], y - margin);
      box[2] = Math.max(box[2], x + margin);
      box[3] = Math.max(box[3], y + margin);
    }
    return box;
  };
  // One count per worker, reset after each facility: a run per cell (bench/parallel-compile.ts)
  // makes thousands of runs, and an array of them per facility thrashed a large heap's collector.
  const counts = new Int32Array(runs.length);
  /** The worker that compiled most of the cells `boxes` meet (the first such, else the first
   * worker), given the others. */
  const assign = (boxes: Box[]) => {
    const cells = new Set<number>();
    for (const [minX, minY, maxX, maxY] of boxes)
      for (const cell of index.search(minX, minY, maxX, maxY)) cells.add(cell);
    for (const cell of cells) counts[owner[cell]!]!++;
    let w = 0;
    for (const cell of cells) {
      const k = owner[cell]!;
      if (counts[k]! > counts[w]! || (counts[k] === counts[w] && k < w)) w = k;
    }
    for (const cell of cells) counts[owner[cell]!] = 0;
    for (const cell of cells) if (owner[cell] !== w) plans[w]!.cells.add(cell);
    return plans[w]!.job;
  };
  const signalised = (id: string) => city.nodes[id]?.control === 'signal';
  const lots = new Map(lotSources(city).map((lot) => [lot.id, lot]));
  for (const group of lotGroups(city)) {
    const sources = group.map((id) => lots.get(id)!);
    const boxes = sources.flatMap((lot) =>
      lot.shape?.kind === 'polygon' ? [lineBox(lot.shape.ring, LOT_REACH_M)] : [],
    );
    // A lot without a shape has no bays: any worker gives it.
    const job = boxes.length ? assign(boxes) : plans[0]!.job;
    job.lots.push(group);
    for (const lot of sources)
      if (
        (lot.aisles ?? []).some((id) => {
          const road = city.roads[id];
          return road && (signalised(road.from) || signalised(road.to));
        })
      )
        job.signalled.push(lot.id);
  }
  const paired = pairedRoads(city);
  for (const facility of Object.values(city.parking ?? {}).sort((a, b) =>
    a.id.localeCompare(b.id),
  )) {
    const strip = facility.strip;
    const road = strip && city.roads[strip.roadId];
    if (facility.kind !== 'roadside' || !strip || !road) continue;
    const boxes = [lineBox(road.centerline, STRIP_REACH_M)];
    if (strip.ring) boxes.push(lineBox(strip.ring, STRIP_REACH_M));
    assign(boxes).strips.push({
      id: facility.id,
      strip,
      capacity: facility.capacity,
      paired: paired.has(strip.roadId),
    });
  }
  return plans.map(({ job, cells }) => ({ job, cells: [...cells].sort((a, b) => a - b) }));
}

/** What every worker's request holds besides its job, from the joined cells. */
export function parkingBasis(
  context: CellContext,
  network: CompiledNetwork,
): Omit<ParkingRequest, 'job'> {
  return {
    profiles: packedProfiles(network as unknown as CompiledCity),
    nodeIds: context.nodes.map((node) => node.id),
    roadIds: context.roads.map((road) => road.id),
  };
}

/** A cell as a worker sends it to another for its parking: its network, its nodes' extras, and
 * the source of its roads and of their ends. */
export interface CellPart {
  network: CellNetwork;
  extras: NodeExtras[];
  nodes: Node[];
  roads: Road[];
}

/** `network` (compiled by the worker of `context`) as another worker's parking reads it. */
export function cellPart(
  context: CellContext,
  network: CellNetwork,
  extras: NodeExtras[],
): CellPart {
  const nodes = new Set<number>(network.nodes.map((node) => node.idx));
  for (const road of network.roads) nodes.add(road.from).add(road.to);
  return {
    network,
    extras,
    nodes: [...nodes].map((n) => context.nodes[n]!),
    roads: network.roads.map((road) => context.roads[road.idx]!),
  };
}

/** A read outside a worker's part of the city (`parkingView`). */
export class OutsideView extends Error {}

/** `list` with gaps whose element reads throw `OutsideView` (iteration passes over them); also
 * bench/parallel-compile.ts's parking views. */
export function guardList<T extends object>(list: T[], what: string): T[] {
  return new Proxy(list, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (
        value === undefined &&
        typeof key === 'string' &&
        /^\d+$/.test(key) &&
        +key < target.length
      )
        throw new OutsideView(`${what} ${key}`);
      return value;
    },
  });
}

/** `record` whose reads of the ids in `known` it lacks throw `OutsideView`. */
function guardRecord<T>(record: Record<string, T>, known: ReadonlySet<string>, what: string) {
  return new Proxy(record, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (value === undefined && typeof key === 'string' && known.has(key))
        throw new OutsideView(`${what} ${key}`);
      return value;
    },
  });
}

/** The part of the city a worker's parking reads: its own cells (compiled by `context`, its share
 * of the city) and the cells others sent it, by the whole city's indices, with the whole city's
 * profiles; and its share of the city with the sources of the cells sent. */
export function parkingView(
  context: CellContext,
  own: readonly CellNetwork[],
  sent: readonly CellPart[],
  request: Omit<ParkingRequest, 'job'>,
): { city: City; compiled: CompiledCity } {
  const { plan } = context;
  const nodes = new Array<CellNetwork['nodes'][number]>(plan.cell.length);
  const roads = new Array<CellNetwork['roads'][number]>(plan.laneStart.length - 1);
  const lanes = new Array<CellNetwork['lanes'][number]>(plan.laneStart[roads.length]!);
  const movements = new Array<CellNetwork['movements'][number]>(plan.movementStart[nodes.length]!);
  const cityNodes: Record<string, Node> = { ...context.city.nodes };
  const cityRoads: Record<string, Road> = { ...context.city.roads };
  const add = (network: CellNetwork) => {
    for (const node of network.nodes) nodes[node.idx] = node;
    for (const road of network.roads) roads[road.idx] = road;
    for (const lane of network.lanes) lanes[lane.idx] = lane;
    for (const movement of network.movements) movements[movement.idx] = movement;
  };
  own.forEach(add);
  for (const part of sent) {
    part.network.nodes.forEach((node, i) => restoreNodeExtras(node, part.extras[i]!));
    add(part.network);
    for (const node of part.nodes) cityNodes[node.id] = node;
    for (const road of part.roads) cityRoads[road.id] = road;
  }
  const compiled = {
    nodes: guardList(nodes, 'node'),
    roads: guardList(roads, 'road'),
    lanes: guardList(lanes, 'lane'),
    movements: guardList(movements, 'movement'),
    parking: [],
    connectors: [],
    index: {
      node: new Map(request.nodeIds.map((id, i) => [id, i])),
      road: new Map(request.roadIds.map((id, i) => [id, i])),
      parking: new Map(),
    },
  } as unknown as CompiledCity;
  givenProfiles(compiled, request.profiles, request.nodeIds.length);
  const city: City = {
    ...context.city,
    nodes: guardRecord(cityNodes, new Set(request.nodeIds), 'source node'),
    roads: guardRecord(cityRoads, new Set(request.roadIds), 'source road'),
  };
  return { city, compiled };
}

/** A worker's parking: the lots it placed, the strips it laid out (null: no curb lane), and what
 * read outside its part, for the page. */
export interface ParkingResult {
  /** As placed, before their circulation moves their bays' access points. */
  lots: CLot[];
  circulations: [string, GivenCirculation][];
  strips: [string, StripLayout | null][];
  /** The lots and strips left to the page. */
  outside: string[];
  lines?: SimplifiedLines;
}

export function workParking(city: City, compiled: CompiledCity, job: ParkingJob): ParkingResult {
  const result: ParkingResult = { lots: [], circulations: [], strips: [], outside: [] };
  const queue = new MinHeap();
  const outside = (error: unknown, ids: string[]) => {
    if (!(error instanceof OutsideView)) throw error;
    result.outside.push(...ids);
  };
  let ground: StallGround | undefined;
  const signalled = new Set(job.signalled);
  for (const group of job.lots)
    try {
      ground ??= stallGround(city, compiled);
      const lots = placeStalls(
        city,
        compiled,
        group.map((id) => city.parking![id]!),
        ground,
      );
      const placed = structuredClone(lots);
      const circulations = lots.flatMap((lot) =>
        signalled.has(lot.id) ? [] : [circulation(city, compiled, lot, queue)],
      );
      result.lots.push(...placed);
      result.circulations.push(...circulations);
    } catch (error) {
      outside(error, group);
    }
  for (const { id, strip, capacity, paired } of job.strips)
    try {
      const set = new Set(paired ? [strip.roadId] : []);
      result.strips.push([id, stripLayout(city, compiled, { strip }, capacity, set) ?? null]);
    } catch (error) {
      outside(error, [id]);
    }
  return result;
}

/** A lot's circulation as `compileLotPaths` works it out, its entries' connectors numbered in the
 * order the lot's are made (`lotEntrances`), and its bays' access points after it. A lot whose
 * shape has no area gets no facility, so no connectors. */
function circulation(
  city: City,
  compiled: CompiledCity,
  lot: CLot,
  queue: MinHeap,
): [string, GivenCirculation] {
  const source = city.parking![lot.id]!;
  let entrances: Parameters<typeof lotCirculation>[5] = [];
  if (source.shape?.kind === 'polygon' && centroid(source.shape)) {
    const made = lotEntrances(city, compiled, source, lot);
    // As `compileLotPaths` reads a facility's: its way in, then its ways only out.
    const order = [
      ...new Set([
        ...made.flatMap((c, k) => (c.direction !== 'out' ? [k] : [])),
        ...made.flatMap((c, k) => (c.direction !== 'in' ? [k] : [])),
      ]),
    ];
    entrances = order.map((k) => ({ ...made[k]!, idx: k }));
  }
  const graph = lotCirculation(city, compiled, lot, lot.stalls, queue, entrances);
  return [lot.id, { ...(graph && { graph }), access: lot.stalls.map((stall) => stall.access) }];
}

/** A place compiled by detail: the lines `endFinish` simplifies of a worker's own cells (its roads'
 * references, its junctions' outlines), by index, simplified as it does. */
export interface SimplifiedLines {
  roads: number[];
  references: Vec2[][];
  nodes: number[];
  outlines: Vec2[][];
}

export function simplifiedLines(networks: readonly CellNetwork[]): SimplifiedLines {
  const lines: SimplifiedLines = { roads: [], references: [], nodes: [], outlines: [] };
  // A corridor's roads share their reference.
  const references = new Map<Vec2[], Vec2[]>();
  for (const { roads, nodes } of networks) {
    for (const road of roads) {
      let reference = references.get(road.reference);
      if (!reference) references.set(road.reference, (reference = simplifyLine(road.reference)));
      lines.roads.push(road.idx);
      lines.references.push(reference);
    }
    for (const node of nodes) {
      lines.nodes.push(node.idx);
      lines.outlines.push(simplifyLine(node.outline, SIMPLIFY_M, true));
    }
  }
  return lines;
}

/** The workers' results as `finishCompile` takes them. */
export function parkedWork(results: readonly ParkingResult[]): ParkedWork {
  const lines = results.flatMap(({ lines }) => (lines ? [lines] : []));
  return {
    lots: new Map(results.flatMap(({ lots }) => lots.map((lot) => [lot.id, lot] as const))),
    strips: new Map(results.flatMap(({ strips }) => strips)),
    circulations: new Map(results.flatMap(({ circulations }) => circulations)),
    ...(lines.length && {
      references: new Map(
        lines.flatMap(({ roads, references }) => roads.map((r, i) => [r, references[i]!] as const)),
      ),
      outlines: new Map(
        lines.flatMap(({ nodes, outlines }) => nodes.map((n, i) => [n, outlines[i]!] as const)),
      ),
    }),
  };
}
