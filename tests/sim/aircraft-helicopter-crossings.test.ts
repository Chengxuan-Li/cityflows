import { expect, test, vi } from 'vitest';
import { createAircraftFleet } from '../../src/sim/aircraft';
import { airportFixture } from './airside-fixture';
import { setup } from './fixtures';

function crossingFleet(enabled: boolean, x = -700) {
  vi.stubEnv('T399X', enabled ? '1' : '0');
  const { city, stands } = airportFixture();
  city.airport!.helipads['hl:1']!.pos = { x, y: 500 };
  const fleet = createAircraftFleet(setup(city).airside!, 1);
  vi.unstubAllEnvs();
  const arrival = () => {
    const result = fleet.requestArrival({ typeId: 'A20N', runwayEnd: '09', stand: stands.E1 });
    if (!result.ok) throw new Error(result.reason);
    return result.id;
  };
  const pose = (id: number) => fleet.snapshot().find((p) => p.id === id);
  return { fleet, arrival, pose, stands };
}

test('a helicopter waits on its pad for an accepted final, then takes the gap', () => {
  function fly(enabled: boolean, heading = -Math.PI / 2) {
    const { fleet, arrival, pose } = crossingFleet(enabled);
    const heli = fleet.spawnHelicopterParked('EC45', 'hl:1', 0);
    if (!heli.ok) throw new Error(heli.reason);
    const fixed = arrival();
    const fixedTrack = [];
    for (let tick = 0; tick <= 7500; tick++) {
      if (tick === 1300) expect(fleet.requestHelicopterDeparture(heli.id, heading).ok).toBe(true);
      fleet.step(tick / 10);
      if (tick % 10 === 0) fixedTrack.push(pose(fixed));
    }
    expect(fleet.metrics()).toMatchObject({ landed: 1, departed: 1 });
    return { fixedTrack, offBlock: fleet.drainEvents().find((e) => e.kind === 'off-block')!.timeS };
  }
  const off = fly(false);
  const on = fly(true);
  expect(off.offBlock).toBe(130);
  expect(on.offBlock).toBeGreaterThan(130);
  expect(on.offBlock).toBeLessThan(180);
  expect(on.fixedTrack).toEqual(off.fixedTrack);
  expect(fly(true, 0).offBlock).toBe(130); // Parallel, not a crossing.
});

test('a helicopter yields to a granted departure before the fixed-wing roll starts', () => {
  function fly(enabled: boolean) {
    const { fleet, pose, stands } = crossingFleet(enabled, 150);
    const fixed = fleet.spawnParked({ typeId: 'PC24', stand: stands.E1 });
    const heli = fleet.spawnHelicopterParked('EC45', 'hl:1', 0);
    if (!fixed.ok || !heli.ok) throw new Error('aircraft not parked');
    expect(fleet.requestDeparture(fixed.id, '09').ok).toBe(true);
    const fixedTrack = [];
    for (let tick = 0; tick <= 8000; tick++) {
      if (tick === 1510) {
        expect(pose(fixed.id)?.state).toBe('line-up');
        expect(fleet.requestHelicopterDeparture(heli.id, -Math.PI / 2).ok).toBe(true);
      }
      fleet.step(tick / 10);
      if (tick % 10 === 0) fixedTrack.push(pose(fixed.id));
    }
    expect(fleet.metrics()).toMatchObject({ departed: 2 });
    const offBlock = fleet.drainEvents().find((e) => e.id === heli.id && e.kind === 'off-block');
    return { fixedTrack, offBlock: offBlock!.timeS };
  }
  const off = fly(false);
  const on = fly(true);
  expect(off.offBlock).toBe(151);
  expect(on.offBlock).toBeGreaterThan(151);
  expect(on.offBlock).toBeLessThan(190);
  expect(on.fixedTrack).toEqual(off.fixedTrack);
});

test('an arrival already flying holds clear of the crossed line for newly accepted traffic', () => {
  function fly(enabled: boolean) {
    const { fleet, arrival, pose } = crossingFleet(enabled);
    const heli = fleet.requestHelicopterArrival({
      typeId: 'EC45',
      helipad: 'hl:1',
      headingRad: Math.PI / 2,
    });
    if (!heli.ok) throw new Error(heli.reason);
    const held = [];
    let fixed = 0;
    const fixedTrack = [];
    let lastHeliY = -Infinity;
    let lastFixedX = -Infinity;
    let heliCrossS = 0;
    let fixedCrossS = 0;
    const passage = (tick: number, from: number, to: number, at: number) =>
      (tick - 1 + (at - from) / (to - from)) / 10;
    for (let tick = 0; tick <= 7000; tick++) {
      if (tick === 3750) fixed = arrival();
      fleet.step(tick / 10);
      const p = pose(heli.id);
      const q = fixed ? pose(fixed) : undefined;
      if (tick === 10) expect(p?.state).toBe('helicopter-approach');
      if (p && lastHeliY < 0 && p.y >= 0) heliCrossS = passage(tick, lastHeliY, p.y, 0);
      if (q && lastFixedX < -700 && q.x >= -700) fixedCrossS = passage(tick, lastFixedX, q.x, -700);
      if (p) lastHeliY = p.y;
      if (q) lastFixedX = q.x;
      if (tick % 10 !== 0) continue;
      if (p?.state === 'helicopter-approach' && p.speedMps === 0) held.push(p.y);
      if (fixed) fixedTrack.push(q);
    }
    expect(fleet.metrics()).toMatchObject({ landed: 2, goArounds: 0 });
    return { held, fixedTrack, gapS: heliCrossS - fixedCrossS };
  }
  const off = fly(false);
  const on = fly(true);
  expect(off.held).toEqual([]);
  expect(on.held.length).toBeGreaterThan(0);
  expect(on.held.every((y) => y <= -299)).toBe(true);
  expect(Math.abs(off.gapS)).toBeLessThan(30);
  expect(on.gapS).toBeGreaterThan(30);
  expect(on.fixedTrack).toEqual(off.fixedTrack);
});
