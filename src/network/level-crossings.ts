import Flatbush from 'flatbush';
import {
  cumulativeLengths,
  headingAtDistance,
  nearestOnPolyline,
  pointAtDistance,
  pointInPolygon,
  polylineCrossings,
  polylineLength,
  segmentDistance,
  segmentIntersection,
  trimPolyline,
} from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { City, Road } from '../schema';
import type { RailNode, RailTrack } from '../schema/rail';
import { trackGrade, type RailGraph } from './rail';
import type { CompiledCity } from './types';

export interface LevelCrossing {
  nodes: string[];
  kind: 'rail' | 'tram';
  layer: number;
  /** Sim segment encoding: lane >= 0, movement = -index - 1. */
  spans?: { segment: number; fromM: number; toM: number }[];
  stops?: { lane: number; stopM: number }[];
  /** Track metres occupied by the road surface, including a clearance margin. */
  railSpans?: { track: number; fromM: number; toM: number }[];
  approaches: {
    roadId: string;
    /** Stop marking centre; heading points toward the tracks. */
    pos: Vec2;
    heading: number;
    halfWidthM: number;
    /** Roadside post on the driving side, clear of every carriageway and running track. */
    post: Vec2;
    barrier: boolean;
    lights: boolean;
    bell: boolean;
  }[];
}

/** Exact minimum distance between a full stop-marking segment and a track polyline. */
export function crossingSegmentClear(a: Vec2, b: Vec2, line: readonly Vec2[], clearM = 3) {
  for (let i = 1; i < line.length; i++) {
    const c = line[i - 1]!,
      d = line[i]!;
    if (
      segmentIntersection(a, b, c, d) ||
      Math.min(
        segmentDistance(a, c, d),
        segmentDistance(b, c, d),
        segmentDistance(c, a, b),
        segmentDistance(d, a, b),
      ) < clearM
    )
      return false;
  }
  return true;
}
const sameRoad = (a: Road, b: Road) =>
  a.id === b.id || a.provenance.osmIds?.some((id) => b.provenance.osmIds?.includes(id));
const atGrade = (track: RailTrack) => {
  const grade = trackGrade(track);
  return grade === 'ground' || grade === 'covered';
};

