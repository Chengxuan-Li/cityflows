// Prototype (not for main): what an edit rebuilds of a tile's near detail (job-detail.ts): the blocks
// that have a building that is drawn otherwise, and in them the layers such a building feeds. No DOM,
// no three.js.
import type { Pick as Picked } from './assemble';
import type { DetailLayer, DetailPart } from './detail';
import { tilesRound, type TileFrame } from './overture';
import { touches } from './patches';
import { quarterAt } from './quarters';
import { changedBy, drawnBy, reachOf, usesOf, type Drawn as AllDrawn, type Uses } from './rebuild';
import { bodyOf, type Ruling } from './sheets';
import { generatorsOf } from './stored';

/** A building beside the tile, as far as it is asked how it is drawn. */
export type Beside = Pick<
  Picked,
  'ref' | 'box' | 'facts' | 'areaM2' | 'partFloors' | 'parts' | 'drawn'
>;

/** What a near detail was built by: a record for each of its blocks (the tile, or its quarters by
 * their number), of the buildings it draws, and one of the buildings beside the tile that it reads,
 * with those. `known`: the version of what the picks of the tile's own buildings told (assemble.ts). */
export interface NearUses {
  blocks: Uses[];
  beside: Uses;
  round: Beside[];
  known: string;
}

type Drawn = Pick<AllDrawn, 'drawn'>;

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

/** Whether the app may take a building for a garage that the map does not call one (garage-doors.ts
 * `unlabelledGarages`), by what is said of it: the rest is its outline and what stands round it. */
function likeGarage({ facts: { sub = 'yes', minHeightM }, parts }: Beside, drawn: string) {
  const { heightM = 0, levels = 0, roofShape = 'flat' } = bodyOf(drawn);
  const low = heightM <= 4 && levels <= 1 && minHeightM === undefined;
  return sub === 'yes' && !parts && low && ['flat', 'skillion'].includes(roofShape);
}

/** `ruling`: as the job has it (`DetailJob`), its sheets as they hold at `N`. */
export function nearUses(
  frame: TileFrame,
  { picks, known }: { picks: readonly Picked[]; known: string },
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
    beside: usesOf(frame, beside, ruling, generators, tilesRound(frame.tile)),
    round: beside.map(({ ref, box, facts, areaM2, partFloors, parts, drawn }) => ({
      ...{ ref, box, facts, areaM2, parts, drawn },
      ...(partFloors && { partFloors }),
    })),
    known,
  };
}

/** The layers that read how high a building is, or its roof, wherever it stands, and what they have if
 * they do (`DetailStats.counts`). Footbridges and covered ways end at a building that is as high as
 * their deck, and get no roof under one; masts, cranes and antennas stand on its roof; an airport's
 * terminals get panes by their height, and jet bridges at a floor of theirs. */
const readers = [
  ['bridges', 'footbridges'],
  ['decor', 'structures'],
  ['airport', 'aprons'],
] as const satisfies readonly (readonly [DetailLayer, string])[];

/** The layers of `readers` that come in two parts (`DetailPart.rest`), of which the second is the one that
 * reads the buildings: an edit makes that alone. By the names of its stages, for its errors. */
const secondParts: Partial<Record<DetailLayer, readonly string[]>> = {
  bridges: ['footbridges'],
  decor: [
    ...['masts, tanks and towers', 'cliffs and boulders', 'power lines'],
    ...['what it needs of the streets', 'made of the same'],
  ],
};
export const secondsOf = ({ layers }: NearEdit) => layers.filter((name) => name in secondParts);
/** Whether an edit makes a part. */
export const makes = (
  { layers, blocks }: NearEdit,
  { name, block, rest }: Pick<DetailPart, 'name' | 'block' | 'rest'>,
) => layers.includes(name) && blocks.includes(block) && (rest || !(name in secondParts));
/** Whether an error (`DetailStats.errors`) is of a layer, or of the part of it, that an edit makes. */
export const isOf = ({ layers }: NearEdit, error: string) =>
  layers.some((name) =>
    (secondParts[name] ?? ['']).some((stage) => error.startsWith(`${name}: ${stage}`)),
  );

/** What the rules and patches of `now` change of a near detail; undefined for nothing. `counts`: what
 * it is known to have (`DetailStats`). `picks`: the tile's own buildings. `was`: what a block draws its
 * buildings by. Both rulings as `nearUses` takes them.
 *
 * A building feeds the layer `buildings` of its block, with its colours, which are in the mesh there.
 * By its height, its floors and its roof it can feed more, in every block: the `readers`; and the
 * layer `buildings` once more, if it may be a garage that the map does not call one. Such are known by
 * those that touch them, in a row of any length, and get doors and no windows (`likeGarage`). So also a
 * building beside the tile. Nothing else reads more of a building than its outline and its class, which
 * no rule and no patch changes. */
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
  let reshaped = false,
    garages = false;
  /** Some buildings, and how they are drawn before and after. */
  const look = (list: readonly Beside[], before: readonly Drawn[], after: readonly Drawn[]) => {
    const changed = changedBy(before, after);
    reshaped ||= changed.length > 0;
    garages ||= changed.some(
      (i) => likeGarage(list[i]!, before[i]!.drawn) !== likeGarage(list[i]!, after[i]!.drawn),
    );
  };
  uses.blocks.forEach((record, block) => {
    if (reachOf(record, tile, own) === 'none') return;
    const mine = picks.filter((pick) => blockOf(pick, count) === block);
    const old = was(block);
    const [before, after] = [
      old && drawnBy(frame, mine, ownOf(frame, old)),
      drawnBy(frame, mine, own),
    ];
    if (before && !changedBy(before, after, true).length) return;
    if (before) look(mine, before, after);
    else reshaped = garages = true;
    layers.add('buildings');
    blocks.add(block);
  });
  const beside = reachOf(uses.beside, tile, now, tilesRound(tile));
  if (beside === 'object' || beside === 'tile')
    look(uses.round, uses.round, drawnBy(frame, uses.round, now));
  const more = readers.flatMap(([name, has]) => (reshaped && counts[has] ? [name] : []));
  for (const name of [...more, ...(garages ? (['buildings'] as const) : [])]) {
    layers.add(name);
    for (let block = 0; block < count; block++) blocks.add(block);
  }
  return blocks.size ? { layers: [...layers], blocks: [...blocks] } : undefined;
}
