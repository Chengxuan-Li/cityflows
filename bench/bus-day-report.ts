import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { chromium } from '@playwright/test';
import { realPlaceBuilds } from './bundled-cities';
import type { BusDay } from './bus-day';

// TASK-452 phase 4: the tables and the pictures of a directory of `bench/bus-day.ts` runs. Usage:
//   node --experimental-strip-types --import ./bench/register.ts bench/bus-day-report.ts
//     <runs dir> <out dir> [<runs dir of main, to compare the off runs' hashes with>]

type Stored = BusDay & { code: string };
type Stand = BusDay['stands'][number];

const [from, out, mainDir] = process.argv.slice(2);
if (!from || !out) throw new Error('Usage: bus-day-report <runs dir> <out dir> [<main runs dir>]');
const order = Object.keys(realPlaceBuilds);
const read = (dir: string) =>
  readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as Stored)
    .sort((a, b) => order.indexOf(a.city) - order.indexOf(b.city) || a.seed - b.seed);
const days = read(from);
const cities = order.filter((city) => days.some((day) => day.city === city));
const of = (city: string, service: boolean) =>
  days.filter((day) => day.city === city && day.service === service);

const row = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`;
const table = (head: string[], rows: (string | number)[][]) =>
  [row(head), row(head.map((_, i) => (i ? '---:' : '---'))), ...rows.map(row)].join('\n') + '\n';
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
const mean = (v: number[]) => (v.length ? sum(v) / v.length : NaN);
const quantile = (v: number[], q: number) => {
  const sorted = v.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? NaN;
};
const most = (v: number[]) => (v.length ? Math.max(...v) : NaN);
const f = (v: number, digits = 0) => (Number.isFinite(v) ? v.toFixed(digits) : '-');
const counts = (list: Record<string, number>[]) => {
  const total: Record<string, number> = {};
  for (const one of list)
    for (const [key, n] of Object.entries(one)) total[key] = (total[key] ?? 0) + n;
  return (
    Object.entries(total)
      .sort()
      .map(([key, n]) => `${key} ${n}`)
      .join(', ') || '0'
  );
};

/** What the buses of a city's runs did, over its seeds. */
function busesOf(city: string) {
  const list = of(city, true).filter((day) => day.bus);
  const due = list.flatMap((day) => {
    const [fromS, toS] = [day.fromH * 3600, day.toH * 3600];
    return day.bus!.runs.filter((run) => run.departS >= fromS && run.departS < toS);
  });
  const calls = due.flatMap((run) => run.calls);
  const late = calls.flatMap((call) =>
    call.departedS === null ? [] : [call.departedS - call.plannedDepartS],
  );
  // Departures of one pattern from one stop, in the order driven, against the planned ones.
  let squares = 0;
  let planned = 0;
  let headways = 0;
  let bunched = 0;
  for (const day of list)
    for (const pattern of new Set(day.bus!.runs.map((run) => run.pattern))) {
      const runs = day.bus!.runs.filter(
        (run) =>
          run.pattern === pattern &&
          run.departS >= day.fromH * 3600 &&
          run.departS < day.toH * 3600,
      );
      for (let i = 0; i < (runs[0]?.calls.length ?? 0); i++) {
        const at = runs
          .map((run) => run.calls[i]!)
          .filter((call) => call.departedS !== null)
          .sort((a, b) => a.plannedDepartS - b.plannedDepartS);
        for (let k = 1; k < at.length; k++) {
          const plan = at[k]!.plannedDepartS - at[k - 1]!.plannedDepartS;
          const actual = at[k]!.departedS! - at[k - 1]!.departedS!;
          squares += (actual - plan) ** 2;
          planned += plan;
          headways++;
          if (actual < plan / 4) bunched++;
        }
      }
    }
  const records = list.flatMap((day) => day.bus!.records);
  const left = records.flatMap((bus) =>
    bus.calls.filter((call) => Number.isFinite(call.departS ?? NaN)),
  );
  const bayWaits = left.filter((call) => call.inBay).map((call) => call.departS - call.readyS);
  const moveOff = list.flatMap((day) => day.bus!.moveOff.map(({ waitS }) => waitS));
  const state = (name: string) => due.filter((run) => run.state === name).length;
  const longest = list
    .flatMap((day) => day.bus!.longest.map((stand) => ({ ...stand, seed: day.seed })))
    .sort((a, b) => b.s - a.s)[0];
  return {
    list,
    due,
    calls,
    late,
    state,
    records,
    bayWaits,
    laneWaits: left.filter((call) => !call.inBay).map((call) => call.departS - call.readyS),
    moveOff,
    longest,
    headwayDeviation: headways ? Math.sqrt(squares / headways) / (planned / headways) : NaN,
    bunched: headways ? bunched / headways : NaN,
    blocked: list.flatMap((day) => day.bus!.metrics.blocked.map((b) => ({ ...b, seed: day.seed }))),
  };
}
const buses = new Map(cities.map((city) => [city, busesOf(city)]));

const seeds = (list: Stored[], value: (day: Stored) => string | number) =>
  list.map(value).join(', ') || '-';
const pair = (city: string, value: (day: Stored) => string | number) => [
  seeds(of(city, false), value),
  seeds(of(city, true), value),
];
const wallPerHour = (day: Stored) => mean(day.timing.stepWallS);
const cpuPerHour = (day: Stored) => mean(day.timing.cpuS);
const window = (city: string) => {
  const day = days.find((d) => d.city === city)!;
  return `${String(day.fromH).padStart(2, '0')}:00-${String(day.toH).padStart(2, '0')}:00`;
};

const parts: string[] = [];
parts.push(
  `Runs of code ${[...new Set(days.map((day) => day.code))].join(', ')}, demand ${[...new Set(days.map((day) => day.scale))].join(', ')}, seeds ${[...new Set(days.map((day) => day.seed))].sort().join(', ')}.\n`,
);
const perSeed = (city: string, on: boolean, value: (day: Stored) => number, digits: number) =>
  f(mean(of(city, on).map(value)), digits);
/** Of a bus that stood at a stop: the longest it stood there after its departure was due, s. */
function pastReady(day: Stored, { block, fromS, toS }: Stand) {
  const calls = day.bus!.records.find(({ id }) => id === block)!.calls;
  return Math.max(
    0,
    ...calls
      .filter(({ readyS, departS }) => readyS < toS && (departS ?? Infinity) > fromS)
      .map(({ readyS, departS }) => Math.min(departS ?? Infinity, toS) - readyS),
  );
}
/** Not for the timetable. */
const isStand = (day: Stored, stand: Stand) =>
  !stand.block || stand.state === 'driving' || pastReady(day, stand) >= 300;
const stood = (day: Stored) => day.stands.filter((stand) => isStand(day, stand)).length;
parts.push(
  '## Summary (means over the seeds; runs and stands are sums)\n',
  table(
    [
      ...['City', 'Lines', 'Runs done of due', 'Cancelled', 'Detours', 'Spared jams'],
      ...['Late: median, 90 %, worst (s)', 'Headway deviation', 'Worst wait out of a bay (s)'],
      ...['Car delay off, on (s)', 'Respawns off, on', 'Stands of 900 s off, on'],
      'Step time off, on (s)',
    ],
    cities.map((city) => {
      const b = buses.get(city)!;
      return [
        city,
        new Set(b.due.map((run) => run.line)).size,
        `${b.state('done')} of ${b.due.length}`,
        b.state('cancelled'),
        sum(b.list.map((day) => sum(Object.values(day.bus!.metrics.detours)))),
        sum(b.records.map((record) => record.sparedJams)),
        `${f(quantile(b.late, 0.5))}, ${f(quantile(b.late, 0.9))}, ${f(most(b.late))}`,
        f(b.headwayDeviation, 2),
        f(most(b.bayWaits)),
        [false, true].map((on) => perSeed(city, on, (day) => day.meanDelayS, 1)).join(', '),
        [false, true].map((on) => perSeed(city, on, (day) => day.respawns, 1)).join(', '),
        [false, true].map((on) => sum(of(city, on).map(stood))).join(', '),
        [false, true].map((on) => perSeed(city, on, wallPerHour, 1)).join(', '),
      ];
    }),
  ),
);
parts.push(
  '## Buses (on, all seeds)\n',
  table(
    [
      ...['City', 'Hours', 'Buses', 'Runs due', 'Done', 'On the way', 'Not begun', 'Cancelled'],
      ...['Calls due', 'Served', 'Skipped', 'Detours', 'Spared jams', 'Boarded', 'Denied'],
    ],
    cities.map((city) => {
      const b = buses.get(city)!;
      const reasons = (list: (string | null)[]) => {
        const total: Record<string, number> = {};
        for (const reason of list) if (reason) total[reason] = (total[reason] ?? 0) + 1;
        return total;
      };
      return [
        ...[city, window(city)],
        sum(b.list.map((day) => day.bus!.metrics.buses)),
        ...[b.due.length, b.state('done'), b.state('running'), b.state('waiting')],
        counts([
          reasons(
            b.due.filter((run) => run.state === 'cancelled').map((run) => run.reason ?? 'unnamed'),
          ),
        ]),
        b.calls.length,
        b.calls.filter((call) => call.departedS !== null).length,
        counts([reasons(b.calls.map((call) => call.skipped))]),
        counts(b.list.map((day) => day.bus!.metrics.detours)),
        sum(b.records.map((record) => record.sparedJams)),
        sum(b.calls.map((call) => call.boarded)),
        sum(b.calls.map((call) => call.denied)),
      ];
    }),
  ),
);
parts.push(
  '## Timetable (on, all seeds)\n',
  table(
    [
      'City',
      'Departures',
      'Late: mean (s)',
      'median',
      '90 %',
      'worst',
      'over 300 s (%)',
      'Headway deviation (rms / headway)',
      'Bunched (%)',
      'Out of a bay: n',
      'mean wait (s)',
      'worst (s)',
      'Moving off: mean (s)',
      '90 %',
      'worst',
      'Longest stand on its way (s, where)',
    ],
    cities.map((city) => {
      const b = buses.get(city)!;
      return [
        city,
        b.late.length,
        ...[f(mean(b.late)), f(quantile(b.late, 0.5)), f(quantile(b.late, 0.9)), f(most(b.late))],
        f((100 * b.late.filter((s) => s > 300).length) / b.late.length, 1),
        f(b.headwayDeviation, 2),
        f(100 * b.bunched, 1),
        ...[b.bayWaits.length, f(mean(b.bayWaits), 1), f(most(b.bayWaits), 1)],
        ...[f(mean(b.moveOff), 1), f(quantile(b.moveOff, 0.9)), f(most(b.moveOff))],
        b.longest ? `${f(b.longest.s)}, ${b.longest.segment} (seed ${b.longest.seed})` : '-',
      ];
    }),
  ),
);
parts.push(
  '## Cars, off and on, a value a seed\n',
  table(
    [
      ...['City', 'Completed off', 'on', 'Mean delay off (s)', 'on', 'Respawns off', 'on'],
      ...['Gridlocked off', 'on', 'Unfinished off', 'on', 'Standing heads off', 'on'],
      ...['Stands of 300 s off', 'on', 'of 900 s, no layovers: off', 'on'],
    ],
    cities.map((city) => [
      city,
      ...pair(city, (day) => day.completed),
      ...pair(city, (day) => f(day.meanDelayS, 1)),
      ...pair(city, (day) => day.respawns),
      ...pair(city, (day) => day.failedByReason.gridlocked ?? 0),
      ...pair(city, (day) => day.unfinished),
      ...pair(city, (day) => day.stalledHeads),
      ...pair(city, (day) => day.carSpells + day.busSpells),
      ...pair(city, stood),
    ]),
  ),
);
parts.push(
  '## Step time (s per simulated hour, mean over seeds)\n',
  table(
    ['City', 'Wall off', 'on', 'on / off', 'CPU off', 'on'],
    cities.map((city) => {
      const [offS, onS] = [false, true].map((on) => mean(of(city, on).map(wallPerHour)));
      const [offC, onC] = [false, true].map((on) => mean(of(city, on).map(cpuPerHour)));
      return [city, f(offS!, 1), f(onS!, 1), f(onS! / offS!, 2), f(offC!, 1), f(onC!, 1)];
    }),
  ),
);
if (mainDir) {
  const before = read(mainDir).filter((day) => !day.service);
  parts.push(
    '## Off against main\n',
    table(
      ['City', 'Seed', 'Hours compared', 'Same hash each hour'],
      days
        .filter((day) => !day.service)
        .map((day) => {
          const main = before.find(
            (d) => d.city === day.city && d.seed === day.seed && d.fromH === day.fromH,
          );
          const n = Math.min(day.hours.length, main?.hours.length ?? 0);
          const same = day.hours
            .slice(0, n)
            .every((hour, i) => hour.stateHash === main!.hours[i]!.stateHash);
          return [day.city, day.seed, n, n ? (same ? 'yes' : 'NO') : 'no run of main'];
        }),
    ),
  );
}
const clock = (s: number) =>
  `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
