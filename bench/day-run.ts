import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { cpus, freemem } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { compile, type CompiledCity } from '../src/network';
import type { City, SimParams, TripRequest } from '../src/schema';
import { createEngine } from '../src/sim/engine';
import { openBundled, realPlaceBuilds } from './bundled-cities';
import {
  busTable,
  riderTable,
  trainTable,
  watchTransit,
  type TransitCounts,
  type TransitTable,
} from './day-transit';
import { probeMorning } from './import-probe';

// TASK-441: full-day and higher-demand runs of the bundled cities, each in its own process. The run
// is `probeMorning`'s (the generated population, the archive's own signals). Usage:
//   npm run day-run -- <out dir> [--city all | id,id] [--scale 0.15,1] [--seed 1-3] [--from 7]
//     [--to 24] [--choice on|off] [--transit off|on|off,on] [--trains timetable|stateful]
//     [--jobs 4] [--limit <minutes>] [--resume]
// TASK-458: `--transit on` drives the bus lines of the city's plan, and the trains on states of their
// own with `--trains stateful`; off, the default, is the run and the table without them.
// Writes one JSON file a run and `table.md` over every run in the directory. `--resume` keeps the
// runs already there (one cut by `--limit` runs again only under a higher limit) and refuses runs of
// other code. Everything but `timing` repeats exactly, and how far a cut run got.

export interface DayOptions {
  city: string;
  scale: number;
  seed: number;
  fromH: number;
  toH: number;
  choice: boolean;
  /** TASK-458: both absent with transit off. */
  buses?: true;
  trains?: 'stateful';
  /** TASK-490: driver settings turned on; absent with none. */
  driver?: (keyof SimParams['driver'])[];
}

/** The counters at the end of a simulated hour, totals since the start. */
interface Hour {
  timeS: number;
  completed: number;
  failed: number;
  gridlocked: number;
  respawns: number;
  driving: number;
  queued: number;
  stateHash: number;
}

export type DayRun = ReturnType<typeof runDay>;
export type StoredRun = DayRun & { code: string; limitMin: number | null };

class TimeLimit extends Error {}

/** One run in this process. `limitS` is wall time: a run that reaches it stops and has only its full
 * simulated hours (`finished` false). `onStep` sees the engine after each step and its hour's counts
 * (TASK-458's incidents edit the run there). */
