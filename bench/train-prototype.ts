import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { chromium } from '@playwright/test';
import { compileRail, type RailGraph } from '../src/network/rail';
import { statefulRailTimetable, trainPositionAt, type TrainTimetable } from '../src/network/trains';
import { railTimetable } from '../src/network/trams';
import { openProject } from '../src/project/open';
import type { TrainDisruption } from '../src/sim/trains/engine';
import { trainLayout } from '../src/sim/trains/layout';
import {
  compare,
  differs,
  explain,
  firstWait,
  incident,
  second,
  start,
  startMover,
  tableFaults,
  WINDOW_S,
  type Watch,
} from './train-compare';

// TASK-423: the stateful train prototype against the old timetable on every rail city: agreement
// over two hours without a delay, then a 120 s dwell and a track closed for 300 s, with and
// without a running margin. With an output directory it draws two cities' time-distance diagrams.
//   node --experimental-strip-types --import ./bench/register.ts bench/train-prototype.ts
//     [OUTDIR] [--city name] [--mover] [--branches] [--track id]
// With `--mover`, the agreement alone, of the mover the engine runs (TASK-454).
// With `--branches`, the stateful branch slots and merge order (TASK-457).
const args = process.argv.slice(2);
const mover = args.includes('--mover');
const branches = args.includes('--branches');
const only = args.includes('--city') ? args[args.indexOf('--city') + 1] : undefined;
const closure = args.includes('--track') ? args[args.indexOf('--track') + 1] : undefined;
const out = args[0] && !args[0].startsWith('--') ? args[0] : undefined;
const DRAWN = ['freiburg', 'philadelphia'];
const AT_S = 1800;
const DWELL_S = 120;
const CLOSED_S = 300;
const MARGIN = 0.05;

const cities: { name: string; rail: RailGraph; table: TrainTimetable }[] = [];
for (const file of readdirSync('fixtures/projects').sort()) {
  const name = file.replace('.cityflows.json', '');
  if (only && name !== only) continue;
  const opened = await openProject(readFileSync(`fixtures/projects/${file}`, 'utf8'));
  if (!opened.ok) throw new Error(`${name}: ${opened.error}`);
  const rail = compileRail(opened.project.city);
  if (!rail) {
    console.log(`${name}: no rail`);
    continue;
  }
  const table = railTimetable(rail);
  cities.push({ name, rail, table: branches ? statefulRailTimetable(rail, table) : table });
}

