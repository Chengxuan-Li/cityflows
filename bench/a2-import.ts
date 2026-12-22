import { execFile, fork } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { freemem } from 'node:os';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  cumulativeLengths,
  pointAtDistance,
  pointInPolygon,
  polylineLength,
} from '../src/geo/polyline';
import type { Vec2 } from '../src/geo/vec2';
import { importOsm } from '../src/importers/osm';
import { fetchTerrainFrom } from '../src/importers/terrain-sources';
import { defaultScenario } from '../src/fixtures/scenarios';
import { compileWithoutWalk } from '../src/network';
import { sha256 } from '../src/project/hash';
import { openProject } from '../src/project/open';
import { shardProject } from '../src/project/shards';
import { citySchema, type City, type ContextFeature } from '../src/schema';
import { globalGrid, tileAt, type TileKey } from '../src/tiled/grid';
import { LUEBECK_REGION_PERSONS_PER_RESIDENT } from './bundled-cities';
import { showcase } from './freiburg';
import { DROPPED_WAYS, osmium, queryExpressions } from './osm-pbf';
import { localTerrainFiles, terrainDataRoot } from './terrain-files';
import {
  A2_ORIGIN,
  A2_SHARDS,
  a2Frame,
  children,
  grow,
  parseUnit,
  ringOf,
  square,
  type LonLatBox,
  squareRing,
  tileBox,
  unitName,
} from './shard-grid';

// Stage 1, the pilot's import (docs/decisions/2026-12-20-large-regions-plan.md, "Stage 3: the
// pilot's geometry"): area A2's shards, each cut from the dated extract with a margin and imported
// alone at full detail, all in A2's one frame (`A2_ORIGIN`), into a project laid out as the Lübeck
// region's (core and 2 km tiles, gzipped: what bench/tiles-build-3d.ts and tiles-build-layers.ts
// open with --project), with a shard.json that says what the shard owns and where its network
// meets its neighbours'.
//
//   node --experimental-strip-types --import ./bench/register.ts bench/a2-import.ts run \
//     --pbf <a2 extract .osm.pbf> --out <dir> [--units z10-536-346,...] [--z11 536-346,...]
//     [--margin 1000] [--heap 64000] [--max-gb 100] [--reserve-gb 24] [--clips 8]
//   ... bench/a2-import.ts import --unit z10-536-346 --out <dir> [--margin 1000]   (one unit, here)
//   ... bench/a2-import.ts seams --out <dir> [--units ...] [--z11 ...]   (neighbours compared)
//   ... bench/a2-import.ts report --out <dir> [--units ...] [--z11 ...]  (measurements, MB/km²)
//
// A unit is a z10 shard, or one of its four z11 children where --z11 splits it; its square is the
// global grid's (src/tiled/grid.ts) in A2's frame. Ownership, one rule in every unit so that
// neighbours agree: a road belongs to the unit whose square holds the middle of its centre line, a
// place, car park or context feature to the one holding its centre; the margin's copies are there
// so that what the unit owns is imported whole, and house nobody (`demandArea` is the square).
// Edge nodes are the nodes where an owned road meets a neighbour's, by OSM ID. The pool runs the
// imports in child processes, largest extract first, starting the next as one ends while the
// machine keeps `--reserve-gb` free and this run's estimate stays under `--max-gb`.

const script = fileURLToPath(import.meta.url);
const run = promisify(execFile);
const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const GB = 1e9;
/** The date the pilot's OSM is pinned to (germany-261215.osm.pbf). */
const SNAPSHOT = '2026-12-15T00:00:00.000Z';
/** Within this distance of a unit's edge, roads and places are kept in shard.json for the seam
 * checks. */
const SEAM_M = 400;

const paths = (out: string, unit: string) => ({
  osm: `${out}/osm/${unit}.osm`,
  project: `${out}/projects/${unit}`,
  log: `${out}/logs/${unit}.log`,
});

/** The units of a run: the shards, the split ones as their z11 children. */
/** Whether a lon/lat box meets a state (its outline among the terrain inputs: Hessen,
 * Rheinland-Pfalz, Bayern), on a lattice of about 500 m: a unit waits for the state's DGM1. */
function meetsState(name: string, [w, s, e, n]: LonLatBox) {
  const states = JSON.parse(
    readFileSync(`${terrainDataRoot()}/osm/states-261215.geojson`, 'utf8'),
  ) as {
    features: { properties: { name?: string }; geometry: { coordinates: number[][][][] } }[];
  };
  const state = states.features.find((f) => f.properties.name === name);
  if (!state) throw new Error(`No outline of ${name}`);
  const rings = state.geometry.coordinates.map((polygon) =>
    polygon[0]!.map(([x, y]) => ({ x: x!, y: y! })),
  );
  for (let lon = w; lon <= e; lon += 0.007)
    for (let lat = s; lat <= n; lat += 0.0045)
      if (rings.some((ring) => pointInPolygon({ x: lon, y: lat }, ring))) return true;
  return false;
}

function units(): TileKey[] {
  const listed = option('units')?.split(',').map(parseUnit);
  const split = new Set(option('z11')?.split(',') ?? []);
  const all = (listed ?? A2_SHARDS).flatMap((s) =>
    s.z === 10 && split.has(`${s.x}-${s.y}`) ? children(s) : [s],
  );
  // `--meets <state>` keeps the units whose box meets it, `--avoids <state>` those that do not.
  const box = (u: TileKey) => grow(tileBox(u), Number(option('margin') ?? 1000));
  const meets = option('meets'),
    avoids = option('avoids');
  return all.filter(
    (u) => (!meets || meetsState(meets, box(u))) && (!avoids || !meetsState(avoids, box(u))),
  );
}

type Square = ReturnType<typeof square>;
const inside = (s: Square, p: Vec2) =>
  p.x >= s.minX && p.x < s.maxX && p.y >= s.minY && p.y < s.maxY;
/** Metres from a point to the square's nearest edge, inside or out (negative outside). */
const edgeDistance = (s: Square, p: Vec2) =>
  Math.min(p.x - s.minX, s.maxX - p.x, p.y - s.minY, s.maxY - p.y);
const centre = (points: readonly Vec2[]): Vec2 => {
  let x = 0,
    y = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
  }
  return { x: x / points.length, y: y / points.length };
};
const boxOf = (points: readonly Vec2[]) => {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
};
const boxCentre = (points: readonly Vec2[]): Vec2 => {
  const b = boxOf(points);
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
};
const midpoint = (line: readonly Vec2[]) =>
  pointAtDistance(line, cumulativeLengths(line), polylineLength(line) / 2);
const ringArea = (ring: readonly Vec2[]) => {
  let a = 0;
  for (let i = 1; i < ring.length; i++)
    a += ring[i - 1]!.x * ring[i]!.y - ring[i]!.x * ring[i - 1]!.y;
  return Math.abs(a) / 2;
};
const osmKey = (ids: readonly number[] | undefined) => (ids?.length ? ids.join('+') : '-');

