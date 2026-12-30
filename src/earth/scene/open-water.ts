/** Water over the edge of a piece: it has no bank where the piece is cut. */
import type { Vec2 } from '../../geo/vec2';
import type { ContextFeature } from '../../schema/city';

export interface Extent {
  min: Vec2;
  max: Vec2;
}

/** Corners this near the edge lie on it, metres: the importer cuts at the next tenth inside. */
const ON_M = 0.15;

/** The features with their water going on straight over the edge they were cut at, for `farM`. */
export function overTheEdge(
  features: readonly ContextFeature[],
  { min, max }: Extent,
  farM: number,
): ContextFeature[] {
  /** The sides a point lies on, a bit each. */
  const sides = ({ x, y }: Vec2) =>
    (Math.abs(x - min.x) < ON_M ? 1 : 0) |
    (Math.abs(x - max.x) < ON_M ? 2 : 0) |
    (Math.abs(y - min.y) < ON_M ? 4 : 0) |
    (Math.abs(y - max.y) < ON_M ? 8 : 0);
  const out = (p: Vec2, on: number): Vec2 => ({
    x: p.x + (on & 1 ? -farM : on & 2 ? farM : 0),
    y: p.y + (on & 4 ? -farM : on & 8 ? farM : 0),
  });
  const ringOut = (ring: readonly Vec2[]) => {
    const closed = ring.length > 1 && same(ring[0]!, ring.at(-1)!);
    const corners = closed ? ring.slice(0, -1) : [...ring];
    const on = corners.map(sides);
    if (!on.some(Boolean)) return [...ring];
    const n = corners.length;
    const moved = corners.flatMap((p, i) => {
      const before = on[i]! & on[(i + n - 1) % n]!,
        after = on[i]! & on[(i + 1) % n]!;
      // The shore meets the edge here: it stays as it is up to it, and the cut goes out.
      if (before && after) return [out(p, on[i]!)];
      if (after) return [p, out(p, after)];
      if (before) return [out(p, before), p];
      return [p];
    });
    return closed ? [...moved, moved[0]!] : moved;
  };
  return features.map((feature) => {
    if (feature.kind === 'area' && feature.class === 'water')
      return { ...feature, rings: feature.rings.map(ringOut) };
    if (feature.kind === 'line' && feature.class === 'waterway') {
      const first = feature.line[0]!,
        last = feature.line.at(-1)!;
      const line = [...feature.line];
      if (sides(first)) line.unshift(out(first, sides(first)));
      if (sides(last)) line.push(out(last, sides(last)));
      return { ...feature, line };
    }
    return feature;
  });
}
const same = (a: Vec2, b: Vec2) => a.x === b.x && a.y === b.y;
