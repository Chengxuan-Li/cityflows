/** Which buildings of a tile have a roof whose shape is mapped: the rules leave those alone. */
import { mappedRoofShape } from '../../render3d/facade-style';
import type { TileFeatures } from '../contract';

/** Their refs. */
export function mappedRoofs({
  features,
  roofShapeUnmapped,
}: Pick<TileFeatures, 'features' | 'roofShapeUnmapped'>): Set<string> {
  const filled = new Set(roofShapeUnmapped);
  const mapped = new Set<string>();
  for (const feature of features) {
    if (feature.kind !== 'area' || feature.class !== 'building' || !feature.ref) continue;
    const own = [feature, ...(feature.parts ?? [])].filter(({ ref = '' }) => !filled.has(ref));
    if (own.some(({ roof }) => mappedRoofShape(roof))) mapped.add(feature.ref);
  }
  return mapped;
}
