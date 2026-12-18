import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { openingDetail } from '../src/network/detail';
import { compileOpened } from '../src/project/fit-connectors';
import { simView } from '../src/host/sim-view';
import {
  cellTiers,
  DEFAULT_CELL_PARAMS,
  GENERIC_EXIT_VPH,
  type CellsCalibration,
} from '../src/sim/cells';
import { MESO_SPACING_M } from '../src/sim/meso';
import { openBundled } from './bundled-cities';
import { FROM_DEPARTURE, ROW, TO_ARRIVAL, ENDED_OTHERWISE } from './cells-trace';

// Traffic cells, phase 2: fits each cell's travel-time factor g (src/sim/cells.ts) on reference
// runs' crossings (`bench/sim-speed.ts --trace`, at several demand levels). A crossing counts when
// the car came in from another cell and left to another (neither its trip's first nor last road
// there), with at least --min-ff seconds of free-flow time; its accumulation is the mean, over its
// stay, of the cell's cars between their first and last road (the records the cell model holds),
// as every crossing of the cell found it on coming in: the cell model moves each record on at its
// cell's rate from the accumulation now, not at the one it came in with.
// Per cell, its crossings sorted by that accumulation fall into up to --bins bins of at least
// --per-bin; each bin's g is its time over its free-flow time (sums), made non-decreasing in the
// accumulation (pooled adjacent violators). A cell with fewer than --min crossings keeps the
// generic curve g0 x (1 + a x (n / storage)^b), fitted on all cells' crossings pooled by n over
// the cell's storage (lane metres / 7.5). The exits' discharge: see below.
// Usage:
//   node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts \
//     bench/cells-fit.ts --reference a.accuracy.json,b.accuracy.json [--place luebeck-region]
//     [--bins 8] [--per-bin 60] [--min 400] [--min-ff 5] [--exit-queue 1] [--exit-bins 4]
//     [--exit-quantile 1] [--exit-peak 1] [--generic-quantile 0.75] --out calibration.json

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const place = option('place') ?? 'luebeck-region';
const files = (option('reference') ?? '').split(',').filter(Boolean);
const maxBins = Number(option('bins') ?? 8);
const perBin = Number(option('per-bin') ?? 60);
const minCrossings = Number(option('min') ?? 400);
const minFF = Number(option('min-ff') ?? 5);
const exitQueue = Number(option('exit-queue') ?? 1);
const exitBins = Number(option('exit-bins') ?? 4);
const exitQuantile = Number(option('exit-quantile') ?? 1);
const genericQuantile = Number(option('generic-quantile') ?? 0.75);
// A queued exit road of a cell at its --exit-quantile alone (0), or not below its busiest bin (1).
const exitPeak = Number(option('exit-peak') ?? 1);
const out = option('out');
if (!files.length || !out) throw new Error('Usage: cells-fit.ts --reference <files> --out <file>');
const log = (line: string) => console.info(line);

const project = await openBundled(place);
const detail = openingDetail(Object.values(project.city.nodes).map(({ pos }) => pos));
const { validation } = compileOpened(project.city, undefined, detail && { detail });
if (!validation.ok) throw new Error('compile');
const compiled = simView(validation.compiled);
// The tiers' cells (any focus: only the partition and each cell's lane metres are read).
const tiers = cellTiers(compiled, detail ?? { cellM: 1000, cells: [] }, DEFAULT_CELL_PARAMS);
const storage = Float64Array.from(tiers.laneM, (m) => Math.max(1, m / MESO_SPACING_M));

