import { DEFAULT_DENSITY, DENSITIES, type Density } from '../../citygen/land-use';
import { NAME_WORDS } from '../../citygen/names';
import { RADIAL_RIVER_MIN_BLOCKS, radialLines } from '../../citygen/radial';
import { isStreet, MAX_BLOCKS, MIN_BLOCKS, type StreetPlan } from '../../citygen/streets';
import { defaultScenario } from '../../fixtures/scenarios';
import type { Project } from '../../project/types';
import type { City, GeneratedCityOptions } from '../../schema';

export type Pattern = GeneratedCityOptions['pattern'];
export type Country = NonNullable<GeneratedCityOptions['country']>;

/** TASK-464: the New-city form's values and limits (owner decisions 1 to 3 and 7). */
export interface CityForm {
  name: string;
  pattern: Pattern;
  /** Blocks of about 150 m along each side of the square plan, or across the round one. */
  blocks: number;
  /** Residents a hectare inside the rim street (TASK-462). */
  density: Density;
  river: boolean;
  /** Theme, driving side and country together, by the importer's rules (TASK-461). */
  country: Country;
  /** TASK-463: bus lines over the plan's stops; buses run only with the engine's bus service,
   * off in the app. */
  busPlan: boolean;
  seed: number;
}

export const PATTERNS: { value: Pattern; label: string }[] = [
  { value: 'organic', label: 'Organic grid' },
  { value: 'radial', label: 'Radial' },
];
export const COUNTRIES: { value: Country; label: string }[] = [
  { value: 'de', label: 'Germany' },
  { value: 'gb', label: 'United Kingdom' },
  { value: 'us', label: 'United States' },
];
export { DENSITIES };
export const patternLabel = (pattern: Pattern) => PATTERNS.find((p) => p.value === pattern)!.label;
export const countryLabel = (country: Country) => COUNTRIES.find((c) => c.value === country)!.label;

/**
 * About how many roads the importer makes of a street plan, as the preview says it: its street
 * ways and the lot service roads TASK-462 adds, which grow with the area; tens from 200 up.
 * Fitted to seed 1 at density 150 (the density moves the count by a road or two) for each
 * pattern, river off and on: the organic grid at 4 to 28 blocks within 6.8 % (river off) and
 * 4.9 % (river on), the radial plan at 4 to 20 within 2.1 %. The radial count steps with its rings
 * and spokes, so a fit to the size alone misses it by 14 %.
 */
export function roadsForPlan(plan: StreetPlan) {
  const { pattern, blocks, river } = plan.options;
  const [perWay, perBlock, base] = ROAD_FITS[pattern][river ? 1 : 0];
  const roads = perWay * plan.ways.filter(isStreet).length + perBlock * blocks * blocks + base;
  return roads < 200 ? Math.round(roads) : Math.round(roads / 10) * 10;
}

/** [per street way, per block², constant], river off and on. */
const ROAD_FITS: Record<Pattern, [Fit, Fit]> = {
  organic: [
    [1.058, 2.028, 15.86],
    [0.2211, 3.822, 15.15],
  ],
  radial: [
    [2.186, 0, 0],
    [2.186, 0, 0],
  ],
};
type Fit = [number, number, number];

/**
 * The largest plan the dialog creates, 19 blocks (seed 1: 1,577 organic roads, 1,360 radial, since
 * TASK-462's lot service roads), until TASK-465's ladder measures a morning's drain and the
 * worker's heap above it. The preview draws up to the generator's limit.
 */
export const LARGEST_BLOCKS = 19;
/** The generator's range; a radial plan has a street name each, so it ends earlier, and with a
 * river it starts later: two rings leave the river no room. */
export function sizeRange(pattern: Pattern, river: boolean) {
  let max = MAX_BLOCKS;
  if (pattern === 'radial') while (radialLines(max) > NAME_WORDS.length) max--;
  return { min: pattern === 'radial' && river ? RADIAL_RIVER_MIN_BLOCKS : MIN_BLOCKS, max };
}
/** Why the size starts above the generator's least, or null. */
export const sizeNote = (pattern: Pattern, river: boolean) =>
  sizeRange(pattern, river).min > MIN_BLOCKS
    ? `With a river, a radial plan is at least ${RADIAL_RIVER_MIN_BLOCKS} blocks across, to leave the river room between its rings.`
    : null;