const waits = ['moving', 'in a queue', 'head at its junction', 'jammed', 'parking', 'arriving'];
/** Why a vehicle stood, by what it stands behind; null where that says nothing. */
function reasonOf(day: Stored, stand: Stand) {
  const { vehicle, block, state, fromS, toS, chain } = stand;
  const head = chain.at(-1)!;
  if (block && state !== 'driving')
    return isStand(day, stand)
      ? `bus ${block} in its bay, for a gap`
      : 'at its stop, before its departure';
  if (block) return `bus ${block} on its way`;
  if (state === 'in_lot' || head.wait === 4) return 'in a lot or bay';
  if (state === 'queued_destination' || head.wait === 5) return 'not admitted at its destination';
  // A bus ahead of it, or one that stood meanwhile at the end of the queue.
  const ahead =
    chain.find((at) => at.block)?.block ??
    day.stands.find(
      (other) =>
        other.block &&
        other.state === 'driving' &&
        other.vehicle !== vehicle &&
        other.fromS < toS &&
        other.toS > fromS &&
        other.segment.split('>')[0] === chain.at(-1)!.segment.split('>')[0],
    )?.block;
  if (ahead) return `behind bus ${ahead}`;
  const own = day.stands.find(
    (other) => other.block && other.state === 'driving' && chain[0]!.segment === other.segment,
  );
  return own ? `behind bus ${own.block}` : null;
}
const causes = new Map<string, { row: (string | number)[]; n: number; longest: number }>();
let unnamed = 0;
for (const day of days)
  for (const stand of day.stands) {
    const reason = reasonOf(day, stand);
    if (reason === null) unnamed++;
    const layover = reason === 'at its stop, before its departure';
    const head = stand.chain.at(-1)!;
    const where = layover ? 'all' : stand.block ? stand.segment : head.segment;
    const key = [day.city, day.seed, day.service, reason, where].join();
    const one = causes.get(key) ?? {
      row: [
        ...[day.city, day.seed, day.service ? 'on' : 'off'],
        reason ?? `unnamed (${waits[head.wait]})`,
        ...[where, layover ? '-' : clock(stand.fromS)],
        layover
          ? '-'
          : stand.walkers.waiting
            ? `${stand.walkers.waiting}, ${f(stand.walkers.longestS)} s`
            : '0',
      ],
      n: 0,
      longest: 0,
    };
    one.n++;
    one.longest = Math.max(one.longest, stand.toS - stand.fromS);
    causes.set(key, one);
  }
