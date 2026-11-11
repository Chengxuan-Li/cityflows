import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { isDroppedLane } from '../../src/network/lane-drop';
import { createRouteProvider } from '../../src/routing';
import type { PlaceId, TripRequest } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { createIntersections } from '../../src/sim/intersection';
import { createLaneChanges } from '../../src/sim/lane-change';
import { simParamsSchema } from '../../src/schema/demand.schema';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { createVehicles, DRIVING } from '../../src/sim/vehicle';
import { sampleConflictZones } from './conflict-zone-safety';
import { scenario, setup } from './fixtures';

function originPlatoon(blockedFront = false, blockedOrigins = 1, stationaryFollower = false) {
  const { city, node, road, place } = buildCity('Queued origin beside a platoon', 130);
  const junction = node(1000, 0),
    street = road(node(0, 0), junction, { speedKmh: 30 }),
    onward = road(junction, node(1300, 0), { speedKmh: 30 });
  place('Destination', 'gateway', junction.pos, [
    { road: onward, positionM: 250, direction: 'in' },
  ]);
  const destination = Object.values(city.places).at(-1)!.id;
  const trips: TripRequest[] = [];
  const add = (positionM: number, departS: number, goal = destination) => {
    place(`Origin ${trips.length}`, 'gateway', junction.pos, [
      { road: street, positionM, direction: 'out' },
    ]);
    trips.push({
      id: `origin:${trips.length}`,
      personId: null,
      originPlaceId: Object.values(city.places).at(-1)!.id,
      destinationPlaceId: goal,
      departS,
      mode: 'car',
      vehicleClass: 'car',
      purpose: 'through',
      legs: [],
    });
  };
  if (blockedFront) {
    place('Closed', 'gateway', junction.pos, [{ road: street, positionM: 965, direction: 'in' }]);
    const closed = Object.values(city.places).at(-1)!;
    closed.capacity = 0;
    add(965, 100, closed.id);
    add(stationaryFollower ? 947.5 : 5, stationaryFollower ? 103 : 100);
  } else for (let i = 0; i < 24; i++) add(5 + 13 * i, 100);
  for (let i = 0; i < (blockedFront ? blockedOrigins : 1); i++)
    add(960, stationaryFollower ? 100 : 210);
  const compiled = setup(city),
    subject = trips.length;
  function run(originYieldS: number, originYieldAfterS = 3) {
    const engine = createEngine();
    engine.load({
      compiled,
      trips,
      scenario: scenario(130),
      params: {
        originYieldS,
        originYieldAfterS,
        idm: { ...DEFAULT_SIM_PARAMS.idm, desiredSpeedSd: 0 },
        gridlock: { respawnS: 1e6, fadeS: 5, maxRespawns: 3 },
        maxReplans: 0,
      },
    });
    let prefixHash: number | undefined,
      maxBraking = 0,
      paused = false;
    const speeds = new Map<number, number>();
    for (let step = 0; step < 2800; step++) {
      engine.step();
      if (engine.timeS === 250) prefixHash = engine.stateHash();
      const snap = engine.snapshot();
      for (let i = 0; i < snap.count; i++) {
        const id = snap.id[i]!,
          before = speeds.get(id),
          speed = snap.speed[i]!;
        if (before !== undefined) maxBraking = Math.max(maxBraking, (before - speed) / 0.1);
        speeds.set(id, speed);
      }
      const follower = blockedFront && engine.inspect(2)!;
      if (
        follower &&
        follower.speedMps < 1 &&
        follower.positionM > 946.5 &&
        follower.positionM <= 947.5
      )
        paused = true;
    }
    return {
      engine,
      departedS: engine.inspect(subject)!.departedS!,
      maxBraking,
      paused,
      prefixHash,
    };
  }
  return { run, subject };
}

test('T66 a ready queued origin gets a safe gap in a passing platoon', () => {
  const { run, subject } = originPlatoon();
  const cooperative = run(10),
    unassisted = run(0);
  expect(cooperative.departedS).toBeLessThanOrEqual(223);
  expect(unassisted.departedS - cooperative.departedS).toBeGreaterThan(10);
  expect(cooperative.maxBraking).toBeLessThanOrEqual(DEFAULT_SIM_PARAMS.mobil.safeDecelMps2 + 1e-8);
  expect(cooperative.engine.inspect(subject)).toMatchObject({ state: 'completed', respawns: 0 });
});

test('T66 an unavailable front gap never forces admission or holds a follower forever', () => {
  const { run, subject } = originPlatoon(true);
  const result = run(10);
  expect(result.paused).toBe(true);
  expect(result.engine.inspect(subject)!.state).toBe('queued_origin');
  expect(result.engine.inspect(2)!.positionM).toBeGreaterThan(953);
  expect(result.maxBraking).toBeLessThanOrEqual(DEFAULT_SIM_PARAMS.mobil.safeDecelMps2 + 1e-8);
});

test('T66 saved simulations default the bounded origin hold and reject a negative bound', () => {
  expect(simParamsSchema.parse({}).originYieldS).toBe(10);
  expect(simParamsSchema.safeParse({ originYieldS: -1 }).success).toBe(false);
  expect(simParamsSchema.parse({}).originYieldAfterS).toBe(45);
  expect(simParamsSchema.safeParse({ originYieldAfterS: -1 }).success).toBe(false);
});

test('T66 ordinary short origin waits preserve the passing traffic before starvation', () => {
  const { run } = originPlatoon();
  const delayed = run(10, 45),
    unassisted = run(0);
  expect(delayed.departedS).toBeGreaterThanOrEqual(255);
  expect(delayed.prefixHash).toBeDefined();
  expect(delayed.prefixHash).toBe(unassisted.prefixHash);
});

test('T66 blocked origins cannot chain indefinite pauses for the same follower', () => {
  const result = originPlatoon(true, 3, true).run(10);
  expect(result.paused).toBe(true);
  expect(result.engine.inspect(2)!.positionM).toBeGreaterThan(953);
});