export function runDay(
  city: City,
  options: DayOptions,
  limitS = Infinity,
  onStep?: (engine: ReturnType<typeof createEngine>, compiled: CompiledCity) => void,
) {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const { compiled } = result;
  const endS = options.toH * 3600;
  const engine = createEngine();
  const { load } = engine;
  let trips: TripRequest[] = [];
  engine.load = (input) => {
    trips = input.trips;
    load(input);
  };
  const started = performance.now();
  const hours: Hour[] = [];
  const timing = { hourWallS: [] as number[], hourCpuS: [] as number[] };
  const watch = watchTransit(engine, compiled, options.fromH * 3600, () => trips.length);
  const watched = !!options.buses || !!compiled.rail;
  /** Wall time of the looks at the buses and trains, no step's. */
  let lookS = 0;
  let transit = null as TransitCounts | null;
  let peakDriving = 0;
  let wall = started;
  let cpu = process.cpuUsage();
  let tick = 0;
  function closeHour() {
    timing.hourWallS.push((performance.now() - wall) / 1000 - lookS);
    const { user, system } = process.cpuUsage(cpu);
    timing.hourCpuS.push((user + system) / 1e6 - lookS);
    transit = watch.counts(Math.round(engine.timeS));
    lookS = 0;
    wall = performance.now();
    cpu = process.cpuUsage();
    const m = engine.metrics();
    hours.push({
      timeS: Math.round(engine.timeS),
      completed: m.trips.completed,
      failed: m.trips.failed,
      gridlocked: m.failedByReason.gridlocked,
      respawns: m.respawns,
      driving: m.trips.driving,
      queued: m.trips.queuedOrigin + m.trips.queuedDestination,
      stateHash: engine.stateHash(),
    });
  }
  const base = { ...options, hours, timing };
  let morning: ReturnType<typeof probeMorning>;
  try {
    morning = probeMorning(city, compiled, options.scale, {
      demandSeed: options.seed,
      modeChoice: options.choice,
      startS: options.fromH * 3600,
      endS,
      untilS: endS,
      engine,
      busService: options.buses,
      trains: options.trains,
      ...(options.driver && { driver: options.driver }),
      observe() {
        // The clock starts after the first step, so the hours hold no generation or loading.
        if (++tick === 1) {
          wall = performance.now();
          cpu = process.cpuUsage();
        }
        if (watched && tick % 10 === 0) {
          const look = performance.now();
          watch.sample();
          lookS += (performance.now() - look) / 1000;
        }
        if (tick % 100 === 0 && performance.now() - started > limitS * 1000) throw new TimeLimit();
        if (tick % 600 === 0) peakDriving = Math.max(peakDriving, engine.metrics().trips.driving);
        if (tick % 36000 === 0) closeHour();
        onStep?.(engine, compiled);
      },
    });
  } catch (error) {
    if (!(error instanceof TimeLimit)) throw error;
    return { ...base, transit, finished: false as const };
  }
  const metrics = engine.metrics();
  // The vehicle trips: those the engine released, and those it still holds although they are due
  // (their person or car is not there).
  let held = 0;
  let lateUnfinished = 0;
  let worstDelayS = 0;
  const reasons: Record<string, number> = {};
  const failedTo: Record<string, Record<string, number>> = {};
  const failedToKind: Record<string, Record<string, number>> = {};
  for (const [i, o] of metrics.tripOutcomes!.entries()) {
    if (o.mode !== 'car') continue;
    // Null before the engine releases the trip.
    const detail = engine.inspect(i + 1);
    if (!detail) {
      if (trips[i]!.departS < endS) held++;
    } else if (o.failReason) {
      reasons[o.failReason] = (reasons[o.failReason] ?? 0) + 1;
      const to = (failedTo[o.failReason] ??= {});
      to[detail.destinationPlace] = (to[detail.destinationPlace] ?? 0) + 1;
      const { kind } = city.places[detail.destinationPlace]!;
      const kinds = (failedToKind[o.failReason] ??= {});
      kinds[kind] = (kinds[kind] ?? 0) + 1;
    } else if (detail.state === 'completed')
      worstDelayS = Math.max(worstDelayS, o.arrivedS! - o.departedS! - o.freeFlowS!);
    else if (trips[i]!.departS < endS - 900) lateUnfinished++;
  }
  const { completed, failed, driving, queuedOrigin, queuedDestination } = metrics.trips;
  const unfinished = driving + queuedOrigin + queuedDestination;
  const { gridlocked } = metrics.failedByReason;
  // The head of a lane may be a bus.
  const carTrips = new Set(trips.map(({ id }) => id));
  const stalledHeads = morning.stalledHeadDetails.filter((h) => carTrips.has(h.tripId)).length;
  return {
    ...base,
    transit,
    finished: true as const,
    persons: morning.persons,
    requested: completed + failed + unfinished + held,
    held,
    completed,
    failed,
    failedByReason: Object.fromEntries(Object.entries(reasons).sort()),
    failedToKind,
    /** The five destinations with the most failures of each reason. */
    failedTo: Object.fromEntries(
      Object.entries(failedTo).map(([reason, to]) => [
        reason,
        Object.entries(to)
          .sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1))
          .slice(0, 5),
      ]),
    ),
    unfinished,
    driving,
    queuedOrigin,
    queuedDestination,
    lateUnfinished,
    respawns: metrics.respawns,
    gridlocked,
    meanDelayS: metrics.meanDelayS,
    worstDelayS,
    stalledHeads,
    /** No released trip is unfinished unless it was due in the last 15 minutes, none was given up as
     * gridlocked, and no head has stood for 300 s at the end. */
    drains: lateUnfinished === 0 && gridlocked === 0 && stalledHeads === 0,
    peakDriving,
    stateHash: engine.stateHash(),
  };
}

/** The transit a run has; empty with it off. */
const service = (o: DayOptions) =>
  [...(o.buses ? ['buses'] : []), ...(o.trains ? ['trains'] : [])].join('-');