/** Each cell's crossings: accumulation, time, free-flow time. */
const byCell: [number, number, number][][] = Array.from({ length: tiers.cellCount }, () => []);
for (const file of files) {
  const accuracy = JSON.parse(readFileSync(file, 'utf8')) as { cellCount: number };
  if (accuracy.cellCount !== tiers.cellCount)
    throw new Error(`${file}: ${accuracy.cellCount} cells, the city has ${tiers.cellCount}`);
  const bytes = readFileSync(`${file}.crossings.f32`);
  const rows = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  let used = 0;
  // Each cell's samples of its accumulation: every crossing's entry time and what it found.
  const samples: [number, number][][] = Array.from({ length: tiers.cellCount }, () => []);
  for (let at = 0; at < rows.length; at += ROW)
    if (rows[at + 1]! >= 0) samples[rows[at + 1]!]!.push([rows[at + 2]!, rows[at + 7]!]);
  const times: Float64Array[] = [];
  const sums: Float64Array[] = [];
  samples.forEach((list, c) => {
    list.sort((a, b) => a[0] - b[0]);
    times[c] = Float64Array.from(list, ([t]) => t);
    const prefix = new Float64Array(list.length + 1);
    list.forEach(([, n], i) => (prefix[i + 1] = prefix[i]! + n));
    sums[c] = prefix;
  });
  const below = (sorted: Float64Array, t: number) => {
    let low = 0,
      high = sorted.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (sorted[mid]! < t) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  for (let at = 0; at < rows.length; at += ROW) {
    const cell = rows[at + 1]!;
    const flags = rows[at + 6]!;
    const ff = rows[at + 4]!;
    if (cell < 0 || flags & (FROM_DEPARTURE | TO_ARRIVAL | ENDED_OTHERWISE) || ff < minFF) continue;
    const from = below(times[cell]!, rows[at + 2]!);
    const to = Math.max(from + 1, below(times[cell]!, rows[at + 3]!));
    const n = (sums[cell]![to]! - sums[cell]![from]!) / (to - from);
    byCell[cell]!.push([n, rows[at + 3]! - rows[at + 2]!, ff]);
    used++;
  }
  log(`${file}: ${rows.length / ROW} crossings, ${used} through crossings used`);
}

/** Bins of `points` sorted by their first value, each [mean of it, time sum, free-flow sum]. */
function binsOf(points: [number, number, number][], bins: number) {
  points.sort((a, b) => a[0] - b[0]);
  const out: [number, number, number][] = [];
  for (let b = 0; b < bins; b++) {
    const from = Math.floor((b * points.length) / bins);
    const to = Math.floor(((b + 1) * points.length) / bins);
    let n = 0,
      t = 0,
      ff = 0;
    for (let i = from; i < to; i++) {
      n += points[i]![0];
      t += points[i]![1];
      ff += points[i]![2];
    }
    out.push([n / Math.max(1, to - from), t, ff]);
  }
  return out;
}

/** Pooled adjacent violators: non-decreasing values, weighted. */
function isotonic(values: number[], weights: number[]) {
  const blocks: { value: number; weight: number; count: number }[] = [];
  values.forEach((value, i) => {
    blocks.push({ value, weight: weights[i]!, count: 1 });
    while (blocks.length > 1 && blocks.at(-2)!.value > blocks.at(-1)!.value) {
      const b = blocks.pop()!;
      const a = blocks.at(-1)!;
      a.value = (a.value * a.weight + b.value * b.weight) / (a.weight + b.weight);
      a.weight += b.weight;
      a.count += b.count;
    }
  });
  return blocks.flatMap((b) => Array<number>(b.count).fill(b.value));
}

// The generic curve, on all cells' crossings by n / storage.
const pooled: [number, number, number][] = [];
byCell.forEach((points, c) => {
  for (const [n, t, ff] of points) pooled.push([n / storage[c]!, t, ff]);
});
const pooledBins = binsOf(pooled, 30).map(([x, t, ff]) => [x, t / ff, ff] as const);
const low = (pooledBins[0]![1] + pooledBins[1]![1] + pooledBins[2]![1]) / 3;
let best = { g0: low, a: 0, b: 1, error: Infinity };
for (let i0 = 0; i0 <= 20; i0++)
  for (let ia = 0; ia <= 100; ia++)
    for (let b = 1; b <= 4.001; b += 0.25) {
      const g0 = low * (0.8 + 0.02 * i0);
      const a = 0.01 * 1.15 ** ia;
      let error = 0;
      for (const [x, g, w] of pooledBins) error += w * (g - g0 * (1 + a * x ** b)) ** 2;
      if (error < best.error) best = { g0, a, b, error };
    }
const { g0 } = best;
const generic = { g0: +g0.toFixed(4), a: +best.a.toFixed(4), b: best.b };
log(`generic: ${JSON.stringify(generic)} on ${pooled.length} crossings`);
for (const [x, g] of pooledBins.filter((_, i) => i % 3 === 0))
  log(
    `  n/storage ${x.toFixed(4)}: g ${g.toFixed(3)} (curve ${(g0 * (1 + best.a * x ** best.b)).toFixed(3)})`,
  );

const g: CellsCalibration['g'] = {};
let fitted = 0;
byCell.forEach((points, c) => {
  if (points.length < minCrossings) return;
  const bins = binsOf(points, Math.min(maxBins, Math.floor(points.length / perBin)));
  const values = isotonic(
    bins.map(([, t, ff]) => t / ff),
    bins.map(([, , ff]) => ff),
  );
  g[c] = [bins.map(([n]) => +n.toFixed(2)), values.map((v) => +v.toFixed(4))];
  fitted++;
});
// The roads' discharge: each road's flow (all its ways) in the 5-minute bins with at least
// --exit-queue cars a lane stopped near its end on average (`queuesBy5Min`), over every reference.
// A road with --exit-bins such bins lets out the --exit-quantile of those flows, and not less than
// the most it let out in any bin (the cells' exits and the queue tier's roads; with --exit-peak 0 a
// cell's exit road takes the quantile alone, the generic rate below the busiest). A cell's exit road
// without, quiet (its flow was its demand, not what it can let out), takes the --generic-quantile
// a lane of the cut roads with, by the control at its end, or the most it let out if more.
const cut = new Uint8Array(compiled.roads.length);
for (const m of compiled.movements) {
  const from = compiled.lanes[m.fromLane]!.road;
  if (tiers.cellOfRoad[from] !== tiers.cellOfRoad[compiled.lanes[m.toLane]!.road]) cut[from] = 1;
}
const lanesOf = (r: number) => Math.max(1, compiled.roads[r]!.lanes.length);
const queuedFlows = new Map<number, number[]>();
const peakFlow = new Float64Array(compiled.roads.length);
for (const file of files) {
  const accuracy = JSON.parse(readFileSync(file, 'utf8')) as {
    passesBy5Min: Record<string, number[]>;
    queuesBy5Min: Record<string, Record<string, number>>;
  };
  const keys = Object.keys(accuracy.passesBy5Min).sort((a, b) => +a - +b);
  for (let k = 1; k < keys.length; k++) {
    const before = accuracy.passesBy5Min[keys[k - 1]!]!;
    const after = accuracy.passesBy5Min[keys[k]!]!;
    const toVph = 3600 / ((+keys[k]! - +keys[k - 1]!) * 3600);
    for (let r = 0; r < cut.length; r++)
      peakFlow[r] = Math.max(peakFlow[r]!, (after[r]! - before[r]!) * toVph);
    for (const [road, queued] of Object.entries(accuracy.queuesBy5Min[keys[k]!] ?? {})) {
      const r = +road;
      if (queued < exitQueue * lanesOf(r)) continue;
      let flows = queuedFlows.get(r);
      if (!flows) queuedFlows.set(r, (flows = []));
      flows.push((after[r]! - before[r]!) * toVph);
    }
  }
}
const quantile = (values: number[], q: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.round((sorted.length - 1) * q)]! : NaN;
};
const queuedRoads = [...queuedFlows.keys()].filter((r) => queuedFlows.get(r)!.length >= exitBins);
const isSignal = (r: number) => compiled.nodes[compiled.roads[r]!.to]?.control === 'signal';
const perLane = (signal: boolean) =>
  queuedRoads.flatMap((r) =>
    cut[r] && isSignal(r) === signal
      ? [quantile(queuedFlows.get(r)!, exitPeak ? exitQuantile : 1) / lanesOf(r)]
      : [],
  );
