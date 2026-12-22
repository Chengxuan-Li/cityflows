import type { City } from '../schema/city';
import { fetchTerrain, terrainSource, type TerrainFetcher, type TerrainOptions } from './terrain';
import { dgmHessenSource, fetchDgmHessen } from './terrain-dgm-hessen';
import { dgmLocalSources, fetchDgmLocal, fetchGlo30Local, glo30Source } from './terrain-local';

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

/** A notice a place's data ask for, and where its licence or terms are. */
export interface Credit {
  text: string;
  url: string;
}

/** Each terrain model's notice and licence (a source text holds one or several of them). */
const TERRAIN_CREDITS: Credit[] = [
  { text: dgmLocalSources['dgm1-hessen'], url: 'https://www.govdata.de/dl-de/zero-2-0' },
  { text: dgmHessenSource, url: 'https://www.govdata.de/dl-de/zero-2-0' },
  { text: dgmLocalSources['dgm1-rlp'], url: 'https://www.govdata.de/dl-de/by-2-0' },
  {
    text: dgmLocalSources['dgm1-bayern'],
    url: 'https://creativecommons.org/licenses/by/4.0/deed.de',
  },
  {
    text: glo30Source,
    url: 'https://documentation.dataspace.copernicus.eu/APIs/SentinelHub/Data/DEM/resources/license/License-COPDEM-30.pdf',
  },
  { text: terrainSource, url: 'https://registry.opendata.aws/terrain-tiles/' },
];

/**
 * What a place shows together (owner, 2026-12-21): the OSM notice, then each terrain model its
 * grid was made from, in the order its source text names them.
 */
export function placeCredits(city: { geo?: City['geo']; terrain?: City['terrain'] }): Credit[] {
  const credits: Credit[] = [];
  const osm = city.geo?.source.attribution;
  if (osm) credits.push({ text: osm, url: 'https://www.openstreetmap.org/copyright' });
  const source = city.terrain?.source;
  if (source) {
    const known = TERRAIN_CREDITS.filter((c) => source.includes(c.text)).sort(
      (a, b) => source.indexOf(a.text) - source.indexOf(b.text),
    );
    credits.push(...(known.length ? known : [{ text: source, url: '' }]));
  }
  return credits;
}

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
