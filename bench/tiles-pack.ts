import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import process from 'node:process';
import { gzipSync } from 'node:zlib';
import { localToLonLat } from '../src/geo/projection';
import { TILED_FORMAT_VERSION } from '../src/tiled/format';
import { FAR3D_KIND, NEAR_MESHES, TILE3D_KIND } from '../src/tiled/geometry3d';
import {
  BLOCK_ZOOM,
  keyOf,
  LEVEL_ZOOMS,
  parseKey,
  tileSquare,
  within,
  type TileKey,
} from '../src/tiled/grid';
import { layerBuilders } from '../src/tiled/layers/builders';
import { writeArchive, type ArchiveTile } from '../src/tiled/pmtiles';
import {
  PACK_KIND,
  RELEASE_KIND,
  RELEASE_VERSION,
  type PackFile,
  type ReleaseFile,
} from '../src/tiled/release';
import { globalPlan, shardKeys, zoomOfGrid, type PlaceInfo } from './tiles-plan';
import { builderVersion, cached, inputHash, optionsOf, sha256, type Entry } from './tiles-pool';

// Large regions, Stage 1 (docs/decisions/2026-12-20-large-regions-plan.md, "Shipping"): the packs,
// the release and `current.json` of a place built on the global grid (bench/tiles-build-3d.ts and
// bench/tiles-build-layers.ts with --global, into the build cache).
// Usage:
//   node --experimental-transform-types --import ./bench/register.ts bench/tiles-pack.ts \
//     [--place luebeck-region] [--project <dir>] [--out dist-tiles] [--cache <dir>]
//     [--root <dir>] [--shards z/x/y,...] [--osm-date YYYY-MM-DD] [--builder <version>]
//     [--traffic <dir>] [--pack-only | --release-only]
// --pack (the default, with the release after): for each of the place's shards (or those asked
// for), a pack: a folder <root>/packs/<z>-<x>-<y>.<hash>/ holding pack.json and one PMTiles
// archive a layer (`<layer>.pmtiles`: the layer's tiles in the shard at its level, each tile's
// manifest entry, without build times, in the archive's metadata), named by the hash of its
// pack.json, so a pack never changes under its name. A tile the cache lacks is left out and
// counted (`missing`): the pack is partial and a later build fills it in. <root>/packs/latest.json
// keeps the latest pack of each shard. <root> is <out>/<place>-release by default.
// --release: the latest packs (which must agree on the frame, the builder version and the OSM
// snapshot: else it names the shards to rebuild), the traffic (the files of a bench/tiles-build.ts
// run in --traffic: manifest.json, core.bin.gz, map/, cells/; copied into
// <root>/traffic/<hash>/), written as <root>/releases/<hash>.json, and <root>/current.json
// pointing at it.
// The builder version is this tree's (as the builds compute it) unless --builder names the one
// the tiles were built with.

/** The grid kind of each layer: the 3D near tiles and far layer, and the registry's. */
function layerKinds(): [string, 'near' | 'far' | 'ground'][] {
  return [
    ['3d', 'near'],
    ['far', 'far'],
    ...layerBuilders.map((b) => [b.name, b.grid] as [string, 'near' | 'far' | 'ground']),
  ];
}

const gzip = (bytes: Uint8Array) => new Uint8Array(gzipSync(bytes, { level: 9 }));
/** A zoom's level; the near blocks (z15) are L0's. */
const levelOf = (zoom: number) =>
  zoom === BLOCK_ZOOM ? 0 : LEVEL_ZOOMS.indexOf(zoom as (typeof LEVEL_ZOOMS)[number]);