console.log('\nAgreement over two hours, no delay (differs: more than 1 s or 5 m)');
console.log(
  '| City | Routes | Trains | Same | Largest difference of the same | Differ | of which | Worst | Differ, blocks only | Old table: overlapping pair-seconds per cycle |',
);
for (const { name, rail, table } of cities) {
  const watch = mover ? startMover(rail, table) : start(rail, table);
  const all = compare(watch);
  const off = all.filter(differs),
    same = all.filter((c) => !differs(c));
  const why = new Map<string, number>();
  for (const c of off) {
    const { cause, knockOn } = explain(watch, c);
    const key = knockOn ? `behind a train late for ${cause}` : cause;
    why.set(key, (why.get(key) ?? 0) + 1);
  }
  const blocks = compare(start(rail, table, { layout: trainLayout(rail, table, false) }));
  const old = tableFaults(watch);
  const max = (list: typeof all, key: 'positionM' | 'timeS') =>
    Math.max(0, ...list.map((c) => c[key]));
  console.log(
    `| ${name} | ${table.routes.length} | ${all.length} | ${same.length} | ` +
      `${max(same, 'positionM').toFixed(2)} m, ${max(same, 'timeS').toFixed(2)} s | ${off.length} | ` +
      `${[...why].map(([k, n]) => `${k} ${n}`).join(', ') || '-'} | ` +
      `${off.length ? `${max(off, 'positionM').toFixed(0)} m, ${max(off, 'timeS').toFixed(0)} s` : '-'} | ` +
      `${blocks.filter(differs).length} | ${old.overlaps} in ${table.periodS} s |`,
  );
  if (watch.overlaps || watch.shared) throw new Error(`${name}: bodies overlap`);
  // One line per departure of the period: every cycle differs alike.
  const seen = new Set<string>();
  for (const c of off) {
    const key = `${c.run.route}/${c.positionM.toFixed(0)}/${c.timeS.toFixed(0)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const hold = firstWait(c.run);
    const resource = hold && watch.layout.resources[hold.resource]!;
    const where = !resource
      ? ''
      : resource.kind === 'block'
        ? rail.tracks[resource.track]!.id
        : resource.tracks.map((t) => rail.tracks[t]!.id).join('+');
    console.log(
      `    ${c.run.id}: ${c.positionM.toFixed(0)} m, ${c.timeS.toFixed(1)} s, outside ${c.outsideS.toFixed(1)} s; ` +
        (hold
          ? `${hold.cause} ${where}, for ${watch.trains.runs[hold.by]?.id ?? '-'}, itself ${Math.abs(hold.byDelayS).toFixed(0)} s late`
          : 'unexplained'),
    );
  }
}

if (mover) process.exit();

/** The second stop (or the only one) of the run first due after `AT_S` on the busiest route with
 * stops, else the busiest track. */
function dwellAt(name: string, table: TrainTimetable, watch: Watch) {
  const load = (route: number) => {
    const tracks = new Set(table.routes[route]!.sections.map((s) => s.track));
    return table.departures.filter((d) =>
      table.routes[d.route]!.sections.some((s) => tracks.has(s.track)),
    ).length;
  };
  const route = table.routes
    .map((_, i) => i)
    .filter((i) => watch.layout.lines[i]!.motion.stops.length)
    .sort((a, b) => load(b) - load(a) || a - b)[0];
  if (route === undefined) return null;
  const run = watch.trains.runs.find((r) => r.route === route && r.dueS >= AT_S)!;
  const stop = Math.min(1, watch.layout.lines[route]!.motion.stops.length - 1);
  const call = watch.layout.lines[route]!.motion.stops[stop]!;
  const disruption: TrainDisruption = {
    kind: 'dwell',
    departure: run.departure,
    cycle: run.cycle,
    stop,
    extraS: DWELL_S,
  };
  return { disruption, route, endS: run.dueS + call.arrivalS + call.dwellS + DWELL_S };
}
function closedTrack(rail: RailGraph, table: TrainTimetable) {
  const load = new Float64Array(rail.tracks.length);
  for (const d of table.departures)
    for (const s of table.routes[d.route]!.sections) load[s.track]! += 1;
  const most = Math.max(...load);
  // The middle of the busiest tracks, so trains queue on both sides of it.
  const busiest = rail.tracks.filter((t) => load[t.idx] === most);
  return busiest[Math.floor(busiest.length / 2)]!.idx;
}

console.log('\nFrom the requested times: seconds a train waits outside the map (mean, worst)');
console.log('| City | Old table | Stateful |');
for (const { name, rail, table } of cities) {
  const watch = start(rail, table, { start: 'requested' });
  while (watch.trains.timeS < WINDOW_S - 1e-6) second(watch);
  const waits = watch.trains.runs
    .filter((r) => r.dueS >= 0)
    .map((r) => (r.state === 'waiting' ? WINDOW_S : r.enteredS) - r.dueS);
  const old = table.departures.map((d) => d.timeS - d.requestedS);
  const say = (list: number[]) =>
    `${(list.reduce((a, b) => a + b, 0) / list.length).toFixed(1)}, ${Math.max(...list).toFixed(0)}`;
  console.log(`| ${name} | ${say(old)} | ${say(waits)} |`);
}

console.log(
  `\nIncidents from ${AT_S} s against the same run without them (hit: 5 s later or more)`,
);
console.log(
  '| City | Incident | Margin | Trains hit | Sum of delays | Worst | Standing at once (without) | Recovered after | Overlaps, shared blocks |',
);
const charts: { name: string; title: string; watch: Watch; route: number; marks: string }[] = [];
for (const { name, rail, table } of cities) {
  const probe = start(rail, table);
  const dwell = dwellAt(name, table, probe);
  const track = closure
    ? rail.tracks.findIndex(({ id }) => id === closure)
    : closedTrack(rail, table);
  if (track < 0) throw new Error(`${name}: unknown closure track ${closure}`);
  const cases: { label: string; disruption: TrainDisruption; endS: number; route: number }[] = [];
  if (dwell)
    cases.push({
      label: `dwell +${DWELL_S} s`,
      disruption: dwell.disruption,
      endS: dwell.endS,
      route: dwell.route,
    });
  cases.push({
    label: `${rail.tracks[track]!.id} closed ${CLOSED_S} s`,
    disruption: { kind: 'closeTrack', track, fromS: AT_S, toS: AT_S + CLOSED_S },
    endS: AT_S + CLOSED_S,
    route: table.routes.findIndex((r) => r.sections.some((s) => s.track === track)),
  });
  for (const c of cases)
    for (const marginShare of [0, MARGIN]) {
      const result = incident(
        c.label,
        rail,
        table,
        { disruptions: [c.disruption], marginShare },
        c.endS,
      );
      console.log(
        `| ${name} | ${c.label} | ${marginShare * 100}% | ${result.hit} | ${result.sumS.toFixed(0)} s | ` +
          `${result.maxS.toFixed(0)} s | ${result.queue} (${result.baseQueue}) | ` +
          `${result.recoverS === null ? 'not in two hours' : `${result.recoverS.toFixed(0)} s`} | ${result.overlaps}, ${result.shared} |`,
      );
    }
  if (out && DRAWN.includes(name))
    for (const c of cases)
      charts.push({
        name: `${name}-${c.disruption.kind === 'dwell' ? 'dwell' : 'closed'}`,
        title: `${name[0]!.toUpperCase()}${name.slice(1)}: ${c.label}`,
        watch: start(rail, table, { disruptions: [c.disruption] }),
        route: c.route,
        disruption: c.disruption,
      });
}

// --- time-distance diagrams ---
const INK = { old: '#898781', stopped: '#eb6834', ran: '#2a78d6' };
const esc = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
/** Trains over the tracks of one route, in its distance: the old table grey, the new blue, orange
 * while it stands at a signal. Trains of other routes are drawn where they share its tracks. */
function diagram({ title, watch, route, disruption }: (typeof charts)[number]) {
  const { table, layout, trains } = watch;
  const r = table.routes[route]!;
  const x0 = AT_S - 420,
    x1 = AT_S + 1500;
  const [w, h, left, top] = [1400, 760, 170, 96];
  const X = (t: number) => left + ((t - x0) / (x1 - x0)) * (w - left - 24);
  const Y = (m: number) => top + (m / r.lengthM) * (h - top - 60);
  const on = new Map(r.sections.map((s) => [s.track, s]));
  /** A train's middle in the drawn route's distance, if it is on one of its tracks. */
  const at = (other: number, positionM: number) => {
    const s = table.routes[other]!.sections.find(
      (q) => positionM >= q.startM && positionM <= q.endM,
    );
    const mine = s && on.get(s.track);
    if (!s || !mine) return null;
    const along = positionM - s.startM;
    return mine.startM + (mine.forward === s.forward ? along : mine.endM - mine.startM - along);
  };
  const oldPaths: string[] = [],
    ran: string[] = [],
    stood: string[] = [];
  const draw = (into: string[], points: ([number, number] | null)[]) => {
    let line: string[] = [];
    const end = () => {
      if (line.length > 1) into.push(`<polyline points="${line.join(' ')}"/>`);
      line = [];
    };
    for (const p of points)
      if (p) line.push(`${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`);
      else end();
    end();
  };
  while (trains.timeS < x0 - 1e-6) second(watch);
  const tracks = new Map<number, { p: [number, number]; held: boolean }[]>();
  while (trains.timeS < x1 - 1e-6) {
    second(watch);
    for (const run of trains.active()) {
      if (run.state !== 'running') continue;
      const m = at(run.route, trains.positionM(run));
      if (m === null) continue;
      const list = tracks.get(run.seq) ?? [];
      tracks.set(run.seq, list);
      list.push({
        p: [trains.timeS, m],
        held: run.hold !== null && run.body.w < 1e-4 && Number.isNaN(run.leaveS),
      });
    }
  }
  for (const list of tracks.values()) {
    const gaps = (keep: (i: number) => boolean) =>
      list.flatMap((q, i) => {
        const broken = i > 0 && q.p[0] - list[i - 1]!.p[0] > 1.5;
        return [...(broken ? [null] : []), keep(i) ? q.p : null];
      });
    draw(
      ran,
      gaps(() => true),
    );
    draw(
      stood,
      gaps((i) => list[i]!.held),
    );
  }
  for (const run of trains.runs) {
    const route2 = table.routes[run.route]!;
    const points: ([number, number] | null)[] = [];
    for (
      let t = Math.max(x0, Math.ceil(run.dueS));
      t < Math.min(x1, run.dueS + route2.durationS);
      t++
    ) {
      const m = at(run.route, trainPositionAt(route2, t - run.dueS).positionM);
      points.push(m === null ? null : [t, m]);
    }
    draw(oldPaths, points);
  }
  const stops = layout.lines[route]!.motion.stops.map((s) => ({
    m: s.atM,
    name: s.stop >= 0 ? r.stops[s.stop]!.name : 'Terminal',
  }));
  let lastY = -99;
  const labels = stops.map((s) => {
    const y = Y(s.m);
    const crowded = y - lastY < 13;
    if (!crowded) lastY = y;
    return (
      `<line x1="${left}" x2="${w - 24}" y1="${y}" y2="${y}" stroke="#e1e0d9"/>` +
      (crowded
        ? ''
        : `<text x="${left - 8}" y="${y + 4}" text-anchor="end">${esc(s.name.slice(0, 24))}</text>`)
    );
  });
  const ticks: string[] = [];
  for (let t = Math.ceil(x0 / 300) * 300; t <= x1; t += 300)
    ticks.push(
      `<line x1="${X(t)}" x2="${X(t)}" y1="${top}" y2="${h - 60}" stroke="#eeede8"/>` +
        `<text x="${X(t)}" y="${h - 40}" text-anchor="middle">${t / 60} min</text>`,
    );
  let mark: string;
  if (disruption.kind === 'closeTrack') {
    const s = on.get(disruption.track)!;
    const y = Y(s.startM) - 5,
      height = Math.max(10, Y(s.endM) - Y(s.startM) + 10);
    mark =
      `<rect x="${X(disruption.fromS)}" y="${y}" width="${X(disruption.toS) - X(disruption.fromS)}" height="${height}" fill="#e1e0d9"/>` +
      `<text x="${X(disruption.fromS) + 6}" y="${y - 5}" fill="#0b0b0b">closed</text>`;
  } else {
    const run = trains.runs.find(
      (q) => q.departure === disruption.departure && q.cycle === disruption.cycle,
    )!;
    const call = run.calls[disruption.stop]!;
    mark = `<text x="${X(call.arrivalS) + 6}" y="${Y(layout.lines[run.route]!.motion.stops[disruption.stop]!.atM) - 7}" fill="#0b0b0b">+${disruption.extraS} s</text>`;
  }
  const key = (x: number, color: string, width: number, label: string, dash = '') =>
    `<line x1="${x}" x2="${x + 28}" y1="66" y2="66" stroke="${color}" stroke-width="${width}"${dash}/><text x="${x + 36}" y="70">${label}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="Arial, sans-serif" font-size="12" fill="#52514e">
<rect width="100%" height="100%" fill="#fcfcfb"/>
<text x="24" y="30" font-size="18" font-weight="bold" fill="#0b0b0b">${esc(title)}, from minute ${AT_S / 60}</text>
<text x="24" y="50">Every train on the tracks of ${esc(r.id)} (${(r.lengthM / 1000).toFixed(1)} km), its middle over time; synthetic service</text>
${key(24, INK.old, 2, 'old timetable', ' stroke-dasharray="5 4"')}${key(160, INK.ran, 2, 'stateful train')}${key(300, INK.stopped, 4, 'standing at a signal')}
${ticks.join('\n')}
${labels.join('\n')}
${mark}
<text x="${left}" y="${h - 18}">distance along the route downward, simulation time to the right</text>
<g fill="none" stroke-linejoin="round" stroke="${INK.old}" stroke-width="2" stroke-dasharray="5 4">${oldPaths.join('\n')}</g>
<g fill="none" stroke-linejoin="round" stroke="${INK.ran}" stroke-width="2">${ran.join('\n')}</g>
<g fill="none" stroke-linecap="butt" stroke="${INK.stopped}" stroke-width="4">${stood.join('\n')}</g>
</svg>
`;
}
if (out && charts.length) {
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  for (const chart of charts) {
    const svg = diagram(chart);
    writeFileSync(`${out}/${chart.name}.svg`, svg);
    const page = await browser.newPage({ viewport: { width: 1400, height: 760 } });
    await page.setContent(`<body style="margin:0">${svg}</body>`);
    await page.screenshot({ path: `${out}/${chart.name}.png` });
    await page.close();
    console.log(`${out}/${chart.name}.png`);
  }
  await browser.close();
}
console.log(`\nWindow ${WINDOW_S} s.`);
