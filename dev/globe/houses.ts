// Prototype (not for main): the buildings that a block of near detail reads, those of them that it draws,
// and the lamps that give way to them. No DOM.
import Flatbush from 'flatbush';
import { distance, preparePolygon } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import type { StreetLamp } from '../../src/render/street';
import type { ContextAreaFeature } from '../../src/schema/city';
import { intoOwn, type PartPlace } from './near-part';
import { toLocal, type TileFrame } from './overture';
import { middleOf, quarterAt } from './quarters';
import { boxOf, type Box, type Limits } from './units';

/** The buildings on the ground that a block reads. */
const housesOn = (
  frame: TileFrame,
  read: Box,
  ...lists: readonly (readonly ContextAreaFeature[])[]
) => {
  const from = toLocal(frame, [read[0], read[1]]),
    to = toLocal(frame, [read[2], read[3]]);
  return lists.flat().filter((feature) => {
    const box = boxOf(feature.rings[0]!);
    return box.maxX >= from.x && box.minX <= to.x && box.maxY >= from.y && box.minY <= to.y;
  });
};

export interface Houses {
  /** Those the block reads, in its own frame: the tile's own first, then those beside it. */
  all: ContextAreaFeature[];
  /** The refs of those beside the tile. */
  beside: ReadonlySet<string | undefined>;
  /** The refs of those the block draws, as many as there are. */
  drawn: ReadonlySet<string | undefined>;
  count: number;
}

/** `buildings`: the tile's own, and those `beside` it, all in the tile's frame. */
export function housesOf(
  frame: TileFrame,
  read: Box,
  place: PartPlace,
  buildings: readonly ContextAreaFeature[],
  beside: readonly ContextAreaFeature[],
  quarter?: number,
): Houses {
  const toOwn = intoOwn(place);
  const move = (rings: Vec2[][]) => rings.map((ring) => ring.map(toOwn));
  const mine = buildings.filter(
    (feature) => quarter === undefined || quarterAt(middleOf(feature)) === quarter,
  );
  return {
    all: housesOn(frame, read, buildings, beside).map((feature) => ({
      ...feature,
      rings: move(feature.rings),
      ...(feature.parts && {
        parts: feature.parts.map((part) => ({ ...part, rings: move(part.rings) })),
      }),
    })),
    beside: new Set(beside.map(({ ref }) => ref)),
    drawn: new Set(mine.map(({ ref }) => ref)),
    count: mine.length,
  };
}

/** So far from a house and from a tree the app puts up a lamp, metres (src/render/street.ts
 * `placeStreetParts`). */
const LAMP_TO_HOUSE_M = 0.15;
const LAMP_TO_TREE_M = 8;

/** Whether a line passes a place at less than `by`, reckoned as the app does. */
const passes = (line: readonly Vec2[], p: Vec2, by: number) =>
  line.some((b, i) => {
    if (!i) return false;
    const a = line[i - 1]!;
    const dx = b.x - a.x,
      dy = b.y - a.y,
      length = Math.hypot(dx, dy);
    if (!length) return false;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length ** 2));
    return distance(p, { x: a.x + t * dx, y: a.y + t * dy }) < by;
  });

/** Whether one of the things whose boxes these are holds a test, of those within `by` of a place. */
function indexOf(boxes: readonly Limits[]) {
  if (!boxes.length) return () => false;
  const index = new Flatbush(boxes.length);
  for (const { minX, minY, maxX, maxY } of boxes) index.add(minX, minY, maxX, maxY);
  index.finish();
  return (p: Vec2, by: number, holds: (i: number) => boolean) =>
    index.search(p.x - by, p.y - by, p.x + by, p.y + by).some(holds);
}

/** Of lamps that were placed as if there were neither houses nor trees, those that the app leaves where
 * there are: a lamp of its own gives way to both, a mapped one to nothing. Each is judged by itself, since
 * the app's own lamps do not mind each other. */
export function lampsLeft(
  lamps: readonly StreetLamp[],
  houses: readonly ContextAreaFeature[],
  trees: readonly { pos: Vec2 }[],
): StreetLamp[] {
  const houseBoxes = indexOf(houses.map(({ rings }) => boxOf(rings[0]!)));
  const treePlaces = indexOf(trees.map(({ pos }) => boxOf([pos])));
  const tests = new Map<readonly Vec2[], (p: Vec2) => boolean>();
  const within = (p: Vec2, ring: readonly Vec2[]) => {
    let test = tests.get(ring);
    if (!test) tests.set(ring, (test = preparePolygon(ring)));
    return test(p);
  };
  const byHouse = (p: Vec2) =>
    houseBoxes(p, LAMP_TO_HOUSE_M, (i) => {
      const { rings } = houses[i]!;
      return (
        rings.some((ring) => passes(ring, p, LAMP_TO_HOUSE_M)) ||
        (within(p, rings[0]!) && !rings.slice(1).some((hole) => within(p, hole)))
      );
    });
  const byTree = (p: Vec2) =>
    treePlaces(p, LAMP_TO_TREE_M, (i) => distance(p, trees[i]!.pos) < LAMP_TO_TREE_M);
  return lamps.filter(({ source, pos }) => source === 'osm' || !(byHouse(pos) || byTree(pos)));
}