test.each([20, 30])(
  'T66 an origin at %im does not delay a long follower clearing its junction',
  (originM) => {
    const { city, node, road, place } = buildCity('Origin beside a box exit', 130);
    const start = node(0, 0),
      end = node(80, 0),
      feeder = road(node(-100, 0), start),
      street = road(start, end),
      onward = road(end, node(200, 0));
    const initial = setup(city),
      feedStop = initial.lanes[initial.index.lane.get(`${feeder.id}#0`)!]!.stopM;
    const trips: TripRequest[] = [];
    const add = (
      from: typeof street,
      positionM: number,
      into: typeof street,
      atM: number,
      departS: number,
      vehicleClass: 'car' | 'truck',
      closed = false,
    ) => {
      place('Origin', 'gateway', start.pos, [{ road: from, positionM, direction: 'out' }]);
      const origin = Object.values(city.places).at(-1)!.id;
      place('Destination', 'gateway', end.pos, [{ road: into, positionM: atM, direction: 'in' }]);
      const destination = Object.values(city.places).at(-1)!;
      if (closed) destination.capacity = 0;
      trips.push({
        id: `box-origin:${trips.length}`,
        personId: null,
        originPlaceId: origin,
        destinationPlaceId: destination.id,
        departS,
        vehicleClass,
        mode: 'car',
        purpose: 'through',
        legs: [],
      });
    };
    add(street, originM, street, originM, 100, 'car', true);
    add(feeder, feedStop - 2, onward, 80, 103, 'truck');
    add(street, originM, onward, 80, 101, 'car');
    const compiled = setup(city),
      lane = compiled.index.lane.get(`${street.id}#0`)!;
    function run(originYieldS: number) {
      const engine = createEngine();
      engine.load({
        compiled,
        trips,
        scenario: scenario(130),
        params: {
          originYieldAfterS: 3,
          originYieldS,
          maxReplans: 0,
          idm: { ...DEFAULT_SIM_PARAMS.idm, desiredSpeedSd: 0 },
          gridlock: { respawnS: 1e6, fadeS: 5, maxRespawns: 3 },
        },
      });
      let clearedS = 0;
      for (let step = 0; step < 600; step++) {
        engine.step();
        const truck = engine.inspect(2);
        if (
          !clearedS &&
          truck &&
          truck.lane === lane &&
          truck.positionM >= DEFAULT_SIM_PARAMS.vehicleClasses.truck.lengthM
        )
          clearedS = engine.timeS;
        sampleConflictZones(engine, compiled);
      }
      expect(engine.inspect(3)!.state).toBe('queued_origin');
      return clearedS;
    }
    const unassisted = run(0),
      cooperative = run(10);
    expect(unassisted).toBeGreaterThan(103);
    expect(cooperative).toBe(unassisted);
  },
);

function ringFixture(count = 50, spacingS = 0.5) {
  const { city, node, road, place } = buildCity('Box ring', 1);
  const corners = [node(0, 0), node(80, 0), node(80, 80), node(0, 80)];
  corners.forEach((corner, i) => road(corner, corners[(i + 1) % 4]!));
  const origins: PlaceId[] = [],
    destinations: PlaceId[] = [];
  for (const [i, corner] of corners.entries()) {
    const outward = { x: (corner.pos.x - 40) * 3, y: (corner.pos.y - 40) * 3 };
    const feed = road(node(corner.pos.x + outward.x, corner.pos.y + outward.y), corner);
    const exit = road(corner, node(corner.pos.x - outward.y, corner.pos.y + outward.x));
    place(`Origin ${i}`, 'gateway', corner.pos, [{ road: feed, direction: 'out', positionM: 5 }]);
    origins.push(Object.values(city.places).at(-1)!.id);
    place(`Exit ${i}`, 'gateway', corner.pos, [{ road: exit, direction: 'in', positionM: 80 }]);
    destinations.push(Object.values(city.places).at(-1)!.id);
  }
  const compiled = setup(city);
  const trips = origins.flatMap((originPlaceId, i) =>
    Array.from({ length: count }, (_, j): TripRequest => ({
      id: `${i}:${j}`,
      personId: null,
      originPlaceId,
      destinationPlaceId: destinations[(i + 2) % 4]!,
      departS: 100 + j * spacingS,
      mode: 'car',
      vehicleClass: 'car',
      purpose: 'private',
      legs: [],
    })),
  );
  return { compiled, trips };
}

function loadRing(count = 50, spacingS = 0.5) {
  const fixture = ringFixture(count, spacingS),
    engine = createEngine();
  engine.load({
    ...fixture,
    scenario: scenario(),
    params: {
      // Recovery must not conceal a locked ring. Main stops at 25/200 completions.
      gridlock: { respawnS: 1e6, fadeS: 5, maxRespawns: 3 },
      maxReplans: 0,
    },
  });
  return { ...fixture, engine };
}

test('T66 the boxWaitS grant fallback never admits a stopped tail by its front alone', () => {
  const { compiled } = ringFixture(1);
  const movement = compiled.movements.find((m) => m.conflicts.length)!;
  const vehicles = createVehicles(2, compiled.lanes.length, compiled.movements.length);
  vehicles.insert(0, movement.fromLane, compiled.lanes[movement.fromLane]!.lengthM - 0.1);
  vehicles.insert(1, movement.toLane, 8);
  vehicles.stopped[0] = DEFAULT_SIM_PARAMS.intersection.boxWaitS + 1;
  const intersections = createIntersections(compiled, vehicles, DEFAULT_SIM_PARAMS);
  expect(intersections.blockedExit(0, movement)).toBe('box');
});

