import type { CompiledCity, CPattern } from '../network';
import type { Disruption } from '../schema';
import { busTimes, planOperations, type Block, type Operations, type Run } from './blocks';
import type { BusRiders } from './boarding';
import { createLedger } from './ledger';
import { cancels, replanLines, runLike, type PlannedRun } from './live-plan';
import type { Mover, MoverPoint } from './mover';

// TASK-452: what the buses of a plan do. Each block's vehicle leaves its depot, the map's edge or a
// layover bay, calls, waits for its departures, turns and ends its block. Pure bookkeeping: the
// mover (`sim/bus.ts`) drives. Runs, stops and patterns are numbered as in the plan the run was
// loaded with; roads and lanes as in the city of now, which live edits change (`patch`).

export const busDefaults = {
  /** How long before its first doors open a bus is due there, from the depot or the map's edge.
   * Assumed. */
  pullOutMarginS: 60,
  /** And how long before them it stands at a first stop it starts from. Assumed. */
  layoverMarginS: 10,
  /** A bus with longer between two runs leaves the road meanwhile. Assumed. */
  longLayoverS: 3600,
  /** A bus standing this long on its way cannot go on: the rest of its block is cancelled. The bus
   * itself stays (owner, 2026-11-30). */
  blockedS: 900,
};

export type BusMover = Mover & {
  /** Seconds from where a vehicle comes onto the road to a stop; null without a way. */
  leadS(from: MoverPoint[], stop: number): number | null;
  /** The stop is in the city, on a lane buses may use. */
  hasStop(stop: number): boolean;
};

const phases = ['off', 'driving', 'standing', 'ending', 'done'] as const;

interface Duty {
  block: Block;
  /** Which of the block's runs, and which of its calls, is under way or next. */
  run: number;
  call: number;
  /** The run has called at a stop; it waits for its departure at the first one it serves. */
  served: boolean;
  phase: (typeof phases)[number];
  dueS: number;
  /** Standing: when its doors open, and when it may go. */
  doorsS: number;
  readyS: number;
  /** The binding way to where it drives; null from or to a depot, when it finds its own. */
  way: number[] | null;
  /** Since when it stands on its way; NaN while it moves. */
  standsS: number;
  factor: number;
}

/** A pattern in the city of now. */
interface Now {
  legs: number[][];
  turn?: { kind: 'sameStop' | 'loop' | 'gateway'; off: string; on: string; roads: number[][] };
  /** Per call: an edit took the stop out of the pattern. */
  gone: boolean[];
}

/** The bus runs and blocks of a compiled plan; null without any. */
export function busBlocks({ transit }: CompiledCity): Operations | null {
  if (!transit) return null;
  const operations = planOperations(transit, busTimes(transit));
  return operations.blocks.length ? operations : null;
}

