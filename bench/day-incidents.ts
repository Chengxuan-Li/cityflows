import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { createEditor } from '../src/editor';
import type { CompiledCity } from '../src/network';
import type { Disruption } from '../src/schema';
import type { createEngine } from '../src/sim/engine';
import { TRANSIT_RIDER_ID } from '../src/sim/transit';
import { openBundled, realPlaceBuilds } from './bundled-cities';
import { codeVersion, runDay, seedList, type DayOptions, type StoredRun } from './day-run';
import { openSums } from './day-transit';

// TASK-458 phase 4: incidents on the bus lines of a morning, made as live edits (TASK-456's
// `setDisruption`, `engine.patch`) at `--at`, each against a control run with the same edit at the
// same time whose window lies after the run's end, so that only the incident differs. Cases:
//   cancel: the line with the most boardings before `--at` has every run of the next hour cancelled;
//   close: the stop with the most boardings before `--at` is closed for the hour.
// Usage:
//   node --experimental-strip-types --import ./bench/register.ts bench/day-incidents.ts <out>
//     [--city id,id] [--seed 1] [--from 7] [--to 11] [--at 8] [--jobs 3] [--resume]
//     [--mornings <day-run dir>]
// Writes one JSON file a run and `incidents.md`. With `--mornings`, the control's hours against the
// morning run of the same seed without an edit.

type Engine = ReturnType<typeof createEngine>;
const cases = ['control', 'cancel', 'close'] as const;
/** `none`: no edit at all, to see what the control's edit does by itself. */
type Case = (typeof cases)[number] | 'none';
const incidentS = 3600;
/** A call is disturbed when it leaves this much earlier or later than in the control, or is served
 * in one run only. */
const disturbedS = 60;

interface Rider {
  firstS: number;
  lastS: number;
  waitS: number;
}
// Incident runs have no wall limit, so they finish.
type IncidentRun = Extract<StoredRun, { finished: true }> & {
  case: Case;
  atS: number;
  disruption: Disruption | null;
  /** What the incident hit: the line or stop, and where the choice came from. */
  target: null | { id: string; name: string; boardedBefore: number; callsInHour: number };
  patch: unknown;
  runs: {
    run: string;
    line: string;
    state: string;
    reason: string | null;
    /** Planned departure, departed (null not), skipped reason, boarded. */
    calls: [number, number | null, string | null, number][];
  }[];
  riders: Record<string, Rider>;
};

/** The busiest line or stop by boardings of the runs so far, then by calls planned in the hour from
 * `atS`. */
function choose(engine: Engine, compiled: CompiledCity, kind: 'line' | 'stop', atS: number) {
  const transit = compiled.transit!;
  const counts = new Map<number, { boarded: number; calls: number }>();
  for (const run of engine.busRuns())
    for (const call of run.calls) {
      const key = kind === 'line' ? run.line : call.stop;
      const c = counts.get(key) ?? { boarded: 0, calls: 0 };
      c.boarded += call.boarded;
      if (call.plannedDepartS >= atS && call.plannedDepartS < atS + incidentS) c.calls++;
      counts.set(key, c);
    }
  const [idx, c] = [...counts].sort(
    ([a, n], [b, m]) => m.boarded - n.boarded || m.calls - n.calls || a - b,
  )[0]!;
  const element = kind === 'line' ? transit.lines[idx]! : transit.stops[idx]!;
  return { id: element.id, name: element.name, boardedBefore: c.boarded, callsInHour: c.calls };
}

