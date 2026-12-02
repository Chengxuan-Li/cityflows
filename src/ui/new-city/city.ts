import { GENERATOR_VERSION, generateStreets } from '../../citygen/streets';
import { applyPatch } from '../../editor/patch';
import { generatedImportOptions, labelGenerated } from '../../importers/generated';
import { importOsm } from '../../importers/osm';
import type { ImportOptions, ImportResult } from '../../importers/types';
import type { CompiledCity } from '../../network';
import type { City, GeneratedCityOptions } from '../../schema';
import { generate, type GeneratedLines } from '../../transit/generate';

// TASK-463 phase 2: a generated city as the dialog's worker (TASK-464) and the gates (TASK-465)
// make it: `importGenerated`'s steps with the bus stop reader on, then `generate`'s bus lines over
// the stops, seeded from the city seed. `src/transit` reads the importer, so the importer cannot
// call it. Buses run only with the engine's `busService`, off in the app: this is the plan alone.

/** `generatedImportOptions()` with the bus stop reader on. */
export const generatedCityImportOptions = (): ImportOptions => ({
  ...generatedImportOptions(),
  busStops: true,
});

/** The city with `generate`'s bus lines applied, and what `generate` said (its reason if none). */
export function withBusLines(
  city: City,
  seed: number,
  compiled?: CompiledCity,
): { city: City; lines: GeneratedLines } {
  const lines = generate(city, seed, compiled && { compiled });
  const { transit, nextId } = lines;
  return { city: applyPatch(city, { set: {}, remove: {}, transit, nextId }), lines };
}

/** Generate the street plan, import it with its bus stops, label it generated, add bus lines. An
 * info diagnostic `no_bus_lines` says why a city has none. TASK-464: without the bus plan, the
 * stops are not read and no line is laid: `importGenerated`'s city. */
export function makeGeneratedCity(options: GeneratedCityOptions, busPlan = true): ImportResult {
  const result = importOsm(
    generateStreets(options),
    busPlan ? generatedCityImportOptions() : generatedImportOptions(),
  );
  if (!result.ok) return result;
  const labelled = labelGenerated(result.city, { version: GENERATOR_VERSION, options });
  if (!busPlan) return { ...result, city: labelled };
  const { city, lines } = withBusLines(labelled, options.seed);
  const diagnostics = [...result.diagnostics];
  if (lines.reason)
    diagnostics.push({
      severity: 'info',
      code: 'no_bus_lines',
      refs: [],
      message:
        lines.reason === 'no_usable_stops'
          ? 'No bus line: the city has no usable bus stop.'
          : 'No bus line: no line can be laid over the bus stops.',
    });
  return { ok: true, city, diagnostics };
}
