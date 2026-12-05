import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { chromium } from '@playwright/test';
import { pointAtDistance } from '../src/geo/polyline';
import type { Vec2 } from '../src/geo/vec2';
import { compile } from '../src/network';
import { openProject } from '../src/project/open';

// TASK-435: draws one minute of a `day-jam.ts` file on the city's lanes, as SVG and PNG: each
// car that has stood for 30 s, an arrow from each head to the car it waits for, and the roots
// (heads that wait for no standing car); a bus as a square with how long it has stood (TASK-490).
// Marks are drawn from `--marks`:
// [{"x":0,"y":0,"text":"","to":{"x":0,"y":0},"dx":0,"dy":0}].
//   node --experimental-strip-types --import ./bench/register.ts bench/day-jam-map.ts <jsonl>
//     <out-without-extension> --at hh:mm --title <text> [--city munich] [--box x0,y0,x1,y1]
//     [--marks file.json]
const [file, out, ...rest] = process.argv.slice(2);
const option = (name: string, fallback = '') => {
  const i = rest.indexOf(`--${name}`);
  return i < 0 ? fallback : rest[i + 1]!;
};
if (!file || !out || !option('at'))
  throw new Error('Usage: day-jam-map.ts <jsonl> <out> --at hh:mm');
const opened = await openProject(
  readFileSync(`fixtures/projects/${option('city', 'munich')}.cityflows.json`, 'utf8'),
);
if (!opened.ok) throw new Error(opened.error);
const { city } = opened.project;
const result = compile(city);
if (!result.ok) throw new Error('The project does not compile');
const { compiled } = result;
type Row = {
  id: number;
  lane: string;
  at: number;
  age: number;
  kind: string;
  by: number[];
  bus?: true;
};
type BusRow = { id: number; lane: string | null; at: number; age: number; next: string | null };
const [h, min] = option('at').split(':').map(Number);
const minute = readFileSync(file, 'utf8')
  .trim()
  .split('\n')
  .map(
    (line) => JSON.parse(line) as { t?: number; stood: Row[]; driving: number; buses?: BusRow[] },
  )
  .find((r) => r.t === h! * 3600 + min! * 60);
if (!minute) throw new Error('No such minute');
const place = (row: Row): Vec2 => {
  const index = compiled.index.lane.get(row.lane);
  const segment =
    index === undefined
      ? compiled.movements[compiled.index.movement.get(row.lane as never)!]!
      : compiled.lanes[index]!;
  return pointAtDistance(segment.polyline, segment.cumulative, row.at);
};
const cars = new Map(minute.stood.map((row) => [row.id, { ...row, p: place(row) }]));
const all = [...cars.values()].map((c) => c.p);
const pad = 120;
const box = option('box')
  ? option('box').split(',').map(Number)
  : [
      Math.min(...all.map((p) => p.x)) - pad,
      Math.min(...all.map((p) => p.y)) - pad,
      Math.max(...all.map((p) => p.x)) + pad,
      Math.max(...all.map((p) => p.y)) + pad,
    ];
const [x0, y0, x1, y1] = box as [number, number, number, number];
const scale = 1200 / (x1 - x0);
const [width, height] = [1200, Math.round((y1 - y0) * scale)];
const X = (p: Vec2) => `${((p.x - x0) * scale).toFixed(1)},${((p.y - y0) * scale + 70).toFixed(1)}`;
const inside = (p: Vec2) => p.x > x0 && p.x < x1 && p.y > y0 && p.y < y1;
const text = (p: Vec2, s: string, extra = '') => {
  const [x, y] = X(p).split(',');
  return `<text x="${x}" y="${y}" ${extra}>${s.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</text>`;
};
const halo = 'paint-order="stroke" stroke="#fff" stroke-width="4"';
const parts: string[] = [];
for (const lane of compiled.lanes)
  if (lane.polyline.some(inside))
    parts.push(
      `<polyline points="${lane.polyline.map(X).join(' ')}" fill="none" stroke="#d9d6cf" stroke-width="${Math.max(1.5, 2.8 * scale).toFixed(1)}"/>`,
    );
for (const movement of compiled.movements)
  if (movement.polyline.some(inside))
    parts.push(
      `<polyline points="${movement.polyline.map(X).join(' ')}" fill="none" stroke="#e6e3dd" stroke-width="${Math.max(1, 1.6 * scale).toFixed(1)}"/>`,
    );
