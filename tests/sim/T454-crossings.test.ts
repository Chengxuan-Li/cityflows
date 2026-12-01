import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { operatingCrossing } from '../../src/fixtures/operating-crossings';
import { longStanding, trainDefaults, type TrainKind } from '../../src/network/trains';
import { railTimetable } from '../../src/network/trams';
import { createEngine } from '../../src/sim/engine';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { createRailCrossings, CROSSING_CLOSED, CROSSING_OPEN } from '../../src/sim/rail-crossings';
import { crossingWarningS } from '../../src/sim/trains/crossings';
import { createVehicleProfiles, createVehicles, DRIVING } from '../../src/sim/vehicle';
import type { City } from '../../src/schema';
import { scenario, setup, trips } from './fixtures';

const params = { ...DEFAULT_SIM_PARAMS, trains: 'stateful' as const };

/** One road over the track at every `ys` metre, the track from `fromY` to 1,000 m, 10 m/s. */
function line(kind: 'rail' | 'tram', fromY: number, ys: number[], stops: number[] = []): City {
  const { city, node, road } = buildCity('A line over roads', 454);
  const { rail } = operatingCrossing(kind);
  const template = rail!.tracks['rt:1']!;
  rail!.nodes = {};
  rail!.tracks = {};
  // A plain node 40 m past every crossing: a block can end there.
  const points = [fromY, ...ys.flatMap((y) => [y, y + 40]), 1000].filter(
    (y, i, all) => all.indexOf(y) === i,
  );
  points.sort((a, b) => a - b);
  points.forEach((y, i) => {
    const crossing = ys.includes(y);
    if (crossing) {
      const r = road(node(-400, y), node(400, y));
      r.provenance = { source: 'generated', osmIds: [i + 10] };
    }
    rail!.nodes[`rn:${i}`] = {
      id: `rn:${i}`,
      pos: { x: 0, y },
      kind: crossing ? 'level_crossing' : 'plain',
      layer: 0,
      ...(crossing && { crossing: { kind, roadOsmIds: [i + 10] } }),
    };
    if (i)
      rail!.tracks[`rt:${i}`] = {
        ...template,
        id: `rt:${i}`,
        from: `rn:${i - 1}`,
        to: `rn:${i}`,
        line: [
          { x: 0, y: points[i - 1]! },
          { x: 0, y },
        ],
      };
  });
  stops.forEach((y, i) => {
    const at = points.findIndex((p) => p > y);
    rail!.platforms[`rp:${i}`] = {
      id: `rp:${i}`,
      shape: { kind: 'point', pos: { x: 3, y } },
      name: `Halt ${i}`,
      station: 'p:1',
      mode: kind,
      layer: 0,
      tracks: [`rt:${at}`],
    };
  });
  city.rail = rail;
  return city;
}

