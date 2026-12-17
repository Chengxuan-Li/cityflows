import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';

// Traffic cells: the pass rule (docs/decisions/2026-12-17-traffic-cells.md, section 5, as revised
// after phase 1). Reference runs (the full micro engine, one file a seed) and candidate runs, each
// a `bench/sim-speed.ts --accuracy` file of the same place and demand. Over the window --from to
// --until (hours; default the files' whole run), per measure:
// - completions in each quarter hour;
// - travel time mean, p50 and p90 of the trips that arrived in the window, by free-flow band;
// - the 5-minute flows of the busy roads (the references' mean over the window at least --busy
//   vehicles an hour): the trace's passes (`--trace`) where every file has them, else the
//   recorder's;
// - with the trace: the flows across each busy cut road (entered from another cell) per quarter
//   hour; with a candidate's tiers (`cellTier`): the mean queue per quarter hour on each road into
//   a micro cell and on each road inside one, where the references' mean is at least --queued
//   cars (the micro cells' flows are among the busy roads' and are reported apart);
// - totals: completions in the window, the travel time mean of all those trips, and vehicle-hours
//   (every trip's time on the road inside the window).
// A measure lies in the band when it is inside the references' spread (min to max, widened each
// way by 10 % of the range). The rule, judging a candidate as one more seed of the reference:
// 1. each reference seed is scored against the band of the others (leave one out);
// 2. the floor is the lowest share of measures those seeds have in the band;
// 3. each total's tolerance is the largest distance outside the band any reference seed shows;
// 4. a candidate passes when its share in the full band is at least the floor and every total is
//    in the band or within its tolerance.
// Also reported: oscillation, each busy cut road's variance of its 5-minute flows about their
// 15-minute moving mean, summed, candidate over the references' mean (and the references' own
// leave-one-out spread of that ratio).
// Usage:
//   node --experimental-strip-types bench/cells-pass.ts --reference a.json,b.json,c.json \
//     --candidate x.json,y.json [--from 7] [--until 9] [--busy 50] [--queued 0.5] [--out f.json]

interface Accuracy {
  key: { commit: string; dirty: boolean; demand: string; trips: number };
  startH: number;
  untilH: number;
  passedBy5Min: Record<string, number[]>;
  passesBy5Min?: Record<string, number[]>;
  queuesBy5Min?: Record<string, Record<number, number>>;
  cellOfRoad?: number[];
  cut?: number[];
  cellTier?: number[];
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
const candidateFiles = files('candidate');
if (references.length < 3)
  throw new Error('Usage: cells-pass.ts --reference <3+ files> --candidate <files>');
const candidates = candidateFiles.map(read);
const fromH = Number(option('from') ?? Math.max(...references.map((r) => r.startH)));
const untilH = Number(option('until') ?? Math.min(...references.map((r) => r.untilH)));
const busyPerH = Number(option('busy') ?? 50);
const queuedCars = Number(option('queued') ?? 0.5);
const BAND_MARGIN = 0.1;
const fromS = fromH * 3600;
const untilS = untilH * 3600;
const log = (line: string) => console.info(line);
const MICRO = 0;

const quantile = (values: number[], q: number) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]! : NaN;
};
/** The mean, NaN of none (a measure without values is left out). */
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const bands = [
  ['under 5 min', 0, 300],
  ['5 to 10 min', 300, 600],
  ['10 to 20 min', 600, 1200],
  ['over 20 min', 1200, Infinity],
] as const;

const all = [...references, ...candidates];
const traced = all.every((r) => r.passesBy5Min);
const passesOf = (run: Accuracy) => (traced ? run.passesBy5Min! : run.passedBy5Min);
const layout = all.find((r) => r.cut && r.cellOfRoad);
const tiers = candidates.find((r) => r.cellTier)?.cellTier;

