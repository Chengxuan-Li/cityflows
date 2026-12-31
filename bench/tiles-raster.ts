import { execFile } from 'node:child_process';
import {
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { gunzip } from '../src/tiled/format';
import { rasterBox } from '../src/tiled/layers/ground/raster';
import {
  GROUND_RASTER,
  unpredictHeights,
  type RasterExtra,
} from '../src/tiled/layers/ground/raster-format';
import { decodeLayerTile, encodeLayerTile } from '../src/tiled/layers/format';
import { openArchive, writeArchive, type ArchiveTile } from '../src/tiled/pmtiles';
import type { PackFile, ReleaseFile } from '../src/tiled/release';
import { openBundles } from './tiles-pack';
import { optionsOf, sha256 } from './tiles-pool';
import { worldMesh } from './tiles-restep';

// TASK-733: the raster ground's archives made again, and applied to any root.
//
// rebox <root> <out dir> [--threads 20]: each pack of <root>'s current release, its ground-raster
//   archive written again as <out dir>/<z-x-y of its shard>.pmtiles with each tile's box over its
//   square and heights (raster.ts `rasterBox`; it was its earthworks' alone where it had any, and
//   the page took such a tile for out of view: the grey square on the Main by the EZB). Each tile
//   decoded and encoded as the builder now writes it, and checked: the same arrays, the same
//   earthworks. A process a pack.
// apply <from root> <raster dir> <new root> [--threads 12]: a new root from <from root> (never
//   written into): every file hard-linked but the packs and current.json; each pack's folder anew,
//   its files hard-linked but its ground-raster archive (the raster dir's, hard-linked), its
//   pack.json with that archive's numbers, the folder named by the pack.json's hash, its opening
//   bundles made by the packer (`openBundles`); and the release, <from root>'s current one with
//   the packs replaced (everything else kept: traffic, trains, airport, facts, the joins), which
//   current.json then names. Run it on another task's root to put the two together.
// Usage: node --experimental-transform-types --import ./bench/register.ts bench/tiles-raster.ts ...

/** `file` (a pack's ground-raster archive) written again as `out`, each tile with its box;
 * `farM` the tiles' side. Its archive numbers (pack.json's) and its tiles' bytes before. */
export async function reboxArchive(file: string, out: string, farM: number) {
  const fd = openSync(file, 'r');
  const archive = await openArchive(async (offset, length) => {
    const bytes = new Uint8Array(length);
    return bytes.subarray(0, readSync(fd, bytes, 0, length, offset));
  }, gunzip);
  const meta = archive.metadata as {
    layer: string;
    zoom: number;
    tiles: Record<string, Record<string, unknown>>;
  };
  if (meta.layer !== GROUND_RASTER) throw new Error(`${file}: ${meta.layer}, not ${GROUND_RASTER}`);
  const tiles: ArchiveTile[] = [];
  const entries: Record<string, Record<string, unknown>> = {};
  let before = 0;
  for (const [key, entry] of Object.entries(meta.tiles)) {
    const [x, y] = key.split('-').map(Number) as [number, number];
    const gz = (await archive.tile(meta.zoom, x, y))!;
    before += gz.length;
    const tile = decodeLayerTile(new Uint8Array(gunzipSync(gz)));
    const { heights } = tile.extra as RasterExtra;
    const metres = unpredictHeights(
      tile.instances.heights!.h!.array,
      heights.cols,
      heights.rows,
      heights.baseM,
    );
    const meshes = Object.fromEntries(
      Object.entries(tile.meshes).map(([name, m]) => [name, worldMesh(m, tile.origin)]),
    );
    const box = rasterBox(tile.origin.x, tile.origin.z, farM, metres);
    const encoded = encodeLayerTile(tile.layer, tile.key, tile.origin, {
      meshes,
      instances: tile.instances,
      extra: tile.extra,
      box,
    })!;
    const again = decodeLayerTile(encoded.bytes);
    if (JSON.stringify(again.extra) !== JSON.stringify(tile.extra))
      throw new Error(`${key}: extra changed`);
    for (const [set, attributes] of Object.entries(tile.instances))
      for (const [name, a] of Object.entries(attributes)) {
        const b = again.instances[set]?.[name]?.array;
        if (!b || b.length !== a.array.length || b.some((v, i) => v !== a.array[i]))
          throw new Error(`${key}: ${set} ${name} changed`);
      }
    for (const [name, m] of Object.entries(tile.meshes)) {
      const n = again.meshes[name];
      const same = (p: ArrayLike<number>, q: ArrayLike<number>) =>
        p.length === q.length && Array.from(p).every((v, i) => v === q[i]);
      if (
        !n ||
        !same(m.index, n.index) ||
        Object.entries(m.attributes).some(([k, a]) => !same(a.array, n.attributes[k]!.array))
      )
        throw new Error(`${key}: ${name} changed`);
    }
    const data = new Uint8Array(gzipSync(encoded.bytes, { level: 9 }));
    tiles.push({ z: meta.zoom, x, y, data });
    entries[key] = { ...entry, bytes: data.length, raw: encoded.decoded, box: encoded.meta.box };
  }
  closeSync(fd);
  const bytes = writeArchive(
    tiles,
    { ...meta, tiles: entries },
    (b) => new Uint8Array(gzipSync(b, { level: 9 })),
    archive.header.bounds,
  );
  writeFileSync(out, bytes);
  return {
    tiles: tiles.length,
    bytes: bytes.length,
    tileBytes: tiles.reduce((n, t) => n + t.data.length, 0),
    sha256: sha256(bytes),
    before,
  };
}

const log = (...a: unknown[]) => console.info(new Date().toISOString().slice(11, 19), ...a);
const currentRelease = (root: string) => {
  const { release } = JSON.parse(readFileSync(`${root}/current.json`, 'utf8')) as {
    release: string;
  };
  return JSON.parse(readFileSync(`${root}/${release}`, 'utf8')) as ReleaseFile;
};
const shardName = (shard: string) => shard.replaceAll('/', '-');
const packDir = (root: string, p: { path: string }) => `${root}/${p.path.replace(/\/$/, '')}`;

/** `todo` run `threads` at a time. */
async function inTurn<T>(todo: T[], threads: number, one: (t: T) => Promise<void>) {
  const queue = [...todo];
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(threads, queue.length)) }, async () => {
      while (queue.length) await one(queue.shift()!);
    }),
  );
}

