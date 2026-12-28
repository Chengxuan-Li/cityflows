import { areaD, booleanOpD, ClipType, FillRule } from 'clipper2-ts';
import Flatbush from 'flatbush';
import { pointInPolygon, segmentsIntersect } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import type { CompiledCity } from '../../network';
import { allocateId, type City, type Place } from '../../schema';
import { contains, type Bounds } from './clip';
import { landCoverSinceV16 } from './land-cover';
import type { OsmData, OsmTags } from './parse';
import { addPlace, buildingConnector, polygonCenter } from './places';

type Use = 'residential' | 'commercial' | 'retail' | 'industrial';
const uses = new Set(['residential', 'commercial', 'retail', 'industrial']);
const levelsByUse: Record<Use, number> = {
  residential: 4,
  commercial: 4,
  retail: 1,
  industrial: 1,
};
const areaPerPerson: Record<Use, number> = {
  residential: 45,
  commercial: 35,
  retail: 45,
  industrial: 80,
};

function signedArea(ring: Vec2[]): number {
  return (
    ring.reduce((sum, a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      return sum + a.x * b.y - b.x * a.y;
    }, 0) / 2
  );
}

/** TASK-523: a box index over rings; `first` is the lowest index whose ring `accepts` the point,
 * as a scan in order would find it (a point outside a ring's box is outside the ring). */
function ringIndex(rings: readonly Vec2[][]) {
  const index = new Flatbush(Math.max(1, rings.length));
  for (const ring of rings) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of ring) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    index.add(minX, minY, maxX, maxY);
  }
  if (!rings.length) index.add(Infinity, Infinity, Infinity, Infinity);
  index.finish();
  return {
    first(p: Vec2, accepts: (i: number) => boolean): number {
      if (!rings.length) return -1;
      const found = index.search(p.x, p.y, p.x, p.y).sort((a, b) => a - b);
      return found.find(accepts) ?? -1;
    },
  };
}

function inside(point: Vec2, ring: Vec2[]): boolean {
  let result = false;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < a.x + ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y)
    )
      result = !result;
  }
  return result;
}

