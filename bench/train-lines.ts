import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { chromium } from '@playwright/test';
import { openBundled, realPlaceBuilds } from './bundled-cities';
import { compare, differs, incident, start } from './train-compare';
import { applyPatch } from '../src/editor/patch';
import { defaultScenario } from '../src/fixtures/scenarios';
import { headingAtDistance, pointAtDistance } from '../src/geo/polyline';
import type { Vec2 } from '../src/geo/vec2';
import { compile } from '../src/network';
import { compileRail, type RailGraph } from '../src/network/rail';
import {
  buildTimetable,
  platformDepartures,
  stationArrivals,
  type TrainRoute,
  type TrainTimetable,
} from '../src/network/trains';
import { railTimetable } from '../src/network/trams';
import { createEngine } from '../src/sim/engine';
import {
  generateRailLines,
  separateTracks,
  withoutRailLines,
} from '../src/transit/rail-operations';

// TASK-454 phase 5: the service as lines of the plan, in the ten cities, and Freiburg Hauptbahnhof
// before and after its second track. No archive is written.
//   node --experimental-strip-types --import ./bench/register.ts bench/train-lines.ts [OUT]

const out = process.argv[2];

async function pair(id: string) {
  const city = withoutRailLines((await openBundled(id)).city);
  const { transit, nextId, moved } = generateRailLines(city);
  const next = applyPatch(city, { set: {}, remove: {}, transit, nextId });
  return { city, next, moved, transit };
}

console.log(
  '| City | Derived | From lines | Lines | JSON | Moved |\n| --- | --- | --- | ---: | ---: | --- |',
);
for (const id of Object.keys(realPlaceBuilds)) {
  const { city, next, moved, transit } = await pair(id);
  const [derived, lines] = [city, next].map((c) => railTimetable(compileRail(c)!).hash);
  console.log(
    `| ${id} | ${derived} | ${lines === derived ? 'the same' : lines} | ${Object.keys(transit.set.lines ?? {}).length} | ${(JSON.stringify(transit).length / 1000).toFixed(1)} kB | ${moved.map((m) => m.id).join(', ') || '-'} |`,
  );
}

const { city, next, moved } = await pair('freiburg');
const HBF = 'rp:13202';

/** Two hours of stateful trains on this table, and a train of either route held 120 s at the stop. */
function stateful(label: string, rail: RailGraph, table: TrainTimetable) {
  const watch = start(rail, table);
  const trains = compare(watch).filter((c) => table.routes[c.run.route]!.kind !== 'tram');
  const held = [moved[0]!.id, moved[0]!.opposite].map((id) => {
    const route = table.routes.findIndex((r) => r.id === id);
    const run = watch.trains.runs.find((r) => r.route === route && r.dueS >= 1800)!;
    const call = watch.layout.lines[route]!.motion.stops[0]!;
    const { departure, cycle, dueS } = run;
    const result = incident(
      'dwell',
      rail,
      table,
      { disruptions: [{ kind: 'dwell', departure, cycle, stop: call.stop, extraS: 120 }] },
      dueS + call.arrivalS + call.dwellS + 120,
    );
    const recovered = result.recoverS === null ? 'not in 2 h' : `${result.recoverS.toFixed(0)} s`;
    return `${result.hit}, ${result.sumS.toFixed(0)} s, ${recovered}, overlaps ${result.overlaps}`;
  });
  const worst = Math.max(...trains.map((c) => c.timeS)).toFixed(0);
  console.log(
    `| ${label} | ${trains.length} | ${trains.filter(differs).length} | ${worst} s | ${watch.overlaps} | ${held.join(' | ')} |`,
  );
}

/** What the switch at 'timetable' shows: departures, boards, arrivals, crossings. */
function planned(label: string, given: typeof city) {
  const result = compile(given);
  if (!result.ok) throw new Error('compile');
  const rail = result.compiled.rail!;
  const table = railTimetable(rail);
  const trains = table.routes.flatMap((route, i) => {
    if (route.kind === 'tram') return [];
    const own = table.departures.filter((d) => d.route === i);
    const waits = own.map((d) => d.timeS - d.requestedS);
    return `${i}: ${own.map((d) => d.timeS.toFixed(0)).join(' ')} (waits ${Math.max(...waits).toFixed(0)} s, ${route.lengthM.toFixed(0)} m, ${route.durationS.toFixed(1)} s)`;
  });
  const board = platformDepartures(rail, table, HBF, 7 * 3600, 6).map(
    (d) => `${d.route} +${(d.departureS - 7 * 3600).toFixed(0)} s`,
  );
  const arrivals = stationArrivals(rail, table, 7 * 3600, 8 * 3600);
  const scenario = defaultScenario('grid5x5', 1);
  scenario.startS = 7 * 3600;
  scenario.endS = 8 * 3600;
  const engine = createEngine();
  engine.load({ compiled: result.compiled, trips: [], scenario, population: [], params: {} });
  const closedS = rail.facilities!.map(() => 0);
  for (let second = 0; second < 1440; second++) {
    engine.step(10);
    engine.snapshot().rail!.crossings.forEach((state, i) => {
      if (state) closedS[i] = closedS[i]! + 1;
    });
  }
  const kinds = [...new Set(rail.facilities!.map((f) => f.kind))];
  console.log(
    `\n${label}: ${table.hash}\n- departures in 720 s: ${trains.join('; ')}\n- board of ${HBF} at 07:00: ${board.join(', ')}` +
      `\n- arrivals 07:00 to 08:00: ${arrivals.length}, at ${HBF} ${arrivals.filter((a) => a.platform === HBF).length}` +
      `\n- ${closedS.length} crossings (${kinds.join(', ')}), closed in 1440 s: ${closedS.join(' ')}`,
  );
  return { rail, table };
}