export function createBusOperations(
  city: CompiledCity,
  { runs, blocks }: Operations,
  mover: BusMover,
  startS: number,
) {
  const loaded = city.transit!;
  const ledger = createLedger(runs);
  const callIds = loaded.patterns.map(({ stops }) =>
    stops.map(({ stop }) => loaded.stops[stop]!.id),
  );
  /** Done or cancelled: no vehicle will drive it. */
  const over = runs.map(() => 0);
  const cancelled = runs.map(() => 0);
  /** TASK-455: null without riders, and then every call dwells its least. */
  let riders: BusRiders | null = null;
  /** On its way: a cancelled departure no longer takes it. */
  const begun = runs.map(() => 0);
  /** TASK-456: blocks whose vehicle is lost or stuck, or has no place in its depot. */
  const unusable = new Set<Block>();
  function cancel(run: number, reason: string) {
    if (over[run]) return;
    over[run] = 1;
    cancelled[run] = 1;
    ledger.cancel(run, reason);
  }

  const now = loaded.patterns.map((): Now => ({ legs: [], gone: [] }));
  let disruptions: Disruption[] = [];
  let depots: ({ out: MoverPoint[]; in: MoverPoint[] } | undefined)[] = [];
  let lineGone: boolean[] = [];

  /** Reads the plan of the city of now. A line that an edit turned off keeps its ways, with -1 for
   * the roads that are gone. */
  function read(next: CompiledCity, road: (old: number) => number) {
    const { transit } = next;
    const placeId = (idx: number | undefined) => next.places[idx ?? -1]?.id ?? '';
    for (const { idx, id } of loaded.patterns) {
      const entry = now[idx]!;
      const ids = callIds[idx]!;
      const pattern: CPattern | undefined = transit?.patterns[transit.index.pattern.get(id) ?? -1];
      const stops = pattern?.stops.map(({ stop }) => transit!.stops[stop]!.id);
      entry.legs =
        stops?.length === ids.length && stops.every((stop, i) => stop === ids[i])
          ? pattern!.legs.map(({ roads }) => roads)
          : entry.legs.map((roads) => roads.map(road));
      entry.gone = ids.map((stop) => !!stops && !stops.includes(stop));
      if (pattern)
        entry.turn = pattern.turn && {
          kind: pattern.turn.kind,
          off: placeId(pattern.turn.out),
          on: placeId(pattern.turn.in),
          roads: pattern.turn.legs.map(({ roads }) => roads),
        };
      else if (entry.turn)
        entry.turn = { ...entry.turn, roads: entry.turn.roads.map((roads) => roads.map(road)) };
    }
    disruptions = transit?.disruptions ?? [];
    depots = loaded.depots.map(({ id }) => transit?.depots[transit.index.depot.get(id) ?? -1]);
    lineGone = loaded.lines.map(({ id }) => !transit?.index.line.has(id));
    city = next;
  }
  read(city, (road) => road);

  const during = (d: Disruption, timeS: number) => d.fromS <= timeS && timeS < d.toS;
  const closed = (stop: number, timeS: number) =>
    disruptions.some(
      (d) => d.kind === 'closeStop' && d.stop === loaded.stops[stop]!.id && during(d, timeS),
    );
  function cancelTrips() {
    for (const run of runs)
      if (!begun[run.idx] && cancels(disruptions, loaded.lines[run.line]!.id, run.departS))
        cancel(run.idx, 'cancelled');
  }

  for (const run of runs) if (run.departS < startS) cancel(run.idx, 'before_start');
  cancelTrips();
  const used = loaded.depots.map(() => 0);
  for (const block of blocks) {
    const { depot } = loaded.lines[block.line]!;
    const capacity = loaded.depots[depot]?.capacity ?? null;
    if (capacity === null || block.runs.every((run) => over[run])) continue;
    if (used[depot]! < capacity) used[depot]!++;
    else {
      for (const run of block.runs) cancel(run, 'no_vehicle');
      unusable.add(block);
    }
  }

  const duties = blocks.map((block): Duty => ({
    block,
    run: -1,
    call: 0,
    served: false,
    phase: 'off',
    dueS: Infinity,
    doorsS: 0,
    readyS: 0,
    way: null,
    standsS: NaN,
    factor: 1,
  }));
  const runOf = (duty: Duty) => runs[duty.block.runs[duty.run]!]!;
  const nextRun = (duty: Duty) => duty.block.runs.findIndex((run, i) => i > duty.run && !over[run]);
  /** The pattern `step` on in its line's round. */
  function neighbour(pattern: number, step: number) {
    const { patterns } = loaded.lines[loaded.patterns[pattern]!.line]!;
    return patterns[(patterns.indexOf(pattern) + step + patterns.length) % patterns.length]!;
  }
  const callOf = ({ pattern }: Run, call: number) => loaded.patterns[pattern]!.stops[call]!;
  const depotOf = ({ line }: Run) => depots[loaded.lines[line]!.depot];
  const gateway = (
    place: string,
    direction: 'connectorsIn' | 'connectorsOut',
    road: number,
  ): MoverPoint[] =>
    (city.places[city.index.place.get(place) ?? -1]?.[direction] ?? [])
      .map((idx) => city.connectors[idx]!)
      .filter(({ lane }) => city.lanes[lane]!.road === road);

  /** Where the vehicle of a run comes onto the road; null: at its first stop. A line that turns
   * over the map's edge starts there. */
  function origin(run: Run): { from: MoverPoint[]; roads: number[] | null } | null {
    const { turn } = now[neighbour(run.pattern, -1)]!;
    if (turn?.kind === 'gateway') {
      const roads = turn.roads[1]!;
      const from = gateway(turn.on, 'connectorsOut', roads[0]!);
      if (from.length) return { from, roads };
    }
    const from = depotOf(run)?.out ?? [];
    return from.length ? { from, roads: null } : null;
  }

  /** Where a vehicle goes after its last run; no points: off the road at its last stop. */
  function ending(run: Run): { to: MoverPoint[]; roads: number[] | null } {
    const { turn } = now[run.pattern]!;
    if (turn?.kind === 'gateway') {
      const roads = turn.roads[0]!;
      const to = gateway(turn.off, 'connectorsIn', roads.at(-1)!);
      if (to.length) return { to, roads };
    }
    return { to: depotOf(run)?.in ?? [], roads: null };
  }

  function begin(duty: Duty, run: number) {
    duty.run = run;
    duty.call = 0;
    duty.served = false;
  }

  /** The block's next run, its vehicle off the road. */
  function prepare(duty: Duty) {
    begin(duty, nextRun(duty));
    if (duty.run === -1) {
      duty.phase = 'done';
      return;
    }
    duty.phase = 'off';
    const run = runOf(duty);
    const source = origin(run);
    const lead = source ? mover.leadS(source.from, run.calls[0]!.stop) : null;
    duty.dueS =
      run.departS -
      callOf(run, 0).minDwellS -
      (lead === null ? busDefaults.layoverMarginS : lead + busDefaults.pullOutMarginS);
  }

  function extend(duty: Duty, roads: number[]) {
    if (duty.way) duty.way = duty.way.length ? [...duty.way, ...roads.slice(1)] : roads;
  }

  function drive(duty: Duty, call: number, timeS: number) {
    const run = runOf(duty);
    const { stop, departS } = run.calls[call]!;
    const layover = !duty.served && { layoverUntilS: departS - callOf(run, call).minDwellS };
    return (
      mover.hasStop(stop) &&
      mover.command(duty.block.idx, { kind: 'drive', stop, roads: duty.way, ...layover }, timeS) !==
        false
    );
  }

  /** Sends a bus to its next call, past the ones it cannot make; after the last, round to the
   * block's next run or off the road. A run that makes none of its calls is cancelled. */
  function proceed(duty: Duty, timeS: number) {
    duty.standsS = NaN;
    /** The run it has just ended. */
    let ended = -1;
    for (;;) {
      const run = runOf(duty);
      const { calls } = run;
      if (duty.call === calls.length) {
        const next = nextRun(duty);
        if (!continues(duty, next)) return finish(duty, calls.length - 1, timeS);
        const { turn } = now[run.pattern]!;
        ended = duty.run;
        begin(duty, next);
        if (turn!.kind === 'loop') extend(duty, turn!.roads[0]!);
        continue;
      }
      const { stop } = calls[duty.call]!;
      let reason: string;
      if (closed(stop, timeS)) reason = 'closed';
      else if (now[run.pattern]!.gone[duty.call] || !mover.hasStop(stop)) reason = 'removed';
      else if (drive(duty, duty.call, timeS)) {
        duty.phase = 'driving';
        return;
      } else if (ended !== -1 && duty.call === 0) {
        // No way round: the next run starts where it would without this one, when it is due.
        duty.run = ended;
        duty.call = runOf(duty).calls.length;
        return finish(duty, duty.call - 1, timeS);
      } else reason = 'unreachable';
      begun[run.idx] = 1;
      if (duty.call === calls.length - 1 && !duty.served) cancel(run.idx, reason);
      else ledger.skip(run.idx, reason);
      if (++duty.call === calls.length) over[run.idx] = 1;
      else extend(duty, now[run.pattern]!.legs[duty.call - 1]!);
    }
  }

  /** Whether the bus goes from the end of its run round to the block's run `next`. */
  function continues(duty: Duty, next: number) {
    const { pattern, endS } = runOf(duty);
    const { turn } = now[pattern]!;
    if (next === -1 || !turn || turn.kind === 'gateway') return false;
    const onward = runs[duty.block.runs[next]!]!;
    return (
      onward.pattern === neighbour(pattern, 1) && onward.departS - endS <= busDefaults.longLayoverS
    );
  }

  /** Off the road: at its depot or the map's edge, else at the stop of `call`, where it stands or
   * goes on to. */
  function finish(duty: Duty, call: number, timeS: number) {
    const { idx } = duty.block;
    const run = runOf(duty);
    const { to, roads } = ending(run);
    if (to.length) {
      if (!roads || call < run.calls.length - 1) duty.way = null;
      else if (duty.phase !== 'ending') extend(duty, roads);
    }
    duty.phase = 'ending';
    if (to.length && mover.command(idx, { kind: 'finish', to, roads: duty.way }, timeS) !== false)
      return;
    const state = mover.state(idx);
    if (state && !state.at && drive(duty, call, timeS)) return;
    mover.command(idx, { kind: 'finish' }, timeS);
  }

  function arrive(duty: Duty, timeS: number, doorsS: number) {
    const run = runOf(duty);
    const { minDwellS, timingPoint } = callOf(run, duty.call);
    const holds = timingPoint || !duty.served;
    const ready = (closeS: number) =>
      holds ? Math.max(closeS, run.calls[duty.call]!.departS) : closeS;
    const open = riders?.open(run.idx, duty.call, timeS, doorsS, ready(doorsS + minDwellS));
    ledger.arrive(run.idx, timeS, open?.alighted);
    const closeS = Math.max(doorsS + minDwellS, open?.busyS ?? -Infinity);
    duty.doorsS = doorsS;
    duty.readyS = ready(closeS);
    begun[run.idx] = 1;
    duty.served = true;
    duty.phase = 'standing';
    mover.command(duty.block.idx, { kind: 'dwell', untilS: closeS }, timeS);
    if (duty.readyS > closeS)
      mover.command(duty.block.idx, { kind: 'hold', untilS: duty.readyS }, timeS);
  }

  function leave(duty: Duty, timeS: number) {
    const run = runOf(duty);
    const { stop } = run.calls[duty.call]!;
    const last = duty.call === run.calls.length - 1;
    const next = last ? nextRun(duty) : -1;
    const goesOn = last && continues(duty, next);
    const onward = goesOn ? runs[duty.block.runs[next]!]!.calls[0]!.stop : -1;
    const stays = onward === stop && !closed(stop, timeS);
    const ends = last && !goesOn && !ending(run).to.length;
    const road = { kind: 'road', road: -1 } as const;
    if (!stays && !ends && !mover.canEnter(duty.block.idx, road)) return;
    const { boarded, denied } = riders?.close(run.idx) ?? {};
    ledger.depart(run.idx, timeS, boarded, denied);
    duty.way = last ? [] : now[run.pattern]!.legs[duty.call]!;
    duty.call++;
    if (last) over[run.idx] = 1;
    if (!stays) return proceed(duty, timeS);
    begin(duty, next);
    arrive(duty, timeS, timeS);
  }

  for (const duty of duties) prepare(duty);
  const dutyOf = runs.map(
    (run) => duties.find(({ block }) => block.runs.includes(run.idx)) ?? null,
  );

  /** The run a vehicle drives or stands at a stop in; at the end of it, the one it was on. */
  const onRun = (duty: Duty) =>
    duty.phase === 'off' || duty.phase === 'done' ? undefined : runOf(duty);
  const replanned = (next: CompiledCity, timeS: number) =>
    replanLines(next.transit, loaded, {
      timeS,
      runs,
      blocks,
      records: ledger.records(),
      begun: (run) => !!begun[run] || (!!dutyOf[run] && onRun(dutyOf[run])?.idx === run),
      under: ({ idx }) => (duties[idx]!.phase === 'ending' ? null : (onRun(duties[idx]!) ?? null)),
      unusable: (block) => unusable.has(block),
    });
  /** A run of an edit, which waits for its departure: its number. */
  function plan({ id, departS, like, known }: PlannedRun) {
    const idx = known?.idx ?? runs.length;
    if (!known) {
      runs.push(runLike(like, idx, id, departS));
      ledger.add(runs[idx]!);
      for (const list of [over, cancelled, begun]) list.push(0);
      dutyOf.push(null);
    } else if (cancelled[idx]) {
      ledger.reinstate(idx);
      over[idx] = cancelled[idx] = 0;
    }
    return idx;
  }
  /** The runs a vehicle takes from here on, after the one it is on. */
  function take(duty: Duty, onward: PlannedRun[]) {
    const { block } = duty;
    const on = onRun(duty)?.idx;
    block.runs = block.runs.filter((run) => begun[run] || run === on);
    duty.run = on === undefined ? block.runs.length : block.runs.indexOf(on);
    for (const planned of onward) {
      const idx = plan(planned);
      dutyOf[idx] = duty;
      block.runs.push(idx);
    }
    if (duty.phase === 'done' && onward.length) duty.phase = 'off';
  }

  return {
    ledger,
    runs,
    blocks,
    /** TASK-455: the riders of the runs, from here on. */
    serve(service: BusRiders) {
      riders = service;
    },
    /** A run whose vehicle is on the road, or null: its block, its call (the one it stands at or
     * drives to) and while it stands, when its doors open and when it goes. */
    under(run: number) {
      const duty = dutyOf[run];
      if (!duty || duty.phase === 'off' || duty.phase === 'done' || runOf(duty).idx !== run)
        return null;
      const { block, call, doorsS, readyS } = duty;
      const standing = duty.phase === 'standing';
      return { block: block.idx, call, standing: standing ? { doorsS, readyS } : null };
    },
    /** The doors of a standing bus stay open until then. */
    keep(run: number, untilS: number) {
      const duty = dutyOf[run]!;
      duty.readyS = Math.max(duty.readyS, untilS);
    },
    /** Whether a call will not be made: the run is cancelled, or its stop closed or gone. */
    fails: (run: number, call: number, timeS: number) => {
      const { pattern, calls } = runs[run]!;
      const { stop } = calls[call]!;
      return (
        !!cancelled[run] || now[pattern]!.gone[call]! || !mover.hasStop(stop) || closed(stop, timeS)
      );
    },
    /** Whether its stop is gone for the day. */
    gone: (run: number, call: number) =>
      now[runs[run]!.pattern]!.gone[call]! || !mover.hasStop(runs[run]!.calls[call]!.stop),
    over: (run: number) => !!over[run],
    state: (block: number) => mover.state(block),
    step(timeS: number) {
      for (const duty of duties) {
        if (duty.phase === 'done') continue;
        const { idx, line } = duty.block;
        if (duty.phase === 'off') {
          if (timeS < duty.dueS - 1e-9) continue;
          const run = runOf(duty);
          const source = origin(run);
          const from = source ? { from: source.from } : { stop: run.calls[0]!.stop };
          mover.command(idx, { kind: 'leaveDepot', ...from }, timeS);
          duty.way = source ? source.roads : [];
          duty.factor = 1;
          proceed(duty, timeS);
          continue;
        }
        const state = mover.state(idx);
        if (duty.phase === 'ending') {
          if (!state) prepare(duty);
          else if (state.at) mover.command(idx, { kind: 'finish' }, timeS);
          continue;
        }
        let factor = 1;
        for (const d of disruptions)
          if (d.kind === 'speedLimit' && d.line === loaded.lines[line]!.id && during(d, timeS))
            factor *= d.factor;
        if (factor !== duty.factor) mover.command(idx, { kind: 'limit', factor }, timeS);
        duty.factor = factor;
        if (duty.phase === 'standing') {
          if (timeS >= duty.readyS - 1e-9) leave(duty, timeS);
          continue;
        }
        const { stop } = runOf(duty).calls[duty.call]!;
        if (state?.at?.stop === stop) arrive(duty, timeS, state.at.sinceS);
        else if (closed(stop, timeS)) proceed(duty, timeS);
        else if (!state || state.speedMps >= 0.1) duty.standsS = NaN;
        else if (Number.isNaN(duty.standsS)) duty.standsS = timeS;
        else if (timeS - duty.standsS >= busDefaults.blockedS - 1e-9) {
          for (const run of duty.block.runs) cancel(run, 'blocked');
          unusable.add(duty.block);
          finish(duty, duty.call, timeS);
        }
      }
    },
    /** The bus is off the road for good, and not by its plan. */
    lost(block: number, reason: string) {
      for (const run of duties[block]!.block.runs) cancel(run, reason);
      duties[block]!.phase = 'done';
      unusable.add(duties[block]!.block);
    },
    /** Whether the plan of `next` needs more buses than this day has, or has a stop on a pattern that
     * its buses do not know. */
    needsRestart(next: CompiledCity, timeS: number) {
      const { transit } = next;
      if (!transit || !busBlocks(next)) return false;
      return (
        replanned(next, timeS) === null ||
        loaded.patterns.some(({ idx, id }) => {
          const pattern = transit.patterns[transit.index.pattern.get(id) ?? -1];
          const stops = pattern?.stops.map(({ stop }) => transit.stops[stop]!.id) ?? [];
          let at = 0;
          for (const stop of callIds[idx]!) if (stop === stops[at]) at++;
          return at < stops.length;
        })
      );
    },
    /** TASK-456: the runs to come of the lines whose windows `next` changes, before anything else of
     * the edit: riders plan with them. Runs keep their numbers; new ones follow. */
    replan(next: CompiledCity, timeS: number) {
      for (const { withdraw, missed, blocks } of replanned(next, timeS)!) {
        for (const { idx } of withdraw) cancel(idx, 'replanned');
        for (const { block, runs: onward } of blocks) take(duties[block.idx]!, onward);
        for (const run of missed) cancel(plan(run), 'no_vehicle');
      }
    },
    /** TASK-489: an edit of the disruptions alone. The runs they cancel go; a block off the road
     * whose next run that was waits for the one after. */
    disrupt(next: CompiledCity) {
      read(next, (road) => road);
      cancelTrips();
      for (const duty of duties)
        if (duty.phase === 'off' && duty.run !== -1 && over[duty.block.runs[duty.run]!]) {
          duty.run--;
          prepare(duty);
        }
    },
    /** After the mover's own patch: each bus keeps its block. */
    patch(next: CompiledCity, road: (old: number) => number, timeS: number) {
      read(next, road);
      cancelTrips();
      for (const duty of duties) {
        if (lineGone[duty.block.line])
          for (const run of duty.block.runs) if (!begun[run]) cancel(run, 'line_removed');
        duty.way &&= duty.way.map(road);
        if (duty.phase === 'off') {
          duty.run--;
          prepare(duty);
        } else if (duty.phase === 'driving') {
          const run = runOf(duty);
          // A way the edit broke, where the plan has another: the plan's.
          const before = now[neighbour(run.pattern, -1)]!.turn;
          const way =
            duty.call > 0
              ? now[run.pattern]!.legs[duty.call - 1]
              : before?.roads[before.kind === 'gateway' ? 1 : 0];
          if (duty.way?.includes(-1) && way && !way.includes(-1)) duty.way = way;
          if (over[run.idx]) finish(duty, duty.call, timeS);
          else proceed(duty, timeS);
        } else if (duty.phase === 'ending') {
          finish(duty, Math.min(duty.call, runOf(duty).calls.length - 1), timeS);
        }
      }
    },
    detail(block: number) {
      const duty = duties[block]!;
      const { id, name } = loaded.lines[duty.block.line]!;
      const running = duty.phase === 'driving' || duty.phase === 'standing';
      const run = running ? runOf(duty) : undefined;
      return {
        line: id,
        lineName: name,
        run: run?.id ?? null,
        nextStop: run ? loaded.stops[run.calls[duty.call]!.stop]!.name : null,
        delayS: run ? ledger.delayS(run.idx) : null,
      };
    },
    hash(word: (value: number) => void) {
      for (const duty of duties) {
        word(duty.run);
        word(duty.call);
        word(phases.indexOf(duty.phase));
        word(Math.round(duty.readyS * 10));
      }
      const { done, cancelled, served, skipped, delayS } = ledger.totals();
      for (const value of [done, cancelled, served, skipped, Math.round(delayS * 10)]) word(value);
    },
  };
}
export type BusOperations = ReturnType<typeof createBusOperations>;
