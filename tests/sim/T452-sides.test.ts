import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { operatingCrossing } from '../../src/fixtures/operating-crossings';
import { transitTown } from '../../src/fixtures/transit-plan';
import type { City, DrivingSide, TripRequest } from '../../src/schema';
import { VehiclePoses } from '../../src/render/vehicle-pose';
import { createEngine } from '../../src/sim/engine';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { CROSSING_CLOSED } from '../../src/sim/types';
import { OFF_LANE } from '../../src/sim/vehicle';
import { limit } from '../timeouts';
import {
  busRecords,
  finished,
  withBusPlan,
  type BusCall,
  type BusRun,
  onLanes,
} from './bus-fixtures';
import { sampleConflictZones } from './conflict-zone-safety';
import { scenario, setup } from './fixtures';

const busM = DEFAULT_SIM_PARAMS.vehicleClasses.bus.lengthM;
const carM = DEFAULT_SIM_PARAMS.vehicleClasses.car.lengthM;

function load(city: City, trips: TripRequest[] = [], startS = 100) {
  const compiled = setup(city);
  const engine = onLanes(createEngine(), compiled);
  engine.load({
    compiled,
    scenario: { ...scenario(), startS, endS: startS + 7200 },
    trips,
    params: { idm: { ...DEFAULT_SIM_PARAMS.idm, desiredSpeedSd: 0 } },
    busService: true,
    debugLaneOrder: true,
  });
  return { engine, compiled };
}

/** A street of two lanes eastwards, the kerb lane on the driving side; a bus line calls there. */
function street(side: DrivingSide) {
  const { city, node, road } = buildCity('Sides', 1);
  city.drivingSide = side;
  const main = road(node(0, 0), node(1000, 0), { lanes: 2 });
  const kerb = side === 'right' ? 1 : 0;
  const run = (stop: Partial<BusCall>): BusRun => ({
    id: 'bus',
    departS: 120,
    start: { laneId: `${main.id}#${kerb}`, positionM: 60 },
    stops: [{ laneId: `${main.id}#${kerb}`, positionM: 300, dwellS: 20, bay: 'layby', ...stop }],
    exit: { laneId: `${main.id}#${kerb}`, positionM: 800 },
  });
  return { city, run, inner: `${main.id}#${1 - kerb}` };
}

test('T452 left hand: kerb lane, bay and pull-out mirror', () => {
  const observed = (['right', 'left'] as const).map((side) => {
    const { city, run, inner } = street(side);
    const { engine, compiled } = load(withBusPlan(city, [run({})]));
    const lane = compiled.lanes[compiled.index.lane.get(run({}).stops[0]!.laneId)!]!;
    let bay = 0;
    const lateral: number[] = [];
    while (finished(engine) < 1 && engine.timeS < 400) {
      engine.step();
      const snapshot = engine.snapshot();
      if (!snapshot.count) continue;
      if (snapshot.lane[0] === OFF_LANE && snapshot.x[0]! > 200)
        bay = snapshot.y[0]! - lane.polyline[0]!.y;
      if (snapshot.x[0]! > 200) lateral.push(snapshot.lateralM[0]!);
    }
    expect(busRecords(engine)[0]!.calls).toMatchObject([{ inBay: true }]);

    // In the other lane there is no kerb: it dwells where it is.
    const middle = load(withBusPlan(city, [run({ laneId: inner })])).engine;
    while (finished(middle) < 1 && middle.timeS < 400) middle.step();
    expect(busRecords(middle)[0]!.calls).toMatchObject([{ inBay: false }]);
    const [low, high] = [Math.min(...lateral), Math.max(...lateral)];
    return { bay, width: lane.widthM, low, high, calls: busRecords(engine)[0]!.calls };
  });
  const [right, left] = observed;
  expect(right!.bay).toBeCloseTo(right!.width, 4); // south of an eastbound lane, its right
  expect(left!.bay).toBeCloseTo(-left!.width, 4);
  expect([left!.low, left!.high]).toEqual([
    expect.closeTo(-right!.high, 6),
    expect.closeTo(-right!.low, 6),
  ]);
  expect(right!.high).toBeGreaterThan(2.5);
  expect(left!.calls).toEqual(right!.calls);
});

test(
  'T452 left hand: the fixture town drives its lines, as right hand does',
  () => {
    for (const side of ['right', 'left'] as const) {
      const { city } = transitTown(side);
      const { engine, compiled } = load(city, [], 6.9 * 3600);
      while (engine.timeS < 7.9 * 3600) {
        engine.step();
        if (Math.round(engine.timeS * 10) % 10 === 0) sampleConflictZones(engine, compiled);
      }
      const { ledger, skipped, detours } = engine.metrics().buses!;
      expect(ledger.done).toBeGreaterThan(8);
      expect(skipped).toEqual({});
      expect(detours).toEqual({});
      expect(engine.metrics().respawns).toBe(0);
    }
  },
  limit(60_000),
);