/** What a unit owns, its edge nodes and the near-edge records the seam check compares. */
function shardIndex(city: City, unit: TileKey, sq: Square) {
  const nodeKey = (id: string) => osmKey(city.nodes[id]!.provenance.osmIds);
  const grid = globalGrid(city.geo!);
  const self = unitName(unit);
  const mine = (p: Vec2) => {
    const t = tileAt(grid, unit.z, p.x, p.y);
    return t.x === unit.x && t.y === unit.y;
  };
  /** Each road's owning unit, at this unit's zoom (a split neighbour's children are named at
   * z11 from a z10 unit's view as their parent: the join resolves that by OSM ID). */
  const roadOwner = new Map<string, string>();
  const nearRoads: Record<string, unknown>[] = [];
  const roads = { owned: 0, margin: 0, ownedKm: 0 };
  for (const road of Object.values(city.roads)) {
    const mid = midpoint(road.centerline);
    const at = tileAt(grid, unit.z, mid.x, mid.y);
    const owned = at.x === unit.x && at.y === unit.y;
    roadOwner.set(road.id, owned ? self : unitName({ z: unit.z, ...at }));
    roads[owned ? 'owned' : 'margin']++;
    if (owned) roads.ownedKm += polylineLength(road.centerline) / 1000;
    if (Math.abs(edgeDistance(sq, mid)) <= SEAM_M)
      nearRoads.push({
        key: `${osmKey(road.provenance.osmIds)}:${nodeKey(road.from)}>${nodeKey(road.to)}`,
        owned,
        owner: roadOwner.get(road.id),
        roadClass: road.roadClass,
        lanes: road.lanes.map((l) => l.widthM),
        line: road.centerline,
      });
  }
  roads.ownedKm = Math.round(roads.ownedKm);
  const touching = new Map<string, Set<string>>();
  for (const road of Object.values(city.roads))
    for (const node of [road.from, road.to])
      touching.set(node, (touching.get(node) ?? new Set()).add(roadOwner.get(road.id)!));
  const edgeNodes = [...touching]
    .filter(([, owners]) => owners.has(self) && owners.size > 1)
    .map(([id, owners]) => ({
      osm: city.nodes[id]!.provenance.osmIds ?? [],
      pos: city.nodes[id]!.pos,
      units: [...owners].filter((u) => u !== self).sort(),
    }))
    .sort((a, b) => a.pos.x - b.pos.x || a.pos.y - b.pos.y);

  const places = {
    owned: 0,
    margin: 0,
    gateways: 0,
    residents: 0,
    jobs: 0,
    marginResidents: 0,
    marginJobs: 0,
    byKind: {} as Record<string, number>,
  };
  const nearPlaces: Record<string, unknown>[] = [];
  for (const place of Object.values(city.places)) {
    if (place.kind === 'gateway') {
      places.gateways++;
      continue;
    }
    const at = place.shape.kind === 'point' ? place.shape.pos : centre(place.shape.ring);
    const owned = mine(at);
    if (owned) {
      places.owned++;
      places.residents += place.population;
      places.jobs += place.jobs;
      places.byKind[place.kind] = (places.byKind[place.kind] ?? 0) + 1;
    } else {
      places.margin++;
      places.marginResidents += place.population;
      places.marginJobs += place.jobs;
    }
    if (Math.abs(edgeDistance(sq, at)) <= SEAM_M && place.provenance.osmIds?.length)
      nearPlaces.push({
        key: `${place.kind}:${osmKey(place.provenance.osmIds)}`,
        owned,
        population: place.population,
        jobs: place.jobs,
        at,
      });
  }
  const parking = { owned: 0, margin: 0 };
  for (const facility of Object.values(city.parking ?? {})) {
    const points = facility.shape
      ? facility.shape.kind === 'polygon'
        ? facility.shape.ring
        : [facility.shape.pos]
      : null;
    const owned = points
      ? mine(centre(points))
      : facility.strip
        ? roadOwner.get(facility.strip.roadId) === self
        : false;
    parking[owned ? 'owned' : 'margin']++;
  }
  const features = { owned: 0, margin: 0, buildings: 0 };
  for (const f of city.context?.features ?? []) {
    const points = f.kind === 'area' ? f.rings[0]! : f.kind === 'line' ? f.line : [f.pos];
    const owned = mine(boxCentre(points));
    features[owned ? 'owned' : 'margin']++;
    if (owned && f.kind === 'area' && f.class === 'building') features.buildings++;
  }
  return {
    counts: { roads, places, parking, features, edgeNodes: edgeNodes.length },
    edgeNodes,
    nearRoads,
    nearPlaces,
  };
}

/** The land a sample point lies on, by the context's areas (water first, then forest, built land,
 * farmland, other green). */
const LAND = [
  'other',
  'green',
  'farmland',
  'residential',
  'industrial',
  'forest',
  'water',
] as const;
function landOf(f: ContextFeature) {
  if (f.kind !== 'area') return -1;
  const sub = f.sub ?? '';
  if (f.class === 'water') return LAND.indexOf('water');
  if (/^(forest|wood)/.test(sub)) return LAND.indexOf('forest');
  if (
    f.class === 'landuse' &&
    /^(industrial|commercial|retail|railway|construction|quarry|landfill|brownfield|farmyard|greenhouse)/.test(
      sub,
    )
  )
    return LAND.indexOf('industrial');
  if (f.class === 'landuse' && sub === 'residential') return LAND.indexOf('residential');
  if (
    /^(farmland|meadow|orchard|vineyard|grassland|heath|scrub|animal_keeping|plant_nursery)/.test(
      sub,
    )
  )
    return LAND.indexOf('farmland');
  if (f.class === 'green') return LAND.indexOf('green');
  return -1;
}

/**
 * Each 2 km archive cell's land type: the share of its ground under buildings (each building's
 * area in the cell of its centre) and the land under a 50 m lattice of points. A cell is a city
 * centre at 20% buildings, urban at 8%, a suburb or village at 2%, else forest, farmland, water or
 * open by the most of its points.
 */
function landTypes(city: City, cells: { file: string; bounds: number[] }[], tileM: number) {
  if (!cells.length)
    return new Map<string, { type: string; buildings: number; land: Record<string, number> }>();
  const x0 = Math.min(...cells.map((c) => c.bounds[0]!));
  const y0 = Math.min(...cells.map((c) => c.bounds[1]!));
  const STEP = 50;
  const cols = Math.round((Math.max(...cells.map((c) => c.bounds[2]!)) - x0) / STEP);
  const rows = Math.round((Math.max(...cells.map((c) => c.bounds[3]!)) - y0) / STEP);
  const land = new Int8Array(cols * rows).fill(0);
  const per = tileM / STEP;
  const cellCols = Math.round(cols / per);
  const built = new Float64Array(cellCols * Math.round(rows / per));
  for (const f of city.context?.features ?? []) {
    if (f.kind !== 'area') continue;
    if (f.class === 'building') {
      const c = centre(f.rings[0]!);
      const i = Math.floor((c.x - x0) / tileM),
        j = Math.floor((c.y - y0) / tileM);
      if (i >= 0 && j >= 0 && i < cellCols)
        built[j * cellCols + i] = (built[j * cellCols + i] ?? 0) + ringArea(f.rings[0]!);
      continue;
    }
    const kind = landOf(f);
    if (kind < 0) continue;
    const b = boxOf(f.rings[0]!);
    const i0 = Math.max(0, Math.ceil((b.minX - x0) / STEP - 0.5)),
      i1 = Math.min(cols - 1, Math.floor((b.maxX - x0) / STEP - 0.5));
    const j0 = Math.max(0, Math.ceil((b.minY - y0) / STEP - 0.5)),
      j1 = Math.min(rows - 1, Math.floor((b.maxY - y0) / STEP - 0.5));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        if (land[j * cols + i]! >= kind) continue;
        const p = { x: x0 + (i + 0.5) * STEP, y: y0 + (j + 0.5) * STEP };
        if (pointInPolygon(p, f.rings[0]!) && !f.rings.slice(1).some((h) => pointInPolygon(p, h)))
          land[j * cols + i] = kind;
      }
  }
  const out = new Map<string, { type: string; buildings: number; land: Record<string, number> }>();
  for (const cell of cells) {
    const ci = Math.round((cell.bounds[0]! - x0) / tileM),
      cj = Math.round((cell.bounds[1]! - y0) / tileM);
    const counts = new Array<number>(LAND.length).fill(0);
    for (let j = cj * per; j < (cj + 1) * per; j++)
      for (let i = ci * per; i < (ci + 1) * per; i++) counts[land[j * cols + i]!]!++;
    const share = (built[cj * cellCols + ci] ?? 0) / (tileM * tileM);
    const n = per * per;
    const byLand = Object.fromEntries(
      LAND.map((k, i) => [k, Math.round((counts[i]! / n) * 1000) / 1000]),
    );
    const most = (['forest', 'farmland', 'water'] as const).reduce((a, b) =>
      byLand[b]! > byLand[a]! ? b : a,
    );
    const type =
      share >= 0.2
        ? 'city centre'
        : share >= 0.08
          ? 'urban'
          : share >= 0.02
            ? 'suburb or village'
            : byLand[most]! >= 0.4
              ? most
              : 'open';
    out.set(cell.file, { type, buildings: Math.round(share * 1000) / 1000, land: byLand });
  }
  return out;
}

/** Imports one unit, here: the extract cut for it read, imported, its project and shard.json
 * written, with times, memory and counts. */
