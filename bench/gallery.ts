import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { registerHooks } from 'node:module';
import process from 'node:process';
import { gunzipSync, gzipSync } from 'node:zlib';
import { importOsm } from '../src/importers/osm';
import {
  fetchTerrainFrom,
  isTerrainSourceName,
  terrainSources,
  type TerrainSourceName,
} from '../src/importers/terrain-sources';
import { bundledStops, showcaseProject } from './freiburg';
import { fileTerrainCache, galleryFetch } from './terrain-cache';
import { localTerrainFiles, terrainDataRoot } from './terrain-files';
import {
  bestSquares,
  Census,
  censusPieces,
  censusQuery,
  censusTable,
  datedQuery,
  classify,
  fetchedBy,
  insideSegments,
  wetterauPoints,
  wetterauQuery,
  NEAR_M,
  ordered,
  parseCensus,
  quarters,
  queryStatements,
  type ClassifiedEntry,
  type OsmType,
  type ProbeShapes,
  type SquareScore,
} from './gallery-census';
import { clipBoxes, clippedXml, overpassLike, pbfTimestamp } from './gallery-osm';
import { probeContext, type Probe, type Shape } from './gallery-probe';
import {
  boxAreaKm2,
  boxRing,
  boxSizeKm,
  gallerySamples,
  OSM_DATE,
  PILOT_BOX,
  WETTERAUKREIS,
  type Box,
  type GallerySample,
} from './gallery-samples';

// The condition gallery (docs/decisions/2026-12-20-large-regions-plan.md, Stage 2): the samples
// of bench/gallery-samples.ts made into projects the tile builders open, from OSM at OSM_DATE, and
// a census of the pilot area's OSM tags (bench/gallery-census.ts). Everything goes under
// CITYFLOWS_GALLERY, by default dist-tiles/gallery/ (ignored by git).
//   node --experimental-strip-types --import ./bench/register.ts bench/gallery.ts clip [ids] [--pbf <file>]
//   node --experimental-strip-types --import ./bench/register.ts bench/gallery.ts import [ids] [--osm local|overpass] [--terrain dgm1-local|dgm1-hessen|aws]
//   node --experimental-strip-types --import ./bench/register.ts bench/gallery.ts census
//   node --experimental-strip-types --import ./bench/register.ts bench/gallery.ts wetterau
// `clip` cuts each sample from the pinned Germany extract (default <CITYFLOWS_DATA>/osm/
// germany-261215.osm.pbf, bench/terrain-files.ts) with osmium and keeps what the app's query
// returns for its box (bench/gallery-osm.ts), to osm-local/<id>.osm.gz. `import` reads that
// (--osm local, the default since round 2) or fetches each sample's extract with the app's own
// query (`buildQuery`) at OSM_DATE from Overpass (--osm overpass, gzipped to osm/<id>.osm.gz,
// reused if present), imports it over its box as a polygon import with terrain (--terrain: the
// states' DGM1 from the downloaded tiles by default, Hesse's WCS, or AWS Terrain Tiles;
// src/importers/terrain-sources.ts, network bytes cached under terrain-cache/), and writes
// projects/<id>/core.cityflows.json.gz and import-report.json. The tile builders then open a
// sample with --project:
//   node --max-old-space-size=16000 --experimental-transform-types --import ./bench/register.ts \
//     bench/tiles-build-3d.ts --project dist-tiles/gallery/projects/<id> --out dist-tiles/gallery/tiles
// (and bench/tiles-build-layers.ts likewise), writing dist-tiles/gallery/tiles/<id>/.
// `census` counts the pilot box's features by key=value in pieces (replies cached under census/),
// classifies each value as drawn, dropped or unknown, and writes census/census.json and census.txt.
// `wetterau` (also part of `census`) ranks the 2 km squares of the Wetteraukreis by its wind
// turbines, solar parks, fields and orchards (one request over the Kreis, cached).
// Every reply must come from a database at least as new as OSM_DATE: some public instances serve
// one months old and answer a dated query from it without a word (see FRESHNESS_WITNESS).

