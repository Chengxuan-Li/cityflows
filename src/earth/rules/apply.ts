import {
  DEFAULT_BUILDING_M,
  isBlock,
  mappedHeightM,
  outlineM2,
  ruleHeightM,
  type HeightTo,
} from '../../render/building-height';
import { buildingSeed } from '../../render/lighting';
import { ruledHeightM } from '../../render3d/building-look';
import { mappedRoofShape } from '../../render3d/facade-style';
import { buildingPieces } from '../../render3d/roofs';
import type { ContextAreaFeature } from '../../schema/city';
import { typeNamed, type BuildingType, type Shares, type TypedBuilding } from '../types';
import { choose, floorsFrom } from '../types/choose';
import { placeFiles } from '../types/files';
import type { Rules } from '../contract';
import { machineSources } from '../places/machine';

type Heights = Pick<Rules, 'defaultHeightM' | 'apartmentHeightM' | 'changed' | 'types'>;
/** The type of a building, and the floors it has where its place says so. */
interface Typed {
  type: BuildingType;
  floors: Shares;
}
type Sourced = Pick<ContextAreaFeature, 'sources'>;

/** Whether a machine worked its height out. A height without a source of its own has the building's. */
const estimated = ({ sources }: Sourced) =>
  machineSources.has((sources?.heightM ?? sources?.rings)?.source ?? '');

/** A building with the height that the rules give where the map gives none, and with what its height
 * reaches (`HeightTo`) where the generators would take it otherwise: a rule's, and the 10 m without one,
 * is to the eaves of a mapped roof too, and a mapped one to the ridge of a guessed roof too. Not one that
 * a machine estimated: in Ithaca half of those are under 5.5 m, too low for the ridges of its houses.
 * Itself where nothing changes. A building in parts is given as the pieces it is drawn in, so that each
 * keeps its own. With a type, its storeys take the place of both the rules and the 3 m for a floor that is
 * mapped: a height from them is to the eaves too. */
function withHeight(
  building: ContextAreaFeature,
  rules: Heights,
  typed?: Typed,
): ContextAreaFeature {
  const reaching = (piece: ContextAreaFeature, heightTo: HeightTo) => ({ ...piece, heightTo });
  /** `from`: the outline or part that the map gives the piece's height to. */
  const raised = (piece: ContextAreaFeature, from: Sourced = building): ContextAreaFeature => {
    const typeM = typed && typeHeightM(piece, typed, rules, buildingSeed(building));
    const shape = mappedRoofShape(piece.roof);
    if (typeM !== undefined) {
      const typedPiece = { ...piece, heightM: typeM };
      // The generator puts a guessed roof on top by itself.
      return shape && shape !== 'flat' ? reaching(typedPiece, 'eaves') : typedPiece;
    }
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

/** The height to the eaves of so many floors of a type: what its facade draws them in
 * (src/render3d/themes `themeLayout`). */
export function floorsM({ facade: { ground, storeyM } }: BuildingType, floors: number) {
  return floors < ground.levels
    ? floors * storeyM
    : ground.heightM + (floors - ground.levels) * storeyM + 0.3;
}

/** The height that its type gives a building or a part; undefined where a height is mapped, or the visitor
 * or an area changed the rule for it. */
function typeHeightM(
  piece: ContextAreaFeature,
  { type, floors }: Typed,
  rules: Heights,
  seed: number,
): number | undefined {
  if (piece.heightM !== undefined) return undefined;
  if (piece.levels !== undefined) return floorsM(type, piece.levels);
  const rule = isBlock(piece.sub, outlineM2(piece.rings)) ? 'apartmentHeightM' : 'defaultHeightM';
  return rules.changed?.includes(rule) ? undefined : floorsM(type, floorsFrom(floors, seed));
}

/** The type a building has: the one that an entry named for it, else the one of its place. */
function typeFor(building: TypedBuilding): Typed | undefined {
  const named = typeNamed(building.type);
  if (named) return { type: named, floors: named.floors };
  const chosen = choose(building, placeFiles)?.chosen;
  const type = typeNamed(chosen?.type);
  return type && { type, floors: chosen!.floors ?? type.floors };
}

/** With its ridge along the street, where its type has it so and the map does not say: a roof falls
 * along the walls that stand against the neighbours. */
function withRidge(building: TypedBuilding, { type }: Typed): TypedBuilding {
  const { roof, facts, parts } = building;
  if (type.roof.ridge !== 'street' || facts?.sidesDeg === undefined || parts?.length)
    return building;
  if (roof?.directionDeg !== undefined || roof?.orientation) return building;
  const open = roof ?? { shape: 'flat' as const, unmapped: true };
  return { ...building, roof: { ...open, directionDeg: facts.sidesDeg % 360 } };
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

/** The buildings as the rules leave them to the generators: each with its type where its place has types
 * (docs/building-types.md), heights filled in where none is mapped, and the roofs of the outlines and parts in `unmapped` (refs) open to a guess. The same list, in the
 * same order. */
export function ruledBuildings(
  buildings: readonly TypedBuilding[],
  rules: Heights,
  unmapped: readonly string[] = [],
): TypedBuilding[] {
  const open = new Set(unmapped);
  return buildings.map((building) => {
    const typed = rules.types === 'none' ? undefined : typeFor(building);
    const opened = withOpenRoofs(building, open);
    if (!typed) {
      const bare: TypedBuilding = withHeight(opened, rules);
      // Nor one that names a type there is none of, or that had one before.
      return bare.type === undefined ? bare : { ...bare, type: undefined };
    }
    const { id } = typed.type;
    return { ...withHeight(withRidge(opened, typed), rules, typed), type: id };
  });
}
