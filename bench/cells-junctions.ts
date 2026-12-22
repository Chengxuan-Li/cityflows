import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { cases } from './capacity/cells-junctions';
import { DEFAULT_RUN, runOnce, selectCases } from './capacity/harness';

// Traffic cells, step 2 of the exits' refit: floods one approach of each isolated junction kind
// (bench/capacity/cells-junctions.ts) in the micro engine and writes its sustained discharge, cars/h
// (one lane), by kind, turning or not, and the flow on the other arms, for bench/cells-fit.ts
// (--junctions). The rate is the harness's bottleneck gate: the cars leaving the flooded approach
// over the 1800 s window after 600 s, mean of the seeds. Valid when, in every seed, the approach's
// queue never empties, its saturated entries never run dry, the roads it leads to run free, no car
// respawns or fails, and twice the entries change the mean by under 2 % (the harness's own rules;
// its gate and steadiness checks are left out, as the other arms' cars and the turning cars do not
// pass both gates).
// Usage: node --experimental-strip-types --import ./bench/register.ts bench/cells-junctions.ts
//   [--case <id>] [--seeds 3] --out junctions.json
const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const out = option('out');
const seeds = Array.from({ length: Number(option('seeds') ?? 3) }, (_, i) => i + 1);
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const rows = selectCases(cases, option('case')).map((testCase) => {
  const { kind, turns, flow } = testCase as (typeof cases)[number];
  const started = performance.now();
  const runs = seeds.map((seed) => runOnce(testCase, seed, DEFAULT_RUN));
  const reasons = [
    ...new Set(runs.flatMap((run) => run.problems.filter((p) => !p.endsWith('gate missed cars')))),
  ];
  if (runs.some((run) => run.respawns || run.failures)) reasons.push('respawns or failures');
  const values = runs.map((run) => run.capacity);
  const vph = mean(values);
  const doubled = mean(seeds.map((seed) => runOnce(testCase, seed, DEFAULT_RUN, 2).capacity));
  if (Math.abs(doubled / vph - 1) >= 0.02) reasons.push('doubled feed changes it');
  const row = {
    id: testCase.id,
    kind,
    turns,
    flow,
    status: reasons.length ? 'invalid' : 'valid',
    reasons,
    vph: Math.round(vph),
    range: [Math.round(Math.min(...values)), Math.round(Math.max(...values))],
    doubledVph: Math.round(doubled),
  };
  console.info(
    `${row.id}: ${row.status}${reasons.length ? ` (${reasons.join(', ')})` : ''}, ${row.vph} cars/h (seeds ${row.range.join(' to ')}, doubled ${row.doubledVph}), ${Math.round((performance.now() - started) / 1000)} s`,
  );
  return row;
});
if (out) writeFileSync(out, JSON.stringify({ rows }, null, 1));
