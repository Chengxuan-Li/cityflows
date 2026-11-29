import { booleanOpD, ClipType, FillRule } from 'clipper2-ts';
import { pointInPolygon, segmentDistance } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { City, ContextFeature, Place } from '../schema';

/**
 * TASK-389: an editable roundabout (a node with `roundabout`) reads as a ring round an island:
 * land-use and green areas are cut away under its ring and island (a disc to the ring's outer
 * edge), so an area mapped round the old, smaller ring of an imported roundabout no longer half
 * covers the island of a rebuilt one. Buildings, water and the rest are left as mapped. Without
 * roundabouts the features are returned as given.
 */
export function maskRoundaboutIslands(
  features: readonly ContextFeature[],
  city: { nodes?: City['nodes']; roads?: City['roads'] },
): readonly ContextFeature[] {
  const discs = roundaboutDiscs(city);
  if (!discs.length) return features;
  // A compact ring (built under 20 m, TASK-389 phase 3) has a mountable apron round its island:
  // a band of setts inside the carriageway.
  const aprons: ContextFeature[] = Object.values(city.nodes ?? {}).flatMap((node) => {
    const record = node.roundabout;
    if (!record?.restore || record.radiusM >= 20) return [];
    const ring = city.roads?.[record.ringRoads[0]!];
    const inner =
      record.radiusM - (ring ? ring.lanes.reduce((sum, lane) => sum + lane.widthM, 0) / 2 : 1.75);
    const circle = (r: number) =>
      Array.from({ length: 48 }, (_, i): Vec2 => ({
        x: node.pos.x + r * Math.cos((i * Math.PI) / 24),
        y: node.pos.y + r * Math.sin((i * Math.PI) / 24),
      }));
    return [
      {
        kind: 'area',
        class: 'landuse',
        sub: 'apron',
        rings: [circle(inner + 0.1), circle(inner - APRON_M).reverse()],
      },
    ];
  });
  const bounds = discs.map((disc) => {
    const xs = disc.map((p) => p.x),
      ys = disc.map((p) => p.y);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const;
  });
  // Trees and lamps standing on a ring road, its apron or a leg go: points within a road's half
  // width plus a metre of its centreline (TASK-389 phase 3).
  const paved = Object.values(city.nodes ?? {}).flatMap((node) => {
    const record = node.roundabout;
    if (!record) return [];
    const ringIds = new Set(record.ringRoads);
    const ringNodes = new Set(record.ringRoads.map((id) => city.roads?.[id]?.from));
    return Object.values(city.roads ?? {}).filter(
      (road) => ringIds.has(road.id) || ringNodes.has(road.from) || ringNodes.has(road.to),
    );
  });
  const ringRoads = new Set(
    Object.values(city.nodes ?? {}).flatMap((node) => node.roundabout?.ringRoads ?? []),
  );
  const reaches = paved.map(
    (road) =>
      road.lanes.reduce((sum, lane) => sum + lane.widthM, 0) / 2 +
      Math.abs(road.lateralOffsetM) +
      (ringRoads.has(road.id) ? APRON_M : 0) +
      1,
  );
  const onRoad = (p: Vec2) =>
    paved.some((road, k) =>
      road.centerline.some(
        (q, i) => i > 0 && segmentDistance(p, road.centerline[i - 1]!, q) < reaches[k]!,
      ),
    );
  const kept = maskedLand(features, discs, bounds).filter(
    (feature) => feature.kind !== 'point' || !onRoad(feature.pos),
  );
  return [...kept, ...aprons];
}

/** A compact roundabout's apron width. */
const APRON_M = 4;

function maskedLand(
  features: readonly ContextFeature[],
  discs: Vec2[][],
  bounds: (readonly [number, number, number, number])[],
): ContextFeature[] {
  return features.flatMap((feature): ContextFeature[] => {
    if (feature.kind !== 'area' || (feature.class !== 'landuse' && feature.class !== 'green'))
      return [feature];
    const outer = feature.rings[0]!;
    const hit = bounds.some(
      ([minX, minY, maxX, maxY]) =>
        outer.some((p) => p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY) ||
        pointInPolygon({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 }, [...outer, outer[0]!]),
    );
    if (!hit) return [feature];
    const paths = booleanOpD(ClipType.Difference, feature.rings, discs, FillRule.EvenOdd, 5);
    const area = (ring: readonly Vec2[]) =>
      ring.reduce((sum, p, i) => {
        const q = ring[(i + 1) % ring.length]!;
        return sum + p.x * q.y - q.x * p.y;
      }, 0);
    const outers = paths.filter((path) => area(path) > 0);
    const holes = paths.filter((path) => area(path) <= 0);
    return outers.map((ring) => ({
      ...feature,
      rings: [ring, ...holes.filter((hole) => pointInPolygon(hole[0]!, [...ring, ring[0]!]))],
    }));
  });
}