function work(
  options: DayOptions,
  kind: Case,
  atS: number,
  city: Awaited<ReturnType<typeof openBundled>>['city'],
) {
  let edited = false;
  let tick = 0;
  let disruption: Disruption | null = null;
  let target: IncidentRun['target'] | null = null;
  let patch: unknown = null;
  const riders: Record<string, Rider> = {};
  let lines: string[] = [];
  let last: Engine | null = null;
  const run = runDay(city, options, Infinity, (engine, compiled) => {
    last = engine;
    if (!tick++) lines = compiled.transit!.lines.map((l) => l.id);
    if (kind !== 'none' && !edited && engine.timeS >= atS - 1e-6) {
      edited = true;
      const busiest = choose(engine, compiled, kind === 'close' ? 'stop' : 'line', atS);
      const window = { fromS: atS, toS: atS + incidentS };
      target = busiest;
      if (kind === 'close')
        disruption = { kind: 'closeStop', stop: busiest.id as never, ...window };
      else {
        // The control's window starts after the run's end: the same edit, acting on nothing.
        const end = options.toH * 3600;
        disruption = {
          kind: 'cancelTrips',
          line: busiest.id as never,
          ...(kind === 'cancel' ? window : { fromS: end + 3600, toS: end + 3600 + incidentS }),
        };
      }
      const editor = createEditor(city, { ok: true, compiled, diagnostics: [] });
      const result = editor.apply({ kind: 'setDisruption', disruption });
      if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join('; '));
      patch = engine.patch(editor.compiled);
    }
    if (tick % 50 !== 0) return;
    // The riders on platforms every 5 s: when each was first and last there, and the longest wait.
    const { walkers, timeS } = engine.snapshot();
    for (const id of walkers?.id ?? []) {
      if (id < TRANSIT_RIDER_ID) continue;
      const w = engine.inspectWalker(id);
      if (!w) continue;
      const key = `${w.personId}/${w.tripId}`;
      const r = (riders[key] ??= { firstS: timeS, lastS: timeS, waitS: 0 });
      r.lastS = timeS;
      r.waitS = Math.max(r.waitS, w.currentWaitS);
    }
  });
  const engine = last! as Engine;
  return {
    ...run,
    case: kind,
    atS,
    disruption: disruption as Disruption | null,
    target: target as IncidentRun['target'] | null,
    patch,
    runs: engine.busRuns().map((r) => ({
      run: r.run,
      line: lines[r.line]!,
      state: r.state,
      reason: r.reason,
      calls: r.calls.map((c): [number, number | null, string | null, number] => [
        c.plannedDepartS,
        c.departedS,
        c.skipped,
        c.boarded,
      ]),
    })),
    riders,
  };
}

// --- the comparison ---
const planned = ['cancelled', 'before_start', 'no_vehicle', 'blocked', 'replanned'];
function rule2(r: StoredRun): string[] {
  const b = r.transit?.buses;
  const wrong: string[] = [];
  if (b) {
    for (const [why, n] of Object.entries(b.cancelled))
      if (!planned.includes(why)) wrong.push(`${n} ${why}`);
    for (const s of b.stands)
      if (s.s > 1800) wrong.push(`${s.block} stood ${s.s.toFixed(0)} s at ${s.at}`);
    for (const p of b.pastEnd) wrong.push(`${p.block} ${p.beyondM.toFixed(0)} m past ${p.at}`);
    if (b.waitsToLeave.maxS > 1800)
      wrong.push(`waited ${b.waitsToLeave.maxS.toFixed(0)} s to leave`);
  }
  for (const s of r.transit?.trains?.stands ?? [])
    if (s.s > 1800) wrong.push(`train ${s.id} stood ${s.s.toFixed(0)} s`);
  wrong.push(...openSums({ buses: b ?? null, trains: r.transit?.trains ?? null }));
  return wrong;
}
function rule3(r: StoredRun): string[] {
  const riders = r.transit?.riders;
  if (!riders) return [];
  const wrong = openSums({ riders });
  const worstS = Math.max(riders.longestOpenWaitS, riders.waits.maxS);
  if (worstS > 1800.2) wrong.push(`a wait of ${worstS.toFixed(0)} s`);
  return wrong;
}

const clock = (timeS: number) =>
  `${String(Math.floor(timeS / 3600)).padStart(2, '0')}:${String(Math.floor(timeS / 60) % 60).padStart(2, '0')}`;

