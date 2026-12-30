// Prototype (not for main): where a tile's edge cuts a wood, the wood goes on. The app plants an area
// up to its outline as to a wood's real margin: no crown reaches over it, and a row of shrubs stands
// behind it. Along the edge of a tile that shows as a thin dark line through the wood.
//
// A tile is imported with a margin of its neighbours' ground (seams.ts). Of large areas it has only what
// lies in the tile, cut at the edge: those are drawn on past it here. Small ones and strips come whole
// and reach past the edge by themselves; they are left as they are. What is planted in the margin is
// the neighbour's, and is not to cost the tile a tree.
import type { Vec2 } from '../../src/geo/vec2';
import type { CompiledCity } from '../../src/network';
import type { CStrip } from '../../src/network/types';
import { landCoverOf } from '../../src/render/land-cover';
import type { CityGeometry } from '../../src/render/types';
import { placeTreesParts } from '../../src/render/vegetation';
import type { ContextFeature } from '../../src/schema';
import { MOST_M } from './units';

/** So far past the edge the outline goes, metres: more than the widest crown and the shrubs' row. */
const PAST_M = 8;
/** An outline's point is on the edge within this, metres: the importer lays the tile out by its own
 * projection. */
const ON_EDGE_M = 0.5;
/** The bands in which nothing is planted go to here, metres from the tile's middle: past all that a tile
 * reads. */
const BAND_TO_M = 2 * MOST_M;

const plus = (p: Vec2, q: Vec2): Vec2 => ({ x: p.x + q.x, y: p.y + q.y });
const rectangle = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
  { x: x0, y: y0 },
];
const areaOf = (ring: readonly Vec2[]) =>
  Math.abs(ring.slice(1).reduce((sum, q, i) => sum + ring[i]!.x * q.y - ring[i]!.y * q.x, 0) / 2);

/** A closed ring whose sides on the tile's edge lie `PAST_M` past it; the same ring if it has none.
 * What it has inside the tile stays where it is: a side's ends are kept, and joined to the new side. */
function ringPastEdge(ring: Vec2[], toTile: (p: Vec2) => Vec2, half: number): Vec2[] {
  const points = ring.slice(0, -1);
  const past = (value: number) =>
    Math.abs(Math.abs(value) - half) < ON_EDGE_M ? Math.sign(value) * PAST_M : 0;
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

/** What of a ring that is not closed lies within a square round the middle: as the importer's `clip`, which
 * this half of a near detail is to do without (near-local.ts), and against which a test holds it. */
export function within(ring: readonly Vec2[], half: number): Vec2[] {
  let kept = [...ring];
  for (const axis of ['x', 'y'] as const)
    for (const side of [-1, 1]) {
      const edge = side * half;
      const isIn = (p: Vec2) => (side < 0 ? p[axis] >= edge : p[axis] <= edge);
      kept = kept.flatMap((a, i) => {
        const b = kept[(i + 1) % kept.length]!;
        const own = isIn(a) ? [a] : [];
        if (isIn(a) === isIn(b)) return own;
        const t = (edge - a[axis]) / (b[axis] - a[axis]);
        return [...own, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }];
      });
    }
  return kept;
}

/** How much of an area lies past the edge, square metres. */
function areaPastEdge(rings: readonly Vec2[][], toTile: (p: Vec2) => Vec2, half: number) {
  const [outer, ...holes] = rings.map((ring) => {
    const own = ring.map(toTile),
      inside = within(own.slice(0, -1), half);
    return areaOf(own) - (inside.length ? areaOf([...inside, inside[0]!]) : 0);
  });
  return Math.max(0, outer! - holes.reduce((sum, hole) => sum + hole, 0));
}

/** The features with each planted area that ends at the tile's edge drawn on past it, for the app to
 * plant without a margin there. Rows are left as they are: they go by the outline, as those that are
 * drawn on the ground do. `half`: of the tile's side, in the frame that `toTile` leads to, whose
 * directions are the features' own. `closed`: nothing can stand past the edge (`closedPastEdge`). */
