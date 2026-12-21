import type { City } from '../schema/city';
import { fetchTerrain, type TerrainFetcher, type TerrainOptions } from './terrain';
import { fetchDgmHessen } from './terrain-dgm-hessen';

/**
 * Terrain sources by name. Each fills the same `City['terrain']` through `encodeTerrain`; a new
 * source (Rhineland-Palatinate's DGM1, Copernicus GLO-30) is one fetcher and one entry here.
 */
export const terrainSources = {
  aws: fetchTerrain,
  'dgm1-hessen': fetchDgmHessen,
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
