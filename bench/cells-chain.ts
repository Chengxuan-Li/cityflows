import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { gunzipSync } from 'node:zlib';
import type { CellsCalibration } from '../src/sim/cells';
import { MESO_SPACING_M } from '../src/sim/meso';
import { ENDED_OTHERWISE, FROM_DEPARTURE, ROW, TO_ARRIVAL } from './cells-trace';

// Traffic cells, note 12.6: spillback between coarse cells, tested offline on a chain of cells (no
// simulation of the city; the bench only, the simulator never replays recordings).
//
// The mechanism: a cell takes cars in at its supply, sigma(n) = A max(floor, 1 - n / (xj storage))
// cars every 5 minutes, n the cars it holds; a car its supply cannot take waits at the end of its
// way out of the cell before, and counts there; a car from outside the chain waits outside it. A
// is the most the cell took in 5 minutes in the fit references; xj, the share of its storage at
// which it takes none, is fitted on the bins in which cars waited to enter it: those in which the
// stopped cars near the ends of its entry roads (the roads of other cells and the corridor that
// lead into it) were at least twice their mean of 07:00 to 07:30 and at least 10. In those bins the
// entries are the supply (elsewhere they are the demand); entries = the change in cars held + the
// crossings ended - the trips that began in the cell, so the crossings still open at 09:00 need no
// guess. 1 - entries / A over n / storage, least squares through the origin, gives 1 / xj; a cell
// with fewer than 6 such bins takes the median xj of those fitted. `floor` (default 0.05) lets a
// full cell still take a car now and then, which is what releases a loop of full cells (--loop).
//
// The chain runs on a test reference's saved trips: each car comes into the chain when the
// reference has it come in (its crossing before ended then, or it departed then), and goes on along
// its path: its finished crossings in the reference, then (for a trip still on the road at 09:00)
// the rest of its path in --paths (other runs of the same seed and demand, the first that goes past
// the last cell the reference finished: the cells after it, with their free-flow times; with none,
// a walk on the reference's cells from it). In each cell of the chain the model
// is src/sim/cells.ts': the records go on at 1 / g(n), n set every 5 s, g --calibration's table
// (on the records: the cars held times the cell's share of through cars), a due record ends its trip
// or joins its way out's FIFO, which lets cars out at the way's rate (the exit roads' --calibration
// rates summed, 60 s banked). Versions: B, any cell takes every car; S, the supply above. Each cell's
// cars held and outflow by quarter hour against the test reference.
//
// Usage: node --experimental-strip-types --import ./bench/register.ts bench/cells-chain.ts
//   --fit a,b --test c --paths p.accuracy.json --calibration cal.json --chain 82,81,79
//   [--single 30,19] [--floor 0.05] [--xj-scale 1] [--out result.json] [--loop]
const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const list = (name: string) => (option(name) ?? '').split(',').filter(Boolean);
const log = (line: string) => console.info(line);
const BIN_S = 300;
const CLOCK_S = 5;
const BURST_S = 60;
const FLOOR = Number(option('floor') ?? 0.05);
const MIN_BINS = 6;

const index = JSON.parse(
  gunzipSync(readFileSync('fixtures/projects/luebeck-region/cells/index.json.gz')).toString(),
) as {
  roads: Record<string, Record<string, number[]>>;
};
const lanes = index.roads.lanes!.$i32!;
const lengthM = index.roads.lengthM!.$f64!;
const edgeStart = index.roads.edgeStart!.$i32!;
const edgeTo = index.roads.edgeTo!.$i32!;
const roadCount = lanes.length;
const calibration = JSON.parse(readFileSync(option('calibration')!, 'utf8')) as CellsCalibration;
const vph = new Float64Array(roadCount);
calibration.discharge!.roads.forEach((r, i) => (vph[r] = calibration.discharge!.vph[i]!));
const [, otherVph] = calibration.discharge!.generic;
for (let r = 0; r < roadCount; r++) if (!vph[r]) vph[r] = otherVph * Math.max(1, lanes[r]!);

