// Prototype (not for main): from a view to the tiles that are held for it, in the order they are
// asked for. The rules of select.ts, and what they leave open: what comes first. Pure functions.
import { tileKey, tileOfUnit, type TileId } from './overture';
import { select, type Level, type LevelView, type Wanted } from './select';

/** A tile at a level, as a name: what is held is found by it. */
export const nameOf = ({ tile, level }: Wanted) => `${level} ${tileKey(tile)}`;

/** The view a rule reads: that of `selectLevels`, without what the plan adds itself. */
export type PlanView = Omit<LevelView, 'budget' | 'detail'>;

/** When a tile's turn comes: all of one turn is asked for before the next. */
export const turns = {
  /** What the picture shows now. */
  view: 0,
  /** The near detail. It keeps a worker for seconds, and what comes after it can wait. */
  near: 1,
  /** Just out of view. */
  margin: 2,
  /** The coarser tiles over what is drawn: they stand in when the camera turns or pulls back. */
  over: 3,
} as const;

/** A tile to hold. */
export interface Ask extends Wanted {
  turn: (typeof turns)[keyof typeof turns];
  /** The place in its turn, lowest first. */
  rank: number;
  inView: boolean;
}

/** What a rule makes of a view. */
export interface Choice {
  /** What is to be drawn once it is ready, near detail included. */
  leaves: Wanted[];
  /** All that is to be held: the leaves, and what stands in for them. In the order it is asked for. */
  asks: Ask[];
  /** What `selectLevels` gave, for its next call. */
  previous: Wanted[];
}
export const noChoice: Choice = { leaves: [], asks: [], previous: [] };

/** Tiles between two, along the longer way, round the Earth either way. */
export function ringsApart(a: TileId, b: TileId) {
  const across = 2 ** a.z;
  const dx = Math.abs(a.x - b.x);
  return Math.max(Math.min(dx, across - dx), Math.abs(a.y - b.y));
}

/** The first rule: rings of zoom-14 tiles round the target, whatever the camera sees. `full`:
 * whether a tile is held in full already; it is never taken back to plain. */
export function ringRule(
  view: PlanView,
  rings: { near: number; far: number; detail: number },
  full: (tile: TileId) => boolean,
): Choice {
  const { ux, uy } = view.target;
  const centre = tileOfUnit(ux, uy);
  const leaves = select({ ux, uy, ...rings }).map(({ tile, level }): Wanted => ({
    tile,
    level: level === 'L1-plain' && full(tile) ? 'L1' : level,
  }));
  return {
    leaves,
    asks: leaves.map((leaf, rank) => ({
      ...leaf,
      turn: leaf.level === 'N' ? turns.near : turns.view,
      rank: rank + (leaf.level === 'L1-plain' ? 1000 : 0),
      inView: ringsApart(leaf.tile, centre) <= rings.near,
    })),
    previous: [],
  };
}

/** What draws the ground of a leaf: a tile in full can stand for a plain one, and the reverse. */
export const sameTile: Partial<Record<Level, Level>> = { L1: 'L1-plain', 'L1-plain': 'L1' };