const ROOT = (process.env.CITYFLOWS_GALLERY ?? 'dist-tiles/gallery').replaceAll('\\', '/');
const USER_AGENT = 'cityflows-gallery/0.1';
// Public Overpass instances that answer dated (attic) queries. On 2026-12-21: mail.ru answered
// slowly but from a current database; private.coffee's backends either failed at once (no
// database) or served one from May to July 2026; kumi.systems likewise; overpass-api.de was at
// capacity, then unreachable. The freshness checks below reject the stale replies.
const ENDPOINTS = [
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const SAVED_AT = '2026-12-15T00:00:00.000Z';

// src/importers/overpass.ts reads `import.meta.env` as Vite provides it; Node has none.
registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!url.endsWith('/src/importers/overpass.ts')) return loaded;
    return { ...loaded, source: `import.meta.env ??= {};\n${String(loaded.source)}` };
  },
});
const { buildQuery } = await import('../src/importers/overpass');

/** The app's query for a box, read at OSM_DATE (`datedQuery`: the same content). */
export const galleryQuery = (box: Box) => datedQuery(buildQuery(box), OSM_DATE);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const seconds = (from: number) => ((performance.now() - from) / 1000).toFixed(1);

/** A form POST by node:https: `fetch` gives up on a reply whose headers take over 300 s, and an
 * Overpass instance sends them only once the query has run. */
function post(url: string, form: URLSearchParams): Promise<{ status: number; text: string }> {
  const body = form.toString();
  return new Promise((resolve, reject) => {
    const request = https.request(
      url,
      {
        method: 'POST',
        headers: {
          'User-Agent': USER_AGENT,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: 20 * 60_000,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
          }),
        );
        response.on('error', reject);
      },
    );
    request.on('timeout', () => request.destroy(new Error('timed out after 20 min')));
    request.on('error', reject);
    request.end(body);
  });
}

/** An Overpass reply that `check` accepts, trying each endpoint for `rounds` rounds with backoff.
 * An endpoint that fails at once (a backend without its database) is asked again a few times. */
async function overpass(query: string, check: (text: string) => void, rounds = 10) {
  for (let round = 0; round < rounds; round++) {
    for (const endpoint of ENDPOINTS) {
      const host = new URL(endpoint).host;
      for (let quick = 0; quick < 6; quick++) {
        const started = performance.now();
        try {
          const { status, text } = await post(endpoint, new URLSearchParams({ data: query }));
          if (status !== 200) throw new Error(`HTTP ${status}`);
          check(text);
          return text;
        } catch (error) {
          console.warn(`  ${host}: ${String(error).replace(/\s+/g, ' ').slice(0, 160)}`);
        }
        if (performance.now() - started > 5000) break;
        await sleep(2000);
      }
    }
    if (round < rounds - 1) await sleep(Math.min(10_000 * 2 ** round, 120_000));
  }
  throw new Error(`Overpass: no endpoint answered after ${rounds} rounds`);
}

/** A whole OSM XML reply from a database at least as new as the pinned date (some public
 * instances serve one months old, and answer a dated query from it without a word). */
const checkXml = (text: string) => {
  if (!text.startsWith('<?xml') || !text.trimEnd().endsWith('</osm>'))
    throw new Error(`not OSM XML: ${text.slice(0, 120)}`);
  const remark = /<remark>([^<]*)<\/remark>/.exec(text);
  if (remark) throw new Error(`remark: ${remark[1]!.trim()}`);
  const base = /<meta osm_base="([^"]+)"/.exec(text.slice(0, 1000))?.[1];
  if (!base || Date.parse(base) < Date.parse(OSM_DATE))
    throw new Error(`stale database: osm_base ${base ?? 'missing'}, before ${OSM_DATE}`);
};

/** The cached reply at `path` when it passes `check` (else it is fetched again). */
function cached(path: string, check: (text: string) => void): string | undefined {
  if (!existsSync(path)) return undefined;
  const text = gunzipSync(readFileSync(path)).toString('utf8');
  try {
    check(text);
    return text;
  } catch (error) {
    console.warn(`${path}: ${(error as Error).message}; fetching it again`);
    return undefined;
  }
}

// --- import --------------------------------------------------------------------------------------

