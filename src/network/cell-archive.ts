import type { City } from '../schema';
import {
  cellContext,
  compileByCells,
  compileCell,
  firstDifference,
  fitHalos,
  planNumbering,
  type CellContext,
  type CellNetwork,
  type CellPlan,
} from './cell-compile';
import { partitionCells } from './cells';
import { compileNetwork, type CompiledNetwork, type CompileOptions } from './compile';
import { nodeExtras, restoreNodeExtras, type NodeExtras } from './junctions';
import type { CompiledCity } from './types';

// Traffic cells, phase 4 (docs/decisions/2026-12-17-traffic-cells.md, 4.7): a place's cell plan,
// with which the page compiles its city a cell at a time from the city it has read (each cell with
// its halo, `cell-compile.ts`), those round the view first, and joins them to the whole compile.
// The plan is checked at import: the cells joined deep-equal the whole compile. The compiled lane
// network itself is not stored: written out it was 642 MB of JSON (138 MB gzipped) for the Lübeck
// region, against its 52 MB archive (the phase 4 result in the design note).

export interface CellArchiveIndex {
  /** Bumped when the layout changes; an index of another format is not read. */
  format: typeof CELL_ARCHIVE_FORMAT;
  /** What the plan was made for: the archive's `city.json` hash. */
  city: string;
  plan: CellPlan;
  /** Each cell's extent: the box round its nodes (min x, min y, max x, max y). */
  boxes: [number, number, number, number][];
  /** The road-level graph (`routing/graph.ts` `roadLevelGraph`), where the writer gave it. */
  roads?: RoadLevelGraph;
}

/** A compiled city's roads as one graph, by road index, without lanes: what the cell tier and the
 * overlay start from before a cell's lanes are compiled (phase 2's seam). */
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

export const CELL_ARCHIVE_FORMAT = 2;
export const CELL_INDEX_FILE = 'cells/index.json';

/** JSON with -0, infinities and NaN as `{ $n }`, typed arrays as `{ $f64 }` and `{ $i32 }`, maps
 * as `{ $map }` (their entries). An undefined member is left out. `tags.used` is set when anything
 * was tagged: text with none reads back with `JSON.parse` (the region's city for the compile's
 * workers: 0.3 s against 2.5 s by `decodeJson`). */
export function encodeJson(value: unknown, tags = { used: false }): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (typeof v === 'number') {
      if (Number.isFinite(v) && !Object.is(v, -0)) return v;
      tags.used = true;
      return { $n: Object.is(v, -0) ? '-0' : String(v) };
    }
    if (v instanceof Float64Array || v instanceof Int32Array || v instanceof Map) {
      tags.used = true;
      if (v instanceof Float64Array) return { $f64: Array.from(v) };
      if (v instanceof Int32Array) return { $i32: Array.from(v) };
      return { $map: [...v] };
    }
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

/** `encodeJson`'s text read back, by `JSON.parse` where it tagged nothing (`tagged`). */
export const readEncoded = <T>(text: string, tagged: boolean): T =>
  tagged ? decodeJson<T>(text) : (JSON.parse(text) as T);

export const readCellIndex = (text: string) => {
  const index = decodeJson<CellArchiveIndex>(text);
  if (index.format !== CELL_ARCHIVE_FORMAT) throw new Error(`Cell index format ${index.format}`);
  return index;
};

/** A place's cell index, from the city (`city.json`, hash `cityHash`) and its compile (`whole`,
 * by `compile` with `options`, its walk graph deferred or not). The cells are phase 0's
 * (`partitionCells`, `targetLaneKm`), each with the fewest rings of halo that give its own as the
 * whole compile does (`fitHalos`); the index is refused unless the cells joined deep-equal the
 * whole compile. `lap` is called as each step ends. */
export function buildCellArchive(
  city: City,
  whole: CompiledCity,
  cityHash: string,
  options: CompileOptions = {},
  targetLaneKm = 25,
  lap: (step: 'partition' | 'halos' | 'cells' | 'check') => void = () => {},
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
  const boxes = Array.from({ length: plan.count }, (): [number, number, number, number] => [
    Infinity,
    Infinity,
    -Infinity,
    -Infinity,
  ]);
  for (const node of whole.nodes) {
    const box = boxes[plan.cell[node.idx]!]!;
    box[0] = Math.min(box[0], node.pos.x);
    box[1] = Math.min(box[1], node.pos.y);
    box[2] = Math.max(box[2], node.pos.x);
    box[3] = Math.max(box[3], node.pos.y);
  }
  const index: CellArchiveIndex = {
    format: CELL_ARCHIVE_FORMAT,
    city: cityHash,
    plan,
    boxes,
    ...(roads && { roads }),
  };
  return { index: encodeJson(index), plan };
}

/** The cells of `index` nearest `centre` first (by their boxes' middles). */
export function cellOrder(index: CellArchiveIndex, centre: { x: number; y: number }) {
  return index.boxes
    .map(([x0, y0, x1, y1], cell) => ({
      cell,
      d: Math.hypot((x0 + x1) / 2 - centre.x, (y0 + y1) / 2 - centre.y),
    }))
    .sort((a, b) => a.d - b.d || a.cell - b.cell)
    .map(({ cell }) => cell);
}

/** A cell compiled in a worker for the page (`ui/cell-worker.ts`): its network, and its nodes'
 * `nodeExtras`, which a structured clone does not carry. */
export interface CompiledCell {
  network: CellNetwork;
  extras: NodeExtras[];
}

export function compiledCell(context: CellContext, cell: number): CompiledCell {
  const network = compileCell(context, cell);
  return { network, extras: network.nodes.map(nodeExtras) };
}

/** A `CompiledCell` as a structured clone brings it, its nodes given their extras back. */
export function receiveCell({ network, extras }: CompiledCell): CellNetwork {
  network.nodes.forEach((node, i) => restoreNodeExtras(node, extras[i]!));
  return network;
}
