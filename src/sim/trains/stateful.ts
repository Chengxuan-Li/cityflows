import type { CTransit } from '../../network';
import type { RailGraph } from '../../network/rail';
import {
  plannedCalls,
  serviceDwellS,
  trainPoseAt,
  type RailCall,
  type RailRun,
  type TrainHeld,
  type TrainTimetable,
} from '../../network/trains';
import {
  createTrains,
  TRAIN_DT_S,
  type TrainDisruption,
  type TrainRun,
  type Trains,
} from './engine';
import { WARN_S } from './crossings';
import { timeAtPath } from './motion';
import { CROSSING_CLOSED, CROSSING_WARNING, type RailMover } from './mover';

export interface StatefulMover extends RailMover {
  readonly rail: RailGraph;
  readonly trains: Trains;
  /** TASK-489: the plan's disruptions after an edit of nothing else. */
  disrupt(transit: CTransit | undefined): void;
}

/**
 * TASK-489: the plan's disruptions as the trains take them. A closed track (`blockTrack`) is its
 * block closed; an extra dwell holds the runs of the line's patterns that the timetable has due at
 * the stop within the window. The timetable's routes are the rail lines of the plan, those of trains
 * and then those of trams (`railTimetable`); a timetable derived from the tracks has no line.
 */
export function trainDisruptions(
  rail: RailGraph,
  table: TrainTimetable,
  transit: CTransit | undefined,
): TrainDisruption[] {
  const list = transit?.disruptions ?? [];
  if (!list.length) return [];
  const patterns = [
    ...(rail.lines ?? []).filter(({ kind }) => kind !== 'tram'),
    ...(rail.lines ?? []).filter(({ kind }) => kind === 'tram'),
  ].map(({ pattern }) => pattern);
  const tracks = new Map(rail.tracks.map(({ id, idx }) => [id, idx]));
  return list.flatMap((d): TrainDisruption[] => {
    const { fromS, toS } = d;
    if (d.kind === 'blockTrack') {
      const track = tracks.get(d.track);
      return track === undefined ? [] : [{ kind: 'closeTrack', track, fromS, toS }];
    }
    if (d.kind !== 'dwell') return [];
    const line = transit!.index.line.get(d.line);
    const ref = transit!.stops[transit!.index.stop.get(d.stop) ?? -1]?.ref;
    const own = new Set(transit!.patterns.filter((p) => p.line === line).map(({ id }) => id));
    return table.routes.flatMap((route, r) =>
      own.has(patterns[r] ?? '')
        ? route.stops.flatMap(({ platform }, routeStop) =>
            platform === ref
              ? [{ kind: 'dwellDue' as const, route: r, routeStop, extraS: d.extraS, fromS, toS }]
              : [],
          )
        : [],
    );
  });
}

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
 * A crossing is a block: a train claims it before it would have to brake for it, once the road is
 * closed, warned and empty, and the road opens again behind its tail.
 */
export function createStatefulMover(
  rail: RailGraph,
  table: TrainTimetable,
  warningsS: readonly number[],
  dtS: number,
  startS: number,
  previous?: StatefulMover,
  /** TASK-489: the plan whose disruptions the trains take. */
  transit?: CTransit,
): StatefulMover {
  const kept = previous && sameRail(previous, rail, table) ? previous.trains : undefined;
  const disruptions = trainDisruptions(rail, table, transit);
  const trains =
    kept ??
    createTrains(rail, table, {
      fromS: startS - Math.ceil(Math.max(0, ...table.routes.map((r) => r.durationS))),
      warningsS,
      disruptions,
    });
  if (kept) {
    trains.relink(rail, warningsS);
    trains.disrupt(disruptions);
  } else trains.runTo(startS);
  const { lines } = trains.layout;
  const served = new Uint8Array(warningsS.length);
  for (const pass of trains.passes().flat()) served[pass.facility] = 1;

  /** The timetable's age at a train's position; at a stop it counts its dwell and waits at the
   * dwell's end for the train to leave. */
  function ageS(run: TrainRun) {
    const { motion } = lines[run.route]!;
    const stop = Number.isNaN(run.leaveS) ? undefined : motion.stops[run.stop]!;
    if (!stop) return timeAtPath(motion, run.body.atM);
    const stoodS = trains.timeS - run.calls[run.stop]!.arrivalS;
    return stop.arrivalS + Math.min(stoodS, stop.dwellS - TRAIN_DT_S);
  }
  const lateS = (run: TrainRun) =>
    run.state === 'waiting' ? Math.max(0, trains.timeS - run.dueS) : run.delayS;
  /** A train at its stop or short of something it waits for; one just slowed down is not held. */
  function held(run: TrainRun): TrainHeld | null {
    if (!Number.isNaN(run.leaveS) && !run.hold) return { cause: 'stop', at: [], by: null };
    if (!run.hold || run.body.w > 0) return null;
    const { cause, resource, by } = run.hold;
    const at = trains.layout.resources[resource]!;
    return {
      cause,
      at:
        cause === 'crossing'
          ? rail.facilities![resource]!.nodes
          : (at.kind === 'block' ? [at.track] : at.tracks).map((t) => rail.tracks[t]!.id),
      by: by === -1 ? null : trains.runs[by]!.id,
    };
  }
  /** The calls it has not left yet; the train may make up nothing of its delay. */
  function calls(run: TrainRun): RailCall[] {
    const { stops } = lines[run.route]!.motion;
    const dwellS = serviceDwellS(table.routes[run.route]!.kind);
    let delayS = lateS(run);
    return stops.slice(run.stop).flatMap((s, i) => {
      const plannedS = run.dueS + s.arrivalS;
      let arrivalS = plannedS + delayS,
        departureS = arrivalS + dwellS;
      if (i === 0 && !Number.isNaN(run.leaveS)) {
        arrivalS = run.calls[run.stop]!.arrivalS;
        departureS = Math.max(run.leaveS, run.holdUntilS, trains.timeS);
        delayS = Math.max(0, departureS - plannedS - dwellS);
      }
      return s.stop === -1 ? [] : { stop: s.stop, plannedS, arrivalS, departureS };
    });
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
    disrupt: (next) => trains.disrupt(trainDisruptions(rail, table, next)),
    step(timeS, occupied) {
      trains.occupy(occupied);
      trains.runTo(timeS + dtS);
    },
    settle: (occupied) => trains.occupy(occupied),
    crossings(states) {
      for (let f = 0; f < states.length; f++) {
        const since = trains.protectedS(f);
        if (Number.isNaN(since)) continue;
        states[f] = trains.timeS >= since + WARN_S - 1e-6 ? CROSSING_CLOSED : CROSSING_WARNING;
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
      return run ? calls(run) : plannedCalls(table, view);
    },
    status: () =>
      trains.active().map((run) => ({
        id: run.id,
        departure: run.departure,
        cycle: run.cycle,
        route: run.route,
        outside: run.state === 'waiting',
        delayS: lateS(run),
        stoodS: trains.timeS > run.stoodS ? run.stoodS : null,
        held: held(run),
        calls: calls(run),
      })),
    hash: () => trains.hash(),
  };
}