async function extractOf(sample: GallerySample, osm: 'local' | 'overpass') {
  if (osm === 'local') {
    const path = `${ROOT}/osm-local/${sample.id}.osm.gz`;
    if (!existsSync(path)) throw new Error(`${path}: run \`bench/gallery.ts clip\` first`);
    return { xml: gunzipSync(readFileSync(path)).toString('utf8'), fetchS: 0 };
  }
  const path = `${ROOT}/osm/${sample.id}.osm.gz`;
  const xml0 = cached(path, checkXml);
  if (xml0) return { xml: xml0, fetchS: 0 };
  const t0 = performance.now();
  const xml = await overpass(galleryQuery(sample.box), checkXml);
  mkdirSync(`${ROOT}/osm`, { recursive: true });
  writeFileSync(path, gzipSync(xml, { level: 9 }));
  return { xml, fetchS: Number(seconds(t0)) };
}

async function importSample(
  sample: GallerySample,
  terrain: TerrainSourceName,
  osm: 'local' | 'overpass',
) {
  const { xml, fetchS } = await extractOf(sample, osm);
  const elements = {
    nodes: xml.match(/<node /g)?.length ?? 0,
    ways: xml.match(/<way /g)?.length ?? 0,
    relations: xml.match(/<relation /g)?.length ?? 0,
  };
  const t0 = performance.now();
  // As bench/bundled-cities.ts `polygonImport`, the box as the polygon, but with terrain.
  const result = importOsm(xml, {
    importerVersion: '1',
    polygon: boxRing(sample.box),
    terrain: false,
    ...bundledStops,
  });
  const importS = Number(seconds(t0));
  if (!result.ok) throw new Error(`${sample.id}: ${JSON.stringify(result.diagnostics.slice(-5))}`);
  const { city } = result;
  const t1 = performance.now();
  city.terrain = await fetchTerrainFrom(terrain, city.geo!, {
    cache: fileTerrainCache(),
    fetch: galleryFetch,
    files: terrain.endsWith('-local') ? localTerrainFiles().files : undefined,
  });
  const terrainS = Number(seconds(t1));
  city.name = sample.name;
  const t2 = performance.now();
  const json = await showcaseProject(city, sample.id, SAVED_AT, xml);
  const projectS = Number(seconds(t2));
  const dir = `${ROOT}/projects/${sample.id}`;
  mkdirSync(dir, { recursive: true });
  const gz = gzipSync(json, { level: 9 });
  writeFileSync(`${dir}/core.cityflows.json.gz`, gz);

  const warnings: Record<string, number> = {};
  for (const d of result.diagnostics)
    if (d.severity !== 'info')
      warnings[`${d.severity} ${d.code}`] = (warnings[`${d.severity} ${d.code}`] ?? 0) + 1;
  const features: Record<string, number> = {};
  for (const f of city.context?.features ?? [])
    features[`${f.kind} ${f.class}`] = (features[`${f.kind} ${f.class}`] ?? 0) + 1;
  const heights = Buffer.from(city.terrain.heights, 'base64');
  let low = Infinity,
    high = -Infinity;
  for (let i = 0; i < heights.length; i += 2) {
    const h = city.terrain.baseM + heights.readInt16LE(i) / 10;
    low = Math.min(low, h);
    high = Math.max(high, h);
  }
  const [widthKm, heightKm] = boxSizeKm(sample.box);
  return {
    id: sample.id,
    box: sample.box,
    sizeKm: `${widthKm.toFixed(2)} x ${heightKm.toFixed(2)}`,
    areaKm2: Number(boxAreaKm2(sample.box).toFixed(2)),
    extract: { osm, ...elements, mb: Number((xml.length / 1e6).toFixed(1)), fetchS },
    importS,
    terrain: {
      source: terrain,
      s: terrainS,
      grid: `${city.terrain.cols} x ${city.terrain.rows} at ${city.terrain.cellM} m`,
      lowM: Math.round(low),
      highM: Math.round(high),
    },
    projectS,
    projectMbGz: Number((gz.length / 1e6).toFixed(2)),
    city: {
      roads: Object.keys(city.roads).length,
      nodes: Object.keys(city.nodes).length,
      places: Object.keys(city.places).length,
      railTracks: Object.keys(city.rail?.tracks ?? {}).length,
      platforms: Object.keys(city.rail?.platforms ?? {}).length,
      airport: city.airport
        ? {
            runways: Object.keys(city.airport.runways).length,
            stands: Object.keys(city.airport.stands).length,
            terminals: Object.keys(city.airport.terminals).length,
            surfaces: city.airport.surfaces.length,
          }
        : null,
      features,
    },
    warnings,
  };
}

