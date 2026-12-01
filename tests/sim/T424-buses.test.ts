import { expect, test } from 'vitest';
import { compile } from '../../src/network';
import { buildCity } from '../../src/fixtures/build-city';
import type { CompiledCity } from '../../src/network';
import { vehicleClasses, type City, type TripRequest } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { OFF_LANE } from '../../src/sim/vehicle';
import { limit } from '../timeouts';
import {
  busRecords,
  finished,
  lineHour,
  withBusPlan,
  type BusCall,
  type BusRun,
  type LineName,
} from './bus-fixtures';
import { sampleConflictZones } from './conflict-zone-safety';
import { scenario, setup } from './fixtures';

type Engine = ReturnType<typeof createEngine>;
const busM = DEFAULT_SIM_PARAMS.vehicleClasses.bus.lengthM;
const steady = { idm: { ...DEFAULT_SIM_PARAMS.idm, desiredSpeedSd: 0 } };

/** A straight street with an origin at 40 m and a destination near the end of its onward road, on
 * the kerb lane. */
function street(lanes = 1, lengthM = 800) {
  const { city, node, road, place } = buildCity('Bus street', 1);
  const junction = node(lengthM, 0);
  const main = road(node(0, 0), junction, { lanes });
  const onward = road(junction, node(lengthM + 200, 0), { lanes });
  const lane = lanes - 1;
  place('Origin', 'gateway', { x: 5, y: 10 }, [
    { road: main, direction: 'out', lane, positionM: 40 },
  ]);
  place('Destination', 'gateway', { x: lengthM - 5, y: 10 }, [
    { road: onward, direction: 'in', lane, positionM: 180 },
  ]);
  place('Short of the junction', 'gateway', { x: lengthM - 60, y: 10 }, [
    { road: main, direction: 'in', lane, positionM: lengthM - 60 },
  ]);
  for (const p of Object.values(city.places)) p.connectors[0]!.throughputPerMin = 600;
  const compiled = setup(city);
  const laneId = compiled.lanes[compiled.roads[0]!.lanes[lane]!]!.id;
  const onwardId = compiled.lanes[compiled.roads[1]!.lanes[lane]!]!.id;
  const [origin, destination, short] = Object.values(city.places);
  const cars = (departs: number[], to = destination!) =>
    departs.map((departS, i) => ({
      id: `car:${i}`,
      personId: null,
      originPlaceId: origin!.id,
      destinationPlaceId: to.id,
      departS,
      mode: 'car' as const,
      vehicleClass: 'car' as const,
      purpose: 'private' as const,
      legs: [],
    }));
  const run = (departS: number, stops: Partial<BusCall>[], id = `${departS}`): BusRun => ({
    id,
    departS,
    start: { laneId, positionM: 40 },
    stops: stops.map((s) => ({ laneId, positionM: 300, dwellS: 20, bay: 'lane', ...s })),
    exit: { laneId: onwardId, positionM: 180 },
  });
  return { city, compiled, cars, run, laneId, onwardId, short: short! };
}

function load(city: City, buses: BusRun[], trips: TripRequest[] = [], maxSpeedMps?: number) {
  const engine = createEngine();
  engine.load({
    compiled: setup(withBusPlan(city, buses, { maxSpeedMps })),
    scenario: scenario(),
    trips,
    busService: true,
    params: steady,
    debugLaneOrder: true,
    debugSkips: true,
  });
  return engine;
}

/** Throws when a vehicle's front is past the rear of the one ahead on its lane or movement, or
 * when a movement's head reaches into the rear of a vehicle just past its end. */
function assertNoOverlap(engine: Engine, compiled: CompiledCity) {
  const snapshot = engine.snapshot();
  const segments = new Map<number, { id: number; front: number; rear: number }[]>();
  for (let i = 0; i < snapshot.count; i++) {
    const field = snapshot.lane[i]!;
    if (field === OFF_LANE) continue;
    const front = engine.inspect(snapshot.id[i]!)!.positionM;
    const { lengthM } = DEFAULT_SIM_PARAMS.vehicleClasses[vehicleClasses[snapshot.vclass[i]!]!];
    const list = segments.get(field) ?? [];
    list.push({ id: snapshot.id[i]!, front, rear: front - lengthM });
    segments.set(field, list);
  }
  for (const [field, list] of segments) {
    list.sort((a, b) => b.front - a.front);
    for (let i = 1; i < list.length; i++)
      if (list[i]!.front > list[i - 1]!.rear + 1e-6)
        throw new Error(`Overlap at ${engine.timeS} s: ${list[i]!.id} into ${list[i - 1]!.id}`);
    if (field >= 0) continue;
    const path = compiled.movements[-field - 1]!;
    const ahead = segments.get(path.toLane);
    const tail = ahead?.reduce((a, b) => (b.front < a.front ? b : a));
    if (tail && list[0]!.front > path.lengthM + tail.rear + 1e-6)
      throw new Error(`Overlap at ${engine.timeS} s: ${list[0]!.id} into ${tail.id} past its end`);
  }
}