test('T66 a cooperative origin stop bounds an exit-tail progress prediction', () => {
  const { compiled } = ringFixture(1),
    movement = compiled.movements.find((m) => m.conflicts.length)!;
  movement.lengthM = 50;
  const vehicles = createVehicles(2, compiled.lanes.length, compiled.movements.length);
  vehicles.insert(0, movement.fromLane, compiled.lanes[movement.fromLane]!.lengthM - 0.1);
  vehicles.insert(1, movement.toLane, 6.5);
  vehicles.state.fill(DRIVING);
  vehicles.speedFactor.fill(1);
  vehicles.vclass[0] = 2; // A truck cannot fit behind the paused car.
  vehicles.speed[0] = 5;
  vehicles.speed[1] = 1;
  const intersections = createIntersections(compiled, vehicles, DEFAULT_SIM_PARAMS, undefined, {
    exitAcceleration: () => 1.5,
    exitStopM: (id) => (id === 1 ? 14 : Infinity),
  });
  expect(intersections.blockedExit(0, movement)).toBe('exit-full');
  const unbounded = createIntersections(compiled, vehicles, DEFAULT_SIM_PARAMS, undefined, {
    exitAcceleration: () => 1.5,
  });
  expect(unbounded.blockedExit(0, movement)).toBeNull();
});

test.each([1, 2])('T66 an origin stop also bounds %i trailing cars', (followers) => {
  const { compiled } = ringFixture(1),
    movement = compiled.movements.find((m) => m.conflicts.length)!;
  movement.lengthM = 100;
  const vehicles = createVehicles(followers + 2, compiled.lanes.length, compiled.movements.length);
  vehicles.insert(0, movement.fromLane, compiled.lanes[movement.fromLane]!.lengthM - 0.1);
  for (let id = 1; id <= followers + 1; id++)
    vehicles.insert(id, movement.toLane, id === 1 ? 1 : 1.5 + (id - 1) * 6.5);
  vehicles.state.fill(DRIVING);
  vehicles.speedFactor.fill(1);
  vehicles.speed[0] = 5;
  const options = { exitAcceleration: (id: number) => (id === 1 ? 0.54 : 1.5) };
  const unbounded = createIntersections(compiled, vehicles, DEFAULT_SIM_PARAMS, undefined, options);
  expect(unbounded.blockedExit(0, movement)).toBeNull();
  const bounded = createIntersections(compiled, vehicles, DEFAULT_SIM_PARAMS, undefined, {
    ...options,
    exitStopM: (id) => (id === followers + 1 ? 1.5 + followers * 6.5 : Infinity),
  });
  expect(bounded.blockedExit(0, movement)).toBe('exit-full');
});

test.each([
  { leaderSpeed: 0, leaderAcceleration: 0, blocked: true },
  { leaderSpeed: 3, leaderAcceleration: -3, blocked: true },
  { leaderSpeed: 5, leaderAcceleration: 0, blocked: false },
])(
  'T66 an exit tail cannot forecast through its leader: %j',
  ({ leaderSpeed, leaderAcceleration, blocked }) => {
    const { compiled } = ringFixture(1),
      movement = compiled.movements.find((m) => m.conflicts.length)!;
    movement.lengthM = 100;
    const vehicles = createVehicles(3, compiled.lanes.length, compiled.movements.length);
    vehicles.insert(0, movement.fromLane, compiled.lanes[movement.fromLane]!.lengthM - 0.1);
    vehicles.insert(1, movement.toLane, 1);
    vehicles.insert(2, movement.toLane, 8);
    vehicles.state.fill(DRIVING);
    vehicles.speedFactor.fill(1);
    vehicles.speed[0] = 5;
    vehicles.speed[2] = leaderSpeed;
    const intersections = createIntersections(compiled, vehicles, DEFAULT_SIM_PARAMS, undefined, {
      exitAcceleration: (id) => (id === 1 ? 0.54 : leaderAcceleration),
    });
    expect(intersections.blockedExit(0, movement)).toBe(blocked ? 'exit-full' : null);
  },
);

test('T66 a four-junction ring drains without gridlock recovery within ten minutes', () => {
  const { engine, compiled, trips } = loadRing();
  for (let step = 0; step < 6000; step++) {
    engine.step();
    sampleConflictZones(engine, compiled);
  }
  expect(engine.metrics().trips.completed).toBe(trips.length);
  expect(engine.metrics().respawns).toBe(0);
});

test('T66 an uncongested ring preserves main arrivals and their order', () => {
  const { engine, trips } = loadRing(1);
  const arrivals: number[] = [],
    times: number[] = [];
  for (let step = 0; step < 2000; step++) {
    engine.step();
    for (let id = 1; id <= trips.length; id++) {
      const detail = engine.inspect(id);
      if (detail?.state === 'completed' && !arrivals.includes(id)) {
        arrivals.push(id);
        times.push(detail.arrivedS!);
      }
    }
  }
  expect(arrivals).toEqual([2, 3, 4, 1]);
  expect(times).toEqual([144.1, 144.2, 144.7, 144.9]);
});

test('T66 the ring has the same state hash for the same seed', () => {
  const a = loadRing(10),
    b = loadRing(10);
  for (let step = 0; step < 2000; step++) {
    a.engine.step();
    b.engine.step();
    if (step % 100 === 0) expect(a.engine.stateHash()).toBe(b.engine.stateHash());
  }
});

