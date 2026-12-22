import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import process from 'node:process';
import { manifestSchema, type Manifest } from '../src/project/manifest';
import { openProject } from '../src/project/open';
import { compileOpened } from '../src/project/fit-connectors';
import { openingDetail } from '../src/network/detail';
import { buildCellArchive, CELL_INDEX_FILE } from '../src/network/cell-archive';
import { roadLevelGraph } from '../src/routing/graph';
import { joinParking, joinTiles, shardProject, type TileDocument } from '../src/project/shards';
import type { Project } from '../src/project/types';
import type { City } from '../src/schema';
import { bundledRegionWindows, type RegionWindow } from '../src/project/windows';
import { importOsmCached } from './city-cache';
import { readOsmTiles } from './osm-tiles';
import {
  buildFreiburgProject,
  bundledStops,
  showcaseProject,
  type BuildSwitches,
} from './freiburg';
import { loadAuditCity } from './junction-audit';

// TASK-258: the builder of every bundled real place. Freiburg keeps its
// recipe and curation (`bench/freiburg.ts`); the other cities ship the raw import of their
// committed extract with the options their own tests use (`loadAuditCity`), as the owner's
// 2026-11-20 rule asks: no per-id curation. tests/city/bundled-cities.city.test.ts fails when an
// archive no longer matches a fresh build. Boston refreshes its landside but keeps
// its pinned airside layout. All have the bus stops of their extract and generated bus lines
// (TASK-451, TASK-453), which no run serves, and their trains and trams as generated rail lines
// (TASK-454). After an importer change rebuild them all with
//   node --experimental-strip-types --import ./bench/register.ts bench/bundled-cities.ts
// or some of them by id (`... bench/bundled-cities.ts munich sindelfingen`).

export const projectFile = (id: string) => `fixtures/projects/${id}.cityflows.json`;

/** TASK-523: the places too large for one archive file, stored as a core and 2 km tiles of context
 * (`src/project/shards.ts`), gzipped, under `fixtures/projects/<id>/`. */
export const shardedPlaces = new Set(['luebeck-region']);
export const shardDir = (id: string) => `fixtures/projects/${id}`;
const coreFile = (id: string) => `${shardDir(id)}/core.cityflows.json.gz`;

/** A built archive as committed: one document, or for a sharded place its core and tiles. */
export async function archiveOf(id: string, json: string) {
  if (!shardedPlaces.has(id)) return { core: json, tiles: {} as Record<string, string> };
  const { manifest } = JSON.parse(json) as { manifest: unknown };
  const { projectId, savedAt, licenses } = manifestSchema.parse(manifest);
  const opened = await openProject(json);
  if (!opened.ok) throw new Error(opened.error);
  return shardProject(opened.project, { projectId, savedAt, licenses });
}

/** Writes a built archive (gzip level 9, which is deterministic, for a sharded place). */
export async function writeArchive(id: string, json: string) {
  if (id in regionWindowBuilds) {
    mkdirSync(shardDir(id), { recursive: true });
    return writeFileSync(coreFile(id), gzipSync(json, { level: 9 }));
  }
  if (!shardedPlaces.has(id)) return writeFileSync(projectFile(id), json);
  const { core, tiles } = await archiveOf(id, json);
  rmSync(shardDir(id), { recursive: true, force: true });
  for (const [file, text] of Object.entries({ 'core.cityflows.json': core, ...tiles })) {
    const path = `${shardDir(id)}/${file}.gz`;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, gzipSync(text, { level: 9 }));
  }
  if (cellPlaces.has(id)) await writeCells(id);
}

/** Traffic cells, phase 4: the places whose archive carries a cell plan
 * (`src/network/cell-archive.ts`, `fixtures/projects/<id>/cells/index.json.gz`), by which the app
 * compiles them a cell at a time. It is written from the committed archive, as the app opens it:
 *   node --experimental-strip-types --import ./bench/register.ts bench/bundled-cities.ts --cells luebeck-region */
export const cellPlaces = new Set(['luebeck-region']);

