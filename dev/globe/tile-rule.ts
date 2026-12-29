// Prototype (not for main): from a view to the tiles that are held for it, in the order they are
// asked for. The rules of select.ts, and what they leave open: what comes first. Pure functions.
import { WORLD, tileFrame, tileKey, tileOfUnit, type TileId } from './overture';
import {
  frustum,
  select,
  selectLevels,
  zoomOf,
  type Level,
  type LevelView,
  type Wanted,
} from './select';

/** A tile at a level, as a name: what is held is found by it. */
export const nameOf = ({ tile, level }: Wanted) => `${level} ${tileKey(tile)}`;

/** The view a rule reads: that of `selectLevels`, without what the plan adds itself. */
export interface PlanView extends Omit<LevelView, 'budget' | 'detail'> {
  /** How far the air lets see, metres: what is behind it comes last. */
  clearM: number;
}

/** When a tile's turn comes: all of one turn is asked for before the next. */
export const turns = {
  /** What the picture shows now. */
  view: 0,
  /** The near detail. It keeps a worker for seconds, and what comes after it waits until it has started:
   * but not while it lacks only facts from beside its tile, nor for a second one while a first is built
   * (`TilePlan.offer`). */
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
  /** To be drawn, not only to stand in. Never the near detail. */
  leaf: boolean;
}

/** What a rule makes of a view. */
export interface Choice {
  /** What is to be drawn once it is ready, near detail included. */
  leaves: Wanted[];
  /** All that is to be held: the leaves, and what stands in for them. In the order it is asked for. */
  asks: Ask[];
  /** The near detail that the view is to have by the settings, the nearest first: also what there is no
   * room for, which is not asked for. */
  near: Wanted[];
  /** What `selectLevels` gave, for its next call. */
  previous: Wanted[];
}
export const noChoice: Choice = { leaves: [], asks: [], near: [], previous: [] };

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
      leaf: leaf.level !== 'N',
    })),
    near: leaves.filter(({ level }) => level === 'N'),
    previous: [],
  };
}

/** What draws the ground of a leaf: a tile in full can stand for a plain one, and the reverse. */
export const sameTile: Partial<Record<Level, Level>> = { L1: 'L1-plain', 'L1-plain': 'L1' };

/** From here on a texel of a plain tile's picture (1024 pixels to 1.6 km in Germany) is less than
 * about half a pixel of the screen, metres from the camera: the full picture shows no more. */
const FULL_M = 3300;
/** The share of the budget that tiles just out of view may fill it to. Under load it is less than
 * the share under which the budget's factor comes down again (budget.ts `SLACK`), so that they do
 * not hold it up. */
const MARGIN_SHARE = 0.95;
const MARGIN_SHARE_LOADED = 0.55;

/** The coarsest tiles are held for a camera this many times as far off, so that one that pulls back
 * comes to no bare ground. */
const PULLED_BACK = 2.5;

const coarse: Partial<Record<number, Level>> = { 12: 'L2', 10: 'L3', 8: 'L4', 6: 'L5' };

/** What the level rule reads beside the view. */
export interface LevelLoad {
  /** What `selectLevels` gave the last time. */
  previous: readonly Wanted[];
  /** Of the budget, 1 to 8. */
  factor: number;
  /** Rings of tiles round the target's that may be drawn in full, and how many get near detail. */
  near: number;
  detail: number;
  /** Whether a tile is held in full: without load it is not taken back to plain. */
  full(tile: TileId): boolean;
  /** What a tile comes to, and what all tiles of zoom 14 may. */
  bytesOf(name: string, level: Level): number;
  limit: number;
  /** How many of the tiles that would get the near detail fit, the nearest first. */
  nearLimit(names: readonly string[]): number;
}

/** The second rule: the levels by their error on screen (select.ts `selectLevels`), with the
 * coarser tiles over them. */
