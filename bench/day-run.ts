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
import { compile } from '../src/network';
import type { City, TripRequest } from '../src/schema';
import { createEngine } from '../src/sim/engine';
import { openBundled, realPlaceBuilds } from './bundled-cities';
import { probeMorning } from './import-probe';

// TASK-441: full-day and higher-demand runs of the bundled cities, each in its own process. The run
// is `probeMorning`'s (the generated population, the archive's own signals). Usage:
//   npm run day-run -- <out dir> [--city all | id,id] [--scale 0.15,1] [--seed 1-3] [--from 7]
//     [--to 24] [--choice on|off] [--jobs 4] [--limit <minutes>] [--resume]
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
 * simulated hours (`finished` false). */
export function runDay(city: City, options: DayOptions, limitS = Infinity) {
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
  let peakDriving = 0;
  let wall = started;
  let cpu = process.cpuUsage();
  let tick = 0;
  function closeHour() {
    timing.hourWallS.push((performance.now() - wall) / 1000);
    const { user, system } = process.cpuUsage(cpu);
    timing.hourCpuS.push((user + system) / 1e6);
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
      observe() {
        // The clock starts after the first step, so the hours hold no generation or loading.
        if (++tick === 1) {
          wall = performance.now();
          cpu = process.cpuUsage();
        }
        if (tick % 100 === 0 && performance.now() - started > limitS * 1000) throw new TimeLimit();
        if (tick % 600 === 0) peakDriving = Math.max(peakDriving, engine.metrics().trips.driving);
        if (tick % 36000 === 0) closeHour();
      },
    });
  } catch (error) {
    if (!(error instanceof TimeLimit)) throw error;
    return { ...base, finished: false as const };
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
  return {
    ...base,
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
    stalledHeads: morning.stalledHeads,
    /** No released trip is unfinished unless it was due in the last 15 minutes, none was given up as
     * gridlocked, and no head has stood for 300 s at the end. */
    drains: lateUnfinished === 0 && gridlocked === 0 && morning.stalledHeads === 0,
    peakDriving,
    stateHash: engine.stateHash(),
  };
}

const runName = (o: DayOptions) =>
  `${o.city}-x${o.scale}-h${o.fromH}-${o.toH}-choice-${o.choice ? 'on' : 'off'}-s${o.seed}`;
const hour = (h: number) => `${String(h).padStart(2, '0')}:00`;
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

/** The Markdown table of some runs, in the order given. */
export function dayTable(runs: StoredRun[]): string {
  const columns = [
    ...['City', 'Demand', 'Hours', 'Choice', 'Seed', 'Requested', 'Held', 'Completed', 'Failed'],
    ...['Unfinished', 'Respawns', 'Gridlocked', 'Mean delay (s)', 'Worst delay (s)', 'Drains'],
    ...['Peak driving', 'Step wall / CPU (s per simulated hour)', 'State hash'],
  ];
  const row = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`;
  const rows = [row(columns), row(columns.map(() => '---'))];
  for (const r of runs) {
    const id = [r.city, r.scale, `${hour(r.fromH)}-${hour(r.toH)}`, r.choice ? 'on' : 'off'];
    const last = r.hours.at(-1);
    const { hourWallS, hourCpuS } = r.timing;
    const step = last ? `${mean(hourWallS).toFixed(1)} / ${mean(hourCpuS).toFixed(1)}` : '-';
    if (!r.finished) {
      const open = last ? `${last.driving + last.queued} open` : '-';
      const failed = last ? `${last.failed} (${last.gridlocked} gridlocked)` : '-';
      rows.push(
        row([
          ...[...id, r.seed, '-', '-', last?.completed ?? '-', failed, open, last?.respawns ?? '-'],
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
        ...[...id, r.seed, r.requested, r.held, r.completed],
        `${r.failed}${why.length ? ` (${why.join(', ')})` : ''}`,
        ...[r.unfinished, r.respawns, r.gridlocked, r.meanDelayS.toFixed(1)],
        ...[r.worstDelayS.toFixed(0), r.drains ? 'yes' : 'no', r.peakDriving, step, r.stateHash],
      ]),
    );
  }
  return rows.join('\n') + '\n';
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
  const order = Object.keys(realPlaceBuilds);
  const cities = values.city === 'all' ? order : values.city.split(',');
  const limitMin = values.limit === undefined ? null : Number(values.limit);
  if (limitMin !== null && !(limitMin > 0)) throw new Error('--limit is in minutes');
  const runs: DayOptions[] = values.scale.split(',').flatMap((scale) =>
    cities.flatMap((city) =>
      seedList(values.seed).map((seed) => ({
        city,
        scale: Number(scale),
        seed,
        fromH,
        toH,
        choice: values.choice === 'on',
      })),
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
        a.seed - b.seed,
    );
  writeFileSync(
    join(out, 'table.md'),
    `Code ${code}, Node ${process.version}.\n\n${dayTable(all)}`,
  );
  console.info(`${join(out, 'table.md')}: ${all.length} runs`);
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/day-run.ts')) await main();