/** The 5-minute bins inside the window, as [start key, end key]. */
function binsOf(run: Accuracy): [string | null, string][] {
  const keys = Object.keys(passesOf(run)).sort((a, b) => +a - +b);
  const out: [string | null, string][] = [];
  keys.forEach((key, i) => {
    const endH = +key;
    const startH = i ? +keys[i - 1]! : run.startH;
    if (startH + 1e-6 >= fromH && endH <= untilH + 1e-6) out.push([i ? keys[i - 1]! : null, key]);
  });
  return out;
}

/** Each road's flow in each 5-minute bin of the window. */
function flows(run: Accuracy, roads: number[]) {
  const passes = passesOf(run);
  return binsOf(run).map(([start, end]) =>
    roads.map((road) => passes[end]![road]! - (start === null ? 0 : passes[start]![road]!)),
  );
}

// Busy roads and busy cut roads: the references' mean flow over the window.
const roadCount = passesOf(references[0]!)[binsOf(references[0]!)[0]![1]]!.length;
const allRoads = [...Array(roadCount).keys()];
const meanFlow = new Float64Array(roadCount);
for (const r of references)
  for (const bin of flows(r, allRoads)) bin.forEach((f, road) => (meanFlow[road]! += f));
const hours = untilH - fromH;
for (let road = 0; road < roadCount; road++)
  meanFlow[road] = meanFlow[road]! / references.length / hours;
const busy = allRoads.filter((road) => meanFlow[road]! >= busyPerH);
const cutBusy = (layout?.cut ?? []).filter((road) => meanFlow[road]! >= busyPerH);
const cellOfRoad = layout?.cellOfRoad;
const inMicro = (road: number) =>
  !!tiers && !!cellOfRoad && cellOfRoad[road]! >= 0 && tiers[cellOfRoad[road]!] === MICRO;
const cutSet = new Set(layout?.cut ?? []);
const microBusy = new Set(busy.filter(inMicro));

/** Mean queue per road in each quarter hour of the window (from the 5-minute means). */
function queues(run: Accuracy) {
  const out = new Map<string, number>();
  const keys = Object.keys(run.queuesBy5Min ?? {})
    .map(Number)
    .filter((h) => h > fromH + 1e-6 && h <= untilH + 1e-6)
    .sort((a, b) => a - b);
  for (const key of keys) {
    const quarter = Math.floor((key - 1e-6 - fromH) / 0.25);
    const bin = run.queuesBy5Min![key.toFixed(3)]!;
    for (const [road, q] of Object.entries(bin)) {
      const name = `${quarter}:${road}`;
      out.set(name, (out.get(name) ?? 0) + q / 3);
    }
  }
  return out;
}
// The queued roads into and inside the micro cells.
const queued: { road: number; quarter: number; into: boolean }[] = [];
if (tiers && cellOfRoad && references.every((r) => r.queuesBy5Min)) {
  const sums = new Map<string, number>();
  for (const r of references)
    for (const [name, q] of queues(r)) sums.set(name, (sums.get(name) ?? 0) + q);
  const byRoad = new Map<number, number>();
  for (const [name, q] of sums) {
    const road = +name.split(':')[1]!;
    byRoad.set(road, (byRoad.get(road) ?? 0) + q);
  }
  const quarters = Math.round(hours / 0.25);
  for (const [road, q] of byRoad)
    if (inMicro(road) && q / references.length / quarters >= queuedCars)
      for (let quarter = 0; quarter < quarters; quarter++)
        queued.push({ road, quarter, into: cutSet.has(road) });
}

