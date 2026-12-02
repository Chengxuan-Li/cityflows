import { expect, test } from 'vitest';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { buildCity } from '../../src/fixtures/build-city';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { transitTown } from '../../src/fixtures/transit-plan';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { compile } from '../../src/network';
import type { City, Disruption, OperationsPlan, TripRequest } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { OFF_LANE } from '../../src/sim/vehicle';
import { limit } from '../timeouts';
import { finished, withBusPlan, type BusCall, type BusRun, onLanes } from './bus-fixtures';
import { scenario, setup } from './fixtures';

const steady = { idm: { ...DEFAULT_SIM_PARAMS.idm, desiredSpeedSd: 0 } };
type PlanCity = City & { transit: OperationsPlan };

function load(
  city: City,
  input: { startS?: number; trips?: TripRequest[]; service?: boolean } = {},
) {
  const { startS = 100, trips = [], service = true } = input;
  const compiled = setup(city);
  const engine = onLanes(createEngine(), compiled);
  engine.load({
    compiled,
    scenario: { ...scenario(), startS, endS: startS + 7200 },
    trips,
    params: steady,
    busService: service,
    debugLaneOrder: true,
    debugSkips: true,
  });
  return engine;
}
type Engine = ReturnType<typeof createEngine>;
const until = (engine: Engine, timeS: number, each = () => {}) => {
  while (engine.timeS < timeS) {
    engine.step();
    each();
  }
};

/** The town of the 450 fixture with only the bus lines named, some of their runs, and disruptions. */
function town(names: string[], hours: [number, number], disruptions: Disruption[] = []) {
  const { city } = transitTown();
  for (const [id, line] of Object.entries(city.transit.lines)) {
    if (!names.includes(line.name)) delete city.transit.lines[id];
    for (const pattern of line.patterns)
      if (pattern.service.kind === 'headway') {
        const [from, to] = hours;
        pattern.service.windows = [{ fromS: from * 3600, toS: to * 3600, headwayS: 600 }];
      }
  }
  city.transit.disruptions = disruptions;
  return city;
}

/** A straight street of two roads, its junction at `lengthM`. */
function street(lengthM = 800) {
  const { city, node, road } = buildCity('Bus street', 1);
  const junction = node(lengthM, 0);
  const main = road(node(0, 0), junction);
  const onward = road(junction, node(lengthM + 300, 0));
  const run = (departS: number, stops: Partial<BusCall>[], id = `${departS}`): BusRun => ({
    id,
    departS,
    start: { laneId: `${main.id}#0`, positionM: 40 },
    stops: stops.map((s) => ({
      laneId: `${main.id}#0`,
      positionM: 300,
      dwellS: 20,
      bay: 'lane',
      ...s,
    })),
    exit: { laneId: `${onward.id}#0`, positionM: 250 },
  });
  return { city, run };
}

test(
  'T452 a block drives its runs with layovers',
  () => {
    const engine = load(town(['1'], [7, 8]), { startS: 6.75 * 3600 });
    let offLaneS = 0;
    let calls = 0;
    until(engine, 8.5 * 3600, () => {
      const snapshot = engine.snapshot();
      for (let i = 0; i < snapshot.count; i++)
        if (snapshot.lane[i] === OFF_LANE && snapshot.speed[i] === 0) offLaneS += 0.1;
    });
    const runs = engine.busRuns();
    expect(runs).toHaveLength(12);
    for (const { state, calls: made } of runs) {
      expect(state).toBe('done');
      made.forEach(({ arrivedS, departedS, skipped, plannedDepartS }, k) => {
        calls++;
        expect(skipped).toBeNull();
        expect(departedS!).toBeGreaterThanOrEqual(arrivedS!);
        // Nobody leaves a first stop before time.
        if (k === 0) expect(departedS!).toBeGreaterThanOrEqual(plannedDepartS - 1e-6);
        if (k === 0) expect(departedS! - plannedDepartS).toBeLessThan(60);
      });
    }
    expect(calls).toBe(36);
    const { ledger, onRoad, detours } = engine.metrics().buses!;
    expect(ledger).toMatchObject({ runs: 12, done: 12, served: 36, open: 0 });
    expect(onRoad).toBe(0); // back in the depot
    expect(detours).toEqual({});
    const buses = engine.buses();
    expect(buses.length).toBeLessThan(6);
    for (const { exitedS, departedS } of buses) {
      expect(departedS!).toBeLessThan(7.2 * 3600);
      expect(exitedS!).toBeGreaterThan(7.5 * 3600);
    }
    // Layovers are off the lane: several minutes a turn.
    expect(offLaneS).toBeGreaterThan(1000);
  },
  limit(60_000),
);

