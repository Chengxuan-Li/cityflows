import { expect, test } from 'vitest';
import { createAircraftFleet, type AircraftPoseSnapshot } from '../../src/sim/aircraft';
import { overlaps } from './aircraft-checks';
import { airportFixture } from './airside-fixture';
import { setup } from './fixtures';

// TASK-358: helicopters at a helipad beside a taxiway (tests/sim/airside-fixture.ts, the pad moved
// to 35 m south of the parallel taxiway, short of x = 150): a B777 on the taxiway there reaches over it.

function fleetOf() {
  const { city, stands } = airportFixture();
  city.airport!.helipads['hl:1']!.pos = { x: 115, y: 235 };
  const graph = setup(city).airside!;
  const rest = graph.nodes.findIndex((n) => n.pos.x === 150 && n.pos.y === 200);
  return { stands, rest, fleet: createAircraftFleet(graph, 1) };
}

function run(
  fleet: ReturnType<typeof createAircraftFleet>,
  fromS: number,
  untilS: number,
  at: (timeS: number) => boolean | void = () => {},
) {
  for (let step = Math.round(fromS * 10); step * 0.1 <= untilS; step++) {
    if (at(step / 10)) return step / 10;
    fleet.step(step * 0.1);
    if (step % 10 === 0) expect(overlaps(fleet.snapshot()), `bodies at ${step / 10} s`).toEqual([]);
  }
  return untilS;
}

test('a helicopter hovers short of its pad while an aircraft stands over it, then lands', () => {
  const { fleet, stands, rest } = fleetOf();
  const heavy = fleet.spawnParked({ typeId: 'B77W', stand: stands.E1 });
  if (!heavy.ok) throw new Error('parked');
  expect(fleet.requestTow(heavy.id, { node: rest }).ok).toBe(true);
  let towing = false;
  const restedS = run(fleet, 0, 900, () => {
    towing ||= fleet.statusOf(heavy.id) === 'tow';
    return towing && fleet.idle(heavy.id);
  });
  expect(restedS).toBeLessThan(900);
  const helicopter = fleet.requestHelicopterArrival({
    typeId: 'EC45',
    helipad: 'hl:1',
    headingRad: 0,
  });
  if (!helicopter.ok) throw new Error(helicopter.reason);
  // The approach takes about ten minutes; at its hover point it waits for the B777.
  const pose = () => fleet.snapshot().find((p) => p.id === helicopter.id)!;
  run(fleet, restedS, restedS + 1200);
  expect(pose()).toMatchObject({ state: 'helicopter-approach', speedMps: 0 });
  expect(pose().heightM).toBeGreaterThanOrEqual(19);
  expect(fleet.requestTow(heavy.id, { stand: stands.E1 }).ok).toBe(true);
  const landedS = run(fleet, restedS + 1200, restedS + 2400, () => fleet.idle(helicopter.id));
  expect(landedS).toBeLessThan(restedS + 2400);
  run(fleet, landedS, landedS + 900, () => fleet.metrics().towed === 2);
  expect(fleet.metrics()).toMatchObject({ landed: 1, towed: 2, stuck: 0 });
});

test('a departure passing a helipad waits for its helicopter, which climbs clear first', () => {
  const { fleet, stands } = fleetOf();
  const heavy = fleet.spawnParked({ typeId: 'B77W', stand: stands.E1 });
  const helicopter = fleet.spawnHelicopterParked('EC45', 'hl:1', 0);
  if (!heavy.ok || !helicopter.ok) throw new Error('parked');
  expect(fleet.requestDeparture(heavy.id, '27').ok).toBe(true);
  // The B777 would wait at the pad for good: it keeps its stand while the helicopter stays.
  run(fleet, 0, 300);
  expect(fleet.statusOf(heavy.id)).toBe('ready-for-pushback');
  expect(fleet.requestHelicopterDeparture(helicopter.id, Math.PI / 2).ok).toBe(true);
  run(fleet, 300, 2400, () => fleet.metrics().departed === 2);
  expect(fleet.metrics()).toMatchObject({ departed: 2, stuck: 0 });
});

function parkedWithTaxiWaiter() {
  const { city, stands } = airportFixture();
  const pad = { x: 115, y: 237 };
  city.airport!.helipads['hl:1']!.pos = pad;
  city.airport!.helipads['hl:2'] = { id: 'hl:2', pos: { x: 65, y: pad.y } };
  const fleet = createAircraftFleet(setup(city).airside!, 1);
  const heavy = fleet.spawnParked({ typeId: 'B77W', stand: stands.E1 });
  if (!heavy.ok) throw new Error(heavy.reason);
  expect(fleet.requestDeparture(heavy.id, '27').ok).toBe(true);
  const pose = (id: number) => fleet.snapshot().find((p) => p.id === id);
  // Admit the widebody first. It acquires a wait for the pad on its way along the taxiway.
  const taxiS = run(fleet, 0, 120, () => fleet.statusOf(heavy.id) === 'taxi');
  expect(taxiS).toBeLessThan(120);
  const helicopter = fleet.spawnHelicopterParked('A139', 'hl:1', taxiS);
  if (!helicopter.ok) throw new Error(helicopter.reason);
  const stopS = run(
    fleet,
    taxiS,
    180,
    () =>
      pose(heavy.id)?.speedMps === 0 &&
      fleet.debugSnapshot().waits.some(({ from, to }) => from === heavy.id && to === helicopter.id),
  );
  expect(stopS).toBeLessThan(180);
  expect(pose(heavy.id)).toMatchObject({ state: 'taxi', speedMps: 0 });
  expect(overlaps(fleet.snapshot())).toEqual([]);
  return { fleet, pad, stopS, pose, helicopter: helicopter.id };
}

