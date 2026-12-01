import { afterEach, expect, test, vi } from 'vitest';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { riderOf } from '../../src/demand/stations';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { createEngine } from '../../src/sim/engine';
import type { TrainDisruption } from '../../src/sim/trains/engine';
import { railStation } from '../demand/rail-station';
import { setup } from './fixtures';

// TASK-455: riders on the real times of their vehicles.

const disruptions: TrainDisruption[] = [];
vi.mock('../../src/sim/trains/engine', async (original) => {
  const actual = await original<typeof import('../../src/sim/trains/engine')>();
  const createTrains: typeof actual.createTrains = (rail, table, options) =>
    actual.createTrains(rail, table, { ...options, disruptions });
  return { ...actual, createTrains };
});
afterEach(() => {
  disruptions.length = 0;
});

/** The station with its S-Bahn on stateful trains, its track at the platform closed for a while. */
function station(fromS: number, toS: number, endS: number, trains: 'stateful' | 'timetable') {
  const { city } = railStation();
  const compiled = setup(city);
  const track = compiled.rail!.tracks.find(({ id }) => id === 'rt:4')!.idx;
  disruptions.push({ kind: 'closeTrack', track, fromS, toS });
  const scenario = { ...defaultScenario('station'), startS: 11 * 3600, endS };
  scenario.demand.personsPerResident = 0.5;
  const trips = scheduleTrips(city, generatePopulation(city, scenario.demand), scenario);
  const engine = createEngine();
  engine.load({ compiled, trips, scenario, params: { trains } });
  const out = trips.filter((t) => t.id.endsWith(':out') && riderOf(t.personId ?? ''));
  const started = (personId: string) =>
    engine.inspectPerson(personId)!.trips[0]!.legs[0]?.startedS ?? null;
  return { engine, trips, out, started };
}

test('T455 a background rider leaves when the late train stands', () => {
  const [closedS, openS] = [11.4 * 3600, 11.6 * 3600];
  const { engine, out, started } = station(closedS, openS, 12.5 * 3600, 'stateful');
  engine.step(10 * Math.round(openS - 5 - 11 * 3600));
  const late = out.filter((t) => {
    const { arrivalS } = riderOf(t.personId!)!;
    return arrivalS > closedS + 60 && arrivalS < openS - 60;
  });
  expect(late.length).toBeGreaterThan(5);
  // They sit in the trains that wait: in the map, or outside it.
  const aboard = new Set(engine.snapshot().transit!.vehicles.flatMap(({ riders }) => riders));
  for (const { personId } of late) {
    expect(started(personId!)).toBeNull();
    expect(aboard.has(personId!)).toBe(true);
  }
  engine.step(10 * 2400);
  for (const { personId, departS } of late) {
    expect(started(personId!)!).toBeGreaterThan(openS);
    expect(departS).toBeLessThan(openS);
  }
  // Where nothing is late, as by the plan.
  const before = out.filter((t) => riderOf(t.personId!)!.arrivalS < closedS - 300);
  expect(before.length).toBeGreaterThan(5);
  for (const { personId, departS } of before)
    expect(Math.abs(started(personId!)! - departS)).toBeLessThan(0.11);
  // Every one of them came.
  const due = out.filter((t) => riderOf(t.personId!)!.arrivalS < engine.timeS - 900);
  for (const { personId } of due) expect(started(personId!)).not.toBeNull();

  // On the timetable they walk by the plan, as before.
  const plan = station(closedS, openS, 12.5 * 3600, 'timetable');
  plan.engine.step(10 * 4200);
  for (const { personId, departS } of plan.out)
    if (departS < plan.engine.timeS - 1)
      expect(Math.abs(plan.started(personId!)! - departS)).toBeLessThan(0.11);
});

test('T455 a background rider gives up on a train that does not come', () => {
  const { engine } = station(12.2 * 3600, 20 * 3600, 14 * 3600, 'stateful');
  engine.step(10 * 3 * 3600);
  const { gaveUp, waits } = engine.metrics().transit!;
  expect(gaveUp).toBeGreaterThan(0);
  expect(waits.maxS).toBeLessThanOrEqual(1800);
});
