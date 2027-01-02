/** Reads a file of the library into a type. That the file is right is for check.ts, in the tests: here
 * nothing is looked over again on a visitor's time. */
import type { BuildingTheme } from '../../schema';
import { themes } from '../../render3d/themes';
import type { BuildingType } from '.';

type Plain = Record<string, unknown>;
const isPlain = (x: unknown): x is Plain =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/** What a file holds: a type whose colours are texts and, where it says `like`, with only what is
 * different from that theme. */
export type TypeFile = Pick<BuildingType, 'id' | 'name' | 'author' | 'source' | 'licence'> & {
  like?: BuildingTheme;
  facade?: Plain;
  roof: Plain;
  parts?: Plain[];
  floors: BuildingType['floors'];
};

/** `over` laid on `under`: objects field by field at every depth, anything else as a whole; `null` takes a
 * field away. */
export function laidOver(under: unknown, over: unknown): unknown {
  if (!isPlain(over)) return over;
  const made: Plain = isPlain(under) ? { ...under } : {};
  for (const [key, value] of Object.entries(over))
    if (value === null) delete made[key];
    else made[key] = laidOver(made[key], value);
  return made;
}

/** With each colour `#rrggbb` as its number. */
export function withColours(value: unknown): unknown {
  if (typeof value === 'string')
    return /^#[\da-f]{6}$/i.test(value) ? parseInt(value.slice(1), 16) : value;
  if (Array.isArray(value)) return value.map(withColours);
  return isPlain(value)
    ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, withColours(one)]))
    : value;
}

export function readType(file: TypeFile): BuildingType {
  const { facade, roof } = file.like ? themes[file.like] : {};
  return {
    ...file,
    facade: laidOver(facade, withColours(file.facade ?? {})),
    roof: laidOver(roof, withColours(file.roof)),
    parts: withColours(file.parts ?? []),
  } as BuildingType;
}
