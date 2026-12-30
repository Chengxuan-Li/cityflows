/** What the page says of whose the rules are. It goes by where they came from, which the page knows,
 * and never by what they say of themselves: anyone can write a name, a source or a credit into a
 * file or a link. */
import type { Rules } from '../contract';
import { plain, versionOf, type RuleValues } from '../rules';
import { packTerms } from '../rules/credit';
import { isRegional } from '../rules/origin';

/** `place`: the place's own rules, or those with some of their values moved here; `moved`: such ones
 * that came with a link; `link`: other ones that did; `pasted`: a visitor's file. */
export type Origin = 'place' | 'moved' | 'link' | 'pasted';

export interface Whose {
  /** For the panel. */
  title: string;
  /** The same in short, for a line about one value. */
  name: string;
  /** What stands under the title: the library's credit as we state it, or what the rules say of
   * themselves, told as theirs. */
  line?: string;
}

/** The place's own set, by its region alone. */
export const regionOf = ({ name, source }: Rules) =>
  source === packTerms.source ? name : name.replace(plain.name, 'World default style');

const sourceGiven = ({ source, licence }: Rules) =>
  source && `source given: ${[source, licence].filter(Boolean).join(', ')}`;

export function whose(rules: Rules, origin: Origin, own: Rules): Whose {
  if (origin === 'place' || origin === 'moved') {
    const name = regionOf(own) + (rules.version === own.version ? '' : ' (changed)');
    return {
      title: own.source === packTerms.source ? `Regional style: ${name}` : name,
      name,
      line: origin === 'place' ? own.credit : sourceGiven(own),
    };
  }
  // Another region's set, to the last value.
  if (isRegional(rules))
    return { title: `Regional style: ${rules.name}`, name: rules.name, line: packTerms.credit };
  const { name, author } = rules;
  const says = [author && `says: by ${author}`, sourceGiven(rules)].filter(Boolean);
  return {
    title: `${origin === 'pasted' ? 'Pasted rules' : 'Rules from a visitor'}: ${name}`,
    name: `${name.replace(/ \(a visitor’s\)/, '')} (a visitor’s rules)`,
    ...(says.length && { line: says.join('; ') }),
  };
}

/** The rules the panel has controls for. */
const each: (keyof RuleValues)[][] = [
  ['defaultHeightM', 'apartmentHeightM'],
  ['roofShapes', 'apartmentRoofShapes'],
  ...(['roofPitchDeg', 'roofColours', 'flatRoofColours', 'wallColours'] as const).map((key) => [
    key,
  ]),
];

/** Whether rules of a link are the place's own with some values moved: at least half of them are
 * still the place's. It is the values that are compared, not the names. */
export function isChangeOf(rules: Rules, own: Rules) {
  const kept = each.filter((keys) => {
    const values = Object.fromEntries(keys.map((key) => [key, rules[key]]));
    return versionOf({ ...own, ...values }) === own.version;
  });
  return kept.length >= each.length / 2;
}
