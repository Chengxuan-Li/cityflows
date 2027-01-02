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
 * type (`ruledBuildings` gives it). */
export function looksOf(
  rules: Rules,
): BuildingLook | ((building: { ref?: string }) => BuildingLook | undefined) | undefined {
  const plain = lookOf(rules);
  if (rules.types === 'none') return plain;
  const byType = new Map<string, BuildingLook>();
  return (building) => {
    const type = typeOf(building as { type?: string });
    if (!type) return plain;
    let look = byType.get(type.id);
    if (!look) byType.set(type.id, (look = typedLook(type, rules)));
    return look;
  };
}