async function rebox(root: string, out: string, threads: number) {
  mkdirSync(out, { recursive: true });
  const release = currentRelease(root);
  const run = promisify(execFile);
  const self = fileURLToPath(import.meta.url);
  let k = 0,
    before = 0,
    after = 0;
  await inTurn(release.packs, threads, async (p) => {
    const dir = packDir(root, p);
    const file = JSON.parse(readFileSync(`${dir}/pack.json`, 'utf8')) as PackFile;
    const a = file.archives[GROUND_RASTER];
    if (!a) throw new Error(`${p.shard}: no ${GROUND_RASTER}`);
    const { stdout } = await run(
      process.execPath,
      [
        ...process.execArgv,
        self,
        'rebox-one',
        `${dir}/${a.file}`,
        `${out}/${shardName(p.shard)}.pmtiles`,
        String(file.grid.tileM * 4),
      ],
      { maxBuffer: 1 << 24 },
    );
    const r = JSON.parse(stdout.trim().split('\n').at(-1)!) as Awaited<
      ReturnType<typeof reboxArchive>
    >;
    if (r.tiles !== a.tiles) throw new Error(`${p.shard}: ${r.tiles} tiles, was ${a.tiles}`);
    before += r.before;
    after += r.tileBytes;
    log(
      `${++k}/${release.packs.length} ${p.shard}: ${(r.before / 1e6).toFixed(2)} -> ${(r.tileBytes / 1e6).toFixed(2)} MB`,
    );
  });
  log(`${GROUND_RASTER} in all: ${(before / 1e9).toFixed(3)} -> ${(after / 1e9).toFixed(3)} GB`);
}

/** Hard links of every file under `from` into `to` (folders made). */
function linkTree(from: string, to: string) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const a = `${from}/${name}`,
      b = `${to}/${name}`;
    if (statSync(a).isDirectory()) linkTree(a, b);
    else if (!existsSync(b)) linkSync(a, b);
  }
}