parts.push(
  '## Stands of 900 s or longer\n',
  `${unnamed} unnamed. The place is that of the vehicle the others stand behind; walkers within 25 m of the first.\n`,
  causes.size
    ? table(
        ['City', 'Seed', 'Service', 'Why', 'At', 'First', 'Walkers', 'Vehicles', 'Longest (s)'],
        [...causes.values()].map(({ row: cells, n, longest }) => [...cells, n, f(longest)]),
      )
    : 'None.\n',
  '## Where the gridlock rule spared a bus\n',
  table(
    ['City', 'Seed', 'Bus', 'At', 'Times', 'First'],
    cities.flatMap((city) => {
      const at = new Map<string, { n: number; first: number; cells: (string | number)[] }>();
      for (const b of buses.get(city)!.blocked) {
        const key = `${b.seed} ${b.block} ${b.segment}`;
        const one = at.get(key) ?? {
          n: 0,
          first: b.timeS,
          cells: [city, b.seed, b.block, b.segment],
        };
        one.n++;
        at.set(key, one);
      }
      return [...at.values()].map(({ n, first, cells }) => [...cells, n, clock(first)]);
    }),
  ),
);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'tables.md'), parts.join('\n'));
console.info(join(out, 'tables.md'));

// Pictures: one row a city, off blue and on orange (a ring and a disc, so not by colour alone).
const [OFF, ON, INK, MUTED, GRID] = ['#2a78d6', '#eb6834', '#0b0b0b', '#52514e', '#e4e3df'];
const ROW = 34;
const text = (x: number, y: number, s: string, extra = '') =>
  `<text x="${x}" y="${y}" font-size="13" fill="${INK}" ${extra}>${s}</text>`;
