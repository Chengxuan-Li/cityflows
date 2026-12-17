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
  return tags;
}