const optionOf = (args: string[], name: string) => {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
};
const idsOf = (args: string[]) =>
  args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));

async function importCommand(args: string[]) {
  const terrain = optionOf(args, '--terrain') ?? 'dgm1-local';
  if (!isTerrainSourceName(terrain))
    throw new Error(`--terrain ${terrain}: ${Object.keys(terrainSources).join(', ')}`);
  const osm = optionOf(args, '--osm') ?? 'local';
  if (osm !== 'local' && osm !== 'overpass') throw new Error(`--osm ${osm}: local or overpass`);
  const ids = idsOf(args);
  const samples = ids.length ? ids.map((id) => sampleById(id)) : gallerySamples;
  const reportPath = `${ROOT}/import-report.json`;
  const report: Record<string, unknown> = existsSync(reportPath)
    ? (JSON.parse(readFileSync(reportPath, 'utf8')) as Record<string, unknown>)
    : {};
  for (const sample of samples) {
    const t0 = performance.now();
    console.info(`${sample.id}: ${sample.box.join(', ')}`);
    const entry = await importSample(sample, terrain, osm);
    report[sample.id] = {
      ...entry,
      peakGb: Number((process.resourceUsage().maxRSS / 1e6).toFixed(2)),
    };
    console.info(JSON.stringify(report[sample.id]));
    console.info(`${sample.id}: done in ${seconds(t0)} s`);
    writeFileSync(reportPath, JSON.stringify(report, null, 2));
  }
}

/** Each sample's extract from the pinned Germany file (bench/gallery-osm.ts), to
 * osm-local/<id>.osm.gz; the clips themselves stay under osm-local/clip/. */
function clipCommand(args: string[]) {
  const pbf = optionOf(args, '--pbf') ?? `${terrainDataRoot()}/osm/germany-261215.osm.pbf`;
  const ids = idsOf(args);
  const samples = ids.length ? ids.map((id) => sampleById(id)) : gallerySamples;
  const stamp = pbfTimestamp(pbf);
  if (stamp.slice(0, 10) !== OSM_DATE.slice(0, 10))
    throw new Error(`${pbf} is of ${stamp}, the gallery is pinned to ${OSM_DATE}`);
  const dir = `${ROOT}/osm-local/clip`;
  const t0 = performance.now();
  clipBoxes(pbf, samples, dir);
  console.info(`clipped ${samples.length} boxes in ${seconds(t0)} s`);
  for (const sample of samples) {
    const xml = overpassLike(clippedXml(dir, sample.id), sample.box, buildQuery(sample.box), stamp);
    writeFileSync(`${ROOT}/osm-local/${sample.id}.osm.gz`, gzipSync(xml, { level: 9 }));
    console.info(
      `${sample.id}: ${xml.match(/<node /g)?.length ?? 0} nodes, ${xml.match(/<way /g)?.length ?? 0} ways, ` +
        `${xml.match(/<relation /g)?.length ?? 0} relations`,
    );
  }
}

function sampleById(id: string) {
  const sample = gallerySamples.find((s) => s.id === id);
  if (!sample) throw new Error(`No sample ${id}: ${gallerySamples.map((s) => s.id)}`);
  return sample;
}

// --- census ----------------------------------------------------------------------------------------

const CENSUS = `${ROOT}/census`;
const pieceFile = (box: Box) => `${CENSUS}/piece-${box.join('_')}.tsv.gz`;
const splitFile = (box: Box) => `${CENSUS}/piece-${box.join('_')}.split`;

/** Adds a piece's features to the census: its cached reply, or a fresh one, or its quarters' when
 * it is too large for one request. */
async function addPiece(census: Census, box: Box, depth = 0): Promise<number> {
  if (existsSync(splitFile(box))) {
    let pieces = 0;
    for (const q of quarters(box)) pieces += await addPiece(census, q, depth + 1);
    return pieces;
  }
  let text = cached(pieceFile(box), (t) => void parseCensus(t));
  if (!text) {
    const t0 = performance.now();
    try {
      text = await overpass(
        censusQuery(box, OSM_DATE),
        (t) => void parseCensus(t),
        depth < 2 ? 6 : 10,
      );
    } catch (error) {
      if (depth >= 2) throw error;
      console.warn(`piece ${box.join(', ')} failed: split in four`);
      writeFileSync(splitFile(box), '');
      return addPiece(census, box, depth);
    }
    writeFileSync(pieceFile(box), gzipSync(text, { level: 9 }));
    console.info(
      `piece ${box.join(', ')}: ${(text.length / 1e6).toFixed(1)} MB in ${seconds(t0)} s`,
    );
  }
  for (const row of parseCensus(text)) census.add(row);
  return 1;
}