export async function writeCells(id: string) {
  const started = performance.now();
  const { core, tile } = await readArchive(id);
  let cityHash = '';
  const opened = await openProject(core, {
    tile,
    manifest: (manifest) => (cityHash = manifest.files['city.json'] ?? ''),
  });
  if (!opened.ok) throw new Error(`${opened.file}: ${opened.error}`);
  const { city: source } = opened.project;
  const detail = openingDetail(Object.values(source.nodes).map(({ pos }) => pos));
  const options = detail ? { detail } : {};
  const compileStarted = performance.now();
  const { city, validation, moved } = compileOpened(source, () => {}, options);
  const compileS = (performance.now() - compileStarted) / 1000;
  if (!validation.ok) throw new Error(`${id} does not compile`);
  // The app compiles the city as read; one whose connectors are fitted first is not this one.
  if (moved.length) throw new Error(`${id}: ${moved.length} connectors fitted, no cells`);
  const times: Record<string, number> = {};
  let lapped = performance.now();
  const archive = buildCellArchive(
    city,
    validation.compiled,
    cityHash,
    options,
    25,
    (step) => {
      times[step] = (performance.now() - lapped) / 1000;
      lapped = performance.now();
    },
    roadLevelGraph(validation.compiled),
  );
  const dir = `${shardDir(id)}/cells`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const gz = gzipSync(archive.index, { level: 9 });
  writeFileSync(`${shardDir(id)}/${CELL_INDEX_FILE}.gz`, gz);
  const halos = Array.from(archive.plan.halo);
  console.info(
    `${id}: ${archive.plan.count} cells (halo ${Math.min(...halos)}-${Math.max(...halos)} rings), ` +
      `index ${(archive.index.length / 1e6).toFixed(2)} MB, ${(gz.length / 1e6).toFixed(2)} MB gzipped, ` +
      `compile ${compileS.toFixed(1)} s, ` +
      Object.entries(times)
        .map(([name, s]) => `${name} ${s.toFixed(1)} s`)
        .join(', ') +
      `, all ${((performance.now() - started) / 1000).toFixed(1)} s`,
  );
}

/** The committed archive as one parsed document, as `saveProjectJson` writes it: a sharded place's
 * core with its context features back and without `manifest.shards` (its `city.json` hash stays
 * the core's). */
export async function archiveDocument(id: string) {
  const { core, tile } = await readArchive(id);
  return joinedDocument(core, tile);
}

/** A built archive (`realPlaceBuilds`' JSON) as `archiveDocument` reads it once committed: a sharded
 * place's is opened, saved and sharded first (`archiveOf`), which adds the schema's defaults. */
export async function committedDocument(id: string, json: string) {
  const { core, tiles } = await archiveOf(id, json);
  return joinedDocument(core, async (file) => tiles[file]!);
}

async function joinedDocument(core: string, tile: (file: string) => Promise<string>) {
  const document = JSON.parse(core) as { manifest: Manifest; city: City } & Record<string, unknown>;
  const shards = document.manifest.shards;
  if (shards) {
    const tiles = await Promise.all(
      [...shards.tiles, ...(shards.base ? [shards.base] : [])].map(
        async ({ file }) => JSON.parse(await tile(file)) as TileDocument,
      ),
    );
    document.city.context = { ...document.city.context, features: joinTiles(tiles) };
    joinParking(document.city as unknown as Parameters<typeof joinParking>[0], tiles);
    delete document.manifest.shards;
  }
  return document;
}

/** Traffic cells, phase 4: a committed sharded archive written again as `shardProject` lays it out
 * now (with the base member), its city and its cell plan unchanged:
 *   node --experimental-strip-types --import ./bench/register.ts bench/bundled-cities.ts --reshard luebeck-region */
export async function reshard(id: string) {
  const { core, tile } = await readArchive(id);
  const before = manifestSchema.parse((JSON.parse(core) as { manifest: unknown }).manifest);
  const opened = await openProject(core, { tile });
  if (!opened.ok) throw new Error(`${opened.file}: ${opened.error}`);
  const { projectId, savedAt, licenses } = before;
  const sharded = await shardProject(opened.project, { projectId, savedAt, licenses });
  const after = manifestSchema.parse((JSON.parse(sharded.core) as { manifest: unknown }).manifest);
  if (JSON.stringify(after.files) !== JSON.stringify(before.files))
    throw new Error(`${id}: the members' hashes changed`);
  rmSync(`${shardDir(id)}/tiles`, { recursive: true, force: true });
  for (const [file, text] of Object.entries({
    'core.cityflows.json': sharded.core,
    ...sharded.tiles,
  })) {
    const path = `${shardDir(id)}/${file}.gz`;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, gzipSync(text, { level: 9 }));
  }
}

