import { riderOf } from '../src/demand/stations';
import type { CompiledCity } from '../src/network';
import type { createEngine } from '../src/sim/engine';
import { CROSSING_CLOSED } from '../src/sim/rail-crossings';
import { TRANSIT_RIDER_ID } from '../src/sim/transit';

// TASK-458: the buses, trains and riders of a day run, read from the run and adding nothing to it.

type Engine = ReturnType<typeof createEngine>;
type Counts = Record<string, number>;

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const mean = (values: number[]) => (values.length ? sum(values) / values.length : 0);
const largest = (values: number[]) => values.reduce((a, b) => Math.max(a, b), 0);
function tally(keys: string[]): Counts {
  const counts: Counts = {};
  for (const key of [...keys].sort()) counts[key] = (counts[key] ?? 0) + 1;
  return counts;
}

/** A stand this long is listed. */
const listedS = 300;

/** How long buses or trains have stood, as bus operations read it, to the second between two looks. */
function createStands() {
  const since = new Map<string, number>();
  const longest = { s: 0, id: '', cause: '' };
  const list = new Map<string, { id: string; at: string; fromS: number; s: number }>();
  return {
    longest,
    /** Of `listedS` or longer, in the order they reached it. */
    list: () => [...list.values()],
    see(id: string, speedMps: number, timeS: number, at: () => string, cause = '') {
      const sinceS = speedMps < 0.1 ? (since.get(id) ?? timeS) : null;
      if (sinceS === null) since.delete(id);
      else {
        since.set(id, sinceS);
        const s = timeS - sinceS;
        if (s > longest.s) Object.assign(longest, { s, id, cause });
        if (s < listedS) return;
        const key = `${id}@${sinceS}`;
        const stand = list.get(key);
        if (stand) stand.s = s;
        else list.set(key, { id, at: at(), fromS: sinceS, s });
      }
    },
  };
}

export type TransitCounts = ReturnType<ReturnType<typeof watchTransit>['counts']>;

