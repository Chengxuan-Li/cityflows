import { roofOrder } from '../../render3d/building-look';
import type { RuleColour, Rules } from '../contract';
import { current, named, plain } from './index';
import { asVisitors } from './origin';

/** The limits of a rules file: what a town can look like, with room for play. */
export const limits = {
  heightM: [2, 300],
  pitchDeg: [0, 70],
  share: [0, 1000],
  colours: 12,
  text: 200,
  /** Characters of the file. */
  file: 20_000,
} as const;

export type Validated = { ok: true; rules: Rules } | { ok: false; errors: string[] };

const texts = ['name', 'author', 'source', 'licence', 'credit'] as const;
const fields = new Set<string>([
  ...['version', ...texts, 'defaultHeightM', 'apartmentHeightM', 'roofShapes', 'roofPitchDeg'],
  ...['apartmentRoofShapes', 'roofColours', 'flatRoofColours', 'wallColours'],
]);
export const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
/** Control characters, the marks that turn the direction of a line, and halves of a character, which
 * no address can hold. */
const unseen = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;
/** A text from outside as it is kept: none where nothing of it can be seen. */
export const cleanText = (text: string) => text.replace(unseen, ' ').trim() || undefined;

/** Reads a rules file: the text of one, or its parsed content. Only known fields within `limits` get
 * through, copied one by one into a new object: nothing in the file is run, kept or followed. A field
 * that is left out keeps the generator's own look; the version is reckoned anew. What comes out is
 * the visitor's own: a `credit` in the file is passed over, and the name of one of our sets is marked
 * as a visitor's. */
export function validateRules(json: unknown): Validated {
  const read = readRules(json);
  return read.ok ? { ok: true, rules: asVisitors(read.rules, [current, plain]) } : read;
}

/** The object of a file, given as its text or its parsed content; a reason where there is none. */
export function objectOf(json: unknown): Record<string, unknown> | string {
  let given = json;
  if (typeof json === 'string') {
    if (json.length > limits.file) return 'The file is too long.';
    try {
      given = JSON.parse(json);
    } catch {
      return 'The file is not valid JSON.';
    }
  }
  return isObject(given) ? given : 'The file must hold one JSON object.';
}

/** The same without a look at whose rules they are. */
export function readRules(json: unknown): Validated {
  const errors: string[] = [];
  const file = objectOf(json);
  if (typeof file === 'string') return { ok: false, errors: [file] };
  for (const key of Object.keys(file).slice(0, 50))
    if (!fields.has(key)) errors.push(`"${key.slice(0, 40)}" is not a rule.`);

  const has = (key: string) => Object.hasOwn(file, key) && file[key] !== undefined;
  const number = (key: string, value: unknown, [low, high]: readonly [number, number]) => {
    if (typeof value === 'number' && value >= low && value <= high) return value;
    errors.push(`"${key}" must be a number from ${low} to ${high}.`);
    return undefined;
  };
  const text = (key: string) => {
    if (!has(key)) return undefined;
    const value = file[key];
    if (typeof value === 'string' && value.length <= limits.text) return cleanText(value);
    errors.push(`"${key}" must be a text of at most ${limits.text} characters.`);
    return undefined;
  };
  const colours = (key: string): RuleColour[] => {
    if (!has(key)) return [];
    const list = file[key];
    if (!Array.isArray(list) || list.length > limits.colours) {
      errors.push(`"${key}" must be a list of at most ${limits.colours} colours.`);
      return [];
    }
    return list.flatMap((entry: unknown, i) => {
      const { colour, share = 1 } = isObject(entry) ? entry : { colour: entry };
      if (typeof colour !== 'string' || !/^#[0-9a-f]{6}$/i.test(colour)) {
        errors.push(`"${key}" ${i + 1} must have a "colour" such as "#c8b9a0".`);
        return [];
      }
      const part = number(`${key} ${i + 1} share`, share, limits.share);
      return part === undefined ? [] : [{ colour: colour.toLowerCase(), share: part }];
    });
  };
  const shapes = (key: string): Rules['roofShapes'] => {
    const taken: Rules['roofShapes'] = {};
    if (!has(key)) return taken;
    const shares = file[key];
    if (!isObject(shares)) errors.push(`"${key}" must give a share to each roof shape.`);
    else
      for (const key of Object.keys(shares).slice(0, 50)) {
        const shape = roofOrder.find((name) => name === key);
        if (!shape) {
          errors.push(`"${key.slice(0, 40)}" is not a roof shape. Use ${roofOrder.join(', ')}.`);
          continue;
        }
        const share = number(`${key} ${shape}`, shares[shape], limits.share);
        if (share) taken[shape] = share;
      }
    return taken;
  };

  const heightM = has('defaultHeightM')
    ? number('defaultHeightM', file.defaultHeightM, limits.heightM)
    : 10;
  const blockM = has('apartmentHeightM')
    ? number('apartmentHeightM', file.apartmentHeightM, limits.heightM)
    : undefined;
  const pitch = has('roofPitchDeg')
    ? number('roofPitchDeg', file.roofPitchDeg, limits.pitchDeg)
    : 0;
  const rules: Omit<Rules, 'version'> = {
    name: 'Unnamed rules',
    defaultHeightM: heightM ?? 10,
    ...(blockM !== undefined && { apartmentHeightM: blockM }),
    roofShapes: shapes('roofShapes'),
    ...(has('apartmentRoofShapes') && { apartmentRoofShapes: shapes('apartmentRoofShapes') }),
    roofPitchDeg: pitch ?? 0,
    roofColours: colours('roofColours'),
    wallColours: colours('wallColours'),
  };
  // An empty list has always meant that they take `roofColours`: the generator's own is a null here.
  const ownFlat = has('flatRoofColours') && file.flatRoofColours === null;
  const flat = ownFlat ? [] : colours('flatRoofColours');
  if (ownFlat || flat.length) rules.flatRoofColours = flat;
  for (const key of texts) {
    const value = text(key);
    if (value) rules[key] = value;
  }
  if (!errors.length && ![...fields].slice(6).some(has)) errors.push('The file holds no rule.');
  return errors.length ? { ok: false, errors } : { ok: true, rules: named(rules) };
}
