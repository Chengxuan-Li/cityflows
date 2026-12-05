import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { realPlaceBuilds } from './bundled-cities';
import type { BusDay } from './bus-day';

// TASK-455 phase 4: the riders of `bench/bus-day.ts` runs, in tables and a picture. Usage:
//   node --experimental-strip-types --import ./bench/register.ts bench/rider-day-report.ts <out dir>
//     <runs dir ...> [--main <runs of main>] [--extra <runs with --boarding or --stand>]
//     [--graph <json of bench/rider-graph.ts>] [--unfit id,id]

type Stored = BusDay & { code: string };
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    main: { type: 'string' },
    extra: { type: 'string' },
    graph: { type: 'string' },
    unfit: { type: 'string', default: '' },
  },
});
const [out, ...dirs] = positionals;
if (!out || !dirs.length) throw new Error('Usage: rider-day-report <out dir> <runs dir ...>');
const order = Object.keys(realPlaceBuilds);
const read = (dir: string) =>
  readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as Stored);
const sorted = (list: Stored[]) =>
  list.sort((a, b) => order.indexOf(a.city) - order.indexOf(b.city) || a.seed - b.seed);
const days = sorted(dirs.flatMap(read));
const cities = order.filter((city) => days.some((day) => day.city === city));
const of = (city: string, service: boolean) =>
  days.filter((day) => day.city === city && day.service === service);
const unfit = values.unfit.split(',');
const label = (city: string) => (unfit.includes(city) ? `${city} (unfit)` : city);