test('T66 a head detours when entry stays full beyond the old grant fallback', () => {
  const { city, node, road, place } = buildCity('Full rear at entry', 1),
    junction = node(100, 0);
  const approach = road(node(0, 0), junction),
    exit = road(junction, node(250, 0), { lanes: 2 });
  const provenance = { source: 'authored' } as const;
  junction.turnRules = [
    { from: approach.id, to: exit.id, allowed: false, provenance },
    ...[0, 1].map((toLane) => ({
      from: approach.id,
      to: exit.id,
      fromLane: 0,
      toLane,
      allowed: true,
      provenance,
    })),
  ];
  const initial = setup(city),
    stop = initial.lanes[initial.index.lane.get(`${approach.id}#0`)!]!.stopM;
  place('Blocker', 'gateway', junction.pos, [{ road: exit, direction: 'out', positionM: 8 }]);
  place('Closed', 'gateway', junction.pos, [{ road: exit, direction: 'in', positionM: 8 }]);
  Object.values(city.places).at(-1)!.capacity = 0;
  place('Origin', 'gateway', junction.pos, [
    { road: approach, direction: 'out', positionM: stop - 2 },
  ]);
  place('Destination', 'gateway', junction.pos, [{ road: exit, direction: 'in', positionM: 120 }]);
  const places = Object.values(city.places),
    compiled = setup(city);
  const trips = [0, 2].map((p, i): TripRequest => ({
    id: `rear:${i}`,
    originPlaceId: places[p]!.id,
    destinationPlaceId: places[p + 1]!.id,
    personId: null,
    departS: 100 + i,
    mode: 'car',
    vehicleClass: 'car',
    purpose: 'private',
    legs: [],
  }));
  const engine = createEngine();
  engine.load({
    compiled,
    trips,
    scenario: scenario(),
    params: { headDetourS: 15, maxReplans: 0 },
  });
  engine.step(140);
  expect(engine.inspect(2)!.routeReason).toBe('initial');
  engine.step(500);
  expect(engine.inspect(2)).toMatchObject({
    state: 'completed',
    routeReason: 'missed_turn',
    respawns: 0,
  });
});

test('T66 another incoming path cannot reserve exit space before reaching it', () => {
  const { compiled } = ringFixture(1);
  const movement = compiled.movements.find((m) => compiled.lanes[m.toLane]!.in.length > 1)!;
  const other =
    compiled.movements[compiled.lanes[movement.toLane]!.in.find((idx) => idx !== movement.idx)!]!;
  other.lengthM = 200;
  const vehicles = createVehicles(2, compiled.lanes.length, compiled.movements.length);
  vehicles.insert(0, movement.fromLane, compiled.lanes[movement.fromLane]!.lengthM - 0.1);
  vehicles.insert(1, -other.idx - 1, 0);
  vehicles.speed[0] = 5;
  const intersections = createIntersections(compiled, vehicles, DEFAULT_SIM_PARAMS);
  expect(intersections.blockedExit(0, movement)).toBeNull();
});

test('T66 an in-flight car cannot promise clearance past its next red stop', () => {
  const { compiled } = ringFixture(1),
    movement = compiled.movements.find(
      (m) => m.conflicts.length && compiled.lanes[m.toLane]!.out.length,
    )!;
  const exit = compiled.lanes[movement.toLane]!,
    next = compiled.movements[exit.out[0]!]!;
  const node = compiled.nodes[next.node]!;
  node.control = 'signal';
  node.signal = {
    offsetS: -100,
    amberS: 2,
    allRedS: 0,
    cycleS: 24,
    phases: [
      { durationS: 10, movements: [next.idx], walk: [] },
      { durationS: 10, movements: [], walk: [] },
    ],
  };
  next.turnOnRed = false;
  exit.stopM = 8;
  const vehicles = createVehicles(2, compiled.lanes.length, compiled.movements.length);
  vehicles.insert(0, movement.fromLane, compiled.lanes[movement.fromLane]!.lengthM - 0.1);
  vehicles.insert(1, -movement.idx - 1, movement.lengthM - 1);
  vehicles.state.fill(DRIVING);
  vehicles.speedFactor.fill(1);
  vehicles.speed[1] = 5;
  vehicles.movement[0] = movement.idx;
  vehicles.movement[1] = movement.idx;
  vehicles.route[1] = {
    roads: [compiled.lanes[movement.fromLane]!.road, exit.road, compiled.lanes[next.toLane]!.road],
    movements: [movement.idx, next.idx],
    targetLanes: [[movement.fromLane], [exit.idx], [next.toLane]],
    costS: 1,
  };
  const intersections = createIntersections(compiled, vehicles, DEFAULT_SIM_PARAMS, undefined, {
    exitAcceleration: () => 1.5,
  });
  intersections.signals(113);
  expect(intersections.blockedExit(0, movement)).toBe('box');
  next.turnOnRed = true;
  intersections.grants[1] = movement.idx;
  intersections.redGrants[1] = 1;
  intersections.occupancy[movement.idx] = 1;
  expect(intersections.blockedExit(0, movement)).toBe('box');
  intersections.release(1);
  next.turnOnRed = false;
  vehicles.remove(1);
  vehicles.insert(1, exit.idx, 0);
  vehicles.movement[1] = next.idx;
  expect(intersections.blockedExit(0, movement)).toBe('exit-full');
});

