/** What the page says of whose the rules are. It goes by where they came from, which the page knows,
 * and never by what they say of themselves: anyone can write a name, a source or a credit into a
 * file or a link. */
import type { Rules } from '../contract';
import { plain, versionOf, type RuleValues } from '../rules';
import { packTerms } from '../rules/credit';

/** `place`: the place's own rules, or those with some of their values moved. */
export type Origin = 'place' | 'pasted' | 'link';

export interface Whose {
  /** For the panel. */
  title: string;
  /** The same in short, for a line about one value. */
  name: string;
  /** The library's credit, as we state it. */
  credit?: string;
  /** What the rules say of their author: theirs, not ours. */
  claim?: string;
}

/** The place's own set, by its region alone. */
export const regionOf = ({ name, source }: Rules) =>
  source === packTerms.source ? name : name.replace(plain.name, 'World default style');

const asked = { pasted: 'Pasted rules', link: 'Rules from a visitor' };

export function whose(rules: Rules, origin: Origin, own: Rules): Whose {
  if (origin === 'place') {
    const name = regionOf(own) + (rules.version === own.version ? '' : ' (changed)');
    return {
      title: own.source === packTerms.source ? `Regional style: ${name}` : name,
      name,
      ...(own.credit && { credit: own.credit }),
    };
  }
  const title = `${asked[origin]}: ${rules.name}`;
  return { title, name: title, ...(rules.author && { claim: `says: by ${rules.author}` }) };
}

/** The rules the panel has controls for. */
const each: (keyof RuleValues)[][] = [
  ['defaultHeightM', 'apartmentHeightM'],
  ...(['roofShapes', 'roofPitchDeg', 'roofColours', 'flatRoofColours', 'wallColours'] as const).map(
    (key) => [key],
  ),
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
