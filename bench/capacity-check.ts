import { cpus } from 'node:os';
import process from 'node:process';
import { formatRows, runCase, selectCases } from './capacity/harness';
import { cases as giveWay } from './capacity/give-way';
import { cases as jam } from './capacity/jam';
import { cases as lane } from './capacity/lane';
import { cases as merge } from './capacity/merge';
import { cases as ring } from './capacity/ring';
import { cases as roundabout } from './capacity/roundabout';
import { cases as signal } from './capacity/signal';
import { cases as taperRamp } from './capacity/taper-ramp';

// TASK-401: measured flow against published flow, a measurement only (bench/capacity/harness.ts).
// Usage: npm run capacity-check -- [--case L50 | --case L50@fed].
const args = process.argv.slice(2);
if (args.length && (args[0] !== '--case' || args.length !== 2))
  throw new Error('Usage: capacity-check [--case <id>]');
const cases = selectCases(
  [...lane, ...signal, ...merge, ...taperRamp, ...giveWay, ...roundabout, ...ring, ...jam],
  args[1],
);
if (!cases.length) throw new Error(`No case ${args[1]}`);
// The machine's load while it ran (Windows has no load average): the share of core time not idle.
const coreTime = () =>
  cpus()
    .map(({ times }) => [times.idle, Object.values(times).reduce((a, b) => a + b, 0)] as const)
    .reduce(([idle, all], [i, a]) => [idle + i, all + a] as const, [0, 0] as const);
const [idleBefore, allBefore] = coreTime();
const rows = cases.map((testCase) => {
  const started = performance.now();
  const row = runCase(testCase);
  console.error(`${row.id}: ${row.status}, ${Math.round((performance.now() - started) / 1000)} s`);
  return row;
});
const [idle, all] = coreTime();
const busy = 1 - (idle - idleBefore) / (all - allBefore);
console.info(
  `Node ${process.version}, ${cpus().length} cores, ${(100 * busy).toFixed(0)}% busy

${formatRows(rows)}`,
);
