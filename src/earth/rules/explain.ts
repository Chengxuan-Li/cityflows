import {
  DEFAULT_BUILDING_M,
  isBlock,
  mappedHeightM,
  outlineM2,
  ruleHeightM,
} from '../../render/building-height';
import {
  hasShapes,
  lookOf,
  ruledKind,
  ruledRoof,
  ruledShape,
  ruledWall,
} from '../../render3d/building-look';
import { buildContext, facadeKinds, type RoofSource } from '../../render3d/context';
import { mappedRoofShape, wallRuled } from '../../render3d/facade-style';
import { guessedRoof } from '../../render3d/guessed-roofs';
import { roofRegion, roofRuled } from '../../render3d/roof-finish';
import { buildingSeed } from '../../render/lighting';
import { tagTopM } from '../../render3d/roofs';
import type { ContextAreaFeature } from '../../schema/city';
import type { RuleName, RuleReason, Rules, TileFeatures } from '../contract';
import { ruledBuildings } from './apply';

/** Where a value that is drawn comes from: the map, the rules, or the generator's own guess. */
export type From = 'mapped' | 'rule' | 'generator';
export interface Said<T> {
  /** Absent where the generator chooses: it looks at the neighbours too. */
  value?: T;
  from: From;
  /** Why its rule is as it is, where an edit said so. The words are of whoever made the edit. */
  reason?: RuleReason;
}
export interface Explained {
  heightM: Said<number>;
  roofShape: Said<string>;
  roofPitchDeg: Said<number>;
  roofColour: Said<string>;
  wallColour: Said<string>;
  /** The rules it was drawn by: their name, and the library's credit where they are or were made from
   * a regional set here. Rules from a file or a link have no credit (origin.ts). */
  rules: Pick<Rules, 'name' | 'credit'>;
}

const hex = (colour: number) => `#${colour.toString(16).padStart(6, '0')}`;

/** What is drawn of a building under `rules`, and why. It has the generator draw this one building,
 * and asks the same functions that it asks. Of a building in parts, its largest part. */
export function explainBuilding(
  building: ContextAreaFeature,
  rules: Rules,
  tile: Pick<TileFeatures, 'country' | 'frame' | 'roofShapeUnmapped'>,
): Explained {
  const look = lookOf(rules);
  const region = roofRegion(tile.country?.toLowerCase(), tile.frame);
  const drawn = ruledBuildings([building], rules, tile.roofShapeUnmapped);
  const { roofs, detailedBuildings } = buildContext(
    drawn,
    ...([undefined, false, undefined, undefined, false, region, false, false] as const),
    look,
  );
  detailedBuildings.dispose();
  const source = (roofs as RoofSource[]).reduce<RoofSource | undefined>(
    (best, s) => (best && outlineM2(best.piece.rings) >= outlineM2(s.piece.rings) ? best : s),
    undefined,
  );
  const own = { from: 'generator' } as const;
  const byRule = <T>(value: T, rule: RuleName): Said<T> => {
    const reason = rules.reasons?.[rule];
    return { value, from: 'rule', ...(reason && { reason }) };
  };
  const said: Explained = {
    ...{ heightM: own, roofShape: own, roofPitchDeg: own, roofColour: own, wallColour: own },
    rules: { name: rules.name, ...(rules.credit && { credit: rules.credit }) },
  };
  if (!source) return said;
  const { piece, outline } = source;

  // The piece as it was mapped: `ruledBuildings` wrote its height in where there was none.
  const given = building.parts?.find(({ ref }) => ref && ref === piece.ref) ?? building;
  const mappedM = mappedHeightM(given) ?? mappedHeightM(building);
  const ruledM = ruleHeightM(given, rules);
  const block = isBlock(piece.sub, outlineM2(piece.rings));
  /** The rule of its kind: blocks without one of their own follow the houses. */
  const ofKind = (houses: RuleName, blocks: RuleName) =>
    block && rules[blocks] !== undefined ? blocks : houses;
  if (mappedM !== undefined) said.heightM = { value: mappedM, from: 'mapped' };
  // A rule of the generator's own height changes nothing (apply.ts).
  else if (ruledM === undefined || ruledM === DEFAULT_BUILDING_M)
    said.heightM = { value: tagTopM(piece), from: 'generator' };
  else said.heightM = byRule(tagTopM(piece), ofKind('defaultHeightM', 'apartmentHeightM'));

  const mapped = mappedRoofShape(piece.roof);
  const guess = guessedRoof(source, region);
  guess?.built.roof.dispose();
  guess?.built.infill.dispose();
  const shape = mapped ?? guess?.built.shape ?? 'flat';
  const isRuled =
    !mapped && hasShapes(look, block) && ruledShape(look!, buildingSeed(piece), block) === shape;
  if (mapped) said.roofShape = { value: mapped, from: 'mapped' };
  else if (isRuled && ruledKind(piece.sub))
    said.roofShape = byRule(shape, ofKind('roofShapes', 'apartmentRoofShapes'));
  if ((piece.roof?.heightM ?? 0) > 0) said.roofPitchDeg = { from: 'mapped' };
  else if (guess && look?.roofPitchDeg && ruledKind(piece.sub))
    said.roofPitchDeg = byRule(look.roofPitchDeg, 'roofPitchDeg');

  const seed = buildingSeed(outline);
  const roof = roofRuled(piece, look) ? ruledRoof(look, shape === 'flat', seed) : undefined;
  if (piece.roof?.colour || piece.roof?.material)
    said.roofColour = {
      ...(piece.roof.colour && { value: piece.roof.colour }),
      from: 'mapped',
    };
  else if (roof !== undefined)
    said.roofColour = byRule(
      hex(roof),
      shape === 'flat' && rules.flatRoofColours ? 'flatRoofColours' : 'roofColours',
    );

  const wall = wallRuled({ sub: outline.sub }, piece, look) ? ruledWall(look, seed) : undefined;
  if (piece.colour || piece.material)
    said.wallColour = { ...(piece.colour && { value: piece.colour }), from: 'mapped' };
  else if (wall !== undefined && Math.floor(source.kind ?? 0) === facadeKinds.plain)
    said.wallColour = byRule(hex(wall), 'wallColours');
  return said;
}
