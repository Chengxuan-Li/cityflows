import Flatbush from 'flatbush';
import { afterEach, expect, test, vi } from 'vitest';
import { createEditor, type Editor } from '../../src/editor';
import { buildCity } from '../../src/fixtures/build-city';
import type { HostReply, HostWireRequest } from '../../src/host/protocol';
import type { Command, OperationsPlan, Pattern, Service } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { bundledProject } from '../../src/ui/bundled-projects';
import { prepareCity, type OpenMessage, type OpenRequest } from '../../src/ui/open-city';
import { limit } from '../timeouts';
import {
  commuters,
  kinds,
  legs,
  load,
  ridden,
  trip,
  until,
  type BusCity,
  type Engine,
} from './bus-riders';

// TASK-456 phase 3: the commands of the operations plan on a run whose buses carry riders.

const [east, west] = ['pt:900', 'pt:901'];
const line = 'ln:900';
const homesStop = 'sp:901';
const middleStop = 'sp:902';

type Window = [fromS: number, toS: number, headwayS: number];
const every = (...windows: Window[]): Service => ({
  kind: 'headway',
  windows: windows.map(([fromS, toS, headwayS]) => ({ fromS, toS, headwayS })),
});
const back = (windows: Window[]) =>
  every(...windows.map(([fromS, toS, headwayS]): Window => [fromS + 400, toS + 400, headwayS]));

/** A street of 3 km, homes at one end and offices at the other, with one line there and back: the
 * windows are those eastwards, and 400 s later back. */
function town(...windows: Window[]): BusCity {
  const { city, node, road, street, place } = buildCity('Line', 1);
  const nodes = [0, 1000, 2000, 3000].map((x) => node(x, 0));
  const [first, second, third] = nodes.slice(1).map((b, i) => street(nodes[i]!, b));
  for (const i of [1, 2]) street(nodes[i]!, node(i * 1000, 200));
  // Round at each end.
  for (const [end, x] of [
    [nodes[0]!, -100],
    [nodes[3]!, 3100],
  ] as const) {
    const [far, near] = [node(x, x < 0 ? -100 : 100), node(x, x < 0 ? 100 : -100)];
    road(end, far);
    road(far, near);
    road(near, end);
  }
  const both = ([out, home]: NonNullable<typeof first>, positionM: number) => [
    { road: out, direction: 'out' as const, positionM },
    { road: home, direction: 'in' as const, positionM: 1000 - positionM },
  ];
  place('Homes', 'residential', { x: 300, y: 40 }, both(first!, 300));
  place('Offices', 'work', { x: 2700, y: 40 }, both(third!, 700));
  const plan: OperationsPlan = {
    stops: {},
    lines: {},
    vehicleTypes: {
      'vt:900': {
        id: 'vt:900',
        mode: 'bus',
        lengthM: 12,
        widthM: 2.55,
        maxSpeedMps: 50 / 3.6,
        accelMps2: 1,
        brakeMps2: 1.2,
        doors: 3,
        seats: 30,
        places: 70,
        boardSPerPerson: 2,
        alightSPerPerson: 1,
      },
    },
    depots: {},
    source: 'authored',
  };
  const at: [id: string, road: { id: string }, positionM: number][] = [
    ['sp:900', first![0], 60],
    [homesStop, first![0], 320],
    [middleStop, second![0], 500],
    ['sp:903', third![0], 680],
    ['sp:904', third![0], 900],
    ['sp:905', third![1], 100],
    ['sp:906', second![1], 500],
    ['sp:907', first![1], 900],
  ];
  for (const [id, road, positionM] of at)
    plan.stops[id] = {
      id,
      name: id,
      at: { kind: 'road', roadId: road.id, lane: 0, positionM },
      bay: { kind: 'lane' },
      capacity: 2,
    };
  const pattern = (id: string, from: number, to: number, service: Service): Pattern => ({
    id,
    stops: at.slice(from, to).map(([stop]) => ({ stop, minDwellS: 10 })),
    service,
    turn: { kind: 'loop' },
    layoverS: 60,
  });
  plan.lines[line] = {
    id: line,
    name: '1',
    mode: 'bus',
    vehicleType: 'vt:900',
    patterns: [pattern(east!, 0, 5, every(...windows)), pattern(west!, 5, 8, back(windows))],
  };
  return { ...city, transit: plan, nextId: 1000 };
}
const timetable = (...windows: Window[]): Command => ({
  kind: 'batch',
  label: 'Headways',
  commands: [
    { kind: 'setService', lineId: line, patternId: east!, service: every(...windows) },
    { kind: 'setService', lineId: line, patternId: west!, service: back(windows) },
  ],
});

