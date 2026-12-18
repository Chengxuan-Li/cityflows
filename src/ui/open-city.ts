import Flatbush from 'flatbush';
import { generatePopulation, scheduleTrips } from '../demand';
import { createEditor } from '../editor';
import type { CompiledCity, Diagnostic } from '../network';
import { cellOrder, encodeJson, readCellIndex, receiveCell } from '../network/cell-archive';
import {
  cellContext,
  cellShare,
  joinCells,
  type CellContext,
  type CellNetwork,
} from '../network/cell-compile';
import { finishCompile } from '../network/compile';
import type { CellWorkerReply, CellWorkerRequest } from './cell-worker';
import type { CompileOptions, CompileResult } from '../network';
import { railPlatformWarnings } from '../network/trains';
import { detailCentre } from '../network/detail';
import type { CellArchiveReader } from './bundled-projects';
import { nodeExtras, restoreNodeExtras, type NodeExtras } from '../network/junctions';
import { compileOpened } from '../project/fit-connectors';
import { openProject } from '../project/open';
import type { Project } from '../project/types';
import type { City, Person, TripRequest } from '../schema';

/** TASK-529: what the open worker opens: a bundled archive by its URL, a project file's bytes, or
 * a project already made in the page (a generated or imported city). */
export type OpenRequest = (
  | { kind: 'url'; url: string }
  | { kind: 'bytes'; bytes: Uint8Array }
  | { kind: 'project'; project: Project }
) & { airportDay?: boolean };

/** The compiled city as structured clone carries it: a Flatbush index has constructors that
 * clone cannot copy, so it travels as its buffer (as `HostWireRequest` does). TASK-537: what
 * compile keeps beside the nodes (`nodeExtras`: the junction corners and signalised crossings
 * that crossings and curbs are placed by) travels by node. */
export type WireCompiled = Omit<CompiledCity, 'laneSpatial'> & {
  laneSpatial: Pick<CompiledCity['laneSpatial'], 'data' | 'byteOffset'>;
  nodeExtras: NodeExtras[];
};

export type OpenStage = 'download' | 'roads' | 'walk' | 'trips';

/** The worker's messages, in this order: a stage starts, its result follows. */
export type OpenMessage =
  | { type: 'download'; loaded: number; total: number }
  | { type: 'stage'; stage: Exclude<OpenStage, 'download'>; detail?: string }
  | {
      type: 'compiled';
      project: Project & { population: Person[] };
      compiled: WireCompiled;
      diagnostics: Diagnostic[];
    }
  /** The pedestrian graph and the signals' walk phases, which `compile` fills in place. */
  | { type: 'walk'; walk: CompiledCity['walk']; signalWalk: [number, number[][]][] }
  /** The trips, and the population with the agendas `scheduleTrips` wrote into it. */
  | { type: 'trips'; trips: TripRequest[]; population: Person[] }
  | { type: 'error'; message: string };

/** A bundled airport runs its flight day to midnight. */
export function withAirportDay(project: Project): Project {
  const [scenario, ...others] = project.scenarios;
  if (!project.city.airport || !scenario) return project;
  const midnight = (Math.floor(scenario.startS / 86_400) + 1) * 86_400;
  return { ...project, scenarios: [{ ...scenario, endS: midnight }, ...others] };
}

const count = (n: number, unit: string) => `${n.toLocaleString('en-US')} ${unit}`;

/** Opens a project as the main thread did before TASK-529 (parse, compile with connectors fitted,
 * the editor's implicit garages, the population, the walk graph, the trips), posting each result as
 * it is ready. It runs in the open worker; `download` reads an archive's URL there. */
