// Prototype (not for main): the buildings that a block of near detail reads, and those of them that it
// draws. No DOM, no three.js.
import type { Vec2 } from '../../src/geo/vec2';
import type { ContextAreaFeature } from '../../src/schema/city';
import { intoOwn, type PartPlace } from './near-part';
import { toLocal, type TileFrame } from './overture';
import { middleOf, quarterAt } from './quarters';
import { boxOf, type Box } from './units';

/** The buildings on the ground that a block reads. */
export const housesOn = (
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