/** Each measure of a run by name. */
function measures(run: Accuracy): Map<string, number> {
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
  const bins = binsOf(run);
  flows(run, busy).forEach((bin, b) =>
    bin.forEach((f, i) => {
      const road = busy[i]!;
      m.set(`${microBusy.has(road) ? 'micro flow' : 'flow'} r${road} ${bins[b]![1]} h`, f);
    }),
  );
  const cutFlows = flows(run, cutBusy);
  for (let q = 0; q * 3 < cutFlows.length; q++)
    cutBusy.forEach((road, i) => {
      let sum = 0;
      for (let b = q * 3; b < Math.min(cutFlows.length, q * 3 + 3); b++) sum += cutFlows[b]![i]!;
      m.set(`cut flow r${road} q${q}`, sum);
    });
  if (queued.length) {
    const q = queues(run);
    for (const { road, quarter, into } of queued)
      m.set(
        `${into ? 'queue into micro' : 'micro queue'} r${road} q${quarter}`,
        q.get(`${quarter}:${road}`) ?? 0,
      );
  }
  return m;
}

/** Oscillation: each busy cut road's 5-minute flows about their 15-minute moving mean, the
 * variances summed. */
function oscillation(run: Accuracy) {
  const series = flows(run, cutBusy);
  let sum = 0;
  cutBusy.forEach((_, i) => {
    for (let b = 1; b + 1 < series.length; b++) {
      const moving = (series[b - 1]![i]! + series[b]![i]! + series[b + 1]![i]!) / 3;
      sum += (series[b]![i]! - moving) ** 2;
    }
  });
  return sum;
}

const groupOf = (name: string) =>
  name.startsWith('total')
    ? 'totals'
    : name.startsWith('flow')
      ? 'flows'
      : name.startsWith('micro flow')
        ? 'micro flows'
        : name.startsWith('cut flow')
          ? 'cut flows'
          : name.startsWith('queue into micro')
            ? 'queues into micro'
            : name.startsWith('micro queue')
              ? 'micro queues'
              : name.split(' ')[0] === 'completions'
                ? 'completions'
                : name.split(' ').slice(0, 2).join(' ');

function bandOf(runs: Map<string, number>[]) {
  const band = new Map<string, [number, number]>();
  for (const name of runs[0]!.keys()) {
    const values = runs.map((m) => m.get(name)!);
    const low = Math.min(...values);
    const high = Math.max(...values);
    const margin = BAND_MARGIN * (high - low);
    band.set(name, [low - margin, high + margin]);
  }
  return band;
}

/** A run's measures against a band: share in it, per group, and how far each total lies out. */
function score(m: Map<string, number>, band: Map<string, [number, number]>) {
  const groups = new Map<string, { measures: number; passed: number }>();
  const outside = new Map<string, number>();
  const failed: string[] = [];
  let passed = 0,
    count = 0;
  for (const [name, [low, high]] of band) {
    // A measure no reference has a value for (an empty band) is left out.
    if (Number.isNaN(low) || Number.isNaN(high)) continue;
    const value = m.get(name);
    const ok = value !== undefined && value >= low && value <= high;
    const group = groupOf(name);
    const entry = groups.get(group) ?? { measures: 0, passed: 0 };
    entry.measures++;
    count++;
    if (ok) {
      entry.passed++;
      passed++;
    } else
      failed.push(`${name}: ${value?.toFixed(2)} outside ${low.toFixed(2)} to ${high.toFixed(2)}`);
    if (group === 'totals')
      outside.set(name, value === undefined ? Infinity : Math.max(0, low - value, value - high));
    groups.set(group, entry);
  }
  return { share: passed / Math.max(1, count), passed, count, groups, outside, failed };
}

const referenceMeasures = references.map(measures);
const fullBand = bandOf(referenceMeasures);
// Leave one out: each reference seed against the others' band.
const looScores = referenceMeasures.map((m, i) =>
  score(m, bandOf(referenceMeasures.filter((_, j) => j !== i))),
);
const floor = Math.min(...looScores.map((s) => s.share));
const tolerance = new Map<string, number>();
for (const s of looScores)
  for (const [name, d] of s.outside) tolerance.set(name, Math.max(tolerance.get(name) ?? 0, d));
const referenceOscillation = references.map(oscillation);
const meanOscillation = cutBusy.length ? mean(referenceOscillation) : NaN;

