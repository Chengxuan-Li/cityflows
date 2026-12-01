import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { chromium } from '@playwright/test';
import {
  distance,
  headingAtDistance,
  nearestOnPolyline,
  pointAtDistance,
  polylineCrossings,
} from '../src/geo/polyline';
import type { Vec2 } from '../src/geo/vec2';
import { compileRail, type RailGraph } from '../src/network/rail';
import { trainDefaults, type TrainRoute, type TrainTimetable } from '../src/network/trains';
import { railTimetable } from '../src/network/trams';
import { openProject } from '../src/project/open';
import { compare, differs, incident, start } from './train-compare';

// TASK-457 phase 1: what branching, platform choice and coupling would find in each city. Read-only.
// Tables as Markdown; with an output directory, the pictures too.
//   node --experimental-strip-types --import ./bench/register.ts bench/rail-count.ts
//     [OUTDIR] [--city name] [--detail] [--no-runs]
const args = process.argv.slice(2);
const out = args[0] && !args[0].startsWith('--') ? args[0] : undefined;
const detail = args.includes('--detail');
const only = args.includes('--city') ? args[args.indexOf('--city') + 1] : undefined;

type Track = RailGraph['tracks'][number];
type Step = { track: number; forward: boolean };
const key = (s: Step) => `${s.track}/${s.forward}`;

/** As `directions` of `src/network/trains.ts`, which does not export it. */
function directions(rail: RailGraph) {
  return rail.tracks.map((t) => {
    if (t.preferredDirection && t.preferredDirection !== 'both') return t.preferredDirection;
    if (t.service || t.lengthM < 25) return 'both';
    const p = pointAtDistance(t.line, t.cumulative, t.lengthM / 2);
    const heading = headingAtDistance(t.line, t.cumulative, t.lengthM / 2);
    let nearest = 12,
      side = 0;
    for (const other of rail.tracks) {
      if (
        other === t ||
        other.service ||
        other.layer !== t.layer ||
        other.kind !== t.kind ||
        other.lengthM < 25
      )
        continue;
      const q = nearestOnPolyline(other.line, p);
      if (q.away < 2 || q.away >= nearest || q.along < 1 || q.along > other.lengthM - 1) continue;
      const angle = headingAtDistance(other.line, other.cumulative, q.along);
      if (Math.abs(Math.cos(angle - heading)) < 0.97) continue;
      nearest = q.away;
      side = Math.cos(heading) * (q.point.y - p.y) - Math.sin(heading) * (q.point.x - p.x);
    }
    return side > 0 ? 'backward' : side < 0 ? 'forward' : 'both';
  });
}

interface World {
  name: string;
  rail: RailGraph;
  table: TrainTimetable;
  routes: TrainRoute[];
  allowed: string[];
  next: Map<string, number[]>;
}
const end = (rail: RailGraph, s: Step) =>
  s.forward ? rail.tracks[s.track]!.toNode : rail.tracks[s.track]!.fromNode;
const head = (rail: RailGraph, s: Step) =>
  s.forward ? rail.tracks[s.track]!.fromNode : rail.tracks[s.track]!.toNode;

interface Found {
  path: Step[];
  lengthM: number;
  /** Metres against the inferred direction, and over yard tracks. */
  wrongM: number;
  yardM: number;
}
/** The cheapest way from a step on to one that `goal` takes, or back (`reverse`). Tagged directions
 * bind; a wrong way by the geometry costs 100 times, a yard track 10 times. */
function way(
  w: World,
  from: Step,
  reverse: boolean,
  goal: (s: Step, first: boolean) => boolean,
  enter: (s: Step) => boolean = () => true,
): Found | null {
  const { rail } = w;
  const tram = rail.tracks[from.track]!.kind === 'tram';
  const wrong = (s: Step) =>
    w.allowed[s.track] !== 'both' && w.allowed[s.track] !== (s.forward ? 'forward' : 'backward');
  const queue: (Found & { cost: number })[] = [];
  const push = (s: Step, before: (Found & { cost: number }) | null) => {
    const t = rail.tracks[s.track]!;
    if ((t.kind === 'tram') !== tram || !enter(s)) return;
    if (
      t.preferredDirection &&
      t.preferredDirection !== 'both' &&
      t.preferredDirection !== (s.forward ? 'forward' : 'backward')
    )
      return;
    const yard = t.service === 'yard' || t.service === 'spur';
    queue.push({
      path: [...(before?.path ?? []), s],
      lengthM: (before?.lengthM ?? 0) + t.lengthM,
      wrongM: (before?.wrongM ?? 0) + (wrong(s) ? t.lengthM : 0),
      yardM: (before?.yardM ?? 0) + (yard ? t.lengthM : 0),
      cost: (before?.cost ?? 0) + t.lengthM * (wrong(s) ? 100 : yard ? 10 : 1),
    });
  };
  push(from, null);
  const seen = new Set<string>();
  while (queue.length) {
    queue.sort((a, b) => a.cost - b.cost);
    const state = queue.shift()!,
      s = state.path.at(-1)!;
    if (seen.has(key(s))) continue;
    seen.add(key(s));
    if (goal(s, state.path.length === 1)) return state;
    const node = reverse ? head(rail, s) : end(rail, s);
    for (const track of w.next.get(`${node}/${s.track}`) ?? [])
      push({ track, forward: (rail.tracks[track]!.fromNode === node) !== reverse }, state);
  }
  return null;
}

const centre = (points: Vec2[]): Vec2 => ({
  x: points.reduce((a, p) => a + p.x, 0) / points.length,
  y: points.reduce((a, p) => a + p.y, 0) / points.length,
});
const shapePoints = (shape: RailGraph['platforms'][number]['shape']) =>
  shape.kind === 'point' ? [shape.pos] : shape.kind === 'line' ? shape.line : shape.ring;

/** How far a drawn platform reaches along the route about a stop, metres of the route: a route may
 * pass a platform twice. */
