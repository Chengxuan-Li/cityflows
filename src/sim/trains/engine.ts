import { createRandom } from '../../geo/random';
import type { RailGraph } from '../../network/rail';
import type { TrainTimetable } from '../../network/trains';
import { trainLayout, type TrainLayout } from './layout';
import { advance, routePosition, timeAtPath, type Body } from './motion';

export const TRAIN_DT_S = 0.1;

/** `stop` is an index of the path's stops. */
export type TrainDisruption =
  | { kind: 'dwell'; departure: number; cycle: number; stop: number; extraS: number }
  | { kind: 'closeTrack'; track: number; fromS: number; toS: number };

export interface TrainOptions {
  fromS: number;
  untilS: number;
  /** The timetable's departures (its waits outside the map included) or the times it requested. */
  start?: 'departures' | 'requested';
  /** Share by which an on-time train runs slower than the timetable's fastest run. */
  marginShare?: number;
  /** Seeded extra dwell, uniform up to this, per run and stop. */
  dwellJitterS?: number;
  seed?: number;
  disruptions?: TrainDisruption[];
  layout?: TrainLayout;
}

/** Why a train may not claim its next block or zone. */
export type HoldCause =
  /** The block is held by another train. */
  | 'block'
  /** A fouling track is held by another train. */
  | 'zone'
  /** The claim could leave trains waiting for each other. */
  | 'order'
  /** A train outside the map yields to one that has waited longer. */
  | 'yield'
  /** Another train waits ahead of it at the same map edge. */
  | 'queue'
  | 'closed';
export interface TrainHold {
  cause: HoldCause;
  resource: number;
  /** The run in the way, or -1, and how late it was then. */
  by: number;
  byDelayS: number;
  fromS: number;
  toS: number;
  /** Whether the train was outside the map. */
  outside: boolean;
}
export interface TrainRun {
  id: string;
  seq: number;
  departure: number;
  cycle: number;
  route: number;
  dueS: number;
  state: 'waiting' | 'running' | 'done';
  body: Body;
  /** Next stop on the path, and when the train leaves it while it dwells (NaN while it runs). */
  stop: number;
  leaveS: number;
  /** Operations may keep a dwelling train until this time. */
  holdUntilS: number;
  /** First usage not claimed. */
  head: number;
  /** When it first asked for `head` and was refused; Infinity while it is not waiting. */
  askedS: number;
  hold: TrainHold | null;
  holds: TrainHold[];
  /** Seconds behind the plan; a train is never early at a stop. */
  delayS: number;
  late: boolean;
  enteredS: number;
  exitedS: number;
  /** Arrival and departure per path stop. */
  calls: { arrivalS: number; departureS: number }[];
  /** Passengers aboard; operations may set it, the mover does not read it. */
  load: number | null;
}

/** A train outside the map gives way to one that has waited this long. */
const PATIENCE_S = 120;
/** A train this late runs at the timetable's fastest again. */
const LATE_S = 2;

