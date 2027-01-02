/** The rules each building of a tile is drawn by, where areas in it have their own. */
import { lookOf, type BuildingLook } from '../../render3d/building-look';
import type { ContextAreaFeature } from '../../schema/city';
import type { Rules, TileFeatures } from '../contract';
import { ruledBuildings } from '../rules/apply';
import { applyEdit } from '../rules/edit';

/** By a building's `ref`: the tile's rules, with the edit for that building made to them. */
export function rulesByBuilding(
  { edits }: Pick<TileFeatures, 'edits'>,
  rules: Rules,
): (ref?: string) => Rules {
  if (!edits?.length) return () => rules;
  const own = new Map<string, Rules>();
  for (const { edit, refs } of edits) {
    const edited = applyEdit(rules, edit);
    for (const ref of refs) own.set(ref, edited);
  }
  return (ref) => (ref && own.get(ref)) || rules;
}

/** `ruledBuildings` under the rules of each: all of one set of rules at a time, each back in its place. */
export function ruledEach(
  buildings: readonly ContextAreaFeature[],
  { edits, roofShapeUnmapped }: Pick<TileFeatures, 'edits' | 'roofShapeUnmapped'>,
  rules: Rules,
): ContextAreaFeature[] {
  const rulesOf = rulesByBuilding({ edits }, rules);
  const made = [...buildings];
  for (const own of new Set(buildings.map(({ ref }) => rulesOf(ref)))) {
    const at = buildings.flatMap(({ ref }, i) => (rulesOf(ref) === own ? [i] : []));
    const ruled = ruledBuildings(
      at.map((i) => buildings[i]!),
      own,
      roofShapeUnmapped,
    );
    at.forEach((i, k) => (made[i] = ruled[k]!));
  }
  return made;
}
/** The look of the walls and roofs, for all or for each. */
export function looksOf(
  { edits }: Pick<TileFeatures, 'edits'>,
  rules: Rules,
): BuildingLook | ((building: { ref?: string }) => BuildingLook | undefined) | undefined {
  if (!edits?.length) return lookOf(rules);
  const rulesOf = rulesByBuilding({ edits }, rules);
  const looks = new Map<Rules, BuildingLook | undefined>();
  return ({ ref }) => {
    const own = rulesOf(ref);
    if (!looks.has(own)) looks.set(own, lookOf(own));
    return looks.get(own);
  };
}