export async function prepareCity(
  request: OpenRequest,
  post: (message: OpenMessage) => void,
  download?: (url: string) => Promise<string>,
) {
  let opened: Project;
  if (request.kind === 'project') {
    post({ type: 'stage', stage: 'roads' });
    opened = request.project;
  } else {
    const input = request.kind === 'url' ? await download!(request.url) : request.bytes;
    post({ type: 'stage', stage: 'roads' });
    const result = await openProject(input);
    if (!result.ok) throw new Error(`${result.file} — ${result.error}`);
    opened = result.project;
  }
  if (request.airportDay) opened = withAirportDay(opened);
  post({
    type: 'stage',
    stage: 'roads',
    detail: count(Object.keys(opened.city.roads).length, 'roads'),
  });
  let compileWalk = () => {};
  const { city, validation } = compileOpened(opened.city, (finish) => (compileWalk = finish));
  if (!validation.ok)
    throw new Error(validation.diagnostics.map(({ message }) => message).join('\n'));
  const editor = createEditor(city, validation);
  const scenario = opened.scenarios[0]!;
  const population = opened.population ?? generatePopulation(editor.city, scenario.demand);
  const { compiled } = editor;
  const { data, byteOffset } = compiled.laneSpatial;
  post({
    type: 'compiled',
    project: { ...opened, city: editor.city, population },
    compiled: {
      ...compiled,
      laneSpatial: { data, byteOffset },
      nodeExtras: compiled.nodes.map(nodeExtras),
    },
    diagnostics: validation.diagnostics,
  });
  post({ type: 'stage', stage: 'walk', detail: count(compiled.roads.length, 'streets') });
  compileWalk();
  post({
    type: 'walk',
    walk: compiled.walk,
    signalWalk: compiled.nodes.flatMap((node) =>
      node.signal ? [[node.idx, node.signal.phases.map((phase) => phase.walk)]] : [],
    ),
  });
  post({ type: 'stage', stage: 'trips', detail: count(population.length, 'people') });
  const trips = scheduleTrips(editor.city, population, scenario, compiled);
  post({ type: 'trips', trips, population });
}

/** The compiled city of a `compiled` message, with its lane index rebuilt. */
export function receiveCompiled({ nodeExtras, ...wire }: WireCompiled): CompiledCity {
  const { data, byteOffset } = wire.laneSpatial;
  wire.nodes.forEach((node, i) => restoreNodeExtras(node, nodeExtras[i]!));
  return { ...wire, laneSpatial: Flatbush.from(data, byteOffset) };
}

/** Fills the walk graph in place, as `compile`'s deferred step does: views made of the compiled
 * city before (`paintedCity`) share it. */
export function receiveWalk(
  compiled: CompiledCity,
  { walk, signalWalk }: Extract<OpenMessage, { type: 'walk' }>,
) {
  Object.assign(compiled.walk, walk);
  for (const [node, phases] of signalWalk)
    compiled.nodes[node]!.signal!.phases.forEach((phase, p) => (phase.walk = phases[p]!));
}

/** The open worker's messages up to the trips; it is terminated when they stop being read. */
export async function* openInWorker(
  request: OpenRequest,
  transfer: Transferable[] = [],
): AsyncGenerator<Exclude<OpenMessage, { type: 'error' }>> {
  const worker = new Worker(new URL('./open-worker.ts', import.meta.url), { type: 'module' });
  const queue: OpenMessage[] = [];
  let wake = () => {};
  worker.addEventListener('message', ({ data }: MessageEvent<OpenMessage>) => {
    queue.push(data);
    wake();
  });
  worker.addEventListener('error', (event) => {
    queue.push({ type: 'error', message: event.message || 'The city could not be opened' });
    wake();
  });
  worker.postMessage(request, transfer);
  try {
    for (;;) {
      if (!queue.length) await new Promise<void>((resolve) => (wake = resolve));
      const message = queue.shift()!;
      if (message.type === 'error') throw new Error(message.message);
      yield message;
      if (message.type === 'trips') return;
    }
  } finally {
    worker.terminate();
  }
}

/** Traffic cells, phase 4: at most this many workers compile a place's cells. */
const MAX_CELL_WORKERS = 12;

