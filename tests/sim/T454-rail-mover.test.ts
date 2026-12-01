import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import { operatingCrossing } from '../../src/fixtures/operating-crossings';
import { compileRail, type RailGraph } from '../../src/network/rail';
import {
  plannedCalls,
  serviceDwellS,
  trainPoseAt,
  trainRunId,
  trainsAt,
  type TrainPose,
} from '../../src/network/trains';
import { plannedTrains, railTimetable, tracksInService } from '../../src/network/trams';
import { openProject } from '../../src/project/open';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { createTimetableMover } from '../../src/sim/trains/timetable';
import { setup } from './fixtures';

let zurich: RailGraph;
beforeAll(async () => {
  const opened = await openProject(
    readFileSync('fixtures/projects/zurich-airport.cityflows.json', 'utf8'),
  );
  if (!opened.ok) throw new Error(opened.error);
  zurich = compileRail(opened.project.city)!;
});

test('T454 the timetable adapter gives the same poses to the bit', () => {
  const table = railTimetable(zurich);
  // Crossings with no road: every train keeps to its clock, so the mover only adds steps up.
  const mover = createTimetableMover(
    zurich,
    table,
    (zurich.facilities ?? []).map(() => 12),
    0.1,
    7 * 3600,
  );
  const occupied = new Uint8Array(zurich.facilities?.length ?? 0);
  for (let i = 0; i < 1200; i++) {
    if (i % 100 === 0) {
      const timeS = 7 * 3600 + i / 10;
      // The old table's own reading, run by run.
      const expected: TrainPose[] = [];
      table.departures.forEach((departure, index) => {
        const { durationS } = table.routes[departure.route]!;
        const newest = Math.floor((timeS - departure.timeS) / table.periodS);
        for (let k = newest; k >= newest - Math.ceil(durationS / table.periodS); k--) {
          const age = timeS - departure.timeS - k * table.periodS;
          const pose = trainPoseAt(zurich, table, index, k, age);
          if (pose) expected.push(pose);
        }
      });
      expect(expected.length).toBeGreaterThan(3);
      const planned = plannedTrains(zurich, timeS);
      expect(planned.poses()).toEqual(expected);
      expect(trainsAt(zurich, table, timeS)).toEqual(expected);
      expect(planned.runs().map((run) => trainRunId(table, run))).toEqual(
        expected.map((pose) => pose.id),
      );
      // The mover's, at the clocks it keeps.
      expect(mover.poses()).toEqual(
        mover
          .runs()
          .flatMap((run) => trainPoseAt(zurich, table, run.departure, run.cycle, run.ageS) ?? []),
      );
      expect(
        mover
          .poses()
          .map((pose) => pose.id)
          .sort(),
      ).toEqual(expected.map((pose) => pose.id).sort());
      for (const pose of mover.poses())
        expect(
          Math.abs(pose.positionM - expected.find((p) => p.id === pose.id)!.positionM),
        ).toBeLessThan(1e-6);
    }
    mover.step(7 * 3600 + i / 10, occupied);
  }
  expect(tracksInService(zurich)).toEqual(
    new Set(table.routes.flatMap((r) => r.sections.map((s) => s.track))),
  );
});

test('T454 a train held at a crossing keeps its id, is late by the wait and calls that much later', () => {
  const compiled = setup(operatingCrossing());
  const rail = compiled.rail!,
    table = railTimetable(rail);
  const mover = createTimetableMover(rail, table, [12], DEFAULT_SIM_PARAMS.dtS, 100);
  const occupied = Uint8Array.of(1);
  let heldS = 0;
  for (let i = 0; i < 1500; i++) {
    if (i === 1400) occupied[0] = 0;
    mover.step(100 + i * 0.1, occupied);
    if (mover.runs()[0]?.held) heldS += 0.1;
  }
  const run = mover.runs()[0]!;
  expect(heldS).toBeGreaterThan(5);
  expect(run.held).toBe(false);
  expect(run.delayS).toBeCloseTo(heldS, 6);
  expect(mover.poses()[0]!.id).toBe(trainRunId(table, run));
  const stops = railTimetable(zurich);
  const departure = stops.departures.findIndex((d) => stops.routes[d.route]!.stops.length > 1);
  const route = stops.routes[stops.departures[departure]!.route]!;
  const ageS = route.stops[0]!.arrivalS + 5;
  const calls = plannedCalls(stops, { departure, cycle: 0, ageS, delayS: 30, held: false });
  // Standing at its first stop: that call is not over.
  expect(calls.map((c) => c.stop)).toEqual(route.stops.map((_, i) => i));
  for (const call of calls) {
    expect(call.plannedS).toBe(
      stops.departures[departure]!.timeS + route.stops[call.stop]!.arrivalS,
    );
    expect(call.arrivalS - call.plannedS).toBeCloseTo(30, 9);
    expect(call.departureS - call.arrivalS).toBeCloseTo(serviceDwellS(route.kind), 9);
  }
});
