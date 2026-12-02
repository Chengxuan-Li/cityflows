import { NAME_WORDS } from '../../citygen/names';
import { MAX_BLOCKS, MIN_BLOCKS } from '../../citygen/streets';
import { defaultScenario } from '../../fixtures/scenarios';
import type { Project } from '../../project/types';
import type { City, GeneratedCityOptions } from '../../schema';

/**
 * TASK-464: the New-city form's values and limits. Only what the generator on main writes is
 * offered: the organic grid, its size and seed, and the city's name. Country, water, density and
 * transit join when TASK-461 phase 3, 462 and 463 give the generator those options.
 */
export interface CityForm {
  name: string;
  /** Blocks of about 150 m along each side of the square plan. */
  blocks: number;
  seed: number;
}

/** Importer roads for a plan of `blocks` a side: a fit to seed 1 at 4, 9, 12, 16, 19 and 20
 * blocks (84 to 1,546 roads, within 7 %); the preview says "about". */
export const roadsForBlocks = (blocks: number) =>
  Math.round(3.613 * blocks * blocks + 5.04 * blocks);

/** The smallest plan with at least `roads` roads, within the generator's limits. */
export function blocksForRoads(roads: number) {
  let blocks = MIN_BLOCKS;
  while (blocks < MAX_BLOCKS && roadsForBlocks(blocks) < roads) blocks++;
  return blocks;
}

/**
 * The largest plan the dialog creates: about 1,500 roads (19 blocks, 1,402 roads at seed 1) until
 * TASK-465's ladder measures a morning's drain and the worker's heap above it. The preview draws
 * up to the generator's limit.
 */
export const LARGEST_BLOCKS = 19;
export const SIZE_RANGE = { min: MIN_BLOCKS, max: MAX_BLOCKS } as const;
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

/** About 2 km² of streets (2.3 km² with the edge), about 340 roads: the owner's default. */
export function defaultForm(): CityForm {
  return { name: cityName(1), blocks: 9, seed: 1 };
}

/** Why the form cannot create a city, or null. */
export function formError(form: CityForm): string | null {
  if (!form.name.trim()) return 'Give the city a name.';
  if (!Number.isSafeInteger(form.seed) || form.seed < SEED_RANGE.min || form.seed > SEED_RANGE.max)
    return `The seed is a whole number from ${SEED_RANGE.min} to ${SEED_RANGE.max.toLocaleString('en')}.`;
  if (form.blocks > LARGEST_BLOCKS)
    return `Up to about ${roadsForBlocks(LARGEST_BLOCKS).toLocaleString('en')} roads for now: larger cities are not yet measured in the browser.`;
  return null;
}

export function generatorOptions(form: CityForm): GeneratedCityOptions {
  return { pattern: 'organic', seed: form.seed, blocks: form.blocks };
}

/** The form that made a generated city, to make it again; null for any other city. */
export function formOf(city: City): CityForm | null {
  const options = city.geo?.source.generator?.options;
  return options ? { name: city.name, blocks: options.blocks, seed: options.seed } : null;
}

/** A new project from a generated city: the form's name, the demand seed equal to the city's. */
export function generatedProject(city: City, form: CityForm): Project {
  const scenario = defaultScenario('grid5x5', form.seed);
  scenario.id = 'generated';
  scenario.name = form.name.trim();
  scenario.demand.personsPerResident = PERSONS_PER_RESIDENT;
  return { city: { ...city, name: form.name.trim() }, scenarios: [scenario] };
}
