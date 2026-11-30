import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { parseArgs } from 'node:util';
import {
  cumulativeLengths,
  nearestOnPolyline,
  pointAtDistance,
  preparePolygon,
} from '../src/geo/polyline';
import { lonLatToLocal } from '../src/geo/projection';
import type { Vec2 } from '../src/geo/vec2';
import { parseOsm, type OsmTags } from '../src/importers/osm/parse';
import { resample, vertexNormals } from '../src/importers/osm/relax';
import { placementOffset } from '../src/importers/osm/roads';
import { compile, type CompiledCity, type CRoad } from '../src/network';
import { groupSurface, nodeSurface } from '../src/render/layers/nodes';
import type { City, Road } from '../src/schema';
import { openBundled, realPlaceBuilds } from './bundled-cities';

// TASK-439: pairs of same-level ways whose drawn surfaces lie on each other while they run
// parallel (within 30 degrees), measured along the roads at three stages: the OSM lines with the
// importer's lane widths (`osmM`), the imported centrelines (`importedM`) and the compiled
// surfaces (`drawnM`; `openM` outside the junction surfaces). A two-way street is one unit. Usage:
//   node --experimental-strip-types --import ./bench/register.ts bench/parallel-ways.ts
//     [--city <id,id>] [--min 20] [--json <file>] [--import]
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
const STEP_M = 1;
const ACROSS_M = 0.1;
/** Narrower overlaps are two kerbs touching. */
const MIN_WIDTH_M = 0.3;
const PARALLEL = Math.cos(Math.PI / 6);

interface Section {
  p: Vec2;
  left: Vec2;
  right: Vec2;
  dir: Vec2;
}
interface Strip {
  road: Road;
  c: CRoad;
  sections: Section[];
  line: Vec2[];
  inside: (p: Vec2) => boolean;
  box: [number, number, number, number];
}
type Stage = 'osm' | 'imported' | 'drawn';

const half = (road: Road) => road.lanes.reduce((w, l) => w + l.widthM, 0) / 2;
const closed = (ring: Vec2[]) => [...ring, ring[0]!];
const round = (v: number, digits: number) => Math.round(v * 10 ** digits) / 10 ** digits;

function strip(road: Road, c: CRoad, sections: Section[]): Strip {
  const ring = closed([...sections.map((s) => s.left), ...sections.map((s) => s.right).reverse()]);
  const xs = ring.map((p) => p.x),
    ys = ring.map((p) => p.y);
  return {
    road,
    c,
    sections,
    line: sections.map((s) => s.p),
    inside: preparePolygon(ring, 0),
    box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
  };
}

function fromLine(road: Road, c: CRoad, line: Vec2[], offset: number): Strip {
  const points = resample(line, STEP_M);
  const normals = vertexNormals(points);
  const h = half(road);
  return strip(
    road,
    c,
    points.map((p, i) => {
      const n = normals[i]!;
      const at = (d: number) => ({ x: p.x + n.x * d, y: p.y + n.y * d });
      return {
        p: at(offset),
        left: at(offset - h),
        right: at(offset + h),
        dir: { x: n.y, y: -n.x },
      };
    }),
  );
}

function fromSurface(road: Road, c: CRoad): Strip {
  const n = c.surface.length / 2;
  const leftLine = c.surface.slice(0, n),
    rightLine = c.surface.slice(n).reverse();
  const mid = leftLine.map((l, i) => ({
    x: (l.x + rightLine[i]!.x) / 2,
    y: (l.y + rightLine[i]!.y) / 2,
  }));
  const lengths = cumulativeLengths(mid);
  const total = lengths.at(-1)!;
  const sections: Section[] = [];
  let k = 1;
  const steps = Math.max(1, Math.ceil(total / STEP_M));
  for (let j = 0; j <= steps; j++) {
    const s = (total * j) / steps;
    while (k < mid.length - 1 && lengths[k]! < s) k++;
    const span = lengths[k]! - lengths[k - 1]! || 1;
    const t = Math.max(0, Math.min(1, (s - lengths[k - 1]!) / span));
    const mix = (line: Vec2[]) => ({
      x: line[k - 1]!.x + (line[k]!.x - line[k - 1]!.x) * t,
      y: line[k - 1]!.y + (line[k]!.y - line[k - 1]!.y) * t,
    });
    sections.push({
      p: mix(mid),
      left: mix(leftLine),
      right: mix(rightLine),
      dir: {
        x: (mid[k]!.x - mid[k - 1]!.x) / span,
        y: (mid[k]!.y - mid[k - 1]!.y) / span,
      },
    });
  }
  return strip(road, c, sections);
}