/** The committed archive's document (a sharded place's core) and a reader of its tiles. */
export async function readArchive(id: string) {
  if (existsSync(coreFile(id)))
    return {
      core: gunzipSync(readFileSync(coreFile(id))).toString('utf8'),
      tile: async (file: string) =>
        gunzipSync(readFileSync(`${shardDir(id)}/${file}.gz`)).toString('utf8'),
    };
  return {
    core: readFileSync(projectFile(id), 'utf8'),
    tile: async (file: string): Promise<string> => {
      throw new Error(`${id} has no tile ${file}`);
    },
  };
}

/** The committed extract of a real place. */
const extracts: Record<string, string> = {
  munich: 'munich-donnersberger',
  freiburg: 'freiburg-altstadt',
  sindelfingen: 'sindelfingen-a81',
  philadelphia: 'philadelphia-center-city',
  luebeck: 'luebeck-altstadt',
  york: 'york-walls-v11',
};
export const extractFile = (id: string) => `fixtures/osm/${extracts[id] ?? id}.osm`;
/** TASK-523: Lübeck and surroundings' fixtures stay on the machines that build it, never in git
 * (owner, 2026-12-21); what reads a place of the region leaves it out where they are missing. */
export const hasRegionData =
  existsSync('fixtures/projects/luebeck-region/core.cityflows.json.gz') &&
  existsSync('fixtures/osm/luebeck-region');
export const localPlace = (id: string) => hasRegionData || !id.startsWith('luebeck-region');
/** TASK-523: a place fetched in tiles keeps them gzipped in a directory of its id. */
const tiledExtracts = new Set(['luebeck-region']);
/** Land cover fetched after the tiles (docs/findings/2026-12-12-land-cover): fields, orchards,
 * heath, wetland, golf and hedges the app's query of version 14 did not ask for, merged after the
 * tiles (`readOsmTiles`). */
const supplements: Record<string, string[]> = {
  'luebeck-region': ['fixtures/osm/luebeck-region-landcover.osm.gz'],
};
/** The committed extract of a real place as one OSM XML document, merged from its tiles if tiled. */
export const extractOf = (id: string) =>
  tiledExtracts.has(id)
    ? readOsmTiles(`fixtures/osm/${id}`, supplements[id])
    : readFileSync(extractFile(id), 'utf8');

/** The bbox import as the city's tests make it, flat: with the terrain fixture the 3D scene took
 * 9.8 s (Munich) and 19.5 s (Sindelfingen) after the click against the landing budget of 5 s
 * (TASK-258), so the terrain is dropped as Freiburg's is (TASK-201). */
async function rawImport(
  id: 'munich' | 'sindelfingen',
  name: string,
  switches: BuildSwitches = bundledStops,
): Promise<string> {
  const city = loadAuditCity(id, undefined, switches);
  city.name = name;
  delete city.terrain;
  return showcaseProject(city, id, '2026-11-20T00:00:00.000Z', extractOf(id));
}

/** TASK-285: Center City, Philadelphia, from the Vine Street Expressway to just south of Spruce
 * Street and from 19th to 12th Street: TASK-259's polygon, [longitude, latitude]
 * (docs/decisions/2026-11-20-more-cities.md, fixtures/osm/ATTRIBUTION.txt). */
export const philadelphiaPolygon: [number, number][] = [
  [-75.159, 39.9592],
  [-75.17, 39.9592],
  [-75.1722, 39.9585],
  [-75.173, 39.9566],
  [-75.173, 39.9465],
  [-75.159, 39.9465],
];