const nameWithout = (o: DayOptions) =>
  `${o.city}-x${o.scale}-h${o.fromH}-${o.toH}-choice-${o.choice ? 'on' : 'off'}-s${o.seed}` +
  (o.driver ? `-${o.driver.join('-')}` : '');
const runName = (o: DayOptions) => nameWithout(o) + (service(o) && `-${service(o)}`);
const hour = (h: number) => `${String(h).padStart(2, '0')}:00`;
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const row = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`;
const idColumns = ['City', 'Demand', 'Hours', 'Choice', 'Seed'];
const idCells = (r: DayOptions) => [
  ...[r.city, r.scale, `${hour(r.fromH)}-${hour(r.toH)}`, r.choice ? 'on' : 'off', r.seed],
];

/** The Markdown table of some runs, in the order given. */
export function dayTable(runs: StoredRun[]): string {
  const columns = [
    ...[...idColumns, 'Requested', 'Held', 'Completed', 'Failed'],
    ...['Unfinished', 'Respawns', 'Gridlocked', 'Mean delay (s)', 'Worst delay (s)', 'Drains'],
    ...['Peak driving', 'Step wall / CPU (s per simulated hour)', 'State hash'],
  ];
  const rows = [row(columns), row(columns.map(() => '---'))];
  for (const r of runs) {
    const id = idCells(r);
    const last = r.hours.at(-1);
    const { hourWallS, hourCpuS } = r.timing;
    const step = last ? `${mean(hourWallS).toFixed(1)} / ${mean(hourCpuS).toFixed(1)}` : '-';
    if (!r.finished) {
      const open = last ? `${last.driving + last.queued} open` : '-';
      const failed = last ? `${last.failed} (${last.gridlocked} gridlocked)` : '-';
      rows.push(
        row([
          ...[...id, '-', '-', last?.completed ?? '-', failed, open, last?.respawns ?? '-'],
          last?.gridlocked ?? '-',
          ...[
            '-',
            '-',
            `cut at ${r.limitMin} min wall, ${hour((last?.timeS ?? 0) / 3600)} reached`,
          ],
          ...['-', step, last?.stateHash ?? '-'],
        ]),
      );
      continue;
    }
    const why = Object.entries(r.failedByReason).map(([k, n]) => `${k} ${n}`);
    rows.push(
      row([
        ...[...id, r.requested, r.held, r.completed],
        `${r.failed}${why.length ? ` (${why.join(', ')})` : ''}`,
        ...[r.unfinished, r.respawns, r.gridlocked, r.meanDelayS.toFixed(1)],
        ...[r.worstDelayS.toFixed(0), r.drains ? 'yes' : 'no', r.peakDriving, step, r.stateHash],
      ]),
    );
  }
  return rows.join('\n') + '\n';
}

/** The cars of the runs with transit less those of the same runs without, at the last hour both have. */
function differences(on: StoredRun[], off: StoredRun[]) {
  const signed = (n: number, digits = 0) => `${n > 0 ? '+' : ''}${n.toFixed(digits)}`;
  const open = (h: Hour) => h.driving + h.queued;
  return on.map((r) => {
    const base = off.find((o) => runName(o) === nameWithout(r));
    const hours = Math.min(r.hours.length, base?.hours.length ?? 0);
    if (!base || !hours) return Array<string>(9).fill('-');
    const [a, b] = [base.hours[hours - 1]!, r.hours[hours - 1]!];
    const wall = ({ timing }: StoredRun) => mean(timing.hourWallS.slice(0, hours));
    let [requested, delay] = ['-', '-'];
    if (r.finished && base.finished) {
      requested = signed(r.requested - base.requested);
      const byS = r.meanDelayS - base.meanDelayS;
      const share = base.meanDelayS ? ` (${signed((100 * byS) / base.meanDelayS, 1)}%)` : '';
      delay = signed(byS, 1) + share;
    }
    return [
      ...[hour(b.timeS / 3600), requested, signed(b.completed - a.completed)],
      signed(b.failed - a.failed),
      ...[signed(open(b) - open(a)), signed(b.respawns - a.respawns)],
      ...[signed(b.gridlocked - a.gridlocked), delay, (wall(r) / wall(base)).toFixed(2)],
    ];
  });
}

/** The runs without transit, and where there are runs with it, their cars, the difference, and the
 * buses, trains and riders. A cut run counts to its last full hour. */
export function dayReport(runs: StoredRun[]): string {
  const off = runs.filter((r) => !service(r));
  const on = runs.filter((r) => service(r));
  if (!on.length) return dayTable(off);
  const section = (
    title: string,
    list: StoredRun[],
    columns: string[],
    cells: (string | number)[][],
  ) => {
    const header = [...idColumns, 'Transit', ...columns];
    const rows = list.map((r, i) => [...idCells(r), service(r) || 'off', ...cells[i]!]);
    return `## ${title}\n\n${[header, header.map(() => '---'), ...rows].map(row).join('\n')}\n`;
  };
  const counts = (list: StoredRun[], { title, columns, cells }: TransitTable) =>
    section(
      title,
      list,
      columns,
      list.map((r) => (r.transit && cells(r.transit)) ?? columns.map(() => '-')),
    );
  return [
    dayTable(off),
    ...[...new Set(on.map(service))].map(
      (kind) => `## Cars, ${kind}\n\n${dayTable(on.filter((r) => service(r) === kind))}`,
    ),
    section(
      'Cars, on less off',
      on,
      [
        ...['At', 'Requested', 'Completed', 'Failed', 'Open', 'Respawns', 'Gridlocked'],
        ...['Mean delay (s)', 'Step wall, of off'],
      ],
      differences(on, off),
    ),
    counts(on, busTable),
    counts(runs, trainTable),
    counts(runs, riderTable),
  ].join('\n');
}

