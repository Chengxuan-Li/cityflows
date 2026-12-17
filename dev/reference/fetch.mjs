// TASK-562: fetches the reference areas listed in fixtures/reference/manifest.json from Overpass,
// one request at a time, with the app's own query (buildQuery, src/importers/overpass.ts) over
// each area's bbox, and stores the response as returned, gzipped (fixtures/reference/<id>.osm.gz).
// Areas that already have a file are skipped unless named with --refetch.
//
//   node dev/reference/fetch.mjs [--refetch id,id] [--only id,id]
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createServer } from 'vite';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? null : args[i + 1].split(',');
};
const refetch = new Set(opt('refetch') ?? []);
const only = opt('only');
const dir = 'fixtures/reference';
const manifestPath = `${dir}/manifest.json`;
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const endpoints = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
// A generic client name, as TASK-309's fetches: no personal data.
const userAgent = 'cityflows-reference/1.0';

const vite = await createServer({
  configFile: false,
  logLevel: 'error',
  server: { middlewareMode: true },
});
const { buildQuery, queryVersion } = await vite.ssrLoadModule('/src/importers/overpass.ts');
await vite.close();

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(query) {
  for (let attempt = 0; attempt < 24; attempt++) {
    const endpoint = endpoints[attempt % endpoints.length];
    const started = new Date().toISOString();
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'User-Agent': userAgent },
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(240_000),
      });
      const text = await response.text();
      if (response.ok && text.includes('<osm') && !text.includes('<remark> runtime error'))
        return { text, endpoint, started, finished: new Date().toISOString() };
      console.log(`  ${endpoint}: ${response.status} ${text.slice(0, 120).replace(/\s+/g, ' ')}`);
    } catch (error) {
      console.log(`  ${endpoint}: ${error.message}`);
    }
    await wait(45_000);
  }
  return null;
}

for (const area of manifest.areas) {
  if (only && !only.includes(area.id)) continue;
  const file = `${dir}/${area.id}.osm.gz`;
  if (existsSync(file) && !refetch.has(area.id)) continue;
  const query = buildQuery(area.bbox).replace('[timeout:60]', '[timeout:180]');
  console.log(`${area.id}: ${area.bbox.join(', ')}`);
  const result = await post(query);
  if (!result) {
    console.log('  failed 24 times; left for a later run');
    continue;
  }
  const { text, endpoint, started, finished } = result;
  const raw = Buffer.from(text, 'utf8');
  const gz = gzipSync(raw, { level: 9 });
  writeFileSync(file, gz);
  area.fetch = {
    endpoint,
    requested: started,
    finished,
    osmBase: /osm_base="([^"]+)"/.exec(text)?.[1] ?? null,
    query: `buildQuery queryVersion ${queryVersion}, [timeout:180]`,
    bytes: raw.length,
    gzipBytes: gz.length,
    sha256: createHash('sha256').update(raw).digest('hex'),
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`  ${raw.length} bytes, ${gz.length} gzipped, snapshot ${area.fetch.osmBase}`);
  await wait(5_000);
}
