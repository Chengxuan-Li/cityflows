import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { areaD, booleanOpD, ClipType, FillRule } from 'clipper2-ts';
import {
  cumulativeLengths,
  headingAtDistance,
  nearestOnPolyline,
  pointAtDistance,
} from '../src/geo/polyline';
import type { Vec2 } from '../src/geo/vec2';
import { compile } from '../src/network';
import {
  crossingArms,
  crossingEnabled,
  crossingPlacement,
  crossingStyle,
} from '../src/network/crossings';
import type { CLane, CompiledCity, CRoad } from '../src/network/types';
import { approachMarkings } from '../src/render/marking-geometry';
import type { City } from '../src/schema';
import { bundledIds } from './geometry-audit';
import { openBundled } from './bundled-cities';

// TASK-437: acute and lobed junctions of the bundled cities, from the committed archives.
//   node --experimental-strip-types --import ./bench/register.ts bench/junction-shapes.ts <out.json> [ids]
// (a) `acute`: road ends that enter a node with a junction polygon within 30 degrees of another
//     end that is not of their arm; `stops`: two painted stop lines of one node that meet at an
//     angle; `pieces`: two crossings of one node whose painted bands touch at an angle.
// (b) `swings`: lane paths straight through, lanes that taper apart, that turn 15 degrees or more
//     one way and as much back within 40 m, one per 25 m; `divide`: where a street's two directions
//     part into carriageways. `mapped`: the mapped centrelines along the path do so themselves.
//     `fans`: two or more lanes of one road end gained or dropped over less than 20 m.
// (c) `off`: roads whose lane block lies over 2 m off its own line.

const ACUTE = Math.PI / 6;
const SWING = Math.PI / 12;
const SWING_M = 40;
const deg = (a: number) => Math.round((a * 1800) / Math.PI) / 10;
const round = (x: number) => Math.round(x * 100) / 100;
const turn = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** The mean heading of a road end away from its node, the chord over `m` metres. */
function outward(city: City, road: CRoad, atEnd: boolean, m: number): number {
  const line = city.roads[road.id]!.centerline;
  const out = atEnd ? [...line].reverse() : line;
  const lengths = cumulativeLengths(out);
  const p = pointAtDistance(out, lengths, Math.min(m, lengths.at(-1)!));
  return Math.atan2(p.y - out[0]!.y, p.x - out[0]!.x);
}

function overlapM2(a: CRoad, b: CRoad): number {
  return Math.abs(
    booleanOpD(ClipType.Intersection, [a.surface], [b.surface], FillRule.NonZero, 3).reduce(
      (sum, ring) => sum + areaD(ring),
      0,
    ),
  );
}

const roadLanes = (net: CompiledCity, road: CRoad) => road.lanes.map((i) => net.lanes[i]!);

/** The stop line as `marking-geometry` paints it: its two ends, or null. */
function paintedStop(net: CompiledCity, road: CRoad): [Vec2, Vec2] | null {
  const lanes = roadLanes(net, road);
  if (!lanes.some((lane) => approachMarkings(net, lane).stop)) return null;
  const stops = lanes.map((lane) => pointAtDistance(lane.polyline, lane.cumulative, lane.stopM));
  const [first, last] = [lanes[0]!, lanes.at(-1)!];
  const h = headingAtDistance(first.polyline, first.cumulative, first.stopM);
  const across =
    lanes.length > 1
      ? { x: stops.at(-1)!.x - stops[0]!.x, y: stops.at(-1)!.y - stops[0]!.y }
      : { x: -Math.sin(h), y: Math.cos(h) };
  const beyond = (p: Vec2, lane: CLane, side: number) => {
    const o = (side * lane.widthM * 0.44) / Math.hypot(across.x, across.y);
    return { x: p.x + across.x * o, y: p.y + across.y * o };
  };
  return [beyond(stops[0]!, first, -1), beyond(stops.at(-1)!, last, 1)];
}

const between = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
/** The angle between two undirected lines. */
function lineAngle(a: [Vec2, Vec2], b: [Vec2, Vec2]): number {
  const d = Math.abs(
    turn(
      Math.atan2(a[1].y - a[0].y, a[1].x - a[0].x) - Math.atan2(b[1].y - b[0].y, b[1].x - b[0].x),
    ),
  );
  return Math.min(d, Math.PI - d);
}