/** `cars`: the trips loaded, whose vehicles come before the buses'. */
export function watchTransit(
  engine: Engine,
  { lanes, movements }: CompiledCity,
  startS: number,
  cars: () => number,
) {
  const nameOf = (lane: number) => lanes[lane]?.id ?? movements[-lane - 1]?.id ?? 'off the lanes';
  const busStands = createStands();
  const trainStands = createStands();
  const entered = new Set<string>();
  const left = new Set<string>();
  let inMap: string[] = [];
  let outside = 0;
  let longestOutsideS = 0;
  /** Of the trains with a state of their own, those waiting outside the map included. */
  let delays: Map<string, number> | null = null;
  let crossings: Uint8Array = new Uint8Array(0);
  let closures = 0;
  let rails = false;

  /** Once a simulated second. */
  function sample() {
    const { timeS, count, id, speed, state, lane, rail } = engine.snapshot();
    // One that is not driving is at a stop or in its bay, by its plan.
    for (let i = count - 1; i >= 0 && id[i]! > cars(); i--)
      busStands.see(`${id[i]}`, state[i] === 1 ? speed[i]! : Infinity, timeS, () =>
        nameOf(lane[i]!),
      );
    if (!rail) return;
    rails = true;
    rail.crossings.forEach((now, f) => {
      if (now === CROSSING_CLOSED && crossings[f] !== CROSSING_CLOSED) closures++;
    });
    crossings = rail.crossings;
    const here = rail.trains.map((train) => train.id);
    const present = new Set(here);
    for (const train of inMap) if (!present.has(train)) left.add(train);
    for (const train of here) entered.add(train);
    inMap = here;
    const own = new Map(rail.runs?.map((run) => [run.id, run]));
    for (const { id, speedMps } of rail.trains) {
      const cause = own.get(id)?.held?.cause ?? '';
      trainStands.see(id, speedMps, timeS, () => cause, cause);
    }
    if (!rail.runs) return;
    delays ??= new Map();
    outside = 0;
    for (const run of rail.runs) {
      delays.set(run.id, run.delayS);
      if (!run.outside) continue;
      outside++;
      longestOutsideS = Math.max(longestOutsideS, timeS - (run.stoodS ?? timeS));
    }
  }

  function buses(timeS: number) {
    const metrics = engine.metrics().buses;
    if (!metrics) return null;
    const all = engine.busRuns();
    const departS = (run: (typeof all)[number]) => run.calls[0]!.plannedDepartS;
    const due = all.filter((run) => departS(run) >= startS && departS(run) < timeS);
    const open = due.flatMap(({ state, calls }) => {
      if (state === 'waiting') return 'not started';
      if (state !== 'running') return [];
      return calls.at(-1)!.plannedArriveS < timeS ? 'late' : 'under way';
    });
    const calls = due.flatMap((run) => run.calls.map((call) => ({ ...call, run })));
    const served = calls.filter((call) => call.departedS !== null);
    const unserved = calls.filter((call) => call.departedS === null && call.skipped === null);
    const late = served.map((call) => call.departedS! - call.plannedDepartS);
    // At each stop of a pattern, the time since the last bus against the plan's time since the last
    // run: a run that does not come leaves a longer gap.
    const gaps: number[] = [];
    const patterns = new Map<string, typeof due>();
    for (const run of due) {
      // A run's id is its pattern's and its departure.
      const pattern = run.run.slice(0, run.run.lastIndexOf('@'));
      patterns.set(pattern, [...(patterns.get(pattern) ?? []), run]);
    }
    for (const runs of patterns.values()) {
      runs.sort((a, b) => departS(a) - departS(b));
      runs[0]!.calls.forEach((_, k) => {
        let lastS: number | null = null;
        runs.forEach((run, i) => {
          const { departedS, plannedDepartS } = run.calls[k]!;
          if (departedS === null) return;
          if (lastS !== null) {
            const plannedS = plannedDepartS - runs[i - 1]!.calls[k]!.plannedDepartS;
            gaps.push(Math.abs(departedS - lastS - plannedS));
          }
          lastS = departedS;
        });
      });
    }
    // A bus goes within the step after it is ready.
    const waits = engine
      .buses()
      .flatMap((bus) => bus.calls)
      .map((call) => (Number.isNaN(call.departS) ? timeS : call.departS) - call.readyS)
      .filter((s) => s > 0.15);
    const blocks = new Map(engine.buses().map(({ vehicle, id }) => [`${vehicle}`, id]));
    const loads = due
      .flatMap((run) => run.calls.slice(0, -1))
      .flatMap((call) => (call.departedS === null ? [] : call.load));
    return {
      buses: metrics.buses,
      /** In the day's plan: before this run, due in it, and after it. */
      dayRuns: metrics.ledger.runs,
      beforeRuns: all.filter((run) => departS(run) < startS).length,
      laterRuns: all.filter((run) => departS(run) >= timeS).length,
      /** Due in this run. */
      runs: due.length,
      done: due.filter(({ state }) => state === 'done').length,
      cancelled: tally(due.flatMap(({ state, reason }) => (state === 'cancelled' ? reason! : []))),
      open: tally(open),
      calls: calls.length,
      served: served.length,
      skipped: tally(calls.flatMap(({ skipped }) => skipped ?? [])),
      lostCalls: unserved.filter(({ run }) => run.state === 'cancelled').length,
      openCalls: unserved.filter(({ run }) => run.state !== 'cancelled').length,
      detours: metrics.detours,
      sparedJams: metrics.blocked.length,
      waitsToLeave: { count: waits.length, meanS: mean(waits), maxS: largest(waits) },
      /** Behind the plan as it leaves a stop, negative before it. */
      lateness: { meanS: mean(late), maxS: largest(late) },
      headwayDeviation: { count: gaps.length, meanS: mean(gaps), maxS: largest(gaps) },
      /** On its way, not at a stop. */
      longestStand: { s: busStands.longest.s, vehicle: busStands.longest.id },
      stands: busStands.list().map((stand) => ({ ...stand, block: blocks.get(stand.id) })),
      /** The jams spared, and the waits of 900 s for a gap. */
      blocked: metrics.blocked,
      /** Buses on the road farther on than their lane or movement is long: they never come back. */
      pastEnd: engine.buses().flatMap(({ vehicle, id }) => {
        const { state, lane, positionM } = engine.inspect(vehicle)!;
        const lengthM = (lanes[lane] ?? movements[-lane - 1])?.lengthM ?? Infinity;
        return state === 'driving' && positionM > lengthM + 1
          ? { block: id, at: nameOf(lane), beyondM: positionM - lengthM }
          : [];
      }),
      /** Runs that did not start, or are behind their last call's time. */
      openRuns: due.flatMap(({ run, state, delayS, calls }) => {
        if (state !== 'waiting' && state !== 'running') return [];
        if (state === 'running' && calls.at(-1)!.plannedArriveS >= timeS) return [];
        return { run, state, delayS, plannedS: calls[0]!.plannedDepartS };
      }),
      load: { departures: loads.length, mean: mean(loads), max: largest(loads) },
    };
  }

  function trains() {
    if (!rails) return null;
    const late = delays && [...delays.values()];
    return {
      stateful: delays !== null,
      /** Those in the map at the start included. */
      entered: entered.size,
      left: left.size,
      inMap: inMap.length,
      outside: delays && outside,
      /** Of a train that has left, as it left. */
      late: late && late.filter((s) => s > 5).length,
      delayS: late && sum(late.map((s) => Math.max(0, s))),
      /** In the map, at a stop included. */
      longestStand: { ...trainStands.longest },
      stands: trainStands.list(),
      longestOutsideS: delays && longestOutsideS,
      closures,
    };
  }

  function riders() {
    const metrics = engine.metrics().transit;
    if (!metrics) return null;
    const { transit, walkers } = engine.snapshot();
    const { lines, waits } = metrics;
    const busRuns = new Set(engine.busRuns().map(({ run }) => run));
    const aboard = transit!.vehicles.flatMap(({ id, riders }) =>
      riders.map((person) => ({ bus: busRuns.has(id), station: riderOf(person) !== null })),
    );
    const onPlatforms = [...(walkers?.id ?? [])].filter((id) => id >= TRANSIT_RIDER_ID);
    const load = lines.reduce<(typeof lines)[number] | null>(
      (a, b) => (a && a.peakLoad / a.capacity >= b.peakLoad / b.capacity ? a : b),
      null,
    );
    const of = (bus: boolean) => {
      const own = lines.filter(({ kind }) => (kind === 'bus') === bus);
      return {
        boarded: sum(own.map(({ boardings }) => boardings)),
        alighted: sum(own.map(({ alightings }) => alightings)),
        aboard: aboard.filter((rider) => rider.bus === bus && !rider.station).length,
      };
    };
    return {
      /** Persons of the mode choice. */
      bus: of(true),
      rail: of(false),
      /** TASK-128's riders, who come into the map and leave it aboard: no sum of theirs closes. */
      station: {
        boarded: sum(lines.map(({ riderBoardings }) => riderBoardings)),
        alighted: sum(lines.map(({ riderAlightings }) => riderAlightings)),
        aboard: aboard.filter(({ station }) => station).length,
      },
      denied: metrics.deniedBoardings,
      gaveUp: metrics.gaveUp,
      setDown: metrics.setDown ?? 0,
      waits,
      waiting: metrics.waiting,
      longestOpenWaitS: largest(onPlatforms.map((id) => engine.inspectWalker(id)!.currentWaitS)),
      /** The fullest line. */
      load: load && { line: load.name, peak: load.peakLoad, capacity: load.capacity },
    };
  }

  return {
    sample,
    counts: (timeS: number) => ({ buses: buses(timeS), trains: trains(), riders: riders() }),
  };
}