async function importUnit(out: string, unit: TileKey, marginM: number) {
  const name = unitName(unit);
  const p = paths(out, name);
  const frame = a2Frame();
  const box = tileBox(unit);
  const outer = grow(box, marginM);
  const lap = (() => {
    let last = performance.now();
    return () => {
      const now = performance.now();
      const s = (now - last) / 1000;
      last = now;
      return Math.round(s * 10) / 10;
    };
  })();
  const times: Record<string, number> = {};
  const heap: Record<string, number> = {};
  const note = (stage: string) => {
    times[stage] = lap();
    heap[stage] = Math.round((process.memoryUsage().heapUsed / GB) * 100) / 100;
    console.info(`${name} ${stage}: ${times[stage]} s, heap ${heap[stage]} GB`);
  };
  // The extract's text goes out of scope with the import, before the project is made.
  const { result, xmlChars } = (() => {
    const xml = readFileSync(p.osm, 'utf8');
    note('read');
    const options = {
      importerVersion: '1',
      polygon: ringOf(outer),
      origin: A2_ORIGIN,
      bulk: true,
      keepPieces: true,
      terrain: false,
      busStops: true,
      demandArea: squareRing(frame, unit),
    };
    return { result: importOsm(xml, options), xmlChars: xml.length };
  })();
  note('import');
  if (!result.ok)
    throw new Error(
      `${name}: ${JSON.stringify(result.diagnostics.filter((d) => d.severity === 'error'))}`,
    );
  const { city } = result;
  city.name = `Frankfurt Rhine-Main ${name}`;
  city.geo!.surroundings = 'plain';
  city.geo!.source.snapshotDate = SNAPSHOT.slice(0, 10);
  const sq = square(city.geo!, unit);
  // The ground (2026-12-21): Hesse's and Rhineland-Palatinate's DGM1 read from the downloads, each
  // cell from the state it lies in, GLO-30 in the gaps (src/importers/terrain-local.ts), on the
  // frame's 10 m lattice over the import's box, so neighbours' grids share their cells.
  if (args.includes('--terrain')) {
    const local = localTerrainFiles();
    city.terrain = await fetchTerrainFrom('dgm1-local', city.geo!, { files: local.files });
    note('terrain');
  }
  // The query's extract has no route relations: no mapped bus routes, as for the app's imports.
  const project = showcase(city, name, '', undefined, LUEBECK_REGION_PERSONS_PER_RESIDENT);
  note('showcase');
  const sharded = await shardProject(project, { projectId: name, savedAt: SNAPSHOT });
  note('shard');
  rmSync(p.project, { recursive: true, force: true });
  const cells = (
    JSON.parse(sharded.core) as {
      manifest: { shards: { tileM: number; tiles: { file: string; bounds: number[] }[] } };
    }
  ).manifest.shards;
  const types = landTypes(city, cells.tiles, cells.tileM);
  // The core's bytes by cell, for the archive's MB per km² by land type: each road, node, place
  // and car park's JSON in the cell of its centre (a road its middle), and the population's by
  // the residents of the cell's places.
  const x0 = Math.min(...cells.tiles.map((t) => t.bounds[0]!));
  const y0 = Math.min(...cells.tiles.map((t) => t.bounds[1]!));
  const cellFile = (q: Vec2) =>
    `tiles/${Math.floor((q.x - x0) / cells.tileM)}-${Math.floor((q.y - y0) / cells.tileM)}.json`;
  const coreBytes = new Map<string, number>();
  const residents = new Map<string, number>();
  const add = (map: Map<string, number>, q: Vec2, n: number) =>
    map.set(cellFile(q), (map.get(cellFile(q)) ?? 0) + n);
  for (const road of Object.values(city.roads))
    add(coreBytes, midpoint(road.centerline), JSON.stringify(road).length);
  for (const node of Object.values(city.nodes))
    add(coreBytes, node.pos, JSON.stringify(node).length);
  for (const place of Object.values(city.places)) {
    const at = place.shape.kind === 'point' ? place.shape.pos : centre(place.shape.ring);
    add(coreBytes, at, JSON.stringify(place).length);
    add(residents, at, place.population);
  }
  for (const facility of Object.values(city.parking ?? {})) {
    const points = facility.shape
      ? facility.shape.kind === 'polygon'
        ? facility.shape.ring
        : [facility.shape.pos]
      : facility.strip && city.roads[facility.strip.roadId]
        ? [midpoint(city.roads[facility.strip.roadId]!.centerline)]
        : null;
    if (points) add(coreBytes, centre(points), JSON.stringify(facility).length);
  }
  const sum = (map: Map<string, number>) => [...map.values()].reduce((a, b) => a + b, 0) || 1;
  const [coreTotal, residentTotal] = [sum(coreBytes), sum(residents)];
  note('land types');
  let gzBytes = 0,
    rawBytes = 0;
  const tiles: Record<string, unknown>[] = [];
  const bounds = new Map(cells.tiles.map((t) => [t.file, t.bounds]));
  for (const [file, text] of Object.entries({
    'core.cityflows.json': sharded.core,
    ...sharded.tiles,
  })) {
    const path = `${p.project}/${file}.gz`;
    mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
    const gz = gzipSync(text, { level: 9 });
    writeFileSync(path, gz);
    gzBytes += gz.length;
    rawBytes += text.length;
    const b = bounds.get(file);
    if (b) {
      const c = { x: (b[0]! + b[2]!) / 2, y: (b[1]! + b[3]!) / 2 };
      tiles.push({
        file,
        gz: gz.length,
        bounds: b,
        owned: inside(sq, c),
        coreShare: (coreBytes.get(file) ?? 0) / coreTotal,
        residentShare: (residents.get(file) ?? 0) / residentTotal,
        ...types.get(file),
      });
    }
  }
  const parts = {
    populationGz: gzipSync(JSON.stringify(project.population)).length,
    coreGz: statSync(`${p.project}/core.cityflows.json.gz`).size,
  };
  note('write');
  const index = shardIndex(city, unit, sq);
  note('index');
  const total = Object.values(times).reduce((a, b) => a + b, 0);
  const km2 = (b: { minX: number; minY: number; maxX: number; maxY: number }) =>
    // Local square metres to true ones at the square's latitude (the frame is Mercator scaled).
    ((b.maxX - b.minX) *
      (b.maxY - b.minY) *
      (Math.cos(((box[1] + box[3]) / 2) * (Math.PI / 180)) / frame.scale) ** 2) /
    1e6;
  const summary = {
    unit: name,
    key: unit,
    frame: { origin: A2_ORIGIN, scale: frame.scale },
    box,
    square: sq,
    marginM,
    importBox: outer,
    areaKm2: Math.round(km2(sq) * 10) / 10,
    cellKm2: km2({ minX: 0, minY: 0, maxX: cells.tileM, maxY: cells.tileM }),
    snapshot: SNAPSHOT.slice(0, 10),
    terrain: city.terrain?.source ?? 'flat',
    extract: { bytes: statSync(p.osm).size, chars: xmlChars },
    times: { ...times, total: Math.round(total * 10) / 10 },
    heapGB: heap,
    peakRssGB: Math.round((process.resourceUsage().maxRSS / 1e6) * 100) / 100,
    city: {
      roads: Object.keys(city.roads).length,
      nodes: Object.keys(city.nodes).length,
      places: Object.keys(city.places).length,
      parking: Object.keys(city.parking ?? {}).length,
      features: city.context?.features.length ?? 0,
      persons: project.population?.length ?? 0,
      transitLines: Object.keys(city.transit?.lines ?? {}).length,
    },
    archive: { gzMB: gzBytes / 1e6, rawMB: rawBytes / 1e6, ...parts, files: tiles.length + 1 },
    owned: index.counts,
    tiles,
  };
  writeFileSync(
    `${p.project}/shard.json`,
    JSON.stringify({
      ...summary,
      edgeNodes: index.edgeNodes,
      nearRoads: index.nearRoads,
      nearPlaces: index.nearPlaces,
    }),
  );
  console.info(
    `${name}: ${summary.city.roads} roads, ${summary.city.places} places, ${index.counts.features.buildings} buildings owned; ` +
      `archive ${summary.archive.gzMB.toFixed(1)} MB gz; ${summary.times.total} s, peak RSS ${summary.peakRssGB} GB`,
  );
}

/** A unit's ground added to its written project: the core's city gains `terrain` (as `--terrain`
 * on the import puts it, after the import and before the showcase, which does not read it) and
 * its hash in the manifest; the tiles are unchanged. shard.json records the source and sizes. */
async function addTerrain(out: string, unit: TileKey) {
  const name = unitName(unit);
  const dir = paths(out, name).project;
  const t = performance.now();
  const corePath = `${dir}/core.cityflows.json.gz`;
  const document = JSON.parse(gunzipSync(readFileSync(corePath)).toString('utf8')) as {
    manifest: { files: Record<string, string> };
    city: City;
  };
  const local = localTerrainFiles();
  document.city.terrain = await fetchTerrainFrom('dgm1-local', document.city.geo!, {
    files: local.files,
  });
  document.manifest.files['city.json'] = await sha256(
    new TextEncoder().encode(JSON.stringify(document.city)),
  );
  const before = statSync(corePath).size;
  const gz = gzipSync(JSON.stringify(document), { level: 9 });
  writeFileSync(corePath, gz);
  const indexPath = `${dir}/shard.json`;
  const index = JSON.parse(readFileSync(indexPath, 'utf8')) as Record<string, unknown> & {
    archive: { gzMB: number; coreGz: number };
    times: Record<string, number>;
  };
  index.terrain = document.city.terrain.source;
  index.archive.gzMB += (gz.length - before) / 1e6;
  index.archive.coreGz = gz.length;
  index.times.terrain = Math.round((performance.now() - t) / 100) / 10;
  writeFileSync(indexPath, JSON.stringify(index));
  const { cols, rows, cellM } = document.city.terrain;
  console.info(
    `${name}: terrain ${cols} x ${rows} at ${cellM} m from ${document.city.terrain.source.slice(0, 80)}; core ${(before / 1e6).toFixed(1)} -> ${(gz.length / 1e6).toFixed(1)} MB gz in ${index.times.terrain} s`,
  );
}