/** The polygon import with Freiburg's options but not its curation, flat. */
async function philadelphia(switches = bundledStops): Promise<string> {
  const xml = extractOf('philadelphia');
  const result = importOsmCached(xml, {
    importerVersion: '1',
    drivingSide: 'right',
    polygon: philadelphiaPolygon,
    terrain: false,
    ...switches,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-5)));
  result.city.name = 'Philadelphia Center City';
  return showcaseProject(result.city, 'philadelphia', '2026-11-21T00:00:00.000Z', xml);
}

/** TASK-284: the polygon import of an extract TASK-259 scouted, with Freiburg's options but not
 * its curation, flat. The driving side is left to the importer, which infers it from the location
 * (TASK-268: York left, Lübeck right). The polygon is TASK-259's lat lon pairs
 * (docs/decisions/2026-11-20-more-cities.md, fixtures/osm/ATTRIBUTION.txt). */
async function polygonImport(
  id: string,
  extract: string,
  latLon: string,
  name: string,
  switches: BuildSwitches = bundledStops,
) {
  const values = latLon.trim().split(/\s+/).map(Number);
  const polygon = values.flatMap((lat, i, all): [number, number][] =>
    i % 2 ? [] : [[all[i + 1]!, lat]],
  );
  const xml = readFileSync(`fixtures/osm/${extract}`, 'utf8');
  const result = importOsmCached(xml, {
    importerVersion: '1',
    polygon,
    terrain: false,
    ...switches,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-5)));
  result.city.name = name;
  return showcaseProject(result.city, id, '2026-11-21T00:00:00.000Z', xml);
}

/** TASK-523 (owner item of 2026-12-11): Lübeck and its surroundings in a 22 km square, its
 * edges along the meridians and parallels, so axis-aligned in the import's frame (origin at the
 * square's centre in degrees), [longitude, latitude]
 * (docs/findings/2026-12-11-523-luebeck-region/README.md, fixtures/osm/ATTRIBUTION.txt). */
export const luebeckRegionSquare: [number, number][] = [
  [10.532417, 53.769186],
  [10.867583, 53.769186],
  [10.867583, 53.966814],
  [10.532417, 53.966814],
];

/** The core of the square: Lübeck Altstadt's polygon (the island and the Hbf). The extract reads
 * the app's whole query there and only the coarse reading elsewhere, and only the core houses
 * people: land use read without its buildings would house some 1.6 million. */
export const luebeckRegionCore: [number, number][] = [
  [10.6895, 53.876],
  [10.682, 53.8738],
  [10.6775, 53.8725],
  [10.673, 53.8708],
  [10.666, 53.868],
  [10.669, 53.865],
  [10.6745, 53.864],
  [10.679, 53.8618],
  [10.687, 53.856],
  [10.695, 53.8612],
  [10.6982, 53.8655],
  [10.6985, 53.871],
  [10.695, 53.8752],
];

/**
 * TASK-523: the region's demand, 15% of its real residents as elsewhere. The import counts 829,929
 * residents in the square (untagged buildings count as homes of four storeys), some 2.8 times the
 * real figure of about 300,000 (Lübeck's 218,000 and its neighbours inside the square), so the
 * showcase's 0.15 a counted resident would be 42% of the real ones:
 * 0.15 x 300,000 / 829,929 = 0.054 (findings 40). The windows, test fixtures, keep 0.15.
 */
export const LUEBECK_REGION_PERSONS_PER_RESIDENT = 0.054;

/** The square's import, flat, with the plain past its edge; the bulk path lifts the 50 km² cap.
 * TASK-523 (plan Task 5a, D1): a window of it is the same import over the window's box. */
async function luebeckRegion(switches = bundledStops, window?: RegionWindow): Promise<string> {
  // TASK-523: the full extract, 16 tiles of the app's query (fixtures/osm/luebeck-region/). People
  // live everywhere in the square (`luebeckRegionCore` gave the coarse build its demand area).
  const xml = extractOf('luebeck-region');
  const result = importOsmCached(xml, {
    importerVersion: '1',
    polygon: window?.polygon ?? luebeckRegionSquare,
    bulk: true,
    terrain: false,
    ...switches,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-5)));
  const { city } = result;
  city.name = 'Lübeck and surroundings';
  city.geo!.surroundings = 'plain';
  // The 3D view from high over the south-west, the square and the plain past it.
  const view = {
    camera: { '3d': { centre: { x: 0, y: 0 }, scale: 0.85, pitch: 50, bearing: -25 } },
    layers: null,
    selection: null,
  };
  // A window opens framed on its own box, as other places do.
  if (window) return showcaseProject(city, window.id, '2026-12-11T00:00:00.000Z', xml);
  return showcaseProject(
    city,
    'luebeck-region',
    '2026-12-11T00:00:00.000Z',
    xml,
    view,
    LUEBECK_REGION_PERSONS_PER_RESIDENT,
  );
}

