import { readFileSync } from 'node:fs';
import process from 'node:process';

// Traffic cells, phase 5 (docs/decisions/2026-12-17-traffic-cells.md, section 15): the pass rule
// of the propagation scenario, on bench/cells-propagation.ts files. For each tier and seed the
// edit's change is the edit run minus the run without it (same seed); the micro seeds' changes are
// the reference, the cells' the candidates, judged as section 5's revised rule judges a run:
// - measures, from the edit (--from, 07:30) to the end, by 5 minutes: the arrivals at the demand
//   cell, and the passes of each road on the way (a cut road the new trips crossed, summed over the
//   micro edit runs, at least --way (5 %) of the new trips' count times the seeds);
// - the band of a measure: the micro changes' min to max, widened each way by 10 % of the range;
//   the floor: the lowest share of measures any micro seed has inside the band of the other two;
// - totals: the change in arrivals at the demand cell, the new trips completed, and the lag (the
//   time after the edit at which the change in arrivals at the demand cell reaches half its end
//   value); each total's tolerance: the farthest any micro seed lies outside the other two's band;
// - a cells seed passes when its share of measures inside the band is at least the floor and each
//   total lies inside its band or within its tolerance; the scenario passes when every cells seed
//   does.
// Usage: node --experimental-strip-types bench/cells-propagation-pass.ts <dir> [--seeds 1,2,3]
//   reads <dir>/prop-{micro,cells}-{edit,base}-s<seed>.json.

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const dir = args[0]!;
const seeds = (option('seeds') ?? '1,2,3').split(',').map(Number);
const fromH = Number(option('from') ?? 7.5);
const wayShare = Number(option('way') ?? 0.05);

interface Run {
  binS: number;
  untilH: number;
  tripCount: number;
  arrivalsAll: number[];
  arrivalsNew: number[];
  departedNew: number[];
  newOutcome: { completed: number; failed: number; driving: number; pending: number };
  passesAll: Record<string, number[]>;
  passesNew: Record<string, number[]>;
  completed: number;
  failed: number;
  wallS: number;
  failures: string[];
  patch?: Record<string, unknown>;
}
const load = (tier: string, kind: string, seed: number) =>
  JSON.parse(readFileSync(`${dir}/prop-${tier}-${kind}-s${seed}.json`, 'utf8')) as Run;
