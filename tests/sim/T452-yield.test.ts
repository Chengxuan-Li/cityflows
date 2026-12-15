import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { citySchema } from '../../src/schema/city.schema';
import type { City, DrivingSide, TripRequest } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { finished, withBusPlan, type BusCall, type BusRun, onLanes } from './bus-fixtures';
import { sampleConflictZones } from './conflict-zone-safety';
import { scenario, setup } from './fixtures';

// TASK-452 phase 5: drivers let a bus out of its bay, per country, with a flag on the stop.
type PlanCity = ReturnType<typeof withBusPlan>;
type Engine = ReturnType<typeof createEngine>;
const { cooperativeYieldS, missedTurnAfterS, idm } = DEFAULT_SIM_PARAMS;
const { bus } = DEFAULT_SIM_PARAMS.vehicleClasses;

function trips(city: City, origin: number, departs: number[], id = 'car'): TripRequest[] {
  const places = Object.values(city.places);
  return departs.map((departS, i) => ({
    id: `${id}:${i}`,
    personId: null,
    originPlaceId: places[origin]!.id,
    destinationPlaceId: places.at(-1)!.id,
    departS,
    mode: 'car',
    vehicleClass: 'car',
    purpose: 'private',
    legs: [],
  }));
}
const every = (headwayS: number, count: number, fromS = 125) =>
  Array.from({ length: count }, (_, i) => fromS + headwayS * i);

function load(city: City, cars: TripRequest[], busService = true, params: object = {}) {
  const compiled = setup(city);
  const engine = onLanes(createEngine(), compiled);
  engine.load({
    compiled,
    scenario: scenario(),
    trips: cars,
    params: { idm: { ...idm, desiredSpeedSd: 0 }, ...params },
    busService,
    debugLaneOrder: true,
    debugSkips: true,
  });
  return { engine, compiled };
}

/** One lane eastwards, 1,000 m, with a lay-by at 400 m. */
function street(side: DrivingSide = 'right') {
  const { city, node, road, place } = buildCity('Yield', 1);
  city.drivingSide = side;
  const main = road(node(0, 0), node(1000, 0));
  place('Origin', 'gateway', { x: 5, y: 10 }, [{ road: main, direction: 'out', positionM: 100 }]);
  place('End', 'gateway', { x: 990, y: 10 }, [{ road: main, direction: 'in', positionM: 980 }]);
  for (const p of Object.values(city.places)) p.connectors[0]!.throughputPerMin = 600;
  const laneId = `${main.id}#0`;
  const run = (stop: Partial<BusCall> = {}, departS = 110): BusRun => ({
    id: `${departS}`,
    departS,
    start: { laneId, positionM: 80 },
    stops: [{ laneId, positionM: 400, dwellS: 40, bay: 'layby', ...stop }],
    exit: { laneId, positionM: 900 },
  });
  return { city, run };
}

/** Of a block's call at its first stop after the start: how long the bus waited for a gap. */
const waitS = (engine: Engine, block = 0) => {
  const call = engine.buses()[block]!.calls[1]!;
  return call.departS - call.readyS;
};
function finish(engine: Engine, total: number, untilS = 3000) {
  while (finished(engine) < total && engine.timeS < untilS) engine.step();
  expect(finished(engine)).toBe(total);
  expect(engine.metrics().respawns).toBe(0);
}
const usGeo = (): City['geo'] => ({
  origin: { lat: 42.36, lon: -71.01 },
  bbox: [-71.03, 42.35, -71, 42.37],
  scale: 0.74,
  source: {
    kind: 'osm',
    snapshotDate: null,
    attribution: '',
    importerVersion: '',
    inferredCount: 0,
  },
});