interface Reference {
  name: string;
  cellCount: number;
  cellOfRoad: number[];
  startH: number;
  trips: [number | null, number | null, number][];
  held: number[][];
  through: number[][];
  queues: Record<string, number>[];
  rows: Float32Array;
}
function load(file: string): Reference {
  const a = JSON.parse(readFileSync(file, 'utf8')) as {
    cellCount: number;
    cellOfRoad: number[];
    startH: number;
    trips: [number | null, number | null, number][];
    accumulationBy5Min: Record<string, number[]>;
    throughBy5Min: Record<string, number[]>;
    queuesBy5Min: Record<string, Record<string, number>>;
  };
  const keys = Object.keys(a.accumulationBy5Min).sort((x, y) => +x - +y);
  const bytes = readFileSync(`${file}.crossings.f32`);
  return {
    name: file.replace(/^.*[\\/]/, '').replace('.accuracy.json', ''),
    cellCount: a.cellCount,
    cellOfRoad: a.cellOfRoad,
    startH: a.startH,
    trips: a.trips,
    held: keys.map((k) => a.accumulationBy5Min[k]!),
    through: keys.map((k) => a.throughBy5Min[k]!),
    queues: keys.map((k) => a.queuesBy5Min[k] ?? {}),
    rows: new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4),
  };
}
const fits = list('fit').map(load);
const test = load(option('test')!);
const pathsRuns = list('paths').map(load);
const { cellCount, cellOfRoad } = test;
const BINS = test.held.length;
const endS = BINS * BIN_S;

const laneM = new Float64Array(cellCount);
for (let r = 0; r < roadCount; r++)
  if (cellOfRoad[r]! >= 0) laneM[cellOfRoad[r]!]! += lanes[r]! * lengthM[r]!;
const storage = Float64Array.from(laneM, (m) => Math.max(1, m / MESO_SPACING_M));
/** Each cell's entry roads (another cell's or the corridor's roads leading into it) and its ways
 * out: the rate (veh/h) of its roads leading into each other cell (-1: the corridor). */
const entryRoads: number[][] = Array.from({ length: cellCount }, () => []);
const wayVph: Map<number, number>[] = Array.from({ length: cellCount }, () => new Map());
for (let r = 0; r < roadCount; r++) {
  const c = cellOfRoad[r]!;
  const into = new Set<number>();
  for (let e = edgeStart[r]!; e < edgeStart[r + 1]!; e++) {
    const d = cellOfRoad[edgeTo[e]!]!;
    if (d !== c) into.add(d);
  }
  for (const d of into) {
    if (d >= 0) entryRoads[d]!.push(r);
    if (c >= 0) wayVph[c]!.set(d, (wayVph[c]!.get(d) ?? 0) + vph[r]!);
  }
}

// Each cell's share of through cars (g's tables are on the records) and its g.
const throughShare = new Float64Array(cellCount).fill(1);
{
  const held = new Float64Array(cellCount);
  const through = new Float64Array(cellCount);
  for (const ref of fits)
    for (let k = 0; k < BINS; k++)
      for (let c = 0; c < cellCount; c++) {
        held[c]! += ref.held[k]![c]!;
        through[c]! += ref.through[k]![c]!;
      }
  for (let c = 0; c < cellCount; c++) if (held[c]! > 0) throughShare[c] = through[c]! / held[c]!;
}
function g(c: number, held: number) {
  const n = held * throughShare[c]!;
  const table = calibration.g[c];
  const { g0, a, b } = calibration.generic;
  if (!table) return g0 * (1 + a * (n / storage[c]!) ** b);
  const [at, values] = table;
  if (n <= at[0]!) return values[0]!;
  for (let i = 1; i < at.length; i++)
    if (n <= at[i]!)
      return (
        values[i - 1]! + ((values[i]! - values[i - 1]!) * (n - at[i - 1]!)) / (at[i]! - at[i - 1]!)
      );
  return values.at(-1)!;
}