/** The Wetteraukreis's outline as segments [lon1, lat1, lon2, lat2]. */
async function wetteraukreis(): Promise<[number, number, number, number][]> {
  const path = `${CENSUS}/wetteraukreis.json`;
  if (!existsSync(path)) {
    const text = await overpass(
      `[out:json][timeout:120][date:"${OSM_DATE}"];rel(${WETTERAUKREIS});out geom;`,
      (t) => {
        const base = (JSON.parse(t) as { osm3s?: { timestamp_osm_base?: string } }).osm3s
          ?.timestamp_osm_base;
        if (!base || Date.parse(base) < Date.parse(OSM_DATE))
          throw new Error(`stale database: osm_base ${base ?? 'missing'}`);
      },
    );
    writeFileSync(path, text);
  }
  const { elements } = JSON.parse(readFileSync(path, 'utf8')) as {
    elements: {
      members: { type: string; role: string; geometry?: { lon: number; lat: number }[] }[];
    }[];
  };
  return elements[0]!.members.flatMap((m) =>
    m.type === 'way' && (m.role === 'outer' || m.role === 'inner') && m.geometry
      ? m.geometry
          .slice(1)
          .map((p, i): [number, number, number, number] => [
            m.geometry![i]!.lon,
            m.geometry![i]!.lat,
            p.lon,
            p.lat,
          ])
      : [],
  );
}

/** The Wetterau square: the five best 2 km squares of the Wetteraukreis, apart, by its wind
 * turbines, solar parks, fields and orchards (`bestSquares`). */
async function wetterauSquares(): Promise<SquareScore[]> {
  const outline = await wetteraukreis();
  const lons = outline.flatMap(([a, , c]) => [a, c]),
    lats = outline.flatMap(([, b, , d]) => [b, d]);
  const area: Box = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
  const path = `${CENSUS}/wetterau.tsv.gz`;
  let text = cached(path, (t) => void wetterauPoints(t));
  if (!text) {
    text = await overpass(wetterauQuery(area, OSM_DATE), (t) => void wetterauPoints(t));
    writeFileSync(path, gzipSync(text, { level: 9 }));
  }
  const points = wetterauPoints(text);
  const squares: SquareScore[] = [];
  for (const s of bestSquares(points, area, (lon, lat) => insideSegments(outline, lon, lat)))
    if (squares.length < 5 && squares.every((t) => !overlaps(t.box, s.box))) squares.push(s);
  return squares;
}

async function wetterauCommand() {
  mkdirSync(CENSUS, { recursive: true });
  for (const s of await wetterauSquares())
    console.info(
      `${s.box.map((v) => v.toFixed(5)).join(', ')}  ${JSON.stringify(s.counts)}  kinds ${s.kinds}  score ${s.score.toFixed(2)}`,
    );
}