/** Traffic cells, phase 4: the cells of `index`'s plan compiled in workers (`cell-worker.ts`), as
 * many as the computer has cores but one (the page's), up to `MAX_CELL_WORKERS`. Each takes a run
 * of cells by number (the partition's numbers run through the city, so a run is a compact area)
 * with about as many nodes as the others, and only the part of the city they read (`cellShare`):
 * the whole city in every worker passed the tab's heap. Each run in the order of `order`. */
async function compileInCellWorkers(
  context: CellContext,
  order: readonly number[],
  progress: (done: number, total: number) => void,
): Promise<CellNetwork[]> {
  const { plan, options } = context;
  const count = Math.max(
    1,
    Math.min(plan.count, MAX_CELL_WORKERS, (navigator.hardwareConcurrency || 4) - 1),
  );
  const rank = new Int32Array(plan.count);
  order.forEach((cell, i) => (rank[cell] = i));
  const runs: number[][] = Array.from({ length: count }, () => []);
  const total = plan.cell.length;
  let nodes = 0;
  for (let cell = 0; cell < plan.count; cell++) {
    runs[Math.min(count - 1, Math.floor((nodes / total) * count))]!.push(cell);
    nodes += context.cellNodes[cell]!.length;
  }
  const cells = new Array<CellNetwork>(plan.count);
  const workers: Worker[] = [];
  let done = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      for (const run of runs) {
        if (!run.length) continue;
        run.sort((a, b) => rank[a]! - rank[b]!);
        const worker = new Worker(new URL('./cell-worker.ts', import.meta.url), {
          type: 'module',
        });
        workers.push(worker);
        worker.addEventListener('message', ({ data }: MessageEvent<CellWorkerReply>) => {
          if (data.type === 'error') return reject(new Error(data.message));
          const network = receiveCell(data);
          cells[network.cell] = network;
          progress(++done, plan.count);
          if (done === plan.count) resolve();
        });
        worker.addEventListener('error', (event) =>
          reject(new Error(event.message || 'The roads could not be compiled')),
        );
        const share = cellShare(context, run);
        const tags = { used: false };
        const city = encodeJson(share.city, tags);
        worker.postMessage({
          city,
          tagged: tags.used,
          at: share.at,
          plan,
          options,
          cells: run,
        } satisfies CellWorkerRequest);
      }
    });
  } finally {
    for (const worker of workers) worker.terminate();
  }
  return cells;
}

/** Traffic cells, phase 4: a place's city compiled a cell at a time by its cell plan
 * (`network/cell-archive.ts`), in workers, those nearest the walk detail's middle (where the view
 * opens) first, then joined on the page; its walk graph deferred (`compileWalk`), as
 * `compileOpened` defers it. Undefined where the plan was made for another city than `cityHash`
 * (the archive's `city.json`). The same result as `compileOpened` for a city whose connectors need
 * no fitting (the plan's writer refuses one that does). */
export async function compileByCellPlan(
  city: City,
  reader: CellArchiveReader,
  cityHash: string | undefined,
  options: CompileOptions,
  deferWalk: (finish: () => void) => void,
  progress: (done: number, total: number) => void,
): Promise<CompileResult | undefined> {
  const index = readCellIndex(await reader.index());
  if (!cityHash || index.city !== cityHash) return undefined;
  const order = cellOrder(index, options.detail ? detailCentre(options.detail) : { x: 0, y: 0 });
  const started = performance.now();
  const context = cellContext(city, index.plan, options);
  const cells = await compileInCellWorkers(context, order, progress);
  const joined = performance.now();
  performance.measure('cityflows:load-cells', { start: started, end: joined });
  const result = finishCompile(city, joinCells(context, cells), deferWalk, options);
  performance.measure('cityflows:load-finish', { start: joined, end: performance.now() });
  if (result.ok && result.compiled.rail)
    result.diagnostics.push(...railPlatformWarnings(result.compiled.rail));
  return result;
}