test(
  'T452 a bus clears a junction group and a rail crossing before it dwells',
  () => {
    const { city, node, road } = buildCity('Group', 1);
    const [a, b] = [node(200, 0), node(220, 0)];
    const entry = road(node(0, 0), a);
    const inner = road(a, b);
    const exit = road(b, node(500, 0));
    road(node(200, 150), a);
    city.junctionGroups = {
      'jg:100': {
        id: 'jg:100',
        nodes: [a.id, b.id],
        innerRoads: [inner.id],
        signal: null,
        provenance: { source: 'authored' },
      },
    };
    const { engine, compiled } = load(
      withBusPlan(city, [
        {
          id: 'bus',
          departS: 120,
          start: { laneId: `${entry.id}#0`, positionM: 60 },
          stops: [{ laneId: `${exit.id}#0`, positionM: 4, dwellS: 30, bay: 'lane' }],
          exit: { laneId: `${exit.id}#0`, positionM: 200 },
        },
      ]),
    );
    let dwelt = 0;
    while (finished(engine) < 1 && engine.timeS < 400) {
      engine.step();
      const bus = engine.inspect(1);
      if (bus?.state !== 'queued_destination' || !busRecords(engine)[0]!.calls.length) continue;
      dwelt += 0.1;
      expect(compiled.roads[compiled.lanes[bus.lane]!.road]!.id).toBe(exit.id);
      expect(bus.positionM - busM).toBeGreaterThanOrEqual(-1e-6);
    }
    expect(dwelt).toBeGreaterThan(29);

    // A stop 1 m past a tram crossing, a dwell of 400 s, and cars behind.
    const crossing = operatingCrossing('tram');
    const [forward] = Object.values(crossing.roads);
    const [homes, work] = Object.values(crossing.places);
    for (const place of [homes!, work!]) Object.assign(place, { population: 0, jobs: 0 });
    homes!.kind = 'gateway';
    work!.kind = 'gateway';
    const laneId = `${forward!.id}#0`;
    const bare = setup(crossing);
    const span = bare.rail!.facilities![0]!.spans!.find(
      ({ segment }) => segment === bare.index.lane.get(laneId),
    )!;
    const plan = withBusPlan(crossing, [
      {
        id: 'bus',
        departS: 120,
        start: { laneId, positionM: 60 },
        stops: [{ laneId, positionM: span.toM + 1, dwellS: 400, bay: 'lane' }],
        exit: { laneId, positionM: 700 },
      },
    ]);
    const cars = Array.from({ length: 8 }, (_, i): TripRequest => ({
      id: `car:${i}`,
      personId: null,
      originPlaceId: homes!.id,
      destinationPlaceId: work!.id,
      departS: 118 + 2 * i,
      mode: 'car',
      vehicleClass: 'car',
      purpose: 'private',
      legs: [],
    }));
    const rail = load(plan, cars);
    let closedS = 0;
    while (finished(rail.engine) < 9 && rail.engine.timeS < 1500) {
      rail.engine.step();
      const snapshot = rail.engine.snapshot();
      if (snapshot.rail!.crossings[0] === CROSSING_CLOSED) closedS += 0.1;
      for (let i = 0; i < snapshot.count; i++) {
        const id = snapshot.id[i]!;
        const { positionM, lane, speedMps } = rail.engine.inspect(id)!;
        if (lane !== span.segment || speedMps > 0) continue;
        const lengthM = id === 9 ? busM : carM;
        // Nobody stands on the tracks: not the bus, not the queue behind it.
        expect(positionM < span.fromM || positionM - lengthM >= span.toM - 1e-6).toBe(true);
      }
    }
    expect(closedS).toBeGreaterThan(20); // trams ran through the dwell
    expect(busRecords(rail.engine)[0]!.calls).toHaveLength(1);
    expect(finished(rail.engine)).toBe(9);
    expect(rail.engine.metrics().respawns).toBe(0);
  },
  limit(60_000),
);

test('T452 a bus that slides into a bay and out of it is drawn on its way there', () => {
  for (const side of ['right', 'left'] as const) {
    const { city, run } = street(side);
    const { engine, compiled } = load(withBusPlan(city, [run({})]));
    const poses = new VehiclePoses();
    poses.setGeometry(compiled, 3);
    const offsets: number[] = [];
    while (finished(engine) < 1 && engine.timeS < 400) {
      engine.step();
      const snapshot = engine.snapshot();
      poses.update(snapshot);
      if (snapshot.count && snapshot.lateralM[0] !== 0)
        offsets.push(poses.snapshotPose(0, 0, { x: 0, y: 0, heading: 0 }).y - snapshot.y[0]!);
    }
    const far = side === 'right' ? Math.max(...offsets) : Math.min(...offsets);
    expect(Math.abs(far)).toBeGreaterThan(2.5);
    expect(offsets.every((y) => Math.sign(y) !== -Math.sign(far))).toBe(true);
  }
});