async function censusCommand() {
  mkdirSync(CENSUS, { recursive: true });
  const statements = queryStatements(buildQuery(gallerySamples[0]!.box));
  const census = new Census(statements, gallerySamples);
  const t0 = performance.now();
  let pieces = 0;
  for (const piece of censusPieces(PILOT_BOX, 8, 6)) pieces += await addPiece(census, piece);
  console.info(`census: ${pieces} pieces, ${census.entries.size} values in ${seconds(t0)} s`);

  // The probe: every value some statement fetches and no hand rule covers, in each shape it has.
  const shapes = (type: OsmType): Shape[] =>
    type === 'node' ? ['point'] : type === 'way' ? ['area', 'line'] : ['area'];
  const probes: Probe[] = [];
  for (const entry of census.entries.values()) {
    if (entry.structure) continue;
    const types = (['node', 'way', 'relation'] as const).filter(
      (t) =>
        entry[t] > 0 &&
        fetchedBy(
          statements,
          t,
          t === 'relation' ? { ...entry.tags, type: 'multipolygon' } : entry.tags,
        ),
    );
    const wanted = [...new Set(types.flatMap(shapes))];
    if (wanted.length) probes.push({ id: entry.label, tags: entry.tags, shapes: wanted });
  }
  const probed = new Map<string, ProbeShapes>();
  for (let i = 0; i < probes.length; i += 120)
    for (const [id, result] of probeContext(probes.slice(i, i + 120))) probed.set(id, result);
  console.info(`probe: ${probes.length} values`);

  const entries = ordered(
    [...census.entries.values()].map((e) => classify(e, statements, probed.get(e.label))),
  );
  const byLabel = new Map(entries.map((e) => [e.label, e]));
  const statusOf = (label: string) =>
    byLabel.get(label)?.status ?? (label.startsWith('building=') ? 'drawn' : 'unknown');

  // Inside and near each sample: the values not drawn.
  const samples: Record<string, { label: string; status: string; inside: number; near: number }[]> =
    {};
  for (const [id, counts] of census.bySample)
    samples[id] = [...counts]
      .map(([label, c]) => ({ label, status: statusOf(label), ...c }))
      .filter((s) => s.status !== 'drawn')
      .sort((a, b) => b.inside - a.inside || b.near - a.near);

  const squares = await wetterauSquares();

  const json = {
    date: OSM_DATE,
    box: PILOT_BOX,
    pieces,
    statements: statements.length,
    entries,
    samples,
    wetterau: squares.map((s) => ({ ...s, box: s.box.map((v) => Number(v.toFixed(5))) })),
  };
  writeFileSync(`${CENSUS}/census.json`, JSON.stringify(json, null, 1));
  writeFileSync(`${CENSUS}/census.txt`, censusText(entries, samples, squares));
  const counts = { drawn: 0, dropped: 0, unknown: 0 };
  for (const e of entries) counts[e.status]++;
  console.info(
    `census: ${JSON.stringify(counts)} values; wrote ${CENSUS}/census.json and census.txt`,
  );
}

const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

function censusText(
  entries: ClassifiedEntry[],
  samples: Record<string, { label: string; status: string; inside: number; near: number }[]>,
  squares: SquareScore[],
) {
  const out = [
    `OSM census of the pilot box ${PILOT_BOX.join(', ')} (west, south, east, north) at ${OSM_DATE}.`,
    'drawn: the app`s import makes it into something the tile builders draw; dropped: the app`s',
    'query does not fetch it, or the import makes nothing of it; unknown: fetched, but no known use.',
    'Statuses per element type in [ ] where they differ; the row`s is that of its most common type.',
    'Fetched is judged by the value`s own tag (and the companion tags bench/gallery-census.ts names);',
    'made by a probe import of the value alone (bench/gallery-probe.ts).',
    '',
    censusTable(entries),
    `Values not drawn inside each sample (and within ${NEAR_M / 1000} km of it):`,
  ];
  for (const [id, list] of Object.entries(samples)) {
    out.push('', `${id}:`);
    for (const s of list.slice(0, 25))
      out.push(
        `  ${s.status.padEnd(8)} ${s.label.padEnd(50)} inside ${String(s.inside).padStart(5)}  near ${String(s.near).padStart(5)}`,
      );
  }
  out.push(
    '',
    'Wetterau: the best 2 km squares (turbines, solar parks on the ground, fields, orchards), apart:',
  );
  for (const s of squares)
    out.push(
      `  ${s.box.map((v) => v.toFixed(5)).join(', ')}  ${JSON.stringify(s.counts)}  kinds ${s.kinds}  score ${s.score.toFixed(2)}`,
    );
  return out.join('\n') + '\n';
}

const [command, ...rest] = process.argv.slice(2);
if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/gallery.ts')) {
  if (command === 'import') await importCommand(rest);
  else if (command === 'clip') clipCommand(rest);
  else if (command === 'census') await censusCommand();
  else if (command === 'wetterau') await wetterauCommand();
  else
    throw new Error(
      'Usage: bench/gallery.ts clip [ids] [--pbf <file>] | import [ids] [--osm local|overpass] ' +
        '[--terrain dgm1-local|dgm1-hessen|aws] | census | wetterau',
    );
}