function pack(options: {
  place: string;
  project: string;
  info: PlaceInfo;
  cacheDir: string;
  root: string;
  version: string;
  osmDate: string | null;
  option: (name: string) => string | undefined;
}) {
  const { place, info, cacheDir, root, version, osmDate, option } = options;
  const input = inputHash(options.project);
  const plan = globalPlan(info, option);
  const latestPath = `${root}/packs/latest.json`;
  const latest: Record<string, string> = existsSync(latestPath)
    ? (JSON.parse(readFileSync(latestPath, 'utf8')) as Record<string, string>)
    : {};
  mkdirSync(`${root}/packs`, { recursive: true });
  for (const shard of plan.chosen) {
    const t0 = performance.now();
    const tmp = `${root}/packs/.tmp-${keyOf(shard).replaceAll('/', '-')}`;
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    const archives: PackFile['archives'] = {};
    const square = tileSquare(plan.grid, shard.z, shard.x, shard.y);
    const sw = localToLonLat(info.geo, { x: square.minX, y: square.maxY }),
      ne = localToLonLat(info.geo, { x: square.maxX, y: square.minY });
    let complete = true;
    for (const [layer, grid] of layerKinds()) {
      const zoom = zoomOfGrid(grid);
      const sink = {
        kind: 'cache' as const,
        dir: cacheDir,
        prefix: sha256(`${version}\n${input}\n${layer}\n\n${JSON.stringify(plan.grid)}`),
      };
      const tiles: ArchiveTile[] = [];
      const entries: Record<string, Omit<Entry, 'sha256'>> = {};
      let missing = 0;
      for (const k of shardKeys(plan, shard, grid, null, 0)) {
        const hit = cached(sink, layer, k.key);
        if (hit === undefined) missing++;
        if (!hit) continue;
        const { sha256: _, ...entry } = hit.entry;
        void _;
        entries[k.key] = entry;
        tiles.push({ z: zoom, x: k.i, y: k.j, data: new Uint8Array(readFileSync(hit.file)) });
      }
      if (missing) complete = false;
      if (!tiles.length && !missing) continue;
      const bytes = writeArchive(
        tiles,
        { layer, grid, zoom, level: levelOf(zoom), tiles: entries },
        gzip,
        [sw.lon, sw.lat, ne.lon, ne.lat],
      );
      writeFileSync(`${tmp}/${layer}.pmtiles`, bytes);
      archives[layer] = {
        file: `${layer}.pmtiles`,
        grid,
        zoom,
        level: levelOf(zoom),
        tiles: tiles.length,
        missing,
        bytes: bytes.length,
        tileBytes: tiles.reduce((n, t) => n + t.data.length, 0),
        sha256: sha256(bytes),
      };
    }
    const range = {
      x0: Math.max(plan.range.x0, shard.x * 2 ** (16 - shard.z)),
      y0: Math.max(plan.range.y0, shard.y * 2 ** (16 - shard.z)),
      x1: Math.min(plan.range.x1, (shard.x + 1) * 2 ** (16 - shard.z) - 1),
      y1: Math.min(plan.range.y1, (shard.y + 1) * 2 ** (16 - shard.z) - 1),
    };
    // The road network's interfaces: a shard import's record (edge nodes by OSM id), when there.
    const shardRecord = `${options.project}/shard.json`;
    let interfaces: PackFile['interfaces'] = null;
    if (existsSync(shardRecord)) {
      copyFileSync(shardRecord, `${tmp}/shard.json`);
      interfaces = { file: 'shard.json', sha256: sha256(readFileSync(shardRecord)) };
    }
    const packFile: PackFile = {
      kind: PACK_KIND,
      version: RELEASE_VERSION,
      format: TILED_FORMAT_VERSION,
      shard: keyOf(shard),
      place,
      frame: info.geo,
      grid: plan.grid,
      range,
      builder: version,
      input,
      osm: { snapshot: osmDate },
      terrain: info.terrain,
      complete,
      archives,
      interfaces,
    };
    const json = JSON.stringify(packFile, null, 1);
    writeFileSync(`${tmp}/pack.json`, json);
    const name = `${keyOf(shard).replaceAll('/', '-')}.${sha256(json).slice(0, 16)}`;
    const dir = `${root}/packs/${name}`;
    if (existsSync(dir)) rmSync(tmp, { recursive: true, force: true });
    else renameSync(tmp, dir);
    latest[keyOf(shard)] = `packs/${name}`;
    const tiles = Object.values(archives).reduce((n, a) => n + a.tiles, 0);
    const mb = Object.values(archives).reduce((n, a) => n + a.bytes, 0) / 1e6;
    const lacking = Object.values(archives).reduce((n, a) => n + a.missing, 0);
    console.info(
      `pack ${keyOf(shard)}: ${Object.keys(archives).length} archives, ${tiles} tiles, ${mb.toFixed(2)} MB${lacking ? `, ${lacking} tiles missing (partial)` : ''}, in ${((performance.now() - t0) / 1000).toFixed(1)} s -> ${name}`,
    );
  }
  writeFileSync(latestPath, JSON.stringify(latest, null, 1));
}

/** The files of a folder, relative, sorted. */
function filesOf(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => `${d.parentPath}/${d.name}`.replaceAll('\\', '/').slice(dir.length + 1))
    .sort();
}