function acuteAudit(city: City, net: CompiledCity) {
  const acute: object[] = [],
    stops: object[] = [],
    pieces: object[] = [];
  const aisles = new Set((net.lots ?? []).flatMap((lot) => lot.aisles));
  const minor = (r: CRoad) => r.roadClass === 'service' || aisles.has(r.id);
  for (const node of net.nodes) {
    const ends = net.roads.flatMap((road) =>
      [false, true].flatMap((atEnd) =>
        (atEnd ? road.to : road.from) === node.idx ? [{ road, atEnd }] : [],
      ),
    );
    if (ends.length < 2) continue;
    const arms = crossingArms(net, node);
    const armOf = (e: { road: CRoad; atEnd: boolean }) =>
      arms.findIndex((arm) => arm.some((x) => x.road === e.road && x.atEnd === e.atEnd));
    const near = (a: (typeof ends)[number], b: (typeof ends)[number]) =>
      Math.abs(turn(outward(city, a.road, a.atEnd, 20) - outward(city, b.road, b.atEnd, 20)));
    if (node.outline.length)
      for (const a of ends) {
        if (!a.atEnd) continue;
        const beside = ends
          .filter((b) => b !== a && armOf(b) !== armOf(a) && near(a, b) < ACUTE)
          .filter(
            (b) => a.road.streetGroupId === null || a.road.streetGroupId !== b.road.streetGroupId,
          )
          .filter((b) => a.road.corridorId === null || a.road.corridorId !== b.road.corridorId)
          .sort((x, y) => near(a, x) - near(a, y))[0];
        if (!beside) continue;
        const lanes = roadLanes(net, a.road);
        const i = net.roads.filter((r) => r.from === node.idx || r.to === node.idx).indexOf(a.road);
        const cut = a.road.lengthM - a.road.stations.at(-1)!;
        const back = lanes.reduce((s, l) => s + l.lengthM - l.stopM, 0) / lanes.length;
        acute.push({
          node: node.id,
          road: a.road.id,
          beside: beside.road.id,
          enters: beside.atEnd,
          minor: minor(a.road) || minor(beside.road),
          angle: deg(near(a, beside)),
          setbackM: round(node.setbacks[i]!),
          stopM: round(cut + back),
          painted: paintedStop(net, a.road) !== null,
          overlapM2: round(overlapM2(a.road, beside.road)),
          at: [round(node.pos.x), round(node.pos.y)],
        });
      }
    for (const [i, a] of ends.entries())
      for (const b of ends.slice(i + 1)) {
        if (a.road === b.road || armOf(a) === armOf(b) || near(a, b) > Math.PI / 3) continue;
        if (a.atEnd && b.atEnd) {
          const [la, lb] = [paintedStop(net, a.road), paintedStop(net, b.road)];
          if (la && lb) {
            const gap = Math.min(...la.flatMap((p) => lb.map((q) => between(p, q))));
            const angle = lineAngle(la, lb);
            if (gap < 1.5 && angle > (8 * Math.PI) / 180)
              stops.push({
                node: node.id,
                roads: [a.road.id, b.road.id],
                angle: deg(angle),
                gapM: round(gap),
                armsAngle: deg(near(a, b)),
                at: [round(la[0].x), round(la[0].y)],
              });
          }
        }
        const painted = (e: typeof a) =>
          crossingEnabled(net, e.road, e.atEnd, city) &&
          crossingStyle(net, e.road, e.atEnd, city) !== 'none'
            ? crossingPlacement(net, e.road, e.atEnd, city).stripes
            : [];
        const [pa, pb] = [painted(a), painted(b)];
        if (pa.length && pb.length) {
          const gap = Math.min(
            ...pa.flat().map((p) => Math.min(...pb.flat().map((q) => between(p, q)))),
          );
          const line = (s: Vec2[][]): [Vec2, Vec2] => [s[0]![0]!, s.at(-1)!.at(-1)!];
          const angle = lineAngle(line(pa), line(pb));
          if (gap < 3.5 && angle > (8 * Math.PI) / 180)
            pieces.push({
              node: node.id,
              roads: [a.road.id, b.road.id],
              ends: [a.atEnd, b.atEnd],
              angle: deg(angle),
              gapM: round(gap),
              armsAngle: deg(near(a, b)),
              at: [round(pa[0]![0]!.x), round(pa[0]![0]!.y)],
            });
        }
      }
  }
  return { acute, stops, pieces };
}

