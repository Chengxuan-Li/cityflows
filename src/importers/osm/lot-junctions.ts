import {
  cumulativeLengths,
  distance,
  nearestOnPolyline,
  pointAtDistance,
  pointInPolygon,
  polylineLength,
} from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import { compileWithoutWalk, type CompiledCity, type Diagnostic } from '../../network';
import { allocateId, type City, type Connector, type Node, type Road } from '../../schema';
import type { OsmData } from './parse';

/** Parking routing ends at the mapped mouth; circulation continues along the lot's aisles.
 * Keep through streets intact, including their controls, lane changes and historic routes.
 * `only`: the portals of just these nodes, added to the lots' own (TASK-432: an aisle the late
 * pass of `joinLotAisles` ended at a street's kerb). */
export function addMappedLotPortals(
  city: City,
  data: OsmData,
  diagnostics: Diagnostic[],
  net: CompiledCity,
  only?: ReadonlySet<string>,
) {
  const ways = new Map(data.way.map((way) => [way.id, way]));
  const lots = Object.values(city.parking ?? {}).filter((lot) => lot.kind === 'lot');
  const aisles = new Set(lots.flatMap((lot) => lot.aisles ?? []));
  const publicRoads = Object.values(city.roads).filter((road) => !aisles.has(road.id));
  const restored = new Set<string>();
  for (const lot of lots) {
    const portals: Connector[] = [];
    const mappedPortals: NonNullable<typeof lot.mappedPortals> = [];
    const nodes = [
      ...new Set((lot.aisles ?? []).flatMap((id) => [city.roads[id]!.from, city.roads[id]!.to])),
    ].filter((id) => !only || only.has(id));
    // Only facilities with a demonstrated lost/shared source mouth belong to this
    // repair. Existing complete imports retain their normal access selection.
    if (
      !nodes.some((id) => {
        if (publicRoads.some((r) => r.from === id || r.to === id)) return false;
        const node = city.nodes[id]!,
          source = node.provenance.osmIds?.[0];
        return (
          source !== undefined &&
          publicRoads.some(
            (r) =>
              r.provenance.osmIds?.some((osm) => ways.get(osm)?.nd.includes(source)) &&
              nearestOnPolyline(r.centerline, node.pos).away <= 1,
          )
        );
      })
    )
      continue;
    const fallback = only
      ? []
      : lot.provenance.inferred?.includes('driveway')
        ? lot.connectors
        : lot.connectors.filter((c) => {
            if (aisles.has(c.roadId)) return false;
            const road = city.roads[c.roadId]!;
            const lane = net.lanes[net.index.lane.get(`${c.roadId}#${c.lane}`)!]!;
            return !nodes.some((id) => {
              const node = city.nodes[id]!,
                source = node.provenance.osmIds?.[0];
              return (
                source !== undefined &&
                road.provenance.osmIds?.some((osm) => ways.get(osm)?.nd.includes(source)) &&
                nearestOnPolyline(road.centerline, node.pos).away <= 1 &&
                Math.abs(nearestOnPolyline(lane.polyline, node.pos).along - c.positionM) < 1
              );
            });
          });
    for (const id of nodes) {
      const connected = publicRoads.some((r) => r.from === id || r.to === id);
      if (connected && !fallback.length) continue;
      const node = city.nodes[id]!,
        source = node.provenance.osmIds?.[0];
      if (
        source === undefined ||
        lot.exclusions?.some((ring) => pointInPolygon(node.pos, [...ring, ring[0]!]))
      )
        continue;
      const mouths = (lot.aisles ?? [])
        .map((id) => city.roads[id]!)
        .filter((r) => r.from === id || r.to === id);
      const mapped = publicRoads.filter(
        (r) =>
          r.provenance.osmIds?.some((osm) => ways.get(osm)?.nd.includes(source)) &&
          nearestOnPolyline(r.centerline, node.pos).away <= 1,
      );
      for (const road of mapped) {
        if (connected && road !== mapped[0]) continue;
        if (!mouths.every((r) => (r.layer ?? 0) === (road.layer ?? 0))) continue;
        if (['no', 'delivery'].includes(road.access?.car ?? road.access?.all ?? 'yes')) continue;
        const roadDirection = nearestOnPolyline(road.centerline, node.pos).direction;
        for (const mouth of mouths) {
          const incoming = mouth.from === id;
          if (['no', 'delivery'].includes(mouth.access?.car ?? mouth.access?.all ?? 'yes'))
            continue;
          const line = incoming ? mouth.centerline : mouth.centerline.toReversed();
          const dx = line[1]!.x - line[0]!.x,
            dy = line[1]!.y - line[0]!.y;
          const side = roadDirection.x * dy - roadDirection.y * dx;
          // Use the edge lane facing the source mouth, including left-side accesses
          // on one-way roads. Provenance selects this carriageway, never its neighbour.
          const target = connected ? mouth : road;
          const laneIndex = connected
            ? mouth.lanes.findIndex((l) => l.allowed.includes('car'))
            : side > 0
              ? road.lanes.length - 1
              : 0;
          if (laneIndex < 0 || !target.lanes[laneIndex]!.allowed.includes('car')) continue;
          const lane = net.lanes[net.index.lane.get(`${target.id}#${laneIndex}`)!]!;
          const hit = nearestOnPolyline(lane.polyline, node.pos);
          const direction = incoming ? 'in' : 'out';
          const portal: Connector = {
            id: allocateId(city, 'c'),
            roadId: target.id,
            lane: laneIndex,
            positionM: hit.along,
            direction,
            throughputPerMin: 30,
          };
          portals.push(portal);
          mappedPortals.push({
            connectorId: portal.id,
            nodeId: id,
            aisleRoadId: mouth.id,
            direction,
          });
          restored.add(id);
        }
      }
    }
    if (!portals.length) continue;
    if (fallback.length) {
      // A nearest-road driveway was only a fallback for the missing mapped mouth.
      // Move its IDs to the real accesses rather than leaving a second shortcut.
      for (const [index, old] of fallback.entries()) {
        const portal = portals[index];
        if (portal) {
          for (const mapped of mappedPortals)
            if (mapped.connectorId === portal.id) mapped.connectorId = old.id;
          Object.assign(portal, { id: old.id, throughputPerMin: old.throughputPerMin });
        }
      }
      lot.connectors = [...lot.connectors.filter((c) => !fallback.includes(c)), ...portals];
      lot.provenance.inferred = lot.provenance.inferred?.filter((value) => value !== 'driveway');
    } else lot.connectors.push(...portals);
    lot.mappedPortals = [...(only ? (lot.mappedPortals ?? []) : []), ...mappedPortals];
    if (!lot.provenance.inferred?.includes('mappedLotPortals'))
      (lot.provenance.inferred ??= []).push('mappedLotPortals');
  }
  for (let i = diagnostics.length - 1; i >= 0; i--)
    if (
      diagnostics[i]!.code === 'parking_entry_unreachable' &&
      diagnostics[i]!.refs.some((id) => restored.has(id))
    )
      diagnostics[i] = {
        ...diagnostics[i]!,
        severity: 'info',
        code: 'parking_mapped_portal',
        message:
          'Mapped mouth uses a parking portal on its source street; the aisle remains separate from through-road routing',
      };
}

