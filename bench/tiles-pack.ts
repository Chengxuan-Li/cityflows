import {
  closeSync,
  copyFileSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism } from 'node:os';
import process from 'node:process';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { gunzipSync, gzipSync } from 'node:zlib';
import { localToLonLat, lonLatToLocal, type GeoReference } from '../src/geo/projection';
import { parseOsm } from '../src/importers/osm/parse';
import {
  CELLS,
  coarseContent,
  coarseLevels,
  coarseTile,
  COARSE_LAYER,
  linearOf,
  mergeCoarse,
  ROAD_GAIN,
  ROOF_LIGHT,
  ROOF_SEEN,
  shrinkGround,
  srgb,
  splitCoarse,
  thinCoarse,
  type CoarseTile,
} from '../src/tiled/coarse';
import { gunzip, TILED_FORMAT_VERSION } from '../src/tiled/format';
import {
  paintGround,
  WATER_SEEN,
  type GroundClasses,
  type GroundTriangles,
} from '../src/tiled/coarse-ground';
import { EVERY_LEVEL_GROUP } from '../src/tiled/extensions';
import { decodeTile3d, FAR3D_KIND, NEAR_MESHES, TILE3D_KIND } from '../src/tiled/geometry3d';
import {
  BLOCK_ZOOM,
  keyOf,
  LEVEL_ZOOMS,
  parseKey,
  sizeAt,
  tileSquare,
  within,
  type TileKey,
} from '../src/tiled/grid';
import { layerBuilders } from '../src/tiled/layers/builders';
import {
  blockHeightAt,
  TERRAIN_HEIGHTS,
  type HeightsExtra,
} from '../src/tiled/layers/terrain/heights';
import {
  CLASS_STRIDE,
  GROUND_RASTER,
  type RasterExtra,
} from '../src/tiled/layers/ground/raster-format';
import { decodeLayerTile, encodeLayerTile } from '../src/tiled/layers/format';
import { layerCacheName } from '../src/tiled/layers/types';
import {
  archiveGroup,
  encodeOpenBundle,
  openingRanges,
  type ArchiveGroup,
} from '../src/tiled/pack-open';
import { placeNamesOf } from '../src/tiled/place-names';
import { FIRST_BYTES, openArchive, writeArchive, type ArchiveTile } from '../src/tiled/pmtiles';
import {
  PACK_KIND,
  RELEASE_KIND,
  RELEASE_VERSION,
  type FileFrame,
  type JoinEntry,
  type PackFile,
  type ReleaseFile,
} from '../src/tiled/release';
import { addFarRoofFaces, roofColourOf, roofFaces, roofLookup } from '../src/tiled/far-roofs';
import { deriveFarJoin, type FarDerived } from './tiles-far-derive';
import { globalPlan, shardKeys, zoomOfGrid, type PlaceInfo } from './tiles-plan';
import {
  builderVersion,
  cached,
  cachedFiles,
  inputHash,
  optionsOf,
  sha256,
  type Entry,
} from './tiles-pool';
// TASK-736: meshoptimizer's index codec, for the stepped meshes.
import './meshopt';

// Large regions, Stage 1 (docs/decisions/2026-12-20-large-regions-plan.md, "Shipping"): the packs,
// the release and `current.json` of a place built on the global grid (bench/tiles-build-3d.ts and
// bench/tiles-build-layers.ts with --global, into the build cache).
// Usage:
//   node --experimental-transform-types --import ./bench/register.ts bench/tiles-pack.ts \
//     [--place luebeck-region] [--project <dir>] [--out dist-tiles] [--cache <dir>]
//     [--root <dir>] [--shards z/x/y,...] [--osm-date YYYY-MM-DD] [--builder <version>]
//     [--traffic <dir>] [--pack-only | --release-only] [--open-bundles] [--place-names <osm>]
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
// pointing at it. With --open-bundles, each pack's opening bundles too (src/tiled/pack-open.ts:
// one file a group of archives holding what opening them reads, written into the pack's folder and
// named in the release's `packs[].open`), so the page opens a group in one request. With
// --place-names, the settlements' and summits' names of an OSM file in the join (joinPlaceNames).
// The builder version is this tree's (as the builds compute it) unless --builder names the one
// the tiles were built with. With --far-derive [clumps,roofs] (both by default), the far tier's tree
// clumps and its buildings' roof colours derived from the packs' built near tiles into the join
// (bench/tiles-far-derive.ts; --threads n), the packs as they are.
// TASK-712: --facts-out <dir> (pack): the facts and footprints the near 3D build wrote beside each
// block (bench/tiles-build-3d.ts `blockFacts`) copied into <dir>/16/<x>-<y>.facts.json.gz and
// .footprints.json.gz (z16 keys), shared by the units. --facts <dir> (release): that folder joined as
// the extension `facts` (src/tiled/extensions.ts), copied into <root>/facts/<hash>/ with an index a
// z12 tile (index/12-<x>-<y>.json: the z16 keys holding facts), never in an opening bundle.