async function apply(from: string, rasters: string, root: string, threads: number) {
  if (existsSync(`${root}/current.json`)) throw new Error(`${root}: has a release already`);
  const live = currentRelease(from);
  for (const name of readdirSync(from))
    if (name !== 'packs' && name !== 'current.json' && statSync(`${from}/${name}`).isDirectory())
      linkTree(`${from}/${name}`, `${root}/${name}`);
  mkdirSync(`${root}/packs`, { recursive: true });
  const paths = new Map<string, string>();
  let k = 0;
  await inTurn(live.packs, threads, async (p) => {
    const dir = packDir(from, p);
    const file = JSON.parse(readFileSync(`${dir}/pack.json`, 'utf8')) as PackFile;
    const a = file.archives[GROUND_RASTER];
    if (!a) throw new Error(`${p.shard}: no ${GROUND_RASTER}`);
    const raster = `${rasters}/${shardName(p.shard)}.pmtiles`;
    const bytes = readFileSync(raster);
    const fd = openSync(raster, 'r');
    const archive = await openArchive(async (offset, length) => {
      const b = new Uint8Array(length);
      return b.subarray(0, readSync(fd, b, 0, length, offset));
    }, gunzip);
    closeSync(fd);
    const entries = (archive.metadata as { tiles: Record<string, { bytes: number }> }).tiles;
    const tiles = Object.keys(entries).length;
    if (tiles !== a.tiles) throw new Error(`${raster}: ${tiles} tiles, the pack's ${a.tiles}`);
    const tmp = `${root}/packs/.tmp-${shardName(p.shard)}`;
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp);
    for (const name of readdirSync(dir))
      if (name !== 'pack.json' && name !== a.file && !name.startsWith('open-'))
        linkSync(`${dir}/${name}`, `${tmp}/${name}`);
    linkSync(raster, `${tmp}/${a.file}`);
    file.archives[GROUND_RASTER] = {
      ...a,
      bytes: bytes.length,
      tileBytes: Object.values(entries).reduce((n, e) => n + e.bytes, 0),
      sha256: sha256(bytes),
    };
    const json = JSON.stringify(file, null, 1);
    writeFileSync(`${tmp}/pack.json`, json);
    const name = `${shardName(p.shard)}.${sha256(json).slice(0, 16)}`;
    if (existsSync(`${root}/packs/${name}`)) rmSync(tmp, { recursive: true, force: true });
    else renameSync(tmp, `${root}/packs/${name}`);
    paths.set(p.shard, `packs/${name}`);
    log(`${++k}/${live.packs.length} ${p.shard} -> ${name}`);
  });
  const release = JSON.parse(JSON.stringify(live)) as ReleaseFile;
  release.packs = live.packs.map((old) => {
    const path = paths.get(old.shard)!;
    const json = readFileSync(`${root}/${path}/pack.json`, 'utf8');
    const file = JSON.parse(json) as PackFile;
    return {
      ...old,
      path: `${path}/`,
      sha256: sha256(json),
      complete: file.complete,
      ...(old.open ? { open: openBundles(root, path, file) } : {}),
    };
  });
  const json = JSON.stringify(release, null, 1);
  const name = `releases/${sha256(json).slice(0, 16)}.json`;
  mkdirSync(`${root}/releases`, { recursive: true });
  writeFileSync(`${root}/${name}`, json);
  writeFileSync(`${root}/current.json`, JSON.stringify({ release: name }));
  log(`release ${name}; current.json names it`);
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/tiles-raster.ts')) {
  const [command, ...rest] = process.argv.slice(2);
  const option = optionsOf(rest);
  const args = rest.filter((a, i) => !a.startsWith('--') && !rest[i - 1]?.startsWith('--'));
  if (command === 'rebox-one') {
    const [file, out, farM] = args as [string, string, string];
    console.info(JSON.stringify(await reboxArchive(file, out, Number(farM))));
  } else if (command === 'rebox' && args.length === 2)
    await rebox(args[0]!, args[1]!, Number(option('threads') ?? 20));
  else if (command === 'apply' && args.length === 3)
    await apply(args[0]!, args[1]!, args[2]!, Number(option('threads') ?? 12));
  else
    throw new Error(
      'rebox <root> <out dir> [--threads 20] | apply <from root> <raster dir> <new root> [--threads 12]',
    );
}