test.each([
  { lanes: 2, decreasing: false, setback: 0 },
  { lanes: 3, decreasing: false, setback: 0 },
  { lanes: 3, decreasing: true, setback: 0 },
  { lanes: 3, decreasing: false, setback: 60 },
])(
  'T66 a $lanes-lane detour stays before remaining stop lines (decreasing=$decreasing, setback=$setback)',
  ({ lanes, decreasing, setback }) => {
    const { city, node, road, place } = buildCity('Head before short neighboring stop lines', 1),
      junction = node(100, 0);
    const approach = road(node(0, 0), junction, { lanes }),
      exit = road(junction, node(250, 0), { lanes });
    const provenance = { source: 'authored' } as const;
    junction.turnRules = [
      { from: approach.id, to: exit.id, allowed: false, provenance },
      ...Array.from({ length: lanes }, (_, fromLane) => ({
        from: approach.id,
        to: exit.id,
        fromLane,
        toLane: fromLane === lanes - 1 ? fromLane : 0,
        allowed: true,
        provenance,
      })),
    ];
    const initial = setup(city),
      originalStop = initial.lanes[initial.index.lane.get(`${approach.id}#0`)!]!.stopM,
      stop = originalStop - setback - (decreasing ? 3 : 0);
    place('Blocker', 'gateway', junction.pos, [{ road: exit, direction: 'out', positionM: 8 }]);
    place('Closed', 'gateway', junction.pos, [{ road: exit, direction: 'in', positionM: 8 }]);
    Object.values(city.places).at(-1)!.capacity = 0;
    place('Origin', 'gateway', junction.pos, [
      { road: approach, direction: 'out', positionM: stop - 2 },
    ]);
    place('Destination', 'gateway', junction.pos, [
      { road: exit, direction: 'in', positionM: 120 },
    ]);
    const places = Object.values(city.places),
      compiled = setup(city);
    const approachRoad = compiled.roads[compiled.index.road.get(approach.id)!]!;
    compiled.lanes[approachRoad.lanes[0]!]!.stopM = stop;
    for (const [i, lane] of approachRoad.lanes.slice(1).entries())
      compiled.lanes[lane]!.stopM =
        decreasing && i === 0 ? originalStop : stop - (decreasing ? 1.5 : 1);
    const trips = [0, 2].map((p, i): TripRequest => ({
      id: `short-stop:${i}`,
      originPlaceId: places[p]!.id,
      destinationPlaceId: places[p + 1]!.id,
      personId: null,
      departS: 100 + i,
      mode: 'car',
      vehicleClass: 'car',
      purpose: 'private',
      legs: [],
    }));
    const engine = createEngine();
    engine.load({
      compiled,
      trips,
      scenario: scenario(),
      params: { headDetourS: 15, maxReplans: 0 },
    });
    engine.step(140);
    expect(engine.inspect(2)!.positionM).toBeLessThanOrEqual(stop - 1);
    let previousLane = engine.inspect(2)!.lane;
    for (let i = 0; i < 1000; i++) {
      engine.step();
      const detail = engine.inspect(2)!;
      const lane = compiled.lanes[detail.lane];
      if (detail.lane !== previousLane && lane?.road === approachRoad.idx)
        expect(detail.positionM).toBeLessThanOrEqual(lane.stopM + 1e-8);
      previousLane = detail.lane;
      sampleConflictZones(engine, compiled);
    }
    expect(engine.inspect(2)).toMatchObject({
      state: 'completed',
      routeReason: 'missed_turn',
      respawns: 0,
    });
  },
);

test.each([false, true])(
  'T66 a head circuit must bypass its blocked movement (useful=%s)',
  (useful) => {
    const { city, node, road, place } = buildCity('Head circuit', 130);
    const start = node(0, 0),
      junction = node(100, 0),
      corner = node(100, 100),
      approach = road(start, junction, { lanes: useful ? 2 : 1 }),
      exit = road(junction, node(250, 0), { lanes: useful ? 2 : 1 }),
      detour = road(junction, corner),
      returning = road(corner, start);
    for (const n of [start, junction, corner]) n.control = 'yield';
    const provenance = { source: 'authored' } as const;
    junction.turnRules = [
      { from: approach.id, to: exit.id, allowed: false, provenance },
      ...Array.from({ length: useful ? 2 : 1 }, (_, lane) => ({
        from: approach.id,
        to: exit.id,
        fromLane: lane,
        toLane: lane,
        allowed: true,
        provenance,
      })),
      { from: approach.id, to: detour.id, allowed: false, provenance },
      { from: approach.id, to: detour.id, fromLane: 0, toLane: 0, allowed: true, provenance },
    ];
    start.turnRules = [
      { from: returning.id, to: approach.id, allowed: false, provenance },
      {
        from: returning.id,
        to: approach.id,
        fromLane: 0,
        toLane: useful ? 1 : 0,
        allowed: true,
        provenance,
      },
    ];
    const initial = setup(city),
      front = initial.lanes[initial.index.lane.get(`${approach.id}#0`)!]!.stopM - 2;
    place('Blocker', 'gateway', junction.pos, [{ road: exit, direction: 'out', positionM: 8 }]);
    place('Closed', 'gateway', junction.pos, [{ road: exit, direction: 'in', positionM: 8 }]);
    const closed = Object.values(city.places).at(-1)!;
    closed.capacity = 0;
    place('Head', 'gateway', junction.pos, [
      { road: approach, direction: 'out', positionM: front },
    ]);
    place('Destination', 'gateway', junction.pos, [
      {
        road: exit,
        direction: 'in',
        positionM: 120,
        lane: useful ? 1 : 0,
      },
    ]);
    const places = Object.values(city.places),
      compiled = setup(city);
    if (useful) compiled.lanes[compiled.index.lane.get(`${approach.id}#1`)!]!.stopM = front - 1;
    const trips = [0, 2].map((p, i): TripRequest => ({
      id: `head-circuit:${i}`,
      originPlaceId: places[p]!.id,
      destinationPlaceId: places[p + 1]!.id,
      personId: null,
      departS: 100 + i,
      mode: 'car',
      vehicleClass: 'car',
      purpose: 'private',
      legs: [],
    }));
    const engine = createEngine();
    engine.load({
      compiled,
      trips,
      scenario: scenario(),
      params: { maxReplans: 0, gridlock: { respawnS: 1e6, fadeS: 5, maxRespawns: 3 } },
    });
    engine.step(1000);
    expect(engine.inspect(2)!.routeReason).toBe(useful ? 'missed_turn' : 'initial');
    if (!useful) {
      closed.capacity = null;
      engine.patch(setup(city));
    }
    engine.step(2000);
    expect(engine.inspect(2)).toMatchObject({ state: 'completed', respawns: 0 });
  },
);