test('T452 a car lets a bus out of its bay', () => {
  const { city, run } = street();
  const stream = trips(city, 0, every(2.5, 60));
  const before = load(withBusPlan(city, [run({ letOut: false })]), stream).engine;
  finish(before, 61);
  // No gap before the last car.
  expect(waitS(before)).toBeGreaterThan(80);

  const { engine } = load(withBusPlan(city, [run()]), stream);
  const speeds = new Map<number, number>();
  let hardest = 0;
  while (engine.timeS < 250) {
    engine.step();
    const { count, id, speed } = engine.snapshot();
    for (let i = 0; i < count; i++) {
      if (id[i]! <= 60) hardest = Math.max(hardest, ((speeds.get(id[i]!) ?? 0) - speed[i]!) / 0.1);
      speeds.set(id[i]!, speed[i]!);
    }
  }
  finish(engine, 61);
  expect(waitS(engine)).toBeGreaterThan(cooperativeYieldS);
  expect(waitS(engine)).toBeLessThan(15);
  expect(hardest).toBeLessThan(DEFAULT_SIM_PARAMS.mobil.safeDecelMps2);
});

test('T452 no driver lets it out in a country without the rule, or with the flag off', () => {
  const { city, run } = street();
  const stream = trips(city, 0, every(2.5, 60));
  const hash = (change: (city: PlanCity) => void) => {
    const plan = withBusPlan(city, [run()]);
    change(plan);
    const { engine, compiled } = load(plan, stream);
    engine.step(3000);
    return [engine.stateHash(), compiled.transit!.stops.map(({ letOut }) => letOut)];
  };
  const off = hash(({ transit }) => {
    for (const stop of Object.values(transit.stops)) stop.letOut = false;
  });
  expect(off[1]).toEqual([false, false, false]);
  const geo = usGeo();
  expect(hash((plan) => Object.assign(plan, { geo }))).toEqual(off);
  // It is the country, not the markings it is drawn with; and a flag makes no rule.
  const flagged = hash((plan) => {
    Object.assign(plan, { geo, markingTheme: 'de' });
    for (const stop of Object.values(plan.transit.stops)) stop.letOut = true;
  });
  expect(flagged).toEqual(off);
  const on = hash((plan) => Object.assign(plan, { markingTheme: 'us' }));
  expect(on[1]).toEqual([true, true, true]);
  expect(on[0]).not.toBe(off[0]);
  expect(hash(() => {})).toEqual(on);
});

test('T452 the flag survives a save, and does nothing without the service', () => {
  const { city, run } = street();
  const plan = withBusPlan(city, [run({ letOut: false })]);
  expect(citySchema.parse(JSON.parse(JSON.stringify(plan))).transit).toEqual(plan.transit);
  const stream = trips(city, 0, every(2.5, 60));
  const hashes = [plan, withBusPlan(city, [run()]), city].map((each) => {
    const { engine } = load(each, stream, false);
    engine.step(3000);
    return engine.stateHash();
  });
  expect(new Set(hashes).size).toBe(1);
});

test('T452 a car too close to stop goes on, and the next one stops', () => {
  const { city, run } = street();
  const plan = withBusPlan(city, [run()]);
  const stream = trips(city, 0, every(2.5, 60));
  const { engine } = load(plan, stream);
  const x = new Map<number, number>();
  const slowest = new Map<number, number>();
  while (Number.isNaN(engine.buses()[0]!.calls[1]?.departS ?? NaN)) {
    const call = engine.buses()[0]!.calls[1];
    const asksS = call ? engine.timeS - call.readyS : NaN;
    if (Math.abs(asksS - cooperativeYieldS) < 0.05)
      for (let id = 1; id <= 60; id++) x.set(id, engine.inspect(id)?.positionM ?? NaN);
    engine.step();
    if (!x.size) continue;
    for (let id = 1; id <= 60; id++) {
      const detail = engine.inspect(id);
      if (detail?.state === 'driving' && detail.positionM < 400)
        slowest.set(id, Math.min(slowest.get(id) ?? Infinity, detail.speedMps));
    }
    expect(engine.timeS).toBeLessThan(300);
  }
  const standM = 400 - bus.lengthM - idm.minGapM;
  const stopM = 13.9 ** 2 / (2 * idm.bMps2);
  const near = [...x].filter(([, m]) => m < 400 && m > standM - 0.9 * stopM).map(([id]) => id);
  expect(near.length).toBeGreaterThan(0);
  for (const id of near) expect(slowest.get(id)).toBeGreaterThan(13);
  const next = [...x].find(([id, m]) => id > Math.max(...near) && m > 0)![0];
  expect(slowest.get(next)).toBeLessThan(12);
  finish(engine, 61);
});