/** The grid kind of each layer: the 3D near tiles and far layer, and the registry's. */
function layerKinds(): [string, 'near' | 'far' | 'ground' | 'coarse'][] {
  return [
    ['3d', 'near'],
    ['far', 'far'],
    [COARSE_LAYER, 'coarse'],
    ...layerBuilders.map((b) => [b.name, b.grid] as [string, 'near' | 'far' | 'ground']),
  ];
}

/** An archive read by ranges, its file open until `close`. */
async function openRanged(file: string) {
  const fd = openSync(file, 'r');
  const archive = await openArchive(async (offset, length) => {
    const out = new Uint8Array(length);
    const n = readSync(fd, out, 0, length, offset);
    return out.subarray(0, n);
  }, gunzip);
  return { archive, close: () => closeSync(fd) };
}

/** The archives of a pack the painter reads: its z12 tiles (`coarse`), and the ground-raster,
 * water-far, far and terrain-heights tiles where it has them. */
type PaintFiles = {
  coarse: string;
  raster?: string;
  waterFar?: string;
  far?: string;
  heights?: string;
};
/** A painter's job: a pack's z12 tile, and (TASK-728) the join's far archive. */
interface PaintJob {
  dir: string;
  files: PaintFiles;
  x: number;
  y: number;
  farJoin?: string;
}
/** TASK-728: the join's far tiles with their roofs (tiles-far-derive.ts), read before a pack's own
 * where the release has them: a painter thread's, opened once. */
let farJoin: { path: string; open: Promise<Ranged> } | null = null;
const farJoinOf = (path: string) => {
  if (farJoin?.path !== path) farJoin = { path, open: openRanged(path) };
  return farJoin.open;
};
type Ranged = Awaited<ReturnType<typeof openRanged>>;

/** A painter thread's open packs (the last two: the queue hands out a pack's tiles in a row). */
const openPacks = new Map<string, Promise<Record<keyof PaintFiles, Ranged | null>>>();
function packArchives(dir: string, files: PaintFiles) {
  let open = openPacks.get(dir);
  if (!open) {
    if (openPacks.size >= 2) {
      const [oldest, archives] = openPacks.entries().next().value!;
      openPacks.delete(oldest);
      void archives.then((a) => Object.values(a).forEach((r) => r?.close()));
    }
    const one = async (file?: string) =>
      file && existsSync(`${dir}/${file}`) ? await openRanged(`${dir}/${file}`) : null;
    open = (async () => ({
      coarse: await one(files.coarse),
      raster: await one(files.raster),
      waterFar: await one(files.waterFar),
      far: await one(files.far),
      heights: await one(files.heights),
    }))();
    openPacks.set(dir, open);
  }
  return open;
}

/** TASK-728: a far tile's buildings' roofs as the picture paints them: each vertex's roof colour
 * as the far tier draws it (far-roofs.ts `roofColourOf`, linear) by `ROOF_LIGHT`, and a fourth
 * value 1 where its roof was found (0: the style's roof colours by the slope, as before). */
function farRoofsSeen(mesh: ReturnType<typeof decodeTile3d>['meshes']['farBuildings'] & object) {
  const roof = mesh.attributes.farRoof!.array,
    colour = mesh.attributes.farRoofColour!.array;
  const n = roof.length / 4;
  const out = new Float32Array(4 * n);
  const one = roofFaces();
  for (let v = 0; v < n; v++) {
    if (colour[4 * v + 3]! >= 128) continue;
    one.info.length = 0;
    for (let k = 0; k < 4; k++) one.info.push(roof[4 * v + k]!);
    for (let k = 0; k < 3; k++) one.info.push(colour[4 * v + k]!);
    const c = roofColourOf(one, 0);
    for (let k = 0; k < 3; k++) out[4 * v + k] = c[k]! * ROOF_LIGHT[k]!;
    out[4 * v + 3] = 1;
  }
  return out;
}

/** A pack's z12 tile (`x`, `y`) as the pack has it, and its four quarters' (the z13 tiles') corner
 * heights from the pack's terrain-heights tiles and pictures of the ground (src/tiled/coarse-ground.ts
 * `paintGround`) from its ground-raster, water-far and far tiles (where it has the ground-raster
 * layer): on a worker thread of the join's (`joinCoarse`). */