/** Where `a` lies in `bs` while parallel: length, length outside junction surfaces, widest. */
function along(a: Strip, bs: Strip[], masked: (p: Vec2) => boolean) {
  let open = 0,
    width = 0;
  const hits: Vec2[] = [];
  for (const s of a.sections) {
    const w = Math.hypot(s.right.x - s.left.x, s.right.y - s.left.y);
    const steps = Math.max(1, Math.round(w / ACROSS_M));
    let count = 0,
      openCount = 0;
    for (let i = 0; i < steps; i++) {
      const t = (i + 0.5) / steps;
      const p = {
        x: s.left.x + (s.right.x - s.left.x) * t,
        y: s.left.y + (s.right.y - s.left.y) * t,
      };
      const hit = bs.some(
        (b) =>
          p.x >= b.box[0] && p.y >= b.box[1] && p.x <= b.box[2] && p.y <= b.box[3] && b.inside(p),
      );
      if (!hit) continue;
      count++;
      if (!masked(p)) openCount++;
    }
    const overlap = (count / steps) * w;
    if (overlap < MIN_WIDTH_M) continue;
    const parallel = bs.some((b) => {
      const q = nearestOnPolyline(b.line, s.p);
      return Math.abs(q.direction.x * s.dir.x + q.direction.y * s.dir.y) > PARALLEL;
    });
    if (!parallel) continue;
    if ((openCount / steps) * w >= MIN_WIDTH_M) open += STEP_M;
    width = Math.max(width, overlap);
    hits.push(s.p);
  }
  return { length: hits.length * STEP_M, open, width, hits };
}

const boxesMeet = (a: Strip, b: Strip) =>
  a.box[0] <= b.box[2] && b.box[0] <= a.box[2] && a.box[1] <= b.box[3] && b.box[1] <= a.box[3];

export interface ParallelPair {
  city: string;
  roads: string;
  ways: [number[], number[]];
  grade: number;
  /** The node the two share with the smallest angle between their ends, and that angle. */
  node: string | null;
  forkDeg: number | null;
  sameWay: boolean;
  sameCorridor: boolean;
  osmM: number;
  importedM: number;
  drawnM: number;
  openM: number;
  osmW: number;
  importedW: number;
  drawnW: number;
  /** Furthest the imported blocks lie off the OSM ones, and the drawn off the imported, m. */
  importerMoveM: number;
  compilerMoveM: number;
  at: [number, number];
  inferred: [string[], string[]];
  lanes: [number[], number[]];
  classes: [string, string];
  names: [string | null, string | null];
  lot: boolean;
  tags: [OsmTags[], OsmTags[]];
}

