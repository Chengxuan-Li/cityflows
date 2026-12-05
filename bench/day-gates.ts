import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { realPlaceBuilds } from './bundled-cities';
import { dayReport, type StoredRun } from './day-run';
import { openSums } from './day-transit';

// TASK-458: the rules on a directory of `bench/day-run.ts` runs with transit off and on, its city
// table, the outcome of each run, and two pictures. Usage:
//   node --experimental-strip-types --import ./bench/register.ts bench/day-gates.ts <out> <runs dir>
//     [--name mornings] [--main <runs dir of main>] [--repeat <runs dir>]
// `--main`: rule 1, the hashes of the off runs at each hour against main's. `--repeat`: runs made
// again. Rules 1 to 3 pass or fail; 4 and 5 are in the table.

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string', default: 'mornings' },
    main: { type: 'string' },
    repeat: { type: 'string' },
  },
});
const [out, from] = positionals;
if (!out || !from) throw new Error('Usage: day-gates <out dir> <runs dir> [options]');
const order = Object.keys(realPlaceBuilds);
type Kind = 'off' | 'buses' | 'buses-trains';
const kindOf = (r: StoredRun): Kind => (r.trains ? 'buses-trains' : r.buses ? 'buses' : 'off');
const read = (dir: string) =>
  readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as StoredRun)
    .sort(
      (a, b) =>
        order.indexOf(a.city) - order.indexOf(b.city) ||
        kindOf(a).length - kindOf(b).length ||
        a.seed - b.seed,
    );
const runs = read(from);
const cities = order.filter((city) => runs.some((r) => r.city === city));
const of = (city: string, kind: Kind) => runs.filter((r) => r.city === city && kindOf(r) === kind);
const find = (list: StoredRun[], { city, seed }: StoredRun, kind: Kind) =>
  list.find((r) => r.city === city && r.seed === seed && kindOf(r) === kind);

const row = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`;
const table = (columns: string, rows: (string | number)[][]) => {
  const head = columns.split('|').map((name) => name.trim());
  const rule = head.map((_, i) => (i ? '---:' : '---'));
  return [row(head), row(rule), ...rows.map(row)].join('\n') + '\n';
};
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
const mean = (v: number[]) => (v.length ? sum(v) / v.length : NaN);
const most = (v: number[]) => v.reduce((a, b) => Math.max(a, b), -Infinity);
const f = (v: number, digits = 0) => (Number.isFinite(v) ? v.toFixed(digits) : '-');
const clock = (timeS: number) => {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(Math.floor(timeS / 3600))}:${two(Math.floor(timeS / 60) % 60)}`;
};
const counts = (list: Record<string, number>[]) => {
  const total: Record<string, number> = {};
  for (const one of list)
    for (const [key, n] of Object.entries(one)) total[key] = (total[key] ?? 0) + n;
  const cells = Object.entries(total).sort();
  return cells.map(([key, n]) => `${key} ${n}`).join(', ') || '0';
};
const total = (c: Record<string, number>) => sum(Object.values(c));
const id = (r: StoredRun) => `${r.city} seed ${r.seed} ${kindOf(r)}`;
const busesOf = (r: StoredRun) => r.transit?.buses ?? null;
const cars = (r: StoredRun) => ({
  delay: r.finished ? r.meanDelayS : NaN,
  respawns: r.hours.at(-1)?.respawns ?? NaN,
  completed: r.hours.at(-1)?.completed ?? NaN,
  gridlocked: r.hours.at(-1)?.gridlocked ?? NaN,
});

