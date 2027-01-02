/** The entries of the place files (../places) in the app's scene: what a worker makes of them. */
import type { Vec2 } from '../../geo/vec2';
import { buildingBase, plinthWalls } from '../../render3d/footing';
import type { Terrain } from '../../render3d/terrain';
import type { TileFeatures } from '../contract';
import { applyPlaces } from '../places/apply';
import type { ModelMark } from '../places/models';
import type { Place } from '../places/types';

/** A tile with what its entries gave it, and the models it has. */
export function placedTile(tile: TileFeatures, places: readonly Place[] | undefined) {
  if (!places?.length) return { tile, models: [] as ModelMark[] };
  const { tile: made, models } = applyPlaces(tile, places);
  return { tile: made, models };
}

/** The tile without the buildings that a model stands for. */
export function withoutModelled(tile: TileFeatures, models: readonly ModelMark[]): TileFeatures {
  const gone = new Set(models.map(({ ref }) => ref));
  return gone.size
    ? { ...tile, features: tile.features.filter(({ ref }) => !ref || !gone.has(ref)) }
    : tile;
}

/** A model on sloping ground as a generated building stands there (footing.ts): on a plinth down to the
 * lowest corner. Both in one frame. */
export function seated(
  mark: ModelMark,
  outline: readonly Vec2[] | undefined,
  terrain: Terrain | undefined,
): ModelMark {
  if (!terrain?.grid || !outline) return mark;
  const groundM = buildingBase([outline], terrain);
  const plinth = new Float32Array(plinthWalls([outline], groundM, terrain));
  return { ...mark, groundM, ...(plinth.length && { plinth }) };
}