export function levelRule(view: PlanView, load: LevelLoad): Choice {
  const { camera, target } = view;
  const previous = selectLevels({ ...view, budget: load.factor, detail: load.detail }, [
    ...load.previous,
  ]);
  const nearest = previous.filter(({ level }) => level === 'N');
  const detailed = nearest.slice(0, nearest.length && load.nearLimit(nearest.map(nameOf)));
  const inFull = new Set(detailed.map(({ tile }) => tileKey(tile)));

  const centre = tileOfUnit(target.ux, target.uy);
  const { mPerUnit } = tileFrame(centre);
  /** Metres east of the camera, the shorter way round. */
  const east = (ux: number) => {
    const du = ux - camera.ux;
    return (du - Math.round(du / WORLD) * WORLD) * mPerUnit;
  };
  const sees = frustum(
    { ...view, budget: load.factor, detail: load.detail },
    east(target.ux),
    (target.uy - camera.uy) * mPerUnit,
  );

  const leaves: Wanted[] = [];
  const asks = new Map<string, Ask>();
  previous.forEach(({ tile, level }, i) => {
    if (level === 'N') return;
    const span = WORLD / 2 ** tile.z,
      half = (span / 2) * mPerUnit;
    const x = east((tile.x + 0.5) * span),
      y = ((tile.y + 0.5) * span - camera.uy) * mPerUnit;
    const flat = Math.hypot(Math.max(0, Math.abs(x) - half), Math.max(0, Math.abs(y) - half));
    const distance = Math.hypot(flat, camera.heightM - target.heightM);
    if (level === 'L1') {
      const close = ringsApart(tile, centre) <= load.near && distance < FULL_M / load.factor;
      const stays = load.factor === 1 && load.full(tile);
      if (!close && !stays && !inFull.has(tileKey(tile))) level = 'L1-plain';
    }
    const inView = sees(x, y, half);
    const turn = inView && distance <= view.clearM ? turns.view : turns.margin;
    const leaf = { tile, level };
    leaves.push(leaf);
    asks.set(nameOf(leaf), { ...leaf, turn, rank: i, inView, leaf: true });
    // What stands in for it: the tile right over one in view comes just before it, since it is
    // there sooner and covers its neighbours too; those further up wait.
    for (let z = tile.z - 2, steps = 1; z >= zoomOf('L5'); z -= 2, steps++) {
      const k = tile.z - z;
      const over: Wanted = { tile: { z, x: tile.x >> k, y: tile.y >> k }, level: coarse[z]! };
      const name = nameOf(over);
      const its = steps === 1 && turn === turns.view ? turns.view : turns.over;
      const known = asks.get(name);
      if (known && (known.turn < its || (known.turn === its && known.rank < i))) continue;
      asks.set(name, { ...over, turn: its, rank: i - 0.5, inView, leaf: false });
    }
  });

  const away = (from: number, to: number) => to + (from - to) * PULLED_BACK;
  const farther = selectLevels({
    ...view,
    camera: {
      ux: target.ux + (east(camera.ux) - east(target.ux)) * (PULLED_BACK / mPerUnit),
      uy: away(camera.uy, target.uy),
      heightM: away(camera.heightM, target.heightM),
    },
    farM: view.farM * PULLED_BACK,
    budget: 8,
    detail: 0,
  });
  farther.forEach(({ tile }, i) => {
    const k = tile.z - zoomOf('L5');
    const over: Wanted = { tile: { z: zoomOf('L5'), x: tile.x >> k, y: tile.y >> k }, level: 'L5' };
    if (!asks.has(nameOf(over)))
      asks.set(nameOf(over), { ...over, turn: turns.over, rank: i, inView: false, leaf: false });
  });

  // Tiles of zoom 14 just out of view, while there is room for them.
  const fine = [...asks].filter(([, { tile }]) => tile.z === 14);
  let bytes = fine.reduce(
    (sum, [name, { inView, level }]) => sum + (inView ? load.bytesOf(name, level) : 0),
    0,
  );
  const most = load.limit * (load.factor > 1 ? MARGIN_SHARE_LOADED : MARGIN_SHARE);
  for (const [name, { inView, level }] of fine) {
    if (inView) continue;
    const more = load.bytesOf(name, level);
    if (bytes + more > most && !inFull.has(tileKey(asks.get(name)!.tile))) asks.delete(name);
    else bytes += more;
  }

  detailed.forEach((item, rank) =>
    asks.set(nameOf(item), { ...item, turn: turns.near, rank, inView: true, leaf: false }),
  );
  return {
    leaves: [...leaves, ...detailed],
    asks: [...asks.values()].sort((a, b) => a.turn - b.turn || a.rank - b.rank),
    near: nearest,
    previous,
  };
}
