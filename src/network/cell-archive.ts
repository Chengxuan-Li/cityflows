import type { City, SignalProgram } from '../schema';
import {
  cellContext,
  compileByCells,
  firstDifference,
  fitHalos,
  planNumbering,
  type CellPlan,
} from './cell-compile';
import { partitionCells } from './cells';
import {
  adoptSignalPrograms,
  compileNetwork,
  signalProgramsOf,
  type CompiledNetwork,
  type CompileOptions,
} from './compile';
import { nodeExtras, restoreNodeExtras, type NodeExtras } from './junctions';
import { buildLaneSpatial } from './spatial';
import type { CLane, CMovement, CNode, CompiledCity, CRoad, Diagnostic } from './types';
import { emptyWalkGraph } from './walk';

// Traffic cells, phase 4 (docs/decisions/2026-12-17-traffic-cells.md, 4.7): a compiled city as an
// archive of its cells. Each cell's document holds its own nodes (with what compile keeps beside
// them, `nodeExtras`), the roads that end at them, their lanes and the nodes' movements, as the
// whole compile finished them. The index holds the rest of the compiled city (places, connectors,
// parking, lots, strips, groups, rail, airside, transit), the cell plan, the signal programs the walk
// phases come from and the compile's diagnostics. Read back and joined (`assembleCompiled`), it is
// the compiled city it was written from (`firstDifference` finds none); the walk graph is compiled
// after (`compileWalkOf`), as a deferred compile does. JSON, with numbers JSON cannot hold (-0,
// infinities, NaN), typed arrays and maps tagged (`encodeJson`).

/** The members of a compiled city kept by cell; `index`, `laneSpatial` and `walk` are rebuilt. */
type CellMembers = 'nodes' | 'roads' | 'lanes' | 'movements';
type Rebuilt = CellMembers | 'index' | 'laneSpatial' | 'walk';

export interface CellArchiveIndex {
  /** Bumped when the layout changes; an archive of another version is not read. */
  format: typeof CELL_ARCHIVE_FORMAT;
  /** What the cells were compiled from: the archive's `city.json` hash. */
  city: string;
  plan: CellPlan;
  /** Each cell's extent: the box round its nodes. */
  boxes: [number, number, number, number][];
  /** Lane, node and movement counts, for the arrays the cells fill. */
  counts: Record<CellMembers, number>;
  compiled: Omit<CompiledCity, Rebuilt>;
  programs: [number, { program: SignalProgram; vehicles: boolean[] }][];
  diagnostics: Diagnostic[];
  /** The road-level graph (`routing/graph.ts` `roadLevelGraph`), where the writer gave it. */
  roads?: RoadLevelGraph;
}

/** A compiled city's roads as one graph, by road index, without lanes: what the cell tier and the
 * overlay start from before the lanes of a cell are read (phase 2's seam). */
export interface RoadLevelGraph {
  from: Int32Array;
  to: Int32Array;
  lengthM: Float64Array;
  freeFlowS: Float64Array;
  lanes: Int32Array;
  capacityVps: Float64Array;
  /** Road `r`'s next roads are `edgeTo[edgeStart[r]]` to `edgeTo[edgeStart[r + 1] - 1]`. */
  edgeStart: Int32Array;
  edgeTo: Int32Array;
  edgePenaltyS: Float64Array;
}

export interface CellDocument {
  cell: number;
  nodes: CNode[];
  extras: NodeExtras[];
  roads: CRoad[];
  lanes: CLane[];
  movements: CMovement[];
}

export const CELL_ARCHIVE_FORMAT = 1;

export const cellFile = (cell: number) => `cells/${cell}.json`;
export const CELL_INDEX_FILE = 'cells/index.json';

/** JSON of a compiled city's parts: -0, infinities and NaN as `{ $n }`, typed arrays as `{ $f64 }`
 * and `{ $i32 }`, maps as `{ $map }` (their entries). An undefined member is left out. */
