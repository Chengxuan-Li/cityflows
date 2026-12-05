import { expect, test } from 'vitest';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { createEditor } from '../../src/editor';
import { buildCity } from '../../src/fixtures/build-city';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { transitTown } from '../../src/fixtures/transit-plan';
import type { CompiledCity } from '../../src/network';
import type { City, OperationsPlan } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { OFF_LANE } from '../../src/sim/vehicle';
import { limit } from '../timeouts';
import { finished, withBusPlan, type BusRun, onLanes } from './bus-fixtures';
import { scenario, setup } from './fixtures';

// TASK-452: live edits of a city whose buses run (as T19 for cars).
type PlanCity = City & { transit: OperationsPlan };
type Engine = ReturnType<typeof createEngine>;

/** The fixture town's two bus lines from 6:54, with the grid's cars. */
function town(share = 0.1) {
  const { city } = transitTown();
  for (const [id, line] of Object.entries(city.transit.lines))
    if (line.mode !== 'bus') delete city.transit.lines[id];
  const settings = {
    ...defaultScenario('grid5x5', 1),
    startS: 6.9 * 3600,
    endS: 9 * 3600,
  };
  settings.demand.personsPerResident = share;
  settings.demand.modeChoice = { enabled: false }; // so the car trips are those loaded
  const start = (compiled: CompiledCity) => {
    const population = generatePopulation(city, settings.demand);
    const trips = scheduleTrips(city, population, settings, compiled);
    const engine = onLanes(createEngine(), compiled);
    engine.load({ compiled, trips, population, scenario: settings, busService: true });
    return { engine, total: Object.values(engine.metrics().trips).reduce((a, b) => a + b) };
  };
  return { city, start };
}
const edited = (city: PlanCity, change: (city: PlanCity) => void) => {
  const next = structuredClone(city);
  change(next);
  next.version = city.version + 1;
  return setup(next);
};
const roadAt = (compiled: CompiledCity, engine: Engine, id: number) => {
  const { lane } = engine.inspect(id)!;
  return lane >= 0 ? compiled.roads[compiled.lanes[lane]!.road]!.id : null;
};
function assertConserved(engine: Engine, compiled: CompiledCity, total: number) {
  const { trips, buses } = engine.metrics();
  expect(Object.values(trips).reduce((a, b) => a + b)).toBe(total);
  const snapshot = engine.snapshot();
  for (const field of snapshot.lane)
    if (field !== OFF_LANE)
      expect(field >= 0 ? compiled.lanes[field] : compiled.movements[-field - 1]).toBeDefined();
  const { runs, waiting, running, done, cancelled, calls, served, skipped, open } = buses!.ledger;
  expect(waiting + running + done + cancelled).toBe(runs);
  expect(served + skipped + open).toBe(calls);
}
const pose = (engine: Engine, id: number) => {
  const snapshot = engine.snapshot();
  const i = snapshot.id.indexOf(id);
  return [snapshot.x[i], snapshot.y[i], snapshot.heading[i], snapshot.speed[i]];
};

/** A street of 1,200 m with three stops. */
function street() {
  const { city, node, road } = buildCity('Edits', 1);
  const [a, b, c] = [node(0, 0), node(600, 0), node(1200, 0)];
  const main = road(a, b);
  const onward = road(b, c);
  const run = (departS: number): BusRun => ({
    id: `${departS}`,
    departS,
    start: { laneId: `${main.id}#0`, positionM: 60 },
    stops: [
      { laneId: `${main.id}#0`, positionM: 300, dwellS: 20, bay: 'lane' },
      { laneId: `${onward.id}#0`, positionM: 100, dwellS: 20, bay: 'lane' },
    ],
    exit: { laneId: `${onward.id}#0`, positionM: 400 },
  });
  return withBusPlan(city, [run(120)]);
}
function drive(city: City, untilS: number) {
  const compiled = setup(city);
  const engine = onLanes(createEngine(), compiled);
  engine.load({ compiled, trips: [], scenario: scenario(), busService: true });
  while (engine.timeS < untilS) engine.step();
  return engine;
}
const skips = (engine: Engine) =>
  engine.busRuns().map(({ calls }) => calls.map(({ skipped }) => skipped));