async function paintTile(
  dir: string,
  files: PaintFiles,
  grid: PackFile['grid'],
  x: number,
  y: number,
  farJoinPath?: string,
) {
  const water = linearOf(WATER_SEEN);
  const { coarse, raster, waterFar, far, heights } = await packArchives(dir, files);
  const gz = (await coarse!.archive.tile(12, x, y))!;
  const tile = coarseTile(decodeLayerTile(new Uint8Array(gunzipSync(gz))));
  // TASK-728: its far tiles, the join's (with their roofs' colours) where it has them; each
  // building's box takes the roof found under it (its middle, else a point of its box's four
  // quarters: a block round a courtyard), as the far tier draws that roof.
  const joined = farJoinPath ? await farJoinOf(farJoinPath) : null;
  const farTiles = new Map<string, ReturnType<typeof decodeTile3d>>();
  const faces = roofFaces();
  for (let ty = 4 * y; ty < 4 * y + 4; ty++)
    for (let tx = 4 * x; tx < 4 * x + 4; tx++) {
      const f = (await joined?.archive.tile(14, tx, ty)) ?? (await far?.archive.tile(14, tx, ty));
      if (!f) continue;
      const t = decodeTile3d(new Uint8Array(gunzipSync(f)));
      farTiles.set(`${tx}-${ty}`, t);
      if (t.meshes.farBuildings) addFarRoofFaces(t.meshes.farBuildings, t.meta.origin, faces);
    }
  const roofAt = roofLookup(faces);
  const b = tile.buildings;
  for (let i = 0; i < b.turn.length; i++) {
    const mx = b.at[2 * i]! + tile.corner.x,
      mz = b.at[2 * i + 1]! + tile.corner.z;
    const cos = Math.cos(b.turn[i]!),
      sin = Math.sin(b.turn[i]!);
    let k = roofAt(mx, mz);
    for (const [u, v] of [
      [0.25, 0.25],
      [-0.25, 0.25],
      [-0.25, -0.25],
      [0.25, -0.25],
    ] as const) {
      if (k >= 0) break;
      const du = u * b.sides[2 * i]!,
        dv = v * b.sides[2 * i + 1]!;
      k = roofAt(mx + du * cos - dv * sin, mz + du * sin + dv * cos);
    }
    if (k < 0) continue;
    const c = roofColourOf(faces, k);
    b.roof.set([srgb(c[0]), srgb(c[1]), srgb(c[2]), 255], 4 * i);
  }
  const z13: ReturnType<typeof encodeCoarse>[] = [];
  const pictures: { i: number; j: number; ground: Uint8Array }[] = [];
  const z14 = sizeAt(grid, 14);
  for (let j = 0; j < 2; j++)
    for (let i = 0; i < 2; i++) {
      const size = tile.size / 2;
      const corner = { x: tile.corner.x + i * size, z: tile.corner.z + j * size };
      const rasters: GroundClasses[] = [],
        surfaces: GroundTriangles[] = [],
        roads: GroundTriangles[] = [],
        roofTops: GroundTriangles[] = [];
      const blocks: ((HeightsExtra & { h: Int16Array }) | null)[] = [];
      for (let dj = 0; dj < 2; dj++)
        for (let di = 0; di < 2; di++) {
          const tx = 4 * x + 2 * i + di,
            ty = 4 * y + 2 * j + dj;
          const t = await heights?.archive.tile(14, tx, ty);
          const ht = t && decodeLayerTile(new Uint8Array(gunzipSync(t)));
          blocks.push(
            ht
              ? { ...(ht.extra as HeightsExtra), h: ht.instances.heights!.h!.array as Int16Array }
              : null,
          );
          if (!raster) continue;
          const r = await raster.archive.tile(14, tx, ty);
          if (r) {
            const t = decodeLayerTile(new Uint8Array(gunzipSync(r)));
            const extra = t.extra as RasterExtra;
            rasters.push({
              origin: t.origin,
              sizeM: z14,
              n: extra.n,
              classes: t.instances.classes!.c!.array,
              table: extra.table,
              stride: CLASS_STRIDE,
            });
          }
          const w = await waterFar?.archive.tile(14, tx, ty);
          if (w) {
            const t = decodeLayerTile(new Uint8Array(gunzipSync(w)));
            const m = t.meshes.surface;
            if (m)
              surfaces.push({
                origin: t.origin,
                positions: m.attributes.position!.array,
                index: m.index,
                colours: water,
                water: true,
              });
          }
          const ft = farTiles.get(`${tx}-${ty}`);
          if (ft) {
            const origin = ft.meta.origin;
            const r = ft.meshes.farRoads;
            if (r)
              roads.push({
                origin,
                positions: r.attributes.position!.array,
                index: r.index,
                colours: Float32Array.from(
                  r.attributes.color!.array,
                  (v, k) => (v / 255) * ROAD_GAIN[k % 3]!,
                ),
              });
            const fb = ft.meshes.farBuildings;
            if (fb)
              roofTops.push({
                origin,
                positions: fb.attributes.position!.array,
                index: fb.index,
                colours: [0, 0, 0],
                roofs: {
                  up: 0.12,
                  flat: 0.97,
                  flatColour: ROOF_SEEN.flat,
                  pitched: ROOF_SEEN.pitched,
                  ...(fb.attributes.farRoof && { found: farRoofsSeen(fb) }),
                },
              });
          }
        }
      // The corners' heights from the terrain tile whose square holds them (the quarter's two by
      // two), as the unit's build sampled its terrain; none where the pack lacks one of them.
      let h: Float32Array | null = null;
      if (blocks.every((b) => b)) {
        h = new Float32Array((CELLS + 1) ** 2);
        const step = size / CELLS;
        for (let r = 0; r <= CELLS; r++)
          for (let c = 0; c <= CELLS; c++) {
            const block = blocks[2 * Math.min(1, (2 * r) >> 6) + Math.min(1, (2 * c) >> 6)]!;
            h[r * (CELLS + 1) + c] = blockHeightAt(block, corner.x + c * step, corner.z + r * step);
          }
      }
      // A quarter without ground (past the region) is no tile.
      let any = false;
      for (let r = 0; r < CELLS / 2 && !any; r++)
        for (let c = 0; c < CELLS / 2 && !any; c++)
          any = !!tile.colours[4 * (((j * CELLS) / 2 + r) * CELLS + (i * CELLS) / 2 + c) + 3];
      if (!any) continue;
      const cells = splitCoarse(tile, i, j, null, null).colours;
      const ground = raster
        ? paintGround(corner, size, cells, rasters, [surfaces, roads, roofTops])
        : null;
      if (ground) pictures.push({ i, j, ground });
      z13.push(encodeCoarse(splitCoarse(tile, i, j, h, ground)));
    }
  const z12: CoarseTile = {
    ...thinCoarse(tile),
    ...(pictures.length && { ground: shrinkGround(pictures, tile.colours, 2) }),
  };
  return { z12, z13 };
}