const exitGeneric: [number, number] = [
  Math.round(quantile(perLane(true), genericQuantile) || GENERIC_EXIT_VPH[0]),
  Math.round(quantile(perLane(false), genericQuantile) || GENERIC_EXIT_VPH[1]),
];
const exitRoads: number[] = [];
const exitVph: number[] = [];
for (let r = 0; r < cut.length; r++) {
  const flows = queuedFlows.get(r);
  const queued = flows !== undefined && flows.length >= exitBins;
  if (!queued && !cut[r]) continue;
  const own = queued
    ? quantile(flows, exitQuantile)
    : exitGeneric[isSignal(r) ? 0 : 1] * lanesOf(r);
  const held = queued && cut[r] && tiers.cellOfRoad[r]! >= 0 && !exitPeak;
  const vph = Math.round(held ? own : Math.max(own, peakFlow[r]!));
  // (A quiet exit at its generic capacity needs no entry.)
  if (!queued && vph === Math.round(own)) continue;
  exitRoads.push(r);
  exitVph.push(vph);
}
// The queue tier's discharge (`CellParams.queueDischarge`): a queued road's mean flow in its
// queued bins over the most it let out, by road kind (in a cell or on the corridor) and control.
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
for (const corridor of [false, true])
  for (const signal of [true, false]) {
    const kind = queuedRoads.filter(
      (r) => tiers.cellOfRoad[r]! < 0 === corridor && isSignal(r) === signal && peakFlow[r]! > 0,
    );
    const shares = (of: (flows: number[]) => number) =>
      kind.map((r) => of(queuedFlows.get(r)!) / peakFlow[r]!);
    for (const [name, of] of [
      ['mean', mean],
      ['median', (flows: number[]) => quantile(flows, 0.5)],
    ] as const) {
      const values = shares(of);
      log(
        `queue share (${name} queued flow / most) ${corridor ? 'corridor' : 'cell roads'} ${signal ? 'signal' : 'other'}: ${values.length} roads, quartiles ${[0.25, 0.5, 0.75].map((q) => quantile(values, q).toFixed(3)).join(' ')}, mean ${mean(values).toFixed(3)}`,
      );
    }
  }
let cutRoads = 0;
for (const c of cut) cutRoads += c;
log(
  `discharge: ${queuedRoads.length} roads (${queuedRoads.filter((r) => cut[r]).length} of ${cutRoads} cut roads) with ${exitBins}+ bins at ${exitQueue}+ cars a lane queued, ${exitRoads.length} entries; generic a lane ${JSON.stringify(exitGeneric)} (signal, other)`,
);
const calibration: CellsCalibration = {
  laneKm: DEFAULT_CELL_PARAMS.laneKm,
  cells: tiers.cellCount,
  roads: compiled.roads.length,
  generic,
  g,
  discharge: { generic: exitGeneric, roads: exitRoads, vph: exitVph },
};
const json = JSON.stringify(calibration);
writeFileSync(out, json);
log(
  `${fitted} of ${tiers.cellCount} cells fitted (at least ${minCrossings} crossings); ${out}: ${(json.length / 1024).toFixed(1)} KB`,
);
