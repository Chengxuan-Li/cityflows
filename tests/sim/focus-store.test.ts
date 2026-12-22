import Flatbush from 'flatbush';
import { afterEach, expect, test, vi } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import type { HostReply, HostWireRequest } from '../../src/host/protocol';
import { addImplicitGarages } from '../../src/network/parking';
import { walkOfInput, walkReply, type WalkInput } from '../../src/network/walk-wire';
import { createEngine } from '../../src/sim/engine';
import { bundledProject } from '../../src/ui/bundled-projects';
import { limit } from '../timeouts';

// TASK-523 (Phase E): the camera's focus reaches the engine again after a load in the same worker.

const sent: HostWireRequest['type'][] = [];

/** A traffic worker with the engine in it that notes the requests it gets. The walk worker (Track 4)
 * runs its own code here. */
class Worker extends EventTarget {
  engine = createEngine();
  readonly walk: boolean;
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(url: URL | string) {
    super();
    this.walk = String(url).includes('walk-worker');
  }
  postMessage(request: HostWireRequest) {
    if (this.walk) {
      const { reply } = walkReply(walkOfInput(structuredClone(request as unknown as WalkInput)));
      const now = performance.timeOrigin + performance.now();
      const data = structuredClone({ type: 'walk', reply, times: [now, now, now] });
      queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data })));
      return;
    }
    sent.push(request.type);
    let reply: HostReply;
    try {
      reply = { id: request.id, ok: true, result: this.handle(request) };
    } catch (error) {
      reply = { id: request.id, ok: false, error: (error as Error).message };
    }
    queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: reply })));
  }
  handle(request: HostWireRequest): unknown {
    if (request.type === 'load' || request.type === 'patch') {
      const { data, byteOffset } = request.compiled.laneSpatial;
      const compiled = { ...request.compiled, laneSpatial: Flatbush.from(data, byteOffset) };
      if (request.type === 'load') return this.engine.load({ ...request, compiled });
      return { ...this.engine.patch(compiled), timeS: this.engine.timeS };
    }
    if (request.type === 'setFocus') return this.engine.setFocus(request.bounds);
    if (request.type === 'metrics') return this.engine.metrics();
    return request.type === 'signalTiming' ? {} : undefined;
  }
  terminate() {}
}

afterEach(() => vi.unstubAllGlobals());

/** A street of 8 km: a place over 6 km a side, so it has a walk detail (its garages in place, so
 * the editor keeps the compile with the detail). */
function longStreet() {
  const { city, node, street, place } = buildCity('Long', 1);
  const nodes = [0, 2000, 4000, 6000, 8000].map((x) => node(x, 0));
  const roads = nodes.slice(1).map((b, i) => street(nodes[i]!, b));
  const [out, home] = roads[0]!;
  place('Homes', 'residential', { x: 500, y: 40 }, [
    { road: out, direction: 'out', positionM: 500 },
    { road: home, direction: 'in', positionM: 1500 },
  ]);
  const [east, west] = roads[3]!;
  place('Offices', 'work', { x: 7500, y: 40 }, [
    { road: east, direction: 'in', positionM: 1500 },
    { road: west, direction: 'out', positionM: 500 },
  ]);
  addImplicitGarages(city);
  return city;
}

test(
  'the focus is sent again after a restart that loads the edited scenario',
  async () => {
    vi.stubGlobal('Worker', Worker);
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    const { useAppStore } = await import('../../src/ui/store');
    useAppStore.setState({ viewMode: '3d' }); // which draws no preview to wait for
    const opened = await bundledProject('signalApproach');
    if (!opened.ok) throw new Error(opened.error);
    const project = { ...opened.project, city: longStreet(), population: undefined };
    const { loadProject, setSimFocus, setSimParams, control } = useAppStore.getState();
    await loadProject(project);
    expect(useAppStore.getState().error).toBeNull();
    expect(useAppStore.getState().session!.compiled.detail).toBeDefined();
    const view = { minX: 3500, minY: -500, maxX: 4500, maxY: 500 };
    const focusSent = () => sent.filter((type) => type === 'setFocus').length;

    setSimFocus(view);
    expect(focusSent()).toBe(1);
    setSimFocus(view); // the same view: nothing new to send
    expect(focusSent()).toBe(1);

    // The far field on: the scenario is stale and its restart loads it, which drops the focus
    // the worker kept; the next frame sends it again.
    await setSimParams({ farField: 'meso' });
    expect(useAppStore.getState().run!.stale).toBe(true);
    await control('restart');
    expect(sent.filter((type) => type === 'load')).toHaveLength(2);
    setSimFocus(view);
    expect(focusSent()).toBe(2);
    expect(useAppStore.getState().error).toBeNull();
  },
  limit(60_000),
);

test(
  'with cells the walk detail stays where the run opened it, unless the tiers follow the camera',
  async () => {
    // Traffic cells, Track 3: the walk detail's walkers meet cars at crossings, so a detail that
    // followed the camera (street zoom, `moveDetail`) would let the camera change traffic.
    vi.stubGlobal('Worker', Worker);
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    const { useAppStore } = await import('../../src/ui/store');
    useAppStore.setState({ viewMode: '3d' });
    const opened = await bundledProject('signalApproach');
    if (!opened.ok) throw new Error(opened.error);
    const [first, ...rest] = opened.project.scenarios;
    const project = {
      ...opened.project,
      city: longStreet(),
      population: undefined,
      scenarios: [
        { ...first!, simParams: { ...first!.simParams, farField: 'cells' as const } },
        ...rest,
      ],
    };
    const { loadProject, moveDetail, setSimParams, control } = useAppStore.getState();
    await loadProject(project);
    expect(useAppStore.getState().error).toBeNull();
    const detail = useAppStore.getState().session!.compiled.detail;
    expect(detail).toBeDefined();
    const moves = () => sent.filter((type) => type === 'walkDetail' || type === 'patch').length;
    const before = moves();
    moveDetail({ x: 7500, y: 0 });
    await new Promise((done) => setTimeout(done, 1000));
    expect(moves()).toBe(before);
    expect(useAppStore.getState().session!.compiled.detail).toBe(detail);

    // With the tiers following the camera (phase 3's behaviour) the detail moves as without cells.
    await setSimParams({ cells: { followCamera: true } });
    await control('restart');
    useAppStore.getState().moveDetail({ x: 7500, y: 0 });
    await vi.waitFor(() => expect(moves()).toBeGreaterThan(before), { timeout: 10_000 });
    expect(useAppStore.getState().session!.compiled.detail).not.toEqual(detail);
  },
  limit(60_000),
);