// The rules.
const planned = ['cancelled', 'before_start', 'no_vehicle', 'blocked', 'replanned'];
const longStandS = 1800;
const off = runs.filter((r) => kindOf(r) === 'off');
const on = runs.filter((r) => kindOf(r) !== 'off' && r.transit);
const verdicts: {
  rule: string;
  checked: number;
  of: string;
  wrong: string[];
  /** Listed, never a failure. */
  reported?: true;
}[] = [];
function rule(name: string, list: StoredRun[], wrong: (r: StoredRun) => string[], reported?: true) {
  verdicts.push({
    rule: name,
    checked: list.length,
    of: 'runs',
    wrong: list.flatMap((r) => wrong(r).map((why) => `${id(r)}: ${why}`)),
    ...(reported && { reported }),
  });
}
// Owner, 2026-12-05: the 1,800 s rules of rule 2 apply below saturation only. A run with
// gridlocked car trips is past saturation: a bus there stands in the cars' queue, which is the
// jam, not the service (TASK-458 repair item 11). Its stands are listed, not failed.
const saturated = (r: StoredRun) => (r.hours.at(-1)?.gridlocked ?? 0) > 0;
function sameHashes(name: string, list: StoredRun[], others: StoredRun[]) {
  let hours = 0;
  const wrong: string[] = [];
  for (const r of list) {
    const other = find(others, r, kindOf(r));
    if (!other) continue;
    for (const [i, { timeS, stateHash }] of r.hours.entries()) {
      const there = other.hours[i];
      if (!there) break;
      hours++;
      if (there.stateHash !== stateHash) wrong.push(`${id(r)} at ${clock(timeS)}`);
    }
  }
  verdicts.push({ rule: name, checked: hours, of: 'hours', wrong });
}
if (values.main) sameHashes('1. off equals main, hash at each hour', off, read(values.main));
if (values.repeat)
  sameHashes('repeated runs have the same hash at each hour', runs, read(values.repeat));
rule(
  'a city without a line is the same on as off',
  on.filter((r) => kindOf(r) === 'buses' && !busesOf(r)),
  (r) =>
    r.hours.at(-1)?.stateHash === find(off, r, 'off')?.hours.at(-1)?.stateHash
      ? []
      : ['another hash'],
);
rule('2. no bus respawned or failed', on.filter(busesOf), (r) =>
  Object.entries(busesOf(r)!.cancelled)
    .filter(([why]) => !planned.includes(why))
    .map(([why, n]) => `${n} ${why}`),
);
const standsOver = (r: StoredRun) => {
  const told = new Set(busesOf(r)?.blocked.map(({ block }) => block));
  const long = [
    ...(busesOf(r)?.stands ?? []).map((s) => ({
      ...s,
      what: `${s.block} at ${s.at}${told.has(s.block!) ? ', listed as blocked' : ', not listed'}`,
    })),
    ...(r.transit!.trains?.stands ?? []).map((s) => ({ ...s, what: `${s.id}, ${s.at || '-'}` })),
  ];
  return long
    .filter(({ s }) => s > longStandS)
    .map(({ what, fromS, s }) => `${what}, from ${clock(fromS)} for ${f(s)} s`);
};
const below = on.filter((r) => !saturated(r));
const past = on.filter(saturated);
rule('2. no bus or train standing over 1,800 s (below saturation)', below, standsOver);
rule('2. bus or train standing over 1,800 s past saturation', past, standsOver, true);
rule('2. no bus past the end of its lane at the end', on, (r) =>
  // Of a run made before the column, unknown.
  (busesOf(r)?.pastEnd ?? []).map(({ block, at, beyondM }) => `${block} at ${at}, ${f(beyondM)} m`),
);
const leaveWait = (r: StoredRun) => busesOf(r)?.waitsToLeave.maxS ?? 0;
const leaveOver = (r: StoredRun) => (leaveWait(r) > longStandS ? [`${f(leaveWait(r))} s`] : []);
rule('2. no bus waiting over 1,800 s to leave a stop (below saturation)', below, leaveOver);
rule('2. bus waiting over 1,800 s to leave a stop past saturation', past, leaveOver, true);
rule('2. every run done, cancelled or open with a reason; calls and trains add up', on, (r) =>
  openSums({ buses: busesOf(r), trains: r.transit!.trains }),
);
const riding = on.filter((r) => r.transit!.riders);
rule('3. boarded = alighted + aboard, for buses and trains', riding, (r) =>
  openSums({ riders: r.transit!.riders }),
);
rule('3. nobody waiting over 1,800 s at the end, or boarded after it', riding, (r) => {
  const { longestOpenWaitS, waits } = r.transit!.riders!;
  const worstS = Math.max(longestOpenWaitS, waits.maxS);
  // A step over, in which the rule ends the wait.
  return worstS > 1800.2 ? [`${f(worstS, 1)} s`] : [];
});

