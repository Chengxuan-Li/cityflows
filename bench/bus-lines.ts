import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { distance, pointAtDistance } from '../src/geo/polyline';
import type { Vec2 } from '../src/geo/vec2';
import { parseOsm } from '../src/importers/osm/parse';
import { compile, type CompiledCity } from '../src/network';
import { createRouteProvider, freeFlowLinkCosts } from '../src/routing';
import { vehicleClasses } from '../src/schema';
import { readBusStops, type BusStopReading } from '../src/transit/bus-stops';
import {
  busLineCityInput,
  busLineDefaults,
  generateBusLines,
  type BusLinePlan,
} from '../src/transit/lines';
import { openBundled, realPlaceBuilds } from './bundled-cities';

// TASK-421: the bus line generator on the ten bundled cities as committed: a table, and a map per
// city. Usage:
// node --experimental-strip-types --import ./bench/register.ts bench/bus-lines.ts
//   [--out <dir>] [--seed <n>] [--svg] [city ...]
// Without --out it prints the table only; --svg keeps the maps' SVG beside their PNG.

const extracts: Record<string, string> = {
  munich: 'munich-donnersberger',
  freiburg: 'freiburg-altstadt',
  sindelfingen: 'sindelfingen-a81',
  philadelphia: 'philadelphia-center-city',
  luebeck: 'luebeck-altstadt',
  york: 'york-walls-v11',
};

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string' },
    seed: { type: 'string', default: '1' },
    svg: { type: 'boolean', default: false },
  },
});
const ids = positionals.length ? positionals : Object.keys(realPlaceBuilds);

interface CityResult {
  id: string;
  reading: BusStopReading;
  plan: BusLinePlan;
  seconds: number;
  legality: ReturnType<typeof checkLegs>;
  row: Record<string, string>;
}

/** Asks `routing` again for every leg, on a compiled city of its own, and checks the generator's
 * own roads lane by lane: allowed and open to buses, joined by their movements. */