test('T452 deleting the next stop skips it', () => {
  // Out of the plan and its pattern, with the bus braking for it.
  const city = street();
  const engine = drive(city, 137);
  const before = pose(engine, 1);
  expect(engine.inspect(1)!.bus!.nextStop).toBe('sp:101');
  const next = edited(city, ({ transit }) => {
    delete transit.stops['sp:101'];
    const [pattern] = Object.values(transit.lines)[0]!.patterns;
    pattern!.stops = pattern!.stops.filter(({ stop }) => stop !== 'sp:101');
  });
  expect(engine.patch(next)).toMatchObject({ relocated: 0, stranded: 0 });
  expect(pose(engine, 1)).toEqual(before);
  expect(engine.inspect(1)!.bus!.nextStop).toBe('sp:102');
  while (finished(engine) < 1 && engine.timeS < 600) engine.step();
  expect(skips(engine)).toEqual([[null, 'removed', null, null]]);
  expect(engine.busRuns()[0]!.state).toBe('done');
  expect(engine.metrics().buses).toMatchObject({ skipped: { removed: 1 }, detours: {} });

  // With only the stop gone its line is off; the bus still runs its day.
  const dangling = drive(city, 137);
  const off = edited(city, ({ transit }) => delete transit.stops['sp:101']);
  expect(off.transit!.linesOff).toBe(1);
  dangling.patch(off);
  while (finished(dangling) < 1 && dangling.timeS < 600) dangling.step();
  expect(skips(dangling)).toEqual([[null, 'removed', null, null]]);

  // Moved instead: the bus stops where it is now.
  const moved = drive(city, 130);
  moved.patch(
    edited(city, ({ transit }) => {
      const at = transit.stops['sp:101']!.at;
      if (at.kind === 'road') at.positionM = 420;
    }),
  );
  let standsM = 0;
  while (finished(moved) < 1 && moved.timeS < 600) {
    moved.step();
    const bus = moved.inspect(1)!;
    if (bus.state === 'queued_destination' && bus.bus!.nextStop === 'sp:101')
      standsM = bus.positionM;
  }
  expect(standsM).toBe(420);
  expect(skips(moved)).toEqual([[null, null, null, null]]);
});

test(
  'T452 deleting the road of the next stop skips it, and the bus finds a way round',
  () => {
    const { city, start } = town();
    const editor = createEditor(city);
    const { engine, total } = start(editor.compiled);
    // Line 1's bus on its way to the middle stop.
    const bus = () => {
      const snapshot = engine.snapshot();
      return [...snapshot.id].find((id) => engine.inspect(id)!.bus?.nextStop === 'Middle Street');
    };
    while (bus() === undefined && engine.timeS < 7.5 * 3600) engine.step();
    const id = bus()!;
    engine.step(30);
    const run = engine.inspect(id)!.bus!.run!;
    const middle = Object.values(city.transit.stops).find(({ name }) => name === 'Middle Street')!;
    const roadId = middle.at.kind === 'road' ? middle.at.roadId : '';
    expect(roadAt(editor.compiled, engine, id)).not.toBe(roadId);
    const before = pose(engine, id);
    const result = editor.apply({ kind: 'deleteRoad', roadId });
    expect(result.ok).toBe(true);
    expect(engine.patch(editor.compiled).stranded).toBe(engine.metrics().failedByReason.stranded);
    expect(pose(engine, id)).toEqual(before);
    expect(engine.inspect(id)!.bus).toMatchObject({ run, nextStop: 'East Street' });
    while (engine.timeS < 7.6 * 3600) {
      engine.step();
      if (Math.round(engine.timeS * 10) % 300 === 0)
        assertConserved(engine, editor.compiled, total);
    }
    const record = engine.busRuns().find((r) => r.run === run)!;
    expect(record.state).toBe('done');
    expect(record.calls.map(({ skipped }) => skipped)).toEqual([null, 'removed', null]);
    expect(engine.metrics().buses!.detours.closed_road).toBeGreaterThan(0);
    expect(engine.metrics().buses!.cancelled.stranded ?? 0).toBe(0);
  },
  limit(60_000),
);

