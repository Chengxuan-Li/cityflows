import { readFileSync } from 'node:fs';
import process from 'node:process';

// TASK-523 (sim speed): the far field's accuracy against the full micro run, from two
// `bench/sim-speed.ts --accuracy` files of one place and window. Trips: completions by quarter
// hour, and travel times of the trips both runs completed (mean, p50, p90, by free-flow time).
// Links: hourly passes per road, the GEH statistic on the roads with at least 50 an hour in the
// micro run. Acceptance (lead, 2026-12-13): mean travel time within 10 %, GEH below 5 on at least
// 85 % of those roads.
// Usage: node --experimental-strip-types bench/far-field-accuracy.ts <micro.json> <meso.json>

interface Accuracy {
  key: { commit: string; dirty: boolean; demand: string; trips: number };
  hashes: string[];
  farField: string;
  startH: number;
  untilH: number;
  passedByHour: Record<string, number[]>;
  trips: [departure: number | null, arrival: number | null, freeFlowS: number | null][];
}

const [microFile, mesoFile] = process.argv.slice(2);
if (!microFile || !mesoFile)
  throw new Error('Usage: far-field-accuracy.ts <micro.json> <meso.json>');
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as Accuracy;
const micro = read(microFile);
const meso = read(mesoFile);
const log = (line: string) => console.info(line);
if (micro.key.demand !== meso.key.demand || micro.startH !== meso.startH)
  throw new Error(`not the same demand and start: ${JSON.stringify([micro.key, meso.key])}`);
log(
  `micro ${micro.key.commit}${micro.key.dirty ? '+' : ''}, meso ${meso.key.commit}${meso.key.dirty ? '+' : ''}, demand ${micro.key.demand} (${micro.key.trips} trips), ${micro.startH} h to ${Math.min(micro.untilH, meso.untilH)} h`,
);
const pct = (value: number) => `${(value * 100).toFixed(1)} %`;
const quantile = (values: number[], q: number) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]! : NaN;
};
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);

// Completions by quarter hour.
log('| arrivals until | micro | meso |');
log('|---|---|---|');
for (let h = micro.startH + 0.25; h <= micro.untilH + 1e-9; h += 0.25) {
  const count = (run: Accuracy) =>
    run.trips.filter(([, arrival]) => arrival !== null && arrival <= h * 3600).length;
  log(`| ${h.toFixed(2)} h | ${count(micro)} | ${count(meso)} |`);
}

// Travel times of the trips both completed, by free-flow time.
const pairs: [micro: number, meso: number, freeFlowS: number][] = [];
for (const [i, [departure, arrival, freeFlowS]] of micro.trips.entries()) {
  const other = meso.trips[i]!;
  if (departure === null || arrival === null || other[0] === null || other[1] === null) continue;
  pairs.push([arrival - departure, other[1] - other[0], freeFlowS ?? 0]);
}
log('');
log('| free-flow time | trips | micro mean / p50 / p90 s | meso mean / p50 / p90 s | mean error |');
log('|---|---|---|---|---|');
let meanError = 0;
for (const [label, from, to] of [
  ['all', 0, Infinity],
  ['under 5 min', 0, 300],
  ['5 to 10 min', 300, 600],
  ['10 to 20 min', 600, 1200],
  ['over 20 min', 1200, Infinity],
] as const) {
  const band = pairs.filter(([, , free]) => free >= from && free < to);
  if (!band.length) continue;
  const a = band.map(([m]) => m);
  const b = band.map(([, m]) => m);
  const error = mean(b) / mean(a) - 1;
  if (label === 'all') meanError = error;
  const stats = (v: number[]) =>
    `${mean(v).toFixed(0)} / ${quantile(v, 0.5).toFixed(0)} / ${quantile(v, 0.9).toFixed(0)}`;
  log(`| ${label} | ${band.length} | ${stats(a)} | ${stats(b)} | ${pct(error)} |`);
}

// Where the completions differ: by free-flow time (either run's, for a trip only one completed).
log('');
log('| free-flow time | completed micro | completed meso | meso more |');
log('|---|---|---|---|');
for (const [label, from, to] of [
  ['under 5 min', 0, 300],
  ['5 to 10 min', 300, 600],
  ['10 to 20 min', 600, 1200],
  ['over 20 min', 1200, Infinity],
] as const) {
  let a = 0;
  let b = 0;
  for (const [i, trip] of micro.trips.entries()) {
    const other = meso.trips[i]!;
    const free = trip[2] ?? other[2];
    if (free === null || free < from || free >= to) continue;
    if (trip[1] !== null) a++;
    if (other[1] !== null) b++;
  }
  if (a || b) log(`| ${label} | ${a} | ${b} | ${a ? pct(b / a - 1) : '-'} |`);
}

// Hourly link flows.
const hours = Object.keys(micro.passedByHour)
  .filter((h) => meso.passedByHour[h])
  .sort((a, b) => Number(a) - Number(b));
log('');
log('| hour to | roads with 50+ veh/h | GEH < 5 | GEH < 10 | flow R² |');
log('|---|---|---|---|---|');
let gehShare = 1;
let previous: { micro: number[]; meso: number[] } | undefined;
const zero = (hours.length ? micro.passedByHour[hours[0]!]! : []).map(() => 0);
for (const h of hours) {
  const cumulative = { micro: micro.passedByHour[h]!, meso: meso.passedByHour[h]! };
  const base = previous ?? { micro: zero, meso: zero };
  previous = cumulative;
  if (!base || Number(h) - 1 < micro.startH - 1e-9) continue;
  const m = cumulative.micro.map((v, i) => v - base.micro[i]!);
  const c = cumulative.meso.map((v, i) => v - base.meso[i]!);
  const roads = m.map((_, i) => i).filter((i) => m[i]! >= 50);
  const geh = roads.map((i) => Math.sqrt((2 * (c[i]! - m[i]!) ** 2) / Math.max(1, c[i]! + m[i]!)));
  const share = geh.filter((g) => g < 5).length / Math.max(1, geh.length);
  gehShare = Math.min(gehShare, share);
  const mm = mean(roads.map((i) => m[i]!));
  const ssTot = roads.reduce((s, i) => s + (m[i]! - mm) ** 2, 0);
  const ssRes = roads.reduce((s, i) => s + (c[i]! - m[i]!) ** 2, 0);
  log(
    `| ${h} h | ${roads.length} | ${pct(share)} | ${pct(geh.filter((g) => g < 10).length / Math.max(1, geh.length))} | ${(1 - ssRes / Math.max(1e-9, ssTot)).toFixed(3)} |`,
  );
}
log('');
log(
  `acceptance: mean travel time ${pct(meanError)} (within 10 %: ${Math.abs(meanError) <= 0.1}), GEH < 5 on ${pct(gehShare)} of busy roads (85 %+: ${gehShare >= 0.85})`,
);
