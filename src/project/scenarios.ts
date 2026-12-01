import { z } from 'zod';
import type { CommitResult, Editor } from '../editor';
import { generatePopulation, scheduleTrips } from '../demand';
import {
  citySchema,
  scenarioSchema,
  personSchema,
  type City,
  type Scenario,
  type Person,
} from '../schema';

import { legacyCitySchema } from '../schema/city.schema';
import { connectorsOnly, fitConnectors } from './fit-connectors';

export const baselineSchema = z.object({
  city: z.union([citySchema, legacyCitySchema]),
  scenario: scenarioSchema,
  population: z.array(personSchema).optional(),
});

export type Baseline = Omit<z.infer<typeof baselineSchema>, 'population'> & {
  population?: Person[];
};
export interface Variant {
  cityVersion: number;
  scenario: Scenario;
}

export function saveBaseline(city: City, scenario: Scenario, population?: Person[]): Baseline {
  return structuredClone({ city, scenario, ...(population ? { population } : {}) });
}

/** TASK-431: a baseline the compiler rejects only for its connectors is restored with them fitted to
 * their lanes, as an opened city is. */
export function restoreBaseline(editor: Editor, baseline: Baseline): CommitResult {
  const restore = (city: City) =>
    editor.apply({ kind: 'restoreCity', city: structuredClone(city) });
  const result = restore(baseline.city);
  if (result.ok || !connectorsOnly(result.diagnostics)) return result;
  const { city, moved } = fitConnectors(baseline.city);
  if (!moved.length) return result;
  const fitted = restore(city);
  return fitted.ok ? { ...fitted, diagnostics: [...fitted.diagnostics, ...moved] } : fitted;
}

/** Generate once from the saved baseline so both runs receive identical demand. */
export function comparisonTrips(baseline: Baseline) {
  const population = structuredClone(
    baseline.population ?? generatePopulation(baseline.city, baseline.scenario.demand),
  );
  return scheduleTrips(baseline.city, population, baseline.scenario);
}
