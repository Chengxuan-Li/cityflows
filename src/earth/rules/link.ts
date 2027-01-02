import { roofOrder } from '../../render3d/building-look';
import type { RuleColour, Rules } from '../contract';
import { current, named, plain, withoutTypes } from './index';
import { packTerms } from './credit';
import { applyEdit, validateEdit } from './edit';
import { asRegional, asVisitors, isRegional } from './origin';
import { readRules } from './validate';

/** No longer text is read: more than the longest that rules within `limits` are written as, with four
 * texts of 200 characters at nine letters each, and 36 colours. */
const MOST = 12_000;
/** One letter a shape, in the order of `roofOrder`. */
const letters = 'fsglhpbm';
const texts = ['name', 'author', 'source', 'licence'] as const;

const writeShares = (shares: Rules['roofShapes']) =>
  [...letters]
    .map((letter, i) => [letter, shares[roofOrder[i]!] ?? 0] as const)
    .flatMap(([letter, share]) => (share ? [letter + share] : []))
    .join('');
const readShares = (text: string) =>
  Object.fromEntries(
    [...text.matchAll(/([fsglhpbm])([\d.e-]+)/g)].map(([, letter, share]) => [
      roofOrder[letters.indexOf(letter!)],
      amount(share),
    ]),
  );
const NO_TYPES = 'n~';
const write = (text = '') => encodeURIComponent(text).replace(/[~!'()*]/g, hexed);
const hexed = (c: string) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`;
const colours = (list: readonly RuleColour[] = []) =>
  list.map(({ colour, share }) => colour.slice(1) + (share === 1 ? '' : `*${share}`)).join('-');

/** The values of rules in a text of letters, digits and `-_.~*%`. */
export const encodeValues = (rules: Rules) =>
  [
    rules.defaultHeightM,
    rules.apartmentHeightM ?? '',
    // Those of blocks, where they have their own, after a `_`.
    writeShares(rules.roofShapes) +
      (rules.apartmentRoofShapes ? `_${writeShares(rules.apartmentRoofShapes)}` : ''),
    rules.roofPitchDeg,
    colours(rules.roofColours),
    // None of their own is empty; the generator's own is a 0.
    rules.flatRoofColours?.length === 0 ? '0' : colours(rules.flatRoofColours),
    colours(rules.wallColours),
  ].join('~');

/** The rules as a short text for a link's address (letters, digits and `-_.~*%` only): `p` and its
 * name for a regional set as it is, `r` and the texts for any other; an `n` before it where buildings
 * are to have no types. What a visitor changed is never written: it follows from the region's set. */
export function encodeRules(rules: Rules): string {
  const { types, ...typed } = rules;
  if (types) return `${NO_TYPES}${encodeRules(named(typed))}`;
  for (const known of [current, plain])
    if (rules.version === known.version && rules.name === known.name) return known.name;
  const terms = Object.entries(packTerms) as [keyof typeof packTerms, string][];
  const set = isRegional(rules) && terms.every(([key, text]) => rules[key] === text);
  const said = set ? [rules.name] : texts.map((key) => rules[key]);
  return [set ? 'p' : 'r', encodeValues(rules), ...said.map(write)].join('~').replace(/~+$/, '');
}

/** The page's address `link`, with the view it has and these rules, for an edit in JSON to be added
 * at its end: `decodeRules` reads both. It has no text of a stranger's: of the address it keeps the
 * view and the light alone, and of the rules the values. */
export function linkForEdit(link: string, rules: Rules): string {
  const text = encodeRules(rules);
  const before = rules.types ? NO_TYPES : '';
  const own = text.startsWith(`${before}r~`);
  const bare = own ? `${before}r~${encodeValues(rules)}`.replace(/~+$/, '') : text;
  const { origin, pathname, hash } = new URL(link);
  const fields = hash.slice(1).split('&');
  const ours = fields.filter((field) =>
    /^(at|scene|time|weather|terrain)=(?:[\w.,-]|%3A)+$/.test(field),
  );
  return `${origin}${pathname}#${[...ours, `r=${encodeURIComponent(bare)}`].join('&')}`;
}

/** The rules of such a text, with an edit in JSON made to them where one follows; null where either
 * is none. The reasons of the edit are a stranger's words and are left out. */
export function decodeRules(text: string): Rules | null {
  const at = text.indexOf('{');
  if (at < 0) return decodeWhole(text);
  const rules = decodeWhole(text.slice(0, at));
  const read = validateEdit(text.slice(at));
  if (!rules || !read.ok) return null;
  const { set, clear } = read.edit;
  return asVisitors(applyEdit(rules, { set, clear }), [current, plain]);
}

/** The rules of a text of `encodeRules`; null where it is none, or breaks a limit of a rules file. Only a
 * regional set to the last value comes back with the library's credit, whatever the text says of
 * itself; all others are a visitor's (`validateRules`), with the author the link gives. */
function decodeWhole(text: string): Rules | null {
  if (text.startsWith(NO_TYPES)) {
    const rules = text.length > MOST ? null : decodeWhole(text.slice(NO_TYPES.length));
    return rules && !rules.types ? withoutTypes(rules) : null;
  }
  if (text === current.name) return current;
  if (text === plain.name) return plain;
  if (text.length > MOST) return null;
  const [kind, ...rest] = text.split('~');
  if (kind !== 'r' && kind !== 'p') return null;
  const file = decodeValues(rest.slice(0, 7));
  if (!file) return null;
  try {
    rest.slice(7, 7 + (kind === 'p' ? 1 : texts.length)).forEach((part, i) => {
      if (part) file[texts[i]!] = decodeURIComponent(part);
    });
  } catch {
    return null;
  }
  const read = readRules(file);
  if (!read.ok) return null;
  return kind === 'p' && isRegional(read.rules)
    ? asRegional(read.rules)
    : asVisitors(read.rules, [current, plain]);
}

/** The fields of a rules file that `encodeValues` wrote; null where the text is none. */
export function decodeValues(parts: readonly string[]): Record<string, unknown> | null {
  const [height, block, shares = '', pitch, roof, flat, wall] = parts;
  const list = (part = '') =>
    part
      ? part.split('-').map((entry) => {
          const [colour, share] = entry.split('*');
          return { colour: `#${colour}`, share: share === undefined ? 1 : amount(share) };
        })
      : [];
  if (!/^([fsglhpbm][\d.e-]+)*(_([fsglhpbm][\d.e-]+)*)?$/.test(shares)) return null;
  const [house = '', flats] = shares.split('_');
  return {
    defaultHeightM: amount(height),
    ...(block && { apartmentHeightM: amount(block) }),
    roofShapes: readShares(house),
    ...(flats !== undefined && { apartmentRoofShapes: readShares(flats) }),
    roofPitchDeg: amount(pitch),
    ...{ roofColours: list(roof), wallColours: list(wall) },
    flatRoofColours: flat === '0' ? null : list(flat),
  };
}

/** A number written plainly; NaN, which no limit lets through, for anything else. */
const amount = (text = '') => (/^\d+(\.\d+)?(e-?\d+)?$/.test(text) ? Number(text) : NaN);
