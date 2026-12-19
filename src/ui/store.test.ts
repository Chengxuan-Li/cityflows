import { afterEach, expect, it, vi } from 'vitest';
import { busTown } from '../fixtures/bus-town';
import { defaultScenario } from '../fixtures/scenarios';
import type { HostReply, HostWireRequest } from '../host/protocol';
import { generate } from '../transit/generate';
import { bundledProject } from './bundled-projects';
import { prepareCity, type OpenMessage, type OpenRequest } from './open-city';

/** A traffic worker that answers the store's load sequence; `hold` keeps its replies back. The
 * open worker (TASK-529) runs `prepareCity` here; it is not counted in `created`. */
class FakeWorker extends EventTarget {
  static created: FakeWorker[] = [];
  hold = false;
  held: HostReply[] = [];
  terminated = false;
  readonly opens: boolean;
  constructor(url: URL | string) {
    super();
    this.opens = String(url).includes('open-worker');
    if (!this.opens) FakeWorker.created.push(this);
  }
  postMessage(request: HostWireRequest | OpenRequest) {
    if (this.opens) {
      const post = (message: OpenMessage) => {
        const data = structuredClone(message);
        queueMicrotask(() => this.reply(data as never));
      };
      prepareCity(request as OpenRequest, post).catch((error: Error) =>
        post({ type: 'error', message: error.message }),
      );
      return;
    }
    request = request as HostWireRequest;
    const result =
      request.type === 'metrics'
        ? { timeS: FakeWorker.created.indexOf(this), trips: {} }
        : request.type === 'signalTiming'
          ? {}
          : request.type === 'generateLines'
            ? generate(request.city, request.seed, { demand: request.demand })
            : request.type === 'patch'
              ? { version: request.compiled.version, timeS: 0, rerouted: 0, stranded: 0 }
              : undefined;
    const reply: HostReply = { id: request.id, ok: true, result };
    if (this.hold) this.held.push(reply);
    else queueMicrotask(() => this.reply(reply));
  }
  reply(data: HostReply) {
    if (this.terminated && this.opens) return;
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
  release() {
    for (const reply of this.held.splice(0)) this.reply(reply);
  }
  terminate() {
    this.terminated = true;
  }
}

afterEach(() => vi.unstubAllGlobals());

it('answers a query sent to the replaced engine while another project opens (TASK-200)', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  // The store reads the window width once, on creation.
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  const { useAppStore } = await import('./store');
  // The 3D view draws no preview, so the open does not wait for the map.
  useAppStore.setState({ viewMode: '3d' });
  const result = await bundledProject('signalApproach');
  if (!result.ok) throw new Error(result.error);
  const { loadProject } = useAppStore.getState();
  await loadProject(result.project);
  const [first] = FakeWorker.created;
  const firstEngine = useAppStore.getState().session!.engine;

  // `window.cityflows.metrics()` and the panels read `session.engine` while the open runs.
  first!.hold = true;
  const query = firstEngine.metrics();
  await loadProject(result.project);
  expect(useAppStore.getState().error).toBeNull();
  expect(useAppStore.getState().session!.engine).not.toBe(firstEngine);
  expect(first!.terminated).toBe(false);
  await expect(firstEngine.hash()).rejects.toThrow('Traffic worker retired');

  first!.release();
  await expect(query).resolves.toMatchObject({ timeS: 0 });
  expect(first!.terminated).toBe(true);
  expect(FakeWorker.created[1]!.terminated).toBe(false);
});

it('marks the run stale when bus lines are generated, and when they are taken back (TASK-453)', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  const { useAppStore } = await import('./store');
  const state = () => useAppStore.getState();
  useAppStore.setState({ viewMode: '3d' });
  const scenarios = [defaultScenario('grid5x5')];
  await state().loadProject({ city: busTown(), population: [], scenarios });
  expect(state().error).toBeNull();
  useAppStore.setState({ viewMode: '2d' });
  const lines = () => Object.keys(state().session!.project.city.transit!.lines);
  const untouched = () => {
    const { nodes, roads, places, parking, transit } = state().session!.project.city;
    return JSON.stringify([nodes, roads, places, parking, transit!.stops]);
  };
  const before = untouched();
  const workers = FakeWorker.created.length;
  useAppStore.setState({ run: { ...state().run!, status: 'playing' } });

  await state().generateLines(1);
  expect(state().error).toBeNull();
  expect(lines().length).toBeGreaterThan(1);
  expect(untouched()).toBe(before);
  expect(state().run).toMatchObject({ stale: true, status: 'paused' });
  expect(state().session!.loadedCompiled.transit!.lines).toEqual([]);
  expect(state().lineReport).toMatchObject({ seed: 1, reason: null });
  expect(state().layers.busLines).toBe(true);
  // A worker of its own computed them and is gone; the engine runs on.
  expect(FakeWorker.created.slice(workers).map(({ terminated }) => terminated)).toEqual([true]);

  await state().control('restart');
  expect(state().run!.stale).toBe(false);
  const { undoStack } = state().session!;
  await state().generateLines(1);
  expect(state().run!.stale).toBe(false);
  expect(state().session!.undoStack).toBe(undoStack);

  await state().undo();
  expect(lines()).toEqual([]);
  expect(state().run!.stale).toBe(true);
  await state().control('restart');
  await state().redo();
  expect(lines().length).toBeGreaterThan(1);
  expect(state().run!.stale).toBe(true);

  // Another edit of a served city is applied live.
  await state().control('restart');
  const [stop] = Object.keys(state().session!.project.city.transit!.stops);
  await state().commit({ kind: 'setStop', stopId: stop!, name: 'Elsewhere' });
  expect(state().rejectedEdit).toEqual([]);
  expect(state().session!.undoStack).toHaveLength(2);
  expect(state().run!.stale).toBe(false);
});

it('says why a city without stops has no bus lines (TASK-453)', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  const { useAppStore } = await import('./store');
  const state = () => useAppStore.getState();
  useAppStore.setState({ viewMode: '3d' });
  const result = await bundledProject('signalApproach');
  if (!result.ok) throw new Error(result.error);
  await state().loadProject(result.project);
  useAppStore.setState({ viewMode: '2d' });
  const { city } = state().session!.project;
  await state().generateLines(1);
  expect(state().lineReport).toMatchObject({ reason: 'no_usable_stops', hubs: [], dropped: [] });
  expect(state().session!.project.city).toBe(city);
  expect(state().run!.stale).toBe(false);
});

it('replaces a project in place: no loading screen, no preview, the old engine ends (TASK-548)', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  const { useAppStore } = await import('./store');
  useAppStore.setState({ viewMode: '3d' });
  const result = await bundledProject('signalApproach');
  if (!result.ok) throw new Error(result.error);
  await useAppStore.getState().loadProject(result.project);
  // No map here to draw it: the first open ends as it does once the 3D view draws.
  useAppStore.getState().dismissOpening();
  const before = useAppStore.getState().session!;
  const created = FakeWorker.created.length;
  const seen: unknown[] = [];
  const stop = useAppStore.subscribe((state) => {
    if (state.opening || state.preview) seen.push(state.opening ?? state.preview);
  });
  await useAppStore.getState().replaceProject(result.project);
  stop();
  const after = useAppStore.getState().session!;
  expect(seen).toEqual([]);
  expect(after).not.toBe(before);
  expect(after.keepView).toBe(true);
  expect(FakeWorker.created).toHaveLength(created + 1);
  expect(FakeWorker.created.at(-2)!.terminated).toBe(true);
  expect(FakeWorker.created.at(-1)!.terminated).toBe(false);
});