// The supply fit.
interface Bins {
  held: number[];
  outflow: number[];
  entries: number[];
  waiting: boolean[];
  queued: number[];
}
function binsOf(ref: Reference): Bins[] {
  const outflow = Array.from({ length: cellCount }, () => new Float64Array(BINS));
  const departures = Array.from({ length: cellCount }, () => new Float64Array(BINS));
  for (let at = 0; at < ref.rows.length; at += ROW) {
    const c = ref.rows[at + 1]!;
    if (c < 0) continue;
    const k = Math.min(BINS - 1, Math.floor(ref.rows[at + 3]! / BIN_S));
    if (k >= 0) outflow[c]![k]!++;
    if (ref.rows[at + 6]! & FROM_DEPARTURE) {
      const d = Math.min(BINS - 1, Math.max(0, Math.floor(ref.rows[at + 2]! / BIN_S)));
      departures[c]![d]!++;
    }
  }
  return Array.from({ length: cellCount }, (_, c) => {
    const held = ref.held.map((h) => h[c]!);
    const edge = (k: number) =>
      k === 0
        ? held[0]!
        : k === BINS
          ? held[BINS - 1]! + (held[BINS - 1]! - held[BINS - 2]!) / 2
          : (held[k - 1]! + held[k]!) / 2;
    const queued = ref.queues.map((q) => entryRoads[c]!.reduce((s, r) => s + (q[r] ?? 0), 0));
    const base = queued.slice(0, 6).reduce((s, v) => s + v, 0) / 6;
    return {
      held,
      outflow: Array.from(outflow[c]!),
      entries: held.map((_, k) =>
        Math.max(0, edge(k + 1) - edge(k) + outflow[c]![k]! - departures[c]![k]!),
      ),
      waiting: queued.map((q) => q >= Math.max(10, 2 * base)),
      queued,
    };
  });
}
const fitBins = fits.map(binsOf);
const testBins = binsOf(test);
const peak = new Float64Array(cellCount);
const xj = new Float64Array(cellCount).fill(NaN);
const waitingBins = new Int32Array(cellCount);
for (let c = 0; c < cellCount; c++) {
  peak[c] = Math.max(1, ...fitBins.flatMap((bins) => bins[c]!.entries));
  let sxx = 0;
  let sxy = 0;
  for (const bins of fitBins)
    bins[c]!.held.forEach((held, k) => {
      if (!bins[c]!.waiting[k]) return;
      const x = held / storage[c]!;
      sxx += x * x;
      sxy += x * (1 - bins[c]!.entries[k]! / peak[c]!);
      waitingBins[c]!++;
    });
  if (waitingBins[c]! >= MIN_BINS && sxy > 0) xj[c] = sxx / sxy;
}
const fitted = [...xj].filter(Number.isFinite).sort((a, b) => a - b);
const medianXj = fitted[Math.floor(fitted.length / 2)]!;
log(
  `supply: xj fitted for ${fitted.length} cells (6+ bins with cars waiting to enter), quartiles ${[0.25, 0.5, 0.75].map((q) => fitted[Math.floor((fitted.length - 1) * q)]!.toFixed(3)).join(' / ')}; the others take ${medianXj.toFixed(3)}; floor ${FLOOR}`,
);
// --xj-scale: a sensitivity only (the fitted xj times it), not a fit.
const xjScale = Number(option('xj-scale') ?? 1);
const xjOf = (c: number) => xjScale * (Number.isFinite(xj[c]!) ? xj[c]! : medianXj);
const supply = (c: number, held: number) =>
  peak[c]! * Math.max(FLOOR, 1 - held / (xjOf(c) * storage[c]!));