/** The largest swing of a line: turning at least as much one way as back within `SWING_M`. */
export function swing(line: Vec2[]): { angle: number; at: Vec2 } {
  const lengths = cumulativeLengths(line);
  const total = lengths.at(-1)!;
  const heads: number[] = [];
  let last: number | undefined;
  for (let s = 0; s + 4 <= total; s += 1) {
    const a = pointAtDistance(line, lengths, s),
      b = pointAtDistance(line, lengths, s + 4);
    const h = Math.atan2(b.y - a.y, b.x - a.x);
    last = last === undefined ? h : last + turn(h - last);
    heads.push(last);
  }
  let best = { angle: 0, at: line[0]! };
  for (let m = 1; m < heads.length - 1; m++) {
    for (const sign of [1, -1]) {
      for (let w = 6; w < SWING_M; w += 4) {
        const lo = heads.slice(Math.max(0, m - w), m),
          hi = heads.slice(m + 1, m + 1 + (SWING_M - w));
        const before = Math.max(...lo.map((h) => sign * (heads[m]! - h)));
        const after = Math.max(...hi.map((h) => sign * (heads[m]! - h)));
        const angle = Math.min(before, after);
        if (angle > best.angle) best = { angle, at: pointAtDistance(line, lengths, m + 2) };
      }
    }
  }
  return best;
}

/** Lane paths through each node's straight movements, run on over short lanes to `reach` metres
 * either side, and the roads along them. */
function paths(net: CompiledCity) {
  const out: { line: Vec2[]; roads: number[] }[] = [];
  const straight = (m: number) => {
    const { fromLane, toLane } = net.movements[m]!;
    const a = net.lanes[fromLane]!,
      b = net.lanes[toLane]!;
    const net1 = headingAtDistance(a.polyline, a.cumulative, 0),
      net2 = headingAtDistance(b.polyline, b.cumulative, b.lengthM);
    return Math.abs(turn(net2 - net1));
  };
  const next = (lane: CLane, forward: boolean) =>
    (forward ? lane.out : lane.in)
      .filter((m) => net.movements[m]!.turn === 'through')
      .sort((x, y) => straight(x) - straight(y) || x - y)[0];
  for (const lane of net.lanes) {
    const road = net.roads[lane.road]!;
    const tapered = (l: CLane) => l.taperStartM > 0 || l.taperEndM > 0;
    if (road.roadClass === 'service' || lane.lengthM > 40 || tapered(lane)) continue;
    // Each short lane with what comes 30 m before and after it.
    let pieces: Vec2[][] = [lane.polyline];
    const roads = [lane.road];
    for (const forward of [true, false]) {
      let at = lane,
        left = 30;
      for (let step = 0; step < 6 && left > 0; step++) {
        const m = next(at, forward);
        if (m === undefined) break;
        const move = net.movements[m]!;
        const to = net.lanes[forward ? move.toLane : move.fromLane]!;
        if (roads.includes(to.road) || tapered(to)) break;
        at = to;
        const mid = move.lengthM > 0.01 ? [move.polyline] : [];
        pieces = forward ? [...pieces, ...mid, at.polyline] : [at.polyline, ...mid, ...pieces];
        if (forward) roads.push(at.road);
        else roads.unshift(at.road);
        left -= move.lengthM + at.lengthM;
      }
    }
    const line: Vec2[] = [];
    for (const p of pieces.flat())
      if (!line.length || between(line.at(-1)!, p) > 0.05) line.push(p);
    if (line.length > 2 && roads.length > 1) out.push({ line, roads });
  }
  return out;
}

function swingAudit(city: City, net: CompiledCity) {
  const found: { at: Vec2; angle: number; mapped: number; roads: string[]; near: string }[] = [];
  for (const { line, roads } of paths(net)) {
    const s = swing(line);
    if (s.angle < SWING) continue;
    const centre: Vec2[] = [];
    for (const r of roads)
      for (const p of city.roads[net.roads[r]!.id]!.centerline)
        if (!centre.length || between(centre.at(-1)!, p) > 0.05) centre.push(p);
    const ids = roads.map((r) => net.roads[r]!.id);
    const node = net.nodes.reduce((b, n) => (between(n.pos, s.at) < between(b.pos, s.at) ? n : b));
    found.push({
      at: s.at,
      angle: s.angle,
      mapped: swing(centre).angle,
      roads: ids,
      near: node.id,
    });
  }
  found.sort((a, b) => b.angle - a.angle);
  // One place per 25 m, its worst path first.
  const places: typeof found = [];
  for (const f of found) if (places.every((p) => between(p.at, f.at) > 25)) places.push(f);
  return places.map((p) => {
    const node = net.nodes[net.index.node.get(p.near)!]!;
    return {
      near: p.near,
      group: node.group === undefined ? null : net.groups![node.group]!.id,
      angle: deg(p.angle),
      mapped: deg(p.mapped),
      divide: divides(net).has(node.idx) || p.roads.some((r) => onDivide(net, r)),
      transition: p.roads.filter((r) =>
        city.roads[r]!.provenance.inferred?.includes('placementTransition'),
      ),
      roads: p.roads,
      at: [round(p.at.x), round(p.at.y)],
    };
  });
}

