import { mkdirSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { chromium } from '@playwright/test';
import type { BusRecord, BusRun } from '../src/sim/bus';
import { lineHour, type LineName } from '../tests/sim/bus-fixtures';

// TASK-424: five buses of a made-up line on the town and on the grid for an hour among cars. Prints
// delay, dwell and headway tables and, with an output directory, draws the time-distance diagrams.
//   node --experimental-strip-types --import ./bench/register.ts bench/bus-prototype.ts [OUTDIR]
const out = process.argv[2];
const INK = ['#0072b2', '#d55e00', '#009e73', '#cc3f8c', '#5b4bb5'];
const HEADWAY_S = 480;

interface Point {
  t: number;
  m: number;
}
interface Result {
  name: string;
  title: string;
  startS: number;
  runs: BusRun[];
  records: BusRecord[];
  /** Per bus: the distance driven, once a second while it is on the streets. */
  tracks: Point[][];
  /** Distance along the line of each stop, as the first bus drove it. */
  stopsM: number[];
}

function cars(engine: ReturnType<typeof lineHour>['engine'], count: number) {
  const outcomes = engine.metrics().tripOutcomes!.slice(0, count);
  const done = outcomes.filter((o) => o.mode === 'car' && o.arrivedS !== null);
  const travel = done.reduce((sum, o) => sum + o.arrivedS! - o.departedS!, 0) / done.length;
  return {
    done: done.length,
    travel,
    respawns: outcomes.reduce((sum, o) => sum + o.respawns, 0),
    failed: outcomes.filter((o) => o.failReason !== null).length,
  };
}

function run(
  name: LineName,
  share: number,
  seed: number,
  title: string,
  file: string,
  adjust?: (runs: BusRun[]) => void,
): Result {
  const { engine, scenario, runs, steps, carTrips } = lineHour(name, share, {
    seed,
    headwayS: HEADWAY_S,
    adjust,
  });
  const driven = runs.map(() => 0);
  const tracks: Point[][] = runs.map(() => []);
  const stopsM: number[] = [];
  let hardest = 0;
  let hardStops = 0;
  const speeds = runs.map(() => 0);
  for (let i = 0; i < steps; i++) {
    engine.step();
    const snapshot = engine.snapshot();
    for (let k = snapshot.count - 1; k >= 0 && snapshot.id[k]! > carTrips; k--) {
      const bus = snapshot.id[k]! - carTrips - 1;
      const speed = snapshot.speed[k]!;
      driven[bus]! += speed * 0.1;
      const braking = speeds[bus]! > 0.5 ? (speeds[bus]! - speed) / 0.1 : 0;
      if (braking > 8) hardStops++;
      else hardest = Math.max(hardest, braking);
      speeds[bus] = speed;
      if (i % 10 === 0) tracks[bus]!.push({ t: engine.timeS, m: driven[bus]! });
    }
    if (stopsM.length < engine.buses()[0]!.calls.length) stopsM.push(driven[0]!);
  }
  const records = engine.buses();
  const before = lineHour(name, share, { seed, buses: false });
  before.engine.step(steps);
  const [without, withBuses] = [cars(before.engine, carTrips), cars(engine, carTrips)];
  console.log(`\n### ${title}\n`);
  console.log(
    `${carTrips} person and car trips. Cars without buses: ${without.done} arrived, ` +
      `${without.travel.toFixed(1)} s, ${without.respawns} respawns, ${without.failed} failed; with the five buses: ` +
      `${withBuses.done}, ${withBuses.travel.toFixed(1)} s, ${withBuses.respawns}, ${withBuses.failed}. ` +
      `Buses out: ${records.filter((r) => r.exitedS !== null).length} of ${records.length}; ` +
      `spared jams ${records.reduce((sum, r) => sum + r.sparedJams, 0)}; respawned ` +
      `${records.reduce((sum, r) => sum + engine.inspect(r.vehicle)!.respawns, 0)}; hardest braking of a bus ` +
      `${hardest.toFixed(1)} m/s² apart from ${hardStops} steps over 8 m/s².\n`,
  );
  console.log(
    '| Bus | Off | Calls | By detour | Mean dwell (s) | Held (s) | Wait for a gap in a bay: mean, worst (s) | In bay / in lane at a bay | Late at stops: mean, worst (s) | Late at the end (s) |',
  );
  console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  const clock = (t: number) =>
    `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);
  records.forEach((r, b) => {
    const planned = runs[b]!.stops;
    const left = r.calls.filter((c) => Number.isFinite(c.departS));
    const late = left.map((c, i) => c.departS - planned[i]!.departS!);
    const bay = left.filter((_, i) => planned[i]!.bay === 'layby');
    const waits = bay.filter((c) => c.inBay).map((c) => c.departS - c.readyS);
    console.log(
      `| ${b + 1} | ${clock(r.departedS ?? NaN)} | ${r.calls.length} of ${planned.length} | ${r.calls.filter((c) => c.detoured).length} | ` +
        `${mean(left.map((c) => c.readyS - c.arriveS - c.heldS)).toFixed(1)} | ${left.reduce((sum, c) => sum + c.heldS, 0).toFixed(0)} | ` +
        `${mean(waits).toFixed(1)}, ${Math.max(0, ...waits).toFixed(1)} | ${bay.filter((c) => c.inBay).length} / ${bay.filter((c) => !c.inBay).length} | ` +
        `${mean(late).toFixed(0)}, ${Math.max(...late).toFixed(0)} | ${late.at(-1)!.toFixed(0)} |`,
    );
  });
  console.log(
    `\n| Stop | ${runs[0]!.stops.map((s, i) => `${i + 1}${s.bay === 'layby' ? ' bay' : ''}${s.timingPoint ? ' T' : ''}`).join(' | ')} |`,
  );
  console.log(`| --- | ${runs[0]!.stops.map(() => '---:').join(' | ')} |`);
  const headways = runs[0]!.stops.map((_, i) =>
    records.slice(1).flatMap((r, b) => {
      const gap = (r.calls[i]?.departS ?? NaN) - (records[b]!.calls[i]?.departS ?? NaN);
      return Number.isFinite(gap) ? [gap] : [];
    }),
  );
  const sd = (v: number[]) => Math.sqrt(mean(v.map((x) => (x - HEADWAY_S) ** 2)));
  console.log(
    `| Headway, shortest to longest (s) | ${headways.map((h) => `${Math.min(...h).toFixed(0)} to ${Math.max(...h).toFixed(0)}`).join(' | ')} |`,
  );
  console.log(
    `| Deviation from ${HEADWAY_S} s, rms / headway | ${headways.map((h) => (sd(h) / HEADWAY_S).toFixed(2)).join(' | ')} |`,
  );
  return { name: file, title, startS: scenario.startS, runs, records, tracks, stopsM };
}

function diagram({ title, startS, runs, records, tracks, stopsM }: Result) {
  const w = 1400;
  const h = 780;
  const [left, right, top, bottom] = [150, 24, 92, 60];
  const x1 = Math.min(
    3600,
    Math.max(...tracks.flatMap((t) => t.slice(-1)).map((p) => p.t - startS)) + 60,
  );
  const y1 = Math.max(...tracks.flatMap((t) => t.map((p) => p.m)));
  const X = (t: number) => left + ((t - startS) / x1) * (w - left - right);
  const Y = (m: number) => top + (m / y1) * (h - top - bottom);
  const parts: string[] = [];
  for (let t = 0; t <= x1; t += 300)
    parts.push(
      `<line x1="${X(startS + t)}" x2="${X(startS + t)}" y1="${top}" y2="${h - bottom}" stroke="#eeede8"/>` +
        `<text x="${X(startS + t)}" y="${h - bottom + 18}" text-anchor="middle">${t / 60} min</text>`,
    );
  stopsM.forEach((m, i) => {
    const stop = runs[0]!.stops[i]!;
    const kind = `${stop.bay === 'layby' ? 'bay' : 'lane'}${stop.timingPoint ? ', timing point' : ''}`;
    parts.push(
      `<line x1="${left}" x2="${w - right}" y1="${Y(m)}" y2="${Y(m)}" stroke="#e1e0d9"/>` +
        `<text x="${left - 8}" y="${Y(m) + 4}" text-anchor="end">stop ${i + 1} (${kind})</text>`,
    );
  });
  const line = (points: Point[]) =>
    points.map(({ t, m }) => `${X(t).toFixed(1)},${Y(m).toFixed(1)}`).join(' ');
  runs.forEach((run, b) => {
    const plan: Point[] = [{ t: run.departS, m: 0 }];
    run.stops.forEach((s, i) => {
      if (stopsM[i] === undefined) return;
      const dwellS = typeof s.dwellS === 'number' ? s.dwellS : 20;
      plan.push({ t: s.departS! - dwellS, m: stopsM[i]! }, { t: s.departS!, m: stopsM[i]! });
    });
    parts.push(
      `<polyline points="${line(plan)}" fill="none" stroke="${INK[b]}" stroke-width="1.2" stroke-dasharray="4 4" opacity="0.6"/>`,
      `<polyline points="${line(tracks[b]!)}" fill="none" stroke="${INK[b]}" stroke-width="2"/>`,
    );
    records[b]!.calls.forEach((c) => {
      const at = tracks[b]!.find((p) => p.t >= c.arriveS) ?? tracks[b]!.at(-1)!;
      const bar = (from: number, to: number, style: string) =>
        to > from + 0.5
          ? `<line x1="${X(from)}" x2="${X(to)}" y1="${Y(at.m)}" y2="${Y(at.m)}" stroke="${INK[b]}" ${style}/>`
          : '';
      const departS = Number.isFinite(c.departS) ? c.departS : startS + x1;
      parts.push(
        bar(c.arriveS, c.readyS - c.heldS, 'stroke-width="7"'),
        bar(c.readyS - c.heldS, c.readyS, 'stroke-width="7" opacity="0.35"'),
        bar(c.readyS, departS, 'stroke-width="7" stroke-dasharray="2 2"'),
      );
    });
    const from = tracks[b]![0]!;
    parts.push(
      `<text x="${X(from.t) + 4}" y="${top - 6}" fill="${INK[b]}" font-weight="bold">bus ${b + 1}</text>`,
    );
  });
  const key = (x: number, attributes: string, label: string) =>
    `<line x1="${x}" x2="${x + 30}" y1="64" y2="64" stroke="#52514e" ${attributes}/><text x="${x + 38}" y="68">${label}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="Arial, sans-serif" font-size="12" fill="#52514e">
<rect width="100%" height="100%" fill="#fcfcfb"/>
<text x="24" y="28" font-size="18" font-weight="bold" fill="#0b0b0b">${title}</text>
<text x="24" y="47">Distance driven downward, time to the right; synthetic line, timetable and traffic, not observed service</text>
${key(24, 'stroke-width="2"', 'driven')}${key(130, 'stroke-width="1.2" stroke-dasharray="4 4"', 'timetable')}${key(250, 'stroke-width="7"', 'dwell')}${key(350, 'stroke-width="7" opacity="0.35"', 'held for the timetable')}${key(540, 'stroke-width="7" stroke-dasharray="2 2"', 'in the bay, waiting for a gap')}
${parts.join('\n')}
</svg>
`;
}

/** Riders gather while no bus comes: the dwell grows by 1 s per 20 s since the bus before. The second
 * bus loses 240 s at its third stop. */
function bunching(runs: BusRun[]) {
  const last: number[] = runs[0]!.stops.map(() => NaN);
  runs.forEach((run, b) =>
    run.stops.forEach((stop, i) => {
      stop.dwellS = (arriveS) => {
        const since = arriveS - (last[i]! || arriveS - HEADWAY_S);
        last[i] = arriveS;
        return 8 + since / 20 + (b === 1 && i === 2 ? 240 : 0);
      };
      stop.timingPoint = false;
    }),
  );
}

const results = [
  run('town', 0.6, 1, 'Town, arterial loop, cars at 0.6', 'town'),
  run('grid5x5', 1, 1, '5 × 5 grid, cars at 1', 'grid'),
  run(
    'town',
    0.6,
    1,
    'Town, dwell by headway, bus 2 loses 240 s at stop 3, no holding',
    'town-bunching',
    bunching,
  ),
];
if (out) {
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  for (const result of results) {
    const svg = diagram(result);
    writeFileSync(`${out}/${result.name}.svg`, svg);
    const page = await browser.newPage({ viewport: { width: 1400, height: 780 } });
    await page.setContent(`<body style="margin:0">${svg}</body>`);
    await page.screenshot({ path: `${out}/${result.name}.png` });
    await page.close();
  }
  await browser.close();
}