function run(city: City, departures: number[], startS = 0) {
  const compiled = setup(city);
  const table = railTimetable(compiled.rail!);
  expect(table.routes).toHaveLength(1);
  table.departures = departures.map((timeS) => ({ route: 0, timeS, requestedS: timeS }));
  // One of each departure: no second cycle within the test.
  table.periodS = 100_000;
  const facilities = compiled.rail!.facilities!;
  const vehicles = createVehicles(1, compiled.lanes.length, compiled.movements.length);
  vehicles.state[0] = DRIVING;
  const control = createRailCrossings(compiled, vehicles, params, startS, () => false)!;
  const profiles = createVehicleProfiles(params);
  const route = table.routes[0]!;
  const half = trainDefaults[route.kind].lengthM / 2;
  const kind: TrainKind = route.kind;
  /** The crossing at a road, by the order of the roads along the track. */
  const facility = (i: number) => {
    const at = (f: number) =>
      Math.min(
        ...facilities[f]!.railSpans!.flatMap((span) =>
          route.sections.filter((s) => s.track === span.track).map((s) => s.startM + span.fromM),
        ),
      );
    const f = facilities.map((_, f) => f).sort((a, b) => at(a) - at(b))[i]!;
    return {
      f,
      fromM: at(f),
      warningS: crossingWarningS(compiled, facilities[f]!, profiles),
      span: facilities[f]!.spans!.find((s) => s.segment >= 0)!,
    };
  };
  let tick = 0;
  const state = {
    control,
    vehicles,
    facility,
    half,
    kind,
    timeS: startS,
    /** Steps until `untilS`; `each` sees the state after every step. */
    to(untilS: number, each?: (crossings: Uint8Array, noses: Map<string, number>) => void) {
      while (state.timeS < untilS - 1e-6) {
        control.step(startS + tick * 0.1);
        state.timeS = startS + ++tick * 0.1;
        if (!each) continue;
        const { crossings, trains } = control.snapshot();
        each(
          crossings,
          new Map(trains.map((t) => [t.id.split('/')[1]!, t.positionM + half] as const)),
        );
      }
    },
    /** A car on a crossing's band, or away from every crossing. */
    car(on: ReturnType<typeof facility> | null) {
      if (vehicles.lane[0] !== -1 && vehicles.position[0]! > 0) vehicles.remove(0);
      const span = on?.span ?? facility(0).span;
      vehicles.insert(0, span.segment, on ? (span.fromM + span.toM) / 2 : span.toM + 100);
    },
  };
  return state;
}

/** When a crossing left open, closed, opened again, and when a nose came to it. */
function watch(s: ReturnType<typeof run>, f: number, fromM: number, untilS: number, train = '0') {
  const seen = { warnedS: NaN, closedS: NaN, openedS: NaN, noseS: NaN };
  s.to(untilS, (crossings, noses) => {
    const state = crossings[f];
    if (state !== CROSSING_OPEN && Number.isNaN(seen.warnedS)) seen.warnedS = s.timeS;
    if (state === CROSSING_CLOSED && Number.isNaN(seen.closedS)) seen.closedS = s.timeS;
    if (state === CROSSING_OPEN && !Number.isNaN(seen.closedS) && Number.isNaN(seen.openedS))
      seen.openedS = s.timeS;
    if ((noses.get(train) ?? 0) >= fromM && Number.isNaN(seen.noseS)) seen.noseS = s.timeS;
  });
  return seen;
}

test('T454 a late train closes its crossing when it comes, not when due', () => {
  const load = () => run(line('rail', -1000, [0], [-500]), [0]);
  const onTime = load();
  const { f, fromM, warningS } = onTime.facility(0);
  const plan = watch(onTime, f, fromM, 400);
  expect(plan.noseS - plan.warnedS).toBeGreaterThan(warningS - 0.15);
  expect(plan.noseS - plan.warnedS).toBeLessThan(warningS + 0.5);
  expect(plan.closedS - plan.warnedS).toBeCloseTo(3, 1);
  const late = load();
  const { trains } = late.control.trains!;
  while (Number.isNaN(trains.runs[0]!.leaveS)) late.to(late.timeS + 0.1);
  trains.holdUntil(0, trains.runs[0]!.leaveS + 100);
  const real = watch(late, f, fromM, 400);
  expect(trains.runs[0]!.delayS).toBeGreaterThan(99);
  // 100 s later in all: open while the train was due, and the same warning.
  for (const key of ['warnedS', 'closedS', 'noseS', 'openedS'] as const)
    expect(Math.abs(real[key] - plan[key] - 100)).toBeLessThan(0.25);
  expect(real.warnedS).toBeGreaterThan(plan.openedS);
});