test('T452 a block turns at its last stop, over streets, and off the map', () => {
  const ring = load(town(['2'], [7, 8]), { startS: 6.9 * 3600 });
  until(ring, 8 * 3600);
  const [bus] = ring.buses();
  expect(ring.buses().filter(({ departedS }) => departedS !== null)).toHaveLength(1);
  expect(bus!.calls).toHaveLength(12); // three runs of four calls, the turns at the stop
  expect(ring.metrics().buses!.ledger).toMatchObject({ done: 3, waiting: 1 });

  const { city, run } = street();
  const [main, onward] = Object.values(city.roads);
  city.places['p:900'] = {
    ...gatewayPlace('p:900'),
    connectors: [
      connector('c:900', main!.id, 'out', 30),
      connector('c:901', onward!.id, 'in', 280),
    ],
  };
  const plan = withBusPlan(city, [run(400, [{}])]);
  const [pattern] = Object.values(plan.transit.lines)[0]!.patterns;
  pattern!.service = { kind: 'trips', departS: [400, 1000] };
  pattern!.turn = { kind: 'gateway', out: 'p:900', in: 'p:900' };
  pattern!.layoverS = 60;
  const engine = load(plan);
  expect(engine.buses()).toHaveLength(1);
  const away: number[] = [];
  until(engine, 1400, () => {
    if (!engine.snapshot().count) away.push(engine.timeS);
  });
  // Off the map before the first run, between the two, and after.
  expect(away[0]!).toBeLessThan(110);
  expect(away.filter((t) => t > 600 && t < 900).length).toBeGreaterThan(1000);
  expect(engine.busRuns().map(({ state }) => state)).toEqual(['done', 'done']);
  expect(engine.busRuns().map(({ calls }) => calls[0]!.departedS)).toEqual([
    expect.closeTo(400, 0),
    expect.closeTo(1000, 0),
  ]);
  expect(engine.snapshot().count).toBe(0);
});

const connector = (id: string, roadId: string, direction: 'in' | 'out', positionM: number) => ({
  id,
  roadId,
  direction,
  lane: 0,
  positionM,
  throughputPerMin: 600,
});
const gatewayPlace = (id: string): City['places'][string] => ({
  id,
  name: 'Gateway',
  kind: 'gateway',
  shape: { kind: 'point', pos: { x: 0, y: 20 } },
  population: 0,
  jobs: 0,
  attraction: 0,
  capacity: null,
  connectors: [],
  profile: null,
  events: [],
  provenance: { source: 'generated' },
});

/** A straight way of 400 m and a way round of 800 m, between the same two roads. */
function ways() {
  const { city, node, road } = buildCity('Two ways', 1);
  const [a, b, c, d] = [node(0, 0), node(200, 0), node(600, 0), node(800, 0)];
  const [up, over] = [node(200, 200), node(600, 200)];
  const first = road(a, b);
  road(b, c);
  const last = road(c, d);
  const round = [road(b, up), road(up, over), road(over, c)];
  const run = (departS: number, id = 'way'): BusRun => ({
    id,
    departS,
    start: { laneId: `${first.id}#0`, positionM: 40 },
    stops: [{ laneId: `${first.id}#0`, positionM: 90, dwellS: 10, bay: 'lane' }],
    exit: { laneId: `${last.id}#0`, positionM: 150 },
  });
  const path = [first, ...round, last].map(({ id }) => id);
  return { city, run, path, round };
}