test('T66 a chosen head detour can leave a final road after missing its connector', () => {
  const { city, node, road, place } = buildCity('Missed connector head detour', 1);
  const approach = road(node(0, 0), node(100, 0), { lanes: 2 });
  place('Destination', 'gateway', { x: 20, y: 0 }, [
    { road: approach, direction: 'in', positionM: 20 },
  ]);
  const compiled = setup(city),
    source = compiled.lanes[compiled.index.lane.get(`${approach.id}#0`)!]!,
    target = compiled.lanes[source.right]!,
    destination = compiled.connectors.find((connector) => connector.direction === 'in')!;
  const vehicles = createVehicles(1, compiled.lanes.length, compiled.movements.length);
  vehicles.insert(0, source.idx, 50);
  vehicles.state[0] = DRIVING;
  vehicles.speedFactor[0] = 1;
  vehicles.destination[0] = destination.idx;
  vehicles.routeStep[0] = 0;
  vehicles.route[0] = {
    roads: [source.road],
    movements: [],
    targetLanes: [[destination.lane]],
    costS: 1,
  };
  const changes = createLaneChanges(compiled, vehicles, DEFAULT_SIM_PARAMS);
  changes.propose(0, source, 0, false, target.idx);
  let changed = -1;
  changes.resolve(0, (_id, lane) => {
    changed = lane;
  });
  expect(changed).toBe(target.idx);
});

test('T66 a braking exit tail cannot promise space beyond its stopping distance', () => {
  const { compiled } = ringFixture(1),
    movement = compiled.movements.find((m) => m.conflicts.length)!;
  const vehicles = createVehicles(2, compiled.lanes.length, compiled.movements.length);
  vehicles.insert(0, movement.fromLane, compiled.lanes[movement.fromLane]!.lengthM - 0.1);
  vehicles.insert(1, movement.toLane, 5);
  vehicles.speed[1] = 3;
  vehicles.speedFactor[1] = 1;
  const intersections = createIntersections(compiled, vehicles, DEFAULT_SIM_PARAMS, undefined, {
    exitAcceleration: () => -3,
  });
  expect(intersections.blockedExit(0, movement)).toBe('exit-full');
});

test.each([
  { speed: 0, acceleration: 0, blocked: true },
  { speed: 3, acceleration: -3, blocked: true },
  { speed: 5, acceleration: 1, blocked: false },
])(
  'T66 includes a car already crossing toward the exit: %j',
  ({ speed, acceleration, blocked }) => {
    const { compiled } = ringFixture(1),
      movement = compiled.movements.find((m) => m.conflicts.length)!;
    const vehicles = createVehicles(3, compiled.lanes.length, compiled.movements.length);
    vehicles.insert(0, movement.fromLane, compiled.lanes[movement.fromLane]!.lengthM - 0.1);
    vehicles.insert(1, movement.toLane, 20);
    vehicles.insert(2, -movement.idx - 1, movement.lengthM - 1);
    vehicles.speed[2] = speed;
    vehicles.speedFactor.fill(1);
    const intersections = createIntersections(compiled, vehicles, DEFAULT_SIM_PARAMS, undefined, {
      exitAcceleration: (id) => (id === 2 ? acceleration : 0),
    });
    expect(intersections.blockedExit(0, movement) !== null).toBe(blocked);
  },
);
test.each([
  { label: 'red', time: 113, speed: 0, turnOnRed: false, stopped: 0, blocked: true },
  { label: 'green', time: 101, speed: 0, turnOnRed: false, stopped: 0, blocked: false },
  { label: 'amber, can stop', time: 111, speed: 1, turnOnRed: false, stopped: 0, blocked: true },
  {
    label: 'amber, cannot stop',
    time: 111,
    speed: 6,
    turnOnRed: false,
    stopped: 0,
    blocked: false,
  },
  {
    label: 'turn on red, before stop',
    time: 113,
    speed: 0,
    turnOnRed: true,
    stopped: 0,
    blocked: true,
  },
  {
    label: 'turn on red, stopped',
    time: 113,
    speed: 0,
    turnOnRed: true,
    stopped: 1,
    blocked: false,
  },
])(
  'T66 exit forecasts respect a binding stop line: $label',
  ({ time, speed, turnOnRed, stopped, blocked }) => {
    const { compiled } = ringFixture(1);
    const movement = compiled.movements.find(
      (m) =>
        m.conflicts.length &&
        compiled.lanes[m.toLane]!.out.some((i) => compiled.movements[i]!.turn === 'right'),
    )!;
    const exit = compiled.lanes[movement.toLane]!;
    const next =
      compiled.movements[exit.out.find((i) => compiled.movements[i]!.turn === 'right')!]!;
    const node = compiled.nodes[next.node]!;
    node.control = 'signal';
    node.signal = {
      offsetS: -100,
      amberS: 2,
      allRedS: 0,
      cycleS: 24,
      phases: [
        { durationS: 10, movements: [next.idx], walk: [] },
        { durationS: 10, movements: [], walk: [] },
      ],
    };
    next.turnOnRed = turnOnRed;
    exit.stopM = 8;
    const vehicles = createVehicles(2, compiled.lanes.length, compiled.movements.length);
    vehicles.insert(0, movement.fromLane, compiled.lanes[movement.fromLane]!.lengthM - 15);
    vehicles.insert(1, exit.idx, 2);
    vehicles.state.fill(DRIVING);
    vehicles.speedFactor.fill(1);
    vehicles.movement[0] = movement.idx;
    vehicles.movement[1] = next.idx;
    vehicles.speed[1] = speed;
    vehicles.stopped[1] = stopped;
    const intersections = createIntersections(compiled, vehicles, DEFAULT_SIM_PARAMS, undefined, {
      exitAcceleration: () => 1.5,
    });
    intersections.signals(time);
    expect(intersections.blockedExit(0, movement)).toBe(blocked ? 'exit-full' : null);
  },
);
function requiredChangeFixture(turnOnRed = false, returnLane?: number, destinationBefore = false) {
  const { city, node, road, place } = buildCity('Required changes before short stop', 1);
  const junction = node(100, 0),
    start = node(0, 0),
    approach = road(start, junction, { lanes: 3 });
  const end = node(turnOnRed ? 100 : 250, turnOnRed ? 150 : 0);
  const fallback = road(junction, end);
  const exit = road(junction, node(turnOnRed ? 250 : 100, turnOnRed ? 0 : 150));
  if (turnOnRed || returnLane !== undefined) {
    const corner = node(0, 150);
    road(end, corner);
    const returning = road(corner, start);
    if (returnLane !== undefined)
      start.turnRules.push(
        { from: returning.id, to: approach.id, allowed: false, provenance: { source: 'authored' } },
        {
          from: returning.id,
          to: approach.id,
          fromLane: 0,
          toLane: returnLane,
          allowed: true,
          provenance: { source: 'authored' },
        },
      );
  }
  if (turnOnRed) {
    junction.control = 'signal';
    junction.signal = {
      offsetS: -100,
      amberS: 0,
      allRedS: 0,
      turnOnRed: true,
      phases: [
        { durationS: 1000, groups: [] },
        { durationS: 30, groups: [{ from: approach.id, to: exit.id }] },
        { durationS: 30, groups: [{ from: approach.id, to: fallback.id }] },
      ],
    };
  }
  const provenance = { source: 'authored' } as const;
  junction.turnRules.push(
    { from: approach.id, to: exit.id, allowed: false, provenance },
    { from: approach.id, to: exit.id, fromLane: 2, toLane: 0, allowed: true, provenance },
  );
  if (turnOnRed || returnLane !== undefined)
    junction.turnRules.push(
      { from: approach.id, to: fallback.id, allowed: false, provenance },
      { from: approach.id, to: fallback.id, fromLane: 0, toLane: 0, allowed: true, provenance },
    );
  const initial = setup(city),
    lanes = initial.roads[initial.index.road.get(approach.id)!]!.lanes;
  const stop = Math.min(...lanes.map((i) => initial.lanes[i]!.lengthM)) - 6;
  const trips: TripRequest[] = [],
    closed: PlaceId[] = [];
  for (let i = 0; i < 4; i++) {
    const positionM = stop + 1 - i * 22;
    place(`Queue origin ${i}`, 'gateway', junction.pos, [
      { road: approach, lane: 1, direction: 'out', positionM },
    ]);
    const origin = Object.values(city.places).at(-1)!;
    place(`Queue destination ${i}`, 'work', junction.pos, [
      { road: approach, lane: 1, direction: 'in', positionM },
    ]);
    const destination = Object.values(city.places).at(-1)!;
    destination.capacity = 0;
    closed.push(destination.id);
    trips.push({
      id: `queue:${i}`,
      personId: null,
      originPlaceId: origin.id,
      destinationPlaceId: destination.id,
      departS: 100,
      mode: 'car',
      vehicleClass: 'truck',
      purpose: 'through',
      legs: [],
    });
  }
  place('Subject origin', 'gateway', junction.pos, [
    { road: approach, lane: 0, direction: 'out', positionM: stop - 15 },
  ]);
  const origin = Object.values(city.places).at(-1)!;
  place('Subject destination', 'gateway', junction.pos, [
    {
      road: destinationBefore ? approach : exit,
      lane: 0,
      direction: 'in',
      positionM: destinationBefore ? 20 : 100,
    },
  ]);
  trips.push({
    id: 'subject',
    personId: null,
    originPlaceId: origin.id,
    destinationPlaceId: Object.values(city.places).at(-1)!.id,
    departS: 101,
    mode: 'car',
    vehicleClass: 'car',
    purpose: 'through',
    legs: [],
  });
  const compile = () => {
    const c = setup(city);
    [stop + 1.5, stop + 4.5, stop].forEach((m, i) => {
      c.lanes[lanes[i]!]!.stopM = m;
    });
    return c;
  };
  const engine = createEngine(),
    compiled = compile();
  engine.load({
    compiled,
    trips,
    scenario: scenario(),
    params: {
      spawnMinGapM: 2,
      laneChangeDistanceM: 5,
      maxReplans: 0,
      gridlock: { respawnS: 1e6, fadeS: 5, maxRespawns: 3 },
      vehicleClasses: {
        ...DEFAULT_SIM_PARAMS.vehicleClasses,
        truck: { ...DEFAULT_SIM_PARAMS.vehicleClasses.truck, lengthM: 20 },
      },
    },
  });
  return {
    city,
    engine,
    compile,
    compiled,
    closed,
    stop,
    lanes,
    trips,
    approach,
    fallback,
    exit,
    place,
  };
}