function checkLegs(compiled: CompiledCity, reading: BusStopReading, plan: BusLinePlan) {
  const bus = vehicleClasses.indexOf('bus');
  const byId = new Map(reading.stops.map((s, i) => [s.id, i]));
  const first = compiled.connectors.length;
  const city: CompiledCity = {
    ...compiled,
    connectors: [
      ...compiled.connectors,
      ...reading.stops.map((s, i) => ({
        idx: first + i,
        id: s.id,
        place: -1,
        lane: s.lane,
        positionM: s.at.positionM,
        direction: 'both' as const,
        throughputPerMin: 0,
      })),
    ],
  };
  const provider = createRouteProvider();
  const costs = freeFlowLinkCosts(compiled);
  let legs = 0;
  let routed = 0;
  let uturns = 0;
  const problems: string[] = [];
  for (const line of plan.lines)
    for (const pattern of line.patterns)
      for (const leg of pattern.legs) {
        legs++;
        const from = reading.stops[byId.get(leg.from)!]!;
        const result = provider.route(city, costs, {
          fromLane: from.lane,
          fromPosM: from.at.positionM,
          toConnector: first + byId.get(leg.to)!,
          vehicleClass: 'bus',
          desiredSpeedFactor: 1,
          noise: 0,
          seed: 0,
        });
        if (result.ok) routed++;
        else problems.push(`${line.id} ${leg.from}>${leg.to}: ${result.reason}`);
        leg.movements.forEach((idx, i) => {
          const m = compiled.movements[idx]!;
          if (m.turn === 'uturn') uturns++;
          const [a, b] = [compiled.lanes[m.fromLane]!, compiled.lanes[m.toLane]!];
          if (
            m.neverGreen ||
            compiled.roads[a.road]!.id !== leg.roads[i] ||
            compiled.roads[b.road]!.id !== leg.roads[i + 1] ||
            !a.allowed.includes('bus') ||
            !b.allowed.includes('bus')
          )
            problems.push(`${line.id} ${leg.from}>${leg.to}: movement ${m.id}`);
        });
        for (const id of leg.roads)
          if (compiled.roads[compiled.index.road.get(id)!]!.access[bus] === 'no')
            problems.push(`${line.id} ${leg.from}>${leg.to}: road ${id} closed to buses`);
      }
  return { legs, routed, uturns, problems };
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
const tally = (items: string[]) => {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${k.replaceAll('_', ' ')}`);
};

async function run(id: string): Promise<CityResult> {
  const { city, scenarios } = await openBundled(id);
  const result = compile(city);
  if (!result.ok) throw new Error(`${id} does not compile`);
  const { compiled } = result;
  const data = parseOsm(readFileSync(`fixtures/osm/${extracts[id] ?? id}.osm`, 'utf8'));
  if (typeof data === 'string') throw new Error(data);
  const start = performance.now();
  const reading = readBusStops(data, city, compiled);
  const input = {
    compiled,
    stops: reading.stops,
    places: reading.places,
    ...busLineCityInput(city, scenarios[0]!.demand),
    seed: Number(values.seed),
  };
  const plan = generateBusLines(input);
  const seconds = (performance.now() - start) / 1000;
  const legality = checkLegs(compiled, reading, plan);
  const byId = new Map(reading.stops.map((s) => [s.id, s]));
  const served = new Set(
    plan.lines.flatMap((l) => l.patterns.flatMap((p) => p.stops.map((s) => s.stop))),
  );
  const servedPlaces = new Set([...served].map((s) => byId.get(s)!.place));
  const legs = plan.lines.flatMap((l) => l.patterns.flatMap((p) => p.legs));
  const people = input.people.reduce((sum, p) => sum + p.count, 0);
  const near = (stops: Iterable<string>) => {
    const points = [...stops].map((s) => byId.get(s)!.point);
    return input.people
      .filter((p) => points.some((q) => distance(p.pos, q) <= busLineDefaults.walkM))
      .reduce((sum, p) => sum + p.count, 0);
  };
  const share = (n: number) => `${Math.round((100 * n) / Math.max(1, people))}%`;
  const detours = plan.lines.flatMap((l) => l.stats.detour);
  const shown = detours.filter((d) => d < 5);
  const legDetour = mean(
    legs.map(
      (l) => l.lengthM / Math.max(1, distance(byId.get(l.from)!.point, byId.get(l.to)!.point)),
    ),
  );
  const turns = plan.lines.flatMap((l) =>
    l.turns.map((t) => (t.kind === 'streets' && t.uturn ? 'U-turn' : t.kind)),
  );
  const row = {
    city: id,
    'mapped (used)': `${reading.mapped} (${reading.mapped - reading.unused.length})`,
    'unused, why': tally(reading.unused.map((u) => u.reason)).join(', ') || 'none',
    'stops / places': `${reading.stops.length} / ${reading.places.length}`,
    'on a line': `${served.size} / ${servedPlaces.size}`,
    lines: String(plan.lines.length),
    'length km': plan.lines.map((l) => (l.stats.lengthM[0] / 1000).toFixed(1)).join(', '),
    'spacing m': String(Math.round(mean(legs.map((l) => l.lengthM)))),
    'detour line': shown.length
      ? `${mean(shown).toFixed(2)}${shown.length < detours.length ? ` (+${detours.length - shown.length} round)` : ''}`
      : '-',
    'detour leg': legs.length ? legDetour.toFixed(2) : '-',
    'legs legal': `${legality.routed}/${legality.legs}`,
    'U-turns': String(legality.uturns),
    'turns at ends': tally(turns).join(', ') || '-',
    overlap: plan.lines.length
      ? plan.lines.map((l) => `${Math.round(100 * l.stats.overlap)}%`).join(', ')
      : '-',
    'both ways': plan.lines.length
      ? `${Math.round(100 * mean(plan.lines.map((l) => l.stats.bothWays)))}%`
      : '-',
    'people, all stops': share(near(byId.keys())),
    'people, lines': share(near(served)),
    s: seconds.toFixed(1),
  };
  if (values.out) {
    const svg = map(id, city.name, compiled, reading, plan);
    const png = join(values.out, `${id}.png`);
    if (values.svg) writeFileSync(join(values.out, `${id}.svg`), svg);
    const page = await (await browser!.newContext({ deviceScaleFactor: 1 })).newPage();
    const [, w, h] = /width="(\d+)" height="(\d+)"/.exec(svg)!;
    await page.setViewportSize({ width: Number(w), height: Number(h) });
    await page.setContent(`<body style="margin:0">${svg}</body>`);
    await page.screenshot({ path: png });
    await page.close();
  }
  return { id, reading, plan, seconds, legality, row };
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

function map(
  id: string,
  name: string,
  compiled: CompiledCity,
  reading: BusStopReading,
  plan: BusLinePlan,
): string {
  const lanes = (road: number) => compiled.roads[road]!.lanes.map((l) => compiled.lanes[l]!);
  // Around the stops, not the runways.
  const focus = reading.stops.map((s) => s.point);
  const all = compiled.lanes.flatMap((l) => l.polyline);
  const edge = (pts: Vec2[], of: 'x' | 'y', f: (...n: number[]) => number) =>
    pts.reduce((m, p) => f(m, p[of]), f === Math.min ? Infinity : -Infinity);
  const pad = 250;
  const clampTo = (p: 'x' | 'y', f: (...n: number[]) => number, sign: number) => {
    const whole = edge(all, p, f);
    const near = focus.length ? edge(focus, p, f) + sign * pad : whole;
    return f === Math.min ? Math.max(whole, near) : Math.min(whole, near);
  };
  const [x0, y0] = [clampTo('x', Math.min, -1), clampTo('y', Math.min, -1)];
  const [x1, y1] = [clampTo('x', Math.max, 1), clampTo('y', Math.max, 1)];
  const k = Math.min(1100 / (x1 - x0), 900 / (y1 - y0));
  const legendW = 340;
  const head = 34;
  const width = Math.max(520, Math.round((x1 - x0) * k)) + legendW;
  const height = Math.max(460, Math.round((y1 - y0) * k)) + head;
  const at = (p: Vec2) =>
    `${((p.x - x0) * k + legendW).toFixed(1)},${((p.y - y0) * k + head).toFixed(1)}`;
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Arial, sans-serif" font-size="12">`,
    `<rect width="${width}" height="${height}" fill="#fff"/>`,
    `<clipPath id="m"><rect x="${legendW}" y="${head}" width="${width - legendW}" height="${height - head}"/></clipPath><g clip-path="url(#m)" fill="none" stroke-linecap="round" stroke-linejoin="round">`,
  ];
  const big = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'ramp']);
  for (const major of [false, true])
    for (const road of compiled.roads) {
      if (big.has(road.roadClass) !== major) continue;
      const mid = lanes(road.idx)[Math.floor(road.lanes.length / 2)]!;
      out.push(
        `<polyline points="${mid.polyline.map(at).join(' ')}" stroke="${major ? '#b9bcc0' : '#dfe1e3'}" stroke-width="${major ? 2.2 : 1}"/>`,
      );
    }
  // Lines that share a street lie side by side, to the kerb side of their road.
  const onRoad = new Map<number, number[]>();
  plan.lines.forEach((line, i) => {
    for (const p of line.patterns)
      for (const roadId of new Set(p.path.roads)) {
        const road = compiled.index.road.get(roadId)!;
        const list = onRoad.get(road) ?? [];
        if (!list.includes(i)) list.push(i);
        onRoad.set(road, list);
      }
  });
  const side = compiled.drivingSide === 'right' ? 1 : -1;
  plan.lines.forEach((line, i) => {
    for (const p of line.patterns) {
      const points: string[] = [];
      const { roads } = p.path;
      const end = (stop: string) => reading.stops.find((s) => s.id === stop)!.at.positionM;
      roads.forEach((roadId, r) => {
        const road = compiled.index.road.get(roadId)!;
        const order = onRoad.get(road)!.indexOf(i);
        const shift = (1.6 + order * 3.4) / k;
        const { polyline, normals, cumulative, lengthM } = lanes(road)[0]!;
        const fromM = r === 0 ? end(p.stops[0]!.stop) : 0;
        const toM = r === roads.length - 1 ? end(p.stops.at(-1)!.stop) : lengthM;
        const draw = (q: Vec2, n: number) => {
          const normal = normals[n]!;
          points.push(at({ x: q.x + side * shift * normal.x, y: q.y + side * shift * normal.y }));
        };
        if (fromM > 0) draw(pointAtDistance(polyline, cumulative, fromM), 0);
        polyline.forEach((q, n) => {
          if (cumulative[n]! >= fromM && cumulative[n]! <= toM) draw(q, n);
        });
        if (toM < lengthM) draw(pointAtDistance(polyline, cumulative, toM), polyline.length - 1);
      });
      out.push(
        `<polyline points="${points.join(' ')}" stroke="${line.color}" stroke-width="3" opacity="0.9"/>`,
      );
    }
  });
  const served = new Set(
    plan.lines.flatMap((l) => l.patterns.flatMap((p) => p.stops.map((s) => s.stop))),
  );
  const circle = (p: Vec2, r: number, style: string) => {
    const [cx, cy] = at(p).split(',');
    return `<circle cx="${cx}" cy="${cy}" r="${r}" ${style}/>`;
  };
  for (const u of reading.unused)
    if (u.reason !== 'outside')
      out.push(circle(u.pos, 2.5, 'fill="none" stroke="#999" stroke-width="1"'));
  for (const s of reading.stops)
    out.push(
      circle(
        s.point,
        3.4,
        served.has(s.id)
          ? 'fill="#fff" stroke="#111" stroke-width="1.5"'
          : 'fill="#999" stroke="#fff" stroke-width="1"',
      ),
    );
  for (const hub of plan.hubs)
    out.push(
      circle(reading.places[hub.place]!.pos, 10, 'fill="none" stroke="#111" stroke-width="2.5"'),
    );
  out.push('</g><g fill="#111" stroke="#fff" stroke-width="3" paint-order="stroke">');
  for (const hub of plan.hubs) {
    const [x, y] = at(reading.places[hub.place]!.pos).split(',').map(Number);
    out.push(`<text x="${x! + 13}" y="${y! - 8}" font-weight="bold">${escape(hub.name)}</text>`);
  }
  out.push('</g>');
  out.push(
    `<text x="12" y="22" font-size="16" font-weight="bold">${escape(name)}: generated bus lines (synthetic, seed ${plan.seed})</text>`,
  );
  let y = head + 16;
  const text = (s: string, extra = '', x = 12) => {
    out.push(`<text x="${x}" y="${y}" ${extra}>${escape(s)}</text>`);
    y += 16;
  };
  if (!plan.lines.length) text('No line can be driven.', 'font-weight="bold"');
  for (const line of plan.lines) {
    out.push(
      `<rect x="12" y="${y - 10}" width="18" height="11" fill="${line.color}"/><text x="21" y="${y - 1}" font-size="10" fill="#fff" text-anchor="middle">${line.name}</text>`,
    );
    const [a, b] = line.patterns;
    text(clip(`${b.headsign} to ${a.headsign}`, 46), 'font-weight="bold"', 36);
    const headways = a.service.windows.map((w) => w.headwayS / 60);
    text(
      `${line.stats.lengthM.map((m) => (m / 1000).toFixed(1)).join(' / ')} km, ${a.stops.length} / ${b.stops.length} stops, every ${Math.min(...headways)} to ${Math.max(...headways)} min`,
      'fill="#555"',
      36,
    );
  }
  y += 6;
  for (const [style, label] of [
    ['fill="#fff" stroke="#111" stroke-width="1.5"', 'stop on a line'],
    ['fill="#999"', 'usable stop on no line'],
    ['fill="none" stroke="#999"', 'mapped stop that cannot be used'],
  ]) {
    out.push(`<circle cx="20" cy="${y - 4}" r="4" ${style}/>`);
    text(label!, 'fill="#555"', 36);
  }
  out.push(`<circle cx="20" cy="${y - 4}" r="7" fill="none" stroke="#111" stroke-width="2.5"/>`);
  text('hub', 'fill="#555"', 36);
  y += 6;
  out.push(
    `<path d="M12 ${y} h${(500 * k).toFixed(1)}" stroke="#111" stroke-width="2"/><text x="12" y="${y + 15}" fill="#555">500 m</text>`,
  );
  out.push(
    `<text x="12" y="${height - 8}" font-size="10" fill="#777">© OpenStreetMap contributors (${id})</text></svg>`,
  );
  return out.join('\n');
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const browser = values.out ? await chromium.launch() : null;
if (values.out) mkdirSync(values.out, { recursive: true });
const results: CityResult[] = [];
for (const id of ids) {
  const result = await run(id);
  results.push(result);
  console.log(`\n${id} (${result.seconds.toFixed(1)} s)`);
  for (const [key, value] of Object.entries(result.row).slice(1)) console.log(`  ${key}: ${value}`);
  for (const line of result.plan.lines)
    console.log(
      `  line ${line.name}: ${line.patterns[1].headsign} - ${line.patterns[0].headsign} via ${line.hub}, ${line.patterns.map((p) => p.stops.length).join('/')} stops, ${line.stats.lengthM.map((m) => (m / 1000).toFixed(2)).join('/')} km, detour ${line.stats.detour.map((d) => d.toFixed(2)).join('/')}, minor ${Math.round(100 * line.stats.minorShare)}%, overlap ${Math.round(100 * line.stats.overlap)}%, both ways ${Math.round(100 * line.stats.bothWays)}%, people ${line.stats.people}, turns ${line.turns.map((t) => t.kind).join('/')}`,
    );
  console.log(
    `  hubs: ${result.plan.hubs.map((h) => h.name + (h.station ? ` (${h.station})` : '')).join(', ')}`,
  );
  console.log(
    `  dropped: ${tally(result.plan.dropped.map((d) => d.reason)).join(', ') || 'none'}; unreachable places: ${result.plan.unreachable.map((p) => result.reading.places[p]!.name).join(', ') || 'none'}`,
  );
  for (const problem of result.legality.problems) console.log(`  PROBLEM ${problem}`);
}
await browser?.close();
const keys = Object.keys(results[0]!.row);
const table = [
  `| ${keys.join(' | ')} |`,
  `|${keys.map(() => '---').join('|')}|`,
  ...results.map((r) => `| ${keys.map((key) => r.row[key]).join(' | ')} |`),
].join('\n');
console.log(`\n${table}`);