test('T424 a bus stops at each stop, dwells exactly, holds at a timing point and leaves', () => {
  const { city, run } = street();
  const engine = load(
    city,
    [
      run(110, [
        { positionM: 200, dwellS: 17.3 },
        { positionM: 400, dwellS: 10, timingPoint: true },
        { positionM: 600, dwellS: 10 },
      ]),
    ],
    [],
    2, // planned at walking pace, so it is early everywhere
  );
  const standing = [0, 0, 0];
  let braking = 0;
  let before = 0;
  while (finished(engine) === 0 && engine.timeS < 1000) {
    engine.step();
    const snapshot = engine.snapshot();
    if (!snapshot.count) continue;
    const { positionM, speedMps } = engine.inspect(1)!;
    // The last 0.5 m/s go in the step it reaches the stop, as at any destination.
    if (before > 0.5) braking = Math.max(braking, (before - speedMps) / 0.1);
    before = speedMps;
    [200, 400, 600].forEach((at, i) => {
      if (speedMps === 0 && Math.abs(positionM - at) <= 0.5) standing[i]! += 0.1;
    });
  }
  const [record] = busRecords(engine);
  expect(record!.exitedS).not.toBeNull();
  const planned = engine.busRuns()[0]!.calls;
  expect(record!.calls.map((c) => c.departS - c.readyS)).toEqual([
    expect.closeTo(0, 6),
    expect.closeTo(0, 6),
    expect.closeTo(0, 6),
  ]);
  const [a, b, c] = record!.calls;
  expect(a!.departS - a!.arriveS).toBeCloseTo(17.3, 6);
  expect(b!.departS).toBeCloseTo(planned[2]!.plannedDepartS, 0); // early, and waits
  expect(b!.departS).toBeGreaterThanOrEqual(planned[2]!.plannedDepartS - 1e-6);
  expect(b!.heldS).toBeGreaterThan(50);
  expect(c!.departS - c!.arriveS).toBeCloseTo(10, 6); // early, but no timing point
  expect(c!.departS).toBeLessThan(planned[3]!.plannedDepartS - 20);
  // The ledger has the calls the bus made.
  expect(planned.slice(1, 4).map(({ arrivedS, departedS }) => [arrivedS, departedS])).toEqual(
    record!.calls.map(({ arriveS, departS }) => [arriveS, departS]),
  );
  standing.forEach((s, i) => {
    const call = record!.calls[i]!;
    expect(Math.abs(s - (call.departS - call.arriveS))).toBeLessThan(0.35);
  });
  expect(braking).toBeLessThan(2);
  expect(record!.sparedJams).toBe(0);
  expect(engine.snapshot().count).toBe(0);
});

test('T424 a stop just past a junction is braked for from the approach', () => {
  const { city, node, road } = buildCity('Near stop', 1);
  const [a, b, c] = [node(0, 0), node(300, 0), node(600, 0)];
  road(a, b, { speedKmh: 60 });
  road(b, c, { speedKmh: 60 });
  road(b, node(300, 300));
  const compiled = setup(city);
  const lane = (k: number) => compiled.lanes[compiled.roads[k]!.lanes[0]!]!.id;
  const engine = load(city, [
    {
      id: 'near',
      departS: 100,
      start: { laneId: lane(0), positionM: 20 },
      stops: [{ laneId: lane(1), positionM: 14, dwellS: 5, bay: 'lane' }],
      exit: { laneId: lane(1), positionM: 200 },
    },
  ]);
  let braking = 0;
  let before = 0;
  const calls = () => engine.buses()[0]!.calls.length;
  while (calls() < 2 && engine.timeS < 300) {
    engine.step();
    if (!engine.snapshot().count) continue;
    const { speedMps } = engine.inspect(1)!;
    if (before > 0.5) braking = Math.max(braking, (before - speedMps) / 0.1);
    before = speedMps;
  }
  expect(calls()).toBe(2);
  expect(braking).toBeLessThan(2.5);
});

test('T424 buses bunching at a stop queue without overlap and call in order', () => {
  const { city, compiled, run } = street();
  const engine = load(
    city,
    [0, 4, 8, 12].map((d) => run(110 + d, [{ dwellS: 30 }, { positionM: 500, dwellS: 30 }])),
  );
  while (finished(engine) < 4 && engine.timeS < 1200) {
    engine.step();
    assertNoOverlap(engine, compiled);
  }
  const records = busRecords(engine);
  expect(finished(engine)).toBe(4);
  for (let k = 1; k < 4; k++)
    expect(records[k]!.calls[0]!.arriveS).toBeGreaterThan(records[k - 1]!.calls[0]!.departS);
});