test("T452 a pattern's path is kept where a faster way exists", () => {
  const { city, run, path } = ways();
  const driven = (plan: PlanCity) => {
    const engine = load(plan);
    const compiled = setup(plan);
    const roads: string[] = [];
    while (finished(engine) < 1 && engine.timeS < 400) {
      engine.step();
      const lane = compiled.lanes[engine.snapshot().lane[0] ?? -1];
      const road = lane && compiled.roads[lane.road]!.id;
      if (road && roads.at(-1) !== road) roads.push(road);
    }
    expect(finished(engine)).toBe(1);
    expect(engine.metrics().buses!.detours).toEqual({});
    return roads;
  };
  expect(driven(withBusPlan(city, [run(120)], { paths: [path] }))).toEqual(path);
  expect(driven(withBusPlan(city, [run(120)]))).toHaveLength(3);
});

test('T452 a bus keeps its path where a car would go round a full exit', () => {
  const { city, run } = ways();
  const [first, straight, last] = ['r:1', 'r:2', 'r:3'].map(
    (_, i) => Object.values(city.roads)[i]!,
  );
  const stop = { laneId: `${straight!.id}#0`, positionM: 13, dwellS: 150, bay: 'lane' as const };
  const engine = load(
    withBusPlan(city, [{ ...run(120, 'a'), stops: [stop] }, run(135, 'b')], {
      paths: [undefined, [first!, straight!, last!].map(({ id }) => id)],
    }),
  );
  while (finished(engine) < 2 && engine.timeS < 600) engine.step();
  const [a, b] = engine.buses();
  expect(b!.calls.at(-1)!.arriveS).toBeGreaterThan(a!.calls[1]!.departS);
  expect(engine.metrics().buses!.detours).toEqual({});
});

test('T452 two buses dwell at a stop for two, the third waits', () => {
  for (const bay of ['lane', 'layby'] as const) {
    const { city, run } = street();
    const runs = [0, 10, 20].map((s) => run(120 + s, [{ dwellS: 60, bay, places: 2 }]));
    const engine = load(withBusPlan(city, runs));
    const beside: number[] = [];
    while (finished(engine) < 3 && engine.timeS < 900) {
      engine.step();
      const calls = engine.buses().map(({ calls }) => calls[1]);
      beside.push(
        calls.filter((c) => c && c.inBay === (bay === 'layby') && !(c.departS <= engine.timeS))
          .length,
      );
    }
    const [a, b, c] = engine.buses().map(({ calls }) => calls[1]!);
    expect(Math.max(...beside)).toBe(2);
    expect(b!.arriveS).toBeLessThan(a!.departS);
    if (bay === 'lane') expect(c!.arriveS).toBeGreaterThan(a!.departS);
    else expect(c!.inBay).toBe(false); // the bay is full: it dwells in the lane, and goes first
    expect(finished(engine)).toBe(3);
    expect(engine.buses().map(({ sparedJams }) => sparedJams)).toEqual([0, 0, 0]);
  }
});

test('T452 one place: the second bus waits', () => {
  const { city, run } = street();
  const engine = load(
    withBusPlan(
      city,
      [0, 10].map((s) => run(120 + s, [{ dwellS: 60 }])),
    ),
  );
  while (finished(engine) < 2 && engine.timeS < 900) engine.step();
  const [a, b] = engine.buses().map(({ calls }) => calls[1]!);
  expect(b!.arriveS).toBeGreaterThan(a!.departS);
});