export function encodeJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (typeof v === 'number')
      return Number.isFinite(v) && !Object.is(v, -0)
        ? v
        : { $n: Object.is(v, -0) ? '-0' : String(v) };
    if (v instanceof Float64Array) return { $f64: Array.from(v) };
    if (v instanceof Int32Array) return { $i32: Array.from(v) };
    if (v instanceof Map) return { $map: [...v] };
    return v;
  });
}

export function decodeJson<T>(text: string): T {
  return JSON.parse(text, (_key, v: unknown) => {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return v;
    const tagged = v as {
      $n?: string;
      $f64?: number[];
      $i32?: number[];
      $map?: [unknown, unknown][];
    };
    if (tagged.$n !== undefined) return Number(tagged.$n);
    if (tagged.$f64) return Float64Array.from(tagged.$f64);
    if (tagged.$i32) return Int32Array.from(tagged.$i32);
    if (tagged.$map) return new Map(tagged.$map);
    return v;
  }) as T;
}

/** A compiled city (by `compile`, with its walk graph or not) as its cells' documents and an index. */
export function writeCellArchive(
  compiled: CompiledCity,
  plan: CellPlan,
  city: string,
  diagnostics: Diagnostic[],
  roadLevel?: RoadLevelGraph,
): { index: string; cells: string[] } {
  const documents: CellDocument[] = Array.from({ length: plan.count }, (_, cell) => ({
    cell,
    nodes: [],
    extras: [],
    roads: [],
    lanes: [],
    movements: [],
  }));
  const boxes = Array.from({ length: plan.count }, (): [number, number, number, number] => [
    Infinity,
    Infinity,
    -Infinity,
    -Infinity,
  ]);
  for (const node of compiled.nodes) {
    const cell = plan.cell[node.idx]!;
    const document = documents[cell]!;
    // The walk phases come with the walk graph, compiled after reading.
    document.nodes.push(
      node.signal
        ? {
            ...node,
            signal: { ...node.signal, phases: node.signal.phases.map((p) => ({ ...p, walk: [] })) },
          }
        : node,
    );
    document.extras.push(nodeExtras(node));
    for (const m of node.movements) document.movements.push(compiled.movements[m]!);
    const box = boxes[cell]!;
    box[0] = Math.min(box[0], node.pos.x);
    box[1] = Math.min(box[1], node.pos.y);
    box[2] = Math.max(box[2], node.pos.x);
    box[3] = Math.max(box[3], node.pos.y);
  }
  for (const road of compiled.roads) {
    const document = documents[plan.cell[road.to]!]!;
    document.roads.push(road);
    for (const l of road.lanes) document.lanes.push(compiled.lanes[l]!);
  }
  const { nodes, roads, lanes, movements } = compiled;
  const rest: Partial<CompiledCity> = { ...compiled };
  for (const key of [
    'nodes',
    'roads',
    'lanes',
    'movements',
    'index',
    'laneSpatial',
    'walk',
  ] as const)
    delete rest[key];
  const index: CellArchiveIndex = {
    format: CELL_ARCHIVE_FORMAT,
    city,
    plan,
    boxes,
    counts: {
      nodes: nodes.length,
      roads: roads.length,
      lanes: lanes.length,
      movements: movements.length,
    },
    compiled: rest as CellArchiveIndex['compiled'],
    programs: signalProgramsOf(compiled),
    diagnostics,
    ...(roadLevel && { roads: roadLevel }),
  };
  return { index: encodeJson(index), cells: documents.map(encodeJson) };
}

export const readCellIndex = (text: string) => {
  const index = decodeJson<CellArchiveIndex>(text);
  if (index.format !== CELL_ARCHIVE_FORMAT) throw new Error(`Cell archive format ${index.format}`);
  return index;
};
export const readCell = (text: string) => decodeJson<CellDocument>(text);

/** The nodes, roads, lanes and movements of the cells read so far, at their places in the whole
 * city's arrays: `assembleCompiled` takes them once every cell is in. */
