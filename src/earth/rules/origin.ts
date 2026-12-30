import type { Rules } from '../contract';
import { packTerms } from './credit';
import versions from './pack-versions.json';

/** A name as it is compared: case, width and spaces aside. */
const fold = (name: string) => name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
/** The version of each regional set by its name (bench/earth-packs.ts writes both): so rules that
 * say they are one can be told without loading the sets. */
const sets = new Map(Object.entries(versions).map(([name, version]) => [fold(name), version]));

/** Whether these are a regional set to the last value, under its own name. */
export const isRegional = ({ name, version }: Pick<Rules, 'name' | 'version'>) =>
  sets.get(fold(name)) === version;

/** Rules from outside, a file or a link, as a visitor's own: nobody's credit line, and no name of
 * one of our sets. `author`, `source` and `licence` stay as what the visitor says. */
export function asVisitors(rules: Rules, ours: readonly Rules[]): Rules {
  const own = { ...rules };
  delete own.credit;
  const same = ours.find(({ name }) => fold(name) === fold(own.name));
  const taken = same ? same.version !== own.version : sets.has(fold(own.name));
  return taken ? { ...own, name: `${own.name} (a visitor’s)` } : own;
}

/** A regional set with its terms. */
export const asRegional = (rules: Rules): Rules => ({ ...rules, ...packTerms });