// The test trips' paths: [cell, entered (s from the start; NaN unknown), free-flow time, ends].
type Segment = [cell: number, inS: number, ff: number, ends: boolean];
function rowsByTrip(ref: Reference) {
  const byTrip = new Map<number, number[]>();
  for (let at = 0; at < ref.rows.length; at += ROW) {
    const id = ref.rows[at]!;
    const list = byTrip.get(id) ?? [];
    list.push(at);
    byTrip.set(id, list);
  }
  for (const list of byTrip.values()) list.sort((a, b) => ref.rows[a + 2]! - ref.rows[b + 2]!);
  return byTrip;
}
const testRows = rowsByTrip(test);
const pathRows = pathsRuns.map(rowsByTrip);
const t0 = test.startH * 3600;
let imputed = 0;
let walked = 0;
// For a trip no run of --paths takes past its last cell: a walk on the test reference's cells,
// each step the next cell as the finished crossings out of the cell went (or the trip's end, as
// often as crossings of the cell ended a trip), its free-flow time one of that cell's crossings'.
const walk = (() => {
  const R = test.rows;
  const nexts = Array.from({ length: cellCount + 1 }, () => [] as number[]);
  const ffs = Array.from({ length: cellCount + 1 }, () => [] as number[]);
  const slot = (c: number) => (c < 0 ? cellCount : c);
  for (const rows of testRows.values())
    rows.forEach((at, i) => {
      const c = R[at + 1]!;
      ffs[slot(c)]!.push(R[at + 4]!);
      if (R[at + 6]! & (TO_ARRIVAL | ENDED_OTHERWISE)) nexts[slot(c)]!.push(-9);
      else if (i + 1 < rows.length) nexts[slot(c)]!.push(R[rows[i + 1]! + 1]!);
    });
  let seed = 12345;
  const random = () => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return seed / 4294967296;
  };
  const pick = (values: number[]) => values[Math.floor(random() * values.length)]!;
  return (from: number, enteredS: number): Segment[] => {
    const out: Segment[] = [];
    let c = from;
    for (let step = 0; step < 30; step++) {
      const options = nexts[slot(c)]!;
      if (!options.length) break;
      const d = pick(options);
      if (d === -9) {
        if (out.length) out.at(-1)![3] = true;
        break;
      }
      const ff = ffs[slot(d)]!.length ? pick(ffs[slot(d)]!) : 60;
      out.push([d, step === 0 ? enteredS : NaN, ff, false]);
      c = d;
    }
    if (out.length) out.at(-1)![3] = true;
    return out;
  };
})();
let unplaced = 0;
function pathOf(id: number): Segment[] {
  const R = test.rows;
  const own = testRows.get(id) ?? [];
  const path: Segment[] = own.map((at) => [
    R[at + 1]!,
    R[at + 2]!,
    R[at + 4]!,
    !!(R[at + 6]! & (TO_ARRIVAL | ENDED_OTHERWISE)),
  ]);
  if (path.at(-1)?.[3]) return path;
  const [departed, arrived] = test.trips[id] ?? [null, null];
  if (departed === null || departed - t0 > endS || (arrived !== null && arrived - t0 <= endS))
    return path;
  // On the road at the end: the rest of its path from the first other run that has gone past the
  // last cell the reference finished (or, with none finished, from its first cell).
  let enteredS = departed - t0;
  let lastCell: number | undefined;
  if (own.length) {
    const last = own.at(-1)!;
    lastCell = R[last + 1]!;
    enteredS = R[last + 3]!;
  }
  for (const [r, run] of pathsRuns.entries()) {
    const rows = pathRows[r]!.get(id) ?? [];
    let from = lastCell === undefined ? 0 : -1;
    if (lastCell !== undefined)
      for (let i = rows.length - 1; i >= 0; i--)
        if (run.rows[rows[i]! + 1] === lastCell) {
          from = i + 1;
          break;
        }
    if (from < 0 || from >= rows.length) continue;
    const P = run.rows;
    imputed++;
    rows
      .slice(from)
      .forEach((at, i) =>
        path.push([
          P[at + 1]!,
          i === 0 ? enteredS : NaN,
          P[at + 4]!,
          !!(P[at + 6]! & (TO_ARRIVAL | ENDED_OTHERWISE)),
        ]),
      );
    return path;
  }
  if (lastCell === undefined) {
    unplaced++;
    return path;
  }
  walked++;
  path.push(...walk(lastCell, enteredS));
  return path;
}
const paths = test.trips.map((_, id) => pathOf(id));
log(
  `test paths: of the trips on the road at the end, ${imputed} go on along --paths, ${walked} by the walk on the reference's cells, ${unplaced} cannot (no crossing finished and none in --paths; left out)`,
);