export function createTrains(rail: RailGraph, table: TrainTimetable, options: TrainOptions) {
  const layout = options.layout ?? trainLayout(rail, table);
  const { resources, lines } = layout;
  const margin = options.marginShare ?? 0;
  const random = createRandom(options.seed ?? 1);
  const disruptions = options.disruptions ?? [];
  const facilities = rail.facilities ?? [];

  const runs: TrainRun[] = [];
  table.departures.forEach((d, departure) => {
    const at = options.start === 'requested' ? d.requestedS : d.timeS;
    for (
      let cycle = Math.ceil((options.fromS - at) / table.periodS);
      at + cycle * table.periodS < options.untilS;
      cycle++
    )
      runs.push({
        id: `${table.routes[d.route]!.id}/${d.requestedS}/${cycle}`,
        seq: 0,
        departure,
        cycle,
        route: d.route,
        dueS: at + cycle * table.periodS,
        state: 'waiting',
        body: { atM: lines[d.route]!.motion.startM, w: 0, piece: 0 },
        stop: 0,
        leaveS: NaN,
        holdUntilS: -Infinity,
        head: 0,
        askedS: Infinity,
        hold: null,
        holds: [],
        delayS: 0,
        late: false,
        enteredS: NaN,
        exitedS: NaN,
        calls: [],
        load: null,
      });
  });
  runs.sort((a, b) => a.dueS - b.dueS || a.departure - b.departure || a.cycle - b.cycle);
  runs.forEach((run, i) => (run.seq = i));
  /** Runs due and not done, in order. */
  let active: TrainRun[] = [];
  let nextRun = 0;

  let step = 0;
  const now = () => options.fromS + step * TRAIN_DT_S;
  const owner = new Int32Array(resources.length).fill(-1);
  /** Usages claimed by a run and not yet left. */
  const claimed = runs.map(() => [] as number[]);

  const lineOf = (run: TrainRun) => lines[run.route]!;
  const closed = (resource: number, timeS: number) =>
    disruptions.some(
      (d) => d.kind === 'closeTrack' && d.track === resource && timeS >= d.fromS && timeS < d.toS,
    );

  // --- deadlock avoidance ---
  const sim = new Int32Array(resources.length);
  /** The first train in the map that might not finish once `asker` has claimed up to `asker.head`,
   * or null: in turn each train moves as far as it can, to its end or else to a place where it blocks only
   * trains that follow it. Sufficient, not necessary. Trains claim only what passes, and whoever
   * claimed last can always go on to the place found for it, so someone can always move. */
  function stuck(asker: TrainRun) {
    sim.fill(-1);
    const trains = [asker, ...active.filter((r) => r !== asker && r.state === 'running')];
    const heads = trains.map((r) => r.head);
    const place = (i: number, value: number) => {
      for (const r of lineOf(trains[i]!).heldAt[heads[i]!]!) sim[r] = value;
    };
    trains.forEach((_, i) => place(i, i));
    let left = trains.length,
      moved = true;
    const done = new Uint8Array(trains.length);
    const run = (i: number) => {
      const line = lineOf(trains[i]!),
        n = line.usages.length;
      let reach = heads[i]!;
      while (
        reach < n &&
        (sim[line.usages[reach]!.resource] === -1 || sim[line.usages[reach]!.resource] === i)
      )
        reach++;
      let to = reach;
      if (reach < n) while (to > heads[i]! && !line.refuge[to]) to--;
      if (to === heads[i] && to < n) return false;
      place(i, -1);
      heads[i] = to;
      place(i, i);
      if (to === n) {
        done[i] = 1;
        left--;
      }
      return true;
    };
    while (moved && left) {
      moved = false;
      for (let i = 0; i < trains.length; i++) if (!done[i] && run(i)) moved = true;
    }
    return left ? (trains.find((r, i) => !done[i] && r !== asker) ?? asker) : null;
  }

  // --- claims ---
  /** The usages a waiting run still needs before it could stand clear. */
  function* stretch(run: TrainRun) {
    const line = lineOf(run);
    for (let i = run.head; i < line.usages.length; i++) {
      if (i > run.head && line.refuge[i]) return;
      yield line.usages[i]!.resource;
    }
  }
  const routeUses = lines.map((l) => new Set(l.usages.map((u) => u.resource)));

  type Refusal = { cause: HoldCause; resource: number; by: number };
  function refusal(run: TrainRun, timeS: number): Refusal | null {
    const line = lineOf(run);
    const { resource } = line.usages[run.head]!;
    const by = owner[resource]!;
    if (by !== -1 && by !== run.seq) return { cause: resources[resource]!.kind, resource, by };
    if (closed(resource, timeS)) return { cause: 'closed', resource, by: -1 };
    return null;
  }
  function claim(run: TrainRun) {
    const usage = run.head++;
    owner[lineOf(run).usages[usage]!.resource] = run.seq;
    claimed[run.seq]!.push(usage);
  }
  function unclaim(run: TrainRun, usage: number) {
    const { resource } = lineOf(run).usages[usage]!;
    const list = claimed[run.seq]!;
    list.splice(list.indexOf(usage), 1);
    if (!list.some((u) => lineOf(run).usages[u]!.resource === resource)) owner[resource] = -1;
  }
  const lateness = (run: TrainRun, timeS: number) =>
    run.state === 'waiting' ? Math.max(0, timeS - run.dueS) : run.delayS;
  function refuse(run: TrainRun, timeS: number, why: Refusal) {
    if (run.askedS === Infinity) run.askedS = timeS;
    const outside = run.state === 'waiting';
    if (
      run.hold &&
      run.hold.cause === why.cause &&
      run.hold.resource === why.resource &&
      run.hold.by === why.by
    )
      return;
    release(run, timeS);
    const byDelayS = why.by === -1 ? 0 : lateness(runs[why.by]!, timeS);
    run.hold = { ...why, byDelayS, fromS: timeS, toS: Infinity, outside };
  }
  function release(run: TrainRun, timeS: number) {
    if (!run.hold) return;
    run.hold.toS = timeS;
    run.holds.push(run.hold);
    run.hold = null;
  }

  /** The farthest its nose could be or have to brake from at the end of the step, at most at its
   * next stop: it claims no earlier than braking needs. */
  function reachM(run: TrainRun, timeS: number) {
    const { motion } = lineOf(run);
    const nose = run.body.atM + motion.halfM;
    if (run.leaveS >= timeS + TRAIN_DT_S) return nose;
    // A train at a stop it may leave within the step heads for the one after.
    const target = motion.stops[run.stop + (Number.isNaN(run.leaveS) ? 0 : 1)]?.atM ?? Infinity;
    const a = motion.accelerationMps2;
    const speed = Math.sqrt(run.body.w) + a * TRAIN_DT_S;
    return Math.min(nose + speed * TRAIN_DT_S + speed ** 2 / (2 * a), target + motion.halfM);
  }
  function extend(run: TrainRun, timeS: number) {
    const line = lineOf(run);
    const reach = reachM(run, timeS);
    while (run.head < line.usages.length && line.standsM[run.head]! < reach) {
      let why = refusal(run, timeS);
      if (!why) {
        const { resource } = line.usages[run.head]!;
        claim(run);
        const against = stuck(run);
        if (against) {
          unclaim(run, --run.head);
          why = { cause: 'order', resource, by: against.seq };
        }
      }
      if (why) {
        refuse(run, timeS, why);
        return;
      }
      run.askedS = Infinity;
      release(run, timeS);
    }
    run.askedS = Infinity;
    release(run, timeS);
  }
  /** A train enters at line speed with its braking distance claimed, or waits outside. */
  function enter(run: TrainRun, timeS: number) {
    const line = lineOf(run),
      { motion } = line;
    const first = line.usages[0]!.resource;
    const ahead = active.find(
      (r) => r.state === 'waiting' && r.seq < run.seq && lineOf(r).usages[0]!.resource === first,
    );
    if (ahead) {
      refuse(run, timeS, { cause: 'queue', resource: first, by: ahead.seq });
      return;
    }
    run.body.w = motion.pieces[0]!.w;
    const reach = reachM(run, timeS);
    let why: Refusal | null = null;
    const elder = active.find((r) => {
      if (r === run || r.hold?.cause === 'closed' || r.hold?.cause === 'queue') return false;
      if (r.askedS > timeS - PATIENCE_S || r.askedS > run.askedS) return false;
      if (r.askedS === run.askedS && r.seq > run.seq) return false;
      for (const resource of stretch(r)) if (routeUses[run.route]!.has(resource)) return true;
      return false;
    });
    if (elder) why = { cause: 'yield', resource: first, by: elder.seq };
    while (!why && run.head < line.usages.length && line.standsM[run.head]! < reach) {
      why = refusal(run, timeS);
      if (!why) claim(run);
    }
    if (!why) {
      const against = stuck(run);
      if (against) why = { cause: 'order', resource: first, by: against.seq };
    }
    if (why) {
      while (run.head > 0) unclaim(run, --run.head);
      run.body.w = 0;
      refuse(run, timeS, why);
      return;
    }
    release(run, timeS);
    run.askedS = Infinity;
    run.state = 'running';
    run.enteredS = Math.max(run.dueS, timeS);
  }

  // --- motion ---
  const extraDwell = (run: TrainRun) => {
    let extra = 0;
    for (const d of disruptions)
      if (
        d.kind === 'dwell' &&
        d.departure === run.departure &&
        d.cycle === run.cycle &&
        d.stop === run.stop
      )
        extra += d.extraS;
    if (options.dwellJitterS)
      extra += random.derive(`${run.id}/${run.stop}`).uniform(0, options.dwellJitterS);
    return extra;
  };
  const planAt = (run: TrainRun, atM: number) =>
    run.dueS + timeAtPath(lineOf(run).motion, atM, margin);
  function move(run: TrainRun, timeS: number) {
    const line = lineOf(run),
      { motion, standsM } = line;
    const limitM = standsM[run.head]! - motion.halfM;
    const endS = timeS + TRAIN_DT_S;
    let at = Math.max(timeS, run.enteredS);
    while (at < endS - 1e-9) {
      if (!Number.isNaN(run.leaveS)) {
        const leave = Math.max(run.leaveS, run.holdUntilS);
        if (leave >= endS) break;
        at = Math.max(at, leave);
        run.calls[run.stop]!.departureS = at;
        run.leaveS = NaN;
        run.stop++;
      }
      const stop = motion.stops[run.stop];
      const until = stop?.atM ?? motion.endM;
      const scale = margin && !run.late ? 1 / (1 + margin) ** 2 : 1;
      at = endS - advance(motion, run.body, endS - at, limitM, until, scale);
      if (run.body.atM < until) break;
      if (!stop) {
        run.state = 'done';
        run.exitedS = at;
        break;
      }
      run.body.w = 0;
      run.calls[run.stop] = { arrivalS: at, departureS: NaN };
      // Never early: a train leaves no sooner than its plan, after its own dwell.
      const plan = margin ? planAt(run, stop.atM) + stop.dwellS : -Infinity;
      run.leaveS = Math.max(at + stop.dwellS, plan) + extraDwell(run);
    }
    const planned = planAt(run, run.body.atM);
    const call = Number.isNaN(run.leaveS) ? null : motion.stops[run.stop]!;
    run.delayS =
      (run.state === 'done' ? run.exitedS : endS) -
      planned -
      (call ? Math.max(0, Math.min(call.dwellS, endS - planned)) : 0);
    if (run.delayS > LATE_S) run.late = true;
    else if (run.delayS <= 0) run.late = false;
    // Blocks and zones its tail has left.
    const rear = run.body.atM - motion.halfM;
    for (const usage of [...claimed[run.seq]!])
      if (run.state === 'done' || line.usages[usage]!.toM <= rear) unclaim(run, usage);
  }

  return {
    runs,
    layout,
    owner: owner as Readonly<Int32Array>,
    get timeS() {
      return now();
    },
    /** The runs in the map, or waiting at its edge. */
    active: () => active,
    step() {
      const timeS = now();
      while (nextRun < runs.length && runs[nextRun]!.dueS < timeS + TRAIN_DT_S)
        active.push(runs[nextRun++]!);
      // First to ask, then the lowest run number.
      for (const run of [...active].sort(
        (a, b) => Math.min(a.askedS, timeS) - Math.min(b.askedS, timeS) || a.seq - b.seq,
      ))
        if (run.state === 'running') extend(run, timeS);
        else enter(run, timeS);
      for (const run of active) if (run.state === 'running') move(run, timeS);
      if (active.some((r) => r.state === 'done')) active = active.filter((r) => r.state !== 'done');
      step++;
    },
    runTo(timeS: number) {
      while (now() < timeS - 1e-9) this.step();
    },
    /** Route position of the train's middle, the old table's coordinate. */
    positionM: (run: TrainRun) => routePosition(lineOf(run).motion, run.body.atM),
    /** Operations hold a run at its stop until a time (TASK-420's mover boundary). */
    holdUntil(seq: number, untilS: number) {
      runs[seq]!.holdUntilS = untilS;
    },
    /** Whether a crossing is closed to road traffic: a train is on its rail spans, or may be
     * within `warningS` at its fastest. A train refused a block short of the crossing, or at the
     * map's edge, cannot reach it and does not close it. */
    crossingClosed(facility: number, warningS: number) {
      const timeS = now();
      const near = [...active];
      for (let i = nextRun; i < runs.length && runs[i]!.dueS < timeS + warningS; i++)
        near.push(runs[i]!);
      for (const run of near) {
        const line = lineOf(run),
          { motion } = line;
        const nose = run.body.atM + motion.halfM;
        const standM = run.hold ? line.standsM[run.head]! : Infinity;
        for (const span of facilities[facility]!.railSpans ?? [])
          for (const s of table.routes[run.route]!.sections) {
            if (s.track !== span.track) continue;
            const lengthM = rail.tracks[span.track]!.lengthM;
            const from = s.startM + (s.forward ? span.fromM : lengthM - span.toM);
            const to = s.startM + (s.forward ? span.toM : lengthM - span.fromM);
            const passes =
              motion.turnM === Infinity
                ? [[from, to] as const]
                : [[from, to] as const, [2 * motion.turnM - to, 2 * motion.turnM - from] as const];
            for (const [a, b] of passes) {
              if (nose - 2 * motion.halfM > b) continue;
              if (nose >= a) return true;
              if (standM <= a) continue;
              const wait =
                run.state === 'waiting'
                  ? Math.max(0, run.dueS - timeS)
                  : Number.isNaN(run.leaveS)
                    ? 0
                    : Math.max(0, run.leaveS - timeS);
              const leg =
                timeAtPath(motion, a - motion.halfM) -
                timeAtPath(motion, run.body.atM) -
                (Number.isNaN(run.leaveS) ? 0 : motion.stops[run.stop]!.dwellS);
              if (wait + leg <= warningS) return true;
            }
          }
      }
      return false;
    },
    /** FNV-1a over every train's state to 0.1 mm and 0.1 mm/s. */
    hash() {
      let h = 0x811c9dc5;
      const word = (value: number) => {
        h = Math.imul(h ^ (value & 0xffff), 0x01000193);
        h = Math.imul(h ^ (value >>> 16), 0x01000193);
      };
      for (const run of runs) {
        word(run.state === 'waiting' ? 0 : run.state === 'running' ? 1 : 2);
        word(run.head);
        word(Math.round(run.body.atM * 1e4));
        word(Math.round(Math.sqrt(run.body.w) * 1e4));
        word(run.stop);
        if (!Number.isNaN(run.leaveS)) word(Math.round(run.leaveS * 1e3));
        if (!Number.isNaN(run.exitedS)) word(Math.round(run.exitedS * 1e3));
      }
      return h >>> 0;
    },
  };
}
export type Trains = ReturnType<typeof createTrains>;