/** Mapped facilities only. Geometric intersections alone never invent crossing equipment. */
export function compileLevelCrossings(
  city: City,
  graph: Pick<RailGraph, 'nodes' | 'tracks'>,
  geometry?: CompiledCity,
): LevelCrossing[] {
  type Arm = { node: RailNode; road: Road; along: number; direction: Vec2 };
  const roads = Object.values(city.roads);
  // TASK-523: an arm's road passes within a meter of its node (a mapped one within 20 m), so only roads whose box does are
  // tried, in their order; the roads ending at a node by node (Lübeck's region measured every
  // road for each crossing node, and scanned them all for every sample of an approach).
  // TASK-523: the roads `sameRoad` pairs with a road (its id, or an OSM way they share), in
  // their order, from an index by id and way rather than a test of every road per sample.
  const order = new Map(roads.map((r, i) => [r, i]));
  const byKey = new Map<string, Road[]>();
  const keyed = (key: string, road: Road) => {
    const list = byKey.get(key);
    if (list) list.push(road);
    else byKey.set(key, [road]);
  };
  for (const road of roads) {
    keyed(`id:${road.id}`, road);
    for (const id of new Set(road.provenance.osmIds ?? [])) keyed(`osm:${id}`, road);
  }
  const carriagewayOf = (road: Road) => {
    const found = new Set(byKey.get(`id:${road.id}`) ?? []);
    for (const id of road.provenance.osmIds ?? [])
      for (const r of byKey.get(`osm:${id}`) ?? []) found.add(r);
    return [...found].sort((a, b) => order.get(a)! - order.get(b)!);
  };
  const roadBoxes = new Flatbush(Math.max(1, roads.length));
  for (const road of roads) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of road.centerline) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    roadBoxes.add(minX, minY, maxX, maxY);
  }
  if (!roads.length) roadBoxes.add(Infinity, Infinity, Infinity, Infinity);
  roadBoxes.finish();
  const roadsNear = (p: Vec2, reach: number) =>
    roads.length
      ? roadBoxes
          .search(p.x - reach, p.y - reach, p.x + reach, p.y + reach)
          .sort((a, b) => a - b)
          .map((i) => roads[i]!)
      : [];
  const endingAt = new Map<string, Road[]>();
  for (const road of roads) {
    const list = endingAt.get(road.to);
    if (list) list.push(road);
    else endingAt.set(road.to, [road]);
  }
  // The tracks at grade, in their order: by their end nodes, and their segments by box. An
  // approach's stop marking and posts keep 3 m off every such track, so only the tracks with a
  // segment (or a lone point) within that of them are tested (A2's joined region measured every
  // track's whole line for every half-metre sample of every approach).
  const groundTracks = graph.tracks.filter(atGrade);
  const tracksAt = new Map<string, RailTrack[]>();
  const atNode = (id: string, track: RailTrack) => {
    const list = tracksAt.get(id);
    if (list) list.push(track);
    else tracksAt.set(id, [track]);
  };
  for (const track of groundTracks) {
    atNode(track.from, track);
    if (track.to !== track.from) atNode(track.to, track);
  }
  const segmentTrack: number[] = [];
  const segmentBoxes: number[] = [];
  groundTracks.forEach(({ line }, k) => {
    if (!line.length) return;
    for (let i = Math.min(1, line.length - 1); i < line.length; i++) {
      const c = line[Math.max(0, i - 1)]!,
        d = line[i]!;
      segmentTrack.push(k);
      segmentBoxes.push(
        Math.min(c.x, d.x),
        Math.min(c.y, d.y),
        Math.max(c.x, d.x),
        Math.max(c.y, d.y),
      );
    }
  });
  const trackSegments = new Flatbush(Math.max(1, segmentTrack.length));
  for (let i = 0; i < segmentTrack.length; i++)
    trackSegments.add(
      segmentBoxes[4 * i]!,
      segmentBoxes[4 * i + 1]!,
      segmentBoxes[4 * i + 2]!,
      segmentBoxes[4 * i + 3]!,
    );
  if (!segmentTrack.length) trackSegments.add(Infinity, Infinity, Infinity, Infinity);
  trackSegments.finish();
  /** The tracks at grade with a segment within `reach` of the box round `points`, in order. */
  const tracksNear = (points: readonly Vec2[], reach: number) => {
    if (!segmentTrack.length) return [];
    const xs = points.map((p) => p.x),
      ys = points.map((p) => p.y);
    const found = trackSegments
      .search(
        Math.min(...xs) - reach,
        Math.min(...ys) - reach,
        Math.max(...xs) + reach,
        Math.max(...ys) + reach,
      )
      .map((i) => segmentTrack[i]!);
    return [...new Set(found)].sort((a, b) => a - b).map((k) => groundTracks[k]!);
  };
  /** Within reach of every point a track at grade comes within 3 m of. */
  const CLEAR_REACH_M = 4;
  const candidates = graph.nodes.flatMap((node) => {
    if (!node.crossing || node.crossing.kind === 'pedestrian') return [];
    const tracks = tracksAt.get(node.id) ?? [];
    if (!tracks.length) return [];
    const arms: Arm[] = [];
    // A mapped road may instead cross a track within 20 m of the node.
    const reach = node.crossing.roadOsmIds !== undefined ? 20 : 1;
    for (const road of roadsNear(node.pos, reach + 1e-6)) {
      const mappedRoad = road.provenance.osmIds?.some((id) =>
        node.crossing!.roadOsmIds?.includes(id),
      );
      // Known OSM topology wins over proximity, even when its highway was excluded at import.
      if (node.crossing.roadOsmIds !== undefined && !mappedRoad) continue;
      const layer =
        road.layer ?? Math.min(city.nodes[road.from]!.layer, city.nodes[road.to]!.layer);
      // Ground tracks may carry layer=-1 without being tunnels (TASK-132).
      if (layer !== node.layer && layer !== 0) continue;
      let hit = nearestOnPolyline(road.centerline, node.pos);
      if (hit.away > 1 && mappedRoad) {
        const crossing = tracks
          .flatMap((t) => polylineCrossings(road.centerline, t.line))
          .filter((h) => Math.hypot(h.point.x - node.pos.x, h.point.y - node.pos.y) < 20)
          .sort(
            (a, b) =>
              Math.hypot(a.point.x - node.pos.x, a.point.y - node.pos.y) -
              Math.hypot(b.point.x - node.pos.x, b.point.y - node.pos.y),
          )[0];
        if (crossing) hit = nearestOnPolyline(road.centerline, crossing.point);
      }
      if (hit.away > 1 || hit.along < 0.1) continue;
      if (
        !mappedRoad &&
        !tracks.some((t) => {
          const d = nearestOnPolyline(t.line, node.pos).direction;
          return Math.abs(d.x * hit.direction.y - d.y * hit.direction.x) > 0.35;
        })
      )
        continue;
      arms.push({
        node,
        road,
        along: hit.along,
        direction: { x: -hit.direction.x, y: -hit.direction.y },
      });
    }
    return arms.length ? [{ node, arms }] : [];
  });
  if (!candidates.length) return [];
  const seen = new Set<string>(),
    result: LevelCrossing[] = [];
  const surface = geometry
    ? [...geometry.roads.map((r) => r.surface), ...geometry.nodes.map((n) => n.outline)]
        .filter((p) => p.length)
        .map((r) => [...r, r[0]!])
    : [];
  const spatial = new Flatbush(Math.max(1, surface.length));
  for (const ring of surface) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of ring) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    spatial.add(minX, minY, maxX, maxY);
  }
  if (!surface.length) spatial.add(0, 0, 0, 0);
  spatial.finish();
  const outlines = geometry?.nodes.filter((n) => n.outline.length) ?? [];
  const outlineBoxes = new Flatbush(Math.max(1, outlines.length));
  for (const { outline } of outlines) {
    const xs = outline.map((p) => p.x),
      ys = outline.map((p) => p.y);
    outlineBoxes.add(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
  }
  if (!outlines.length) outlineBoxes.add(Infinity, Infinity, Infinity, Infinity);
  outlineBoxes.finish();
  const inJunction = (p: Vec2) =>
    outlines.length > 0 &&
    outlineBoxes.search(p.x, p.y, p.x, p.y).some((i) => {
      const { outline } = outlines[i]!;
      return pointInPolygon(p, [...outline, outline[0]!]);
    });
  const onSurface = (p: Vec2) =>
    surface.length > 0 &&
    spatial.search(p.x - 0.4, p.y - 0.4, p.x + 0.4, p.y + 0.4).some((i) => {
      const r = surface[i]!;
      return (
        pointInPolygon(p, r) ||
        r.some((v, j) => segmentDistance(p, v, r[(j + 1) % r.length]!) < 0.4)
      );
    });
  for (const first of candidates) {
    if (seen.has(first.node.id)) continue;
    const group = [first];
    seen.add(first.node.id);
    // Adjacent tracks group only along the same mapped road, never by proximity alone.
    for (const item of group)
      for (const other of candidates) {
        if (seen.has(other.node.id) || other.node.crossing!.kind !== item.node.crossing!.kind)
          continue;
        const dx = other.node.pos.x - item.node.pos.x,
          dy = other.node.pos.y - item.node.pos.y;
        if (
          Math.hypot(dx, dy) > 22 ||
          !item.arms.some(
            (a) =>
              Math.abs(dx * a.direction.y - dy * a.direction.x) < 2 &&
              other.arms.some((b) => sameRoad(a.road, b.road)),
          )
        )
          continue;
        group.push(other);
        seen.add(other.node.id);
      }
    const arms: Arm[][] = [];
    for (const arm of group.flatMap((g) => g.arms)) {
      const same = arms.find(
        (a) =>
          a[0]!.direction.x * arm.direction.x + a[0]!.direction.y * arm.direction.y > 0.94 &&
          sameRoad(a[0]!.road, arm.road),
      );
      if (same) same.push(arm);
      else arms.push([arm]);
    }
    const firstRoad = first.arms[0]!.road;
    const facility: LevelCrossing = {
      nodes: group.map((g) => g.node.id),
      kind: first.node.crossing!.kind as 'rail' | 'tram',
      layer:
        firstRoad.layer ??
        Math.min(city.nodes[firstRoad.from]!.layer, city.nodes[firstRoad.to]!.layer),
      approaches: [],
    };
    for (const options of arms) {
      options.sort(
        (a, b) =>
          (b.node.pos.x - a.node.pos.x) * a.direction.x +
          (b.node.pos.y - a.node.pos.y) * a.direction.y,
      );
      const arm = options[0]!;
      let road = arm.road,
        along = arm.along,
        travelled = 0;
      const visited = new Set<string>();
      let placed = false;
      // Walk backward through straight incoming roads to the actual approach outside a wide junction.
      while (!placed && travelled < 100 && !visited.has(road.id)) {
        visited.add(road.id);
        const cumulative = cumulativeLengths(road.centerline),
          width = road.lanes.reduce((n, l) => n + l.widthM, 0),
          side = city.drivingSide === 'left' ? -1 : 1;
        const carriageway = carriagewayOf(road);
        for (let d = Math.max(0, 5 - travelled); d <= along; d += 0.5) {
          const s = along - d,
            p = pointAtDistance(road.centerline, cumulative, s),
            heading = headingAtDistance(road.centerline, cumulative, s),
            normal = { x: -Math.sin(heading), y: Math.cos(heading) };
          const pos = {
            x: p.x + normal.x * road.lateralOffsetM,
            y: p.y + normal.y * road.lateralOffsetM,
          };
          const a = { x: pos.x - (normal.x * width) / 2, y: pos.y - (normal.y * width) / 2 },
            b = { x: pos.x + (normal.x * width) / 2, y: pos.y + (normal.y * width) / 2 };
          if (!tracksNear([a, b], CLEAR_REACH_M).every((t) => crossingSegmentClear(a, b, t.line)))
            continue;
          // Posts stand outside the whole carriageway, including the opposite directed road.
          const across = carriageway.map((r) => {
            const h = nearestOnPolyline(r.centerline, p),
              dot = h.direction.x * Math.cos(heading) + h.direction.y * Math.sin(heading);
            return h.away < 1 && Math.abs(dot) > 0.9
              ? side * (r.lateralOffsetM * Math.sign(dot)) +
                  r.lanes.reduce((n, l) => n + l.widthM, 0) / 2
              : -Infinity;
          });
          const edge = Math.max(...across, side * road.lateralOffsetM + width / 2);
          const post = {
            x: p.x + normal.x * side * (edge + 0.8),
            y: p.y + normal.y * side * (edge + 0.8),
          };
          const nearTrack = (p: Vec2) =>
            tracksNear([p], CLEAR_REACH_M).some((t) => nearestOnPolyline(t.line, p).away < 3);
          if (nearTrack(post) || onSurface(post)) continue;
          const gate = { x: post.x + Math.cos(heading) * 0.8, y: post.y + Math.sin(heading) * 0.8 };
          if (first.node.crossing!.kind === 'rail' && (onSurface(gate) || nearTrack(gate)))
            continue;
          if (inJunction(pos)) continue;
          const mapped = arm.node.crossing!;
          facility.approaches.push({
            roadId: road.id,
            pos,
            heading,
            halfWidthM: width / 2,
            post,
            barrier: facility.kind === 'rail',
            lights: true,
            bell: mapped.bell !== undefined && mapped.bell !== 'no',
          });
          placed = true;
          break;
        }
        if (placed) break;
        travelled += along;
        const direction = nearestOnPolyline(road.centerline, road.centerline[0]!).direction;
        const previous = (endingAt.get(road.from) ?? [])
          .filter((r) => r.from !== road.to)
          .filter((r) => {
            const d = nearestOnPolyline(r.centerline, r.centerline.at(-1)!).direction;
            return d.x * direction.x + d.y * direction.y > 0.87;
          });
        if (previous.length !== 1) break;
        road = previous[0]!;
        along = polylineLength(road.centerline);
      }
    }
    if (facility.approaches.length) {
      if (geometry) compileProtection(facility, graph, geometry, city);
      result.push(facility);
    }
  }
  return result;
}

