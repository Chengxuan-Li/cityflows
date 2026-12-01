import type { RailGraph } from '../src/network/rail';
import { trainPositionAt, type TrainTimetable } from '../src/network/trains';
import {
  createTrains,
  type TrainOptions,
  type TrainRun,
  type Trains,
} from '../src/sim/trains/engine';
import { bodyGap, bodyPoints, trainLayout, type TrainLayout } from '../src/sim/trains/layout';
import { createStatefulMover } from '../src/sim/trains/stateful';

// TASK-423: the stateful trains against the old timetable, second by second, and the checks that
// know nothing of blocks.

export const WINDOW_S = 7200;
/** Bodies whose centre lines are nearer than this overlap. */
export const OVERLAP_M = 2;

/** Starts early enough that every train of the window has entered. */
export const warmUpS = (table: TrainTimetable) =>
  -Math.ceil((2 * Math.max(0, ...table.routes.map((r) => r.durationS)) + table.periodS) / 60) * 60;

export interface Compared {
  run: TrainRun;
  /** Largest difference of position, metres, and of time, seconds. */
  positionM: number;
  timeS: number;
  /** Seconds it waited outside the map. */
  outsideS: number;
}

export interface Watch {
  rail: RailGraph;
  table: TrainTimetable;
  layout: TrainLayout;
  trains: Trains;
  /** Overlapping body pairs seen (samples every second), and blocks with two bodies. */
  overlaps: number;
  shared: number;
  /** Longest a train waited for one block or zone, seconds. */
  longestHoldS: number;
}

export function start(
  rail: RailGraph,
  table: TrainTimetable,
  options: Partial<TrainOptions> = {},
): Watch {
  const layout = options.layout ?? trainLayout(rail, table);
  const trains = createTrains(rail, table, {
    fromS: warmUpS(table),
    untilS: WINDOW_S,
    ...options,
    layout,
  });
  return { rail, table, layout, trains, overlaps: 0, shared: 0, longestHoldS: 0 };
}

/** TASK-454: the same as the engine's run has it, warm-started at `startS` by the mover. */
export function startMover(rail: RailGraph, table: TrainTimetable, startS = 0): Watch {
  const warningsS = (rail.facilities ?? []).map(() => 14);
  const { trains } = createStatefulMover(rail, table, warningsS, 0.1, startS);
  return { rail, table, layout: trains.layout, trains, overlaps: 0, shared: 0, longestHoldS: 0 };
}

type Placed = { route: number; positionM: number };
function bodyFaults(watch: Pick<Watch, 'rail' | 'table' | 'layout'>, trains: Placed[]) {
  const { rail, table, layout } = watch;
  let overlaps = 0,
    shared = 0;
  const points = trains.map((t) =>
    bodyPoints(rail, table, t.route, t.positionM, layout.lines[t.route]!.motion.halfM),
  );
  const box = points.map((p) => ({
    x0: Math.min(...p.map((q) => q.x)),
    x1: Math.max(...p.map((q) => q.x)),
    y0: Math.min(...p.map((q) => q.y)),
    y1: Math.max(...p.map((q) => q.y)),
  }));
  for (let i = 0; i < points.length; i++)
    for (let j = i + 1; j < points.length; j++) {
      const a = box[i]!,
        b = box[j]!;
      if (a.x0 > b.x1 + 3 || b.x0 > a.x1 + 3 || a.y0 > b.y1 + 3 || b.y0 > a.y1 + 3) continue;
      if (bodyGap(rail, points[i]!, points[j]!, OVERLAP_M) < OVERLAP_M) overlaps++;
    }
  const seen = new Set<number>();
  trains.forEach((t) => {
    const half = layout.lines[t.route]!.motion.halfM;
    for (const s of table.routes[t.route]!.sections)
      if (t.positionM + half > s.startM + 1e-6 && t.positionM - half < s.endM - 1e-6) {
        if (seen.has(s.track)) shared++;
        seen.add(s.track);
      }
  });
  return { overlaps, shared };
}

/** Advances one second and checks the bodies against each other. */
export function second(watch: Watch) {
  const { trains } = watch;
  for (let i = 0; i < 10; i++) trains.step();
  const faults = bodyFaults(
    watch,
    trains
      .active()
      .filter((r) => r.state === 'running')
      .map((r) => ({ route: r.route, positionM: trains.positionM(r) })),
  );
  watch.overlaps += faults.overlaps;
  watch.shared += faults.shared;
  for (const run of trains.active())
    if (run.hold) watch.longestHoldS = Math.max(watch.longestHoldS, trains.timeS - run.askedS);
}

/** The old table's own overlaps over the window, by the same check. */
export function tableFaults(watch: Watch) {
  const { table } = watch;
  let overlaps = 0,
    shared = 0;
  const pairs = new Set<string>();
  for (let t = 0; t < table.periodS; t++) {
    const placed: Placed[] = [];
    for (const d of table.departures) {
      const route = table.routes[d.route]!;
      for (
        let age = (((t - d.timeS) % table.periodS) + table.periodS) % table.periodS;
        age < route.durationS;
        age += table.periodS
      )
        placed.push({ route: d.route, positionM: trainPositionAt(route, age).positionM });
    }
    const faults = bodyFaults(watch, placed);
    overlaps += faults.overlaps;
    shared += faults.shared;
    if (faults.overlaps) pairs.add(String(t));
  }
  return { overlaps, shared, seconds: pairs.size };
}

