// Prototype (not for main): where a tile's edge cuts a wood, the wood goes on. The app plants an area
// up to its outline as to a wood's real margin: no crown reaches over it, and a row of shrubs stands
// behind it. Along the edge of a tile that shows as a thin dark line through the wood.
import type { Vec2 } from '../../src/geo/vec2';
import { landCoverOf } from '../../src/render/land-cover';
import type { ContextFeature } from '../../src/schema';

/** So far past the edge the outline goes, metres: more than the widest crown and the shrubs' row. */
const PAST_M = 8;
/** An outline's point is on the edge within this, metres: the importer lays the tile out by its own
 * projection. */
const ON_EDGE_M = 0.5;

const plus = (p: Vec2, q: Vec2): Vec2 => ({ x: p.x + q.x, y: p.y + q.y });

/** A closed ring whose sides on the tile's edge lie `PAST_M` past it; the same ring if it has none.
 * What it has inside the tile stays where it is: a side's ends are kept, and joined to the new side. */
function ringPastEdge(ring: Vec2[], toTile: (p: Vec2) => Vec2, half: number): Vec2[] {
  const points = ring.slice(0, -1);
  const past = (value: number) =>
    Math.abs(value) > half - ON_EDGE_M ? Math.sign(value) * PAST_M : 0;
  const on = points.map((p) => {
    const { x, y } = toTile(p);
    return { x: past(x), y: past(y) };
  });
  /** How far the side from a point to the next one goes out, if it is on the edge. */
  const sides = on.map((a, i): Vec2 | undefined => {
    const b = on[(i + 1) % on.length]!;
    if (a.x && a.x === b.x) return { x: a.x, y: 0 };
    return a.y && a.y === b.y ? { x: 0, y: a.y } : undefined;
  });
  if (!sides.some(Boolean)) return ring;
  const grown = points.flatMap((p, i) => {
    const before = sides.at(i - 1),
      after = sides[i];
    if (!before || !after) return [before && plus(p, before), p, after && plus(p, after)];
    // Along one side, or round the tile's corner.
    const straight = before.x === after.x && before.y === after.y;
    return [plus(p, straight ? after : plus(before, after))];
  });
  const kept = grown.filter((p) => p !== undefined);
  return [...kept, kept[0]!];
}

/** The features with each planted area that ends at the tile's edge drawn on past it, for the app to
 * plant without a margin there. Rows are left as they are: they go by the outline, as those that are
 * drawn on the ground do. `half`: of the tile's side, in the frame that `toTile` leads to, whose
 * directions are the features' own. */
export function plantedPastEdge(
  features: readonly ContextFeature[],
  toTile: (p: Vec2) => Vec2,
  half: number,
): ContextFeature[] {
  return features.map((feature) => {
    // An allotment site's plots are laid out within its outline.
    if (feature.kind !== 'area' || feature.sub === 'allotments') return feature;
    const type = landCoverOf(feature)?.type;
    if ((!type?.cover && !type?.edge) || type.cover?.kind === 'rows') return feature;
    const outline = feature.rings[0]!;
    const ring = ringPastEdge(outline, toTile, half);
    if (ring === outline) return feature;
    const grown = { ...feature, rings: [ring, ...feature.rings.slice(1)] };
    // What grows on a field goes by its outline.
    return landCoverOf(grown)?.type === type ? grown : feature;
  });
}