// The chain's run.
interface Car {
  /** The path's segments from this car's first cell in the chain. */
  path: Segment[];
  step: number;
  readyS: number;
  /** Its trip begins in the chain. */
  departure: boolean;
}
function run(chain: number[], version: 'B' | 'S', arrivalsOf: () => { at: number; car: Car }[]) {
  const inChain = new Map(chain.map((c, i) => [c, i]));
  const count = new Float64Array(chain.length);
  const progress = new Float64Array(chain.length);
  const rate = new Float64Array(chain.length).fill(1);
  const credit = new Float64Array(chain.length);
  const pending: { car: Car; target: number }[][] = chain.map(() => []);
  const ways: Map<number, { dischargeS: number; inHand: number; fifo: Car[] }>[] = chain.map(
    (c) => {
      const out = new Map<number, { dischargeS: number; inHand: number; fifo: Car[] }>();
      for (const [d, v] of wayVph[c]!)
        out.set(d, { dischargeS: 3600 / Math.max(1, v), inHand: BURST_S, fifo: [] });
      return out;
    },
  );
  const outside: Car[][] = chain.map(() => []);
  const heldSum = chain.map(() => new Float64Array(BINS));
  const outflow = chain.map(() => new Float64Array(BINS));
  const arrivals = arrivalsOf().sort((a, b) => a.at - b.at);
  let next = 0;
  let heldBack = 0;
  const enter = (i: number, car: Car) => {
    count[i]!++;
    pending[i]!.push({ car, target: progress[i]! + car.path[car.step]![2] });
  };
  const leave = (i: number, k: number) => {
    count[i]!--;
    outflow[i]![k]!++;
  };
  for (let t = 0; t < endS; t++) {
    const k = Math.floor(t / BIN_S);
    while (next < arrivals.length && arrivals[next]!.at < t + 1) {
      const { car } = arrivals[next++]!;
      const i = inChain.get(car.path[car.step]![0])!;
      // A trip that begins in the cell starts there; a car from outside waits for its supply.
      if (car.departure) enter(i, car);
      else outside[i]!.push(car);
    }
    if (t % CLOCK_S === 0)
      chain.forEach((c, i) => {
        rate[i] = 1 / g(c, count[i]!);
        const perS = supply(c, count[i]!) / BIN_S;
        credit[i] = version === 'B' ? Infinity : Math.min(Math.max(1, perS * BURST_S), credit[i]!);
      });
    chain.forEach((c, i) => {
      progress[i]! += rate[i]!;
      if (version === 'S') credit[i]! += supply(c, count[i]!) / BIN_S;
      const list = pending[i]!;
      for (let j = list.length - 1; j >= 0; j--) {
        if (list[j]!.target > progress[i]!) continue;
        const { car } = list[j]!;
        list.splice(j, 1);
        const segment = car.path[car.step]!;
        const after = car.path[car.step + 1];
        if (segment[3] || !after) {
          leave(i, k);
          continue;
        }
        car.readyS = t;
        const way = ways[i]!.get(after[0]) ?? [...ways[i]!.values()][0];
        if (way) way.fifo.push(car);
        else leave(i, k);
      }
    });
    // The ways out and the waiting outside, oldest first, each while its rate and the receiving
    // cell's supply allow.
    for (const cellWays of ways)
      for (const way of cellWays.values())
        way.inHand = Math.min(way.inHand + 1, Math.max(way.dischargeS, BURST_S));
    let moved = true;
    while (moved) {
      moved = false;
      const heads: {
        readyS: number;
        from: number;
        way?: { dischargeS: number; inHand: number; fifo: Car[] };
      }[] = [];
      ways.forEach((cellWays, i) => {
        for (const way of cellWays.values())
          if (way.fifo.length && way.inHand >= way.dischargeS)
            heads.push({ readyS: way.fifo[0]!.readyS, from: i, way });
      });
      outside.forEach((queue, i) => {
        if (queue.length) heads.push({ readyS: queue[0]!.readyS, from: -1 - i });
      });
      heads.sort((a, b) => a.readyS - b.readyS);
      for (const head of heads) {
        const car = head.way ? head.way.fifo[0]! : outside[-1 - head.from]![0]!;
        const to = head.way ? car.path[car.step + 1]![0] : car.path[car.step]![0];
        const j = inChain.get(to);
        if (j !== undefined && credit[j]! < 1) continue;
        if (head.way) {
          head.way.fifo.shift();
          head.way.inHand -= head.way.dischargeS;
          leave(head.from, k);
          car.step++;
        } else outside[-1 - head.from]!.shift();
        if (j !== undefined) {
          credit[j]!--;
          enter(j, car);
        }
        moved = true;
      }
    }
    chain.forEach((_, i) => (heldSum[i]![k]! += count[i]!));
    if (t === endS - 1) heldBack = outside.reduce((s, q) => s + q.length, 0);
  }
  return {
    held: heldSum.map((sum) => Array.from(sum, (s) => s / BIN_S)),
    outflow: outflow.map((o) => Array.from(o)),
    heldBack,
  };
}