export function parallelPairs(city: City, id: string, min: number): ParallelPair[] {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const net: CompiledCity = result.compiled;
  const data = parseOsm(readFileSync(`fixtures/osm/${EXTRACT[id]}.osm`, 'utf8'));
  if (typeof data === 'string') throw new Error(data);
  const pos = new Map(data.node.map((n) => [n.id, lonLatToLocal(city.geo!, n)]));
  const ways = new Map(data.way.map((w) => [w.id, w]));
  const osmIds = (road: Road) => road.provenance.osmIds ?? [];
  /** The road's part of its OSM ways: the nearest points to the imported line. */
  const osmLine = (road: Road): Vec2[] => {
    const lines = osmIds(road).flatMap((w) => {
      const line = ways.get(w)?.nd.flatMap((n) => pos.get(n) ?? []) ?? [];
      return line.length > 1 ? [line] : [];
    });
    const points = resample(road.centerline, STEP_M).map((p) => {
      let best = { away: Infinity, point: p };
      for (const line of lines) {
        const q = nearestOnPolyline(line, p);
        if (q.away < best.away) best = q;
      }
      return best.away < 8 ? best.point : p;
    });
    const line = points.filter(
      (p, i) => i === 0 || Math.hypot(p.x - points[i - 1]!.x, p.y - points[i - 1]!.y) > 0.2,
    );
    return line.length > 1 ? line : road.centerline;
  };
  const osmOffset = (road: Road) => {
    if (road.streetGroupId !== null) return road.lateralOffsetM;
    const placements = new Set(osmIds(road).map((w) => ways.get(w)?.tag.placement));
    const widths = road.lanes.map((l) => l.widthM);
    return placements.size === 1 ? (placementOffset([...placements][0], widths) ?? 0) : 0;
  };
  const stages: Record<Stage, Map<number, Strip>> = {
    osm: new Map(),
    imported: new Map(),
    drawn: new Map(),
  };
  for (const c of net.roads) {
    const road = city.roads[c.id]!;
    stages.osm.set(c.idx, fromLine(road, c, osmLine(road), osmOffset(road)));
    stages.imported.set(c.idx, fromLine(road, c, road.centerline, road.lateralOffsetM));
    if (c.surface.length >= 4) stages.drawn.set(c.idx, fromSurface(road, c));
  }
  const masks = new Map<number, ((p: Vec2) => boolean)[]>();
  const addMask = (grade: number, rings: Vec2[][]) => {
    for (const ring of rings) {
      if (ring.length < 3) continue;
      const xs = ring.map((p) => p.x),
        ys = ring.map((p) => p.y);
      const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
      const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
      const inside = preparePolygon(closed(ring), 0);
      const list = masks.get(grade) ?? [];
      list.push((p) => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1 && inside(p));
      masks.set(grade, list);
    }
  };
  for (const node of net.nodes)
    if (node.outline.length >= 3) addMask(node.grade, [nodeSurface(net, node)]);
  for (const group of net.groups ?? [])
    addMask(net.nodes[group.nodes[0]!]!.grade, groupSurface(net, group.idx));

  const unitOf = (c: CRoad) => c.streetGroupId ?? c.id;
  const units = new Map<string, number[]>();
  for (const c of net.roads) units.set(unitOf(c), [...(units.get(unitOf(c)) ?? []), c.idx]);
  const sorted = [...stages.drawn.values()].sort((a, b) => a.box[0] - b.box[0]);
  const found = new Map<string, [string, string]>();
  for (let i = 0; i < sorted.length; i++)
    for (let j = i + 1; j < sorted.length && sorted[j]!.box[0] <= sorted[i]!.box[2]; j++) {
      const a = sorted[i]!,
        b = sorted[j]!;
      if (a.c.grade !== b.c.grade || unitOf(a.c) === unitOf(b.c) || !boxesMeet(a, b)) continue;
      const key = [unitOf(a.c), unitOf(b.c)].sort() as [string, string];
      found.set(key.join('|'), key);
    }
  const outward = (road: Road, node: string) => {
    const line = road.from === node ? road.centerline : [...road.centerline].reverse();
    const lengths = cumulativeLengths(line);
    const p = pointAtDistance(line, lengths, Math.min(15, lengths.at(-1)!));
    return Math.atan2(p.y - line[0]!.y, p.x - line[0]!.x);
  };
  const out: ParallelPair[] = [];
  for (const [ua, ub] of found.values()) {
    const ia = units.get(ua)!,
      ib = units.get(ub)!;
    const grade = net.roads[ia[0]!]!.grade;
    const mask = (p: Vec2) => (masks.get(grade) ?? []).some((m) => m(p));
    const measure = (stage: Stage) => {
      const A = ia.flatMap((x) => stages[stage].get(x) ?? []),
        B = ib.flatMap((x) => stages[stage].get(x) ?? []);
      const runs = [...A.map((a) => along(a, B, mask)), ...B.map((b) => along(b, A, mask))];
      return runs.reduce((x, y) => (y.length > x.length ? y : x));
    };
    const d = measure('drawn');
    if (d.length < min) continue;
    const o = measure('osm'),
      im = measure('imported');
    const ra = city.roads[net.roads[ia[0]!]!.id]!,
      rb = city.roads[net.roads[ib[0]!]!.id]!;
    let node: string | null = null,
      forkDeg: number | null = null;
    for (const n of [ra.from, ra.to])
      if (n === rb.from || n === rb.to) {
        const t = Math.abs(outward(ra, n) - outward(rb, n));
        const deg = (Math.min(t, 2 * Math.PI - t) * 180) / Math.PI;
        if (forkDeg === null || deg < forkDeg) [node, forkDeg] = [n, Math.round(deg)];
      }
    const middle = d.hits[d.hits.length >> 1]!;
    const moved = (from: Stage, to: Stage) =>
      [...ia, ...ib].reduce((max, x) => {
        const f = stages[from].get(x),
          t = stages[to].get(x);
        if (!f || !t) return max;
        for (const { p } of t.sections)
          if (Math.hypot(p.x - middle.x, p.y - middle.y) < d.length / 2 + 5)
            max = Math.max(max, nearestOnPolyline(f.line, p).away);
        return max;
      }, 0);
    const widths = (list: number[]) =>
      list.flatMap((x) => city.roads[net.roads[x]!.id]!.lanes.map((l) => l.widthM));
    const tags = (road: Road) => osmIds(road).map((w) => ways.get(w)?.tag ?? {});
    const corridor = net.roads[ia[0]!]!.corridorId;
    out.push({
      city: id,
      roads: [ia, ib].map((l) => l.map((x) => net.roads[x]!.id).join('+')).join('/'),
      ways: [osmIds(ra), osmIds(rb)],
      grade,
      node,
      forkDeg,
      sameWay: osmIds(ra).some((w) => osmIds(rb).includes(w)),
      sameCorridor: corridor !== null && corridor === net.roads[ib[0]!]!.corridorId,
      osmM: o.length,
      importedM: im.length,
      drawnM: d.length,
      openM: d.open,
      osmW: round(o.width, 2),
      importedW: round(im.width, 2),
      drawnW: round(d.width, 2),
      importerMoveM: round(moved('osm', 'imported'), 2),
      compilerMoveM: round(moved('imported', 'drawn'), 2),
      at: [round(middle.x, 1), round(middle.y, 1)],
      inferred: [ra.provenance.inferred ?? [], rb.provenance.inferred ?? []],
      lanes: [widths(ia), widths(ib)],
      classes: [ra.roadClass, rb.roadClass],
      names: [ra.name, rb.name],
      lot: [ra, rb].some((r) => (r.provenance.inferred ?? []).some((i) => i.startsWith('lot'))),
      tags: [tags(ra), tags(rb)],
    });
  }
  return out.sort((a, b) => b.drawnM - a.drawnM);
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/parallel-ways.ts')) {
  const { values } = parseArgs({
    options: {
      city: { type: 'string' },
      min: { type: 'string' },
      json: { type: 'string' },
      import: { type: 'boolean' },
    },
  });
  const all: ParallelPair[] = [];
  for (const id of values.city?.split(',') ?? Object.keys(realPlaceBuilds)) {
    const { city } = values.import ? await builtProject(id) : await openBundled(id);
    const pairs = parallelPairs(city, id, Number(values.min ?? 20));
    all.push(...pairs);
    console.info(`${id}: ${pairs.length}`);
    for (const p of pairs)
      console.info(
        `  ${p.roads} w${p.ways.map((w) => w.join(',')).join('/')} g${p.grade} node ${p.node ?? '-'} ${p.forkDeg ?? ''} osm ${p.osmM}x${p.osmW} imp ${p.importedM}x${p.importedW} drawn ${p.drawnM}x${p.drawnW} open ${p.openM} moveI ${p.importerMoveM} moveC ${p.compilerMoveM} ${p.classes.join('/')} ${p.lanes.map((l) => l.join('+')).join('/')}${p.sameWay ? ' SAMEWAY' : ''}${p.sameCorridor ? ' CORR' : ''}${p.lot ? ' LOT' : ''}`,
      );
  }
  if (values.json) writeFileSync(values.json, JSON.stringify(all, null, 1));
}

async function builtProject(id: string) {
  const { openProject } = await import('../src/project/open');
  const result = await openProject(await realPlaceBuilds[id]!());
  if (!result.ok) throw new Error(`${result.file}: ${result.error}`);
  return result.project;
}
