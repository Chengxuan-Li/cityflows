import type { City, GeneratedCityOptions } from '../schema';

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
  return {
    ...city,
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
