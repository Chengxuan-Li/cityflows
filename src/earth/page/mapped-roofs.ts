/** How many buildings of a tile have a roof whose shape is mapped: the rules leave those alone. */
import { mappedRoofShape } from '../../render3d/facade-style';
import type { TileFeatures } from '../contract';

export interface MappedRoofs {
  buildings: number;
  mapped: number;
}

export function mappedRoofs({ features, roofShapeUnmapped }: TileFeatures): MappedRoofs {
  const filled = new Set(roofShapeUnmapped);
  let buildings = 0,
    mapped = 0;
  for (const feature of features) {
    if (feature.kind !== 'area' || feature.class !== 'building') continue;
    buildings++;
    if (filled.has(feature.ref ?? '')) continue;
    if ([feature, ...(feature.parts ?? [])].some(({ roof }) => mappedRoofShape(roof))) mapped++;
  }
  return { buildings, mapped };
}