function along(w: World, route: TrainRoute, points: Vec2[], atM: number): [number, number] {
  const withinM = 6,
    windowM = route.kind === 'tram' ? 80 : 300;
  let a = Infinity,
    b = -Infinity;
  // Its outline every metre, so a ring of four corners beside a curve counts too.
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1]!,
      q = points[i]!,
      n = Math.max(1, Math.ceil(distance(p, q)));
    for (let j = 0; j <= n; j++) {
      const at = { x: p.x + ((q.x - p.x) * j) / n, y: p.y + ((q.y - p.y) * j) / n };
      for (const s of route.sections) {
        const t = w.rail.tracks[s.track]!,
          near = nearestOnPolyline(t.line, at);
        if (near.away > withinM) continue;
        const m = s.startM + (s.forward ? near.along : t.lengthM - near.along);
        if (Math.abs(m - atM) > windowM) continue;
        a = Math.min(a, m);
        b = Math.max(b, m);
      }
    }
  }
  return [a, b];
}

/** The tracks of one station abreast of a point of a route. */
function abreast(
  w: World,
  route: TrainRoute,
  atM: number,
  platforms: Set<string>,
  shapes: Vec2[][],
) {
  const s = route.sections.find((s) => atM >= s.startM && atM <= s.endM) ?? route.sections[0]!;
  const t = w.rail.tracks[s.track]!,
    m = Math.max(0, Math.min(t.lengthM, s.forward ? atM - s.startM : s.endM - atM));
  const p = pointAtDistance(t.line, t.cumulative, m),
    h = headingAtDistance(t.line, t.cumulative, m) + (s.forward ? 0 : Math.PI);
  const n = { x: -Math.sin(h), y: Math.cos(h) };
  const cut = [
    { x: p.x - 90 * n.x, y: p.y - 90 * n.y },
    { x: p.x + 90 * n.x, y: p.y + 90 * n.y },
  ];
  const found: { track: Track; offM: number; forward: boolean; own: boolean }[] = [];
  for (const other of w.rail.tracks) {
    if ((other.kind === 'tram') !== (t.kind === 'tram') || other.layer !== t.layer) continue;
    for (const hit of polylineCrossings(cut, other.line)) {
      const angle = headingAtDistance(other.line, other.cumulative, hit.alongB) - h;
      if (Math.abs(Math.cos(angle)) < 0.9) continue;
      const beside = shapes.some((ring) =>
        ring.length > 1
          ? nearestOnPolyline(ring, hit.point).away < 5
          : distance(ring[0]!, hit.point) < 5,
      );
      if (!platforms.has(other.id) && !beside) continue;
      if (found.some((f) => Math.abs(f.offM - (hit.alongA - 90)) < 1)) continue;
      found.push({
        track: other,
        offM: hit.alongA - 90,
        forward: Math.cos(angle) > 0,
        own: Math.abs(hit.alongA - 90) < 1,
      });
    }
  }
  return found.sort((a, b) => a.offM - b.offM);
}

const worlds: World[] = [];
for (const file of readdirSync('fixtures/projects').sort()) {
  const name = file.replace('.cityflows.json', '');
  if (only && name !== only) continue;
  const opened = await openProject(readFileSync(`fixtures/projects/${file}`, 'utf8'));
  if (!opened.ok) throw new Error(`${name}: ${opened.error}`);
  const rail = compileRail(opened.project.city);
  if (!rail) continue;
  const next = new Map<string, number[]>();
  for (const c of rail.connections) {
    const k = `${c.node}/${c.from}`;
    next.set(k, [...(next.get(k) ?? []), c.to]);
  }
  const table = railTimetable(rail);
  worlds.push({ name, rail, table, routes: table.routes, allowed: directions(rail), next });
}

const row = (...cells: (string | number)[]) => console.log(`| ${cells.join(' | ')} |`);
const table = (text: string, ...columns: string[]) => {
  console.log(`\n### ${text}\n`);
  row(...columns);
  row(...columns.map(() => '---'));
};
const id = (w: World, track: number) => w.rail.tracks[track]!.id;
const lineName = (t: Track) => t.name ?? t.usage ?? t.service ?? 'unnamed';
const near = (w: World, p: Vec2) => {
  const places = [
    ...w.rail.platforms
      .filter((q) => q.mode === 'rail' && q.tracks.length && q.station)
      .map((q) => ({ name: q.name, p: centre(shapePoints(q.shape)) })),
    ...(w.rail.tramStops ?? []).map((q) => ({ name: q.name, p: q.halts[0]!.pos })),
  ].sort((a, b) => distance(a.p, p) - distance(b.p, p));
  return places[0] ? `${places[0].name}, ${distance(places[0].p, p).toFixed(0)} m` : '-';
};

// 1. Switches, trunks and tracks used in both directions.
interface Junction {
  facing: boolean;
  node: number;
  by: Map<number, Set<number>>;
}
function junctions(w: World): Junction[] {
  const all = new Map<string, Junction>();
  const note = (facing: boolean, node: number, stem: number, to: number, r: number) => {
    const k = `${facing}/${node}/${stem}`;
    const j = all.get(k) ?? { facing, node, by: new Map<number, Set<number>>() };
    all.set(k, j);
    j.by.set(to, (j.by.get(to) ?? new Set()).add(r));
  };
  w.routes.forEach((route, r) => {
    for (let i = 1; i < route.sections.length; i++) {
      const a = route.sections[i - 1]!,
        b = route.sections[i]!,
        node = end(w.rail, a);
      note(true, node, a.track, b.track, r);
      note(false, node, b.track, a.track, r);
    }
  });
  return [...all.values()].filter((j) => j.by.size > 1);
}
function headOn(w: World) {
  const pairs = new Map<string, { lengthM: number; tracks: number[] }>();
  w.rail.tracks.forEach((t) => {
    const on = w.routes.flatMap((r, i) =>
      r.sections.filter((s) => s.track === t.idx).map((s) => ({ i, forward: s.forward })),
    );
    for (const a of on)
      for (const b of on) {
        if (!a.forward || b.forward || a.i === b.i) continue;
        const k = [a.i, b.i].sort((x, y) => x - y).join(' and ');
        const g = pairs.get(k) ?? { lengthM: 0, tracks: [] };
        pairs.set(k, g);
        g.lengthM += t.lengthM;
        g.tracks.push(t.idx);
      }
  });
  return pairs;
}

