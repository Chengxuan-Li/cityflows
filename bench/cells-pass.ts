import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';

// Traffic cells: the pass rule (docs/decisions/2026-12-17-traffic-cells.md, section 5). Reference
// runs (the full micro engine, one file a seed) and candidate runs, each a
// `bench/sim-speed.ts --accuracy` file of the same place. Over the window --from to --until (hours;
// default the files' whole run), per measure:
// - completions in each quarter hour;
// - travel time mean, p50 and p90 of the trips that arrived in the window, by free-flow band;
// - the 5-minute flows of the busy roads (the references' mean over the window at least --busy
//   vehicles an hour);
// - totals: completions in the window, the travel time mean of all those trips, and vehicle-hours
//   (every trip's time on the road inside the window).
// A measure passes when the candidate's value lies inside the references' spread across seeds (min
// to max, widened each way by 10 % of the range). A run passes when at least 90 % of its measures
// pass and no total fails. Each candidate is judged on its own.
// Usage:
//   node --experimental-strip-types bench/cells-pass.ts --reference a.json,b.json,c.json \
//     --candidate x.json,y.json [--from 7] [--until 8] [--busy 50] [--out report.json]

interface Accuracy {
  key: { commit: string; dirty: boolean; demand: string; trips: number };
  startH: number;
  untilH: number;
  passedBy5Min: Record<string, number[]>;
  trips: [departure: number | null, arrival: number | null, freeFlowS: number | null][];
}

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const files = (name: string) => (option(name) ?? '').split(',').filter(Boolean);
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as Accuracy;
const references = files('reference').map(read);
const candidates = files('candidate');
if (references.length < 2 || !candidates.length)
  throw new Error('Usage: cells-pass.ts --reference <2+ files> --candidate <files>');
const fromH = Number(option('from') ?? Math.max(...references.map((r) => r.startH)));
const untilH = Number(option('until') ?? Math.min(...references.map((r) => r.untilH)));
const busyPerH = Number(option('busy') ?? 50);
const BAND_MARGIN = 0.1;
const SHARE = 0.9;
const fromS = fromH * 3600;
const untilS = untilH * 3600;
const log = (line: string) => console.info(line);

const quantile = (values: number[], q: number) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]! : NaN;
};
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
const bands = [
  ['under 5 min', 0, 300],
  ['5 to 10 min', 300, 600],
  ['10 to 20 min', 600, 1200],
  ['over 20 min', 1200, Infinity],
] as const;

/** The 5-minute bins inside the window, as [start key, end key] of `passedBy5Min`. */
function binsOf(run: Accuracy): [string | null, string][] {
  const keys = Object.keys(run.passedBy5Min).sort((a, b) => +a - +b);
  const out: [string | null, string][] = [];
  keys.forEach((key, i) => {
    const endH = +key;
    const startH = i ? +keys[i - 1]! : run.startH;
    if (startH + 1e-6 >= fromH && endH <= untilH + 1e-6) out.push([i ? keys[i - 1]! : null, key]);
  });
  return out;
}

/** Each measure of a run by name; `totals` names the totals. */
function measures(run: Accuracy, busy: number[]): Map<string, number> {
  const m = new Map<string, number>();
  for (let h = fromH; h + 0.25 <= untilH + 1e-9; h += 0.25)
    m.set(
      `completions ${h.toFixed(2)}-${(h + 0.25).toFixed(2)} h`,
      run.trips.filter(([, a]) => a !== null && a >= h * 3600 && a < (h + 0.25) * 3600).length,
    );
  const arrived = run.trips.filter(
    ([d, a, f]) => d !== null && a !== null && f !== null && a >= fromS && a < untilS,
  ) as [number, number, number][];
  const travel = (list: [number, number, number][]) => list.map(([d, a]) => a - d);
  m.set('total: completions', arrived.length);
  m.set('total: travel time mean', mean(travel(arrived)));
  let vehicleS = 0;
  for (const [d, a] of run.trips)
    if (d !== null) vehicleS += Math.max(0, Math.min(a ?? untilS, untilS) - Math.max(d, fromS));
  m.set('total: vehicle-hours', vehicleS / 3600);
  for (const [label, low, high] of bands) {
    const times = travel(arrived.filter(([, , f]) => f >= low && f < high));
    m.set(`travel time ${label} mean`, mean(times));
    m.set(`travel time ${label} p50`, quantile(times, 0.5));
    m.set(`travel time ${label} p90`, quantile(times, 0.9));
  }
  for (const [start, end] of binsOf(run)) {
    const after = run.passedBy5Min[end]!;
    const before = start === null ? null : run.passedBy5Min[start]!;
    for (const road of busy) m.set(`flow r${road} ${end} h`, after[road]! - (before?.[road] ?? 0));
  }
  return m;
}

