import { maker } from './credit';
import { hashText } from '../../geo/seed';
import { roofOrder } from '../../render3d/building-look';
import type { RuleName, Rules } from '../contract';
import { ruleNames } from './edit';

export { validateRules, limits, type Validated } from './validate';
export { applyArea, applyEdit, validateEdit, type ValidatedEdit } from './edit';
export { encodeRules, decodeRules } from './link';
export { agentPrompt, type Mapped, type Spot } from './agent';

/** What a set of rules draws, without who made it. */
export type RuleValues = Pick<Rules, RuleName | 'types'>;

/** The values in one text: the same for two sets that draw the same. */
export function valuesOf(rules: RuleValues): string {
  const colours = (list: Rules['wallColours'] | undefined) =>
    list?.map(({ colour, share }) => [colour.toLowerCase(), share]) ?? null;
  return JSON.stringify([
    rules.defaultHeightM,
    rules.apartmentHeightM ?? rules.defaultHeightM,
    ...[rules.roofShapes, rules.apartmentRoofShapes ?? rules.roofShapes].map((shares) =>
      roofOrder.map((shape) => shares[shape] ?? 0),
    ),
    rules.roofPitchDeg,
    ...[rules.roofColours, rules.flatRoofColours, rules.wallColours].map(colours),
    ...(rules.types ? [rules.types] : []),
  ]);
}

/** A name for the values of a set of rules: equal values, equal version, whatever the set is called.
 * It tells sets apart; it does not prove that one is ours (origin.ts `isRegional`). */
export function versionOf(rules: RuleValues): string {
  const text = valuesOf(rules);
  return [hashText(text), hashText(`#${text}`)]
    .map((n) => n.toString(36).padStart(7, '0'))
    .join('');
}

/** The rules with the version of their values. */
export const named = (rules: Omit<Rules, 'version'>): Rules => ({
  ...rules,
  version: versionOf(rules),
});

/** The rules without the types of buildings (docs/building-types.md): the picture before them. */
export const withoutTypes = (rules: Rules): Rules => named({ ...rules, types: 'none' });

/** The rules with `changed` filled in: those that draw otherwise than the region's own. */
export function withChanged(rules: Rules, regional: Rules): Rules {
  // What blocks and flat roofs are drawn with where they have no rule of their own.
  const whole = ({ apartmentHeightM, apartmentRoofShapes, flatRoofColours, ...own }: Rules) => ({
    ...own,
    apartmentHeightM: apartmentHeightM ?? own.defaultHeightM,
    apartmentRoofShapes: apartmentRoofShapes ?? own.roofShapes,
    flatRoofColours: flatRoofColours ?? own.roofColours,
  });
  const [mine, theirs] = [whole(rules), whole(regional)];
  const changed = ruleNames.filter(
    (key) => valuesOf({ ...theirs, [key]: mine[key] }) !== valuesOf(theirs),
  );
  const next = { ...rules, changed };
  if (!changed.length) delete (next as Rules).changed;
  return next;
}

/** The app's own look: every choice left to the generators. */
export const current: Rules = named({
  name: 'current',
  defaultHeightM: 10,
  roofShapes: {},
  roofPitchDeg: 0,
  roofColours: [],
  wallColours: [],
});

const evenly = (...colours: string[]) => colours.map((colour) => ({ colour, share: 1 }));

/** A simple default for anywhere in the world: houses of two storeys and blocks of four, as many
 * flat roofs as pitched ones, in quiet colours. */
export const plain: Rules = named({
  name: 'plain',
  author: maker,
  defaultHeightM: 6,
  apartmentHeightM: 12,
  roofShapes: { flat: 0.5, gabled: 0.33, hipped: 0.17 },
  roofPitchDeg: 25,
  roofColours: evenly('#8c6f60', '#9a8478', '#7a7570', '#a39a90'),
  flatRoofColours: evenly('#b8b4ac', '#c6c2ba', '#a9a6a0'),
  wallColours: evenly('#e8e2d6', '#ddd5c6', '#d2c8b8', '#efece6', '#c9c2b8'),
});
