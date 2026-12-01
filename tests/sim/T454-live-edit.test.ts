import { expect, test } from 'vitest';
import { operatingCrossing } from '../../src/fixtures/operating-crossings';
import { createEditor } from '../../src/editor';
import { createEngine } from '../../src/sim/engine';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { createRailCrossings, CROSSING_CLOSED, CROSSING_OPEN } from '../../src/sim/rail-crossings';
import { createVehicles } from '../../src/sim/vehicle';
import type { City } from '../../src/schema';
import { scenario, setup } from './fixtures';

const params = { ...DEFAULT_SIM_PARAMS, trains: 'stateful' as const };

/** The crossing's line with a stop 500 m before it; the road is linked to it or not. */
function cityWithStop(linked: boolean): City {
  const city = operatingCrossing();
  city.rail!.platforms['rp:1'] = {
    id: 'rp:1',
    shape: { kind: 'point', pos: { x: 3, y: -500 } },
    name: 'Halt',
    station: 'p:1',
    mode: 'rail',
    layer: 0,
    tracks: ['rt:1'],
  };
  if (!linked)
    for (const road of Object.values(city.roads)) road.provenance = { source: 'generated' };
  return city;
}
const controlOf = (
  city: City,
  startS: number,
  previous?: ReturnType<typeof createRailCrossings>,
) => {
  const compiled = setup(city);
  const vehicles = createVehicles(1, compiled.lanes.length, compiled.movements.length);
  return createRailCrossings(
    compiled,
    vehicles,
    params,
    startS,
    () => false,
    previous?.clocks(),
    undefined,
    false,
    previous?.trains,
  )!;
};

/** A train kept 100 s at its stop. */
function lateTrain(linked: boolean) {
  const control = controlOf(cityWithStop(linked), 0);
  const { trains } = control.trains!;
  let tick = 0;
  const step = () => control.step(tick++ * 0.1);
  let run = trains.active().find((r) => !Number.isNaN(r.leaveS));
  while (!run) {
    step();
    run = trains.active().find((r) => !Number.isNaN(r.leaveS));
  }
  trains.holdUntil(run.seq, run.leaveS + 100);
  for (const until = run.leaveS + 105; trains.timeS < until;) step();
  expect(run.delayS).toBeGreaterThan(95);
  return { control, run, timeS: trains.timeS };
}

test("T454 a road edit keeps every train's state", () => {
  const { control, run, timeS } = lateTrain(true);
  const before = control.snapshot(),
    hash = control.trainsHash();
  const city = cityWithStop(true);
  for (const road of Object.values(city.roads)) road.speedLimitMps = 9;
  city.version++;
  const next = controlOf(city, timeS, control);
  expect(next.trainsHash()).toBe(hash);
  expect(next.snapshot().trains).toEqual(before.trains);
  expect(next.services()!.find((s) => s.departure === run.departure)!.delayS).toBeGreaterThan(95);
  // And goes on from it: at the crossing 100 s after the plan's train.
  const planned = controlOf(city, timeS).snapshot().trains;
  expect(planned).not.toEqual(before.trains);
});

test('T454 a moved crossing is linked again', () => {
  const { control, run, timeS } = lateTrain(false);
  expect(control.trains!.served[0] ?? 0).toBe(0);
  const next = controlOf(cityWithStop(true), timeS, control);
  expect(next.trains!.served[0]).toBe(1);
  expect(next.snapshot().crossings[0]).toBe(CROSSING_OPEN);
  // The late train closes it, with the full warning, when it comes.
  let closedS = NaN,
    noseS = NaN;
  for (let i = 0; i < 1200 && Number.isNaN(noseS); i++) {
    next.step(timeS + i * 0.1);
    const { crossings, trains } = next.snapshot();
    if (crossings[0] === CROSSING_CLOSED && Number.isNaN(closedS)) closedS = timeS + i * 0.1;
    const train = trains.find((t) => t.positionM === Math.max(...trains.map((p) => p.positionM)))!;
    if (train.positionM + 135 / 2 >= 998) noseS = timeS + i * 0.1;
  }
  expect(run.delayS).toBeGreaterThan(95);
  expect(noseS - closedS).toBeGreaterThan(9);
  expect(noseS - closedS).toBeLessThan(25);
});

test('T454 an edit keeps a crossing claimed and closed, and gives it to a train too near to brake', () => {
  for (const linked of [true, false]) {
    const { control, run, timeS } = lateTrain(linked);
    const { trains } = control.trains!;
    let tick = 0;
    // The nose 20 m before the crossing: claimed by now, and past braking for.
    const nose = () => run.body.atM + 135 / 2;
    while (nose() < 978) control.step(timeS + tick++ * 0.1);
    const before = control.snapshot();
    expect(run.passHead).toBe(linked ? 1 : 0);
    const city = cityWithStop(true);
    city.version++;
    const next = controlOf(city, trains.timeS, control);
    expect(run.passHead).toBe(1);
    if (linked) expect(next.snapshot()).toEqual(before);
    let closed = 0;
    for (const fromS = timeS + tick * 0.1; nose() - 135 < 1005;) {
      next.step(fromS + closed * 0.1);
      closed++;
      expect(run.body.w).toBeGreaterThan(90);
      const { crossings } = next.snapshot();
      // Warned from the edit on where there was no crossing before.
      if (linked || closed > 31) expect(crossings[0]).toBe(CROSSING_CLOSED);
      else expect(crossings[0]).not.toBe(CROSSING_OPEN);
    }
    for (let i = 0; i < 15; i++) next.step(trains.timeS);
    expect(next.snapshot().crossings[0]).toBe(CROSSING_OPEN);
  }
});

test('T454 the engine carries the trains over an edit, and hashes them', () => {
  const load = (trains: 'timetable' | 'stateful') => {
    const editor = createEditor(cityWithStop(true));
    const engine = createEngine();
    engine.load({
      compiled: editor.compiled,
      trips: [],
      scenario: { ...scenario(), startS: 175 },
      params: { trains },
    });
    return { editor, engine };
  };
  const on = load('stateful'),
    again = load('stateful'),
    off = load('timetable');
  for (const { engine } of [on, again, off]) engine.step(12000);
  expect(on.engine.stateHash()).toBe(again.engine.stateHash());
  expect(on.engine.stateHash()).not.toBe(off.engine.stateHash());
  const road = Object.keys(on.editor.city.roads)[0]!;
  expect(on.editor.apply({ kind: 'setRoadAttributes', roadId: road, speedLimitMps: 9 }).ok).toBe(
    true,
  );
  on.engine.patch(on.editor.compiled);
  expect(on.engine.stateHash()).toBe(again.engine.stateHash());
  expect(on.engine.snapshot().rail!.trains).toEqual(again.engine.snapshot().rail!.trains);
  for (const { engine } of [on, again]) engine.step(600);
  expect(on.engine.snapshot().rail!.trains).toEqual(again.engine.snapshot().rail!.trains);
});