test('T424 a car behind a bus at a lane stop waits for it in a one-lane street', () => {
  const { city, compiled, cars, run } = street();
  const engine = load(city, [run(110, [{ dwellS: 60 }])], cars([122]));
  let waited = 0;
  while (finished(engine) < 2 && engine.timeS < 600) {
    engine.step();
    assertNoOverlap(engine, compiled);
    const car = engine.inspect(1);
    if (car?.state === 'driving' && car.speedMps < 0.1) {
      waited += 0.1;
      expect(car.positionM).toBeLessThanOrEqual(300 - busM - 1.9);
    }
  }
  expect(waited).toBeGreaterThan(40);
  const [car, bus] = [engine.inspect(1)!, busRecords(engine)[0]!];
  expect(car.arrivedS).toBeGreaterThan(bus.calls[0]!.departS);
  expect(car.respawns).toBe(0);
});

test('T424 a car behind a bus at a lane stop passes by the second lane', () => {
  const { city, compiled, cars, run } = street(2);
  const engine = load(city, [run(110, [{ dwellS: 60 }])], cars([122]));
  while (finished(engine) < 2 && engine.timeS < 600) {
    engine.step();
    assertNoOverlap(engine, compiled);
  }
  const [car, bus] = [engine.inspect(1)!, busRecords(engine)[0]!];
  expect(car.arrivedS).toBeLessThan(bus.calls[0]!.departS);
});

test('T424 a bus waits beside a full stop lane, changes over and calls at the kerb', () => {
  const { city, compiled, cars, run, short } = street(2);
  const left = compiled.lanes[compiled.roads[0]!.lanes[0]!]!.id;
  // Cars bound for a place on this road keep its lane; they queue past the second bus's stop
  // behind the first, which dwells at 500 m.
  const late = run(200, [{ positionM: 400 }]);
  late.start = { laneId: left, positionM: 360 };
  const queue = cars(
    Array.from({ length: 22 }, (_, i) => 115 + 2 * i),
    short,
  );
  const engine = load(city, [run(110, [{ positionM: 500, dwellS: 160 }]), late], queue);
  let beside = 0;
  while (finished(engine) < 24 && engine.timeS < 900) {
    engine.step();
    assertNoOverlap(engine, compiled);
    const bus = engine.inspect(24);
    if (bus?.state === 'driving' && bus.speedMps < 0.1 && bus.positionM > 390) beside += 0.1;
  }
  const records = busRecords(engine);
  expect(beside).toBeGreaterThan(5);
  expect(records[1]!.calls).toHaveLength(1);
  expect(records[1]!.calls[0]!.detour).toBeNull();
  expect(finished(engine)).toBe(24);
  expect(engine.metrics().respawns).toBe(0);
});

test('T424 a bus in a bay frees its lane and merges back when a gap appears', () => {
  const { city, compiled, cars, run, laneId } = street();
  const departs = Array.from({ length: 30 }, (_, i) => 114 + 2.5 * i);
  const engine = load(
    city,
    [run(110, [{ dwellS: 15, bay: 'layby', letOut: false }])],
    cars(departs),
  );
  const lane = compiled.lanes[compiled.index.lane.get(laneId)!]!;
  const speeds = new Map<number, number>();
  let hardest = 0;
  let passed = 0;
  let wait = 0;
  while (finished(engine) < 31 && engine.timeS < 900) {
    engine.step();
    assertNoOverlap(engine, compiled);
    const [call] = busRecords(engine)[0]!.calls;
    const snapshot = engine.snapshot();
    for (let i = 0; i < snapshot.count; i++) {
      const id = snapshot.id[i]!;
      if (id !== 31 && call && Number.isFinite(call.departS) && engine.timeS < call.departS + 10)
        hardest = Math.max(hardest, ((speeds.get(id) ?? 0) - snapshot.speed[i]!) / 0.1);
      speeds.set(id, snapshot.speed[i]!);
      if (id === 31 && call && snapshot.lane[i] === OFF_LANE) {
        wait += 0.1;
        // In the bay it stands a lane's width to the right of the stop.
        expect(snapshot.y[i]! - lane.polyline[0]!.y).toBeCloseTo(lane.widthM, 4);
        expect(snapshot.x[i]).toBeCloseTo(lane.polyline[0]!.x + 300, 3);
      }
    }
    if (call && Number.isNaN(call.departS))
      for (let i = 1; i <= 30; i++)
        if (engine.inspect(i)?.state === 'completed') passed = Math.max(passed, i);
  }
  const [call] = busRecords(engine)[0]!.calls;
  expect(finished(engine)).toBe(31);
  expect(call!.inBay).toBe(true);
  expect(wait).toBeGreaterThan(15);
  expect(passed).toBeGreaterThan(0); // cars went by while it stood there
  expect(call!.departS).toBeGreaterThan(call!.readyS); // the first gap came later
  expect(hardest).toBeLessThan(DEFAULT_SIM_PARAMS.mobil.safeDecelMps2 + 0.5);
});

