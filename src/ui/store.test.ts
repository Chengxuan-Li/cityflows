import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { busTown } from '../fixtures/bus-town';
import { buildCity } from '../fixtures/build-city';
import { defaultScenario } from '../fixtures/scenarios';
import type { HostReply, HostWireRequest } from '../host/protocol';
import { walkOfInput, walkReply, type WalkInput } from '../network/walk-wire';
import { generate } from '../transit/generate';
import { bundledProject } from './bundled-projects';
import { createEditCopy, type EditReply, type EditRequest } from './edit-wire';
import { prepareCity, type OpenMessage, type OpenRequest } from './open-city';

/** A traffic worker that answers the store's load sequence; `hold` keeps its replies back. The
 * open worker (TASK-529) runs `prepareCity` here, the walk worker and the edit worker (Track 4)
 * their own code; none of them is counted in `created`. */
class FakeWorker extends EventTarget {
  static created: FakeWorker[] = [];
  hold = false;
  held: HostReply[] = [];
  sent: HostWireRequest['type'][] = [];
  terminated = false;
  readonly opens: boolean;
  readonly kind: 'open' | 'walk' | 'edit' | 'engine';
  onmessage: ((event: MessageEvent) => void) | null = null;
  private edit?: ReturnType<typeof createEditCopy>;
  constructor(url: URL | string) {
    super();
    const name = String(url);
    this.kind = name.includes('open-worker')
      ? 'open'
      : name.includes('walk-worker')
        ? 'walk'
        : name.includes('edit-worker')
          ? 'edit'
          : 'engine';
    this.opens = this.kind === 'open';
    if (this.kind === 'engine') FakeWorker.created.push(this);
    if (this.kind === 'edit')
      this.edit = createEditCopy(
        (reply: EditReply) => queueMicrotask(() => this.reply(structuredClone(reply) as never)),
        () => {},
      );
  }
  postMessage(request: HostWireRequest | OpenRequest) {
    if (this.kind === 'walk') {
      const { reply } = walkReply(walkOfInput(structuredClone(request as unknown as WalkInput)));
      const now = performance.timeOrigin + performance.now();
      const data = structuredClone({ type: 'walk', reply, times: [now, now, now] });
      queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data })));
      return;
    }
    if (this.kind === 'edit') {
      const message = request as unknown as EditRequest;
      if (message.type !== 'engine') this.edit!(structuredClone(message));
      return;
    }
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
    this.sent.push(request.type);
    const result =
      request.type === 'metrics'
        ? { timeS: FakeWorker.created.indexOf(this), trips: {} }
        : request.type === 'signalTiming'
          ? {}
          : request.type === 'generateLines'
            ? generate(request.city, request.seed, { demand: request.demand })
            : request.type === 'patch'
              ? { version: request.compiled.version, timeS: 0, rerouted: 0, stranded: 0 }
              : request.type === 'patchFrom'
                ? { version: -request.key, timeS: 0, rerouted: 0, stranded: 0 }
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

it('queues a waiting clock command behind the action under way, and drops one that does not wait (TASK-523)', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  const { useAppStore } = await import('./store');
  useAppStore.setState({ viewMode: '3d' });
  const result = await bundledProject('signalApproach');
  if (!result.ok) throw new Error(result.error);
  const state = useAppStore.getState;
  await state().loadProject(result.project);
  await state().control('play');
  expect(state().run!.status).toBe('playing');
  const worker = FakeWorker.created.at(-1)!;

  // A step under way keeps the store busy until the worker answers.
  worker.hold = true;
  const step = state().control('step');
  expect(state().busy).toBe(true);
  const sent = worker.sent.length;
  // The 3D switch's heap guard: a plain pause would be dropped, so the build would run beside a
  // running clock; a waiting one lands once the step has.
  await state().control('pause');
  expect(worker.sent.slice(sent)).toEqual([]);
  const pause = state().control('pause', 1, true);
  await Promise.resolve();
  expect(worker.sent.slice(sent)).toEqual([]);
  worker.hold = false;
  worker.release();
  await step;
  await pause;
  expect(worker.sent.slice(sent)).toContain('pause');
  expect(state().run!.status).toBe('paused');
  expect(state().busy).toBe(false);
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

it('keeps the walk detail until its move has compiled, then sends and takes it at once (TASK-523)', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  const { useAppStore } = await import('./store');
  const state = () => useAppStore.getState();
  useAppStore.setState({ viewMode: '3d' });
  // A grid at the origin and a street 7 km off: the city opens with a detail between them.
  const { city, node, street } = buildCity('far grid', 1);
  const grid = Array.from({ length: 3 }, (_, y) =>
    Array.from({ length: 3 }, (_, x) => node(120 * x, 120 * y)),
  );
  for (const [y, row] of grid.entries())
    for (const [x, here] of row.entries())
      for (const there of [row[x + 1], grid[y + 1]?.[x]]) if (there) street(here, there, 1);
  street(node(7000, 0), node(7120, 0), 1);
  await state().loadProject({ city, population: [], scenarios: [defaultScenario('grid5x5')] });
  expect(state().error).toBeNull();
  const worker = FakeWorker.created.at(-1)!;
  const sent: string[] = [];
  const post = worker.postMessage.bind(worker);
  worker.postMessage = (request: HostWireRequest) => {
    sent.push(request.type);
    post(request);
  };
  const before = state().session!;
  expect(before.compiled.detail).toBeDefined();
  expect(before.loadedCompiled).toBe(before.compiled);

  // Each change of the session's walk comes with the worker's patch already sent.
  const swaps: string[] = [];
  const unsubscribe = useAppStore.subscribe((now) => {
    if (now.session && now.session.compiled !== before.compiled && !swaps.length)
      swaps.push(`${sent.at(-1)} ${now.session.loadedCompiled === now.session.compiled}`);
  });
  state().moveDetail({ x: 120, y: 120 });
  expect(state().session).toBe(before);
  expect(sent).not.toContain('walkDetail');
  await vi.waitFor(() => expect(state().session!.compiled).not.toBe(before.compiled));
  unsubscribe();
  expect(swaps).toEqual(['walkDetail true']);
  const { compiled } = state().session!;
  expect(compiled.walk).not.toBe(before.compiled.walk);
  expect(compiled.detail).not.toEqual(before.compiled.detail);
  // Only the walk (and the signals' walk phases) is new; the rest is the city as it was.
  expect(compiled.roads).toBe(before.compiled.roads);
  expect(compiled.lanes).toBe(before.compiled.lanes);
  expect(compiled.places).toBe(before.compiled.places);
});

