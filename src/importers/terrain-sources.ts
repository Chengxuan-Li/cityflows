import type { City } from '../schema/city';
import { fetchTerrain, type TerrainFetcher, type TerrainOptions } from './terrain';
import { fetchDgmHessen } from './terrain-dgm-hessen';
import { fetchDgmLocal, fetchGlo30Local } from './terrain-local';

/**
 * Terrain sources by name. Each fills the same `City['terrain']` through `encodeTerrain`; a new
 * source is one fetcher and one entry here. `dgm1-local` (Hesse's and Rhineland-Palatinate's
 * DGM1, GLO-30 in the gaps) and `glo30-local` read downloaded files through `options.files`.
 */
export const terrainSources = {
  aws: fetchTerrain,
  'dgm1-hessen': fetchDgmHessen,
  'dgm1-local': fetchDgmLocal,
  'glo30-local': fetchGlo30Local,
} as const satisfies Record<string, TerrainFetcher>;

export type TerrainSourceName = keyof typeof terrainSources;

export const isTerrainSourceName = (name: string): name is TerrainSourceName =>
  Object.hasOwn(terrainSources, name);

/** Fetches a city's terrain from the named source. */
export async function fetchTerrainFrom(
  name: TerrainSourceName,
  geo: NonNullable<City['geo']>,
  options: TerrainOptions = {},
): Promise<NonNullable<City['terrain']>> {
  const fetcher = terrainSources[name] as TerrainFetcher | undefined;
  if (!fetcher)
    throw new Error(
      `Unknown terrain source ${name}; known: ${Object.keys(terrainSources).join(', ')}`,
    );
  return fetcher(geo, options);
}