test('T454 a car on the band holds the train, which brakes for it and goes on behind it', () => {
  const s = run(line('rail', -1000, [0]), [0]);
  const { f, fromM, warningS } = s.facility(0);
  s.car(s.facility(0));
  let last = NaN,
    lastSpeed = NaN,
    hardest = 0;
  s.to(200, (_, noses) => {
    const nose = noses.get('0');
    if (nose === undefined) return;
    const speed = (nose - last) / 0.1;
    if (speed >= 0 && lastSpeed > 0) hardest = Math.max(hardest, (lastSpeed - speed) / 0.1);
    [last, lastSpeed] = [nose, speed];
    expect(nose).toBeLessThan(fromM - 4.9);
  });
  expect(last).toBeGreaterThan(fromM - 5.5);
  expect(hardest).toBeLessThan(trainDefaults.accelerationMps2 + 0.05);
  const held = s.control.snapshot();
  expect(held.trains[0]!.speedMps).toBe(0);
  expect(held.crossings[f]).toBe(CROSSING_CLOSED);
  expect(held.railReady[f]).toBe(0);
  expect(held.runs![0]!.held).toMatchObject({ cause: 'crossing', by: null });
  expect(held.runs![0]!.held!.at).toEqual(expect.arrayContaining(['rn:1']));
  expect(s.control.services()![0]!.held).toBe(true);
  s.car(null);
  // The road has had its warning: it goes at once, and the road stays closed behind it.
  const after = watch(s, f, fromM, 300);
  expect(after.noseS).toBeLessThan(205);
  expect(after.noseS - 200).toBeLessThan(warningS);
  expect(after.openedS).toBeGreaterThan(after.noseS + (2 * s.half) / 10);
});

test('T454 a train from the map edge gives the full warning', () => {
  // The crossing is 30 m from the edge, nearer than the warning; a car at the next one holds the
  // first train in the block between.
  for (const heldS of [0, 90]) {
    const s = run(line('tram', -30, [0, 100]), [20, 80]);
    const near = s.facility(0),
      far = s.facility(1);
    if (heldS) s.car(far);
    const first = watch(s, near.f, near.fromM, 40, '20');
    expect(first.noseS - first.warnedS).toBeGreaterThan(near.warningS - 0.15);
    expect(first.noseS - first.warnedS).toBeLessThan(near.warningS + 0.5);
    if (!heldS) continue;
    // The second one waits outside for the tracks of the first; the crossing stays open meanwhile.
    s.to(300);
    const waiting = s.control.snapshot().runs!.find((r) => r.id.includes('/80/'))!;
    expect(waiting).toMatchObject({ outside: true });
    expect(waiting.held!.cause).toBe('block');
    expect(s.control.snapshot().crossings[near.f]).toBe(CROSSING_OPEN);
    s.car(null);
    const second = watch(s, near.f, near.fromM, 600, '80');
    expect(second.noseS - second.warnedS).toBeGreaterThan(near.warningS - 0.15);
    expect(second.noseS - second.warnedS).toBeLessThan(near.warningS + 4);
  }
});

test('T454 train and car never wait for each other', () => {
  // Two crossings 100 m apart, under one train at once. A car stands on the second behind others that
  // wait at the first: the train stands before both, and the first one opens for them.
  const s = run(line('rail', -1000, [0, 100]), [0]);
  const [first, second] = [s.facility(0), s.facility(1)];
  s.car(second);
  let opened = 0;
  s.to(300, (crossings, noses) => {
    expect(noses.get('0') ?? 0).toBeLessThan(first.fromM - 4.9);
    if (s.timeS > 150) {
      opened += Number(crossings[first.f] === CROSSING_OPEN);
      expect(crossings[second.f]).toBe(CROSSING_CLOSED);
    }
  });
  expect(opened).toBeGreaterThan(1450);
  s.car(null);
  const after = watch(s, first.f, first.fromM, 400);
  expect(after.noseS - after.warnedS).toBeGreaterThan(first.warningS - 0.15);
  expect(after.noseS).toBeLessThan(300 + first.warningS + 5);
});

