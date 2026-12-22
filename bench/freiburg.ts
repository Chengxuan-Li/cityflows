import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { generatePopulation } from '../src/demand';
import { applyPatch } from '../src/editor/patch';
import { defaultScenario } from '../src/fixtures/scenarios';
import { parseOsm } from '../src/importers/osm/parse';
import type { ImportOptions } from '../src/importers/types';
import { openProject } from '../src/project/open';
import { saveProjectJson } from '../src/project/save';
import type { Project } from '../src/project/types';
import type { City } from '../src/schema';
import { generate } from '../src/transit/generate';
import { readBusRoutes } from '../src/transit/osm-routes';
import { generateRailLines } from '../src/transit/rail-operations';
import { importOsmCached } from './city-cache';

// TASK-198: the showcase landing city. Freiburg im Breisgau's Altstadt and Hauptbahnhof, inside
// the rail line, the rings and the Dreisam: the polygon TASK-197 scouted
// (docs/decisions/2026-11-17-landing-city.md), fetched as fixtures/osm/freiburg-altstadt.osm
// (TASK-201: again on 2026-11-18, with building parts).
// Rebuild the bundled project on purpose with `bench/bundled-cities.ts` (every real place), or
// alone with
//   node --experimental-strip-types --import ./bench/register.ts bench/freiburg.ts

/** TASK-451: importer switches on top of a city's own options; on in the bundled archives. */
export type BuildSwitches = Pick<ImportOptions, 'busStops'>;
export const bundledStops: BuildSwitches = { busStops: true };

export const freiburgExtract = 'fixtures/osm/freiburg-altstadt.osm';
export const freiburgProject = 'fixtures/projects/freiburg.cityflows.json';
/** TASK-201: the Schlossberg's foot and the Dreisam's fall, from AWS Terrain Tiles
 * (`bench/terrain-fetch.ts freiburg`). Not loaded into the project: the owner kept Freiburg flat
 * for now (2026-11-18), as its 3D scene took 15 s to build on terrain against a 5 s budget. */
export const freiburgTerrain = 'fixtures/terrain/freiburg.json';

/** [longitude, latitude], from the decision document's lat lon pairs. */
export const freiburgPolygon: [number, number][] = [
  [7.834, 47.992],
  [7.8368, 47.9962],
  [7.841, 48.001],
  [7.8445, 48.001],
  [7.853, 47.9992],
  [7.8548, 47.9986],
  [7.8578, 47.9968],
  [7.8565, 47.9935],
  [7.856, 47.99],
  [7.85, 47.9895],
  [7.8458, 47.9894],
  [7.842, 47.9908],
  [7.8385, 47.9913],
];

export const freiburgOptions: ImportOptions = {
  importerVersion: '1',
  drivingSide: 'right',
  polygon: freiburgPolygon,
  terrain: false,
};

/** The polygon import of the committed extract, from the import cache when it ran before. */
export function importFreiburg(switches?: BuildSwitches): City {
  const result = importOsmCached(readFileSync(freiburgExtract, 'utf8'), {
    ...freiburgOptions,
    ...switches,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-5)));
  return result.city;
}

/** A road by its OSM way, entering (or leaving) the node mapped from an OSM node. */
function osmRoad(city: City, way: number, node: string, end: 'to' | 'from') {
  const road = Object.values(city.roads).find(
    (r) => r.provenance.osmIds?.includes(way) && r[end] === node,
  );
  if (!road) throw new Error(`Freiburg curation: no road of way ${way} ${end} ${node}`);
  return road;
}

function osmNode(city: City, osmId: number) {
  const node = Object.values(city.nodes).find((n) => n.provenance.osmIds?.[0] === osmId);
  if (!node) throw new Error(`Freiburg curation: no node for OSM node ${osmId}`);
  return node;
}

const curated = { source: 'authored' as const };

