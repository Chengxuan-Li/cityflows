import { readFileSync } from 'node:fs';
import process from 'node:process';
import { FROM_DEPARTURE, ROW, TO_ARRIVAL, ENDED_OTHERWISE } from './cells-trace';

// Traffic cells, the saved-data check after step 3 (note 12.5, part 1): where the cars are that a
// cells run completes and the reference does not. From two runs' traces (`sim-speed.ts --trace
// --accuracy`), no simulation:
// - the trips that end in the given cells in the run (a crossing there with TO_ARRIVAL) and have not
//   arrived by the end in the reference; for each, where the reference has it at the end: not yet
//   departed (its origin), or in the cell after its last finished crossing. The trace writes a
//   crossing only when it ends, so that cell is the one the run's path takes next (the reference's
//   finished crossings checked to be the start of the run's path; where they are not, the cell is
//   unknown), and the corridor layer is "cell" -1;
// - the destination cells: how long the cars stay in the crossing that ends their trip there
//   (time over free-flow time) against the cars passing through, by quarter hour (a car searching
//   for parking stays in its last crossing; parking search itself is not logged);
// - the gap in cars on the road at the end, by cell and tier (the run's `cellTier`: micro, queue
//   ring, cell; the corridor's queue roads apart), from the last 5-minute bin's accumulation.
// Usage: node --experimental-strip-types --import ./bench/register.ts bench/cells-missing.ts --reference r.accuracy.json
//   --run c.accuracy.json [--cells 69,82]
const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const cells = (option('cells') ?? '69,82').split(',').map(Number);
interface Trace {
  startH: number;
  untilH: number;
  cellCount: number;
  cellTier?: number[];
  trips: [number | null, number | null, number][];
  accumulationBy5Min: Record<string, number[]>;
  rows: Float32Array;
}
function load(file: string): Trace {
  const accuracy = JSON.parse(readFileSync(file, 'utf8')) as Omit<Trace, 'rows'>;
  const bytes = readFileSync(`${file}.crossings.f32`);
  return { ...accuracy, rows: new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4) };
}
const reference = load(option('reference')!);
const run = load(option('run')!);
const endS = (reference.untilH - reference.startH) * 3600;
const t0 = reference.startH * 3600;

/** Each trip's finished crossings in order: cell, in, out, free-flow time, flags. */
function paths(trace: Trace) {
  const byTrip = new Map<number, [number, number, number, number, number][]>();
  for (let at = 0; at < trace.rows.length; at += ROW) {
    const id = trace.rows[at]!;
    let list = byTrip.get(id);
    if (!list) byTrip.set(id, (list = []));
    list.push([
      trace.rows[at + 1]!,
      trace.rows[at + 2]!,
      trace.rows[at + 3]!,
      trace.rows[at + 4]!,
      trace.rows[at + 6]!,
    ]);
  }
  for (const list of byTrip.values()) list.sort((a, b) => a[1] - b[1]);
  return byTrip;
}
const refPaths = paths(reference);
const runPaths = paths(run);
const name = (c: number) => (c < 0 ? 'corridor' : `cell ${c}`);

// 1. The trips the run ends in `cells` and the reference has not ended.
const where = new Map<string, number>();
const byTier = new Map<string, number>();
let pathDiffers = 0;
/** For the cars off the run's path: the last cell the reference finished. */
const offPath = new Map<number, number>();
const tierName = (c: number) =>
  c < 0
    ? 'corridor (queue roads)'
    : (['micro cells', 'queue-ring cells', 'coarse cells'][run.cellTier?.[c] ?? 2] ?? 'cells');
const sinceS: number[] = [];
let count = 0;
let destinationCount = 0;
for (const [id, list] of runPaths) {
  const last = list.at(-1)!;
  if (!(last[4] & TO_ARRIVAL) || !cells.includes(last[0])) continue;
  if (reference.trips[id]?.[1] !== null) continue;
  count++;
  let at: string;
  const departed = reference.trips[id]?.[0];
  const mine = refPaths.get(id) ?? [];
  if (departed === null || departed === undefined) at = 'not departed (origin)';
  else if (!mine.length) at = `first cell, ${name(list[0]![0])} (no crossing finished)`;
  else {
    // The cell after the last one the reference finished, on the run's path (its last visit there):
    // the reference's path may differ before it.
    const lastCell = mine.at(-1)![0];
    let k = -1;
    for (let i = list.length - 1; i >= 0; i--)
      if (list[i]![0] === lastCell) {
        k = i;
        break;
      }
    const prefix = mine.every((crossing, i) => list[i]?.[0] === crossing[0]);
    if (k < 0) {
      at = "unknown (its last cell is not on the run's path)";
      offPath.set(lastCell, (offPath.get(lastCell) ?? 0) + 1);
    } else {
      const next = list[k + 1]?.[0];
      at = next === undefined ? "unknown (past the run's path)" : name(next);
      if (next !== undefined && k + 1 === list.length - 1) {
        at += ', its destination cell';
        destinationCount++;
        sinceS.push(endS - mine.at(-1)![2]);
      }
      if (!prefix) pathDiffers++;
      const tier = next === undefined ? 'unknown' : tierName(next);
      byTier.set(tier, (byTier.get(tier) ?? 0) + 1);
    }
  }
  where.set(at, (where.get(at) ?? 0) + 1);
}
const quantile = (values: number[], q: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.round((sorted.length - 1) * q)]! : NaN;
};
console.log(
  `Trips the run ends in ${cells.map(name).join(' and ')} that the reference has not ended by ${reference.untilH}:00: ${count}. Where the reference has them then:`,
);
for (const [at, n] of [...where].sort((a, b) => b[1] - a[1]))
  console.log(`  ${at}: ${n} (${((100 * n) / count).toFixed(1)} %)`);
