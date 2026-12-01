import { afterEach, expect, test } from 'vitest';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { createEngine } from '../../src/sim/engine';
import { trainBoarding } from '../../src/transit/boarding';
import { railStation } from '../demand/rail-station';
import { busStreet, commuters, load, until } from './bus-riders';
import { setup } from './fixtures';

// TASK-455: dwell by the persons in the doors.

/** How long the bus stands at each call with `count` riders from Homes to Offices. */
function dwells(count: number, options: Parameters<typeof busStreet>[0] = {}) {
  const city = busStreet({ boardS: 5, alightS: 3, ...options });
  const leave = Array.from({ length: count }, (_, i) => 110 + i);
  const { engine } = load(city, commuters(city, leave));
  until(engine, 1500);
  const { calls, state } = engine.busRuns()[0]!;
  expect(state).toBe('done');
  expect(calls[1]!.boarded).toBe(count);
  expect(calls[3]!.alighted).toBe(count);
  return calls.map(({ arrivedS, departedS }) => departedS! - arrivedS!);
}

test('T455 one more person, one boarding time more', () => {
  for (const count of [3, 4, 5]) {
    const [, homes, middle, offices] = dwells(count);
    expect(homes).toBeCloseTo(5 * count, 1);
    expect(middle).toBeCloseTo(10, 1);
    expect(offices).toBeCloseTo(Math.max(10, 3 * count), 1);
  }
  // Nobody else is left: they are all through before the doors close.
  expect(dwells(4, { boardS: 10 })[1]).toBeCloseTo(40, 1);
});

test('T455 an empty call dwells the floor', () => {
  for (const dwellS of [10, 25]) {
    const [, homes, middle, offices] = dwells(0, { dwellS });
    for (const s of [homes, middle, offices]) expect(s).toBeCloseTo(dwellS, 1);
  }
  // As does one whose persons are quicker.
  expect(dwells(1)[1]).toBeCloseTo(10, 1);
});

test('T455 one who comes while the doors are open keeps them open', () => {
  // The walk to the stop takes 39 s; the bus stands there from 434 s, and 60 s at least.
  const city = busStreet({ boardS: 50, dwellS: 60 });
  const { engine } = load(city, commuters(city, [120, 415]));
  until(engine, 1500);
  const { arrivedS, departedS, boarded } = engine.busRuns()[0]!.calls[1]!;
  expect(boarded).toBe(2);
  expect(departedS! - arrivedS!).toBeCloseTo(100, 0);
});

const { alightS } = trainBoarding.sbahn;
afterEach(() => {
  trainBoarding.sbahn.alightS = alightS;
});

test('T455 a stateful train stands while its riders get off, others as planned', () => {
  const longest = (seconds: number, trains: 'stateful' | 'timetable') => {
    trainBoarding.sbahn.alightS = seconds;
    const { city } = railStation();
    const scenario = { ...defaultScenario('station'), startS: 8 * 3600, endS: 8.5 * 3600 };
    scenario.demand.personsPerResident = 0.5;
    const trips = scheduleTrips(city, generatePopulation(city, scenario.demand), scenario);
    const engine = createEngine();
    engine.load({ compiled: setup(city), trips, scenario, params: { trains } });
    const stood = new Map<string, number>();
    for (let i = 0; i < 18_000; i++) {
      engine.step();
      for (const { id, kind, speedMps } of engine.snapshot().rail!.trains)
        if (kind === 'sbahn' && speedMps === 0) stood.set(id, (stood.get(id) ?? 0) + 0.1);
    }
    const line = engine.metrics().transit!.lines.find(({ kind }) => kind === 'sbahn')!;
    expect(line.riderAlightings).toBeGreaterThan(50);
    return Math.max(...stood.values());
  };
  expect(longest(0.1, 'stateful')).toBeCloseTo(40, 0);
  expect(longest(3, 'stateful')).toBeGreaterThan(50);
  expect(longest(3, 'timetable')).toBeCloseTo(40, 0);
});
