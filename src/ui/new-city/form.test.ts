import { describe, expect, it } from 'vitest';
import { RADIAL_RIVER_MIN_BLOCKS, radialLines } from '../../citygen/radial';
import { NAME_WORDS } from '../../citygen/names';
import { MAX_BLOCKS, MIN_BLOCKS, planStreets } from '../../citygen/streets';
import type { City } from '../../schema';
import {
  cityName,
  COUNTRIES,
  defaultForm,
  formError,
  formOf,
  formSummary,
  generatedProject,
  generatorOptions,
  LARGEST_BLOCKS,
  roadsForPlan,
  sizeNote,
  sizeRange,
  type CityForm,
} from './options';

const plan = (form: CityForm) => planStreets(generatorOptions(form));

describe('TASK-464 the New-city form', () => {
  it('limits follow the ladder', () => {
    // The generator's range is drawn; a radial plan ends where its streets run out of names. The
    // dialog creates up to 19 blocks until TASK-465 phases 3 and 4 measure larger cities.
    expect(sizeRange('organic', true)).toEqual({ min: MIN_BLOCKS, max: MAX_BLOCKS });
    const radial = sizeRange('radial', false).max;
    // With a river a radial plan starts at 6 blocks (the generator's own limit), and says why.
    expect(sizeRange('radial', true)).toEqual({ min: RADIAL_RIVER_MIN_BLOCKS, max: radial });
    expect(sizeRange('radial', false).min).toBe(MIN_BLOCKS);
    expect(sizeNote('radial', true)).toMatch(/at least 6 blocks/);
    expect(sizeNote('radial', false)).toBeNull();
    expect(sizeNote('organic', true)).toBeNull();
    expect(radialLines(radial)).toBeLessThanOrEqual(NAME_WORDS.length);
    expect(radialLines(radial + 1)).toBeGreaterThan(NAME_WORDS.length);
    const form = defaultForm();
    expect(formError({ ...form, blocks: LARGEST_BLOCKS })).toBeNull();
    expect(formError({ ...form, blocks: LARGEST_BLOCKS + 1 })).toMatch(/not yet measured/);
    expect(formError({ ...form, pattern: 'radial', blocks: radial + 1 })).toMatch(/radial/);
    expect(formError({ ...form, pattern: 'radial', blocks: 5 })).toMatch(/at least 6 blocks/);
    expect(formError({ ...form, pattern: 'radial', blocks: 5, river: false })).toBeNull();
    expect(() => plan({ ...form, pattern: 'radial', blocks: 5 })).toThrow(/at least 6 blocks/);
    expect(formError({ ...form, seed: 0 })).toMatch(/seed/);
    expect(formError({ ...form, seed: 1.5 })).toMatch(/seed/);
    expect(formError({ ...form, name: ' ' })).toMatch(/name/);
    // Decision 3 with main's size: about 2 km² of organic grid with a river, 150 residents a
    // hectare, in Germany, with its bus plan.
    expect(form).toEqual({
      name: cityName(1),
      pattern: 'organic',
      blocks: 9,
      density: 150,
      river: true,
      country: 'de',
      busPlan: true,
      seed: 1,
    });
    // The fit against the importer's roads at seed 1 (TASK-464's report): within 7 %.
    const near = (roads: number, actual: number) =>
      expect(Math.abs(roads - actual) / actual).toBeLessThan(0.07);
    near(roadsForPlan(plan(form)), 380);
    near(roadsForPlan(plan({ ...form, river: false, blocks: 5 })), 146);
    near(roadsForPlan(plan({ ...form, blocks: LARGEST_BLOCKS })), 1564);
    near(roadsForPlan(plan({ ...form, pattern: 'radial', blocks: 10 })), 382);
    near(roadsForPlan(plan({ ...form, pattern: 'radial', blocks: 12, river: false })), 712);
  });

  it('same form, same options', () => {
    const form: CityForm = {
      ...defaultForm(),
      name: 'Ravoltburg',
      pattern: 'radial',
      blocks: 6,
      density: 250,
      country: 'gb',
      busPlan: false,
      seed: 42,
    };
    expect(generatorOptions({ ...form })).toEqual({
      pattern: 'radial',
      seed: 42,
      blocks: 6,
      river: true,
      country: 'gb',
      density: 250,
    });
    expect(planStreets(generatorOptions(form))).toEqual(planStreets(generatorOptions({ ...form })));
    expect(cityName(42)).toBe(cityName(42));
    expect(cityName(42)).not.toBe(cityName(43));
    expect(cityName(7)).toMatch(/^[A-Z][a-z]+$/);
    // A generated city fills the form it was made from, bus plan included; another city does not.
    const city = {
      name: 'Ravoltburg',
      geo: { source: { generator: { version: 3, options: generatorOptions(form) } } },
    } as unknown as City;
    expect(formOf(city)).toEqual(form);
    expect(formOf({ ...city, transit: {} } as City)).toEqual({ ...form, busPlan: true });
    expect(formOf({ name: 'Freiburg', geo: { source: {} } } as unknown as City)).toBeNull();
    expect(formSummary(form)).toBe(
      'Radial · 6 blocks across · 250 a hectare · river · United Kingdom · no bus plan · seed 42',
    );
    // A city made before the newer options reads as the generator read it.
    const older = {
      name: 'Ravoltburg',
      geo: {
        source: { generator: { version: 1, options: { pattern: 'organic', seed: 7, blocks: 4 } } },
      },
    } as unknown as City;
    expect(formOf(older)).toEqual({
      name: 'Ravoltburg',
      pattern: 'organic',
      blocks: 4,
      density: 150,
      river: false,
      country: 'de',
      busPlan: false,
      seed: 7,
    });
    const project = generatedProject(city, form);
    expect(project.city.name).toBe('Ravoltburg');
    expect(project.scenarios[0]!.demand.seed).toBe(42);
    expect(project.scenarios[0]!.demand.personsPerResident).toBe(0.15);
  });

  it('one Country sets theme and side', () => {
    // One field: the country is the plan's place, from which the importer reads theme and side
    // (gb drives on the left: tests/host/T464-worker.city.test.ts). No side or theme field.
    expect(COUNTRIES.map((c) => c.value)).toEqual(['de', 'gb', 'us']);
    expect(Object.keys(defaultForm()).filter((key) => /side|theme/i.test(key))).toEqual([]);
    const gb = { ...defaultForm(), blocks: 4, country: 'gb' as const };
    expect(generatorOptions(gb).country).toBe('gb');
    expect(plan(gb)).not.toEqual(plan({ ...gb, country: 'de' }));
  });
});
