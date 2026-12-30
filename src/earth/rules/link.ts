import { roofOrder } from '../../render3d/building-look';
import type { RuleColour, Rules } from '../contract';
import { current, plain } from './index';
import { packTerms } from './credit';
import { validateRules } from './validate';

/** One letter a shape, in the order of `roofOrder`. */
const letters = 'fsglhpbm';
const texts = ['name', 'author', 'source', 'licence', 'credit'] as const;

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
const write = (text = '') => encodeURIComponent(text).replace(/[~!'()*]/g, hexed);
const hexed = (c: string) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`;
const colours = (list: readonly RuleColour[] = []) =>
  list.map(({ colour, share }) => colour.slice(1) + (share === 1 ? '' : `*${share}`)).join('-');

/** The rules as a short text for a link's address (letters, digits and `-_.~*%` only). */
export function encodeRules(rules: Rules): string {
  for (const known of [current, plain])
    if (rules.version === known.version && rules.name === known.name) return known.name;
  const pack = rules.source === packTerms.source && rules.licence === packTerms.licence;
  const said = pack ? [rules.name] : texts.map((key) => rules[key]);
  const parts = [
    pack ? 'p' : 'r',
    rules.defaultHeightM,
    rules.apartmentHeightM ?? '',
    // Those of blocks, where they have their own, after a `_`.
    writeShares(rules.roofShapes) +
      (rules.apartmentRoofShapes ? `_${writeShares(rules.apartmentRoofShapes)}` : ''),
    rules.roofPitchDeg,
    ...[rules.roofColours, rules.flatRoofColours, rules.wallColours].map((list) => colours(list)),
    ...said.map(write),
  ];
  return parts.join('~').replace(/~+$/, '');
}

/** The rules of such a text; null where it is none, or breaks a limit of a rules file. */
export function decodeRules(text: string): Rules | null {
  if (text === current.name) return current;
  if (text === plain.name) return plain;
  if (text.length > 4000) return null;
  const [kind, height, block, shares = '', pitch, roof, flat, wall, ...said] = text.split('~');
  if (kind !== 'r' && kind !== 'p') return null;
  const list = (part = '') =>
    part
      ? part.split('-').map((entry) => {
          const [colour, share] = entry.split('*');
          return { colour: `#${colour}`, share: share === undefined ? 1 : amount(share) };
        })
      : [];
  if (!/^([fsglhpbm][\d.e-]+)*(_([fsglhpbm][\d.e-]+)*)?$/.test(shares)) return null;
  const [house = '', flats] = shares.split('_');
  const file: Record<string, unknown> = {
    defaultHeightM: amount(height),
    ...(block && { apartmentHeightM: amount(block) }),
    roofShapes: readShares(house),
    ...(flats !== undefined && { apartmentRoofShapes: readShares(flats) }),
    roofPitchDeg: amount(pitch),
    ...{ roofColours: list(roof), flatRoofColours: list(flat), wallColours: list(wall) },
  };
  try {
    said.slice(0, texts.length).forEach((part, i) => {
      if (part) file[texts[i]!] = decodeURIComponent(part);
    });
  } catch {
    return null;
  }
  const read = validateRules(kind === 'p' ? { ...packTerms, name: file.name, ...file } : file);
  return read.ok ? read.rules : null;
}

/** A number written plainly; NaN, which no limit lets through, for anything else. */
const amount = (text = '') => (/^\d+(\.\d+)?(e-?\d+)?$/.test(text) ? Number(text) : NaN);