const runs = Object.fromEntries(
  ['micro', 'cells'].map((tier) => [
    tier,
    seeds.map((seed) => ({ edit: load(tier, 'edit', seed), base: load(tier, 'base', seed) })),
  ]),
) as Record<'micro' | 'cells', { edit: Run; base: Run }[]>;
const first = runs.micro[0]!.edit;
const from = Math.round(((fromH - 7) * 3600) / first.binS);
const bins = first.arrivalsAll.length;
const minuteOf = (bin: number) => 7 * 60 + (bin * first.binS) / 60;
const clock = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(Math.round(minutes % 60)).padStart(2, '0')}`;

// The way: cut roads the new trips crossed in the micro edit runs.
const newPasses = new Map<string, number>();
for (const { edit } of runs.micro)
  for (const [road, row] of Object.entries(edit.passesNew))
    newPasses.set(road, (newPasses.get(road) ?? 0) + row.reduce((a, b) => a + b, 0));
const way = [...newPasses]
  .filter(([, count]) => count >= wayShare * first.tripCount * seeds.length)
  .sort((a, b) => b[1] - a[1])
  .map(([road]) => road);

const series = ({ edit, base }: { edit: Run; base: Run }) => {
  const change = (a: number[] | undefined, b: number[] | undefined) =>
    Array.from({ length: bins - from }, (_, i) => (a?.[from + i] ?? 0) - (b?.[from + i] ?? 0));
  const arrivals = change(edit.arrivalsAll, base.arrivalsAll);
  const flows = way.map((road) => change(edit.passesAll[road], base.passesAll[road]));
  // Half the end change in arrivals, linear in each bin (minutes after the edit).
  const total = arrivals.reduce((a, b) => a + b, 0);
  let sum = 0;
  let lag = NaN;
  for (let i = 0; i < arrivals.length; i++) {
    const next = sum + arrivals[i]!;
    if (Number.isNaN(lag) && total > 0 && next >= total / 2) {
      const share = arrivals[i] ? (total / 2 - sum) / arrivals[i]! : 0;
      lag = ((i + share) * first.binS) / 60;
    }
    sum = next;
  }
  return {
    measures: [...arrivals, ...flows.flat()],
    totals: { arrivals: total, newCompleted: edit.newOutcome.completed, lag },
    arrivals,
    flows,
  };
};
const micro = runs.micro.map(series);
const cells = runs.cells.map(series);
type Totals = (typeof micro)[number]['totals'];
const totalKeys = Object.keys(micro[0]!.totals) as (keyof Totals)[];

const bandOf = (values: number[]) => {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const widen = 0.1 * (high - low);
  return [low - widen, high + widen] as const;
};
const outside = (value: number, [low, high]: readonly [number, number]) =>
  value < low ? low - value : value > high ? value - high : 0;
const shareInside = (measures: number[], reference: number[][]) => {
  let inside = 0;
  measures.forEach((value, i) => {
    if (outside(value, bandOf(reference.map((r) => r[i]!))) === 0) inside++;
  });
  return inside / measures.length;
};

// Leave one out among the micro seeds: the floor and each total's tolerance.
const loo = micro.map((own, k) => {
  const others = micro.filter((_, j) => j !== k);
  return {
    share: shareInside(
      own.measures,
      others.map((o) => o.measures),
    ),
    totals: Object.fromEntries(
      totalKeys.map((key) => [
        key,
        outside(own.totals[key], bandOf(others.map((o) => o.totals[key]))),
      ]),
    ) as Record<keyof Totals, number>,
  };
});
const floor = Math.min(...loo.map((l) => l.share));
const tolerance = Object.fromEntries(
  totalKeys.map((key) => [key, Math.max(...loo.map((l) => l.totals[key]))]),
) as Record<keyof Totals, number>;
const fullBand = Object.fromEntries(
  totalKeys.map((key) => [key, bandOf(micro.map((m) => m.totals[key]))]),
) as Record<keyof Totals, readonly [number, number]>;

const fmt = (x: number, digits = 0) => (Number.isFinite(x) ? x.toFixed(digits) : String(x));
console.info(
  `way: ${way.length} cut roads (new trips' passes in the micro edit runs at least ${wayShare * 100} % of ${first.tripCount} x ${seeds.length}); measures ${micro[0]!.measures.length} (${bins - from} bins of arrivals, ${way.length} x ${bins - from} of flows)`,
);
console.info(
  `micro leave-one-out: shares ${loo.map((l) => (100 * l.share).toFixed(1)).join(', ')} % (floor ${(100 * floor).toFixed(1)} %); tolerances ${totalKeys.map((k) => `${k} ${fmt(tolerance[k], 1)}`).join(', ')}`,
);
console.info(
  `bands: ${totalKeys.map((k) => `${k} ${fmt(fullBand[k][0], 1)} to ${fmt(fullBand[k][1], 1)}`).join('; ')}`,
);
const table: string[] = [];
const verdicts = cells.map((own, k) => {
  const share = shareInside(
    own.measures,
    micro.map((m) => m.measures),
  );
  const fails = totalKeys.filter(
    (key) =>
      outside(own.totals[key], fullBand[key]) > tolerance[key] + 1e-9 ||
      Number.isNaN(own.totals[key]),
  );
  const pass = share >= floor && fails.length === 0;
  table.push(
    `| ${seeds[k]} | ${(100 * share).toFixed(1)} % (${(100 * floor).toFixed(1)}) | ${totalKeys
      .map(
        (key) =>
          `${fmt(own.totals[key], key === 'lag' ? 1 : 0)}${fails.includes(key) ? ' FAIL' : ''}`,
      )
      .join(' | ')} | ${pass ? 'PASS' : 'FAIL'} |`,
  );
  return pass;
});
console.info(`| seed | share (floor) | ${totalKeys.join(' | ')} | result |`);
console.info(`|---|---|${totalKeys.map(() => '---|').join('')}---|`);
micro.forEach((m, k) =>
  console.info(
    `| micro ${seeds[k]} | ${(100 * loo[k]!.share).toFixed(1)} % (loo) | ${totalKeys.map((key) => fmt(m.totals[key], key === 'lag' ? 1 : 0)).join(' | ')} | |`,
  ),
);
for (const row of table) console.info(row);
console.info(`scenario: ${verdicts.every(Boolean) ? 'PASS' : 'FAIL'}`);

// The arrival curves: the change in arrivals at the demand cell, by 15 minutes.
const quarter = (values: number[]) =>
  Array.from({ length: Math.ceil(values.length / 3) }, (_, q) =>
    values.slice(3 * q, 3 * q + 3).reduce((a, b) => a + b, 0),
  );
console.info(
  `change in arrivals at the demand cell by quarter hour from ${clock(minuteOf(from))}: ${[
    ...micro.map((m, k) => `micro ${seeds[k]}: ${quarter(m.arrivals).join(' ')}`),
    ...cells.map((c, k) => `cells ${seeds[k]}: ${quarter(c.arrivals).join(' ')}`),
  ].join('; ')}`,
);
const newArrivals = (tier: 'micro' | 'cells') =>
  runs[tier].map(({ edit }) => quarter(edit.arrivalsNew.slice(from)).join(' '));
console.info(
  `new trips' arrivals by quarter hour: micro ${newArrivals('micro').join(' / ')}; cells ${newArrivals('cells').join(' / ')}`,
);
// The way's flows: change summed over the way's roads, by quarter hour.
const wayChange = (s: (typeof micro)[number]) =>
  quarter(
    Array.from({ length: bins - from }, (_, i) => s.flows.reduce((sum, row) => sum + row[i]!, 0)),
  );
console.info(
  `change in passes on the way (all ${way.length} roads) by quarter hour: ${[
    ...micro.map((m, k) => `micro ${seeds[k]}: ${wayChange(m).join(' ')}`),
    ...cells.map((c, k) => `cells ${seeds[k]}: ${wayChange(c).join(' ')}`),
  ].join('; ')}`,
);
for (const tier of ['micro', 'cells'] as const)
  runs[tier].forEach(({ edit, base }, k) =>
    console.info(
      `${tier} ${seeds[k]}: completed ${base.completed} / ${edit.completed} (edit), failed ${base.failed} / ${edit.failed}, new ${JSON.stringify(edit.newOutcome)}, wall ${base.wallS} / ${edit.wallS} s, failures ${base.failures.length + edit.failures.length}`,
    ),
  );