test(
  'T452 same edits at the same steps, same hash',
  () => {
    const { city, start } = town();
    const compiled = setup(city);
    const engines = [0, 1].map(() => start(compiled).engine);
    // An unrelated street goes, so that every index behind it moves; then a stop; then it is back.
    const spare = Object.values(city.roads).find(
      (road) =>
        road.id !== 'r:1' &&
        Object.values(city.transit.stops).every(
          ({ at }) => at.kind !== 'road' || at.roadId !== road.id,
        ) &&
        !Object.values(city.transit.lines).some(({ patterns }) =>
          patterns.some(({ path }) => path?.kind === 'roads' && path.roads.includes(road.id)),
        ) &&
        Object.values(city.places).every(({ connectors }) =>
          connectors.every(({ roadId }) => roadId !== road.id),
        ),
    )!;
    const edits = [
      edited(city, (next) => delete next.roads[spare.id]),
      edited(city, (next) => {
        const line = Object.values(next.transit.lines)[0]!;
        line.patterns[0]!.stops.splice(1, 1);
      }),
      compiled,
    ];
    for (let i = 0; i < 300; i++) {
      for (const engine of engines) {
        engine.step(50);
        if (i % 80 === 39 && i < 240) engine.patch(edits[(i - 39) / 80]!);
      }
      expect(engines[0]!.stateHash()).toBe(engines[1]!.stateHash());
    }
    const { ledger, skipped } = engines[0]!.metrics().buses!;
    expect(ledger.served).toBeGreaterThan(10);
    expect(skipped.removed).toBeGreaterThan(0);
    // Every bus on the road is in a run, or on its way from or to one.
    for (const run of engines[0]!.busRuns())
      if (run.state === 'cancelled') expect(run.reason).toBe('before_start');
  },
  limit(60_000),
);

test(
  'T452 cars beside keep theirs, and an edit elsewhere changes no bus',
  () => {
    const { city, start } = town(0.2);
    const compiled = setup(city);
    const [a, b] = [start(compiled), start(compiled)];
    const same = edited(city, () => {});
    for (let i = 0; i < 14; i++) {
      for (const { engine } of [a, b]) engine.step(937);
      const before = a.engine.snapshot();
      expect(a.engine.patch(same)).toMatchObject({ relocated: 0, stranded: 0, rerouted: 0 });
      const after = a.engine.snapshot();
      for (const key of ['id', 'x', 'y', 'heading', 'speed', 'lane', 'state', 'lateralM'] as const)
        expect([...after[key]]).toEqual([...before[key]]);
      expect(a.engine.stateHash()).toBe(b.engine.stateHash());
      assertConserved(a.engine, same, a.total);
    }
    expect(a.engine.buses()).toEqual(b.engine.buses());
    expect(a.engine.metrics().buses!.ledger.served).toBeGreaterThan(5);

    // With every index moved, cars and buses stand where they stood: driving, at a stop, in a bay.
    const shifted = edited(city, (next) => {
      next.nodes['n:0'] = {
        ...structuredClone(next.nodes['n:1']!),
        id: 'n:0',
        pos: { x: -500, y: 0 },
      };
      next.nodes['n:00'] = {
        ...structuredClone(next.nodes['n:0']),
        id: 'n:00',
        pos: { x: -300, y: 0 },
      };
      next.roads['r:0'] = {
        ...structuredClone(Object.values(next.roads)[0]!),
        id: 'r:0',
        from: 'n:0',
        to: 'n:00',
        centerline: [
          { x: -500, y: 0 },
          { x: -300, y: 0 },
        ],
        streetGroupId: null,
      };
    });
    const stop = (compiledCity: CompiledCity, id: string) =>
      compiledCity.transit!.stops[compiledCity.transit!.index.stop.get(id)!]!.lane;
    const someStop = Object.keys(city.transit.stops).find((id) => stop(compiled, id) > 0)!;
    expect(stop(shifted, someStop)).not.toBe(stop(compiled, someStop));
    const { engine } = start(compiled);
    const kinds = new Set<string>();
    let city2 = shifted;
    while (engine.timeS < 7.3 * 3600) {
      engine.step(130);
      const ids = [...engine.snapshot().id];
      const before = ids.map((id) => pose(engine, id));
      for (const id of ids) {
        const detail = engine.inspect(id)!;
        if (detail.bus) kinds.add(detail.state);
      }
      engine.patch(city2);
      city2 = city2 === shifted ? compiled : shifted;
      expect(ids.map((id) => pose(engine, id))).toEqual(before);
    }
    expect([...kinds].sort()).toEqual(['driving', 'in_lot', 'queued_destination']);
    const { ledger, detours, skipped } = engine.metrics().buses!;
    expect(ledger.served).toBeGreaterThan(8);
    expect({ detours, skipped }).toEqual({ detours: {}, skipped: {} });
  },
  limit(60_000),
);