console.log(
  `  by the run's tier of that cell: ${[...byTier].map(([t, n]) => `${t} ${n}`).join(', ')}; the reference's finished crossings differ from the start of the run's path for ${pathDiffers}`,
);
console.log(
  `  off the run's path, the last cell they finished: ${[...offPath]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([c, n]) => `${name(c)} ${n}`)
    .join(', ')}`,
);
console.log(
  `  in their destination cell: ${destinationCount}, there for ${[0.25, 0.5, 0.75].map((q) => Math.round(quantile(sinceS, q) / 60)).join(' / ')} minutes (quartiles)`,
);

// 2. The destination cells: the last crossing (ending the trip) against through crossings.
for (const c of cells)
  for (const [label, trace] of [
    ['reference', reference],
    ['run', run],
  ] as const) {
    const sums = Array.from({ length: 8 }, () => ({
      endT: 0,
      endFF: 0,
      n: 0,
      thruT: 0,
      thruFF: 0,
    }));
    for (let at = 0; at < trace.rows.length; at += ROW) {
      if (trace.rows[at + 1] !== c) continue;
      const q = Math.floor(trace.rows[at + 2]! / 900);
      if (q < 0 || q >= 8) continue;
      const flags = trace.rows[at + 6]!;
      const t = trace.rows[at + 3]! - trace.rows[at + 2]!;
      const ff = trace.rows[at + 4]!;
      if (flags & TO_ARRIVAL && !(flags & FROM_DEPARTURE)) {
        sums[q]!.endT += t;
        sums[q]!.endFF += ff;
        sums[q]!.n++;
      } else if (!(flags & (TO_ARRIVAL | FROM_DEPARTURE | ENDED_OTHERWISE))) {
        sums[q]!.thruT += t;
        sums[q]!.thruFF += ff;
      }
    }
    console.log(
      `${name(c)}, ${label}: by quarter hour of entry from 07:00, crossings ending a trip (count, time over free flow) | through crossings' time over free flow: ${sums
        .map(
          (s) =>
            `${s.n} ${(s.endT / Math.max(1, s.endFF)).toFixed(2)} | ${(s.thruT / Math.max(1, s.thruFF)).toFixed(2)}`,
        )
        .join(';  ')}`,
    );
  }

// 3. The gap at the end by tier and cell. The trace's accumulation is each 5-minute bin's mean, and
// every car on the road is in one slot (a cell, or the corridor at the last index; no road is in
// two). The last bin's mean is the count at 08:57:30 while the roads empty fast, so the count at
// the end is taken as the last mean plus half the change from the bin before (a straight line
// through the two bins' middles); its total is checked against the trips departed and not arrived.
const endCounts = (trace: Trace) => {
  const keys = Object.keys(trace.accumulationBy5Min).sort((a, b) => +a - +b);
  const last = trace.accumulationBy5Min[keys.at(-1)!]!;
  const before = trace.accumulationBy5Min[keys.at(-2)!]!;
  return { mean: last, end: last.map((m, c) => Math.max(0, m + (m - before[c]!) / 2)) };
};
const refCounts = endCounts(reference);
const runCounts = endCounts(run);
const onRoad = (trace: Trace) =>
  trace.trips.filter(([d, a]) => d !== null && d <= t0 + endS && (a === null || a > t0 + endS))
    .length;
const tiers = new Map<string, number[]>();
const gaps: [number, number][] = [];
for (let c = 0; c <= reference.cellCount; c++) {
  const tier = tierName(c === reference.cellCount ? -1 : c);
  const sum = tiers.get(tier) ?? [0, 0, 0, 0];
  sum[0]! += refCounts.mean[c]!;
  sum[1]! += runCounts.mean[c]!;
  sum[2]! += refCounts.end[c]!;
  sum[3]! += runCounts.end[c]!;
  tiers.set(tier, sum);
  gaps.push([c, refCounts.end[c]! - runCounts.end[c]!]);
}
const total = (values: number[]) => Math.round(values.reduce((a, b) => a + b, 0));
console.log(
  `Cars on the road at the end (trips departed, not arrived): reference ${onRoad(reference)}, run ${onRoad(run)}; on the cells' and the corridor's roads, the last bin's mean: reference ${total(refCounts.mean)}, run ${total(runCounts.mean)}; at the end (extrapolated half a bin): reference ${total(refCounts.end)}, run ${total(runCounts.end)}`,
);
for (const [tier, [a, b, c, d]] of tiers)
  console.log(
    `  ${tier}: the last bin's mean, reference ${Math.round(a!)}, run ${Math.round(b!)}; at the end, reference ${Math.round(c!)}, run ${Math.round(d!)}, gap ${Math.round(c! - d!)}`,
  );
console.log(
  `  largest gaps at the end: ${gaps
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([c, g]) => `${c === reference.cellCount ? 'corridor' : c} ${Math.round(g)}`)
    .join(', ')}`,
);
