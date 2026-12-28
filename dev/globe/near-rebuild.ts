// Prototype (not for main): what an edit rebuilds of a tile's near detail (job-detail.ts): the blocks
// that have a building that is drawn otherwise, and in them the layers such a building feeds. No DOM,
// no three.js.
import type { Pick as Picked } from './assemble';
import type { DetailLayer } from './detail';
import { tilesRound, type TileFrame } from './overture';
import { touches } from './patches';
import { quarterAt } from './quarters';
import { changedBy, drawnBy, reachOf, usesOf, type Uses } from './rebuild';
import type { Ruling } from './sheets';
import { generatorsOf } from './stored';

/** What a near detail was built by: a record for each of its blocks (the tile, or its quarters by
 * their number), of the buildings it draws, and one of the buildings beside the tile that it reads. */
export interface NearUses {
  blocks: Uses[];
  beside: Uses;
}

/** What of it is to be built anew. */
export interface NearEdit {
  layers: DetailLayer[];
  blocks: number[];
}

/** The block that draws a building: that of the middle of its box (quarters.ts `middleOf`). */
const blockOf = ({ box: [x0, y0, x1, y1] }: Pick<Picked, 'box'>, blocks: number) =>
  blocks === 1 ? 0 : quarterAt({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 });

/** The patches that touch the tile itself: of the others only the buildings beside it are drawn by. */
const ownOf = ({ tile }: TileFrame, { sheets, patches = [] }: Ruling): Ruling => ({
  sheets,
  patches: patches.filter((patch) => touches(patch, tile)),
});

/** The patches of buildings the tile does not draw: those beside it may be drawn by them. */
const besideOf = (picks: readonly Picked[], { sheets, patches = [] }: Ruling): Ruling => {
  const mine = new Set(picks.map(({ ref }) => ref.replace(/#\d+$/, '')));
  return { sheets, patches: patches.filter(({ ref }) => !mine.has(ref)) };
};

/** `ruling`: as the job has it (`DetailJob`), its sheets as they hold at `N`. */
export function nearUses(
  frame: TileFrame,
  picks: readonly Picked[],
  beside: readonly Picked[],
  ruling: Ruling,
  quartered: boolean,
): NearUses {
  const generators = generatorsOf('N'),
    own = ownOf(frame, ruling),
    count = quartered ? 4 : 1;
  return {
    blocks: Array.from({ length: count }, (_, block) =>
      usesOf(
        frame,
        picks.filter((pick) => blockOf(pick, count) === block),
        own,
        generators,
      ),
    ),
    beside: usesOf(frame, beside, besideOf(picks, ruling), generators, tilesRound(frame.tile)),
  };
}

/** What the rules and patches of `now` change of a near detail; undefined for nothing. `counts`: what
 * it is known to have (`DetailStats`). `picks`: the tile's own buildings. `was`: what a block draws its
 * buildings by. Both rulings as `nearUses` takes them.
 *
 * A building feeds the layer `buildings`, with its colours, which are in the mesh there. Its height and
 * its roof feed two more: footbridges and covered ways (`bridges`) end at a building that is as high as
 * their deck, and get no roof under one; masts, cranes and antennas (`decor`) stand on its roof. Those
 * may read a building of another block, or beside the tile. Nothing else reads more of a building than
 * its outline, which no rule and no patch changes. */
export function nearEdit(
  frame: TileFrame,
  { uses, counts }: { uses: NearUses; counts: Record<string, number> },
  picks: readonly Picked[],
  was: (block: number) => Ruling | undefined,
  now: Ruling,
): NearEdit | undefined {
  const { tile } = frame,
    own = ownOf(frame, now),
    count = uses.blocks.length;
  const layers = new Set<DetailLayer>(),
    blocks = new Set<number>();
  let reshaped = false;
  uses.blocks.forEach((record, block) => {
    if (reachOf(record, tile, own) === 'none') return;
    const mine = picks.filter((pick) => blockOf(pick, count) === block);
    const old = was(block);
    const [before, after] = [
      old && drawnBy(frame, mine, ownOf(frame, old)),
      drawnBy(frame, mine, own),
    ];
    if (before && !changedBy(before, after, true).length) return;
    reshaped ||= !before || changedBy(before, after).length > 0;
    layers.add('buildings');
    blocks.add(block);
  });
  const beside = reachOf(uses.beside, tile, besideOf(picks, now), tilesRound(tile));
  if (reshaped || beside === 'object' || beside === 'tile') {
    const tops = (['bridges', 'decor'] as const).filter(
      (name) => counts[name === 'bridges' ? 'footbridges' : 'structures'],
    );
    for (const name of tops) layers.add(name);
    if (tops.length) for (let block = 0; block < count; block++) blocks.add(block);
  }
  return blocks.size ? { layers: [...layers], blocks: [...blocks] } : undefined;
}
