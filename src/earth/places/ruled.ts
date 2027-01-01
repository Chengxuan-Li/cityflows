/** The rules each building of a tile is drawn by, where areas in it have their own. */
import type { Rules, TileFeatures } from '../contract';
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