test('TASK-405 climbs vertically over a taxi waiter clear of the pad but in the low sweep', () => {
  const { fleet, pad, stopS, pose, helicopter } = parkedWithTaxiWaiter();
  expect(fleet.requestHelicopterDeparture(helicopter, Math.PI).ok).toBe(true);
  const low: AircraftPoseSnapshot[] = [];
  run(fleet, stopS, stopS + 10, () => {
    const p = pose(helicopter);
    if (p && p.heightM > 15 && p.heightM < 20) low.push(p);
  });
  expect(low.length).toBeGreaterThan(0);
  for (const p of low) expect(p).toMatchObject({ ...pad, state: 'vertical-climb', speedMps: 0 });
  run(fleet, stopS + 10.1, 1800, () => fleet.metrics().departed === 2);
  expect(fleet.metrics()).toMatchObject({ departed: 2, stuck: 0 });
});

test('TASK-405 refuses a hover transfer through a taxi waiter, which can leave after liftoff', () => {
  const { fleet, stopS, helicopter } = parkedWithTaxiWaiter();
  expect(fleet.requestHoverTaxi(helicopter, 'hl:2')).toMatchObject({ ok: false });
  expect(fleet.requestHelicopterDeparture(helicopter, Math.PI).ok).toBe(true);
  run(fleet, stopS, 1800, () => fleet.metrics().departed === 2);
  expect(fleet.metrics()).toMatchObject({ departed: 2, stuck: 0 });
});

function helicopterFleet(dx: number, dy: number, ...extraX: number[]) {
  const { city } = airportFixture();
  city.airport!.helipads = {
    'hl:1': { id: 'hl:1', pos: { x: 100, y: 500 } },
    'hl:2': { id: 'hl:2', pos: { x: 100 + dx, y: 500 + dy } },
  };
  for (const [i, x] of extraX.entries()) {
    const id = `hl:${i + 3}`;
    city.airport!.helipads[id] = { id, pos: { x, y: 500 } };
  }
  return createAircraftFleet(setup(city).airside!, 1);
}

test('TASK-399 spaces two approaches on neighbouring flight lines until the first has landed', () => {
  const fleet = helicopterFleet(0, 28);
  function request(helipad: string) {
    const result = fleet.requestHelicopterArrival({ typeId: 'EC45', helipad, headingRad: 0 });
    if (!result.ok) throw new Error(result.reason);
    return result.id;
  }
  const first = request('hl:1');
  const second = request('hl:2');
  run(fleet, 0, 60);
  expect(fleet.snapshot().map(({ id }) => id)).toEqual([first]);
  run(fleet, 60.1, 1500, () => fleet.idle(second));
  expect(fleet.metrics()).toMatchObject({ landed: 2, queuedArrivals: 0 });
});

test('TASK-399 an occupied low final does not trap the helicopter that needs to depart through it', () => {
  const fleet = helicopterFleet(26, 0);
  const parked = fleet.spawnHelicopterParked('EC45', 'hl:1', 0);
  const arrival = fleet.requestHelicopterArrival({
    typeId: 'EC45',
    helipad: 'hl:2',
    headingRad: 0,
  });
  if (!parked.ok || !arrival.ok) throw new Error('helicopters not accepted');
  run(fleet, 0, 60);
  expect(fleet.snapshot().map(({ id }) => id)).toEqual([parked.id]);
  expect(fleet.requestHelicopterDeparture(parked.id, 0).ok).toBe(true);
  run(fleet, 60.1, 1600, () => fleet.idle(arrival.id));
  expect(fleet.metrics()).toMatchObject({ departed: 1, landed: 1, queuedArrivals: 0 });
});

test.for([
  [26, 0, 0],
  [0, 14.5, Math.PI / 2], // Both are clear parked, but turning on the pad would put a nose in the other's footprint.
])('TASK-399 opposing departures at offset %j / %j clear vertically', ([dx, dy, heading]) => {
  const fleet = helicopterFleet(dx!, dy!);
  const first = fleet.spawnHelicopterParked('EC45', 'hl:1', 0);
  const second = fleet.spawnHelicopterParked('EC45', 'hl:2', 0);
  if (!first.ok || !second.ok) throw new Error('helicopters not parked');
  expect(fleet.requestHelicopterDeparture(first.id, heading!).ok).toBe(true);
  expect(fleet.requestHelicopterDeparture(second.id, heading! - Math.PI).ok).toBe(true);
  run(fleet, 0, 3.5);
  const [climbing, parked] = fleet.snapshot();
  expect(climbing).toMatchObject({ id: first.id, x: 100, heading: 0, state: 'vertical-climb' });
  expect(parked).toMatchObject({ id: second.id, heightM: 0 });
  run(fleet, 3.6, 1300, () => fleet.metrics().departed === 2);
  expect(fleet.metrics().departed).toBe(2);
});

test('TASK-399 rejects hover taxis that would wait for the other parked helicopter forever', () => {
  const fleet = helicopterFleet(26, 0, 74, 152);
  const first = fleet.spawnHelicopterParked('EC45', 'hl:1', 0);
  const second = fleet.spawnHelicopterParked('EC45', 'hl:2', 0);
  if (!first.ok || !second.ok) throw new Error('helicopters not parked');
  expect(fleet.requestHoverTaxi(first.id, 'hl:4')).toMatchObject({ ok: false });
  expect(fleet.requestHoverTaxi(second.id, 'hl:3')).toMatchObject({ ok: false });
});