// The city table.
const wallOf = (r: StoredRun) => mean(r.timing.hourWallS);
const pair = (city: string, value: (r: StoredRun) => number, digits = 0) =>
  `${f(mean(of(city, 'off').map(value)), digits)}, ${f(mean(of(city, 'buses').map(value)), digits)}`;
const busRuns = (city: string) => of(city, 'buses').flatMap((r) => busesOf(r) ?? []);
const cityTable = table(
  'City | Bus runs done of due | Cancelled | Open at the end | Detours | Spared jams | Late: mean, worst (s) | Headway off plan (s) | Longest bus stand (s) | Worst wait to leave a stop (s) | Boarded a bus | Denied | Gave up | Car delay off, on (s) | Respawns off, on | Gridlocked off, on | Cars completed off, on | Step time, on over off',
  cities.map((city) => {
    const list = busRuns(city);
    const riders = of(city, 'buses').flatMap((r) => r.transit?.riders ?? []);
    const of3 = (value: (x: (typeof riders)[number]) => number) => sum(riders.map(value));
    return [
      city,
      ...(list.length
        ? [
            `${sum(list.map((b) => b.done))} of ${sum(list.map((b) => b.runs))}`,
            counts(list.map((b) => b.cancelled)),
            counts(list.map((b) => b.open)),
            counts(list.map((b) => b.detours)),
            sum(list.map((b) => b.sparedJams)),
            `${f(mean(list.map((b) => b.lateness.meanS)))}, ${f(most(list.map((b) => b.lateness.maxS)))}`,
            f(mean(list.map((b) => b.headwayDeviation.meanS))),
            f(most(list.map((b) => b.longestStand.s))),
            f(most(of(city, 'buses').map(leaveWait))),
            of3((x) => x.bus.boarded),
          ]
        : ['no line', ...Array<string>(9).fill('-')]),
      of3((x) => x.denied),
      of3((x) => x.gaveUp),
      pair(city, (r) => cars(r).delay, 1),
      pair(city, (r) => cars(r).respawns, 1),
      pair(city, (r) => cars(r).gridlocked, 1),
      pair(city, (r) => cars(r).completed),
      f(mean(of(city, 'buses').map(wallOf)) / mean(of(city, 'off').map(wallOf)), 2),
    ];
  }),
);

// Each run with stateful trains beside the run of its seed with them on the timetable.
const trainRows = runs
  .filter((r) => kindOf(r) === 'buses-trains' && r.transit?.trains)
  .map((r) => {
    const { trains: t, riders, buses } = r.transit!;
    const base = find(runs, r, 'buses');
    const { s, cause } = t!.longestStand;
    const rail = riders && `${base?.transit?.riders?.rail.boarded ?? '-'}, ${riders.rail.boarded}`;
    return [
      ...[r.city, r.seed, t!.entered, t!.left, t!.inMap, t!.outside ?? '-', t!.late ?? '-'],
      ...[f(t!.delayS ?? NaN), `${f(s)}${cause ? ` (${cause})` : ''}`],
      ...[
        f(t!.longestOutsideS ?? NaN),
        `${base?.transit?.trains?.closures ?? '-'}, ${t!.closures}`,
      ],
      rail ?? '-',
      `${base ? f(cars(base).delay, 1) : '-'}, ${f(cars(r).delay, 1)}`,
      `${base ? cars(base).respawns : '-'}, ${cars(r).respawns}`,
      buses ? `${buses.done} of ${buses.runs}` : '-',
    ];
  });
