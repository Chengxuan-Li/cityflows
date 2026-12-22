import type { ContextFeature } from '../../schema';
import type { LayerBuildContext } from './types';

/**
 * Tiled region, step 3: what the map-object layers (power, structures, landforms, turbines) share
 * about where things are: a tile's square on its layer's grid, and the features an area's build
 * reads (large regions, Stage 1: a shard's square and a margin round it).
 */

export interface Square {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Tile (c, r) of a ground (or far) layer's grid: the square it owns, half-open. */
export function groundSquare(ctx: LayerBuildContext, c: number, r: number): Square {
  const minX = ctx.origin.x + c * ctx.farM,
    minY = ctx.origin.y + r * ctx.farM;
  return { minX, minY, maxX: minX + ctx.farM, maxY: minY + ctx.farM };
}

export const owns = (s: Square, x: number, y: number) =>
  x >= s.minX && x < s.maxX && y >= s.minY && y < s.maxY;

/** A feature's box. */
function boxOf(f: ContextFeature): Square {
  if (f.kind === 'point') return { minX: f.pos.x, minY: f.pos.y, maxX: f.pos.x, maxY: f.pos.y };
  const points = f.kind === 'line' ? f.line : f.rings[0]!;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/** The features whose box meets `area` grown by `marginM`, whole (a line is not cut). */
export function featuresNear(
  features: readonly ContextFeature[],
  area: Square,
  marginM: number,
): ContextFeature[] {
  return features.filter((f) => {
    const b = boxOf(f);
    return (
      b.maxX >= area.minX - marginM &&
      b.minX <= area.maxX + marginM &&
      b.maxY >= area.minY - marginM &&
      b.minY <= area.maxY + marginM
    );
  });
}
