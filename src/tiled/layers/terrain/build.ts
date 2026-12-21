import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import { decodeHeights, heightsBlock, TERRAIN_HEIGHTS } from './heights';

/**
 * Tiled region: the `terrain-heights` layer's builder (heights.ts says what a tile holds). A place
 * without terrain (`City['terrain']`) has no tiles; one with it has a tile for each 2 km square
 * that meets its grid.
 */

const decoded = new WeakMap<LayerBuildContext, Int16Array>();

function heightsOf(ctx: LayerBuildContext) {
  const grid = ctx.source.terrain;
  if (!grid) return null;
  let heights = decoded.get(ctx);
  if (!heights) decoded.set(ctx, (heights = decodeHeights(grid)));
  return { grid, heights };
}

export const terrainHeights: LayerBuilder = {
  name: TERRAIN_HEIGHTS,
  grid: 'ground',
  prepare(ctx) {
    heightsOf(ctx);
  },
  tile(ctx, c, r): LayerTileContent | null {
    const place = heightsOf(ctx);
    if (!place) return null;
    const block = heightsBlock(
      place.grid,
      place.heights,
      ctx.origin.x + c * ctx.farM,
      ctx.origin.y + r * ctx.farM,
      ctx.farM,
    );
    if (!block) return null;
    return {
      instances: { heights: { h: { array: block.h, itemSize: 1 } } },
      extra: block.extra,
    };
  },
};

/** Tiled region: the terrain layers' builders (bench/tiles-build-layers.ts runs them). */
export const builders: LayerBuilder[] = [terrainHeights];