const trainTable = table(
  'City | Seed | Entered | Left | In the map | Outside | Over 5 s late | Summed delay (s) | Longest stand (s) | Longest outside (s) | Closures, timetable and stateful | Boarded a train, timetable and stateful | Car delay (s), timetable and stateful | Respawns, timetable and stateful | Bus runs',
  trainRows,
);

const verdictOf = (r: StoredRun) => {
  if (kindOf(r) === 'off') return '-';
  const bad = verdicts.filter(
    ({ wrong, reported }) => !reported && wrong.some((w) => w.startsWith(`${id(r)}:`)),
  );
  return bad.length ? `fails ${bad.map((v) => v.rule).join('; ')}` : 'passes';
};
const outcomes = table(
  'City | Seed | Transit | Until | Cars completed | Failed | Open | Respawns | Gridlocked | Car delay (s) | Bus runs done | Cancelled | Open | Bus stands of 300 s | Riders boarded, aboard, gave up | Rules 2 and 3 | Wall (s a simulated hour) | State hash',
  runs.map((r) => {
    const b = busesOf(r);
    const x = r.transit?.riders;
    const last = r.hours.at(-1);
    const until = last ? clock(last.timeS) : 'none';
    return [
      ...[r.city, r.seed, kindOf(r), r.finished ? until : `${until}, cut at ${r.limitMin} min`],
      ...[last?.completed ?? '-', last?.failed ?? '-', last ? last.driving + last.queued : '-'],
      ...[last?.respawns ?? '-', last?.gridlocked ?? '-', f(cars(r).delay, 1)],
      ...(b
        ? [`${b.done} of ${b.runs}`, counts([b.cancelled]), counts([b.open]), b.stands.length]
        : ['-', '-', '-', '-']),
      x ? `${x.bus.boarded + x.rail.boarded}, ${x.bus.aboard + x.rail.aboard}, ${x.gaveUp}` : '-',
      ...[verdictOf(r), f(wallOf(r), 1), last?.stateHash ?? '-'],
    ];
  }),
);
const stands = table(
  'City | Seed | Transit | Block | At | From | Seconds | In the engine',
  runs.flatMap((r) =>
    (busesOf(r)?.stands ?? []).map((s) => [
      ...[r.city, r.seed, kindOf(r), s.block ?? s.id, s.at, clock(s.fromS), f(s.s)],
      busesOf(r)!.blocked.some(({ block }) => block === s.block) ? 'listed as blocked' : '-',
    ]),
  ),
);
const openRuns = table(
  'City | Seed | Transit | Run | State | Planned from | Delay (s)',
  runs.flatMap((r) =>
    (busesOf(r)?.openRuns ?? []).map((o) => [
      ...[r.city, r.seed, kindOf(r), o.run, o.state, clock(o.plannedS), f(o.delayS ?? NaN)],
    ]),
  ),
);

const gates = verdicts
  .map(({ rule, checked, of, wrong, reported }) => {
    const list = wrong.slice(0, 12).map((w) => `\n  - ${w}`);
    if (wrong.length > 12) list.push(`\n  - and ${wrong.length - 12} more`);
    const verdict = reported ? 'reported' : wrong.length ? 'FAIL' : 'pass';
    return `- ${verdict}: ${rule}. ${checked} ${of}${list.join('')}`;
  })
  .join('\n');
