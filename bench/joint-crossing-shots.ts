import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { nearestOnPolyline } from '../src/geo/polyline';
import { compileAirside } from '../src/network/airside';
import { openProject } from '../src/project/open';
import { airportSchedules, largeAirportSchedule } from '../src/demand/flight-schedule';
import { aircraftTypes } from '../src/schema/aircraft';
import { createAircraftFleet, type AircraftPoseSnapshot } from '../src/sim/aircraft';
import { createFlightOperations } from '../src/sim/flight-operations';

// TASK-507: moments when two or more aircraft cross one runway together, and pictures of them.
// Runs the airside alone (no roads or ground vehicles), as bench/taxi-turn-shots.ts does.
//   node --experimental-strip-types --import ./bench/register.ts bench/joint-crossing-shots.ts \
//     PROJECT SEED OUT-DIR [--from H] [--to H] [--daily N] [--at S --x X --y Y --size M --name N]
// Without --at it lists the moments (each 1 s sample with two or more taxiing or towed aircraft on
// one runway, first sample per group) in OUT-DIR/moments.json. With --at it draws the airside at
// that time around (X, Y): pavement, each aircraft's body (fuselage and wings) and its track over
// the 90 s before, aircraft on a runway outlined.
const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args.splice(at, 2)[1];
};
const fromH = Number(flag('from') ?? 0);
const toH = Number(flag('to') ?? 24);
const daily = flag('daily');
const atS = flag('at');
const frame = {
  x: Number(flag('x') ?? 0),
  y: Number(flag('y') ?? 0),
  sizeM: Number(flag('size') ?? 600),
  name: flag('name') ?? 'joint',
};
const [projectPath, seedArg, outDir] = args;
if (!projectPath || !seedArg || !outDir) throw new Error('Expected arguments');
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
const seed = Number(seedArg);
const fleet = createAircraftFleet(graph, seed);
const operations = createFlightOperations(fleet, seed, fromH * 3600);
mkdirSync(outDir, { recursive: true });

const crossing = (p: AircraftPoseSnapshot) =>
  p.onRunway && (p.state === 'taxi' || p.state === 'tow');
/** The runway a pose is on (nearest centreline within its half width and 5 m). */
function runwayOf(p: AircraftPoseSnapshot) {
  let best = -1;
  let away = Infinity;
  for (const r of graph.runways) {
    const near = nearestOnPolyline(r.line, p);
    if (near.away <= r.widthM / 2 + 5 && near.away < away) {
      away = near.away;
      best = r.idx;
    }
  }
  return best;
}

const endS = atS !== undefined ? Number(atS) : Math.min(24, toH + 1) * 3600;
const moments: { timeS: number; runway: string; ids: number[]; at: { x: number; y: number }[] }[] =
  [];
const open = new Map<string, number>();
const tracks = new Map<number, { x: number; y: number; timeS: number }[]>();
let last: AircraftPoseSnapshot[] = [];
for (let step = fromH * 36000; step <= endS * 10; step++) {
  const timeS = step / 10;
  operations.step(timeS);
  fleet.step(timeS);
  if (atS !== undefined) {
    if (step % 5) continue;
    last = fleet.snapshot();
    for (const p of last) {
      if (p.airborne) continue;
      const track = tracks.get(p.id) ?? [];
      track.push({ x: p.x, y: p.y, timeS });
      while (track[0]!.timeS < timeS - 90) track.shift();
      tracks.set(p.id, track);
    }
    continue;
  }
  if (step % 10) continue;
  const byRunway = new Map<number, AircraftPoseSnapshot[]>();
  for (const p of fleet.snapshot().filter(crossing)) {
    const r = runwayOf(p);
    if (r >= 0) byRunway.set(r, [...(byRunway.get(r) ?? []), p]);
  }
  const now = new Set<string>();
  for (const [r, on] of byRunway) {
    if (on.length < 2) continue;
    const key = `${r}:${on.map((p) => p.id).join(',')}`;
    now.add(key);
    if (open.has(key)) continue;
    moments.push({
      timeS,
      runway: graph.runways[r]!.ends.map((e) => e.designator).join('/'),
      ids: on.map((p) => p.id),
      at: on.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })),
    });
  }
  open.clear();
  for (const key of now) open.set(key, timeS);
}

if (atS === undefined) {
  writeFileSync(join(outDir, 'moments.json'), JSON.stringify(moments, null, 1));
  console.log(`${moments.length} moments`);
} else {
  const f = { ...frame, cx: frame.x, cy: frame.y };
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
  const holds = graph.holds
    .map((h) => graph.nodes[h.node]!.pos)
    .map((p) => `<circle cx="${sx(p.x)}" cy="${sy(p.y)}" r="3.5" fill="#d1495b"/>`)
    .join('');
  const inside = (p: { x: number; y: number }) =>
    Math.abs(p.x - f.cx) < f.sizeM * 0.6 && Math.abs(p.y - f.cy) < f.sizeM * 0.6;
  const shown = last.filter((p) => !p.airborne && inside(p));
  const trails = shown
    .map((p) => tracks.get(p.id) ?? [])
    .filter((t) => t.length > 1)
    .map(
      (t) =>
        `<polyline points="${line(t)}" stroke="#0064d1" stroke-opacity="0.5" stroke-width="2" fill="none"/>`,
    )
    .join('');
  const bodies = shown
    .map((p) => {
      const type = aircraftTypes.find((t) => t.id === p.typeId)!;
      const c = Math.cos(p.heading);
      const s = Math.sin(p.heading);
      const at = (along: number, across: number) => ({
        x: p.x + along * c - across * s,
        y: p.y + along * s + across * c,
      });
      const l = type.lengthM / 2;
      const w = type.spanM / 2;
      const colour = crossing(p) ? '#d1495b' : p.onRunway ? '#7a3cc8' : '#1d1d1f';
      const width = (Math.max(3, type.lengthM / 12) * scale).toFixed(1);
      return (
        `<polyline points="${line([at(-l, 0), at(l, 0)])}" stroke="${colour}" stroke-width="${width}" stroke-linecap="round"/>` +
        `<polyline points="${line([at(-w * 0.15, -w), at(l * 0.1, 0), at(-w * 0.15, w)])}" stroke="${colour}" stroke-width="${width}" fill="none" stroke-linecap="round"/>` +
        `<text x="${sx(p.x + 0)}" y="${sy(p.y)}" dx="${(w * scale + 4).toFixed(0)}" font-family="sans-serif" font-size="12">${p.typeId} ${p.state}</text>`
      );
    })
    .join('');
  const bar = 100 * scale;
  const clock = new Date(Number(atS) * 1000).toISOString().slice(11, 19);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900" viewBox="0 0 900 900">
<rect width="900" height="900" fill="#eeeae4"/>${pavement}${centre}${holds}${trails}${bodies}
<rect x="12" y="12" width="${(bar + 16).toFixed(0)}" height="40" fill="#ffffff" opacity="0.85"/>
<line x1="20" y1="40" x2="${(20 + bar).toFixed(1)}" y2="40" stroke="#000" stroke-width="3"/>
<text x="20" y="30" font-family="sans-serif" font-size="13">100 m</text>
<text x="20" y="885" font-family="sans-serif" font-size="14">${f.name} at ${clock}: red crossing a runway, purple other runway use, red dots runway holds, blue the last 90 s</text></svg>`;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  await page.setContent(`<body style="margin:0">${svg}</body>`);
  await page.screenshot({
    path: join(outDir, `${f.name}.png`),
    clip: { x: 0, y: 0, width: 900, height: 900 },
  });
  await browser.close();
}