test('T452 a plan that needs more buses asks for a restart and changes nothing', () => {
  const city = street();
  const engine = drive(city, 140);
  const hash = engine.stateHash();
  const more = edited(city, ({ transit }) => {
    Object.values(transit.lines)[0]!.patterns[0]!.service = { kind: 'trips', departS: [120, 400] };
  });
  expect(() => engine.patch(more)).toThrow('requires a restart');
  const longer = edited(city, ({ transit }) => {
    transit.stops['sp:900'] = { ...structuredClone(transit.stops['sp:102']!), id: 'sp:900' };
    const at = transit.stops['sp:900'].at;
    if (at.kind === 'road') at.positionM = 250;
    Object.values(transit.lines)[0]!.patterns[0]!.stops.splice(3, 0, { stop: 'sp:900' });
  });
  expect(() => engine.patch(longer)).toThrow('requires a restart');
  expect(engine.stateHash()).toBe(hash);
  while (finished(engine) < 1 && engine.timeS < 600) engine.step();
  expect(engine.busRuns()[0]!.state).toBe('done');
});

test('T452 departures cancelled, a line deleted and a road gone under a bus are named', () => {
  const city = street();
  const line = Object.keys(city.transit.lines)[0]!;
  const cancelled = drive(city, 105);
  cancelled.patch(
    edited(city, ({ transit }) => {
      transit.disruptions = [{ kind: 'cancelTrips', line, fromS: 0, toS: 1000 }];
    }),
  );
  while (cancelled.timeS < 200) cancelled.step();
  expect(cancelled.snapshot().count).toBe(0);
  expect(cancelled.busRuns()[0]).toMatchObject({ state: 'cancelled', reason: 'cancelled' });

  const gone = drive(city, 105);
  gone.patch(edited(city, ({ transit }) => delete transit.lines[line]));
  while (gone.timeS < 200) gone.step();
  expect(gone.busRuns()[0]).toMatchObject({ state: 'cancelled', reason: 'line_removed' });

  // On its way a bus finishes its run even so.
  const late = drive(city, 140);
  late.patch(edited(city, ({ transit }) => delete transit.lines[line]));
  while (finished(late) < 1 && late.timeS < 600) late.step();
  expect(late.busRuns()[0]!.state).toBe('done');

  for (const atS of [140, 155]) {
    // Driving, and standing at the first stop.
    const engine = drive(city, atS);
    const [main] = Object.values(city.roads);
    expect(engine.snapshot().count).toBe(1);
    engine.patch(edited(city, (next) => delete next.roads[main!.id]));
    engine.step();
    expect(engine.snapshot().count).toBe(0);
    expect(engine.busRuns()[0]).toMatchObject({ state: 'cancelled', reason: 'stranded' });
    expect(engine.metrics()).toMatchObject({ trips: { failed: 0 }, buses: { onRoad: 0 } });
  }
});