/** Two hours without a delay: every train of the window against the table. */
export function compare(watch: Watch): Compared[] {
  const { trains, table, layout } = watch;
  const results = new Map<number, Compared>();
  while (trains.timeS < -1e-6) second(watch);
  while (trains.timeS < WINDOW_S - 1e-6) {
    second(watch);
    const timeS = trains.timeS;
    for (const run of trains.runs) {
      if (run.dueS > timeS) break;
      const route = table.routes[run.route]!,
        ageS = timeS - run.dueS;
      if (run.state === 'done' && ageS >= route.durationS) continue;
      const { motion } = layout.lines[run.route]!;
      const old =
        ageS < route.durationS
          ? trainPositionAt(route, ageS).positionM
          : route.terminal === undefined
            ? motion.endM
            : motion.startM;
      const result = results.get(run.seq) ?? { run, positionM: 0, timeS: 0, outsideS: 0 };
      results.set(run.seq, result);
      result.positionM = Math.max(result.positionM, Math.abs(trains.positionM(run) - old));
      const lateS =
        run.state === 'waiting'
          ? ageS
          : run.state === 'done'
            ? run.exitedS - run.dueS - route.durationS
            : run.delayS;
      result.timeS = Math.max(result.timeS, Math.abs(lateS));
      result.outsideS = run.state === 'waiting' ? ageS : run.enteredS - run.dueS;
    }
  }
  return [...results.values()].sort((a, b) => a.run.seq - b.run.seq);
}

export const differs = (c: Compared) => c.positionM > 5 || c.timeS > 1;

/** A run's first real wait. */
export const firstWait = (run: TrainRun) =>
  [...run.holds, ...(run.hold ? [{ ...run.hold, toS: Infinity }] : [])].find(
    (h) => h.toS - h.fromS > 0.15,
  );
/** Why a train differs: its first real wait, or, if it waited for a train itself late, the cause
 * at the head of that chain. */
export function explain(watch: Watch, { run }: Compared) {
  let first = firstWait(run),
    links = 0;
  const seen = new Set([run.seq]);
  while (first && first.byDelayS > 1 && !seen.has(first.by)) {
    seen.add(first.by);
    const next = firstWait(watch.trains.runs[first.by]!);
    if (!next) break;
    first = next;
    links++;
  }
  return { cause: first?.cause ?? 'unexplained', knockOn: links > 0 };
}

export interface Incident {
  name: string;
  /** Runs at least 5 s later than without it (the delayed run itself among them). */
  hit: number;
  sumS: number;
  maxS: number;
  /** Trains standing at a signal or waiting outside at once, and without the incident. */
  queue: number;
  baseQueue: number;
  /** From the incident's end until no run is 5 s behind its undisturbed self; null past the window. */
  recoverS: number | null;
  overlaps: number;
  shared: number;
}
/** The same two hours with and without an incident, in step. */
export function incident(
  name: string,
  rail: RailGraph,
  table: TrainTimetable,
  options: Partial<TrainOptions>,
  endS: number,
): Incident & { watch: Watch; base: Watch } {
  const base = start(rail, table, { ...options, disruptions: [] });
  const watch = start(rail, table, { ...options, layout: base.layout });
  const worst = new Map<number, number>();
  let queue = 0,
    baseQueue = 0,
    lastS = endS;
  const late = (run: TrainRun, timeS: number) =>
    run.state === 'waiting' ? Math.max(0, timeS - run.dueS) : run.delayS;
  const standing = (w: Watch) =>
    w.trains.active().filter((r) => r.hold && r.body.w < 1e-6 && Number.isNaN(r.leaveS)).length;
  while (watch.trains.timeS < WINDOW_S - 1e-6) {
    second(base);
    second(watch);
    const timeS = watch.trains.timeS;
    queue = Math.max(queue, standing(watch));
    baseQueue = Math.max(baseQueue, standing(base));
    for (const run of watch.trains.runs) {
      if (run.dueS > timeS) break;
      const d = late(run, timeS) - late(base.trains.runs[run.seq]!, timeS);
      if (d > (worst.get(run.seq) ?? 0)) worst.set(run.seq, d);
      if (d > 5 && run.state !== 'done') lastS = Math.max(lastS, timeS);
    }
  }
  const hit = [...worst.values()].filter((d) => d > 5);
  return {
    name,
    hit: hit.length,
    sumS: hit.reduce((a, b) => a + b, 0),
    maxS: Math.max(0, ...hit),
    queue,
    baseQueue,
    recoverS: lastS >= WINDOW_S - 1 ? null : lastS - endS,
    overlaps: watch.overlaps,
    shared: watch.shared,
    watch,
    base,
  };
}