function panel(
  title: string,
  unit: string,
  max: number,
  ticks: number[],
  draw: (city: string, x: (v: number) => number, y: number) => string,
  left: number,
  width: number,
) {
  const x = (v: number) => left + (Math.min(v, max) / max) * width;
  const bottom = 64 + cities.length * ROW;
  return [
    text(left, 22, title, 'font-weight="700"'),
    text(left, 40, unit, `fill="${MUTED}" style="fill:${MUTED};font-size:12px"`),
    ...ticks.map(
      (t) =>
        `<line x1="${x(t)}" x2="${x(t)}" y1="54" y2="${bottom}" stroke="${GRID}"/>` +
        text(
          x(t),
          bottom + 16,
          String(t),
          `text-anchor="middle" style="fill:${MUTED};font-size:12px"`,
        ),
    ),
    ...cities.map((city, i) => draw(city, x, 64 + i * ROW + ROW / 2)),
  ].join('\n');
}
const niceMax = (v: number) => {
  const step = 10 ** Math.floor(Math.log10(v || 1));
  return Math.ceil(v / step) * step;
};
const tickList = (max: number) => [0, max / 2, max];
const dumbbell =
  (value: (day: Stored) => number) => (city: string, x: (v: number) => number, y: number) => {
    const marks = (on: boolean) =>
      of(city, on)
        .map(value)
        .map((v, i) =>
          on
            ? `<circle cx="${x(v)}" cy="${y + (i - 1) * 8}" r="4" fill="${ON}" stroke="#fff" stroke-width="1"/>`
            : `<circle cx="${x(v)}" cy="${y + (i - 1) * 8}" r="4" fill="#fff" stroke="${OFF}" stroke-width="2"/>`,
        )
        .join('');
    const lines = of(city, false)
      .map((day, i) => {
        const on = of(city, true)[i];
        if (!on) return '';
        const yy = y + (i - 1) * 8;
        return `<line x1="${x(value(day))}" x2="${x(value(on))}" y1="${yy}" y2="${yy}" stroke="${GRID}" stroke-width="3"/>`;
      })
      .join('');
    return lines + marks(false) + marks(true);
  };
