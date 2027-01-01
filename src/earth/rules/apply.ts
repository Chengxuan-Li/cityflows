import {
  DEFAULT_BUILDING_M,
  mappedHeightM,
  ruleHeightM,
  type HeightTo,
} from '../../render/building-height';
import { buildingSeed } from '../../render/lighting';
import { ruledHeightM } from '../../render3d/building-look';
import { mappedRoofShape } from '../../render3d/facade-style';
import { buildingPieces } from '../../render3d/roofs';
import type { ContextAreaFeature } from '../../schema/city';
import type { Rules } from '../contract';
import { machineSources } from '../places/machine';

type Heights = Pick<Rules, 'defaultHeightM' | 'apartmentHeightM'>;
type Sourced = Pick<ContextAreaFeature, 'sources'>;

/** Whether a machine worked its height out. A height without a source of its own has the building's. */
const estimated = ({ sources }: Sourced) =>
  machineSources.has((sources?.heightM ?? sources?.rings)?.source ?? '');

/** A building with the height that the rules give where the map gives none, and with what its height
 * reaches (`HeightTo`) where the generators would take it otherwise: a rule's, and the 10 m without one,
 * is to the eaves of a mapped roof too, and a mapped one to the ridge of a guessed roof too. Not one that
 * a machine estimated: in Ithaca half of those are under 5.5 m, too low for the ridges of its houses.
 * Itself where nothing changes. A building in parts is given as the pieces it is drawn in, so that each
 * keeps its own. */
function withHeight(building: ContextAreaFeature, rules: Heights): ContextAreaFeature {
  const reaching = (piece: ContextAreaFeature, heightTo: HeightTo) => ({ ...piece, heightTo });
  /** `from`: the outline or part that the map gives the piece's height to. */
  const raised = (piece: ContextAreaFeature, from: Sourced = building): ContextAreaFeature => {
    const shape = mappedRoofShape(piece.roof);
    const meanM = ruleHeightM(piece, rules);
    if (meanM === undefined)
      return piece.heightM !== undefined && !shape && !estimated(from)
        ? reaching(piece, 'ridge')
        : piece;
    const ruled = { ...piece, heightM: ruledHeightM(meanM, buildingSeed(building)) };
    if (shape && shape !== 'flat') return reaching(ruled, 'eaves');
    return meanM === DEFAULT_BUILDING_M && !building.parts?.length ? piece : ruled;
  };
  if (!building.parts?.length) return raised(building);
  const pieces = buildingPieces(building);
  const parts = pieces.map((piece, i) => {
    const part = building.parts![i];
    return raised(piece, part?.heightM === undefined ? building : part);
  });
  if (parts.every((part, i) => part === pieces[i])) return building;
  // As tall as its tallest piece (`buildingPieces`): so nothing is drawn beside the pieces.
  return {
    ...building,
    heightM: Math.max(...parts.map((part) => mappedHeightM(part) ?? 0)),
    parts,
  };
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
