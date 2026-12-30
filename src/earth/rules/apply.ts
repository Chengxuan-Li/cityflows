import { DEFAULT_BUILDING_M, ruleHeightM } from '../../render/building-height';
import { buildingSeed } from '../../render/lighting';
import { ruledHeightM } from '../../render3d/building-look';
import { buildingPieces, tagTopM } from '../../render3d/roofs';
import type { ContextAreaFeature } from '../../schema/city';
import type { Rules } from '../contract';

type Heights = Pick<Rules, 'defaultHeightM' | 'apartmentHeightM'>;

/** A building with the height that the rules give where the map gives none; itself where they change
 * nothing. A building in parts is given as the pieces it is drawn in, so that each keeps its own. */
function withHeight(building: ContextAreaFeature, rules: Heights): ContextAreaFeature {
  const raised = <T extends Parameters<typeof ruleHeightM>[0]>(piece: T): T => {
    const meanM = ruleHeightM(piece, rules);
    return meanM === undefined || meanM === DEFAULT_BUILDING_M
      ? piece
      : { ...piece, heightM: ruledHeightM(meanM, buildingSeed(building)) };
  };
  if (!building.parts?.length) return raised(building);
  const pieces = buildingPieces(building);
  const parts = pieces.map(raised);
  if (parts.every((part, i) => part === pieces[i])) return building;
  // As tall as its tallest piece: so nothing is drawn beside the pieces.
  return { ...building, heightM: Math.max(...parts.map(tagTopM)), parts };
}

/** Marks a roof whose shape the map does not give (facade-style.ts `mappedRoofShape`). */
const withoutShape = (building: ContextAreaFeature): ContextAreaFeature =>
  building.roof
    ? { ...building, roof: { ...building.roof, unmapped: true } as ContextAreaFeature['roof'] }
    : building;

/** The buildings as the rules leave them to the generators: heights filled in where none is mapped,
 * and the roofs in `unmapped` (refs) open to a guess. The same list, in the same order. */
export function ruledBuildings(
  buildings: readonly ContextAreaFeature[],
  rules: Heights,
  unmapped: readonly string[] = [],
): ContextAreaFeature[] {
  const open = new Set(unmapped);
  return buildings.map((b) => withHeight(b.ref && open.has(b.ref) ? withoutShape(b) : b, rules));
}