test('T452 a cancelled run leaves no vehicle', () => {
  const { city, run } = street();
  const plan = withBusPlan(city, [run(200, [{}]), run(400, [{}])]);
  plan.transit.disruptions = [{ kind: 'cancelTrips', line: 'ln:100', fromS: 150, toS: 250 }];
  const engine = load(plan);
  // The runs are in the state hash, before any bus has come.
  expect(engine.stateHash()).not.toBe(
    load(withBusPlan(city, [run(200, [{}]), run(400, [{}])])).stateHash(),
  );
  until(engine, 390, () => expect(engine.snapshot().count).toBe(0));
  until(engine, 700);
  expect(engine.busRuns().map(({ state, reason }) => [state, reason])).toEqual([
    ['cancelled', 'cancelled'],
    ['done', null],
  ]);
  expect(engine.buses().map(({ departedS }) => departedS === null)).toEqual([true, false]);

  // Of a block: the bus goes home after the run before, and comes back for the one after.
  const hour: [number, number] = [7, 7.6];
  const cancelled = town(['1'], hour);
  const id = Object.keys(cancelled.transit.lines)[0]!;
  cancelled.transit.disruptions = [{ kind: 'cancelTrips', line: id, fromS: 25500, toS: 26500 }];
  const block = load(cancelled, { startS: 6.75 * 3600 });
  until(block, 8.2 * 3600);
  const { ledger, cancelled: reasons, onRoad } = block.metrics().buses!;
  expect(reasons).toEqual({ cancelled: 4 });
  expect(ledger).toMatchObject({ runs: 8, done: 4, cancelled: 4, running: 0, waiting: 0 });
  expect(onRoad).toBe(0);
});

test(
  'T452 a closed stop is passed, a speed limit and a depot of one bus hold',
  () => {
    const closing = town(['1'], [7, 7.1]);
    const { transit } = closing;
    const [line] = Object.values(transit.lines);
    const middle = line!.patterns[0]!.stops[1]!.stop;
    transit.disruptions = [{ kind: 'closeStop', stop: middle, fromS: 0, toS: 30 * 3600 }];
    const engine = load(closing, { startS: 6.75 * 3600 });
    until(engine, 7.6 * 3600);
    expect(engine.busRuns().flatMap(({ calls }) => calls.map(({ skipped }) => skipped))).toEqual([
      null,
      'closed',
      null,
      null,
      null,
      null,
    ]);
    expect(engine.metrics().buses).toMatchObject({ skipped: { closed: 1 }, detours: {} });
    expect(engine.metrics().buses!.ledger).toMatchObject({ done: 2, served: 5 });

    // Closed while the bus is on its way to it.
    const late = town(['1'], [7, 7.1]);
    late.transit.disruptions = [
      { kind: 'closeStop', stop: middle, fromS: 7 * 3600 + 5, toS: 30 * 3600 },
    ];
    const onWay = load(late, { startS: 6.75 * 3600 });
    until(onWay, 7.6 * 3600);
    expect(onWay.metrics().buses).toMatchObject({ skipped: { closed: 1 }, detours: {} });

    const { city, run } = street();
    const fastest = (factor: number) => {
      const plan = withBusPlan(city, [run(120, [{}])]);
      plan.transit.disruptions = [
        { kind: 'speedLimit', line: 'ln:100', factor, fromS: 0, toS: 30 * 3600 },
      ];
      const limited = load(plan);
      let speed = 0;
      until(limited, 200, () => {
        speed = Math.max(speed, limited.snapshot().speed[0] ?? 0);
      });
      return speed;
    };
    expect(fastest(1)).toBeGreaterThan(12);
    expect(fastest(0.5)).toBeLessThan(7);

    const depot = town(['1'], [7, 8]);
    Object.values(depot.transit.depots)[0]!.capacity = 1;
    const one = load(depot, { startS: 6.75 * 3600 });
    until(one, 8.5 * 3600);
    expect(one.buses().filter(({ departedS }) => departedS !== null)).toHaveLength(1);
    const { cancelled, ledger } = one.metrics().buses!;
    expect(ledger.done + cancelled.no_vehicle!).toBe(12);
  },
  limit(60_000),
);

