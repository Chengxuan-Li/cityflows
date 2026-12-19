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
// the cell's storage (lane metres / 7.5). Step 2 of the exits' refit: a through crossing's time
// leaves out its share of the time cars stood at its cell's exit roads (--exit-wait 1; the cell
// model's exit FIFOs hold that time, so g counted it twice). The exits' discharge: see below.
// Usage:
//   node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts \
//     bench/cells-fit.ts --reference a.accuracy.json,b.accuracy.json [--place luebeck-region]
//     [--bins 8] [--per-bin 60] [--min 400] [--min-ff 5] [--exit-wait 1] [--sustain-queue 1]
//     [--sustain-room 1] [--sustain-bins 3] [--signal-cap 5] --junctions junctions.json
//     [--junction-turns 1] [--floor-runs propagation.json,...] [--check c.accuracy.json]
//     [--compare old-calibration.json] [--show r:1,r:2] --out calibration.json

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
const exitWait = Number(option('exit-wait') ?? 1);
const sustainQueue = Number(option('sustain-queue') ?? 1);
const sustainRoom = Number(option('sustain-room') ?? 1);
const sustainBins = Number(option('sustain-bins') ?? 3);
const signalCap = Number(option('signal-cap') ?? 5);
const junctionsFile = option('junctions');
const junctionTurns = Number(option('junction-turns') ?? 1);
const floorFiles = (option('floor-runs') ?? '').split(',').filter(Boolean);
const compareFile = option('compare');
const showRoads = (option('show') ?? '').split(',').filter(Boolean);
const checkFiles = (option('check') ?? '').split(',').filter(Boolean);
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
// The cut roads: those with a movement into another cell (or the corridor); a cell's exit roads are
// its cut roads.
const cut = new Uint8Array(compiled.roads.length);
for (const m of compiled.movements) {
  const from = compiled.lanes[m.fromLane]!.road;
  if (tiers.cellOfRoad[from] !== tiers.cellOfRoad[compiled.lanes[m.toLane]!.road]) cut[from] = 1;
}
const BIN_S = 300;
let waitRemovedS = 0;
let throughS = 0;
const removedByCell = new Float64Array(tiers.cellCount);
const timeByCell = new Float64Array(tiers.cellCount);
let throughFF = 0;