/** An end a line could also run to (or come from): another map edge, or a track end. */
interface Branch {
  route: number;
  out: boolean;
  node: number;
  at: number;
  apartM: number;
  wrongM: number;
  terminal: boolean;
  path: Step[];
}
const last = (w: World, n: { tracks: number[] }) => w.rail.tracks[n.tracks[0]!]!;
/** Ends of running tracks inside the map. */
const trackEnds = (w: World) =>
  w.rail.nodes.filter((n) => {
    if (n.tracks.length !== 1 || n.boundary) return false;
    const t = last(w, n);
    return !['yard', 'spur', 'siding', 'military'].includes(t.service ?? t.usage ?? '');
  });
function branches(w: World): Branch[] {
  const { rail } = w;
  const found: Branch[] = [];
  const goals = [
    ...rail.nodes.filter((n) => n.boundary && last(w, n).service !== 'yard'),
    ...trackEnds(w),
  ];
  w.routes.forEach((route, r) => {
    const own = new Set(route.sections.map(key));
    const ends = new Set([route.from, route.to, route.terminal]);
    const main = (s: Step) =>
      !own.has(key(s)) &&
      (route.kind === 'tram' ||
        !['yard', 'spur', 'siding'].includes(rail.tracks[s.track]!.service ?? ''));
    for (const outward of [true, false]) {
      const seen = new Set<number>();
      const steps = outward ? route.sections : [...route.sections].reverse();
      steps.forEach((s, i) => {
        const node = outward ? end(rail, s) : head(rail, s);
        for (const track of w.next.get(`${node}/${s.track}`) ?? []) {
          if (steps[i + 1]?.track === track) continue;
          const from = { track, forward: (rail.tracks[track]!.fromNode === node) === outward };
          for (const n of goals) {
            if (ends.has(n.idx) || seen.has(n.idx)) continue;
            const at = (q: Step) => (outward ? end(rail, q) : head(rail, q)) === n.idx;
            const path = way(w, from, !outward, at, main);
            const share = route.kind === 'tram' ? 0 : 0.15;
            if (!path || path.wrongM > share * (route.lengthM / 2 + path.lengthM)) continue;
            seen.add(n.idx);
            const other = rail.nodes[outward ? route.to : route.from]!;
            found.push({
              route: r,
              out: outward,
              node: n.idx,
              at: node,
              apartM: distance(n.pos, other.pos),
              wrongM: path.wrongM,
              terminal: !n.boundary,
              path: path.path,
            });
          }
        }
      });
    }
  });
  return found;
}

// 2. and 3. The calls of a route: its platform's length, and the tracks abreast of it.
interface Choice {
  track: number;
  /** Leaves the route and comes back to it; else it has a map edge of its own. */
  within: boolean;
  wrongM: number;
  yardM: number;
  same: number[];
  opposite: number[];
}
interface Call {
  route: number;
  /** By the route's stops; -1 where the train passes a platform without a station. */
  stop: number;
  name: string;
  platform: string;
  atM: number;
  own: number;
  shape: string;
  lengthM: number;
  cut: boolean;
  choices: Choice[];
}
function calls(w: World): Call[] {
  const { rail, routes } = w;
  const found: Call[] = [];
  const shapeOf = (platform: string) => rail.platforms.find((p) => p.id === platform)!.shape;
  routes.forEach((route, r) => {
    const index = new Map(route.sections.map((s, i) => [key(s), i]));
    const list = route.stops.map((s, stop) => ({
      stop,
      platform: s.platform,
      name: s.name,
      atM: s.haltM ?? s.positionM,
    }));
    if (!list.length)
      for (const p of rail.platforms) {
        if (p.mode !== 'rail' || p.station || p.shape.kind === 'point') continue;
        const s = route.sections.find((s) => p.tracks.includes(id(w, s.track)));
        if (!s) continue;
        const [a, b] = along(w, route, shapePoints(p.shape), (s.startM + s.endM) / 2);
        if (a < b) list.push({ stop: -1, platform: p.id, name: p.name, atM: (a + b) / 2 });
      }
    for (const call of list) {
      const platform = rail.platforms.find((p) => p.id === call.platform),
        tram = rail.tramStops?.find((s) => s.id === call.platform);
      const tracks = new Set<string>(),
        shapes: Vec2[][] = [];
      for (const p of rail.platforms)
        if (platform && p.mode === 'rail' && p.station === platform.station && p.tracks.length) {
          p.tracks.forEach((t) => tracks.add(t));
          shapes.push(shapePoints(p.shape));
        }
      for (const s of rail.tramStops ?? [])
        if (tram && s.name === tram.name) s.halts.forEach((h) => tracks.add(h.track));
      const at = abreast(w, route, call.atM, tracks, shapes);
      const users = (s: Step) =>
        routes.flatMap((q, i) => (q.sections.some((x) => key(x) === key(s)) ? [i] : []));
      const choices = at.flatMap((t): Choice[] => {
        if (t.own) return [];
        const step = { track: t.track.idx, forward: t.forward };
        const onto = (s: Step) => index.has(key(s));
        const onward = way(w, step, false, (s) => onto(s) || rail.nodes[end(rail, s)]!.boundary);
        const before = way(w, step, true, (s) => onto(s) || rail.nodes[head(rail, s)]!.boundary);
        if (!onward || !before) return [];
        const to = index.get(key(onward.path.at(-1)!)),
          from = index.get(key(before.path.at(-1)!));
        if (to !== undefined && from !== undefined && from >= to) return [];
        const wrongM = onward.wrongM + before.wrongM;
        if (wrongM > (route.kind === 'tram' ? 0 : 0.15 * route.lengthM)) return [];
        return [
          {
            track: t.track.idx,
            within: to !== undefined && from !== undefined,
            wrongM,
            yardM: onward.yardM + before.yardM,
            same: users(step),
            opposite: users({ ...step, forward: !step.forward }),
          },
        ];
      });
      const points = platform
        ? shapePoints(platform.shape)
        : tram?.platform?.kind === 'generated'
          ? tram.platform.ring
          : tram?.platform
            ? shapePoints(shapeOf(tram.platform.platform))
            : [];
      const [a, b] = along(w, route, points, call.atM);
      found.push({
        ...call,
        route: r,
        own: at.find((t) => t.own)?.track.idx ?? -1,
        shape: platform?.shape.kind ?? tram?.platform?.kind ?? 'none',
        lengthM: a < b ? b - a : 0,
        cut: a < 1 || b > route.lengthM - 1,
        choices,
      });
    }
  });
  return found;
}

