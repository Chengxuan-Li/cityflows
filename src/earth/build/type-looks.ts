/** The building types (../types, docs/building-types.md) as the drawing takes them: each is a look of its
 * own in the shader's table (src/render3d/themes `addLooks`), and a building with a type has its roof
 * shapes, pitch and colours from the type, except where the visitor changed that rule. Whoever builds
 * or draws buildings of this page imports this file, so that all of them have the same table. */
import { lookOf, type BuildingLook } from '../../render3d/building-look';
import { addLooks } from '../../render3d/themes';
import type { RuleName, Rules } from '../contract';
import { allTypes, typeOf, type BuildingType } from '../types';

addLooks(allTypes);

/** The look of a building of `type` under `rules`: the type's own, with each rule that the visitor or an
 * accepted area changed (`Rules.changed`) in its place. No colours of the rules otherwise: the type's
 * walls and roof finishes have their own. */
export function typedLook(type: BuildingType, rules: Rules): BuildingLook {
  const changed = (name: RuleName) => !!rules.changed?.includes(name);
  const flats = changed('apartmentRoofShapes')
    ? rules.apartmentRoofShapes
    : // Blocks follow the houses where the rules name no shares for them.
      changed('roofShapes') && !rules.apartmentRoofShapes
      ? undefined
      : type.roof.shapes;
  const flat = changed('flatRoofColours') ? rules.flatRoofColours : undefined;
  return {
    typed: true,
    roofShapes: changed('roofShapes') ? rules.roofShapes : type.roof.shapes,
    ...(flats && { apartmentRoofShapes: flats }),
    roofPitchDeg: changed('roofPitchDeg') ? rules.roofPitchDeg : type.roof.pitchDeg,
    roofColours: changed('roofColours') ? rules.roofColours : [],
    ...(flat && { flatRoofColours: flat }),
    wallColours: changed('wallColours') ? rules.wallColours : [],
  };
}

/** The look of the walls and roofs under `rules`: one for all, or each building's where some have a
 * type (`ruledBuildings` gives it). `rulesOf`: the rules of a building by its `ref`, where an accepted
 * area gives some of them rules of their own (src/earth/places). */
export function looksOf(
  rules: Rules,
  rulesOf?: (ref?: string) => Rules,
): BuildingLook | ((building: { ref?: string }) => BuildingLook | undefined) | undefined {
  if (!rulesOf && rules.types === 'none') return lookOf(rules);
  /** By the rules, then by the type's id; '' for none. */
  const looks = new Map<Rules, Map<string, BuildingLook | undefined>>();
  return (building) => {
    const own = rulesOf?.(building.ref) ?? rules;
    const type = own.types === 'none' ? undefined : typeOf(building as { type?: string });
    let byType = looks.get(own);
    if (!byType) looks.set(own, (byType = new Map()));
    const id = type?.id ?? '';
    if (!byType.has(id)) byType.set(id, type ? typedLook(type, own) : lookOf(own));
    return byType.get(id);
  };
}