const boxCache = new WeakMap<CompiledCity, ReturnType<typeof makeSegmentBoxes>>();
const segmentBoxes = (city: CompiledCity) => {
  let boxes = boxCache.get(city);
  if (!boxes) boxCache.set(city, (boxes = makeSegmentBoxes(city)));
  return boxes;
};
function makeSegmentBoxes(city: CompiledCity) {
  const indexOf = (lines: readonly (readonly Vec2[])[]) => {
    const index = new Flatbush(Math.max(1, lines.length));
    for (const line of lines) {
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const p of line) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
      index.add(minX, minY, maxX, maxY);
    }
    if (!lines.length) index.add(Infinity, Infinity, Infinity, Infinity);
    index.finish();
    return (p: Vec2, reach: number) =>
      lines.length ? index.search(p.x - reach, p.y - reach, p.x + reach, p.y + reach) : [];
  };
  const lanes = indexOf(city.lanes.map((l) => l.polyline)),
    movements = indexOf(city.movements.map((m) => m.polyline));
  /** Ascending indices of the lanes and movements whose box lies within `reach` (and a hair)
   * of a point. */
  const near = (points: Vec2[], reach: number) => {
    const hits = (search: typeof lanes) =>
      [...new Set(points.flatMap((p) => search(p, reach + 1e-6)))].sort((a, b) => a - b);
    return { lanes: hits(lanes), movements: hits(movements) };
  };
  return { near };
}