const counted = worlds.map((w) => ({
  w,
  junctions: junctions(w),
  headOn: headOn(w),
  branches: branches(w),
  calls: calls(w),
}));

table(
  'In service',
  'City',
  'Routes train, tram',
  'Switches facing, trailing',
  'Where',
  'Pairs head-on on one track',
);
for (const c of counted) {
  const { w } = c;
  const trams = w.routes.filter((r) => r.kind === 'tram').length;
  row(
    w.name,
    `${w.routes.length - trams}, ${trams}`,
    `${c.junctions.filter((j) => j.facing).length}, ${c.junctions.filter((j) => !j.facing).length}`,
    c.junctions
      .map((j) => {
        const node = w.rail.nodes[j.node]!;
        const ways = [...j.by].map(([t, rs]) => `${id(w, t)} by ${[...rs].join(' ')}`).join(', ');
        return `${j.facing ? 'facing' : 'trailing'} ${node.id} (${near(w, node.pos)}): ${ways}`;
      })
      .join('; ') || '-',
    [...c.headOn].map(([k, g]) => `${k} over ${g.lengthM.toFixed(0)} m`).join('; ') || '-',
  );
}

table('One direction of a track, several routes', 'City', 'Routes', 'Length', 'Gaps, s', 'Even');
for (const { w } of counted) {
  const trunks = new Map<string, { lengthM: number; first: Step }>();
  w.rail.tracks.forEach((t) => {
    for (const forward of [true, false]) {
      const s = { track: t.idx, forward };
      const on = w.routes.flatMap((r, i) => (r.sections.some((q) => key(q) === key(s)) ? [i] : []));
      if (on.length < 2) continue;
      const g = trunks.get(on.join(', ')) ?? { lengthM: 0, first: s };
      trunks.set(on.join(', '), g);
      g.lengthM += t.lengthM;
    }
  });
  for (const [k, g] of trunks) {
    const on = k.split(', ').map(Number);
    const times = w.table.departures
      .filter((d) => on.includes(d.route))
      .map((d) => {
        const route = w.routes[d.route]!,
          i = route.sections.findIndex((s) => key(s) === key(g.first));
        return (d.timeS + route.occupancy[i]!.enterS) % w.table.periodS;
      })
      .sort((a, b) => a - b);
    const gaps = times.map((t, i) => t - (i ? times[i - 1]! : times.at(-1)! - w.table.periodS));
    row(
      w.name,
      k,
      `${g.lengthM.toFixed(0)} m`,
      gaps.map((s) => s.toFixed(0)).join(' '),
      (w.table.periodS / times.length).toFixed(0),
    );
  }
}

table(
  'Ends a route could branch to or from',
  'City',
  'Route',
  'Other end',
  'Leaves or joins at',
  'From its own end',
  'Line there, own',
  'Wrong way',
);
/** Parallel tracks of one line at the map edge are no branch. */
const parallel = (b: Branch) => b.apartM < 60 && !b.terminal;
for (const { w, branches: list } of counted)
  for (const b of list) {
    const route = w.routes[b.route]!,
      node = w.rail.nodes[b.node]!,
      own = w.rail.nodes[b.out ? route.to : route.from]!;
    if (parallel(b) && !detail) continue;
    row(
      w.name,
      `${b.route} ${route.id}`,
      `${b.out ? 'to' : 'from'} ${node.id}${b.terminal ? ' (track end)' : ''}`,
      `${w.rail.nodes[b.at]!.id} (${near(w, w.rail.nodes[b.at]!.pos)})`,
      `${b.apartM.toFixed(0)} m${parallel(b) ? ', parallel' : ''}`,
      `${lineName(last(w, node))}, ${lineName(last(w, own))}`,
      `${b.wrongM.toFixed(0)} m`,
    );
  }

table(
  'Other platform tracks for the same direction',
  'City',
  'Stop',
  'Route',
  'Its track',
  'Others (used the same way, the other way; against the inferred direction, over yard tracks)',
);
for (const { w, calls: list } of counted)
  for (const c of list) {
    if (!c.choices.length) continue;
    row(
      w.name,
      `${c.name} ${c.platform}${c.stop < 0 ? ', passed' : ''}`,
      c.route,
      c.own < 0 ? '-' : id(w, c.own),
      c.choices
        .map(
          (x) =>
            `${id(w, x.track)} ${x.within ? 'and back' : 'other map edge'}` +
            ` (${x.same.join(' ') || 'none'}, ${x.opposite.join(' ') || 'none'}; ${x.wrongM.toFixed(0)} m, ${x.yardM.toFixed(0)} m)`,
        )
        .join('; '),
    );
  }

