import { GENERATOR_VERSION, generateStreets } from '../citygen/streets';
import type { City, GeneratedCityOptions } from '../schema';
import { importOsm } from './osm';
import type { ImportOptions, ImportResult } from './types';

/** TASK-461: the credit line of a generated city, in place of OpenStreetMap's. */
export const GENERATED_ATTRIBUTION = 'Generated city';

/**
 * TASK-461: relabel a city the importer read from generated XML. The importer is unchanged and
 * writes OpenStreetMap's source; the caller replaces it, so the manifest carries no ODbL, the
 * renderers draw no tiles and the options that made the city travel with it. Roads keep `osm`
 * provenance: crossings, walk and parking read it.
 */
export function labelGenerated(
  city: City,
  generator: { version: number; options: GeneratedCityOptions },
): City {
  if (!city.geo) throw new Error('A generated city has a geographic frame');
  const { importerVersion, inferredCount } = city.geo.source;
  // TASK-593: no feature of a generated town names an OpenStreetMap object.
  const relabel = <T extends { ref?: string }>(item: T): T =>
    item.ref?.startsWith('osm:') ? { ...item, ref: `gen:${item.ref.slice(4)}` } : item;
  return {
    ...city,
    ...(city.context && {
      context: {
        ...city.context,
        features: city.context.features.map((feature) =>
          feature.kind === 'area' && feature.parts
            ? { ...relabel(feature), parts: feature.parts.map(relabel) }
            : relabel(feature),
        ),
      },
    }),
    name: `Generated city ${generator.options.seed}`,
    geo: {
      ...city.geo,
      source: {
        kind: 'generated',
        snapshotDate: null,
        attribution: GENERATED_ATTRIBUTION,
        importerVersion,
        inferredCount,
        generator: { version: generator.version, options: { ...generator.options } },
      },
    },
  };
}

/**
 * TASK-461: a `City` as JSON with every number rounded to 0.1 mm (or 1e-4 of its unit). The
 * generator's XML is the same bytes on every engine, but the importer's projection and fillets
 * call `sin`, `cos`, `tan`, `atan2` and `log`, whose last bits differ between V8 versions (Node 24's
 * V8 13.6 against Chromium 156 to 159): the exact `City` repeats on one V8 version only, this
 * reading across them.
 */
export function roundedCityJson(city: City): string {
  return JSON.stringify(city, (_, value: unknown) =>
    typeof value === 'number' ? Math.round(value * 1e4) / 1e4 : value,
  );
}

/** The one set of import options for every generated city: the plan's own bounds, no terrain. */
export function generatedImportOptions(): ImportOptions {
  return { importerVersion: '1', context: true, terrain: false };
}

/** TASK-461: generate the street plan's XML, import it, label it generated. The one function the
 * dialog's worker (TASK-464) and the gates (TASK-465) call. */
export function importGenerated(options: GeneratedCityOptions): ImportResult {
  const result = importOsm(generateStreets(options), generatedImportOptions());
  if (!result.ok) return result;
  return {
    ...result,
    city: labelGenerated(result.city, { version: GENERATOR_VERSION, options }),
  };
}