/** The extract filtered to the query once, then every unit's cut, `--clips` at a time. */
async function clips(pbf: string, out: string, todo: TileKey[], marginM: number) {
  mkdirSync(`${out}/osm`, { recursive: true });
  const expressions = `${out}/osm/query-v17.txt`;
  const filtered = `${out}/osm/a2-query-v17.osm.pbf`;
  // The dropped ways are named in the expressions file too (osmium skips its comments), so a change to them filters again.
  const text = [...queryExpressions(), `# dropped ${DROPPED_WAYS.join(' ')}`].join('\n') + '\n';
  if (
    !existsSync(filtered) ||
    !existsSync(expressions) ||
    readFileSync(expressions, 'utf8') !== text
  ) {
    writeFileSync(expressions, text);
    await run(osmium(), [
      'tags-filter',
      pbf,
      '--expressions',
      expressions,
      '--overwrite',
      '--no-progress',
      '-o',
      `${filtered}.all.pbf`,
    ]);
    await run(osmium(), [
      'removeid',
      `${filtered}.all.pbf`,
      ...DROPPED_WAYS,
      '--overwrite',
      '--no-progress',
      '-o',
      filtered,
    ]);
    rmSync(`${filtered}.all.pbf`);
  }
  const queue = [...todo];
  const one = async () => {
    for (let unit = queue.shift(); unit; unit = queue.shift()) {
      const target = paths(out, unitName(unit)).osm;
      const box = grow(tileBox(unit), marginM);
      await run(osmium(), [
        'extract',
        '--bbox',
        box.join(','),
        '--strategy',
        'smart',
        filtered,
        '--overwrite',
        '--no-progress',
        '--output-format',
        'osm,add_metadata=false',
        '-o',
        target,
      ]);
    }
  };
  await Promise.all(Array.from({ length: Number(option('clips') ?? 8) }, one));
}

/** Imports the units in child processes, largest extract first, as memory allows. */
async function pool(out: string, todo: TileKey[], marginM: number) {
  // Peak resident memory per MB of extract, from the densest shard's measurement, with room.
  const gbPerMb = Number(option('gb-per-mb') ?? 0.12);
  const jobs = todo
    .map((unit) => {
      const name = unitName(unit);
      const bytes = statSync(paths(out, name).osm).size;
      return {
        name,
        bytes,
        args: [
          'import',
          ...['--unit', name, '--out', out, '--margin', String(marginM)],
          ...(args.includes('--terrain') ? ['--terrain'] : []),
        ],
        log: paths(out, name).log,
        estimateGb: Math.max(4, (bytes / 1e6) * gbPerMb),
        claim: `${paths(out, name).project}.claim`,
      };
    })
    .sort((a, b) => b.bytes - a.bytes);
  // A second pool over the same units can work from the other end (`--smallest-first`); each
  // claims a unit as it starts it and passes over those claimed (`--skip-claimed`).
  if (args.includes('--smallest-first')) jobs.reverse();
  await runPool(jobs);
}

type Job = {
  name: string;
  bytes: number;
  args: string[];
  log: string;
  estimateGb: number;
  claim?: string;
};

/** Runs this script's `args` per job in child processes, in the jobs' order, starting the next as
 * one ends while the machine keeps `--reserve-gb` free and the estimates stay under `--max-gb`. */
async function runPool(jobs: Job[]) {
  const heapMb = Number(option('heap') ?? 64000);
  const maxGb = Number(option('max-gb') ?? 100);
  const reserveGb = Number(option('reserve-gb') ?? 24);
  for (const job of jobs)
    mkdirSync(job.log.slice(0, job.log.lastIndexOf('/')), { recursive: true });
  const started = performance.now();
  const results: { name: string; ok: boolean; s: number }[] = [];
  let inUse = 0;
  await new Promise<void>((resolve, reject) => {
    let running = 0;
    let waiting = false;
    const next = () => {
      waiting = false;
      while (jobs.length) {
        const job = jobs[0]!;
        const freeGb = freemem() / GB;
        if ((running && inUse + job.estimateGb > maxGb) || freeGb - job.estimateGb < reserveGb) {
          // Other jobs on the machine may free memory: look again in a while.
          if (!waiting) {
            waiting = true;
            setTimeout(next, 15_000);
          }
          return;
        }
        jobs.shift();
        if (job.claim) {
          if (args.includes('--skip-claimed') && existsSync(job.claim)) {
            console.info(`skip ${job.name}, claimed`);
            continue;
          }
          mkdirSync(job.claim.slice(0, job.claim.lastIndexOf('/')), { recursive: true });
          writeFileSync(job.claim, String(process.pid));
        }
        running++;
        inUse += job.estimateGb;
        const t = performance.now();
        console.info(
          `start ${job.name} (${(job.bytes / 1e6).toFixed(0)} MB input, about ${job.estimateGb.toFixed(0)} GB); ${running} running, ${freeGb.toFixed(0)} GB free`,
        );
        const child = fork(script, job.args, {
          execArgv: [
            `--max-old-space-size=${heapMb}`,
            ...process.execArgv.filter((a) => !a.startsWith('--max-old-space-size')),
          ],
          env: { ...process.env, CITYFLOWS_IMPORT_TRACE: '1' },
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        });
        let log = '';
        child.stdout!.on('data', (d: Buffer) => (log += d));
        child.stderr!.on('data', (d: Buffer) => (log += d));
        child.on('exit', (code) => {
          running--;
          inUse -= job.estimateGb;
          writeFileSync(job.log, log);
          const s = (performance.now() - t) / 1000;
          results.push({ name: job.name, ok: code === 0, s });
          console.info(
            `${code === 0 ? 'done' : `FAILED (${code})`} ${job.name} in ${s.toFixed(0)} s`,
          );
          if (!jobs.length && !running) return resolve();
          next();
        });
        child.on('error', reject);
      }
      if (!running) resolve();
    };
    next();
  });
  console.info(
    `all ${results.length} units in ${((performance.now() - started) / 1000).toFixed(0)} s; failed: ${
      results
        .filter((r) => !r.ok)
        .map((r) => r.name)
        .join(', ') || 'none'
    }`,
  );
}

type Index = {
  unit: string;
  square: Square;
  edgeNodes: { osm: number[]; pos: Vec2; units: string[] }[];
  nearRoads: {
    key: string;
    owned: boolean;
    owner: string;
    lanes: number[];
    roadClass: string;
    line: Vec2[];
  }[];
  nearPlaces: { key: string; owned: boolean; population: number; jobs: number; at: Vec2 }[];
};

/** Whether unit `a` is `b` or one of its ancestors or descendants (a z10 unit names its split
 * neighbour's children by their parent). */
const faces = (a: string, b: string) => {
  const p = parseUnit(a),
    q = parseUnit(b);
  const z = Math.min(p.z, q.z);
  const s = (t: TileKey) => [t.x >> (t.z - z), t.y >> (t.z - z)].join();
  return s(p) === s(q);
};
/** Largest distance, m, from a point of `a` to the polyline `b`. */
function lineGap(a: readonly Vec2[], b: readonly Vec2[]) {
  let worst = 0;
  for (const p of a) {
    let best = Infinity;
    for (let i = 1; i < b.length; i++) {
      const s = b[i - 1]!,
        e = b[i]!;
      const dx = e.x - s.x,
        dy = e.y - s.y;
      const t = Math.max(
        0,
        Math.min(1, ((p.x - s.x) * dx + (p.y - s.y) * dy) / (dx * dx + dy * dy || 1)),
      );
      best = Math.min(best, Math.hypot(s.x + t * dx - p.x, s.y + t * dy - p.y));
    }
    worst = Math.max(worst, best);
  }
  return worst;
}

/** Each pair of neighbouring units compared, all in the one frame. A road one sees in its margin
 * as the other's must be there, owned, with the same lanes and line (identical, or how far apart:
 * `lost` counts those it lacks); a road one owns near the edge may be absent from the other's
 * margin (the polygon import prunes minor roads cut at the margin), which is no loss. Each
 * near-edge place is owned by exactly one and houses people only there; the edge nodes facing each
 * other agree by OSM ID. */