table(
  'Drawn platform against the train',
  'City',
  'Stop',
  'Route',
  'Platform',
  'Train',
  'One fits',
  'Two fit',
);
const trainM = (w: World, c: Call) => trainDefaults[w.routes[c.route]!.kind].lengthM;
for (const { w, calls: list } of counted)
  for (const c of list)
    row(
      w.name,
      `${c.name} ${c.platform}${c.stop < 0 ? ', passed' : ''}`,
      `${c.route} ${w.routes[c.route]!.kind}`,
      c.lengthM
        ? `${c.lengthM.toFixed(0)} m ${c.shape}${c.cut ? ', cut by the map edge' : ''}`
        : '-',
      trainM(w, c),
      c.lengthM >= trainM(w, c) ? 'yes' : 'no',
      c.lengthM >= 2 * trainM(w, c) ? 'yes' : 'no',
    );

table(
  'Track ends outside yards, sidings and spurs, and every end in service',
  'City',
  'End',
  'Line',
  'Platform',
  'Way in (wrong way)',
  'Way out (wrong way)',
  'In service by',
);
for (const { w } of counted) {
  const ends = trackEnds(w);
  for (const n of w.rail.nodes) {
    const by = w.routes.flatMap((r, i) => (r.terminal === n.idx ? [i] : []));
    if (!by.length && !ends.includes(n)) continue;
    const t = last(w, n);
    if (t.kind === 'narrow_gauge') continue;
    const inward = { track: t.idx, forward: t.toNode === n.idx };
    const before = way(w, inward, true, (s) => w.rail.nodes[head(w.rail, s)]!.boundary),
      after = way(
        w,
        { ...inward, forward: !inward.forward },
        false,
        (s) => w.rail.nodes[end(w.rail, s)]!.boundary,
      );
    // Beside its last two tracks.
    const beside = (p: RailGraph['platforms'][number]) =>
      (before?.path.slice(0, 2) ?? [inward]).some((s) => {
        const q = w.rail.tracks[s.track]!;
        if (p.tracks.includes(q.id)) return true;
        if (p.layer !== q.layer) return false;
        return [0.1, 0.3, 0.5, 0.7, 0.9].some((x) => {
          const at = pointAtDistance(q.line, q.cumulative, x * q.lengthM);
          return nearestOnPolyline(shapePoints(p.shape), at).away < 5;
        });
      });
    const platforms = w.rail.platforms.filter(
      (p) => p.mode === 'rail' && p.shape.kind !== 'point' && beside(p),
    );
    const say = (f: Found | null, node: (s: Step) => number) =>
      f
        ? `${f.lengthM.toFixed(0)} m, ${w.rail.nodes[node(f.path.at(-1)!)]!.id} (${f.wrongM.toFixed(0)} m)`
        : 'none';
    row(
      w.name,
      `${n.id} ${t.id}`,
      lineName(t),
      platforms
        .map((p) => `${p.id} ${p.name}${p.tracks.length ? '' : ', without tracks'}`)
        .join('; ') || '-',
      say(before, (s) => head(w.rail, s)),
      say(after, (s) => end(w.rail, s)),
      by.join(' ') || '-',
    );
  }
}

table('Platforms of a station that no track serves', 'City', 'How many', 'Nearest track');
for (const { w } of counted) {
  const lost = w.rail.platforms.flatMap((p) => {
    if (p.mode !== 'rail' || !p.station || p.shape.kind === 'point' || p.tracks.length) return [];
    const nearest = w.rail.tracks
      .map((t) => ({
        t,
        away: Math.min(...shapePoints(p.shape).map((q) => nearestOnPolyline(t.line, q).away)),
      }))
      .sort((a, b) => a.away - b.away)[0]!;
    return nearest.away > 15
      ? []
      : [
          `${p.id} ${p.name}: ${nearest.t.id}, ${nearest.away.toFixed(1)} m, layers ${p.layer} and ${nearest.t.layer}`,
        ];
  });
  if (lost.length) row(w.name, lost.length, lost.join('; '));
}

// Freiburg Hauptbahnhof with a track for each direction (TASK-454 phase 5), and a late train there.
const freiburg = worlds.find((w) => w.name === 'freiburg');
const HBF = ['train:rn:12150>rn:12827', 'train:rn:12827>rn:12160'];
/** The service that follows when no route may enter these tracks this way. */
function without(w: World, bans: [string, boolean][]): World {
  const barred = bans.map(([track, forward]) => {
    const t = w.rail.tracks.find((q) => q.id === track)!;
    return `${forward ? t.fromNode : t.toNode}/${t.idx}`;
  });
  const connections = w.rail.connections.filter((c) => !barred.includes(`${c.node}/${c.to}`));
  const rail = { ...w.rail, connections };
  const service = railTimetable(rail);
  return { ...w, rail, table: service, routes: service.routes };
}
const variants: { label: string; w: World }[] = freiburg
  ? [
      { label: 'as now', w: freiburg },
      { label: 'route 1 over rt:12460', w: without(freiburg, [['rt:12705', true]]) },
      {
        label: 'route 1 barred from rt:12705 and rt:12460',
        w: without(freiburg, [
          ['rt:12705', true],
          ['rt:12460', false],
        ]),
      },
    ]
  : [];
