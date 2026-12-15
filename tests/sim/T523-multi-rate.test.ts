import { expect, test } from 'vitest';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import type { CompiledCity } from '../../src/network';
import { cellKey } from '../../src/network/detail';
import { createEngine } from '../../src/sim/engine';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { createVehicleProfiles } from '../../src/sim/vehicle';
import { scenario, setup, trips } from './fixtures';

// TASK-523 (plan Task 8, option 5b): with `multiRate: 'core'` the roads round the opening walk
// detail step every second step, 0.2 s at a time. Where cars change rate, at a coarse lane's
// entry and exit, none is lost or duplicated, none overlaps the car ahead on its lane or
// movement, and none changes speed faster than it can brake or accelerate.

const TRIPS = 1300;
const profiles = createVehicleProfiles(DEFAULT_SIM_PARAMS);

function run(multiRate: 'off' | 'core') {
  const grid = setup(grid5x5());
  // The 480 m grid on 100 m cells, its middle cell the walk detail: the rest is coarse.
  const compiled: CompiledCity = { ...grid, detail: { cellM: 100, cells: [cellKey(2, 2)] } };
  const engine = createEngine();
  const base = scenario();
  engine.load({
    compiled,
    scenario: { ...base, endS: 20000, simParams: { ...base.simParams, multiRate } },
    trips: trips(grid5x5(), TRIPS, 2),
  });
  const speeds = new Map<number, { speed: number; timeS: number }>();
  let worstOverlapM = 0;
  let worstBrakeMps2 = 0;
  let worstAccelerationMps2 = 0;
  for (let i = 0; i < 100000; i++) {
    engine.step(1);
    const counts = engine.metrics().trips;
    expect(Object.values(counts).reduce((a, b) => a + b)).toBe(TRIPS);
    const snapshot = engine.snapshot();
    const ids = snapshot.id;
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(counts.driving);
    const bySegment = new Map<number, { positionM: number; lengthM: number }[]>();
    for (const [index, id] of ids.entries()) {
      const detail = engine.inspect(id);
      if (!detail || detail.state !== 'driving') continue;
      (bySegment.get(detail.lane) ?? bySegment.set(detail.lane, []).get(detail.lane)!).push({
        positionM: detail.positionM,
        lengthM: profiles[snapshot.vclass[index]!]!.lengthM,
      });
      // The speed it changed to, over the time since it last changed (a coarse car's 0.2 s).
      const last = speeds.get(id);
      if (last && detail.speedMps !== last.speed) {
        const rate = (detail.speedMps - last.speed) / (engine.timeS - last.timeS);
        worstBrakeMps2 = Math.min(worstBrakeMps2, rate);
        worstAccelerationMps2 = Math.max(worstAccelerationMps2, rate);
      }
      if (!last || detail.speedMps !== last.speed)
        speeds.set(id, { speed: detail.speedMps, timeS: engine.timeS });
    }
    for (const cars of bySegment.values()) {
      cars.sort((a, b) => b.positionM - a.positionM);
      for (let k = 1; k < cars.length; k++)
        worstOverlapM = Math.max(
          worstOverlapM,
          cars[k]!.positionM - (cars[k - 1]!.positionM - cars[k - 1]!.lengthM),
        );
    }
    if (counts.completed + counts.failed === TRIPS) break;
  }
  const counts = engine.metrics().trips;
  expect(counts.completed + counts.failed).toBe(TRIPS);
  return { engine, counts, worstOverlapM, worstBrakeMps2, worstAccelerationMps2 };
}

test('cars changing rate at a coarse lane are neither lost, doubled, overlapping nor jolted', () => {
  const micro = run('off');
  const multi = run('core');
  expect(multi.engine.stateHash()).not.toBe(micro.engine.stateHash());
  expect(multi.counts.completed).toBeGreaterThan(0.95 * micro.counts.completed);
  // No more overlap, harder braking or harder acceleration than every car stepping every step.
  expect(multi.worstOverlapM).toBeLessThanOrEqual(Math.max(1e-6, micro.worstOverlapM));
  expect(multi.worstBrakeMps2).toBeGreaterThanOrEqual(micro.worstBrakeMps2 - 1e-6);
  expect(multi.worstAccelerationMps2).toBeLessThanOrEqual(micro.worstAccelerationMps2 + 1e-6);
  console.info({ micro: { ...micro, engine: undefined }, multi: { ...multi, engine: undefined } });
}, 300000);

test("multiRate 'off' is the engine as before", () => {
  const grid = setup(grid5x5());
  const compiled: CompiledCity = { ...grid, detail: { cellM: 100, cells: [cellKey(2, 2)] } };
  const hash = (simParams: object) => {
    const engine = createEngine();
    const base = scenario();
    engine.load({
      compiled,
      scenario: { ...base, endS: 20000, simParams: { ...base.simParams, ...simParams } },
      trips: trips(grid5x5(), TRIPS, 2),
    });
    engine.step(3000);
    return engine.stateHash();
  };
  expect(hash({ multiRate: 'off' })).toBe(hash({}));
});
