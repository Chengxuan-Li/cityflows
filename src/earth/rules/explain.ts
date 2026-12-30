import { isBlock, mappedHeightM, outlineM2, ruleHeightM } from '../../render/building-height';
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
import type { Rules, TileFeatures } from '../contract';
import { ruledBuildings } from './apply';

/** Where a value that is drawn comes from: the map, the rules, or the generator's own guess. */
export type From = 'mapped' | 'rule' | 'generator';
export interface Said<T> {
  /** Absent where the generator chooses: it looks at the neighbours too. */
  value?: T;
  from: From;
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
  said.heightM =
    mappedM !== undefined
      ? { value: mappedM, from: 'mapped' }
      : { value: tagTopM(piece), from: ruledM === undefined ? 'generator' : 'rule' };

  const mapped = mappedRoofShape(piece.roof);
  const guess = guessedRoof(source, region);
  guess?.built.roof.dispose();
  guess?.built.infill.dispose();
  const shape = mapped ?? guess?.built.shape ?? 'flat';
  const block = isBlock(piece.sub, outlineM2(piece.rings));
  const byRule =
    !mapped && hasShapes(look, block) && ruledShape(look!, buildingSeed(piece), block) === shape;
  if (mapped) said.roofShape = { value: mapped, from: 'mapped' };
  else if (byRule && ruledKind(piece.sub)) said.roofShape = { value: shape, from: 'rule' };
  if ((piece.roof?.heightM ?? 0) > 0) said.roofPitchDeg = { from: 'mapped' };
  else if (guess && look?.roofPitchDeg && ruledKind(piece.sub))
    said.roofPitchDeg = { value: look.roofPitchDeg, from: 'rule' };

  const seed = buildingSeed(outline);
  const roof = roofRuled(piece, look) ? ruledRoof(look, shape === 'flat', seed) : undefined;
  if (piece.roof?.colour || piece.roof?.material)
    said.roofColour = {
      ...(piece.roof.colour && { value: piece.roof.colour }),
      from: 'mapped',
    };
  else if (roof !== undefined) said.roofColour = { value: hex(roof), from: 'rule' };

  const wall = wallRuled({ sub: outline.sub }, piece, look) ? ruledWall(look, seed) : undefined;
  if (piece.colour || piece.material)
    said.wallColour = { ...(piece.colour && { value: piece.colour }), from: 'mapped' };
  else if (wall !== undefined && Math.floor(source.kind ?? 0) === facadeKinds.plain)
    said.wallColour = { value: hex(wall), from: 'rule' };
  return said;
}