const before = planned('before', city);
const after = planned('after', next);
console.log(
  '\n| Service | Trains (not trams) in two hours | Off the table (1 s or 5 m) | Worst | Overlaps | The moved route held 120 s: hit, sum, recovered | The opposite one |\n| --- | ---: | ---: | ---: | ---: | --- | --- |',
);
stateful('before', before.rail, before.table);
stateful('after', after.rail, after.table);
// TASK-457's: all five routes' departures anew.
const trams = railTimetable(before.rail).routes.filter((r) => r.kind === 'tram').length;
const anew = buildTimetable(
  before.rail,
  'train',
  separateTracks(before.rail, before.table.routes.slice(0, -trams)).routes,
);
const first = anew.routes.length;
stateful('as TASK-457 counted', before.rail, {
  ...anew,
  routes: [...anew.routes, ...before.table.routes.slice(first)],
  departures: [...anew.departures, ...before.table.departures.filter((d) => d.route >= first)],
});

if (out) {
  mkdirSync(out, { recursive: true });
  const track = before.rail.tracks.find((t) => t.id === 'rt:12705')!;
  const centre = pointAtDistance(track.line, track.cumulative, track.lengthM / 2);
  const heading = headingAtDistance(track.line, track.cumulative, track.lengthM / 2);
  const [width, tall, scale, stretch] = [1180, 330, 1.4, 4];
  const at = (q: Vec2) => {
    const [x, y] = [q.x - centre.x, q.y - centre.y];
    return [
      (Math.cos(heading) * x + Math.sin(heading) * y) * scale + width / 2,
      (Math.cos(heading) * y - Math.sin(heading) * x) * scale * stretch + tall / 2,
    ].map((v) => v.toFixed(1));
  };
  const line = (points: readonly Vec2[], style: string) =>
    `<polyline points="${points.map((q) => at(q).join()).join(' ')}" fill="none" ${style}/>`;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width, height: tall + 100 } });
  for (const [name, { rail, table }] of Object.entries({ before, after })) {
    const colours: Record<string, string> = {
      [moved[0]!.id]: '#1f9d55',
      [moved[0]!.opposite]: '#eb6834',
    };
    const route = (r: TrainRoute, colour: string, stroke: number) =>
      r.sections
        .map((s) => line(rail.tracks[s.track]!.line, `stroke="${colour}" stroke-width="${stroke}"`))
        .join('');
    const others = table.routes.filter((r) => r.kind !== 'tram' && !(r.id in colours));
    const pairOf = table.routes.filter((r) => r.id in colours);
    const labels = ['rt:12705', 'rt:12460'].map((id) => {
      const t = rail.tracks.find((q) => q.id === id)!;
      const [x, y] = at(pointAtDistance(t.line, t.cumulative, t.lengthM / 2));
      return `<text x="${x}" y="${Number(y) - 8}" stroke="#fcfcfb" stroke-width="3" paint-order="stroke">${id}</text>`;
    });
    const key = [
      ['#1f9d55', `route 1, ${moved[0]!.id}`],
      ['#eb6834', `route 2, ${moved[0]!.opposite}`],
      ['#8a8a8a', 'other train routes'],
    ].map(
      ([colour, text], i) =>
        `<line x1="${16 + i * 390}" x2="${44 + i * 390}" y1="50" y2="50" stroke="${colour}" stroke-width="4"/><text x="${52 + i * 390}" y="54">${text!.replace('>', '&gt;')}</text>`,
    );
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${tall + 100}" font-family="Arial, sans-serif" font-size="12"><rect width="100%" height="100%" fill="#fcfcfb"/>
<svg y="66" width="${width}" height="${tall}" viewBox="0 0 ${width} ${tall}">${rail.platforms
      .filter((p) => p.mode === 'rail' && p.shape.kind === 'polygon')
      .map(
        (p) =>
          `<polygon points="${(p.shape.kind === 'polygon' ? p.shape.ring : []).map((q) => at(q).join()).join(' ')}" fill="#e6e2d3"/>`,
      )
      .join(
        '',
      )}${rail.tracks.map((t) => line(t.line, 'stroke="#b9b7af" stroke-width="1"')).join('')}${others
      .map((r) => route(r, '#8a8a8a', 2))
      .join(
        '',
      )}${pairOf.map((r, i) => route(r, colours[r.id]!, i ? 2.5 : 5.5)).join('')}${labels.join('')}</svg>
<text x="16" y="26" font-size="16" font-weight="bold">Freiburg Hauptbahnhof ${name}: ${name === 'before' ? 'routes 1 and 2 head-on on one platform track' : 'a platform track for each direction'}</text>${key.join('')}
<line x1="16" x2="${16 + 100 * scale}" y1="${tall + 84}" y2="${tall + 84}" stroke="#000" stroke-width="2"/><text x="${24 + 100 * scale}" y="${tall + 88}">100 m (across ${stretch} times as wide)</text>
<text x="${width - 12}" y="${tall + 88}" text-anchor="end">© OpenStreetMap contributors; synthetic service</text></svg>`;
    writeFileSync(join(out, `freiburg-hauptbahnhof-${name}.svg`), svg);
    await page.setContent(`<body style="margin:0">${svg}</body>`);
    await page.screenshot({ path: join(out, `freiburg-hauptbahnhof-${name}.png`) });
  }
  await browser.close();
}
