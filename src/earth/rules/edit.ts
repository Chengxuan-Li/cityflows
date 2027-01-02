import { DEFAULT_BUILDING_M } from '../../render/building-height';
import type { RuleEdit, RuleName, RuleReason, Rules } from '../contract';
import { named, type RuleValues } from './index';
import { cleanText, isObject, limits, objectOf, readRules } from './validate';

/** What each field is where it is left to the map and the generator. */
const own: Required<Pick<Rules, RuleName>> = {
  ...{ defaultHeightM: DEFAULT_BUILDING_M, apartmentHeightM: DEFAULT_BUILDING_M },
  ...{ roofShapes: {}, apartmentRoofShapes: {}, roofPitchDeg: 0 },
  ...{ roofColours: [], flatRoofColours: [], wallColours: [] },
};
/** The rules there are. */
export const ruleNames = Object.keys(own) as RuleName[];
const isRule = (key: unknown): key is RuleName =>
  typeof key === 'string' && Object.hasOwn(own, key);

/** The name of rules that were made from others here. */
export const changedName = (name: string) => name.replace(/( \(changed\))?$/, ' (changed)');

/** The rules with an edit made to them, as a new set; the given one stays as it is, for undo. */
export function applyEdit(rules: Rules, { set = {}, clear = [], why, evidence }: RuleEdit): Rules {
  const change: Partial<RuleValues> = { ...set };
  for (const key of clear) Object.assign(change, { [key]: own[key] });
  const values = { ...rules, ...change };
  // Blocks and flat roofs without a rule of their own follow the houses and the sloping roofs: when
  // those change, they get what they were drawn with, and stay.
  if ('defaultHeightM' in change) values.apartmentHeightM ??= rules.defaultHeightM;
  if ('roofShapes' in change) values.apartmentRoofShapes ??= rules.roofShapes;
  if ('roofColours' in change) values.flatRoofColours ??= rules.roofColours;

  const reasons = { ...rules.reasons };
  const reason: RuleReason = { ...(why && { why }), ...(evidence && { evidence }) };
  for (const key of Object.keys(change) as RuleName[])
    if (why || evidence) reasons[key] = reason;
    else delete reasons[key];
  delete values.reasons;
  if (Object.keys(reasons).length) values.reasons = reasons;
  const next = named(values);
  return next.version === rules.version ? next : { ...next, name: changedName(rules.name) };
}

/** The rules with an area's edit made to them, but not to what the visitor changed, which goes before it.
 * Both go before the type of a building, so the area's stand in `changed` too. */
export function applyArea(rules: Rules, { set = {}, clear = [], ...words }: RuleEdit): Rules {
  const held = new Set(rules.changed);
  const free = {
    set: Object.fromEntries(Object.entries(set).filter(([key]) => !held.has(key as RuleName))),
    clear: clear.filter((key) => !held.has(key)),
  };
  const names = [...(Object.keys(free.set) as RuleName[]), ...free.clear];
  if (!names.length) return rules;
  const next = applyEdit(rules, { ...free, ...words });
  return { ...next, changed: [...held, ...names] };
}

export type ValidatedEdit = { ok: true; edit: RuleEdit } | { ok: false; errors: string[] };

const fields = new Set(['set', 'clear', 'why', 'evidence']);

/** Reads an edit from outside, its text or its parsed content, as `validateRules` reads rules: known
 * fields within `limits` alone, copied one by one into a new object. */
export function validateEdit(json: unknown): ValidatedEdit {
  const file = objectOf(json);
  if (typeof file === 'string') return { ok: false, errors: [file] };
  const errors = Object.keys(file)
    .filter((key) => !fields.has(key))
    .slice(0, 50)
    .map((key) =>
      isRule(key)
        ? `"${key}" must stand within "set".`
        : `"${key.slice(0, 40)}" is no part of an edit.`,
    );
  const edit: RuleEdit = {};

  const given = file.set ?? {};
  if (!isObject(given)) errors.push('"set" must hold the rules to change.');
  else {
    const keys = Object.keys(given);
    const unknown = keys.filter((key) => !isRule(key)).slice(0, 50);
    errors.push(...unknown.map((key) => `"${key.slice(0, 40)}" is not a rule.`));
    if (keys.length && !unknown.length) {
      const read = readRules(given);
      if (!read.ok) errors.push(...read.errors);
      else
        edit.set = Object.fromEntries(
          keys.filter(isRule).map((key) => [key, read.rules[key] ?? own[key]]),
        );
    }
  }

  const clear = file.clear ?? [];
  if (!Array.isArray(clear)) errors.push('"clear" must be a list of rules.');
  else {
    for (const key of clear.slice(0, 50) as unknown[])
      if (!isRule(key))
        errors.push(`"clear" names ${JSON.stringify(key)?.slice(0, 40)}, which is not a rule.`);
      else if (isObject(given) && Object.hasOwn(given, key))
        errors.push(`"${key}" is both set and cleared.`);
    const names = [...new Set(clear as unknown[])].filter(isRule);
    if (names.length) edit.clear = names;
  }

  for (const key of ['why', 'evidence'] as const) {
    const text = file[key] ?? '';
    if (typeof text !== 'string' || text.length > limits.text)
      errors.push(`"${key}" must be a text of at most ${limits.text} characters.`);
    else {
      const clean = cleanText(text);
      if (clean) edit[key] = clean;
    }
  }
  if (!errors.length && !edit.set && !edit.clear) errors.push('The edit changes no rule.');
  return errors.length ? { ok: false, errors } : { ok: true, edit };
}
