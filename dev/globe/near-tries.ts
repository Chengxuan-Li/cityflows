// Prototype (not for main): how much work the trees of an area of the land are at most, for the limits of a
// summary (near-limits.ts `MOST_LAND_TRIES`). The app (src/render/vegetation.ts `placeCover`) tries places for
// them until there are enough, and in a wood that lies over another it hardly finds any.
import { coverAxis, landCoverOf } from '../../src/render/land-cover';
import type { Vec2 } from '../../src/geo/vec2';
import type { ContextFeature } from '../../src/schema/city';
import { polylineLength } from '../../src/geo/polyline';
import { boxOf } from './units';

/** Its `treeCap`, and how often it tries for each tree that there is to be. */
export const MOST_TREES = 60_000,
  A_TREE = 40;
/** What a try takes but for the corners of its area, in corners: that much is looked up near it. */
const A_TRY = 200;

const areaOf = (ring: readonly Vec2[]) => {
  let twice = 0;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    twice += a.x * b.y - b.x * a.y;
  });
  return Math.abs(twice) / 2;
};
/** The corners that all tries in an area are held against, together. */
export function triesOf(
  feature: Pick<ContextFeature & { kind: 'area' }, 'class' | 'sub' | 'rings'>,
) {
  const type = landCoverOf(feature)?.type;
  if (!type?.cover && !type?.edge) return 0;
  const { cover, edge } = type,
    { rings } = feature,
    outer = rings[0]!;
  const corners = rings.reduce((sum, { length }) => sum + length, 0);
  let tries = 0;
  if (cover?.kind === 'rows') {
    const angle = coverAxis(outer),
      [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const turned = outer.map(({ x, y }) => ({ x: x * cos + y * sin, y: y * cos - x * sin }));
    const { minX, minY, maxX, maxY } = boxOf(turned);
    tries = ((maxX - minX) * (maxY - minY)) / (cover.rowM * cover.alongM);
  } else if (cover) tries = Math.min(MOST_TREES, areaOf(outer) / cover.m2) * A_TREE;
  // On either side of the margin, and first a place on it: its outline is gone through three times.
  const margin = edge ? (2 * polylineLength(outer)) / edge.spacingM : 0;
  return tries * (corners + A_TRY) + margin * (3 * corners + A_TRY);
}