test('T66 a same-lane head detour stops pursuing its obsolete required change', () => {
  const { city, compile, lanes, trips, approach, fallback, exit, place } = requiredChangeFixture(
    false,
    2,
  );
  city.nodes[approach.to]!.turnRules.push({
    from: approach.id,
    to: exit.id,
    fromLane: 0,
    toLane: 0,
    allowed: true,
    provenance: { source: 'authored' },
  });
  const blocker: PlaceId[] = [];
  for (const direction of ['out', 'in'] as const) {
    place(`Exit blocker ${direction}`, 'gateway', city.nodes[approach.to]!.pos, [
      { road: fallback, lane: 0, direction, positionM: 8 },
    ]);
    const added = Object.values(city.places).at(-1)!;
    if (direction === 'in') added.capacity = 0;
    blocker.push(added.id);
  }
  trips.push({
    ...trips[4]!,
    id: 'exit-blocker',
    originPlaceId: blocker[0]!,
    destinationPlaceId: blocker[1]!,
    departS: 100,
  });
  const compiled = compile(),
    source = lanes[0]!,
    target = lanes[2]!,
    planned = compiled.movements.find(
      (m) =>
        m.fromLane === target &&
        compiled.lanes[m.toLane]!.road === compiled.index.road.get(exit.id),
    )!,
    provider = createRouteProvider({ laneChangeDistanceM: 5 }),
    engine = createEngine();
  engine.load({
    compiled,
    trips,
    scenario: scenario(),
    routeProvider: {
      route(net, costs, request) {
        // An incumbent plan from before the car became off-target.
        if (request.fromLane === source && request.fromPosM > 50)
          return {
            ok: true,
            route: {
              roads: [compiled.lanes[source]!.road, compiled.lanes[planned.toLane]!.road],
              movements: [planned.idx],
              targetLanes: [[target], [planned.toLane]],
              costS: 1,
            },
          };
        return provider.route(net, costs, request);
      },
    },
    params: {
      spawnMinGapM: 2,
      laneChangeDistanceM: 5,
      headDetourS: 5,
      maxReplans: 0,
      gridlock: { respawnS: 1e6, fadeS: 5, maxRespawns: 3 },
      vehicleClasses: {
        ...DEFAULT_SIM_PARAMS.vehicleClasses,
        truck: { ...DEFAULT_SIM_PARAMS.vehicleClasses.truck, lengthM: 20 },
      },
    },
  });
  engine.step(350);
  expect(engine.inspect(5)!.routeReason).toBe('missed_turn');
  const field = engine.inspect(5)!.lane;
  const departedLane = field >= 0 ? field : compiled.movements[-field - 1]!.toLane;
  expect(compiled.lanes[departedLane]!.road).toBe(compiled.index.road.get(exit.id));
  engine.step(500);
  expect(engine.inspect(5)).toMatchObject({
    state: 'completed',
    routeReason: 'missed_turn',
    respawns: 0,
  });
});