test('T452 a bus leaves a depot at a full origin ahead of the cars that queue there', () => {
  const { city, node, road, place } = buildCity('Full origin', 1);
  const main = road(node(0, 0), node(900, 0));
  place('Origin', 'gateway', { x: 5, y: 10 }, [{ road: main, direction: 'out', positionM: 40 }]);
  place('End', 'gateway', { x: 890, y: 10 }, [{ road: main, direction: 'in', positionM: 880 }]);
  const [origin, end] = Object.values(city.places);
  origin!.connectors[0]!.throughputPerMin = 600;
  end!.connectors[0]!.throughputPerMin = 600;
  const plan = withBusPlan(city, [
    {
      id: 'depot',
      departS: 330,
      start: { laneId: `${main.id}#0`, positionM: 300 },
      stops: [],
      exit: { laneId: `${main.id}#0`, positionM: 800 },
    },
  ]);
  plan.transit.depots['dp:1'] = { id: 'dp:1', at: { placeId: origin!.id }, capacity: null };
  Object.values(plan.transit.lines)[0]!.depot = 'dp:1';
  // And a way back to the depot.
  const [a, b] = Object.values(city.nodes) as [City['nodes'][string], City['nodes'][string]];
  plan.roads['r:900'] = {
    ...structuredClone(main),
    id: 'r:900',
    from: b.id,
    to: a.id,
    centerline: [b.pos, { x: 900, y: 300 }, { x: 0, y: 300 }, a.pos],
  };
  plan.places[origin!.id]!.connectors.push({
    ...structuredClone(origin!.connectors[0]!),
    id: 'c:900',
    roadId: 'r:900',
    direction: 'in',
    positionM: 400,
  });
  // 1,800 cars an hour want the same point of the same lane.
  const trips = Array.from({ length: 300 }, (_, i): TripRequest => ({
    id: `car:${i}`,
    personId: null,
    originPlaceId: origin!.id,
    destinationPlaceId: end!.id,
    departS: 100 + 2 * i,
    mode: 'car',
    vehicleClass: 'car',
    purpose: 'private',
    legs: [],
  }));
  const engine = load(plan, { trips });
  until(engine, 700);
  expect(engine.metrics().trips.queuedOrigin).toBeGreaterThan(5);
  const [bus] = engine.buses();
  expect(bus!.departedS).toBeLessThan(300);
  expect(engine.busRuns()[0]!.calls[0]!.arrivedS).toBeLessThan(400);
});

test(
  'T452 buses are not car trips, and the service off is the city without a plan',
  () => {
    const plan = town(['1', '2'], [7, 8]);
    const plain: City = { ...plan };
    delete plain.transit;
    const demand = defaultScenario('grid5x5', 1);
    Object.assign(demand, { startS: 7 * 3600, endS: 8 * 3600 });
    demand.demand.personsPerResident = 0.1;
    const run = (city: City, busService: boolean) => {
      const compiled = setup(city);
      const population = generatePopulation(city, demand.demand);
      const trips = scheduleTrips(city, population, demand, compiled);
      const engine = createEngine();
      engine.load({ compiled, scenario: demand, trips, population, busService });
      return { engine, trips };
    };
    const [on, off, without] = [run(plan, true), run(plan, false), run(plain, true)];
    const cars = on.trips.length;
    for (let i = 0; i < 120; i++) {
      for (const { engine } of [on, off, without]) engine.step(100);
      expect(off.engine.stateHash()).toBe(without.engine.stateHash());
      const { trips, completedByClass, tripOutcomes } = on.engine.metrics();
      expect(Object.values(trips).reduce((sum, n) => sum + n, 0)).toBe(
        Object.values(off.engine.metrics().trips).reduce((sum, n) => sum + n, 0),
      );
      expect(completedByClass.bus).toBe(0);
      expect(tripOutcomes).toHaveLength(cars);
    }
    expect(on.engine.stateHash()).not.toBe(off.engine.stateHash());
    expect(off.engine.metrics()).not.toHaveProperty('buses');
    expect(Object.keys(off.engine.snapshot())).toEqual(Object.keys(without.engine.snapshot()));
    const { buses } = on.engine.metrics();
    expect(buses!.ledger.served).toBeGreaterThan(5);
    // A bus is inspected by its line, not by a trip.
    const snapshot = on.engine.snapshot();
    const bus = [...snapshot.id].find((id) => id > cars)!;
    expect(on.engine.inspect(bus)).toMatchObject({
      vehicleClass: 'bus',
      personId: null,
      bus: { lineName: expect.stringMatching(/^[12]$/) as string },
    });
  },
  limit(60_000),
);

