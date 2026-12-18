import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';

// Traffic cells, phase 3: how soon the cells a focus change turns micro settle
// (docs/decisions/2026-12-17-traffic-cells.md, section 14). Reads `bench/cells-refocus.ts --measure`
// files: references with the target focus all along (one a seed), candidates whose focus moved to
// it at --change (hours). The cells judged are the target's micro cells that were not micro in the
// focus before (--before O or S; the files' `watched`). Each simulated minute after the change,
// per cell: passes on its roads, its cars (all tiers), cars on its lanes, queued cars (slower than
// 0.5 m/s within 50 m of their lane's end) and their mean speed; and their totals over the cells
// (the speed weighted by the cars on lanes). A minute passes as section 5's rule has a run pass,
// minute by minute: its share of the cells' measures inside the references' band (min to max,
// widened each way by 10 % of the range) is at least the lowest share any reference seed has
// against the other seeds' band that minute, and each total lies in the band or within its
// tolerance (the farthest any reference seed lies outside the others' band over the window). The
// settling time is the first minute from which every minute to --until passes. --before none
// judges every micro cell of the target (an opening after a warm-up, `cells-refocus.ts --warm`).
// Usage:
//   node --experimental-strip-types bench/cells-settle.ts --reference a.json,b.json,c.json \
//     --candidate x.json,y.json,z.json --target S --before O --change 7.5 --until 7.8333 [--out f]

interface Minute {
  atH: number;
  passes: number[];
  cars: number[];
  queued: number[];
  speed: (number | null)[];
  onLanes: number[];
}
interface Run {
  seed: number;
  watched: Record<string, number[]>;
  watch: number[];
  minutes: Minute[];
}

const BAND_MARGIN = 0.1;
const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const files = (name: string) => (option(name) ?? '').split(',').filter(Boolean);
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as Run;
const references = files('reference').map(read);
const candidates = files('candidate').map(read);
const target = option('target') ?? 'S';
const before = option('before') ?? 'O';
const changeH = Number(option('change'));
const untilH = Number(option('until'));
const fromMinute = Number(option('from-minute') ?? -3);
const log = (line: string) => console.info(line);

const watched = references[0]!.watched;
// --before none: every micro cell of the target (an opening after a warm-up with none micro).
const cells = watched[target]!.filter((c) => before === 'none' || !watched[before]!.includes(c));
const changeMinute = Math.round(changeH * 60);
const lastMinute = Math.round(untilH * 60);

/** A run's measures in minute `k` after the change (k = 1: the first whole minute after it). */
function measures(run: Run, k: number) {
  const minute = run.minutes.find((m) => Math.round(m.atH * 60) === changeMinute + k);
  if (!minute) throw new Error(`seed ${run.seed}: no minute ${changeMinute + k}`);
  const out = new Map<string, number>();
  let passes = 0,
    cars = 0,
    onLanes = 0,
    queued = 0,
    speedSum = 0;
  for (const c of cells) {
    const i = run.watch.indexOf(c);
    out.set(`${c} passes`, minute.passes[i]!);
    out.set(`${c} cars`, minute.cars[i]!);
    out.set(`${c} on lanes`, minute.onLanes[i]!);
    out.set(`${c} queued`, minute.queued[i]!);
    if (minute.speed[i] !== null) out.set(`${c} speed`, minute.speed[i]!);
    passes += minute.passes[i]!;
    cars += minute.cars[i]!;
    onLanes += minute.onLanes[i]!;
    queued += minute.queued[i]!;
    speedSum += (minute.speed[i] ?? 0) * minute.onLanes[i]!;
  }
  out.set('total passes', passes);
  out.set('total cars', cars);
  out.set('total on lanes', onLanes);
  out.set('total queued', queued);
  out.set('total speed', onLanes ? speedSum / onLanes : 0);
  return out;
}

function bandOf(runs: Map<string, number>[]) {
  const band = new Map<string, [number, number]>();
  for (const name of runs[0]!.keys()) {
    const values = runs.map((m) => m.get(name)).filter((v): v is number => v !== undefined);
    if (values.length < runs.length) continue;
    const low = Math.min(...values);
    const high = Math.max(...values);
    const margin = BAND_MARGIN * (high - low);
    band.set(name, [low - margin, high + margin]);
  }
  return band;
}

