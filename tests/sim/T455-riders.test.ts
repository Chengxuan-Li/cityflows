import { afterEach, expect, test, vi } from 'vitest';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { riderOf } from '../../src/demand/stations';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { createEngine } from '../../src/sim/engine';
import type { TrainDisruption } from '../../src/sim/trains/engine';
import { railStation } from '../demand/rail-station';
import {
  busStreet,
  commuters,
  edited,
  kinds,
  legs,
  load,
  ridden,
  stopIds,
  trip,
  until,
  type Engine,
} from './bus-riders';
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

const calls = (engine: Engine, run: string) =>
  engine.busRuns().find((record) => record.run === run)!.calls;

test('T455 a late bus boards its riders when it comes', () => {
  const city = busStreet();
  city.transit.disruptions = [
    { kind: 'speedLimit', line: 'ln:100', factor: 0.2, fromS: 0, toS: 7200 },
  ];
  const { engine } = load(city, commuters(city, [120, 130]));
  until(engine, 430);
  const call = () => calls(engine, 'pt:100@400')[1]!;
  expect(call().plannedDepartS).toBeLessThan(430);
  expect(engine.metrics().transit).toMatchObject({ waiting: 2, aboard: 0 });
  until(engine, 520);
  expect(call().arrivedS! - call().plannedArriveS).toBeGreaterThan(40);
  for (const person of [0, 1]) {
    const [, wait, ride] = legs(engine, person);
    expect(wait!.arrivedS!).toBeGreaterThan(call().arrivedS!);
    expect(wait!.arrivedS!).toBeLessThan(call().departedS! + 0.2);
    expect(ride).toMatchObject({ vehicle: 'pt:100@400', stop: stopIds.homes });
  }
  until(engine, 2400);
  for (const person of [0, 1]) {
    expect(trip(engine, person).state).toBe('completed');
    expect(legs(engine, person)[2]!.arrivedS!).toBeGreaterThan(
      calls(engine, 'pt:100@400')[3]!.arrivedS!,
    );
  }
  // The ledger knows them.
  expect(calls(engine, 'pt:100@400').map(({ boarded, alighted }) => [boarded, alighted])).toEqual([
    [0, 0],
    [2, 0],
    [0, 0],
    [0, 2],
    [0, 0],
  ]);
});

test('T455 a full bus leaves riders for the next', () => {
  const city = busStreet({ departS: [400, 1000], places: 2 });
  const { engine } = load(city, commuters(city, [120, 130, 140]));
  until(engine, 900);
  expect(engine.metrics().transit).toMatchObject({ deniedBoardings: 1, waiting: 1 });
  expect(calls(engine, 'pt:100@400')[1]).toMatchObject({ boarded: 2, denied: 1, load: 2 });
  until(engine, 2000);
  expect([0, 1, 2].map((person) => ridden(engine, person))).toEqual([
    ['pt:100@400'],
    ['pt:100@400'],
    ['pt:101@1000'],
  ]);
  expect([0, 1, 2].map((person) => trip(engine, person).state)).toEqual(
    Array<string>(3).fill('completed'),
  );
});

test('T455 a bus whose places are assumed has those of the data sheet', () => {
  const city = busStreet({ places: 70 });
  const capacity = () =>
    load(city, commuters(city, [120])).engine.metrics().transit!.lines[0]!.capacity;
  expect(capacity()).toBe(70);
  city.transit.vehicleTypes['vt:1']!.provenance = { source: 'generated', inferred: ['places'] };
  expect(capacity()).toBe(83);
});

test("T455 a cancelled run's riders take the next or give up at 30 min", () => {
  const cancelled = (departS: number[]) => {
    const city = busStreet({ departS });
    const { engine } = load(city, commuters(city, [120]));
    until(engine, 200);
    expect(kinds(engine, 0)).toEqual(['walk', 'wait']);
    engine.patch(
      edited(city, ({ transit }) => {
        transit.disruptions = [{ kind: 'cancelTrips', line: 'ln:100', fromS: 0, toS: 7200 }];
      }),
    );
    return engine;
  };
  const next = cancelled([400, 1000]);
  until(next, 2000);
  expect(ridden(next, 0)).toEqual(['pt:101@1000']);
  expect(trip(next, 0).state).toBe('completed');
  expect(next.metrics().transit).toMatchObject({ gaveUp: 0, waiting: 0, aboard: 0 });

  const none = cancelled([400]);
  const since = legs(none, 0)[1]!.startedS!;
  until(none, since + 1795);
  expect(kinds(none, 0)).toEqual(['walk', 'wait']);
  until(none, since + 1810);
  expect(kinds(none, 0)).toEqual(['walk', 'wait', 'walk']);
  expect(none.metrics().transit).toMatchObject({ gaveUp: 1, waiting: 0 });
  until(none, 5000);
  expect(trip(none, 0).state).toBe('completed');
});

test('T455 riders of a closed stop go to the next one, and plan around it', () => {
  const closed = (fromS: number) => ({
    kind: 'closeStop' as const,
    stop: stopIds.homes,
    fromS,
    toS: 7200,
  });
  const city = busStreet();
  const { engine } = load(city, commuters(city, [120]));
  until(engine, 200);
  engine.patch(
    edited(city, ({ transit }) => {
      transit.disruptions = [closed(0)];
    }),
  );
  until(engine, 2000);
  expect(kinds(engine, 0)).toEqual(['walk', 'wait', 'walk', 'wait', 'ride', 'walk']);
  expect(legs(engine, 0)[4]).toMatchObject({ stop: 'sp:100', vehicle: 'pt:100@400' });
  expect(trip(engine, 0).state).toBe('completed');

  city.transit.disruptions = [closed(0)];
  const known = load(city, commuters(city, [120])).engine;
  until(known, 2000);
  expect(kinds(known, 0)).toEqual(['walk', 'wait', 'ride', 'walk']);
  expect(legs(known, 0)[1]!.stop).toBe('sp:100');
  // Where they would get off is closed as they ride: off at the next call, and on by foot.
  const open = busStreet();
  const riding = load(open, commuters(open, [120])).engine;
  until(riding, 500);
  expect(kinds(riding, 0)).toEqual(['walk', 'wait', 'ride']);
  riding.patch(
    edited(open, ({ transit }) => {
      transit.disruptions = [{ ...closed(0), stop: stopIds.offices }];
    }),
  );
  until(riding, 2000);
  expect(legs(riding, 0)[2]).toMatchObject({ toStop: 'sp:104' });
  expect(trip(riding, 0).state).toBe('completed');
  expect(riding.metrics().transit!.setDown).toBe(1);
});
