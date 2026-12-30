import type { Rules } from '../contract';
import { packTerms } from './credit';
import { digestOf } from './digest';
import { valuesOf } from './index';
import digests from './pack-digests.json';

/** A name as it is compared: case, width and spaces aside. */
const fold = (name: string) => name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
/** The mark of each regional set's values by its name (bench/earth-packs.ts writes both): so rules
 * that say they are one can be told without loading the sets. */
const sets = new Map(Object.entries(digests).map(([name, mark]) => [fold(name), mark]));
/** 128 bits of SHA-256: values that share a mark with a set cannot be made up. */
export const markOf = (rules: Rules) => digestOf(valuesOf(rules)).slice(0, 32);

/** Whether these are a regional set to the last value, under its own name. */
export function isRegional(rules: Rules) {
  const mark = sets.get(fold(rules.name));
  return mark !== undefined && mark === markOf(rules);
}

/** Rules from outside, a file or a link, as a visitor's own: nobody's credit line, and no name of
 * one of our sets. `author`, `source` and `licence` stay as what the visitor says. */
export function asVisitors(rules: Rules, ours: readonly Rules[]): Rules {
  const own = { ...rules };
  delete own.credit;
  const same = ours.find(({ name }) => fold(name) === fold(own.name));
  const taken = same ? same.version !== own.version : sets.has(fold(own.name));
  return taken ? { ...own, name: `${own.name} (a visitor’s)` } : own;
}

/** The line that says what rules were made from, for a proposal of rules that began with `shown`;
 * undefined unless that was a regional set or a panel change of one: only those have a credit. */
export const basisOf = (shown: Rules): string | undefined =>
  shown.credit && `Based on: ${shown.name}, ${shown.credit}`;

/** A regional set with its terms. */
export const asRegional = (rules: Rules): Rules => ({ ...rules, ...packTerms });
