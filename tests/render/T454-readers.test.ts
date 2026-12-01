import { expect, test } from 'vitest';
import { operatingCrossing } from '../../src/fixtures/operating-crossings';
import { compileRail, type RailGraph } from '../../src/network/rail';
import { platformDepartures, serviceDwellS, trainTimetable } from '../../src/network/trains';
import { plannedTrains, railTimetable } from '../../src/network/trams';
import { departureDisplay, displaySource } from '../../src/render/station-furniture';
import { createStatefulMover } from '../../src/sim/trains/stateful';

function lineWithHalt(): RailGraph {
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
  return compileRail(city)!;
}

/** A train kept `lateS` longer at the halt, then run on for 20 s of that. */
function atHalt(rail: RailGraph, lateS: number) {
  const mover = createStatefulMover(rail, railTimetable(rail), [12], 0.1, 0);
  const { trains } = mover;
  const none = new Uint8Array(rail.facilities!.length);
  const step = () => mover.step(trains.timeS, none);
  let run = trains.active().find((r) => !Number.isNaN(r.leaveS));
  while (!run) {
    step();
    run = trains.active().find((r) => !Number.isNaN(r.leaveS));
  }
  const leaveS = run.leaveS;
  trains.holdUntil(run.seq, leaveS + lateS);
  const to = (timeS: number) => {
    while (trains.timeS < timeS - 1e-6) step();
  };
  return { mover, trains, run, leaveS, to };
}

test('T454 a display shows a late train at its platform, the plan does not', () => {
  const rail = lineWithHalt(),
    table = trainTimetable(rail);
  const { mover, trains, run, leaveS, to } = atHalt(rail, 130);
  to(leaveS + 20);
  const runs = mover.status()!;
  expect(runs.find((r) => r.id === run.id)!.held).toMatchObject({ cause: 'stop' });
  const [late, next] = platformDepartures(rail, railTimetable(rail), 'rp:1', trains.timeS, 3, runs);
  const [planned] = platformDepartures(rail, table, 'rp:1', trains.timeS, 3);
  // The plan has this train gone.
  expect(late!.departureS).toBeCloseTo(leaveS + 130, 6);
  expect(late!.lateS).toBeCloseTo(130, 1);
  expect(next!.departureS).toBeCloseTo(planned!.departureS, 1);
  const live = departureDisplay(rail, table, 'rp:1', trains.timeS, displaySource({ runs }, true));
  expect(live.header).toBe('Departures');
  expect(live.rows[0]).toMatch(/^S-Bahn S +now \+2$/);
  // Without states of their own, and with nothing running.
  const off = departureDisplay(rail, table, 'rp:1', trains.timeS);
  expect(departureDisplay(rail, table, 'rp:1', trains.timeS, displaySource({}, false))).toEqual(
    off,
  );
  expect(
    departureDisplay(rail, table, 'rp:1', trains.timeS, displaySource(undefined, false)),
  ).toEqual(off);
  expect(off.rows.join()).not.toContain('+');
  expect(
    departureDisplay(rail, table, 'rp:1', trains.timeS, displaySource(undefined, true)),
  ).toEqual({ ...off, header: 'Departures · planned' });
  // Gone, it leaves the display.
  to(leaveS + 131);
  const gone = platformDepartures(
    rail,
    railTimetable(rail),
    'rp:1',
    trains.timeS,
    3,
    mover.status()!,
  );
  expect(gone[0]!.departureS).toBeGreaterThan(leaveS + 150);
});

test('T454 the poses and calls of a run show the late train, the plan does not', () => {
  const rail = lineWithHalt(),
    table = railTimetable(rail);
  const { mover, trains, run, leaveS, to } = atHalt(rail, 100);
  to(leaveS + 100 + 10);
  const pose = mover.poses().find((p) => p.id === run.id)!;
  const plan = plannedTrains(rail, trains.timeS);
  const plannedPose = plan.poses().find((p) => p.id === run.id)!;
  expect(plannedPose.positionM - pose.positionM).toBeGreaterThan(300);
  expect(pose.speedMps).toBeGreaterThan(0);
  expect(mover.status()!.find((r) => r.id === run.id)!.delayS).toBeGreaterThan(99);
  // Before it left: its call there, as it happened and as it will.
  const second = atHalt(rail, 100);
  second.to(second.leaveS + 5);
  const [call] = second.mover.status()!.find((r) => r.id === second.run.id)!.calls;
  expect(call!.arrivalS).toBeCloseTo(call!.plannedS, 1);
  expect(call!.departureS - call!.arrivalS).toBeCloseTo(
    serviceDwellS(table.routes[0]!.kind) + 100,
    1,
  );
});
