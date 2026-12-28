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

/** The features with each planted area that ends at the tile's edge drawn on past it. The trees placed
 * there are the neighbour's to plant: the caller leaves out what stands past the edge. `half`: of the
 * tile's side, in the frame that `toTile` leads to, whose directions are the features' own. */
export function plantedPastEdge(
  features: readonly ContextFeature[],
  toTile: (p: Vec2) => Vec2,
  half: number,
): ContextFeature[] {
  const past = (value: number) =>
    Math.abs(value) > half - ON_EDGE_M ? Math.sign(value) * PAST_M : 0;
  return features.map((feature) => {
    // An allotment site's plots are laid out within its outline.
    if (feature.kind !== 'area' || feature.sub === 'allotments') return feature;
    const type = landCoverOf(feature)?.type;
    // Rows go by the outline, as those that are drawn on the ground do.
    if ((!type?.cover && !type?.edge) || type.cover?.kind === 'rows') return feature;
    let moved = false;
    const rings = feature.rings.map((ring) =>
      ring.map((p) => {
        const at = toTile(p);
        const x = past(at.x),
          y = past(at.y);
        if (!x && !y) return p;
        moved = true;
        return { x: p.x + x, y: p.y + y };
      }),
    );
    const grown = { ...feature, rings };
    // What grows on a field goes by its outline.
    return moved && landCoverOf(grown)?.type === type ? grown : feature;
  });
}