function release(root: string, trafficDir: string | undefined) {
  const latest = JSON.parse(readFileSync(`${root}/packs/latest.json`, 'utf8')) as Record<
    string,
    string
  >;
  const packs = Object.entries(latest)
    .map(([shard, path]) => ({
      shard,
      path,
      json: readFileSync(`${root}/${path}/pack.json`, 'utf8'),
    }))
    .sort((a, b) => (a.shard < b.shard ? -1 : 1));
  const files = packs.map((p) => JSON.parse(p.json) as PackFile);
  if (!files.length) throw new Error('No packs to release');
  // The join refuses packs that disagree, and names the shards to rebuild.
  const first = files[0]!;
  for (const [what, of] of [
    ['frame', (f: PackFile) => JSON.stringify(f.frame)],
    ['builder version', (f: PackFile) => f.builder],
    ['OSM snapshot', (f: PackFile) => String(f.osm.snapshot)],
    ['tile format', (f: PackFile) => String(f.format)],
  ] as const) {
    const odd = files.filter((f) => of(f) !== of(first));
    if (odd.length)
      throw new Error(
        `Packs disagree on the ${what} (${of(first)} in ${first.shard}): rebuild ${odd.map((f) => f.shard).join(' ')}`,
      );
  }
  // A split shard's children and the shard itself never both.
  const keys: TileKey[] = files.map((f) => parseKey(f.shard));
  for (const a of keys)
    for (const b of keys)
      if (a !== b && within(a, b))
        throw new Error(`Packs overlap: ${keyOf(a)} lies in ${keyOf(b)}`);

  let traffic: ReleaseFile['join']['traffic'] = null;
  if (trafficDir) {
    const list = filesOf(trafficDir).filter(
      (f) =>
        f === 'manifest.json' ||
        f === 'core.bin.gz' ||
        f.startsWith('map/') ||
        f.startsWith('cells/'),
    );
    if (!list.includes('core.bin.gz')) throw new Error(`${trafficDir}: no core.bin.gz`);
    const hash = sha256(
      list.map((f) => `${f} ${sha256(readFileSync(`${trafficDir}/${f}`))}`).join('\n'),
    );
    const dir = `traffic/${hash.slice(0, 16)}`;
    if (!existsSync(`${root}/${dir}`)) {
      for (const f of list) {
        mkdirSync(`${root}/${dir}/${f}`.replace(/\/[^/]+$/, ''), { recursive: true });
        copyFileSync(`${trafficDir}/${f}`, `${root}/${dir}/${f}`);
      }
    }
    traffic = { path: `${dir}/`, sha256: hash, files: list.length };
  }

  const layers: ReleaseFile['layers'] = {};
  for (const f of files)
    for (const [name, a] of Object.entries(f.archives))
      layers[name] = { grid: a.grid, zoom: a.zoom, level: a.level };
  // The view's grid: the packs' z16 ranges in near blocks (z15), its corner on the z14 grid.
  const x0 = Math.floor(Math.min(...files.map((f) => f.range.x0)) / 4) * 2,
    y0 = Math.floor(Math.min(...files.map((f) => f.range.y0)) / 4) * 2,
    x1 = Math.floor(Math.max(...files.map((f) => f.range.x1)) / 2),
    y1 = Math.floor(Math.max(...files.map((f) => f.range.y1)) / 2);
  const corner = tileSquare(first.grid, BLOCK_ZOOM, x0, y0);
  const releaseFile: ReleaseFile = {
    kind: RELEASE_KIND,
    version: RELEASE_VERSION,
    format: first.format,
    place: first.place,
    frame: first.frame,
    grid: first.grid,
    builder: first.builder,
    osm: first.osm,
    terrain: files.some((f) => f.terrain),
    levels: [...LEVEL_ZOOMS],
    layers,
    meshes: {
      kinds: { near: TILE3D_KIND, far: FAR3D_KIND },
      near: NEAR_MESHES.filter((kind) => kind !== 'buildings'),
      far: ['farBuildings', 'farRoads'],
    },
    view: {
      zoom: BLOCK_ZOOM,
      first: [x0, y0],
      cols: x1 - x0 + 1,
      rows: y1 - y0 + 1,
      origin: { x: corner.minX, z: corner.minY },
    },
    packs: packs.map((p, k) => ({
      shard: p.shard,
      path: `${p.path}/`,
      sha256: sha256(p.json),
      complete: files[k]!.complete,
    })),
    join: { traffic },
  };
  const json = JSON.stringify(releaseFile, null, 1);
  const name = `releases/${sha256(json).slice(0, 16)}.json`;
  mkdirSync(`${root}/releases`, { recursive: true });
  writeFileSync(`${root}/${name}`, json);
  writeFileSync(`${root}/current.json`, JSON.stringify({ release: name }));
  console.info(
    `release ${name}: ${packs.length} packs (${packs.filter((_, k) => !files[k]!.complete).length} partial), ${Object.keys(layers).length} layers${traffic ? `, traffic ${traffic.path}` : ''}; current.json points at it`,
  );
}

async function main() {
  const args = process.argv.slice(2);
  const option = optionsOf(args);
  const project = (
    option('project') ?? `fixtures/projects/${option('place') ?? 'luebeck-region'}`
  ).replace(/[\\/]+$/, '');
  const place = option('place') ?? project.split(/[\\/]/).at(-1)!;
  const out = option('out') ?? 'dist-tiles';
  const cacheDir = option('cache') ?? `${out}/cache`;
  const root = option('root') ?? `${out}/${place}-release`;
  if (!args.includes('--release-only')) {
    const infoPath = `${cacheDir}/place-info/${inputHash(project)}.json`;
    if (!existsSync(infoPath)) throw new Error(`${infoPath}: build the place with --global first`);
    pack({
      place,
      project,
      info: JSON.parse(readFileSync(infoPath, 'utf8')) as PlaceInfo,
      cacheDir,
      root,
      version: option('builder') ?? builderVersion(),
      osmDate: option('osm-date') ?? null,
      option,
    });
  }
  if (!args.includes('--pack-only')) release(root, option('traffic'));
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/tiles-pack.ts')) await main();