function start(windows: Window[], departS: number[] = []) {
  const city = town(...windows);
  const editor = createEditor(city);
  const { engine } = load(city, commuters(city, departS));
  return { editor, engine, persons: departS.map((_, i) => i) };
}
function edit(editor: Editor, engine: Engine, command: Command | 'undo') {
  if (command === 'undo') editor.undo();
  else {
    const result = editor.apply(command);
    if (!result.ok) throw new Error(result.diagnostics.map(({ message }) => message).join('; '));
  }
  return engine.patch(editor.compiled);
}
const runs = (engine: Engine) => engine.busRuns().filter(({ run }) => run.startsWith(`${east}@`));
/** The departures eastwards that are waiting, running, done or cancelled. */
const departures = (engine: Engine, state: string) =>
  runs(engine)
    .filter((run) => run.state === state)
    .map(({ run }) => Number(run.split('@')[1]))
    .sort((a, b) => a - b);
/** The buses, as an edit must leave them. */
const onRoad = (engine: Engine) => {
  const { id, x, y, heading, speed, lane, state } = engine.snapshot();
  return [...id].map((vehicle, i) => ({
    vehicle,
    at: [x[i], y[i], heading[i], speed[i], lane[i], state[i]],
    run: engine.inspect(vehicle)!.bus!.run,
  }));
};
function assertConserved(engine: Engine, persons: number[] = []) {
  const { started, completed, failed } = engine.metrics().persons ?? {
    started: 0,
    completed: 0,
    failed: 0,
  };
  const states = persons.map((person) => trip(engine, person).state);
  const count = (state: string) => states.filter((s) => s === state).length;
  expect(started).toBe(completed + failed + count('active'));
  expect([completed, failed]).toEqual([count('completed'), count('failed')]);
  const { ledger } = engine.metrics().buses!;
  expect(ledger.waiting + ledger.running + ledger.done + ledger.cancelled).toBe(ledger.runs);
  expect(ledger.served + ledger.skipped + ledger.open).toBe(ledger.calls);
  expect(ledger.boarded).toBe(ledger.alighted + ledger.aboard);
  // A departure is in the day once, whatever the edits took and gave back.
  const ids = engine.busRuns().map(({ run }) => run);
  expect(new Set(ids).size).toBe(ids.length);
}
/** Steps on, the sums checked every 50 s. */
function checkUntil(engine: Engine, persons: number[], timeS: number) {
  while (engine.timeS < timeS - 1e-6) {
    until(engine, Math.min(timeS, engine.timeS + 50));
    assertConserved(engine, persons);
  }
}

test('T456 a headway change keeps running buses and their riders', () => {
  // Every 300 s, then every 450: the buses on the road finish their runs and take the new ones.
  const { editor, engine, persons } = start(
    [[400, 4000, 300]],
    [620, 630, 640, 900, 910, 1050, 1400, 2200],
  );
  until(engine, 1130);
  expect(engine.metrics().transit!.aboard).toBeGreaterThan(0);
  expect(engine.metrics().transit!.waiting).toBeGreaterThan(0);
  const before = onRoad(engine);
  expect(before.length).toBeGreaterThan(1);
  const riders = persons.map((person) => legs(engine, person));
  const { buses } = engine.metrics().buses!;
  const running = departures(engine, 'running');
  const result = edit(editor, engine, timetable([400, 4000, 450]));
  expect(result).toMatchObject({ relocated: 0, stranded: 0 });
  expect(onRoad(engine)).toEqual(before);
  expect(persons.map((person) => legs(engine, person))).toEqual(riders);
  assertConserved(engine, persons);
  expect(departures(engine, 'running')).toEqual(running);
  checkUntil(engine, persons, 5500);
  for (const { run } of before)
    if (run) expect(engine.busRuns().find((r) => r.run === run)!.state).toBe('done');
  const done = departures(engine, 'done');
  expect(done).toEqual(expect.arrayContaining(running));
  expect(done.filter((s) => s > 1300)).toEqual([1750, 2200, 2650, 3100, 3550]);
  // No bus is at the other end for the first departure back; every other run of the plan ran.
  const lost = engine.busRuns().filter(({ reason }) => reason === 'no_vehicle');
  expect(lost.map(({ run }) => run)).toEqual([`${west}@1250`]);
  for (const { state, reason, calls } of engine.busRuns())
    if (state !== 'cancelled')
      expect(calls.every(({ departedS }) => departedS !== null)).toBe(true);
    else expect(['replanned', 'no_vehicle']).toContain(reason);
  // They leave by the new timetable.
  for (const run of runs(engine))
    if (run.state === 'done')
      expect(Math.abs(run.calls[0]!.departedS! - run.calls[0]!.plannedDepartS)).toBeLessThan(2);
  expect(engine.metrics().buses).toMatchObject({ buses, detours: {}, skipped: {}, onRoad: 0 });
  expect(engine.metrics().transit).toMatchObject({ aboard: 0, waiting: 0, setDown: 0, gaveUp: 0 });
  for (const person of persons) {
    expect(trip(engine, person).state).toBe('completed');
    expect(ridden(engine, person)).toHaveLength(1);
  }
  // Who would have taken a run that does not come takes a new one.
  expect(ridden(engine, 6)).toEqual([`${east}@1750`]);
});