log(
  `references ${references.map((r) => r.key.commit + (r.key.dirty ? '+' : '')).join(', ')} (${[...new Set(references.map((r) => r.key.trips))].join('/')} trips); window ${fromH} to ${untilH} h; ${busy.length} busy roads (${busyPerH}+ veh/h, ${microBusy.size} in micro cells), ${cutBusy.length} busy cut roads, ${new Set(queued.map((q) => q.road)).size} queued roads in micro cells; passes from ${traced ? 'the trace' : 'the recorder'}`,
);
log(
  `leave one out: shares ${looScores.map((s) => (s.share * 100).toFixed(1)).join(', ')} %, floor ${(floor * 100).toFixed(1)} %; tolerances ${[...tolerance].map(([n, d]) => `${n.slice(7)} ${d.toFixed(2)}`).join(', ')}`,
);
log(
  `oscillation (references): ${referenceOscillation.map((o) => (o / meanOscillation).toFixed(3)).join(', ')} of their mean`,
);
const groupLine = (groups: Map<string, { measures: number; passed: number }>) =>
  [...groups]
    .map(
      ([g, e]) =>
        `${g} ${e.passed}/${e.measures} (${((e.passed / e.measures) * 100).toFixed(0)} %)`,
    )
    .join('; ');
looScores.forEach((s, i) => log(`  reference ${i + 1}: ${groupLine(s.groups)}`));

const report: Record<string, unknown>[] = [];
let allPass = true;
candidates.forEach((run, i) => {
  const m = measures(run);
  const s = score(m, fullBand);
  const failedTotals = [...s.outside].filter(([name, d]) => d > (tolerance.get(name) ?? 0) + 1e-9);
  const pass = s.share >= floor && !failedTotals.length;
  allPass &&= pass;
  const osc = oscillation(run) / meanOscillation;
  log('');
  log(
    `${candidateFiles[i]}: ${run.key.commit}${run.key.dirty ? '+' : ''}, ${s.passed} of ${s.count} measures (${(s.share * 100).toFixed(1)} %, floor ${(floor * 100).toFixed(1)} %), totals ${failedTotals.length ? 'FAIL ' + failedTotals.map(([n]) => n).join(', ') : 'pass'}: ${pass ? 'PASS' : 'FAIL'}; oscillation ${osc.toFixed(3)} of the references'`,
  );
  log(`  ${groupLine(s.groups)}`);
  for (const name of [...fullBand.keys()].filter((n) => !/flow|queue/.test(n))) {
    const [low, high] = fullBand.get(name)!;
    log(`  ${name}: ${m.get(name)?.toFixed(2)} [${low.toFixed(2)}, ${high.toFixed(2)}]`);
  }
  report.push({
    file: candidateFiles[i],
    share: s.share,
    floor,
    passed: s.passed,
    count: s.count,
    failedTotals: failedTotals.map(([n, d]) => ({
      name: n,
      outside: d,
      tolerance: tolerance.get(n),
    })),
    pass,
    oscillation: osc,
    groups: Object.fromEntries(s.groups),
    totals: Object.fromEntries([...m].filter(([n]) => n.startsWith('total'))),
    failed: s.failed,
  });
});
log('');
log(`verdict: ${allPass ? 'PASS' : 'FAIL'} (${candidates.length} candidate runs)`);
const out = option('out');
if (out)
  writeFileSync(
    out,
    JSON.stringify(
      {
        fromH,
        untilH,
        busy: busy.length,
        floor,
        looShares: looScores.map((s) => s.share),
        looGroups: looScores.map((s) => Object.fromEntries(s.groups)),
        tolerance: Object.fromEntries(tolerance),
        referenceOscillation: referenceOscillation.map((o) => o / meanOscillation),
        referenceTotals: referenceMeasures.map((m) =>
          Object.fromEntries([...m].filter(([n]) => n.startsWith('total'))),
        ),
        report,
      },
      null,
      1,
    ),
  );