/** A coarse tile as the join's archive holds it, with its counts for the archive's metadata. */
function encodeCoarse(t: CoarseTile) {
  const encoded = encodeLayerTile(
    COARSE_LAYER,
    `${t.z}/${t.x}/${t.y}`,
    t.corner,
    coarseContent(t),
  )!;
  return {
    z: t.z,
    x: t.x,
    y: t.y,
    data: gzip(encoded.bytes),
    buildings: t.buildings.turn.length,
    roads: t.roads.cls.length,
  };
}

/** Threads painting at once (each holds a z13 tile's four z14 squares of a pack at a time). */
const PAINT_THREADS = Math.max(1, Math.min(32, availableParallelism() - 4));

/**
 * The join's coarse levels, z8 to z13, in one archive in the release (src/tiled/coarse.ts): each
 * pack's z12 tile split into its z13 quarters (`splitCoarse`), each painted (`paintTile`: a queue
 * of the packs' z12 tiles, `PAINT_THREADS` worker threads taking the next as each finishes), the
 * z12 tile's picture taken down from theirs and its buildings thinned (`thinCoarse`); then z11
 * from z12 two by two, z10 from z12 four by four, z9 from z10 two by two, z8 from z10 four by four
 * (`mergeCoarse`). Every level's geometric error goes into the release (`levels`).
 */
