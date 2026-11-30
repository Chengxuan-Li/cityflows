import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { parseArgs } from 'node:util';
import Flatbush from 'flatbush';
import { areaD, booleanOpD, ClipType, FillRule } from 'clipper2-ts';
import {
  cumulativeLengths,
  pointAtDistance,
  preparePolygon,
  segmentDistance,
} from '../src/geo/polyline';
import type { Vec2 } from '../src/geo/vec2';
import { compile, type CompiledCity, type CRoad } from '../src/network';
import { crossingEnabled } from '../src/network/crossings';
import {
  crossingStripes,
  keepClearBoxes,
  markingPolygons,
  nodeMarkingGeometry,
  roadMarkingGeometry,
  transitionMarkings,
  type MarkingShape,
} from '../src/render/marking-geometry';
import { paintedCity, paintedLaneEdges, transitionLanes } from '../src/render/road-paint';
import { sideBySideEdges } from '../src/render/side-by-side';
import { markingThemes } from '../src/render/style';
import { cityMarkingTheme } from '../src/schema/marking-theme';
import type { City } from '../src/schema';
import { openBundled, realPlaceBuilds } from './bundled-cities';

// TASK-436: the paint of the ten bundled cities in their own marking theme: drawn line length by
// role and place, and what of it lies on lanes of another road of the same grade. Usage:
//   node --experimental-strip-types --import ./bench/register.ts bench/paint-overlap.ts
//     [--city <id,id>] [--json <file>]
// Two roads' relation: `fork` (both leave or both enter one node, in different streets and
// corridors), `acute` (they share a node otherwise), `street` (one street or corridor), `apart`.

const STEP_M = 0.25;
/** Deeper than this inside a lane area: the inset of an edge line and a line's width aside. */
const DEEP_M = 0.2;
type Relation = 'fork' | 'chain' | 'acute' | 'street' | 'apart';

/** The node the road's arm starts (or ends) at, back through nodes with one road in and out. */
function armEnd(net: CompiledCity, road: CRoad, atEnd: boolean): number {
  for (let r = road, n = 0; ; n++) {
    const node = net.nodes[atEnd ? r.to : r.from]!;
    const moves = node.movements.map((i) => net.movements[i]!).filter((m) => m.turn !== 'uturn');
    const ins = new Set(moves.map((m) => net.lanes[m.fromLane]!.road));
    const outs = new Set(moves.map((m) => net.lanes[m.toLane]!.road));
    const plain = ins.size === 1 && outs.size === 1;
    if (!plain || n > 5) return node.idx;
    r = net.roads[[...(atEnd ? outs : ins)][0]!]!;
  }
}

function relation(net: CompiledCity, a: CRoad, b: CRoad): Relation {
  if (
    (a.streetGroupId !== null && a.streetGroupId === b.streetGroupId) ||
    (a.corridorId !== null && a.corridorId === b.corridorId)
  )
    return 'street';
  if (a.from === b.from || a.to === b.to) return 'fork';
  if (
    armEnd(net, a, false) === armEnd(net, b, false) ||
    armEnd(net, a, true) === armEnd(net, b, true)
  )
    return 'chain';
  if (a.from === b.to || a.to === b.from) return 'acute';
  return 'apart';
}

const deep = (ring: Vec2[]) => {
  const closed = [...ring, ring[0]!];
  const inside = preparePolygon(closed);
  return (p: Vec2) =>
    inside(p) && closed.every((q, i) => !i || segmentDistance(p, closed[i - 1]!, q) > DEEP_M);
};

