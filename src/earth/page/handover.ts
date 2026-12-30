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
/** Where the archive of towns (../tiles/coarse.ts) has them there are coarser ones still, which come
 * between these zooms, sooner than the others: they weigh little. From `FINER_FROM` on the others take
 * their place, and leave it again a little further out. */
export const FAR_Z = 12;
export const FAR_FROM = 12;
export const FAR_WHOLE = 12.35;
const FINER_FROM = 12.9;
const FINER_LEAVE = 12.7;

const smooth = (t: number) => {
  const held = Math.max(0, Math.min(1, t));
  return held * held * (3 - 2 * held);
};
/** How much of the blocks is there at a zoom, 0 to 1; `far` for the coarser ones. */
export const blocksAt = (zoom: number, far = false) =>
  far
    ? smooth((zoom - FAR_FROM) / (FAR_WHOLE - FAR_FROM))
    : smooth((zoom - BLOCKS_FROM) / (BLOCKS_WHOLE - BLOCKS_FROM));

/** Between these the ground's tint, which stands for the town, gives way to what lies between its blocks. */
export const TINT_FROM = BLOCKS_WHOLE - 0.2;
export const TINT_TO = BLOCKS_WHOLE + 0.3;
/** How much the blocks are still in the tint's tone, 1 to 0. While the tint is all there of a town whose
 * blocks are not, one whose blocks are is no darker for it. */
export const tintedAt = (zoom: number) => 1 - smooth((zoom - TINT_FROM) / (TINT_TO - TINT_FROM));

/** The coarse tile over a tile, and which quarter of it that is: 1 for the east, 2 for the south. */
export function parentOf({ z, x, y }: CoarseId | TileId): { parent: CoarseId; quarter: number } {
  return {
    parent: { z: z - 1, x: x >> 1, y: y >> 1 },
    quarter: (x & 1) + 2 * (y & 1),
  };
}

/** Whether buildings are drawn at this zoom. */
export const isNear = (zoom: number, was: boolean) => zoom >= (was ? LEAVE_ZOOM : NEAR_ZOOM);

const NONE: ReadonlySet<string> = new Set();

interface Standing {
  key: string;
  tile: TileId;
  /** How far its buildings have risen, 0 to 1. */
  risen: number;
}

export class Handover {
  /** Blocks of houses whose buildings stand: nobody needs them any more. */
  spent: CoarseId[] = [];
  /** The view is so near that buildings are drawn everywhere, not only where a flight ends. */
  near = false;
  private finer = false;
  /** Of each coarse tile, how much of each quarter is there, 0 to 1. */
  private readonly parents = new Map<string, number[]>();
  /** The same of the coarser ones. */
  private readonly far = new Map<string, number[]>();
  /** The tiles with a block to a house: how much of each is there. */
  private readonly houses = new Map<string, { tile: CoarseId; is: number }>();

  /** A tile's blocks are there, or gone. */
  has(tile: CoarseId, there = true) {
    const key = coarseKey(tile);
    if (tile.z === HOUSES_Z) {
      if (there) this.houses.set(key, { tile, is: 0 });
      else this.houses.delete(key);
      return;
    }
    const all = tile.z === BLOCKS_Z ? this.parents : this.far;
    if (!there) all.delete(key);
    else if (!all.has(key)) all.set(key, [0, 0, 0, 0]);
  }

  /** How much of a coarse tile's blocks the zoom allows. */
  allows(tile: CoarseId, zoom: number) {
    // Those that take the place of coarser ones are all there at once.
    if (tile.z === BLOCKS_Z && this.far.has(coarseKey(parentOf(tile).parent))) return 1;
    return blocksAt(zoom, tile.z === FAR_Z);
  }

  /** What of a tile's quarters is drawn. */
  covers(key: string): readonly number[] {
    const { is = 0 } = this.houses.get(key) ?? {};
    return this.parents.get(key) ?? this.far.get(key) ?? [is, is, is, is];
  }

  /** One frame, `ms` after the last: tells which tiles' buildings are to stand, and gives whether
   * anything still changes. The buildings of the tiles that `landing` names, where a flight ends, stand
   * as soon as there are blocks round them. */
  step(
    zoom: number,
    ms: number,
    tiles: Iterable<Standing>,
    setUp: (key: string, up: boolean) => void,
    landing: ReadonlySet<string> = NONE,
  ): boolean {
    this.near = isNear(zoom, this.near);
    this.finer = zoom >= (this.finer ? FINER_LEAVE : FINER_FROM);
    const isUp = (key: string) => this.near || (landing.has(key) && zoom >= BLOCKS_WHOLE);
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
      if (isUp(key) && risen >= 1) {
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
    for (const [key, quarters] of this.parents) {
      const [z, x, y] = key.split('/').map(Number) as [number, number, number];
      const { parent, quarter: ofFar } = parentOf({ z, x, y });
      const far = this.far.get(coarseKey(parent));
      const hides = (quarter: number) => covered.has(`${key} ${quarter}`);
      if (far) {
        // The coarser ones go when these are all there, and these when the coarser ones are.
        const isWhole = quarters.every((is, quarter) => is >= 1 || hides(quarter));
        const before = far[ofFar]!;
        far[ofFar] = towards(this.finer && isWhole ? 0 : 1, before);
        if (!this.finer && before >= 1) {
          quarters.forEach((is, quarter) => (quarters[quarter] = towards(0, is)));
          continue;
        }
      }
      quarters.forEach((is, quarter) => {
        quarters[quarter] = towards(hides(quarter) ? 0 : 1, is);
      });
    }
    for (const [key, quarters] of this.far) {
      const [z, x, y] = key.split('/').map(Number) as [number, number, number];
      quarters.forEach((is, quarter) => {
        const child = coarseKey({ z: z + 1, x: 2 * x + (quarter & 1), y: 2 * y + (quarter >> 1) });
        if (this.parents.has(child)) return;
        // Its finer blocks are not there, but buildings are.
        const stood = [0, 1, 2, 3].some((one) => covered.has(`${child} ${one}`));
        quarters[quarter] = towards(stood ? 0 : 1, is);
      });
    }
    // Its buildings sink when its blocks are all there. Where there are none it stays, down to where
    // the ground's tint stands for all.
    for (const { key, at, quarter, risen, blocks } of over) {
      const there = Math.max(blocks?.is ?? 0, this.parents.get(at)?.[quarter] ?? 0);
      setUp(key, isUp(key) || (risen > 0 && there < 1 && zoom >= BLOCKS_WHOLE));
    }
    this.spent = [...this.houses].flatMap(([key, { tile, is }]) =>
      is === 0 && stand.has(key) ? [tile] : [],
    );
    return changes;
  }
}