export async function joinCoarse(
  root: string,
  packs: { path: string }[],
  files: PackFile[],
  farJoin?: string,
  paintThreads = PAINT_THREADS,
) {
  const grid = files[0]!.grid;
  const t0 = performance.now();
  const farJoinPath = farJoin && `${root}/${farJoin}`;
  const jobs: PaintJob[] = [];
  for (const [k, file] of files.entries()) {
    const name = (layer: string) => file.archives[layer]?.file;
    const coarse = name(COARSE_LAYER);
    if (!coarse) continue;
    const dir = `${root}/${packs[k]!.path}`;
    const archive = await openRanged(`${dir}/${coarse}`);
    for (const key of Object.keys((archive.archive.metadata as { tiles: object }).tiles)) {
      const [x, y] = key.split('-').map(Number) as [number, number];
      jobs.push({
        dir,
        files: {
          coarse,
          raster: name(GROUND_RASTER),
          waterFar: name('water-far'),
          far: name('far'),
          heights: name(TERRAIN_HEIGHTS),
        },
        x,
        y,
        ...(farJoinPath && { farJoin: farJoinPath }),
      });
    }
    archive.close();
  }
  if (!jobs.length) return null;
  const results: Awaited<ReturnType<typeof paintTile>>[] = new Array(jobs.length);
  let next = 0;
  const threads = Math.min(paintThreads, jobs.length);
  await Promise.all(
    Array.from({ length: threads }, async () => {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { kind: 'coarse-paint', grid },
      });
      try {
        while (next < jobs.length) {
          const k = next++;
          results[k] = await new Promise((resolve, reject) => {
            worker.once('message', resolve);
            worker.once('error', reject);
            worker.postMessage(jobs[k]);
          });
          worker.removeAllListeners('error');
        }
      } finally {
        await worker.terminate();
      }
    }),
  );
  const painted = performance.now();
  const levels: Record<number, CoarseTile[]> = { 12: results.map((r) => r.z12) };
  const level = (children: CoarseTile[], z: number) => {
    const shift = children[0]!.z - z;
    const groups = new Map<string, CoarseTile[]>();
    for (const c of children) {
      const key = `${c.x >> shift}/${c.y >> shift}`;
      let list = groups.get(key);
      if (!list) groups.set(key, (list = []));
      list.push(c);
    }
    const out: CoarseTile[] = [];
    for (const [key, list] of [...groups].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      const [x, y] = key.split('/').map(Number) as [number, number];
      const s = tileSquare(grid, z, x, y);
      const merged = mergeCoarse(z, x, y, { x: s.minX, z: s.minY }, s.maxX - s.minX, list);
      if (merged) out.push(merged);
    }
    return out;
  };
  levels[11] = level(levels[12]!, 11);
  levels[10] = level(levels[12]!, 10);
  levels[9] = level(levels[10], 9);
  levels[8] = level(levels[10], 8);
  const tiles: ArchiveTile[] = [];
  const entries: Record<string, { bytes: number; buildings: number; roads: number }> = {};
  const counts: Record<number, { tiles: number; buildings: number; bytes: number }> = {};
  for (const t of [
    ...[8, 9, 10, 11, 12].flatMap((z) => levels[z]!.map(encodeCoarse)),
    ...results.flatMap((r) => r.z13),
  ]) {
    tiles.push({ z: t.z, x: t.x, y: t.y, data: t.data });
    entries[`${t.z}/${t.x}/${t.y}`] = {
      bytes: t.data.length,
      buildings: t.buildings,
      roads: t.roads,
    };
    const c = (counts[t.z] ??= { tiles: 0, buildings: 0, bytes: 0 });
    c.tiles++;
    c.buildings += t.buildings;
    c.bytes += t.data.length;
  }
  const square = (t: CoarseTile) => tileSquare(grid, t.z, t.x, t.y);
  const l8 = levels[8];
  const sw = localToLonLat(localOf(files[0]!.frame), {
      x: Math.min(...l8.map((t) => square(t).minX)),
      y: Math.max(...l8.map((t) => square(t).maxY)),
    }),
    ne = localToLonLat(localOf(files[0]!.frame), {
      x: Math.max(...l8.map((t) => square(t).maxX)),
      y: Math.min(...l8.map((t) => square(t).minY)),
    });
  const bytes = writeArchive(tiles, { layer: COARSE_LAYER, tiles: entries }, gzip, [
    sw.lon,
    sw.lat,
    ne.lon,
    ne.lat,
  ]);
  const hash = sha256(bytes);
  const path = `join/coarse.${hash.slice(0, 16)}.pmtiles`;
  mkdirSync(`${root}/join`, { recursive: true });
  if (!existsSync(`${root}/${path}`)) writeFileSync(`${root}/${path}`, bytes);
  console.info(
    `coarse: ${jobs.length} z12 tiles painted as their z13 quarters in ${((painted - t0) / 1000).toFixed(1)} s on ${threads} threads, the levels made in ${((performance.now() - painted) / 1000).toFixed(1)} s, ${(bytes.length / 1e6).toFixed(2)} MB`,
  );
  for (const z of [8, 9, 10, 11, 12, 13])
    console.info(
      `coarse z${z}: ${counts[z]!.tiles} tiles, ${counts[z]!.buildings} buildings, ${(counts[z]!.bytes / 1e6).toFixed(2)} MB`,
    );
  return {
    path,
    sha256: hash,
    tiles: tiles.length,
    levels: coarseLevels(grid),
  };
}