function compileProtection(
  facility: LevelCrossing,
  rail: Pick<RailGraph, 'nodes' | 'tracks'>,
  city: CompiledCity,
  source: City,
) {
  const nodes = rail.nodes.filter((n) => facility.nodes.includes(n.id));
  const tracks = rail.tracks.filter(
    (t) => atGrade(t) && nodes.some((n) => t.from === n.id || t.to === n.id),
  );
  facility.stops = facility.approaches.flatMap((a) => {
    const road = city.roads[city.index.road.get(a.roadId)!]!;
    return road.lanes.map((lane) => ({
      lane,
      stopM: nearestOnPolyline(city.lanes[lane]!.polyline, a.pos).along,
    }));
  });
  facility.spans = [];
  facility.railSpans = [];
  const sameGrade = (lane: number) => {
    const road = source.roads[city.roads[city.lanes[lane]!.road]!.id]!;
    return (road.layer ?? source.nodes[road.from]!.layer) === facility.layer;
  };
  // TASK-523: only lanes and movements whose box comes within 30 m of a node can (the network's
  // boxes, read once per compile; Lübeck's region measured every lane for each crossing).
  const near = segmentBoxes(city).near(
    nodes.map((n) => n.pos),
    30,
  );
  const segments = [
    ...near.lanes
      .map((i) => city.lanes[i]!)
      .filter((l) => sameGrade(l.idx))
      .map((l) => ({ ...l, segment: l.idx, halfWidth: l.widthM / 2 })),
    ...near.movements
      .map((i) => city.movements[i]!)
      .filter((m) => sameGrade(m.fromLane) && sameGrade(m.toLane))
      .map((m) => ({
        ...m,
        segment: -m.idx - 1,
        halfWidth: Math.max(city.lanes[m.fromLane]!.widthM, city.lanes[m.toLane]!.widthM) / 2,
      })),
  ].filter((s) => nodes.some((n) => nearestOnPolyline(s.polyline, n.pos).away <= 30));
  const localTracks = tracks.map((t) => {
    const at = nodes
      .filter((n) => t.from === n.id || t.to === n.id)
      .map((n) => nearestOnPolyline(t.line, n.pos).along);
    const low = Math.max(0, Math.min(...at) - 30),
      high = Math.min(t.lengthM, Math.max(...at) + 30);
    return {
      ...t,
      line: trimPolyline(t.line, low, t.lengthM - high),
      low,
      high,
      halfWidth: t.kind === 'tram' ? 1.2 : 1.5,
    };
  });
  const active = new Set<number>();
  for (const s of segments)
    if (
      localTracks.some((t) =>
        polylineCrossings(s.polyline, t.line).some((h) =>
          nodes.some((n) => Math.hypot(n.pos.x - h.point.x, n.pos.y - h.point.y) <= 30),
        ),
      )
    )
      active.add(s.segment);
  // A body-width cross section, sampled at <=25 cm; the margin covers the sample interval.
  const contact = (
    line: readonly Vec2[],
    cumulative: Float64Array,
    lengthM: number,
    halfWidth: number,
    other: readonly Vec2[],
    otherHalfWidth: number,
  ) => {
    let low = Infinity,
      high = -Infinity;
    const count = Math.max(1, Math.ceil(lengthM / 0.25));
    for (let i = 0; i <= count; i++) {
      const at = (i * lengthM) / count,
        p = pointAtDistance(line, cumulative, at),
        heading = headingAtDistance(line, cumulative, at);
      const nx = -Math.sin(heading) * halfWidth,
        ny = Math.cos(heading) * halfWidth;
      if (
        crossingSegmentClear(
          { x: p.x - nx, y: p.y - ny },
          { x: p.x + nx, y: p.y + ny },
          other,
          otherHalfWidth + 0.25,
        )
      )
        continue;
      low = Math.min(low, Math.max(0, at - 0.25));
      high = Math.max(high, Math.min(lengthM, at + 0.25));
    }
    return low <= high ? { fromM: low, toM: high } : undefined;
  };
  const contacts = new Map(
    segments.flatMap((s) => {
      const intervals = localTracks.flatMap((t) => {
        const hit = contact(s.polyline, s.cumulative, s.lengthM, s.halfWidth, t.line, t.halfWidth);
        return hit ? [hit] : [];
      });
      return intervals.length
        ? [
            [
              s.segment,
              {
                fromM: Math.min(...intervals.map((i) => i.fromM)),
                toM: Math.max(...intervals.map((i) => i.toM)),
              },
            ] as const,
          ]
        : [];
    }),
  );
  const neighbours = (segment: number) =>
    segment >= 0
      ? [...city.lanes[segment]!.in, ...city.lanes[segment]!.out].map((m) => -m - 1)
      : [city.movements[-segment - 1]!.fromLane, city.movements[-segment - 1]!.toLane];
  // Only actual crossing paths and the touching ends of their connected lanes/movements count.
  // Proximity to a parallel street does not invent an additional crossing.
  const queue = [...active];
  for (const segment of queue)
    for (const next of neighbours(segment))
      if (!active.has(next) && contacts.has(next)) {
        active.add(next);
        queue.push(next);
      }
  facility.spans = segments.flatMap((s) =>
    active.has(s.segment) && contacts.has(s.segment)
      ? [{ segment: s.segment, ...contacts.get(s.segment)! }]
      : [],
  );
  for (const t of localTracks) {
    const cumulative = cumulativeLengths(t.line),
      lengthM = polylineLength(t.line);
    const intervals = segments
      .filter((s) => active.has(s.segment))
      .flatMap((s) => {
        const hit = contact(t.line, cumulative, lengthM, t.halfWidth, s.polyline, s.halfWidth);
        return hit ? [hit] : [];
      });
    if (intervals.length)
      facility.railSpans.push({
        track: t.idx,
        fromM: t.low + Math.min(...intervals.map((i) => i.fromM)),
        toM: t.low + Math.max(...intervals.map((i) => i.toM)),
      });
  }
  const spans = new Map(facility.spans.map((s) => [s.segment, s]));
  const stops = new Map(facility.stops.map((s) => [s.lane, s.stopM]));
  const seen = new Set<number>();
  const entry = (segment: number) => {
    if (seen.has(segment)) return;
    seen.add(segment);
    if (segment < 0) {
      entry(city.movements[-segment - 1]!.fromLane);
      return;
    }
    const lane = city.lanes[segment]!,
      span = spans.get(segment);
    if (span && span.fromM < 0.5) {
      for (const m of lane.in) entry(-m - 1);
      return;
    }
    const stopM = Math.max(0, Math.min(lane.stopM, span ? span.fromM - 0.5 : lane.lengthM));
    stops.set(segment, Math.min(stops.get(segment) ?? Infinity, stopM));
  };
  for (const span of facility.spans) entry(span.segment);
  facility.stops = [...stops].sort(([a], [b]) => a - b).map(([lane, stopM]) => ({ lane, stopM }));
}