const DWELL_S = 120;
/** A train of a route held `DWELL_S` longer at one stop, after minute 30. */
function late(w: World, route: number, stop: number) {
  const probe = start(w.rail, w.table);
  const line = probe.layout.lines[route]!.motion;
  const at = line.stops.findIndex((s) => s.stop === stop);
  if (at < 0) return null;
  const run = probe.trains.runs.find((r) => r.route === route && r.dueS >= 1800)!;
  const call = line.stops[at]!;
  return incident(
    'dwell',
    w.rail,
    w.table,
    {
      disruptions: [
        { kind: 'dwell', departure: run.departure, cycle: run.cycle, stop: at, extraS: DWELL_S },
      ],
    },
    run.dueS + call.arrivalS + call.dwellS + DWELL_S,
  );
}
const recovered = (s: number | null) => (s === null ? 'not in two hours' : `${s.toFixed(0)} s`);
if (freiburg && !args.includes('--no-runs')) {
  table(
    'Freiburg Hauptbahnhof',
    'Service',
    'Head-on',
    'Trains (not trams) in two hours',
    'Off the table (1 s or 5 m)',
    'Worst',
    'Overlaps',
    'Route 1 held 120 s: hit, sum, recovered',
    'Route 2',
  );
  for (const { label, w } of variants) {
    const watch = start(w.rail, w.table);
    const trains = compare(watch).filter((c) => w.routes[c.run.route]!.kind !== 'tram');
    const pair = HBF.map((r) => w.routes.findIndex((q) => q.id === r));
    const incidents = pair.map((route) => {
      if (route < 0) return 'no route';
      const result = late(w, route, 0)!;
      if (result.overlaps || result.shared) throw new Error(`${label}: bodies overlap`);
      return `${result.hit}, ${result.sumS.toFixed(0)} s, ${recovered(result.recoverS)}`;
    });
    const shared = headOn(w).get([...pair].sort((a, b) => a - b).join(' and '));
    row(
      label,
      shared
        ? `${shared.lengthM.toFixed(0)} m: ${shared.tracks.map((t) => id(w, t)).join(' ')}`
        : '-',
      trains.length,
      trains.filter(differs).length,
      `${Math.max(...trains.map((c) => c.timeS)).toFixed(0)} s`,
      watch.overlaps,
      ...incidents,
    );
  }
}

// What a free track could save at most: the other trains a late one hits.
if (!args.includes('--no-runs')) {
  table(
    'One train held 120 s at a stop',
    'City',
    'Stop',
    'Route',
    'Others hit',
    'Their sum',
    'Recovered after',
    'Another track in its direction',
  );
  for (const { w, calls: list } of counted)
    for (const c of list) {
      const result = c.stop < 0 ? null : late(w, c.route, c.stop);
      if (!result || (result.hit < 2 && !c.choices.length)) continue;
      row(
        w.name,
        `${c.name} ${c.platform}`,
        `${c.route} ${w.routes[c.route]!.kind}`,
        Math.max(0, result.hit - 1),
        `${Math.max(0, result.sumS - result.maxS).toFixed(0)} s`,
        recovered(result.recoverS),
        c.choices.length ? c.choices.map((x) => id(w, x.track)).join(' ') : 'no',
      );
    }
}

// --- pictures ---
const INK = {
  ground: '#fcfcfb',
  text: '#0b0b0b',
  quiet: '#52514e',
  rail: '#b9b7af',
  platform: '#e6e2d3',
  a: '#2a78d6',
  b: '#eb6834',
  free: '#1f9d55',
  far: '#8e4ec6',
};
const esc = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
interface Picture {
  file: string;
  title: string;
  note: string;
  w: World;
  centre: Vec2;
  heading: number;
  /** Half the extent along and across the heading, metres; pixels a metre; across, as many times. */
  half: [number, number];
  scale: number;
  stretch?: number;
  paths: { steps: Step[]; colour: string; label: string; dash?: string; width?: number }[];
  marks: { at: Vec2; text: string; colour?: string; below?: boolean }[];
}
function draw(p: Picture) {
  const stretch = p.stretch ?? 1,
    width = Math.round(2 * p.half[0] * p.scale),
    tall = Math.round(2 * p.half[1] * p.scale * stretch),
    top = 64 + 18 * Math.ceil(p.paths.filter((x) => x.label).length / 2),
    height = top + tall + 26;
  const cos = Math.cos(p.heading),
    sin = Math.sin(p.heading);
  const at = (q: Vec2): [number, number] => {
    const x = q.x - p.centre.x,
      y = q.y - p.centre.y;
    return [
      (cos * x + sin * y + p.half[0]) * p.scale,
      top + (cos * y - sin * x + p.half[1]) * p.scale * stretch,
    ];
  };
  const points = (line: readonly Vec2[]) =>
    line
      .map(at)
      .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
      .join(' ');
  const body: string[] = [];
  for (const q of p.w.rail.platforms)
    if (q.mode !== 'bus' && q.shape.kind === 'polygon')
      body.push(`<polygon points="${points(q.shape.ring)}" fill="${INK.platform}"/>`);
    else if (q.mode !== 'bus' && q.shape.kind === 'line')
      body.push(
        `<polyline points="${points(q.shape.line)}" fill="none" stroke="${INK.platform}" stroke-width="5"/>`,
      );
  for (const t of p.w.rail.tracks)
    body.push(
      `<polyline points="${points(t.line)}" fill="none" stroke="${INK.rail}" stroke-width="1"/>`,
    );
  for (const path of p.paths)
    for (const s of path.steps)
      body.push(
        `<polyline points="${points(p.w.rail.tracks[s.track]!.line)}" fill="none" stroke="${path.colour}" stroke-width="${path.width ?? 2.5}"${path.dash ? ` stroke-dasharray="${path.dash}"` : ''}/>`,
      );
  for (const m of p.marks) {
    const [x, y] = at(m.at);
    body.push(
      `<circle cx="${x}" cy="${y}" r="4" fill="${m.colour ?? INK.text}"/>` +
        `<text x="${m.below ? x - 4 : x + 6}" y="${m.below ? y + 18 : y - 7}"${m.below ? ' text-anchor="end"' : ''} fill="${INK.text}" stroke="${INK.ground}" stroke-width="3" paint-order="stroke">${esc(m.text)}</text>`,
    );
  }
  const keys = p.paths
    .filter((x) => x.label)
    .map(
      (x, i) =>
        `<line x1="${16 + (i % 2) * (width / 2)}" x2="${44 + (i % 2) * (width / 2)}" y1="${62 + 18 * Math.floor(i / 2)}" y2="${62 + 18 * Math.floor(i / 2)}" stroke="${x.colour}" stroke-width="3"${x.dash ? ` stroke-dasharray="${x.dash}"` : ''}/>` +
        `<text x="${52 + (i % 2) * (width / 2)}" y="${66 + 18 * Math.floor(i / 2)}">${esc(x.label)}</text>`,
    );
  const bar = 100 * p.scale > width / 3 ? 20 : 100;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Arial, sans-serif" font-size="12" fill="${INK.quiet}">
<rect width="100%" height="100%" fill="${INK.ground}"/>
<svg x="0" y="${top}" width="${width}" height="${tall}" viewBox="0 ${top} ${width} ${tall}">${body.join('')}</svg>
<text x="16" y="24" font-size="16" font-weight="bold" fill="${INK.text}">${esc(p.title)}</text>
<text x="16" y="43">${esc(p.note)}</text>${keys.join('')}
<line x1="16" x2="${16 + bar * p.scale}" y1="${height - 12}" y2="${height - 12}" stroke="${INK.text}" stroke-width="2"/>
<text x="${24 + bar * p.scale}" y="${height - 8}">${bar} m${stretch > 1 ? ` (across ${stretch} times as wide)` : ''}</text>
<text x="${width - 12}" y="${height - 8}" text-anchor="end">© OpenStreetMap contributors; synthetic service</text></svg>`;
}

/** Bars of the drawn platforms, with today's train and two of them. */
function bars() {
  const seen = new Set<string>();
  const list = counted.flatMap(({ w, calls: all }) =>
    all.flatMap((c) => {
      const tram = w.routes[c.route]!.kind === 'tram';
      const k = `${w.name}/${c.platform}`;
      if (tram || !c.lengthM || c.cut || seen.has(k)) return [];
      seen.add(k);
      return [{ label: `${w.name}: ${c.name} ${c.platform}`, c, train: trainM(w, c) }];
    }),
  );
  const [width, left, line] = [1000, 360, 17];
  const height = 70 + list.length * line + 30;
  const X = (m: number) => left + (m / 450) * (width - left - 20);
  const body = list.map(({ label, c, train }, i) => {
    const y = 64 + i * line;
    const colour = c.lengthM < train ? INK.b : c.lengthM < 2 * train ? INK.a : INK.free;
    const tick = (m: number) =>
      `<line x1="${X(m)}" x2="${X(m)}" y1="${y - 1}" y2="${y + 13}" stroke="${INK.text}" stroke-width="2"/>`;
    return (
      `<text x="${left - 8}" y="${y + 10}" text-anchor="end">${esc(label)}</text>` +
      `<rect x="${left}" y="${y}" width="${X(c.lengthM) - left}" height="12" fill="${colour}"/>` +
      `${tick(train)}${tick(2 * train)}<text x="${X(c.lengthM) + 5}" y="${y + 10}" stroke="${INK.ground}" stroke-width="3" paint-order="stroke">${c.lengthM.toFixed(0)}</text>`
    );
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Arial, sans-serif" font-size="11" fill="${INK.quiet}">
<rect width="100%" height="100%" fill="${INK.ground}"/>
<text x="16" y="24" font-size="16" font-weight="bold" fill="${INK.text}">Drawn platform beside the route, metres, where trains call or pass</text>
<text x="16" y="44">Ticks: one train (135 m with stops, 200 m without) and two. Orange: shorter than one; blue: one fits; green: two fit.</text>
${body.join('\n')}</svg>`;
}