test('T456 a rider who waits for a run of an edit goes on when its stop is deleted', () => {
  const { editor, engine, persons } = start([[400, 4000, 300]], [1640]);
  until(engine, 1130);
  edit(editor, engine, timetable([410, 4000, 300]));
  until(engine, 1690);
  expect(kinds(engine, 0)).toEqual(['walk', 'wait']);
  expect(departures(engine, 'waiting')).toContain(1910);
  edit(editor, engine, { kind: 'deleteStop', stopId: homesStop });
  until(engine, 1700);
  expect(kinds(engine, 0)).toEqual(['walk', 'wait', 'walk']);
  checkUntil(engine, persons, 5500);
  expect(trip(engine, 0).state).toBe('completed');
});

test('T456 a bus that has not started takes the new windows', () => {
  // Two buses at first; the others come with the closer headway of the afternoon.
  const { editor, engine } = start([
    [400, 2200, 900],
    [2200, 4000, 300],
  ]);
  until(engine, 900);
  const waiting = engine.buses().filter(({ departedS }) => departedS === null);
  expect(waiting.length).toBeGreaterThan(0);
  edit(editor, engine, timetable([400, 1300, 900], [1300, 4000, 300]));
  until(engine, 1800);
  const { id } = waiting[0]!;
  expect(engine.buses().find((bus) => bus.id === id)!.departedS).toBeLessThan(1800);
  checkUntil(engine, [], 5500);
  expect(departures(engine, 'done')).toEqual([
    400, 1300, 1600, 1900, 2200, 2500, 2800, 3100, 3400, 3700,
  ]);
  expect(departures(engine, 'cancelled')).toEqual([]);

  // A window taken away: no bus is sent for it. Brought back, the buses come out again.
  const cut = start([
    [400, 1300, 300],
    [6000, 7000, 300],
  ]);
  until(cut.engine, 2600);
  edit(cut.editor, cut.engine, timetable([400, 1300, 300]));
  expect(departures(cut.engine, 'cancelled')).toEqual([6000, 6300, 6600, 6900]);
  until(cut.engine, 6200);
  expect(cut.engine.metrics().buses!.onRoad).toBe(0);
  edit(cut.editor, cut.engine, 'undo');
  expect(departures(cut.engine, 'waiting')).toEqual([6300, 6600, 6900]);
  checkUntil(cut.engine, [], 8500);
  expect(departures(cut.engine, 'done')).toEqual([400, 700, 1000, 6300, 6600, 6900]);
});

test('T456 an edit undone gives the runs back', () => {
  const { editor, engine, persons } = start([[400, 4000, 300]], [620, 1150, 2300]);
  until(engine, 1150);
  edit(editor, engine, timetable([400, 4000, 600]));
  until(engine, 1450);
  expect(departures(engine, 'waiting')).toEqual([1600, 2200, 2800, 3400]);
  edit(editor, engine, 'undo');
  expect(departures(engine, 'waiting')).toEqual([1600, 1900, 2200, 2500, 2800, 3100, 3400, 3700]);
  checkUntil(engine, persons, 5500);
  expect(departures(engine, 'done')).toHaveLength(12);

  // A line deleted and brought back, and a disruption that is over.
  const day = start([[400, 4000, 300]]);
  until(day.engine, 1150);
  edit(day.editor, day.engine, { kind: 'deleteLine', lineId: line });
  until(day.engine, 1500);
  expect(departures(day.engine, 'waiting')).toEqual([]);
  edit(day.editor, day.engine, 'undo');
  edit(day.editor, day.engine, {
    kind: 'setDisruption',
    disruption: { kind: 'cancelTrips', line, fromS: 2600, toS: 3300 },
  });
  expect(departures(day.engine, 'waiting')).toEqual([1600, 1900, 2200, 2500, 3400, 3700]);
  until(day.engine, 1900);
  edit(day.editor, day.engine, { kind: 'setDisruption', index: 0, disruption: null });
  expect(departures(day.engine, 'waiting')).toEqual([2200, 2500, 2800, 3100, 3400, 3700]);
  checkUntil(day.engine, [], 5500);
  expect(departures(day.engine, 'cancelled')).toEqual([]);
  expect(departures(day.engine, 'done')).toHaveLength(12);
});

