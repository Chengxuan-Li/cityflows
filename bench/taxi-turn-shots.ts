import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { compileAirside } from '../src/network/airside';
import { openProject } from '../src/project/open';
import { airportSchedules, largeAirportSchedule } from '../src/demand/flight-schedule';
import { createAircraftFleet } from '../src/sim/aircraft';
import { createFlightOperations } from '../src/sim/flight-operations';

// TASK-506: close-ups of the airside graph's pavement with the paths aircraft drove there, for
// before/after pictures of rapid exits and fillet triangles. Runs the airside alone (no roads or
// ground vehicles) over the window and samples every pose each 0.5 s.
//   node --experimental-strip-types --import ./bench/register.ts bench/taxi-turn-shots.ts \
//     PROJECT SEED OUT-DIR FRAMES.json [--from H] [--to H] [--daily N]
// FRAMES.json: [{ "name": "...", "node": "an:123" | "x": .., "y": .., "sizeM": 300,
//   "mark": ["an:1", "an:2", "an:3"] }] (`mark`: nodes outlined, the place the picture is about).
const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args.splice(at, 2)[1];
};
const fromH = Number(flag('from') ?? 0);
const toH = Number(flag('to') ?? 24);
const daily = flag('daily');
const [projectPath, seedArg, outDir, framesPath] = args;
if (!projectPath || !seedArg || !outDir || !framesPath) throw new Error('Expected arguments');
const project = await openProject(readFileSync(projectPath));
if (!project.ok) throw new Error('Project did not open');
const { city } = project.project;
const graph = compileAirside(city.airport!, city, {
  roads: [],
  lanes: [],
  movements: [],
  index: { road: new Map() },
});
if (daily !== undefined)
  (airportSchedules[graph.icao ?? ''] ?? largeAirportSchedule).dailyMovements = Number(daily);
const frames = (
  JSON.parse(readFileSync(framesPath, 'utf8')) as {
    name: string;
    node?: string;
    x?: number;
    y?: number;
    sizeM: number;
    mark?: string[];
  }[]
).map((f) => {
  const at = f.node ? graph.nodes[graph.index.node.get(f.node)!]!.pos : { x: f.x!, y: f.y! };
  return { ...f, cx: at.x, cy: at.y, tracks: new Map<number, Run[]>() };
});
type Run = { departing: boolean; points: { x: number; y: number }[] };
const seed = Number(seedArg);
const fleet = createAircraftFleet(graph, seed);
const operations = createFlightOperations(fleet, seed, fromH * 3600);
/** Aircraft on their way out: off their stand since parking, until a landing. */
const departing = new Set<number>();
for (let step = fromH * 36000; step < Math.min(24, toH + 1) * 36000; step++) {
  const timeS = step / 10;
  operations.step(timeS);
  fleet.step(timeS);
  if (step % 5) continue;
  for (const pose of fleet.snapshot()) {
    if (pose.state === 'landing-roll') departing.delete(pose.id);
    if (pose.state === 'parked' || pose.state === 'ready-for-pushback') departing.add(pose.id);
    if (pose.airborne) continue;
    const out = departing.has(pose.id);
    for (const f of frames) {
      const inside =
        Math.abs(pose.x - f.cx) < f.sizeM * 0.6 && Math.abs(pose.y - f.cy) < f.sizeM * 0.6;
      let runs = f.tracks.get(pose.id);
      if (!inside) {
        if (runs?.at(-1)?.points.length) runs.push({ departing: out, points: [] });
        continue;
      }
      if (!runs) f.tracks.set(pose.id, (runs = []));
      if (runs.at(-1)?.departing !== out) runs.push({ departing: out, points: [] });
      runs.at(-1)!.points.push({ x: pose.x, y: pose.y });
    }
  }
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
mkdirSync(outDir, { recursive: true });
for (const f of frames) {
  const scale = 900 / f.sizeM;
  const sx = (x: number) => ((x - f.cx) * scale + 450).toFixed(1);
  const sy = (y: number) => ((y - f.cy) * scale + 450).toFixed(1);
  const line = (pts: { x: number; y: number }[]) =>
    pts.map((p) => `${sx(p.x)},${sy(p.y)}`).join(' ');
  const pavement = graph.edges
    .map(
      (e) =>
        `<polyline points="${line(e.line)}" stroke="${e.kind === 'runway' ? '#8a8a8a' : '#c8c8c8'}" stroke-width="${(e.widthM * scale).toFixed(1)}" fill="none" stroke-linejoin="round" stroke-linecap="round"/>`,
    )
    .join('');
  const centre = graph.edges
    .map(
      (e) =>
        `<polyline points="${line(e.line)}" stroke="${e.kind === 'runway' ? '#ffffff' : '#d9b400'}" stroke-width="1.5" fill="none"/>`,
    )
    .join('');
  const nodes = graph.nodes
    .map((n) => `<circle cx="${sx(n.pos.x)}" cy="${sy(n.pos.y)}" r="2.5" fill="#555"/>`)
    .join('');
  const colour = (run: Run) => (run.departing ? '#d1495b' : '#0064d1');
  const runs = [...f.tracks.values()].flat().filter((r) => r.points.length > 1);
  const paths = runs
    .map(
      (r) =>
        `<polyline points="${line(r.points)}" stroke="${colour(r)}" stroke-opacity="0.45" stroke-width="2" fill="none"/>`,
    )
    .join('');
  // An arrow every 40 m along each run, pointing the way it was driven.
  const arrows = runs
    .flatMap((r) => {
      const marks: string[] = [];
      let along = 20;
      for (let i = 1; i < r.points.length; i++) {
        const a = r.points[i - 1]!,
          b = r.points[i]!;
        along += Math.hypot(b.x - a.x, b.y - a.y);
        if (along < 60) continue;
        along = 0;
        const deg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
        marks.push(
          `<path d="M -4 -3 L 4 0 L -4 3 z" fill="${colour(r)}" fill-opacity="0.7" transform="translate(${sx(b.x)} ${sy(b.y)}) rotate(${deg.toFixed(0)})"/>`,
        );
      }
      return marks;
    })
    .join('');
  const mark = (f.mark ?? []).map((id) => graph.nodes[graph.index.node.get(id)!]!.pos);
  const outline = mark.length
    ? `<polygon points="${line(mark)}" fill="none" stroke="#000" stroke-width="1.5" stroke-dasharray="6 4"/>`
    : '';
  const bar = 50 * scale;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900" viewBox="0 0 900 900">
<rect width="900" height="900" fill="#eeeae4"/>${pavement}${centre}${nodes}${paths}${arrows}${outline}
<rect x="12" y="12" width="${(bar + 16).toFixed(0)}" height="40" fill="#ffffff" opacity="0.85"/>
<line x1="20" y1="40" x2="${(20 + bar).toFixed(1)}" y2="40" stroke="#000" stroke-width="3"/>
<text x="20" y="30" font-family="sans-serif" font-size="13">50 m</text>
<text x="20" y="885" font-family="sans-serif" font-size="14">${f.name}: blue arrivals, red departures and tows (arrows: way driven)</text></svg>`;
  await page.setContent(`<body style="margin:0">${svg}</body>`);
  await page.screenshot({
    path: join(outDir, `${f.name}.png`),
    clip: { x: 0, y: 0, width: 900, height: 900 },
  });
  writeFileSync(
    join(outDir, `${f.name}.json`),
    JSON.stringify({ aircraft: [...f.tracks.keys()].length }),
  );
}
await browser.close();