/** Whole numbers: `1-3` or `1,4`. */
export function seedList(text: string): number[] {
  return text.split(',').flatMap((part) => {
    const [a = NaN, b = a] = part.split('-').map(Number);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a)
      throw new Error(`Bad --seed ${text}`);
    return Array.from({ length: b - a + 1 }, (_, i) => a + i);
  });
}

/** The last commit that changed what a run reads, `-dirty` with uncommitted changes. */
export function codeVersion(): string {
  const paths = ['--', 'src', 'fixtures/projects'];
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const commit = git('log', '-1', '--format=%h', ...paths);
  return git('status', '--porcelain', ...paths) ? `${commit}-dirty` : commit;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      city: { type: 'string', default: 'all' },
      scale: { type: 'string', default: '0.15' },
      seed: { type: 'string', default: '1' },
      from: { type: 'string', default: '7' },
      to: { type: 'string', default: '24' },
      choice: { type: 'string', default: 'on' },
      transit: { type: 'string', default: 'off' },
      trains: { type: 'string', default: 'timetable' },
      driver: { type: 'string' },
      jobs: { type: 'string', default: '4' },
      limit: { type: 'string' },
      resume: { type: 'boolean', default: false },
      worker: { type: 'boolean', default: false },
    },
  });
  const out = positionals[0];
  if (!out) throw new Error('Usage: day-run <out dir> [options], see bench/day-run.ts');
  const [fromH, toH, jobs] = [Number(values.from), Number(values.to), Number(values.jobs)];
  if (![fromH, toH].every(Number.isInteger) || fromH < 0 || fromH >= toH || toH > 24)
    throw new Error('--from and --to are whole hours');
  if (!(jobs >= 1 && jobs <= cpus().length)) throw new Error('--jobs is 1 to the cores');
  if (values.choice !== 'on' && values.choice !== 'off') throw new Error('--choice is on or off');
  const services = values.transit.split(',');
  if (services.some((on) => on !== 'off' && on !== 'on'))
    throw new Error('--transit is off, on or off,on');
  const stateful = values.trains === 'stateful';
  const driver = values.driver?.split(',') as DayOptions['driver'];
  if (!stateful && values.trains !== 'timetable')
    throw new Error('--trains is timetable or stateful');
  if (stateful && !services.includes('on')) throw new Error('--trains stateful needs --transit on');
  const order = Object.keys(realPlaceBuilds);
  const cities = values.city === 'all' ? order : values.city.split(',');
  const limitMin = values.limit === undefined ? null : Number(values.limit);
  if (limitMin !== null && !(limitMin > 0)) throw new Error('--limit is in minutes');
  const runs: DayOptions[] = values.scale.split(',').flatMap((scale) =>
    cities.flatMap((city) =>
      seedList(values.seed).flatMap((seed) =>
        services.map((on): DayOptions => ({
          city,
          scale: Number(scale),
          seed,
          fromH,
          toH,
          choice: values.choice === 'on',
          ...(on === 'on' && { buses: true }),
          ...(on === 'on' && stateful && { trains: 'stateful' }),
          ...(driver && { driver }),
        })),
      ),
    ),
  );
  if (runs.some((r) => !(r.scale > 0))) throw new Error('--scale is a positive number or a list');
  const code = codeVersion();
  const fileOf = (o: DayOptions) => join(out, `${runName(o)}.json`);

  if (values.worker) {
    const options = runs[0]!;
    const { city } = await openBundled(options.city);
    const run = runDay(city, options, (limitMin ?? Infinity) * 60);
    const stored: StoredRun = { ...run, code, limitMin };
    writeFileSync(`${fileOf(options)}.tmp`, JSON.stringify(stored, null, 1) + '\n');
    renameSync(`${fileOf(options)}.tmp`, fileOf(options));
    return;
  }

  mkdirSync(out, { recursive: true });
  const read = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as StoredRun;
  const queue = runs.filter((options) => {
    if (!values.resume || !existsSync(fileOf(options))) return true;
    const before = read(fileOf(options));
    if (before.code !== code)
      throw new Error(`${fileOf(options)} is of ${before.code}, this is ${code}`);
    return !before.finished && (limitMin ?? Infinity) > (before.limitMin ?? Infinity);
  });
  console.info(`${queue.length} of ${runs.length} runs, ${jobs} at once, ${code}`);
  let left = queue.length;
  const runChild = (o: DayOptions) =>
    new Promise<void>((done) => {
      const child = spawn(
        process.execPath,
        [
          ...[
            `--max-old-space-size=${o.scale < 0.5 ? 2000 : 3000}`,
            ...process.execArgv,
            process.argv[1]!,
            out,
          ],
          ...['--city', o.city, '--scale', String(o.scale), '--seed', String(o.seed)],
          ...['--from', String(o.fromH), '--to', String(o.toH), '--choice', values.choice],
          ...['--transit', o.buses ? 'on' : 'off', '--trains', o.trains ?? 'timetable'],
          ...(o.driver ? ['--driver', o.driver.join(',')] : []),
          ...(limitMin === null ? [] : ['--limit', String(limitMin)]),
          '--worker',
        ],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let err = '';
      child.stderr.on('data', (chunk) => (err = (err + chunk).slice(-2000)));
      child.on('close', (status) => {
        if (status !== 0) process.exitCode = 1;
        console.info(`${runName(o)}: ${status === 0 ? 'done' : `failed, ${err}`} (${--left} left)`);
        done();
      });
    });
  // One start every 10 s, and only with memory for it: a run grows to 0.6 to 2 GB.
  let gate: Promise<DayOptions | undefined> = Promise.resolve(undefined);
  const take = () =>
    (gate = gate.then(async () => {
      do await new Promise((r) => setTimeout(r, 10000));
      while (queue.length && freemem() < 3 * 2 ** 30);
      return queue.shift();
    }));
  await Promise.all(
    Array.from({ length: Math.min(jobs, queue.length) }, async () => {
      for (let o = await take(); o; o = await take()) await runChild(o);
    }),
  );
  const place = (r: StoredRun) => (order.indexOf(r.city) + order.length + 1) % (order.length + 1);
  const all = readdirSync(out)
    .filter((name) => name.endsWith('.json'))
    .map((name) => read(join(out, name)))
    .sort(
      (a, b) =>
        a.fromH - b.fromH ||
        b.toH - a.toH ||
        place(a) - place(b) ||
        a.scale - b.scale ||
        Number(b.choice) - Number(a.choice) ||
        a.seed - b.seed ||
        service(a).length - service(b).length,
    );
  writeFileSync(
    join(out, 'table.md'),
    `Code ${code}, Node ${process.version}.\n\n${dayReport(all)}`,
  );
  console.info(`${join(out, 'table.md')}: ${all.length} runs`);
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/day-run.ts')) await main();