/** The join's place names (src/tiled/place-names.ts): the settlement, summit and station nodes of
 * an OSM file cut from the release's snapshot (`osmium tags-filter <snapshot> n/place=city,town,
 * village,suburb,quarter,neighbourhood,hamlet n/natural=peak n/railway=station,halt`), those in the
 * packs' shards, as one gzipped JSON file in the release. */
function joinPlaceNames(
  root: string,
  osmPath: string,
  packs: { shard: string }[],
  frame: PackFile['frame'],
  grid: PackFile['grid'],
) {
  const osm = parseOsm(readFileSync(osmPath, 'utf8'));
  if (typeof osm === 'string') throw new Error(`${osmPath}: ${osm}`);
  const squares = packs.map((p) => {
    const t = parseKey(p.shard);
    return tileSquare(grid, t.z, t.x, t.y);
  });
  const box = {
    minX: Math.min(...squares.map((q) => q.minX)),
    minY: Math.min(...squares.map((q) => q.minY)),
    maxX: Math.max(...squares.map((q) => q.maxX)),
    maxY: Math.max(...squares.map((q) => q.maxY)),
  };
  const inShard = (x: number, y: number) =>
    squares.some((q) => x >= q.minX && x < q.maxX && y >= q.minY && y < q.maxY);
  const names = placeNamesOf(
    osm.node,
    (lon, lat) => lonLatToLocal(localOf(frame), { lon, lat }),
    box,
  ).filter((n) => inShard(n.pos[0], n.pos[1]));
  const bytes = gzip(new TextEncoder().encode(JSON.stringify(names)));
  const hash = sha256(bytes);
  const path = `join/place-names.${hash.slice(0, 16)}.json.gz`;
  mkdirSync(`${root}/join`, { recursive: true });
  if (!existsSync(`${root}/${path}`)) writeFileSync(`${root}/${path}`, bytes);
  console.info(`place names: ${names.length}, ${(bytes.length / 1e3).toFixed(1)} kB`);
  return { path, sha256: hash, names: names.length };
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
  const factsOut = option('facts-out');
  const input = inputHash(options.project);
  const plan = globalPlan(info, option);
  const latestPath = `${root}/packs/latest.json`;
  const latest: Record<string, string> = existsSync(latestPath)
    ? (JSON.parse(readFileSync(latestPath, 'utf8')) as Record<string, string>)
    : {};
  /** This run's packs, written into latest.json at the end (`updateLatest`). */
  const mine: Record<string, string> = {};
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
      const builder = layerBuilders.find((b) => b.name === layer);
      const cacheName = builder ? layerCacheName(builder) : layer;
      const sink = {
        kind: 'cache' as const,
        dir: cacheDir,
        prefix: sha256(`${version}\n${input}\n${cacheName}\n\n${JSON.stringify(plan.grid)}`),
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
        // TASK-712: the block's facts and footprints, by z16 key.
        if (factsOut && layer === '3d')
          for (const [name, f] of Object.entries(cachedFiles(sink, layer, k.key))) {
            const [kind, key] = [
              name.slice(0, name.indexOf('-')),
              name.slice(name.indexOf('-') + 1),
            ];
            mkdirSync(`${factsOut}/16`, { recursive: true });
            copyFileSync(f.file, `${factsOut}/16/${key}.${kind}.json.gz`);
          }
      }
      // An optional layer (`LayerBuilder.optional`) is packed only where it was built.
      if (!tiles.length && layerBuilders.find((b) => b.name === layer)?.optional) continue;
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
      credits: info.credits ?? [],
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
    mine[keyOf(shard)] = `packs/${name}`;
    const tiles = Object.values(archives).reduce((n, a) => n + a.tiles, 0);
    const mb = Object.values(archives).reduce((n, a) => n + a.bytes, 0) / 1e6;
    const lacking = Object.values(archives).reduce((n, a) => n + a.missing, 0);
    console.info(
      `pack ${keyOf(shard)}: ${Object.keys(archives).length} archives, ${tiles} tiles, ${mb.toFixed(2)} MB${lacking ? `, ${lacking} tiles missing (partial)` : ''}, in ${((performance.now() - t0) / 1000).toFixed(1)} s -> ${name}`,
    );
  }
  updateLatest(latestPath, mine);
}

/** Sets `entries` in packs/latest.json, safe for packers of other shards running at once: under
 * a lock file (created exclusively, waited for), read again, merged and replaced whole. Packers
 * run in parallel each read latest.json at their start, so writing their own copy back lost the
 * others' packs (A2 lite: 14 of 55 listed). */
function updateLatest(path: string, entries: Record<string, string>) {
  const lock = `${path}.lock`;
  for (let tries = 0; ; tries++) {
    try {
      closeSync(openSync(lock, 'wx'));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || tries > 6000) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    const latest = existsSync(path)
      ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>)
      : {};
    Object.assign(latest, entries);
    writeFileSync(`${path}.tmp`, JSON.stringify(latest, null, 1));
    renameSync(`${path}.tmp`, path);
  } finally {
    rmSync(lock, { force: true });
  }
}