test('T66 ordinary required changes wait before the shortest remaining stop line', () => {
  const { city, engine, compile, closed, stop } = requiredChangeFixture();
  engine.step(600);
  expect(engine.inspect(5)!.positionM).toBeLessThanOrEqual(stop - 2 + 1e-8);
  for (const id of closed) city.places[id]!.capacity = null;
  const next = compile();
  engine.patch(next);
  for (let i = 0; i < 1500; i++) {
    engine.step();
    sampleConflictZones(engine, next);
  }
  expect(engine.inspect(5)).toMatchObject({ state: 'completed', respawns: 0 });
});

test('T66 a give-up circuit returning to the same unsolved change keeps requesting a safe gap', () => {
  const { city, engine, compile, closed, stop, lanes } = requiredChangeFixture(false, 0);
  engine.step(800);
  expect(engine.inspect(5)).toMatchObject({ lane: lanes[0], routeReason: 'initial', respawns: 0 });
  expect(engine.inspect(5)!.positionM).toBeLessThanOrEqual(stop - 2 + 1e-8);
  for (const id of closed) city.places[id]!.capacity = null;
  const next = compile();
  engine.patch(next);
  for (let step = 0; step < 1500; step++) {
    engine.step();
    sampleConflictZones(engine, next);
  }
  expect(engine.inspect(5)).toMatchObject({
    state: 'completed',
    routeReason: 'initial',
    respawns: 0,
  });
});

test('T66 a give-up bypass into a usable lane remains available', () => {
  const { engine } = requiredChangeFixture(false, 2);
  engine.step(1800);
  expect(engine.inspect(5)).toMatchObject({
    state: 'completed',
    routeReason: 'missed_turn',
    respawns: 0,
  });
});

test('T66 a cyclic escape remains available after a crossed stop is already behind the car', () => {
  const { engine, compile, lanes } = requiredChangeFixture(false, 0);
  engine.step(250);
  const next = compile();
  next.lanes[lanes[2]!]!.stopM = engine.inspect(5)!.positionM - 1;
  engine.patch(next);
  engine.step(200);
  expect(engine.inspect(5)!.routeReason).toBe('missed_turn');
});

test('T66 a circuit reaching its destination before the repeated junction remains available', () => {
  const { engine } = requiredChangeFixture(false, 0, true);
  engine.step(1800);
  expect(engine.inspect(5)).toMatchObject({ state: 'completed', respawns: 0 });
});

test('T66 a give-up fallback must stop at its own red line after an upstream hold', () => {
  const { engine, compiled, lanes } = requiredChangeFixture(true);
  const source = compiled.lanes[lanes[0]!]!;
  let stoppedAtLine = 0,
    entered = false;
  for (let step = 0; step < 1200; step++) {
    engine.step();
    const car = engine.inspect(5);
    if (!car) continue;
    if (
      car.lane === source.idx &&
      car.speedMps === 0 &&
      source.stopM - car.positionM <= DEFAULT_SIM_PARAMS.idm.minGapM + 0.1
    )
      stoppedAtLine++;
    if (car.lane < 0 && compiled.movements[-car.lane - 1]?.fromLane === source.idx) {
      expect(stoppedAtLine).toBeGreaterThanOrEqual(10);
      entered = true;
      break;
    }
  }
  expect(entered).toBe(true);
});

test('T66 the earlier stop follows a surviving lane when a route names a dropped lane', () => {
  const { city, node, road } = buildCity('Dropped target stop', 1);
  const junction = node(100, 0),
    approach = road(node(0, 0), junction, { lanes: 2 }),
    exit = road(junction, node(200, 0));
  const compiled = setup(city),
    source = compiled.roads[compiled.index.road.get(approach.id)!]!,
    next = compiled.roads[compiled.index.road.get(exit.id)!]!;
  const dropped =
    compiled.lanes[
      source.lanes.find((i) => isDroppedLane(compiled, compiled.lanes[i]!, next.idx))!
    ]!;
  const surviving =
    compiled.lanes[
      source.lanes.find((i) => !isDroppedLane(compiled, compiled.lanes[i]!, next.idx))!
    ]!;
  surviving.stopM = dropped.stopM - 5;
  const movement =
    compiled.movements[
      dropped.out.find((i) => compiled.lanes[compiled.movements[i]!.toLane]!.road === next.idx)!
    ]!;
  const vehicles = createVehicles(1, compiled.lanes.length, compiled.movements.length);
  vehicles.insert(0, dropped.idx, 10);
  vehicles.route[0] = {
    roads: [source.idx, next.idx],
    movements: [movement.idx],
    targetLanes: [[dropped.idx], [movement.toLane]],
    costS: 1,
  };
  const changes = createLaneChanges(compiled, vehicles, DEFAULT_SIM_PARAMS);
  expect(changes.stopM(0, dropped)).toBe(surviving.stopM);
});