test('T452 an unreachable stop is skipped, and the bus goes on to the one after', () => {
  // The second stop is on a side street; the street out of it, then the one into it, goes.
  const { city, node, road } = buildCity('Side', 1);
  const [a, b, c] = [node(0, 0), node(600, 0), node(1200, 0)];
  const side = node(600, 300);
  const main = road(a, b);
  const into = road(b, side);
  const outOf = road(side, c);
  road(b, c);
  const last = road(c, node(1600, 0));
  const plan = withBusPlan(city, [
    {
      id: 'side',
      departS: 120,
      start: { laneId: `${main.id}#0`, positionM: 60 },
      stops: [{ laneId: `${outOf.id}#0`, positionM: 100, dwellS: 20, bay: 'lane' }],
      exit: { laneId: `${last.id}#0`, positionM: 200 },
    },
  ]);
  const engine = drive(plan, 135);
  engine.patch(
    edited(plan, (next) => {
      delete next.roads[into.id];
    }),
  );
  expect(engine.inspect(1)!.bus!.nextStop).toBe('sp:102');
  while (finished(engine) < 1 && engine.timeS < 600) engine.step();
  expect(skips(engine)).toEqual([[null, 'unreachable', null]]);
  expect(engine.buses()[0]!.calls.at(-1)!.detour).toBe('closed_road');
});

test('T452 a bus without a way round leaves the road, and its later runs come when they are due', () => {
  // A ring of four streets, three runs of one block; the third street goes during the first run.
  const { city, node, road } = buildCity('Ring', 1);
  const [a, b, c, d] = [node(0, 0), node(400, 0), node(400, 400), node(0, 400)];
  const [first, second, third] = [road(a, b), road(b, c), road(c, d)];
  road(d, a);
  const plan = withBusPlan(city, [
    {
      id: 'ring',
      departS: 200,
      start: { laneId: `${first.id}#0`, positionM: 60 },
      stops: [{ laneId: `${second.id}#0`, positionM: 60, dwellS: 20, bay: 'lane' }],
      exit: { laneId: `${second.id}#0`, positionM: 300 },
    },
  ]);
  const [pattern] = Object.values(plan.transit.lines)[0]!.patterns;
  pattern!.service = { kind: 'trips', departS: [200, 800, 1400] };
  pattern!.turn = { kind: 'loop' };
  pattern!.layoverS = 60;
  const engine = drive(plan, 210);
  expect(engine.buses()).toHaveLength(1);
  engine.patch(
    edited(plan, (next) => {
      delete next.roads[third.id];
    }),
  );
  while (engine.timeS < 600) engine.step();
  expect(engine.busRuns().map(({ state }) => state)).toEqual(['done', 'waiting', 'waiting']);
  while (engine.timeS < 1800) engine.step();
  expect(skips(engine).flat()).toEqual(Array(9).fill(null));
  expect(engine.busRuns().map(({ state }) => state)).toEqual(['done', 'done', 'done']);
  for (const { calls } of engine.busRuns())
    expect(calls[0]!.departedS! - calls[0]!.plannedDepartS).toBeLessThan(5);
});

test('T452 a run that reaches none of its stops is cancelled, not done', () => {
  // It starts from a depot whose street leads nowhere near the stops any more.
  const { city, node, road } = buildCity('Cut off', 1);
  const [a, b, c, d] = [node(0, 0), node(400, 0), node(800, 0), node(1200, 0)];
  const main = road(a, b);
  const join = road(b, c);
  const last = road(c, d);
  const corner = node(600, 600);
  road(d, corner);
  road(corner, a);
  const plan = withBusPlan(city, [
    {
      id: 'cut',
      departS: 400,
      start: { laneId: `${last.id}#0`, positionM: 60 },
      stops: [{ laneId: `${last.id}#0`, positionM: 200, dwellS: 20, bay: 'lane' }],
      exit: { laneId: `${last.id}#0`, positionM: 300 },
    },
  ]);
  const [line] = Object.values(plan.transit.lines);
  const at = { roadId: main.id, lane: 0, positionM: 60 };
  plan.transit.depots['dp:900'] = { id: 'dp:900', at, capacity: null };
  line!.depot = 'dp:900';
  const engine = drive(plan, 110);
  engine.patch(
    edited(plan, (next) => {
      delete next.roads[join.id];
    }),
  );
  while (engine.timeS < 900) engine.step();
  expect(engine.busRuns()).toMatchObject([{ state: 'cancelled', reason: 'unreachable' }]);
});