/** Nodes whose road ends are the two directions of one street and one carriageway each way. */
function divides(net: CompiledCity): Set<number> {
  let set = divideSets.get(net);
  if (set) return set;
  divideSets.set(net, (set = new Set()));
  for (const node of net.nodes) {
    const ends = net.roads.filter((r) => r.from === node.idx || r.to === node.idx);
    if (ends.length !== 4) continue;
    const street = ends.filter((r) =>
      ends.some((o) => o !== r && o.from === r.to && o.to === r.from),
    );
    const others = ends.filter((r) => !street.includes(r));
    if (
      street.length === 2 &&
      others.filter((r) => r.to === node.idx).length === 1 &&
      others.filter((r) => r.from === node.idx).length === 1
    )
      set.add(node.idx);
  }
  return set;
}
const divideSets = new WeakMap<CompiledCity, Set<number>>();
const onDivide = (net: CompiledCity, id: string) => {
  const road = net.roads[net.index.road.get(id)!]!;
  return [road.from, road.to].some((n) => divides(net).has(n));
};

function fanAudit(net: CompiledCity) {
  const fans: object[] = [];
  for (const road of net.roads) {
    if (road.roadClass === 'service') continue;
    for (const atEnd of [false, true]) {
      const lanes = roadLanes(net, road).filter((l) => (atEnd ? l.taperEndM : l.taperStartM) > 0);
      if (lanes.length < 2) continue;
      const taperM = Math.max(...lanes.map((l) => (atEnd ? l.taperEndM : l.taperStartM)));
      const over = Math.min(taperM, road.stations.at(-1)! - road.stations[0]!);
      if (over < 20)
        fans.push({
          road: road.id,
          end: atEnd ? 'end' : 'start',
          lanes: lanes.length,
          overM: round(over),
          node: net.nodes[atEnd ? road.to : road.from]!.id,
        });
    }
  }
  return fans;
}

/** How far the middle of a road's lane block lies off its mapped line and offset, its worst. */
function offAudit(city: City, net: CompiledCity) {
  const off: object[] = [];
  for (const road of net.roads) {
    const source = city.roads[road.id]!;
    const line = source.centerline;
    const lanes = roadLanes(net, road);
    const [a, b] = [lanes[0]!, lanes.at(-1)!];
    let worst = 0;
    for (let k = 0; k <= 20; k++) {
      const p = pointAtDistance(a.polyline, a.cumulative, (a.lengthM * k) / 20),
        q = pointAtDistance(b.polyline, b.cumulative, (b.lengthM * k) / 20);
      const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      const on = nearestOnPolyline(line, mid);
      const cross = on.direction.x * (mid.y - on.point.y) - on.direction.y * (mid.x - on.point.x);
      const lateral = (cross < 0 ? -1 : 1) * on.away - source.lateralOffsetM;
      if (Math.abs(lateral) > Math.abs(worst)) worst = lateral;
    }
    if (Math.abs(worst) > 2)
      off.push({
        road: road.id,
        offM: round(worst),
        startOffsetM: round(road.startOffsetM),
        endOffsetM: round(road.endOffsetM),
        lengthM: round(road.lengthM),
        shifted: road.startShift.length > 0 || road.endShift.length > 0,
      });
  }
  return off;
}

const [file, list] = process.argv.slice(2);
const result: Record<string, object> = {};
for (const id of bundledIds(list ?? 'all')) {
  const { city } = await openBundled(id);
  const built = compile(city);
  if (!built.ok) throw new Error(`${id}: ${JSON.stringify(built.diagnostics.slice(0, 3))}`);
  const net = built.compiled;
  const a = acuteAudit(city, net);
  const swings = swingAudit(city, net);
  const fans = fanAudit(net);
  const off = offAudit(city, net);
  result[id] = { ...a, swings, fans, off };
  const rows = a.acute as { minor: boolean; painted: boolean; stopM: number; overlapM2: number }[];
  const main = rows.filter((r) => !r.minor);
  console.info(
    `${id}: acute ${rows.length} (${main.length} not service), of these over 10.05 m ` +
      `${main.filter((r) => r.stopM > 10.05).length}, painted ${main.filter((r) => r.painted).length}, ` +
      `overlap over 1 m2 ${main.filter((r) => r.overlapM2 > 1).length}; V stop lines ${a.stops.length}; ` +
      `crossings in pieces ${a.pieces.length}; swings ${swings.length} ` +
      `(${swings.filter((s) => s.mapped >= 15).length} mapped, ${swings.filter((s) => s.group).length} in groups); ` +
      `fans ${fans.length}; off line ${off.length}`,
  );
}
if (file) writeFileSync(file, JSON.stringify(result, null, 1));