// Busy roads: the references' mean flow over the window.
const busy: number[] = [];
{
  const first = references[0]!;
  const bins = binsOf(first);
  if (!bins.length) throw new Error(`no 5-minute bins between ${fromH} and ${untilH} h`);
  const [start] = bins[0]!;
  const [, end] = bins.at(-1)!;
  const hours = +end - (start === null ? first.startH : +start) || 1;
  const roads = first.passedBy5Min[end]!.length;
  for (let road = 0; road < roads; road++) {
    const flows = references.map(
      (r) =>
        (r.passedBy5Min[end]![road]! - (start === null ? 0 : r.passedBy5Min[start]![road]!)) /
        hours,
    );
    if (mean(flows) >= busyPerH) busy.push(road);
  }
}
const demand = new Set(references.map((r) => r.key.trips));
log(
  `references ${references.map((r) => r.key.commit + (r.key.dirty ? '+' : '')).join(', ')} (${[...demand].join('/')} trips); window ${fromH} to ${untilH} h; ${busy.length} busy roads (${busyPerH}+ veh/h)`,
);
const referenceMeasures = references.map((r) => measures(r, busy));
const bandOf = new Map<string, [number, number]>();
for (const name of referenceMeasures[0]!.keys()) {
  const values = referenceMeasures.map((m) => m.get(name)!);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const margin = BAND_MARGIN * (high - low);
  bandOf.set(name, [low - margin, high + margin]);
}
const groupOf = (name: string) =>
  name.startsWith('total')
    ? 'totals'
    : name.startsWith('flow')
      ? 'flows'
      : name.split(' ').slice(0, 2).join(' ');

const report: Record<string, unknown>[] = [];
let allPass = true;
for (const file of candidates) {
  const run = read(file);
  const m = measures(run, busy);
  const groups = new Map<string, { measures: number; passed: number }>();
  const failedTotals: string[] = [];
  const failed: string[] = [];
  let passed = 0;
  for (const [name, [low, high]] of bandOf) {
    const value = m.get(name);
    // A measure no reference has a value for (an empty band) is left out.
    if (Number.isNaN(low) || Number.isNaN(high)) continue;
    const ok = value !== undefined && value >= low && value <= high;
    const group = groupOf(name);
    const entry = groups.get(group) ?? { measures: 0, passed: 0 };
    entry.measures++;
    if (ok) {
      entry.passed++;
      passed++;
    } else {
      failed.push(`${name}: ${value?.toFixed(2)} outside ${low.toFixed(2)} to ${high.toFixed(2)}`);
      if (group === 'totals') failedTotals.push(name);
    }
    groups.set(group, entry);
  }
  const count = [...groups.values()].reduce((n, g) => n + g.measures, 0);
  const share = passed / Math.max(1, count);
  const pass = share >= SHARE && !failedTotals.length;
  allPass &&= pass;
  log('');
  log(
    `${file}: ${run.key.commit}${run.key.dirty ? '+' : ''}, ${passed} of ${count} measures (${(share * 100).toFixed(1)} %), totals ${failedTotals.length ? 'FAIL ' + failedTotals.join(', ') : 'pass'}: ${pass ? 'PASS' : 'FAIL'}`,
  );
  log('| group | measures | passed |');
  log('|---|---|---|');
  for (const [group, g] of groups)
    log(
      `| ${group} | ${g.measures} | ${g.passed} (${((g.passed / g.measures) * 100).toFixed(0)} %) |`,
    );
  for (const name of [...bandOf.keys()].filter((n) => !n.startsWith('flow'))) {
    const [low, high] = bandOf.get(name)!;
    log(`  ${name}: ${m.get(name)?.toFixed(2)} [${low.toFixed(2)}, ${high.toFixed(2)}]`);
  }
  report.push({
    file,
    passed,
    count,
    share,
    failedTotals,
    pass,
    groups: Object.fromEntries(groups),
    failed,
  });
}
log('');
log(`verdict: ${allPass ? 'PASS' : 'FAIL'} (${candidates.length} candidate runs)`);
const out = option('out');
if (out) writeFileSync(out, JSON.stringify({ fromH, untilH, busy: busy.length, report }, null, 1));