export function plantedPastEdge(
  features: readonly ContextFeature[],
  toTile: (p: Vec2) => Vec2,
  half: number,
  closed = false,
): ContextFeature[] {
  return features.map((feature) => {
    // An allotment site's plots are laid out within its outline.
    if (feature.kind !== 'area' || feature.sub === 'allotments') return feature;
    const type = landCoverOf(feature)?.type;
    if ((!type?.cover && !type?.edge) || type.cover?.kind === 'rows') return feature;
    const outline = feature.rings[0]!;
    const ring = ringPastEdge(outline, toTile, half);
    const rings = [ring, ...feature.rings.slice(1)];
    // An area gets its trees by its size, and all of them come to stand inside the tile: a hole as large
    // as what lies past the edge, far from all of it, keeps their number.
    const lost = closed ? areaPastEdge(rings, toTile, half) : 0;
    if (lost > 0) {
      const side = Math.sqrt(lost);
      const far = Math.max(...ring.map(({ x }) => x)) + side;
      const { y } = ring[0]!;
      rings.push(rectangle(far, y, far + side, y + side));
    } else if (ring === outline) return feature;
    const grown = { ...feature, rings };
    // What grows on a field goes by its outline.
    return landCoverOf(grown)?.type === type ? grown : feature;
  });
}

/** The city with bands round the tile in which the app plants nothing, for the placement of trees
 * alone. They are kerbside parking to it: no tree of its own stands there, but a crown may hang over
 * it and a mapped tree may stand in it. */
function closedPastEdge(city: CompiledCity, toOwn: (p: Vec2) => Vec2, half: number): CompiledCity {
  const to = BAND_TO_M;
  const band = (...box: [number, number, number, number]) =>
    // Of a strip the placement reads the outline and nothing else.
    ({ polygon: rectangle(...box).map(toOwn) }) as CStrip;
  const bands = [
    band(-to, -to, -half, to),
    band(half, -to, to, to),
    band(-half, -to, half, -half),
    band(-half, half, half, to),
  ];
  return { ...city, strips: [...(city.strips ?? []), ...bands] };
}

/** The app's trees (`placeTreesParts`) up to the tile's edge, as if the woods went on past it. Some
 * stand past it: the caller leaves them out, since they are the neighbour's to plant. The app stops at
 * its most trees, and these count: where it does stop, it plants once more with nothing past the edge
 * but what stood there the first time, as mapped trees, which do not count. So the last woods are not
 * left short, and those at the edge stand no closer than elsewhere. A mapped tree goes before a street
 * tree, though: one within 8 m of a tree past the edge can be lost by it. `inTile`: which trees are the
 * tile's own, by the caller's rule. `listed`: the list as it is to be planted. */
export function* treesToEdge(
  city: CompiledCity,
  source: CityGeometry,
  toTile: (p: Vec2) => Vec2,
  toOwn: (p: Vec2) => Vec2,
  half: number,
  inTile: (p: Vec2) => boolean,
  listed = (features: ContextFeature[]) => features,
) {
  const { context } = source;
  if (!context) return yield* placeTreesParts(city, source);
  const planted = (features: ContextFeature[]) => ({
    ...source,
    context: { ...context, features: listed(features) },
  });
  const first = yield* placeTreesParts(
    city,
    planted(plantedPastEdge(context.features, toTile, half)),
  );
  const past = first.trees.filter(({ source, pos }) => source !== 'osm' && !inTile(pos));
  if (!first.capped || !past.length) return first;
  const beyond = past.map(({ pos, heightM, crownM, leafType }): ContextFeature => ({
    kind: 'point',
    class: 'tree',
    sub: leafType,
    pos,
    heightM,
    crownM,
  }));
  return yield* placeTreesParts(
    closedPastEdge(city, toOwn, half),
    planted([...plantedPastEdge(context.features, toTile, half, true), ...beyond]),
  );
}
