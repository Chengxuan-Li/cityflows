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
import { typeOf } from '../types';
import { ruledBuildings } from './apply';

/** Where a value that is drawn comes from: the map, the rules, the type of the building, or the
 * generator's own guess. */
export type From = 'mapped' | 'rule' | 'type' | 'generator';
export interface Said<T> {
  /** Absent where the generator chooses: it looks at the neighbours too. */
  value?: T;
  from: From;
  by?: By;
}
/** Who decided a value, the first of these layers that had one (src/earth/places), and why. The words
 * are of whoever made the entry or the edit. */
export interface By extends RuleReason {
  layer: 'correction' | 'mapped' | 'exception' | 'area' | 'type' | 'region' | 'generator';
  author?: string;
}
export type ExplainedValue = 'heightM' | 'roofShape' | 'roofPitchDeg' | 'roofColour' | 'wallColour';
/** Tells who decided a value; `flat` is whether the roof that is drawn is. Undefined: nobody but the
 * map, the region's rules and the generator. */
export type Decided = (value: ExplainedValue, from: From, flat: boolean) => By | undefined;
export interface Explained {
  heightM: Said<number>;
  roofShape: Said<string>;
  roofPitchDeg: Said<number>;
  roofColour: Said<string>;
  wallColour: Said<string>;
  /** The type it was given, where its place has types (src/earth/types). */
  type?: { id: string; name: string };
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
  decided?: Decided,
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
  const own = { from: 'generator', by: { layer: 'generator' } } as const;
  const map = { from: 'mapped', by: { layer: 'mapped' } } as const;
  const byRule = <T>(value: T, rule: RuleName): Said<T> => {
    // Whoever made an edit is not the author of the set it was made to.
    const reason = rules.reasons?.[rule] ?? (rules.author ? { author: rules.author } : {});
    return { value, from: 'rule', by: { layer: 'region', ...reason } };
  };
  const said: Explained = {
    ...{ heightM: own, roofShape: own, roofPitchDeg: own, roofColour: own, wallColour: own },
    rules: { name: rules.name, ...(rules.credit && { credit: rules.credit }) },
  };
  const type = typeOf(drawn[0]!);
  if (type) said.type = { id: type.id, name: type.name };
  /** What neither the map nor a changed rule gave is its type's. */
  const byType = <T>(one: Said<T>, rule: RuleName): Said<T> => {
    if (!type || one.from === 'mapped' || rules.changed?.includes(rule)) return one;
    const { value } = one;
    const { author } = type;
    return { ...(value !== undefined && { value }), from: 'type', by: { layer: 'type', author } };
  };
  /** With who decided each value, where someone other than the map and the rules did. */
  const told = (flat: boolean): Explained => {
    const by = <T>(value: ExplainedValue, one: Said<T>): Said<T> => ({
      ...one,
      by: decided?.(value, one.from, flat) ?? one.by,
    });
    return {
      heightM: by('heightM', said.heightM),
      roofShape: by('roofShape', said.roofShape),
      roofPitchDeg: by('roofPitchDeg', said.roofPitchDeg),
      roofColour: by('roofColour', said.roofColour),
      wallColour: by('wallColour', said.wallColour),
      ...(said.type && { type: said.type }),
      rules: said.rules,
    };
  };
  if (!source) return told(false);
  const { piece, outline } = source;

  // The piece as it was mapped: `ruledBuildings` wrote its height in where there was none.
  const given = building.parts?.find(({ ref }) => ref && ref === piece.ref) ?? building;
  const mappedM = mappedHeightM(given) ?? mappedHeightM(building);
  const ruledM = ruleHeightM(given, rules);
  const block = isBlock(piece.sub, outlineM2(piece.rings));
  /** The rule of its kind: blocks without one of their own follow the houses. */
  const ofKind = (houses: RuleName, blocks: RuleName) =>
    block && rules[blocks] !== undefined ? blocks : houses;
  if (mappedM !== undefined) said.heightM = { value: mappedM, ...map };
  // A rule of the generator's own height changes nothing (apply.ts).
  else if (ruledM === undefined || ruledM === DEFAULT_BUILDING_M)
    said.heightM = { value: tagTopM(piece), ...own };
  else said.heightM = byRule(tagTopM(piece), ofKind('defaultHeightM', 'apartmentHeightM'));

  const mapped = mappedRoofShape(piece.roof);
  const guess = guessedRoof(source, region);
  guess?.built.roof.dispose();
  guess?.built.infill.dispose();
  const shape = mapped ?? guess?.built.shape ?? 'flat';
  const isRuled =
    !mapped && hasShapes(look, block) && ruledShape(look!, buildingSeed(piece), block) === shape;
  if (mapped) said.roofShape = { value: mapped, ...map };
  else if (isRuled && ruledKind(piece.sub))
    said.roofShape = byRule(shape, ofKind('roofShapes', 'apartmentRoofShapes'));
  if ((piece.roof?.heightM ?? 0) > 0) said.roofPitchDeg = map;
  else if (guess && look?.roofPitchDeg && ruledKind(piece.sub))
    said.roofPitchDeg = byRule(look.roofPitchDeg, 'roofPitchDeg');

  const seed = buildingSeed(outline);
  const roof = roofRuled(piece, look) ? ruledRoof(look, shape === 'flat', seed) : undefined;
  if (piece.roof?.colour || piece.roof?.material)
    said.roofColour = {
      ...(piece.roof.colour && { value: piece.roof.colour }),
      ...map,
    };
  else if (roof !== undefined)
    said.roofColour = byRule(
      hex(roof),
      shape === 'flat' && rules.flatRoofColours ? 'flatRoofColours' : 'roofColours',
    );

  const wall = wallRuled({ sub: outline.sub }, piece, look) ? ruledWall(look, seed) : undefined;
  if (piece.colour || piece.material)
    said.wallColour = { ...(piece.colour && { value: piece.colour }), ...map };
  else if (wall !== undefined && Math.floor(source.kind ?? 0) === facadeKinds.plain)
    said.wallColour = byRule(hex(wall), 'wallColours');
  if (type) {
    const flat = shape === 'flat';
    said.heightM = byType(said.heightM, block ? 'apartmentHeightM' : 'defaultHeightM');
    if (said.heightM.from === 'type') said.heightM.value = tagTopM(piece);
    said.roofShape = byType(
      { ...said.roofShape, value: shape },
      block ? 'apartmentRoofShapes' : 'roofShapes',
    );
    said.roofPitchDeg = byType(said.roofPitchDeg, 'roofPitchDeg');
    said.roofColour = byType(said.roofColour, flat ? 'flatRoofColours' : 'roofColours');
    said.wallColour = byType(said.wallColour, 'wallColours');
  }
  return told(shape === 'flat');
}