test('T454 an hour of cars and trains over one crossing: every car and train goes through', () => {
  const city = operatingCrossing('rail');
  // A train every five minutes.
  const compiled = setup(city),
    table = railTimetable(compiled.rail!);
  table.periodS = 300;
  table.departures = [{ route: 0, timeS: 0, requestedS: 0 }];
  const engine = createEngine();
  engine.load({
    compiled,
    trips: trips(city, 300, 6),
    scenario: { ...scenario(), endS: 3700 },
    params: { trains: 'stateful' },
  });
  const gone = new Set<string>();
  let worstS = 0,
    closedS = 0;
  while (engine.timeS < 3700) {
    engine.step(10);
    const { trains, runs, crossings } = engine.snapshot().rail!;
    for (const t of trains) gone.add(t.id);
    for (const r of runs!) worstS = Math.max(worstS, r.delayS);
    closedS += Number(crossings[0] === CROSSING_CLOSED);
    expect(longStanding(runs!, engine.timeS)).toEqual([]);
  }
  expect(engine.metrics().trips).toMatchObject({ completed: 300, failed: 0, driving: 0 });
  expect(gone.size).toBeGreaterThanOrEqual(12);
  // A car still on the band when a train asks makes it ease off, no more.
  expect(worstS).toBeLessThan(20);
  expect(closedS).toBeGreaterThan(12 * 30);
  expect(closedS).toBeLessThan(12 * 50);
});

test('T454 a crossing one train is on stays closed while the next waits short of the one before', () => {
  const s = run(line('tram', -1000, [0, 60]), [0, 40]);
  const [first, second] = [s.facility(0), s.facility(1)];
  let over = 0;
  s.to(300, (crossings, noses) => {
    const a = noses.get('0') ?? 0;
    // The car comes when the first tram has left the first crossing.
    if (a - 2 * s.half > first.fromM + 20 && s.vehicles.lane[0] === -1) s.car(first);
    if (a >= second.fromM && a - 2 * s.half <= second.fromM + 5) {
      over++;
      expect(crossings[second.f]).toBe(CROSSING_CLOSED);
    }
    const b = noses.get('40');
    if (b !== undefined && s.timeS > 250) {
      expect(b).toBeLessThan(first.fromM);
      expect(crossings[first.f]).toBe(CROSSING_CLOSED);
      expect(crossings[second.f]).toBe(CROSSING_OPEN);
    }
  });
  expect(over).toBeGreaterThan(30);
});

test('T454 a train that could not clear a crossing waits short of it, and it opens', () => {
  // The first tram stands at a stop past the block that ends 40 m behind the crossing: the second
  // would stand with its tail on the crossing.
  const s = run(line('rail', -1000, [0], [300]), [0, 80]);
  const { f, fromM, warningS } = s.facility(0);
  const { trains } = s.control.trains!;
  while (Number.isNaN(trains.runs[0]!.leaveS)) s.to(s.timeS + 0.1);
  trains.holdUntil(0, 400);
  s.to(400, (crossings, noses) => {
    expect(noses.get('80') ?? 0).toBeLessThan(fromM);
    if (s.timeS > 250) expect(crossings[f]).toBe(CROSSING_OPEN);
  });
  expect(s.control.snapshot().runs![1]!.held).toMatchObject({ cause: 'block' });
  const after = watch(s, f, fromM, 700, '80');
  expect(after.noseS - after.warnedS).toBeGreaterThan(warningS - 0.15);
  expect(after.openedS).toBeGreaterThan(after.noseS);
});

test('T454 a train standing 1,800 s is reported by name and cause, and stays where it is', () => {
  const s = run(line('tram', -1000, [0]), [0]);
  s.car(s.facility(0));
  s.to(1700);
  expect(longStanding(s.control.status()!, s.timeS)).toEqual([]);
  const { positionM } = s.control.snapshot().trains[0]!;
  s.to(2100);
  expect(longStanding(s.control.status()!, s.timeS)).toMatchObject([
    { id: 'tram:rn:0>rn:3/0/0', outside: false, held: { cause: 'crossing', at: ['rn:1'] } },
  ]);
  expect(s.control.snapshot().trains[0]!.positionM).toBe(positionM);
});
