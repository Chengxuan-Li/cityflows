import { createRandom, type Random } from '../../geo/random';
import type { Tags } from '../streets';
import {
  STYLE_TAGS,
  type BuildingRole,
  type Footprint,
  type Params,
  type RoleStyle,
  type StyleOverrides,
  type StyleTable,
  type StyleTag,
  type Weights,
} from './types';

/**
 * TASK-556: style mapping. Each building's tags are drawn from its morphology's table for its role:
 * one weighted value per tag, a storey count and a year, from a random stream of its own seeded by
 * the style seed and its id, so the same seeds give the same tags and a new style seed rerolls the
 * tags of the same outlines. `UNSET` among a tag's values leaves the tag out, so that the Model
 * city's rules choose. The lab's weights replace the table's value by value.
 */

/** TASK-570: a morphology's design theme for a building of `role` under `params` (a preset's
 * parameters tell the preset), or undefined for none: an id of the Model city's themes (src/schema
 * `buildingThemes`; this folder imports no schema, tests/citygen/T570-themes.test.ts checks the
 * ids), written as `building:architecture`. */
export type ThemeRule = (role: BuildingRole, params: Params) => string | undefined;
/** TASK-572: whether a building of `role` under `params` leaves its wall and roof colours and materials to the theme (a mapped tag wins over a theme's palette). */
export type ThemeBare = (role: BuildingRole, params: Params) => boolean;
const themeRules = new WeakMap<StyleTable, { rule: ThemeRule; bare?: ThemeBare | undefined }>();

/** TASK-570: `table` with its morphology's theme rule (`ThemeRule`); `styleTags` writes it. */
export function themed<T extends StyleTable>(table: T, rule: ThemeRule, bare?: ThemeBare): T {
  themeRules.set(table, { rule, bare });
  return table;
}

const BARE_TAGS = ['building:material', 'building:colour', 'roof:material', 'roof:colour'];

/** A value that writes no tag. */
export const UNSET = '-';

/** The roles whose storeys follow the morphology's `minLevels` and `maxLevels`. */
const MAIN_ROLES: BuildingRole[] = ['house', 'townhouse', 'apartments', 'shop'];

export function weightsOf(
  table: StyleTable,
  overrides: StyleOverrides | undefined,
  role: BuildingRole,
  tag: StyleTag,
): Weights {
  const base = table[role]?.tags[tag] ?? {};
  return { ...base, ...(overrides?.[role]?.[tag] ?? {}) };
}

/** A weighted draw; null where every weight is 0. Values in their table's order. */
export function drawWeighted(weights: Weights, random: Random): string | null {
  const entries = Object.entries(weights).filter(([, w]) => w > 0);
  if (!entries.length) return null;
  let u = random.next() * entries.reduce((s, [, w]) => s + w, 0);
  for (const [value, w] of entries) if ((u -= w) < 0) return value;
  return entries.at(-1)![0];
}

/** The storeys a building of this role draws between. */
export function levelsOf(style: RoleStyle, role: BuildingRole, params: Params): [number, number] {
  if (MAIN_ROLES.includes(role) && params.minLevels !== undefined && params.maxLevels !== undefined)
    return [
      Math.min(params.minLevels, params.maxLevels),
      Math.max(params.minLevels, params.maxLevels),
    ];
  return [style.levels[0], style.levels[1]];
}

/** The tags of one building. */
export function styleTags(
  building: Pick<Footprint, 'id' | 'role'>,
  table: StyleTable,
  overrides: StyleOverrides | undefined,
  params: Params,
  styleSeed: number,
): Tags {
  const style = table[building.role];
  if (!style) throw new Error(`No style for the role ${building.role}`);
  const random = createRandom(styleSeed).derive(`building:${building.id}`);
  const tags: Tags = [];
  for (const tag of STYLE_TAGS) {
    // Every tag draws, set or not, so that one weight changes no other tag's draw.
    const value = drawWeighted(weightsOf(table, overrides, building.role, tag), random.derive(tag));
    if (value === null || value === UNSET) continue;
    tags.push([tag, value]);
  }
  if (!tags.some(([k]) => k === 'building')) tags.unshift(['building', 'yes']);
  const [lo, hi] = levelsOf(style, building.role, params);
  const levels = lo + Math.floor(random.derive('levels').next() * (hi - lo + 1));
  tags.splice(1, 0, ['building:levels', String(levels)]);
  const year =
    style.built[0] +
    Math.floor(random.derive('built').next() * (style.built[1] - style.built[0] + 1));
  tags.push(['start_date', String(year)]);
  if (style.fixed) tags.push(...style.fixed);
  // TASK-570: the design theme, and a themed mansard's storeys (OSM counts them apart from
  // `building:levels`): one, two over six storeys or more (Paris's combles). No draws: the other
  // tags stay as they were.
  const themeRule = themeRules.get(table);
  const theme = themeRule?.rule(building.role, params);
  if (theme) {
    // The draws are made, so no other tag moves; the tags are dropped after.
    if (themeRule!.bare?.(building.role, params))
      for (let i = tags.length - 1; i >= 0; i--)
        if (BARE_TAGS.includes(tags[i]![0])) tags.splice(i, 1);
    tags.push(['building:architecture', theme]);
    const shape = tags.find(([k]) => k === 'roof:shape')?.[1];
    if ((shape === 'mansard' || shape === 'gambrel') && !tags.some(([k]) => k === 'roof:levels'))
      tags.push(['roof:levels', levels >= 6 ? '2' : '1']);
  }
  return tags;
}