/** Two one-lane streets meet before a street with a bay 12 m past the junction. The last `lastM` of
 * the first are a lane of their own, too short for a car to stop on at speed. */
function junction(lastM = 0) {
  const { city, node, road, place } = buildCity('Yield at a junction', 1);
  const meet = node(400, 0);
  const before = lastM ? node(400 - lastM, 0) : meet;
  const west = road(node(0, 0), before);
  if (lastM) road(before, meet);
  const south = road(node(400, 400), meet);
  const onward = road(meet, node(1000, 0));
  place('West', 'gateway', { x: 5, y: 10 }, [{ road: west, direction: 'out', positionM: 100 }]);
  place('South', 'gateway', { x: 405, y: 390 }, [
    { road: south, direction: 'out', positionM: 100 },
  ]);
  place('End', 'gateway', { x: 990, y: 10 }, [{ road: onward, direction: 'in', positionM: 560 }]);
  for (const p of Object.values(city.places)) p.connectors[0]!.throughputPerMin = 600;
  const run = (stop: Partial<BusCall> = {}): BusRun => ({
    id: 'bus',
    departS: 110,
    start: { laneId: `${west.id}#0`, positionM: 80 },
    stops: [{ laneId: `${onward.id}#0`, positionM: 12, dwellS: 40, bay: 'layby', ...stop }],
    exit: { laneId: `${onward.id}#0`, positionM: 500 },
  });
  const cars = [
    ...trips(city, 0, every(5, 60, 130)),
    ...trips(city, 1, every(5, 60, 130), 'south'),
  ];
  return { city, run, cars };
}

test.each([0, 14])(
  'T452 with no room behind the bus the cars wait before the junction, on every way in (last lane %s m)',
  (lastM) => {
    const { city, run, cars } = junction(lastM);
    const before = load(withBusPlan(city, [run({ letOut: false })]), cars).engine;
    finish(before, 121);
    const { engine, compiled } = load(withBusPlan(city, [run()]), cars);
    while (finished(engine) < 121 && engine.timeS < 3000) {
      engine.step();
      sampleConflictZones(engine, compiled);
    }
    finish(engine, 121);
    expect(waitS(before)).toBeGreaterThan(40);
    expect(waitS(engine)).toBeLessThan(20);
  },
);

// TASK-523: a bus that asks after 1 s instead of 3 s meets the queue that stands for it: the car at
// the line, whose grant commit dropped for the bus's blocked lane, yields, and the cars behind it
// hold their grants standing. Those do not keep the bus in its bay (the bus waited 38 s before).
test.each([0, 14])(
  'T452 a bus that asks early is let out past grants standing behind the yielder (last lane %s m)',
  (lastM) => {
    const { city, run, cars } = junction(lastM);
    const params = {
      cooperativeYieldS: 1,
      driver: { ...DEFAULT_SIM_PARAMS.driver, anticipation: false },
    };
    const { engine, compiled } = load(withBusPlan(city, [run()]), cars, true, params);
    while (finished(engine) < 121 && engine.timeS < 3000) {
      engine.step();
      sampleConflictZones(engine, compiled);
    }
    finish(engine, 121);
    expect(waitS(engine)).toBeLessThan(20);
  },
);