export class CellArrays {
  readonly nodes: CNode[];
  readonly roads: CRoad[];
  readonly lanes: CLane[];
  readonly movements: CMovement[];
  readonly loaded = new Set<number>();
  readonly index: CellArchiveIndex;
  constructor(index: CellArchiveIndex) {
    this.index = index;
    const { counts } = index;
    this.nodes = new Array<CNode>(counts.nodes);
    this.roads = new Array<CRoad>(counts.roads);
    this.lanes = new Array<CLane>(counts.lanes);
    this.movements = new Array<CMovement>(counts.movements);
  }
  add(document: CellDocument) {
    document.nodes.forEach((node, i) => {
      restoreNodeExtras(node, document.extras[i]!);
      this.nodes[node.idx] = node;
    });
    for (const road of document.roads) this.roads[road.idx] = road;
    for (const lane of document.lanes) this.lanes[lane.idx] = lane;
    for (const movement of document.movements) this.movements[movement.idx] = movement;
    this.loaded.add(document.cell);
  }
  get complete() {
    return this.loaded.size === this.index.plan.count;
  }
}

const indices = (entities: readonly { id: string; idx: number }[]) =>
  new Map(entities.map((entity) => [entity.id, entity.idx]));

/** The compiled city of a whole cell archive, its walk graph empty (`compileWalkOf` fills it). */
export function assembleCompiled(arrays: CellArrays): CompiledCity {
  if (!arrays.complete) throw new Error('Not every cell is read');
  const { nodes, roads, lanes, movements, index } = arrays;
  const rest = index.compiled;
  const compiled: CompiledCity = {
    ...rest,
    walk: emptyWalkGraph(),
    nodes,
    roads,
    lanes,
    movements,
    index: {
      node: indices(nodes),
      road: indices(roads),
      lane: indices(lanes),
      movement: indices(movements),
      place: indices(rest.places),
      connector: indices(rest.connectors),
      parking: indices(rest.parking),
      ...(rest.groups && { group: indices(rest.groups) }),
    },
    laneSpatial: buildLaneSpatial(lanes),
  };
  adoptSignalPrograms(compiled, index.programs);
  return compiled;
}

/** The cells whose box (round their nodes) meets `box` (min x, min y, max x, max y). */
export function cellsNear(index: CellArchiveIndex, box: [number, number, number, number]) {
  const near: number[] = [];
  index.boxes.forEach(([x0, y0, x1, y1], cell) => {
    if (x0 <= box[2] && x1 >= box[0] && y0 <= box[3] && y1 >= box[1]) near.push(cell);
  });
  return near;
}

/** A compiled city's cell archive, from the city it was compiled from (`whole`: `compile`'s, its
 * walk graph deferred or not; `options`: the compile's) and that city's archive hash. The cells are
 * phase 0's (`partitionCells`, `targetLaneKm`), each compiled with the fewest rings of halo that
 * give its own as the whole compile does (`fitHalos`); the cells joined are checked against the
 * whole compile, and the archive refused where they differ. `lap` is called as each step ends. */
export function buildCellArchive(
  city: City,
  whole: CompiledCity,
  diagnostics: Diagnostic[],
  cityHash: string,
  options: CompileOptions = {},
  targetLaneKm = 25,
  lap: (step: 'partition' | 'halos' | 'cells' | 'check' | 'write') => void = () => {},
  roads?: RoadLevelGraph,
) {
  const partition = partitionCells(whole, { targetLaneKm });
  const level = partition.levels[0]!;
  const plan: CellPlan = {
    count: level.count,
    cell: level.node,
    unit: partition.unit,
    ...planNumbering(whole),
    halo: new Int32Array(level.count),
  };
  lap('partition');
  const context = cellContext(city, plan, options);
  plan.halo.set(fitHalos(context, compileNetwork(city, options) as CompiledNetwork, { from: 2 }));
  lap('halos');
  const joined = compileByCells(context, whole.walk.nodes.length ? undefined : () => {});
  lap('cells');
  if (!joined.ok) throw new Error('The cells do not compile');
  const difference =
    firstDifference(joined.compiled, whole) ??
    firstDifference(joined.compiled.nodes.map(nodeExtras), whole.nodes.map(nodeExtras), '$extras');
  if (difference)
    throw new Error(`The cells joined differ from the whole compile at ${difference}`);
  lap('check');
  const archive = writeCellArchive(whole, plan, cityHash, diagnostics, roads);
  lap('write');
  return { ...archive, plan };
}
