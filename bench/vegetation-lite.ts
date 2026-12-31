import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { gunzipSync, gzipSync } from 'node:zlib';
import { sizeAt } from '../src/tiled/grid';
import { decodeLayerTile, encodeLayerTile, type LayerTileMeta } from '../src/tiled/layers/format';
import {
  GroundHeights,
  type HeightsExtra,
  type HeightsTile,
} from '../src/tiled/layers/terrain/heights';
import { packTreesLite, unpackTrees, unpackTreesLite } from '../src/tiled/layers/vegetation/pack';
import { openArchive, writeArchive, type ArchiveTile } from '../src/tiled/pmtiles';
import type { PackFile } from '../src/tiled/release';
import { optionsOf } from './tiles-pool';
// TASK-736: meshoptimizer's index codec, for the stepped meshes.
import './meshopt';

// Tiled region: a pack's vegetation archive with its trees as compact records (src/tiled/layers/
// vegetation/pack.ts `packTreesLite`: the first step of the lighter trees, no rebuild), written as
// <out>/vegetation-lite.pmtiles with the pack's other sets as they are, and how far the compact
// trees are from the stored ones: position, height, crown, the ground under them (sampled from the
// pack's `terrain-heights` as the page samples it) and the decimetre the app's hashes read.
// Usage: node --experimental-transform-types --import ./bench/register.ts \
//   bench/vegetation-lite.ts --pack <pack dir> --out <dir>

const option = optionsOf(process.argv.slice(2));
const packDir = option('pack'),
  out = option('out');
if (!packDir || !out) throw new Error('--pack <dir> --out <dir>');
const pack = JSON.parse(readFileSync(`${packDir}/pack.json`, 'utf8')) as PackFile;
const open = async (file: string) => {
  const bytes = new Uint8Array(readFileSync(`${packDir}/${file}`));
  return openArchive(
    async (offset, length) => bytes.subarray(offset, offset + length),
    async (b) => new Uint8Array(gunzipSync(b)),
  );
};
type Meta = {
  layer: string;
  grid: string;
  zoom: number;
  level: number;
  tiles: Record<string, Record<string, unknown>>;
};

// The terrain's heights as the page holds them.
const heights = new GroundHeights({
  origin: { x: pack.grid.origin.x, z: pack.grid.origin.y },
  tileM: sizeAt(pack.grid, 14),
});
if (pack.archives['terrain-heights']) {
  const terrain = await open(pack.archives['terrain-heights'].file);
  const tm = terrain.metadata as Meta;
  const farM = sizeAt(pack.grid, 14);
  for (const key of Object.keys(tm.tiles)) {
    const [x, y] = key.split('-').map(Number) as [number, number];
    const tile = decodeLayerTile(new Uint8Array(gunzipSync((await terrain.tile(tm.zoom, x, y))!)));
    const minX = pack.grid.origin.x + x * farM,
      minZ = pack.grid.origin.y + y * farM;
    const value: HeightsTile = {
      ...(tile.extra as HeightsExtra),
      key,
      h: tile.instances.heights!.h!.array as Int16Array,
      square: { minX, minZ, maxX: minX + farM, maxZ: minZ + farM },
    };
    heights.add(value);
  }
}
const terrainAt = (x: number, z: number) => heights.sample(x, z)?.h ?? 0;

const vegetation = await open(pack.archives.vegetation!.file);
const meta = vegetation.metadata as Meta;
const tiles: ArchiveTile[] = [];
const entries: Meta['tiles'] = {};
let before = 0,
  after = 0,
  trees = 0,
  maxPos = 0,
  maxHeight = 0,
  maxCrown = 0,
  maxGround = 0,
  groundOver10 = 0,
  hashMoved = 0;
for (const key of Object.keys(meta.tiles)) {
  const [x, y] = key.split('_').map(Number) as [number, number];
  const data = (await vegetation.tile(meta.zoom, x, y))!;
  before += data.length;
  const tile = decodeLayerTile(new Uint8Array(gunzipSync(data)));
  const instances = { ...tile.instances };
  for (const name of ['trees', 'groves']) {
    const set = instances[name];
    if (!set) continue;
    const full = unpackTrees(set, tile.origin);
    const lite = packTreesLite(full.trees, (t) => full.groundAt(t.pos), terrainAt, tile.origin);
    instances[name] = lite;
    const back = unpackTreesLite(lite, tile.origin, terrainAt);
    full.trees.forEach((t, i) => {
      const b = back.trees[i]!;
      maxPos = Math.max(maxPos, Math.abs(b.pos.x - t.pos.x), Math.abs(b.pos.y - t.pos.y));
      maxHeight = Math.max(maxHeight, Math.abs(b.heightM / t.heightM - 1));
      maxCrown = Math.max(maxCrown, Math.abs(b.crownM / t.crownM - 1));
      const dg = Math.abs(back.ground.get(b.pos)! - full.groundAt(t.pos));
      maxGround = Math.max(maxGround, dg);
      if (dg > 0.1) groundOver10++;
      if (
        Math.round(b.pos.x * 10) !== Math.round(t.pos.x * 10) ||
        Math.round(b.pos.y * 10) !== Math.round(t.pos.y * 10)
      )
        hashMoved++;
    });
    trees += full.trees.length;
  }
  const encoded = encodeLayerTile('vegetation-lite', tile.key, tile.origin, {
    instances,
    extra: tile.extra,
  })!;
  const gz = new Uint8Array(gzipSync(encoded.bytes, { level: 9 }));
  after += gz.length;
  tiles.push({ z: meta.zoom, x, y, data: gz });
  entries[key] = { ...meta.tiles[key], bytes: gz.length, raw: encoded.bytes.length };
  void (encoded.meta satisfies LayerTileMeta);
}
mkdirSync(out, { recursive: true });
const archive = writeArchive(
  tiles,
  { ...meta, layer: 'vegetation-lite', tiles: entries },
  (b) => new Uint8Array(gzipSync(b)),
  [0, 0, 0, 0],
);
writeFileSync(`${out}/vegetation-lite.pmtiles`, archive);
console.info(
  `${pack.shard}: ${tiles.length} tiles, ${trees} trees; ${(before / 1e6).toFixed(2)} MB -> ${(after / 1e6).toFixed(2)} MB (${((after / before) * 100).toFixed(1)}%), archive ${(archive.length / 1e6).toFixed(2)} MB`,
);
console.info(
  `  largest errors: position ${(maxPos * 100).toFixed(2)} cm, height ${(maxHeight * 100).toFixed(2)}%, crown ${(maxCrown * 100).toFixed(2)}%, ground ${(maxGround * 100).toFixed(1)} cm (${groundOver10} over 10 cm); kit decimetre moved: ${hashMoved}`,
);
