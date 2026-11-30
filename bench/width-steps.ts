import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { cumulativeLengths, pointAtDistance, preparePolygon } from '../src/geo/polyline';
import type { Vec2 } from '../src/geo/vec2';
import { parseOsm, type OsmTags } from '../src/importers/osm/parse';
import {
  defaultLaneWidth,
  metres,
  noStreetParking,
  roadSpecs,
  taggedLaneBounds,
} from '../src/importers/osm/roads';
import { compile, type CRoad } from '../src/network';
import { roadWidth } from '../src/network/lanes';
import { nodeSurface } from '../src/render/layers/nodes';
import { paintedCity } from '../src/render/road-paint';
import type { City, Road } from '../src/schema';
import { openProject } from '../src/project/open';
import { openBundled, realPlaceBuilds } from './bundled-cities';

// TASK-440: plain nodes (two arms toward two nodes, turning less than 45 degrees) where the drawn
// carriageway's edge steps. The edges are read on rays square to the imported line through the
// node, every 0.1 m over 15 m each way, on the painted road surfaces and the node's own. `jumpM`
// is the largest change of one edge over 0.3 m (no taper), `stepM` over 1 m (a taper of 1 in 2
// reads 0.5), both within 3 m of the node or its cuts; `changeM` the difference of that edge between the outer thirds of the two reaches. Usage:
//   node --experimental-strip-types --import ./bench/register.ts bench/width-steps.ts
//     [--city <id,id>] [--min 0.5] [--json <file>] [--import]
// --import builds the cities from their extracts instead of opening the committed archives.

const EXTRACT: Record<string, string> = {
  freiburg: 'freiburg-altstadt',
  munich: 'munich-donnersberger',
  sindelfingen: 'sindelfingen-a81',
  philadelphia: 'philadelphia-center-city',
  luebeck: 'luebeck-altstadt',
  york: 'york-walls-v11',
  'london-city-airport': 'london-city-airport',
  heathrow: 'heathrow',
  'zurich-airport': 'zurich-airport',
  'boston-logan': 'boston-logan',
};
const REACH_M = 15;
const STEP_M = 0.1;
const round = (v: number, digits = 2) => Math.round(v * 10 ** digits) / 10 ** digits;

export interface WidthStep {
  city: string;
  node: string;
  roads: [string[], string[]];
  /** Left and right across the node, from the first arm to the second. */
  jumpM: [number, number];
  stepM: [number, number];
  changeM: [number, number];
  /** The largest lane centre jump between lanes that continue each other there. */
  laneStepM: number;
  /** The arms' lane widths in all, m. */
  widthM: [number, number];
  turnDeg: number;
  /** The node has setbacks: a junction fan or strip lies between the two roads. */
  cut: boolean;
  cause: string;
  classes: [string, string];
  names: [string | null, string | null];
  lanes: [string, string];
  widthRead: [string, string];
  ways: [number[], number[]];
  tags: [Record<string, string>, Record<string, string>];
  sidewalks: boolean;
  /** The node is a junction group's member. */
  group: boolean;
  lot: boolean;
  lengthM: [number, number];
  pos: [number, number];
}

/** What became of a road's width tags. */
function widthRead(road: Road, tag: OsmTags | undefined): string {
  const lane = defaultLaneWidth(road.roadClass);
  const tagged = road.lanes.some((l) => l.widthM !== lane);
  const raw = tag && Object.keys(tag).find((k) => /^width(:lanes.*|:carriageway)?$/.test(k));
  if (!tag || !raw) return tagged ? 'other' : 'untagged';
  if (tagged) return 'used';
  const specs = roadSpecs({ id: 0, nd: [], tag }, road.roadClass, []);
  if (specs.some((s) => s.lanes.some((l) => l.widthM !== lane))) return 'kept default';
  if (tag['source:width'] === 'estimated') return 'refused: estimated';
  const lanes = specs.reduce((n, s) => n + s.lanes.length, 0);
  const all = metres(tag.width ?? tag['width:carriageway']);
  if (all === undefined) return 'refused: not read';
  const { min, max } = taggedLaneBounds(road.roadClass);
  const each = all / lanes;
  if (each < min) return `refused: ${round(each)} under ${min}`;
  if (each > max) return `refused: ${round(each)} over ${max}`;
  if (!noStreetParking(tag)) return `refused: ${round(each)}, parking not mapped away`;
  return each === lane ? 'used' : 'refused: other';
}

