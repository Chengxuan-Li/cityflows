import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { createEditor } from '../../src/editor';
import type { CompiledCity } from '../../src/network';
import { nodeExtras } from '../../src/network/junctions';
import { crossingStripes } from '../../src/render/marking-geometry';
import { compileOpened } from '../../src/project/fit-connectors';
import { openProject } from '../../src/project/open';
import { createEngine } from '../../src/sim/engine';
import {
  prepareCity,
  receiveCompiled,
  receiveWalk,
  withAirportDay,
  type OpenMessage,
} from '../../src/ui/open-city';
import { limit } from '../timeouts';

// TASK-529: a city opened in the open worker, its messages cloned as `postMessage` clones them,
// is the city the page opened itself before: the same compiled city, trips and traffic.

/** A digest of a value, its maps, sets and typed arrays written out in order. */
function digest(value: unknown) {
  const json = JSON.stringify(value, (_key, v: unknown) => {
    if (v instanceof Map) return { map: [...v.entries()] };
    if (v instanceof Set) return { set: [...v] };
    if (ArrayBuffer.isView(v))
      return { bytes: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64') };
    if (v instanceof ArrayBuffer) return { bytes: Buffer.from(v).toString('base64') };
    return v;
  });
  return createHash('sha256').update(json).digest('hex');
}

/** The main thread's open before TASK-529 (`loadSession` at db3b7722). */
async function openOnPage(text: string) {
  const result = await openProject(text);
  if (!result.ok) throw new Error(result.error);
  const opened = withAirportDay(result.project);
  let compileWalk = () => {};
  const { city, validation } = compileOpened(opened.city, (finish) => (compileWalk = finish));
  if (!validation.ok) throw new Error('invalid');
  const editor = createEditor(city, validation);
  const scenario = opened.scenarios[0]!;
  const population = opened.population ?? generatePopulation(editor.city, scenario.demand);
  compileWalk();
  const trips = scheduleTrips(editor.city, population, scenario, editor.compiled);
  return { city: editor.city, compiled: editor.compiled, scenario, population, trips };
}

/** The open worker's messages, cloned, received as the store receives them. */
async function openInWorker(text: string) {
  const messages: OpenMessage[] = [];
  await prepareCity(
    { kind: 'url', url: 'bundled', airportDay: true },
    (message) => messages.push(structuredClone(message)),
    () => Promise.resolve(text),
  );
  let editor: ReturnType<typeof createEditor> | undefined;
  let compiled: CompiledCity | undefined;
  let trips: ReturnType<typeof scheduleTrips> = [];
  let project: Extract<OpenMessage, { type: 'compiled' }>['project'] | undefined;
  for (const message of messages)
    if (message.type === 'compiled') {
      const received = receiveCompiled(message.compiled);
      editor = createEditor(message.project.city, {
        ok: true,
        compiled: received,
        diagnostics: message.diagnostics,
      });
      compiled = editor.compiled;
      project = message.project;
    } else if (message.type === 'walk') receiveWalk(compiled!, message);
    else if (message.type === 'trips') {
      trips = message.trips;
      project = { ...project!, population: message.population };
    }
  return {
    city: editor!.city,
    compiled: compiled!,
    scenario: project!.scenarios[0]!,
    population: project!.population,
    trips,
    stages: messages.flatMap((m) => (m.type === 'stage' && !m.detail ? [m.stage] : [])),
  };
}

const run = (opened: Awaited<ReturnType<typeof openOnPage>>) => {
  const engine = createEngine();
  const { compiled, trips, scenario, population } = opened;
  engine.load({ compiled, trips, scenario, population });
  const hashes: string[] = [];
  for (let i = 0; i < 4; i++) {
    engine.step(300);
    hashes.push(String(engine.stateHash()));
  }
  return hashes;
};

it.each(['freiburg', 'london-city-airport'])(
  '%s opens in the worker as it opened on the page',
  async (id) => {
    const text = readFileSync(`fixtures/projects/${id}.cityflows.json`, 'utf8');
    const page = await openOnPage(text);
    const worker = await openInWorker(text);
    expect(worker.stages).toEqual(['roads']);
    const { laneSpatial: pageIndex, ...pageCompiled } = page.compiled;
    const { laneSpatial: workerIndex, ...workerCompiled } = worker.compiled;
    expect(digest(workerCompiled)).toBe(digest(pageCompiled));
    expect(digest(workerIndex.data)).toBe(digest(pageIndex.data));
    expect(worker.compiled.walk.links.length).toBeGreaterThan(0);
    expect(digest(worker.city)).toBe(digest(page.city));
    // TASK-537: what compile keeps beside the nodes arrives too (junction corners, signalised
    // crossings), so the page draws the crossings where the compile placed them.
    const extras = (compiled: CompiledCity) => compiled.nodes.map(nodeExtras);
    expect(extras(page.compiled).some((e) => e.corners.length)).toBe(true);
    expect(digest(extras(worker.compiled))).toBe(digest(extras(page.compiled)));
    const stripes = ({ compiled, city }: typeof page) =>
      compiled.roads.map((road) =>
        [false, true].map((atEnd) => crossingStripes(compiled, road, atEnd, city)),
      );
    expect(digest(stripes(worker))).toBe(digest(stripes(page)));
    expect(digest(worker.population)).toBe(digest(page.population));
    expect(digest(worker.trips)).toBe(digest(page.trips));
    expect(worker.scenario).toEqual(page.scenario);
    expect(run(worker)).toEqual(run(page));
  },
  limit(240_000),
);
