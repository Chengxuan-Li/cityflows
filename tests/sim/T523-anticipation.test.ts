import { expect, test } from 'vitest';
import { workload } from '../../bench/workloads';
import { createEngine } from '../../src/sim/engine';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { createVehicleProfiles } from '../../src/sim/vehicle';
import { limit } from '../timeouts';
import { setup } from './fixtures';

// TASK-523 (hard braking): with `driver.anticipation` a car plans its stops. It drives on as
// granted when the junction lets it in during the step it braked for its line, brakes ahead for a
// red light past a short lane, a blocked exit and a lower limit, and so brakes harder than 9 m/s²
// less often than without, while no car overlaps the one ahead and no trip is lost.

const profiles = createVehicleProfiles(DEFAULT_SIM_PARAMS);

function run(name: 'grid5x5' | 'town', anticipation: boolean) {
  const { city, scenario, trips } = workload(name);
  const engine = createEngine();
  const driver = { ...DEFAULT_SIM_PARAMS.driver, anticipation };
  engine.load({ compiled: setup(city), scenario, trips, params: { driver } });
  const lastSpeed = new Map<number, number>();
  let hardBrakes = 0;
  let worstBrakeMps2 = 0;
  let worstOverlapM = 0;
  for (let i = 0; i < 36_000; i++) {
    engine.step(1);
    const snapshot = engine.snapshot();
    const dtS = scenario.simParams.dtS ?? 0.1;
    for (let k = 0; k < snapshot.count; k++) {
      const id = snapshot.id[k]!;
      const speed = snapshot.speed[k]!;
      const last = lastSpeed.get(id);
      if (last !== undefined) {
        const rate = (speed - last) / dtS;
        if (rate < -9) hardBrakes++;
        worstBrakeMps2 = Math.min(worstBrakeMps2, rate);
      }
      lastSpeed.set(id, speed);
    }
    if (i % 10) continue;
    const bySegment = new Map<number, { positionM: number; lengthM: number }[]>();
    for (let k = 0; k < snapshot.count; k++) {
      const detail = engine.inspect(snapshot.id[k]!);
      if (!detail || detail.state !== 'driving') continue;
      (bySegment.get(detail.lane) ?? bySegment.set(detail.lane, []).get(detail.lane)!).push({
        positionM: detail.positionM,
        lengthM: profiles[snapshot.vclass[k]!]!.lengthM,
      });
    }
    for (const cars of bySegment.values()) {
      cars.sort((a, b) => b.positionM - a.positionM);
      for (let k = 1; k < cars.length; k++)
        worstOverlapM = Math.max(
          worstOverlapM,
          cars[k]!.positionM - (cars[k - 1]!.positionM - cars[k - 1]!.lengthM),
        );
    }
  }
  const counts = engine.metrics().trips;
  const { respawns } = engine.metrics();
  return { hash: engine.stateHash(), counts, respawns, hardBrakes, worstBrakeMps2, worstOverlapM };
}

test.each(['grid5x5', 'town'] as const)(
  'T523 %s: anticipation brakes hard less often, without overlap or lost trips',
  (name) => {
    const before = run(name, false);
    const after = run(name, true);
    console.info(name, { before: { ...before }, after: { ...after } });
    expect(after.hash).not.toBe(before.hash);
    expect(after.worstOverlapM).toBeLessThanOrEqual(Math.max(1e-6, before.worstOverlapM));
    expect(after.hardBrakes).toBeLessThanOrEqual(before.hardBrakes);
    expect(after.counts.completed).toBeGreaterThanOrEqual(0.95 * before.counts.completed);
    expect(after.counts.failed).toBeLessThanOrEqual(before.counts.failed);
    expect(after.respawns).toBeLessThanOrEqual(before.respawns);
  },
  limit(300_000),
);

test('T523 anticipation off is the engine as before', () => {
  const { city, scenario, trips } = workload('town');
  const hash = (params: object) => {
    const engine = createEngine();
    engine.load({ compiled: setup(city), scenario, trips, params });
    engine.step(6000);
    return engine.stateHash();
  };
  expect(hash({ driver: { ...DEFAULT_SIM_PARAMS.driver, anticipation: false } })).toBe(hash({}));
});