mkdirSync(out, { recursive: true });
writeFileSync(
  join(out, `${values.name}.md`),
  [
    `Code ${runs[0]?.code}, ${runs.length} runs. Synthetic traffic and service, not observed.`,
    `## Rules\n\n${gates}`,
    `## Cities\n\nRuns, spared jams and riders are sums over the seeds, the rest means.\n\n${cityTable}`,
    ...(trainRows.length ? [`## Trains\n\n${trainTable}`] : []),
    `## Every run\n\n${outcomes}`,
    `## Bus stands of 300 s or longer\n\n${stands}`,
    `## Runs late or not started at the end\n\n${openRuns}`,
  ].join('\n\n'),
);
writeFileSync(join(out, `${values.name}-counts.md`), dayReport(runs));

// Pictures: one row a city; off a blue ring and on an orange disc, so not by colour alone.
const [OFF, ON, INK, MUTED, GRID] = ['#2a78d6', '#eb6834', '#0b0b0b', '#52514e', '#e4e3df'];
const ROW = 36;
const TOP = 64;
const height = TOP + cities.length * ROW + 44;
const text = (x: number, y: number, s: string, extra = '') =>
  `<text x="${x}" y="${y}" font-size="13" fill="${INK}" ${extra}>${s}</text>`;
const muted = `style="fill:${MUTED};font-size:12px"`;
function niceMax(list: number[]) {
  const v = most(list.filter(Number.isFinite));
  if (!(v > 0)) return 1;
  const step = 10 ** Math.floor(Math.log10(v));
  return Math.ceil(v / step) * step;
}
function panel(
  title: string,
  unit: string,
  max: number,
  left: number,
  width: number,
  draw: (city: string, x: (v: number) => number, y: number) => string,
) {
  const x = (v: number) => left + (Math.max(0, Math.min(v, max)) / max) * width;
  const bottom = TOP + cities.length * ROW;
  const grid = [0, max / 2, max].map(
    (t) =>
      `<line x1="${x(t)}" x2="${x(t)}" y1="54" y2="${bottom}" stroke="${GRID}"/>` +
      text(x(t), bottom + 16, String(t), `text-anchor="middle" ${muted}`),
  );
  return [
    text(left, 22, title, 'font-weight="700"'),
    text(left, 40, unit, muted),
    ...grid,
    ...cities.map((city, i) => draw(city, x, TOP + i * ROW + ROW / 2)),
  ].join('\n');
}
const line = (x1: number, x2: number, y: number) =>
  `<line x1="${x1}" x2="${x2}" y1="${y}" y2="${y}" stroke="${GRID}" stroke-width="3"/>`;
const ring = (x: number, y: number) =>
  `<circle cx="${x}" cy="${y}" r="4" fill="#fff" stroke="${OFF}" stroke-width="2"/>`;
const disc = (x: number, y: number) =>
  `<circle cx="${x}" cy="${y}" r="4" fill="${ON}" stroke="#fff"/>`;
/** The marks of a city's seeds, one below the other. */
const perSeed = <T>(list: T[], y: number, draw: (item: T, y: number) => string) =>
  list.map((item, i) => draw(item, y + (i - (list.length - 1) / 2) * 9)).join('');
const dumbbell =
  (value: (r: StoredRun) => number) => (city: string, x: (v: number) => number, y: number) =>
    perSeed(of(city, 'off'), y, (r, yy) => {
      const other = find(runs, r, 'buses');
      const [a, b] = [value(r), other ? value(other) : NaN];
      return [
        Number.isFinite(a + b) ? line(x(a), x(b), yy) : '',
        Number.isFinite(a) ? ring(x(a), yy) : '',
        Number.isFinite(b) ? disc(x(b), yy) : '',
      ].join('');
    });
const names = cities
  .map((city, i) => text(150, TOP + i * ROW + ROW / 2 + 5, city, 'text-anchor="end"'))
  .join('');