function measure(net: CompiledCity, city: City) {
  const theme = markingThemes[cityMarkingTheme(city)];
  const painted = transitionLanes(paintedCity(net));
  const rings = painted.roads.map((road) => {
    const lanes = road.lanes.map((i) => painted.lanes[i]!);
    return [
      ...paintedLaneEdges(lanes[0]!, lanes).left,
      ...paintedLaneEdges(lanes.at(-1)!, lanes).right.reverse(),
    ];
  });
  const index = new Flatbush(rings.length);
  for (const ring of rings) {
    const xs = ring.map((p) => p.x),
      ys = ring.map((p) => p.y);
    index.add(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
  }
  index.finish();
  const insides: ((p: Vec2) => boolean)[] = [];
  const inside = (road: number) => (insides[road] ??= deep(rings[road]!));
  /** Roads of `road`'s grade whose lanes `p` lies on. */
  const under = (road: CRoad, p: Vec2) =>
    index
      .search(p.x, p.y, p.x, p.y)
      .filter((k) => k !== road.idx && net.roads[k]!.grade === road.grade && inside(k)(p));

  const lengths: Record<string, number> = {};
  const byRoad: Record<string, Record<string, number>> = {};
  const overlaps: Record<
    string,
    Record<Relation, { m: number; outsideOwnM: number; roads: string[] }>
  > = {};
  const add = (record: Record<string, number>, key: string, v: number) =>
    (record[key] = (record[key] ?? 0) + v);
  const lineLength = (s: MarkingShape) => cumulativeLengths(s.points).at(-1)!;
  const samples = (line: Vec2[]) => {
    const cumulative = cumulativeLengths(line),
      total = cumulative.at(-1)!;
    const n = Math.max(1, Math.round(total / STEP_M));
    return Array.from({ length: n }, (_, i) => ({
      p: pointAtDistance(line, cumulative, ((i + 0.5) * total) / n),
      m: total / n,
    }));
  };
  const marks: {
    kind: string;
    road: string;
    at: [number, number];
    others: string[];
    share: number;
  }[] = [];
  /** Adds the mark if at least a third of its area lies on lanes of a road of its grade other
   * than its street's or, at a junction, the crossed arm's own. */
  const mark = (kind: string, road: CRoad, polygons: Vec2[][]) => {
    const total = polygons.reduce((sum, p) => sum + Math.abs(areaD(p)), 0);
    const xs = polygons.flat().map((p) => p.x),
      ys = polygons.flat().map((p) => p.y);
    const near = index
      .search(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys))
      .filter(
        (k) =>
          k !== road.idx &&
          net.roads[k]!.grade === road.grade &&
          relation(net, road, net.roads[k]!) !== 'street',
      );
    const on = near.filter((k) => {
      const hit = booleanOpD(ClipType.Intersection, polygons, [rings[k]!], FillRule.NonZero, 3);
      return hit.reduce((sum, p) => sum + Math.abs(areaD(p)), 0) > total / 3;
    });
    if (!on.length) return;
    const hit = booleanOpD(
      ClipType.Intersection,
      polygons,
      on.map((k) => rings[k]!),
      FillRule.NonZero,
      3,
    );
    marks.push({
      kind,
      road: road.id,
      at: [xs[0]!, ys[0]!].map((v) => Math.round(v * 10) / 10) as [number, number],
      others: on.map((k) => `${net.roads[k]!.id} ${relation(net, road, net.roads[k]!)}`),
      share: Math.round((100 * hit.reduce((sum, p) => sum + Math.abs(areaD(p)), 0)) / total),
    });
  };
  const pairs: Record<string, number> = {};
  const bent: { lane: string; offM: number }[] = [];
  const boxesOff: { road: string; offM: number }[] = [];
  let boxes = 0;
  for (const road of net.roads) {
    const own = (byRoad[road.id] = {} as Record<string, number>);
    const { below, above } = roadMarkingGeometry(net, road, city, theme);
    const shapes = [...below, ...above, ...transitionMarkings(net, road, theme, city)];
    for (const shape of shapes) {
      if (shape.kind === 'polygon') {
        add(own, `${shape.role} polygons`, 1);
        add(own, `${shape.role} m2`, Math.abs(areaD(shape.points)));
        continue;
      }
      add(own, shape.role, lineLength(shape));
      if (shape.role !== 'edge' && shape.role !== 'centre' && shape.role !== 'lane') continue;
      for (const { p, m } of samples(shape.points)) {
        const others = under(road, p);
        if (!others.length) continue;
        const kinds = new Set(others.map((k) => relation(net, road, net.roads[k]!)));
        const kind = (['street', 'fork', 'chain', 'acute', 'apart'] as const).find((k) =>
          kinds.has(k),
        )!;
        const entry = ((overlaps[shape.role] ??= {} as never)[kind] ??= {
          m: 0,
          outsideOwnM: 0,
          roads: [],
        });
        entry.m += m;
        if (!preparePolygon([...rings[road.idx]!, rings[road.idx]![0]!])(p)) entry.outsideOwnM += m;
        if (!entry.roads.includes(road.id)) entry.roads.push(road.id);
        if (kind !== 'street')
          for (const k of others)
            add(pairs, `${shape.role} ${kind} ${road.id}/${net.roads[k]!.id}`, m);
      }
    }
    for (const [key, v] of Object.entries(own)) add(lengths, key, v);
    const of = (role: string) => shapes.filter((s) => s.role === role);
    for (const stop of of('stop').filter((s) => s.kind === 'line'))
      mark('stop line', road, markingPolygons(stop));
    const arrows = of('arrow').flatMap(markingPolygons);
    if (arrows.length) mark('arrows', road, arrows);
    for (const i of road.lanes) {
      const lane = painted.lanes[i]!;
      const zones = keepClearBoxes(painted, lane, theme, city);
      boxes += zones.length;
      for (const zone of zones) {
        const [p, q] = [zone.fromM, zone.toM].map((s) =>
          pointAtDistance(lane.polyline, lane.cumulative, s),
        ) as [Vec2, Vec2];
        const off = Math.max(
          ...samples(
            lane.polyline.filter(
              (_, k) => lane.cumulative[k]! > zone.fromM && lane.cumulative[k]! < zone.toM,
            ).length
              ? [
                  p,
                  ...lane.polyline.filter(
                    (_, k) => lane.cumulative[k]! > zone.fromM && lane.cumulative[k]! < zone.toM,
                  ),
                  q,
                ]
              : [p, q],
          ).map((s) => segmentDistance(s.p, p, q)),
        );
        if (off > 0.1) bent.push({ lane: lane.id, offM: Math.round(off * 100) / 100 });
      }
    }
    const boxed = road.lanes.some(
      (i) => keepClearBoxes(painted, painted.lanes[i]!, theme, city).length,
    );
    if (boxed) {
      const ring = [...rings[road.idx]!, rings[road.idx]![0]!];
      const within = preparePolygon(ring);
      const offM = Math.max(
        ...of('hatch').flatMap((s) =>
          samples([...s.points, s.points[0]!]).map(({ p }) =>
            within(p)
              ? 0
              : Math.min(...ring.slice(1).map((q, i) => segmentDistance(p, ring[i]!, q))),
          ),
        ),
      );
      if (offM > 0.1) boxesOff.push({ road: road.id, offM: Math.round(offM * 100) / 100 });
    }
    const clear = of('hatch').flatMap(markingPolygons);
    if (clear.length && boxed) mark('keep-clear', road, clear);
    for (const atEnd of [false, true]) {
      if (!crossingEnabled(net, road, atEnd, city)) continue;
      const stripes = crossingStripes(net, road, atEnd, city);
      if (stripes.length) mark('crossing', road, stripes);
    }
  }
  for (const node of net.nodes)
    for (const s of nodeMarkingGeometry(net, node, theme))
      add(
        lengths,
        `node ${s.role}${s.kind === 'line' ? '' : ' polygons'}`,
        s.kind === 'line' ? lineLength(s) : 1,
      );
  const bars = sideBySideEdges(net, city).map(({ roads: [a, b], line, besideM }) => {
    let onLanesM = 0,
      m = 0;
    for (const s of samples(line)) {
      m += s.m;
      if (inside(a)(s.p) || inside(b)(s.p)) onLanesM += s.m;
    }
    return {
      roads: `${net.roads[a]!.id} ${net.roads[b]!.id}`,
      relation: relation(net, net.roads[a]!, net.roads[b]!),
      m: Math.round(m * 10) / 10,
      onLanesM: Math.round(onLanesM * 10) / 10,
      besideM: Math.round(besideM * 10) / 10,
      at: line[Math.floor(line.length / 2)]!,
    };
  });
  add(
    lengths,
    'side-by-side bar',
    bars.reduce((sum, b) => sum + b.m, 0),
  );
  for (const k of Object.keys(lengths)) lengths[k] = Math.round(lengths[k]! * 10) / 10;
  return { theme: theme.id, lengths, overlaps, marks, bent, boxesOff, boxes, bars, byRoad, pairs };
}