export function widthSteps(city: City, id: string, min: number) {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const net = result.compiled;
  const painted = paintedCity(net);
  const data = parseOsm(readFileSync(`fixtures/osm/${EXTRACT[id]}.osm`, 'utf8'));
  if (typeof data === 'string') throw new Error(data);
  const ways = new Map(data.way.map((w) => [w.id, w.tag]));
  const incident = net.nodes.map(() => [] as CRoad[]);
  for (const road of painted.roads) {
    incident[road.from]!.push(road);
    if (road.to !== road.from) incident[road.to]!.push(road);
  }
  const source = (r: CRoad) => city.roads[r.id]!;
  const tagsOf = (r: CRoad) => ways.get((source(r).provenance.osmIds ?? [])[0] ?? NaN);
  const steps: WidthStep[] = [];
  let plain = 0;
  for (const node of net.nodes) {
    const far = (r: CRoad) => (r.from === node.idx ? r.to : r.from);
    const arms = new Map<string, CRoad[]>();
    for (const r of incident[node.idx]!) {
      const key = r.streetGroupId === null ? r.id : `${r.streetGroupId}:${far(r)}`;
      arms.set(key, [...(arms.get(key) ?? []), r]);
    }
    if (arms.size !== 2) continue;
    const [a, b] = [...arms.values()] as [CRoad[], CRoad[]];
    if (far(a[0]!) === far(b[0]!) || far(a[0]!) === node.idx) continue;
    const movements = node.movements.map((i) => net.movements[i]!);
    if (!movements.length) continue;
    const outward = (r: CRoad) => {
      const line = source(r).centerline;
      return r.from === node.idx ? line : [...line].reverse();
    };
    const [la, lb] = [outward(a[0]!), outward(b[0]!)];
    const at = (line: Vec2[], lengths: Float64Array, s: number) => {
      const total = lengths.at(-1)!;
      if (s <= total) return pointAtDistance(line, lengths, s);
      const p = line.at(-2)!,
        q = line.at(-1)!,
        d = Math.hypot(q.x - p.x, q.y - p.y) || 1;
      return { x: q.x + ((q.x - p.x) / d) * (s - total), y: q.y + ((q.y - p.y) / d) * (s - total) };
    };
    const [ca, cb] = [cumulativeLengths(la), cumulativeLengths(lb)];
    const point = (s: number) => (s < 0 ? at(la, ca, -s) : at(lb, cb, s));
    const [p, q] = [point(-10), point(10)];
    const turn =
      Math.atan2(q.y - node.pos.y, q.x - node.pos.x) -
      Math.atan2(node.pos.y - p.y, node.pos.x - p.x);
    const turnDeg = (Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) * 180) / Math.PI;
    if (turnDeg > 45) continue;
    plain++;
    const rings = [...a, ...b].map((r) => r.surface).filter((r) => r.length > 2);
    const own = nodeSurface(net, node);
    if (own.length > 2) rings.push(own);
    const inside = rings.map((r) => preparePolygon([...r, r[0]!], 0.02));
    const covered = (x: Vec2) => inside.some((f) => f(x));
    /** The arm's block centre, right of the axis running from the first arm to the second. */
    const middle = (arm: CRoad[]) => {
      let low = Infinity,
        high = -Infinity;
      for (const r of arm) {
        const along = arm === a ? r.to === node.idx : r.from === node.idx;
        const c = (along ? 1 : -1) * source(r).lateralOffsetM;
        low = Math.min(low, c - roadWidth(source(r)) / 2);
        high = Math.max(high, c + roadWidth(source(r)) / 2);
      }
      return (low + high) / 2;
    };
    const [ma, mb] = [middle(a), middle(b)];
    // Short of the far node's cut, where the two directions may end at different stations.
    const reach = (arm: CRoad[], lengths: Float64Array) =>
      Math.min(
        REACH_M,
        ...arm.map((r) => {
          const n = r.surface.length / 2;
          const [l, rr] =
            r.from === node.idx
              ? [r.surface[n - 1]!, r.surface[n]!]
              : [r.surface[0]!, r.surface.at(-1)!];
          const end = net.nodes[far(r)]!.pos;
          const cut = Math.max(
            Math.hypot(l.x - end.x, l.y - end.y),
            Math.hypot(rr.x - end.x, rr.y - end.y),
          );
          const wide = Math.hypot(l.x - rr.x, l.y - rr.y);
          return lengths.at(-1)! - Math.sqrt(Math.max(0, cut * cut - wide * wide * 0.25)) - 0.5;
        }),
      );
    const reachA = reach(a, ca),
      reachB = reach(b, cb);
    const zone = Math.max(0, ...node.setbacks) + 3;
    const h = Math.max(0.2, Math.min(1.5, reachA, reachB));
    const profile: { s: number; left: number; right: number }[] = [];
    for (let s = -reachA; s <= reachB; s += STEP_M) {
      const x = point(s),
        u = point(s - h),
        v = point(s + h);
      const d = Math.hypot(v.x - u.x, v.y - u.y) || 1;
      const ray = (t: number) => ({
        x: x.x - ((v.y - u.y) / d) * t,
        y: x.y + ((v.x - u.x) / d) * t,
      });
      const start = [s < 0 ? ma : mb, s < 0 ? mb : ma, 0].find((c) => covered(ray(c)));
      if (start === undefined) continue;
      // Slivers up to 0.6 m between the two directions' mitres are not the edge.
      const edge = (sign: number) => {
        let t = 0;
        for (let u = 0.05; u < Math.min(30, t + 0.65); u += 0.05)
          if (covered(ray(start + sign * u))) t = u;
        return start + sign * t;
      };
      profile.push({ s, left: edge(-1), right: edge(1) });
    }
    const measure = (key: 'left' | 'right') => {
      const over = (m: number) => {
        let most = 0;
        const w = Math.round(m / STEP_M);
        for (let i = 0; i + w < profile.length; i++)
          if (
            profile[i + w]!.s - profile[i]!.s < m + 0.05 &&
            profile[i]!.s > -zone &&
            profile[i + w]!.s < zone
          )
            most = Math.max(most, Math.abs(profile[i + w]![key] - profile[i]![key]));
        return most;
      };
      const step = over(1),
        jump = over(0.3);
      const mean = (list: typeof profile) =>
        list.reduce((sum, v) => sum + v[key], 0) / Math.max(1, list.length);
      const change =
        mean(profile.filter((v) => v.s >= reachB * 0.67)) -
        mean(profile.filter((v) => v.s <= -reachA * 0.67));
      return { step, jump, change };
    };
    const [left, right] = [measure('left'), measure('right')];
    if (Math.max(left.step, right.step) < min - 0.05) continue;
    const laneStep = Math.max(
      ...movements.map((m) => {
        const x = net.lanes[m.fromLane]!.polyline.at(-1)!,
          y = net.lanes[m.toLane]!.polyline[0]!;
        return Math.hypot(x.x - y.x, x.y - y.y);
      }),
    );
    const into = (arm: CRoad[]) => arm.filter((r) => r.to === node.idx).map(source)[0],
      out = (arm: CRoad[]) => arm.filter((r) => r.from === node.idx).map(source)[0];
    const pairs = [
      [into(a), out(b)],
      [into(b), out(a)],
    ].filter(([x, y]) => x || y);
    const reads = [a, b].map((arm) => widthRead(source(arm[0]!), tagsOf(arm[0]!))) as [
      string,
      string,
    ];
    const used = reads.filter((r) => r.startsWith('used')).length;
    const cause = pairs.some(([x, y]) => !x || !y)
      ? 'one-way to two-way'
      : pairs.some(([x, y]) => x!.lanes.length !== y!.lanes.length)
        ? 'lane count'
        : pairs.every(([x, y]) => x!.lanes.every((l, i) => l.widthM === y!.lanes[i]!.widthM))
          ? 'same widths'
          : used === 2
            ? 'both tagged'
            : used === 1
              ? 'one tagged'
              : 'class default';
    const pick = (arm: CRoad[]) =>
      Object.fromEntries(
        Object.entries(tagsOf(arm[0]!) ?? {}).filter(([k]) =>
          /^(highway|service|width|lanes|placement|oneway|parking|sidewalk|source:width|junction|maxwidth)/.test(
            k,
          ),
        ),
      );
    const describe = (arm: CRoad[]) =>
      arm
        .map(
          (r) =>
            `${r.to === node.idx ? 'in' : 'out'} ${source(r)
              .lanes.map((l) => round(l.widthM))
              .join('+')}`,
        )
        .join(', ');
    const wayIds = (arm: CRoad[]) => [
      ...new Set(arm.flatMap((r) => source(r).provenance.osmIds ?? [])),
    ];
    steps.push({
      city: id,
      node: node.id,
      roads: [a.map((r) => r.id), b.map((r) => r.id)],
      jumpM: [round(left.jump), round(right.jump)],
      stepM: [round(left.step), round(right.step)],
      changeM: [round(left.change), round(right.change)],
      laneStepM: round(laneStep),
      widthM: [a, b].map((arm) => round(arm.reduce((w, r) => w + roadWidth(source(r)), 0))) as [
        number,
        number,
      ],
      turnDeg: Math.round(turnDeg),
      cut: node.setbacks.some((s) => s > 0),
      cause,
      classes: [a[0]!.roadClass, b[0]!.roadClass],
      names: [source(a[0]!).name, source(b[0]!).name],
      lanes: [describe(a), describe(b)],
      widthRead: reads,
      ways: [wayIds(a), wayIds(b)],
      tags: [pick(a), pick(b)],
      sidewalks: [a, b].every((arm) => arm.some((r) => source(r).sidewalk)),
      group: node.group !== undefined,
      lot: [...a, ...b].some((r) =>
        (source(r).provenance.inferred ?? []).some((i) => i.startsWith('lot')),
      ),
      lengthM: [round(a[0]!.lengthM, 1), round(b[0]!.lengthM, 1)],
      pos: [round(node.pos.x, 1), round(node.pos.y, 1)],
    });
  }
  steps.sort((x, y) => Math.max(...y.stepM) - Math.max(...x.stepM));
  return { plain, steps };
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/width-steps.ts')) {
  const { values } = parseArgs({
    options: {
      city: { type: 'string' },
      min: { type: 'string' },
      json: { type: 'string' },
      import: { type: 'boolean' },
    },
  });
  const all: WidthStep[] = [];
  for (const id of values.city?.split(',') ?? Object.keys(realPlaceBuilds)) {
    const { city } = values.import ? await built(id) : await openBundled(id);
    const { plain, steps } = widthSteps(city, id, Number(values.min ?? 0.5));
    all.push(...steps);
    console.info(`${id}: ${plain} plain nodes, ${steps.length} steps`);
    for (const s of steps)
      console.info(
        `  ${s.node} ${s.roads.map((r) => r.join('+')).join('/')} jump ${s.jumpM.join('|')} step ${s.stepM.join('|')} change ${s.changeM.join('|')} lane ${s.laneStepM} turn ${s.turnDeg} ${s.cut ? 'cut' : 'joined'} ${s.cause} ${s.classes.join('/')} [${s.lanes.join(' / ')}] ${s.widthRead.join(' / ')}${s.lot ? ' LOT' : ''}${s.sidewalks ? ' SW' : ''}`,
      );
  }
  if (values.json) writeFileSync(values.json, JSON.stringify(all, null, 1));
}

async function built(id: string) {
  const result = await openProject(await realPlaceBuilds[id]!());
  if (!result.ok) throw new Error(`${result.file}: ${result.error}`);
  return result.project;
}