function seams(out: string) {
  const list = units()
    .map((u) => `${out}/projects/${unitName(u)}/shard.json`)
    .filter((f) => existsSync(f))
    .map((f) => JSON.parse(readFileSync(f, 'utf8')) as Index);
  const touches = (a: Square, b: Square) => {
    const x = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
    const y = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
    return (x > 0 && y === 0) || (y > 0 && x === 0);
  };
  const report: Record<string, unknown>[] = [];
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      const A = list[i]!,
        B = list[j]!;
      if (!touches(A.square, B.square)) continue;
      const r = {
        pair: `${A.unit} | ${B.unit}`,
        roads: 0,
        identical: 0,
        lost: 0,
        ownerDisagrees: 0,
        notInOtherMargin: 0,
        lanesDiffer: 0,
        over10cm: 0,
        over1m: 0,
        maxGapM: 0,
        places: 0,
        placesBothOwn: 0,
        placesNeitherOwns: 0,
        peopleInMargins: 0,
        edgeNodes: 0,
        edgeNodesMatched: 0,
        examples: [] as string[],
      };
      const example = (text: string) => r.examples.length < 10 && r.examples.push(text);
      for (const [X, Y] of [
        [A, B],
        [B, A],
      ] as const) {
        const other = new Map<string, Index['nearRoads']>();
        for (const road of Y.nearRoads) other.set(road.key, [...(other.get(road.key) ?? []), road]);
        for (const road of X.nearRoads) {
          // A key may name two roads (a loop way between the same two nodes): the nearer one.
          const twins = other.get(road.key) ?? [];
          const gapTo = (t: Index['nearRoads'][number]) =>
            Math.max(lineGap(road.line, t.line), lineGap(t.line, road.line));
          const twin =
            twins.length > 1 ? twins.toSorted((a, b) => gapTo(a) - gapTo(b))[0] : twins[0];
          if (road.owned) {
            const mid = road.line[Math.floor(road.line.length / 2)]!;
            if (!twin && edgeDistance(Y.square, mid) >= -SEAM_M) r.notInOtherMargin++;
            continue;
          }
          if (!faces(road.owner, Y.unit)) continue;
          // Only within the other's own near band (a z11 unit's margin reaches 1 km into a z10).
          const mid = road.line[Math.floor(road.line.length / 2)]!;
          if (Math.abs(edgeDistance(Y.square, mid)) > SEAM_M) continue;
          if (!twin) {
            r.lost++;
            example(`${X.unit} sees ${road.key} as ${Y.unit}'s, which lacks it`);
            continue;
          }
          r.roads++;
          if (!twin.owned) {
            r.ownerDisagrees++;
            example(`${road.key}: owned by neither`);
          }
          if (JSON.stringify(twin.lanes) !== JSON.stringify(road.lanes)) r.lanesDiffer++;
          if (JSON.stringify(twin.line) === JSON.stringify(road.line)) {
            r.identical++;
            continue;
          }
          const gap = Math.max(lineGap(road.line, twin.line), lineGap(twin.line, road.line));
          if (gap > 0.1) r.over10cm++;
          if (gap > 1) {
            r.over1m++;
            example(`${road.key} ${gap.toFixed(1)} m apart`);
          }
          r.maxGapM = Math.max(r.maxGapM, Math.round(gap * 1000) / 1000);
        }
        const nodes = new Set(
          Y.edgeNodes
            .filter((n) => n.units.some((u) => faces(u, X.unit)))
            .map((n) => n.osm.join('+')),
        );
        for (const n of X.edgeNodes) {
          if (!n.units.some((u) => faces(u, Y.unit))) continue;
          r.edgeNodes++;
          if (nodes.has(n.osm.join('+'))) r.edgeNodesMatched++;
          else example(`edge node ${n.osm.join('+')} of ${X.unit} not in ${Y.unit}`);
        }
      }
      const placesB = new Map(B.nearPlaces.map((p) => [p.key, p]));
      for (const p of A.nearPlaces) {
        const q = placesB.get(p.key);
        if (!q) continue;
        r.places++;
        if (p.owned && q.owned) r.placesBothOwn++;
        if (!p.owned && !q.owned) r.placesNeitherOwns++;
        if (!p.owned) r.peopleInMargins += p.population + p.jobs;
        if (!q.owned) r.peopleInMargins += q.population + q.jobs;
      }
      report.push(r);
      console.info(JSON.stringify(r));
    }
  writeFileSync(`${out}/seams.json`, JSON.stringify(report, null, 1));
}
type Summary = {
  unit: string;
  areaKm2: number;
  cellKm2: number;
  extract: { bytes: number };
  times: Record<string, number>;
  peakRssGB: number;
  city: Record<string, number>;
  archive: { gzMB: number; coreGz: number; populationGz: number };
  owned: {
    roads: { owned: number; ownedKm: number };
    places: { owned: number; residents: number; jobs: number };
    features: { buildings: number };
    parking: { owned: number };
  };
  tiles: {
    gz: number;
    owned: boolean;
    coreShare: number;
    residentShare: number;
    type: string;
    buildings: number;
  }[];
};

/** The units' measurements in one table, and the archive's MB per km² by land type over the cells
 * each unit owns (a cell's tile, its share of the core, the population by its residents). */
function report(out: string) {
  const list = units()
    .map((u) => `${out}/projects/${unitName(u)}/shard.json`)
    .filter((f) => existsSync(f))
    .map((f) => JSON.parse(readFileSync(f, 'utf8')) as Summary);
  const rows = list.map((s) => ({
    unit: s.unit,
    km2: s.areaKm2,
    extractMB: Math.round(s.extract.bytes / 1e6),
    importS: s.times.import,
    allS: s.times.total,
    peakGB: s.peakRssGB,
    roads: s.owned.roads.owned,
    roadKm: s.owned.roads.ownedKm,
    buildings: s.owned.features.buildings,
    places: s.owned.places.owned,
    residents: s.owned.places.residents,
    jobs: s.owned.places.jobs,
    parking: s.owned.parking.owned,
    archiveMB: Math.round(s.archive.gzMB * 10) / 10,
    populationMB: Math.round(s.archive.populationGz / 1e5) / 10,
  }));
  console.table(rows);
  const byType: Record<string, { cells: number; km2: number; mb: number; mbNoPopulation: number }> =
    {};
  for (const s of list) {
    const popMB = s.archive.populationGz / 1e6;
    const coreMB = s.archive.coreGz / 1e6 - popMB;
    for (const t of s.tiles) {
      if (!t.owned) continue;
      const k = (byType[t.type] ??= { cells: 0, km2: 0, mb: 0, mbNoPopulation: 0 });
      const without = t.gz / 1e6 + coreMB * t.coreShare;
      k.cells++;
      k.km2 += s.cellKm2;
      k.mbNoPopulation += without;
      k.mb += without + popMB * t.residentShare;
    }
  }
  const types = Object.entries(byType).map(([type, k]) => ({
    type,
    cells: k.cells,
    km2: Math.round(k.km2),
    mbPerKm2: Math.round((k.mb / k.km2) * 1000) / 1000,
    mbPerKm2NoPopulation: Math.round((k.mbNoPopulation / k.km2) * 1000) / 1000,
  }));
  console.table(types);
  const total = (key: keyof (typeof rows)[number]) =>
    rows.reduce((a, r) => a + (r[key] as number), 0);
  const totals = {
    units: rows.length,
    km2: Math.round(total('km2')),
    archiveMB: Math.round(total('archiveMB')),
    cpuS: Math.round(total('allS')),
    maxPeakGB: Math.max(...rows.map((r) => r.peakGB)),
    roads: total('roads'),
    buildings: total('buildings'),
    places: total('places'),
    residents: total('residents'),
    jobs: total('jobs'),
  };
  console.info(JSON.stringify(totals));
  writeFileSync(`${out}/report.json`, JSON.stringify({ totals, rows, types }, null, 1));
}

// The joined place (2026-12-21, for the A2 morning's traffic build): one network over every unit,
// in the shared frame, from the units' own entities. Each unit's ids become unit index x 10^7 plus
// its own (one id counter per city, under 10^7 in a unit); a unit keeps what it owns (by the rule
// above; what lies outside every unit to the nearest unit); a reference to an entity it does not
// own goes to the owner's copy, found by OSM key and position in the owner's index of what it owns
// near its edges; a node the owner lacks (its import pruned the piece) is kept from the referring
// unit, so no road dangles; other references the owner lacks are dropped. The walk graph, rail,
// transit and airside stay in the units' projects (the traffic build drives cars on roads).

