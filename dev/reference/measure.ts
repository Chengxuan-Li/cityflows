import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { format, resolveConfig } from 'prettier';
import { fingerprintXml, type Fingerprint } from '../../src/importers/reference/fingerprint';
import {
  targetKeyOf,
  targetRanges,
  UNRELIABLE_METRICS,
  type Targets,
} from '../../src/importers/reference/targets';

// TASK-562: fingerprints every reference area (fixtures/reference/manifest.json) and writes
// fixtures/reference/fingerprints.json (by area id), targets.json (by morphology), each area's
// mapping quality into the manifest, and ATTRIBUTION.txt from the manifest. tests/importers/T562-references.city.test.ts checks all three
// against a fresh measurement.
//
//   node --experimental-strip-types --import ./bench/register.ts dev/reference/measure.ts

const dir = 'fixtures/reference';
const manifest = JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8')) as {
  areas: {
    id: string;
    morphology: string;
    targets?: string;
    place: string;
    bbox: [number, number, number, number];
    quality?: unknown;
    fetch: {
      endpoint: string;
      requested: string;
      finished: string;
      osmBase: string;
      query: string;
      bytes: number;
      sha256: string;
    };
  }[];
};
const fingerprints: Record<string, Fingerprint> = {};
for (const area of manifest.areas) {
  const xml = gunzipSync(readFileSync(`${dir}/${area.id}.osm.gz`)).toString('utf8');
  const started = performance.now();
  fingerprints[area.id] = fingerprintXml(xml, area.bbox);
  area.quality = fingerprints[area.id]!.quality;
  console.log(`${area.id}: ${Math.round(performance.now() - started)} ms`);
}
const targets: Record<string, Targets> = {};
// By morphology, or by a preset's own key (TASK-557, `targetKeyOf`).
for (const key of [...new Set(manifest.areas.map(targetKeyOf))])
  targets[key] = targetRanges(
    Object.fromEntries(
      manifest.areas.filter((a) => targetKeyOf(a) === key).map((a) => [a.id, fingerprints[a.id]!]),
    ),
    UNRELIABLE_METRICS[key],
  );
const options = { ...(await resolveConfig(`${dir}/manifest.json`)), parser: 'json' };
for (const [name, value] of [
  ['fingerprints', fingerprints],
  ['targets', targets],
  ['manifest', manifest],
] as const)
  writeFileSync(`${dir}/${name}.json`, await format(JSON.stringify(value), options));
writeFileSync(
  `${dir}/ATTRIBUTION.txt`,
  [
    '© OpenStreetMap contributors',
    'https://www.openstreetmap.org/copyright',
    '',
    'The data in these extracts is made available under the Open Data Commons Open Database',
    'License (ODbL) 1.0: https://opendatacommons.org/licenses/odbl/1-0/',
    '',
    'TASK-562 reference areas: each file is the Overpass response as returned, gzipped. Query: the',
    "app's (buildQuery in src/importers/overpass.ts) over the bbox, [timeout:180]; client",
    'cityflows-reference/1.0 (dev/reference/fetch.mjs). BBoxes are west, south, east, north in WGS84.',
    '',
    ...manifest.areas.flatMap((a) => [
      `${a.id}.osm.gz — ${a.place} (${a.morphology})`,
      `Source: ${a.fetch.endpoint}, requested ${a.fetch.requested}, finished ${a.fetch.finished}`,
      `OSM snapshot: ${a.fetch.osmBase}; ${a.fetch.query}`,
      `BBox: ${a.bbox.join(', ')}`,
      `${a.fetch.bytes.toLocaleString('en')} bytes unzipped, SHA-256 ${a.fetch.sha256}`,
      '',
    ]),
  ].join('\n'),
);
