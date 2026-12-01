import { expect, test } from 'vitest';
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
  type BusCity,
  type Engine,
} from './bus-riders';

// TASK-455: live edits of a city whose buses carry riders.

const persons = [0, 1, 2, 3];
function start(departS = [400, 1000]) {
  const city = busStreet({ departS });
  const { engine, compiled } = load(city, commuters(city, [120, 130, 140, 150]));
  return { city, engine, compiled };
}
/** Everyone who set out is on the way, has come or is counted as failed. */
function assertConserved(engine: Engine) {
  const { started, completed, failed } = engine.metrics().persons!;
  const states = persons.map((person) => trip(engine, person).state);
  const count = (state: string) => states.filter((s) => s === state).length;
  expect(started).toBe(completed + failed + count('active'));
  expect([completed, failed]).toEqual([count('completed'), count('failed')]);
  // Nobody waits for ever.
  for (const person of persons)
    for (const { kind, state, startedS } of legs(engine, person))
      if (kind === 'wait' && state === 'active')
        expect(engine.timeS - startedS!).toBeLessThan(1900);
}
/** A road that moves every index behind it. */
const shifted = (city: BusCity) =>
  edited(city, (next) => {
    for (const [id, x] of [
      ['n:0', -500],
      ['n:00', -300],
    ] as const)
      next.nodes[id] = { ...structuredClone(next.nodes['n:1']!), id, pos: { x, y: 0 } };
    next.roads['r:0'] = {
      ...structuredClone(Object.values(next.roads)[0]!),
      id: 'r:0',
      from: 'n:0',
      to: 'n:00',
      centerline: [
        { x: -500, y: 0 },
        { x: -300, y: 0 },
      ],
      streetGroupId: null,
    };
    next.transit.stops['sp:1'] = {
      ...structuredClone(next.transit.stops['sp:104']!),
      id: 'sp:1',
      at: { kind: 'road', roadId: 'r:0', lane: 0, positionM: 50 },
    };
  });

test('T455 a live edit keeps riders', () => {
  // Walking to the stop, waiting, aboard and getting off, with every index moved and back.
  const { city, engine, compiled } = start();
  const plain = start();
  const other = shifted(city);
  for (const [i, atS] of [130, 250, 436, 500, 672, 690].entries()) {
    until(engine, atS);
    until(plain.engine, atS);
    const before = persons.map((person) => legs(engine, person));
    engine.patch(i % 2 ? compiled : other);
    expect(persons.map((person) => legs(engine, person))).toEqual(before);
    assertConserved(engine);
  }
  until(engine, 1500);
  until(plain.engine, 1500);
  for (const person of persons) {
    expect(ridden(engine, person)).toEqual(['pt:100@400']);
    expect(trip(engine, person).state).toBe('completed');
    const [was, is] = [legs(plain.engine, person), legs(engine, person)];
    expect(is.map(({ kind, startedS }) => [kind, startedS])).toEqual(
      was.map(({ kind, startedS }) => [kind, startedS]),
    );
  }
  expect(engine.metrics().transit).toMatchObject({ aboard: 0, waiting: 0, setDown: 0, gaveUp: 0 });
});

const withoutStop = (city: BusCity, id: string) =>
  edited(city, ({ transit }) => {
    delete transit.stops[id];
    for (const line of Object.values(transit.lines))
      for (const pattern of line.patterns)
        pattern.stops = pattern.stops.filter(({ stop }) => stop !== id);
  });

test('T455 at a deleted stop riders go on, and those aboard get off at the next', () => {
  // Waiting there: to the next stop of the line.
  const waiting = start();
  until(waiting.engine, 300);
  for (const person of persons) expect(kinds(waiting.engine, person)).toEqual(['walk', 'wait']);
  waiting.engine.patch(withoutStop(waiting.city, stopIds.homes));
  until(waiting.engine, 310);
  expect(waiting.engine.metrics().transit!.waiting).toBe(0);
  for (const person of persons)
    expect(kinds(waiting.engine, person)).toEqual(['walk', 'wait', 'walk']);
  until(waiting.engine, 3000);
  for (const person of persons) {
    expect(legs(waiting.engine, person)[4]).toMatchObject({ kind: 'ride', stop: 'sp:100' });
    expect(trip(waiting.engine, person).state).toBe('completed');
  }
  assertConserved(waiting.engine);

  // No bus left at all: by foot.
  const none = start([400]);
  until(none.engine, 300);
  none.engine.patch(
    edited(none.city, ({ transit }) => {
      transit.stops = {};
      transit.lines = {};
    }),
  );
  until(none.engine, 5000);
  for (const person of persons) {
    expect(kinds(none.engine, person)).toEqual(['walk', 'wait', 'walk']);
    expect(trip(none.engine, person).state).toBe('completed');
  }

  // On the way there.
  const walking = start();
  until(walking.engine, 152);
  walking.engine.patch(withoutStop(walking.city, stopIds.homes));
  until(walking.engine, 3000);
  for (const person of persons) {
    expect(ridden(walking.engine, person)).toHaveLength(1);
    expect(trip(walking.engine, person).state).toBe('completed');
  }

  // Aboard, where they would get off.
  const riding = start();
  until(riding.engine, 500);
  riding.engine.patch(withoutStop(riding.city, stopIds.offices));
  assertConserved(riding.engine);
  until(riding.engine, 3000);
  for (const person of persons) {
    expect(legs(riding.engine, person)[2]).toMatchObject({ kind: 'ride', toStop: 'sp:104' });
    expect(trip(riding.engine, person).state).toBe('completed');
  }
  expect(riding.engine.metrics().transit).toMatchObject({ setDown: 4, aboard: 0 });
});

test('T455 a bus whose road goes sets its riders down at its last stop', () => {
  const { city, engine } = start([400]);
  until(engine, 580);
  expect(engine.metrics().transit!.aboard).toBe(4);
  const second = Object.values(city.roads).find(({ id }) => id === roadOf(city, stopIds.middle))!;
  engine.patch(edited(city, (next) => delete next.roads[second.id]));
  until(engine, 5000);
  expect(engine.metrics().transit).toMatchObject({ aboard: 0, setDown: 4 });
  for (const person of persons) expect(trip(engine, person).state).not.toBe('active');
  assertConserved(engine);
});

test('T455 same edits at the same steps, same hash', () => {
  const runs = [start(), start()];
  const edits = [
    shifted(runs[0]!.city),
    withoutStop(runs[0]!.city, stopIds.homes),
    withoutStop(runs[0]!.city, stopIds.offices),
  ];
  for (let i = 0; i < 100; i++) {
    for (const { engine } of runs) {
      engine.step(100);
      if (i === 12 || i === 30 || i === 45) engine.patch(edits[[12, 30, 45].indexOf(i)]!);
    }
    expect(runs[0]!.engine.stateHash()).toBe(runs[1]!.engine.stateHash());
  }
  expect(runs[0]!.engine.metrics().transit).toEqual(runs[1]!.engine.metrics().transit);
});

function roadOf(city: BusCity, stop: string) {
  const { at } = city.transit.stops[stop]!;
  return at.kind === 'road' ? at.roadId : '';
}