const r = Math.max(3, Math.min(7, 2 * scale));
const named = new Set<string>();
for (const car of cars.values()) {
  const index = compiled.index.lane.get(car.lane);
  if (index === undefined) continue;
  const lane = compiled.lanes[index]!;
  const road = compiled.roads[lane.road]!;
  const label = option('box')
    ? `${road.id} ${city.roads[road.id]!.name ?? ''}`
    : (city.roads[road.id]!.name ?? road.id);
  if (named.has(label)) continue;
  named.add(label);
  const p = pointAtDistance(lane.polyline, lane.cumulative, lane.lengthM / 2);
  parts.push(
    text({ x: p.x + 9 / scale, y: p.y - 5 / scale }, label, `font-size="11" fill="#555" ${halo}`),
  );
}
for (const car of cars.values()) {
  const head = car.kind !== 'queue';
  if (head)
    for (const id of car.by.slice(0, 1)) {
      const to = cars.get(id);
      if (to)
        parts.push(
          `<line x1="${X(car.p).split(',')[0]}" y1="${X(car.p).split(',')[1]}" x2="${X(to.p).split(',')[0]}" y2="${X(to.p).split(',')[1]}" stroke="#0064D1" stroke-width="2" marker-end="url(#a)"/>`,
        );
    }
  const root = head && !car.by.some((id) => cars.has(id));
  const [x, y] = X(car.p).split(',');
  parts.push(
    (car.bus
      ? `<rect x="${Number(x) - r - 3}" y="${Number(y) - r - 3}" width="${2 * r + 6}" height="${2 * r + 6}" fill="#6b2fb3"/>` +
        text(
          car.p,
          `bus ${car.age} s`,
          `dx="${r + 6}" dy="-${r + 4}" font-size="13" fill="#6b2fb3" ${halo}`,
        )
      : `<circle cx="${x}" cy="${y}" r="${r}" fill="${head ? '#c0271c' : '#f0a03c'}"/>`) +
      (root
        ? `<circle cx="${x}" cy="${y}" r="${r + 5}" fill="none" stroke="#c0271c" stroke-width="2"/>`
        : ''),
  );
}
// TASK-491: the buses of a `day-jam.ts --buses on` minute, a blue square each with the minutes it stood.
for (const bus of minute.buses ?? []) {
  if (!bus.lane || !compiled.index.lane.has(bus.lane)) continue;
  const p = place({ ...bus, lane: bus.lane } as Row);
  if (!inside(p)) continue;
  const [x, y] = X(p).split(',').map(Number) as [number, number];
  parts.push(
    `<rect x="${x - 7}" y="${y - 7}" width="14" height="14" fill="#0064D1" stroke="#fff" stroke-width="2"/>`,
    `<text x="${x + 11}" y="${y + 5}" font-size="13" font-weight="bold" fill="#0064D1" ${halo}>bus ${bus.id}, ${Math.round(bus.age / 60)} min</text>`,
  );
}
type Mark = Vec2 & { text: string; to?: Vec2; dx?: number; dy?: number };
const marks = option('marks') ? (JSON.parse(readFileSync(option('marks'), 'utf8')) as Mark[]) : [];
for (const mark of marks) {
  const [x, y] = X(mark).split(',').map(Number) as [number, number];
  if (mark.to) {
    const [tx, ty] = X(mark.to).split(',');
    parts.push(
      `<line x1="${x}" y1="${y}" x2="${tx}" y2="${ty}" stroke="#0064D1" stroke-width="2.5" marker-end="url(#a)"/>`,
    );
  } else parts.push(`<rect x="${x - 5}" y="${y - 5}" width="10" height="10" fill="#0064D1"/>`);
  const lines = mark.text.split('\n');
  lines.forEach((line, i) =>
    parts.push(
      `<text x="${x + (mark.dx ?? 12)}" y="${y + (mark.dy ?? 4) + i * 17}" font-size="14" fill="#111" ${halo}>${line}</text>`,
    ),
  );
}
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height + 70}" viewBox="0 0 ${width} ${height + 70}" font-family="Arial, sans-serif">
<defs><marker id="a" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0L8,4L0,8z" fill="#0064D1"/></marker></defs>
<rect width="100%" height="100%" fill="#fff"/>
${parts.join('\n')}
<rect width="100%" height="66" fill="#fff"/>
<text x="16" y="26" font-size="18" font-weight="bold">${option('title')}</text>
<text x="16" y="50" font-size="13" fill="#444"><tspan fill="#f0a03c">●</tspan> car standing 30 s or more  <tspan fill="#c0271c">●</tspan> head of a lane  <tspan fill="#c0271c">◎</tspan> root: waits for no standing car  <tspan fill="#6b2fb3">■</tspan> bus standing 30 s or more  <tspan fill="#0064D1">→</tspan> waits for  <tspan fill="#0064D1">■</tspan> bus  (${minute.driving} driving, ${minute.stood.length} standing)</text>
</svg>
`;
writeFileSync(`${out}.svg`, svg);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width, height: height + 70 } });
await page.setContent(`<body style="margin:0">${svg}</body>`);
await page.screenshot({ path: `${out}.png` });
await browser.close();
