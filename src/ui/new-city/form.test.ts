import { describe, expect, it } from 'vitest';
import { MAX_BLOCKS, MIN_BLOCKS, planStreets } from '../../citygen/streets';
import type { City } from '../../schema';
import {
  blocksForRoads,
  cityName,
  defaultForm,
  formError,
  formOf,
  generatedProject,
  generatorOptions,
  LARGEST_BLOCKS,
  roadsForBlocks,
  SIZE_RANGE,
} from './options';

describe('TASK-464 the New-city form', () => {
  it('limits follow the ladder', () => {
    // The generator's range is drawn; the dialog creates up to about 1,500 roads until TASK-465
    // phase 4 measures larger cities.
    expect(SIZE_RANGE).toEqual({ min: MIN_BLOCKS, max: MAX_BLOCKS });
    expect(roadsForBlocks(LARGEST_BLOCKS)).toBeLessThanOrEqual(1500);
    expect(roadsForBlocks(LARGEST_BLOCKS + 1)).toBeGreaterThan(1450);
    const form = defaultForm();
    expect(formError({ ...form, blocks: LARGEST_BLOCKS })).toBeNull();
    expect(formError({ ...form, blocks: LARGEST_BLOCKS + 1 })).toMatch(/not yet measured/);
    expect(formError({ ...form, seed: 0 })).toMatch(/seed/);
    expect(formError({ ...form, seed: 1.5 })).toMatch(/seed/);
    expect(formError({ ...form, name: ' ' })).toMatch(/name/);
    // The default: about 2 km² of streets, about 340 roads.
    expect(form).toEqual({ name: cityName(1), blocks: 9, seed: 1 });
    expect(roadsForBlocks(9)).toBeGreaterThan(300);
    expect(roadsForBlocks(9)).toBeLessThan(380);
    // TASK-465's rows ask for roads: the default of rule 6 is 16 blocks (998 roads at seed 1).
    expect(blocksForRoads(1000)).toBe(16);
  });

  it('same form, same options', () => {
    const form = { name: 'Ravoltburg', blocks: 6, seed: 42 };
    expect(generatorOptions({ ...form })).toEqual({ pattern: 'organic', seed: 42, blocks: 6 });
    expect(planStreets(generatorOptions(form))).toEqual(planStreets(generatorOptions({ ...form })));
    expect(cityName(42)).toBe(cityName(42));
    expect(cityName(42)).not.toBe(cityName(43));
    expect(cityName(7)).toMatch(/^[A-Z][a-z]+$/);
    // A generated city fills the form it was made from; another city does not.
    const city = {
      name: 'Ravoltburg',
      geo: { source: { generator: { version: 1, options: generatorOptions(form) } } },
    } as unknown as City;
    expect(formOf(city)).toEqual(form);
    expect(formOf({ name: 'Freiburg', geo: { source: {} } } as unknown as City)).toBeNull();
    const project = generatedProject(city, form);
    expect(project.city.name).toBe('Ravoltburg');
    expect(project.scenarios[0]!.demand.seed).toBe(42);
    expect(project.scenarios[0]!.demand.personsPerResident).toBe(0.15);
  });
});
