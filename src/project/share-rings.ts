import type { Vec2 } from '../geo/vec2';
import type { City } from '../schema';

const sameRing = (a: readonly Vec2[], b: readonly Vec2[]) =>
  a.length === b.length && a.every((p, i) => p.x === b[i]!.x && p.y === b[i]!.y);

/**
 * TASK-523: a parking facility's `exclusions` are copies of the building rings beside it (the
 * importer's obstacles), often several facilities' copies of one building. Opening a place lets
 * equal rings share one array, the context building's where there is one: Lübeck and
 * surroundings' 1.9 million exclusion points are nearly all such copies. The document is
 * unchanged (the rings are equal), only held once; nothing edits a ring in place.
 */
export function shareExclusionRings(city: City): void {
  const facilities = Object.values(city.parking ?? {}).filter((f) => f.exclusions?.length);
  if (!facilities.length) return;
  const rings = new Map<string, Vec2[][]>();
  const keyOf = (ring: readonly Vec2[]) => {
    const a = ring[0],
      b = ring[ring.length >> 1];
    return `${ring.length}:${a?.x}:${a?.y}:${b?.x}:${b?.y}`;
  };
  const share = (ring: Vec2[]) => {
    const key = keyOf(ring);
    const same = rings.get(key);
    const found = same?.find((other) => sameRing(other, ring));
    if (found) return found;
    if (same) same.push(ring);
    else rings.set(key, [ring]);
    return ring;
  };
  for (const feature of city.context?.features ?? [])
    if (feature.kind === 'area' && feature.class === 'building') share(feature.rings[0]!);
  for (const facility of facilities) facility.exclusions = facility.exclusions!.map(share);
}