export const SEED_RANGE = { min: 1, max: 999_999 } as const;
/** The share of residents who travel, as the import wizard sets it. */
export const PERSONS_PER_RESIDENT = 0.15;

const SUFFIXES = ['burg', 'feld', 'dorf', 'heim', 'stadt'] as const;

/** An invented name from the generator's word list (TASK-425 rule 7), one for each seed. */
export function cityName(seed: number) {
  const word = NAME_WORDS[seed % NAME_WORDS.length]!;
  const suffix = SUFFIXES[Math.floor(seed / NAME_WORDS.length) % SUFFIXES.length]!;
  return `${word[0]!.toUpperCase()}${word.slice(1)}${suffix}`;
}

/** About 1,000 roads in an organic grid with a river in Germany and its bus plan. The 15-block
 * default passes the browser's 15 s first-frame gate (TASK-493). */
export function defaultForm(): CityForm {
  return {
    name: cityName(1),
    pattern: 'organic',
    blocks: 15,
    density: DEFAULT_DENSITY,
    river: true,
    country: 'de',
    busPlan: true,
    seed: 1,
  };
}

/** Why the form cannot create a city, or null. */
export function formError(form: CityForm): string | null {
  if (!form.name.trim()) return 'Give the city a name.';
  if (!Number.isSafeInteger(form.seed) || form.seed < SEED_RANGE.min || form.seed > SEED_RANGE.max)
    return `The seed is a whole number from ${SEED_RANGE.min} to ${SEED_RANGE.max.toLocaleString('en')}.`;
  const range = sizeRange(form.pattern, form.river);
  if (form.blocks > range.max) return `A radial plan is at most ${range.max} blocks across.`;
  if (form.blocks < range.min) return `Choose at least ${range.min} blocks.`;
  if (form.blocks > LARGEST_BLOCKS)
    return `Up to ${LARGEST_BLOCKS} blocks for now: larger cities are not yet measured in the browser.`;
  return null;
}

/** The generator's options, every one written, so the city carries the whole form. */
export function generatorOptions(form: CityForm): GeneratedCityOptions {
  const { pattern, seed, blocks, river, country, density } = form;
  return { pattern, seed, blocks, river, country, density };
}

/** The form that made a generated city, to make it again; null for any other city. Options a
 * city made before they existed lacks read as the generator reads them; the bus plan is on when
 * the city carries the stops it reads (a plan with no stop makes the same city either way). */
export function formOf(city: City): CityForm | null {
  const options = city.geo?.source.generator?.options;
  if (!options) return null;
  return {
    name: city.name,
    pattern: options.pattern,
    blocks: options.blocks,
    density: options.density ?? DEFAULT_DENSITY,
    river: options.river ?? false,
    country: options.country ?? 'de',
    busPlan: city.transit !== undefined,
    seed: options.seed,
  };
}

/** One line of a generated city's options, for the inspector. */
export function formSummary(form: CityForm) {
  return [
    patternLabel(form.pattern),
    form.pattern === 'radial'
      ? `${form.blocks} blocks across`
      : `${form.blocks} × ${form.blocks} blocks`,
    `${form.density} a hectare`,
    form.river ? 'river' : 'no river',
    countryLabel(form.country),
    form.busPlan ? 'bus plan' : 'no bus plan',
    `seed ${form.seed}`,
  ].join(' · ');
}

/** A new project from a generated city: the form's name, the demand seed equal to the city's. */
export function generatedProject(city: City, form: CityForm): Project {
  const scenario = defaultScenario('grid5x5', form.seed);
  scenario.id = 'generated';
  scenario.name = form.name.trim();
  scenario.demand.personsPerResident = PERSONS_PER_RESIDENT;
  return { city: { ...city, name: form.name.trim() }, scenarios: [scenario] };
}