/** The sums that the counts of a run must make, those that they do not. */
export function openSums({ buses, trains, riders }: Partial<TransitCounts>): string[] {
  const wrong: string[] = [];
  const check = (name: string, total: number, ...parts: number[]) => {
    if (total !== sum(parts)) wrong.push(`${name} ${total} is not ${parts.join(' + ')}`);
  };
  const of = (counts: Counts) => sum(Object.values(counts));
  if (buses) {
    const { runs, done, cancelled, open, calls, served, skipped, lostCalls, openCalls } = buses;
    check('day runs', buses.dayRuns, buses.beforeRuns, runs, buses.laterRuns);
    check('runs', runs, done, of(cancelled), of(open));
    check('calls', calls, served, of(skipped), lostCalls, openCalls);
  }
  if (trains) check('trains', trains.entered, trains.left, trains.inMap);
  if (riders) {
    const { bus, rail, station, waits } = riders;
    check('bus riders', bus.boarded, bus.alighted, bus.aboard);
    check('rail riders', rail.boarded, rail.alighted, rail.aboard);
    check('waits', waits.count, bus.boarded, rail.boarded, station.boarded);
  }
  return wrong;
}

const s = (value: number) => value.toFixed(1);
const dash = (value: number | null) => (value === null ? '-' : s(value));
function reasons(counts: Counts) {
  const list = Object.entries(counts).map(([key, n]) => `${key} ${n}`);
  return list.length ? list.join(', ') : 0;
}
const sums = (counts: Partial<TransitCounts>) => openSums(counts).join('; ') || 'close';