const { values } = parseArgs({ options: { city: { type: 'string' }, json: { type: 'string' } } });
const out: Record<string, ReturnType<typeof measure>> = {};
for (const id of values.city?.split(',') ?? Object.keys(realPlaceBuilds)) {
  const { city } = await openBundled(id);
  const result = compile(city);
  if (!result.ok) throw new Error(`${id} does not compile`);
  const r = (out[id] = measure(result.compiled, city));
  console.log(`\n${id} (${r.theme}): ${JSON.stringify(r.lengths)}`);
  for (const [role, kinds] of Object.entries(r.overlaps))
    for (const [kind, e] of Object.entries(kinds))
      console.log(
        `  ${role} on other lanes, ${kind}: ${e.m.toFixed(0)} m (${e.outsideOwnM.toFixed(0)} m off its own lanes), ${e.roads.length} roads`,
      );
  const counts: Record<string, number> = {};
  for (const m of r.marks) counts[m.kind] = (counts[m.kind] ?? 0) + 1;
  console.log(`  marks on other lanes: ${JSON.stringify(counts)}`);
  console.log(
    `  keep-clear boxes ${r.boxes}, on a bend (0.1 m off a straight line): ${r.bent.length}, drawn over 0.1 m off their road's lanes: ${r.boxesOff.length} roads, at most ${Math.max(0, ...r.boxesOff.map((b) => b.offM))} m`,
  );
  const bars: Record<string, string> = {};
  for (const k of ['fork', 'chain', 'acute', 'apart', 'street']) {
    const list = r.bars.filter((b) => b.relation === k);
    if (list.length)
      bars[k] =
        `${list.length}, ${list.reduce((s, b) => s + b.m, 0).toFixed(0)} m, ${list.reduce((s, b) => s + b.onLanesM, 0).toFixed(0)} m on lanes`;
  }
  console.log(`  bars: ${JSON.stringify(bars)}`);
}
if (values.json) writeFileSync(values.json, JSON.stringify(out));
process.exitCode = 0;
