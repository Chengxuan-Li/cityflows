/** How the blocks of a town from afar give way to its buildings, and come back: nothing goes before
 * what takes its place stands. Pure numbers. */
import type { TileId } from '../contract';
import { coarseKey, type CoarseId } from './footprint';

/** From this zoom on buildings are drawn: below it a house is a few pixels. A view that zooms out
 * keeps them a little longer. */
export const NEAR_ZOOM = 14.2;
export const LEAVE_ZOOM = 14;
/** The blocks come between these. Under them the ground's tint stands for the town (map-style.ts). */
export const BLOCKS_FROM = 12.5;
export const BLOCKS_WHOLE = 13;
/** From this zoom on the blocks near the middle are of single houses, as the map's own tiles hold them
 * from there on. A view that zooms out keeps them a little longer. */
export const HOUSES_FROM = 14;
const HOUSES_LEAVE = 13.8;
/** How long a quarter of a coarse tile takes to come or go, ms. */
const FADE_MS = 280;
export const BLOCKS_Z = 13;
export const HOUSES_Z = 14;

const smooth = (t: number) => {
  const held = Math.max(0, Math.min(1, t));
  return held * held * (3 - 2 * held);
};
/** How much of the blocks is there at a zoom, 0 to 1. */
export const blocksAt = (zoom: number) =>
  smooth((zoom - BLOCKS_FROM) / (BLOCKS_WHOLE - BLOCKS_FROM));

/** The coarse tile over a tile, and which quarter of it that is: 1 for the east, 2 for the south. */
export function parentOf({ x, y }: CoarseId | TileId): { parent: CoarseId; quarter: number } {
  return {
    parent: { z: BLOCKS_Z, x: x >> 1, y: y >> 1 },
    quarter: (x & 1) + 2 * (y & 1),
  };
}

/** Whether buildings are drawn at this zoom. */
export const isNear = (zoom: number, was: boolean) => zoom >= (was ? LEAVE_ZOOM : NEAR_ZOOM);

interface Standing {
  key: string;
  tile: TileId;
  /** How far its buildings have risen, 0 to 1. */
  risen: number;
}

export class Handover {
  /** Blocks of houses whose buildings stand: nobody needs them any more. */
  spent: CoarseId[] = [];
  private near = false;
  /** Of each coarse tile, how much of each quarter is there, 0 to 1. */
  private readonly parents = new Map<string, number[]>();
  /** The tiles with a block to a house: how much of each is there. */
  private readonly houses = new Map<string, { tile: CoarseId; is: number }>();

  /** A tile's blocks are there, or gone. */
  has(tile: CoarseId, there = true) {
    const key = coarseKey(tile);
    const all = tile.z === BLOCKS_Z ? this.parents : this.houses;
    if (!there) all.delete(key);
    else if (tile.z !== BLOCKS_Z) this.houses.set(key, { tile, is: 0 });
    else if (!this.parents.has(key)) this.parents.set(key, [0, 0, 0, 0]);
  }

  /** What of a tile's quarters is drawn. */
  covers(key: string): readonly number[] {
    const { is = 0 } = this.houses.get(key) ?? {};
    return this.parents.get(key) ?? [is, is, is, is];
  }

  /** One frame, `ms` after the last: tells which tiles' buildings are to stand, and gives whether
   * anything still changes. */
  step(
    zoom: number,
    ms: number,
    tiles: Iterable<Standing>,
    setUp: (key: string, up: boolean) => void,
  ): boolean {
    this.near = isNear(zoom, this.near);
    let changes = false;
    const towards = (goal: number, is: number) => {
      if (is !== goal) changes = true;
      return goal ? Math.min(1, is + ms / FADE_MS) : Math.max(0, is - ms / FADE_MS);
    };
    /** Quarters of coarse tiles in whose place something finer stands. */
    const covered = new Set<string>();
    const stand = new Set<string>();
    const over: {
      key: string;
      at: string;
      quarter: number;
      risen: number;
      blocks?: { is: number };
    }[] = [];
    for (const { key, tile, risen } of tiles) {
      const { parent, quarter } = parentOf(tile);
      const at = coarseKey(parent);
      // Its blocks go when its buildings stand.
      if (this.near && risen >= 1) {
        covered.add(`${at} ${quarter}`);
        stand.add(coarseKey(tile));
      }
      over.push({ key, at, quarter, risen, blocks: this.houses.get(coarseKey(tile)) });
    }
    for (const [key, one] of this.houses) {
      const { parent, quarter } = parentOf(one.tile);
      const at = coarseKey(parent);
      const close = zoom >= HOUSES_LEAVE;
      if (close && one.is >= 1 && !stand.has(key)) covered.add(`${at} ${quarter}`);
      const behind = this.parents.get(at)?.[quarter] ?? 0;
      const goes = stand.has(key) || (!close && (behind >= 1 || zoom < BLOCKS_WHOLE));
      one.is = towards(goes ? 0 : 1, one.is);
    }
    for (const [key, quarters] of this.parents)
      quarters.forEach((is, quarter) => {
        quarters[quarter] = towards(covered.has(`${key} ${quarter}`) ? 0 : 1, is);
      });
    // Its buildings sink when its blocks are all there. Where there are none it stays, down to where
    // the ground's tint stands for all.
    for (const { key, at, quarter, risen, blocks } of over) {
      const there = Math.max(blocks?.is ?? 0, this.parents.get(at)?.[quarter] ?? 0);
      setUp(key, this.near || (risen > 0 && there < 1 && zoom >= BLOCKS_WHOLE));
    }
    this.spent = [...this.houses].flatMap(([key, { tile, is }]) =>
      is === 0 && stand.has(key) ? [tile] : [],
    );
    return changes;
  }
}
