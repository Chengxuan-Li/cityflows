/** How the blocks of a town from afar give way to its buildings, and come back: nothing goes before
 * what takes its place stands. Pure numbers. */
import type { TileId } from '../contract';
import { coarseKey, type CoarseId } from './footprint';

/** From this zoom on buildings are drawn: below it a house is a few pixels. A view that zooms out
 * keeps them a little longer. */
export const NEAR_ZOOM = 14.2;
export const LEAVE_ZOOM = 14;
/** The blocks come between these. Under them the ground's tint stands for the town (map-style.ts). */
export const BLOCKS_FROM = 12.7;
const BLOCKS_WHOLE = 13;
/** How long a quarter of a coarse tile takes to come or go, ms. */
const FADE_MS = 280;
export const BLOCKS_Z = 13;

const smooth = (t: number) => {
  const held = Math.max(0, Math.min(1, t));
  return held * held * (3 - 2 * held);
};
/** How much of the blocks is there at a zoom, 0 to 1. */
export const blocksAt = (zoom: number) =>
  smooth((zoom - BLOCKS_FROM) / (BLOCKS_WHOLE - BLOCKS_FROM));

/** The coarse tile over a tile, and which quarter of it that is: 1 for the east, 2 for the south. */
export function parentOf({ x, y }: TileId): { parent: CoarseId; quarter: number } {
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
  private near = false;
  /** Of each coarse tile, how much of each quarter is there, 0 to 1. */
  private readonly parents = new Map<string, number[]>();

  /** A coarse tile's blocks are there, or gone. */
  has(tile: CoarseId, there = true) {
    const key = coarseKey(tile);
    if (!there) this.parents.delete(key);
    else if (!this.parents.has(key)) this.parents.set(key, [1, 1, 1, 1]);
  }

  /** What of a coarse tile's quarters is drawn. */
  covers(key: string): readonly number[] {
    return this.parents.get(key) ?? [0, 0, 0, 0];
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
    const covered = new Set<string>();
    const over: { key: string; at: string; quarter: number }[] = [];
    for (const { key, tile, risen } of tiles) {
      const { parent, quarter } = parentOf(tile);
      const at = coarseKey(parent);
      // Its blocks go when its buildings stand.
      if (this.near && risen >= 1) covered.add(`${at} ${quarter}`);
      over.push({ key, at, quarter });
    }
    let changes = false;
    for (const [key, quarters] of this.parents)
      quarters.forEach((is, quarter) => {
        const goal = covered.has(`${key} ${quarter}`) ? 0 : 1;
        if (is === goal) return;
        quarters[quarter] = goal ? Math.min(1, is + ms / FADE_MS) : Math.max(0, is - ms / FADE_MS);
        changes = true;
      });
    // Its buildings sink when its blocks are all there. Where there are none it stays, down to where
    // the ground's tint stands for all.
    for (const { key, at, quarter } of over) {
      const blocks = this.parents.get(at)?.[quarter] ?? 0;
      setUp(key, this.near || (blocks < 1 && zoom >= BLOCKS_WHOLE));
    }
    return changes;
  }
}
