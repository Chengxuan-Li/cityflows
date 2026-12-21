import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { buildQuery } from '../../src/importers/overpass';
import { fetchTerrain } from '../../src/importers/terrain';
import { importOsmCached } from '../city-cache';
import { bundledStops, showcaseProject } from '../freiburg';

// TASK-580: the Ithaca test city, rebuilt from OSM on any machine (Ithaca is not a bundled city and
// its fixtures are not in git). The City of Ithaca's bounding box with the app's own Overpass query
// and options, terrain from AWS Terrain Tiles, as the owner's local `ithaca` place was built on
// 2026-12-18 (query version 15 then; the current version now). Writes to lidar-data/ithaca/, which
// git ignores: the extract (kept, so later runs import the same snapshot), the terrain grid and
// `ithaca.cityflows.json`, which the app opens (Open in the toolbar) and the LiDAR scripts read.
//   node --experimental-strip-types --import ./bench/register.ts bench/lidar/ithaca.ts
// CITYFLOWS_OVERPASS sets the endpoint. The default is the mirror Ithaca was first fetched from;
// overpass-api.de reset the connection on this 25 km² query (2026-12-21).

const dir = 'lidar-data/ithaca';
const bbox: [number, number, number, number] = [-76.527, 42.418, -76.47, 42.467];
const polygon: [number, number][] = [
  [bbox[0], bbox[1]],
  [bbox[2], bbox[1]],
  [bbox[2], bbox[3]],
  [bbox[0], bbox[3]],
];
mkdirSync(`${dir}/tiles`, { recursive: true });

const extract = `${dir}/ithaca-city.osm`;
if (!existsSync(extract)) {
  const endpoint =
    process.env.CITYFLOWS_OVERPASS ?? 'https://maps.mail.ru/osm/tools/overpass/api/interpreter';
  const query = buildQuery(bbox).replace('[timeout:60]', '[timeout:300]');
  console.info(`Fetching the Ithaca extract from ${endpoint}`);
  const response = await fetch(endpoint, {
    method: 'POST',
    // overpass-api.de refuses Node's default user agent (406).
    headers: { 'User-Agent': 'cityflows-bench' },
    body: new URLSearchParams({ data: query }),
    signal: AbortSignal.timeout(600_000),
  });
  if (!response.ok)
    throw new Error(
      `Overpass returned ${response.status}: ${(await response.text()).slice(0, 400)}`,
    );
  writeFileSync(extract, await response.text());
}
const xml = readFileSync(extract, 'utf8');

const result = importOsmCached(xml, {
  importerVersion: '1',
  polygon,
  terrain: false,
  ...bundledStops,
});
if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-5)));
const city = result.city;
city.name = 'Ithaca';

const grid = `${dir}/terrain.json`;
if (!existsSync(grid)) {
  const terrain = await fetchTerrain(city.geo!, {
    cache: async (key, bytes) => {
      const path = `${dir}/tiles/${key.replaceAll('/', '-')}.png`;
      if (bytes) writeFileSync(path, bytes);
      return bytes ?? (existsSync(path) ? new Uint8Array(readFileSync(path)) : undefined);
    },
  });
  writeFileSync(grid, JSON.stringify(terrain));
}
city.terrain = JSON.parse(readFileSync(grid, 'utf8'));

writeFileSync(
  `${dir}/ithaca.cityflows.json`,
  await showcaseProject(city, 'ithaca', '2026-12-21T00:00:00.000Z', xml),
);
const buildings = city.context?.features.filter((f) => f.class === 'building').length;
console.info(`Wrote ${dir}/ithaca.cityflows.json: ${buildings} buildings`);
