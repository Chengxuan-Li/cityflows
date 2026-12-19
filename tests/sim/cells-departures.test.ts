import { expect, test } from 'vitest';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { town } from '../../src/fixtures/town';
import { createEngine } from '../../src/sim/engine';
import { focusArea } from '../../src/sim/focus';
import { FAILED, PENDING, QUEUED_ORIGIN } from '../../src/sim/vehicle';
import { limit } from '../timeouts';
import { setup } from './fixtures';

// Traffic cells, Track 2 (note 17): `CellParams.departuresPerStep`. On the fixture town (persons
// with agendas and parking), all coarse, the cars that leave their origins in one step: without
// the limit a step lets several go at the morning's start; with a limit of one, no step lets more
// than one go, and the cars held back go on the next steps, so nearly as many have left by 07:30.

function run(departuresPerStep: number) {
  const city = town();
  const compiled = setup(city);
  const settings = { ...defaultScenario('town', 1), startS: 7 * 3600, endS: 11 * 3600 };
  settings.demand.personsPerResident = 0.3;
  settings.demand.modeChoice = { enabled: false };
  const population = generatePopulation(city, settings.demand);
  const trips = scheduleTrips(city, population, settings, compiled);
  const engine = createEngine();
  engine.load({
    compiled,
    trips,
    population,
    scenario: {
      ...settings,
      simParams: { farField: 'cells', cells: { laneKm: 6, departuresPerStep } },
    },
    farFieldFocus: focusArea({ minX: 1e6, minY: 1e6, maxX: 1e6 + 10, maxY: 1e6 + 10 }, 200),
  });
  const waiting = (state: number) => state === PENDING || state === QUEUED_ORIGIN;
  let before = Array.from(engine.probe().state.subarray(0, engine.probe().firstBus));
  let most = 0;
  let left = 0;
  while (engine.timeS + 1e-8 < 7.5 * 3600) {
    engine.step(1);
    const now = engine.probe().state;
    let leftNow = 0;
    for (let id = 0; id < before.length; id++)
      if (waiting(before[id]!) && !waiting(now[id]!) && now[id] !== FAILED) leftNow++;
    most = Math.max(most, leftNow);
    left += leftNow;
    before = Array.from(now.subarray(0, before.length));
  }
  return { most, left };
}

test(
  'a limit of one departure a step lets one car at most leave a step, and the rest go after',
  () => {
    const free = run(0);
    const limited = run(1);
    expect(free.most).toBeGreaterThan(1);
    expect(limited.most).toBe(1);
    expect(limited.left).toBeGreaterThan(0.95 * free.left);
  },
  limit(120_000),
);