const browser = await chromium.launch();
async function picture(name: string, width: number, ...body: string[]) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="Arial, sans-serif"><rect width="100%" height="100%" fill="#fcfcfb"/>${body.join('\n')}</svg>`;
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
  await page.setContent(`<body style="margin:0">${svg}</body>`);
  await page.screenshot({ path: join(out!, `${name}.png`) });
  writeFileSync(join(out!, `${name}.svg`), svg);
}
const shown = runs.filter((r) => kindOf(r) !== 'buses-trains');
const pairPanel = (title: string, unit: string, left: number, value: (r: StoredRun) => number) =>
  panel(title, unit, niceMax(shown.map(value)), left, 260, dumbbell(value));
await picture(
  `${values.name}-cars`,
  1060,
  names,
  ring(20, 18) + text(30, 22, 'transit off') + disc(20, 38) + text(30, 42, 'transit on'),
  pairPanel('Car delay', 'mean, s; a mark a seed', 170, (r) => cars(r).delay),
  pairPanel('Respawns of cars', 'a mark a seed', 470, (r) => cars(r).respawns),
  pairPanel('Cars completed', 'a mark a seed', 770, (r) => cars(r).completed),
);
const lateMax = niceMax(cities.flatMap((c) => busRuns(c).map((b) => b.lateness.maxS)));
const boarded = (r: StoredRun) => r.transit?.riders?.bus.boarded ?? 0;
const boardedMax = niceMax(cities.flatMap((c) => of(c, 'buses').map(boarded)));
await picture(
  `${values.name}-buses`,
  1260,
  names,
  panel('Bus runs', '% of those due by the end, all seeds', 100, 170, 200, (city, x, y) => {
    const list = busRuns(city);
    if (!list.length) return text(x(0) + 4, y + 4, 'no line', muted);
    const due = sum(list.map((b) => b.runs));
    const done = sum(list.map((b) => b.done));
    const open = sum(list.map((b) => total(b.open)));
    const bar = (a: number, b: number, style: string) =>
      b > a
        ? `<rect x="${x((100 * a) / due) + 1}" y="${y - 6}" width="${Math.max(0, x((100 * b) / due) - x((100 * a) / due) - 2)}" height="12" ${style}/>`
        : '';
    return (
      bar(0, done, `fill="${OFF}"`) +
      bar(done, done + open, `fill="#fff" stroke="${OFF}" stroke-width="1.5"`) +
      bar(done + open, due, `fill="${ON}"`) +
      text(x(100) + 8, y + 4, `${done}, ${open}, ${due - done - open}`, muted)
    );
  }),
  text(170, height - 8, 'blue done, outline open at the end, orange cancelled (counts)', muted),
  panel(
    'Late at departure',
    'a seed: mean (disc) to worst (tick), s',
    lateMax,
    500,
    260,
    (city, x, y) =>
      perSeed(
        busRuns(city),
        y,
        ({ lateness: { meanS, maxS } }, yy) =>
          line(x(meanS), x(maxS), yy) +
          `<line x1="${x(maxS)}" x2="${x(maxS)}" y1="${yy - 4}" y2="${yy + 4}" stroke="${INK}" stroke-width="2"/>` +
          disc(x(meanS), yy),
      ),
  ),
  panel('Boarded a bus', 'persons; a mark a seed', boardedMax, 860, 200, (city, x, y) => {
    if (!busRuns(city).length) return '';
    const gaveUp = sum(of(city, 'buses').map((r) => r.transit?.riders?.gaveUp ?? 0));
    const denied = sum(of(city, 'buses').map((r) => r.transit?.riders?.denied ?? 0));
    const label = [gaveUp ? `${gaveUp} gave up` : '', denied ? `${denied} denied` : '']
      .filter(Boolean)
      .join(', ');
    return (
      perSeed(of(city, 'buses'), y, (r, yy) => disc(x(boarded(r)), yy)) +
      (label ? text(x(boardedMax) + 12, y + 4, label, muted) : '')
    );
  }),
);
await browser.close();
console.info(gates);
process.exitCode = verdicts.some(({ wrong, reported }) => !reported && wrong.length) ? 1 : 0;