test('T456 a deleted stop ends its calls, and its riders go on', () => {
  const { editor, engine, persons } = start([[400, 4000, 300]], [620, 640, 900, 1150]);
  const buses = () => onRoad(engine).map(({ vehicle }) => engine.inspect(vehicle)!.bus!.nextStop);
  until(engine, 1000);
  while (!buses().includes(middleStop) && engine.timeS < 1300) engine.step();
  const before = onRoad(engine);
  edit(editor, engine, {
    kind: 'batch',
    label: 'Delete stops',
    commands: [homesStop, middleStop].map((stopId) => ({ kind: 'deleteStop', stopId })),
  });
  expect(onRoad(engine).map(({ at }) => at)).toEqual(before.map(({ at }) => at));
  expect(buses()).not.toContain(middleStop);
  const atS = engine.timeS;
  checkUntil(engine, persons, 2000);
  const after = (call: number) =>
    runs(engine).flatMap(({ calls }) => {
      const { arrivedS, skipped } = calls[call]!;
      return skipped ? [skipped] : arrivedS !== null && arrivedS > atS ? ['served'] : [];
    });
  for (const call of [1, 2]) {
    expect(after(call).length).toBeGreaterThan(1);
    expect(new Set(after(call))).toEqual(new Set(['removed']));
  }
  // Back again: later runs call there.
  edit(editor, engine, 'undo');
  checkUntil(engine, persons, 5500);
  for (const call of [1, 2]) expect(after(call)).toContain('served');
  for (const person of persons) {
    expect(trip(engine, person).state).toBe('completed');
    expect(kinds(engine, person)).toContain('ride');
  }
  expect(engine.metrics().transit).toMatchObject({ aboard: 0, waiting: 0 });
  expect(engine.metrics().buses!.cancelled).toEqual({});
});

test(
  'T456 same transit edits at the same steps, same hash (T19)',
  () => {
    const trips = [620, 640, 900, 1150, 1400, 2200, 2600];
    const days = [0, 1].map(() => start([[400, 4000, 300]], trips));
    const cancelTrips = { kind: 'cancelTrips', line, fromS: 2400, toS: 2900 } as const;
    const edits = new Map<number, Command | 'undo'>([
      [8, timetable([400, 4000, 450])],
      [11, { kind: 'deleteStop', stopId: middleStop }],
      [13, 'undo'],
      [15, timetable([400, 1750, 450], [1750, 4000, 300])],
      [18, { kind: 'setDisruption', disruption: cancelTrips }],
      [21, 'undo'],
      [24, { kind: 'deleteLine', lineId: line }],
      [27, 'undo'],
    ]);
    for (let i = 0; i < 55; i++) {
      for (const { engine, editor, persons } of days) {
        engine.step(1000);
        if (edits.has(i)) edit(editor, engine, edits.get(i)!);
        assertConserved(engine, persons);
      }
      expect(days[0]!.engine.stateHash()).toBe(days[1]!.engine.stateHash());
    }
    const [a, b] = days.map(({ engine }) => engine);
    expect(a!.busRuns()).toEqual(b!.busRuns());
    expect(a!.metrics().transit).toEqual(b!.metrics().transit);
    expect(a!.metrics().buses!.cancelled.replanned).toBeGreaterThan(0);
    for (const person of days[0]!.persons) expect(trip(a!, person).state).toBe('completed');

    // An edit that leaves the windows as they are changes no run.
    const [plain, named] = [0, 1].map(() => start([[400, 4000, 300]], trips));
    for (const { engine } of [plain!, named!]) until(engine, 1150);
    edit(named!.editor, named!.engine, { kind: 'setLine', lineId: line, name: 'One' });
    edit(named!.editor, named!.engine, timetable([400, 4000, 300]));
    for (const { engine } of [plain!, named!]) until(engine, 5500);
    expect(named!.engine.stateHash()).toBe(plain!.engine.stateHash());
    expect(named!.engine.busRuns()).toEqual(plain!.engine.busRuns());
  },
  limit(60_000),
);