/** The incident against its control: calls disturbed, when service is back, riders affected. */
function compare(run: IncidentRun, control: IncidentRun) {
  const endS = run.atS + incidentS;
  const toS = run.toH * 3600;
  const base = new Map(control.runs.map((r) => [r.run, r]));
  let disturbed = 0;
  let disturbedOther = 0;
  let lastS = -Infinity;
  const hitLine = run.disruption?.kind === 'cancelTrips' ? run.disruption.line : null;
  for (const r of run.runs) {
    const c = base.get(r.run);
    if (!c) throw new Error(`${r.run} is not in the control`);
    r.calls.forEach(([plannedS, departedS], i) => {
      if (plannedS < run.atS || plannedS >= toS) return;
      const other = c.calls[i]![1];
      const off =
        (departedS === null) !== (other === null) ||
        (departedS !== null && other !== null && Math.abs(departedS - other) > disturbedS);
      if (!off) return;
      disturbed++;
      if (hitLine && r.line !== hitLine) disturbedOther++;
      lastS = Math.max(lastS, plannedS);
    });
  }
  // Back when no call planned after the incident's end is disturbed; not if one is in the last 15 min.
  const recovered =
    lastS < endS
      ? 'at once'
      : lastS >= toS - 900
        ? `not by ${clock(toS)}`
        : `${((lastS - endS) / 60).toFixed(0)} min`;
  let affected = 0;
  for (const key of new Set([...Object.keys(run.riders), ...Object.keys(control.riders)])) {
    const [a, b] = [run.riders[key], control.riders[key]];
    if (!a || !b) affected++;
    else if (Math.abs(a.waitS - b.waitS) >= disturbedS || Math.abs(a.lastS - b.lastS) >= disturbedS)
      affected++;
  }
  // Of the runs due before the end: the control's edit cancels runs after it.
  const due = (x: IncidentRun) => x.runs.filter((r) => r.calls[0]![0] < toS);
  const cancelled = (x: IncidentRun) => due(x).filter((r) => r.state === 'cancelled').length;
  const skipped = (x: IncidentRun) =>
    due(x).reduce((n, r) => n + r.calls.filter(([, , why]) => why !== null).length, 0);
  const riders = (x: IncidentRun) => x.transit!.riders!;
  return {
    cancelled: cancelled(run) - cancelled(control),
    skipped: skipped(run) - skipped(control),
    disturbed,
    disturbedOther,
    recovered,
    affected,
    gaveUp: riders(run).gaveUp - riders(control).gaveUp,
    setDown: riders(run).setDown - riders(control).setDown,
    boarded: riders(run).bus.boarded - riders(control).bus.boarded,
    delayS: run.meanDelayS - control.meanDelayS,
    respawns: run.respawns - control.respawns,
  };
}

