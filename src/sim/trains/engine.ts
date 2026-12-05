import { createRandom } from '../../geo/random';
import type { RailGraph } from '../../network/rail';
import { trainRunId, type TrainTimetable } from '../../network/trains';
import { pathPasses, WARN_S, type PathPass } from './crossings';
import { trainLayout, type TrainLayout } from './layout';
import { advance, routePosition, timeAtPath, type Body } from './motion';

export const TRAIN_DT_S = 0.1;

/** `stop` is an index of the path's stops. */
export type TrainDisruption =
  | { kind: 'dwell'; departure: number; cycle: number; stop: number; extraS: number }
  | { kind: 'closeTrack'; track: number; fromS: number; toS: number }
  /** TASK-489: every run of `route` due at its stop `routeStop` (of `TrainRoute.stops`) within the
   * window, by the timetable, dwells `extraS` longer there. */
  | {
      kind: 'dwellDue';
      route: number;
      routeStop: number;
      extraS: number;
      fromS: number;
      toS: number;
    };

export interface TrainOptions {
  fromS: number;
  /** No train is due after this; without it the timetable goes on. */
  untilS?: number;
  /** The timetable's departures (its waits outside the map included) or the times it requested. */
  start?: 'departures' | 'requested';
  /** Share by which an on-time train runs slower than the timetable's fastest run. */
  marginShare?: number;
  /** Seeded extra dwell, uniform up to this, per run and stop. */
  dwellJitterS?: number;
  seed?: number;
  disruptions?: TrainDisruption[];
  layout?: TrainLayout;
  /** Per facility of the rail graph, the warning before a train: crossings as blocks. Without it
   * there are no road vehicles. */
  warningsS?: readonly number[];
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
  | 'closed'
  /** Road vehicles hold the crossing, or it has not warned them long enough. */
  | 'crossing';
export interface TrainHold {
  cause: HoldCause;
  /** Of the layout, or the facility of a crossing. */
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
  /** First crossing pass its tail has not left (a later one may end before it), and the first one not claimed. */
  passTail: number;
  passHead: number;
  /** Since when it has not moved; before it enters, since it was due. */
  stoodS: number;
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
/** Trains are planned this far ahead. */
const PLAN_AHEAD_S = 600;
/** A train this late runs at the timetable's fastest again. */
const LATE_S = 2;
/** A crossing stays closed this long after the tail has left it. */
const CLEAR_S = 1;
/** A crossing ahead of a train that has stood this long for another train opens again. */
const GIVE_UP_S = 10;

export function createTrains(rail: RailGraph, table: TrainTimetable, options: TrainOptions) {
  const layout = options.layout ?? trainLayout(rail, table);
  const { resources, lines } = layout;
  const margin = options.marginShare ?? 0;
  const random = createRandom(options.seed ?? 1);
  let disruptions = options.disruptions ?? [];

  // --- level crossings ---
  let graph = rail;
  let warningsS = options.warningsS;
  let passes: PathPass[][] = [];
  /** By line and usage: `Line.refuge`, and no crossing under a train standing there. */
  let refuges: Uint8Array[] = [];
  let maxLeadS = 0;
  /** By facility: 1 while road vehicles hold it; since when it warns or is closed, NaN while it is
   * open; when a tail last left it; 1 while a train claims it or is about to. */
  let road = new Uint8Array(0),
    protectedS = new Float64Array(0),
    clearedS = new Float64Array(0),
    wanted = new Uint8Array(0);
  function linkCrossings() {
    passes = table.routes.map((route, r) =>
      warningsS ? pathPasses(graph, route, lines[r]!.motion, warningsS, TRAIN_DT_S) : [],
    );
    refuges = lines.map((line, r) =>
      line.refuge.map((refuge, i) => {
        const nose = line.standsM[i]!;
        const over = passes[r]!.some((p) => nose > p.fromM && nose < p.toM + 2 * line.motion.halfM);
        return over ? 0 : refuge;
      }),
    );
    maxLeadS = Math.max(0, ...passes.flat().map((p) => p.leadS));
    const count = warningsS?.length ?? 0;
    road = new Uint8Array(count);
    protectedS = new Float64Array(count).fill(NaN);
    clearedS = new Float64Array(count).fill(-Infinity);
    wanted = new Uint8Array(count);
  }
  linkCrossings();

  const runs: TrainRun[] = [];
  const byDeparture = table.merges?.length
    ? table.departures.map(() => new Map<number, TrainRun>())
    : undefined;
  // The slot before each run at a merge, including a predecessor from the previous period.
  // Use the time the nose reaches the block, not the time the run enters the map.
  const mergeOrder = byDeparture
    ? table.departures.map(
        () => new Map<number, { departure: number; cycle: number; usage: number }>(),
      )
    : undefined;
  for (const track of table.merges ?? []) {
    const slots = table.departures
      .flatMap(({ route, timeS }, departure) => {
        const enterS = table.routes[route]!.occupancy.find((span) => span.track === track)?.enterS;
        if (enterS === undefined) return [];
        const cycle = Math.floor((timeS + enterS) / table.periodS);
        const usage = lines[route]!.usages.findIndex((u) => u.resource === track);
        return [{ departure, cycle, usage, at: timeS + enterS - cycle * table.periodS }];
      })
      .sort((a, b) => a.at - b.at || a.departure - b.departure);
    for (const [i, slot] of slots.entries()) {
      const before = slots.at(i - 1)!;
      mergeOrder![slot.departure]!.set(track, {
        departure: before.departure,
        cycle: slot.cycle - before.cycle - Number(i === 0),
        usage: before.usage,
      });
    }
  }
  /** Usages claimed by a run and not yet left. */
  const claimed: number[][] = [];
  const untilS = options.untilS ?? Infinity;
  let periods = 0;
  /** A departure has one run in every period, so period by period the runs come in order. */
  function plan(toS: number) {
    while (
      table.departures.length &&
      options.fromS + periods * table.periodS < Math.min(toS, untilS)
    ) {
      const period: TrainRun[] = [];
      table.departures.forEach((d, departure) => {
        const at = options.start === 'requested' ? d.requestedS : d.timeS;
        const cycle = Math.ceil((options.fromS - at) / table.periodS) + periods;
        if (at + cycle * table.periodS < untilS)
          period.push({
            id: trainRunId(table, { departure, cycle }),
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
            passTail: 0,
            passHead: 0,
            stoodS: at + cycle * table.periodS,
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
      period.sort((a, b) => a.dueS - b.dueS || a.departure - b.departure || a.cycle - b.cycle);
      for (const run of period) {
        run.seq = runs.length;
        runs.push(run);
        byDeparture?.[run.departure]!.set(run.cycle, run);
        claimed.push([]);
      }
      periods++;
    }
  }
  plan(options.untilS ?? options.fromS + PLAN_AHEAD_S);
  /** Runs due and not done, in order. */
  let active: TrainRun[] = [];
  let nextRun = 0;

  let step = 0;
  const now = () => options.fromS + step * TRAIN_DT_S;
  const owner = new Int32Array(resources.length).fill(-1);

  const lineOf = (run: TrainRun) => lines[run.route]!;
  function mergeAhead(run: TrainRun, resource: number) {
    const before = mergeOrder?.[run.departure]!.get(resource);
    if (!before) return;
    const ahead = byDeparture![before.departure]!.get(run.cycle + before.cycle);
    if (ahead && ahead.head <= before.usage) return { ahead, usage: before.usage };
  }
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
    // A follower might foul the other approach before it reaches the ordered block. Include its
    // predecessor in the clearance check even if it is still outside the map.
    const before: Map<number, { index: number; usage: number }>[] = [];
    if (mergeOrder) {
      for (const train of trains) {
        const rules = new Map<number, { index: number; usage: number }>();
        for (const resource of mergeOrder[train.departure]!.keys()) {
          if (
            !lineOf(train)
              .usages.slice(train.head)
              .some((u) => u.resource === resource)
          )
            continue;
          const waitingFor = mergeAhead(train, resource);
          if (!waitingFor) continue;
          const { ahead, usage } = waitingFor;
          let index = trains.indexOf(ahead);
          if (index === -1) index = trains.push(ahead) - 1;
          rules.set(resource, { index, usage });
        }
        before.push(rules);
      }
    }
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
        refuge = refuges[trains[i]!.route]!,
        n = line.usages.length;
      let reach = heads[i]!;
      while (reach < n) {
        const { resource } = line.usages[reach]!;
        const order = before[i]?.get(resource);
        if (
          (sim[resource] !== -1 && sim[resource] !== i) ||
          (order && heads[order.index]! <= order.usage)
        )
          break;
        reach++;
      }
      let to = reach;
      if (reach < n) while (to > heads[i]! && !refuge[to]) to--;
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
      if (i > run.head && refuges[run.route]![i]) return;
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
    const previous = mergeAhead(run, resource);
    if (previous) return { cause: 'order', resource, by: previous.ahead.seq };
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
  /** What a train claims next, under `reach`: a usage, or a chain of crossings with every usage
   * until its tail is clear of them. The heads then, or null. */
  function nextClaim(run: TrainRun, reach: number, head: number, passHead: number) {
    const { standsM } = lineOf(run);
    const pass = passes[run.route]![passHead];
    if (!pass || pass.standM > standsM[head]!)
      return standsM[head]! < reach ? { head: head + 1, passHead } : null;
    if (pass.standM >= reach) return null;
    while (standsM[head]! < pass.clearM) head++;
    return { head, passHead: pass.chainEnd + 1 };
  }
  /** Why a train may not claim a crossing: it must be closed, empty, and warned in full before
   * the train could be on it. */
  function crossingRefusal(run: TrainRun, pass: PathPass, timeS: number): Refusal | null {
    const { facility } = pass;
    const since = protectedS[facility]!;
    const free =
      !road[facility] &&
      timeS >= since + WARN_S - 1e-6 &&
      timeS + passInS(run, pass, timeS) >= since + warningsS![facility]! - 1e-6;
    return free ? null : { cause: 'crossing', resource: facility, by: -1 };
  }
  /** Claims up to both heads, or nothing. */
  function attempt(run: TrainRun, timeS: number, head: number, passHead: number): Refusal | null {
    const from = run.head;
    let why: Refusal | null = null;
    while (!why && run.head < head) {
      why = refusal(run, timeS);
      if (!why) claim(run);
    }
    if (!why && head > from) {
      const against = stuck(run);
      if (against)
        why = { cause: 'order', resource: lineOf(run).usages[from]!.resource, by: against.seq };
    }
    for (let k = run.passHead; !why && k < passHead; k++)
      why = crossingRefusal(run, passes[run.route]![k]!, timeS);
    if (why) while (run.head > from) unclaim(run, --run.head);
    else run.passHead = passHead;
    return why;
  }
  function extend(run: TrainRun, timeS: number) {
    const reach = reachM(run, timeS);
    for (;;) {
      const to = nextClaim(run, reach, run.head, run.passHead);
      const why = to && attempt(run, timeS, to.head, to.passHead);
      if (why) {
        refuse(run, timeS, why);
        return;
      }
      run.askedS = Infinity;
      release(run, timeS);
      if (!to) return;
    }
  }
  /** Another train waiting to enter at the same place before it. */
  const queuedAhead = (run: TrainRun) => {
    const first = lineOf(run).usages[0]!.resource;
    return active.find(
      (r) => r.state === 'waiting' && r.seq < run.seq && lineOf(r).usages[0]!.resource === first,
    );
  };
  /** A train enters at line speed with its braking distance claimed, or waits outside. */
  function enter(run: TrainRun, timeS: number) {
    const line = lineOf(run),
      { motion } = line;
    const first = line.usages[0]!.resource;
    const ahead = queuedAhead(run);
    if (ahead) {
      refuse(run, timeS, { cause: 'queue', resource: first, by: ahead.seq });
      return;
    }
    run.body.w = motion.pieces[0]!.w;
    const reach = reachM(run, timeS);
    let why: Refusal | null;
    const elder = active.find((r) => {
      const cause = r.hold?.cause;
      if (r === run || cause === 'closed' || cause === 'queue' || cause === 'crossing')
        return false;
      if (r.askedS > timeS - PATIENCE_S || r.askedS > run.askedS) return false;
      if (r.askedS === run.askedS && r.seq > run.seq) return false;
      for (const resource of stretch(r)) if (routeUses[run.route]!.has(resource)) return true;
      return false;
    });
    if (elder) why = { cause: 'yield', resource: first, by: elder.seq };
    else {
      let heads = { head: 0, passHead: 0 };
      for (let to: typeof heads | null = heads; to;) {
        heads = to;
        to = nextClaim(run, reach, heads.head, heads.passHead);
      }
      why = attempt(run, timeS, heads.head, heads.passHead);
    }
    if (why) {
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
    const routeStop = lineOf(run).motion.stops[run.stop]!.stop;
    const dueS = run.dueS + (table.routes[run.route]!.stops[routeStop]?.arrivalS ?? NaN);
    for (const d of disruptions)
      if (
        d.kind === 'dwell' &&
        d.departure === run.departure &&
        d.cycle === run.cycle &&
        d.stop === run.stop
      )
        extra += d.extraS;
      else if (
        d.kind === 'dwellDue' &&
        d.route === run.route &&
        d.routeStop === routeStop &&
        dueS >= d.fromS &&
        dueS < d.toS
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
    const linePass = passes[run.route]!;
    const limitM =
      Math.min(standsM[run.head]!, linePass[run.passHead]?.standM ?? Infinity) - motion.halfM;
    const fromM = run.body.atM;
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
    if (run.body.atM > fromM) run.stoodS = endS;
    for (let k = run.passTail; k < run.passHead; k++) {
      const { facility, toM } = linePass[k]!;
      if (rear > toM && rear - toM <= run.body.atM - fromM) clearedS[facility] = endS;
    }
    while (run.passTail < run.passHead && rear > linePass[run.passTail]!.toM) run.passTail++;
    for (const usage of [...claimed[run.seq]!])
      if (run.state === 'done' || line.usages[usage]!.toM <= rear) unclaim(run, usage);
  }

  /** When a train could be on a crossing at its fastest, 0 while it is. */
  function passInS(run: TrainRun, { fromM }: PathPass, timeS: number) {
    const { motion } = lineOf(run);
    if (run.body.atM + motion.halfM >= fromM && run.state === 'running') return 0;
    const stop = Number.isNaN(run.leaveS) ? undefined : motion.stops[run.stop]!;
    const wait =
      run.state === 'waiting'
        ? Math.max(0, run.dueS - timeS)
        : stop
          ? Math.max(0, Math.max(run.leaveS, run.holdUntilS) - timeS) - stop.dwellS
          : 0;
    return wait + timeAtPath(motion, fromM - motion.halfM) - timeAtPath(motion, run.body.atM);
  }
  /** Whether a train needs a crossing it has not claimed closed. One that stands for another train
   * or a crossing short of it does not; nor, where cars keep it waiting before several crossings it
   * claims together, for the empty ones: those cars may be waiting behind others there. */
  function approaches(run: TrainRun, k: number, timeS: number) {
    const list = passes[run.route]!;
    if (run.hold && run.body.w === 0) {
      const longS = timeS - Math.max(run.askedS, run.stoodS) > GIVE_UP_S;
      if (run.hold.cause !== 'crossing') {
        if (longS) return false;
      } else {
        const first = list[run.passHead]!;
        if (k > first.chainEnd) return false;
        if (longS && !road[list[k]!.facility])
          for (let j = run.passHead; j <= first.chainEnd; j++)
            if (road[list[j]!.facility]) return false;
      }
    }
    return passInS(run, list[k]!, timeS) <= list[k]!.leadS;
  }
  /** The crossings that trains claim or are about to: they warn, then close. */
  function protect(timeS: number) {
    wanted.fill(0);
    const want = (run: TrainRun) => {
      const list = passes[run.route]!;
      const rear = run.body.atM - lineOf(run).motion.halfM;
      for (let k = run.passTail; k < list.length; k++)
        if (k < run.passHead ? rear <= list[k]!.toM : approaches(run, k, timeS))
          wanted[list[k]!.facility] = 1;
    };
    for (const run of active) want(run);
    for (let i = nextRun; i < runs.length && runs[i]!.dueS < timeS + maxLeadS; i++)
      if (passes[runs[i]!.route]!.length && !queuedAhead(runs[i]!)) want(runs[i]!);
    for (let f = 0; f < wanted.length; f++) {
      if (wanted[f]) {
        if (Number.isNaN(protectedS[f]!)) protectedS[f] = timeS;
      } else if (timeS > clearedS[f]! + CLEAR_S) protectedS[f] = NaN;
    }
  }
  // The first trains have given their warning.
  protect(options.fromS);
  for (let f = 0; f < wanted.length; f++) if (wanted[f]) protectedS[f] = -Infinity;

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
      plan(timeS + PLAN_AHEAD_S);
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
      if (maxLeadS) protect(now());
    },
    runTo(timeS: number) {
      while (now() < timeS - 1e-9) this.step();
    },
    /** Route position of the train's middle, the old table's coordinate. */
    positionM: (run: TrainRun) => routePosition(lineOf(run).motion, run.body.atM),
    /** TASK-489: the disruptions from now on, after a live edit; a train already dwelling keeps
     * its departure, and one holding a block that closes runs on. */
    disrupt(list: TrainDisruption[]) {
      disruptions = list;
    },
    /** Operations hold a run at its stop until a time (TASK-420's mover boundary). */
    holdUntil(seq: number, untilS: number) {
      runs[seq]!.holdUntilS = untilS;
    },
    /** Per facility, 1 where road vehicles hold it, until the next call. */
    occupy(occupied: Uint8Array) {
      road.set(occupied);
    },
    /** By line, its trains' passes over the crossings. */
    passes: (): readonly PathPass[][] => passes,
    /** Since when a crossing warns or is closed to road vehicles, NaN while it is open. */
    protectedS: (facility: number) => protectedS[facility]!,
    /** After a live edit: the crossings of the same tracks. */
    relink(nextGraph: RailGraph, nextWarningsS: readonly number[]) {
      const key = (nodes: string[]) => [...nodes].sort().join();
      const before = new Map(
        (graph.facilities ?? []).map((f, i) => [
          key(f.nodes),
          { index: i, since: protectedS[i]!, cleared: clearedS[i]! },
        ]),
      );
      const oldPasses = passes;
      graph = nextGraph;
      warningsS = nextWarningsS;
      linkCrossings();
      /** By facility, its index before the edit. */
      const was = (graph.facilities ?? []).map((f, i) => {
        const old = before.get(key(f.nodes));
        if (!old) return -1;
        protectedS[i] = old.since;
        clearedS[i] = old.cleared;
        return old.index;
      });
      for (const run of active) {
        const { motion } = lineOf(run);
        const list = passes[run.route]!,
          claimed = oldPasses[run.route]!.slice(run.passTail, run.passHead);
        const nose = run.body.atM + motion.halfM,
          standsAt = nose + run.body.w / (2 * motion.accelerationMps2);
        run.passTail = run.passHead = 0;
        while (run.passTail < list.length && nose - 2 * motion.halfM > list[run.passTail]!.toM)
          run.passTail++;
        run.passHead = run.passTail;
        // Claimed before, or too near to brake for.
        if (run.state === 'running')
          list.forEach((pass, k) => {
            const same = claimed.some(
              (p) => p.facility === was[pass.facility] && Math.abs(p.fromM - pass.fromM) < 0.01,
            );
            if (k >= run.passTail && (same || standsAt > pass.fromM)) run.passHead = k + 1;
          });
        if (run.hold?.cause !== 'crossing') continue;
        const pass = list[run.passHead];
        if (!pass) release(run, now());
        else run.hold.resource = pass.facility;
      }
      protect(now());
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
        if (run.passHead) word(run.passHead);
        // TASK-480: they order the trains' turns and open crossings again.
        word(Math.round(run.stoodS * 1e3));
        if (run.askedS !== Infinity) word(Math.round(run.askedS * 1e3));
      }
      for (const since of protectedS) if (since > -Infinity) word(Math.round(since * 1e3));
      return h >>> 0;
    },
  };
}
export type Trains = ReturnType<typeof createTrains>;
