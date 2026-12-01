import type { RailGraph } from '../../network/rail';
import {
  plannedCalls,
  serviceDwellS,
  trainPoseAt,
  type RailRun,
  type TrainTimetable,
} from '../../network/trains';
import { createTrains, TRAIN_DT_S, type TrainRun, type Trains } from './engine';
import { pathPasses } from './crossings';
import { timeAtPath } from './motion';
import { CROSSING_CLOSED, CROSSING_OPEN, CROSSING_WARNING, type RailMover } from './mover';

export interface StatefulMover extends RailMover {
  readonly rail: RailGraph;
  readonly trains: Trains;
}

/** A crossing stays closed this long after the tail has left it, and warns this long before it
 * closes: the timetable mover's. */
const CLEAR_S = 1;
const WARN_S = 3;

const sameRail = (a: StatefulMover, rail: RailGraph, table: TrainTimetable) =>
  a.table.hash === table.hash &&
  a.rail.tracks.length === rail.tracks.length &&
  rail.tracks.every(
    (t, i) => t.id === a.rail.tracks[i]!.id && t.lengthM === a.rail.tracks[i]!.lengthM,
  );

/**
 * TASK-454: trains with blocks, braking, dwell and delay (`createTrains`) as the run's mover.
 * Started early enough by the longest route's duration that the trains under way at `startS` are
 * in the map. A live edit of the roads keeps `previous`'s trains and links the crossings again;
 * other tracks or another timetable (no live edit makes them) start anew.
 *
 * A road vehicle on a crossing does not stop a train here: `occupied` is not read yet.
 */
export function createStatefulMover(
  rail: RailGraph,
  table: TrainTimetable,
  warningsS: readonly number[],
  dtS: number,
  startS: number,
  previous?: StatefulMover,
): StatefulMover {
  const kept = previous && sameRail(previous, rail, table) ? previous.trains : undefined;
  const trains =
    kept ??
    createTrains(rail, table, {
      fromS: startS - Math.ceil(Math.max(0, ...table.routes.map((r) => r.durationS))),
    });
  if (kept) trains.relink(rail);
  else trains.runTo(startS);
  const { lines } = trains.layout;
  const facilities = rail.facilities ?? [];
  const served = new Uint8Array(facilities.length);
  table.routes.forEach((route, r) => {
    for (const pass of pathPasses(rail, route, lines[r]!.motion.turnM)) served[pass.facility] = 1;
  });
  const horizonS = Math.max(0, ...warningsS);
  const inS = new Float64Array(facilities.length);
  const onS = new Float64Array(facilities.length).fill(-Infinity);

  /** The timetable's age at a train's position; at a stop it counts its dwell and waits at the
   * dwell's end for the train to leave. */
  function ageS(run: TrainRun) {
    const { motion } = lines[run.route]!;
    const stop = Number.isNaN(run.leaveS) ? undefined : motion.stops[run.stop]!;
    if (!stop) return timeAtPath(motion, run.body.atM);
    const stoodS = trains.timeS - run.calls[run.stop]!.arrivalS;
    return stop.arrivalS + Math.min(stoodS, stop.dwellS - TRAIN_DT_S);
  }
  const running = () => trains.active().filter((run) => run.state === 'running');
  const view = (run: TrainRun): RailRun => ({
    departure: run.departure,
    cycle: run.cycle,
    ageS: ageS(run),
    delayS: run.delayS,
    held: run.hold !== null && run.body.w === 0 && Number.isNaN(run.leaveS),
  });
  return {
    rail,
    table,
    trains,
    served,
    controlled: true,
    step: (timeS) => trains.runTo(timeS + dtS),
    settle() {},
    crossings(states) {
      inS.fill(Infinity);
      trains.passTimes(inS, horizonS);
      for (let f = 0; f < states.length; f++) {
        if (inS[f] === 0) onS[f] = trains.timeS;
        const state =
          inS[f]! <= warningsS[f]! - WARN_S || trains.timeS <= onS[f]! + CLEAR_S
            ? CROSSING_CLOSED
            : inS[f]! <= warningsS[f]!
              ? CROSSING_WARNING
              : CROSSING_OPEN;
        states[f] = Math.max(states[f]!, state);
      }
    },
    runs: () => running().map(view),
    poses: () =>
      running().flatMap((run) => {
        const pose = trainPoseAt(rail, table, run.departure, run.cycle, ageS(run));
        if (!pose) return [];
        return { ...pose, speedMps: Math.sqrt(run.body.w) };
      }),
    calls(view) {
      const run = trains
        .active()
        .find((r) => r.departure === view.departure && r.cycle === view.cycle);
      if (!run) return plannedCalls(table, view);
      const { stops } = lines[run.route]!.motion;
      const dwellS = serviceDwellS(table.routes[run.route]!.kind);
      return stops.slice(run.stop).flatMap((s, i) => {
        if (s.stop === -1) return [];
        const plannedS = run.dueS + s.arrivalS;
        if (i === 0 && !Number.isNaN(run.leaveS))
          return {
            stop: s.stop,
            plannedS,
            arrivalS: run.calls[run.stop]!.arrivalS,
            departureS: Math.max(run.leaveS, run.holdUntilS),
          };
        const arrivalS = plannedS + run.delayS;
        return { stop: s.stop, plannedS, arrivalS, departureS: arrivalS + dwellS };
      });
    },
    hash: () => trains.hash(),
  };
}