function score(m: Map<string, number>, band: Map<string, [number, number]>) {
  let passed = 0,
    count = 0;
  const outside = new Map<string, number>();
  for (const [name, [low, high]] of band) {
    const value = m.get(name);
    if (name.startsWith('total')) {
      outside.set(name, value === undefined ? Infinity : Math.max(0, low - value, value - high));
      continue;
    }
    count++;
    if (value !== undefined && value >= low && value <= high) passed++;
  }
  return { share: passed / Math.max(1, count), outside };
}

const minutes: number[] = [];
for (let k = fromMinute; changeMinute + k <= lastMinute; k++) if (k !== 0) minutes.push(k);
const perMinute = minutes.map((k) => {
  const refs = references.map((run) => measures(run, k));
  const loo = refs.map((m, i) => score(m, bandOf(refs.filter((_, j) => j !== i))));
  return { k, refs, band: bandOf(refs), loo, floor: Math.min(...loo.map((s) => s.share)) };
});
// Tolerances from the minutes after the change only (before it the references are the same runs).
const tolerance = new Map<string, number>();
for (const { k, loo } of perMinute)
  if (k > 0)
    for (const s of loo)
      for (const [name, d] of s.outside) tolerance.set(name, Math.max(tolerance.get(name) ?? 0, d));

const results = candidates.map((run) => {
  const rows = perMinute.map(({ k, band, floor }) => {
    const m = measures(run, k);
    const s = score(m, band);
    const totalsOut = [...s.outside]
      .filter(([name, d]) => d > (tolerance.get(name) ?? 0) + 1e-9)
      .map(([name]) => name.slice(6));
    return {
      k,
      share: +s.share.toFixed(3),
      floor: +floor.toFixed(3),
      totalsOut,
      pass: s.share >= floor && !totalsOut.length,
      onLanes: +m.get('total on lanes')!.toFixed(1),
      queued: +m.get('total queued')!.toFixed(1),
      speed: +m.get('total speed')!.toFixed(2),
      passes: m.get('total passes')!,
    };
  });
  const after = rows.filter((r) => r.k > 0);
  let settled: number | null = null;
  for (let i = after.length - 1; i >= 0 && after[i]!.pass; i--) settled = after[i]!.k;
  return {
    seed: run.seed,
    settledMin: settled,
    passingAfter5: after.filter((r) => r.k > 5).filter((r) => r.pass).length,
    minutesAfter5: after.filter((r) => r.k > 5).length,
    rows,
  };
});

log(
  `${target} after ${before} at ${changeH} h, to ${untilH} h: ${cells.length} cells newly micro (${watched[target]!.length} micro in ${target}); references seeds ${references.map((r) => r.seed).join(', ')}`,
);
for (const { k, refs, floor } of perMinute)
  log(
    `  minute ${String(k).padStart(3)}: reference floor ${(floor * 100).toFixed(1)} %, on lanes ${refs.map((m) => m.get('total on lanes')!.toFixed(0)).join('/')}, queued ${refs.map((m) => m.get('total queued')!.toFixed(1)).join('/')}, speed ${refs.map((m) => m.get('total speed')!.toFixed(2)).join('/')}`,
  );
for (const r of results) {
  log(
    `seed ${r.seed}: settled ${r.settledMin === null ? 'never' : `after ${r.settledMin} min`}; minutes passing after the fifth ${r.passingAfter5} of ${r.minutesAfter5}`,
  );
  for (const row of r.rows)
    log(
      `  minute ${String(row.k).padStart(3)}: ${row.pass ? 'pass' : 'FAIL'} share ${(row.share * 100).toFixed(1)} % (floor ${(row.floor * 100).toFixed(1)}), on lanes ${row.onLanes}, queued ${row.queued}, speed ${row.speed}, passes ${row.passes}${row.totalsOut.length ? `, totals out: ${row.totalsOut.join(', ')}` : ''}`,
    );
}
const out = option('out');
if (out)
  writeFileSync(
    out,
    JSON.stringify({ target, before, changeH, untilH, cells, tolerance: [...tolerance], results }),
  );