/** Each cell's crossings: accumulation, time, free-flow time. */
const byCell: [number, number, number][][] = Array.from({ length: tiers.cellCount }, () => []);
for (const file of files) {
  const accuracy = JSON.parse(readFileSync(file, 'utf8')) as {
    cellCount: number;
    queuesBy5Min: Record<string, Record<string, number>>;
  };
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
  // --exit-wait: each cell's car-seconds stopped near the end of its exit roads (`queuesBy5Min`) by
  // 5-minute bin, shared evenly among the crossings that left the cell for another in that bin
  // (a through crossing's share comes off its time, down to its free-flow time at most). A lower
  // bound: the trace counts a road's stopped cars within 50 m of its end only.
  const keys = Object.keys(accuracy.queuesBy5Min).sort((a, b) => +a - +b);
  const stoppedS = new Float64Array(tiers.cellCount * keys.length);
  const leaving = new Float64Array(tiers.cellCount * keys.length);
  if (exitWait)
    keys.forEach((key, k) => {
      for (const [road, queued] of Object.entries(accuracy.queuesBy5Min[key]!)) {
        const c = tiers.cellOfRoad[+road]!;
        if (c >= 0 && cut[+road]) stoppedS[c * keys.length + k]! += queued * BIN_S;
      }
    });
  const binOf = (t: number) => Math.min(keys.length - 1, Math.max(0, Math.floor(t / BIN_S)));
  for (let at = 0; at < rows.length; at += ROW) {
    const cell = rows[at + 1]!;
    if (cell >= 0 && !(rows[at + 6]! & (TO_ARRIVAL | ENDED_OTHERWISE)))
      leaving[cell * keys.length + binOf(rows[at + 3]!)]!++;
  }
  for (let at = 0; at < rows.length; at += ROW) {
    const cell = rows[at + 1]!;
    const flags = rows[at + 6]!;
    const ff = rows[at + 4]!;
    if (cell < 0 || flags & (FROM_DEPARTURE | TO_ARRIVAL | ENDED_OTHERWISE) || ff < minFF) continue;
    const from = below(times[cell]!, rows[at + 2]!);
    const to = Math.max(from + 1, below(times[cell]!, rows[at + 3]!));
    const n = (sums[cell]![to]! - sums[cell]![from]!) / (to - from);
    const timeS = rows[at + 3]! - rows[at + 2]!;
    const slot = cell * keys.length + binOf(rows[at + 3]!);
    const wait = exitWait ? Math.min(stoppedS[slot]! / leaving[slot]!, Math.max(0, timeS - ff)) : 0;
    waitRemovedS += wait;
    throughS += timeS;
    removedByCell[cell]! += wait;
    timeByCell[cell]! += timeS;
    throughFF += ff;
    byCell[cell]!.push([n, timeS - wait, ff]);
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
log(
  `exit wait (--exit-wait ${exitWait}): ${(waitRemovedS / 3600).toFixed(0)} veh-h of the through crossings' ${(throughS / 3600).toFixed(0)} (${((100 * waitRemovedS) / Math.max(1, throughS)).toFixed(2)} %) left out; their time over free flow ${(throughS / throughFF).toFixed(3)}, without it ${((throughS - waitRemovedS) / throughFF).toFixed(3)}`,
);
{
  const shares = [...removedByCell.keys()]
    .filter((c) => timeByCell[c]! > 0)
    .map((c) => [c, removedByCell[c]! / timeByCell[c]!] as const)
    .sort((a, b) => b[1] - a[1]);
  const at = (q: number) => shares[Math.round((shares.length - 1) * (1 - q))]![1];
  log(
    `  by cell: quartiles ${[0.25, 0.5, 0.75].map((q) => (100 * at(q)).toFixed(2)).join(' / ')} %; most ${shares
      .slice(0, 6)
      .map(([c, v]) => `${c} ${(100 * v).toFixed(1)} %`)
      .join(', ')}`,
  );
}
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
// The roads' discharge (the owner's rule, step 2): every road's rate, cars/h.
// 1. From its saturated 5-minute bins over the references: the cars that left it (`passesBy5Min`)
//    over their time. A bin is saturated when
//    - (no signal) a car waited at the road's end throughout. The trace logs only the bin's mean
//      number of cars under 0.5 m/s within 50 m of the lane's end (`queuesBy5Min`), so: that mean
//      at --sustain-queue or more a lane in the bin and in the bins before and after it (necessary,
//      not sufficient);
//    - (signal) cars were still waiting at the end of every green. Neither the signal phases nor any
//      car's wait were logged, so: that mean above the queue of an approach that just clears at
//      each green, q R / 2 a lane (q its flow a lane in the bin, R its red: the cycle less the
//      phases that give any of its movements green, from the compiled program), at least
//      --sustain-queue and at most --signal-cap (the 50 m holds about 6.7 stopped cars a lane), in
//      the bin and in the bins before and after it;
//    - (both) there was room downstream: none of the roads it leads to had --sustain-room or more
//      cars a lane stopped near its own end in the bin (a queue grows from a road's end).
// 2. A road with fewer than --sustain-bins saturated bins: the rate of an isolated junction of its
//    kind flooded in the micro engine (bench/cells-junctions.ts, --junctions; the turning cases with
//    --junction-turns 1), a lane, at the flow the references put (07:30 to 08:30) on the roads it
//    conflicts with there.
// 3. Never below the most full detail carried on it in any 15 minutes (three bins running): the
//    references, and the propagation runs (--floor-runs, bench/cells-propagation.ts: they log only
//    the roads entered from another cell, and so floor that road and, where it has one road in,
//    that road too).
const lanesOf = (r: number) => Math.max(1, compiled.roads[r]!.lanes.length);
const roadCount = compiled.roads.length;
const successors: number[][] = Array.from({ length: roadCount }, () => []);
const predecessors: number[][] = Array.from({ length: roadCount }, () => []);
for (const m of compiled.movements) {
  const from = compiled.lanes[m.fromLane]!.road;
  const to = compiled.lanes[m.toLane]!.road;
  if (!successors[from]!.includes(to)) {
    successors[from]!.push(to);
    predecessors[to]!.push(from);
  }
}
const movesOf = (r: number) => compiled.roads[r]!.lanes.flatMap((l) => compiled.lanes[l]!.out);
/** A signal approach's red, seconds a cycle (NaN without a signal or a green). */
const redS = Float64Array.from({ length: roadCount }, (_, r) => {
  const signal = compiled.nodes[compiled.roads[r]!.to]?.signal;
  if (!signal) return NaN;
  let green = 0;
  for (const m of movesOf(r)) {
    let g = 0;
    for (const phase of signal.phases) if (phase.movements.includes(m)) g += phase.durationS;
    green = Math.max(green, g);
  }
  return green > 0 ? Math.max(0, signal.cycleS - green) : NaN;
});
/** A reference's 5-minute bins: each road's cars out (passes) and mean stopped cars near its end. */
function binsOf5Min(file: string) {
  const accuracy = JSON.parse(readFileSync(file, 'utf8')) as {
    startH: number;
    passesBy5Min: Record<string, number[]>;
    queuesBy5Min: Record<string, Record<string, number>>;
  };
  const keys = Object.keys(accuracy.passesBy5Min).sort((a, b) => +a - +b);
  let before = new Float64Array(roadCount);
  return keys.map((key, k) => {
    const after = Float64Array.from(accuracy.passesBy5Min[key]!);
    const cars = Float64Array.from(after, (v, r) => v - before[r]!);
    before = after;
    const queued = new Float64Array(roadCount);
    for (const [road, v] of Object.entries(accuracy.queuesBy5Min[key] ?? {})) queued[+road] = v;
    return { endH: +key, hours: +key - (k ? +keys[k - 1]! : accuracy.startH), cars, queued };
  });
}
type Bins = ReturnType<typeof binsOf5Min>;
/** Whether road r's queue in bin `bin` passes the saturation test (above). */
function standing(r: number, bin: Bins[number]) {
  const lanes = lanesOf(r);
  let needed = sustainQueue;
  if (!Number.isNaN(redS[r]!)) {
    const perLaneVps = bin.cars[r]! / (bin.hours * 3600) / lanes;
    needed = Math.min(signalCap, Math.max(sustainQueue, (perLaneVps * redS[r]!) / 2));
  }
  return bin.queued[r]! >= needed * lanes;
}
/** Each road's cars out over the hours of its saturated bins, summed over `runs`. */
function saturated(runs: Bins[]) {
  const cars = new Float64Array(roadCount);
  const hours = new Float64Array(roadCount);
  const bins = new Int32Array(roadCount);
  for (const run of runs)
    for (let k = 1; k + 1 < run.length; k++) {
      const bin = run[k]!;
      for (let r = 0; r < roadCount; r++) {
        if (bin.queued[r]! < sustainQueue * lanesOf(r)) continue;
        if (!standing(r, bin) || !standing(r, run[k - 1]!) || !standing(r, run[k + 1]!)) continue;
        if (successors[r]!.some((s) => bin.queued[s]! >= sustainRoom * lanesOf(s))) continue;
        cars[r]! += bin.cars[r]!;
        hours[r]! += bin.hours;
        bins[r]!++;
      }
    }
  return { vph: Float64Array.from(cars, (c, r) => (hours[r]! > 0 ? c / hours[r]! : NaN)), bins };
}
const runs = files.map(binsOf5Min);
const own = saturated(runs);
// Each road's flow 07:30 to 08:30 (cars/h, the references' mean) for the conflicting flows, and
// the most it carried in 15 minutes (the floor).
const busyFlow = new Float64Array(roadCount);
const floor = new Float64Array(roadCount);
for (const run of runs) {
  let busyH = 0;
  const busy = new Float64Array(roadCount);
  run.forEach(({ endH, hours, cars }, k) => {
    if (k >= 2) {
      const h = hours + run[k - 1]!.hours + run[k - 2]!.hours;
      for (let r = 0; r < roadCount; r++)
        floor[r] = Math.max(
          floor[r]!,
          (cars[r]! + run[k - 1]!.cars[r]! + run[k - 2]!.cars[r]!) / h,
        );
    }
    if (endH > 7.5 + 1e-6 && endH <= 8.5 + 1e-6) {
      busyH += hours;
      for (let r = 0; r < roadCount; r++) busy[r]! += cars[r]!;
    }
  });
  for (let r = 0; r < roadCount; r++) busyFlow[r]! += busy[r]! / busyH / runs.length;
}
const floorFromRuns = new Float64Array(roadCount);
for (const file of floorFiles) {
  const run = JSON.parse(readFileSync(file, 'utf8')) as {
    binS: number;
    passesAll: Record<string, number[]>;
  };
  for (const [id, passes] of Object.entries(run.passesAll)) {
    const r = compiled.index.road.get(id as never);
    if (r === undefined) continue;
    let most = 0;
    for (let k = 2; k < passes.length; k++)
      most = Math.max(
        most,
        ((passes[k]! + passes[k - 1]! + passes[k - 2]!) * 3600) / (3 * run.binS),
      );
    for (const q of predecessors[r]!.length === 1 ? [r, predecessors[r]![0]!] : [r])
      floorFromRuns[q] = Math.max(floorFromRuns[q]!, most);
  }
}
const quantile = (values: number[], q: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.round((sorted.length - 1) * q)]! : NaN;
};
// The junctions: each road's kind at its end and the flow it conflicts with there.
const into: number[][] = Array.from({ length: compiled.nodes.length }, () => []);
for (const road of compiled.roads) into[road.to]!.push(road.idx);
const priorityOf = (r: number) =>
  Math.max(-Infinity, ...movesOf(r).map((m) => compiled.movements[m]!.priority));
function conflicting(r: number, higherOnly: boolean) {
  const mine = new Set(movesOf(r).flatMap((m) => compiled.movements[m]!.conflicts));
  let v = 0;
  for (const q of into[compiled.roads[r]!.to]!) {
    if (q === r || (higherOnly && priorityOf(q) <= priorityOf(r))) continue;
    if (movesOf(q).some((m) => mine.has(m))) v += busyFlow[q]!;
  }
  return v;
}
type Kind = 'none' | 'uncontrolled' | 'major' | 'yield' | 'stop' | 'signal4' | 'signal3';
function junctionOf(r: number): { kind: Kind; v: number } {
  const node = compiled.nodes[compiled.roads[r]!.to]!;
  const roadsIn = into[node.idx]!;
  if (node.signal) {
    const v = roadsIn.reduce((sum, q) => sum + (q === r ? 0 : busyFlow[q]!), 0);
    return { kind: roadsIn.length >= 4 ? 'signal4' : 'signal3', v };
  }
  if (node.control === 'stop' || node.control === 'yield') {
    const top = Math.max(...roadsIn.map(priorityOf));
    return priorityOf(r) < top
      ? { kind: node.control, v: conflicting(r, true) }
      : { kind: 'major', v: conflicting(r, false) };
  }
  if (roadsIn.length <= 1) return { kind: 'none', v: 0 };
  return { kind: 'uncontrolled', v: conflicting(r, false) };
}
/** The flooded junctions' rates (one lane) by kind, against the flow on the other arms. */
const curves = new Map<Kind, [number, number][]>();
if (junctionsFile) {
  const table = JSON.parse(readFileSync(junctionsFile, 'utf8')) as {
    rows: { id: string; kind: Kind; turns: boolean; flow: number; vph: number; status: string }[];
  };
  for (const row of table.rows) {
    if (row.kind !== 'none' && row.turns !== !!junctionTurns) continue;
    if (row.status !== 'valid') log(`junction ${row.id}: ${row.status}, used`);
    if (!curves.has(row.kind)) curves.set(row.kind, []);
    curves.get(row.kind)!.push([row.flow, row.vph]);
  }
  for (const points of curves.values()) points.sort((a, b) => a[0] - b[0]);
}
function rateAt(kind: Kind, v: number) {
  // A major street yields to no one but its left turners to the oncoming: the plain node's rate.
  const points = curves.get(kind === 'major' ? 'none' : kind);
  if (!points?.length) return NaN;
  if (v <= points[0]![0]) return points[0]![1];
  for (let i = 1; i < points.length; i++)
    if (v <= points[i]![0]) {
      const [x0, y0] = points[i - 1]!;
      const [x1, y1] = points[i]!;
      return y0 + ((y1 - y0) * (v - x0)) / (x1 - x0);
    }
  return points.at(-1)![1];
}
// The generic rate a lane (a road the calibration does not know, as one an edit adds): a four-arm
// signal at 600 cars/h on its other arms, a plain node.
const exitGeneric: [number, number] = curves.size
  ? [Math.round(rateAt('signal4', 600)), Math.round(rateAt('none', 0))]
  : GENERIC_EXIT_VPH;
type Source = 'saturated' | 'junction' | 'floor';
const exitRoads: number[] = [];
const exitVph: number[] = [];
const sourceOf: { kind: Kind; v: number; source: Source; junction: number }[] = [];
for (let r = 0; r < roadCount; r++) {
  const { kind, v } = junctionOf(r);
  const junction = rateAt(kind, v) * lanesOf(r);
  const fitted =
    own.bins[r]! >= sustainBins
      ? own.vph[r]!
      : Number.isFinite(junction)
        ? junction
        : exitGeneric[kind.startsWith('signal') ? 0 : 1] * lanesOf(r);
  const most = Math.max(floor[r]!, floorFromRuns[r]!);
  const source: Source =
    most > fitted ? 'floor' : own.bins[r]! >= sustainBins ? 'saturated' : 'junction';
  sourceOf[r] = { kind, v, source, junction };
  exitRoads.push(r);
  exitVph.push(Math.max(1, Math.round(Math.max(fitted, most))));
}
{
  const groups = new Map<string, number[]>();
  for (let r = 0; r < roadCount; r++) {
    const exit = cut[r] && tiers.cellOfRoad[r]! >= 0;
    for (const key of [
      `${sourceOf[r]!.kind} ${sourceOf[r]!.source}`,
      `${exit ? 'exits' : 'other roads'} ${sourceOf[r]!.source}`,
    ]) {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(exitVph[r]! / lanesOf(r));
    }
  }
  log(
    `discharge: ${roadCount} roads; saturated bins: ${sustainBins}+ (queue ${sustainQueue}+ a lane, signals q R / 2 up to ${signalCap}, the way on below ${sustainRoom}); junctions ${junctionsFile ?? 'none: generic'}; floors from ${files.length} references and ${floorFiles.length} propagation runs; generic a lane ${JSON.stringify(exitGeneric)} (signal, other)`,
  );
  for (const [key, perLane] of [...groups].sort((a, b) => a[0].localeCompare(b[0])))
    log(
      `  ${key}: ${perLane.length} roads, rate a lane quartiles ${[0.25, 0.5, 0.75].map((q) => Math.round(quantile(perLane, q))).join(' / ')}`,
    );
  const ratio = new Map<Kind, number[]>();
  for (let r = 0; r < roadCount; r++)
    if (own.bins[r]! >= sustainBins && sourceOf[r]!.junction > 0) {
      const kind = sourceOf[r]!.kind;
      if (!ratio.has(kind)) ratio.set(kind, []);
      ratio.get(kind)!.push(own.vph[r]! / sourceOf[r]!.junction);
    }
  for (const [kind, values] of ratio)
    log(
      `  ${kind}: saturated rate over the flooded junction's, ${values.length} roads, quartiles ${[0.25, 0.5, 0.75].map((q) => quantile(values, q).toFixed(2)).join(' / ')}`,
    );
}
if (compareFile) {
  // Each road's rate against an earlier calibration's entry (exit roads without one: its generic
  // rate a lane by the control at its end), weighted by the road's flow 07:30 to 08:30; and the
  // queue tier's rate (the earlier one times `queueDischarge` 0.8 on a cell's road, now 1).
  const before = JSON.parse(readFileSync(compareFile, 'utf8')) as CellsCalibration;
  const old = new Map(before.discharge!.roads.map((r, i) => [r, before.discharge!.vph[i]!]));
  const generic = before.discharge!.generic;
  const isSignal = (r: number) => compiled.nodes[compiled.roads[r]!.to]?.control === 'signal';
  type Sum = {
    roads: number;
    up: number;
    down: number;
    flow: number;
    upFlow: number;
    downFlow: number;
    ratio: number;
  };
  const sums = new Map<string, Sum>();
  const add = (key: string, was: number, now: number, w: number) => {
    const sum = sums.get(key) ?? {
      roads: 0,
      up: 0,
      down: 0,
      flow: 0,
      upFlow: 0,
      downFlow: 0,
      ratio: 0,
    };
    sum.roads++;
    sum.flow += w;
    sum.ratio += w * Math.log(now / was);
    if (now > was * 1.005) {
      sum.up++;
      sum.upFlow += w;
    } else if (now < was * 0.995) {
      sum.down++;
      sum.downFlow += w;
    }
    sums.set(key, sum);
  };
  for (let r = 0; r < roadCount; r++) {
    const exit = cut[r] && tiers.cellOfRoad[r]! >= 0;
    const had = old.get(r);
    const now = exitVph[r]!;
    const w = busyFlow[r]!;
    if (exit) {
      const was = had ?? generic[isSignal(r) ? 0 : 1] * lanesOf(r);
      add('exits', was, now, w);
      add(`exits, ${sourceOf[r]!.kind}`, was, now, w);
      add(`exits, ${sourceOf[r]!.source}`, was, now, w);
    }
    if (had !== undefined) {
      const share = tiers.cellOfRoad[r]! < 0 ? 1 : 0.8;
      add(
        `queue tier (fitted before), ${tiers.cellOfRoad[r]! < 0 ? 'corridor' : 'cell roads'}`,
        had * share,
        now,
        w,
      );
    }
  }
  for (const [key, sum] of [...sums].sort((a, b) => a[0].localeCompare(b[0])))
    log(
      `against ${compareFile} (${key}): ${sum.roads} roads, ${sum.up} up (${((100 * sum.upFlow) / sum.flow).toFixed(0)} % of their flow), ${sum.down} down (${((100 * sum.downFlow) / sum.flow).toFixed(0)} %); new over old, flow-weighted geometric mean ${Math.exp(sum.ratio / sum.flow).toFixed(2)}`,
    );
}
for (const id of showRoads) {
  const r = compiled.index.road.get(id as never);
  if (r === undefined) continue;
  let was = '';
  if (compareFile) {
    const before = JSON.parse(readFileSync(compareFile, 'utf8')) as CellsCalibration;
    const i = before.discharge!.roads.indexOf(r);
    was = `, before ${i < 0 ? `generic ${before.discharge!.generic.join('/')} a lane` : before.discharge!.vph[i]}/h`;
  }
  log(
    `road ${id} (${r}, cell ${tiers.cellOfRoad[r]}, ${lanesOf(r)} lane(s), exit ${!!cut[r]}, red ${Number.isNaN(redS[r]!) ? '-' : Math.round(redS[r]!)} s): ${JSON.stringify(sourceOf[r])}, saturated bins ${own.bins[r]}${own.bins[r]! ? ` at ${Math.round(own.vph[r]!)}/h` : ''}, flow 07:30-08:30 ${Math.round(busyFlow[r]!)}/h, most in 15 min ${Math.round(floor[r]!)}/h (references), ${Math.round(floorFromRuns[r]!)}/h (propagation runs), rate ${exitVph[r]}/h${was}`,
  );
}
if (checkFiles.length) {
  // Fitted on --reference, checked on --check: each road with --sustain-bins saturated bins in both.
  const check = saturated(checkFiles.map(binsOf5Min));
  for (const [name, only] of [
    ['all roads', () => true],
    ['signals', (r: number) => !Number.isNaN(redS[r]!)],
    ['exit roads', (r: number) => !!cut[r] && tiers.cellOfRoad[r]! >= 0],
  ] as const) {
    const errors: number[] = [];
    for (let r = 0; r < roadCount; r++) {
      if (!only(r) || own.bins[r]! < sustainBins || check.bins[r]! < sustainBins) continue;
      errors.push(own.vph[r]! / check.vph[r]! - 1);
    }
    const pct = (values: number[], q: number) => (100 * quantile(values, q)).toFixed(1);
    const within = (x: number) =>
      ((100 * errors.filter((e) => Math.abs(e) <= x).length) / errors.length).toFixed(0);
    log(
      `check ${checkFiles.join(',')} (${name}): ${errors.length} roads saturated in both; fitted / checked - 1: 5, 25, 50, 75, 95 % quantiles ${[0.05, 0.25, 0.5, 0.75, 0.95].map((q) => pct(errors, q)).join(' / ')} %; |error| median ${pct(errors.map(Math.abs), 0.5)} %, within 10 % ${within(0.1)} %, within 20 % ${within(0.2)} %, within 50 % ${within(0.5)} %`,
    );
  }
}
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