const height = 64 + cities.length * ROW + 34;
async function png(name: string, svg: string, width: number) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
  await page.setContent(`<body style="margin:0">${svg}</body>`);
  await page.screenshot({ path: join(out!, `${name}.png`) });
  await browser.close();
  writeFileSync(join(out!, `${name}.svg`), svg);
}
const svgOf = (width: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="Arial, sans-serif"><rect width="100%" height="100%" fill="#fcfcfb"/>${body}</svg>`;
const names = cities
  .map((city, i) => text(150, 64 + i * ROW + ROW / 2 + 5, city, 'text-anchor="end"'))
  .join('');
const legend = `<circle cx="20" cy="18" r="4" fill="#fff" stroke="${OFF}" stroke-width="2"/>${text(30, 22, 'service off')}<circle cx="20" cy="38" r="4" fill="${ON}"/>${text(30, 42, 'service on')}`;
const maxOf = (value: (day: Stored) => number) => niceMax(most(days.map(value)));
const delayMax = maxOf((day) => day.meanDelayS);
const respawnMax = maxOf((day) => day.respawns);
const wallMax = maxOf(wallPerHour);
await png(
  'cars',
  svgOf(
    1060,
    names +
      legend +
      panel(
        'Car delay',
        'mean, s; a mark a seed',
        delayMax,
        tickList(delayMax),
        dumbbell((d) => d.meanDelayS),
        170,
        260,
      ) +
      panel(
        'Respawns',
        '06:00 on; a mark a seed',
        respawnMax,
        tickList(respawnMax),
        dumbbell((d) => d.respawns),
        470,
        260,
      ) +
      panel(
        'Step time',
        's a simulated hour; four runs at once',
        wallMax,
        tickList(wallMax),
        dumbbell(wallPerHour),
        770,
        260,
      ),
  ),
  1060,
);
const lateMax = niceMax(
  most([...buses.values()].map((b) => quantile(b.late, 0.9)).filter(Number.isFinite)),
);
const worstLabel = (city: string) => {
  const b = buses.get(city)!;
  return b.late.length ? `worst ${f(most(b.late))} s` : 'no line';
};
const devMax = niceMax(
  most([...buses.values()].map((b) => b.headwayDeviation).filter(Number.isFinite)),
);
const share = (city: string, x: (v: number) => number, y: number) => {
  const { due, state } = buses.get(city)!;
  if (!due.length) return text(x(0), y + 4, 'no line', `style="fill:${MUTED}"`);
  const done = (100 * state('done')) / due.length;
  return (
    `<rect x="${x(0)}" y="${y - 6}" width="${x(done) - x(0)}" height="12" rx="3" fill="${ON}"/>` +
    text(x(100) + 8, y + 4, `${f(done, 1)} %`)
  );
};
await png(
  'buses',
  svgOf(
    1100,
    names +
      panel('Runs done', 'of the runs due, all seeds', 100, [0, 50, 100], share, 170, 200) +
      panel(
        'Late at departure',
        'median (disc) to 90 % (bar end), s',
        lateMax,
        tickList(lateMax),
        (city, x, y) => {
          const { late } = buses.get(city)!;
          if (!late.length) return '';
          const [half, most90] = [quantile(late, 0.5), quantile(late, 0.9)];
          return (
            `<line x1="${x(Math.max(0, half))}" x2="${x(Math.max(0, most90))}" y1="${y}" y2="${y}" stroke="${ON}" stroke-width="3" stroke-linecap="round"/>` +
            `<circle cx="${x(Math.max(0, half))}" cy="${y}" r="5" fill="${ON}" stroke="#fff"/>` +
            text(x(lateMax) + 10, y + 4, worstLabel(city), `style="fill:${MUTED};font-size:12px"`)
          );
        },
        480,
        230,
      ) +
      panel(
        'Headway deviation',
        'rms / headway',
        devMax,
        tickList(devMax),
        (city, x, y) => {
          const { headwayDeviation: v } = buses.get(city)!;
          return Number.isFinite(v)
            ? `<line x1="${x(0)}" x2="${x(v)}" y1="${y}" y2="${y}" stroke="${GRID}" stroke-width="3"/><circle cx="${x(v)}" cy="${y}" r="5" fill="${ON}"/>` +
                text(x(v) + 9, y + 4, f(v, 2), `style="fill:${MUTED};font-size:12px"`)
            : '';
        },
        840,
        190,
      ),
  ),
  1100,
);