/** Builds each bundled real place by its id (`?city=<id>`, `src/ui/bundled-projects.ts`). */
export const realPlaceBuilds: Record<string, (switches?: BuildSwitches) => Promise<string>> = {
  freiburg: buildFreiburgProject,
  munich: (on) => rawImport('munich', 'Munich Donnersbergerbrücke', on),
  sindelfingen: (on) => rawImport('sindelfingen', 'Sindelfingen A81', on),
  philadelphia,
  // The Altstadt island and the Hbf: the Trave, the Elbe-Lübeck canal, the rail line.
  luebeck: (on) =>
    polygonImport(
      'luebeck',
      'luebeck-altstadt.osm',
      `53.876 10.6895 53.8738 10.682 53.8725 10.6775 53.8708 10.673 53.868 10.666 53.865 10.669
       53.864 10.6745 53.8618 10.679 53.856 10.687 53.8612 10.695 53.8655 10.6982 53.871 10.6985
       53.8752 10.695`,
      'Lübeck Altstadt',
      on,
    ),
  // Inside the walls and the inner ring, with the station (query version 11, with the walls).
  york: (on) =>
    polygonImport(
      'york',
      'york-walls-v11.osm',
      `53.9655 -1.0835 53.9634 -1.0872 53.9628 -1.0895 53.9614 -1.0908 53.9604 -1.0945 53.9592
       -1.0975 53.9556 -1.0968 53.9543 -1.0925 53.9522 -1.0885 53.9514 -1.0842 53.952 -1.0808
       53.9521 -1.078 53.9533 -1.0737 53.9555 -1.0718 53.9577 -1.0713 53.9611 -1.0724 53.9633
       -1.0754 53.9647 -1.0775`,
      'York city centre',
      on,
    ),
  // TASK-295: the aerodrome between the Royal Albert and King George V Docks, with Hartmann
  // Road, the Connaught Bridge, North Woolwich Road and the DLR (the lead's query-12 polygon).
  'london-city-airport': (on) =>
    polygonImport(
      'london-city-airport',
      'london-city-airport.osm',
      '51.4995 0.0356 51.4995 0.0724 51.509 0.0724 51.509 0.0356',
      'London City Airport',
      on,
    ),
  heathrow: (on) =>
    polygonImport(
      'heathrow',
      'heathrow.osm',
      '51.454 -0.4948 51.454 -0.4115 51.4804 -0.4115 51.4804 -0.4948',
      'London Heathrow Airport',
      on,
    ),
  // TASK-302: the aerodrome with Kloten, Rümlang and Oberglatt's edges, the A51 and the rail
  // station under the terminal (TASK-309's extract polygon, fixtures/osm/ATTRIBUTION.txt).
  'zurich-airport': (on) =>
    polygonImport(
      'zurich-airport',
      'zurich-airport.osm',
      '47.438 8.5307 47.438 8.5802 47.4858 8.5802 47.4858 8.5307',
      'Zurich Airport',
      on,
    ),
  'boston-logan': rebuildBoston,
  'luebeck-region': luebeckRegion,
  // Land cover (docs/findings/2026-12-12-land-cover): Wulfsdorf and Beidendorf south of Lübeck,
  // 2.7 km square: fields and Knicks, meadows, scrub, woods, allotments, a reedbed and a nursery.
  'luebeck-wulfsdorf': (on) =>
    polygonImport(
      'luebeck-wulfsdorf',
      'luebeck-wulfsdorf.osm',
      '53.814 10.662 53.814 10.703 53.838 10.703 53.838 10.662',
      'Lübeck Wulfsdorf',
      on,
    ),
};

