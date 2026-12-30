import { DEFAULT_BUILDING_M, ruleHeightM } from '../../render/building-height';
import { buildingSeed } from '../../render/lighting';
import { ruledHeightM } from '../../render3d/building-look';
import { mappedRoofShape } from '../../render3d/facade-style';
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

type Roof = NonNullable<ContextAreaFeature['roof']>;
/** The building with its roofs as the map has them, the refs in `open` being those of the outlines and
 * parts whose own shape was filled in. Such a part takes the shape that is mapped for the whole
 * building; without one, a filled-in shape is marked as none (facade-style.ts `mappedRoofShape`). */
function withOpenRoofs(
  building: ContextAreaFeature,
  open: ReadonlySet<string>,
): ContextAreaFeature {
  const isOpen = ({ ref, roof }: { ref?: string; roof?: Roof }) => !!roof && !!ref && open.has(ref);
  if (!isOpen(building) && !building.parts?.some(isOpen)) return building;
  const whole = isOpen(building) ? undefined : mappedRoofShape(building.roof);
  const own = <T extends { ref?: string; roof?: Roof }>(piece: T, shape?: Roof['shape']): T =>
    isOpen(piece)
      ? { ...piece, roof: { ...piece.roof!, ...(shape ? { shape } : { unmapped: true }) } }
      : piece;
  return {
    ...own(building),
    ...(building.parts && { parts: building.parts.map((part) => own(part, whole)) }),
  };
}

/** The buildings as the rules leave them to the generators: heights filled in where none is mapped,
 * and the roofs of the outlines and parts in `unmapped` (refs) open to a guess. The same list, in the
 * same order. */
export function ruledBuildings(
  buildings: readonly ContextAreaFeature[],
  rules: Heights,
  unmapped: readonly string[] = [],
): ContextAreaFeature[] {
  const open = new Set(unmapped);
  return buildings.map((b) => withHeight(withOpenRoofs(b, open), rules));
}