/** Removes roads, their turn rules and the nodes only they used. */
function removeRoads(city: City, ids: string[]) {
  for (const id of ids) {
    const { from, to } = city.roads[id]!;
    delete city.roads[id];
    for (const node of Object.values(city.nodes)) {
      node.turnRules = node.turnRules.filter((rule) => rule.from !== id && rule.to !== id);
      node.minorRoads = node.minorRoads.filter((road) => road !== id);
    }
    for (const end of [from, to])
      if (Object.values(city.roads).every((r) => r.from !== end && r.to !== end))
        delete city.nodes[end];
  }
}

/** TASK-198: the edits that make the polygon import the showcase, each keyed to OSM ids so it
 * fails loudly if a rebuilt import moves. */
export function curateFreiburg(city: City): void {
  city.name = 'Freiburg im Breisgau';
  // Stefan-Meier-Straße widens from one lane to five in the last 40 m before the Bismarckallee
  // junctions, over OSM ways too short to change lanes on: the single lane feeds them all.
  const widening = osmNode(city, 2229682285);
  const narrow = osmRoad(city, 44111632, widening.id, 'to');
  const wide = osmRoad(city, 233466343, widening.id, 'from');
  for (const toLane of wide.lanes.keys())
    widening.turnRules.push({
      from: narrow.id,
      to: wide.id,
      fromLane: 0,
      toLane,
      allowed: true,
      provenance: curated,
    });
  // The B 31a's right lane keeps right at a way boundary into the link to Lessingstraße; the
  // import read its slight_right arrow as a move to the middle lane, leaving the link unfed.
  const boundary = osmNode(city, 2427358469);
  const before = osmRoad(city, 309990768, boundary.id, 'to');
  boundary.turnRules = boundary.turnRules.filter((rule) => rule.from !== before.id);

  // TASK-201: the Münster, St. Martin, the gates and the Kaufhaus stand in 3D on their
  // `building:part` areas (the Münster's openwork spire is its 37 to 116 m part), so TASK-198's
  // capped bodies and added tower are gone.

  // Siegesdenkmal: Habsburgerstraße and the Friedrichring/Leopoldring cross as two dual
  // carriageways, a box of four signalised nodes joined by 10 m inner roads that the group's
  // program keeps green. A U-turn round the box (westbound back east, eastbound back west) left
  // turners queued inside it from both sides and locked it from 07:40 (41 trips gridlocked, a
  // 7,904 s visit): the U-turns are banned there.
  for (const [node, from, to] of [
    [334224228, 651622058, 660517976], // n:862: Friedrichring westbound, then south round the box
    [5276630819, 651622057, 651622058], // n:1660: northbound inner road, then west round the box
  ] as const) {
    const at = osmNode(city, node);
    at.turnRules.push({
      from: osmRoad(city, from, at.id, 'to').id,
      to: osmRoad(city, to, at.id, 'from').id,
      allowed: false,
      provenance: curated,
    });
  }
  // The polygon's east tip cuts the ring road where it bends outside for 150 m, so Leopoldring
  // and Schlossbergring are gateways with a primary road's demand each, although most of the
  // ring's traffic passes them by (the demand has no through trips, and the joining way is
  // outside the extract). Their demand is cut to 30%: at full demand Schlossbergring's entry
  // queued for 1,491 s in one lane into the Schwabentor junction.
  for (const way of [243604098, 1259488934]) {
    const gateway = Object.values(city.places).find(
      (p) => p.kind === 'gateway' && p.provenance.osmIds?.includes(way),
    )!;
    gateway.population = Math.round(gateway.population * 0.3);
    gateway.jobs = Math.round(gateway.jobs * 0.3);
  }

  // TASK-207 removed three lots here whose only access the polygon cut prunes; since TASK-281 the
  // importer leaves out every lot no car reaches (ways 3078479, 124266993, 526598839 among them).
  // TASK-207: Schwabentorplatz's bus road and the Schlossbergring's service road go on only into
  // the pedestrian Schwabentor (ways 41455468 and 242280648: trams, buses and bicycles), which
  // the import does not drive, so each was a one-way dead end that a car could enter.
  removeRoads(
    city,
    [30642127, 53799667].map((way) => {
      const roads = Object.values(city.roads).filter((r) => r.provenance.osmIds?.includes(way));
      if (roads.length !== 1) throw new Error(`Freiburg curation: way ${way} moved`);
      return roads[0]!.id;
    }),
  );
  // TASK-207: the ZOB's two-way stretch (way 238477557) ends against the one-way bus road
  // through the station (30655298); its backward lane, a taxi rank, turns round there.
  const zob = osmNode(city, 2463105124);
  zob.turnRules.push({
    from: osmRoad(city, 238477557, zob.id, 'to').id,
    to: osmRoad(city, 238477557, zob.id, 'from').id,
    allowed: true,
    provenance: curated,
  });
}