/** A join moves the node onto a street vertex this close, else onto the street's line. */
const JOIN_OFFSET_M = 0.25;
/** A join keeps this clear of the street's own ends. */
const JOIN_END_M = 1;

const vertexAt = (road: Road, pos: Vec2) =>
  road.centerline.slice(1, -1).some((p) => p.x === pos.x && p.y === pos.y);

/** Restore mapped aisle joins after public-road allocation, retaining unrelated import IDs.
 * `late` (TASK-432, sprint group C): after every other import, airside included, so that no id
 * moves: the aisles' crossings of a street and their ends off the street's smoothed vertex. */
export function joinLotAisles(
  city: City,
  data: OsmData,
  positions: Map<number, Vec2>,
  publicRoads: Road[],
  aisles: { id: string; holes: Vec2[][] }[],
  diagnostics: Diagnostic[],
  publicGeometry: CompiledCity,
  late = false,
): { compiled: CompiledCity; nodes: string[]; cut: string[] } | undefined {
  // TASK-523: a split that leaves the network invalid (first met in Lübeck's region) no longer
  // fails the import. The city goes back as it was, the joins at the nodes the errors name are
  // left out, and the rest are tried again; if no join can be blamed, none is made. Reported.
  const saved = {
    roads: structuredClone(city.roads),
    nodes: structuredClone(city.nodes),
    parking: structuredClone(city.parking),
    nextId: city.nextId,
    publicRoads: publicRoads.length,
    diagnostics: diagnostics.length,
  };
  const restore = () => {
    const back = <T extends object>(live: Record<string, T>, kept: Record<string, T>) => {
      for (const id of Object.keys(live)) if (!(id in kept)) delete live[id];
      for (const [id, value] of Object.entries(kept)) {
        const current = live[id];
        if (!current) live[id] = value;
        else {
          for (const key of Object.keys(current)) delete (current as Record<string, unknown>)[key];
          Object.assign(current, value);
        }
      }
    };
    back(city.roads, saved.roads);
    back(city.nodes, saved.nodes);
    if (city.parking && saved.parking) back(city.parking, saved.parking);
    city.nextId = saved.nextId;
    publicRoads.length = saved.publicRoads;
    diagnostics.length = saved.diagnostics;
  };
  const left = new Set<number>();
  for (let attempt = 0; attempt < 4; attempt++) {
    const result = joinLotAislesOnce(
      city,
      data,
      positions,
      publicRoads,
      aisles,
      diagnostics,
      publicGeometry,
      late,
      left,
    );
    if (!result || !('blame' in result)) return result;
    restore();
    const fresh = [...result.blame].filter((source) => !left.has(source));
    if (attempt < 3 && fresh.length) {
      for (const source of fresh) left.add(source);
      continue;
    }
    diagnostics.push({
      severity: 'warning',
      code: 'parking_join_invalid',
      refs: result.errors.flatMap((d) => d.refs).slice(0, 20),
      message: `Joining car-park aisles to streets left the network invalid (${[...new Set(result.errors.map((d) => d.code))].join(', ')}); no join made in this pass`,
    });
    return undefined;
  }
  return undefined;
}

