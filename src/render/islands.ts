import { booleanOpD, ClipType, FillRule } from 'clipper2-ts';
import { pointInPolygon } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { City, ContextFeature } from '../schema';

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
  const discs = Object.values(city.nodes ?? {}).flatMap((node) => {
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
  if (!discs.length) return features;
  // A compact ring (built under 20 m, TASK-389 phase 3) has a mountable apron round its island:
  // a paved band inside the carriageway, drawn as paving.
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
        class: 'parking',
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
  return [...maskedLand(features, discs, bounds), ...aprons];
}

/** A compact roundabout's apron width. */
const APRON_M = 1.5;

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
  T extends { nodes?: City['nodes']; roads?: City['roads']; context?: City['context'] },
>(source: T): T {
  const features = source.context?.features ?? [];
  const masked = maskRoundaboutIslands(features, source);
  return masked === features
    ? source
    : { ...source, context: { ...source.context, features: [...masked] } };
}
