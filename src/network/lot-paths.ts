import Flatbush from 'flatbush';
import { MinHeap } from '../geo/heap';
import {
  boxOf,
  distance,
  nearestOnPolyline,
  pointAtDistance,
  pointInPolygon,
  preparePolygon,
  polylineNearest,
  segmentIntersection,
  cumulativeLengths,
  polylineCrossings,
} from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { City } from '../schema';
import type { CConnector, CLot, CStall, CompiledCity, Diagnostic, LotCirculation } from './types';

const closed = (ring: Vec2[]) => [...ring, ring[0]!];
// A stall's access point joins the nearest aisle point over a clear link up to one stall
// length away (a single row whose aisle runs beside it, not through its access points).
export const STALL_LINK_M = 5;
const mix = (a: Vec2, b: Vec2, t: number) => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

const RING_MARGIN_M = 1e-5;

/** Split at polygon edges, not at a sampling interval (narrow exclusions must still cut). */
function cuts(a: Vec2, b: Vec2, rings: Vec2[][], index: Flatbush) {
  const ts = [0, 1],
    length = distance(a, b);
  const [x0, x1] = a.x < b.x ? [a.x, b.x] : [b.x, a.x],
    [y0, y1] = a.y < b.y ? [a.y, b.y] : [b.y, a.y];
  for (const j of index.search(x0, y0, x1, y1)) {
    const ring = rings[j]!;
    for (let i = 1; i < ring.length; i++) {
      const hit = segmentIntersection(a, b, ring[i - 1]!, ring[i]!);
      if (hit && length > 0) ts.push(distance(a, hit) / length);
    }
  }
  return ts.length === 2 ? ts : [...new Set(ts)].sort((a, b) => a - b);
}

/** Traffic cells, phase 4: a lot's circulation worked out apart (`network/cell-parking.ts`): the
 * graph with its entries' connectors numbered in the order the lot's are made (`lotEntrances`),
 * and each bay's access point after it. */
export interface GivenCirculation {
  graph?: LotCirculation;
  access: (Vec2 | undefined)[];
}

/** Traffic cells, phase 4: `given` holds lots' circulations worked out apart, taken in place of
 * `lotCirculation`'s. */
export function compileLotPaths(
  city: City,
  compiled: CompiledCity,
  diagnostics: Diagnostic[],
  given?: ReadonlyMap<string, GivenCirculation>,
) {
  const queue = new MinHeap();
  for (const lot of compiled.lots ?? []) {
    const facility = compiled.parking[compiled.index.parking.get(lot.id)!];
    const known = given?.get(lot.id);
    let graph: LotCirculation | undefined;
    if (known) {
      known.access.forEach((access, i) => {
        if (access) lot.stalls[i]!.access = access;
        else delete lot.stalls[i]!.access;
      });
      // The connectors in the order they were made, which is their numbers' order.
      const made = [
        ...new Set([...(facility?.connectorsIn ?? []), ...(facility?.connectorsOut ?? [])]),
      ].sort((a, b) => a - b);
      graph = known.graph;
      for (const entry of graph?.entries ?? []) entry.connector = made[entry.connector]!;
    } else graph = lotCirculation(city, compiled, lot, lot.stalls, queue);
    if (!graph) continue;
    lot.circulation = graph;
    if (facility)
      facility.capacity = (facility.spaces ?? []).filter(
        (i) => !graph.unreachable.includes(compiled.parkingSpaces![i]!.lotStall!),
      ).length;
    if (graph.unreachable.length)
      diagnostics.push({
        severity: 'warning',
        code: 'lot_stalls_unreachable',
        refs: [lot.id],
        message: `Lot ${lot.id}: ${graph.unreachable.length} of ${lot.stallCount} stalls lack an entry or exit path`,
      });
  }
}

/**
 * A lot's circulation over the given bays: entries, aisle segments, bridges and bay links. With a
 * queue, also the entries' distances and the bays no entry reaches.
 */