if (out) {
  mkdirSync(out, { recursive: true });
  const files = new Map<string, string>([['platform-lengths', bars()]]);
  const add = (p: Picture) => files.set(p.file, draw(p));
  const of = (name: string) => counted.find((c) => c.w.name === name);
  const mid = (w: World, track: string) => {
    const t = w.rail.tracks.find((q) => q.id === track)!;
    return {
      at: pointAtDistance(t.line, t.cumulative, t.lengthM / 2),
      heading: headingAtDistance(t.line, t.cumulative, t.lengthM / 2),
    };
  };
  const serve = (w: World, r: number, colour: string, label: string, width?: number) => ({
    steps: w.routes[r]!.sections,
    colour,
    label,
    ...(width && { width }),
  });
  const path = (c: (typeof counted)[number], node: string) =>
    c.branches.find((b) => c.w.rail.nodes[b.node]!.id === node)!;

  const fr = of('freiburg');
  if (fr) {
    const { w } = fr;
    const at = mid(w, 'rt:12705');
    const moved = variants[1]!.w.routes.find((r) => r.id === HBF[0])!;
    const alone = moved.sections.filter(
      (s) => !w.routes[1]!.sections.some((q) => q.track === s.track),
    );
    const third = w.rail.tracks.find((t) => t.id === 'rt:13145')!;
    const free = (forward: boolean) =>
      way(w, { track: third.idx, forward }, false, (s) => w.rail.nodes[end(w.rail, s)]!.boundary)!;
    for (const forward of [true, false]) {
      const f = free(forward);
      console.log(
        `
rt:13145 ${forward ? 'forward' : 'backward'} to ${w.rail.nodes[end(w.rail, f.path.at(-1)!)]!.id}: ` +
          `${f.lengthM.toFixed(0)} m, ${f.wrongM.toFixed(0)} m against the inferred direction`,
      );
    }
    add({
      file: 'freiburg-hauptbahnhof',
      title: 'Freiburg Hauptbahnhof: routes 1 and 2 head-on on one track',
      note: 'A track for each direction is there: rt:12460, the other edge of the same platform.',
      w,
      centre: at.at,
      heading: at.heading,
      half: [430, 48],
      scale: 1.4,
      stretch: 4,
      paths: [
        serve(w, 0, '#c9a400', 'route 0'),
        serve(w, 3, '#8a8a8a', 'routes 3 and 4'),
        serve(w, 4, '#8a8a8a', ''),
        { ...serve(w, 2, INK.b, 'route 2 (and 1, opposite)'), width: 4 },
        { steps: alone, colour: INK.free, label: 'route 1 moved to rt:12460', width: 3 },
        {
          steps: [...free(true).path, ...free(false).path],
          colour: INK.far,
          label: 'from rt:13145 to the map edges',
          dash: '5 4',
        },
      ],
      marks: ['rt:12705', 'rt:12460', 'rt:13145'].map((t, i) => ({
        at: mid(w, t).at,
        text: t,
        below: i === 1,
      })),
    });
    const all = w.routes.flatMap((r) => (r.kind === 'tram' ? r.sections : []));
    const box = all.flatMap((s) => w.rail.tracks[s.track]!.line);
    const xs = box.map((q) => q.x),
      ys = box.map((q) => q.y);
    add({
      file: 'freiburg-trams',
      title: 'Freiburg: trams share trunks and part at switches',
      note: 'Switches in service, facing blue and trailing orange; the routes over them.',
      w,
      centre: {
        x: (Math.min(...xs) + Math.max(...xs)) / 2,
        y: (Math.min(...ys) + Math.max(...ys)) / 2,
      },
      heading: 0,
      half: [
        (Math.max(...xs) - Math.min(...xs)) / 2 + 40,
        (Math.max(...ys) - Math.min(...ys)) / 2 + 30,
      ],
      scale: 0.65,
      paths: [{ steps: all, colour: '#5d87ad', label: '' }],
      marks: fr.junctions.map((j) => ({
        at: w.rail.nodes[j.node]!.pos,
        colour: j.facing ? INK.a : INK.b,
        text: `${w.rail.nodes[j.node]!.id}: ${[...j.by.values()].map((s) => [...s].join(' ')).join(' | ')}`,
        below: !j.facing,
      })),
    });
  }
  const lhr = of('heathrow');
  if (lhr) {
    const { w } = lhr;
    const lines = w.rail.tracks.flatMap((t) => t.line);
    const xs = lines.map((q) => q.x),
      ys = lines.map((q) => q.y);
    const ends = trackEnds(w);
    const link = w.rail.tracks
      .filter((t) => t.kind === 'rail')
      .map((t) => ({ track: t.idx, forward: true }));
    const t5 = w.rail.tracks
      .filter((t) => t.name?.includes('Terminal 5'))
      .map((t) => ({ track: t.idx, forward: true }));
    add({
      file: 'heathrow',
      title: 'Heathrow: the branches and terminals in the data are not in service',
      note: 'Only the Piccadilly loop by Terminal 4 has trains, one way.',
      w,
      centre: {
        x: (Math.min(...xs) + Math.max(...xs)) / 2,
        y: (Math.min(...ys) + Math.max(...ys)) / 2,
      },
      heading: 0,
      half: [
        (Math.max(...xs) - Math.min(...xs)) / 2 + 900,
        (Math.max(...ys) - Math.min(...ys)) / 2 + 150,
      ],
      scale: 0.13,
      paths: [
        { steps: link, colour: INK.b, label: 'Heathrow Link Line, no trains', dash: '6 3' },
        {
          steps: t5,
          colour: INK.far,
          label: 'Piccadilly, Terminal 5 branch, no trains',
          dash: '6 3',
        },
        serve(w, 0, INK.a, 'in service'),
      ],
      marks: [
        ...ends
          .filter((n) => ['rn:29777', 'rn:29800', 'rn:29737'].includes(n.id))
          .map((n) => ({
            at: n.pos,
            text:
              n.id === 'rn:29777'
                ? 'Terminal 4, 2 tracks'
                : n.id === 'rn:29800'
                  ? 'Terminal 5, 2 tracks'
                  : 'Piccadilly, 2 tracks',
            below: n.id === 'rn:29737',
          })),
      ],
    });
  }
  const muc = of('munich');
  if (muc) {
    const { w } = muc;
    const at = mid(w, 'rt:10143');
    const branch = path(muc, 'rn:9477');
    add({
      file: 'munich',
      title: 'Munich Donnersbergerbrücke: the one branch of an S-Bahn route',
      note: 'Route 1 could leave for rn:9477 after the platform; route 0 comes from that line.',
      w,
      centre: { x: at.at.x - 250, y: at.at.y + 180 },
      heading: 0,
      half: [800, 420],
      scale: 0.65,
      paths: [
        serve(w, 0, INK.a, 'route 0'),
        serve(w, 1, INK.b, 'route 1'),
        {
          steps: branch.path,
          colour: INK.free,
          label: 'branch from route 1 to rn:9477',
          dash: '6 3',
        },
      ],
      marks: [
        { at: w.rail.nodes[branch.at]!.pos, text: w.rail.nodes[branch.at]!.id },
        { at: w.rail.nodes[branch.node]!.pos, text: 'rn:9477' },
      ],
    });
  }
  const phl = of('philadelphia');
  if (phl) {
    const { w } = phl;
    const at = mid(w, 'rt:10400');
    const free = w.rail.tracks
      .filter((t) => t.name === 'Broad Street Line')
      .map((t) => ({ track: t.idx, forward: true }));
    add({
      file: 'philadelphia-broad-street',
      title: 'Philadelphia, Broad Street Line: a free track beside each in service',
      note: 'City Hall: each platform lies between two tracks of one direction, one of them free.',
      w,
      centre: at.at,
      heading: at.heading,
      half: [300, 22],
      scale: 1.8,
      stretch: 5,
      paths: [
        { steps: free, colour: INK.free, label: 'other tracks of the line, free', dash: '6 3' },
        serve(w, 0, INK.a, 'route 0'),
        serve(w, 1, INK.b, 'route 1'),
      ],
      marks: ['rp:10460', 'rp:10462', 'rp:10463'].map((q) => {
        const p = w.rail.platforms.find((x) => x.id === q)!;
        return { at: centre(shapePoints(p.shape)), text: `${p.name} ${q}` };
      }),
    });
  }
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const [name, svg] of files) {
    const [, width, height] = /width="(\d+)" height="(\d+)"/.exec(svg)!;
    writeFileSync(`${out}/${name}.svg`, svg);
    await page.setViewportSize({ width: Number(width), height: Number(height) });
    await page.setContent(`<body style="margin:0">${svg}</body>`);
    await page.screenshot({ path: `${out}/${name}.png` });
  }
  await browser.close();
}
