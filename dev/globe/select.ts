// Prototype (not for main): which tiles are wanted round the camera's target, and at which level
// of detail. A pure rule over a small description of the view.
import { EXTENT, WORLD, tileKey, type TileId } from './overture';

/** `N`: the near detail (detail.ts). `L1`: a zoom-14 tile in full. `L1-plain`: the same, drawn
 * plain. `L2` to `L5`: coarser tiles, for farther off. */
export type Level = 'N' | 'L1' | 'L1-plain' | 'L2' | 'L3' | 'L4' | 'L5';

const zooms: Record<Level, number> = {
  N: 14,
  L1: 14,
  'L1-plain': 14,
  L2: 12,
  L3: 10,
  L4: 8,
  L5: 6,
};
/** The zoom of the tiles a level is made of. */
export const zoomOf = (level: Level): number => zooms[level];

export interface Wanted {
  tile: TileId;
  level: Level;
}

export interface ViewTarget {
  /** Units of the camera's target. */
  ux: number;
  uy: number;
  /** Tiles each way round the target's tile drawn in full, and drawn at all. */
  near: number;
  far: number;
  /** How many of the tiles nearest the target get the near detail. */
  detail: number;
  /** Tiles drawn in full already, in the order they are held. They are never taken back to
   * plain, so they can have the near detail wherever they are. */
  full?: readonly TileId[];
}

/** Tiles, or what holds one, by the distance of the tile's centre from a point in units. */
export function byDistance<T extends { tile: TileId }>(
  items: readonly T[],
  ux: number,
  uy: number,
) {
  const apart = ({ tile }: T) => {
    const span = WORLD / 2 ** tile.z;
    return Math.hypot((tile.x + 0.5) * span - ux, (tile.y + 0.5) * span - uy);
  };
  return [...items].sort((a, b) => apart(a) - apart(b));
}

/** The tiles wanted: the rings round the target's tile, the innermost first, then the tiles that
 * get the near detail, the nearest first. Those are in the list twice, since the near detail is
 * drawn over a tile's own view. */
export function select(view: ViewTarget): Wanted[] {
  const { ux, uy, near, far, detail, full = [] } = view;
  const centre = { x: Math.floor(ux / EXTENT), y: Math.floor(uy / EXTENT) };
  const wanted: Wanted[] = [];
  for (let dy = -far; dy <= far; dy++)
    for (let dx = -far; dx <= far; dx++) {
      const tile = { z: 14, x: centre.x + dx, y: centre.y + dy };
      if (tile.y < 0 || tile.y >= 2 ** 14) continue;
      tile.x = ((tile.x % 2 ** 14) + 2 ** 14) % 2 ** 14;
      const level = Math.max(Math.abs(dx), Math.abs(dy)) <= near ? 'L1' : 'L1-plain';
      wanted.push({ tile, level });
    }
  const apart = ({ tile }: Wanted) =>
    Math.max(Math.abs(tile.x - centre.x), Math.abs(tile.y - centre.y));
  // The tile under the camera first: the requests of a view share one connection.
  wanted.sort((a, b) => apart(a) - apart(b));

  const held = new Set(full.map(tileKey));
  const candidates = [
    ...full.map((tile) => ({ tile })),
    ...wanted.filter(({ tile, level }) => level === 'L1' && !held.has(tileKey(tile))),
  ];
  for (const { tile } of byDistance(candidates, ux, uy).slice(0, detail))
    wanted.push({ tile, level: 'N' });
  return wanted;
}