/** The test trips' cars into the chain: each run of segments in it that the reference starts. */
function arrivalsInto(chain: number[]) {
  const set = new Set(chain);
  return () => {
    const out: { at: number; car: Car }[] = [];
    paths.forEach((path) => {
      for (let s = 0; s < path.length; s++) {
        if (!set.has(path[s]![0]) || (s > 0 && set.has(path[s - 1]![0]))) continue;
        const at = path[s]![1];
        if (!Number.isFinite(at)) break;
        const car = { path: path.slice(s), step: 0, readyS: at, departure: s === 0 };
        out.push({ at, car });
      }
    });
    return out;
  };
}

const quarter = (values: number[], mean: boolean) =>
  Array.from({ length: Math.floor(values.length / 3) }, (_, q) => {
    const s = values[3 * q]! + values[3 * q + 1]! + values[3 * q + 2]!;
    return mean ? s / 3 : s;
  });
const results: Record<string, unknown> = {};
function report(label: string, chain: number[]) {
  const arrivals = arrivalsInto(chain);
  const refHeld = chain.map((c) => quarter(testBins[c]!.held, true));
  const refOut = chain.map((c) => quarter(testBins[c]!.outflow, false));
  const lines: string[] = [];
  const summary: Record<string, number> = {};
  for (const version of ['B', 'S'] as const) {
    const out = run(chain, version, arrivals);
    const held = out.held.map((h) => quarter(h, true));
    const outQ = out.outflow.map((o) => quarter(o, false));
    chain.forEach((c, i) => {
      if (version === 'B')
        lines.push(
          `  cell ${c} (storage ${Math.round(storage[c]!)}, xj ${xjOf(c).toFixed(3)}${Number.isFinite(xj[c]!) ? '' : ' median'}, ${waitingBins[c]} bins waiting, A ${Math.round(peak[c]!)})\n    ref held ${refHeld[i]!.map(Math.round).join(' ')} | out ${refOut[i]!.join(' ')}`,
        );
      lines.push(
        `    ${version}   held ${held[i]!.map(Math.round).join(' ')} | out ${outQ[i]!.join(' ')}`,
      );
    });
    const lastRef = refHeld.reduce((s, h) => s + h.at(-1)!, 0);
    const last = held.reduce((s, h) => s + h.at(-1)!, 0);
    const meanErr =
      chain.reduce(
        (s, _, i) =>
          s +
          held[i]!.reduce((e, v, q) => e + Math.abs(v - refHeld[i]![q]!), 0) /
            held[i]!.length /
            Math.max(1, refHeld[i]!.reduce((a, b) => a + b, 0) / refHeld[i]!.length),
        0,
      ) / chain.length;
    summary[version] = last / Math.max(1, lastRef) - 1;
    lines.push(
      `  ${version}: cars held in the last quarter ${Math.round(last)} against ${Math.round(lastRef)} (${(100 * (last / Math.max(1, lastRef) - 1)).toFixed(0)} %), mean abs error by quarter ${(100 * meanErr).toFixed(0)} %, ${out.heldBack} cars waiting outside the chain at the end`,
    );
    results[`${label}:${version}`] = {
      chain,
      held,
      out: outQ,
      heldBack: out.heldBack,
      last,
      lastRef,
      meanErr,
    };
  }
  results[`${label}:ref`] = { held: refHeld, out: refOut };
  log(`${label}, ${test.name}, by quarter hour from 07:00:\n${lines.join('\n')}`);
  return summary;
}