/** The bus routes mapped in an extract; the ten have none. Parses only what may have one. */
function routesOf(xml: string, city: City) {
  if (!/["']route["']/.test(xml) || !/["'](trolley)?bus["']/.test(xml)) return [];
  const data = parseOsm(xml);
  if (typeof data === 'string') throw new Error(data);
  return readBusRoutes(data, city);
}

/** A bundled real place as the app opens it: the city with bus lines over its stops (TASK-453, seed
 * 1; no run serves them) and those of its extract `xml`, its train and tram service as rail lines
 * (TASK-454), the showcase demand (0.15 persons per resident, mode choice on) and its population,
 * paused at 07:00, saved with a fixed date so a rebuild of the same city is byte-identical. */
export async function showcaseProject(
  city: City,
  id: string,
  savedAt: string,
  xml: string,
  view?: Project['view'],
  /** The showcase sample, 15% of the residents the import counts (TASK-523: the Lübeck region's
   * is calibrated to its real population). */
  personsPerResident = 0.15,
): Promise<string> {
  const project = showcase(city, id, xml, view, personsPerResident);
  return saveProjectJson(project, { projectId: id, savedAt });
}

/** `showcaseProject`'s project before it is saved (Stage 1: a shard's is sharded straight from it,
 * its whole JSON being too long for one string). */
export function showcase(
  city: City,
  id: string,
  xml: string,
  view?: Project['view'],
  personsPerResident = 0.15,
): Project {
  const scenario = defaultScenario('grid5x5');
  scenario.id = id;
  scenario.name = city.name;
  scenario.demand.personsPerResident = personsPerResident;
  // The population ships with the project: generating it took 1.3 s of the landing load.
  const population = generatePopulation(city, scenario.demand);
  if (city.transit) {
    const { transit, nextId } = generate(city, 1, {
      demand: scenario.demand,
      routes: routesOf(xml, city),
    });
    city = applyPatch(city, { set: {}, remove: {}, transit, nextId });
    // After the bus lines, so that their ids stay (TASK-454).
    const { transit: rail, nextId: next } = generateRailLines(city);
    city = applyPatch(city, { set: {}, remove: {}, transit: rail, nextId: next });
  }
  return { city, population, scenarios: [scenario], ...(view && { view }) };
}

/** The bundled project: the curated city with the showcase 3D camera. */
export async function buildFreiburgProject(
  switches: BuildSwitches = bundledStops,
): Promise<string> {
  const city = importFreiburg(switches);
  curateFreiburg(city);
  // The showcase 3D camera: from over the Dreisam towards the Münster and the Schlossberg.
  const view = {
    camera: { '3d': { centre: { x: -300, y: 220 }, scale: 1.18, pitch: 50, bearing: -60 } },
    layers: null,
    selection: null,
  };
  const xml = readFileSync(freiburgExtract, 'utf8');
  return showcaseProject(city, 'freiburg', '2026-11-17T00:00:00.000Z', xml, view);
}

/** The committed bundled project, opened as the app opens it. */
export async function openFreiburg(): Promise<Project> {
  const result = await openProject(readFileSync(freiburgProject, 'utf8'));
  if (!result.ok) throw new Error(`${result.file}: ${result.error}`);
  return result.project;
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/freiburg.ts')) {
  const json = await buildFreiburgProject();
  writeFileSync(freiburgProject, json);
  console.info(`${freiburgProject}: ${(json.length / 1e6).toFixed(2)} MB`);
}