const UNIT_IDS = 10_000_000;
const ID_TOKEN =
  /(?<=["/>+])(n|r|p|c|pk|jg|wn|wl|rn|rt|rp|ts|an|ae|rw|hp|st|gt|tm|hl|sp|ln|pt|vt|dp):(\d+)(?!\d)/g;
const JOINED = ['nodes', 'roads', 'places', 'parking', 'junctionGroups'] as const;
type Joined = (typeof JOINED)[number];
/** How far into its square a unit indexes what it owns: past the margin, with room. */
const INDEX_M = 1600;
const TOLERANCE_M = { nodes: 1, roads: 1, places: 5, parking: 5, junctionGroups: 5 };

const joinPaths = (out: string, unit: string) => ({
  index: `${out}/join/${unit}/index.json`,
  part: (key: string) => `${out}/join/${unit}/${key}.json`,
  log: `${out}/logs/join-${unit}.log`,
});

/** The unit owning a point: the one whose square holds it, else the nearest (by index on ties). */
function ownerOf(list: TileKey[]) {
  const geo = a2Frame();
  const grid = globalGrid(geo);
  const byKey = new Map(list.map((u, i) => [`${u.z}/${u.x}/${u.y}`, i]));
  const squares = list.map((u) => square(geo, u));
  return (p: Vec2): number => {
    for (const z of [10, 11]) {
      const t = tileAt(grid, z, p.x, p.y);
      const i = byKey.get(`${z}/${t.x}/${t.y}`);
      if (i !== undefined) return i;
    }
    let best = 0,
      bestD = Infinity;
    squares.forEach((s, i) => {
      const d = Math.hypot(
        Math.max(s.minX - p.x, 0, p.x - s.maxX),
        Math.max(s.minY - p.y, 0, p.y - s.maxY),
      );
      if (d < bestD) [best, bestD] = [i, d];
    });
    return best;
  };
}

/** A unit's project opened as the builders open it (with or without its context features). */
async function openUnit(out: string, unit: string, features: boolean) {
  const dir = paths(out, unit).project;
  const read = (file: string) => gunzipSync(readFileSync(`${dir}/${file}.gz`)).toString('utf8');
  const opened = await openProject(read('core.cityflows.json'), {
    tile: async (f) => read(f),
    ...(features ? {} : { later: () => {} }),
  });
  if (!opened.ok) throw new Error(`${unit} ${opened.file}: ${opened.error}`);
  if (opened.project.city.nextId >= UNIT_IDS) throw new Error(`${unit}: ids past ${UNIT_IDS}`);
  return opened.project.city;
}

/** Each joined entity's anchor (where its owner is decided) and key (how another unit finds it). */
function anchors(city: City) {
  const nodeKey = (id: string) => osmKey(city.nodes[id]?.provenance.osmIds);
  const at = (key: Joined, entity: Record<string, unknown>): Vec2 | null => {
    if (key === 'nodes') return (entity as unknown as City['nodes'][string]).pos;
    if (key === 'roads') return midpoint((entity as unknown as City['roads'][string]).centerline);
    if (key === 'places') {
      const { shape } = entity as City['places'][string];
      return shape.kind === 'point' ? shape.pos : centre(shape.ring);
    }
    if (key === 'parking') {
      const f = entity as NonNullable<City['parking']>[string];
      if (f.shape) return f.shape.kind === 'polygon' ? centre(f.shape.ring) : f.shape.pos;
      const road = city.roads[f.strip?.roadId ?? f.connectors[0]?.roadId ?? ''];
      return road ? midpoint(road.centerline) : null;
    }
    const nodes = (entity as unknown as NonNullable<City['junctionGroups']>[string]).nodes
      .map((id) => city.nodes[id]?.pos)
      .filter((p): p is Vec2 => !!p);
    return nodes.length ? centre(nodes) : null;
  };
  const keyOf = (key: Joined, entity: Record<string, unknown>): string => {
    const ids = (entity as { provenance?: { osmIds?: number[] } }).provenance?.osmIds;
    if (key === 'roads') {
      const road = entity as City['roads'][string];
      return `${osmKey(ids)}:${nodeKey(road.from)}>${nodeKey(road.to)}`;
    }
    if (key === 'places')
      return `${(entity as unknown as City['places'][string]).kind}:${osmKey(ids)}`;
    if (key === 'parking') {
      const f = entity as NonNullable<City['parking']>[string];
      return `${f.kind}:${osmKey(ids)}:${f.name ?? ''}`;
    }
    return osmKey(ids);
  };
  return { at, keyOf };
}

type IndexEntry = { k: string; x: number; y: number; id: number };

/** Pass 1, a unit: what it owns within `INDEX_M` of its square's edges or outside it, by key. */
async function joinIndex(out: string, unit: TileKey, list: TileKey[]) {
  const name = unitName(unit);
  const city = await openUnit(out, name, false);
  const owner = ownerOf(list);
  const self = list.findIndex((u) => unitName(u) === name);
  const sq = square(city.geo!, unit);
  const { at, keyOf } = anchors(city);
  const index: Record<string, IndexEntry[]> = {};
  for (const key of JOINED) {
    const entries: IndexEntry[] = (index[key] = []);
    for (const entity of Object.values(city[key] ?? {}) as Record<string, unknown>[]) {
      const p = at(key, entity);
      if (!p || owner(p) !== self || edgeDistance(sq, p) > INDEX_M) continue;
      entries.push({ k: keyOf(key, entity), x: p.x, y: p.y, id: idNumber(entity.id as string) });
    }
  }
  mkdirSync(joinPaths(out, name).index.replace(/\/[^/]+$/, ''), { recursive: true });
  writeFileSync(joinPaths(out, name).index, JSON.stringify(index));
  console.info(
    `${name}: index ${JOINED.map((k) => `${index[k]!.length} ${k}`).join(', ')}; peak RSS ${(process.resourceUsage().maxRSS / 1e6).toFixed(1)} GB`,
  );
}

const idNumber = (id: string) => Number(id.slice(id.indexOf(':') + 1));

/** Pass 2, a unit: what it owns, with every id made global and every reference to another unit's
 * entity pointed at that unit's copy; written as records per collection, and its features. */
async function joinPart(out: string, unit: TileKey, list: TileKey[]) {
  const name = unitName(unit);
  const city = await openUnit(out, name, true);
  const owner = ownerOf(list);
  const self = list.findIndex((u) => unitName(u) === name);
  const { at, keyOf } = anchors(city);
  const indices = list.map((u) => {
    const file = joinPaths(out, unitName(u)).index;
    const index = JSON.parse(readFileSync(file, 'utf8')) as Record<Joined, IndexEntry[]>;
    return Object.fromEntries(
      JOINED.map((key) => {
        const byKey = new Map<string, IndexEntry[]>();
        for (const e of index[key]) byKey.set(e.k, [...(byKey.get(e.k) ?? []), e]);
        return [key, byKey];
      }),
    ) as Record<Joined, Map<string, IndexEntry[]>>;
  });
  // Every id of the unit's joined entities and their connectors: its collection and entity.
  const info = new Map<number, { key: Joined; entity: Record<string, unknown>; parent?: number }>();
  for (const key of JOINED)
    for (const entity of Object.values(city[key] ?? {}) as Record<string, unknown>[]) {
      const n = idNumber(entity.id as string);
      info.set(n, { key, entity });
      for (const c of (entity.connectors as { id: string }[] | undefined) ?? [])
        info.set(idNumber(c.id), { key, entity, parent: n });
    }
  const taken = new Set<number>();
  const queue: number[] = [];
  for (const [n, i] of info) {
    if (i.parent !== undefined) continue;
    const p = at(i.key, i.entity);
    if (p && owner(p) === self) {
      taken.add(n);
      queue.push(n);
    }
  }
  const stats = { adopted: 0, unmapped: {} as Record<string, number>, foreign: 0 };
  const resolved = new Map<number, number>();
  const resolve = (prefix: string, n: number): number => {
    const known = resolved.get(n);
    if (known !== undefined) return known;
    let global = 0;
    const i = info.get(n);
    const parent = i?.parent ?? n;
    if (taken.has(parent)) global = self * UNIT_IDS + n;
    else if (i && i.parent === undefined) {
      const p = at(i.key, i.entity);
      const o = p ? owner(p) : self;
      const k = keyOf(i.key, i.entity);
      const twins = (p && indices[o]![i.key].get(k)) || [];
      let best: IndexEntry | undefined;
      let bestD = TOLERANCE_M[i.key];
      for (const t of twins) {
        const d = Math.hypot(t.x - p!.x, t.y - p!.y);
        if (d <= bestD) [best, bestD] = [t, d];
      }
      if (best && o !== self) {
        global = o * UNIT_IDS + best.id;
        stats.foreign++;
      } else if (i.key === 'nodes') {
        // The owner's import lacks it: kept from here, so the roads that end on it do not dangle.
        taken.add(n);
        queue.push(n);
        stats.adopted++;
        global = self * UNIT_IDS + n;
      }
    }
    if (!global) stats.unmapped[prefix] = (stats.unmapped[prefix] ?? 0) + 1;
    resolved.set(n, global);
    return global;
  };
  const parts: Record<Joined, Record<string, unknown>> = {
    nodes: {},
    roads: {},
    places: {},
    parking: {},
    junctionGroups: {},
  };
  for (let n = queue.shift(); n !== undefined; n = queue.shift()) {
    const { key, entity } = info.get(n)!;
    const text = JSON.stringify(entity).replace(
      ID_TOKEN,
      (_, prefix: string, digits: string) => `${prefix}:${resolve(prefix, Number(digits))}`,
    );
    const moved = JSON.parse(text) as { id: string };
    parts[key][moved.id] = moved;
  }
  const features = (city.context?.features ?? []).filter(
    (f) =>
      owner(boxCentre(f.kind === 'area' ? f.rings[0]! : f.kind === 'line' ? f.line : [f.pos])) ===
      self,
  );
  const paths2 = joinPaths(out, name);
  for (const key of JOINED) writeFileSync(paths2.part(key), JSON.stringify(parts[key]));
  writeFileSync(paths2.part('features'), JSON.stringify(features));
  writeFileSync(
    paths2.part('stats'),
    JSON.stringify({
      ...stats,
      taken: Object.fromEntries(JOINED.map((k) => [k, Object.keys(parts[k]).length])),
    }),
  );
  console.info(
    `${name}: ${JOINED.map((k) => `${Object.keys(parts[k]).length} ${k}`).join(', ')}, ${features.length} features; ${stats.foreign} references to other units, ${stats.adopted} nodes kept for a missing twin, unmapped ${JSON.stringify(stats.unmapped)}; peak RSS ${(process.resourceUsage().maxRSS / 1e6).toFixed(1)} GB`,
  );
}

/** Drops the references a joined city's entities make to what is not in it. */
function dropDangling(city: City) {
  const counts: Record<string, number> = {};
  const count = (what: string, n = 1) => (counts[what] = (counts[what] ?? 0) + n);
  const road = (id: string) => !!city.roads[id];
  for (const [id, r] of Object.entries(city.roads)) {
    const from = city.nodes[r.from],
      to = city.nodes[r.to];
    if (!from || !to || from === to) {
      delete city.roads[id];
      count('roads without two ends');
      continue;
    }
    // A road on a neighbour's node meets it where the neighbour's import put the node, which can
    // differ by a fraction of a millimetre from this unit's copy: the end moves onto the node.
    for (const [end, node] of [
      [0, from],
      [r.centerline.length - 1, to],
    ] as const) {
      const p = r.centerline[end]!;
      if (p.x === node.pos.x && p.y === node.pos.y) continue;
      if (Math.hypot(p.x - node.pos.x, p.y - node.pos.y) > 0.05) count('ends over 5 cm off');
      r.centerline[end] = { ...node.pos };
      count('ends moved onto a neighbour node');
    }
  }
  const keepGroups = <T extends { from: string; to: string }>(groups: T[]) => {
    const kept = groups.filter((g) => road(g.from) && road(g.to));
    count('signal turns', groups.length - kept.length);
    return kept;
  };
  for (const node of Object.values(city.nodes)) {
    const rules = node.turnRules.filter((t) => road(t.from) && road(t.to));
    count('turn rules', node.turnRules.length - rules.length);
    node.turnRules = rules;
    node.minorRoads = node.minorRoads.filter(road);
    for (const phase of node.signal?.phases ?? []) {
      phase.groups = keepGroups(phase.groups);
      if (phase.walk) phase.walk = phase.walk.filter((w) => road(w.roadId));
    }
  }
  for (const [id, group] of Object.entries(city.junctionGroups ?? {})) {
    group.nodes = group.nodes.filter((n) => city.nodes[n]);
    group.innerRoads = group.innerRoads.filter(road);
    for (const phase of group.signal?.phases ?? []) {
      phase.groups = keepGroups(phase.groups);
      if (phase.walk) phase.walk = phase.walk.filter((w) => road(w.roadId));
    }
    if (!group.nodes.length) {
      delete city.junctionGroups![id];
      count('junction groups');
    }
  }
  for (const place of Object.values(city.places)) {
    const kept = place.connectors.filter((c) => road(c.roadId));
    count('place connectors', place.connectors.length - kept.length);
    place.connectors = kept;
    delete place.station;
  }
  for (const [id, f] of Object.entries(city.parking ?? {})) {
    const connectors = f.connectors.filter((c) => road(c.roadId));
    const ids = new Set(connectors.map((c) => c.id));
    if (
      (f.strip && !road(f.strip.roadId)) ||
      f.aisles?.some((a) => !road(a)) ||
      f.entries?.some((n) => !city.nodes[n]) ||
      f.mappedPortals?.some(
        (m) => !city.nodes[m.nodeId] || !road(m.aisleRoadId) || !ids.has(m.connectorId),
      )
    ) {
      delete city.parking![id];
      count('car parks');
      continue;
    }
    count('car park connectors', f.connectors.length - connectors.length);
    f.connectors = connectors;
    if (f.placeId && !city.places[f.placeId]) f.placeId = null;
  }
  return counts;
}

/** The joined place: the two passes on the pool, then the city put together here, checked (the
 * seams' edge nodes joined, the schema, a compile) and written as a project with its records in
 * parts, to `<out>/projects/a2-joined`. */
async function join(out: string) {
  const list = units();
  const names = list.map(unitName);
  const passThrough = ['units', 'z11'].flatMap((o) => (option(o) ? [`--${o}`, option(o)!] : []));
  const coreBytes = (n: string) => statSync(`${paths(out, n).project}/core.cityflows.json.gz`).size;
  const jobs = (command: string) =>
    names
      .map((n) => ({
        name: n,
        bytes: coreBytes(n),
        args: [command, '--unit', n, '--out', out, ...passThrough],
        log: `${out}/logs/${command}-${n}.log`,
        estimateGb: Math.max(4, (coreBytes(n) / 1e6) * 0.3),
      }))
      .sort((a, b) => b.bytes - a.bytes);
  const t0 = performance.now();
  const seconds = (from: number) => Math.round((performance.now() - from) / 1000);
  if (!args.includes('--assemble-only')) {
    await runPool(jobs('join-index'));
    await runPool(jobs('join-part'));
  }
  const t1 = performance.now();
  const first = JSON.parse(
    gunzipSync(readFileSync(`${paths(out, names[0]!).project}/core.cityflows.json.gz`)).toString(),
  ) as { city: City };
  const boxes = list.map((u) => grow(tileBox(u), Number(option('margin') ?? 1000)));
  const city: City = {
    ...first.city,
    name: 'Frankfurt Rhine-Main (A2)',
    geo: {
      ...first.city.geo!,
      bbox: [
        Math.min(...boxes.map((b) => b[0])),
        Math.min(...boxes.map((b) => b[1])),
        Math.max(...boxes.map((b) => b[2])),
        Math.max(...boxes.map((b) => b[3])),
      ],
    },
    nodes: {},
    roads: {},
    places: {},
    parking: {},
    junctionGroups: {},
    context: { features: [] },
    nextId: list.length * UNIT_IDS,
  };
  delete city.geo!.boundary;
  delete city.rail;
  delete city.transit;
  delete city.airport;
  delete city.walk;
  const stats: Record<string, unknown> = {};
  for (const n of names) {
    const p = joinPaths(out, n);
    for (const key of JOINED)
      Object.assign(city[key]!, JSON.parse(readFileSync(p.part(key), 'utf8')) as object);
    for (const f of JSON.parse(readFileSync(p.part('features'), 'utf8')) as ContextFeature[])
      city.context!.features.push(f);
    stats[n] = JSON.parse(readFileSync(p.part('stats'), 'utf8'));
  }
  const dropped = dropDangling(city);
  console.info(
    `joined in ${seconds(t1)} s: ${JOINED.map((k) => `${Object.keys(city[k] ?? {}).length} ${k}`).join(', ')}, ${city.context!.features.length} features; dropped ${JSON.stringify(dropped)}`,
  );

  // The seams: each unit's edge nodes, found in the joined city, must have roads of both units.
  const unitOf = (id: string) => Math.floor(idNumber(id) / UNIT_IDS);
  const incident = new Map<string, Set<number>>();
  for (const road of Object.values(city.roads))
    for (const n of [road.from, road.to])
      incident.set(n, (incident.get(n) ?? new Set()).add(unitOf(road.id)));
  const near = new Map<string, string[]>();
  const cellOf = (p: Vec2) => `${Math.floor(p.x)},${Math.floor(p.y)}`;
  for (const node of Object.values(city.nodes))
    near.set(cellOf(node.pos), [...(near.get(cellOf(node.pos)) ?? []), node.id]);
  const seam = { edgeNodes: 0, joined: 0, notFound: 0, oneSided: 0, examples: [] as string[] };
  for (const [i, n] of names.entries()) {
    const index = JSON.parse(readFileSync(`${paths(out, n).project}/shard.json`, 'utf8')) as Index;
    for (const e of index.edgeNodes) {
      const others = list
        .map((u, j) => [u, j] as const)
        .filter(([u, j]) => j !== i && e.units.some((name) => faces(name, unitName(u))))
        .map(([, j]) => j);
      // Facing the outside of the place, or itself outside every unit: no seam.
      if (!others.length || !list.some((u) => edgeDistance(square(city.geo!, u), e.pos) >= 0))
        continue;
      seam.edgeNodes++;
      const candidates: string[] = [];
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          candidates.push(...(near.get(cellOf({ x: e.pos.x + dx, y: e.pos.y + dy })) ?? []));
      const node = candidates.find(
        (id) =>
          osmKey(city.nodes[id]!.provenance.osmIds) === osmKey(e.osm) &&
          Math.hypot(city.nodes[id]!.pos.x - e.pos.x, city.nodes[id]!.pos.y - e.pos.y) < 1,
      );
      if (!node) {
        seam.notFound++;
        if (seam.examples.length < 10) seam.examples.push(`not found: ${n} ${osmKey(e.osm)}`);
        continue;
      }
      const sides = incident.get(node) ?? new Set();
      if (sides.has(i) && others.some((j) => sides.has(j))) seam.joined++;
      else {
        seam.oneSided++;
        if (seam.examples.length < 10) seam.examples.push(`one-sided: ${n} ${osmKey(e.osm)}`);
      }
    }
  }
  console.info(`seam edge nodes: ${JSON.stringify(seam)}`);

  // --drop-refs c:1,c:2: connectors a previous run's compile found invalid (connector_invalid,
  // parking_invalid), dropped up front so that run's compile need not be repeated.
  const known = new Set((option('drop-refs') ?? '').split(',').filter((r) => r.startsWith('c:')));
  if (known.size) {
    let n = 0;
    for (const holder of [...Object.values(city.places), ...Object.values(city.parking ?? {})]) {
      const before = holder.connectors.length;
      holder.connectors = holder.connectors.filter((c) => !known.has(c.id));
      n += before - holder.connectors.length;
    }
    console.info(`dropping ${n} of ${known.size} given connector refs`);
    dropped['given connectors'] = n;
  }
  // --no-features: the joined place without its context features (buildings, land use, ...),
  // which its user, the traffic (bench/region-traffic.ts), does not read; on A2 the shard base's
  // features alone pass V8's longest string. The geometry is built from the units, not from this.
  if (args.includes('--no-features') && city.context) {
    dropped['context features'] = city.context.features.length;
    city.context.features = [];
  }
  const valid = citySchema.safeParse(city);
  if (!valid.success)
    throw new Error(
      JSON.stringify(valid.error.issues.slice(0, 5).map((i) => [i.path.join('.'), i.message])),
    );
  // --skip-compile: the joined city is written without compiling it here (on A2 the compile is a
  // single thread's 1.5 to 3 hours); its user (bench/region-traffic.ts) compiles it anyway.
  if (args.includes('--skip-compile')) return writeJoined(null);
  const t2 = performance.now();
  let compiled = compileWithoutWalk(city);
  // A connector a unit placed on a neighbour's road beyond that road's compiled lane (its
  // setbacks there are the neighbour's) is dropped, and the city compiled again.
  const bad = new Set(
    compiled.diagnostics
      .filter((d) => d.severity === 'error' && d.code === 'connector_invalid')
      .flatMap((d) => d.refs),
  );
  if (!compiled.ok && bad.size) {
    console.info(
      `dropping ${bad.size} invalid connector refs: ${[...bad].slice(0, 10).join(', ')}`,
    );
    for (const holder of [...Object.values(city.places), ...Object.values(city.parking ?? {})])
      holder.connectors = holder.connectors.filter((c) => !bad.has(c.id));
    dropped['invalid connectors'] = bad.size;
    compiled = compileWithoutWalk(city);
  }
  for (const d of compiled.diagnostics)
    if (d.severity === 'error')
      console.info(`error ${d.code}: ${d.message} (${d.refs.join(', ')})`);
  const compileS = seconds(t2);
  const codes: Record<string, number> = {};
  for (const d of compiled.diagnostics) codes[d.code] = (codes[d.code] ?? 0) + 1;
  // Dead ends at the seams against elsewhere: the end node of each dead-end lane's road, within
  // 50 m of an edge between two units, per 1,000 nodes there.
  const geo = a2Frame();
  const grid = globalGrid(geo);
  const inUnit = new Map(list.map((u, j) => [`${u.z}/${u.x}/${u.y}`, j]));
  const unitAt = (p: Vec2) => {
    for (const z of [10, 11]) {
      const t = tileAt(grid, z, p.x, p.y);
      const j = inUnit.get(`${z}/${t.x}/${t.y}`);
      if (j !== undefined) return j;
    }
    return -1;
  };
  const atSeam = (p: Vec2) => {
    const here = unitAt(p);
    return (
      here >= 0 &&
      [
        [50, 0],
        [-50, 0],
        [0, 50],
        [0, -50],
      ].some(([dx, dy]) => {
        const there = unitAt({ x: p.x + dx!, y: p.y + dy! });
        return there >= 0 && there !== here;
      })
    );
  };
  let seamNodes = 0;
  for (const node of Object.values(city.nodes)) if (atSeam(node.pos)) seamNodes++;
  const deadEnds = new Set<string>();
  for (const d of compiled.diagnostics)
    if (d.code === 'dead_end') {
      const road = city.roads[d.refs[0]!.split('#')[0]!];
      if (road) deadEnds.add(road.to);
    }
  const seamDeadEnds = [...deadEnds].filter((n) => atSeam(city.nodes[n]!.pos)).length;
  const nodes = Object.keys(city.nodes).length;
  const check = {
    compileOk: compiled.ok,
    compileS,
    nodes,
    seamNodes,
    seamDeadEnds,
    deadEndsPer1000AtSeams: Math.round((seamDeadEnds / Math.max(1, seamNodes)) * 1e4) / 10,
    deadEndsPer1000: Math.round((deadEnds.size / nodes) * 1e4) / 10,
    diagnostics: codes,
  };
  console.info(`compile: ${JSON.stringify(check)}`);
  if (!compiled.ok) throw new Error('the joined city does not compile');
  return writeJoined(check);

  async function writeJoined(check: object | null) {
    const t3 = performance.now();
    const scenario = defaultScenario('grid5x5');
    scenario.id = 'a2-joined';
    scenario.name = city.name;
    scenario.demand.personsPerResident = LUEBECK_REGION_PERSONS_PER_RESIDENT;
    const sharded = await shardProject(
      { city, scenarios: [scenario] },
      { projectId: 'a2-joined', savedAt: SNAPSHOT },
      2000,
      50_000,
    );
    const dir = `${out}/projects/a2-joined`;
    rmSync(dir, { recursive: true, force: true });
    let gz = 0;
    for (const [file, text] of Object.entries({
      'core.cityflows.json': sharded.core,
      ...sharded.tiles,
    })) {
      const path = `${dir}/${file}.gz`;
      mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
      const bytes = gzipSync(text, { level: 9 });
      writeFileSync(path, bytes);
      gz += bytes.length;
    }
    const summary = {
      units: names,
      entities: Object.fromEntries(JOINED.map((k) => [k, Object.keys(city[k] ?? {}).length])),
      features: city.context!.features.length,
      dropped,
      seam,
      check,
      archiveMB: gz / 1e6,
      times: { passesS: Math.round((t1 - t0) / 1000), joinS: seconds(t1), writeS: seconds(t3) },
      peakRssGB: process.resourceUsage().maxRSS / 1e6,
      perUnit: stats,
    };
    writeFileSync(`${dir}/joined.json`, JSON.stringify(summary, null, 1));
    console.info(
      `a2-joined: ${(gz / 1e6).toFixed(1)} MB gz in ${dir}; written in ${seconds(t3)} s; peak RSS ${summary.peakRssGB.toFixed(1)} GB`,
    );
  }
}

async function main() {
  const command = args[0];
  const out = (option('out') ?? 'dist-a2').replaceAll('\\', '/');
  const marginM = Number(option('margin') ?? 1000);
  if (command === 'import') return importUnit(out, parseUnit(option('unit')!), marginM);
  if (command === 'seams') return seams(out);
  if (command === 'report') return report(out);
  if (command === 'join') return join(out);
  if (command === 'terrain-one') return addTerrain(out, parseUnit(option('unit')!));
  if (command === 'terrain') {
    const jobs = units().map((u) => {
      const n = unitName(u);
      const bytes = statSync(`${paths(out, n).project}/core.cityflows.json.gz`).size;
      const log = `${out}/logs/terrain-${n}.log`;
      return {
        name: n,
        bytes,
        args: ['terrain-one', '--unit', n, '--out', out],
        log,
        estimateGb: 4,
      };
    });
    return runPool(jobs.sort((a, b) => b.bytes - a.bytes));
  }
  if (command === 'join-index') return joinIndex(out, parseUnit(option('unit')!), units());
  if (command === 'join-part') return joinPart(out, parseUnit(option('unit')!), units());
  if (command === 'clip' || command === 'run') {
    const pbf = option('pbf');
    if (!pbf) throw new Error('--pbf <extract> is needed');
    const todo = units();
    const t = performance.now();
    if (!args.includes('--no-clip')) await clips(pbf, out, todo, marginM);
    console.info(`cut ${todo.length} units in ${((performance.now() - t) / 1000).toFixed(0)} s`);
    if (command === 'run') await pool(out, todo, marginM);
    return;
  }
  throw new Error('Usage: a2-import.ts run|clip|import|seams (see the header)');
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/a2-import.ts')) await main();