test('T424 a bay holds one bus; the next one dwells in the lane and goes first', () => {
  const { city, compiled, run } = street();
  const engine = load(city, [
    run(110, [{ dwellS: 60, bay: 'layby' }]),
    run(118, [{ dwellS: 20, bay: 'layby' }]),
  ]);
  while (finished(engine) < 2 && engine.timeS < 600) {
    engine.step();
    assertNoOverlap(engine, compiled);
  }
  const [first, second] = busRecords(engine);
  expect(first!.calls[0]!.inBay).toBe(true);
  expect(second!.calls[0]!.inBay).toBe(false);
  expect(second!.calls[0]!.departS).toBeLessThan(first!.calls[0]!.departS);
  expect(finished(engine)).toBe(2);
});

test('T424 the 180 s gridlock rule leaves a bus on the road and counts it', () => {
  const { city, run, onwardId } = street();
  // The first bus dwells 400 s just past the junction; the second waits at the head of the lane
  // before it, with its exit full.
  const engine = load(city, [
    run(110, [{ laneId: onwardId, positionM: 13, dwellS: 400 }]),
    run(120, [{ laneId: onwardId, positionM: 100, dwellS: 10 }]),
  ]);
  while (finished(engine) < 2 && engine.timeS < 1000) engine.step();
  expect(finished(engine)).toBe(2);
  expect(engine.metrics().respawns).toBe(0);
  expect(engine.buses().map((b) => b.sparedJams)).toEqual([0, 2]);
});

test('T424 a line that does not fit the streets is off, and no bus runs', () => {
  const { city, compiled, run, onwardId } = street(2);
  const off = (stops: Partial<BusCall>[]) => {
    const result = compile(withBusPlan(city, [run(110, stops)]));
    if (!result.ok) throw new Error('It must compile');
    const engine = createEngine();
    engine.load({ compiled: result.compiled, scenario: scenario(), trips: [], busService: true });
    expect(engine.buses()).toEqual([]);
    return result.compiled.transit!.lines[0]!.off;
  };
  expect(off([{ laneId: 'r:99#0' }])).toEqual(['transit_missing_ref']);
  expect(off([{ laneId: compiled.lanes[0]!.id.replace('#0', '#7') }])).toEqual([
    'transit_no_bus_lane',
  ]);
  expect(off([{ laneId: onwardId, positionM: 100 }, { positionM: 300 }])).toEqual([
    'transit_path_broken',
  ]);
  // A bay off the kerb lane is not one: the bus dwells in its lane.
  const left = compiled.lanes[compiled.roads[0]!.lanes[0]!]!.id;
  const engine = load(city, [run(110, [{ laneId: left, bay: 'layby' }])]);
  while (finished(engine) < 1 && engine.timeS < 600) engine.step();
  expect(busRecords(engine)[0]!.calls).toMatchObject([{ inBay: false }]);
});

test.each([
  ['town', 0.1],
  ['grid5x5', 0.15],
] as const)(
  'T424 five buses run a line on %s for an hour among cars, the same twice',
  (name: LineName, share) => {
    const hashes = [0, 1].map((pass) => {
      const { engine, compiled, runs, steps } = lineHour(name, share, { debug: pass === 1 });
      let hash = 0;
      for (let step = 0; step < steps; step++) {
        engine.step();
        if (pass === 0) {
          assertNoOverlap(engine, compiled);
          sampleConflictZones(engine, compiled);
        }
        if (step % 100 === 99) hash = (Math.imul(hash, 31) + engine.stateHash()) >>> 0;
      }
      const records = busRecords(engine);
      expect(records.map((r) => r.calls.length)).toEqual(runs.map((r) => r.stops.length));
      expect(records.map((r) => r.sparedJams)).toEqual([0, 0, 0, 0, 0]);
      for (const { vehicle, exitedS } of records) {
        expect(engine.inspect(vehicle)!.respawns).toBe(0);
        expect(exitedS).not.toBeNull();
      }
      expect(engine.metrics().completedByClass.bus).toBe(0);
      expect(engine.metrics().buses!.ledger).toMatchObject({ runs: 5, done: 5, skipped: 0 });
      expect(engine.metrics().failedByReason.gridlocked).toBe(0);
      return hash;
    });
    expect(hashes[1]).toBe(hashes[0]);
  },
  limit(120_000),
);