afterEach(() => vi.unstubAllGlobals());

/** A traffic worker with the engine in it, its bus service on; the open worker (TASK-529) runs
 * `prepareCity` here. */
class Worker extends EventTarget {
  engine = createEngine();
  readonly opens: boolean;
  constructor(url: URL | string) {
    super();
    this.opens = String(url).includes('open-worker');
  }
  postMessage(request: HostWireRequest | OpenRequest) {
    if (this.opens) {
      const post = (message: OpenMessage) => {
        const data = structuredClone(message);
        queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data })));
      };
      prepareCity(request as OpenRequest, post).catch((error: Error) =>
        post({ type: 'error', message: error.message }),
      );
      return;
    }
    request = request as HostWireRequest;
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
      if (request.type === 'load')
        return this.engine.load({ ...request, compiled, busService: true });
      return { ...this.engine.patch(compiled), timeS: this.engine.timeS };
    }
    if (request.type === 'metrics') return this.engine.metrics();
    return request.type === 'signalTiming' ? {} : undefined;
  }
  terminate() {}
}

test('T456 more buses than loaded marks the run stale', async () => {
  // The run is as it was, and goes on.
  const more = timetable([400, 4000, 100]);
  const { editor, engine } = start([[400, 4000, 300]]);
  until(engine, 1150);
  const [hash, planned] = [engine.stateHash(), engine.busRuns()];
  expect(() => edit(editor, engine, more)).toThrow('needs more buses requires a restart');
  expect(engine.stateHash()).toBe(hash);
  expect(engine.busRuns()).toEqual(planned);
  // Nor has it one for another line.
  editor.undo();
  const { patterns } = editor.city.transit!.lines[line]!;
  const { stops, service } = patterns[0]!;
  const other = { name: '2', mode: 'bus' as const, vehicleType: 'vt:900' };
  expect(() =>
    edit(editor, engine, { kind: 'addLine', line: { ...other, patterns: [{ stops, service }] } }),
  ).toThrow('requires a restart');
  edit(editor, engine, 'undo');
  until(engine, 5500);
  expect(departures(engine, 'done')).toHaveLength(12);

  // In the app.
  vi.stubGlobal('Worker', Worker);
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  const { useAppStore } = await import('../../src/ui/store');
  useAppStore.setState({ viewMode: '3d' }); // which draws no preview to wait for
  const opened = await bundledProject('signalApproach');
  if (!opened.ok) throw new Error(opened.error);
  const scenario = { ...opened.project.scenarios[0]!, startS: 0, endS: 7200 };
  const project = { ...opened.project, scenarios: [scenario], population: undefined };
  const { loadProject, commit } = useAppStore.getState();
  await loadProject({ ...project, city: town([400, 4000, 300]) });
  expect(useAppStore.getState().error).toBeNull();
  useAppStore.setState({ viewMode: '2d' });
  await commit(timetable([400, 4000, 450]));
  const run = () => useAppStore.getState().run!;
  expect(run().stale).toBe(false);
  expect(run().patch).toBeDefined();
  await commit(more);
  expect(run().stale).toBe(true);
});

test('T480 a live edit while a bus dwells in a lane at its first stop, before it has a way', () => {
  // The first stop is in the inner lane of two, so the bus stands in the lane, not at the kerb.
  const city = town([400, 4000, 300]);
  const first = city.transit.stops['sp:900']!.at;
  if (first.kind !== 'road') throw new Error(first.kind);
  const road = city.roads[first.roadId]!;
  road.lanes = [road.lanes[0]!, { ...road.lanes[0]! }];
  const editor = createEditor(city);
  const { engine } = load(city, []);
  until(engine, 395);
  const [bus] = engine.buses().map(({ vehicle }) => engine.inspect(vehicle)!);
  expect(bus).toMatchObject({ state: 'queued_destination', bus: { run: `${east}@400` } });
  const roadId = first.roadId;
  const result = edit(editor, engine, { kind: 'setRoadAttributes', roadId, speedLimitMps: 12 });
  expect(result).toMatchObject({ relocated: 0, stranded: 0 });
  until(engine, 1500);
  const run = engine.busRuns().find((r) => r.run === `${east}@400`)!;
  expect(run.state).toBe('done');
  expect(run.calls.every(({ departedS }) => departedS !== null)).toBe(true);
});