const chain = list('chain').map(Number);
if (chain.length) report(`chain ${chain.join(',')}`, chain);
for (const c of list('single').map(Number)) report(`single ${c}`, [c]);

// A loop of three full cells (the lock's worst case): each holds the cars at which its supply is
// nothing (15 % of its storage, the floor aside), every one of them due and waiting at its way on
// to the next cell of the loop, each with one or two more cells of the loop to cross before its way
// out of it. A car that comes into a cell crosses it in 100 s and then waits at its way on, or
// leaves by its way out (free, another FIFO, as a record for another way passes one held for room).
// Without the floor no cell ever takes a car and none leaves: the loop is locked for good. With it,
// each takes a few, those due out leave, the cells fall below the full level, and the loop empties.
if (args.includes('--loop')) {
  const S = 3000;
  const full = 0.15 * S;
  const loopRun = (floor: number) => {
    const count = [full, full, full];
    const toNext = count.map((n) => Array.from({ length: n }, (_, j) => 1 + (j % 2)));
    const crossing: { i: number; doneS: number; left: number }[] = [];
    const credit = [0, 0, 0];
    const dischargeS = 3600 / 1800;
    const inHand = [BURST_S, BURST_S, BURST_S];
    const sigma = (n: number) => 150 * Math.max(floor, 1 - n / full);
    const heldByQ: string[] = [];
    let out = 0;
    for (let t = 0; t < 7200; t++) {
      for (let i = 0; i < 3; i++) {
        const perS = sigma(count[i]!) / BIN_S;
        credit[i] = Math.min(credit[i]! + perS, Math.max(1, perS * BURST_S));
        inHand[i] = Math.min(inHand[i]! + 1, BURST_S);
      }
      for (let c = crossing.length - 1; c >= 0; c--) {
        const car = crossing[c]!;
        if (car.doneS > t) continue;
        crossing.splice(c, 1);
        if (car.left === 0) {
          count[car.i]!--;
          out++;
        } else toNext[car.i]!.push(car.left);
      }
      for (let i = 0; i < 3; i++) {
        const j = (i + 1) % 3;
        while (toNext[i]!.length && inHand[i]! >= dischargeS && credit[j]! >= 1) {
          const left = toNext[i]!.shift()!;
          credit[j]!--;
          inHand[i]! -= dischargeS;
          count[i]!--;
          count[j]!++;
          crossing.push({ i: j, doneS: t + 100, left: left - 1 });
        }
      }
      if (t % 900 === 899) heldByQ.push(count.map(Math.round).join('/'));
    }
    return { heldByQ, out };
  };
  for (const floor of [0, FLOOR]) {
    const { heldByQ, out } = loopRun(floor);
    log(
      `loop of three full cells (450 cars each, all waiting for the next; supply 150 a 5 minutes, none at 15 % of storage), floor ${floor}: cars held by quarter ${heldByQ.join(', ')}; ${out} out of the loop in 2 h`,
    );
  }
}

const out = option('out');
if (out)
  writeFileSync(
    out,
    JSON.stringify({
      xj: Array.from(xj),
      medianXj,
      peak: Array.from(peak),
      // The fit references' through cars over the cars held, by cell: the engine counts a cell's
      // records, the through cars, so its supply takes xj times this (note 12.8).
      throughShare: Array.from(throughShare),
      waitingBins: Array.from(waitingBins),
      storage: Array.from(storage),
      results,
    }),
  );