it('makes every edit asked for while another runs, in order, and undoes the last (TASK-743)', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  const { useAppStore } = await import('./store');
  useAppStore.setState({ viewMode: '2d' });
  const result = await bundledProject('signalApproach');
  if (!result.ok) throw new Error(result.error);
  const state = useAppStore.getState;
  await state().loadProject(result.project);
  const roadId = Object.keys(result.project.city.roads)[0]!;
  const speed = () => state().session!.project.city.roads[roadId]!.speedLimitMps;
  const set = (speedLimitMps: number) =>
    state().commit({ kind: 'setRoadAttributes', roadId, speedLimitMps });
  const worker = FakeWorker.created.at(-1)!;

  // The first edit holds the store until the engine has its patch; the others wait for it.
  worker.hold = true;
  const edits = [set(5), set(6), state().undo(), set(7)];
  expect(state().busy).toBe(true);
  worker.hold = false;
  worker.release();
  await Promise.all(edits);
  expect(state().error).toBeNull();
  expect(speed()).toBe(7);
  expect(state().session!.undoStack).toHaveLength(2);
  await state().undo();
  expect(speed()).toBe(5);

  // An edit still waiting when another city opens goes with its own.
  worker.hold = true;
  const last = [set(8), set(9)];
  const opened = state().loadProject(result.project);
  worker.hold = false;
  worker.release();
  await Promise.all([...last, opened]);
  expect(state().busy).toBe(false);
});

it('makes the patch and the compile of an edit in its edit worker (Track 4)', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  // Chrome's heap, with room for the worker's copy (`editWorkerFits`).
  Object.defineProperty(performance, 'memory', {
    configurable: true,
    value: { usedJSHeapSize: 1e8, jsHeapSizeLimit: 4e9 },
  });
  onTestFinished(() => void Reflect.deleteProperty(performance, 'memory'));
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  const { useAppStore } = await import('./store');
  const { compile } = await import('../network');
  const state = () => useAppStore.getState();
  useAppStore.setState({ viewMode: '3d' });
  const { city, node, street } = buildCity('far grid', 1);
  const grid = Array.from({ length: 3 }, (_, y) =>
    Array.from({ length: 3 }, (_, x) => node(120 * x, 120 * y)),
  );
  for (const [y, row] of grid.entries())
    for (const [x, here] of row.entries())
      for (const there of [row[x + 1], grid[y + 1]?.[x]]) if (there) street(here, there, 1);
  street(node(7000, 0), node(7120, 0), 1);
  await state().loadProject({ city, population: [], scenarios: [defaultScenario('grid5x5')] });
  expect(state().error).toBeNull();
  const before = state().session!;
  expect(before.compiled.detail).toBeDefined();
  expect(before.editWorker).toBeDefined();
  await before.editWorker!.ready;
  const engine = FakeWorker.created.at(-1)!;
  useAppStore.setState({ viewMode: '2d' });
  const roadId = Object.keys(before.project.city.roads)[0]!;
  await state().commit({ kind: 'setRoadAccess', roadId, access: { all: 'no' } });
  expect(state().error).toBeNull();
  expect(state().editInWorker).toBe(false);
  const after = state().session!;
  expect(after.project.city.roads[roadId]!.access).toEqual({ all: 'no' });
  // The city the page would have compiled; the engine patched with the one the worker sent it.
  const own = compile(after.project.city, undefined, { detail: before.compiled.detail });
  expect(own.ok && own.compiled.lanes).toEqual(after.compiled.lanes);
  expect(engine.sent).toContain('patchFrom');
  expect(engine.sent).not.toContain('patch');
  expect(state().run!.cityVersion).toBeLessThan(0);
  // Undone the same way.
  await state().undo();
  expect(state().session!.project.city.roads[roadId]!.access).toEqual(
    before.project.city.roads[roadId]!.access,
  );
  expect(engine.sent.filter((type) => type === 'patchFrom')).toHaveLength(2);
});

it('edits on the page when the heap has no room for a copy (Track 4)', async () => {
  const { editWorkerFits } = await import('./edit-client');
  expect(editWorkerFits()).toBe(false); // No heap to read: on the page.
  for (const [used, fits] of [
    [3.3e9, false],
    [1.9e9, false],
    [1.5e9, true],
  ] as const) {
    Object.defineProperty(performance, 'memory', {
      configurable: true,
      value: { usedJSHeapSize: used, jsHeapSizeLimit: 3.76e9 },
    });
    expect(editWorkerFits()).toBe(fits);
  }
  Reflect.deleteProperty(performance, 'memory');
});
