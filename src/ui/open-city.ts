import Flatbush from 'flatbush';
import { generatePopulation, scheduleTrips } from '../demand';
import { createEditor } from '../editor';
import type { CompiledCity, Diagnostic } from '../network';
import { assembleCompiled, CellArrays, readCell, readCellIndex } from '../network/cell-archive';
import { detailCentre } from '../network/detail';
import type { CellArchiveReader } from './bundled-projects';
import { nodeExtras, restoreNodeExtras, type NodeExtras } from '../network/junctions';
import { compileOpened } from '../project/fit-connectors';
import { openProject } from '../project/open';
import type { Project } from '../project/types';
import type { Person, TripRequest } from '../schema';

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

/** Traffic cells, phase 4: a place's compiled city read from its compiled cells
 * (`network/cell-archive.ts`) instead of compiled on the page, its walk graph still empty
 * (`compileWalkOf`). The cells download together and are read a task each, those nearest the walk
 * detail's middle (where the view opens) first. Undefined where the cells were compiled from
 * another city than `cityHash` (the archive's `city.json`). */
export async function readCompiledCells(
  reader: CellArchiveReader,
  cityHash: string | undefined,
  progress: (done: number, total: number) => void,
): Promise<{ compiled: CompiledCity; diagnostics: Diagnostic[] } | undefined> {
  const index = readCellIndex(await reader.index());
  if (!cityHash || index.city !== cityHash) return undefined;
  const arrays = new CellArrays(index);
  const middle = index.compiled.detail ? detailCentre(index.compiled.detail) : { x: 0, y: 0 };
  const away = ([x0, y0, x1, y1]: number[]) =>
    Math.hypot((x0! + x1!) / 2 - middle.x, (y0! + y1!) / 2 - middle.y);
  const order = index.boxes
    .map((box, cell) => ({ cell, d: away(box) }))
    .sort((a, b) => a.d - b.d || a.cell - b.cell)
    .map(({ cell }) => cell);
  const texts = order.map((cell) => reader.cell(cell));
  for (let i = 0; i < order.length; i++) {
    arrays.add(readCell(await texts[i]!));
    progress(i + 1, order.length);
    await new Promise((resolve) => setTimeout(resolve));
  }
  return { compiled: assembleCompiled(arrays), diagnostics: index.diagnostics };
}