/** The files of a folder, relative, sorted. */
function filesOf(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => `${d.parentPath}/${d.name}`.replaceAll('\\', '/').slice(dir.length + 1))
    .sort();
}

/** A pack's or release's frame as the packer writes it: the unit's local frame as its import's
 * `GeoReference` (release version 2; release.ts `FileFrame`). */
function localOf(frame: FileFrame): GeoReference {
  if (frame.kind !== undefined)
    throw new Error(`frame ${frame.kind}: the packer writes local ones`);
  return frame;
}

/** The release's frame: the packs' origin and scale (they agree), their boxes together, and no
 * unit's own boundary or surroundings. */
function releaseFrame(frames: PackFile['frame'][]): PackFile['frame'] {
  const frame = { ...frames[0]! };
  delete frame.boundary;
  delete frame.surroundings;
  frame.bbox = [
    Math.min(...frames.map((f) => f.bbox[0])),
    Math.min(...frames.map((f) => f.bbox[1])),
    Math.max(...frames.map((f) => f.bbox[2])),
    Math.max(...frames.map((f) => f.bbox[3])),
  ];
  return frame;
}

/** Bytes of a file at `offset` (a few kB of a large archive, without reading it all). */
function readRange(path: string, offset: number, length: number) {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const out = new Uint8Array(Math.max(0, Math.min(length, size - offset)));
    readSync(fd, out, 0, out.length, offset);
    return { bytes: out, size };
  } finally {
    closeSync(fd);
  }
}

/** A pack's opening bundles (src/tiled/pack-open.ts), one a group, of the archives the pack's
 * folder holds (an archive left out of a host's copy, as the place tints online, is left out of
 * its bundle too): written next to its archives, named by their hash; their names by group. */
export function openBundles(root: string, path: string, file: PackFile) {
  const groups: Partial<Record<ArchiveGroup, Parameters<typeof encodeOpenBundle>[0]>> = {};
  for (const [name, a] of Object.entries(file.archives)) {
    const at = `${root}/${path}/${a.file}`;
    if (!existsSync(at)) continue;
    const first = readRange(at, 0, FIRST_BYTES);
    const parts = openingRanges(first.bytes, first.size).map(
      ([offset, length]) => [offset, readRange(at, offset, length).bytes] as [number, Uint8Array],
    );
    (groups[archiveGroup(name, a.grid, EVERY_LEVEL_GROUP)] ??= {})[name] = {
      file: a.file,
      size: first.size,
      parts,
    };
  }
  const names: Partial<Record<ArchiveGroup, string>> = {};
  for (const [group, archives] of Object.entries(groups) as [ArchiveGroup, typeof groups.near][]) {
    const bytes = encodeOpenBundle(archives!);
    const name = `open-${group}.${sha256(bytes).slice(0, 16)}.bin`;
    if (!existsSync(`${root}/${path}/${name}`)) writeFileSync(`${root}/${path}/${name}`, bytes);
    names[group] = name;
  }
  return names;
}

/**
 * TASK-712: the facts folder (`--facts-out`'s) joined as extension `facts`: its z16 files and an
 * index a z12 tile, copied into <root>/facts/<hash>/ (the hash of the files' list and bytes).
 */
export function joinFacts(root: string, dir: string): JoinEntry {
  const list = filesOf(dir).filter((f) => /^16\/\d+-\d+\.(facts|footprints)\.json\.gz$/.test(f));
  if (!list.some((f) => f.endsWith('.facts.json.gz'))) throw new Error(`${dir}: no facts files`);
  const index = new Map<string, string[]>();
  for (const f of list) {
    if (!f.endsWith('.facts.json.gz')) continue;
    const key = f.slice(3, -'.facts.json.gz'.length);
    const [x, y] = key.split('-').map(Number) as [number, number];
    const z12 = `12-${x >> 4}-${y >> 4}`;
    (index.get(z12) ?? index.set(z12, []).get(z12)!).push(key);
  }
  const indexFiles = [...index].map(
    ([z12, keys]) =>
      [
        `index/${z12}.json`,
        new TextEncoder().encode(JSON.stringify({ facts: keys.sort() })),
      ] as const,
  );
  const hash = sha256(
    [
      ...list.map((f) => `${f} ${sha256(readFileSync(`${dir}/${f}`))}`),
      ...indexFiles.map(([f, bytes]) => `${f} ${sha256(bytes)}`),
    ].join('\n'),
  );
  const path = `facts/${hash.slice(0, 16)}`;
  if (!existsSync(`${root}/${path}`)) {
    const tmp = `${root}/${path}.tmp`;
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(`${tmp}/16`, { recursive: true });
    mkdirSync(`${tmp}/index`, { recursive: true });
    for (const f of list) copyFileSync(`${dir}/${f}`, `${tmp}/${f}`);
    for (const [f, bytes] of indexFiles) writeFileSync(`${tmp}/${f}`, bytes);
    renameSync(tmp, `${root}/${path}`);
  }
  const bytes = list.reduce((n, f) => n + fstatSize(`${dir}/${f}`), 0);
  console.info(
    `facts: ${list.length} files (${index.size} z12 indices), ${(bytes / 1e6).toFixed(2)} MB -> ${path}/`,
  );
  return { path: `${path}/`, sha256: hash, files: list.length + indexFiles.length };
}