function joinLotAislesOnce(
  city: City,
  data: OsmData,
  positions: Map<number, Vec2>,
  publicRoads: Road[],
  aisles: { id: string; holes: Vec2[][] }[],
  diagnostics: Diagnostic[],
  publicGeometry: CompiledCity,
  late: boolean,
  left: ReadonlySet<number>,
):
  | { compiled: CompiledCity; nodes: string[]; cut: string[] }
  | { blame: Set<number>; errors: Diagnostic[] }
  | undefined {
  const ways = new Map(data.way.map((way) => [way.id, way]));
  const grouped = new Set(Object.values(city.junctionGroups ?? {}).flatMap((g) => g.nodes));
  const nodes = new Set(
    aisles.flatMap(({ id, holes }) =>
      [city.roads[id]!.from, city.roads[id]!.to].filter(
        (node) => !holes.some((ring) => pointInPolygon(city.nodes[node]!.pos, [...ring, ring[0]!])),
      ),
    ),
  );
  // TASK-523: the public roads through each mapped node, and the public roads' ends, looked up
  // once (Lübeck's region scanned every road's ways for every aisle end).
  let byNode: Map<number, Road[]> | undefined;
  const indexRoad = (road: Road) => {
    const seen = new Set<number>();
    for (const osmId of road.provenance.osmIds ?? [])
      for (const nd of ways.get(osmId)?.nd ?? []) {
        if (seen.has(nd)) continue;
        seen.add(nd);
        const list = byNode!.get(nd);
        if (list) list.push(road);
        else byNode!.set(nd, [road]);
      }
  };
  const mappedAt = (source: number) => {
    if (!byNode) {
      byNode = new Map();
      for (const road of publicRoads) indexRoad(road);
    }
    return [...(byNode.get(source) ?? [])];
  };
  const publicEnds = new Set(publicRoads.flatMap((road) => [road.from, road.to]));
  /** The directed roads of `mapped` through `pos`. Smoothing and relaxation may have dropped or
   * moved the vertex there (TASK-432: London City n:3427 lies 0.42 m off its street); the mapped
   * node is still on that street while it lies on its carriageway. */
  const through = (mapped: Road[], pos: Vec2, near = true) => {
    const exact = mapped.filter((road) => vertexAt(road, pos));
    if (exact.length || !near) return exact;
    return mapped.filter((road) => {
      const hit = nearestOnPolyline(road.centerline, pos);
      return (
        hit.away <=
          Math.abs(road.lateralOffsetM) +
            road.lanes.reduce((sum, lane) => sum + lane.widthM, 0) / 2 &&
        hit.along >= JOIN_END_M &&
        hit.along <= polylineLength(road.centerline) - JOIN_END_M
      );
    });
  };
  const plain = (roads: Road[], aisleLayers: number[]) =>
    (roads.length === 1 ||
      (roads.length === 2 &&
        roads[0]!.from === roads[1]!.to &&
        roads[0]!.to === roads[1]!.from &&
        roads[0]!.streetGroupId !== null &&
        roads[0]!.streetGroupId === roads[1]!.streetGroupId)) &&
    roads.every(
      (road) =>
        road.roadClass === 'service' &&
        road.lanes.length === 1 &&
        road.lanes[0]!.allowed.includes('car') &&
        !['no', 'private', 'delivery'].includes(road.access?.car ?? road.access?.all ?? 'yes') &&
        aisleLayers.every((layer) => layer === (road.layer ?? 0)) &&
        [road.from, road.to].every(
          (end) => city.nodes[end]!.control === 'uncontrolled' && !grouped.has(end),
        ),
    );
  const candidates = [...nodes].flatMap((id) => {
    const node = city.nodes[id]!;
    const source = node.provenance.osmIds?.[0];
    if (source === undefined || left.has(source)) return [];
    if (publicEnds.has(id)) return [];
    const mapped = mappedAt(source);
    if (!mapped.length) return [];
    // The early pass joins at the street's own vertex; the late one only what that left.
    if (late && through(mapped, node.pos, false).length) return [];
    const roads = through(mapped, node.pos, late);
    if (late && !roads.length) return [];
    if (!roads.length) {
      diagnostics.push({
        severity: 'warning',
        code: 'parking_entry_unreachable',
        refs: [id, ...mapped.map((r) => r.id)],
        message:
          'Mapped interior aisle join has no retained public-road vertex; existing public layout retained',
      });
      return [];
    }
    const aisleLayers = aisles
      .filter(({ id: aisle }) => city.roads[aisle]!.from === id || city.roads[aisle]!.to === id)
      .map(({ id: aisle }) => city.roads[aisle]!.layer ?? 0);
    if (!aisleLayers.length) return [];
    if (!plain(roads, aisleLayers)) {
      if (late) return [];
      diagnostics.push({
        severity: 'warning',
        code: 'parking_entry_unreachable',
        refs: [id, ...roads.map((r) => r.id)],
        message:
          'Mapped interior aisle join needs a complex public-road split; existing public layout retained',
      });
      return [];
    }
    return [{ node, source, aisles: [] as Road[], join: true }];
  });
  // TASK-432: an aisle meets a street only at a junction. One crossing a street at a node of both
  // ways ends there: joined to a plain service road as above, or else at the street's kerb, on
  // each side, through the mapped portals of `addMappedLotPortals`.
  const known = new Set(Object.values(city.nodes).flatMap((n) => n.provenance.osmIds ?? []));
  const aisleRoads = [...new Set(aisles.map(({ id }) => id))].map((id) => city.roads[id]!);
  for (const source of new Set(
    late ? aisleRoads.flatMap((road) => ways.get(road.provenance.osmIds?.[0] ?? -1)?.nd ?? []) : [],
  )) {
    const pos = positions.get(source);
    if (!pos || known.has(source) || left.has(source)) continue;
    const crossing = aisleRoads.filter((road) => vertexAt(road, pos));
    const roads = crossing.length ? through(mappedAt(source), pos) : [];
    if (!roads.length) continue;
    const layers = crossing.map((road) => road.layer ?? 0);
    if (!layers.every((layer) => roads.every((road) => (road.layer ?? 0) === layer))) continue;
    const id = allocateId(city, 'n');
    const node: Node = {
      id,
      pos,
      layer: layers[0]!,
      control: 'uncontrolled',
      minorRoads: [],
      turnRules: [],
      signal: null,
      provenance: { source: 'osm', osmIds: [source], inferred: [] },
    };
    city.nodes[id] = node;
    candidates.push({ node, source, aisles: crossing, join: plain(roads, layers) });
  }
  if (!candidates.length) return;
  const replacements = new Map<string, string[]>();
  const splitAt = (node: Node, roads: Road[]) => {
    const group = roads[0]!.streetGroupId;
    const splitGroup = group === null ? null : `${group}@${node.id}`;
    for (const [direction, road] of roads.entries()) {
      if (!vertexAt(road, node.pos)) {
        const { along } = nearestOnPolyline(road.centerline, node.pos);
        const lengths = cumulativeLengths(road.centerline);
        const after = lengths.findIndex((s) => s > along);
        road.centerline = road.centerline.toSpliced(after, 0, { ...node.pos });
      }
      const at = road.centerline.findIndex((p) => p.x === node.pos.x && p.y === node.pos.y);
      const end = city.nodes[road.to]!;
      const id = allocateId(city, 'r');
      const next: Road = {
        ...road,
        id,
        from: node.id,
        centerline: road.centerline.slice(at),
        streetGroupId: direction === 0 ? splitGroup : group,
        provenance: {
          ...road.provenance,
          inferred: [...new Set([...(road.provenance.inferred ?? []), 'lotJunction'])],
        },
      };
      road.to = node.id;
      road.centerline = road.centerline.slice(0, at + 1);
      road.streetGroupId = direction === 0 ? group : splitGroup;
      const crossings = road.crossings;
      delete road.crossings;
      delete next.crossings;
      if (crossings?.start !== undefined) road.crossings = { start: crossings.start };
      if (crossings?.end !== undefined) next.crossings = { end: crossings.end };
      // Lane-specific turns and yield rules still belong to the original downstream end.
      end.minorRoads = end.minorRoads.map((r) => (r === road.id ? id : r));
      end.turnRules = end.turnRules.map((rule) => ({
        ...rule,
        from: rule.from === road.id ? id : rule.from,
        to: rule.to === road.id ? id : rule.to,
      }));
      city.roads[id] = next;
      const lots = Object.values(city.parking ?? {}).filter((p) => p.aisles?.includes(road.id));
      for (const lot of lots) {
        lot.aisles!.push(id);
        // A mapped portal at the aisle's far end is now the far half's mouth.
        for (const portal of lot.mappedPortals ?? [])
          if (portal.aisleRoadId === road.id && portal.nodeId === end.id) portal.aisleRoadId = id;
      }
      if (lots.length) aisleRoads.push(next);
      else {
        publicRoads.push(next);
        if (byNode) indexRoad(next);
      }
      const original = [...replacements].find(([, ids]) => ids.includes(road.id))?.[0] ?? road.id;
      replacements.set(original, [...(replacements.get(original) ?? [road.id]), id]);
    }
  };
  for (const { node, source, aisles: crossing, join } of candidates) {
    const roads = through(
      mappedAt(source).filter((road) => road.from !== node.id && road.to !== node.id),
      node.pos,
    );
    // An earlier split may have moved the crossing to a later section of the aisle.
    const crossed = new Set(crossing.flatMap((road) => road.provenance.osmIds ?? []));
    const sections = aisleRoads.filter(
      (road) => vertexAt(road, node.pos) && road.provenance.osmIds?.some((id) => crossed.has(id)),
    );
    // The street keeps its smoothed line; the aisle follows it.
    const { centerline } = roads[0]!;
    const onto = centerline
      .slice(1, -1)
      .reduce(
        (best, p) => (distance(p, node.pos) < distance(best, node.pos) ? p : best),
        centerline[1]!,
      );
    const pos =
      distance(onto, node.pos) <= JOIN_OFFSET_M
        ? onto
        : nearestOnPolyline(centerline, node.pos).point;
    const moved = (p: Vec2) => (p.x === node.pos.x && p.y === node.pos.y ? { ...pos } : p);
    for (const road of [
      ...sections,
      ...aisleRoads.filter((r) => r.from === node.id || r.to === node.id),
    ])
      road.centerline = road.centerline.map(moved);
    node.pos = { ...pos };
    if (join) splitAt(node, roads);
    for (const key of new Set(sections.map((road) => road.streetGroupId ?? road.id)))
      splitAt(
        node,
        sections.filter((road) => (road.streetGroupId ?? road.id) === key),
      );
  }
  const geometry = compileWithoutWalk({
    ...city,
    places: Object.fromEntries(
      Object.entries(city.places).map(([id, place]) => [id, { ...place, connectors: [] }]),
    ),
    parking: Object.fromEntries(
      Object.entries(city.parking ?? {}).map(([id, facility]) => [
        id,
        { ...facility, connectors: [], mappedPortals: undefined },
      ]),
    ),
  });
  if (!geometry.ok) {
    const errors = geometry.diagnostics.filter((d) => d.severity === 'error');
    const named = new Set(errors.flatMap((d) => d.refs));
    for (const ref of [...named]) {
      const road = city.roads[ref];
      if (road) named.add(road.from).add(road.to);
    }
    for (const [original, ids] of replacements)
      if (ids.some((id) => named.has(id))) {
        named.add(original);
        for (const id of ids) {
          const road = city.roads[id];
          if (road) named.add(road.from).add(road.to);
        }
      }
    const blame = new Set(
      candidates.filter(({ node }) => named.has(node.id)).map(({ source }) => source),
    );
    return { blame, errors };
  }
  const joined = new Set(candidates.map(({ node }) => node.id));
  const affected = new Set(
    Object.values(city.roads)
      .filter((r) => joined.has(r.from) || joined.has(r.to))
      .map((r) => r.id),
  );
  const relocate = (connector: Connector) => {
    const laneOf = (net: CompiledCity, roadId: string) =>
      net.lanes[net.index.lane.get(`${roadId}#${connector.lane}`)!]!;
    const old = laneOf(publicGeometry, connector.roadId);
    // A join can also move the cuts of the roads beyond the ones it splits, past a connector.
    const ids =
      replacements.get(connector.roadId) ??
      (affected.has(connector.roadId) ||
      connector.positionM > laneOf(geometry.compiled, connector.roadId).lengthM
        ? [connector.roadId]
        : undefined);
    if (!ids) return;
    const point = pointAtDistance(old.polyline, old.cumulative, connector.positionM);
    const best = ids
      .map((roadId) => ({
        roadId,
        hit: nearestOnPolyline(laneOf(geometry.compiled, roadId).polyline, point),
      }))
      .sort((a, b) => a.hit.away - b.hit.away)[0]!;
    connector.roadId = best.roadId;
    connector.positionM = best.hit.along;
  };
  const seen = new Set<Connector>();
  for (const owner of [...Object.values(city.places), ...Object.values(city.parking ?? {})])
    for (const connector of owner.connectors)
      if (!seen.has(connector)) {
        seen.add(connector);
        relocate(connector);
      }
  return {
    compiled: geometry.compiled,
    nodes: candidates.filter(({ join }) => join).map(({ node }) => node.id),
    cut: candidates.filter(({ join }) => !join).map(({ node }) => node.id),
  };
}
