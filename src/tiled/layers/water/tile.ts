/**
 * Tiled region, phase D (water): what the water layers' builder (build.ts) and view (view.ts)
 * share, without the builder's imports (the page never imports a builder).
 */

export const NEAR_WATER = 'water';
export const FAR_WATER = 'water-far';

/** The near tiles' shore grid: 2 m cells over the tile's square. */
export const SHORE_CELL_M = 2;

/** A water body's extent and level: min x, min z, max x, max z, level (as water.ts `WaterLevel`,
 * without its rings). */
export type LevelBox = [number, number, number, number, number];

export interface NearWaterExtra {
  levels: LevelBox[];
  /** The shore grid's cells a side (over the tile's square), 0 without one. */
  shore: number;
}

export interface FarWaterExtra {
  levels: LevelBox[];
  /** On terrain: no footprint (the terrain's ground has the water's hole). */
  terrain?: boolean;
}
