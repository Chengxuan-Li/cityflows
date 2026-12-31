import { expect, test } from 'vitest';
import { workload } from '../../bench/workloads';
import { buildCity } from '../../src/fixtures/build-city';
import type { Node } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { createVehicleProfiles } from '../../src/sim/vehicle';
import { limit } from '../timeouts';
import { scenario as scenarioOf, setup, trips as tripsOf } from './fixtures';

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
  'T523 %s: anticipation brakes hard no more often, without overlap or lost trips',
  (name) => {
    const before = run(name, false);
    const after = run(name, true);
    console.info(name, { before: { ...before }, after: { ...after } });
    expect(after.worstOverlapM).toBeLessThanOrEqual(Math.max(1e-6, before.worstOverlapM));
    expect(after.hardBrakes).toBeLessThanOrEqual(before.hardBrakes);
    expect(after.counts.completed).toBeGreaterThanOrEqual(0.95 * before.counts.completed);
    expect(after.counts.failed).toBeLessThanOrEqual(before.counts.failed);
    expect(after.respawns).toBeLessThanOrEqual(before.respawns);
  },
  limit(300_000),
);

/** A main road through two junctions 40 m apart, each with a light for the main road and then the
 * side road, the second's 28 s behind the first's: a car the first lets in at speed comes onto a
 * lane shorter than its stopping distance, the second's light red at its end. */
function shortLink() {
  const { city, node, street, place } = buildCity('Short link', 1);
  const [west, first, second, east] = [0, 300, 340, 640].map((x) => node(x, 0)) as Node[];
  const main = [
    street(west!, first!, 1),
    street(first!, second!, 1),
    street(second!, east!, 1),
  ] as const;
  for (const [at, x, offsetS, a, b] of [
    [first!, 300, 0, main[0], main[1]],
    [second!, 340, 28, main[1], main[2]],
  ] as const) {
    const north = street(node(x, 200), at, 1),
      south = street(node(x, -200), at, 1);
    const across = (from: { id: string }, to: { id: string }) => ({ from: from.id, to: to.id });
    at.control = 'signal';
    at.signal = {
      offsetS,
      amberS: 3,
      allRedS: 1,
      phases: [
        { durationS: 25, groups: [across(a[0], b[0]), across(b[1], a[1])] },
        { durationS: 25, groups: [across(north[0], south[1]), across(south[0], north[1])] },
      ],
    };
  }
  place('Homes', 'residential', { x: 15, y: -15 }, [
    { road: main[0][0], direction: 'out' },
    { road: main[0][1], direction: 'in' },
  ]);
  place('Offices', 'work', { x: 625, y: 15 }, [
    { road: main[2][1], direction: 'out' },
    { road: main[2][0], direction: 'in' },
  ]);
  return city;
}

test('T523: anticipation brakes ahead for a red light past a short lane', () => {
  const city = shortLink();
  const compiled = setup(city);
  const scenario = scenarioOf();
  /** The hardest braking of one car on its way, leaving `departS` into the lights' cycle. */
  const hardest = (departS: number, anticipation: boolean) => {
    const engine = createEngine();
    const [trip] = tripsOf(city, 1);
    engine.load({
      compiled,
      scenario,
      trips: [{ ...trip!, departS: 100 + departS }],
      params: { driver: { ...DEFAULT_SIM_PARAMS.driver, anticipation } },
    });
    let speed = 0,
      hardestMps2 = 0;
    for (let i = 0; i < 2000; i++) {
      engine.step(1);
      const snapshot = engine.snapshot();
      if (!snapshot.count) continue;
      hardestMps2 = Math.min(hardestMps2, (snapshot.speed[0]! - speed) / 0.1);
      speed = snapshot.speed[0]!;
    }
    expect(engine.metrics().trips.completed).toBe(1);
    return hardestMps2;
  };
  // It meets the second light red: it brakes on the movement before the short lane, not on it.
  expect(hardest(0, false)).toBeLessThan(-5);
  expect(hardest(0, true)).toBeGreaterThan(-3);
  // It meets it green: it drives as before.
  expect(hardest(30, true)).toBe(hardest(30, false));
});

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