type Cells = (string | number)[];
export interface TransitTable {
  title: string;
  columns: string[];
  /** Null where the run has no such service. */
  cells(counts: TransitCounts): Cells | null;
}

export const busTable: TransitTable = {
  title: 'Buses',
  columns: [
    ...['Buses', 'Runs', 'Done', 'Cancelled', 'Open', 'Calls', 'Served', 'Skipped', 'Lost'],
    ...['To come', 'Detours', 'Spared jams', 'Waits to leave (mean / max s)'],
    ...['Lateness (mean / max s)', 'Headway deviation (mean / max s)', 'Longest stand (s)'],
    ...['Load a departure (mean / max)', 'Sums'],
  ],
  cells({ buses: b }) {
    if (!b) return null;
    const { waitsToLeave: w, lateness, headwayDeviation: h } = b;
    return [
      ...[b.buses, b.runs, b.done, reasons(b.cancelled), reasons(b.open), b.calls, b.served],
      ...[reasons(b.skipped), b.lostCalls, b.openCalls, reasons(b.detours), b.sparedJams],
      ...[
        `${w.count} (${s(w.meanS)} / ${s(w.maxS)})`,
        `${s(lateness.meanS)} / ${s(lateness.maxS)}`,
      ],
      ...[`${s(h.meanS)} / ${s(h.maxS)}`, s(b.longestStand.s)],
      ...[`${s(b.load.mean)} / ${b.load.max}`, sums({ buses: b })],
    ];
  },
};

export const trainTable: TransitTable = {
  title: 'Trains',
  columns: [
    ...['Trains', 'Entered', 'Left', 'In the map', 'Outside', 'Over 5 s late'],
    ...['Summed delay (s)', 'Longest stand (s)', 'Longest outside (s)', 'Crossing closures'],
    'Sums',
  ],
  cells({ trains: t }) {
    if (!t) return null;
    const { s: standS, cause } = t.longestStand;
    return [
      ...[t.stateful ? 'stateful' : 'timetable', t.entered, t.left, t.inMap, t.outside ?? '-'],
      ...[t.late ?? '-', dash(t.delayS), `${s(standS)}${cause ? ` (${cause})` : ''}`],
      ...[dash(t.longestOutsideS), t.closures, sums({ trains: t })],
    ];
  },
};

export const riderTable: TransitTable = {
  title: 'Riders',
  columns: [
    ...['Boarded (bus + rail)', 'Alighted', 'Aboard', 'Station riders boarded', 'Denied'],
    ...['Gave up', 'Set down', 'Wait (mean / max s)', 'Waiting', 'Longest open wait (s)'],
    ...['Fullest line', 'Sums'],
  ],
  cells({ riders: r }) {
    if (!r) return null;
    const { bus, rail, waits, load } = r;
    const both = (key: 'boarded' | 'alighted' | 'aboard') => `${bus[key]} + ${rail[key]}`;
    return [
      ...[both('boarded'), both('alighted'), both('aboard'), r.station.boarded, r.denied],
      ...[r.gaveUp, r.setDown, `${s(waits.meanS)} / ${s(waits.maxS)}`, r.waiting],
      ...[s(r.longestOpenWaitS), load ? `${load.line} ${load.peak} of ${load.capacity}` : '-'],
      sums({ riders: r }),
    ];
  },
};