const fstatSize = (path: string) => {
  const fd = openSync(path, 'r');
  try {
    return fstatSync(fd).size;
  } finally {
    closeSync(fd);
  }
};

async function release(
  root: string,
  trafficDir: string | undefined,
  bundles = false,
  placeNamesOsm?: string,
  farDerive?: { kinds: FarDerived[]; threads?: number },
  factsDir?: string,
) {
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
    // The frame is its origin and scale; each unit's own box, boundary and counts differ.
    ['frame', (f: PackFile) => JSON.stringify([localOf(f.frame).origin, localOf(f.frame).scale])],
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

  let traffic: JoinEntry | null = null;
  if (trafficDir) {
    const list = filesOf(trafficDir).filter(
      (f) =>
        f === 'manifest.json' ||
        f === 'core.bin.gz' ||
        f.startsWith('map/') ||
        f.startsWith('cells/') ||
        f.startsWith('day/') ||
        f.startsWith('parts/'),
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
  // The far layers derived into the join (bench/tiles-far-derive.ts).
  const joinLayers =
    farDerive &&
    (await deriveFarJoin(
      root,
      packs.map((p) => ({ path: p.path })),
      files,
      farDerive.kinds,
      farDerive.threads,
    ));
  for (const name of Object.keys(joinLayers ?? {}))
    layers[name] ??= { grid: 'far', zoom: 14, level: levelOf(14) };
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
    // One frame for the release: its origin and scale, the packs' boxes together, no unit's own
    // boundary or surroundings.
    frame: releaseFrame(files.map((f) => f.frame)),
    grid: first.grid,
    builder: first.builder,
    osm: first.osm,
    terrain: files.some((f) => f.terrain),
    // Every pack's notices, each once, in the packs' order.
    credits: files
      .flatMap((f) => f.credits ?? [])
      .filter((c, i, all) => all.findIndex((d) => d.text === c.text) === i),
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
      ...(bundles ? { open: openBundles(root, p.path, files[k]!) } : {}),
    })),
    join: {
      traffic,
      coarse: await joinCoarse(root, packs, files, joinLayers ? joinLayers.far?.path : undefined),
      // TASK-712: the facts, an extension the page registers (fetched on a click only).
      ...(factsDir && { ext: { facts: joinFacts(root, factsDir) } }),
      ...(joinLayers && Object.keys(joinLayers).length ? { layers: joinLayers } : {}),
      ...(placeNamesOsm && {
        placeNames: joinPlaceNames(
          root,
          placeNamesOsm,
          packs,
          releaseFrame(files.map((f) => f.frame)),
          first.grid,
        ),
      }),
    },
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
  const far = option('far-derive');
  if (!args.includes('--pack-only'))
    await release(
      root,
      option('traffic'),
      args.includes('--open-bundles'),
      option('place-names'),
      args.includes('--far-derive')
        ? {
            kinds: (far && !far.startsWith('--')
              ? far.split(',')
              : ['clumps', 'roofs']) as FarDerived[],
            threads: option('threads') ? Number(option('threads')) : undefined,
          }
        : undefined,
      option('facts'),
    );
}

if (!isMainThread && (workerData as { kind?: string } | null)?.kind === 'coarse-paint') {
  const { grid } = workerData as { grid: PackFile['grid'] };
  parentPort!.on('message', (job: PaintJob) => {
    void paintTile(job.dir, job.files, grid, job.x, job.y, job.farJoin).then((out) =>
      parentPort!.postMessage(out, [
        ...out.z13.map((t) => t.data.buffer as ArrayBuffer),
        ...(out.z12.ground ? [out.z12.ground.buffer as ArrayBuffer] : []),
      ]),
    );
  });
} else if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/tiles-pack.ts')) await main();