export function clip(ring: Vec2[], bounds: Bounds): Vec2[] {
  for (const [axis, edge, greater] of [
    ['x', bounds.min.x, true],
    ['x', bounds.max.x, false],
    ['y', bounds.min.y, true],
    ['y', bounds.max.y, false],
  ] as const) {
    const output: Vec2[] = [];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!,
        b = ring[(i + 1) % ring.length]!;
      const aIn = greater ? a[axis] >= edge : a[axis] <= edge;
      const bIn = greater ? b[axis] >= edge : b[axis] <= edge;
      if (aIn) output.push(a);
      if (aIn !== bIn) {
        const t = (edge - a[axis]) / (b[axis] - a[axis]);
        output.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
    ring = output;
  }
  const boundary = bounds.ring;
  if (!boundary || ring.length < 3 || ring.every((p) => pointInPolygon(p, boundary))) return ring;
  // TASK-198: a polygon boundary keeps the largest piece of the area inside it.
  return (
    booleanOpD(ClipType.Intersection, [ring], [boundary.slice(0, -1)], FillRule.NonZero, 4)
      .map((piece) => ({ piece, area: Math.abs(areaD(piece)) }))
      .sort((a, b) => b.area - a.area)[0]
      ?.piece.map(({ x, y }) => ({ x, y })) ?? []
  );
}

// Trace the bounded faces of surface streets. Service accesses do not divide a city block.
function streetBlocks(city: City): Vec2[][] {
  const edges: { from: string; to: string; line: Vec2[]; reverse: number }[] = [];
  const groups = new Set<string>();
  for (const road of Object.values(city.roads)) {
    if (
      ['motorway', 'trunk', 'ramp', 'service'].includes(road.roadClass) ||
      city.nodes[road.from]!.layer !== 0 ||
      city.nodes[road.to]!.layer !== 0
    )
      continue;
    if (road.streetGroupId && groups.has(road.streetGroupId)) continue;
    if (road.streetGroupId) groups.add(road.streetGroupId);
    const i = edges.length;
    edges.push(
      { from: road.from, to: road.to, line: road.centerline, reverse: i + 1 },
      { from: road.to, to: road.from, line: [...road.centerline].reverse(), reverse: i },
    );
  }
  const exits = new Map<string, number[]>();
  for (const [i, edge] of edges.entries()) {
    const list = exits.get(edge.from) ?? [];
    list.push(i);
    exits.set(edge.from, list);
  }
  const heading = (i: number) => {
    const [a, b] = edges[i]!.line;
    return Math.atan2(b!.y - a!.y, b!.x - a!.x);
  };
  for (const list of exits.values()) list.sort((a, b) => heading(a) - heading(b));
  const visited = new Set<number>(),
    result: Vec2[][] = [];
  for (let start = 0; start < edges.length; start++) {
    if (visited.has(start)) continue;
    const ring: Vec2[] = [];
    let current = start;
    do {
      visited.add(current);
      const edge = edges[current]!;
      ring.push(...edge.line.slice(0, -1));
      const list = exits.get(edge.to)!;
      current = list[(list.indexOf(edge.reverse) + list.length - 1) % list.length]!;
    } while (current !== start);
    if (signedArea(ring) > 1000) result.push(ring);
  }
  return result.sort((a, b) => signedArea(a) - signedArea(b));
}

/** The closed ways and multipolygons `accepts` takes, each a shape. A relation's member ways are
 * its, not shapes of their own; with `ownInners`, an inner way with accepted tags of its own is a
 * shape as well (a pond in a wetland, scrub or a farmyard in a field: 266 in the Lübeck region's
 * land cover, 2026-12-12). */
export function polygonSources(
  data: OsmData,
  accepts: (tags: OsmTags) => boolean,
  { ownInners = false } = {},
) {
  const ways = new Map(data.way.map((way) => [way.id, way]));
  const used = new Set<number>();
  const shapes: {
    /** TASK-593: the object the shape is, for its `ref` (`osmRef`). */
    type: 'way' | 'relation';
    id: number;
    tag: OsmTags;
    rings: { role: 'outer' | 'inner'; ids: number[] }[];
  }[] = [];
  for (const relation of data.relation) {
    if (relation.tag.type !== 'multipolygon' || !accepts(relation.tag)) continue;
    const rings: { role: 'outer' | 'inner'; ids: number[] }[] = [];
    for (const role of ['outer', 'inner'] as const) {
      const parts = relation.member
        .filter((m) => m.type === 'way' && (m.role || 'outer') === role)
        .map((m) => ways.get(m.ref))
        .filter((w) => w !== undefined);
      const remaining = parts.map((w) => [...w.nd]);
      while (remaining.length) {
        const chain = remaining.shift()!;
        while (chain[0] !== chain.at(-1)) {
          const i = remaining.findIndex((p) => p[0] === chain.at(-1) || p.at(-1) === chain.at(-1));
          if (i < 0) break;
          const next = remaining.splice(i, 1)[0]!;
          if (next[0] !== chain.at(-1)) next.reverse();
          chain.push(...next.slice(1));
        }
        if (chain.length >= 4 && chain[0] === chain.at(-1)) rings.push({ role, ids: chain });
      }
      // An outer way is the relation's (old-style tagging put the area's tags on it).
      parts.forEach((w) => {
        if (!ownInners || role === 'outer' || !accepts(w.tag)) used.add(w.id);
      });
    }
    shapes.push({ type: 'relation', id: relation.id, tag: relation.tag, rings });
  }
  for (const way of data.way) {
    if (!used.has(way.id) && accepts(way.tag) && way.nd.length >= 4 && way.nd[0] === way.nd.at(-1))
      shapes.push({
        type: 'way',
        id: way.id,
        tag: way.tag,
        rings: [{ role: 'outer', ids: way.nd }],
      });
  }
  return shapes;
}

function polygons(data: OsmData, positions: Map<number, Vec2>, bounds: Bounds) {
  // A building or a land use, but not land cover fetched since the query of version 16
  // (`landCoverSinceV16`): a field's multipolygon would hold its tagged inner ways (an industrial
  // plot in a field) as its own and lose them.
  const shapes = polygonSources(
    data,
    (tag) => Boolean(tag.building || tag.landuse) && !landCoverSinceV16(tag),
  );
  return shapes.flatMap(({ id, tag, rings }) => {
    const projected = rings
      .map(({ ids }) => ids.slice(0, -1).map((ref) => positions.get(ref)))
      .filter((ring): ring is Vec2[] => ring.every((p) => p !== undefined))
      .map((ring) => clip(ring, bounds))
      .filter((ring) => ring.length >= 3 && Math.abs(signedArea(ring)) > 1);
    return projected.flatMap((ring) => {
      const center = polygonCenter(ring);
      if (!center) return [];
      const area = Math.abs(signedArea(ring));
      const containers = projected.filter(
        (other) => other !== ring && Math.abs(signedArea(other)) > area && inside(center, other),
      );
      if (containers.length % 2) return [];
      const holes = projected.filter(
        (other) =>
          other !== ring &&
          Math.abs(signedArea(other)) < area &&
          inside(polygonCenter(other)!, ring) &&
          projected.filter(
            (container) =>
              Math.abs(signedArea(container)) > Math.abs(signedArea(other)) &&
              inside(polygonCenter(other)!, container),
          ).length ===
            containers.length + 1,
      );
      const netArea = area - holes.reduce((sum, hole) => sum + Math.abs(signedArea(hole)), 0);
      return netArea > 1 ? [{ id, tag, ring, holes, center, area: netArea }] : [];
    });
  });
}

export function addBuildings(
  city: City,
  data: OsmData,
  positions: Map<number, Vec2>,
  bounds: Bounds,
  compiled: CompiledCity,
  /** TASK-523: the closed ring (local) outside which footprints and land use house nobody. */
  demandArea?: Vec2[],
): void {
  const shapes = polygons(data, positions, bounds);
  const land = shapes.filter((s) => uses.has(s.tag.landuse ?? '')).sort((a, b) => a.area - b.area);
  const blocks = streetBlocks(city);
  const blockIndex = ringIndex(blocks);
  const blockOf = (p: Vec2) => blockIndex.first(p, (i) => inside(p, blocks[i]!));
  const landIndex = ringIndex(land.map((l) => l.ring));
  const landAt = new Map(land.map((l, i) => [l, i]));
  const covered = new Set<(typeof land)[number]>();
  type Demand = {
    id: number;
    use: Use;
    count: number;
    center: Vec2;
    ring: Vec2[];
    block: number;
    land: number | undefined;
    inferred: string[];
  };
  const demand: Demand[] = [];
  for (const shape of shapes) {
    const { tag, center, area } = shape;
    const building = tag.building;
    if (
      !building ||
      tag.amenity === 'parking' ||
      tag.amenity === 'school' ||
      tag.railway === 'station' ||
      tag.aeroway === 'terminal' ||
      tag.aeroway === 'hangar'
    )
      continue;
    const plotAt = landIndex.first(
      center,
      (i) => inside(center, land[i]!.ring) && !land[i]!.holes.some((h) => inside(center, h)),
    );
    const plot = plotAt < 0 ? undefined : land[plotAt];
    let use: Use | undefined;
    if (
      ['apartments', 'residential', 'house', 'detached', 'dormitory', 'terrace'].includes(building)
    )
      use = 'residential';
    else if (['office', 'commercial', 'hotel'].includes(building)) use = 'commercial';
    else if (building === 'retail') use = 'retail';
    else if (['industrial', 'warehouse'].includes(building)) use = 'industrial';
    else if (building === 'yes') use = (plot?.tag.landuse as Use | undefined) ?? 'residential';
    if (!use) continue;
    const taggedLevels = Number(tag['building:levels']);
    const defaultLevels = ['house', 'detached', 'terrace'].includes(building)
      ? 2
      : levelsByUse[use];
    const levels =
      Number.isFinite(taggedLevels) && taggedLevels > 0 && taggedLevels <= 200
        ? taggedLevels
        : defaultLevels;
    demand.push({
      id: shape.id,
      use,
      count: (area * levels) / areaPerPerson[use],
      center,
      ring: shape.ring,
      block: blockOf(center),
      land: plot ? plotAt : undefined,
      inferred: [
        'occupancy',
        ...(levels === taggedLevels ? [] : ['building:levels']),
        ...(building === 'yes' ? ['buildingUse'] : []),
      ],
    });
    if (plot) covered.add(plot);
  }
  // Land use supplies demand only where no usable footprint is mapped, avoiding double counting.
  for (const plot of land) {
    if (covered.has(plot)) continue;
    const use = plot.tag.landuse as Use;
    demand.push({
      id: plot.id,
      use,
      count: (plot.area * 0.35 * levelsByUse[use]) / areaPerPerson[use],
      center: plot.center,
      ring: plot.ring,
      block: blockOf(plot.center),
      land: landAt.get(plot)!,
      inferred: ['footprintCoverage', 'building:levels', 'occupancy'],
    });
  }
  const groups: Demand[][] = [];
  const streets = Object.values(city.roads)
    .filter((r) => r.roadClass !== 'service')
    .flatMap((r) => r.centerline.slice(1).map((b, i) => [r.centerline[i]!, b] as const));
  // TASK-523: the groups an item may join, found by key and by a 100 m grid of the members of
  // groups outside any block, then tested in creation order as a scan of every group would.
  const streetIndex = new Flatbush(Math.max(1, streets.length));
  for (const [a, b] of streets)
    streetIndex.add(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y));
  if (!streets.length) streetIndex.add(Infinity, Infinity, Infinity, Infinity);
  streetIndex.finish();
  const crossesStreet = (p: Vec2, q: Vec2) =>
    streets.length > 0 &&
    streetIndex
      .search(Math.min(p.x, q.x), Math.min(p.y, q.y), Math.max(p.x, q.x), Math.max(p.y, q.y))
      .some((i) => segmentsIntersect(p, q, streets[i]![0], streets[i]![1]));
  const byBlock = new Map<string, number>();
  const byLand = new Map<string, number[]>();
  const cellM = 100;
  const grid = new Map<string, number[]>();
  const cellKey = (x: number, y: number) => `${x},${y}`;
  const addMember = (g: number, item: Demand) => {
    if (groups[g]![0]!.block >= 0) return;
    const key = cellKey(Math.floor(item.center.x / cellM), Math.floor(item.center.y / cellM));
    const list = grid.get(key);
    if (list) {
      if (list.at(-1) !== g) list.push(g);
    } else grid.set(key, [g]);
  };
  const candidates = (item: Demand): number[] => {
    if (item.block >= 0) {
      const g = byBlock.get(`${item.use}|${item.block}`);
      return g === undefined ? [] : [g];
    }
    const found = new Set<number>(
      item.land === undefined ? [] : (byLand.get(`${item.use}|${item.land}`) ?? []),
    );
    const cx = Math.floor(item.center.x / cellM),
      cy = Math.floor(item.center.y / cellM);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const g of grid.get(cellKey(cx + dx, cy + dy)) ?? []) found.add(g);
    return [...found].sort((a, b) => a - b);
  };
  for (const item of demand) {
    if (demandArea && !pointInPolygon(item.center, demandArea)) continue;
    const groupAt = candidates(item).find((index) => {
      const g = groups[index]!;
      return (
        g[0]!.use === item.use &&
        (item.block >= 0
          ? g[0]!.block === item.block
          : g[0]!.block < 0 &&
            ((item.land !== undefined && item.land === g[0]!.land) ||
              g.some(
                (other) =>
                  Math.hypot(item.center.x - other.center.x, item.center.y - other.center.y) <
                    100 && !crossesStreet(item.center, other.center),
              )))
      );
    });
    if (groupAt !== undefined) {
      groups[groupAt]!.push(item);
      addMember(groupAt, item);
      continue;
    }
    const g = groups.length;
    groups.push([item]);
    if (item.block >= 0) byBlock.set(`${item.use}|${item.block}`, g);
    else if (item.land !== undefined) {
      const key = `${item.use}|${item.land}`;
      byLand.set(key, [...(byLand.get(key) ?? []), g]);
    }
    addMember(g, item);
  }
  const motorwayLinks = bounds.ring
    ? new Set(data.way.filter(({ tag }) => tag.highway === 'motorway_link').map(({ id }) => id))
    : undefined;
  const connector = buildingConnector(city, compiled, motorwayLinks);
  for (const group of groups) {
    const first = group[0]!;
    const total = group.reduce((sum, item) => sum + item.count, 0);
    const count = Math.round(total);
    if (count === 0) continue;
    let center = {
      x: group.reduce((s, d) => s + d.center.x * d.count, 0) / total,
      y: group.reduce((s, d) => s + d.center.y * d.count, 0) / total,
    };
    // TASK-198: a group along a concave polygon edge can centre outside the ring.
    if (bounds.ring && !contains(bounds, center))
      center = group.reduce((a, b) => (b.count > a.count ? b : a)).center;
    const entry = connector(center);
    if (!entry) continue;
    const kind: Place['kind'] =
      first.use === 'residential' ? 'residential' : first.use === 'retail' ? 'retail' : 'work';
    const shape: Place['shape'] =
      first.block >= 0
        ? { kind: 'polygon', ring: blocks[first.block]! }
        : group.length === 1
          ? { kind: 'polygon', ring: first.ring }
          : { kind: 'point', pos: center };
    const place = addPlace(
      city,
      kind,
      kind === 'residential'
        ? 'Homes'
        : first.use === 'industrial'
          ? 'Industry'
          : kind === 'retail'
            ? 'Shops'
            : 'Workplaces',
      shape,
      {
        source: 'osm',
        osmIds: [...new Set(group.map((d) => d.id))].sort((a, b) => a - b),
        inferred: [
          ...new Set(group.flatMap((d) => d.inferred)),
          'population',
          'jobs',
          'blockAggregation',
          'connectedLane',
        ],
      },
    );
    place.population = kind === 'residential' ? count : 0;
    place.jobs = kind === 'residential' ? 0 : count;
    place.connectors.push({ id: allocateId(city, 'c'), ...entry });
  }
}