test('T452 the same plan and seed give the same day', () => {
  const day = () => {
    const engine = load(town(['1', '2'], [7, 8]), { startS: 6.9 * 3600 });
    let hash = 0;
    for (let i = 0; i < 300; i++) {
      engine.step(100);
      hash = (Math.imul(hash, 31) + engine.stateHash()) >>> 0;
    }
    return hash;
  };
  expect(day()).toBe(day());
});

test('T452 a grid without a plan takes no bus points', () => {
  const result = compile(grid5x5());
  if (!result.ok) throw new Error('It must compile');
  const engine = createEngine();
  engine.load({ compiled: result.compiled, scenario: scenario(), trips: [], busService: true });
  engine.step(10);
  expect(engine.buses()).toEqual([]);
  expect(engine.metrics()).not.toHaveProperty('buses');
});

test('T452 a block starts at a stop on a lane shorter than its bus', () => {
  const { city, node, road } = buildCity('Short lane', 1);
  const [a, b] = [node(200, 0), node(208, 0)];
  road(node(0, 0), a);
  const short = road(a, b);
  const onward = road(b, node(700, 0));
  const plan = withBusPlan(city, [
    {
      id: 'short',
      departS: 160,
      start: { laneId: `${short.id}#0`, positionM: 8 },
      stops: [{ laneId: `${onward.id}#0`, positionM: 200, dwellS: 20, bay: 'lane' }],
      exit: { laneId: `${onward.id}#0`, positionM: 400 },
    },
  ]);
  const engine = load(plan);
  until(engine, 400);
  expect(engine.metrics().buses!.skipped).toEqual({});
  expect(engine.busRuns()).toMatchObject([{ state: 'done' }]);
});

test('T481 a way past its stop before it loops round to it stands there on the last pass', () => {
  // The bus starts in the left lane too near the junction to change over, so the stop in the right
  // lane 20 m on is out of reach; its way passes it, turns right round the block and comes back.
  // On the first pass it changes right for that turn before the stop (Philadelphia, TASK-458).
  const { city, node, road } = buildCity('Loop', 1);
  const [a, b, c, d] = [node(0, 0), node(120, 0), node(120, 200), node(0, 200)];
  const entry = road(node(-80, 0), a, { lanes: 2 });
  const main = road(a, b, { lanes: 2 });
  const round = [road(b, c), road(c, d), road(d, a)];
  const exit = road(b, node(420, 0));
  const engine = load(
    withBusPlan(city, [
      {
        id: 'loop',
        departS: 200,
        start: { laneId: `${entry.id}#0`, positionM: 55 },
        stops: [{ laneId: `${main.id}#1`, positionM: 20, dwellS: 10, bay: 'lane' }],
        exit: { laneId: `${exit.id}#0`, positionM: 150 },
      },
    ]),
  );
  const compiled = setup(city);
  const roads: string[] = [];
  let firstPassRight = false;
  until(engine, 400, () => {
    const lane = compiled.lanes[engine.snapshot().lane[0] ?? -1];
    if (lane?.id === `${main.id}#1` && roads.length === 2) firstPassRight = true;
    const road = lane && compiled.roads[lane.road]!.id;
    if (road && roads.at(-1) !== road) roads.push(road);
  });
  expect(firstPassRight).toBe(true);
  expect(roads).toEqual([entry, main, ...round, main, exit].map(({ id }) => id));
  const [run] = engine.busRuns();
  expect(run).toMatchObject({ state: 'done' });
  // At the stop after the way round, not on the first pass.
  expect(run!.calls[1]!.arrivedS! - run!.calls[0]!.departedS!).toBeGreaterThan(50);
  // Off the plan's way, which goes straight on to the stop, as the lanes do not lead along it.
  expect(engine.metrics().buses!.detours).toEqual({ lanes: 1 });
});