function report(all: IncidentRun[], mornings: string | undefined): string {
  const order = Object.keys(realPlaceBuilds);
  const kinds: Case[] = ['none', ...cases];
  const row = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`;
  const signed = (n: number, digits = 0) => `${n > 0 ? '+' : ''}${n.toFixed(digits)}`;
  const head = [
    ...['City', 'Seed', 'Incident', 'Id', 'Boarded there before', 'Calls planned in the hour'],
    ...['Runs cancelled', 'Calls skipped', 'Calls disturbed (other lines)', 'Service back after'],
    ...['Riders affected', 'Gave up', 'Set down', 'Bus boardings', 'Car delay (s)', 'Respawns'],
    ...['Rule 2', 'Rule 3'],
  ];
  const lines = [row(head), row(head.map(() => '---'))];
  const sorted = [...all].sort(
    (a, b) =>
      order.indexOf(a.city) - order.indexOf(b.city) ||
      a.seed - b.seed ||
      kinds.indexOf(a.case) - kinds.indexOf(b.case),
  );
  const verdict = (wrong: string[]) => (wrong.length ? `**fail**: ${wrong.join('; ')}` : 'pass');
  const notes: string[] = [];
  const hours = (a: StoredRun, b: StoredRun) =>
    a.hours
      .map((h, i) =>
        b.hours[i]?.stateHash === h.stateHash ? clock(h.timeS) : `${clock(h.timeS)} differs`,
      )
      .join(', ');
  for (const r of sorted) {
    const control = all.find((c) => c.city === r.city && c.seed === r.seed && c.case === 'control');
    const rules = [verdict(rule2(r)), verdict(rule3(r))];
    if (r.case === 'control' || r.case === 'none') {
      const what =
        r.case === 'none'
          ? 'no edit'
          : `control (the edit at ${clock(r.atS)}, acting after the end)`;
      lines.push(
        row([r.city, r.seed, what, ...Array<string>(head.length - 5).fill('-'), ...rules]),
      );
      if (r.case === 'none' && control)
        notes.push(
          `- ${r.city} seed ${r.seed}, no edit against the control, state hash: ${hours(r, control)}`,
        );
      continue;
    }
    if (!control) continue;
    const d = compare(r, control);
    const t = r.target!;
    const span = `${clock(r.atS)}-${clock(r.atS + incidentS)}`;
    const what =
      r.case === 'cancel' ? `line ${t.name} cancelled ${span}` : `stop ${t.name} closed ${span}`;
    lines.push(
      row([
        ...[r.city, r.seed, what, t.id, t.boardedBefore, t.callsInHour, signed(d.cancelled)],
        ...[
          signed(d.skipped),
          `${d.disturbed}${r.case === 'cancel' ? ` (${d.disturbedOther})` : ''}`,
        ],
        ...[d.recovered, d.affected, signed(d.gaveUp), signed(d.setDown), signed(d.boarded)],
        ...[signed(d.delayS, 1), signed(d.respawns), ...rules],
      ]),
    );
  }
  for (const c of mornings ? sorted.filter((r) => r.case === 'control') : []) {
    const name = `${c.city}-x${c.scale}-h7-10-choice-on-s${c.seed}-buses.json`;
    if (!existsSync(join(mornings!, name))) continue;
    const plain = JSON.parse(readFileSync(join(mornings!, name), 'utf8')) as StoredRun;
    notes.push(
      `- ${c.city} seed ${c.seed}, the morning run against the control, state hash: ${hours(plain, c)}`,
    );
  }
  return [...lines, '', ...notes, ''].join('\n');
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      city: {
        type: 'string',
        default:
          'freiburg,munich,philadelphia,luebeck,york,london-city-airport,heathrow,zurich-airport,boston-logan',
      },
      seed: { type: 'string', default: '1' },
      from: { type: 'string', default: '7' },
      to: { type: 'string', default: '11' },
      at: { type: 'string', default: '8' },
      case: { type: 'string', default: cases.join(',') },
      jobs: { type: 'string', default: '3' },
      resume: { type: 'boolean', default: false },
      mornings: { type: 'string' },
      worker: { type: 'boolean', default: false },
    },
  });
  const out = positionals[0];
  if (!out) throw new Error('Usage: day-incidents <out dir> [options], see bench/day-incidents.ts');
  const [fromH, toH, atH, jobs] = [values.from, values.to, values.at, values.jobs].map(Number) as [
    number,
    number,
    number,
    number,
  ];
  const atS = atH * 3600;
  if (!(fromH < atH && atS + incidentS < toH * 3600))
    throw new Error('--at is after --from and an hour before --to');
  const todo = values.city.split(',').flatMap((city) =>
    seedList(values.seed).flatMap((seed) =>
      (values.case.split(',') as Case[]).map((kind) => ({
        kind,
        options: {
          city,
          scale: 0.15,
          seed,
          fromH,
          toH,
          choice: true,
          buses: true,
        } satisfies DayOptions,
      })),
    ),
  );
  const code = codeVersion();
  const fileOf = ({ kind, options: o }: (typeof todo)[number]) =>
    join(out, `${o.city}-s${o.seed}-${kind}.json`);
  if (values.worker) {
    const one = todo[0]!;
    const { city } = await openBundled(one.options.city);
    const run = { ...work(one.options, one.kind, atS, city), code, limitMin: null };
    writeFileSync(`${fileOf(one)}.tmp`, JSON.stringify(run) + '\n');
    renameSync(`${fileOf(one)}.tmp`, fileOf(one));
    return;
  }
  mkdirSync(out, { recursive: true });
  const queue = todo.filter((one) => !values.resume || !existsSync(fileOf(one)));
  console.info(`${queue.length} of ${todo.length} runs, ${jobs} at once, ${code}`);
  let left = queue.length;
  const runChild = ({ kind, options: o }: (typeof todo)[number]) =>
    new Promise<void>((done) => {
      const child = spawn(
        process.execPath,
        [
          ...['--max-old-space-size=3000', ...process.execArgv, process.argv[1]!, out],
          ...[
            '--city',
            o.city,
            '--seed',
            String(o.seed),
            '--from',
            String(fromH),
            '--to',
            String(toH),
          ],
          ...['--at', String(atH), '--case', kind, '--worker'],
        ],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let err = '';
      child.stderr.on('data', (chunk) => (err = (err + chunk).slice(-2000)));
      child.on('close', (status) => {
        if (status !== 0) process.exitCode = 1;
        console.info(
          `${o.city} s${o.seed} ${kind}: ${status === 0 ? 'done' : `failed, ${err}`} (${--left} left)`,
        );
        done();
      });
    });
  await Promise.all(
    Array.from({ length: Math.min(jobs, queue.length) }, async () => {
      for (let one = queue.shift(); one; one = queue.shift()) await runChild(one);
    }),
  );
  const all = readdirSync(out)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(join(out, name), 'utf8')) as IncidentRun);
  writeFileSync(
    join(out, 'incidents.md'),
    `Code ${code}, Node ${process.version}.\n\n${report(all, values.mornings)}`,
  );
  console.info(`${join(out, 'incidents.md')}: ${all.length} runs`);
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/day-incidents.ts')) await main();