const row = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`;
const table = (head: string[], rows: (string | number)[][]) =>
  [row(head), row(head.map((_, i) => (i ? '---:' : '---'))), ...rows.map(row)].join('\n') + '\n';
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
const mean = (v: number[]) => (v.length ? sum(v) / v.length : NaN);
const quantile = (v: number[], q: number) => {
  const list = v.slice().sort((a, b) => a - b);
  return list[Math.min(list.length - 1, Math.floor(q * list.length))] ?? NaN;
};
const most = (v: number[]) => v.reduce((a, b) => Math.max(a, b), -Infinity);
const f = (v: number, digits = 0) => (Number.isFinite(v) ? v.toFixed(digits) : '-');
const three = (v: number[], digits = 0) =>
  v.length
    ? [quantile(v, 0.5), quantile(v, 0.9), most(v)].map((x) => f(x, digits)).join(', ')
    : '-';
const isBus = (line: string) => line.startsWith('Bus ');

const lines = (day: Stored) => day.riders?.transit.lines ?? [];
const boarded = (day: Stored, bus: boolean) =>
  sum(lines(day).flatMap((l) => ((l.kind === 'bus') === bus ? l.boardings : [])));
const waitsOf = (list: Stored[], bus: boolean) =>
  list.flatMap((day) =>
    (day.riders?.waits ?? []).flatMap((w) =>
      w.then === 'ride' && isBus(w.line!) === bus ? w.toS! - w.fromS : [],
    ),
  );
const trips = (list: Stored[]) => list.flatMap((day) => day.riders?.trips ?? []);
const started = (day: Stored) => sum(Object.values(day.modes.started));
const share = (list: Stored[], mode: 'walk' | 'car' | 'transit') =>
  f((100 * sum(list.map((day) => day.modes.started[mode]))) / sum(list.map(started)), 1);
const denied = (day: Stored) => day.riders?.transit.deniedBoardings ?? 0;
const gaveUp = (day: Stored) => day.riders?.transit.gaveUp ?? 0;
/** The calls that a bus left, the last of each run aside, with the load it left with. */
const departures = (day: Stored, pattern?: string) =>
  (day.bus?.runs ?? [])
    .filter((run) => pattern === undefined || run.pattern === pattern)
    .flatMap((run) => run.calls.slice(0, -1))
    .filter((call) => call.departedS !== null);
const each = (list: Stored[], value: (day: Stored) => string | number) =>
  list.map(value).join(', ') || '-';
const avg = (list: Stored[], value: (day: Stored) => number, digits = 1) =>
  f(mean(list.map(value)), digits);
const pair = (city: string, value: (list: Stored[]) => string) =>
  [false, true].map((on) => value(of(city, on))).join(', ');

const parts: string[] = [];
const range = (v: (string | number)[]) => [...new Set(v)].sort().join(', ');
parts.push(
  `Runs of code ${range(days.map((d) => d.code))}, demand ${range(days.map((d) => d.scale))}, seeds ${range(days.map((d) => d.seed))}, ${days.length} runs. A value a seed, or the mean or the sum over the seeds where the head says so. Waits begin where a rider leaves the walk network. "Unfit": the buses of that city jam the roads (TASK-452 phase 4).\n`,
  '## Summary\n',
  table(
    [
      ...['City', 'Boarded a bus, mean', 'Boarded a train: off, on', 'Transit share off, on (%)'],
      ...['Load a departure: mean, most', 'of', 'Denied, sum', 'Gave up, sum (off, on)'],
      ...['Wait for a bus: median, 90 %, worst (s)', 'Walk to the stop: median, 90 % (m)'],
      ...['Car share off, on (%)', 'Car delay off, on (s)'],
    ],
    cities.map((city) => {
      const on = of(city, true);
      const loads = on.flatMap((day) => departures(day).map((call) => call.load));
      const walks = trips(on).map((trip) => trip.walkInM);
      return [
        label(city),
        avg(on, (day) => boarded(day, true)),
        pair(city, (list) => avg(list, (day) => boarded(day, false))),
        pair(city, (list) => share(list, 'transit')),
        loads.length ? `${f(mean(loads), 2)}, ${most(loads)}` : '-',
        lines(on[0]!).find(({ kind }) => kind === 'bus')?.capacity ?? '-',
        sum(on.map(denied)),
        [false, true].map((s) => sum(of(city, s).map(gaveUp))).join(', '),
        three(waitsOf(on, true)),
        walks.length ? `${f(quantile(walks, 0.5))}, ${f(quantile(walks, 0.9))}` : '-',
        pair(city, (list) => share(list, 'car')),
        pair(city, (list) => avg(list, (day) => day.meanDelayS)),
      ];
    }),
  ),
  '## Gates, every run\n',
);
/** Waits that the 30 min should have ended: the walk onto the platform is in them too. */
const overdue = (day: Stored) =>
  (day.riders?.waits ?? []).filter(
    (w) => w.then !== 'left' && (w.toS ?? day.toH * 3600) - w.fromS > 1800 + 120,
  ).length;
const byRule = (day: Stored) =>
  (day.riders?.waits ?? []).filter((w) => w.then === 'left' && w.toS! - w.fromS >= 1800).length;
parts.push(
  table(
    [
      ...['City', 'Service', 'Persons started', 'Completed', 'Failed', 'On their way at the end'],
      ...['Looks', 'What did not close', 'Longest seen waiting (s): choice, station'],
      ...['Waits over 30 min ended by the rule', 'Counted as given up', 'Not ended by it'],
    ],
    cities.flatMap((city) =>
      [false, true].map((on) => {
        const list = of(city, on).filter((day) => day.riders);
        const persons = (key: 'started' | 'completed' | 'failed') =>
          each(list, (day) => day.riders!.persons[key]);
        return [
          label(city),
          on ? 'on' : 'off',
          persons('started'),
          persons('completed'),
          persons('failed'),
          each(list, (day) => {
            const { started: all, completed, failed } = day.riders!.persons;
            return all - completed - failed;
          }),
          each(list, (day) => day.riders!.looks),
          list.flatMap((day) => day.riders!.wrong).join('; ') || '0',
          each(
            list,
            ({ riders }) =>
              `${f(riders!.longestOpenS.choice)} / ${f(riders!.longestOpenS.station)}`,
          ),
          each(list, byRule),
          each(list, gaveUp),
          each(list, overdue),
        ];
      }),
    ),
  ),
  '## Buses: riders a line, load a departure\n',
  table(
    [
      ...['City', 'Line and way', 'Boarded, a seed', 'Departures, a seed', 'Load: mean', 'most'],
      ...['of', 'Departures with riders (%)', 'Denied, a seed', 'Most aboard, a seed'],
    ],
    cities.flatMap((city) => {
      const on = of(city, true).filter((day) => day.bus);
      const patterns = lines(on[0] ?? ({} as Stored)).filter(({ kind }) => kind === 'bus');
      return patterns.map(({ route, name, capacity }) => {
        const line = (day: Stored) => lines(day).find((l) => l.route === route)!;
        // The riders' lines are the plan's patterns, in order of their lines' ids.
        const ids = [...new Map(on.flatMap((day) => day.bus!.runs.map((r) => [r.pattern, r.line])))]
          .sort((a, b) =>
            a[1] === b[1] ? Number(a[0].slice(3)) - Number(b[0].slice(3)) : a[1] < b[1] ? -1 : 1,
          )
          .map(([id]) => id);
        const pattern = ids[patterns.findIndex((l) => l.route === route)];
        for (const day of on) {
          const own = day.bus!.runs.filter((run) => run.pattern === pattern);
          // But for those who get on as the run ends.
          const open = line(day).boardings - sum(own.flatMap((r) => r.calls.map((c) => c.boarded)));
          if (open < 0 || open > capacity) throw new Error(`${city}: ${name} is not ${pattern}`);
        }
        const calls = (day: Stored) => departures(day, pattern);
        const loads = on.flatMap((day) => calls(day).map((call) => call.load));
        return [
          label(city),
          name,
          each(on, (day) => line(day).boardings),
          each(on, (day) => calls(day).length),
          f(mean(loads), 2),
          loads.length ? most(loads) : '-',
          capacity,
          f((100 * loads.filter(Boolean).length) / loads.length),
          each(on, (day) =>
            sum(
              day
                .bus!.runs.filter((run) => run.pattern === pattern)
                .flatMap((run) => run.calls.map((call) => call.denied)),
            ),
          ),
          each(on, (day) => line(day).peakLoad),
        ];
      });
    }),
  ),
  '## Trains: riders a line, service off and on (sums over the seeds)\n',
  table(
    [
      ...['City', 'Kind', 'Lines', 'Boarded off', 'on', 'Station riders alighted off', 'on'],
      ...['Most aboard off', 'on', 'of', 'Waits off: median, 90 %, worst (s)', 'on'],
    ],
    cities.flatMap((city) =>
      (['tram', 'sbahn'] as const).flatMap((kind) => {
        const own = (day: Stored) => lines(day).filter((l) => l.kind === kind);
        const [off, on] = [of(city, false), of(city, true)];
        if (!own(on[0]!).length) return [];
        const total = (list: Stored[], key: 'boardings' | 'riderAlightings') =>
          sum(list.flatMap((day) => own(day).map((l) => l[key])));
        const waited = (list: Stored[]) =>
          list.flatMap((day) =>
            (day.riders?.waits ?? []).flatMap((w) =>
              w.line?.startsWith(kind === 'tram' ? 'Tram ' : 'S-Bahn ') ? w.toS! - w.fromS : [],
            ),
          );
        const peak = (list: Stored[]) =>
          most(list.flatMap((day) => own(day).map((l) => l.peakLoad)));
        return [
          [
            label(city),
            kind,
            own(on[0]!).length,
            ...[total(off, 'boardings'), total(on, 'boardings')],
            ...[total(off, 'riderAlightings'), total(on, 'riderAlightings')],
            ...[peak(off), peak(on)],
            own(on[0]!)[0]!.capacity,
            ...[three(waited(off)), three(waited(on))],
          ],
        ];
      }),
    ),
  ),
  '## Trips by transit\n',
  table(
    [
      ...['City', 'Service', 'Came to a stop', 'Completed', 'Failed', 'Under way'],
      ...['By bus only', 'train only', 'both', 'none', 'Rides a trip'],
      ...['Walk to the stop: median, 90 %, worst (m)', '(s)', 'Waits a trip (s, mean)'],
      ...['Ride a trip (s, mean)', 'Longest ride (s)', 'Door to door (s, median)'],
      'Walks all in all (m, mean)',
    ],
    cities.flatMap((city) =>
      [false, true].map((on) => {
        const list = trips(of(city, on));
        const n = (test: (trip: (typeof list)[number]) => boolean) => list.filter(test).length;
        const bus = (trip: (typeof list)[number]) => trip.lines.some(isBus);
        const train = (trip: (typeof list)[number]) => trip.lines.some((line) => !isBus(line));
        return [
          label(city),
          on ? 'on' : 'off',
          list.length,
          n(({ state }) => state === 'completed'),
          n(({ state }) => state === 'failed'),
          n(({ state }) => state === 'active'),
          n((trip) => bus(trip) && !train(trip)),
          n((trip) => train(trip) && !bus(trip)),
          n((trip) => bus(trip) && train(trip)),
          n(({ lines: ridden }) => !ridden.length),
          f(mean(list.map(({ lines: ridden }) => ridden.length)), 2),
          three(list.map(({ walkInM }) => walkInM)),
          three(list.map(({ walkInS }) => walkInS)),
          f(mean(list.map(({ waitS }) => waitS))),
          f(mean(list.map(({ rideS }) => rideS))),
          list.length ? f(most(list.map(({ longestRideS }) => longestRideS))) : '-',
          f(
            quantile(
              list.flatMap(({ doorToDoorS }) => doorToDoorS ?? []),
              0.5,
            ),
          ),
          f(mean(list.map(({ walkM }) => walkM))),
        ];
      }),
    ),
  ),
  '## Mode shares (person trips started, station riders aside) and cars, a value a seed\n',
  table(
    [
      ...['City', 'Trips off', 'on', 'Walk off (%)', 'on', 'Car off (%)', 'on', 'Transit off (%)'],
      ...['on', 'Transit of local trips off (%)', 'on', 'Car trips started off', 'on'],
      ...['Car delay off (s)', 'on', 'Respawns off', 'on'],
    ],
    cities.map((city) => {
      const both = (value: (day: Stored) => string | number) =>
        [false, true].map((on) => each(of(city, on), value));
      const part = (mode: 'walk' | 'car' | 'transit') =>
        both((day) => f((100 * day.modes.started[mode]) / started(day), 1));
      return [
        label(city),
        ...both(started),
        ...[...part('walk'), ...part('car'), ...part('transit')],
        ...both((day) => f(100 * day.modes.transitShareLocal, 1)),
        ...both((day) => day.modes.started.car),
        ...both((day) => f(day.meanDelayS, 1)),
        ...both((day) => day.respawns),
      ];
    }),
  ),
  '## Waits that ended without a ride, and the 30 min (on, all seeds)\n',
  table(
    [
      ...['City', 'Waits', 'Rode', 'Sent on before 30 min', 'Gave up at 30 min', 'Open at the end'],
      ...[
        'Runs blocked',
        'Riders aboard blocked buses',
        'Longest aboard one (s)',
        'Set down short',
      ],
    ],
    cities.map((city) => {
      const on = of(city, true);
      const waits = on.flatMap((day) => day.riders?.waits ?? []);
      const left = waits.filter((w) => w.then === 'left');
      const stuck = on.flatMap((day) => day.riders?.stuck ?? []);
      return [
        label(city),
        waits.length,
        waits.filter((w) => w.then === 'ride').length,
        left.filter((w) => w.toS! - w.fromS < 1800).length,
        left.filter((w) => w.toS! - w.fromS >= 1800).length,
        waits.filter((w) => w.then === 'open').length,
        sum(
          on.map(
            (day) => (day.bus?.runs ?? []).filter(({ reason }) => reason === 'blocked').length,
          ),
        ),
        sum(stuck.map(({ riders }) => riders)),
        stuck.length ? f(most(stuck.map(({ fromS, toS }) => toS - fromS))) : '-',
        sum(on.map((day) => day.riders?.transit.setDown ?? 0)),
      ];
    }),
  ),
);
const extra = values.extra && existsSync(values.extra) ? sorted(read(values.extra)) : [];
if (extra.length)
  parts.push(
    '## Boarding seconds at half and double, and buses that stand\n',
    'A boarding time of 1 is 2 s on and 1 s off (assumed). "Stand": every bus held between these hours.\n',
    table(
      [
        ...['City', 'Demand', 'Seed', 'Boarding time', 'Stand', 'Boarded a bus', 'Denied'],
        ...[
          'Runs done',
          'cancelled',
          'Dwell with persons in the doors: median, 90 %, worst (s)',
          'All',
        ],
        ...['Late at departure: median, 90 %, worst (s)', 'Wait for a bus: median, 90 %, worst'],
        ...['Gave up', 'Aboard blocked buses', 'Car delay (s)', 'Did not close'],
      ],
      [
        ...days.filter(
          (day) =>
            day.service &&
            extra.some((e) => e.city === day.city && e.seed === day.seed && e.scale === day.scale),
        ),
        ...extra,
      ]
        .sort(
          (a, b) =>
            order.indexOf(a.city) - order.indexOf(b.city) ||
            a.scale - b.scale ||
            a.seed - b.seed ||
            a.boarding - b.boarding,
        )
        .map((day) => {
          const calls = day.bus!.runs.flatMap((run) => run.calls);
          const stood = calls.filter((c) => c.arrivedS !== null && c.departedS !== null);
          const dwell = (list: typeof calls) =>
            three(
              list.map((c) => c.departedS! - c.arrivedS!),
              1,
            );
          const runs = (state: string) => day.bus!.runs.filter((run) => run.state === state).length;
          return [
            ...[day.city, day.scale, day.seed, day.boarding, day.stand?.join(' to ') ?? '-'],
            ...[boarded(day, true), denied(day), runs('done'), runs('cancelled')],
            // At a timing point a bus stands for its departure.
            dwell(
              stood.filter((c) => c.boarded + c.alighted && c.departedS! > c.plannedDepartS + 1),
            ),
            dwell(stood.filter((c) => c.departedS! > c.plannedDepartS + 1)),
            three(stood.map((c) => c.departedS! - c.plannedDepartS)),
            three(waitsOf([day], true)),
            gaveUp(day),
            sum((day.riders?.stuck ?? []).map(({ riders }) => riders)),
            f(day.meanDelayS, 1),
            day.riders?.wrong.join('; ') || '0',
          ];
        }),
    ),
  );
if (values.graph) {
  interface Side {
    nodes: number;
    stops: number;
    kinds: Record<string, { stops: number; noAccess: number; worstM: number | null }>;
    heapMB: number;
    buffersMB: number;
    walkTablesMB: number;
    buildMs: number;
    queryMs: number;
    routed: number;
    persons: number;
    medianWalkS: number | null;
    within300S: number;
    within600S: number;
    withinMax: number;
  }
  const graph = JSON.parse(readFileSync(values.graph, 'utf8')) as {
    city: string;
    walkNodes: number;
    busRuns: number;
    off: Side | null;
    on: Side | null;
  }[];
  const both = (g: (typeof graph)[number], value: (side: Side) => string | number) =>
    [g.off, g.on].map((side) => (side ? value(side) : '-'));
  const pct = (v: number) => f(100 * v);
  parts.push(
    '## The transit graph, without and with buses\n',
    table(
      [
        ...['City', 'Bus runs', 'Stops off', 'on', 'Nodes off', 'on', 'Heap off (MB)', 'on'],
        ...['Typed arrays off (MB)', 'on', 'of them walking tables off', 'on', 'Built in off (ms)'],
        ...['on', 'A query off (ms)', 'on', 'Bus stops no walk link reaches', 'Farthest link (m)'],
      ],
      graph.map((g) => [
        ...[label(g.city), g.busRuns],
        ...both(g, (s) => s.stops),
        ...both(g, (s) => s.nodes),
        ...both(g, (s) => f(s.heapMB, 1)),
        ...both(g, (s) => f(s.buffersMB, 1)),
        ...both(g, (s) => f(s.walkTablesMB, 1)),
        ...both(g, (s) => f(s.buildMs)),
        ...both(g, (s) => f(s.queryMs, 2)),
        g.on?.kinds.bus ? `${g.on.kinds.bus.noAccess} of ${g.on.kinds.bus.stops}` : '-',
        f(g.on?.kinds.bus?.worstM ?? NaN, 1),
      ]),
    ),
    '## Who walks to a stop: persons of the demand (0.15), over the walk network, from home\n',
    table(
      [
        ...[
          'City',
          'Persons',
          'Within 5 min off (%)',
          'on',
          '10 min off',
          'on',
          '15 min off',
          'on',
        ],
        ...['Median walk off (s)', 'on', 'With a trip at 8:00 to another home off (%)', 'on'],
      ],
      graph.map((g) => [
        ...[label(g.city), (g.on ?? g.off)?.persons ?? '-'],
        ...both(g, (s) => pct(s.within300S)),
        ...both(g, (s) => pct(s.within600S)),
        ...both(g, (s) => pct(s.withinMax)),
        ...both(g, (s) => f(s.medianWalkS ?? NaN)),
        ...both(g, (s) => pct(s.routed)),
      ]),
    ),
  );
}
if (values.main) {
  const before = read(values.main).filter((day) => !day.service);
  parts.push(
    '## Off against main\n',
    table(
      ['City', 'Seed', 'Main', 'Hours compared', 'Same hash each hour'],
      days
        .filter((day) => !day.service)
        .map((day) => {
          const main = before.find((d) => d.city === day.city && d.seed === day.seed);
          const n = Math.min(day.hours.length, main?.hours.length ?? 0);
          const same = day.hours
            .slice(0, n)
            .every((hour, i) => hour.stateHash === main!.hours[i]!.stateHash);
          return [day.city, day.seed, main?.code ?? '-', n, n ? (same ? 'yes' : 'NO') : 'no run'];
        }),
    ),
  );
}
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'tables.md'), parts.join('\n'));

// The picture: a row a city. Off is a blue ring, on an orange disc: not by colour alone.
const [OFF, ON, INK, MUTED, GRID] = ['#2a78d6', '#eb6834', '#0b0b0b', '#52514e', '#e4e3df'];
const [ROW, TOP] = [34, 64];
const height = TOP + cities.length * ROW + 34;
const width = 1500;
const text = (x: number, y: number, s: string, extraStyle = '') =>
  `<text x="${x}" y="${y}" font-size="13" fill="${INK}" ${extraStyle}>${s}</text>`;
const small = (x: number, y: number, s: string, anchor = 'start') =>
  `<text x="${x}" y="${y}" font-size="12" fill="${MUTED}" text-anchor="${anchor}">${s}</text>`;
type Draw = (city: string, x: (v: number) => number, y: number) => string;
function panel(title: string, unit: string, max: number, left: number, draw: Draw, span = 220) {
  const x = (v: number) => left + (Math.min(v, max) / max) * span;
  const bottom = TOP + cities.length * ROW;
  return [
    text(left, 22, title, 'font-weight="700"'),
    small(left, 40, unit),
    ...[0, max / 2, max].map(
      (t) =>
        `<line x1="${x(t)}" x2="${x(t)}" y1="54" y2="${bottom}" stroke="${GRID}"/>` +
        small(x(t), bottom + 16, String(t), 'middle'),
    ),
    ...cities.map((city, i) => draw(city, x, TOP + i * ROW + ROW / 2)),
  ].join('\n');
}
const nice = (v: number) => {
  const step = 10 ** Math.floor(Math.log10(v || 1));
  return [1, 2, 4, 5, 10].map((k) => k * step).find((x) => x >= v)!;
};
const ring = (x: number, y: number) =>
  `<circle cx="${x}" cy="${y}" r="4" fill="#fff" stroke="${OFF}" stroke-width="2"/>`;
const disc = (x: number, y: number) =>
  `<circle cx="${x}" cy="${y}" r="4" fill="${ON}" stroke="#fff" stroke-width="1"/>`;
const dumbbell =
  (value: (day: Stored) => number): Draw =>
  (city, x, y) =>
    of(city, false)
      .map((day, i) => {
        const on = of(city, true).find((d) => d.seed === day.seed);
        const yy = y + (i - 1) * 8;
        if (!on) return ring(x(value(day)), yy);
        const [a, b] = [x(value(day)), x(value(on))];
        return `<line x1="${a}" x2="${b}" y1="${yy}" y2="${yy}" stroke="${GRID}" stroke-width="3"/>${ring(a, yy)}${disc(b, yy)}`;
      })
      .join('');
const transitShare = (day: Stored) => (100 * day.modes.started.transit) / started(day);
const waitTop = nice(
  most(cities.map((city) => quantile(waitsOf(of(city, true), true), 0.9)).filter(Number.isFinite)),
);
const riderTop = nice(most(days.map((day) => boarded(day, true))));
const svg =
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="Arial, sans-serif"><rect width="100%" height="100%" fill="#fcfcfb"/>` +
  ring(20, 18) +
  text(30, 22, 'service off') +
  disc(20, 38) +
  text(30, 42, 'service on') +
  cities
    .map((city, i) => text(190, TOP + i * ROW + ROW / 2 + 5, label(city), 'text-anchor="end"'))
    .join('') +
  panel('Boarded a bus', '06:00 to 10:00, a bar a seed', riderTop, 210, (city, x, y) => {
    const on = of(city, true);
    if (!on.some((day) => day.bus)) return small(x(0) + 4, y + 4, 'no line');
    return on
      .map((day, i) => {
        const yy = y + (i - 1) * 8;
        const n = boarded(day, true);
        return `<rect x="${x(0)}" y="${yy - 3}" width="${x(n) - x(0)}" height="6" rx="2" fill="${ON}"/>`;
      })
      .concat(
        small(
          x(most(on.map((day) => boarded(day, true)))) + 6,
          y + 4,
          `mean ${avg(on, (day) => boarded(day, true))}`,
        ),
      )
      .join('');
  }) +
  panel(
    'Transit share',
    '% of person trips started, a mark a seed',
    nice(most(days.map(transitShare))),
    530,
    dumbbell(transitShare),
  ) +
  panel('Wait for a bus', 'median (disc) to 90 % (bar end), s', waitTop, 850, (city, x, y) => {
    const waits = waitsOf(of(city, true), true);
    if (!waits.length) return '';
    const [half, top] = [x(quantile(waits, 0.5)), x(quantile(waits, 0.9))];
    return `<line x1="${half}" x2="${top}" y1="${y}" y2="${y}" stroke="${ON}" stroke-width="3" stroke-linecap="round"/>${disc(half, y)}${small(x(waitTop) + 8, y + 4, `worst ${f(most(waits))}`)}`;
  }) +
  panel(
    'Car delay',
    'mean, s; a mark a seed',
    nice(most(days.map((day) => day.meanDelayS))),
    1220,
    dumbbell((day) => day.meanDelayS),
  ) +
  '</svg>';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
await page.setContent(`<body style="margin:0">${svg}</body>`);
await page.screenshot({ path: join(out, 'riders.png') });
await browser.close();
writeFileSync(join(out, 'riders.svg'), svg + '\n');
console.info(join(out, 'tables.md'));