test('T452 left hand: cars let a bus out as on the right', () => {
  const [right, left] = (['right', 'left'] as const).map((side) => {
    const { city, run } = street(side);
    const { engine } = load(withBusPlan(city, [run()]), trips(city, 0, every(2.5, 60)));
    while (Number.isNaN(engine.buses()[0]!.calls[1]?.departS ?? NaN)) engine.step();
    engine.step();
    const snapshot = engine.snapshot();
    const lateralM = snapshot.lateralM[snapshot.id.indexOf(61)]!;
    finish(engine, 61);
    return { waitS: waitS(engine), lateralM };
  });
  expect(left!.waitS).toBe(right!.waitS);
  expect(right!.waitS).toBeLessThan(15);
  expect(left!.lateralM).toBeCloseTo(-right!.lateralM, 6);
  expect(right!.lateralM).toBeGreaterThan(2);
});

test('T452 a driver who has waited long enough for a bus that cannot go goes on', () => {
  // A second bus dwells in the lane beside the bay, its tail before the first bus's front.
  const { city, run } = street();
  const blocking: BusRun = {
    ...run({}, 125),
    stops: [{ ...run().stops[0]!, positionM: 408, dwellS: 200, bay: 'lane' }],
  };
  const { engine } = load(
    withBusPlan(city, [run({ dwellS: 60 }), blocking]),
    trips(city, 0, every(2.5, 10, 230)),
  );
  // Where the first car behind stands: behind the bus in the bay, then behind the one in the lane.
  const stands = new Map<number, number>();
  while (finished(engine) < 12 && engine.timeS < 1500) {
    engine.step();
    const first = engine.inspect(1);
    if (first?.state === 'driving' && first.speedMps < 0.1) {
      const at = Math.round(first.positionM);
      stands.set(at, (stands.get(at) ?? 0) + 0.1);
    }
  }
  finish(engine, 12);
  const yieldM = 400 - bus.lengthM - idm.minGapM;
  const queueM = 408 - bus.lengthM - idm.minGapM;
  const near = (m: number) =>
    [...stands].filter(([at]) => Math.abs(at - m) <= 2).reduce((sum, [, s]) => sum + s, 0);
  expect(near(yieldM)).toBeGreaterThan(missedTurnAfterS - 1);
  expect(near(yieldM)).toBeLessThan(missedTurnAfterS + 5);
  expect(near(queueM)).toBeGreaterThan(20);
});

test('T452 live edits while a car lets a bus out: the same edits, the same hash', () => {
  const { city, run } = street();
  const stream = trips(city, 0, every(2.5, 60));
  const drive = (edit: 'none' | 'speed' | 'flag' | 'stop') => {
    const plan = withBusPlan(city, [run()]);
    const { engine } = load(plan, stream);
    // The first step in which a car stops for the bus.
    const asks = () => {
      const call = engine.buses()[0]!.calls[1];
      return !!call && engine.timeS > call.readyS + cooperativeYieldS + 1;
    };
    while (!asks()) engine.step();
    expect(engine.buses()[0]!.calls[1]!.departS).toBeNaN();
    const next = structuredClone(plan);
    next.version++;
    if (edit === 'speed') Object.values(next.roads)[0]!.speedLimitMps = 10;
    if (edit === 'flag') next.transit.stops['sp:101']!.letOut = false;
    if (edit === 'stop') {
      const { at } = next.transit.stops['sp:101']!;
      if (at.kind === 'road') at.positionM = 500;
    }
    if (edit !== 'none') {
      expect(engine.patch(setup(next))).toMatchObject({ relocated: 0, stranded: 0 });
      const { trips: t } = engine.metrics();
      expect(Object.values(t).reduce((a, b) => a + b)).toBe(60);
    }
    finish(engine, 61);
    return [waitS(engine), engine.stateHash()];
  };
  for (const edit of ['speed', 'flag', 'stop'] as const) expect(drive(edit)).toEqual(drive(edit));
  expect(drive('speed')[0]).toBeLessThan(15);
  expect(drive('flag')[0]).toBeGreaterThan(80); // no driver lets it out any more
  expect(drive('none')[0]).toBeLessThan(15);
});