/** TASK-284: bundles available by `?city=<id>` while their showcase gates are pending. */
export const heldOutOfPanel: Record<string, string> = {
  'luebeck-wulfsdorf': 'a test place for land cover (2026-12-12), not a traffic showcase',
};

/** TASK-391: rebuild the landside without replacing TASK-303's pinned apron layout. */
async function rebuildBoston(switches = bundledStops): Promise<string> {
  const id = 'boston-logan';
  const pinned = (await openBundled(id)).city;
  const polygon = pinned.geo?.boundary;
  if (!polygon || !pinned.airport) throw new Error('Boston requires the pinned airport and crop');
  const xml = extractOf(id);
  const result = importOsmCached(xml, {
    importerVersion: '1',
    polygon,
    terrain: false,
    ...switches,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-5)));
  const { city } = result;
  for (const crossing of pinned.airport.roadCrossings)
    for (const road of crossing.roads)
      if (!city.roads[road]?.provenance.osmIds?.some((way) => crossing.roadOsmIds.includes(way)))
        throw new Error(`Boston airside crossing no longer matches road ${road}`);
  city.airport = pinned.airport;
  // The ids of the pinned airside count, not those of the lines generated onto it before.
  const ids = JSON.stringify(pinned.airport).matchAll(/"[a-z]+:(\d+)"/g);
  for (const [, id] of ids) city.nextId = Math.max(city.nextId, Number(id) + 1);
  city.name = pinned.name;
  return showcaseProject(city, id, '2026-11-21T00:00:00.000Z', xml);
}

/** TASK-523 (plan Task 5a): the windows the app opens of a region too large for one tab, each
 * built as its region is over its own box and stored as one gzipped document,
 * `fixtures/projects/<window id>/core.cityflows.json.gz`. */
export const regionWindowBuilds: Record<string, (switches?: BuildSwitches) => Promise<string>> =
  Object.fromEntries(
    bundledRegionWindows['luebeck-region']!.map((window) => [
      window.id,
      (switches?: BuildSwitches) => luebeckRegion(switches, window),
    ]),
  );

/** The committed bundled project, opened as the app opens it. */
export async function openBundled(id: string): Promise<Project> {
  const { core, tile } = await readArchive(id);
  const result = await openProject(core, { tile });
  if (!result.ok) throw new Error(`${result.file}: ${result.error}`);
  return result.project;
}

if (
  process.argv[1]?.replaceAll('\\', '/').endsWith('bench/bundled-cities.ts') &&
  process.argv[2] === '--cells'
) {
  for (const id of process.argv.slice(3)) await writeCells(id);
} else if (
  process.argv[1]?.replaceAll('\\', '/').endsWith('bench/bundled-cities.ts') &&
  process.argv[2] === '--reshard'
) {
  for (const id of process.argv.slice(3)) await reshard(id);
} else if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/bundled-cities.ts')) {
  const ids = process.argv.slice(2);
  const windows = (id: string) =>
    id.endsWith('-windows')
      ? Object.keys(regionWindowBuilds).filter((w) => w.startsWith(id.slice(0, -'windows'.length)))
      : [id];
  for (const id of (ids.length ? ids : Object.keys(realPlaceBuilds)).flatMap(windows)) {
    const build = realPlaceBuilds[id] ?? regionWindowBuilds[id];
    if (!build) throw new Error(`Unknown real place ${id}: ${Object.keys(realPlaceBuilds)}`);
    const start = performance.now();
    // A window with no drivable road (woods, fields, water) is no place: none is committed.
    const json = await build().catch((error: unknown) => {
      if (id in regionWindowBuilds && String(error).includes('osm_no_drivable_ways')) return '';
      throw error;
    });
    if (!json) {
      rmSync(shardDir(id), { recursive: true, force: true });
      console.info(`${id}: no drivable road, no window`);
      continue;
    }
    await writeArchive(id, json);
    console.info(
      `${id}: ${(json.length / 1e6).toFixed(2)} MB${shardedPlaces.has(id) ? ' (sharded)' : ''}, ` +
        `${((performance.now() - start) / 1000).toFixed(1)} s, ` +
        `peak ${(process.resourceUsage().maxRSS / 1e6).toFixed(2)} GB`,
    );
  }
}