/** `source` with its context masked under roundabout islands (the same object without any). */
export function withRoundaboutIslands<
  T extends {
    nodes?: City['nodes'];
    roads?: City['roads'];
    context?: City['context'];
    places?: City['places'];
  },
>(source: T): T {
  const features = source.context?.features ?? [];
  const masked = maskRoundaboutIslands(features, source);
  if (masked === features) return source;
  const discs = roundaboutDiscs(source);
  return {
    ...source,
    context: { ...source.context, features: [...masked] },
    ...(source.places && {
      places: Object.fromEntries(
        Object.entries(source.places).map(([id, place]) => [
          id,
          { ...place, shape: maskPlaceShape(place.shape, discs) },
        ]),
      ),
    }),
  };
}

/** TASK-389: the discs (ring and island) of a city's editable roundabouts. */
export function roundaboutDiscs(city: { nodes?: City['nodes']; roads?: City['roads'] }): Vec2[][] {
  return Object.values(city.nodes ?? {}).flatMap((node) => {
    if (!node.roundabout) return [];
    const ring = city.roads?.[node.roundabout.ringRoads[0]!];
    const halfWidth = ring ? ring.lanes.reduce((sum, lane) => sum + lane.widthM, 0) / 2 : 2;
    const r = node.roundabout.radiusM + halfWidth;
    return [
      Array.from({ length: 48 }, (_, i): Vec2 => ({
        x: node.pos.x + r * Math.cos((i * Math.PI) / 24),
        y: node.pos.y + r * Math.sin((i * Math.PI) / 24),
      })),
    ];
  });
}

/**
 * TASK-389: a place's polygon with roundabout discs cut out, as one ring (a hole is joined to
 * the outline by a seam of zero width, which both renderers fill as a hole); the largest piece
 * where the cut splits it. Points and untouched polygons are returned as they are.
 */
export function maskPlaceShape(shape: Place['shape'], discs: readonly Vec2[][]): Place['shape'] {
  if (shape.kind !== 'polygon' || !discs.length) return shape;
  const ring = shape.ring;
  const xs = ring.map((p) => p.x),
    ys = ring.map((p) => p.y);
  const [minX, maxX, minY, maxY] = [
    Math.min(...xs),
    Math.max(...xs),
    Math.min(...ys),
    Math.max(...ys),
  ];
  const touched = discs.filter((disc) =>
    disc.some((p) => p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY),
  );
  if (!touched.length) return shape;
  const paths = booleanOpD(ClipType.Difference, [ring], touched, FillRule.EvenOdd, 5);
  const area = (r: readonly Vec2[]) =>
    r.reduce(
      (sum, p, i) => sum + p.x * r[(i + 1) % r.length]!.y - r[(i + 1) % r.length]!.x * p.y,
      0,
    ) / 2;
  const outers = paths.filter((p) => area(p) > 0).sort((a, b) => area(b) - area(a));
  if (!outers.length) return { kind: 'point', pos: ring[0]! };
  let outer: Vec2[] = [...outers[0]!];
  for (const hole of paths.filter((p) => area(p) <= 0)) {
    if (!pointInPolygon(hole[0]!, [...outer, outer[0]!])) continue;
    let best = { i: 0, j: 0, d: Infinity };
    for (const [i, p] of outer.entries())
      for (const [j, q] of hole.entries()) {
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        if (d < best.d) best = { i, j, d };
      }
    const around = [...hole.slice(best.j), ...hole.slice(0, best.j), hole[best.j]!];
    outer = [...outer.slice(0, best.i + 1), ...around, ...outer.slice(best.i)];
  }
  return { kind: 'polygon', ring: outer };
}