export function lotCirculation(
  city: City,
  compiled: CompiledCity,
  lot: CLot,
  stalls: CStall[],
  queue?: MinHeap,
  entrances?: Pick<CConnector, 'idx' | 'id' | 'lane' | 'positionM' | 'direction'>[],
): LotCirculation | undefined {
  const facility = compiled.parking[compiled.index.parking.get(lot.id)!];
  const source = city.parking![lot.id]!;
  if (source.shape?.kind !== 'polygon') return undefined;
  const boundary = closed(source.shape.ring),
    exclusions = (source.exclusions ?? []).map(closed);
  const inBoundary = preparePolygon(boundary);
  const rings = [boundary, ...exclusions, ...stalls.map((s) => closed(s.corners))];
  const index = new Flatbush(rings.length);
  for (const ring of rings) {
    const box = boxOf(ring);
    // Keep TASK-287's margin around each ring before testing the exact geometry.
    index.add(
      box.minX - RING_MARGIN_M,
      box.minY - RING_MARGIN_M,
      box.maxX + RING_MARGIN_M,
      box.maxY + RING_MARGIN_M,
    );
  }
  index.finish();
  const blocked = (p: Vec2, passage = false) =>
    index.collides(
      p.x,
      p.y,
      p.x,
      p.y,
      (j) => j > (passage ? exclusions.length : 0) && pointInPolygon(p, rings[j]!),
    );
  const inside = (p: Vec2) => inBoundary(p) && !blocked(p);
  // `passage`: an entry link may run under a building exclusion (a courtyard lot reached
  // through a building passage, Munich pk:2037, Sindelfingen pk:1475), never over a bay.
  const clear = (a: Vec2, b: Vec2, entry = false, passage = false) => {
    const ts = cuts(a, b, rings, index);
    let entered = false;
    for (let i = 1; i < ts.length; i++) {
      if (ts[i]! - ts[i - 1]! < 1e-8) continue;
      const p = mix(a, b, (ts[i]! + ts[i - 1]!) / 2);
      if (blocked(p, passage)) return false;
      if (inBoundary(p)) entered = true;
      else if (!entry || entered) return false;
    }
    return (
      entered || distance(a, b) < 1e-6 || (entry && nearestOnPolyline(boundary, b).away < 1e-6)
    );
  };
  const mappedLanes = lot.aisles.flatMap((id) => {
    const road = compiled.roads[compiled.index.road.get(id)!];
    return road && !['no', 'delivery'].includes(road.access[0]!)
      ? road.lanes.map((i) => compiled.lanes[i]!).filter((l) => l.allowed.includes('car'))
      : [];
  });
  const laneIds = new Set(mappedLanes.map((l) => l.idx));
  // Reuse the actual paved aisle paths, including every split section and its joins.
  // Canonical reference lines can lie outside a lot when its lane block is offset.
  const directed = !!source.mappedPortals?.length;
  const paths = [
    ...mappedLanes.map((l) => ({ line: l.polyline, directed })),
    ...[...laneIds]
      .flatMap((i) => compiled.lanes[i]!.out)
      .sort((a, b) => a - b)
      .map((i) => compiled.movements[i]!)
      .filter((m) => !m.neverGreen && laneIds.has(m.toLane))
      .map((m) => ({ line: m.polyline, directed })),
    ...(lot.aislePaths ?? []).map((line) => ({ line, directed: false })),
  ];
  const segments: { a: Vec2; b: Vec2; points: Vec2[]; directed: boolean }[] = [];
  const ends: Vec2[] = [];
  for (const { line: path, directed } of paths) {
    const first = segments.length;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!,
        b = path[i]!;
      if (distance(a, b) < 1e-8) continue;
      const ts = cuts(a, b, rings, index);
      for (let j = 1; j < ts.length; j++) {
        if (ts[j]! - ts[j - 1]! < 1e-8 || !inside(mix(a, b, (ts[j]! + ts[j - 1]!) / 2))) continue;
        const p = mix(a, b, ts[j - 1]!),
          q = mix(a, b, ts[j]!);
        segments.push({ a: p, b: q, points: [p, q], directed });
      }
    }
    const pieces = segments.slice(first);
    if (pieces.length) {
      ends.push(pieces[0]!.a, pieces.at(-1)!.b);
      for (let i = 1; i < pieces.length; i++)
        if (distance(pieces[i - 1]!.b, pieces[i]!.a) > 1e-5)
          ends.push(pieces[i - 1]!.b, pieces[i]!.a);
    }
  }
  const segmentIndex = new Flatbush(Math.max(1, segments.length));
  const boxes = segments.map(({ a, b }) => boxOf([a, b]));
  for (const { minX, minY, maxX, maxY } of boxes) segmentIndex.add(minX, minY, maxX, maxY);
  if (!segments.length) segmentIndex.add(0, 0, 0, 0);
  segmentIndex.finish();
  for (const [i, a] of segments.entries()) {
    const { minX, minY, maxX, maxY } = boxes[i]!;
    const candidates = segmentIndex
      .search(minX - 2e-5, minY - 2e-5, maxX + 2e-5, maxY + 2e-5)
      .sort((a, b) => a - b);
    for (const j of candidates) {
      if (j <= i) continue;
      const b = segments[j]!;
      if (
        Math.max(a.a.x, a.b.x) + 1e-5 < Math.min(b.a.x, b.b.x) ||
        Math.max(b.a.x, b.b.x) + 1e-5 < Math.min(a.a.x, a.b.x) ||
        Math.max(a.a.y, a.b.y) + 1e-5 < Math.min(b.a.y, b.b.y) ||
        Math.max(b.a.y, b.b.y) + 1e-5 < Math.min(a.a.y, a.b.y)
      )
        continue;
      const hit = segmentIntersection(a.a, a.b, b.a, b.b);
      if (hit) {
        a.points.push(hit);
        b.points.push(hit);
      }
      // Collinear overlaps share endpoints as well.
      for (const p of [a.a, a.b])
        if (nearestOnPolyline([b.a, b.b], p).away < 1e-5) b.points.push(p);
      for (const p of [b.a, b.b])
        if (nearestOnPolyline([a.a, a.b], p).away < 1e-5) a.points.push(p);
    }
  }
  const graph: LotCirculation = {
    nodes: [],
    edges: [],
    adjacency: [],
    stallNodes: [],
    entries: [],
    unreachable: [],
  };
  const indices = new Map<string, number>();
  const node = (p: Vec2) => {
    const key = `${Math.round(p.x * 10000)},${Math.round(p.y * 10000)}`;
    let idx = indices.get(key);
    if (idx === undefined) {
      idx = graph.nodes.length;
      indices.set(key, idx);
      graph.nodes.push(p);
      graph.adjacency.push([]);
    }
    return idx;
  };
  const link = (from: number, to: number, directed = false) => {
    if (
      from === to ||
      graph.adjacency[from]!.some((i) => {
        const e = graph.edges[i]!;
        return (e.from === from && e.to === to) || (!e.directed && e.from === to && e.to === from);
      })
    )
      return;
    const idx = graph.edges.length;
    graph.edges.push({
      from,
      to,
      lengthM: distance(graph.nodes[from]!, graph.nodes[to]!),
      ...(directed && { directed }),
    });
    graph.adjacency[from]!.push(idx);
    if (!directed) graph.adjacency[to]!.push(idx);
  };
  const attach = (p: Vec2, entry: boolean) => {
    if (!segments.length) return -1;
    const reach = STALL_LINK_M + RING_MARGIN_M;
    const nearby = entry
      ? segments.keys()
      : segmentIndex.search(p.x - reach, p.y - reach, p.x + reach, p.y + reach);
    const choices = Array.from(nearby, (i) => {
      const s = segments[i]!;
      return { i, s, hit: nearestOnPolyline([s.a, s.b], p) };
    }).sort((a, b) => a.hit.away - b.hit.away || a.i - b.i);
    // Entries prefer a clear link; only when none exists may the link take a passage.
    for (const passage of entry ? [false, true] : [false])
      for (const { s, hit } of choices) {
        const target = mix(s.a, s.b, hit.along / distance(s.a, s.b));
        if (
          distance(p, target) > (entry ? Infinity : STALL_LINK_M) ||
          !clear(p, target, entry, passage)
        )
          continue;
        s.points.push(target);
        const from = node(p),
          to = node(target);
        link(from, to);
        return from;
      }
    return -1;
  };
  const accessLanes = lot.aislePaths?.length
    ? []
    : mappedLanes
        .toSorted((a, b) => a.idx - b.idx)
        .map((lane) => ({
          lane,
          nearest: polylineNearest(lane.polyline),
          box: boxOf(lane.polyline),
        }));
  for (const stall of stalls) {
    if (accessLanes.length) {
      let candidate: (typeof accessLanes)[number] | undefined;
      let away = Infinity;
      let along = 0;
      const { x, y } = stall.position;
      for (const access of accessLanes) {
        const { minX, minY, maxX, maxY } = access.box;
        if (Math.max(minX - x, x - maxX, minY - y, y - maxY) > away + 1e-9) continue;
        const hit = access.nearest(stall.position);
        if (candidate && hit.away >= away) continue;
        candidate = access;
        away = hit.away;
        along = hit.along;
      }
      stall.access = pointAtDistance(candidate!.lane.polyline, candidate!.lane.cumulative, along);
    }
    const access = stall.access ?? stall.position;
    const at = attach(access, false);
    graph.stallNodes.push(at);
    const group = city.roads[stall.aisleRoad]?.streetGroupId;
    if (directed && at !== -1 && group && !lot.aislePaths?.length) {
      // A bay on a two-way aisle can be entered or left from either travel
      // direction. This short manoeuvre is not a reverse edge on a one-way lane.
      // Lane order here controls node creation, so keep the mapped aisle order.
      for (const lane of mappedLanes) {
        if (city.roads[compiled.roads[lane.road]!.id]!.streetGroupId !== group) continue;
        const hit = nearestOnPolyline(lane.polyline, access);
        if (hit.away > STALL_LINK_M || !clear(access, hit.point)) continue;
        const other = attach(hit.point, false);
        if (other !== -1) link(at, other);
      }
    }
  }
  for (const c of entrances ??
    [...new Set([...(facility?.connectorsIn ?? []), ...(facility?.connectorsOut ?? [])])].map(
      (idx) => compiled.connectors[idx]!,
    )) {
    const idx = c.idx,
      lane = compiled.lanes[c.lane]!;
    const p = pointAtDistance(lane.polyline, lane.cumulative, c.positionM);
    const portals = source.mappedPortals?.filter((portal) => portal.connectorId === c.id);
    if (portals?.length) {
      for (const portal of portals) {
        const road = compiled.roads[compiled.index.road.get(portal.aisleRoadId)!];
        if (!road) continue; // Invalid external records are reported by compileParking.
        const mouth = road.lanes
          .map((i) => compiled.lanes[i]!)
          .filter((l) => l.allowed.includes('car'))[0];
        if (!mouth) continue;
        const path = portal.direction === 'in' ? mouth.polyline : mouth.polyline.toReversed();
        const prefix = [p];
        const lengths = cumulativeLengths(path);
        const cuts = [
          0,
          ...polylineCrossings(path, boundary).map((hit) => hit.alongA),
          lengths.at(-1)!,
        ].sort((a, b) => a - b);
        let end = lengths.at(-1)!;
        for (let i = 1; i < cuts.length; i++)
          if (
            cuts[i]! - cuts[i - 1]! > 1e-6 &&
            pointInPolygon(
              pointAtDistance(path, lengths, (cuts[i]! + cuts[i - 1]!) / 2),
              boundary,
              0,
            )
          ) {
            end = Math.min(cuts[i]!, cuts[i - 1]! + 0.25);
            break;
          }
        prefix.push(
          ...path.filter((_, i) => lengths[i]! < end),
          pointAtDistance(path, lengths, end),
        );
        const target = attach(prefix.at(-1)!, true);
        if (target === -1) continue;
        // Keep the source throat directional and private to this entry. Sharing its
        // graph edges would let an inbound path borrow an adjacent outbound stub.
        const approach = prefix.slice(0, -1).map((point) => {
          const at = graph.nodes.length;
          graph.nodes.push(point);
          graph.adjacency.push([]);
          return at;
        });
        approach.push(target);
        graph.entries.push({
          connector: idx,
          direction: portal.direction,
          approach,
          node: target,
          distances: new Float64Array(),
          previous: new Int32Array(),
        });
      }
      continue;
    }
    const start = attach(p, true);
    if (start !== -1)
      for (const direction of directed ? (['in', 'out'] as const) : [undefined]) {
        if (
          (direction === 'in' && c.direction === 'out') ||
          (direction === 'out' && c.direction === 'in')
        )
          continue;
        graph.entries.push({
          connector: idx,
          ...(direction && { direction }),
          node: start,
          distances: new Float64Array(),
          previous: new Int32Array(),
        });
      }
  }
  for (const s of segments) {
    s.points.sort((a, b) => distance(s.a, a) - distance(s.a, b));
    for (let i = 1; i < s.points.length; i++)
      link(node(s.points[i - 1]!), node(s.points[i]!), s.directed);
  }
  // A mapped lot may exclude its access spine. Join clear aisle ends on the lot's
  // own pavement, using the shortest visible bridges between disconnected pieces.
  const endNodes = [...new Set(ends.map(node))],
    parent = Int32Array.from(graph.nodes, (_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const join = (a: number, b: number) => {
    parent[root(a)] = root(b);
  };
  for (const e of graph.edges) join(e.from, e.to);
  const bridges: { a: number; b: number; lengthM: number }[] = [];
  for (let i = 0; i < endNodes.length; i++)
    for (let j = i + 1; j < endNodes.length; j++) {
      const a = endNodes[i]!,
        b = endNodes[j]!;
      if (root(a) !== root(b) && clear(graph.nodes[a]!, graph.nodes[b]!))
        bridges.push({ a, b, lengthM: distance(graph.nodes[a]!, graph.nodes[b]!) });
    }
  bridges.sort((a, b) => a.lengthM - b.lengthM || a.a - b.a || a.b - b.b);
  for (const bridge of bridges) {
    if (root(bridge.a) === root(bridge.b)) continue;
    const a = graph.nodes[bridge.a]!,
      b = graph.nodes[bridge.b]!;
    const crosses = graph.edges.some((e) => {
      const c = graph.nodes[e.from]!,
        d = graph.nodes[e.to]!,
        hit = segmentIntersection(a, b, c, d);
      const interior = (p: Vec2) => distance(a, p) > 1e-5 && distance(b, p) > 1e-5;
      return (
        (hit && interior(hit)) ||
        [c, d].some((p) => interior(p) && nearestOnPolyline([a, b], p).away < 1e-5)
      );
    });
    if (crosses) continue;
    link(bridge.a, bridge.b);
    join(bridge.a, bridge.b);
  }
  // TASK-432: where an aisle meets the lot's drive at a junction inside the lot, that junction
  // joins the aisle's pieces with the rest, so a one-way aisle's dead end (nothing leads into its
  // start, or out of its end) is no longer a separate piece the bridges above reach. In such a
  // lot a dead end takes its shortest clear bridge to another aisle end itself, as before.
  const aisleRoads = new Set(lot.aisles.map((id) => compiled.index.road.get(id)));
  const joinsDrive = lot.aisles.some((id) => {
    const road = compiled.roads[compiled.index.road.get(id)!];
    return [road?.from, road?.to].some((n) => {
      const at = n === undefined ? undefined : compiled.nodes[n];
      return (
        at?.lotInterior &&
        at.movements.some((m) => {
          const move = compiled.movements[m]!;
          return [move.fromLane, move.toLane].some(
            (lane) => !aisleRoads.has(compiled.lanes[lane]!.road),
          );
        })
      );
    });
  });
  if (joinsDrive) {
    const into = new Int32Array(graph.nodes.length),
      out = new Int32Array(graph.nodes.length);
    for (const e of graph.edges) {
      out[e.from]!++;
      into[e.to]!++;
      if (!e.directed) {
        out[e.to]!++;
        into[e.from]!++;
      }
    }
    for (const a of endNodes) {
      if (into[a]! > 0 && out[a]! > 0) continue;
      const pa = graph.nodes[a]!;
      const target = endNodes
        .filter((b) => b !== a && into[b]! > 0 && out[b]! > 0)
        .sort((b, c) => distance(pa, graph.nodes[b]!) - distance(pa, graph.nodes[c]!) || b - c)
        .find((b) => {
          const pb = graph.nodes[b]!;
          if (!clear(pa, pb)) return false;
          const interior = (p: Vec2) => distance(pa, p) > 1e-5 && distance(pb, p) > 1e-5;
          return !graph.edges.some((e) => {
            const c = graph.nodes[e.from]!,
              d = graph.nodes[e.to]!,
              hit = segmentIntersection(pa, pb, c, d);
            return (
              (hit && interior(hit)) ||
              [c, d].some((p) => interior(p) && nearestOnPolyline([pa, pb], p).away < 1e-5)
            );
          });
        });
      if (target === undefined) continue;
      link(a, target);
      out[a]!++;
      into[a]!++;
    }
  }
  if (!queue) return graph;
  const reverse = graph.nodes.map((): number[] => []);
  for (const [i, edge] of graph.edges.entries()) {
    reverse[edge.to]!.push(i);
    if (!edge.directed) reverse[edge.from]!.push(i);
  }
  // Outbound distances run backward through the directed source graph. Generated
  // circulation and bay links remain bidirectional; legacy lots keep their paths.
  for (const entry of graph.entries) {
    entry.distances = new Float64Array(graph.nodes.length).fill(Infinity);
    entry.previous = new Int32Array(graph.nodes.length).fill(-1);
    entry.distances[entry.node] = (entry.approach ?? [])
      .slice(1)
      .reduce(
        (sum, at, i) => sum + distance(graph.nodes[entry.approach![i]!]!, graph.nodes[at]!),
        0,
      );
    queue.push(entry.node, entry.distances[entry.node]!);
    for (let current = queue.pop(); current !== undefined; current = queue.pop()) {
      const best = queue.cost;
      if (best !== entry.distances[current]) continue;
      for (const idx of (entry.direction === 'out' ? reverse : graph.adjacency)[current]!) {
        const e = graph.edges[idx]!,
          next = e.from === current ? e.to : e.from,
          cost = best + e.lengthM;
        if (cost < entry.distances[next]!) {
          entry.distances[next] = cost;
          entry.previous[next] = current;
          queue.push(next, cost);
        }
      }
    }
  }
  const ins = new Set(
      entrances?.filter((c) => c.direction !== 'out').map((c) => c.idx) ?? facility?.connectorsIn,
    ),
    outs = new Set(
      entrances?.filter((c) => c.direction !== 'in').map((c) => c.idx) ?? facility?.connectorsOut,
    );
  graph.unreachable = graph.stallNodes.flatMap((n, i) =>
    n === -1 ||
    !graph.entries.some(
      (e) => e.direction !== 'out' && ins.has(e.connector) && Number.isFinite(e.distances[n]),
    ) ||
    !graph.entries.some(
      (e) => e.direction !== 'in' && outs.has(e.connector) && Number.isFinite(e.distances[n]),
    )
      ? [i]
      : [],
  );
  return graph;
}

/** The bays of `stalls` that stand on any of `paths` (pairs of points). */
function standingOn(paths: Vec2[][], stalls: CStall[]): CStall[] {
  if (!paths.length || !stalls.length) return [];
  const index = new Flatbush(paths.length);
  for (const path of paths) {
    const box = boxOf(path);
    index.add(box.minX, box.minY, box.maxX, box.maxY);
  }
  index.finish();
  return stalls.filter((stall) => {
    const ring = closed(stall.corners),
      { minX, minY, maxX, maxY } = boxOf(ring);
    return index.search(minX, minY, maxX, maxY).some((i) => {
      const [a, b] = paths[i]! as [Vec2, Vec2],
        length = distance(a, b);
      const ts = [0, 1];
      for (let j = 1; j < ring.length; j++) {
        const hit = segmentIntersection(a, b, ring[j - 1]!, ring[j]!);
        if (hit && length > 0) ts.push(distance(a, hit) / length);
      }
      ts.sort((x, y) => x - y);
      return ts
        .slice(1)
        .some((t, j) => t - ts[j]! > 1e-8 && pointInPolygon(mix(a, b, (t + ts[j]!) / 2), ring));
    });
  });
}

/**
 * TASK-432: the bays a lot's tight inner corners admit that would cut a bay or an entry off.
 * `rows` are the bays of the aisles with a lot-interior junction at an end (their rows start at
 * its corner), `corner` those of them within six metres of it. A corner bay is left out where it
 * stands on the circulation the lot has without the corner bays (an entry, an aisle, a bridge or
 * another bay's link) or where no entry then reaches it; a row bay where an entry is lost and it
 * stands on that entry's way in as the empty lot has it (its approach and its link to the aisles).
 */
export function circulationBlockers(
  city: City,
  compiled: CompiledCity,
  lot: CLot,
  stalls: CStall[],
  rows: Set<CStall>,
  corner: Set<CStall>,
): Set<CStall> {
  if (!rows.size) return new Set();
  // The lot's own facility and connectors are compiled after its bays: take them from the source.
  const entrances = (city.parking![lot.id]?.connectors ?? []).flatMap((entry, k) => {
    const road = compiled.roads[compiled.index.road.get(entry.roadId)!];
    const lane = road && compiled.lanes[road.lanes[entry.lane]!];
    return lane
      ? [
          {
            idx: -1 - k,
            id: entry.id,
            lane: lane.idx,
            positionM: Math.min(entry.positionM, lane.lengthM),
            direction: entry.direction,
          },
        ]
      : [];
  });
  const segments = (graph: LotCirculation, all: boolean) => [
    ...graph.edges
      .filter(
        (e) => all || graph.entries.some((entry) => entry.node === e.from || entry.node === e.to),
      )
      .map((e) => [graph.nodes[e.from]!, graph.nodes[e.to]!]),
    ...graph.entries.flatMap((e) =>
      (e.approach ?? []).slice(1).map((at, i) => [graph.nodes[e.approach![i]!]!, graph.nodes[at]!]),
    ),
  ];
  const base = stalls.filter((stall) => !corner.has(stall));
  const without = lotCirculation(city, compiled, lot, base, undefined, entrances);
  if (!without) return new Set();
  const blockers = new Set(standingOn(segments(without, true), [...corner]));
  // A lot entered at its mapped connectors (one entered at its aisles' ends is compiled with its
  // bays): where an entry is lost with all the rest in place, the row bays on the entries' ways
  // in as the empty lot has them, and then the corner bays no entry reaches.
  if (!entrances.length) return blockers;
  const queue = new MinHeap();
  let all = stalls.filter((stall) => !blockers.has(stall));
  let final = lotCirculation(city, compiled, lot, all, queue, entrances)!;
  const empty = lotCirculation(city, compiled, lot, [], undefined, entrances)!;
  if (final.entries.length < empty.entries.length) {
    for (const stall of standingOn(
      segments(empty, false),
      all.filter((stall) => rows.has(stall)),
    ))
      blockers.add(stall);
    all = stalls.filter((stall) => !blockers.has(stall));
    final = lotCirculation(city, compiled, lot, all, queue, entrances)!;
  }
  for (const i of final.unreachable) if (corner.has(all[i]!)) blockers.add(all[i]!);
  return blockers;
}

export function lotPath(
  graph: LotCirculation,
  connector: number,
  stall: number,
  direction: 'in' | 'out' = 'in',
): number[] | null {
  const entry = graph.entries.find(
      (e) => e.connector === connector && (!e.direction || e.direction === direction),
    ),
    target = graph.stallNodes[stall];
  if (!entry || target === undefined || target === -1 || !Number.isFinite(entry.distances[target]))
    return null;
  const path = [target];
  while (path.at(-1)! !== entry.node) path.push(entry.previous[path.at(-1)!]!);
  return [...(entry.approach?.slice(0, -1) ?? []), ...path.reverse()];
}
